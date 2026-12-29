"""Stage 0 raw asset intake scanning, mod parsing, PDF classification, and materialization."""

from __future__ import annotations

from tgf_pipeline.intake.doc_extract import prepare_core_doc_inputs
from tgf_pipeline.intake.fallback_scanner import scan_raw_directory
from tgf_pipeline.intake.localize_ops import (
    merge_localized_catalog,
    normalize_entity_stats,
    validate_entity_shard,
    validate_rule_shard,
)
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
    "merge_localized_catalog",
    "normalize_entity_stats",
    "normalize_mod_url_stem",
    "parse_workshop_mod",
    "prepare_core_doc_inputs",
    "record_completeness",
    "render_completeness_markdown",
    "scan_raw_directory",
    "validate_entity_shard",
    "validate_intake",
    "validate_rule_shard",
]
