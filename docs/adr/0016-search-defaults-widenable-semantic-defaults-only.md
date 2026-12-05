# Search covers default transcripts, widenable to all; semantic covers defaults only

With several transcripts per session, searching all of them would show the same tape up to three times and fill the concordance with near-duplicates, while searching only defaults would hide words that v1 or TalkBank heard and v2 did not. Exact search and the concordance cover each session's default transcript plus guides, with an explicit "include all transcripts" option that adds every other transcript; every hit names its transcript and origin, and widened results group hits under their session. Semantic search embeds only default transcripts and guides, since re-embedding non-default transcripts adds AI Gateway traffic (ADR 0001) and noisy related-in-meaning hits for no reader benefit.

## Considered Options

- Search everything, deduplicated to the best hit per session: complete, but obscures which transcript matched.
- Default transcripts only: simplest, but makes v1 and TalkBank evidence unsearchable.

## Consequences

- When a session's default transcript changes, its old default leaves the semantic index and the new one is embedded.
