"""Antigravity `run_workflow` template for Phase B / C2 sharded parallel implementation.

Triggered when `entityCount >= 30` or `interactiveModuleCount >= 5`.
Enforces strict disjoint file ownership across `flash` implementation shards, followed by
a dedicated read-only `pro` verifier and deterministic `tgf-pipeline run-gate`.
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

ALLOWED_STAGES = ("B", "C2")


def _run_cli_json(repo_root: Path, cli_args: list[str]) -> tuple[int, dict[str, Any]]:
    cmd = ["uv", "run", "--project", "pipeline/cli", "tgf-pipeline", "--json", *cli_args]
    proc = subprocess.run(cmd, cwd=repo_root, capture_output=True, text=True, check=False)
    raw = proc.stdout.strip() or proc.stderr.strip()
    try:
        payload = json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        payload = {"rawOutput": raw}
    return proc.returncode, payload


def _validate_shards(shards: list[dict[str, Any]]) -> None:
    if not shards:
        raise ValueError("`shards` must be a non-empty list of disjoint ownership descriptors")
    seen_paths: dict[str, str] = {}
    for shard in shards:
        name = str(shard.get("name", "")).strip()
        owned = [str(p).strip() for p in shard.get("ownedPaths", []) if str(p).strip()]
        if not name or not owned:
            raise ValueError(f"Each shard requires non-empty `name` and `ownedPaths`: {shard!r}")
        for rel_path in owned:
            if rel_path in seen_paths:
                raise ValueError(
                    f"Overlapping file ownership for {rel_path!r}: "
                    f"{seen_paths[rel_path]!r} vs {name!r}"
                )
            seen_paths[rel_path] = name


def _build_shard_prompt(game_id: str, stage: str, shard: dict[str, Any]) -> str:
    owned_lines = "\n".join(f"- `{p}`" for p in shard["ownedPaths"])
    stage_rules = (
        "纯 TS 确定性规则模块：仅依赖 `@factory/core`，零 React/DOM/`Math.random()`/`Date.now()`，"
        "测试标题须标注 `[<clauseId>]`。"
        if stage == "B"
        else "1B 全视口表现模块：严守 `game-presentation-spec.md`，零 `node:fs`/`rules/kb/**`/静态媒体，"
        "全简体中文（`zh-CN`）并支持 `full-card`/`artwork-only` 与语义层。"
    )
    return (
        f"你是阶段 {stage} 分片实现工程师（gameId=`{game_id}`, shard=`{shard['name']}`）。\n"
        f"任务范围：{shard['scope']}\n\n"
        f"**严格文件所有权（仅允许创建或修改下列文件）**：\n{owned_lines}\n\n"
        "红线约束：\n"
        f"1. {stage_rules}\n"
        "2. 单手工源码文件 ≤ 500 物理行；严格遵守 1A 去主题化，严禁商业名与个人绝对路径。\n"
        "3. 需查规则条款时运行 `uv run --project pipeline/cli tgf-pipeline query-kb "
        f"--game {game_id} --q <词>`，严禁读取 `inputs/` 或 `de-theme-map.local.json`。\n"
        "4. 禁止修改共享入口之外的其他分片文件，禁止运行或修改 `.pipeline-state.json`。"
    )


def _build_verifier_prompt(
    game_id: str,
    stage: str,
    shards: list[dict[str, Any]],
) -> str:
    shard_summary = "\n".join(
        f"- `{s['name']}`: {', '.join(s['ownedPaths'])}" for s in shards
    )
    return (
        f"你是阶段 {stage} 专职只读质量把关 Verifier（gameId=`{game_id}`）。\n"
        "请勿修改业务实现，仅执行只读审阅与定向测试核查：\n"
        f"{shard_summary}\n\n"
        "核查清单：\n"
        "1. 确认各分片导出符号与共享类型契约完全对齐，无重复逻辑或漏接模块；\n"
        "2. 确认三层边界（规则零 UI/随机、应用零 `fs`/静态媒体）、单文件 ≤ 500 行、全简体中文；\n"
        "3. 确认 1A 零商业名词与原书长句泄露；\n"
        "4. 输出 PASS / FAIL 审阅清单与精确待修文件定位（如有）。"
    )


def main(workflow_args: dict[str, Any]) -> dict[str, Any]:
    """Execute disjoint parallel build shards, read-only verifier, and deterministic stage gate."""
    agent_fn = _RUNTIME["agent"]
    parallel_fn = _RUNTIME["parallel"]

    game_id = str(workflow_args["game_id"])
    stage = str(workflow_args["stage"]).upper()
    if stage not in ALLOWED_STAGES:
        raise ValueError(f"Unsupported parallel build stage {stage!r}; expected one of {ALLOWED_STAGES}")

    repo_root = Path(str(workflow_args.get("repo_root", "."))).resolve()
    shards: list[dict[str, Any]] = list(workflow_args.get("shards", []))
    _validate_shards(shards)

    status_code, status_payload = _run_cli_json(repo_root, ["status", "--game", game_id])
    if status_code != 0:
        raise RuntimeError(f"Failed to query status for {game_id}: {status_payload}")
    if status_payload.get("halted"):
        raise RuntimeError(f"Pipeline for {game_id} is halted by circuit breaker; manual reset required")
    required_flag = "canEditRulesSrc" if stage == "B" else "canEditAppSrc"
    if not status_payload.get(required_flag):
        raise PermissionError(
            f"Approval lock forbids editing stage {stage} sources ({required_flag}=False)"
        )

    shard_tasks = [
        lambda s=shard: agent_fn(
            prompt=_build_shard_prompt(game_id, stage, s),
            model="flash",
            role=f"Phase{stage}-Shard-{s['name']}",
        )
        for shard in shards
    ]
    shard_results = parallel_fn(shard_tasks)

    verifier_result = agent_fn(
        prompt=_build_verifier_prompt(game_id, stage, shards),
        model="pro",
        role=f"Phase{stage}-ReadOnly-Verifier",
    )

    gate_args = ["run-gate", "--game", game_id, "--stage", stage]
    if stage == "C2" and bool(workflow_args.get("skip_visual", False)):
        gate_args.append("--skip-visual")
    gate_code, gate_payload = _run_cli_json(repo_root, gate_args)

    return {
        "gameId": game_id,
        "stage": stage,
        "shardCount": len(shards),
        "shardResults": shard_results,
        "verifierResult": verifier_result,
        "gateExitCode": gate_code,
        "gateResult": gate_payload,
        "halted": bool(gate_payload.get("halted", False)),
    }


if "args" in _RUNTIME:
    result = main(_RUNTIME["args"])
