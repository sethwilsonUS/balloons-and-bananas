import { isTranscriptOrigin, isTranscriptRole } from './results-view';
import { deriveSessionSlug, isValidSessionSlug, isValidTranscriptId, normalizeSlugToken } from './sessions';
import { ARCHIVE_NAME } from './site';
import { isAiSpeakerDisplayLabel, parseTranscriptV2Metadata } from './v2-disclosures';
import type {
  ArchiveAsset,
  ArchiveData,
  ArchiveDocument,
  Catalog,
  Moment,
  Passage,
  Recording,
  Session,
  SessionTranscript,
  SourceFile,
  TranscriptOrigin,
  TranscriptRole,
  TranscriptV2Metadata,
} from './types';

export interface StoredSessionTranscript {
  id: string;
  transcriptOrigin: TranscriptOrigin;
  generation?: string | null;
  role: TranscriptRole;
  isDefault?: boolean;
  sourceName: string;
  sources: SourceFile[];
  passages: Passage[];
  sourceSha256: string;
  v2?: TranscriptV2Metadata;
}

/**
 * Stored archive.json keeps storage keys (`entries`, `audio`, `preferredAudioId`)
 * and preserves the previous entry ID on `id` (mirrored in `legacyId`) alongside
 * the readable URL `slug`. Under ADR 0006, each session entry holds `transcripts`
 * plus `defaultTranscriptId` and `originalTranscriptId`; legacy v1 single-transcript
 * entries (`origin`, `sourceName`, `sources`, `transcript`, `sourceSha256`) are
 * normalized into the same runtime shape at load time.
 */
export interface StoredSession {
  id: string;
  slug?: string;
  legacyId?: string;
  sourceName?: string;
  title: string;
  overview: string;
  origin?: TranscriptOrigin;
  topics: string[];
  dates: string[];
  ages: string[];
  inferredAge?: string | null;
  audio: Recording[];
  preferredAudioId: string | null;
  sources?: SourceFile[];
  moments: Moment[];
  limits: string[];
  transcript?: Passage[];
  sourceSha256?: string;
  association: string;
  transcripts?: StoredSessionTranscript[];
  defaultTranscriptId?: string;
  originalTranscriptId?: string;
}

export interface StoredArchiveData {
  version: 1;
  generatedAt: string;
  entries: StoredSession[];
  documents: ArchiveDocument[];
  assets: Record<string, ArchiveAsset>;
}

const VALID_DOCUMENT_CATEGORIES = new Set<string>(['overview', 'research', 'guide']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function isDocumentCategory(value: unknown): value is ArchiveDocument['category'] {
  return typeof value === 'string' && VALID_DOCUMENT_CATEGORIES.has(value);
}

function isFiniteNonNegativeNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function parseNullableFiniteNumber(value: unknown): { ok: true; value: number | null | undefined } | { ok: false } {
  if (value === undefined) return { ok: true, value: undefined };
  if (value === null) return { ok: true, value: null };
  if (typeof value === 'number' && Number.isFinite(value)) return { ok: true, value };
  return { ok: false };
}

function parseRecording(raw: unknown): Recording | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== 'string'
    || typeof raw.name !== 'string'
    || typeof raw.format !== 'string'
    || !isFiniteNonNegativeNumber(raw.duration)
    || !isFiniteNonNegativeNumber(raw.bytes)
    || typeof raw.available !== 'boolean'
  ) {
    return null;
  }
  if (raw.kind !== undefined && raw.kind !== 'original' && raw.kind !== 'listening-copy') return null;
  if (raw.derivedFromId !== undefined && typeof raw.derivedFromId !== 'string') return null;
  if (raw.encoding !== undefined && typeof raw.encoding !== 'string') return null;
  const recording: Recording = {
    id: raw.id,
    name: raw.name,
    format: raw.format,
    duration: raw.duration,
    bytes: raw.bytes,
    available: raw.available,
  };
  if (raw.kind !== undefined) recording.kind = raw.kind;
  if (raw.derivedFromId !== undefined) recording.derivedFromId = raw.derivedFromId;
  if (raw.encoding !== undefined) recording.encoding = raw.encoding;
  return recording;
}

function parseSourceFile(raw: unknown): SourceFile | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== 'string'
    || typeof raw.name !== 'string'
    || typeof raw.format !== 'string'
    || typeof raw.label !== 'string'
  ) {
    return null;
  }
  return {
    id: raw.id,
    name: raw.name,
    format: raw.format,
    label: raw.label,
  };
}

function parseSourceFileArray(raw: unknown): SourceFile[] | null {
  if (!Array.isArray(raw)) return null;
  const result: SourceFile[] = [];
  for (const item of raw) {
    const parsed = parseSourceFile(item);
    if (!parsed) return null;
    result.push(parsed);
  }
  return result;
}

function parseMoment(raw: unknown): Moment | null {
  if (!isRecord(raw)) return null;
  const start = parseNullableFiniteNumber(raw.start);
  const end = parseNullableFiniteNumber(raw.end);
  if (
    typeof raw.title !== 'string'
    || typeof raw.description !== 'string'
    || typeof raw.locator !== 'string'
    || !start.ok || start.value === undefined
    || !end.ok || end.value === undefined
  ) {
    return null;
  }
  return {
    title: raw.title,
    description: raw.description,
    start: start.value,
    end: end.value,
    locator: raw.locator,
  };
}

function parsePassage(
  raw: unknown,
  context: { origin?: TranscriptOrigin; generation?: string | null } = {},
): Passage | null {
  if (!isRecord(raw)) return null;
  if (typeof raw.text !== 'string') return null;
  const start = parseNullableFiniteNumber(raw.start);
  const end = parseNullableFiniteNumber(raw.end);
  if (!start.ok || !end.ok) return null;
  if (raw.speaker !== undefined && typeof raw.speaker !== 'string') return null;
  if (raw.speakerKind !== undefined && raw.speakerKind !== 'source' && raw.speakerKind !== 'ai') {
    return null;
  }
  if (context.origin === 'local_ai_draft') {
    if (context.generation === 'v1') {
      if (raw.speaker !== undefined || raw.speakerKind !== undefined) return null;
    } else {
      if (raw.speaker !== undefined && !isAiSpeakerDisplayLabel(raw.speaker)) {
        return null;
      }
      if (raw.speakerKind !== undefined && raw.speakerKind !== 'ai') {
        return null;
      }
    }
  } else if (context.origin && raw.speakerKind !== undefined && raw.speakerKind !== 'source') {
    return null;
  }
  const passage: Passage = { text: raw.text };
  if (start.value !== undefined) passage.start = start.value;
  if (end.value !== undefined) passage.end = end.value;
  if (raw.speaker !== undefined) passage.speaker = raw.speaker;
  if (raw.speakerKind !== undefined) passage.speakerKind = raw.speakerKind;
  return passage;
}

function parsePassageArray(
  raw: unknown,
  context: { origin?: TranscriptOrigin; generation?: string | null } = {},
): Passage[] | null {
  if (!Array.isArray(raw)) return null;
  const result: Passage[] = [];
  for (const item of raw) {
    const parsed = parsePassage(item, context);
    if (!parsed) return null;
    result.push(parsed);
  }
  return result;
}

function parseSessionTranscript(raw: unknown): SessionTranscript | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== 'string'
    || !isValidTranscriptId(raw.id)
    || !isTranscriptOrigin(raw.transcriptOrigin)
    || !isTranscriptRole(raw.role)
    || typeof raw.sourceName !== 'string'
    || typeof raw.sourceSha256 !== 'string'
  ) {
    return null;
  }
  if (raw.isDefault !== undefined) {
    if (typeof raw.isDefault !== 'boolean') return null;
    if (raw.isDefault && (raw.role === 'evaluation' || raw.role === 'comparison')) {
      return null;
    }
  }
  let generation: string | null = null;
  if (raw.transcriptOrigin === 'local_ai_draft') {
    if (typeof raw.generation !== 'string' || !raw.generation.trim()) return null;
    generation = raw.generation.trim();
  } else if (raw.generation !== undefined && raw.generation !== null) {
    return null;
  }
  let v2: TranscriptV2Metadata | undefined;
  if (generation === 'v2') {
    if (raw.transcriptOrigin !== 'local_ai_draft' || raw.v2 === undefined || raw.v2 === null) {
      return null;
    }
    const parsedV2 = parseTranscriptV2Metadata(raw.v2, { role: raw.role });
    if (!parsedV2) return null;
    v2 = parsedV2;
  } else if (raw.v2 !== undefined && raw.v2 !== null) {
    return null;
  }
  const sources = parseSourceFileArray(raw.sources);
  const passages = parsePassageArray(raw.passages, { origin: raw.transcriptOrigin, generation });
  if (!sources || !passages) return null;
  return {
    id: raw.id,
    transcriptOrigin: raw.transcriptOrigin,
    generation,
    role: raw.role,
    sourceName: raw.sourceName,
    sources,
    passages,
    sourceSha256: raw.sourceSha256,
    ...(v2 !== undefined ? { v2 } : {}),
  };
}

function defaultLegacyTranscriptMetadata(origin: TranscriptOrigin): {
  id: string;
  generation: string | null;
  role: TranscriptRole;
} {
  switch (origin) {
    case 'archived_research':
      return { id: 'archived-research', generation: null, role: 'source' };
    case 'talkbank_ai_draft':
      return { id: 'talkbank-ai', generation: null, role: 'source' };
    case 'local_ai_draft':
      return { id: 'v1', generation: 'v1', role: 'primary' };
  }
}

function parseArchiveDocument(raw: unknown): ArchiveDocument | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== 'string'
    || typeof raw.title !== 'string'
    || typeof raw.description !== 'string'
    || !isDocumentCategory(raw.category)
  ) {
    return null;
  }
  if (raw.markdown !== undefined && typeof raw.markdown !== 'string') return null;
  const assets = parseSourceFileArray(raw.assets);
  if (!assets) return null;
  const doc: ArchiveDocument = {
    id: raw.id,
    title: raw.title,
    description: raw.description,
    category: raw.category,
    assets,
  };
  if (raw.markdown !== undefined) doc.markdown = raw.markdown;
  return doc;
}

function parseArchiveAsset(raw: unknown): ArchiveAsset | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.pathname !== 'string'
    || typeof raw.name !== 'string'
    || typeof raw.contentType !== 'string'
    || !isFiniteNonNegativeNumber(raw.bytes)
    || typeof raw.sha256 !== 'string'
  ) {
    return null;
  }
  return {
    pathname: raw.pathname,
    name: raw.name,
    contentType: raw.contentType,
    bytes: raw.bytes,
    sha256: raw.sha256,
  };
}

function mapStoredSession(raw: unknown): { session: Session; explicitSlug: boolean } {
  if (!isRecord(raw)) {
    throw new Error('Archive format mismatch');
  }
  if (
    typeof raw.id !== 'string'
    || !raw.id.trim()
    || (raw.slug !== undefined && (typeof raw.slug !== 'string' || !isValidSessionSlug(raw.slug)))
    || (raw.legacyId !== undefined && (typeof raw.legacyId !== 'string' || !raw.legacyId.trim()))
    || typeof raw.title !== 'string'
    || typeof raw.overview !== 'string'
    || !isStringArray(raw.topics)
    || !isStringArray(raw.dates)
    || !isStringArray(raw.ages)
    || (raw.inferredAge !== undefined && raw.inferredAge !== null && (typeof raw.inferredAge !== 'string' || !raw.inferredAge.trim()))
    || !Array.isArray(raw.audio)
    || (raw.preferredAudioId !== null && raw.preferredAudioId !== undefined && typeof raw.preferredAudioId !== 'string')
    || !Array.isArray(raw.moments)
    || !isStringArray(raw.limits)
    || typeof raw.association !== 'string'
  ) {
    throw new Error('Archive format mismatch');
  }

  const recordings: Recording[] = [];
  for (const item of raw.audio) {
    const parsed = parseRecording(item);
    if (!parsed) throw new Error('Archive format mismatch');
    recordings.push(parsed);
  }
  const moments: Moment[] = [];
  for (const item of raw.moments) {
    const parsed = parseMoment(item);
    if (!parsed) throw new Error('Archive format mismatch');
    moments.push(parsed);
  }

  let transcripts: SessionTranscript[];
  let defaultTranscriptId: string;
  let originalTranscriptId: string;
  let defaultTranscript: SessionTranscript;
  let originalTranscript: SessionTranscript;
  let sessionSourceName: string;
  let slugSourceName: string;

  if ('transcripts' in raw) {
    if (
      !Array.isArray(raw.transcripts)
      || raw.transcripts.length === 0
      || typeof raw.defaultTranscriptId !== 'string'
      || typeof raw.originalTranscriptId !== 'string'
      || (raw.sourceName !== undefined && typeof raw.sourceName !== 'string')
    ) {
      throw new Error('Archive format mismatch');
    }
    const parsedTranscripts: SessionTranscript[] = [];
    const byId = new Map<string, SessionTranscript>();
    for (const item of raw.transcripts) {
      const parsed = parseSessionTranscript(item);
      if (!parsed || byId.has(parsed.id)) {
        throw new Error('Archive format mismatch');
      }
      byId.set(parsed.id, parsed);
      parsedTranscripts.push(parsed);
    }
    const resolvedDefault = byId.get(raw.defaultTranscriptId);
    const resolvedOriginal = byId.get(raw.originalTranscriptId);
    if (!resolvedDefault || !resolvedOriginal) {
      throw new Error('Archive format mismatch');
    }
    if (resolvedDefault.role === 'comparison' || resolvedDefault.role === 'evaluation') {
      throw new Error('Archive format mismatch');
    }
    if (
      parsedTranscripts.some(transcript => transcript.transcriptOrigin === 'archived_research')
      && resolvedDefault.transcriptOrigin !== 'archived_research'
    ) {
      throw new Error('Archive format mismatch');
    }
    if (
      parsedTranscripts.some(transcript => transcript.role === 'evaluation')
      && !parsedTranscripts.some(transcript => transcript.transcriptOrigin === 'archived_research')
    ) {
      throw new Error('Archive format mismatch');
    }
    const sessionAge = raw.ages[0]?.trim() || (typeof raw.inferredAge === 'string' ? raw.inferredAge.trim() : null);
    for (const transcript of parsedTranscripts) {
      if (transcript.v2) {
        if (sessionAge === null && transcript.v2.insideMeasuredAgeRange) {
          throw new Error('Archive format mismatch');
        }
        if (transcript.v2.inferredAge && sessionAge && transcript.v2.inferredAge !== sessionAge) {
          throw new Error('Archive format mismatch');
        }
      }
    }
    transcripts = parsedTranscripts;
    defaultTranscriptId = raw.defaultTranscriptId;
    originalTranscriptId = raw.originalTranscriptId;
    defaultTranscript = resolvedDefault;
    originalTranscript = resolvedOriginal;
    sessionSourceName = defaultTranscript.sourceName;
    slugSourceName = typeof raw.sourceName === 'string' ? raw.sourceName : originalTranscript.sourceName;
  } else {
    if ('defaultTranscriptId' in raw || 'originalTranscriptId' in raw) {
      throw new Error('Archive format mismatch');
    }
    if (
      typeof raw.sourceName !== 'string'
      || !isTranscriptOrigin(raw.origin)
      || typeof raw.sourceSha256 !== 'string'
    ) {
      throw new Error('Archive format mismatch');
    }
    const meta = defaultLegacyTranscriptMetadata(raw.origin);
    const sources = parseSourceFileArray(raw.sources);
    const passages = parsePassageArray(raw.transcript, { origin: raw.origin, generation: meta.generation });
    if (!sources || !passages) {
      throw new Error('Archive format mismatch');
    }
    const legacyTranscript: SessionTranscript = {
      id: meta.id,
      transcriptOrigin: raw.origin,
      generation: meta.generation,
      role: meta.role,
      sourceName: raw.sourceName,
      sources,
      passages,
      sourceSha256: raw.sourceSha256,
    };
    transcripts = [legacyTranscript];
    defaultTranscriptId = legacyTranscript.id;
    originalTranscriptId = legacyTranscript.id;
    defaultTranscript = legacyTranscript;
    originalTranscript = legacyTranscript;
    sessionSourceName = raw.sourceName;
    slugSourceName = raw.sourceName;
  }

  const explicitSlug = typeof raw.slug === 'string';
  const resolvedSlug = typeof raw.slug === 'string' ? raw.slug : deriveSessionSlug(slugSourceName, raw.id);
  const resolvedLegacyId = typeof raw.legacyId === 'string' ? raw.legacyId.trim() : raw.id;
  const resolvedInferredAge = raw.ages.length > 0
    ? null
    : (typeof raw.inferredAge === 'string' ? raw.inferredAge.trim() : null);

  return {
    explicitSlug,
    session: {
      id: raw.id,
      slug: resolvedSlug,
      legacyId: resolvedLegacyId,
      sourceName: sessionSourceName,
      title: raw.title,
      overview: raw.overview,
      origin: defaultTranscript.transcriptOrigin,
      topics: raw.topics,
      dates: raw.dates,
      ages: raw.ages,
      // Keep source ages (`ages`) and filename-inferred ages strictly separate;
      // older v1 blobs without `inferredAge` default cleanly to `null`.
      inferredAge: resolvedInferredAge,
      recordings,
      preferredRecordingId: raw.preferredAudioId ?? null,
      sources: defaultTranscript.sources,
      moments,
      limits: raw.limits,
      transcript: defaultTranscript.passages,
      sourceSha256: defaultTranscript.sourceSha256,
      association: raw.association,
      transcripts,
      defaultTranscriptId,
      originalTranscriptId,
    },
  };
}

function disambiguateFallbackSlug(base: string, id: string, used: Set<string>): string {
  const idToken = normalizeSlugToken(id);
  if (idToken && !used.has(idToken)) return idToken;
  const combined = idToken ? `${base}-${idToken}` : base;
  if (!used.has(combined)) return combined;
  let suffix = 2;
  while (used.has(`${combined}-${suffix}`)) suffix += 1;
  return `${combined}-${suffix}`;
}

export function parseStoredArchiveData(raw: unknown): ArchiveData {
  if (!isRecord(raw)) {
    throw new Error('Archive format mismatch');
  }
  if (
    raw.version !== 1
    || typeof raw.generatedAt !== 'string'
    || !Array.isArray(raw.entries)
    || !Array.isArray(raw.documents)
    || !isRecord(raw.assets)
  ) {
    throw new Error('Archive format mismatch');
  }
  const documents: ArchiveDocument[] = [];
  for (const item of raw.documents) {
    const parsed = parseArchiveDocument(item);
    if (!parsed) throw new Error('Archive format mismatch');
    documents.push(parsed);
  }
  const assets: Record<string, ArchiveAsset> = {};
  for (const [key, item] of Object.entries(raw.assets)) {
    const parsed = parseArchiveAsset(item);
    if (!parsed) throw new Error('Archive format mismatch');
    assets[key] = parsed;
  }

  const mapped = raw.entries.map(mapStoredSession);
  // Reserve explicit slugs first so any fallback derivation never steals an explicit slug,
  // while rejecting duplicate explicit slugs as a format error.
  const explicitSlugs = new Set<string>();
  for (const item of mapped) {
    if (!item.explicitSlug) continue;
    if (explicitSlugs.has(item.session.slug)) {
      throw new Error('Archive format mismatch');
    }
    explicitSlugs.add(item.session.slug);
  }
  const usedSlugs = new Set<string>(explicitSlugs);
  const sessions = mapped.map(item => {
    if (item.explicitSlug) return item.session;
    const slug = usedSlugs.has(item.session.slug)
      ? disambiguateFallbackSlug(item.session.slug, item.session.id, usedSlugs)
      : item.session.slug;
    usedSlugs.add(slug);
    return slug === item.session.slug ? item.session : { ...item.session, slug };
  });
  return {
    version: 1,
    generatedAt: raw.generatedAt,
    sessions,
    documents,
    assets,
  };
}

export function buildCatalog(data: ArchiveData): Catalog {
  const topics = new Map<string, number>();
  for (const session of data.sessions) {
    for (const topic of session.topics) topics.set(topic, (topics.get(topic) ?? 0) + 1);
  }
  return {
    title: ARCHIVE_NAME,
    counts: {
      sessions: data.sessions.length,
      recordings: new Set(
        data.sessions.flatMap(session =>
          session.recordings.filter(recording => recording.kind !== 'listening-copy').map(recording => recording.id),
        ),
      ).size,
      moments: data.sessions.reduce((count, session) => count + session.moments.length, 0),
      original: data.sessions.filter(session => session.origin === 'archived_research').length,
      talkbankAi: data.sessions.filter(session => session.origin === 'talkbank_ai_draft').length,
      localAi: data.sessions.filter(session => session.origin === 'local_ai_draft').length,
    },
    topics: [...topics].sort((a, b) => a[0].localeCompare(b[0])).map(([name, count]) => ({ name, count })),
    documents: data.documents,
  };
}
