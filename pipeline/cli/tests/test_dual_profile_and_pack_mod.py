"""Tests for dual compliance profiles (public-1a / private-mod), init-private-repo, and pack-mod."""

from __future__ import annotations

import json
import stat
import subprocess
import zipfile
from pathlib import Path
from typing import Any

import pytest
from pdf_fixture import write_synthetic_pdf

from tgf_pipeline import tgm_verify
from tgf_pipeline.gates.copyright import run_copyright_check
from tgf_pipeline.gates.stage_commands import build_stage_commands
from tgf_pipeline.main import cli_main
from tgf_pipeline.pack_mod import infer_renderer_kind, pack_game_mod, verify_tgm_archive_integrity
from tgf_pipeline.paths import GamePaths, is_public_platform_repo, resolve_repo_default_profile
from tgf_pipeline.private_repo import init_private_repo
from tgf_pipeline.registry import is_uuid_game_id
from tgf_pipeline.scaffold import scaffold_game_layer
from tgf_pipeline.state import (
    GateApprovalError,
    PipelineStateError,
    approve_gate1,
    approve_gate2,
    init_state,
    inspect_status,
    load_state,
)

WORKTREE_ROOT = Path(__file__).resolve().parents[3]


def _run_json(capsys: pytest.CaptureFixture[str], argv: list[str]) -> tuple[int, dict[str, Any]]:
    rc = cli_main([*argv, "--json"])
    captured = capsys.readouterr()
    raw = captured.out.strip() or captured.err.strip()
    return rc, json.loads(raw)


def _make_platform_like_repo(tmp_path: Path) -> Path:
    repo = tmp_path / "public-platform"
    repo.mkdir(parents=True, exist_ok=True)
    (repo / "pnpm-workspace.yaml").write_text("packages:\n  - packages/*\n", encoding="utf-8")
    (repo / "AGENTS.md").write_text("# Public Platform\n", encoding="utf-8")
    (repo / ".gitignore").write_text(
        "inputs/\ndata/\n.worktrees/\n*.local.*\n*.sqlite\n.venv/\n",
        encoding="utf-8",
    )
    (repo / "packages" / "portal").mkdir(parents=True, exist_ok=True)
    (repo / "packages" / "portal" / "package.json").write_text('{"name":"@factory/portal"}\n')
    (repo / "packages" / "server").mkdir(parents=True, exist_ok=True)
    (repo / "packages" / "server" / "package.json").write_text('{"name":"@factory/server"}\n')
    return repo


def _write_min_specs(
    paths: GamePaths,
    *,
    title: str = "林地生态对决",
    card_label: str = "红狐卡牌",
    rule_text: str | None = None,
) -> None:
    paths.kb_dir.mkdir(parents=True, exist_ok=True)
    paths.assets_dir.mkdir(parents=True, exist_ok=True)
    clauses = {
        "gameId": paths.game_id,
        "schemaVersion": 1,
        "clauses": [
            {
                "clauseId": "R-CORE-01",
                "category": "turn",
                "titleTemplate": "打出{{CARD_01}}",
                "ruleTemplate": rule_text or "支付 1 点行动值打出{{CARD_01}}并获得 2 分。",
                "testable": True,
            }
        ],
    }
    ambiguities = {"gameId": paths.game_id, "schemaVersion": 1, "items": []}
    public_summary = {
        "gameId": paths.game_id,
        "schemaVersion": 1,
        "titleTemplate": "{{GAME_TITLE}}规则速览",
        "sections": [
            {
                "clauseId": "R-CORE-01",
                "headingTemplate": "核心行动",
                "summaryTemplate": "打出{{CARD_01}}得分。",
            }
        ],
    }
    slots = {
        "gameId": paths.game_id,
        "schemaVersion": 1,
        "defaultStrings": {"GAME_TITLE": title, "CARD_01": card_label},
        "slots": [
            {
                "slotId": "CARD_01",
                "assetType": "card",
                "aspectRatio": 0.714,
                "allowedRenderModes": ["artwork-only", "full-card"],
                "placeholder": {
                    "label": card_label,
                    "colorGroup": "emerald",
                    "symbol": "C01",
                },
            }
        ],
    }
    paths.clauses_file.write_text(
        json.dumps(clauses, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    paths.ambiguities_file.write_text(
        json.dumps(ambiguities, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    paths.public_summary_file.write_text(
        json.dumps(public_summary, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    paths.slots_file.write_text(
        json.dumps(slots, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )


def _write_minimal_runnable_game_layers(paths: GamePaths) -> None:
    paths.rules_src_dir.mkdir(parents=True, exist_ok=True)
    (paths.rules_src_dir / "index.ts").write_text(
        """import { createPrng } from '@factory/core';

export const gameDefinition = {
  id: """
        + json.dumps(paths.game_id)
        + """,
  minPlayers: 2,
  maxPlayers: 4,
  createInitialState(config: { playerIds: string[] }, seed: string) {
    const rng = createPrng(seed);
    return {
      turn: 0,
      activePlayerId: config.playerIds[0] ?? 'p1',
      playerIds: [...config.playerIds],
      roll: rng.nextInt(1, 6),
      ended: false,
    };
  },
  getActivePlayerId(state: { activePlayerId: string }) {
    return state.activePlayerId;
  },
  validateAction(state: { ended: boolean; activePlayerId: string }, actorId: string) {
    if (state.ended) return { ok: false, reason: 'ended' };
    if (actorId !== state.activePlayerId) return { ok: false, reason: 'not active' };
    return { ok: true };
  },
  getLegalActions(state: { ended: boolean; activePlayerId: string }, actorId: string) {
    if (state.ended || actorId !== state.activePlayerId) return [];
    return [{ type: 'PASS' }];
  },
  applyAction(state: { turn: number; activePlayerId: string; playerIds: string[]; roll: number }) {
    return { ...state, turn: state.turn + 1, ended: true };
  },
  projectPlayerView(state: Record<string, unknown>) {
    return { ...state };
  },
  getOutcome(state: { ended: boolean; playerIds: string[] }) {
    return state.ended ? { winnerIds: [state.playerIds[0] ?? 'p1'], reason: 'done' } : null;
  },
  checkInvariant() {
    return { ok: true };
  },
};
""",
        encoding="utf-8",
    )

    (paths.assets_dir / "src").mkdir(parents=True, exist_ok=True)
    (paths.assets_dir / "src" / "index.ts").write_text(
        """export function mountMiniSlotPreview(container: HTMLElement) {
  container.textContent = 'preview';
  return { update() {}, unmount() { container.textContent = ''; } };
}
""",
        encoding="utf-8",
    )

    paths.prototype_src_dir.mkdir(parents=True, exist_ok=True)
    (paths.prototype_src_dir / "index.ts").write_text(
        f"""import {{ gameDefinition }} from '@game/{paths.game_id}-rules';
export function mountMiniPrototype(container: HTMLElement) {{
  container.textContent = gameDefinition.id;
  return {{ update() {{}}, unmount() {{ container.textContent = ''; }} }};
}}
""",
        encoding="utf-8",
    )

    paths.app_src_dir.mkdir(parents=True, exist_ok=True)
    (paths.app_src_dir / "index.ts").write_text(
        f"""import {{ gameDefinition }} from '@game/{paths.game_id}-rules';
export function mountMiniApp(container: HTMLElement) {{
  container.textContent = gameDefinition.id + ':app';
  return {{ update() {{}}, unmount() {{ container.textContent = ''; }} }};
}}
""",
        encoding="utf-8",
    )


def test_public_platform_repo_blocks_private_mod_and_downgrade(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo = _make_platform_like_repo(tmp_path)
    assert is_public_platform_repo(repo) is True
    assert resolve_repo_default_profile(repo) == "public-1a"

    # Even if someone drops .tgf-repo.json in a public platform repo, it stays public-1a
    (repo / ".tgf-repo.json").write_text(
        '{"schemaVersion": 1, "defaultProfile": "private-mod"}\n', encoding="utf-8"
    )
    assert resolve_repo_default_profile(repo) == "public-1a"

    # init --profile private-mod inside public platform repo MUST fail
    rc, err = _run_json(
        capsys, ["--repo-root", str(repo), "init", "--profile", "private-mod", "--game", "my-game"]
    )
    assert rc == 1
    assert "private-mod" in err["error"]

    # public-1a with --input-dir and non-UUID explicit --game MUST fail
    priv_in = repo / "inputs" / "box-a"
    priv_in.mkdir(parents=True)
    rc, err_uuid = _run_json(
        capsys,
        ["--repo-root", str(repo), "init", "--game", "box-a", "--input-dir", "inputs/box-a"],
    )
    assert rc == 1
    assert "UUID v4" in err_uuid["error"]

    # Omitting --game auto-generates UUID v4 with profile=public-1a
    rc, ok_init = _run_json(
        capsys, ["--repo-root", str(repo), "init", "--input-dir", "inputs/box-a"]
    )
    assert rc == 0
    gid = ok_init["gameId"]
    assert is_uuid_game_id(gid)
    assert ok_init["profile"] == "public-1a"

    # check-copyright --profile private-mod inside public platform repo MUST fail
    rc, err_cp = _run_json(
        capsys,
        ["--repo-root", str(repo), "check-copyright", "--game", gid, "--profile", "private-mod"],
    )
    assert rc == 1
    assert "private-mod" in err_cp["error"]

    # Tampering .pipeline-state.json to private-mod inside public repo is flagged as profile-policy
    state_file = repo / "games" / gid / ".pipeline-state.json"
    tampered = json.loads(state_file.read_text(encoding="utf-8"))
    tampered["profile"] = "private-mod"
    state_file.write_text(json.dumps(tampered, indent=2) + "\n", encoding="utf-8")
    report = run_copyright_check(repo, game_id=gid)
    assert report.passed is False
    assert any(f.check == "profile-policy" and f.severity == "error" for f in report.findings)


def test_private_mod_compliance_relaxes_text_while_hard_blocking_binaries_and_isolation(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    priv_repo = tmp_path / "my-private-games"
    init_res = init_private_repo(priv_repo, platform_root=WORKTREE_ROOT)
    assert init_res["ok"] is True
    assert resolve_repo_default_profile(priv_repo) == "private-mod"

    in_dir = priv_repo / "inputs" / "woodland-ecology"
    cjk_sentence = "每回合开始时玩家可以选择抽取两张牌或打出一张树冠物种卡到个人林地。"
    write_synthetic_pdf(in_dir / "rulebook.pdf", [cjk_sentence])

    # Auto-detects private-mod from .tgf-repo.json and accepts semantic kebab-case gameId
    rc, init_out = _run_json(
        capsys,
        [
            "--repo-root",
            str(priv_repo),
            "init",
            "--game",
            "woodland-ecology",
            "--input-dir",
            "inputs/woodland-ecology",
        ],
    )
    assert rc == 0
    assert init_out["gameId"] == "woodland-ecology"
    assert init_out["profile"] == "private-mod"

    paths = GamePaths(priv_repo, "woodland-ecology")
    assert inspect_status(paths).profile == "private-mod"

    _write_min_specs(
        paths,
        title="林地生态",
        card_label="赤狐",
        rule_text=cjk_sentence,
    )
    paths.de_theme_map_file.write_text(
        json.dumps(
            {
                "gameId": "woodland-ecology",
                "schemaVersion": 1,
                "forbiddenTerms": ["林地生态"],
                "mappings": [
                    {
                        "key": "CARD_01",
                        "neutralLabel": "生物卡",
                        "originalTerms": ["赤狐"],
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

    # In private-mod: official Chinese names allowed, n-gram overlap downgraded to warning -> PASS
    priv_report = run_copyright_check(priv_repo, game_id="woodland-ecology")
    assert priv_report.passed is True
    assert priv_report.profilesByGame == {"woodland-ecology": "private-mod"}
    assert not any(f.check == "de-theme-leak" for f in priv_report.findings)
    ngram_findings = [f for f in priv_report.findings if f.check == "ngram-similarity"]
    assert ngram_findings and all(f.severity == "warning" for f in ngram_findings)

    # Stricter --profile public-1a override STILL catches both term leaks and n-gram errors
    strict_report = run_copyright_check(
        priv_repo, game_id="woodland-ecology", profile_override="public-1a"
    )
    assert strict_report.passed is False
    assert any(f.check == "de-theme-leak" and f.severity == "error" for f in strict_report.findings)
    assert any(
        f.check == "ngram-similarity" and f.severity == "error" for f in strict_report.findings
    )

    # Persisted public-1a game in same non-platform repo CANNOT be downgraded to private-mod
    pub_paths = GamePaths(priv_repo, "strict-1a-game")
    init_state(pub_paths, profile="public-1a")
    with pytest.raises(ValueError, match="Cannot downgrade"):
        run_copyright_check(priv_repo, game_id="strict-1a-game", profile_override="private-mod")

    # Binary assets (.png, .tgp, .tgm, .tiff) STILL HARD BLOCK in private-mod!
    for bad_name in ("official-card.png", "leaked.tgp", "leaked.tgm", "scan.tiff"):
        bad_file = paths.assets_dir / bad_name
        bad_file.write_bytes(b"binary-data")
        bin_report = run_copyright_check(priv_repo, game_id="woodland-ecology")
        assert bin_report.passed is False, f"Expected hard block for {bad_name}"
        assert any(f.check == "binary-asset" and f.severity == "error" for f in bin_report.findings)
        bad_file.unlink()

    # Private source reference STILL HARD BLOCKS in private-mod!
    paths.rules_src_dir.mkdir(parents=True, exist_ok=True)
    ref_file = paths.rules_src_dir / "leak.ts"
    ref_file.write_text("export const x = 'inputs/woodland-ecology/rulebook.pdf';\n")
    ref_report = run_copyright_check(priv_repo, game_id="woodland-ecology")
    assert ref_report.passed is False
    assert any(
        f.check == "private-isolation" and f.severity == "error" for f in ref_report.findings
    )
    ref_file.unlink()

    # Tracked *.tgp / *.tgm in git index STILL HARD BLOCKS in private-mod!
    subprocess.run(["git", "init", "-q"], cwd=priv_repo, check=True)
    tracked_tgm = priv_repo / "out.tgm"
    tracked_tgm.write_bytes(b"PK\x03\x04fake")
    subprocess.run(["git", "add", "-f", "out.tgm"], cwd=priv_repo, check=True)
    git_report = run_copyright_check(priv_repo, game_id="woodland-ecology")
    assert git_report.passed is False
    assert any(
        f.check == "private-isolation" and f.path == "out.tgm" for f in git_report.findings
    )

    # stage_commands omits server-build/portal-build in private repo lacking packages/server|portal
    e2e_spec = priv_repo / "tests" / "e2e" / "woodland-ecology-smoke.spec.ts"
    e2e_spec.parent.mkdir(parents=True, exist_ok=True)
    e2e_spec.write_text("// private game e2e\n", encoding="utf-8")
    c2_specs = build_stage_commands(paths, "C2")
    c2_names = [s.name for s in c2_specs]
    assert "c2-playwright" in c2_names
    assert "server-build" not in c2_names
    assert "portal-build" not in c2_names


def test_init_private_repo_scaffold_and_end_to_end_pack_mod_c1_and_c2(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    # Refuses to scaffold inside public platform repo
    with pytest.raises(ValueError, match="public platform repo"):
        init_private_repo(WORKTREE_ROOT)

    priv_repo = tmp_path / "tabletop-games-private"
    rc, res = _run_json(
        capsys,
        [
            "init-private-repo",
            "--target",
            str(priv_repo),
            "--platform-root",
            str(WORKTREE_ROOT),
        ],
    )
    assert rc == 0
    assert res["defaultProfile"] == "private-mod"
    assert (priv_repo / ".tgf-repo.json").is_file()
    assert (priv_repo / "scripts" / "check-clause-coverage.mjs").is_file()
    assert (priv_repo / "AGENTS.md").is_file()

    # Idempotent without --force
    res2 = init_private_repo(priv_repo, platform_root=WORKTREE_ROOT, force=False)
    assert res2["createdFiles"] == []
    assert len(res2["skippedFiles"]) >= 8

    # Initialize private-mod game and lock Gate #1
    paths = GamePaths(priv_repo, "canopy-clash")
    init_state(paths, profile="private-mod")
    _write_min_specs(paths, title="林冠争锋", card_label="苍鹰")
    _write_minimal_runnable_game_layers(paths)

    # pack-mod blocked before Gate #1
    with pytest.raises(GateApprovalError, match="Gate #1"):
        pack_game_mod(paths, platform_root=WORKTREE_ROOT)

    approve_gate1(paths, rendering_stack="pixijs-webgl-2d")
    assert infer_renderer_kind("pixijs-webgl-2d") == "webgl-2d"
    assert infer_renderer_kind("threejs-3d") == "webgl-3d"
    assert infer_renderer_kind("html-spatial-dom") == "spatial-dom"
    assert infer_renderer_kind("html5-canvas-2d") == "canvas-2d"

    # Option C: scaffold-game writes clean SemVer (no ../tabletop-game-factory relative paths),
    # while pnpm-workspace.yaml overrides + gitignored .tgf-sdk/ bind the local platform checkout!
    scaf_rules = scaffold_game_layer(paths, "rules")
    rules_pkg = json.loads((paths.rules_dir / "package.json").read_text(encoding="utf-8"))
    core_spec = rules_pkg["dependencies"]["@factory/core"]
    assert core_spec == "^0.1.0"
    assert "file:" not in core_spec
    expected_core = (WORKTREE_ROOT / "packages" / "core").resolve()
    assert (priv_repo / ".tgf-sdk" / "core").resolve() == expected_core
    assert "link:.tgf-sdk/core" in (priv_repo / "pnpm-workspace.yaml").read_text(encoding="utf-8")
    assert (priv_repo / ".tgf-repo.local.json").is_file()
    tracked_cfg = (priv_repo / ".tgf-repo.json").read_text(encoding="utf-8")
    assert "file:" not in tracked_cfg and "platformRoot" not in tracked_cfg
    assert scaf_rules["packageName"] == "@game/canopy-clash-rules"

    # Ensure platform @factory/core & @factory/asset-kit dist exist before real bundling
    asset_kit_dist = WORKTREE_ROOT / "packages" / "asset-kit" / "dist" / "index.js"
    core_dist = WORKTREE_ROOT / "packages" / "core" / "dist" / "index.js"
    if not asset_kit_dist.is_file() or not core_dist.is_file():
        subprocess.run(
            [
                "pnpm",
                "--config.verify-deps-before-run=false",
                "--filter",
                "@factory/core",
                "--filter",
                "@factory/asset-kit",
                "build",
            ],
            cwd=WORKTREE_ROOT,
            check=True,
        )

    # Before Gate #2: full pack-mod refused when app/src exists, --prototype-only SUCCEEDS
    with pytest.raises(GateApprovalError, match="Gate #2"):
        pack_game_mod(paths, platform_root=WORKTREE_ROOT)

    rc, c1_pack = _run_json(
        capsys,
        [
            "--repo-root",
            str(priv_repo),
            "pack-mod",
            "--game",
            "canopy-clash",
            "--prototype-only",
            "--platform-root",
            str(WORKTREE_ROOT),
        ],
    )
    assert rc == 0
    assert c1_pack["ok"] is True
    assert c1_pack["profile"] == "private-mod"
    assert c1_pack["rendererKind"] == "webgl-2d"
    assert c1_pack["title"] == "林冠争锋"
    assert c1_pack["entries"]["prototype"] == "client/prototype.mjs"
    assert "app" not in c1_pack["entries"]
    assert Path(c1_pack["outPath"]).is_file()

    # Approve Gate #2 -> full C2 pack-mod succeeds with app + preview + prototype + rules
    approve_gate2(paths)
    rc, c2_pack = _run_json(
        capsys,
        [
            "--repo-root",
            str(priv_repo),
            "pack-mod",
            "--game",
            "canopy-clash",
            "--version",
            "0.2.0",
            "--platform-root",
            str(WORKTREE_ROOT),
        ],
    )
    assert rc == 0
    assert c2_pack["version"] == "0.2.0"
    assert c2_pack["entries"]["app"] == "client/app.mjs"
    assert c2_pack["entries"]["preview"] == "client/preview.mjs"
    assert c2_pack["entries"]["rules"] == "server/rules.mjs"
    assert c2_pack["verifiedFilesCount"] >= 5

    # Injecting a forbidden binary image blocks pack-mod before bundling
    bad_img = paths.app_dir / "leak.png"
    bad_img.write_bytes(b"\x89PNG\r\n\x1a\n")
    with pytest.raises(PipelineStateError, match="Compliance check failed"):
        pack_game_mod(paths, platform_root=WORKTREE_ROOT)
    bad_img.unlink()

    # Tampered .tgm archive is rejected by independent Python verifier
    tampered_zip = tmp_path / "tampered.tgm"
    with zipfile.ZipFile(c2_pack["outPath"], "r") as src, zipfile.ZipFile(
        tampered_zip, "w", compression=zipfile.ZIP_DEFLATED
    ) as dst:
        for item in src.infolist():
            dst.writestr(item, src.read(item.filename))
        dst.writestr("client/evil.png", b"\x89PNG\r\n\x1a\n")
    with pytest.raises(ValueError, match="Forbidden binary asset"):
        verify_tgm_archive_integrity(
            tampered_zip,
            expected_game_id="canopy-clash",
            expected_profile="private-mod",
            prototype_only=False,
        )

    # Corrupting a file inside the archive fails SHA-256 check
    bad_hash_zip = tmp_path / "bad-hash.tgm"
    with zipfile.ZipFile(c2_pack["outPath"], "r") as src, zipfile.ZipFile(
        bad_hash_zip, "w", compression=zipfile.ZIP_DEFLATED
    ) as dst:
        for item in src.infolist():
            data = src.read(item.filename)
            if item.filename == "server/rules.mjs":
                data = data + b"\n// tampered\n"
            dst.writestr(item, data)
    with pytest.raises(ValueError, match="Checksum/size mismatch"):
        verify_tgm_archive_integrity(
            bad_hash_zip,
            expected_game_id="canopy-clash",
            expected_profile="private-mod",
            prototype_only=False,
        )

    # Real public-1a games/reference-duel packs cleanly via CLI into tmp_path
    ref_out = tmp_path / "reference-duel-v0.1.0.tgm"
    rc, ref_pack = _run_json(
        capsys,
        [
            "--repo-root",
            str(WORKTREE_ROOT),
            "pack-mod",
            "--game",
            "reference-duel",
            "--out",
            str(ref_out),
        ],
    )
    assert rc == 0
    assert ref_pack["ok"] is True
    assert ref_pack["profile"] == "public-1a"
    assert ref_pack["entries"]["app"] == "client/app.mjs"
    assert ref_pack["entries"]["rules"] == "server/rules.mjs"
    assert ref_out.is_file()


def test_private_mod_ingest_spec_renders_private_profile_review(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    priv_repo = tmp_path / "priv-ingest"
    init_private_repo(priv_repo)
    rc, _ = _run_json(
        capsys, ["--repo-root", str(priv_repo), "init", "--game", "alpine-flora"]
    )
    assert rc == 0

    draft = {
        "schemaVersion": 1,
        "gameId": "alpine-flora",
        "clauses": {
            "gameId": "alpine-flora",
            "schemaVersion": 1,
            "clauses": [
                {
                    "clauseId": "R-01",
                    "category": "turn",
                    "titleTemplate": "打出{{CARD_01}}",
                    "ruleTemplate": "打出{{CARD_01}}（高山雪莲）并得分。",
                    "testable": True,
                }
            ],
        },
        "ambiguities": {"gameId": "alpine-flora", "schemaVersion": 1, "items": []},
        "publicSummary": {
            "gameId": "alpine-flora",
            "schemaVersion": 1,
            "titleTemplate": "{{GAME_TITLE}}",
            "sections": [
                {
                    "clauseId": "R-01",
                    "headingTemplate": "基础行动",
                    "summaryTemplate": "打出高山雪莲得分。",
                }
            ],
        },
        "slots": {
            "gameId": "alpine-flora",
            "schemaVersion": 1,
            "defaultStrings": {"GAME_TITLE": "高山花境", "CARD_01": "高山雪莲"},
            "slots": [
                {
                    "slotId": "CARD_01",
                    "assetType": "card",
                    "aspectRatio": 0.714,
                    "allowedRenderModes": ["artwork-only"],
                    "placeholder": {"label": "高山雪莲", "colorGroup": "sky", "symbol": "AF"},
                }
            ],
        },
        "deThemeMap": {
            "schemaVersion": 1,
            "gameId": "alpine-flora",
            "forbiddenTerms": ["高山花境"],
            "mappings": [
                {
                    "key": "CARD_01",
                    "neutralLabel": "植物卡",
                    "originalTerms": ["高山雪莲"],
                    "category": "card",
                }
            ],
        },
        "stateMachineMermaid": "stateDiagram-v2\n  [*] --> PLAY\n  PLAY --> [*]",
        "missingComponents": [],
        "renderingRecommendation": {
            "category": "卡牌构筑类",
            "recommendedStack": "html5-canvas-2d",
            "rationale": "全视口 2D 舞台。",
            "alternatives": [],
        },
    }
    draft_path = priv_repo / "data" / "pipeline" / "alpine-flora" / "draft.json"
    draft_path.parent.mkdir(parents=True, exist_ok=True)
    draft_path.write_text(json.dumps(draft, ensure_ascii=False), encoding="utf-8")

    rc, ingest_out = _run_json(
        capsys,
        [
            "--repo-root",
            str(priv_repo),
            "ingest-spec",
            "--game",
            "alpine-flora",
            "--draft",
            str(draft_path),
        ],
    )
    assert rc == 0
    assert ingest_out["clauseCount"] == 1
    review_md = Path(ingest_out["reviewPath"]).read_text(encoding="utf-8")
    assert "private-mod" in review_md
    assert "高山花境" in review_md


def test_adversarial_security_bypasses_symlinks_nested_repo_out_guard_and_zip_verify(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    # P1-1: Subdirectories and symlinks inside public platform repo MUST be blocked
    platform_repo = _make_platform_like_repo(tmp_path)
    nested_dir = platform_repo / "games" / "nested-mod"
    sandbox_dir = platform_repo / "sandbox-mod"
    assert is_public_platform_repo(nested_dir) is True
    assert is_public_platform_repo(sandbox_dir) is True
    with pytest.raises(ValueError, match="public platform repo"):
        init_private_repo(nested_dir)
    with pytest.raises(ValueError, match="public platform repo"):
        init_private_repo(sandbox_dir)
    sandbox_dir.mkdir(parents=True)
    symlink_target = tmp_path / "link-into-platform"
    symlink_target.symlink_to(sandbox_dir)
    with pytest.raises(ValueError, match="public platform repo"):
        init_private_repo(symlink_target)

    # P1-2: Symlinked .pipeline-state.json MUST fail closed in load_state, init_state & copyright
    external_state = tmp_path / "external-private-state.json"
    external_state.write_text(
        json.dumps({"schemaVersion": 1, "gameId": "sym-game", "profile": "private-mod"}) + "\n",
        encoding="utf-8",
    )
    sym_paths = GamePaths(platform_repo, "sym-game")
    sym_paths.game_dir.mkdir(parents=True, exist_ok=True)
    sym_paths.state_file.symlink_to(external_state)
    with pytest.raises(PipelineStateError, match="Symlinked"):
        load_state(sym_paths)
    with pytest.raises(PipelineStateError, match="Symlinked"):
        init_state(sym_paths, force=True, profile="public-1a")
    sym_report = run_copyright_check(platform_repo, game_id="sym-game")
    assert sym_report.passed is False
    assert any(
        f.check == "profile-policy" and "Symlinked" in f.message for f in sym_report.findings
    )
    sym_paths.state_file.unlink()

    # P1-2b: init_state(..., force=True) MUST NOT downgrade persisted public-1a to private-mod
    priv_repo = tmp_path / "priv-security"
    init_private_repo(priv_repo, platform_root=WORKTREE_ROOT)
    pub_paths = GamePaths(priv_repo, "locked-1a")
    init_state(pub_paths, profile="public-1a")
    with pytest.raises(PipelineStateError, match="Cannot downgrade"):
        init_state(pub_paths, force=True, profile="private-mod")

    # P1-3 & P2-3: Private repo scaffold has eslint.config.mjs, typescript-eslint & real SDK ver
    assert (priv_repo / "eslint.config.mjs").is_file()
    eslint_txt = (priv_repo / "eslint.config.mjs").read_text(encoding="utf-8")
    assert ".agents/skills/**" in eslint_txt
    assert ".agents/rules/**" in eslint_txt
    gitignore_lines = (priv_repo / ".gitignore").read_text(encoding="utf-8").splitlines()
    assert ".agents/skills" in gitignore_lines
    assert ".agents/rules" in gitignore_lines
    assert ".agents/skills/" not in gitignore_lines
    assert ".agents/rules/" not in gitignore_lines
    agents_txt = (priv_repo / "AGENTS.md").read_text(encoding="utf-8")
    assert "tabletop-game-orchestrator" in agents_txt
    assert len(agents_txt.strip().splitlines()) <= 80
    readme_txt = (priv_repo / "README.md").read_text(encoding="utf-8")
    assert "--platform-root" in readme_txt
    assert "30 秒通过对话开发私有桌游" in readme_txt
    pkg_json = json.loads((priv_repo / "package.json").read_text(encoding="utf-8"))
    assert "typescript-eslint" in pkg_json["devDependencies"]
    assert "--if-present" in pkg_json["scripts"]["build"]

    standalone_priv = tmp_path / "priv-no-platform"
    init_private_repo(standalone_priv)
    standalone_pkg = json.loads((standalone_priv / "package.json").read_text(encoding="utf-8"))
    assert standalone_pkg["dependencies"]["@factory/core"] == "^0.1.0"
    # Missing sdkSpecifiers in .tgf-repo.json falls back to ^0.1.0, never workspace:*
    (standalone_priv / ".tgf-repo.json").write_text(
        '{"schemaVersion": 1, "defaultProfile": "private-mod"}\n', encoding="utf-8"
    )
    sp = GamePaths(standalone_priv, "fallback-game")
    init_state(sp, profile="private-mod")
    _write_min_specs(sp)
    approve_gate1(sp, rendering_stack="canvas-2d")
    scaffold_game_layer(sp, "rules")
    sp_rules_pkg = json.loads((sp.rules_dir / "package.json").read_text(encoding="utf-8"))
    assert sp_rules_pkg["dependencies"]["@factory/core"] == "^0.1.0"

    # P1-4, P1-6, P2-1, P2-2: Build a private game with stale dist, barrel re-export, default export
    g_paths = GamePaths(priv_repo, "hardened-mod")
    init_state(g_paths, profile="private-mod")
    _write_min_specs(g_paths, title="林地校验", card_label="苔藓")
    _write_minimal_runnable_game_layers(g_paths)
    # Add playtestScenarios to rules/src/index.ts AND write a STALE rules/dist/index.js (99 players)
    rules_src = (g_paths.rules_src_dir / "index.ts").read_text(encoding="utf-8")
    (g_paths.rules_src_dir / "index.ts").write_text(
        rules_src
        + "\nexport const PLAYTEST_SCENARIOS = [\n"
        + "  { scenarioId: 's-open', family: 'full-playthrough', "
        + "title: '开局', description: 'ok' },\n"
        + "];\n",
        encoding="utf-8",
    )
    stale_dist = g_paths.rules_dir / "dist" / "index.js"
    stale_dist.parent.mkdir(parents=True, exist_ok=True)
    stale_dist.write_text(
        "export const gameDefinition = { id: 'hardened-mod', minPlayers: 99, maxPlayers: 99, "
        "createInitialState() {}, applyAction() {} };\n",
        encoding="utf-8",
    )
    # Barrel re-export for preview in assets/src/index.ts (P2-1)
    (g_paths.assets_dir / "src" / "preview-impl.ts").write_text(
        "export function mountHardenedSlotPreview(c: HTMLElement) { "
        "return { update() {}, unmount() { c.textContent = ''; } }; }\n",
        encoding="utf-8",
    )
    (g_paths.assets_dir / "src" / "index.ts").write_text(
        "export * from './preview-impl.js';\n", encoding="utf-8"
    )
    # App module with default component export AND named mountHardenedApp (P2-2)
    (g_paths.app_src_dir / "index.ts").write_text(
        "export default function DummyComponent() { return null; }\n"
        "export function mountHardenedApp(c: HTMLElement) { "
        "c.textContent = 'mounted'; return { update() {}, unmount() {} }; }\n",
        encoding="utf-8",
    )
    approve_gate1(g_paths, rendering_stack="canvas-2d")
    approve_gate2(g_paths)

    # P1-4: Refuses writing .tgm inside games/ or repo root outside data/
    bad_out_games = g_paths.assets_dir / "leaked.tgm"
    with pytest.raises(ValueError, match="data/"):
        pack_game_mod(g_paths, out_path=bad_out_games, platform_root=WORKTREE_ROOT)
    assert not bad_out_games.exists()

    bad_out_root = priv_repo / "root-leak.tgm"
    with pytest.raises(ValueError, match="data/"):
        pack_game_mod(g_paths, out_path=bad_out_root, platform_root=WORKTREE_ROOT)
    assert not bad_out_root.exists()

    # Valid pack reads fresh minPlayers=2/maxPlayers=4 (ignoring stale dist=99), captures scenarios,
    # and detects barrel re-exported preview.mjs
    packed = pack_game_mod(g_paths, version="0.3.0", platform_root=WORKTREE_ROOT)
    assert packed["ok"] is True
    assert packed["entries"]["preview"] == "client/preview.mjs"
    with zipfile.ZipFile(packed["outPath"], "r") as zf:
        manifest = json.loads(zf.read("mod-manifest.json").decode("utf-8"))
    assert manifest["minPlayers"] == 2
    assert manifest["maxPlayers"] == 4
    assert len(manifest["playtestScenarios"]) == 1
    assert manifest["playtestScenarios"][0]["scenarioId"] == "s-open"

    # P1-4b: Unsafe rules.mjs fails scanRulesModuleSafety and leaves ZERO temp/output files
    unsafe_out = tmp_path / "should-not-exist.tgm"
    orig_rules = (g_paths.rules_src_dir / "index.ts").read_text(encoding="utf-8")
    (g_paths.rules_src_dir / "index.ts").write_text(
        orig_rules + "\nexport const bad = eval('1');\n", encoding="utf-8"
    )
    with pytest.raises(RuntimeError, match="Unsafe rules.mjs"):
        pack_game_mod(g_paths, out_path=unsafe_out, platform_root=WORKTREE_ROOT)
    assert not unsafe_out.exists()
    assert not list(tmp_path.glob("*.tmp.tgm"))
    (g_paths.rules_src_dir / "index.ts").write_text(orig_rules, encoding="utf-8")

    # P1-5: Independent Python archive verifier checks symlink, whitelist, server/, bomb, JSON types
    sym_tgm = tmp_path / "link.tgm"
    sym_tgm.symlink_to(packed["outPath"])
    with pytest.raises(ValueError, match="Symlinked"):
        verify_tgm_archive_integrity(
            sym_tgm, expected_game_id="hardened-mod", expected_profile="private-mod",
            prototype_only=False,
        )

    # POSIX symlink inside ZIP
    zip_sym = tmp_path / "zip-symlink.tgm"
    with zipfile.ZipFile(zip_sym, "w") as zf:
        info = zipfile.ZipInfo("client/link.mjs")
        info.external_attr = (stat.S_IFLNK | 0o777) << 16
        zf.writestr(info, "/etc/passwd")
    with pytest.raises(ValueError, match="Symlink entry"):
        verify_tgm_archive_integrity(
            zip_sym, expected_game_id="hardened-mod", expected_profile="private-mod",
            prototype_only=False,
        )

    # Disallowed non-whitelisted extension (.html) & forbidden media (.svg) & unsafe ':' path
    for bad_entry, err_pat in (
        ("client/page.html", "Disallowed file extension"),
        ("client/icon.svg", "Forbidden binary asset"),
        ("C:evil.mjs", "Unsafe archive entry"),
    ):
        zpath = tmp_path / f"bad-{bad_entry.replace('/', '_').replace(':', '_')}.tgm"
        with zipfile.ZipFile(zpath, "w") as zf:
            zf.writestr(bad_entry, b"x")
        with pytest.raises(ValueError, match=err_pat):
            verify_tgm_archive_integrity(
                zpath, expected_game_id="hardened-mod", expected_profile="private-mod",
                prototype_only=False,
            )

    # Malformed mod-manifest.json types raise ValueError cleanly (never AttributeError)
    bad_manifest_zip = tmp_path / "bad-manifest.tgm"
    with zipfile.ZipFile(bad_manifest_zip, "w") as zf:
        zf.writestr("mod-manifest.json", json.dumps(["not-a-dict"]))
    with pytest.raises(ValueError, match="JSON object"):
        verify_tgm_archive_integrity(
            bad_manifest_zip, expected_game_id="hardened-mod", expected_profile="private-mod",
            prototype_only=False,
        )

    # Secondary file under server/ rejected
    two_server_zip = tmp_path / "two-server.tgm"
    with zipfile.ZipFile(packed["outPath"], "r") as src, zipfile.ZipFile(
        two_server_zip, "w", compression=zipfile.ZIP_DEFLATED
    ) as dst:
        man = json.loads(src.read("mod-manifest.json").decode("utf-8"))
        extra_bytes = b"export const x = 1;\n"
        import hashlib as _hl

        man["files"]["server/extra.mjs"] = {
            "size": len(extra_bytes),
            "sha256": _hl.sha256(extra_bytes).hexdigest(),
        }
        for item in src.infolist():
            if item.filename == "mod-manifest.json":
                dst.writestr(item, json.dumps(man))
            else:
                dst.writestr(item, src.read(item.filename))
        dst.writestr("server/extra.mjs", extra_bytes)
    with pytest.raises(ValueError, match="single bundle"):
        verify_tgm_archive_integrity(
            two_server_zip, expected_game_id="hardened-mod", expected_profile="private-mod",
            prototype_only=False,
        )

    # Bounded decompression catches ZIP bomb even with small archive size
    monkeypatch.setattr(tgm_verify, "MAX_TGM_UNCOMPRESSED_BYTES", 512)
    with pytest.raises(ValueError, match="uncompressed content exceeds"):
        verify_tgm_archive_integrity(
            Path(packed["outPath"]),
            expected_game_id="hardened-mod",
            expected_profile="private-mod",
            prototype_only=False,
        )


