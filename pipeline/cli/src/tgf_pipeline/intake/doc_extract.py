"""Deterministic Stage 0 core PDF text extraction and scanned-page rendering."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any

import pypdfium2 as pdfium

from tgf_pipeline.intake.fs_utils import (
    MAX_READ_FILE_BYTES,
    MAX_READ_FILE_PIXELS,
    TILE_OVERLAP_PX,
    compute_lossless_page_scale,
    has_symlink_component,
    save_lossless_page_images,
)
from tgf_pipeline.intake.slicer import write_json
from tgf_pipeline.state.store import atomic_write_text

DEFAULT_MAX_RENDER_PAGES: int | None = None
DEFAULT_RENDER_SCALE = 1.5
DEFAULT_LARGE_PDF_BYTES = 20 * 1024 * 1024

_SAFE_DOC_ID_RE = re.compile(r"\A[A-Za-z0-9][A-Za-z0-9._-]{0,127}\Z")


def _validate_doc_id(raw: Any) -> str:
    doc_id = str(raw or "").strip()
    if not doc_id or ".." in doc_id or not _SAFE_DOC_ID_RE.fullmatch(doc_id):
        raise ValueError(f"Unsafe Stage 0 docId: {raw!r}")
    return doc_id


def _load_cache(index_path: Path, root: Path) -> dict[str, Any]:
    if has_symlink_component(root, index_path):
        raise ValueError(f"Invalid localize-inputs cache path: {index_path}")
    if not index_path.exists():
        return {}
    if not index_path.is_file():
        raise ValueError(f"Invalid localize-inputs cache path: {index_path}")
    try:
        parsed = json.loads(index_path.read_text(encoding="utf-8"))
        return parsed if isinstance(parsed, dict) else {}
    except (OSError, ValueError):
        return {}


def _is_safe_cached_file(root: Path, rel: Any) -> bool:
    if not isinstance(rel, str) or not rel:
        return False
    rel_path = Path(rel)
    if rel_path.is_absolute() or ".." in rel_path.parts:
        return False
    target = root / rel_path
    if has_symlink_component(root, target):
        return False
    try:
        resolved = target.resolve()
    except OSError:
        return False
    return resolved.is_relative_to(root) and resolved.is_file()


def _cache_outputs_valid(root: Path, result: dict[str, Any]) -> bool:
    mode = result.get("mode")
    if mode == "empty":
        return True
    if mode == "text":
        return _is_safe_cached_file(root, result.get("textPath"))
    if mode == "rendered_pages":
        paths = result.get("imagePaths")
        if not isinstance(paths, list) or not paths:
            return False
        if not all(_is_safe_cached_file(root, rel) for rel in paths):
            return False
        page_entries = result.get("pageImages")
        if page_entries is not None:
            if not isinstance(page_entries, list) or not page_entries:
                return False
            for entry in page_entries:
                if not isinstance(entry, dict) or not isinstance(entry.get("imagePaths"), list):
                    return False
                if not entry["imagePaths"] or not all(
                    _is_safe_cached_file(root, rel) for rel in entry["imagePaths"]
                ):
                    return False
        return True
    return False


def _extract_single_pdf(
    root: Path,
    inputs_dir: Path,
    doc_id: str,
    rel_path: str,
    pdf_path: Path,
    *,
    size_bytes: int,
    max_render_pages: int | None,
    render_scale: float,
    large_pdf_bytes: int,
    max_read_file_pixels: int,
    max_read_file_bytes: int,
) -> dict[str, Any]:
    oversized = size_bytes >= large_pdf_bytes
    doc = pdfium.PdfDocument(str(pdf_path))
    try:
        page_count = len(doc)
        if page_count == 0:
            return {
                "docId": doc_id, "mode": "empty", "sourcePath": rel_path,
                "textPath": None, "pageCount": 0, "charCount": 0,
                "sizeBytes": size_bytes, "oversized": oversized, "imagePaths": [],
            }
        page_texts: list[str] = []
        char_count = 0
        for idx in range(page_count):
            page = doc[idx]
            try:
                textpage = page.get_textpage()
                try:
                    raw = textpage.get_text_range().replace("\r\n", "\n").strip()
                finally:
                    textpage.close()
            finally:
                page.close()
            page_texts.append(raw)
            char_count += len("".join(raw.split()))

        if char_count > 0:
            txt_path = inputs_dir / f"rule-{doc_id}.txt"
            if has_symlink_component(root, txt_path):
                raise ValueError(f"Refusing symlink target: {txt_path}")
            chunks = [
                f"=== Page {idx + 1}/{page_count} ===\n{text}\n"
                for idx, text in enumerate(page_texts)
            ]
            atomic_write_text(txt_path, "\n".join(chunks))
            return {
                "docId": doc_id,
                "mode": "text",
                "sourcePath": rel_path,
                "textPath": txt_path.relative_to(root).as_posix(),
                "pageCount": page_count,
                "charCount": char_count,
                "sizeBytes": size_bytes,
                "oversized": oversized,
                "imagePaths": [],
            }

        pages_dir = inputs_dir / f"pages-{doc_id}"
        if has_symlink_component(root, pages_dir):
            raise ValueError(f"Refusing symlink target directory: {pages_dir}")
        pages_dir.mkdir(parents=True, exist_ok=True)
        for stale in pages_dir.glob("page-*.png"):
            if not stale.is_symlink():
                stale.unlink(missing_ok=True)
        render_limit = (
            page_count if max_render_pages is None else min(page_count, max_render_pages)
        )
        image_paths: list[str] = []
        page_images: list[dict[str, Any]] = []
        for idx in range(render_limit):
            page = doc[idx]
            try:
                pt_w, pt_h = page.get_size()
                page_scale = compute_lossless_page_scale(
                    pt_w, pt_h, render_scale, max_pixels=max_read_file_pixels
                )
                bitmap = page.render(scale=page_scale)
                try:
                    pil_img = bitmap.to_pil()
                    try:
                        img_w, img_h = int(pil_img.width), int(pil_img.height)
                        saved_files, tiled = save_lossless_page_images(
                            pil_img, pages_dir, root, f"page-{idx + 1:03d}",
                            max_pixels=max_read_file_pixels, max_bytes=max_read_file_bytes,
                            overlap_px=TILE_OVERLAP_PX,
                        )
                        saved_paths = [fp.relative_to(root).as_posix() for fp in saved_files]
                    finally:
                        pil_img.close()
                finally:
                    bitmap.close()
            finally:
                page.close()
            image_paths.extend(saved_paths)
            page_images.append(
                {
                    "page": idx + 1,
                    "imagePaths": saved_paths,
                    "width": img_w,
                    "height": img_h,
                    "scale": round(page_scale, 4),
                    "tiled": tiled,
                }
            )
        return {
            "docId": doc_id,
            "mode": "rendered_pages",
            "sourcePath": rel_path,
            "textPath": None,
            "pageCount": page_count,
            "renderedPages": render_limit,
            "truncated": page_count > render_limit,
            "charCount": 0,
            "sizeBytes": size_bytes,
            "oversized": oversized,
            "imagePaths": image_paths,
            "pageImages": page_images,
        }
    finally:
        doc.close()


def prepare_core_doc_inputs(
    output_dir: Path,
    *,
    max_render_pages: int | None = DEFAULT_MAX_RENDER_PAGES,
    render_scale: float = DEFAULT_RENDER_SCALE,
    large_pdf_bytes: int = DEFAULT_LARGE_PDF_BYTES,
    max_read_file_pixels: int = MAX_READ_FILE_PIXELS,
    max_read_file_bytes: int = MAX_READ_FILE_BYTES,
) -> dict[str, dict[str, Any]]:
    """Pre-extract text or lossless full-page renders for Stage 0 `coreDocuments`."""
    if max_render_pages is not None and max_render_pages < 1:
        raise ValueError(f"max_render_pages must be >= 1 or None, got {max_render_pages}")
    if render_scale <= 0:
        raise ValueError(f"render_scale must be > 0, got {render_scale}")
    if max_read_file_pixels < 1:
        raise ValueError(f"max_read_file_pixels must be >= 1, got {max_read_file_pixels}")
    if max_read_file_bytes < 1:
        raise ValueError(f"max_read_file_bytes must be >= 1, got {max_read_file_bytes}")

    root = output_dir.resolve()
    manifest_path = root / "intake-manifest.json"
    if has_symlink_component(root, manifest_path) or not manifest_path.is_file():
        raise FileNotFoundError(f"Missing Stage 0 intake-manifest.json: {manifest_path}")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))

    inputs_dir = root / "meta" / "localize-inputs"
    if has_symlink_component(root, inputs_dir):
        raise ValueError(f"Refusing symlink directory: {inputs_dir}")
    index_path = inputs_dir / "index.json"
    cache = _load_cache(index_path, root)
    updated_cache = dict(cache)
    docs_out: dict[str, dict[str, Any]] = {}
    wrote_any = False

    for raw_doc in manifest.get("coreDocuments", []):
        doc_id = _validate_doc_id(raw_doc.get("docId"))
        rel_path = str(raw_doc.get("materializedPath") or "").strip()
        if not rel_path:
            docs_out[doc_id] = {
                "docId": doc_id, "mode": "missing", "sourcePath": "",
                "textPath": None, "imagePaths": [], "sizeBytes": 0, "oversized": False,
            }
            continue

        candidate = root / rel_path
        if has_symlink_component(root, candidate):
            raise ValueError(f"Refusing symlink or out-of-root PDF path: {rel_path}")
        pdf_path = candidate.resolve()
        if not pdf_path.is_relative_to(root):
            raise ValueError(f"PDF path escapes output_dir: {rel_path}")
        if not pdf_path.is_file():
            docs_out[doc_id] = {
                "docId": doc_id, "mode": "missing", "sourcePath": rel_path,
                "textPath": None, "imagePaths": [], "sizeBytes": 0, "oversized": False,
            }
            continue

        stat = pdf_path.stat()
        cached = cache.get(doc_id)
        if (
            isinstance(cached, dict)
            and cached.get("sourcePath") == rel_path
            and cached.get("sizeBytes") == stat.st_size
            and cached.get("mtimeNs") == stat.st_mtime_ns
            and cached.get("maxRenderPages") == max_render_pages
            and cached.get("renderScale") == render_scale
            and cached.get("largePdfBytes") == large_pdf_bytes
            and cached.get("maxReadFilePixels") == max_read_file_pixels
            and cached.get("maxReadFileBytes") == max_read_file_bytes
            and isinstance(cached.get("result"), dict)
            and _cache_outputs_valid(root, cached["result"])
        ):
            docs_out[doc_id] = {**cached["result"], "cached": True}
            continue

        inputs_dir.mkdir(parents=True, exist_ok=True)
        extracted = _extract_single_pdf(
            root, inputs_dir, doc_id, rel_path, pdf_path,
            size_bytes=stat.st_size, max_render_pages=max_render_pages,
            render_scale=render_scale, large_pdf_bytes=large_pdf_bytes,
            max_read_file_pixels=max_read_file_pixels,
            max_read_file_bytes=max_read_file_bytes,
        )
        updated_cache[doc_id] = {
            "sourcePath": rel_path, "sizeBytes": stat.st_size, "mtimeNs": stat.st_mtime_ns,
            "maxRenderPages": max_render_pages, "renderScale": render_scale,
            "largePdfBytes": large_pdf_bytes, "maxReadFilePixels": max_read_file_pixels,
            "maxReadFileBytes": max_read_file_bytes, "result": extracted,
        }
        docs_out[doc_id] = {**extracted, "cached": False}
        wrote_any = True

    if wrote_any:
        write_json(index_path, updated_cache)
    return docs_out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Pre-extract Stage 0 core PDFs for localization.")
    parser.add_argument("--output", type=Path, required=True, help="Stage 0 intake directory")
    parser.add_argument(
        "--max-render-pages",
        type=int,
        default=DEFAULT_MAX_RENDER_PAGES,
        help="Optional cap on rendered pages per scanned PDF (default: render all pages)",
    )
    parser.add_argument("--render-scale", type=float, default=DEFAULT_RENDER_SCALE)
    args = parser.parse_args(argv)
    docs = prepare_core_doc_inputs(
        args.output,
        max_render_pages=args.max_render_pages,
        render_scale=args.render_scale,
    )
    print(json.dumps({"docs": docs}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
