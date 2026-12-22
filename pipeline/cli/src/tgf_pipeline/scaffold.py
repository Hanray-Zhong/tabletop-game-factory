"""Deterministic workspace package scaffolding for `games/<gameId>/{rules,assets,prototype,app}`."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Literal

from tgf_pipeline.paths import (
    PRIVATE_REPO_CONFIG_FILE,
    GamePaths,
    is_public_platform_repo,
    parent_main_repo_root,
)
from tgf_pipeline.state import GateApprovalError, PipelineStateError, inspect_status
from tgf_pipeline.state.store import atomic_write_text

ScaffoldLayer = Literal["rules", "assets", "prototype", "app"]
SCAFFOLD_LAYERS: tuple[ScaffoldLayer, ...] = ("rules", "assets", "prototype", "app")

_REACT_PEER_DEPS: dict[str, str] = {
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
}
_UI_DEV_DEPS: dict[str, str] = {
    "@testing-library/jest-dom": "^6.6.0",
    "@testing-library/react": "^16.2.0",
    "@testing-library/user-event": "^14.6.0",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "jsdom": "^26.0.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
}
_ASSETS_DEV_DEPS: dict[str, str] = {
    "@testing-library/jest-dom": "^6.6.0",
    "@testing-library/react": "^16.2.0",
    "@types/react": "^19.0.0",
    "@types/react-dom": "^19.0.0",
    "jsdom": "^26.0.0",
    "react": "^19.0.0",
    "react-dom": "^19.0.0",
}


def _dump_json(payload: dict[str, Any]) -> str:
    return json.dumps(payload, indent=2, ensure_ascii=False) + "\n"


def _resolve_layer_sdk_specifiers(paths: GamePaths, layer: ScaffoldLayer) -> dict[str, str]:
    """Resolve @factory/core and @factory/asset-kit specifiers for public vs private repos."""
    defaults = {"@factory/core": "workspace:*", "@factory/asset-kit": "workspace:*"}
    if is_public_platform_repo(paths.repo_root):
        return defaults
    cfg_path = paths.repo_root / PRIVATE_REPO_CONFIG_FILE
    if not cfg_path.is_file():
        main_root = parent_main_repo_root(paths.repo_root)
        if main_root is not None and (main_root / PRIVATE_REPO_CONFIG_FILE).is_file():
            cfg_path = main_root / PRIVATE_REPO_CONFIG_FILE
        else:
            return defaults
    try:
        parsed = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return defaults
    raw_specs = parsed.get("sdkSpecifiers") if isinstance(parsed, dict) else None
    private_defaults = {"@factory/core": "^0.1.0", "@factory/asset-kit": "^0.1.0"}
    if not isinstance(raw_specs, dict):
        return private_defaults

    layer_dir = _layer_dir(paths, layer)
    resolved: dict[str, str] = {}
    for pkg_name, fallback in private_defaults.items():
        spec = raw_specs.get(pkg_name)
        if not isinstance(spec, str) or not spec.strip():
            resolved[pkg_name] = fallback
            continue
        cleaned = spec.strip()
        if cleaned.startswith("file:"):
            raw_target = cleaned[len("file:") :]
            target_path = Path(raw_target)
            abs_target = (
                target_path.resolve()
                if target_path.is_absolute()
                else (paths.repo_root / target_path).resolve()
            )
            rel_from_layer = Path(os.path.relpath(abs_target, layer_dir)).as_posix()
            resolved[pkg_name] = f"file:{rel_from_layer}"
        else:
            resolved[pkg_name] = cleaned
    return resolved


def _build_package_json(
    game_id: str,
    layer: ScaffoldLayer,
    sdk_specs: dict[str, str] | None = None,
) -> dict[str, Any]:
    specs = sdk_specs or {"@factory/core": "workspace:*", "@factory/asset-kit": "workspace:*"}
    pkg_name = f"@game/{game_id}-{layer}"
    base: dict[str, Any] = {
        "name": pkg_name,
        "version": "0.1.0",
        "private": True,
        "type": "module",
        "exports": {
            ".": {
                "types": "./dist/index.d.ts",
                "import": "./dist/index.js",
            }
        },
        "scripts": {
            "build": "tsc -p tsconfig.json",
            "typecheck": "tsc -p tsconfig.json --noEmit && tsc -p tsconfig.test.json --noEmit",
            "test": "vitest run",
        },
    }

    if layer == "rules":
        base["dependencies"] = {"@factory/core": specs["@factory/core"]}
        return base

    if layer == "assets":
        base["exports"]["./slots.json"] = "./slots.json"
        base["dependencies"] = {"@factory/asset-kit": specs["@factory/asset-kit"]}
        base["peerDependencies"] = dict(_REACT_PEER_DEPS)
        base["devDependencies"] = dict(_ASSETS_DEV_DEPS)
        return base

    if layer == "prototype":
        base["dependencies"] = {
            "@factory/asset-kit": specs["@factory/asset-kit"],
            "@factory/core": specs["@factory/core"],
            f"@game/{game_id}-rules": "workspace:*",
        }
        base["peerDependencies"] = dict(_REACT_PEER_DEPS)
        base["devDependencies"] = dict(_UI_DEV_DEPS)
        return base

    # layer == "app"
    base["dependencies"] = {
        "@factory/asset-kit": specs["@factory/asset-kit"],
        "@factory/core": specs["@factory/core"],
        f"@game/{game_id}-assets": "workspace:*",
        f"@game/{game_id}-rules": "workspace:*",
    }
    base["peerDependencies"] = dict(_REACT_PEER_DEPS)
    base["devDependencies"] = dict(_UI_DEV_DEPS)
    return base


def _build_tsconfig(layer: ScaffoldLayer) -> dict[str, Any]:
    compiler_options: dict[str, Any] = {
        "rootDir": "src",
        "outDir": "dist",
        "declaration": True,
        "noEmit": False,
    }
    if layer in ("assets", "prototype", "app"):
        compiler_options["jsx"] = "react-jsx"
    return {
        "extends": "../../../tsconfig.base.json",
        "compilerOptions": compiler_options,
        "include": ["src"],
    }


def _build_tsconfig_test() -> dict[str, Any]:
    return {
        "extends": "./tsconfig.json",
        "compilerOptions": {
            "rootDir": ".",
            "noEmit": True,
        },
        "include": ["src", "tests"],
    }


def _build_vitest_config(game_id: str, layer: ScaffoldLayer) -> str:
    pkg_name = f"@game/{game_id}-{layer}"
    if layer == "rules":
        return (
            "import { defineConfig } from 'vitest/config';\n\n"
            "export default defineConfig({\n"
            "  test: {\n"
            f"    name: '{pkg_name}',\n"
            "    include: ['tests/**/*.test.ts'],\n"
            "  },\n"
            "});\n"
        )
    return (
        "import { defineConfig } from 'vitest/config';\n\n"
        "export default defineConfig({\n"
        "  test: {\n"
        f"    name: '{pkg_name}',\n"
        "    environment: 'jsdom',\n"
        "    include: ['tests/**/*.test.{ts,tsx}'],\n"
        "  },\n"
        "});\n"
    )


def _ensure_scaffold_permission(paths: GamePaths, layer: ScaffoldLayer) -> None:
    report = inspect_status(paths)
    if not report.stateExists:
        raise GateApprovalError(
            f"Cannot scaffold {layer} for {paths.game_id}: missing .pipeline-state.json"
        )
    if report.halted:
        raise PipelineStateError(
            f"Cannot scaffold {layer} for {paths.game_id}: pipeline is halted by circuit breaker"
        )
    if layer == "app":
        if not report.canEditAppSrc:
            raise GateApprovalError(
                f"Cannot scaffold app layer for {paths.game_id}: "
                "Gate #1 and Gate #2 must both be approved with valid hashes"
            )
    elif not report.canEditRulesSrc:
        raise GateApprovalError(
            f"Cannot scaffold {layer} layer for {paths.game_id}: "
            "Gate #1 must be approved with valid specHash"
        )


def _layer_dir(paths: GamePaths, layer: ScaffoldLayer) -> Path:
    mapping = {
        "rules": paths.rules_dir,
        "assets": paths.assets_dir,
        "prototype": paths.prototype_dir,
        "app": paths.app_dir,
    }
    return mapping[layer]


def _build_assets_starter_index() -> str:
    """Minimal compilable entry point so C1 `tsc`/`portal-build` succeeds before C2 asset work."""
    return "export {};\n"


def _build_assets_starter_test(game_id: str) -> str:
    """Starter contract test verifying `slots.json` passes `validateSlotsManifest` from C1."""
    return (
        "import { describe, expect, it } from 'vitest';\n"
        "import { validateSlotsManifest } from '@factory/asset-kit';\n"
        "import rawSlots from '../slots.json' with { type: 'json' };\n\n"
        "describe('slots.json 契约校验', () => {\n"
        "  it('passes validateSlotsManifest with matching gameId', () => {\n"
        "    const manifest = validateSlotsManifest(rawSlots);\n"
        f"    expect(manifest.gameId).toBe({game_id!r});\n"
        "    expect(manifest.slots.length).toBeGreaterThan(0);\n"
        "  });\n"
        "});\n"
    )


def _has_matching_files(directory: Path, patterns: tuple[str, ...]) -> bool:
    return any(any(directory.rglob(pat)) for pat in patterns)


def scaffold_game_layer(
    paths: GamePaths,
    layer: ScaffoldLayer,
    *,
    force: bool = False,
) -> dict[str, Any]:
    """Generate canonical monorepo package configs for a game layer under Gate #1/#2 locks."""
    if layer not in SCAFFOLD_LAYERS:
        raise ValueError(f"Unsupported scaffold layer {layer!r}; expected one of {SCAFFOLD_LAYERS}")

    _ensure_scaffold_permission(paths, layer)

    target_dir = _layer_dir(paths, layer)
    src_dir = target_dir / "src"
    tests_dir = target_dir / "tests"
    src_dir.mkdir(parents=True, exist_ok=True)
    tests_dir.mkdir(parents=True, exist_ok=True)

    sdk_specs = _resolve_layer_sdk_specifiers(paths, layer)
    planned: dict[Path, str] = {
        target_dir / "package.json": _dump_json(
            _build_package_json(paths.game_id, layer, sdk_specs=sdk_specs)
        ),
        target_dir / "tsconfig.json": _dump_json(_build_tsconfig(layer)),
        target_dir / "tsconfig.test.json": _dump_json(_build_tsconfig_test()),
        target_dir / "vitest.config.ts": _build_vitest_config(paths.game_id, layer),
    }

    if layer == "assets":
        if force or not _has_matching_files(src_dir, ("*.ts", "*.tsx")):
            planned[src_dir / "index.ts"] = _build_assets_starter_index()
        if force or not _has_matching_files(tests_dir, ("*.test.ts", "*.test.tsx")):
            planned[tests_dir / "slots.test.ts"] = _build_assets_starter_test(paths.game_id)

    created: list[str] = []
    skipped: list[str] = []
    for file_path, content in planned.items():
        rel = file_path.resolve().relative_to(paths.repo_root.resolve()).as_posix()
        if file_path.exists() and not force:
            skipped.append(rel)
            continue
        atomic_write_text(file_path, content)
        created.append(rel)

    return {
        "gameId": paths.game_id,
        "layer": layer,
        "packageName": f"@game/{paths.game_id}-{layer}",
        "targetDir": target_dir.resolve().relative_to(paths.repo_root.resolve()).as_posix(),
        "createdFiles": created,
        "skippedFiles": skipped,
        "nextHint": (
            "Run `CI=true pnpm install --offline --no-frozen-lockfile` "
            "to link new workspace package(s) before building."
        ),
    }
