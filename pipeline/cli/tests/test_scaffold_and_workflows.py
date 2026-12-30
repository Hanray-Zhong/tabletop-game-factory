"""Tests for scaffold-game CLI, shared registry copyright scan, and run_workflow script dry-runs."""

from __future__ import annotations

import asyncio
import importlib.util
import json
import re
from pathlib import Path
from typing import Any

import pytest
from pdf_fixture import write_synthetic_pdf

from tgf_pipeline.gates.copyright import run_copyright_check
from tgf_pipeline.main import cli_main
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.registry import generate_game_uuid
from tgf_pipeline.scaffold import scaffold_game_layer
from tgf_pipeline.state import (
    GateApprovalError,
    PipelineStateError,
    approve_gate1,
    approve_gate2,
    init_state,
    record_gate_failure,
)

WORKTREE_ROOT = Path(__file__).resolve().parents[3]


def _make_repo(tmp_path: Path, game_id: str | None = None) -> tuple[Path, GamePaths]:
    repo = tmp_path / "repo"
    repo.mkdir(parents=True, exist_ok=True)
    (repo / "pnpm-workspace.yaml").write_text(
        "packages:\n  - packages/*\n  - games/*/*\n", encoding="utf-8"
    )
    (repo / "AGENTS.md").write_text("# Root Charter\n", encoding="utf-8")
    (repo / ".gitignore").write_text(
        "inputs/\ndata/\n.worktrees/\n*.local.*\n*.sqlite\n.venv/\n",
        encoding="utf-8",
    )
    gid = game_id or generate_game_uuid()
    return repo, GamePaths(repo, gid)


def _write_clean_specs(paths: GamePaths) -> None:
    paths.kb_dir.mkdir(parents=True, exist_ok=True)
    paths.assets_dir.mkdir(parents=True, exist_ok=True)
    paths.clauses_file.write_text(
        json.dumps(
            {
                "gameId": paths.game_id,
                "schemaVersion": 1,
                "clauses": [
                    {
                        "clauseId": "R-CORE-01",
                        "category": "turn",
                        "titleTemplate": "基础回合",
                        "ruleTemplate": "行动方抽 1 张{{CARD_01}}。",
                        "testable": True,
                    }
                ],
            },
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    paths.ambiguities_file.write_text(
        json.dumps({"gameId": paths.game_id, "schemaVersion": 1, "items": []}, indent=2) + "\n",
        encoding="utf-8",
    )
    paths.public_summary_file.write_text(
        json.dumps(
            {
                "gameId": paths.game_id,
                "schemaVersion": 1,
                "titleTemplate": "{{GAME_TITLE}}",
                "sections": [
                    {
                        "clauseId": "R-CORE-01",
                        "headingTemplate": "基础回合",
                        "summaryTemplate": "抽牌并执行行动。",
                    }
                ],
            },
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    paths.slots_file.write_text(
        json.dumps(
            {
                "gameId": paths.game_id,
                "schemaVersion": 1,
                "defaultStrings": {"GAME_TITLE": "中性桌游", "CARD_01": "基础卡"},
                "slots": [
                    {
                        "slotId": "CARD_01",
                        "assetType": "card",
                        "aspectRatio": 0.644,
                        "allowedRenderModes": ["artwork-only", "full-card"],
                        "placeholder": {
                            "label": "基础卡",
                            "colorGroup": "emerald",
                            "symbol": "C01",
                        },
                    }
                ],
            },
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )


def _load_workflow_module(script_path: Path, runtime_ns: dict[str, Any]) -> dict[str, Any]:
    """Load a run_workflow Python file without triggering top-level `if 'args' in _RUNTIME`."""
    source = script_path.read_text(encoding="utf-8")
    # Compile with PyCF_ALLOW_TOP_LEVEL_AWAIT to verify syntax identically to run_workflow
    import ast

    compile(
        source,
        str(script_path),
        "exec",
        flags=ast.PyCF_ONLY_AST | ast.PyCF_ALLOW_TOP_LEVEL_AWAIT,
    )
    # Strip only the final `if "args" in _RUNTIME:` runner block for clean coroutine testing
    marker = 'if "args" in _RUNTIME:'
    assert marker in source
    body = source.split(marker, 1)[0]
    spec = importlib.util.spec_from_loader(script_path.stem, loader=None)
    assert spec is not None
    ns: dict[str, Any] = {"__name__": script_path.stem, "__file__": str(script_path), **runtime_ns}
    exec(compile(body, str(script_path), "exec"), ns)
    return ns


def test_scaffold_game_enforces_locks_and_generates_canonical_packages(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo, paths = _make_repo(tmp_path)
    _write_clean_specs(paths)

    # Without state file -> refused
    with pytest.raises(GateApprovalError, match="pipeline-state"):
        scaffold_game_layer(paths, "rules")

    # Before Gate #1 -> rules/prototype/assets/app all refused
    init_state(paths)
    for layer in ("rules", "assets", "prototype", "app"):
        with pytest.raises(GateApprovalError):
            scaffold_game_layer(paths, layer)  # type: ignore[arg-type]

    # Approve Gate #1 -> rules, assets, prototype allowed; app still refused until Gate #2
    approve_gate1(paths, rendering_stack="canvas-2d")
    res_rules = scaffold_game_layer(paths, "rules")
    assert res_rules["packageName"] == f"@game/{paths.game_id}-rules"
    assert "CI=true pnpm install --offline --no-frozen-lockfile" in res_rules["nextHint"]
    assert len(res_rules["createdFiles"]) == 4
    rules_pkg = json.loads((paths.rules_dir / "package.json").read_text(encoding="utf-8"))
    assert rules_pkg["name"] == f"@game/{paths.game_id}-rules"
    assert rules_pkg["dependencies"] == {"@factory/core": "workspace:*"}
    assert "typecheck" in rules_pkg["scripts"]

    # Idempotent skip without --force, overwrite with --force
    res_skip = scaffold_game_layer(paths, "rules", force=False)
    assert res_skip["createdFiles"] == []
    assert len(res_skip["skippedFiles"]) == 4

    res_force = scaffold_game_layer(paths, "rules", force=True)
    assert len(res_force["createdFiles"]) == 4

    res_proto = scaffold_game_layer(paths, "prototype")
    assert len(res_proto["createdFiles"]) == 4
    proto_pkg = json.loads((paths.prototype_dir / "package.json").read_text(encoding="utf-8"))
    assert f"@game/{paths.game_id}-rules" in proto_pkg["dependencies"]

    res_assets = scaffold_game_layer(paths, "assets")
    assert len(res_assets["createdFiles"]) == 6
    assets_pkg = json.loads((paths.assets_dir / "package.json").read_text(encoding="utf-8"))
    assert "./slots.json" in assets_pkg["exports"]
    assert (paths.assets_dir / "src" / "index.ts").read_text(encoding="utf-8") == "export {};\n"
    starter_test = (paths.assets_dir / "tests" / "slots.test.ts").read_text(encoding="utf-8")
    assert "validateSlotsManifest" in starter_test
    assert paths.game_id in starter_test

    # Existing custom C2 asset files are preserved when re-running scaffold without --force
    (paths.assets_dir / "src" / "index.ts").unlink()
    (paths.assets_dir / "src" / "custom.ts").write_text("export const x = 1;\n", encoding="utf-8")
    res_assets_again = scaffold_game_layer(paths, "assets", force=False)
    assert res_assets_again["createdFiles"] == []
    assert not (paths.assets_dir / "src" / "index.ts").exists()

    with pytest.raises(GateApprovalError, match="Gate #2"):
        scaffold_game_layer(paths, "app")

    # Add prototype src & approve Gate #2 -> CLI scaffold-game --layer app succeeds
    (paths.prototype_src_dir / "index.ts").write_text("export const p = 1;\n", encoding="utf-8")
    approve_gate2(paths)
    rc = cli_main(
        [
            "--repo-root",
            str(repo),
            "scaffold-game",
            "--game",
            paths.game_id,
            "--layer",
            "app",
            "--json",
        ]
    )
    assert rc == 0
    app_out = json.loads(capsys.readouterr().out)
    assert app_out["packageName"] == f"@game/{paths.game_id}-app"
    assert len(app_out["createdFiles"]) == 4
    app_pkg = json.loads((paths.app_dir / "package.json").read_text(encoding="utf-8"))
    assert f"@game/{paths.game_id}-assets" in app_pkg["dependencies"]
    assert f"@game/{paths.game_id}-rules" in app_pkg["dependencies"]

    # Halted circuit breaker refuses scaffolding
    record_gate_failure(paths, "C2", "same failure")
    record_gate_failure(paths, "C2", "same failure")
    with pytest.raises(PipelineStateError, match="halted"):
        scaffold_game_layer(paths, "app", force=True)


def test_copyright_gate_scans_shared_portal_and_server_registries(tmp_path: Path) -> None:
    from pdf_fixture import write_synthetic_pdf

    repo, paths = _make_repo(tmp_path)
    _write_clean_specs(paths)
    cjk_rule_sentence = "每个回合的开始阶段玩家必须将森林中央区域的所有牌向右推移一格并结算。"
    write_synthetic_pdf(paths.inputs_dir / "manual.pdf", [cjk_rule_sentence])

    paths.de_theme_map_file.write_text(
        json.dumps(
            {
                "gameId": paths.game_id,
                "schemaVersion": 1,
                "forbiddenTerms": ["SecretCommercialTitle", "参考对决"],
                "mappings": [
                    {
                        "key": "CARD_01",
                        "neutralLabel": "基础卡",
                        "originalTerms": ["OriginalCardBrand"],
                        "category": "card",
                    }
                ],
            },
            indent=2,
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )

    portal_reg = repo / "packages" / "portal" / "src" / "game-registry.ts"
    portal_reg.parent.mkdir(parents=True, exist_ok=True)
    # 1) Idiomatic imported-symbol binding (no literal UUID inside object literal) + sibling game
    #    holding a forbidden CJK word ('参考对决') that MUST NOT trigger a cross-game FP!
    portal_reg.write_text(
        "import { REFERENCE_DUEL_SLOTS } from '@game/reference-duel-assets';\n"
        f"import {{\n  SYNTH_SLOTS,\n}} from '@game/{paths.game_id}-assets';\n"
        "export const PORTAL_GAMES = [\n"
        "  {\n"
        "    gameId: REFERENCE_DUEL_SLOTS.gameId,\n"
        "    title: '参考对决',\n"
        "  },\n"
        "  {\n"
        "    gameId: SYNTH_SLOTS.gameId,\n"
        "    title: 'SecretCommercialTitle',\n"
        f"    subtitle: '{cjk_rule_sentence}',\n"
        "    helper() { return 1; },\n"
        "  },\n"
        "];\n",
        encoding="utf-8",
    )

    server_reg = repo / "packages" / "server" / "src" / "registry.ts"
    server_reg.parent.mkdir(parents=True, exist_ok=True)
    server_reg.write_text(
        "import { referenceDuelDefinition } from '@game/reference-duel-rules';\n"
        f"import {{ synthGameDefinition }} from '@game/{paths.game_id}-rules';\n"
        "export function createDefaultGameRegistry() {\n"
        "  return createGameRegistry()\n"
        "    .register(referenceDuelDefinition) // 参考对决\n"
        "    .register(synthGameDefinition); // OriginalCardBrand\n"
        "}\n",
        encoding="utf-8",
    )

    e2e_spec = repo / "tests" / "e2e" / f"{paths.game_id}-smoke.spec.ts"
    e2e_spec.parent.mkdir(parents=True, exist_ok=True)
    e2e_spec.write_text(
        f"// SecretCommercialTitle\n// {cjk_rule_sentence}\n",
        encoding="utf-8",
    )

    leaked_report = run_copyright_check(repo, game_id=paths.game_id)
    assert leaked_report.passed is False
    portal_leaks = [
        f for f in leaked_report.findings if f.path == "packages/portal/src/game-registry.ts"
    ]
    assert any(f.check == "de-theme-leak" and f.line == 12 for f in portal_leaks)
    assert any(f.check == "ngram-similarity" and f.line == 13 for f in portal_leaks)
    # Sibling reference-duel block (line 8: '参考对决') MUST NOT be flagged
    assert not any(f.line == 8 for f in portal_leaks)

    server_leaks = [
        f for f in leaked_report.findings if f.path == "packages/server/src/registry.ts"
    ]
    assert any(f.check == "de-theme-leak" and f.line == 6 for f in server_leaks)
    assert not any(f.line == 5 for f in server_leaks)

    e2e_rel = f"tests/e2e/{paths.game_id}-smoke.spec.ts"
    e2e_leaks = [f for f in leaked_report.findings if f.path == e2e_rel]
    assert any(f.check == "de-theme-leak" and f.line == 1 for f in e2e_leaks)
    assert any(f.check == "ngram-similarity" and f.line == 2 for f in e2e_leaks)

    # Clean only target game entries (keep sibling '参考对决' intact) -> MUST PASS cleanly!
    portal_reg.write_text(
        "import { REFERENCE_DUEL_SLOTS } from '@game/reference-duel-assets';\n"
        f"import {{ SYNTH_SLOTS }} from '@game/{paths.game_id}-assets';\n"
        "export const PORTAL_GAMES = [\n"
        "  {\n"
        "    gameId: REFERENCE_DUEL_SLOTS.gameId,\n"
        "    title: '参考对决',\n"
        "  },\n"
        "  {\n"
        "    gameId: SYNTH_SLOTS.gameId,\n"
        "    title: '中性生态构筑',\n"
        "    subtitle: '策略卡牌构筑演示',\n"
        "  },\n"
        "];\n",
        encoding="utf-8",
    )
    server_reg.write_text(
        "import { referenceDuelDefinition } from '@game/reference-duel-rules';\n"
        f"import {{ synthGameDefinition }} from '@game/{paths.game_id}-rules';\n"
        "export function createDefaultGameRegistry() {\n"
        "  return createGameRegistry()\n"
        "    .register(referenceDuelDefinition) // 参考对决\n"
        "    .register(synthGameDefinition);\n"
        "}\n",
        encoding="utf-8",
    )
    e2e_spec.write_text("// 中性回归测试\n", encoding="utf-8")

    clean_report = run_copyright_check(repo, game_id=paths.game_id)
    assert clean_report.passed is True


def test_scoped_registry_handles_asi_regex_derived_consts_and_short_ids() -> None:
    from tgf_pipeline.gates.copyright_registry import extract_scoped_registry_lines

    gid = "synth-game"

    # 2a) ASI (no-semicolon) imports MUST NOT bleed across newline
    asi_fp_src = (
        f"import {{ TARGET_SLOTS }} from '@game/{gid}-assets'\n"
        "import { REFERENCE_DUEL_SLOTS } from '@game/reference-duel-assets' // 参考对决\n"
    )
    asi_fp_lines = dict(extract_scoped_registry_lines(asi_fp_src, gid))
    assert 1 in asi_fp_lines
    assert 2 not in asi_fp_lines

    asi_fn_src = (
        "import { REFERENCE_DUEL_SLOTS } from '@game/reference-duel-assets'\n"
        f"export const LEAK = 'SecretCommercialTitle'; // {gid}\n"
    )
    asi_fn_lines = dict(extract_scoped_registry_lines(asi_fn_src, gid))
    assert 2 in asi_fn_lines and "SecretCommercialTitle" in asi_fn_lines[2]

    # 2b) Regex literal with unmatched quotes MUST NOT corrupt brace span parsing
    regex_src = (
        "const STRIP_RE = /['\"]/g;\n"
        f"import {{ TARGET_SLOTS }} from '@game/{gid}-assets';\n"
        "export const PORTAL_GAMES = [\n"
        "  {\n"
        "    gameId: TARGET_SLOTS.gameId,\n"
        "    title: 'SecretCommercialTitle',\n"
        "  },\n"
        "];\n"
    )
    regex_lines = dict(extract_scoped_registry_lines(regex_src, gid))
    assert 6 in regex_lines and "SecretCommercialTitle" in regex_lines[6]

    # 2c) JSON import attributes + derived C1 const + backward-referenced top-level const
    derived_src = (
        "import { REFERENCE_DUEL_SLOTS } from '@game/reference-duel-assets';\n"
        f"import rawSlots from '@game/{gid}-assets/slots.json' with {{ type: 'json' }};\n"
        "const C1_SLOTS = validateSlotsManifest(rawSlots);\n"
        "const REF_TITLE = '参考对决';\n"
        "const TARGET_TITLE = 'SecretCommercialTitle';\n"
        "export const PORTAL_GAMES = [\n"
        "  {\n"
        "    gameId: REFERENCE_DUEL_SLOTS.gameId,\n"
        "    title: REF_TITLE,\n"
        "  },\n"
        "  {\n"
        "    gameId: C1_SLOTS.gameId,\n"
        "    title: TARGET_TITLE,\n"
        "  },\n"
        "];\n"
    )
    derived_lines = dict(extract_scoped_registry_lines(derived_src, gid))
    assert 3 in derived_lines and "C1_SLOTS" in derived_lines[3]
    assert 5 in derived_lines and "SecretCommercialTitle" in derived_lines[5]
    assert 4 not in derived_lines  # REF_TITLE untouched
    assert 8 not in derived_lines and 9 not in derived_lines

    # 2d) Short kebab-case gameId MUST NOT substring-match sibling `reference-duel`
    short_id_src = (
        "import { REFERENCE_DUEL_SLOTS } from '@game/reference-duel-assets';\n"
        "export const PORTAL_GAMES = [\n"
        "  {\n"
        "    gameId: REFERENCE_DUEL_SLOTS.gameId,\n"
        "    subtitle: 'reference-duel benchmark 参考对决',\n"
        "  },\n"
        "];\n"
    )
    assert extract_scoped_registry_lines(short_id_src, "duel") == []

    # Default + namespace import (`import Def, * as Ns from '...'`) captures both identifiers
    def_ns_src = (
        f"import DefAdapter, * as NsApp from '@game/{gid}-app';\n"
        "export const A = { adapter: DefAdapter, label: 'SecretA' };\n"
        "export const B = { ns: NsApp, label: 'SecretB' };\n"
    )
    def_ns_lines = dict(extract_scoped_registry_lines(def_ns_src, gid))
    assert 2 in def_ns_lines and 3 in def_ns_lines

    # P1-1: Symmetric sibling derivation MUST NOT pull sibling C1 `const` via PORTAL_GAMES
    sibling_derived_src = (
        "import rawRef from '@game/reference-duel-assets/slots.json' with { type: 'json' };\n"
        f"import rawTarget from '@game/{gid}-assets/slots.json' with {{ type: 'json' }};\n"
        "const REF_SLOTS = validateSlotsManifest(rawRef);\n"
        "const TARGET_SLOTS = validateSlotsManifest(rawTarget);\n"
        "const REF_TITLE = 'ForbiddenRefTitle';\n"
        "export const PORTAL_GAMES = [\n"
        "  { gameId: REF_SLOTS.gameId, title: REF_TITLE },\n"
        "  { gameId: TARGET_SLOTS.gameId, title: 'NeutralTarget' },\n"
        "];\n"
    )
    sib_lines = dict(extract_scoped_registry_lines(sibling_derived_src, gid))
    assert 4 in sib_lines and 8 in sib_lines
    assert 3 not in sib_lines and 5 not in sib_lines and 7 not in sib_lines

    # P1-2: Multi-line top-level array with comments & blank lines + multi-object call NOT truncated
    multiline_decls_src = (
        f"import {{ TARGET_SLOTS }} from '@game/{gid}-assets';\n"
        "const TARGET_SCENARIOS = [\n"
        "  // opening scenario\n"
        "  { id: 's1', slots: TARGET_SLOTS },\n"
        "\n"
        "  { id: 's2', title: 'SecretArrayLeak' },\n"
        "];\n"
        "const TARGET_CONFIG = mergeConfig(\n"
        "  { slots: TARGET_SLOTS },\n"
        "  // second argument object\n"
        "  { title: 'SecretCallLeak' },\n"
        ");\n"
    )
    ml_lines = dict(extract_scoped_registry_lines(multiline_decls_src, gid))
    assert 6 in ml_lines and "SecretArrayLeak" in ml_lines[6]
    assert 11 in ml_lines and "SecretCallLeak" in ml_lines[11]

    # Pass #4 P1-1: comment after `=`, block comment before `.map`, and multi-line template literal
    comment_cont_src = (
        "import { REFERENCE_DUEL_SLOTS } from '@game/reference-duel-assets';\n"
        f"import rawSlots from '@game/{gid}-assets/slots.json' with {{ type: 'json' }};\n"
        "const TARGET_SLOTS =\n"
        "  // 阶段 C1 槽位校验\n"
        "  validateSlotsManifest(\n"
        "    rawSlots,\n"
        "  );\n"
        "const TARGET_REFS = TARGET_SLOTS.slots\n"
        "  /* block comment */\n"
        "  .map((s) => ({ title: 'SecretAfterBlockComment' }));\n"
        "const TARGET_TPL = `line 1\n"
        "line 2 ${TARGET_SLOTS.gameId}\n"
        "SecretMultiLineTemplate`;\n"
        "export const PORTAL_GAMES = [\n"
        "  { gameId: REFERENCE_DUEL_SLOTS.gameId, title: '参考对决' },\n"
        "  { gameId: TARGET_SLOTS.gameId, title: 'SecretAfterCommentAssign' },\n"
        "];\n"
    )
    cc_lines = dict(extract_scoped_registry_lines(comment_cont_src, gid))
    assert 10 in cc_lines and "SecretAfterBlockComment" in cc_lines[10]
    assert 13 in cc_lines and "SecretMultiLineTemplate" in cc_lines[13]
    assert 16 in cc_lines and "SecretAfterCommentAssign" in cc_lines[16]
    assert 15 not in cc_lines

    # Pass #4 P1-2: nested template literals & backticks inside `${...}` strings stay synced
    nested_tpl_src = (
        f"import {{ TARGET_SLOTS }} from '@game/{gid}-assets';\n"
        "import { REF_SLOTS } from '@game/reference-duel-assets';\n"
        "const NESTED_TPL = `prefix ${`don't ${TARGET_SLOTS.gameId}`} suffix`;\n"
        "const QUOTED_BT = `id=${String('a`b')}`;\n"
        "export const PORTAL_GAMES = [\n"
        "  { gameId: REF_SLOTS.gameId, title: 'RefCleanTitle' },\n"
        "  {\n"
        "    gameId: TARGET_SLOTS.gameId,\n"
        "    title: 'SecretAfterNestedTemplate',\n"
        "  },\n"
        "];\n"
    )
    nt_lines = dict(extract_scoped_registry_lines(nested_tpl_src, gid))
    assert 9 in nt_lines and "SecretAfterNestedTemplate" in nt_lines[9]
    assert 6 not in nt_lines

    # Pass #5 P1-1: keywords inside templates/block comments + inline comment before const
    comment_decl_src = (
        f"import {{ TARGET_SLOTS }} from '@game/{gid}-assets';\n"
        "const TARGET_DESC = `First line with ${TARGET_SLOTS.gameId}\n"
        "let players draw 2 cards\n"
        "SecretInsideTplAfterLet`;\n"
        "const TARGET_MAP = TARGET_SLOTS.slots\n"
        "  /*\n"
        "  function mapper transforms slots\n"
        "  */\n"
        "  .map(() => ({ title: 'SecretAfterMultiBlockComment' }));\n"
        "/* helper */ const TARGET_TITLE = 'SecretInlineCommentConst';\n"
        "/* multi\n"
        " line */ export const TARGET_SUB = 'SecretMultiBlockCommentConst';\n"
        "export const PORTAL_GAMES = [\n"
        "  { gameId: TARGET_SLOTS.gameId, title: TARGET_TITLE, subtitle: TARGET_SUB },\n"
        "];\n"
    )
    cd_lines = dict(extract_scoped_registry_lines(comment_decl_src, gid))
    assert 4 in cd_lines and "SecretInsideTplAfterLet" in cd_lines[4]
    assert 9 in cd_lines and "SecretAfterMultiBlockComment" in cd_lines[9]
    assert 10 in cd_lines and "SecretInlineCommentConst" in cd_lines[10]
    assert 12 in cd_lines and "SecretMultiBlockCommentConst" in cd_lines[12]


def test_run_workflow_templates_match_real_antigravity_primitives(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo, paths = _make_repo(tmp_path)
    prepared_dir = paths.work_dir / "prepared"
    prepared_dir.mkdir(parents=True, exist_ok=True)
    manifest = {
        "gameId": paths.game_id,
        "schemaVersion": 1,
        "pagesTextPath": f"data/pipeline/{paths.game_id}/prepared/pages-text.json",
        "componentsSummaryPath": f"data/pipeline/{paths.game_id}/prepared/components-summary.json",
        "referenceImages": [{"path": "inputs/x/board.png"}],
        "models3d": [{"fileName": "marker.obj", "format": "obj", "needsGlbConversion": True}],
        "chunkPlan": [
            {
                "chunkIndex": 1,
                "startPage": 1,
                "endPage": 8,
                "pages": [1, 2],
                "imagePaths": ["p1.png"],
            },
            {
                "chunkIndex": 2,
                "startPage": 9,
                "endPage": 16,
                "pages": [9, 10],
                "imagePaths": ["p9.png"],
            },
        ],
        "spriteSheets": [
            {
                "sourcePath": "s1.jpg",
                "cols": 6,
                "rows": 3,
                "nonBlankCells": 18,
                "cellAspectRatio": 0.644,
                "cellsDir": f"data/pipeline/{paths.game_id}/prepared/sheets/s1",
            },
            {
                "sourcePath": "s2.jpg",
                "cols": 6,
                "rows": 3,
                "nonBlankCells": 12,
                "cellAspectRatio": 0.644,
                "cellsDir": f"data/pipeline/{paths.game_id}/prepared/sheets/s2",
            },
        ],
        "totalSpriteSheetCells": 30,
    }
    (prepared_dir / "manifest.json").write_text(
        json.dumps(manifest, indent=2, ensure_ascii=False), encoding="utf-8"
    )

    recorded_agents: list[dict[str, Any]] = []
    recorded_phases: list[str] = []
    verifier_verdict = {"value": "PASS"}

    def mock_agent(
        prompt: str | None = None,
        schema: dict[str, Any] | str | None = None,
        role: str | None = None,
        type_name: str = "self",
        workspace: str = "inherit",
        model: str | None = None,
    ) -> Any:
        assert prompt and isinstance(prompt, str)
        assert schema is not None, f"agent({role}) MUST pass required JSON schema"
        assert workspace in ("inherit", "branch", "share")
        recorded_agents.append(
            {"role": role, "type_name": type_name, "model": model, "prompt": prompt}
        )

        async def _run() -> dict[str, Any]:
            if role and "Verifier" in role:
                v = verifier_verdict["value"]
                return {
                    "verdict": v,
                    "findings": [] if v == "PASS" else ["Missing export in cards-a.ts"],
                    "summary": "ok" if v == "PASS" else "found defect",
                }
            if role and "Synthesis" in role:
                return {"draftPath": "draft.json", "summary": "merged"}
            if role and "Shard" in role:
                return {"shardName": role, "modifiedFiles": [], "summary": "done"}
            return {"outputPath": "chunk.json", "summary": "extracted"}

        return _run()

    async def mock_parallel(items: list[Any], fn: Any) -> list[Any]:
        assert isinstance(items, list)
        assert callable(fn)
        return list(await asyncio.gather(*(fn(item) for item in items)))

    runtime = {
        "agent": mock_agent,
        "parallel": mock_parallel,
        "phase": lambda name: recorded_phases.append(name),
        "log": lambda *_a: None,
    }

    wf_a_path = (
        WORKTREE_ROOT / "pipeline" / "antigravity" / "workflows" / "phase_a_parallel_extract.py"
    )
    ns_a = _load_workflow_module(wf_a_path, runtime)
    ns_a["_run_ingest_spec"] = lambda _r, gid, _d: {
        "gameId": gid,
        "clauseCount": 12,
        "slotCount": 30,
        "openAmbiguities": 0,
    }

    wf_bc_path = (
        WORKTREE_ROOT / "pipeline" / "antigravity" / "workflows" / "phase_b_c_parallel_build.py"
    )
    ns_bc = _load_workflow_module(wf_bc_path, runtime)

    # Guardrail: Cwd != repo_root MUST fail fast so worktree agents never write to main
    with pytest.raises(RuntimeError, match="Cwd"):
        asyncio.run(ns_a["main"]({"game_id": paths.game_id, "repo_root": str(repo)}))
    with pytest.raises(RuntimeError, match="Cwd"):
        asyncio.run(
            ns_bc["main"](
                {
                    "game_id": paths.game_id,
                    "stage": "B",
                    "repo_root": str(repo),
                    "shards": [
                        {"name": "a", "ownedPaths": ["games/x/rules/src/a.ts"], "scope": "s"}
                    ],
                }
            )
        )

    # Guardrail: _validate_shards rejects parent-child overlap, ./ alias, abs path, .., root
    validate_shards = ns_bc["_validate_shards"]
    with pytest.raises(ValueError, match="Overlapping"):
        validate_shards(
            [
                {"name": "a", "ownedPaths": ["games/x/rules/src"], "scope": "dir"},
                {"name": "b", "ownedPaths": ["games/x/rules/src/cards.ts"], "scope": "file"},
            ]
        )
    with pytest.raises(ValueError, match="Overlapping"):
        validate_shards(
            [
                {"name": "a", "ownedPaths": ["./games/x/rules/src/a.ts"], "scope": "a"},
                {"name": "b", "ownedPaths": ["games/x/rules/src/a.ts"], "scope": "b"},
            ]
        )
    for bad_path in ("/abs/path.ts", "../escape.ts", "."):
        with pytest.raises(ValueError):
            validate_shards([{"name": "a", "ownedPaths": [bad_path], "scope": "bad"}])
    with pytest.raises(ValueError, match="scope"):
        validate_shards([{"name": "a", "ownedPaths": ["games/x/rules/src/a.ts"]}])
    with pytest.raises(ValueError, match="Overlapping"):
        validate_shards(
            [
                {"name": "a", "ownedPaths": ["games/x/rules/Src/a.ts"], "scope": "a"},
                {"name": "b", "ownedPaths": ["games/x/rules/src/a.ts"], "scope": "b"},
            ]
        )

    monkeypatch.chdir(repo)

    # 1. Dry-run Phase A workflow
    res_a = asyncio.run(ns_a["main"]({"game_id": paths.game_id, "repo_root": str(repo)}))
    assert res_a["chunkCount"] == 2
    assert res_a["sheetBatchCount"] == 1
    assert res_a["nextAction"] == "HANDOFF_TO_GATE_1"
    assert any("Card Sprite-Sheet" in p for p in recorded_phases)
    sheet_agent = next(a for a in recorded_agents if a["role"] == "PhaseA-Sheets-01")
    assert "components-summary.json" in sheet_agent["prompt"]
    merge_agent = next(a for a in recorded_agents if a["role"] == "PhaseA-Synthesis-Architect")
    assert merge_agent["model"] == "pro"
    assert "sheets-01.json" in merge_agent["prompt"]
    assert "marker.obj" in merge_agent["prompt"]

    # 2. Dry-run Phase B/C2 workflow (Verifier PASS -> runs run-gate)
    recorded_agents.clear()
    recorded_phases.clear()
    cli_calls: list[list[str]] = []

    def mock_cli_json(_r: Path, cli_args: list[str]) -> tuple[int, dict[str, Any]]:
        cli_calls.append(cli_args)
        if cli_args[0] == "status":
            return 0, {"halted": False, "canEditRulesSrc": True, "canEditAppSrc": True}
        return 0, {"passed": True, "halted": False}

    ns_bc["_run_cli_json"] = mock_cli_json
    shards_arg = [
        {
            "name": "cards-a",
            "ownedPaths": [f"games/{paths.game_id}/rules/src/cards-a.ts"],
            "scope": "Card group A",
        },
        {
            "name": "cards-b",
            "ownedPaths": [f"games/{paths.game_id}/rules/src/cards-b.ts"],
            "scope": "Card group B",
        },
    ]
    res_b = asyncio.run(
        ns_bc["main"](
            {
                "game_id": paths.game_id,
                "stage": "B",
                "repo_root": str(repo),
                "shards": shards_arg,
            }
        )
    )
    assert res_b["shardCount"] == 2
    assert res_b["gateSkippedByVerifier"] is False
    assert res_b["gateExitCode"] == 0
    assert res_b["nextAction"] == "STAGE_GATE_PASSED"
    assert any(c[0] == "run-gate" for c in cli_calls)
    verifier = next(a for a in recorded_agents if a["role"] == "PhaseB-ReadOnly-Verifier")
    assert verifier["type_name"] == "research"
    assert verifier["model"] == "pro"

    # 3. Verifier FAIL -> skips run-gate cleanly without burning a circuit-breaker round
    cli_calls.clear()
    verifier_verdict["value"] = "FAIL"
    res_fail = asyncio.run(
        ns_bc["main"](
            {
                "game_id": paths.game_id,
                "stage": "B",
                "repo_root": str(repo),
                "shards": shards_arg,
            }
        )
    )
    assert res_fail["gateSkippedByVerifier"] is True
    assert res_fail["gateExitCode"] is None
    assert res_fail["nextAction"] == "FIX_VERIFIER_FINDINGS"
    assert not any(c[0] == "run-gate" for c in cli_calls)

    # 4. Dry-run Phase C1 workflow with post-gate multimodal screenshot verification
    c1_shots_dir = paths.work_dir / "c1-screenshots"
    c1_shots_dir.mkdir(parents=True, exist_ok=True)
    (c1_shots_dir / "01-opening.png").write_bytes(b"\x89PNG\r\n\x1a\n")
    (c1_shots_dir / "02-midgame.png").write_bytes(b"\x89PNG\r\n\x1a\n")

    recorded_agents.clear()
    cli_calls.clear()
    verifier_verdict["value"] = "PASS"
    c1_shards = [
        {
            "name": "tabletop",
            "ownedPaths": [f"games/{paths.game_id}/prototype/src/CentralTabletop.tsx"],
            "scope": "Central tabletop deck and display",
        }
    ]
    res_c1 = asyncio.run(
        ns_bc["main"](
            {
                "game_id": paths.game_id,
                "stage": "C1",
                "repo_root": str(repo),
                "shards": c1_shards,
            }
        )
    )
    assert res_c1["gateExitCode"] == 0
    assert res_c1["nextAction"] == "STAGE_GATE_PASSED"
    assert res_c1["visualVerifierResult"] is not None
    assert res_c1["visualVerifierResult"]["verdict"] == "PASS"
    shard_c1 = next(a for a in recorded_agents if a["role"] == "PhaseC1-Shard-tabletop")
    assert "空间灰盒桌游原型" in shard_c1["prompt"]
    assert "c1-screenshots" in shard_c1["prompt"]
    vis_c1 = next(a for a in recorded_agents if a["role"] == "PhaseC1-Visual-Verifier")
    assert vis_c1["type_name"] == "research"
    assert vis_c1["model"] == "pro"
    assert "01-opening.png" in vis_c1["prompt"]
    assert "02-midgame.png" in vis_c1["prompt"]

    # 5. Phase C1 Visual Verifier FAIL returns FIX_VISUAL_VERIFIER_FINDINGS
    def mock_agent_visual_fail(
        prompt: str | None = None,
        schema: dict[str, Any] | str | None = None,
        role: str | None = None,
        type_name: str = "self",
        workspace: str = "inherit",
        model: str | None = None,
    ) -> Any:
        async def _run() -> dict[str, Any]:
            if role == "PhaseC1-Visual-Verifier":
                return {"verdict": "FAIL", "findings": ["Clipped hand card"], "summary": "fail"}
            if role and "Verifier" in role:
                return {"verdict": "PASS", "findings": [], "summary": "code ok"}
            return {"shardName": role or "s", "modifiedFiles": [], "summary": "done"}

        return _run()

    ns_bc["_RUNTIME"]["agent"] = mock_agent_visual_fail
    res_c1_vfail = asyncio.run(
        ns_bc["main"](
            {
                "game_id": paths.game_id,
                "stage": "C1",
                "repo_root": str(repo),
                "shards": c1_shards,
            }
        )
    )
    assert res_c1_vfail["gateExitCode"] == 0
    assert res_c1_vfail["nextAction"] == "FIX_VISUAL_VERIFIER_FINDINGS"

    # 6. Phase C1 with missing c1-screenshots returns MISSING_C1_SCREENSHOTS (never silently PASS)
    for png in c1_shots_dir.glob("*.png"):
        png.unlink()
    res_c1_missing = asyncio.run(
        ns_bc["main"](
            {
                "game_id": paths.game_id,
                "stage": "C1",
                "repo_root": str(repo),
                "shards": c1_shards,
            }
        )
    )
    assert res_c1_missing["gateExitCode"] == 0
    assert res_c1_missing["visualVerifierResult"] is None
    assert res_c1_missing["nextAction"] == "MISSING_C1_SCREENSHOTS"

    # 7. Private-mod worktree platformRoot discovery, mode="iterate", and v1.3 C1 prompt alignment
    priv_parent = tmp_path / "priv-mod-repo"
    priv_wt = priv_parent / ".worktrees" / "feat-priv-iter"
    priv_wt.mkdir(parents=True)
    for d in (priv_parent, priv_wt):
        (d / "pnpm-workspace.yaml").write_text("packages:\n  - games/*/*\n", encoding="utf-8")
        (d / "AGENTS.md").write_text("# Private Mod Repo\n", encoding="utf-8")
    (priv_parent / ".tgf-repo.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "defaultProfile": "private-mod",
                "platformRoot": str(WORKTREE_ROOT),
            }
        )
        + "\n",
        encoding="utf-8",
    )
    resolved_bc_plat = ns_bc["_resolve_platform_root"](priv_wt)
    assert resolved_bc_plat == WORKTREE_ROOT.resolve()
    resolved_a_plat = ns_a["_resolve_platform_root"](priv_wt)
    assert resolved_a_plat == WORKTREE_ROOT.resolve()
    cli_cmd_priv = ns_bc["_build_cli_cmd"](priv_wt, ["status", "--game", "demo-mod"])
    assert str(WORKTREE_ROOT) in " ".join(cli_cmd_priv)

    recorded_agents.clear()
    cli_calls.clear()
    ns_bc["_RUNTIME"]["agent"] = mock_agent
    ns_bc["_run_cli_json"] = lambda _r, cli_args: (
        (
            0,
            {
                "halted": False,
                "profile": "private-mod",
                "canEditRulesSrc": True,
                "canEditAppSrc": False,
            },
        )
        if cli_args[0] == "status"
        else (0, {"passed": True, "halted": False})
    )
    priv_shots = priv_wt / "data" / "pipeline" / "demo-mod" / "c1-screenshots"
    priv_shots.mkdir(parents=True, exist_ok=True)
    (priv_shots / "01-open.png").write_bytes(b"\x89PNG\r\n\x1a\nok")

    monkeypatch.chdir(priv_wt)
    res_iter = asyncio.run(
        ns_bc["main"](
            {
                "game_id": "demo-mod",
                "stage": "C1",
                "mode": "iterate",
                "issue_number": 2,
                "feedback_summary": "固化真实货架 C1 E2E 脚本并验证 15 步交互教程",
                "repo_root": str(priv_wt),
                "shards": [
                    {
                        "name": "c1-e2e",
                        "ownedPaths": ["games/demo-mod/prototype/scripts/verify-c1-e2e.mjs"],
                        "scope": "固化真实货架 E2E",
                    }
                ],
            }
        )
    )
    assert res_iter["mode"] == "iterate"
    assert res_iter["profile"] == "private-mod"
    assert res_iter["nextAction"] == "STAGE_GATE_PASSED"
    iter_shard = next(a for a in recorded_agents if a["role"] == "PhaseC1-Shard-c1-e2e")
    assert "mode=iterate" in iter_shard["prompt"]
    assert "Issue #2" in iter_shard["prompt"]
    assert "private-mod" in iter_shard["prompt"]
    assert "flexWrap: 'wrap'" not in iter_shard["prompt"]
    assert "open-tutorial-btn" in iter_shard["prompt"]
    assert "open-rules-modal-btn" in iter_shard["prompt"]
    assert str(priv_wt.resolve()) in iter_shard["prompt"]
    iter_verifier = next(a for a in recorded_agents if a["role"] == "PhaseC1-ReadOnly-Verifier")
    assert str(priv_wt.resolve()) in iter_verifier["prompt"]
    expected_script = (
        priv_wt.resolve() / "games/demo-mod/prototype/scripts/verify-c1-e2e.mjs"
    ).as_posix()
    assert expected_script in iter_verifier["prompt"]
    iter_visual = next(a for a in recorded_agents if a["role"] == "PhaseC1-Visual-Verifier")
    assert str(priv_wt.resolve()) in iter_visual["prompt"]
    expected_shot = (
        priv_wt.resolve() / "data/pipeline/demo-mod/c1-screenshots/01-open.png"
    ).as_posix()
    assert expected_shot in iter_visual["prompt"]


def test_intake_localize_workflow_sharding_and_dry_run(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo, _ = _make_repo(tmp_path)
    output_dir = repo / "inputs" / "sample-intake"
    (output_dir / "meta").mkdir(parents=True, exist_ok=True)

    intake_manifest: dict[str, Any] = {
        "schemaVersion": 1,
        "sourceKind": "workshop_mod",
        "sourceName": "sample-intake",
        "selectedModules": ["core"],
        "scopeHash": "sha256:scope123",
        "requestedCopyMode": "hardlink",
        "effectiveCopyMode": "hardlink",
        "coreDocuments": [
            {
                "docId": "doc-core-01",
                "title": "Core Rules",
                "sourceRelPath": "rules.pdf",
                "moduleId": "core",
                "role": "core_rulebook",
                "confidence": "high",
                "reason": "core",
                "pageCount": 20,
                "extractableChars": 12000,
                "materializedPath": "rulebook/doc-core-01.pdf",
            }
        ],
        "narrativeDocuments": [
            {
                "docId": "doc-narr-01",
                "title": "Story Book",
                "sourceRelPath": "story.pdf",
                "moduleId": "core",
                "role": "narrative_book",
                "confidence": "high",
                "reason": "narrative",
                "pageCount": 60,
                "extractableChars": 30000,
                "materializedPath": "rulebook/narrative/doc-narr-01.pdf",
            },
            {
                "docId": "doc-ap-02",
                "title": "Action Point Chronicles",
                "sourceRelPath": "ap-chronicles.pdf",
                "moduleId": "core",
                "role": "campaign_journal",
                "confidence": "high",
                "reason": "narrative",
                "pageCount": 40,
                "extractableChars": 12000,
                "materializedPath": "rulebook/narrative/doc-ap-02.pdf",
            },
        ],
        "slicedDecks": [
            {
                "deckId": "deck-1",
                "slug": "action-deck",
                "name": "Action Deck",
                "moduleId": "core",
                "cols": 2,
                "rows": 2,
                "gridSource": "tts_manifest",
                "uniqueBack": False,
                "sheetPath": "assets/cards/sheets/deck-1.png",
                "sharedBackPath": "assets/cards/backs/deck-1.png",
                "cellsDir": "assets/cards/sliced/action-deck",
                "cellAspectRatio": 0.714,
                "nonBlankCells": 3,
                "totalCardCopies": 5,
                "cards": [
                    {
                        "intakeAssetId": f"card-{idx}",
                        "cardId": idx,
                        "row": 0,
                        "col": idx - 1,
                        "copyCount": 1,
                        "nickname": f"Card {idx}",
                        "description": f"Effect {idx}",
                        "facePath": f"assets/cards/sliced/action-deck/r00_c0{idx - 1}.png",
                    }
                    for idx in range(1, 4)
                ],
            }
        ],
        "assets": [
            {
                "intakeAssetId": "board-main",
                "name": "Main Board",
                "moduleId": "core",
                "category": "board",
                "sourceRelPath": "board.png",
                "sha256": "sha256:abc",
                "ext": ".png",
                "materializedPath": "assets/boards/board-main.png",
            },
            {
                "intakeAssetId": "cover-l2",
                "name": "Box Cover",
                "moduleId": "core",
                "category": "ignored_l2",
                "sourceRelPath": "cover.png",
                "sha256": "sha256:def",
                "ext": ".png",
                "materializedPath": "assets/ignored-l2/cover.png",
            },
        ],
        "componentFiles": ["components/cards.csv"],
        "unsupported3dFiles": [],
        "ignoredL2Files": ["assets/ignored-l2/cover.png"],
    }
    (output_dir / "intake-manifest.json").write_text(
        json.dumps(intake_manifest, indent=2, ensure_ascii=False), encoding="utf-8"
    )
    glossary_file = output_dir / "glossary.json"
    glossary_file.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "sourceName": "sample-intake",
                "entries": [
                    {
                        "canonicalEn": "Action Point",
                        "zh": "行动点",
                        "aliasesEn": ["AP"],
                        "category": "resource",
                        "locked": True,
                    }
                ],
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    from tgf_pipeline.intake.validator import compute_file_sha256

    locked_glossary_hash = compute_file_sha256(glossary_file)
    (output_dir / "meta" / "intake-state.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "sourceDir": "/tmp/raw",
                "sourceKind": "workshop_mod",
                "scopeConfirmed": True,
                "selectedModules": ["core"],
                "documentRoles": {"doc-core-01": "core_rulebook"},
                "scopeHash": "sha256:scope123",
                "materializedScopeHash": "sha256:scope123",
                "glossaryLocked": True,
                "glossaryHash": locked_glossary_hash,
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )

    recorded_agents: list[dict[str, Any]] = []
    recorded_phases: list[str] = []

    def _extract_target_path(prompt: str) -> Path:
        m = re.search(r"写入 `([^`]+\.json)`", prompt)
        assert m, f"Expected target json path in prompt: {prompt[:200]}"
        return Path(m.group(1))

    def _extract_expected_ids(prompt: str) -> list[str]:
        return re.findall(r"^- `([^`]+)`（kind=", prompt, flags=re.MULTILINE)

    def mock_agent(
        prompt: str | None = None,
        schema: dict[str, Any] | str | None = None,
        role: str | None = None,
        type_name: str = "self",
        workspace: str = "inherit",
        model: str | None = None,
    ) -> Any:
        assert prompt and schema is not None
        recorded_agents.append({"role": role, "model": model, "prompt": prompt})

        async def _run() -> dict[str, Any]:
            if role and "Repair" in role:
                return {
                    "catalogPath": str(output_dir / "localized-catalog.json"),
                    "ruleSummaryCount": 1,
                    "entityCount": 4,
                    "summary": "repaired catalog",
                }
            target = _extract_target_path(prompt)
            target.parent.mkdir(parents=True, exist_ok=True)
            if role and role.startswith("Intake-Rule-"):
                target.write_text(
                    json.dumps(
                        {
                            "ruleSummaries": [
                                {
                                    "sectionId": "S-TURN",
                                    "titleZh": "回合流程",
                                    "summaryZh": "每回合获得 3 点行动点。",
                                    "sourceDocId": "doc-core-01",
                                }
                            ]
                        },
                        ensure_ascii=False,
                    ),
                    encoding="utf-8",
                )
                return {"outputPath": target.as_posix(), "itemCount": 1, "summary": "rules ok"}
            ids = _extract_expected_ids(prompt)
            ents = [
                {
                    "intakeAssetId": eid,
                    "deckId": "deck-1" if eid.startswith("card-") else None,
                    "nameEn": eid,
                    "nameZh": f"中文-{eid}",
                    "entityType": "card" if eid.startswith("card-") else "board",
                    "rulesTextZh": f"消耗 1 点行动点触发 {eid} 效果。",
                    "stats": {"cardColor": "crimson", "sheetRow": 0},
                    "copyCount": 1,
                }
                for eid in ids
            ]
            target.write_text(json.dumps({"entities": ents}, ensure_ascii=False), encoding="utf-8")
            return {"outputPath": target.as_posix(), "itemCount": len(ents), "summary": "ents ok"}

        return _run()

    async def mock_parallel(items: list[Any], fn: Any) -> list[Any]:
        return list(await asyncio.gather(*(fn(item) for item in items)))

    runtime = {
        "agent": mock_agent,
        "parallel": mock_parallel,
        "phase": lambda name: recorded_phases.append(name),
        "log": lambda *_a: None,
    }

    wf_intake_path = WORKTREE_ROOT / "pipeline" / "antigravity" / "workflows" / "intake_localize.py"
    ns_intake = _load_workflow_module(wf_intake_path, runtime)

    assert ns_intake["PARALLEL_CORE_PAGES_THRESHOLD"] == 16
    assert ns_intake["PARALLEL_ENTITY_THRESHOLD"] == 40
    assert ns_intake["DEFAULT_BATCH_SIZE"] == 6
    assert ns_intake["DEFAULT_DEPTH"] == "visual-mechanics"

    # Sharding excludes ignored_l2 assets and enriches moduleId/row/col/sheetPath
    shards_2 = ns_intake["build_entity_shards"](intake_manifest, shard_size=2)
    assert len(shards_2) == 2
    assert sum(s["entityCount"] for s in shards_2) == 4
    all_ids = [item["intakeAssetId"] for s in shards_2 for item in s["items"]]
    assert all_ids == ["card-1", "card-2", "card-3", "board-main"]
    assert "cover-l2" not in all_ids
    first_card = shards_2[0]["items"][0]
    assert first_card["moduleId"] == "core"
    assert first_card["row"] == 0 and first_card["col"] == 0
    assert first_card["sheetPath"] == "assets/cards/sheets/deck-1.png"

    monkeypatch.chdir(repo)

    validate_calls: list[Path] = []
    ns_intake["_run_intake_validate"] = lambda _r, out_dir, **_kw: (
        validate_calls.append(out_dir) or (0, {"passed": True, "errors": [], "warnings": []})
    )

    res = asyncio.run(
        ns_intake["main"](
            {
                "output_dir": str(output_dir),
                "repo_root": str(repo),
                "shard_size": 2,
            }
        )
    )
    assert res["ruleShardCount"] == 1
    assert res["entityShardCount"] == 2
    assert res["reusedRuleShards"] == 0
    assert res["reusedEntityShards"] == 0
    assert res["totalEntities"] == 4
    assert res["glossaryHash"] == locked_glossary_hash
    assert res["glossaryLocked"] is True
    assert res["pendingApproval"] is False
    assert res["depth"] == "visual-mechanics"
    assert res["batchSize"] == 6
    assert res["repairInvoked"] is False
    assert res["validateExitCode"] == 0
    assert res["nextAction"] == "INTAKE_VALIDATED"
    assert validate_calls == [output_dir.resolve()]
    assert not any(a["model"] == "pro" for a in recorded_agents)
    entity_agent = next(a for a in recorded_agents if a["role"] == "Intake-Entities-01")
    assert "Effect 1" in entity_agent["prompt"]
    assert "visual-mechanics" in entity_agent["prompt"]

    # Deterministic merge wrote normalized stats and locked-term-safe narrative notes
    catalog = json.loads((output_dir / "localized-catalog.json").read_text(encoding="utf-8"))
    assert catalog["glossaryHash"] == locked_glossary_hash
    assert len(catalog["ruleSummaries"]) == 1
    assert len(catalog["entities"]) == 4
    first_ent_stats = catalog["entities"][0]["stats"]
    assert first_ent_stats["color"] == "crimson"
    assert first_ent_stats["row"] == 0
    assert "cardColor" not in first_ent_stats and "sheetRow" not in first_ent_stats
    assert first_ent_stats["localizationDepth"] == "visual-mechanics"
    joined_notes = "\n".join(catalog["narrativeIndexNotes"])
    assert "doc-narr-01" in joined_notes
    assert "叙事文档 #2" in joined_notes
    assert "doc-ap-02" not in joined_notes.lower()

    # Resume reuses valid shards without invoking flash agents again
    recorded_agents.clear()
    res_resume = asyncio.run(
        ns_intake["main"](
            {"output_dir": str(output_dir), "repo_root": str(repo), "shard_size": 2, "resume": True}
        )
    )
    assert res_resume["reusedRuleShards"] == 1
    assert res_resume["reusedEntityShards"] == 2
    assert res_resume["repairInvoked"] is False
    assert recorded_agents == []

    # Switching depth with resume=True invalidates stale entity shards cleanly
    res_depth_change = asyncio.run(
        ns_intake["main"](
            {
                "output_dir": str(output_dir),
                "repo_root": str(repo),
                "shard_size": 2,
                "depth": "index",
                "resume": True,
            }
        )
    )
    assert res_depth_change["reusedRuleShards"] == 1
    assert res_depth_change["reusedEntityShards"] == 0

    # Non-string deckId is rejected by deterministic shard validation
    bad_deck_path = output_dir / "meta" / "localize-shards" / "bad-deck.json"
    bad_deck_path.write_text(
        json.dumps(
            {
                "entities": [
                    {
                        "intakeAssetId": "card-1",
                        "deckId": 123,
                        "nameEn": "Card 1",
                        "nameZh": "卡一",
                        "entityType": "card",
                        "rulesTextZh": "抽 1 张牌。",
                        "copyCount": 1,
                    }
                ]
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    _, deck_errs = ns_intake["_validate_entity_shard"](
        bad_deck_path, ["card-1"], [], depth="visual-mechanics"
    )
    assert any("deckId" in err for err in deck_errs)

    # Malformed copyCount in a shard does not crash merge_localized_catalog before pro repair
    bad_cc_path = output_dir / "meta" / "localize-shards" / "bad-cc.json"
    bad_cc_path.write_text(
        json.dumps(
            {
                "entities": [
                    {
                        "intakeAssetId": "card-1",
                        "deckId": "deck-1",
                        "nameEn": "Card 1",
                        "nameZh": "卡一",
                        "entityType": "card",
                        "rulesTextZh": "抽 1 张牌。",
                        "copyCount": "two",
                    }
                ]
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    merged_bad_cc = ns_intake["_merge_localized_catalog"](
        output_dir,
        intake_manifest,
        "sha256:gloss999",
        [],
        [({"items": [{"intakeAssetId": "card-1", "kind": "card", "copyCount": 2}]}, bad_cc_path)],
        "visual-mechanics",
        [],
    )
    assert merged_bad_cc["entityCount"] == 1
    bad_cc_catalog = json.loads((output_dir / "localized-catalog.json").read_text(encoding="utf-8"))
    assert bad_cc_catalog["entities"][0]["copyCount"] == 2

    # Initial validation failure triggers pro repair fallback and re-validates
    val_seq = iter(
        [
            (1, {"passed": False, "errors": ["untranslated term"], "warnings": []}),
            (0, {"passed": True, "errors": [], "warnings": []}),
        ]
    )
    ns_intake["_run_intake_validate"] = lambda _r, _out, **_kw: next(val_seq)
    res_repaired = asyncio.run(
        ns_intake["main"]({"output_dir": str(output_dir), "repo_root": str(repo), "shard_size": 2})
    )
    assert res_repaired["repairInvoked"] is True
    assert res_repaired["nextAction"] == "INTAKE_VALIDATED"
    repair_agent = next(a for a in recorded_agents if a["role"] == "Intake-Catalog-Repair")
    assert repair_agent["model"] == "pro"
    assert "untranslated term" in repair_agent["prompt"]

    # Persistent validation failure after repair yields FIX_INTAKE_VALIDATION
    ns_intake["_run_intake_validate"] = lambda _r, _out, **_kw: (
        1,
        {"passed": False, "errors": ["still broken"], "warnings": []},
    )
    res_fail = asyncio.run(
        ns_intake["main"]({"output_dir": str(output_dir), "repo_root": str(repo), "shard_size": 2})
    )
    assert res_fail["repairInvoked"] is True
    assert res_fail["validateExitCode"] == 1
    assert res_fail["nextAction"] == "FIX_INTAKE_VALIDATION"

    # Invalid depth / batch_size fail fast
    with pytest.raises(ValueError, match="depth"):
        asyncio.run(
            ns_intake["main"](
                {"output_dir": str(output_dir), "repo_root": str(repo), "depth": "bad-mode"}
            )
        )
    with pytest.raises(ValueError, match="batch_size"):
        asyncio.run(
            ns_intake["main"](
                {"output_dir": str(output_dir), "repo_root": str(repo), "batch_size": 0}
            )
        )

    # Unlocked draft glossary runs smoothly in post-completion approval mode
    glossary_file.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "sourceName": "sample-intake",
                "entries": [
                    {
                        "canonicalEn": "Action Point",
                        "zh": "行动点",
                        "aliasesEn": ["AP"],
                        "category": "resource",
                        "locked": False,
                    }
                ],
            },
            indent=2,
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    draft_hash = compute_file_sha256(glossary_file)
    (output_dir / "meta" / "intake-state.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "sourceDir": "/tmp/raw",
                "sourceKind": "workshop_mod",
                "scopeConfirmed": True,
                "glossaryLocked": False,
                "glossaryHash": None,
            }
        ),
        encoding="utf-8",
    )
    # require_locked_glossary=True still fails fast
    with pytest.raises(RuntimeError, match="glossary"):
        asyncio.run(
            ns_intake["main"](
                {
                    "output_dir": str(output_dir),
                    "repo_root": str(repo),
                    "require_locked_glossary": True,
                }
            )
        )

    draft_val_flags: list[bool] = []
    ns_intake["_run_intake_validate"] = lambda _r, _out, **kw: (
        draft_val_flags.append(bool(kw.get("allow_draft_glossary")))
        or (0, {"passed": True, "errors": [], "warnings": []})
    )
    res_draft = asyncio.run(
        ns_intake["main"](
            {"output_dir": str(output_dir), "repo_root": str(repo), "shard_size": 2}
        )
    )
    assert res_draft["glossaryLocked"] is False
    assert res_draft["pendingApproval"] is True
    assert res_draft["glossaryHash"] == draft_hash
    assert res_draft["nextAction"] == "AWAIT_STAGE0_APPROVAL"
    assert draft_val_flags == [True]

    # Missing glossary.json still fails fast
    glossary_file.unlink()
    with pytest.raises(RuntimeError, match="glossary.json"):
        asyncio.run(ns_intake["main"]({"output_dir": str(output_dir), "repo_root": str(repo)}))


def test_intake_localize_batching_retries_depth_and_pdf_extract(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo, _ = _make_repo(tmp_path)
    output_dir = repo / "inputs" / "batched-intake"
    (output_dir / "meta").mkdir(parents=True, exist_ok=True)
    (output_dir / "rulebook" / "core").mkdir(parents=True, exist_ok=True)

    write_synthetic_pdf(
        output_dir / "rulebook" / "core" / "doc-text.pdf",
        ["Core Rules Page 1: Spend Action Point."],
    )
    write_synthetic_pdf(
        output_dir / "rulebook" / "core" / "doc-scan.pdf",
        ["", ""],
    )

    intake_manifest: dict[str, Any] = {
        "schemaVersion": 1,
        "sourceKind": "fallback_dir",
        "sourceName": "batched-intake",
        "selectedModules": ["core"],
        "scopeHash": "sha256:scope456",
        "requestedCopyMode": "copy",
        "effectiveCopyMode": "copy",
        "coreDocuments": [
            {
                "docId": "doc-text",
                "title": "Text Rules",
                "sourceRelPath": "text.pdf",
                "moduleId": "core",
                "role": "core_rulebook",
                "confidence": "high",
                "reason": "core",
                "pageCount": 1,
                "extractableChars": 40,
                "materializedPath": "rulebook/core/doc-text.pdf",
            },
            {
                "docId": "doc-scan",
                "title": "Scan Guide",
                "sourceRelPath": "scan.pdf",
                "moduleId": "core",
                "role": "quickstart",
                "confidence": "high",
                "reason": "scan",
                "pageCount": 2,
                "extractableChars": 0,
                "materializedPath": "rulebook/core/doc-scan.pdf",
            },
        ],
        "narrativeDocuments": [],
        "slicedDecks": [
            {
                "deckId": "deck-1",
                "slug": "d1",
                "name": "Deck One",
                "moduleId": "core",
                "cols": 5,
                "rows": 1,
                "gridSource": "tts_manifest",
                "uniqueBack": False,
                "sheetPath": "assets/cards/sheets/d1.png",
                "sharedBackPath": None,
                "cellsDir": "assets/cards/sliced/d1",
                "cellAspectRatio": 0.7,
                "nonBlankCells": 5,
                "totalCardCopies": 5,
                "cards": [
                    {
                        "intakeAssetId": f"c-{idx}",
                        "cardId": idx,
                        "row": 0,
                        "col": idx - 1,
                        "copyCount": 1,
                        "nickname": f"Card {idx}",
                        "description": "",
                        "facePath": f"assets/cards/sliced/d1/c{idx}.png",
                    }
                    for idx in range(1, 6)
                ],
            }
        ],
        "assets": [],
        "componentFiles": [],
        "unsupported3dFiles": [],
        "ignoredL2Files": [],
    }
    (output_dir / "intake-manifest.json").write_text(
        json.dumps(intake_manifest, indent=2), encoding="utf-8"
    )
    batched_glossary = output_dir / "glossary.json"
    batched_glossary.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "sourceName": "batched-intake",
                "entries": [
                    {
                        "canonicalEn": "Action Point",
                        "zh": "行动点",
                        "aliasesEn": ["AP"],
                        "locked": True,
                    }
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    from tgf_pipeline.intake.validator import compute_file_sha256

    batched_hash = compute_file_sha256(batched_glossary)
    (output_dir / "meta" / "intake-state.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "sourceDir": "/tmp/raw",
                "sourceKind": "fallback_dir",
                "scopeConfirmed": True,
                "glossaryLocked": True,
                "glossaryHash": batched_hash,
            }
        ),
        encoding="utf-8",
    )

    batch_sizes_seen: list[int] = []
    attempts_by_role: dict[str, int] = {}
    prompts_by_role: dict[str, list[str]] = {}
    verifier_calls: list[dict[str, Any]] = []

    def mock_agent(
        prompt: str | None = None,
        schema: dict[str, Any] | str | None = None,
        role: str | None = None,
        type_name: str = "self",
        workspace: str = "inherit",
        model: str | None = None,
    ) -> Any:
        assert prompt and schema is not None and role
        attempts_by_role[role] = attempts_by_role.get(role, 0) + 1
        prompts_by_role.setdefault(role, []).append(prompt)
        attempt = attempts_by_role[role]

        async def _run() -> dict[str, Any]:
            if role.startswith("Intake-Rule-Verify-"):
                verifier_calls.append(
                    {"role": role, "type_name": type_name, "model": model, "prompt": prompt}
                )
                return {
                    "verdict": "PASS",
                    "checkedPages": [1],
                    "findings": [],
                    "summary": "all pages verified",
                }
            m = re.search(r"写入 `([^`]+\.json)`", prompt)
            assert m
            target = Path(m.group(1))
            target.parent.mkdir(parents=True, exist_ok=True)
            if role.startswith("Intake-Rule-"):
                doc_id = role.removeprefix("Intake-Rule-")
                # Both docs share sectionId "S-01" to verify deterministic disambiguation
                target.write_text(
                    json.dumps(
                        {
                            "ruleSummaries": [
                                {
                                    "sectionId": "S-01",
                                    "titleZh": f"章节-{doc_id}",
                                    "summaryZh": "使用行动点推进。",
                                    "sourceDocId": doc_id,
                                }
                            ]
                        },
                        ensure_ascii=False,
                    ),
                    encoding="utf-8",
                )
                return {"outputPath": target.as_posix(), "itemCount": 1, "summary": "ok"}

            ids = re.findall(r"^- `([^`]+)`（kind=", prompt, flags=re.MULTILINE)
            # First attempt of shard 01 fails validation (locked English + deferral text)
            if role == "Intake-Entities-01" and attempt == 1:
                bad = [
                    {
                        "intakeAssetId": ids[0],
                        "deckId": "deck-1",
                        "nameEn": "Card 1",
                        "nameZh": "AP 卡",
                        "entityType": "card",
                        "rulesTextZh": "具体效果见牌面。",
                        "stats": {},
                        "copyCount": 1,
                    }
                ]
                target.write_text(
                    json.dumps({"entities": bad}, ensure_ascii=False), encoding="utf-8"
                )
                return {"outputPath": target.as_posix(), "itemCount": 1, "summary": "bad"}

            good = [
                {
                    "intakeAssetId": eid,
                    "deckId": "deck-1",
                    "nameEn": eid,
                    "nameZh": f"卡-{eid}",
                    "entityType": "card",
                    "rulesTextZh": f"消耗 1 点行动点生效（{eid}）。",
                    "stats": {"expansionZh": "核心战役"},
                    "copyCount": 1,
                }
                for eid in ids
            ]
            target.write_text(json.dumps({"entities": good}, ensure_ascii=False), encoding="utf-8")
            return {"outputPath": target.as_posix(), "itemCount": len(good), "summary": "good"}

        return _run()

    async def mock_parallel(items: list[Any], fn: Any) -> list[Any]:
        batch_sizes_seen.append(len(items))
        return list(await asyncio.gather(*(fn(item) for item in items)))

    wf_intake_path = WORKTREE_ROOT / "pipeline" / "antigravity" / "workflows" / "intake_localize.py"
    ns_intake = _load_workflow_module(
        wf_intake_path,
        {
            "agent": mock_agent,
            "parallel": mock_parallel,
            "phase": lambda _n: None,
            "log": lambda *_a: None,
        },
    )
    ns_intake["_run_intake_validate"] = lambda _r, _out, **_kw: (
        0,
        {"passed": True, "errors": [], "warnings": []},
    )
    monkeypatch.chdir(repo)

    res = asyncio.run(
        ns_intake["main"](
            {
                "output_dir": str(output_dir),
                "repo_root": str(repo),
                "platform_root": str(WORKTREE_ROOT),
                "shard_size": 1,
                "batch_size": 2,
                "depth": "visual-mechanics",
            }
        )
    )
    assert res["nextAction"] == "INTAKE_VALIDATED"
    assert res["repairInvoked"] is False
    # 2 rule docs -> batch [2]; 5 entity shards -> batches [2, 2, 1]
    assert batch_sizes_seen == [2, 2, 2, 1]
    assert attempts_by_role["Intake-Entities-01"] == 2
    retry_prompt = prompts_by_role["Intake-Entities-01"][1]
    assert "校验修复指令" in retry_prompt
    assert "见牌面" in retry_prompt
    assert "AP" in retry_prompt

    # Real PDF pre-extraction fed hybrid text+PNG for doc-text and PNGs for doc-scan
    assert "meta/localize-inputs/rule-doc-text.txt" in prompts_by_role["Intake-Rule-doc-text"][0]
    assert (
        "meta/localize-inputs/pages-doc-text/page-001.png"
        in prompts_by_role["Intake-Rule-doc-text"][0]
    )
    assert "图文双轨对照铁律" in prompts_by_role["Intake-Rule-doc-text"][0]
    assert (
        "meta/localize-inputs/pages-doc-scan/page-001.png"
        in prompts_by_role["Intake-Rule-doc-scan"][0]
    )
    # Both core rule docs received independent read-only multimodal verification
    assert res["renderMode"] == "hybrid"
    assert res["verifiedRuleShards"] == 2
    assert res["verificationFailures"] == 0
    assert res["verificationReportPath"] == "meta/localize-shards/verification-report.json"
    assert (output_dir / "meta" / "localize-shards" / "verification-report.json").is_file()
    assert {c["role"] for c in verifier_calls} == {
        "Intake-Rule-Verify-doc-text",
        "Intake-Rule-Verify-doc-scan",
    }
    assert all(c["type_name"] == "research" and c["model"] == "pro" for c in verifier_calls)

    # Duplicate sectionId across two rule docs was deterministically disambiguated
    catalog = json.loads((output_dir / "localized-catalog.json").read_text(encoding="utf-8"))
    sec_ids = [s["sectionId"] for s in catalog["ruleSummaries"]]
    assert len(sec_ids) == 2 and len(set(sec_ids)) == 2
    assert catalog["entities"][0]["stats"]["campaign"] == "核心战役"
    assert "expansionZh" not in catalog["entities"][0]["stats"]

    # Index depth mode marks empty-description cards with needsVisualExtract=True
    res_index = asyncio.run(
        ns_intake["main"](
            {
                "output_dir": str(output_dir),
                "repo_root": str(repo),
                "platform_root": str(WORKTREE_ROOT),
                "shard_size": 5,
                "batch_size": 2,
                "depth": "index",
                "resume": False,
            }
        )
    )
    assert res_index["depth"] == "index"
    idx_prompt = prompts_by_role["Intake-Entities-01"][-1]
    assert "depth=`index`" in idx_prompt
    assert "needsVisualExtract=true" in idx_prompt
    idx_catalog = json.loads((output_dir / "localized-catalog.json").read_text(encoding="utf-8"))
    assert idx_catalog["entities"][0]["stats"]["localizationDepth"] == "index"
    assert idx_catalog["entities"][0]["stats"]["needsVisualExtract"] is True


def test_intake_localize_chunks_long_scanned_rulebook_full_pages(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo, _ = _make_repo(tmp_path)
    output_dir = repo / "inputs" / "chunked-rules"
    (output_dir / "meta").mkdir(parents=True, exist_ok=True)
    (output_dir / "rulebook" / "core").mkdir(parents=True, exist_ok=True)
    write_synthetic_pdf(output_dir / "rulebook" / "core" / "big-scan.pdf", ["", "", "", "", ""])

    intake_manifest: dict[str, Any] = {
        "schemaVersion": 1,
        "sourceKind": "fallback_dir",
        "sourceName": "chunked-rules",
        "selectedModules": ["core"],
        "scopeHash": "sha256:scope789",
        "requestedCopyMode": "copy",
        "effectiveCopyMode": "copy",
        "coreDocuments": [
            {
                "docId": "big-scan",
                "title": "Big Scan",
                "sourceRelPath": "big-scan.pdf",
                "moduleId": "core",
                "role": "core_rulebook",
                "confidence": "high",
                "reason": "core",
                "pageCount": 5,
                "extractableChars": 0,
                "materializedPath": "rulebook/core/big-scan.pdf",
            }
        ],
        "narrativeDocuments": [],
        "slicedDecks": [],
        "assets": [],
        "componentFiles": [],
        "unsupported3dFiles": [],
        "ignoredL2Files": [],
    }
    (output_dir / "intake-manifest.json").write_text(
        json.dumps(intake_manifest, indent=2), encoding="utf-8"
    )
    (output_dir / "glossary.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "sourceName": "chunked-rules",
                "entries": [
                    {"canonicalEn": "Action Point", "zh": "行动点", "locked": False}
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (output_dir / "meta" / "intake-state.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "sourceDir": "/tmp/raw",
                "sourceKind": "fallback_dir",
                "scopeConfirmed": True,
                "glossaryLocked": False,
                "glossaryHash": None,
            }
        ),
        encoding="utf-8",
    )

    seen_roles: list[str] = []
    seen_prompts: dict[str, str] = {}
    seen_verify_roles: list[str] = []

    def mock_agent(
        prompt: str | None = None,
        schema: dict[str, Any] | str | None = None,
        role: str | None = None,
        type_name: str = "self",
        workspace: str = "inherit",
        model: str | None = None,
    ) -> Any:
        assert prompt and schema is not None and role
        if role.startswith("Intake-Rule-Verify-"):
            seen_verify_roles.append(role)

            async def _verify() -> dict[str, Any]:
                assert type_name == "research"
                return {
                    "verdict": "PASS",
                    "checkedPages": [1, 2],
                    "findings": [],
                    "summary": "chunk verified",
                }

            return _verify()

        seen_roles.append(role)
        seen_prompts[role] = prompt
        m = re.search(r"写入 `([^`]+\.json)`", prompt)
        assert m
        target = Path(m.group(1))
        target.parent.mkdir(parents=True, exist_ok=True)

        async def _run() -> dict[str, Any]:
            target.write_text(
                json.dumps(
                    {
                        "ruleSummaries": [
                            {
                                "sectionId": f"SEC-{role}",
                                "titleZh": f"片段-{role}",
                                "summaryZh": "消耗行动点执行完整规则。",
                                "sourceDocId": "big-scan",
                            }
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            return {"outputPath": target.as_posix(), "itemCount": 1, "summary": "chunk ok"}

        return _run()

    async def mock_parallel(items: list[Any], fn: Any) -> list[Any]:
        return list(await asyncio.gather(*(fn(item) for item in items)))

    wf_intake_path = WORKTREE_ROOT / "pipeline" / "antigravity" / "workflows" / "intake_localize.py"
    ns_intake = _load_workflow_module(
        wf_intake_path,
        {
            "agent": mock_agent,
            "parallel": mock_parallel,
            "phase": lambda _n: None,
            "log": lambda *_a: None,
        },
    )
    ns_intake["_run_intake_validate"] = lambda _r, _out, **_kw: (
        0,
        {"passed": True, "errors": [], "warnings": []},
    )
    monkeypatch.chdir(repo)

    res = asyncio.run(
        ns_intake["main"](
            {
                "output_dir": str(output_dir),
                "repo_root": str(repo),
                "platform_root": str(WORKTREE_ROOT),
                "rule_page_chunk_size": 2,
                "batch_size": 2,
            }
        )
    )
    assert res["ruleShardCount"] == 3
    assert res["pendingApproval"] is True
    assert res["nextAction"] == "AWAIT_STAGE0_APPROVAL"
    assert seen_roles == [
        "Intake-Rule-big-scan-p001-002",
        "Intake-Rule-big-scan-p003-004",
        "Intake-Rule-big-scan-p005-005",
    ]
    assert seen_verify_roles == [
        "Intake-Rule-Verify-big-scan-p001-002",
        "Intake-Rule-Verify-big-scan-p003-004",
        "Intake-Rule-Verify-big-scan-p005-005",
    ]
    assert res["verifiedRuleShards"] == 3
    assert "page-001.png" in seen_prompts["Intake-Rule-big-scan-p001-002"]
    assert "page-005.png" in seen_prompts["Intake-Rule-big-scan-p005-005"]
    catalog = json.loads((output_dir / "localized-catalog.json").read_text(encoding="utf-8"))
    assert [s["sectionId"] for s in catalog["ruleSummaries"]] == [
        "SEC-Intake-Rule-big-scan-p001-002",
        "SEC-Intake-Rule-big-scan-p003-004",
        "SEC-Intake-Rule-big-scan-p005-005",
    ]


def test_intake_localize_hybrid_verifier_retry_and_opt_in_narrative(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo, _ = _make_repo(tmp_path)
    output_dir = repo / "inputs" / "hybrid-verify"
    (output_dir / "meta").mkdir(parents=True, exist_ok=True)
    (output_dir / "rulebook" / "core").mkdir(parents=True, exist_ok=True)
    (output_dir / "rulebook" / "narrative").mkdir(parents=True, exist_ok=True)

    clean_p = (
        "Core Turn Sequence: Each player receives three action points at the start of their turn "
        "and may spend them to move, scout, construct camps, or resolve encounter challenges."
    )
    garbled_p = (
        "Dice Icon Reference \ufffd\ue001\ue002: Compare rolled shield and blade icons to resolve "
        "each combat round cleanly without skipping modifiers."
    )
    write_synthetic_pdf(
        output_dir / "rulebook" / "core" / "core-rules.pdf",
        [clean_p, clean_p, "", garbled_p],
    )
    write_synthetic_pdf(
        output_dir / "rulebook" / "narrative" / "story-ap.pdf",
        [clean_p, ""],
    )

    intake_manifest: dict[str, Any] = {
        "schemaVersion": 1,
        "sourceKind": "fallback_dir",
        "sourceName": "hybrid-verify",
        "selectedModules": ["core"],
        "scopeHash": "sha256:hv1",
        "requestedCopyMode": "copy",
        "effectiveCopyMode": "copy",
        "coreDocuments": [
            {
                "docId": "core-rules",
                "title": "Core Rules",
                "sourceRelPath": "core-rules.pdf",
                "moduleId": "core",
                "role": "core_rulebook",
                "confidence": "high",
                "reason": "core",
                "pageCount": 4,
                "extractableChars": 300,
                "materializedPath": "rulebook/core/core-rules.pdf",
            }
        ],
        "narrativeDocuments": [
            {
                "docId": "story-ap",
                "title": "Campaign Chronicle",
                "sourceRelPath": "story-ap.pdf",
                "moduleId": "core",
                "role": "narrative_book",
                "confidence": "high",
                "reason": "narrative",
                "pageCount": 2,
                "extractableChars": 120,
                "materializedPath": "rulebook/narrative/story-ap.pdf",
            }
        ],
        "slicedDecks": [
            {
                "deckId": "d1",
                "slug": "d1",
                "name": "Deck One",
                "moduleId": "core",
                "cols": 1,
                "rows": 1,
                "gridSource": "tts_manifest",
                "uniqueBack": False,
                "sheetPath": "assets/cards/sheets/d1.png",
                "sharedBackPath": None,
                "cellsDir": "assets/cards/sliced/d1",
                "cellAspectRatio": 0.7,
                "nonBlankCells": 1,
                "totalCardCopies": 1,
                "cards": [
                    {
                        "intakeAssetId": "card-only",
                        "cardId": 1,
                        "row": 0,
                        "col": 0,
                        "copyCount": 1,
                        "nickname": "Scout",
                        "description": "Gain 1 AP",
                        "facePath": "assets/cards/sliced/d1/c1.png",
                    }
                ],
            }
        ],
        "assets": [],
        "componentFiles": [],
        "unsupported3dFiles": [],
        "ignoredL2Files": [],
    }
    (output_dir / "intake-manifest.json").write_text(
        json.dumps(intake_manifest, indent=2), encoding="utf-8"
    )
    (output_dir / "glossary.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "sourceName": "hybrid-verify",
                "entries": [
                    {
                        "canonicalEn": "Action Point",
                        "zh": "行动点",
                        "aliasesEn": ["AP"],
                        "locked": False,
                    }
                ],
            },
            ensure_ascii=False,
        ),
        encoding="utf-8",
    )
    (output_dir / "meta" / "intake-state.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "sourceDir": "/tmp/raw",
                "sourceKind": "fallback_dir",
                "scopeConfirmed": True,
                "glossaryLocked": False,
                "glossaryHash": None,
            }
        ),
        encoding="utf-8",
    )

    prompts_seen: dict[str, list[str]] = {}
    verify_attempts: dict[str, int] = {}

    def mock_agent(
        prompt: str | None = None,
        schema: dict[str, Any] | str | None = None,
        role: str | None = None,
        type_name: str = "self",
        workspace: str = "inherit",
        model: str | None = None,
    ) -> Any:
        assert prompt and schema is not None and role
        prompts_seen.setdefault(role, []).append(prompt)

        async def _run() -> dict[str, Any]:
            if "-Verify-" in role:
                assert type_name == "research"
                verify_attempts[role] = verify_attempts.get(role, 0) + 1
                att = verify_attempts[role]
                # Chunk 1 fails on attempt 1 with explicit icon finding
                if role == "Intake-Rule-Verify-core-rules-p001-002" and att == 1:
                    return {
                        "verdict": "FAIL",
                        "checkedPages": [1, 2],
                        "findings": [
                            {
                                "page": 2,
                                "category": "missing_icon",
                                "detail": "遗漏骰面图标说明",
                            }
                        ],
                        "summary": "page 2 missing dice icon",
                    }
                # Chunk 2 returns contradictory PASS + findings on attempt 1 -> must fail closed!
                if role == "Intake-Rule-Verify-core-rules-p003-004" and att == 1:
                    return {
                        "verdict": "PASS",
                        "checkedPages": [3, 4],
                        "findings": [
                            {
                                "page": 4,
                                "category": "garbled_or_mistranslated",
                                "detail": "第 4 页图标符号残留乱码",
                            }
                        ],
                        "summary": "contradictory pass",
                    }
                return {
                    "verdict": "PASS",
                    "checkedPages": [1, 2],
                    "findings": [],
                    "summary": "verified cleanly",
                }

            m = re.search(r"写入 `([^`]+\.json)`", prompt)
            assert m
            target = Path(m.group(1))
            target.parent.mkdir(parents=True, exist_ok=True)
            if role.startswith("Intake-Rule-") or role.startswith("Intake-Narrative-"):
                doc_id = "story-ap" if role.startswith("Intake-Narrative-") else "core-rules"
                target.write_text(
                    json.dumps(
                        {
                            "ruleSummaries": [
                                {
                                    "sectionId": f"SEC-{role}",
                                    "titleZh": "叙事章节" if doc_id == "story-ap" else "核心章节",
                                    "summaryZh": "消耗行动点并按页图骰面图标结算。",
                                    "sourceDocId": doc_id,
                                }
                            ]
                        },
                        ensure_ascii=False,
                    ),
                    encoding="utf-8",
                )
                return {"outputPath": target.as_posix(), "itemCount": 1, "summary": "ok"}

            target.write_text(
                json.dumps(
                    {
                        "entities": [
                            {
                                "intakeAssetId": "card-only",
                                "deckId": "d1",
                                "nameEn": "Scout",
                                "nameZh": "斥候",
                                "entityType": "card",
                                "rulesTextZh": "获得 1 点行动点。",
                                "stats": {"localizationDepth": "visual-mechanics"},
                                "copyCount": 1,
                            }
                        ]
                    },
                    ensure_ascii=False,
                ),
                encoding="utf-8",
            )
            return {"outputPath": target.as_posix(), "itemCount": 1, "summary": "ent ok"}

        return _run()

    async def mock_parallel(items: list[Any], fn: Any) -> list[Any]:
        return list(await asyncio.gather(*(fn(item) for item in items)))

    wf_intake_path = WORKTREE_ROOT / "pipeline" / "antigravity" / "workflows" / "intake_localize.py"
    ns_intake = _load_workflow_module(
        wf_intake_path,
        {
            "agent": mock_agent,
            "parallel": mock_parallel,
            "phase": lambda _n: None,
            "log": lambda *_a: None,
        },
    )
    ns_intake["_run_intake_validate"] = lambda _r, _out, **_kw: (
        0,
        {"passed": True, "errors": [], "warnings": []},
    )
    monkeypatch.chdir(repo)

    # 1) Default hybrid + verify_scope="all" + include_narrative=False
    res_hybrid = asyncio.run(
        ns_intake["main"](
            {
                "output_dir": str(output_dir),
                "repo_root": str(repo),
                "platform_root": str(WORKTREE_ROOT),
                "rule_page_chunk_size": 2,
            }
        )
    )
    assert res_hybrid["renderMode"] == "hybrid"
    assert res_hybrid["includeNarrative"] is False
    assert res_hybrid["ruleShardCount"] == 2
    assert res_hybrid["narrativeShardCount"] == 0
    assert res_hybrid["verifiedRuleShards"] == 2
    assert res_hybrid["verificationFailures"] == 0
    assert res_hybrid["repairInvoked"] is False

    # Chunk 1 retried with explicit icon finding; Chunk 2 failed closed on contradictory PASS!
    c1_prompts = prompts_seen["Intake-Rule-core-rules-p001-002"]
    assert len(c1_prompts) == 2
    assert "rule-core-rules-p001-002.txt" in c1_prompts[0]
    assert "page-001.png" in c1_prompts[0] and "page-002.png" in c1_prompts[0]
    assert "独立多模态页图比对复审" in c1_prompts[1]
    assert "遗漏骰面图标说明" in c1_prompts[1]

    c2_prompts = prompts_seen["Intake-Rule-core-rules-p003-004"]
    assert len(c2_prompts) == 2
    assert "重点异常页体检告警" in c2_prompts[0]
    assert "第 3 页" in c2_prompts[0] and "第 4 页" in c2_prompts[0]
    assert "自相矛盾" in c2_prompts[1]

    v_rep = json.loads(
        (output_dir / "meta" / "localize-shards" / "verification-report.json").read_text("utf-8")
    )
    assert v_rep["verifiedShards"] == 2 and v_rep["failedShards"] == 0
    assert all(s["verdict"] == "PASS" and s["attempts"] == 2 for s in v_rep["shards"])

    cat_default = json.loads((output_dir / "localized-catalog.json").read_text("utf-8"))
    assert cat_default["narrativeSummaries"] == []
    assert any("已隔离归档" in n for n in cat_default["narrativeIndexNotes"])

    # 2) Auto mode + verify_scope="risky_only" + include_narrative=True:
    #    - Clean chunk 1 (p1-2) becomes mode="text" (skipped by risky_only verifier, NOT dropped!)
    #    - Risky chunk 2 (p3-4) stays hybrid & verified
    #    - Narrative doc runs through hybrid + independent verifier -> narrativeSummaries populated
    #    - Entity shard from run 1 is 100% REUSED!
    prompts_seen.clear()
    verify_attempts.clear()
    res_narr = asyncio.run(
        ns_intake["main"](
            {
                "output_dir": str(output_dir),
                "repo_root": str(repo),
                "platform_root": str(WORKTREE_ROOT),
                "rule_page_chunk_size": 2,
                "render_mode": "auto",
                "verify_scope": "risky_only",
                "include_narrative": True,
                "narrative_render_mode": "hybrid",
                "resume": True,
            }
        )
    )
    assert res_narr["includeNarrative"] is True
    assert res_narr["ruleShardCount"] == 2
    assert res_narr["narrativeShardCount"] == 1
    assert res_narr["reusedEntityShards"] == 1
    assert "Intake-Rule-core-rules-p001-002" in prompts_seen
    assert "Intake-Rule-Verify-core-rules-p001-002" not in verify_attempts
    assert "Intake-Rule-Verify-core-rules-p003-004" in verify_attempts
    assert "Intake-Narrative-Verify-story-ap" in verify_attempts

    cat_narr = json.loads((output_dir / "localized-catalog.json").read_text("utf-8"))
    assert len(cat_narr["ruleSummaries"]) == 2
    assert len(cat_narr["narrativeSummaries"]) == 1
    assert cat_narr["narrativeSummaries"][0]["sourceDocId"] == "story-ap"
    assert any("已按显式开关完成图文对照提取" in n for n in cat_narr["narrativeIndexNotes"])
    # Locked term 'AP' in narrative docId 'story-ap' must still be sanitized in narrativeIndexNotes!
    assert all("story-ap" not in n.lower() for n in cat_narr["narrativeIndexNotes"])


def test_phase_a_parallel_extract_injects_stage0_profile_guidance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    repo, paths = _make_repo(tmp_path)
    wf_a_path = (
        WORKTREE_ROOT / "pipeline" / "antigravity" / "workflows" / "phase_a_parallel_extract.py"
    )
    recorded_agents: list[dict[str, Any]] = []

    def mock_agent(
        prompt: str | None = None,
        schema: dict[str, Any] | str | None = None,
        role: str | None = None,
        type_name: str = "self",
        workspace: str = "inherit",
        model: str | None = None,
    ) -> Any:
        recorded_agents.append({"role": role, "model": model, "prompt": prompt or ""})

        async def _run() -> dict[str, Any]:
            if role and "Synthesis" in role:
                return {"draftPath": "draft.json", "summary": "merged"}
            return {"outputPath": "out.json", "summary": "done"}

        return _run()

    async def mock_parallel(items: list[Any], fn: Any) -> list[Any]:
        return list(await asyncio.gather(*(fn(item) for item in items)))

    ns_a = _load_workflow_module(
        wf_a_path,
        {
            "agent": mock_agent,
            "parallel": mock_parallel,
            "phase": lambda _n: None,
            "log": lambda *_a: None,
        },
    )
    manifest = {
        "gameId": paths.game_id,
        "schemaVersion": 1,
        "pagesTextPath": f"data/pipeline/{paths.game_id}/prepared/pages-text.json",
        "componentsSummaryPath": f"data/pipeline/{paths.game_id}/prepared/components-summary.json",
        "glossaryPath": "inputs/sample/glossary.json",
        "localizedCatalogPath": "inputs/sample/localized-catalog.json",
        "narrativeDocuments": [
            {
                "docId": "doc-narr-01",
                "role": "narrative_book",
                "title": "Campaign Chronicle",
                "pageCount": 64,
                "rendered": False,
            }
        ],
        "referenceImages": [],
        "models3d": [],
        "chunkPlan": [
            {"chunkIndex": 1, "startPage": 1, "endPage": 4, "pages": [1], "imagePaths": ["p1.png"]}
        ],
        "spriteSheets": [
            {
                "sourcePath": "s1.png",
                "cols": 2,
                "rows": 2,
                "nonBlankCells": 4,
                "cellAspectRatio": 0.7,
                "cellsDir": "inputs/sample/assets/cards/sliced/s1",
            }
        ],
        "totalSpriteSheetCells": 4,
    }
    chunk_pub = ns_a["_build_chunk_prompt"](
        paths.game_id, manifest["chunkPlan"][0], manifest, "c1.json", profile="public-1a"
    )
    sheet_pub = ns_a["_build_sheet_batch_prompt"](
        paths.game_id,
        {"batchIndex": 1, "sheets": manifest["spriteSheets"], "totalCells": 4},
        manifest,
        "s1.json",
        profile="public-1a",
    )
    merge_pub = ns_a["_build_merge_prompt"](
        paths.game_id, manifest, ["c1.json"], ["s1.json"], "draft.json", profile="public-1a"
    )
    for text in (chunk_pub, sheet_pub, merge_pub):
        assert "inputs/sample/glossary.json" in text
        assert "inputs/sample/localized-catalog.json" in text
        assert "deThemeMap" in text
        assert "public-1a" in text
        assert "doc-narr-01" in text
        assert "narrative_book" in text
        assert "Campaign Chronicle" in text
        assert "rendered=False" in text
        assert "不得误报" in text
    assert "严禁在公共字段中保留任何原版专有名词" in chunk_pub

    chunk_priv = ns_a["_build_chunk_prompt"](
        paths.game_id, manifest["chunkPlan"][0], manifest, "c1.json", profile="private-mod"
    )
    sheet_priv = ns_a["_build_sheet_batch_prompt"](
        paths.game_id,
        {"batchIndex": 1, "sheets": manifest["spriteSheets"], "totalCells": 4},
        manifest,
        "s1.json",
        profile="private-mod",
    )
    merge_priv = ns_a["_build_merge_prompt"](
        paths.game_id, manifest, ["c1.json"], ["s1.json"], "draft.json", profile="private-mod"
    )
    for text in (chunk_priv, sheet_priv, merge_priv):
        assert "inputs/sample/glossary.json" in text
        assert "inputs/sample/localized-catalog.json" in text
        assert "private-mod" in text
        assert "doc-narr-01" in text
        assert "rendered=False" in text
        assert "不得误报" in text
    # private-mod chunk tail MUST NOT contradict glossary reuse guidance
    assert "严禁在公共字段中保留任何原版专有名词" not in chunk_priv
    assert "允许复用锁定术语表中的正式中文译名" in chunk_priv
    assert "严禁照搬原书长句" in chunk_priv
    assert "严禁修改 `games/`" in chunk_priv

    # Narrative-only manifest (no glossaryPath / localizedCatalogPath) still surfaces guidance
    narr_only_manifest = {
        **manifest,
        "glossaryPath": None,
        "localizedCatalogPath": None,
    }
    for text in (
        ns_a["_build_chunk_prompt"](
            paths.game_id, narr_only_manifest["chunkPlan"][0], narr_only_manifest, "c1.json"
        ),
        ns_a["_build_sheet_batch_prompt"](
            paths.game_id,
            {"batchIndex": 1, "sheets": narr_only_manifest["spriteSheets"], "totalCells": 4},
            narr_only_manifest,
            "s1.json",
        ),
        ns_a["_build_merge_prompt"](
            paths.game_id, narr_only_manifest, ["c1.json"], ["s1.json"], "draft.json"
        ),
    ):
        assert "doc-narr-01" in text
        assert "narrative_book" in text
        assert "rendered=False" in text
        assert "不得误报" in text

    # End-to-end main() reads profile from games/<id>/.pipeline-state.json automatically
    prepared_dir = paths.work_dir / "prepared"
    prepared_dir.mkdir(parents=True, exist_ok=True)
    (prepared_dir / "manifest.json").write_text(json.dumps(manifest), encoding="utf-8")
    paths.game_dir.mkdir(parents=True, exist_ok=True)
    paths.state_file.write_text(
        json.dumps({"gameId": paths.game_id, "profile": "private-mod"}), encoding="utf-8"
    )
    ns_a["_run_ingest_spec"] = lambda _r, gid, _d: {
        "gameId": gid,
        "clauseCount": 4,
        "slotCount": 4,
        "openAmbiguities": 0,
    }
    monkeypatch.chdir(repo)
    asyncio.run(ns_a["main"]({"game_id": paths.game_id, "repo_root": str(repo)}))
    assert all("private-mod" in a["prompt"] for a in recorded_agents)
    assert all("inputs/sample/glossary.json" in a["prompt"] for a in recorded_agents)
