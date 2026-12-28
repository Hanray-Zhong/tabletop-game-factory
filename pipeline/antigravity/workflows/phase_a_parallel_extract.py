"""Antigravity `run_workflow` script for Phase A parallel rulebook & card-sheet extraction.

Triggered when `manifest["totalPages"] >= 16` or `manifest["spriteSheets"]` is non-empty.
Uses Antigravity `run_workflow` primitives (`phase`, `log`, `await agent(...)`,
`await parallel(items, fn)`) with strict JSON `schema` outputs and deterministic
`tgf-pipeline ingest-spec`.
"""

from __future__ import annotations

import importlib.util
import json
import subprocess
from pathlib import Path
from typing import Any

# Runtime primitives injected by Antigravity `run_workflow`:
#   args: dict[str, Any]
#   phase(name: str) -> None
#   log(*values: Any) -> None
#   agent(prompt=..., schema=..., role=..., type_name="self", workspace="inherit", model=...)
#   parallel(items: list[Any], fn: Callable[[Any], Awaitable[Any]])
_RUNTIME = globals()

SHEETS_PER_SHARD = 3

CHUNK_RESULT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "outputPath": {"type": "string"},
        "clauseCount": {"type": "integer"},
        "ambiguityCount": {"type": "integer"},
        "slotCandidateCount": {"type": "integer"},
        "summary": {"type": "string"},
    },
    "required": ["outputPath", "summary"],
}

MERGE_RESULT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "draftPath": {"type": "string"},
        "clauseCount": {"type": "integer"},
        "slotCount": {"type": "integer"},
        "openAmbiguityCount": {"type": "integer"},
        "recommendedStack": {"type": "string"},
        "summary": {"type": "string"},
    },
    "required": ["draftPath", "summary"],
}


def _load_manifest(repo_root: Path, game_id: str) -> dict[str, Any]:
    manifest_path = repo_root / "data" / "pipeline" / game_id / "prepared" / "manifest.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(
            f"Prepared manifest not found: {manifest_path}. "
            f"Run `uv run --project pipeline/cli tgf-pipeline prepare-inputs --game {game_id}` first."
        )
    return json.loads(manifest_path.read_text(encoding="utf-8"))


def _build_sheet_batches(
    sprite_sheets: list[dict[str, Any]], batch_size: int = SHEETS_PER_SHARD
) -> list[dict[str, Any]]:
    batches: list[dict[str, Any]] = []
    for offset in range(0, len(sprite_sheets), batch_size):
        group = sprite_sheets[offset : offset + batch_size]
        batches.append(
            {
                "batchIndex": len(batches) + 1,
                "sheets": group,
                "totalCells": sum(int(item.get("nonBlankCells", 0)) for item in group),
            }
        )
    return batches


def _fmt_repo_path(repo_root: Path | None, rel: str) -> str:
    return (repo_root / rel).as_posix() if repo_root is not None else rel


def _detect_profile(repo_root: Path, game_id: str, workflow_args: dict[str, Any]) -> str:
    raw = workflow_args.get("profile")
    if isinstance(raw, str) and raw.strip():
        return raw.strip()
    state_file = repo_root / "games" / game_id / ".pipeline-state.json"
    if state_file.is_file():
        try:
            data = json.loads(state_file.read_text(encoding="utf-8"))
            prof = data.get("profile")
            if isinstance(prof, str) and prof.strip():
                return prof.strip()
        except (OSError, ValueError):
            pass
    return "public-1a"


def _format_narrative_docs(narrative_docs: list[dict[str, Any]]) -> str:
    return "\n".join(
        f"- `{doc.get('docId', '')}`（role=`{doc.get('role', 'narrative_book')}`, "
        f"title=`{doc.get('title', '')}`, pageCount={doc.get('pageCount', 0)}, "
        f"rendered={doc.get('rendered', False)}）"
        for doc in narrative_docs
    )


def _stage0_guidance_block(
    manifest: dict[str, Any], repo_root: Path | None, profile: str
) -> str:
    glossary_rel = manifest.get("glossaryPath")
    catalog_rel = manifest.get("localizedCatalogPath")
    narrative_docs: list[dict[str, Any]] = list(manifest.get("narrativeDocuments") or [])
    if not glossary_rel and not catalog_rel and not narrative_docs:
        return ""
    lines = ["\n阶段 0 产物参考（自动检测到 Stage 0 桥接信息）："]
    if glossary_rel or catalog_rel:
        if isinstance(glossary_rel, str) and glossary_rel:
            lines.append(f"- 锁定术语表：`{_fmt_repo_path(repo_root, glossary_rel)}`")
        if isinstance(catalog_rel, str) and catalog_rel:
            lines.append(f"- 中文化目录：`{_fmt_repo_path(repo_root, catalog_rel)}`")
        if profile == "private-mod":
            lines.append(
                "- 当前合规档位为 `private-mod`：直接复用锁定术语表中的正式中文译名与"
                "中文化目录中的规则机制/卡牌参数，保持全套译名一致并保留 `StringResolver` 键结构；"
                "仍严禁将任何官方图片、PDF 或 3D 模型写入可入库目录。"
            )
        else:
            lines.append(
                "- 当前合规档位为 `public-1a`：将锁定术语表中的官方英文词与中文译名全部归入 "
                "`deThemeMap` / `deThemeMappings`（防止泄露），公共字段仅写去主题化中性中文与 "
                "`{{KEY}}` 占位；可借助中文化目录提取机制与数值，严禁在公共字段保留原版专有名词。"
            )
    if narrative_docs:
        lines.append(
            "- 以下叙事/剧本/战役类文档已由阶段 0 刻意跳过逐页渲染（`rendered=False`），"
            "**不得误报为缺失规则书**，仅在必要时作索引参考："
        )
        lines.append(_format_narrative_docs(narrative_docs))
    return "\n".join(lines) + "\n"


def _build_chunk_prompt(
    game_id: str,
    chunk: dict[str, Any],
    manifest: dict[str, Any],
    chunk_out_rel: str,
    *,
    repo_root: Path | None = None,
    profile: str = "public-1a",
) -> str:
    image_list = (
        "\n".join(f"- `{_fmt_repo_path(repo_root, p)}`" for p in chunk.get("imagePaths", []))
        or "- (无页图，仅文本)"
    )
    repo_line = f"目标仓库根目录：`{repo_root}`\n" if repo_root is not None else ""
    stage0_block = _stage0_guidance_block(manifest, repo_root, profile)
    compliance_tail = (
        "当前为 `private-mod` 档位：允许复用锁定术语表中的正式中文译名，但仍严禁照搬原书长句、"
        "严禁将官方媒体入库，且严禁修改 `games/` 下任何文件。"
        if profile == "private-mod"
        else "严禁在公共字段中保留任何原版专有名词或照搬原书长句；严禁修改 `games/` 下任何文件。"
    )
    return (
        f"你是阶段 A 第 {chunk['chunkIndex']} 分片规则提取专员（gameId=`{game_id}`）。\n"
        f"{repo_line}负责页码范围：全局第 {chunk['startPage']}–{chunk['endPage']} 页"
        f"（pages={chunk.get('pages', [])}）。\n"
        f"{stage0_block}\n"
        "请执行以下确定性操作：\n"
        f"1. 用 `read_file` 逐页阅读本分片页图：\n{image_list}\n"
        f"2. 用 `read_file` 对照 `{_fmt_repo_path(repo_root, manifest['pagesTextPath'])}` "
        "中对应 `globalPage` 的提取文本，"
        f"并参考 `{_fmt_repo_path(repo_root, manifest['componentsSummaryPath'])}`。\n"
        f"3. 将结构化分片 JSON 写入 `{_fmt_repo_path(repo_root, chunk_out_rel)}`，包含：\n"
        "   - `clauses`: 去主题化或符合仓库档位的简体中文条款（全用 `{{KEY}}` 占位）；\n"
        "   - `ambiguities`: 本分片发现的规则歧义（`status: 'open'`）；\n"
        "   - `candidateSlots`: 涉及的 13 类 2D/3D 槽位候选与归一化 `[0,1]` 热区；\n"
        "   - `deThemeMappings`: 本分片出现的商业原词 -> 中性 `{{KEY}}` 映射及禁词；\n"
        "   - `defaultStrings`: 本分片用到的全部 `{{KEY}}` 简体中文默认文本。\n"
        "4. 完成后调用 `finish` 工具返回结构化摘要。\n"
        f"{compliance_tail}"
    )


def _build_sheet_batch_prompt(
    game_id: str,
    batch: dict[str, Any],
    manifest: dict[str, Any],
    batch_out_rel: str,
    *,
    repo_root: Path | None = None,
    profile: str = "public-1a",
) -> str:
    sheet_lines: list[str] = []
    for item in batch["sheets"]:
        sheet_lines.append(
            f"- 切卡目录 `{_fmt_repo_path(repo_root, item['cellsDir'])}`（网格 `{item['cols']}x{item['rows']}`，"
            f"非空卡面 `{item['nonBlankCells']}` 张，宽高比 `{item['cellAspectRatio']}`）"
        )
    sheets_block = "\n".join(sheet_lines)
    repo_line = f"目标仓库根目录：`{repo_root}`\n" if repo_root is not None else ""
    stage0_block = _stage0_guidance_block(manifest, repo_root, profile)
    return (
        f"你是阶段 A 第 {batch['batchIndex']} 分片卡表图集提取专员（gameId=`{game_id}`）。\n"
        f"{repo_line}本分片共含 `{batch['totalCells']}` 张非空切卡：\n{sheets_block}\n"
        f"{stage0_block}\n"
        "请执行以下确定性操作：\n"
        "1. 遍历上述 `cellsDir` 下的全部非空 `rXX_cYY.png` 卡面图，对照 "
        f"`{_fmt_repo_path(repo_root, manifest['pagesTextPath'])}` 中的卡牌附录文本及 "
        f"`{_fmt_repo_path(repo_root, manifest['componentsSummaryPath'])}`，"
        "提取每张卡的配对关系、费用、图标符号、张数、触发时机与计分机制；\n"
        f"2. 将卡牌与槽位分片 JSON 写入 `{_fmt_repo_path(repo_root, batch_out_rel)}`，包含：\n"
        "   - `cards`: 卡槽 ID、配对/分半属性、机制参数与关联条款；\n"
        "   - `candidateSlots`: 精确宽高比与 `allowedRenderModes`；\n"
        "   - `deThemeMappings` 与 `defaultStrings`。\n"
        "3. 完成后调用 `finish` 工具返回结构化摘要。\n"
        "严禁在公共字段照搬原书原句；严禁修改 `games/` 下任何文件。"
    )


def _build_merge_prompt(
    game_id: str,
    manifest: dict[str, Any],
    chunk_paths: list[str],
    sheet_paths: list[str],
    draft_rel: str,
    *,
    repo_root: Path | None = None,
    profile: str = "public-1a",
) -> str:
    chunk_list = "\n".join(f"- `{_fmt_repo_path(repo_root, p)}`" for p in chunk_paths)
    sheet_list = (
        "\n".join(f"- `{_fmt_repo_path(repo_root, p)}`" for p in sheet_paths)
        or "- (无卡表图集分片)"
    )
    ref_images = manifest.get("referenceImages", [])
    ref_list = (
        "\n".join(f"- `{_fmt_repo_path(repo_root, item['path'])}`" for item in ref_images)
        or "- (无独立参考图)"
    )
    models_3d = manifest.get("models3d", [])
    model_list = (
        "\n".join(
            f"- `{item['fileName']}`（format=`{item['format']}`, "
            f"needsGlbConversion={item['needsGlbConversion']}）"
            for item in models_3d
        )
        or "- (无 3D 模型)"
    )
    narrative_docs: list[dict[str, Any]] = list(manifest.get("narrativeDocuments") or [])
    narrative_list = (
        _format_narrative_docs(narrative_docs)
        if narrative_docs
        else "- (无未拆页叙事/剧本/战役文档)"
    )
    repo_line = f"目标仓库根目录：`{repo_root}`\n" if repo_root is not None else ""
    stage0_block = _stage0_guidance_block(manifest, repo_root, profile)
    draft_target = _fmt_repo_path(repo_root, draft_rel)
    return (
        f"你是阶段 A 总合与合规终审架构师（gameId=`{game_id}`）。\n"
        f"{repo_line}{stage0_block}\n"
        f"请阅读全部 {len(chunk_paths)} 份规则页分片：\n{chunk_list}\n\n"
        f"以及 {len(sheet_paths)} 份卡表图集分片：\n{sheet_list}\n\n"
        f"独立视觉参考图：\n{ref_list}\n\n"
        f"3D 模型清单（如有）：\n{model_list}\n\n"
        f"未拆页叙事/剧本/战役文档（阶段 0 已刻意跳过逐页渲染，不得误报为缺失规则书）：\n"
        f"{narrative_list}\n\n"
        "对照 `.agents/skills/rulebook-to-spec/references/phase-a-draft-schema.md` 契约，"
        f"合并生成唯一强类型草案 `{draft_target}`（`PhaseADraftBundle`）：\n"
        "1. 去重并统一 `clauseId`、`ambiguityId`、`slotId` 与 `{{KEY}}` 命名空间；\n"
        "2. 核验 `clauses`、`ambiguities`、`publicSummary`、`slots` 与 `webResearchNotes` "
        "内全部 `{{KEY}}` 均已在 `slots.defaultStrings` 声明；\n"
        "3. 补全 `stateMachineMermaid`、`missingComponents`、"
        "`renderingRecommendation`（依 `game-presentation-spec.md` §2）与 `complexity`；\n"
        "4. 汇总全部原版专有名词与禁用词至 `deThemeMap`，复核公共字段零合规泄露与纯简体中文；\n"
        f"5. 只写入 `{draft_target}`，完成后调用 `finish` 工具返回摘要（禁止写 `games/` 或自启 `/swarm`）。"
    )


def _load_repo_discovery() -> Any:
    sf = _RUNTIME.get("__file__")
    candidates = [
        Path(sf).resolve().parent / "repo_discovery.py" if isinstance(sf, str) and sf else None,
        Path.cwd().resolve() / "pipeline" / "antigravity" / "workflows" / "repo_discovery.py",
    ]
    for path in candidates:
        if path is not None and not path.is_symlink() and path.is_file():
            spec = importlib.util.spec_from_file_location("_tgf_repo_discovery", path)
            if spec and spec.loader:
                mod = importlib.util.module_from_spec(spec)
                spec.loader.exec_module(mod)
                return mod
    raise FileNotFoundError("Cannot locate pipeline/antigravity/workflows/repo_discovery.py")


_DISCOVERY = _load_repo_discovery()


def _resolve_platform_root(repo_root: Path, explicit: str | Path | None = None) -> Path:
    return _DISCOVERY.resolve_platform_root(
        repo_root, explicit, script_file=_RUNTIME.get("__file__")
    )


def _resolve_workflow_repo_root(workflow_args: dict[str, Any]) -> Path:
    return _DISCOVERY.resolve_workflow_repo_root(workflow_args)


def _build_cli_cmd(
    repo_root: Path,
    cli_args: list[str],
    platform_root: Path | None = None,
) -> list[str]:
    return _DISCOVERY.build_cli_cmd(
        repo_root, cli_args, platform_root=platform_root, script_file=_RUNTIME.get("__file__")
    )


def _run_ingest_spec(
    repo_root: Path,
    game_id: str,
    draft_rel: str,
    platform_root: Path | None = None,
) -> dict[str, Any]:
    cmd = _build_cli_cmd(
        repo_root,
        ["ingest-spec", "--game", game_id, "--draft", draft_rel],
        platform_root=platform_root,
    )
    proc = subprocess.run(cmd, cwd=repo_root, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(
            f"tgf-pipeline ingest-spec failed (exit={proc.returncode}): {proc.stderr or proc.stdout}"
        )
    try:
        return json.loads(proc.stdout)
    except json.JSONDecodeError as exc:
        raise RuntimeError(
            f"tgf-pipeline ingest-spec returned non-JSON output: {proc.stdout[:400]!r}"
        ) from exc


async def main(workflow_args: dict[str, Any]) -> dict[str, Any]:
    """Execute parallel Phase A rulebook & sprite-sheet extraction, synthesis, and CLI ingest."""
    agent_fn = _RUNTIME["agent"]
    parallel_fn = _RUNTIME["parallel"]
    phase_fn = _RUNTIME.get("phase", lambda _name: None)
    log_fn = _RUNTIME.get("log", lambda *_args: None)

    game_id = str(workflow_args["game_id"])
    repo_root = _resolve_workflow_repo_root(workflow_args)
    explicit_plat = workflow_args.get("platform_root")
    platform_root = _resolve_platform_root(repo_root, explicit_plat)
    profile = _detect_profile(repo_root, game_id, workflow_args)
    manifest = _load_manifest(repo_root, game_id)
    chunk_plan: list[dict[str, Any]] = list(manifest.get("chunkPlan", []))
    if not chunk_plan:
        raise ValueError(f"Manifest for {game_id} contains an empty chunkPlan")

    chunks_dir = repo_root / "data" / "pipeline" / game_id / "chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)

    phase_fn("Phase A: Rulebook Chunk Extraction")
    chunk_items = [
        (chunk, f"data/pipeline/{game_id}/chunks/chunk-{int(chunk['chunkIndex']):02d}.json")
        for chunk in chunk_plan
    ]
    chunk_outputs = [rel for _, rel in chunk_items]
    chunk_results = await parallel_fn(
        chunk_items,
        lambda item: agent_fn(
            prompt=_build_chunk_prompt(
                game_id, item[0], manifest, item[1], repo_root=repo_root, profile=profile
            ),
            schema=CHUNK_RESULT_SCHEMA,
            role=f"PhaseA-Chunk-{int(item[0]['chunkIndex']):02d}",
            model="flash",
        ),
    )
    log_fn(f"Completed {len(chunk_results)} rulebook chunk(s) for {game_id}")

    sprite_sheets: list[dict[str, Any]] = list(manifest.get("spriteSheets", []))
    sheet_outputs: list[str] = []
    sheet_results: list[Any] = []
    if sprite_sheets:
        phase_fn("Phase A: Card Sprite-Sheet Extraction")
        batches = _build_sheet_batches(sprite_sheets)
        batch_items = [
            (batch, f"data/pipeline/{game_id}/chunks/sheets-{batch['batchIndex']:02d}.json")
            for batch in batches
        ]
        sheet_outputs = [rel for _, rel in batch_items]
        sheet_results = await parallel_fn(
            batch_items,
            lambda item: agent_fn(
                prompt=_build_sheet_batch_prompt(
                    game_id, item[0], manifest, item[1], repo_root=repo_root, profile=profile
                ),
                schema=CHUNK_RESULT_SCHEMA,
                role=f"PhaseA-Sheets-{item[0]['batchIndex']:02d}",
                model="flash",
            ),
        )
        log_fn(
            f"Completed {len(sheet_results)} sprite-sheet shard(s) "
            f"({manifest.get('totalSpriteSheetCells', 0)} cards)"
        )

    phase_fn("Phase A: Synthesis & 1A De-theming")
    draft_rel = f"data/pipeline/{game_id}/phase-a-draft.json"
    merge_prompt = _build_merge_prompt(
        game_id,
        manifest,
        chunk_outputs,
        sheet_outputs,
        draft_rel,
        repo_root=repo_root,
        profile=profile,
    )
    merge_result = await agent_fn(
        prompt=merge_prompt,
        schema=MERGE_RESULT_SCHEMA,
        role="PhaseA-Synthesis-Architect",
        model="pro",
    )

    phase_fn("Phase A: Deterministic CLI Ingest & Compliance Gate")
    ingest_result = (
        _run_ingest_spec(repo_root, game_id, draft_rel, platform_root=platform_root)
        if explicit_plat is not None
        else _run_ingest_spec(repo_root, game_id, draft_rel)
    )
    log_fn(
        f"Ingested {game_id}: clauses={ingest_result.get('clauseCount')} "
        f"slots={ingest_result.get('slotCount')} openAmbiguities={ingest_result.get('openAmbiguities')}"
    )
    return {
        "gameId": game_id,
        "profile": profile,
        "chunkCount": len(chunk_plan),
        "sheetBatchCount": len(sheet_results),
        "chunkResults": chunk_results,
        "sheetResults": sheet_results,
        "mergeResult": merge_result,
        "ingestResult": ingest_result,
        "nextAction": "HANDOFF_TO_GATE_1",
    }


if "args" in _RUNTIME:
    result = await main(_RUNTIME["args"])  # noqa: F704, PLE1142
    print(json.dumps(result, indent=2, ensure_ascii=False))
