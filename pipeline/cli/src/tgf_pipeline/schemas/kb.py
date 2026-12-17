"""Pydantic models for Phase A KB contracts and 13-type 2D/3D slots manifests."""

from __future__ import annotations

import math
import re
from typing import Literal

from pydantic import Field, field_validator, model_validator

from tgf_pipeline.paths import validate_game_id
from tgf_pipeline.schemas.state import StrictContractModel

ASSET_TYPES: tuple[str, ...] = (
    "card",
    "board",
    "board-zone",
    "player-board",
    "tile",
    "token",
    "dice-face",
    "icon",
    "marker",
    "background",
    "model-3d",
    "material-texture",
    "hdri-env",
)

AssetType = Literal[
    "card",
    "board",
    "board-zone",
    "player-board",
    "tile",
    "token",
    "dice-face",
    "icon",
    "marker",
    "background",
    "model-3d",
    "material-texture",
    "hdri-env",
]

RENDER_MODES: tuple[str, ...] = ("full-card", "artwork-only")
RenderMode = Literal["full-card", "artwork-only"]

SAFE_SLOT_ID_RE = re.compile(r"\A[A-Za-z0-9][A-Za-z0-9._-]*\Z")
COORD_EPSILON = 1e-9


def is_valid_slot_id(slot_id: str) -> bool:
    """Match `@factory/asset-kit` `isValidSlotId` check."""
    return bool(SAFE_SLOT_ID_RE.fullmatch(slot_id)) and ".." not in slot_id


class ClauseEntry(StrictContractModel):
    """Single neutral, de-themed rule clause entry."""

    clauseId: str = Field(min_length=1)
    category: str = Field(min_length=1)
    titleTemplate: str = Field(min_length=1)
    ruleTemplate: str = Field(min_length=1)
    testable: bool


class ClausesFile(StrictContractModel):
    """Schema for `games/<id>/rules/kb/clauses.json`."""

    gameId: str
    schemaVersion: Literal[1] = 1
    clauses: list[ClauseEntry] = Field(min_length=1)

    @field_validator("gameId")
    @classmethod
    def _check_game_id(cls, value: str) -> str:
        return validate_game_id(value)

    @model_validator(mode="after")
    def _check_unique_clause_ids(self) -> ClausesFile:
        seen: set[str] = set()
        for entry in self.clauses:
            if entry.clauseId in seen:
                raise ValueError(f"Duplicate clauseId {entry.clauseId!r} in clauses.json")
            seen.add(entry.clauseId)
        return self


class AmbiguityItem(StrictContractModel):
    """Single rule ambiguity entry tracked through Gate #1 resolution."""

    ambiguityId: str = Field(min_length=1)
    clauseId: str = Field(min_length=1)
    questionTemplate: str = Field(min_length=1)
    resolutionTemplate: str | None = None
    status: Literal["open", "resolved"]

    @model_validator(mode="after")
    def _check_resolved_has_resolution(self) -> AmbiguityItem:
        if self.status == "resolved" and (
            not self.resolutionTemplate or not self.resolutionTemplate.strip()
        ):
            raise ValueError(
                f"Resolved ambiguity {self.ambiguityId!r} requires non-empty resolutionTemplate"
            )
        return self


class AmbiguitiesFile(StrictContractModel):
    """Schema for `games/<id>/rules/kb/ambiguities.json`."""

    gameId: str
    schemaVersion: Literal[1] = 1
    items: list[AmbiguityItem] = Field(default_factory=list)

    @field_validator("gameId")
    @classmethod
    def _check_game_id(cls, value: str) -> str:
        return validate_game_id(value)

    @model_validator(mode="after")
    def _check_unique_ambiguity_ids(self) -> AmbiguitiesFile:
        seen: set[str] = set()
        for item in self.items:
            if item.ambiguityId in seen:
                raise ValueError(f"Duplicate ambiguityId {item.ambiguityId!r} in ambiguities.json")
            seen.add(item.ambiguityId)
        return self


class PublicSummarySection(StrictContractModel):
    """Single section in public-summary.json."""

    clauseId: str = Field(min_length=1)
    headingTemplate: str = Field(min_length=1)
    summaryTemplate: str = Field(min_length=1)


class PublicSummaryFile(StrictContractModel):
    """Schema for `games/<id>/rules/kb/public-summary.json`."""

    gameId: str
    schemaVersion: Literal[1] = 1
    titleTemplate: str = Field(min_length=1)
    sections: list[PublicSummarySection] = Field(min_length=1)

    @field_validator("gameId")
    @classmethod
    def _check_game_id(cls, value: str) -> str:
        return validate_game_id(value)


class NormalizedHotspot(StrictContractModel):
    """Normalized [0, 1] interactive hotspot on a board or zone slot."""

    id: str = Field(min_length=1)
    label: str | None = Field(default=None, min_length=1)
    x: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)
    y: float = Field(ge=0.0, le=1.0, allow_inf_nan=False)
    width: float = Field(gt=0.0, le=1.0, allow_inf_nan=False)
    height: float = Field(gt=0.0, le=1.0, allow_inf_nan=False)

    @model_validator(mode="after")
    def _check_bounds(self) -> NormalizedHotspot:
        if self.x + self.width > 1.0 + COORD_EPSILON:
            raise ValueError(f"Hotspot {self.id!r} exceeds horizontal [0, 1] bounds")
        if self.y + self.height > 1.0 + COORD_EPSILON:
            raise ValueError(f"Hotspot {self.id!r} exceeds vertical [0, 1] bounds")
        return self


class SlotPlaceholderMeta(StrictContractModel):
    """Procedural zero-copyright placeholder metadata for a slot."""

    label: str = Field(min_length=1)
    colorGroup: str = Field(min_length=1)
    symbol: str | None = None
    descriptionTemplate: str | None = None


class SlotSafeArea(StrictContractModel):
    """Safe inset margin for 2D artwork/card rendering."""

    inset: float = Field(ge=0.0, le=0.5, allow_inf_nan=False)


class Model3dMeta(StrictContractModel):
    """Physical normalization metadata required for `model-3d` slots."""

    boundsCm: tuple[float, float, float]
    upAxis: Literal["Y", "Z"]
    pivot: Literal["bottom-center", "center"]
    allowedFormats: list[Literal["glb", "gltf"]] = Field(min_length=1)
    maxTriangles: int | None = Field(default=None, gt=0)

    @field_validator("boundsCm")
    @classmethod
    def _check_bounds_positive(
        cls, value: tuple[float, float, float]
    ) -> tuple[float, float, float]:
        for axis_val in value:
            if not math.isfinite(axis_val) or axis_val <= 0:
                raise ValueError(f"boundsCm values must be finite positive numbers, got {value!r}")
        return value

    @field_validator("allowedFormats")
    @classmethod
    def _check_unique_formats(
        cls, value: list[Literal["glb", "gltf"]]
    ) -> list[Literal["glb", "gltf"]]:
        if len(set(value)) != len(value):
            raise ValueError("allowedFormats must not contain duplicates")
        return value


class AssetSlotSpec(StrictContractModel):
    """Single 2D/3D asset slot definition aligned with `@factory/asset-kit`."""

    slotId: str = Field(min_length=1)
    assetType: AssetType
    aspectRatio: float = Field(gt=0.0, allow_inf_nan=False)
    allowedRenderModes: list[RenderMode] = Field(min_length=1)
    placeholder: SlotPlaceholderMeta
    hotspots: list[NormalizedHotspot] | None = None
    safeArea: SlotSafeArea | None = None
    model3dMeta: Model3dMeta | None = None

    @field_validator("slotId")
    @classmethod
    def _check_slot_id(cls, value: str) -> str:
        if not is_valid_slot_id(value):
            raise ValueError(
                f"slotId {value!r} must be a safe identifier without path traversal"
            )
        return value

    @field_validator("allowedRenderModes")
    @classmethod
    def _check_unique_render_modes(cls, value: list[RenderMode]) -> list[RenderMode]:
        if len(set(value)) != len(value):
            raise ValueError("allowedRenderModes must not contain duplicates")
        return value

    @model_validator(mode="after")
    def _check_model3d_and_hotspots(self) -> AssetSlotSpec:
        if self.assetType == "model-3d" and self.model3dMeta is None:
            raise ValueError(
                f'Slot "{self.slotId}" with assetType "model-3d" requires model3dMeta'
            )
        if self.hotspots is not None:
            seen: set[str] = set()
            for hotspot in self.hotspots:
                if hotspot.id in seen:
                    raise ValueError(
                        f'Duplicate hotspot id "{hotspot.id}" in slot "{self.slotId}"'
                    )
                seen.add(hotspot.id)
        return self


class SlotsFile(StrictContractModel):
    """Schema for `games/<id>/assets/slots.json`."""

    gameId: str
    schemaVersion: Literal[1] = 1
    defaultStrings: dict[str, str]
    slots: list[AssetSlotSpec]

    @field_validator("gameId")
    @classmethod
    def _check_game_id(cls, value: str) -> str:
        return validate_game_id(value)

    @model_validator(mode="after")
    def _check_unique_slot_ids(self) -> SlotsFile:
        seen: set[str] = set()
        for slot in self.slots:
            if slot.slotId in seen:
                raise ValueError(f'Duplicate slotId "{slot.slotId}" in SlotsFile')
            seen.add(slot.slotId)
        return self


class DeThemeMappingEntry(StrictContractModel):
    """Private mapping from a neutral key to original commercial/source terms."""

    key: str = Field(min_length=1)
    neutralLabel: str = Field(min_length=1)
    originalTerms: list[str] = Field(min_length=1)
    category: str = Field(default="entity", min_length=1)


class DeThemeMapLocal(StrictContractModel):
    """Strictly private schema for `games/<id>/rules/kb/de-theme-map.local.json`."""

    gameId: str
    schemaVersion: Literal[1] = 1
    forbiddenTerms: list[str] = Field(default_factory=list)
    mappings: list[DeThemeMappingEntry] = Field(default_factory=list)

    @field_validator("gameId")
    @classmethod
    def _check_game_id(cls, value: str) -> str:
        return validate_game_id(value)

    def all_forbidden_terms(self) -> list[str]:
        """Return deduplicated non-empty proper nouns to block from public files."""
        seen: set[str] = set()
        terms: list[str] = []
        raw_terms = [*self.forbiddenTerms]
        for mapping in self.mappings:
            raw_terms.extend(mapping.originalTerms)
        for term in raw_terms:
            cleaned = term.strip()
            if cleaned and cleaned not in seen:
                seen.add(cleaned)
                terms.append(cleaned)
        return terms
