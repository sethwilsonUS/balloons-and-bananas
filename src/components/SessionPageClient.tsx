'use client';

import { type ReactNode, useEffect } from 'react';
import { trackArchiveEvent } from '../lib/analytics';
import { getDefaultTranscript } from '../lib/sessions';
import type { Session } from '../lib/types';
import ArchiveAnalytics from './ArchiveAnalytics';
import { SessionBody, SessionSources } from './SessionDetail';
import { useSessionTranscript } from './SessionTranscriptContext';

export default function SessionPageClient({
  session,
  printCitation,
}: {
  session: Session;
  printCitation?: ReactNode;
}) {
  const txCtx = useSessionTranscript();
  const initialTranscript = txCtx?.activeTranscript ?? getDefaultTranscript(session);

  useEffect(() => {
    trackArchiveEvent('recording_view', {
      recordingId: session.id,
      origin: initialTranscript.transcriptOrigin,
    });
    // Record initial view once per session mount; transcript switches emit `transcript_switch`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session.id]);

  return (
    <>
      <ArchiveAnalytics ready section="sessions" sessionId={session.id} documentId={null} />
      <SessionBody key={session.id} session={session} printCitation={printCitation} />
      <SessionSources session={session} />
    </>
  );
}
