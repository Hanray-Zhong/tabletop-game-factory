"""Pure-stdlib Stage 0 shard validation, canonical stats normalization, and catalog merge.

This module intentionally imports ONLY the Python standard library so it can be imported
both inside `tgf_pipeline` and directly via `importlib.util.spec_from_file_location` from
standalone `run_workflow` scripts (`pipeline/antigravity/workflows/intake_localize.py`).
"""

from __future__ import annotations

import importlib.util
import json
import os
import re
from pathlib import Path
from typing import Any


def _load_sibling_helper(filename: str, mod_name: str) -> Any:
    path = Path(__file__).resolve().with_name(filename)
    if path.is_symlink() or not path.is_file():
        raise FileNotFoundError(f"Cannot locate {filename} next to {__file__}")
    spec = importlib.util.spec_from_file_location(mod_name, path)
    if spec is None or spec.loader is None:
        raise ImportError(f"Cannot load {filename} from {path}")
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


_SHARDS = _load_sibling_helper("localize_shards.py", "_tgf_localize_shards")
_QUALITY = _load_sibling_helper("doc_quality.py", "_tgf_doc_quality")
_PROMPTS = _load_sibling_helper("localize_prompts.py", "_tgf_localize_prompts")

VALID_DEPTHS = ("visual-mechanics", "index")
DEFAULT_DEPTH = "visual-mechanics"
VALID_RENDER_MODES = _QUALITY.VALID_RENDER_MODES
DEFAULT_RENDER_MODE = _QUALITY.DEFAULT_RENDER_MODE
VALID_VERIFY_SCOPES = _PROMPTS.VALID_VERIFY_SCOPES
DEFAULT_VERIFY_SCOPE = _PROMPTS.DEFAULT_VERIFY_SCOPE
VALID_VERIFY_MODELS = _PROMPTS.VALID_VERIFY_MODELS
DEFAULT_VERIFY_MODEL = _PROMPTS.DEFAULT_VERIFY_MODEL
SHARD_RESULT_SCHEMA = _PROMPTS.SHARD_RESULT_SCHEMA
RULE_VERIFIER_SCHEMA = _PROMPTS.RULE_VERIFIER_SCHEMA
MERGE_CATALOG_SCHEMA = _PROMPTS.MERGE_CATALOG_SCHEMA
format_verifier_findings = _PROMPTS.format_verifier_findings
build_rule_doc_prompt = _PROMPTS.build_rule_doc_prompt
build_rule_verifier_prompt = _PROMPTS.build_rule_verifier_prompt
build_entity_shard_prompt = _PROMPTS.build_entity_shard_prompt
build_repair_catalog_prompt = _PROMPTS.build_repair_catalog_prompt
should_verify_shard = _PROMPTS.should_verify_shard
build_rule_fingerprint = _PROMPTS.build_rule_fingerprint
build_verify_report_entry = _PROMPTS.build_verify_report_entry
parse_localize_options = _PROMPTS.parse_localize_options

PARALLEL_ENTITY_THRESHOLD = _SHARDS.PARALLEL_ENTITY_THRESHOLD
DEFAULT_RULE_PAGE_CHUNK_SIZE = _SHARDS.DEFAULT_RULE_PAGE_CHUNK_SIZE
DEFAULT_RULE_TEXT_CHUNK_PAGES = _SHARDS.DEFAULT_RULE_TEXT_CHUNK_PAGES
build_entity_shards = _SHARDS.build_entity_shards
build_rule_shards = _SHARDS.build_rule_shards
compute_file_sha256_lf = _SHARDS.compute_file_sha256_lf

CANONICAL_STATS_KEYS = (
    "moduleId", "deckName", "row", "col", "campaign", "character", "color", "tier",
    "locationNumber", "chapter", "part", "secretNumber", "cost",
    "localizationDepth", "needsVisualExtract",
)
STATS_ALIAS_MAP: dict[str, str] = {
    "cardColor": "color", "sheetRow": "row", "sheetCol": "col",
    "characterZh": "character", "hero": "character", "heroZh": "character",
    "expansion": "campaign", "expansionZh": "campaign", "campaignZh": "campaign",
    "deckNameEn": "deckName", "deckLabelZh": "deckName", "deckZh": "deckName",
    "locationNo": "locationNumber", "locationId": "locationNumber",
    "secretNo": "secretNumber", "secretId": "secretNumber",
}

_RULE_ALLOWED_KEYS = frozenset({"sectionId", "titleZh", "summaryZh", "sourceDocId"})
_ENTITY_ALLOWED_KEYS = frozenset({
    "intakeAssetId", "deckId", "nameEn", "nameZh",
    "entityType", "rulesTextZh", "stats", "copyCount",
})
_ASCII_LETTER_RE = re.compile(r"[A-Za-z]")
_DEFERRAL_RE = re.compile(r"见牌面|以卡面为准|详见卡面|参见牌面|见卡面")
_NARRATIVE_ROLE_ZH = {
    "narrative_book": "叙事书", "scenario_book": "剧本集",
    "campaign_journal": "战役日志", "reference_sheet": "参考表",
}


def atomic_write_json(path: Path, payload: dict[str, Any]) -> None:
    """Write formatted UTF-8 JSON atomically via sibling temp file + `os.replace`."""
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_name(f".{path.name}.tmp.{os.getpid()}")
    tmp.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    os.replace(tmp, path)


def load_shard_index(index_path: Path) -> dict[str, Any]:
    """Load persisted Stage 0 shard resume index, falling back to empty dict if invalid."""
    try:
        raw = json.loads(index_path.read_text(encoding="utf-8")) if index_path.is_file() else {}
        return raw if isinstance(raw, dict) else {}
    except (OSError, ValueError):
        return {}


def resolve_glossary_context(
    output_dir: Path, state: dict[str, Any], *, require_locked: bool
) -> tuple[dict[str, Any], str, bool]:
    """Load glossary.json and resolve active hash for locked or draft Stage 0 runs."""
    glossary_path = output_dir / "glossary.json"
    if not glossary_path.is_file():
        raise RuntimeError(f"Stage 0 glossary.json is missing: {glossary_path}")
    glossary = json.loads(glossary_path.read_text(encoding="utf-8"))
    if not isinstance(glossary, dict) or not isinstance(glossary.get("entries"), list):
        raise TypeError(f"Stage 0 glossary.json has invalid entries list: {glossary_path}")
    live_hash = compute_file_sha256_lf(glossary_path)
    is_locked = bool(state.get("glossaryLocked") and state.get("glossaryHash"))
    if is_locked:
        glossary_hash = str(state["glossaryHash"])
        if glossary_hash != live_hash:
            raise RuntimeError(
                f"Stage 0 locked glossary hash drifted (state={glossary_hash}, live={live_hash})."
            )
        return glossary, glossary_hash, True
    if require_locked:
        raise RuntimeError(
            "Stage 0 glossary is not locked. "
            f"Run `tgf-pipeline intake-lock-glossary --output {output_dir}` first."
        )
    return glossary, live_hash, False


def build_locked_term_patterns(
    glossary: dict[str, Any],
    *,
    include_unlocked: bool = False,
) -> list[tuple[str, str, re.Pattern[str]]]:
    """Compile CJK-safe locked-term regexes matching `tgf_pipeline.intake.validator`."""
    patterns: list[tuple[str, str, re.Pattern[str]]] = []
    seen: set[str] = set()
    for entry in glossary.get("entries", []):
        if (not include_unlocked and not entry.get("locked")) or entry.get("allowEnglishInZh"):
            continue
        zh = str(entry.get("zh", ""))
        raw_terms = [entry.get("canonicalEn", ""), *(entry.get("aliasesEn") or [])]
        for raw in raw_terms:
            term = str(raw or "").strip()
            key = term.lower()
            if not term or key in seen or not _ASCII_LETTER_RE.search(term):
                continue
            seen.add(key)
            body = r"\s+".join(re.escape(part) for part in term.split())
            rx = re.compile(rf"(?<![A-Za-z0-9_]){body}(?![A-Za-z0-9_])", re.IGNORECASE)
            patterns.append((term, zh, rx))
    return patterns


def _scan_text_terms(
    loc: str,
    text: str,
    patterns: list[tuple[str, str, re.Pattern[str]]],
    errors: list[str],
) -> None:
    for term, zh, rx in patterns:
        if rx.search(text):
            errors.append(f"{loc} 残留未译锁定英文词 {term!r}（应译为 {zh!r}）")


def validate_rule_shard(
    path: Path,
    doc_id: str,
    patterns: list[tuple[str, str, re.Pattern[str]]],
) -> tuple[list[dict[str, Any]] | None, list[str]]:
    """Deterministically validate one localized rulebook or narrative shard JSON file."""
    if not path.is_file():
        return None, [f"缺少规则分片文件：{path.as_posix()}"]
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return None, [f"规则分片 JSON 无效（{path.name}）：{exc}"]
    if not isinstance(data, dict) or not isinstance(data.get("ruleSummaries"), list):
        return None, [f"规则分片缺少 ruleSummaries 列表（{path.name}）"]
    items = data["ruleSummaries"]
    if not items:
        return None, [f"规则分片 ruleSummaries 不能为空（{doc_id}）"]

    errs: list[str] = []
    for idx, sec in enumerate(items):
        if not isinstance(sec, dict):
            errs.append(f"ruleSummaries[{idx}] 必须为对象")
            continue
        extra = set(sec.keys()) - _RULE_ALLOWED_KEYS
        if extra:
            errs.append(f"ruleSummaries[{idx}] 含未知字段：{sorted(extra)}")
        for req in ("sectionId", "titleZh", "summaryZh"):
            if not isinstance(sec.get(req), str) or not str(sec.get(req)).strip():
                errs.append(f"ruleSummaries[{idx}].{req} 必须为非空字符串")
        src_doc = sec.get("sourceDocId")
        if src_doc is not None and (not isinstance(src_doc, str) or not src_doc.strip()):
            errs.append(f"ruleSummaries[{idx}].sourceDocId 必须为非空字符串或 null")
        elif isinstance(src_doc, str) and src_doc.strip() != doc_id:
            errs.append(
                f"ruleSummaries[{idx}].sourceDocId={src_doc!r} 与目标 docId={doc_id!r} 不一致"
            )
        _scan_text_terms(
            f"ruleSummaries[{idx}].titleZh", str(sec.get("titleZh", "")), patterns, errs
        )
        _scan_text_terms(
            f"ruleSummaries[{idx}].summaryZh", str(sec.get("summaryZh", "")), patterns, errs
        )
    return (None, errs) if errs else (items, [])


def validate_entity_shard(
    path: Path,
    expected_ids: list[str],
    patterns: list[tuple[str, str, re.Pattern[str]]],
    *,
    depth: str,
) -> tuple[list[dict[str, Any]] | None, list[str]]:
    """Deterministically validate one localized entity shard JSON file."""
    if not path.is_file():
        return None, [f"缺少实体分片文件：{path.as_posix()}"]
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError) as exc:
        return None, [f"实体分片 JSON 无效（{path.name}）：{exc}"]
    if not isinstance(data, dict) or not isinstance(data.get("entities"), list):
        return None, [f"实体分片缺少 entities 列表（{path.name}）"]

    errs: list[str] = []
    seen_ids: set[str] = set()
    expected_set = set(expected_ids)
    for idx, ent in enumerate(data["entities"]):
        if not isinstance(ent, dict):
            errs.append(f"entities[{idx}] 必须为对象")
            continue
        extra = set(ent.keys()) - _ENTITY_ALLOWED_KEYS
        if extra:
            errs.append(f"entities[{idx}] 含未知字段：{sorted(extra)}")
        aid = ent.get("intakeAssetId")
        if not isinstance(aid, str) or not aid.strip():
            errs.append(f"entities[{idx}].intakeAssetId 必须为非空字符串")
        else:
            if aid not in expected_set:
                errs.append(f"entities[{idx}] 包含不属于本分片的 intakeAssetId={aid!r}")
            elif aid in seen_ids:
                errs.append(f"entities[{idx}] 重复的 intakeAssetId={aid!r}")
            seen_ids.add(aid)
        deck_id = ent.get("deckId")
        if deck_id is not None and not isinstance(deck_id, str):
            errs.append(f"entities[{aid or idx}].deckId 必须为字符串或 null")
        if not isinstance(ent.get("nameEn"), str):
            errs.append(f"entities[{idx}].nameEn 必须为字符串")
        for req in ("nameZh", "entityType"):
            if not isinstance(ent.get(req), str) or not str(ent.get(req)).strip():
                errs.append(f"entities[{idx}].{req} 必须为非空字符串")
        rules_text = ent.get("rulesTextZh")
        if not isinstance(rules_text, str):
            errs.append(f"entities[{idx}].rulesTextZh 必须为字符串")
        elif depth == "visual-mechanics" and _DEFERRAL_RE.search(rules_text):
            errs.append(
                f"entities[{aid or idx}].rulesTextZh 在 visual-mechanics 模式下禁止敷衍占位"
                f"（{rules_text[:40]!r}）"
            )
        cc = ent.get("copyCount", 1)
        if isinstance(cc, bool) or not isinstance(cc, int) or cc < 1:
            errs.append(f"entities[{aid or idx}].copyCount 必须为 >= 1 的整数")
        if "stats" in ent and not isinstance(ent["stats"], dict):
            errs.append(f"entities[{aid or idx}].stats 必须为对象")
        elif isinstance(ent.get("stats"), dict):
            s_depth = ent["stats"].get("localizationDepth")
            if s_depth is not None and s_depth != depth:
                errs.append(
                    f"entities[{aid or idx}].stats.localizationDepth={s_depth!r}"
                    f" 与当前深度 {depth!r} 不一致"
                )
        _scan_text_terms(
            f"entities[{aid or idx}].nameZh", str(ent.get("nameZh", "")), patterns, errs
        )
        _scan_text_terms(
            f"entities[{aid or idx}].rulesTextZh", str(rules_text or ""), patterns, errs
        )
    missing = [eid for eid in expected_ids if eid not in seen_ids]
    if missing:
        errs.append(f"实体分片遗漏 {len(missing)} 项：{', '.join(missing[:8])}")
    return (None, errs) if errs else (data["entities"], [])


def normalize_entity_stats(
    raw_stats: Any,
    item_meta: dict[str, Any] | None,
    depth: str,
) -> dict[str, Any]:
    """Normalize fragmented alias keys in `stats` and annotate localization depth."""
    stats = dict(raw_stats) if isinstance(raw_stats, dict) else {}
    for alias, canonical in STATS_ALIAS_MAP.items():
        if alias in stats:
            val = stats.pop(alias)
            if canonical not in stats or stats[canonical] in (None, ""):
                stats[canonical] = val
    stats.setdefault("localizationDepth", depth)
    if (
        depth == "index"
        and item_meta is not None
        and item_meta.get("kind") == "card"
        and not str(item_meta.get("description") or "").strip()
        and "needsVisualExtract" not in stats
    ):
        stats["needsVisualExtract"] = True
    return stats


def build_safe_narrative_notes(
    manifest: dict[str, Any],
    patterns: list[tuple[str, str, re.Pattern[str]]],
    *,
    extracted_doc_ids: set[str] | None = None,
) -> list[str]:
    """Generate Simplified Chinese narrative index notes guaranteed free of locked English."""
    extracted = extracted_doc_ids or set()
    notes: list[str] = []
    for idx, doc in enumerate(manifest.get("narrativeDocuments", []), 1):
        role_zh = _NARRATIVE_ROLE_ZH.get(str(doc.get("role", "")), "叙事/参考文档")
        doc_id = str(doc.get("docId") or f"doc-{idx}")
        label = (
            doc_id if not any(rx.search(doc_id) for _, _, rx in patterns) else f"叙事文档 #{idx}"
        )
        pages = int(doc.get("pageCount", 0))
        if doc_id in extracted:
            notes.append(
                f"{role_zh} {label}（共 {pages} 页）：已按显式开关完成图文对照提取并写入"
                "叙事摘要（阶段 A 默认仍不拆页）。"
            )
        else:
            notes.append(f"{role_zh} {label}（共 {pages} 页）：已隔离归档，阶段 A 不逐页拆图。")
    return notes


def _append_summary_items(
    target: list[dict[str, Any]],
    used_ids: set[str],
    doc_id: str,
    raw_items: list[Any],
) -> None:
    for sec in raw_items:
        if not isinstance(sec, dict):
            continue
        sid = str(sec.get("sectionId", "")).strip() or f"{doc_id}-sec"
        if sid in used_ids:
            cand = f"{doc_id}:{sid}"
            n = 2
            while cand in used_ids:
                cand, n = f"{doc_id}:{sid}-{n}", n + 1
            sid = cand
        used_ids.add(sid)
        target.append({
            "sectionId": sid,
            "titleZh": str(sec.get("titleZh", "")),
            "summaryZh": str(sec.get("summaryZh", "")),
            "sourceDocId": sec.get("sourceDocId") or doc_id,
        })


def merge_localized_catalog(
    output_dir: Path,
    manifest: dict[str, Any],
    glossary_hash: str,
    rule_items: list[tuple[dict[str, Any], Path]],
    entity_items: list[tuple[dict[str, Any], Path]],
    depth: str,
    patterns: list[tuple[str, str, re.Pattern[str]]],
) -> dict[str, Any]:
    """Deterministically merge validated rule, narrative, and entity shards into catalog."""
    rule_summaries: list[dict[str, Any]] = []
    narrative_summaries: list[dict[str, Any]] = []
    used_rule_ids: set[str] = set()
    used_narr_ids: set[str] = set()
    extracted_narr_doc_ids: set[str] = set()

    for doc, rpath in rule_items:
        if not rpath.is_file():
            continue
        try:
            items = json.loads(rpath.read_text(encoding="utf-8")).get("ruleSummaries", [])
        except (OSError, ValueError):
            continue
        doc_id = str(doc["docId"])
        if doc.get("docGroup") == "narrative":
            if items:
                extracted_narr_doc_ids.add(doc_id)
            _append_summary_items(narrative_summaries, used_narr_ids, doc_id, items)
        else:
            _append_summary_items(rule_summaries, used_rule_ids, doc_id, items)

    entities: list[dict[str, Any]] = []
    seen_entity_ids: set[str] = set()
    for shard, epath in entity_items:
        if not epath.is_file():
            continue
        try:
            raw_ents = json.loads(epath.read_text(encoding="utf-8")).get("entities", [])
        except (OSError, ValueError):
            continue
        meta_by_id = {str(it["intakeAssetId"]): it for it in shard["items"]}
        for ent in raw_ents:
            if not isinstance(ent, dict):
                continue
            aid = str(ent.get("intakeAssetId", "")).strip()
            if not aid or aid in seen_entity_ids:
                continue
            seen_entity_ids.add(aid)
            raw_cc = ent.get("copyCount", 1)
            if isinstance(raw_cc, int) and not isinstance(raw_cc, bool) and raw_cc >= 1:
                copy_count = raw_cc
            else:
                fb = (meta_by_id.get(aid) or {}).get("copyCount", 1)
                valid_fb = isinstance(fb, int) and not isinstance(fb, bool) and fb >= 1
                copy_count = fb if valid_fb else 1
            entities.append({
                "intakeAssetId": aid, "deckId": ent.get("deckId"),
                "nameEn": str(ent.get("nameEn", "")), "nameZh": str(ent.get("nameZh", "")),
                "entityType": str(ent.get("entityType", "card")),
                "rulesTextZh": str(ent.get("rulesTextZh", "")),
                "stats": normalize_entity_stats(ent.get("stats"), meta_by_id.get(aid), depth),
                "copyCount": copy_count,
            })

    catalog_path = output_dir / "localized-catalog.json"
    atomic_write_json(catalog_path, {
        "schemaVersion": 1, "sourceName": str(manifest.get("sourceName", "")),
        "glossaryHash": glossary_hash, "ruleSummaries": rule_summaries,
        "narrativeSummaries": narrative_summaries, "entities": entities,
        "narrativeIndexNotes": build_safe_narrative_notes(
            manifest, patterns, extracted_doc_ids=extracted_narr_doc_ids
        ),
    })
    return {
        "catalogPath": catalog_path.as_posix(),
        "ruleSummaryCount": len(rule_summaries),
        "narrativeSummaryCount": len(narrative_summaries),
        "entityCount": len(entities),
        "summary": "deterministic merge completed",
    }
