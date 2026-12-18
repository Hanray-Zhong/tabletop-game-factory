"""Tests for UUID local registry, L0/L1/L2 readiness check, sheet slicing, and 1A web research."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from pdf_fixture import write_synthetic_pdf, write_synthetic_png
from PIL import Image, ImageDraw
from pydantic import ValidationError

from tgf_pipeline.gates.copyright import run_copyright_check
from tgf_pipeline.main import cli_main
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.phase_a import (
    check_readiness,
    ingest_spec,
    parse_sheet_grid,
    prepare_inputs,
)
from tgf_pipeline.registry import (
    generate_game_uuid,
    is_uuid_game_id,
    list_local_games,
    lookup_local_game,
    register_local_game,
    registry_file_path,
    resolve_input_dir,
)
from tgf_pipeline.schemas import PhaseADraftBundle, WebResearchEntry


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


def _run_json(capsys: pytest.CaptureFixture[str], argv: list[str]) -> tuple[int, dict[str, Any]]:
    rc = cli_main([*argv, "--json"])
    captured = capsys.readouterr()
    raw = captured.out.strip() or captured.err.strip()
    return rc, json.loads(raw)


def _write_synthetic_card_sheet(
    out_path: Path,
    *,
    width: int = 1995,
    height: int = 1548,
    cols: int = 6,
    rows: int = 3,
    filled_cells: int = 18,
) -> None:
    """Create a realistic card sprite sheet with distinct illustrated cells and white blanks."""
    out_path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", (width, height), (255, 255, 255))
    draw = ImageDraw.Draw(img)

    palette = [
        (46, 125, 50),
        (21, 101, 192),
        (198, 40, 40),
        (106, 27, 154),
        (239, 108, 0),
        (0, 131, 143),
    ]
    idx = 0
    for r in range(rows):
        for c in range(cols):
            if idx >= filled_cells:
                break
            x0 = round(c * width / cols)
            x1 = round((c + 1) * width / cols)
            y0 = round(r * height / rows)
            y1 = round((r + 1) * height / rows)
            color = palette[(idx + r) % len(palette)]
            # Distinct outer border + colored body + inner white frame + center emblem
            draw.rectangle(
                [x0 + 2, y0 + 2, x1 - 3, y1 - 3], fill=color, outline=(25, 25, 25), width=4
            )
            cx0, cy0 = x0 + 24, y0 + 28
            cx1, cy1 = x1 - 24, y1 - 28
            draw.rectangle(
                [cx0, cy0, cx1, cy1], fill=(245, 236, 215), outline=(60, 45, 30), width=3
            )
            mx = (x0 + x1) // 2
            my = (y0 + y1) // 2
            draw.ellipse(
                [mx - 36, my - 36, mx + 36, my + 36], fill=color, outline=(20, 20, 20), width=3
            )
            idx += 1
    img.save(out_path, format="PNG")
    img.close()


def _build_draft_with_web_notes(
    game_id: str,
    *,
    web_notes: list[dict[str, Any]] | None = None,
    leak_term: bool = False,
) -> dict[str, Any]:
    rule_text = (
        "触发动作（泄露 CommercialSecretGame 词）。"
        if leak_term
        else "支付 1 点{{TOKEN_RES}}后可将{{CARD_01}}打入场中。"
    )
    return {
        "schemaVersion": 1,
        "gameId": game_id,
        "clauses": {
            "gameId": game_id,
            "schemaVersion": 1,
            "clauses": [
                {
                    "clauseId": "R-CORE-01",
                    "category": "turn",
                    "titleTemplate": "打出卡牌",
                    "ruleTemplate": rule_text,
                    "testable": True,
                }
            ],
        },
        "ambiguities": {"gameId": game_id, "schemaVersion": 1, "items": []},
        "publicSummary": {
            "gameId": game_id,
            "schemaVersion": 1,
            "titleTemplate": "{{GAME_TITLE}}摘要",
            "sections": [
                {
                    "clauseId": "R-CORE-01",
                    "headingTemplate": "基本流程",
                    "summaryTemplate": "消耗{{TOKEN_RES}}打出{{CARD_01}}。",
                }
            ],
        },
        "slots": {
            "gameId": game_id,
            "schemaVersion": 1,
            "defaultStrings": {
                "GAME_TITLE": "中性生态构筑",
                "CARD_01": "基础栖息卡",
                "TOKEN_RES": "行动点",
            },
            "slots": [
                {
                    "slotId": "CARD_01",
                    "assetType": "card",
                    "aspectRatio": 0.644,
                    "allowedRenderModes": ["artwork-only", "full-card"],
                    "placeholder": {
                        "label": "基础栖息卡",
                        "colorGroup": "emerald",
                        "symbol": "C01",
                    },
                }
            ],
        },
        "deThemeMap": {
            "schemaVersion": 1,
            "gameId": game_id,
            "forbiddenTerms": ["CommercialSecretGame"],
            "mappings": [
                {
                    "key": "CARD_01",
                    "neutralLabel": "基础栖息卡",
                    "originalTerms": ["SecretOakTree"],
                    "category": "card",
                }
            ],
        },
        "stateMachineMermaid": "stateDiagram-v2\n  [*] --> TURN\n  TURN --> [*]",
        "missingComponents": [],
        "webResearchNotes": web_notes if web_notes is not None else [],
        "renderingRecommendation": {
            "recommendedStack": "html5-canvas-2d",
            "category": "卡牌构筑类",
            "rationale": "全视口 2D 舞台配合透明语义层。",
            "alternatives": ["pixijs"],
        },
        "complexity": {
            "rulebookPages": 10,
            "entityCount": 24,
            "interactiveModuleCount": 3,
            "suggestedOrchestration": "sequential",
            "notes": "",
        },
    }


def test_uuid_auto_init_registry_list_and_copyright_resolution(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo = _make_repo(tmp_path)
    secret_input = repo / "inputs" / "commercial-secret-box"
    write_synthetic_pdf(
        secret_input / "rule-book" / "manual.pdf",
        [
            "Unique rulebook prose alpha beta gamma delta epsilon zeta eta theta iota kappa lambda."
        ],
    )

    root_args = ["--repo-root", str(repo)]

    # Missing input-dir rejected atomically before state or registry write
    rc, err = _run_json(capsys, [*root_args, "init", "--input-dir", "inputs/does-not-exist"])
    assert rc == 1
    assert err["ok"] is False
    assert not registry_file_path(repo).exists()

    # --alias without --input-dir rejected
    rc, err = _run_json(capsys, [*root_args, "init", "--alias", "only-alias"])
    assert rc == 1
    assert "--input-dir" in err["error"]

    # Auto-UUID init with --input-dir and --alias
    rc, init_out = _run_json(
        capsys,
        [
            *root_args,
            "init",
            "--input-dir",
            "inputs/commercial-secret-box",
            "--alias",
            "本机私有简称",
            "--notes",
            "仅本地可见",
        ],
    )
    assert rc == 0
    gid = init_out["gameId"]
    assert is_uuid_game_id(gid)
    assert init_out["localRegistry"]["inputDir"] == "inputs/commercial-secret-box"
    assert init_out["localRegistry"]["localAlias"] == "本机私有简称"

    # State file under games/<uuid>/ has ZERO leakage of folder name or alias
    state_text = (repo / "games" / gid / ".pipeline-state.json").read_text(encoding="utf-8")
    assert "commercial-secret-box" not in state_text
    assert "本机私有简称" not in state_text

    # list-local-games returns the registered mapping
    rc, list_out = _run_json(capsys, [*root_args, "list-local-games"])
    assert rc == 0
    assert list_out["count"] == 1
    assert list_out["games"][0]["gameId"] == gid
    assert list_out["games"][0]["isUuid"] is True
    assert list_out["games"][0]["inputDirExists"] is True
    assert list_out["games"][0]["stateExists"] is True

    # check-copyright resolves mapped inputs/<commercial-secret-box> automatically via registry
    leaked_src = repo / "games" / gid / "rules" / "src" / "engine.ts"
    leaked_src.parent.mkdir(parents=True, exist_ok=True)
    leaked_src.write_text(
        '// alpha beta gamma delta epsilon zeta eta theta iota kappa lambda\n',
        encoding="utf-8",
    )
    report = run_copyright_check(repo, game_id=gid)
    assert report.passed is False
    assert any(f.check == "ngram-similarity" for f in report.findings)
    # Finding message MUST NOT leak commercial folder name
    for finding in report.findings:
        assert "commercial-secret-box" not in finding.message


def test_registry_worktree_fallback(tmp_path: Path) -> None:
    main_repo = _make_repo(tmp_path)
    priv_dir = main_repo / "inputs" / "private-dataset"
    priv_dir.mkdir(parents=True)

    gid = generate_game_uuid()
    register_local_game(main_repo, gid, "inputs/private-dataset", local_alias="main-alias")

    worktree = main_repo / ".worktrees" / "feat-demo"
    worktree.mkdir(parents=True)
    (worktree / "pnpm-workspace.yaml").write_text("packages:\n  - packages/*\n", encoding="utf-8")
    (worktree / "AGENTS.md").write_text("# Root Charter\n", encoding="utf-8")

    # From inside worktree, lookup, list, & resolve_input_dir seamlessly see main repo's registry
    rec = lookup_local_game(worktree, gid)
    assert rec is not None
    assert rec.localAlias == "main-alias"
    assert resolve_input_dir(GamePaths(worktree, gid)) == priv_dir.resolve()
    wt_entries = list_local_games(worktree)
    assert len(wt_entries) == 1
    assert wt_entries[0]["gameId"] == gid
    assert len(list_local_games(main_repo)) == 1


def test_check_readiness_l0_l1_l2_and_auto_grid_inference(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo = _make_repo(tmp_path)
    root_args = ["--repo-root", str(repo)]

    # 1. Missing directory -> BLOCKED (rc=1)
    rc, blocked_missing = _run_json(
        capsys, [*root_args, "check-readiness", "--input-dir", "inputs/missing"]
    )
    assert rc == 1
    assert blocked_missing["ready"] is False
    assert blocked_missing["verdict"] == "BLOCKED"

    # 2. Only L2 thumbnail + L1 standalone image (no rulebook) -> BLOCKED (rc=1)
    no_rb_dir = repo / "inputs" / "no-rulebook"
    write_synthetic_png(no_rb_dir / "thumbnails" / "thumb.png", 256, 256)
    write_synthetic_png(no_rb_dir / "assets" / "Images" / "board.png", 800, 600)
    rc, blocked_no_rb = _run_json(
        capsys, [*root_args, "check-readiness", "--input-dir", "inputs/no-rulebook"]
    )
    assert rc == 1
    assert blocked_no_rb["ready"] is False
    assert blocked_no_rb["l2Ignored"]["count"] == 1
    assert blocked_no_rb["missingL0"]

    # 3. Single rulebook only (no card table / sheets) -> READY_WITH_WARNINGS + webSearchRecommended
    single_rb_dir = repo / "inputs" / "single-rb"
    write_synthetic_pdf(
        single_rb_dir / "rules.pdf",
        ["Rules overview. " * 30],
    )
    rc, single_out = _run_json(
        capsys, [*root_args, "check-readiness", "--input-dir", "inputs/single-rb"]
    )
    assert rc == 0
    assert single_out["ready"] is True
    assert single_out["verdict"] == "READY_WITH_WARNINGS"
    assert single_out["webSearchRecommended"] is True

    # 4. Corrupt PDF -> BLOCKED (rc=1) without unhandled crash
    corrupt_dir = repo / "inputs" / "corrupt-pdf"
    (corrupt_dir / "rule-book").mkdir(parents=True)
    (corrupt_dir / "rule-book" / "broken.pdf").write_bytes(b"NOT A REAL PDF FILE")
    rc, corrupt_out = _run_json(
        capsys, [*root_args, "check-readiness", "--input-dir", "inputs/corrupt-pdf"]
    )
    assert rc == 1
    assert corrupt_out["ready"] is False
    assert corrupt_out["l0Checks"][0]["status"] == "fail"

    # 5. Real-world layout: rule-book/ (2 PDFs) + assets/Images/ (2 6x3 sheets + board + backdrop)
    #    + assets/Models/ (.obj) + thumbnails/ + covers/
    real_dir = repo / "inputs" / "real-world-pack"
    write_synthetic_pdf(
        real_dir / "rule-book" / "core.pdf",
        ["Page 1 setup rules. " * 20, "Page 2 actions and scoring. " * 20],
    )
    write_synthetic_pdf(
        real_dir / "rule-book" / "appendix.pdf",
        ["Appendix card list entry one. " * 20],
    )
    _write_synthetic_card_sheet(
        real_dir / "assets" / "Images" / "sheet-01.png", filled_cells=18
    )
    _write_synthetic_card_sheet(
        real_dir / "assets" / "Images" / "sheet-02.png", width=1994, height=1548, filled_cells=5
    )
    write_synthetic_png(real_dir / "assets" / "Images" / "clearing-board.png", 3200, 600)
    write_synthetic_png(real_dir / "assets" / "Images" / "table-backdrop.png", 2200, 1300)
    (real_dir / "assets" / "Models").mkdir(parents=True)
    (real_dir / "assets" / "Models" / "marker.obj").write_text(
        "o Marker\nv 0 0 0\n", encoding="utf-8"
    )
    write_synthetic_png(real_dir / "thumbnails" / "preview.png", 300, 300)
    write_synthetic_png(real_dir / "covers" / "box.jpg", 600, 800)

    rc, real_out = _run_json(
        capsys, [*root_args, "check-readiness", "--input-dir", "inputs/real-world-pack"]
    )
    assert rc == 0
    assert real_out["ready"] is True
    assert real_out["verdict"] == "READY_WITH_WARNINGS"  # .obj conversion notice
    assert real_out["webSearchRecommended"] is False
    assert real_out["l0Checks"][0]["status"] == "pass"
    assert real_out["l0Checks"][0]["metrics"]["totalPages"] == 3
    assert real_out["l0Checks"][1]["status"] == "pass"
    assert real_out["l0Checks"][1]["metrics"]["detectedCardCells"] == 23

    l1 = real_out["l1Assets"]
    assert len(l1["spriteSheetGroups"]) == 1
    assert l1["spriteSheetGroups"][0]["grid"] == "6x3"
    assert l1["spriteSheetGroups"][0]["gridSource"] == "inferred"
    assert l1["spriteSheetGroups"][0]["nonBlankCells"] == 23
    assert l1["spriteSheetGroups"][0]["blankCells"] == 13
    assert l1["standaloneImagesCount"] == 2
    assert l1["models3dCount"] == 1
    assert l1["models3dNeedConversion"] == ["assets/Models/marker.obj"]
    assert real_out["l2Ignored"]["count"] == 2
    assert not (repo / "games").exists()
    assert not (repo / "data").exists()

    # Invalid --sheet-grid rejected cleanly (including empty string & 1x1)
    with pytest.raises(ValueError, match="sheet-grid"):
        parse_sheet_grid("1x1")
    with pytest.raises(ValueError, match="sheet-grid"):
        parse_sheet_grid("")
    with pytest.raises(ValueError, match="sheet-grid"):
        parse_sheet_grid("bad")
    assert parse_sheet_grid("1x4") == (1, 4)

    rc, empty_grid_err = _run_json(
        capsys,
        [
            *root_args,
            "check-readiness",
            "--input-dir",
            "inputs/real-world-pack",
            "--sheet-grid",
            "",
        ],
    )
    assert rc == 1
    assert "sheet-grid" in empty_grid_err["error"]


def test_prepare_inputs_real_world_layout_slices_sheets_and_ignores_l2(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    real_dir = repo / "inputs" / "real-world-pack"
    write_synthetic_pdf(real_dir / "rule-book" / "core.pdf", ["Setup rules text.", "Turn rules."])
    _write_synthetic_card_sheet(real_dir / "assets" / "Images" / "deck-a.png", filled_cells=18)
    _write_synthetic_card_sheet(real_dir / "assets" / "Images" / "deck-b.png", filled_cells=4)
    write_synthetic_png(real_dir / "assets" / "Images" / "board.png", 1600, 400)
    (real_dir / "assets" / "Models").mkdir(parents=True)
    (real_dir / "assets" / "Models" / "token.obj").write_text("o Token\n", encoding="utf-8")
    write_synthetic_png(real_dir / "thumbnails" / "thumb.png", 200, 200)

    gid = generate_game_uuid()
    register_local_game(repo, gid, "inputs/real-world-pack")
    paths = GamePaths(repo, gid)

    manifest = prepare_inputs(paths, dpi=72, chunk_size=8)
    assert manifest["totalPages"] == 2
    assert manifest["totalSpriteSheetCells"] == 22
    assert len(manifest["spriteSheets"]) == 2
    assert manifest["orchestrationHint"] == "run_workflow_parallel"
    assert len(manifest["referenceImages"]) == 1  # only board.png; sheets & thumb excluded
    assert manifest["referenceImages"][0]["fileName"] == "board.png"
    assert len(manifest["models3d"]) == 1
    assert manifest["models3d"][0]["needsGlbConversion"] is True
    assert len(manifest["ignoredL2Files"]) == 1

    # Verify actual cropped PNG count on disk matches 22 non-blank cards
    sheets_dir = paths.work_dir / "prepared" / "sheets"
    cropped_pngs = sorted(sheets_dir.rglob("*.png"))
    assert len(cropped_pngs) == 22

    # --no-slice-sheets skips cropping
    manifest_no_slice = prepare_inputs(paths, dpi=72, slice_sheets=False)
    assert manifest_no_slice["totalSpriteSheetCells"] == 0
    assert manifest_no_slice["spriteSheets"] == []
    assert manifest_no_slice["orchestrationHint"] == "sequential"
    assert not sheets_dir.exists()

    # Single landscape card sheet with explicit sheet_grid + corrupt image tolerance
    single_dir = repo / "inputs" / "single-sheet"
    write_synthetic_pdf(single_dir / "rules.pdf", ["Rules."])
    _write_synthetic_card_sheet(
        single_dir / "deck.png", width=900, height=400, cols=3, rows=2, filled_cells=5
    )
    (single_dir / "corrupt-extra.png").write_bytes(b"NOT A VALID PNG")
    gid2 = generate_game_uuid()
    register_local_game(repo, gid2, "inputs/single-sheet")
    m2 = prepare_inputs(GamePaths(repo, gid2), dpi=72, sheet_grid=(3, 2))
    assert m2["totalSpriteSheetCells"] == 5
    assert m2["spriteSheets"][0]["gridSource"] == "explicit"
    assert len(m2["skippedVisualFiles"]) == 1
    assert m2["skippedVisualFiles"][0]["path"].endswith("corrupt-extra.png")


def test_web_research_notes_strict_1a_isolation_validation_and_rollback(tmp_path: Path) -> None:
    repo = _make_repo(tmp_path)
    gid = generate_game_uuid()
    paths = GamePaths(repo, gid)

    # Rejects raw URL inside neutralSummary
    with pytest.raises(ValidationError, match="neutralSummary"):
        WebResearchEntry(
            researchId="WEB-01",
            authorityLevel="official_faq_errata",
            confidence="high",
            affectedClauseIds=["R-CORE-01"],
            neutralSummary="详见 https://example.com/secret-game-faq 裁定。",
            query="secret game faq",
            url="https://example.com/secret-game-faq",
        )

    # Rejects duplicate researchId
    dup_note = {
        "researchId": "WEB-01",
        "authorityLevel": "official_faq_errata",
        "confidence": "high",
        "affectedClauseIds": ["R-CORE-01"],
        "neutralSummary": "同回合允许连续打出多张{{CARD_01}}。",
        "query": "CommercialSecretGame official faq",
        "url": "https://publisher.example/commercial-secret-game/faq",
        "retrievedAt": "2026-12-17T08:00:00Z",
    }
    with pytest.raises(ValidationError, match="Duplicate webResearchNotes"):
        PhaseADraftBundle.model_validate(
            _build_draft_with_web_notes(gid, web_notes=[dup_note, dup_note])
        )

    # Rejects undeclared template key in neutralSummary
    bad_key_note = dict(dup_note, neutralSummary="需要消耗{{UNDECLARED_WEB_KEY}}。")
    bad_draft = paths.work_dir / "bad-web-draft.json"
    bad_draft.parent.mkdir(parents=True, exist_ok=True)
    bad_draft.write_text(
        json.dumps(_build_draft_with_web_notes(gid, web_notes=[bad_key_note]), ensure_ascii=False),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="UNDECLARED_WEB_KEY"):
        ingest_spec(paths, bad_draft)
    assert not paths.web_research_file.exists()

    # Rollback removes web-research.local.json when copyright checker fails
    leaked_draft = paths.work_dir / "leaked-web-draft.json"
    leaked_draft.write_text(
        json.dumps(
            _build_draft_with_web_notes(gid, web_notes=[dup_note], leak_term=True),
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    with pytest.raises(ValueError, match="Copyright check failed"):
        ingest_spec(
            paths,
            leaked_draft,
            copyright_checker=lambda p: run_copyright_check(p.repo_root, game_id=p.game_id),
        )
    assert not paths.web_research_file.exists()
    assert not paths.phase_a_review_file.exists()

    # Clean draft writes raw query/url ONLY to data/pipeline/<uuid>/web-research.local.json
    clean_draft = paths.work_dir / "clean-web-draft.json"
    clean_draft.write_text(
        json.dumps(_build_draft_with_web_notes(gid, web_notes=[dup_note]), ensure_ascii=False),
        encoding="utf-8",
    )
    summary = ingest_spec(
        paths,
        clean_draft,
        copyright_checker=lambda p: run_copyright_check(p.repo_root, game_id=p.game_id),
    )
    assert summary["webResearchCount"] == 1
    assert paths.web_research_file.is_file()
    local_web = json.loads(paths.web_research_file.read_text(encoding="utf-8"))
    assert local_web["notes"][0]["url"] == "https://publisher.example/commercial-secret-game/faq"

    # Committable phase-a-review.md has neutral summary, ZERO URLs, ZERO queries
    review_md = paths.phase_a_review_file.read_text(encoding="utf-8")
    assert "WEB-01" in review_md
    assert "官方 FAQ/勘误" in review_md
    assert "同回合允许连续打出多张基础栖息卡。" in review_md
    assert "web-research.local.json" in review_md
    assert "https://publisher.example" not in review_md
    assert "CommercialSecretGame" not in review_md
    assert "commercial-secret-game" not in review_md

    # Re-ingesting offline draft removes stale web-research.local.json
    offline_draft = paths.work_dir / "offline-draft.json"
    offline_draft.write_text(
        json.dumps(_build_draft_with_web_notes(gid, web_notes=[]), ensure_ascii=False),
        encoding="utf-8",
    )
    summary_offline = ingest_spec(paths, offline_draft)
    assert summary_offline["webResearchCount"] == 0
    assert summary_offline["webResearchPath"] is None
    assert not paths.web_research_file.exists()
    assert "未执行联网检索补录" in paths.phase_a_review_file.read_text(encoding="utf-8")

    # Sanity check check_readiness raises when neither --game nor --input-dir given
    with pytest.raises(ValueError, match="Either paths"):
        check_readiness()


def test_register_local_game_inside_worktree_mirrors_to_main_repo(tmp_path: Path) -> None:
    main_repo = _make_repo(tmp_path / "main-mirror")
    worktree_repo = main_repo / ".worktrees" / "game-demo"
    worktree_repo.mkdir(parents=True, exist_ok=True)
    (worktree_repo / "pnpm-workspace.yaml").write_text(
        "packages:\n  - packages/*\n", encoding="utf-8"
    )
    (worktree_repo / "AGENTS.md").write_text("# Root Charter\n", encoding="utf-8")

    input_dir = main_repo / "inputs" / "private-box"
    input_dir.mkdir(parents=True, exist_ok=True)

    gid = generate_game_uuid()
    register_local_game(worktree_repo, gid, input_dir, local_alias="mirror-test")

    # Both worktree registry and main repo registry retain the mapping after worktree removal.
    assert registry_file_path(worktree_repo).is_file()
    assert registry_file_path(main_repo).is_file()
    main_rec = lookup_local_game(main_repo, gid)
    assert main_rec is not None
    assert main_rec.inputDir == "inputs/private-box"
    assert main_rec.localAlias == "mirror-test"
    assert resolve_input_dir(GamePaths(main_repo, gid)) == input_dir.resolve()
