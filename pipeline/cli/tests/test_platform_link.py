"""Tests for Option C decoupled platform linking (TGF_PLATFORM_ROOT, link-platform, .tgf-sdk)."""

from __future__ import annotations

import json
import os
import subprocess
from pathlib import Path
from typing import Any

import pytest

from tgf_pipeline.gates.copyright import run_copyright_check
from tgf_pipeline.main import cli_main
from tgf_pipeline.paths import (
    LOCAL_REPO_CONFIG_FILE,
    PLATFORM_ROOT_ENV_VAR,
    SDK_LINK_DIR_NAME,
    USER_CONFIG_ENV_VAR,
    GamePaths,
    resolve_platform_root_from_repo,
)
from tgf_pipeline.platform_link import link_platform
from tgf_pipeline.private_repo import init_private_repo

WORKTREE_ROOT = Path(__file__).resolve().parents[3]


def _run_json(capsys: pytest.CaptureFixture[str], argv: list[str]) -> tuple[int, dict[str, Any]]:
    rc = cli_main([*argv, "--json"])
    captured = capsys.readouterr()
    raw = captured.out.strip() or captured.err.strip()
    return rc, json.loads(raw)


def _make_fake_platform(root: Path) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    for pkg in ("core", "asset-kit", "portal", "server"):
        pdir = root / "packages" / pkg
        pdir.mkdir(parents=True, exist_ok=True)
        (pdir / "package.json").write_text(
            json.dumps({"name": f"@factory/{pkg}", "version": "0.1.0"}) + "\n",
            encoding="utf-8",
        )
    (root / "pipeline" / "cli").mkdir(parents=True, exist_ok=True)
    (root / "pipeline" / "cli" / "pyproject.toml").write_text(
        "[project]\nname='tgf-pipeline'\n", encoding="utf-8"
    )
    return root.resolve()


def test_platform_root_seven_tier_resolution_priority_and_worktree_inheritance(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    plat_explicit = _make_fake_platform(tmp_path / "p-explicit")
    plat_env = _make_fake_platform(tmp_path / "p-env")
    plat_local = _make_fake_platform(tmp_path / "p-local")
    plat_sdk = _make_fake_platform(tmp_path / "p-sdk")
    plat_user = _make_fake_platform(tmp_path / "p-user")
    plat_legacy = _make_fake_platform(tmp_path / "p-legacy")

    user_cfg = tmp_path / "home-cfg" / "config.json"
    monkeypatch.setenv(USER_CONFIG_ENV_VAR, str(user_cfg))
    monkeypatch.delenv(PLATFORM_ROOT_ENV_VAR, raising=False)

    # Place private repo in an unrelated deeply nested directory (zero shared parent!)
    priv = tmp_path / "unrelated" / "a" / "b" / "my-mods"
    priv.mkdir(parents=True)
    (priv / "pnpm-workspace.yaml").write_text("packages:\n  - games/*/*\n", encoding="utf-8")
    (priv / "AGENTS.md").write_text("# Private\n", encoding="utf-8")

    # Tier 7: legacy .tgf-repo.json
    (priv / ".tgf-repo.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "defaultProfile": "private-mod",
                "platformRoot": str(plat_legacy),
            }
        ),
        encoding="utf-8",
    )
    assert resolve_platform_root_from_repo(priv) == plat_legacy

    # Tier 6: user-level config beats legacy .tgf-repo.json
    user_cfg.parent.mkdir(parents=True, exist_ok=True)
    user_cfg.write_text(
        json.dumps({"schemaVersion": 1, "platformRoot": str(plat_user)}), encoding="utf-8"
    )
    assert resolve_platform_root_from_repo(priv) == plat_user

    # Tier 5: .tgf-sdk/core symlink beats user config
    sdk_dir = priv / SDK_LINK_DIR_NAME
    sdk_dir.mkdir()
    (sdk_dir / "core").symlink_to(plat_sdk / "packages" / "core", target_is_directory=True)
    assert resolve_platform_root_from_repo(priv) == plat_sdk

    # Tier 4: .tgf-repo.local.json beats .tgf-sdk/ and is inherited by linked worktrees!
    (priv / LOCAL_REPO_CONFIG_FILE).write_text(
        json.dumps({"schemaVersion": 1, "platformRoot": str(plat_local)}), encoding="utf-8"
    )
    assert resolve_platform_root_from_repo(priv) == plat_local

    wt = priv / ".worktrees" / "feat-game"
    wt.mkdir(parents=True)
    (wt / "pnpm-workspace.yaml").write_text("packages:\n  - games/*/*\n", encoding="utf-8")
    (wt / "AGENTS.md").write_text("# WT\n", encoding="utf-8")
    assert resolve_platform_root_from_repo(wt) == plat_local

    # Tier 2: TGF_PLATFORM_ROOT env beats .tgf-repo.local.json
    monkeypatch.setenv(PLATFORM_ROOT_ENV_VAR, str(plat_env))
    assert resolve_platform_root_from_repo(wt) == plat_env

    # Tier 1: explicit --platform-root beats everything
    assert resolve_platform_root_from_repo(wt, explicit=plat_explicit) == plat_explicit


def test_link_platform_cli_worktree_mirroring_security_and_real_pnpm_isolated_dir(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch
) -> None:
    user_cfg = tmp_path / "user-config" / "config.json"
    monkeypatch.setenv(USER_CONFIG_ENV_VAR, str(user_cfg))
    monkeypatch.delenv(PLATFORM_ROOT_ENV_VAR, raising=False)

    # Refuse running link-platform inside public platform repo
    with pytest.raises(ValueError, match="public platform repository"):
        link_platform(WORKTREE_ROOT, platform_root=WORKTREE_ROOT)

    # Scaffold private repo in a completely unrelated deep directory
    priv = tmp_path / "volume-b" / "nested" / "standalone-mods"
    init_res = init_private_repo(priv, platform_root=WORKTREE_ROOT)
    assert init_res["ok"] is True
    assert init_res["sdkMode"] == "local-link"
    assert init_res["platformLink"]["platformRoot"] == str(WORKTREE_ROOT.resolve())

    # Verify ZERO ../tabletop-game-factory or file: paths exist in ANY tracked scaffold file
    for rel in ("package.json", ".tgf-repo.json", "pnpm-workspace.yaml"):
        txt = (priv / rel).read_text(encoding="utf-8")
        assert "tabletop-game-factory" not in txt
        assert "file:.." not in txt

    # Ensure .tgf-sdk/ is ignored by copyright scan even with binary files inside linked targets
    cp_report = run_copyright_check(priv)
    assert cp_report.passed is True

    # Run link-platform from a linked worktree with --save-user-default -> mirrors main & user cfg
    wt = priv / ".worktrees" / "feat-isolated"
    wt.mkdir(parents=True)
    (wt / "pnpm-workspace.yaml").write_text(
        (priv / "pnpm-workspace.yaml").read_text(encoding="utf-8"), encoding="utf-8"
    )
    (wt / "AGENTS.md").write_text("# WT\n", encoding="utf-8")
    (wt / ".gitignore").write_text(
        (priv / ".gitignore").read_text(encoding="utf-8"), encoding="utf-8"
    )

    rc, link_out = _run_json(
        capsys,
        [
            "--repo-root",
            str(wt),
            "link-platform",
            "--platform-root",
            str(WORKTREE_ROOT),
            "--save-user-default",
        ],
    )
    assert rc == 0
    assert link_out["ok"] is True
    assert link_out["mirroredMainConfigPath"] == str((priv / LOCAL_REPO_CONFIG_FILE).resolve())
    assert link_out["userConfigPath"] == str(user_cfg)
    assert user_cfg.is_file()
    assert (wt / SDK_LINK_DIR_NAME / "core").is_symlink()
    assert (wt / SDK_LINK_DIR_NAME / "asset-kit").is_symlink()

    # Security: symlinked .tgf-repo.local.json and non-symlink .tgf-sdk/core refused fail-closed
    (wt / LOCAL_REPO_CONFIG_FILE).unlink()
    (wt / LOCAL_REPO_CONFIG_FILE).symlink_to(tmp_path / "outside.json")
    with pytest.raises(ValueError, match="symlinked"):
        link_platform(wt, platform_root=WORKTREE_ROOT)
    (wt / LOCAL_REPO_CONFIG_FILE).unlink()

    (wt / SDK_LINK_DIR_NAME / "core").unlink()
    (wt / SDK_LINK_DIR_NAME / "core").mkdir()
    with pytest.raises(ValueError, match="non-symlink"):
        link_platform(wt, platform_root=WORKTREE_ROOT)

    # Real pnpm v11 install & node ESM import test from completely unrelated directory!
    core_dist = WORKTREE_ROOT / "packages" / "core" / "dist" / "index.js"
    kit_dist = WORKTREE_ROOT / "packages" / "asset-kit" / "dist" / "index.js"
    if not core_dist.is_file() or not kit_dist.is_file():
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

    demo_rules = GamePaths(priv, "decoupled-demo").rules_dir
    (demo_rules / "src").mkdir(parents=True, exist_ok=True)
    (demo_rules / "package.json").write_text(
        json.dumps(
            {
                "name": "@game/decoupled-demo-rules",
                "version": "0.1.0",
                "private": True,
                "type": "module",
                "dependencies": {"@factory/core": "^0.1.0"},
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    (demo_rules / "src" / "check.mjs").write_text(
        "import { createPrng } from '@factory/core';\n"
        "console.log(createPrng('decoupled').nextInt(1, 100));\n",
        encoding="utf-8",
    )
    # Keep root package minimal (only SDK deps) so pnpm install runs 100% offline with zero network
    (priv / "package.json").write_text(
        json.dumps(
            {
                "name": "standalone-mods",
                "version": "0.1.0",
                "private": True,
                "type": "module",
                "dependencies": {"@factory/core": "^0.1.0", "@factory/asset-kit": "^0.1.0"},
            },
            indent=2,
        )
        + "\n",
        encoding="utf-8",
    )
    subprocess.run(
        ["pnpm", "install", "--offline", "--no-frozen-lockfile"],
        cwd=priv,
        env={"PATH": os.environ["PATH"], "CI": "true", "HOME": os.environ.get("HOME", "")},
        check=True,
    )
    run_node = subprocess.run(
        ["node", "games/decoupled-demo/rules/src/check.mjs"],
        cwd=priv,
        capture_output=True,
        text=True,
        check=True,
    )
    assert run_node.stdout.strip().isdigit()
    lock_text = (priv / "pnpm-lock.yaml").read_text(encoding="utf-8")
    assert "tabletop-game-factory" not in lock_text
    assert ".tgf-sdk/core" in lock_text


def test_workflow_scripts_support_decoupled_env_local_and_user_config(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    import ast
    import importlib.util

    plat_env = _make_fake_platform(tmp_path / "wf-plat-env")
    plat_local = _make_fake_platform(tmp_path / "wf-plat-local")
    plat_user = _make_fake_platform(tmp_path / "wf-plat-user")

    priv = tmp_path / "isolated" / "nested" / "game-mods"
    priv.mkdir(parents=True)
    (priv / "pnpm-workspace.yaml").write_text("packages:\n  - games/*/*\n", encoding="utf-8")
    (priv / "AGENTS.md").write_text("# Private\n", encoding="utf-8")

    user_cfg = tmp_path / "u-cfg" / "config.json"
    user_cfg.parent.mkdir(parents=True, exist_ok=True)
    user_cfg.write_text(
        json.dumps({"schemaVersion": 1, "platformRoot": str(plat_user)}), encoding="utf-8"
    )
    monkeypatch.setenv(USER_CONFIG_ENV_VAR, str(user_cfg))
    monkeypatch.delenv(PLATFORM_ROOT_ENV_VAR, raising=False)

    for rel in (
        "pipeline/antigravity/workflows/phase_b_c_parallel_build.py",
        "pipeline/antigravity/workflows/phase_a_parallel_extract.py",
    ):
        src = (WORKTREE_ROOT / rel).read_text(encoding="utf-8")
        compile(src, rel, "exec", flags=ast.PyCF_ONLY_AST | ast.PyCF_ALLOW_TOP_LEVEL_AWAIT)
        body = src.split('if "args" in _RUNTIME:', 1)[0]
        spec = importlib.util.spec_from_loader(Path(rel).stem, loader=None)
        assert spec is not None
        ns: dict[str, Any] = {"__name__": Path(rel).stem, "__file__": str(WORKTREE_ROOT / rel)}
        exec(compile(body, rel, "exec"), ns)
        resolve_fn = ns["_resolve_platform_root"]

        # User config resolves when no local/env config exists
        (priv / LOCAL_REPO_CONFIG_FILE).unlink(missing_ok=True)
        monkeypatch.delenv(PLATFORM_ROOT_ENV_VAR, raising=False)
        assert resolve_fn(priv) == plat_user

        # .tgf-repo.local.json overrides user config
        (priv / LOCAL_REPO_CONFIG_FILE).write_text(
            json.dumps({"schemaVersion": 1, "platformRoot": str(plat_local)}), encoding="utf-8"
        )
        assert resolve_fn(priv) == plat_local

        # TGF_PLATFORM_ROOT env overrides .tgf-repo.local.json
        monkeypatch.setenv(PLATFORM_ROOT_ENV_VAR, str(plat_env))
        assert resolve_fn(priv) == plat_env

        # Invalid TGF_PLATFORM_ROOT fails closed instead of falling back
        monkeypatch.setenv(PLATFORM_ROOT_ENV_VAR, str(tmp_path / "does-not-exist"))
        with pytest.raises(FileNotFoundError, match=PLATFORM_ROOT_ENV_VAR):
            resolve_fn(priv)


def test_invalid_env_var_fails_closed_and_init_private_repo_validates_before_writing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    plat_local = _make_fake_platform(tmp_path / "p-valid-local")
    priv = tmp_path / "isolated-fail-closed"
    priv.mkdir(parents=True)
    (priv / "pnpm-workspace.yaml").write_text("packages:\n  - games/*/*\n", encoding="utf-8")
    (priv / "AGENTS.md").write_text("# Private\n", encoding="utf-8")
    (priv / LOCAL_REPO_CONFIG_FILE).write_text(
        json.dumps({"schemaVersion": 1, "platformRoot": str(plat_local)}), encoding="utf-8"
    )

    bad_dir = tmp_path / "invalid-platform-dir"
    bad_dir.mkdir()
    monkeypatch.setenv(PLATFORM_ROOT_ENV_VAR, str(bad_dir))
    assert resolve_platform_root_from_repo(priv) is None
    with pytest.raises(FileNotFoundError, match=PLATFORM_ROOT_ENV_VAR):
        link_platform(priv)

    # init_private_repo validates --platform-root BEFORE creating target files
    target_new = tmp_path / "never-created-repo"
    with pytest.raises(FileNotFoundError):
        init_private_repo(target_new, platform_root=bad_dir)
    assert not target_new.exists()


def test_link_platform_atomic_prevalidation_registry_warning_and_git_sdk_guard(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    plat_a = _make_fake_platform(tmp_path / "plat-a")
    plat_b = _make_fake_platform(tmp_path / "plat-b")
    user_cfg = tmp_path / "atomic-user" / "config.json"
    monkeypatch.setenv(USER_CONFIG_ENV_VAR, str(user_cfg))
    monkeypatch.delenv(PLATFORM_ROOT_ENV_VAR, raising=False)

    # 1. Registry-mode private repo gets workspaceOverridesConfigured=False warning
    priv_reg = tmp_path / "registry-only-mods"
    reg_res = init_private_repo(priv_reg)
    assert reg_res["sdkMode"] == "registry"
    link_reg = link_platform(priv_reg, platform_root=plat_a)
    assert link_reg["workspaceOverridesConfigured"] is False
    assert "pnpm-workspace.yaml" in link_reg["nextHint"]

    # 2. Zero partial mutation when .tgf-sdk/core is a non-symlink dir
    wt = priv_reg / ".worktrees" / "feat-atomic"
    wt.mkdir(parents=True)
    (wt / "pnpm-workspace.yaml").write_text(
        "packages:\n  - 'games/*/*'\noverrides:\n  '@factory/core': 'link:.tgf-sdk/core'\n"
        "  '@factory/asset-kit': 'link:.tgf-sdk/asset-kit'\n",
        encoding="utf-8",
    )
    (wt / "AGENTS.md").write_text("# WT\n", encoding="utf-8")
    ok_wt = link_platform(wt, platform_root=plat_a, save_user_default=True)
    assert ok_wt["workspaceOverridesConfigured"] is True
    before_wt_cfg = (wt / LOCAL_REPO_CONFIG_FILE).read_text(encoding="utf-8")
    before_main_cfg = (priv_reg / LOCAL_REPO_CONFIG_FILE).read_text(encoding="utf-8")
    before_user_cfg = user_cfg.read_text(encoding="utf-8")

    (wt / SDK_LINK_DIR_NAME / "core").unlink()
    (wt / SDK_LINK_DIR_NAME / "core").mkdir()
    with pytest.raises(ValueError, match="non-symlink"):
        link_platform(wt, platform_root=plat_b, save_user_default=True)
    assert (wt / LOCAL_REPO_CONFIG_FILE).read_text(encoding="utf-8") == before_wt_cfg
    assert (priv_reg / LOCAL_REPO_CONFIG_FILE).read_text(encoding="utf-8") == before_main_cfg
    assert user_cfg.read_text(encoding="utf-8") == before_user_cfg

    # 3. Zero partial mutation when user_cfg is a symlink
    (wt / SDK_LINK_DIR_NAME / "core").rmdir()
    (wt / SDK_LINK_DIR_NAME / "core").symlink_to(
        plat_a / "packages" / "core", target_is_directory=True
    )
    user_cfg.unlink()
    user_cfg.symlink_to(tmp_path / "outside-user.json")
    with pytest.raises(ValueError, match="symlinked"):
        link_platform(wt, platform_root=plat_b, save_user_default=True)
    assert (wt / LOCAL_REPO_CONFIG_FILE).read_text(encoding="utf-8") == before_wt_cfg
    assert (wt / SDK_LINK_DIR_NAME / "core").resolve() == (plat_a / "packages" / "core").resolve()

    # 4. Force-adding .tgf-sdk/* into git index is hard-blocked by run_copyright_check
    git_priv = tmp_path / "git-guarded-mods"
    init_private_repo(git_priv, platform_root=plat_a)
    subprocess.run(["git", "init", "-q"], cwd=git_priv, check=True)
    subprocess.run(["git", "add", "-f", ".tgf-sdk/core"], cwd=git_priv, check=True)
    report = run_copyright_check(git_priv)
    assert report.passed is False
    assert any(
        f.check == "private-isolation" and ".tgf-sdk/core" in f.path for f in report.findings
    )


def test_link_platform_symlinks_agent_skills_and_rules_with_atomic_precheck_and_git_guard(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    user_cfg = tmp_path / "agent-link-user" / "config.json"
    monkeypatch.setenv(USER_CONFIG_ENV_VAR, str(user_cfg))
    monkeypatch.delenv(PLATFORM_ROOT_ENV_VAR, raising=False)

    # Scaffold private repo bound to real WORKTREE_ROOT (which has .agents/skills & .agents/rules)
    priv = tmp_path / "standalone-agent-links"
    init_res = init_private_repo(priv, platform_root=WORKTREE_ROOT)
    assert init_res["ok"] is True

    # Preserve existing private repo hooks under .agents/hooks/
    hooks_dir = priv / ".agents" / "hooks"
    hooks_dir.mkdir(parents=True, exist_ok=True)
    hook_file = hooks_dir / "git-guard.mjs"
    hook_file.write_text("// private hook\n", encoding="utf-8")

    res = link_platform(priv, platform_root=WORKTREE_ROOT)
    assert res["ok"] is True
    assert set(res["agentLinks"].keys()) == {"skills", "rules"}
    assert (priv / ".agents" / "skills").is_symlink()
    assert (priv / ".agents" / "rules").is_symlink()
    assert (priv / ".agents" / "skills").resolve() == (
        WORKTREE_ROOT / ".agents" / "skills"
    ).resolve()
    assert (priv / ".agents" / "rules").resolve() == (
        WORKTREE_ROOT / ".agents" / "rules"
    ).resolve()
    assert (
        priv / ".agents" / "skills" / "tabletop-game-orchestrator" / "SKILL.md"
    ).is_file()
    assert hook_file.read_text(encoding="utf-8") == "// private hook\n"

    # Verify .gitignore (no trailing slash) ignores .agents/skills & .agents/rules symlinks
    subprocess.run(["git", "init", "-q"], cwd=priv, check=True)
    status_proc = subprocess.run(
        ["git", "status", "--porcelain", ".agents/skills", ".agents/rules"],
        cwd=priv,
        capture_output=True,
        text=True,
        check=True,
    )
    assert status_proc.stdout.strip() == ""

    # Force-adding .agents/skills or .agents/rules in a private repo MUST be caught
    for bad_target in (".agents/skills", ".agents/rules"):
        subprocess.run(["git", "add", "-f", bad_target], cwd=priv, check=True)
        priv_cp = run_copyright_check(priv)
        assert priv_cp.passed is False
        assert any(
            f.check == "private-isolation" and bad_target in f.path for f in priv_cp.findings
        )
        subprocess.run(["git", "rm", "--cached", "-q", bad_target], cwd=priv, check=True)
    assert run_copyright_check(priv).passed is True

    # Replacing a broken/dangling .agents/skills symlink succeeds cleanly
    (priv / ".agents" / "skills").unlink()
    (priv / ".agents" / "skills").symlink_to(tmp_path / "does-not-exist-skills")
    repaired = link_platform(priv, platform_root=WORKTREE_ROOT)
    assert (priv / ".agents" / "skills").resolve() == (
        WORKTREE_ROOT / ".agents" / "skills"
    ).resolve()
    assert repaired["ok"] is True

    # Public platform repo tracking .agents/skills remains 100% valid
    assert run_copyright_check(WORKTREE_ROOT, game_id="reference-duel").passed is True

    # Atomic precheck: non-symlink .agents/skills or .agents/rules dir refuses mutation
    plat_other = _make_fake_platform(tmp_path / "plat-with-agents")
    (plat_other / ".agents" / "skills").mkdir(parents=True, exist_ok=True)
    (plat_other / ".agents" / "rules").mkdir(parents=True, exist_ok=True)
    before_local_cfg = (priv / LOCAL_REPO_CONFIG_FILE).read_text(encoding="utf-8")

    (priv / ".agents" / "skills").unlink()
    (priv / ".agents" / "skills").mkdir()
    with pytest.raises(ValueError, match="non-symlink"):
        link_platform(priv, platform_root=plat_other)
    assert (priv / LOCAL_REPO_CONFIG_FILE).read_text(encoding="utf-8") == before_local_cfg

    (priv / ".agents" / "skills").rmdir()
    (priv / ".agents" / "rules").unlink()
    (priv / ".agents" / "rules").mkdir()
    with pytest.raises(ValueError, match="non-symlink"):
        link_platform(priv, platform_root=plat_other)
    assert (priv / LOCAL_REPO_CONFIG_FILE).read_text(encoding="utf-8") == before_local_cfg

    # Atomic precheck: regular-file .agents and symlinked .agents directory are both refused
    (priv / ".agents" / "rules").rmdir()
    hook_file.unlink()
    hooks_dir.rmdir()
    (priv / ".agents").rmdir()
    (priv / ".agents").write_text("not a dir", encoding="utf-8")
    with pytest.raises(ValueError, match="regular file"):
        link_platform(priv, platform_root=plat_other)
    assert (priv / LOCAL_REPO_CONFIG_FILE).read_text(encoding="utf-8") == before_local_cfg

    (priv / ".agents").unlink()
    (priv / ".agents").symlink_to(tmp_path / "outside-agents", target_is_directory=True)
    with pytest.raises(ValueError, match="symlinked .agents"):
        link_platform(priv, platform_root=plat_other)
    assert (priv / LOCAL_REPO_CONFIG_FILE).read_text(encoding="utf-8") == before_local_cfg

