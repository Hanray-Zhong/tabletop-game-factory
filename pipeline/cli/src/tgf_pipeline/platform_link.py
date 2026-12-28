"""Machine-local platform binding (`link-platform`) decoupling private repos from sibling paths."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

from tgf_pipeline.mod_repo_registry import (
    precheck_user_config_path,
    read_user_config,
    register_mod_repo_in_user_config,
    validate_mod_repo_alias,
)
from tgf_pipeline.paths import (
    LOCAL_REPO_CONFIG_FILE,
    PLATFORM_ROOT_ENV_VAR,
    SDK_LINK_DIR_NAME,
    is_public_platform_repo,
    parent_main_repo_root,
    resolve_platform_root_from_repo,
    user_config_file_path,
)
from tgf_pipeline.schemas.state import utc_now_iso
from tgf_pipeline.state.store import atomic_write_text

SDK_PACKAGE_MAP: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("core", ("packages", "core")),
    ("asset-kit", ("packages", "asset-kit")),
)

AGENT_LINK_MAP: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("skills", (".agents", "skills")),
    ("rules", (".agents", "rules")),
)


def validate_platform_root(platform_root: Path) -> Path:
    """Verify `platform_root` is a valid platform checkout (core/asset-kit/portal/server)."""
    resolved = platform_root.expanduser().resolve()
    required = [
        resolved / "packages" / "core" / "package.json",
        resolved / "packages" / "asset-kit" / "package.json",
        resolved / "packages" / "portal" / "package.json",
        resolved / "packages" / "server" / "package.json",
    ]
    missing = [str(p) for p in required if not p.is_file()]
    if missing:
        raise FileNotFoundError(
            f"Invalid platform root {resolved}: missing required files ({', '.join(missing)})"
        )
    return resolved


def _precheck_local_json_target(target: Path) -> None:
    if target.is_symlink():
        raise ValueError(f"Refusing to write through symlinked config file: {target}")
    if target.parent.is_symlink():
        raise ValueError(f"Refusing to write inside symlinked parent directory: {target.parent}")
    gp = target.parent.parent
    if gp != gp.parent and gp not in (Path("/var"), Path("/tmp"), Path("/etc")) and gp.is_symlink():
        raise ValueError(f"Refusing to write inside symlinked ancestor directory: {gp}")


def _precheck_sdk_dir(repo_root: Path) -> None:
    sdk_dir = repo_root / SDK_LINK_DIR_NAME
    if sdk_dir.is_symlink():
        raise ValueError(f"Refusing symlinked SDK link directory: {sdk_dir}")
    if sdk_dir.exists() and not sdk_dir.is_dir():
        raise ValueError(f"Expected directory at {sdk_dir}, found regular file")
    if sdk_dir.is_dir():
        for link_name, _ in SDK_PACKAGE_MAP:
            link_path = sdk_dir / link_name
            if link_path.exists() and not link_path.is_symlink():
                raise ValueError(
                    f"Refusing to overwrite non-symlink path {link_path}; "
                    "remove it manually before running link-platform"
                )


def _active_agent_links(platform_root: Path) -> list[tuple[str, Path]]:
    active: list[tuple[str, Path]] = []
    for link_name, rel_parts in AGENT_LINK_MAP:
        src_dir = platform_root.joinpath(*rel_parts)
        if src_dir.is_dir():
            active.append((link_name, src_dir.resolve()))
    return active


def _precheck_agent_links(repo_root: Path, platform_root: Path) -> None:
    active = _active_agent_links(platform_root)
    if not active:
        return
    agents_dir = repo_root / ".agents"
    if agents_dir.is_symlink():
        raise ValueError(f"Refusing symlinked .agents directory: {agents_dir}")
    if agents_dir.exists() and not agents_dir.is_dir():
        raise ValueError(f"Expected directory at {agents_dir}, found regular file")
    if agents_dir.is_dir():
        for link_name, _ in active:
            link_path = agents_dir / link_name
            if link_path.exists() and not link_path.is_symlink():
                raise ValueError(
                    f"Refusing to overwrite non-symlink path {link_path}; "
                    "remove it manually before running link-platform"
                )


def _refresh_agent_links(repo_root: Path, platform_root: Path) -> dict[str, str]:
    active = _active_agent_links(platform_root)
    if not active:
        return {}
    agents_dir = repo_root / ".agents"
    agents_dir.mkdir(parents=True, exist_ok=True)
    linked: dict[str, str] = {}
    for link_name, target_dir in active:
        link_path = agents_dir / link_name
        tmp_link = agents_dir / f".{link_name}.{os.getpid()}.tmp"
        tmp_link.unlink(missing_ok=True)
        tmp_link.symlink_to(target_dir, target_is_directory=True)
        os.replace(tmp_link, link_path)
        linked[link_name] = target_dir.as_posix()
    return linked


def _write_local_json(target: Path, payload: dict[str, Any]) -> None:
    _precheck_local_json_target(target)
    serialized = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    atomic_write_text(target, serialized)


def _refresh_sdk_links(repo_root: Path, platform_root: Path) -> dict[str, str]:
    sdk_dir = repo_root / SDK_LINK_DIR_NAME
    sdk_dir.mkdir(parents=True, exist_ok=True)
    linked: dict[str, str] = {}
    for link_name, rel_parts in SDK_PACKAGE_MAP:
        target_pkg = platform_root.joinpath(*rel_parts).resolve()
        link_path = sdk_dir / link_name
        tmp_link = sdk_dir / f".{link_name}.{os.getpid()}.tmp"
        tmp_link.unlink(missing_ok=True)
        tmp_link.symlink_to(target_pkg, target_is_directory=True)
        os.replace(tmp_link, link_path)
        linked[link_name] = target_pkg.as_posix()
    return linked


def _has_workspace_sdk_overrides(repo_root: Path) -> bool:
    ws_file = repo_root / "pnpm-workspace.yaml"
    if not ws_file.is_file():
        return False
    try:
        text = ws_file.read_text(encoding="utf-8")
    except OSError:
        return False
    return "link:.tgf-sdk/core" in text and "link:.tgf-sdk/asset-kit" in text


def link_platform(
    repo_root: Path,
    *,
    platform_root: Path | None = None,
    save_user_default: bool = False,
    register_mod_repo: bool = True,
    mod_repo_alias: str | None = None,
    set_default_mod_repo: bool = False,
) -> dict[str, Any]:
    """Bind a standalone private-mod repository (or worktree) to any local platform checkout."""
    resolved_repo = repo_root.expanduser().resolve()
    if is_public_platform_repo(resolved_repo):
        raise ValueError(
            f"Refusing to run link-platform inside the public platform repository: {resolved_repo}"
        )

    if not register_mod_repo and (mod_repo_alias is not None or set_default_mod_repo):
        raise ValueError(
            "register_mod_repo=False cannot be combined with mod_repo_alias or set_default_mod_repo"
        )
    if mod_repo_alias is not None:
        validate_mod_repo_alias(mod_repo_alias)

    if platform_root is not None:
        resolved_platform = validate_platform_root(platform_root)
    else:
        env_raw = os.environ.get(PLATFORM_ROOT_ENV_VAR, "").strip()
        if env_raw:
            try:
                resolved_platform = validate_platform_root(Path(env_raw))
            except FileNotFoundError as exc:
                raise FileNotFoundError(
                    f"Invalid {PLATFORM_ROOT_ENV_VAR}={env_raw!r}: {exc}"
                ) from exc
        else:
            found = resolve_platform_root_from_repo(resolved_repo)
            if found is None:
                raise FileNotFoundError(
                    "Cannot locate tabletop-game-factory repository. Pass --platform-root <dir> "
                    "or set TGF_PLATFORM_ROOT."
                )
            resolved_platform = validate_platform_root(found)

    # Pre-validate ALL write & symlink targets atomically before mutating any file on disk.
    local_cfg = resolved_repo / LOCAL_REPO_CONFIG_FILE
    main_root = parent_main_repo_root(resolved_repo)
    main_cfg = (main_root / LOCAL_REPO_CONFIG_FILE) if main_root is not None else None
    should_register = register_mod_repo or mod_repo_alias is not None or set_default_mod_repo
    needs_user_cfg = save_user_default or should_register
    user_cfg = user_config_file_path() if needs_user_cfg else None

    _precheck_local_json_target(local_cfg)
    if main_cfg is not None:
        _precheck_local_json_target(main_cfg)
    existing_user_cfg: dict[str, Any] | None = None
    if user_cfg is not None:
        precheck_user_config_path(user_cfg)
        existing_user_cfg = read_user_config(user_cfg)
    _precheck_sdk_dir(resolved_repo)
    _precheck_agent_links(resolved_repo, resolved_platform)

    now = utc_now_iso()
    local_payload = {
        "schemaVersion": 1,
        "platformRoot": resolved_platform.as_posix(),
        "linkedAt": now,
    }
    _write_local_json(local_cfg, local_payload)

    mirrored_main_cfg: str | None = None
    if main_cfg is not None:
        _write_local_json(main_cfg, local_payload)
        mirrored_main_cfg = main_cfg.as_posix()

    user_cfg_written: str | None = None
    registered_info: dict[str, Any] | None = None
    if should_register and user_cfg is not None:
        registered_info = register_mod_repo_in_user_config(
            repo_root=resolved_repo,
            alias=mod_repo_alias,
            platform_root=resolved_platform,
            save_platform_default=save_user_default,
            set_default=set_default_mod_repo,
            cfg_path=user_cfg,
        )
        user_cfg_written = registered_info["configPath"]
    elif save_user_default and user_cfg is not None:
        merged_user = dict(existing_user_cfg or {})
        merged_user["schemaVersion"] = 1
        merged_user["platformRoot"] = resolved_platform.as_posix()
        merged_user["updatedAt"] = now
        _write_local_json(user_cfg, merged_user)
        user_cfg_written = user_cfg.as_posix()

    sdk_links = _refresh_sdk_links(resolved_repo, resolved_platform)
    agent_links = _refresh_agent_links(resolved_repo, resolved_platform)
    core_dist = resolved_platform / "packages" / "core" / "dist" / "index.js"
    kit_dist = resolved_platform / "packages" / "asset-kit" / "dist" / "index.js"
    sdk_built = core_dist.is_file() and kit_dist.is_file()
    overrides_ok = _has_workspace_sdk_overrides(resolved_repo)

    hints: list[str] = []
    if not overrides_ok:
        hints.append(
            "pnpm-workspace.yaml is missing `overrides` for `@factory/core: link:.tgf-sdk/core` "
            "and `@factory/asset-kit: link:.tgf-sdk/asset-kit`; add them before `pnpm install`."
        )
    if not sdk_built:
        hints.append(
            "Build platform SDKs first: "
            "`pnpm --filter @factory/core --filter @factory/asset-kit build`."
        )
    hints.append("Run `pnpm install` inside this repository to activate @factory/core & asset-kit.")

    return {
        "ok": True,
        "repoRoot": resolved_repo.as_posix(),
        "platformRoot": resolved_platform.as_posix(),
        "localConfigPath": local_cfg.as_posix(),
        "mirroredMainConfigPath": mirrored_main_cfg,
        "userConfigPath": user_cfg_written,
        "registeredModRepoAlias": registered_info["alias"] if registered_info else None,
        "registeredModRepoPath": registered_info["repoPath"] if registered_info else None,
        "defaultModRepo": registered_info["defaultModRepo"] if registered_info else None,
        "sdkLinks": sdk_links,
        "agentLinks": agent_links,
        "sdkBuilt": sdk_built,
        "workspaceOverridesConfigured": overrides_ok,
        "nextHint": " ".join(hints),
    }
