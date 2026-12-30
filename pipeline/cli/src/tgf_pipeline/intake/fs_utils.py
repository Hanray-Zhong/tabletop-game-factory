"""Shared symlink-safe filesystem, hashing, image inspection, and ID helpers for Stage 0 intake."""

from __future__ import annotations

import hashlib
import math
import os
import re
from pathlib import Path

from PIL import Image, UnidentifiedImageError

MAX_READ_FILE_PIXELS = 95_000_000
MAX_READ_FILE_BYTES = 95 * 1024 * 1024
TILE_OVERLAP_PX = 64
_MAX_TILES_PER_PAGE = 64


def compute_lossless_page_scale(
    pt_w: float,
    pt_h: float,
    requested_scale: float,
    *,
    max_pixels: int = MAX_READ_FILE_PIXELS,
) -> float:
    """Clamp upscaling on giant-point-space pages without ever downscaling below 1:1."""
    if pt_w <= 0 or pt_h <= 0 or max_pixels <= 0:
        return requested_scale
    area = float(pt_w) * float(pt_h)
    if area * (requested_scale**2) <= max_pixels:
        return requested_scale
    if requested_scale > 1.0:
        return max(1.0, math.sqrt(max_pixels / area))
    return requested_scale


def compute_lossless_tile_grid(
    width: int,
    height: int,
    max_pixels: int,
    overlap_px: int = TILE_OVERLAP_PX,
    min_tiles: int = 2,
) -> tuple[int, int]:
    """Choose minimal `(cols, rows)` so every tile (including middle double-overlap) fits."""
    cols, rows = 1, 1
    while cols * rows < _MAX_TILES_PER_PAGE:
        pad_x = 2 * overlap_px if cols > 2 else (overlap_px if cols > 1 else 0)
        pad_y = 2 * overlap_px if rows > 2 else (overlap_px if rows > 1 else 0)
        tile_w = math.ceil(width / cols) + pad_x
        tile_h = math.ceil(height / rows) + pad_y
        if cols * rows >= min_tiles and tile_w * tile_h <= max_pixels:
            return cols, rows
        if (height / rows) >= (width / cols):
            rows += 1
        else:
            cols += 1
    return cols, rows


def save_lossless_page_images(
    pil_img: Image.Image,
    pages_dir: Path,
    root: Path,
    file_stem: str,
    *,
    max_pixels: int = MAX_READ_FILE_PIXELS,
    max_bytes: int = MAX_READ_FILE_BYTES,
    overlap_px: int = TILE_OVERLAP_PX,
) -> tuple[list[Path], bool]:
    """Save a rendered page at native resolution, tiling losslessly if it exceeds hard caps."""
    width, height = int(pil_img.width), int(pil_img.height)
    if width * height <= max_pixels:
        out_png = pages_dir / f"{file_stem}.png"
        if has_symlink_component(root, out_png):
            raise ValueError(f"Refusing symlink image target: {out_png}")
        pil_img.save(out_png, format="PNG")
        if out_png.stat().st_size <= max_bytes:
            return [out_png], False
        out_png.unlink(missing_ok=True)

    min_tiles = 2
    while min_tiles <= _MAX_TILES_PER_PAGE:
        cols, rows = compute_lossless_tile_grid(
            width, height, max_pixels, overlap_px, min_tiles=min_tiles
        )
        tile_files: list[Path] = []
        exceeded = False
        tile_idx = 0
        for r in range(rows):
            base_y0 = (r * height) // rows
            base_y1 = ((r + 1) * height) // rows
            y0 = max(0, base_y0 - (overlap_px if r > 0 else 0))
            y1 = min(height, base_y1 + (overlap_px if r < rows - 1 else 0))
            for c in range(cols):
                base_x0 = (c * width) // cols
                base_x1 = ((c + 1) * width) // cols
                x0 = max(0, base_x0 - (overlap_px if c > 0 else 0))
                x1 = min(width, base_x1 + (overlap_px if c < cols - 1 else 0))
                if (x1 - x0) * (y1 - y0) > max_pixels:
                    exceeded = True
                tile_idx += 1
                out_tile = pages_dir / f"{file_stem}-t{tile_idx:02d}.png"
                if has_symlink_component(root, out_tile):
                    raise ValueError(f"Refusing symlink image target: {out_tile}")
                tile = pil_img.crop((x0, y0, x1, y1))
                try:
                    tile.save(out_tile, format="PNG")
                finally:
                    tile.close()
                tile_files.append(out_tile)
                if out_tile.stat().st_size > max_bytes:
                    exceeded = True
        if not exceeded:
            return tile_files, True
        for fp in tile_files:
            fp.unlink(missing_ok=True)
        if cols * rows >= _MAX_TILES_PER_PAGE:
            break
        min_tiles = cols * rows + 1

    raise RuntimeError(
        f"Failed to save lossless tiles for {file_stem} within pixel/byte limits"
    )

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
