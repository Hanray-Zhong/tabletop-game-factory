"""Pipeline status inspection and Gate #1/#2/#3 approval lock transitions."""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

from pydantic import ValidationError

from tgf_pipeline.hashing import (
    collect_source_rel_paths,
    compute_app_hash,
    compute_prototype_hash,
    compute_spec_hash,
    hash_file_manifest,
)
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.schemas import (
    AmbiguitiesFile,
    ClausesFile,
    Gate1Lock,
    Gate2Lock,
    Gate3Lock,
    PipelineState,
    PipelineStatusReport,
    PublicSummaryFile,
    SlotsFile,
    utc_now_iso,
)
from tgf_pipeline.state.fix_loop import (
    record_gate_failure,
    record_gate_pass,
    reset_active_fix_loop_counters,
    reset_fix_loop,
)
from tgf_pipeline.state.store import (
    GateApprovalError,
    PipelineStateError,
    StateExistsError,
    StateNotFoundError,
    init_state,
    load_state,
    save_state,
)

__all__ = [
    "GateApprovalError",
    "PipelineStateError",
    "StateExistsError",
    "StateNotFoundError",
    "approve_gate1",
    "approve_gate2",
    "approve_gate3",
    "init_state",
    "inspect_status",
    "load_state",
    "record_gate_failure",
    "record_gate_pass",
    "reset_fix_loop",
    "save_state",
]


def _safe_compute_hash(fn: Callable[[Path], str], game_dir: Path) -> str | None:
    try:
        return fn(game_dir)
    except (FileNotFoundError, ValueError):
        return None


def _load_validated_json(file_path: Path, model_cls: type[Any], expected_game_id: str) -> Any:
    if not file_path.is_file():
        raise GateApprovalError(f"Required spec file missing: {file_path}")
    try:
        doc = model_cls.model_validate_json(file_path.read_text(encoding="utf-8"))
    except (ValidationError, ValueError) as exc:
        raise GateApprovalError(f"Schema validation failed for {file_path.name}: {exc}") from exc
    if doc.gameId != expected_game_id:
        raise GateApprovalError(
            f"{file_path.name} gameId {doc.gameId!r} does not match expected {expected_game_id!r}"
        )
    return doc


def _run_copyright_checker(
    paths: GamePaths,
    copyright_checker: Callable[[GamePaths], Any] | None,
) -> None:
    if copyright_checker is None:
        return
    try:
        result = copyright_checker(paths)
    except GateApprovalError:
        raise
    except Exception as exc:
        raise GateApprovalError(f"Copyright check failed: {exc}") from exc

    if result is False:
        raise GateApprovalError("Copyright check failed")
    if isinstance(result, dict):
        if result.get("passed", result.get("ok", True)) is False:
            detail = result.get("summary") or result.get("violations") or "violations detected"
            raise GateApprovalError(f"Copyright check failed: {detail}")
    elif (
        (hasattr(result, "passed") and result.passed is False)
        or (hasattr(result, "ok") and result.ok is False)
    ):
        detail = getattr(result, "summary", None) or getattr(result, "violations", "violations")
        raise GateApprovalError(f"Copyright check failed: {detail}")


def _inspect_spec_files(paths: GamePaths, *, require_present: bool) -> tuple[int, list[str]]:
    spec_checks: tuple[tuple[Path, type[Any]], ...] = (
        (paths.clauses_file, ClausesFile),
        (paths.ambiguities_file, AmbiguitiesFile),
        (paths.public_summary_file, PublicSummaryFile),
        (paths.slots_file, SlotsFile),
    )
    open_ambiguities = 0
    spec_errors: list[str] = []

    for file_path, model_cls in spec_checks:
        if not file_path.is_file():
            if require_present:
                spec_errors.append(f"{file_path.name} missing")
            continue
        try:
            doc = model_cls.model_validate_json(file_path.read_text(encoding="utf-8"))
        except (ValidationError, ValueError, OSError) as exc:
            spec_errors.append(f"{file_path.name} invalid: {exc}")
            continue
        if doc.gameId != paths.game_id:
            spec_errors.append(
                f"{file_path.name} gameId mismatch: expected {paths.game_id!r}, got {doc.gameId!r}"
            )
            continue
        if model_cls is AmbiguitiesFile:
            open_ambiguities = sum(1 for item in doc.items if item.status == "open")

    return open_ambiguities, spec_errors


def inspect_status(paths: GamePaths) -> PipelineStatusReport:
    """Compute live pipeline status including hash validity and edit permissions."""
    state_exists = paths.state_file.is_file()
    state = load_state(paths) if state_exists else PipelineState(gameId=paths.game_id)

    live_spec_hash = _safe_compute_hash(compute_spec_hash, paths.game_dir)
    live_proto_hash = _safe_compute_hash(compute_prototype_hash, paths.game_dir)
    live_app_hash = _safe_compute_hash(compute_app_hash, paths.game_dir)

    open_ambiguities, spec_errors = _inspect_spec_files(
        paths, require_present=bool(state_exists and state.gate1.approved)
    )

    spec_hash_valid = bool(
        state_exists
        and state.gate1.approved
        and state.gate1.specHash is not None
        and live_spec_hash == state.gate1.specHash
    )
    proto_hash_valid = bool(
        state_exists
        and state.gate2.approved
        and state.gate2.prototypeHash is not None
        and live_proto_hash == state.gate2.prototypeHash
    )

    halted = state.fixLoop.halted
    can_edit_rules = bool(state_exists and not halted and spec_hash_valid)
    can_edit_app = bool(can_edit_rules and proto_hash_valid)

    return PipelineStatusReport(
        gameId=paths.game_id,
        stateExists=state_exists,
        profile=state.profile,
        phase=state.phase,
        renderingStack=state.renderingStack,
        gate1Approved=state.gate1.approved,
        gate2Approved=state.gate2.approved,
        gate3Approved=state.gate3.approved,
        specHashValid=spec_hash_valid,
        prototypeHashValid=proto_hash_valid,
        liveSpecHash=live_spec_hash,
        livePrototypeHash=live_proto_hash,
        liveAppHash=live_app_hash,
        openAmbiguitiesCount=open_ambiguities,
        halted=halted,
        haltedReason=state.fixLoop.haltedReason,
        fixLoopRound=state.fixLoop.round,
        fixLoopMaxRounds=state.fixLoop.maxRounds,
        consecutiveSameFailures=state.fixLoop.consecutiveSameFailures,
        canEditRulesSrc=can_edit_rules,
        canEditAppSrc=can_edit_app,
        lastPassedGates=dict(state.lastPassedGates),
        specErrors=spec_errors,
    )


def _ensure_not_halted(state: PipelineState) -> None:
    if state.fixLoop.halted:
        raise GateApprovalError(
            "Pipeline is halted by circuit breaker; run reset-fix-loop before proceeding"
        )


def _ensure_live_gate1_valid(paths: GamePaths, state: PipelineState) -> str:
    if not state.gate1.approved or not state.gate1.specHash:
        raise GateApprovalError("Gate #1 is not approved")
    try:
        live_spec_hash = compute_spec_hash(paths.game_dir)
    except (FileNotFoundError, ValueError) as exc:
        raise GateApprovalError(f"Cannot verify Gate #1 specHash: {exc}") from exc
    if live_spec_hash != state.gate1.specHash:
        raise GateApprovalError(
            f"Gate #1 specHash mismatch (expected {state.gate1.specHash}, live {live_spec_hash})"
        )
    return live_spec_hash


def _ensure_live_gate2_valid(paths: GamePaths, state: PipelineState) -> str:
    if not state.gate2.approved or not state.gate2.prototypeHash:
        raise GateApprovalError("Gate #2 is not approved")
    try:
        live_proto_hash = compute_prototype_hash(paths.game_dir)
    except (FileNotFoundError, ValueError) as exc:
        raise GateApprovalError(f"Cannot verify Gate #2 prototypeHash: {exc}") from exc
    if live_proto_hash != state.gate2.prototypeHash:
        raise GateApprovalError(
            "Gate #2 prototypeHash mismatch "
            f"(expected {state.gate2.prototypeHash}, live {live_proto_hash})"
        )
    return live_proto_hash


def approve_gate1(
    paths: GamePaths,
    rendering_stack: str,
    copyright_checker: Callable[[GamePaths], Any] | None = None,
) -> PipelineState:
    """Validate Phase A artifacts, enforce zero open ambiguities, and lock Gate #1."""
    stack = rendering_stack.strip()
    if not stack:
        raise GateApprovalError("rendering_stack must not be empty")

    state = load_state(paths)
    _ensure_not_halted(state)

    _load_validated_json(paths.clauses_file, ClausesFile, paths.game_id)
    ambiguities: AmbiguitiesFile = _load_validated_json(
        paths.ambiguities_file, AmbiguitiesFile, paths.game_id
    )
    _load_validated_json(paths.public_summary_file, PublicSummaryFile, paths.game_id)
    _load_validated_json(paths.slots_file, SlotsFile, paths.game_id)

    open_ids = [item.ambiguityId for item in ambiguities.items if item.status == "open"]
    if open_ids:
        raise GateApprovalError(
            f"Cannot approve Gate #1: {len(open_ids)} open ambiguities remain "
            f"({', '.join(open_ids)})"
        )

    _run_copyright_checker(paths, copyright_checker)

    spec_hash = compute_spec_hash(paths.game_dir)
    now = utc_now_iso()
    if state.gate1.specHash != spec_hash:
        state.gate2 = Gate2Lock()
        state.gate3 = Gate3Lock()

    state.renderingStack = stack
    state.gate1 = Gate1Lock(
        approved=True,
        approvedAt=now,
        specHash=spec_hash,
        renderingStack=stack,
    )
    state.phase = "B"
    state.lastPassedGates["A"] = now
    reset_active_fix_loop_counters(state)
    state.updatedAt = now
    save_state(paths, state)
    return state


def approve_gate2(
    paths: GamePaths,
    *,
    require_browser_playtest: bool = False,
    allow_manual_override: bool = False,
) -> PipelineState:
    """Verify Gate #1 lock, non-empty `prototype/src/`, and optional browser playtest evidence."""
    if require_browser_playtest and allow_manual_override:
        raise ValueError(
            "Cannot combine --require-browser-playtest and --allow-manual-override"
        )
    state = load_state(paths)
    _ensure_not_halted(state)
    _ensure_live_gate1_valid(paths, state)

    proto_files = collect_source_rel_paths(paths.game_dir, "prototype/src")
    if not proto_files:
        raise GateApprovalError(
            f"Cannot approve Gate #2: {paths.prototype_src_dir} contains no source files"
        )

    if not allow_manual_override:
        from tgf_pipeline.gates.browser_playtest import (
            default_playtest_report_path,
            validate_browser_playtest,
        )

        report_file = default_playtest_report_path(paths, "C1")
        if require_browser_playtest or report_file.exists() or report_file.is_symlink():
            playtest_res = validate_browser_playtest(paths, stage="C1")
            if not playtest_res["passed"]:
                detail = "; ".join(playtest_res["errors"]) or "validation failed"
                raise GateApprovalError(
                    f"Cannot approve Gate #2: C1 browser playtest validation failed ({detail})"
                )

    proto_hash = hash_file_manifest(paths.game_dir, proto_files)
    now = utc_now_iso()
    if state.gate2.prototypeHash != proto_hash:
        state.gate3 = Gate3Lock()

    state.gate2 = Gate2Lock(approved=True, approvedAt=now, prototypeHash=proto_hash)
    state.phase = "C2"
    state.lastPassedGates["C1"] = now
    reset_active_fix_loop_counters(state)
    state.updatedAt = now
    save_state(paths, state)
    return state


def approve_gate3(paths: GamePaths, playtest_report_ref: str | None = None) -> PipelineState:
    """Verify live Gate #1 and Gate #2 locks, then sign off Gate #3 into Phase D."""
    state = load_state(paths)
    _ensure_not_halted(state)
    _ensure_live_gate1_valid(paths, state)
    _ensure_live_gate2_valid(paths, state)

    live_app_hash = _safe_compute_hash(compute_app_hash, paths.game_dir)
    now = utc_now_iso()
    report_ref = (
        playtest_report_ref.strip()
        if isinstance(playtest_report_ref, str) and playtest_report_ref.strip()
        else None
    )
    state.gate3 = Gate3Lock(
        approved=True,
        approvedAt=now,
        appHash=live_app_hash,
        playtestReportRef=report_ref,
    )
    state.phase = "D"
    state.lastPassedGates["C2"] = now
    reset_active_fix_loop_counters(state)
    state.updatedAt = now
    save_state(paths, state)
    return state
