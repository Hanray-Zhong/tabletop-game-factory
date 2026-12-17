"""Repository root resolution, strict gameId validation, and canonical game paths."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path

GAME_ID_RE = re.compile(r"\A[a-z0-9][a-z0-9-]{1,62}\Z")
REPO_MARKERS = ("pnpm-workspace.yaml", "AGENTS.md")


def validate_game_id(game_id: str) -> str:
    """Validate strict kebab-case gameId and reject any path traversal characters."""
    if not isinstance(game_id, str) or not GAME_ID_RE.fullmatch(game_id):
        raise ValueError(
            f"Invalid gameId {game_id!r}: must match ^[a-z0-9][a-z0-9-]{{1,62}}$"
        )
    return game_id


def resolve_repo_root(explicit: Path | None = None) -> Path:
    """Walk upward from explicit path (or cwd) to find repo root markers."""
    start = explicit.expanduser().resolve() if explicit is not None else Path.cwd().resolve()
    if start.is_file():
        start = start.parent

    for candidate in (start, *start.parents):
        if all((candidate / marker).is_file() for marker in REPO_MARKERS):
            return candidate

    raise FileNotFoundError(
        f"Could not locate repository root containing {', '.join(REPO_MARKERS)} from {start}"
    )


@dataclass(frozen=True)
class GamePaths:
    """Canonical filesystem layout for a single tabletop game and its pipeline workdir."""

    repo_root: Path
    game_id: str

    def __post_init__(self) -> None:
        object.__setattr__(self, "repo_root", self.repo_root.expanduser().resolve())
        object.__setattr__(self, "game_id", validate_game_id(self.game_id))

    @classmethod
    def for_game(cls, repo_root: Path, game_id: str) -> GamePaths:
        """Construct validated GamePaths for a repository root and gameId."""
        return cls(repo_root=repo_root, game_id=game_id)

    @property
    def game_dir(self) -> Path:
        return self.repo_root / "games" / self.game_id

    @property
    def state_file(self) -> Path:
        return self.game_dir / ".pipeline-state.json"

    @property
    def rules_dir(self) -> Path:
        return self.game_dir / "rules"

    @property
    def rules_src_dir(self) -> Path:
        return self.rules_dir / "src"

    @property
    def kb_dir(self) -> Path:
        return self.rules_dir / "kb"

    @property
    def clauses_file(self) -> Path:
        return self.kb_dir / "clauses.json"

    @property
    def ambiguities_file(self) -> Path:
        return self.kb_dir / "ambiguities.json"

    @property
    def public_summary_file(self) -> Path:
        return self.kb_dir / "public-summary.json"

    @property
    def de_theme_map_file(self) -> Path:
        return self.kb_dir / "de-theme-map.local.json"

    @property
    def fts_index_file(self) -> Path:
        return self.kb_dir / "index.local.sqlite"

    @property
    def assets_dir(self) -> Path:
        return self.game_dir / "assets"

    @property
    def slots_file(self) -> Path:
        return self.assets_dir / "slots.json"

    @property
    def prototype_dir(self) -> Path:
        return self.game_dir / "prototype"

    @property
    def prototype_src_dir(self) -> Path:
        return self.prototype_dir / "src"

    @property
    def app_dir(self) -> Path:
        return self.game_dir / "app"

    @property
    def app_src_dir(self) -> Path:
        return self.app_dir / "src"

    @property
    def approval_dir(self) -> Path:
        return self.game_dir / "approval"

    @property
    def phase_a_review_file(self) -> Path:
        return self.approval_dir / "phase-a-review.md"

    @property
    def inputs_dir(self) -> Path:
        return self.repo_root / "inputs" / self.game_id

    @property
    def work_dir(self) -> Path:
        return self.repo_root / "data" / "pipeline" / self.game_id

    @property
    def circuit_breaker_report_file(self) -> Path:
        return self.work_dir / "circuit-breaker-report.md"

    @property
    def web_research_file(self) -> Path:
        return self.work_dir / "web-research.local.json"
