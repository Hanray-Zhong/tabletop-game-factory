# `pipeline/` — 自动化流水线编排与确定性 CLI 规范

本目录承载 M2 自动化桌游生产流水线的确定性 Python CLI（`pipeline/cli/`）与 Antigravity `run_workflow` 编排模板（`pipeline/antigravity/`），采用 **Antigravity 原生多模态驱动 + Python CLI 强契约门禁（零外部 API Key 依赖）**。

## 1. Python 环境与工具链铁律

- 统一使用 `uv` 管理 `pipeline/cli/.venv`（依赖锁定在 `pipeline/cli/uv.lock`），要求 Python `3.13`（复用本机 pyenv `3.13.14`，禁止向系统 Python 安装依赖）；首次冷检出或合并至 `main` 后执行一次 `uv --no-python-downloads sync --offline --frozen --project pipeline/cli`（冷缓存时去掉 `--offline`）即可初始化 `.venv`。
- 运行命令示例：`uv run --project pipeline/cli tgf-pipeline <subcommand>`、`uv run --project pipeline/cli pytest`、`uv run --project pipeline/cli ruff check`。
- `.venv/`、`__pycache__/`、`.pytest_cache/` 与临时运行产物严禁提交；所有 PDF 拆页 PNG、草稿 JSON、视觉评审与熔断报告统一写入已 `.gitignore` 的 `data/pipeline/<game-id>/`。

## 2. 确定性边界与安全红线

- **跨语言哈希零漂移**：`specHash`（`rules/kb/clauses.json`、`rules/kb/ambiguities.json`、`assets/slots.json`）、`prototypeHash`（`prototype/src/**`）与 `appHash`（`app/src/**`）统一对排序后的相对路径 + LF 归一化 UTF-8 字节做 SHA-256，必须与 `.agents/hooks/pipeline-gate-guard.mjs` 逐字节一致。
- **状态机与熔断不可绕过**：`games/<id>/.pipeline-state.json` 仅允许由 `tgf-pipeline` 写入；连续 2 轮同错（归一化 `failureHash` 相同）或累计 5 轮门禁失败立即置 `halted: true`，仅人工执行 `reset-fix-loop` 可解锁。
- **1A 零泄露**：严禁把 `inputs/` 中的原版规则文本、专有名词或页图复制到 `games/`；`check-copyright` 在阶段 A 入库与阶段 B/C/D 门禁中强制运行。
- **单文件 ≤ 500 物理行**：`pipeline/cli/src/**` 下全部手工源码不得超过 500 物理行，高内聚按职责拆分。

## 3. Antigravity 编排与 `/swarm` 边界

- 常规与中大型桌游默认使用 `.agents/skills/` 中经用户显式授权的领域 Skill 与 `pipeline/antigravity/workflows/` 并发模板（页数 ≥ 16 或实体 ≥ 30 时分片并行）。
- 严禁 CLI 或 Agent 静默自启 `/swarm`；仅在 `approval/phase-a-review.md` 给出人工参考建议，需用户显式触发。
