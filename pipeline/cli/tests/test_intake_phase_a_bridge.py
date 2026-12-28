"""Tests for Stage 0 intake-manifest bridge across readiness, prepare, and copyright checks."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

import pytest
from pdf_fixture import write_synthetic_pdf, write_synthetic_png
from PIL import Image, ImageDraw

from tgf_pipeline.gates.copyright import run_copyright_check
from tgf_pipeline.gates.copyright_ngram import build_input_ngram_index, find_ngram_matches
from tgf_pipeline.intake.fallback_scanner import scan_raw_directory
from tgf_pipeline.intake.materialize import confirm_intake_scope, materialize_intake
from tgf_pipeline.intake.tts_parser import normalize_mod_url_stem
from tgf_pipeline.intake.validator import lock_glossary, record_completeness
from tgf_pipeline.main import cli_main
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.phase_a import check_readiness, prepare_inputs
from tgf_pipeline.phase_a.intake_bridge import (
    collect_intake_ngram_sources,
    load_intake_manifest,
)
from tgf_pipeline.registry import generate_game_uuid, register_local_game
from tgf_pipeline.schemas.intake import (
    CompletenessItem,
    CompletenessReport,
    GlossaryEntry,
    GlossaryFile,
    LocalizedCatalog,
    LocalizedEntityEntry,
    LocalizedRuleSummary,
)


def _make_repo(tmp_path: Path) -> Path:
    repo = tmp_path / "repo"
    repo.mkdir(parents=True, exist_ok=True)
    (repo / "pnpm-workspace.yaml").write_text("packages:\n  - packages/*\n", encoding="utf-8")
    (repo / "AGENTS.md").write_text("# Root Charter\n", encoding="utf-8")
    (repo / ".gitignore").write_text(
        "inputs/\ndata/\n.worktrees/\n*.local.*\n*.sqlite\n.venv/\n",
        encoding="utf-8",
    )
    return repo


def _write_card_sheet(
    path: Path,
    cols: int,
    rows: int,
    *,
    cell_w: int = 240,
    cell_h: int = 340,
    filled_cells: int | None = None,
) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", (cols * cell_w, rows * cell_h), color=(255, 255, 255))
    draw = ImageDraw.Draw(img)
    limit = cols * rows if filled_cells is None else filled_cells
    idx = 0
    for row in range(rows):
        for col in range(cols):
            if idx >= limit:
                break
            x0, y0 = col * cell_w, row * cell_h
            x1, y1 = (col + 1) * cell_w, (row + 1) * cell_h
            color = (45 + idx * 25 % 160, 75 + idx * 35 % 140, 95 + idx * 45 % 130)
            draw.rectangle((x0 + 2, y0 + 2, x1 - 3, y1 - 3), fill=color, outline=(20, 20, 20))
            draw.rectangle((x0 + 20, y0 + 24, x1 - 20, y1 - 24), fill=(242, 236, 220))
            idx += 1
    try:
        img.save(path, format="PNG")
    finally:
        img.close()


def _build_stage0_workshop_intake(
    tmp_path: Path,
    *,
    include_unsupported_3d: bool = True,
    include_obj_model: bool = True,
    include_text_narrative: bool = False,
    core_pages: list[str] | None = None,
    narrative_pages: list[str] | None = None,
) -> Path:
    """Create a complete materialized Stage 0 directory from a synthetic workshop mod."""
    raw_src = tmp_path / "raw-mod"
    pdf_dir = raw_src / "Mods" / "PDF"
    img_dir = raw_src / "Mods" / "Images"
    mdl_dir = raw_src / "Mods" / "Models"
    ab_dir = raw_src / "Mods" / "Assetbundles"
    ws_dir = raw_src / "Mods" / "Workshop"
    ws_dir.mkdir(parents=True, exist_ok=True)

    urls = {
        "core_pdf": "https://cdn.example.invalid/bridge/core_rulebook.pdf",
        "narr_pdf": "https://cdn.example.invalid/bridge/campaign_journal.pdf",
        "text_narr_pdf": "https://cdn.example.invalid/bridge/scenario_book.pdf",
        "deck_face": "https://cdn.example.invalid/bridge/action_deck_3x2.png",
        "deck_back": "https://cdn.example.invalid/bridge/action_back.png",
        "board_img": "https://cdn.example.invalid/bridge/main_board.png",
        "flex_img": "https://cdn.example.invalid/bridge/flex_table_ui.png",
        "model_obj": "https://cdn.example.invalid/bridge/scout_piece.obj",
        "bundle_u3d": "https://cdn.example.invalid/bridge/terrain_prop.unity3d",
    }

    default_core = [
        (
            "Core Rulebook Page 1: Setup and resource allocation rules. "
            "Players draw action cards and resolve terrain effects in turn order. "
            "核心规则正文示例：每名玩家在行动阶段依次消耗两点行动力执行探索与营地建设动作。"
        ),
        (
            "Core Rulebook Page 2: Scoring conditions and end-game trigger rules. "
            "Each completed landmark grants victory points based on remaining supplies."
        ),
    ]
    write_synthetic_pdf(
        pdf_dir / f"{normalize_mod_url_stem(urls['core_pdf'])}.pdf",
        core_pages if core_pages is not None else default_core,
    )
    write_synthetic_pdf(
        pdf_dir / f"{normalize_mod_url_stem(urls['narr_pdf'])}.pdf",
        narrative_pages if narrative_pages is not None else ["" for _ in range(30)],
    )
    if include_text_narrative:
        write_synthetic_pdf(
            pdf_dir / f"{normalize_mod_url_stem(urls['text_narr_pdf'])}.pdf",
            [
                "剧本背景叙述文本示例：当迷雾笼罩北境山谷之时远征队必须点燃三座古老烽火台。"
            ],
        )

    _write_card_sheet(
        img_dir / f"{normalize_mod_url_stem(urls['deck_face'])}.png",
        cols=3,
        rows=2,
        filled_cells=4,
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(urls['deck_back'])}.png",
        240,
        340,
        color=(30, 50, 90),
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(urls['board_img'])}.png",
        1024,
        768,
        color=(65, 95, 65),
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(urls['flex_img'])}.png",
        128,
        128,
        color=(120, 120, 120),
    )

    obj_states: list[dict[str, Any]] = [
        {
            "GUID": "pdf01",
            "Name": "Custom_PDF",
            "Nickname": "Core Rulebook",
            "CustomPDF": {"PDFUrl": urls["core_pdf"]},
        },
        {
            "GUID": "pdf02",
            "Name": "Custom_PDF",
            "Nickname": "Campaign Journal",
            "CustomPDF": {"PDFUrl": urls["narr_pdf"]},
        },
        {
            "GUID": "brd01",
            "Name": "Custom_Board",
            "Nickname": "Main Board",
            "CustomImage": {"ImageURL": urls["board_img"]},
        },
        {
            "GUID": "l201",
            "Name": "Custom_Tile",
            "Nickname": "Flex Table Control",
            "CustomImage": {"ImageURL": urls["flex_img"]},
        },
        {
            "GUID": "dck01",
            "Name": "DeckCustom",
            "Nickname": "Action Deck",
            "DeckIDs": [100, 101, 102, 103],
            "CustomDeck": {
                "1": {
                    "FaceURL": urls["deck_face"],
                    "BackURL": urls["deck_back"],
                    "NumWidth": 3,
                    "NumHeight": 2,
                    "UniqueBack": False,
                }
            },
            "ContainedObjects": [
                {"GUID": "c01", "Name": "Card", "CardID": 100, "Nickname": "Scout"},
                {"GUID": "c02", "Name": "Card", "CardID": 101, "Nickname": "Forage"},
                {"GUID": "c03", "Name": "Card", "CardID": 102, "Nickname": "Camp"},
                {"GUID": "c04", "Name": "Card", "CardID": 103, "Nickname": "March"},
            ],
        },
    ]

    if include_text_narrative:
        obj_states.append(
            {
                "GUID": "pdf03",
                "Name": "Custom_PDF",
                "Nickname": "Scenario Book",
                "CustomPDF": {"PDFUrl": urls["text_narr_pdf"]},
            }
        )
    if include_obj_model:
        mdl_dir.mkdir(parents=True, exist_ok=True)
        (mdl_dir / f"{normalize_mod_url_stem(urls['model_obj'])}.obj").write_text(
            "o Scout\nv 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n",
            encoding="utf-8",
        )
        obj_states.append(
            {
                "GUID": "mdl01",
                "Name": "Custom_Model",
                "Nickname": "Scout Piece",
                "CustomMesh": {"MeshURL": urls["model_obj"]},
            }
        )
    if include_unsupported_3d:
        ab_dir.mkdir(parents=True, exist_ok=True)
        (ab_dir / f"{normalize_mod_url_stem(urls['bundle_u3d'])}.unity3d").write_bytes(
            b"UnityFS\x00mockprop"
        )
        obj_states.append(
            {
                "GUID": "ab01",
                "Name": "Custom_Assetbundle",
                "Nickname": "Terrain Prop",
                "CustomAssetbundle": {"AssetbundleURL": urls["bundle_u3d"]},
            }
        )

    (ws_dir / "100001.json").write_text(
        json.dumps(
            {"SaveName": "Synthetic Expedition Module", "ObjectStates": obj_states},
            indent=2,
        ),
        encoding="utf-8",
    )

    intake_out = tmp_path / "repo" / "inputs" / "stage0-expedition"
    scan_raw_directory(raw_src, intake_out)
    confirm_intake_scope(intake_out, modules=["all"])
    materialize_intake(intake_out, copy_mode="copy")
    return intake_out


def _write_glossary(intake_out: Path, *, zh_value: str = "行动力") -> Path:
    glossary = GlossaryFile(
        sourceName="Synthetic Expedition Module",
        entries=[
            GlossaryEntry(
                canonicalEn="Action Point",
                zh=zh_value,
                category="resource",
                locked=False,
            )
        ],
    )
    target = intake_out / "glossary.json"
    target.write_text(glossary.model_dump_json(indent=2) + "\n", encoding="utf-8")
    return target


def _write_completeness(intake_out: Path, *, missing_l0: bool) -> Path:
    items = [
        CompletenessItem(
            itemId="CORE-RULES",
            level="L0",
            category="rulebook",
            expected="1 份核心规则书",
            actual="1 份核心规则书",
            status="present",
        )
    ]
    if missing_l0:
        items.append(
            CompletenessItem(
                itemId="L0-PROMO-DECK",
                level="L0",
                category="cards",
                expected="6 张附加事件卡",
                actual="缺失 6 张",
                status="missing",
            )
        )
    report = CompletenessReport(
        sourceName="Synthetic Expedition Module",
        summary="Stage 0 完整性核对结果",
        items=items,
    )
    target = intake_out / "completeness-report.json"
    target.write_text(report.model_dump_json(indent=2) + "\n", encoding="utf-8")
    return target


def test_readiness_manifest_mode_separates_core_and_narrative_and_checks_locks(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo = _make_repo(tmp_path)
    intake_out = _build_stage0_workshop_intake(tmp_path)

    # 1. Baseline manifest readiness: 2-page core rulebook only, 30-page narrative separated,
    #    tts_manifest gridSource, unsupported-3d recorded in l1Assets + warnings
    report = check_readiness(input_dir=intake_out, repo_root=repo)
    assert report["ready"] is True
    assert report["verdict"] == "READY_WITH_WARNINGS"
    assert report["intakeManifest"] is True

    core_check = report["l0Checks"][0]
    assert core_check["id"] == "rulebook_core"
    assert core_check["status"] == "pass"
    assert core_check["metrics"]["documentCount"] == 1
    assert core_check["metrics"]["pdfPages"] == 2
    assert core_check["metrics"]["totalPages"] == 2

    narrative_docs = report["narrativeDocuments"]
    assert len(narrative_docs) == 1
    assert narrative_docs[0]["pageCount"] == 30
    assert narrative_docs[0]["extractableChars"] == 0

    l1 = report["l1Assets"]
    assert len(l1["spriteSheetGroups"]) == 1
    assert l1["spriteSheetGroups"][0]["gridSource"] == "tts_manifest"
    assert l1["spriteSheetGroups"][0]["grid"] == "3x2"
    assert l1["spriteSheetGroups"][0]["nonBlankCells"] == 4
    assert l1["totalDetectedCardCells"] == 4
    assert len(l1["unsupported3dFiles"]) == 1
    assert l1["unsupported3dFiles"][0].endswith(".unity3d")
    assert any("unsupported-3d" in w or ".unity3d" in w for w in report["warnings"])
    assert report["l2Ignored"]["count"] >= 1

    # Also verify CLI command exit code and JSON output
    rc = cli_main(
        ["--repo-root", str(repo), "check-readiness", "--input-dir", str(intake_out), "--json"]
    )
    assert rc == 0
    cli_payload = json.loads(capsys.readouterr().out)
    assert cli_payload["narrativeDocuments"][0]["pageCount"] == 30

    # 2. Unwaived L0 missing item in completeness-report.json -> BLOCKED
    _write_completeness(intake_out, missing_l0=True)
    blocked_l0 = check_readiness(input_dir=intake_out, repo_root=repo)
    assert blocked_l0["ready"] is False
    assert blocked_l0["verdict"] == "BLOCKED"
    assert any("L0-PROMO-DECK" in msg for msg in blocked_l0["missingL0"])
    assert any("intake-record-completeness" in msg for msg in blocked_l0["missingL0"])
    assert any("--output " in msg for msg in blocked_l0["missingL0"])
    assert all("--output-dir" not in msg for msg in blocked_l0["missingL0"])
    assert "--output " in (blocked_l0["recommendedNextCommand"] or "")
    assert "--output-dir" not in (blocked_l0["recommendedNextCommand"] or "")

    # 3. Waive L0 item -> READY_WITH_WARNINGS with waiver note
    record_completeness(intake_out, waive_l0=[("L0-PROMO-DECK", "基础局不启用附加事件卡")])
    waived_out = check_readiness(input_dir=intake_out, repo_root=repo)
    assert waived_out["ready"] is True
    assert waived_out["verdict"] == "READY_WITH_WARNINGS"
    assert any("L0-PROMO-DECK" in w for w in waived_out["warnings"])

    # 4. Lock glossary, then tamper glossary.json -> BLOCKED; re-lock -> READY_WITH_WARNINGS
    _write_glossary(intake_out, zh_value="行动力")
    lock_glossary(intake_out)
    locked_ok = check_readiness(input_dir=intake_out, repo_root=repo)
    assert locked_ok["ready"] is True
    assert locked_ok["verdict"] == "READY_WITH_WARNINGS"

    _write_glossary(intake_out, zh_value="行动点数（被篡改）")
    tampered = check_readiness(input_dir=intake_out, repo_root=repo)
    assert tampered["ready"] is False
    assert tampered["verdict"] == "BLOCKED"
    assert any("glossary" in msg.lower() for msg in tampered["missingL0"])
    assert any("intake-lock-glossary" in msg for msg in tampered["missingL0"])

    lock_glossary(intake_out)
    relocked = check_readiness(input_dir=intake_out, repo_root=repo)
    assert relocked["ready"] is True
    assert relocked["verdict"] == "READY_WITH_WARNINGS"

    # 5. Stale scopeHash (re-confirmed without re-materialize) -> BLOCKED
    confirm_intake_scope(
        intake_out,
        modules=["all"],
        doc_role_overrides={"core-rulebook": "quickstart"},
    )
    stale_scope = check_readiness(input_dir=intake_out, repo_root=repo)
    assert stale_scope["ready"] is False
    assert stale_scope["verdict"] == "BLOCKED"
    assert any("intake-materialize" in msg for msg in stale_scope["missingL0"])

    # 6. Clean directory without unsupported-3d / .obj / waivers -> READY
    clean_root = tmp_path / "clean-case"
    clean_repo = _make_repo(clean_root)
    clean_intake = _build_stage0_workshop_intake(
        clean_root, include_unsupported_3d=False, include_obj_model=False
    )
    _write_completeness(clean_intake, missing_l0=False)
    record_completeness(clean_intake)
    _write_glossary(clean_intake)
    lock_glossary(clean_intake)
    clean_report = check_readiness(input_dir=clean_intake, repo_root=clean_repo)
    assert clean_report["ready"] is True
    assert clean_report["verdict"] == "READY"


def test_prepare_inputs_manifest_mode_skips_narrative_rendering_and_reuses_slices(
    tmp_path: Path,
) -> None:
    repo = _make_repo(tmp_path)
    intake_out = _build_stage0_workshop_intake(tmp_path)

    _write_glossary(intake_out)
    lock_res = lock_glossary(intake_out)

    manifest_obj = load_intake_manifest(intake_out)
    assert manifest_obj is not None
    first_card_id = manifest_obj.slicedDecks[0].cards[0].intakeAssetId

    catalog = LocalizedCatalog(
        sourceName="Synthetic Expedition Module",
        glossaryHash=lock_res["glossaryHash"],
        ruleSummaries=[
            LocalizedRuleSummary(
                sectionId="SEC-01",
                titleZh="基础流程",
                summaryZh="玩家每回合消耗行动力探索板块。",
            )
        ],
        entities=[
            LocalizedEntityEntry(
                intakeAssetId=first_card_id,
                deckId=manifest_obj.slicedDecks[0].deckId,
                nameEn="Scout",
                nameZh="斥候行动",
                entityType="card",
                rulesTextZh="消耗 1 点行动力查看相邻区域。",
            )
        ],
    )
    (intake_out / "localized-catalog.json").write_text(
        catalog.model_dump_json(indent=2) + "\n", encoding="utf-8"
    )

    gid = generate_game_uuid()
    register_local_game(repo, gid, intake_out)
    paths = GamePaths(repo, gid)

    prepared = prepare_inputs(paths, dpi=72, chunk_size=8)

    # Only 2 core pages rendered; 30-page narrative PDF skipped!
    assert prepared["totalPages"] == 2
    pages_dir = paths.work_dir / "prepared" / "pages"
    rendered_pngs = sorted(pages_dir.glob("*.png"))
    assert len(rendered_pngs) == 2

    # Slices reused directly from assets/cards/sliced/; no redundant prepared/sheets/ created
    sheets_dir = paths.work_dir / "prepared" / "sheets"
    assert not sheets_dir.exists()
    assert len(prepared["spriteSheets"]) == 1
    sheet_entry = prepared["spriteSheets"][0]
    assert sheet_entry["gridSource"] == "tts_manifest"
    assert sheet_entry["nonBlankCells"] == 4
    assert "assets/cards/sliced/" in sheet_entry["cellsDir"]
    assert prepared["totalSpriteSheetCells"] == 4

    # Stage 0 metadata passed through in prepared/manifest.json
    saved_manifest = json.loads(
        (paths.work_dir / "prepared" / "manifest.json").read_text(encoding="utf-8")
    )
    assert saved_manifest["intakeManifestPath"].endswith("intake-manifest.json")
    assert saved_manifest["glossaryPath"].endswith("glossary.json")
    assert saved_manifest["localizedCatalogPath"].endswith("localized-catalog.json")
    assert len(saved_manifest["narrativeDocuments"]) == 1
    assert saved_manifest["narrativeDocuments"][0]["pageCount"] == 30
    assert saved_manifest["narrativeDocuments"][0]["rendered"] is False


def test_copyright_ngram_manifest_mode_skips_reports_and_scanned_narrative_but_catches_core_and_csv(
    tmp_path: Path,
) -> None:
    repo = _make_repo(tmp_path)
    core_cjk = "核心规则独特机制条款：当远征队穿越风暴山脊时必须丢弃两枚补给指示物。"
    core_latin = (
        "distinctive tactical sequence alpha bravo charlie delta echo foxtrot golf hotel india"
    )
    intake_out = _build_stage0_workshop_intake(
        tmp_path,
        include_text_narrative=True,
        core_pages=[f"{core_cjk}\n{core_latin}", "Page 2 short summary."],
    )

    # Add a component CSV with distinctive 22+ char CJK text
    csv_prose = "配件卡片能力说明：在休整阶段可额外恢复三点耐力值并抽取一张地形支援卡。"
    csv_path = intake_out / "components" / "cards-extra.csv"
    csv_path.write_text(f"id,name,effect\nC01,营地休整,{csv_prose}\n", encoding="utf-8")

    # Add completeness-report.md containing a 25-char repeated Chinese report template
    report_template_phrase = (
        "原始资源完整性核验报告标准模板说明：本段文字仅用于本地完整性统计展示不得误报。"
    )
    (intake_out / "completeness-report.md").write_text(
        f"# 报告\n\n{report_template_phrase}\n", encoding="utf-8"
    )

    # Verify source selection directly
    sources = collect_intake_ngram_sources(intake_out)
    assert sources is not None
    rel_sources = [p.relative_to(intake_out.resolve()).as_posix() for p in sources]
    assert any(r.startswith("rulebook/core/") and r.endswith(".pdf") for r in rel_sources)
    assert "components/cards-extra.csv" in rel_sources
    # Text-bearing narrative PDF (extractableChars > 0) IS indexed
    assert any(r.startswith("rulebook/narrative/") and "scenario" in r for r in rel_sources)
    # Zero-text scanned narrative PDF (extractableChars == 0) is SKIPPED
    assert not any("campaign-journal" in r for r in rel_sources)
    # Completeness report markdown, meta/, and JSON files are SKIPPED
    assert "completeness-report.md" not in rel_sources
    assert not any(r.startswith("meta/") or r.endswith(".json") for r in rel_sources)

    index = build_input_ngram_index(intake_out)
    # Report template phrase MUST NOT trigger false positive
    assert find_ngram_matches(report_template_phrase, index) == []
    # Core rulebook CJK & Latin prose MUST be caught
    assert find_ngram_matches(core_cjk, index)
    assert find_ngram_matches(core_latin, index)
    # Component CSV prose MUST be caught
    assert find_ngram_matches(csv_prose, index)
    # Text-bearing narrative prose MUST be caught
    assert find_ngram_matches(
        "剧本背景叙述文本示例：当迷雾笼罩北境山谷之时远征队必须点燃三座古老烽火台。", index
    )

    # End-to-end run_copyright_check verification: report phrase clean, CSV leak caught
    gid = generate_game_uuid()
    register_local_game(repo, gid, intake_out)
    src_file = repo / "games" / gid / "rules" / "src" / "engine.ts"
    src_file.parent.mkdir(parents=True, exist_ok=True)
    src_file.write_text(f"// {report_template_phrase}\nexport const ok = true;\n", encoding="utf-8")
    clean_copy = run_copyright_check(repo, game_id=gid)
    assert clean_copy.passed is True

    src_file.write_text(f"// {csv_prose}\nexport const leaked = true;\n", encoding="utf-8")
    leaked_copy = run_copyright_check(repo, game_id=gid)
    assert leaked_copy.passed is False
    assert any(f.check == "ngram-similarity" for f in leaked_copy.findings)


def test_legacy_input_without_manifest_unchanged(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    legacy_dir = repo / "inputs" / "legacy-pack"
    write_synthetic_pdf(
        legacy_dir / "rulebook" / "manual.pdf",
        ["Legacy manual prose one two three four five six seven eight nine ten eleven twelve."],
    )
    (legacy_dir / "components").mkdir(parents=True, exist_ok=True)
    (legacy_dir / "components" / "cards.csv").write_text("id,cost\nC1,2\n", encoding="utf-8")
    _write_card_sheet(
        legacy_dir / "assets" / "sheet-a.png",
        cols=6,
        rows=3,
        cell_w=332,
        cell_h=516,
        filled_cells=18,
    )
    _write_card_sheet(
        legacy_dir / "assets" / "sheet-b.png",
        cols=6,
        rows=3,
        cell_w=332,
        cell_h=516,
        filled_cells=6,
    )
    write_synthetic_png(legacy_dir / "thumbnails" / "thumb.png", 200, 200)

    assert load_intake_manifest(legacy_dir) is None
    assert collect_intake_ngram_sources(legacy_dir) is None

    readiness = check_readiness(input_dir=legacy_dir, repo_root=repo)
    assert readiness["ready"] is True
    assert "intakeManifest" not in readiness
    assert "narrativeDocuments" not in readiness
    assert readiness["l0Checks"][0]["metrics"]["totalPages"] == 1
    assert readiness["l1Assets"]["spriteSheetGroups"][0]["gridSource"] == "inferred"
    assert readiness["l1Assets"]["totalDetectedCardCells"] == 24

    gid = generate_game_uuid()
    register_local_game(repo, gid, legacy_dir)
    paths = GamePaths(repo, gid)
    prepared = prepare_inputs(paths, dpi=72, chunk_size=8)
    assert prepared["totalPages"] == 1
    assert prepared["totalSpriteSheetCells"] == 24
    assert "intakeManifestPath" not in prepared
    assert (paths.work_dir / "prepared" / "sheets").is_dir()

    index = build_input_ngram_index(legacy_dir)
    assert "rulebook/manual.pdf" in index.source_files
    assert "components/cards.csv" in index.source_files


def test_manifest_path_traversal_and_symlink_guards(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    intake_out = _build_stage0_workshop_intake(tmp_path)
    manifest_p = intake_out / "intake-manifest.json"
    outside_pdf = tmp_path / "outside.pdf"
    write_synthetic_pdf(outside_pdf, ["Secret outside file."])

    # 1. Path traversal in coreDocuments -> BLOCKED in readiness, ValueError in prepare,
    #    excluded in ngram sources
    raw = json.loads(manifest_p.read_text(encoding="utf-8"))
    orig_path = raw["coreDocuments"][0]["materializedPath"]
    raw["coreDocuments"][0]["materializedPath"] = "../../outside.pdf"
    manifest_p.write_text(json.dumps(raw, indent=2, ensure_ascii=False), encoding="utf-8")

    traversal_readiness = check_readiness(input_dir=intake_out, repo_root=repo)
    assert traversal_readiness["ready"] is False
    assert traversal_readiness["verdict"] == "BLOCKED"

    gid = generate_game_uuid()
    register_local_game(repo, gid, intake_out)
    with pytest.raises(ValueError):
        prepare_inputs(GamePaths(repo, gid), dpi=72)

    ngram_sources = collect_intake_ngram_sources(intake_out)
    assert ngram_sources is not None
    assert outside_pdf.resolve() not in [p.resolve() for p in ngram_sources]

    # 2. Symlinked core document -> BLOCKED in readiness, ValueError in prepare
    raw["coreDocuments"][0]["materializedPath"] = orig_path
    manifest_p.write_text(json.dumps(raw, indent=2, ensure_ascii=False), encoding="utf-8")
    core_target = intake_out / orig_path
    core_target.unlink()
    os.symlink(outside_pdf, core_target)

    symlink_readiness = check_readiness(input_dir=intake_out, repo_root=repo)
    assert symlink_readiness["ready"] is False
    assert symlink_readiness["verdict"] == "BLOCKED"
    with pytest.raises(ValueError):
        prepare_inputs(GamePaths(repo, gid), dpi=72)
    symlink_ngram = collect_intake_ngram_sources(intake_out)
    assert symlink_ngram is not None
    assert outside_pdf.resolve() not in [p.resolve() for p in symlink_ngram]

    # 3. Traversal narrativeDocuments[].materializedPath, slicedDecks[].sheetPath,
    #    models3dNeedConversion, unsupported3dFiles, and ignoredL2Files MUST NOT
    #    be echoed into prepared/manifest.json or readiness output (while safe virtual:* is kept)
    clean_root = tmp_path / "narr-traversal"
    clean_repo = _make_repo(clean_root)
    clean_intake = _build_stage0_workshop_intake(clean_root)
    clean_mp = clean_intake / "intake-manifest.json"
    clean_raw = json.loads(clean_mp.read_text(encoding="utf-8"))
    clean_raw["narrativeDocuments"][0]["materializedPath"] = "../outside.pdf"
    clean_raw["slicedDecks"][0]["sheetPath"] = "../../evil.png"
    for asset in clean_raw["assets"]:
        if asset["category"] == "model_3d":
            asset["materializedPath"] = "../evil.obj"
    clean_raw["unsupported3dFiles"].extend(["../evil.unity3d", "/etc/passwd"])
    clean_raw["ignoredL2Files"].extend(
        ["virtual:hand-trigger-01", "virtual:../evil-id", "../evil-l2.png", "/etc/passwd"]
    )
    clean_mp.write_text(json.dumps(clean_raw, indent=2, ensure_ascii=False), encoding="utf-8")

    r_out = check_readiness(input_dir=clean_intake, repo_root=clean_repo)
    assert r_out["narrativeDocuments"][0]["path"] is None
    assert "../../evil.png" not in r_out["l1Assets"]["spriteSheetGroups"][0]["files"]
    assert "../evil.obj" not in r_out["l1Assets"]["models3dNeedConversion"]
    assert "../evil.unity3d" not in r_out["l1Assets"]["unsupported3dFiles"]
    assert "/etc/passwd" not in r_out["l1Assets"]["unsupported3dFiles"]
    assert "virtual:hand-trigger-01" in r_out["l2Ignored"]["files"]
    assert "virtual:../evil-id" not in r_out["l2Ignored"]["files"]
    assert "../evil-l2.png" not in r_out["l2Ignored"]["files"]
    assert "/etc/passwd" not in r_out["l2Ignored"]["files"]

    gid2 = generate_game_uuid()
    register_local_game(clean_repo, gid2, clean_intake)
    p2 = GamePaths(clean_repo, gid2)
    prep_out = prepare_inputs(p2, dpi=72)
    assert prep_out["narrativeDocuments"][0]["path"] is None
    assert "virtual:hand-trigger-01" in prep_out["ignoredL2Files"]
    manifest_text = (p2.work_dir / "prepared" / "manifest.json").read_text(encoding="utf-8")
    for evil in (
        "../outside.pdf",
        "../../evil.png",
        "../evil.obj",
        "../evil.unity3d",
        "virtual:../evil-id",
        "../evil-l2.png",
        "/etc/passwd",
    ):
        assert evil not in manifest_text

    # When both sheetPath and cellsDir fail _resolve, readiness emits files=[] and cellsDir=None
    clean_raw["slicedDecks"][0]["cellsDir"] = "../../evil-dir"
    clean_mp.write_text(json.dumps(clean_raw, indent=2, ensure_ascii=False), encoding="utf-8")
    r_bad_deck = check_readiness(input_dir=clean_intake, repo_root=clean_repo)
    assert r_bad_deck["verdict"] == "BLOCKED"
    assert r_bad_deck["l1Assets"]["spriteSheetGroups"][0]["cellsDir"] is None
    assert r_bad_deck["l1Assets"]["spriteSheetGroups"][0]["files"] == []


def test_orphan_localized_catalog_without_locked_glossary_is_blocked(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    intake_out = _build_stage0_workshop_intake(tmp_path)
    manifest_obj = load_intake_manifest(intake_out)
    assert manifest_obj is not None
    first_card_id = manifest_obj.slicedDecks[0].cards[0].intakeAssetId

    # Write localized-catalog.json WITHOUT glossary.json and with glossaryLocked=False
    assert not (intake_out / "glossary.json").exists()
    orphan_catalog = LocalizedCatalog(
        sourceName="Synthetic Expedition Module",
        glossaryHash="sha256:" + "0" * 64,
        ruleSummaries=[
            LocalizedRuleSummary(
                sectionId="SEC-01",
                titleZh="基础流程",
                summaryZh="玩家每回合执行探索动作。",
            )
        ],
        entities=[
            LocalizedEntityEntry(
                intakeAssetId=first_card_id,
                deckId=manifest_obj.slicedDecks[0].deckId,
                nameEn="Scout",
                nameZh="斥候",
                entityType="card",
                rulesTextZh="查看相邻板块。",
            )
        ],
    )
    (intake_out / "localized-catalog.json").write_text(
        orphan_catalog.model_dump_json(indent=2) + "\n", encoding="utf-8"
    )

    report = check_readiness(input_dir=intake_out, repo_root=repo)
    assert report["ready"] is False
    assert report["verdict"] == "BLOCKED"
    assert report["stage0Locks"]["glossaryValid"] is False
    assert any("localized-catalog.json" in msg for msg in report["missingL0"])
    assert all("--output-dir" not in msg for msg in report["missingL0"])


def test_lock_repair_hints_for_missing_state_and_stale_catalog(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    intake_out = _build_stage0_workshop_intake(tmp_path)

    # 1. Valid locked glossary + stale catalog -> suggest regenerating & intake-validate
    _write_glossary(intake_out)
    lock_glossary(intake_out)
    manifest_obj = load_intake_manifest(intake_out)
    assert manifest_obj is not None
    stale_catalog = LocalizedCatalog(
        sourceName="Synthetic Expedition Module",
        glossaryHash="sha256:" + "f" * 64,
        ruleSummaries=[
            LocalizedRuleSummary(
                sectionId="SEC-01",
                titleZh="基础流程",
                summaryZh="玩家每回合消耗行动力执行探索动作。",
            )
        ],
        entities=[],
    )
    (intake_out / "localized-catalog.json").write_text(
        stale_catalog.model_dump_json(indent=2) + "\n", encoding="utf-8"
    )
    stale_rep = check_readiness(input_dir=intake_out, repo_root=repo)
    assert stale_rep["ready"] is False
    assert any(
        "localized-catalog.json" in msg and "intake-validate --output " in msg
        for msg in stale_rep["missingL0"]
    )
    assert all("intake-lock-glossary" not in msg for msg in stale_rep["missingL0"])
    assert all("--output-dir" not in msg for msg in stale_rep["missingL0"])

    # 2. Missing meta/intake-state.json -> suggest intake-scan (not intake-materialize)
    (intake_out / "meta" / "intake-state.json").unlink()
    missing_state_rep = check_readiness(input_dir=intake_out, repo_root=repo)
    assert missing_state_rep["ready"] is False
    state_msgs = [m for m in missing_state_rep["missingL0"] if "intake-state.json" in m]
    assert state_msgs
    assert any("intake-scan --output " in m for m in state_msgs)
    assert all("intake-materialize" not in m for m in state_msgs)
    assert all("--output-dir" not in m for m in missing_state_rep["missingL0"])


def test_single_rulebook_only_stage0_manifest_warns_and_recommends_web_search(
    tmp_path: Path,
) -> None:
    repo = _make_repo(tmp_path)
    raw_src = tmp_path / "single-rulebook-raw"
    write_synthetic_pdf(
        raw_src / "Core_Rulebook.pdf",
        ["Core Rulebook Page 1: Basic turn structure and victory scoring rules."],
    )
    intake_out = repo / "inputs" / "single-rulebook-stage0"
    scan_raw_directory(raw_src, intake_out)
    confirm_intake_scope(intake_out, modules=["all"])
    manifest = materialize_intake(intake_out, copy_mode="copy")
    # materialize_intake always emits components/decks-raw.json even with 0 decks
    assert "components/decks-raw.json" in manifest.componentFiles
    assert manifest.slicedDecks == []

    report = check_readiness(input_dir=intake_out, repo_root=repo)
    assert report["ready"] is True
    assert report["verdict"] == "READY_WITH_WARNINGS"
    assert report["webSearchRecommended"] is True
    ent_check = next(c for c in report["l0Checks"] if c["id"] == "entity_and_card_data")
    assert ent_check["status"] == "warn"
    assert ent_check["metrics"]["componentTablesCount"] == 0


def test_prepare_preserves_existing_prepared_pages_when_manifest_validation_fails(
    tmp_path: Path,
) -> None:
    repo = _make_repo(tmp_path)
    intake_out = _build_stage0_workshop_intake(tmp_path)
    gid = generate_game_uuid()
    register_local_game(repo, gid, intake_out)
    paths = GamePaths(repo, gid)

    # Plant sentinel files inside prepared/pages and prepared/sheets
    sentinel_page = paths.work_dir / "prepared" / "pages" / "sentinel.png"
    sentinel_sheet = paths.work_dir / "prepared" / "sheets" / "sentinel.png"
    write_synthetic_png(sentinel_page, 32, 32)
    write_synthetic_png(sentinel_sheet, 32, 32)

    # Tamper slicedDecks[0].cellsDir to trigger ValueError in prepare_inputs
    mp = intake_out / "intake-manifest.json"
    raw = json.loads(mp.read_text(encoding="utf-8"))
    raw["slicedDecks"][0]["cellsDir"] = "../../escaped-dir"
    mp.write_text(json.dumps(raw, indent=2, ensure_ascii=False), encoding="utf-8")

    with pytest.raises(ValueError):
        prepare_inputs(paths, dpi=72)

    assert sentinel_page.is_file()
    assert sentinel_sheet.is_file()


