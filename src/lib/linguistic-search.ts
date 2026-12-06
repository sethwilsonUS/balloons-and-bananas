import { linguisticMarkers, type LinguisticMarkerId, type LinguisticSpeaker } from './linguistic-markers';
import { getDefaultTranscript, getOrderedSessionTranscripts } from './sessions';
import type { LinguisticChildScope, LinguisticEvidence, Passage, Session, TranscriptOrigin } from './types';

export type LinguisticIndexScope = LinguisticSpeaker | 'aiChild';

const WH_WORDS = new Set(['what', 'who', 'whom', 'whose', 'which', 'when', 'where', 'why', 'how']);
const FIRST_PERSON = new Set(['i', 'me', 'my', 'mine', 'myself', 'we', 'us', 'our', 'ours', 'ourselves']);
const DEIXIS = new Set(['this', 'that', 'these', 'those', 'here', 'there']);
const NEGATION = new Set(['no', 'not', 'never']);
const EDITORIAL_COMMENT_RE = /\[\[LOCAL AI[\s\S]*?END LOCAL AI EDITORIAL COMMENT\]\]/g;
const NON_SPEECH_LINE_RE = /^(?:\[Source\b|Source \(|Note:|Phonetic transcription\b|Speech-act annotation\b|[%@]\w)/i;
const blank = (value: string) => ' '.repeat(value.length);

export function isSourceChildSpeaker(speaker: string | undefined): boolean {
  // CHI is the source code. "Child", another child's CH2 code, or an anonymous
  // AI participant label is not evidence of the target child's identity.
  return !!speaker && /^(?:\*?CHI:?|[^()]+\(CHI(?:,\s*[^()]*)?\))$/.test(speaker.trim());
}

/**
 * Return true when a passage carries the canonical AI speaker label `Child · AI label`
 * in an AI transcript (excluding source transcripts, Unknown speaker, Other speaker, and Father).
 */
export function isAiAttributedChildSpeaker(
  passage: Pick<Passage, 'speaker' | 'speakerKind'>,
  origin: TranscriptOrigin,
): boolean {
  if (origin === 'archived_research' || passage.speakerKind === 'source') return false;
  return passage.speaker?.trim() === 'Child · AI label';
}

/** Classify which child-speech scope (source CHI vs AI-attributed Child) a passage belongs to, if any. */
export function passageChildScope(
  passage: Pick<Passage, 'speaker' | 'speakerKind'>,
  origin: TranscriptOrigin,
): LinguisticChildScope | null {
  if (origin === 'archived_research' && isSourceChildSpeaker(passage.speaker)) return 'source';
  if (isAiAttributedChildSpeaker(passage, origin)) return 'ai';
  return null;
}

export function utteranceText(passage: Passage): string {
  // The reading-copy importer puts speech on the first line and dependent
  // tiers / observation notes on subsequent lines. Those are not spoken words.
  // Remove delimited editorial comments first, including any embedded inline.
  return passage.text
    .replace(EDITORIAL_COMMENT_RE, '')
    .split(/\r?\n/, 1)[0]
    .trim();
}

/**
 * Extract spoken utterance text for a transcript passage according to its origin.
 * Excludes source metadata, commentary, dependent CHAT tiers, and delimited local
 * AI editorial notes. Returns an empty string for non-speech passages.
 */
export function passageSpeechText(passage: Passage, origin: TranscriptOrigin): string {
  const hasSpeaker = Boolean(passage.speaker?.trim());
  // Source metadata has no speaker. Local ASR passages are speech drafts,
  // but have no established identity and can only enter the "any" scope.
  if (origin !== 'local_ai_draft' && !hasSpeaker) return '';
  if (origin !== 'local_ai_draft') {
    const speech = utteranceText(passage);
    if (!speech || NON_SPEECH_LINE_RE.test(speech)) return '';
    return speech;
  }
  const lines = passage.text.replace(EDITORIAL_COMMENT_RE, '').split(/\r?\n/);
  const speechLines: string[] = [];
  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (!trimmed) continue;
    if (NON_SPEECH_LINE_RE.test(trimmed)) break;
    speechLines.push(trimmed);
  }
  return speechLines.join(' ');
}

/** Check whether a passage falls within the requested speaker scope without inferring identity. */
export function passageMatchesSpeakerScope(
  passage: Passage,
  origin: TranscriptOrigin,
  speaker: LinguisticSpeaker,
  options: { aiChild?: boolean } = {},
): boolean {
  if (speaker === 'child') {
    if (origin === 'archived_research' && isSourceChildSpeaker(passage.speaker)) {
      return true;
    }
    return Boolean(options.aiChild) && isAiAttributedChildSpeaker(passage, origin);
  }
  return true;
}

function withoutAnnotations(text: string, keepChatMarkers: boolean): string {
  let output = '';
  for (let at = 0; at < text.length;) {
    if (text[at] !== '[') { output += text[at++]; continue; }
    const from = at++;
    let depth = 1;
    while (at < text.length && depth) {
      if (text[at] === '[') depth++;
      if (text[at] === ']') depth--;
      at++;
    }
    const annotation = text.slice(from, at);
    output += keepChatMarkers && (annotation === '[/]' || annotation === '[//]') ? annotation : blank(annotation);
  }
  return output;
}

function lexicalText(text: string): string {
  return withoutAnnotations(text, false)
    .replace(/[‘’ʼ]/g, "'")
    // CHAT events, fragments, fillers and zero-marked unspoken words are not
    // lexical evidence; special-form suffixes are codes, not spoken words.
    .replace(/&[^\s<>]+/g, blank)
    .replace(/(^|[\s<>])0[^\s<>]*/g, blank)
    .replace(/@[A-Za-z][\w:]*/g, blank)
    // Reconstruct only parenthetical letters attached to an overt word, such
    // as (w)here or don('t). Standalone parenthetical text is not a token.
    // Null placeholders keep source offsets intact without splitting the word.
    .replace(/(?<=[A-Za-z'])\(([A-Za-z']+)\)|\(([A-Za-z']+)\)(?=[A-Za-z'])/g, (_match, after: string | undefined, before: string | undefined) => `\0${after ?? before ?? ''}\0`)
    .replace(/\([^)]*\)/g, blank)
    .toLowerCase();
}

function matchedMarkers(speech: string, chatEligible: boolean): Array<{ marker: LinguisticMarkerId; at: number }> {
  const matches: Array<{ marker: LinguisticMarkerId; at: number }> = [];
  if (chatEligible) {
    const notation = withoutAnnotations(speech, true).replace(/&[^\s<>]+/g, blank);
    const repetition = notation.indexOf('[/]');
    const retracing = notation.indexOf('[//]');
    const pause = /\((?:\.{1,3}|…|(?:\d+:)?\d+(?:\.\d*)?|\.\d+)\)/.exec(notation);
    if (repetition >= 0) matches.push({ marker: 'repetition', at: repetition });
    if (retracing >= 0) matches.push({ marker: 'retracing', at: retracing });
    if (pause) matches.push({ marker: 'pause', at: pause.index });
  }
  const lexical = lexicalText(speech);
  const tokens = [...lexical.matchAll(/[a-z][a-z'\0]*/g)].map(match => {
    const word = match[0].replace(/\0/g, '').replace(/'+$/, '');
    return { word, base: word.split("'", 1)[0], at: match.index };
  });
  const question = lexical.indexOf('?');
  if (question >= 0) {
    matches.push({ marker: 'question', at: question });
    const wh = tokens.find(token => WH_WORDS.has(token.base));
    if (wh) matches.push({ marker: 'wh-question', at: wh.at });
  }
  const negation = tokens.find(token => NEGATION.has(token.word) || token.word.endsWith("n't"));
  const firstPerson = tokens.find(token => FIRST_PERSON.has(token.base));
  const deixis = tokens.find(token => DEIXIS.has(token.base));
  if (negation) matches.push({ marker: 'negation', at: negation.at });
  if (firstPerson) matches.push({ marker: 'first-person', at: firstPerson.at });
  if (deixis) matches.push({ marker: 'deixis', at: deixis.at });
  return matches;
}

function evidenceExcerpt(speech: string, at: number): string {
  if (speech.length <= 500) return speech;
  const from = Math.max(0, Math.min(at - 150, speech.length - 500));
  const to = Math.min(speech.length, from + 500);
  return `${from ? '…' : ''}${speech.slice(from, to)}${to < speech.length ? '…' : ''}`;
}

/** Check whether a single transcript passage matches a linguistic marker in the given speaker scope. */
export function passageMatchesMarker(
  passage: Passage,
  origin: TranscriptOrigin,
  marker: LinguisticMarkerId,
  speaker: LinguisticSpeaker = 'child',
  options: { aiChild?: boolean } = {},
): boolean {
  if (!passageMatchesSpeakerScope(passage, origin, speaker, options)) return false;
  const speech = passageSpeechText(passage, origin);
  if (!speech) return false;
  const chatEligible = origin !== 'local_ai_draft' && Boolean(passage.speaker?.trim());
  return matchedMarkers(speech, chatEligible).some(hit => hit.marker === marker);
}

type SessionEvidence = Map<string, LinguisticEvidence>;
type MarkerIndex = Map<LinguisticMarkerId, Record<LinguisticIndexScope, SessionEvidence>>;
type WidenedSessionEvidence = Map<string, Map<string, LinguisticEvidence>>;
type WidenedMarkerIndex = Map<LinguisticMarkerId, Record<LinguisticIndexScope, WidenedSessionEvidence>>;

function collectTranscriptMarkers(
  passages: readonly Passage[],
  origin: TranscriptOrigin,
  onMatch: (marker: LinguisticMarkerId, scope: LinguisticIndexScope, passage: Passage, passageIndex: number, speech: string) => void,
) {
  passages.forEach((passage, passageIndex) => {
    const speech = passageSpeechText(passage, origin);
    if (!speech) return;
    const chatEligible = origin !== 'local_ai_draft' && Boolean(passage.speaker?.trim());
    const scopes: LinguisticIndexScope[] = ['any'];
    if (passageMatchesSpeakerScope(passage, origin, 'child')) scopes.push('child');
    if (isAiAttributedChildSpeaker(passage, origin)) scopes.push('aiChild');
    for (const { marker, at } of matchedMarkers(speech, chatEligible)) {
      const excerpt = evidenceExcerpt(speech, at);
      for (const scope of scopes) {
        onMatch(marker, scope, passage, passageIndex, excerpt);
      }
    }
  });
}

function appendEvidenceExample(
  target: Map<string, LinguisticEvidence>,
  key: string,
  marker: LinguisticMarkerId,
  passage: Passage,
  passageIndex: number,
  excerpt: string,
) {
  let evidence = target.get(key);
  if (!evidence) {
    evidence = { marker, count: 0, examples: [] };
    target.set(key, evidence);
  }
  evidence.count++;
  if (evidence.examples.length < 3) {
    evidence.examples.push({
      passageIndex,
      text: excerpt,
      ...(passage.speaker ? { speaker: passage.speaker } : {}),
      ...(passage.start !== undefined ? { start: passage.start } : {}),
    });
  }
}

function buildIndex(sessions: Session[]): MarkerIndex {
  const index: MarkerIndex = new Map(linguisticMarkers.map(marker => [marker.id, { child: new Map(), aiChild: new Map(), any: new Map() }]));
  for (const session of sessions) {
    const defaultTx = getDefaultTranscript(session);
    const passages = defaultTx?.passages ?? session.transcript;
    const origin = defaultTx?.transcriptOrigin ?? session.origin;
    collectTranscriptMarkers(passages, origin, (marker, scope, passage, passageIndex, excerpt) => {
      appendEvidenceExample(index.get(marker)![scope], session.id, marker, passage, passageIndex, excerpt);
    });
  }
  return index;
}

function buildWidenedIndex(sessions: Session[]): WidenedMarkerIndex {
  const index: WidenedMarkerIndex = new Map(linguisticMarkers.map(marker => [marker.id, { child: new Map(), aiChild: new Map(), any: new Map() }]));
  for (const session of sessions) {
    const transcripts = session.transcripts?.length
      ? getOrderedSessionTranscripts(session)
      : [{
          id: session.defaultTranscriptId,
          transcriptOrigin: session.origin,
          passages: session.transcript,
        }];
    for (const transcript of transcripts) {
      collectTranscriptMarkers(transcript.passages, transcript.transcriptOrigin, (marker, scope, passage, passageIndex, excerpt) => {
        const sessionMap = index.get(marker)![scope];
        let byTranscript = sessionMap.get(session.id);
        if (!byTranscript) {
          byTranscript = new Map();
          sessionMap.set(session.id, byTranscript);
        }
        appendEvidenceExample(byTranscript, transcript.id, marker, passage, passageIndex, excerpt);
      });
    }
  }
  return index;
}

export function makeLinguisticSearch(sessions: Session[]) {
  // All markers and scopes are indexed in one pass on first use. Ordinary
  // search pays no extra cost, and subsequent filter changes don't rescan text.
  let index: MarkerIndex | undefined;
  return (marker: LinguisticMarkerId, scope: LinguisticIndexScope = 'child'): ReadonlyMap<string, LinguisticEvidence> => {
    index ??= buildIndex(sessions);
    return index.get(marker)![scope];
  };
}

/** Lazy per-transcript linguistic marker index covering every transcript of every session. */
export function makeWidenedLinguisticSearch(sessions: Session[]) {
  let index: WidenedMarkerIndex | undefined;
  return (marker: LinguisticMarkerId, scope: LinguisticIndexScope = 'child'): ReadonlyMap<string, ReadonlyMap<string, LinguisticEvidence>> => {
    index ??= buildWidenedIndex(sessions);
    return index.get(marker)![scope];
  };
}
