# Fixed day-level split with a locked test set

Every published v2 accuracy figure rests on only 47 archived recording days (about 27 hours of utterance-timed speech, ages 1;03–2;01, none at 1;7). We split by recording day, never by file, because same-day `a`/`b`/`c` tapes share setting, mood, and vocabulary. Roughly 32 days train, 7 tune (hyperparameters, decoding, the Unknown-speaker threshold), and 8 form a locked test set that is chosen before any training, overweights 1;6–2;1 (where ADR 0005 puts the fine-tuned model to work), and is opened once per final candidate. The final model is retrained on training plus tuning days with frozen settings, and published figures carry day-level bootstrap confidence intervals.

## Considered Options

- Day-grouped cross-validation (about five fine-tunes): tighter error bars, roughly five times the compute, harder to explain.
- Locked test set plus cross-validation for tuning: most rigorous, most complex. Can still be added later without disturbing the locked test set.

## Consequences

- The test-day list is committed before any training run, and the evaluation log records each time the test set is opened. Opening it to choose between candidates turns it into a tuning set, and the numbers must then be reported as such.
