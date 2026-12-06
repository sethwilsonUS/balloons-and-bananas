import { createHash } from 'node:crypto';
import { passageSpeechText } from './linguistic-search';
import { isTranscriptOrigin, isTranscriptRole } from './results-view';
import { getDefaultTranscript, isValidTranscriptId } from './sessions';
import type { Session, SessionTranscript, TranscriptOrigin, TranscriptRole } from './types';

export const DEFAULT_EMBEDDING_MODEL_ID = 'openai/text-embedding-3-large';
export const DEFAULT_EMBEDDING_DIMENSIONS = 512;
export const DEFAULT_WINDOW_MAX_PASSAGES = 10;
export const DEFAULT_WINDOW_MAX_WORDS = 200;
export const DEFAULT_WINDOW_OVERLAP = 2;
export const DEFAULT_EMBEDDING_BATCH_SIZE = 128;

export type SemanticChunkKind = 'guide-overview' | 'guide-moment' | 'transcript-window';

export interface SemanticChunk {
  id: string;
  sessionId: string;
  kind: SemanticChunkKind;
  transcriptId?: string;
  transcriptOrigin?: TranscriptOrigin;
  generation?: string | null;
  role?: TranscriptRole;
  momentIndex?: number;
  passageStart?: number;
  passageEnd?: number;
  text: string;
  textSha256: string;
}

export interface SemanticIndexRecord {
  chunk: SemanticChunk;
  vector: number[];
}

export interface SemanticIndexManifest {
  version: 1;
  modelId: string;
  dimensions: number;
  createdAt: string;
  records: SemanticIndexRecord[];
}

export type SemanticEmbedder = (
  texts: readonly string[],
  options: { modelId: string; dimensions: number },
) => Promise<number[][]>;

export interface BuildSemanticIndexOptions {
  embedder: SemanticEmbedder;
  modelId?: string;
  dimensions?: number;
  previousIndex?: SemanticIndexManifest | null;
  batchSize?: number;
  now?: string;
}

export interface BuildSemanticIndexStats {
  totalChunks: number;
  embeddedChunks: number;
  reusedChunks: number;
  removedChunks: number;
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function countWords(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function resolveDefaultTranscript(session: Session): SessionTranscript | null {
  if (session.transcripts?.length) {
    return getDefaultTranscript(session);
  }
  if (!session.transcript.length) return null;
  return {
    id: session.defaultTranscriptId,
    transcriptOrigin: session.origin,
    generation: session.origin === 'local_ai_draft' ? 'v1' : null,
    role: session.origin === 'local_ai_draft' ? 'primary' : 'source',
    sourceName: session.sourceName,
    sources: session.sources,
    passages: session.transcript,
    sourceSha256: session.sourceSha256,
  };
}

/**
 * Extract semantic index chunks from each session's guide (overview + moments)
 * and its `defaultTranscript` ONLY. Non-default transcripts (earlier
 * generations, comparison, and evaluation transcripts) are never chunked or
 * embedded per ADR 0016.
 */
export function buildDefaultSemanticChunks(
  sessions: readonly Session[],
  options: {
    maxPassages?: number;
    maxWords?: number;
    overlapPassages?: number;
  } = {},
): SemanticChunk[] {
  const maxPassages = Math.max(1, Math.floor(options.maxPassages ?? DEFAULT_WINDOW_MAX_PASSAGES));
  const maxWords = Math.max(1, Math.floor(options.maxWords ?? DEFAULT_WINDOW_MAX_WORDS));
  const overlapPassages = Math.max(0, Math.min(maxPassages - 1, Math.floor(options.overlapPassages ?? DEFAULT_WINDOW_OVERLAP)));

  const chunks: SemanticChunk[] = [];

  for (const session of sessions) {
    const overview = session.overview.trim();
    if (overview) {
      chunks.push({
        id: `${session.id}::guide-overview`,
        sessionId: session.id,
        kind: 'guide-overview',
        text: overview,
        textSha256: sha256Hex(overview),
      });
    }

    for (let momentIndex = 0; momentIndex < session.moments.length; momentIndex += 1) {
      const moment = session.moments[momentIndex];
      const title = moment.title.trim();
      const description = moment.description.trim();
      const momentText = [title, description].filter(Boolean).join(': ');
      if (!momentText) continue;
      chunks.push({
        id: `${session.id}::guide-moment::${momentIndex}`,
        sessionId: session.id,
        kind: 'guide-moment',
        momentIndex,
        text: momentText,
        textSha256: sha256Hex(momentText),
      });
    }

    const defaultTx = resolveDefaultTranscript(session);
    if (!defaultTx) continue;

    const spokenPassages: Array<{ passageNumber: number; text: string; words: number }> = [];
    for (let index = 0; index < defaultTx.passages.length; index += 1) {
      const speech = passageSpeechText(defaultTx.passages[index], defaultTx.transcriptOrigin).trim();
      if (!speech) continue;
      spokenPassages.push({
        passageNumber: index + 1,
        text: speech,
        words: countWords(speech),
      });
    }

    let cursor = 0;
    while (cursor < spokenPassages.length) {
      let end = cursor;
      let wordTotal = 0;
      while (end < spokenPassages.length && end - cursor < maxPassages) {
        const nextWords = spokenPassages[end].words;
        if (end > cursor && wordTotal + nextWords > maxWords) {
          break;
        }
        wordTotal += nextWords;
        end += 1;
      }

      const slice = spokenPassages.slice(cursor, end);
      const passageStart = slice[0].passageNumber;
      const passageEnd = slice[slice.length - 1].passageNumber;
      const text = slice.map(item => item.text).join('\n');

      chunks.push({
        id: `${session.id}::transcript::${defaultTx.id}::p${passageStart}-${passageEnd}`,
        sessionId: session.id,
        kind: 'transcript-window',
        transcriptId: defaultTx.id,
        transcriptOrigin: defaultTx.transcriptOrigin,
        generation: defaultTx.generation,
        role: defaultTx.role,
        passageStart,
        passageEnd,
        text,
        textSha256: sha256Hex(text),
      });

      if (end >= spokenPassages.length) break;
      const step = Math.max(1, slice.length - overlapPassages);
      cursor += step;
    }
  }

  return chunks;
}

export function normalizeEmbeddingVector(vector: readonly number[], dimensions: number): number[] {
  if (vector.length !== dimensions) {
    throw new RangeError(`Expected embedding vector of length ${dimensions}, received ${vector.length}.`);
  }
  let sumSq = 0;
  for (const value of vector) {
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new RangeError('Embedding vector contains a non-finite number.');
    }
    sumSq += value * value;
  }
  if (sumSq === 0) {
    return vector.map(() => 0);
  }
  const norm = Math.sqrt(sumSq);
  return vector.map(value => value / norm);
}

/**
 * Build or incrementally update the semantic vector index for `sessions`:
 * - Embeds only each session's guide and `defaultTranscript` (ADR 0016).
 * - Reuses existing vectors when `modelId`, `dimensions`, `chunk.id`,
 *   `chunk.transcriptId`, and `chunk.textSha256` all match.
 * - Drops vectors from superseded `defaultTranscriptId`s or removed sessions
 *   and embeds the new default transcript's chunks cleanly.
 * - Records `modelId` and `dimensions` in the manifest per ADR 0001.
 */
export async function buildSemanticIndex(
  sessions: readonly Session[],
  options: BuildSemanticIndexOptions,
): Promise<{ index: SemanticIndexManifest; stats: BuildSemanticIndexStats }> {
  const modelId = (options.modelId ?? DEFAULT_EMBEDDING_MODEL_ID).trim();
  const dimensions = options.dimensions ?? DEFAULT_EMBEDDING_DIMENSIONS;
  if (!modelId) {
    throw new RangeError('Embedding modelId must be a non-empty string.');
  }
  if (!Number.isSafeInteger(dimensions) || dimensions < 1) {
    throw new RangeError('Embedding dimensions must be a positive integer.');
  }
  if (
    options.batchSize !== undefined
    && (typeof options.batchSize !== 'number' || !Number.isSafeInteger(options.batchSize) || options.batchSize < 1)
  ) {
    throw new RangeError('Embedding batchSize must be a positive integer.');
  }
  const batchSize = options.batchSize ?? DEFAULT_EMBEDDING_BATCH_SIZE;

  const chunks = buildDefaultSemanticChunks(sessions);
  const previous = options.previousIndex ?? null;
  const canReusePrevious = Boolean(
    previous
    && previous.modelId === modelId
    && previous.dimensions === dimensions,
  );

  const reusableByKey = new Map<string, SemanticIndexRecord>();
  if (canReusePrevious && previous) {
    for (const record of previous.records) {
      if (record.vector.length === dimensions) {
        reusableByKey.set(record.chunk.id, record);
      }
    }
  }

  const reusedRecords = new Map<string, SemanticIndexRecord>();
  const missingChunks: SemanticChunk[] = [];
  for (const chunk of chunks) {
    const existing = reusableByKey.get(chunk.id);
    if (
      existing
      && existing.chunk.textSha256 === chunk.textSha256
      && existing.chunk.transcriptId === chunk.transcriptId
      && existing.chunk.kind === chunk.kind
    ) {
      reusedRecords.set(chunk.id, { chunk, vector: [...existing.vector] });
    } else {
      missingChunks.push(chunk);
    }
  }

  const embeddedById = new Map<string, number[]>();
  for (let offset = 0; offset < missingChunks.length; offset += batchSize) {
    const batch = missingChunks.slice(offset, offset + batchSize);
    const vectors = await options.embedder(
      batch.map(chunk => chunk.text),
      { modelId, dimensions },
    );
    if (!Array.isArray(vectors) || vectors.length !== batch.length) {
      throw new Error(`Embedder returned ${Array.isArray(vectors) ? vectors.length : 0} vectors for ${batch.length} chunks.`);
    }
    for (let i = 0; i < batch.length; i += 1) {
      embeddedById.set(batch[i].id, normalizeEmbeddingVector(vectors[i], dimensions));
    }
  }

  const records: SemanticIndexRecord[] = chunks.map(chunk => {
    const reused = reusedRecords.get(chunk.id);
    if (reused) return reused;
    return {
      chunk,
      vector: embeddedById.get(chunk.id)!,
    };
  });

  const previousCount = previous?.records.length ?? 0;
  const removedChunks = Math.max(0, previousCount - reusedRecords.size);

  return {
    index: {
      version: 1,
      modelId,
      dimensions,
      createdAt: options.now ?? new Date().toISOString(),
      records,
    },
    stats: {
      totalChunks: chunks.length,
      embeddedChunks: missingChunks.length,
      reusedChunks: reusedRecords.size,
      removedChunks,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseSemanticChunk(raw: unknown): SemanticChunk | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== 'string' || !raw.id
    || typeof raw.sessionId !== 'string' || !raw.sessionId
    || (raw.kind !== 'guide-overview' && raw.kind !== 'guide-moment' && raw.kind !== 'transcript-window')
    || typeof raw.text !== 'string'
    || typeof raw.textSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(raw.textSha256)
  ) {
    return null;
  }
  const chunk: SemanticChunk = {
    id: raw.id,
    sessionId: raw.sessionId,
    kind: raw.kind,
    text: raw.text,
    textSha256: raw.textSha256,
  };
  if (raw.kind === 'guide-moment') {
    if (typeof raw.momentIndex !== 'number' || !Number.isSafeInteger(raw.momentIndex) || raw.momentIndex < 0) {
      return null;
    }
    chunk.momentIndex = raw.momentIndex;
  }
  if (raw.kind === 'transcript-window') {
    if (
      typeof raw.transcriptId !== 'string' || !isValidTranscriptId(raw.transcriptId)
      || !isTranscriptOrigin(raw.transcriptOrigin)
      || !isTranscriptRole(raw.role)
      || typeof raw.passageStart !== 'number' || !Number.isSafeInteger(raw.passageStart) || raw.passageStart < 1
      || typeof raw.passageEnd !== 'number' || !Number.isSafeInteger(raw.passageEnd) || raw.passageEnd < raw.passageStart
    ) {
      return null;
    }
    if (raw.transcriptOrigin === 'local_ai_draft') {
      if (typeof raw.generation !== 'string' || !raw.generation.trim()) return null;
      chunk.generation = raw.generation.trim();
    } else {
      if (raw.generation !== null && raw.generation !== undefined) return null;
      chunk.generation = null;
    }
    chunk.transcriptId = raw.transcriptId;
    chunk.transcriptOrigin = raw.transcriptOrigin;
    chunk.role = raw.role;
    chunk.passageStart = raw.passageStart;
    chunk.passageEnd = raw.passageEnd;
  }
  return chunk;
}

/**
 * Runtime boundary validator for serialized semantic index manifests.
 * Rejects mismatched vector dimensions, non-finite weights, or invalid chunks.
 */
export function parseSemanticIndexManifest(raw: unknown): SemanticIndexManifest | null {
  if (!isRecord(raw)) return null;
  if (
    raw.version !== 1
    || typeof raw.modelId !== 'string' || !raw.modelId.trim()
    || typeof raw.dimensions !== 'number' || !Number.isSafeInteger(raw.dimensions) || raw.dimensions < 1
    || typeof raw.createdAt !== 'string' || !raw.createdAt.trim()
    || !Array.isArray(raw.records)
  ) {
    return null;
  }
  const dimensions = raw.dimensions;
  const records: SemanticIndexRecord[] = [];
  for (const item of raw.records) {
    if (!isRecord(item)) return null;
    const chunk = parseSemanticChunk(item.chunk);
    if (!chunk || !Array.isArray(item.vector) || item.vector.length !== dimensions) return null;
    const vector: number[] = [];
    for (const weight of item.vector) {
      if (typeof weight !== 'number' || !Number.isFinite(weight)) return null;
      vector.push(weight);
    }
    records.push({ chunk, vector });
  }
  return {
    version: 1,
    modelId: raw.modelId.trim(),
    dimensions,
    createdAt: raw.createdAt.trim(),
    records,
  };
}
