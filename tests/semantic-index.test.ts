import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { parseStoredArchiveData } from '../src/lib/archive-format';
import {
  buildDefaultSemanticChunks,
  buildSemanticIndex,
  DEFAULT_EMBEDDING_DIMENSIONS,
  DEFAULT_EMBEDDING_MODEL_ID,
  parseSemanticIndexManifest,
} from '../src/lib/semantic-index';
import type { Session } from '../src/lib/types';

function deterministicEmbedder(calls: Array<{ texts: readonly string[]; modelId: string; dimensions: number }>) {
  return async (texts: readonly string[], options: { modelId: string; dimensions: number }) => {
    calls.push({ texts: [...texts], modelId: options.modelId, dimensions: options.dimensions });
    return texts.map((text, index) => {
      const vector = Array.from({ length: options.dimensions }, () => 0);
      const slotA = text.length % options.dimensions;
      const slotB = (index + 1) % options.dimensions;
      vector[slotA] = 3;
      vector[slotB] += 4;
      return vector;
    });
  };
}

test('semantic index embeds only defaultTranscript and guides (never non-default transcripts) and records model + dimensions', async () => {
  const rawFixture = JSON.parse(await readFile(path.resolve('tests/fixtures/archive.json'), 'utf8')) as unknown;
  const fixtureData = parseStoredArchiveData(rawFixture);

  const chunks = buildDefaultSemanticChunks(fixtureData.sessions);
  const pinwheelTranscriptChunks = chunks.filter(
    chunk => chunk.sessionId === 'fixture-020912-pinwheel' && chunk.kind === 'transcript-window',
  );
  assert.equal(pinwheelTranscriptChunks.length, 1);
  assert.equal(pinwheelTranscriptChunks[0].transcriptId, 'v2-primary');
  assert.equal(pinwheelTranscriptChunks[0].generation, 'v2');
  assert.equal(pinwheelTranscriptChunks[0].role, 'primary');
  assert.ok(pinwheelTranscriptChunks[0].text.includes('silver ribbon'));

  // Non-default v1 transcript text ("blades", "gentle") must never enter semantic chunks or embedder payloads.
  assert.equal(
    chunks.some(
      chunk => (chunk.sessionId === 'fixture-020912-pinwheel' && chunk.transcriptId === 'v1') || chunk.text.includes('blades'),
    ),
    false,
  );

  const embedderCalls: Array<{ texts: readonly string[]; modelId: string; dimensions: number }> = [];
  const { index, stats } = await buildSemanticIndex(fixtureData.sessions, {
    embedder: deterministicEmbedder(embedderCalls),
    modelId: DEFAULT_EMBEDDING_MODEL_ID,
    dimensions: DEFAULT_EMBEDDING_DIMENSIONS,
    now: '2026-12-05T20:00:00.000Z',
  });

  assert.equal(index.modelId, DEFAULT_EMBEDDING_MODEL_ID);
  assert.equal(index.dimensions, DEFAULT_EMBEDDING_DIMENSIONS);
  assert.equal(stats.totalChunks, chunks.length);
  assert.equal(stats.embeddedChunks, chunks.length);
  assert.equal(stats.reusedChunks, 0);
  assert.equal(embedderCalls.length, 1);
  assert.equal(
    embedderCalls[0].texts.some(text => text.includes('blades')),
    false,
  );
  assert.ok(
    index.records.every(record => {
      if (record.vector.length !== DEFAULT_EMBEDDING_DIMENSIONS) return false;
      const norm = Math.sqrt(record.vector.reduce((sum, val) => sum + val * val, 0));
      return Math.abs(norm - 1) < 1e-6;
    }),
  );
  assert.deepEqual(parseSemanticIndexManifest(JSON.parse(JSON.stringify(index))), index);
});

test('changing a session defaultTranscriptId removes the old default vectors, embeds only the new default, and reuses unchanged guide chunks', async () => {
  const rawFixture = JSON.parse(await readFile(path.resolve('tests/fixtures/archive.json'), 'utf8')) as unknown;
  const fixtureData = parseStoredArchiveData(rawFixture);
  const pinwheel = fixtureData.sessions.find(session => session.id === 'fixture-020912-pinwheel')!;

  // Start with v1 as the session's default transcript.
  const initialSession: Session = {
    ...pinwheel,
    defaultTranscriptId: 'v1',
    origin: pinwheel.transcripts[0].transcriptOrigin,
    sourceName: pinwheel.transcripts[0].sourceName,
    sources: pinwheel.transcripts[0].sources,
    transcript: pinwheel.transcripts[0].passages,
    sourceSha256: pinwheel.transcripts[0].sourceSha256,
  };

  const firstCalls: Array<{ texts: readonly string[]; modelId: string; dimensions: number }> = [];
  const firstBuild = await buildSemanticIndex([initialSession], {
    embedder: deterministicEmbedder(firstCalls),
    modelId: 'openai/text-embedding-3-large',
    dimensions: 8,
    now: '2026-12-05T20:00:00.000Z',
  });
  assert.equal(firstBuild.stats.embeddedChunks, 3); // 1 overview + 1 moment + 1 v1 transcript window
  assert.ok(
    firstBuild.index.records.some(record => record.chunk.kind === 'transcript-window' && record.chunk.transcriptId === 'v1'),
  );
  assert.equal(
    firstBuild.index.records.some(record => record.chunk.transcriptId === 'v2-primary'),
    false,
  );

  // Swap defaultTranscriptId to v2-primary -> v1 vectors leave, v2-primary is embedded, guide vectors reuse cache.
  const secondCalls: Array<{ texts: readonly string[]; modelId: string; dimensions: number }> = [];
  const secondBuild = await buildSemanticIndex([pinwheel], {
    embedder: deterministicEmbedder(secondCalls),
    modelId: 'openai/text-embedding-3-large',
    dimensions: 8,
    previousIndex: firstBuild.index,
    now: '2026-12-05T20:05:00.000Z',
  });

  assert.equal(secondBuild.stats.reusedChunks, 2); // overview + moment reused
  assert.equal(secondBuild.stats.embeddedChunks, 1); // only new default v2-primary embedded
  assert.equal(secondBuild.stats.removedChunks, 1); // old v1 transcript window removed
  assert.equal(secondCalls.length, 1);
  assert.equal(secondCalls[0].texts.length, 1);
  assert.ok(secondCalls[0].texts[0].includes('silver ribbon'));
  assert.equal(secondCalls[0].texts[0].includes('blades'), false);

  assert.equal(
    secondBuild.index.records.some(record => record.chunk.transcriptId === 'v1'),
    false,
  );
  const newTranscriptRecords = secondBuild.index.records.filter(
    record => record.chunk.kind === 'transcript-window',
  );
  assert.equal(newTranscriptRecords.length, 1);
  assert.equal(newTranscriptRecords[0].chunk.transcriptId, 'v2-primary');

  // Changing embedding modelId or dimensions forces full re-embedding rather than mixing vector spaces (ADR 0001).
  const thirdCalls: Array<{ texts: readonly string[]; modelId: string; dimensions: number }> = [];
  const modelChanged = await buildSemanticIndex([pinwheel], {
    embedder: deterministicEmbedder(thirdCalls),
    modelId: 'openai/text-embedding-3-small',
    dimensions: 16,
    previousIndex: secondBuild.index,
    now: '2026-12-05T20:10:00.000Z',
  });
  assert.equal(modelChanged.index.modelId, 'openai/text-embedding-3-small');
  assert.equal(modelChanged.index.dimensions, 16);
  assert.equal(modelChanged.stats.reusedChunks, 0);
  assert.equal(modelChanged.stats.embeddedChunks, 3);
  assert.ok(modelChanged.index.records.every(record => record.vector.length === 16));
});

test('parseSemanticIndexManifest rejects malformed records, dimension mismatches, and non-finite vectors', () => {
  const valid = {
    version: 1,
    modelId: DEFAULT_EMBEDDING_MODEL_ID,
    dimensions: 2,
    createdAt: '2026-12-05T20:00:00.000Z',
    records: [
      {
        chunk: {
          id: 'fixture-020912-pinwheel::transcript::v2-primary::p1-3',
          sessionId: 'fixture-020912-pinwheel',
          kind: 'transcript-window',
          transcriptId: 'v2-primary',
          transcriptOrigin: 'local_ai_draft',
          generation: 'v2',
          role: 'primary',
          passageStart: 1,
          passageEnd: 3,
          text: 'Watch the silver ribbon flutter beside the pinwheel!',
          textSha256: 'a'.repeat(64),
        },
        vector: [0.6, 0.8],
      },
    ],
  };

  assert.ok(parseSemanticIndexManifest(valid));

  for (const invalid of [
    null,
    {},
    { ...valid, modelId: '' },
    { ...valid, dimensions: 0 },
    { ...valid, records: [{ ...valid.records[0], vector: [0.6] }] },
    { ...valid, records: [{ ...valid.records[0], vector: [0.6, NaN] }] },
    { ...valid, records: [{ ...valid.records[0], chunk: { ...valid.records[0].chunk, transcriptId: 'BAD_ID' } }] },
    { ...valid, records: [{ ...valid.records[0], chunk: { ...valid.records[0].chunk, textSha256: 'short' } }] },
    { ...valid, records: [{ ...valid.records[0], chunk: { ...valid.records[0].chunk, generation: null } }] },
    { ...valid, records: [{ ...valid.records[0], chunk: { ...valid.records[0].chunk, passageEnd: 0 } }] },
  ]) {
    assert.equal(
      parseSemanticIndexManifest(invalid),
      null,
      `Expected malformed manifest to be rejected: ${JSON.stringify(invalid)}`,
    );
  }
});

test('buildSemanticIndex rejects invalid batchSize values rather than dropping vectors', async () => {
  const rawFixture = JSON.parse(await readFile(path.resolve('tests/fixtures/archive.json'), 'utf8')) as unknown;
  const fixtureData = parseStoredArchiveData(rawFixture);
  const calls: Array<{ texts: readonly string[]; modelId: string; dimensions: number }> = [];
  for (const badBatchSize of [NaN, 0, -1, 1.5, Infinity]) {
    await assert.rejects(
      () =>
        buildSemanticIndex(fixtureData.sessions, {
          embedder: deterministicEmbedder(calls),
          batchSize: badBatchSize,
        }),
      RangeError,
    );
  }
  assert.equal(calls.length, 0);
});
