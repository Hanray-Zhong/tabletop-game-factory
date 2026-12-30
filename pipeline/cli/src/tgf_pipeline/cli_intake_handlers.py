"""Subparser registration and dispatch for Stage 0 `intake-*` CLI subcommands."""

from __future__ import annotations

import argparse
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any, cast

from tgf_pipeline.intake import (
    confirm_intake_scope,
    lock_glossary,
    materialize_intake,
    record_completeness,
    scan_raw_directory,
    validate_intake,
)
from tgf_pipeline.intake.fs_utils import slugify_id
from tgf_pipeline.mod_repo_registry import resolve_mod_repo_path
from tgf_pipeline.paths import resolve_repo_root
from tgf_pipeline.phase_a import parse_sheet_grid
from tgf_pipeline.schemas.intake import PDF_ROLES, PdfRole

AddCommonFlagsFn = Callable[[argparse.ArgumentParser, bool], None]
EmitFn = Callable[[dict[str, Any], bool, Sequence[str]], None]

INTAKE_COMMANDS = frozenset(
    {
        "intake-scan",
        "intake-confirm-scope",
        "intake-materialize",
        "intake-record-completeness",
        "intake-lock-glossary",
        "intake-validate",
    }
)


def register_intake_subparsers(
    subparsers: argparse._SubParsersAction[argparse.ArgumentParser],
    add_common_flags: AddCommonFlagsFn,
) -> None:
    """Attach Stage 0 `intake-*` subcommands to the CLI parser."""

    def _add(name: str, help_text: str, *, out_required: bool = True) -> argparse.ArgumentParser:
        parser = subparsers.add_parser(name, help=help_text)
        add_common_flags(parser, False)
        if out_required:
            parser.add_argument("--output", type=Path, required=True, help="Stage 0 directory")
        else:
            parser.add_argument(
                "--output",
                type=Path,
                default=None,
                help="Output Stage 0 directory (defaults to <repo_root>/inputs/<slug>)",
            )
        return parser

    p_scan = _add(
        "intake-scan",
        "Scan a raw tabletop directory and emit Stage 0 scan metadata",
        out_required=False,
    )
    p_scan.add_argument(
        "--source", type=Path, required=True, help="Source raw directory (mod or fallback)"
    )

    p_scope = _add(
        "intake-confirm-scope",
        "Confirm target modules, PDF roles, and web-search flag (defaults to all + offline)",
    )
    p_scope.add_argument(
        "--modules",
        default="all",
        help="Comma-separated module IDs or 'all' (default: all)",
    )
    p_scope.add_argument(
        "--doc-role",
        dest="doc_roles",
        action="append",
        default=[],
        help="Override PDF role as <docId>=<role> (repeatable)",
    )
    p_scope.add_argument(
        "--allow-web-search", action="store_true", help="Authorize web search for this session"
    )

    p_mat = _add(
        "intake-materialize",
        "Materialize confirmed Stage 0 scope and slice card sheets",
    )
    p_mat.add_argument(
        "--copy-mode",
        choices=("hardlink", "copy"),
        default="hardlink",
        help="File placement mode (default: hardlink; EXDEV falls back to copy)",
    )
    p_mat.add_argument(
        "--sheet-grid", default=None, help="Explicit fallback sprite-sheet grid <cols>x<rows>"
    )
    p_mat.add_argument(
        "--skip-slice", action="store_true", help="Skip slicing fallback sprite sheets"
    )

    p_comp = _add(
        "intake-record-completeness",
        "Validate completeness-report.json, record L0 waivers, and render Markdown",
    )
    p_comp.add_argument(
        "--waive-l0",
        dest="waive_l0",
        action="append",
        default=[],
        help="Explicit L0 waiver as <itemId>=<reason> (repeatable)",
    )

    _add(
        "intake-lock-glossary",
        "Lock glossary.json entries and persist glossaryHash (post-completion approval)",
    )
    p_val = _add(
        "intake-validate",
        "Validate Stage 0 scope, L0 completeness, glossary lock/draft, and catalog provenance",
    )
    p_val.add_argument(
        "--allow-draft-glossary",
        action="store_true",
        help="Allow unlocked draft glossary.json during pre-approval validation",
    )


def _parse_kv_pairs(raw_items: Sequence[str], flag_name: str) -> list[tuple[str, str]]:
    pairs: list[tuple[str, str]] = []
    for item in raw_items:
        if "=" not in item:
            raise ValueError(f"{flag_name} must use <id>=<value> format, got {item!r}")
        key, val = item.split("=", 1)
        key_s, val_s = key.strip(), val.strip()
        if not key_s or not val_s:
            raise ValueError(f"{flag_name} must provide non-empty key and value, got {item!r}")
        pairs.append((key_s, val_s))
    return pairs


def _resolve_scan_output_dir(args: argparse.Namespace) -> Path:
    if args.output is not None:
        return Path(args.output).expanduser().resolve()
    repo_root_arg = getattr(args, "repo_root", None)
    mod_repo_arg = getattr(args, "mod_repo", None)
    worktree_arg = getattr(args, "worktree", None)
    if repo_root_arg is not None and mod_repo_arg is not None:
        raise ValueError("--repo-root and --mod-repo are mutually exclusive; specify only one.")
    if worktree_arg is not None and mod_repo_arg is None:
        raise ValueError("--worktree requires --mod-repo <alias|default>.")
    repo_root = (
        resolve_mod_repo_path(str(mod_repo_arg), worktree=worktree_arg)
        if mod_repo_arg is not None
        else resolve_repo_root(repo_root_arg)
    )
    resolved_src = Path(args.source).expanduser().resolve()
    return repo_root / "inputs" / slugify_id(resolved_src.name, "intake")


def dispatch_intake_command(args: argparse.Namespace, emit: EmitFn) -> int:
    """Execute one of the Stage 0 `intake-*` CLI commands."""
    as_json = bool(args.as_json)

    if args.command == "intake-scan":
        output_dir = _resolve_scan_output_dir(args)
        report, _ = scan_raw_directory(args.source, output_dir)
        payload = {"outputDir": str(output_dir), **report.model_dump(mode="json")}
        lines = [
            f"intake-scan sourceKind={report.sourceKind} outputDir={output_dir} "
            f"modules={len(report.modules)} docs={len(report.documents)} "
            f"decks={len(report.decks)} assets={len(report.looseAssets)}"
        ] + [f"  warn: {warn}" for warn in report.warnings]
        emit(payload, as_json, lines)
        return 0

    output_dir = Path(args.output).expanduser().resolve()

    if args.command == "intake-confirm-scope":
        modules = [part.strip() for part in str(args.modules).split(",") if part.strip()]
        doc_roles: dict[str, PdfRole] = {}
        for doc_id, role in _parse_kv_pairs(args.doc_roles, "--doc-role"):
            if role not in PDF_ROLES:
                raise ValueError(
                    f"Invalid PDF role {role!r} for {doc_id!r}; "
                    f"expected one of {', '.join(PDF_ROLES)}"
                )
            doc_roles[doc_id] = cast(PdfRole, role)
        state = confirm_intake_scope(
            output_dir,
            modules=modules,
            doc_role_overrides=doc_roles,
            allow_web_search=bool(args.allow_web_search),
        )
        payload = {"outputDir": str(output_dir), **state.model_dump(mode="json")}
        lines = [
            f"intake-confirm-scope confirmed={state.scopeConfirmed} "
            f"modules={','.join(state.selectedModules)} scopeHash={state.scopeHash} "
            f"allowWebSearch={state.allowWebSearch}"
        ]
        emit(payload, as_json, lines)
        return 0

    if args.command == "intake-materialize":
        grid = parse_sheet_grid(args.sheet_grid) if args.sheet_grid is not None else None
        manifest = materialize_intake(
            output_dir,
            copy_mode=args.copy_mode,
            sheet_grid=grid,
            skip_slice=bool(args.skip_slice),
        )
        payload = {"outputDir": str(output_dir), **manifest.model_dump(mode="json")}
        lines = [
            f"intake-materialize sourceKind={manifest.sourceKind} "
            f"copyMode={manifest.effectiveCopyMode} coreDocs={len(manifest.coreDocuments)} "
            f"narrativeDocs={len(manifest.narrativeDocuments)} "
            f"slicedDecks={len(manifest.slicedDecks)} assets={len(manifest.assets)}"
        ] + [f"  warn: {warn}" for warn in manifest.warnings]
        emit(payload, as_json, lines)
        return 0

    if args.command == "intake-record-completeness":
        waivers = _parse_kv_pairs(args.waive_l0, "--waive-l0")
        result = record_completeness(output_dir, waive_l0=waivers)
        payload = {"outputDir": str(output_dir), **result}
        lines = [
            f"intake-record-completeness total={result['totalItems']} "
            f"l0Missing={result['l0MissingCount']} waived={result['waivedL0Count']} "
            f"unwaived={result['unwaivedL0Count']} blocked={result['blocked']}"
        ]
        emit(payload, as_json, lines)
        return 1 if result["blocked"] else 0

    if args.command == "intake-lock-glossary":
        result = lock_glossary(output_dir)
        payload = {"outputDir": str(output_dir), **result}
        lines = [
            f"intake-lock-glossary locked={result['glossaryLocked']} "
            f"entries={result['entryCount']} catalogSynced={result['catalogSynced']} "
            f"glossaryHash={result['glossaryHash']}"
        ]
        emit(payload, as_json, lines)
        return 0

    if args.command == "intake-validate":
        result = validate_intake(
            output_dir, allow_draft_glossary=bool(getattr(args, "allow_draft_glossary", False))
        )
        payload = {"outputDir": str(output_dir), **result}
        summary = result["summary"]
        lines = [
            f"intake-validate passed={result['passed']} "
            f"unwaivedL0={summary['unwaivedL0Count']} "
            f"entities={summary['localizedEntityCount']} "
            f"errors={summary['errorCount']} warnings={summary['warningCount']}"
        ]
        lines.extend(f"  error: {err}" for err in result["errors"])
        lines.extend(f"  warn: {warn}" for warn in result["warnings"])
        emit(payload, as_json, lines)
        return 0 if result["passed"] else 1

    raise ValueError(f"Unsupported intake command: {args.command}")
