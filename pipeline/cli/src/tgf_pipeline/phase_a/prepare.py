"""Deterministic Phase A input preparation: PDF rendering, text extraction, and sheet slicing."""

from __future__ import annotations

import csv
import json
import re
import shutil
from pathlib import Path
from typing import Any

import pypdfium2 as pdfium
from PIL import Image, UnidentifiedImageError

from tgf_pipeline.intake.fs_utils import (
    compute_lossless_page_scale,
    save_lossless_page_images,
)
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.phase_a.readiness import (
    IMAGE_EXTENSIONS,
    classify_input_files,
)
from tgf_pipeline.phase_a.sprites import (
    detect_sprite_sheet_groups,
    slice_sprite_sheet,
)
from tgf_pipeline.registry import resolve_input_dir
from tgf_pipeline.state.store import atomic_write_text

STEM_SANITIZE_RE = re.compile(r"[^\w.-]+")
PARALLEL_PAGE_THRESHOLD = 16


def _safe_rel_posix(target: Path, base: Path) -> str:
    resolved_target = target.resolve()
    resolved_base = base.resolve()
    try:
        return resolved_target.relative_to(resolved_base).as_posix()
    except ValueError:
        return resolved_target.as_posix()


def _read_image_dimensions(image_path: Path) -> tuple[int, int]:
    """Read exact pixel width and height using Pillow."""
    with Image.open(image_path) as img:
        width, height = int(img.width), int(img.height)
    if width <= 0 or height <= 0:
        raise ValueError(f"Invalid image dimensions ({width}x{height}) for {image_path}")
    return width, height


def _unique_stem_prefix(stem: str, used_stems: dict[str, int]) -> str:
    cleaned = STEM_SANITIZE_RE.sub("_", stem).strip("._") or "rulebook"
    count = used_stems.get(cleaned, 0) + 1
    used_stems[cleaned] = count
    return cleaned if count == 1 else f"{cleaned}-{count}"


def _prepare_rulebook(
    paths: GamePaths,
    rulebook_files: tuple[Path, ...],
    pages_dir: Path,
    dpi: int,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    pages_text: list[dict[str, Any]] = []
    manifest_entries: list[dict[str, Any]] = []
    used_stems: dict[str, int] = {}

    for file_path in rulebook_files:
        suffix = file_path.suffix.lower()
        rel_source = _safe_rel_posix(file_path, paths.repo_root)

        if suffix == ".pdf":
            stem_prefix = _unique_stem_prefix(file_path.stem, used_stems)
            rendered_paths: list[str] = []
            scale = dpi / 72.0
            doc = pdfium.PdfDocument(str(file_path))
            try:
                page_count = len(doc)
                for idx in range(page_count):
                    page = doc[idx]
                    try:
                        page_num = idx + 1
                        pt_w, pt_h = page.get_size()
                        page_scale = compute_lossless_page_scale(pt_w, pt_h, scale)
                        bitmap = page.render(scale=page_scale)
                        try:
                            pil_img = bitmap.to_pil()
                            try:
                                width, height = int(pil_img.width), int(pil_img.height)
                                saved_files, tiled = save_lossless_page_images(
                                    pil_img,
                                    pages_dir,
                                    paths.repo_root.resolve(),
                                    f"{stem_prefix}-p{page_num:03d}",
                                )
                            finally:
                                pil_img.close()
                        finally:
                            bitmap.close()
                        rel_pngs = [_safe_rel_posix(fp, paths.repo_root) for fp in saved_files]
                        rel_png = rel_pngs[0]
                        rendered_paths.extend(rel_pngs)

                        textpage = page.get_textpage()
                        try:
                            text = textpage.get_text_range().replace("\r\n", "\n").strip()
                        finally:
                            textpage.close()
                        page_entry: dict[str, Any] = {
                            "globalPage": len(pages_text) + 1,
                            "sourceFile": rel_source,
                            "sourceKind": "pdf",
                            "pageNumber": page_num,
                            "imagePath": rel_png,
                            "width": width,
                            "height": height,
                            "text": text,
                            "charCount": len(text),
                        }
                        if tiled:
                            page_entry["tileImagePaths"] = rel_pngs
                        pages_text.append(page_entry)
                    finally:
                        page.close()
            finally:
                doc.close()
            manifest_entries.append(
                {
                    "path": rel_source,
                    "kind": "pdf",
                    "pageCount": page_count,
                    "renderedPages": rendered_paths,
                }
            )
            continue

        if suffix in IMAGE_EXTENSIONS:
            width, height = _read_image_dimensions(file_path)
            pages_text.append(
                {
                    "globalPage": len(pages_text) + 1,
                    "sourceFile": rel_source,
                    "sourceKind": "image",
                    "pageNumber": 1,
                    "imagePath": rel_source,
                    "width": width,
                    "height": height,
                    "text": "",
                    "charCount": 0,
                }
            )
            manifest_entries.append(
                {
                    "path": rel_source,
                    "kind": "image",
                    "pageCount": 1,
                    "width": width,
                    "height": height,
                    "aspectRatio": round(width / height, 4),
                }
            )
            continue

        text = file_path.read_text(encoding="utf-8", errors="replace").strip()
        pages_text.append(
            {
                "globalPage": len(pages_text) + 1,
                "sourceFile": rel_source,
                "sourceKind": "text",
                "pageNumber": 1,
                "imagePath": None,
                "width": None,
                "height": None,
                "text": text,
                "charCount": len(text),
            }
        )
        manifest_entries.append(
            {
                "path": rel_source,
                "kind": "text",
                "pageCount": 1,
                "charCount": len(text),
            }
        )

    return pages_text, manifest_entries


def _parse_component_file(
    file_path: Path, repo_root: Path
) -> tuple[dict[str, Any], dict[str, Any]]:
    rel_source = _safe_rel_posix(file_path, repo_root)
    suffix = file_path.suffix.lower()

    if suffix == ".csv":
        with file_path.open("r", encoding="utf-8-sig", newline="") as handle:
            all_rows = list(csv.reader(handle))
        headers = [col.strip() for col in all_rows[0]] if all_rows else []
        rows: list[dict[str, str]] = []
        for raw_row in all_rows[1:]:
            if not any(cell.strip() for cell in raw_row):
                continue
            rows.append(
                {
                    header: (raw_row[i].strip() if i < len(raw_row) else "")
                    for i, header in enumerate(headers)
                }
            )
        detail = {
            "path": rel_source,
            "kind": "csv",
            "headers": headers,
            "rowCount": len(rows),
            "rows": rows,
        }
        brief = {
            "path": rel_source,
            "kind": "csv",
            "headers": headers,
            "rowCount": len(rows),
        }
        return detail, brief

    if suffix == ".json":
        try:
            payload = json.loads(file_path.read_text(encoding="utf-8"))
        except json.JSONDecodeError as exc:
            raise ValueError(f"Invalid JSON in component file {file_path}: {exc}") from exc
        item_count = len(payload) if isinstance(payload, (list, dict)) else 1
        detail = {
            "path": rel_source,
            "kind": "json",
            "itemCount": item_count,
            "data": payload,
        }
        brief = {"path": rel_source, "kind": "json", "itemCount": item_count}
        return detail, brief

    text = file_path.read_text(encoding="utf-8", errors="replace").strip()
    detail = {"path": rel_source, "kind": "text", "charCount": len(text), "text": text}
    brief = {"path": rel_source, "kind": "text", "charCount": len(text)}
    return detail, brief


def _build_chunk_plan(pages_text: list[dict[str, Any]], chunk_size: int) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    for offset in range(0, len(pages_text), chunk_size):
        batch = pages_text[offset : offset + chunk_size]
        image_paths: list[str] = []
        for entry in batch:
            tiles = entry.get("tileImagePaths")
            if isinstance(tiles, list) and tiles:
                image_paths.extend(str(p) for p in tiles if p)
            elif entry.get("imagePath"):
                image_paths.append(str(entry["imagePath"]))
        chunks.append(
            {
                "chunkIndex": len(chunks) + 1,
                "startPage": batch[0]["globalPage"],
                "endPage": batch[-1]["globalPage"],
                "pageCount": len(batch),
                "pages": [entry["globalPage"] for entry in batch],
                "imagePaths": image_paths,
            }
        )
    return chunks


def _write_json_atomic(target: Path, payload: dict[str, Any]) -> None:
    serialized = json.dumps(payload, indent=2, ensure_ascii=False) + "\n"
    atomic_write_text(target, serialized)


def prepare_inputs(
    paths: GamePaths,
    dpi: int = 150,
    chunk_size: int = 8,
    *,
    input_dir_override: Path | None = None,
    sheet_grid: tuple[int, int] | None = None,
    slice_sheets: bool = True,
) -> dict[str, Any]:
    """Prepare raw inputs (via local registry or `inputs/<gameId>`) into `data/pipeline/<id>/`."""
    if dpi <= 0:
        raise ValueError(f"dpi must be positive, got {dpi}")
    if chunk_size <= 0:
        raise ValueError(f"chunk_size must be positive, got {chunk_size}")

    resolved_input_dir = resolve_input_dir(paths, input_dir_override)
    if not resolved_input_dir.is_dir():
        raise FileNotFoundError(f"Inputs directory not found: {resolved_input_dir}")

    manifest_marker = resolved_input_dir / "intake-manifest.json"
    if manifest_marker.exists() or manifest_marker.is_symlink():
        from tgf_pipeline.phase_a.intake_bridge import prepare_from_intake_manifest

        return prepare_from_intake_manifest(
            paths, resolved_input_dir, dpi=dpi, chunk_size=chunk_size
        )

    classified = classify_input_files(resolved_input_dir)
    if not (
        classified.rulebook_files
        or classified.component_files
        or classified.visual_files
        or classified.model_3d_files
    ):
        raise ValueError(
            f"Inputs directory {resolved_input_dir} is empty or contains no supported files"
        )

    prepared_dir = paths.work_dir / "prepared"
    pages_dir = prepared_dir / "pages"
    pages_dir.mkdir(parents=True, exist_ok=True)
    for stale_png in pages_dir.glob("*.png"):
        stale_png.unlink(missing_ok=True)

    sheets_dir = prepared_dir / "sheets"
    if sheets_dir.exists():
        shutil.rmtree(sheets_dir)

    pages_text, rulebook_manifest = _prepare_rulebook(
        paths, classified.rulebook_files, pages_dir, dpi
    )

    component_details: list[dict[str, Any]] = []
    component_manifest: list[dict[str, Any]] = []
    for comp_file in classified.component_files:
        detail, brief = _parse_component_file(comp_file, paths.repo_root)
        component_details.append(detail)
        component_manifest.append(brief)

    visual_entries: list[tuple[Path, int, int]] = []
    skipped_visual_files: list[dict[str, str]] = []
    for vf in classified.visual_files:
        try:
            visual_entries.append((vf, *_read_image_dimensions(vf)))
        except (UnidentifiedImageError, OSError, ValueError) as exc:
            skipped_visual_files.append(
                {"path": _safe_rel_posix(vf, paths.repo_root), "error": str(exc)}
            )
    sheet_groups = detect_sprite_sheet_groups(visual_entries, explicit_grid=sheet_grid)
    sliced_sheet_files: set[Path] = set()
    sprite_sheets_manifest: list[dict[str, Any]] = []
    total_sheet_cells = 0

    if slice_sheets and sheet_groups:
        used_sheet_stems: dict[str, int] = {}
        for group in sheet_groups:
            if group.cols is None or group.rows is None:
                continue
            for sheet_path in group.files:
                sliced_sheet_files.add(sheet_path)
                stem_dir = sheets_dir / _unique_stem_prefix(sheet_path.stem, used_sheet_stems)
                sheet_info = slice_sprite_sheet(
                    sheet_path,
                    group.cols,
                    group.rows,
                    stem_dir,
                    grid_source=group.grid_source,
                    rel_fn=lambda p: _safe_rel_posix(p, paths.repo_root),
                )
                total_sheet_cells += int(sheet_info["nonBlankCells"])
                sprite_sheets_manifest.append(sheet_info)

    reference_images: list[dict[str, Any]] = []
    for ref_file, width, height in visual_entries:
        if ref_file in sliced_sheet_files:
            continue
        reference_images.append(
            {
                "path": _safe_rel_posix(ref_file, paths.repo_root),
                "fileName": ref_file.name,
                "width": width,
                "height": height,
                "aspectRatio": round(width / height, 4),
            }
        )

    models_3d_manifest: list[dict[str, Any]] = [
        {
            "path": _safe_rel_posix(model_path, paths.repo_root),
            "fileName": model_path.name,
            "format": model_path.suffix.lower().lstrip("."),
            "needsGlbConversion": model_path.suffix.lower() in {".obj", ".fbx"},
        }
        for model_path in classified.model_3d_files
    ]

    ignored_l2_rel = [
        _safe_rel_posix(p, paths.repo_root) for p in classified.ignored_l2_files
    ]

    total_pages = len(pages_text)
    chunk_plan = _build_chunk_plan(pages_text, chunk_size)
    orchestration_hint = (
        "run_workflow_parallel"
        if (total_pages >= PARALLEL_PAGE_THRESHOLD or bool(sprite_sheets_manifest))
        else "sequential"
    )

    pages_text_path = prepared_dir / "pages-text.json"
    components_summary_path = prepared_dir / "components-summary.json"
    manifest_path = prepared_dir / "manifest.json"

    _write_json_atomic(
        pages_text_path,
        {
            "gameId": paths.game_id,
            "schemaVersion": 1,
            "totalPages": total_pages,
            "pages": pages_text,
        },
    )
    _write_json_atomic(
        components_summary_path,
        {
            "gameId": paths.game_id,
            "schemaVersion": 1,
            "files": component_details,
        },
    )

    manifest: dict[str, Any] = {
        "gameId": paths.game_id,
        "schemaVersion": 1,
        "inputDir": _safe_rel_posix(resolved_input_dir, paths.repo_root),
        "dpi": dpi,
        "chunkSize": chunk_size,
        "preparedDir": _safe_rel_posix(prepared_dir, paths.repo_root),
        "pagesTextPath": _safe_rel_posix(pages_text_path, paths.repo_root),
        "componentsSummaryPath": _safe_rel_posix(components_summary_path, paths.repo_root),
        "totalPages": total_pages,
        "rulebookFiles": rulebook_manifest,
        "componentFiles": component_manifest,
        "referenceImages": reference_images,
        "skippedVisualFiles": skipped_visual_files,
        "spriteSheets": sprite_sheets_manifest,
        "totalSpriteSheetCells": total_sheet_cells,
        "models3d": models_3d_manifest,
        "ignoredL2Files": ignored_l2_rel,
        "chunkPlan": chunk_plan,
        "orchestrationHint": orchestration_hint,
    }
    _write_json_atomic(manifest_path, manifest)
    return manifest
