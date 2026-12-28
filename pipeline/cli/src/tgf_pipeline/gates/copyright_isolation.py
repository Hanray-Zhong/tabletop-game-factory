"""Repository-level 1A binary-asset and private-isolation checks."""

from __future__ import annotations

import os
import re
import subprocess
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from tgf_pipeline.gates.copyright_ngram import SKIPPED_SCAN_DIRS
from tgf_pipeline.paths import is_public_platform_repo

FORBIDDEN_BINARY_EXTENSIONS: frozenset[str] = frozenset(
    {
        ".png",
        ".jpg",
        ".jpeg",
        ".webp",
        ".gif",
        ".tif",
        ".tiff",
        ".pdf",
        ".glb",
        ".gltf",
        ".hdr",
        ".exr",
        ".mp3",
        ".wav",
        ".ogg",
        ".tgp",
        ".tgm",
    }
)

REQUIRED_GITIGNORE_ENTRIES: tuple[str, ...] = (
    "inputs/",
    "data/",
    ".worktrees/",
    "*.local.*",
    "*.sqlite",
    ".venv/",
)

DIST_TEXT_EXTENSIONS: frozenset[str] = frozenset({".js", ".mjs", ".css", ".html", ".json"})
MAX_REF_FINDINGS_PER_FILE = 5

_FORBIDDEN_REF_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("inputs/", re.compile(r"(?<![A-Za-z0-9_-])inputs/")),
    ("*.local.*", re.compile(r"(?<![A-Za-z0-9_-])[A-Za-z0-9_*?-]+\.local\.[A-Za-z0-9_*?-]+")),
    ("*.sqlite", re.compile(r"(?<![A-Za-z0-9_-])[A-Za-z0-9_*?-]+\.sqlite(?![A-Za-z0-9_])", re.I)),
)


@dataclass(frozen=True)
class CopyrightFinding:
    """Single 1A copyright or private-isolation violation."""

    check: str
    severity: str
    path: str
    message: str
    line: int | None = None
    neutralKey: str | None = None

    def to_dict(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "check": self.check,
            "severity": self.severity,
            "path": self.path,
            "message": self.message,
        }
        if self.line is not None:
            payload["line"] = self.line
        if self.neutralKey is not None:
            payload["neutralKey"] = self.neutralKey
        return payload


@dataclass(frozen=True)
class CopyrightReport:
    """Aggregated result of `run_copyright_check`."""

    passed: bool
    findings: list[CopyrightFinding] = field(default_factory=list)
    checkedGames: list[str] = field(default_factory=list)
    notes: list[str] = field(default_factory=list)
    profilesByGame: dict[str, str] = field(default_factory=dict)

    @property
    def summary(self) -> str:
        warn_count = sum(1 for item in self.findings if item.severity == "warning")
        if self.passed:
            warn_suffix = f", {warn_count} warning(s)" if warn_count else ""
            return f"Copyright check passed ({len(self.checkedGames)} game(s){warn_suffix})"
        error_count = sum(1 for item in self.findings if item.severity == "error")
        return f"Copyright check failed with {error_count} error(s)"

    def to_dict(self) -> dict[str, Any]:
        return {
            "passed": self.passed,
            "summary": self.summary,
            "findings": [item.to_dict() for item in self.findings],
            "checkedGames": list(self.checkedGames),
            "profilesByGame": dict(self.profilesByGame),
            "notes": list(self.notes),
        }


def rel_posix(repo_root: Path, target: Path) -> str:
    """Return a normalized POSIX path relative to repository root."""
    return target.resolve().relative_to(repo_root).as_posix()


def walk_files(
    root_dir: Path, *, skip_dirs: frozenset[str] = SKIPPED_SCAN_DIRS
) -> list[Path]:
    """Deterministically walk non-symlink files while skipping build/cache/VCS dirs."""
    if not root_dir.is_dir():
        return []
    files: list[Path] = []
    for dirpath, dirnames, filenames in os.walk(root_dir):
        dirnames[:] = sorted(
            d
            for d in dirnames
            if d not in skip_dirs
            and not d.startswith("._")
            and not (Path(dirpath) / d).is_symlink()
        )
        for fname in sorted(filenames):
            if fname.startswith("._") or fname == ".DS_Store":
                continue
            full = Path(dirpath) / fname
            if full.is_symlink() or not full.is_file():
                continue
            files.append(full)
    return files


def check_binary_assets(repo_root: Path, findings: list[CopyrightFinding]) -> None:
    """Flag forbidden binary asset files anywhere under `games/` or `packages/`."""
    for top in ("games", "packages"):
        for file_path in walk_files(repo_root / top):
            if file_path.suffix.lower() in FORBIDDEN_BINARY_EXTENSIONS:
                findings.append(
                    CopyrightFinding(
                        check="binary-asset",
                        severity="error",
                        path=rel_posix(repo_root, file_path),
                        message=f"Forbidden binary asset extension {file_path.suffix.lower()!r}",
                    )
                )


def _is_forbidden_tracked_path(rel_path: str, *, is_platform_repo: bool) -> bool:
    posix = rel_path.replace("\\", "/")
    lower_posix = posix.lower()
    parts = posix.split("/")
    filename = parts[-1] if parts else posix
    if posix.startswith(("inputs/", "data/", ".worktrees/", ".venv/", ".tgf-sdk/")):
        return True
    if any(seg in (".venv", ".worktrees", ".tgf-sdk") for seg in parts):
        return True
    if not is_platform_repo and (
        lower_posix in (".agents/skills", ".agents/rules")
        or lower_posix.startswith((".agents/skills/", ".agents/rules/"))
    ):
        return True
    lower_name = filename.lower()
    return (
        ".local." in filename
        or lower_name.endswith(".sqlite")
        or lower_name.endswith(".tgp")
        or lower_name.endswith(".tgm")
    )


def _check_gitignore(repo_root: Path, findings: list[CopyrightFinding]) -> None:
    gitignore_path = repo_root / ".gitignore"
    if not gitignore_path.is_file():
        findings.append(
            CopyrightFinding(
                check="private-isolation",
                severity="error",
                path=".gitignore",
                message="Missing repository .gitignore required for 1A private isolation",
            )
        )
        return
    entries: set[str] = set()
    for raw_line in gitignore_path.read_text(encoding="utf-8", errors="replace").splitlines():
        stripped = raw_line.strip()
        if not stripped or stripped.startswith("#"):
            continue
        entries.add(stripped.lstrip("/"))
    for required in REQUIRED_GITIGNORE_ENTRIES:
        if required not in entries:
            findings.append(
                CopyrightFinding(
                    check="private-isolation",
                    severity="error",
                    path=".gitignore",
                    message=f"Missing required .gitignore entry: {required}",
                )
            )


def _check_git_ls_files(
    repo_root: Path, findings: list[CopyrightFinding], notes: list[str]
) -> None:
    if not (repo_root / ".git").exists():
        return
    try:
        proc = subprocess.run(
            ["git", "-C", str(repo_root), "ls-files", "-z"],
            capture_output=True,
            check=False,
            timeout=15,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        notes.append(f"Skipped git ls-files private check: {exc}")
        return
    if proc.returncode != 0:
        notes.append(f"git ls-files returned exit code {proc.returncode}; skipped tracked check")
        return
    is_platform_repo = is_public_platform_repo(repo_root)
    for raw_entry in proc.stdout.decode("utf-8", errors="replace").split("\x00"):
        if raw_entry and _is_forbidden_tracked_path(raw_entry, is_platform_repo=is_platform_repo):
            findings.append(
                CopyrightFinding(
                    check="private-isolation",
                    severity="error",
                    path=raw_entry,
                    message="Private or local-only path is tracked in Git index",
                )
            )


def _collect_ref_scan_dirs(repo_root: Path) -> tuple[list[Path], list[Path]]:
    src_dirs: list[Path] = []
    dist_dirs: list[Path] = []
    games_dir = repo_root / "games"
    if games_dir.is_dir():
        for game_entry in sorted(games_dir.iterdir()):
            if not game_entry.is_dir() or game_entry.is_symlink():
                continue
            if (game_entry / "src").is_dir():
                src_dirs.append(game_entry / "src")
            if (game_entry / "dist").is_dir():
                dist_dirs.append(game_entry / "dist")
            for sub in sorted(game_entry.iterdir()):
                if not sub.is_dir() or sub.is_symlink() or sub.name in SKIPPED_SCAN_DIRS:
                    continue
                if (sub / "src").is_dir():
                    src_dirs.append(sub / "src")
                if (sub / "dist").is_dir():
                    dist_dirs.append(sub / "dist")
    packages_dir = repo_root / "packages"
    if packages_dir.is_dir():
        for pkg_entry in sorted(packages_dir.iterdir()):
            if not pkg_entry.is_dir() or pkg_entry.is_symlink():
                continue
            if (pkg_entry / "src").is_dir():
                src_dirs.append(pkg_entry / "src")
            if (pkg_entry / "dist").is_dir():
                dist_dirs.append(pkg_entry / "dist")
    return src_dirs, dist_dirs


def _scan_file_for_private_refs(
    repo_root: Path, file_path: Path, findings: list[CopyrightFinding]
) -> None:
    rel = rel_posix(repo_root, file_path)
    text = file_path.read_text(encoding="utf-8", errors="replace")
    hits = 0
    for line_no, line in enumerate(text.splitlines(), start=1):
        for label, pattern in _FORBIDDEN_REF_PATTERNS:
            if pattern.search(line):
                findings.append(
                    CopyrightFinding(
                        check="private-isolation",
                        severity="error",
                        path=rel,
                        line=line_no,
                        message=f"Forbidden reference to private pattern {label!r}",
                    )
                )
                hits += 1
                if hits >= MAX_REF_FINDINGS_PER_FILE:
                    return


def check_private_isolation(
    repo_root: Path, findings: list[CopyrightFinding], notes: list[str]
) -> None:
    """Enforce `.gitignore`, git tracked paths, and zero `src/` / `dist/` private references."""
    _check_gitignore(repo_root, findings)
    _check_git_ls_files(repo_root, findings, notes)
    src_dirs, dist_dirs = _collect_ref_scan_dirs(repo_root)

    for src_dir in src_dirs:
        for file_path in walk_files(src_dir):
            name = file_path.name
            if (
                ".local." in name
                or name.lower().endswith(".sqlite")
                or file_path.suffix.lower() in FORBIDDEN_BINARY_EXTENSIONS
            ):
                continue
            _scan_file_for_private_refs(repo_root, file_path, findings)

    dist_skip = SKIPPED_SCAN_DIRS - {"dist"}
    for dist_dir in dist_dirs:
        for file_path in walk_files(dist_dir, skip_dirs=dist_skip):
            if file_path.suffix.lower() not in DIST_TEXT_EXTENSIONS:
                continue
            _scan_file_for_private_refs(repo_root, file_path, findings)
