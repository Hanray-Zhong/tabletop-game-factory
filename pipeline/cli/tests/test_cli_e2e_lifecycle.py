"""End-to-end offline synthetic CLI lifecycle tests across Phases A -> B -> C1 -> C2 -> D."""

from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pymupdf
import pytest

from tgf_pipeline.main import cli_main
from tgf_pipeline.paths import GamePaths


def _run_json(capsys: pytest.CaptureFixture[str], argv: list[str]) -> tuple[int, dict[str, Any]]:
    rc = cli_main([*argv, "--json"])
    captured = capsys.readouterr()
    raw = captured.out.strip() or captured.err.strip()
    return rc, json.loads(raw)


def _create_synthetic_pdf(pdf_path: Path) -> None:
    pdf_path.parent.mkdir(parents=True, exist_ok=True)
    doc = pymupdf.open()
    p1 = doc.new_page(width=400, height=500)
    p1.insert_text(
        (36, 60),
        "Synthetic Rulebook Page 1\nSetup: each player starts with 10 health and 3 cards.",
    )
    p2 = doc.new_page(width=400, height=500)
    p2.insert_text(
        (36, 60),
        "Synthetic Rulebook Page 2\nPlay cards to deal damage or gain shield until 0 health.",
    )
    doc.save(pdf_path)
    doc.close()


def _create_synthetic_png(png_path: Path, width: int = 320, height: int = 200) -> None:
    png_path.parent.mkdir(parents=True, exist_ok=True)
    pix = pymupdf.Pixmap(pymupdf.csRGB, pymupdf.IRect(0, 0, width, height), False)
    pix.clear_with(24)
    pix.save(png_path)


def _build_draft(game_id: str, *, leak_term: bool = False) -> dict[str, Any]:
    rule_text = (
        "对对手造成 2 点{{ICON_ATK}}伤害（包含泄露词 SecretBrandName）。"
        if leak_term
        else "支付 1 点{{TOKEN_RES}}，对对手造成 2 点{{ICON_ATK}}伤害。"
    )
    return {
        "schemaVersion": 1,
        "gameId": game_id,
        "clauses": {
            "gameId": game_id,
            "schemaVersion": 1,
            "clauses": [
                {
                    "clauseId": "R-SETUP-01",
                    "category": "setup",
                    "titleTemplate": "开局设置",
                    "ruleTemplate": "双方开局拥有 10 点{{TOKEN_HP}}与 2 点{{TOKEN_RES}}。",
                    "testable": True,
                },
                {
                    "clauseId": "R-CARD-01",
                    "category": "card",
                    "titleTemplate": "{{CARD_01}}",
                    "ruleTemplate": rule_text,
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
                    "questionTemplate": "{{TOKEN_HP}}降至 0 时是否立即结束？",
                    "resolutionTemplate": "",
                    "status": "open",
                }
            ],
        },
        "publicSummary": {
            "gameId": game_id,
            "schemaVersion": 1,
            "titleTemplate": "{{GAME_TITLE}} — 规则摘要",
            "sections": [
                {
                    "clauseId": "R-SETUP-01",
                    "headingTemplate": "开局设置",
                    "summaryTemplate": "开局 10 {{TOKEN_HP}}、2 {{TOKEN_RES}}。",
                }
            ],
        },
        "slots": {
            "gameId": game_id,
            "schemaVersion": 1,
            "defaultStrings": {
                "GAME_TITLE": "合成试炼",
                "CARD_01": "卡牌 01",
                "TOKEN_HP": "生命",
                "TOKEN_RES": "资源",
                "ICON_ATK": "攻击",
            },
            "slots": [
                {
                    "slotId": "CARD_01",
                    "assetType": "card",
                    "aspectRatio": 0.714,
                    "allowedRenderModes": ["artwork-only", "full-card"],
                    "placeholder": {
                        "label": "卡牌 01",
                        "colorGroup": "crimson",
                        "symbol": "C01",
                        "descriptionTemplate": "造成 2 点{{ICON_ATK}}伤害",
                    },
                },
                {
                    "slotId": "TOKEN_HP",
                    "assetType": "token",
                    "aspectRatio": 1.0,
                    "allowedRenderModes": ["artwork-only"],
                    "placeholder": {
                        "label": "生命",
                        "colorGroup": "rose",
                        "symbol": "HP",
                        "descriptionTemplate": "{{TOKEN_HP}}计数",
                    },
                },
            ],
        },
        "deThemeMap": {
            "schemaVersion": 1,
            "gameId": game_id,
            "mappings": [
                {
                    "key": "CARD_01",
                    "neutralLabel": "卡牌 01",
                    "originalTerms": ["SecretBrandName", "烈焰斩"],
                    "category": "card",
                }
            ],
            "forbiddenTerms": ["SecretBrandName"],
        },
        "stateMachineMermaid": "stateDiagram-v2\n  [*] --> MAIN\n  MAIN --> END",
        "missingComponents": [],
        "renderingRecommendation": {
            "category": "手牌驱动与卡牌对战类",
            "recommendedStack": "html5-canvas-2d",
            "rationale": "中等卡牌密度与 60fps 桌面反馈最适配 HTML5 Canvas 2D 舞台。",
            "alternatives": ["pixijs-webgl-2d"],
        },
        "complexity": {
            "rulebookPages": 2,
            "entityCount": 12,
            "interactiveModuleCount": 3,
            "suggestedOrchestration": "sequential",
            "notes": "轻中体量采用顺序或标准子代理闭环即可。",
        },
    }


def test_full_cli_lifecycle_from_prepare_to_phase_d_replay(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo_root = tmp_path / "repo"
    repo_root.mkdir()
    (repo_root / "pnpm-workspace.yaml").write_text("packages:\n  - packages/*\n", encoding="utf-8")
    (repo_root / "AGENTS.md").write_text("# Root\n", encoding="utf-8")
    (repo_root / ".gitignore").write_text(
        "inputs/\ndata/\n.worktrees/\n*.local.*\n*.sqlite\n.venv/\n",
        encoding="utf-8",
    )

    game_id = "synth-cli-game"
    paths = GamePaths(repo_root, game_id)
    _create_synthetic_pdf(paths.inputs_dir / "rulebook" / "rules.pdf")
    (paths.inputs_dir / "components").mkdir(parents=True, exist_ok=True)
    (paths.inputs_dir / "components" / "cards.csv").write_text(
        "id,cost,damage\nC01,1,2\n", encoding="utf-8"
    )
    _create_synthetic_png(paths.inputs_dir / "reference" / "board.png", 640, 360)

    root_args = ["--repo-root", str(repo_root)]

    # 1. init
    rc, init_out = _run_json(capsys, [*root_args, "init", "--game", game_id])
    assert rc == 0
    assert init_out["phase"] == "A"

    # 2. prepare-inputs
    rc, prep_out = _run_json(capsys, [*root_args, "prepare-inputs", "--game", game_id])
    assert rc == 0
    assert prep_out["totalPages"] == 2
    assert prep_out["orchestrationHint"] == "sequential"

    # 3. ingest-spec fails when leaked originalTerm is present
    draft_leaked = paths.work_dir / "draft-leaked.json"
    draft_leaked.write_text(
        json.dumps(_build_draft(game_id, leak_term=True), ensure_ascii=False), encoding="utf-8"
    )
    rc, err_out = _run_json(
        capsys, [*root_args, "ingest-spec", "--game", game_id, "--draft", str(draft_leaked)]
    )
    assert rc == 1
    assert err_out["ok"] is False
    assert "copyright" in err_out["error"].lower() or "CARD_01" in err_out["error"]
    # Failed ingest-spec MUST roll back all writes leaving zero leaked files in games/<id>/
    assert not paths.clauses_file.exists()
    assert not paths.slots_file.exists()
    assert not paths.phase_a_review_file.exists()
    assert not paths.de_theme_map_file.exists()

    # 4. ingest-spec succeeds with clean de-themed draft
    draft_clean = paths.work_dir / "draft-clean.json"
    draft_clean.write_text(
        json.dumps(_build_draft(game_id, leak_term=False), ensure_ascii=False), encoding="utf-8"
    )
    rc, ingest_out = _run_json(
        capsys, [*root_args, "ingest-spec", "--game", game_id, "--draft", str(draft_clean)]
    )
    assert rc == 0
    assert ingest_out["clauseCount"] == 2
    assert ingest_out["openAmbiguities"] == 1
    assert paths.phase_a_review_file.is_file()

    # 5. query-kb finds Chinese & original term via FTS5
    rc, q_out = _run_json(capsys, [*root_args, "query-kb", "--game", game_id, "--q", "烈焰斩"])
    assert rc == 0
    assert q_out["count"] >= 1

    # 6. approve-gate1 blocked while AMB-01 is open -> resolve -> approve-gate1 succeeds
    rc, _ = _run_json(
        capsys, [*root_args, "approve-gate1", "--game", game_id, "--framework", "html5-canvas-2d"]
    )
    assert rc == 1

    rc, res_out = _run_json(
        capsys,
        [
            *root_args,
            "resolve-ambiguity",
            "--game",
            game_id,
            "--id",
            "AMB-01",
            "--resolution",
            "当任一玩家{{TOKEN_HP}}降至 0 时立即终止对局。",
        ],
    )
    assert rc == 0
    assert res_out["openAmbiguities"] == 0

    rc, g1_out = _run_json(
        capsys, [*root_args, "approve-gate1", "--game", game_id, "--framework", "html5-canvas-2d"]
    )
    assert rc == 0
    assert g1_out["phase"] == "B"
    assert g1_out["gate1"]["approved"] is True

    # 7. check-copyright passes cleanly
    rc, cp_out = _run_json(capsys, [*root_args, "check-copyright", "--game", game_id])
    assert rc == 0
    assert cp_out["passed"] is True

    # 8. Add prototype/src -> approve-gate2 -> add app/src -> visual review -> approve-gate3
    paths.prototype_src_dir.mkdir(parents=True, exist_ok=True)
    (paths.prototype_src_dir / "index.ts").write_text("export const proto = 1;\n", encoding="utf-8")
    rc, g2_out = _run_json(capsys, [*root_args, "approve-gate2", "--game", game_id])
    assert rc == 0
    assert g2_out["phase"] == "C2"

    paths.app_src_dir.mkdir(parents=True, exist_ok=True)
    (paths.app_src_dir / "index.ts").write_text("export const app = 1;\n", encoding="utf-8")
    shots_dir = tmp_path / "shots"
    _create_synthetic_png(shots_dir / "placeholder-1280x720.png", 1280, 720)
    rc, vprep = _run_json(
        capsys,
        [
            *root_args,
            "prepare-visual-review",
            "--game",
            game_id,
            "--screenshots-dir",
            str(shots_dir),
        ],
    )
    assert rc == 0
    assert len(vprep["screenshots"]) == 1

    report_path = paths.work_dir / "visual-review.json"
    veto_checks = [{"id": f"V{i}", "passed": True, "evidence": "实机核验通过"} for i in range(1, 9)]
    report_path.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "gameId": game_id,
                "appHash": vprep["appHash"],
                "reviewedAt": "2026-12-17T06:45:00Z",
                "screenshots": [
                    {
                        "label": "placeholder-1280x720",
                        "path": vprep["screenshots"][0]["path"],
                        "sha256": vprep["screenshots"][0]["sha256"],
                        "viewport": "1280x720",
                    }
                ],
                "vetoChecks": veto_checks,
                "findings": [],
                "verdict": "PASS",
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    rc, vval = _run_json(
        capsys,
        [
            *root_args,
            "validate-visual-review",
            "--game",
            game_id,
            "--require-tag",
            "placeholder-1280x720",
        ],
    )
    assert rc == 0
    assert vval["passed"] is True

    rc, g3_out = _run_json(capsys, [*root_args, "approve-gate3", "--game", game_id])
    assert rc == 0
    assert g3_out["phase"] == "D"

    # 9. Phase D ingest-bug-replay
    bundle_path = tmp_path / "solo-bundle.json"
    bundle_path.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "exportedAt": "2026-12-17T06:46:00Z",
                "clientSessionId": "cs_test_1234",
                "gameId": game_id,
                "mode": "solo",
                "roomCode": None,
                "scenarioId": None,
                "viewport": {"width": 1280, "height": 720, "dpr": 2},
                "activePackMeta": None,
                "replay": {
                    "schemaVersion": 1,
                    "gameId": game_id,
                    "seed": "seed-42",
                    "config": {"playerIds": ["p1", "p2"]},
                    "actionLog": [{"actorId": "p1", "action": {"type": "END_MAIN"}}],
                    "finalStateHash": "abc123",
                },
                "clientLogs": [],
                "summary": {"totalClientLogs": 0, "errorCount": 0, "warnCount": 0},
            }
        ),
        encoding="utf-8",
    )
    rc, repro_out = _run_json(
        capsys, [*root_args, "ingest-bug-replay", "--game", game_id, "--bundle", str(bundle_path)]
    )
    assert rc == 0
    assert repro_out["hasReplay"] is True
    assert Path(repro_out["dossierPath"]).is_file()
    assert Path(repro_out["testDraftPath"]).is_file()
