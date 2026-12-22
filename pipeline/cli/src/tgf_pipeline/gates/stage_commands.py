"""Deterministic command specifications for pipeline stages B, C1, C2, and D."""

from __future__ import annotations

import sys
from dataclasses import dataclass
from pathlib import Path

from tgf_pipeline.gates.copyright_ngram import match_game_e2e_specs
from tgf_pipeline.paths import GamePaths, resolve_platform_root_from_repo
from tgf_pipeline.schemas.state import ComplianceProfile, GateStage


@dataclass(frozen=True)
class GateCheckSpec:
    """Single external command executed as part of a stage gate."""

    name: str
    command: list[str]
    cwd: Path


def _pnpm_filter(pkg_name: str, script: str, *, include_deps: bool = False) -> list[str]:
    selector = f"{pkg_name}..." if include_deps else pkg_name
    return [
        "pnpm",
        "--config.verify-deps-before-run=false",
        "--filter",
        selector,
        script,
    ]


def _pnpm_exec(*args: str) -> list[str]:
    return ["pnpm", "--config.verify-deps-before-run=false", "exec", *args]


def _append_e2e_specs(
    specs: list[GateCheckSpec],
    root: Path,
    matched_specs: list[Path],
    check_name: str,
) -> None:
    """Rebuild server & portal dist bundles (when present) before invoking Playwright E2E specs."""
    if not matched_specs:
        return
    rel_specs = [spec.relative_to(root).as_posix() for spec in matched_specs]
    if (root / "packages" / "server" / "package.json").is_file():
        specs.append(
            GateCheckSpec(
                "server-build", _pnpm_filter("@factory/server", "build", include_deps=True), root
            )
        )
    if (root / "packages" / "portal" / "package.json").is_file():
        specs.append(
            GateCheckSpec(
                "portal-build", _pnpm_filter("@factory/portal", "build", include_deps=True), root
            )
        )
    specs.append(GateCheckSpec(check_name, _pnpm_exec("playwright", "test", *rel_specs), root))


def _append_shared_registry_checks(
    specs: list[GateCheckSpec],
    root: Path,
    *,
    include_server: bool,
) -> None:
    """Typecheck and lint shared portal/server registries when present in the monorepo."""
    portal_pkg = root / "packages" / "portal" / "package.json"
    portal_reg = root / "packages" / "portal" / "src" / "game-registry.ts"
    if portal_pkg.is_file():
        specs.append(
            GateCheckSpec("portal-typecheck", _pnpm_filter("@factory/portal", "typecheck"), root)
        )
    if portal_reg.is_file():
        specs.append(
            GateCheckSpec(
                "portal-registry-eslint",
                _pnpm_exec("eslint", "--max-warnings", "0", "packages/portal/src/game-registry.ts"),
                root,
            )
        )
    if include_server:
        server_pkg = root / "packages" / "server" / "package.json"
        server_reg = root / "packages" / "server" / "src" / "registry.ts"
        if server_pkg.is_file():
            specs.append(
                GateCheckSpec(
                    "server-typecheck", _pnpm_filter("@factory/server", "typecheck"), root
                )
            )
        if server_reg.is_file():
            specs.append(
                GateCheckSpec(
                    "server-registry-eslint",
                    _pnpm_exec("eslint", "--max-warnings", "0", "packages/server/src/registry.ts"),
                    root,
                )
            )


def _is_prototype_e2e_spec(spec_name: str, gid: str) -> bool:
    return spec_name == f"{gid}-prototype.spec.ts" or spec_name.startswith(f"{gid}-prototype-")


def _collect_prototype_e2e_specs(root: Path, gid: str) -> list[Path]:
    """Match C1 prototype E2E specs (`<gid>-prototype.spec.ts` or `<gid>-prototype-*.spec.ts`)."""
    return [
        spec
        for spec in match_game_e2e_specs(root, gid)
        if _is_prototype_e2e_spec(spec.name, gid)
    ]


def _collect_full_game_e2e_specs(root: Path, gid: str) -> list[Path]:
    """Match C2/D full-game E2E specs excluding C1 prototype specs and longer sibling gameIds."""
    return [
        spec
        for spec in match_game_e2e_specs(root, gid)
        if not _is_prototype_e2e_spec(spec.name, gid)
    ]


def _has_symlink_within(path: Path, base: Path) -> bool:
    cur = path
    base_str = str(base)
    while True:
        if cur.is_symlink():
            return True
        if str(cur) == base_str or cur == cur.parent:
            return False
        cur = cur.parent


def _append_private_mod_c1_e2e(
    specs: list[GateCheckSpec],
    paths: GamePaths,
) -> None:
    """Append `.tgm` prototype packaging and real-shelf Playwright E2E checks for private-mod C1."""
    root = paths.repo_root
    gid = paths.game_id
    platform_root = resolve_platform_root_from_repo(root)
    gate_tgm = paths.work_dir / "c1-gate-prototype.tgm"

    pack_cmd = [
        sys.executable,
        "-m",
        "tgf_pipeline.main",
        "--repo-root",
        str(root),
        "pack-mod",
        "--game",
        gid,
        "--prototype-only",
        "--out",
        str(gate_tgm),
    ]
    if platform_root is not None:
        pack_cmd.extend(["--platform-root", str(platform_root)])
    specs.append(GateCheckSpec("c1-pack-mod", pack_cmd, root))

    custom_e2e = paths.prototype_dir / "scripts" / "verify-c1-e2e.mjs"
    if custom_e2e.exists() or custom_e2e.is_symlink():
        if _has_symlink_within(custom_e2e, root) or not custom_e2e.resolve().is_relative_to(
            root.resolve()
        ):
            raise ValueError(
                f"Refusing symlinked or out-of-repo custom C1 E2E script: {custom_e2e}"
            )
        if not custom_e2e.is_file():
            raise ValueError(f"Custom C1 E2E path is not a regular file: {custom_e2e}")
        e2e_cmd = [
            "node",
            custom_e2e.relative_to(root).as_posix(),
            "--repo-root",
            str(root),
            "--game",
            gid,
            "--tgm",
            str(gate_tgm),
        ]
        if platform_root is not None:
            e2e_cmd.extend(["--platform-root", str(platform_root)])
        specs.append(GateCheckSpec("c1-mod-e2e", e2e_cmd, root))
        return

    generic_e2e = (
        platform_root / "scripts" / "verify-mod-c1-e2e.mjs" if platform_root is not None else None
    )
    if generic_e2e is None or not generic_e2e.is_file() or generic_e2e.is_symlink():
        raise FileNotFoundError(
            "Cannot locate C1 Mod E2E verifier script "
            f"(checked {custom_e2e} and platform scripts/verify-mod-c1-e2e.mjs). "
            "Configure platformRoot in .tgf-repo.json or pass --skip-e2e for offline unit runs."
        )
    e2e_cmd = [
        "node",
        str(generic_e2e),
        "--repo-root",
        str(root),
        "--game",
        gid,
        "--tgm",
        str(gate_tgm),
        "--platform-root",
        str(platform_root),
    ]
    specs.append(GateCheckSpec("c1-mod-e2e", e2e_cmd, root))


def build_stage_commands(
    paths: GamePaths,
    stage: GateStage,
    *,
    profile: ComplianceProfile | None = None,
    skip_e2e: bool = False,
) -> list[GateCheckSpec]:
    """Build deterministic command check specifications for stages B, C1, C2, or D."""
    gid = paths.game_id
    root = paths.repo_root

    if stage == "B":
        rules_pkg = f"@game/{gid}-rules"
        return [
            GateCheckSpec(
                "rules-build", _pnpm_filter(rules_pkg, "build", include_deps=True), root
            ),
            GateCheckSpec("rules-typecheck", _pnpm_filter(rules_pkg, "typecheck"), root),
            GateCheckSpec(
                "rules-eslint",
                _pnpm_exec("eslint", "--max-warnings", "0", f"games/{gid}/rules"),
                root,
            ),
            GateCheckSpec(
                "clause-coverage",
                ["node", "scripts/check-clause-coverage.mjs", gid],
                root,
            ),
            GateCheckSpec(
                "rules-vitest",
                _pnpm_exec("vitest", "run", "--maxWorkers=1", f"games/{gid}/rules"),
                root,
            ),
        ]

    if stage == "C1":
        proto_pkg = f"@game/{gid}-prototype"
        specs = [
            GateCheckSpec(
                "prototype-build", _pnpm_filter(proto_pkg, "build", include_deps=True), root
            ),
            GateCheckSpec("prototype-typecheck", _pnpm_filter(proto_pkg, "typecheck"), root),
            GateCheckSpec(
                "prototype-eslint",
                _pnpm_exec("eslint", "--max-warnings", "0", f"games/{gid}/prototype"),
                root,
            ),
            GateCheckSpec(
                "prototype-vitest",
                _pnpm_exec("vitest", "run", "--maxWorkers=1", f"games/{gid}/prototype"),
                root,
            ),
        ]
        _append_shared_registry_checks(specs, root, include_server=False)
        if not skip_e2e:
            proto_e2e = _collect_prototype_e2e_specs(root, gid)
            _append_e2e_specs(specs, root, proto_e2e, "c1-playwright")
            if profile == "private-mod":
                _append_private_mod_c1_e2e(specs, paths)
        return specs

    if stage == "C2":
        assets_pkg = f"@game/{gid}-assets"
        app_pkg = f"@game/{gid}-app"
        specs = [
            GateCheckSpec(
                "assets-build", _pnpm_filter(assets_pkg, "build", include_deps=True), root
            ),
            GateCheckSpec("app-build", _pnpm_filter(app_pkg, "build", include_deps=True), root),
            GateCheckSpec("assets-typecheck", _pnpm_filter(assets_pkg, "typecheck"), root),
            GateCheckSpec("app-typecheck", _pnpm_filter(app_pkg, "typecheck"), root),
            GateCheckSpec(
                "c2-eslint",
                _pnpm_exec(
                    "eslint",
                    "--max-warnings",
                    "0",
                    f"games/{gid}/assets",
                    f"games/{gid}/app",
                ),
                root,
            ),
            GateCheckSpec(
                "c2-vitest",
                _pnpm_exec(
                    "vitest",
                    "run",
                    "--maxWorkers=1",
                    f"games/{gid}/assets",
                    f"games/{gid}/app",
                ),
                root,
            ),
        ]
        _append_shared_registry_checks(specs, root, include_server=True)
        if not skip_e2e:
            matched_specs = _collect_full_game_e2e_specs(root, gid)
            _append_e2e_specs(specs, root, matched_specs, "c2-playwright")
        return specs

    if stage == "D":
        rules_pkg = f"@game/{gid}-rules"
        app_pkg = f"@game/{gid}-app"
        specs = [
            GateCheckSpec(
                "rules-build", _pnpm_filter(rules_pkg, "build", include_deps=True), root
            ),
            GateCheckSpec("rules-typecheck", _pnpm_filter(rules_pkg, "typecheck"), root),
            GateCheckSpec(
                "clause-coverage",
                ["node", "scripts/check-clause-coverage.mjs", gid],
                root,
            ),
        ]
        if (paths.app_dir / "package.json").is_file():
            specs.extend(
                [
                    GateCheckSpec(
                        "app-build", _pnpm_filter(app_pkg, "build", include_deps=True), root
                    ),
                    GateCheckSpec("app-typecheck", _pnpm_filter(app_pkg, "typecheck"), root),
                ]
            )
        specs.extend(
            [
                GateCheckSpec(
                    "game-eslint",
                    _pnpm_exec("eslint", "--max-warnings", "0", f"games/{gid}"),
                    root,
                ),
                GateCheckSpec(
                    "game-vitest",
                    _pnpm_exec("vitest", "run", "--maxWorkers=1", f"games/{gid}"),
                    root,
                ),
            ]
        )
        _append_shared_registry_checks(specs, root, include_server=True)
        if not skip_e2e:
            matched_specs = _collect_full_game_e2e_specs(root, gid)
            _append_e2e_specs(specs, root, matched_specs, "d-playwright")
        return specs

    raise ValueError(f"Unsupported gate stage: {stage!r}")
