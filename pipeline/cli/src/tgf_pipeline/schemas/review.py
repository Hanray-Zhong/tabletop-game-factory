"""Pydantic models for Phase A draft ingestion and Phase C2 visual review reports."""

from __future__ import annotations

from typing import Literal

from pydantic import Field, field_validator, model_validator

from tgf_pipeline.paths import validate_game_id
from tgf_pipeline.schemas.kb import (
    AmbiguitiesFile,
    ClausesFile,
    DeThemeMapLocal,
    PublicSummaryFile,
    SlotsFile,
)
from tgf_pipeline.schemas.state import StrictContractModel, validate_sha256_digest

VETO_RULE_IDS: tuple[str, ...] = ("V1", "V2", "V3", "V4", "V5", "V6", "V7", "V8")
FEATURE_IDS: tuple[str, ...] = ("F1", "F2", "F3", "F4", "F5", "F6")

VetoRuleId = Literal["V1", "V2", "V3", "V4", "V5", "V6", "V7", "V8"]
FeatureId = Literal["F1", "F2", "F3", "F4", "F5", "F6"]
SeverityLevel = Literal["P0", "P1", "P2", "P3"]
VisualVerdict = Literal["PASS", "PASS_WITH_SUGGESTIONS", "FAIL"]
OrchestrationSuggestion = Literal["sequential", "run_workflow", "swarm_candidate"]
WebResearchAuthority = Literal[
    "official_faq_errata",
    "community_ruling",
    "third_party_cardlist",
]
WebResearchConfidence = Literal["high", "medium", "low"]


class WebResearchEntry(StrictContractModel):
    """Single optional web-researched clarification; raw query/URL stay strictly local-only."""

    researchId: str = Field(min_length=1)
    authorityLevel: WebResearchAuthority
    confidence: WebResearchConfidence = "medium"
    affectedClauseIds: list[str] = Field(min_length=1)
    neutralSummary: str = Field(min_length=1)
    query: str = Field(min_length=1)
    url: str = Field(min_length=1)
    retrievedAt: str = ""

    @field_validator("neutralSummary")
    @classmethod
    def _reject_external_urls_in_summary(cls, value: str) -> str:
        lowered = value.lower()
        if "http://" in lowered or "https://" in lowered:
            raise ValueError(
                "WebResearchEntry.neutralSummary must not contain raw URLs; "
                "store URLs strictly in the private `url` field"
            )
        return value


class RenderingRecommendation(StrictContractModel):
    """Phase A rendering technology stack recommendation."""

    recommendedStack: str = Field(min_length=1)
    category: str = Field(min_length=1)
    rationale: str = Field(min_length=1)
    alternatives: list[str] = Field(default_factory=list)


class ComplexityAssessment(StrictContractModel):
    """Rulebook/entity complexity assessment guiding orchestration choice."""

    rulebookPages: int = Field(default=0, ge=0)
    entityCount: int = Field(default=0, ge=0)
    interactiveModuleCount: int = Field(default=0, ge=0)
    suggestedOrchestration: OrchestrationSuggestion = "sequential"
    notes: str = ""


class MissingComponentItem(StrictContractModel):
    """Missing component or ambiguous physical piece discovered in Phase A."""

    componentId: str = Field(min_length=1)
    description: str = Field(min_length=1)
    severity: Literal["blocking", "optional"] = "blocking"


class PhaseADraftBundle(StrictContractModel):
    """Unified Phase A output bundle produced before `ingest-spec`."""

    schemaVersion: Literal[1] = 1
    gameId: str
    clauses: ClausesFile
    ambiguities: AmbiguitiesFile
    publicSummary: PublicSummaryFile
    slots: SlotsFile
    deThemeMap: DeThemeMapLocal
    stateMachineMermaid: str = ""
    missingComponents: list[MissingComponentItem] = Field(default_factory=list)
    webResearchNotes: list[WebResearchEntry] = Field(default_factory=list)
    renderingRecommendation: RenderingRecommendation
    complexity: ComplexityAssessment = Field(default_factory=ComplexityAssessment)

    @field_validator("gameId")
    @classmethod
    def _check_game_id(cls, value: str) -> str:
        return validate_game_id(value)

    @model_validator(mode="after")
    def _check_matching_game_ids(self) -> PhaseADraftBundle:
        nested = {
            "clauses": self.clauses.gameId,
            "ambiguities": self.ambiguities.gameId,
            "publicSummary": self.publicSummary.gameId,
            "slots": self.slots.gameId,
            "deThemeMap": self.deThemeMap.gameId,
        }
        mismatched = [f"{k}={v!r}" for k, v in nested.items() if v != self.gameId]
        if mismatched:
            raise ValueError(
                f"Mismatched gameId in PhaseADraftBundle (expected {self.gameId!r}): "
                + ", ".join(mismatched)
            )
        seen_research: set[str] = set()
        for entry in self.webResearchNotes:
            if entry.researchId in seen_research:
                raise ValueError(f"Duplicate webResearchNotes researchId {entry.researchId!r}")
            seen_research.add(entry.researchId)
        return self


class ScreenshotEvidence(StrictContractModel):
    """Bound screenshot evidence with cryptographic digest."""

    label: str = Field(min_length=1)
    path: str = Field(min_length=1)
    sha256: str = Field(min_length=1)
    viewport: str | None = None

    @field_validator("sha256")
    @classmethod
    def _check_sha256(cls, value: str) -> str:
        validated = validate_sha256_digest(value, "sha256")
        assert validated is not None
        return validated


class VetoCheckResult(StrictContractModel):
    """Evaluation result for one of the V1-V8 anti-web-form veto red lines."""

    id: VetoRuleId
    passed: bool
    evidence: str = Field(min_length=1)


class FeatureScore(StrictContractModel):
    """Evaluation score for one of the 6 tabletop presentation features (F1-F6)."""

    id: FeatureId
    passed: bool
    score: int = Field(ge=0, le=5)
    notes: str = ""


class VisualFinding(StrictContractModel):
    """Single P0-P3 visual or UX defect finding."""

    severity: SeverityLevel
    title: str = Field(min_length=1)
    description: str = Field(min_length=1)
    screenshotLabel: str | None = None
    vetoRuleId: VetoRuleId | None = None


class VisualReviewReport(StrictContractModel):
    """Structured Phase C2 visual review report enforcing V1-V8 and P0/P1 == 0."""

    schemaVersion: Literal[1] = 1
    gameId: str
    appHash: str
    reviewedAt: str = Field(min_length=1)
    verdict: VisualVerdict
    screenshots: list[ScreenshotEvidence] = Field(min_length=1)
    vetoChecks: list[VetoCheckResult]
    featureChecks: list[FeatureScore] = Field(default_factory=list)
    findings: list[VisualFinding] = Field(default_factory=list)
    summary: str = ""

    @field_validator("gameId")
    @classmethod
    def _check_game_id(cls, value: str) -> str:
        return validate_game_id(value)

    @field_validator("appHash")
    @classmethod
    def _check_app_hash(cls, value: str) -> str:
        validated = validate_sha256_digest(value, "appHash")
        assert validated is not None
        return validated

    @model_validator(mode="after")
    def _check_veto_feature_and_verdict_consistency(self) -> VisualReviewReport:
        seen_vetos: set[str] = set()
        for check in self.vetoChecks:
            if check.id in seen_vetos:
                raise ValueError(f"Duplicate vetoCheck id {check.id!r}")
            seen_vetos.add(check.id)
        missing_vetos = [vid for vid in VETO_RULE_IDS if vid not in seen_vetos]
        if missing_vetos:
            raise ValueError(
                f"VisualReviewReport missing required vetoChecks: {', '.join(missing_vetos)}"
            )

        seen_features: set[str] = set()
        for fcheck in self.featureChecks:
            if fcheck.id in seen_features:
                raise ValueError(f"Duplicate featureCheck id {fcheck.id!r}")
            seen_features.add(fcheck.id)

        counts = self.severity_counts()
        has_blocker = bool(self.failed_veto_ids()) or counts["P0"] > 0 or counts["P1"] > 0
        has_suggestions = counts["P2"] > 0 or counts["P3"] > 0

        if has_blocker:
            expected: VisualVerdict = "FAIL"
        elif has_suggestions:
            expected = "PASS_WITH_SUGGESTIONS"
        else:
            expected = "PASS"

        if self.verdict != expected:
            raise ValueError(
                f"Inconsistent VisualReviewReport verdict {self.verdict!r}: "
                f"expected {expected!r} based on vetoChecks and findings"
            )
        return self

    def failed_veto_ids(self) -> list[str]:
        """Return ordered list of failed V1-V8 veto rule IDs."""
        return [check.id for check in self.vetoChecks if not check.passed]

    def severity_counts(self) -> dict[str, int]:
        """Return count of findings per severity level P0-P3."""
        counts: dict[str, int] = {"P0": 0, "P1": 0, "P2": 0, "P3": 0}
        for finding in self.findings:
            counts[finding.severity] += 1
        return counts

    def is_approved(self) -> bool:
        """Pass only if verdict is PASS or PASS_WITH_SUGGESTIONS."""
        return self.verdict in ("PASS", "PASS_WITH_SUGGESTIONS")
