"""Scaffold a clean standalone `private-mod` game Monorepo (`init-private-repo`)."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from tgf_pipeline.mod_repo_registry import (
    precheck_user_config_path,
    read_user_config,
    register_mod_repo_in_user_config,
    validate_mod_repo_alias,
)
from tgf_pipeline.paths import (
    PRIVATE_REPO_CONFIG_FILE,
    is_public_platform_repo,
    user_config_file_path,
)
from tgf_pipeline.platform_link import link_platform, validate_platform_root
from tgf_pipeline.private_repo_templates import (
    FALLBACK_CLAUSE_SCRIPT,
    PRIVATE_AGENTS_MD,
    PRIVATE_ESLINT_CONFIG,
    PRIVATE_GITIGNORE,
    PRIVATE_PNPM_WORKSPACE_LOCAL,
    PRIVATE_PNPM_WORKSPACE_REGISTRY,
    PRIVATE_README_MD,
    PRIVATE_TSCONFIG_BASE,
)
from tgf_pipeline.state.store import atomic_write_text

REPO_NAME_RE = re.compile(r"\A[a-z0-9][a-z0-9._-]{0,62}\Z")


def _read_pkg_caret_version(pkg_dir: Path, fallback: str = "^0.1.0") -> str:
    pkg_json = pkg_dir / "package.json"
    if pkg_json.is_file():
        try:
            ver = json.loads(pkg_json.read_text(encoding="utf-8")).get("version")
            if isinstance(ver, str) and ver.strip():
                return f"^{ver.strip()}"
        except (OSError, ValueError):
            pass
    return fallback


def _resolve_sdk_specifiers(
    platform_root: Path | None,
) -> dict[str, str]:
    """Return clean SemVer SDK specifiers (decoupled from any sibling filesystem layout)."""
    if platform_root is None:
        module_platform = Path(__file__).resolve().parents[4]
        return {
            "@factory/core": _read_pkg_caret_version(module_platform / "packages" / "core"),
            "@factory/asset-kit": _read_pkg_caret_version(
                module_platform / "packages" / "asset-kit"
            ),
        }
    resolved_platform = platform_root.expanduser().resolve()
    core_dir = resolved_platform / "packages" / "core"
    kit_dir = resolved_platform / "packages" / "asset-kit"
    if not core_dir.is_dir() or not kit_dir.is_dir():
        raise FileNotFoundError(
            f"Invalid --platform-root {resolved_platform}: expected packages/core and "
            "packages/asset-kit directories"
        )
    return {
        "@factory/core": _read_pkg_caret_version(core_dir),
        "@factory/asset-kit": _read_pkg_caret_version(kit_dir),
    }


def _load_clause_coverage_script(platform_root: Path | None) -> str:
    candidates: list[Path] = []
    if platform_root is not None:
        script_path = (
            platform_root.expanduser().resolve() / "scripts" / "check-clause-coverage.mjs"
        )
        candidates.append(script_path)
    module_platform = Path(__file__).resolve().parents[4]
    candidates.append(module_platform / "scripts" / "check-clause-coverage.mjs")
    for candidate in candidates:
        if candidate.is_file():
            return candidate.read_text(encoding="utf-8")
    return FALLBACK_CLAUSE_SCRIPT


def _dump_json(payload: dict[str, Any]) -> str:
    return json.dumps(payload, indent=2, ensure_ascii=False) + "\n"


def init_private_repo(
    target_dir: Path,
    *,
    platform_root: Path | None = None,
    repo_name: str | None = None,
    force: bool = False,
    register_mod_repo: bool = False,
) -> dict[str, Any]:
    """Scaffold a standalone private-mod game Monorepo ready for `tgf-pipeline` and `pack-mod`."""
    resolved_target = target_dir.expanduser().resolve()
    if is_public_platform_repo(resolved_target):
        raise ValueError(
            f"Refusing to scaffold private-mod repo inside public platform repo: {resolved_target}"
        )

    final_name = (repo_name or resolved_target.name).strip().lower()
    if not REPO_NAME_RE.fullmatch(final_name):
        raise ValueError(
            f"Invalid repo name {final_name!r}: must match ^[a-z0-9][a-z0-9._-]{{0,62}}$"
        )

    if platform_root is not None:
        validate_platform_root(platform_root)
    if register_mod_repo:
        validate_mod_repo_alias(final_name)
        user_cfg = user_config_file_path()
        precheck_user_config_path(user_cfg)
        read_user_config(user_cfg)
    sdk_specifiers = _resolve_sdk_specifiers(platform_root)
    sdk_mode = "local-link" if platform_root is not None else "registry"
    resolved_target.mkdir(parents=True, exist_ok=True)

    root_pkg: dict[str, Any] = {
        "name": final_name,
        "version": "0.1.0",
        "private": True,
        "type": "module",
        "scripts": {
            "build": "pnpm -r --if-present build",
            "typecheck": "pnpm -r --if-present typecheck",
            "lint": "eslint --max-warnings 0 games",
            "test": "vitest run",
        },
        "dependencies": dict(sdk_specifiers),
        "devDependencies": {
            "@types/node": "^22.0.0",
            "@types/react": "^19.0.0",
            "@types/react-dom": "^19.0.0",
            "eslint": "^10.0.0",
            "jsdom": "^26.0.0",
            "react": "^19.0.0",
            "react-dom": "^19.0.0",
            "typescript": "^5.9.0",
            "typescript-eslint": "^8.25.0",
            "vitest": "^3.2.0",
        },
    }

    tgf_repo_cfg: dict[str, Any] = {
        "schemaVersion": 1,
        "defaultProfile": "private-mod",
        "sdkMode": sdk_mode,
        "sdkVersion": sdk_specifiers["@factory/core"],
        "sdkSpecifiers": dict(sdk_specifiers),
    }

    workspace_yaml = (
        PRIVATE_PNPM_WORKSPACE_LOCAL
        if platform_root is not None
        else PRIVATE_PNPM_WORKSPACE_REGISTRY
    )
    planned: dict[Path, str] = {
        resolved_target / ".gitignore": PRIVATE_GITIGNORE,
        resolved_target / PRIVATE_REPO_CONFIG_FILE: _dump_json(tgf_repo_cfg),
        resolved_target / "pnpm-workspace.yaml": workspace_yaml,
        resolved_target / "package.json": _dump_json(root_pkg),
        resolved_target / "tsconfig.base.json": PRIVATE_TSCONFIG_BASE,
        resolved_target / "eslint.config.mjs": PRIVATE_ESLINT_CONFIG,
        resolved_target / "AGENTS.md": PRIVATE_AGENTS_MD,
        resolved_target / "README.md": PRIVATE_README_MD.format(repo_name=final_name),
        resolved_target / "scripts" / "check-clause-coverage.mjs": _load_clause_coverage_script(
            platform_root
        ),
        resolved_target / "games" / ".gitkeep": "",
    }

    created: list[str] = []
    skipped: list[str] = []
    for file_path, content in planned.items():
        rel = file_path.relative_to(resolved_target).as_posix()
        if file_path.exists() and not force:
            skipped.append(rel)
            continue
        atomic_write_text(file_path, content)
        created.append(rel)

    platform_link_result: dict[str, Any] | None = None
    registered_mod_repo: dict[str, Any] | None = None
    if platform_root is not None:
        platform_link_result = link_platform(
            resolved_target,
            platform_root=platform_root,
            register_mod_repo=register_mod_repo,
            mod_repo_alias=final_name if register_mod_repo else None,
        )
        if register_mod_repo and platform_link_result.get("registeredModRepoAlias"):
            registered_mod_repo = {
                "configPath": platform_link_result["userConfigPath"],
                "alias": platform_link_result["registeredModRepoAlias"],
                "repoPath": platform_link_result["registeredModRepoPath"],
                "defaultModRepo": platform_link_result["defaultModRepo"],
                "isDefault": (
                    platform_link_result["defaultModRepo"]
                    == platform_link_result["registeredModRepoAlias"]
                ),
            }
    elif register_mod_repo:
        registered_mod_repo = register_mod_repo_in_user_config(
            repo_root=resolved_target,
            alias=final_name,
        )

    return {
        "ok": True,
        "repoName": final_name,
        "targetDir": str(resolved_target),
        "defaultProfile": "private-mod",
        "sdkMode": sdk_mode,
        "sdkSpecifiers": sdk_specifiers,
        "platformLink": platform_link_result,
        "registeredModRepo": registered_mod_repo,
        "createdFiles": created,
        "skippedFiles": skipped,
    }
