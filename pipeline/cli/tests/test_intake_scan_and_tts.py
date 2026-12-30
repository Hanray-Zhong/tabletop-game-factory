"""Contract and integration tests for Stage 0 raw asset intake scanning and TTS parsing."""

from __future__ import annotations

import json
from pathlib import Path

import pytest
from pdf_fixture import write_synthetic_pdf, write_synthetic_png
from PIL import Image, ImageDraw
from pydantic import ValidationError

from tgf_pipeline.schemas.intake import (
    CORE_PDF_ROLES,
    PDF_ROLES,
    CompletenessItem,
    CompletenessReport,
    GlossaryEntry,
    GlossaryFile,
    IntakeDeckCardEntry,
    IntakeDeckEntry,
    IntakeDocumentEntry,
    IntakeLooseAssetEntry,
    IntakeManifest,
    IntakeModuleSummary,
    IntakeScanReport,
    IntakeSlicedCardEntry,
    IntakeSlicedDeckEntry,
    IntakeState,
    LocalizedCatalog,
    LocalizedEntityEntry,
    LocalizedRuleSummary,
    WaivedL0Entry,
)


def test_glossary_rejects_duplicate_case_insensitive_en_and_empty_zh() -> None:
    with pytest.raises(ValidationError):
        GlossaryFile(
            sourceName="sample-module",
            entries=[
                GlossaryEntry(canonicalEn="Mana", zh="魔力"),
                GlossaryEntry(canonicalEn="mana", zh="法力"),
            ],
        )

    with pytest.raises(ValidationError):
        GlossaryFile(
            sourceName="sample-module",
            entries=[
                GlossaryEntry(canonicalEn="Action Point", zh="   "),
            ],
        )

    valid = GlossaryFile(
        sourceName="sample-module",
        entries=[
            GlossaryEntry(canonicalEn="Mana", zh="魔力", aliasesEn=["MP"]),
            GlossaryEntry(canonicalEn="Shield", zh="护盾"),
        ],
    )
    assert len(valid.entries) == 2


def test_intake_state_rejects_symlink_copy_mode() -> None:
    with pytest.raises(ValidationError):
        IntakeState(
            sourceDir="/tmp/raw-input",
            sourceKind="workshop_mod",
            copyMode="symlink",  # type: ignore[arg-type]
        )

    for mode in (None, "hardlink", "copy"):
        state = IntakeState(
            sourceDir="/tmp/raw-input",
            sourceKind="fallback_dir",
            copyMode=mode,  # type: ignore[arg-type]
            waivedL0=[WaivedL0Entry(itemId="box_insert", reason="not needed for digital play")],
        )
        assert state.copyMode == mode
        assert state.updatedAt.endswith("Z")


def test_completeness_report_rejects_duplicate_item_ids() -> None:
    with pytest.raises(ValidationError):
        CompletenessReport(
            sourceName="sample-module",
            summary="1 duplicate detected",
            items=[
                CompletenessItem(
                    itemId="deck_main",
                    level="L0",
                    category="deck",
                    expected="40 cards",
                    actual="40 cards",
                    status="present",
                ),
                CompletenessItem(
                    itemId="deck_main",
                    level="L1",
                    category="deck",
                    expected="40 cards",
                    actual="38 cards",
                    status="degraded",
                ),
            ],
        )


def test_intake_manifest_validates_safe_asset_ids_and_roundtrips() -> None:
    doc = IntakeDocumentEntry(
        docId="doc-core",
        title="Core Rules",
        sourceRelPath="docs/core-rules.pdf",
        moduleId="base",
        role="core_rulebook",
        confidence="high",
        reason="matched rulebook heading",
        pageCount=12,
        extractableChars=8400,
    )
    sliced_card = IntakeSlicedCardEntry(
        intakeAssetId="card_01",
        cardId=100,
        row=0,
        col=0,
        copyCount=2,
        nickname="Scout",
        description="Draw 1 card",
        facePath="decks/main/cells/card_01.png",
        backPath="decks/main/shared_back.png",
    )
    sliced_deck = IntakeSlicedDeckEntry(
        deckId="deck-main",
        slug="main",
        name="Main Deck",
        moduleId="base",
        cols=2,
        rows=2,
        gridSource="tts_manifest",
        sheetPath="decks/main/sheet.png",
        sharedBackPath="decks/main/back.png",
        cellsDir="decks/main/cells",
        cellAspectRatio=0.714,
        nonBlankCells=3,
        totalCardCopies=4,
        cards=[sliced_card],
    )
    loose_asset = IntakeLooseAssetEntry(
        intakeAssetId="board_main",
        name="Main Board",
        moduleId="base",
        category="board",
        sourceRelPath="images/board.png",
        sha256="a" * 64,
        width=2048,
        height=1024,
        ext=".png",
    )

    manifest = IntakeManifest(
        sourceKind="workshop_mod",
        sourceName="sample-module",
        selectedModules=["base"],
        scopeHash="sha256:" + "0" * 64,
        requestedCopyMode="hardlink",
        effectiveCopyMode="copy",
        coreDocuments=[doc],
        narrativeDocuments=[],
        slicedDecks=[sliced_deck],
        assets=[loose_asset],
        componentFiles=["decks/main/cells/card_01.png"],
        unsupported3dFiles=[],
        ignoredL2Files=[],
    )
    raw_json = manifest.model_dump_json()
    restored = IntakeManifest.model_validate_json(raw_json)
    assert restored == manifest

    for bad_id in ("../escape", "nested/asset", ""):
        with pytest.raises(ValidationError):
            IntakeSlicedCardEntry(
                intakeAssetId=bad_id,
                row=0,
                col=0,
                facePath="decks/main/cells/bad.png",
            )
        with pytest.raises(ValidationError):
            IntakeLooseAssetEntry(
                intakeAssetId=bad_id,
                name="Bad Asset",
                moduleId="base",
                category="token",
                sourceRelPath="images/bad.png",
                sha256="b" * 64,
                ext=".png",
            )


def test_intake_scan_report_and_localized_catalog_contracts() -> None:
    assert CORE_PDF_ROLES.issubset(set(PDF_ROLES))
    scan = IntakeScanReport(
        sourceKind="workshop_mod",
        sourceDir="/tmp/raw-input",
        sourceName="sample-module",
        modules=[
            IntakeModuleSummary(
                moduleId="base",
                label="Base Module",
                documentCount=1,
                deckCount=1,
                cardCount=1,
                assetCount=0,
                isSharedRoot=True,
            )
        ],
        documents=[],
        decks=[
            IntakeDeckEntry(
                deckId="deck-1",
                slug="main",
                name="Main Deck",
                moduleId="base",
                numWidth=2,
                numHeight=2,
                faceSourceRelPath="images/sheet.png",
                backSourceRelPath=None,
                cards=[
                    IntakeDeckCardEntry(
                        cardId=100,
                        intakeAssetId="card_01",
                        row=0,
                        col=0,
                    )
                ],
            )
        ],
        looseAssets=[],
    )
    assert scan.scannedAt.endswith("Z")

    catalog = LocalizedCatalog(
        sourceName="sample-module",
        glossaryHash="sha256:" + "c" * 64,
        ruleSummaries=[
            LocalizedRuleSummary(
                sectionId="sec-setup",
                titleZh="游戏准备",
                summaryZh="洗混主牌库并放置在桌面中央。",
                sourceDocId="doc-core",
            )
        ],
        entities=[
            LocalizedEntityEntry(
                intakeAssetId="card_01",
                deckId="deck-1",
                nameEn="Scout",
                nameZh="斥候",
                entityType="card",
                rulesTextZh="抽 1 张牌。",
                stats={"cost": 2},
                copyCount=2,
            )
        ],
    )
    assert LocalizedCatalog.model_validate_json(catalog.model_dump_json()) == catalog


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
    """Write a synthetic sprite sheet with distinct bordered card cells and optional blank slots."""
    path.parent.mkdir(parents=True, exist_ok=True)
    img = Image.new("RGB", (cols * cell_w, rows * cell_h), color=(255, 255, 255))
    draw = ImageDraw.Draw(img)
    blanks = blank_cells or set()
    for row in range(rows):
        for col in range(cols):
            if (col, row) in blanks:
                continue
            x0 = col * cell_w
            y0 = row * cell_h
            x1 = (col + 1) * cell_w
            y1 = (row + 1) * cell_h
            idx = row * cols + col + seed_offset
            fill = (
                40 + (idx * 37) % 140,
                50 + (idx * 53) % 130,
                60 + (idx * 71) % 140,
            )
            draw.rectangle((x0, y0, x1 - 1, y1 - 1), fill=fill)
            draw.rectangle((x0 + 18, y0 + 18, x1 - 19, y1 - 19), fill=fill)
    try:
        img.save(path, format="PNG")
    finally:
        img.close()


def test_pdf_classifier_roles_and_scanned_fallback() -> None:
    from tgf_pipeline.intake.pdf_classifier import classify_pdf_role

    role, conf, _ = classify_pdf_role("Official FAQ & Errata", 4, 1200)
    assert role == "faq_errata"
    assert conf == "high"

    role, conf, _ = classify_pdf_role("Start Here Quickstart", 6, 2000)
    assert role == "quickstart"
    assert conf == "high"

    role, conf, _ = classify_pdf_role("Core Rulebook", 24, 9000)
    assert role == "core_rulebook"
    assert conf == "high"

    role, conf, _ = classify_pdf_role("Rules Appendix", 8, 3500)
    assert role == "appendix"
    assert conf == "high"

    role, conf, _ = classify_pdf_role("Exploration Journal", 32, 0)
    assert role == "campaign_journal"
    assert conf == "high"

    role, conf, _ = classify_pdf_role("Book of Memories", 40, 0)
    assert role == "narrative_book"
    assert conf == "high"

    role, conf, _ = classify_pdf_role("Scenario Booklet", 16, 4000)
    assert role == "scenario_book"
    assert conf == "high"

    role, conf, _ = classify_pdf_role("Volume_04", 36, 0, "")
    assert role == "narrative_book"
    assert conf == "low"

    role, conf, _ = classify_pdf_role("Misc Sheet", 2, 150, "Random note")
    assert role == "unknown"
    assert conf == "low"


def test_scan_workshop_mod_extracts_modules_pdfs_decks_duplicates_states_and_skips_symlinks(
    tmp_path: Path,
) -> None:
    from tgf_pipeline.intake.fallback_scanner import scan_raw_directory
    from tgf_pipeline.intake.tts_parser import normalize_mod_url_stem

    source_dir = tmp_path / "raw-mod"
    output_dir = tmp_path / "intake-out"
    outside_dir = tmp_path / "outside"
    outside_dir.mkdir(parents=True)
    outside_secret = outside_dir / "secret.txt"
    outside_secret.write_text("do not follow", encoding="utf-8")

    # URLs and normalized local cache stems
    url_rulebook = "https://cdn.example.invalid/mod/core_rulebook.pdf"
    url_faq = "https://cdn.example.invalid/mod/official_faq.pdf"
    url_journal = "https://cdn.example.invalid/mod/exploration_journal.pdf"
    url_sheet_3x2 = "https://cdn.example.invalid/mod/deck_action_3x2.png"
    url_back_shared = "https://cdn.example.invalid/mod/deck_action_back.png"
    url_sheet_unique = "https://cdn.example.invalid/mod/deck_unique_2x2.png"
    url_back_unique = "https://cdn.example.invalid/mod/deck_unique_back_2x2.png"
    url_single_face = "https://cdn.example.invalid/mod/single_card_face.png"
    url_single_back = "https://cdn.example.invalid/mod/single_card_back.png"
    url_flip_front = "https://cdn.example.invalid/mod/flip_front.png"
    url_flip_alt = "https://cdn.example.invalid/mod/flip_alt.png"
    url_model_obj = "https://cdn.example.invalid/mod/figure_mesh.obj"
    url_bundle_u3d = "https://cdn.example.invalid/mod/prop_bundle.unity3d"
    url_flex_img = "https://cdn.example.invalid/mod/flex_table_ui.png"

    pdf_dir = source_dir / "Mods" / "PDF"
    img_dir = source_dir / "Mods" / "Images"
    mdl_dir = source_dir / "Mods" / "Models"
    ab_dir = source_dir / "Mods" / "Assetbundles"
    ws_dir = source_dir / "Mods" / "Workshop"
    ws_dir.mkdir(parents=True, exist_ok=True)

    # Text PDFs (one with uppercase .PDF to test case-insensitive matching) + zero-text scan PDF
    write_synthetic_pdf(
        pdf_dir / f"{normalize_mod_url_stem(url_rulebook)}.pdf",
        ["Core Rulebook Setup Phase and Action Points", "Turn Order and Victory Conditions"],
    )
    write_synthetic_pdf(
        pdf_dir / f"{normalize_mod_url_stem(url_faq)}.PDF",
        ["Official FAQ and Errata clarifications for edge cases."],
    )
    write_synthetic_pdf(
        pdf_dir / f"{normalize_mod_url_stem(url_journal)}.pdf",
        ["" for _ in range(14)],
    )

    # Images
    _write_card_sheet_png(img_dir / f"{normalize_mod_url_stem(url_sheet_3x2)}.png", 3, 2)
    write_synthetic_png(img_dir / f"{normalize_mod_url_stem(url_back_shared)}.png", 300, 420)
    _write_card_sheet_png(
        img_dir / f"{normalize_mod_url_stem(url_sheet_unique)}.png", 2, 2, seed_offset=10
    )
    _write_card_sheet_png(
        img_dir / f"{normalize_mod_url_stem(url_back_unique)}.png", 2, 2, seed_offset=20
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(url_single_face)}.png", 300, 420, color=(90, 40, 40)
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(url_single_back)}.png", 300, 420, color=(40, 40, 90)
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(url_flip_front)}.png", 300, 420, color=(20, 120, 80)
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(url_flip_alt)}.png", 300, 420, color=(120, 80, 20)
    )
    write_synthetic_png(
        img_dir / f"{normalize_mod_url_stem(url_flex_img)}.png", 128, 128, color=(100, 100, 100)
    )

    # Models & AssetBundles
    mdl_dir.mkdir(parents=True, exist_ok=True)
    (mdl_dir / f"{normalize_mod_url_stem(url_model_obj)}.obj").write_text(
        "v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n", encoding="utf-8"
    )
    ab_dir.mkdir(parents=True, exist_ok=True)
    (ab_dir / f"{normalize_mod_url_stem(url_bundle_u3d)}.unity3d").write_bytes(b"UnityFS\x00mock")

    # External symlink file + symlink dir inside source_dir (must be skipped with warnings)
    (img_dir / "linked_secret.txt").symlink_to(outside_secret)
    (source_dir / "linked_dir").symlink_to(outside_dir)

    workshop_payload = {
        "SaveName": "Synthetic Chronicle Mod",
        "LuaScript": (
            "MAX_PLAYERS = 4\n"
            "local BOARD_ZONES = {'north', 'south'}\n"
            "function onLoad()\n  setupGame()\nend\n"
        ),
        "ObjectStates": [
            {
                "GUID": "pdf001",
                "Name": "Custom_PDF",
                "Nickname": "Chronicle Rulebook",
                "CustomPDF": {"PDFUrl": url_rulebook},
            },
            {
                "GUID": "pdf002",
                "Name": "Custom_PDF",
                "Nickname": "Official FAQ",
                "CustomPDF": {"PDFUrl": url_faq},
            },
            {
                "GUID": "mdl001",
                "Name": "Custom_Model",
                "Nickname": "Scout Miniature",
                "CustomMesh": {"MeshURL": url_model_obj, "DiffuseURL": ""},
            },
            {
                "GUID": "ab001",
                "Name": "Custom_Assetbundle",
                "Nickname": "Legacy Terrain Prop",
                "CustomAssetbundle": {"AssetbundleURL": url_bundle_u3d},
            },
            {
                "GUID": "trg001",
                "Name": "HandTrigger",
                "Nickname": "Player 1 Hand",
            },
            {
                "GUID": "flx001",
                "Name": "Custom_Tile",
                "Nickname": "Flex Table Control",
                "CustomImage": {"ImageURL": url_flex_img},
            },
            {
                "GUID": "bag001",
                "Name": "Bag",
                "Nickname": "Base Campaign",
                "ContainedObjects": [
                    {
                        "GUID": "pdf003",
                        "Name": "Custom_PDF",
                        "Nickname": "Exploration Journal",
                        "CustomPDF": {"PDFUrl": url_journal},
                    },
                    {
                        "GUID": "deck01",
                        "Name": "Deck",
                        "Nickname": "Action Deck",
                        "DeckIDs": [100, 100, 101, 104],
                        "CustomDeck": {
                            "1": {
                                "FaceURL": url_sheet_3x2,
                                "BackURL": url_back_shared,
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
                                "Tags": ["Defense"],
                            },
                            {
                                "GUID": "c104",
                                "Name": "Card",
                                "CardID": 104,
                                "Nickname": "Dash",
                                "Description": "Move 2 hexes",
                                "Tags": ["Move"],
                            },
                        ],
                    },
                    {
                        "GUID": "card1x1",
                        "Name": "CardCustom",
                        "CardID": 300,
                        "Nickname": "Solo Reference Card",
                        "Description": "Turn sequence summary",
                        "CustomDeck": {
                            "3": {
                                "FaceURL": url_single_face,
                                "BackURL": url_single_back,
                                "NumWidth": 1,
                                "NumHeight": 1,
                                "UniqueBack": False,
                            }
                        },
                    },
                ],
            },
            {
                "GUID": "bag002",
                "Name": "Bag",
                "Nickname": "Exp Alpha",
                "ContainedObjects": [
                    {
                        "GUID": "deck02",
                        "Name": "Deck",
                        "Nickname": "Terrain Deck",
                        "DeckIDs": [200, 201],
                        "CustomDeck": {
                            "2": {
                                "FaceURL": url_sheet_unique,
                                "BackURL": url_back_unique,
                                "NumWidth": 2,
                                "NumHeight": 2,
                                "UniqueBack": True,
                            }
                        },
                        "ContainedObjects": [
                            {
                                "GUID": "c200",
                                "Name": "Card",
                                "CardID": 200,
                                "Nickname": "Forest",
                            },
                            {
                                "GUID": "c201",
                                "Name": "Card",
                                "CardID": 201,
                                "Nickname": "Ruins",
                            },
                        ],
                    },
                    {
                        "GUID": "flip01",
                        "Name": "CardCustom",
                        "CardID": 400,
                        "Nickname": "Artifact Unawakened",
                        "Description": "Front side effect",
                        "CustomDeck": {
                            "4": {
                                "FaceURL": url_flip_front,
                                "BackURL": url_single_back,
                                "NumWidth": 1,
                                "NumHeight": 1,
                                "UniqueBack": False,
                            }
                        },
                        "States": {
                            "2": {
                                "GUID": "flip02",
                                "Name": "CardCustom",
                                "CardID": 500,
                                "Nickname": "Artifact Awakened",
                                "Description": "Flipped side effect",
                                "CustomDeck": {
                                    "5": {
                                        "FaceURL": url_flip_alt,
                                        "BackURL": url_single_back,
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
        ],
    }
    (ws_dir / "99001.json").write_text(json.dumps(workshop_payload, indent=2), encoding="utf-8")

    before_files = sorted(p.relative_to(source_dir).as_posix() for p in source_dir.rglob("*"))
    report, state = scan_raw_directory(source_dir, output_dir)
    after_files = sorted(p.relative_to(source_dir).as_posix() for p in source_dir.rglob("*"))
    assert before_files == after_files  # source_dir stays strictly read-only

    assert report.sourceKind == "workshop_mod"
    assert report.workshopJsonRelPath == "Mods/Workshop/99001.json"
    assert report.urlTotal > 0
    assert report.urlTotal == report.urlMatched
    assert report.unmatchedUrls == []

    # Modules: shared + base-campaign + exp-alpha
    modules_by_id = {m.moduleId: m for m in report.modules}
    assert set(modules_by_id.keys()) == {"shared", "base-campaign", "exp-alpha"}
    assert modules_by_id["shared"].isSharedRoot is True
    assert modules_by_id["base-campaign"].isSharedRoot is False
    assert modules_by_id["exp-alpha"].isSharedRoot is False

    # Documents & PDF roles (including uppercase .PDF and zero-text Exploration Journal)
    docs_by_title = {d.title: d for d in report.documents}
    assert docs_by_title["Chronicle Rulebook"].role == "core_rulebook"
    assert docs_by_title["Chronicle Rulebook"].extractableChars > 0
    assert docs_by_title["Official FAQ"].role == "faq_errata"
    assert docs_by_title["Official FAQ"].sourceRelPath.endswith(".PDF")
    assert docs_by_title["Exploration Journal"].role == "campaign_journal"
    assert docs_by_title["Exploration Journal"].extractableChars == 0
    assert docs_by_title["Exploration Journal"].pageCount == 14
    assert docs_by_title["Exploration Journal"].moduleId == "base-campaign"

    # Decks: 3x2 duplicates, UniqueBack, 1x1 single card, States flip card
    action_deck = next(d for d in report.decks if d.name == "Action Deck")
    assert action_deck.moduleId == "base-campaign"
    assert action_deck.numWidth == 3
    assert action_deck.numHeight == 2
    assert action_deck.uniqueBack is False
    cards_by_id = {c.cardId: c for c in action_deck.cards}
    assert cards_by_id[100].copyCount == 2
    assert (cards_by_id[100].row, cards_by_id[100].col) == (0, 0)
    assert cards_by_id[100].nickname == "Strike"
    assert cards_by_id[100].tags == ["Attack"]
    assert (cards_by_id[104].row, cards_by_id[104].col) == (1, 1)

    terrain_deck = next(d for d in report.decks if d.name == "Terrain Deck")
    assert terrain_deck.moduleId == "exp-alpha"
    assert terrain_deck.uniqueBack is True
    assert len(terrain_deck.cards) == 2

    single_deck = next(
        d
        for d in report.decks
        if d.numWidth == 1 and d.numHeight == 1 and d.moduleId == "base-campaign"
    )
    assert len(single_deck.cards) == 1
    assert single_deck.cards[0].cardId == 300

    all_cards = [c for d in report.decks for c in d.cards]
    front_card = next(c for c in all_cards if c.cardId == 400)
    alt_card = next(c for c in all_cards if c.cardId == 500)
    assert front_card.stateIndex == 1
    assert 500 in front_card.altStateCardIds
    assert alt_card.stateIndex == 2
    assert 400 in alt_card.altStateCardIds

    # Loose assets: model_3d, unsupported_3d, ignored_l2
    categories = {a.name: a.category for a in report.looseAssets}
    assert categories["Scout Miniature"] == "model_3d"
    assert categories["Legacy Terrain Prop"] == "unsupported_3d"
    assert categories["Player 1 Hand"] == "ignored_l2"
    assert categories["Flex Table Control"] == "ignored_l2"

    # Lua script hints
    assert report.luaScriptLength > 0
    assert any("onLoad" in hint for hint in report.luaHints)

    # Symlinks skipped & recorded in warnings
    assert any("linked_secret.txt" in w for w in report.warnings)
    assert any("linked_dir" in w for w in report.warnings)
    assert all("linked_secret" not in f for f in report.unreferencedLocalFiles)

    # Atomic persisted outputs
    scan_json = output_dir / "meta" / "intake-scan.json"
    state_json = output_dir / "meta" / "intake-state.json"
    assert scan_json.is_file()
    assert state_json.is_file()
    assert IntakeScanReport.model_validate_json(scan_json.read_text(encoding="utf-8")) == report
    assert IntakeState.model_validate_json(state_json.read_text(encoding="utf-8")) == state
    assert state.sourceKind == "workshop_mod"
    assert state.scopeConfirmed is False


def test_scan_fallback_directory_handles_stripped_mod_and_deduplicates(tmp_path: Path) -> None:
    from tgf_pipeline.intake.fallback_scanner import scan_raw_directory

    source_dir = tmp_path / "loose-raw"
    output_dir = tmp_path / "intake-fallback-out"
    outside_file = tmp_path / "external.png"
    write_synthetic_png(outside_file, 64, 64)

    # Rulebook PDF
    write_synthetic_pdf(
        source_dir / "docs" / "Main_Rulebook.pdf",
        ["Main Rulebook: Setup, Actions, and End Game Scoring."],
    )
    # Two same-size 3x2 card sheets (distinct bytes, second has 1 blank cell for grid inference)
    _write_card_sheet_png(source_dir / "cards" / "sheet_01.png", 3, 2, seed_offset=0)
    _write_card_sheet_png(
        source_dir / "cards" / "sheet_02.png",
        3,
        2,
        blank_cells={(2, 1)},
        seed_offset=10,
    )
    # Standalone image + exact duplicate PNG (identical bytes -> same SHA-256)
    write_synthetic_png(source_dir / "images" / "board_main.png", 640, 480, color=(30, 80, 120))
    write_synthetic_png(source_dir / "images" / "board_copy.png", 640, 480, color=(30, 80, 120))
    # L2 thumbnail
    write_synthetic_png(source_dir / "thumbnails" / "thumb.png", 128, 128, color=(200, 100, 50))
    # 3D model
    (source_dir / "models").mkdir(parents=True, exist_ok=True)
    (source_dir / "models" / "piece.obj").write_text("v 0 0 0\nv 1 0 0\nv 0 1 0\nf 1 2 3\n")
    # Symlink file (must be skipped)
    (source_dir / "images" / "symlinked.png").symlink_to(outside_file)

    report, state = scan_raw_directory(source_dir, output_dir)

    assert report.sourceKind == "fallback_dir"
    assert report.workshopJsonRelPath is None
    assert len(report.documents) == 1
    assert report.documents[0].role == "core_rulebook"

    # Two 3x2 sheets detected as decks
    assert len(report.decks) == 2
    assert all(d.numWidth == 3 and d.numHeight == 2 for d in report.decks)
    assert sum(len(d.cards) for d in report.decks) == 11  # 6 + 5 non-blank cells

    # Duplicate PNG deduplicated via SHA-256
    non_ignored_boards = [
        a for a in report.looseAssets if a.category != "ignored_l2" and a.ext == ".png"
    ]
    assert len(non_ignored_boards) == 1
    assert any("duplicate" in w.lower() or "sha-256" in w.lower() for w in report.warnings)

    # L2 thumbnail filtered to ignored_l2
    l2_items = [a for a in report.looseAssets if a.category == "ignored_l2"]
    assert any(a.sourceRelPath == "thumbnails/thumb.png" for a in l2_items)

    # .obj detected as model_3d
    models = [a for a in report.looseAssets if a.category == "model_3d"]
    assert len(models) == 1
    assert models[0].sourceRelPath == "models/piece.obj"

    # Symlink skipped with warning
    assert any("symlinked.png" in w for w in report.warnings)

    # Persisted files
    assert (output_dir / "meta" / "intake-scan.json").is_file()
    assert (output_dir / "meta" / "intake-state.json").is_file()
    assert state.sourceKind == "fallback_dir"
    assert state.scopeConfirmed is False


def test_detect_workshop_json_skips_symlinked_mods_dir_with_warning(tmp_path: Path) -> None:
    from tgf_pipeline.intake.fallback_scanner import scan_raw_directory
    from tgf_pipeline.intake.tts_parser import detect_workshop_json

    outside_mods = tmp_path / "external-mods"
    ws_dir = outside_mods / "Workshop"
    ws_dir.mkdir(parents=True)
    external_manifest = {
        "SaveName": "External Escaped Mod",
        "ObjectStates": [
            {"GUID": "ext001", "Name": "HandTrigger", "Nickname": "Escaped Trigger"},
        ],
    }
    (ws_dir / "99002.json").write_text(json.dumps(external_manifest), encoding="utf-8")

    source_dir = tmp_path / "raw-with-symlinked-mods"
    source_dir.mkdir(parents=True)
    (source_dir / "Mods").symlink_to(outside_mods)
    write_synthetic_pdf(source_dir / "Core_Rulebook.pdf", ["Core Rulebook text."])

    assert detect_workshop_json(source_dir) is None

    output_dir = tmp_path / "intake-symlink-mods-out"
    report, _ = scan_raw_directory(source_dir, output_dir)
    assert report.sourceKind == "fallback_dir"
    assert report.workshopJsonRelPath is None
    assert any("Mods" in w and "symlink" in w.lower() for w in report.warnings)
    assert all(a.name != "Escaped Trigger" for a in report.looseAssets)


def test_workshop_states_active_card_saved_on_state_two_does_not_collide_with_state_one(
    tmp_path: Path,
) -> None:
    from tgf_pipeline.intake.tts_parser import (
        detect_workshop_json,
        normalize_mod_url_stem,
        parse_workshop_mod,
    )

    source_dir = tmp_path / "flipped-card-mod"
    ws_dir = source_dir / "Mods" / "Workshop"
    img_dir = source_dir / "Mods" / "Images"
    ws_dir.mkdir(parents=True)
    img_dir.mkdir(parents=True)

    url_back = "https://cdn.example.invalid/mod/relic_back.png"
    url_dormant = "https://cdn.example.invalid/mod/relic_dormant.png"
    url_awakened = "https://cdn.example.invalid/mod/relic_awakened.png"
    for url, color in (
        (url_back, (30, 30, 30)),
        (url_dormant, (60, 90, 120)),
        (url_awakened, (160, 90, 40)),
    ):
        write_synthetic_png(
            img_dir / f"{normalize_mod_url_stem(url)}.png", 300, 420, color=color
        )

    payload = {
        "SaveName": "Flipped State Mod",
        "ObjectStates": [
            {
                "GUID": "relic_s2",
                "Name": "CardCustom",
                "CardID": 601,
                "Nickname": "Relic Awakened",
                "Description": "Active state 2 on table",
                "CustomDeck": {
                    "6": {
                        "FaceURL": url_awakened,
                        "BackURL": url_back,
                        "NumWidth": 1,
                        "NumHeight": 1,
                        "UniqueBack": False,
                    }
                },
                "States": {
                    "1": {
                        "GUID": "relic_s1",
                        "Name": "CardCustom",
                        "CardID": 600,
                        "Nickname": "Relic Dormant",
                        "Description": "Inactive state 1",
                        "CustomDeck": {
                            "6": {
                                "FaceURL": url_dormant,
                                "BackURL": url_back,
                                "NumWidth": 1,
                                "NumHeight": 1,
                                "UniqueBack": False,
                            }
                        },
                    }
                },
            }
        ],
    }
    manifest = ws_dir / "99003.json"
    manifest.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    detected = detect_workshop_json(source_dir)
    assert detected == manifest
    report = parse_workshop_mod(source_dir, detected)
    cards = {c.cardId: c for d in report.decks for c in d.cards}
    assert cards[601].stateIndex == 2
    assert cards[601].altStateCardIds == [600]
    assert cards[600].stateIndex == 1
    assert cards[600].altStateCardIds == [601]


def test_workshop_custom_assetbundle_and_model_infinite_bags_become_modules(
    tmp_path: Path,
) -> None:
    from tgf_pipeline.intake.tts_parser import (
        detect_workshop_json,
        normalize_mod_url_stem,
        parse_workshop_mod,
    )

    source_dir = tmp_path / "assetbundle-bag-mod"
    ws_dir = source_dir / "Mods" / "Workshop"
    pdf_dir = source_dir / "Mods" / "PDF"
    img_dir = source_dir / "Mods" / "Images"
    ws_dir.mkdir(parents=True)

    url_pdf = "https://cdn.example.invalid/mod/campaign_box_rules.pdf"
    url_face = "https://cdn.example.invalid/mod/campaign_box_deck.png"
    url_back = "https://cdn.example.invalid/mod/campaign_box_back.png"
    url_token = "https://cdn.example.invalid/mod/supply_token.png"

    write_synthetic_pdf(
        pdf_dir / f"{normalize_mod_url_stem(url_pdf)}.pdf",
        ["Campaign Box Core Rules and Setup."],
    )
    _write_card_sheet_png(img_dir / f"{normalize_mod_url_stem(url_face)}.png", 2, 1)
    write_synthetic_png(img_dir / f"{normalize_mod_url_stem(url_back)}.png", 300, 420)
    write_synthetic_png(img_dir / f"{normalize_mod_url_stem(url_token)}.png", 128, 128)

    payload = {
        "SaveName": "Assetbundle Box Mod",
        "ObjectStates": [
            {
                "GUID": "box01",
                "Name": "Custom_Assetbundle_Bag",
                "Nickname": "Campaign Expansion Box",
                "ContainedObjects": [
                    {
                        "GUID": "pdf01",
                        "Name": "Custom_PDF",
                        "Nickname": "Campaign Rules",
                        "CustomPDF": {"PDFUrl": url_pdf},
                    },
                    {
                        "GUID": "dck01",
                        "Name": "Deck",
                        "Nickname": "Encounter Deck",
                        "DeckIDs": [100, 101],
                        "CustomDeck": {
                            "1": {
                                "FaceURL": url_face,
                                "BackURL": url_back,
                                "NumWidth": 2,
                                "NumHeight": 1,
                                "UniqueBack": False,
                            }
                        },
                        "ContainedObjects": [
                            {"GUID": "c100", "Name": "Card", "CardID": 100, "Nickname": "Ambush"},
                            {"GUID": "c101", "Name": "Card", "CardID": 101, "Nickname": "Relic"},
                        ],
                    },
                ],
            },
            {
                "GUID": "tokbag01",
                "Name": "Custom_Model_Infinite_Bag",
                "Nickname": "Supply Token Tray",
                "ContainedObjects": [
                    {
                        "GUID": "tok01",
                        "Name": "Custom_Token",
                        "Nickname": "Supply Token",
                        "CustomImage": {"ImageURL": url_token},
                    }
                ],
            },
        ],
    }
    manifest = ws_dir / "99004.json"
    manifest.write_text(json.dumps(payload, indent=2), encoding="utf-8")

    detected = detect_workshop_json(source_dir)
    assert detected == manifest
    report = parse_workshop_mod(source_dir, detected)

    modules_by_id = {m.moduleId: m for m in report.modules}
    assert "campaign-expansion-box" in modules_by_id
    assert modules_by_id["campaign-expansion-box"].isSharedRoot is False
    assert modules_by_id["campaign-expansion-box"].documentCount == 1
    assert modules_by_id["campaign-expansion-box"].deckCount == 1
    assert "supply-token-tray" in modules_by_id
    assert modules_by_id["supply-token-tray"].isSharedRoot is False
    assert modules_by_id["supply-token-tray"].assetCount == 1
    assert report.documents[0].moduleId == "campaign-expansion-box"
    assert report.decks[0].moduleId == "campaign-expansion-box"


def test_pdf_classifier_gazetteer_and_chinese_roles_and_unmatched_url_refs(
    tmp_path: Path,
) -> None:
    from tgf_pipeline.intake.pdf_classifier import classify_pdf_role
    from tgf_pipeline.intake.tts_parser import parse_workshop_mod

    assert classify_pdf_role("Northern Province Gazetteer", 52, 0)[0] == "scenario_book"
    assert classify_pdf_role("核心规则书", 26, 8000)[0] == "core_rulebook"
    assert classify_pdf_role("单人规则补充", 2, 1200)[0] == "appendix"
    assert classify_pdf_role("快速上手教学指南", 12, 4000)[0] == "quickstart"
    assert classify_pdf_role("官方勘误表", 3, 900)[0] == "faq_errata"
    assert classify_pdf_role("玩家速查提示卡", 2, 800)[0] == "reference_sheet"
    assert classify_pdf_role("第一幕剧本集", 48, 0)[0] == "scenario_book"
    assert classify_pdf_role("远征战役日志", 30, 0)[0] == "campaign_journal"

    source_dir = tmp_path / "unmatched-refs-mod"
    ws_dir = source_dir / "Workshop"
    ws_dir.mkdir(parents=True)
    missing_url = "https://cdn.example.invalid/mod/missing_tracker_tile.png"
    manifest_file = ws_dir / "12345.json"
    manifest_file.write_text(
        json.dumps(
            {
                "SaveName": "Missing Tracker Mod",
                "ObjectStates": [
                    {
                        "GUID": "t01",
                        "Name": "Custom_Tile",
                        "Nickname": "Turn Tracker",
                        "CustomImage": {"ImageSecondaryURL": missing_url},
                    }
                ],
            }
        ),
        encoding="utf-8",
    )
    report = parse_workshop_mod(source_dir, manifest_file)
    assert missing_url in report.unmatchedUrls
    assert report.unmatchedUrlRefs[missing_url] == ["Custom_Tile(Turn Tracker).ImageSecondaryURL"]

