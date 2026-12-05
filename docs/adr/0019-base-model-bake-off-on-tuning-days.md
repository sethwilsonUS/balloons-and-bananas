# v2 base model chosen by bake-off on tuning days; fine-tune the winner

v1 already used Whisper large-v3, so a v2 base of the same model gains only from VAD, decoding, and batching and may fail ADR 0012's gate against v1, while newer open models differ in ways that matter for child speech (verbatim variants keep disfluencies instead of normalizing them; some non-Whisper models invent less text during silence). The v2 base model is therefore chosen by a bake-off of three or four open models (including large-v3 with improved processing, a verbatim Whisper variant, and one non-Whisper model, each licence checked when shortlisted) scored on the tuning days only for child and adult word error, invented speech, and literal retention of child forms. The fine-tuned model is a LoRA of the same winning model, so base-versus-fine-tuned comparisons (ADRs 0005 and 0012) measure the effect of fine-tuning, not differences between model families.

## Considered Options

- Whisper large-v3 only: cleanest lineage from v1, but the highest risk of no measurable improvement.
- Pick a newer model on reputation: skips the evidence the rest of v2 depends on.

## Consequences

- The locked test set plays no part in model selection; its figures for the chosen base remain unbiased (ADR 0011).
- Gated models (for example, Hugging Face repositories requiring accepted terms, such as `pyannote`) are eligible for the bake-off and for speaker attribution, accepting a one-time Hugging Face sign-in and terms acceptance by Seth in exchange for the strongest candidates. The access token stays on the Mac; how gated weights reach Colab without a long-lived secret on the VM is settled under ADR 0007's no-secrets rule.
