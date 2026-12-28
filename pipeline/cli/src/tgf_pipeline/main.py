"""Command-line interface entry point (`tgf-pipeline`)."""

from __future__ import annotations

import argparse
import json
import sys
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from tgf_pipeline.cli_closure_handlers import (
    CLOSURE_COMMANDS,
    dispatch_closure_command,
    register_closure_subparsers,
)
from tgf_pipeline.cli_handlers import (
    WORKFLOW_COMMANDS,
    dispatch_workflow_command,
    register_workflow_subparsers,
)
from tgf_pipeline.cli_intake_handlers import (
    INTAKE_COMMANDS,
    dispatch_intake_command,
    register_intake_subparsers,
)
from tgf_pipeline.cli_mod_handlers import (
    dispatch_init_private_repo,
    dispatch_link_platform,
    dispatch_list_mod_repos,
    dispatch_pack_mod,
    register_mod_subparsers,
)
from tgf_pipeline.gates import run_copyright_check
from tgf_pipeline.hashing import compute_app_hash, compute_prototype_hash, compute_spec_hash
from tgf_pipeline.mod_repo_registry import resolve_mod_repo_path
from tgf_pipeline.paths import GamePaths, resolve_repo_default_profile, resolve_repo_root
from tgf_pipeline.registry import (
    generate_game_uuid,
    is_uuid_game_id,
    list_local_games,
    register_local_game,
    registry_file_path,
    resolve_input_dir,
)
from tgf_pipeline.schemas import COMPLIANCE_PROFILES
from tgf_pipeline.state import (
    PipelineStateError,
    approve_gate1,
    approve_gate2,
    approve_gate3,
    init_state,
    inspect_status,
    reset_fix_loop,
)


def _add_common_flags(parser: argparse.ArgumentParser, *, is_root: bool) -> None:
    default_root: Any = None if is_root else argparse.SUPPRESS
    default_mod_repo: Any = None if is_root else argparse.SUPPRESS
    default_worktree: Any = None if is_root else argparse.SUPPRESS
    default_json: Any = False if is_root else argparse.SUPPRESS
    parser.add_argument(
        "--repo-root",
        type=Path,
        default=default_root,
        help="Explicit repository root containing pnpm-workspace.yaml and AGENTS.md",
    )
    parser.add_argument(
        "--mod-repo",
        default=default_mod_repo,
        help="Registered private mod repo alias or 'default' (mutually exclusive with --repo-root)",
    )
    parser.add_argument(
        "--worktree",
        default=default_worktree,
        help="Optional worktree slug under <mod-repo>/.worktrees/<slug> (requires --mod-repo)",
    )
    parser.add_argument(
        "--json",
        dest="as_json",
        action="store_true",
        default=default_json,
        help="Emit machine-readable JSON output",
    )


def _build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="tgf-pipeline",
        description="Deterministic CLI for Tabletop Game Factory five-stage pipeline.",
    )
    _add_common_flags(parser, is_root=True)
    subparsers = parser.add_subparsers(dest="command", required=True)

    p_init = subparsers.add_parser(
        "init",
        help="Initialize games/<id>/.pipeline-state.json (auto-generates UUID v4 if omitted)",
    )
    _add_common_flags(p_init, is_root=False)
    p_init.add_argument(
        "--game",
        default=None,
        help="Optional explicit gameId (omit to auto-generate a de-themed UUID v4)",
    )
    p_init.add_argument(
        "--input-dir",
        type=Path,
        default=None,
        help="Optional private input directory to map in data/pipeline/game-registry.local.json",
    )
    p_init.add_argument(
        "--alias",
        default=None,
        help="Optional local-only label stored in game-registry.local.json (never committed)",
    )
    p_init.add_argument(
        "--notes",
        default="",
        help="Optional local-only notes stored in game-registry.local.json (never committed)",
    )
    p_init.add_argument(
        "--profile",
        choices=COMPLIANCE_PROFILES,
        default=None,
        help="Compliance profile ('public-1a' default; 'private-mod' for private game repos)",
    )
    p_init.add_argument("--force", action="store_true", help="Overwrite existing state file")

    p_list_local = subparsers.add_parser(
        "list-local-games",
        help="List local private gameId <-> inputDir mappings in game-registry.local.json",
    )
    _add_common_flags(p_list_local, is_root=False)

    p_status = subparsers.add_parser("status", help="Inspect live pipeline state and lock validity")
    _add_common_flags(p_status, is_root=False)
    p_status.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")

    p_hash = subparsers.add_parser("hash", help="Compute cross-language deterministic hashes")
    _add_common_flags(p_hash, is_root=False)
    p_hash.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_hash.add_argument(
        "--target",
        choices=("spec", "prototype", "app", "all"),
        default="all",
        help="Which artifact hash to compute",
    )

    p_g1 = subparsers.add_parser("approve-gate1", help="Validate Phase A specs and lock Gate #1")
    _add_common_flags(p_g1, is_root=False)
    p_g1.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_g1.add_argument("--framework", required=True, help="Approved rendering technology stack")

    p_g2 = subparsers.add_parser("approve-gate2", help="Validate prototype and lock Gate #2")
    _add_common_flags(p_g2, is_root=False)
    p_g2.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_g2.add_argument(
        "--require-browser-playtest",
        action="store_true",
        help="Require verified data/pipeline/<gameId>/c1-browser-playtest.json before locking",
    )
    p_g2.add_argument(
        "--allow-manual-override",
        action="store_true",
        help="Bypass c1-browser-playtest.json check during explicit human Gate #2 sign-off",
    )

    p_g3 = subparsers.add_parser("approve-gate3", help="Sign off final playtest and lock Gate #3")
    _add_common_flags(p_g3, is_root=False)
    p_g3.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_g3.add_argument("--report", default=None, help="Optional playtest report reference path")

    p_reset = subparsers.add_parser(
        "reset-fix-loop", help="Reset circuit-breaker halt after review"
    )
    _add_common_flags(p_reset, is_root=False)
    p_reset.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_reset.add_argument("--reason", required=True, help="Manual justification for resetting halt")

    def _add_flags(p: argparse.ArgumentParser, is_root: bool) -> None:
        _add_common_flags(p, is_root=is_root)

    for register_fn in (
        register_workflow_subparsers,
        register_mod_subparsers,
        register_closure_subparsers,
        register_intake_subparsers,
    ):
        register_fn(subparsers, _add_flags)

    return parser


def _emit(payload: dict[str, Any], *, as_json: bool, plain_lines: Sequence[str]) -> None:
    if as_json:
        print(json.dumps(payload, indent=2, ensure_ascii=False))
    else:
        for line in plain_lines:
            print(line)


def _handle_hash(paths: GamePaths, target: str, *, as_json: bool) -> int:
    if target == "spec":
        digest = compute_spec_hash(paths.game_dir)
        _emit(
            {"gameId": paths.game_id, "target": "spec", "specHash": digest},
            as_json=as_json,
            plain_lines=[digest],
        )
        return 0
    if target == "prototype":
        digest = compute_prototype_hash(paths.game_dir)
        _emit(
            {"gameId": paths.game_id, "target": "prototype", "prototypeHash": digest},
            as_json=as_json,
            plain_lines=[digest],
        )
        return 0
    if target == "app":
        digest = compute_app_hash(paths.game_dir)
        _emit(
            {"gameId": paths.game_id, "target": "app", "appHash": digest},
            as_json=as_json,
            plain_lines=[digest],
        )
        return 0

    def _try_hash(fn: Any) -> str | None:
        try:
            return str(fn(paths.game_dir))
        except (FileNotFoundError, ValueError):
            return None

    spec_h = _try_hash(compute_spec_hash)
    proto_h = _try_hash(compute_prototype_hash)
    app_h = _try_hash(compute_app_hash)
    payload = {
        "gameId": paths.game_id,
        "target": "all",
        "specHash": spec_h,
        "prototypeHash": proto_h,
        "appHash": app_h,
    }
    _emit(
        payload,
        as_json=as_json,
        plain_lines=[
            f"specHash={spec_h or 'N/A'}",
            f"prototypeHash={proto_h or 'N/A'}",
            f"appHash={app_h or 'N/A'}",
        ],
    )
    return 0


def _resolve_cli_repo_root(args: argparse.Namespace) -> Path:
    repo_root_arg = getattr(args, "repo_root", None)
    mod_repo_arg = getattr(args, "mod_repo", None)
    worktree_arg = getattr(args, "worktree", None)
    if repo_root_arg is not None and mod_repo_arg is not None:
        raise ValueError("--repo-root and --mod-repo are mutually exclusive; specify only one.")
    if worktree_arg is not None and mod_repo_arg is None:
        raise ValueError("--worktree requires --mod-repo <alias|default>.")
    if mod_repo_arg is not None:
        return resolve_mod_repo_path(str(mod_repo_arg), worktree=worktree_arg)
    return resolve_repo_root(repo_root_arg)


def _reject_repo_targeting_flags(args: argparse.Namespace) -> None:
    if any(getattr(args, attr, None) is not None for attr in ("repo_root", "mod_repo", "worktree")):
        raise ValueError(
            f"`{args.command}` does not accept --repo-root, --mod-repo, or --worktree."
        )


def _dispatch(args: argparse.Namespace) -> int:
    as_json: bool = bool(args.as_json)

    if args.command == "list-mod-repos":
        _reject_repo_targeting_flags(args)
        return dispatch_list_mod_repos(
            args,
            lambda payload, is_json, lines: _emit(payload, as_json=is_json, plain_lines=lines),
        )

    if args.command == "init-private-repo":
        _reject_repo_targeting_flags(args)
        return dispatch_init_private_repo(
            args,
            lambda payload, is_json, lines: _emit(payload, as_json=is_json, plain_lines=lines),
        )

    if args.command in INTAKE_COMMANDS:
        return dispatch_intake_command(
            args,
            lambda payload, is_json, lines: _emit(payload, as_json=is_json, plain_lines=lines),
        )

    repo_root = _resolve_cli_repo_root(args)

    if args.command == "pack-mod":
        return dispatch_pack_mod(
            args,
            repo_root,
            lambda payload, is_json, lines: _emit(payload, as_json=is_json, plain_lines=lines),
        )

    if args.command == "link-platform":
        return dispatch_link_platform(
            args,
            repo_root,
            lambda payload, is_json, lines: _emit(payload, as_json=is_json, plain_lines=lines),
        )

    if args.command in CLOSURE_COMMANDS:
        return dispatch_closure_command(
            args,
            repo_root,
            lambda payload, is_json, lines: _emit(payload, as_json=is_json, plain_lines=lines),
        )

    if args.command in WORKFLOW_COMMANDS:
        return dispatch_workflow_command(
            args,
            repo_root,
            lambda payload, is_json, lines: _emit(payload, as_json=is_json, plain_lines=lines),
        )

    if args.command == "list-local-games":
        entries = list_local_games(repo_root)
        reg_path = registry_file_path(repo_root)
        payload = {
            "registryPath": reg_path.as_posix(),
            "count": len(entries),
            "games": entries,
        }
        plain_lines = [f"registry={reg_path.as_posix()} count={len(entries)}"] + [
            f"  {e['gameId']} -> {e['inputDir']}"
            + (f" ({e['localAlias']})" if e["localAlias"] else "")
            + f" [inputExists={e['inputDirExists']} stateExists={e['stateExists']}]"
            for e in entries
        ]
        _emit(payload, as_json=as_json, plain_lines=plain_lines)
        return 0

    if args.command == "init":
        if (args.alias is not None or args.notes) and args.input_dir is None:
            raise ValueError("--alias and --notes require --input-dir to register a local mapping")
        active_profile = args.profile or resolve_repo_default_profile(repo_root)
        if (
            active_profile == "public-1a"
            and args.input_dir is not None
            and args.game is not None
            and not is_uuid_game_id(args.game)
        ):
            raise ValueError(
                f"Profile 'public-1a' with --input-dir requires a de-themed RFC 4122 UUID v4 "
                f"gameId, got {args.game!r} (omit --game to auto-generate, or use "
                "'--profile private-mod' in a private game repository)"
            )
        game_id = args.game if args.game else generate_game_uuid()
        paths = GamePaths(repo_root, game_id)
        if args.input_dir is not None:
            resolved_input = resolve_input_dir(paths, args.input_dir)
            if not resolved_input.is_dir():
                raise FileNotFoundError(f"Private input directory not found: {resolved_input}")
        state = init_state(paths, force=args.force, profile=active_profile)
        payload = state.model_dump(mode="json")
        plain_lines = [
            f"Initialized {paths.state_file} (gameId={paths.game_id}, "
            f"profile={state.profile}, phase={state.phase})"
        ]
        if args.input_dir is not None:
            record = register_local_game(
                repo_root,
                paths.game_id,
                args.input_dir,
                local_alias=args.alias,
                notes=args.notes,
            )
            payload["localRegistry"] = record.model_dump(mode="json")
            plain_lines.append(
                f"Registered local mapping: {record.gameId} -> {record.inputDir}"
            )
        _emit(payload, as_json=as_json, plain_lines=plain_lines)
        return 0

    paths = GamePaths(repo_root, args.game)

    if args.command == "status":
        report = inspect_status(paths)
        _emit(
            report.model_dump(mode="json"),
            as_json=as_json,
            plain_lines=[
                f"game={report.gameId} stateExists={report.stateExists} "
                f"profile={report.profile} phase={report.phase}",
                f"gate1={report.gate1Approved} (specHashValid={report.specHashValid}) "
                f"gate2={report.gate2Approved} (prototypeHashValid={report.prototypeHashValid}) "
                f"gate3={report.gate3Approved}",
                f"openAmbiguities={report.openAmbiguitiesCount} halted={report.halted} "
                f"fixRound={report.fixLoopRound}/{report.fixLoopMaxRounds}",
                f"canEditRulesSrc={report.canEditRulesSrc} canEditAppSrc={report.canEditAppSrc}",
            ],
        )
        return 0

    if args.command == "hash":
        return _handle_hash(paths, args.target, as_json=as_json)

    if args.command == "approve-gate1":
        state = approve_gate1(
            paths,
            rendering_stack=args.framework,
            copyright_checker=lambda p: run_copyright_check(p.repo_root, game_id=p.game_id),
        )
        _emit(
            state.model_dump(mode="json"),
            as_json=as_json,
            plain_lines=[
                f"Approved Gate #1 for {paths.game_id}: phase={state.phase} "
                f"stack={state.renderingStack} specHash={state.gate1.specHash}"
            ],
        )
        return 0

    if args.command == "approve-gate2":
        state = approve_gate2(
            paths,
            require_browser_playtest=bool(args.require_browser_playtest),
            allow_manual_override=bool(args.allow_manual_override),
        )
        _emit(
            state.model_dump(mode="json"),
            as_json=as_json,
            plain_lines=[
                f"Approved Gate #2 for {paths.game_id}: phase={state.phase} "
                f"prototypeHash={state.gate2.prototypeHash}"
            ],
        )
        return 0

    if args.command == "approve-gate3":
        state = approve_gate3(paths, playtest_report_ref=args.report)
        _emit(
            state.model_dump(mode="json"),
            as_json=as_json,
            plain_lines=[f"Approved Gate #3 for {paths.game_id}: phase={state.phase}"],
        )
        return 0

    if args.command == "reset-fix-loop":
        state = reset_fix_loop(paths, reason=args.reason)
        _emit(
            state.model_dump(mode="json"),
            as_json=as_json,
            plain_lines=[f"Reset fix loop for {paths.game_id}: halted={state.fixLoop.halted}"],
        )
        return 0

    raise ValueError(f"Unsupported command: {args.command}")


def cli_main(argv: Sequence[str] | None = None) -> int:
    """Parse arguments and execute the requested pipeline subcommand."""
    parser = _build_parser()
    try:
        args = parser.parse_args(list(argv) if argv is not None else None)
    except SystemExit as exc:
        code = exc.code if isinstance(exc.code, int) else 1
        return code

    try:
        return _dispatch(args)
    except (ValueError, ValidationError, PipelineStateError, OSError, RuntimeError) as exc:
        if getattr(args, "as_json", False):
            print(json.dumps({"ok": False, "error": str(exc)}, ensure_ascii=False), file=sys.stderr)
        else:
            print(f"error: {exc}", file=sys.stderr)
        return 1


if __name__ == "__main__":
    raise SystemExit(cli_main())
