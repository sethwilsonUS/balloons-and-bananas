import { isValidAgeMonths, parseAgeMonthsParam } from './age';
import { isValidTranscriptId } from './citations';
import { CONCORDANCE_PAGE_SIZE, isConcordancePageSize } from './concordance';
import { isLinguisticMarkerId, isLinguisticSpeaker, type LinguisticMarkerId, type LinguisticSpeaker } from './linguistic-markers';
import { isSearchSort, isSearchView, isTranscriptOrigin, isTranscriptRole, pageSizeForView, type SearchView } from './results-view';
import type {
  ConcordanceRequest,
  ConcordanceResponse,
  ConcordanceRow,
  LinguisticChildScope,
  LinguisticEvidence,
  LinguisticScopeCounts,
  Recording,
  SearchPageSize,
  SearchRequest,
  SearchResponse,
  SearchResult,
  SearchSort,
  SessionCard,
  TranscriptOrigin,
  TranscriptRole,
  TranscriptSearchHit,
} from './types';

export const MAX_SEARCH_QUERY_LENGTH = 300;
export const MAX_SEARCH_TOPIC_LENGTH = 120;
export const MAX_SEARCH_PAGE = 100_000;

export interface SearchUrlState {
  query: string;
  topic: string;
  origin: TranscriptOrigin | '';
  marker: LinguisticMarkerId | '';
  speaker: LinguisticSpeaker;
  aiChild: boolean;
  ageMin: number | undefined;
  ageMax: number | undefined;
  sort: SearchSort;
  view: SearchView;
  page: number;
  widened: boolean;
}

export type RawSearchParams =
  | { get(name: string): string | null }
  | Record<string, string | string[] | undefined>;

const POSITIVE_INT_RE = /^[1-9]\d*$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string');
}

function isSearchParamsLike(params: RawSearchParams): params is { get(name: string): string | null } {
  return typeof (params as { get?: unknown }).get === 'function';
}

function readParam(params: RawSearchParams, key: string): string | null {
  if (isSearchParamsLike(params)) {
    return params.get(key);
  }
  const value = Object.hasOwn(params, key) ? params[key] : undefined;
  if (typeof value === 'string') return value;
  if (Array.isArray(value)) {
    return typeof value[0] === 'string' ? value[0] : null;
  }
  return null;
}

export function defaultSortForQuery(query: string): SearchSort {
  return query.trim() ? 'relevance' : 'age-asc';
}

/** Return true when the URL explicitly supplies a valid `sort` query parameter (not applicable in concordance view). */
export function hasExplicitSortParam(params: RawSearchParams): boolean {
  const rawView = readParam(params, 'view')?.trim() ?? '';
  if (rawView === 'concordance') return false;
  const rawSort = readParam(params, 'sort')?.trim() ?? '';
  return isSearchSort(rawSort);
}

/**
 * Default speaker scope for the active search view and marker:
 * - Active linguistic markers default to explicit CHI (`child`).
 * - Open concordance queries without a marker default to `any` speaker.
 * - Details/List views without a marker keep `child` as the inert default.
 */
export function defaultSpeakerForSearch(
  marker: LinguisticMarkerId | '',
  view: SearchView,
): LinguisticSpeaker {
  if (marker) return 'child';
  return view === 'concordance' ? 'any' : 'child';
}

/**
 * Resolve the sort order when the search query transitions between empty and non-empty.
 * Applies the query-dependent default (`relevance` / `age-asc`) only when no explicit
 * sort was selected in the URL, preserving an explicit `age-asc` or `age-desc` choice.
 */
export function resolveSortForQueryChange(
  currentSort: SearchSort,
  hadQuery: boolean,
  hasNextQuery: boolean,
  hasExplicitSort: boolean,
): SearchSort {
  if (!hadQuery && hasNextQuery) {
    return hasExplicitSort ? currentSort : 'relevance';
  }
  if (hadQuery && !hasNextQuery && !hasExplicitSort && currentSort === 'relevance') {
    return 'age-asc';
  }
  return currentSort;
}

function parsePageParam(raw: string | null): number {
  if (!raw) return 1;
  const trimmed = raw.trim();
  if (!POSITIVE_INT_RE.test(trimmed)) return 1;
  const parsed = Number(trimmed);
  if (!Number.isSafeInteger(parsed) || parsed < 1) return 1;
  return Math.min(MAX_SEARCH_PAGE, parsed);
}

/**
 * Parse `/search` URL query parameters into a validated `SearchUrlState`.
 * Invalid or out-of-range values are safely ignored and fall back to defaults,
 * matching `/api/search` validation.
 */
export function parseSearchUrlParams(
  params: RawSearchParams,
  options: { validTopics?: ReadonlySet<string> } = {},
): SearchUrlState {
  const rawQuery = readParam(params, 'q');
  const query = typeof rawQuery === 'string' ? rawQuery.trim().slice(0, MAX_SEARCH_QUERY_LENGTH) : '';

  const rawTopic = readParam(params, 'topic');
  const trimmedTopic = typeof rawTopic === 'string' ? rawTopic.trim() : '';
  const topic = trimmedTopic.length > 0
    && trimmedTopic.length <= MAX_SEARCH_TOPIC_LENGTH
    && (!options.validTopics || options.validTopics.has(trimmedTopic))
    ? trimmedTopic
    : '';

  const rawOrigin = readParam(params, 'origin')?.trim() ?? '';
  const origin: TranscriptOrigin | '' = isTranscriptOrigin(rawOrigin) ? rawOrigin : '';

  const rawView = readParam(params, 'view')?.trim() ?? '';
  const view: SearchView = isSearchView(rawView) ? rawView : 'details';

  const rawMarker = readParam(params, 'marker')?.trim() ?? '';
  const marker: LinguisticMarkerId | '' = isLinguisticMarkerId(rawMarker) ? rawMarker : '';

  const rawSpeaker = readParam(params, 'speaker')?.trim() ?? '';
  const speaker: LinguisticSpeaker = (marker || view === 'concordance') && isLinguisticSpeaker(rawSpeaker)
    ? rawSpeaker
    : defaultSpeakerForSearch(marker, view);

  let ageMin = parseAgeMonthsParam(readParam(params, 'ageMin'));
  let ageMax = parseAgeMonthsParam(readParam(params, 'ageMax'));
  if (ageMin !== undefined && ageMax !== undefined && ageMin > ageMax) {
    ageMin = undefined;
    ageMax = undefined;
  }

  const rawSort = readParam(params, 'sort')?.trim() ?? '';
  const sort: SearchSort = view === 'concordance'
    ? 'age-asc'
    : (isSearchSort(rawSort) ? rawSort : defaultSortForQuery(query));

  const page = parsePageParam(readParam(params, 'page'));

  const rawWidened = readParam(params, 'widened')?.trim().toLowerCase() ?? '';
  const widened = rawWidened === '1' || rawWidened === 'true';

  const rawAiChild = readParam(params, 'aiChild')?.trim().toLowerCase() ?? '';
  const aiChild = (Boolean(marker) || view === 'concordance')
    && speaker === 'child'
    && (rawAiChild === '1' || rawAiChild === 'true');

  return {
    query,
    topic,
    origin,
    marker,
    speaker,
    aiChild,
    ageMin,
    ageMax,
    sort,
    view,
    page,
    widened,
  };
}

export interface SerializeSearchUrlOptions {
  /** Keep `sort` in the serialized URL even when it matches the default for the current query. */
  explicitSort?: boolean;
}

/**
 * Serialize a `SearchUrlState` into canonical `URLSearchParams`, omitting default
 * values so shared URLs stay clean, stable, and round-trip identically.
 */
export function serializeSearchUrlParams(
  state: SearchUrlState,
  options: SerializeSearchUrlOptions = {},
): URLSearchParams {
  const params = new URLSearchParams();
  const query = state.query.trim().slice(0, MAX_SEARCH_QUERY_LENGTH);
  if (query) params.set('q', query);

  const topic = state.topic.trim();
  if (topic && topic.length <= MAX_SEARCH_TOPIC_LENGTH) params.set('topic', topic);

  if (isTranscriptOrigin(state.origin)) params.set('origin', state.origin);

  const view: SearchView = isSearchView(state.view) ? state.view : 'details';
  const marker = isLinguisticMarkerId(state.marker) ? state.marker : '';
  if (marker) {
    params.set('marker', marker);
    if (isLinguisticSpeaker(state.speaker) && state.speaker !== 'child') {
      params.set('speaker', state.speaker);
    }
  } else if (view === 'concordance' && state.speaker === 'child') {
    params.set('speaker', 'child');
  }

  const validMin = isValidAgeMonths(state.ageMin) ? state.ageMin : undefined;
  const validMax = isValidAgeMonths(state.ageMax) ? state.ageMax : undefined;
  if (!(validMin !== undefined && validMax !== undefined && validMin > validMax)) {
    if (validMin !== undefined) params.set('ageMin', String(validMin));
    if (validMax !== undefined) params.set('ageMax', String(validMax));
  }

  if (view !== 'concordance') {
    const defaultSort = defaultSortForQuery(query);
    if (isSearchSort(state.sort) && (options.explicitSort || state.sort !== defaultSort)) {
      params.set('sort', state.sort);
    }
  }

  if (view !== 'details') {
    params.set('view', view);
  }

  if (Number.isSafeInteger(state.page) && state.page > 1) {
    params.set('page', String(Math.min(MAX_SEARCH_PAGE, state.page)));
  }

  if (state.widened) {
    params.set('widened', '1');
  }

  if (state.aiChild && state.speaker === 'child' && (Boolean(marker) || view === 'concordance')) {
    params.set('aiChild', '1');
  }

  return params;
}

export function buildSearchHref(
  state: SearchUrlState,
  options: SerializeSearchUrlOptions = {},
): string {
  const query = serializeSearchUrlParams(state, options).toString();
  return query ? `/search?${query}` : '/search';
}

export function hasActiveSearchFilters(
  state: Pick<SearchUrlState, 'query' | 'topic' | 'origin' | 'marker' | 'ageMin' | 'ageMax'>
    & Partial<Pick<SearchUrlState, 'view' | 'speaker' | 'widened' | 'aiChild'>>,
): boolean {
  return Boolean(
    state.query.trim()
    || state.topic
    || state.origin
    || state.marker
    || (state.view === 'concordance' && state.speaker === 'child')
    || ((Boolean(state.marker) || state.view === 'concordance') && state.aiChild && (state.speaker ?? 'child') === 'child')
    || state.ageMin !== undefined
    || state.ageMax !== undefined
    || state.widened,
  );
}

export function searchRequestFromUrlState(state: SearchUrlState): SearchRequest {
  const sessionView = state.view === 'list' ? 'list' : 'details';
  const request: SearchRequest = {
    query: state.query,
    topic: state.topic,
    origin: state.origin,
    marker: state.marker,
    speaker: state.speaker,
    sort: state.sort,
    page: state.page,
    pageSize: pageSizeForView(sessionView),
  };
  if (isValidAgeMonths(state.ageMin)) request.ageMin = state.ageMin;
  if (isValidAgeMonths(state.ageMax)) request.ageMax = state.ageMax;
  if (state.widened) request.widened = true;
  if (state.aiChild && state.speaker === 'child' && Boolean(state.marker)) request.aiChild = true;
  return request;
}

export function concordanceRequestFromUrlState(state: SearchUrlState): ConcordanceRequest {
  const request: ConcordanceRequest = {
    query: state.query,
    topic: state.topic,
    origin: state.origin,
    marker: state.marker,
    speaker: state.speaker,
    page: state.page,
    pageSize: CONCORDANCE_PAGE_SIZE,
  };
  if (isValidAgeMonths(state.ageMin)) request.ageMin = state.ageMin;
  if (isValidAgeMonths(state.ageMax)) request.ageMax = state.ageMax;
  if (state.widened) request.widened = true;
  if (state.aiChild && state.speaker === 'child' && (state.view === 'concordance' || Boolean(state.marker))) {
    request.aiChild = true;
  }
  return request;
}

/** Validate that a `returnTo` path is a safe same-origin `/search` path (never protocol-relative or external). */
export function isSafeSearchReturnPath(value: string | undefined): value is string {
  if (typeof value !== 'string') return false;
  if (value === '/search') return true;
  if (!value.startsWith('/search?')) return false;
  if (value.startsWith('//') || /[\r\n]/.test(value)) return false;
  return true;
}

/**
 * Build a session link from `/search`, appending a validated `transcript`,
 * `?from=` search return path, and `#p<N>` fragment when targeting a passage.
 */
export function buildSessionHrefFromSearch(
  slug: string,
  options: { passage?: number; transcript?: string; returnTo?: string } = {},
): string {
  const base = `/sessions/${encodeURIComponent(slug)}`;
  const validPassage = typeof options.passage === 'number'
    && Number.isSafeInteger(options.passage)
    && options.passage >= 1
    ? options.passage
    : null;
  const params = new URLSearchParams();
  const cleanTranscript = options.transcript?.trim();
  if (cleanTranscript && isValidTranscriptId(cleanTranscript)) {
    params.set('transcript', cleanTranscript);
  }
  if (isSafeSearchReturnPath(options.returnTo)) {
    params.set('from', options.returnTo);
  }
  const query = params.toString();
  const passageHash = validPassage !== null ? `#p${validPassage}` : '';
  return `${base}${query ? `?${query}` : ''}${passageHash}`;
}

function parseRecording(raw: unknown): Recording | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== 'string'
    || typeof raw.name !== 'string'
    || typeof raw.format !== 'string'
    || typeof raw.duration !== 'number' || !Number.isFinite(raw.duration)
    || typeof raw.bytes !== 'number' || !Number.isFinite(raw.bytes)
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

function parseSessionCard(raw: unknown): SessionCard | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.id !== 'string'
    || typeof raw.slug !== 'string'
    || typeof raw.legacyId !== 'string'
    || typeof raw.sourceName !== 'string'
    || typeof raw.title !== 'string'
    || typeof raw.overview !== 'string'
    || !isTranscriptOrigin(raw.origin)
    || !isStringArray(raw.topics)
    || !isStringArray(raw.dates)
    || !isStringArray(raw.ages)
    || (raw.inferredAge !== null && typeof raw.inferredAge !== 'string')
    || !Array.isArray(raw.recordings)
    || (raw.preferredRecordingId !== null && typeof raw.preferredRecordingId !== 'string')
  ) {
    return null;
  }
  const recordings: Recording[] = [];
  for (const item of raw.recordings) {
    const parsed = parseRecording(item);
    if (!parsed) return null;
    recordings.push(parsed);
  }
  return {
    id: raw.id,
    slug: raw.slug,
    legacyId: raw.legacyId,
    sourceName: raw.sourceName,
    title: raw.title,
    overview: raw.overview,
    origin: raw.origin,
    topics: raw.topics,
    dates: raw.dates,
    ages: raw.ages,
    inferredAge: raw.inferredAge,
    recordings,
    preferredRecordingId: raw.preferredRecordingId,
  };
}

function parseLinguisticEvidence(raw: unknown): LinguisticEvidence | null {
  if (!isRecord(raw)) return null;
  if (
    !isLinguisticMarkerId(raw.marker)
    || typeof raw.count !== 'number' || !Number.isSafeInteger(raw.count) || raw.count < 0
    || !Array.isArray(raw.examples)
  ) {
    return null;
  }
  const examples: LinguisticEvidence['examples'] = [];
  for (const item of raw.examples) {
    if (!isRecord(item)) return null;
    if (
      typeof item.passageIndex !== 'number' || !Number.isSafeInteger(item.passageIndex) || item.passageIndex < 0
      || typeof item.text !== 'string'
    ) {
      return null;
    }
    if (item.speaker !== undefined && typeof item.speaker !== 'string') return null;
    if (item.start !== undefined && item.start !== null && (typeof item.start !== 'number' || !Number.isFinite(item.start))) {
      return null;
    }
    const example: LinguisticEvidence['examples'][number] = {
      passageIndex: item.passageIndex,
      text: item.text,
    };
    if (item.speaker !== undefined) example.speaker = item.speaker;
    if (item.start !== undefined) example.start = item.start;
    examples.push(example);
  }
  return {
    marker: raw.marker,
    count: raw.count,
    examples,
  };
}

function isLinguisticChildScope(value: unknown): value is LinguisticChildScope {
  return value === 'source' || value === 'ai';
}

function isNonNegativeSafeInt(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function parseLinguisticScopeCounts(raw: unknown): LinguisticScopeCounts | null {
  if (!isRecord(raw)) return null;
  const { sourceChildPassages, sourceChildSessions, aiChildPassages, aiChildSessions } = raw;
  if (
    !isNonNegativeSafeInt(sourceChildPassages)
    || !isNonNegativeSafeInt(sourceChildSessions)
    || !isNonNegativeSafeInt(aiChildPassages)
    || !isNonNegativeSafeInt(aiChildSessions)
  ) {
    return null;
  }
  if (sourceChildSessions > sourceChildPassages || (sourceChildPassages > 0 && sourceChildSessions === 0)) {
    return null;
  }
  if (aiChildSessions > aiChildPassages || (aiChildPassages > 0 && aiChildSessions === 0)) {
    return null;
  }
  return {
    sourceChildPassages,
    sourceChildSessions,
    aiChildPassages,
    aiChildSessions,
  };
}

function parseTranscriptSearchHit(raw: unknown): TranscriptSearchHit | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.transcriptId !== 'string'
    || !isValidTranscriptId(raw.transcriptId.trim())
    || !isTranscriptOrigin(raw.transcriptOrigin)
    || !isTranscriptRole(raw.role)
    || typeof raw.sourceName !== 'string'
    || typeof raw.excerpt !== 'string'
  ) {
    return null;
  }
  let generation: string | null;
  if (raw.transcriptOrigin === 'local_ai_draft') {
    if (typeof raw.generation !== 'string' || !raw.generation.trim()) return null;
    generation = raw.generation.trim();
  } else {
    if (raw.generation !== null && raw.generation !== undefined) return null;
    generation = null;
  }
  if (raw.matchedPassage !== undefined) {
    if (typeof raw.matchedPassage !== 'number' || !Number.isSafeInteger(raw.matchedPassage) || raw.matchedPassage < 1) {
      return null;
    }
  }
  let linguisticEvidence: LinguisticEvidence | undefined;
  if (raw.linguisticEvidence !== undefined) {
    const parsedEvidence = parseLinguisticEvidence(raw.linguisticEvidence);
    if (!parsedEvidence) return null;
    linguisticEvidence = parsedEvidence;
  }
  let linguisticChildScope: LinguisticChildScope | undefined;
  if (raw.linguisticChildScope !== undefined) {
    if (!isLinguisticChildScope(raw.linguisticChildScope) || !linguisticEvidence) return null;
    if (raw.linguisticChildScope === 'source' && raw.transcriptOrigin !== 'archived_research') return null;
    if (raw.linguisticChildScope === 'ai' && raw.transcriptOrigin === 'archived_research') return null;
    linguisticChildScope = raw.linguisticChildScope;
  }
  return {
    transcriptId: raw.transcriptId.trim(),
    transcriptOrigin: raw.transcriptOrigin,
    generation,
    role: raw.role,
    sourceName: raw.sourceName,
    excerpt: raw.excerpt,
    ...(raw.matchedPassage !== undefined ? { matchedPassage: raw.matchedPassage } : {}),
    ...(linguisticEvidence !== undefined ? { linguisticEvidence } : {}),
    ...(linguisticChildScope !== undefined ? { linguisticChildScope } : {}),
  };
}

function parseSearchResultItem(raw: unknown): SearchResult | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.excerpt !== 'string'
    || (raw.matchedIn !== 'transcript' && raw.matchedIn !== 'guide' && raw.matchedIn !== 'browse')
  ) {
    return null;
  }
  const session = parseSessionCard(raw.session);
  if (!session) return null;
  if (raw.matchedPassage !== undefined) {
    if (typeof raw.matchedPassage !== 'number' || !Number.isSafeInteger(raw.matchedPassage) || raw.matchedPassage < 1) {
      return null;
    }
  }
  let matchedTranscriptId: string | undefined;
  if (raw.matchedTranscriptId !== undefined) {
    if (typeof raw.matchedTranscriptId !== 'string') {
      return null;
    }
    const trimmedTranscriptId = raw.matchedTranscriptId.trim();
    if (!isValidTranscriptId(trimmedTranscriptId)) {
      return null;
    }
    matchedTranscriptId = trimmedTranscriptId;
  }
  let matchedTranscriptOrigin: TranscriptOrigin | undefined;
  if (raw.matchedTranscriptOrigin !== undefined) {
    if (!isTranscriptOrigin(raw.matchedTranscriptOrigin)) return null;
    matchedTranscriptOrigin = raw.matchedTranscriptOrigin;
  }
  let matchedTranscriptGeneration: string | null | undefined;
  if (raw.matchedTranscriptGeneration !== undefined) {
    if (raw.matchedTranscriptGeneration !== null && typeof raw.matchedTranscriptGeneration !== 'string') {
      return null;
    }
    matchedTranscriptGeneration = raw.matchedTranscriptGeneration;
  }
  let matchedTranscriptRole: TranscriptRole | undefined;
  if (raw.matchedTranscriptRole !== undefined) {
    if (!isTranscriptRole(raw.matchedTranscriptRole)) return null;
    matchedTranscriptRole = raw.matchedTranscriptRole;
  }
  let transcriptHits: TranscriptSearchHit[] | undefined;
  if (raw.transcriptHits !== undefined) {
    if (!Array.isArray(raw.transcriptHits)) return null;
    transcriptHits = [];
    for (const item of raw.transcriptHits) {
      const parsedHit = parseTranscriptSearchHit(item);
      if (!parsedHit) return null;
      transcriptHits.push(parsedHit);
    }
  }
  let linguisticEvidence: LinguisticEvidence | undefined;
  if (raw.linguisticEvidence !== undefined) {
    const parsedEvidence = parseLinguisticEvidence(raw.linguisticEvidence);
    if (!parsedEvidence) return null;
    linguisticEvidence = parsedEvidence;
  }
  let linguisticChildScope: LinguisticChildScope | undefined;
  if (raw.linguisticChildScope !== undefined) {
    if (!isLinguisticChildScope(raw.linguisticChildScope) || !linguisticEvidence) return null;
    const effectiveOrigin = matchedTranscriptOrigin ?? session.origin;
    if (raw.linguisticChildScope === 'source' && effectiveOrigin !== 'archived_research') return null;
    if (raw.linguisticChildScope === 'ai' && effectiveOrigin === 'archived_research') return null;
    linguisticChildScope = raw.linguisticChildScope;
  }
  if ((raw.matchedPassage !== undefined || linguisticEvidence !== undefined) && !matchedTranscriptId) {
    return null;
  }
  return {
    session,
    excerpt: raw.excerpt,
    matchedIn: raw.matchedIn,
    ...(raw.matchedPassage !== undefined ? { matchedPassage: raw.matchedPassage } : {}),
    ...(matchedTranscriptId !== undefined ? { matchedTranscriptId } : {}),
    ...(matchedTranscriptOrigin !== undefined ? { matchedTranscriptOrigin } : {}),
    ...(matchedTranscriptGeneration !== undefined ? { matchedTranscriptGeneration } : {}),
    ...(matchedTranscriptRole !== undefined ? { matchedTranscriptRole } : {}),
    ...(transcriptHits !== undefined ? { transcriptHits } : {}),
    ...(linguisticEvidence !== undefined ? { linguisticEvidence } : {}),
    ...(linguisticChildScope !== undefined ? { linguisticChildScope } : {}),
  };
}

/**
 * Runtime boundary validator for `/api/search` JSON responses.
 * Rejects malformed payloads before they can reach `SessionResults`.
 */
export function parseSearchResponse(raw: unknown): SearchResponse | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.total !== 'number' || !Number.isSafeInteger(raw.total) || raw.total < 0
    || typeof raw.page !== 'number' || !Number.isSafeInteger(raw.page) || raw.page < 1
    || typeof raw.pages !== 'number' || !Number.isSafeInteger(raw.pages) || raw.pages < 1
    || (raw.pageSize !== 18 && raw.pageSize !== 36)
    || !Array.isArray(raw.results)
  ) {
    return null;
  }
  let linguisticScopeCounts: LinguisticScopeCounts | undefined;
  if (raw.linguisticScopeCounts !== undefined) {
    const parsedCounts = parseLinguisticScopeCounts(raw.linguisticScopeCounts);
    if (!parsedCounts || parsedCounts.sourceChildSessions > raw.total || parsedCounts.aiChildSessions > raw.total) {
      return null;
    }
    linguisticScopeCounts = parsedCounts;
  }
  const results: SearchResult[] = [];
  for (const item of raw.results) {
    const parsed = parseSearchResultItem(item);
    if (!parsed) return null;
    results.push(parsed);
  }
  const pageSize: SearchPageSize = raw.pageSize;
  return {
    total: raw.total,
    page: raw.page,
    pages: raw.pages,
    pageSize,
    results,
    ...(linguisticScopeCounts !== undefined ? { linguisticScopeCounts } : {}),
  };
}

function parseConcordanceRow(raw: unknown): ConcordanceRow | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.sessionId !== 'string' || !raw.sessionId
    || typeof raw.sessionSlug !== 'string' || !raw.sessionSlug
    || typeof raw.sessionTitle !== 'string'
    || typeof raw.sourceName !== 'string'
    || !isTranscriptOrigin(raw.origin)
    || typeof raw.transcriptId !== 'string'
    || !isValidTranscriptId(raw.transcriptId.trim())
    || (raw.transcriptGeneration !== undefined && raw.transcriptGeneration !== null && typeof raw.transcriptGeneration !== 'string')
    || (raw.transcriptRole !== undefined && !isTranscriptRole(raw.transcriptRole))
    || !isStringArray(raw.ages)
    || (raw.inferredAge !== null && typeof raw.inferredAge !== 'string')
    || typeof raw.passageNumber !== 'number' || !Number.isSafeInteger(raw.passageNumber) || raw.passageNumber < 1
    || (raw.speaker !== null && typeof raw.speaker !== 'string')
    || (raw.start !== null && (typeof raw.start !== 'number' || !Number.isFinite(raw.start) || raw.start < 0))
    || typeof raw.leftContext !== 'string'
    || typeof raw.match !== 'string' || !raw.match
    || typeof raw.rightContext !== 'string'
  ) {
    return null;
  }
  const row: ConcordanceRow = {
    sessionId: raw.sessionId,
    sessionSlug: raw.sessionSlug,
    sessionTitle: raw.sessionTitle,
    sourceName: raw.sourceName,
    origin: raw.origin,
    transcriptId: raw.transcriptId.trim(),
    ages: raw.ages,
    inferredAge: raw.inferredAge,
    passageNumber: raw.passageNumber,
    speaker: raw.speaker,
    start: raw.start,
    leftContext: raw.leftContext,
    match: raw.match,
    rightContext: raw.rightContext,
  };
  if (raw.transcriptGeneration !== undefined) {
    row.transcriptGeneration = raw.transcriptGeneration;
  }
  if (raw.transcriptRole !== undefined) {
    row.transcriptRole = raw.transcriptRole;
  }
  if (raw.childScope !== undefined) {
    if (!isLinguisticChildScope(raw.childScope)) return null;
    if (raw.childScope === 'source' && raw.origin !== 'archived_research') return null;
    if (raw.childScope === 'ai' && (raw.origin === 'archived_research' || raw.speaker !== 'Child · AI label')) return null;
    row.childScope = raw.childScope;
  }
  return row;
}

/**
 * Runtime boundary validator for `/api/concordance` JSON responses.
 * Rejects malformed payloads before they can reach `ConcordanceTable`.
 */
export function parseConcordanceResponse(raw: unknown): ConcordanceResponse | null {
  if (!isRecord(raw)) return null;
  if (
    typeof raw.total !== 'number' || !Number.isSafeInteger(raw.total) || raw.total < 0
    || typeof raw.sessionCount !== 'number' || !Number.isSafeInteger(raw.sessionCount) || raw.sessionCount < 0
    || raw.sessionCount > raw.total
    || typeof raw.page !== 'number' || !Number.isSafeInteger(raw.page) || raw.page < 1
    || typeof raw.pages !== 'number' || !Number.isSafeInteger(raw.pages) || raw.pages < 1
    || raw.page > raw.pages
    || !isConcordancePageSize(raw.pageSize)
    || !Array.isArray(raw.rows)
    || raw.pages !== Math.max(1, Math.ceil(raw.total / raw.pageSize))
    || (raw.total > 0 && raw.sessionCount === 0)
  ) {
    return null;
  }
  let scopeCounts: LinguisticScopeCounts | undefined;
  if (raw.scopeCounts !== undefined) {
    const parsedCounts = parseLinguisticScopeCounts(raw.scopeCounts);
    if (
      !parsedCounts
      || parsedCounts.sourceChildPassages + parsedCounts.aiChildPassages !== raw.total
      || parsedCounts.sourceChildSessions > raw.sessionCount
      || parsedCounts.aiChildSessions > raw.sessionCount
    ) {
      return null;
    }
    scopeCounts = parsedCounts;
  }
  const expectedRowCount = raw.total === 0
    ? 0
    : raw.page < raw.pages
      ? raw.pageSize
      : raw.total - (raw.pages - 1) * raw.pageSize;
  if (raw.rows.length !== expectedRowCount) {
    return null;
  }
  const rows: ConcordanceRow[] = [];
  for (const item of raw.rows) {
    const parsed = parseConcordanceRow(item);
    if (!parsed) return null;
    rows.push(parsed);
  }
  return {
    rows,
    total: raw.total,
    sessionCount: raw.sessionCount,
    page: raw.page,
    pages: raw.pages,
    pageSize: raw.pageSize,
    ...(scopeCounts !== undefined ? { scopeCounts } : {}),
  };
}
