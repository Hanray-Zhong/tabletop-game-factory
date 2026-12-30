"""Heuristic PDF metric inspection and role classification for Stage 0 intake."""

from __future__ import annotations

import re
from pathlib import Path
from typing import Literal

import pypdfium2 as pdfium

from tgf_pipeline.schemas.intake import PdfRole

ConfidenceLevel = Literal["high", "medium", "low"]

FULL_SCAN_PAGE_LIMIT = 12
MAX_SAMPLE_TEXT_CHARS = 600
SCANNED_NARRATIVE_MIN_PAGES = 25

_SEP_RE = re.compile(r"[_\-/\\]+")
_WS_RE = re.compile(r"\s+")

_ROLE_RULES: tuple[tuple[PdfRole, tuple[re.Pattern[str], ...]], ...] = (
    (
        "faq_errata",
        (
            re.compile(r"\bfaq\b"),
            re.compile(r"\berrata\b"),
            re.compile(r"勘误"),
            re.compile(r"常见问题"),
        ),
    ),
    (
        "quickstart",
        (
            re.compile(r"\bstart\s+here\b"),
            re.compile(r"\bquick\s*start\b"),
            re.compile(r"\btutorial\b"),
            re.compile(r"\blearn\s+to\s+play\b"),
            re.compile(r"教学"),
            re.compile(r"快速上手"),
            re.compile(r"入门指南"),
        ),
    ),
    (
        "appendix",
        (
            re.compile(r"\bappendix\b"),
            re.compile(r"\bappendices\b"),
            re.compile(r"单人规则"),
            re.compile(r"变体规则"),
            re.compile(r"附录"),
        ),
    ),
    (
        "campaign_journal",
        (
            re.compile(r"\bjournal\b"),
            re.compile(r"\bexploration\b"),
            re.compile(r"\bcampaign\b"),
            re.compile(r"\blogbook\b"),
            re.compile(r"战役日志"),
            re.compile(r"探索日志"),
        ),
    ),
    (
        "narrative_book",
        (
            re.compile(r"\bsecrets\b"),
            re.compile(r"\bmemories\b"),
            re.compile(r"\bstory(?:book)?\b"),
            re.compile(r"\bnarrative\b"),
            re.compile(r"故事书"),
            re.compile(r"秘密之书"),
        ),
    ),
    (
        "scenario_book",
        (
            re.compile(r"\bscenario(?:s)?\b"),
            re.compile(r"\bgazetteer\b"),
            re.compile(r"剧本"),
            re.compile(r"剧情"),
            re.compile(r"地名录"),
        ),
    ),
    (
        "reference_sheet",
        (
            re.compile(r"\breference\b"),
            re.compile(r"\bplayer\s+aid\b"),
            re.compile(r"\bcheat\s+sheet\b"),
            re.compile(r"速查"),
            re.compile(r"参考表"),
            re.compile(r"提示卡"),
        ),
    ),
    (
        "core_rulebook",
        (
            re.compile(r"\brule\s*book\b"),
            re.compile(r"\brules\b"),
            re.compile(r"\bmanual\b"),
            re.compile(r"规则书"),
            re.compile(r"核心规则"),
            re.compile(r"说明书"),
            re.compile(r"(?:游戏|完整|基础|中文)规则"),
        ),
    ),
)


def _normalize_match_text(raw: str) -> str:
    """Normalize punctuation separators and whitespace for keyword matching."""
    cleaned = _SEP_RE.sub(" ", raw.lower())
    return _WS_RE.sub(" ", cleaned).strip()


def inspect_pdf_metrics(pdf_path: Path, sample_pages: int = 3) -> tuple[int, int, str]:
    """Return `(page_count, extractable_chars, sample_text)` using pypdfium2."""
    if sample_pages < 1:
        raise ValueError(f"sample_pages must be >= 1, got {sample_pages}")

    doc = pdfium.PdfDocument(str(pdf_path))
    try:
        page_count = len(doc)
        pages_to_scan = (
            page_count if page_count <= FULL_SCAN_PAGE_LIMIT else min(page_count, sample_pages)
        )
        extractable_chars = 0
        excerpts: list[str] = []
        for idx in range(pages_to_scan):
            page = doc[idx]
            try:
                textpage = page.get_textpage()
                try:
                    raw_text = textpage.get_text_range().replace("\r\n", "\n").strip()
                finally:
                    textpage.close()
            finally:
                page.close()
            if raw_text:
                extractable_chars += len(raw_text)
                if sum(len(chunk) for chunk in excerpts) < MAX_SAMPLE_TEXT_CHARS:
                    excerpts.append(_WS_RE.sub(" ", raw_text))
    finally:
        doc.close()

    sample_text = " ".join(excerpts)[:MAX_SAMPLE_TEXT_CHARS].strip()
    return page_count, extractable_chars, sample_text


def _match_role_keywords(normalized_text: str) -> tuple[PdfRole, str] | None:
    if not normalized_text:
        return None
    for role, patterns in _ROLE_RULES:
        for pattern in patterns:
            match = pattern.search(normalized_text)
            if match:
                return role, match.group(0)
    return None


def classify_pdf_role(
    label: str,
    page_count: int,
    extractable_chars: int,
    sample_text: str = "",
) -> tuple[PdfRole, ConfidenceLevel, str]:
    """Heuristically classify a PDF into a Stage 0 PdfRole with confidence and reason."""
    label_hit = _match_role_keywords(_normalize_match_text(label))
    if label_hit is not None:
        role, token = label_hit
        return role, "high", f"Matched label keyword {token!r} -> {role}"

    text_hit = _match_role_keywords(_normalize_match_text(sample_text))
    if text_hit is not None:
        role, token = text_hit
        return role, "medium", f"Matched sampled text keyword {token!r} -> {role}"

    if page_count >= SCANNED_NARRATIVE_MIN_PAGES and extractable_chars == 0:
        return (
            "narrative_book",
            "low",
            f"Multi-page zero-text PDF ({page_count} pages) heuristically tagged as narrative_book",
        )

    return "unknown", "low", "No role keywords matched in label or sampled text"
