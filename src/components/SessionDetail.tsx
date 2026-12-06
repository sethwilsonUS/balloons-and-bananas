'use client';

import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { ArrowDown, Check, Download, Link2, Search, X } from 'lucide-react';
import type { Session, SessionTranscript, TranscriptOrigin } from '../lib/types';
import { trackArchiveEvent } from '../lib/analytics';
import { formatTranscriptCitationLabel } from '../lib/citations';
import { getNotationLinks, readingText } from '../lib/transcript-display';
import { linguisticMarkers } from '../lib/linguistic-markers';
import {
  findNearestPassageIndex,
  formatCanonicalPassageUrl,
  formatTimeLinkAnnouncement,
  parseSessionHash,
} from '../lib/session-reading';
import {
  formatTranscriptOriginLabel,
  formatTranscriptRoleLabel,
  getDefaultTranscript,
  getOrderedSessionTranscripts,
} from '../lib/sessions';
import {
  formatMetricWithCi,
  formatProportionPercent,
  formatV2ModelSummary,
  getEvaluationExhibitTranscripts,
  isAiSpeakerAbstention,
  isPassageAiSpeaker,
} from '../lib/v2-disclosures';
import { timeLabel, transcriptOriginLabels } from './api';
import { CitePassageButton } from './CiteControl';
import { useSessionTranscript } from './SessionTranscriptContext';

function Highlight({ text, query, start = 0, end = text.length }: { text: string; query: string; start?: number; end?: number }) {
  if (!query.trim()) return <>{text.slice(start, end)}</>;
  const needle = query.trim().toLocaleLowerCase();
  const haystack = text.toLocaleLowerCase();
  const pieces = [];
  let cursor = start;
  let found = haystack.indexOf(needle);
  while (found !== -1 && found < end) {
    if (found + needle.length > start) {
      const matchStart = Math.max(start, found);
      const matchEnd = Math.min(end, found + needle.length);
      pieces.push(text.slice(cursor, matchStart));
      pieces.push(<mark key={found}>{text.slice(matchStart, matchEnd)}</mark>);
      cursor = matchEnd;
    }
    found = haystack.indexOf(needle, found + needle.length);
  }
  pieces.push(text.slice(cursor, end));
  return <>{pieces}</>;
}

function TranscriptText({ text, query, links, sessionId, origin }: { text: string; query: string; links: ReturnType<typeof getNotationLinks>; sessionId: string; origin: TranscriptOrigin }) {
  if (!links.length) return <Highlight text={text} query={query} />;
  const pieces = [];
  let cursor = 0;
  for (const link of links) {
    pieces.push(<Highlight key={`text-${cursor}`} text={text} query={query} start={cursor} end={link.start} />);
    const label = linguisticMarkers.find(item => item.id === link.marker)?.label.toLowerCase() || 'notation';
    pieces.push(<a key={`marker-${link.start}`} className="notation-marker-link" href={`/search?marker=${encodeURIComponent(link.marker)}&speaker=any`}
      aria-label={`${text.slice(link.start, link.end)} — find ${label} across transcripts`}
      onClick={() => trackArchiveEvent('notation_explore', { recordingId: sessionId, origin, marker: link.marker })}
      onAuxClick={event => { if (event.button === 1) trackArchiveEvent('notation_explore', { recordingId: sessionId, origin, marker: link.marker }); }}>
      <Highlight text={text} query={query} start={link.start} end={link.end} />
    </a>);
    cursor = link.end;
  }
  pieces.push(<Highlight key={`text-${cursor}`} text={text} query={query} start={cursor} />);
  return <>{pieces}</>;
}

export function SessionBody({
  session,
  printCitation,
}: {
  session: Session;
  printCitation?: ReactNode;
}) {
  const txCtx = useSessionTranscript();
  const activeTranscript = txCtx?.activeTranscript ?? getDefaultTranscript(session);
  const passages = activeTranscript.passages;

  const [jump, setJump] = useState<{ index: number; serial: number; transcriptId: string } | null>(null);
  const [selectedPassage, setSelectedPassage] = useState<number | null>(null);
  const [message, setMessage] = useState('');
  const linkedIndex = selectedPassage !== null && Number.isSafeInteger(selectedPassage) && selectedPassage > 0 && selectedPassage <= passages.length
    ? selectedPassage - 1
    : null;

  const jumpToPassage = useCallback((passageNumber: number) => {
    setSelectedPassage(passageNumber);
    if (!Number.isSafeInteger(passageNumber) || passageNumber < 1 || passageNumber > passages.length) {
      setMessage(`Passage ${passageNumber} is outside this transcript. The available transcript is shown below.`);
      setJump(null);
      return;
    }
    setMessage(`Showing transcript passage ${passageNumber}, with surrounding passages for context.`);
    setJump(value => ({
      index: passageNumber - 1,
      serial: (value?.serial || 0) + 1,
      transcriptId: activeTranscript.id,
    }));
  }, [passages.length, activeTranscript.id]);

  const applySessionHash = useCallback((rawHash: string) => {
    const parsed = parseSessionHash(rawHash);
    if (!parsed) {
      setSelectedPassage(null);
      setJump(null);
      setMessage('');
      return;
    }
    if (parsed.kind === 'passage') {
      jumpToPassage(parsed.passage);
      return;
    }
    // `#t=` links are transcript-only: they scroll to and highlight the nearest
    // timestamped passage and never touch the recording player.
    const nearest = findNearestPassageIndex(passages, parsed.seconds);
    setSelectedPassage(nearest?.timed ? nearest.index + 1 : null);
    setMessage(formatTimeLinkAnnouncement(parsed.seconds, nearest ? { passage: nearest.index + 1, timed: nearest.timed } : null));
    if (nearest) {
      setJump(value => ({
        index: nearest.index,
        serial: (value?.serial || 0) + 1,
        transcriptId: activeTranscript.id,
      }));
    }
  }, [jumpToPassage, passages, activeTranscript.id]);

  const ctxLocationSynced = txCtx?.locationSynced;
  const ctxActiveHash = txCtx?.activeHash;
  const ctxPassageJumpSerial = txCtx?.passageJumpSerial;

  useEffect(() => {
    if (txCtx) {
      if (!ctxLocationSynced) return;
      if (ctxActiveHash) {
        applySessionHash(ctxActiveHash);
      } else {
        setSelectedPassage(null);
        setJump(null);
        setMessage('');
      }
      return;
    }
    if (typeof window === 'undefined') return;
    if (window.location.hash) {
      applySessionHash(window.location.hash);
    }
    const onHashChange = () => applySessionHash(window.location.hash);
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, [txCtx, ctxLocationSynced, ctxActiveHash, activeTranscript.id, ctxPassageJumpSerial, applySessionHash]);

  const readPassage = (at: number | null) => {
    trackArchiveEvent('transcript_jump', {
      recordingId: session.id,
      origin: activeTranscript.transcriptOrigin,
      source: 'moment',
      action: 'read',
    });
    const nearest = at !== null ? findNearestPassageIndex(passages, at) : null;
    const targetIndex = nearest ? nearest.index : 0;
    setMessage(nearest?.timed && at !== null ? `Showing the transcript near ${timeLabel(at)}. Use the source locator to check the exact passage.` : 'Showing the transcript. Use the source locator to check the exact passage in the downloadable original.');
    setJump(value => ({
      index: targetIndex,
      serial: (value?.serial || 0) + 1,
      transcriptId: activeTranscript.id,
    }));
  };

  return <>
    <section id="moments" className="moments-section" aria-labelledby="moments-heading">
      <div className="section-heading">
        <h2 id="moments-heading">Moments</h2>
        <span className="muted small">{session.moments.length} {session.moments.length === 1 ? 'moment' : 'moments'}</span>
      </div>
      <ol className="moment-list">
        {session.moments.map((moment, index) => <li key={`${index}-${moment.title}`}>
          <div className="moment-marker"><span className="moment-number">{String(index + 1).padStart(2, '0')}</span>{moment.start !== null && <span className="moment-time">{timeLabel(moment.start)}</span>}</div>
          <div className="moment-body"><h3>{moment.title}</h3><p>{moment.description}</p><p className="source-locator">{moment.locator}{moment.end !== null && moment.start !== null ? ` · ${timeLabel(moment.start)}–${timeLabel(moment.end)}` : ''}</p><div className="moment-actions"><button className="text-button small" type="button" onClick={() => readPassage(moment.start)} aria-label={`Read in the transcript: ${moment.title}`}>Read in the transcript<ArrowDown size={14} aria-hidden="true" /></button></div></div>
        </li>)}
      </ol>
    </section>
    {printCitation}
    <Transcript
      session={session}
      activeTranscript={activeTranscript}
      currentFrom={txCtx?.currentFrom ?? null}
      jump={jump}
      message={message}
      linkedIndex={linkedIndex}
      switchStatusMessage={txCtx?.switchStatusMessage ?? ''}
      onSelectTranscript={txCtx?.selectTranscript}
      onSelectPassage={passageNumber => {
        if (txCtx) {
          txCtx.selectPassageInActiveTranscript(passageNumber);
        } else {
          jumpToPassage(passageNumber);
        }
      }}
    />
  </>;
}

function TranscriptV2Disclosure({
  session,
  activeTranscript,
  onSelectTranscript,
}: {
  session: Session;
  activeTranscript: SessionTranscript;
  onSelectTranscript?: (transcriptId: string) => void;
}) {
  const v2 = activeTranscript.v2;
  const isEvaluation = activeTranscript.role === 'evaluation';
  if (!v2 && activeTranscript.generation !== 'v2') return null;

  const originalArchived = session.transcripts.find(t => t.transcriptOrigin === 'archived_research');
  const comparisonTargetId = v2?.modelAgreement?.comparisonTranscriptId;
  const comparisonTranscript = comparisonTargetId
    ? session.transcripts.find(t => t.id === comparisonTargetId)
    : undefined;

  return (
    <section className="v2-disclosure-panel" aria-labelledby="v2-disclosure-heading">
      <div className="v2-disclosure-header">
        <h3 id="v2-disclosure-heading">Generation v2 transcript disclosure</h3>
        <span className="v2-status-pill">Unreviewed evaluated AI</span>
      </div>
      {isEvaluation && (
        <div className="v2-evaluation-banner" role="note">
          <p>
            <strong>Evaluation exhibit (locked test set, never default):</strong>{' '}
            {v2?.evaluationExhibit
              ? `Generated for locked-test day ${v2.evaluationExhibit.lockedTestDay} beside archived transcript ${v2.evaluationExhibit.archivedTranscriptPath} for comparison.`
              : 'Published beside the archived research transcript for evaluation comparison; never a session default.'}
          </p>
          {originalArchived && onSelectTranscript && (
            <button
              type="button"
              className="button secondary small"
              onClick={() => onSelectTranscript(originalArchived.id)}
            >
              Return to archived research default
            </button>
          )}
        </div>
      )}
      <dl className="v2-disclosure-list">
        <div className="v2-disclosure-row">
          <dt>Origin, generation &amp; role</dt>
          <dd>
            Collection AI draft · generation {activeTranscript.generation ?? 'v2'} · {formatTranscriptRoleLabel(activeTranscript.role)}
            {activeTranscript.role === 'comparison'
              ? ' (produced to measure model agreement rather than as the session text)'
              : ''}
          </dd>
        </div>
        {v2 && (
          <>
            <div className="v2-disclosure-row">
              <dt>Model</dt>
              <dd>{formatV2ModelSummary(v2)}</dd>
            </div>
            <div className="v2-disclosure-row">
              <dt>Measured age range</dt>
              <dd>
                {v2.insideMeasuredAgeRange ? (
                  <>
                    <p className="v2-disclosure-lead">
                      {v2.ageRangeDisclosure.toLowerCase().includes(v2.measuredAgeMin.toLowerCase())
                        ? v2.ageRangeDisclosure
                        : `Inside measured age range (${v2.measuredAgeMin}–${v2.measuredAgeMax}): ${v2.ageRangeDisclosure}`}
                    </p>
                    {v2.accuracy ? (
                      <div className="v2-accuracy-block">
                        <p className="small muted">
                          Locked-test accuracy ({v2.accuracy.sourceSplit}, 95% confidence intervals)
                          {v2.accuracy.gateReportPath ? ` · ${v2.accuracy.gateReportPath}` : ''}
                        </p>
                        <dl className="v2-metrics-list">
                          <div>
                            <dt>Word error rate (WER)</dt>
                            <dd>{formatMetricWithCi(v2.accuracy.wer)}</dd>
                          </div>
                          <div>
                            <dt>Character error rate (CER)</dt>
                            <dd>{formatMetricWithCi(v2.accuracy.cer)}</dd>
                          </div>
                          <div>
                            <dt>Child speaker precision</dt>
                            <dd>{formatMetricWithCi(v2.accuracy.speakerPrecision.Child)}</dd>
                          </div>
                          <div>
                            <dt>Father speaker precision</dt>
                            <dd>{formatMetricWithCi(v2.accuracy.speakerPrecision.Father)}</dd>
                          </div>
                          <div>
                            <dt>Utterance timing F1 (±{v2.accuracy.utteranceTimingF1.toleranceMs} ms)</dt>
                            <dd>{formatMetricWithCi(v2.accuracy.utteranceTimingF1)}</dd>
                          </div>
                        </dl>
                      </div>
                    ) : (
                      <p className="small muted">Locked-test accuracy figures are not yet attached to this transcript.</p>
                    )}
                  </>
                ) : (
                  <p className="v2-disclosure-lead">
                    {v2.ageRangeDisclosure.toLowerCase().includes(v2.measuredAgeMin.toLowerCase())
                      ? v2.ageRangeDisclosure
                      : (
                        <>
                          <strong>Accuracy not measured at this age</strong> (outside measured age range {v2.measuredAgeMin}–{v2.measuredAgeMax}). {v2.ageRangeDisclosure}
                        </>
                      )}
                  </p>
                )}
              </dd>
            </div>
            {(v2.modelKind === 'base' || v2.baseModelXxxCaveat) && (
              <div className="v2-disclosure-row">
                <dt>Base-model intelligibility caveat</dt>
                <dd>
                  {v2.baseModelXxxCaveat
                    ?? 'This transcript was produced by the base model, which cannot emit unintelligible-speech markers (xxx) or child invented-form markers (@c). The absence of xxx never implies that the speech was intelligible.'}
                </dd>
              </div>
            )}
            {v2.modelAgreement && v2.modelAgreement.comparisonAvailable && (
              <div className="v2-disclosure-row">
                <dt>Model agreement</dt>
                <dd>
                  <p className="v2-agreement-figures">
                    {v2.modelAgreement.wordAgreement !== null && (
                      <span>Word agreement: <strong>{formatProportionPercent(v2.modelAgreement.wordAgreement)}</strong></span>
                    )}
                    {v2.modelAgreement.characterAgreement !== null && (
                      <span>Character agreement: <strong>{formatProportionPercent(v2.modelAgreement.characterAgreement)}</strong></span>
                    )}
                    {v2.modelAgreement.utteranceCountRatio !== null && (
                      <span>Utterance count ratio: <strong>{v2.modelAgreement.utteranceCountRatio.toFixed(2)}</strong></span>
                    )}
                  </p>
                  <p className="small muted">{v2.modelAgreement.note}</p>
                  {comparisonTranscript && comparisonTranscript.id !== activeTranscript.id && onSelectTranscript && (
                    <button
                      type="button"
                      className="button secondary small v2-switch-inline"
                      onClick={() => onSelectTranscript(comparisonTranscript.id)}
                    >
                      Inspect comparison transcript ({comparisonTranscript.id})
                    </button>
                  )}
                </dd>
              </div>
            )}
          </>
        )}
      </dl>
      <p className="small muted v2-disclosure-footnote">
        AI speaker labels (<code>Child · AI label</code>, <code>Father · AI label</code>, <code>Other speaker · AI label</code>) are AI-assigned and distinct from archive source codes; <code>Unknown speaker</code> marks an attribution abstention. Word-level timings are unmeasured and excluded.{' '}
        <a href="/about#generations-and-evaluation">How generations &amp; gates work</a>
      </p>
    </section>
  );
}

function Transcript({
  session,
  activeTranscript,
  currentFrom,
  jump,
  message,
  linkedIndex,
  switchStatusMessage,
  onSelectTranscript,
  onSelectPassage,
}: {
  session: Session;
  activeTranscript: SessionTranscript;
  currentFrom: string | null;
  jump: { index: number; serial: number; transcriptId: string } | null;
  message: string;
  linkedIndex: number | null;
  switchStatusMessage: string;
  onSelectTranscript?: (transcriptId: string) => void;
  onSelectPassage: (passageNumber: number) => void;
}) {
  const [query, setQuery] = useState('');
  const [isPrinting, setIsPrinting] = useState(false);
  const findEdited = useRef(false);
  const origin = activeTranscript.transcriptOrigin;
  const passages = activeTranscript.passages;
  const hasChatNotation = origin === 'archived_research' || origin === 'talkbank_ai_draft';
  const [showNotation, setShowNotation] = useState(false);
  const effectiveShowNotation = hasChatNotation && showNotation;
  const [copiedPassage, setCopiedPassage] = useState<number | null>(null);
  const [copyMessage, setCopyMessage] = useState('');
  const [manualCopy, setManualCopy] = useState<{ passage: number; url: string; focusOnOpen: boolean } | null>(null);
  const copyTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const copyRequestIdRef = useRef(0);
  const manualCopyInput = useRef<HTMLInputElement>(null);
  const manualCopyTriggerRef = useRef<HTMLButtonElement | null>(null);

  const orderedTranscripts = useMemo(
    () => getOrderedSessionTranscripts(session),
    [session],
  );
  const evaluationExhibits = useMemo(
    () => getEvaluationExhibitTranscripts(session),
    [session],
  );
  const isMultiTranscript = session.transcripts.length > 1;

  useEffect(() => () => {
    copyRequestIdRef.current += 1;
    if (copyTimer.current) clearTimeout(copyTimer.current);
  }, []);

  // Reset per-transcript passage copy state when switching transcripts or sessions.
  useEffect(() => {
    copyRequestIdRef.current += 1;
    if (copyTimer.current) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
    setCopiedPassage(null);
    setCopyMessage('');
    setManualCopy(null);
  }, [session.id, activeTranscript.id]);

  // Ensure print output always includes the full numbered transcript even when
  // the reader has an active Find filter, without modifying the screen query.
  useEffect(() => {
    if (typeof window === 'undefined') return;
    const mql = typeof window.matchMedia === 'function' ? window.matchMedia('print') : null;
    let beforePrintActive = false;

    const applyPrintState = (sync: boolean) => {
      const next = beforePrintActive || Boolean(mql?.matches);
      if (sync) {
        flushSync(() => setIsPrinting(next));
      } else {
        setIsPrinting(next);
      }
    };

    if (mql?.matches) {
      setIsPrinting(true);
    }

    const handleBeforePrint = () => {
      beforePrintActive = true;
      applyPrintState(true);
    };
    const handleAfterPrint = () => {
      beforePrintActive = false;
      applyPrintState(false);
    };
    const handleMediaChange = () => {
      applyPrintState(true);
    };

    window.addEventListener('beforeprint', handleBeforePrint);
    window.addEventListener('afterprint', handleAfterPrint);
    if (mql && typeof mql.addEventListener === 'function') {
      mql.addEventListener('change', handleMediaChange);
    }
    return () => {
      window.removeEventListener('beforeprint', handleBeforePrint);
      window.removeEventListener('afterprint', handleAfterPrint);
      if (mql && typeof mql.removeEventListener === 'function') {
        mql.removeEventListener('change', handleMediaChange);
      }
    };
  }, []);

  useEffect(() => {
    if (manualCopy?.focusOnOpen) {
      manualCopyInput.current?.focus();
      manualCopyInput.current?.select();
    }
  }, [manualCopy]);

  const [pendingFocus, setPendingFocus] = useState<{ index: number; serial: number; transcriptId: string } | null>(null);
  const rows = useRef(new Map<number, HTMLDivElement>());

  useEffect(() => {
    if (
      !jump
      || jump.transcriptId !== activeTranscript.id
      || !Number.isInteger(jump.index)
      || jump.index < 0
      || jump.index >= passages.length
    ) {
      setPendingFocus(null);
      return;
    }
    setQuery('');
    setPendingFocus(jump);
  }, [passages.length, jump, activeTranscript.id]);

  useEffect(() => {
    if (!pendingFocus) return;
    if (pendingFocus.transcriptId !== activeTranscript.id) {
      setPendingFocus(null);
      return;
    }
    const row = rows.current.get(pendingFocus.index);
    if (!row) return;
    row.scrollIntoView({ block: 'start', behavior: 'instant' });
    row.focus({ preventScroll: true });
    // Re-align once after layout/sticky heights settle (e.g. content-visibility rows above).
    const frame = window.requestAnimationFrame(() => {
      row.scrollIntoView({ block: 'start', behavior: 'instant' });
    });
    setPendingFocus(null);
    return () => window.cancelAnimationFrame(frame);
  }, [pendingFocus, query, activeTranscript.id]);

  const displayRows = useMemo(() => passages.map((passage, index) => ({
    passage,
    index,
    text: effectiveShowNotation ? passage.text : readingText(passage, origin),
    links: effectiveShowNotation ? getNotationLinks(passage, origin) : [],
  })), [origin, passages, effectiveShowNotation]);

  const results = useMemo(() => displayRows.filter(({ passage, text }) => !query.trim() || `${passage.speaker || ''} ${text}`.toLocaleLowerCase().includes(query.trim().toLocaleLowerCase())), [displayRows, query]);
  const visibleRows = isPrinting ? displayRows : results;
  const activeQuery = isPrinting ? '' : query;

  useEffect(() => {
    if (!findEdited.current || !query.trim()) return;
    const timer = window.setTimeout(() => {
      findEdited.current = false;
      trackArchiveEvent('transcript_find', {
        recordingId: session.id,
        origin,
        queryLength: Math.min(300, query.trim().length),
        results: results.length,
        notation: effectiveShowNotation,
      });
    }, 750);
    return () => window.clearTimeout(timer);
  }, [session.id, origin, query, results.length, effectiveShowNotation]);

  const copyPassageLink = async (passageNumber: number, trigger: HTMLButtonElement | null) => {
    const requestId = ++copyRequestIdRef.current;
    const slug = session.slug || session.id;
    const url = formatCanonicalPassageUrl(slug, passageNumber, window.location.origin, activeTranscript.id);
    const transcriptLabel = formatTranscriptCitationLabel(origin, activeTranscript.generation, activeTranscript.role);
    manualCopyTriggerRef.current = trigger;
    setManualCopy(null);
    setCopyMessage('');
    if (copyTimer.current) {
      clearTimeout(copyTimer.current);
      copyTimer.current = null;
    }
    try {
      if (!navigator.clipboard || typeof navigator.clipboard.writeText !== 'function') {
        throw new Error('Clipboard unavailable');
      }
      await navigator.clipboard.writeText(url);
      if (copyRequestIdRef.current !== requestId) return;
      setCopiedPassage(passageNumber);
      setCopyMessage(
        isMultiTranscript
          ? `Copied link to passage ${passageNumber} (${transcriptLabel}).`
          : `Copied link to passage ${passageNumber}.`,
      );
      copyTimer.current = setTimeout(() => {
        if (copyRequestIdRef.current !== requestId) return;
        setCopiedPassage(current => (current === passageNumber ? null : current));
      }, 4000);
    } catch {
      if (copyRequestIdRef.current !== requestId) return;
      const focusOnOpen = typeof document !== 'undefined'
        && trigger !== null
        && document.activeElement === trigger;
      setCopiedPassage(null);
      setManualCopy({ passage: passageNumber, url, focusOnOpen });
      setCopyMessage(`Could not copy automatically. Select and copy the link to passage ${passageNumber} below.`);
    }
  };

  return <section id="transcript" className="transcript-section" aria-labelledby="transcript-heading" tabIndex={-1}>
    <div className="section-heading">
      <h2 id="transcript-heading">Transcript</h2>
      <div className="transcript-provenance-badges">
        <span className={`origin-badge ${origin}`}>{transcriptOriginLabels[origin]}</span>
        {isMultiTranscript && (
          <span className="small muted transcript-active-meta">
            {[
              activeTranscript.generation ? `Generation ${activeTranscript.generation}` : null,
              formatTranscriptRoleLabel(activeTranscript.role),
            ]
              .filter(Boolean)
              .join(' · ')}
          </span>
        )}
        {origin !== 'archived_research' && (
          <a className="small provenance-link" href="/about#transcript-origins">
            Unreviewed machine transcription
          </a>
        )}
      </div>
    </div>
    <p className="small muted">
      {origin === 'archived_research'
        ? <>Readable view of the archived research transcript; full CHAT notation stays in the downloadable source.{' '}<a href="/about#transcript-origins">Learn more</a></>
        : <>Unreviewed machine draft — check the recording before treating wording or speakers as evidence.{' '}<a href="/about#transcript-origins">Learn more</a></>}
    </p>
    {isMultiTranscript && (
      <div
        id="transcript-switcher"
        className="transcript-switcher"
        role="group"
        aria-labelledby="transcript-switcher-label"
        aria-describedby="transcript-switcher-help"
      >
        <div className="transcript-switcher-header">
          <p id="transcript-switcher-label" className="transcript-switcher-label">
            Transcripts in this session ({session.transcripts.length})
          </p>
        </div>
        <div className="transcript-switcher-options">
          {orderedTranscripts.map(candidate => {
            const isSelected = candidate.id === activeTranscript.id;
            const tags: string[] = [];
            if (candidate.id === session.defaultTranscriptId) tags.push('default');
            if (candidate.id === session.originalTranscriptId) tags.push('original');
            if (candidate.role === 'evaluation') tags.push('exhibit · never default');
            return (
              <button
                key={candidate.id}
                type="button"
                className="button secondary transcript-switcher-button"
                aria-pressed={isSelected}
                onClick={() => onSelectTranscript?.(candidate.id)}
              >
                <span className="transcript-switcher-name">
                  {formatTranscriptOriginLabel(candidate.transcriptOrigin)}
                  {candidate.generation ? ` · generation ${candidate.generation}` : ''}
                  {` · ${formatTranscriptRoleLabel(candidate.role)}`}
                </span>
                {tags.length > 0 && (
                  <span className="transcript-switcher-meta">
                    ({tags.join(', ')})
                  </span>
                )}
              </button>
            );
          })}
        </div>
        <p id="transcript-switcher-help" className="small muted transcript-switcher-help">
          Switching updates the displayed transcript, citations, and URL. Unqualified passage links still resolve to the original transcript.
        </p>
        <p
          className="small muted transcript-switch-status"
          role="status"
          aria-live="polite"
          aria-atomic="true"
        >
          {switchStatusMessage}
        </p>
      </div>
    )}
    {activeTranscript.role !== 'evaluation' && evaluationExhibits.length > 0 && (
      <div className="v2-exhibit-callout" role="note">
        <p>
          <strong>Evaluation exhibit available (never default):</strong>{' '}
          This locked-test-set session includes a generation-v2 evaluation transcript published beside the archived research transcript for comparison.
        </p>
        <div className="v2-exhibit-callout-actions">
          {evaluationExhibits.map(exhibit => (
            <button
              key={exhibit.id}
              type="button"
              className="button secondary small"
              onClick={() => onSelectTranscript?.(exhibit.id)}
            >
              Inspect evaluation exhibit ({exhibit.id})
            </button>
          ))}
        </div>
      </div>
    )}
    <TranscriptV2Disclosure
      session={session}
      activeTranscript={activeTranscript}
      onSelectTranscript={onSelectTranscript}
    />
    {hasChatNotation ? <div className="transcript-view-controls"><label className="follow-control"><input type="checkbox" checked={showNotation} aria-describedby="transcript-notation-help" onChange={event => {
      setShowNotation(event.target.checked);
      trackArchiveEvent('notation_toggle', { recordingId: session.id, origin, enabled: event.target.checked });
    }} />Show linguistic notation</label><p id="transcript-notation-help" className="small muted">Displays stored CHAT codes and notes without altering source files.</p>{effectiveShowNotation && <p className="small muted">Linked symbols search matching passages across all transcripts.</p>}</div> : activeTranscript.generation === 'v2' ? <p className="small muted transcript-view-controls">Minimal CHAT spoken forms only (<code>xxx</code>, <code>@c</code>, no analysis tiers).</p> : <p className="small muted transcript-view-controls">Local AI draft displayed as generated (no CHAT notation layer).</p>}
    <div className="transcript-search field"><label htmlFor="transcript-query">Find within this transcript</label><div className="search-input"><Search size={18} aria-hidden="true" /><input id="transcript-query" type="search" value={query} onChange={event => { findEdited.current = true; setQuery(event.target.value); }} placeholder="A word, name, or phrase" autoComplete="off" spellCheck={false} aria-describedby="transcript-search-help" /></div><p id="transcript-search-help" className="small muted">Searches displayed text and speaker labels.</p></div>
    <p className="small muted" role="status">{activeQuery.trim() ? `${results.length.toLocaleString()} matching ${results.length === 1 ? 'passage' : 'passages'}` : `${passages.length.toLocaleString()} transcript ${passages.length === 1 ? 'passage' : 'passages'}`}</p>
    <p className="small muted transcript-live-status" role="status" aria-live="polite" aria-atomic="true">{message}</p>
    <p className="small muted transcript-copy-status" role="status" aria-live="polite" aria-atomic="true">{copyMessage}</p>
    {manualCopy && (
      <div className="passage-manual-copy">
        <label htmlFor="manual-passage-link">Link to passage {manualCopy.passage}</label>
        <div>
          <input ref={manualCopyInput} id="manual-passage-link" value={manualCopy.url} readOnly />
          <button
            type="button"
            className="button secondary"
            onClick={() => {
              const returnTarget = manualCopyTriggerRef.current;
              manualCopyTriggerRef.current = null;
              setManualCopy(null);
              if (returnTarget && returnTarget.isConnected) {
                returnTarget.focus();
              }
            }}
          >
            <X size={16} aria-hidden="true" />Close
          </button>
        </div>
      </div>
    )}
    <div className="transcript-lines">
      {visibleRows.map(({ passage, index, text, links }) => {
        const passageNumber = index + 1;
        const isCopied = copiedPassage === passageNumber;
        const isAiSpeaker = isPassageAiSpeaker(passage, activeTranscript);
        const isAbstention = isAiSpeaker && isAiSpeakerAbstention(passage.speaker);
        const anchorParams = new URLSearchParams();
        anchorParams.set('transcript', activeTranscript.id);
        if (currentFrom) anchorParams.set('from', currentFrom);
        const anchorHref = `?${anchorParams.toString()}#p${passageNumber}`;
        return (
          <div
            className={`transcript-line${linkedIndex === index ? ' is-linked' : ''}`}
            id={`p${passageNumber}`}
            key={`${activeTranscript.id}-${index}`}
            tabIndex={-1}
            ref={node => { if (node) rows.current.set(index, node); else rows.current.delete(index); }}
          >
            <div className="transcript-cue">
              <a
                className="passage-anchor"
                href={anchorHref}
                onClick={event => {
                  if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey || event.button !== 0) {
                    return;
                  }
                  event.preventDefault();
                  onSelectPassage(passageNumber);
                }}
              >
                <span className="sr-only">Passage </span><span aria-hidden="true">#</span>{passageNumber}
              </a>
              {typeof passage.start === 'number' && (
                <span className="small muted transcript-timestamp">{timeLabel(passage.start)}</span>
              )}
            </div>
            {isAiSpeaker ? (
              <div className="transcript-utterance">
                <p className="transcript-speaker-ai">
                  <span className={`speaker-ai-tag${isAbstention ? ' is-abstention' : ''}`}>
                    {passage.speaker}
                  </span>
                  {isAbstention && (
                    <span className="sr-only"> (attribution abstention)</span>
                  )}
                </p>
                <p className="transcript-text">
                  <TranscriptText
                    sessionId={session.id}
                    origin={origin}
                    text={text}
                    query={activeQuery}
                    links={links}
                  />
                </p>
              </div>
            ) : (
              <p className="transcript-text">
                {passage.speaker && <span className="speaker">{passage.speaker}: </span>}
                <TranscriptText
                  sessionId={session.id}
                  origin={origin}
                  text={text}
                  query={activeQuery}
                  links={links}
                />
              </p>
            )}
            <div className="passage-actions">
              <button
                type="button"
                className="text-button passage-copy-button"
                onClick={event => void copyPassageLink(passageNumber, event.currentTarget)}
                aria-label={isCopied ? `Copied link to passage ${passageNumber}` : `Copy link to passage ${passageNumber}`}
              >
                {isCopied ? <Check size={14} aria-hidden="true" /> : <Link2 size={14} aria-hidden="true" />}
                <span>{isCopied ? 'Copied' : 'Copy link'}</span>
              </button>
              <CitePassageButton passageNumber={passageNumber} />
            </div>
          </div>
        );
      })}
      {!visibleRows.length && <p className="empty-inline">No matching passages. Try a different word or clear your search.</p>}
    </div>
  </section>;
}

export function SessionSources({ session }: { session: Session }) {
  const txCtx = useSessionTranscript();
  const activeTranscript = txCtx?.activeTranscript ?? getDefaultTranscript(session);
  const detailsRef = useRef<HTMLDetailsElement>(null);
  const wasOpenBeforePrintRef = useRef<boolean | null>(null);

  useEffect(() => {
    wasOpenBeforePrintRef.current = null;
    if (typeof window === 'undefined') return;
    const details = detailsRef.current;
    if (!details) return;
    const handleBeforePrint = () => {
      if (wasOpenBeforePrintRef.current === null) {
        wasOpenBeforePrintRef.current = details.open;
      }
      details.open = true;
    };
    const handleAfterPrint = () => {
      if (wasOpenBeforePrintRef.current === null) return;
      details.open = wasOpenBeforePrintRef.current;
      wasOpenBeforePrintRef.current = null;
    };
    window.addEventListener('beforeprint', handleBeforePrint);
    window.addEventListener('afterprint', handleAfterPrint);
    return () => {
      window.removeEventListener('beforeprint', handleBeforePrint);
      window.removeEventListener('afterprint', handleAfterPrint);
      if (wasOpenBeforePrintRef.current !== null) {
        details.open = wasOpenBeforePrintRef.current;
        wasOpenBeforePrintRef.current = null;
      }
    };
  }, [session.id, activeTranscript.id]);

  return <section className="source-section" aria-labelledby="sources-heading">
    <h2 id="sources-heading">Sources &amp; reading notes</h2>
    {session.limits.length > 0 && <ul className="reading-notes">{session.limits.map((limit, index) => <li key={index}>{limit}</li>)}</ul>}
    <div className="source-downloads">{activeTranscript.sources.map(source => <a key={source.id} href={`/api/assets/${encodeURIComponent(source.id)}`} className="text-link download-link" download={source.name} referrerPolicy="no-referrer" onClick={() => {
      const format = ['cha', 'txt', 'json', 'vtt', 'md', 'html'].includes(source.format.toLowerCase()) ? source.format.toLowerCase() : 'other';
      const category = format === 'cha' ? 'chat' : ['txt', 'json', 'vtt'].includes(format) ? 'transcript' : ['md', 'html'].includes(format) ? 'guide' : 'other';
      trackArchiveEvent('source_download', { recordingId: session.id, origin: activeTranscript.transcriptOrigin, format, category });
    }}><Download size={18} aria-hidden="true" /><span><strong>{source.label}</strong><span className="small muted">{source.name} · {source.format.toUpperCase()}</span></span></a>)}</div>
    <details ref={detailsRef} className="technical-notes"><summary>Source identification</summary><p>{session.association}</p><p><strong>Source file: </strong><code>{activeTranscript.sourceName}</code></p>{session.ages.length > 0 && <p><strong>Stored age notation (CHAT): </strong>{session.ages.join(' / ')}</p>}{session.ages.length === 0 && session.inferredAge && <p><strong>Inferred age notation (from filename): </strong>{session.inferredAge}</p>}<p className="small">Source SHA-256</p><code>{activeTranscript.sourceSha256}</code></details>
  </section>;
}
