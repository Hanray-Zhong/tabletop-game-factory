"""Stage gates: 1A copyright/n-gram check, C2 visual review gate, and unified runner."""

from __future__ import annotations

from tgf_pipeline.gates.browser_playtest import (
    C1_PLAYTEST_REPORT_NAME,
    C2_PLAYTEST_REPORT_NAME,
    default_playtest_report_path,
    validate_browser_playtest,
)
from tgf_pipeline.gates.copyright import (
    FORBIDDEN_BINARY_EXTENSIONS,
    REQUIRED_GITIGNORE_ENTRIES,
    CopyrightFinding,
    CopyrightReport,
    run_copyright_check,
)
from tgf_pipeline.gates.runner import (
    CommandExecutor,
    GateCheckSpec,
    build_stage_commands,
    run_stage_gate,
    subprocess_executor,
)
from tgf_pipeline.gates.visual import (
    DEFAULT_REQUIRED_VISUAL_TAGS,
    VETO_RED_LINES,
    prepare_visual_review,
    validate_visual_review,
)

__all__ = [
    "C1_PLAYTEST_REPORT_NAME",
    "C2_PLAYTEST_REPORT_NAME",
    "DEFAULT_REQUIRED_VISUAL_TAGS",
    "FORBIDDEN_BINARY_EXTENSIONS",
    "REQUIRED_GITIGNORE_ENTRIES",
    "VETO_RED_LINES",
    "CommandExecutor",
    "CopyrightFinding",
    "CopyrightReport",
    "GateCheckSpec",
    "build_stage_commands",
    "default_playtest_report_path",
    "prepare_visual_review",
    "run_copyright_check",
    "run_stage_gate",
    "subprocess_executor",
    "validate_browser_playtest",
    "validate_visual_review",
]
