# Tabletop Game Factory

[![CI](https://github.com/Hanray-Zhong/tabletop-game-factory/actions/workflows/ci.yml/badge.svg)](https://github.com/Hanray-Zhong/tabletop-game-factory/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Tabletop Game Factory** 是一个面向 Web 电子桌游的自动化生产平台与单源聚合站（Monorepo），采用 **Antigravity 原生多模态驱动 + 确定性 Python/Node 工程门禁**，支持从多源桌游规则与配件资料出发，经三道人工审批门自动化构建 **2D/3D 框架无关、单人/在线联机同构、零版权资源风险** 的电子桌游应用。

> 标准用户界面与默认中性文案统一采用**简体中文（`zh-CN`）** i18n。本仓库源码、JSON 契约、规范文档与构建产物严格遵循 **1A 去主题化与版权隔离原则**，不含任何商业桌游或平台名称、官方图片/模型/PDF 或原书原句。

---

## 核心特性

1. **严格三层架构解耦（Rules / Assets / App）**
   - **规则层（`games/<id>/rules/`）**：纯 TypeScript 确定性状态机，零 React/DOM/资产包依赖；使用 `SeededPrng` 保证回放 100% 确定性，支持多活跃玩家并发（`getActivePlayerIds`）、视角隐藏信息裁剪（`projectPlayerView`）、条款 100% 覆盖追踪与千局 Fuzz 零崩溃验证。
   - **资源层（`games/<id>/assets/` + `@factory/asset-kit` + `@factory/asset-manager`）**：覆盖 13 类 2D/3D 槽位契约（含 `model-3d`、`material-texture`、`hdri-env`）与 `.tgp`（ZIP + SHA-256）资源包协议；无外部包时靠高可读程序化占位即可完整游玩，支持 `artwork-only`（纯插画）与 `full-card`（整卡零叠字）双模式热切换及 `strings.json` 文案覆写；玩家本地资源包采用 **S2 本机磁盘目录直读**（严格回环鉴权、绝不上传或向联机同房他人转发）。
   - **应用层（`games/<id>/prototype/` & `app/` + `@factory/portal` + `@factory/server`）**：顶层提供游戏货架（`/`）、统一房间大厅（`/rooms`）、轻量 `node:sqlite` 账号与顶层资源中心（`/asset-manager`）；进入 `/games/:gameId` 后实行 **1B 独立全视口接管（`100vw × 100vh`，零滚动条）**，各游戏通过框架无关 `mount()` `{ update, unmount }` 契约自由选用 Canvas 2D / WebGL 2D / WebGL 3D / 空间 DOM，并在热换包或重连时原地刷新不断局。
2. **Antigravity 原生五阶段自动化流水线（零外部 API Key）**
   - `pipeline/cli/`（Python 3.13 + `uv`）承担全部确定性重活与强门禁：PDF 拆页渲染与多源清单准备、Pydantic 契约校验、SQLite FTS5 本地规则检索、1A 版权/专有名词/n-gram 文本查重、状态机与跨语言一致双审批锁（`specHash` / `prototypeHash`）、5 轮上限与连续 2 轮同错硬熔断器、反网页表单视觉评审校验及阶段 D 实机诊断回流。
   - 配套 `.agents/hooks/` 生命周期护栏（含防篡改、大小写与符号链接绕过防护的 `pipeline-gate-guard.mjs`）、6 个按需显式授权领域 Skills（`.agents/skills/`）及 `run_workflow` 并发编排模板（`pipeline/antigravity/workflows/`）。
3. **内置实机测试与全链路脱敏诊断**
   - 支持受控合法剧本快进（`?scenario=`）、一键导出脱敏 `DiagnosticsBundle` / `bug-replay.json`、服务端/客户端脱敏 JSONL 轮转日志（`data/logs/`）以及 `scripts/collect-ai-logs.mjs` 一键聚合排障。

---

## 里程碑进度

| 里程碑 | 核心交付 | 状态 |
| :--- | :--- | :--- |
| **M1** | 三层共享底座（`core` / `asset-kit` / `asset-manager` / `portal` / `server`）、`reference-duel` 垂直切片与基础 Harness | 已完成 |
| **M1.1** | 顶层货架与统一房厅、轻量账号与 S2 本机目录、13 类 2D/3D `.tgp`、`zh-CN` i18n、1B 60fps Canvas 2D 舞台与三大正式规范 | 已完成 |
| **M1.2** | `/browser` 实机验收规范与 Skill、全链路脱敏日志与 `DiagnosticsBundle`、合法剧本快进、`collect-ai-logs.mjs` 及黄金样板实机打磨 | 已完成 |
| **M2.1** | `pipeline/cli/` 确定性 CLI、双审批锁与熔断 Hook、黄金样板基线纳管、5 个领域 Skills、`run_workflow` 模板与 `verify:m2` 门禁 | 已完成 |
| **M2.2** | 投入真实桌游多源输入至本地 `inputs/<game-id>/`，端到端跑通阶段 A → 审批门 #1/#2/#3 → 阶段 D 实机与回流闭环 | 待启动 |

---

## 目录结构

```text
tabletop-game-factory/
├── packages/
│   ├── core/                # 确定性规则引擎契约、Seeded PRNG、Bot、Replay、Fuzz、脱敏与剧本快进
│   ├── asset-kit/           # 零 React 根入口：13 类 2D/3D 槽位 Schema、.tgp 编解码、zh-CN i18n、mount() 契约
│   ├── asset-manager/       # 顶层统一资源中心 UI（S2 本机目录、2D 裁切/3D 原字节、mountSlotPreview）
│   ├── portal/              # 统一前端外壳（/ 货架、/rooms 大厅、/asset-manager）与 1B 全视口游戏宿主
│   └── server/              # 静态托管 + node:sqlite 账号 + 回环 S2 本地目录 API + WS 权威联机 + JSONL 日志
├── games/
│   └── reference-duel/      # 黄金样板桌游（rules/ · assets/ · prototype/ · app/ · .pipeline-state.json）
├── pipeline/
│   ├── AGENTS.md            # 流水线子域规范
│   ├── cli/                 # Python 3.13 (uv) 确定性流水线 CLI（tgf-pipeline）与离线 pytest 套件
│   └── antigravity/         # Antigravity run_workflow 并发编排模板（大规则书分章读 / 多模块并行构建）
├── scripts/
│   ├── check-clause-coverage.mjs   # 条款 100% 覆盖追踪校验
│   ├── collect-ai-logs.mjs         # 前后端 JSONL 与 DiagnosticsBundle 关联排障工具
│   ├── verify-m1.mjs               # M1/M1.1/M1.2 六阶段冷启动全量门禁
│   └── verify-m2.mjs               # M2.1 七阶段离线门禁（含 verify:m1 回归）
├── .agents/
│   ├── hooks/               # write-guard、pipeline-gate-guard、git-guard、stop-process-guard
│   ├── rules/               # model_decision 按需披露规则（1A 去主题化、三层边界）
│   └── skills/              # 5 个流水线阶段自动启用 Skills + 1 个显式授权 browser-playtest Skill
├── docs/
│   ├── standards/           # 四大正式工程与验收规范
│   └── superpowers/         # 已批准的设计方案与实施计划归档
├── inputs/                  # [.gitignore] 本地私有规则书与配件源（严禁入库）
├── data/                    # [.gitignore] 本地 SQLite、运行日志 data/logs/ 与流水线中间产物 data/pipeline/
└── .worktrees/              # [.gitignore] 独立功能/修复 Git Worktree 工作区
```

---

## 快速开始

### 1. 环境要求
- **Node.js** `24+`（需内置 `node:sqlite`）
- **pnpm** `11+`（遵循 `package.json` 的 `packageManager` 字段）
- **Python** `3.13` + **uv**（管理 `pipeline/cli/.venv`，锁定依赖在 `pipeline/cli/uv.lock`）

### 2. 安装依赖与构建

```bash
# 安装 Node Monorepo 依赖
pnpm install --frozen-lockfile

# 初始化 Python 流水线 CLI 虚拟环境（不自动下载解释器，复用本机 Python 3.13）
uv --no-python-downloads sync --project pipeline/cli

# 全仓构建（TypeScript + Portal Vite 产物）
pnpm build
```

### 3. 本地启动体验黄金样板（`reference-duel`）

```bash
# 单源启动静态托管 + 账号 + S2 本地目录 + WebSocket 联机服务（默认 127.0.0.1:4173）
STATIC_DIR=packages/portal/dist node packages/server/dist/cli.js
```

启动后在浏览器访问 `http://127.0.0.1:4173`：
- `/`：游戏货架与账号登录入口
- `/rooms`：统一单人 / 多人房间大厅（房内选游、Bot 配置与房码联机）
- `/asset-manager`：顶层统一资源中心（配置本机目录、上传图片/3D 模型、导入导出 `.tgp`）
- `/prototype/reference-duel`：阶段 C1 灰盒交互原型
- `/games/reference-duel`：阶段 C2 1B 全视口 60fps Canvas 2D 正式游戏舞台（开发/回环环境下可通过 `?scenario=pre-endgame-lethal` 等剧本快进验证）

---

## 五阶段自动化流水线用法

所有生产状态由 `tgf-pipeline` 落盘至 `games/<game-id>/.pipeline-state.json`，并受 `.agents/hooks/pipeline-gate-guard.mjs` 强制校验（禁止直接手改状态文件）：

```bash
# 阶段 A：将私有资料放入 inputs/<game-id>/{rulebook,components,reference}/ 后预处理拆页
uv run --project pipeline/cli tgf-pipeline init --game <game-id>
uv run --project pipeline/cli tgf-pipeline prepare-inputs --game <game-id>

# 由 Antigravity（显式授权 rulebook-to-spec）读页图产出 data/pipeline/<game-id>/phase-a-draft.json 后入库校验
uv run --project pipeline/cli tgf-pipeline ingest-spec --game <game-id> --draft data/pipeline/<game-id>/phase-a-draft.json
uv run --project pipeline/cli tgf-pipeline query-kb --game <game-id> --q "关键词"

# 人工审批门 #1：裁决全部歧义并签核锁定 specHash（解锁 rules/src/** 写入）
uv run --project pipeline/cli tgf-pipeline resolve-ambiguity --game <game-id> --id AMB-01 --resolution "中性中文裁决"
uv run --project pipeline/cli tgf-pipeline approve-gate1 --game <game-id> --framework html5-canvas-2d

# 阶段 B & C1：门禁验收（5 轮上限 / 连续 2 轮同错自动熔断）与审批门 #2（解锁 app/** 写入）
uv run --project pipeline/cli tgf-pipeline run-gate --game <game-id> --stage B
uv run --project pipeline/cli tgf-pipeline run-gate --game <game-id> --stage C1
uv run --project pipeline/cli tgf-pipeline approve-gate2 --game <game-id>

# 阶段 C2：1A 版权查重、反网页表单视觉验收与审批门 #3
uv run --project pipeline/cli tgf-pipeline check-copyright --game <game-id>
uv run --project pipeline/cli tgf-pipeline prepare-visual-review --game <game-id> --screenshots-dir <dir>
uv run --project pipeline/cli tgf-pipeline validate-visual-review --game <game-id>
uv run --project pipeline/cli tgf-pipeline run-gate --game <game-id> --stage C2
uv run --project pipeline/cli tgf-pipeline approve-gate3 --game <game-id>

# 阶段 D：实机导出 DiagnosticsBundle / bug-replay.json 回流生成最小回归用例草稿
uv run --project pipeline/cli tgf-pipeline ingest-bug-replay --game <game-id> --bundle <bundle.json>
```

---

## 质量验证命令

```bash
pnpm typecheck                                       # 全仓 TypeScript 类型检查
pnpm lint                                            # ESLint 三层边界与静态检查（0 警告）
pnpm test                                            # 全仓 Vitest 单元与架构测试
pnpm build                                           # 全仓 Workspace 构建
pnpm verify:m1                                       # M1/M1.1/M1.2 六阶段冷启动集成门禁（含 Playwright E2E）
pnpm verify:m2                                       # M2.1 七阶段门禁（ruff + pytest + 跨语言哈希 + verify:m1）
node scripts/check-clause-coverage.mjs reference-duel # 核验规则条款 100% 覆盖
node scripts/collect-ai-logs.mjs --bundle <path>     # 关联聚合脱敏前后端运行日志与回放快照
```

---

## 工程规范与文档导航

- 仓库根宪章：[AGENTS.md](AGENTS.md)
- AI 开发与五阶段流水线规范：[docs/standards/ai-workflow-spec.md](docs/standards/ai-workflow-spec.md)
- 电子桌游 1B 全视口与反网页表单表现规范：[docs/standards/game-presentation-spec.md](docs/standards/game-presentation-spec.md)
- `/browser` 复杂桌游实机验收与日志核查规范：[docs/standards/browser-playtest-spec.md](docs/standards/browser-playtest-spec.md)
- 全量 Worktree 开发、Issue/PR 与发布规范：[docs/standards/git-and-issue-workflow.md](docs/standards/git-and-issue-workflow.md)
- 变更日志：[CHANGELOG.md](CHANGELOG.md)
- 贡献指南：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全策略：[SECURITY.md](SECURITY.md)
- 行为准则：[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

---

## 版权、1A 合规免责声明与开源协议

- **中立引擎与零版权声明**：本仓库仅提供通用电子桌游规则引擎、框架无关舞台宿主、本地资源管理工具链及自动化构建流水线；**本仓库不包含、不托管、也不分发任何第三方商业桌游的规则书原文、插画、3D 模型、图标、卡牌名称或商标**。任何使用者在本地通过 S2 本机目录与 `.tgp` 资源包导入的第三方视觉或文本素材，均仅留存于使用者本机磁盘并由使用者自行确保拥有合法授权。
- **开源协议**：本项目采用 [MIT License](LICENSE) 开源；全仓 Node.js 与 Python 直接依赖（含 PDF 渲染库 `pypdfium2` 与 `Pillow`）均为宽松开源协议（MIT / Apache-2.0 / BSD / PSF）。
