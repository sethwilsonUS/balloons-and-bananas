import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import {
  buildCatalog,
  parseStoredArchiveData,
  type StoredSession,
  type StoredSessionTranscript,
} from '../src/lib/archive-format';

function validStoredTranscript(
  overrides: Partial<Record<keyof StoredSessionTranscript, unknown>> = {},
): Record<string, unknown> {
  return {
    id: 'archived-research',
    transcriptOrigin: 'archived_research',
    generation: null,
    role: 'source',
    sourceName: '010815.cha',
    sources: [],
    passages: [],
    sourceSha256: '0'.repeat(64),
    ...overrides,
  };
}

function validMultiTranscriptSession(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  const transcript = validStoredTranscript();
  return {
    id: 'fixture-valid-multi',
    slug: '010815',
    legacyId: 'fixture-valid-multi',
    title: 'Valid multi-transcript session',
    overview: 'Synthetic overview.',
    topics: ['Play and imagination'],
    dates: ['1983-01-15'],
    ages: ['1;08.15'],
    inferredAge: null,
    audio: [],
    preferredAudioId: null,
    moments: [],
    limits: [],
    association: 'Synthetic fixture.',
    transcripts: [transcript],
    defaultTranscriptId: 'archived-research',
    originalTranscriptId: 'archived-research',
    ...overrides,
  };
}

function validStoredSession(overrides: Partial<Record<keyof StoredSession, unknown>> = {}): Record<string, unknown> {
  return {
    id: 'fixture-valid',
    sourceName: '010815.cha',
    title: 'Valid synthetic session',
    overview: 'Synthetic overview.',
    origin: 'archived_research',
    topics: ['Play and imagination'],
    dates: ['1983-01-15'],
    ages: ['1;08.15'],
    audio: [],
    preferredAudioId: null,
    sources: [],
    moments: [],
    limits: [],
    transcript: [],
    sourceSha256: '0'.repeat(64),
    association: 'Synthetic fixture.',
    ...overrides,
  };
}

test('parseStoredArchiveData maps unchanged stored archive.json v1 keys into glossary domain objects', async () => {
  const raw = JSON.parse(await readFile(path.resolve('tests/fixtures/archive.json'), 'utf8')) as Record<string, unknown>;

  // Stored JSON retains legacy storage keys (`entries`, `audio`, `preferredAudioId`).
  assert.ok(Array.isArray(raw.entries));
  assert.equal('sessions' in raw, false);

  const data = parseStoredArchiveData(raw);
  assert.equal(data.version, 1);
  assert.equal(data.sessions.length, (raw.entries as unknown[]).length);
  assert.equal(data.sessions.length, 7);

  const submarine = data.sessions.find(session => session.id === 'fixture-020110-submarine');
  assert.ok(submarine);
  assert.equal(submarine.slug, '020110-tb');
  assert.equal(submarine.legacyId, 'fixture-020110-submarine');
  assert.equal(submarine.recordings.length, 2);
  assert.equal(submarine.preferredRecordingId, 'fixture-audio-submarine-mp3');
  assert.deepEqual(submarine.ages, ['2;01.10']);
  assert.equal(submarine.inferredAge, null);
  assert.equal(submarine.transcripts.length, 1);
  assert.equal(submarine.defaultTranscriptId, 'talkbank-ai');
  assert.equal(submarine.originalTranscriptId, 'talkbank-ai');
  assert.equal('audio' in (submarine as unknown as Record<string, unknown>), false);
  assert.equal('preferredAudioId' in (submarine as unknown as Record<string, unknown>), false);

  const lighthouse = data.sessions.find(session => session.id === 'fixture-020604-lighthouse');
  assert.ok(lighthouse);
  assert.equal(lighthouse.slug, '020604-local');
  assert.equal(lighthouse.legacyId, 'fixture-020604-lighthouse');
  assert.deepEqual(lighthouse.ages, []);
  assert.equal(lighthouse.inferredAge, '2;06.04');
  assert.equal(lighthouse.transcripts.length, 1);
  assert.equal(lighthouse.transcripts[0].generation, 'v1');
  assert.equal(lighthouse.transcripts[0].role, 'primary');

  const pinwheel = data.sessions.find(session => session.id === 'fixture-020912-pinwheel');
  assert.ok(pinwheel);
  assert.equal(pinwheel.slug, '020912-pinwheel');
  assert.equal(pinwheel.transcripts.length, 2);
  assert.equal(pinwheel.originalTranscriptId, 'v1');
  assert.equal(pinwheel.defaultTranscriptId, 'v2-primary');
  assert.equal(pinwheel.sourceName, '020912-v2.txt');
  assert.equal(pinwheel.transcript.length, 3);

  const observatory = data.sessions.find(session => session.id === 'fixture-011103-observatory');
  assert.ok(observatory);
  assert.equal(observatory.slug, '011103');
  assert.equal(observatory.legacyId, 'fixture-011103-observatory');
  assert.deepEqual(observatory.ages, []);
  assert.equal(observatory.inferredAge, null);

  const summary = buildCatalog(data);
  assert.deepEqual(summary.counts, {
    sessions: 7,
    recordings: 3,
    moments: 9,
    original: 3,
    talkbankAi: 1,
    localAi: 3,
  });
});

test('parseStoredArchiveData stays backward compatible with v1 blobs lacking inferredAge and separates source ages', () => {
  const legacyEntry = validStoredSession({ ages: [] });
  assert.equal('inferredAge' in legacyEntry, false);
  const inferredEntry = validStoredSession({ id: 'fixture-inferred', ages: [], inferredAge: '2;03.19' });
  const bothEntry = validStoredSession({ id: 'fixture-both', ages: ['1;08.15'], inferredAge: '2;03.19' });

  const parsed = parseStoredArchiveData({
    version: 1,
    generatedAt: '2026-01-01T00:00:00.000Z',
    entries: [legacyEntry, inferredEntry, bothEntry],
    documents: [],
    assets: {},
  });

  assert.equal(parsed.sessions[0].inferredAge, null);
  assert.equal(parsed.sessions[0].slug, '010815');
  assert.equal(parsed.sessions[0].legacyId, 'fixture-valid');
  assert.equal(parsed.sessions[1].inferredAge, '2;03.19');
  assert.deepEqual(parsed.sessions[1].ages, []);
  assert.equal(parsed.sessions[1].legacyId, 'fixture-inferred');
  // Fallback slugs disambiguate deterministically when older v1 blobs omit `slug`.
  assert.equal(new Set(parsed.sessions.map(session => session.slug)).size, 3);
  // Source age and inferred age never populate together on a loaded session.
  assert.deepEqual(parsed.sessions[2].ages, ['1;08.15']);
  assert.equal(parsed.sessions[2].inferredAge, null);
});

test('parseStoredArchiveData derives approved fallback slugs for v1 blobs lacking slug/legacyId', () => {
  const wavCollision = validStoredSession({
    id: 'local-0wav-011119d',
    sourceName: 'transcripts-ai/0wav/011119d.json',
    ages: [],
    inferredAge: '1;11.19',
  });
  const suppCollision = validStoredSession({
    id: 'local-0extra-82-supp-011119d',
    sourceName: 'transcripts-ai/0extra/82-supp/011119d.json',
    ages: [],
    inferredAge: '1;11.19',
  });
  const ordinary = validStoredSession({
    id: 'archive-010626',
    sourceName: 'transcripts/010626.cha',
    ages: ['1;06.26'],
  });

  const parsed = parseStoredArchiveData({
    version: 1,
    generatedAt: '2026-01-01T00:00:00.000Z',
    entries: [wavCollision, suppCollision, ordinary],
    documents: [],
    assets: {},
  });

  assert.equal(parsed.sessions[0].slug, '011119d');
  assert.equal(parsed.sessions[0].legacyId, 'local-0wav-011119d');
  assert.equal(parsed.sessions[1].slug, '011119d-82-supp');
  assert.equal(parsed.sessions[1].legacyId, 'local-0extra-82-supp-011119d');
  assert.equal(parsed.sessions[2].slug, '010626');
  assert.equal(parsed.sessions[2].legacyId, 'archive-010626');
});

test('parseStoredArchiveData rejects malformed stored payloads and incomplete session entries', () => {
  const wrap = (entries: unknown[]) => ({ version: 1, generatedAt: '', entries, documents: [], assets: {} });

  for (const invalid of [
    null,
    [],
    {},
    { version: 2, generatedAt: '', entries: [], documents: [], assets: {} },
    { version: 1, generatedAt: '', entries: 'not-array', documents: [], assets: {} },
    wrap([{ id: 'bad-session' }]),
    // Arrays present, but missing required fields like topics/title/origin/etc.
    wrap([{ id: 'incomplete-session', audio: [], transcript: [], moments: [] }]),
    wrap([validStoredSession({ topics: undefined })]),
    wrap([validStoredSession({ topics: [123] })]),
    wrap([validStoredSession({ origin: 'unknown_origin' })]),
    wrap([validStoredSession({ preferredAudioId: 42 })]),
    wrap([validStoredSession({ inferredAge: 20319 })]),
    wrap([validStoredSession({ inferredAge: '' })]),
    wrap([validStoredSession({ inferredAge: '   ' })]),
    wrap([validStoredSession({ inferredAge: ['2;03.19'] })]),
    wrap([validStoredSession({ slug: '' })]),
    wrap([validStoredSession({ slug: 'UPPER' })]),
    wrap([validStoredSession({ slug: 'bad slug' })]),
    wrap([validStoredSession({ slug: 123 })]),
    wrap([validStoredSession({ legacyId: '' })]),
    wrap([validStoredSession({ legacyId: '   ' })]),
    wrap([validStoredSession({ id: 'a', slug: '010815' }), validStoredSession({ id: 'b', slug: '010815' })]),
    wrap([validStoredSession({ sources: null })]),
    wrap([validStoredSession({ sourceSha256: undefined })]),
    wrap([validStoredSession({ defaultTranscriptId: 'archived-research' })]),
    wrap([validMultiTranscriptSession({ transcripts: [] })]),
    wrap([validMultiTranscriptSession({ transcripts: 'not-array' })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript(), validStoredTranscript()] })]),
    wrap([validMultiTranscriptSession({ defaultTranscriptId: 'missing' })]),
    wrap([validMultiTranscriptSession({ originalTranscriptId: 'missing' })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ transcriptOrigin: 'bad' })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ role: 'bad-role' })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ generation: '' })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ generation: '   ' })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ generation: 2 })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ generation: 'v1' })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ transcriptOrigin: 'talkbank_ai_draft', generation: 'v1' })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ id: 'v1', transcriptOrigin: 'local_ai_draft', generation: null, role: 'primary' })], defaultTranscriptId: 'v1', originalTranscriptId: 'v1' })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ id: 'v1', transcriptOrigin: 'local_ai_draft', generation: 'v1', role: 'comparison' })], defaultTranscriptId: 'v1', originalTranscriptId: 'v1' })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ id: 'v2-eval', transcriptOrigin: 'local_ai_draft', generation: 'v2', role: 'evaluation' })], defaultTranscriptId: 'v2-eval', originalTranscriptId: 'v2-eval' })]),
    wrap([validMultiTranscriptSession({
      transcripts: [
        validStoredTranscript(),
        validStoredTranscript({ id: 'v2-eval', transcriptOrigin: 'local_ai_draft', generation: 'v2', role: 'primary' }),
      ],
      defaultTranscriptId: 'v2-eval',
      originalTranscriptId: 'archived-research',
    })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ id: '   ' })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ id: 'v2_primary' })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ id: 'V1' })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ id: 'v1/bad' })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ sourceName: undefined })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ sources: null })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ passages: [{ text: 123 }] })] })]),
    wrap([validMultiTranscriptSession({ transcripts: [validStoredTranscript({ sourceSha256: undefined })] })]),
    { version: 1, generatedAt: '', entries: [], documents: [{ id: 'd1', title: 't', description: 'd', category: 'bad', assets: [] }], assets: {} },
    { version: 1, generatedAt: '', entries: [], documents: [], assets: { a1: { pathname: 'p', name: 'n', contentType: 't', bytes: 'bad', sha256: 's' } } },
    { version: 1, generatedAt: '', entries: [], documents: [], assets: null },
    // Ticket 56: evaluation transcript cannot be marked isDefault, nor exist without archived_research
    wrap([validMultiTranscriptSession({
      transcripts: [
        validStoredTranscript(),
        validStoredTranscript({ id: 'v2-eval', transcriptOrigin: 'local_ai_draft', generation: 'v2', role: 'evaluation', isDefault: true }),
      ],
      defaultTranscriptId: 'archived-research',
      originalTranscriptId: 'archived-research',
    })]),
    wrap([validMultiTranscriptSession({
      transcripts: [
        validStoredTranscript({ id: 'v1', transcriptOrigin: 'local_ai_draft', generation: 'v1', role: 'primary' }),
        validStoredTranscript({ id: 'v2-eval', transcriptOrigin: 'local_ai_draft', generation: 'v2', role: 'evaluation' }),
      ],
      defaultTranscriptId: 'v1',
      originalTranscriptId: 'v1',
    })]),
    // Ticket 56: generation 'v2' must carry v2 metadata
    wrap([validMultiTranscriptSession({
      transcripts: [
        validStoredTranscript({ id: 'v2-primary', transcriptOrigin: 'local_ai_draft', generation: 'v2', role: 'primary' }),
      ],
      defaultTranscriptId: 'v2-primary',
      originalTranscriptId: 'v2-primary',
    })]),
    // Ticket 56: source participant codes are refused on v2 AI transcripts, and v1 rejects speakers
    wrap([validMultiTranscriptSession({
      transcripts: [
        validStoredTranscript({ id: 'v2-primary', transcriptOrigin: 'local_ai_draft', generation: 'v2', role: 'primary', passages: [{ text: 'hi', speaker: 'CHI' }] }),
      ],
      defaultTranscriptId: 'v2-primary',
      originalTranscriptId: 'v2-primary',
    })]),
    wrap([validMultiTranscriptSession({
      transcripts: [
        validStoredTranscript({ id: 'v2-primary', transcriptOrigin: 'local_ai_draft', generation: 'v2', role: 'primary', passages: [{ text: 'hi', speaker: 'Child (CHI, target child)' }] }),
      ],
      defaultTranscriptId: 'v2-primary',
      originalTranscriptId: 'v2-primary',
    })]),
    wrap([validMultiTranscriptSession({
      transcripts: [
        validStoredTranscript({ id: 'v1', transcriptOrigin: 'local_ai_draft', generation: 'v1', role: 'primary', passages: [{ text: 'hi', speaker: 'Child · AI label' }] }),
      ],
      defaultTranscriptId: 'v1',
      originalTranscriptId: 'v1',
    })]),
  ]) {
    assert.throws(() => parseStoredArchiveData(invalid), /Archive format mismatch/);
  }
});

test('parseStoredArchiveData accepts multi-transcript sessions and derives fallback slugs from original transcript', () => {
  const v1 = validStoredTranscript({
    id: 'v1',
    transcriptOrigin: 'local_ai_draft',
    generation: 'v1',
    role: 'primary',
    sourceName: 'transcripts-ai/020912.json',
    passages: [{ text: 'v1 text' }],
  });
  const v2 = validStoredTranscript({
    id: 'v2-primary',
    transcriptOrigin: 'local_ai_draft',
    generation: 'v2',
    role: 'primary',
    sourceName: 'transcripts-v2/020912-v2.cha',
    passages: [{ text: 'v2 text', speaker: 'Child · AI label', speakerKind: 'ai' }],
    v2: {
      reviewStatus: 'unreviewed_evaluated_ai',
      modelKind: 'base',
      hfRepo: 'openai/whisper-large-v3',
      modelRevision: 'synthetic-rev-001',
      adapterRevision: null,
      inferredAge: '2;09.12',
      insideMeasuredAgeRange: false,
      measuredAgeMin: '1;03.27',
      measuredAgeMax: '2;01.03',
      ageRangeDisclosure: 'Outside measured age range (1;03.27–2;01.03); accuracy not measured at this age.',
      baseModelXxxCaveat: 'Base model cannot emit xxx or @c; absence of xxx never implies intelligible speech.',
      accuracy: null,
      modelAgreement: null,
      evaluationExhibit: null,
    },
  });
  const parsed = parseStoredArchiveData({
    version: 1,
    generatedAt: '2026-01-01T00:00:00.000Z',
    entries: [validMultiTranscriptSession({
      id: 'local-020912',
      slug: undefined,
      sourceName: 'transcripts-ai/020912.json',
      ages: [],
      inferredAge: '2;09.12',
      transcripts: [v1, v2],
      defaultTranscriptId: 'v2-primary',
      originalTranscriptId: 'v1',
    })],
    documents: [],
    assets: {},
  });

  assert.equal(parsed.sessions.length, 1);
  const session = parsed.sessions[0];
  assert.equal(session.slug, '020912');
  assert.equal(session.sourceName, 'transcripts-v2/020912-v2.cha');
  assert.deepEqual(session.transcript, [{ text: 'v2 text', speaker: 'Child · AI label', speakerKind: 'ai' }]);
  assert.equal(session.transcripts.length, 2);
  assert.equal(session.defaultTranscriptId, 'v2-primary');
  assert.equal(session.originalTranscriptId, 'v1');

  // Mismatched session age vs v2 inferredAge must fail closed
  assert.throws(
    () => parseStoredArchiveData({
      version: 1,
      generatedAt: '2026-01-01T00:00:00.000Z',
      entries: [validMultiTranscriptSession({
        id: 'local-010514',
        slug: '010514',
        ages: [],
        inferredAge: '1;05.14',
        transcripts: [v2],
        defaultTranscriptId: 'v2-primary',
        originalTranscriptId: 'v2-primary',
      })],
      documents: [],
      assets: {},
    }),
    /Archive format mismatch/,
  );
});
