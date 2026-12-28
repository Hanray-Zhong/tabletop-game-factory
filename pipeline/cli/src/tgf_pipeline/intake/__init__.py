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
from tgf_pipeline.intake.validator import (
    compute_file_sha256,
    lock_glossary,
    record_completeness,
    render_completeness_markdown,
    validate_intake,
)

__all__ = [
    "classify_pdf_role",
    "compute_file_sha256",
    "compute_scope_hash",
    "confirm_intake_scope",
    "detect_workshop_json",
    "inspect_pdf_metrics",
    "lock_glossary",
    "materialize_intake",
    "normalize_mod_url_stem",
    "parse_workshop_mod",
    "record_completeness",
    "render_completeness_markdown",
    "scan_raw_directory",
    "validate_intake",
]
