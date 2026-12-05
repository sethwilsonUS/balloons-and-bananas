# The Seth Tapes

An unlisted reader for the Peters/Wilson childhood-language archive (Seth's recordings, preserved from CHILDES/TalkBank). It serves family and researchers alike: scholarly in structure, warm in tone.

## Readers

**Serious reader**:
The design target: anyone (family member or researcher) who wants to understand, cite, or revisit specific moments in the archive with confidence about where each word came from.
_Avoid_: User, visitor, end user

## Archive content

**Transcript origin**:
Who produced a transcript's speech text: *archived research* (the original study transcripts), *TalkBank AI draft* (machine drafts supplied by TalkBank), or *collection AI draft* (machine drafts generated for this collection, in numbered generations).
_Avoid_: Source type, transcript kind, local AI draft

**Session**:
The citable unit of the collection: one set of associated recordings together with its guide and one or more transcripts. Uniqueness as a real-world recording event is not verified.
_Avoid_: Entry, recording (for the bundle), episode

**Transcript**:
One complete text of a session's speech, with exactly one transcript origin and, for collection AI drafts, one generation. A session may hold several.
_Avoid_: Version (alone), source (alone)

**Generation**:
The numbered release of this collection's AI transcription pipeline that produced a transcript (v1, v2). Archived research and TalkBank AI drafts have no generation.
_Avoid_: Version, run, model

**Primary transcript**:
The one transcript a generation designates to represent a session.
_Avoid_: Main, best, final transcript

**Comparison transcript**:
An additional transcript in a generation, produced to measure model agreement rather than to be read as the session's text.
_Avoid_: Alternate, backup transcript

**Evaluation transcript**:
An AI transcript of a locked-test-set recording, published beside that session's archived research transcript so readers can compare them; never a session's default.
_Avoid_: Comparison transcript (for this), demo, sample

**Default transcript**:
The transcript a session opens to: its archived research transcript if one exists, otherwise the primary transcript of the newest qualifying generation (or the existing TalkBank AI draft when no qualifying collection generation exists).
_Avoid_: Current, latest transcript

**Minimal CHAT**:
CHAT containing only participant codes, timestamps, spoken word forms, unintelligible-speech markers (`xxx`), and child-form markers (`@c`), with no analysis tiers or other notation.
_Avoid_: CHAT-lite, CHAT draft, research CHAT

**Recording**:
A single audio file belonging to a session; a session may have several (e.g., an archive MP3 and a WAV, or a listening copy).
_Avoid_: Track, file (in UI copy)

**Guide**:
The AI-written companion to one session, written from one named transcript of it: overview, topics, and moments. Never evidence of what was said.
_Avoid_: Summary page, AI summary (in UI copy)

**Moment**:
A guide's curated, interpretive highlight within a session, with a title, description, and approximate time span.
_Avoid_: Passage, landmark, "passages to revisit"

**Passage**:
One numbered unit of a transcript (typically an utterance); the citable atom, referred to as "session, transcript, passage N". Passage numbers are only meaningful within one transcript.
_Avoid_: Segment, line, moment

## Speakers

**Source speaker label**:
A participant code written in a transcript by its original producer (e.g., `CHI`, `FAT`, `MOT` in archived research, or `PAR0` in a TalkBank AI draft).
_Avoid_: Real speaker, true speaker

**AI speaker label**:
A speaker role assigned by this collection's v2 attribution: Child, Father, Other speaker, or Unknown speaker. Always shown as AI-assigned and never equated with a source speaker label.
_Avoid_: Speaker ID, diarization label, CHI/FAT (for AI labels)

**Unknown speaker**:
The AI speaker label given when attribution is not confident enough to name a role; an abstention, not a claim that the speaker is someone else.
_Avoid_: Other, unidentified (for this label)

**Source child speech**:
Utterances carrying the source speaker label `CHI` in archived research transcripts; the default child scope for linguistic evidence.
_Avoid_: Child speech (unqualified), Seth's words

**AI-attributed child speech**:
Passages given the AI speaker label Child in an AI transcript; an opt-in exploration scope, never merged with source child speech.
_Avoid_: Child speech (unqualified), inferred child speech

## Transcript quality

**Measured age range**:
The span of source ages covered by the held-out archived research transcripts used to evaluate an AI transcript layer; accuracy figures apply only to sessions inside it.
_Avoid_: Validated ages, tested range

**Locked test set**:
The archived research recording days withheld from all training and tuning, chosen before any training and opened once per final candidate; the only source of published accuracy figures.
_Avoid_: Validation set, holdout (unqualified), benchmark

**Model agreement**:
How closely two independently produced AI transcripts of the same recording match. A diagnostic of consistency, never evidence of accuracy.
_Avoid_: Confidence, consensus, accuracy (for this measure)

## Age

**Source age**:
The child's age as recorded in a transcript's own CHAT metadata (years;months.days).
_Avoid_: Real age, verified age

**Inferred age**:
An age read from a session's filename (which follows the same years-months-days pattern), always shown as inferred and never as a source age.
_Avoid_: Estimated age, approximate age

**Age band**:
A fixed six-month span of the child's age (e.g., 2;0–2;5) used to browse the collection longitudinally.
_Avoid_: Period, era, stage

## Search

**Exact search**:
Retrieval by the words, spellings, and notation actually present in guides and transcripts; the mode linguists rely on.
_Avoid_: Keyword search, full-text search

**Semantic search**:
Retrieval by meaning, so a conceptual query can find guide prose and passages that use different words.
_Avoid_: AI search, vector search (in UI copy)

**Hybrid search**:
The default search experience: exact and semantic results merged into one ranked list, with each result showing why it matched.
_Avoid_: Smart search

**Widened search**:
Search that adds every non-default transcript (earlier generations, TalkBank AI drafts, comparison and evaluation transcripts) to the default transcripts, with each hit naming its transcript.
_Avoid_: Deep search, advanced search, full search

**Match label**:
The stated reason a search hit appears: *Exact match* (the words occur) or *Related in meaning* (semantic only). A related-in-meaning hit is never evidence that words were said.
_Avoid_: Score, relevance badge

**Concordance**:
An evidence view listing every passage that exactly matches a query, one keyword-in-context line per passage, ordered by age. Contains exact matches only, from default transcripts unless widened search is on.
_Avoid_: KWIC (in UI copy), passage list
