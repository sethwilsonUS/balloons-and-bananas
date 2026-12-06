'use client';

import { trackArchiveEvent } from '../lib/analytics';
import { buildSessionHrefFromSearch } from '../lib/search-params';
import { formatTranscriptAttribution } from '../lib/sessions';
import {
  AI_CHILD_SPEECH_MODEL_BOUNDARY_WARNING,
  AI_CHILD_SPEECH_NORMALIZATION_WARNING,
  isAiSpeakerAbstention,
  isAiSpeakerDisplayLabel,
} from '../lib/v2-disclosures';
import type { ConcordanceResponse, TranscriptOrigin } from '../lib/types';
import SessionAge from './SessionAge';

const concordanceOriginLabels: Record<TranscriptOrigin, string> = {
  archived_research: 'Archived research',
  talkbank_ai_draft: 'TalkBank AI draft (unreviewed)',
  local_ai_draft: 'Local AI draft (unreviewed)',
};

function formatConcordanceCaption(concordance: ConcordanceResponse, widened: boolean): string {
  const { total, sessionCount, page, pages, pageSize, scopeCounts } = concordance;
  const scopeNote = widened ? ', including all transcripts' : '';
  if (scopeCounts) {
    const sourcePassages = `${scopeCounts.sourceChildPassages.toLocaleString()} matching ${scopeCounts.sourceChildPassages === 1 ? 'passage' : 'passages'} across ${scopeCounts.sourceChildSessions.toLocaleString()} ${scopeCounts.sourceChildSessions === 1 ? 'session' : 'sessions'}`;
    const aiPassages = `${scopeCounts.aiChildPassages.toLocaleString()} matching ${scopeCounts.aiChildPassages === 1 ? 'passage' : 'passages'} across ${scopeCounts.aiChildSessions.toLocaleString()} ${scopeCounts.aiChildSessions === 1 ? 'session' : 'sessions'}`;
    const pagePart = pages > 1
      ? ` (rows ${(page - 1) * pageSize + 1}–${Math.min(page * pageSize, total)}, page ${page} of ${pages})`
      : '';
    return `Concordance of exact transcript matches${scopeNote}${pagePart}: Source child speech ${sourcePassages}; AI-attributed child speech ${aiPassages}, ordered by child age (youngest first).`;
  }
  const passageWord = total === 1 ? 'passage' : 'passages';
  const sessionWord = sessionCount === 1 ? 'session' : 'sessions';
  if (pages > 1) {
    const first = (page - 1) * pageSize + 1;
    const last = Math.min(page * pageSize, total);
    return `Concordance of exact transcript matches${scopeNote}: showing passages ${first.toLocaleString()}–${last.toLocaleString()} of ${total.toLocaleString()} across ${sessionCount.toLocaleString()} ${sessionWord} (page ${page} of ${pages}), ordered by child age (youngest first).`;
  }
  return `Concordance of exact transcript matches${scopeNote}: ${total.toLocaleString()} ${passageWord} across ${sessionCount.toLocaleString()} ${sessionWord}, ordered by child age (youngest first).`;
}

export default function ConcordanceTable({
  concordance,
  widened = false,
  returnTo,
  onBeforeSessionNavigate,
}: {
  concordance: ConcordanceResponse;
  widened?: boolean;
  returnTo?: string;
  onBeforeSessionNavigate?: () => void;
}) {
  if (!concordance.rows.length) return null;
  const hasAiChildRows = concordance.rows.some(row => row.childScope === 'ai');

  return (
    <div
      className="concordance-scroll"
      role="region"
      aria-label="Concordance table"
      tabIndex={0}
    >
      {hasAiChildRows && (
        <p id="concordance-ai-child-warnings" className="sr-only">
          AI-attributed child speech cautions: {AI_CHILD_SPEECH_NORMALIZATION_WARNING} {AI_CHILD_SPEECH_MODEL_BOUNDARY_WARNING}
        </p>
      )}
      <table className="concordance-table">
        <caption className="concordance-caption">
          {formatConcordanceCaption(concordance, widened)}
        </caption>
        <thead>
          <tr>
            <th scope="col" className="concordance-col-session">Session</th>
            <th scope="col" className="concordance-col-age">Age</th>
            <th scope="col" className="concordance-col-speaker">Speaker</th>
            <th scope="col" className="concordance-col-left">Left context</th>
            <th scope="col" className="concordance-col-match">Match</th>
            <th scope="col" className="concordance-col-right">Right context</th>
          </tr>
        </thead>
        <tbody>
          {concordance.rows.map(row => {
            const href = buildSessionHrefFromSearch(row.sessionSlug, {
              passage: row.passageNumber,
              transcript: row.transcriptId,
              returnTo,
            });
            const openProperties = {
              recordingId: row.sessionId,
              origin: row.origin,
              view: 'concordance' as const,
              action: 'passage' as const,
              passage: row.passageNumber,
            };
            const hasAge = row.ages.length > 0 || Boolean(row.inferredAge);
            const transcriptLabel = formatTranscriptAttribution({
              transcriptId: row.transcriptId,
              generation: row.transcriptGeneration,
              role: row.transcriptRole,
            });
            const isAiChildRow = row.childScope === 'ai';

            return (
              <tr key={`${row.sessionId}-${row.transcriptId}-p${row.passageNumber}`}>
                <th scope="row" className="concordance-session-cell">
                  <a
                    className="concordance-session-link"
                    href={href}
                    aria-describedby={isAiChildRow ? 'concordance-ai-child-warnings' : undefined}
                    onClick={() => {
                      onBeforeSessionNavigate?.();
                      trackArchiveEvent('recording_open', openProperties);
                    }}
                    onAuxClick={event => {
                      if (event.button === 1) {
                        trackArchiveEvent('recording_open', openProperties);
                      }
                    }}
                  >
                    <span className="concordance-session-id">
                      {row.sessionSlug}
                      {', '}
                      passage {row.passageNumber}
                    </span>
                    {' '}
                    <span className="concordance-session-title">{row.sessionTitle}</span>
                    {' '}
                    <span className="small muted concordance-transcript-label">
                      {transcriptLabel}
                    </span>
                    {' '}
                    <span className={`origin-badge concordance-origin ${row.origin}`}>
                      {concordanceOriginLabels[row.origin]}
                    </span>
                  </a>
                  {isAiChildRow && (
                    <span className="small muted concordance-ai-caution">
                      AI-attributed child speech caution: grammar may be normalized (“me want” → “I want”); primary v2 model changes at 2;01.03.
                    </span>
                  )}
                </th>
                <td className="concordance-age-cell">
                  {hasAge ? (
                    <SessionAge ages={row.ages} inferredAge={row.inferredAge} showPrefix={false} />
                  ) : (
                    <span className="muted">Not recorded</span>
                  )}
                </td>
                <td className="concordance-speaker-cell">
                  {row.speaker ? (
                    isAiSpeakerDisplayLabel(row.speaker) ? (
                      <span className={`speaker-ai-tag speaker-ai-tag--inline${isAiSpeakerAbstention(row.speaker) ? ' is-abstention' : ''}`}>
                        {row.speaker}
                      </span>
                    ) : (
                      row.speaker
                    )
                  ) : (
                    <span className="muted">Unidentified</span>
                  )}
                </td>
                <td className="concordance-left">
                  {row.leftContext ? (
                    row.leftContext
                  ) : (
                    <>
                      <span className="muted" aria-hidden="true">—</span>
                      <span className="sr-only">Start of passage</span>
                    </>
                  )}
                </td>
                <td className="concordance-match">
                  <mark>{row.match}</mark>
                </td>
                <td className="concordance-right">
                  {row.rightContext ? (
                    row.rightContext
                  ) : (
                    <>
                      <span className="muted" aria-hidden="true">—</span>
                      <span className="sr-only">End of passage</span>
                    </>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
