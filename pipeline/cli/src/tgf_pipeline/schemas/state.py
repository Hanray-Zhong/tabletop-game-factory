"""Pydantic models for `.pipeline-state.json` and live pipeline status reports."""

from __future__ import annotations

import re
from datetime import UTC, datetime
from typing import Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator, model_validator

from tgf_pipeline.paths import validate_game_id

PipelinePhase = Literal["A", "B", "C1", "C2", "D"]
GateStage = Literal["B", "C1", "C2", "D"]
FixAttemptKind = Literal["failure", "reset"]
ComplianceProfile = Literal["public-1a", "private-mod"]
COMPLIANCE_PROFILES: tuple[ComplianceProfile, ...] = ("public-1a", "private-mod")

SHA256_RE = re.compile(r"\Asha256:[0-9a-f]{64}\Z")


def utc_now_iso() -> str:
    """Return current UTC timestamp in compact RFC-3339 format."""
    return datetime.now(UTC).isoformat().replace("+00:00", "Z")


def validate_sha256_digest(value: str | None, field_name: str) -> str | None:
    """Validate optional `sha256:<64-lowercase-hex>` string."""
    if value is None:
        return None
    if not SHA256_RE.fullmatch(value):
        raise ValueError(f"{field_name} must match sha256:<64 lowercase hex>, got {value!r}")
    return value


class StrictContractModel(BaseModel):
    """Base contract model forbidding unexpected properties."""

    model_config = ConfigDict(extra="forbid")


class Gate1Lock(StrictContractModel):
    """Approval Gate #1 lock binding Phase A specs and rendering stack."""

    approved: bool = False
    approvedAt: str | None = None
    specHash: str | None = None
    renderingStack: str | None = None

    @field_validator("specHash")
    @classmethod
    def _check_spec_hash(cls, value: str | None) -> str | None:
        return validate_sha256_digest(value, "specHash")

    @model_validator(mode="after")
    def _check_approved_consistency(self) -> Gate1Lock:
        if self.approved and (not self.specHash or not self.approvedAt):
            raise ValueError("Approved gate1 lock requires non-empty specHash and approvedAt")
        return self


class Gate2Lock(StrictContractModel):
    """Approval Gate #2 lock binding Phase C1 prototype sources."""

    approved: bool = False
    approvedAt: str | None = None
    prototypeHash: str | None = None

    @field_validator("prototypeHash")
    @classmethod
    def _check_prototype_hash(cls, value: str | None) -> str | None:
        return validate_sha256_digest(value, "prototypeHash")

    @model_validator(mode="after")
    def _check_approved_consistency(self) -> Gate2Lock:
        if self.approved and (not self.prototypeHash or not self.approvedAt):
            raise ValueError("Approved gate2 lock requires non-empty prototypeHash and approvedAt")
        return self


class Gate3Lock(StrictContractModel):
    """Approval Gate #3 lock recording final playtest sign-off."""

    approved: bool = False
    approvedAt: str | None = None
    appHash: str | None = None
    playtestReportRef: str | None = None

    @field_validator("appHash")
    @classmethod
    def _check_app_hash(cls, value: str | None) -> str | None:
        return validate_sha256_digest(value, "appHash")

    @model_validator(mode="after")
    def _check_approved_consistency(self) -> Gate3Lock:
        if self.approved and not self.approvedAt:
            raise ValueError("Approved gate3 lock requires non-empty approvedAt")
        return self


class FixAttempt(StrictContractModel):
    """Audit record for a gate failure or manual circuit-breaker reset."""

    kind: FixAttemptKind = "failure"
    round: int = Field(ge=0)
    stage: GateStage | None = None
    timestamp: str = Field(min_length=1)
    failureHash: str | None = None
    summary: str = ""

    @field_validator("failureHash")
    @classmethod
    def _check_failure_hash(cls, value: str | None) -> str | None:
        return validate_sha256_digest(value, "failureHash")


class FixLoopState(StrictContractModel):
    """Deterministic fix-loop counter and circuit-breaker state."""

    stage: GateStage | None = None
    round: int = Field(default=0, ge=0)
    maxRounds: int = Field(default=5, ge=1)
    lastFailureHash: str | None = None
    consecutiveSameFailures: int = Field(default=0, ge=0)
    halted: bool = False
    haltedReason: str | None = None
    history: list[FixAttempt] = Field(default_factory=list)

    @field_validator("lastFailureHash")
    @classmethod
    def _check_last_failure_hash(cls, value: str | None) -> str | None:
        return validate_sha256_digest(value, "lastFailureHash")


class PipelineState(StrictContractModel):
    """Persisted state machine document at `games/<gameId>/.pipeline-state.json`."""

    schemaVersion: Literal[1] = 1
    gameId: str
    profile: ComplianceProfile = "public-1a"
    phase: PipelinePhase = "A"
    renderingStack: str | None = None
    gate1: Gate1Lock = Field(default_factory=Gate1Lock)
    gate2: Gate2Lock = Field(default_factory=Gate2Lock)
    gate3: Gate3Lock = Field(default_factory=Gate3Lock)
    fixLoop: FixLoopState = Field(default_factory=FixLoopState)
    lastPassedGates: dict[str, str] = Field(default_factory=dict)
    updatedAt: str = Field(default_factory=utc_now_iso)

    @field_validator("gameId")
    @classmethod
    def _check_game_id(cls, value: str) -> str:
        return validate_game_id(value)


class PipelineStatusReport(StrictContractModel):
    """Computed live status combining persisted state with current filesystem hashes."""

    gameId: str
    stateExists: bool
    profile: ComplianceProfile = "public-1a"
    phase: PipelinePhase
    renderingStack: str | None
    gate1Approved: bool
    gate2Approved: bool
    gate3Approved: bool
    specHashValid: bool
    prototypeHashValid: bool
    liveSpecHash: str | None
    livePrototypeHash: str | None
    liveAppHash: str | None = None
    openAmbiguitiesCount: int = Field(ge=0)
    halted: bool
    haltedReason: str | None
    fixLoopRound: int = Field(ge=0)
    fixLoopMaxRounds: int = Field(ge=1)
    consecutiveSameFailures: int = Field(ge=0)
    canEditRulesSrc: bool
    canEditAppSrc: bool
    lastPassedGates: dict[str, str] = Field(default_factory=dict)
    specErrors: list[str] = Field(default_factory=list)
