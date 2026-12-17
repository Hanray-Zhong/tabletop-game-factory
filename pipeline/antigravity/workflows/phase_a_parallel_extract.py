"""Antigravity `run_workflow` template for Phase A parallel rulebook extraction.

Triggered when `manifest["totalPages"] >= 16` (`orchestrationHint == "run_workflow_parallel"`).
Uses `flash` subagents via `parallel(...)` over `manifest["chunkPlan"]`, followed by a
high-reasoning `pro` synthesis agent and deterministic `tgf-pipeline ingest-spec`.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path
from typing import Any

# Runtime primitives injected by Antigravity `run_workflow`:
#   args: dict[str, Any]
#   agent(prompt=..., model=..., role=..., **kwargs) -> Any
#   parallel(tasks: list[Any]) -> list[Any]
_RUNTIME = globals()


def _load_manifest(repo_root: Path, game_id: str) -> dict[str, Any]:
    manifest_path = repo_root / "data" / "pipeline" / game_id / "prepared" / "manifest.json"
    if not manifest_path.is_file():
        raise FileNotFoundError(
            f"Prepared manifest not found: {manifest_path}. "
            f"Run `uv run --project pipeline/cli tgf-pipeline prepare-inputs --game {game_id}` first."
        )
    return json.loads(manifest_path.read_text(encoding="utf-8"))


def _build_chunk_prompt(
    game_id: str,
    chunk: dict[str, Any],
    manifest: dict[str, Any],
    chunk_out_rel: str,
) -> str:
    image_list = "\n".join(f"- `{p}`" for p in chunk.get("imagePaths", [])) or "- (无页图，仅文本)"
    return (
        f"你是阶段 A 第 {chunk['chunkIndex']} 分片规则提取专员（gameId=`{game_id}`）。\n"
        f"负责页码范围：全局第 {chunk['startPage']}–{chunk['endPage']} 页"
        f"（pages={chunk.get('pages', [])}）。\n\n"
        "请执行以下确定性操作：\n"
        f"1. 用 `read_file` 逐页阅读本分片页图：\n{image_list}\n"
        f"2. 用 `read_file` 对照 `{manifest['pagesTextPath']}` 中对应 `globalPage` 的提取文本，"
        f"并参考 `{manifest['componentsSummaryPath']}`。\n"
        "3. 输出分片提取 JSON 至 `" + chunk_out_rel + "`，必须包含：\n"
        "   - `clauses`: 1A 去主题化简体中文条款（`clauseId`, `category`, `titleTemplate`, `ruleTemplate`, `testable`），全用 `{{KEY}}` 占位；\n"
        "   - `ambiguities`: 本分片发现的规则歧义（`status: 'open'`）；\n"
        "   - `candidateSlots`: 涉及的 13 类 2D/3D 槽位候选及归一化 `[0,1]` 热区；\n"
        "   - `deThemeMappings`: 本分片出现的商业原词 -> 中性 `{{KEY}}` 映射及禁词列表；\n"
        "   - `defaultStrings`: 本分片用到的全部 `{{KEY}}` 中文默认文本。\n"
        "严禁在公共字段中保留任何原版专有名词或照搬原书长句；严禁修改 `games/` 下任何文件。"
    )


def _build_merge_prompt(
    game_id: str,
    manifest: dict[str, Any],
    chunk_paths: list[str],
    draft_rel: str,
) -> str:
    chunk_list = "\n".join(f"- `{p}`" for p in chunk_paths)
    ref_images = manifest.get("referenceImages", [])
    ref_list = "\n".join(f"- `{item['path']}`" for item in ref_images) or "- (无参考图)"
    return (
        f"你是阶段 A 总合与 1A 去主题终审架构师（gameId=`{game_id}`）。\n\n"
        f"请阅读全部 {len(chunk_paths)} 份分片提取结果：\n{chunk_list}\n"
        f"以及参考图：\n{ref_list}\n"
        f"对照 `.agents/skills/rulebook-to-spec/references/phase-a-draft-schema.md` 契约，"
        f"合并生成唯一强类型草案 `{draft_rel}`（`PhaseADraftBundle`）：\n"
        "1. 去重并统一 `clauseId`、`ambiguityId`、`slotId` 与 `{{KEY}}` 命名空间；\n"
        "2. 核验 `clauses`、`ambiguities`、`publicSummary`、`slots` 内全部 `{{KEY}}` 均已在 `slots.defaultStrings` 声明；\n"
        "3. 补全 `stateMachineMermaid`、`missingComponents`、`renderingRecommendation`（依 `game-presentation-spec.md` §2）与 `complexity`；\n"
        "4. 汇总全部原版专有名词与禁用词至 `deThemeMap`，反复复核公共字段零 1A 泄露且为纯简体中文（`zh-CN`）。\n"
        "注意：只写入 `" + draft_rel + "`，禁止提前写入 `games/`，禁止自启 `/swarm`。"
    )


def _run_ingest_spec(repo_root: Path, game_id: str, draft_rel: str) -> dict[str, Any]:
    cmd = [
        "uv",
        "run",
        "--project",
        "pipeline/cli",
        "tgf-pipeline",
        "--json",
        "ingest-spec",
        "--game",
        game_id,
        "--draft",
        draft_rel,
    ]
    proc = subprocess.run(cmd, cwd=repo_root, capture_output=True, text=True, check=False)
    if proc.returncode != 0:
        raise RuntimeError(
            f"tgf-pipeline ingest-spec failed (exit={proc.returncode}): {proc.stderr or proc.stdout}"
        )
    return json.loads(proc.stdout)


def main(workflow_args: dict[str, Any]) -> dict[str, Any]:
    """Execute parallel Phase A chunk extraction, pro-tier merge, and deterministic ingest."""
    agent_fn = _RUNTIME["agent"]
    parallel_fn = _RUNTIME["parallel"]

    game_id = str(workflow_args["game_id"])
    repo_root = Path(str(workflow_args.get("repo_root", "."))).resolve()
    manifest = _load_manifest(repo_root, game_id)
    chunk_plan: list[dict[str, Any]] = list(manifest.get("chunkPlan", []))
    if not chunk_plan:
        raise ValueError(f"Manifest for {game_id} contains an empty chunkPlan")

    chunks_dir = repo_root / "data" / "pipeline" / game_id / "chunks"
    chunks_dir.mkdir(parents=True, exist_ok=True)

    chunk_outputs: list[str] = []
    extract_tasks: list[Any] = []
    for chunk in chunk_plan:
        idx = int(chunk["chunkIndex"])
        chunk_rel = f"data/pipeline/{game_id}/chunks/chunk-{idx:02d}.json"
        chunk_outputs.append(chunk_rel)
        prompt = _build_chunk_prompt(game_id, chunk, manifest, chunk_rel)
        extract_tasks.append(
            lambda p=prompt, i=idx: agent_fn(
                prompt=p,
                model="flash",
                role=f"PhaseA-Chunk-{i:02d}",
            )
        )

    chunk_results = parallel_fn(extract_tasks)

    draft_rel = f"data/pipeline/{game_id}/phase-a-draft.json"
    merge_prompt = _build_merge_prompt(game_id, manifest, chunk_outputs, draft_rel)
    merge_result = agent_fn(
        prompt=merge_prompt,
        model="pro",
        role="PhaseA-Synthesis-Architect",
    )

    ingest_result = _run_ingest_spec(repo_root, game_id, draft_rel)
    return {
        "gameId": game_id,
        "chunkCount": len(chunk_plan),
        "chunkResults": chunk_results,
        "mergeResult": merge_result,
        "ingestResult": ingest_result,
        "nextAction": "HANDOFF_TO_GATE_1",
    }


if "args" in _RUNTIME:
    result = main(_RUNTIME["args"])
