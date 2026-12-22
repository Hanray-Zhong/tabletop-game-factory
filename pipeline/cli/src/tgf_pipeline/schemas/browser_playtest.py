"""Pydantic schema for cryptographically bound C1/C2 browser playtest evidence."""

from __future__ import annotations

from typing import Literal

from pydantic import Field, field_validator, model_validator

from tgf_pipeline.paths import validate_game_id
from tgf_pipeline.schemas.review import ScreenshotEvidence, VisualFinding, VisualVerdict
from tgf_pipeline.schemas.state import StrictContractModel, validate_sha256_digest

PlaytestStage = Literal["C1", "C2"]
PlaytestChannel = Literal["browser", "playwright"]
DEFAULT_REQUIRED_ZERO_SCROLL_VIEWPORTS: tuple[str, ...] = ("1440x900", "1280x720")


class BrowserPlaytestReport(StrictContractModel):
    """Structured interactive playtest evidence bound to live prototypeHash / appHash."""

    schemaVersion: Literal[1] = 1
    gameId: str
    stage: PlaytestStage = "C1"
    artifactHash: str
    testedAt: str = Field(min_length=1)
    channel: PlaytestChannel = "browser"
    verdict: VisualVerdict
    guidedTutorialPassed: bool
    tutorialStepsVerified: int = Field(default=0, ge=0)
    zeroScrollViewports: list[str] = Field(default_factory=list)
    consoleErrors: int = Field(default=0, ge=0)
    failedNetworkRequests: int = Field(default=0, ge=0)
    screenshots: list[ScreenshotEvidence] = Field(min_length=1)
    findings: list[VisualFinding] = Field(default_factory=list)
    summary: str = ""

    @field_validator("gameId")
    @classmethod
    def _check_game_id(cls, value: str) -> str:
        return validate_game_id(value)

    @field_validator("artifactHash")
    @classmethod
    def _check_artifact_hash(cls, value: str) -> str:
        validated = validate_sha256_digest(value, "artifactHash")
        assert validated is not None
        return validated

    @model_validator(mode="after")
    def _check_verdict_consistency(self) -> BrowserPlaytestReport:
        if self.guidedTutorialPassed and self.tutorialStepsVerified < 1:
            raise ValueError(
                "guidedTutorialPassed=True requires tutorialStepsVerified >= 1"
            )
        counts = self.severity_counts()
        has_blocker = (
            (not self.guidedTutorialPassed)
            or self.consoleErrors > 0
            or self.failedNetworkRequests > 0
            or counts["P0"] > 0
            or counts["P1"] > 0
        )
        has_suggestions = counts["P2"] > 0 or counts["P3"] > 0

        if has_blocker:
            expected: VisualVerdict = "FAIL"
        elif has_suggestions:
            expected = "PASS_WITH_SUGGESTIONS"
        else:
            expected = "PASS"

        if self.verdict != expected:
            raise ValueError(
                f"Inconsistent BrowserPlaytestReport verdict {self.verdict!r}: "
                f"expected {expected!r} based on tutorial/error counts and findings"
            )
        return self

    def severity_counts(self) -> dict[str, int]:
        """Return counts of findings per severity level P0-P3."""
        counts: dict[str, int] = {"P0": 0, "P1": 0, "P2": 0, "P3": 0}
        for finding in self.findings:
            counts[finding.severity] += 1
        return counts

    def is_approved(self) -> bool:
        """Pass only if verdict is PASS or PASS_WITH_SUGGESTIONS."""
        return self.verdict in ("PASS", "PASS_WITH_SUGGESTIONS")
