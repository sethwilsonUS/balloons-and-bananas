# A session holds several transcripts; citations pin the transcript

Until now a session bundled exactly one transcript source, and the importer derived each session's URL slug from that transcript's filename stem, failing on any collision. v2 adds a primary transcript (and, for older tapes, a comparison transcript) for recordings that already have a v1 local AI draft, so we redefined a session as one set of recordings with one or more transcripts rather than minting new sessions per transcript or replacing v1. A citable passage is now session + transcript + passage number, because passage numbering differs between transcripts of the same tape.

## Considered Options

- New sessions per v2 transcript (e.g. `011129b-v2`): matches today's importer, but shows the same tape two or three times in browse and search.
- v2 replaces v1 in the reader: tidy for family, but silently repoints existing passage links, contradicting ADR 0002's promise that legacy links keep working.

## Consequences

- Every existing passage link resolves to the transcript it was created against (v1 or archived research), never silently to a newer one.
- The default transcript is the archived research transcript when one exists; otherwise the primary transcript of the newest qualifying collection generation (or the existing TalkBank AI draft when no qualifying collection generation exists). Older transcripts stay selectable, not hidden.
- Transcript origin becomes a property of each transcript, not of the session; filters and search results must say which transcript matched.
- Existing sessions retain their assigned slugs when additional transcripts are attached, rather than re-deriving slugs from recording stems; transcripts are addressed within the session, so the importer's collision rule applies to sessions, not transcripts.
