"""Subparser registration and dispatch for `check-closure` and `validate-browser-playtest`."""

from __future__ import annotations

import argparse
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from tgf_pipeline.closure import check_repo_closure
from tgf_pipeline.gates.browser_playtest import validate_browser_playtest
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.schemas.browser_playtest import DEFAULT_REQUIRED_ZERO_SCROLL_VIEWPORTS

AddCommonFlagsFn = Callable[[argparse.ArgumentParser, bool], None]
EmitFn = Callable[[dict[str, Any], bool, Sequence[str]], None]

CLOSURE_COMMANDS = frozenset({"check-closure", "validate-browser-playtest"})


def register_closure_subparsers(
    subparsers: argparse._SubParsersAction[argparse.ArgumentParser],
    add_common_flags: AddCommonFlagsFn,
) -> None:
    """Attach `check-closure` and `validate-browser-playtest` subcommands to the CLI parser."""
    p_close = subparsers.add_parser(
        "check-closure",
        help="Verify zero lingering worktrees, branches, dirty files, and optional GitHub state",
    )
    add_common_flags(p_close, False)
    p_close.add_argument(
        "--allow-worktree",
        dest="allow_worktrees",
        action="append",
        default=[],
        help="Active linked worktree path or slug explicitly allowed to remain (repeatable)",
    )
    p_close.add_argument(
        "--allow-branch",
        dest="allow_branches",
        action="append",
        default=[],
        help="Active non-main branch name explicitly allowed to remain (repeatable)",
    )
    p_close.add_argument(
        "--check-github",
        action="store_true",
        help="Also verify via `gh` that no unexpected open PRs (or expected-closed issues) linger",
    )
    p_close.add_argument(
        "--expect-closed-issue",
        dest="expect_closed_issues",
        type=int,
        action="append",
        default=[],
        help="GitHub issue number that must already be CLOSED when --check-github is enabled",
    )

    p_play = subparsers.add_parser(
        "validate-browser-playtest",
        help="Validate C1/C2 playtest JSON against live hash, tutorial & screenshot digests",
    )
    add_common_flags(p_play, False)
    p_play.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_play.add_argument(
        "--stage",
        choices=("C1", "C2"),
        default="C1",
        help="Pipeline stage to verify (default: C1)",
    )
    p_play.add_argument(
        "--report",
        type=Path,
        default=None,
        help="Optional explicit playtest report JSON path",
    )
    p_play.add_argument(
        "--require-viewport",
        dest="required_viewports",
        action="append",
        default=[],
        help="Required zero-scroll viewport string (defaults to 1440x900 and 1280x720)",
    )


def dispatch_closure_command(
    args: argparse.Namespace,
    repo_root: Path,
    emit: EmitFn,
) -> int:
    """Execute `check-closure` or `validate-browser-playtest`."""
    as_json = bool(args.as_json)

    if args.command == "check-closure":
        result = check_repo_closure(
            repo_root,
            allow_worktrees=tuple(args.allow_worktrees),
            allow_branches=tuple(args.allow_branches),
            check_github=bool(args.check_github),
            expect_closed_issues=tuple(args.expect_closed_issues),
        )
        lines = [result["summary"]] + [
            f"  [{f['check']}] {f['target']}: {f['message']}" for f in result["findings"]
        ]
        emit(result, as_json, lines)
        return 0 if result["passed"] else 1

    if args.command == "validate-browser-playtest":
        paths = GamePaths(repo_root, args.game)
        req_vps = (
            tuple(args.required_viewports)
            if args.required_viewports
            else DEFAULT_REQUIRED_ZERO_SCROLL_VIEWPORTS
        )
        raw_report: Path | None = args.report
        resolved_report: Path | None = None
        if raw_report is not None:
            expanded = raw_report.expanduser()
            resolved_report = (
                expanded if expanded.is_absolute() or expanded.exists() else (repo_root / expanded)
            )
        result = validate_browser_playtest(
            paths,
            stage=args.stage,
            report_path=resolved_report,
            required_viewports=req_vps,
        )
        lines = [
            f"browser-playtest game={paths.game_id} stage={args.stage} "
            f"passed={result['passed']} verdict={result['verdict']} "
            f"hashMatched={result['hashMatched']} "
            f"tutorialPassed={result['guidedTutorialPassed']}"
        ] + [f"  error: {err}" for err in result["errors"]]
        emit(result, as_json, lines)
        return 0 if result["passed"] else 1

    raise ValueError(f"Unsupported closure command: {args.command}")
