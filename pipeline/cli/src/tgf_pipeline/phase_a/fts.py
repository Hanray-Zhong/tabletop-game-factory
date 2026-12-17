"""SQLite FTS5 trigram + exact-substring KB indexing and search for Phase A."""

from __future__ import annotations

import contextlib
import os
import sqlite3
import tempfile
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from tgf_pipeline.paths import GamePaths
from tgf_pipeline.phase_a.templates import SINGLE_TEMPLATE_KEY_RE, render_template
from tgf_pipeline.schemas import (
    AmbiguitiesFile,
    ClausesFile,
    DeThemeMapLocal,
    PublicSummaryFile,
    SlotsFile,
)

SOURCE_PRIORITY: dict[str, int] = {
    "clause": 0,
    "de-theme": 1,
    "slot": 2,
    "public-summary": 3,
    "ambiguity": 4,
    "string": 5,
}


@dataclass(frozen=True)
class _IndexRow:
    source: str
    item_id: str
    neutral_key: str
    title: str
    body: str
    search_text: str


def _join(*parts: str | None) -> str:
    return " ".join(part.strip() for part in parts if part and part.strip())


def _collect_slot_rows(slots_file: Path) -> tuple[list[_IndexRow], dict[str, str]]:
    slots_doc = SlotsFile.model_validate_json(slots_file.read_text(encoding="utf-8"))
    strings = dict(slots_doc.defaultStrings)
    rows: list[_IndexRow] = []
    indexed_slot_ids: set[str] = set()

    for slot in slots_doc.slots:
        indexed_slot_ids.add(slot.slotId)
        label = strings.get(slot.slotId, slot.placeholder.label)
        raw_desc = slot.placeholder.descriptionTemplate or ""
        desc = render_template(raw_desc, strings)
        hotspots = [
            bit
            for hs in (slot.hotspots or [])
            for bit in (hs.id, render_template(hs.label, strings) if hs.label else "")
        ]
        body = _join(f"[{slot.assetType}] {label}", slot.placeholder.symbol, desc)
        search = _join(
            slot.slotId,
            slot.assetType,
            label,
            slot.placeholder.label,
            slot.placeholder.symbol,
            slot.placeholder.colorGroup,
            desc,
            raw_desc,
            *hotspots,
        )
        rows.append(_IndexRow("slot", slot.slotId, slot.slotId, label, body, search))

    for key, value in sorted(strings.items()):
        if key not in indexed_slot_ids:
            rows.append(_IndexRow("string", key, key, value, f"{key}: {value}", f"{key} {value}"))

    return rows, strings


def _collect_clause_rows(clauses_file: Path, strings: dict[str, str]) -> list[_IndexRow]:
    doc = ClausesFile.model_validate_json(clauses_file.read_text(encoding="utf-8"))
    rows: list[_IndexRow] = []
    for clause in doc.clauses:
        title = render_template(clause.titleTemplate, strings)
        rule = render_template(clause.ruleTemplate, strings)
        key_match = SINGLE_TEMPLATE_KEY_RE.fullmatch(clause.titleTemplate.strip())
        neutral_key = key_match.group(1) if key_match else clause.clauseId
        search = _join(
            clause.clauseId,
            clause.category,
            title,
            clause.titleTemplate,
            rule,
            clause.ruleTemplate,
        )
        rows.append(_IndexRow("clause", clause.clauseId, neutral_key, title, rule, search))
    return rows


def _collect_summary_rows(summary_file: Path, strings: dict[str, str]) -> list[_IndexRow]:
    doc = PublicSummaryFile.model_validate_json(summary_file.read_text(encoding="utf-8"))
    rows: list[_IndexRow] = []
    for sec in doc.sections:
        heading = render_template(sec.headingTemplate, strings)
        summary = render_template(sec.summaryTemplate, strings)
        search = _join(sec.clauseId, heading, sec.headingTemplate, summary, sec.summaryTemplate)
        rows.append(
            _IndexRow("public-summary", sec.clauseId, sec.clauseId, heading, summary, search)
        )
    return rows


def _collect_ambiguity_rows(amb_file: Path, strings: dict[str, str]) -> list[_IndexRow]:
    doc = AmbiguitiesFile.model_validate_json(amb_file.read_text(encoding="utf-8"))
    rows: list[_IndexRow] = []
    for item in doc.items:
        question = render_template(item.questionTemplate, strings)
        raw_res = item.resolutionTemplate or ""
        resolution = render_template(raw_res, strings) if raw_res else ""
        body = f"{question} | 裁决：{resolution}" if resolution else question
        title = f"[{item.status}] {item.ambiguityId} ({item.clauseId})"
        search = _join(
            item.ambiguityId,
            item.clauseId,
            item.status,
            question,
            item.questionTemplate,
            resolution,
            raw_res,
        )
        rows.append(_IndexRow("ambiguity", item.ambiguityId, item.clauseId, title, body, search))
    return rows


def _collect_detheme_rows(detheme_file: Path) -> list[_IndexRow]:
    doc = DeThemeMapLocal.model_validate_json(detheme_file.read_text(encoding="utf-8"))
    rows: list[_IndexRow] = []
    mapped_terms: set[str] = set()

    for entry in doc.mappings:
        originals = [term.strip() for term in entry.originalTerms if term.strip()]
        mapped_terms.update(term.casefold() for term in originals)
        body = (
            f"本地对照 [{entry.category}] {entry.key} -> {entry.neutralLabel}"
            f" | 原词：{', '.join(originals)}"
        )
        search = _join(entry.key, entry.neutralLabel, entry.category, *originals)
        title = f"{entry.neutralLabel} ({entry.key})"
        rows.append(_IndexRow("de-theme", entry.key, entry.key, title, body, search))

    forbidden_idx = 0
    for term in doc.forbiddenTerms:
        cleaned = term.strip()
        if not cleaned or cleaned.casefold() in mapped_terms:
            continue
        forbidden_idx += 1
        rows.append(
            _IndexRow(
                "de-theme",
                f"FORBIDDEN-{forbidden_idx:03d}",
                "",
                "本地禁词",
                f"本地禁止泄露原词：{cleaned}",
                cleaned,
            )
        )
    return rows


def _collect_all_rows(paths: GamePaths) -> tuple[list[_IndexRow], bool]:
    rows: list[_IndexRow] = []
    strings: dict[str, str] = {}
    found_any = False

    if paths.slots_file.is_file():
        found_any = True
        slot_rows, strings = _collect_slot_rows(paths.slots_file)
        rows.extend(slot_rows)
    if paths.clauses_file.is_file():
        found_any = True
        rows.extend(_collect_clause_rows(paths.clauses_file, strings))
    if paths.public_summary_file.is_file():
        found_any = True
        rows.extend(_collect_summary_rows(paths.public_summary_file, strings))
    if paths.ambiguities_file.is_file():
        found_any = True
        rows.extend(_collect_ambiguity_rows(paths.ambiguities_file, strings))

    has_de_theme_map = paths.de_theme_map_file.is_file()
    if has_de_theme_map:
        found_any = True
        rows.extend(_collect_detheme_rows(paths.de_theme_map_file))

    if not found_any:
        raise FileNotFoundError(
            f"No KB or slots files found under {paths.game_dir} to build FTS index"
        )
    return rows, has_de_theme_map


def build_fts_index(paths: GamePaths) -> dict[str, Any]:
    """Build SQLite FTS5 trigram + companion substring index atomically."""
    rows, has_de_theme_map = _collect_all_rows(paths)
    target = paths.fts_index_file
    target.parent.mkdir(parents=True, exist_ok=True)

    tmp_path: Path | None = None
    try:
        with tempfile.NamedTemporaryFile(
            dir=target.parent,
            prefix=f".{target.name}.",
            suffix=".sqlite.tmp",
            delete=False,
        ) as handle:
            tmp_path = Path(handle.name)

        with contextlib.closing(sqlite3.connect(str(tmp_path))) as conn:
            conn.execute("PRAGMA journal_mode=DELETE")
            conn.execute("PRAGMA synchronous=NORMAL")
            conn.execute(
                """
                CREATE TABLE kb_docs (
                    doc_id INTEGER PRIMARY KEY AUTOINCREMENT,
                    source TEXT NOT NULL,
                    item_id TEXT NOT NULL,
                    neutral_key TEXT NOT NULL,
                    title TEXT NOT NULL,
                    body TEXT NOT NULL,
                    search_text TEXT NOT NULL,
                    search_norm TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE VIRTUAL TABLE kb_fts USING fts5(
                    source UNINDEXED,
                    item_id,
                    neutral_key,
                    title,
                    search_text,
                    content='kb_docs',
                    content_rowid='doc_id',
                    tokenize='trigram'
                )
                """
            )
            conn.executemany(
                """
                INSERT INTO kb_docs (
                    source, item_id, neutral_key, title, body, search_text, search_norm
                ) VALUES (?, ?, ?, ?, ?, ?, ?)
                """,
                [
                    (
                        r.source,
                        r.item_id,
                        r.neutral_key,
                        r.title,
                        r.body,
                        r.search_text,
                        r.search_text.casefold(),
                    )
                    for r in rows
                ],
            )
            conn.execute("INSERT INTO kb_fts(kb_fts) VALUES('rebuild')")
            conn.commit()

        os.replace(tmp_path, target)
    except Exception:
        if tmp_path is not None and tmp_path.exists():
            tmp_path.unlink(missing_ok=True)
        raise

    by_source: dict[str, int] = {}
    for row in rows:
        by_source[row.source] = by_source.get(row.source, 0) + 1

    return {
        "gameId": paths.game_id,
        "indexPath": str(target),
        "indexedRows": len(rows),
        "bySource": by_source,
        "hasDeThemeMap": has_de_theme_map,
    }


def _quote_fts5_term(token: str) -> str:
    return '"' + token.replace('"', '""') + '"'


def _build_snippet(body: str, tokens: list[str], max_len: int = 160) -> str:
    cleaned = " ".join(body.split())
    if len(cleaned) <= max_len:
        return cleaned
    lowered = cleaned.casefold()
    hit_pos = next((pos for tok in tokens if (pos := lowered.find(tok.casefold())) != -1), -1)
    if hit_pos == -1 or hit_pos < max_len // 2:
        return cleaned[: max_len - 1].rstrip() + "…"
    start = max(0, hit_pos - max_len // 3)
    end = min(len(cleaned), start + max_len - 2)
    prefix = "…" if start > 0 else ""
    suffix = "…" if end < len(cleaned) else ""
    return f"{prefix}{cleaned[start:end].strip()}{suffix}"


def _rank_candidate(
    row: sqlite3.Row,
    full_norm: str,
    bm25_score: float,
) -> tuple[int, int, float, int, int]:
    item_norm = str(row["item_id"]).casefold()
    neutral_norm = str(row["neutral_key"]).casefold()
    title_norm = str(row["title"]).casefold()
    body_norm = str(row["body"]).casefold()

    if full_norm == item_norm:
        tier = 0
    elif neutral_norm and full_norm == neutral_norm:
        tier = 1
    elif full_norm in title_norm:
        tier = 2
    elif full_norm in body_norm or full_norm in str(row["search_norm"]):
        tier = 3
    else:
        tier = 4

    source_prio = SOURCE_PRIORITY.get(str(row["source"]), 99)
    tier_source_prio = source_prio if tier <= 2 else 0
    return (tier, tier_source_prio, bm25_score, source_prio, int(row["doc_id"]))


def query_kb(paths: GamePaths, query: str, limit: int = 10) -> list[dict[str, Any]]:
    """Query `index.local.sqlite` via FTS5 trigram + exact substring fallback."""
    if limit <= 0:
        raise ValueError(f"limit must be positive, got {limit}")
    if not paths.fts_index_file.is_file():
        raise FileNotFoundError(
            f"KB FTS index not found: {paths.fts_index_file} (run ingest-spec or build_fts_index)"
        )

    cleaned = query.replace("\x00", " ").strip()
    tokens = [tok for tok in cleaned.split() if tok]
    if not tokens:
        return []

    full_norm = cleaned.casefold()
    token_norms = [tok.casefold() for tok in tokens]
    trigram_tokens = [tok for tok in tokens if len(tok) >= 3]
    short_norms = [tok.casefold() for tok in tokens if len(tok) < 3]

    candidates: dict[int, tuple[tuple[int, int, float, int, int], sqlite3.Row]] = {}
    fetch_cap = max(limit * 4, 40)

    with contextlib.closing(sqlite3.connect(str(paths.fts_index_file))) as conn:
        conn.row_factory = sqlite3.Row

        if trigram_tokens:
            match_expr = " ".join(_quote_fts5_term(tok) for tok in trigram_tokens)
            sql = (
                "SELECT d.doc_id, d.source, d.item_id, d.neutral_key, d.title, "
                "d.body, d.search_norm, bm25(kb_fts) AS rank "
                "FROM kb_fts JOIN kb_docs d ON d.doc_id = kb_fts.rowid "
                "WHERE kb_fts MATCH ?"
            )
            params: list[Any] = [match_expr]
            for short_norm in short_norms:
                sql += " AND INSTR(d.search_norm, ?) > 0"
                params.append(short_norm)
            sql += " ORDER BY rank LIMIT ?"
            params.append(fetch_cap)

            try:
                for row in conn.execute(sql, params):
                    doc_id = int(row["doc_id"])
                    candidates[doc_id] = (_rank_candidate(row, full_norm, float(row["rank"])), row)
            except sqlite3.OperationalError:
                pass

        where_sql = " AND ".join("INSTR(search_norm, ?) > 0" for _ in token_norms)
        fallback_sql = (
            "SELECT doc_id, source, item_id, neutral_key, title, body, search_norm "
            f"FROM kb_docs WHERE {where_sql} ORDER BY doc_id"
        )
        for row in conn.execute(fallback_sql, token_norms):
            doc_id = int(row["doc_id"])
            score = _rank_candidate(row, full_norm, 0.0)
            existing = candidates.get(doc_id)
            if existing is None or score < existing[0]:
                candidates[doc_id] = (score, row)

    ordered = sorted(candidates.values(), key=lambda pair: pair[0])[:limit]
    return [
        {
            "source": str(row["source"]),
            "itemId": str(row["item_id"]),
            "title": str(row["title"]),
            "snippet": _build_snippet(str(row["body"]), tokens),
            "neutralKey": str(row["neutral_key"]),
        }
        for _, row in ordered
    ]
