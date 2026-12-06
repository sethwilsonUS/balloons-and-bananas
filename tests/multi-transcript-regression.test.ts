import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionCiteProvider } from '../src/components/CiteControl';
import SessionCatalogRecord from '../src/components/SessionCatalogRecord';
import { SessionBody, SessionSources } from '../src/components/SessionDetail';
import { SessionPrintCitation, SessionPrintHeader } from '../src/components/SessionPrintMeta';
import { buildCatalog, parseStoredArchiveData } from '../src/lib/archive-format';
import { buildSessionCitations } from '../src/lib/citations';
import { makeConcordance } from '../src/lib/concordance';
import { summarizeArchiveForAbout } from '../src/lib/research';
import { makeSearch } from '../src/lib/search';
import { getDefaultTranscript, getOriginalTranscript } from '../src/lib/sessions';
import type { ConcordanceRequest, SearchRequest, Session } from '../src/lib/types';

function parseJsonUnknown(text: string): unknown {
  return JSON.parse(text);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function readFixturePayload(raw: unknown): {
  version: number;
  generatedAt: string;
  entries: Array<Record<string, unknown>>;
  documents: unknown[];
  assets: Record<string, unknown>;
} {
  if (!isRecord(raw)) {
    throw new Error('Expected archive fixture root object');
  }
  if (typeof raw.version !== 'number' || typeof raw.generatedAt !== 'string') {
    throw new Error('Expected archive fixture version and generatedAt');
  }
  if (!Array.isArray(raw.entries) || !raw.entries.every(isRecord)) {
    throw new Error('Expected archive fixture entries array of objects');
  }
  if (!Array.isArray(raw.documents) || !isRecord(raw.assets)) {
    throw new Error('Expected archive fixture documents array and assets object');
  }
  return {
    version: raw.version,
    generatedAt: raw.generatedAt,
    entries: raw.entries,
    documents: raw.documents,
    assets: raw.assets,
  };
}

const ACCESS_DATE = '2026-12-05';
const ORIGIN = 'https://thesethtapes.example';

function renderSessionViews(session: Session): string {
  const defaultTranscript = getDefaultTranscript(session);
  const citationSession = {
    slug: session.slug,
    ages: session.ages,
    inferredAge: session.inferredAge,
    dates: session.dates,
    origin: defaultTranscript.transcriptOrigin,
    transcriptId: defaultTranscript.id,
    generation: defaultTranscript.generation,
    role: defaultTranscript.role,
  };
  const children = [
    React.createElement(SessionPrintHeader, { key: 'header', slug: session.slug, initialOrigin: ORIGIN }),
    React.createElement(SessionCatalogRecord, { key: 'catalog', session }),
    React.createElement(SessionBody, {
      key: 'body',
      session,
      printCitation: React.createElement(SessionPrintCitation, {
        session: citationSession,
        initialOrigin: ORIGIN,
        initialAccessDate: ACCESS_DATE,
      }),
    }),
    React.createElement(SessionSources, { key: 'sources', session }),
  ];
  return renderToStaticMarkup(
    React.createElement(
      SessionCiteProvider,
      { session: citationSession, initialOrigin: ORIGIN, pinnedAccessDate: ACCESS_DATE, children },
    ),
  );
}

function toLegacySingleTranscriptEntry(entry: Record<string, unknown>): Record<string, unknown> {
  if (!Array.isArray(entry.transcripts) || entry.transcripts.length === 0) {
    throw new Error('Expected non-empty transcripts array');
  }
  const transcript = entry.transcripts[0];
  if (!transcript || typeof transcript !== 'object' || Array.isArray(transcript)) {
    throw new Error('Expected transcript record');
  }
  const {
    transcripts: _ts,
    defaultTranscriptId: _dt,
    originalTranscriptId: _ot,
    ...rest
  } = entry;
  return {
    ...rest,
    sourceName: transcript.sourceName,
    origin: transcript.transcriptOrigin,
    sources: transcript.sources,
    transcript: transcript.passages,
    sourceSha256: transcript.sourceSha256,
  };
}

test('single-transcript sessions produce identical rendered pages, search results, concordance, and citations before and after ADR 0006', async () => {
  const rawFixture = readFixturePayload(
    parseJsonUnknown(await readFile(path.resolve('tests/fixtures/archive.json'), 'utf8')),
  );

  const singleEntriesAfter = rawFixture.entries.filter(
    entry => Array.isArray(entry.transcripts) && entry.transcripts.length === 1,
  );
  assert.equal(singleEntriesAfter.length, 4, 'Expected 4 single-transcript representative fixture sessions');

  const legacyPayload = {
    ...rawFixture,
    entries: singleEntriesAfter.map(toLegacySingleTranscriptEntry),
  };
  const adr0006Payload = {
    ...rawFixture,
    entries: singleEntriesAfter,
  };

  const beforeData = parseStoredArchiveData(legacyPayload);
  const afterData = parseStoredArchiveData(adr0006Payload);

  assert.deepEqual(buildCatalog(afterData), buildCatalog(beforeData));
  assert.deepEqual(summarizeArchiveForAbout(afterData), summarizeArchiveForAbout(beforeData));

  for (let i = 0; i < beforeData.sessions.length; i += 1) {
    const beforeSession = beforeData.sessions[i];
    const afterSession = afterData.sessions[i];

    assert.equal(afterSession.transcripts.length, 1);
    assert.equal(afterSession.defaultTranscriptId, afterSession.originalTranscriptId);
    assert.equal(afterSession.defaultTranscriptId, afterSession.transcripts[0].id);

    // 1. Rendered session page HTML (catalog record, print meta, moments, transcript, sources) is identical.
    assert.equal(
      renderSessionViews(afterSession),
      renderSessionViews(beforeSession),
      `Rendered page HTML drifted for session ${afterSession.slug}`,
    );

    // 2. Session-level and passage-level citations (Chicago, APA, BibTeX) are identical.
    const beforeDefault = getDefaultTranscript(beforeSession);
    const afterDefault = getDefaultTranscript(afterSession);
    const beforeWholeCitation = buildSessionCitations(
      {
        slug: beforeSession.slug,
        ages: beforeSession.ages,
        inferredAge: beforeSession.inferredAge,
        dates: beforeSession.dates,
        origin: beforeDefault.transcriptOrigin,
        transcriptId: beforeDefault.id,
        generation: beforeDefault.generation,
        role: beforeDefault.role,
      },
      { origin: ORIGIN, accessDate: ACCESS_DATE },
    );
    const afterWholeCitation = buildSessionCitations(
      {
        slug: afterSession.slug,
        ages: afterSession.ages,
        inferredAge: afterSession.inferredAge,
        dates: afterSession.dates,
        origin: afterDefault.transcriptOrigin,
        transcriptId: afterDefault.id,
        generation: afterDefault.generation,
        role: afterDefault.role,
      },
      { origin: ORIGIN, accessDate: ACCESS_DATE },
    );
    assert.deepEqual(afterWholeCitation, beforeWholeCitation);

    const beforePassageCitation = buildSessionCitations(
      {
        slug: beforeSession.slug,
        ages: beforeSession.ages,
        inferredAge: beforeSession.inferredAge,
        dates: beforeSession.dates,
        origin: beforeDefault.transcriptOrigin,
        transcriptId: beforeDefault.id,
        generation: beforeDefault.generation,
        role: beforeDefault.role,
      },
      { passageNumber: 2, origin: ORIGIN, accessDate: ACCESS_DATE },
    );
    const afterPassageCitation = buildSessionCitations(
      {
        slug: afterSession.slug,
        ages: afterSession.ages,
        inferredAge: afterSession.inferredAge,
        dates: afterSession.dates,
        origin: afterDefault.transcriptOrigin,
        transcriptId: afterDefault.id,
        generation: afterDefault.generation,
        role: afterDefault.role,
      },
      { passageNumber: 2, origin: ORIGIN, accessDate: ACCESS_DATE },
    );
    assert.deepEqual(afterPassageCitation, beforePassageCitation);
  }

  // 3. Search results across browse, text queries, filters, and linguistic markers are identical.
  const searchBefore = makeSearch(beforeData);
  const searchAfter = makeSearch(afterData);
  const searchRequests: SearchRequest[] = [
    {},
    { sort: 'age-desc' },
    { query: 'locomotive' },
    { query: 'submarine' },
    { query: 'pier' },
    { query: 'wooden track' },
    { origin: 'archived_research' },
    { origin: 'local_ai_draft' },
    { topic: 'Play and imagination' },
    { marker: 'repetition', speaker: 'child' },
    { marker: 'repetition', speaker: 'any' },
    { ageMin: 18, ageMax: 32 },
  ];
  for (const request of searchRequests) {
    assert.deepEqual(
      searchAfter(request),
      searchBefore(request),
      `Search result drifted for ${JSON.stringify(request)}`,
    );
  }

  // 4. Concordance results are identical.
  const concordanceBefore = makeConcordance(beforeData);
  const concordanceAfter = makeConcordance(afterData);
  const concordanceRequests: ConcordanceRequest[] = [
    { query: 'locomotive' },
    { query: 'locomotive', origin: 'archived_research' },
    { query: 'submarine' },
    { query: 'compass star' },
  ];
  for (const request of concordanceRequests) {
    assert.deepEqual(
      concordanceAfter(request),
      concordanceBefore(request),
      `Concordance drifted for ${JSON.stringify(request)}`,
    );
  }
});

test('two-transcript fixture session renders and searches cleanly on its default transcript', async () => {
  const raw = parseJsonUnknown(await readFile(path.resolve('tests/fixtures/archive.json'), 'utf8'));
  const data = parseStoredArchiveData(raw);
  const multi = data.sessions.find(session => session.id === 'fixture-020912-pinwheel');
  assert.ok(multi);
  assert.equal(multi.transcripts.length, 2);

  const original = getOriginalTranscript(multi);
  const currentDefault = getDefaultTranscript(multi);
  assert.equal(original.id, 'v1');
  assert.equal(original.generation, 'v1');
  assert.equal(currentDefault.id, 'v2-primary');
  assert.equal(currentDefault.generation, 'v2');

  const html = renderSessionViews(multi);
  assert.match(html, /020912-pinwheel/);
  assert.match(html, /Pinwheel catches the breeze/);
  assert.match(html, /silver ribbon flutter beside the pinwheel/);
  assert.match(html, /020912-v2\.txt/);
  assert.match(html, /id="transcript-switcher"/);
  assert.match(html, /generation v2/);
  assert.match(html, /generation v1/);

  const search = makeSearch(data);
  const response = search({ query: 'silver ribbon' });
  assert.equal(response.total, 1);
  assert.equal(response.results[0].session.id, 'fixture-020912-pinwheel');
  assert.equal(response.results[0].matchedIn, 'transcript');
  assert.equal(response.results[0].matchedPassage, 3);
  assert.equal(response.results[0].matchedTranscriptId, 'v2-primary');
  assert.equal('transcripts' in response.results[0].session, false);

  const concordance = makeConcordance(data);
  const rows = concordance({ query: 'pinwheel' });
  assert.equal(rows.total, 3);
  assert.ok(rows.rows.every(row => row.sessionSlug === '020912-pinwheel' && row.transcriptId === 'v2-primary'));
});
