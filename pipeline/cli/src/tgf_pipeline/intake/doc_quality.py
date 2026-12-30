"""Pure-stdlib per-page PDF text quality diagnostics for Stage 0 intake.

Intentionally imports only the Python standard library so it can be shared between
`doc_extract.py`, `localize_shards.py`, and standalone `run_workflow` scripts.
"""

from __future__ import annotations

from typing import Any

VALID_RENDER_MODES: tuple[str, ...] = ("hybrid", "auto", "scanned_only")
DEFAULT_RENDER_MODE = "hybrid"

LOW_TEXT_CHAR_THRESHOLD = 80
GARBLED_CHAR_MIN_COUNT = 3
GARBLED_CHAR_MIN_RATIO = 0.03
FRAGMENTED_MIN_LINES = 12
FRAGMENTED_SHORT_LINE_LEN = 18
FRAGMENTED_SHORT_LINE_RATIO = 0.65


def _is_garbled_char(ch: str) -> bool:
    code = ord(ch)
    if code == 0xFFFD:
        return True
    if 0xE000 <= code <= 0xF8FF:
        return True
    if 0xF0000 <= code <= 0xFFFFD or 0x100000 <= code <= 0x10FFFD:
        return True
    if code == 0x7F:
        return True
    return code < 32 and ch not in ("\n", "\r", "\t")


def count_garbled_chars(raw_text: str) -> int:
    """Count replacement characters, private-use glyphs, and unexpected control chars."""
    return sum(1 for ch in raw_text if _is_garbled_char(ch))


def analyze_page_text_quality(page: int, raw_text: str) -> dict[str, Any]:
    """Compute deterministic per-page text quality metrics and visual-check risk flags."""
    compact = "".join(raw_text.split())
    char_count = len(compact)
    lines = [ln.strip() for ln in raw_text.splitlines() if ln.strip()]
    line_count = len(lines)
    garbled_count = count_garbled_chars(raw_text)
    garbled_ratio = round(min(1.0, garbled_count / char_count), 4) if char_count > 0 else 0.0

    risk_flags: list[str] = []
    if char_count == 0:
        risk_flags.append("empty_text")
    elif char_count < LOW_TEXT_CHAR_THRESHOLD:
        risk_flags.append("low_text")

    if garbled_count >= GARBLED_CHAR_MIN_COUNT or (
        char_count >= 20 and garbled_ratio >= GARBLED_CHAR_MIN_RATIO
    ):
        risk_flags.append("garbled_text")

    if line_count >= FRAGMENTED_MIN_LINES:
        short_lines = sum(1 for ln in lines if len(ln) <= FRAGMENTED_SHORT_LINE_LEN)
        if short_lines / line_count >= FRAGMENTED_SHORT_LINE_RATIO:
            risk_flags.append("fragmented_layout")

    return {
        "page": page,
        "charCount": char_count,
        "lineCount": line_count,
        "garbledCount": garbled_count,
        "garbledRatio": garbled_ratio,
        "riskFlags": risk_flags,
        "needsVisualCheck": bool(risk_flags),
    }


def summarize_doc_quality(page_diagnostics: list[dict[str, Any]]) -> dict[str, Any]:
    """Aggregate per-page diagnostics into a compact document-level summary."""
    empty_pages: list[int] = []
    low_pages: list[int] = []
    garbled_pages: list[int] = []
    fragmented_pages: list[int] = []
    risky_pages: list[int] = []

    for diag in page_diagnostics:
        pg = int(diag.get("page", 0))
        flags = set(diag.get("riskFlags") or [])
        if "empty_text" in flags:
            empty_pages.append(pg)
        if "low_text" in flags:
            low_pages.append(pg)
        if "garbled_text" in flags:
            garbled_pages.append(pg)
        if "fragmented_layout" in flags:
            fragmented_pages.append(pg)
        if diag.get("needsVisualCheck"):
            risky_pages.append(pg)

    return {
        "totalPages": len(page_diagnostics),
        "emptyTextPages": empty_pages,
        "lowTextPages": low_pages,
        "garbledTextPages": garbled_pages,
        "fragmentedLayoutPages": fragmented_pages,
        "riskyPages": risky_pages,
        "riskyPageCount": len(risky_pages),
    }
