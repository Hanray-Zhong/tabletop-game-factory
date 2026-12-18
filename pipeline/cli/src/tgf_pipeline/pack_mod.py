"""Deterministic `.tgm` Mod packaging and atomic verified output (`pack-mod`)."""

from __future__ import annotations

import json
import os
import re
import subprocess
import tempfile
from pathlib import Path
from typing import Any

from tgf_pipeline.gates.copyright import run_copyright_check
from tgf_pipeline.hashing import compute_prototype_hash, compute_spec_hash
from tgf_pipeline.paths import GamePaths, is_public_platform_repo
from tgf_pipeline.phase_a.templates import render_template
from tgf_pipeline.schemas import PipelineState, PublicSummaryFile, SlotsFile
from tgf_pipeline.state.store import GateApprovalError, PipelineStateError, load_state
from tgf_pipeline.tgm_verify import verify_tgm_archive_integrity

__all__ = [
    "DEFAULT_PACK_TIMEOUT_SECONDS",
    "RENDERER_KINDS",
    "SEMVER_RE",
    "infer_renderer_kind",
    "pack_game_mod",
    "resolve_platform_root",
    "verify_tgm_archive_integrity",
]

SEMVER_RE = re.compile(
    r"\A(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?"
    r"(?:\+[0-9A-Za-z-]+(?:\.[0-9A-Za-z-]+)*)?\Z"
)
RENDERER_KINDS: tuple[str, ...] = ("canvas-2d", "webgl-2d", "webgl-3d", "spatial-dom")
DEFAULT_PACK_TIMEOUT_SECONDS = 180


def resolve_platform_root(paths: GamePaths, explicit_platform_root: Path | None = None) -> Path:
    """Locate the platform repository containing `scripts/pack-mod.mjs` and `@factory/asset-kit`."""
    candidates: list[Path] = []
    if explicit_platform_root is not None:
        candidates.append(explicit_platform_root.expanduser().resolve())
    else:
        candidates.append(paths.repo_root)
        # Editable install under `<platform>/pipeline/cli/src/tgf_pipeline/pack_mod.py`
        module_platform = Path(__file__).resolve().parents[4]
        if module_platform not in candidates:
            candidates.append(module_platform)

    for candidate in candidates:
        if (candidate / "scripts" / "pack-mod.mjs").is_file():
            return candidate

    searched = ", ".join(str(c) for c in candidates)
    raise FileNotFoundError(
        f"Cannot locate platform scripts/pack-mod.mjs (searched: {searched}). "
        "Pass --platform-root pointing to the tabletop-game-factory repository."
    )


def infer_renderer_kind(rendering_stack: str | None) -> str:
    """Map Phase A `renderingStack` string to a canonical `.tgm` `rendererKind`."""
    if not rendering_stack:
        return "canvas-2d"
    lowered = rendering_stack.lower()
    if "three" in lowered or "3d" in lowered:
        return "webgl-3d"
    if "pixi" in lowered or "phaser" in lowered or "webgl" in lowered:
        return "webgl-2d"
    if "dom" in lowered or "svg" in lowered or "html-spatial" in lowered:
        return "spatial-dom"
    return "canvas-2d"


def _infer_version(paths: GamePaths, explicit_version: str | None) -> str:
    if explicit_version is not None:
        cleaned = explicit_version.strip()
        if not SEMVER_RE.fullmatch(cleaned):
            raise ValueError(f"Invalid semver --version {explicit_version!r}")
        return cleaned
    rules_pkg = paths.rules_dir / "package.json"
    if rules_pkg.is_file():
        try:
            parsed = json.loads(rules_pkg.read_text(encoding="utf-8"))
            raw = parsed.get("version")
            if isinstance(raw, str) and SEMVER_RE.fullmatch(raw.strip()):
                return raw.strip()
        except (OSError, ValueError):
            pass
    return "0.1.0"


def _infer_title_and_subtitle(
    paths: GamePaths,
    explicit_title: str | None,
    explicit_subtitle: str | None,
) -> tuple[str, str]:
    strings: dict[str, str] = {}
    if paths.slots_file.is_file():
        slots_doc = SlotsFile.model_validate_json(paths.slots_file.read_text(encoding="utf-8"))
        strings = dict(slots_doc.defaultStrings)

    title = (explicit_title or "").strip() or strings.get("GAME_TITLE", "").strip() or paths.game_id
    subtitle = (explicit_subtitle or "").strip()
    if not subtitle and paths.public_summary_file.is_file():
        try:
            summary_doc = PublicSummaryFile.model_validate_json(
                paths.public_summary_file.read_text(encoding="utf-8")
            )
            subtitle = render_template(summary_doc.titleTemplate, strings).strip()
        except (OSError, ValueError):
            subtitle = ""
    if not subtitle:
        subtitle = f"{title} 桌游 Mod"
    return title, subtitle


def _has_app_entry(paths: GamePaths) -> bool:
    return any(
        (paths.app_dir / rel).is_file()
        for rel in ("src/index.ts", "src/index.tsx", "dist/index.js")
    )


def _verify_pack_prerequisites(
    paths: GamePaths,
    state: PipelineState,
    *,
    prototype_only: bool,
) -> None:
    if state.fixLoop.halted:
        raise PipelineStateError(
            "Pipeline is halted by circuit breaker; run reset-fix-loop before packing a .tgm mod"
        )
    if not state.gate1.approved or not state.gate1.specHash:
        raise GateApprovalError("Cannot pack .tgm mod before Gate #1 is approved")
    try:
        live_spec_hash = compute_spec_hash(paths.game_dir)
    except (FileNotFoundError, ValueError) as exc:
        raise GateApprovalError(f"Cannot verify Gate #1 specHash: {exc}") from exc
    if live_spec_hash != state.gate1.specHash:
        raise GateApprovalError(
            f"Gate #1 specHash drift detected (expected {state.gate1.specHash}, "
            f"live {live_spec_hash})"
        )

    if not prototype_only and _has_app_entry(paths):
        if not state.gate2.approved or not state.gate2.prototypeHash:
            raise GateApprovalError(
                "Cannot pack full app.mjs before Gate #2 is approved "
                "(pass --prototype-only to package a C1 prototype .tgm)"
            )
        try:
            live_proto_hash = compute_prototype_hash(paths.game_dir)
        except (FileNotFoundError, ValueError) as exc:
            raise GateApprovalError(f"Cannot verify Gate #2 prototypeHash: {exc}") from exc
        if live_proto_hash != state.gate2.prototypeHash:
            raise GateApprovalError(
                f"Gate #2 prototypeHash drift detected (expected {state.gate2.prototypeHash}, "
                f"live {live_proto_hash})"
            )


def _is_within_dir(candidate: Path, base_dir: Path) -> bool:
    try:
        candidate.relative_to(base_dir)
        return True
    except ValueError:
        return False


def _validate_output_path(
    raw_out: Path | None,
    paths: GamePaths,
    platform_root: Path,
    version: str,
) -> Path:
    """Resolve and enforce safe `.tgm` destination (never inside tracked repo source trees)."""
    if raw_out is None:
        return (paths.repo_root / "data" / "mods" / f"{paths.game_id}-v{version}.tgm").resolve()

    expanded = raw_out.expanduser()
    if expanded.is_symlink():
        raise ValueError(f"Refusing to write .tgm through symlink output path: {expanded}")
    resolved = expanded.resolve()
    if resolved.suffix.lower() != ".tgm":
        raise ValueError(f"Output path must end with .tgm, got {resolved}")

    repo_root = paths.repo_root.resolve()
    if _is_within_dir(resolved, repo_root):
        allowed_data = (repo_root / "data").resolve()
        if not _is_within_dir(resolved, allowed_data):
            raise ValueError(
                f"Output .tgm inside repository must be placed under data/ (gitignored), "
                f"refusing path {resolved}"
            )

    plat_root = platform_root.resolve()
    if _is_within_dir(resolved, plat_root):
        plat_data = (plat_root / "data").resolve()
        if not _is_within_dir(resolved, plat_data):
            raise ValueError(
                f"Output .tgm inside platform repository must be placed under data/ (gitignored), "
                f"refusing path {resolved}"
            )

    if is_public_platform_repo(resolved.parent) and not _is_within_dir(
        resolved, (plat_root / "data").resolve()
    ):
        raise ValueError(f"Refusing to write .tgm inside public platform repo tree: {resolved}")

    return resolved


def pack_game_mod(
    paths: GamePaths,
    *,
    version: str | None = None,
    out_path: Path | None = None,
    prototype_only: bool = False,
    title: str | None = None,
    subtitle: str | None = None,
    player_range: str | None = None,
    min_players: int | None = None,
    max_players: int | None = None,
    renderer_kind: str | None = None,
    sdk_version: str | None = None,
    platform_root: Path | None = None,
    timeout: int = DEFAULT_PACK_TIMEOUT_SECONDS,
) -> dict[str, Any]:
    """Validate compliance & locks, invoke `scripts/pack-mod.mjs`, and atomically verify `.tgm`."""
    state = load_state(paths)
    _verify_pack_prerequisites(paths, state, prototype_only=prototype_only)

    copyright_report = run_copyright_check(paths.repo_root, game_id=paths.game_id)
    if not copyright_report.passed:
        error_details = "; ".join(
            f"[{f.check}] {f.path}: {f.message}"
            for f in copyright_report.findings
            if f.severity == "error"
        )
        raise PipelineStateError(f"Compliance check failed before pack-mod: {error_details}")

    resolved_platform = resolve_platform_root(paths, platform_root)
    pack_script = resolved_platform / "scripts" / "pack-mod.mjs"
    asset_kit_dist = resolved_platform / "packages" / "asset-kit" / "dist" / "index.js"
    if not asset_kit_dist.is_file():
        raise FileNotFoundError(
            f"Missing built @factory/asset-kit bundle at {asset_kit_dist}. "
            "Run `pnpm --filter @factory/asset-kit build` in the platform repo first."
        )

    resolved_version = _infer_version(paths, version)
    resolved_title, resolved_subtitle = _infer_title_and_subtitle(paths, title, subtitle)
    resolved_renderer = renderer_kind or infer_renderer_kind(state.renderingStack)
    if resolved_renderer not in RENDERER_KINDS:
        raise ValueError(
            f"Unsupported renderer_kind {resolved_renderer!r}; expected one of {RENDERER_KINDS}"
        )

    target_out = _validate_output_path(out_path, paths, resolved_platform, resolved_version)
    target_out.parent.mkdir(parents=True, exist_ok=True)

    fd, tmp_name = tempfile.mkstemp(
        prefix=f".{target_out.stem}.",
        suffix=".tmp.tgm",
        dir=target_out.parent,
    )
    os.close(fd)
    tmp_out = Path(tmp_name)

    try:
        cmd: list[str] = [
            "node",
            str(pack_script),
            "--game-dir",
            str(paths.game_dir),
            "--game-id",
            paths.game_id,
            "--out",
            str(tmp_out),
            "--title",
            resolved_title,
            "--subtitle",
            resolved_subtitle,
            "--version",
            resolved_version,
            "--renderer-kind",
            resolved_renderer,
            "--profile",
            state.profile,
        ]
        if player_range:
            cmd.extend(["--player-range", player_range])
        if min_players is not None:
            cmd.extend(["--min-players", str(min_players)])
        if max_players is not None:
            cmd.extend(["--max-players", str(max_players)])
        if sdk_version:
            cmd.extend(["--sdk-version", sdk_version])
        if prototype_only:
            cmd.append("--prototype-only")

        proc = subprocess.run(
            cmd,
            cwd=resolved_platform,
            capture_output=True,
            text=True,
            check=False,
            timeout=timeout,
        )
        if proc.returncode != 0:
            detail = (proc.stderr or proc.stdout or f"exit code {proc.returncode}").strip()
            raise RuntimeError(f"scripts/pack-mod.mjs failed: {detail}")

        verified = verify_tgm_archive_integrity(
            tmp_out,
            expected_game_id=paths.game_id,
            expected_profile=state.profile,
            prototype_only=prototype_only,
        )
        os.replace(tmp_out, target_out)
    except Exception:
        tmp_out.unlink(missing_ok=True)
        raise

    manifest = verified["manifest"]
    warnings = [f.to_dict() for f in copyright_report.findings if f.severity == "warning"]

    return {
        "ok": True,
        "gameId": paths.game_id,
        "profile": state.profile,
        "version": manifest["version"],
        "title": manifest["title"],
        "rendererKind": manifest["rendererKind"],
        "prototypeOnly": prototype_only,
        "outPath": str(target_out),
        "bytes": verified["bytes"],
        "archiveSha256": verified["archiveSha256"],
        "entries": manifest["entries"],
        "verifiedFilesCount": verified["verifiedFilesCount"],
        "complianceWarnings": warnings,
    }
