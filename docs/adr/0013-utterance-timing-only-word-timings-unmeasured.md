# v2 publishes utterance timing only; word timings stay unmeasured sidecars

The brief called for tight word-level forced alignment, but the archive has no human word-level timing (no `%wor` tier) to measure it against, child speech is where aligners are least reliable, and the reader deliberately never seeks audio from transcript timestamps. So v2 uses alignment to give its transcripts utterance-level timestamps, scored against the archived utterance bullets (mean onset and offset error), while word timings remain in machine-readable sidecars labelled unmeasured and never enter minimal CHAT or the reader. Archived research transcripts are not aligned or otherwise touched in v2.

## Considered Options

- Publish an AI word-timing tier in v2 CHAT downloads: useful for acoustic work, but a timing tier invites being treated as data.
- Align the archived research transcripts and flag suspect bullets: the most scientifically valuable option and a strong v3 candidate, but it would attach the first AI layer to human transcripts and deserves its own decision once v2's utterance-level alignment numbers exist.
