# v2 learns only spoken forms, xxx, and @c from CHAT

The archived CHAT main lines mix what was said with layers of analytic notation (retracing, pauses, events, overlaps, `[: target]` corrections, `(o)kay`-style omissions) plus a `%xpho` phonetic tier. With about 27 hours of utterance-timed speech (from about 37 hours of tape across 47 recording days), a model asked to reproduce all of it would invent plausible-looking codes, a subtler hallucination than a wrong word. So the fine-tuning target is the spoken word forms (the form actually said, never the `[: target]` correction) plus exactly two learned codes: `xxx`, so the model can mark unintelligible speech instead of guessing, and `@c`, so the child's invented forms stay marked rather than corrected to English. All other notation is stripped from training targets and never generated, and v2 writes minimal CHAT that must pass CLAN's CHECK, alongside plain text for the reader.

## Considered Options

- Plain written words only: easiest to score and cleanest for family, but nothing CHAT-shaped for scholars.
- Full CHAT main lines: most research-shaped, but too little data to learn dozens of codes reliably.

## Consequences

- Evaluation publishes its text normalizer, and reports `xxx` agreement with the archived transcribers and error rates with and without `@c` words, since `@c` spellings vary between transcribers.
- `%xpho` and all analysis tiers are out of scope for v2.
- Base-model primary transcripts (sessions outside the measured age range, per ADR 0005) cannot produce `xxx` or `@c`, so the absence of `xxx` in them never implies the speech was intelligible; disclosures must say so.
