"""Zero-leftover task closure verification (`check-closure`).

Audits local Git working tree (including the parent main worktree when invoked from a
linked worktree), linked worktrees, non-main branches, and optional GitHub open PRs /
expected-closed Issues so no task can be declared done while leftovers remain.
"""

from __future__ import annotations

import json
import os
import subprocess
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

DEFAULT_MAIN_BRANCHES: frozenset[str] = frozenset({"main", "master"})
DEFAULT_CLOSURE_TIMEOUT_SECONDS = 20

ClosureExecutor = Callable[[list[str], Path], tuple[int, str]]


def _default_executor(cmd: list[str], cwd: Path) -> tuple[int, str]:
    env = {**os.environ, "GIT_TERMINAL_PROMPT": "0", "GH_PROMPT_DISABLED": "1"}
    try:
        proc = subprocess.run(
            cmd,
            cwd=cwd,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            check=False,
            timeout=DEFAULT_CLOSURE_TIMEOUT_SECONDS,
            env=env,
        )
        return proc.returncode, proc.stdout
    except subprocess.TimeoutExpired:
        return 124, f"Command timed out after {DEFAULT_CLOSURE_TIMEOUT_SECONDS}s: {' '.join(cmd)}"
    except OSError as exc:
        return 127, f"Failed to execute {' '.join(cmd)}: {exc}"


def _parse_worktrees_porcelain(output: str) -> list[dict[str, Any]]:
    entries: list[dict[str, Any]] = []
    current: dict[str, Any] | None = None
    for raw_line in output.splitlines():
        line = raw_line.strip()
        if not line:
            if current is not None:
                entries.append(current)
                current = None
            continue
        if line.startswith("worktree "):
            if current is not None:
                entries.append(current)
            wt_path = line[len("worktree ") :].strip()
            current = {
                "path": wt_path,
                "branch": None,
                "detached": False,
                "prunable": False,
            }
        elif current is not None:
            if line.startswith("branch "):
                ref = line[len("branch ") :].strip()
                prefix = "refs/heads/"
                current["branch"] = ref[len(prefix) :] if ref.startswith(prefix) else ref
            elif line == "detached":
                current["detached"] = True
            elif line.startswith("prunable"):
                current["prunable"] = True
    if current is not None:
        entries.append(current)
    return entries


def _normalize_allowed_worktrees(
    allow_worktrees: Sequence[str],
    main_wt: Path,
    target_root: Path,
) -> tuple[set[Path], set[str]]:
    resolved_paths: set[Path] = set()
    rel_names: set[str] = set()
    for raw in allow_worktrees:
        cleaned = raw.strip()
        if not cleaned:
            continue
        normalized_rel = cleaned.replace("\\", "/").rstrip("/")
        while normalized_rel.startswith("./"):
            normalized_rel = normalized_rel[2:]
        if "/" in normalized_rel:
            rel_names.add(normalized_rel)
        p = Path(cleaned).expanduser()
        if p.is_absolute():
            resolved_paths.add(p.resolve())
        else:
            resolved_paths.add((main_wt / p).resolve())
            resolved_paths.add((target_root / p).resolve())
    return resolved_paths, rel_names


def _is_worktree_allowed(
    wt_path: Path,
    main_wt: Path,
    allowed_paths: set[Path],
    allowed_rel_names: set[str],
) -> bool:
    resolved = wt_path.expanduser().resolve()
    if resolved in allowed_paths:
        return True
    try:
        rel = resolved.relative_to(main_wt).as_posix()
        if rel in allowed_rel_names:
            return True
    except ValueError:
        pass
    return False


def _audit_github_closure(
    target_root: Path,
    allowed_branch_set: set[str],
    expect_closed_issues: Sequence[int],
    run_cmd: ClosureExecutor,
    findings: list[dict[str, str]],
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    open_prs: list[dict[str, Any]] = []
    open_expected_issues: list[dict[str, Any]] = []

    rc_pr, out_pr = run_cmd(
        [
            "gh",
            "pr",
            "list",
            "--state",
            "open",
            "--limit",
            "200",
            "--json",
            "number,title,headRefName,url",
        ],
        target_root,
    )
    if rc_pr != 0:
        findings.append(
            {
                "check": "github-query-failed",
                "target": "gh pr list",
                "message": f"Failed to query GitHub open PRs (exit={rc_pr}): {out_pr.strip()}",
            }
        )
    else:
        try:
            raw_prs = json.loads(out_pr or "[]")
        except ValueError as exc:
            raw_prs = None
            findings.append(
                {
                    "check": "github-query-failed",
                    "target": "gh pr list",
                    "message": f"Invalid JSON from gh pr list: {exc}",
                }
            )
        if raw_prs is not None and not isinstance(raw_prs, list):
            findings.append(
                {
                    "check": "github-query-failed",
                    "target": "gh pr list",
                    "message": f"Expected JSON list from gh pr list, got {type(raw_prs).__name__}",
                }
            )
        elif isinstance(raw_prs, list):
            for pr in raw_prs:
                if not isinstance(pr, dict):
                    findings.append(
                        {
                            "check": "github-query-failed",
                            "target": "gh pr list",
                            "message": f"Unexpected PR item type: {type(pr).__name__}",
                        }
                    )
                    continue
                head_ref = str(pr.get("headRefName") or "")
                if head_ref and head_ref in allowed_branch_set:
                    continue
                open_prs.append(pr)
                findings.append(
                    {
                        "check": "open-pr",
                        "target": f"#{pr.get('number')}",
                        "message": (
                            f"Open PR #{pr.get('number')} ({head_ref}): {pr.get('title', '')}"
                        ),
                    }
                )

    for issue_no in expect_closed_issues:
        rc_iss, out_iss = run_cmd(
            ["gh", "issue", "view", str(issue_no), "--json", "number,state,title,url"],
            target_root,
        )
        if rc_iss != 0:
            findings.append(
                {
                    "check": "github-query-failed",
                    "target": f"issue #{issue_no}",
                    "message": (
                        f"Failed to query GitHub Issue #{issue_no} "
                        f"(exit={rc_iss}): {out_iss.strip()}"
                    ),
                }
            )
            continue
        try:
            iss = json.loads(out_iss)
        except ValueError as exc:
            findings.append(
                {
                    "check": "github-query-failed",
                    "target": f"issue #{issue_no}",
                    "message": f"Invalid JSON from gh issue view #{issue_no}: {exc}",
                }
            )
            continue
        if not isinstance(iss, dict):
            findings.append(
                {
                    "check": "github-query-failed",
                    "target": f"issue #{issue_no}",
                    "message": (
                        f"Expected JSON object from gh issue view #{issue_no}, "
                        f"got {type(iss).__name__}"
                    ),
                }
            )
            continue
        state_str = str(iss.get("state") or "").upper()
        if state_str != "CLOSED":
            open_expected_issues.append(iss)
            findings.append(
                {
                    "check": "open-expected-issue",
                    "target": f"#{issue_no}",
                    "message": (
                        f"Expected Issue #{issue_no} to be CLOSED, got {state_str}: "
                        f"{iss.get('title', '')}"
                    ),
                }
            )

    return open_prs, open_expected_issues


def check_repo_closure(
    repo_root: Path,
    *,
    allow_worktrees: Sequence[str] = (),
    allow_branches: Sequence[str] = (),
    check_github: bool = False,
    expect_closed_issues: Sequence[int] = (),
    executor: ClosureExecutor | None = None,
) -> dict[str, Any]:
    """Audit repository task closure cleanliness across Git worktrees, branches, PRs, and Issues."""
    if expect_closed_issues and not check_github:
        raise ValueError("--expect-closed-issue requires --check-github")
    for issue_no in expect_closed_issues:
        if isinstance(issue_no, bool) or not isinstance(issue_no, int) or issue_no <= 0:
            raise ValueError(f"--expect-closed-issue must be a positive integer, got {issue_no!r}")

    target_root = repo_root.expanduser().resolve()
    run_cmd = executor or _default_executor
    allowed_branch_set = {b.strip() for b in allow_branches if b.strip()}
    findings: list[dict[str, str]] = []

    # 1. Current HEAD branch & working tree status
    rc_head, out_head = run_cmd(["git", "rev-parse", "--abbrev-ref", "HEAD"], target_root)
    if rc_head != 0:
        raise RuntimeError(f"Not a valid Git repository at {target_root}: {out_head.strip()}")
    current_branch = out_head.strip()
    if current_branch not in DEFAULT_MAIN_BRANCHES and current_branch not in allowed_branch_set:
        findings.append(
            {
                "check": "non-main-head",
                "target": current_branch,
                "message": (
                    f"HEAD is on {current_branch!r} instead of main/master "
                    "(pass --allow-branch if this milestone is intentionally active)"
                ),
            }
        )

    rc_status, out_status = run_cmd(["git", "status", "--porcelain"], target_root)
    if rc_status != 0:
        raise RuntimeError(f"git status failed at {target_root}: {out_status.strip()}")
    dirty_files = [line for line in out_status.splitlines() if line.strip()]
    if dirty_files:
        findings.append(
            {
                "check": "dirty-worktree",
                "target": str(target_root),
                "message": f"Working tree has {len(dirty_files)} uncommitted/untracked path(s)",
            }
        )

    # 2. Linked worktrees audit (+ parent main worktree audit when invoked from inside a worktree)
    rc_wt, out_wt = run_cmd(["git", "worktree", "list", "--porcelain"], target_root)
    if rc_wt != 0:
        raise RuntimeError(f"git worktree list failed at {target_root}: {out_wt.strip()}")
    parsed_wts = _parse_worktrees_porcelain(out_wt)
    main_wt = Path(parsed_wts[0]["path"]).expanduser().resolve() if parsed_wts else target_root

    if target_root != main_wt and main_wt.is_dir():
        rc_mh, out_mh = run_cmd(["git", "rev-parse", "--abbrev-ref", "HEAD"], main_wt)
        if rc_mh != 0:
            findings.append(
                {
                    "check": "main-worktree-check-failed",
                    "target": str(main_wt),
                    "message": f"git rev-parse failed on primary worktree: {out_mh.strip()}",
                }
            )
        else:
            main_branch = out_mh.strip()
            if main_branch not in DEFAULT_MAIN_BRANCHES:
                findings.append(
                    {
                        "check": "main-worktree-non-main-head",
                        "target": str(main_wt),
                        "message": f"Primary worktree is on {main_branch!r} instead of main/master",
                    }
                )
        rc_ms, out_ms = run_cmd(["git", "status", "--porcelain"], main_wt)
        if rc_ms != 0:
            findings.append(
                {
                    "check": "main-worktree-check-failed",
                    "target": str(main_wt),
                    "message": f"git status failed on primary worktree: {out_ms.strip()}",
                }
            )
        else:
            main_dirty = [line for line in out_ms.splitlines() if line.strip()]
            if main_dirty:
                findings.append(
                    {
                        "check": "main-worktree-dirty",
                        "target": str(main_wt),
                        "message": (
                            f"Primary worktree has {len(main_dirty)} uncommitted/untracked path(s)"
                        ),
                    }
                )

    allowed_wt_paths, allowed_wt_rels = _normalize_allowed_worktrees(
        allow_worktrees, main_wt, target_root
    )
    lingering_worktrees: list[dict[str, Any]] = []
    for entry in parsed_wts[1:]:
        wt_path = Path(entry["path"]).expanduser().resolve()
        wt_branch = entry.get("branch")
        allowed_by_path = _is_worktree_allowed(
            wt_path, main_wt, allowed_wt_paths, allowed_wt_rels
        )
        allowed_by_branch = bool(wt_branch and wt_branch in allowed_branch_set)
        if entry.get("prunable") or (not allowed_by_path and not allowed_by_branch):
            lingering_worktrees.append(entry)
            findings.append(
                {
                    "check": "lingering-worktree",
                    "target": str(wt_path),
                    "message": (
                        f"Lingering linked worktree {wt_path} "
                        f"(branch={wt_branch or 'detached'}, prunable={entry['prunable']})"
                    ),
                }
            )

    # 3. Local branches audit
    rc_br, out_br = run_cmd(["git", "branch", "--format=%(refname:short)"], target_root)
    if rc_br != 0:
        raise RuntimeError(f"git branch failed at {target_root}: {out_br.strip()}")
    all_branches = [line.strip() for line in out_br.splitlines() if line.strip()]
    lingering_branches = [
        b for b in all_branches if b not in DEFAULT_MAIN_BRANCHES and b not in allowed_branch_set
    ]
    for branch in lingering_branches:
        findings.append(
            {
                "check": "lingering-branch",
                "target": branch,
                "message": f"Lingering local non-main branch: {branch}",
            }
        )

    # 4. Optional GitHub open PRs & expected-closed Issues audit
    open_prs: list[dict[str, Any]] = []
    open_expected_issues: list[dict[str, Any]] = []
    if check_github:
        open_prs, open_expected_issues = _audit_github_closure(
            target_root, allowed_branch_set, expect_closed_issues, run_cmd, findings
        )

    passed = len(findings) == 0
    summary = (
        f"Closure PASSED ({target_root.name}, branch={current_branch}, 0 leftovers)"
        if passed
        else f"Closure FAILED ({len(findings)} finding(s): "
        + ", ".join(sorted({f["check"] for f in findings}))
        + ")"
    )
    return {
        "passed": passed,
        "repoRoot": str(target_root),
        "mainWorktree": str(main_wt),
        "currentBranch": current_branch,
        "dirtyFiles": dirty_files,
        "lingeringWorktrees": lingering_worktrees,
        "lingeringBranches": lingering_branches,
        "openPrs": open_prs,
        "openExpectedIssues": open_expected_issues,
        "findings": findings,
        "summary": summary,
    }
