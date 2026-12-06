'use client';

import { type ReactNode, useEffect, useRef } from 'react';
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
  const activeTranscript = txCtx?.activeTranscript ?? getDefaultTranscript(session);
  const locationSynced = txCtx ? txCtx.locationSynced : true;
  const activeOrigin = activeTranscript.transcriptOrigin;
  const recordedSessionIdRef = useRef<string | null>(null);

  useEffect(() => {
    if (!locationSynced) return;
    if (recordedSessionIdRef.current === session.id) return;
    recordedSessionIdRef.current = session.id;
    trackArchiveEvent('recording_view', {
      recordingId: session.id,
      origin: activeOrigin,
    });
  }, [session.id, locationSynced, activeOrigin]);

  return (
    <>
      <ArchiveAnalytics ready section="sessions" sessionId={session.id} documentId={null} />
      <SessionBody key={session.id} session={session} printCitation={printCitation} />
      <SessionSources session={session} />
    </>
  );
}
