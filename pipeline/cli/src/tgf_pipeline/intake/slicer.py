"""Safe file placement (hardlink with copy fallback) and deterministic card deck slicing."""

from __future__ import annotations

import errno
import json
import os
import re
import shutil
from pathlib import Path
from typing import Any, Literal

from PIL import Image, UnidentifiedImageError

from tgf_pipeline.intake import fs_utils as fsu
from tgf_pipeline.phase_a.sprites import detect_sprite_sheet_groups, slice_sprite_sheet
from tgf_pipeline.schemas import intake as sc
from tgf_pipeline.state.store import atomic_write_text

_CELL_FILE_RE = re.compile(r"\Ar(\d+)_c(\d+)\.png\Z")
_HARDLINK_FALLBACK_ERRNOS: frozenset[int] = frozenset(
    code
    for name in ("EXDEV", "EPERM", "EOPNOTSUPP", "ENOTSUP", "EMLINK", "EACCES", "ENOSYS")
    if (code := getattr(errno, name, None)) is not None
)


def write_json(path: Path, payload: Any) -> None:
    """Atomically write formatted UTF-8 JSON with a trailing newline."""
    atomic_write_text(path, json.dumps(payload, indent=2, ensure_ascii=False) + "\n")


def _cell_box(
    w: int, h: int, cols: int, rows: int, col: int, row: int
) -> tuple[int, int, int, int]:
    return (
        round(col * w / cols),
        round(row * h / rows),
        round((col + 1) * w / cols),
        round((row + 1) * h / rows),
    )


class IntakePlacer:
    """Read-only source resolver, hardlink/copy file placer, and deck slicer."""

    def __init__(self, source_dir: Path, output_dir: Path, copy_mode: sc.CopyMode) -> None:
        self.source_dir = source_dir.resolve()
        self.output_dir = output_dir.resolve()
        self.effective_mode: sc.CopyMode = copy_mode
        self.warnings: list[str] = []
        self._fallback_warned = False
        self._sheet_cache: dict[str, str] = {}
        self._back_cache: dict[str, str] = {}
        self._used_stems: dict[str, set[str]] = {}

    def rel(self, target: Path) -> str:
        return target.resolve().relative_to(self.output_dir).as_posix()

    def safe_source(self, rel_posix: str | None) -> Path | None:
        if not rel_posix:
            return None
        rel_path = Path(rel_posix)
        if rel_path.is_absolute() or ".." in rel_path.parts:
            self.warnings.append(
                f"Skipped unsafe traversal source during materialization: {rel_posix}"
            )
            return None
        candidate = self.source_dir / rel_path
        if fsu.has_symlink_component(self.source_dir, candidate):
            self.warnings.append(f"Skipped symlink source during materialization: {rel_posix}")
            return None
        if not candidate.resolve().is_relative_to(self.source_dir):
            self.warnings.append(
                f"Skipped out-of-root source during materialization: {rel_posix}"
            )
            return None
        if not candidate.is_file():
            self.warnings.append(f"Missing source file during materialization: {rel_posix}")
            return None
        return candidate

    def place(self, src: Path, dst: Path) -> str:
        dst.parent.mkdir(parents=True, exist_ok=True)
        if dst.exists() or dst.is_symlink():
            dst.unlink()
        if self.effective_mode == "hardlink":
            try:
                os.link(src, dst)
            except OSError as exc:
                if exc.errno not in _HARDLINK_FALLBACK_ERRNOS:
                    raise
                self.effective_mode = "copy"
                if not self._fallback_warned:
                    self._fallback_warned = True
                    msg = exc.strerror or str(exc)
                    self.warnings.append(f"Hardlink failed ({msg}); fell back to copy")
                shutil.copy2(src, dst)
        else:
            shutil.copy2(src, dst)
        return self.rel(dst)

    def archive_cached(
        self, cache: dict[str, str], rel_posix: str, src: Path, subdir: str, stem: str
    ) -> str:
        if rel_posix not in cache:
            used = self._used_stems.setdefault(subdir, set())
            safe_stem = fsu.unique_id(stem, used)
            ext = src.suffix.lower() or ".png"
            cache[rel_posix] = self.place(src, self.output_dir / subdir / f"{safe_stem}{ext}")
        return cache[rel_posix]

    def _save_cell(
        self,
        img: Image.Image,
        src: Path | None,
        grid: tuple[int, int],
        pos: tuple[int, int],
        out_p: Path,
    ) -> str:
        cols, rows = grid
        col, row = pos
        out_p.parent.mkdir(parents=True, exist_ok=True)
        if cols == 1 and rows == 1:
            if src is not None and src.suffix.lower() == ".png":
                return self.place(src, out_p)
            img.save(out_p, format="PNG")
            return self.rel(out_p)
        img.crop(_cell_box(img.width, img.height, cols, rows, col, row)).save(
            out_p, format="PNG"
        )
        return self.rel(out_p)

    def slice_workshop_deck(
        self, deck: sc.IntakeDeckEntry, *, skip_slice: bool
    ) -> tuple[sc.IntakeSlicedDeckEntry | None, dict[str, Any]]:
        """Archive sheets/backs and slice exact `CustomDeck` cells by `CardID`."""
        face_src = self.safe_source(deck.faceSourceRelPath)
        back_src = self.safe_source(deck.backSourceRelPath)
        sheet_rel = (
            self.archive_cached(
                self._sheet_cache, deck.faceSourceRelPath, face_src,
                "assets/cards/sheets", deck.slug,
            )
            if face_src and deck.faceSourceRelPath else None
        )
        shared_back = (
            self.archive_cached(
                self._back_cache, deck.backSourceRelPath, back_src,
                "assets/cards/backs", f"{deck.slug}-back",
            )
            if back_src and deck.backSourceRelPath and not deck.uniqueBack else None
        )
        raw: dict[str, Any] = {
            "deckId": deck.deckId,
            "slug": deck.slug,
            "name": deck.name,
            "moduleId": deck.moduleId,
            "cols": deck.numWidth,
            "rows": deck.numHeight,
            "uniqueBack": deck.uniqueBack,
            "sheetPath": sheet_rel,
            "sharedBackPath": shared_back,
            "cards": [c.model_dump(mode="json") for c in deck.cards],
        }
        if skip_slice or face_src is None:
            return None, raw

        cells_dir = self.output_dir / "assets" / "cards" / "sliced" / deck.slug
        cells_dir.mkdir(parents=True, exist_ok=True)
        grid = (deck.numWidth, deck.numHeight)
        sliced_cards: list[sc.IntakeSlicedCardEntry] = []
        index_cards: list[dict[str, Any]] = []
        try:
            with Image.open(face_src) as face_img:
                fw, fh = int(face_img.width), int(face_img.height)
                back_img = Image.open(back_src) if (deck.uniqueBack and back_src) else None
                try:
                    for card in deck.cards:
                        if not (0 <= card.row < deck.numHeight and 0 <= card.col < deck.numWidth):
                            self.warnings.append(
                                f"CardID {card.cardId} out of bounds for deck {deck.slug}"
                            )
                            continue
                        pos = (card.col, card.row)
                        face_rel = self._save_cell(
                            face_img, face_src, grid, pos, cells_dir / f"{card.intakeAssetId}.png"
                        )
                        card_back = (
                            self._save_cell(
                                back_img, back_src, grid, pos,
                                cells_dir / f"{card.intakeAssetId}_back.png",
                            )
                            if deck.uniqueBack and back_img is not None
                            else shared_back
                        )
                        entry = sc.IntakeSlicedCardEntry(
                            intakeAssetId=card.intakeAssetId,
                            cardId=card.cardId,
                            row=card.row,
                            col=card.col,
                            copyCount=card.copyCount,
                            nickname=card.nickname,
                            description=card.description,
                            facePath=face_rel,
                            backPath=card_back,
                            stateIndex=card.stateIndex,
                        )
                        sliced_cards.append(entry)
                        index_cards.append(
                            {
                                **entry.model_dump(mode="json"),
                                "tags": list(card.tags),
                                "altStateCardIds": list(card.altStateCardIds),
                            }
                        )
                finally:
                    if back_img is not None:
                        back_img.close()
        except (UnidentifiedImageError, OSError, ValueError) as exc:
            self.warnings.append(f"Failed to slice workshop deck {deck.slug}: {exc}")
            return None, raw

        deck_out = sc.IntakeSlicedDeckEntry(
            deckId=deck.deckId,
            slug=deck.slug,
            name=deck.name,
            moduleId=deck.moduleId,
            cols=deck.numWidth,
            rows=deck.numHeight,
            gridSource="tts_manifest",
            uniqueBack=deck.uniqueBack,
            sheetPath=sheet_rel,
            sharedBackPath=shared_back,
            cellsDir=self.rel(cells_dir),
            cellAspectRatio=round((fw / deck.numWidth) / (fh / deck.numHeight), 4),
            nonBlankCells=len(sliced_cards),
            totalCardCopies=sum(c.copyCount for c in sliced_cards),
            cards=sliced_cards,
        )
        index_payload = {**deck_out.model_dump(mode="json"), "cards": index_cards}
        write_json(cells_dir / "index.json", index_payload)
        raw["cards"] = index_cards
        return deck_out, raw

    def slice_fallback_decks(
        self,
        scan: sc.IntakeScanReport,
        selected_set: set[str],
        *,
        sheet_grid: tuple[int, int] | None,
        skip_slice: bool,
    ) -> tuple[list[sc.IntakeSlicedDeckEntry], set[str], list[sc.IntakeLooseAssetEntry], list[Any]]:
        """Detect and slice fallback-directory card sheets reusing `phase_a.sprites`."""
        selected_decks = [d for d in scan.decks if d.moduleId in selected_set]
        deck_by_rel = {d.faceSourceRelPath: d for d in selected_decks if d.faceSourceRelPath}
        visuals: list[tuple[Path, int, int]] = []
        path_to_rel: dict[Path, str] = {}
        seen_rels: set[str] = set()

        for deck in selected_decks:
            rel_p = deck.faceSourceRelPath
            if rel_p and rel_p not in seen_rels and (src := self.safe_source(rel_p)):
                w, h = fsu.read_image_size(src, self.warnings, rel_p)
                if w and h:
                    visuals.append((src, w, h))
                    path_to_rel[src] = rel_p
                    seen_rels.add(rel_p)
        for asset in scan.looseAssets:
            if (
                asset.moduleId in selected_set
                and asset.category != "ignored_l2"
                and asset.ext.lower() in fsu.IMAGE_EXTS
                and asset.sourceRelPath not in seen_rels
                and (src := self.safe_source(asset.sourceRelPath))
                and asset.width
                and asset.height
            ):
                visuals.append((src, asset.width, asset.height))
                path_to_rel[src] = asset.sourceRelPath
                seen_rels.add(asset.sourceRelPath)

        sliced_decks: list[sc.IntakeSlicedDeckEntry] = []
        extra_assets: list[sc.IntakeLooseAssetEntry] = []
        decks_raw: list[dict[str, Any]] = []
        consumed: set[str] = set()
        used_slugs: set[str] = set()
        used_ids: set[str] = {a.intakeAssetId for a in scan.looseAssets}

        if not skip_slice:
            grid_src: Literal["explicit", "inferred"] = "explicit" if sheet_grid else "inferred"
            for grp in detect_sprite_sheet_groups(visuals, explicit_grid=sheet_grid):
                if grp.cols is None or grp.rows is None:
                    continue
                for sheet_p in grp.files:
                    rel_p = path_to_rel[sheet_p]
                    consumed.add(rel_p)
                    prev_d = deck_by_rel.get(rel_p)
                    base_slug = prev_d.slug if prev_d else fsu.slugify_id(sheet_p.stem, "sheet")
                    slug = fsu.unique_id(base_slug, used_slugs)
                    sheet_rel = self.archive_cached(
                        self._sheet_cache, rel_p, sheet_p, "assets/cards/sheets", slug
                    )
                    cells_dir = self.output_dir / "assets" / "cards" / "sliced" / slug
                    meta = slice_sprite_sheet(
                        self.output_dir / sheet_rel,
                        grp.cols,
                        grp.rows,
                        cells_dir,
                        grid_source=grid_src,
                        rel_fn=self.rel,
                    )
                    same_grid = (
                        prev_d is not None
                        and (prev_d.numWidth, prev_d.numHeight) == (grp.cols, grp.rows)
                    )
                    prior = {(c.row, c.col): c for c in (prev_d.cards if same_grid else [])}
                    cards: list[sc.IntakeSlicedCardEntry] = []
                    for cf in sorted(cells_dir.glob("r*_c*.png")):
                        if m := _CELL_FILE_RE.fullmatch(cf.name):
                            r, c = int(m.group(1)) - 1, int(m.group(2)) - 1
                            pc = prior.get((r, c))
                            base_id = pc.intakeAssetId if pc else f"{slug}_r{r + 1}_c{c + 1}"
                            cards.append(
                                sc.IntakeSlicedCardEntry(
                                    intakeAssetId=fsu.unique_id(base_id, used_ids),
                                    cardId=pc.cardId if pc else None,
                                    row=r,
                                    col=c,
                                    copyCount=1,
                                    facePath=self.rel(cf),
                                )
                            )
                    entry = sc.IntakeSlicedDeckEntry(
                        deckId=prev_d.deckId if prev_d else f"shared-{slug}",
                        slug=slug,
                        name=prev_d.name if prev_d else sheet_p.stem,
                        moduleId=prev_d.moduleId if prev_d else "shared",
                        cols=grp.cols,
                        rows=grp.rows,
                        gridSource=grid_src,
                        uniqueBack=False,
                        sheetPath=sheet_rel,
                        sharedBackPath=None,
                        cellsDir=self.rel(cells_dir),
                        cellAspectRatio=meta["cellAspectRatio"],
                        nonBlankCells=len(cards),
                        totalCardCopies=len(cards),
                        cards=cards,
                    )
                    write_json(cells_dir / "index.json", entry.model_dump(mode="json"))
                    sliced_decks.append(entry)
                    decks_raw.append(entry.model_dump(mode="json"))

        for deck in selected_decks:
            rel_p = deck.faceSourceRelPath
            if not rel_p or rel_p in consumed or (src := self.safe_source(rel_p)) is None:
                continue
            sheet_rel = self.archive_cached(
                self._sheet_cache, rel_p, src, "assets/cards/sheets", deck.slug
            )
            w, h = fsu.read_image_size(src, self.warnings, rel_p)
            extra_assets.append(
                sc.IntakeLooseAssetEntry(
                    intakeAssetId=fsu.unique_id(f"sheet-{deck.slug}", used_ids),
                    name=deck.name,
                    moduleId=deck.moduleId,
                    category="card_sheet",
                    sourceRelPath=rel_p,
                    sha256=fsu.sha256_file(src),
                    width=w,
                    height=h,
                    ext=src.suffix.lower(),
                    materializedPath=sheet_rel,
                )
            )
            consumed.add(rel_p)
        return sliced_decks, consumed, extra_assets, decks_raw
