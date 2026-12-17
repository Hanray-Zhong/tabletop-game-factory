"""Unified stage gate runner (B / C1 / C2 / D) with circuit-breaker reporting."""

from __future__ import annotations

import subprocess
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Protocol

from tgf_pipeline.gates.copyright import run_copyright_check
from tgf_pipeline.gates.visual import validate_visual_review
from tgf_pipeline.hashing import compute_prototype_hash, compute_spec_hash, normalize_failure_output
from tgf_pipeline.paths import GamePaths
from tgf_pipeline.schemas.state import GateStage, PipelineState, utc_now_iso
from tgf_pipeline.state.fix_loop import record_gate_failure, record_gate_pass
from tgf_pipeline.state.store import (
    GateApprovalError,
    PipelineStateError,
    atomic_write_text,
    load_state,
)

DEFAULT_COMMAND_TIMEOUT_SECONDS = 600


@dataclass(frozen=True)
class GateCheckSpec:
    """Single external command executed as part of a stage gate."""

    name: str
    command: list[str]
    cwd: Path


class CommandExecutor(Protocol):
    """Callable protocol for executing a gate command and returning `(exit_code, output)`."""

    def __call__(self, cmd: list[str], cwd: Path) -> tuple[int, str]: ...


def subprocess_executor(
    cmd: list[str],
    cwd: Path,
    timeout: int = DEFAULT_COMMAND_TIMEOUT_SECONDS,
) -> tuple[int, str]:
    """Execute a subprocess command with bounded timeout and merged stdout/stderr."""
    try:
        proc = subprocess.run(
            cmd,
            cwd=cwd,
            stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT,
            text=True,
            check=False,
            timeout=timeout,
        )
        return proc.returncode, proc.stdout
    except subprocess.TimeoutExpired as exc:
        partial = exc.stdout if isinstance(exc.stdout, str) else ""
        return 124, f"{partial}\nCommand timed out after {timeout}s: {' '.join(cmd)}".strip()
    except OSError as exc:
        return 127, f"Failed to execute command {' '.join(cmd)}: {exc}"


def _pnpm_filter(pkg_name: str, script: str, *, include_deps: bool = False) -> list[str]:
    selector = f"{pkg_name}..." if include_deps else pkg_name
    return [
        "pnpm",
        "--config.verify-deps-before-run=false",
        "--filter",
        selector,
        script,
    ]


def _pnpm_exec(*args: str) -> list[str]:
    return ["pnpm", "--config.verify-deps-before-run=false", "exec", *args]


def build_stage_commands(paths: GamePaths, stage: GateStage) -> list[GateCheckSpec]:
    """Build deterministic command check specifications for stages B, C1, C2, or D."""
    gid = paths.game_id
    root = paths.repo_root

    if stage == "B":
        rules_pkg = f"@game/{gid}-rules"
        return [
            GateCheckSpec(
                "rules-build", _pnpm_filter(rules_pkg, "build", include_deps=True), root
            ),
            GateCheckSpec("rules-typecheck", _pnpm_filter(rules_pkg, "typecheck"), root),
            GateCheckSpec(
                "rules-eslint",
                _pnpm_exec("eslint", "--max-warnings", "0", f"games/{gid}/rules"),
                root,
            ),
            GateCheckSpec(
                "clause-coverage",
                ["node", "scripts/check-clause-coverage.mjs", gid],
                root,
            ),
            GateCheckSpec(
                "rules-vitest",
                _pnpm_exec("vitest", "run", "--maxWorkers=1", f"games/{gid}/rules"),
                root,
            ),
        ]

    if stage == "C1":
        proto_pkg = f"@game/{gid}-prototype"
        return [
            GateCheckSpec(
                "prototype-build", _pnpm_filter(proto_pkg, "build", include_deps=True), root
            ),
            GateCheckSpec("prototype-typecheck", _pnpm_filter(proto_pkg, "typecheck"), root),
            GateCheckSpec(
                "prototype-eslint",
                _pnpm_exec("eslint", "--max-warnings", "0", f"games/{gid}/prototype"),
                root,
            ),
            GateCheckSpec(
                "prototype-vitest",
                _pnpm_exec("vitest", "run", "--maxWorkers=1", f"games/{gid}/prototype"),
                root,
            ),
        ]

    if stage == "C2":
        assets_pkg = f"@game/{gid}-assets"
        app_pkg = f"@game/{gid}-app"
        specs = [
            GateCheckSpec(
                "assets-build", _pnpm_filter(assets_pkg, "build", include_deps=True), root
            ),
            GateCheckSpec("app-build", _pnpm_filter(app_pkg, "build", include_deps=True), root),
            GateCheckSpec("assets-typecheck", _pnpm_filter(assets_pkg, "typecheck"), root),
            GateCheckSpec("app-typecheck", _pnpm_filter(app_pkg, "typecheck"), root),
            GateCheckSpec(
                "c2-eslint",
                _pnpm_exec(
                    "eslint",
                    "--max-warnings",
                    "0",
                    f"games/{gid}/assets",
                    f"games/{gid}/app",
                ),
                root,
            ),
            GateCheckSpec(
                "c2-vitest",
                _pnpm_exec(
                    "vitest",
                    "run",
                    "--maxWorkers=1",
                    f"games/{gid}/assets",
                    f"games/{gid}/app",
                ),
                root,
            ),
        ]
        e2e_dir = root / "tests" / "e2e"
        if e2e_dir.is_dir():
            matched_specs = sorted(e2e_dir.glob(f"{gid}*.spec.ts"))
            if matched_specs:
                rel_specs = [spec.relative_to(root).as_posix() for spec in matched_specs]
                specs.append(
                    GateCheckSpec(
                        "c2-playwright",
                        _pnpm_exec("playwright", "test", *rel_specs),
                        root,
                    )
                )
        return specs

    if stage == "D":
        return [
            GateCheckSpec(
                "game-vitest",
                _pnpm_exec("vitest", "run", "--maxWorkers=1", f"games/{gid}"),
                root,
            )
        ]

    raise ValueError(f"Unsupported gate stage: {stage!r}")


def _verify_stage_prerequisites(paths: GamePaths, state: PipelineState, stage: GateStage) -> None:
    if state.fixLoop.halted:
        raise PipelineStateError(
            "Pipeline is halted by circuit breaker; run reset-fix-loop before running stage gates"
        )

    if not state.gate1.approved or not state.gate1.specHash:
        raise GateApprovalError(f"Cannot run stage {stage} gate: Gate #1 is not approved")
    try:
        live_spec_hash = compute_spec_hash(paths.game_dir)
    except (FileNotFoundError, ValueError) as exc:
        raise GateApprovalError(f"Cannot verify Gate #1 specHash: {exc}") from exc
    if live_spec_hash != state.gate1.specHash:
        raise GateApprovalError(
            f"Gate #1 specHash mismatch (expected {state.gate1.specHash}, live {live_spec_hash})"
        )

    if stage in ("C2", "D"):
        if not state.gate2.approved or not state.gate2.prototypeHash:
            raise GateApprovalError(f"Cannot run stage {stage} gate: Gate #2 is not approved")
        try:
            live_proto_hash = compute_prototype_hash(paths.game_dir)
        except (FileNotFoundError, ValueError) as exc:
            raise GateApprovalError(f"Cannot verify Gate #2 prototypeHash: {exc}") from exc
        if live_proto_hash != state.gate2.prototypeHash:
            raise GateApprovalError(
                "Gate #2 prototypeHash mismatch "
                f"(expected {state.gate2.prototypeHash}, live {live_proto_hash})"
            )


def _capture_git_diff_stat(repo_root: Path) -> str:
    if not (repo_root / ".git").exists():
        return "（当前目录非 Git 仓库，跳过 git diff --stat）"
    try:
        proc = subprocess.run(
            ["git", "-C", str(repo_root), "diff", "--stat"],
            capture_output=True,
            text=True,
            check=False,
            timeout=10,
        )
        if proc.returncode == 0:
            text = proc.stdout.strip()
            return text or "（工作区无未暂存变更）"
        return f"（git diff --stat 返回退出码 {proc.returncode}）"
    except (OSError, subprocess.TimeoutExpired) as exc:
        return f"（无法获取 git diff --stat：{exc}）"


def _capture_recent_ai_logs(repo_root: Path) -> str | None:
    logs_dir = repo_root / "data" / "logs"
    collector = repo_root / "scripts" / "collect-ai-logs.mjs"
    if not logs_dir.is_dir() or not collector.is_file():
        return None
    try:
        proc = subprocess.run(
            [
                "node",
                str(collector),
                "--logs-dir",
                "data/logs",
                "--since",
                "60m",
                "--level",
                "warn",
                "--format",
                "md",
            ],
            cwd=repo_root,
            capture_output=True,
            text=True,
            check=False,
            timeout=15,
        )
        if proc.returncode == 0 and proc.stdout.strip():
            return proc.stdout.strip()
    except (OSError, subprocess.TimeoutExpired):
        return None
    return None


def _write_circuit_breaker_report(
    paths: GamePaths,
    stage: GateStage,
    state: PipelineState,
    failing_checks: list[dict[str, Any]],
    combined_output: str,
) -> Path:
    lines: list[str] = [
        f"# 熔断报告：{paths.game_id}（阶段 {stage}）",
        "",
        "## 1. 熔断概览",
        f"- **游戏 ID**：`{paths.game_id}`",
        f"- **触发阶段**：`{stage}`",
        f"- **生成时间**：`{utc_now_iso()}`",
        f"- **归一化失败指纹 (`failureHash`)**：`{state.fixLoop.lastFailureHash}`",
        f"- **当前轮次**：`{state.fixLoop.round} / {state.fixLoop.maxRounds}`",
        f"- **连续相同失败次数**：`{state.fixLoop.consecutiveSameFailures}`",
        f"- **熔断原因**：{state.fixLoop.haltedReason or '未知原因'}",
        "",
        "## 2. 本轮失败检查项",
    ]
    for chk in failing_checks:
        lines.append(f"- `{chk['name']}` ({chk['kind']}): {chk.get('summary') or 'FAILED'}")

    normalized_excerpt = normalize_failure_output(combined_output)[:1500]
    lines.extend(
        [
            "",
            "### 归一化失败输出摘要",
            "```text",
            normalized_excerpt or "(empty)",
            "```",
            "",
            "## 3. 修复轮次历史",
            "| 轮次 | 阶段 | 类型 | 时间 | failureHash | 摘要 |",
            "| :--- | :--- | :--- | :--- | :--- | :--- |",
        ]
    )
    for item in state.fixLoop.history:
        short_hash = item.failureHash[:23] if item.failureHash else "-"
        safe_summary = item.summary.replace("|", "\\|").replace("\n", " ")[:120]
        lines.append(
            f"| {item.round} | {item.stage or '-'} | {item.kind} | "
            f"{item.timestamp} | `{short_hash}` | {safe_summary} |"
        )

    diff_stat = _capture_git_diff_stat(paths.repo_root)
    lines.extend(["", "## 4. 工作区变更摘要 (`git diff --stat`)", "```text", diff_stat, "```"])

    log_summary = _capture_recent_ai_logs(paths.repo_root)
    if log_summary:
        lines.extend(["", "## 5. 运行期脱敏日志摘要（近 60 分钟 warn+）", "", log_summary])

    lines.extend(
        [
            "",
            "## 6. 人工介入与解锁命令",
            "请核查上述根因并完成修复后，执行以下命令解锁熔断状态：",
            "",
            "```bash",
            f'tgf-pipeline reset-fix-loop --game {paths.game_id} --reason "<填写根因与修复说明>"',
            "```",
            "",
        ]
    )

    target = paths.circuit_breaker_report_file
    atomic_write_text(target, "\n".join(lines))
    return target


def run_stage_gate(
    paths: GamePaths,
    stage: GateStage,
    executor: CommandExecutor | None = None,
    skip_visual: bool = False,
) -> dict[str, Any]:
    """Run all checks for a pipeline stage, updating state and tripping circuit breaker on fail."""
    state = load_state(paths)
    _verify_stage_prerequisites(paths, state, stage)

    active_executor = executor or subprocess_executor
    checks: list[dict[str, Any]] = []

    for spec in build_stage_commands(paths, stage):
        exit_code, output = active_executor(spec.command, spec.cwd)
        checks.append(
            {
                "name": spec.name,
                "kind": "command",
                "command": list(spec.command),
                "exitCode": exit_code,
                "passed": exit_code == 0,
                "output": output,
                "summary": "PASSED" if exit_code == 0 else f"exitCode={exit_code}",
            }
        )

    copyright_report = run_copyright_check(paths.repo_root, game_id=paths.game_id)
    copyright_lines = [
        f"{item.check} {item.path}:{item.line or 0} {item.message}"
        for item in copyright_report.findings
    ]
    checks.append(
        {
            "name": "copyright",
            "kind": "in-process",
            "passed": copyright_report.passed,
            "output": "\n".join(copyright_lines) if copyright_lines else copyright_report.summary,
            "summary": copyright_report.summary,
            "report": copyright_report.to_dict(),
        }
    )

    if stage == "C2" and not skip_visual:
        visual_result = validate_visual_review(paths)
        visual_out = (
            "\n".join(visual_result["errors"])
            if visual_result["errors"]
            else f"verdict={visual_result['verdict']}"
        )
        checks.append(
            {
                "name": "visual-review",
                "kind": "in-process",
                "passed": bool(visual_result["passed"]),
                "output": visual_out,
                "summary": visual_out,
                "report": visual_result,
            }
        )

    failing = [chk for chk in checks if not chk["passed"]]
    if not failing:
        updated = record_gate_pass(paths, stage)
        return {
            "passed": True,
            "stage": stage,
            "state": updated.model_dump(mode="json"),
            "checks": checks,
        }

    combined_output = "\n\n".join(
        f"[{chk['name']}]\n{str(chk.get('output', '')).strip()}" for chk in failing
    )
    summary = f"Stage {stage} failed checks: {', '.join(chk['name'] for chk in failing)}"
    updated = record_gate_failure(paths, stage, combined_output, summary=summary)

    report_path: str | None = None
    if updated.fixLoop.halted:
        report_file = _write_circuit_breaker_report(
            paths, stage, updated, failing, combined_output
        )
        report_path = str(report_file)

    return {
        "passed": False,
        "stage": stage,
        "halted": updated.fixLoop.halted,
        "failureHash": updated.fixLoop.lastFailureHash,
        "circuitBreakerReportPath": report_path,
        "state": updated.model_dump(mode="json"),
        "checks": checks,
    }
