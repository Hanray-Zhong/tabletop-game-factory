"""Antigravity `run_workflow` script for Phase B / C1 / C2 sharded parallel build & iteration.

Triggered when `entityCount >= 30` or `interactiveModuleCount >= 5`, or when iterating on
Gate #1/#2/#3 / playtest feedback (`mode="iterate"`).
Natively supports both public (`public-1a`) platform repos and standalone `private-mod`
repos via `.tgf-repo.json` platform root discovery.
"""

from __future__ import annotations

import json
import os
import shlex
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

ALLOWED_STAGES = ("B", "C1", "C2")
ALLOWED_MODES = ("build", "iterate")
C1_SCREENSHOT_EXTS = frozenset({".png", ".jpg", ".jpeg", ".webp"})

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
    """Resolve platform root: arg > env > local config > .tgf-sdk > user config > legacy."""
    if explicit is not None and str(explicit).strip():
        cand = Path(str(explicit)).expanduser().resolve()
        if not _has_cli_project(cand):
            raise FileNotFoundError(f"Invalid platform_root {cand}: missing pipeline/cli")
        return cand
    env_val = os.environ.get("TGF_PLATFORM_ROOT", "").strip()
    if env_val:
        cand = Path(env_val).expanduser().resolve()
        if not _has_cli_project(cand):
            raise FileNotFoundError(f"Invalid TGF_PLATFORM_ROOT {cand}: missing pipeline/cli")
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
    u_ov = os.environ.get("TGF_USER_CONFIG_PATH", "").strip()
    u_cfg = Path(u_ov).expanduser() if u_ov else (
        Path.home() / ".config" / "tabletop-game-factory" / "config.json"
    )
    user_found = _read_local_platform(u_cfg)
    if user_found is not None:
        return user_found
    base_dirs = (main_root, resolved) if main_root is not None else (resolved,)
    for cfg_path in [d / ".tgf-repo.json" for d in roots]:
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
            p = Path(raw_plat.strip()).expanduser()
            for base in (Path("/"),) if p.is_absolute() else base_dirs:
                cand = p.resolve() if p.is_absolute() else (base / p).resolve()
                if _has_cli_project(cand):
                    return cand
        sdk_specs = parsed.get("sdkSpecifiers")
        if isinstance(sdk_specs, dict):
            for val in sdk_specs.values():
                if isinstance(val, str) and val.startswith("file:"):
                    p = Path(val[5:].strip()).expanduser()
                    for base in (Path("/"),) if p.is_absolute() else base_dirs:
                        target = p.resolve() if p.is_absolute() else (base / p).resolve()
                        for anc in (target, *target.parents):
                            if _has_cli_project(anc):
                                return anc
    sf = _RUNTIME.get("__file__")
    if isinstance(sf, str) and sf:
        parents = Path(sf).resolve().parents
        if len(parents) > 3 and _has_cli_project(parents[3]):
            return parents[3]
    return resolved


def _build_cli_cmd(
    repo_root: Path, cli_args: list[str], platform_root: Path | None = None
) -> list[str]:
    plat = _resolve_platform_root(repo_root, platform_root)
    venv_bin = plat / "pipeline" / "cli" / ".venv" / "bin" / "tgf-pipeline"
    if venv_bin.is_file():
        return [str(venv_bin), "--repo-root", str(repo_root), "--json", *cli_args]
    return [
        "uv", "run", "--offline", "--frozen", "--project",
        str(plat / "pipeline" / "cli"), "tgf-pipeline",
        "--repo-root", str(repo_root), "--json", *cli_args,
    ]


def _run_cli_json(
    repo_root: Path, cli_args: list[str], platform_root: Path | None = None
) -> tuple[int, dict[str, Any]]:
    proc = subprocess.run(
        _build_cli_cmd(repo_root, cli_args, platform_root=platform_root),
        cwd=repo_root, capture_output=True, text=True, check=False,
    )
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
    seen: dict[str, tuple[str, str]] = {}
    for shard in shards:
        name, scope = str(shard.get("name", "")).strip(), str(shard.get("scope", "")).strip()
        raw_owned = [str(p) for p in shard.get("ownedPaths", []) if str(p).strip()]
        if not name or not scope or not raw_owned:
            raise ValueError(f"Each shard requires non-empty `name`, `scope`, `ownedPaths`: {shard!r}")
        for raw_path in raw_owned:
            norm = _normalize_owned_path(raw_path)
            nk = norm.casefold()
            for ek, (en, owner) in seen.items():
                if nk == ek or nk.startswith(f"{ek}/") or ek.startswith(f"{nk}/"):
                    raise ValueError(f"Overlapping file ownership between {norm!r} ({name!r}) and {en!r} ({owner!r})")
            seen[nk] = (norm, name)


def _compliance_clause(profile: str) -> str:
    if profile == "private-mod":
        return (
            "单手工源码文件 ≤ 500 物理行；合规档位 `private-mod` 允许正式中文译名与贴合主题的程序化占位，"
            "但仍绝对禁止入库官方图片/PDF/3D 模型/音频、`inputs/`、`*.local.*`、`*.tgp`/`*.tgm` 及个人绝对路径。"
        )
    return (
        "单手工源码文件 ≤ 500 物理行；合规档位 `public-1a` 严守 1A 去主题化，"
        "严禁商业桌游名、原书原句、二进制媒体及个人绝对路径。"
    )


def _fmt_repo_path(repo_root: Path | None, rel: str) -> str:
    return (repo_root / rel).as_posix() if repo_root is not None else rel


def _build_shard_prompt(
    game_id: str, stage: str, shard: dict[str, Any], *, repo_root: Path | None = None,
    profile: str = "public-1a", mode: str = "build", feedback_summary: str = "",
    issue_number: int | str | None = None, cli_project: str = "pipeline/cli",
) -> str:
    owned_lines = "\n".join(f"- `{_fmt_repo_path(repo_root, p)}`" for p in shard["ownedPaths"])
    repo_line = f"目标仓库根目录：`{repo_root}`\n" if repo_root is not None else ""
    repo_arg = shlex.quote(str(repo_root)) if repo_root is not None else "."
    if stage == "B":
        stage_rules = (
            "纯 TS 确定性规则模块：仅依赖 `@factory/core`，零 React/DOM/`Math.random()`/`Date.now()`，"
            "测试标题须标注 `[<clauseId>]`。"
        )
    elif stage == "C1":
        stage_rules = (
            "空间灰盒桌游原型模块（挂载 `/prototype/:gameId`）：严禁退化为白底纯文本表单或无样式裸按钮；"
            "必须单屏 `100% × 100%` 锁定且 `overflow: hidden`（`1440×900` 与 `1280×720` 零整页滚屏），"
            "具备清晰三层分区（顶部多人对手带+弹窗检视对手阵地 / 中部全体共享公共桌面 / 底部阵营个人区+"
            "单行防折行重叠扇形手牌）、实体卡牌（零内部 `c-*` 实例 ID）、指针拖拽出牌+点选兜底与非阻塞动效、"
            "独立详尽规则弹窗（`open-rules-modal-btn`）、固定流程高亮锁定式交互教程（`open-tutorial-btn`）"
            "及不撑高页面的浮层调试抽屉；仅只读调用 `rules/`，严禁 `node:fs`/`rules/kb/**`/静态媒体；"
            f"真实货架 Playwright E2E 须输出多态实机截图至 `data/pipeline/{game_id}/c1-screenshots/`。"
        )
    else:
        stage_rules = (
            "1B 全视口表现模块：严守 `game-presentation-spec.md` v1.3（单屏零滚动、三层分区、拖拽与动效、"
            "独立规则弹窗与固定流程交互教程承接），零 `node:fs`/`rules/kb/**`/静态媒体，"
            "全简体中文（`zh-CN`）并支持 `full-card`/`artwork-only` 与语义层。"
        )
    iter_block = ""
    if mode == "iterate":
        issue_note = f"（关联 Issue #{issue_number}）" if issue_number is not None else ""
        iter_block = (
            f"\n**迭代整改上下文（mode=iterate{issue_note}）**：\n"
            f"{feedback_summary or '聚焦修复上轮验收与实机反馈缺陷，保持既有已通过条款与契约零回退。'}\n"
        )
    return (
        f"你是阶段 {stage} 分片实现工程师（gameId=`{game_id}`, profile=`{profile}`, "
        f"mode=`{mode}`, shard=`{shard['name']}`）。\n"
        f"{repo_line}任务范围：{shard['scope']}\n"
        f"{iter_block}\n"
        f"**严格文件所有权（仅允许创建或修改下列文件）**：\n{owned_lines}\n\n"
        "红线约束：\n"
        f"1. {stage_rules}\n"
        f"2. {_compliance_clause(profile)}\n"
        f"3. 需查规则条款时运行 `uv run --offline --no-sync --project {shlex.quote(cli_project)} "
        f"tgf-pipeline --repo-root {repo_arg} query-kb --game {game_id} --q <词>`，"
        "严禁读取 `inputs/` 或 `de-theme-map.local.json`。\n"
        "4. 禁止修改共享入口之外的其他分片文件，禁止修改 `.pipeline-state.json`。\n"
        "5. 完成后调用 `finish` 工具返回结构化摘要。"
    )


def _build_verifier_prompt(
    game_id: str, stage: str, shards: list[dict[str, Any]], *, repo_root: Path | None = None,
    profile: str = "public-1a", mode: str = "build", feedback_summary: str = "",
) -> str:
    shard_summary = "\n".join(
        f"- `{s['name']}`: {', '.join(_fmt_repo_path(repo_root, p) for p in s['ownedPaths'])}"
        for s in shards
    )
    repo_line = f"目标仓库根目录：`{repo_root}`（跨仓审阅请直接使用下方完整路径调用 `read_file`）。\n" if repo_root is not None else ""
    compliance_line = (
        "3. 确认 `private-mod` 合规（零官方图片/PDF/3D/音频、零 `inputs/`/`*.local.*` 引用、零个人绝对路径）；\n"
        if profile == "private-mod"
        else "3. 确认 `public-1a` 零商业名词与原书长句泄露；\n"
    )
    extra_c1 = (
        "4. 阶段 C1 专项核查：确认单屏锁定零滚屏（1440×900 & 1280×720）、三层清晰分区与多人对手弹窗、"
        "实体卡牌拖拽+点选与动效、独立规则书弹窗、固定流程交互教程脚本与高亮锁定、"
        "无吞边裸按钮/内部实例 ID 泄漏/虚假奖励高亮/终局算术误差；\n"
        if stage == "C1"
        else ""
    )
    finish_idx = 5 if stage == "C1" else 4
    iter_note = (
        f"\n迭代重点核查（mode=iterate）：{feedback_summary}\n"
        if mode == "iterate" and feedback_summary
        else ""
    )
    return (
        f"你是阶段 {stage} 专职只读质量把关 Verifier（gameId=`{game_id}`, profile=`{profile}`）。\n"
        f"{repo_line}请勿修改业务实现，仅执行只读审阅：\n"
        f"{shard_summary}\n"
        f"{iter_note}\n"
        "核查清单：\n"
        "1. 确认各分片导出符号与共享类型契约完全对齐，无重复逻辑或漏接模块；\n"
        "2. 确认三层边界（规则零 UI/随机、原型/应用零 `fs`/静态媒体）、单文件 ≤ 500 行、全简体中文；\n"
        f"{compliance_line}"
        f"{extra_c1}"
        f"{finish_idx}. 调用 `finish` 工具输出 `PASS` 或 `FAIL` 与精确待修文件定位（如有）。"
    )


def _discover_c1_screenshots(repo_root: Path, game_id: str) -> list[str]:
    shots_dir = repo_root / "data" / "pipeline" / game_id / "c1-screenshots"
    if shots_dir.is_symlink() or not shots_dir.is_dir():
        return []
    if not shots_dir.resolve().is_relative_to(repo_root.resolve()):
        return []
    found: list[str] = []
    for item in sorted(shots_dir.rglob("*")):
        if item.is_symlink() or not item.is_file() or item.name.startswith("._"):
            continue
        if item.suffix.lower() in C1_SCREENSHOT_EXTS and item.stat().st_size > 0:
            found.append(item.relative_to(repo_root).as_posix())
    return found


def _build_c1_visual_verifier_prompt(
    game_id: str, screenshot_paths: list[str], *, repo_root: Path | None = None,
    profile: str = "public-1a", mode: str = "build", feedback_summary: str = "",
) -> str:
    shot_lines = "\n".join(f"- `{_fmt_repo_path(repo_root, p)}`" for p in screenshot_paths)
    repo_line = f"目标仓库根目录：`{repo_root}`\n" if repo_root is not None else ""
    iter_note = (
        f"\n本轮迭代重点复核（mode=iterate）：{feedback_summary}\n"
        if mode == "iterate" and feedback_summary
        else ""
    )
    return (
        f"你是阶段 C1 多模态实机视觉 Verifier（gameId=`{game_id}`, profile=`{profile}`）。\n"
        f"{repo_line}{iter_note}"
        "请使用 `read_file` **逐张查看**以下全部真实 Chromium 实机截图（禁止跳过任何一张）：\n"
        f"{shot_lines}\n\n"
        "视觉红线核查清单（命中任一 P0/P1 即判 `FAIL`）：\n"
        "1. 必须是单屏零滚屏的空间灰盒桌游桌面（1440×900 与 1280×720 均无外层滚动条、无白底表单、无异常白边）；\n"
        "2. 顶部对手带、中部全体共享公共桌面与底部个人区身份一目了然；按钮无 CSS Preflight 吞边；\n"
        "3. 手牌单行清晰无遮挡、无文字重叠、无内部实例 ID 泄漏；规则书弹窗与交互教程高亮卡不遮挡目标；\n"
        "4. 阶段提示、拖拽/奖励高亮与终局总分分项算术严格自洽（各分项之和与总分精确一致）；\n"
        "5. 调用 `finish` 工具输出 `PASS` 或 `FAIL` 与逐张核查结论。"
    )


async def main(workflow_args: dict[str, Any]) -> dict[str, Any]:
    """Execute disjoint parallel build/iterate shards, read-only verifier, and deterministic gate."""
    agent_fn = _RUNTIME["agent"]
    parallel_fn = _RUNTIME["parallel"]
    phase_fn = _RUNTIME.get("phase", lambda _name: None)
    log_fn = _RUNTIME.get("log", lambda *_args: None)

    game_id, stage = str(workflow_args["game_id"]), str(workflow_args["stage"]).upper()
    if stage not in ALLOWED_STAGES:
        raise ValueError(f"Unsupported parallel build stage {stage!r}; expected {ALLOWED_STAGES}")
    mode = str(workflow_args.get("mode", "build")).strip().lower()
    if mode not in ALLOWED_MODES:
        raise ValueError(f"Unsupported workflow mode {mode!r}; expected one of {ALLOWED_MODES}")

    repo_root, cwd_resolved = Path(str(workflow_args.get("repo_root", "."))).resolve(), Path.cwd().resolve()
    if not workflow_args.get("allow_cwd_mismatch", False) and cwd_resolved != repo_root:
        raise RuntimeError(
            f"run_workflow Cwd ({cwd_resolved}) != repo_root ({repo_root}). "
            "Pass Cwd=<abs-worktree-path> so workspace='inherit' agents match the target worktree."
        )
    explicit_plat = workflow_args.get("platform_root")
    platform_root = _resolve_platform_root(repo_root, explicit_plat)
    cli_project = "pipeline/cli" if platform_root == repo_root else str(platform_root / "pipeline" / "cli")
    feedback_summary = str(workflow_args.get("feedback_summary", "") or "").strip()
    issue_number = workflow_args.get("issue_number")

    shards: list[dict[str, Any]] = list(workflow_args.get("shards", []))
    _validate_shards(shards)

    phase_fn(f"Phase {stage} ({mode}): Approval Lock Precheck")
    status_code, status_payload = (
        _run_cli_json(repo_root, ["status", "--game", game_id], platform_root=platform_root)
        if explicit_plat is not None
        else _run_cli_json(repo_root, ["status", "--game", game_id])
    )
    if status_code != 0:
        raise RuntimeError(f"Failed to query status for {game_id}: {status_payload}")
    if status_payload.get("halted"):
        raise RuntimeError(f"Pipeline for {game_id} is halted by circuit breaker; manual reset required")
    required_flag = "canEditRulesSrc" if stage in ("B", "C1") else "canEditAppSrc"
    if not status_payload.get(required_flag):
        raise PermissionError(f"Approval lock forbids editing stage {stage} ({required_flag}=False)")
    profile = str(status_payload.get("profile", "public-1a"))

    phase_fn(f"Phase {stage} ({mode}): Disjoint Parallel Implementation")
    shard_results = await parallel_fn(
        shards,
        lambda s: agent_fn(
            prompt=_build_shard_prompt(
                game_id, stage, s, repo_root=repo_root,
                profile=profile, mode=mode, feedback_summary=feedback_summary,
                issue_number=issue_number, cli_project=cli_project,
            ),
            schema=SHARD_RESULT_SCHEMA, role=f"Phase{stage}-Shard-{s['name']}", model="flash",
        ),
    )
    log_fn(f"Completed {len(shard_results)} shard(s) ({game_id} {stage}/{mode}/{profile})")

    phase_fn(f"Phase {stage} ({mode}): Read-Only Independent Verification")
    verifier_result = await agent_fn(
        prompt=_build_verifier_prompt(
            game_id, stage, shards, repo_root=repo_root,
            profile=profile, mode=mode, feedback_summary=feedback_summary,
        ),
        schema=VERIFIER_RESULT_SCHEMA, role=f"Phase{stage}-ReadOnly-Verifier",
        type_name="research", model="pro",
    )
    verifier_verdict = str(verifier_result.get("verdict", "FAIL")).upper()
    log_fn(f"Verifier verdict={verifier_verdict}")
    if verifier_verdict != "PASS":
        log_fn("Skipping deterministic run-gate because Read-Only Verifier returned FAIL.")
        return {
            "gameId": game_id, "stage": stage, "mode": mode, "profile": profile,
            "shardCount": len(shards), "shardResults": shard_results,
            "verifierResult": verifier_result, "gateSkippedByVerifier": True,
            "gateExitCode": None, "gateResult": None, "halted": False,
            "nextAction": "FIX_VERIFIER_FINDINGS",
        }

    phase_fn(f"Phase {stage} ({mode}): Deterministic Stage Gate")
    gate_args = ["run-gate", "--game", game_id, "--stage", stage]
    if bool(workflow_args.get("skip_visual", False)):
        gate_args.append("--skip-visual")
    if bool(workflow_args.get("skip_e2e", False)):
        gate_args.append("--skip-e2e")
    gate_code, gate_payload = (
        _run_cli_json(repo_root, gate_args, platform_root=platform_root)
        if explicit_plat is not None
        else _run_cli_json(repo_root, gate_args)
    )
    log_fn(f"Gate stage={stage} exitCode={gate_code} halted={gate_payload.get('halted', False)}")

    visual_verifier_result: dict[str, Any] | None = None
    next_action = "STAGE_GATE_PASSED" if gate_code == 0 else "FIX_GATE_FAILURES"
    if stage == "C1" and gate_code == 0 and not bool(workflow_args.get("skip_visual", False)):
        c1_shots = _discover_c1_screenshots(repo_root, game_id)
        if not c1_shots:
            log_fn(
                f"C1 gate passed but no screenshots found under "
                f"data/pipeline/{game_id}/c1-screenshots/; requiring capture before Gate #2."
            )
            next_action = "MISSING_C1_SCREENSHOTS"
        else:
            phase_fn("Phase C1: Multimodal Visual Verification")
            visual_verifier_result = await agent_fn(
                prompt=_build_c1_visual_verifier_prompt(
                    game_id, c1_shots, repo_root=repo_root,
                    profile=profile, mode=mode, feedback_summary=feedback_summary,
                ),
                schema=VERIFIER_RESULT_SCHEMA, role="PhaseC1-Visual-Verifier",
                type_name="research", model="pro",
            )
            vis_verdict = str(visual_verifier_result.get("verdict", "FAIL")).upper()
            log_fn(f"C1 visual verifier verdict={vis_verdict} screenshots={len(c1_shots)}")
            if vis_verdict != "PASS":
                next_action = "FIX_VISUAL_VERIFIER_FINDINGS"

    return {
        "gameId": game_id, "stage": stage, "mode": mode, "profile": profile,
        "shardCount": len(shards), "shardResults": shard_results,
        "verifierResult": verifier_result, "visualVerifierResult": visual_verifier_result,
        "gateSkippedByVerifier": False, "gateExitCode": gate_code,
        "gateResult": gate_payload, "halted": bool(gate_payload.get("halted", False)),
        "nextAction": next_action,
    }


if "args" in _RUNTIME:
    result = await main(_RUNTIME["args"])  # noqa: F704, PLE1142
    print(json.dumps(result, indent=2, ensure_ascii=False))
