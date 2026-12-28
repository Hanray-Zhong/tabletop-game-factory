"""Unified Stage 0 raw directory scanner with workshop detection and fallback mode."""

from __future__ import annotations

import json
from pathlib import Path

from PIL import Image

from tgf_pipeline.intake.fs_utils import (
    IMAGE_EXTS,
    MODEL_3D_EXTS,
    PDF_EXTS,
    UNSUPPORTED_3D_EXTS,
    read_image_size,
    sha256_file,
    slugify_id,
    unique_id,
    walk_non_symlink_files,
)
from tgf_pipeline.intake.pdf_classifier import classify_pdf_role, inspect_pdf_metrics
from tgf_pipeline.intake.tts_parser import detect_workshop_json, parse_workshop_mod
from tgf_pipeline.phase_a.readiness import (
    L2_EXACT_IMAGE_STEMS,
    L2_IGNORED_DIRS,
    L2_IMAGE_PREFIXES,
)
from tgf_pipeline.phase_a.sprites import detect_sprite_sheet_groups, is_blank_card_cell
from tgf_pipeline.schemas.intake import (
    IntakeAssetCategory,
    IntakeDeckCardEntry,
    IntakeDeckEntry,
    IntakeDocumentEntry,
    IntakeLooseAssetEntry,
    IntakeModuleSummary,
    IntakeScanReport,
    IntakeState,
)
from tgf_pipeline.state.store import atomic_write_text


def _is_l2_ignored(rel_posix: str, path: Path) -> bool:
    if any(part.lower() in L2_IGNORED_DIRS for part in Path(rel_posix).parts[:-1]):
        return True
    if path.suffix.lower() in IMAGE_EXTS:
        stem = path.stem.lower()
        return stem in L2_EXACT_IMAGE_STEMS or any(stem.startswith(p) for p in L2_IMAGE_PREFIXES)
    return False


def _infer_image_category(rel_posix: str, path: Path) -> IntakeAssetCategory:
    combined = f"{Path(rel_posix).parent.as_posix()} {path.stem}".lower()
    if "card_back" in combined or "cardback" in combined or "back" in path.stem.lower():
        return "card_back"
    if "board" in combined or "map" in combined:
        return "board"
    if "tile" in combined:
        return "tile"
    if "token" in combined or "marker" in combined or "icon" in combined:
        return "token"
    return "misc"


def _extract_sheet_cards(
    image_path: Path, cols: int, rows: int, deck_index: int, deck_slug: str, used_ids: set[str]
) -> list[IntakeDeckCardEntry]:
    cards: list[IntakeDeckCardEntry] = []
    with Image.open(image_path) as img:
        w, h = int(img.width), int(img.height)
        for row in range(rows):
            for col in range(cols):
                box = (
                    round(col * w / cols), round(row * h / rows),
                    round((col + 1) * w / cols), round((row + 1) * h / rows),
                )
                if is_blank_card_cell(img.crop(box)):
                    continue
                cards.append(
                    IntakeDeckCardEntry(
                        cardId=(deck_index * 100) + (row * cols) + col,
                        intakeAssetId=unique_id(f"{deck_slug}_r{row + 1}_c{col + 1}", used_ids),
                        row=row, col=col, copyCount=1,
                    )
                )
    return cards


def _scan_fallback_directory(source_dir: Path) -> IntakeScanReport:
    warnings: list[str] = []
    documents: list[IntakeDocumentEntry] = []
    decks: list[IntakeDeckEntry] = []
    loose_assets: list[IntakeLooseAssetEntry] = []
    used_doc_ids: set[str] = set()
    used_asset_ids: set[str] = set()
    used_deck_slugs: set[str] = set()
    seen_sha256: dict[str, str] = {}
    visual_entries: list[tuple[Path, int, int, str, str]] = []

    for full_path, rel_posix in walk_non_symlink_files(source_dir, warnings):
        ext = full_path.suffix.lower()
        digest = sha256_file(full_path)

        if _is_l2_ignored(rel_posix, full_path):
            w, h = (
                read_image_size(full_path, warnings, rel_posix)
                if ext in IMAGE_EXTS
                else (None, None)
            )
            loose_assets.append(
                IntakeLooseAssetEntry(
                    intakeAssetId=unique_id(slugify_id(full_path.stem, "l2"), used_asset_ids),
                    name=full_path.stem, moduleId="shared", category="ignored_l2",
                    sourceRelPath=rel_posix, sha256=digest, width=w, height=h, ext=ext,
                    notes="Filtered as L2 thumbnail/cover/marketing asset",
                )
            )
            continue

        if digest in seen_sha256:
            first_rel = seen_sha256[digest]
            warnings.append(f"Skipped duplicate file (same SHA-256 as {first_rel}): {rel_posix}")
            continue
        seen_sha256[digest] = rel_posix

        if ext in PDF_EXTS:
            try:
                pages, chars, sample = inspect_pdf_metrics(full_path)
            except Exception as exc:
                warnings.append(f"Failed to inspect PDF {rel_posix}: {exc}")
                pages, chars, sample = 0, 0, ""
            role, conf, reason = classify_pdf_role(full_path.stem, pages, chars, sample)
            documents.append(
                IntakeDocumentEntry(
                    docId=unique_id(slugify_id(full_path.stem, "doc"), used_doc_ids),
                    title=full_path.stem, sourceRelPath=rel_posix, moduleId="shared", role=role,
                    confidence=conf, reason=reason, pageCount=pages, extractableChars=chars,
                    sampleText=sample,
                )
            )
        elif ext in IMAGE_EXTS:
            w, h = read_image_size(full_path, warnings, rel_posix)
            if w is not None and h is not None:
                visual_entries.append((full_path, w, h, rel_posix, digest))
        else:
            cat: IntakeAssetCategory = (
                "model_3d" if ext in MODEL_3D_EXTS
                else "unsupported_3d" if ext in UNSUPPORTED_3D_EXTS else "misc"
            )
            loose_assets.append(
                IntakeLooseAssetEntry(
                    intakeAssetId=unique_id(slugify_id(full_path.stem, "asset"), used_asset_ids),
                    name=full_path.stem, moduleId="shared", category=cat,
                    sourceRelPath=rel_posix, sha256=digest, ext=ext,
                )
            )

    visual_by_path = {p: (w, h, rel, sha) for p, w, h, rel, sha in visual_entries}
    sheet_paths: set[Path] = set()
    for group in detect_sprite_sheet_groups([(p, w, h) for p, w, h, _, _ in visual_entries]):
        for sheet_path in group.files:
            sheet_paths.add(sheet_path)
            w, h, rel_posix, digest = visual_by_path[sheet_path]
            if group.cols is not None and group.rows is not None:
                deck_index = len(decks) + 1
                slug_base = slugify_id(sheet_path.stem, f"sheet-{deck_index}")
                slug = unique_id(slug_base, used_deck_slugs)
                cards = _extract_sheet_cards(
                    sheet_path, group.cols, group.rows, deck_index, slug, used_asset_ids
                )
                decks.append(
                    IntakeDeckEntry(
                        deckId=f"shared-{slug}", slug=slug, name=sheet_path.stem, moduleId="shared",
                        numWidth=group.cols, numHeight=group.rows, uniqueBack=False,
                        faceSourceRelPath=rel_posix, backSourceRelPath=None, cards=cards,
                    )
                )
            else:
                warnings.append(f"Unresolved sprite-sheet grid for {rel_posix} ({w}x{h})")
                asset_id = unique_id(slugify_id(sheet_path.stem, "sheet"), used_asset_ids)
                loose_assets.append(
                    IntakeLooseAssetEntry(
                        intakeAssetId=asset_id,
                        name=sheet_path.stem, moduleId="shared", category="card_sheet",
                        sourceRelPath=rel_posix, sha256=digest, width=w, height=h,
                        ext=sheet_path.suffix.lower(),
                    )
                )

    for full_path, w, h, rel_posix, digest in visual_entries:
        if full_path in sheet_paths:
            continue
        loose_assets.append(
            IntakeLooseAssetEntry(
                intakeAssetId=unique_id(slugify_id(full_path.stem, "img"), used_asset_ids),
                name=full_path.stem, moduleId="shared",
                category=_infer_image_category(rel_posix, full_path),
                sourceRelPath=rel_posix, sha256=digest, width=w, height=h,
                ext=full_path.suffix.lower(),
            )
        )

    modules = [
        IntakeModuleSummary(
            moduleId="shared", label="Shared Root", documentCount=len(documents),
            deckCount=len(decks), cardCount=sum(c.copyCount for d in decks for c in d.cards),
            assetCount=sum(1 for a in loose_assets if a.category != "ignored_l2"),
            isSharedRoot=True,
        )
    ]
    return IntakeScanReport(
        sourceKind="fallback_dir",
        sourceDir=str(source_dir.resolve()),
        sourceName=source_dir.name,
        modules=modules,
        documents=documents,
        decks=decks,
        looseAssets=loose_assets,
        warnings=warnings,
    )


def scan_raw_directory(source_dir: Path, output_dir: Path) -> tuple[IntakeScanReport, IntakeState]:
    """Scan a raw tabletop directory (workshop mod or fallback) and write meta JSON files."""
    resolved_src = source_dir.expanduser().resolve()
    if not resolved_src.is_dir():
        raise FileNotFoundError(f"Source directory not found: {resolved_src}")

    workshop_json = detect_workshop_json(resolved_src)
    report = (
        parse_workshop_mod(resolved_src, workshop_json)
        if workshop_json is not None
        else _scan_fallback_directory(resolved_src)
    )
    state = IntakeState(
        sourceDir=str(resolved_src),
        sourceKind=report.sourceKind,
        selectedModules=[m.moduleId for m in report.modules],
        documentRoles={doc.docId: doc.role for doc in report.documents},
    )
    meta_dir = output_dir / "meta"
    atomic_write_text(
        meta_dir / "intake-scan.json",
        json.dumps(report.model_dump(mode="json"), indent=2, ensure_ascii=False) + "\n",
    )
    atomic_write_text(
        meta_dir / "intake-state.json",
        json.dumps(state.model_dump(mode="json"), indent=2, ensure_ascii=False) + "\n",
    )
    return report, state
