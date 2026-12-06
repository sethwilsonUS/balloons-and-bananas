#!/usr/bin/env python3
"""Build the private app catalog from the reviewed archive, without changing it.

The only outputs are beneath --output (private-data by default). No network,
upload, credentials, or repository mutation is involved. Canonical transcript
and original audio files are hashed and compared with their integrity baselines.
The upload plan includes the original audio files without transcoding them.
"""
from __future__ import annotations

import argparse
from collections import Counter
from collections.abc import Collection
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
import hashlib
import json
import math
import mimetypes
import os
from pathlib import Path
import re
from urllib.parse import quote, unquote, urlsplit


SCRIPT = Path(__file__).resolve()
PROJECT = SCRIPT.parent.parent
TIME_RE = re.compile(r"\[time (\d+:\d+:\d+(?:\.\d+)?) to (\d+:\d+:\d+(?:\.\d+)?)\]")
SPEAKER_RE = re.compile(r"^([^\n]+? \([A-Za-z0-9_]+(?:, [^)]*)?\)):\s*(.*)$", re.S)
LINK_RE = re.compile(r"(?<!!)\[([^\]\n]+)\]\((<[^>]+>|[^)\n]+)\)")
AGE_STEM_RE = re.compile(r"\A([0-9]{2})([0-9]{2})([0-9]{2})[A-Za-z]?\Z")
CHAT_AGE_YMD_RE = re.compile(r"\A(\d+);(\d{1,2})\.(\d{1,2})\Z")
SLUG_RE = re.compile(r"\A[a-z0-9]+(?:-[a-z0-9]+)*\Z")
VALID_TRANSCRIPT_ORIGINS = ('archived_research', 'talkbank_ai_draft', 'local_ai_draft')
VALID_TRANSCRIPT_ROLES = ('source', 'primary', 'comparison', 'evaluation')
VALID_V2_ROLES = ('primary', 'comparison', 'evaluation')
MEASURED_AGE_MIN = '1;03.27'
MEASURED_AGE_MAX = '2;01.03'
MEASURED_AGE_MIN_TUPLE = (1, 3, 27)
MEASURED_AGE_MAX_TUPLE = (2, 1, 3)
OUTSIDE_MEASURED_AGE_DISCLOSURE = 'accuracy not measured at this age'
AI_SPEAKER_SPECS: dict[str, tuple[str, str, str]] = {
    'Child': ('AIC', 'Child (AI label)', 'Child · AI label'),
    'Father': ('AIF', 'Father (AI label)', 'Father · AI label'),
    'Other speaker': ('AIO', 'Other speaker (AI label)', 'Other speaker · AI label'),
    'Unknown speaker': ('AIU', 'Unknown speaker', 'Unknown speaker'),
}
AI_DISPLAY_LABELS = frozenset(spec[2] for spec in AI_SPEAKER_SPECS.values())
AI_CODE_TO_RAW_LABEL = {spec[0]: raw for raw, spec in AI_SPEAKER_SPECS.items()}
FORBIDDEN_SOURCE_SPEAKER_CODES = frozenset({
    'CHI', 'FAT', 'MOT', 'KAR', 'BUD', 'DAN', 'AT', 'DAB', 'GRM', 'SAN',
    'DEN', 'GRD', 'BAR', 'UBB', 'CON', 'TPF', 'TPC', 'LOU', 'CH2', 'TOY',
    'DGO', 'OTH', 'ADL', 'ART', 'JEN', 'OT2', 'INV', 'ADU', 'PAR',
    *(f'PAR{i}' for i in range(10)),
})
FORBIDDEN_REVIEW_TERMS_RE = re.compile(r'(?<!un)\breviewed\b|\bverified\b|\bresearch[-_ ]grade\b', re.I)
V2_MINIMAL_CHAT_BULLET_RE = re.compile(r'\x15(\d+)_(\d+)\x15')
SHA256_HEX_RE = re.compile(r'\A[0-9a-f]{64}\Z')
BLOCKED_PROMOTION_ROUTER_STATUSES = frozenset({'base_only_pending_finetune_and_gate', 'pending_gate', 'ungated'})
TRANSCRIPT_DEFAULTS_BY_ORIGIN: dict[str, tuple[str, str | None, str]] = {
    'archived_research': ('archived-research', None, 'source'),
    'talkbank_ai_draft': ('talkbank-ai', None, 'source'),
    'local_ai_draft': ('v1', 'v1', 'primary'),
}
# Seth's approved resolution for the single filename-stem collision (`011119d`).
# Every other filename-stem collision fails the import hard.
APPROVED_SLUG_OVERRIDES: dict[tuple[str, str], str] = {
    ('transcripts-ai/0wav', '011119d'): '011119d',
    ('transcripts-ai/0extra/82-supp', '011119d'): '011119d-82-supp',
}
LEGACY_LOCAL_AGE_LIMIT = 'Recording date and age are not independently verified from this local AI source; filename ages are not calendar dates.'
INFERRED_LOCAL_AGE_LIMIT = 'Recording date is not established in this local AI source, and calendar dates are never inferred. The displayed age is inferred from the filename stem rather than recorded in source metadata (all 78 archived research transcripts with a source age match their filename stem).'
INFERRED_GENERAL_AGE_LIMIT = 'The displayed age is inferred from the filename stem rather than recorded in source transcript metadata (all 78 archived research transcripts with a source age match their filename stem). Calendar dates are never inferred.'
UNESTABLISHED_LOCAL_AGE_LIMIT = 'Recording date and age are not established in this local AI source; calendar dates are never inferred from filenames.'
CONTENT_TYPES = {'.mp3': 'audio/mpeg', '.wav': 'audio/wav', '.cha': 'text/plain; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.md': 'text/markdown; charset=utf-8', '.vtt': 'text/vtt; charset=utf-8', '.json': 'application/json', '.pdf': 'application/pdf', '.html': 'text/html; charset=utf-8'}
OFFICIAL_LINK_HOSTS = {'doi.org', 'hdl.handle.net', 'talkbank.org', 'childes.talkbank.org', 'media.talkbank.org', 'scholarspace.manoa.hawaii.edu', 'pubmed.ncbi.nlm.nih.gov', 'www.cambridge.org', 'journals.sagepub.com', 'benjamins.com', 'www.degruyterbrill.com', 'www.jstor.org'}

# Reader documents deliberately exclude a private set of local documents. The
# identifiers, document-specific rewrites and forbidden patterns live in a
# git-ignored privacy config (see load_privacy_config) so that the public
# repository never names or quotes private material.
DEFAULT_PRIVACY_CONFIG = PROJECT / 'private-config' / 'reader-privacy.json'
EXCLUDED_PERSONAL_DOCUMENTS: dict[str, str] = {}
FORBIDDEN_DOCUMENT_PATTERNS: list[re.Pattern[str]] = []
DOCUMENT_REPLACEMENTS: dict[str, list[tuple[str, str]]] = {}


def load_privacy_config(path: Path) -> None:
    """Load private exclusion rules. Refuse to build without them (fail safe)."""
    if not path.is_file():
        raise SystemExit(f'Privacy config not found: {path}. The import refuses to run without it, '
                         'so that excluded private documents can never reach the reader payload.')
    config = json.loads(path.read_text(encoding='utf-8'))
    excluded = config.get('excludedDocuments')
    patterns = config.get('forbiddenDocumentPatterns')
    replacements = config.get('documentReplacements', {})
    if not isinstance(excluded, dict) or not excluded or not all(isinstance(k, str) and isinstance(v, str) and k and v for k, v in excluded.items()):
        raise SystemExit('Privacy config: excludedDocuments must be a non-empty object of id -> basename')
    if not isinstance(patterns, list) or not patterns or not all(isinstance(x, str) and x for x in patterns):
        raise SystemExit('Privacy config: forbiddenDocumentPatterns must be a non-empty list of regular expressions')
    if not isinstance(replacements, dict) or not all(isinstance(pairs, list) and all(isinstance(pair, list) and len(pair) == 2 and all(isinstance(x, str) for x in pair) for pair in pairs) for pairs in replacements.values()):
        raise SystemExit('Privacy config: documentReplacements must map document ids to [old, new] pairs')
    EXCLUDED_PERSONAL_DOCUMENTS.clear(); EXCLUDED_PERSONAL_DOCUMENTS.update(excluded)
    FORBIDDEN_DOCUMENT_PATTERNS[:] = [re.compile(x, re.I) for x in patterns]
    DOCUMENT_REPLACEMENTS.clear(); DOCUMENT_REPLACEMENTS.update({k: [(a, b) for a, b in v] for k, v in replacements.items()})


DOCS = [
    ('research', 'Research connected with the Seth recordings', 'The dissertation, original studies and six later research connections, distinguishing direct reuse from discussion.', 'research', 'workspace', 'work/web-app/RESEARCH-LINKS.md'),
    ('methods-and-audit', 'Sources and methods', 'The transcript sources, recording associations, AI provenance and limits of this collection.', 'guide', 'workspace', 'outputs/Seth-recordings-methods-and-audit.md'),
    ('transcript-coverage-explanation', 'Why some recordings lack archive transcripts', 'The available evidence about the difference between surviving audio and archived transcripts.', 'guide', 'workspace', 'outputs/Why-some-recordings-lack-archive-transcripts.md'),
    ('research-sources', 'Research sources', 'The dissertation and associated papers, with their original source links.', 'research', 'library', 'research/SOURCES.md'),
    ('research-source-quality', 'Research source quality', 'The Peters 1987 scan lacks its final two printed pages; other source-quality notes are retained here.', 'research', 'library', 'research/SOURCE-QUALITY.md'),
    ('annotation-provenance', 'Annotation provenance', 'Research speech, unknown-author archive additions and local AI editorial comments are separate layers.', 'guide', 'library', 'metadata/source-annotation-provenance-guide.md'),
    ('transcript-associations', 'Transcript associations and coverage', 'How transcript sources are associated with recordings and where the associations remain uncertain.', 'guide', 'library', 'metadata/transcript-coverage.md'),
]

WEB_READING_CONTEXT = '''# Sources and methods

## What the collection contains

This web collection contains **391 transcript sources and their recording guides**, associated with **477 original audio files: 262 MP3s and 215 WAV files**. The file counts include alternate audio formats and sources without a confirmed match; they are not counts of distinct recording sessions. The collection also offers 1,082 transcript source and companion files, including CHAT files, readable text, local speech-recognition JSON and WebVTT captions.

Associated audio is available for playback and download in its original file format. MP3 is the preferred playback format where the entry has one; distinct source associations remain separate even when filenames resemble one another. One archived source has no confirmed audio association. Each session records its own association evidence, dates, ages and limitations. Calendar dates are shown only where established by source metadata and are never inferred.

## Ages and dates

- **Source ages:** 78 archived research transcripts record the child's age directly in their CHAT metadata (years;months.days, e.g., `1;06.26`).
- **Inferred ages:** In all 78 archived research transcripts that record the child's age, the six-digit filename stem matches that recorded source age exactly (for example, `010626` corresponds to `1;06.26`, and letter suffixes distinguish sessions from the same age). On that basis, the remaining 313 sessions without a source age (13 TalkBank AI drafts and 300 local AI drafts) display an **inferred age** parsed from their six-digit filename stem, always visibly labelled *(inferred from filename)* and stored separately from source ages.
- **Dates are never inferred:** Calendar dates appear only where recorded in source metadata. Filename stems are never converted into calendar dates.

Transcript timestamps are navigation aids, not independently verified alignments. Automatic speech recognition can mishear words or produce inaccurate timing, and some archived passages lack timestamps. Listening to a linked passage can help check the text; the presence of a playback link does not establish that a transcript covers the full file or that alternate formats are identical recordings.

## Distinct source layers

- **Archived research speech:** 78 CHAT sources that are not marked as automatic speech recognition. Their linguistic annotations may be automated.
- **TalkBank AI drafts:** 13 archive-supplied speech-recognition drafts requiring checking.
- **Collection AI drafts (`v1` and `v2`):** Machine speech-recognition drafts created for this collection. Words, speakers and timing remain unreviewed even where generated text has been read.

## Generations, gates, and cloud staging (v1 and v2)

- **Generation v1:** 300 Whisper speech-recognition drafts **generated locally** on a Mac, with no speaker attribution. Existing v1 provenance wording and files stay unchanged.
- **Generation v2:** Evaluated AI transcripts produced on Google Colab GPUs using one temporary, SHA-256-verified Google Drive staging copy containing only the needed recordings and archived CHAT text (no app credentials or privacy configuration ever leave local control, and the staging copy is deleted when v2 ships; `~/dev/sethlang` text and tools, never audio, are separately backed up as Git bundle snapshots in Drive).
- **Minimal CHAT and spoken forms:** v2 learns spoken word forms, `xxx` (unintelligible speech), and `@c` (child invented forms) without dependent analysis tiers (`%mor`, `%gra`, `%xpho`). Base-model transcripts cannot emit `xxx` or `@c`, so the absence of `xxx` never implies intelligible speech.
- **AI speaker labels:** v2 uses `Child · AI label` (`AIC`), `Father · AI label` (`AIF`), `Other speaker · AI label` (`AIO`), and `Unknown speaker` (`AIU`, an abstention when attribution confidence falls below threshold). AI speaker labels never reuse archive source codes (`CHI`, `FAT`, `PAR0`–`PAR8`).
- **Evaluation gates and measured age range:** Quality is evaluated on a day-level split (32 train, 7 tune, and 8 locked test days opened once per final candidate) against beat-baseline, do-no-harm, and >=95% Child/Father precision gates. v2 outputs are always disclosed as unreviewed evaluated AI and never labelled human-checked, verified, or research-grade. Accuracy is measured only against held-out archived research transcripts spanning `1;03.27–2;01.03`; older sessions disclose `"accuracy not measured at this age"` and publish a base-model primary transcript alongside a fine-tuned **comparison transcript** and **model agreement** diagnostic (consistency between transcripts, never accuracy).
- **Evaluation exhibits:** On locked-test-day archived research sessions, v2 **evaluation transcripts** appear as clearly labelled exhibits beside the archived research transcript and are never the session's default.

The 391 recording guides are AI-written summaries of identified transcript sources. Their overviews, topics and selected passages are an additional editorial layer, separate from the transcripts. A guide's source locators identify the underlying CHAT lines or speech-recognition segments. Reading generated text does not establish its accuracy against the audio.

## Preparation and checking

Archived CHAT files and canonical transcript companions are preserved as downloaded or previously prepared in the local archive. The website's readable transcript projection retains source utterances, speaker labels, timestamps, notes and the labelled editorial provenance comments. It does not display the full automated morphology and grammar tiers; the raw CHAT download retains them. Local speech-recognition text is projected from the saved JSON segments without inferred speaker names or nonfinite confidence values.

The import checks all 1,082 canonical transcript-file hashes and all 477 original audio-file hashes against their saved inventories, checks transcript utterance or segment counts, and preserves the 391 recording guides and their source associations. Audio files are provided without transcoding or editing. These checks establish file identity and conversion coverage; they do not establish the accuracy of automatic transcription or timing. Reader-document downloads are separate web copies with links adapted for this collection.

See [annotation provenance](/research/annotation-provenance), [transcript associations and coverage](/research/transcript-associations), and [the available evidence about transcript coverage](/research/transcript-coverage-explanation) for details.

## Corpus acknowledgment

This collection draws on the **Peters/Wilson corpus in CHILDES, part of TalkBank**. [Corpus record and acknowledgments](https://talkbank.org/childes/access/Eng-NA/Peters.html) · [Corpus DOI: 10.21415/T5NS4D](https://doi.org/10.21415/T5NS4D).

Peters, Ann M. (1987). *The role of imitation in the developing syntax of a blind child*. Text, 7(3), 289–311. [Publisher record](https://doi.org/10.1515/text.1.1987.7.3.289).

Wilson, Bob, and Ann M. Peters (1988). *What are you cookin’ on a hot?: Movement constraints in the speech of a three-year-old blind child*. Language, 64(2), 249–273. [Publisher record](https://doi.org/10.2307/415434).

The [research reading list](/research/research) links to Wilson's dissertation and later academic work. Publications remain at their university or publisher sources.
'''


def load(path: Path):
    # Python deliberately accepts the five raw checkpoints' nonfinite confidence
    # metrics. We project only text and finite timing; never serialize those metrics.
    return json.loads(path.read_text(encoding='utf-8'))


def finite(value):
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else None


def clock_seconds(value: str) -> float:
    hours, minutes, seconds = value.split(':')
    return int(hours) * 3600 + int(minutes) * 60 + float(seconds)


def entry_id(unit_id: str) -> str:
    value = re.sub(r'[^a-z0-9]+', '-', unit_id.lower()).strip('-')
    if not value:
        raise ValueError('Empty entry ID')
    return value


def session_slug(source_name: str) -> str:
    """Derive a lower-case URL slug from a session's canonical filename stem.

    Applies the single approved collision resolution for ``011119d``
    (``transcripts-ai/0wav/`` -> ``011119d``,
    ``transcripts-ai/0extra/82-supp/`` -> ``011119d-82-supp``).
    """
    normalized = source_name.replace('\\', '/')
    while normalized.startswith('./'):
        normalized = normalized[2:]
    normalized = normalized.lstrip('/')
    if not normalized:
        raise SystemExit(f'Cannot derive session slug from empty sourceName: {source_name!r}')
    path = Path(normalized)
    stem = path.stem.lower()
    parent = path.parent.as_posix()
    slug = APPROVED_SLUG_OVERRIDES.get((parent, stem), stem)
    if not SLUG_RE.match(slug):
        raise SystemExit(f'Invalid session slug {slug!r} derived from {source_name!r}')
    return slug


def group_source_units_by_session(units: list[dict]) -> list[tuple[str, list[dict]]]:
    """Group source units by ``session_id`` (preserving order); ungrouped units stay singletons."""
    groups: dict[str, list[dict]] = {}
    order: list[str] = []
    for unit in units:
        session_id = unit.get('session_id') or None
        key = f'session:{session_id}' if session_id is not None else f'unit:{unit["unit_id"]}'
        if key not in groups:
            groups[key] = []
            order.append(key)
        groups[key].append(unit)
    return [(key, groups[key]) for key in order]


def resolve_session_slugs(units: list[dict]) -> dict[str, str]:
    """Map each unit_id to its unique session slug; fail hard on cross-session collisions.

    Multiple transcripts belonging to one session (sharing ``session_id``)
    derive their shared slug from the session's original transcript regardless
    of input order and do not collide with one another, while two distinct
    sessions resolving to the same slug still fail hard.
    """
    slugs_by_unit: dict[str, str] = {}
    seen_slugs: dict[str, str] = {}
    for _group_key, group_units in group_source_units_by_session(units):
        original_units = [u for u in group_units if u.get('is_original')]
        if len(original_units) > 1:
            session_label = group_units[0].get('session_id') or group_units[0]['unit_id']
            raise SystemExit(f'Session {session_label} marks multiple transcripts as original')
        original_unit = original_units[0] if original_units else group_units[0]
        source_name = original_unit['canonical_source']
        slug = session_slug(source_name)
        session_label = original_unit.get('session_id') or original_unit['unit_id']
        if slug in seen_slugs:
            raise SystemExit(
                f'Session slug collision for {slug!r}: '
                f'{seen_slugs[slug]} conflicts with {source_name} ({session_label})'
            )
        seen_slugs[slug] = f'{source_name} ({session_label})'
        for unit in group_units:
            slugs_by_unit[unit['unit_id']] = slug
    return slugs_by_unit


def _generation_sort_key(generation: str | None) -> tuple[int, str]:
    if not generation:
        return (0, '')
    match = re.fullmatch(r'v?(\d+)', generation.strip().lower())
    return (int(match.group(1)), generation) if match else (0, generation)


def assemble_session_entries(unit_records: list[tuple[dict, dict, dict]]) -> list[dict]:
    """Combine grouped ``(unit, session_base, transcript_record)`` items into session entries."""
    grouped: dict[str, list[tuple[dict, dict, dict]]] = {}
    order: list[str] = []
    for unit, session_base, transcript_record in unit_records:
        session_id = unit.get('session_id') or None
        key = f'session:{session_id}' if session_id is not None else f'unit:{unit["unit_id"]}'
        if key not in grouped:
            grouped[key] = []
            order.append(key)
        grouped[key].append((unit, session_base, transcript_record))

    entries: list[dict] = []
    for key in order:
        items = grouped[key]
        if len(items) == 1:
            _unit, session_base, transcript_record = items[0]
            entry = {
                **session_base,
                'transcripts': [transcript_record],
                'defaultTranscriptId': transcript_record['id'],
                'originalTranscriptId': transcript_record['id'],
            }
            validate_session_transcripts(entry)
            entries.append(entry)
            continue

        transcripts = [record for _u, _b, record in items]
        original_item = next((item for item in items if item[0].get('is_original')), items[0])
        archived_item = next((item for item in items if item[2]['transcriptOrigin'] == 'archived_research'), None)
        if archived_item is not None:
            default_item = archived_item
        else:
            eligible = [
                item
                for item in items
                if item[2]['role'] not in ('comparison', 'evaluation')
                and (item[2].get('generation') != 'v2' or item[0].get('v2_promote_eligible') is True)
            ]
            primaries = [item for item in eligible if item[2]['role'] == 'primary']
            pool = primaries or eligible
            if not pool:
                raise SystemExit(f'Session {key} has no eligible default transcript')
            default_item = max(pool, key=lambda item: _generation_sort_key(item[2].get('generation')))

        base = dict(default_item[1])
        if items[0][0].get('session_id'):
            sid = entry_id(items[0][0]['session_id'])
            base['id'] = sid
            base['legacyId'] = sid
        base['slug'] = original_item[1]['slug']
        entry = {
            **base,
            'transcripts': transcripts,
            'defaultTranscriptId': default_item[2]['id'],
            'originalTranscriptId': original_item[2]['id'],
        }
        validate_session_transcripts(entry)
        entries.append(entry)
    return entries


def default_transcript_metadata(origin: str) -> tuple[str, str | None, str]:
    if origin not in TRANSCRIPT_DEFAULTS_BY_ORIGIN:
        raise ValueError(f'Unsupported transcript origin: {origin!r}')
    return TRANSCRIPT_DEFAULTS_BY_ORIGIN[origin]


def build_session_transcript(
    origin: str,
    *,
    source_name: str,
    sources: list[dict],
    passages: list[dict],
    source_sha256: str,
    transcript_id: str | None = None,
    generation: str | None = None,
    role: str | None = None,
    v2_metadata: dict | None = None,
) -> dict:
    default_id, default_generation, default_role = default_transcript_metadata(origin)
    resolved_id = default_id if transcript_id is None else transcript_id
    resolved_generation = default_generation if generation is None else generation
    resolved_role = default_role if role is None else role
    if not isinstance(resolved_id, str) or not SLUG_RE.match(resolved_id):
        raise SystemExit(f'Invalid transcript ID {resolved_id!r}')
    if resolved_role not in VALID_TRANSCRIPT_ROLES:
        raise ValueError(f'Unsupported transcript role: {resolved_role!r}')
    if origin == 'local_ai_draft':
        if not isinstance(resolved_generation, str) or not resolved_generation.strip():
            raise ValueError(f'local_ai_draft transcript requires a non-empty generation: {resolved_generation!r}')
        resolved_generation = resolved_generation.strip()
    elif resolved_generation is not None:
        raise ValueError(f'{origin} transcript must not set generation: {resolved_generation!r}')
    if v2_metadata is not None and (origin != 'local_ai_draft' or resolved_generation != 'v2'):
        raise ValueError('v2_metadata is only permitted on local_ai_draft generation v2 transcripts')
    record = {
        'id': resolved_id,
        'transcriptOrigin': origin,
        'generation': resolved_generation,
        'role': resolved_role,
        'sourceName': source_name,
        'sources': sources,
        'passages': passages,
        'sourceSha256': source_sha256,
    }
    if v2_metadata is not None:
        record['v2'] = v2_metadata
    return record


def entry_default_transcript(entry: dict) -> dict:
    transcripts = entry.get('transcripts')
    if not isinstance(transcripts, list) or not transcripts:
        raise ValueError(f'Session {entry.get("id", "<unknown>")} holds no transcripts')
    default_id = entry.get('defaultTranscriptId')
    for transcript in transcripts:
        if transcript.get('id') == default_id:
            return transcript
    raise ValueError(f'Session {entry.get("id", "<unknown>")} defaultTranscriptId {default_id!r} not found')


def validate_session_transcripts(entry: dict) -> None:
    transcripts = entry.get('transcripts')
    if not isinstance(transcripts, list) or not transcripts:
        raise SystemExit(f'Session {entry.get("id", "<unknown>")} must hold at least one transcript')
    by_id: dict[str, dict] = {}
    for transcript in transcripts:
        tid = transcript.get('id')
        if not isinstance(tid, str) or not SLUG_RE.match(tid):
            raise SystemExit(f'Session {entry.get("id", "<unknown>")} has invalid transcript id {tid!r}')
        if tid in by_id:
            raise SystemExit(f'Session {entry.get("id", "<unknown>")} has duplicate transcript id {tid!r}')
        origin = transcript.get('transcriptOrigin')
        if origin not in VALID_TRANSCRIPT_ORIGINS:
            raise SystemExit(f'Session {entry.get("id", "<unknown>")} has invalid transcriptOrigin {origin!r}')
        role = transcript.get('role')
        if role not in VALID_TRANSCRIPT_ROLES:
            raise SystemExit(f'Session {entry.get("id", "<unknown>")} has invalid transcript role {role!r}')
        if transcript.get('isDefault') is True and role in ('comparison', 'evaluation'):
            raise SystemExit(f'Session {entry.get("id", "<unknown>")} transcript {tid!r} with role {role!r} cannot be marked isDefault')
        gen = transcript.get('generation')
        if origin == 'local_ai_draft':
            if not isinstance(gen, str) or not gen.strip():
                raise SystemExit(f'Session {entry.get("id", "<unknown>")} local_ai_draft transcript {tid!r} requires a non-empty generation')
            for passage in transcript.get('passages') or []:
                speaker = passage.get('speaker')
                if gen.strip() == 'v1':
                    if speaker is not None or 'speakerKind' in passage:
                        raise SystemExit(f'Session {entry.get("id", "<unknown>")} v1 transcript {tid!r} must not include speaker labels')
                elif speaker is not None and speaker not in AI_DISPLAY_LABELS:
                    raise SystemExit(
                        f'Session {entry.get("id", "<unknown>")} v2 transcript {tid!r} uses invalid/source speaker label {speaker!r}'
                    )
        elif gen is not None:
            raise SystemExit(f'Session {entry.get("id", "<unknown>")} {origin} transcript {tid!r} must have generation=None')
        if not isinstance(transcript.get('sourceName'), str) or not transcript.get('sourceName'):
            raise SystemExit(f'Session {entry.get("id", "<unknown>")} transcript {tid!r} lacks sourceName')
        if not isinstance(transcript.get('sourceSha256'), str):
            raise SystemExit(f'Session {entry.get("id", "<unknown>")} transcript {tid!r} lacks sourceSha256')
        by_id[tid] = transcript
    default_id = entry.get('defaultTranscriptId')
    original_id = entry.get('originalTranscriptId')
    if default_id not in by_id:
        raise SystemExit(f'Session {entry.get("id", "<unknown>")} has unknown defaultTranscriptId {default_id!r}')
    if original_id not in by_id:
        raise SystemExit(f'Session {entry.get("id", "<unknown>")} has unknown originalTranscriptId {original_id!r}')
    default_transcript = by_id[default_id]
    if default_transcript['role'] in ('comparison', 'evaluation'):
        raise SystemExit(
            f'Session {entry.get("id", "<unknown>")} defaultTranscriptId {default_id!r} cannot have role {default_transcript["role"]!r}'
        )
    if any(t['transcriptOrigin'] == 'archived_research' for t in transcripts) and default_transcript['transcriptOrigin'] != 'archived_research':
        raise SystemExit(
            f'Session {entry.get("id", "<unknown>")} must choose an archived_research transcript as defaultTranscriptId'
        )
    if any(t['role'] == 'evaluation' for t in transcripts) and not any(t['transcriptOrigin'] == 'archived_research' for t in transcripts):
        raise SystemExit(
            f'Session {entry.get("id", "<unknown>")} cannot carry an evaluation transcript without an archived_research transcript'
        )


def safe_basename(value: str) -> str:
    return re.sub(r'[^A-Za-z0-9._-]+', '-', value).strip('.-') or 'source'


def opaque_id(logical: str) -> str:
    return hashlib.sha256(('sethlang-asset-v1\0' + logical).encode()).hexdigest()[:32]


def hash_file(path: Path) -> tuple[str, int]:
    before = path.stat()
    digest = hashlib.sha256()
    with path.open('rb') as stream:
        while block := stream.read(4 * 1024 * 1024):
            digest.update(block)
    after = path.stat()
    if (before.st_size, before.st_mtime_ns) != (after.st_size, after.st_mtime_ns):
        raise ValueError(f'File changed during hashing: {path.name}')
    return digest.hexdigest(), after.st_size


def atomic_json(path: Path, data) -> None:
    # allow_nan=False is also the final check that raw ASR numeric artifacts were
    # excluded from the app-friendly projection.
    encoded = json.dumps(data, ensure_ascii=False, allow_nan=False, separators=(',', ':')) + '\n'
    temporary = path.with_suffix(path.suffix + '.tmp')
    temporary.write_text(encoded, encoding='utf-8')
    os.chmod(temporary, 0o600)
    temporary.replace(path)


def infer_age_from_stem(stem: str) -> str | None:
    """Parse a 6-digit filename stem (YYMMDD + optional ASCII letter) into CHAT age form.

    Returns canonical CHAT notation such as ``2;03.19`` when months <= 11 and
    days <= 31 (allowing explicit ``00`` days, which appear in archived CHAT ages).
    Dates are never inferred.
    """
    match = AGE_STEM_RE.match(stem)
    if not match:
        return None
    years = int(match.group(1))
    months = int(match.group(2))
    days = int(match.group(3))
    if months > 11 or days > 31:
        return None
    return f'{years};{months:02d}.{days:02d}'


def normalize_chat_age(age: str) -> str:
    cleaned = age.strip()
    match = CHAT_AGE_YMD_RE.match(cleaned)
    if not match:
        return cleaned
    return f'{int(match.group(1))};{int(match.group(2)):02d}.{int(match.group(3)):02d}'


def resolve_session_ages(source_name: str, source_ages: list[str], unit_id: str = '') -> tuple[list[str], str | None, bool]:
    """Keep source ages and filename-inferred ages strictly separate.

    Fails hard with SystemExit if any session with a source age has a filename
    stem whose derived age differs from its recorded source age.
    """
    cleaned_source_ages = [age.strip() for age in source_ages if isinstance(age, str) and age.strip()]
    derived = infer_age_from_stem(Path(source_name).stem)
    if cleaned_source_ages:
        if derived is not None:
            for age in cleaned_source_ages:
                if normalize_chat_age(age) != derived:
                    raise SystemExit(
                        f'Source age mismatch for {unit_id or source_name}: '
                        f'source age {age!r} differs from filename-derived age {derived!r}'
                    )
        return cleaned_source_ages, None, derived is not None
    return [], derived, False


def build_age_limits(origin: str, source_dates: list[str], inferred_age: str | None) -> list[str]:
    if inferred_age is not None:
        if origin == 'local_ai_draft' and not source_dates:
            return [INFERRED_LOCAL_AGE_LIMIT]
        return [INFERRED_GENERAL_AGE_LIMIT]
    if origin == 'local_ai_draft' and not source_dates:
        return [UNESTABLISHED_LOCAL_AGE_LIMIT]
    return []


def preserved_entry_content(entry: dict, *, ignore_guide: bool = False) -> dict:
    """Ignore only hosting availability, importer-derived age/slug metadata, and v2 additions when checking source preservation."""
    derived_notes = {
        'Audio is not hosted in this version. Recording names and transcript timestamps are retained as references to the original collection.',
        'Original audio is available for playback. Transcript timestamps are navigation aids; audio associations, speech recognition and alignment have not been independently verified by listening.',
        'No audio file has a confirmed association with this source.',
        LEGACY_LOCAL_AGE_LIMIT,
        INFERRED_LOCAL_AGE_LIMIT,
        INFERRED_GENERAL_AGE_LIMIT,
        UNESTABLISHED_LOCAL_AGE_LIMIT,
    }
    ignored_keys = {'inferredAge', 'slug', 'legacyId', 'transcripts', 'defaultTranscriptId', 'originalTranscriptId'}
    if ignore_guide:
        ignored_keys |= {'title', 'overview', 'topics', 'moments', 'limits'}
    normalized = {key: value for key, value in entry.items() if key not in ignored_keys}
    if 'transcripts' in entry:
        transcripts = [t for t in entry['transcripts'] if t.get('generation') != 'v2']
        if len(transcripts) == 1:
            transcript = transcripts[0]
            normalized['sourceName'] = transcript['sourceName']
            normalized['origin'] = transcript['transcriptOrigin']
            normalized['sources'] = transcript['sources']
            normalized['transcript'] = transcript['passages']
            normalized['sourceSha256'] = transcript['sourceSha256']
        elif transcripts:
            normalized['transcripts'] = transcripts
    result = {
        **normalized,
        'audio': [{key: value for key, value in audio.items() if key != 'available'} for audio in entry['audio']],
    }
    if not ignore_guide:
        result['limits'] = [limit for limit in entry['limits'] if limit not in derived_notes]
    return result


def archive_segments(path: Path) -> list[dict]:
    """Use the existing mechanical reading copy; retain its provenance and notes.

    Each source utterance is one segment. Indented annotation lines remain with
    their utterance; standalone source metadata and editorial comments remain
    explicit text blocks. We never infer speaker names or rewrite source speech.
    """
    text = path.read_text(encoding='utf-8')
    output = []
    for paragraph in re.split(r'\n\s*\n', text):
        paragraph = paragraph.strip()
        if not paragraph or paragraph == 'TRANSCRIPT':
            continue
        match = SPEAKER_RE.match(paragraph)
        item = {'text': paragraph}
        if match:
            item['speaker'] = match.group(1)
            item['text'] = match.group(2)
            time = TIME_RE.search(item['text'])
            if time:
                item['start'] = clock_seconds(time.group(1))
                item['end'] = clock_seconds(time.group(2))
                item['text'] = TIME_RE.sub('', item['text']).strip()
        output.append(item)
    return output


def local_segments(path: Path) -> list[dict]:
    data = load(path)
    result = []
    for segment in data['result']['segments']:
        text = segment.get('text', '').strip()
        if text:
            result.append({'text': text, 'start': finite(segment.get('start')), 'end': finite(segment.get('end'))})
    return result


def parse_chat_age_tuple(raw_age: str) -> tuple[int, int, int] | None:
    match = CHAT_AGE_YMD_RE.match(raw_age.strip())
    if not match:
        return None
    years, months, days = int(match.group(1)), int(match.group(2)), int(match.group(3))
    if months > 11 or days > 31:
        return None
    return (years, months, days)


def is_inside_measured_age_range(inferred_age: str | None) -> bool:
    if inferred_age is None:
        return False
    parsed = parse_chat_age_tuple(inferred_age)
    if parsed is None:
        return False
    return MEASURED_AGE_MIN_TUPLE <= parsed <= MEASURED_AGE_MAX_TUPLE


def assert_no_forbidden_review_terms(value: str, *, context: str) -> None:
    if FORBIDDEN_REVIEW_TERMS_RE.search(value):
        raise SystemExit(f'{context}: forbidden review/verification term violates ADR 0004: {value!r}')


def parse_v2_minimal_chat(chat_text: str, *, expected_stem: str, source_label: str) -> list[dict]:
    """Validate minimal CHAT (.cha) per ADR 0008/0009 and extract utterance speakers + timings."""
    lines = chat_text.splitlines()
    if not lines or lines[0].strip() != '@UTF8' or '@Begin' not in [line.strip() for line in lines[:5]]:
        raise SystemExit(f'{source_label}: minimal CHAT must start with @UTF8 and @Begin')
    if lines[-1].strip() != '@End':
        raise SystemExit(f'{source_label}: minimal CHAT must end with @End')

    has_languages = False
    has_participants = False
    media_value: str | None = None
    utterances: list[dict] = []

    for raw_line in lines:
        line = raw_line.rstrip('\r\n')
        stripped = line.strip()
        if not stripped:
            continue
        if line.startswith('%'):
            raise SystemExit(f'{source_label}: minimal CHAT must not contain dependent tier {line!r} (ADR 0008)')
        if line.startswith('@Languages:'):
            has_languages = True
        elif line.startswith('@Participants:'):
            has_participants = True
            body = line.partition(':')[2].strip()
            for entry in body.split(','):
                tokens = entry.strip().split()
                if not tokens:
                    continue
                code = tokens[0].strip()
                if code.upper() in FORBIDDEN_SOURCE_SPEAKER_CODES or code not in AI_CODE_TO_RAW_LABEL:
                    raise SystemExit(
                        f'{source_label}: forbidden/invalid @Participants code {code!r} in minimal CHAT (ADR 0009)'
                    )
        elif line.startswith('@ID:'):
            parts = line.partition(':')[2].strip().split('|')
            if len(parts) < 3:
                raise SystemExit(f'{source_label}: malformed @ID header {line!r}')
            code = parts[2].strip()
            if code.upper() in FORBIDDEN_SOURCE_SPEAKER_CODES or code not in AI_CODE_TO_RAW_LABEL:
                raise SystemExit(
                    f'{source_label}: forbidden/invalid @ID speaker code {code!r} in minimal CHAT (ADR 0009)'
                )
        elif line.startswith('@Media:'):
            media_value = line.partition(':')[2].strip()
        elif line.startswith('*'):
            if ':' not in line:
                raise SystemExit(f'{source_label}: malformed utterance tier {line!r}')
            code = line[1:].partition(':')[0].strip()
            if code.upper() in FORBIDDEN_SOURCE_SPEAKER_CODES or code not in AI_CODE_TO_RAW_LABEL:
                raise SystemExit(
                    f'{source_label}: source or unknown participant code {code!r} cannot be used as AI speaker label (ADR 0009)'
                )
            bullet = V2_MINIMAL_CHAT_BULLET_RE.search(line)
            if not bullet:
                raise SystemExit(f'{source_label}: minimal CHAT utterance lacks millisecond bullet: {line!r}')
            start_ms, end_ms = int(bullet.group(1)), int(bullet.group(2))
            if end_ms <= start_ms:
                raise SystemExit(f'{source_label}: minimal CHAT utterance has non-positive duration ({start_ms}..{end_ms})')
            raw_content = line.partition(':')[2][:bullet.start() - len(line.partition(':')[0]) - 1].strip()
            if not raw_content or raw_content[-1] not in ('.', '?', '!'):
                raise SystemExit(f'{source_label}: minimal CHAT utterance lacks sentence terminator: {line!r}')
            terminator = raw_content[-1]
            spoken_body = ' '.join(raw_content[:-1].split())
            if not spoken_body:
                raise SystemExit(f'{source_label}: minimal CHAT utterance has empty body: {line!r}')
            utterances.append({
                'code': code,
                'start_ms': start_ms,
                'end_ms': end_ms,
                'text': spoken_body,
                'terminator': terminator,
            })

    if not has_languages or not has_participants or media_value is None:
        raise SystemExit(f'{source_label}: minimal CHAT missing required @Languages, @Participants, or @Media header')
    media_stem = media_value.split(',', 1)[0].strip()
    if media_stem != expected_stem:
        raise SystemExit(f'{source_label}: @Media stem {media_stem!r} != expected stem {expected_stem!r}')
    return utterances


def _validate_bounded_interval(raw: object, *, max_upper: float | None, label: str) -> dict:
    if not isinstance(raw, dict):
        raise SystemExit(f'{label}: metric interval must be an object')
    est = finite(raw.get('estimate'))
    ci = raw.get('ci_95')
    if est is None or est < 0 or (max_upper is not None and est > max_upper):
        raise SystemExit(f'{label}: metric estimate invalid for bounds [0, {max_upper}], got {raw.get("estimate")!r}')
    if not isinstance(ci, list) or len(ci) != 2:
        raise SystemExit(f'{label}: metric ci_95 must be a 2-element list')
    low, high = finite(ci[0]), finite(ci[1])
    if low is None or high is None or low < 0 or (max_upper is not None and high > max_upper) or not (low <= est <= high):
        raise SystemExit(f'{label}: invalid ci_95 bounds {ci!r} around estimate {est}')
    return {'estimate': est, 'ci95': [low, high]}


def _validate_unit_interval(raw: object, *, label: str) -> dict:
    return _validate_bounded_interval(raw, max_upper=1.0, label=label)


def _validate_non_negative_rate(raw: object, *, label: str) -> dict:
    return _validate_bounded_interval(raw, max_upper=None, label=label)


def _normalize_v2_accuracy(raw: object, *, inside_measured_range: bool, label: str) -> dict | None:
    if raw is None:
        return None
    if not inside_measured_range:
        raise SystemExit(f'{label}: accuracy metrics are forbidden outside measured age range (ADR 0004)')
    if not isinstance(raw, dict):
        raise SystemExit(f'{label}: accuracy must be an object or null')
    source_split = raw.get('source_split')
    if not isinstance(source_split, str) or source_split.strip() != 'locked_test':
        raise SystemExit(f'{label}: accuracy.source_split must be "locked_test", got {source_split!r}')
    gate_report_path = raw.get('gate_report_path')
    if gate_report_path is not None and (not isinstance(gate_report_path, str) or not gate_report_path.strip()):
        raise SystemExit(f'{label}: accuracy.gate_report_path must be a non-empty string or null')
    sp = raw.get('speaker_precision')
    if not isinstance(sp, dict):
        raise SystemExit(f'{label}: accuracy.speaker_precision must be an object')
    timing_raw = raw.get('utterance_timing_f1')
    if not isinstance(timing_raw, dict):
        raise SystemExit(f'{label}: accuracy.utterance_timing_f1 must be an object')
    timing = _validate_unit_interval(timing_raw, label=f'{label}.utterance_timing_f1')
    tol = finite(timing_raw.get('tolerance_ms'))
    if tol is None or tol <= 0:
        raise SystemExit(f'{label}: utterance_timing_f1.tolerance_ms must be > 0')
    return {
        'sourceSplit': 'locked_test',
        'gateReportPath': gate_report_path.strip() if isinstance(gate_report_path, str) else None,
        'wer': _validate_non_negative_rate(raw.get('wer'), label=f'{label}.wer'),
        'cer': _validate_non_negative_rate(raw.get('cer'), label=f'{label}.cer'),
        'speakerPrecision': {
            'Child': _validate_unit_interval(sp.get('Child'), label=f'{label}.speaker_precision.Child'),
            'Father': _validate_unit_interval(sp.get('Father'), label=f'{label}.speaker_precision.Father'),
        },
        'utteranceTimingF1': {
            **timing,
            'toleranceMs': int(tol) if tol.is_integer() else tol,
        },
    }


def _normalize_v2_model_agreement(raw: object, *, label: str) -> dict | None:
    if raw is None:
        return None
    if not isinstance(raw, dict):
        raise SystemExit(f'{label}: model_agreement must be an object or null')
    status = raw.get('status')
    comp_avail = raw.get('comparison_available')
    note = raw.get('note')
    if not isinstance(status, str) or not status.strip() or not isinstance(comp_avail, bool):
        raise SystemExit(f'{label}: model_agreement requires string status and boolean comparison_available')
    if not isinstance(note, str) or not note.strip():
        raise SystemExit(f'{label}: model_agreement.note must be a non-empty string')
    assert_no_forbidden_review_terms(note, context=f'{label}.model_agreement.note')
    word_ag = raw.get('word_agreement')
    char_ag = raw.get('character_agreement')
    utt_ratio = raw.get('utterance_count_ratio')
    word_val = None if word_ag is None else finite(word_ag)
    char_val = None if char_ag is None else finite(char_ag)
    ratio_val = None if utt_ratio is None else finite(utt_ratio)
    if (word_ag is not None and (word_val is None or word_val < 0 or word_val > 1)) or (
        char_ag is not None and (char_val is None or char_val < 0 or char_val > 1)
    ) or (utt_ratio is not None and (ratio_val is None or ratio_val < 0)):
        raise SystemExit(f'{label}: invalid numeric bounds in model_agreement')
    if comp_avail and word_val is None and char_val is None and ratio_val is None:
        raise SystemExit(f'{label}: model_agreement marked comparison_available=True without metrics')
    comp_kind = raw.get('comparison_kind') or raw.get('comparison_role')
    if comp_kind is not None and (not isinstance(comp_kind, str) or not comp_kind.strip()):
        raise SystemExit(f'{label}: invalid comparison_kind/comparison_role in model_agreement')
    comp_rel = raw.get('comparison_transcript_rel_path')
    comp_id = None
    if isinstance(comp_rel, str) and comp_rel.strip():
        comp_role = comp_rel.strip().split('/', 1)[0]
        if comp_role in VALID_V2_ROLES:
            comp_id = f'v2-{comp_role}'
    return {
        'status': status.strip(),
        'comparisonAvailable': comp_avail,
        'comparisonKind': comp_kind.strip() if isinstance(comp_kind, str) else None,
        'comparisonTranscriptId': comp_id,
        'wordAgreement': word_val,
        'characterAgreement': char_val,
        'utteranceCountRatio': ratio_val,
        'note': note.strip(),
    }


def sanitize_v2_sidecar(
    sidecar: dict,
    *,
    role: str,
    rel_stem: str,
    checked_accuracy: dict | None = None,
    checked_model_agreement: dict | None = None,
    checked_comparison_rel_path: str | None = None,
    inside_range: bool = False,
    inferred_age: str | None = None,
) -> dict:
    """Create a reader-safe JSON sidecar copy free of local /Users paths, word timings, and unverified metrics."""
    sanitized = json.loads(json.dumps(sidecar, ensure_ascii=False))
    models = sanitized.get('models')
    if isinstance(models, dict):
        clf = models.get('speaker_classifier')
        if isinstance(clf, dict) and isinstance(clf.get('path'), str):
            clf['path'] = Path(clf['path']).name if ('/' in clf['path'] or '\\' in clf['path']) else clf['path']
    prov = sanitized.get('provenance')
    if isinstance(prov, dict):
        cv = prov.get('chatter_validation')
        if isinstance(cv, dict):
            if isinstance(cv.get('published_chat_path'), str):
                cv['published_chat_path'] = f'{role}/{rel_stem}.cha'
            if isinstance(cv.get('command'), list):
                cv['command'] = [
                    Path(arg).name if isinstance(arg, str) and ('/Users/' in arg or arg.startswith('/')) else arg
                    for arg in cv['command']
                ]
            elif isinstance(cv.get('command'), str) and '/Users/' in cv['command']:
                cv['command'] = 'chatter (local path redacted)'
    if isinstance(sanitized.get('utterances'), list):
        for utt in sanitized['utterances']:
            if isinstance(utt, dict):
                utt.pop('word_timings', None)

    def _to_raw_interval(interval: dict) -> dict:
        return {'estimate': interval['estimate'], 'ci_95': list(interval['ci95'])}

    accuracy_out = None
    if checked_accuracy is not None:
        accuracy_out = {
            'source_split': checked_accuracy['sourceSplit'],
            'gate_report_path': checked_accuracy['gateReportPath'],
            'wer': _to_raw_interval(checked_accuracy['wer']),
            'cer': _to_raw_interval(checked_accuracy['cer']),
            'speaker_precision': {
                'Child': _to_raw_interval(checked_accuracy['speakerPrecision']['Child']),
                'Father': _to_raw_interval(checked_accuracy['speakerPrecision']['Father']),
            },
            'utterance_timing_f1': {
                **_to_raw_interval(checked_accuracy['utteranceTimingF1']),
                'tolerance_ms': checked_accuracy['utteranceTimingF1']['toleranceMs'],
            },
        }
    agreement_out = None
    if checked_model_agreement is not None:
        comp_rel_clean = (
            checked_comparison_rel_path.strip()
            if isinstance(checked_comparison_rel_path, str) and checked_comparison_rel_path.strip()
            else None
        )
        agreement_out = {
            'status': checked_model_agreement['status'],
            'comparison_available': checked_model_agreement['comparisonAvailable'],
            'comparison_kind': checked_model_agreement['comparisonKind'],
            'comparison_transcript_rel_path': comp_rel_clean,
            'word_agreement': checked_model_agreement['wordAgreement'],
            'character_agreement': checked_model_agreement['characterAgreement'],
            'utterance_count_ratio': checked_model_agreement['utteranceCountRatio'],
            'note': checked_model_agreement['note'],
        }
        sanitized['model_agreement'] = agreement_out

    sanitized['per_session_metrics'] = {
        'measured_age_range': {
            'status': 'measured' if inside_range else 'not_measured',
            'inside': inside_range,
            'min_age': MEASURED_AGE_MIN,
            'max_age': MEASURED_AGE_MAX,
            'inferred_age': inferred_age,
            'disclosure': (
                f'Inside measured age range ({MEASURED_AGE_MIN}–{MEASURED_AGE_MAX}).'
                if inside_range
                else OUTSIDE_MEASURED_AGE_DISCLOSURE
            ),
        },
        'accuracy': accuracy_out,
        'model_agreement': agreement_out,
    }
    serialized = json.dumps(sanitized, ensure_ascii=False, allow_nan=False)
    if '/Users/' in serialized or 'file://' in serialized:
        raise SystemExit(f'{role}/{rel_stem}.json: sanitized sidecar still contains machine paths')
    return sanitized


def load_v2_guides_by_sha256(path: Path | None) -> dict[str, dict]:
    """Load ADR 0015 regenerated v2 guides indexed by source transcript SHA-256."""
    if path is None:
        return {}
    by_sha: dict[str, dict] = {}
    items: list[dict] = []
    if path.is_dir():
        for file in sorted(path.rglob('*.json')):
            if file.is_file():
                data = load(file)
                if not isinstance(data, dict):
                    raise SystemExit(f'Invalid v2 guide object in {file}')
                items.append(data)
    else:
        data = load(path)
        if isinstance(data, dict) and isinstance(data.get('guides'), list):
            items.extend(data['guides'])
        elif isinstance(data, dict):
            for key, val in data.items():
                if isinstance(val, dict):
                    items.append({'source_sha256': val.get('source_sha256') or key, **val})
        elif isinstance(data, list):
            items.extend(data)
        else:
            raise SystemExit(f'Unsupported v2 guides manifest shape in {path}')
    for guide in items:
        sha = str(guide.get('source_sha256') or guide.get('transcript_sha256') or '').strip().lower()
        if not SHA256_HEX_RE.match(sha):
            raise SystemExit(f'ADR 0015 guide missing valid 64-hex source_sha256: {guide!r}')
        if not isinstance(guide.get('overview'), str) or not isinstance(guide.get('topics'), list) or not isinstance(guide.get('moments'), list):
            raise SystemExit(f'ADR 0015 guide for {sha} missing overview/topics/moments')
        by_sha[sha] = guide
    return by_sha


def is_v2_gate_approved(gate_manifest: dict | None, *, recording_rel_path: str, stem: str) -> bool:
    """Return True only when an explicit ADR 0012 gate manifest approves publication."""
    if not isinstance(gate_manifest, dict):
        return False
    passed = gate_manifest.get('gate_passed') is True or gate_manifest.get('passed') is True or gate_manifest.get('status') == 'passed'
    if not passed:
        return False
    approved_recs = gate_manifest.get('approved_recordings')
    if isinstance(approved_recs, list) and recording_rel_path not in approved_recs:
        return False
    approved_stems = gate_manifest.get('approved_stems')
    if isinstance(approved_stems, list) and stem not in approved_stems:
        return False
    return True


def ingest_v2_triple(
    *,
    role: str,
    rel_stem: str,
    v2_rel_prefix: str,
    chat_path: Path,
    readable_path: Path,
    sidecar_path: Path,
    external_metrics: dict | None = None,
    day_split: dict | None = None,
) -> dict:
    """Strictly validate one v2 output triple (.cha, .txt, .json) per v2-output-contract.md."""
    label = f'{v2_rel_prefix}/{role}/{rel_stem}.json'
    if role not in VALID_V2_ROLES:
        raise SystemExit(f'{label}: unsupported v2 role {role!r}')
    if not chat_path.is_file() or not readable_path.is_file() or not sidecar_path.is_file():
        raise SystemExit(f'{label}: incomplete v2 triple; .cha, .txt, and .json are all required')

    sidecar = json.loads(sidecar_path.read_text(encoding='utf-8'))
    if not isinstance(sidecar, dict):
        raise SystemExit(f'{label}: sidecar must be a JSON object')
    if sidecar.get('schema_version') != '1.0.0':
        raise SystemExit(f'{label}: unsupported schema_version {sidecar.get("schema_version")!r}')
    if sidecar.get('generation') != 'v2':
        raise SystemExit(f'{label}: expected generation="v2", got {sidecar.get("generation")!r}')
    if sidecar.get('transcript_origin') != 'collection AI draft':
        raise SystemExit(f'{label}: expected transcript_origin="collection AI draft", got {sidecar.get("transcript_origin")!r}')
    if sidecar.get('transcript_role') != role:
        raise SystemExit(f'{label}: transcript_role {sidecar.get("transcript_role")!r} != {role!r}')
    if (sidecar.get('is_default') is True or sidecar.get('isDefault') is True) and role in ('evaluation', 'comparison'):
        raise SystemExit(f'{label}: role {role!r} transcript cannot be marked default (ADR 0014 / ADR 0005)')

    review_status = sidecar.get('review_status')
    if not isinstance(review_status, str) or review_status.strip().lower() != 'unreviewed_evaluated_ai':
        raise SystemExit(f'{label}: review_status must be "unreviewed_evaluated_ai", got {review_status!r}')
    assert_no_forbidden_review_terms(review_status, context=f'{label}.review_status')

    eval_raw = sidecar.get('evaluation_exhibit')
    evaluation_exhibit = None
    if role == 'evaluation':
        if not isinstance(eval_raw, dict):
            raise SystemExit(f'{label}: evaluation role requires evaluation_exhibit metadata (ADR 0014)')
        if eval_raw.get('is_evaluation_exhibit') is not True or eval_raw.get('never_default') is not True:
            raise SystemExit(f'{label}: evaluation_exhibit must mark is_evaluation_exhibit=True and never_default=True')
        locked_day = eval_raw.get('locked_test_day')
        archived_tx = eval_raw.get('archived_transcript_path')
        if not isinstance(locked_day, str) or not re.fullmatch(r'\d{6}', locked_day.strip()):
            raise SystemExit(f'{label}: evaluation_exhibit.locked_test_day must be 6 digits, got {locked_day!r}')
        locked_day = locked_day.strip()
        if not chat_path.stem.startswith(locked_day):
            raise SystemExit(f'{label}: evaluation_exhibit.locked_test_day {locked_day!r} does not match stem {chat_path.stem!r}')
        if day_split is None:
            raise SystemExit(
                f'{label}: evaluation transcript requires a readable day-split manifest '
                '(pass --v2-day-split or stage tools/v2/manifests/day-split.json) per ADR 0014'
            )
        stems_meta = day_split.get('stems') if isinstance(day_split, dict) else None
        stem_info = stems_meta.get(chat_path.stem) if isinstance(stems_meta, dict) else None
        if not isinstance(stem_info, dict) or stem_info.get('split') != 'locked_test':
            raise SystemExit(f'{label}: stem {chat_path.stem!r} is not in locked_test split in day-split manifest (ADR 0014)')
        if stem_info.get('recording_day') != locked_day:
            raise SystemExit(f'{label}: day-split recording_day {stem_info.get("recording_day")!r} != {locked_day!r}')
        if not isinstance(archived_tx, str) or not archived_tx.strip():
            raise SystemExit(f'{label}: evaluation_exhibit.archived_transcript_path must be non-empty')
        evaluation_exhibit = {
            'isEvaluationExhibit': True,
            'neverDefault': True,
            'lockedTestDay': locked_day,
            'archivedTranscriptPath': archived_tx.strip(),
        }
    elif isinstance(eval_raw, dict) and eval_raw.get('is_evaluation_exhibit') is True:
        raise SystemExit(f'{label}: non-evaluation role {role!r} cannot be marked evaluation_exhibit')

    rec = sidecar.get('recording')
    if not isinstance(rec, dict):
        raise SystemExit(f'{label}: missing recording metadata')
    rec_rel_path = rec.get('rel_path')
    if not isinstance(rec_rel_path, str) or not rec_rel_path.startswith('audio/') or '..' in Path(rec_rel_path).parts:
        raise SystemExit(f'{label}: invalid recording.rel_path {rec_rel_path!r}')
    derived_rel_stem = Path(rec_rel_path).relative_to('audio').with_suffix('').as_posix()
    if derived_rel_stem != rel_stem or rec.get('rel_stem') != rel_stem:
        raise SystemExit(f'{label}: recording rel_stem mismatch against {rel_stem!r}')
    rec_stem = rec.get('stem')
    if not isinstance(rec_stem, str) or rec_stem != chat_path.stem:
        raise SystemExit(f'{label}: recording.stem {rec_stem!r} != {chat_path.stem!r}')
    input_sha256 = rec.get('input_sha256')
    if not isinstance(input_sha256, str) or not SHA256_HEX_RE.match(input_sha256.strip().lower()):
        raise SystemExit(f'{label}: recording.input_sha256 must be 64-char hex, got {input_sha256!r}')
    input_sha256 = input_sha256.strip().lower()

    if rec.get('measured_age_min') != MEASURED_AGE_MIN or rec.get('measured_age_max') != MEASURED_AGE_MAX:
        raise SystemExit(f'{label}: unexpected measured age bounds ({rec.get("measured_age_min")!r}..{rec.get("measured_age_max")!r})')

    inferred_age = rec.get('inferred_age')
    if inferred_age is not None and not isinstance(inferred_age, str):
        raise SystemExit(f'{label}: recording.inferred_age must be string or null')
    expected_stem_age = infer_age_from_stem(rec_stem)
    if inferred_age is not None:
        norm_inferred = normalize_chat_age(inferred_age)
        if expected_stem_age is not None and norm_inferred != expected_stem_age:
            raise SystemExit(f'{label}: recording.inferred_age {inferred_age!r} differs from stem age {expected_stem_age!r}')
        inferred_age = norm_inferred
    elif expected_stem_age is not None:
        raise SystemExit(f'{label}: recording.inferred_age is null despite valid stem age {expected_stem_age!r}')
    inside_range = rec.get('inside_measured_age_range')
    accuracy_measured = rec.get('accuracy_measured_at_age')
    if not isinstance(inside_range, bool) or not isinstance(accuracy_measured, bool):
        raise SystemExit(f'{label}: measured age range flags must be booleans')
    expected_inside = is_inside_measured_age_range(inferred_age)
    if inside_range != expected_inside or accuracy_measured != expected_inside:
        raise SystemExit(f'{label}: measured age flags ({inside_range}, {accuracy_measured}) contradict inferred_age {inferred_age!r}')

    routing = sidecar.get('routing')
    models = sidecar.get('models')
    asr_meta = models.get('asr') if isinstance(models, dict) else None
    if not isinstance(routing, dict) or not isinstance(asr_meta, dict):
        raise SystemExit(f'{label}: missing routing or models.asr metadata')
    router_status = str(routing.get('router_status') or '').strip()
    model_kind = str(asr_meta.get('variant') or routing.get('selected_kind') or '').strip()
    hf_repo = str(asr_meta.get('hf_repo') or routing.get('hf_repo') or '').strip()
    model_revision = str(asr_meta.get('revision') or routing.get('model_revision') or '').strip()
    adapter_rev_raw = asr_meta.get('adapter_revision') if 'adapter_revision' in asr_meta else routing.get('adapter_revision')
    adapter_revision = adapter_rev_raw.strip() if isinstance(adapter_rev_raw, str) and adapter_rev_raw.strip() else None
    if model_kind not in ('base', 'fine_tuned') or not hf_repo or not model_revision:
        raise SystemExit(f'{label}: incomplete ASR model provenance')

    prov = sidecar.get('provenance')
    outs = prov.get('outputs') if isinstance(prov, dict) else None
    if not isinstance(outs, dict):
        raise SystemExit(f'{label}: missing provenance.outputs')
    chat_sha, _ = hash_file(chat_path)
    txt_sha, _ = hash_file(readable_path)
    if str(outs.get('chat_sha256', '')).strip().lower() != chat_sha:
        raise SystemExit(f'{label}: chat_sha256 mismatch')
    if str(outs.get('readable_sha256', '')).strip().lower() != txt_sha:
        raise SystemExit(f'{label}: readable_sha256 mismatch')

    disclosures = sidecar.get('disclosures')
    if not isinstance(disclosures, dict):
        raise SystemExit(f'{label}: missing disclosures object')
    age_disclosure = disclosures.get('age_range_disclosure')
    if not isinstance(age_disclosure, str) or not age_disclosure.strip():
        raise SystemExit(f'{label}: missing disclosures.age_range_disclosure')
    assert_no_forbidden_review_terms(age_disclosure, context=f'{label}.disclosures.age_range_disclosure')
    if not inside_range and OUTSIDE_MEASURED_AGE_DISCLOSURE not in age_disclosure.lower():
        raise SystemExit(f'{label}: outside measured age range must disclose {OUTSIDE_MEASURED_AGE_DISCLOSURE!r}')
    if inside_range and 'not measured' in age_disclosure.lower():
        raise SystemExit(f'{label}: inside measured age range disclosure cannot claim not measured')

    base_caveat = disclosures.get('base_model_xxx_caveat')
    if base_caveat is not None and not isinstance(base_caveat, str):
        raise SystemExit(f'{label}: base_model_xxx_caveat must be string or null')
    if isinstance(base_caveat, str):
        assert_no_forbidden_review_terms(base_caveat, context=f'{label}.disclosures.base_model_xxx_caveat')
    if model_kind == 'base':
        if not isinstance(base_caveat, str) or not base_caveat.strip() or not re.search(r'\bxxx\b', base_caveat, re.I):
            raise SystemExit(f'{label}: base model transcript must include ADR 0008 xxx caveat')
        base_caveat_norm = base_caveat.strip()
    else:
        if base_caveat is not None and base_caveat.strip():
            raise SystemExit(f'{label}: fine-tuned transcript must not carry base_model_xxx_caveat')
        base_caveat_norm = None

    raw_sidecar_metrics = sidecar.get('per_session_metrics')
    if raw_sidecar_metrics is not None:
        if not isinstance(raw_sidecar_metrics, dict):
            raise SystemExit(f'{label}: sidecar per_session_metrics must be an object or null')
        _normalize_v2_accuracy(
            raw_sidecar_metrics.get('accuracy'),
            inside_measured_range=inside_range,
            label=f'{label}.sidecar.per_session_metrics',
        )
    metrics_block = external_metrics if external_metrics is not None else raw_sidecar_metrics
    if metrics_block is not None and not isinstance(metrics_block, dict):
        raise SystemExit(f'{label}: per_session_metrics must be an object or null')
    accuracy = _normalize_v2_accuracy(
        metrics_block.get('accuracy') if isinstance(metrics_block, dict) else None,
        inside_measured_range=inside_range,
        label=label,
    )
    agreement_raw = (
        metrics_block.get('model_agreement')
        if isinstance(metrics_block, dict) and metrics_block.get('model_agreement') is not None
        else sidecar.get('model_agreement')
    )
    model_agreement = _normalize_v2_model_agreement(agreement_raw, label=label)

    chat_text = chat_path.read_text(encoding='utf-8')
    chat_utts = parse_v2_minimal_chat(chat_text, expected_stem=chat_path.stem, source_label=f'{v2_rel_prefix}/{role}/{rel_stem}.cha')
    readable_text = readable_path.read_text(encoding='utf-8')
    if 'v2 Evaluated AI Reading Copy' not in readable_text or 'TRANSCRIPT' not in readable_text:
        raise SystemExit(f'{label}: reading copy missing required v2 header or TRANSCRIPT section')

    raw_utts = sidecar.get('utterances')
    if not isinstance(raw_utts, list):
        raise SystemExit(f'{label}: utterances must be a list')
    if len(raw_utts) != len(chat_utts):
        raise SystemExit(f'{label}: utterance count ({len(raw_utts)}) != minimal CHAT utterance count ({len(chat_utts)})')

    passages: list[dict] = []
    for idx, (utt, chat_utt) in enumerate(zip(raw_utts, chat_utts), 1):
        if not isinstance(utt, dict):
            raise SystemExit(f'{label}: utterance {idx} must be an object')
        if utt.get('passage_number') != idx:
            raise SystemExit(f'{label}: non-sequential passage_number at index {idx}')
        if utt.get('word_timings_unmeasured') is not True:
            raise SystemExit(f'{label}: utterance {idx} must mark word_timings_unmeasured=True (ADR 0013)')
        raw_label = utt.get('ai_speaker_label')
        code = utt.get('chat_participant_code')
        readable_lbl = utt.get('readable_speaker_label')
        if not isinstance(raw_label, str) or raw_label.upper() in FORBIDDEN_SOURCE_SPEAKER_CODES or raw_label not in AI_SPEAKER_SPECS:
            raise SystemExit(f'{label}: utterance {idx} uses invalid/source speaker label {raw_label!r} (ADR 0009)')
        expected_code, expected_readable, display_label = AI_SPEAKER_SPECS[raw_label]
        if code != expected_code or code != chat_utt['code']:
            raise SystemExit(f'{label}: utterance {idx} chat_participant_code {code!r} mismatches {expected_code!r}/{chat_utt["code"]!r}')
        if readable_lbl != expected_readable:
            raise SystemExit(f'{label}: utterance {idx} readable_speaker_label {readable_lbl!r} != {expected_readable!r}')
        start_ms = utt.get('start_ms')
        end_ms = utt.get('end_ms')
        if not isinstance(start_ms, int) or not isinstance(end_ms, int) or end_ms <= start_ms:
            raise SystemExit(f'{label}: utterance {idx} invalid start_ms/end_ms')
        if start_ms != chat_utt['start_ms'] or end_ms != chat_utt['end_ms']:
            raise SystemExit(
                f'{label}: utterance {idx} timestamps ({start_ms}..{end_ms}) disagree with CHAT bullet '
                f'({chat_utt["start_ms"]}..{chat_utt["end_ms"]})'
            )
        body = utt.get('text')
        terminator = utt.get('terminator')
        if not isinstance(body, str) or not body.strip() or terminator not in ('.', '?', '!'):
            raise SystemExit(f'{label}: utterance {idx} invalid text/terminator')
        if ' '.join(body.split()) != chat_utt['text'] or terminator != chat_utt['terminator']:
            raise SystemExit(
                f'{label}: utterance {idx} text/terminator ({body.strip()!r}, {terminator!r}) '
                f'disagrees with CHAT ({chat_utt["text"]!r}, {chat_utt["terminator"]!r})'
            )
        # ADR 0013: word_timings are never carried into reader passages.
        passages.append({
            'text': f'{body.strip()}{terminator}',
            'start': round(start_ms / 1000.0, 3),
            'end': round(end_ms / 1000.0, 3),
            'speaker': display_label,
            'speakerKind': 'ai',
        })

    if not passages:
        raise SystemExit(f'{label}: v2 transcript contains zero spoken passages')

    checked_comparison_rel_path = (
        agreement_raw.get('comparison_transcript_rel_path')
        if isinstance(agreement_raw, dict) and isinstance(agreement_raw.get('comparison_transcript_rel_path'), str)
        else None
    )
    sanitized_sidecar = sanitize_v2_sidecar(
        sidecar,
        role=role,
        rel_stem=rel_stem,
        checked_accuracy=accuracy,
        checked_model_agreement=model_agreement,
        checked_comparison_rel_path=checked_comparison_rel_path,
        inside_range=inside_range,
        inferred_age=inferred_age,
    )
    return {
        'role': role,
        'rel_stem': rel_stem,
        'recording_rel_path': rec_rel_path,
        'input_sha256': input_sha256,
        'router_status': router_status,
        'chat_rel_path': f'{v2_rel_prefix}/{role}/{rel_stem}.cha',
        'readable_rel_path': f'{v2_rel_prefix}/{role}/{rel_stem}.txt',
        'sidecar_rel_path': f'{v2_rel_prefix}/{role}/{rel_stem}.json',
        'sanitized_sidecar': sanitized_sidecar,
        'chat_sha256': chat_sha,
        'readable_sha256': txt_sha,
        'passages': passages,
        'evaluation_exhibit': evaluation_exhibit,
        'v2_metadata': {
            'reviewStatus': 'unreviewed_evaluated_ai',
            'modelKind': model_kind,
            'hfRepo': hf_repo,
            'modelRevision': model_revision,
            'adapterRevision': adapter_revision,
            'inferredAge': inferred_age,
            'insideMeasuredAgeRange': inside_range,
            'measuredAgeMin': MEASURED_AGE_MIN,
            'measuredAgeMax': MEASURED_AGE_MAX,
            'ageRangeDisclosure': age_disclosure.strip(),
            'baseModelXxxCaveat': base_caveat_norm,
            'accuracy': accuracy,
            'modelAgreement': model_agreement,
            'evaluationExhibit': evaluation_exhibit,
        },
    }


def _resolve_metrics_entry(
    metrics_manifest: dict | None,
    *,
    role: str,
    rel_stem: str,
    recording_rel_path: str | None,
    used_keys: set[str],
) -> dict | None:
    if metrics_manifest is None:
        return None
    for candidate in (
        f'{role}/{rel_stem}',
        *((f'{role}:{recording_rel_path}',) if recording_rel_path else ()),
        *((recording_rel_path,) if recording_rel_path else ()),
        rel_stem,
    ):
        if candidate in metrics_manifest and isinstance(metrics_manifest[candidate], dict):
            used_keys.add(candidate)
            return metrics_manifest[candidate]
    return None


def discover_v2_records(
    library: Path,
    *,
    v2_dir: Path | None = None,
    metrics_manifest: dict | None = None,
    day_split: dict | None = None,
) -> list[dict]:
    base_dir = (v2_dir if v2_dir is not None else library / 'transcripts-v2').resolve()
    if not base_dir.is_dir():
        return []
    library_resolved = library.resolve()
    if not base_dir.is_relative_to(library_resolved) or base_dir == library_resolved:
        raise SystemExit(f'v2 directory {base_dir} must be a subdirectory of {library_resolved}')
    v2_rel_prefix = base_dir.relative_to(library_resolved).as_posix()

    used_metric_keys: set[str] = set()
    records: list[dict] = []
    for role in VALID_V2_ROLES:
        role_dir = base_dir / role
        if not role_dir.is_dir():
            continue
        for sidecar_path in sorted(role_dir.rglob('*.json')):
            if not sidecar_path.is_file():
                continue
            rel_stem = sidecar_path.relative_to(role_dir).with_suffix('').as_posix()
            raw_peek = json.loads(sidecar_path.read_text(encoding='utf-8'))
            rec_rel_path = raw_peek.get('recording', {}).get('rel_path') if isinstance(raw_peek, dict) and isinstance(raw_peek.get('recording'), dict) else None
            ext_metrics = _resolve_metrics_entry(
                metrics_manifest,
                role=role,
                rel_stem=rel_stem,
                recording_rel_path=rec_rel_path if isinstance(rec_rel_path, str) else None,
                used_keys=used_metric_keys,
            )
            records.append(
                ingest_v2_triple(
                    role=role,
                    rel_stem=rel_stem,
                    v2_rel_prefix=v2_rel_prefix,
                    chat_path=sidecar_path.with_suffix('.cha'),
                    readable_path=sidecar_path.with_suffix('.txt'),
                    sidecar_path=sidecar_path,
                    external_metrics=ext_metrics,
                    day_split=day_split,
                )
            )
    if metrics_manifest is not None:
        meta_keys = {'schema_version', 'generated_at_utc', 'split', 'notes'}
        unmatched = [
            key
            for key, value in metrics_manifest.items()
            if key not in used_metric_keys and key not in meta_keys and isinstance(value, dict)
        ]
        if unmatched:
            raise SystemExit(f'Unmatched v2 metrics manifest entries: {unmatched}')
    return records


def locator_text(locators: list[dict]) -> str:
    parts = []
    for locator in locators:
        if 'line_start' in locator:
            a, b = locator['line_start'], locator['line_end']
            parts.append(f'Source CHAT lines {a}–{b}')
        elif 'segment_start' in locator:
            a, b = locator['segment_start'], locator['segment_end']
            parts.append(f'Source JSON segments {a}–{b} (zero-based)')
        else:
            raise ValueError('Unsupported source locator')
    return '; '.join(parts)


def rewrite_document_markdown(
    text: str,
    source: Path,
    *,
    library: Path,
    workspace: Path,
    paths_to_external: dict[str, str],
    paths_to_entries: dict[str, str],
    paths_to_assets: dict[str, str],
    paths_to_documents: dict[str, str],
    audio_reference_paths: set[str] | None = None,
    rewritten_link_counts: Counter | None = None,
    dropped_local_links: list[dict] | None = None,
) -> str:
    audio_paths = audio_reference_paths or set()

    def rewrite(match):
        label, url = match.group(1), match.group(2).strip('<>')
        split = urlsplit(url)
        if split.scheme in ('http', 'https', 'mailto') or url.startswith('#'):
            return match.group(0)
        if split.scheme and split.scheme != 'file':
            if rewritten_link_counts is not None:
                rewritten_link_counts['unsupported_scheme_removed'] += 1
            return label
        target = unquote(split.path)
        target = re.sub(r':\d+(?:-\d+)?$', '', target)
        path = Path(target)
        if not path.is_absolute():
            path = source.parent / path
        resolved = str(path.resolve())
        if resolved in paths_to_external:
            if rewritten_link_counts is not None:
                rewritten_link_counts['external_research_reference'] += 1
            return f'[{label}]({paths_to_external[resolved]})'
        if resolved in paths_to_entries:
            if rewritten_link_counts is not None:
                rewritten_link_counts['entry'] += 1
                if resolved in audio_paths:
                    rewritten_link_counts['hosted_audio_entry'] += 1
            return f'[{label}](/?entry={paths_to_entries[resolved]})'
        if resolved in paths_to_assets:
            if rewritten_link_counts is not None:
                rewritten_link_counts['asset'] += 1
            return f'[{label}](/api/assets/{paths_to_assets[resolved]})'
        if resolved in paths_to_documents:
            if rewritten_link_counts is not None:
                rewritten_link_counts['document'] += 1
            fragment = f'#{split.fragment}' if split.fragment else ''
            return f'[{label}](/research/{quote(paths_to_documents[resolved], safe="")}{fragment})'
        if rewritten_link_counts is not None:
            rewritten_link_counts['local_audit_link_removed'] += 1
        if dropped_local_links is not None:
            dropped_local_links.append({'document': source.name, 'label': label, 'targetBasename': path.name})
        return label

    text = LINK_RE.sub(rewrite, text)
    # Use canonical publication records for the two formerly downloaded
    # article links, including bare URLs in the historical sources note.
    for origin in ['https://talkbank.org', 'https://childes.talkbank.org']:
        text = text.replace(origin + '/childes/access/Eng-NA/0docs/Wilson1988.pdf', 'https://doi.org/10.2307/415434')
        text = text.replace(origin + '/childes/access/Eng-NA/0docs/peters1987.pdf', 'https://doi.org/10.1515/text.1.1987.7.3.289')
    # Narrative code snippets occasionally name local directories. Remove
    # machine-specific roots while retaining meaningful archive-relative names.
    for prefix in [str(library) + '/', str(workspace) + '/']:
        text = text.replace(prefix, '')
    text = text.replace(str(library), 'the local archive').replace(str(workspace), 'the local workspace')
    text = re.sub(r'file://[^\s<>`]+', '[local file]', text)
    text = re.sub(r'/Users/[^\s<>`\])]+', '[local path]', text)
    return text


def validate_reader_document_href(
    href: str,
    *,
    entry_ids: Collection[str],
    document_ids: Collection[str],
    asset_ids: Collection[str],
) -> bool:
    """Validate that reader-document links point to canonical routes, known assets, or official external hosts."""
    if href.startswith('/?entry='):
        return href.split('=', 1)[1] in entry_ids
    if href.startswith('/?document='):
        return False
    if href == '/research' or href == '/about' or href.startswith('/about#'):
        return True
    if href.startswith('/research/'):
        target = href.removeprefix('/research/').split('#', 1)[0]
        return bool(target) and '/' not in target and '?' not in target and unquote(target) in document_ids
    if href.startswith('/api/assets/'):
        return href.rsplit('/', 1)[1] in asset_ids
    return href.startswith('#') or (urlsplit(href).scheme in {'http', 'https'} and urlsplit(href).hostname in OFFICIAL_LINK_HOSTS)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--library', type=Path, default=Path('/Users/sethwilson/dev/sethlang'))
    parser.add_argument('--workspace', type=Path, default=PROJECT.parent)
    parser.add_argument('--inventory', type=Path)
    parser.add_argument('--output', type=Path, default=PROJECT / 'private-data')
    parser.add_argument('--hash-workers', type=int, default=4)
    parser.add_argument('--privacy-config', type=Path, default=DEFAULT_PRIVACY_CONFIG)
    parser.add_argument('--catalog-pathname', default='archive/v2/archive.json')
    parser.add_argument('--v2-dir', type=Path)
    parser.add_argument('--v2-metrics', type=Path)
    parser.add_argument('--v2-gate-manifest', type=Path)
    parser.add_argument('--v2-day-split', type=Path)
    parser.add_argument('--v2-guides', type=Path)
    args = parser.parse_args()
    if not args.catalog_pathname.startswith('archive/') or args.catalog_pathname.startswith('archive/v1/files/'):
        raise SystemExit(f'Invalid --catalog-pathname {args.catalog_pathname!r}: must start with "archive/" and not collide with files')
    if args.catalog_pathname == 'archive/v1/archive.json':
        raise SystemExit('Refusing to overwrite legacy archive/v1/archive.json with ADR 0006 catalog')
    load_privacy_config(args.privacy_config.resolve())
    library, workspace, output = args.library.resolve(), args.workspace.resolve(), args.output.resolve()
    inventory_path = args.inventory or workspace / 'work/web-app/archive-file-inventory.json'
    inventory = load(inventory_path)
    output.mkdir(parents=True, exist_ok=True)
    os.chmod(output, 0o700)
    exports = output / 'documents'
    exports.mkdir(exist_ok=True)
    generated_at = datetime.now(timezone.utc).isoformat()
    previous_catalog = output / 'archive.json'
    previous_data = load(previous_catalog) if previous_catalog.exists() else None
    previous_entries_digest = None
    if previous_data:
        previous_entries_digest = hashlib.sha256(json.dumps(previous_data['entries'], ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    # Preserve only deletion metadata, never the excluded documents' contents.
    # This manifest is private operational output, not a hosted reader asset.
    removed_assets_path = output / 'removed-personal-document-assets.json'
    prior_removals = load(removed_assets_path) if removed_assets_path.exists() else {'removedAssets': []}
    removed_assets = {asset['id']: asset for asset in prior_removals['removedAssets']}
    excluded_previous_documents = []
    if previous_data:
        for document in previous_data['documents']:
            if document['id'] in EXCLUDED_PERSONAL_DOCUMENTS:
                excluded_previous_documents.append(document)
                for reference in document['assets']:
                    asset = previous_data['assets'][reference['id']]
                    removed_assets[reference['id']] = {'documentId': document['id'], 'id': reference['id'], **asset}
    atomic_json(removed_assets_path, {'generatedAt': generated_at, 'removedDocumentIds': sorted(EXCLUDED_PERSONAL_DOCUMENTS), 'removedAssets': list(removed_assets.values()), 'remoteDeletionPerformed': False})

    # Retain the historical audio integrity observation privately. This build
    # also hashes every original audio file against its saved download baseline.
    previous_report = output / 'import-report.json'
    prior_audio_record = output / 'prior-audio-integrity-record.json'
    if previous_report.exists() and not prior_audio_record.exists():
        previous = load(previous_report)
        if previous.get('allCanonicalAudioAndTranscriptHashesMatch'):
            atomic_json(prior_audio_record, {'observationAt': previous['generatedAt'], 'audioFilesComparedWithSavedBaseline': 477, 'allAudioHashesMatchedSavedBaseline': True, 'audioUploaded': False, 'scope': 'Historical local integrity observation before audio was excluded from the web app; not a claim of rehashing in the current build.'})

    pending: dict[str, dict] = {}
    paths_to_assets: dict[str, str] = {}
    paths_to_entries: dict[str, str] = {}
    paths_to_documents: dict[str, str] = {}
    paths_to_external: dict[str, str] = {}
    expected_hashes: dict[str, str] = {}
    rewritten_link_counts = Counter()
    dropped_local_links = []

    def register(logical: str, path: Path, *, name: str | None = None, expected: str | None = None) -> str:
        # A stable opaque ID names the logical asset, while sha256 records its
        # actual content. Equal basenames in different archive folders stay distinct.
        asset_id = opaque_id(logical)
        resolved = path.resolve(strict=True)
        if not resolved.is_file():
            raise ValueError(f'Not a file: {logical}')
        display = name or path.name
        if asset_id in pending:
            if pending[asset_id]['localPath'] != str(resolved):
                raise ValueError('Asset ID collision')
            return asset_id
        pending[asset_id] = {'id': asset_id, 'localPath': str(resolved), 'pathname': f'archive/v1/files/{asset_id}/{safe_basename(display)}', 'name': display, 'contentType': CONTENT_TYPES.get(path.suffix.lower(), mimetypes.guess_type(path.name)[0] or 'application/octet-stream')}
        paths_to_assets[str(resolved)] = asset_id
        if expected:
            expected_hashes[asset_id] = expected
        return asset_id

    audio_reference_ids = {item['recording_path']: opaque_id('library/' + item['recording_path']) for item in inventory['audio']}
    audio_reference_paths = {str((library / item['recording_path']).resolve()) for item in inventory['audio']}
    for item in inventory['audio']:
        expected = item['sha256_from_download_baseline']
        if not expected:
            raise ValueError(f'Audio lacks an integrity baseline: {item["recording_path"]}')
        aid = register('library/' + item['recording_path'], library / item['recording_path'], expected=expected)
        if aid != audio_reference_ids[item['recording_path']]:
            raise ValueError('Audio asset ID differs from its recording reference')
    for item in inventory['canonical_transcript_assets']:
        register('library/' + item['path'], library / item['path'], expected=item['sha256_from_checked_inventory'])

    v2_metrics = load(args.v2_metrics.resolve()) if args.v2_metrics else None
    v2_gate_manifest = load(args.v2_gate_manifest.resolve()) if args.v2_gate_manifest else None
    if args.v2_day_split is not None:
        v2_day_split_path = args.v2_day_split.resolve()
        if not v2_day_split_path.is_file():
            raise SystemExit(f'Explicit --v2-day-split file not found: {v2_day_split_path}')
        v2_day_split = load(v2_day_split_path)
    else:
        default_split_path = library / 'tools/v2/manifests/day-split.json'
        v2_day_split = load(default_split_path) if default_split_path.is_file() else None
    v2_guides_by_sha = load_v2_guides_by_sha256(args.v2_guides.resolve() if args.v2_guides else None)
    v2_records = discover_v2_records(
        library,
        v2_dir=args.v2_dir,
        metrics_manifest=v2_metrics,
        day_split=v2_day_split,
    )
    v2_sidecar_exports = output / 'v2-sidecars'
    for v2_item in v2_records:
        register('library/' + v2_item['chat_rel_path'], library / v2_item['chat_rel_path'])
        register('library/' + v2_item['readable_rel_path'], library / v2_item['readable_rel_path'])
        sanitized_export = v2_sidecar_exports / v2_item['role'] / f'{v2_item["rel_stem"]}.json'
        sanitized_export.parent.mkdir(parents=True, exist_ok=True)
        atomic_json(sanitized_export, v2_item['sanitized_sidecar'])
        v2_item['sanitized_sidecar_local_path'] = sanitized_export
        register(
            'library/' + v2_item['sidecar_rel_path'],
            sanitized_export,
            name=Path(v2_item['sidecar_rel_path']).name,
        )

    slugs_by_unit = resolve_session_slugs(inventory['source_units'])

    # Map all known aliases to their source guide, without copying alias symlinks.
    for unit in inventory['source_units']:
        identifier = entry_id(unit['unit_id'])
        for relative in unit['source_files'] + unit['labelled_sources'] + unit['audio_paths'] + [unit['canonical_source'], unit['summary_html_path'], unit['summary_markdown_path']]:
            path = library / relative
            paths_to_entries[str(path)] = identifier
            paths_to_entries[str(path.resolve())] = identifier

    for identifier, title, description, category, base, relative in DOCS:
        path = (library if base == 'library' else workspace) / relative
        paths_to_documents[str(path.resolve())] = identifier
    # Research publications remain external references. Public access to a copy
    # does not establish permission to mirror that publication in this app.
    research_references = {
        'research/Robert-Benjamin-Wilson-dissertation-1985.pdf': 'https://hdl.handle.net/10125/9926',
        'research/Robert-Benjamin-Wilson-dissertation-1985.txt': 'https://hdl.handle.net/10125/9926',
        'research/Wilson1988.pdf': 'https://doi.org/10.2307/415434',
        'research/peters1987.pdf': 'https://doi.org/10.1515/text.1.1987.7.3.289',
    }
    for relative, url in research_references.items():
        paths_to_external[str((library / relative).resolve())] = url
    for extension in ['pdf', 'txt']:
        alias = workspace / f'outputs/Robert-Benjamin-Wilson-dissertation-1985.{extension}'
        paths_to_external[str(alias.resolve())] = 'https://hdl.handle.net/10125/9926'

    def rewrite_markdown(text: str, source: Path) -> str:
        return rewrite_document_markdown(
            text,
            source,
            library=library,
            workspace=workspace,
            paths_to_external=paths_to_external,
            paths_to_entries=paths_to_entries,
            paths_to_assets=paths_to_assets,
            paths_to_documents=paths_to_documents,
            audio_reference_paths=audio_reference_paths,
            rewritten_link_counts=rewritten_link_counts,
            dropped_local_links=dropped_local_links,
        )

    def source_file(asset_id: str, label: str) -> dict:
        asset = pending[asset_id]
        return {'id': asset_id, 'name': asset['name'], 'format': Path(asset['name']).suffix.lstrip('.').lower(), 'label': label}

    documents = []
    for identifier, title, description, category, base, relative in DOCS:
        path = (library if base == 'library' else workspace) / relative
        if identifier == 'methods-and-audit':
            # The historical preparation note is not published. Keep it
            # untouched locally and use only factual web methods here.
            markdown = WEB_READING_CONTEXT
        else:
            markdown = rewrite_markdown(path.read_text(encoding='utf-8'), path)
        for old, new in DOCUMENT_REPLACEMENTS.get(identifier, []):
            markdown = markdown.replace(old, new)
        if identifier in {'research-sources', 'research-source-quality'}:
            heading, _, remainder = markdown.partition('\n\n')
            markdown = heading + '\n\nThis note describes the research copies retained in the local archive. This website links to the university and publisher records; it does not host the dissertation, article PDFs or dissertation OCR.\n\n' + remainder
        if identifier == 'research-sources':
            markdown = markdown.replace('Copied from the university-repository PDF previously downloaded for this conversation.', 'The local copy came from the university repository.')
            markdown = markdown.replace('Downloaded directly from https://doi.org/', 'Original download linked by TalkBank; publisher record: https://doi.org/')
        # Sanitized web derivatives are separate assets. Never modify original
        # local documents merely to make their links suitable for the app.
        export = exports / f'{identifier}--WEB-COPY.md'
        export.write_text(markdown, encoding='utf-8')
        asset_id = register('web-document/' + identifier, export)
        document = {'id': identifier, 'title': title, 'description': description, 'category': category, 'markdown': markdown, 'assets': [source_file(asset_id, 'Web reading copy — links adapted for this collection')]}
        documents.append(document)

    removed_generated_copies = []
    for identifier in EXCLUDED_PERSONAL_DOCUMENTS:
        obsolete = exports / f'{identifier}--WEB-COPY.md'
        if obsolete.exists():
            obsolete.unlink()
            removed_generated_copies.append(obsolete.name)

    # Full-byte hashing runs independently of text conversion and has no output
    # until complete. A mismatch fails the import instead of silently accepting it.
    def hash_asset(item):
        identifier, asset = item
        sha256, size = hash_file(Path(asset['localPath']))
        expected = expected_hashes.get(identifier)
        if expected and expected != sha256:
            raise ValueError(f'Canonical checksum mismatch: {asset["name"]}')
        return identifier, sha256, size

    with ThreadPoolExecutor(max_workers=max(1, min(args.hash_workers, 8))) as executor:
        hash_futures = executor.map(hash_asset, list(pending.items()))
        unit_records = []
        transcript_coverage_checks = []
        source_age_sessions = 0
        source_age_stem_matches = 0
        inferred_age_sessions = 0
        sessions_without_age = 0
        audio_inventory = {x['recording_path']: x for x in inventory['audio']}
        for unit in inventory['source_units']:
            authored = load(library / unit['authored_summary_path'])
            if authored['source_key'] != unit['canonical_source'] or authored['source_sha256'] != unit['source_sha256_current']:
                raise ValueError(f'Source-to-summary mismatch: {unit["unit_id"]}')
            origin = unit['provenance']
            sources = []
            for relative in unit['source_files']:
                aid = paths_to_assets[str((library / relative).resolve())]
                suffix = Path(relative).suffix
                if origin == 'archived_research':
                    label = 'Archived research speech; CHAT includes automated annotations' if suffix == '.cha' else 'Research reading copy; local AI editorial comments are explicitly delimited'
                elif origin == 'talkbank_ai_draft':
                    label = 'TalkBank AI speech draft — unverified' + ('; CHAT includes automated annotations' if suffix == '.cha' else '; reading copy with labelled AI editorial comments')
                else:
                    label = 'Local AI speech draft — unverified ' + suffix.lstrip('.').upper()
                sources.append(source_file(aid, label))
            audio = []
            for relative in unit['audio_paths']:
                metadata = audio_inventory[relative]
                aid = audio_reference_ids[relative]
                audio.append({'id': aid, 'name': relative.removeprefix('audio/'), 'format': metadata['format'], 'duration': finite(metadata['duration_seconds']) or 0, 'bytes': metadata['size_bytes_current'], 'available': True})
            preferred = unit['preferred_audio_path']
            transcript = local_segments(library / unit['canonical_source']) if origin == 'local_ai_draft' else archive_segments(library / next(path for path in unit['source_files'] if path.startswith('transcripts-readable/')))
            if origin == 'local_ai_draft':
                raw_segments = load(library / unit['canonical_source'])['result']['segments']
                expected_segments = sum(bool(segment.get('text', '').strip()) for segment in raw_segments)
                actual_segments = len(transcript)
            else:
                canonical_chat = (library / unit['canonical_source']).read_text(encoding='utf-8')
                expected_segments = sum(line.startswith('*') for line in canonical_chat.splitlines())
                actual_segments = sum('speaker' in segment for segment in transcript)
                reading_path = library / next(path for path in unit['source_files'] if path.startswith('transcripts-readable/'))
                comment_marker = '[[LOCAL AI-GENERATED EDITORIAL PROVENANCE COMMENT'
                if reading_path.read_text(encoding='utf-8').count(comment_marker) != sum(segment['text'].count(comment_marker) for segment in transcript):
                    raise ValueError(f'Editorial provenance comment lost: {unit["unit_id"]}')
            if expected_segments != actual_segments:
                raise ValueError(f'Transcript segment coverage mismatch: {unit["unit_id"]}')
            transcript_coverage_checks.append({'entryId': entry_id(unit['unit_id']), 'sourceSegments': expected_segments, 'exportedSegments': actual_segments})
            limits = list(authored['source_limits'])
            generic_limit = 'AI-written guide based on transcript text. Audio has not been independently listened to for this guide.'
            if generic_limit not in limits:
                limits.insert(0, generic_limit)
            limits.insert(0, 'Original audio is available for playback. Transcript timestamps are navigation aids; audio associations, speech recognition and alignment have not been independently verified by listening.' if audio else 'No audio file has a confirmed association with this source.')
            source_dates = unit['recording_dates_iso_from_source'] or []
            source_ages, inferred_age, stem_matched_source = resolve_session_ages(
                unit['canonical_source'],
                unit['child_ages_chat_from_source'] or [],
                unit['unit_id'],
            )
            if source_ages:
                source_age_sessions += 1
                if stem_matched_source:
                    source_age_stem_matches += 1
            elif inferred_age is not None:
                inferred_age_sessions += 1
            else:
                sessions_without_age += 1
            limits.extend(build_age_limits(origin, source_dates, inferred_age))
            legacy_id = entry_id(unit['unit_id'])
            if not transcript:
                raise ValueError(f'Empty transcript: {unit["unit_id"]}')
            transcript_record = build_session_transcript(
                origin,
                source_name=unit['canonical_source'],
                sources=sources,
                passages=transcript,
                source_sha256=unit['source_sha256_current'],
            )
            session_base = {
                'id': legacy_id, 'slug': slugs_by_unit[unit['unit_id']], 'legacyId': legacy_id,
                'title': authored['title'], 'overview': authored['overview'],
                'topics': authored['topics'], 'dates': source_dates, 'ages': source_ages, 'inferredAge': inferred_age,
                'audio': audio, 'preferredAudioId': audio_reference_ids[preferred] if preferred else None,
                'moments': [{'title': m['title'], 'description': m['description'], 'start': finite(m.get('start_seconds')), 'end': finite(m.get('end_seconds')), 'locator': locator_text(m['source_locators'])} for m in authored['moments']],
                'limits': limits, 'association': unit['association_basis'],
            }
            unit_records.append((unit, session_base, transcript_record))

        if v2_records:
            records_by_audio: dict[str, list[tuple[dict, dict, dict]]] = {}
            for unit, session_base, transcript_record in unit_records:
                for audio_rel in unit['audio_paths']:
                    records_by_audio.setdefault(audio_rel, []).append((unit, session_base, transcript_record))
            for v2_item in v2_records:
                audio_rec = audio_inventory.get(v2_item['recording_rel_path'])
                if not audio_rec or audio_rec['sha256_from_download_baseline'] != v2_item['input_sha256']:
                    raise SystemExit(
                        f'v2 transcript {v2_item["sidecar_rel_path"]} input_sha256 mismatch against '
                        f'audio inventory baseline for {v2_item["recording_rel_path"]!r}'
                    )
                matches = records_by_audio.get(v2_item['recording_rel_path'], [])
                if len(matches) != 1:
                    raise SystemExit(
                        f'v2 transcript {v2_item["sidecar_rel_path"]} recording {v2_item["recording_rel_path"]!r} '
                        f'matched {len(matches)} session units (expected exactly 1)'
                    )
                host_unit, host_base, _host_tx = matches[0]
                host_age = host_base['ages'][0] if host_base['ages'] else host_base['inferredAge']
                v2_age = v2_item['v2_metadata']['inferredAge']
                if host_age is not None and v2_age is not None and normalize_chat_age(host_age) != normalize_chat_age(v2_age):
                    raise SystemExit(
                        f'v2 transcript {v2_item["sidecar_rel_path"]} age {v2_age!r} disagrees with '
                        f'host session age {host_age!r}'
                    )
                shared_session_id = host_unit.get('session_id') or host_unit['unit_id']
                host_unit['session_id'] = shared_session_id
                if not any(u.get('is_original') for u, _b, _t in unit_records if u.get('session_id') == shared_session_id):
                    host_unit['is_original'] = True
                if v2_item['role'] == 'evaluation':
                    if host_unit['provenance'] != 'archived_research':
                        raise SystemExit(
                            f'ADR 0014 violation: evaluation transcript {v2_item["sidecar_rel_path"]} '
                            f'attached to non-archived unit {host_unit["unit_id"]}'
                        )
                    if v2_item['evaluation_exhibit']['archivedTranscriptPath'] != host_unit['canonical_source']:
                        raise SystemExit(
                            f'ADR 0014 violation: archivedTranscriptPath mismatch on {v2_item["sidecar_rel_path"]}'
                        )
                elif host_unit['provenance'] == 'archived_research':
                    raise SystemExit(
                        f'ADR 0014 violation: {v2_item["role"]} v2 transcript {v2_item["sidecar_rel_path"]} '
                        f'cannot attach to archived_research unit {host_unit["unit_id"]}'
                    )
                v2_sources = [
                    source_file(
                        paths_to_assets[str((library / v2_item['chat_rel_path']).resolve())],
                        f'Collection AI minimal CHAT (generation v2, {v2_item["role"]}; AI speaker codes AIC/AIF/AIO/AIU)',
                    ),
                    source_file(
                        paths_to_assets[str((library / v2_item['readable_rel_path']).resolve())],
                        f'Collection AI reading copy (generation v2, {v2_item["role"]}; AI speaker labels)',
                    ),
                    source_file(
                        paths_to_assets[str(v2_item['sanitized_sidecar_local_path'].resolve())],
                        f'Collection AI sidecar metadata and disclosures (generation v2, {v2_item["role"]})',
                    ),
                ]
                matched_guide = v2_guides_by_sha.get(v2_item['chat_sha256'])
                promote_eligible = (
                    v2_item['role'] == 'primary'
                    and host_unit['provenance'] in ('local_ai_draft', 'talkbank_ai_draft')
                    and v2_item['router_status'] not in BLOCKED_PROMOTION_ROUTER_STATUSES
                    and is_v2_gate_approved(
                        v2_gate_manifest,
                        recording_rel_path=v2_item['recording_rel_path'],
                        stem=Path(v2_item['rel_stem']).name,
                    )
                    and matched_guide is not None
                )
                v2_host_base = host_base
                if promote_eligible and matched_guide is not None:
                    guide_limits = list(matched_guide.get('source_limits') or [])
                    generic_limit = 'AI-written guide based on generation-v2 transcript text. Audio has not been independently listened to for this guide.'
                    if generic_limit not in guide_limits:
                        guide_limits.insert(0, generic_limit)
                    guide_limits.insert(0, 'Original audio is available for playback. Transcript timestamps are navigation aids; audio associations, speech recognition and alignment have not been independently verified by listening.' if host_base['audio'] else 'No audio file has a confirmed association with this source.')
                    guide_limits.extend(build_age_limits(host_unit['provenance'], host_base['dates'], host_base['inferredAge']))
                    v2_host_base = {
                        **host_base,
                        'title': matched_guide.get('title') or host_base['title'],
                        'overview': matched_guide['overview'],
                        'topics': matched_guide['topics'],
                        'moments': [
                            {
                                'title': m['title'],
                                'description': m['description'],
                                'start': finite(m.get('start_seconds')),
                                'end': finite(m.get('end_seconds')),
                                'locator': locator_text(m['source_locators']),
                            }
                            for m in matched_guide['moments']
                        ],
                        'limits': guide_limits,
                    }
                v2_tx = build_session_transcript(
                    'local_ai_draft',
                    transcript_id=f'v2-{v2_item["role"]}',
                    generation='v2',
                    role=v2_item['role'],
                    source_name=v2_item['chat_rel_path'],
                    sources=v2_sources,
                    passages=v2_item['passages'],
                    source_sha256=v2_item['chat_sha256'],
                    v2_metadata=v2_item['v2_metadata'],
                )
                v2_unit = {
                    **host_unit,
                    'unit_id': f'{host_unit["unit_id"]}/v2-{v2_item["role"]}',
                    'session_id': shared_session_id,
                    'is_original': False,
                    'v2_promote_eligible': promote_eligible,
                }
                unit_records.append((v2_unit, v2_host_base, v2_tx))

        entries = assemble_session_entries(unit_records)
        for identifier, sha256, size in hash_futures:
            pending[identifier]['sha256'] = sha256
            pending[identifier]['bytes'] = size

    assets = {identifier: {key: item[key] for key in ['pathname', 'name', 'contentType', 'bytes', 'sha256']} for identifier, item in pending.items()}
    data = {'version': 1, 'generatedAt': generated_at, 'entries': entries, 'documents': documents, 'assets': assets}
    serialized = json.dumps(data, ensure_ascii=False, allow_nan=False)
    if '/Users/' in serialized or 'file://' in serialized:
        raise ValueError('A local absolute path escaped into reader content')
    if any(key in serialized for key in ['"review_record"', '"prior_review_paths"', '"localPath"', '"backup_directory"']):
        raise ValueError('Operational metadata escaped into reader content')
    ids = {entry['id'] for entry in entries}
    if len(ids) != len(entries) or len(entries) != 391:
        raise ValueError('Source-unit count or ID collision')
    slugs = {entry['slug'] for entry in entries}
    if len(slugs) != len(entries):
        raise SystemExit('Session slug collision in exported entries')
    if any(entry['legacyId'] != entry['id'] for entry in entries):
        raise SystemExit('Session legacyId must match entry id')
    if any(entry['ages'] and entry['inferredAge'] is not None for entry in entries):
        raise SystemExit('Source age and inferredAge must never both be populated on the same session')
    if source_age_sessions != 78 or source_age_stem_matches != source_age_sessions:
        raise SystemExit(
            f'Expected all 78 source-age sessions to match their filename stem '
            f'(got {source_age_stem_matches}/{source_age_sessions})'
        )
    for entry in entries:
        validate_session_transcripts(entry)
    audio_ids = {item['id'] for entry in entries for item in entry['audio']}
    v1_and_source_ids = {
        item['id']
        for entry in entries
        for t in entry['transcripts']
        if t.get('generation') != 'v2'
        for item in t['sources']
    }
    source_ids = {item['id'] for entry in entries for t in entry['transcripts'] for item in t['sources']}
    if len(audio_ids) != 477 or len(v1_and_source_ids) != 1082:
        raise ValueError('Incomplete source/audio export')
    legacy_moments_total = sum(len(base['moments']) for _u, base, tx in unit_records if tx.get('generation') != 'v2')
    if legacy_moments_total != 2855:
        raise ValueError('Incomplete summary-landmark export')
    has_promoted_v2_guide = any(entry_default_transcript(entry).get('generation') == 'v2' for entry in entries)
    if not has_promoted_v2_guide and sum(len(entry['moments']) for entry in entries) != 2855:
        raise ValueError('Incomplete summary-landmark export')
    if len([entry for entry in entries if not entry['audio']]) != 1:
        raise ValueError('Missing-audio entry count changed')
    if not all(key in assets for key in source_ids):
        raise ValueError('Unresolved source assets')
    hosted_audio_ids = {identifier for identifier, asset in assets.items() if asset['contentType'].startswith('audio/')}
    if hosted_audio_ids != audio_ids:
        raise ValueError('Audio asset allowlist differs from the recording references')
    if any(asset['contentType'] == 'application/pdf' or Path(asset['localPath']).is_relative_to(library / 'research') for asset in pending.values()):
        raise ValueError('Research PDF/OCR mirrors must not appear among hosted assets')
    if any(audio['available'] is not True for entry in entries for audio in entry['audio']):
        raise ValueError('Hosted audio references must be marked available')
    for entry in entries:
        for audio in entry['audio']:
            if assets[audio['id']]['bytes'] != audio['bytes'] or assets[audio['id']]['contentType'] != CONTENT_TYPES['.' + audio['format']]:
                raise ValueError('Audio reference size or content type differs from the verified original file')
        if any(audio['format'] == 'mp3' for audio in entry['audio']):
            if not any(audio['id'] == entry['preferredAudioId'] and audio['format'] == 'mp3' for audio in entry['audio']):
                raise ValueError('An available associated MP3 must be preferred for playback')
    if not all(entry['preferredAudioId'] is None or entry['preferredAudioId'] in {audio['id'] for audio in entry['audio']} for entry in entries):
        raise ValueError('Preferred audio is not an associated recording')
    entries_by_id = {entry['id']: entry for entry in entries}
    ambiguity_ids = ['archive-011119', 'local-0extra-82-supp-011119d', 'local-0wav-011119d']
    if entries_by_id[ambiguity_ids[0]]['audio'] or entries_by_id[ambiguity_ids[1]]['preferredAudioId'] == entries_by_id[ambiguity_ids[2]]['preferredAudioId']:
        raise ValueError('The orphan or distinct 011119d audio associations changed')
    if entries_by_id['local-0wav-011119d']['slug'] != '011119d' or entries_by_id['local-0extra-82-supp-011119d']['slug'] != '011119d-82-supp':
        raise SystemExit('Approved 011119d slug resolution changed')
    if previous_data:
        for prev_entry, curr_entry in zip(previous_data['entries'], entries):
            default_tx = entry_default_transcript(curr_entry)
            ignore_guide = default_tx.get('generation') == 'v2'
            if preserved_entry_content(prev_entry, ignore_guide=ignore_guide) != preserved_entry_content(curr_entry, ignore_guide=ignore_guide):
                raise ValueError('Source, transcript, guide or audio-association content changed beyond hosting availability')
    document_ids = {document['id'] for document in documents}
    if document_ids & EXCLUDED_PERSONAL_DOCUMENTS.keys() or removed_assets.keys() & assets.keys():
        raise ValueError('A removed personal document is still in the reader payload')
    for basename in EXCLUDED_PERSONAL_DOCUMENTS.values():
        if basename in serialized:
            raise ValueError('A reference to a removed personal document remains')
    reader_document_text = '\n\n'.join(document['markdown'] for document in documents)
    if re.search(r'audio (?:is |isn.t )?not hosted|audio is unavailable|audio isn.t hosted', reader_document_text, re.I):
        raise ValueError('Obsolete audio-hosting description remains in reader documents')
    if any(p.search(reader_document_text) for p in FORBIDDEN_DOCUMENT_PATTERNS):
        raise ValueError('A forbidden private pattern remains in the document layer')
    removed_paragraphs_checked = 0
    for removed_document in excluded_previous_documents:
        for paragraph in re.split(r'\n\s*\n', removed_document['markdown']):
            if len(paragraph.strip()) >= 120:
                removed_paragraphs_checked += 1
                if paragraph.strip() in reader_document_text:
                    raise ValueError(f'A paragraph from removed personal document {removed_document["id"]} remains in the document layer')
    for document in documents:
        for match in LINK_RE.finditer(document['markdown']):
            href = match.group(2).strip('<>')
            if not validate_reader_document_href(href, entry_ids=ids, document_ids=document_ids, asset_ids=assets.keys()):
                raise ValueError(f'Unresolved reader-document link in {document["id"]}')
    # Every text asset that will be downloadable must also avoid machine paths.
    for asset in pending.values():
        if asset['contentType'].startswith('text/') or asset['contentType'] == 'application/json':
            text = Path(asset['localPath']).read_text(encoding='utf-8')
            if '/Users/' in text or 'file://' in text:
                raise ValueError(f'Local path in downloadable text asset: {asset["name"]}')

    catalog_path = output / 'archive.json'
    entries_digest = hashlib.sha256(json.dumps(entries, ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    preserved_entries_digest = hashlib.sha256(json.dumps([preserved_entry_content(entry) for entry in entries], ensure_ascii=False, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
    v1_and_source_segments = sum(
        len(t['passages'])
        for entry in entries
        for t in entry['transcripts']
        if t.get('generation') != 'v2'
    )
    if v1_and_source_segments != 199950:
        raise ValueError('Transcript-segment count changed')
    atomic_json(catalog_path, data)
    catalog_sha, catalog_bytes = hash_file(catalog_path)
    upload_plan = {'version': 1, 'generatedAt': generated_at, 'catalog': {'localPath': str(catalog_path), 'pathname': args.catalog_pathname, 'contentType': 'application/json', 'bytes': catalog_bytes, 'sha256': catalog_sha}, 'assets': list(pending.values())}
    atomic_json(output / 'upload-plan.json', upload_plan)
    changed_documents = {item['id']: item for item in prior_removals.get('retainedDocumentAssetsToReplace', [])}
    if previous_data:
        previous_assets = previous_data['assets']
        for document in documents:
            for reference in document['assets']:
                identifier = reference['id']
                if identifier in previous_assets and previous_assets[identifier]['sha256'] != assets[identifier]['sha256']:
                    changed_documents[identifier] = {'documentId': document['id'], 'id': identifier, **assets[identifier]}
    atomic_json(removed_assets_path, {'generatedAt': generated_at, 'removedDocumentIds': sorted(EXCLUDED_PERSONAL_DOCUMENTS), 'removedAssets': list(removed_assets.values()), 'retainedDocumentAssetsToReplace': list(changed_documents.values()), 'catalogToReplace': {'pathname': upload_plan['catalog']['pathname'], 'sha256': catalog_sha, 'bytes': catalog_bytes}, 'remoteDeletionPerformed': False})
    report = {
        'generatedAt': generated_at, 'sourceUnits': len(entries), 'transcriptCount': sum(len(entry['transcripts']) for entry in entries), 'v2TranscriptCount': len(v2_records), 'allSessionsHaveDefaultAndOriginalTranscript': all(len(entry['transcripts']) == 1 and entry['defaultTranscriptId'] == entry['originalTranscriptId'] == entry['transcripts'][0]['id'] for entry in entries), 'audio': len(audio_ids), 'canonicalTranscriptAssets': len(source_ids),
        'documents': len(documents), 'rawResearchAssets': 0, 'externalResearchReferences': len(research_references), 'noResearchPdfOrOcrMirrorsAssertionPassed': True, 'sanitizedDocumentAssets': len(DOCS), 'totalAssetCount': len(assets),
        'originCounts': dict(Counter(entry_default_transcript(entry)['transcriptOrigin'] for entry in entries)), 'moments': sum(len(entry['moments']) for entry in entries),
        'transcriptSegments': sum(len(t['passages']) for entry in entries for t in entry['transcripts']), 'catalogBytes': catalog_bytes, 'assetBytes': sum(asset['bytes'] for asset in assets.values()),
        'checksumsComparedWithPriorBaseline': len(expected_hashes), 'canonicalTranscriptChecksumsCompared': len(source_ids), 'allCanonicalTranscriptHashesMatch': True,
        'audioChecksumsComparedWithDownloadBaseline': len(audio_ids), 'allCanonicalAudioHashesMatch': True, 'allCanonicalAudioAndTranscriptHashesMatch': True,
        'audioReferences': len(audio_ids), 'hostedAudioAssets': len(hosted_audio_ids), 'allAudioHostedAssertionPassed': True, 'audioRehashedThisBuild': True,
        'audioBytes': sum(assets[identifier]['bytes'] for identifier in hosted_audio_ids), 'audioFormatCounts': dict(Counter(item['format'] for item in inventory['audio'])),
        'audioReferencesResolveToAssetAllowlist': True, 'originalAudioTranscodedOrModified': False, 'associatedMp3PreferredWhenAvailable': True,
        'ambiguousAudioAssociationsPreserved': [{'entryId': identifier, 'sourceName': entry_default_transcript(entries_by_id[identifier])['sourceName'], 'preferredAudioId': entries_by_id[identifier]['preferredAudioId'], 'audioIds': [item['id'] for item in entries_by_id[identifier]['audio']]} for identifier in ambiguity_ids],
        'priorAudioIntegrityRecord': prior_audio_record.name if prior_audio_record.exists() else None,
        'allAssetsFreshlyHashed': True, 'missingAssets': [], 'localAbsolutePathsInReaderContent': 0, 'operationalMetadataInReaderContent': False,
        'allTranscriptUtteranceCountsPreserved': True, 'transcriptCoverageChecks': transcript_coverage_checks,
        'readerDocumentLinksVerified': True, 'downloadableTextHasNoLocalAbsolutePaths': True,
        'externalDocumentLinksRestrictedToOfficialHosts': True, 'visibleCorpusAcknowledgmentIncluded': True,
        'entryContentSha256': entries_digest, 'entryContentUnchangedFromPreviousBuild': previous_entries_digest == entries_digest if previous_entries_digest else None,
        'sourceGuideAndAssociationContentSha256': preserved_entries_digest, 'sourceGuideAndAssociationContentUnchangedExceptHostingAvailability': True if previous_data else None,
        'transcriptsUnchangedFromPreviousBuild': True if previous_data else None,
        'excludedPersonalDocumentIds': sorted(EXCLUDED_PERSONAL_DOCUMENTS), 'excludedPersonalDocumentAssetsPresent': 0,
        'excludedDocumentReferencesAbsent': True, 'readerDocumentsPassForbiddenPatternCheck': True,
        'removedPersonalDocumentParagraphsChecked': removed_paragraphs_checked, 'removedPersonalDocumentParagraphsInRetainedDocuments': 0,
        'removedGeneratedPersonalDocumentCopies': removed_generated_copies, 'personalDocumentRemovalManifest': removed_assets_path.name,
        'retainedDocumentAssetPathnamesToReplace': [asset['pathname'] for asset in changed_documents.values()],
        'linkRewrites': dict(rewritten_link_counts), 'unshippedLocalAuditLinksRenderedAsText': dropped_local_links,
        'onlySourceKnownDates': True, 'datesNeverInferred': True, 'sourceAgeAndInferredAgeStoredSeparately': True,
        'uniqueSessionSlugs': len(slugs), 'allSessionSlugsUnique': len(slugs) == len(entries),
        'sourceAgeSessions': source_age_sessions, 'sourceAgesMatchedFilenameStem': source_age_stem_matches,
        'allSourceAgesMatchFilenameStem': source_age_stem_matches == source_age_sessions,
        'inferredAgeSessions': inferred_age_sessions, 'sessionsWithoutAnyAge': sessions_without_age,
        'sessionsWithAgeTotal': source_age_sessions + inferred_age_sessions,
        'originalSourcesModified': False, 'uploadsPerformed': False,
        'limitations': ['Original audio is hosted without transcoding; transcript timestamps remain navigation aids rather than independently verified alignments.', 'Audio content, speech recognition and timing were not independently reviewed by listening.', 'Unknown-author archive notes and local AI editorial comments remain visibly distinguished in the existing readable transcript text.', 'Sessions without a CHAT source age carry a separately stored inferred age parsed from their six-digit filename stem (validated against all 78 archived research transcripts with source ages); calendar dates are never inferred.', 'All original audio hashes were freshly verified against the saved download baseline in this build.'],
    }
    atomic_json(output / 'import-report.json', report)
    print(json.dumps({key: report[key] for key in ['sourceUnits', 'transcriptCount', 'allSessionsHaveDefaultAndOriginalTranscript', 'uniqueSessionSlugs', 'allSessionSlugsUnique', 'audioReferences', 'hostedAudioAssets', 'audioBytes', 'canonicalTranscriptAssets', 'documents', 'totalAssetCount', 'moments', 'transcriptSegments', 'catalogBytes', 'sourceAgeSessions', 'sourceAgesMatchedFilenameStem', 'allSourceAgesMatchFilenameStem', 'inferredAgeSessions', 'sessionsWithoutAnyAge', 'sessionsWithAgeTotal', 'checksumsComparedWithPriorBaseline', 'allCanonicalAudioAndTranscriptHashesMatch', 'sourceGuideAndAssociationContentUnchangedExceptHostingAvailability', 'missingAssets']}, indent=2))


if __name__ == '__main__':
    main()
