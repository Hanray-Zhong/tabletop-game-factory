"""Pytest configuration isolating user-level TGF config so tests never touch ~/.config."""

from __future__ import annotations

from pathlib import Path

import pytest

from tgf_pipeline.paths import USER_CONFIG_ENV_VAR


@pytest.fixture(autouse=True)
def _isolate_user_config_path(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv(USER_CONFIG_ENV_VAR, str(tmp_path / ".tgf-test-user-config.json"))
