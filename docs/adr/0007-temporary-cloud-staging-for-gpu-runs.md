# Temporary cloud staging for GPU runs

The local ASR tooling promised it "never uploads recordings", but v2's fine-tuning, diarization, and alignment run on Google Colab GPUs. We accept one temporary staging copy in a dedicated Google Drive folder: only the needed audio (the timestamped archived tapes and the untranscribed tapes, verified against `metadata/audio-sha256.txt`) plus the archived CHAT text (verified against `source_sha256` in `metadata/transcript-inventory.json`). Checkpoints and outputs go to a separate Drive folder and are pulled back to `~/dev/sethlang`, which stays canonical; the staging folder is deleted when v2 ships and the deletion recorded. This adds little exposure beyond what is already accepted (the audio and transcripts are public on TalkBank and on this unlisted site, and ADR 0001 already sends transcript text to AI Gateway), avoids re-downloading 29 GB from TalkBank's academic servers for every ephemeral VM, and survives VM preemption.

## Considered Options

- No persistent copy (fetch and wipe per VM): tightest boundary, but slow, fragile on preemptible VMs, and burdensome to TalkBank.
- Permanent Drive mirror for v3 and beyond: most convenient, most likely to be forgotten.

## Consequences

- No secrets ever enter Colab: no Vercel or Blob tokens, no privacy config. Notebooks are committed with outputs cleared, so no archive text reaches Git.
- The "never uploads recordings" wording in `ASR-README.md` must be revised to describe this boundary.
- Separately and permanently, `~/dev/sethlang` (text, tools, metadata, and evaluation history; never audio) is backed up as single-file `git bundle` snapshots in a dedicated Drive backup folder. Bundles are used instead of a Git remote inside a synced folder because sync clients can corrupt a repository's many small files mid-push. The backup is intentional and is not covered by the staging deletion.
