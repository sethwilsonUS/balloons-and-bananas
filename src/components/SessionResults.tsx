import { ArrowRight } from 'lucide-react';
import { trackArchiveEvent } from '../lib/analytics';
import { linguisticMarkers, type LinguisticSpeaker } from '../lib/linguistic-markers';
import { shortOverview, visibleExcerpt, type SessionView } from '../lib/results-view';
import { buildSessionHrefFromSearch } from '../lib/search-params';
import { formatTranscriptAttribution, formatTranscriptOriginBadge } from '../lib/sessions';
import { isAiSpeakerAbstention, isAiSpeakerDisplayLabel } from '../lib/v2-disclosures';
import { getSessionAudioStatus } from '../lib/sessions-browse';
import type { LinguisticEvidence, SearchResult, TranscriptOrigin, TranscriptRole, TranscriptSearchHit } from '../lib/types';
import { timeLabel } from './api';
import CatalogRecord from './CatalogRecord';
import { TopicLabels } from './TopicThemes';

export type { SessionView };

function formatTranscriptTag(options: {
  transcriptId?: string;
  origin: TranscriptOrigin;
  generation?: string | null;
  role?: TranscriptRole;
}): string | null {
  if (!options.transcriptId) return null;
  const originLabel = formatTranscriptOriginBadge(options.origin);
  const descriptor = formatTranscriptAttribution({
    transcriptId: options.transcriptId,
    generation: options.generation,
    role: options.role,
  });
  return `${originLabel} · ${descriptor}`;
}

function SearchExcerpt({
  result,
  excerpt,
}: {
  result: SearchResult;
  excerpt: string;
}) {
  if (result.matchedIn === 'browse' || !excerpt) return null;
  const transcriptTag = result.matchedIn === 'transcript'
    ? formatTranscriptTag({
        transcriptId: result.matchedTranscriptId,
        origin: result.matchedTranscriptOrigin ?? result.session.origin,
        generation: result.matchedTranscriptGeneration,
        role: result.matchedTranscriptRole,
      })
    : null;
  return (
    <div className="search-excerpt">
      <span className="excerpt-label">{result.matchedIn === 'transcript' ? 'From the transcript' : 'From the guide'}</span>
      {result.matchedIn === 'transcript' && result.matchedPassage !== undefined && (
        <span className="excerpt-passage-tag">{` · Passage ${result.matchedPassage}`}</span>
      )}
      {transcriptTag && (
        <span className="excerpt-transcript-tag">{` · ${transcriptTag}`}</span>
      )}
      <p>{excerpt}</p>
    </div>
  );
}

function MatchingPassages({
  sessionId,
  sessionSlug,
  sessionTitle,
  transcriptId,
  transcriptOrigin,
  transcriptGeneration,
  transcriptRole,
  evidence,
  speaker,
  view,
  returnTo,
  onBeforeSessionNavigate,
}: {
  sessionId: string;
  sessionSlug: string;
  sessionTitle: string;
  transcriptId?: string;
  transcriptOrigin: TranscriptOrigin;
  transcriptGeneration?: string | null;
  transcriptRole?: TranscriptRole;
  evidence?: LinguisticEvidence;
  speaker: LinguisticSpeaker;
  view: SessionView;
  returnTo?: string;
  onBeforeSessionNavigate?: () => void;
}) {
  if (!evidence) return null;
  const definition = linguisticMarkers.find(item => item.id === evidence.marker);
  const transcriptTag = formatTranscriptTag({
    transcriptId,
    origin: transcriptOrigin,
    generation: transcriptGeneration,
    role: transcriptRole,
  });
  return (
    <div className="linguistic-evidence">
      <p className="linguistic-evidence-heading">
        <strong>{definition?.label || 'Linguistic marker'}</strong>
        <span>{evidence.count.toLocaleString()} matching {evidence.count === 1 ? 'passage' : 'passages'}</span>
      </p>
      <p className="small muted linguistic-evidence-kind">
        {definition?.kind === 'chat' ? 'Source CHAT notation' : 'Automatic text-pattern matches'} · {speaker === 'child' ? 'Seth (CHI) only' : 'Any speaker / unidentified'}
        {transcriptTag ? ` · ${transcriptTag}` : ''}
        {evidence.count > evidence.examples.length ? ` · showing ${evidence.examples.length} examples` : ''}
      </p>
      <ol className="linguistic-examples">
        {evidence.examples.map(example => {
          const passageNumber = example.passageIndex + 1;
          const href = buildSessionHrefFromSearch(sessionSlug, {
            passage: passageNumber,
            transcript: transcriptId,
            returnTo,
          });
          return (
            <li key={example.passageIndex}>
              <p className="small muted linguistic-example-locator">
                Passage {passageNumber}
                {example.speaker ? (
                  isAiSpeakerDisplayLabel(example.speaker) ? (
                    <>
                      {' · '}
                      <span className={`speaker-ai-tag speaker-ai-tag--inline${isAiSpeakerAbstention(example.speaker) ? ' is-abstention' : ''}`}>
                        {example.speaker}
                      </span>
                    </>
                  ) : (
                    ` · ${example.speaker}`
                  )
                ) : (
                  ' · Speaker unidentified'
                )}
                {typeof example.start === 'number' && Number.isFinite(example.start) && example.start >= 0 ? ` · ${timeLabel(example.start)}` : ''}
              </p>
              <blockquote><p>{example.text}</p></blockquote>
              <a
                className="text-link small"
                href={href}
                onClick={() => {
                  onBeforeSessionNavigate?.();
                  trackArchiveEvent('recording_open', {
                    recordingId: sessionId,
                    origin: transcriptOrigin,
                    view,
                    action: 'passage',
                    passage: passageNumber,
                  });
                }}
                onAuxClick={event => {
                  if (event.button === 1) {
                    trackArchiveEvent('recording_open', {
                      recordingId: sessionId,
                      origin: transcriptOrigin,
                      view,
                      action: 'passage',
                      passage: passageNumber,
                    });
                  }
                }}
                aria-label={`Read in the transcript: passage ${passageNumber}, ${sessionTitle}${transcriptId ? ` (${transcriptId})` : ''}`}
              >
                Read in the transcript
                <ArrowRight size={15} aria-hidden="true" />
              </a>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function GroupedTranscriptHits({
  sessionId,
  sessionSlug,
  sessionTitle,
  hits,
  speaker,
  view,
  returnTo,
  onBeforeSessionNavigate,
}: {
  sessionId: string;
  sessionSlug: string;
  sessionTitle: string;
  hits: TranscriptSearchHit[];
  speaker: LinguisticSpeaker;
  view: SessionView;
  returnTo?: string;
  onBeforeSessionNavigate?: () => void;
}) {
  if (!hits.length) return null;
  return (
    <ul className="widened-transcript-hits" aria-label={`Matching transcripts for ${sessionTitle}`}>
      {hits.map(hit => {
        const originLabel = formatTranscriptOriginBadge(hit.transcriptOrigin);
        const attribution = formatTranscriptAttribution({
          transcriptId: hit.transcriptId,
          generation: hit.generation,
          role: hit.role,
        });
        const href = buildSessionHrefFromSearch(sessionSlug, {
          passage: hit.matchedPassage,
          transcript: hit.transcriptId,
          returnTo,
        });
        const clickAction = hit.matchedPassage !== undefined ? 'passage' : 'guide';
        const openProperties = hit.matchedPassage !== undefined
          ? { recordingId: sessionId, origin: hit.transcriptOrigin, view, action: clickAction, passage: hit.matchedPassage }
          : { recordingId: sessionId, origin: hit.transcriptOrigin, view, action: clickAction };
        const linkText = hit.matchedPassage !== undefined
          ? `Read passage ${hit.matchedPassage} in ${hit.transcriptId}`
          : `Open ${hit.transcriptId}`;
        return (
          <li key={hit.transcriptId} className="widened-transcript-hit">
            <div className="widened-hit-header">
              <span className={`origin-badge ${hit.transcriptOrigin}`}>{originLabel}</span>
              {' '}
              <span className="small muted widened-hit-meta">
                {attribution}
                {hit.matchedPassage !== undefined ? ` · Passage ${hit.matchedPassage}` : ''}
              </span>
            </div>
            {hit.excerpt && <p className="widened-hit-excerpt">{hit.excerpt}</p>}
            {hit.linguisticEvidence && (
              <MatchingPassages
                sessionId={sessionId}
                sessionSlug={sessionSlug}
                sessionTitle={sessionTitle}
                transcriptId={hit.transcriptId}
                transcriptOrigin={hit.transcriptOrigin}
                transcriptGeneration={hit.generation}
                transcriptRole={hit.role}
                evidence={hit.linguisticEvidence}
                speaker={speaker}
                view={view}
                returnTo={returnTo}
                onBeforeSessionNavigate={onBeforeSessionNavigate}
              />
            )}
            {(!hit.linguisticEvidence || hit.matchedPassage !== undefined) && (
              <a
                className="text-link small widened-hit-link"
                href={href}
                onClick={() => {
                  onBeforeSessionNavigate?.();
                  trackArchiveEvent('recording_open', openProperties);
                }}
                onAuxClick={event => {
                  if (event.button === 1) trackArchiveEvent('recording_open', openProperties);
                }}
                aria-label={`${linkText} (${originLabel}), ${sessionTitle}`}
              >
                {linkText}
                <ArrowRight size={15} aria-hidden="true" />
              </a>
            )}
          </li>
        );
      })}
    </ul>
  );
}

export default function SessionResults({
  results,
  view,
  firstIndex,
  speaker,
  returnTo,
  onBeforeSessionNavigate,
}: {
  results: SearchResult[];
  view: SessionView;
  firstIndex: number;
  speaker: LinguisticSpeaker;
  returnTo?: string;
  onBeforeSessionNavigate?: () => void;
}) {
  const rows = results.map((result, index) => {
    const {
      session,
      matchedIn,
      matchedPassage,
      matchedTranscriptId,
      matchedTranscriptOrigin,
      matchedTranscriptGeneration,
      matchedTranscriptRole,
      transcriptHits,
      linguisticEvidence,
    } = result;
    const excerpt = visibleExcerpt(result, view);
    const hasGroupedHits = Boolean(transcriptHits && transcriptHits.length > 0);
    const hasMatches = Boolean(linguisticEvidence || excerpt || hasGroupedHits);
    const markerLabel = linguisticEvidence && linguisticMarkers.find(item => item.id === linguisticEvidence.marker)?.label;
    const headingId = `result-${session.id}`;
    const slug = session.slug || session.id;
    const targetPassage = matchedIn === 'transcript' ? matchedPassage : undefined;
    const sessionHref = buildSessionHrefFromSearch(slug, {
      passage: targetPassage,
      transcript: targetPassage !== undefined ? matchedTranscriptId : undefined,
      returnTo,
    });
    const clickAction = targetPassage !== undefined ? 'passage' : 'guide';
    const openOrigin = matchedTranscriptOrigin ?? session.origin;
    const openProperties = targetPassage !== undefined
      ? { recordingId: session.id, origin: openOrigin, view, action: clickAction, passage: targetPassage }
      : { recordingId: session.id, origin: openOrigin, view, action: clickAction };

    const matchDetails = (
      <>
        {(!hasGroupedHits || matchedIn === 'guide') && (
          <SearchExcerpt result={result} excerpt={excerpt} />
        )}
        {hasGroupedHits && transcriptHits ? (
          <GroupedTranscriptHits
            sessionId={session.id}
            sessionSlug={slug}
            sessionTitle={session.title}
            hits={transcriptHits}
            speaker={speaker}
            view={view}
            returnTo={returnTo}
            onBeforeSessionNavigate={onBeforeSessionNavigate}
          />
        ) : (
          <MatchingPassages
            sessionId={session.id}
            sessionSlug={slug}
            sessionTitle={session.title}
            transcriptId={matchedTranscriptId}
            transcriptOrigin={openOrigin}
            transcriptGeneration={matchedTranscriptGeneration}
            transcriptRole={matchedTranscriptRole}
            evidence={linguisticEvidence}
            speaker={speaker}
            view={view}
            returnTo={returnTo}
            onBeforeSessionNavigate={onBeforeSessionNavigate}
          />
        )}
      </>
    );

    const content = (
      <article className={view === 'list' ? 'session-list-row' : 'session-card'} aria-labelledby={headingId}>
        <div className="session-index" aria-hidden="true">{String(firstIndex + index).padStart(2, '0')}</div>
        <div className="session-card-body">
          <h3 id={headingId}>
            <a
              href={sessionHref}
              onClick={() => {
                onBeforeSessionNavigate?.();
                trackArchiveEvent('recording_open', openProperties);
              }}
              onAuxClick={event => {
                if (event.button === 1) trackArchiveEvent('recording_open', openProperties);
              }}
            >
              {session.title}
              <ArrowRight size={view === 'list' ? 17 : 20} aria-hidden="true" />
            </a>
          </h3>
          <CatalogRecord
            variant={view === 'list' ? 'compact' : 'card'}
            slug={slug}
            sourceName={session.sourceName}
            ages={session.ages}
            inferredAge={session.inferredAge}
            dates={session.dates}
            origin={session.origin}
            audioStatus={view === 'details' ? getSessionAudioStatus(session.recordings) : undefined}
          />
          <p className="card-overview">{view === 'list' ? shortOverview(session.overview) : session.overview}</p>
          {view === 'details' && matchDetails}
          {view === 'details' ? (
            <TopicLabels topics={session.topics} compact />
          ) : hasMatches && (
            <details
              className="compact-result-matches"
              key={`${session.id}-${linguisticEvidence?.marker || 'text'}-${speaker}-${transcriptHits?.map(hit => hit.transcriptId).join(',') || matchedTranscriptId || 'default'}`}
            >
              <summary>
                {hasGroupedHits && transcriptHits ? (
                  <>Matching transcripts <span className="small muted">· {transcriptHits.length} {transcriptHits.length === 1 ? 'transcript' : 'transcripts'}</span></>
                ) : linguisticEvidence ? (
                  <>Matching passages <span className="small muted">· {linguisticEvidence.count.toLocaleString()} · {markerLabel}</span></>
                ) : (
                  <>Search match <span className="small muted">· {matchedIn === 'transcript' ? 'transcript' : 'guide'}</span></>
                )}
              </summary>
              {matchDetails}
            </details>
          )}
        </div>
      </article>
    );
    return view === 'list' ? <li key={session.id}>{content}</li> : <div key={session.id}>{content}</div>;
  });
  return view === 'list' ? <ol className="sessions-compact-list" role="list" start={firstIndex}>{rows}</ol> : <>{rows}</>;
}
