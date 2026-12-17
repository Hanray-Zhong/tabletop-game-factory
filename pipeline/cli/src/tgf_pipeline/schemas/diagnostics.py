"""Pydantic models aligned with `@factory/core` `DiagnosticsBundle` and `ReplaySnapshot`."""

from __future__ import annotations

import re
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, model_validator

from tgf_pipeline.schemas.kb import RenderMode
from tgf_pipeline.schemas.state import StrictContractModel

DiagnosticLogLevel = Literal["debug", "info", "warn", "error"]
DiagnosticSource = Literal["server", "client", "game", "playtest"]
DiagnosticsMode = Literal["solo", "online"]

DATA_URI_RE = re.compile(r"\bdata:[a-z0-9.+-]+/[a-z0-9.+-]+[;,]|data:image\b", re.IGNORECASE)

PRIVATE_PAYLOAD_KEYS: frozenset[str] = frozenset(
    {
        "strings",
        "stringsjson",
        "privatestrings",
        "images",
        "imagedata",
        "imageuri",
        "imageurl",
        "datauri",
        "thumbnail",
        "icondata",
        "packdata",
    }
)


def _assert_privacy_safe(value: Any, path: str, *, check_private_keys: bool = True) -> None:
    if isinstance(value, str):
        if DATA_URI_RE.search(value):
            raise ValueError(f"Field {path!r} must not contain data: URIs")
        return
    if isinstance(value, list):
        for idx, item in enumerate(value):
            _assert_privacy_safe(item, f"{path}[{idx}]", check_private_keys=check_private_keys)
        return
    if isinstance(value, dict):
        for key, item in value.items():
            key_str = str(key)
            if check_private_keys and key_str.lower() in PRIVATE_PAYLOAD_KEYS:
                raise ValueError(f"Forbidden private key {key_str!r} detected at {path!r}")
            _assert_privacy_safe(item, f"{path}.{key_str}", check_private_keys=check_private_keys)


class ActivePackMeta(StrictContractModel):
    """Whitelisted active asset pack metadata (no binary payloads or private strings)."""

    packId: str = Field(min_length=1)
    renderMode: RenderMode


class GameConfigModel(BaseModel):
    """Generic game config allowing game-specific option fields."""

    model_config = ConfigDict(extra="allow")

    playerIds: list[str] = Field(min_length=1)
    options: dict[str, Any] | None = None


class GameActionModel(BaseModel):
    """Generic game action allowing game-specific action fields."""

    model_config = ConfigDict(extra="allow")

    type: str = Field(min_length=1)
    payload: Any = None


class ReplayActionEntry(StrictContractModel):
    """Single action step inside `ReplaySnapshot.actionLog`."""

    actorId: str = Field(min_length=1)
    action: GameActionModel
    stateHashAfter: str | None = None


class BugReplayRecord(StrictContractModel):
    """Privacy-safe replay snapshot matching `@factory/core` `ReplaySnapshot`."""

    schemaVersion: Literal[1] = 1
    gameId: str = Field(min_length=1)
    config: GameConfigModel
    seed: str
    actionLog: list[ReplayActionEntry]
    finalStateHash: str = Field(min_length=1)
    activePackMeta: ActivePackMeta | None = None

    @model_validator(mode="after")
    def _check_privacy_compliance(self) -> BugReplayRecord:
        _assert_privacy_safe(self.model_dump(mode="python"), "replay", check_private_keys=True)
        return self


ReplaySnapshot = BugReplayRecord


class ViewportInfo(StrictContractModel):
    """Browser viewport dimensions and device pixel ratio."""

    width: float = Field(ge=0.0, allow_inf_nan=False)
    height: float = Field(ge=0.0, allow_inf_nan=False)
    dpr: float = Field(ge=0.0, allow_inf_nan=False)


class DiagnosticLogEntry(StrictContractModel):
    """Redacted client/server/game/playtest log entry."""

    ts: str
    level: DiagnosticLogLevel
    source: DiagnosticSource
    event: str
    message: str
    clientSessionId: str | None = None
    requestId: str | None = None
    roomCode: str | None = None
    gameId: str | None = None
    playerId: str | None = None
    errorCode: str | None = None
    stack: str | None = None
    meta: dict[str, Any] | None = None


class DiagnosticsBundleSummary(StrictContractModel):
    """Summary counters for client logs inside `DiagnosticsBundle`."""

    totalClientLogs: int = Field(ge=0)
    errorCount: int = Field(ge=0)
    warnCount: int = Field(ge=0)


class DiagnosticsBundle(StrictContractModel):
    """Privacy-safe diagnostics bundle matching `@factory/core` `DiagnosticsBundle`."""

    schemaVersion: Literal[1] = 1
    exportedAt: str = Field(min_length=1)
    clientSessionId: str = Field(min_length=1)
    gameId: str = Field(min_length=1)
    mode: DiagnosticsMode
    roomCode: str | None = None
    scenarioId: str | None = None
    viewport: ViewportInfo
    activePackMeta: ActivePackMeta | None = None
    replay: BugReplayRecord | None = None
    clientLogs: list[DiagnosticLogEntry]
    summary: DiagnosticsBundleSummary

    @model_validator(mode="after")
    def _check_privacy_compliance(self) -> DiagnosticsBundle:
        if self.mode == "online" and self.replay is not None:
            raise ValueError('DiagnosticsBundle with mode="online" must have replay=None')
        _assert_privacy_safe(
            self.model_dump(mode="python"),
            "diagnostics",
            check_private_keys=False,
        )
        return self
