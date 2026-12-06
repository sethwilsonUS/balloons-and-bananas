import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { SessionCiteProvider } from '../src/components/CiteControl';
import SessionCatalogRecord from '../src/components/SessionCatalogRecord';
import { SessionBody } from '../src/components/SessionDetail';
import { parseStoredArchiveData } from '../src/lib/archive-format';
import { getSessionTranscript } from '../src/lib/sessions';
import {
  AI_SPEAKER_DISPLAY_LABELS,
  formatMetricWithCi,
  formatV2ModelSummary,
  hasForbiddenReviewTerms,
  isAiSpeakerAbstention,
  isAiSpeakerDisplayLabel,
  isForbiddenSourceSpeakerCode,
  isPassageAiSpeaker,
  parseTranscriptV2Metadata,
  toAiSpeakerDisplayLabel,
} from '../src/lib/v2-disclosures';

function baseV2Payload(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    reviewStatus: 'unreviewed_evaluated_ai',
    modelKind: 'fine_tuned',
    hfRepo: 'openai/whisper-large-v3',
    modelRevision: 'synthetic-rev-001',
    adapterRevision: 'synthetic-lora-v2',
    inferredAge: '1;09.22',
    insideMeasuredAgeRange: true,
    measuredAgeMin: '1;03.27',
    measuredAgeMax: '2;01.03',
    ageRangeDisclosure: 'Inside measured age range (1;03.27–2;01.03); unreviewed evaluated AI.',
    baseModelXxxCaveat: null,
    accuracy: {
      sourceSplit: 'locked_test',
      gateReportPath: 'tools/v2/reports/locked-test-gate-report.json',
      wer: { estimate: 0.142, ci95: [0.118, 0.169] },
      cer: { estimate: 0.075, ci95: [0.061, 0.092] },
      speakerPrecision: {
        Child: { estimate: 0.964, ci95: [0.948, 0.979] },
        Father: { estimate: 0.958, ci95: [0.939, 0.974] },
      },
      utteranceTimingF1: { estimate: 0.881, ci95: [0.854, 0.906], toleranceMs: 500 },
    },
    modelAgreement: null,
    evaluationExhibit: null,
    ...overrides,
  };
}

test('AI speaker label helpers map ADR 0009 labels and reject all archive source codes', () => {
  assert.deepEqual(AI_SPEAKER_DISPLAY_LABELS, [
    'Child · AI label',
    'Father · AI label',
    'Other speaker · AI label',
    'Unknown speaker',
  ]);
  assert.equal(toAiSpeakerDisplayLabel('Child'), 'Child · AI label');
  assert.equal(toAiSpeakerDisplayLabel('AIC'), 'Child · AI label');
  assert.equal(toAiSpeakerDisplayLabel('Father'), 'Father · AI label');
  assert.equal(toAiSpeakerDisplayLabel('AIF'), 'Father · AI label');
  assert.equal(toAiSpeakerDisplayLabel('Other speaker'), 'Other speaker · AI label');
  assert.equal(toAiSpeakerDisplayLabel('AIO'), 'Other speaker · AI label');
  assert.equal(toAiSpeakerDisplayLabel('Unknown speaker'), 'Unknown speaker');
  assert.equal(toAiSpeakerDisplayLabel('AIU'), 'Unknown speaker');

  assert.equal(isAiSpeakerAbstention('Unknown speaker'), true);
  assert.equal(isAiSpeakerAbstention('Child · AI label'), false);
  assert.equal(isAiSpeakerDisplayLabel('Child · AI label'), true);
  assert.equal(isAiSpeakerDisplayLabel('CHI'), false);

  for (const forbidden of ['CHI', 'FAT', 'MOT', 'PAR0', 'PAR8', '*CHI:', 'Child (CHI, target child)']) {
    assert.equal(isForbiddenSourceSpeakerCode(forbidden), true, `Expected ${forbidden} to be flagged as source code`);
    assert.equal(toAiSpeakerDisplayLabel(forbidden), null, `Expected ${forbidden} to be rejected`);
  }
});

test('hasForbiddenReviewTerms flags ADR 0004 forbidden terms while permitting unreviewed', () => {
  assert.equal(hasForbiddenReviewTerms('Unreviewed evaluated AI draft'), false);
  assert.equal(hasForbiddenReviewTerms('human-reviewed transcript'), true);
  assert.equal(hasForbiddenReviewTerms('reviewed by linguists'), true);
  assert.equal(hasForbiddenReviewTerms('verified wording'), true);
  assert.equal(hasForbiddenReviewTerms('research-grade transcript'), true);
  assert.equal(hasForbiddenReviewTerms('research grade'), true);
});

test('parseTranscriptV2Metadata enforces measured age range, base caveat, evaluation exhibit, and ADR 0004 rules', () => {
  const validInside = parseTranscriptV2Metadata(baseV2Payload(), { role: 'primary' });
  assert.ok(validInside);
  assert.equal(validInside.insideMeasuredAgeRange, true);
  assert.ok(validInside.accuracy);
  assert.equal(formatMetricWithCi(validInside.accuracy.wer), '14.2% (95% CI 11.8%–16.9%)');
  assert.match(formatV2ModelSummary(validInside), /fine-tuned model, adapter synthetic-lora-v2/);

  const validOutside = parseTranscriptV2Metadata(
    baseV2Payload({
      modelKind: 'base',
      adapterRevision: null,
      inferredAge: '2;09.12',
      insideMeasuredAgeRange: false,
      ageRangeDisclosure: 'Outside measured age range (1;03.27–2;01.03); accuracy not measured at this age.',
      baseModelXxxCaveat: 'Base model cannot emit xxx or @c; absence of xxx never implies intelligible speech.',
      accuracy: null,
    }),
    { role: 'primary' },
  );
  assert.ok(validOutside);
  assert.equal(validOutside.insideMeasuredAgeRange, false);
  assert.equal(validOutside.accuracy, null);

  // Reject accuracy claimed outside measured age range
  assert.equal(
    parseTranscriptV2Metadata(
      baseV2Payload({
        modelKind: 'base',
        adapterRevision: null,
        insideMeasuredAgeRange: false,
        ageRangeDisclosure: 'accuracy not measured at this age',
        baseModelXxxCaveat: 'Base model cannot emit xxx.',
      }),
      { role: 'primary' },
    ),
    null,
  );
  // Reject missing base-model xxx caveat
  assert.equal(
    parseTranscriptV2Metadata(baseV2Payload({ modelKind: 'base', baseModelXxxCaveat: null }), { role: 'primary' }),
    null,
  );
  // Reject evaluation role without evaluationExhibit or with neverDefault !== true
  assert.equal(parseTranscriptV2Metadata(baseV2Payload(), { role: 'evaluation' }), null);
  assert.equal(
    parseTranscriptV2Metadata(
      baseV2Payload({
        evaluationExhibit: {
          isEvaluationExhibit: true,
          neverDefault: false,
          lockedTestDay: '010922',
          archivedTranscriptPath: '010922.cha',
        },
      }),
      { role: 'evaluation' },
    ),
    null,
  );
  // Reject non-evaluation role carrying evaluationExhibit
  assert.equal(
    parseTranscriptV2Metadata(
      baseV2Payload({
        evaluationExhibit: {
          isEvaluationExhibit: true,
          neverDefault: true,
          lockedTestDay: '010922',
          archivedTranscriptPath: '010922.cha',
        },
      }),
      { role: 'primary' },
    ),
    null,
  );
  // Reject non-locked_test accuracy sourceSplit, mismatched measured age range, or bad WER bounds
  assert.equal(
    parseTranscriptV2Metadata(
      baseV2Payload({
        accuracy: {
          ...((baseV2Payload().accuracy as Record<string, unknown>)),
          sourceSplit: 'tune',
        },
      }),
      { role: 'primary' },
    ),
    null,
  );
  assert.equal(
    parseTranscriptV2Metadata(
      baseV2Payload({
        inferredAge: '2;09.12',
        insideMeasuredAgeRange: true,
      }),
      { role: 'primary' },
    ),
    null,
  );
  assert.equal(
    parseTranscriptV2Metadata(
      baseV2Payload({
        inferredAge: null,
        insideMeasuredAgeRange: true,
      }),
      { role: 'primary' },
    ),
    null,
  );
  assert.equal(
    parseTranscriptV2Metadata(
      baseV2Payload({
        measuredAgeMin: '1;00.00',
      }),
      { role: 'primary' },
    ),
    null,
  );
  // Allow WER/CER above 1.0 when insertions outnumber reference tokens
  const highWerParsed = parseTranscriptV2Metadata(
    baseV2Payload({
      accuracy: {
        ...((baseV2Payload().accuracy as Record<string, unknown>)),
        wer: { estimate: 1.15, ci95: [1.02, 1.31] },
        cer: { estimate: 1.04, ci95: [0.95, 1.12] },
      },
    }),
    { role: 'primary' },
  );
  assert.ok(highWerParsed);
  assert.equal(highWerParsed.accuracy?.wer.estimate, 1.15);

  // Reject forbidden ADR 0004 review status or wording
  assert.equal(parseTranscriptV2Metadata(baseV2Payload({ reviewStatus: 'verified' }), { role: 'primary' }), null);
  assert.equal(
    parseTranscriptV2Metadata(
      baseV2Payload({ ageRangeDisclosure: 'Research-grade transcript inside measured age range.' }),
      { role: 'primary' },
    ),
    null,
  );
});

test('rendered v2 disclosures, evaluation exhibits, and AI speaker labels contain zero ADR 0004 forbidden terms', async () => {
  const raw = JSON.parse(await readFile(path.resolve('tests/fixtures/archive.json'), 'utf8')) as unknown;
  const data = parseStoredArchiveData(raw);

  const carousel = data.sessions.find(s => s.id === 'fixture-010922-carousel');
  assert.ok(carousel);
  const evalTx = getSessionTranscript(carousel, 'v2-evaluation');
  assert.ok(evalTx);
  assert.equal(isPassageAiSpeaker(evalTx.passages[0], evalTx), true);

  const evalHtml = renderToStaticMarkup(
    React.createElement(
      SessionCiteProvider,
      {
        session: {
          slug: carousel.slug,
          ages: carousel.ages,
          inferredAge: carousel.inferredAge,
          dates: carousel.dates,
          origin: evalTx.transcriptOrigin,
          transcriptId: evalTx.id,
          generation: evalTx.generation,
          role: evalTx.role,
        },
        initialOrigin: 'https://thesethtapes.example',
        pinnedAccessDate: '2026-12-06',
        children: [
          React.createElement(SessionCatalogRecord, { key: 'cat', session: carousel }),
          React.createElement(SessionBody, {
            key: 'body',
            session: { ...carousel, defaultTranscriptId: 'v2-evaluation' },
          }),
        ],
      },
    ),
  );
  assert.match(evalHtml, /Evaluation exhibit \(locked test set, never default\)/);
  assert.match(evalHtml, /Child · AI label/);
  assert.match(evalHtml, /Father · AI label/);
  assert.match(evalHtml, /Other speaker · AI label/);
  assert.match(evalHtml, /Unknown speaker/);
  assert.match(evalHtml, /14\.2% \(95% CI 11\.8%–16\.9%\)/);
  assert.equal(hasForbiddenReviewTerms(evalHtml), false, 'Rendered AI transcript HTML must never contain reviewed/verified/research-grade');

  const pinwheel = data.sessions.find(s => s.id === 'fixture-020912-pinwheel');
  assert.ok(pinwheel);
  const pinwheelTx = getSessionTranscript(pinwheel, 'v2-primary');
  assert.ok(pinwheelTx);
  const pinwheelHtml = renderToStaticMarkup(
    React.createElement(
      SessionCiteProvider,
      {
        session: {
          slug: pinwheel.slug,
          ages: pinwheel.ages,
          inferredAge: pinwheel.inferredAge,
          dates: pinwheel.dates,
          origin: pinwheelTx.transcriptOrigin,
          transcriptId: pinwheelTx.id,
          generation: pinwheelTx.generation,
          role: pinwheelTx.role,
        },
        initialOrigin: 'https://thesethtapes.example',
        pinnedAccessDate: '2026-12-06',
        children: React.createElement(SessionBody, { session: pinwheel }),
      },
    ),
  );
  assert.match(pinwheelHtml, /Accuracy not measured at this age/i);
  assert.match(pinwheelHtml, /absence of xxx never implies/i);
  assert.equal(hasForbiddenReviewTerms(pinwheelHtml), false);
});
