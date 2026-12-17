"""Phase A deterministic preparation, spec ingestion, FTS5 indexing, and review rendering."""

from __future__ import annotations

from tgf_pipeline.phase_a.fts import build_fts_index, query_kb
from tgf_pipeline.phase_a.ingest import (
    extract_template_keys,
    ingest_spec,
    resolve_ambiguity,
    validate_template_keys,
)
from tgf_pipeline.phase_a.prepare import prepare_inputs
from tgf_pipeline.phase_a.readiness import check_readiness, classify_input_files
from tgf_pipeline.phase_a.review_doc import render_phase_a_review
from tgf_pipeline.phase_a.sprites import parse_sheet_grid

__all__ = [
    "build_fts_index",
    "check_readiness",
    "classify_input_files",
    "extract_template_keys",
    "ingest_spec",
    "parse_sheet_grid",
    "prepare_inputs",
    "query_kb",
    "render_phase_a_review",
    "resolve_ambiguity",
    "validate_template_keys",
]
