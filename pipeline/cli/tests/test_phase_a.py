"""Offline unit and integration tests for Phase A prepare, ingest, FTS5, and review rendering."""

from __future__ import annotations

import json
import shutil
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from pdf_fixture import write_synthetic_pdf, write_synthetic_png

from tgf_pipeline.paths import GamePaths, resolve_repo_root
from tgf_pipeline.phase_a import (
    build_fts_index,
    extract_template_keys,
    ingest_spec,
    prepare_inputs,
    query_kb,
    render_phase_a_review,
    resolve_ambiguity,
    validate_template_keys,
)
from tgf_pipeline.schemas import ASSET_TYPES, AmbiguitiesFile, PhaseADraftBundle
from tgf_pipeline.state import GateApprovalError, approve_gate1, init_state

WORKTREE_ROOT = Path(__file__).resolve().parents[3]


def _make_fake_repo(tmp_path: Path, game_id: str = "synth-game") -> tuple[Path, GamePaths]:
    repo_root = tmp_path / "repo"
    repo_root.mkdir(parents=True, exist_ok=True)
    (repo_root / "pnpm-workspace.yaml").write_text("packages:\n  - packages/*\n", encoding="utf-8")
    (repo_root / "AGENTS.md").write_text("# Root Charter\n", encoding="utf-8")
    return repo_root, GamePaths(repo_root, game_id)


def _create_synthetic_pdf(pdf_path: Path, page_texts: list[str]) -> None:
    write_synthetic_pdf(pdf_path, page_texts)


def _create_synthetic_png(png_path: Path, width: int, height: int) -> None:
    write_synthetic_png(png_path, width, height, color=(180, 180, 180))


def _make_valid_draft_dict(
    game_id: str = "synth-game",
    *,
    extra_clause_text: str | None = None,
    orchestration: str = "sequential",
) -> dict[str, Any]:
    rule_card_01 = extra_clause_text or (
        "费用 2 {{TOKEN_RES}}。部署或触发即时效果，对目标造成 3 点{{ICON_ATK}}伤害"
        "（优先扣减{{TOKEN_SHD}}，再扣减{{TOKEN_HP}}）。"
    )
    return {
        "schemaVersion": 1,
        "gameId": game_id,
        "clauses": {
            "gameId": game_id,
            "schemaVersion": 1,
            "clauses": [
                {
                    "clauseId": "R-TURN-01",
                    "category": "turn",
                    "titleTemplate": "掷骰与摸牌阶段",
                    "ruleTemplate": (
                        "当前行动玩家先执行掷骰获取{{TOKEN_RES}}或{{TOKEN_SHD}}，"
                        "随后在主阶段可执行摸牌与出牌。"
                    ),
                    "testable": True,
                },
                {
                    "clauseId": "R-CARD-01",
                    "category": "card",
                    "titleTemplate": "{{CARD_01}}",
                    "ruleTemplate": rule_card_01,
                    "testable": True,
                },
                {
                    "clauseId": "R-ZONE-01",
                    "category": "board",
                    "titleTemplate": "{{ZONE_FRONTLINE}}结算",
                    "ruleTemplate": (
                        "位于{{ZONE_FRONTLINE}}的单位在回合结束时施加 1 点{{ICON_ATK}}伤害，"
                        "可被{{TOKEN_SHD}}抵消。"
                    ),
                    "testable": True,
                },
            ],
        },
        "ambiguities": {
            "gameId": game_id,
            "schemaVersion": 1,
            "items": [
                {
                    "ambiguityId": "AMB-01",
                    "clauseId": "R-CARD-01",
                    "questionTemplate": "若{{TOKEN_SHD}}超过本次伤害，多余护盾是否跨回合保留？",
                    "resolutionTemplate": None,
                    "status": "open",
                },
                {
                    "ambiguityId": "AMB-02",
                    "clauseId": "R-TURN-01",
                    "questionTemplate": "牌库为空时摸牌如何处理？",
                    "resolutionTemplate": "自动将弃牌堆洗混为新牌库后继续摸牌。",
                    "status": "resolved",
                },
            ],
        },
        "publicSummary": {
            "gameId": game_id,
            "schemaVersion": 1,
            "titleTemplate": "{{GAME_TITLE}} — 规则概要",
            "sections": [
                {
                    "clauseId": "R-TURN-01",
                    "headingTemplate": "回合流程",
                    "summaryTemplate": "掷骰、摸牌并支付{{TOKEN_RES}}使用手牌。",
                },
                {
                    "clauseId": "R-ZONE-01",
                    "headingTemplate": "{{ZONE_FRONTLINE}}说明",
                    "summaryTemplate": "{{ZONE_FRONTLINE}}单位每回合结算{{ICON_ATK}}伤害。",
                },
            ],
        },
        "slots": {
            "gameId": game_id,
            "schemaVersion": 1,
            "defaultStrings": {
                "GAME_TITLE": "合成策略对决",
                "CARD_01": "突击卡牌 01",
                "TOKEN_HP": "生命",
                "TOKEN_RES": "资源",
                "TOKEN_SHD": "护盾",
                "ICON_ATK": "攻击",
                "ZONE_FRONTLINE": "前线区",
                "MINI_01": "先锋棋子",
            },
            "slots": [
                {
                    "slotId": "CARD_01",
                    "assetType": "card",
                    "aspectRatio": 0.714,
                    "allowedRenderModes": ["artwork-only", "full-card"],
                    "safeArea": {"inset": 0.08},
                    "placeholder": {
                        "label": "突击卡牌 01",
                        "colorGroup": "crimson",
                        "symbol": "C01",
                        "descriptionTemplate": "造成 3 点{{ICON_ATK}}伤害，先扣{{TOKEN_SHD}}",
                    },
                },
                {
                    "slotId": "ZONE_FRONTLINE",
                    "assetType": "board-zone",
                    "aspectRatio": 2.5,
                    "allowedRenderModes": ["artwork-only"],
                    "placeholder": {
                        "label": "前线区",
                        "colorGroup": "amber",
                        "symbol": "FRONT",
                        "descriptionTemplate": "部署攻击单位至{{ZONE_FRONTLINE}}",
                    },
                },
                {
                    "slotId": "TOKEN_SHD",
                    "assetType": "token",
                    "aspectRatio": 1.0,
                    "allowedRenderModes": ["artwork-only"],
                    "placeholder": {
                        "label": "护盾",
                        "colorGroup": "sky",
                        "symbol": "SHD",
                    },
                },
                {
                    "slotId": "MINI_01",
                    "assetType": "model-3d",
                    "aspectRatio": 1.0,
                    "allowedRenderModes": ["artwork-only"],
                    "placeholder": {
                        "label": "先锋棋子",
                        "colorGroup": "indigo",
                        "symbol": "M01",
                    },
                    "model3dMeta": {
                        "boundsCm": [2.5, 2.5, 4.0],
                        "upAxis": "Y",
                        "pivot": "bottom-center",
                        "allowedFormats": ["glb", "gltf"],
                        "maxTriangles": 5000,
                    },
                },
            ],
        },
        "deThemeMap": {
            "gameId": game_id,
            "schemaVersion": 1,
            "forbiddenTerms": ["SecretBrandName", "ForbiddenGuild"],
            "mappings": [
                {
                    "key": "CARD_01",
                    "neutralLabel": "突击卡牌 01",
                    "originalTerms": ["ArcaneBladeX", "CrimsonSlashOrigin"],
                    "category": "card",
                },
                {
                    "key": "ZONE_FRONTLINE",
                    "neutralLabel": "前线区",
                    "originalTerms": ["VanguardCitadel"],
                    "category": "zone",
                },
            ],
        },
        "stateMachineMermaid": (
            "stateDiagram-v2\n"
            "  [*] --> ROLL\n"
            "  ROLL --> MAIN\n"
            "  MAIN --> END\n"
            "  END --> [*]"
        ),
        "missingComponents": [
            {
                "componentId": "COMP-07",
                "description": "缺少扩展指示物背面尺寸参数",
                "severity": "blocking",
            },
            {
                "componentId": "COMP-12",
                "description": "可选桌面装饰贴图参考图待补拍",
                "severity": "optional",
            },
        ],
        "renderingRecommendation": {
            "recommendedStack": "canvas-2d",
            "category": "手牌驱动与卡牌对战类",
            "rationale": "扇形手牌与阵地演出适合全视口 Canvas 2D 舞台配合透明语义交互层。",
            "alternatives": ["pixijs", "threejs"],
        },
        "complexity": {
            "rulebookPages": 18 if orchestration != "sequential" else 8,
            "entityCount": 36 if orchestration != "sequential" else 12,
            "interactiveModuleCount": 4,
            "suggestedOrchestration": orchestration,
            "notes": "实体规模中等，建议按模块拆分规则验证。",
        },
    }


def test_prepare_inputs_pdf_csv_reference_and_isolation(tmp_path: Path) -> None:
    repo_root, paths = _make_fake_repo(tmp_path, "synth-game")

    # Missing inputs dir -> FileNotFoundError
    with pytest.raises(FileNotFoundError):
        prepare_inputs(paths)

    # Empty inputs dir -> ValueError
    paths.inputs_dir.mkdir(parents=True)
    with pytest.raises(ValueError, match="empty|no supported"):
        prepare_inputs(paths)

    # Populate synthetic rulebook PDF (2 pages), MD, scanned PNG, CSV/JSON/MD components, PNG ref
    _create_synthetic_pdf(
        paths.inputs_dir / "rulebook" / "core-rules.pdf",
        [
            "Page 1: Setup and Turn Flow. Roll die to gain resources.",
            "Page 2: Frontline combat and shield absorption rules.",
        ],
    )
    (paths.inputs_dir / "rulebook" / "errata.md").write_text(
        "# Errata\nDraw cap is 6 cards.\n", encoding="utf-8"
    )
    _create_synthetic_png(paths.inputs_dir / "rulebook" / "scan-p3.png", 400, 600)

    (paths.inputs_dir / "components").mkdir(parents=True, exist_ok=True)
    (paths.inputs_dir / "components" / "cards.csv").write_text(
        "id,cost,copies\nCARD_01,2,3\nCARD_02,1,3\n", encoding="utf-8"
    )
    (paths.inputs_dir / "components" / "tokens.json").write_text(
        json.dumps([{"id": "TOKEN_HP", "count": 20}], ensure_ascii=False), encoding="utf-8"
    )
    (paths.inputs_dir / "components" / "notes.md").write_text(
        "Box includes 1 six-sided die.\n", encoding="utf-8"
    )
    _create_synthetic_png(paths.inputs_dir / "reference" / "card-sample.png", 500, 700)

    manifest = prepare_inputs(paths, dpi=150, chunk_size=8)

    prepared_dir = paths.work_dir / "prepared"
    assert (prepared_dir / "manifest.json").is_file()
    assert (prepared_dir / "pages-text.json").is_file()
    assert (prepared_dir / "components-summary.json").is_file()
    assert (prepared_dir / "pages" / "core-rules-p001.png").is_file()
    assert (prepared_dir / "pages" / "core-rules-p002.png").is_file()
    assert not paths.game_dir.exists()

    assert manifest["totalPages"] == 4  # 2 PDF pages + 1 MD + 1 scan PNG
    assert manifest["orchestrationHint"] == "sequential"
    assert len(manifest["chunkPlan"]) == 1
    assert manifest["chunkPlan"][0]["pages"] == [1, 2, 3, 4]

    # Check reference image exact pixel dimensions & aspect ratio
    assert len(manifest["referenceImages"]) == 1
    ref_img = manifest["referenceImages"][0]
    assert ref_img["width"] == 500
    assert ref_img["height"] == 700
    assert ref_img["aspectRatio"] == round(500 / 700, 4)

    # Check extracted text
    pages_payload = json.loads((prepared_dir / "pages-text.json").read_text(encoding="utf-8"))
    all_text = "\n".join(p["text"] for p in pages_payload["pages"])
    assert "Setup and Turn Flow" in all_text
    assert "Frontline combat" in all_text
    assert "Draw cap is 6 cards." in all_text

    # Check parsed components
    comp_payload = json.loads(
        (prepared_dir / "components-summary.json").read_text(encoding="utf-8")
    )
    by_kind = {item["kind"]: item for item in comp_payload["files"]}
    assert by_kind["csv"]["headers"] == ["id", "cost", "copies"]
    assert len(by_kind["csv"]["rows"]) == 2
    assert by_kind["csv"]["rows"][0]["id"] == "CARD_01"
    assert by_kind["json"]["data"] == [{"id": "TOKEN_HP", "count": 20}]
    assert "six-sided die" in by_kind["text"]["text"]


def test_prepare_inputs_orchestration_hint_threshold_at_16_pages(tmp_path: Path) -> None:
    _, paths_15 = _make_fake_repo(tmp_path / "r15", "game-15")
    _create_synthetic_pdf(
        paths_15.inputs_dir / "rulebook" / "manual.pdf",
        [f"Page {i}" for i in range(1, 16)],
    )
    manifest_15 = prepare_inputs(paths_15, dpi=72, chunk_size=8)
    assert manifest_15["totalPages"] == 15
    assert manifest_15["orchestrationHint"] == "sequential"
    assert len(manifest_15["chunkPlan"]) == 2
    assert manifest_15["chunkPlan"][0]["pages"] == list(range(1, 9))
    assert manifest_15["chunkPlan"][1]["pages"] == list(range(9, 16))

    _, paths_16 = _make_fake_repo(tmp_path / "r16", "game-16")
    _create_synthetic_pdf(
        paths_16.inputs_dir / "rulebook" / "manual.pdf",
        [f"Page {i}" for i in range(1, 17)],
    )
    manifest_16 = prepare_inputs(paths_16, dpi=72, chunk_size=8)
    assert manifest_16["totalPages"] == 16
    assert manifest_16["orchestrationHint"] == "run_workflow_parallel"
    assert len(manifest_16["chunkPlan"]) == 2
    assert manifest_16["chunkPlan"][1]["pages"] == list(range(9, 17))


def test_extract_and_validate_template_keys_rejects_missing_key(tmp_path: Path) -> None:
    _, paths = _make_fake_repo(tmp_path, "synth-game")
    assert extract_template_keys("使用{{CARD_01}}消耗{{TOKEN_RES}}与{{CARD_01}}") == {
        "CARD_01",
        "TOKEN_RES",
    }

    bad_dict = _make_valid_draft_dict(
        "synth-game",
        extra_clause_text="触发{{UNDECLARED_KEY}}并消耗{{TOKEN_RES}}。",
    )
    bad_bundle = PhaseADraftBundle.model_validate(bad_dict)
    assert validate_template_keys(bad_bundle) == ["UNDECLARED_KEY"]

    draft_path = paths.work_dir / "phase-a-draft.json"
    draft_path.parent.mkdir(parents=True, exist_ok=True)
    draft_path.write_text(json.dumps(bad_dict, ensure_ascii=False), encoding="utf-8")

    with pytest.raises(ValueError, match="UNDECLARED_KEY"):
        ingest_spec(paths, draft_path)

    # Atomic rejection: nothing written to games/<id>/
    assert not paths.clauses_file.exists()
    assert not paths.slots_file.exists()
    assert not paths.phase_a_review_file.exists()


def test_ingest_spec_writes_all_artifacts_dethemes_review_and_invokes_checker(
    tmp_path: Path,
) -> None:
    _, paths = _make_fake_repo(tmp_path, "synth-game")
    draft_dict = _make_valid_draft_dict("synth-game", orchestration="swarm_candidate")
    draft_path = paths.work_dir / "phase-a-draft.json"
    draft_path.parent.mkdir(parents=True, exist_ok=True)
    draft_path.write_text(json.dumps(draft_dict, ensure_ascii=False), encoding="utf-8")

    checker_calls: list[GamePaths] = []

    def ok_checker(target_paths: GamePaths) -> dict[str, Any]:
        checker_calls.append(target_paths)
        return {"passed": True}

    summary = ingest_spec(paths, draft_path, copyright_checker=ok_checker)
    assert checker_calls == [paths]
    assert summary["gameId"] == "synth-game"
    assert summary["clauseCount"] == 3
    assert summary["slotCount"] == 4
    assert summary["openAmbiguities"] == 1
    assert summary["ftsIndexedRows"] > 0
    assert Path(summary["reviewPath"]) == paths.phase_a_review_file

    # All 5 JSON artifacts + review doc + FTS sqlite exist
    assert paths.clauses_file.is_file()
    assert paths.ambiguities_file.is_file()
    assert paths.public_summary_file.is_file()
    assert paths.slots_file.is_file()
    assert paths.de_theme_map_file.is_file()
    assert paths.phase_a_review_file.is_file()
    assert paths.fts_index_file.is_file()

    # Check phase-a-review.md content & strict 1A zero leakage
    review_md = paths.phase_a_review_file.read_text(encoding="utf-8")
    secret_terms = (
        "SecretBrandName",
        "ForbiddenGuild",
        "ArcaneBladeX",
        "CrimsonSlashOrigin",
        "VanguardCitadel",
    )
    for leaked in secret_terms:
        assert leaked not in review_md

    assert "```mermaid" in review_md
    assert "ROLL --> MAIN" in review_md
    for asset_type in ASSET_TYPES:
        assert f"`{asset_type}`" in review_md
    assert "COMP-07" in review_md
    assert "AMB-01" in review_md
    assert "AMB-02" in review_md
    assert "open" in review_md
    assert "resolved" in review_md
    assert "canvas-2d" in review_md
    assert "de-theme-map.local.json" in review_md
    assert "/swarm" in review_md
    assert (
        "uv run --project pipeline/cli tgf-pipeline approve-gate1 "
        "--game synth-game --framework canvas-2d"
    ) in review_md

    # Direct pure render check
    bundle = PhaseADraftBundle.model_validate(draft_dict)
    assert render_phase_a_review(bundle, paths) == review_md

    # Copyright checker failure raises ValueError clearly
    def failing_checker(_: GamePaths) -> dict[str, Any]:
        return {"passed": False, "summary": "Detected forbidden term leak"}

    with pytest.raises(ValueError, match="Detected forbidden term leak"):
        ingest_spec(paths, draft_path, copyright_checker=failing_checker)


def test_query_kb_supports_short_chinese_trigram_clause_id_detheme_and_special_chars(
    tmp_path: Path,
) -> None:
    _, paths = _make_fake_repo(tmp_path, "synth-game")

    # Query before build raises FileNotFoundError
    with pytest.raises(FileNotFoundError):
        query_kb(paths, "护盾")

    draft_dict = _make_valid_draft_dict("synth-game")
    draft_path = paths.work_dir / "phase-a-draft.json"
    draft_path.parent.mkdir(parents=True, exist_ok=True)
    draft_path.write_text(json.dumps(draft_dict, ensure_ascii=False), encoding="utf-8")
    ingest_spec(paths, draft_path)

    # 2-char Chinese queries (fallback table)
    for kw in ("护盾", "掷骰", "摸牌"):
        hits = query_kb(paths, kw)
        assert hits, f"Expected hits for 2-char Chinese query {kw!r}"
        assert set(hits[0].keys()) == {"source", "itemId", "title", "snippet", "neutralKey"}

    # 3+-char Chinese query (FTS5 trigram)
    frontline_hits = query_kb(paths, "前线区")
    assert any(
        h["itemId"] == "R-ZONE-01" or h["neutralKey"] == "ZONE_FRONTLINE"
        for h in frontline_hits
    )

    # Clause ID match
    clause_hits = query_kb(paths, "R-CARD-01")
    assert clause_hits
    assert clause_hits[0]["source"] == "clause"
    assert clause_hits[0]["itemId"] == "R-CARD-01"

    # Local original term from de-theme-map.local.json
    detheme_hits = query_kb(paths, "ArcaneBladeX")
    assert detheme_hits
    assert any(h["source"] == "de-theme" and h["neutralKey"] == "CARD_01" for h in detheme_hits)

    # Special FTS5 punctuation / operators never crash
    for tricky in ('OR "-:', '""', "NOT (AND) : * ^ -", "   "):
        res = query_kb(paths, tricky)
        assert isinstance(res, list)

    # Rebuild standalone works too
    rebuilt = build_fts_index(paths)
    assert rebuilt["indexedRows"] > 0
    assert rebuilt["hasDeThemeMap"] is True


def test_resolve_ambiguity_transitions_validates_keys_and_refreshes_fts(tmp_path: Path) -> None:
    _, paths = _make_fake_repo(tmp_path, "synth-game")
    draft_dict = _make_valid_draft_dict("synth-game")
    draft_path = paths.work_dir / "phase-a-draft.json"
    draft_path.parent.mkdir(parents=True, exist_ok=True)
    draft_path.write_text(json.dumps(draft_dict, ensure_ascii=False), encoding="utf-8")
    ingest_spec(paths, draft_path)

    # Rejects undeclared template key
    with pytest.raises(ValueError, match="UNKNOWN_TOKEN"):
        resolve_ambiguity(paths, "AMB-01", "多余{{UNKNOWN_TOKEN}}在回合结束时清零。")

    # Rejects missing ambiguity id
    with pytest.raises(ValueError, match="AMB-999"):
        resolve_ambiguity(paths, "AMB-999", "有效裁决。")

    # Valid resolution updates file & refreshes FTS
    result = resolve_ambiguity(
        paths,
        "AMB-01",
        "多余{{TOKEN_SHD}}在己方下一回合开始前清零，不跨轮次叠加。",
    )
    assert result["status"] == "resolved"
    assert result["openAmbiguities"] == 0
    assert result["ftsRefreshed"] is True

    reloaded = AmbiguitiesFile.model_validate_json(
        paths.ambiguities_file.read_text(encoding="utf-8")
    )
    amb_01 = next(item for item in reloaded.items if item.ambiguityId == "AMB-01")
    assert amb_01.status == "resolved"
    assert "跨轮次叠加" in (amb_01.resolutionTemplate or "")

    # Newly written resolution text is immediately searchable in refreshed FTS index
    hits = query_kb(paths, "跨轮次叠加")
    assert any(h["source"] == "ambiguity" and h["itemId"] == "AMB-01" for h in hits)


def test_phase_a_end_to_end_with_gate1_and_edge_cases(tmp_path: Path) -> None:
    _, paths = _make_fake_repo(tmp_path, "synth-game")

    # Invalid dpi / chunk_size
    with pytest.raises(ValueError, match="dpi"):
        prepare_inputs(paths, dpi=0)
    with pytest.raises(ValueError, match="chunk_size"):
        prepare_inputs(paths, chunk_size=0)

    # Missing draft path & mismatched gameId
    missing_draft = paths.work_dir / "missing.json"
    with pytest.raises(FileNotFoundError):
        ingest_spec(paths, missing_draft)

    other_draft = _make_valid_draft_dict("other-game")
    other_path = paths.work_dir / "other-draft.json"
    other_path.parent.mkdir(parents=True, exist_ok=True)
    other_path.write_text(json.dumps(other_draft, ensure_ascii=False), encoding="utf-8")
    with pytest.raises(ValueError, match="gameId"):
        ingest_spec(paths, other_path)

    # Ingest valid draft & test object-based copyright checker rejection
    draft_dict = _make_valid_draft_dict("synth-game")
    draft_path = paths.work_dir / "phase-a-draft.json"
    draft_path.write_text(json.dumps(draft_dict, ensure_ascii=False), encoding="utf-8")

    with pytest.raises(ValueError, match="Object leak report"):
        ingest_spec(
            paths,
            draft_path,
            copyright_checker=lambda _: SimpleNamespace(
                passed=False, summary="Object leak report"
            ),
        )

    ingest_spec(paths, draft_path)

    # Extra FTS5 query modes: case-insensitive, forbiddenTerms, mixed CJK tokens, 1-char, limit
    assert any(h["neutralKey"] == "CARD_01" for h in query_kb(paths, "arcanebladex"))
    assert any(h["source"] == "de-theme" for h in query_kb(paths, "SecretBrandName"))
    mixed_hits = query_kb(paths, "前线区 护盾")
    assert any(h["itemId"] == "R-ZONE-01" for h in mixed_hits)
    assert len(query_kb(paths, "盾", limit=2)) <= 2
    assert list(paths.kb_dir.glob("*.sqlite.tmp")) == []

    # Empty resolution rejected
    with pytest.raises(ValueError, match="empty"):
        resolve_ambiguity(paths, "AMB-01", "   ")

    # End-to-end Gate #1 transition: blocked while AMB-01 is open, passes after resolve_ambiguity
    init_state(paths)
    with pytest.raises(GateApprovalError, match="AMB-01"):
        approve_gate1(paths, rendering_stack="canvas-2d")

    # Also test resolve_ambiguity works when index.local.sqlite is absent
    paths.fts_index_file.unlink()
    res = resolve_ambiguity(paths, "AMB-01", "多余{{TOKEN_SHD}}在回合结束时归零。")
    assert res["ftsRefreshed"] is False
    assert res["openAmbiguities"] == 0

    state = approve_gate1(paths, rendering_stack="canvas-2d")
    assert state.gate1.approved is True
    assert state.phase == "B"


def test_review_doc_fallbacks_and_reference_duel_fts(tmp_path: Path) -> None:
    # Fallback review doc rendering with empty mermaid/missing/ambiguities
    _, synth_paths = _make_fake_repo(tmp_path / "fb", "fallback-game")
    fb_dict = _make_valid_draft_dict("fallback-game")
    fb_dict["stateMachineMermaid"] = ""
    fb_dict["missingComponents"] = []
    fb_dict["ambiguities"]["items"] = []
    fb_bundle = PhaseADraftBundle.model_validate(fb_dict)
    md = render_phase_a_review(fb_bundle, synth_paths)
    assert "```mermaid" in md
    assert "TURN_LOOP" in md
    assert "当前无缺失配件或待补录项" in md
    assert "当前未发现规则歧义" in md

    # Build and query FTS5 on real reference-duel files (copied into tmp_path, no de-theme map)
    real_root = resolve_repo_root(WORKTREE_ROOT)
    _, ref_paths = _make_fake_repo(tmp_path / "ref", "reference-duel")
    shutil.copytree(real_root / "games" / "reference-duel" / "rules" / "kb", ref_paths.kb_dir)
    ref_paths.assets_dir.mkdir(parents=True, exist_ok=True)
    shutil.copy2(
        real_root / "games" / "reference-duel" / "assets" / "slots.json",
        ref_paths.slots_file,
    )

    info = build_fts_index(ref_paths)
    assert info["hasDeThemeMap"] is False
    assert info["indexedRows"] >= 30

    hits = query_kb(ref_paths, "护盾")
    assert hits
    assert any(h["itemId"] == "R-CARD-01" for h in query_kb(ref_paths, "R-CARD-01"))
    assert any(h["neutralKey"] == "ZONE_FRONTLINE" for h in query_kb(ref_paths, "前线区"))


def test_query_kb_does_not_truncate_clauses_behind_many_slots(tmp_path: Path) -> None:
    _, paths = _make_fake_repo(tmp_path, "many-slots-game")
    draft_dict = _make_valid_draft_dict("many-slots-game")
    for idx in range(55):
        sid = f"CARD_EXTRA_{idx:02d}"
        draft_dict["slots"]["defaultStrings"][sid] = f"扩展卡牌 {idx:02d}"
        draft_dict["slots"]["slots"].append(
            {
                "slotId": sid,
                "assetType": "card",
                "aspectRatio": 0.714,
                "allowedRenderModes": ["artwork-only"],
                "placeholder": {
                    "label": f"扩展卡牌 {idx:02d}",
                    "colorGroup": "crimson",
                    "symbol": f"X{idx:02d}",
                    "descriptionTemplate": "造成 1 点攻击说明",
                },
            }
        )
    draft_path = paths.work_dir / "many-slots-draft.json"
    draft_path.parent.mkdir(parents=True, exist_ok=True)
    draft_path.write_text(json.dumps(draft_dict, ensure_ascii=False), encoding="utf-8")
    ingest_spec(paths, draft_path)

    hits = query_kb(paths, "攻击", limit=5)
    assert any(h["source"] == "clause" for h in hits)


def test_review_doc_quotes_spaced_framework_and_refreshes_ambiguities_and_cli_paths(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    repo_root, paths = _make_fake_repo(tmp_path / "spaced", "spaced-stack-game")
    (repo_root / ".gitignore").write_text(
        "inputs/\ndata/\n.worktrees/\n*.local.*\n*.sqlite\n.venv/\n", encoding="utf-8"
    )
    draft_dict = _make_valid_draft_dict("spaced-stack-game")
    draft_dict["renderingRecommendation"]["recommendedStack"] = (
        "HTML5 Canvas 2D + 透明语义 HUD 覆层"
    )
    rel_draft = Path("data/pipeline/spaced-stack-game/spaced-draft.json")
    abs_draft = repo_root / rel_draft
    abs_draft.parent.mkdir(parents=True, exist_ok=True)
    abs_draft.write_text(json.dumps(draft_dict, ensure_ascii=False), encoding="utf-8")

    from tgf_pipeline.main import cli_main

    # Run `ingest-spec` from a DIFFERENT cwd with relative `--draft` -> falls back to repo_root
    other_cwd = tmp_path / "elsewhere"
    other_cwd.mkdir()
    monkeypatch.chdir(other_cwd)
    rc = cli_main(
        [
            "--repo-root",
            str(repo_root),
            "ingest-spec",
            "--game",
            "spaced-stack-game",
            "--draft",
            str(rel_draft),
            "--json",
        ]
    )
    assert rc == 0
    _ = capsys.readouterr()

    review_before = paths.phase_a_review_file.read_text(encoding="utf-8")
    assert "--framework 'HTML5 Canvas 2D + 透明语义 HUD 覆层'" in review_before
    assert "待裁决（`open`）" in review_before

    # Resolving ambiguity automatically refreshes Section 4 in approval/phase-a-review.md
    res = resolve_ambiguity(paths, "AMB-01", "采用{{CARD_01}}先扣护盾再扣生命。")
    assert res["openAmbiguities"] == 0
    assert res["reviewRefreshed"] is True
    review_after = paths.phase_a_review_file.read_text(encoding="utf-8")
    assert "已裁决（`resolved`）" in review_after
    assert "采用突击卡牌 01先扣护盾再扣生命。" in review_after
    assert "待裁决（`open`）`0` 项，已裁决（`resolved`）`2` 项" in review_after
    assert "| 待裁决（`open`） |" not in review_after
    assert "放行审批门 #1 前须将全部" not in review_after


def test_prepare_inputs_clamps_upscale_without_downscaling_giant_pdf_page(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import tgf_pipeline.phase_a.prepare as prep_mod

    repo_root, paths = _make_fake_repo(tmp_path / "giant-pdf", "giant-page-game")
    rulebook_dir = paths.inputs_dir / "rulebook"
    rulebook_dir.mkdir(parents=True, exist_ok=True)
    write_synthetic_pdf(rulebook_dir / "rules.pdf", ["Setup rules."])

    observed_scales: list[float] = []
    real_compute = prep_mod.compute_lossless_page_scale

    def _spy_scale(pt_w: float, pt_h: float, req: float, **kw: object) -> float:
        # Simulate a 72-DPI giant scanned page (6610x8924 pt) while keeping PDF light in test
        clamped = real_compute(6610.0, 8924.0, req)
        observed_scales.append(clamped)
        return real_compute(pt_w, pt_h, req)

    monkeypatch.setattr(prep_mod, "compute_lossless_page_scale", _spy_scale)
    prepared = prepare_inputs(paths, dpi=150)
    assert prepared["totalPages"] == 1
    assert len(observed_scales) == 1
    # Must clamp 150 DPI (2.083x) down to <= ~1.27x without ever dropping below 1.0x
    assert 1.0 <= observed_scales[0] < (150.0 / 72.0)

    # Also verify lossless tiling path in Phase A prepare_inputs preserves tileImagePaths
    real_save = prep_mod.save_lossless_page_images
    monkeypatch.setattr(
        prep_mod,
        "save_lossless_page_images",
        lambda img, pdir, root, stem, **kw: real_save(img, pdir, root, stem, max_pixels=200_000),
    )
    tiled_prep = prepare_inputs(paths, dpi=72)
    pages_payload = json.loads(
        (repo_root / tiled_prep["pagesTextPath"]).read_text(encoding="utf-8")
    )
    tile_paths = pages_payload["pages"][0].get("tileImagePaths", [])
    assert len(tile_paths) >= 2
    assert tiled_prep["chunkPlan"][0]["imagePaths"] == tile_paths


