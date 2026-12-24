"""User-level registry mapping private mod repository aliases to local paths.

Stored strictly outside Git repositories at `~/.config/tabletop-game-factory/config.json`
(overridable via `TGF_USER_CONFIG_PATH`), enabling workflows driven from the public platform
repository (`factory`) to discover and target private mod repositories with zero hardcoded paths.
"""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from tgf_pipeline.paths import (
    REPO_MARKERS,
    is_public_platform_repo,
    parent_main_repo_root,
    user_config_file_path,
)
from tgf_pipeline.schemas.state import utc_now_iso
from tgf_pipeline.state.store import atomic_write_text

MOD_REPO_ALIAS_RE = re.compile(r"\A[a-z0-9][a-z0-9._-]{0,62}\Z")
WORKTREE_SLUG_RE = re.compile(r"\A[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\Z")
RESERVED_MOD_REPO_ALIASES = frozenset({"default", ".", ".."})
_SYSTEM_SYMLINK_DIRS = frozenset({Path("/var"), Path("/tmp"), Path("/etc")})


def validate_mod_repo_alias(alias: str) -> str:
    """Validate an explicit private mod repository alias (strict lowercase slug)."""
    if not isinstance(alias, str):
        raise ValueError(f"Mod repository alias must be a string, got {type(alias).__name__}")
    cleaned = alias.strip()
    if not cleaned:
        raise ValueError("Mod repository alias must not be empty")
    if cleaned in RESERVED_MOD_REPO_ALIASES:
        raise ValueError(f"Mod repository alias {cleaned!r} is reserved")
    if "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        raise ValueError(f"Mod repository alias must not contain path separators: {cleaned!r}")
    if not MOD_REPO_ALIAS_RE.fullmatch(cleaned):
        raise ValueError(
            f"Invalid mod repository alias {cleaned!r}: "
            "expected lowercase [a-z0-9][a-z0-9._-]{0,62}"
        )
    return cleaned


def validate_worktree_slug(slug: str) -> str:
    """Validate a `.worktrees/<slug>` directory name (no traversal, empty, or separators)."""
    if not isinstance(slug, str):
        raise ValueError(f"Worktree slug must be a string, got {type(slug).__name__}")
    cleaned = slug.strip()
    if not cleaned or cleaned in (".", ".."):
        raise ValueError(f"Invalid worktree slug: {slug!r}")
    if "/" in cleaned or "\\" in cleaned or ".." in cleaned:
        raise ValueError(f"Worktree slug must not contain path separators or '..': {slug!r}")
    if not WORKTREE_SLUG_RE.fullmatch(cleaned):
        raise ValueError(f"Invalid worktree slug {cleaned!r}")
    return cleaned


def derive_mod_repo_alias(repo_root: Path) -> str:
    """Derive a valid lowercase alias from a repository directory name."""
    raw = re.sub(r"[^a-z0-9._-]+", "-", repo_root.name.lower()).strip("._-")
    if not raw or raw in RESERVED_MOD_REPO_ALIASES or ".." in raw:
        return "private-mod-repo"
    return validate_mod_repo_alias(raw[:63])


def precheck_user_config_path(cfg_path: Path) -> None:
    """Fail closed if user config file, its parent, or grandparent dir is a symlink."""
    if cfg_path.is_symlink():
        raise ValueError(f"Refusing symlinked user config file: {cfg_path}")
    for anc in (cfg_path.parent, cfg_path.parent.parent):
        if anc == anc.parent or anc in _SYSTEM_SYMLINK_DIRS:
            continue
        if anc.is_symlink():
            raise ValueError(f"Refusing user config inside symlinked directory: {anc}")


def _validate_registered_repo_path_str(raw_path: str, alias: str) -> Path:
    cleaned = raw_path.strip()
    if not cleaned:
        raise ValueError(f"Registered mod repository {alias!r} has an empty path")
    candidate = Path(cleaned).expanduser()
    if not candidate.is_absolute():
        raise ValueError(
            f"Registered mod repository {alias!r} must use an absolute path, got {raw_path!r}"
        )
    if candidate.is_symlink():
        raise ValueError(f"Refusing symlinked mod repository path for {alias!r}: {candidate}")
    return candidate


def read_user_config(cfg_path: Path | None = None) -> dict[str, Any]:
    """Read and validate `~/.config/tabletop-game-factory/config.json` (empty dict if absent)."""
    target = (cfg_path or user_config_file_path()).expanduser()
    precheck_user_config_path(target)
    if not target.exists():
        return {}
    if not target.is_file():
        raise ValueError(f"Expected regular file at user config path: {target}")
    try:
        parsed = json.loads(target.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError(f"Corrupt user config JSON at {target}: {exc}") from exc
    if not isinstance(parsed, dict):
        raise ValueError(f"Expected JSON object in user config at {target}")
    raw_repos = parsed.get("modRepos")
    if raw_repos is not None and (
        not isinstance(raw_repos, dict)
        or not all(isinstance(k, str) and isinstance(v, str) for k, v in raw_repos.items())
    ):
        raise ValueError(f"Invalid `modRepos` mapping in user config at {target}")
    return parsed


def _is_valid_repo_dir(candidate: Path) -> bool:
    return candidate.is_dir() and all((candidate / marker).is_file() for marker in REPO_MARKERS)


def _discover_worktree_slugs(repo_root: Path) -> list[str]:
    wt_parent = repo_root / ".worktrees"
    if wt_parent.is_symlink() or not wt_parent.is_dir():
        return []
    slugs: list[str] = []
    for item in sorted(wt_parent.iterdir(), key=lambda p: p.name):
        if item.is_symlink() or not item.is_dir():
            continue
        if _is_valid_repo_dir(item) and not is_public_platform_repo(item):
            slugs.append(item.name)
    return slugs


def canonical_private_repo_root(repo_root: Path) -> Path:
    """Resolve `repo_root` and lift `<main>/.worktrees/<slug>` to `<main>`."""
    resolved = repo_root.expanduser().resolve()
    main_root = parent_main_repo_root(resolved)
    return main_root.resolve() if main_root is not None else resolved


def register_mod_repo_in_user_config(
    *,
    repo_root: Path,
    alias: str | None = None,
    platform_root: Path | None = None,
    save_platform_default: bool = False,
    set_default: bool = False,
    cfg_path: Path | None = None,
) -> dict[str, Any]:
    """Merge-register a private mod repository (and opt-in platformRoot) into user config."""
    canonical = canonical_private_repo_root(repo_root)
    if is_public_platform_repo(canonical):
        raise ValueError(f"Refusing to register public platform repo in modRepos: {canonical}")

    resolved_alias = (
        validate_mod_repo_alias(alias) if alias is not None else derive_mod_repo_alias(canonical)
    )
    target = (cfg_path or user_config_file_path()).expanduser()
    existing = read_user_config(target)

    mod_repos: dict[str, str] = dict(existing.get("modRepos") or {})
    mod_repos[resolved_alias] = canonical.as_posix()

    existing_default = existing.get("defaultModRepo")
    if (
        set_default
        or not isinstance(existing_default, str)
        or not existing_default.strip()
        or existing_default not in mod_repos
    ):
        default_alias = resolved_alias
    else:
        default_alias = existing_default

    payload: dict[str, Any] = dict(existing)
    payload["schemaVersion"] = 1
    if save_platform_default and platform_root is not None:
        payload["platformRoot"] = platform_root.expanduser().resolve().as_posix()
    payload["defaultModRepo"] = default_alias
    payload["modRepos"] = dict(sorted(mod_repos.items()))
    payload["updatedAt"] = utc_now_iso()

    precheck_user_config_path(target)
    atomic_write_text(target, json.dumps(payload, indent=2, ensure_ascii=False) + "\n")
    return {
        "configPath": target.as_posix(),
        "alias": resolved_alias,
        "repoPath": canonical.as_posix(),
        "defaultModRepo": default_alias,
        "isDefault": default_alias == resolved_alias,
    }


def list_registered_mod_repos(cfg_path: Path | None = None) -> dict[str, Any]:
    """Return read-only status of all private mod repositories registered in user config."""
    target = (cfg_path or user_config_file_path()).expanduser()
    exists = target.exists()
    data = read_user_config(target)
    raw_repos: dict[str, str] = dict(data.get("modRepos") or {})
    raw_default = data.get("defaultModRepo")
    default_alias = (
        raw_default if isinstance(raw_default, str) and raw_default in raw_repos else None
    )
    raw_plat = data.get("platformRoot")
    plat_str = raw_plat if isinstance(raw_plat, str) and raw_plat.strip() else None

    entries: list[dict[str, Any]] = []
    for alias in sorted(raw_repos):
        raw_val = raw_repos[alias]
        try:
            candidate = _validate_registered_repo_path_str(raw_val, alias)
            path_exists = candidate.is_dir()
            resolved = candidate.resolve() if path_exists else candidate
            valid = (
                path_exists
                and _is_valid_repo_dir(resolved)
                and not is_public_platform_repo(resolved)
            )
            display_path = resolved.as_posix() if path_exists else raw_val
        except ValueError:
            path_exists = False
            valid = False
            resolved = Path(raw_val)
            display_path = raw_val
        entries.append(
            {
                "alias": alias,
                "path": display_path,
                "exists": path_exists,
                "validPrivateRepo": valid,
                "isDefault": alias == default_alias,
                "worktrees": _discover_worktree_slugs(resolved) if valid else [],
            }
        )

    return {
        "configPath": target.as_posix(),
        "configExists": exists,
        "platformRoot": plat_str,
        "defaultModRepo": default_alias,
        "count": len(entries),
        "modRepos": entries,
    }


def resolve_mod_repo_path(
    selector: str,
    *,
    worktree: str | None = None,
    cfg_path: Path | None = None,
) -> Path:
    """Resolve `--mod-repo <alias|default>` (and optional `.worktrees/<slug>`) fail-closed."""
    if not isinstance(selector, str):
        raise ValueError("--mod-repo must be a string alias or 'default'")
    cleaned = selector.strip()
    if not cleaned:
        raise ValueError("--mod-repo requires an alias or 'default'")

    target = (cfg_path or user_config_file_path()).expanduser()
    data = read_user_config(target)
    raw_repos: dict[str, str] = dict(data.get("modRepos") or {})
    if not raw_repos:
        raise FileNotFoundError(
            f"No private mod repositories registered in {target}. "
            "Run `tgf-pipeline --repo-root . link-platform --platform-root <factory-dir>` "
            "inside a private mod repository first."
        )

    if cleaned == "default":
        default_alias = data.get("defaultModRepo")
        if not isinstance(default_alias, str) or default_alias not in raw_repos:
            avail = ", ".join(sorted(raw_repos))
            raise FileNotFoundError(
                f"No valid `defaultModRepo` configured in {target} (available: {avail}). "
                "Specify `--mod-repo <alias>` or run `link-platform --set-default-mod-repo`."
            )
        alias = validate_mod_repo_alias(default_alias)
    else:
        alias = validate_mod_repo_alias(cleaned)
        if alias not in raw_repos:
            avail = ", ".join(sorted(raw_repos))
            raise FileNotFoundError(
                f"Unknown mod repository alias {alias!r} in {target} (available: {avail})."
            )

    candidate = _validate_registered_repo_path_str(raw_repos[alias], alias)
    repo_path = candidate.resolve()
    if not _is_valid_repo_dir(repo_path):
        raise FileNotFoundError(
            f"Registered mod repository {alias!r} at {repo_path} is missing or lacks "
            f"required markers ({', '.join(REPO_MARKERS)})."
        )
    if is_public_platform_repo(repo_path):
        raise ValueError(
            f"Registered mod repository {alias!r} points to public platform repo {repo_path}"
        )

    if worktree is not None:
        slug = validate_worktree_slug(worktree)
        wt_parent = repo_path / ".worktrees"
        if wt_parent.is_symlink() or not wt_parent.is_dir():
            raise FileNotFoundError(f"Worktrees directory not found in {repo_path}: {wt_parent}")
        wt_dir = wt_parent / slug
        if wt_dir.is_symlink():
            raise ValueError(f"Refusing symlinked worktree directory: {wt_dir}")
        wt_resolved = wt_dir.resolve()
        if not wt_resolved.is_relative_to(repo_path) or not _is_valid_repo_dir(wt_resolved):
            raise FileNotFoundError(
                f"Worktree {slug!r} not found or invalid under {repo_path}/.worktrees/"
            )
        if is_public_platform_repo(wt_resolved):
            raise ValueError(f"Worktree {slug!r} points to public platform repo {wt_resolved}")
        return wt_resolved

    return repo_path
