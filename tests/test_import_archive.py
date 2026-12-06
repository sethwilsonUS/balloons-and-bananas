#!/usr/bin/env python3
"""Unit tests for filename-inferred age logic in scripts/import-archive.py."""
from __future__ import annotations

import importlib.util
from pathlib import Path
import unittest


IMPORTER_PATH = Path(__file__).resolve().parent.parent / 'scripts' / 'import-archive.py'
SPEC = importlib.util.spec_from_file_location('import_archive', IMPORTER_PATH)
assert SPEC and SPEC.loader
IMPORTER = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(IMPORTER)


class InferredAgeImporterTests(unittest.TestCase):
    def test_valid_stems_parse_to_chat_age(self) -> None:
        cases = {
            '010626': '1;06.26',
            '020319b': '2;03.19',
            '020319B': '2;03.19',
            '010600': '1;06.00',
            '000000': '0;00.00',
            '001131a': '0;11.31',
            '041130z': '4;11.30',
        }
        for stem, expected in cases.items():
            with self.subTest(stem=stem):
                self.assertEqual(IMPORTER.infer_age_from_stem(stem), expected)

    def test_invalid_stems_are_rejected(self) -> None:
        invalid_stems = [
            '',
            '01062',
            '0106260',
            '010626ab',
            '010626-a',
            '011201',
            '011201a',
            '010632',
            '010699',
            '010626\n',
            ' 010626',
            'notes',
            '010626é',
            '٠١٠٦٢٦',
        ]
        for stem in invalid_stems:
            with self.subTest(stem=stem):
                self.assertIsNone(IMPORTER.infer_age_from_stem(stem))

    def test_source_age_and_inferred_age_remain_separate(self) -> None:
        ages, inferred, matched = IMPORTER.resolve_session_ages('transcripts/010626.cha', ['1;06.26'], 'archive/010626')
        self.assertEqual(ages, ['1;06.26'])
        self.assertIsNone(inferred)
        self.assertTrue(matched)

        ages2, inferred2, matched2 = IMPORTER.resolve_session_ages('transcripts-ai/0extra/83/020319b.json', [], 'local/020319b')
        self.assertEqual(ages2, [])
        self.assertEqual(inferred2, '2;03.19')
        self.assertFalse(matched2)

        ages3, inferred3, matched3 = IMPORTER.resolve_session_ages('transcripts-ai/notes.json', [], 'local/notes')
        self.assertEqual(ages3, [])
        self.assertIsNone(inferred3)
        self.assertFalse(matched3)

    def test_mismatched_source_age_fails_hard(self) -> None:
        with self.assertRaises(SystemExit) as ctx:
            IMPORTER.resolve_session_ages('transcripts/010627.cha', ['1;06.26'], 'archive/010627')
        self.assertIn('Source age mismatch', str(ctx.exception))

        with self.assertRaises(SystemExit) as ctx2:
            IMPORTER.resolve_session_ages('transcripts/010626a.cha', ['1;06'], 'archive/010626a')
        self.assertIn('Source age mismatch', str(ctx2.exception))

    def test_age_limits_describe_inferred_ages_and_never_infer_dates(self) -> None:
        local_limits = IMPORTER.build_age_limits('local_ai_draft', [], '2;03.19')
        self.assertEqual(len(local_limits), 1)
        self.assertIn('inferred from the filename stem', local_limits[0])
        self.assertIn('78 archived research transcripts', local_limits[0])
        self.assertIn('calendar dates are never inferred', local_limits[0].lower())

        tb_limits = IMPORTER.build_age_limits('talkbank_ai_draft', [], '2;01.03')
        self.assertEqual(len(tb_limits), 1)
        self.assertIn('inferred from the filename stem', tb_limits[0])
        self.assertIn('calendar dates are never inferred', tb_limits[0].lower())

        source_limits = IMPORTER.build_age_limits('archived_research', ['1983-01-15'], None)
        self.assertEqual(source_limits, [])

    def test_web_reading_context_keeps_listening_copy_anchors_and_explains_inferred_ages(self) -> None:
        ctx = IMPORTER.WEB_READING_CONTEXT
        self.assertIn('78 archived research transcripts', ctx)
        self.assertIn('(inferred from filename)', ctx)
        self.assertIn('Dates are never inferred', ctx)
        self.assertNotIn('/?document=', ctx)
        self.assertIn('](/research/annotation-provenance)', ctx)
        self.assertIn('](/research/transcript-associations)', ctx)
        self.assertIn('](/research/transcript-coverage-explanation)', ctx)
        self.assertIn('](/research/research)', ctx)
        # Preserve exact anchor phrases expected by scripts/add-listening-copies.mjs.
        self.assertIn('Associated audio is available for playback and download in its original file format. MP3 is the preferred playback format where the entry has one;', ctx)
        self.assertIn('Audio files are provided without transcoding or editing.', ctx)


class ResearchDocumentLinkImporterTests(unittest.TestCase):
    def test_rewrite_document_markdown_emits_research_routes_for_internal_documents(self) -> None:
        library = Path('/tmp/fake-library')
        workspace = Path('/tmp/fake-workspace')
        source = library / 'research' / 'SOURCES.md'
        quality = (library / 'research' / 'SOURCE-QUALITY.md').resolve()
        methods = (workspace / 'outputs' / 'methods.md').resolve()

        markdown = (
            'See [quality notes](SOURCE-QUALITY.md), '
            '[quality details](SOURCE-QUALITY.md#notes), '
            'and [methods](../../fake-workspace/outputs/methods.md).'
        )
        counts = IMPORTER.Counter()
        rewritten = IMPORTER.rewrite_document_markdown(
            markdown,
            source,
            library=library,
            workspace=workspace,
            paths_to_external={},
            paths_to_entries={},
            paths_to_assets={},
            paths_to_documents={
                str(quality): 'research-source-quality',
                str(methods): 'methods-and-audit',
            },
            rewritten_link_counts=counts,
        )
        self.assertIn('[quality notes](/research/research-source-quality)', rewritten)
        self.assertIn('[quality details](/research/research-source-quality#notes)', rewritten)
        self.assertIn('[methods](/research/methods-and-audit)', rewritten)
        self.assertNotIn('/?document=', rewritten)
        self.assertEqual(counts['document'], 3)

    def test_validate_reader_document_href_accepts_research_routes_and_rejects_legacy_document_links(self) -> None:
        entry_ids = {'archive-010626'}
        document_ids = {'research', 'annotation-provenance', 'research-source-quality'}
        asset_ids = {'a' * 32}

        for valid_href in [
            '/research',
            '/research/research',
            '/research/annotation-provenance',
            '/research/research-source-quality#section-1',
            '/about',
            '/about#inferred-ages',
            '/?entry=archive-010626',
            f'/api/assets/{"a" * 32}',
            '#local-anchor',
            'https://doi.org/10.21415/T5NS4D',
        ]:
            with self.subTest(valid_href=valid_href):
                self.assertTrue(
                    IMPORTER.validate_reader_document_href(
                        valid_href,
                        entry_ids=entry_ids,
                        document_ids=document_ids,
                        asset_ids=asset_ids,
                    )
                )

        for invalid_href in [
            '/?document=research',
            '/?document=annotation-provenance',
            '/research/',
            '/research/unknown-doc',
            '/research/research/extra',
            '/research/research?foo=bar',
            '/?entry=unknown-entry',
            'https://untrusted.example.invalid/doc',
        ]:
            with self.subTest(invalid_href=invalid_href):
                self.assertFalse(
                    IMPORTER.validate_reader_document_href(
                        invalid_href,
                        entry_ids=entry_ids,
                        document_ids=document_ids,
                        asset_ids=asset_ids,
                    )
                )


class SessionSlugImporterTests(unittest.TestCase):
    def test_slug_uses_lowercase_filename_stem(self) -> None:
        self.assertEqual(IMPORTER.session_slug('transcripts/010626.cha'), '010626')
        self.assertEqual(IMPORTER.session_slug('transcripts-ai/0extra/83/020319B.json'), '020319b')
        self.assertEqual(IMPORTER.session_slug('010815.cha'), '010815')

    def test_approved_011119d_collision_resolution(self) -> None:
        units = [
            {'unit_id': 'local/0wav/011119d', 'canonical_source': 'transcripts-ai/0wav/011119d.json'},
            {'unit_id': 'local/0extra/82-supp/011119d', 'canonical_source': 'transcripts-ai/0extra/82-supp/011119d.json'},
            {'unit_id': 'archive/010626', 'canonical_source': 'transcripts/010626.cha'},
        ]
        resolved = IMPORTER.resolve_session_slugs(units)
        self.assertEqual(resolved['local/0wav/011119d'], '011119d')
        self.assertEqual(resolved['local/0extra/82-supp/011119d'], '011119d-82-supp')
        self.assertEqual(resolved['archive/010626'], '010626')

    def test_any_other_slug_collision_fails_hard(self) -> None:
        with self.assertRaises(SystemExit) as ctx:
            IMPORTER.resolve_session_slugs([
                {'unit_id': 'archive/010626', 'canonical_source': 'transcripts/010626.cha'},
                {'unit_id': 'local/0wav/010626', 'canonical_source': 'transcripts-ai/0wav/010626.json'},
            ])
        self.assertIn('Session slug collision', str(ctx.exception))

        # Case-insensitive stem collision fails hard.
        with self.assertRaises(SystemExit) as ctx_case:
            IMPORTER.resolve_session_slugs([
                {'unit_id': 'local/a', 'canonical_source': 'transcripts-ai/0wav/020319a.json'},
                {'unit_id': 'local/b', 'canonical_source': 'transcripts-ai/0extra/83/020319A.json'},
            ])
        self.assertIn('Session slug collision', str(ctx_case.exception))

        # A third 011119d outside the two approved folders also fails hard.
        with self.assertRaises(SystemExit) as ctx_third:
            IMPORTER.resolve_session_slugs([
                {'unit_id': 'local/0wav/011119d', 'canonical_source': 'transcripts-ai/0wav/011119d.json'},
                {'unit_id': 'local/0extra/82-supp/011119d', 'canonical_source': 'transcripts-ai/0extra/82-supp/011119d.json'},
                {'unit_id': 'local/0extra/83/011119d', 'canonical_source': 'transcripts-ai/0extra/83/011119d.json'},
            ])
        self.assertIn('Session slug collision', str(ctx_third.exception))

    def test_invalid_slug_stem_fails_hard(self) -> None:
        for bad in ['', 'transcripts/bad stem.cha', 'transcripts/foo_bar.cha', 'transcripts/---.cha']:
            with self.subTest(source=bad):
                with self.assertRaises(SystemExit):
                    IMPORTER.session_slug(bad)

    def test_preserved_entry_content_ignores_slug_and_legacy_id(self) -> None:
        old_entry = {
            'id': 'archive-010626',
            'sourceName': 'transcripts/010626.cha',
            'audio': [{'id': 'a1', 'available': True}],
            'limits': [],
        }
        new_entry = {
            **old_entry,
            'slug': '010626',
            'legacyId': 'archive-010626',
            'inferredAge': None,
        }
        self.assertEqual(IMPORTER.preserved_entry_content(old_entry), IMPORTER.preserved_entry_content(new_entry))


class MultiTranscriptImporterTests(unittest.TestCase):
    def test_build_session_transcript_sets_origin_generation_and_role_defaults(self) -> None:
        archived = IMPORTER.build_session_transcript(
            'archived_research',
            source_name='transcripts/010626.cha',
            sources=[{'id': 's1', 'name': '010626.cha', 'format': 'cha', 'label': 'Archived'}],
            passages=[{'text': 'hello .', 'speaker': 'CHI'}],
            source_sha256='a' * 64,
        )
        self.assertEqual(archived['id'], 'archived-research')
        self.assertEqual(archived['transcriptOrigin'], 'archived_research')
        self.assertIsNone(archived['generation'])
        self.assertEqual(archived['role'], 'source')

        talkbank = IMPORTER.build_session_transcript(
            'talkbank_ai_draft',
            source_name='transcripts-tb/020110.cha',
            sources=[],
            passages=[{'text': 'hello .', 'speaker': 'PAR0'}],
            source_sha256='b' * 64,
        )
        self.assertEqual(talkbank['id'], 'talkbank-ai')
        self.assertEqual(talkbank['transcriptOrigin'], 'talkbank_ai_draft')
        self.assertIsNone(talkbank['generation'])
        self.assertEqual(talkbank['role'], 'source')

        local_v1 = IMPORTER.build_session_transcript(
            'local_ai_draft',
            source_name='transcripts-ai/020604.json',
            sources=[],
            passages=[{'text': 'hello .'}],
            source_sha256='c' * 64,
        )
        self.assertEqual(local_v1['id'], 'v1')
        self.assertEqual(local_v1['transcriptOrigin'], 'local_ai_draft')
        self.assertEqual(local_v1['generation'], 'v1')
        self.assertEqual(local_v1['role'], 'primary')

        with self.assertRaises(ValueError):
            IMPORTER.build_session_transcript(
                'archived_research',
                source_name='transcripts/010626.cha',
                sources=[],
                passages=[{'text': 'hello .'}],
                source_sha256='a' * 64,
                generation='v1',
            )
        with self.assertRaises(ValueError):
            IMPORTER.build_session_transcript(
                'local_ai_draft',
                source_name='transcripts-ai/020604.json',
                sources=[],
                passages=[{'text': 'hello .'}],
                source_sha256='c' * 64,
                generation='',
            )

    def test_multiple_transcripts_on_one_session_do_not_collide_while_distinct_sessions_still_fail(self) -> None:
        units = [
            {'session_id': 'session-020604', 'unit_id': 'local/020604/v1', 'canonical_source': 'transcripts-ai/020604.json'},
            {'session_id': 'session-020604', 'unit_id': 'local/020604/v2', 'canonical_source': 'transcripts-v2/020604.cha'},
            {'session_id': 'session-010626', 'unit_id': 'archive/010626', 'canonical_source': 'transcripts/010626.cha'},
        ]
        resolved = IMPORTER.resolve_session_slugs(units)
        self.assertEqual(resolved['local/020604/v1'], '020604')
        self.assertEqual(resolved['local/020604/v2'], '020604')
        self.assertEqual(resolved['archive/010626'], '010626')

        groups = IMPORTER.group_source_units_by_session(units)
        self.assertEqual(len(groups), 2)
        self.assertEqual(len(groups[0][1]), 2)
        self.assertEqual(len(groups[1][1]), 1)

        with self.assertRaises(SystemExit) as ctx:
            IMPORTER.resolve_session_slugs([
                {'session_id': 'session-a', 'unit_id': 'u1', 'canonical_source': 'transcripts/020604.cha'},
                {'session_id': 'session-b', 'unit_id': 'u2', 'canonical_source': 'transcripts-ai/020604.json'},
            ])
        self.assertIn('Session slug collision', str(ctx.exception))

    def test_assemble_session_entries_groups_shared_session_id_without_collision(self) -> None:
        units = [
            {'session_id': 'local-020604', 'unit_id': 'local/020604/v1', 'canonical_source': 'transcripts-ai/020604.json', 'is_original': True},
            {'session_id': 'local-020604', 'unit_id': 'local/020604/v2', 'canonical_source': 'transcripts-v2/020604.cha'},
        ]
        slugs = IMPORTER.resolve_session_slugs(units)
        v1 = IMPORTER.build_session_transcript(
            'local_ai_draft',
            source_name='transcripts-ai/020604.json',
            sources=[],
            passages=[{'text': 'v1 draft'}],
            source_sha256='1' * 64,
        )
        v2 = IMPORTER.build_session_transcript(
            'local_ai_draft',
            transcript_id='v2-primary',
            generation='v2',
            role='primary',
            source_name='transcripts-v2/020604.cha',
            sources=[],
            passages=[{'text': 'v2 primary'}],
            source_sha256='2' * 64,
        )
        base = {
            'id': 'local-020604-v1', 'slug': slugs['local/020604/v1'], 'legacyId': 'local-020604-v1',
            'title': 'Synthetic', 'overview': 'Overview', 'topics': [], 'dates': [], 'ages': [],
            'inferredAge': '2;06.04', 'audio': [], 'preferredAudioId': None,
            'moments': [], 'limits': [], 'association': 'Synthetic',
        }
        entries = IMPORTER.assemble_session_entries([
            (units[0], base, v1),
            ({**units[1], 'v2_promote_eligible': True}, {**base, 'id': 'local-020604-v2', 'slug': slugs['local/020604/v2']}, v2),
        ])
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]['slug'], '020604')
        self.assertEqual(len(entries[0]['transcripts']), 2)
        self.assertEqual(entries[0]['originalTranscriptId'], 'v1')
        self.assertEqual(entries[0]['defaultTranscriptId'], 'v2-primary')

    def test_session_slug_always_derives_from_original_unit_even_when_newer_transcript_appears_first(self) -> None:
        units = [
            {'session_id': 'local-020604', 'unit_id': 'local/020604/v2', 'canonical_source': 'transcripts-v2/020604-v2.cha'},
            {'session_id': 'local-020604', 'unit_id': 'local/020604/v1', 'canonical_source': 'transcripts-ai/020604.json', 'is_original': True},
        ]
        slugs = IMPORTER.resolve_session_slugs(units)
        self.assertEqual(slugs['local/020604/v2'], '020604')
        self.assertEqual(slugs['local/020604/v1'], '020604')

        v1 = IMPORTER.build_session_transcript(
            'local_ai_draft',
            source_name='transcripts-ai/020604.json',
            sources=[],
            passages=[{'text': 'v1 draft'}],
            source_sha256='1' * 64,
        )
        v2 = IMPORTER.build_session_transcript(
            'local_ai_draft',
            transcript_id='v2-primary',
            generation='v2',
            role='primary',
            source_name='transcripts-v2/020604-v2.cha',
            sources=[],
            passages=[{'text': 'v2 primary'}],
            source_sha256='2' * 64,
        )
        base = {
            'id': 'local-020604', 'slug': slugs['local/020604/v2'], 'legacyId': 'local-020604',
            'title': 'Synthetic', 'overview': 'Overview', 'topics': [], 'dates': [], 'ages': [],
            'inferredAge': '2;06.04', 'audio': [], 'preferredAudioId': None,
            'moments': [], 'limits': [], 'association': 'Synthetic',
        }
        entries = IMPORTER.assemble_session_entries([
            ({**units[0], 'v2_promote_eligible': True}, {**base, 'slug': slugs['local/020604/v2']}, v2),
            (units[1], {**base, 'slug': slugs['local/020604/v1']}, v1),
        ])
        self.assertEqual(entries[0]['slug'], '020604')
        self.assertEqual(entries[0]['originalTranscriptId'], 'v1')
        self.assertEqual(entries[0]['defaultTranscriptId'], 'v2-primary')

        with self.assertRaises(SystemExit) as ctx_multi:
            IMPORTER.resolve_session_slugs([
                {'session_id': 'dup-orig', 'unit_id': 'u1', 'canonical_source': 'transcripts-ai/020604.json', 'is_original': True},
                {'session_id': 'dup-orig', 'unit_id': 'u2', 'canonical_source': 'transcripts-v2/020604-v2.cha', 'is_original': True},
            ])
        self.assertIn('multiple transcripts as original', str(ctx_multi.exception))

    def test_validate_session_transcripts_enforces_pointers_roles_generations_and_unique_ids(self) -> None:
        archived = IMPORTER.build_session_transcript(
            'archived_research',
            source_name='010626.cha',
            sources=[],
            passages=[{'text': 'hi', 'speaker': 'CHI'}],
            source_sha256='0' * 64,
        )
        v1 = IMPORTER.build_session_transcript(
            'local_ai_draft',
            source_name='020604-v1.json',
            sources=[],
            passages=[{'text': 'v1'}],
            source_sha256='1' * 64,
        )
        v2 = IMPORTER.build_session_transcript(
            'local_ai_draft',
            transcript_id='v2-primary',
            generation='v2',
            role='primary',
            source_name='020604-v2.cha',
            sources=[],
            passages=[{'text': 'v2'}],
            source_sha256='2' * 64,
        )
        v2_cmp = IMPORTER.build_session_transcript(
            'local_ai_draft',
            transcript_id='v2-comparison',
            generation='v2',
            role='comparison',
            source_name='020604-v2-cmp.cha',
            sources=[],
            passages=[{'text': 'v2 cmp'}],
            source_sha256='3' * 64,
        )
        v2_eval = IMPORTER.build_session_transcript(
            'local_ai_draft',
            transcript_id='v2-eval',
            generation='v2',
            role='evaluation',
            source_name='010626-eval.cha',
            sources=[],
            passages=[{'text': 'eval'}],
            source_sha256='4' * 64,
        )
        IMPORTER.validate_session_transcripts({
            'id': 's1',
            'transcripts': [v1, v2],
            'defaultTranscriptId': 'v2-primary',
            'originalTranscriptId': 'v1',
        })

        for bad in [
            {'id': 's1', 'transcripts': [], 'defaultTranscriptId': 'v1', 'originalTranscriptId': 'v1'},
            {'id': 's1', 'transcripts': [v1, v1], 'defaultTranscriptId': 'v1', 'originalTranscriptId': 'v1'},
            {'id': 's1', 'transcripts': [v1], 'defaultTranscriptId': 'missing', 'originalTranscriptId': 'v1'},
            {'id': 's1', 'transcripts': [v1], 'defaultTranscriptId': 'v1', 'originalTranscriptId': 'missing'},
            {'id': 's1', 'transcripts': [v2_cmp], 'defaultTranscriptId': 'v2-comparison', 'originalTranscriptId': 'v2-comparison'},
            {'id': 's1', 'transcripts': [archived, v2_eval], 'defaultTranscriptId': 'v2-eval', 'originalTranscriptId': 'archived-research'},
            {'id': 's1', 'transcripts': [archived, v2], 'defaultTranscriptId': 'v2-primary', 'originalTranscriptId': 'archived-research'},
            {'id': 's1', 'transcripts': [{**archived, 'generation': 'v1'}], 'defaultTranscriptId': 'archived-research', 'originalTranscriptId': 'archived-research'},
            {'id': 's1', 'transcripts': [{**v1, 'generation': None}], 'defaultTranscriptId': 'v1', 'originalTranscriptId': 'v1'},
        ]:
            with self.subTest(bad=bad):
                with self.assertRaises(SystemExit):
                    IMPORTER.validate_session_transcripts(bad)

    def test_preserved_entry_content_matches_legacy_v1_and_single_transcript_adr0006(self) -> None:
        legacy_entry = {
            'id': 'archive-010626',
            'slug': '010626',
            'legacyId': 'archive-010626',
            'sourceName': 'transcripts/010626.cha',
            'title': 'Sample',
            'overview': 'Overview',
            'origin': 'archived_research',
            'topics': ['Play'],
            'dates': ['1983-01-01'],
            'ages': ['1;06.26'],
            'inferredAge': None,
            'audio': [{'id': 'a1', 'available': True}],
            'preferredAudioId': 'a1',
            'sources': [{'id': 's1', 'name': '010626.cha', 'format': 'cha', 'label': 'Archived'}],
            'moments': [],
            'limits': [],
            'transcript': [{'text': 'hi .', 'speaker': 'CHI'}],
            'sourceSha256': 'a' * 64,
            'association': 'Matched',
        }
        transcript = IMPORTER.build_session_transcript(
            'archived_research',
            source_name='transcripts/010626.cha',
            sources=legacy_entry['sources'],
            passages=legacy_entry['transcript'],
            source_sha256=legacy_entry['sourceSha256'],
        )
        adr0006_entry = {
            'id': 'archive-010626',
            'slug': '010626',
            'legacyId': 'archive-010626',
            'title': 'Sample',
            'overview': 'Overview',
            'topics': ['Play'],
            'dates': ['1983-01-01'],
            'ages': ['1;06.26'],
            'inferredAge': None,
            'audio': [{'id': 'a1', 'available': True}],
            'preferredAudioId': 'a1',
            'moments': [],
            'limits': [],
            'association': 'Matched',
            'transcripts': [transcript],
            'defaultTranscriptId': transcript['id'],
            'originalTranscriptId': transcript['id'],
        }
        self.assertEqual(
            IMPORTER.preserved_entry_content(legacy_entry),
            IMPORTER.preserved_entry_content(adr0006_entry),
        )


class V2ContractImporterTests(unittest.TestCase):
    def _write_triple(
        self,
        base_dir: Path,
        *,
        role: str = 'primary',
        stem: str = '010514',
        rel_stem: str = '0wav/010514',
        inferred_age: str | None = '1;05.14',
        inside_range: bool = True,
        model_kind: str = 'fine_tuned',
        utt_code: str = 'AIC',
        utt_label: str = 'Child',
        utt_readable: str = 'Child (AI label)',
        is_default: bool | None = None,
        review_status: str = 'unreviewed_evaluated_ai',
        accuracy: dict | None = None,
        base_caveat: str | None = None,
        evaluation_exhibit: dict | None = None,
        extra_chat_line: str | None = None,
        corrupt_chat_sha: bool = False,
    ) -> tuple[Path, Path, Path]:
        import hashlib
        import json

        role_dir = base_dir / role
        chat_path = role_dir / f'{rel_stem}.cha'
        txt_path = role_dir / f'{rel_stem}.txt'
        json_path = role_dir / f'{rel_stem}.json'
        chat_path.parent.mkdir(parents=True, exist_ok=True)

        chat_lines = [
            '@UTF8',
            '@Begin',
            '@Languages:\teng',
            '@Participants:\tAIC Child_AI Target_Child , AIF Father_AI Father , AIO Other_AI Participant , AIU Unknown_AI Unidentified',
            f'@ID:\teng|sethlang-v2|AIC|{inferred_age or ""}||||Target_Child|||',
            '@ID:\teng|sethlang-v2|AIF|||||Father|||',
            '@ID:\teng|sethlang-v2|AIO|||||Participant|||',
            '@ID:\teng|sethlang-v2|AIU|||||Unidentified|||',
            f'@Media:\t{stem}, audio',
            f'*{utt_code}:\thold the red kite ! \x150_2500\x15',
        ]
        if extra_chat_line:
            chat_lines.append(extra_chat_line)
        chat_lines.append('@End')
        chat_text = '\n'.join(chat_lines) + '\n'
        chat_path.write_text(chat_text, encoding='utf-8')
        chat_sha = hashlib.sha256(chat_text.encode('utf-8')).hexdigest()

        txt_text = (
            f'The Seth Tapes — v2 Evaluated AI Reading Copy ({stem})\n'
            'TRANSCRIPT\n'
            f'[1] 00:00:00.000-00:00:02.500 | {utt_readable}: hold the red kite\n'
        )
        txt_path.write_text(txt_text, encoding='utf-8')
        txt_sha = hashlib.sha256(txt_text.encode('utf-8')).hexdigest()

        sidecar = {
            'schema_version': '1.0.0',
            'generation': 'v2',
            'transcript_origin': 'collection AI draft',
            'transcript_role': role,
            'review_status': review_status,
            'recording': {
                'stem': stem,
                'rel_path': f'audio/{rel_stem}.wav',
                'rel_stem': rel_stem,
                'input_sha256': 'a' * 64,
                'size_bytes': 1024,
                'duration_ms': 2500,
                'inferred_age': inferred_age,
                'inferred_age_source': 'filename_inferred',
                'inside_measured_age_range': inside_range,
                'measured_age_min': '1;03.27',
                'measured_age_max': '2;01.03',
                'accuracy_measured_at_age': inside_range,
            },
            'routing': {
                'selected_kind': model_kind,
                'primary_kind': 'fine_tuned' if inside_range else 'base',
                'router_status': 'synthetic_fixture',
                'candidate_id': 'c1',
                'hf_repo': 'openai/whisper-large-v3',
                'model_revision': 'rev-1',
                'adapter_revision': 'lora-v2' if model_kind == 'fine_tuned' else None,
                'reason': 'Synthetic test.',
            },
            'models': {
                'asr': {
                    'variant': model_kind,
                    'hf_repo': 'openai/whisper-large-v3',
                    'revision': 'rev-1',
                    'adapter_revision': 'lora-v2' if model_kind == 'fine_tuned' else None,
                },
            },
            'provenance': {
                'settings_hash': 'b' * 64,
                'run_commit_sha': '0000000',
                'outputs': {
                    'chat_rel_path': f'{role}/{rel_stem}.cha',
                    'chat_sha256': ('0' * 64) if corrupt_chat_sha else chat_sha,
                    'readable_rel_path': f'{role}/{rel_stem}.txt',
                    'readable_sha256': txt_sha,
                },
            },
            'disclosures': {
                'evaluated_ai_notice': 'EVALUATED AI TRANSCRIPT (collection AI draft, generation v2).',
                'age_range_disclosure': (
                    'Inside measured age range (1;03.27–2;01.03); unreviewed evaluated AI.'
                    if inside_range else 'Outside measured age range; accuracy not measured at this age.'
                ),
                'base_model_xxx_caveat': base_caveat,
                'word_timings_unmeasured': True,
                'word_timings_caveat': 'Word timings are unmeasured.',
            },
            'model_agreement': {
                'status': 'computed',
                'comparison_available': True,
                'comparison_kind': 'v2_base_vs_finetuned',
                'comparison_transcript_rel_path': 'comparison/0wav/010514.json',
                'word_agreement': 0.85,
                'character_agreement': 0.92,
                'utterance_count_ratio': 1.0,
                'note': 'Model agreement is a diagnostic of consistency, never evidence of accuracy.',
            },
            'per_session_metrics': {
                'accuracy': accuracy,
            },
            'evaluation_exhibit': evaluation_exhibit,
            'speaker_summary': {
                'total_utterances': 1,
                'counts': {'Child': 1, 'Father': 0, 'Other speaker': 0, 'Unknown speaker': 0},
                'unknown_abstention_rate': 0.0,
            },
            'utterances': [
                {
                    'passage_number': 1,
                    'start_ms': 0,
                    'end_ms': 2500,
                    'duration_ms': 2500,
                    'text': 'hold the red kite',
                    'terminator': '!',
                    'raw_asr_text': 'hold the red kite!',
                    'contains_xxx': False,
                    'contains_c': False,
                    'ai_speaker_label': utt_label,
                    'readable_speaker_label': utt_readable,
                    'chat_participant_code': utt_code,
                    'speaker_confidence': 0.96,
                    'speaker_probabilities': {'Child': 0.96, 'Father': 0.02, 'Other': 0.02},
                    'speaker_abstained': False,
                    'abstention_reason': None,
                    'overlap_ratio': 0.0,
                    'segment_source': 'synthetic',
                    'word_timings_unmeasured': True,
                    'word_timings': [{'word': 'hold', 'start_ms': 0, 'end_ms': 400, 'unmeasured': True}],
                },
            ],
        }
        if is_default is not None:
            sidecar['is_default'] = is_default
        json_path.write_text(json.dumps(sidecar, indent=2), encoding='utf-8')
        return chat_path, txt_path, json_path

    def test_web_reading_context_explains_v2_generations_gates_and_cloud_staging(self) -> None:
        ctx = IMPORTER.WEB_READING_CONTEXT
        self.assertIn('Generation v1', ctx)
        self.assertIn('generated locally', ctx)
        self.assertIn('Generation v2', ctx)
        self.assertIn('Google Colab GPUs', ctx)
        self.assertIn('1;03.27–2;01.03', ctx)
        self.assertIn('accuracy not measured at this age', ctx)
        self.assertIn('model agreement', ctx.lower())
        self.assertIn('evaluation transcripts', ctx.lower())

    def test_ingest_v2_triple_succeeds_and_strips_word_timings(self) -> None:
        import tempfile

        with tempfile.TemporaryDirectory() as tmp:
            v2_dir = Path(tmp) / 'transcripts-v2'
            acc = {
                'source_split': 'locked_test',
                'gate_report_path': 'tools/v2/reports/locked-test-gate-report.json',
                'wer': {'estimate': 0.14, 'ci_95': [0.11, 0.17]},
                'cer': {'estimate': 0.07, 'ci_95': [0.05, 0.09]},
                'speaker_precision': {
                    'Child': {'estimate': 0.96, 'ci_95': [0.94, 0.98]},
                    'Father': {'estimate': 0.95, 'ci_95': [0.93, 0.97]},
                },
                'utterance_timing_f1': {'estimate': 0.88, 'ci_95': [0.85, 0.91], 'tolerance_ms': 500},
            }
            self._write_triple(v2_dir, role='primary', accuracy=acc)
            self._write_triple(
                v2_dir,
                role='evaluation',
                stem='010922',
                rel_stem='0wav/010922',
                inferred_age='1;09.22',
                inside_range=True,
                accuracy=acc,
                evaluation_exhibit={
                    'is_evaluation_exhibit': True,
                    'never_default': True,
                    'locked_test_day': '010922',
                    'archived_transcript_path': 'transcripts/010922.cha',
                },
            )
            records = IMPORTER.discover_v2_records(
                Path(tmp),
                v2_dir=v2_dir,
                day_split={'stems': {'010922': {'split': 'locked_test', 'recording_day': '010922'}}},
            )
            self.assertEqual(len(records), 2)
            primary = next(r for r in records if r['role'] == 'primary')
            self.assertEqual(primary['passages'][0]['speaker'], 'Child · AI label')
            self.assertEqual(primary['passages'][0]['speakerKind'], 'ai')
            self.assertNotIn('word_timings', primary['passages'][0])
            self.assertEqual(primary['v2_metadata']['accuracy']['wer']['estimate'], 0.14)

    def test_ingest_v2_triple_refuses_default_evaluation_source_codes_and_contract_violations(self) -> None:
        import tempfile

        cases = [
            ('eval marked is_default=True', dict(
                role='evaluation', is_default=True,
                evaluation_exhibit={'is_evaluation_exhibit': True, 'never_default': True, 'locked_test_day': '010514', 'archived_transcript_path': 'transcripts/010514.cha'},
            )),
            ('source speaker CHI in sidecar', dict(utt_code='CHI', utt_label='CHI', utt_readable='Child (CHI)')),
            ('source speaker FAT in minimal CHAT', dict(extra_chat_line='*FAT:\thello . \x152500_3500\x15')),
            ('dependent %mor tier in minimal CHAT', dict(extra_chat_line='%mor:\tv|hold det:art|the n|kite .')),
            ('accuracy claimed outside measured range', dict(
                inferred_age='2;08.10', inside_range=False, model_kind='base',
                base_caveat='Base model cannot emit xxx.',
                accuracy={'source_split': 'locked_test', 'wer': {'estimate': 0.2, 'ci_95': [0.1, 0.3]}, 'cer': {'estimate': 0.1, 'ci_95': [0.05, 0.15]}, 'speaker_precision': {'Child': {'estimate': 0.9, 'ci_95': [0.85, 0.95]}, 'Father': {'estimate': 0.9, 'ci_95': [0.85, 0.95]}}, 'utterance_timing_f1': {'estimate': 0.8, 'ci_95': [0.75, 0.85], 'tolerance_ms': 500}},
            )),
            ('non-locked_test source_split rejected', dict(
                accuracy={'source_split': 'tune', 'wer': {'estimate': 0.2, 'ci_95': [0.1, 0.3]}, 'cer': {'estimate': 0.1, 'ci_95': [0.05, 0.15]}, 'speaker_precision': {'Child': {'estimate': 0.9, 'ci_95': [0.85, 0.95]}, 'Father': {'estimate': 0.9, 'ci_95': [0.85, 0.95]}}, 'utterance_timing_f1': {'estimate': 0.8, 'ci_95': [0.75, 0.85], 'tolerance_ms': 500}},
            )),
            ('base model missing xxx caveat', dict(inferred_age='2;08.10', inside_range=False, model_kind='base', base_caveat=None)),
            ('forbidden ADR 0004 review status', dict(review_status='verified')),
            ('chat sha256 mismatch', dict(corrupt_chat_sha=True)),
        ]
        for label, kwargs in cases:
            with self.subTest(case=label):
                with tempfile.TemporaryDirectory() as tmp:
                    v2_dir = Path(tmp) / 'transcripts-v2'
                    chat_p, txt_p, json_p = self._write_triple(v2_dir, **kwargs)
                    with self.assertRaises(SystemExit):
                        IMPORTER.ingest_v2_triple(
                            role=kwargs.get('role', 'primary'),
                            rel_stem='0wav/010514',
                            v2_rel_prefix='transcripts-v2',
                            chat_path=chat_p,
                            readable_path=txt_p,
                            sidecar_path=json_p,
                        )

    def test_v2_audit_guards_gates_sanitization_metrics_day_split_chat_sync_and_wer_above_one(self) -> None:
        import json
        import tempfile

        # 1. Ungated v2 stays non-default in assemble_session_entries (ADR 0012 / ADR 0015)
        v1 = IMPORTER.build_session_transcript(
            'local_ai_draft', source_name='010514.json', sources=[], passages=[{'text': 'v1'}], source_sha256='1' * 64,
        )
        v2 = IMPORTER.build_session_transcript(
            'local_ai_draft', transcript_id='v2-primary', generation='v2', role='primary',
            source_name='010514.cha', sources=[], passages=[{'text': 'v2'}], source_sha256='2' * 64,
        )
        base = {
            'id': 'local-010514', 'slug': '010514', 'legacyId': 'local-010514',
            'title': 'Synthetic', 'overview': 'Overview', 'topics': [], 'dates': [], 'ages': [],
            'inferredAge': '1;05.14', 'audio': [], 'preferredAudioId': None,
            'moments': [], 'limits': [], 'association': 'Synthetic',
        }
        ungated = IMPORTER.assemble_session_entries([
            ({'session_id': 's1', 'unit_id': 'u1', 'is_original': True}, base, v1),
            ({'session_id': 's1', 'unit_id': 'u2', 'v2_promote_eligible': False}, base, v2),
        ])
        self.assertEqual(ungated[0]['defaultTranscriptId'], 'v1')
        self.assertFalse(IMPORTER.is_v2_gate_approved(None, recording_rel_path='audio/0wav/010514.wav', stem='010514'))
        self.assertFalse(IMPORTER.is_v2_gate_approved({'gate_passed': False}, recording_rel_path='audio/0wav/010514.wav', stem='010514'))
        self.assertTrue(IMPORTER.is_v2_gate_approved({'gate_passed': True, 'approved_stems': ['010514']}, recording_rel_path='audio/0wav/010514.wav', stem='010514'))

        # 2. preserved_entry_content still detects mutations when v2 is attached
        without_v2 = IMPORTER.preserved_entry_content({**base, 'transcripts': [v1], 'defaultTranscriptId': 'v1', 'originalTranscriptId': 'v1'})
        with_v2 = IMPORTER.preserved_entry_content({**base, 'transcripts': [v1, v2], 'defaultTranscriptId': 'v1', 'originalTranscriptId': 'v1'})
        self.assertEqual(without_v2, with_v2)

        # 3. sanitize_v2_sidecar removes /Users paths and word_timings; CHAT-vs-JSON sync, metrics by rel_path, WER>1, and day-split checks
        with tempfile.TemporaryDirectory() as tmp:
            v2_dir = Path(tmp) / 'transcripts-v2'
            chat_p, txt_p, json_p = self._write_triple(v2_dir, role='primary')
            raw = json.loads(json_p.read_text(encoding='utf-8'))
            raw['models']['speaker_classifier'] = {'path': '/Users/example/local-model.joblib', 'sha256': 'c' * 64}
            raw['provenance']['chatter_validation'] = {
                'command': ['/Users/example/.local/bin/chatter', '-cc'],
                'published_chat_path': '/Users/example/library/transcripts-v2/primary/0wav/010514.cha',
            }
            json_p.write_text(json.dumps(raw), encoding='utf-8')
            metrics_manifest = {
                'audio/0wav/010514.wav': {
                    'accuracy': {
                        'source_split': 'locked_test',
                        'wer': {'estimate': 1.15, 'ci_95': [1.02, 1.31]},
                        'cer': {'estimate': 0.55, 'ci_95': [0.48, 0.62]},
                        'speaker_precision': {'Child': {'estimate': 0.96, 'ci_95': [0.94, 0.98]}, 'Father': {'estimate': 0.96, 'ci_95': [0.94, 0.98]}},
                        'utterance_timing_f1': {'estimate': 0.88, 'ci_95': [0.85, 0.91], 'tolerance_ms': 500},
                    }
                }
            }
            records = IMPORTER.discover_v2_records(Path(tmp), v2_dir=v2_dir, metrics_manifest=metrics_manifest)
            self.assertEqual(len(records), 1)
            self.assertEqual(records[0]['v2_metadata']['accuracy']['wer']['estimate'], 1.15)
            sanitized_json = json.dumps(records[0]['sanitized_sidecar'])
            self.assertNotIn('/Users/', sanitized_json)
            self.assertNotIn('word_timings":', sanitized_json)

            # Unmatched metrics entry fails closed
            with self.assertRaises(SystemExit):
                IMPORTER.discover_v2_records(Path(tmp), v2_dir=v2_dir, metrics_manifest={'audio/0wav/missing.wav': {'accuracy': None}})

            # CHAT body vs JSON body mismatch fails closed
            raw['utterances'][0]['text'] = 'different words altogether'
            json_p.write_text(json.dumps(raw), encoding='utf-8')
            with self.assertRaises(SystemExit):
                IMPORTER.ingest_v2_triple(
                    role='primary', rel_stem='0wav/010514', v2_rel_prefix='transcripts-v2',
                    chat_path=chat_p, readable_path=txt_p, sidecar_path=json_p,
                )

            # day-split validation rejects non-locked_test evaluation stem AND rejects missing day_split
            e_chat, e_txt, e_json = self._write_triple(
                v2_dir, role='evaluation', stem='010922', rel_stem='0wav/010922', inferred_age='1;09.22',
                evaluation_exhibit={'is_evaluation_exhibit': True, 'never_default': True, 'locked_test_day': '010922', 'archived_transcript_path': 'transcripts/010922.cha'},
            )
            with self.assertRaises(SystemExit):
                IMPORTER.ingest_v2_triple(
                    role='evaluation', rel_stem='0wav/010922', v2_rel_prefix='transcripts-v2',
                    chat_path=e_chat, readable_path=e_txt, sidecar_path=e_json,
                    day_split=None,
                )
            with self.assertRaises(SystemExit):
                IMPORTER.ingest_v2_triple(
                    role='evaluation', rel_stem='0wav/010922', v2_rel_prefix='transcripts-v2',
                    chat_path=e_chat, readable_path=e_txt, sidecar_path=e_json,
                    day_split={'stems': {'010922': {'split': 'train', 'recording_day': '010922'}}},
                )

            # Outside-range raw sidecar with forbidden accuracy must fail even if external_metrics overrides accuracy=None
            o_chat, o_txt, o_json = self._write_triple(
                v2_dir,
                role='primary',
                stem='020912',
                rel_stem='0wav/020912',
                inferred_age='2;09.12',
                inside_range=False,
                model_kind='base',
                base_caveat='Base model cannot emit xxx.',
                accuracy={
                    'source_split': 'locked_test',
                    'wer': {'estimate': 0.2, 'ci_95': [0.1, 0.3]},
                    'cer': {'estimate': 0.1, 'ci_95': [0.05, 0.15]},
                    'speaker_precision': {'Child': {'estimate': 0.9, 'ci_95': [0.85, 0.95]}, 'Father': {'estimate': 0.9, 'ci_95': [0.85, 0.95]}},
                    'utterance_timing_f1': {'estimate': 0.8, 'ci_95': [0.75, 0.85], 'tolerance_ms': 500},
                },
            )
            with self.assertRaises(SystemExit):
                IMPORTER.ingest_v2_triple(
                    role='primary', rel_stem='0wav/020912', v2_rel_prefix='transcripts-v2',
                    chat_path=o_chat, readable_path=o_txt, sidecar_path=o_json,
                    external_metrics={'accuracy': None},
                )

            # Inside-range external_metrics updates sanitized_sidecar['per_session_metrics'] and model_agreement path to match page disclosure
            in_chat, in_txt, in_json = self._write_triple(
                v2_dir, role='primary', stem='010600', rel_stem='0wav/010600', inferred_age='1;06.00', inside_range=True,
            )
            ext_with_agreement = {
                **metrics_manifest['audio/0wav/010514.wav'],
                'model_agreement': {
                    'status': 'computed',
                    'comparison_available': True,
                    'comparison_kind': 'v2_base_vs_finetuned',
                    'comparison_transcript_rel_path': 'comparison/0wav/010600.json',
                    'word_agreement': 0.91,
                    'character_agreement': 0.95,
                    'utterance_count_ratio': 1.0,
                    'note': 'Model agreement is a diagnostic of consistency, never evidence of accuracy.',
                },
            }
            in_rec = IMPORTER.ingest_v2_triple(
                role='primary', rel_stem='0wav/010600', v2_rel_prefix='transcripts-v2',
                chat_path=in_chat, readable_path=in_txt, sidecar_path=in_json,
                external_metrics=ext_with_agreement,
            )
            self.assertEqual(in_rec['sanitized_sidecar']['per_session_metrics']['accuracy']['wer']['estimate'], 1.15)
            self.assertEqual(
                in_rec['sanitized_sidecar']['model_agreement']['comparison_transcript_rel_path'],
                'comparison/0wav/010600.json',
            )
            self.assertEqual(
                in_rec['sanitized_sidecar']['per_session_metrics']['model_agreement']['comparison_transcript_rel_path'],
                'comparison/0wav/010600.json',
            )

        # 4. preserved_entry_content(ignore_guide=True) ignores regenerated guide limits and moments on promoted sessions
        prev_tb = {
            **base,
            'transcripts': [{**v1, 'id': 'talkbank-ai', 'transcriptOrigin': 'talkbank_ai_draft', 'generation': None, 'role': 'source'}],
            'defaultTranscriptId': 'talkbank-ai',
            'originalTranscriptId': 'talkbank-ai',
            'limits': ['AI-written guide based on transcript text. Audio has not been independently listened to for this guide.'],
        }
        promoted_tb = {
            **prev_tb,
            'transcripts': [prev_tb['transcripts'][0], v2],
            'defaultTranscriptId': 'v2-primary',
            'moments': [{'title': 'New moment', 'description': 'Regenerated', 'start': 0.0, 'end': 2.0, 'locator': 'Source'}],
            'limits': ['AI-written guide based on generation-v2 transcript text. Audio has not been independently listened to for this guide.'],
        }
        self.assertEqual(
            IMPORTER.preserved_entry_content(prev_tb, ignore_guide=True),
            IMPORTER.preserved_entry_content(promoted_tb, ignore_guide=True),
        )
        tb_entries = IMPORTER.assemble_session_entries([
            ({'session_id': 'tb1', 'unit_id': 'u_tb', 'is_original': True}, prev_tb, prev_tb['transcripts'][0]),
            ({'session_id': 'tb1', 'unit_id': 'u_tb/v2', 'v2_promote_eligible': True}, promoted_tb, v2),
        ])
        self.assertEqual(tb_entries[0]['defaultTranscriptId'], 'v2-primary')


if __name__ == '__main__':
    unittest.main()
