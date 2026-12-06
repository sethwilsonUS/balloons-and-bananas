# AI speaker labels claim only Child, Father, Other, or Unknown

v2 attributes speakers using a classifier trained on the archived research transcripts' participant codes. Those codes are dominated by CHI and FAT, while the mother and recurring visitors have only hundreds to dozens of examples, and naming the wrong person is more damaging than being vague. So AI speaker labels are limited to Child, Father, and Other speaker, each marked as AI-assigned, with an Unknown speaker fallback whenever confidence falls below a threshold tuned on held-out archived tapes to favour abstaining over mislabelling.

## Considered Options

- Anonymous clusters only (Speaker 1, 2, …, as in TalkBank's `PAR0`–`PAR8` drafts): claims nothing, but cannot answer "what did the child say?", and those drafts already over-split two or three people into as many as nine clusters.
- Full identities including Mother and named visitors: too few examples to avoid putting one relative's words in another's mouth.

## Consequences

- AI speaker labels never reuse the archive's participant codes as if they were source labels; the two stay distinguishable everywhere, including minimal CHAT headers.
- Attribution accuracy is measured only inside the measured age range. Child-versus-adult is expected to hold up at older ages and Father to stay stable across 1982–1985, but neither is measured there, and other adult men (grandfather, relatives, visitors) are the main risk to Father labels.
