# Fine-tuned transcripts are primary only inside the measured age range

v2 fine-tunes the base model selected by the tuning-day bake-off (ADR 0019) on the archived research transcripts, whose source ages end at 2;01.03. That teaches age-independent things (cassette channel, the father's voice) but also toddler phonology and CHAT forms that could distort an older child's speech, and per ADR 0004 we cannot measure that harm beyond 2;01. So the fine-tuned model produces the primary v2 transcript only for sessions inside the measured age range (28 of the 300 untranscribed recordings/sessions; 27 of 299 filename stems); every older session's primary v2 transcript comes from the base model. The fine-tuned model still runs on older tapes as a comparison transcript, and per-session model agreement between the two is published as a drift diagnostic.

## Considered Options

- Fine-tuned everywhere: likely gains on adult speech and tape noise for older sessions, but the primary text would rest on an unmeasured assumption.
- No fine-tuning in v2: simpler and cheaper, but leaves the youngest, hardest-to-transcribe tapes no better than v1.

## Consequences

- If the measured age range ever grows (for example, new human transcripts of older tapes), this boundary moves with it rather than staying at 2;01.03.
