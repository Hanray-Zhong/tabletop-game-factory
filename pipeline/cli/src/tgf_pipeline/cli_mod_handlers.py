"""Subparser registration and dispatch for `pack-mod` and `init-private-repo` CLI commands."""

from __future__ import annotations

import argparse
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from tgf_pipeline.mod_repo_registry import list_registered_mod_repos
from tgf_pipeline.pack_mod import RENDERER_KINDS, pack_game_mod
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.platform_link import link_platform
from tgf_pipeline.private_repo import init_private_repo

AddCommonFlagsFn = Callable[[argparse.ArgumentParser, bool], None]
EmitFn = Callable[[dict[str, Any], bool, Sequence[str]], None]

MOD_COMMANDS = frozenset({"pack-mod", "init-private-repo", "link-platform", "list-mod-repos"})


def register_mod_subparsers(
    subparsers: argparse._SubParsersAction[argparse.ArgumentParser],
    add_common_flags: AddCommonFlagsFn,
) -> None:
    """Attach `pack-mod` and `init-private-repo` subcommands to the CLI parser."""
    p_pack = subparsers.add_parser(
        "pack-mod",
        help="Validate locks & compliance, bundle game layers, and verify output .tgm Mod archive",
    )
    add_common_flags(p_pack, False)
    p_pack.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_pack.add_argument("--version", default=None, help="SemVer version (defaults to rules pkg)")
    p_pack.add_argument(
        "--out",
        type=Path,
        default=None,
        help="Output .tgm path (defaults to data/mods/<gameId>-v<version>.tgm)",
    )
    p_pack.add_argument(
        "--prototype-only",
        action="store_true",
        help="Package C1 prototype-only .tgm (omits app.mjs and preview.mjs)",
    )
    p_pack.add_argument("--title", default=None, help="Display title override for mod-manifest")
    p_pack.add_argument("--subtitle", default=None, help="Subtitle override for mod-manifest")
    p_pack.add_argument("--player-range", default=None, help="Player range label override")
    p_pack.add_argument("--min-players", type=int, default=None, help="Explicit minPlayers integer")
    p_pack.add_argument("--max-players", type=int, default=None, help="Explicit maxPlayers integer")
    p_pack.add_argument(
        "--renderer-kind",
        choices=RENDERER_KINDS,
        default=None,
        help="Renderer kind override (defaults from renderingStack)",
    )
    p_pack.add_argument("--sdk-version", default=None, help="Platform SDK semver range override")
    p_pack.add_argument(
        "--platform-root",
        type=Path,
        default=None,
        help="Explicit tabletop-game-factory root containing scripts/pack-mod.mjs",
    )

    p_priv = subparsers.add_parser(
        "init-private-repo",
        help="Scaffold a standalone private-mod game Monorepo (.tgf-repo.json, AGENTS.md, scripts)",
    )
    add_common_flags(p_priv, False)
    p_priv.add_argument(
        "--target",
        type=Path,
        required=True,
        help="Target directory for the private-mod game Monorepo",
    )
    p_priv.add_argument(
        "--platform-root",
        type=Path,
        default=None,
        help="Optional local path to tabletop-game-factory for local .tgf-sdk/ linking",
    )
    p_priv.add_argument("--repo-name", default=None, help="Optional package name override")
    p_priv.add_argument(
        "--register-mod-repo",
        action="store_true",
        help="Also register the new repo in ~/.config/tabletop-game-factory/config.json modRepos",
    )
    p_priv.add_argument("--force", action="store_true", help="Overwrite existing scaffold files")

    p_link = subparsers.add_parser(
        "link-platform",
        help="Bind private repo/worktree to any local platform checkout via .tgf-repo.local.json, "
        ".tgf-sdk/, and .agents/{skills,rules}",
    )
    add_common_flags(p_link, False)
    p_link.add_argument(
        "--platform-root",
        type=Path,
        default=None,
        help="Path to tabletop-game-factory checkout (defaults to TGF_PLATFORM_ROOT/user config)",
    )
    p_link.add_argument(
        "--save-user-default",
        action="store_true",
        help="Also persist platformRoot to ~/.config/tabletop-game-factory/config.json",
    )
    p_link.add_argument(
        "--alias",
        default=None,
        help="Alias under user config modRepos (defaults to canonical repo directory name)",
    )
    p_link.add_argument(
        "--set-default-mod-repo",
        action="store_true",
        help="Set this private repo alias as defaultModRepo in user config",
    )
    p_link.add_argument(
        "--no-register-mod-repo",
        action="store_true",
        help="Skip registering this private repo in user config modRepos",
    )

    p_list_mods = subparsers.add_parser(
        "list-mod-repos",
        help="List private mod repos registered in ~/.config/tabletop-game-factory/config.json",
    )
    add_common_flags(p_list_mods, False)


def dispatch_init_private_repo(args: argparse.Namespace, emit: EmitFn) -> int:
    """Execute `init-private-repo` without requiring an existing workspace root."""
    result = init_private_repo(
        args.target,
        platform_root=args.platform_root,
        repo_name=args.repo_name,
        force=args.force,
        register_mod_repo=bool(args.register_mod_repo),
    )
    emit(
        result,
        bool(args.as_json),
        [
            f"Scaffolded private-mod repo {result['repoName']} at {result['targetDir']} "
            f"(created={len(result['createdFiles'])}, skipped={len(result['skippedFiles'])})"
        ],
    )
    return 0


def dispatch_pack_mod(args: argparse.Namespace, repo_root: Path, emit: EmitFn) -> int:
    """Execute `pack-mod` for a target game inside `repo_root`."""
    paths = GamePaths(repo_root, args.game)
    result = pack_game_mod(
        paths,
        version=args.version,
        out_path=args.out,
        prototype_only=bool(args.prototype_only),
        title=args.title,
        subtitle=args.subtitle,
        player_range=args.player_range,
        min_players=args.min_players,
        max_players=args.max_players,
        renderer_kind=args.renderer_kind,
        sdk_version=args.sdk_version,
        platform_root=args.platform_root,
    )
    emit(
        result,
        bool(args.as_json),
        [
            f"Packed {result['gameId']} v{result['version']} ({result['profile']}) -> "
            f"{result['outPath']} ({result['bytes']} bytes, "
            f"sha256={result['archiveSha256'][:16]}...)"
        ],
    )
    return 0


def dispatch_link_platform(args: argparse.Namespace, repo_root: Path, emit: EmitFn) -> int:
    """Execute `link-platform` inside a standalone private-mod repository or worktree."""
    if bool(args.no_register_mod_repo) and (
        args.alias is not None or bool(args.set_default_mod_repo)
    ):
        raise ValueError(
            "--no-register-mod-repo cannot be combined with --alias or --set-default-mod-repo"
        )
    result = link_platform(
        repo_root,
        platform_root=args.platform_root,
        save_user_default=bool(args.save_user_default),
        register_mod_repo=not bool(args.no_register_mod_repo),
        mod_repo_alias=args.alias,
        set_default_mod_repo=bool(args.set_default_mod_repo),
    )
    lines = [
        f"Linked {result['repoRoot']} -> {result['platformRoot']} "
        f"(sdkBuilt={result['sdkBuilt']})",
        f"  localConfig={result['localConfigPath']}",
    ]
    if result.get("agentLinks"):
        lines.append(f"  agentLinks={sorted(result['agentLinks'].keys())}")
    if result["registeredModRepoAlias"]:
        lines.append(
            f"  modRepo={result['registeredModRepoAlias']} -> {result['registeredModRepoPath']} "
            f"(default={result['defaultModRepo']})"
        )
    if result["userConfigPath"]:
        lines.append(f"  userConfig={result['userConfigPath']}")
    lines.append(f"  next: {result['nextHint']}")
    emit(result, bool(args.as_json), lines)
    return 0


def dispatch_list_mod_repos(args: argparse.Namespace, emit: EmitFn) -> int:
    """Execute `list-mod-repos` (read-only lookup from user config)."""
    result = list_registered_mod_repos()
    lines = [
        f"config={result['configPath']} (exists={result['configExists']}) "
        f"default={result['defaultModRepo'] or 'none'} count={result['count']}"
    ]
    for entry in result["modRepos"]:
        star = "*" if entry["isDefault"] else " "
        wt_suffix = f" worktrees={entry['worktrees']}" if entry["worktrees"] else ""
        lines.append(
            f" {star} {entry['alias']} -> {entry['path']} "
            f"[exists={entry['exists']} valid={entry['validPrivateRepo']}]{wt_suffix}"
        )
    emit(result, bool(args.as_json), lines)
    return 0
