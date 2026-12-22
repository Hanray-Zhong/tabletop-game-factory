"""Antigravity `run_workflow` script for Phase A parallel rulebook & card-sheet extraction.

Triggered when `manifest["totalPages"] >= 16` or `manifest["spriteSheets"]` is non-empty.
Uses Antigravity `run_workflow` primitives (`phase`, `log`, `await agent(...)`,
`await parallel(items, fn)`) with strict JSON `schema` outputs and deterministic
`tgf-pipeline ingest-spec`.
"""

from __future__ import annotations

import json
import os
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


def _build_chunk_prompt(
    game_id: str,
    chunk: dict[str, Any],
    manifest: dict[str, Any],
    chunk_out_rel: str,
    *,
    repo_root: Path | None = None,
) -> str:
    image_list = (
        "\n".join(f"- `{_fmt_repo_path(repo_root, p)}`" for p in chunk.get("imagePaths", []))
        or "- (无页图，仅文本)"
    )
    repo_line = f"目标仓库根目录：`{repo_root}`\n" if repo_root is not None else ""
    return (
        f"你是阶段 A 第 {chunk['chunkIndex']} 分片规则提取专员（gameId=`{game_id}`）。\n"
        f"{repo_line}负责页码范围：全局第 {chunk['startPage']}–{chunk['endPage']} 页"
        f"（pages={chunk.get('pages', [])}）。\n\n"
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
        "严禁在公共字段中保留任何原版专有名词或照搬原书长句；严禁修改 `games/` 下任何文件。"
    )


def _build_sheet_batch_prompt(
    game_id: str,
    batch: dict[str, Any],
    manifest: dict[str, Any],
    batch_out_rel: str,
    *,
    repo_root: Path | None = None,
) -> str:
    sheet_lines: list[str] = []
    for item in batch["sheets"]:
        sheet_lines.append(
            f"- 切卡目录 `{_fmt_repo_path(repo_root, item['cellsDir'])}`（网格 `{item['cols']}x{item['rows']}`，"
            f"非空卡面 `{item['nonBlankCells']}` 张，宽高比 `{item['cellAspectRatio']}`）"
        )
    sheets_block = "\n".join(sheet_lines)
    repo_line = f"目标仓库根目录：`{repo_root}`\n" if repo_root is not None else ""
    return (
        f"你是阶段 A 第 {batch['batchIndex']} 分片卡表图集提取专员（gameId=`{game_id}`）。\n"
        f"{repo_line}本分片共含 `{batch['totalCells']}` 张非空切卡：\n{sheets_block}\n\n"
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
    repo_line = f"目标仓库根目录：`{repo_root}`\n" if repo_root is not None else ""
    draft_target = _fmt_repo_path(repo_root, draft_rel)
    return (
        f"你是阶段 A 总合与合规终审架构师（gameId=`{game_id}`）。\n"
        f"{repo_line}\n"
        f"请阅读全部 {len(chunk_paths)} 份规则页分片：\n{chunk_list}\n\n"
        f"以及 {len(sheet_paths)} 份卡表图集分片：\n{sheet_list}\n\n"
        f"独立视觉参考图：\n{ref_list}\n\n"
        f"3D 模型清单（如有）：\n{model_list}\n\n"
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


def _has_cli_project(candidate: Path) -> bool:
    return (candidate / "pipeline" / "cli" / "pyproject.toml").is_file()


def _parent_main_root(repo_root: Path) -> Path | None:
    resolved = repo_root.expanduser().resolve()
    if resolved.parent.name != ".worktrees":
        return None
    cand = resolved.parent.parent
    if (cand / "pnpm-workspace.yaml").is_file() and (cand / "AGENTS.md").is_file():
        return cand
    return None


def _read_local_platform(cfg_path: Path) -> Path | None:
    if cfg_path.is_symlink() or cfg_path.parent.is_symlink() or not cfg_path.is_file():
        return None
    try:
        parsed = json.loads(cfg_path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    raw = parsed.get("platformRoot") if isinstance(parsed, dict) else None
    if not isinstance(raw, str) or not raw.strip():
        return None
    p = Path(raw.strip()).expanduser()
    cand = p.resolve() if p.is_absolute() else (cfg_path.parent / p).resolve()
    return cand if _has_cli_project(cand) else None


def _resolve_platform_root(repo_root: Path, explicit: str | Path | None = None) -> Path:
    """Resolve platform root via arg > env > local config > .tgf-sdk > user config > legacy."""
    if explicit is not None and str(explicit).strip():
        cand = Path(str(explicit)).expanduser().resolve()
        if not _has_cli_project(cand):
            raise FileNotFoundError(
                f"Invalid platform_root {cand}: missing pipeline/cli/pyproject.toml"
            )
        return cand
    env_val = os.environ.get("TGF_PLATFORM_ROOT", "").strip()
    if env_val:
        cand = Path(env_val).expanduser().resolve()
        if not _has_cli_project(cand):
            raise FileNotFoundError(
                f"Invalid TGF_PLATFORM_ROOT {cand}: missing pipeline/cli/pyproject.toml"
            )
        return cand
    resolved = repo_root.expanduser().resolve()
    if _has_cli_project(resolved):
        return resolved

    main_root = _parent_main_root(resolved)
    roots = (resolved, main_root) if main_root is not None else (resolved,)
    for base in roots:
        found = _read_local_platform(base / ".tgf-repo.local.json")
        if found is not None:
            return found
    for base in roots:
        sdk_dir = base / ".tgf-sdk"
        if not sdk_dir.is_symlink() and sdk_dir.is_dir():
            for pkg in ("core", "asset-kit"):
                lp = sdk_dir / pkg
                if lp.is_symlink() and lp.exists():
                    for anc in (lp.resolve(), *lp.resolve().parents):
                        if _has_cli_project(anc):
                            return anc
    u_override = os.environ.get("TGF_USER_CONFIG_PATH", "").strip()
    u_cfg = Path(u_override).expanduser() if u_override else (
        Path.home() / ".config" / "tabletop-game-factory" / "config.json"
    )
    user_found = _read_local_platform(u_cfg)
    if user_found is not None:
        return user_found

    base_dirs = (main_root, resolved) if main_root is not None else (resolved,)
    cfg_paths = [resolved / ".tgf-repo.json"]
    if main_root is not None:
        cfg_paths.append(main_root / ".tgf-repo.json")

    for cfg_path in cfg_paths:
        if not cfg_path.is_file():
            continue
        try:
            parsed = json.loads(cfg_path.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        if not isinstance(parsed, dict):
            continue

        raw_plat = parsed.get("platformRoot")
        if isinstance(raw_plat, str) and raw_plat.strip():
            p_raw = Path(raw_plat.strip()).expanduser()
            bases = (Path("/"),) if p_raw.is_absolute() else base_dirs
            for base in bases:
                cand = p_raw.resolve() if p_raw.is_absolute() else (base / p_raw).resolve()
                if _has_cli_project(cand):
                    return cand

        sdk_specs = parsed.get("sdkSpecifiers")
        if isinstance(sdk_specs, dict):
            for spec_val in sdk_specs.values():
                if not isinstance(spec_val, str) or not spec_val.startswith("file:"):
                    continue
                rel = Path(spec_val[len("file:") :].strip()).expanduser()
                bases = (Path("/"),) if rel.is_absolute() else base_dirs
                for base in bases:
                    pkg_dir = rel.resolve() if rel.is_absolute() else (base / rel).resolve()
                    for anc in (pkg_dir, *pkg_dir.parents):
                        if _has_cli_project(anc):
                            return anc

    script_file = _RUNTIME.get("__file__")
    if isinstance(script_file, str) and script_file:
        parents = Path(script_file).resolve().parents
        if len(parents) > 3 and _has_cli_project(parents[3]):
            return parents[3]
    return resolved


def _build_cli_cmd(
    repo_root: Path,
    cli_args: list[str],
    platform_root: Path | None = None,
) -> list[str]:
    plat = _resolve_platform_root(repo_root, platform_root)
    venv_bin = plat / "pipeline" / "cli" / ".venv" / "bin" / "tgf-pipeline"
    if venv_bin.is_file():
        return [str(venv_bin), "--repo-root", str(repo_root), "--json", *cli_args]
    return [
        "uv",
        "run",
        "--offline",
        "--frozen",
        "--project",
        str(plat / "pipeline" / "cli"),
        "tgf-pipeline",
        "--repo-root",
        str(repo_root),
        "--json",
        *cli_args,
    ]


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
    repo_root = Path(str(workflow_args.get("repo_root", "."))).resolve()
    cwd_resolved = Path.cwd().resolve()
    if not workflow_args.get("allow_cwd_mismatch", False) and cwd_resolved != repo_root:
        raise RuntimeError(
            f"run_workflow Cwd ({cwd_resolved}) != repo_root ({repo_root}). "
            "Pass Cwd=<abs-worktree-path> when invoking run_workflow inside a worktree so "
            "workspace='inherit' agents read and write the exact same workspace."
        )
    explicit_plat = workflow_args.get("platform_root")
    platform_root = _resolve_platform_root(repo_root, explicit_plat)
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
            prompt=_build_chunk_prompt(game_id, item[0], manifest, item[1], repo_root=repo_root),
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
                    game_id, item[0], manifest, item[1], repo_root=repo_root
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
        game_id, manifest, chunk_outputs, sheet_outputs, draft_rel, repo_root=repo_root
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
