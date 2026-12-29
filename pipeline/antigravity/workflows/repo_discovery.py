"""Shared cross-repo platform & private-mod discovery helpers for Antigravity workflows."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any

REPO_MARKERS = ("pnpm-workspace.yaml", "AGENTS.md")
MOD_REPO_ALIAS_RE = re.compile(r"\A[a-z0-9][a-z0-9._-]{0,62}\Z")
WORKTREE_SLUG_RE = re.compile(r"\A[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}\Z")
RESERVED_ALIASES = frozenset({"default", ".", ".."})
_SYSTEM_SYMLINK_DIRS = frozenset({Path("/var"), Path("/tmp"), Path("/etc")})


def has_cli_project(candidate: Path) -> bool:
    """Return True when `candidate` is a platform checkout containing `pipeline/cli`."""
    return (candidate / "pipeline" / "cli" / "pyproject.toml").is_file()


def _is_valid_repo(candidate: Path) -> bool:
    return candidate.is_dir() and all((candidate / m).is_file() for m in REPO_MARKERS)


def _is_public_platform_dir(candidate: Path) -> bool:
    resolved = candidate.expanduser().resolve()
    for anc in (resolved, *resolved.parents):
        if (anc / "packages" / "portal" / "package.json").is_file() and (
            anc / "packages" / "server" / "package.json"
        ).is_file():
            return True
    return False


def parent_main_root(repo_root: Path) -> Path | None:
    resolved = repo_root.expanduser().resolve()
    if resolved.parent.name != ".worktrees":
        return None
    cand = resolved.parent.parent
    return cand if _is_valid_repo(cand) else None


def user_config_path() -> Path:
    override = os.environ.get("TGF_USER_CONFIG_PATH", "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".config" / "tabletop-game-factory" / "config.json"


def _precheck_config_ancestors(cfg: Path) -> None:
    if cfg.is_symlink():
        raise ValueError(f"Refusing symlinked user config path: {cfg}")
    for anc in (cfg.parent, cfg.parent.parent):
        if anc == anc.parent or anc in _SYSTEM_SYMLINK_DIRS:
            continue
        if anc.is_symlink():
            raise ValueError(f"Refusing user config inside symlinked directory: {anc}")


def _validate_alias(alias: Any) -> str:
    if not isinstance(alias, str):
        raise TypeError(f"Invalid `mod_repo` alias type: {type(alias).__name__}")
    cleaned = alias.strip()
    if (
        not cleaned
        or cleaned in RESERVED_ALIASES
        or "/" in cleaned
        or "\\" in cleaned
        or ".." in cleaned
        or not MOD_REPO_ALIAS_RE.fullmatch(cleaned)
    ):
        raise ValueError(f"Invalid `mod_repo` alias: {alias!r}")
    return cleaned


def _validate_worktree_slug(slug: Any) -> str:
    if not isinstance(slug, str):
        raise TypeError(f"Invalid `worktree` slug type: {type(slug).__name__}")
    cleaned = slug.strip()
    if (
        not cleaned
        or cleaned in (".", "..")
        or "/" in cleaned
        or "\\" in cleaned
        or ".." in cleaned
        or not WORKTREE_SLUG_RE.fullmatch(cleaned)
    ):
        raise ValueError(f"Invalid worktree slug: {slug!r}")
    return cleaned


def _read_local_platform(cfg_path: Path) -> Path | None:
    try:
        _precheck_config_ancestors(cfg_path)
    except ValueError:
        return None
    if not cfg_path.is_file():
        return None
    try:
        parsed = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    raw = parsed.get("platformRoot") if isinstance(parsed, dict) else None
    if not isinstance(raw, str) or not raw.strip():
        return None
    p = Path(raw.strip()).expanduser()
    cand = p.resolve() if p.is_absolute() else (cfg_path.parent / p).resolve()
    return cand if has_cli_project(cand) else None


def resolve_mod_repo_from_user_config(selector: str, *, worktree: str | None = None) -> Path:
    """Resolve `mod_repo` ('default' or alias) and optional `.worktrees/<slug>` fail-closed."""
    if not isinstance(selector, str):
        raise TypeError(f"`mod_repo` must be a string alias or 'default', got {type(selector)}")
    cleaned = selector.strip()
    if not cleaned:
        raise ValueError("`mod_repo` must be a registered alias or 'default'")

    cfg = user_config_path()
    _precheck_config_ancestors(cfg)
    if not cfg.exists():
        raise FileNotFoundError(
            f"User config not found at {cfg}. Run `tgf-pipeline --repo-root . link-platform "
            "--platform-root <factory-dir>` inside a private mod repository first."
        )
    if not cfg.is_file():
        raise ValueError(f"Expected regular file at user config path: {cfg}")
    try:
        data = json.loads(cfg.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError(f"Corrupt user config JSON at {cfg}: {exc}") from exc
    if not isinstance(data, dict):
        raise TypeError(f"Expected JSON object in user config at {cfg}")
    raw_repos = data.get("modRepos")
    if raw_repos is not None and (
        not isinstance(raw_repos, dict)
        or not all(isinstance(k, str) and isinstance(v, str) for k, v in raw_repos.items())
    ):
        raise ValueError(f"Invalid `modRepos` mapping in user config at {cfg}")
    if not raw_repos:
        raise FileNotFoundError(
            f"No private mod repositories registered in {cfg}. "
            "Run `tgf-pipeline --repo-root . link-platform` inside a private mod repository first."
        )

    if cleaned == "default":
        raw_default = data.get("defaultModRepo")
        if not isinstance(raw_default, str) or raw_default not in raw_repos:
            raise FileNotFoundError(
                f"No valid `defaultModRepo` in {cfg} (available: {', '.join(sorted(raw_repos))})"
            )
        alias = _validate_alias(raw_default)
    else:
        alias = _validate_alias(cleaned)
        if alias not in raw_repos:
            raise FileNotFoundError(
                f"Unknown `mod_repo` alias {alias!r} in {cfg} "
                f"(available: {', '.join(sorted(raw_repos))})"
            )

    raw_path = raw_repos[alias].strip()
    if not raw_path:
        raise ValueError(f"Empty path for mod_repo {alias!r} in {cfg}")
    candidate = Path(raw_path).expanduser()
    if not candidate.is_absolute():
        raise ValueError(f"Registered mod_repo {alias!r} must be an absolute path: {raw_path!r}")
    if candidate.is_symlink():
        raise ValueError(f"Refusing symlinked mod_repo path for {alias!r}: {candidate}")
    base = candidate.resolve()
    if not _is_valid_repo(base) or _is_public_platform_dir(base):
        raise FileNotFoundError(f"Registered mod_repo {alias!r} is missing or invalid: {base}")

    if worktree is not None:
        slug = _validate_worktree_slug(worktree)
        wt_parent = base / ".worktrees"
        if wt_parent.is_symlink() or not wt_parent.is_dir():
            raise FileNotFoundError(f"Worktrees directory not found: {wt_parent}")
        wt_dir = wt_parent / slug
        if wt_dir.is_symlink():
            raise ValueError(f"Refusing symlinked worktree directory: {wt_dir}")
        wt_resolved = wt_dir.resolve()
        if not wt_resolved.is_relative_to(base) or not _is_valid_repo(wt_resolved):
            raise FileNotFoundError(f"Invalid worktree {slug!r} under {base}/.worktrees/")
        if _is_public_platform_dir(wt_resolved):
            raise ValueError(f"Worktree {slug!r} points to public platform repo: {wt_resolved}")
        return wt_resolved

    return base


def resolve_workflow_repo_root(workflow_args: dict[str, Any]) -> Path:
    """Resolve target repository root from `mod_repo`/`worktree` or `repo_root` with Cwd safety."""
    has_repo = "repo_root" in workflow_args and workflow_args["repo_root"] is not None
    has_mod = "mod_repo" in workflow_args and workflow_args["mod_repo"] is not None
    has_wt = "worktree" in workflow_args and workflow_args["worktree"] is not None
    cwd_resolved = Path.cwd().resolve()

    if has_mod:
        if has_repo:
            raise ValueError("Specify either `repo_root` or `mod_repo`, not both.")
        raw_mod = workflow_args["mod_repo"]
        raw_wt = workflow_args["worktree"] if has_wt else None
        repo_root = resolve_mod_repo_from_user_config(raw_mod, worktree=raw_wt)
        if (
            not workflow_args.get("allow_cwd_mismatch", False)
            and cwd_resolved != repo_root
            and not (has_cli_project(cwd_resolved) and _is_public_platform_dir(cwd_resolved))
        ):
            raise RuntimeError(
                f"run_workflow Cwd ({cwd_resolved}) must match target repo_root ({repo_root}) "
                "or be a public platform checkout when using `mod_repo`."
            )
        return repo_root

    if has_wt:
        raise ValueError("`worktree` requires `mod_repo`.")

    raw_repo = workflow_args["repo_root"] if has_repo else "."
    if not isinstance(raw_repo, (str, Path)) or not str(raw_repo).strip():
        raise ValueError(f"Invalid `repo_root`: {raw_repo!r}")
    repo_root = Path(str(raw_repo)).resolve()
    if not workflow_args.get("allow_cwd_mismatch", False) and cwd_resolved != repo_root:
        raise RuntimeError(
            f"run_workflow Cwd ({cwd_resolved}) != repo_root ({repo_root}). "
            "Pass Cwd=<abs-worktree-path> when invoking run_workflow inside a worktree so "
            "workspace='inherit' agents read and write the exact same workspace."
        )
    return repo_root


def resolve_platform_root(
    repo_root: Path,
    explicit: str | Path | None = None,
    *,
    script_file: str | None = None,
) -> Path:
    """Resolve platform root: arg > env > self > local config > .tgf-sdk > user config > legacy."""
    if explicit is not None and str(explicit).strip():
        cand = Path(str(explicit)).expanduser().resolve()
        if not has_cli_project(cand):
            raise FileNotFoundError(
                f"Invalid platform_root {cand}: missing pipeline/cli/pyproject.toml"
            )
        return cand
    env_val = os.environ.get("TGF_PLATFORM_ROOT", "").strip()
    if env_val:
        cand = Path(env_val).expanduser().resolve()
        if not has_cli_project(cand):
            raise FileNotFoundError(
                f"Invalid TGF_PLATFORM_ROOT {cand}: missing pipeline/cli/pyproject.toml"
            )
        return cand
    resolved = repo_root.expanduser().resolve()
    if has_cli_project(resolved):
        return resolved

    main_root = parent_main_root(resolved)
    roots = (resolved, main_root) if main_root is not None else (resolved,)
    for base in roots:
        found = _read_local_platform(base / ".tgf-repo.local.json")
        if found is not None:
            return found
    for base in roots:
        sdk_dir = base / ".tgf-sdk"
        if not sdk_dir.is_symlink() and sdk_dir.is_dir():
            for pkg in ("core", "asset-kit"):
                lp = sdk_dir / pkg
                if lp.is_symlink() and lp.exists():
                    for anc in (lp.resolve(), *lp.resolve().parents):
                        if has_cli_project(anc):
                            return anc
    user_found = _read_local_platform(user_config_path())
    if user_found is not None:
        return user_found

    base_dirs = (main_root, resolved) if main_root is not None else (resolved,)
    for cfg_path in [d / ".tgf-repo.json" for d in roots]:
        if not cfg_path.is_file():
            continue
        try:
            parsed = json.loads(cfg_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(parsed, dict):
            continue
        raw_plat = parsed.get("platformRoot")
        if isinstance(raw_plat, str) and raw_plat.strip():
            p = Path(raw_plat.strip()).expanduser()
            for base in (Path("/"),) if p.is_absolute() else base_dirs:
                cand = p.resolve() if p.is_absolute() else (base / p).resolve()
                if has_cli_project(cand):
                    return cand
        sdk_specs = parsed.get("sdkSpecifiers")
        if isinstance(sdk_specs, dict):
            for val in sdk_specs.values():
                if isinstance(val, str) and val.startswith("file:"):
                    p = Path(val[5:].strip()).expanduser()
                    for base in (Path("/"),) if p.is_absolute() else base_dirs:
                        target = p.resolve() if p.is_absolute() else (base / p).resolve()
                        for anc in (target, *target.parents):
                            if has_cli_project(anc):
                                return anc

    if isinstance(script_file, str) and script_file:
        parents = Path(script_file).resolve().parents
        if len(parents) > 3 and has_cli_project(parents[3]):
            return parents[3]
    cwd_cand = Path.cwd().resolve()
    if has_cli_project(cwd_cand):
        return cwd_cand
    raise FileNotFoundError(
        f"Cannot resolve platform root from {resolved}. Run `tgf-pipeline link-platform` "
        "or pass `platform_root` / set TGF_PLATFORM_ROOT."
    )


def build_cli_cmd(
    repo_root: Path,
    cli_args: list[str],
    platform_root: Path | None = None,
    *,
    script_file: str | None = None,
) -> list[str]:
    """Construct an offline `tgf-pipeline` command targeting `repo_root`."""
    plat = resolve_platform_root(repo_root, platform_root, script_file=script_file)
    venv_bin = plat / "pipeline" / "cli" / ".venv" / "bin" / "tgf-pipeline"
    if venv_bin.is_file():
        return [str(venv_bin), "--repo-root", str(repo_root), "--json", *cli_args]
    return [
        "uv",
        "run",
        "--offline",
        "--frozen",
        "--project",
        str(plat / "pipeline" / "cli"),
        "tgf-pipeline",
        "--repo-root",
        str(repo_root),
        "--json",
        *cli_args,
    ]


def build_python_cmd(
    repo_root: Path,
    py_args: list[str],
    platform_root: Path | None = None,
    *,
    script_file: str | None = None,
) -> list[str]:
    """Construct an offline Python command using `pipeline/cli`'s virtualenv."""
    plat = resolve_platform_root(repo_root, platform_root, script_file=script_file)
    venv_py = plat / "pipeline" / "cli" / ".venv" / "bin" / "python"
    if venv_py.is_file():
        return [str(venv_py), *py_args]
    return [
        "uv",
        "run",
        "--offline",
        "--frozen",
        "--project",
        str(plat / "pipeline" / "cli"),
        "python",
        *py_args,
    ]
