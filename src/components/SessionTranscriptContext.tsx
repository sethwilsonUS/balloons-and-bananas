'use client';

import {
  createContext,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { trackArchiveEvent } from '../lib/analytics';
import {
  formatTranscriptDescriptor,
  getDefaultTranscript,
  getSessionTranscript,
  resolveSessionTranscriptSelection,
} from '../lib/sessions';
import type { Session, SessionTranscript } from '../lib/types';

export interface SessionTranscriptContextValue {
  session: Session;
  activeTranscript: SessionTranscript;
  explicitTranscriptId: string | null;
  activeHash: string;
  locationSynced: boolean;
  switchStatusMessage: string;
  passageJumpSerial: number;
  selectTranscript: (transcriptId: string) => void;
  selectPassageInActiveTranscript: (passageNumber: number) => void;
}

const SessionTranscriptContext = createContext<SessionTranscriptContextValue | null>(null);

export function useSessionTranscript(): SessionTranscriptContextValue | null {
  return useContext(SessionTranscriptContext);
}

function formatSwitchAnnouncement(session: Session, transcript: SessionTranscript): string {
  const descriptor = formatTranscriptDescriptor(transcript);
  const tags: string[] = [];
  if (transcript.id === session.defaultTranscriptId) tags.push('default');
  if (transcript.id === session.originalTranscriptId) tags.push('original');
  const tagText = tags.length > 0 ? ` (${tags.join(', ')})` : '';
  const count = transcript.passages.length;
  return `Showing ${descriptor}${tagText}. ${count.toLocaleString()} ${count === 1 ? 'passage' : 'passages'}.`;
}

export function SessionTranscriptProvider({
  session,
  initialExplicitTranscriptId = null,
  children,
}: {
  session: Session;
  initialExplicitTranscriptId?: string | null;
  children: ReactNode;
}) {
  const [locationState, setLocationState] = useState<{
    sessionId: string;
    explicitTranscriptId: string | null;
    hash: string;
    synced: boolean;
  }>(() => ({
    sessionId: session.id,
    explicitTranscriptId: initialExplicitTranscriptId,
    hash: '',
    synced: false,
  }));
  const [switchStatusMessage, setSwitchStatusMessage] = useState('');
  const [passageJumpSerial, setPassageJumpSerial] = useState(0);
  const previousTranscriptIdRef = useRef<string | null>(null);
  const previousSessionIdRef = useRef(session.id);
  const previousInitialExplicitRef = useRef(initialExplicitTranscriptId);

  const syncFromWindowLocation = useCallback((announceIfChanged: boolean) => {
    if (typeof window === 'undefined') return;
    const params = new URLSearchParams(window.location.search);
    const rawTranscript = params.get('transcript')?.trim() ?? '';
    const matched = rawTranscript ? getSessionTranscript(session, rawTranscript) : null;
    const explicitId = matched ? matched.id : null;
    const hash = window.location.hash || '';
    const resolved = resolveSessionTranscriptSelection(session, {
      explicitTranscriptId: explicitId,
      hash,
    });
    const nextTranscript = resolved?.transcript ?? getDefaultTranscript(session);

    setLocationState({
      sessionId: session.id,
      explicitTranscriptId: explicitId,
      hash,
      synced: true,
    });

    if (
      announceIfChanged
      && previousTranscriptIdRef.current !== null
      && previousTranscriptIdRef.current !== nextTranscript.id
    ) {
      setSwitchStatusMessage(formatSwitchAnnouncement(session, nextTranscript));
    } else if (!announceIfChanged) {
      setSwitchStatusMessage('');
    }
    previousTranscriptIdRef.current = nextTranscript.id;
  }, [session]);

  useEffect(() => {
    previousTranscriptIdRef.current = null;
    syncFromWindowLocation(false);

    const handlePopState = () => syncFromWindowLocation(true);
    const handleHashChange = () => syncFromWindowLocation(false);
    window.addEventListener('popstate', handlePopState);
    window.addEventListener('hashchange', handleHashChange);
    return () => {
      window.removeEventListener('popstate', handlePopState);
      window.removeEventListener('hashchange', handleHashChange);
    };
  }, [syncFromWindowLocation]);

  // Synchronize if session.id or initialExplicitTranscriptId changes via soft Next.js navigation.
  useEffect(() => {
    if (
      previousSessionIdRef.current === session.id
      && previousInitialExplicitRef.current === initialExplicitTranscriptId
    ) {
      return;
    }
    previousSessionIdRef.current = session.id;
    previousInitialExplicitRef.current = initialExplicitTranscriptId;
    syncFromWindowLocation(false);
  }, [session.id, initialExplicitTranscriptId, syncFromWindowLocation]);

  const currentLocation = locationState.sessionId === session.id
    ? locationState
    : {
        sessionId: session.id,
        explicitTranscriptId: initialExplicitTranscriptId,
        hash: '',
        synced: false,
      };

  const resolved = useMemo(
    () =>
      resolveSessionTranscriptSelection(session, {
        explicitTranscriptId: currentLocation.explicitTranscriptId,
        hash: currentLocation.hash,
      }),
    [session, currentLocation.explicitTranscriptId, currentLocation.hash],
  );
  const activeTranscript = resolved?.transcript ?? getDefaultTranscript(session);

  const selectTranscript = useCallback((transcriptId: string) => {
    const next = getSessionTranscript(session, transcriptId);
    if (!next) return;
    const prev = activeTranscript;
    if (next.id === prev.id && currentLocation.explicitTranscriptId === next.id && !currentLocation.hash) {
      return;
    }

    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      params.set('transcript', next.id);
      const query = params.toString();
      const nextUrl = `${window.location.pathname}${query ? `?${query}` : ''}`;
      const currentRelative = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextUrl !== currentRelative) {
        window.history.pushState(null, '', nextUrl);
      }
    }

    previousTranscriptIdRef.current = next.id;
    setLocationState({
      sessionId: session.id,
      explicitTranscriptId: next.id,
      hash: '',
      synced: true,
    });
    setSwitchStatusMessage(formatSwitchAnnouncement(session, next));

    if (next.id !== prev.id) {
      trackArchiveEvent('transcript_switch', {
        recordingId: session.id,
        transcriptId: next.id,
        origin: next.transcriptOrigin,
        role: next.role,
        generation: next.generation ?? '',
        fromTranscriptId: prev.id,
      });
    }
  }, [session, activeTranscript, currentLocation.explicitTranscriptId, currentLocation.hash]);

  const selectPassageInActiveTranscript = useCallback((passageNumber: number) => {
    if (!Number.isSafeInteger(passageNumber) || passageNumber < 1) return;
    const nextHash = `#p${passageNumber}`;
    if (typeof window !== 'undefined') {
      const params = new URLSearchParams(window.location.search);
      params.set('transcript', activeTranscript.id);
      const query = params.toString();
      const nextUrl = `${window.location.pathname}${query ? `?${query}` : ''}${nextHash}`;
      const currentRelative = `${window.location.pathname}${window.location.search}${window.location.hash}`;
      if (nextUrl !== currentRelative) {
        window.history.pushState(null, '', nextUrl);
      }
    }
    previousTranscriptIdRef.current = activeTranscript.id;
    setLocationState({
      sessionId: session.id,
      explicitTranscriptId: activeTranscript.id,
      hash: nextHash,
      synced: true,
    });
    setPassageJumpSerial(value => value + 1);
  }, [session.id, activeTranscript.id]);

  const value = useMemo<SessionTranscriptContextValue>(() => ({
    session,
    activeTranscript,
    explicitTranscriptId: currentLocation.explicitTranscriptId,
    activeHash: currentLocation.hash,
    locationSynced: currentLocation.synced,
    switchStatusMessage,
    passageJumpSerial,
    selectTranscript,
    selectPassageInActiveTranscript,
  }), [
    session,
    activeTranscript,
    currentLocation.explicitTranscriptId,
    currentLocation.hash,
    currentLocation.synced,
    switchStatusMessage,
    passageJumpSerial,
    selectTranscript,
    selectPassageInActiveTranscript,
  ]);

  return (
    <SessionTranscriptContext.Provider value={value}>
      {children}
    </SessionTranscriptContext.Provider>
  );
}
