"""Pydantic contracts for Stage 0 raw asset intake, materialization, and localization."""

from __future__ import annotations

from typing import Any, Literal

from pydantic import Field, field_validator, model_validator

from tgf_pipeline.schemas.kb import is_valid_slot_id
from tgf_pipeline.schemas.state import StrictContractModel, utc_now_iso

IntakeSourceKind = Literal["workshop_mod", "fallback_dir"]
PdfRole = Literal[
    "core_rulebook",
    "quickstart",
    "faq_errata",
    "appendix",
    "narrative_book",
    "scenario_book",
    "campaign_journal",
    "reference_sheet",
    "unknown",
]
PDF_ROLES: tuple[str, ...] = (
    "core_rulebook",
    "quickstart",
    "faq_errata",
    "appendix",
    "narrative_book",
    "scenario_book",
    "campaign_journal",
    "reference_sheet",
    "unknown",
)
CORE_PDF_ROLES: frozenset[str] = frozenset(
    {"core_rulebook", "quickstart", "faq_errata", "appendix"}
)
CopyMode = Literal["hardlink", "copy"]
IntakeAssetCategory = Literal[
    "card_sheet",
    "card_back",
    "board",
    "token",
    "tile",
    "model_3d",
    "unsupported_3d",
    "misc",
    "ignored_l2",
]
CompletenessLevel = Literal["L0", "L1", "L2"]
CompletenessStatus = Literal["present", "missing", "degraded", "ignored"]


def _validate_intake_asset_id(value: str) -> str:
    """Validate that intakeAssetId is a safe single-segment identifier."""
    if not is_valid_slot_id(value):
        raise ValueError(
            f"intakeAssetId {value!r} must be a safe identifier without path traversal"
        )
    return value


def _require_non_blank(value: str, field_name: str) -> str:
    """Reject empty or whitespace-only string values."""
    if not value.strip():
        raise ValueError(f"{field_name} must be non-empty")
    return value


class IntakeDocumentEntry(StrictContractModel):
    """Scanned PDF document candidate with heuristic role classification."""

    docId: str = Field(min_length=1)
    title: str
    sourceRelPath: str = Field(min_length=1)
    moduleId: str = Field(min_length=1)
    role: PdfRole
    confidence: Literal["high", "medium", "low"]
    reason: str
    pageCount: int = Field(ge=0)
    extractableChars: int = Field(ge=0)
    sampleText: str = ""
    materializedPath: str | None = None


class IntakeModuleSummary(StrictContractModel):
    """Per-module asset and document count summary from Stage 0 scan."""

    moduleId: str = Field(min_length=1)
    label: str = Field(min_length=1)
    documentCount: int = Field(ge=0)
    deckCount: int = Field(ge=0)
    cardCount: int = Field(ge=0)
    assetCount: int = Field(ge=0)
    isSharedRoot: bool = False


class IntakeDeckCardEntry(StrictContractModel):
    """Single card reference discovered in a deck sheet or manifest."""

    cardId: int
    intakeAssetId: str
    row: int = Field(ge=0)
    col: int = Field(ge=0)
    copyCount: int = Field(default=1, ge=1)
    nickname: str = ""
    description: str = ""
    tags: list[str] = Field(default_factory=list)
    stateIndex: int | None = None
    altStateCardIds: list[int] = Field(default_factory=list)

    @field_validator("intakeAssetId")
    @classmethod
    def _check_asset_id(cls, value: str) -> str:
        return _validate_intake_asset_id(value)


class IntakeDeckEntry(StrictContractModel):
    """Deck sheet descriptor paired with extracted card entries."""

    deckId: str = Field(min_length=1)
    slug: str = Field(min_length=1)
    name: str
    moduleId: str = Field(min_length=1)
    numWidth: int = Field(ge=1)
    numHeight: int = Field(ge=1)
    uniqueBack: bool = False
    faceSourceRelPath: str | None
    backSourceRelPath: str | None
    cards: list[IntakeDeckCardEntry]


class IntakeLooseAssetEntry(StrictContractModel):
    """Non-deck loose image, 3D model, or auxiliary file in raw intake."""

    intakeAssetId: str
    name: str
    moduleId: str = Field(min_length=1)
    category: IntakeAssetCategory
    sourceRelPath: str = Field(min_length=1)
    sha256: str = Field(min_length=1)
    width: int | None = None
    height: int | None = None
    ext: str
    materializedPath: str | None = None
    notes: str = ""

    @field_validator("intakeAssetId")
    @classmethod
    def _check_asset_id(cls, value: str) -> str:
        return _validate_intake_asset_id(value)


class IntakeScanReport(StrictContractModel):
    """Stage 0 scan report written prior to scope confirmation."""

    schemaVersion: Literal[1] = 1
    sourceKind: IntakeSourceKind
    sourceDir: str = Field(min_length=1)
    sourceName: str = Field(min_length=1)
    scannedAt: str = Field(default_factory=utc_now_iso)
    workshopJsonRelPath: str | None = None
    urlTotal: int = Field(default=0, ge=0)
    urlMatched: int = Field(default=0, ge=0)
    unmatchedUrls: list[str] = Field(default_factory=list)
    unmatchedUrlRefs: dict[str, list[str]] = Field(default_factory=dict)
    unreferencedLocalFiles: list[str] = Field(default_factory=list)
    modules: list[IntakeModuleSummary]
    documents: list[IntakeDocumentEntry]
    decks: list[IntakeDeckEntry]
    looseAssets: list[IntakeLooseAssetEntry]
    luaScriptLength: int = Field(default=0, ge=0)
    luaHints: list[str] = Field(default_factory=list)
    warnings: list[str] = Field(default_factory=list)


class WaivedL0Entry(StrictContractModel):
    """Recorded human waiver for an L0 completeness discrepancy."""

    itemId: str = Field(min_length=1)
    reason: str = Field(min_length=1)
    waivedAt: str = Field(default_factory=utc_now_iso)


class IntakeState(StrictContractModel):
    """Persisted Stage 0 workflow state inside local intake directory."""

    schemaVersion: Literal[1] = 1
    sourceDir: str = Field(min_length=1)
    sourceKind: IntakeSourceKind
    scopeConfirmed: bool = False
    selectedModules: list[str] = Field(default_factory=list)
    documentRoles: dict[str, PdfRole] = Field(default_factory=dict)
    scopeHash: str | None = None
    materializedScopeHash: str | None = None
    copyMode: CopyMode | None = None
    allowWebSearch: bool = False
    completenessRecorded: bool = False
    waivedL0: list[WaivedL0Entry] = Field(default_factory=list)
    glossaryLocked: bool = False
    glossaryHash: str | None = None
    updatedAt: str = Field(default_factory=utc_now_iso)


class IntakeSlicedCardEntry(StrictContractModel):
    """Materialized single card cell produced by Stage 0 sheet slicing."""

    intakeAssetId: str
    cardId: int | None = None
    row: int = Field(ge=0)
    col: int = Field(ge=0)
    copyCount: int = Field(default=1, ge=1)
    nickname: str = ""
    description: str = ""
    facePath: str = Field(min_length=1)
    backPath: str | None = None
    stateIndex: int | None = None

    @field_validator("intakeAssetId")
    @classmethod
    def _check_asset_id(cls, value: str) -> str:
        return _validate_intake_asset_id(value)


class IntakeSlicedDeckEntry(StrictContractModel):
    """Materialized deck with sliced card cells and normalized grid metadata."""

    deckId: str = Field(min_length=1)
    slug: str = Field(min_length=1)
    name: str
    moduleId: str = Field(min_length=1)
    cols: int = Field(ge=1)
    rows: int = Field(ge=1)
    gridSource: Literal["tts_manifest", "explicit", "inferred"]
    uniqueBack: bool = False
    sheetPath: str | None = None
    sharedBackPath: str | None = None
    cellsDir: str = Field(min_length=1)
    cellAspectRatio: float = Field(gt=0.0, allow_inf_nan=False)
    nonBlankCells: int = Field(ge=0)
    totalCardCopies: int = Field(ge=0)
    cards: list[IntakeSlicedCardEntry]


class IntakeManifest(StrictContractModel):
    """Stage 0 materialization manifest bridging raw intake to Phase A."""

    schemaVersion: Literal[1] = 1
    sourceKind: IntakeSourceKind
    sourceName: str = Field(min_length=1)
    selectedModules: list[str]
    scopeHash: str = Field(min_length=1)
    requestedCopyMode: CopyMode
    effectiveCopyMode: CopyMode
    coreDocuments: list[IntakeDocumentEntry]
    narrativeDocuments: list[IntakeDocumentEntry]
    slicedDecks: list[IntakeSlicedDeckEntry]
    assets: list[IntakeLooseAssetEntry]
    componentFiles: list[str]
    unsupported3dFiles: list[str]
    ignoredL2Files: list[str]
    warnings: list[str] = Field(default_factory=list)
    materializedAt: str = Field(default_factory=utc_now_iso)


class GlossaryEntry(StrictContractModel):
    """Single canonical English-to-Chinese terminology mapping."""

    canonicalEn: str
    zh: str
    category: str = "term"
    aliasesEn: list[str] = Field(default_factory=list)
    authority: Literal["official_zh", "community_consensus", "machine_draft"] = (
        "community_consensus"
    )
    confidence: Literal["high", "medium", "low"] = "high"
    allowEnglishInZh: bool = False
    locked: bool = False
    notes: str = ""

    @field_validator("canonicalEn")
    @classmethod
    def _check_canonical_en(cls, value: str) -> str:
        return _require_non_blank(value, "canonicalEn")

    @field_validator("zh")
    @classmethod
    def _check_zh(cls, value: str) -> str:
        return _require_non_blank(value, "zh")


class GlossaryFile(StrictContractModel):
    """Locked terminology glossary enforcing unique case-insensitive English keys."""

    schemaVersion: Literal[1] = 1
    sourceName: str = Field(min_length=1)
    entries: list[GlossaryEntry]

    @model_validator(mode="after")
    def _check_unique_en_keys(self) -> GlossaryFile:
        seen: set[str] = set()
        for entry in self.entries:
            key = entry.canonicalEn.strip().lower()
            if key in seen:
                raise ValueError(
                    f"Duplicate canonicalEn {entry.canonicalEn!r} in GlossaryFile"
                )
            seen.add(key)
        return self


class CompletenessItem(StrictContractModel):
    """Single L0/L1/L2 component completeness audit entry."""

    itemId: str = Field(min_length=1)
    level: CompletenessLevel
    category: str = Field(min_length=1)
    expected: str
    actual: str
    status: CompletenessStatus
    source: Literal["local_cross_check", "community_web"] = "local_cross_check"
    notes: str = ""


class CompletenessReport(StrictContractModel):
    """Stage 0 completeness check report with unique item identifiers."""

    schemaVersion: Literal[1] = 1
    sourceName: str = Field(min_length=1)
    summary: str
    items: list[CompletenessItem]

    @model_validator(mode="after")
    def _check_unique_item_ids(self) -> CompletenessReport:
        seen: set[str] = set()
        for item in self.items:
            if item.itemId in seen:
                raise ValueError(
                    f"Duplicate itemId {item.itemId!r} in CompletenessReport"
                )
            seen.add(item.itemId)
        return self


class LocalizedRuleSummary(StrictContractModel):
    """Localized zh-CN summary section derived from core rule documents."""

    sectionId: str = Field(min_length=1)
    titleZh: str = Field(min_length=1)
    summaryZh: str = Field(min_length=1)
    sourceDocId: str | None = None


class LocalizedEntityEntry(StrictContractModel):
    """Localized zh-CN entity entry mapped to a materialized intake asset."""

    intakeAssetId: str
    deckId: str | None = None
    nameEn: str
    nameZh: str = Field(min_length=1)
    entityType: str = Field(min_length=1)
    rulesTextZh: str
    stats: dict[str, Any] = Field(default_factory=dict)
    copyCount: int = Field(default=1, ge=1)

    @field_validator("intakeAssetId")
    @classmethod
    def _check_asset_id(cls, value: str) -> str:
        return _validate_intake_asset_id(value)


class LocalizedCatalog(StrictContractModel):
    """Stage 0 zh-CN localized rules and entity catalog."""

    schemaVersion: Literal[1] = 1
    sourceName: str = Field(min_length=1)
    glossaryHash: str = Field(min_length=1)
    ruleSummaries: list[LocalizedRuleSummary]
    narrativeSummaries: list[LocalizedRuleSummary] = Field(default_factory=list)
    entities: list[LocalizedEntityEntry]
    narrativeIndexNotes: list[str] = Field(default_factory=list)
