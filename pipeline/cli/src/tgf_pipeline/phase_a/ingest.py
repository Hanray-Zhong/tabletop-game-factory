"""Phase A draft ingestion, template-key completeness validation, and ambiguity resolution."""

from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

from tgf_pipeline.paths import GamePaths
from tgf_pipeline.phase_a.fts import build_fts_index
from tgf_pipeline.phase_a.review_doc import (
    refresh_review_ambiguities_markdown,
    render_phase_a_review,
)
from tgf_pipeline.phase_a.templates import extract_template_keys
from tgf_pipeline.schemas import (
    AmbiguitiesFile,
    AmbiguityItem,
    ComplianceProfile,
    PhaseADraftBundle,
    PipelineState,
    SlotsFile,
)
from tgf_pipeline.state.store import atomic_write_text


def validate_template_keys(draft: PhaseADraftBundle) -> list[str]:
    """Verify every `{{KEY}}` referenced in KB/slots exists in `slots.defaultStrings`."""
    referenced: set[str] = set()

    for clause in draft.clauses.clauses:
        referenced.update(extract_template_keys(clause.titleTemplate))
        referenced.update(extract_template_keys(clause.ruleTemplate))

    for item in draft.ambiguities.items:
        referenced.update(extract_template_keys(item.questionTemplate))
        if item.resolutionTemplate:
            referenced.update(extract_template_keys(item.resolutionTemplate))

    referenced.update(extract_template_keys(draft.publicSummary.titleTemplate))
    for section in draft.publicSummary.sections:
        referenced.update(extract_template_keys(section.headingTemplate))
        referenced.update(extract_template_keys(section.summaryTemplate))

    for slot in draft.slots.slots:
        referenced.update(extract_template_keys(slot.placeholder.label))
        if slot.placeholder.symbol:
            referenced.update(extract_template_keys(slot.placeholder.symbol))
        if slot.placeholder.descriptionTemplate:
            referenced.update(extract_template_keys(slot.placeholder.descriptionTemplate))
        if slot.hotspots:
            for hotspot in slot.hotspots:
                if hotspot.label:
                    referenced.update(extract_template_keys(hotspot.label))

    for note in draft.webResearchNotes:
        referenced.update(extract_template_keys(note.neutralSummary))

    for value in draft.slots.defaultStrings.values():
        referenced.update(extract_template_keys(value))

    declared = set(draft.slots.defaultStrings.keys())
    return sorted(referenced - declared)


def _dump_json(payload: dict[str, Any]) -> str:
    return json.dumps(payload, indent=2, ensure_ascii=False) + "\n"


def _invoke_copyright_checker(
    paths: GamePaths,
    copyright_checker: Callable[[GamePaths], Any] | None,
) -> None:
    if copyright_checker is None:
        return
    try:
        result = copyright_checker(paths)
    except ValueError:
        raise
    except Exception as exc:
        raise ValueError(f"Copyright check failed: {exc}") from exc

    if result is False:
        raise ValueError("Copyright check failed")
    if isinstance(result, dict):
        if result.get("passed", result.get("ok", True)) is False:
            detail = result.get("summary") or result.get("violations") or "violations detected"
            raise ValueError(f"Copyright check failed: {detail}")
    elif (hasattr(result, "passed") and result.passed is False) or (
        hasattr(result, "ok") and result.ok is False
    ):
        detail = getattr(result, "summary", None) or getattr(result, "violations", "violations")
        raise ValueError(f"Copyright check failed: {detail}")


def ingest_spec(
    paths: GamePaths,
    draft_path: Path,
    copyright_checker: Callable[[GamePaths], Any] | None = None,
) -> dict[str, Any]:
    """Validate a Phase A draft bundle, persist artifacts atomically, index FTS5, and check 1A."""
    if not draft_path.is_file():
        raise FileNotFoundError(f"Phase A draft bundle not found: {draft_path}")

    draft = PhaseADraftBundle.model_validate_json(draft_path.read_text(encoding="utf-8"))
    if draft.gameId != paths.game_id:
        raise ValueError(
            f"Draft gameId {draft.gameId!r} does not match target gameId {paths.game_id!r}"
        )

    missing_keys = validate_template_keys(draft)
    if missing_keys:
        raise ValueError(
            "Undeclared template keys missing from slots.defaultStrings: "
            + ", ".join(missing_keys)
        )

    active_profile: ComplianceProfile = "public-1a"
    if paths.state_file.is_file():
        active_profile = PipelineState.model_validate_json(
            paths.state_file.read_text(encoding="utf-8")
        ).profile

    review_md = render_phase_a_review(draft, paths, profile=active_profile)

    touched_paths = (
        paths.clauses_file,
        paths.ambiguities_file,
        paths.public_summary_file,
        paths.slots_file,
        paths.de_theme_map_file,
        paths.phase_a_review_file,
        paths.fts_index_file,
        paths.web_research_file,
    )
    snapshots: dict[Path, bytes | None] = {
        target: target.read_bytes() if target.is_file() else None for target in touched_paths
    }

    try:
        atomic_write_text(paths.clauses_file, _dump_json(draft.clauses.model_dump(mode="json")))
        atomic_write_text(
            paths.ambiguities_file, _dump_json(draft.ambiguities.model_dump(mode="json"))
        )
        atomic_write_text(
            paths.public_summary_file, _dump_json(draft.publicSummary.model_dump(mode="json"))
        )
        atomic_write_text(
            paths.slots_file,
            _dump_json(draft.slots.model_dump(mode="json", exclude_none=True)),
        )
        atomic_write_text(
            paths.de_theme_map_file, _dump_json(draft.deThemeMap.model_dump(mode="json"))
        )
        atomic_write_text(paths.phase_a_review_file, review_md)

        if draft.webResearchNotes:
            web_payload = {
                "schemaVersion": 1,
                "gameId": paths.game_id,
                "notes": [entry.model_dump(mode="json") for entry in draft.webResearchNotes],
            }
            atomic_write_text(paths.web_research_file, _dump_json(web_payload))
        else:
            paths.web_research_file.unlink(missing_ok=True)

        fts_info = build_fts_index(paths)
        _invoke_copyright_checker(paths, copyright_checker)
    except Exception:
        for target, prev_bytes in snapshots.items():
            if prev_bytes is None:
                target.unlink(missing_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes(prev_bytes)
        raise

    open_ambiguities = sum(1 for item in draft.ambiguities.items if item.status == "open")
    return {
        "gameId": paths.game_id,
        "clauseCount": len(draft.clauses.clauses),
        "slotCount": len(draft.slots.slots),
        "openAmbiguities": open_ambiguities,
        "ftsIndexedRows": int(fts_info["indexedRows"]),
        "reviewPath": str(paths.phase_a_review_file),
        "webResearchCount": len(draft.webResearchNotes),
        "webResearchPath": str(paths.web_research_file) if draft.webResearchNotes else None,
    }


def resolve_ambiguity(
    paths: GamePaths,
    ambiguity_id: str,
    resolution_template: str,
) -> dict[str, Any]:
    """Resolve a single open ambiguity, validating template keys and refreshing FTS5 if built."""
    cleaned_resolution = resolution_template.strip()
    if not cleaned_resolution:
        raise ValueError("resolution_template must not be empty")
    if not paths.ambiguities_file.is_file():
        raise FileNotFoundError(f"Ambiguities file not found: {paths.ambiguities_file}")
    if not paths.slots_file.is_file():
        raise FileNotFoundError(f"Slots file not found: {paths.slots_file}")

    amb_doc = AmbiguitiesFile.model_validate_json(
        paths.ambiguities_file.read_text(encoding="utf-8")
    )
    if amb_doc.gameId != paths.game_id:
        raise ValueError(
            f"ambiguities.json gameId {amb_doc.gameId!r} does not match {paths.game_id!r}"
        )

    slots_doc = SlotsFile.model_validate_json(paths.slots_file.read_text(encoding="utf-8"))
    if slots_doc.gameId != paths.game_id:
        raise ValueError(
            f"slots.json gameId {slots_doc.gameId!r} does not match {paths.game_id!r}"
        )

    referenced = extract_template_keys(cleaned_resolution)
    missing_keys = sorted(referenced - set(slots_doc.defaultStrings.keys()))
    if missing_keys:
        raise ValueError(
            "Undeclared template keys in resolution_template: " + ", ".join(missing_keys)
        )

    found = False
    updated_items: list[AmbiguityItem] = []
    for item in amb_doc.items:
        if item.ambiguityId == ambiguity_id:
            found = True
            updated_items.append(
                AmbiguityItem(
                    ambiguityId=item.ambiguityId,
                    clauseId=item.clauseId,
                    questionTemplate=item.questionTemplate,
                    resolutionTemplate=cleaned_resolution,
                    status="resolved",
                )
            )
        else:
            updated_items.append(item)

    if not found:
        raise ValueError(f"Ambiguity {ambiguity_id!r} not found in {paths.ambiguities_file}")

    updated_doc = AmbiguitiesFile(
        gameId=amb_doc.gameId,
        schemaVersion=amb_doc.schemaVersion,
        items=updated_items,
    )
    atomic_write_text(paths.ambiguities_file, _dump_json(updated_doc.model_dump(mode="json")))

    fts_refreshed = False
    if paths.fts_index_file.is_file():
        build_fts_index(paths)
        fts_refreshed = True

    review_refreshed = False
    if paths.phase_a_review_file.is_file():
        current_md = paths.phase_a_review_file.read_text(encoding="utf-8")
        updated_md = refresh_review_ambiguities_markdown(
            current_md, updated_items, slots_doc.defaultStrings, paths.game_id
        )
        if updated_md is not None:
            atomic_write_text(paths.phase_a_review_file, updated_md)
            review_refreshed = True

    open_remaining = sum(1 for item in updated_items if item.status == "open")
    return {
        "gameId": paths.game_id,
        "ambiguityId": ambiguity_id,
        "status": "resolved",
        "resolutionTemplate": cleaned_resolution,
        "openAmbiguities": open_remaining,
        "ftsRefreshed": fts_refreshed,
        "reviewRefreshed": review_refreshed,
    }
