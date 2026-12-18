"""Local private UUID game registry mapping de-themed gameIds to private input directories."""

from __future__ import annotations

import json
import re
import uuid
from pathlib import Path
from typing import Literal

from pydantic import Field, field_validator

from tgf_pipeline.paths import GamePaths, validate_game_id
from tgf_pipeline.schemas.state import StrictContractModel, utc_now_iso
from tgf_pipeline.state.store import atomic_write_text

UUID_V4_RE = re.compile(
    r"\A[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\Z"
)
REGISTRY_REL_PATH = Path("data") / "pipeline" / "game-registry.local.json"


def generate_game_uuid() -> str:
    """Generate a canonical lowercase RFC 4122 UUID v4 suitable as a 1A-clean gameId."""
    return str(uuid.uuid4())


def is_uuid_game_id(game_id: str) -> bool:
    """Return True if game_id is a canonical lowercase RFC 4122 UUID v4."""
    return isinstance(game_id, str) and bool(UUID_V4_RE.fullmatch(game_id))


def registry_file_path(repo_root: Path) -> Path:
    """Return the local private (gitignored) registry JSON path for a repository root."""
    return repo_root.expanduser().resolve() / REGISTRY_REL_PATH


def _parent_main_repo_root(repo_root: Path) -> Path | None:
    """If repo_root is inside `<main>/.worktrees/<slug>`, return `<main>`, else None."""
    resolved = repo_root.expanduser().resolve()
    if resolved.parent.name != ".worktrees":
        return None
    candidate = resolved.parent.parent
    if (candidate / "pnpm-workspace.yaml").is_file() and (candidate / "AGENTS.md").is_file():
        return candidate
    return None


def _is_within(path: Path, base: Path) -> bool:
    try:
        path.resolve().relative_to(base.resolve())
        return True
    except ValueError:
        return False


def _normalize_stored_input_dir(repo_root: Path, raw_input_dir: Path | str) -> str:
    """Normalize inputDir to a repo-relative POSIX path when inside repo_root, else absolute."""
    resolved_root = repo_root.expanduser().resolve()
    candidate = Path(raw_input_dir).expanduser()
    if not candidate.is_absolute():
        direct = (resolved_root / candidate).resolve()
        if direct.exists():
            resolved = direct
        else:
            main_root = _parent_main_repo_root(resolved_root)
            if main_root is not None and (main_root / candidate).exists():
                resolved = (main_root / candidate).resolve()
            else:
                resolved = direct
    else:
        resolved = candidate.resolve()

    if _is_within(resolved, resolved_root):
        return resolved.relative_to(resolved_root).as_posix()
    main_root = _parent_main_repo_root(resolved_root)
    if main_root is not None and _is_within(resolved, main_root):
        return resolved.relative_to(main_root).as_posix()
    return resolved.as_posix()


def _resolve_stored_input_dir(repo_root: Path, stored_input_dir: str) -> Path:
    """Resolve a stored inputDir string (relative or absolute) against repo_root."""
    resolved_root = repo_root.expanduser().resolve()
    candidate = Path(stored_input_dir).expanduser()
    if candidate.is_absolute():
        return candidate.resolve()
    direct = (resolved_root / candidate).resolve()
    if direct.is_dir():
        return direct
    main_root = _parent_main_repo_root(resolved_root)
    if main_root is not None:
        fallback = (main_root / candidate).resolve()
        if fallback.is_dir():
            return fallback
    return direct


class LocalGameRecord(StrictContractModel):
    """Single local-only mapping between a de-themed gameId and private input folder."""

    gameId: str
    inputDir: str = Field(min_length=1)
    localAlias: str | None = None
    createdAt: str = Field(min_length=1)
    notes: str = ""

    @field_validator("gameId")
    @classmethod
    def _check_game_id(cls, value: str) -> str:
        return validate_game_id(value)


class LocalGameRegistry(StrictContractModel):
    """Local private registry file persisted at `data/pipeline/game-registry.local.json`."""

    schemaVersion: Literal[1] = 1
    games: dict[str, LocalGameRecord] = Field(default_factory=dict)


def load_local_registry(repo_root: Path) -> LocalGameRegistry:
    """Load `data/pipeline/game-registry.local.json`, returning an empty registry if absent."""
    reg_path = registry_file_path(repo_root)
    if not reg_path.is_file():
        return LocalGameRegistry()
    return LocalGameRegistry.model_validate_json(reg_path.read_text(encoding="utf-8"))


def register_local_game(
    repo_root: Path,
    game_id: str,
    input_dir: Path | str,
    *,
    local_alias: str | None = None,
    notes: str = "",
) -> LocalGameRecord:
    """Atomically register or update a gameId <-> private inputDir mapping in local registry."""
    validated_id = validate_game_id(game_id)
    normalized_dir = _normalize_stored_input_dir(repo_root, input_dir)
    registry = load_local_registry(repo_root)
    main_root = _parent_main_repo_root(repo_root)
    main_registry = load_local_registry(main_root) if main_root is not None else None
    existing = registry.games.get(validated_id) or (
        main_registry.games.get(validated_id) if main_registry is not None else None
    )
    cleaned_alias = local_alias.strip() if isinstance(local_alias, str) else None
    if cleaned_alias == "":
        cleaned_alias = None

    record = LocalGameRecord(
        gameId=validated_id,
        inputDir=normalized_dir,
        localAlias=cleaned_alias if cleaned_alias is not None else (
            existing.localAlias if existing is not None else None
        ),
        createdAt=existing.createdAt if existing is not None else utc_now_iso(),
        notes=notes.strip() if notes.strip() else (existing.notes if existing is not None else ""),
    )
    registry.games[validated_id] = record
    ordered = LocalGameRegistry(
        schemaVersion=1,
        games=dict(sorted(registry.games.items())),
    )
    serialized = json.dumps(ordered.model_dump(mode="json"), indent=2, ensure_ascii=False) + "\n"
    atomic_write_text(registry_file_path(repo_root), serialized)

    # Mirror registration into parent main repo when invoked inside `.worktrees/<slug>`
    # so removing the worktree after merge never drops the private UUID <-> inputDir mapping.
    if main_root is not None and main_registry is not None:
        main_registry.games[validated_id] = record
        main_ordered = LocalGameRegistry(
            schemaVersion=1,
            games=dict(sorted(main_registry.games.items())),
        )
        main_serialized = (
            json.dumps(main_ordered.model_dump(mode="json"), indent=2, ensure_ascii=False) + "\n"
        )
        atomic_write_text(registry_file_path(main_root), main_serialized)
    return record


def lookup_local_game(repo_root: Path, game_id: str) -> LocalGameRecord | None:
    """Look up a gameId in the local registry (falling back to parent repo in worktrees)."""
    validated_id = validate_game_id(game_id)
    record = load_local_registry(repo_root).games.get(validated_id)
    if record is not None:
        return record
    main_root = _parent_main_repo_root(repo_root)
    if main_root is not None:
        return load_local_registry(main_root).games.get(validated_id)
    return None


def list_local_games(repo_root: Path) -> list[dict[str, object]]:
    """Return enriched local registry entries (merging main repo registry inside worktrees)."""
    resolved_root = repo_root.expanduser().resolve()
    merged: dict[str, LocalGameRecord] = {}
    main_root = _parent_main_repo_root(resolved_root)
    if main_root is not None:
        merged.update(load_local_registry(main_root).games)
    merged.update(load_local_registry(resolved_root).games)

    entries: list[dict[str, object]] = []
    for gid, record in sorted(merged.items()):
        resolved_input = _resolve_stored_input_dir(resolved_root, record.inputDir)
        state_path = resolved_root / "games" / gid / ".pipeline-state.json"
        entries.append(
            {
                "gameId": record.gameId,
                "isUuid": is_uuid_game_id(record.gameId),
                "inputDir": record.inputDir,
                "resolvedInputDir": resolved_input.as_posix(),
                "inputDirExists": resolved_input.is_dir(),
                "localAlias": record.localAlias,
                "createdAt": record.createdAt,
                "notes": record.notes,
                "stateExists": state_path.is_file(),
            }
        )
    return entries


def resolve_input_dir(paths: GamePaths, explicit_override: Path | None = None) -> Path:
    """Resolve private inputs directory: explicit override -> local registry -> inputs/<gameId>."""
    if explicit_override is not None:
        return _resolve_stored_input_dir(paths.repo_root, str(explicit_override))

    record = lookup_local_game(paths.repo_root, paths.game_id)
    if record is not None:
        return _resolve_stored_input_dir(paths.repo_root, record.inputDir)

    direct = paths.inputs_dir
    if direct.is_dir():
        return direct
    main_root = _parent_main_repo_root(paths.repo_root)
    if main_root is not None:
        fallback = main_root / "inputs" / paths.game_id
        if fallback.is_dir():
            return fallback
    return direct
