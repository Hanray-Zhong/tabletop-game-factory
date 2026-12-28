"""Antigravity `run_workflow` script for Stage 0 parallel rulebook & entity localization.

Triggered when Stage 0 core documents total `>= 16` pages or localizable entities `>= 40`.
Uses `run_workflow` primitives (`phase`, `log`, `await agent(...)`, `await parallel(items, fn)`)
with strict JSON `schema` outputs and deterministic `tgf-pipeline intake-validate`.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
from pathlib import Path
from typing import Any

_RUNTIME = globals()

PARALLEL_CORE_PAGES_THRESHOLD = 16
PARALLEL_ENTITY_THRESHOLD = 40
_SKIPPED_LOOSE_CATEGORIES = frozenset({"ignored_l2", "card_sheet", "card_back"})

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


def _load_repo_discovery() -> Any:
    sf = _RUNTIME.get("__file__")
    cands = [
        Path(sf).resolve().parent / "repo_discovery.py" if isinstance(sf, str) and sf else None,
        Path.cwd().resolve() / "pipeline" / "antigravity" / "workflows" / "repo_discovery.py",
    ]
    for path in cands:
        if path is not None and not path.is_symlink() and path.is_file():
            spec = importlib.util.spec_from_file_location("_tgf_repo_discovery", path)
            if spec and spec.loader:
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                return mod
    raise FileNotFoundError("Cannot locate pipeline/antigravity/workflows/repo_discovery.py")


_DISCOVERY = _load_repo_discovery()


def _resolve_platform_root(repo_root: Path, explicit: str | Path | None = None) -> Path:
    return _DISCOVERY.resolve_platform_root(repo_root, explicit, script_file=_RUNTIME.get("__file__"))


def _resolve_workflow_repo_root(workflow_args: dict[str, Any]) -> Path:
    return _DISCOVERY.resolve_workflow_repo_root(workflow_args)


def _build_cli_cmd(
    repo_root: Path, cli_args: list[str], platform_root: Path | None = None
) -> list[str]:
    return _DISCOVERY.build_cli_cmd(
        repo_root, cli_args, platform_root=platform_root, script_file=_RUNTIME.get("__file__")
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


def build_entity_shards(
    manifest: dict[str, Any], shard_size: int = PARALLEL_ENTITY_THRESHOLD
) -> list[dict[str, Any]]:
    """Collect all localizable deck cards and loose assets into deterministic shards."""
    if shard_size <= 0:
        raise ValueError(f"shard_size must be positive, got {shard_size}")
    entities: list[dict[str, Any]] = [
        {"kind": "card", "intakeAssetId": str(c["intakeAssetId"]),
         "deckId": str(d.get("deckId", "")), "deckName": str(d.get("name", "")),
         "name": str(c.get("nickname", "")), "description": str(c.get("description", "")),
         "copyCount": int(c.get("copyCount", 1)), "assetPath": c.get("facePath")}
        for d in manifest.get("slicedDecks", [])
        for c in d.get("cards", [])
    ]
    entities.extend(
        {"kind": "asset", "intakeAssetId": str(a["intakeAssetId"]), "deckId": None,
         "category": str(a.get("category", "misc")), "name": str(a.get("name", "")),
         "copyCount": 1, "assetPath": a.get("materializedPath")}
        for a in manifest.get("assets", [])
        if str(a.get("category", "")) not in _SKIPPED_LOOSE_CATEGORIES
    )
    return [
        {"shardIndex": i + 1, "entityCount": len(g), "items": g}
        for i, off in enumerate(range(0, len(entities), shard_size))
        for g in (entities[off : off + shard_size],)
    ]


def _fmt_list(paths: list[Path]) -> str:
    return "\n".join(f"- `{p.as_posix()}`" for p in paths) or "- (无)"


def _build_rule_doc_prompt(
    output_dir: Path, doc: dict[str, Any], out_path: Path, comps: list[str]
) -> str:
    doc_path = (output_dir / str(doc.get("materializedPath") or "")).as_posix()
    comp_block = _fmt_list([output_dir / p for p in comps])
    return (
        f"你是阶段 0 核心规则文档汉化专员（docId=`{doc['docId']}`, role=`{doc.get('role')}`）。\n"
        f"1. 读取锁定术语表 `{(output_dir / 'glossary.json').as_posix()}`、核心文档 `{doc_path}`"
        f"（{doc.get('pageCount', 0)} 页）与配件文件：\n{comp_block}\n"
        f"2. 按 `LocalizedRuleSummary` 写入 `{out_path.as_posix()}`"
        '（`{"ruleSummaries": [{"sectionId", "titleZh", "summaryZh", "sourceDocId"}]}`）。\n'
        "3. 严格遵守锁定术语表：`locked=true` 且 `allowEnglishInZh=false` 的英文词及别名"
        "一律译为对应 `zh`，严禁残留未译锁定英文词；禁止改仓库代码或 `glossary.json`。"
    )


def _fmt_shard_item(output_dir: Path, it: dict[str, Any]) -> str:
    file_p = (output_dir / str(it["assetPath"])).as_posix() if it.get("assetPath") else ""
    desc = " ".join(str(it.get("description") or "").split())
    short_desc = f"{desc[:160]}…" if len(desc) > 160 else desc
    desc_part = f", desc={short_desc!r}" if short_desc else ""
    return (
        f"- `{it['intakeAssetId']}`（kind={it['kind']}, deckId={it.get('deckId')}, "
        f"name={it.get('name', '')!r}{desc_part}, copyCount={it['copyCount']}, file=`{file_p}`）"
    )


def _build_entity_shard_prompt(
    output_dir: Path, shard: dict[str, Any], out_path: Path, comps: list[str]
) -> str:
    comp_block = _fmt_list([output_dir / p for p in comps])
    item_lines = "\n".join(_fmt_shard_item(output_dir, it) for it in shard["items"])
    return (
        f"你是阶段 0 第 {shard['shardIndex']} 分片卡牌/实体汉化专员（共 {shard['entityCount']} 项）。\n"
        f"1. 读取锁定术语表 `{(output_dir / 'glossary.json').as_posix()}` 与资产图：\n"
        f"{item_lines}\n配件表：\n{comp_block}\n"
        f"2. 写入 `{out_path.as_posix()}`（`{{\"entities\": [...]}}`），每项匹配 "
        "`LocalizedEntityEntry`（`intakeAssetId`, `deckId`, `nameEn`, `nameZh`, `entityType`, "
        "`rulesTextZh`, `stats`, `copyCount`），原样保留 `intakeAssetId`，锁词零漏译。"
    )


def _build_merge_catalog_prompt(
    output_dir: Path, manifest: dict[str, Any], glossary_hash: str,
    rule_paths: list[Path], entity_paths: list[Path],
) -> str:
    narr_block = (
        "\n".join(
            f"- `{d['docId']}`（role=`{d['role']}`, title=`{d.get('title', '')}`, "
            f"pages={d.get('pageCount', 0)}）"
            for d in manifest.get("narrativeDocuments", [])
        )
        or "- (无)"
    )
    return (
        f"你是阶段 0 中文化目录总合与锁词终审专员（sourceName=`{manifest['sourceName']}`）。\n"
        f"1. 读取锁定术语表 `{(output_dir / 'glossary.json').as_posix()}`"
        f"（`glossaryHash`=`{glossary_hash}`）、\n规则分片：\n{_fmt_list(rule_paths)}\n"
        f"实体分片：\n{_fmt_list(entity_paths)}\n叙事索引清单：\n{narr_block}\n"
        f"2. 合并去重输出严格符合 `LocalizedCatalog`（`extra=\"forbid\"`）的 "
        f"`{(output_dir / 'localized-catalog.json').as_posix()}`：\n"
        f"   - `schemaVersion`: 1，`sourceName`: `{manifest['sourceName']}`，"
        f"`glossaryHash`: `{glossary_hash}`；\n"
        "   - 校验全部 `entities[].intakeAssetId` 归属清单、`narrativeIndexNotes` 仅记录索引、"
        "全文锁定英文术语零漏译，完成后调用 `finish` 返回摘要。"
    )


def _run_intake_validate(
    repo_root: Path, output_dir: Path, *, platform_root: Path | None = None
) -> tuple[int, dict[str, Any]]:
    cmd = _build_cli_cmd(
        repo_root, ["intake-validate", "--output", str(output_dir)], platform_root=platform_root
    )
    proc = subprocess.run(cmd, cwd=repo_root, capture_output=True, text=True, check=False)
    raw = proc.stdout.strip() or proc.stderr.strip()
    try:
        payload = json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        payload = {"passed": False, "errors": [raw], "warnings": []}
    return proc.returncode, payload


async def main(workflow_args: dict[str, Any]) -> dict[str, Any]:
    """Execute parallel Stage 0 localization of core rules & entities and run `intake-validate`."""
    agent_fn, parallel_fn = _RUNTIME["agent"], _RUNTIME["parallel"]
    phase_fn = _RUNTIME.get("phase", lambda _name: None)
    log_fn = _RUNTIME.get("log", lambda *_args: None)

    repo_root = _resolve_workflow_repo_root(workflow_args)
    explicit_plat = workflow_args.get("platform_root")
    platform_root = _resolve_platform_root(repo_root, explicit_plat)
    output_dir = _resolve_output_dir(repo_root, workflow_args)
    shard_size = int(workflow_args.get("shard_size", PARALLEL_ENTITY_THRESHOLD))

    manifest = _load_json_file(output_dir / "intake-manifest.json", "manifest")
    _load_json_file(output_dir / "glossary.json", "glossary")
    state = _load_json_file(output_dir / "meta" / "intake-state.json", "state")
    if not state.get("glossaryLocked") or not state.get("glossaryHash"):
        raise RuntimeError(
            "Stage 0 glossary is not locked. Run `tgf-pipeline intake-lock-glossary --output "
            f"{output_dir}` before running intake_localize.py."
        )
    glossary_hash = str(state["glossaryHash"])
    comps = list(manifest.get("componentFiles", []))
    shards_dir = output_dir / "meta" / "localize-shards"
    shards_dir.mkdir(parents=True, exist_ok=True)

    rule_items = [
        (d, shards_dir / f"rule-{i:02d}.json")
        for i, d in enumerate(manifest.get("coreDocuments", []), 1)
    ]
    rule_results: list[Any] = []
    if rule_items:
        phase_fn("Stage 0: Core Rulebook Localization")
        rule_results = await parallel_fn(
            rule_items,
            lambda it: agent_fn(
                prompt=_build_rule_doc_prompt(output_dir, it[0], it[1], comps),
                schema=SHARD_RESULT_SCHEMA, role=f"Intake-Rule-{it[0]['docId']}", model="flash",
            ),
        )
    entity_shards = build_entity_shards(manifest, shard_size=shard_size)
    entity_items = [(s, shards_dir / f"entities-{s['shardIndex']:02d}.json") for s in entity_shards]
    entity_results: list[Any] = []
    if entity_items:
        phase_fn("Stage 0: Card & Asset Entity Localization")
        entity_results = await parallel_fn(
            entity_items,
            lambda it: agent_fn(
                prompt=_build_entity_shard_prompt(output_dir, it[0], it[1], comps),
                schema=SHARD_RESULT_SCHEMA, role=f"Intake-Entities-{it[0]['shardIndex']:02d}",
                model="flash",
            ),
        )
    phase_fn("Stage 0: Merge Localized Catalog")
    merge_result = await agent_fn(
        prompt=_build_merge_catalog_prompt(
            output_dir, manifest, glossary_hash,
            [p for _, p in rule_items], [p for _, p in entity_items],
        ),
        schema=MERGE_CATALOG_SCHEMA, role="Intake-Catalog-Merge", model="pro",
    )
    phase_fn("Stage 0: Deterministic Intake Validation")
    exit_code, validate_result = (
        _run_intake_validate(repo_root, output_dir, platform_root=platform_root)
        if explicit_plat is not None
        else _run_intake_validate(repo_root, output_dir)
    )
    passed = exit_code == 0 and bool(validate_result.get("passed"))
    total_entities = sum(s["entityCount"] for s in entity_shards)
    log_fn(f"Stage 0 localize finished: entities={total_entities} passed={passed}")
    return {
        "outputDir": output_dir.as_posix(), "sourceName": manifest.get("sourceName"),
        "glossaryHash": glossary_hash, "ruleShardCount": len(rule_results),
        "entityShardCount": len(entity_results), "totalEntities": total_entities,
        "ruleResults": rule_results, "entityResults": entity_results, "mergeResult": merge_result,
        "validateExitCode": exit_code, "validateResult": validate_result,
        "nextAction": "INTAKE_VALIDATED" if passed else "FIX_INTAKE_VALIDATION",
    }


if "args" in _RUNTIME:
    result = await main(_RUNTIME["args"])  # noqa: F704, PLE1142
    print(json.dumps(result, indent=2, ensure_ascii=False))
