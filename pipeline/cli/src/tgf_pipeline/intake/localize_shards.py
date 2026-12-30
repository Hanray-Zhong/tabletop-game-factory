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


def _extract_risky_pages(
    doc_in: dict[str, Any], start_page: int, end_page: int
) -> list[dict[str, Any]]:
    risky: list[dict[str, Any]] = []
    for diag in doc_in.get("pageDiagnostics") or []:
        if not isinstance(diag, dict) or not diag.get("needsVisualCheck"):
            continue
        pg = int(diag.get("page", 0))
        if start_page <= pg <= end_page:
            risky.append({"page": pg, "riskFlags": list(diag.get("riskFlags") or [])})
    return risky


def _write_text_slice(
    root: Path, doc_id: str, start_page: int, end_page: int, bodies: list[str]
) -> str:
    inputs_dir = root / "meta" / "localize-inputs"
    if _has_symlink_component(root, inputs_dir):
        raise ValueError(f"Refusing symlink directory: {inputs_dir}")
    inputs_dir.mkdir(parents=True, exist_ok=True)
    slice_rel = f"meta/localize-inputs/rule-{doc_id}-p{start_page:03d}-{end_page:03d}.txt"
    slice_abs = _resolve_safe_rel_file(root, slice_rel)
    tmp = slice_abs.with_name(f".{slice_abs.name}.tmp.{os.getpid()}")
    if _has_symlink_component(root, tmp):
        raise ValueError(f"Refusing symlink temp file: {tmp}")
    try:
        tmp.write_text("\n\n".join(bodies) + "\n", encoding="utf-8")
        os.replace(tmp, slice_abs)
    except OSError:
        tmp.unlink(missing_ok=True)
        raise
    return slice_rel


def _shard_naming(
    doc_group: str, doc_idx: int, doc_id: str, *, chunked: bool, s_pg: int, e_pg: int
) -> tuple[str, str, str]:
    file_prefix = "narrative" if doc_group == "narrative" else "rule"
    role_prefix = "Intake-Narrative" if doc_group == "narrative" else "Intake-Rule"
    if chunked:
        suffix = f"-p{s_pg:03d}-{e_pg:03d}"
        return (
            f"{file_prefix}-{doc_idx:02d}{suffix}.json",
            f"{role_prefix}-{doc_id}{suffix}",
            f"{role_prefix}-Verify-{doc_id}{suffix}",
        )
    return (
        f"{file_prefix}-{doc_idx:02d}.json",
        f"{role_prefix}-{doc_id}",
        f"{role_prefix}-Verify-{doc_id}",
    )


def _build_rendered_rule_shards(
    doc_idx: int,
    doc_id: str,
    doc_group: str,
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
    chunks = [
        page_entries[off : off + page_chunk_size]
        for off in range(0, len(page_entries), page_chunk_size)
    ] or [[]]
    chunked = len(chunks) > 1
    out: list[dict[str, Any]] = []
    for c_idx, chunk in enumerate(chunks, 1):
        s_pg = chunk[0]["page"] if chunk else 1
        e_pg = chunk[-1]["page"] if chunk else max(1, int(base_meta["pageCount"] or 1))
        flat = [p for pe in chunk for p in pe["imagePaths"]]
        shard_file, shard_role, verify_role = _shard_naming(
            doc_group, doc_idx, doc_id, chunked=chunked, s_pg=s_pg, e_pg=e_pg
        )
        out.append({
            **base_meta,
            "shardFile": shard_file,
            "shardRole": shard_role,
            "verifyRole": verify_role,
            "chunked": chunked,
            "chunkIndex": c_idx,
            "chunkCount": len(chunks),
            "startPage": s_pg,
            "endPage": e_pg,
            "textPath": None,
            "imagePaths": flat,
            "renderedPages": [pe["page"] for pe in chunk],
            "hasTiledPages": any(pe["tiled"] for pe in chunk),
            "riskyPages": _extract_risky_pages(doc_in, s_pg, e_pg),
        })
    return out


def _build_hybrid_rule_shards(
    root: Path,
    doc_idx: int,
    doc_id: str,
    doc_group: str,
    base_meta: dict[str, Any],
    doc_in: dict[str, Any],
    page_chunk_size: int,
) -> list[dict[str, Any]]:
    rel_txt = str(doc_in["textPath"])
    txt_abs = _resolve_safe_rel_file(root, rel_txt)
    images_by_page: dict[int, dict[str, Any]] = {}
    for idx, pe in enumerate(doc_in.get("pageImages") or []):
        if isinstance(pe, dict) and pe.get("imagePaths"):
            pg = int(pe.get("page", idx + 1))
            images_by_page[pg] = {
                "imagePaths": [str(p) for p in pe["imagePaths"] if p],
                "tiled": bool(pe.get("tiled")),
            }
    if not images_by_page and doc_in.get("imagePaths"):
        for idx, p in enumerate(doc_in["imagePaths"], 1):
            images_by_page[idx] = {"imagePaths": [str(p)], "tiled": False}

    total_pages = max(1, int(base_meta["pageCount"] or 0), max(images_by_page, default=0))
    all_pages = list(range(1, total_pages + 1))
    chunks = [
        all_pages[off : off + page_chunk_size]
        for off in range(0, len(all_pages), page_chunk_size)
    ]
    chunked = len(chunks) > 1
    parsed_by_page = (
        dict(_split_text_pages(txt_abs.read_text(encoding="utf-8")))
        if chunked and txt_abs.is_file()
        else {}
    )

    out: list[dict[str, Any]] = []
    for c_idx, chunk_pages in enumerate(chunks, 1):
        s_pg, e_pg = chunk_pages[0], chunk_pages[-1]
        chunk_imgs = [
            p for pg in chunk_pages for p in (images_by_page.get(pg) or {}).get("imagePaths", [])
        ]
        rendered_pages = [pg for pg in chunk_pages if pg in images_by_page]
        has_tiled = any(
            bool((images_by_page.get(pg) or {}).get("tiled")) for pg in chunk_pages
        )
        if chunked and parsed_by_page:
            bodies = [parsed_by_page[pg] for pg in chunk_pages if pg in parsed_by_page]
            slice_rel = (
                _write_text_slice(root, doc_id, s_pg, e_pg, bodies) if bodies else rel_txt
            )
        else:
            slice_rel = rel_txt
        shard_file, shard_role, verify_role = _shard_naming(
            doc_group, doc_idx, doc_id, chunked=chunked, s_pg=s_pg, e_pg=e_pg
        )
        out.append({
            **base_meta,
            "mode": "hybrid" if chunk_imgs else "text",
            "shardFile": shard_file,
            "shardRole": shard_role,
            "verifyRole": verify_role,
            "chunked": chunked,
            "chunkIndex": c_idx,
            "chunkCount": len(chunks),
            "startPage": s_pg,
            "endPage": e_pg,
            "textPath": slice_rel,
            "imagePaths": chunk_imgs,
            "renderedPages": rendered_pages,
            "hasTiledPages": has_tiled,
            "riskyPages": _extract_risky_pages(doc_in, s_pg, e_pg),
        })
    return out


def _build_text_rule_shards(
    root: Path,
    doc_idx: int,
    doc_id: str,
    doc_group: str,
    base_meta: dict[str, Any],
    doc_in: dict[str, Any],
    text_chunk_pages: int,
) -> list[dict[str, Any]]:
    rel_txt = str(doc_in["textPath"])
    txt_abs = _resolve_safe_rel_file(root, rel_txt)
    page_count = int(base_meta["pageCount"] or 0)
    parsed_pages = (
        _split_text_pages(txt_abs.read_text(encoding="utf-8"))
        if page_count > text_chunk_pages and txt_abs.is_file()
        else []
    )
    if len(parsed_pages) > text_chunk_pages:
        chunks = [
            parsed_pages[off : off + text_chunk_pages]
            for off in range(0, len(parsed_pages), text_chunk_pages)
        ]
        out: list[dict[str, Any]] = []
        for c_idx, chunk in enumerate(chunks, 1):
            s_pg, e_pg = chunk[0][0], chunk[-1][0]
            slice_rel = _write_text_slice(root, doc_id, s_pg, e_pg, [body for _, body in chunk])
            shard_file, shard_role, verify_role = _shard_naming(
                doc_group, doc_idx, doc_id, chunked=True, s_pg=s_pg, e_pg=e_pg
            )
            out.append({
                **base_meta,
                "shardFile": shard_file,
                "shardRole": shard_role,
                "verifyRole": verify_role,
                "chunked": True,
                "chunkIndex": c_idx,
                "chunkCount": len(chunks),
                "startPage": s_pg,
                "endPage": e_pg,
                "textPath": slice_rel,
                "imagePaths": [],
                "renderedPages": [],
                "hasTiledPages": False,
                "riskyPages": _extract_risky_pages(doc_in, s_pg, e_pg),
            })
        return out

    end_pg = max(1, page_count)
    shard_file, shard_role, verify_role = _shard_naming(
        doc_group, doc_idx, doc_id, chunked=False, s_pg=1, e_pg=end_pg
    )
    return [{
        **base_meta,
        "shardFile": shard_file,
        "shardRole": shard_role,
        "verifyRole": verify_role,
        "chunked": False,
        "chunkIndex": 1,
        "chunkCount": 1,
        "startPage": 1,
        "endPage": end_pg,
        "textPath": rel_txt,
        "imagePaths": [],
        "renderedPages": [],
        "hasTiledPages": False,
        "riskyPages": _extract_risky_pages(doc_in, 1, end_pg),
    }]


def build_rule_shards(
    output_dir: Path,
    manifest: dict[str, Any],
    doc_inputs: dict[str, dict[str, Any]],
    *,
    page_chunk_size: int = DEFAULT_RULE_PAGE_CHUNK_SIZE,
    text_chunk_pages: int = DEFAULT_RULE_TEXT_CHUNK_PAGES,
    include_narrative: bool = False,
) -> list[dict[str, Any]]:
    """Build deterministic Stage 0 rule (and optional narrative) shards by page ranges."""
    if page_chunk_size <= 0:
        raise ValueError(f"page_chunk_size must be positive, got {page_chunk_size}")
    if text_chunk_pages <= 0:
        raise ValueError(f"text_chunk_pages must be positive, got {text_chunk_pages}")

    root = output_dir.resolve()
    doc_groups: list[tuple[str, list[dict[str, Any]]]] = [
        ("core", list(manifest.get("coreDocuments", [])))
    ]
    if include_narrative:
        doc_groups.append(("narrative", list(manifest.get("narrativeDocuments", []))))

    seen_ids: set[str] = set()
    shards: list[dict[str, Any]] = []
    for doc_group, docs in doc_groups:
        for doc_idx, doc in enumerate(docs, 1):
            doc_id = _validate_doc_id(doc.get("docId"))
            if doc_id in seen_ids:
                raise ValueError(f"Duplicate Stage 0 docId in manifest: {doc_id!r}")
            seen_ids.add(doc_id)

            doc_in = dict(doc_inputs.get(doc_id) or {})
            mode = str(doc_in.get("mode", "missing"))
            page_count = int(doc_in.get("pageCount") or doc.get("pageCount") or 0)
            base_meta = {
                "docId": doc_id,
                "docGroup": doc_group,
                "role": doc.get("role"),
                "materializedPath": doc.get("materializedPath"),
                "mode": mode,
                "renderMode": doc_in.get("renderMode"),
                "pageCount": page_count,
                "oversized": bool(doc_in.get("oversized")),
                "truncated": bool(doc_in.get("truncated")),
            }
            if mode == "hybrid" and doc_in.get("textPath"):
                shards.extend(
                    _build_hybrid_rule_shards(
                        root, doc_idx, doc_id, doc_group, base_meta, doc_in, page_chunk_size
                    )
                )
            elif mode == "rendered_pages" and doc_in.get("imagePaths"):
                shards.extend(
                    _build_rendered_rule_shards(
                        doc_idx, doc_id, doc_group, base_meta, doc_in, page_chunk_size
                    )
                )
            elif mode == "text" and doc_in.get("textPath"):
                shards.extend(
                    _build_text_rule_shards(
                        root, doc_idx, doc_id, doc_group, base_meta, doc_in, text_chunk_pages
                    )
                )
            else:
                end_pg = max(1, page_count)
                shard_file, shard_role, verify_role = _shard_naming(
                    doc_group, doc_idx, doc_id, chunked=False, s_pg=1, e_pg=end_pg
                )
                shards.append({
                    **base_meta,
                    "shardFile": shard_file,
                    "shardRole": shard_role,
                    "verifyRole": verify_role,
                    "chunked": False,
                    "chunkIndex": 1,
                    "chunkCount": 1,
                    "startPage": 1,
                    "endPage": end_pg,
                    "textPath": None,
                    "imagePaths": [],
                    "renderedPages": [],
                    "hasTiledPages": False,
                    "riskyPages": [],
                })
    return shards
