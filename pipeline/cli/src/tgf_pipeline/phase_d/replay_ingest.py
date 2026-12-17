"""Phase D bug-replay & DiagnosticsBundle ingestion with log correlation and test scaffold."""

from __future__ import annotations

import json
import subprocess
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from tgf_pipeline.paths import GamePaths
from tgf_pipeline.schemas.diagnostics import BugReplayRecord, DiagnosticsBundle
from tgf_pipeline.schemas.state import utc_now_iso
from tgf_pipeline.state.store import atomic_write_text

LOG_COLLECTOR_TIMEOUT_SECONDS = 15


def _parse_input_artifact(
    bundle_path: Path,
) -> tuple[DiagnosticsBundle | None, BugReplayRecord | None]:
    if not bundle_path.is_file():
        raise FileNotFoundError(f"Diagnostics or replay file not found: {bundle_path}")
    raw_text = bundle_path.read_text(encoding="utf-8")
    raw_data = json.loads(raw_text)
    if not isinstance(raw_data, dict):
        raise ValueError("Input bundle/replay JSON must be a JSON object")

    is_diagnostics = any(
        key in raw_data for key in ("clientLogs", "clientSessionId", "mode", "viewport", "summary")
    )
    if is_diagnostics:
        bundle = DiagnosticsBundle.model_validate(raw_data)
        return bundle, bundle.replay
    replay = BugReplayRecord.model_validate(raw_data)
    return None, replay


def _allocate_repro_dir(paths: GamePaths, out_dir: Path | None) -> Path:
    if out_dir is not None:
        target = out_dir.expanduser().resolve()
        target.mkdir(parents=True, exist_ok=True)
        return target

    stamp = datetime.now(UTC).strftime("%Y%m%dT%H%M%SZ")
    base = paths.work_dir / "repro" / stamp
    if not base.exists():
        base.mkdir(parents=True, exist_ok=True)
        return base

    idx = 1
    while True:
        candidate = paths.work_dir / "repro" / f"{stamp}-{idx}"
        if not candidate.exists():
            candidate.mkdir(parents=True, exist_ok=True)
            return candidate
        idx += 1


def _collect_correlated_logs(
    paths: GamePaths,
    bundle_path: Path,
    logs_dir: Path | None,
    *,
    is_diagnostics_bundle: bool,
) -> tuple[bool, str]:
    effective_logs = (
        logs_dir.expanduser().resolve()
        if logs_dir is not None
        else paths.repo_root / "data" / "logs"
    )
    collector = paths.repo_root / "scripts" / "collect-ai-logs.mjs"
    if not effective_logs.is_dir():
        return False, "（未发现日志目录，跳过服务端/客户端磁盘日志关联）"
    if not collector.is_file():
        return False, "（未找到 scripts/collect-ai-logs.mjs，跳过磁盘日志关联）"

    cmd = [
        "node",
        str(collector),
        "--logs-dir",
        str(effective_logs),
        "--bundle",
        str(bundle_path.resolve()),
        "--format",
        "md",
    ]
    if not is_diagnostics_bundle:
        cmd.extend(["--game", paths.game_id])

    try:
        proc = subprocess.run(
            cmd,
            cwd=paths.repo_root,
            capture_output=True,
            text=True,
            check=False,
            timeout=LOG_COLLECTOR_TIMEOUT_SECONDS,
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        return False, f"（调用 collect-ai-logs.mjs 失败：{exc}）"

    if proc.returncode != 0:
        err_text = (proc.stderr or proc.stdout).strip()[:300]
        return False, f"（collect-ai-logs.mjs 返回退出码 {proc.returncode}：{err_text}）"

    output = proc.stdout.strip()
    if not output:
        return False, "（collect-ai-logs.mjs 未返回日志摘要）"
    return True, output


def _render_repro_dossier(
    paths: GamePaths,
    source_name: str,
    bundle: DiagnosticsBundle | None,
    replay: BugReplayRecord | None,
    correlated_logs_md: str,
) -> str:
    input_kind = "DiagnosticsBundle" if bundle is not None else "BugReplayRecord"
    mode_label = bundle.mode if bundle is not None else "replay-only"

    lines: list[str] = [
        f"# 阶段 D 缺陷复现档案：{paths.game_id}",
        "",
        "## 1. 诊断包元信息",
        f"- **游戏 ID**：`{paths.game_id}`",
        f"- **来源文件**：`{source_name}`（类型：`{input_kind}`）",
        f"- **归档时间**：`{utc_now_iso()}`",
        f"- **对局模式**：`{mode_label}`",
    ]
    if bundle is not None:
        lines.extend(
            [
                f"- **导出时间**：`{bundle.exportedAt}`",
                f"- **客户端会话 (`clientSessionId`)**：`{bundle.clientSessionId}`",
                f"- **房间号 (`roomCode`)**：`{bundle.roomCode or '无'}`",
                f"- **验收场景 (`scenarioId`)**：`{bundle.scenarioId or '无'}`",
                (
                    f"- **视口信息**：`{int(bundle.viewport.width)}x{int(bundle.viewport.height)} "
                    f"@ dpr={bundle.viewport.dpr}`"
                ),
            ]
        )
        if bundle.activePackMeta is not None:
            lines.append(
                f"- **激活资源包**：`{bundle.activePackMeta.packId}` "
                f"（渲染模式：`{bundle.activePackMeta.renderMode}`）"
            )
    elif replay is not None and replay.activePackMeta is not None:
        lines.append(
            f"- **激活资源包**：`{replay.activePackMeta.packId}` "
            f"（渲染模式：`{replay.activePackMeta.renderMode}`）"
        )

    lines.extend(["", "## 2. Replay 回放摘要"])
    if replay is not None:
        lines.extend(
            [
                f"- **随机种子 (`seed`)**：`{replay.seed}`",
                f"- **玩家列表**：`{', '.join(replay.config.playerIds)}`",
                f"- **总动作步数**：`{len(replay.actionLog)}`",
                f"- **终态哈希 (`finalStateHash`)**：`{replay.finalStateHash}`",
            ]
        )
        tail_start = max(0, len(replay.actionLog) - 5)
        tail = replay.actionLog[tail_start:]
        if tail:
            lines.extend(
                [
                    "",
                    "### 末尾动作轨迹（最多最近 5 步）",
                    "| 步序 | 行动者 | 动作类型 | stateHashAfter |",
                    "| :--- | :--- | :--- | :--- |",
                ]
            )
            for idx, step in enumerate(tail, start=tail_start + 1):
                lines.append(
                    f"| {idx} | `{step.actorId}` | `{step.action.type}` | "
                    f"`{step.stateHashAfter or '-'}` |"
                )
    else:
        lines.append(
            "- 当前诊断包处于联机模式（`mode=online`），按 1A 与隐藏信息隔离红线不导出全局 "
            "`ReplaySnapshot`；请结合 `roomCode`、`clientSessionId` 与服务端权威日志定位。"
        )

    lines.extend(["", "## 3. 客户端日志摘要"])
    if bundle is not None:
        lines.append(
            f"- 日志计数：总计 `{bundle.summary.totalClientLogs}` 条，"
            f"错误 `{bundle.summary.errorCount}` 条，告警 `{bundle.summary.warnCount}` 条。"
        )
        notable = [entry for entry in bundle.clientLogs if entry.level in ("error", "warn")]
        if notable:
            for entry in notable[:20]:
                code_tag = f" [{entry.errorCode}]" if entry.errorCode else ""
                req_tag = f" (req={entry.requestId})" if entry.requestId else ""
                lines.append(
                    f"- `{entry.ts}` `[{entry.level.upper()}]` ({entry.source}) "
                    f"`{entry.event}`{code_tag}: {entry.message}{req_tag}"
                )
        else:
            lines.append("- （客户端日志中无 warn/error 级别记录）")
    else:
        lines.append("- （纯 `BugReplayRecord` 输入，未附带客户端日志数组）")

    lines.extend(
        [
            "",
            "## 4. 关联服务端/客户端磁盘日志汇总",
            "",
            correlated_logs_md,
            "",
            "## 5. 推荐修复闭环步骤",
            (
                f"1. 将同目录生成的 `repro.test.ts.draft` 审阅并迁入 "
                f"`games/{paths.game_id}/rules/tests/`（或联机集成测试目录），先确认红灯复现缺陷。"
            ),
            (
                "2. 在对应三层边界内实施最小修复"
                "（严禁向公开源码引入私有路径、商业名称或 `data:` URI）。"
            ),
            (
                f"3. 运行阶段 D 门禁："
                f"`tgf-pipeline run-gate --game {paths.game_id} --stage D` 与全仓测试验证。"
            ),
            (
                "4. 若触发熔断，查阅 `circuit-breaker-report.md` "
                "并在人工修复后执行 `reset-fix-loop`。"
            ),
            "",
        ]
    )
    return "\n".join(lines)


def _render_test_draft(
    paths: GamePaths, bundle: DiagnosticsBundle | None, replay: BugReplayRecord | None
) -> str:
    if replay is not None:
        snapshot_json = json.dumps(replay.model_dump(mode="json"), indent=2, ensure_ascii=False)
        return (
            "import { describe, expect, it } from 'vitest';\n"
            "import { verifyReplay, type ReplaySnapshot } from '@factory/core';\n"
            f"// TODO: 从 '@game/{paths.game_id}-rules' 导入对应游戏的 GameDefinition\n"
            f"// import {{ gameDefinition }} from '@game/{paths.game_id}-rules';\n\n"
            f"const replaySnapshot: ReplaySnapshot = {snapshot_json} "
            "as unknown as ReplaySnapshot;\n\n"
            f"describe('Phase D regression repro ({paths.game_id})', () => {{\n"
            "  it('reproduces deterministic replay state hash from bug-replay bundle', () => {\n"
            "    // 将下方占位 gameDefinition 替换为真实引擎定义后取消注释运行：\n"
            "    // const result = verifyReplay(gameDefinition, replaySnapshot);\n"
            "    // expect(result).toEqual({\n"
            "    //   ok: true,\n"
            "    //   finalStateHash: replaySnapshot.finalStateHash,\n"
            "    // });\n"
            "    expect(typeof verifyReplay).toBe('function');\n"
            f"    expect(replaySnapshot.gameId).toBe({json.dumps(paths.game_id)});\n"
            f"    expect(replaySnapshot.seed).toBe({json.dumps(replay.seed)});\n"
            "    expect(replaySnapshot.finalStateHash).toBe("
            f"{json.dumps(replay.finalStateHash)});\n"
            "  });\n"
            "});\n"
        )

    assert bundle is not None
    notable_events = [
        f"{entry.level.upper()} {entry.source}:{entry.event} - "
        f"{' '.join(entry.message.splitlines()).strip()}"
        for entry in bundle.clientLogs
        if entry.level in ("error", "warn")
    ]
    checklist_lines = (
        "\n".join(f"//   - {item}" for item in notable_events[:10])
        if notable_events
        else "//   - （客户端日志无 warn/error，请结合服务端日志排查）"
    )
    return (
        "import { describe, expect, it } from 'vitest';\n\n"
        f"// Phase D 联机缺陷核查清单（mode=online，未导出全局 Replay）\n"
        f"// - gameId: {paths.game_id}\n"
        f"// - roomCode: {bundle.roomCode or 'N/A'}\n"
        f"// - clientSessionId: {bundle.clientSessionId}\n"
        f"// - scenarioId: {bundle.scenarioId or 'N/A'}\n"
        "// - 关键告警/错误事件：\n"
        f"{checklist_lines}\n"
        "// TODO: 依据 repro-dossier.md 中的关联服务端权威日志，\n"
        "// 构造脱敏后的最小规则/联机回归测试。\n\n"
        f"describe('Phase D online regression checklist ({paths.game_id})', () => {{\n"
        "  it.todo('reconstructs deterministic server-authoritative repro without hidden info');\n"
        "  it('records online correlation identifiers', () => {\n"
        f"    const meta = {{\n"
        f"      gameId: {json.dumps(paths.game_id)},\n"
        f"      roomCode: {json.dumps(bundle.roomCode)},\n"
        f"      clientSessionId: {json.dumps(bundle.clientSessionId)},\n"
        "    };\n"
        f"    expect(meta.gameId).toBe({json.dumps(paths.game_id)});\n"
        "  });\n"
        "});\n"
    )


def ingest_bug_replay(
    paths: GamePaths,
    bundle_path: Path,
    logs_dir: Path | None = None,
    out_dir: Path | None = None,
) -> dict[str, Any]:
    """Validate a DiagnosticsBundle or BugReplayRecord and generate Phase D repro artifacts."""
    resolved_bundle = bundle_path.expanduser().resolve()
    bundle, replay = _parse_input_artifact(resolved_bundle)

    actual_game_id = bundle.gameId if bundle is not None else (replay.gameId if replay else "")
    if actual_game_id != paths.game_id:
        raise ValueError(
            f"Bundle gameId {actual_game_id!r} does not match expected {paths.game_id!r}"
        )
    if bundle is not None and replay is not None and replay.gameId != bundle.gameId:
        raise ValueError(
            f"Nested replay.gameId {replay.gameId!r} does not match bundle.gameId "
            f"{bundle.gameId!r}"
        )

    repro_dir = _allocate_repro_dir(paths, out_dir)
    correlated_included, correlated_md = _collect_correlated_logs(
        paths, resolved_bundle, logs_dir, is_diagnostics_bundle=bundle is not None
    )

    source_display = (
        resolved_bundle.relative_to(paths.repo_root).as_posix()
        if resolved_bundle.is_relative_to(paths.repo_root)
        else resolved_bundle.name
    )
    dossier_path = repro_dir / "repro-dossier.md"
    test_draft_path = repro_dir / "repro.test.ts.draft"

    dossier_md = _render_repro_dossier(paths, source_display, bundle, replay, correlated_md)
    test_draft_ts = _render_test_draft(paths, bundle, replay)

    atomic_write_text(dossier_path, dossier_md)
    atomic_write_text(test_draft_path, test_draft_ts)

    return {
        "reproDir": str(repro_dir),
        "dossierPath": str(dossier_path),
        "testDraftPath": str(test_draft_path),
        "hasReplay": replay is not None,
        "correlatedLogsIncluded": correlated_included,
    }
