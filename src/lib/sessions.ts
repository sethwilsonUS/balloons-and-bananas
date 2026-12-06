import { filenameStem } from './age';
import { isValidTranscriptId, TRANSCRIPT_ID_RE } from './citations';
import { parseSessionHash } from './session-reading';
import type { Session, SessionTranscript, TranscriptOrigin, TranscriptRole } from './types';

export { isValidTranscriptId, TRANSCRIPT_ID_RE };

export const SESSION_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

const APPROVED_SLUG_OVERRIDES: Record<string, string> = {
  'transcripts-ai/0wav::011119d': '011119d',
  'transcripts-ai/0extra/82-supp::011119d': '011119d-82-supp',
};

export function isValidSessionSlug(value: string): boolean {
  return SESSION_SLUG_RE.test(value);
}

export function normalizeSlugToken(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * Derive a deterministic lower-case session slug from `sourceName` (falling back
 * to `fallbackId`) for older v1 archive.json blobs that predate stored `slug` fields.
 * Applies the same approved `011119d` collision resolution as `scripts/import-archive.py`.
 */
export function deriveSessionSlug(sourceName: string, fallbackId = ''): string {
  let normalized = sourceName.replace(/\\/g, '/');
  while (normalized.startsWith('./')) normalized = normalized.slice(2);
  normalized = normalized.replace(/^\/+/, '');
  const slash = normalized.lastIndexOf('/');
  const parent = slash >= 0 ? normalized.slice(0, slash) : '';
  const stem = filenameStem(normalized).toLowerCase();
  const override = APPROVED_SLUG_OVERRIDES[`${parent}::${stem}`];
  if (override) return override;
  const candidate = normalizeSlugToken(stem);
  if (candidate) return candidate;
  const fallback = normalizeSlugToken(fallbackId);
  return fallback || 'session';
}

export interface SessionLookupResult {
  session: Session;
  canonical: boolean;
}

/** Look up a session by its readable URL slug (case-insensitive, flagging non-canonical casing). */
export function findSessionBySlug(sessions: readonly Session[], rawSlug: string): SessionLookupResult | null {
  const trimmed = rawSlug.trim();
  if (!trimmed) return null;
  const lowered = trimmed.toLowerCase();
  const match = sessions.find(session => session.slug.toLowerCase() === lowered);
  if (!match) return null;
  return { session: match, canonical: match.slug === rawSlug };
}

/** Resolve a session's transcript by explicit ID, returning null if absent. */
export function getSessionTranscript(
  session: Pick<Session, 'transcripts'>,
  transcriptId: string,
): SessionTranscript | null {
  return session.transcripts.find(transcript => transcript.id === transcriptId) ?? null;
}

/** Resolve a session's default transcript per ADR 0006. */
export function getDefaultTranscript(
  session: Pick<Session, 'transcripts' | 'defaultTranscriptId'>,
): SessionTranscript {
  return getSessionTranscript(session, session.defaultTranscriptId) ?? session.transcripts[0];
}

/** Resolve a session's original transcript (the one legacy/unqualified links target). */
export function getOriginalTranscript(
  session: Pick<Session, 'transcripts' | 'originalTranscriptId'>,
): SessionTranscript {
  return getSessionTranscript(session, session.originalTranscriptId) ?? session.transcripts[0];
}

export type TranscriptSelectionSource = 'explicit' | 'pinned-hash' | 'default';

export interface ResolvedTranscriptSelection {
  transcript: SessionTranscript;
  source: TranscriptSelectionSource;
}

/**
 * Resolve which transcript of a session should be displayed given an optional
 * explicit URL `?transcript=` ID and an optional URL fragment (`#pN`, `#t=...`).
 *
 * Precedence:
 * 1. Explicit `?transcript=<id>` (returns `null` when unknown so the route can 404).
 * 2. Unqualified `#pN` or `#t=` fragment -> pinned to `originalTranscript` (ADR 0006).
 * 3. Otherwise -> `defaultTranscript`.
 */
export function resolveSessionTranscriptSelection(
  session: Pick<Session, 'transcripts' | 'defaultTranscriptId' | 'originalTranscriptId'>,
  options: { explicitTranscriptId?: string | null; hash?: string | null } = {},
): ResolvedTranscriptSelection | null {
  const rawExplicit = options.explicitTranscriptId?.trim() ?? '';
  if (rawExplicit) {
    const matched = getSessionTranscript(session, rawExplicit);
    return matched ? { transcript: matched, source: 'explicit' } : null;
  }

  const rawHash = options.hash?.trim() ?? '';
  if (rawHash) {
    const parsedHash = parseSessionHash(rawHash);
    if (parsedHash) {
      return { transcript: getOriginalTranscript(session), source: 'pinned-hash' };
    }
  }

  return { transcript: getDefaultTranscript(session), source: 'default' };
}

/** Order session transcripts deterministically: default first, original next, then remaining. */
export function getOrderedSessionTranscripts(
  session: Pick<Session, 'transcripts' | 'defaultTranscriptId' | 'originalTranscriptId'>,
): SessionTranscript[] {
  const defaultTx = getDefaultTranscript(session);
  const originalTx = getOriginalTranscript(session);
  const ordered: SessionTranscript[] = [defaultTx];
  if (originalTx.id !== defaultTx.id) {
    ordered.push(originalTx);
  }
  for (const transcript of session.transcripts) {
    if (transcript.id !== defaultTx.id && transcript.id !== originalTx.id) {
      ordered.push(transcript);
    }
  }
  return ordered;
}

export function formatTranscriptOriginLabel(origin: TranscriptOrigin): string {
  switch (origin) {
    case 'archived_research':
      return 'Archived research transcript';
    case 'talkbank_ai_draft':
      return 'TalkBank AI draft';
    case 'local_ai_draft':
      return 'Collection AI draft';
  }
}

export function formatTranscriptRoleLabel(role: TranscriptRole): string {
  switch (role) {
    case 'source':
      return 'source transcript';
    case 'primary':
      return 'primary transcript';
    case 'comparison':
      return 'comparison transcript';
    case 'evaluation':
      return 'evaluation transcript';
  }
}

/** Format a concise badge label for transcript origin, flagging AI drafts as unreviewed. */
export function formatTranscriptOriginBadge(origin: TranscriptOrigin): string {
  switch (origin) {
    case 'archived_research':
      return 'Archived research';
    case 'talkbank_ai_draft':
      return 'TalkBank AI draft (unreviewed)';
    case 'local_ai_draft':
      return 'Collection AI draft (unreviewed)';
  }
}

/** Format a concise human-readable descriptor naming origin, generation (if any), and role. */
export function formatTranscriptDescriptor(
  transcript: Pick<SessionTranscript, 'transcriptOrigin' | 'generation' | 'role'>,
): string {
  const origin = formatTranscriptOriginLabel(transcript.transcriptOrigin);
  const role = formatTranscriptRoleLabel(transcript.role);
  return transcript.generation
    ? `${origin}, generation ${transcript.generation}, ${role}`
    : `${origin}, ${role}`;
}

/** Format a concise transcript attribution label naming generation (if any), role, and ID. */
export function formatTranscriptAttribution(options: {
  transcriptId: string;
  generation?: string | null;
  role?: TranscriptRole;
}): string {
  const parts: string[] = [];
  if (options.generation?.trim()) {
    parts.push(`generation ${options.generation.trim()}`);
  }
  if (options.role) {
    parts.push(formatTranscriptRoleLabel(options.role));
  }
  parts.push(options.transcriptId);
  return parts.join(' · ');
}

/** Build a clean `/sessions/<slug>` URL preserving validated `transcript`, `from`, and `#hash`. */
export function buildSessionPageUrl(
  slug: string,
  options: { transcriptId?: string | null; from?: string | null; hash?: string | null } = {},
): string {
  const base = `/sessions/${encodeURIComponent(slug)}`;
  const params = new URLSearchParams();
  const transcriptId = options.transcriptId?.trim();
  if (transcriptId) {
    params.set('transcript', transcriptId);
  }
  const from = options.from?.trim();
  if (from) {
    params.set('from', from);
  }
  const query = params.toString();
  const rawHash = options.hash?.trim() ?? '';
  const hash = rawHash ? (rawHash.startsWith('#') ? rawHash : `#${rawHash}`) : '';
  return `${base}${query ? `?${query}` : ''}${hash}`;
}
