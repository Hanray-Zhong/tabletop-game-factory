"""Shared `{{KEY}}` template key extraction and neutral interpolation helpers."""

from __future__ import annotations

import re

TEMPLATE_KEY_RE = re.compile(r"\{\{([A-Za-z0-9_][A-Za-z0-9._-]*)\}\}")
SINGLE_TEMPLATE_KEY_RE = re.compile(r"\A\{\{([A-Za-z0-9_][A-Za-z0-9._-]*)\}\}\Z")


def extract_template_keys(text: str) -> set[str]:
    """Extract all `{{KEY}}` template interpolation keys from text."""
    return set(TEMPLATE_KEY_RE.findall(text))


def render_template(text: str, default_strings: dict[str, str]) -> str:
    """Substitute `{{KEY}}` placeholders with neutral `defaultStrings` labels."""
    return TEMPLATE_KEY_RE.sub(lambda m: default_strings.get(m.group(1), m.group(0)), text)
