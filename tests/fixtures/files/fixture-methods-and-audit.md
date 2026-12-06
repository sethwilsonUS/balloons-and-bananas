# Sources and methods

This invented fixture document explains how transcript origins, generations, gates, measured age range, comparison transcripts, model agreement, cloud staging, source ages, and filename-inferred ages are kept distinct in the automated test collection.

## Generations, gates, and cloud staging

- **Generation v1 (generated locally):** Whisper speech-recognition drafts generated locally on a Mac with no speaker attribution.
- **Generation v2 (evaluated AI):** Produced on Google Colab GPUs using one temporary, SHA-256-verified Google Drive staging copy holding only the needed recordings and archived CHAT text (no app credentials or privacy configuration; deleted at ship; ADR 0007). Uses minimal CHAT spoken forms (`xxx`, `@c`, no analysis tiers) and AI speaker labels (`Child · AI label`, `Father · AI label`, `Other speaker · AI label`, `Unknown speaker` abstention).
- **Ship gates and measured age range:** Evaluated on a day-level split (32 train, 7 tune, 8 locked test days) against beat-baseline, do-no-harm, and >=95% Child/Father precision gates. Accuracy is measured only within `1;03.27–2;01.03`; older sessions disclose `"accuracy not measured at this age"` and pair a base-model primary transcript (which cannot emit `xxx` or `@c`) with a fine-tuned **comparison transcript** and **model agreement** consistency diagnostic.
- **Evaluation transcripts:** On locked-test-day sessions, generation-v2 evaluation transcripts appear as labelled exhibits beside the archived research transcript and are never the default.

## Ages and dates

- **Source ages:** Archived research transcripts may record the child's age directly in their CHAT metadata (`years;months.days`).
- **Inferred ages:** When a session has no source age, the collection may display an inferred age parsed from a six-digit filename stem, always visibly labelled *(inferred from filename)* and stored separately from source ages.
- **Dates are never inferred:** Calendar dates appear only where established by source metadata and are never derived from filenames.
