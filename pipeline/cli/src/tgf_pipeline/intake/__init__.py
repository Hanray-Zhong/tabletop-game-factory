"""Stage 0 raw asset intake scanning, mod parsing, PDF classification, and materialization."""

from __future__ import annotations

from tgf_pipeline.intake.fallback_scanner import scan_raw_directory
from tgf_pipeline.intake.materialize import (
    compute_scope_hash,
    confirm_intake_scope,
    materialize_intake,
)
from tgf_pipeline.intake.pdf_classifier import classify_pdf_role, inspect_pdf_metrics
from tgf_pipeline.intake.tts_parser import (
    detect_workshop_json,
    normalize_mod_url_stem,
    parse_workshop_mod,
)

__all__ = [
    "classify_pdf_role",
    "compute_scope_hash",
    "confirm_intake_scope",
    "detect_workshop_json",
    "inspect_pdf_metrics",
    "materialize_intake",
    "normalize_mod_url_stem",
    "parse_workshop_mod",
    "scan_raw_directory",
]
