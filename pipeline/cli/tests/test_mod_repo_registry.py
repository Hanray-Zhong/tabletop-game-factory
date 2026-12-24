"""Cold-start E2E and security tests for user-level `modRepos` registry (`factory -> module`)."""

from __future__ import annotations

import ast
import asyncio
import importlib.util
import json
import os
import subprocess
import sys
from pathlib import Path
from typing import Any

import pytest

from tgf_pipeline.main import cli_main
from tgf_pipeline.mod_repo_registry import (
    list_registered_mod_repos,
    register_mod_repo_in_user_config,
    resolve_mod_repo_path,
)
from tgf_pipeline.paths import (
    LOCAL_REPO_CONFIG_FILE,
    PLATFORM_ROOT_ENV_VAR,
    USER_CONFIG_ENV_VAR,
    GamePaths,
)
from tgf_pipeline.platform_link import link_platform
from tgf_pipeline.private_repo import init_private_repo
from tgf_pipeline.state import approve_gate1, init_state

WORKTREE_ROOT = Path(__file__).resolve().parents[3]


def _run_json(capsys: pytest.CaptureFixture[str], argv: list[str]) -> tuple[int, dict[str, Any]]:
    rc = cli_main([*argv, "--json"])
    captured = capsys.readouterr()
    raw = captured.out.strip() or captured.err.strip()
    return rc, json.loads(raw)


def _load_workflow_ns(
    rel_script: str, runtime_extras: dict[str, Any] | None = None
) -> dict[str, Any]:
    script_path = WORKTREE_ROOT / rel_script
    src = script_path.read_text(encoding="utf-8")
    compile(src, rel_script, "exec", flags=ast.PyCF_ONLY_AST | ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
    body = src.split('if "args" in _RUNTIME:', 1)[0]
    spec = importlib.util.spec_from_loader(script_path.stem, loader=None)
    assert spec is not None
    ns: dict[str, Any] = {
        "__name__": script_path.stem,
        "__file__": str(script_path),
        **(runtime_extras or {}),
    }
    exec(compile(body, rel_script, "exec"), ns)
    return ns


def _write_min_phase_a_specs(paths: GamePaths) -> None:
    paths.kb_dir.mkdir(parents=True, exist_ok=True)
    paths.assets_dir.mkdir(parents=True, exist_ok=True)
    paths.clauses_file.write_text(
        json.dumps(
            {
                "gameId": paths.game_id,
                "schemaVersion": 1,
                "clauses": [
                    {
                        "clauseId": "R-01",
                        "category": "turn",
                        "titleTemplate": "抽牌",
                        "ruleTemplate": "行动方抽 1 张{{CARD_01}}。",
                        "testable": True,
                    }
                ],
            },
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )
    paths.ambiguities_file.write_text(
        json.dumps({"gameId": paths.game_id, "schemaVersion": 1, "items": []}) + "\n",
        encoding="utf-8",
    )
    paths.public_summary_file.write_text(
        json.dumps(
            {
                "gameId": paths.game_id,
                "schemaVersion": 1,
                "titleTemplate": "{{GAME_TITLE}}",
                "sections": [
                    {"clauseId": "R-01", "headingTemplate": "回合", "summaryTemplate": "抽牌。"}
                ],
            },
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
                "defaultStrings": {"GAME_TITLE": "测试桌游", "CARD_01": "探索卡"},
                "slots": [
                    {
                        "slotId": "CARD_01",
                        "assetType": "card",
                        "aspectRatio": 0.7,
                        "allowedRenderModes": ["artwork-only"],
                        "placeholder": {"label": "探索卡", "colorGroup": "emerald", "symbol": "C1"},
                    }
                ],
            },
            ensure_ascii=False,
        )
        + "\n",
        encoding="utf-8",
    )


def test_cold_start_from_factory_discovers_and_drives_cli_and_both_workflows(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Prove `factory` cold-starts CLI + BOTH workflow `main()` with ZERO physical module paths."""
    user_cfg = tmp_path / "home-config" / "config.json"
    monkeypatch.setenv(USER_CONFIG_ENV_VAR, str(user_cfg))
    monkeypatch.delenv(PLATFORM_ROOT_ENV_VAR, raising=False)

    # 1. Create an isolated private repo in a completely unrelated nested directory + a worktree
    priv_main = tmp_path / "external-disk" / "nested" / "my-private-games"
    init_private_repo(priv_main, platform_root=WORKTREE_ROOT)
    wt = priv_main / ".worktrees" / "feat-alpha-quest"
    wt.mkdir(parents=True)
    for rel in ("pnpm-workspace.yaml", "AGENTS.md", ".gitignore", ".tgf-repo.json", "package.json"):
        (wt / rel).write_text((priv_main / rel).read_text(encoding="utf-8"), encoding="utf-8")

    wt_paths = GamePaths(wt, "alpha-quest")
    init_state(wt_paths, profile="private-mod")
    _write_min_phase_a_specs(wt_paths)
    approve_gate1(wt_paths, rendering_stack="html5-canvas-2d")

    # Prepare synthetic manifest.json for Phase A workflow cold-start
    prepared_dir = wt / "data" / "pipeline" / "alpha-quest" / "prepared"
    prepared_dir.mkdir(parents=True, exist_ok=True)
    (prepared_dir / "manifest.json").write_text(
        json.dumps(
            {
                "gameId": "alpha-quest",
                "totalPages": 16,
                "pagesTextPath": "data/pipeline/alpha-quest/prepared/pages-text.json",
                "componentsSummaryPath": "data/pipeline/alpha-quest/prepared/components.json",
                "chunkPlan": [
                    {
                        "chunkIndex": 1,
                        "startPage": 1,
                        "endPage": 16,
                        "pages": [1, 16],
                        "imagePaths": ["data/pipeline/alpha-quest/prepared/p01.png"],
                    }
                ],
                "spriteSheets": [],
                "referenceImages": [],
                "models3d": [],
            }
        ),
        encoding="utf-8",
    )

    # 2. Run `link-platform` inside the worktree -> registers canonical MAIN root (not .worktrees/*)
    link_res = link_platform(wt, platform_root=WORKTREE_ROOT, save_user_default=True)
    assert link_res["ok"] is True
    assert link_res["registeredModRepoAlias"] == "my-private-games"
    assert link_res["registeredModRepoPath"] == priv_main.resolve().as_posix()
    assert link_res["defaultModRepo"] == "my-private-games"
    assert user_cfg.is_file()

    # 3. Cold-start real subprocess invocations FROM `factory` with ZERO module path arguments!
    cli_env = {
        "PATH": os.environ["PATH"],
        "HOME": os.environ.get("HOME", ""),
        "PYTHONPATH": str(WORKTREE_ROOT / "pipeline" / "cli" / "src"),
        USER_CONFIG_ENV_VAR: str(user_cfg),
    }

    def _exec_from_factory(cli_args: list[str]) -> dict[str, Any]:
        proc = subprocess.run(
            [sys.executable, "-m", "tgf_pipeline.main", *cli_args, "--json"],
            cwd=WORKTREE_ROOT,
            env=cli_env,
            capture_output=True,
            text=True,
            check=False,
        )
        assert proc.returncode == 0, f"CLI failed ({cli_args}): {proc.stderr or proc.stdout}"
        return json.loads(proc.stdout)

    listed = _exec_from_factory(["list-mod-repos"])
    assert listed["count"] == 1
    assert listed["defaultModRepo"] == "my-private-games"
    assert listed["platformRoot"] == WORKTREE_ROOT.resolve().as_posix()
    entry = listed["modRepos"][0]
    assert entry["alias"] == "my-private-games"
    assert entry["path"] == priv_main.resolve().as_posix()
    assert entry["exists"] is True
    assert entry["validPrivateRepo"] is True
    assert entry["isDefault"] is True
    assert entry["worktrees"] == ["feat-alpha-quest"]

    status_out = _exec_from_factory(
        [
            "--mod-repo",
            "default",
            "--worktree",
            "feat-alpha-quest",
            "status",
            "--game",
            "alpha-quest",
        ]
    )
    assert status_out["stateExists"] is True
    assert status_out["gameId"] == "alpha-quest"
    assert status_out["profile"] == "private-mod"
    assert status_out["canEditRulesSrc"] is True

    cp_out = _exec_from_factory(["--mod-repo", "my-private-games", "check-copyright"])
    assert cp_out["passed"] is True

    # 4. Execute BOTH workflow `main()` coroutines FROM `factory` with ZERO physical module paths!
    monkeypatch.chdir(WORKTREE_ROOT)

    # 4a. Phase A workflow `main()`
    phase_a_prompts: list[str] = []
    phase_a_ingest_calls: list[tuple[Path, str, str]] = []

    async def _fake_phase_a_agent(**kwargs: Any) -> dict[str, Any]:
        phase_a_prompts.append(str(kwargs["prompt"]))
        role = str(kwargs["role"])
        if "Synthesis" in role:
            return {"draftPath": "data/pipeline/alpha-quest/phase-a-draft.json", "summary": "ok"}
        return {"outputPath": "data/pipeline/alpha-quest/chunks/chunk-01.json", "summary": "ok"}

    async def _fake_parallel(items: list[Any], fn: Any) -> list[Any]:
        return [await fn(item) for item in items]

    ns_a = _load_workflow_ns(
        "pipeline/antigravity/workflows/phase_a_parallel_extract.py",
        {
            "agent": _fake_phase_a_agent,
            "parallel": _fake_parallel,
            "phase": lambda _n: None,
            "log": lambda *_a: None,
        },
    )

    def _stub_ingest(
        repo_root: Path, game_id: str, draft_rel: str, platform_root: Path | None = None
    ) -> dict[str, Any]:
        phase_a_ingest_calls.append((repo_root, game_id, draft_rel))
        return {"clauseCount": 1, "slotCount": 1, "openAmbiguities": 0}

    ns_a["_run_ingest_spec"] = _stub_ingest
    res_a = asyncio.run(
        ns_a["main"](
            {"game_id": "alpha-quest", "mod_repo": "default", "worktree": "feat-alpha-quest"}
        )
    )
    assert res_a["nextAction"] == "HANDOFF_TO_GATE_1"
    assert phase_a_ingest_calls == [
        (wt.resolve(), "alpha-quest", "data/pipeline/alpha-quest/phase-a-draft.json")
    ]
    assert all(wt.resolve().as_posix() in p for p in phase_a_prompts)

    # 4b. Phase B/C parallel build workflow `main()` (real CLI status precheck + stubbed gate)
    phase_b_prompts: list[str] = []
    cli_invocations: list[tuple[Path, list[str]]] = []

    async def _fake_phase_b_agent(**kwargs: Any) -> dict[str, Any]:
        phase_b_prompts.append(str(kwargs["prompt"]))
        if "Verifier" in str(kwargs["role"]):
            return {"verdict": "PASS", "findings": [], "summary": "ok"}
        return {"shardName": "rules-core", "modifiedFiles": [], "summary": "ok"}

    ns_b = _load_workflow_ns(
        "pipeline/antigravity/workflows/phase_b_c_parallel_build.py",
        {
            "agent": _fake_phase_b_agent,
            "parallel": _fake_parallel,
            "phase": lambda _n: None,
            "log": lambda *_a: None,
        },
    )
    real_run_cli = ns_b["_run_cli_json"]

    def _intercept_cli(
        repo_root: Path, cli_args: list[str], platform_root: Path | None = None
    ) -> tuple[int, dict[str, Any]]:
        cli_invocations.append((repo_root, list(cli_args)))
        if cli_args[0] == "run-gate":
            return 0, {"passed": True, "halted": False}
        # Run real status CLI against the resolved worktree using worktree PYTHONPATH
        env_backup = os.environ.get("PYTHONPATH")
        os.environ["PYTHONPATH"] = str(WORKTREE_ROOT / "pipeline" / "cli" / "src")
        try:
            return real_run_cli(repo_root, cli_args, platform_root=platform_root)
        finally:
            if env_backup is None:
                os.environ.pop("PYTHONPATH", None)
            else:
                os.environ["PYTHONPATH"] = env_backup

    ns_b["_run_cli_json"] = _intercept_cli
    res_b = asyncio.run(
        ns_b["main"](
            {
                "game_id": "alpha-quest",
                "stage": "B",
                "mod_repo": "default",
                "worktree": "feat-alpha-quest",
                "shards": [
                    {
                        "name": "rules-core",
                        "scope": "core engine",
                        "ownedPaths": ["games/alpha-quest/rules/src/index.ts"],
                    }
                ],
            }
        )
    )
    assert res_b["nextAction"] == "STAGE_GATE_PASSED"
    assert res_b["profile"] == "private-mod"
    assert cli_invocations == [
        (wt.resolve(), ["status", "--game", "alpha-quest"]),
        (wt.resolve(), ["run-gate", "--game", "alpha-quest", "--stage", "B"]),
    ]
    assert all(wt.resolve().as_posix() in p for p in phase_b_prompts)
    assert str(WORKTREE_ROOT.resolve() / "pipeline" / "cli") in phase_b_prompts[0]


def test_multi_repo_registration_opt_in_platform_default_and_merge_preservation(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    user_cfg = tmp_path / "multi-cfg" / "config.json"
    monkeypatch.setenv(USER_CONFIG_ENV_VAR, str(user_cfg))
    monkeypatch.delenv(PLATFORM_ROOT_ENV_VAR, raising=False)

    # list-mod-repos on missing config returns empty read-only summary
    rc, empty_list = _run_json(capsys, ["list-mod-repos"])
    assert rc == 0
    assert empty_list["configExists"] is False
    assert empty_list["count"] == 0

    repo_a = tmp_path / "mods-alpha"
    repo_b = tmp_path / "mods-beta"
    repo_c = tmp_path / "mods-gamma"
    init_private_repo(repo_a, platform_root=WORKTREE_ROOT)
    init_private_repo(repo_b, platform_root=WORKTREE_ROOT)

    # First link-platform WITHOUT --save-user-default registers modRepos ONLY (no platformRoot)
    rc, out_a = _run_json(
        capsys,
        ["--repo-root", str(repo_a), "link-platform", "--platform-root", str(WORKTREE_ROOT)],
    )
    assert rc == 0
    assert out_a["registeredModRepoAlias"] == "mods-alpha"
    assert out_a["defaultModRepo"] == "mods-alpha"
    cfg_after_a = json.loads(user_cfg.read_text(encoding="utf-8"))
    assert "platformRoot" not in cfg_after_a

    # Second link-platform with --alias & --save-user-default saves platformRoot, keeps default
    rc, out_b = _run_json(
        capsys,
        [
            "--repo-root",
            str(repo_b),
            "link-platform",
            "--platform-root",
            str(WORKTREE_ROOT),
            "--alias",
            "euro-mods",
            "--save-user-default",
        ],
    )
    assert rc == 0
    assert out_b["registeredModRepoAlias"] == "euro-mods"
    assert out_b["defaultModRepo"] == "mods-alpha"
    assert json.loads(user_cfg.read_text(encoding="utf-8"))["platformRoot"] == (
        WORKTREE_ROOT.resolve().as_posix()
    )
    assert resolve_mod_repo_path("default") == repo_a.resolve()
    assert resolve_mod_repo_path("euro-mods") == repo_b.resolve()

    # Switching default via --set-default-mod-repo keeps mods-alpha intact
    rc, out_b2 = _run_json(
        capsys,
        [
            "--repo-root",
            str(repo_b),
            "link-platform",
            "--alias",
            "euro-mods",
            "--set-default-mod-repo",
        ],
    )
    assert rc == 0
    assert out_b2["defaultModRepo"] == "euro-mods"
    assert resolve_mod_repo_path("default") == repo_b.resolve()
    assert resolve_mod_repo_path("mods-alpha") == repo_a.resolve()

    # --no-register-mod-repo + --save-user-default preserves existing modRepos
    init_private_repo(repo_c, platform_root=WORKTREE_ROOT)
    rc, out_c = _run_json(
        capsys,
        [
            "--repo-root",
            str(repo_c),
            "link-platform",
            "--platform-root",
            str(WORKTREE_ROOT),
            "--save-user-default",
            "--no-register-mod-repo",
        ],
    )
    assert rc == 0
    assert out_c["registeredModRepoAlias"] is None
    listed = list_registered_mod_repos()
    assert [e["alias"] for e in listed["modRepos"]] == ["euro-mods", "mods-alpha"]
    assert listed["defaultModRepo"] == "euro-mods"

    # init-private-repo --register-mod-repo returns consistent registeredModRepo in both modes
    repo_d = tmp_path / "mods-delta"
    rc, out_d = _run_json(
        capsys,
        ["init-private-repo", "--target", str(repo_d), "--register-mod-repo"],
    )
    assert rc == 0
    assert out_d["registeredModRepo"]["alias"] == "mods-delta"
    assert resolve_mod_repo_path("mods-delta") == repo_d.resolve()

    repo_e = tmp_path / "mods-epsilon"
    rc, out_e = _run_json(
        capsys,
        [
            "init-private-repo",
            "--target",
            str(repo_e),
            "--platform-root",
            str(WORKTREE_ROOT),
            "--register-mod-repo",
        ],
    )
    assert rc == 0
    assert out_e["registeredModRepo"]["alias"] == "mods-epsilon"
    assert resolve_mod_repo_path("mods-epsilon") == repo_e.resolve()


def test_mod_repo_registry_fail_closed_security_and_atomic_prevalidation(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    user_cfg = tmp_path / "sec-cfg" / "config.json"
    monkeypatch.setenv(USER_CONFIG_ENV_VAR, str(user_cfg))
    monkeypatch.delenv(PLATFORM_ROOT_ENV_VAR, raising=False)
    ns = _load_workflow_ns("pipeline/antigravity/workflows/phase_b_c_parallel_build.py")

    # Empty registry fails closed with actionable hint
    with pytest.raises(FileNotFoundError, match="link-platform"):
        resolve_mod_repo_path("default")

    # Mutually exclusive / incompatible targeting flags fail closed everywhere
    for bad_argv in (
        ["--repo-root", str(WORKTREE_ROOT), "--mod-repo", "default", "check-copyright"],
        ["--worktree", "feat-x", "check-copyright"],
        ["--repo-root", str(WORKTREE_ROOT), "list-mod-repos"],
        ["--mod-repo", "default", "list-mod-repos"],
        ["--worktree", "feat-x", "list-mod-repos"],
        ["--mod-repo", "default", "init-private-repo", "--target", str(tmp_path / "never")],
    ):
        rc, err = _run_json(capsys, bad_argv)
        assert rc == 1, f"Expected exit 1 for {bad_argv}"
        assert err.get("error")

    # P1-3: init-private-repo --register-mod-repo pre-validates alias & user config BEFORE mkdir!
    reserved_target = tmp_path / "default"
    with pytest.raises(ValueError, match="reserved"):
        init_private_repo(reserved_target, register_mod_repo=True)
    assert not reserved_target.exists()

    user_cfg.parent.mkdir(parents=True, exist_ok=True)
    user_cfg.write_text("{corrupt", encoding="utf-8")
    corrupt_target = tmp_path / "never-created-corrupt"
    with pytest.raises(ValueError, match="Corrupt user config"):
        init_private_repo(corrupt_target, platform_root=WORKTREE_ROOT, register_mod_repo=True)
    assert not corrupt_target.exists()
    user_cfg.unlink()

    priv = tmp_path / "sec-priv"
    init_private_repo(priv, platform_root=WORKTREE_ROOT)

    # Python API and CLI both reject register_mod_repo=False with alias/set_default
    with pytest.raises(ValueError, match="register_mod_repo=False"):
        link_platform(
            priv, platform_root=WORKTREE_ROOT, register_mod_repo=False, mod_repo_alias="x"
        )
    rc, err_combo = _run_json(
        capsys,
        [
            "--repo-root",
            str(priv),
            "link-platform",
            "--no-register-mod-repo",
            "--alias",
            "bad-combo",
        ],
    )
    assert rc == 1
    assert "--no-register-mod-repo" in err_combo["error"]

    # Reserved & invalid aliases rejected; public platform repo rejected
    for bad_alias in ("default", "../escape", "a/b", "UPPER", ""):
        with pytest.raises(ValueError):
            register_mod_repo_in_user_config(repo_root=priv, alias=bad_alias)
    with pytest.raises(ValueError, match="public platform repo"):
        register_mod_repo_in_user_config(repo_root=WORKTREE_ROOT, alias="fake-mod")

    # Corrupt existing config.json fails link-platform BEFORE mutating .tgf-repo.local.json
    user_cfg.write_text("{broken json", encoding="utf-8")
    before_local = (priv / LOCAL_REPO_CONFIG_FILE).read_text(encoding="utf-8")
    with pytest.raises(ValueError, match="Corrupt user config"):
        link_platform(priv, platform_root=WORKTREE_ROOT)
    assert (priv / LOCAL_REPO_CONFIG_FILE).read_text(encoding="utf-8") == before_local
    user_cfg.unlink()

    # Valid registration -> P1-1: empty/whitespace/non-str worktree & mod_repo fail closed!
    link_platform(priv, platform_root=WORKTREE_ROOT, mod_repo_alias="sec-mods")
    for bad_wt in ("", "   ", "../outside", "a/b"):
        with pytest.raises(ValueError):
            resolve_mod_repo_path("sec-mods", worktree=bad_wt)
        with pytest.raises(ValueError):
            ns["_resolve_workflow_repo_root"]({"mod_repo": "sec-mods", "worktree": bad_wt})
    for bad_wf_args in (
        {"mod_repo": ""},
        {"mod_repo": "   "},
        {"mod_repo": 123},
        {"mod_repo": "sec-mods", "worktree": False},
        {"repo_root": str(priv), "mod_repo": ""},
        {"repo_root": str(priv), "mod_repo": "default"},
        {"worktree": "feat-x"},
    ):
        with pytest.raises((ValueError, TypeError)):
            ns["_resolve_workflow_repo_root"](bad_wf_args)

    # Symlinked worktree fails closed
    wt_parent = priv / ".worktrees"
    wt_parent.mkdir(parents=True, exist_ok=True)
    outside = tmp_path / "outside-wt"
    outside.mkdir()
    (outside / "pnpm-workspace.yaml").write_text("packages: []\n", encoding="utf-8")
    (outside / "AGENTS.md").write_text("# x\n", encoding="utf-8")
    (wt_parent / "sym-wt").symlink_to(outside, target_is_directory=True)
    with pytest.raises(ValueError, match="symlinked worktree"):
        resolve_mod_repo_path("sec-mods", worktree="sym-wt")
    with pytest.raises(ValueError, match="symlinked worktree"):
        ns["_resolve_workflow_repo_root"]({"mod_repo": "sec-mods", "worktree": "sym-wt"})

    # P1-2 & P2-5: empty, relative, symlinked modRepos paths + tampered defaultModRepo fail closed
    sym_repo = tmp_path / "sym-priv-link"
    sym_repo.symlink_to(priv, target_is_directory=True)
    user_cfg.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "defaultModRepo": "../escape",
                "modRepos": {
                    "../escape": priv.resolve().as_posix(),
                    "empty-path": "   ",
                    "rel-path": "../relative-mods",
                    "sym-path": str(sym_repo),
                    "missing-path": (tmp_path / "gone-repo").as_posix(),
                    "hijack-plat": WORKTREE_ROOT.resolve().as_posix(),
                },
            }
        ),
        encoding="utf-8",
    )
    for bad_sel in ("default", "empty-path", "rel-path", "sym-path", "hijack-plat"):
        with pytest.raises((ValueError, FileNotFoundError)):
            resolve_mod_repo_path(bad_sel)
        with pytest.raises((ValueError, FileNotFoundError)):
            ns["_resolve_workflow_repo_root"]({"mod_repo": bad_sel})
    listed_bad = list_registered_mod_repos()
    by_alias = {e["alias"]: e for e in listed_bad["modRepos"]}
    assert by_alias["empty-path"]["validPrivateRepo"] is False
    assert by_alias["empty-path"]["exists"] is False
    assert by_alias["rel-path"]["validPrivateRepo"] is False
    assert by_alias["sym-path"]["validPrivateRepo"] is False
    assert by_alias["missing-path"]["exists"] is False
    assert by_alias["hijack-plat"]["validPrivateRepo"] is False

    # P2-4: Symlinked config file AND symlinked grandparent (~/.config) fail closed
    real_cfg = tmp_path / "real-cfg.json"
    real_cfg.write_text('{"schemaVersion":1,"modRepos":{}}\n', encoding="utf-8")
    user_cfg.unlink()
    user_cfg.symlink_to(real_cfg)
    with pytest.raises(ValueError, match="symlinked"):
        list_registered_mod_repos()
    with pytest.raises(ValueError, match="symlinked"):
        resolve_mod_repo_path("default")
    with pytest.raises(ValueError, match="symlinked"):
        ns["_resolve_workflow_repo_root"]({"mod_repo": "default"})
    user_cfg.unlink()

    real_dot_config = tmp_path / "real-dot-config"
    (real_dot_config / "tabletop-game-factory").mkdir(parents=True)
    (real_dot_config / "tabletop-game-factory" / "config.json").write_text(
        '{"schemaVersion":1,"modRepos":{}}\n', encoding="utf-8"
    )
    sym_dot_config = tmp_path / "sym-dot-config"
    sym_dot_config.symlink_to(real_dot_config, target_is_directory=True)
    monkeypatch.setenv(
        USER_CONFIG_ENV_VAR,
        str(sym_dot_config / "tabletop-game-factory" / "config.json"),
    )
    with pytest.raises(ValueError, match="symlinked"):
        list_registered_mod_repos()
    with pytest.raises(ValueError, match="symlinked"):
        ns["_resolve_workflow_repo_root"]({"mod_repo": "default"})
