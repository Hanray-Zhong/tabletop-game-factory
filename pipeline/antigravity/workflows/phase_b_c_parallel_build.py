"""Antigravity `run_workflow` script for Phase B / C2 sharded parallel implementation.

Triggered when `entityCount >= 30` or `interactiveModuleCount >= 5`.
Uses Antigravity `run_workflow` primitives (`phase`, `log`, `await agent(...)`,
`await parallel(items, fn)`) with strict disjoint file ownership, read-only `research`
verifier, and deterministic `tgf-pipeline run-gate`.
"""

from __future__ import annotations

import json
import subprocess
from pathlib import Path, PurePosixPath
from typing import Any

# Runtime primitives injected by Antigravity `run_workflow`:
#   args: dict[str, Any]
#   phase(name: str) -> None
#   log(*values: Any) -> None
#   agent(prompt=..., schema=..., role=..., type_name="self", workspace="inherit", model=...)
#   parallel(items: list[Any], fn: Callable[[Any], Awaitable[Any]])
_RUNTIME = globals()

ALLOWED_STAGES = ("B", "C2")

SHARD_RESULT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "shardName": {"type": "string"},
        "modifiedFiles": {"type": "array", "items": {"type": "string"}},
        "summary": {"type": "string"},
    },
    "required": ["shardName", "modifiedFiles", "summary"],
}

VERIFIER_RESULT_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {
        "verdict": {"type": "string", "enum": ["PASS", "FAIL"]},
        "findings": {"type": "array", "items": {"type": "string"}},
        "summary": {"type": "string"},
    },
    "required": ["verdict", "findings", "summary"],
}


def _build_cli_cmd(repo_root: Path, cli_args: list[str]) -> list[str]:
    venv_bin = repo_root / "pipeline" / "cli" / ".venv" / "bin" / "tgf-pipeline"
    if venv_bin.is_file():
        return [str(venv_bin), "--repo-root", str(repo_root), "--json", *cli_args]
    return [
        "uv",
        "run",
        "--offline",
        "--frozen",
        "--project",
        "pipeline/cli",
        "tgf-pipeline",
        "--repo-root",
        str(repo_root),
        "--json",
        *cli_args,
    ]


def _run_cli_json(repo_root: Path, cli_args: list[str]) -> tuple[int, dict[str, Any]]:
    cmd = _build_cli_cmd(repo_root, cli_args)
    proc = subprocess.run(cmd, cwd=repo_root, capture_output=True, text=True, check=False)
    raw = proc.stdout.strip() or proc.stderr.strip()
    try:
        payload = json.loads(raw) if raw else {}
    except json.JSONDecodeError:
        payload = {"rawOutput": raw}
    return proc.returncode, payload


def _normalize_owned_path(raw: str) -> str:
    cleaned = raw.strip().replace("\\", "/")
    if not cleaned or cleaned.startswith("/"):
        raise ValueError(f"ownedPaths entry must be a relative path, got {raw!r}")
    posix = PurePosixPath(cleaned)
    if any(part == ".." for part in posix.parts):
        raise ValueError(f"ownedPaths entry must not traverse parent dirs: {raw!r}")
    normalized = posix.as_posix()
    if normalized in ("", "."):
        raise ValueError(f"ownedPaths entry must not be repo root: {raw!r}")
    return normalized


def _validate_shards(shards: list[dict[str, Any]]) -> None:
    if not shards:
        raise ValueError("`shards` must be a non-empty list of disjoint ownership descriptors")
    seen_paths: dict[str, tuple[str, str]] = {}
    for shard in shards:
        name = str(shard.get("name", "")).strip()
        scope = str(shard.get("scope", "")).strip()
        raw_owned = [str(p) for p in shard.get("ownedPaths", []) if str(p).strip()]
        if not name or not scope or not raw_owned:
            raise ValueError(
                f"Each shard requires non-empty `name`, `scope`, and `ownedPaths`: {shard!r}"
            )
        for raw_path in raw_owned:
            norm = _normalize_owned_path(raw_path)
            norm_key = norm.casefold()
            for existing_key, (existing_norm, owner) in seen_paths.items():
                if (
                    norm_key == existing_key
                    or norm_key.startswith(f"{existing_key}/")
                    or existing_key.startswith(f"{norm_key}/")
                ):
                    raise ValueError(
                        f"Overlapping file ownership between {norm!r} ({name!r}) "
                        f"and {existing_norm!r} ({owner!r})"
                    )
            seen_paths[norm_key] = (norm, name)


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
        "3. 需查规则条款时运行 `uv run --offline --no-sync --project pipeline/cli "
        f"tgf-pipeline query-kb --game {game_id} --q <词>`，"
        "严禁读取 `inputs/` 或 `de-theme-map.local.json`。\n"
        "4. 禁止修改共享入口之外的其他分片文件，禁止修改 `.pipeline-state.json`。\n"
        "5. 完成后调用 `finish` 工具返回结构化摘要。"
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
        "请勿修改业务实现，仅执行只读审阅：\n"
        f"{shard_summary}\n\n"
        "核查清单：\n"
        "1. 确认各分片导出符号与共享类型契约完全对齐，无重复逻辑或漏接模块；\n"
        "2. 确认三层边界（规则零 UI/随机、应用零 `fs`/静态媒体）、单文件 ≤ 500 行、全简体中文；\n"
        "3. 确认 1A 零商业名词与原书长句泄露；\n"
        "4. 调用 `finish` 工具输出 `PASS` 或 `FAIL` 与精确待修文件定位（如有）。"
    )


async def main(workflow_args: dict[str, Any]) -> dict[str, Any]:
    """Execute disjoint parallel build shards, read-only verifier, and deterministic stage gate."""
    agent_fn = _RUNTIME["agent"]
    parallel_fn = _RUNTIME["parallel"]
    phase_fn = _RUNTIME.get("phase", lambda _name: None)
    log_fn = _RUNTIME.get("log", lambda *_args: None)

    game_id = str(workflow_args["game_id"])
    stage = str(workflow_args["stage"]).upper()
    if stage not in ALLOWED_STAGES:
        raise ValueError(
            f"Unsupported parallel build stage {stage!r}; expected one of {ALLOWED_STAGES}"
        )

    repo_root = Path(str(workflow_args.get("repo_root", "."))).resolve()
    cwd_resolved = Path.cwd().resolve()
    if not workflow_args.get("allow_cwd_mismatch", False) and cwd_resolved != repo_root:
        raise RuntimeError(
            f"run_workflow Cwd ({cwd_resolved}) != repo_root ({repo_root}). "
            "Pass Cwd=<abs-worktree-path> when invoking run_workflow inside a worktree so "
            "workspace='inherit' agents read and write the exact same workspace."
        )
    shards: list[dict[str, Any]] = list(workflow_args.get("shards", []))
    _validate_shards(shards)

    phase_fn(f"Phase {stage}: Approval Lock Precheck")
    status_code, status_payload = _run_cli_json(repo_root, ["status", "--game", game_id])
    if status_code != 0:
        raise RuntimeError(f"Failed to query status for {game_id}: {status_payload}")
    if status_payload.get("halted"):
        raise RuntimeError(
            f"Pipeline for {game_id} is halted by circuit breaker; manual reset required"
        )
    required_flag = "canEditRulesSrc" if stage == "B" else "canEditAppSrc"
    if not status_payload.get(required_flag):
        raise PermissionError(
            f"Approval lock forbids editing stage {stage} sources ({required_flag}=False)"
        )

    phase_fn(f"Phase {stage}: Disjoint Parallel Implementation")
    shard_results = await parallel_fn(
        shards,
        lambda s: agent_fn(
            prompt=_build_shard_prompt(game_id, stage, s),
            schema=SHARD_RESULT_SCHEMA,
            role=f"Phase{stage}-Shard-{s['name']}",
            model="flash",
        ),
    )
    log_fn(f"Completed {len(shard_results)} parallel shard(s) for {game_id} stage {stage}")

    phase_fn(f"Phase {stage}: Read-Only Independent Verification")
    verifier_result = await agent_fn(
        prompt=_build_verifier_prompt(game_id, stage, shards),
        schema=VERIFIER_RESULT_SCHEMA,
        role=f"Phase{stage}-ReadOnly-Verifier",
        type_name="research",
        model="pro",
    )
    verifier_verdict = str(verifier_result.get("verdict", "FAIL")).upper()
    log_fn(f"Verifier verdict={verifier_verdict}")
    if verifier_verdict != "PASS":
        log_fn("Skipping deterministic run-gate because Read-Only Verifier returned FAIL.")
        return {
            "gameId": game_id,
            "stage": stage,
            "shardCount": len(shards),
            "shardResults": shard_results,
            "verifierResult": verifier_result,
            "gateSkippedByVerifier": True,
            "gateExitCode": None,
            "gateResult": None,
            "halted": False,
            "nextAction": "FIX_VERIFIER_FINDINGS",
        }

    phase_fn(f"Phase {stage}: Deterministic Stage Gate")
    gate_args = ["run-gate", "--game", game_id, "--stage", stage]
    if stage == "C2" and bool(workflow_args.get("skip_visual", False)):
        gate_args.append("--skip-visual")
    gate_code, gate_payload = _run_cli_json(repo_root, gate_args)
    log_fn(f"Gate stage={stage} exitCode={gate_code} halted={gate_payload.get('halted', False)}")

    return {
        "gameId": game_id,
        "stage": stage,
        "shardCount": len(shards),
        "shardResults": shard_results,
        "verifierResult": verifier_result,
        "gateSkippedByVerifier": False,
        "gateExitCode": gate_code,
        "gateResult": gate_payload,
        "halted": bool(gate_payload.get("halted", False)),
        "nextAction": "STAGE_GATE_PASSED" if gate_code == 0 else "FIX_GATE_FAILURES",
    }


if "args" in _RUNTIME:
    result = await main(_RUNTIME["args"])  # noqa: F704, PLE1142
    print(json.dumps(result, indent=2, ensure_ascii=False))
