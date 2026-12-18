"""Atomic persistence and domain exceptions for `.pipeline-state.json`."""

from __future__ import annotations

import json
import os
import tempfile
from pathlib import Path

from tgf_pipeline.paths import GamePaths, is_public_platform_repo
from tgf_pipeline.schemas import (
    COMPLIANCE_PROFILES,
    ComplianceProfile,
    PipelineState,
    utc_now_iso,
)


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
    if paths.state_file.is_symlink():
        raise PipelineStateError(f"Symlinked pipeline state file is forbidden: {paths.state_file}")
    if not paths.state_file.is_file():
        raise StateNotFoundError(f"Pipeline state file not found: {paths.state_file}")
    state = PipelineState.model_validate_json(paths.state_file.read_text(encoding="utf-8"))
    if state.gameId != paths.game_id:
        raise ValueError(
            f"State file gameId {state.gameId!r} does not match expected {paths.game_id!r}"
        )
    return state


def init_state(
    paths: GamePaths,
    *,
    force: bool = False,
    profile: ComplianceProfile = "public-1a",
) -> PipelineState:
    """Create initial Phase A `.pipeline-state.json` for a game."""
    if profile not in COMPLIANCE_PROFILES:
        raise ValueError(
            f"Unsupported compliance profile {profile!r}; expected one of {COMPLIANCE_PROFILES}"
        )
    if profile == "private-mod" and is_public_platform_repo(paths.repo_root):
        raise PipelineStateError(
            "Cannot initialize profile 'private-mod' inside the public platform repository "
            "(packages/portal + packages/server detected). "
            "Use 'tgf-pipeline init-private-repo --target <dir>' to create a private game repo."
        )
    if paths.state_file.is_symlink():
        raise PipelineStateError(f"Symlinked pipeline state file is forbidden: {paths.state_file}")
    if paths.state_file.exists():
        if not force:
            raise StateExistsError(
                f"Pipeline state file already exists: {paths.state_file} "
                "(use force=True to overwrite)"
            )
        if profile == "private-mod":
            try:
                existing = PipelineState.model_validate_json(
                    paths.state_file.read_text(encoding="utf-8")
                )
            except Exception as exc:
                raise PipelineStateError(
                    "Refusing to overwrite unreadable pipeline state with 'private-mod': "
                    f"{exc}"
                ) from exc
            if existing.profile == "public-1a":
                raise PipelineStateError(
                    f"Cannot downgrade persisted 'public-1a' game {paths.game_id!r} "
                    "to 'private-mod' via --force"
                )
    state = PipelineState(gameId=paths.game_id, profile=profile, updatedAt=utc_now_iso())
    save_state(paths, state)
    return state
