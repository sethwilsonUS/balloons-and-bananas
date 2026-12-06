import MiniSearch, { type SearchResult as MiniSearchResult } from 'minisearch';
import { compareSessionsByAge, isValidAgeMonths, sessionMatchesAgeRange } from './age';
import { makeLinguisticSearch, makeWidenedLinguisticSearch } from './linguistic-search';
import { isSearchSort, SEARCH_SORTS, shortOverview } from './results-view';
import { getDefaultTranscript, getOrderedSessionTranscripts } from './sessions';
import type {
  ArchiveData,
  LinguisticChildScope,
  LinguisticEvidence,
  LinguisticScopeCounts,
  Passage,
  SearchPageSize,
  SearchRequest,
  SearchResponse,
  SearchResult,
  SearchSort,
  Session,
  SessionCard,
  SessionTranscript,
  TranscriptSearchHit,
} from './types';

export { isSearchSort, SEARCH_SORTS };

const fold = (s: string) => s.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toLocaleLowerCase();
const collapseWhitespace = (s: string) => s.replace(/\s+/g, ' ').trim();
const normalizeWords = (s: string) => fold(s).replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const SPACE_OR_PUNCTUATION = /[\n\r\p{Z}\p{P}]+/u;
const tokenizeQueryTerms = (query: string) => query.split(SPACE_OR_PUNCTUATION).map(fold).filter(Boolean);

export function isSearchPageSize(value: unknown): value is SearchPageSize {
  return value === 18 || value === 36;
}
export function sessionCard(session: Session): SessionCard {
  const {
    transcript: _t,
    transcripts: _ts,
    defaultTranscriptId: _dt,
    originalTranscriptId: _ot,
    moments: _m,
    limits: _l,
    sourceSha256: _s,
    association: _a,
    sources: _f,
    ...value
  } = session;
  return value;
}
function excerpt(text: string, terms: string[]) {
  if (!text.trim()) return '';
  const normalized = fold(text);
  const hits = terms.filter(Boolean).map(t => normalized.indexOf(t)).filter(n => n >= 0);
  if (!hits.length) return '';
  const at = Math.min(...hits);
  const start = Math.max(0, at - 85);
  return (start ? '…' : '') + collapseWhitespace(text.slice(start, start + 270)) + (start + 270 < text.length ? '…' : '');
}

function matchedTermsForField(hit: MiniSearchResult | undefined, field: string): string[] {
  if (!hit?.match) return [];
  return Object.entries(hit.match)
    .filter(([, fields]) => fields.includes(field))
    .map(([term]) => term);
}

function duplicatesOverview(candidate: string, overview: string): boolean {
  const normalizedCandidate = normalizeWords(candidate);
  const normalizedOverview = normalizeWords(overview);
  return Boolean(normalizedCandidate && normalizedOverview && normalizedOverview.includes(normalizedCandidate));
}

function momentDuplicatesOverview(moment: { title: string; description: string }, formatted: string, overview: string): boolean {
  return duplicatesOverview(formatted, overview)
    || (duplicatesOverview(moment.description, overview) && (!moment.title.trim() || duplicatesOverview(moment.title, overview)));
}

function pickTruncatedOverviewExcerpt(session: Session, queryTerms: string[], hit: MiniSearchResult | undefined): string {
  const overview = session.overview.trim();
  if (!overview) return '';
  const shortened = shortOverview(overview);
  if (shortened === overview) return '';
  const foldedOverview = fold(overview);
  const foldedShort = fold(shortened);
  const overviewTerms = [
    ...new Set([
      ...queryTerms.filter(term => foldedOverview.includes(term)),
      ...matchedTermsForField(hit, 'overview'),
    ]),
  ];
  const hiddenInList = overviewTerms.filter(term => !foldedShort.includes(term));
  if (!hiddenInList.length) return '';
  return excerpt(overview, hiddenInList);
}

function pickGuideExcerpt(session: Session, queryTerms: string[], hit: MiniSearchResult | undefined): string {
  if (session.moments.length) {
    const cardFieldsText = fold([session.title, session.sourceName, ...session.recordings.map(r => r.name), session.topics.join(' '), session.overview].join('\n'));
    const missingFromCard = queryTerms.filter(term => !cardFieldsText.includes(term));
    const momentMatchTerms = matchedTermsForField(hit, 'moments');
    const highlightTerms = [...new Set([...queryTerms, ...momentMatchTerms])];

    const moments = session.moments.map(moment => {
      const text = `${moment.title}: ${moment.description}`;
      const folded = fold(text);
      const exactQueryHits = queryTerms.filter(term => folded.includes(term)).length;
      const missingHits = missingFromCard.filter(term => folded.includes(term)).length;
      const matchedFieldHits = momentMatchTerms.filter(term => folded.includes(term)).length;
      return { moment, text, exactQueryHits, missingHits, matchedFieldHits };
    });

    // Prefer a moment that satisfies all query terms (without repeating overview or concatenating title).
    const fullMoment = moments.find(item =>
      queryTerms.length > 0 && item.exactQueryHits === queryTerms.length && !momentDuplicatesOverview(item.moment, item.text, session.overview),
    );
    if (fullMoment) return excerpt(fullMoment.text, highlightTerms);

    // If the query required terms not already visible on the card (title/overview/metadata),
    // show the moment that contributes the most of those terms.
    if (missingFromCard.length > 0) {
      const best = moments
        .filter(item => (item.missingHits > 0 || item.matchedFieldHits > 0) && !momentDuplicatesOverview(item.moment, item.text, session.overview))
        .sort((a, b) => (b.missingHits - a.missingHits) || (b.exactQueryHits - a.exactQueryHits) || (b.matchedFieldHits - a.matchedFieldHits))[0];
      if (best) return excerpt(best.text, [...new Set([...missingFromCard, ...highlightTerms])]);
    }

    // Handle fuzzy matches that landed solely in moments (not already visible in card metadata/overview).
    if (momentMatchTerms.length > 0) {
      const matchedFields = new Set(Object.values(hit?.match ?? {}).flat());
      const onlyInMoments = !matchedFields.has('title') && !matchedFields.has('overview') && !matchedFields.has('sourceName') && !matchedFields.has('topics');
      if (onlyInMoments) {
        const best = moments
          .filter(item => item.matchedFieldHits > 0 && !momentDuplicatesOverview(item.moment, item.text, session.overview))
          .sort((a, b) => b.matchedFieldHits - a.matchedFieldHits)[0];
        if (best) return excerpt(best.text, highlightTerms);
      }
    }
  }

  // If no moment qualified, keep an overview-only excerpt strictly when List view truncates
  // the matching term past shortOverview(); Details view still suppresses it as already visible.
  return pickTruncatedOverviewExcerpt(session, queryTerms, hit);
}

function pickTranscriptMatchForPassages(
  passages: readonly Passage[],
  queryTerms: string[],
  foldedGuideText: string,
  hit: MiniSearchResult | undefined,
): { excerpt: string; matchedPassage?: number } {
  const transcriptFieldTerms = matchedTermsForField(hit, 'transcript');
  const transcriptTerms = [...new Set([...queryTerms, ...transcriptFieldTerms])];
  const missingFromGuide = queryTerms.filter(term => !foldedGuideText.includes(term));

  let bestIndex = -1;
  let bestMissingHits = 0;
  let bestExactHits = 0;
  let bestMatchedHits = 0;

  for (let index = 0; index < passages.length; index += 1) {
    const text = passages[index]?.text ?? '';
    if (!text.trim()) continue;
    const folded = fold(text);
    const missingHits = missingFromGuide.filter(term => folded.includes(term)).length;
    const exactHits = queryTerms.filter(term => folded.includes(term)).length;
    const matchedHits = transcriptTerms.filter(term => folded.includes(term)).length;
    if (missingHits === 0 && exactHits === 0 && matchedHits === 0) continue;
    const isBetter = bestIndex === -1
      || missingHits > bestMissingHits
      || (missingHits === bestMissingHits && exactHits > bestExactHits)
      || (missingHits === bestMissingHits && exactHits === bestExactHits && matchedHits > bestMatchedHits);
    if (isBetter) {
      bestIndex = index;
      bestMissingHits = missingHits;
      bestExactHits = exactHits;
      bestMatchedHits = matchedHits;
    }
  }

  if (bestIndex >= 0) {
    const focusTerms = bestMissingHits > 0 ? missingFromGuide : transcriptTerms;
    return {
      excerpt: excerpt(passages[bestIndex].text, focusTerms),
      matchedPassage: bestIndex + 1,
    };
  }

  const transcript = passages.map(passage => passage.text).join('\n');
  return { excerpt: excerpt(transcript, transcriptTerms) };
}

function resolveDefaultTranscript(session: Session): SessionTranscript {
  if (session.transcripts?.length) {
    return getDefaultTranscript(session);
  }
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

function resolveSessionTranscripts(session: Session): SessionTranscript[] {
  if (session.transcripts?.length) {
    return getOrderedSessionTranscripts(session);
  }
  return [resolveDefaultTranscript(session)];
}

function sessionGuideText(session: Session): string {
  return [
    session.title,
    session.sourceName,
    ...session.recordings.map(r => r.name),
    session.topics.join(' '),
    session.overview,
    ...session.moments.map(moment => `${moment.title}: ${moment.description}`),
  ].join('\n');
}

function sessionGuideOnlyText(session: Session): string {
  return [
    session.title,
    ...session.recordings.map(r => r.name),
    session.topics.join(' '),
    session.overview,
    ...session.moments.map(moment => `${moment.title}: ${moment.description}`),
  ].join('\n');
}

function boundedEditDistance(a: string, b: string, maxDistance: number): number {
  if (Math.abs(a.length - b.length) > maxDistance) return maxDistance + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i += 1) {
    const curr = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      const val = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
      curr.push(val);
      if (val < rowMin) rowMin = val;
    }
    if (rowMin > maxDistance) return maxDistance + 1;
    prev = curr;
  }
  return prev[b.length];
}

function transcriptCoversAllQueryTerms(
  passages: readonly Passage[],
  terms: readonly string[],
  hit: MiniSearchResult | undefined,
): boolean {
  if (!terms.length) return false;
  const matchedFields = new Set(Object.values(hit?.match ?? {}).flat());
  if (!matchedFields.has('transcript')) return false;
  const foldedTranscript = fold(passages.map(passage => passage.text).join('\n'));
  const transcriptTokens = matchedTermsForField(hit, 'transcript');
  return terms.every(term => {
    if (foldedTranscript.includes(term)) return true;
    return transcriptTokens.some(token => {
      if (token.startsWith(term)) return true;
      const maxEdits = Math.floor(Math.max(term.length, token.length) * 0.2);
      return maxEdits > 0 && boundedEditDistance(term, token, maxEdits) <= maxEdits;
    });
  });
}

function transcriptSourceMatchesQuery(
  sourceName: string,
  terms: readonly string[],
  foldedGuideOnlyText: string,
  hit: MiniSearchResult | undefined,
): boolean {
  const matchedFields = new Set(Object.values(hit?.match ?? {}).flat());
  if (!matchedFields.has('sourceName')) return false;
  const foldedSource = fold(sourceName);
  const sourceTokens = matchedTermsForField(hit, 'sourceName');
  return terms.some(term => {
    if (foldedGuideOnlyText.includes(term)) return false;
    if (foldedSource.includes(term)) return true;
    return sourceTokens.some(token => {
      if (!foldedSource.includes(token)) return false;
      if (token.startsWith(term)) return true;
      const maxEdits = Math.floor(Math.max(term.length, token.length) * 0.2);
      return maxEdits > 0 && boundedEditDistance(term, token, maxEdits) <= maxEdits;
    });
  });
}

const MINISEARCH_OPTIONS = {
  fields: ['title', 'sourceName', 'topics', 'overview', 'moments', 'transcript'],
  idField: 'id',
  processTerm: fold,
  searchOptions: {
    boost: { title: 6, sourceName: 5, topics: 4, overview: 3, moments: 2 },
    prefix: true,
    fuzzy: 0.15,
    combineWith: 'AND' as const,
  },
};

export function makeSearch(data: ArchiveData) {
  const byId = new Map(data.sessions.map(session => [session.id, session]));
  const linguisticSearch = makeLinguisticSearch(data.sessions);
  const widenedLinguisticSearch = makeWidenedLinguisticSearch(data.sessions);

  const defaultIndex = new MiniSearch(MINISEARCH_OPTIONS);
  defaultIndex.addAll(data.sessions.map(session => {
    const defaultTx = resolveDefaultTranscript(session);
    return {
      id: session.id,
      title: session.title,
      sourceName: [defaultTx.sourceName, ...session.recordings.map(r => r.name)].join(' '),
      topics: session.topics.join(' '),
      overview: session.overview,
      moments: session.moments.map(moment => `${moment.title} ${moment.description}`).join('\n'),
      transcript: defaultTx.passages.map(passage => passage.text).join('\n'),
    };
  }));

  let widenedIndex: MiniSearch | undefined;
  let widenedDocs: Map<string, { session: Session; transcript: SessionTranscript }> | undefined;

  function ensureWidenedIndex() {
    if (widenedIndex && widenedDocs) {
      return { widenedIndex, widenedDocs };
    }
    const docs = new Map<string, { session: Session; transcript: SessionTranscript }>();
    const index = new MiniSearch(MINISEARCH_OPTIONS);
    const documents: Array<Record<string, string>> = [];
    let docSeq = 0;
    for (const session of data.sessions) {
      const ordered = resolveSessionTranscripts(session);
      const momentsText = session.moments.map(moment => `${moment.title} ${moment.description}`).join('\n');
      const topicsText = session.topics.join(' ');
      const recordingNames = session.recordings.map(r => r.name);
      for (const transcript of ordered) {
        const docId = String(docSeq++);
        docs.set(docId, { session, transcript });
        documents.push({
          id: docId,
          title: session.title,
          sourceName: [transcript.sourceName, ...recordingNames].join(' '),
          topics: topicsText,
          overview: session.overview,
          moments: momentsText,
          transcript: transcript.passages.map(passage => passage.text).join('\n'),
        });
      }
    }
    index.addAll(documents);
    widenedIndex = index;
    widenedDocs = docs;
    return { widenedIndex, widenedDocs };
  }

  function searchWidened(request: SearchRequest): SearchResponse {
    const pageSize: SearchPageSize = request.pageSize === 36 ? 36 : 18;
    const query = (request.query ?? '').trim().slice(0, 300);
    const terms = tokenizeQueryTerms(query);
    const ageMin = isValidAgeMonths(request.ageMin) ? request.ageMin : undefined;
    const ageMax = isValidAgeMonths(request.ageMax) ? request.ageMax : undefined;
    const speaker = request.speaker ?? 'child';
    const includeAiChild = Boolean(request.marker) && speaker === 'child' && Boolean(request.aiChild);
    const sourceLinguisticBySession = request.marker
      ? widenedLinguisticSearch(request.marker, speaker)
      : undefined;
    const aiLinguisticBySession = includeAiChild && request.marker
      ? widenedLinguisticSearch(request.marker, 'aiChild')
      : undefined;

    interface CandidateTranscript {
      transcript: SessionTranscript;
      hit?: MiniSearchResult;
      evidence?: LinguisticEvidence;
      childScope?: LinguisticChildScope;
    }
    interface SessionBucket {
      session: Session;
      hitsByTranscriptId: Map<string, MiniSearchResult>;
    }

    const buckets = new Map<string, SessionBucket>();
    if (query) {
      const widened = ensureWidenedIndex();
      const rawHits = widened.widenedIndex.search(query);
      for (const rawHit of rawHits) {
        const doc = widened.widenedDocs.get(String(rawHit.id));
        if (!doc) continue;
        let bucket = buckets.get(doc.session.id);
        if (!bucket) {
          bucket = {
            session: doc.session,
            hitsByTranscriptId: new Map(),
          };
          buckets.set(doc.session.id, bucket);
        }
        bucket.hitsByTranscriptId.set(doc.transcript.id, rawHit);
      }
    } else {
      for (const session of data.sessions) {
        buckets.set(session.id, {
          session,
          hitsByTranscriptId: new Map(),
        });
      }
    }

    const qualified: Array<{
      session: Session;
      bestScore: number;
      candidates: CandidateTranscript[];
    }> = [];
    const scopeCounts: LinguisticScopeCounts | undefined = includeAiChild
      ? { sourceChildPassages: 0, sourceChildSessions: 0, aiChildPassages: 0, aiChildSessions: 0 }
      : undefined;

    for (const bucket of buckets.values()) {
      const { session } = bucket;
      if (request.topic && !session.topics.includes(request.topic)) continue;
      if ((ageMin !== undefined || ageMax !== undefined) && !sessionMatchesAgeRange(session, ageMin, ageMax)) continue;

      const sessionSourceEvidence = sourceLinguisticBySession?.get(session.id);
      const sessionAiEvidence = aiLinguisticBySession?.get(session.id);
      if (sourceLinguisticBySession && !sessionSourceEvidence && !sessionAiEvidence) continue;

      const ordered = resolveSessionTranscripts(session);
      const candidates: CandidateTranscript[] = [];
      let bestScore = 0;
      let sessionHasSourceChild = false;
      let sessionHasAiChild = false;
      for (const transcript of ordered) {
        const hit = bucket.hitsByTranscriptId.get(transcript.id);
        if (query && !hit) continue;
        if (request.origin && transcript.transcriptOrigin !== request.origin) continue;
        const sourceEvidence = sessionSourceEvidence?.get(transcript.id);
        const aiEvidence = sessionAiEvidence?.get(transcript.id);
        const evidence = sourceEvidence ?? aiEvidence;
        if (sourceLinguisticBySession && !evidence) continue;
        const childScope: LinguisticChildScope | undefined = includeAiChild
          ? (sourceEvidence ? 'source' : aiEvidence ? 'ai' : undefined)
          : undefined;
        if (scopeCounts && sourceEvidence) {
          scopeCounts.sourceChildPassages += sourceEvidence.count;
          sessionHasSourceChild = true;
        } else if (scopeCounts && aiEvidence) {
          scopeCounts.aiChildPassages += aiEvidence.count;
          sessionHasAiChild = true;
        }
        if (hit && hit.score > bestScore) {
          bestScore = hit.score;
        }
        candidates.push({
          transcript,
          hit,
          evidence,
          childScope,
        });
      }
      if (candidates.length === 0) continue;
      if (scopeCounts) {
        if (sessionHasSourceChild) scopeCounts.sourceChildSessions += 1;
        if (sessionHasAiChild) scopeCounts.aiChildSessions += 1;
      }
      qualified.push({ session, bestScore, candidates });
    }

    const sort: SearchSort = request.sort ?? (query ? 'relevance' : 'age-asc');
    if (sort === 'relevance' && query) {
      qualified.sort((a, b) => (b.bestScore - a.bestScore) || compareSessionsByAge(a.session, b.session, 'asc'));
    } else {
      const direction = sort === 'age-desc' ? 'desc' : 'asc';
      qualified.sort((a, b) => compareSessionsByAge(a.session, b.session, direction));
    }

    const pages = Math.max(1, Math.ceil(qualified.length / pageSize));
    const page = Math.min(pages, Math.max(1, Math.floor(Number.isFinite(request.page) ? request.page! : 1)));
    const pageSlice = qualified.slice((page - 1) * pageSize, page * pageSize);

    const results: SearchResult[] = pageSlice.map(({ session, candidates }) => {
      if (!query) {
        const transcriptHits: TranscriptSearchHit[] = [];
        if (request.marker) {
          for (const candidate of candidates) {
            if (!candidate.evidence) continue;
            transcriptHits.push({
              transcriptId: candidate.transcript.id,
              transcriptOrigin: candidate.transcript.transcriptOrigin,
              generation: candidate.transcript.generation,
              role: candidate.transcript.role,
              sourceName: candidate.transcript.sourceName,
              excerpt: '',
              linguisticEvidence: candidate.evidence,
              ...(candidate.childScope ? { linguisticChildScope: candidate.childScope } : {}),
            });
          }
        } else if (
          request.origin
          && (
            candidates.length > 1
            || candidates.some(
              candidate =>
                candidate.transcript.transcriptOrigin !== session.origin
                || candidate.transcript.id !== session.defaultTranscriptId,
            )
          )
        ) {
          for (const candidate of candidates) {
            transcriptHits.push({
              transcriptId: candidate.transcript.id,
              transcriptOrigin: candidate.transcript.transcriptOrigin,
              generation: candidate.transcript.generation,
              role: candidate.transcript.role,
              sourceName: candidate.transcript.sourceName,
              excerpt: '',
            });
          }
        }

        const primaryEvidence = transcriptHits[0];
        return {
          session: sessionCard(session),
          excerpt: '',
          matchedIn: 'browse',
          ...(primaryEvidence?.linguisticEvidence
            ? {
                matchedTranscriptId: primaryEvidence.transcriptId,
                matchedTranscriptOrigin: primaryEvidence.transcriptOrigin,
                matchedTranscriptGeneration: primaryEvidence.generation,
                matchedTranscriptRole: primaryEvidence.role,
                linguisticEvidence: primaryEvidence.linguisticEvidence,
                ...(primaryEvidence.linguisticChildScope ? { linguisticChildScope: primaryEvidence.linguisticChildScope } : {}),
              }
            : {}),
          ...(transcriptHits.length > 0 ? { transcriptHits } : {}),
        };
      }

      const foldedGuideOnlyText = fold(sessionGuideOnlyText(session));
      const anyTranscriptMatchedField = candidates.some(candidate =>
        new Set(Object.values(candidate.hit?.match ?? {}).flat()).has('transcript'),
      );
      const anySourceMatchedField = candidates.some(candidate =>
        transcriptSourceMatchesQuery(candidate.transcript.sourceName, terms, foldedGuideOnlyText, candidate.hit),
      );
      const inGuide = terms.every(t => foldedGuideOnlyText.includes(t)) || (!anyTranscriptMatchedField && !anySourceMatchedField);

      const transcriptHits: TranscriptSearchHit[] = [];
      for (const candidate of candidates) {
        const { transcript, hit, evidence, childScope } = candidate;
        const sourceMatched = transcriptSourceMatchesQuery(transcript.sourceName, terms, foldedGuideOnlyText, hit);

        // Surface a transcript hit only when that transcript covers EVERY query term itself
        // (never letting guide-only words attribute a partial transcript match).
        if (transcriptCoversAllQueryTerms(transcript.passages, terms, hit)) {
          const match = pickTranscriptMatchForPassages(
            transcript.passages,
            terms,
            inGuide ? '' : foldedGuideOnlyText,
            hit,
          );
          transcriptHits.push({
            transcriptId: transcript.id,
            transcriptOrigin: transcript.transcriptOrigin,
            generation: transcript.generation,
            role: transcript.role,
            sourceName: transcript.sourceName,
            excerpt: match.excerpt,
            ...(match.matchedPassage !== undefined ? { matchedPassage: match.matchedPassage } : {}),
            ...(evidence ? { linguisticEvidence: evidence } : {}),
            ...(childScope ? { linguisticChildScope: childScope } : {}),
          });
        } else if (sourceMatched || evidence) {
          transcriptHits.push({
            transcriptId: transcript.id,
            transcriptOrigin: transcript.transcriptOrigin,
            generation: transcript.generation,
            role: transcript.role,
            sourceName: transcript.sourceName,
            excerpt: '',
            ...(evidence ? { linguisticEvidence: evidence } : {}),
            ...(childScope ? { linguisticChildScope: childScope } : {}),
          });
        }
      }

      if (inGuide || transcriptHits.length === 0) {
        const primaryEvidence = transcriptHits.find(item => item.linguisticEvidence);
        return {
          session: sessionCard(session),
          excerpt: pickGuideExcerpt(session, terms, candidates[0]?.hit),
          matchedIn: 'guide',
          ...(primaryEvidence?.linguisticEvidence
            ? {
                matchedTranscriptId: primaryEvidence.transcriptId,
                matchedTranscriptOrigin: primaryEvidence.transcriptOrigin,
                matchedTranscriptGeneration: primaryEvidence.generation,
                matchedTranscriptRole: primaryEvidence.role,
                linguisticEvidence: primaryEvidence.linguisticEvidence,
                ...(primaryEvidence.linguisticChildScope ? { linguisticChildScope: primaryEvidence.linguisticChildScope } : {}),
              }
            : {}),
          ...(transcriptHits.length > 0 ? { transcriptHits } : {}),
        };
      }

      const primaryHit = transcriptHits[0];
      return {
        session: sessionCard(session),
        excerpt: primaryHit.excerpt,
        matchedIn: 'transcript',
        ...(primaryHit.matchedPassage !== undefined ? { matchedPassage: primaryHit.matchedPassage } : {}),
        ...(primaryHit.matchedPassage !== undefined || primaryHit.linguisticEvidence !== undefined || primaryHit.transcriptId
          ? {
              matchedTranscriptId: primaryHit.transcriptId,
              matchedTranscriptOrigin: primaryHit.transcriptOrigin,
              matchedTranscriptGeneration: primaryHit.generation,
              matchedTranscriptRole: primaryHit.role,
            }
          : {}),
        ...(primaryHit.linguisticEvidence ? { linguisticEvidence: primaryHit.linguisticEvidence } : {}),
        ...(primaryHit.linguisticChildScope ? { linguisticChildScope: primaryHit.linguisticChildScope } : {}),
        ...(transcriptHits.length > 0 ? { transcriptHits } : {}),
      };
    });

    return {
      total: qualified.length,
      page,
      pages,
      pageSize,
      results,
      ...(scopeCounts ? { linguisticScopeCounts: scopeCounts } : {}),
    };
  }

  return function search(request: SearchRequest): SearchResponse {
    if (request.widened) {
      return searchWidened(request);
    }

    // The route rejects invalid sizes and ages. Keep direct callers bounded as well.
    const pageSize: SearchPageSize = request.pageSize === 36 ? 36 : 18;
    const query = (request.query ?? '').trim().slice(0, 300);
    const terms = tokenizeQueryTerms(query);
    const rawHits = query ? defaultIndex.search(query) : [];
    const hitById = new Map(rawHits.map(r => [String(r.id), r]));
    let sessions = query ? rawHits.map(r => byId.get(r.id)!).filter(Boolean) : [...data.sessions];
    if (request.origin) sessions = sessions.filter(session => session.origin === request.origin);
    if (request.topic) sessions = sessions.filter(session => session.topics.includes(request.topic!));
    const ageMin = isValidAgeMonths(request.ageMin) ? request.ageMin : undefined;
    const ageMax = isValidAgeMonths(request.ageMax) ? request.ageMax : undefined;
    if (ageMin !== undefined || ageMax !== undefined) {
      sessions = sessions.filter(session => sessionMatchesAgeRange(session, ageMin, ageMax));
    }
    const speaker = request.speaker ?? 'child';
    const includeAiChild = Boolean(request.marker) && speaker === 'child' && Boolean(request.aiChild);
    const linguisticMatches = request.marker ? linguisticSearch(request.marker, speaker) : undefined;
    const aiLinguisticMatches = includeAiChild && request.marker ? linguisticSearch(request.marker, 'aiChild') : undefined;
    if (linguisticMatches) {
      sessions = sessions.filter(session => linguisticMatches.has(session.id) || Boolean(aiLinguisticMatches?.has(session.id)));
    }
    const scopeCounts: LinguisticScopeCounts | undefined = includeAiChild
      ? { sourceChildPassages: 0, sourceChildSessions: 0, aiChildPassages: 0, aiChildSessions: 0 }
      : undefined;
    if (scopeCounts) {
      for (const session of sessions) {
        const sourceEv = linguisticMatches?.get(session.id);
        const aiEv = aiLinguisticMatches?.get(session.id);
        if (sourceEv) {
          scopeCounts.sourceChildSessions += 1;
          scopeCounts.sourceChildPassages += sourceEv.count;
        } else if (aiEv) {
          scopeCounts.aiChildSessions += 1;
          scopeCounts.aiChildPassages += aiEv.count;
        }
      }
    }
    const sort: SearchSort = request.sort ?? (query ? 'relevance' : 'age-asc');
    if (sort !== 'relevance' || !query) {
      const direction = sort === 'age-desc' ? 'desc' : 'asc';
      sessions.sort((a, b) => compareSessionsByAge(a, b, direction));
    }
    const pages = Math.max(1, Math.ceil(sessions.length / pageSize));
    const page = Math.min(pages, Math.max(1, Math.floor(Number.isFinite(request.page) ? request.page! : 1)));
    return {
      total: sessions.length,
      page,
      pages,
      pageSize,
      ...(scopeCounts ? { linguisticScopeCounts: scopeCounts } : {}),
      results: sessions.slice((page - 1) * pageSize, page * pageSize).map(session => {
        const defaultTx = resolveDefaultTranscript(session);
        const sourceEv = linguisticMatches?.get(session.id);
        const aiEv = aiLinguisticMatches?.get(session.id);
        const evidence = sourceEv ?? aiEv;
        const childScope: LinguisticChildScope | undefined = includeAiChild && evidence
          ? (sourceEv ? 'source' : 'ai')
          : undefined;
        const linguistic = evidence
          ? {
              linguisticEvidence: evidence,
              ...(childScope ? { linguisticChildScope: childScope } : {}),
            }
          : {};
        const defaultTranscriptMeta = {
          matchedTranscriptId: defaultTx.id,
          matchedTranscriptOrigin: defaultTx.transcriptOrigin,
          matchedTranscriptGeneration: defaultTx.generation,
          matchedTranscriptRole: defaultTx.role,
        };
        if (!query) {
          return {
            session: sessionCard(session),
            excerpt: '',
            matchedIn: 'browse',
            ...(evidence ? defaultTranscriptMeta : {}),
            ...linguistic,
          };
        }
        const hit = hitById.get(session.id);
        const matchedFields = new Set(Object.values(hit?.match ?? {}).flat());
        const foldedGuideText = fold(sessionGuideText(session));
        const inGuide = terms.every(t => foldedGuideText.includes(t)) || !matchedFields.has('transcript');
        if (inGuide) {
          return {
            session: sessionCard(session),
            excerpt: pickGuideExcerpt(session, terms, hit),
            matchedIn: 'guide',
            ...(evidence ? defaultTranscriptMeta : {}),
            ...linguistic,
          };
        }
        const transcriptMatch = pickTranscriptMatchForPassages(defaultTx.passages, terms, foldedGuideText, hit);
        return {
          session: sessionCard(session),
          excerpt: transcriptMatch.excerpt,
          matchedIn: 'transcript',
          ...(transcriptMatch.matchedPassage !== undefined ? { matchedPassage: transcriptMatch.matchedPassage } : {}),
          ...(transcriptMatch.matchedPassage !== undefined || evidence ? defaultTranscriptMeta : {}),
          ...linguistic,
        };
      }),
    };
  };
}
