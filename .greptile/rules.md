# Repository Review Rules (`sethwilsonUS/balloons-and-bananas`)

This repository is **public**. Everything committed to Git or posted in PR text/comments is world-readable. Enforce all invariants below strictly without lowering review rigor.

## Privacy, Data Boundaries, and Build Output

- **Zero archive text or secrets in Git or build output:** Never allow real archive transcript, guide, or document text, credentials, `.env*`, `private-data/`, `private-workspace/`, or `private-config/` contents in code, tests, docs, PR descriptions, `public/`, `.next/` build output, source maps, browser storage, or logs.
- **Per-request server rendering only:** Archive-bearing routes (`/`, `/sessions`, `/sessions/[id]`, `/search`, `/research`, `/research/[doc]`, `/about`) must render dynamically per request from private storage (or `ARCHIVE_LOCAL_DATA` locally) and must never be statically prerendered (ADR 0002).
- **Synthetic fixtures only in tests:** Unit and Playwright E2E tests must use only the invented fixture under `tests/fixtures/`, never real archive content.
- **Private response headers & private storage:** Archive-bearing responses must preserve `Cache-Control: no-store`, `CDN-Cache-Control: no-store`, `X-Robots-Tag: noindex`, and `Referrer-Policy: no-referrer`, and `scripts/verify-release.mjs` must cover new routes/redirects. Blob storage stays private behind short-lived signed URLs.
- **Analytics allowlist & BotID fail-open:** Never allow query text, transcript text, titles, filenames, signed URLs, referrers, or visitor identities into analytics payloads; use machine IDs only via the analytics policy module and its tests. Keep BotID Basic on search, playback-URL, and analytics endpoints failing open, while keeping catalog/transcript reads and native download links open.
- **Originals untouched & excluded content excluded:** App scripts must never modify source audio or archived transcripts. Personal reflection briefs and companion interpretation documents must remain excluded.

## Domain, Provenance, and Citations (`CONTEXT.md` & ADRs)

- **Use canonical glossary terminology:** Enforce `CONTEXT.md` terms (*Session*, *Transcript*, *Generation*, *Primary transcript*, *Comparison transcript*, *Evaluation transcript*, *Default transcript*, *Minimal CHAT*, *Recording*, *Guide*, *Moment*, *Passage*, *Source speaker label*, *AI speaker label*, *Unknown speaker*, *Source child speech*, *AI-attributed child speech*, *Measured age range*, *Locked test set*, *Model agreement*, *Source age*, *Inferred age*, *Age band*, *Exact/Semantic/Hybrid/Widened search*, *Match label*, *Concordance*).
- **Honest AI provenance:** Every transcript, excerpt, hit, and citation must show its transcript origin. Never label AI transcripts as "reviewed", "verified", or "research-grade" (ADR 0004). Never present semantic *Related in meaning* hits or model agreement as evidence of what was said.
- **Speaker & linguistics boundaries:** Never reuse archive source participant codes (`CHI`, `FAT`, etc.) as AI speaker labels (ADR 0009). Never merge *AI-attributed child speech* into the default *Source child speech* linguistics scope (ADR 0010).
- **Ages & dates:** Store and display source ages and filename-inferred ages separately, always labelling inferred ages, and never infer dates (ADR 0003).
- **Permanent legacy links & pinned citations:** Preserve all legacy link shapes (`?entry=`, `?passage=`, `?document=`, `?marker=&speaker=`, `#access=`) and ensure existing unqualified `#pN` / `#t=` links continue resolving to their original transcript (ADRs 0002, 0006).

## Accessibility & Engineering Guardrails (`AGENTS.md`)

- **Accessibility (WCAG 2.2 AA & VoiceOver):** Require WCAG 2.2 AA compliance, full VoiceOver and screen-reader semantics, full keyboard operability, visible focus indicators, valid landmarks and heading order, live-region announcements for async updates, `prefers-reduced-motion` compliance, contrast compliance across light/dark/system themes, and never rely on color alone or mouse-only controls.
- **Runtime boundaries & I/O:** Flag unvalidated `as T` assertions at JSON, storage, API, or request boundaries and incomplete `FileHandle.read()` loops.
- **State machines, URLs, Markdown, CSS, & Tests:** Flag refs/timers/effects that leak or ignore synchronous DOM truth, overloaded sentinel values, redirects dropping validated query params/fragments, regex-based Markdown transforms, comma-grouped vendor CSS pseudo-elements (`::-webkit-*`, `::-moz-*`), non-recursive route scans in `scripts/check-build-output.mjs`, and tautological or racy Playwright assertions.
