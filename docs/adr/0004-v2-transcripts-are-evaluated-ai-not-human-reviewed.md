# v2 transcripts are evaluated AI drafts, not human-reviewed

The v2 GPU upgrade aims for transcripts a scholar could be handed without embarrassment, but we chose published, age-stratified evaluation as the quality bar instead of a human-review gate. Correcting roughly 155 hours of child-speech audio by ear would take on the order of a thousand hours, and there is no immediate plan to contribute to TalkBank/CHILDES. So v2 output stays an AI transcript origin, ships with its measured error rates and full provenance, and is never labelled "reviewed", "verified", or "research-grade".

## Considered Options

- Human review as the only path to research-grade status: most defensible to scholars, but turns v2 into a multi-year listening project before anything ships.
- Contributing drafts to TalkBank for their review workflow: deferred; nothing here prevents it later.

## Consequences

- "Handoff-ready" means a recipient can see, per age band and per speaker role, how accurate the AI layer is and exactly how it was produced; an unmeasured claim of quality does not meet the bar.
- Human review can still be layered on later as a separate status without relabelling v2 output.
- No new human gold transcripts will be made. Accuracy is measured only against held-out archived research transcripts, whose source ages end at 2;01.03, so only 28 of the 300 untranscribed recordings/sessions (27 of 299 filename stems) fall inside the measured age range. Every older session is disclosed as "accuracy not measured at this age".
- Agreement between independent AI transcripts may be computed and published as a diagnostic, always labelled as model agreement and never presented as accuracy.
