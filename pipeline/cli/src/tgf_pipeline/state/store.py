"""Atomic persistence and domain exceptions for `.pipeline-state.json`."""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

from tgf_pipeline.paths import GamePaths
from tgf_pipeline.schemas import PipelineState, utc_now_iso


class StateExistsError(FileExistsError):
    """Raised when initializing a pipeline state file that already exists."""


class StateNotFoundError(FileNotFoundError):
    """Raised when `.pipeline-state.json` is missing."""


class PipelineStateError(ValueError):
    """Raised when a state machine transition violates current pipeline state."""


class GateApprovalError(PipelineStateError):
    """Raised when a gate approval precondition fails."""


def atomic_write_text(target: Path, content: str) -> None:
    """Write UTF-8 text via same-directory temp file + fsync + os.replace."""
    target.parent.mkdir(parents=True, exist_ok=True)
    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            mode="w",
            encoding="utf-8",
            dir=target.parent,
            prefix=f".{target.name}.",
            suffix=".tmp",
            delete=False,
        ) as handle:
            tmp_path = Path(handle.name)
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(tmp_path, target)
    except Exception:
        if tmp_path is not None and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise


def save_state(paths: GamePaths, state: PipelineState) -> Path:
    """Persist PipelineState atomically as formatted UTF-8 JSON with trailing newline."""
    if state.gameId != paths.game_id:
        raise ValueError(
            f"State gameId {state.gameId!r} does not match target paths gameId {paths.game_id!r}"
        )
    serialized = json.dumps(state.model_dump(mode="json"), indent=2, ensure_ascii=False) + "\n"
    atomic_write_text(paths.state_file, serialized)
    return paths.state_file


def load_state(paths: GamePaths) -> PipelineState:
    """Load and strictly validate `games/<id>/.pipeline-state.json`."""
    if not paths.state_file.is_file():
        raise StateNotFoundError(f"Pipeline state file not found: {paths.state_file}")
    state = PipelineState.model_validate_json(paths.state_file.read_text(encoding="utf-8"))
    if state.gameId != paths.game_id:
        raise ValueError(
            f"State file gameId {state.gameId!r} does not match expected {paths.game_id!r}"
        )
    return state


def init_state(paths: GamePaths, *, force: bool = False) -> PipelineState:
    """Create initial Phase A `.pipeline-state.json` for a game."""
    if paths.state_file.exists() and not force:
        raise StateExistsError(
            f"Pipeline state file already exists: {paths.state_file} (use force=True to overwrite)"
        )
    state = PipelineState(gameId=paths.game_id, updatedAt=utc_now_iso())
    save_state(paths, state)
    return state
