"""Machine-local platform binding (`link-platform`) decoupling private repos from sibling paths."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any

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
) -> dict[str, Any]:
    """Bind a standalone private-mod repository (or worktree) to any local platform checkout."""
    resolved_repo = repo_root.expanduser().resolve()
    if is_public_platform_repo(resolved_repo):
        raise ValueError(
            f"Refusing to run link-platform inside the public platform repository: {resolved_repo}"
        )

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
    user_cfg = user_config_file_path() if save_user_default else None

    _precheck_local_json_target(local_cfg)
    if main_cfg is not None:
        _precheck_local_json_target(main_cfg)
    if user_cfg is not None:
        _precheck_local_json_target(user_cfg)
    _precheck_sdk_dir(resolved_repo)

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
    if user_cfg is not None:
        _write_local_json(
            user_cfg,
            {
                "schemaVersion": 1,
                "platformRoot": resolved_platform.as_posix(),
                "updatedAt": now,
            },
        )
        user_cfg_written = user_cfg.as_posix()

    sdk_links = _refresh_sdk_links(resolved_repo, resolved_platform)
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
        "sdkLinks": sdk_links,
        "sdkBuilt": sdk_built,
        "workspaceOverridesConfigured": overrides_ok,
        "nextHint": " ".join(hints),
    }
