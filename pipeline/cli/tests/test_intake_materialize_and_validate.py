"""Tests for Stage 0 scope confirmation and deterministic materialization/slicing."""

from __future__ import annotations

import errno
import json
import os
import subprocess
import sys
from pathlib import Path

import pytest
from pdf_fixture import write_synthetic_pdf, write_synthetic_png
from PIL import Image, ImageDraw

from tgf_pipeline.intake.doc_extract import prepare_core_doc_inputs
from tgf_pipeline.intake.fallback_scanner import scan_raw_directory
from tgf_pipeline.intake.materialize import (
    compute_scope_hash,
    confirm_intake_scope,
    materialize_intake,
)
from tgf_pipeline.intake.tts_parser import normalize_mod_url_stem
from tgf_pipeline.intake.validator import (
    compute_file_sha256,
    lock_glossary,
    record_completeness,
    render_completeness_markdown,
    validate_intake,
)
from tgf_pipeline.main import cli_main
from tgf_pipeline.schemas.intake import (
    CompletenessItem,
    CompletenessReport,
    GlossaryEntry,
    GlossaryFile,
    IntakeManifest,
    IntakeState,
    LocalizedCatalog,
    LocalizedEntityEntry,
    LocalizedRuleSummary,
)


def _write_card_sheet_png(
    path: Path,
    cols: int,
    rows: int,
    *,
    cell_w: int = 300,
    cell_h: int = 420,
    blank_cells: set[tuple[int, int]] | None = None,
    seed_offset: int = 0,
) -> None:
    """Write a synthetic sprite sheet with visually distinct card cells."""
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", (cols * cell_w, rows * cell_h), color=(255, 255, 255))
    draw = ImageDraw.Draw(img)
    blanks = blank_cells or set()
    for row in range(rows):
        for col in range(cols):
            if (col, row) in blanks:
                continue
            x0, y0 = col * cell_w, row * cell_h
            x1, y1 = (col + 1) * cell_w, (row + 1) * cell_h
            idx = row * cols + col + seed_offset
            fill = (
                40 + (idx * 37) % 150,
                55 + (idx * 53) % 140,
                70 + (idx * 71) % 150,
            )
            draw.rectangle((x0, y0, x1 - 1, y1 - 1), fill=fill)
            draw.rectangle((x0 + 24, y0 + 24, x1 - 25, y1 - 25), fill=fill)
    try:
        img.save(path, format="PNG")
    finally:
        img.close()


def _build_workshop_fixture(source_dir: Path) -> None:
    """Create a rich synthetic workshop mod with base-campaign and exp-alpha modules."""
    pdf_dir = source_dir / "Mods" / "PDF"
    img_dir = source_dir / "Mods" / "Images"
    mdl_dir = source_dir / "Mods" / "Models"
    ab_dir = source_dir / "Mods" / "Assetbundles"
    ws_dir = source_dir / "Mods" / "Workshop"
    ws_dir.mkdir(parents=True, exist_ok=True)

    urls = {
        "rulebook": "https://cdn.example.invalid/stage0/core_rulebook.pdf",
        "override_pdf": "https://cdn.example.invalid/stage0/mystery_pamphlet.pdf",
        "journal": "https://cdn.example.invalid/stage0/exploration_journal.pdf",
        "exp_pdf": "https://cdn.example.invalid/stage0/exp_alpha_guide.pdf",
        "sheet_3x2": "https://cdn.example.invalid/stage0/action_3x2.png",
        "back_shared": "https://cdn.example.invalid/stage0/action_back.png",
        "sheet_unique": "https://cdn.example.invalid/stage0/terrain_2x2.png",
        "back_unique": "https://cdn.example.invalid/stage0/terrain_back_2x2.png",
        "single_face": "https://cdn.example.invalid/stage0/solo_card_1x1.png",
        "single_back": "https://cdn.example.invalid/stage0/solo_back_1x1.png",
        "flip_front": "https://cdn.example.invalid/stage0/relic_front.png",
        "flip_alt": "https://cdn.example.invalid/stage0/relic_alt.png",
        "exp_sheet": "https://cdn.example.invalid/stage0/exp_deck_2x2.png",
        "board_img": "https://cdn.example.invalid/stage0/main_board.png",
        "flex_img": "https://cdn.example.invalid/stage0/flex_table_ui.png",
        "model_obj": "https://cdn.example.invalid/stage0/hero_mesh.obj",
        "bundle_u3d": "https://cdn.example.invalid/stage0/terrain_prop.unity3d",
    }

    write_synthetic_pdf(
        pdf_dir / f"{normalize_mod_url_stem(urls['rulebook'])}.pdf",
        ["Core Rulebook: Setup, Action Points, and Scoring."],
    )
    write_synthetic_pdf(
        pdf_dir / f"{normalize_mod_url_stem(urls['override_pdf'])}.pdf",
        ["Pamphlet text without standard role keywords."],
    )
    write_synthetic_pdf(
        pdf_dir / f"{normalize_mod_url_stem(urls['journal'])}.pdf",
        ["" for _ in range(12)],
    )
    write_synthetic_pdf(
        pdf_dir / f"{normalize_mod_url_stem(urls['exp_pdf'])}.pdf",
        ["Exp Alpha Scenario Guide."],
    )

    _write_card_sheet_png(img_dir / f"{normalize_mod_url_stem(urls['sheet_3x2'])}.png", 3, 2)
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(urls['back_shared'])}.png",
        300,
        420,
        color=(30, 50, 90),
    )
    _write_card_sheet_png(
        img_dir / f"{normalize_mod_url_stem(urls['sheet_unique'])}.png",
        2,
        2,
        seed_offset=10,
    )
    _write_card_sheet_png(
        img_dir / f"{normalize_mod_url_stem(urls['back_unique'])}.png",
        2,
        2,
        seed_offset=30,
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(urls['single_face'])}.png",
        300,
        420,
        color=(120, 40, 40),
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(urls['single_back'])}.png",
        300,
        420,
        color=(40, 40, 120),
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(urls['flip_front'])}.png",
        300,
        420,
        color=(25, 130, 85),
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(urls['flip_alt'])}.png",
        300,
        420,
        color=(140, 85, 25),
    )
    _write_card_sheet_png(
        img_dir / f"{normalize_mod_url_stem(urls['exp_sheet'])}.png",
        2,
        2,
        seed_offset=50,
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(urls['board_img'])}.png",
        800,
        600,
        color=(60, 90, 60),
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(urls['flex_img'])}.png",
        128,
        128,
        color=(110, 110, 110),
    )

    mdl_dir.mkdir(parents=True, exist_ok=True)
    (mdl_dir / f"{normalize_mod_url_stem(urls['model_obj'])}.obj").write_text(
        "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n",
        encoding="utf-8",
    )
    ab_dir.mkdir(parents=True, exist_ok=True)
    (ab_dir / f"{normalize_mod_url_stem(urls['bundle_u3d'])}.unity3d").write_bytes(
        b"UnityFS\x00stage0mock"
    )

    payload = {
        "SaveName": "Synthetic Tabletop Module",
        "LuaScript": (
            "MAX_ROUNDS = 8\n"
            "function onLoad()\n  initBoard()\nend\n"
        ),
        "ObjectStates": [
            {
                "GUID": "pdf01",
                "Name": "Custom_PDF",
                "Nickname": "Core Rulebook",
                "CustomPDF": {"PDFUrl": urls["rulebook"]},
            },
            {
                "GUID": "pdf02",
                "Name": "Custom_PDF",
                "Nickname": "Mystery Pamphlet",
                "CustomPDF": {"PDFUrl": urls["override_pdf"]},
            },
            {
                "GUID": "brd01",
                "Name": "Custom_Board",
                "Nickname": "Main Board",
                "CustomImage": {"ImageURL": urls["board_img"]},
            },
            {
                "GUID": "mdl01",
                "Name": "Custom_Model",
                "Nickname": "Hero Miniature",
                "CustomMesh": {"MeshURL": urls["model_obj"]},
            },
            {
                "GUID": "ab01",
                "Name": "Custom_Assetbundle",
                "Nickname": "Legacy Terrain Prop",
                "CustomAssetbundle": {"AssetbundleURL": urls["bundle_u3d"]},
            },
            {
                "GUID": "l201",
                "Name": "HandTrigger",
                "Nickname": "Player 1 Hand",
            },
            {
                "GUID": "l202",
                "Name": "Custom_Tile",
                "Nickname": "Flex Table Control",
                "CustomImage": {"ImageURL": urls["flex_img"]},
            },
            {
                "GUID": "bag01",
                "Name": "Bag",
                "Nickname": "Base Campaign",
                "ContainedObjects": [
                    {
                        "GUID": "pdf03",
                        "Name": "Custom_PDF",
                        "Nickname": "Exploration Journal",
                        "CustomPDF": {"PDFUrl": urls["journal"]},
                    },
                    {
                        "GUID": "deck3x2",
                        "Name": "Deck",
                        "Nickname": "Action Deck",
                        "DeckIDs": [100, 100, 101, 104],
                        "CustomDeck": {
                            "1": {
                                "FaceURL": urls["sheet_3x2"],
                                "BackURL": urls["back_shared"],
                                "NumWidth": 3,
                                "NumHeight": 2,
                                "UniqueBack": False,
                            }
                        },
                        "ContainedObjects": [
                            {
                                "GUID": "c100a",
                                "Name": "Card",
                                "CardID": 100,
                                "Nickname": "Strike",
                                "Description": "Deal 2 damage",
                                "Tags": ["Attack"],
                            },
                            {
                                "GUID": "c100b",
                                "Name": "Card",
                                "CardID": 100,
                                "Nickname": "Strike",
                                "Description": "Deal 2 damage",
                                "Tags": ["Attack"],
                            },
                            {
                                "GUID": "c101",
                                "Name": "Card",
                                "CardID": 101,
                                "Nickname": "Guard",
                                "Description": "Gain 2 shield",
                            },
                            {
                                "GUID": "c104",
                                "Name": "Card",
                                "CardID": 104,
                                "Nickname": "Dash",
                                "Description": "Move 2 hexes",
                            },
                        ],
                    },
                    {
                        "GUID": "deck_uniq",
                        "Name": "Deck",
                        "Nickname": "Terrain Deck",
                        "DeckIDs": [200, 203],
                        "CustomDeck": {
                            "2": {
                                "FaceURL": urls["sheet_unique"],
                                "BackURL": urls["back_unique"],
                                "NumWidth": 2,
                                "NumHeight": 2,
                                "UniqueBack": True,
                            }
                        },
                        "ContainedObjects": [
                            {"GUID": "c200", "Name": "Card", "CardID": 200, "Nickname": "Forest"},
                            {"GUID": "c203", "Name": "Card", "CardID": 203, "Nickname": "Peak"},
                        ],
                    },
                    {
                        "GUID": "card1x1",
                        "Name": "CardCustom",
                        "CardID": 300,
                        "Nickname": "Solo Reference",
                        "Description": "Turn summary",
                        "CustomDeck": {
                            "3": {
                                "FaceURL": urls["single_face"],
                                "BackURL": urls["single_back"],
                                "NumWidth": 1,
                                "NumHeight": 1,
                                "UniqueBack": False,
                            }
                        },
                    },
                    {
                        "GUID": "flip_front",
                        "Name": "CardCustom",
                        "CardID": 400,
                        "Nickname": "Relic Dormant",
                        "Description": "Front effect",
                        "CustomDeck": {
                            "4": {
                                "FaceURL": urls["flip_front"],
                                "BackURL": urls["single_back"],
                                "NumWidth": 1,
                                "NumHeight": 1,
                                "UniqueBack": False,
                            }
                        },
                        "States": {
                            "2": {
                                "GUID": "flip_alt",
                                "Name": "CardCustom",
                                "CardID": 500,
                                "Nickname": "Relic Awakened",
                                "Description": "Flipped effect",
                                "CustomDeck": {
                                    "5": {
                                        "FaceURL": urls["flip_alt"],
                                        "BackURL": urls["single_back"],
                                        "NumWidth": 1,
                                        "NumHeight": 1,
                                        "UniqueBack": False,
                                    }
                                },
                            }
                        },
                    },
                ],
            },
            {
                "GUID": "bag02",
                "Name": "Bag",
                "Nickname": "Exp Alpha",
                "ContainedObjects": [
                    {
                        "GUID": "pdf04",
                        "Name": "Custom_PDF",
                        "Nickname": "Exp Alpha Guide",
                        "CustomPDF": {"PDFUrl": urls["exp_pdf"]},
                    },
                    {
                        "GUID": "deck_exp",
                        "Name": "Deck",
                        "Nickname": "Expansion Deck",
                        "DeckIDs": [600, 601],
                        "CustomDeck": {
                            "6": {
                                "FaceURL": urls["exp_sheet"],
                                "BackURL": urls["back_shared"],
                                "NumWidth": 2,
                                "NumHeight": 2,
                                "UniqueBack": False,
                            }
                        },
                        "ContainedObjects": [
                            {"GUID": "c600", "Name": "Card", "CardID": 600, "Nickname": "Rift"},
                            {"GUID": "c601", "Name": "Card", "CardID": 601, "Nickname": "Pulse"},
                        ],
                    },
                ],
            },
        ],
    }
    (ws_dir / "99100.json").write_text(json.dumps(payload, indent=2), encoding="utf-8")


def _snapshot_tree(root: Path) -> list[tuple[str, int]]:
    entries: list[tuple[str, int]] = []
    for item in sorted(root.rglob("*")):
        rel = item.relative_to(root).as_posix()
        size = item.stat().st_size if item.is_file() else -1
        entries.append((rel, size))
    return entries


def test_materialize_requires_confirmed_scope(tmp_path: Path) -> None:
    source_dir = tmp_path / "raw-mod"
    output_dir = tmp_path / "intake-out"
    _build_workshop_fixture(source_dir)
    scan_raw_directory(source_dir, output_dir)

    with pytest.raises(ValueError, match="scope"):
        materialize_intake(output_dir)


def test_materialize_filters_modules_slices_exact_grids_unique_back_1x1_and_states(
    tmp_path: Path,
) -> None:
    source_dir = tmp_path / "raw-mod"
    output_dir = tmp_path / "intake-out"
    _build_workshop_fixture(source_dir)
    before_source = _snapshot_tree(source_dir)

    report, _ = scan_raw_directory(source_dir, output_dir)
    pamphlet_doc = next(d for d in report.documents if d.title == "Mystery Pamphlet")
    assert pamphlet_doc.role == "unknown"

    confirmed = confirm_intake_scope(
        output_dir,
        modules=["shared", "base-campaign"],
        doc_role_overrides={pamphlet_doc.docId: "quickstart"},
        allow_web_search=False,
    )
    assert confirmed.scopeConfirmed is True
    assert confirmed.selectedModules == ["shared", "base-campaign"]
    assert confirmed.documentRoles[pamphlet_doc.docId] == "quickstart"
    assert confirmed.scopeHash == compute_scope_hash(
        confirmed.selectedModules, confirmed.documentRoles
    )
    assert confirmed.materializedScopeHash is None

    manifest = materialize_intake(output_dir, copy_mode="hardlink")

    # Source directory remains untouched
    assert _snapshot_tree(source_dir) == before_source

    # Manifest persisted & validates cleanly
    manifest_file = output_dir / "intake-manifest.json"
    assert manifest_file.is_file()
    assert IntakeManifest.model_validate_json(manifest_file.read_text(encoding="utf-8")) == manifest
    assert manifest.requestedCopyMode == "hardlink"
    assert manifest.effectiveCopyMode == "hardlink"
    assert manifest.scopeHash == confirmed.scopeHash

    # exp-alpha excluded from manifest and output directory
    all_docs = manifest.coreDocuments + manifest.narrativeDocuments
    assert all(d.moduleId != "exp-alpha" for d in all_docs)
    assert all(d.title != "Exp Alpha Guide" for d in all_docs)
    assert all(dk.moduleId != "exp-alpha" for dk in manifest.slicedDecks)
    assert all(dk.name != "Expansion Deck" for dk in manifest.slicedDecks)
    assert not any("expansion-deck" in p.as_posix() for p in output_dir.rglob("*"))
    assert not any("exp-alpha" in p.as_posix() for p in output_dir.rglob("*"))

    # PDFs split into rulebook/core/ and rulebook/narrative/ (including overridden role)
    core_titles = {d.title: d for d in manifest.coreDocuments}
    narrative_titles = {d.title: d for d in manifest.narrativeDocuments}
    assert set(core_titles) == {"Core Rulebook", "Mystery Pamphlet"}
    assert core_titles["Mystery Pamphlet"].role == "quickstart"
    assert set(narrative_titles) == {"Exploration Journal"}
    for doc in manifest.coreDocuments:
        assert doc.materializedPath is not None
        assert doc.materializedPath.startswith("rulebook/core/")
        assert (output_dir / doc.materializedPath).is_file()
    for doc in manifest.narrativeDocuments:
        assert doc.materializedPath is not None
        assert doc.materializedPath.startswith("rulebook/narrative/")
        assert (output_dir / doc.materializedPath).is_file()

    # 3x2 deck sliced accurately by CardID with copyCount=2 preserved without overwrite
    action_deck = next(d for d in manifest.slicedDecks if d.name == "Action Deck")
    assert action_deck.cols == 3 and action_deck.rows == 2
    assert action_deck.gridSource == "tts_manifest"
    assert action_deck.uniqueBack is False
    assert action_deck.sharedBackPath is not None
    assert action_deck.sharedBackPath.startswith("assets/cards/backs/")
    assert (output_dir / action_deck.sharedBackPath).is_file()
    assert action_deck.nonBlankCells == 3
    assert action_deck.totalCardCopies == 4
    action_cards = {c.cardId: c for c in action_deck.cards}
    assert set(action_cards) == {100, 101, 104}
    assert action_cards[100].copyCount == 2
    assert action_cards[100].backPath == action_deck.sharedBackPath
    for card in action_deck.cards:
        face_file = output_dir / card.facePath
        assert face_file.is_file()
        assert not face_file.is_symlink()
        with Image.open(face_file) as im:
            assert im.size == (300, 420)
    action_index = output_dir / action_deck.cellsDir / "index.json"
    assert action_index.is_file()
    index_data = json.loads(action_index.read_text(encoding="utf-8"))
    assert index_data["deckId"] == action_deck.deckId
    assert len(index_data["cards"]) == 3

    # UniqueBack=True deck slices distinct per-card back PNGs bound to each card
    terrain_deck = next(d for d in manifest.slicedDecks if d.name == "Terrain Deck")
    assert terrain_deck.uniqueBack is True
    assert terrain_deck.sharedBackPath is None
    terrain_cards = {c.cardId: c for c in terrain_deck.cards}
    assert set(terrain_cards) == {200, 203}
    back_200 = output_dir / str(terrain_cards[200].backPath)
    back_203 = output_dir / str(terrain_cards[203].backPath)
    assert back_200.is_file() and back_203.is_file()
    assert back_200 != back_203
    assert back_200.read_bytes() != back_203.read_bytes()
    with Image.open(back_200) as im:
        assert im.size == (300, 420)

    # 1x1 solo card preserved losslessly
    solo_deck = next(
        d for d in manifest.slicedDecks if any(c.cardId == 300 for c in d.cards)
    )
    assert solo_deck.cols == 1 and solo_deck.rows == 1
    solo_card = solo_deck.cards[0]
    solo_face = output_dir / solo_card.facePath
    assert solo_face.is_file()
    with Image.open(solo_face) as im:
        assert im.size == (300, 420)
        assert im.getpixel((10, 10)) == (120, 40, 40)

    # States flip card has both front (400) and flipped (500) faces materialized
    all_sliced_cards = {c.cardId: c for d in manifest.slicedDecks for c in d.cards}
    assert 400 in all_sliced_cards and 500 in all_sliced_cards
    assert all_sliced_cards[400].stateIndex == 1
    assert all_sliced_cards[500].stateIndex == 2
    assert (output_dir / all_sliced_cards[400].facePath).is_file()
    assert (output_dir / all_sliced_cards[500].facePath).is_file()

    # Components, unsupported-3d, models-3d, boards, and lua-hints materialized
    decks_raw = output_dir / "components" / "decks-raw.json"
    lua_hints = output_dir / "components" / "lua-hints.txt"
    assert decks_raw.is_file()
    assert lua_hints.is_file()
    assert "components/decks-raw.json" in manifest.componentFiles
    assert "components/lua-hints.txt" in manifest.componentFiles
    assert "onLoad" in lua_hints.read_text(encoding="utf-8")

    assert len(manifest.unsupported3dFiles) == 1
    assert manifest.unsupported3dFiles[0].startswith("assets/unsupported-3d/")
    assert (output_dir / manifest.unsupported3dFiles[0]).is_file()

    # Never create symlinks anywhere inside output_dir
    assert not any(p.is_symlink() for p in output_dir.rglob("*"))

    # IntakeState updated with materializedScopeHash and copyMode
    updated_state = IntakeState.model_validate_json(
        (output_dir / "meta" / "intake-state.json").read_text(encoding="utf-8")
    )
    assert updated_state.materializedScopeHash == confirmed.scopeHash
    assert updated_state.copyMode == "hardlink"

    # Re-confirming scope with different modules preserves old materializedScopeHash (drift check)
    drifted = confirm_intake_scope(output_dir, modules=["all"])
    assert "exp-alpha" in drifted.selectedModules
    assert drifted.scopeHash != confirmed.scopeHash
    assert drifted.materializedScopeHash == confirmed.scopeHash


def test_materialize_hardlink_falls_back_to_copy_on_exdev(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source_dir = tmp_path / "raw-mod"
    output_dir = tmp_path / "intake-exdev-out"
    _build_workshop_fixture(source_dir)
    scan_raw_directory(source_dir, output_dir)
    confirm_intake_scope(output_dir, modules=["shared", "base-campaign"])

    def _raise_exdev(_src: object, _dst: object) -> None:
        raise OSError(errno.EXDEV, "Invalid cross-device link")

    monkeypatch.setattr(os, "link", _raise_exdev)

    manifest = materialize_intake(output_dir, copy_mode="hardlink")
    assert manifest.requestedCopyMode == "hardlink"
    assert manifest.effectiveCopyMode == "copy"
    assert any("copy" in w.lower() or "hardlink" in w.lower() for w in manifest.warnings)

    # Verify materialized binary integrity matches source bytes
    core_doc = next(d for d in manifest.coreDocuments if d.title == "Core Rulebook")
    assert core_doc.materializedPath is not None
    src_pdf = source_dir / core_doc.sourceRelPath
    dst_pdf = output_dir / core_doc.materializedPath
    assert dst_pdf.read_bytes() == src_pdf.read_bytes()

    state = IntakeState.model_validate_json(
        (output_dir / "meta" / "intake-state.json").read_text(encoding="utf-8")
    )
    assert state.copyMode == "copy"


def test_materialize_fallback_dir_respects_sheet_grid_and_skip_slice(tmp_path: Path) -> None:
    source_dir = tmp_path / "fallback-raw"
    output_dir = tmp_path / "fallback-out"

    write_synthetic_pdf(
        source_dir / "docs" / "Core_Rulebook.pdf",
        ["Core Rulebook: setup and turn actions."],
    )
    _write_card_sheet_png(source_dir / "cards" / "deck_a.png", 3, 2, seed_offset=0)
    _write_card_sheet_png(
        source_dir / "cards" / "deck_b.png",
        3,
        2,
        blank_cells={(2, 1)},
        seed_offset=12,
    )
    (source_dir / "tables").mkdir(parents=True, exist_ok=True)
    (source_dir / "tables" / "items.csv").write_text("id,name\n1,Potion\n", encoding="utf-8")

    scan_raw_directory(source_dir, output_dir)
    confirm_intake_scope(output_dir, modules=["all"])

    manifest = materialize_intake(output_dir, copy_mode="copy", sheet_grid=(3, 2))
    assert manifest.sourceKind == "fallback_dir"
    assert len(manifest.slicedDecks) == 2
    assert all(d.gridSource == "explicit" for d in manifest.slicedDecks)
    assert sum(d.nonBlankCells for d in manifest.slicedDecks) == 11
    assert any(p.startswith("components/") and p.endswith(".csv") for p in manifest.componentFiles)

    # Inferred grid (sheet_grid=None) also slices accurately
    manifest_inferred = materialize_intake(output_dir, copy_mode="copy")
    assert len(manifest_inferred.slicedDecks) == 2
    assert all(d.gridSource == "inferred" for d in manifest_inferred.slicedDecks)
    assert sum(d.nonBlankCells for d in manifest_inferred.slicedDecks) == 11

    # Re-materialize with skip_slice=True -> no sliced decks, sheets still archived
    manifest_skipped = materialize_intake(output_dir, copy_mode="copy", skip_slice=True)
    assert manifest_skipped.slicedDecks == []
    assert any(a.category == "card_sheet" for a in manifest_skipped.assets)


def test_confirm_scope_validation_and_order_independent_hash(tmp_path: Path) -> None:
    source_dir = tmp_path / "raw-mod"
    output_dir = tmp_path / "intake-val-out"
    _build_workshop_fixture(source_dir)
    report, _ = scan_raw_directory(source_dir, output_dir)
    first_doc = report.documents[0].docId

    # Order-independent canonical scope hash
    h1 = compute_scope_hash(
        ["base-campaign", "shared"], {"b": "appendix", "a": "core_rulebook"}
    )
    h2 = compute_scope_hash(
        ["shared", "base-campaign", "shared"], {"a": "core_rulebook", "b": "appendix"}
    )
    assert h1 == h2 and h1.startswith("sha256:")

    with pytest.raises(ValueError, match="At least one module"):
        confirm_intake_scope(output_dir, modules=[])
    with pytest.raises(ValueError, match="Unknown module"):
        confirm_intake_scope(output_dir, modules=["nonexistent-mod"])
    with pytest.raises(ValueError, match="Unknown document"):
        confirm_intake_scope(
            output_dir,
            modules=["all"],
            doc_role_overrides={"missing-doc": "faq_errata"},
        )
    with pytest.raises(ValueError, match="Invalid PDF role"):
        confirm_intake_scope(
            output_dir,
            modules=["all"],
            doc_role_overrides={first_doc: "not_a_role"},  # type: ignore[dict-item]
        )

    confirmed = confirm_intake_scope(output_dir, modules=["all"], allow_web_search=True)
    assert set(confirmed.selectedModules) == {"shared", "base-campaign", "exp-alpha"}
    assert confirmed.allowWebSearch is True

    with pytest.raises(ValueError, match="Unsupported copy_mode"):
        materialize_intake(output_dir, copy_mode="symlink")  # type: ignore[arg-type]


def test_materialize_rejects_parent_traversal_in_tampered_scan_report(tmp_path: Path) -> None:
    outside_secret = tmp_path / "outside_secret.png"
    write_synthetic_png(outside_secret, 128, 128, color=(220, 20, 20))

    source_dir = tmp_path / "fallback-raw"
    output_dir = tmp_path / "intake-traversal-out"
    write_synthetic_pdf(source_dir / "Core_Rulebook.pdf", ["Core Rulebook setup rules."])
    write_synthetic_png(source_dir / "board.png", 256, 256, color=(40, 80, 120))

    scan_raw_directory(source_dir, output_dir)
    confirm_intake_scope(output_dir, modules=["all"])

    # Tamper meta/intake-scan.json with a relative parent traversal path escaping source_dir
    scan_file = output_dir / "meta" / "intake-scan.json"
    scan_data = json.loads(scan_file.read_text(encoding="utf-8"))
    scan_data["looseAssets"][0]["sourceRelPath"] = "../outside_secret.png"
    scan_file.write_text(json.dumps(scan_data, indent=2), encoding="utf-8")

    manifest = materialize_intake(output_dir, copy_mode="copy")
    assert manifest.assets == []
    assert any("../outside_secret.png" in w for w in manifest.warnings)
    assert not any(
        p.is_file() and p.read_bytes() == outside_secret.read_bytes()
        for p in output_dir.rglob("*")
    )


def test_materialize_fallback_explicit_grid_override_does_not_reuse_stale_card_ids(
    tmp_path: Path,
) -> None:
    source_dir = tmp_path / "fallback-grid-override"
    output_dir = tmp_path / "intake-grid-override-out"
    write_synthetic_pdf(source_dir / "Core_Rulebook.pdf", ["Core Rulebook rules."])
    # Two identical 900x840 sheets -> auto scan infers 3x2 (cardIds 100..105 / 200..205)
    _write_card_sheet_png(source_dir / "cards" / "sheet_a.png", 3, 2, seed_offset=0)
    _write_card_sheet_png(source_dir / "cards" / "sheet_b.png", 3, 2, seed_offset=10)

    scan_report, _ = scan_raw_directory(source_dir, output_dir)
    assert len(scan_report.decks) == 2
    assert all(d.numWidth == 3 and d.numHeight == 2 for d in scan_report.decks)
    assert all(c.cardId is not None for d in scan_report.decks for c in d.cards)

    confirm_intake_scope(output_dir, modules=["all"])

    # Override with a different grid (2x2) -> must NOT reuse stale 3x2 cardIds
    manifest = materialize_intake(output_dir, copy_mode="copy", sheet_grid=(2, 2))
    assert len(manifest.slicedDecks) == 2
    for deck in manifest.slicedDecks:
        assert (deck.cols, deck.rows) == (2, 2)
        assert deck.gridSource == "explicit"
        assert deck.nonBlankCells == 4
        assert all(c.cardId is None for c in deck.cards)


def _prepare_materialized_intake(tmp_path: Path) -> tuple[Path, IntakeManifest]:
    source_dir = tmp_path / "raw-mod"
    output_dir = tmp_path / "intake-out"
    _build_workshop_fixture(source_dir)
    scan_raw_directory(source_dir, output_dir)
    confirm_intake_scope(output_dir, modules=["shared", "base-campaign"])
    manifest = materialize_intake(output_dir, copy_mode="copy")
    return output_dir, manifest


def _write_json_model(path: Path, model: object) -> None:
    payload = model.model_dump(mode="json")  # type: ignore[attr-defined]
    path.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")


def _write_glossary(output_dir: Path, *, source_name: str) -> None:
    glossary = GlossaryFile(
        sourceName=source_name,
        entries=[
            GlossaryEntry(
                canonicalEn="Action Point",
                zh="行动点",
                category="resource",
                aliasesEn=["AP"],
                allowEnglishInZh=False,
                locked=False,
            ),
            GlossaryEntry(
                canonicalEn="Strike",
                zh="重击",
                category="action",
                aliasesEn=["Power Strike"],
                allowEnglishInZh=False,
                locked=False,
            ),
            GlossaryEntry(
                canonicalEn="HP",
                zh="生命值",
                category="stat",
                allowEnglishInZh=True,
                locked=False,
            ),
        ],
    )
    _write_json_model(output_dir / "glossary.json", glossary)


def _write_catalog(
    output_dir: Path,
    manifest: IntakeManifest,
    glossary_hash: str,
    *,
    asset_id: str | None = None,
    rules_text_zh: str = "消耗1点行动点造成2点伤害，恢复2点HP。",
    summary_zh: str = "玩家每回合分配行动点执行重击或防御，查看MAP图例规划路线。",
) -> None:
    first_card = manifest.slicedDecks[0].cards[0]
    chosen_id = asset_id or first_card.intakeAssetId
    catalog = LocalizedCatalog(
        sourceName=manifest.sourceName,
        glossaryHash=glossary_hash,
        ruleSummaries=[
            LocalizedRuleSummary(
                sectionId="turn-flow",
                titleZh="回合流程",
                summaryZh=summary_zh,
                sourceDocId=manifest.coreDocuments[0].docId if manifest.coreDocuments else None,
            )
        ],
        entities=[
            LocalizedEntityEntry(
                intakeAssetId=chosen_id,
                deckId=manifest.slicedDecks[0].deckId,
                nameEn="Strike",
                nameZh="重击",
                entityType="action_card",
                rulesTextZh=rules_text_zh,
                stats={"damage": 2},
                copyCount=first_card.copyCount,
            )
        ],
        narrativeIndexNotes=["探索日志按场景编号延迟查阅。"],
    )
    _write_json_model(output_dir / "localized-catalog.json", catalog)


def test_completeness_blocks_unwaived_l0_and_allows_explicit_waiver(tmp_path: Path) -> None:
    output_dir, manifest = _prepare_materialized_intake(tmp_path)
    report = CompletenessReport(
        sourceName=manifest.sourceName,
        summary="发现 1 项核心数值卡缺失与 1 项 3D 模型降级。",
        items=[
            CompletenessItem(
                itemId="L0-01",
                level="L0",
                category="card_deck",
                expected="12 张核心事件卡",
                actual="11 张核心事件卡",
                status="missing",
                notes="缺少编号 12 事件卡正面图",
            ),
            CompletenessItem(
                itemId="L0-02",
                level="L0",
                category="rulebook",
                expected="核心规则书",
                actual="核心规则书（文本层完整）",
                status="present",
            ),
            CompletenessItem(
                itemId="L1-01",
                level="L1",
                category="model_3d",
                expected="地形模型",
                actual="legacy .unity3d（可降级为 2D 指示物）",
                status="degraded",
            ),
        ],
    )
    _write_json_model(output_dir / "completeness-report.json", report)
    _write_glossary(output_dir, source_name=manifest.sourceName)
    lock_result = lock_glossary(output_dir)
    _write_catalog(output_dir, manifest, lock_result["glossaryHash"])

    # Without waiver -> completeness-report.md rendered, unwaivedL0Count == 1, validate blocked
    rec_blocked = record_completeness(output_dir)
    md_path = output_dir / "completeness-report.md"
    assert md_path.is_file()
    md_text = md_path.read_text(encoding="utf-8")
    assert "L0-01" in md_text and "L1-01" in md_text
    assert rec_blocked["unwaivedL0Count"] == 1
    assert rec_blocked["blocked"] is True

    res_blocked = validate_intake(output_dir)
    assert res_blocked["passed"] is False
    assert any("L0-01" in err for err in res_blocked["errors"])

    # Invalid waivers rejected
    with pytest.raises(ValueError, match="L0"):
        record_completeness(output_dir, waive_l0=[("L1-01", "非 L0 项不应豁免")])
    with pytest.raises(ValueError, match="理由"):
        record_completeness(output_dir, waive_l0=[("L0-01", "   ")])

    # Explicit L0 waiver clears blocker and records warning
    rec_waived = record_completeness(
        output_dir, waive_l0=[("L0-01", "规则附录已完整覆盖数值")]
    )
    assert rec_waived["unwaivedL0Count"] == 0
    assert rec_waived["waivedL0Count"] == 1
    assert rec_waived["blocked"] is False
    assert "规则附录已完整覆盖数值" in md_path.read_text(encoding="utf-8")

    state = IntakeState.model_validate_json(
        (output_dir / "meta" / "intake-state.json").read_text(encoding="utf-8")
    )
    assert state.completenessRecorded is True
    assert len(state.waivedL0) == 1
    assert state.waivedL0[0].itemId == "L0-01"
    assert render_completeness_markdown(report, state.waivedL0).startswith("# ")

    res_passed = validate_intake(output_dir)
    assert res_passed["passed"] is True
    assert res_passed["errors"] == []
    assert any("L0-01" in w and "规则附录已完整覆盖数值" in w for w in res_passed["warnings"])


def test_validate_blocks_stale_scope_or_tampered_glossary_hash(tmp_path: Path) -> None:
    output_dir, manifest = _prepare_materialized_intake(tmp_path)
    report = CompletenessReport(
        sourceName=manifest.sourceName,
        summary="核心配件完整。",
        items=[
            CompletenessItem(
                itemId="L0-01",
                level="L0",
                category="rulebook",
                expected="核心规则书",
                actual="核心规则书",
                status="present",
            )
        ],
    )
    _write_json_model(output_dir / "completeness-report.json", report)
    record_completeness(output_dir)

    _write_glossary(output_dir, source_name=manifest.sourceName)
    lock_res = lock_glossary(output_dir)
    glossary_path = output_dir / "glossary.json"
    assert lock_res["glossaryLocked"] is True
    assert lock_res["glossaryHash"] == compute_file_sha256(glossary_path)

    # Verify CRLF -> LF hash normalization equivalence
    crlf_copy = tmp_path / "glossary_crlf.json"
    crlf_copy.write_bytes(glossary_path.read_bytes().replace(b"\n", b"\r\n"))
    assert compute_file_sha256(crlf_copy) == lock_res["glossaryHash"]

    _write_catalog(output_dir, manifest, lock_res["glossaryHash"])
    assert validate_intake(output_dir)["passed"] is True

    # Tamper glossary.json after lock -> glossaryHash drift error with repair command
    tampered = json.loads(glossary_path.read_text(encoding="utf-8"))
    tampered["entries"][0]["zh"] = "操作点数"
    glossary_path.write_text(
        json.dumps(tampered, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )

    res_tampered = validate_intake(output_dir)
    assert res_tampered["passed"] is False
    assert any(
        "glossaryHash" in err and "intake-lock-glossary" in err
        for err in res_tampered["errors"]
    )

    # Re-lock glossary and refresh catalog glossaryHash -> passes again
    relocked = lock_glossary(output_dir)
    _write_catalog(output_dir, manifest, relocked["glossaryHash"])
    assert validate_intake(output_dir)["passed"] is True

    # Re-confirm scope changing modules without re-running materialize -> stale scopeHash error
    confirm_intake_scope(output_dir, modules=["all"])
    res_stale = validate_intake(output_dir)
    assert res_stale["passed"] is False
    assert any(
        "scopeHash" in err and "intake-materialize" in err
        for err in res_stale["errors"]
    )


def test_validate_checks_entity_provenance_and_untranslated_locked_terms(tmp_path: Path) -> None:
    output_dir, manifest = _prepare_materialized_intake(tmp_path)
    report = CompletenessReport(
        sourceName=manifest.sourceName,
        summary="核心配件完整。",
        items=[
            CompletenessItem(
                itemId="L0-01",
                level="L0",
                category="rulebook",
                expected="核心规则书",
                actual="核心规则书",
                status="present",
            )
        ],
    )
    _write_json_model(output_dir / "completeness-report.json", report)
    record_completeness(output_dir)
    _write_glossary(output_dir, source_name=manifest.sourceName)
    lock_res = lock_glossary(output_dir)
    g_hash = lock_res["glossaryHash"]

    # Missing intakeAssetId provenance -> error
    _write_catalog(output_dir, manifest, g_hash, asset_id="nonexistent-card-999")
    res_missing_id = validate_intake(output_dir)
    assert res_missing_id["passed"] is False
    assert any("nonexistent-card-999" in err for err in res_missing_id["errors"])

    # Untranslated locked English canonical term & alias embedded in Chinese text -> error
    _write_catalog(
        output_dir,
        manifest,
        g_hash,
        rules_text_zh="消耗1点Action Point并立即执行Strike。",
        summary_zh="每回合恢复2点AP并检查路线。",
    )
    res_untranslated = validate_intake(output_dir)
    assert res_untranslated["passed"] is False
    joined_errors = "\n".join(res_untranslated["errors"])
    assert "Action Point" in joined_errors
    assert "Strike" in joined_errors
    assert "AP" in joined_errors

    # Fully compliant catalog (HP allowed via allowEnglishInZh=True, MAP does not false-match AP)
    _write_catalog(output_dir, manifest, g_hash)
    res_ok = validate_intake(output_dir)
    assert res_ok["passed"] is True
    assert res_ok["errors"] == []
    assert res_ok["summary"]["localizedEntityCount"] == 1
    assert res_ok["summary"]["unwaivedL0Count"] == 0


def _run_cli_json(
    capsys: pytest.CaptureFixture[str], argv: list[str]
) -> tuple[int, dict[str, object]]:
    rc = cli_main([*argv, "--json"])
    captured = capsys.readouterr()
    raw = captured.out.strip() or captured.err.strip()
    return rc, json.loads(raw)


def test_cli_intake_full_lifecycle_and_rejects_symlink(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir = tmp_path / "raw-mod"
    output_dir = tmp_path / "external-intake-out"
    _build_workshop_fixture(source_dir)

    rc_scan, scan_data = _run_cli_json(
        capsys,
        ["intake-scan", "--source", str(source_dir), "--output", str(output_dir)],
    )
    assert rc_scan == 0
    assert scan_data["sourceKind"] == "workshop_mod"
    docs = scan_data["documents"]
    assert isinstance(docs, list)
    pamphlet_doc = next(d for d in docs if d["title"] == "Mystery Pamphlet")

    rc_scope, scope_data = _run_cli_json(
        capsys,
        [
            "intake-confirm-scope",
            "--output",
            str(output_dir),
            "--modules",
            "shared,base-campaign",
            "--doc-role",
            f"{pamphlet_doc['docId']}=quickstart",
        ],
    )
    assert rc_scope == 0
    assert scope_data["scopeConfirmed"] is True
    assert scope_data["selectedModules"] == ["shared", "base-campaign"]
    assert scope_data["documentRoles"][pamphlet_doc["docId"]] == "quickstart"

    rc_symlink = cli_main(
        [
            "intake-materialize",
            "--output",
            str(output_dir),
            "--copy-mode",
            "symlink",
            "--json",
        ]
    )
    capsys.readouterr()
    assert rc_symlink != 0

    rc_mat, mat_data = _run_cli_json(
        capsys,
        [
            "intake-materialize",
            "--output",
            str(output_dir),
            "--copy-mode",
            "copy",
        ],
    )
    assert rc_mat == 0
    assert mat_data["effectiveCopyMode"] == "copy"
    manifest = IntakeManifest.model_validate_json(
        (output_dir / "intake-manifest.json").read_text(encoding="utf-8")
    )

    report = CompletenessReport(
        sourceName=manifest.sourceName,
        summary="发现 1 项核心数值卡缺失。",
        items=[
            CompletenessItem(
                itemId="L0-01",
                level="L0",
                category="card_deck",
                expected="12 张核心事件卡",
                actual="11 张核心事件卡",
                status="missing",
            )
        ],
    )
    _write_json_model(output_dir / "completeness-report.json", report)
    _write_glossary(output_dir, source_name=manifest.sourceName)

    rc_comp_blocked, comp_blocked = _run_cli_json(
        capsys,
        ["intake-record-completeness", "--output", str(output_dir)],
    )
    assert rc_comp_blocked == 1
    assert comp_blocked["blocked"] is True
    assert comp_blocked["unwaivedL0Count"] == 1

    rc_comp, comp_data = _run_cli_json(
        capsys,
        [
            "intake-record-completeness",
            "--output",
            str(output_dir),
            "--waive-l0",
            "L0-01=规则附录已完整覆盖数值",
        ],
    )
    assert rc_comp == 0
    assert comp_data["completenessRecorded"] is True
    assert comp_data["waivedL0Count"] == 1
    assert comp_data["blocked"] is False

    rc_lock, lock_data = _run_cli_json(
        capsys,
        ["intake-lock-glossary", "--output", str(output_dir)],
    )
    assert rc_lock == 0
    assert lock_data["glossaryLocked"] is True
    glossary_hash = str(lock_data["glossaryHash"])
    _write_catalog(output_dir, manifest, glossary_hash)

    rc_val, val_data = _run_cli_json(
        capsys,
        ["intake-validate", "--output", str(output_dir)],
    )
    assert rc_val == 0
    assert val_data["passed"] is True
    assert val_data["errors"] == []

    # Tamper glossary after lock -> intake-validate emits JSON to stdout and returns 1
    glossary_path = output_dir / "glossary.json"
    tampered = json.loads(glossary_path.read_text(encoding="utf-8"))
    tampered["entries"][0]["zh"] = "操作点数"
    glossary_path.write_text(
        json.dumps(tampered, indent=2, ensure_ascii=False) + "\n", encoding="utf-8"
    )
    rc_fail = cli_main(["intake-validate", "--output", str(output_dir), "--json"])
    captured_fail = capsys.readouterr()
    assert rc_fail == 1
    fail_data = json.loads(captured_fail.out)
    assert fail_data["passed"] is False
    assert any("glossaryHash" in err for err in fail_data["errors"])

    # intake-scan without --output resolves <repo_root>/inputs/<slug>
    fake_repo = tmp_path / "fake-repo"
    fake_repo.mkdir()
    (fake_repo / "pnpm-workspace.yaml").write_text("packages: []\n", encoding="utf-8")
    (fake_repo / "AGENTS.md").write_text("# Fake Repo\n", encoding="utf-8")
    rc_default_out, default_scan = _run_cli_json(
        capsys,
        ["intake-scan", "--repo-root", str(fake_repo), "--source", str(source_dir)],
    )
    assert rc_default_out == 0
    expected_out = (fake_repo / "inputs" / "raw-mod").resolve()
    assert Path(str(default_scan["outputDir"])).resolve() == expected_out
    assert (expected_out / "meta" / "intake-scan.json").is_file()


def test_doc_extract_text_cache_scanned_render_and_cli(tmp_path: Path) -> None:
    out_dir = tmp_path / "intake-docs"
    (out_dir / "rulebook" / "core").mkdir(parents=True, exist_ok=True)
    text_pdf = out_dir / "rulebook" / "core" / "doc-text.pdf"
    scan_pdf = out_dir / "rulebook" / "core" / "doc-scan.pdf"
    write_synthetic_pdf(text_pdf, ["Page One Rules: Setup.", "Page Two Rules: Scoring."])
    write_synthetic_pdf(scan_pdf, ["", "", "", ""])

    manifest = {
        "schemaVersion": 1,
        "sourceKind": "fallback_dir",
        "sourceName": "sample-docs",
        "selectedModules": ["core"],
        "scopeHash": "sha256:abc",
        "coreDocuments": [
            {
                "docId": "doc-text",
                "title": "Text Rules",
                "materializedPath": "rulebook/core/doc-text.pdf",
                "pageCount": 2,
            },
            {
                "docId": "doc-scan",
                "title": "Scanned Guide",
                "materializedPath": "rulebook/core/doc-scan.pdf",
                "pageCount": 4,
            },
            {
                "docId": "doc-missing",
                "title": "Not On Disk",
                "materializedPath": "rulebook/core/missing.pdf",
                "pageCount": 1,
            },
        ],
    }
    (out_dir / "intake-manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    # Default render_mode="hybrid" renders ALL pages losslessly alongside extracted text
    full_run = prepare_core_doc_inputs(out_dir, large_pdf_bytes=100)
    assert full_run["doc-text"]["mode"] == "hybrid"
    assert full_run["doc-text"]["renderMode"] == "hybrid"
    assert full_run["doc-text"]["docGroup"] == "core"
    assert full_run["doc-text"]["pageCount"] == 2
    assert full_run["doc-text"]["renderedPages"] == 2
    assert full_run["doc-text"]["truncated"] is False
    assert len(full_run["doc-text"]["imagePaths"]) == 2
    assert len(full_run["doc-text"]["pageDiagnostics"]) == 2
    assert full_run["doc-text"]["qualitySummary"]["totalPages"] == 2

    assert full_run["doc-scan"]["mode"] == "rendered_pages"
    assert full_run["doc-scan"]["pageCount"] == 4
    assert full_run["doc-scan"]["renderedPages"] == 4
    assert full_run["doc-scan"]["truncated"] is False
    assert len(full_run["doc-scan"]["imagePaths"]) == 4
    assert len(full_run["doc-scan"]["pageImages"]) == 4
    assert all(entry["tiled"] is False for entry in full_run["doc-scan"]["pageImages"])
    assert full_run["doc-scan"]["qualitySummary"]["emptyTextPages"] == [1, 2, 3, 4]

    # Explicit max_render_pages=2 cap works and invalidates cache cleanly
    first = prepare_core_doc_inputs(out_dir, max_render_pages=2, large_pdf_bytes=100)
    assert first["doc-text"]["mode"] == "hybrid"
    assert first["doc-text"]["cached"] is False
    assert first["doc-text"]["oversized"] is True
    assert first["doc-text"]["pageCount"] == 2
    assert first["doc-text"]["charCount"] > 10
    txt_file = out_dir / first["doc-text"]["textPath"]
    assert txt_file.is_file()
    txt_body = txt_file.read_text(encoding="utf-8")
    assert "=== Page 1/2 ===" in txt_body and "Setup" in txt_body
    assert "=== Page 2/2 ===" in txt_body and "Scoring" in txt_body
    for rel_png in first["doc-text"]["imagePaths"]:
        assert (out_dir / rel_png).is_file()

    assert first["doc-scan"]["mode"] == "rendered_pages"
    assert first["doc-scan"]["cached"] is False
    assert first["doc-scan"]["pageCount"] == 4
    assert first["doc-scan"]["renderedPages"] == 2
    assert first["doc-scan"]["truncated"] is True
    assert len(first["doc-scan"]["imagePaths"]) == 2
    for rel_png in first["doc-scan"]["imagePaths"]:
        assert (out_dir / rel_png).is_file()

    assert first["doc-missing"]["mode"] == "missing"

    # Second run reuses cache
    second = prepare_core_doc_inputs(out_dir, max_render_pages=2, large_pdf_bytes=100)
    assert second["doc-text"]["cached"] is True
    assert second["doc-scan"]["cached"] is True

    # Switching render_mode to scanned_only invalidates cache and emits text-only mode
    scanned_only = prepare_core_doc_inputs(
        out_dir, max_render_pages=2, large_pdf_bytes=100, render_mode="scanned_only"
    )
    assert scanned_only["doc-text"]["cached"] is False
    assert scanned_only["doc-text"]["mode"] == "text"
    assert scanned_only["doc-text"]["imagePaths"] == []
    assert scanned_only["doc-scan"]["mode"] == "rendered_pages"

    # Restore hybrid cache, then tamper textPath / imagePaths / cacheVersion -> rejected cleanly
    prepare_core_doc_inputs(out_dir, max_render_pages=2, large_pdf_bytes=100, render_mode="hybrid")
    outside = tmp_path / "outside.txt"
    outside.write_text("secret", encoding="utf-8")
    idx_file = out_dir / "meta" / "localize-inputs" / "index.json"
    tampered_idx = json.loads(idx_file.read_text(encoding="utf-8"))
    tampered_idx["doc-text"]["result"]["textPath"] = "meta/localize-inputs/../../../outside.txt"
    tampered_idx["doc-scan"].pop("cacheVersion", None)
    idx_file.write_text(json.dumps(tampered_idx), encoding="utf-8")
    third = prepare_core_doc_inputs(out_dir, max_render_pages=2, large_pdf_bytes=100)
    assert third["doc-text"]["cached"] is False
    assert third["doc-text"]["mode"] == "hybrid"
    assert third["doc-text"]["textPath"] == "meta/localize-inputs/rule-doc-text.txt"
    assert third["doc-scan"]["cached"] is False

    # Missing PNG in hybrid cache also triggers clean re-extraction
    (out_dir / third["doc-text"]["imagePaths"][0]).unlink()
    fourth = prepare_core_doc_inputs(out_dir, max_render_pages=2, large_pdf_bytes=100)
    assert fourth["doc-text"]["cached"] is False
    assert (out_dir / fourth["doc-text"]["imagePaths"][0]).is_file()

    # Module CLI entrypoint defaults to full-page hybrid without --max-render-pages
    proc = subprocess.run(
        [
            sys.executable,
            "-m",
            "tgf_pipeline.intake.doc_extract",
            "--output",
            str(out_dir),
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    cli_payload = json.loads(proc.stdout)
    assert set(cli_payload["docs"].keys()) == {"doc-text", "doc-scan", "doc-missing"}
    assert cli_payload["docs"]["doc-text"]["mode"] == "hybrid"
    assert cli_payload["docs"]["doc-text"]["renderedPages"] == 2
    assert cli_payload["docs"]["doc-scan"]["mode"] == "rendered_pages"
    assert cli_payload["docs"]["doc-scan"]["renderedPages"] == 4
    assert cli_payload["docs"]["doc-scan"]["truncated"] is False


def test_doc_quality_per_page_diagnostics_and_summary() -> None:
    from tgf_pipeline.intake.doc_quality import analyze_page_text_quality, summarize_doc_quality

    d_empty = analyze_page_text_quality(1, "   \n  ")
    assert d_empty["riskFlags"] == ["empty_text"]
    assert d_empty["needsVisualCheck"] is True

    d_low = analyze_page_text_quality(2, "Cover Title")
    assert d_low["riskFlags"] == ["low_text"]
    assert d_low["needsVisualCheck"] is True

    d_garbled = analyze_page_text_quality(
        3,
        "Rule text with custom glyph icons \ufffd \ue001 \x07 and plenty of normal words "
        "to exceed the low text character threshold comfortably across this page.",
    )
    assert "garbled_text" in d_garbled["riskFlags"]
    assert d_garbled["garbledCount"] == 3
    assert d_garbled["needsVisualCheck"] is True

    d_frag = analyze_page_text_quality(
        4,
        "\n".join(f"Col{i} + {i * 2}" for i in range(1, 16)),
    )
    assert "fragmented_layout" in d_frag["riskFlags"]
    assert d_frag["needsVisualCheck"] is True

    d_clean = analyze_page_text_quality(
        5,
        "During each player turn, spend action points to explore adjacent regions, recruit "
        "allies, resolve terrain encounters, and advance the expedition marker along the track.",
    )
    assert d_clean["riskFlags"] == []
    assert d_clean["needsVisualCheck"] is False

    summary = summarize_doc_quality([d_empty, d_low, d_garbled, d_frag, d_clean])
    assert summary["totalPages"] == 5
    assert summary["emptyTextPages"] == [1]
    assert summary["lowTextPages"] == [2]
    assert summary["garbledTextPages"] == [3]
    assert summary["fragmentedLayoutPages"] == [4]
    assert summary["riskyPages"] == [1, 2, 3, 4]
    assert summary["riskyPageCount"] == 4

    # Fail-closed verifier parser rejects missing/non-list findings or blank entries
    from tgf_pipeline.intake.localize_prompts import format_verifier_findings

    ok_missing, errs_missing = format_verifier_findings({"verdict": "PASS", "summary": "ok"})
    assert ok_missing is False and errs_missing
    ok_str, errs_str = format_verifier_findings({"verdict": "PASS", "findings": "missed icon"})
    assert ok_str is False and errs_str
    ok_blank, errs_blank = format_verifier_findings({"verdict": "PASS", "findings": [""]})
    assert ok_blank is False and errs_blank
    ok_clean, errs_clean = format_verifier_findings({"verdict": "PASS", "findings": []})
    assert ok_clean is True and errs_clean == []


def test_doc_extract_auto_risky_pages_and_opt_in_narrative(tmp_path: Path) -> None:
    out_dir = tmp_path / "mixed-docs"
    (out_dir / "rulebook" / "core").mkdir(parents=True, exist_ok=True)
    (out_dir / "rulebook" / "narrative").mkdir(parents=True, exist_ok=True)

    clean_page = (
        "Chapter One Setup Rules: Place the main board in the center of the table, shuffle "
        "all action decks separately, deal five starting cards to each player, and place "
        "three supply tokens on the expedition camp space before beginning the first round."
    )
    garbled_page = (
        "Combat Resolution Table: Roll attack dice \ufffd\ue001\ue002 to resolve hits against "
        "defending units and compare armor modifiers across each combat exchange phase."
    )
    write_synthetic_pdf(
        out_dir / "rulebook" / "core" / "mixed-core.pdf",
        [clean_page, "", garbled_page],
    )
    write_synthetic_pdf(
        out_dir / "rulebook" / "narrative" / "story-book.pdf",
        [clean_page, ""],
    )

    manifest = {
        "schemaVersion": 1,
        "sourceKind": "fallback_dir",
        "sourceName": "mixed-docs",
        "selectedModules": ["core"],
        "scopeHash": "sha256:mix",
        "coreDocuments": [
            {
                "docId": "mixed-core",
                "title": "Mixed Core",
                "materializedPath": "rulebook/core/mixed-core.pdf",
                "pageCount": 3,
            }
        ],
        "narrativeDocuments": [
            {
                "docId": "story-book",
                "title": "Story Book",
                "materializedPath": "rulebook/narrative/story-book.pdf",
                "pageCount": 2,
            }
        ],
    }
    (out_dir / "intake-manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    # Default include_narrative=False omits narrativeDocuments; auto mode renders ONLY pages 2 & 3
    auto_core = prepare_core_doc_inputs(out_dir, render_mode="auto")
    assert set(auto_core.keys()) == {"mixed-core"}
    core_doc = auto_core["mixed-core"]
    assert core_doc["mode"] == "hybrid"
    assert [pe["page"] for pe in core_doc["pageImages"]] == [2, 3]
    assert core_doc["qualitySummary"]["emptyTextPages"] == [2]
    assert core_doc["qualitySummary"]["garbledTextPages"] == [3]
    assert core_doc["qualitySummary"]["riskyPages"] == [2, 3]

    # Opt-in include_narrative=True via CLI extracts narrativeDocuments with optional mode override
    proc = subprocess.run(
        [
            sys.executable,
            "-m",
            "tgf_pipeline.intake.doc_extract",
            "--output",
            str(out_dir),
            "--render-mode",
            "hybrid",
            "--include-narrative",
            "--narrative-render-mode",
            "auto",
        ],
        capture_output=True,
        text=True,
        check=False,
    )
    assert proc.returncode == 0, proc.stderr
    cli_docs = json.loads(proc.stdout)["docs"]
    assert set(cli_docs.keys()) == {"mixed-core", "story-book"}
    assert cli_docs["mixed-core"]["renderedPages"] == 3
    assert cli_docs["story-book"]["docGroup"] == "narrative"
    assert cli_docs["story-book"]["renderMode"] == "auto"
    assert [pe["page"] for pe in cli_docs["story-book"]["pageImages"]] == [2]

    # validate_intake enforces locked glossary terms inside narrativeSummaries too
    source_dir = tmp_path / "raw-narr-val"
    val_out = tmp_path / "out-narr-val"
    _build_workshop_fixture(source_dir)
    scan_raw_directory(source_dir, val_out)
    confirm_intake_scope(val_out, modules=["all"])
    val_manifest = materialize_intake(val_out, copy_mode="copy")
    _write_json_model(
        val_out / "completeness-report.json",
        CompletenessReport(
            sourceName=val_manifest.sourceName,
            summary="完整",
            items=[
                CompletenessItem(
                    itemId="L0-1",
                    level="L0",
                    category="rulebook",
                    expected="核心规则书",
                    actual="完整",
                    status="present",
                )
            ],
        ),
    )
    record_completeness(val_out)
    _write_glossary(val_out, source_name=val_manifest.sourceName)
    lock_info = lock_glossary(val_out)
    cat = LocalizedCatalog(
        sourceName=val_manifest.sourceName,
        glossaryHash=str(lock_info["glossaryHash"]),
        ruleSummaries=[
            LocalizedRuleSummary(
                sectionId="S-1",
                titleZh="基础流程",
                summaryZh="消耗行动点执行动作。",
                sourceDocId=val_manifest.coreDocuments[0].docId,
            )
        ],
        narrativeSummaries=[
            LocalizedRuleSummary(
                sectionId="NARR-01",
                titleZh="序幕事件",
                summaryZh="花费 1 点 Action Point 触发隐藏分支。",
                sourceDocId=val_manifest.narrativeDocuments[0].docId,
            )
        ],
        entities=[],
    )
    _write_json_model(val_out / "localized-catalog.json", cat)
    leaked = validate_intake(val_out)
    assert leaked["passed"] is False
    assert any("narrativeSummaries[NARR-01]" in err for err in leaked["errors"])

    cat_clean = cat.model_copy(
        update={
            "narrativeSummaries": [
                LocalizedRuleSummary(
                    sectionId="NARR-01",
                    titleZh="序幕事件",
                    summaryZh="花费 1 点行动点触发隐藏分支。",
                    sourceDocId=val_manifest.narrativeDocuments[0].docId,
                )
            ]
        }
    )
    _write_json_model(val_out / "localized-catalog.json", cat_clean)
    clean_res = validate_intake(val_out)
    assert clean_res["passed"] is True
    assert clean_res["summary"]["localizedNarrativeSummaryCount"] == 1


def test_doc_extract_lossless_scale_clamp_and_tiling_zero_downscale(tmp_path: Path) -> None:
    from tgf_pipeline.intake.doc_extract import compute_lossless_page_scale
    from tgf_pipeline.intake.fs_utils import (
        compute_lossless_tile_grid,
        save_lossless_page_images,
    )
    from tgf_pipeline.intake.localize_shards import build_rule_shards

    # Normal US Letter at 1.5x stays 1.5x
    assert compute_lossless_page_scale(612, 792, 1.5) == 1.5
    # Giant 72-DPI scan (6610x8924 = 59M pt^2) clamps upscaling to 1.0..1.27, NEVER < 1.0
    clamped = compute_lossless_page_scale(6610, 8924, 1.5, max_pixels=95_000_000)
    assert 1.0 <= clamped < 1.5
    assert 6610 * 8924 * (clamped**2) <= 95_000_001
    # Monstrous page already exceeding max_pixels at 1:1 NEVER downscales below 1.0
    assert compute_lossless_page_scale(12000, 12000, 1.5, max_pixels=95_000_000) == 1.0

    # Middle-tile double-overlap must stay strictly within max_pixels (reviewer regression case)
    cols, rows = compute_lossless_tile_grid(1000, 1000, 230_000, overlap_px=64)
    grid_img = Image.new("RGB", (1000, 1000), color=(20, 40, 60))
    grid_dir = tmp_path / "middle-overlap"
    grid_dir.mkdir(parents=True)
    try:
        saved_tiles, tiled = save_lossless_page_images(
            grid_img, grid_dir, tmp_path, "mid", max_pixels=230_000, overlap_px=64
        )
    finally:
        grid_img.close()
    assert tiled is True and len(saved_tiles) == cols * rows
    for tile_p in saved_tiles:
        with Image.open(tile_p) as tim:
            assert tim.width * tim.height <= 230_000

    # Fail-closed when even 64 tiles cannot satisfy an impossibly small pixel limit
    tiny_img = Image.new("RGB", (1000, 1000), color=(10, 10, 10))
    try:
        with pytest.raises(RuntimeError, match="lossless tiles"):
            save_lossless_page_images(
                tiny_img, grid_dir, tmp_path, "impossible", max_pixels=100, overlap_px=64
            )
    finally:
        tiny_img.close()

    # build_rule_shards rejects unsafe docId and path traversal / symlinked textPath
    unsafe_manifest = {
        "coreDocuments": [{"docId": "../escape", "role": "core_rulebook", "pageCount": 1}]
    }
    with pytest.raises(ValueError, match="docId"):
        build_rule_shards(tmp_path, unsafe_manifest, {})
    traversal_manifest = {
        "coreDocuments": [{"docId": "core", "role": "core_rulebook", "pageCount": 40}]
    }
    with pytest.raises(ValueError, match="Unsafe relative path"):
        build_rule_shards(
            tmp_path,
            traversal_manifest,
            {"core": {"mode": "text", "textPath": "../outside.txt", "pageCount": 40}},
        )

    # Inject a tight max_read_file_pixels cap to verify lossless overlapping tiling (no resize)
    out_dir = tmp_path / "tiled-docs"
    (out_dir / "rulebook" / "core").mkdir(parents=True, exist_ok=True)
    scan_pdf = out_dir / "rulebook" / "core" / "scan.pdf"
    write_synthetic_pdf(scan_pdf, [""])
    manifest = {
        "schemaVersion": 1,
        "sourceKind": "fallback_dir",
        "sourceName": "tiled-docs",
        "selectedModules": ["core"],
        "scopeHash": "sha256:abc",
        "coreDocuments": [
            {
                "docId": "scan",
                "title": "Scan",
                "materializedPath": "rulebook/core/scan.pdf",
                "pageCount": 1,
            }
        ],
    }
    (out_dir / "intake-manifest.json").write_text(json.dumps(manifest), encoding="utf-8")

    res = prepare_core_doc_inputs(
        out_dir,
        render_scale=1.0,
        max_read_file_pixels=200_000,
    )
    entry = res["scan"]["pageImages"][0]
    assert entry["tiled"] is True
    assert len(entry["imagePaths"]) >= 2
    assert entry["scale"] == 1.0
    # Verify tiles stay under pixel cap and preserve full native coverage without downscale
    tile_sizes = []
    for rel in entry["imagePaths"]:
        with Image.open(out_dir / rel) as tile_im:
            tw, th = tile_im.size
            assert tw * th <= 200_000
            tile_sizes.append((tw, th))
    assert max(tw for tw, _ in tile_sizes) <= entry["width"]
    assert sum(th for _, th in tile_sizes) >= entry["height"]


def test_draft_validation_and_post_completion_lock_auto_sync(
    tmp_path: Path, capsys: pytest.CaptureFixture[str]
) -> None:
    source_dir = tmp_path / "raw-mod"
    output_dir = tmp_path / "draft-flow-out"
    _build_workshop_fixture(source_dir)
    scan_raw_directory(source_dir, output_dir)

    # CLI intake-confirm-scope defaults --modules to 'all' when omitted
    rc_scope, scope_data = _run_cli_json(
        capsys, ["intake-confirm-scope", "--output", str(output_dir)]
    )
    assert rc_scope == 0
    assert scope_data["scopeConfirmed"] is True
    assert set(scope_data["selectedModules"]) == {"shared", "base-campaign", "exp-alpha"}

    manifest = materialize_intake(output_dir, copy_mode="copy")
    report = CompletenessReport(
        sourceName=manifest.sourceName,
        summary="核心配件完整。",
        items=[
            CompletenessItem(
                itemId="L0-01",
                level="L0",
                category="rulebook",
                expected="核心规则书",
                actual="核心规则书",
                status="present",
            )
        ],
    )
    _write_json_model(output_dir / "completeness-report.json", report)
    record_completeness(output_dir)

    # Draft glossary (locked=False) + catalog bound to draft live hash
    _write_glossary(output_dir, source_name=manifest.sourceName)
    draft_hash = compute_file_sha256(output_dir / "glossary.json")
    _write_catalog(output_dir, manifest, draft_hash)
    shards_idx = output_dir / "meta" / "localize-shards" / "index.json"
    shards_idx.parent.mkdir(parents=True, exist_ok=True)
    shards_idx.write_text(
        json.dumps({"entities-01.json": {"kind": "entities", "glossaryHash": draft_hash}}),
        encoding="utf-8",
    )

    # Strict validate_intake STILL blocks before human approval
    strict_before = validate_intake(output_dir)
    assert strict_before["passed"] is False
    assert strict_before["summary"]["pendingHumanApproval"] is True

    # Draft validate_intake (--allow-draft-glossary) passes with pending-approval warning
    rc_draft, draft_val = _run_cli_json(
        capsys, ["intake-validate", "--output", str(output_dir), "--allow-draft-glossary"]
    )
    assert rc_draft == 0
    assert draft_val["passed"] is True
    assert draft_val["summary"]["pendingHumanApproval"] is True
    assert any("待审批草案" in w for w in draft_val["warnings"])

    # Draft validate_intake STILL catches untranslated terms even before lock!
    _write_catalog(
        output_dir,
        manifest,
        draft_hash,
        rules_text_zh="消耗1点Action Point造成2点伤害。",
    )
    draft_leak = validate_intake(output_dir, allow_draft_glossary=True)
    assert draft_leak["passed"] is False
    assert any("Action Point" in err for err in draft_leak["errors"])

    # Restore clean catalog -> human approves -> lock_glossary auto-syncs catalog & shard index
    _write_catalog(output_dir, manifest, draft_hash)
    lock_res = lock_glossary(output_dir)
    assert lock_res["glossaryLocked"] is True
    assert lock_res["catalogSynced"] is True
    assert lock_res["glossaryHash"] != draft_hash
    synced_cat = json.loads((output_dir / "localized-catalog.json").read_text(encoding="utf-8"))
    assert synced_cat["glossaryHash"] == lock_res["glossaryHash"]
    synced_idx = json.loads(shards_idx.read_text(encoding="utf-8"))
    assert synced_idx["entities-01.json"]["glossaryHash"] == lock_res["glossaryHash"]

    # Strict validate_intake now passes immediately without re-running localization!
    strict_after = validate_intake(output_dir)
    assert strict_after["passed"] is True
    assert strict_after["summary"]["pendingHumanApproval"] is False

    # If user EDITS glossary.json before locking -> lock_glossary MUST NOT auto-sync stale catalog!
    g_path = output_dir / "glossary.json"
    edited = json.loads(g_path.read_text(encoding="utf-8"))
    edited["entries"][0]["zh"] = "行动力点"
    edited["entries"][0]["locked"] = False
    g_path.write_text(json.dumps(edited, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    relock_res = lock_glossary(output_dir)
    assert relock_res["catalogSynced"] is False
    assert validate_intake(output_dir)["passed"] is False


def test_validate_intake_warns_non_blocking_when_web_search_enabled_without_log(
    tmp_path: Path,
) -> None:
    source_dir = tmp_path / "raw-web"
    output_dir = tmp_path / "out-web"
    _build_workshop_fixture(source_dir)
    scan_raw_directory(source_dir, output_dir)
    confirm_intake_scope(
        output_dir,
        modules=["shared", "base-campaign"],
        allow_web_search=True,
    )
    manifest = materialize_intake(output_dir, copy_mode="copy")

    report = CompletenessReport(
        sourceName=manifest.sourceName,
        summary="核心规则与配件齐备。",
        items=[
            CompletenessItem(
                itemId="L0-CORE",
                level="L0",
                category="rulebook",
                expected="核心规则书",
                actual="已物化",
                status="present",
                source="community_web",
            )
        ],
    )
    _write_json_model(output_dir / "completeness-report.json", report)
    record_completeness(output_dir)
    _write_glossary(output_dir, source_name=manifest.sourceName)
    lock_info = lock_glossary(output_dir)
    _write_catalog(output_dir, manifest, str(lock_info["glossaryHash"]))

    res_missing_log = validate_intake(output_dir)
    assert res_missing_log["passed"] is True
    assert res_missing_log["errors"] == []
    assert any("web-research.local.json" in w for w in res_missing_log["warnings"])

    # Writing provenance file clears the warning
    (output_dir / "meta" / "web-research.local.json").write_text(
        json.dumps(
            {
                "schemaVersion": 1,
                "sourceName": manifest.sourceName,
                "queries": [{"topic": "components", "url": "https://example.invalid/list"}],
            }
        ),
        encoding="utf-8",
    )
    res_with_log = validate_intake(output_dir)
    assert res_with_log["passed"] is True
    assert not any("web-research.local.json" in w for w in res_with_log["warnings"])



