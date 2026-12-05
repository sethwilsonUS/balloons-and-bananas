# v2 pipeline lives in sethlang; Balloons & Bananas only consumes

The v2 pipeline code, the locked test-day list, and the evaluation log live in `~/dev/sethlang` (for example under `tools/v2/`), beside the v1 tools, metadata, and provenance whose outputs they extend. sethlang is a local Git repository that already tracks archive text, so test-day lists and evaluation examples derived from that text stay where such text already lives, and code reaches Colab as plain scripts sent by `google-colab-cli` rather than cloned from a remote. Balloons & Bananas stays a pure consumer of the library through its importer, consistent with its rule that no archive text belongs in that repository.

## Considered Options

- A separate code-only repository (possibly on GitHub so Colab can clone it): cleaner separation, but archive-derived artifacts would need policing in a repository more likely to become public.
- Inside Balloons & Bananas: ruled out by its own guardrails.

## Consequences

- The fine-tuned adapter was trained on archive text and may partly reproduce it, so it is kept in ignored `work/` and the Drive outputs folder and is never published.
