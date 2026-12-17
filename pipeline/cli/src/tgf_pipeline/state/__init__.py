"""State machine package exports."""

from __future__ import annotations

from tgf_pipeline.state.manager import (
    GateApprovalError,
    PipelineStateError,
    StateExistsError,
    StateNotFoundError,
    approve_gate1,
    approve_gate2,
    approve_gate3,
    init_state,
    inspect_status,
    load_state,
    record_gate_failure,
    record_gate_pass,
    reset_fix_loop,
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
