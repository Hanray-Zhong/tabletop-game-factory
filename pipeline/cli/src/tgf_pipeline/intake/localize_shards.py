"""Pure-stdlib Stage 0 sharding and LF-normalized file hashing helpers.

Intentionally uses only the Python standard library so it can be loaded alongside
`localize_ops.py` from standalone Antigravity `run_workflow` scripts.
"""

from __future__ import annotations

import hashlib
import os
import re
from pathlib import Path
from typing import Any

PARALLEL_ENTITY_THRESHOLD = 40
DEFAULT_RULE_PAGE_CHUNK_SIZE = 20
DEFAULT_RULE_TEXT_CHUNK_PAGES = 30
_SKIPPED_LOOSE_CATEGORIES = frozenset({"ignored_l2", "card_sheet", "card_back"})
_TEXT_PAGE_HEADER_RE = re.compile(r"(?m)^=== Page (\d+)/(\d+) ===$")
_SAFE_DOC_ID_RE = re.compile(r"\A[A-Za-z0-9][A-Za-z0-9._-]{0,127}\Z")


def _has_symlink_component(root: Path, target: Path) -> bool:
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


def _validate_doc_id(raw: Any) -> str:
    doc_id = str(raw or "").strip()
    if not doc_id or ".." in doc_id or not _SAFE_DOC_ID_RE.fullmatch(doc_id):
        raise ValueError(f"Unsafe Stage 0 docId: {raw!r}")
    return doc_id


def _resolve_safe_rel_file(root: Path, rel: str) -> Path:
    rel_path = Path(rel)
    if not rel or rel_path.is_absolute() or ".." in rel_path.parts:
        raise ValueError(f"Unsafe relative path inside output_dir: {rel!r}")
    candidate = root / rel_path
    if _has_symlink_component(root, candidate):
        raise ValueError(f"Refusing symlink path inside output_dir: {rel!r}")
    resolved = candidate.resolve()
    if not resolved.is_relative_to(root):
        raise ValueError(f"Path escapes output_dir: {rel!r}")
    return resolved


def compute_file_sha256_lf(path: Path) -> str:
    """Compute UTF-8 LF-normalized SHA-256 identical to `validator.compute_file_sha256`."""
    if path.is_symlink():
        raise ValueError(f"禁止读取软链文件：{path}")
    if not path.is_file():
        raise FileNotFoundError(f"缺少待校验文件：{path}")
    raw = path.read_bytes()
    try:
        raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise ValueError(f"文件不是有效的 UTF-8 编码：{path}") from exc
    return f"sha256:{hashlib.sha256(raw.replace(b'\r\n', b'\n')).hexdigest()}"


def build_entity_shards(
    manifest: dict[str, Any], shard_size: int = PARALLEL_ENTITY_THRESHOLD
) -> list[dict[str, Any]]:
    """Collect all localizable deck cards and loose assets into deterministic shards."""
    if shard_size <= 0:
        raise ValueError(f"shard_size must be positive, got {shard_size}")
    entities: list[dict[str, Any]] = [
        {
            "kind": "card",
            "intakeAssetId": str(c["intakeAssetId"]),
            "deckId": str(d.get("deckId", "")),
            "deckName": str(d.get("name", "")),
            "moduleId": str(d.get("moduleId", "")),
            "row": c.get("row"),
            "col": c.get("col"),
            "sheetPath": d.get("sheetPath"),
            "name": str(c.get("nickname", "")),
            "description": str(c.get("description", "")),
            "copyCount": int(c.get("copyCount", 1)),
            "assetPath": c.get("facePath"),
        }
        for d in manifest.get("slicedDecks", [])
        for c in d.get("cards", [])
    ]
    entities.extend(
        {
            "kind": "asset",
            "intakeAssetId": str(a["intakeAssetId"]),
            "deckId": None,
            "moduleId": str(a.get("moduleId", "")),
            "category": str(a.get("category", "misc")),
            "name": str(a.get("name", "")),
            "copyCount": 1,
            "assetPath": a.get("materializedPath"),
        }
        for a in manifest.get("assets", [])
        if str(a.get("category", "")) not in _SKIPPED_LOOSE_CATEGORIES
    )
    return [
        {"shardIndex": i + 1, "entityCount": len(g), "items": g}
        for i, off in enumerate(range(0, len(entities), shard_size))
        for g in (entities[off : off + shard_size],)
    ]


def _split_text_pages(raw_text: str) -> list[tuple[int, str]]:
    matches = list(_TEXT_PAGE_HEADER_RE.finditer(raw_text))
    if not matches:
        return []
    pages: list[tuple[int, str]] = []
    for idx, match in enumerate(matches):
        start = match.start()
        end = matches[idx + 1].start() if idx + 1 < len(matches) else len(raw_text)
        pages.append((int(match.group(1)), raw_text[start:end].strip()))
    return pages


def _build_rendered_rule_shards(
    doc_idx: int,
    doc_id: str,
    base_meta: dict[str, Any],
    doc_in: dict[str, Any],
    page_chunk_size: int,
) -> list[dict[str, Any]]:
    raw_pages = doc_in.get("pageImages")
    if isinstance(raw_pages, list) and raw_pages:
        page_entries = [
            {
                "page": int(pe.get("page", i + 1)),
                "imagePaths": [str(p) for p in pe.get("imagePaths", []) if p],
                "tiled": bool(pe.get("tiled")),
            }
            for i, pe in enumerate(raw_pages)
            if isinstance(pe, dict) and pe.get("imagePaths")
        ]
    else:
        page_entries = [
            {"page": i + 1, "imagePaths": [str(p)], "tiled": False}
            for i, p in enumerate(doc_in["imagePaths"])
        ]
    if len(page_entries) <= page_chunk_size:
        flat = [p for pe in page_entries for p in pe["imagePaths"]]
        return [
            {
                **base_meta,
                "shardFile": f"rule-{doc_idx:02d}.json",
                "shardRole": f"Intake-Rule-{doc_id}",
                "chunked": False,
                "chunkIndex": 1,
                "chunkCount": 1,
                "startPage": page_entries[0]["page"] if page_entries else 1,
                "endPage": page_entries[-1]["page"] if page_entries else base_meta["pageCount"],
                "textPath": None,
                "imagePaths": flat,
                "hasTiledPages": any(pe["tiled"] for pe in page_entries),
            }
        ]
    chunks = [
        page_entries[off : off + page_chunk_size]
        for off in range(0, len(page_entries), page_chunk_size)
    ]
    out: list[dict[str, Any]] = []
    for c_idx, chunk in enumerate(chunks, 1):
        s_pg, e_pg = chunk[0]["page"], chunk[-1]["page"]
        flat = [p for pe in chunk for p in pe["imagePaths"]]
        out.append(
            {
                **base_meta,
                "shardFile": f"rule-{doc_idx:02d}-p{s_pg:03d}-{e_pg:03d}.json",
                "shardRole": f"Intake-Rule-{doc_id}-p{s_pg:03d}-{e_pg:03d}",
                "chunked": True,
                "chunkIndex": c_idx,
                "chunkCount": len(chunks),
                "startPage": s_pg,
                "endPage": e_pg,
                "textPath": None,
                "imagePaths": flat,
                "hasTiledPages": any(pe["tiled"] for pe in chunk),
            }
        )
    return out


def build_rule_shards(
    output_dir: Path,
    manifest: dict[str, Any],
    doc_inputs: dict[str, dict[str, Any]],
    *,
    page_chunk_size: int = DEFAULT_RULE_PAGE_CHUNK_SIZE,
    text_chunk_pages: int = DEFAULT_RULE_TEXT_CHUNK_PAGES,
) -> list[dict[str, Any]]:
    """Build deterministic core rule shards, chunking long scanned/text PDFs by page ranges."""
    if page_chunk_size <= 0:
        raise ValueError(f"page_chunk_size must be positive, got {page_chunk_size}")
    if text_chunk_pages <= 0:
        raise ValueError(f"text_chunk_pages must be positive, got {text_chunk_pages}")

    root = output_dir.resolve()
    shards: list[dict[str, Any]] = []
    for doc_idx, doc in enumerate(manifest.get("coreDocuments", []), 1):
        doc_id = _validate_doc_id(doc.get("docId"))
        doc_in = dict(doc_inputs.get(doc_id) or {})
        mode = str(doc_in.get("mode", "missing"))
        page_count = int(doc_in.get("pageCount") or doc.get("pageCount") or 0)
        base_meta = {
            "docId": doc_id,
            "role": doc.get("role"),
            "materializedPath": doc.get("materializedPath"),
            "mode": mode,
            "pageCount": page_count,
            "oversized": bool(doc_in.get("oversized")),
            "truncated": bool(doc_in.get("truncated")),
        }
        if mode == "rendered_pages" and doc_in.get("imagePaths"):
            shards.extend(
                _build_rendered_rule_shards(doc_idx, doc_id, base_meta, doc_in, page_chunk_size)
            )
            continue

        if mode == "text" and doc_in.get("textPath"):
            rel_txt = str(doc_in["textPath"])
            txt_abs = _resolve_safe_rel_file(root, rel_txt)
            parsed_pages = (
                _split_text_pages(txt_abs.read_text(encoding="utf-8"))
                if page_count > text_chunk_pages and txt_abs.is_file()
                else []
            )
            if len(parsed_pages) > text_chunk_pages:
                inputs_dir = root / "meta" / "localize-inputs"
                if _has_symlink_component(root, inputs_dir):
                    raise ValueError(f"Refusing symlink directory: {inputs_dir}")
                inputs_dir.mkdir(parents=True, exist_ok=True)
                chunks = [
                    parsed_pages[off : off + text_chunk_pages]
                    for off in range(0, len(parsed_pages), text_chunk_pages)
                ]
                for c_idx, chunk in enumerate(chunks, 1):
                    s_pg, e_pg = chunk[0][0], chunk[-1][0]
                    slice_rel = f"meta/localize-inputs/rule-{doc_id}-p{s_pg:03d}-{e_pg:03d}.txt"
                    slice_abs = _resolve_safe_rel_file(root, slice_rel)
                    tmp = slice_abs.with_name(f".{slice_abs.name}.tmp.{os.getpid()}")
                    if _has_symlink_component(root, tmp):
                        raise ValueError(f"Refusing symlink temp file: {tmp}")
                    try:
                        tmp.write_text("\n\n".join(body for _, body in chunk) + "\n", "utf-8")
                        os.replace(tmp, slice_abs)
                    except OSError:
                        tmp.unlink(missing_ok=True)
                        raise
                    shards.append(
                        {
                            **base_meta,
                            "shardFile": f"rule-{doc_idx:02d}-p{s_pg:03d}-{e_pg:03d}.json",
                            "shardRole": f"Intake-Rule-{doc_id}-p{s_pg:03d}-{e_pg:03d}",
                            "chunked": True,
                            "chunkIndex": c_idx,
                            "chunkCount": len(chunks),
                            "startPage": s_pg,
                            "endPage": e_pg,
                            "textPath": slice_rel,
                            "imagePaths": [],
                            "hasTiledPages": False,
                        }
                    )
                continue
            shards.append(
                {
                    **base_meta,
                    "shardFile": f"rule-{doc_idx:02d}.json",
                    "shardRole": f"Intake-Rule-{doc_id}",
                    "chunked": False,
                    "chunkIndex": 1,
                    "chunkCount": 1,
                    "startPage": 1,
                    "endPage": max(1, page_count),
                    "textPath": rel_txt,
                    "imagePaths": [],
                    "hasTiledPages": False,
                }
            )
            continue

        shards.append(
            {
                **base_meta,
                "shardFile": f"rule-{doc_idx:02d}.json",
                "shardRole": f"Intake-Rule-{doc_id}",
                "chunked": False,
                "chunkIndex": 1,
                "chunkCount": 1,
                "startPage": 1,
                "endPage": max(1, page_count),
                "textPath": None,
                "imagePaths": [],
                "hasTiledPages": False,
            }
        )
    return shards
