"""Antigravity `run_workflow` script for Stage 0 parallel rulebook & entity localization.

Triggered when Stage 0 core documents total `>= 16` pages or localizable entities `>= 40`.
Features deterministic core PDF pre-extraction, batched resumable sharding with in-place
validation retries, depth-controlled localization, canonical `stats` normalization,
deterministic catalog merge, and conditional `pro` repair fallback on validation failure.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
from collections.abc import Callable
from pathlib import Path
from typing import Any

_RUNTIME = globals()

PARALLEL_CORE_PAGES_THRESHOLD = 16
PARALLEL_ENTITY_THRESHOLD = 40
DEFAULT_BATCH_SIZE = 6
MAX_SHARD_RETRIES = 2
DEFAULT_MAX_RENDER_PAGES: int | None = None
DEFAULT_RULE_PAGE_CHUNK_SIZE = 20

SHARD_RESULT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "outputPath": {"type": "string"}, "itemCount": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["outputPath", "summary"],
}
MERGE_CATALOG_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "catalogPath": {"type": "string"}, "ruleSummaryCount": {"type": "integer"},
        "entityCount": {"type": "integer"}, "summary": {"type": "string"},
    },
    "required": ["catalogPath", "summary"],
}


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
CANONICAL_STATS_KEYS, build_entity_shards = _OPS.CANONICAL_STATS_KEYS, _OPS.build_entity_shards
build_rule_shards = _OPS.build_rule_shards
_build_locked_term_patterns = _OPS.build_locked_term_patterns
_validate_rule_shard, _validate_entity_shard = _OPS.validate_rule_shard, _OPS.validate_entity_shard
_normalize_entity_stats = _OPS.normalize_entity_stats
_build_safe_narrative_notes = _OPS.build_safe_narrative_notes
_merge_localized_catalog = _OPS.merge_localized_catalog


def _resolve_platform_root(repo_root: Path, explicit: str | Path | None = None) -> Path:
    return _DISCOVERY.resolve_platform_root(repo_root, explicit, script_file=_RUNTIME.get("__file__"))


def _resolve_workflow_repo_root(workflow_args: dict[str, Any]) -> Path:
    return _DISCOVERY.resolve_workflow_repo_root(workflow_args)


def _build_cli_cmd(repo_root: Path, args: list[str], platform_root: Path | None = None) -> list[str]:
    return _DISCOVERY.build_cli_cmd(repo_root, args, platform_root=platform_root, script_file=_RUNTIME.get("__file__"))


def _build_python_cmd(repo_root: Path, args: list[str], platform_root: Path | None = None) -> list[str]:
    return _DISCOVERY.build_python_cmd(repo_root, args, platform_root=platform_root, script_file=_RUNTIME.get("__file__"))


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
    repo_root: Path, output_dir: Path, *, max_render_pages: int | None = DEFAULT_MAX_RENDER_PAGES,
    platform_root: Path | None = None,
) -> dict[str, dict[str, Any]]:
    cli_args = ["-m", "tgf_pipeline.intake.doc_extract", "--output", str(output_dir)]
    if max_render_pages is not None:
        cli_args.extend(["--max-render-pages", str(max_render_pages)])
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
    max_render_pages: int | None, platform_root: Path | None = None,
) -> dict[str, dict[str, Any]]:
    core_docs = list(manifest.get("coreDocuments", []))
    has_real_pdf = any(
        bool(d.get("materializedPath")) and (output_dir / str(d["materializedPath"])).is_file()
        for d in core_docs
    )
    if not has_real_pdf:
        return {
            str(d["docId"]): {
                "docId": str(d["docId"]), "mode": "missing",
                "sourcePath": str(d.get("materializedPath") or ""),
                "textPath": None, "imagePaths": [], "oversized": False,
            }
            for d in core_docs
        }
    return _run_doc_extract(
        repo_root, output_dir, max_render_pages=max_render_pages, platform_root=platform_root
    )


def _fmt_list(paths: list[Path]) -> str:
    return "\n".join(f"- `{p.as_posix()}`" for p in paths) or "- (无)"


def _build_rule_doc_prompt(
    output_dir: Path, shard: dict[str, Any], out_path: Path, comps: list[str],
) -> str:
    raw_pdf = (output_dir / str(shard.get("materializedPath") or "")).as_posix()
    mode = str(shard.get("mode", "missing"))
    pages = int(shard.get("pageCount") or 0)
    span = (
        f"第 {shard['startPage']}–{shard['endPage']} / {pages} 页"
        f"（分片 {shard['chunkIndex']}/{shard['chunkCount']}）"
        if shard.get("chunked")
        else f"共 {pages} 页"
    )
    if mode == "text" and shard.get("textPath"):
        txt_p = (output_dir / str(shard["textPath"])).as_posix()
        oversized_note = (
            "（原始 PDF 体积超大，严禁直接对原始 PDF 调用 `read_file`！）"
            if shard.get("oversized")
            else f"（若需核对图示可按需查阅原 PDF `{raw_pdf}`）"
        )
        src_desc = f"预提取纯文本 `{txt_p}`（{span}）{oversized_note}"
    elif mode == "rendered_pages" and shard.get("imagePaths"):
        imgs = [output_dir / p for p in shard["imagePaths"]]
        tile_note = "，含无损分块切图（`*-t01/t02...` 为同一页的无损分区，须合起来完整阅读）" if shard.get("hasTiledPages") else ""
        trunc_note = "，本次显式启用了页数上限截断" if shard.get("truncated") else ""
        src_desc = f"扫描版无损渲染页图（{span}，共 {len(imgs)} 张图{tile_note}{trunc_note}）：\n{_fmt_list(imgs)}"
    else:
        src_desc = f"核心文档 `{raw_pdf}`（{span}）"
    return (
        f"你是阶段 0 核心规则文档汉化专员（docId=`{shard['docId']}`, role=`{shard.get('role')}`, 范围={span}）。\n"
        f"1. 读取术语表 `{(output_dir / 'glossary.json').as_posix()}`、{src_desc}\n"
        f"   配件文件：\n{_fmt_list([output_dir / p for p in comps])}\n"
        f"2. 按 `LocalizedRuleSummary` 写入 `{out_path.as_posix()}`"
        '（`{"ruleSummaries": [{"sectionId", "titleZh", "summaryZh", "sourceDocId"}]}`，`extra="forbid"`），完整提取本范围全部规则与数值，不得跳页遗漏。\n'
        "3. 严格遵守术语表：`allowEnglishInZh=false` 的英文词及别名"
        "一律译为对应 `zh`，严禁残留未译英文词；禁止改仓库代码或 `glossary.json`。"
    )


def _fmt_shard_item(output_dir: Path, it: dict[str, Any]) -> str:
    file_p = (output_dir / str(it["assetPath"])).as_posix() if it.get("assetPath") else ""
    desc = " ".join(str(it.get("description") or "").split())
    short_desc = f"{desc[:160]}…" if len(desc) > 160 else desc
    desc_part = f", desc={short_desc!r}" if short_desc else ", desc=''"
    loc_part = f", row={it.get('row')}, col={it.get('col')}" if it.get("kind") == "card" else ""
    return (
        f"- `{it['intakeAssetId']}`（kind={it['kind']}, module={it.get('moduleId', '')}, "
        f"deckId={it.get('deckId')}, name={it.get('name', '')!r}{desc_part}{loc_part}, "
        f"copyCount={it['copyCount']}, file=`{file_p}`）"
    )


def _build_entity_shard_prompt(
    output_dir: Path, shard: dict[str, Any], out_path: Path, comps: list[str],
    *, depth: str = DEFAULT_DEPTH,
) -> str:
    item_lines = "\n".join(_fmt_shard_item(output_dir, it) for it in shard["items"])
    keys_csv = ", ".join(CANONICAL_STATS_KEYS)
    depth_rule = (
        "3. 深度模式=`visual-mechanics`：对所有 `desc=''` 的卡牌**必须读取**对应切卡 PNG 提取费用、数值、关键词与具体效果写入 `rulesTextZh`，严禁写「见牌面/以卡面为准」；`stats.localizationDepth` 填 `\"visual-mechanics\"`。"
        if depth == "visual-mechanics"
        else "3. 深度模式=`index`：快速编目索引模式，翻译名称与已有 `desc`；对 `desc=''` 卡牌写明所属牌组/角色定位并置 `stats.localizationDepth=\"index\"`、`stats.needsVisualExtract=true`。"
    )
    return (
        f"你是阶段 0 第 {shard['shardIndex']} 分片卡牌/实体汉化专员（共 {shard['entityCount']} 项，depth=`{depth}`）。\n"
        f"1. 读取锁定术语表 `{(output_dir / 'glossary.json').as_posix()}` 与清单项：\n{item_lines}\n"
        f"   配件表：\n{_fmt_list([output_dir / p for p in comps])}\n"
        f"2. 写入 `{out_path.as_posix()}`（`{{\"entities\": [...]}}`），严格覆盖本分片全部 {shard['entityCount']} 个 `intakeAssetId`（零漏项零多余），每项仅含 `LocalizedEntityEntry` 允许键（`intakeAssetId`, `deckId`, `nameEn`, `nameZh`, `entityType`, `rulesTextZh`, `stats`, `copyCount`），锁词零漏译。\n"
        f"{depth_rule}\n"
        f"4. `stats` 须优先使用标准键名（`{keys_csv}`），严禁自造同义碎片键名。"
    )


def _build_repair_catalog_prompt(
    output_dir: Path, manifest: dict[str, Any], glossary_hash: str,
    rule_paths: list[Path], entity_paths: list[Path],
    shard_errors: list[str], validate_errors: list[str],
) -> str:
    err_lines = "\n".join(f"- {e}" for e in [*shard_errors, *validate_errors][:30]) or "- (无)"
    return (
        f"你是阶段 0 中文化目录修复专员（sourceName=`{manifest['sourceName']}`）。\n"
        f"1. 读取锁定术语表 `{(output_dir / 'glossary.json').as_posix()}`（`glossaryHash`=`{glossary_hash}`）、"
        f"当前目录 `{(output_dir / 'localized-catalog.json').as_posix()}` 与相关分片：\n"
        f"规则分片：\n{_fmt_list(rule_paths)}\n实体分片：\n{_fmt_list(entity_paths)}\n"
        f"2. 必须修复以下校验错误：\n{err_lines}\n"
        f"3. 覆写严格符合 `LocalizedCatalog`（`extra=\"forbid\"`）的 `{(output_dir / 'localized-catalog.json').as_posix()}`，"
        "保证 `glossaryHash` 精确一致、全部 `intakeAssetId` 可溯源且锁定英文词零残留。"
    )


async def _run_batched_shards(
    items: list[tuple[Any, Path]], *, batch_size: int, resume: bool, max_retries: int,
    shard_index: dict[str, Any], index_path: Path, fingerprint_fn: Callable[[Any], dict[str, Any]],
    validate_fn: Callable[[Any, Path], tuple[Any, list[str]]],
    prompt_fn: Callable[[Any, Path], str], role_fn: Callable[[Any], str],
    agent_fn: Any, parallel_fn: Any,
) -> tuple[list[Any], int, list[str]]:
    results: list[Any] = [None] * len(items)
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
                reused += 1
                continue
        pending.append((idx, meta, out_path, fp))

    shard_errors: list[str] = []

    async def _run_one(entry: tuple[int, Any, Path, dict[str, Any]]) -> tuple[int, Any, list[str], Path, dict[str, Any]]:
        idx, meta, out_path, fp = entry
        base_prompt = prompt_fn(meta, out_path)
        role = role_fn(meta)
        last_res: Any = None
        last_errs: list[str] = []
        for attempt in range(max_retries + 1):
            prompt = (
                base_prompt if attempt == 0 else (
                    f"{base_prompt}\n\n【第 {attempt} 次校验修复指令】上一次输出 `{out_path.as_posix()}` "
                    "未通过确定性校验，请逐条修正后覆写同一文件：\n"
                    + "\n".join(f"- {e}" for e in last_errs[:20])
                )
            )
            last_res = await agent_fn(
                prompt=prompt, schema=SHARD_RESULT_SCHEMA, role=role, model="flash"
            )
            _, last_errs = validate_fn(meta, out_path)
            if not last_errs:
                return idx, last_res, [], out_path, fp
        return idx, last_res, [f"[{role}] {e}" for e in last_errs], out_path, fp

    index_dirty = False
    for off in range(0, len(pending), batch_size):
        batch = pending[off : off + batch_size]
        batch_out = await parallel_fn(batch, _run_one)
        for idx, res, errs, out_path, fp in batch_out:
            results[idx] = res
            if not errs:
                shard_index[out_path.name] = fp
                index_dirty = True
            else:
                shard_index.pop(out_path.name, None)
                index_dirty = True
                shard_errors.extend(errs)
    if index_dirty:
        _OPS.atomic_write_json(index_path, shard_index)
    return results, reused, shard_errors


def _run_intake_validate(
    repo_root: Path, output_dir: Path, *, allow_draft_glossary: bool = False,
    platform_root: Path | None = None,
) -> tuple[int, dict[str, Any]]:
    cli_args = ["intake-validate", "--output", str(output_dir)]
    if allow_draft_glossary:
        cli_args.append("--allow-draft-glossary")
    cmd = _build_cli_cmd(repo_root, cli_args, platform_root=platform_root)
    proc = subprocess.run(cmd, cwd=repo_root, capture_output=True, text=True, check=False)
    raw = proc.stdout.strip() or proc.stderr.strip()
    try:
        payload = json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        payload = {"passed": False, "errors": [raw], "warnings": []}
    return proc.returncode, payload


def _resolve_glossary_context(
    output_dir: Path, state: dict[str, Any], *, require_locked: bool
) -> tuple[dict[str, Any], str, bool]:
    glossary_path = output_dir / "glossary.json"
    if not glossary_path.is_file():
        raise RuntimeError(f"Stage 0 glossary.json is missing: {glossary_path}")
    glossary = _load_json_file(glossary_path, "glossary")
    if not isinstance(glossary.get("entries"), list):
        raise TypeError(f"Stage 0 glossary.json has invalid entries list: {glossary_path}")
    live_hash = _OPS.compute_file_sha256_lf(glossary_path)
    is_locked = bool(state.get("glossaryLocked") and state.get("glossaryHash"))
    if is_locked:
        glossary_hash = str(state["glossaryHash"])
        if glossary_hash != live_hash:
            raise RuntimeError(f"Stage 0 locked glossary hash drifted (state={glossary_hash}, live={live_hash}).")
        return glossary, glossary_hash, True
    if require_locked:
        raise RuntimeError(
            f"Stage 0 glossary is not locked. Run `tgf-pipeline intake-lock-glossary --output {output_dir}` first."
        )
    return glossary, live_hash, False


async def main(workflow_args: dict[str, Any]) -> dict[str, Any]:
    """Execute batched resumable Stage 0 localization and deterministic `intake-validate`."""
    agent_fn, parallel_fn = _RUNTIME["agent"], _RUNTIME["parallel"]
    phase_fn = _RUNTIME.get("phase", lambda _name: None)
    log_fn = _RUNTIME.get("log", lambda *_args: None)

    repo_root = _resolve_workflow_repo_root(workflow_args)
    explicit_plat = workflow_args.get("platform_root")
    platform_root = _resolve_platform_root(repo_root, explicit_plat)
    output_dir = _resolve_output_dir(repo_root, workflow_args)
    shard_size = int(workflow_args.get("shard_size", PARALLEL_ENTITY_THRESHOLD))
    batch_size = int(workflow_args.get("batch_size", DEFAULT_BATCH_SIZE))
    depth = str(workflow_args.get("depth", DEFAULT_DEPTH))
    resume = bool(workflow_args.get("resume", True))
    max_retries = int(workflow_args.get("max_shard_retries", MAX_SHARD_RETRIES))
    raw_max_render = workflow_args.get("max_render_pages", DEFAULT_MAX_RENDER_PAGES)
    max_render_pages = None if raw_max_render is None else int(raw_max_render)
    rule_chunk_size = int(workflow_args.get("rule_page_chunk_size", DEFAULT_RULE_PAGE_CHUNK_SIZE))
    if batch_size <= 0:
        raise ValueError(f"batch_size must be positive, got {batch_size}")
    if depth not in VALID_DEPTHS:
        raise ValueError(f"Invalid depth {depth!r}; expected one of {', '.join(VALID_DEPTHS)}")
    if max_retries < 0:
        raise ValueError(f"max_shard_retries must be >= 0, got {max_retries}")
    if max_render_pages is not None and max_render_pages <= 0:
        raise ValueError(f"max_render_pages must be positive or None, got {max_render_pages}")
    if rule_chunk_size <= 0:
        raise ValueError(f"rule_page_chunk_size must be positive, got {rule_chunk_size}")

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
    try:
        raw_idx = json.loads(index_path.read_text(encoding="utf-8")) if index_path.is_file() else {}
        shard_index: dict[str, Any] = raw_idx if isinstance(raw_idx, dict) else {}
    except (OSError, ValueError):
        shard_index = {}

    doc_inputs = _prepare_core_doc_inputs(
        repo_root, output_dir, manifest, max_render_pages=max_render_pages,
        platform_root=platform_root if explicit_plat is not None else None,
    )
    rule_shards = build_rule_shards(output_dir, manifest, doc_inputs, page_chunk_size=rule_chunk_size)
    rule_items = [(rs, shards_dir / rs["shardFile"]) for rs in rule_shards]
    rule_results, reused_rules, shard_errors = [], 0, []
    if rule_items:
        phase_fn("Stage 0: Core Rulebook Localization")
        rule_results, reused_rules, r_errs = await _run_batched_shards(
            rule_items, batch_size=batch_size, resume=resume, max_retries=max_retries,
            shard_index=shard_index, index_path=index_path,
            fingerprint_fn=lambda rs: {
                "kind": "rule", "glossaryHash": glossary_hash, "docId": str(rs["docId"]),
                "startPage": rs["startPage"], "endPage": rs["endPage"], "mode": rs["mode"],
                "textPath": rs.get("textPath"), "imagePaths": rs.get("imagePaths", []),
            },
            validate_fn=lambda rs, p: _validate_rule_shard(p, str(rs["docId"]), patterns),
            prompt_fn=lambda rs, p: _build_rule_doc_prompt(output_dir, rs, p, comps),
            role_fn=lambda rs: str(rs["shardRole"]), agent_fn=agent_fn, parallel_fn=parallel_fn,
        )
        shard_errors.extend(r_errs)

    entity_shards = build_entity_shards(manifest, shard_size=shard_size)
    entity_items = [(s, shards_dir / f"entities-{s['shardIndex']:02d}.json") for s in entity_shards]
    entity_results, reused_entities = [], 0
    if entity_items:
        phase_fn("Stage 0: Card & Asset Entity Localization")
        entity_results, reused_entities, e_errs = await _run_batched_shards(
            entity_items, batch_size=batch_size, resume=resume, max_retries=max_retries,
            shard_index=shard_index, index_path=index_path,
            fingerprint_fn=lambda s: {
                "kind": "entities", "glossaryHash": glossary_hash, "depth": depth,
                "expectedIds": [str(i["intakeAssetId"]) for i in s["items"]],
            },
            validate_fn=lambda s, p: _validate_entity_shard(
                p, [str(i["intakeAssetId"]) for i in s["items"]], patterns, depth=depth
            ),
            prompt_fn=lambda s, p: _build_entity_shard_prompt(output_dir, s, p, comps, depth=depth),
            role_fn=lambda s: f"Intake-Entities-{s['shardIndex']:02d}",
            agent_fn=agent_fn, parallel_fn=parallel_fn,
        )
        shard_errors.extend(e_errs)

    phase_fn("Stage 0: Merge Localized Catalog")
    merge_result = _merge_localized_catalog(
        output_dir, manifest, glossary_hash, rule_items, entity_items, depth, patterns
    )
    val_kw = {"allow_draft_glossary": not is_locked, **({"platform_root": platform_root} if explicit_plat is not None else {})}
    phase_fn("Stage 0: Deterministic Intake Validation")
    exit_code, validate_result = _run_intake_validate(repo_root, output_dir, **val_kw)
    passed, repair_invoked = exit_code == 0 and bool(validate_result.get("passed")), False
    if shard_errors or not passed:
        phase_fn("Stage 0: Catalog Repair Fallback")
        repair_invoked = True
        merge_result = await agent_fn(
            prompt=_build_repair_catalog_prompt(
                output_dir, manifest, glossary_hash,
                [p for _, p in rule_items], [p for _, p in entity_items],
                shard_errors, list(validate_result.get("errors") or []),
            ),
            schema=MERGE_CATALOG_SCHEMA, role="Intake-Catalog-Repair", model="pro",
        )
        exit_code, validate_result = _run_intake_validate(repo_root, output_dir, **val_kw)
        passed = exit_code == 0 and bool(validate_result.get("passed"))

    total_entities = sum(s["entityCount"] for s in entity_shards)
    next_action = "FIX_INTAKE_VALIDATION" if not passed else ("INTAKE_VALIDATED" if is_locked else "AWAIT_STAGE0_APPROVAL")
    log_fn(
        f"Stage 0 localize finished: entities={total_entities} depth={depth} locked={is_locked} "
        f"reused={reused_rules}+{reused_entities} repair={repair_invoked} passed={passed}"
    )
    return {
        "outputDir": output_dir.as_posix(), "sourceName": manifest.get("sourceName"),
        "glossaryHash": glossary_hash, "glossaryLocked": is_locked, "pendingApproval": not is_locked,
        "depth": depth, "batchSize": batch_size, "ruleShardCount": len(rule_results),
        "entityShardCount": len(entity_results), "reusedRuleShards": reused_rules,
        "reusedEntityShards": reused_entities, "shardErrorCount": len(shard_errors),
        "repairInvoked": repair_invoked, "totalEntities": total_entities, "ruleResults": rule_results,
        "entityResults": entity_results, "mergeResult": merge_result, "validateExitCode": exit_code,
        "validateResult": validate_result, "nextAction": next_action,
    }


if "args" in _RUNTIME:
    result = await main(_RUNTIME["args"])  # noqa: F704, PLE1142
    print(json.dumps(result, indent=2, ensure_ascii=False))
