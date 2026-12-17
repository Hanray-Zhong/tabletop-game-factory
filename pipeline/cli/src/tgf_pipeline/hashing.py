"""Cross-language deterministic SHA-256 hashing and failure output normalization."""

from __future__ import annotations

import hashlib
import os
import re
from collections.abc import Sequence
from pathlib import Path

SPEC_HASH_REL_PATHS: tuple[str, ...] = (
    "rules/kb/clauses.json",
    "rules/kb/ambiguities.json",
    "assets/slots.json",
)

IGNORED_SOURCE_NAMES: frozenset[str] = frozenset(
    {
        "dist",
        "node_modules",
        ".venv",
        "__pycache__",
        ".DS_Store",
        ".git",
        ".vite",
        ".pytest_cache",
    }
)

_ANSI_RE = re.compile(r"\x1b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\x07\x1b]*(?:\x07|\x1b\\))")
_ISO_TS_RE = re.compile(
    r"\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b"
)
_TMP_PATH_RE = re.compile(r"(?:(?:/private)?/tmp|/var/folders)/[^\s'\"`)\]}]+")
_LOCAL_ADDR_RE = re.compile(r"(?:\b(?:127\.0\.0\.1|localhost)|\[::1\]):\d+\b")
_PID_RE = re.compile(r"\bpid\s*[:=#]?\s*\d+\b", re.IGNORECASE)
_TIMING_RE = re.compile(r"(?<![A-Za-z0-9_])\d+(?:\.\d+)?\s?(?:ms|s)\b")
_WHITESPACE_RE = re.compile(r"\s+")


def normalize_lf(data: bytes) -> bytes:
    """Normalize CRLF line endings to LF without altering other bytes."""
    return data.replace(b"\r\n", b"\n")


def _sanitize_rel_path(rel_path: str) -> str:
    if not rel_path or any(ch in rel_path for ch in ("\x00", "\n", "\r", ":")):
        raise ValueError(f"Unsafe relative manifest path: {rel_path!r}")
    posix = rel_path.replace("\\", "/")
    if posix.startswith("/"):
        raise ValueError(f"Absolute path not allowed in manifest: {rel_path!r}")
    parts = posix.split("/")
    if any(part in ("", ".", "..") for part in parts):
        raise ValueError(f"Invalid path segment in manifest path: {rel_path!r}")
    return "/".join(parts)


def hash_file_manifest(base_dir: Path, rel_paths: Sequence[str]) -> str:
    """Compute cross-language SHA-256 over sorted POSIX paths and LF-normalized bytes.

    Frame per file: ``FILE:<relPath>\\n<lfNormalizedBytes>\\n``.
    Must match `.agents/hooks/pipeline-gate-guard.mjs` byte-for-byte.
    """
    unique_sorted = sorted({_sanitize_rel_path(p) for p in rel_paths})
    if not unique_sorted:
        raise ValueError("Cannot compute file manifest hash for an empty file list")

    resolved_base = base_dir.resolve()
    hasher = hashlib.sha256()

    for rel in unique_sorted:
        target = (resolved_base / rel).resolve()
        if not target.is_relative_to(resolved_base):
            raise ValueError(f"Manifest path escapes base directory: {rel!r}")
        if not target.is_file():
            raise FileNotFoundError(f"Manifest file not found: {target}")

        hasher.update(f"FILE:{rel}\n".encode())
        hasher.update(normalize_lf(target.read_bytes()))
        hasher.update(b"\n")

    return f"sha256:{hasher.hexdigest()}"


def compute_spec_hash(game_dir: Path) -> str:
    """Compute canonical Gate #1 specHash covering clauses, ambiguities, and slots."""
    return hash_file_manifest(game_dir, SPEC_HASH_REL_PATHS)


def collect_source_rel_paths(game_dir: Path, subdir: str) -> list[str]:
    """Collect sorted POSIX paths relative to game_dir under subdir, skipping build/cache dirs."""
    clean_subdir = _sanitize_rel_path(subdir)
    resolved_game = game_dir.resolve()
    target_dir = (resolved_game / clean_subdir).resolve()
    if not target_dir.is_relative_to(resolved_game) or not target_dir.is_dir():
        return []

    collected: list[str] = []
    for dirpath, dirnames, filenames in os.walk(target_dir):
        dirnames[:] = sorted(
            d
            for d in dirnames
            if d not in IGNORED_SOURCE_NAMES
            and not d.startswith("._")
            and not (Path(dirpath) / d).is_symlink()
        )
        for fname in sorted(filenames):
            if fname in IGNORED_SOURCE_NAMES or fname.startswith("._"):
                continue
            full = Path(dirpath) / fname
            if full.is_symlink() or not full.is_file():
                continue
            collected.append(full.relative_to(resolved_game).as_posix())

    collected.sort()
    return collected


def compute_prototype_hash(game_dir: Path) -> str:
    """Compute canonical Gate #2 prototypeHash covering `prototype/src/**`."""
    rel_paths = collect_source_rel_paths(game_dir, "prototype/src")
    return hash_file_manifest(game_dir, rel_paths)


def compute_app_hash(game_dir: Path) -> str:
    """Compute canonical `appHash` covering `app/src/**`."""
    rel_paths = collect_source_rel_paths(game_dir, "app/src")
    return hash_file_manifest(game_dir, rel_paths)


def normalize_failure_output(raw: str) -> str:
    """Strip non-deterministic noise (ANSI, timestamps, timings, ports, temp paths, PIDs)."""
    text = _ANSI_RE.sub("", raw)
    text = _ISO_TS_RE.sub("<TS>", text)
    text = _TMP_PATH_RE.sub("<TMP_PATH>", text)
    text = _LOCAL_ADDR_RE.sub("<LOCAL_ADDR>", text)
    text = _PID_RE.sub("pid <PID>", text)
    text = _TIMING_RE.sub("<TIME>", text)
    return _WHITESPACE_RE.sub(" ", text).strip()


def compute_failure_hash(stage: str, raw_output: str) -> str:
    """Compute deterministic failure signature scoped by stage and normalized error output."""
    normalized = normalize_failure_output(raw_output)
    payload = f"STAGE:{stage.strip()}\n{normalized}\n".encode()
    return f"sha256:{hashlib.sha256(payload).hexdigest()}"
