# Ship gates: beat the baseline, do no harm, 95% speaker precision

v2 components replace live output only if they clear gates on the locked test set; otherwise their defined fallback stays. The fine-tuned model must lower child word error versus the v2 base model without raising adult word error or invented-speech insertions (words where the archived transcript has none) beyond the confidence interval, or the base model becomes primary everywhere and ADR 0005's split falls away. The v2 base model must beat v1's exact settings on the same measures, or v1 remains the default transcript. Among passages not labelled Unknown speaker, Child and Father labels must be at least 95% correct; the Unknown rate is published rather than gated, because an abstaining labeller is honest and a wrong one puts words in someone else's mouth. We rejected fixed absolute targets (for example, child error under 40%) because achievable accuracy on 1-year-old speech is unknown before measuring, and an ungated release because it could replace v1 with something measurably worse.

## Consequences

- v1 receives its first measured accuracy figures from the same locked test set, and those are published alongside v2's.
- Transcribing all untranscribed tapes is cheap relative to fine-tuning, so the gates govern what is published, not whether compute is spent.
