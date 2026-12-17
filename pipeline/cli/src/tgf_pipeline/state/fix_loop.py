"""Fix-loop circuit breaker transitions (pass, normalized failure, manual reset)."""

from __future__ import annotations

from tgf_pipeline.hashing import compute_failure_hash, normalize_failure_output
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.schemas import FixAttempt, GateStage, PipelineState, utc_now_iso
from tgf_pipeline.state.store import PipelineStateError, load_state, save_state


def reset_active_fix_loop_counters(state: PipelineState) -> None:
    """Clear active fix-loop stage/counters while preserving audit history."""
    state.fixLoop.stage = None
    state.fixLoop.round = 0
    state.fixLoop.consecutiveSameFailures = 0
    state.fixLoop.lastFailureHash = None


def record_gate_pass(paths: GamePaths, stage: GateStage) -> PipelineState:
    """Clear active fix-loop stage/counters, record passed stage, and advance B -> C1."""
    state = load_state(paths)
    if state.fixLoop.halted:
        raise PipelineStateError(
            "Pipeline is halted by circuit breaker; run reset-fix-loop before recording gate pass"
        )
    now = utc_now_iso()
    reset_active_fix_loop_counters(state)
    state.lastPassedGates[stage] = now
    if stage == "B" and state.phase == "B":
        state.phase = "C1"
    state.updatedAt = now
    save_state(paths, state)
    return state


def record_gate_failure(
    paths: GamePaths,
    stage: GateStage,
    raw_output: str,
    summary: str = "",
) -> PipelineState:
    """Record a normalized gate failure and trip circuit breaker on 2 repeats or maxRounds."""
    state = load_state(paths)
    if state.fixLoop.halted:
        raise PipelineStateError(
            "Pipeline is halted by circuit breaker; run reset-fix-loop before recording failures"
        )
    now = utc_now_iso()
    failure_hash = compute_failure_hash(stage, raw_output)

    if state.fixLoop.stage != stage:
        state.fixLoop.stage = stage
        state.fixLoop.round = 0
        state.fixLoop.consecutiveSameFailures = 0
        state.fixLoop.lastFailureHash = None

    state.fixLoop.round += 1
    if state.fixLoop.lastFailureHash == failure_hash:
        state.fixLoop.consecutiveSameFailures += 1
    else:
        state.fixLoop.consecutiveSameFailures = 1
    state.fixLoop.lastFailureHash = failure_hash

    clean_summary = summary.strip() or normalize_failure_output(raw_output)[:200]
    state.fixLoop.history.append(
        FixAttempt(
            kind="failure",
            round=state.fixLoop.round,
            stage=stage,
            timestamp=now,
            failureHash=failure_hash,
            summary=clean_summary,
        )
    )

    reasons: list[str] = []
    if state.fixLoop.consecutiveSameFailures >= 2:
        reasons.append(
            f"same failure repeated {state.fixLoop.consecutiveSameFailures} consecutive rounds "
            f"({failure_hash})"
        )
    if state.fixLoop.round >= state.fixLoop.maxRounds:
        reasons.append(f"reached max fix rounds ({state.fixLoop.round}/{state.fixLoop.maxRounds})")
    if reasons:
        state.fixLoop.halted = True
        state.fixLoop.haltedReason = (
            f"Circuit breaker tripped in stage {stage}: {'; '.join(reasons)}"
        )

    state.updatedAt = now
    save_state(paths, state)
    return state


def reset_fix_loop(paths: GamePaths, reason: str) -> PipelineState:
    """Manually reset circuit-breaker halt and counters with an audit history entry."""
    clean_reason = reason.strip()
    if not clean_reason:
        raise ValueError("Reset reason must not be empty")

    state = load_state(paths)
    now = utc_now_iso()
    prev_round = state.fixLoop.round
    prev_stage = state.fixLoop.stage

    state.fixLoop.halted = False
    state.fixLoop.haltedReason = None
    reset_active_fix_loop_counters(state)
    state.fixLoop.history.append(
        FixAttempt(
            kind="reset",
            round=prev_round,
            stage=prev_stage,
            timestamp=now,
            failureHash=None,
            summary=clean_reason,
        )
    )
    state.updatedAt = now
    save_state(paths, state)
    return state
