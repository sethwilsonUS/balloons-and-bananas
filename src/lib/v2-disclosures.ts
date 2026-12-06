import { compareParsedAges, parseChatAge } from './age';
import type {
  AiSpeakerDisplayLabel,
  Passage,
  Session,
  SessionTranscript,
  TranscriptAccuracyInterval,
  TranscriptAccuracyMetrics,
  TranscriptEvaluationExhibit,
  TranscriptModelAgreement,
  TranscriptRole,
  TranscriptV2Metadata,
  V2ModelKind,
} from './types';

export const MEASURED_AGE_MIN = '1;03.27';
export const MEASURED_AGE_MAX = '2;01.03';
export const OUTSIDE_MEASURED_AGE_DISCLOSURE = 'accuracy not measured at this age';

export const AI_CHILD_SPEECH_NORMALIZATION_WARNING =
  'AI transcription tends to normalize children’s grammar (for example, “me want” toward “I want”), so AI-attributed child speech can under-represent non-standard forms.';

export const AI_CHILD_SPEECH_MODEL_BOUNDARY_WARNING =
  `For primary v2 transcripts, the underlying ASR model changes at the measured-age-range boundary (${MEASURED_AGE_MAX} — fine-tuned inside ${MEASURED_AGE_MIN}–${MEASURED_AGE_MAX}, base model above ${MEASURED_AGE_MAX}; comparison transcripts use the base model inside the range too), so apparent changes across that age can be model artifacts.`;

export const AI_SPEAKER_DISPLAY_LABELS: readonly AiSpeakerDisplayLabel[] = [
  'Child · AI label',
  'Father · AI label',
  'Other speaker · AI label',
  'Unknown speaker',
] as const;

const AI_SPEAKER_DISPLAY_SET = new Set<string>(AI_SPEAKER_DISPLAY_LABELS);

const RAW_AI_LABEL_TO_DISPLAY: Record<string, AiSpeakerDisplayLabel> = {
  Child: 'Child · AI label',
  Father: 'Father · AI label',
  'Other speaker': 'Other speaker · AI label',
  'Unknown speaker': 'Unknown speaker',
};

const AI_CHAT_CODE_TO_DISPLAY: Record<string, AiSpeakerDisplayLabel> = {
  AIC: 'Child · AI label',
  AIF: 'Father · AI label',
  AIO: 'Other speaker · AI label',
  AIU: 'Unknown speaker',
};

/**
 * Archive source participant codes (including TalkBank AI PAR0–PAR9) that must
 * never be reused as AI speaker labels (ADR 0009, Invariant 18).
 */
export const FORBIDDEN_SOURCE_SPEAKER_CODES: ReadonlySet<string> = new Set([
  'CHI',
  'FAT',
  'MOT',
  'KAR',
  'BUD',
  'DAN',
  'AT',
  'DAB',
  'GRM',
  'SAN',
  'DEN',
  'GRD',
  'BAR',
  'UBB',
  'CON',
  'TPF',
  'TPC',
  'LOU',
  'CH2',
  'TOY',
  'DGO',
  'OTH',
  'ADL',
  'ART',
  'JEN',
  'OT2',
  'INV',
  'ADU',
  'PAR',
  ...Array.from({ length: 10 }, (_, idx) => `PAR${idx}`),
]);

const FORBIDDEN_REVIEW_RE = /(?<!un)\breviewed\b|\bverified\b|\bresearch[-_ ]grade\b/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Return true when `value` contains any ADR 0004 forbidden review/verification term. */
export function hasForbiddenReviewTerms(value: string): boolean {
  return FORBIDDEN_REVIEW_RE.test(value);
}

/** Return true if `value` is one of the four canonical AI speaker display labels. */
export function isAiSpeakerDisplayLabel(value: unknown): value is AiSpeakerDisplayLabel {
  return typeof value === 'string' && AI_SPEAKER_DISPLAY_SET.has(value);
}

/** Return true when an AI speaker label represents an abstention (`Unknown speaker`). */
export function isAiSpeakerAbstention(label: string | undefined | null): boolean {
  return label === 'Unknown speaker';
}

/** Return true if a speaker label string is a forbidden source participant code. */
export function isForbiddenSourceSpeakerCode(value: string): boolean {
  const cleaned = value.trim();
  if (!cleaned) return false;
  const upper = cleaned.toUpperCase();
  if (FORBIDDEN_SOURCE_SPEAKER_CODES.has(upper)) return true;
  if (/^\*?(?:CHI|FAT|MOT|PAR\d*):?$/i.test(cleaned)) return true;
  if (/\((?:CHI|FAT|MOT|PAR\d*)(?:[,)]|\s)/i.test(cleaned)) return true;
  return false;
}

/**
 * Resolve a raw v2 `ai_speaker_label` or CHAT code (`AIC`/`AIF`/`AIO`/`AIU`) to
 * its canonical display label, rejecting any source participant code.
 */
export function toAiSpeakerDisplayLabel(rawLabelOrCode: string): AiSpeakerDisplayLabel | null {
  const cleaned = rawLabelOrCode.trim();
  if (!cleaned || isForbiddenSourceSpeakerCode(cleaned)) return null;
  if (isAiSpeakerDisplayLabel(cleaned)) return cleaned;
  return RAW_AI_LABEL_TO_DISPLAY[cleaned] ?? AI_CHAT_CODE_TO_DISPLAY[cleaned] ?? null;
}

/** Classify whether a passage's speaker label should render as an AI speaker label. */
export function isPassageAiSpeaker(
  passage: Pick<Passage, 'speaker' | 'speakerKind'>,
  transcript: Pick<SessionTranscript, 'transcriptOrigin' | 'generation'>,
): boolean {
  if (!passage.speaker) return false;
  if (passage.speakerKind === 'ai') return true;
  if (passage.speakerKind === 'source') return false;
  return (
    transcript.transcriptOrigin === 'local_ai_draft'
    && transcript.generation === 'v2'
    && isAiSpeakerDisplayLabel(passage.speaker)
  );
}

const PARSED_MEASURED_MIN = parseChatAge(MEASURED_AGE_MIN)!;
const PARSED_MEASURED_MAX = parseChatAge(MEASURED_AGE_MAX)!;

/** Return true when `age` parses to full Y;MM.DD inside `1;03.27..2;01.03`. */
export function isInsideMeasuredAgeRange(age: string | null | undefined): boolean {
  if (!age) return false;
  const parsed = parseChatAge(age);
  if (!parsed || parsed.months === undefined || parsed.days === undefined) return false;
  return (
    compareParsedAges(parsed, PARSED_MEASURED_MIN) >= 0
    && compareParsedAges(parsed, PARSED_MEASURED_MAX) <= 0
  );
}

function parseBoundedInterval(raw: unknown, maxUpperBound: number | null): TranscriptAccuracyInterval | null {
  if (!isRecord(raw)) return null;
  const { estimate, ci95 } = raw;
  if (
    typeof estimate !== 'number'
    || !Number.isFinite(estimate)
    || estimate < 0
    || (maxUpperBound !== null && estimate > maxUpperBound)
  ) {
    return null;
  }
  if (!Array.isArray(ci95) || ci95.length !== 2) return null;
  const [low, high] = ci95;
  if (
    typeof low !== 'number'
    || typeof high !== 'number'
    || !Number.isFinite(low)
    || !Number.isFinite(high)
    || low < 0
    || (maxUpperBound !== null && high > maxUpperBound)
    || low > estimate
    || estimate > high
  ) {
    return null;
  }
  return { estimate, ci95: [low, high] };
}

function parseUnitInterval(raw: unknown): TranscriptAccuracyInterval | null {
  return parseBoundedInterval(raw, 1);
}

function parseErrorRateInterval(raw: unknown): TranscriptAccuracyInterval | null {
  // WER and CER can exceed 1.0 when insertions outnumber reference tokens.
  return parseBoundedInterval(raw, null);
}

function parseAccuracyMetrics(raw: unknown): TranscriptAccuracyMetrics | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.sourceSplit !== 'string' || raw.sourceSplit.trim() !== 'locked_test') return null;
  if (
    raw.gateReportPath !== undefined
    && raw.gateReportPath !== null
    && (typeof raw.gateReportPath !== 'string' || !raw.gateReportPath.trim())
  ) {
    return null;
  }
  const wer = parseErrorRateInterval(raw.wer);
  const cer = parseErrorRateInterval(raw.cer);
  if (!wer || !cer) return null;

  if (!isRecord(raw.speakerPrecision)) return null;
  const childPrec = parseUnitInterval(raw.speakerPrecision.Child);
  const fatherPrec = parseUnitInterval(raw.speakerPrecision.Father);
  if (!childPrec || !fatherPrec) return null;

  if (!isRecord(raw.utteranceTimingF1)) return null;
  const timingInterval = parseUnitInterval(raw.utteranceTimingF1);
  const toleranceMs = raw.utteranceTimingF1.toleranceMs;
  if (
    !timingInterval
    || typeof toleranceMs !== 'number'
    || !Number.isFinite(toleranceMs)
    || toleranceMs <= 0
  ) {
    return null;
  }

  return {
    sourceSplit: raw.sourceSplit.trim(),
    gateReportPath: typeof raw.gateReportPath === 'string' ? raw.gateReportPath.trim() : null,
    wer,
    cer,
    speakerPrecision: {
      Child: childPrec,
      Father: fatherPrec,
    },
    utteranceTimingF1: {
      ...timingInterval,
      toleranceMs,
    },
  };
}

function parseModelAgreement(raw: unknown): TranscriptModelAgreement | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.status !== 'string'
    || !raw.status.trim()
    || typeof raw.comparisonAvailable !== 'boolean'
    || typeof raw.note !== 'string'
    || !raw.note.trim()
    || hasForbiddenReviewTerms(raw.note)
  ) {
    return null;
  }
  if (
    raw.comparisonKind !== undefined
    && raw.comparisonKind !== null
    && (typeof raw.comparisonKind !== 'string' || !raw.comparisonKind.trim())
  ) {
    return null;
  }
  if (
    raw.comparisonTranscriptId !== undefined
    && raw.comparisonTranscriptId !== null
    && (typeof raw.comparisonTranscriptId !== 'string' || !raw.comparisonTranscriptId.trim())
  ) {
    return null;
  }
  const parseRatio = (value: unknown, maxOne: boolean): { ok: true; value: number | null } | { ok: false } => {
    if (value === undefined || value === null) return { ok: true, value: null };
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) return { ok: false };
    if (maxOne && value > 1) return { ok: false };
    return { ok: true, value };
  };
  const word = parseRatio(raw.wordAgreement, true);
  const char = parseRatio(raw.characterAgreement, true);
  const countRatio = parseRatio(raw.utteranceCountRatio, false);
  if (!word.ok || !char.ok || !countRatio.ok) return null;

  if (
    raw.comparisonAvailable
    && word.value === null
    && char.value === null
    && countRatio.value === null
  ) {
    return null;
  }

  return {
    status: raw.status.trim(),
    comparisonAvailable: raw.comparisonAvailable,
    comparisonKind: typeof raw.comparisonKind === 'string' ? raw.comparisonKind.trim() : null,
    comparisonTranscriptId:
      typeof raw.comparisonTranscriptId === 'string' ? raw.comparisonTranscriptId.trim() : null,
    wordAgreement: word.value,
    characterAgreement: char.value,
    utteranceCountRatio: countRatio.value,
    note: raw.note.trim(),
  };
}

function parseEvaluationExhibit(raw: unknown): TranscriptEvaluationExhibit | null {
  if (!isRecord(raw)) return null;
  if (
    raw.isEvaluationExhibit !== true
    || raw.neverDefault !== true
    || typeof raw.lockedTestDay !== 'string'
    || !raw.lockedTestDay.trim()
    || typeof raw.archivedTranscriptPath !== 'string'
    || !raw.archivedTranscriptPath.trim()
  ) {
    return null;
  }
  return {
    isEvaluationExhibit: true,
    neverDefault: true,
    lockedTestDay: raw.lockedTestDay.trim(),
    archivedTranscriptPath: raw.archivedTranscriptPath.trim(),
  };
}

/**
 * Runtime boundary validator for `SessionTranscript.v2` metadata.
 * Enforces ADR 0004 (unreviewed evaluated AI, no accuracy outside measured age range),
 * ADR 0008 (base-model xxx caveat required), and ADR 0014 (evaluation exhibit bounds).
 */
export function parseTranscriptV2Metadata(
  raw: unknown,
  context: { role: TranscriptRole },
): TranscriptV2Metadata | null {
  if (!isRecord(raw)) return null;
  if (raw.reviewStatus !== 'unreviewed_evaluated_ai') return null;
  if (raw.modelKind !== 'base' && raw.modelKind !== 'fine_tuned') return null;
  const modelKind: V2ModelKind = raw.modelKind;

  if (
    typeof raw.hfRepo !== 'string'
    || !raw.hfRepo.trim()
    || typeof raw.modelRevision !== 'string'
    || !raw.modelRevision.trim()
  ) {
    return null;
  }
  if (
    raw.adapterRevision !== undefined
    && raw.adapterRevision !== null
    && (typeof raw.adapterRevision !== 'string' || !raw.adapterRevision.trim())
  ) {
    return null;
  }
  let normalizedInferredAge: string | null = null;
  if (raw.inferredAge !== undefined && raw.inferredAge !== null) {
    if (typeof raw.inferredAge !== 'string' || !raw.inferredAge.trim()) {
      return null;
    }
    const parsedAge = parseChatAge(raw.inferredAge);
    if (!parsedAge || parsedAge.months === undefined || parsedAge.days === undefined) {
      return null;
    }
    normalizedInferredAge = raw.inferredAge.trim();
  }
  if (typeof raw.insideMeasuredAgeRange !== 'boolean') return null;
  if (
    typeof raw.measuredAgeMin !== 'string'
    || raw.measuredAgeMin.trim() !== MEASURED_AGE_MIN
    || typeof raw.measuredAgeMax !== 'string'
    || raw.measuredAgeMax.trim() !== MEASURED_AGE_MAX
    || typeof raw.ageRangeDisclosure !== 'string'
    || !raw.ageRangeDisclosure.trim()
    || hasForbiddenReviewTerms(raw.ageRangeDisclosure)
  ) {
    return null;
  }
  if (raw.insideMeasuredAgeRange !== isInsideMeasuredAgeRange(normalizedInferredAge)) {
    return null;
  }

  const loweredDisclosure = raw.ageRangeDisclosure.toLowerCase();
  if (!raw.insideMeasuredAgeRange && !loweredDisclosure.includes(OUTSIDE_MEASURED_AGE_DISCLOSURE)) {
    return null;
  }
  if (raw.insideMeasuredAgeRange && loweredDisclosure.includes('not measured')) {
    return null;
  }

  let baseModelXxxCaveat: string | null = null;
  if (raw.baseModelXxxCaveat !== undefined && raw.baseModelXxxCaveat !== null) {
    if (
      typeof raw.baseModelXxxCaveat !== 'string'
      || !raw.baseModelXxxCaveat.trim()
      || hasForbiddenReviewTerms(raw.baseModelXxxCaveat)
    ) {
      return null;
    }
    baseModelXxxCaveat = raw.baseModelXxxCaveat.trim();
  }
  if (modelKind === 'base') {
    if (!baseModelXxxCaveat || !/\bxxx\b/i.test(baseModelXxxCaveat)) {
      return null;
    }
  } else if (baseModelXxxCaveat !== null) {
    return null;
  }

  let accuracy: TranscriptAccuracyMetrics | null = null;
  if (raw.accuracy !== undefined && raw.accuracy !== null) {
    if (!raw.insideMeasuredAgeRange) {
      // ADR 0004: accuracy figures may never be claimed outside the measured age range.
      return null;
    }
    accuracy = parseAccuracyMetrics(raw.accuracy);
    if (!accuracy) return null;
  }

  let modelAgreement: TranscriptModelAgreement | null = null;
  if (raw.modelAgreement !== undefined && raw.modelAgreement !== null) {
    modelAgreement = parseModelAgreement(raw.modelAgreement);
    if (!modelAgreement) return null;
  }

  let evaluationExhibit: TranscriptEvaluationExhibit | null = null;
  if (context.role === 'evaluation') {
    evaluationExhibit = parseEvaluationExhibit(raw.evaluationExhibit);
    if (!evaluationExhibit) return null;
  } else if (raw.evaluationExhibit !== undefined && raw.evaluationExhibit !== null) {
    return null;
  }

  return {
    reviewStatus: 'unreviewed_evaluated_ai',
    modelKind,
    hfRepo: raw.hfRepo.trim(),
    modelRevision: raw.modelRevision.trim(),
    adapterRevision: typeof raw.adapterRevision === 'string' ? raw.adapterRevision.trim() : null,
    inferredAge: typeof raw.inferredAge === 'string' ? raw.inferredAge.trim() : null,
    insideMeasuredAgeRange: raw.insideMeasuredAgeRange,
    measuredAgeMin: raw.measuredAgeMin.trim(),
    measuredAgeMax: raw.measuredAgeMax.trim(),
    ageRangeDisclosure: raw.ageRangeDisclosure.trim(),
    baseModelXxxCaveat,
    accuracy,
    modelAgreement,
    evaluationExhibit,
  };
}

/** Return true when a session contains one or more locked-test evaluation exhibit transcripts. */
export function getEvaluationExhibitTranscripts(
  session: Pick<Session, 'transcripts'>,
): SessionTranscript[] {
  return session.transcripts.filter(transcript => transcript.role === 'evaluation');
}

/** Format a unit-interval metric `[0, 1]` and its 95% CI as a readable percentage summary. */
export function formatMetricWithCi(metric: TranscriptAccuracyInterval): string {
  const pct = (value: number) => `${(value * 100).toFixed(1)}%`;
  return `${pct(metric.estimate)} (95% CI ${pct(metric.ci95[0])}–${pct(metric.ci95[1])})`;
}

/** Format a `[0, 1]` proportion as a rounded percentage string. */
export function formatProportionPercent(value: number): string {
  return `${(value * 100).toFixed(1)}%`;
}

/** Format a concise human-readable model label for a v2 transcript disclosure. */
export function formatV2ModelSummary(v2: Pick<TranscriptV2Metadata, 'modelKind' | 'hfRepo' | 'modelRevision' | 'adapterRevision'>): string {
  const kindLabel = v2.modelKind === 'fine_tuned' ? 'fine-tuned model' : 'base model';
  const adapterPart = v2.adapterRevision ? `, adapter ${v2.adapterRevision}` : '';
  return `${v2.hfRepo} @ ${v2.modelRevision} (${kindLabel}${adapterPart})`;
}
