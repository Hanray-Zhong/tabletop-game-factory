"""Tests for zero-leftover closure gate, C1 browser playtest validation, and private-mod C1 gate."""

from __future__ import annotations

import hashlib
import json
import subprocess
from pathlib import Path
from typing import Any

import pytest

from tgf_pipeline.closure import check_repo_closure
from tgf_pipeline.gates.browser_playtest import (
    default_playtest_report_path,
    validate_browser_playtest,
)
from tgf_pipeline.gates.runner import build_stage_commands, run_stage_gate
from tgf_pipeline.hashing import compute_prototype_hash
from tgf_pipeline.main import cli_main
from tgf_pipeline.paths import GamePaths, resolve_platform_root_from_repo
from tgf_pipeline.private_repo import init_private_repo
from tgf_pipeline.state import GateApprovalError, approve_gate1, approve_gate2, init_state

WORKTREE_ROOT = Path(__file__).resolve().parents[3]


def _run_json(capsys: pytest.CaptureFixture[str], argv: list[str]) -> tuple[int, dict[str, Any]]:
    rc = cli_main([*argv, "--json"])
    captured = capsys.readouterr()
    raw = captured.out.strip() or captured.err.strip()
    return rc, json.loads(raw)


def _git(cwd: Path, *args: str) -> str:
    proc = subprocess.run(
        ["git", *args],
        cwd=cwd,
        capture_output=True,
        text=True,
        check=True,
    )
    return proc.stdout.strip()


def _init_git_repo(repo_dir: Path) -> None:
    repo_dir.mkdir(parents=True, exist_ok=True)
    (repo_dir / "pnpm-workspace.yaml").write_text("packages:\n  - games/*/*\n", encoding="utf-8")
    (repo_dir / "AGENTS.md").write_text("# Test Repo\n", encoding="utf-8")
    (repo_dir / ".gitignore").write_text(".worktrees/\ndata/\ninputs/\n", encoding="utf-8")
    _git(repo_dir, "init", "-q", "-b", "main")
    _git(repo_dir, "config", "user.email", "tester@example.com")
    _git(repo_dir, "config", "user.name", "Tester")
    _git(repo_dir, "add", "pnpm-workspace.yaml", "AGENTS.md", ".gitignore")
    _git(repo_dir, "commit", "-q", "-m", "chore: initial commit")


def _write_min_private_specs(paths: GamePaths) -> None:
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
                        "titleTemplate": "基础行动",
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
                        "headingTemplate": "回合",
                        "summaryTemplate": "摸牌并出牌。",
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
                "defaultStrings": {"GAME_TITLE": "合成私有对局", "CARD_01": "基础牌"},
                "slots": [
                    {
                        "slotId": "CARD_01",
                        "assetType": "card",
                        "aspectRatio": 0.714,
                        "allowedRenderModes": ["artwork-only", "full-card"],
                        "placeholder": {
                            "label": "基础牌",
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


def _sha256_bytes(data: bytes) -> str:
    return f"sha256:{hashlib.sha256(data).hexdigest()}"


def test_check_closure_detects_dirty_worktree_branch_and_github_leftovers(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    repo = tmp_path / "closure-repo"
    _init_git_repo(repo)

    # 1. Clean repo on main passes via CLI
    rc, clean = _run_json(capsys, ["--repo-root", str(repo), "check-closure"])
    assert rc == 0
    assert clean["passed"] is True
    assert clean["lingeringWorktrees"] == []
    assert clean["lingeringBranches"] == []

    # 2. Dirty working tree fails
    dirty_file = repo / "untracked.txt"
    dirty_file.write_text("oops\n", encoding="utf-8")
    rc, dirty = _run_json(capsys, ["--repo-root", str(repo), "check-closure"])
    assert rc == 1
    assert any(f["check"] == "dirty-worktree" for f in dirty["findings"])
    dirty_file.unlink()

    # 3. Lingering linked worktree + non-main branch fail unless explicitly whitelisted
    wt_dir = repo / ".worktrees" / "feat-pending-gate2"
    _git(repo, "worktree", "add", "-q", str(wt_dir), "-b", "feat/pending-gate2", "main")
    rc, lingering = _run_json(capsys, ["--repo-root", str(repo), "check-closure"])
    assert rc == 1
    checks = {f["check"] for f in lingering["findings"]}
    assert "lingering-worktree" in checks
    assert "lingering-branch" in checks

    # Whitelisting the active milestone worktree + branch passes cleanly
    rc, allowed = _run_json(
        capsys,
        [
            "--repo-root",
            str(repo),
            "check-closure",
            "--allow-worktree",
            ".worktrees/feat-pending-gate2",
            "--allow-branch",
            "feat/pending-gate2",
        ],
    )
    assert rc == 0
    assert allowed["passed"] is True

    # Removing worktree & branch restores strict 0-leftover PASS
    _git(repo, "worktree", "remove", str(wt_dir))
    _git(repo, "branch", "-d", "feat/pending-gate2")
    assert check_repo_closure(repo)["passed"] is True

    # 4. Mocked GitHub open PR, open expected-closed Issue, and gh error fail-closed
    def fake_gh_executor(cmd: list[str], cwd: Path) -> tuple[int, str]:
        if cmd[:3] == ["gh", "pr", "list"]:
            return 0, json.dumps(
                [{"number": 99, "title": "Stale PR", "headRefName": "feat/stale", "url": "u"}]
            )
        if cmd[:3] == ["gh", "issue", "view"] and cmd[3] == "24":
            return 0, json.dumps({"number": 24, "state": "OPEN", "title": "Open issue", "url": "u"})
        proc = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, check=False)
        return proc.returncode, proc.stdout

    gh_fail = check_repo_closure(
        repo,
        check_github=True,
        expect_closed_issues=(24,),
        executor=fake_gh_executor,
    )
    assert gh_fail["passed"] is False
    gh_checks = {f["check"] for f in gh_fail["findings"]}
    assert "open-pr" in gh_checks
    assert "open-expected-issue" in gh_checks

    # Closed issue + whitelisted open PR head branch passes
    def fake_gh_clean(cmd: list[str], cwd: Path) -> tuple[int, str]:
        if cmd[:3] == ["gh", "pr", "list"]:
            return 0, json.dumps(
                [{"number": 100, "title": "Active PR", "headRefName": "feat/active", "url": "u"}]
            )
        if cmd[:3] == ["gh", "issue", "view"] and cmd[3] == "24":
            return 0, json.dumps({"number": 24, "state": "CLOSED", "title": "Done", "url": "u"})
        proc = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, check=False)
        return proc.returncode, proc.stdout

    gh_ok = check_repo_closure(
        repo,
        allow_branches=("feat/active",),
        check_github=True,
        expect_closed_issues=(24,),
        executor=fake_gh_clean,
    )
    assert gh_ok["passed"] is True

    # Failed gh CLI call fails closed (never silently passes)
    def fake_gh_error(cmd: list[str], cwd: Path) -> tuple[int, str]:
        if cmd[0] == "gh":
            return 1, "auth error"
        proc = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, check=False)
        return proc.returncode, proc.stdout

    gh_err = check_repo_closure(repo, check_github=True, executor=fake_gh_error)
    assert gh_err["passed"] is False
    assert any(f["check"] == "github-query-failed" for f in gh_err["findings"])


def test_browser_playtest_evidence_binding_and_approve_gate2_enforcement(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    priv_repo = tmp_path / "priv-playtest"
    init_private_repo(priv_repo, platform_root=WORKTREE_ROOT)
    paths = GamePaths(priv_repo, "meadow-trial")
    init_state(paths, profile="private-mod")
    _write_min_private_specs(paths)
    approve_gate1(paths, rendering_stack="html-spatial-dom")

    paths.prototype_src_dir.mkdir(parents=True, exist_ok=True)
    (paths.prototype_src_dir / "index.ts").write_text("export const proto = 1;\n", encoding="utf-8")

    # --require-browser-playtest refuses Gate #2 when c1-browser-playtest.json is absent
    with pytest.raises(GateApprovalError, match="browser playtest"):
        approve_gate2(paths, require_browser_playtest=True)

    # Create real screenshot evidence and bound c1-browser-playtest.json
    shots_dir = paths.work_dir / "c1-screenshots"
    shots_dir.mkdir(parents=True, exist_ok=True)
    shot_bytes = b"\x89PNG\r\n\x1a\nfake-playtest-evidence"
    shot_file = shots_dir / "12-tutorial-spotlight.png"
    shot_file.write_bytes(shot_bytes)

    report_path = default_playtest_report_path(paths, "C1")
    valid_payload = {
        "schemaVersion": 1,
        "gameId": "meadow-trial",
        "stage": "C1",
        "artifactHash": compute_prototype_hash(paths.game_dir),
        "testedAt": "2026-12-22T09:00:00Z",
        "channel": "browser",
        "verdict": "PASS",
        "guidedTutorialPassed": True,
        "tutorialStepsVerified": 15,
        "zeroScrollViewports": ["1440x900", "1280x720"],
        "consoleErrors": 0,
        "failedNetworkRequests": 0,
        "screenshots": [
            {
                "label": "12-tutorial-spotlight",
                "path": "data/pipeline/meadow-trial/c1-screenshots/12-tutorial-spotlight.png",
                "sha256": _sha256_bytes(shot_bytes),
                "viewport": "1440x900",
            }
        ],
        "findings": [],
        "summary": "15 步交互式教程与双视口零滚动实机闭环通过",
    }
    report_path.write_text(json.dumps(valid_payload, indent=2, ensure_ascii=False) + "\n")

    rc, val_ok = _run_json(
        capsys,
        ["--repo-root", str(priv_repo), "validate-browser-playtest", "--game", "meadow-trial"],
    )
    assert rc == 0
    assert val_ok["passed"] is True
    assert val_ok["hashMatched"] is True
    assert val_ok["guidedTutorialPassed"] is True

    # Tampered screenshot bytes on disk -> rejected
    shot_file.write_bytes(b"\x89PNG\r\n\x1a\ntampered")
    tampered = validate_browser_playtest(paths, stage="C1")
    assert tampered["passed"] is False
    assert any("sha256 mismatch" in err for err in tampered["errors"])
    shot_file.write_bytes(shot_bytes)

    # Editing prototype/src invalidates prototypeHash -> approve_gate2 automatically refuses!
    (paths.prototype_src_dir / "index.ts").write_text("export const proto = 2;\n", encoding="utf-8")
    with pytest.raises(GateApprovalError, match="prototypeHash"):
        approve_gate2(paths)

    # Manual override allows explicit human bypass
    overridden = approve_gate2(paths, allow_manual_override=True)
    assert overridden.gate2.approved is True

    # Refresh artifactHash to match v2 -> strict CLI approve-gate2 --require-browser-playtest passes
    valid_payload["artifactHash"] = compute_prototype_hash(paths.game_dir)
    report_path.write_text(json.dumps(valid_payload, indent=2, ensure_ascii=False) + "\n")
    rc, g2_out = _run_json(
        capsys,
        [
            "--repo-root",
            str(priv_repo),
            "approve-gate2",
            "--game",
            "meadow-trial",
            "--require-browser-playtest",
        ],
    )
    assert rc == 0
    assert g2_out["gate2"]["approved"] is True


def test_private_mod_c1_gate_resolves_platform_root_and_wires_pack_e2e_and_screenshots(
    tmp_path: Path,
) -> None:
    priv_repo = tmp_path / "priv-c1-gate"
    init_private_repo(priv_repo, platform_root=WORKTREE_ROOT)

    # Also verify worktree nested under `<priv>/.worktrees/<slug>` resolves platformRoot!
    wt_root = priv_repo / ".worktrees" / "feat-demo"
    wt_root.mkdir(parents=True)
    (wt_root / "pnpm-workspace.yaml").write_text("packages:\n  - games/*/*\n", encoding="utf-8")
    (wt_root / "AGENTS.md").write_text("# Worktree\n", encoding="utf-8")
    (wt_root / ".gitignore").write_text(
        "inputs/\ndata/\n.worktrees/\n*.local.*\n*.sqlite\n.venv/\n*.tgp\n*.tgm\n",
        encoding="utf-8",
    )
    # Test fallback when .tgf-repo.json only has sdkSpecifiers (like existing private repos)
    (wt_root / ".tgf-repo.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "defaultProfile": "private-mod",
                "sdkSpecifiers": {
                    "@factory/core": json.loads(
                        (priv_repo / ".tgf-repo.json").read_text(encoding="utf-8")
                    )["sdkSpecifiers"]["@factory/core"]
                },
            }
        )
        + "\n",
        encoding="utf-8",
    )
    assert resolve_platform_root_from_repo(wt_root) == WORKTREE_ROOT.resolve()

    paths = GamePaths(wt_root, "forest-trial")
    init_state(paths, profile="private-mod")
    _write_min_private_specs(paths)
    approve_gate1(paths, rendering_stack="html-spatial-dom")
    paths.prototype_src_dir.mkdir(parents=True, exist_ok=True)
    (paths.prototype_src_dir / "index.ts").write_text("export const p = 1;\n", encoding="utf-8")

    # 1. Generic platform verify-mod-c1-e2e.mjs is selected by default
    specs_generic = build_stage_commands(paths, "C1", profile="private-mod")
    names_generic = [s.name for s in specs_generic]
    assert "c1-pack-mod" in names_generic
    assert "c1-mod-e2e" in names_generic
    pack_cmd_generic = next(s.command for s in specs_generic if s.name == "c1-pack-mod")
    e2e_cmd_generic = next(s.command for s in specs_generic if s.name == "c1-mod-e2e")
    expected_gate_tgm = str(paths.work_dir / "c1-gate-prototype.tgm")
    assert "--out" in pack_cmd_generic and expected_gate_tgm in pack_cmd_generic
    assert "--tgm" in e2e_cmd_generic and expected_gate_tgm in e2e_cmd_generic
    assert any("verify-mod-c1-e2e.mjs" in arg for arg in e2e_cmd_generic)

    # 2. Game-specific prototype/scripts/verify-c1-e2e.mjs takes precedence when present
    custom_script = paths.prototype_dir / "scripts" / "verify-c1-e2e.mjs"
    custom_script.parent.mkdir(parents=True, exist_ok=True)
    custom_script.write_text("// custom e2e\n", encoding="utf-8")
    specs_custom = build_stage_commands(paths, "C1", profile="private-mod")
    e2e_cmd_custom = next(s.command for s in specs_custom if s.name == "c1-mod-e2e")
    assert "games/forest-trial/prototype/scripts/verify-c1-e2e.mjs" in e2e_cmd_custom

    # 3. skip_e2e=True omits pack-mod and mod-e2e
    specs_skip = build_stage_commands(paths, "C1", profile="private-mod", skip_e2e=True)
    assert "c1-pack-mod" not in [s.name for s in specs_skip]
    assert "c1-mod-e2e" not in [s.name for s in specs_skip]

    # 4. run_stage_gate requires >= 4 non-empty screenshots under c1-screenshots/
    res_missing_shots = run_stage_gate(
        paths, "C1", executor=lambda _cmd, _cwd: (0, "ok"), skip_visual=False
    )
    assert res_missing_shots["passed"] is False
    assert any(
        c["name"] == "c1-screenshots" and not c["passed"] for c in res_missing_shots["checks"]
    )

    shots_dir = paths.work_dir / "c1-screenshots"
    shots_dir.mkdir(parents=True, exist_ok=True)
    for idx in range(1, 5):
        (shots_dir / f"0{idx}-shot.png").write_bytes(b"\x89PNG\r\n\x1a\ndata")

    res_ok = run_stage_gate(
        paths, "C1", executor=lambda _cmd, _cwd: (0, "ok"), skip_visual=False
    )
    assert res_ok["passed"] is True
    assert any(c["name"] == "c1-screenshots" and c["passed"] for c in res_ok["checks"])

    # 5. c1-pack-mod failure short-circuits c1-mod-e2e cleanly
    invoked: list[list[str]] = []

    def fail_pack(cmd: list[str], _cwd: Path) -> tuple[int, str]:
        invoked.append(cmd)
        if "pack-mod" in cmd:
            return 1, "pack-mod failed"
        return 0, "ok"

    res_pack_fail = run_stage_gate(paths, "C1", executor=fail_pack, skip_visual=False)
    assert res_pack_fail["passed"] is False
    e2e_chk = next(c for c in res_pack_fail["checks"] if c["name"] == "c1-mod-e2e")
    assert e2e_chk["skipped"] is True
    assert not any("verify-c1-e2e.mjs" in " ".join(c) for c in invoked)

    # 6. c1-mod-e2e failure skips c1-screenshots so partial screenshot count cannot jitter hash
    res_e2e_fail = run_stage_gate(
        paths,
        "C1",
        executor=lambda cmd, _cwd: (
            (1, "e2e failed") if "verify-c1-e2e.mjs" in " ".join(cmd) else (0, "ok")
        ),
        skip_visual=False,
    )
    assert res_e2e_fail["passed"] is False
    assert not any(c["name"] == "c1-screenshots" for c in res_e2e_fail["checks"])

    # 7. Symlinked custom verify-c1-e2e.mjs MUST be rejected fail-closed
    outside_script = tmp_path / "evil.mjs"
    outside_script.write_text("process.exit(0);\n", encoding="utf-8")
    custom_script.unlink()
    custom_script.symlink_to(outside_script)
    with pytest.raises(ValueError, match="symlinked"):
        build_stage_commands(paths, "C1", profile="private-mod")


def test_adversarial_closure_and_playtest_hardening(tmp_path: Path) -> None:
    # 1. Closure run from inside a linked worktree MUST still catch dirty main worktree
    repo = tmp_path / "adv-closure"
    _init_git_repo(repo)
    wt_dir = repo / ".worktrees" / "feat-active"
    _git(repo, "worktree", "add", "-q", str(wt_dir), "-b", "feat/active", "main")
    dirty_main = repo / "dirty-on-main.txt"
    dirty_main.write_text("leftover\n", encoding="utf-8")
    wt_res = check_repo_closure(
        wt_dir,
        allow_worktrees=(".worktrees/feat-active",),
        allow_branches=("feat/active",),
    )
    assert wt_res["passed"] is False
    assert any(f["check"] == "main-worktree-dirty" for f in wt_res["findings"])
    dirty_main.unlink()

    # Bare basename in --allow-worktree MUST NOT match linked worktree
    basename_res = check_repo_closure(repo, allow_worktrees=("feat-active",))
    assert basename_res["passed"] is False
    assert any(f["check"] == "lingering-worktree" for f in basename_res["findings"])

    # --expect-closed-issue without --check-github or negative issue MUST fail closed
    with pytest.raises(ValueError, match="requires --check-github"):
        check_repo_closure(repo, expect_closed_issues=(24,))
    with pytest.raises(ValueError, match="positive integer"):
        check_repo_closure(repo, check_github=True, expect_closed_issues=(-1,))

    # Non-list gh pr list / non-dict gh issue view MUST fail closed without crashing
    def malformed_gh(cmd: list[str], cwd: Path) -> tuple[int, str]:
        if cmd[:3] == ["gh", "pr", "list"]:
            return 0, "{}"
        if cmd[:3] == ["gh", "issue", "view"]:
            return 0, "[]"
        proc = subprocess.run(cmd, cwd=cwd, capture_output=True, text=True, check=False)
        return proc.returncode, proc.stdout

    malformed = check_repo_closure(
        repo,
        allow_worktrees=(".worktrees/feat-active",),
        allow_branches=("feat/active",),
        check_github=True,
        expect_closed_issues=(24,),
        executor=malformed_gh,
    )
    assert malformed["passed"] is False
    assert sum(1 for f in malformed["findings"] if f["check"] == "github-query-failed") == 2

    # 2. BrowserPlaytestReport symlink report, absolute screenshot, 0-step tutorial & flag conflict
    priv_repo = tmp_path / "adv-playtest"
    init_private_repo(priv_repo, platform_root=WORKTREE_ROOT)
    paths = GamePaths(priv_repo, "adv-game")
    init_state(paths, profile="private-mod")
    _write_min_private_specs(paths)
    approve_gate1(paths, rendering_stack="html-spatial-dom")
    paths.prototype_src_dir.mkdir(parents=True, exist_ok=True)
    (paths.prototype_src_dir / "index.ts").write_text("export const p = 1;\n", encoding="utf-8")

    # Symlinked explicit --report rejected BEFORE resolve()
    real_rep = tmp_path / "real-report.json"
    real_rep.write_text("{}", encoding="utf-8")
    sym_rep = tmp_path / "sym-report.json"
    sym_rep.symlink_to(real_rep)
    sym_res = validate_browser_playtest(paths, stage="C1", report_path=sym_rep)
    assert sym_res["passed"] is False
    assert any("symlinked" in e for e in sym_res["errors"])

    # Absolute & traversal screenshot paths rejected
    bad_shot = tmp_path / "outside.png"
    bad_shot.write_bytes(b"\x89PNG\r\n\x1a\nout")
    rep_file = default_playtest_report_path(paths, "C1")
    rep_file.parent.mkdir(parents=True, exist_ok=True)
    rep_file.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "gameId": "adv-game",
                "stage": "C1",
                "artifactHash": compute_prototype_hash(paths.game_dir),
                "testedAt": "2026-12-22T09:00:00Z",
                "channel": "browser",
                "verdict": "PASS",
                "guidedTutorialPassed": True,
                "tutorialStepsVerified": 1,
                "zeroScrollViewports": ["1440x900", "1280x720"],
                "consoleErrors": 0,
                "failedNetworkRequests": 0,
                "screenshots": [
                    {
                        "label": "escape",
                        "path": str(bad_shot),
                        "sha256": _sha256_bytes(b"\x89PNG\r\n\x1a\nout"),
                    }
                ],
            }
        )
        + "\n",
        encoding="utf-8",
    )
    abs_res = validate_browser_playtest(paths, stage="C1")
    assert abs_res["passed"] is False
    assert any("repo-relative" in e for e in abs_res["errors"])

    # tutorialStepsVerified=0 with guidedTutorialPassed=True rejected by schema
    rep_file.write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "gameId": "adv-game",
                "stage": "C1",
                "artifactHash": compute_prototype_hash(paths.game_dir),
                "testedAt": "2026-12-22T09:00:00Z",
                "channel": "browser",
                "verdict": "PASS",
                "guidedTutorialPassed": True,
                "tutorialStepsVerified": 0,
                "zeroScrollViewports": ["1440x900", "1280x720"],
                "consoleErrors": 0,
                "failedNetworkRequests": 0,
                "screenshots": [
                    {"label": "s", "path": "x.png", "sha256": _sha256_bytes(b"a")}
                ],
            }
        )
        + "\n",
        encoding="utf-8",
    )
    zero_step_res = validate_browser_playtest(paths, stage="C1")
    assert zero_step_res["passed"] is False
    assert any("tutorialStepsVerified" in e for e in zero_step_res["errors"])

    # Broken symlink at default c1-browser-playtest.json MUST block approve_gate2
    rep_file.unlink()
    rep_file.symlink_to(tmp_path / "does-not-exist.json")
    with pytest.raises(GateApprovalError, match="symlinked"):
        approve_gate2(paths)

    # Conflicting flags MUST raise ValueError
    with pytest.raises(ValueError, match="Cannot combine"):
        approve_gate2(paths, require_browser_playtest=True, allow_manual_override=True)
