"""Deterministic Stage 0 PDF text extraction, per-page quality diagnostics, and lossless renders."""

from __future__ import annotations

import argparse
import json
import re
from pathlib import Path
from typing import Any

import pypdfium2 as pdfium

from tgf_pipeline.intake.doc_quality import (
    DEFAULT_RENDER_MODE,
    VALID_RENDER_MODES,
    analyze_page_text_quality,
    summarize_doc_quality,
)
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
CACHE_SCHEMA_VERSION = 2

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


def _has_valid_cached_images(root: Path, result: dict[str, Any]) -> bool:
    paths = result.get("imagePaths")
    if not isinstance(paths, list) or not paths:
        return False
    if not all(_is_safe_cached_file(root, rel) for rel in paths):
        return False
    page_entries = result.get("pageImages")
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


def _cache_outputs_valid(root: Path, result: dict[str, Any]) -> bool:
    mode = result.get("mode")
    if mode == "empty":
        return True
    if not isinstance(result.get("pageDiagnostics"), list) or not isinstance(
        result.get("qualitySummary"), dict
    ):
        return False
    if mode == "text":
        return _is_safe_cached_file(root, result.get("textPath"))
    if mode == "rendered_pages":
        return _has_valid_cached_images(root, result)
    if mode == "hybrid":
        return _is_safe_cached_file(root, result.get("textPath")) and _has_valid_cached_images(
            root, result
        )
    return False


def _render_selected_pages(
    doc: pdfium.PdfDocument,
    pages_dir: Path,
    root: Path,
    pages_to_render: list[int],
    *,
    render_scale: float,
    max_read_file_pixels: int,
    max_read_file_bytes: int,
) -> tuple[list[str], list[dict[str, Any]]]:
    if has_symlink_component(root, pages_dir):
        raise ValueError(f"Refusing symlink target directory: {pages_dir}")
    pages_dir.mkdir(parents=True, exist_ok=True)
    for stale in pages_dir.glob("page-*.png"):
        if not stale.is_symlink():
            stale.unlink(missing_ok=True)

    image_paths: list[str] = []
    page_images: list[dict[str, Any]] = []
    for idx in pages_to_render:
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
        page_images.append({
            "page": idx + 1, "imagePaths": saved_paths, "width": img_w, "height": img_h,
            "scale": round(page_scale, 4), "tiled": tiled,
        })
    return image_paths, page_images


def _doc_result(
    doc_id: str, doc_group: str, mode: str, render_mode: str, rel_path: str, **extra: Any
) -> dict[str, Any]:
    base: dict[str, Any] = {
        "docId": doc_id, "docGroup": doc_group, "mode": mode, "renderMode": render_mode,
        "sourcePath": rel_path, "textPath": None, "pageCount": 0, "renderedPages": 0,
        "truncated": False, "charCount": 0, "sizeBytes": 0, "oversized": False,
        "imagePaths": [], "pageImages": [], "pageDiagnostics": [],
        "qualitySummary": summarize_doc_quality([]),
    }
    base.update(extra)
    return base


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
    render_mode: str = DEFAULT_RENDER_MODE,
    doc_group: str = "core",
) -> dict[str, Any]:
    oversized = size_bytes >= large_pdf_bytes
    doc = pdfium.PdfDocument(str(pdf_path))
    try:
        page_count = len(doc)
        if page_count == 0:
            return _doc_result(
                doc_id, doc_group, "empty", render_mode, rel_path,
                sizeBytes=size_bytes, oversized=oversized,
            )

        page_texts: list[str] = []
        page_diagnostics: list[dict[str, Any]] = []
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
            diag = analyze_page_text_quality(idx + 1, raw)
            page_diagnostics.append(diag)
            char_count += int(diag["charCount"])

        quality_summary = summarize_doc_quality(page_diagnostics)
        text_rel: str | None = None
        if char_count > 0:
            txt_path = inputs_dir / f"rule-{doc_id}.txt"
            if has_symlink_component(root, txt_path):
                raise ValueError(f"Refusing symlink target: {txt_path}")
            chunks = [
                f"=== Page {idx + 1}/{page_count} ===\n{text}\n"
                for idx, text in enumerate(page_texts)
            ]
            atomic_write_text(txt_path, "\n".join(chunks))
            text_rel = txt_path.relative_to(root).as_posix()

        render_limit = (
            page_count if max_render_pages is None else min(page_count, max_render_pages)
        )
        if char_count == 0 or render_mode == "hybrid":
            pages_to_render = list(range(render_limit))
            truncated = page_count > render_limit
        elif render_mode == "auto":
            risky_idxs = [int(d["page"]) - 1 for d in page_diagnostics if d.get("needsVisualCheck")]
            pages_to_render = [i for i in risky_idxs if i < render_limit]
            truncated = any(i >= render_limit for i in risky_idxs)
        else:
            pages_to_render = []
            truncated = False

        image_paths: list[str] = []
        page_images: list[dict[str, Any]] = []
        if pages_to_render:
            image_paths, page_images = _render_selected_pages(
                doc, inputs_dir / f"pages-{doc_id}", root, pages_to_render,
                render_scale=render_scale, max_read_file_pixels=max_read_file_pixels,
                max_read_file_bytes=max_read_file_bytes,
            )

        mode = "rendered_pages" if char_count == 0 else ("hybrid" if pages_to_render else "text")
        return _doc_result(
            doc_id, doc_group, mode, render_mode, rel_path,
            textPath=text_rel, pageCount=page_count, renderedPages=len(page_images),
            truncated=truncated, charCount=char_count, sizeBytes=size_bytes,
            oversized=oversized, imagePaths=image_paths, pageImages=page_images,
            pageDiagnostics=page_diagnostics, qualitySummary=quality_summary,
        )
    finally:
        doc.close()


def _validate_extract_args(
    max_render_pages: int | None,
    render_scale: float,
    max_read_file_pixels: int,
    max_read_file_bytes: int,
    render_mode: str,
    narrative_render_mode: str | None,
) -> None:
    if max_render_pages is not None and max_render_pages < 1:
        raise ValueError(f"max_render_pages must be >= 1 or None, got {max_render_pages}")
    if render_scale <= 0:
        raise ValueError(f"render_scale must be > 0, got {render_scale}")
    if max_read_file_pixels < 1:
        raise ValueError(f"max_read_file_pixels must be >= 1, got {max_read_file_pixels}")
    if max_read_file_bytes < 1:
        raise ValueError(f"max_read_file_bytes must be >= 1, got {max_read_file_bytes}")
    if render_mode not in VALID_RENDER_MODES:
        raise ValueError(
            f"Invalid render_mode {render_mode!r}; expected one of {', '.join(VALID_RENDER_MODES)}"
        )
    if narrative_render_mode is not None and narrative_render_mode not in VALID_RENDER_MODES:
        raise ValueError(
            f"Invalid narrative_render_mode {narrative_render_mode!r}; "
            f"expected one of {', '.join(VALID_RENDER_MODES)}"
        )


def prepare_core_doc_inputs(
    output_dir: Path,
    *,
    max_render_pages: int | None = DEFAULT_MAX_RENDER_PAGES,
    render_scale: float = DEFAULT_RENDER_SCALE,
    large_pdf_bytes: int = DEFAULT_LARGE_PDF_BYTES,
    max_read_file_pixels: int = MAX_READ_FILE_PIXELS,
    max_read_file_bytes: int = MAX_READ_FILE_BYTES,
    render_mode: str = DEFAULT_RENDER_MODE,
    include_narrative: bool = False,
    narrative_render_mode: str | None = None,
) -> dict[str, dict[str, Any]]:
    """Pre-extract text, per-page diagnostics, and lossless renders for Stage 0 PDFs."""
    _validate_extract_args(
        max_render_pages, render_scale, max_read_file_pixels,
        max_read_file_bytes, render_mode, narrative_render_mode,
    )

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

    doc_specs: list[tuple[dict[str, Any], str]] = [
        (raw_doc, "core") for raw_doc in manifest.get("coreDocuments", [])
    ]
    if include_narrative:
        doc_specs.extend(
            (raw_doc, "narrative") for raw_doc in manifest.get("narrativeDocuments", [])
        )

    seen_doc_ids: set[str] = set()
    for raw_doc, doc_group in doc_specs:
        doc_id = _validate_doc_id(raw_doc.get("docId"))
        if doc_id in seen_doc_ids:
            raise ValueError(f"Duplicate Stage 0 docId across manifest documents: {doc_id!r}")
        seen_doc_ids.add(doc_id)

        eff_render_mode = (
            narrative_render_mode or render_mode if doc_group == "narrative" else render_mode
        )
        rel_path = str(raw_doc.get("materializedPath") or "").strip()
        if not rel_path:
            docs_out[doc_id] = _doc_result(doc_id, doc_group, "missing", eff_render_mode, "")
            continue

        candidate = root / rel_path
        if has_symlink_component(root, candidate):
            raise ValueError(f"Refusing symlink or out-of-root PDF path: {rel_path}")
        pdf_path = candidate.resolve()
        if not pdf_path.is_relative_to(root):
            raise ValueError(f"PDF path escapes output_dir: {rel_path}")
        if not pdf_path.is_file():
            docs_out[doc_id] = _doc_result(doc_id, doc_group, "missing", eff_render_mode, rel_path)
            continue

        stat = pdf_path.stat()
        cache_key = {
            "cacheVersion": CACHE_SCHEMA_VERSION, "sourcePath": rel_path,
            "sizeBytes": stat.st_size, "mtimeNs": stat.st_mtime_ns,
            "maxRenderPages": max_render_pages, "renderScale": render_scale,
            "largePdfBytes": large_pdf_bytes, "maxReadFilePixels": max_read_file_pixels,
            "maxReadFileBytes": max_read_file_bytes, "renderMode": eff_render_mode,
            "docGroup": doc_group,
        }
        cached = cache.get(doc_id)
        if (
            isinstance(cached, dict)
            and all(cached.get(k) == v for k, v in cache_key.items())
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
            max_read_file_pixels=max_read_file_pixels, max_read_file_bytes=max_read_file_bytes,
            render_mode=eff_render_mode, doc_group=doc_group,
        )
        updated_cache[doc_id] = {**cache_key, "result": extracted}
        docs_out[doc_id] = {**extracted, "cached": False}
        wrote_any = True

    if wrote_any:
        write_json(index_path, updated_cache)
    return docs_out


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="Pre-extract Stage 0 PDFs for localization.")
    parser.add_argument("--output", type=Path, required=True, help="Stage 0 intake directory")
    parser.add_argument(
        "--max-render-pages", type=int, default=DEFAULT_MAX_RENDER_PAGES,
        help="Optional cap on rendered pages per PDF (default: render all pages)",
    )
    parser.add_argument("--render-scale", type=float, default=DEFAULT_RENDER_SCALE)
    parser.add_argument(
        "--render-mode", choices=VALID_RENDER_MODES, default=DEFAULT_RENDER_MODE,
        help="PDF render strategy: hybrid (full PNG+text), auto (risky pages), scanned_only",
    )
    parser.add_argument(
        "--include-narrative", action="store_true",
        help="Also pre-extract manifest narrativeDocuments using the same pipeline",
    )
    parser.add_argument(
        "--narrative-render-mode", choices=VALID_RENDER_MODES, default=None,
        help="Optional render_mode override for narrativeDocuments when --include-narrative is set",
    )
    args = parser.parse_args(argv)
    docs = prepare_core_doc_inputs(
        args.output,
        max_render_pages=args.max_render_pages,
        render_scale=args.render_scale,
        render_mode=args.render_mode,
        include_narrative=args.include_narrative,
        narrative_render_mode=args.narrative_render_mode,
    )
    print(json.dumps({"docs": docs}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
