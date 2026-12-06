'use client';

import {
  formatTranscriptRoleLabel,
  getDefaultTranscript,
} from '../lib/sessions';
import type { Session } from '../lib/types';
import CatalogRecord from './CatalogRecord';
import SessionShareButton from './SessionShareButton';
import { useSessionTranscript } from './SessionTranscriptContext';

export default function SessionCatalogRecord({ session }: { session: Session }) {
  const txCtx = useSessionTranscript();
  const activeTranscript = txCtx?.activeTranscript ?? getDefaultTranscript(session);
  const isMultiTranscript = session.transcripts.length > 1;

  const hasEvaluationExhibit = session.transcripts.some(t => t.role === 'evaluation');
  const transcriptDetails = isMultiTranscript
    ? [
        activeTranscript.generation ? `Generation ${activeTranscript.generation}` : null,
        activeTranscript.role === 'evaluation'
          ? 'evaluation exhibit (never default)'
          : formatTranscriptRoleLabel(activeTranscript.role),
        activeTranscript.id === session.defaultTranscriptId ? 'default' : null,
        activeTranscript.id === session.originalTranscriptId ? 'original' : null,
        hasEvaluationExhibit && activeTranscript.role !== 'evaluation' ? 'includes evaluation exhibit' : null,
        `${session.transcripts.length} transcripts`,
      ]
        .filter(Boolean)
        .join(' · ')
    : null;

  return (
    <CatalogRecord
      variant="full"
      slug={session.slug}
      sourceName={activeTranscript.sourceName}
      ages={session.ages}
      inferredAge={session.inferredAge}
      dates={session.dates}
      origin={activeTranscript.transcriptOrigin}
      transcriptDetails={transcriptDetails}
      showTranscriptSwitchLink={isMultiTranscript}
      transcriptSwitchHref={txCtx ? txCtx.inPageHashHref('#transcript-switcher') : '#transcript-switcher'}
      onTranscriptSwitchClick={txCtx ? event => txCtx.handleInPageHashClick(event, '#transcript-switcher') : undefined}
      recordings={session.recordings}
      momentsCount={session.moments.length}
      citation={{
        slug: session.slug,
        ages: session.ages,
        inferredAge: session.inferredAge,
        dates: session.dates,
        origin: activeTranscript.transcriptOrigin,
        transcriptId: activeTranscript.id,
        generation: activeTranscript.generation,
        role: activeTranscript.role,
      }}
      shareAction={
        <SessionShareButton
          slug={session.slug}
          transcriptId={isMultiTranscript ? activeTranscript.id : null}
        />
      }
    />
  );
}
