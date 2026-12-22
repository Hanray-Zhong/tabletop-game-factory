"""Subparser registration and handlers for Phase A, gates, and Phase D CLI commands."""

from __future__ import annotations

import argparse
from collections.abc import Callable, Sequence
from pathlib import Path
from typing import Any

from tgf_pipeline.gates import (
    prepare_visual_review,
    run_copyright_check,
    run_stage_gate,
    validate_visual_review,
)
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.phase_a import (
    build_fts_index,
    check_readiness,
    ingest_spec,
    parse_sheet_grid,
    prepare_inputs,
    query_kb,
    resolve_ambiguity,
)
from tgf_pipeline.phase_d import ingest_bug_replay
from tgf_pipeline.registry import _parent_main_repo_root
from tgf_pipeline.scaffold import SCAFFOLD_LAYERS, scaffold_game_layer
from tgf_pipeline.schemas import COMPLIANCE_PROFILES

AddCommonFlagsFn = Callable[[argparse.ArgumentParser, bool], None]
EmitFn = Callable[[dict[str, Any], bool, Sequence[str]], None]

WORKFLOW_COMMANDS = frozenset(
    {
        "check-readiness",
        "prepare-inputs",
        "ingest-spec",
        "build-fts",
        "query-kb",
        "resolve-ambiguity",
        "scaffold-game",
        "check-copyright",
        "prepare-visual-review",
        "validate-visual-review",
        "run-gate",
        "ingest-bug-replay",
    }
)


def register_workflow_subparsers(
    subparsers: argparse._SubParsersAction[argparse.ArgumentParser],
    add_common_flags: AddCommonFlagsFn,
) -> None:
    """Attach Phase A, quality gate, and Phase D subcommands to the CLI parser."""
    p_ready = subparsers.add_parser(
        "check-readiness",
        help="Read-only L0/L1/L2 readiness evaluation of private tabletop inputs",
    )
    add_common_flags(p_ready, False)
    p_ready.add_argument("--game", default=None, help="Optional registered gameId")
    p_ready.add_argument(
        "--input-dir",
        type=Path,
        default=None,
        help="Optional explicit private input directory (can be checked before init)",
    )
    p_ready.add_argument(
        "--sheet-grid",
        default=None,
        help="Optional explicit card sprite-sheet grid `<cols>x<rows>` (e.g. `6x3`)",
    )

    p_prep = subparsers.add_parser(
        "prepare-inputs", help="Render PDF pages, slice card sheets, and summarize raw inputs"
    )
    add_common_flags(p_prep, False)
    p_prep.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_prep.add_argument(
        "--input-dir",
        type=Path,
        default=None,
        help="Optional explicit private input directory override",
    )
    p_prep.add_argument(
        "--sheet-grid",
        default=None,
        help="Optional explicit card sprite-sheet grid `<cols>x<rows>` (e.g. `6x3`)",
    )
    p_prep.add_argument(
        "--no-slice-sheets",
        action="store_true",
        help="Skip cropping detected sprite sheets into individual cell PNGs",
    )
    p_prep.add_argument("--dpi", type=int, default=150, help="PDF PNG render DPI (default 150)")
    p_prep.add_argument(
        "--chunk-size", type=int, default=8, help="Page chunk size for parallel planning"
    )

    p_ingest = subparsers.add_parser(
        "ingest-spec",
        help="Validate Phase A draft JSON, write KB/slots, build FTS5, check 1A copyright",
    )
    add_common_flags(p_ingest, False)
    p_ingest.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_ingest.add_argument("--draft", type=Path, required=True, help="Path to phase-a-draft.json")

    p_fts = subparsers.add_parser(
        "build-fts", help="Build or rebuild local SQLite FTS5 index (index.local.sqlite)"
    )
    add_common_flags(p_fts, False)
    p_fts.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")

    p_query = subparsers.add_parser("query-kb", help="Query local SQLite FTS5 knowledge base")
    add_common_flags(p_query, False)
    p_query.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_query.add_argument("--q", required=True, help="Search query string")
    p_query.add_argument("--limit", type=int, default=10, help="Max results (default 10)")

    p_amb = subparsers.add_parser(
        "resolve-ambiguity", help="Resolve an open ambiguity in ambiguities.json"
    )
    add_common_flags(p_amb, False)
    p_amb.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_amb.add_argument(
        "--id", dest="ambiguity_id", required=True, help="Ambiguity ID (e.g. AMB-01)"
    )
    p_amb.add_argument(
        "--resolution", required=True, help="De-themed Simplified Chinese resolution template"
    )

    p_scaf = subparsers.add_parser(
        "scaffold-game",
        help="Generate canonical package.json/tsconfig/vitest configs for a game layer",
    )
    add_common_flags(p_scaf, False)
    p_scaf.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_scaf.add_argument(
        "--layer",
        choices=SCAFFOLD_LAYERS,
        required=True,
        help="Target layer (rules, assets, prototype, or app)",
    )
    p_scaf.add_argument(
        "--force",
        action="store_true",
        help="Overwrite existing package config files",
    )

    p_copy = subparsers.add_parser(
        "check-copyright",
        help="Run dual-profile (public-1a / private-mod) copyright, isolation and n-gram checks",
    )
    add_common_flags(p_copy, False)
    p_copy.add_argument(
        "--game", default=None, help="Optional target gameId (UUID or kebab-case)"
    )
    p_copy.add_argument(
        "--inputs-dir", type=Path, default=None, help="Optional explicit inputs directory override"
    )
    p_copy.add_argument(
        "--profile",
        choices=COMPLIANCE_PROFILES,
        default=None,
        help="Optional compliance profile override (cannot downgrade persisted public-1a)",
    )

    p_vprep = subparsers.add_parser(
        "prepare-visual-review", help="Build C2 visual review task manifest from screenshots"
    )
    add_common_flags(p_vprep, False)
    p_vprep.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_vprep.add_argument(
        "--screenshots-dir", type=Path, required=True, help="Directory containing screenshots"
    )

    p_vval = subparsers.add_parser(
        "validate-visual-review",
        help="Validate visual-review.json against live appHash, V1-V8 veto rules and P0/P1=0",
    )
    add_common_flags(p_vval, False)
    p_vval.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_vval.add_argument("--report", type=Path, default=None, help="Optional report JSON path")
    p_vval.add_argument(
        "--require-tag",
        dest="required_tags",
        action="append",
        default=[],
        help="Required screenshot tag (repeatable)",
    )

    p_gate = subparsers.add_parser(
        "run-gate", help="Run stage quality gate (B/C1/C2/D) with deterministic circuit breaker"
    )
    add_common_flags(p_gate, False)
    p_gate.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_gate.add_argument(
        "--stage", choices=("B", "C1", "C2", "D"), required=True, help="Target stage"
    )
    p_gate.add_argument(
        "--skip-visual",
        action="store_true",
        help="Skip visual/screenshot validation (for non-visual smoke runs only)",
    )
    p_gate.add_argument(
        "--skip-e2e",
        action="store_true",
        help="Skip Playwright / real-shelf Mod E2E checks (for offline unit runs only)",
    )

    p_repro = subparsers.add_parser(
        "ingest-bug-replay",
        help="Validate Phase D DiagnosticsBundle or bug-replay.json and emit regression scaffold",
    )
    add_common_flags(p_repro, False)
    p_repro.add_argument("--game", required=True, help="Target gameId (UUID or kebab-case)")
    p_repro.add_argument("--bundle", type=Path, required=True, help="Path to replay/bundle JSON")
    p_repro.add_argument("--logs-dir", type=Path, default=None, help="Optional data/logs directory")
    p_repro.add_argument("--out-dir", type=Path, default=None, help="Optional output directory")


def _resolve_cli_path(
    raw_path: Path | None,
    repo_root: Path,
    *,
    allow_main_fallback: bool = False,
) -> Path | None:
    """Resolve relative CLI file/dir args against cwd, repo_root, and optional main repo root."""
    if raw_path is None:
        return None
    expanded = raw_path.expanduser()
    if expanded.is_absolute() or expanded.exists():
        return expanded
    repo_candidate = repo_root / expanded
    if repo_candidate.exists():
        return repo_candidate
    if allow_main_fallback:
        main_root = _parent_main_repo_root(repo_root)
        if main_root is not None and (main_root / expanded).exists():
            return main_root / expanded
    return expanded


def dispatch_workflow_command(
    args: argparse.Namespace,
    repo_root: Path,
    emit: EmitFn,
) -> int:
    """Execute Phase A, gate, or Phase D commands."""
    as_json: bool = bool(args.as_json)

    if args.command == "check-readiness":
        grid = parse_sheet_grid(args.sheet_grid) if args.sheet_grid is not None else None
        if args.game:
            target_paths: GamePaths | None = GamePaths(repo_root, args.game)
        else:
            if args.input_dir is None:
                raise ValueError("check-readiness requires at least one of --game or --input-dir")
            target_paths = None
        report = check_readiness(
            target_paths,
            input_dir=args.input_dir,
            repo_root=repo_root,
            sheet_grid=grid,
        )
        lines = [
            f"readiness verdict={report['verdict']} ready={report['ready']} "
            f"inputDir={report['inputDir']}"
        ]
        for check in report["l0Checks"]:
            lines.append(f"  [L0:{check['id']}] {check['status']} — {check['detail']}")
        l1 = report["l1Assets"]
        lines.append(
            f"  [L1] visuals={l1['visualImagesCount']} "
            f"sheetGroups={len(l1['spriteSheetGroups'])} "
            f"detectedCards={l1['totalDetectedCardCells']} "
            f"models3d={l1['models3dCount']}"
        )
        lines.append(f"  [L2] ignored={report['l2Ignored']['count']}")
        for warn in report["warnings"]:
            lines.append(f"  warn: {warn}")
        emit(report, as_json, lines)
        return 0 if report["ready"] else 1

    if args.command == "check-copyright":
        game_id = GamePaths(repo_root, args.game).game_id if args.game else None
        report = run_copyright_check(
            repo_root,
            game_id=game_id,
            inputs_dir_override=_resolve_cli_path(
                args.inputs_dir, repo_root, allow_main_fallback=True
            ),
            profile_override=args.profile,
        )
        payload = report.to_dict()
        lines = [
            f"copyright passed={report.passed} findings={len(report.findings)} "
            f"games={','.join(report.checkedGames) or 'none'}"
        ]
        for finding in report.findings:
            loc = f":{finding.line}" if finding.line is not None else ""
            lines.append(
                f"  [{finding.severity}:{finding.check}] {finding.path}{loc} - {finding.message}"
            )
        emit(payload, as_json, lines)
        return 0 if report.passed else 1

    paths = GamePaths(repo_root, args.game)

    if args.command == "prepare-inputs":
        grid = parse_sheet_grid(args.sheet_grid) if args.sheet_grid is not None else None
        result = prepare_inputs(
            paths,
            dpi=args.dpi,
            chunk_size=args.chunk_size,
            input_dir_override=args.input_dir,
            sheet_grid=grid,
            slice_sheets=not args.no_slice_sheets,
        )
        emit(
            result,
            as_json,
            [
                f"Prepared inputs for {paths.game_id}: pages={result['totalPages']} "
                f"sheetCells={result['totalSpriteSheetCells']} "
                f"hint={result['orchestrationHint']} dir={result['preparedDir']}"
            ],
        )
        return 0

    if args.command == "ingest-spec":
        resolved_draft = _resolve_cli_path(args.draft, repo_root) or args.draft
        result = ingest_spec(
            paths,
            draft_path=resolved_draft,
            copyright_checker=lambda p: run_copyright_check(p.repo_root, game_id=p.game_id),
        )
        emit(
            result,
            as_json,
            [
                f"Ingested Phase A spec for {paths.game_id}: clauses={result['clauseCount']} "
                f"slots={result['slotCount']} openAmbiguities={result['openAmbiguities']} "
                f"ftsRows={result['ftsIndexedRows']}"
            ],
        )
        return 0

    if args.command == "build-fts":
        result = build_fts_index(paths)
        emit(
            result,
            as_json,
            [f"Built FTS5 index for {paths.game_id}: rows={result['indexedRows']}"],
        )
        return 0

    if args.command == "query-kb":
        hits = query_kb(paths, query=args.q, limit=args.limit)
        payload = {"gameId": paths.game_id, "query": args.q, "count": len(hits), "hits": hits}
        lines = [f"query={args.q!r} hits={len(hits)}"] + [
            f"  [{h['source']}:{h['itemId']}] {h['title']} — {h['snippet']}" for h in hits
        ]
        emit(payload, as_json, lines)
        return 0

    if args.command == "resolve-ambiguity":
        result = resolve_ambiguity(
            paths, ambiguity_id=args.ambiguity_id, resolution_template=args.resolution
        )
        emit(
            result,
            as_json,
            [
                f"Resolved {args.ambiguity_id} for {paths.game_id}: "
                f"openAmbiguities={result['openAmbiguities']}"
            ],
        )
        return 0

    if args.command == "scaffold-game":
        result = scaffold_game_layer(paths, layer=args.layer, force=args.force)
        emit(
            result,
            as_json,
            [
                f"Scaffolded {result['packageName']} ({result['targetDir']}): "
                f"created={len(result['createdFiles'])} skipped={len(result['skippedFiles'])}"
            ],
        )
        return 0

    if args.command == "prepare-visual-review":
        resolved_shots = _resolve_cli_path(args.screenshots_dir, repo_root) or args.screenshots_dir
        result = prepare_visual_review(paths, screenshots_dir=resolved_shots)
        emit(
            result,
            as_json,
            [
                f"Prepared visual review task for {paths.game_id}: "
                f"screenshots={len(result['screenshots'])} appHash={result['appHash']}"
            ],
        )
        return 0

    if args.command == "validate-visual-review":
        result = validate_visual_review(
            paths,
            report_path=_resolve_cli_path(args.report, repo_root),
            required_tags=tuple(args.required_tags),
        )
        lines = [
            f"visual-review passed={result['passed']} verdict={result['verdict']} "
            f"appHashMatched={result['appHashMatched']}"
        ] + [f"  error: {err}" for err in result["errors"]]
        emit(result, as_json, lines)
        return 0 if result["passed"] else 1

    if args.command == "run-gate":
        result = run_stage_gate(
            paths,
            stage=args.stage,
            skip_visual=bool(args.skip_visual),
            skip_e2e=bool(args.skip_e2e),
        )
        lines = [
            f"run-gate game={paths.game_id} stage={args.stage} passed={result['passed']} "
            f"halted={result.get('halted', False)}"
        ]
        if result.get("circuitBreakerReportPath"):
            lines.append(f"  circuitBreakerReport={result['circuitBreakerReportPath']}")
        emit(result, as_json, lines)
        return 0 if result["passed"] else 1

    if args.command == "ingest-bug-replay":
        resolved_bundle = _resolve_cli_path(args.bundle, repo_root) or args.bundle
        result = ingest_bug_replay(
            paths,
            bundle_path=resolved_bundle,
            logs_dir=_resolve_cli_path(args.logs_dir, repo_root),
            out_dir=args.out_dir,
        )
        emit(
            result,
            as_json,
            [
                f"Ingested replay for {paths.game_id}: hasReplay={result['hasReplay']} "
                f"dossier={result['dossierPath']} testDraft={result['testDraftPath']}"
            ],
        )
        return 0

    raise ValueError(f"Unsupported workflow command: {args.command}")
