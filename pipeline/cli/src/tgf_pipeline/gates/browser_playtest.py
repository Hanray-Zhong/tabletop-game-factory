"""Validation gate for C1/C2 interactive browser playtest evidence (`c1-browser-playtest.json`)."""

from __future__ import annotations

import hashlib
from collections.abc import Sequence
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from tgf_pipeline.gates.visual import SCREENSHOT_EXTENSIONS
from tgf_pipeline.hashing import compute_app_hash, compute_prototype_hash
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.schemas.browser_playtest import (
    DEFAULT_REQUIRED_ZERO_SCROLL_VIEWPORTS,
    BrowserPlaytestReport,
    PlaytestStage,
)

C1_PLAYTEST_REPORT_NAME = "c1-browser-playtest.json"
C2_PLAYTEST_REPORT_NAME = "c2-browser-playtest.json"


def _sha256_file(file_path: Path) -> str:
    hasher = hashlib.sha256()
    with file_path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            hasher.update(chunk)
    return f"sha256:{hasher.hexdigest()}"


def _has_symlink_under_base(path: Path, base: Path) -> bool:
    """Return True if `path` or any directory component below `base` is a symlink."""
    cur = path
    base_str = str(base)
    while True:
        if cur.is_symlink():
            return True
        if str(cur) == base_str or cur == cur.parent:
            return False
        cur = cur.parent


def _resolve_evidence_file(raw_path: str, paths: GamePaths) -> tuple[Path | None, str | None]:
    candidate = Path(raw_path).expanduser()
    if candidate.is_absolute():
        return None, f"Playtest screenshot path must be repo-relative, got absolute: {raw_path}"
    if any(part == ".." for part in candidate.parts):
        return None, f"Playtest screenshot path must not traverse parent dirs: {raw_path}"
    if candidate.suffix.lower() not in SCREENSHOT_EXTENSIONS:
        return None, f"Playtest screenshot has unsupported image extension: {raw_path}"

    for base in (paths.repo_root, paths.work_dir):
        joined = base / candidate
        if not (joined.exists() or joined.is_symlink()):
            continue
        if _has_symlink_under_base(joined, base):
            return None, f"Playtest screenshot path traverses a symlink: {raw_path}"
        resolved = joined.resolve()
        if not resolved.is_relative_to(base.resolve()):
            return None, f"Playtest screenshot escapes repository root: {raw_path}"
        if resolved.is_file():
            return resolved, None
    return None, f"Playtest screenshot file not found on disk: {raw_path}"


def default_playtest_report_path(paths: GamePaths, stage: PlaytestStage = "C1") -> Path:
    """Return canonical work_dir path for C1 or C2 browser playtest report."""
    name = C1_PLAYTEST_REPORT_NAME if stage == "C1" else C2_PLAYTEST_REPORT_NAME
    return paths.work_dir / name


def _empty_playtest_result(stage: PlaytestStage, errors: list[str]) -> dict[str, Any]:
    return {
        "passed": False,
        "stage": stage,
        "verdict": None,
        "channel": None,
        "hashMatched": False,
        "guidedTutorialPassed": False,
        "tutorialStepsVerified": 0,
        "screenshotCount": 0,
        "severityCounts": {"P0": 0, "P1": 0, "P2": 0, "P3": 0},
        "errors": errors,
    }


def validate_browser_playtest(
    paths: GamePaths,
    *,
    stage: PlaytestStage = "C1",
    report_path: Path | None = None,
    required_viewports: Sequence[str] = DEFAULT_REQUIRED_ZERO_SCROLL_VIEWPORTS,
) -> dict[str, Any]:
    """Validate `BrowserPlaytestReport` against live prototypeHash/appHash and disk screenshots."""
    raw_target = (
        report_path.expanduser()
        if report_path is not None
        else default_playtest_report_path(paths, stage)
    )
    if raw_target.is_symlink():
        return _empty_playtest_result(
            stage, [f"Refusing symlinked browser playtest report: {raw_target}"]
        )
    if report_path is None and _has_symlink_under_base(raw_target, paths.repo_root):
        return _empty_playtest_result(
            stage, [f"Browser playtest report traverses a symlink: {raw_target}"]
        )

    target = raw_target.resolve()
    if report_path is None and not target.is_relative_to(paths.repo_root.resolve()):
        return _empty_playtest_result(
            stage, [f"Browser playtest report escapes repository root: {raw_target}"]
        )
    if not target.is_file():
        return _empty_playtest_result(
            stage, [f"Browser playtest report not found: {target}"]
        )

    try:
        report = BrowserPlaytestReport.model_validate_json(target.read_text(encoding="utf-8"))
    except (ValidationError, ValueError, OSError) as exc:
        return _empty_playtest_result(stage, [f"Invalid browser playtest report: {exc}"])

    errors: list[str] = []
    if report.gameId != paths.game_id:
        errors.append(
            f"Playtest report gameId {report.gameId!r} does not match expected {paths.game_id!r}"
        )
    if report.stage != stage:
        errors.append(f"Playtest report stage {report.stage!r} does not match expected {stage!r}")

    hash_fn = compute_prototype_hash if stage == "C1" else compute_app_hash
    hash_label = "prototypeHash" if stage == "C1" else "appHash"
    hash_matched = False
    try:
        live_hash = hash_fn(paths.game_dir)
        hash_matched = report.artifactHash == live_hash
        if not hash_matched:
            errors.append(
                f"Stale browser playtest {hash_label} "
                f"(report={report.artifactHash}, live={live_hash})"
            )
    except (FileNotFoundError, ValueError) as exc:
        errors.append(f"Cannot compute live {hash_label} for {paths.game_id}: {exc}")

    if not report.guidedTutorialPassed:
        errors.append("Guided interactive tutorial did not pass (guidedTutorialPassed=False)")
    if report.consoleErrors > 0:
        errors.append(f"Non-zero browser console errors reported: {report.consoleErrors}")
    if report.failedNetworkRequests > 0:
        errors.append(
            f"Non-zero failed network requests reported: {report.failedNetworkRequests}"
        )

    reported_vps = {vp.strip().lower() for vp in report.zeroScrollViewports if vp.strip()}
    for req_vp in required_viewports:
        norm_vp = req_vp.strip().lower()
        if norm_vp and norm_vp not in reported_vps:
            errors.append(f"Missing required zero-scroll viewport verification: {req_vp}")

    for shot in report.screenshots:
        resolved_file, path_err = _resolve_evidence_file(shot.path, paths)
        if path_err is not None or resolved_file is None:
            errors.append(path_err or f"Playtest screenshot file not found: {shot.path}")
            continue
        if resolved_file.stat().st_size == 0:
            errors.append(f"Playtest screenshot file is empty: {shot.path}")
            continue
        disk_hash = _sha256_file(resolved_file)
        if disk_hash != shot.sha256:
            errors.append(
                f"Playtest screenshot sha256 mismatch on disk for {shot.label!r} "
                f"(report={shot.sha256}, disk={disk_hash})"
            )

    severity_counts = report.severity_counts()
    if severity_counts["P0"] > 0 or severity_counts["P1"] > 0:
        errors.append(
            f"Blocking playtest findings present: P0={severity_counts['P0']}, "
            f"P1={severity_counts['P1']}"
        )
    if not report.is_approved():
        errors.append(f"Browser playtest verdict is not approved: {report.verdict}")

    passed = len(errors) == 0 and hash_matched and report.is_approved()
    return {
        "passed": passed,
        "stage": stage,
        "verdict": report.verdict,
        "channel": report.channel,
        "hashMatched": hash_matched,
        "guidedTutorialPassed": report.guidedTutorialPassed,
        "tutorialStepsVerified": report.tutorialStepsVerified,
        "screenshotCount": len(report.screenshots),
        "severityCounts": severity_counts,
        "errors": errors,
    }
