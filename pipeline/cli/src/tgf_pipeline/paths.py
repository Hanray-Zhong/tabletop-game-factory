"""Repository root resolution, strict gameId validation, and canonical game paths."""

from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Literal

GAME_ID_RE = re.compile(r"\A[a-z0-9][a-z0-9-]{1,62}\Z")
REPO_MARKERS = ("pnpm-workspace.yaml", "AGENTS.md")
PRIVATE_REPO_CONFIG_FILE = ".tgf-repo.json"
LOCAL_REPO_CONFIG_FILE = ".tgf-repo.local.json"
SDK_LINK_DIR_NAME = ".tgf-sdk"
PLATFORM_ROOT_ENV_VAR = "TGF_PLATFORM_ROOT"
USER_CONFIG_ENV_VAR = "TGF_USER_CONFIG_PATH"


def user_config_file_path() -> Path:
    """Return user-level platform config path (`~/.config/tabletop-game-factory/config.json`)."""
    override = os.environ.get(USER_CONFIG_ENV_VAR, "").strip()
    if override:
        return Path(override).expanduser()
    return Path.home() / ".config" / "tabletop-game-factory" / "config.json"


def _dir_is_platform_repo(candidate: Path) -> bool:
    return (candidate / "packages" / "portal" / "package.json").is_file() and (
        candidate / "packages" / "server" / "package.json"
    ).is_file()


def parent_main_repo_root(repo_root: Path) -> Path | None:
    """If `repo_root` sits at `<main>/.worktrees/<slug>`, return `<main>`, else None."""
    resolved = repo_root.expanduser().resolve()
    if resolved.parent.name != ".worktrees":
        return None
    candidate = resolved.parent.parent
    if all((candidate / marker).is_file() for marker in REPO_MARKERS):
        return candidate
    return None


def _platform_candidates_from_tgf_repo_config(
    cfg_path: Path,
    base_dirs: tuple[Path, ...],
) -> list[Path]:
    if not cfg_path.is_file():
        return []
    try:
        parsed = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return []
    if not isinstance(parsed, dict):
        return []

    found: list[Path] = []
    raw_platform = parsed.get("platformRoot")
    if isinstance(raw_platform, str) and raw_platform.strip():
        raw_path = Path(raw_platform.strip()).expanduser()
        if raw_path.is_absolute():
            found.append(raw_path.resolve())
        else:
            for base in base_dirs:
                found.append((base / raw_path).resolve())

    sdk_specs = parsed.get("sdkSpecifiers")
    if isinstance(sdk_specs, dict):
        for spec_val in sdk_specs.values():
            if not isinstance(spec_val, str) or not spec_val.startswith("file:"):
                continue
            rel_str = spec_val[len("file:") :].strip()
            if not rel_str:
                continue
            rel_path = Path(rel_str).expanduser()
            bases = (Path("/"),) if rel_path.is_absolute() else base_dirs
            for base in bases:
                resolved_pkg = (
                    rel_path.resolve() if rel_path.is_absolute() else (base / rel_path).resolve()
                )
                for anc in (resolved_pkg, *resolved_pkg.parents):
                    if _dir_is_platform_repo(anc):
                        found.append(anc)
                        break
    return found


def _is_valid_platform_candidate(candidate: Path) -> bool:
    return _dir_is_platform_repo(candidate) or (candidate / "scripts" / "pack-mod.mjs").is_file()


def _platform_from_local_config(cfg_path: Path) -> Path | None:
    if cfg_path.is_symlink() or cfg_path.parent.is_symlink() or not cfg_path.is_file():
        return None
    try:
        parsed = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(parsed, dict):
        return None
    raw = parsed.get("platformRoot")
    if not isinstance(raw, str) or not raw.strip():
        return None
    p = Path(raw.strip()).expanduser()
    cand = p.resolve() if p.is_absolute() else (cfg_path.parent / p).resolve()
    return cand if _is_valid_platform_candidate(cand) else None


def _platform_from_sdk_link(base_dir: Path) -> Path | None:
    sdk_dir = base_dir / SDK_LINK_DIR_NAME
    if sdk_dir.is_symlink() or not sdk_dir.is_dir():
        return None
    for pkg_name in ("core", "asset-kit"):
        link_path = sdk_dir / pkg_name
        if not (link_path.is_symlink() and link_path.exists()):
            continue
        resolved = link_path.resolve()
        for anc in (resolved, *resolved.parents):
            if _is_valid_platform_candidate(anc):
                return anc
    return None


def resolve_platform_root_from_repo(
    repo_root: Path,
    explicit: Path | None = None,
) -> Path | None:
    """Resolve `tabletop-game-factory` root using the 7-tier decoupled lookup chain.

    Priority:
    1. explicit `--platform-root`
    2. `TGF_PLATFORM_ROOT` env var
    3. `repo_root` itself if it is the platform repo
    4. untracked `.tgf-repo.local.json` in `repo_root` or parent main repo (worktree)
    5. `.tgf-sdk/{core,asset-kit}` symlink realpath in `repo_root` or parent main repo
    6. user-level `~/.config/tabletop-game-factory/config.json` (or `TGF_USER_CONFIG_PATH`)
    7. legacy `.tgf-repo.json` (`platformRoot` / `sdkSpecifiers`) & editable CLI install root
    """
    resolved_root = repo_root.expanduser().resolve()
    if explicit is not None:
        cand = explicit.expanduser().resolve()
        return cand if _is_valid_platform_candidate(cand) else None

    env_val = os.environ.get(PLATFORM_ROOT_ENV_VAR, "").strip()
    if env_val:
        cand = Path(env_val).expanduser().resolve()
        return cand if _is_valid_platform_candidate(cand) else None

    if _dir_is_platform_repo(resolved_root):
        return resolved_root

    main_root = parent_main_repo_root(resolved_root)
    search_roots = (resolved_root, main_root) if main_root is not None else (resolved_root,)

    for base in search_roots:
        found = _platform_from_local_config(base / LOCAL_REPO_CONFIG_FILE)
        if found is not None:
            return found

    for base in search_roots:
        found = _platform_from_sdk_link(base)
        if found is not None:
            return found

    user_found = _platform_from_local_config(user_config_file_path())
    if user_found is not None:
        return user_found

    cfg_pairs: list[tuple[Path, tuple[Path, ...]]] = []
    if main_root is not None:
        cfg_pairs.append((resolved_root / PRIVATE_REPO_CONFIG_FILE, (main_root, resolved_root)))
        cfg_pairs.append((main_root / PRIVATE_REPO_CONFIG_FILE, (main_root,)))
    else:
        cfg_pairs.append((resolved_root / PRIVATE_REPO_CONFIG_FILE, (resolved_root,)))

    candidates: list[Path] = []
    for cfg_path, base_dirs in cfg_pairs:
        for cand in _platform_candidates_from_tgf_repo_config(cfg_path, base_dirs):
            if cand not in candidates:
                candidates.append(cand)

    module_parents = Path(__file__).resolve().parents
    if len(module_parents) > 4:
        module_platform = module_parents[4]
        if module_platform not in candidates:
            candidates.append(module_platform)

    for cand in candidates:
        if _is_valid_platform_candidate(cand):
            return cand
    return None


def is_public_platform_repo(repo_root: Path) -> bool:
    """Return True if repo_root is at or inside a public platform repo hosting portal + server."""
    resolved = repo_root.expanduser().resolve()
    return any(_dir_is_platform_repo(candidate) for candidate in (resolved, *resolved.parents))


def resolve_repo_default_profile(repo_root: Path) -> Literal["public-1a", "private-mod"]:
    """Resolve default compliance profile for a repository (public platform repo is always 1A)."""
    resolved = repo_root.expanduser().resolve()
    if is_public_platform_repo(resolved):
        return "public-1a"
    cfg_path = resolved / PRIVATE_REPO_CONFIG_FILE
    if not cfg_path.is_file():
        return "public-1a"
    try:
        parsed = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        raise ValueError(f"Invalid {PRIVATE_REPO_CONFIG_FILE}: {exc}") from exc
    if not isinstance(parsed, dict):
        raise ValueError(f"{PRIVATE_REPO_CONFIG_FILE} must contain a JSON object")
    raw_profile = parsed.get("defaultProfile", "public-1a")
    if raw_profile not in ("public-1a", "private-mod"):
        raise ValueError(
            f"Unsupported defaultProfile {raw_profile!r} in {PRIVATE_REPO_CONFIG_FILE}"
        )
    return "private-mod" if raw_profile == "private-mod" else "public-1a"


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
