import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseStoredArchiveData } from '../src/lib/archive-format';
import { isLinguisticMarkerId, isLinguisticSpeaker, linguisticMarkers } from '../src/lib/linguistic-markers';
import {
  isAiAttributedChildSpeaker,
  makeLinguisticSearch,
  makeWidenedLinguisticSearch,
  passageMatchesSpeakerScope,
  utteranceText,
} from '../src/lib/linguistic-search';
import type { Passage, Session } from '../src/lib/types';

function mockSession(id: string, transcript: Passage[], changes: Partial<Session> = {}): Session {
  const origin = changes.origin ?? 'archived_research';
  const sourceName = changes.sourceName ?? `${id}.txt`;
  const sources = changes.sources ?? [];
  const sourceSha256 = changes.sourceSha256 ?? '';
  const transcriptId = origin === 'archived_research' ? 'archived-research' : origin === 'talkbank_ai_draft' ? 'talkbank-ai' : 'v1';
  return {
    id,
    slug: id,
    legacyId: id,
    sourceName,
    title: 'A session',
    overview: 'An AI-written guide.',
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
const child = (text: string, changes: Partial<Passage> = {}): Passage => ({ text, speaker: 'Seth (CHI, target child)', ...changes });

test('only archived CHI labels establish child identity; other sources and labels stay in any scope', () => {
  const search = makeLinguisticSearch([
    mockSession('chi', [child('where am I ?')]),
    mockSession('chi-code', [child('where am I ?', { speaker: 'CHI' })]),
    mockSession('parent', [child('where am I ?', { speaker: 'Bob Wilson (FAT, father)' })]),
    mockSession('other-child', [child('where am I ?', { speaker: 'Child (CH2)' })]),
    mockSession('named-child', [child('where am I ?', { speaker: 'Seth' })]),
    mockSession('par', [child('where am I ?', { speaker: 'Participant (PAR2)' })]),
    mockSession('talkbank-par', [child('where am I ?', { speaker: 'Participant (PAR2)' })], { origin: 'talkbank_ai_draft' }),
    mockSession('talkbank-chi', [child('where am I ?')], { origin: 'talkbank_ai_draft' }),
    mockSession('local', [{ text: 'where am I ?' }], { origin: 'local_ai_draft' }),
    mockSession('local-chi', [child('where am I ?')], { origin: 'local_ai_draft' }),
    mockSession('metadata', [{ text: 'where am I ?' }]),
  ]);
  assert.deepEqual([...search('question').keys()], ['chi', 'chi-code']);
  assert.equal(search('question', 'any').size, 10);
  assert.ok(!search('question', 'any').has('metadata'));
});

test('metadata, notes, dependent tiers and local editorial explanations are never lexical evidence', () => {
  const search = makeLinguisticSearch([
    mockSession('notes', [
      child('hello .\n  Note: why? no! I was here (.) [/] [//]'),
      child('hello .\n  Phonetic transcription (%xpho): why? no! I was here (.) [/] [//]'),
      child('hello .\n  Speech-act annotation (%spa): why? no! I was here'),
      child('hello .\n%mor: why? no! I was here'),
      child('hello . [[LOCAL AI-GENERATED EDITORIAL PROVENANCE COMMENT | why? no! I was here (.) [/] [//] | END LOCAL AI EDITORIAL COMMENT]]'),
      { text: '[Source Comment] why? no! I was here (.) [/] [//]' },
    ]),
    mockSession('local-notes', [
      { text: 'the ferry arrived .\nNote: why? no! I was here' },
    ], { origin: 'local_ai_draft' }),
    mockSession('notes-only', [child('Note: why? no! I was here')]),
  ]);
  for (const marker of linguisticMarkers) assert.equal(search(marker.id, 'any').size, 0, marker.id);
});

test('CHAT symbols are exact top-level source notation, not repetitions inferred from words or ASR', () => {
  const search = makeLinguisticSearch([
    mockSession('repeat', [child('go [/] go [/] go .')]),
    mockSession('retrace', [child('go [//] stay .')]),
    mockSession('other-symbols', [child('go [///] stay . [/?] [?] [= he wrote [/] and [//]]')]),
    mockSession('spoken-repeat', [child('go go go .')]),
    mockSession('talkbank', [child('go [/] stay .', { speaker: 'Participant (PAR1)' })], { origin: 'talkbank_ai_draft' }),
    mockSession('local', [child('go [/] stay [//] (.) .')], { origin: 'local_ai_draft' }),
  ]);
  assert.deepEqual([...search('repetition').keys()], ['repeat']);
  assert.deepEqual([...search('repetition', 'any').keys()], ['repeat', 'talkbank']);
  assert.deepEqual([...search('retracing', 'any').keys()], ['retrace']);
  assert.equal(search('repetition').get('repeat')!.count, 1, 'Count passages, not occurrences');
  assert.equal(search('question', 'any').size, 0, 'Bracket uncertainty is not question punctuation');
  assert.equal(search('pause', 'any').size, 0, 'Local ASR cannot supply CHAT notation');
});

test('pause notation includes timed forms and does not use numbers or punctuation outside pause notation', () => {
  const forms = ['(.)', '(..)', '(...)', '(…)', '(7.)', '(2.)', '(1.2)', '(4)', '(.4)', '(1:02.3)'];
  const search = makeLinguisticSearch([
    mockSession('pause', forms.map(form => child(`hello ${form} again .`))),
    mockSession('not-pause', [child('hello ... at 1.2 .'), child('hello [= (.)] .'), child('hello &=event(.) .')]),
  ]);
  assert.equal(search('pause').size, 1);
  assert.equal(search('pause').get('pause')!.count, forms.length);
});

test('lexical matching handles contractions and partial words without counting annotation/event vocabulary', () => {
  const search = makeLinguisticSearch([
    mockSession('forms', [
      child('I’m here, we’re together and I don’t know .'),
      child('(w)here is th(a)t ?'),
      child('what’s happening ?'),
      child("do n't, never and not ."),
      child("don('t) ."),
      child("'no', 'not' and 'never' ."),
    ]),
    mockSession('annotation', [
      child('okay [= no I here what?] [:= not] [?] [=? why] [/?] .'),
      child('hello@i &=what? &~no &-my 0no 0where 0I 0here .'),
      child('yellow hollow theirs knowledge worry .'),
      child('(no) (I) (here) (what?) .'),
    ]),
  ]);
  assert.equal(search('first-person').get('forms')!.count, 1);
  assert.equal(search('deixis').get('forms')!.count, 2);
  assert.equal(search('negation').get('forms')!.count, 4);
  assert.equal(search('question').get('forms')!.count, 2);
  assert.equal(search('wh-question').get('forms')!.count, 2);
  for (const marker of linguisticMarkers) assert.ok(!search(marker.id).has('annotation'), marker.id);
});

test('question mark and wh word must co-occur in the same utterance; words alone do not establish questions', () => {
  const search = makeLinguisticSearch([
    mockSession('separate', [child('where it goes .'), child('is it good ?')]),
    mockSession('same', [child('why is that ?')]),
  ]);
  assert.equal(search('question').size, 2);
  assert.deepEqual([...search('wh-question').keys()], ['same']);
});

test('evidence retains source passage identity and timestamp, caps examples, and does not mutate sources', () => {
  const transcript: Passage[] = [{ text: '[Source Comment] where?' }, ...Array.from({ length: 5 }, (_, i) => child(`where is it ${i} ?\n  Note: source observation`, { start: i === 0 ? 0 : null }))];
  const snapshot = JSON.stringify(transcript);
  const search = makeLinguisticSearch([mockSession('evidence', transcript)]);
  const evidence = search('wh-question').get('evidence')!;
  assert.equal(evidence.count, 5);
  assert.deepEqual(evidence.examples.map(example => example.passageIndex), [1, 2, 3]);
  assert.equal(evidence.examples[0].start, 0);
  assert.equal(evidence.examples[1].start, null);
  assert.equal(evidence.examples[0].speaker, 'Seth (CHI, target child)');
  assert.equal(evidence.examples[0].text, 'where is it 0 ?');
  assert.equal(JSON.stringify(transcript), snapshot);
  assert.strictEqual(search('wh-question').get('evidence'), evidence, 'Repeat requests reuse the index');
  assert.equal(utteranceText(child('hello .\r\nNote: explanation')), 'hello .');
});

test('long exact source excerpts are bounded, and public input guards reject malformed marker/speaker values', () => {
  const speech = `where ${'word '.repeat(150)}?`;
  const evidence = makeLinguisticSearch([mockSession('long', [child(speech)])])('question').get('long')!;
  assert.equal(evidence.examples[0].text, '…' + speech.slice(-500));
  const annotated = `hello [= ${'word '.repeat(120)}no] ${'yes '.repeat(130)}never .`;
  const negation = makeLinguisticSearch([mockSession('long-annotation', [child(annotated)])])('negation').get('long-annotation')!;
  assert.ok(negation.examples[0].text.endsWith('never .'));
  assert.ok(annotated.includes(negation.examples[0].text.replace(/^…|…$/g, '')));
  assert.ok(negation.examples[0].text.length <= 502);
  for (const value of [null, 1, {}, [], 'unknown']) {
    assert.equal(isLinguisticMarkerId(value), false);
    assert.equal(isLinguisticSpeaker(value), false);
  }
  assert.ok(isLinguisticMarkerId('wh-question'));
  assert.ok(isLinguisticSpeaker('child'));
  assert.ok(isLinguisticSpeaker('any'));
});

test('AI-attributed child speech scope matches only Child · AI label in AI transcripts and never enters default CHI scope', async () => {
  const aiPassages: Passage[] = [
    { speaker: 'Child · AI label', speakerKind: 'ai', text: 'no, I want my toy there!' },
    { speaker: 'Father · AI label', speakerKind: 'ai', text: 'where is my cup?' },
    { speaker: 'Other speaker · AI label', speakerKind: 'ai', text: 'I am over here?' },
    { speaker: 'Unknown speaker', speakerKind: 'ai', text: 'no, why is that here?' },
    { text: 'I see no cup?' },
  ];
  const sessions = [
    mockSession('archived', [child('no, I see it .')]),
    mockSession('v2-ai', aiPassages, { origin: 'local_ai_draft' }),
    mockSession('talkbank-ai', [{ speaker: 'Participant (PAR1)', text: 'I am here?' }], { origin: 'talkbank_ai_draft' }),
  ];

  assert.equal(isAiAttributedChildSpeaker(aiPassages[0], 'local_ai_draft'), true);
  assert.equal(isAiAttributedChildSpeaker(aiPassages[1], 'local_ai_draft'), false);
  assert.equal(isAiAttributedChildSpeaker(aiPassages[2], 'local_ai_draft'), false);
  assert.equal(isAiAttributedChildSpeaker(aiPassages[3], 'local_ai_draft'), false);
  assert.equal(isAiAttributedChildSpeaker(aiPassages[4], 'local_ai_draft'), false);
  assert.equal(isAiAttributedChildSpeaker({ speaker: 'Child · AI label' }, 'archived_research'), false);
  assert.equal(isAiAttributedChildSpeaker({ speaker: 'Child · AI label', speakerKind: 'source' }, 'local_ai_draft'), false);

  assert.equal(passageMatchesSpeakerScope(aiPassages[0], 'local_ai_draft', 'child'), false);
  assert.equal(passageMatchesSpeakerScope(aiPassages[0], 'local_ai_draft', 'child', { aiChild: true }), true);
  assert.equal(passageMatchesSpeakerScope(aiPassages[1], 'local_ai_draft', 'child', { aiChild: true }), false);
  assert.equal(passageMatchesSpeakerScope(aiPassages[2], 'local_ai_draft', 'child', { aiChild: true }), false);
  assert.equal(passageMatchesSpeakerScope(aiPassages[3], 'local_ai_draft', 'child', { aiChild: true }), false);

  const search = makeLinguisticSearch(sessions);
  assert.deepEqual([...search('first-person', 'child').keys()], ['archived']);
  assert.deepEqual([...search('first-person', 'aiChild').keys()], ['v2-ai']);
  assert.equal(search('first-person', 'aiChild').get('v2-ai')!.count, 1);
  assert.deepEqual(
    search('first-person', 'aiChild').get('v2-ai')!.examples.map(e => e.passageIndex),
    [0],
  );
  assert.equal(search('question', 'aiChild').size, 0, 'Father, Other speaker, Unknown speaker, and unlabeled passages must be excluded');
  assert.equal(search('wh-question', 'aiChild').size, 0);

  // Fixture regression: default child scope includes only archived CHI across all markers.
  const rawFixture = JSON.parse(await readFile(path.resolve('tests/fixtures/archive.json'), 'utf8')) as unknown;
  const fixtureData = parseStoredArchiveData(rawFixture);
  const fixtureSearch = makeLinguisticSearch(fixtureData.sessions);
  const fixtureWidened = makeWidenedLinguisticSearch(fixtureData.sessions);
  for (const marker of linguisticMarkers) {
    for (const sessionId of fixtureSearch(marker.id, 'child').keys()) {
      const session = fixtureData.sessions.find(s => s.id === sessionId)!;
      assert.equal(session.origin, 'archived_research');
    }
    assert.equal(fixtureSearch(marker.id, 'aiChild').has('fixture-010815-locomotive'), false);
    assert.equal(fixtureWidened(marker.id, 'child').has('fixture-010514-kite'), false);
  }
  assert.equal(fixtureSearch('first-person', 'aiChild').get('fixture-010514-kite')?.count, 1);
  assert.equal(fixtureSearch('first-person', 'aiChild').get('fixture-020912-pinwheel')?.count, 1);
  assert.equal(fixtureSearch('question', 'aiChild').size, 0);
  assert.equal(fixtureWidened('first-person', 'aiChild').get('fixture-010922-carousel')?.get('v2-evaluation')?.count, 1);
});
