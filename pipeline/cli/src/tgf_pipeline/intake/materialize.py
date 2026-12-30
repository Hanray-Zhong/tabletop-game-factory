"""Stage 0 scope confirmation (defaults to all + offline) and deterministic materialization."""

from __future__ import annotations

import hashlib
import json
import shutil
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from tgf_pipeline.intake.slicer import IntakePlacer, write_json
from tgf_pipeline.schemas import intake as sc
from tgf_pipeline.schemas.state import utc_now_iso
from tgf_pipeline.state.store import atomic_write_text

_COPY_MODES: frozenset[str] = frozenset({"hardlink", "copy"})
_COMPONENT_TEXT_EXTS: frozenset[str] = frozenset({".csv", ".tsv", ".txt", ".md"})
_ASSET_SUBDIR: dict[sc.IntakeAssetCategory, str] = {
    "board": "assets/boards",
    "token": "assets/tokens",
    "tile": "assets/tiles",
    "card_back": "assets/cards/backs",
    "card_sheet": "assets/cards/sheets",
    "model_3d": "assets/models-3d",
    "unsupported_3d": "assets/unsupported-3d",
    "misc": "assets/misc",
    "ignored_l2": "assets/ignored-l2",
}


def compute_scope_hash(modules: Sequence[str], doc_roles: Mapping[str, sc.PdfRole]) -> str:
    """Compute canonical SHA-256 digest of selected modules and document roles."""
    payload = {
        "selectedModules": sorted(set(modules)),
        "documentRoles": {key: doc_roles[key] for key in sorted(doc_roles)},
    }
    raw = json.dumps(payload, separators=(",", ":"), ensure_ascii=False).encode("utf-8")
    return f"sha256:{hashlib.sha256(raw).hexdigest()}"


def _load_meta(output_dir: Path) -> tuple[sc.IntakeScanReport, sc.IntakeState]:
    meta_dir = output_dir / "meta"
    if meta_dir.is_symlink():
        raise ValueError(f"Symlinked intake metadata directory is forbidden: {meta_dir}")
    scan_p = meta_dir / "intake-scan.json"
    state_p = meta_dir / "intake-state.json"
    for target in (scan_p, state_p):
        if target.is_symlink():
            raise ValueError(f"Symlinked intake metadata file is forbidden: {target}")
        if not target.is_file():
            raise FileNotFoundError(f"Missing Stage 0 intake metadata file: {target}")
    return (
        sc.IntakeScanReport.model_validate_json(scan_p.read_text(encoding="utf-8")),
        sc.IntakeState.model_validate_json(state_p.read_text(encoding="utf-8")),
    )


def confirm_intake_scope(
    output_dir: Path,
    *,
    modules: Sequence[str],
    doc_role_overrides: Mapping[str, sc.PdfRole] | None = None,
    allow_web_search: bool = False,
) -> sc.IntakeState:
    """Confirm target modules and PDF roles (defaults to all + offline), persisting `scopeHash`."""
    scan, state = _load_meta(output_dir)
    requested = [m.strip() for m in modules if m.strip()]
    if not requested:
        raise ValueError("At least one module ID (or 'all') must be specified")

    all_ids = [m.moduleId for m in scan.modules]
    if any(item.lower() == "all" for item in requested):
        selected = list(all_ids)
    else:
        unknown = [item for item in requested if item not in set(all_ids)]
        if unknown:
            raise ValueError(
                f"Unknown module ID(s): {', '.join(unknown)}. Available: {', '.join(all_ids)}"
            )
        selected = list(dict.fromkeys(requested))

    doc_roles: dict[str, sc.PdfRole] = {doc.docId: doc.role for doc in scan.documents}
    for doc_id, role in (doc_role_overrides or {}).items():
        if doc_id not in doc_roles:
            raise ValueError(f"Unknown document ID in doc_role_overrides: {doc_id!r}")
        if role not in sc.PDF_ROLES:
            raise ValueError(f"Invalid PDF role {role!r} for {doc_id!r}")
        doc_roles[doc_id] = role

    updated = state.model_copy(
        update={
            "scopeConfirmed": True,
            "selectedModules": selected,
            "documentRoles": doc_roles,
            "scopeHash": compute_scope_hash(selected, doc_roles),
            "allowWebSearch": bool(allow_web_search),
            "updatedAt": utc_now_iso(),
        }
    )
    write_json(output_dir / "meta" / "intake-state.json", updated.model_dump(mode="json"))
    return updated


def _reset_materialized_dirs(source_dir: Path, out_dir: Path) -> None:
    if (
        source_dir == out_dir
        or source_dir.is_relative_to(out_dir)
        or out_dir.is_relative_to(source_dir)
    ):
        raise ValueError("output_dir must not overlap with source_dir")
    for sub in ("rulebook", "components", "assets"):
        target = out_dir / sub
        if target.is_symlink():
            raise ValueError(f"Symlinked output subdirectory is forbidden: {target}")
        if target.exists():
            shutil.rmtree(target)


def materialize_intake(
    output_dir: Path,
    *,
    copy_mode: sc.CopyMode = "hardlink",
    sheet_grid: tuple[int, int] | None = None,
    skip_slice: bool = False,
) -> sc.IntakeManifest:
    """Materialize confirmed Stage 0 scope into standardized layout and `intake-manifest.json`."""
    if copy_mode not in _COPY_MODES:
        raise ValueError(f"Unsupported copy_mode {copy_mode!r}; expected 'hardlink' or 'copy'")
    scan, state = _load_meta(output_dir)
    if not state.scopeConfirmed or not state.scopeHash:
        raise ValueError("Intake scope is not confirmed; run confirm_intake_scope first")
    if state.scopeHash != compute_scope_hash(state.selectedModules, state.documentRoles):
        raise ValueError("Intake state scopeHash mismatch; re-run confirm_intake_scope")

    source_dir, out_dir = Path(scan.sourceDir).resolve(), output_dir.resolve()
    if not source_dir.is_dir():
        raise FileNotFoundError(f"Source directory not found: {source_dir}")
    _reset_materialized_dirs(source_dir, out_dir)

    placer = IntakePlacer(source_dir, out_dir, copy_mode)
    selected_set = set(state.selectedModules)

    core_docs: list[sc.IntakeDocumentEntry] = []
    narrative_docs: list[sc.IntakeDocumentEntry] = []
    for doc in scan.documents:
        if doc.moduleId not in selected_set:
            continue
        if (src := placer.safe_source(doc.sourceRelPath)) is None:
            continue
        role = state.documentRoles.get(doc.docId, doc.role)
        folder = "rulebook/core" if role in sc.CORE_PDF_ROLES else "rulebook/narrative"
        rel = placer.place(src, out_dir / folder / f"{doc.docId}{src.suffix.lower() or '.pdf'}")
        updated_doc = doc.model_copy(update={"role": role, "materializedPath": rel})
        (core_docs if role in sc.CORE_PDF_ROLES else narrative_docs).append(updated_doc)

    if scan.sourceKind == "workshop_mod":
        sliced_decks: list[sc.IntakeSlicedDeckEntry] = []
        consumed_rels: set[str] = set()
        extra_assets: list[sc.IntakeLooseAssetEntry] = []
        decks_raw: list[dict[str, Any]] = []
        for deck in (d for d in scan.decks if d.moduleId in selected_set):
            sliced, raw_entry = placer.slice_workshop_deck(deck, skip_slice=skip_slice)
            decks_raw.append(raw_entry)
            if sliced is not None:
                sliced_decks.append(sliced)
    else:
        sliced_decks, consumed_rels, extra_assets, decks_raw = placer.slice_fallback_decks(
            scan, selected_set, sheet_grid=sheet_grid, skip_slice=skip_slice
        )

    assets: list[sc.IntakeLooseAssetEntry] = list(extra_assets)
    comp_files: list[str] = []
    unsupported_3d: list[str] = []
    ignored_l2: list[str] = []
    for asset in scan.looseAssets:
        if asset.moduleId not in selected_set or asset.sourceRelPath in consumed_rels:
            continue
        if asset.category == "ignored_l2":
            if not asset.ext and asset.sourceRelPath == scan.workshopJsonRelPath:
                ignored_l2.append(f"virtual:{asset.intakeAssetId}")
            elif (src := placer.safe_source(asset.sourceRelPath)) is not None:
                dst = out_dir / "assets/ignored-l2" / f"{asset.intakeAssetId}{asset.ext.lower()}"
                ignored_l2.append(placer.place(src, dst))
            continue
        if (src := placer.safe_source(asset.sourceRelPath)) is None:
            continue
        ext = asset.ext.lower() or src.suffix.lower()
        is_comp = asset.category == "misc" and ext in _COMPONENT_TEXT_EXTS
        subdir = "components" if is_comp else _ASSET_SUBDIR[asset.category]
        rel = placer.place(src, out_dir / subdir / f"{asset.intakeAssetId}{ext}")
        if is_comp:
            comp_files.append(rel)
        if asset.category == "unsupported_3d":
            unsupported_3d.append(rel)
        assets.append(asset.model_copy(update={"materializedPath": rel}))

    write_json(
        out_dir / "components" / "decks-raw.json",
        {
            "schemaVersion": 1,
            "sourceKind": scan.sourceKind,
            "sourceName": scan.sourceName,
            "selectedModules": list(state.selectedModules),
            "decks": decks_raw,
        },
    )
    comp_files.insert(0, "components/decks-raw.json")
    if scan.luaHints:
        lua_text = "\n".join(scan.luaHints) + "\n"
        atomic_write_text(out_dir / "components" / "lua-hints.txt", lua_text)
        comp_files.append("components/lua-hints.txt")

    manifest = sc.IntakeManifest(
        sourceKind=scan.sourceKind,
        sourceName=scan.sourceName,
        selectedModules=list(state.selectedModules),
        scopeHash=state.scopeHash,
        requestedCopyMode=copy_mode,
        effectiveCopyMode=placer.effective_mode,
        coreDocuments=core_docs,
        narrativeDocuments=narrative_docs,
        slicedDecks=sliced_decks,
        assets=assets,
        componentFiles=comp_files,
        unsupported3dFiles=unsupported_3d,
        ignoredL2Files=ignored_l2,
        warnings=placer.warnings,
    )
    write_json(out_dir / "intake-manifest.json", manifest.model_dump(mode="json"))
    new_state = state.model_copy(
        update={
            "materializedScopeHash": state.scopeHash,
            "copyMode": placer.effective_mode,
            "updatedAt": utc_now_iso(),
        }
    )
    write_json(out_dir / "meta" / "intake-state.json", new_state.model_dump(mode="json"))
    return manifest
