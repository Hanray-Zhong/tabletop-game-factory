"""Contract tests for Stage 0 raw asset intake Pydantic schemas."""

from __future__ import annotations

import pytest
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
