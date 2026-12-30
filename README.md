# Tabletop Game Factory

[![CI](https://github.com/Hanray-Zhong/tabletop-game-factory/actions/workflows/ci.yml/badge.svg)](https://github.com/Hanray-Zhong/tabletop-game-factory/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)

**Tabletop Game Factory** 是一个面向 Web 电子桌游的自动化生产平台与单源聚合站（Monorepo），采用 **Antigravity 原生多模态驱动 + 确定性 Python/Node 工程门禁**，支持从原始桌游规则与素材目录出发，经阶段 0 采集汉化与五阶段流水线自动化构建 **2D/3D 框架无关、单人/在线联机同构、零版权资源风险** 的电子桌游应用。

> 标准用户界面与默认文案统一采用**简体中文（`zh-CN`）** i18n。本公开平台仓永久执行 **1A 去主题化与版权隔离原则**（`public-1a`），不含任何商业桌游/平台名称、官方图片/模型/PDF 或原书原句；具体桌游项目可在独立私有仓中启用 **`private-mod` 双轨模式**，打包为纯代码 `.tgm` 模组热导入本平台货架，并配合本地 `.tgp` 美术包运行期装配。

---

## 30 秒通过对话开始开发桌游

日常制作或迭代桌游时，**无需手敲底层 `tgf-pipeline` 命令行**——直接与 Antigravity 对话即可，本仓自动启用的顶层入口总控 Skill（`tabletop-game-orchestrator`）会自动完成意图分诊、跨仓探测、阶段路由与口头审批代签核：

1. **开新桌游**：「我要在私有模组仓开发一款新桌游，原始素材在 `/path/to/raw-dir`，请按流水线启动。」
2. **续跑 / 改规则 / 调 UI**：「帮我查看 `<game-id>` 当前进度，修复某条规则并重新打包验收。」
3. **口头放行审批门**：「确认方案，渲染栈选 Canvas 2D，放行 Gate #1。」（AI 自动代跑签核 CLI 并推进后续自动阶段）
4. **纯提问不改代码**：「先讲一下双仓怎么联动，暂不动代码。」（AI 直接回答，不建 Issue 或 Worktree）

完整 1 页人机分工与 4 处拍板触点说明见：**[30 秒对话式快速上手指南](docs/guides/quickstart-dialogue.md)**。

---

## 核心特性

1. **严格三层架构解耦（Rules / Assets / App）**
   - **规则层（`games/<id>/rules/`）**：纯 TypeScript 确定性状态机，零 React/DOM/资产包依赖；使用 `SeededPrng` 保证回放 100% 确定性，支持多活跃玩家并发（`getActivePlayerIds`）、视角隐藏信息裁剪（`projectPlayerView`）、条款 100% 覆盖追踪与千局 Fuzz 零崩溃验证。
   - **资源层（`games/<id>/assets/` + `@factory/asset-kit` + `@factory/asset-manager`）**：覆盖 13 类 2D/3D 槽位契约（含 `model-3d`、`material-texture`、`hdri-env`）与 `.tgp`（ZIP + SHA-256）资源包协议；无外部包时靠高可读程序化占位即可完整游玩，支持 `artwork-only` 与 `full-card` 双模式热切换及 `strings.json` 文案覆写；玩家本地资源包采用 **S2 本机磁盘目录直读**（严格回环鉴权、绝不上传或向联机同房他人转发）。
   - **应用层（`games/<id>/prototype/` & `app/` + `@factory/portal` + `@factory/server`）**：顶层提供游戏货架（`/`，支持 `.tgm` 热导入）、统一房间大厅（`/rooms`）、轻量 `node:sqlite` 账号与顶层资源中心（`/asset-manager`）；进入 `/games/:gameId` 后实行 **1B 独立全视口接管（`100vw × 100vh`，零滚动条）**，各游戏通过框架无关 `mount()` `{ update, unmount }` 契约自由选用 Canvas 2D / WebGL 2D / WebGL 3D / 空间 DOM，并内置固定流程高亮引导式新手教程。
2. **阶段 0 + 五阶段自动化流水线与双轨 `private-mod` 解耦（零外部 API Key）**
   - `pipeline/cli/`（Python 3.13 + `uv`）承担全部确定性重活与强门禁：阶段 0 原始模组/目录扫描切卡与锁定术语汉化（`intake-*`）、L0/L1/L2 完备度预检、PDF 拆页与 SQLite FTS5 本地检索、双轨合规与 n-gram 查重、跨语言一致双审批锁（`specHash` / `prototypeHash`）、5 轮上限与连续 2 轮同错硬熔断器、`.tgm` 双端打包校验（`pack-mod`）及零残留收口验签（`check-closure`）。
   - **双向跨目录解耦与 Skill 零复制继承**：独立私有仓通过 `tgf-pipeline link-platform` 维护已忽略的 `.tgf-repo.local.json`、`.tgf-sdk/{core,asset-kit}` 与 `.agents/{skills,rules}` 软链（私有仓零副本漂移），同时自动登记至用户级 `modRepos` 注册表，平台仓冷启动即可经 `list-mod-repos` 与 `--mod-repo` 跨目录联动。
   - 配套 **4 个确定性 Hooks**（`write-guard`、`pipeline-gate-guard`、`git-guard`、`stop-process-guard`）、**7 个自动启用流水线 Skills**（入口总控 `tabletop-game-orchestrator` + 阶段 0~D 6 项）、**1 个显式授权 `browser-playtest` Skill**、**18 个工作区 Web/桌游领域 Skills**（源自 `awesome-gamedev-agent-skills` Apache-2.0 精选子集，见 [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md)，零全局依赖并随 `.agents/skills` 软链自动被私有仓继承），以及 **3 份 `run_workflow` 并发编排模板**（`pipeline/antigravity/workflows/`）。
3. **内置实机测试、全链路脱敏诊断与防文档漂移门禁**
   - 支持受控合法剧本快进（`?scenario=`）、一键导出脱敏 `DiagnosticsBundle` / `bug-replay.json`、前后端脱敏 JSONL 日志（`data/logs/`）及 `scripts/collect-ai-logs.mjs` 聚合排障。
   - 新增确定性防文档漂移校验 `scripts/check-doc-sync.mjs`（`pnpm check:docs`，已纳入 `pnpm verify:m2` 与 GitHub CI），自动比对磁盘上的 Skills、Hooks、Workflows、`package.json` 脚本及相对链接与文档声明，杜绝 `README.md` 与架构实况漂移。

---

## 里程碑进度

| 里程碑 | 核心交付 | 状态 |
| :--- | :--- | :--- |
| **M1** | 三层共享底座（`core` / `asset-kit` / `asset-manager` / `portal` / `server`）、`reference-duel` 垂直切片与基础 Harness | 已完成 |
| **M1.1** | 顶层货架与统一房厅、轻量账号与 S2 本机目录、13 类 2D/3D `.tgp`、`zh-CN` i18n、1B 60fps Canvas 2D 舞台与三大正式规范 | 已完成 |
| **M1.2** | `/browser` 实机验收规范与 Skill、全链路脱敏日志与 `DiagnosticsBundle`、合法剧本快进、`collect-ai-logs.mjs` 及黄金样板打磨 | 已完成 |
| **M2.1** | `pipeline/cli/` 确定性 CLI、双审批锁与熔断 Hook、黄金样板基线纳管、流水线 Skills、`run_workflow` 模板与 `verify:m2` 门禁 | 已完成 |
| **M2.2** | 阶段 0 原始资源采集与锁定术语汉化（`raw-asset-intake`）、单屏空间灰盒原型与固定流程交互教程、前置 Issue 与 `check-closure` 零残留收口 | 演进中（已过真实桌游 C1 实践） |
| **M3** | 双轨合规（`public-1a` / `private-mod`）、纯代码 `.tgm` 热导入货架、双向跨目录解耦（`link-platform` + `modRepos` + `.agents/{skills,rules}` 软链继承）、入口总控 Skill 与 `check:docs` 防漂移门禁 | 已完成核心底座 |

---

## 目录结构

```text
tabletop-game-factory/
├── packages/
│   ├── core/                # 确定性规则引擎契约、Seeded PRNG、Bot、Replay、Fuzz、脱敏与剧本快进
│   ├── asset-kit/           # 零 React 根入口：13 类 2D/3D 槽位 Schema、.tgp/.tgm 编解码、zh-CN i18n、mount() 契约
│   ├── asset-manager/       # 顶层统一资源中心 UI（S2 本机目录、2D 裁切/3D 原字节、mountSlotPreview）
│   ├── portal/              # 统一前端外壳（/ 货架与 .tgm 热导入、/rooms 大厅、/asset-manager）与 1B 全视口游戏宿主
│   └── server/              # 静态托管 + node:sqlite 账号 + 回环 S2 本地目录 API + WS 权威联机 + JSONL 日志
├── games/
│   └── reference-duel/      # 黄金样板桌游（rules/ · assets/ · prototype/ · app/ · .pipeline-state.json）
├── pipeline/
│   ├── AGENTS.md            # 流水线子域规范
│   ├── cli/                 # Python 3.13 (uv) 确定性流水线 CLI（tgf-pipeline）与离线 pytest 套件
│   └── antigravity/         # Antigravity run_workflow 并发编排模板（阶段 0 汉化 / 阶段 A 提取 / 阶段 B·C 并行构建）
├── scripts/
│   ├── check-clause-coverage.mjs   # 条款 100% 覆盖追踪校验
│   ├── check-doc-sync.mjs          # 确定性文档防漂移门禁（Skills/Hooks/Workflows/脚本/链接一致性）
│   ├── collect-ai-logs.mjs         # 前后端 JSONL 与 DiagnosticsBundle 关联排障工具
│   ├── pack-mod.mjs                # .tgm 纯代码游戏包编译与静态安全扫描
│   ├── verify-m1.mjs               # M1/M1.1/M1.2 六阶段冷启动全量门禁
│   └── verify-m2.mjs               # M2 全量离线门禁（ruff + pytest + doc-sync + hooks + verify:m1）
├── .agents/
│   ├── hooks/               # write-guard、pipeline-gate-guard、git-guard、stop-process-guard
│   ├── rules/               # model_decision 按需披露规则（1A 去主题化、三层边界）
│   └── skills/              # 7 个自动启用流水线 Skills + 1 个显式授权 browser-playtest Skill + 18 个工作区 Web/桌游领域 Skills（零全局依赖）
├── docs/
│   ├── guides/              # 人类友好上手文档（含 30 秒对话式快速上手指南）
│   ├── standards/           # 四大正式工程与验收规范（SSOT 真源）
│   └── superpowers/         # 已批准的设计方案与实施计划归档
├── inputs/                  # [.gitignore] 本地私有规则书与配件源（严禁入库）
├── data/                    # [.gitignore] 本地 SQLite、运行日志 data/logs/、.tgm 包与流水线中间产物
└── .worktrees/              # [.gitignore] 独立功能/修复 Git Worktree 工作区
```

---

## 本地环境安装与试玩启动

### 1. 环境要求
- **Node.js** `24+`（需内置 `node:sqlite`）
- **pnpm** `11+`（遵循 `package.json` 的 `packageManager` 字段）
- **Python** `3.13` + **uv**（管理 `pipeline/cli/.venv`，锁定依赖在 `pipeline/cli/uv.lock`）

### 2. 安装依赖与构建

```bash
# 安装 Node Monorepo 依赖
pnpm install --frozen-lockfile

# 初始化 Python 流水线 CLI 虚拟环境（复用本机 Python 3.13）
uv --no-python-downloads sync --project pipeline/cli

# 全仓构建（TypeScript + Portal Vite 产物）
pnpm build
```

### 3. 一键启动体验货架与黄金样板（`reference-duel`）

```bash
# 启动统一服务（默认访问 http://127.0.0.1:3001，或以 STATIC_DIR/PORT 自定义）
pnpm start
```

启动后在浏览器访问服务地址：
- `/`：游戏货架、`.tgm` 模组热导入与账号登录入口
- `/rooms`：统一单人 / 多人房间大厅（房内选游、Bot 配置与房码联机）
- `/asset-manager`：顶层统一资源中心（配置本机目录、上传图片/3D 模型、导入导出 `.tgp`）
- `/prototype/reference-duel`：阶段 C1 空间灰盒交互原型
- `/games/reference-duel`：阶段 C2 1B 全视口 60fps Canvas 2D 正式游戏舞台（开发/回环环境下可通过 `?scenario=pre-endgame-lethal` 等剧本快进验证）

---

## 质量验证命令

```bash
pnpm check:docs                                      # 确定性文档防漂移与链接一致性校验
pnpm typecheck                                       # 全仓 TypeScript 类型检查
pnpm lint                                            # ESLint 三层边界与静态检查（0 警告）
pnpm test                                            # 全仓 Vitest 单元与架构测试
pnpm build                                           # 全仓 Workspace 构建
pnpm verify:m1                                       # M1/M1.1/M1.2 六阶段冷启动集成门禁（含 Playwright E2E）
pnpm verify:m2                                       # M2 全量门禁（ruff + pytest + doc-sync + hooks + verify:m1）
node scripts/check-clause-coverage.mjs reference-duel # 核验规则条款 100% 覆盖
node scripts/collect-ai-logs.mjs --bundle <path>     # 关联聚合脱敏前后端运行日志与回放快照
```

---

<details>
<summary>底层 CLI 命令参考（日常开发由 AI 自动代执行，供高级用户与排障查阅）</summary>

所有生产状态由 `tgf-pipeline` 落盘至 `games/<game-id>/.pipeline-state.json`，并受 `.agents/hooks/pipeline-gate-guard.mjs` 强制校验（禁止直接手改状态文件）：

```bash
# 阶段 0：原始模组/目录扫描、默认全范围切卡物化、完整性核验、草案汉化预检与完工审批锁词
uv run --project pipeline/cli tgf-pipeline intake-scan --source <raw-dir>
uv run --project pipeline/cli tgf-pipeline intake-confirm-scope --output inputs/<slug>
uv run --project pipeline/cli tgf-pipeline intake-materialize --output inputs/<slug>
uv run --project pipeline/cli tgf-pipeline intake-record-completeness --output inputs/<slug>
uv run --project pipeline/cli tgf-pipeline intake-validate --output inputs/<slug> --allow-draft-glossary
uv run --project pipeline/cli tgf-pipeline intake-lock-glossary --output inputs/<slug>
uv run --project pipeline/cli tgf-pipeline intake-validate --output inputs/<slug>

# 跨仓绑定与发现（独立私有模组仓 ↔ 公开平台仓）
uv run --project pipeline/cli tgf-pipeline init-private-repo --target <private-dir> --platform-root . --register-mod-repo
uv run --project pipeline/cli tgf-pipeline --repo-root <private-dir> link-platform --platform-root . --save-user-default
uv run --project pipeline/cli tgf-pipeline list-mod-repos

# 阶段 A：初始化、就绪检、拆页与入库（默认自动启用对应流水线 Skill，无需手动点名授权）
uv run --project pipeline/cli tgf-pipeline init --input-dir inputs/<slug>
uv run --project pipeline/cli tgf-pipeline check-readiness --game <game-id>
uv run --project pipeline/cli tgf-pipeline prepare-inputs --game <game-id>
uv run --project pipeline/cli tgf-pipeline ingest-spec --game <game-id> --draft data/pipeline/<game-id>/phase-a-draft.json
uv run --project pipeline/cli tgf-pipeline query-kb --game <game-id> --q "关键词"

# 审批门 #1 / #2 / #3、门禁验收与 .tgm 打包
uv run --project pipeline/cli tgf-pipeline resolve-ambiguity --game <game-id> --id AMB-01 --resolution "裁决内容"
uv run --project pipeline/cli tgf-pipeline approve-gate1 --game <game-id> --framework html5-canvas-2d
uv run --project pipeline/cli tgf-pipeline run-gate --game <game-id> --stage B
uv run --project pipeline/cli tgf-pipeline run-gate --game <game-id> --stage C1
uv run --project pipeline/cli tgf-pipeline approve-gate2 --game <game-id>
uv run --project pipeline/cli tgf-pipeline check-copyright --game <game-id>
uv run --project pipeline/cli tgf-pipeline run-gate --game <game-id> --stage C2
uv run --project pipeline/cli tgf-pipeline approve-gate3 --game <game-id>
uv run --project pipeline/cli tgf-pipeline pack-mod --game <game-id> --version 0.2.0

# 阶段 D 回流与零残留收口验签
uv run --project pipeline/cli tgf-pipeline ingest-bug-replay --game <game-id> --bundle <bundle.json>
uv run --project pipeline/cli tgf-pipeline --repo-root . check-closure --check-github
```

</details>

---

## 工程规范与文档导航

- 30 秒对话式快速上手指南：[docs/guides/quickstart-dialogue.md](docs/guides/quickstart-dialogue.md)
- 仓库根宪章：[AGENTS.md](AGENTS.md)
- AI 开发与五阶段流水线规范：[docs/standards/ai-workflow-spec.md](docs/standards/ai-workflow-spec.md)
- 电子桌游 1B 全视口与反网页表单表现规范：[docs/standards/game-presentation-spec.md](docs/standards/game-presentation-spec.md)
- `/browser` 复杂桌游实机验收与日志核查规范：[docs/standards/browser-playtest-spec.md](docs/standards/browser-playtest-spec.md)
- 全量 Worktree、Issue/PR、文档同步矩阵与发布规范：[docs/standards/git-and-issue-workflow.md](docs/standards/git-and-issue-workflow.md)
- 变更日志：[CHANGELOG.md](CHANGELOG.md)
- 贡献指南：[CONTRIBUTING.md](CONTRIBUTING.md)
- 安全策略：[SECURITY.md](SECURITY.md)
- 行为准则：[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)

---

## 版权、1A 合规免责声明与开源协议

- **中立引擎与零版权声明**：本仓库仅提供通用电子桌游规则引擎、框架无关舞台宿主、本地资源管理工具链及自动化构建流水线；**本仓库不包含、不托管、也不分发任何第三方商业桌游的规则书原文、插画、3D 模型、图标、卡牌名称或商标**。任何使用者在本地通过 S2 本机目录与 `.tgp` 资源包导入的第三方视觉或文本素材，均仅留存于使用者本机磁盘并由使用者自行确保拥有合法授权。
- **开源协议**：本项目采用 [MIT License](LICENSE) 开源；全仓 Node.js 与 Python 直接依赖（含 PDF 渲染库 `pypdfium2` 与 `Pillow`）均为宽松开源协议（MIT / Apache-2.0 / BSD / PSF）。
