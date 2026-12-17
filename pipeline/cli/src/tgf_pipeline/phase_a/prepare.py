"""Deterministic Phase A input preparation: PDF rendering, text extraction, and asset inventory."""

from __future__ import annotations

import csv
import json
import re
from pathlib import Path
from typing import Any

import pypdfium2 as pdfium
from PIL import Image

from tgf_pipeline.paths import GamePaths
from tgf_pipeline.state.store import atomic_write_text

IMAGE_EXTENSIONS: frozenset[str] = frozenset({".png", ".jpg", ".jpeg", ".webp"})
TEXT_EXTENSIONS: frozenset[str] = frozenset({".md", ".txt"})
RULEBOOK_EXTENSIONS: frozenset[str] = frozenset({".pdf"}) | IMAGE_EXTENSIONS | TEXT_EXTENSIONS
COMPONENT_EXTENSIONS: frozenset[str] = frozenset({".csv", ".json"}) | TEXT_EXTENSIONS

STEM_SANITIZE_RE = re.compile(r"[^\w.-]+")
PARALLEL_PAGE_THRESHOLD = 16


def _rel_posix(target: Path, base: Path) -> str:
    return target.resolve().relative_to(base.resolve()).as_posix()


def _is_hidden(path: Path, root: Path) -> bool:
    rel = path.relative_to(root)
    return any(part.startswith(".") for part in rel.parts)


def _list_supported_files(subdir: Path, allowed_exts: frozenset[str]) -> list[Path]:
    if not subdir.is_dir():
        return []
    files = [
        candidate
        for candidate in subdir.rglob("*")
        if candidate.is_file()
        and not _is_hidden(candidate, subdir)
        and candidate.suffix.lower() in allowed_exts
    ]
    files.sort(key=lambda p: p.relative_to(subdir).as_posix())
    return files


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
    rulebook_files: list[Path],
    pages_dir: Path,
    dpi: int,
) -> tuple[list[dict[str, Any]], list[dict[str, Any]]]:
    pages_text: list[dict[str, Any]] = []
    manifest_entries: list[dict[str, Any]] = []
    used_stems: dict[str, int] = {}

    for file_path in rulebook_files:
        suffix = file_path.suffix.lower()
        rel_source = _rel_posix(file_path, paths.repo_root)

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
                        bitmap = page.render(scale=scale)
                        try:
                            pil_img = bitmap.to_pil()
                            try:
                                out_path = pages_dir / f"{stem_prefix}-p{page_num:03d}.png"
                                pil_img.save(out_path, format="PNG")
                                width, height = int(pil_img.width), int(pil_img.height)
                            finally:
                                pil_img.close()
                        finally:
                            bitmap.close()
                        rel_png = _rel_posix(out_path, paths.repo_root)
                        rendered_paths.append(rel_png)

                        textpage = page.get_textpage()
                        try:
                            text = (
                                textpage.get_text_range().replace("\r\n", "\n").strip()
                            )
                        finally:
                            textpage.close()
                        pages_text.append(
                            {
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
                        )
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

        text = file_path.read_text(encoding="utf-8").strip()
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
    rel_source = _rel_posix(file_path, repo_root)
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

    text = file_path.read_text(encoding="utf-8").strip()
    detail = {"path": rel_source, "kind": "text", "charCount": len(text), "text": text}
    brief = {"path": rel_source, "kind": "text", "charCount": len(text)}
    return detail, brief


def _build_chunk_plan(pages_text: list[dict[str, Any]], chunk_size: int) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    for offset in range(0, len(pages_text), chunk_size):
        batch = pages_text[offset : offset + chunk_size]
        chunks.append(
            {
                "chunkIndex": len(chunks) + 1,
                "startPage": batch[0]["globalPage"],
                "endPage": batch[-1]["globalPage"],
                "pageCount": len(batch),
                "pages": [entry["globalPage"] for entry in batch],
                "imagePaths": [entry["imagePath"] for entry in batch if entry["imagePath"]],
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
) -> dict[str, Any]:
    """Prepare raw inputs under `inputs/<gameId>` into `data/pipeline/<gameId>/prepared/`."""
    if dpi <= 0:
        raise ValueError(f"dpi must be positive, got {dpi}")
    if chunk_size <= 0:
        raise ValueError(f"chunk_size must be positive, got {chunk_size}")
    if not paths.inputs_dir.is_dir():
        raise FileNotFoundError(f"Inputs directory not found: {paths.inputs_dir}")

    rulebook_files = _list_supported_files(paths.inputs_dir / "rulebook", RULEBOOK_EXTENSIONS)
    component_files = _list_supported_files(paths.inputs_dir / "components", COMPONENT_EXTENSIONS)
    reference_files = _list_supported_files(paths.inputs_dir / "reference", IMAGE_EXTENSIONS)

    if not (rulebook_files or component_files or reference_files):
        raise ValueError(
            f"Inputs directory {paths.inputs_dir} is empty or contains no supported files "
            "under rulebook/, components/, or reference/"
        )

    prepared_dir = paths.work_dir / "prepared"
    pages_dir = prepared_dir / "pages"
    pages_dir.mkdir(parents=True, exist_ok=True)
    for stale_png in pages_dir.glob("*.png"):
        stale_png.unlink(missing_ok=True)

    pages_text, rulebook_manifest = _prepare_rulebook(paths, rulebook_files, pages_dir, dpi)

    component_details: list[dict[str, Any]] = []
    component_manifest: list[dict[str, Any]] = []
    for comp_file in component_files:
        detail, brief = _parse_component_file(comp_file, paths.repo_root)
        component_details.append(detail)
        component_manifest.append(brief)

    reference_images: list[dict[str, Any]] = []
    for ref_file in reference_files:
        width, height = _read_image_dimensions(ref_file)
        reference_images.append(
            {
                "path": _rel_posix(ref_file, paths.repo_root),
                "fileName": ref_file.name,
                "width": width,
                "height": height,
                "aspectRatio": round(width / height, 4),
            }
        )

    total_pages = len(pages_text)
    chunk_plan = _build_chunk_plan(pages_text, chunk_size)
    orchestration_hint = (
        "run_workflow_parallel" if total_pages >= PARALLEL_PAGE_THRESHOLD else "sequential"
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
        "dpi": dpi,
        "chunkSize": chunk_size,
        "preparedDir": _rel_posix(prepared_dir, paths.repo_root),
        "pagesTextPath": _rel_posix(pages_text_path, paths.repo_root),
        "componentsSummaryPath": _rel_posix(components_summary_path, paths.repo_root),
        "totalPages": total_pages,
        "rulebookFiles": rulebook_manifest,
        "componentFiles": component_manifest,
        "referenceImages": reference_images,
        "chunkPlan": chunk_plan,
        "orchestrationHint": orchestration_hint,
    }
    _write_json_atomic(manifest_path, manifest)
    return manifest
