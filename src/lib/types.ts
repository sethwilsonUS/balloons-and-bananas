import type { LinguisticMarkerId, LinguisticSpeaker } from './linguistic-markers';

export type TranscriptOrigin = 'archived_research' | 'talkbank_ai_draft' | 'local_ai_draft';
export type TranscriptRole = 'source' | 'primary' | 'comparison' | 'evaluation';
export type PassageSpeakerKind = 'source' | 'ai';
export type LinguisticChildScope = 'source' | 'ai';
export interface LinguisticScopeCounts {
  sourceChildPassages: number;
  sourceChildSessions: number;
  aiChildPassages: number;
  aiChildSessions: number;
}
export type AiSpeakerDisplayLabel =
  | 'Child · AI label'
  | 'Father · AI label'
  | 'Other speaker · AI label'
  | 'Unknown speaker';
export type V2ModelKind = 'base' | 'fine_tuned';

export interface TranscriptAccuracyInterval {
  estimate: number;
  ci95: [number, number];
}

export interface TranscriptAccuracyMetrics {
  sourceSplit: string;
  gateReportPath: string | null;
  wer: TranscriptAccuracyInterval;
  cer: TranscriptAccuracyInterval;
  speakerPrecision: {
    Child: TranscriptAccuracyInterval;
    Father: TranscriptAccuracyInterval;
  };
  utteranceTimingF1: TranscriptAccuracyInterval & {
    toleranceMs: number;
  };
}

export interface TranscriptModelAgreement {
  status: string;
  comparisonAvailable: boolean;
  comparisonKind: string | null;
  comparisonTranscriptId: string | null;
  wordAgreement: number | null;
  characterAgreement: number | null;
  utteranceCountRatio: number | null;
  note: string;
}

export interface TranscriptEvaluationExhibit {
  isEvaluationExhibit: true;
  neverDefault: true;
  lockedTestDay: string;
  archivedTranscriptPath: string;
}

export interface TranscriptV2Metadata {
  reviewStatus: 'unreviewed_evaluated_ai';
  modelKind: V2ModelKind;
  hfRepo: string;
  modelRevision: string;
  adapterRevision: string | null;
  inferredAge: string | null;
  insideMeasuredAgeRange: boolean;
  measuredAgeMin: string;
  measuredAgeMax: string;
  ageRangeDisclosure: string;
  baseModelXxxCaveat: string | null;
  accuracy: TranscriptAccuracyMetrics | null;
  modelAgreement: TranscriptModelAgreement | null;
  evaluationExhibit: TranscriptEvaluationExhibit | null;
}

export interface Recording {
  id: string;
  name: string;
  format: string;
  duration: number;
  bytes: number;
  available: boolean;
  kind?: 'original' | 'listening-copy';
  derivedFromId?: string;
  encoding?: string;
}
export interface SourceFile { id: string; name: string; format: string; label: string }
export interface Moment { title: string; description: string; start: number | null; end: number | null; locator: string }
export interface Passage {
  text: string;
  start?: number | null;
  end?: number | null;
  speaker?: string;
  speakerKind?: PassageSpeakerKind;
}
export interface SessionTranscript {
  id: string;
  transcriptOrigin: TranscriptOrigin;
  generation: string | null;
  role: TranscriptRole;
  sourceName: string;
  sources: SourceFile[];
  passages: Passage[];
  sourceSha256: string;
  v2?: TranscriptV2Metadata;
}
export type SearchSort = 'age-asc' | 'age-desc' | 'relevance';
export interface Session {
  id: string;
  slug: string;
  legacyId: string;
  sourceName: string;
  title: string;
  overview: string;
  origin: TranscriptOrigin;
  topics: string[];
  dates: string[];
  ages: string[];
  inferredAge: string | null;
  recordings: Recording[];
  preferredRecordingId: string | null;
  sources: SourceFile[];
  moments: Moment[];
  limits: string[];
  transcript: Passage[];
  sourceSha256: string;
  association: string;
  transcripts: SessionTranscript[];
  defaultTranscriptId: string;
  originalTranscriptId: string;
}
export type SessionCard = Omit<
  Session,
  'transcript' | 'transcripts' | 'defaultTranscriptId' | 'originalTranscriptId' | 'moments' | 'limits' | 'sourceSha256' | 'association' | 'sources'
>;
export interface ArchiveDocument {
  id: string;
  title: string;
  description: string;
  category: 'overview' | 'research' | 'guide';
  markdown?: string;
  assets: SourceFile[];
}
export interface ArchiveAsset {
  pathname: string;
  name: string;
  contentType: string;
  bytes: number;
  sha256: string;
}
// Only the server loads ArchiveData. Asset paths and full text never enter public build assets.
export interface ArchiveData {
  version: 1;
  generatedAt: string;
  sessions: Session[];
  documents: ArchiveDocument[];
  assets: Record<string, ArchiveAsset>;
}
export interface Catalog {
  title: string;
  counts: { sessions: number; recordings: number; moments: number; original: number; talkbankAi: number; localAi: number };
  topics: Array<{ name: string; count: number }>;
  documents: ArchiveDocument[];
}
export type SearchPageSize = 18 | 36;
export type ConcordancePageSize = 50;
export interface SearchRequest {
  query?: string;
  topic?: string;
  origin?: TranscriptOrigin | '';
  ageMin?: number;
  ageMax?: number;
  page?: number;
  pageSize?: SearchPageSize;
  sort?: SearchSort;
  marker?: LinguisticMarkerId | '';
  speaker?: LinguisticSpeaker;
  aiChild?: boolean;
  widened?: boolean;
}
export interface ConcordanceRequest {
  query?: string;
  topic?: string;
  origin?: TranscriptOrigin | '';
  ageMin?: number;
  ageMax?: number;
  page?: number;
  pageSize?: ConcordancePageSize;
  marker?: LinguisticMarkerId | '';
  speaker?: LinguisticSpeaker;
  aiChild?: boolean;
  widened?: boolean;
}
export interface ConcordanceRow {
  sessionId: string;
  sessionSlug: string;
  sessionTitle: string;
  sourceName: string;
  origin: TranscriptOrigin;
  transcriptId: string;
  transcriptGeneration?: string | null;
  transcriptRole?: TranscriptRole;
  ages: string[];
  inferredAge: string | null;
  /** 1-based transcript passage number (`#p<N>`). */
  passageNumber: number;
  speaker: string | null;
  childScope?: LinguisticChildScope;
  start: number | null;
  leftContext: string;
  match: string;
  rightContext: string;
}
export interface ConcordanceResponse {
  rows: ConcordanceRow[];
  total: number;
  sessionCount: number;
  page: number;
  pages: number;
  pageSize: ConcordancePageSize;
  scopeCounts?: LinguisticScopeCounts;
}
export interface LinguisticEvidence {
  marker: LinguisticMarkerId;
  count: number;
  examples: Array<{ passageIndex: number; text: string; speaker?: string; start?: number | null }>;
}
export interface TranscriptSearchHit {
  transcriptId: string;
  transcriptOrigin: TranscriptOrigin;
  generation: string | null;
  role: TranscriptRole;
  sourceName: string;
  excerpt: string;
  /** 1-based transcript passage number when a specific passage matched. */
  matchedPassage?: number;
  linguisticEvidence?: LinguisticEvidence;
  linguisticChildScope?: LinguisticChildScope;
}
export interface SearchResult {
  session: SessionCard;
  excerpt: string;
  matchedIn: 'transcript' | 'guide' | 'browse';
  /** 1-based transcript passage number when `matchedIn === 'transcript'`. */
  matchedPassage?: number;
  /** Transcript ID targeted by `matchedPassage` or `linguisticEvidence`. */
  matchedTranscriptId?: string;
  /** Origin of `matchedTranscriptId`. */
  matchedTranscriptOrigin?: TranscriptOrigin;
  /** Generation of `matchedTranscriptId` (e.g. `v1`, `v2`), or null. */
  matchedTranscriptGeneration?: string | null;
  /** Role of `matchedTranscriptId`. */
  matchedTranscriptRole?: TranscriptRole;
  /** Per-transcript hits grouped under this session when widened search is active. */
  transcriptHits?: TranscriptSearchHit[];
  linguisticEvidence?: LinguisticEvidence;
  linguisticChildScope?: LinguisticChildScope;
}
export interface SearchResponse {
  results: SearchResult[];
  total: number;
  page: number;
  pages: number;
  pageSize: SearchPageSize;
  linguisticScopeCounts?: LinguisticScopeCounts;
}
