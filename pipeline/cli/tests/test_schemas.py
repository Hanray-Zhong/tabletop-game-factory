"""Schema contract tests aligned with @factory/asset-kit, @factory/core, and reference-duel."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pydantic import ValidationError

from tgf_pipeline.paths import resolve_repo_root
from tgf_pipeline.schemas import (
    ASSET_TYPES,
    AmbiguitiesFile,
    AssetSlotSpec,
    BugReplayRecord,
    ClausesFile,
    DeThemeMapLocal,
    DiagnosticsBundle,
    PhaseADraftBundle,
    PipelineState,
    PublicSummaryFile,
    SlotsFile,
    VisualReviewReport,
)

WORKTREE_ROOT = Path(__file__).resolve().parents[3]


def _make_base_slot(slot_id: str, asset_type: str, **extra: object) -> dict[str, object]:
    slot: dict[str, object] = {
        "slotId": slot_id,
        "assetType": asset_type,
        "aspectRatio": 1.0,
        "allowedRenderModes": ["artwork-only"],
        "placeholder": {"label": f"槽位 {slot_id}", "colorGroup": "slate"},
    }
    slot.update(extra)
    return slot


def test_real_reference_duel_kb_and_slots_validate() -> None:
    repo_root = resolve_repo_root(WORKTREE_ROOT)
    game_dir = repo_root / "games" / "reference-duel"

    clauses = ClausesFile.model_validate_json(
        (game_dir / "rules" / "kb" / "clauses.json").read_text(encoding="utf-8")
    )
    ambiguities = AmbiguitiesFile.model_validate_json(
        (game_dir / "rules" / "kb" / "ambiguities.json").read_text(encoding="utf-8")
    )
    public_summary = PublicSummaryFile.model_validate_json(
        (game_dir / "rules" / "kb" / "public-summary.json").read_text(encoding="utf-8")
    )
    slots = SlotsFile.model_validate_json(
        (game_dir / "assets" / "slots.json").read_text(encoding="utf-8")
    )

    assert clauses.gameId == "reference-duel"
    assert clauses.schemaVersion == 1
    assert len(clauses.clauses) == 12
    assert ambiguities.gameId == "reference-duel"
    assert all(item.status == "resolved" for item in ambiguities.items)
    assert public_summary.gameId == "reference-duel"
    assert len(public_summary.sections) == 12
    assert slots.gameId == "reference-duel"
    assert len(slots.slots) >= 20


def test_all_13_asset_types_and_model3d_meta_requirement() -> None:
    assert len(ASSET_TYPES) == 13
    expected_types = {
        "card",
        "board",
        "board-zone",
        "player-board",
        "tile",
        "token",
        "dice-face",
        "icon",
        "marker",
        "background",
        "model-3d",
        "material-texture",
        "hdri-env",
    }
    assert set(ASSET_TYPES) == expected_types

    for idx, asset_type in enumerate(ASSET_TYPES):
        extra: dict[str, object] = {}
        if asset_type == "model-3d":
            extra["model3dMeta"] = {
                "boundsCm": [2.5, 2.5, 4.0],
                "upAxis": "Y",
                "pivot": "bottom-center",
                "allowedFormats": ["glb", "gltf"],
                "maxTriangles": 5000,
            }
        parsed = AssetSlotSpec.model_validate(_make_base_slot(f"SLOT_{idx}", asset_type, **extra))
        assert parsed.assetType == asset_type

    with pytest.raises(ValidationError, match="model3dMeta"):
        AssetSlotSpec.model_validate(_make_base_slot("MINI_01", "model-3d"))


def test_slot_hotspot_bounds_uniqueness_and_strict_fields() -> None:
    with pytest.raises(ValidationError, match="horizontal"):
        AssetSlotSpec.model_validate(
            _make_base_slot(
                "BOARD_01",
                "board",
                hotspots=[{"id": "Z1", "x": 0.6, "y": 0.1, "width": 0.5, "height": 0.2}],
            )
        )

    with pytest.raises(ValidationError, match="Duplicate hotspot"):
        AssetSlotSpec.model_validate(
            _make_base_slot(
                "BOARD_01",
                "board",
                hotspots=[
                    {"id": "Z1", "x": 0.1, "y": 0.1, "width": 0.2, "height": 0.2},
                    {"id": "Z1", "x": 0.5, "y": 0.5, "width": 0.2, "height": 0.2},
                ],
            )
        )

    with pytest.raises(ValidationError):
        AssetSlotSpec.model_validate(_make_base_slot("../escape", "card"))

    with pytest.raises(ValidationError):
        AssetSlotSpec.model_validate(_make_base_slot("CARD_01", "card", unexpectedField=True))

    with pytest.raises(ValidationError):
        SlotsFile.model_validate(
            {
                "gameId": "demo-game",
                "schemaVersion": 2,
                "defaultStrings": {},
                "slots": [],
            }
        )


def test_ambiguity_resolution_rules_and_detheme_map() -> None:
    amb = AmbiguitiesFile.model_validate(
        {
            "gameId": "demo-game",
            "schemaVersion": 1,
            "items": [
                {
                    "ambiguityId": "AMB-01",
                    "clauseId": "R-01",
                    "questionTemplate": "是否允许跳过阶段？",
                    "resolutionTemplate": None,
                    "status": "open",
                }
            ],
        }
    )
    assert amb.items[0].status == "open"

    with pytest.raises(ValidationError, match="resolutionTemplate"):
        AmbiguitiesFile.model_validate(
            {
                "gameId": "demo-game",
                "schemaVersion": 1,
                "items": [
                    {
                        "ambiguityId": "AMB-01",
                        "clauseId": "R-01",
                        "questionTemplate": "是否允许跳过阶段？",
                        "resolutionTemplate": "",
                        "status": "resolved",
                    }
                ],
            }
        )

    dt = DeThemeMapLocal.model_validate(
        {
            "gameId": "demo-game",
            "schemaVersion": 1,
            "forbiddenTerms": ["OriginalBrand"],
            "mappings": [
                {
                    "key": "CARD_01",
                    "neutralLabel": "卡牌 01",
                    "originalTerms": ["SecretCardAlpha", "OriginalBrand"],
                }
            ],
        }
    )
    assert dt.all_forbidden_terms() == ["OriginalBrand", "SecretCardAlpha"]


def test_phase_a_draft_bundle_enforces_consistent_game_id() -> None:
    repo_root = resolve_repo_root(WORKTREE_ROOT)
    game_dir = repo_root / "games" / "reference-duel"
    clauses = json.loads((game_dir / "rules/kb/clauses.json").read_text(encoding="utf-8"))
    ambiguities = json.loads((game_dir / "rules/kb/ambiguities.json").read_text(encoding="utf-8"))
    summary = json.loads((game_dir / "rules/kb/public-summary.json").read_text(encoding="utf-8"))
    slots = json.loads((game_dir / "assets/slots.json").read_text(encoding="utf-8"))

    bundle_dict = {
        "schemaVersion": 1,
        "gameId": "reference-duel",
        "clauses": clauses,
        "ambiguities": ambiguities,
        "publicSummary": summary,
        "slots": slots,
        "deThemeMap": {
            "gameId": "reference-duel",
            "schemaVersion": 1,
            "forbiddenTerms": [],
            "mappings": [],
        },
        "stateMachineMermaid": "stateDiagram-v2\n  ROLL --> MAIN",
        "renderingRecommendation": {
            "recommendedStack": "canvas-2d",
            "category": "手牌驱动与卡牌对战类",
            "rationale": "全视口二维画布配合透明语义交互层最契合扇形手牌与阵地演出。",
        },
    }
    parsed = PhaseADraftBundle.model_validate(bundle_dict)
    assert parsed.gameId == "reference-duel"

    bad_bundle = dict(bundle_dict)
    bad_bundle["deThemeMap"] = {
        "gameId": "other-game",
        "schemaVersion": 1,
        "forbiddenTerms": [],
        "mappings": [],
    }
    with pytest.raises(ValidationError, match="gameId"):
        PhaseADraftBundle.model_validate(bad_bundle)


def test_visual_review_report_requires_v1_to_v8_and_verdict_consistency() -> None:
    sha = "sha256:" + "a" * 64
    base_vetos = [
        {"id": f"V{i}", "passed": True, "evidence": f"已核验 V{i}"} for i in range(1, 9)
    ]
    base_payload: dict[str, object] = {
        "schemaVersion": 1,
        "gameId": "reference-duel",
        "appHash": sha,
        "reviewedAt": "2026-12-17T06:00:00Z",
        "verdict": "PASS",
        "screenshots": [{"label": "desktop-main", "path": "shot.png", "sha256": sha}],
        "vetoChecks": base_vetos,
        "findings": [],
    }

    # Zero findings & all V1-V8 passed -> PASS
    clean_report = VisualReviewReport.model_validate(base_payload)
    assert clean_report.verdict == "PASS"
    assert clean_report.is_approved() is True
    assert clean_report.failed_veto_ids() == []

    # P2/P3 only & all V1-V8 passed -> PASS_WITH_SUGGESTIONS
    sugg_payload = dict(
        base_payload,
        verdict="PASS_WITH_SUGGESTIONS",
        findings=[{"severity": "P2", "title": "轻微边距", "description": "角落图标间距可微调"}],
    )
    ok_report = VisualReviewReport.model_validate(sugg_payload)
    assert ok_report.verdict == "PASS_WITH_SUGGESTIONS"
    assert ok_report.is_approved() is True

    # Reject PASS when P2/P3 suggestions exist
    with pytest.raises(ValidationError, match="PASS_WITH_SUGGESTIONS"):
        VisualReviewReport.model_validate(dict(sugg_payload, verdict="PASS"))

    # Reject PASS_WITH_SUGGESTIONS when zero findings exist
    with pytest.raises(ValidationError, match="PASS"):
        VisualReviewReport.model_validate(dict(base_payload, verdict="PASS_WITH_SUGGESTIONS"))

    # Reject FAIL when zero blockers exist
    with pytest.raises(ValidationError, match="verdict"):
        VisualReviewReport.model_validate(dict(base_payload, verdict="FAIL"))

    # Missing V8 must fail schema validation
    missing_v8 = dict(base_payload, vetoChecks=base_vetos[:7])
    with pytest.raises(ValidationError, match="V8"):
        VisualReviewReport.model_validate(missing_v8)

    # Failed V3 with verdict=FAIL deserializes cleanly and is not approved
    failed_v3 = [dict(v, passed=(v["id"] != "V3")) for v in base_vetos]
    rep_v3 = VisualReviewReport.model_validate(
        dict(base_payload, verdict="FAIL", vetoChecks=failed_v3)
    )
    assert rep_v3.verdict == "FAIL"
    assert rep_v3.is_approved() is False
    assert rep_v3.failed_veto_ids() == ["V3"]

    # Failed V3 claiming verdict=PASS must be rejected
    with pytest.raises(ValidationError, match="FAIL"):
        VisualReviewReport.model_validate(dict(base_payload, verdict="PASS", vetoChecks=failed_v3))

    # P1 finding with verdict=FAIL deserializes cleanly and is not approved
    p1_findings = [{"severity": "P1", "title": "手牌裁切", "description": "底部手牌超出视口"}]
    rep_p1 = VisualReviewReport.model_validate(
        dict(base_payload, verdict="FAIL", findings=p1_findings)
    )
    assert rep_p1.verdict == "FAIL"
    assert rep_p1.is_approved() is False

    # P0/P1 finding claiming PASS_WITH_SUGGESTIONS must be rejected
    with pytest.raises(ValidationError, match="FAIL"):
        VisualReviewReport.model_validate(
            dict(base_payload, verdict="PASS_WITH_SUGGESTIONS", findings=p1_findings)
        )


def test_diagnostics_bundle_and_bug_replay_contracts() -> None:
    replay_payload: dict[str, object] = {
        "schemaVersion": 1,
        "gameId": "reference-duel",
        "config": {"playerIds": ["p1", "p2"], "options": {"maxRounds": 8}, "customFlag": True},
        "seed": "seed-42",
        "actionLog": [
            {
                "actorId": "p1",
                "action": {
                    "type": "PLAY_CARD",
                    "cardInstanceId": "c-1",
                    "targetZone": "ZONE_FRONTLINE",
                },
                "stateHashAfter": "abc123",
            }
        ],
        "finalStateHash": "deadbeef",
        "activePackMeta": {"packId": "mock-pack", "renderMode": "artwork-only"},
    }
    replay = BugReplayRecord.model_validate(replay_payload)
    assert replay.actionLog[0].action.type == "PLAY_CARD"

    bundle = DiagnosticsBundle.model_validate(
        {
            "schemaVersion": 1,
            "exportedAt": "2026-12-17T06:00:00Z",
            "clientSessionId": "sess-01",
            "gameId": "reference-duel",
            "mode": "solo",
            "roomCode": None,
            "scenarioId": "endgame",
            "viewport": {"width": 1280, "height": 720, "dpr": 2},
            "activePackMeta": {"packId": "mock-pack", "renderMode": "full-card"},
            "replay": replay_payload,
            "clientLogs": [
                {
                    "ts": "2026-12-17T06:00:00Z",
                    "level": "error",
                    "source": "game",
                    "event": "PLAY_FAIL",
                    "message": "非法出牌",
                    "meta": {"step": 1, "images": 2, "strings": "count=4"},
                }
            ],
            "summary": {"totalClientLogs": 1, "errorCount": 1, "warnCount": 0},
        }
    )
    assert bundle.summary.errorCount == 1

    # Online mode must forbid non-null replay
    with pytest.raises(ValidationError, match="online"):
        DiagnosticsBundle.model_validate(
            {
                "schemaVersion": 1,
                "exportedAt": "2026-12-17T06:00:00Z",
                "clientSessionId": "sess-01",
                "gameId": "reference-duel",
                "mode": "online",
                "roomCode": "ABCD",
                "scenarioId": None,
                "viewport": {"width": 1280, "height": 720, "dpr": 1},
                "activePackMeta": None,
                "replay": replay_payload,
                "clientLogs": [],
                "summary": {"totalClientLogs": 0, "errorCount": 0, "warnCount": 0},
            }
        )

    # data: URI in clientLogs.meta must still be rejected across the whole bundle
    with pytest.raises(ValidationError, match="data:"):
        DiagnosticsBundle.model_validate(
            {
                "schemaVersion": 1,
                "exportedAt": "2026-12-17T06:00:00Z",
                "clientSessionId": "sess-01",
                "gameId": "reference-duel",
                "mode": "online",
                "roomCode": "ABCD",
                "scenarioId": None,
                "viewport": {"width": 1280, "height": 720, "dpr": 1},
                "activePackMeta": None,
                "replay": None,
                "clientLogs": [
                    {
                        "ts": "2026-12-17T06:00:00Z",
                        "level": "info",
                        "source": "client",
                        "event": "LEAK",
                        "message": "ok",
                        "meta": {"preview": "data:image/png;base64,AAAA"},
                    }
                ],
                "summary": {"totalClientLogs": 1, "errorCount": 0, "warnCount": 0},
            }
        )

    # Must reject leaked data: URI in replay or logs
    leaked_replay = dict(replay_payload, seed="data:image/png;base64,AAAA")
    with pytest.raises(ValidationError, match="data:"):
        BugReplayRecord.model_validate(leaked_replay)

    # Must reject private keys inside replay config/action payloads
    leaked_key_replay = dict(
        replay_payload,
        config={"playerIds": ["p1", "p2"], "stringsJson": {"CARD_01": "Secret"}},
    )
    with pytest.raises(ValidationError, match="private key"):
        BugReplayRecord.model_validate(leaked_key_replay)

    # Strict PipelineState rejects extra keys and non-v1 schemaVersion
    with pytest.raises(ValidationError):
        PipelineState.model_validate({"gameId": "demo-game", "schemaVersion": 1, "unknown": 1})
    with pytest.raises(ValidationError):
        PipelineState.model_validate({"gameId": "demo-game", "schemaVersion": 2})
