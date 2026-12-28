"""Shared symlink-safe filesystem, hashing, image inspection, and ID helpers for Stage 0 intake."""

from __future__ import annotations

import hashlib
import os
import re
from pathlib import Path

from PIL import Image, UnidentifiedImageError

IMAGE_EXTS: frozenset[str] = frozenset(
    {".png", ".jpg", ".jpeg", ".webp", ".gif", ".bmp", ".tif", ".tiff"}
)
MODEL_3D_EXTS: frozenset[str] = frozenset({".obj", ".glb", ".gltf", ".fbx"})
UNSUPPORTED_3D_EXTS: frozenset[str] = frozenset({".unity3d"})
PDF_EXTS: frozenset[str] = frozenset({".pdf"})

_SLUG_RE = re.compile(r"[^a-z0-9]+")


def slugify_id(raw: str, fallback: str) -> str:
    """Build a safe lowercase ASCII slug matching `is_valid_slot_id`."""
    cleaned = _SLUG_RE.sub("-", raw.strip().lower()).strip("-")
    return cleaned[:64] if cleaned and cleaned[0].isalnum() else fallback


def unique_id(base: str, used: set[str]) -> str:
    """Return a unique identifier derived from `base` and register it in `used`."""
    candidate, idx = base, 2
    while candidate in used:
        candidate, idx = f"{base}-{idx}", idx + 1
    used.add(candidate)
    return candidate


def sha256_file(path: Path) -> str:
    """Compute SHA-256 hex digest of a file incrementally."""
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(65536), b""):
            digest.update(chunk)
    return digest.hexdigest()


def read_image_size(
    path: Path, warnings: list[str], rel_posix: str
) -> tuple[int | None, int | None]:
    """Read pixel `(width, height)` via Pillow, appending a warning on failure."""
    try:
        with Image.open(path) as img:
            return int(img.width), int(img.height)
    except (UnidentifiedImageError, OSError, ValueError) as exc:
        warnings.append(f"Unreadable image {rel_posix}: {exc}")
        return None, None


def has_symlink_component(root: Path, target: Path) -> bool:
    """Return True if `target` or any ancestor below `root` is a symlink (or outside `root`)."""
    try:
        rel_parts = target.relative_to(root).parts
    except ValueError:
        return True
    current = root
    for part in rel_parts:
        current = current / part
        if current.is_symlink():
            return True
    return False


def walk_non_symlink_files(source_dir: Path, warnings: list[str]) -> list[tuple[Path, str]]:
    """Walk `source_dir` without following symlinks, warning on any skipped links."""
    files: list[tuple[Path, str]] = []
    for dirpath, dirnames, filenames in os.walk(source_dir, followlinks=False):
        current = Path(dirpath)
        kept: list[str] = []
        for dname in sorted(dirnames):
            if dname.startswith((".", "._")):
                continue
            full_dir = current / dname
            if full_dir.is_symlink():
                rel_d = full_dir.relative_to(source_dir).as_posix()
                warnings.append(f"Skipped symlink directory: {rel_d}")
            else:
                kept.append(dname)
        dirnames[:] = kept
        for fname in sorted(filenames):
            if fname.startswith((".", "._")) or fname == ".DS_Store":
                continue
            full = current / fname
            rel = full.relative_to(source_dir).as_posix()
            if full.is_symlink():
                warnings.append(f"Skipped symlink file: {rel}")
            elif full.is_file():
                files.append((full, rel))
    return files
