# `pipeline/` — 自动化流水线编排与确定性 CLI 规范

本目录承载 M2 自动化桌游生产流水线的确定性 Python CLI（`pipeline/cli/`）与 Antigravity `run_workflow` 编排模板（`pipeline/antigravity/`），采用 **Antigravity 原生多模态驱动 + Python CLI 强契约门禁（零外部 API Key 依赖）**。

## 1. Python 环境与工具链铁律

- 统一使用 `uv` 管理 `pipeline/cli/.venv`（依赖锁定在 `pipeline/cli/uv.lock`），要求 Python `3.13`（复用本机 pyenv `3.13.14`，禁止向系统 Python 安装依赖）；首次冷检出或合并至 `main` 后执行一次 `uv --no-python-downloads sync --offline --frozen --project pipeline/cli`（冷缓存时去掉 `--offline`）即可初始化 `.venv`。
- 运行命令示例：`uv run --project pipeline/cli tgf-pipeline <subcommand>`、`uv run --project pipeline/cli pytest`、`uv run --project pipeline/cli ruff check`。
- `.venv/`、`__pycache__/`、`.pytest_cache/` 与临时运行产物严禁提交；所有 PDF 拆页 PNG、草稿 JSON、视觉评审与熔断报告统一写入已 `.gitignore` 的 `data/pipeline/<game-id>/`。

## 2. 确定性边界与安全红线

- **跨语言哈希零漂移**：`specHash`（`rules/kb/clauses.json`、`rules/kb/ambiguities.json`、`assets/slots.json`）、`prototypeHash`（`prototype/src/**`）与 `appHash`（`app/src/**`）统一对排序后的相对路径 + LF 归一化 UTF-8 字节做 SHA-256，必须与 `.agents/hooks/pipeline-gate-guard.mjs` 逐字节一致。
- **状态机与熔断不可绕过**：`games/<id>/.pipeline-state.json` 仅允许由 `tgf-pipeline` 写入；连续 2 轮同错（归一化 `failureHash` 相同）或累计 5 轮门禁失败立即置 `halted: true`，仅人工执行 `reset-fix-loop` 可解锁。
- **双轨合规模式（`public-1a` / `private-mod`）与双向跨目录解耦**：`.pipeline-state.json` 持久化 `profile`（默认严格 `public-1a`）。本公开平台仓（含 `packages/portal` + `packages/server`）**硬禁止**启用 `private-mod` 或降级已持久化的 `public-1a`；独立私有游戏仓可在任意目录通过 `init-private-repo` 初始化并用 `link-platform` 完成双向本机绑定（`module -> factory` 写 `.tgf-repo.local.json` 并维护 `.tgf-sdk/` 与 `.agents/{skills,rules}` 软链；`factory -> module` 自动登记至用户级 `~/.config/tabletop-game-factory/config.json` 的 `modRepos` / `defaultModRepo`），在平台仓主导工作流时用 `list-mod-repos` 与 `--mod-repo <alias|default> [--worktree <slug>]` 冷启动定位，入库文件零 `../tabletop-game-factory` 耦合。
- **`.tgm` 打包与校验（`pack-mod`）**：通过 `tgf-pipeline pack-mod --game <id> [--prototype-only] [--version <semver>]` 先过锁校验与合规检查，再调用 `scripts/pack-mod.mjs` 编译安全扫描并由 Python 侧独立复核 ZIP 路径、SHA-256 与零二进制媒体，默认产出至已忽略的 `data/mods/`。
- **阶段 0 原始资源采集与 `intake-manifest.json` 桥接**：通过 `intake-scan` → 确认点 #1（`intake-confirm-scope` + `intake-materialize`）→ `intake-record-completeness` → 确认点 #2（`intake-lock-glossary`）→ `intake-validate` 将桌面模拟模组或原始文件夹物化至已忽略的 `inputs/<slug>`，锁定 `scopeHash` / L0 豁免 / `glossaryHash` 并校验实体 `intakeAssetId` 溯源与锁词零漏译（启用联网核对时于 `meta/web-research.local.json` 留痕）；中大型汉化经 `intake_localize.py` 完成 PDF 预提取、分批断点续跑与确定性合并；`check-readiness`、`prepare-inputs` 与 `check-copyright` 自动识别 `intake-manifest.json`，跳过叙事 PDF 拆页并复用切卡与术语目录。
- **UUID 脱敏映射与 L0/L1/L2 预检**：`public-1a` 新游戏通过 `tgf-pipeline init --input-dir <dir>` 自动生成标准 UUID v4 `gameId`（显式传入非 UUID 将被拒），私有映射落盘至已忽略的 `data/pipeline/game-registry.local.json`（可用 `list-local-games` 查阅）；阶段 A 前须运行只读 `check-readiness` 核验 L0/L1/L2 完备度，`prepare-inputs` 自动支持实机目录布局与卡表图集切卡（`--sheet-grid`）。
- **1A 零泄露与联网隔离**：严禁把 `inputs/` 中的原版规则文本、专有名词、页图或外部检索 URL 写入公开仓 `games/`；联网补录原始查询词与 URL 仅存 `data/pipeline/<id>/web-research.local.json`，`check-copyright` 在阶段 A 入库、阶段 B/C/D 门禁与 `pack-mod` 中强制按映射回溯私有输入目录校验。
- **单文件 ≤ 500 物理行**：`pipeline/cli/src/**` 下全部手工源码不得超过 500 物理行，高内聚按职责拆分。

## 3. Antigravity 编排与高权限边界

- 常规与中大型桌游由工作流自动按阶段调用 7 个本仓流水线 Skill（含入口总控 `tabletop-game-orchestrator` 与阶段 0 `raw-asset-intake`）、18 个工作区 Web/桌游领域 Skill（内嵌于 `.agents/skills/`，零全局依赖）、7 个工程/编排白名单全局 Skill（见 `docs/standards/ai-workflow-spec.md` §1.2）、`tgf-pipeline scaffold-game` 脚手架及 `pipeline/antigravity/workflows/` 并发模板（`intake_localize.py`、`phase_a_parallel_extract.py`、`phase_b_c_parallel_build.py`，自动读取 `.tgf-repo.json` 原生兼容 `private-mod` 仓，支持 `mode="build"|"iterate"` 分片并行与独立只读 Verifier 收口）；C1/C2 交互实机证据通过 `validate-browser-playtest` 绑定实时源码哈希与截图 SHA-256。
- 任务启动前必须落地 1A 脱敏追踪 Issue（可拆建子 Issue）；独立 Worktree 每通过一道阶段门禁必须完成原子里程碑 `git commit`（带 `refs #<N>`）；全量门禁、独立审阅与适用审批门（Gate #1/#2/#3）均通过后，工作流可自主推送非 `main` 分支、创建并合并 PR、关闭关联 Issue、清理已合并 Worktree/分支并运行 `tgf-pipeline check-closure --check-github` 验签零残留；**严禁静默自启 `/browser`（含 `browser-playtest`）、`/swarm`、阶段 0/A 联网查询，严禁未经授权打 Tag/发 Release 或执行直推 `main`/强推等破坏性 Git 操作**。
