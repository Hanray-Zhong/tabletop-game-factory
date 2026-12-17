"""Deterministic sprite-sheet cluster detection, grid inference, and blank-aware card slicing."""

from __future__ import annotations

import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from PIL import Image, ImageStat

SHEET_GRID_RE = re.compile(r"\A(\d+)[xX](\d+)\Z")

COMMON_CARD_GRIDS: tuple[tuple[int, int], ...] = (
    (6, 3),
    (10, 7),
    (7, 10),
    (5, 4),
    (4, 5),
    (5, 3),
    (4, 4),
    (4, 3),
    (3, 3),
    (5, 2),
    (4, 2),
    (3, 2),
)

CLUSTER_SIZE_TOLERANCE_PX = 4
MIN_AUTO_SHEET_WIDTH = 900
MIN_AUTO_SHEET_HEIGHT = 700
MIN_CELL_PX_AUTO = 120
MIN_CELL_PX_EXPLICIT = 64


@dataclass(frozen=True)
class SpriteSheetGroup:
    """Group of uniform card sprite sheets sharing a common resolution and grid."""

    files: tuple[Path, ...]
    representative_width: int
    representative_height: int
    cols: int | None
    rows: int | None
    grid_source: str  # "explicit" | "inferred" | "unresolved"


def parse_sheet_grid(spec: str) -> tuple[int, int]:
    """Parse a `<cols>x<rows>` string (e.g. `6x3`) into validated `(cols, rows)`."""
    cleaned = spec.strip()
    match = SHEET_GRID_RE.fullmatch(cleaned)
    if not match:
        raise ValueError(f"Invalid --sheet-grid {spec!r}: expected '<cols>x<rows>' such as '6x3'")
    cols, rows = int(match.group(1)), int(match.group(2))
    if not (1 <= cols <= 20 and 1 <= rows <= 20 and cols * rows >= 2):
        raise ValueError(
            f"Invalid --sheet-grid {spec!r}: cols and rows must be 1..20 with at least 2 cells"
        )
    return cols, rows


def is_blank_card_cell(crop: Image.Image) -> bool:
    """Return True if a cropped sprite-sheet cell is blank (transparent, white, or solid black)."""
    rgba = crop.convert("RGBA")
    w, h = rgba.size
    if w <= 2 or h <= 2:
        return True

    # Fast alpha transparency check on downsampled thumbnail for speed
    sample = rgba.resize((min(w, 64), min(h, 64)))
    alpha_band = sample.getchannel("A")
    alpha_hist = alpha_band.histogram()
    total_px = sample.width * sample.height
    transparent_px = sum(alpha_hist[:16])
    if total_px > 0 and (transparent_px / total_px) >= 0.98:
        return True

    # Inspect inner 80% region to ignore 1-2px hairline border bleed from neighboring cards
    inset_x = max(1, int(w * 0.10))
    inset_y = max(1, int(h * 0.10))
    if w - 2 * inset_x >= 4 and h - 2 * inset_y >= 4:
        inner = rgba.crop((inset_x, inset_y, w - inset_x, h - inset_y)).convert("RGB")
    else:
        inner = rgba.convert("RGB")

    stat = ImageStat.Stat(inner)
    means = stat.mean
    stds = stat.stddev
    if all(m > 246.0 for m in means) and all(s < 8.0 for s in stds):
        return True
    return bool(all(m < 8.0 for m in means) and all(s < 4.0 for s in stds))


def _cell_box(
    width: int, height: int, cols: int, rows: int, col: int, row: int
) -> tuple[int, int, int, int]:
    x0 = round(col * width / cols)
    x1 = round((col + 1) * width / cols)
    y0 = round(row * height / rows)
    y1 = round((row + 1) * height / rows)
    return x0, y0, x1, y1


def _quadrant_alignment_score(img: Image.Image, cols: int, rows: int) -> tuple[float, int]:
    """Score how cleanly cells separate into wholly-occupied vs wholly-blank quadrants."""
    w, h = img.size
    clean_cells = 0
    mixed_cells = 0
    blank_cells = 0
    total = cols * rows

    for row in range(rows):
        for col in range(cols):
            x0, y0, x1, y1 = _cell_box(w, h, cols, rows, col, row)
            xm = (x0 + x1) // 2
            ym = (y0 + y1) // 2
            quads = (
                img.crop((x0, y0, xm, ym)),
                img.crop((xm, y0, x1, ym)),
                img.crop((x0, ym, xm, y1)),
                img.crop((xm, ym, x1, y1)),
            )
            blank_q = sum(1 for q in quads if is_blank_card_cell(q))
            if blank_q == 4:
                clean_cells += 1
                blank_cells += 1
            elif blank_q == 0:
                clean_cells += 1
            elif blank_q in (1, 3):
                # Borderline card corner or small art; small penalty
                mixed_cells += 1
            else:
                # Exactly half blank / half occupied -> strong signal of wrong grid divisor
                mixed_cells += 2

    score = (clean_cells - 2.5 * mixed_cells) / max(total, 1)
    return score, blank_cells


def _seam_contrast_score(img: Image.Image, cols: int, rows: int) -> float:
    """Measure edge sharpness across grid cut lines relative to cell midlines."""
    rgb = img.convert("RGB")
    w, h = rgb.size
    # Resize to moderate resolution for deterministic fast sampling
    target_w = min(w, 600)
    target_h = max(1, round(h * (target_w / w)))
    small = rgb.resize((target_w, target_h))
    px = small.load()
    if px is None:
        return 0.0

    def _vertical_diff(x: int) -> float:
        if x <= 1 or x >= target_w - 2:
            return 0.0
        step = max(1, target_h // 96)
        acc = 0.0
        n = 0
        for y in range(2, target_h - 2, step):
            a = px[x - 1, y]
            b = px[x, y]
            acc += abs(a[0] - b[0]) + abs(a[1] - b[1]) + abs(a[2] - b[2])
            n += 1
        return acc / max(n, 1)

    def _horizontal_diff(y: int) -> float:
        if y <= 1 or y >= target_h - 2:
            return 0.0
        step = max(1, target_w // 96)
        acc = 0.0
        n = 0
        for x in range(2, target_w - 2, step):
            a = px[x, y - 1]
            b = px[x, y]
            acc += abs(a[0] - b[0]) + abs(a[1] - b[1]) + abs(a[2] - b[2])
            n += 1
        return acc / max(n, 1)

    cut_diffs = [
        _vertical_diff(round(c * target_w / cols)) for c in range(1, cols)
    ] + [
        _horizontal_diff(round(r * target_h / rows)) for r in range(1, rows)
    ]
    mid_diffs = [
        _vertical_diff(round((c + 0.5) * target_w / cols)) for c in range(cols)
    ] + [
        _horizontal_diff(round((r + 0.5) * target_h / rows)) for r in range(rows)
    ]
    avg_cut = sum(cut_diffs) / max(len(cut_diffs), 1)
    avg_mid = sum(mid_diffs) / max(len(mid_diffs), 1)
    return (avg_cut - avg_mid) / 255.0


def _sheet_blank_ratio(path: Path) -> float:
    """Quick estimate of bright/blank pixel ratio to prioritize partial sheets."""
    with Image.open(path) as img:
        small = img.convert("L").resize((60, 48))
        hist = small.histogram()
        total = small.width * small.height
    if total <= 0:
        return 0.0
    bright = sum(hist[247:])
    return bright / total


def _infer_grid_for_cluster(
    cluster_files: list[Path],
    width: int,
    height: int,
) -> tuple[int, int] | None:
    """Infer the best `(cols, rows)` card grid for a uniform cluster of sprite sheets."""
    candidates: list[tuple[int, int]] = []
    for cols, rows in COMMON_CARD_GRIDS:
        if width < cols * MIN_CELL_PX_AUTO or height < rows * MIN_CELL_PX_AUTO:
            continue
        cell_ar = (width / cols) / (height / rows)
        if 0.50 <= cell_ar <= 0.92:
            candidates.append((cols, rows))

    if not candidates:
        return None
    if len(candidates) == 1:
        return candidates[0]

    # Sample up to 3 sheets prioritizing partial sheets (highest blank ratio) + 1 dense sheet
    ranked = sorted(cluster_files, key=_sheet_blank_ratio, reverse=True)
    samples = ranked[:2]
    if ranked[-1] not in samples:
        samples.append(ranked[-1])

    loaded: list[Image.Image] = []
    try:
        for sample_path in samples:
            with Image.open(sample_path) as raw:
                loaded.append(raw.copy())

        best_grid: tuple[int, int] | None = None
        best_score = float("-inf")
        for cols, rows in candidates:
            q_scores: list[float] = []
            s_scores: list[float] = []
            saw_blank = False
            for img in loaded:
                q_score, blank_cnt = _quadrant_alignment_score(img, cols, rows)
                q_scores.append(q_score)
                if blank_cnt > 0:
                    saw_blank = True
                s_scores.append(_seam_contrast_score(img, cols, rows))

            avg_q = sum(q_scores) / len(q_scores)
            avg_s = sum(s_scores) / len(s_scores)
            # Partial-sheet quadrant alignment is weighted strongly when blank cells exist
            combined = (avg_q * (3.0 if saw_blank else 1.0)) + (avg_s * 1.5)
            if combined > best_score:
                best_score = combined
                best_grid = (cols, rows)

        return best_grid if best_score > -0.25 else None
    finally:
        for img in loaded:
            img.close()


def _cluster_by_dimensions(
    image_entries: list[tuple[Path, int, int]],
) -> list[list[tuple[Path, int, int]]]:
    """Cluster images whose (width, height) match within CLUSTER_SIZE_TOLERANCE_PX."""
    clusters: list[list[tuple[Path, int, int]]] = []
    for entry in image_entries:
        _, w, h = entry
        placed = False
        for cluster in clusters:
            _, cw, ch = cluster[0]
            if (
                abs(w - cw) <= CLUSTER_SIZE_TOLERANCE_PX
                and abs(h - ch) <= CLUSTER_SIZE_TOLERANCE_PX
            ):
                cluster.append(entry)
                placed = True
                break
        if not placed:
            clusters.append([entry])
    clusters.sort(key=lambda c: (-len(c), c[0][0].as_posix()))
    return clusters


def detect_sprite_sheet_groups(
    image_entries: list[tuple[Path, int, int]],
    *,
    explicit_grid: tuple[int, int] | None = None,
) -> list[SpriteSheetGroup]:
    """Detect card sprite-sheet groups from visual images using explicit or inferred grids."""
    if not image_entries:
        return []
    clusters = _cluster_by_dimensions(image_entries)
    groups: list[SpriteSheetGroup] = []

    if explicit_grid is not None:
        cols, rows = explicit_grid
        multi_matches: list[list[tuple[Path, int, int]]] = []
        single_matches: list[list[tuple[Path, int, int]]] = []
        for cluster in clusters:
            _, w, h = cluster[0]
            if w < cols * MIN_CELL_PX_EXPLICIT or h < rows * MIN_CELL_PX_EXPLICIT:
                continue
            cell_ar = (w / cols) / (h / rows)
            if not (0.35 <= cell_ar <= 2.2):
                continue
            if len(cluster) >= 2:
                multi_matches.append(cluster)
            else:
                single_matches.append(cluster)

        chosen = multi_matches if multi_matches else single_matches
        for cluster in chosen:
            files = tuple(sorted((p for p, _, _ in cluster), key=lambda p: p.as_posix()))
            _, w, h = cluster[0]
            groups.append(
                SpriteSheetGroup(
                    files=files,
                    representative_width=w,
                    representative_height=h,
                    cols=cols,
                    rows=rows,
                    grid_source="explicit",
                )
            )
        return groups

    for cluster in clusters:
        if len(cluster) < 2:
            continue
        _, w, h = cluster[0]
        if w < MIN_AUTO_SHEET_WIDTH or h < MIN_AUTO_SHEET_HEIGHT:
            continue
        sheet_ar = w / h
        if not (0.75 <= sheet_ar <= 2.6):
            continue
        files = tuple(sorted((p for p, _, _ in cluster), key=lambda p: p.as_posix()))
        inferred = _infer_grid_for_cluster(list(files), w, h)
        groups.append(
            SpriteSheetGroup(
                files=files,
                representative_width=w,
                representative_height=h,
                cols=inferred[0] if inferred else None,
                rows=inferred[1] if inferred else None,
                grid_source="inferred" if inferred else "unresolved",
            )
        )
    return groups


def count_non_blank_cells(image_path: Path, cols: int, rows: int) -> tuple[int, int]:
    """Read-only count of `(non_blank, blank)` cells in a sprite sheet."""
    non_blank = 0
    blank = 0
    with Image.open(image_path) as img:
        w, h = img.size
        for row in range(rows):
            for col in range(cols):
                crop = img.crop(_cell_box(w, h, cols, rows, col, row))
                if is_blank_card_cell(crop):
                    blank += 1
                else:
                    non_blank += 1
    return non_blank, blank


def slice_sprite_sheet(
    image_path: Path,
    cols: int,
    rows: int,
    out_dir: Path,
    *,
    grid_source: str,
    rel_fn: Any,
) -> dict[str, Any]:
    """Slice a single sprite sheet into non-blank PNG card crops inside `out_dir`."""
    out_dir.mkdir(parents=True, exist_ok=True)
    non_blank_paths: list[str] = []
    blank_count = 0

    with Image.open(image_path) as img:
        width, height = int(img.width), int(img.height)
        for row in range(rows):
            for col in range(cols):
                crop = img.crop(_cell_box(width, height, cols, rows, col, row))
                if is_blank_card_cell(crop):
                    blank_count += 1
                    continue
                cell_path = out_dir / f"r{row + 1:02d}_c{col + 1:02d}.png"
                crop.save(cell_path, format="PNG")
                non_blank_paths.append(rel_fn(cell_path))

    cell_ar = round((width / cols) / (height / rows), 4)
    return {
        "sourcePath": rel_fn(image_path),
        "width": width,
        "height": height,
        "cols": cols,
        "rows": rows,
        "gridSource": grid_source,
        "nonBlankCells": len(non_blank_paths),
        "blankCells": blank_count,
        "cellAspectRatio": cell_ar,
        "cellsDir": rel_fn(out_dir),
        "sampleCells": non_blank_paths[:4],
    }
