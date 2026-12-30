"""Antigravity `run_workflow` script for Stage 0 parallel rulebook & entity localization.

Triggered when Stage 0 core documents total `>= 16` pages or localizable entities `>= 40`.
Features deterministic hybrid PDF pre-extraction (full-page lossless PNG + text + per-page
quality diagnostics), independent read-only multimodal verification with bounded auto-retry,
opt-in narrative document extraction, batched resumable sharding, canonical `stats`
normalization, deterministic catalog merge, and conditional `pro` repair fallback.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

_RUNTIME = globals()

PARALLEL_CORE_PAGES_THRESHOLD = 16
PARALLEL_ENTITY_THRESHOLD = 40
DEFAULT_BATCH_SIZE = 6
MAX_SHARD_RETRIES = 2
DEFAULT_MAX_RENDER_PAGES: int | None = None
DEFAULT_RULE_PAGE_CHUNK_SIZE = 20


def _load_sibling_module(mod_name: str, candidates: list[Path | None], label: str) -> Any:
    for path in candidates:
        if path is not None and not path.is_symlink() and path.is_file():
            spec = importlib.util.spec_from_file_location(mod_name, path)
            if spec and spec.loader:
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                return mod
    raise FileNotFoundError(f"Cannot locate {label}")


def _load_repo_discovery() -> Any:
    sf = _RUNTIME.get("__file__")
    cands = [
        Path(sf).resolve().parent / "repo_discovery.py" if isinstance(sf, str) and sf else None,
        Path.cwd().resolve() / "pipeline" / "antigravity" / "workflows" / "repo_discovery.py",
    ]
    return _load_sibling_module("_tgf_repo_discovery", cands, "repo_discovery.py")


def _load_localize_ops() -> Any:
    sf = _RUNTIME.get("__file__")
    rel = Path("cli") / "src" / "tgf_pipeline" / "intake" / "localize_ops.py"
    parents = Path(sf).resolve().parents if isinstance(sf, str) and sf else ()
    cands = [
        parents[2] / rel if len(parents) > 2 else None,
        Path.cwd().resolve() / "pipeline" / rel,
    ]
    return _load_sibling_module("_tgf_localize_ops", cands, "localize_ops.py")


_DISCOVERY, _OPS = _load_repo_discovery(), _load_localize_ops()
VALID_DEPTHS, DEFAULT_DEPTH = _OPS.VALID_DEPTHS, _OPS.DEFAULT_DEPTH
VALID_RENDER_MODES, DEFAULT_RENDER_MODE = _OPS.VALID_RENDER_MODES, _OPS.DEFAULT_RENDER_MODE
VALID_VERIFY_SCOPES, DEFAULT_VERIFY_SCOPE = _OPS.VALID_VERIFY_SCOPES, _OPS.DEFAULT_VERIFY_SCOPE
VALID_VERIFY_MODELS, DEFAULT_VERIFY_MODEL = _OPS.VALID_VERIFY_MODELS, _OPS.DEFAULT_VERIFY_MODEL
SHARD_RESULT_SCHEMA = _OPS.SHARD_RESULT_SCHEMA
RULE_VERIFIER_SCHEMA = _OPS.RULE_VERIFIER_SCHEMA
MERGE_CATALOG_SCHEMA = _OPS.MERGE_CATALOG_SCHEMA
CANONICAL_STATS_KEYS = _OPS.CANONICAL_STATS_KEYS
build_entity_shards, build_rule_shards = _OPS.build_entity_shards, _OPS.build_rule_shards
_build_locked_term_patterns = _OPS.build_locked_term_patterns
_validate_rule_shard, _validate_entity_shard = _OPS.validate_rule_shard, _OPS.validate_entity_shard
_normalize_entity_stats = _OPS.normalize_entity_stats
_build_safe_narrative_notes = _OPS.build_safe_narrative_notes
_merge_localized_catalog = _OPS.merge_localized_catalog
_format_verifier_findings = _OPS.format_verifier_findings
_build_rule_doc_prompt = _OPS.build_rule_doc_prompt
_build_rule_verifier_prompt = _OPS.build_rule_verifier_prompt
_build_repair_catalog_prompt = _OPS.build_repair_catalog_prompt
_should_verify_shard = _OPS.should_verify_shard
_build_rule_fingerprint = _OPS.build_rule_fingerprint
_build_verify_report_entry = _OPS.build_verify_report_entry
_resolve_glossary_context = _OPS.resolve_glossary_context


def _build_entity_shard_prompt(
    output_dir: Path, shard: dict[str, Any], out_path: Path, comps: list[str],
    *, depth: str = DEFAULT_DEPTH,
) -> str:
    return _OPS.build_entity_shard_prompt(
        output_dir, shard, out_path, comps, canonical_stats_keys=CANONICAL_STATS_KEYS, depth=depth
    )


def _resolve_platform_root(repo_root: Path, explicit: str | Path | None = None) -> Path:
    return _DISCOVERY.resolve_platform_root(repo_root, explicit, script_file=_RUNTIME.get("__file__"))


def _resolve_workflow_repo_root(workflow_args: dict[str, Any]) -> Path:
    return _DISCOVERY.resolve_workflow_repo_root(workflow_args)


def _build_cli_cmd(repo_root: Path, args: list[str], platform_root: Path | None = None) -> list[str]:
    return _DISCOVERY.build_cli_cmd(
        repo_root, args, platform_root=platform_root, script_file=_RUNTIME.get("__file__")
    )


def _build_python_cmd(
    repo_root: Path, args: list[str], platform_root: Path | None = None
) -> list[str]:
    return _DISCOVERY.build_python_cmd(
        repo_root, args, platform_root=platform_root, script_file=_RUNTIME.get("__file__")
    )


def _resolve_output_dir(repo_root: Path, workflow_args: dict[str, Any]) -> Path:
    raw = workflow_args.get("output_dir")
    if not isinstance(raw, (str, Path)) or not str(raw).strip():
        raise ValueError("`output_dir` is required and must point to the Stage 0 intake directory.")
    cand = Path(str(raw)).expanduser()
    return cand.resolve() if cand.is_absolute() else (repo_root / cand).resolve()


def _load_json_file(path: Path, label: str) -> dict[str, Any]:
    if not path.is_file():
        raise FileNotFoundError(f"Missing Stage 0 {label}: {path}")
    return json.loads(path.read_text(encoding="utf-8"))


def _run_doc_extract(
    repo_root: Path, output_dir: Path, *,
    max_render_pages: int | None = DEFAULT_MAX_RENDER_PAGES,
    render_mode: str = DEFAULT_RENDER_MODE, include_narrative: bool = False,
    narrative_render_mode: str | None = None, platform_root: Path | None = None,
) -> dict[str, dict[str, Any]]:
    cli_args = [
        "-m", "tgf_pipeline.intake.doc_extract",
        "--output", str(output_dir), "--render-mode", render_mode,
    ]
    if max_render_pages is not None:
        cli_args.extend(["--max-render-pages", str(max_render_pages)])
    if include_narrative:
        cli_args.append("--include-narrative")
    if narrative_render_mode is not None:
        cli_args.extend(["--narrative-render-mode", narrative_render_mode])
    cmd = _build_python_cmd(repo_root, cli_args, platform_root=platform_root)
    proc = subprocess.run(cmd, cwd=repo_root, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(f"Stage 0 doc_extract failed ({proc.returncode}): {proc.stderr.strip()}")
    try:
        payload = json.loads(proc.stdout.strip() or "{}")
    except json.JSONDecodeError as exc:
        raise RuntimeError(f"Stage 0 doc_extract emitted invalid JSON: {exc}") from exc
    docs = payload.get("docs")
    if not isinstance(docs, dict):
        raise TypeError(f"Invalid doc_extract payload: expected dict 'docs', got {type(docs)}")
    return docs


def _prepare_core_doc_inputs(
    repo_root: Path, output_dir: Path, manifest: dict[str, Any], *,
    max_render_pages: int | None, render_mode: str = DEFAULT_RENDER_MODE,
    include_narrative: bool = False, narrative_render_mode: str | None = None,
    platform_root: Path | None = None,
) -> dict[str, dict[str, Any]]:
    target_docs: list[tuple[dict[str, Any], str]] = [
        (d, "core") for d in manifest.get("coreDocuments", [])
    ]
    if include_narrative:
        target_docs.extend((d, "narrative") for d in manifest.get("narrativeDocuments", []))
    has_real_pdf = any(
        bool(d.get("materializedPath")) and (output_dir / str(d["materializedPath"])).is_file()
        for d, _ in target_docs
    )
    if not has_real_pdf:
        return {
            str(d["docId"]): {
                "docId": str(d["docId"]), "docGroup": grp, "mode": "missing",
                "renderMode": (narrative_render_mode or render_mode) if grp == "narrative" else render_mode,
                "sourcePath": str(d.get("materializedPath") or ""), "textPath": None,
                "imagePaths": [], "pageImages": [], "pageDiagnostics": [], "oversized": False,
            }
            for d, grp in target_docs
        }
    return _run_doc_extract(
        repo_root, output_dir, max_render_pages=max_render_pages, render_mode=render_mode,
        include_narrative=include_narrative, narrative_render_mode=narrative_render_mode,
        platform_root=platform_root,
    )


async def _run_batched_shards(
    items: list[tuple[Any, Path]], *, batch_size: int, resume: bool, max_retries: int,
    shard_index: dict[str, Any], index_path: Path, fingerprint_fn: Callable[[Any], dict[str, Any]],
    validate_fn: Callable[[Any, Path], tuple[Any, list[str]]],
    prompt_fn: Callable[[Any, Path], str], role_fn: Callable[[Any], str],
    agent_fn: Any, parallel_fn: Any,
    verify_fn: Callable[[Any, Path], Awaitable[tuple[bool, list[str], dict[str, Any] | None]]]
    | None = None,
    reused_verify_fn: Callable[[Any, dict[str, Any]], dict[str, Any]] | None = None,
) -> tuple[list[Any], int, list[str], list[dict[str, Any]]]:
    results: list[Any] = [None] * len(items)
    verify_reports: list[dict[str, Any] | None] = [None] * len(items)
    pending: list[tuple[int, Any, Path, dict[str, Any]]] = []
    reused = 0
    for idx, (meta, out_path) in enumerate(items):
        fp = fingerprint_fn(meta)
        if resume and out_path.is_file() and shard_index.get(out_path.name) == fp:
            parsed, errs = validate_fn(meta, out_path)
            if not errs and parsed is not None:
                results[idx] = {
                    "outputPath": out_path.as_posix(), "itemCount": len(parsed),
                    "summary": "reused valid shard", "reused": True,
                }
                if reused_verify_fn is not None:
                    verify_reports[idx] = reused_verify_fn(meta, fp)
                reused += 1
                continue
        pending.append((idx, meta, out_path, fp))

    shard_errors: list[str] = []

    async def _run_one(
        entry: tuple[int, Any, Path, dict[str, Any]]
    ) -> tuple[int, Any, list[str], Path, dict[str, Any], dict[str, Any] | None]:
        idx, meta, out_path, fp = entry
        base_prompt, role = prompt_fn(meta, out_path), role_fn(meta)
        last_res: Any = None
        last_errs: list[str] = []
        last_verify: dict[str, Any] | None = None
        err_source = "确定性校验"
        for attempt in range(max_retries + 1):
            prompt = (
                base_prompt if attempt == 0 else (
                    f"{base_prompt}\n\n【第 {attempt} 次校验修复指令】上一次输出 "
                    f"`{out_path.as_posix()}` 未通过{err_source}，请逐条修正后覆写同一文件：\n"
                    + "\n".join(f"- {e}" for e in last_errs[:20])
                )
            )
            last_res = await agent_fn(
                prompt=prompt, schema=SHARD_RESULT_SCHEMA, role=role, model="flash"
            )
            _, det_errs = validate_fn(meta, out_path)
            if det_errs:
                last_errs, err_source = det_errs, "确定性校验"
                continue
            if verify_fn is not None:
                v_passed, v_errs, v_report = await verify_fn(meta, out_path)
                if v_report is not None:
                    last_verify = {**v_report, "attempts": attempt + 1}
                if not v_passed:
                    last_errs, err_source = v_errs, "独立多模态页图比对复审"
                    continue
            return idx, last_res, [], out_path, fp, last_verify
        return idx, last_res, [f"[{role}] {e}" for e in last_errs], out_path, fp, last_verify

    index_dirty = False
    for off in range(0, len(pending), batch_size):
        batch_out = await parallel_fn(pending[off : off + batch_size], _run_one)
        for idx, res, errs, out_path, fp, v_rep in batch_out:
            results[idx], verify_reports[idx] = res, v_rep
            if not errs:
                shard_index[out_path.name] = fp
            else:
                shard_index.pop(out_path.name, None)
                shard_errors.extend(errs)
            index_dirty = True
    if index_dirty:
        _OPS.atomic_write_json(index_path, shard_index)
    return results, reused, shard_errors, [r for r in verify_reports if r is not None]


def _run_intake_validate(
    repo_root: Path, output_dir: Path, *, allow_draft_glossary: bool = False,
    platform_root: Path | None = None,
) -> tuple[int, dict[str, Any]]:
    cli_args = ["intake-validate", "--output", str(output_dir)]
    if allow_draft_glossary:
        cli_args.append("--allow-draft-glossary")
    proc = subprocess.run(
        _build_cli_cmd(repo_root, cli_args, platform_root=platform_root),
        cwd=repo_root, capture_output=True, text=True, check=False,
    )
    raw = proc.stdout.strip() or proc.stderr.strip()
    try:
        payload = json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        payload = {"passed": False, "errors": [raw], "warnings": []}
    return proc.returncode, payload


async def main(workflow_args: dict[str, Any]) -> dict[str, Any]:
    """Execute batched resumable Stage 0 localization, AI visual verification, and validation."""
    agent_fn, parallel_fn = _RUNTIME["agent"], _RUNTIME["parallel"]
    phase_fn = _RUNTIME.get("phase", lambda _name: None)
    log_fn = _RUNTIME.get("log", lambda *_args: None)

    repo_root = _resolve_workflow_repo_root(workflow_args)
    explicit_plat = workflow_args.get("platform_root")
    platform_root = _resolve_platform_root(repo_root, explicit_plat)
    output_dir = _resolve_output_dir(repo_root, workflow_args)
    opts = _OPS.parse_localize_options(
        workflow_args, valid_depths=VALID_DEPTHS, default_depth=DEFAULT_DEPTH,
        valid_render_modes=VALID_RENDER_MODES, default_render_mode=DEFAULT_RENDER_MODE,
        default_shard_size=PARALLEL_ENTITY_THRESHOLD, default_batch_size=DEFAULT_BATCH_SIZE,
        default_max_retries=MAX_SHARD_RETRIES, default_max_render_pages=DEFAULT_MAX_RENDER_PAGES,
        default_rule_chunk_size=DEFAULT_RULE_PAGE_CHUNK_SIZE,
    )

    manifest = _load_json_file(output_dir / "intake-manifest.json", "manifest")
    state = _load_json_file(output_dir / "meta" / "intake-state.json", "state")
    glossary, glossary_hash, is_locked = _resolve_glossary_context(
        output_dir, state, require_locked=bool(workflow_args.get("require_locked_glossary", False))
    )
    patterns = _build_locked_term_patterns(glossary, include_unlocked=not is_locked)
    comps = list(manifest.get("componentFiles", []))
    shards_dir = output_dir / "meta" / "localize-shards"
    shards_dir.mkdir(parents=True, exist_ok=True)
    index_path = shards_dir / "index.json"
    shard_index = _OPS.load_shard_index(index_path)

    doc_inputs = _prepare_core_doc_inputs(
        repo_root, output_dir, manifest, max_render_pages=opts["max_render_pages"],
        render_mode=opts["render_mode"], include_narrative=opts["include_narrative"],
        narrative_render_mode=opts["narrative_render_mode"],
        platform_root=platform_root if explicit_plat is not None else None,
    )
    all_doc_shards = build_rule_shards(
        output_dir, manifest, doc_inputs,
        page_chunk_size=opts["rule_chunk_size"], include_narrative=opts["include_narrative"],
    )
    core_items = [
        (rs, shards_dir / rs["shardFile"])
        for rs in all_doc_shards if rs.get("docGroup") != "narrative"
    ]
    narr_items = [
        (rs, shards_dir / rs["shardFile"])
        for rs in all_doc_shards if rs.get("docGroup") == "narrative"
    ]

    async def _verify_rule(
        rs: dict[str, Any], out_path: Path
    ) -> tuple[bool, list[str], dict[str, Any] | None]:
        if not _should_verify_shard(
            rs, verify_rules=opts["verify_rules"], verify_scope=opts["verify_scope"]
        ):
            return True, [], _build_verify_report_entry(
                rs, verified=False, reused=False, verdict="SKIPPED", findings=[], summary=""
            )
        v_res = await agent_fn(
            prompt=_build_rule_verifier_prompt(output_dir, rs, out_path),
            schema=RULE_VERIFIER_SCHEMA,
            role=str(rs.get("verifyRole") or f"Intake-Rule-Verify-{rs['docId']}"),
            type_name="research", model=opts["verify_model"],
        )
        passed_v, v_errs = _format_verifier_findings(v_res)
        summary = str(v_res.get("summary") or "") if isinstance(v_res, dict) else ""
        findings = (
            v_res.get("findings")
            if isinstance(v_res, dict)
            and isinstance(v_res.get("findings"), list)
            and (passed_v or v_res.get("findings"))
            else v_errs
        )
        return passed_v, v_errs, _build_verify_report_entry(
            rs, verified=True, reused=False, verdict="PASS" if passed_v else "FAIL",
            findings=findings, summary=summary,
        )

    rule_kw = {
        "batch_size": opts["batch_size"], "resume": opts["resume"],
        "max_retries": opts["max_retries"], "shard_index": shard_index, "index_path": index_path,
        "fingerprint_fn": lambda rs: _build_rule_fingerprint(
            rs, glossary_hash=glossary_hash, opts=opts
        ),
        "validate_fn": lambda rs, p: _validate_rule_shard(p, str(rs["docId"]), patterns),
        "prompt_fn": lambda rs, p: _build_rule_doc_prompt(output_dir, rs, p, comps),
        "role_fn": lambda rs: str(rs["shardRole"]), "agent_fn": agent_fn, "parallel_fn": parallel_fn,
        "verify_fn": _verify_rule,
        "reused_verify_fn": lambda rs, fp: _build_verify_report_entry(
            rs, verified=bool(fp.get("verified")), reused=True,
            verdict="REUSED_PASS" if fp.get("verified") else "SKIPPED", findings=[], summary="reused",
        ),
    }
    rule_results, reused_rules, shard_errors, verify_reports = [], 0, [], []
    if core_items:
        phase_fn("Stage 0: Core Rulebook Localization & Visual Verification")
        rule_results, reused_rules, r_errs, r_vrep = await _run_batched_shards(core_items, **rule_kw)
        shard_errors.extend(r_errs)
        verify_reports.extend(r_vrep)

    narr_results, reused_narrs = [], 0
    if narr_items:
        phase_fn("Stage 0: Narrative Document Localization & Visual Verification")
        narr_results, reused_narrs, n_errs, n_vrep = await _run_batched_shards(narr_items, **rule_kw)
        shard_errors.extend(n_errs)
        verify_reports.extend(n_vrep)

    entity_shards = build_entity_shards(manifest, shard_size=opts["shard_size"])
    entity_items = [(s, shards_dir / f"entities-{s['shardIndex']:02d}.json") for s in entity_shards]
    entity_results, reused_entities = [], 0
    if entity_items:
        phase_fn("Stage 0: Card & Asset Entity Localization")
        entity_results, reused_entities, e_errs, _ = await _run_batched_shards(
            entity_items, batch_size=opts["batch_size"], resume=opts["resume"],
            max_retries=opts["max_retries"], shard_index=shard_index, index_path=index_path,
            fingerprint_fn=lambda s: {
                "kind": "entities", "glossaryHash": glossary_hash, "depth": opts["depth"],
                "expectedIds": [str(i["intakeAssetId"]) for i in s["items"]],
            },
            validate_fn=lambda s, p: _validate_entity_shard(
                p, [str(i["intakeAssetId"]) for i in s["items"]], patterns, depth=opts["depth"]
            ),
            prompt_fn=lambda s, p: _build_entity_shard_prompt(
                output_dir, s, p, comps, depth=opts["depth"]
            ),
            role_fn=lambda s: f"Intake-Entities-{s['shardIndex']:02d}",
            agent_fn=agent_fn, parallel_fn=parallel_fn,
        )
        shard_errors.extend(e_errs)

    verified_count = sum(1 for r in verify_reports if r.get("verified"))
    verify_failures = sum(1 for r in verify_reports if r.get("verdict") == "FAIL")
    verify_report_path: str | None = None
    if core_items or narr_items:
        v_path = shards_dir / "verification-report.json"
        _OPS.atomic_write_json(v_path, {
            "schemaVersion": 1, "sourceName": manifest.get("sourceName"),
            "renderMode": opts["render_mode"], "includeNarrative": opts["include_narrative"],
            "verifyRules": opts["verify_rules"], "verifyScope": opts["verify_scope"],
            "verifyModel": opts["verify_model"], "verifiedShards": verified_count,
            "failedShards": verify_failures, "shards": verify_reports,
        })
        verify_report_path = v_path.relative_to(output_dir).as_posix()

    all_rule_items = [*core_items, *narr_items]
    phase_fn("Stage 0: Merge Localized Catalog")
    merge_result = _merge_localized_catalog(
        output_dir, manifest, glossary_hash, all_rule_items, entity_items, opts["depth"], patterns
    )
    val_kw = {
        "allow_draft_glossary": not is_locked,
        **({"platform_root": platform_root} if explicit_plat is not None else {}),
    }
    phase_fn("Stage 0: Deterministic Intake Validation")
    exit_code, validate_result = _run_intake_validate(repo_root, output_dir, **val_kw)
    passed, repair_invoked = exit_code == 0 and bool(validate_result.get("passed")), False
    if shard_errors or not passed:
        phase_fn("Stage 0: Catalog Repair Fallback")
        repair_invoked = True
        merge_result = await agent_fn(
            prompt=_build_repair_catalog_prompt(
                output_dir, manifest, glossary_hash,
                [p for _, p in all_rule_items], [p for _, p in entity_items],
                shard_errors, list(validate_result.get("errors") or []),
            ),
            schema=MERGE_CATALOG_SCHEMA, role="Intake-Catalog-Repair", model="pro",
        )
        exit_code, validate_result = _run_intake_validate(repo_root, output_dir, **val_kw)
        passed = exit_code == 0 and bool(validate_result.get("passed"))

    total_entities = sum(s["entityCount"] for s in entity_shards)
    next_action = (
        "FIX_INTAKE_VALIDATION"
        if not passed
        else ("INTAKE_VALIDATED" if is_locked else "AWAIT_STAGE0_APPROVAL")
    )
    log_fn(
        f"Stage 0 localize finished: entities={total_entities} depth={opts['depth']} "
        f"render={opts['render_mode']} verified={verified_count} verifyFails={verify_failures} "
        f"narratives={len(narr_results)} locked={is_locked} repair={repair_invoked} passed={passed}"
    )
    return {
        "outputDir": output_dir.as_posix(), "sourceName": manifest.get("sourceName"),
        "glossaryHash": glossary_hash, "glossaryLocked": is_locked,
        "pendingApproval": not is_locked, "depth": opts["depth"], "batchSize": opts["batch_size"],
        "renderMode": opts["render_mode"], "includeNarrative": opts["include_narrative"],
        "verifyRules": opts["verify_rules"], "verifyScope": opts["verify_scope"],
        "verifyModel": opts["verify_model"], "verifiedRuleShards": verified_count,
        "verificationFailures": verify_failures, "verificationReportPath": verify_report_path,
        "ruleShardCount": len(rule_results), "narrativeShardCount": len(narr_results),
        "entityShardCount": len(entity_results), "reusedRuleShards": reused_rules,
        "reusedNarrativeShards": reused_narrs, "reusedEntityShards": reused_entities,
        "shardErrorCount": len(shard_errors), "repairInvoked": repair_invoked,
        "totalEntities": total_entities, "ruleResults": rule_results,
        "narrativeResults": narr_results, "entityResults": entity_results,
        "mergeResult": merge_result, "validateExitCode": exit_code,
        "validateResult": validate_result, "nextAction": next_action,
    }


if "args" in _RUNTIME:
    result = await main(_RUNTIME["args"])  # noqa: F704, PLE1142
    print(json.dumps(result, indent=2, ensure_ascii=False))
