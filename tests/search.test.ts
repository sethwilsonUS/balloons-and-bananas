import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parseStoredArchiveData } from '../src/lib/archive-format';
import { isSearchPageSize, isSearchSort, makeSearch } from '../src/lib/search';
import type { ArchiveData, Session } from '../src/lib/types';

function mockSession(id: string, changes: Partial<Session>): Session {
  const origin = changes.origin ?? 'archived_research';
  const sourceName = changes.sourceName ?? id + '.txt';
  const sources = changes.sources ?? [];
  const transcript = changes.transcript ?? [];
  const sourceSha256 = changes.sourceSha256 ?? '';
  const transcriptId = origin === 'archived_research' ? 'archived-research' : origin === 'talkbank_ai_draft' ? 'talkbank-ai' : 'v1';
  return {
    id,
    slug: id,
    legacyId: id,
    sourceName,
    title: 'An everyday conversation',
    overview: 'A short conversation.',
    origin,
    topics: [],
    dates: [],
    ages: [],
    inferredAge: null,
    recordings: [],
    preferredRecordingId: null,
    sources,
    moments: [],
    limits: [],
    transcript,
    sourceSha256,
    association: '',
    transcripts: [{
      id: transcriptId,
      transcriptOrigin: origin,
      generation: origin === 'local_ai_draft' ? 'v1' : null,
      role: origin === 'local_ai_draft' ? 'primary' : 'source',
      sourceName,
      sources,
      passages: transcript,
      sourceSha256,
    }],
    defaultTranscriptId: transcriptId,
    originalTranscriptId: transcriptId,
    ...changes,
  };
}
const data: ArchiveData = { version: 1, generatedAt: '', assets: {}, documents: [], sessions: [
  mockSession('research', { sourceName: 'transcripts/020102.cha', title: 'Café and model trains', topics: ['Play'], dates: ['1983-01-02'], ages: ['2;01.02'], overview: 'Building a station together.', transcript: [{ text: 'Before lunch they ask about the blue locomotive and discuss where it should stop. Later they make lunch.' }] }),
  mockSession('ai', { sourceName: 'transcripts-ai/020604.json', origin: 'local_ai_draft', title: 'A walk in the garden', topics: ['Outdoors'], inferredAge: '2;06.04', transcript: [{ text: 'They wonder whether the locomotive could carry flowers, then return to counting petals.' }] }),
  mockSession('orphan', { sourceName: 'transcripts/010912.cha', title: 'A missing recording', topics: ['Play'], dates: ['1982-01-02'], ages: ['1;09.12'], overview: 'The transcript mentions an imaginary submarine.', transcript: [{ text: 'A submarine travels under the garden.' }] }),
  mockSession('undated', { sourceName: 'transcripts/notes.cha', title: 'Unaged notes', topics: ['Outdoors'], dates: ['1981-05-01'], overview: 'A short unaged recording.', transcript: [{ text: 'Some unaged remark.' }] }),
] };

test('finds transcript-only words and returns surrounding source text', () => {
  const result = makeSearch(data)({ query: 'locomotive' });
  assert.equal(result.total, 2);
  assert.ok(result.results.every(r => r.matchedIn === 'transcript' && r.excerpt.includes('locomotive')));
  assert.ok(result.results.find(r => r.session.id === 'research')!.excerpt.includes('Before lunch'));
  assert.ok(!('transcript' in result.results[0].session) && !('transcripts' in result.results[0].session) && !('defaultTranscriptId' in result.results[0].session) && !('originalTranscriptId' in result.results[0].session), 'Search does not send all transcript passages');
});
test('searches title, guide and transcript with accent and prefix matching', () => {
  const search = makeSearch(data);
  assert.equal(search({ query: 'cafe train' }).results[0].session.id, 'research');
  assert.equal(search({ query: 'imaginary submarine' }).results[0].matchedIn, 'guide');
  assert.equal(search({ query: 'garden locomotive' }).results[0].session.id, 'ai');
});
test('combines origin and topic filters without dropping transcript-only sessions', () => {
  const search = makeSearch(data);
  assert.deepEqual(search({ query: 'locomotive', origin: 'local_ai_draft' }).results.map(r => r.session.id), ['ai']);
  const play = search({ topic: 'Play', sort: 'age-asc' });
  assert.deepEqual(play.results.map(r => r.session.id), ['orphan', 'research']);
  assert.equal(play.results[0].session.recordings.length, 0);
});
test('defaults to age youngest-first without a query, uses source-or-inferred age, puts unaged sessions last, and validates sort', () => {
  const search = makeSearch(data);
  // Default without query is age-asc; sessions with no age sort last even if they have a date.
  assert.deepEqual(search({}).results.map(r => r.session.id), ['orphan', 'research', 'ai', 'undated']);
  assert.deepEqual(search({ sort: 'age-asc' }).results.map(r => r.session.id), ['orphan', 'research', 'ai', 'undated']);
  assert.deepEqual(search({ sort: 'age-desc' }).results.map(r => r.session.id), ['ai', 'research', 'orphan', 'undated']);
  // Card projection preserves source age and inferredAge separately.
  const aiCard = search({ sort: 'age-desc' }).results[0].session;
  assert.deepEqual(aiCard.ages, []);
  assert.equal(aiCard.inferredAge, '2;06.04');
  // With a query, age-desc overrides default relevance cleanly.
  assert.deepEqual(search({ query: 'locomotive', sort: 'age-desc' }).results.map(r => r.session.id), ['ai', 'research']);
  assert.deepEqual(search({ query: 'locomotive', sort: 'age-asc' }).results.map(r => r.session.id), ['research', 'ai']);
  assert.equal(search({ page: -9 }).page, 1);
  assert.equal(search({ page: 1000 }).page, 1);
  assert.equal(search({ query: 'xyzzzznosuchword' }).total, 0);

  // Tie-breaking by filename stem regardless of directory prefix.
  const tiedData: ArchiveData = {
    ...data,
    sessions: [
      mockSession('late-dir-stem-a', { sourceName: 'transcripts-ai/0extra/83/020319a.json', inferredAge: '2;03.19' }),
      mockSession('early-dir-stem-b', { sourceName: 'transcripts/020319b.cha', ages: ['2;03.19'] }),
      mockSession('younger', { sourceName: 'transcripts/011000.cha', ages: ['1;10.00'] }),
    ],
  };
  const tiedSearch = makeSearch(tiedData);
  assert.deepEqual(tiedSearch({ sort: 'age-asc' }).results.map(r => r.session.id), ['younger', 'late-dir-stem-a', 'early-dir-stem-b']);
  assert.deepEqual(tiedSearch({ sort: 'age-desc' }).results.map(r => r.session.id), ['late-dir-stem-a', 'early-dir-stem-b', 'younger']);

  // Sort allowlist validation.
  for (const valid of ['age-asc', 'age-desc', 'relevance']) assert.equal(isSearchSort(valid), true);
  for (const invalid of ['oldest', 'newest', '', null, undefined, 123, 'age', 'AGE-ASC']) assert.equal(isSearchSort(invalid), false);
});

test('linguistic evidence filters transcript speech while retaining session-level query/topic/origin semantics', () => {
  const dataWithMarkers: ArchiveData = { ...data, sessions: [
    mockSession('child-question', { title: 'Garden adventure', topics: ['Outdoors'], transcript: [{ text: 'where is it ?\n  Note: at home', speaker: 'Seth (CHI, target child)', start: 4.5 }] }),
    mockSession('guide-only', { title: 'Garden adventure: where is it?', topics: ['Outdoors'], transcript: [{ text: 'hello .', speaker: 'Seth (CHI, target child)' }] }),
    mockSession('other-topic', { title: 'Garden adventure', topics: ['Play'], transcript: [{ text: 'where is it ?', speaker: 'Seth (CHI, target child)' }] }),
    mockSession('ai-question', { title: 'Garden adventure', topics: ['Outdoors'], origin: 'local_ai_draft', transcript: [{ text: 'where is it ?' }] }),
  ] };
  const search = makeSearch(dataWithMarkers);
  const result = search({ query: 'garden', topic: 'Outdoors', marker: 'wh-question' });
  assert.equal(result.total, 1);
  assert.equal(result.results[0].session.id, 'child-question');
  assert.equal(result.results[0].matchedIn, 'guide');
  assert.equal(result.results[0].excerpt, '');
  assert.equal(result.results[0].linguisticEvidence!.examples[0].text, 'where is it ?');
  assert.equal(result.results[0].linguisticEvidence!.examples[0].passageIndex, 0);
  assert.equal(result.results[0].linguisticEvidence!.examples[0].start, 4.5);
  assert.deepEqual(search({ query: 'garden', marker: 'wh-question', speaker: 'any', origin: 'local_ai_draft' }).results.map(r => r.session.id), ['ai-question']);
  assert.equal(search({ query: 'garden', marker: 'wh-question', origin: 'local_ai_draft' }).total, 0);
  assert.ok(!('linguisticEvidence' in search({ query: 'garden' }).results[0]), 'Ordinary results do not add marker evidence');
  assert.equal(search({ marker: '' }).total, 4);
});

test('linguistic filtering occurs before pagination, with bounded source evidence on each returned card', () => {
  const transcript = [{ text: 'no .', speaker: 'Seth (CHI, target child)' }];
  const many: ArchiveData = { ...data, sessions: Array.from({ length: 41 }, (_, n) => mockSession(`session-${String(n).padStart(2, '0')}`, { transcript: n < 22 ? transcript : [{ text: 'yes .', speaker: 'Seth (CHI, target child)' }] })) };
  const search = makeSearch(many);
  const page = search({ marker: 'negation', page: 2 });
  assert.equal(page.total, 22);
  assert.equal(page.pages, 2);
  assert.equal(page.results.length, 4);
  assert.ok(page.results.every(result => result.matchedIn === 'browse' && result.excerpt === '' && result.linguisticEvidence?.count === 1));
  assert.equal(search({ marker: 'negation', page: 999 }).page, 2);
  assert.equal(search({ marker: 'retracing' }).total, 0);
});

test('list pages use 36 sessions while default detail pages retain 18 with consistent bounds', () => {
  const many: ArchiveData = { ...data, sessions: Array.from({ length: 73 }, (_, n) => mockSession(`session-${String(n).padStart(2, '0')}`, { overview: 'A private guide overview.', transcript: [{ text: 'Private full transcript.' }] })) };
  const search = makeSearch(many);
  const details = search({});
  assert.equal(details.pageSize, 18);
  assert.equal(details.results.length, 18);
  assert.equal(details.pages, 5);
  const list = search({ pageSize: 36 });
  assert.equal(list.pageSize, 36);
  assert.equal(list.total, 73);
  assert.equal(list.results.length, 36);
  assert.equal(list.pages, 3);
  assert.deepEqual(list.results.slice(0, 18), details.results);
  const page2 = search({ pageSize: 36, page: 2 });
  assert.equal(page2.results[0].session.id, 'session-36');
  assert.equal(page2.results.at(-1)!.session.id, 'session-71');
  const last = search({ pageSize: 36, page: 99 });
  assert.equal(last.page, 3);
  assert.deepEqual(last.results.map(result => result.session.id), ['session-72']);
  assert.equal(search({ pageSize: 36, page: -5 }).page, 1);
  assert.ok(list.results.every(result => !('transcript' in result.session) && !('transcripts' in result.session) && !('defaultTranscriptId' in result.session) && !('originalTranscriptId' in result.session) && !('sources' in result.session) && !('sourceSha256' in result.session)), 'Larger pages retain the same public card projection');
});

test('list pagination applies query, origin, theme and linguistic filters before slicing', () => {
  const transcript = [{ text: 'no garden .', speaker: 'Seth (CHI, target child)' }];
  const many: ArchiveData = { ...data, sessions: [
    ...Array.from({ length: 40 }, (_, n) => mockSession(`eligible-${String(n).padStart(2, '0')}`, { topics: ['Outdoors'], transcript })),
    mockSession('other-theme', { topics: ['Play'], transcript }),
    mockSession('other-origin', { origin: 'local_ai_draft', topics: ['Outdoors'], transcript }),
    mockSession('no-marker', { topics: ['Outdoors'], transcript: [{ text: 'garden .', speaker: 'Seth (CHI, target child)' }] }),
    mockSession('no-query', { topics: ['Outdoors'], transcript: [{ text: 'no .', speaker: 'Seth (CHI, target child)' }] }),
  ] };
  const search = makeSearch(many);
  const result = search({ query: 'garden', topic: 'Outdoors', origin: 'archived_research', marker: 'negation', speaker: 'any', pageSize: 36, page: 2 });
  assert.equal(result.total, 40);
  assert.equal(result.pageSize, 36);
  assert.equal(result.pages, 2);
  assert.equal(result.results.length, 4);
  assert.ok(result.results.every(item => item.session.id.startsWith('eligible-') && item.matchedIn === 'transcript' && item.linguisticEvidence?.count === 1 && item.linguisticEvidence.examples.length === 1));
  const empty = search({ marker: 'retracing', pageSize: 36, page: 99 });
  assert.equal(empty.total, 0);
  assert.equal(empty.page, 1);
  assert.equal(empty.pages, 1);
  assert.equal(empty.pageSize, 36);
  assert.deepEqual(empty.results, []);
});

test('page-size validation allows only numeric 18 or 36 and direct callers remain bounded', () => {
  assert.ok(isSearchPageSize(18));
  assert.ok(isSearchPageSize(36));
  for (const value of [null, undefined, '', '18', '36', true, [], {}, 0, -18, 1, 18.5, 35, 37, 1000, NaN, Infinity]) {
    assert.equal(isSearchPageSize(value), false);
  }
  const many: ArchiveData = { ...data, sessions: Array.from({ length: 40 }, (_, n) => mockSession(`session-${n}`, {})) };
  const invalid = makeSearch(many)({ pageSize: 1000 as 18 });
  assert.equal(invalid.pageSize, 18);
  assert.equal(invalid.results.length, 18);
});

test('guide overview and title hits do not duplicate card text or concatenate title text into excerpts', () => {
  const sessionsData: ArchiveData = {
    ...data,
    sessions: [
      mockSession('overview-only', {
        title: 'Wooden bridge session',
        overview: 'Assembling a painted track and sending a blue locomotive across the table.',
        moments: [
          { title: 'Counting station lanterns', description: 'Asking for three paper lanterns near the shed.', start: 12, end: 18, locator: 'Lines 4–6' },
        ],
        transcript: [{ text: 'Look at the station shed right here.' }],
      }),
      mockSession('moment-hit', {
        title: 'Harbor bells in the afternoon',
        overview: 'Folding paper shapes beside the window.',
        moments: [
          { title: 'Brass periscope check', description: 'Spotting pebbles and folding boats through a cardboard periscope.', start: 2, end: 9, locator: 'Lines 1–3' },
        ],
        transcript: [{ text: 'Here is a paper boat.' }],
      }),
      mockSession('duplicate-moment', {
        title: 'Duplicate moment session',
        overview: 'Counting paper stars taped to the reading lamp.',
        moments: [
          { title: 'Counting paper stars', description: 'taped to the reading lamp.', start: null, end: null, locator: 'Lines 1–2' },
        ],
        transcript: [{ text: 'Look up there.' }],
      }),
    ],
  };
  const search = makeSearch(sessionsData);

  // Overview-only hit: no excerpt repeating the overview already shown on the card.
  const overviewOnly = search({ query: 'painted track' });
  assert.equal(overviewOnly.total, 1);
  assert.equal(overviewOnly.results[0].matchedIn, 'guide');
  assert.equal(overviewOnly.results[0].excerpt, '');

  // Title-only hit: matchedIn stays 'guide' and title text is never concatenated into an excerpt.
  const titleOnly = search({ query: 'Wooden bridge session' });
  assert.equal(titleOnly.total, 1);
  assert.equal(titleOnly.results[0].matchedIn, 'guide');
  assert.equal(titleOnly.results[0].excerpt, '');

  // Source filename hit: never fabricates an unrelated transcript excerpt.
  const sourceOnly = search({ query: 'overview-only.txt' });
  assert.equal(sourceOnly.total, 1);
  assert.equal(sourceOnly.results[0].matchedIn, 'guide');
  assert.equal(sourceOnly.results[0].excerpt, '');

  // Moment-only hit: excerpt comes strictly from the matching moment without title or overview concatenated.
  const momentHit = search({ query: 'periscope' });
  assert.equal(momentHit.total, 1);
  assert.equal(momentHit.results[0].matchedIn, 'guide');
  assert.ok(momentHit.results[0].excerpt.includes('Brass periscope check:'));
  assert.ok(!momentHit.results[0].excerpt.includes('Harbor bells in the afternoon'));
  assert.ok(!momentHit.results[0].excerpt.includes('Folding paper shapes beside the window.'));

  // Cross-field title + moment hit: excerpt comes strictly from the moment providing the unseen term.
  const crossField = search({ query: 'harbor periscope' });
  assert.equal(crossField.total, 1);
  assert.equal(crossField.results[0].matchedIn, 'guide');
  assert.ok(crossField.results[0].excerpt.includes('Brass periscope check:'));
  assert.ok(!crossField.results[0].excerpt.includes('Harbor bells in the afternoon'));

  // A moment whose content repeats the overview verbatim is suppressed rather than duplicated.
  const repeatedOverview = search({ query: 'paper stars' });
  assert.equal(repeatedOverview.total, 1);
  assert.equal(repeatedOverview.results[0].matchedIn, 'guide');
  assert.equal(repeatedOverview.results[0].excerpt, '');

  // Long overview (> 180 chars): a term already visible in List's truncated overview stays suppressed,
  // while a term past the 180-character cut returns an overview excerpt (without title text) for List disclosures.
  const longOverviewData: ArchiveData = {
    ...data,
    sessions: [
      mockSession('long-overview', {
        title: 'Long veranda session',
        overview: 'Opening remarks about folding paper maps, sorting wooden blocks, and lining up cardboard houses across the kitchen table while naming streets, corners, and bridges before eventually spotting a telescopic lantern hanging beside the back veranda.',
        transcript: [{ text: 'Here are the wooden blocks.' }],
      }),
    ],
  };
  const longSearch = makeSearch(longOverviewData);
  const earlyHit = longSearch({ query: 'paper maps' });
  assert.equal(earlyHit.total, 1);
  assert.equal(earlyHit.results[0].matchedIn, 'guide');
  assert.equal(earlyHit.results[0].excerpt, '');

  const truncatedHit = longSearch({ query: 'telescopic lantern' });
  assert.equal(truncatedHit.total, 1);
  assert.equal(truncatedHit.results[0].matchedIn, 'guide');
  assert.ok(truncatedHit.results[0].excerpt.includes('telescopic lantern'));
  assert.ok(!truncatedHit.results[0].excerpt.includes('Long veranda session'));
});

test('age-range filter uses source-or-inferred age, excludes unaged sessions, and composes with all other filters', () => {
  const search = makeSearch(data);

  // Empty query + age range acts as filtered browsing in age order (includes inferred age 2;06.04, excludes unaged).
  const twoYearOlds = search({ ageMin: 24, ageMax: 35 });
  assert.deepEqual(twoYearOlds.results.map(r => r.session.id), ['research', 'ai']);
  assert.ok(twoYearOlds.results.every(r => r.matchedIn === 'browse'));

  // Upper bound excludes 2;06.04 (30 months) while retaining 2;01.02 (25 months) and 1;09.12 (21 months).
  const upTo29 = search({ ageMax: 29 });
  assert.deepEqual(upTo29.results.map(r => r.session.id), ['orphan', 'research']);

  // Lower bound includes exact month boundary 30 (2;06.04).
  const from30 = search({ ageMin: 30 });
  assert.deepEqual(from30.results.map(r => r.session.id), ['ai']);

  // Composes with text query, origin, topic, sort, and pagination.
  const queryAndAge = search({ query: 'locomotive', ageMin: 26 });
  assert.deepEqual(queryAndAge.results.map(r => r.session.id), ['ai']);

  // Inverted range returns 0 results cleanly.
  assert.equal(search({ ageMin: 30, ageMax: 20 }).total, 0);

  // Zero-month lower bound still filters out unaged sessions.
  assert.deepEqual(search({ ageMin: 0 }).results.map(r => r.session.id), ['orphan', 'research', 'ai']);
});

test('transcript hits report the 1-based matchedPassage for deep linking while guide and browse hits omit it', () => {
  const passageData: ArchiveData = {
    ...data,
    sessions: [
      mockSession('multi-passage', {
        title: 'Paper lighthouse and harbor bells',
        overview: 'Folding a paper lighthouse beside the window.',
        transcript: [
          { text: 'Ring the harbor bell once for the morning ferry.' },
          { text: 'The paper lighthouse shines over the windowsill harbor.' },
          { text: 'Can the blue locomotive meet the ferry at the pier?' },
        ],
      }),
    ],
  };
  const search = makeSearch(passageData);

  // Pure transcript hit picks passage 3.
  const pierHit = search({ query: 'pier' });
  assert.equal(pierHit.total, 1);
  assert.equal(pierHit.results[0].matchedIn, 'transcript');
  assert.equal(pierHit.results[0].matchedPassage, 3);
  assert.ok(pierHit.results[0].excerpt.includes('pier'));

  // Cross-field query ("paper" in title & passage 2, "pier" only in passage 3) picks passage 3
  // because "pier" is the term missing from the guide.
  const crossFieldHit = search({ query: 'paper pier' });
  assert.equal(crossFieldHit.total, 1);
  assert.equal(crossFieldHit.results[0].matchedIn, 'transcript');
  assert.equal(crossFieldHit.results[0].matchedPassage, 3);
  assert.ok(crossFieldHit.results[0].excerpt.includes('pier'));

  // Long passage where guide term ("paper") appears >270 chars before missing transcript terms ("pier ferry"):
  // excerpt must center on the missing terms so "pier" / "ferry" appear rather than only the early "paper".
  const longPassageData: ArchiveData = {
    ...data,
    sessions: [
      mockSession('long-passage', {
        title: 'Paper workshop',
        overview: 'Folding paper sheets on the table.',
        transcript: [
          { text: 'Spotting the pier far away.' },
          { text: `Folding paper shapes ${'and talking carefully about blocks '.repeat(12)}before meeting the pier ferry at dusk.` },
        ],
      }),
    ],
  };
  const longHit = makeSearch(longPassageData)({ query: 'paper pier ferry' });
  assert.equal(longHit.total, 1);
  assert.equal(longHit.results[0].matchedIn, 'transcript');
  assert.equal(longHit.results[0].matchedPassage, 2);
  assert.ok(longHit.results[0].excerpt.includes('pier'));
  assert.ok(longHit.results[0].excerpt.includes('ferry'));

  const longWidenedHit = makeSearch(longPassageData)({ query: 'paper pier ferry', widened: true });
  assert.equal(longWidenedHit.total, 1);
  assert.equal(longWidenedHit.results[0].matchedIn, 'transcript');
  assert.equal(longWidenedHit.results[0].matchedPassage, 2);
  assert.ok(longWidenedHit.results[0].excerpt.includes('pier'));
  assert.ok(longWidenedHit.results[0].excerpt.includes('ferry'));
  assert.ok(longWidenedHit.results[0].transcriptHits?.[0].excerpt.includes('pier'));
  assert.ok(longWidenedHit.results[0].transcriptHits?.[0].excerpt.includes('ferry'));

  // Guide and browse hits never set matchedPassage.
  const guideHit = search({ query: 'harbor bells' });
  assert.equal(guideHit.results[0].matchedIn, 'guide');
  assert.equal(guideHit.results[0].matchedPassage, undefined);

  const browseHit = search({});
  assert.equal(browseHit.results[0].matchedIn, 'browse');
  assert.equal(browseHit.results[0].matchedPassage, undefined);
});

test('default search covers only defaultTranscript + guides while widened search adds non-default transcripts grouped by session', async () => {
  const rawFixture = JSON.parse(await readFile(path.resolve('tests/fixtures/archive.json'), 'utf8')) as unknown;
  const fixtureData = parseStoredArchiveData(rawFixture);
  const fixtureSearch = makeSearch(fixtureData);

  // Word present ONLY in 020912-pinwheel's non-default v1 transcript ("blades") is hidden by default.
  assert.equal(fixtureSearch({ query: 'blades' }).total, 0);
  assert.equal(fixtureSearch({ query: 'blades', widened: false }).total, 0);

  // Turning widened search on finds 020912-pinwheel with exact v1 attribution & passage #2.
  const widenedBlades = fixtureSearch({ query: 'blades', widened: true });
  assert.equal(widenedBlades.total, 1);
  assert.equal(widenedBlades.results[0].session.slug, '020912-pinwheel');
  assert.equal(widenedBlades.results[0].matchedIn, 'transcript');
  assert.equal(widenedBlades.results[0].matchedTranscriptId, 'v1');
  assert.equal(widenedBlades.results[0].matchedTranscriptOrigin, 'local_ai_draft');
  assert.equal(widenedBlades.results[0].matchedTranscriptGeneration, 'v1');
  assert.equal(widenedBlades.results[0].matchedTranscriptRole, 'primary');
  assert.equal(widenedBlades.results[0].matchedPassage, 2);
  assert.equal(widenedBlades.results[0].transcriptHits?.length, 1);
  assert.equal(widenedBlades.results[0].transcriptHits?.[0].transcriptId, 'v1');
  assert.equal('transcripts' in widenedBlades.results[0].session, false);

  // Shared transcript phrase ("porch railing") groups both v2-primary and v1 hits under ONE session result.
  const defaultPorch = fixtureSearch({ query: 'porch railing' });
  assert.equal(defaultPorch.total, 1);
  assert.equal(defaultPorch.results[0].matchedTranscriptId, 'v2-primary');
  assert.equal(defaultPorch.results[0].transcriptHits, undefined);

  const widenedPorch = fixtureSearch({ query: 'porch railing', widened: true });
  assert.equal(widenedPorch.total, 1);
  assert.equal(widenedPorch.results[0].session.slug, '020912-pinwheel');
  assert.deepEqual(
    widenedPorch.results[0].transcriptHits?.map(hit => `${hit.transcriptId}#p${hit.matchedPassage}`),
    ['v2-primary#p1', 'v1#p1'],
  );

  // Non-default transcript sourceName ("020912-v1.json") and default sourceName ("020912-v2.txt") attribute their transcripts in widened mode.
  assert.equal(fixtureSearch({ query: '020912-v1.json' }).total, 0);
  const widenedSourceName = fixtureSearch({ query: '020912-v1.json', widened: true });
  assert.equal(widenedSourceName.total, 1);
  assert.equal(widenedSourceName.results[0].matchedIn, 'transcript');
  assert.equal(widenedSourceName.results[0].matchedTranscriptId, 'v1');

  const widenedDefaultSourceName = fixtureSearch({ query: '020912-v2.txt', widened: true });
  assert.equal(widenedDefaultSourceName.total, 1);
  assert.equal(widenedDefaultSourceName.results[0].matchedIn, 'transcript');
  assert.equal(widenedDefaultSourceName.results[0].matchedTranscriptId, 'v2-primary');

  // Mixed guide+transcript queries ("afternoon breeze" and "afternoon blades") keep guide contribution visible without false transcript attribution.
  const mixedGuideTranscript = fixtureSearch({ query: 'afternoon breeze', widened: true });
  assert.equal(mixedGuideTranscript.total, 1);
  assert.equal(mixedGuideTranscript.results[0].matchedIn, 'guide');
  assert.equal(mixedGuideTranscript.results[0].matchedTranscriptId, undefined);
  assert.equal(mixedGuideTranscript.results[0].transcriptHits, undefined);

  const splitGuideTranscript = fixtureSearch({ query: 'afternoon blades', widened: true });
  assert.equal(splitGuideTranscript.total, 1);
  assert.equal(splitGuideTranscript.results[0].matchedIn, 'guide');
  assert.equal(splitGuideTranscript.results[0].matchedTranscriptId, undefined);
  assert.equal(splitGuideTranscript.results[0].matchedPassage, undefined);
  assert.equal(splitGuideTranscript.results[0].transcriptHits, undefined);

  // Punctuation-joined queries ("pinwheel-blades") match MiniSearch tokenization and still attribute v1#p2.
  const punctuationWidened = fixtureSearch({ query: 'pinwheel-blades', widened: true });
  assert.equal(punctuationWidened.total, 1);
  assert.equal(punctuationWidened.results[0].matchedIn, 'transcript');
  assert.equal(punctuationWidened.results[0].matchedTranscriptId, 'v1');
  assert.equal(punctuationWidened.results[0].matchedPassage, 2);
  assert.equal(punctuationWidened.results[0].transcriptHits?.length, 1);
  assert.equal(punctuationWidened.results[0].transcriptHits?.[0].transcriptId, 'v1');
  assert.equal(punctuationWidened.results[0].transcriptHits?.[0].matchedPassage, 2);

  // Widened origin-filter browse (without query/marker) surfaces same-origin multi-transcript hits.
  const widenedOriginBrowse = fixtureSearch({ origin: 'local_ai_draft', widened: true });
  const pinwheelBrowse = widenedOriginBrowse.results.find(r => r.session.slug === '020912-pinwheel');
  assert.ok(pinwheelBrowse);
  assert.deepEqual(
    pinwheelBrowse.transcriptHits?.map(hit => hit.transcriptId),
    ['v2-primary', 'v1'],
  );

  // Guide + multi-transcript word ("breeze") surfaces guide excerpt AND both transcript hits grouped under the session.
  const widenedBreeze = fixtureSearch({ query: 'breeze', widened: true });
  assert.equal(widenedBreeze.total, 1);
  assert.equal(widenedBreeze.results[0].matchedIn, 'guide');
  assert.deepEqual(
    widenedBreeze.results[0].transcriptHits?.map(hit => `${hit.transcriptId}#p${hit.matchedPassage}`),
    ['v2-primary#p2', 'v1#p2'],
  );

  // Origin + linguistic marker filters apply per transcript in widened mode without merging AI labels into CHI.
  const mixedData: ArchiveData = {
    ...data,
    sessions: [
      mockSession('eval-session', {
        slug: '010900',
        origin: 'archived_research',
        ages: ['1;09.00'],
        title: 'Mixed research and evaluation session',
        overview: 'Archived research paired with a locked-test evaluation transcript.',
        defaultTranscriptId: 'archived-research',
        originalTranscriptId: 'archived-research',
        transcript: [{ speaker: 'Child (CHI, target child)', text: 'hello station .' }],
        transcripts: [
          {
            id: 'archived-research',
            transcriptOrigin: 'archived_research',
            generation: null,
            role: 'source',
            sourceName: '010900.cha',
            sources: [],
            passages: [{ speaker: 'Child (CHI, target child)', text: 'hello station .' }],
            sourceSha256: 'a'.repeat(64),
          },
          {
            id: 'v2-evaluation',
            transcriptOrigin: 'local_ai_draft',
            generation: 'v2',
            role: 'evaluation',
            sourceName: '010900-eval.txt',
            sources: [],
            passages: [{ text: 'where is the silver compass ?' }],
            sourceSha256: 'b'.repeat(64),
          },
        ],
      }),
    ],
  };
  const mixedSearch = makeSearch(mixedData);
  assert.equal(mixedSearch({ query: 'silver compass', widened: false }).total, 0);
  const evalHit = mixedSearch({ query: 'silver compass', widened: true, origin: 'local_ai_draft' });
  assert.equal(evalHit.total, 1);
  assert.equal(evalHit.results[0].matchedTranscriptId, 'v2-evaluation');
  assert.equal(evalHit.results[0].matchedTranscriptOrigin, 'local_ai_draft');
  assert.equal(evalHit.results[0].matchedTranscriptRole, 'evaluation');

  // Child-only linguistic marker never matches the local AI evaluation transcript, even when widened.
  assert.equal(mixedSearch({ marker: 'wh-question', speaker: 'child', widened: true }).total, 0);
  const anyMarker = mixedSearch({ marker: 'wh-question', speaker: 'any', widened: true });
  assert.equal(anyMarker.total, 1);
  assert.equal(anyMarker.results[0].transcriptHits?.[0].transcriptId, 'v2-evaluation');
  assert.equal(anyMarker.results[0].transcriptHits?.[0].linguisticEvidence?.count, 1);
});

test('widened search computes relevance score only from transcripts surviving the origin filter', () => {
  const rankData: ArchiveData = {
    ...data,
    sessions: [
      mockSession('excluded-high-rank', {
        slug: '020100',
        origin: 'local_ai_draft',
        ages: ['2;01.00'],
        title: 'Local draft lower match',
        overview: '',
        defaultTranscriptId: 'archived-high',
        originalTranscriptId: 'archived-high',
        transcript: [{ speaker: 'Child (CHI, target child)', text: 'lantern lantern lantern .' }],
        transcripts: [
          {
            id: 'archived-high',
            transcriptOrigin: 'archived_research',
            generation: null,
            role: 'source',
            sourceName: '020100.cha',
            sources: [],
            passages: [{ speaker: 'Child (CHI, target child)', text: 'lantern lantern lantern .' }],
            sourceSha256: 'c'.repeat(64),
          },
          {
            id: 'local-low',
            transcriptOrigin: 'local_ai_draft',
            generation: 'v1',
            role: 'primary',
            sourceName: '020100-v1.txt',
            sources: [],
            passages: [{ text: 'quiet room with one lantern nearby .' }],
            sourceSha256: 'd'.repeat(64),
          },
        ],
      }),
      mockSession('surviving-high-rank', {
        slug: '020200',
        origin: 'local_ai_draft',
        ages: ['2;02.00'],
        title: 'Lantern parade',
        overview: '',
        defaultTranscriptId: 'local-high',
        originalTranscriptId: 'local-high',
        transcript: [{ text: 'lantern lantern lantern .' }],
        transcripts: [
          {
            id: 'local-high',
            transcriptOrigin: 'local_ai_draft',
            generation: 'v1',
            role: 'primary',
            sourceName: '020200-v1.txt',
            sources: [],
            passages: [{ text: 'lantern lantern lantern .' }],
            sourceSha256: 'e'.repeat(64),
          },
        ],
      }),
    ],
  };
  const rankSearch = makeSearch(rankData);
  const filtered = rankSearch({ query: 'lantern', origin: 'local_ai_draft', widened: true });
  assert.equal(filtered.total, 2);
  assert.equal(filtered.results[0].session.id, 'surviving-high-rank');
  assert.equal(filtered.results[1].session.id, 'excluded-high-rank');
  assert.equal(filtered.results[1].matchedTranscriptId, 'local-low');
});

test('opt-in AI-attributed child speech keeps off-by-default byte-identical, filters strictly to Child · AI label, and never sums scope counts', async () => {
  const rawFixture = JSON.parse(await readFile(path.resolve('tests/fixtures/archive.json'), 'utf8')) as unknown;
  const fixtureData = parseStoredArchiveData(rawFixture);
  const fixtureSearch = makeSearch(fixtureData);

  // 1. Off-by-default invariance across all markers (default and widened).
  const markers = ['repetition', 'retracing', 'pause', 'question', 'wh-question', 'negation', 'first-person', 'deixis'] as const;
  for (const marker of markers) {
    const baseline = fixtureSearch({ marker, speaker: 'child' });
    const explicitOff = fixtureSearch({ marker, speaker: 'child', aiChild: false });
    assert.deepEqual(explicitOff, baseline, `Off-by-default drifted for ${marker}`);
    assert.equal('linguisticScopeCounts' in baseline, false);
    assert.ok(baseline.results.every(r => !('linguisticChildScope' in r)));
    assert.deepEqual(
      fixtureSearch({ marker, speaker: 'child', widened: true, aiChild: false }),
      fixtureSearch({ marker, speaker: 'child', widened: true }),
    );
  }

  // 2. Opt-in ON includes Child · AI label alongside archived CHI, keeping counts strictly separate.
  const firstPerson = fixtureSearch({ marker: 'first-person', speaker: 'child', aiChild: true });
  assert.deepEqual(
    firstPerson.results.map(r => `${r.session.slug}:${r.linguisticChildScope}`),
    ['010514-kite:ai', '010815:source', '020912-pinwheel:ai', '011103:source'],
  );
  assert.deepEqual(firstPerson.linguisticScopeCounts, {
    sourceChildPassages: 2,
    sourceChildSessions: 2,
    aiChildPassages: 2,
    aiChildSessions: 2,
  });

  // 3. Strictly excludes Other speaker · AI label (010514-kite#p5, 010922#p3), Father · AI label, and Unknown speaker.
  const question = fixtureSearch({ marker: 'question', speaker: 'child', aiChild: true, widened: true });
  assert.deepEqual(question.results.map(r => r.session.slug), ['010815']);
  assert.deepEqual(question.linguisticScopeCounts, {
    sourceChildPassages: 1,
    sourceChildSessions: 1,
    aiChildPassages: 0,
    aiChildSessions: 0,
  });

  // 4. Widened mode with both archived CHI and v2 Child · AI label in the SAME session never merges counts.
  const dualData: ArchiveData = {
    ...data,
    sessions: [
      mockSession('dual', {
        slug: '010900',
        origin: 'archived_research',
        ages: ['1;09.00'],
        defaultTranscriptId: 'archived-research',
        originalTranscriptId: 'archived-research',
        transcript: [
          { speaker: 'Child (CHI, target child)', text: 'I want my hat .' },
          { speaker: 'Child (CHI, target child)', text: 'I see the train .' },
        ],
        transcripts: [
          {
            id: 'archived-research',
            transcriptOrigin: 'archived_research',
            generation: null,
            role: 'source',
            sourceName: '010900.cha',
            sources: [],
            passages: [
              { speaker: 'Child (CHI, target child)', text: 'I want my hat .' },
              { speaker: 'Child (CHI, target child)', text: 'I see the train .' },
            ],
            sourceSha256: 'a'.repeat(64),
          },
          {
            id: 'v2-evaluation',
            transcriptOrigin: 'local_ai_draft',
            generation: 'v2',
            role: 'evaluation',
            sourceName: '010900-eval.txt',
            sources: [],
            passages: [
              { speaker: 'Child · AI label', speakerKind: 'ai', text: 'I want the hat.' },
              { speaker: 'Father · AI label', speakerKind: 'ai', text: 'give me the hat.' },
              { speaker: 'Other speaker · AI label', speakerKind: 'ai', text: 'we see the train.' },
              { speaker: 'Unknown speaker', speakerKind: 'ai', text: 'I am here.' },
            ],
            sourceSha256: 'b'.repeat(64),
          },
        ],
      }),
    ],
  };
  const dualSearch = makeSearch(dualData);
  const dualWidened = dualSearch({ marker: 'first-person', speaker: 'child', aiChild: true, widened: true });
  assert.equal(dualWidened.total, 1);
  assert.deepEqual(dualWidened.linguisticScopeCounts, {
    sourceChildPassages: 2,
    sourceChildSessions: 1,
    aiChildPassages: 1,
    aiChildSessions: 1,
  });
  assert.equal(dualWidened.results[0].transcriptHits?.length, 2);
  assert.equal(dualWidened.results[0].transcriptHits?.[0].linguisticChildScope, 'source');
  assert.equal(dualWidened.results[0].transcriptHits?.[0].linguisticEvidence?.count, 2);
  assert.equal(dualWidened.results[0].transcriptHits?.[1].linguisticChildScope, 'ai');
  assert.equal(dualWidened.results[0].transcriptHits?.[1].linguisticEvidence?.count, 1);

  // 5. speaker: 'any' ignores aiChild and never attaches child-only scope counts.
  const anyRes = fixtureSearch({ marker: 'first-person', speaker: 'any', aiChild: true });
  assert.equal('linguisticScopeCounts' in anyRes, false);
});
