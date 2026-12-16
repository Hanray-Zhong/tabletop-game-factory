# Tabletop Game Factory — 自动化电子桌游构建流水线设计文档

- **日期**：2026-12-16（M1.1 架构修订同步：2026-12-16）
- **状态**：已批准（Approved — 已合入 M1.1 平台升级与三大正式规范修订，详见 [2026-12-16-m1.1-game-feel-and-decoupling-design.md](./2026-12-16-m1.1-game-feel-and-decoupling-design.md)）
- **三大正式标准规范**：
  - [ai-workflow-spec.md](../../standards/ai-workflow-spec.md)（AI 开发与五阶段流水线规范）
  - [game-presentation-spec.md](../../standards/game-presentation-spec.md)（电子桌游表现、1B 全视口与反网页表单规范）
  - [git-and-issue-workflow.md](../../standards/git-and-issue-workflow.md)（全量 Worktree 开发、Issue/PR 与发布规范）

---

## 1. 背景与核心意图（Intent & Why）

本项目旨在构建一套以 **Gemini + Antigravity** 为主力的自动化电子桌游开发流水线与共享运行底座，实现从“输入桌游规则书及配件资料”到“交付可玩的 Web 电子桌游（前瞻兼容 2D/3D 与单人/在线联机）”的高度自动化生产。

核心诉求有三点：
1. **极低人工干涉**：通过确定性阶段契约与自动化质量门禁（规则全覆盖测试、千局随机模拟、端到端冒烟与多模态视觉检查），让 AI 自主完成生成与修复闭环；人工只介入 **规则/槽位审批、交互原型体验审核、最终实机测试** 三个高价值节点。
2. **严格三层解耦（规则 / 资源 / 应用）**：防止规则逻辑与 UI 耦合、防止测试用例与游戏运行代码漂移。
3. **彻底的版权隔离（严格去主题化）**：代码仓库与发布应用本身**零官方版权资源**（不含官方图片、模型、原版规则正文、原版商标名、卡名、派系/角色名或版权风味文案），靠内置中性代号与程序化占位渲染即可完整游玩；玩家或开发者通过配套**资源管理器**自行上传本地图片、配置文本覆盖（`strings.json`）打包为标准资源包，并在浏览器本地导入热替换。

---

## 2. 目标、非目标与反目标

### 目标（Goals）
- 建立统一游戏库平台（货架 + 房间大厅 + 统一资源中心 + 轻量账号）与框架无关的三层共享底座。
- 建立 5 阶段自动化构建流水线（规则与配件拆解 → 规则引擎与全量验证 → 可交互灰盒原型审核 → 正式应用组装与双轨冒烟 → 最终实机测试与回流修复）。
- 保证每款生成的游戏具备：
  - **规则可检索与全覆盖验证**：结构化机械条款索引、行为合法性校验、条款级覆盖测试矩阵、1,000 局随机合法动作模拟零崩溃/零死锁。
  - **无外部资源完整可玩**：纯中性占位模式下信息清晰、操作完整、不依赖任何官方图片或版权文本。
  - **全品类桌游资源包闭环**：覆盖卡牌、版图、板块、指示物、骰子各面、行内图标、玩家面板与 3D 模型/材质/环境贴图等全品类桌游资源；支持 `full-card`（整卡扫描图）与 `artwork-only`（纯插画）双模式合成，以及 `strings.json` 术语/名称/文案覆写；统一资源中心通过本机目录直读生效并支持 `.tgp` 导出导入。
  - **单人与联机同构**：支持单人（Solo 规则或对 AI Bot）与 WebSocket 在线联机（隐藏信息由服务端严格裁剪）。
  - **实机反馈可自动回流**：游戏内支持一键导出对局状态与操作回放（Replay JSON），用于流水线自动复现并修复实机发现的 Bug。

### 非目标（Non-Goals — 首期阶段不包含）
- **完整 3D 重型游戏样本渲染器**：M1.1 率先完成 13 类 2D/3D 槽位、`.tgp` 单文件 `.glb`/`.gltf` 校验与 3D 表现规范；具体 3D 样本游戏按 `mount()` 接入并在后续游戏落地。
- **原生客户端打包（Desktop/iOS/Android）**：首期仅交付浏览器 Web 端。
- **独立部署的 `google-adk` 多租户 Web 编排后台**：v1 采用仓库内确定性 CLI + Antigravity 原生工作流落地，仅在文件与 CLI 契约层保持与 ADK 兼容。
- **重型公网云端账号、第三方 OAuth、支付、匹配天梯或云端资源包分发站**：本机自托管采用轻量 `node:sqlite` 账号持久化个人设置与 S2 本机磁盘目录路径，联机采用房间码模式，玩家版权资源包严格留存本机磁盘且绝不上传或转发他人。
- **多语言切换界面**：全站与默认中性规则/槽位文案统一使用**简体中文（`zh-CN`）** i18n（预留强类型词典结构，暂不提供语言切换 UI）。

### 反目标（Anti-Goals — 即使功能跑通也算失败）
- **版权资产或专有名词泄漏**：任何官方图片、原版规则书 PDF、原书句子、版权风味文案，或商业桌游的官方商标名/卡名/角色名/专有名词进入 Git 仓库、打进前端构建产物，或经由联机服务器上传/分发给其他玩家。
- **规则双轨漂移**：应用层在前端私自编写裁决逻辑，导致规则层测试全绿但实机游玩出现不同行为。
- **静默脑补模糊规则或缺失配件数值**：规则书存在歧义或缺少卡牌/骰子/板块明细时，AI 自行猜测并直接写死，未在审批门 #1 显式列出并取得人工裁决/补录。
- **半成品交人工排错**：未通过千局自动模拟或无头 E2E/视觉门禁、存在明显排版重叠或基础死锁的版本直接推给人工实机测试。
- **无限自修复空转**：自动化修复循环没有硬性重试上限与熔断机制，导致无限消耗 Gemini Token 却无法收敛。

---

## 3. 约束条件（Constraints）

- **AI 主力技术栈**：主力模型为 **Gemini**（推理/规则拆解用高推理档，批量单测/常规视觉巡检用高速低成本档）；编码执行与自动修复闭环由 **Antigravity** 驱动；多模态文档解析与截图验收通过 Python `google-genai` SDK 做确定性脚本调用。
- **开发运行环境与 Worktree 铁律**：Node.js 24（含内置 `node:sqlite`、TypeScript + pnpm workspace）+ Python（`uv` 管理 `.venv`）。所有开发改动必须在 `.worktrees/<branch-slug>` 独立 Git Worktree 进行，主工作区根目录始终保持干净 `main` 分支（详见 [git-and-issue-workflow.md](../../standards/git-and-issue-workflow.md)）。
- **代码组织与标准语言约束**：手工维护的源代码文件不超过 500 物理行，按职责模块化拆分；`inputs/`、`data/`、`.worktrees/`、`*.local.*`、`*.sqlite` 一律加入 `.gitignore` 并由 `git-guard.mjs` 拦截。全部面向用户的文案与默认中性规则/槽位文本采用**简体中文（`zh-CN`）** i18n（无多语言切换控件）。
- **联机与隐私约束**：联机模式下玩家导入的资源包仅作用于本机浏览器渲染，**绝不上传至服务器，也不向同房其他玩家传输**；不同玩家可各自使用占位图或不同资源包同局联机。
- **安全与权限边界**：自动化流水线默认在沙箱与显式门禁内运行；人工审批锁与熔断计数由确定性 CLI 硬性落盘校验，不得绕过。

---

## 4. 架构方案选型（Approaches）

我们评估了三套可行方案，并**由用户选定方案 A**：

| 方案 | 核心做法 | 主要权衡 | 结论 |
| :--- | :--- | :--- | :--- |
| **方案 A（已选定）** | **TS 同构 Monorepo + 自研轻量确定性规则内核 + 框架无关 `mount()` `{ update, unmount }` 游戏库平台（S2 本机目录存储） + Antigravity 原生流水线** | 规则引擎在前端单机、Bot、权威联机服务端和千局测试间 100% 同构复用；应用层框架彻底解耦（可按游戏品类自由选择 Canvas 2D / WebGL 2D / WebGL 3D / 空间 DOM），1B 全视口消除网页表单感；S2 本机磁盘目录彻底消除浏览器缓存依赖。 | **采用**（预留平滑升级到方案 C 的契约） |
| 方案 B | `boardgame.io` + PixiJS v8 渲染 + Antigravity | 大地图拖拽缩放帧率高，但 Canvas 画布大幅增加 AI 排版与自动化测试摩擦；`boardgame.io` 维护趋缓且较难适配非典型桌游响应栈。 | 放弃 |
| 方案 C | `google-adk` 独立服务化总控 + 方案 A 游戏底座 | 原生支持跨天持久化审批台与多任务并发队列，但首期需同时维护 ADK 编排服务与 Antigravity 跨进程桥，在第一款桌游跑通前胶水开销过高。 | 延后至阶段 2 按需演进 |

---

## 5. 系统架构与核心设计（方案 A 细化）

> **决策归属说明**：三层架构（规则/资源/应用）、Web 2D、单人+联机、严格去主题化（1A）、全品类多源输入（2A）、`full-card` + `artwork-only` 双轨合成与组件化/热区版图（3A）、统一单源聚合站（4A）、正式应用开发前强制交付可交互原型供人工体验审核、以及方案 A 与下述 5 处工程决策均已由**用户明确确认**。

### 5.1 Monorepo 目录蓝图（统一单源拓扑）

```text
tabletop-game-factory/
├── inputs/                  # [.gitignore] 本地私有输入区（绝不入库）
│   └── <game-id>/
│       ├── rulebook/        # 原版规则书（PDF / 页图 / Markdown）
│       ├── components/      # 配件明细与参考源（卡牌/板块/指示物/骰子各面/图标字典/玩家面板 CSV/JSON/MD/图集）
│       └── reference/       # 可选版面与比例参考图（仅用于阶段 A 提取宽高比与布局，绝不复制到 games/）
├── data/                    # [.gitignore] 本地 SQLite 账号与偏好库（如 factory.local.sqlite，绝不入库）
├── .worktrees/              # [.gitignore] 独立功能/修单 Git Worktree 目录（绝不入库）
├── packages/
│   ├── core/                # 共享规则底座：状态机契约（含 getActivePlayerIds）、Seeded PRNG、PlayerView、Bot、Replay、Fuzz
│   ├── asset-kit/           # 零 React 根入口共享契约：13 类 2D/3D slots、.tgp 协议、zh-CN i18n、mount() 宿主契约、S2 LocalApiPackStorage
│   ├── asset-manager/       # 简体中文共享 Web 资源管理器（/asset-manager，S2 本机目录设置、2D 裁切/3D 原字节、mountSlotPreview）
│   ├── portal/              # 统一平台外壳（货架 /、房间大厅 /rooms、资源中心）与 1B 全视口游戏宿主（/games/:gameId）
│   └── server/              # 统一服务端：托管 portal 静态产物 + node:sqlite 账号 + 回环 S2 本机目录 API + WebSocket 权威联机服务
├── pipeline/
│   ├── cli/                 # Python(uv) 确定性工具：多源多模态解析、FTS5 检索、版权/文本查重门禁、状态机/审批锁/熔断器、视觉验收
│   └── antigravity/         # 4 个核心领域 Skills + run_workflow 编排模板 + 项目级 Skill 注册脚本
├── games/
│   └── <game-id>/           # 每款桌游独立实例（rules/ · assets/ · prototype/ · app/；全部去主题化中性代号）
└── docs/                    # 设计文档与架构规范
```

---

### 5.2 第一层：规则层（Rules Layer）

每款游戏位于 `games/<game-id>/rules/`，同时承担**开发期规则真相源**与**应用期唯一裁决内核**，杜绝双轨漂移。

1. **规则知识库（`rules/kb/`）**
   - **可入库产物（严格去主题化 — 1A）**：
     - `clauses.json`：按层级条款编号（如 `R-SETUP-01`、`R-TURN-03.2`、`R-CARD-014`）拆解的**纯中性机械规则**、状态阶段图、触发优先级与数值表；所有实体与术语使用中性代号与模板插值键（如 `{{CARD_014}}`、`{{RES_A}}`、`{{ICON_ATK}}`、`{{DIE_1_FACE_3}}`），严禁出现原版商标、卡名、派系/角色名或原书原句。
     - `ambiguities.json`：记录从规则书与配件表中抽出的模糊地带、缺失项补录记录及人工裁决结论（同样去主题化）。
     - `public-summary.json`：供前端规则速查面板消费的中性机械规则摘要（全面支持 `strings.json` 模板插值，导入用户资源包后自动替换为对应名称与术语）。
   - **本地私有产物（严格 `.gitignore`，绝不入库/不打包）**：
     - `de-theme-map.local.json`：原书专有名词/卡名/原句出处 ↔ 中性代号的本地映射表（供开发期人工对照审批、本地查重拦截，以及可选生成开发者个人测试用的本地 `strings.json` 草稿）。
     - `index.local.sqlite`（SQLite FTS5）`[设计者默认值]`：开发期规则快速检索索引（按条款 ID、中性代号、阶段及本地对照词秒级定位规则依据）。
2. **可执行规则引擎（`rules/engine/`）**
   - 实现 `@factory/core` 的统一 `GameDefinition<TState, TAction, TView>` 接口，纯 TypeScript，零 DOM/浏览器依赖：
     - `createInitialState(config, seed): TState`（使用 `@factory/core` 的确定性 Seeded PRNG，禁止直接调 `Math.random()` / `Date.now()`）
     - `validateAction(state, action, actorId): ValidationResult`（返回合法性及明确违规原因与对应条款 ID）
     - `getLegalActions(state, actorId): TAction[]`（枚举当前玩家全部合法动作，同时支撑 UI 高亮、AI Bot 与 Fuzz 测试）
     - `applyAction(state, action, actorId): ApplyResult`（纯函数确定性转移，产出新状态 + 语义事件流 `DomainEvent[]`）
     - `projectPlayerView(state, viewerId): TView`（隐藏信息裁剪：过滤其他玩家手牌、暗置板块、未翻开牌堆顺序）
     - `getOutcome(state): GameOutcome | null`（胜负与计分判定）
   - 应用层仅以**只读依赖**导入 `rules/engine/`，通过 ESLint / 边界检查禁止应用层绕过引擎私改游戏状态。
3. **全规则覆盖测试套件（`rules/tests/`）**
   - **条款追踪矩阵（Clause Traceability）**：每条单元测试标注覆盖的 `clauseId`；校验脚本核对 `clauses.json` 中每条可测试规则至少绑定 1 个通过的用例（覆盖率门禁）。
   - **千局随机模拟（Fuzz Suite）**：调用 `@factory/core` 的 `runFuzzSuite` 连续模拟 **1,000 局**（多人数配置、随机合法动作 + 边界种子），强制校验：无未捕获异常、无非法状态不变量破坏、无无限循环/死锁（单局步数上限保护）、所有动作回放具有 100% 确定性。

---

### 5.3 第二层：资源层（Assets Layer）

实现**零版权风险分发**、**全品类 2D 桌游配件覆盖**与**双模式视觉合成热替换**。

1. **全品类 2D/3D 资源槽位契约（`games/<game-id>/assets/slots.json`）**
   - 强类型 JSON Schema，覆盖 **13 类**桌游视觉与立体资源（2A + M1.1 3D 前瞻）：
     - 10 类 2D 槽位：`card`、`board`、`board-zone`、`player-board`、`tile`、`token`、`dice-face`、`icon`、`marker`、`background`；
     - 3 类 3D 槽位：`model-3d`（强制声明 `model3dMeta` 物理尺寸 `boundsCm`、朝上轴 `upAxis`、锚点 `pivot` 等）、`material-texture`、`hdri-env`。
   - 每个槽位声明：`slotId`、`assetType`、逻辑宽高比、裁切安全区、支持的视觉合成模式（`allowedRenderModes: ["full-card", "artwork-only"]` 或单项）、简体中文默认中性占位元数据（代号标题、颜色语义组、几何图形/占位图标与带模板键的中性机械描述）。
   - 交互版图支持两种布局声明（3A）：默认采用**独立可替换子槽位**（`board-zone` / `tile`）拼装交互格以防点位偏移；若某版图允许用户上传整张底图扫描，则在 `slots.json` 声明归一化坐标热区（`[0, 1]` 相对坐标矩形/多边形）。
2. **程序化占位渲染器（`@factory/asset-kit` + `games/<game-id>/assets/placeholders/`）**
   - `@factory/asset-kit` 根入口保持 100% 零 React 运行时依赖（React 占位组件迁至 `@factory/asset-kit/react`），游戏侧导出 `mount*SlotPreview(container, ctx): MountedHandle` 供资源管理器并排对比预览。
3. **标准资源包协议（`.tgp` — Tabletop Game Pack）`[设计者默认值]`**
   - 标准 ZIP 归档文件（扩展名 `.tgp`，兼容 `.zip`），内部结构：
     ```text
     my-pack.tgp (ZIP)
     ├── manifest.json     # packId, gameId, schemaVersion, name, version,
     │                     # defaultRenderMode ("full-card" | "artwork-only"),
     │                     # slotMappings: { [slotId]: { path, renderMode?, sha256, cropMeta? } }
     ├── strings.json      # [可选] 按模板键覆盖卡名、资源名、派系名、风味文案、规则摘要术语
     ├── images/           # 2D WebP/PNG/SVG 图片资源
     ├── models/           # 单文件自包含 .glb / 内嵌数据 .gltf（拒收外部相对路径 uri）
     ├── textures/         # PBR 材质贴图（.png / .webp）
     └── env/              # 环境光照贴图（.hdr / .exr / .png / .webp）
     ```
   - **双模式视觉合成规则（3A）**：
     - `full-card`（完整扫描图模式）：主视图直接渲染整张图片并自动隐藏叠加在图面上的占位文字与卡框，彻底避免重影遮挡；该卡牌的结构化数值与 `strings.json` 文本改在悬停提示/详情抽屉与无障碍属性中呈现。
     - `artwork-only`（纯插画模式）：图片填充卡面/板块的插画窗区域，由游戏 UI 统一绘制外框、费用/数值角标、行内图标（走 `icon` 槽位解析）与 `strings.json` 文本。
   - **容错与局部替换**：导入时校验 `gameId`、`schemaVersion` 与 SHA-256；支持**残缺资源包**（未提供槽位平滑回退到程序化占位渲染）。
4. **共享 Web 资源管理器（`packages/asset-manager/` — S2 本机目录存储）**
   - 挂载于 `/asset-manager/:gameId?`，全界面简体中文 `zh-CN` i18n，与平台共用轻量账号态并取消浏览器 IndexedDB/目录切换开关：
     1. 顶部 `LocalDirectoryBar` 供登录用户配置本机磁盘资源目录 `localPacksDir`（持久化在服务端 `node:sqlite` 个人档案中）；
     2. 仅限本机回环地址（`127.0.0.1` / `::1`，忽略 `X-Forwarded-For`）+ 已登录 Session 通过 `/api/local-packs/*` 直接读写 `<localPacksDir>/<gameId>/<packId>.tgp`，跨浏览器与重启无感生效；
     3. 2D 槽位支持锁定宽高比裁切与热区对齐参考线；**`model-3d`、`material-texture`、`hdri-env` 三类非 2D 槽位跳过 Canvas 裁切与重编码，保留原始字节**；
     4. 支持 `strings.json` 中文文本覆写与 `mountSlotPreview` 原地热更新对比预览，并支持导出 `.tgp` 备份。
5. **合成测试资源包（`MockPackGenerator`）**
   - 开发期与 CI 自动根据 `slots.json` 生成三套零版权合成测试包：① 全量 `artwork-only` 假包（纯色+槽位编号+测试符号，含图标/骰面/卡牌/版图）；② 全量 `full-card` 假包；③ 故意缺失 50% 槽位的残缺假包，用于自动化验证导入、双模式渲染、文本覆盖、残缺回退与卸载清理全链路。

---

### 5.4 第三层：应用层（Application Layer）

采用**统一单源聚合站架构（4A）**：`packages/portal/` 作为前端统一外壳，`packages/server/` 作为统一后端托管与联机权威服务，每款游戏的界面模块位于 `games/<game-id>/app/`。

1. **统一平台外壳与 1B 全视口宿主（`packages/portal/`）**
   - `/`：游戏货架页（`ShelfPage`），展示已注册桌游、简体中文简介、人数、激活包状态及快速开局/建房/原型/资源管理入口（支持未登录访客占位试玩与顶部轻量账号登录条）。
   - `/rooms` & `/rooms/:roomCode`：顶层统一房间大厅（`RoomLobbyPage`），先建单人或多人房并在房内选择/切换游戏（`SELECT_GAME`）与配置 Bot，开局后跳转全屏游戏。
   - `/prototype/:gameId`：开发审批期通过 `mountPrototype(container, ctx): MountedHandle` 挂载灰盒原型，供人工在正式应用开发前实操审核操作流与信息布局。
   - `/games/:gameId`：**1B 沉浸全视口模式**——彻底隐藏顶层平台外壳，锁定 `100vw × 100vh`（零滚动条），调用目标游戏的 `mountApp(container, ctx): MountedHandle` 全权接管视口；资源包与房码变更通过 `handle.update(nextCtx)` 原地热刷新，绝不重置牌局或断开联机。
   - `/asset-manager/:gameId?`：顶层统一资源中心，连接当前账号的 `localPacksDir` 与 S2 回环本机存储接口。
2. **框架无关桌面客户端（`games/<game-id>/app/`）**
   - **渲染引擎自由选型**：每款游戏可在阶段 A/C1 按抽象品类自由选用 HTML5 Canvas 2D、WebGL 2D（如 PixiJS）、轻量 2D 引擎（如 Phaser）、WebGL 3D（如 Three.js）或空间化 DOM，全面遵循 [game-presentation-spec.md](../../standards/game-presentation-spec.md) 的 6 大本质特征与反网页表单一票拒收红线；Canvas/WebGL 舞台须维护极薄透明语义交互层保证无障碍与 E2E 稳定性。
   - **渲染与文案零硬编码**：所有图片/模型/纹理必须通过 `AssetResolver` 获取，所有名称与规则提示必须通过 `StringResolver` 与 `zh-CN` i18n 字典解析。
   - **单人模式**：浏览器本地运行 `rules/engine/`；多人桌游由 `@factory/core` 的通用 Bot 填补其余席位。
3. **在线联机与账号持久化架构（`packages/server/`）**
   - 使用 Node 24 内置 `node:sqlite` 持久化轻量用户账号、Session Cookie、各游戏激活 `packId` 与本机资源目录偏好 `localPacksDir`。
   - `/api/local-packs/*` 严格限定本机回环地址与已登录会话访问，绝不向同房其他玩家传输本地 `.tgp`。
   - 房间联机通过 `GameRegistry` 动态注册并执行服务端权威裁决；支持 `SELECT_GAME` 房内选游、`resolveActivePlayerIds` 多活跃玩家并发动作、逐席位 `projectPlayerView` 隐藏信息隔离与 `seatToken` 断线重连。
4. **内置实机测试桥（`qa-bridge`）**
   - **游戏内规则速查抽屉**：展示 `public-summary.json`（经 `StringResolver` 渲染后的条款摘要）。
   - **一键导出复现包**：导出 `bug-replay.json`（含 `gameId`、初始配置、`seed`、完整 `actionLog`、当前 `stateHash`、当前激活资源包元信息及渲染模式，**不含任何图片二进制或用户私有文案内容**），用于阶段 D 精准复现并自动修复。

---

## 6. 五阶段自动化流水线与人工门禁

### 6.1 执行模式与 ADK 兼容边界 `[已确认]`
- **执行模式（Antigravity 原生驱动）**：
  - 核心领域 Skills 维护于 `pipeline/antigravity/skills/`，并通过项目级安装/同步脚本注册到 Antigravity 技能发现路径（实际调用遵循用户显式授权规则）。
  - 阶段 B/C1/C2 的代码生成与自动修复闭环由 Antigravity 会话内的 `run_workflow` 与 Subagents 驱动，**不另造脆弱的外部补丁执行器**。
  - **状态机、审批锁与熔断器强制由确定性 CLI 控制**：`pipeline/cli/` 维护落盘状态文件 `games/<game-id>/.pipeline-state.json`（记录当前阶段、审批门 #1 与审批门 #2 签名哈希、当前修复轮次、最近失败输出摘要哈希），所有校验、放行与“最多 5 轮 / 连续 2 轮无收敛熔断”均由确定性 CLI 强制判定，绝不依赖 LLM 记忆。
- **与 `google-adk` 的兼容边界**：定义为**文件契约 + 幂等 CLI 子命令边界**——每个阶段仅通过强类型 JSON Schema 文件交接输入输出，且各确定性环节（解析、索引、校验、版权扫描、视觉验收）均提供无状态 CLI 子命令；未来阶段 2 引入 `google-adk` 时，只需把这些子命令包装为 ADK Tool/Workflow Node 即可零重构升级。

### 6.2 五阶段流转图

```text
[inputs/<game-id>/ 多源输入：规则书 + 卡牌/板块/骰子/图标/指示物明细 + 可选版面参考]
        │
        ▼ (Python: PyMuPDF + google-genai 多模态 + Structured Outputs + Context Caching)
┌──────────────────────────────────────────────────────────────────────────┐
│ 阶段 A：多源规则与全品类槽位拆解                                           │
│ 1. 融合解析规则书与全部配件/图标/骰面明细，生成本地私有映射与 FTS5 索引       │
│ 2. 执行严格去主题化转换，产出中性 clauses.json、slots.json、ambiguities.json │
│ 3. 自动交叉核对配件完整性，生成 approval/phase-a-review.md                  │
│    （含规则状态机图、全品类槽位表、缺失配件清单、歧义清单与对照说明）           │
└────────────────────────────────────┬─────────────────────────────────────┘
                                     │  🚧 人工审批门 #1（必填，CLI 写审批锁）
                                     │  拍板歧义裁决、补录缺失配件数值、确认槽位与去主题映射
                                     ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ 阶段 B：规则引擎与全量验证（Antigravity 全自动闭环）                        │
│ 生成 rules/engine/ + rules/tests/                                         │
│ 门禁：typecheck + 条款全覆盖单测 + 1000局 Fuzz 模拟 + 版权/去主题扫描       │
│ 失败则自动诊断修复（CLI 强控：上限 5 轮，连续 2 轮失败签名无收敛立即熔断）    │
└────────────────────────────────────┬─────────────────────────────────────┘
                                     ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ 阶段 C1：可交互灰盒原型应用（Antigravity 自动生成，无美术/联机开销）         │
│ 生成 games/<game-id>/prototype/ 并挂载至 /prototype/:gameId               │
│ 直接驱动已验证的 rules/engine/：极简线框信息分区 + 完整可点击操作流 +       │
│ 本地 Bot / 一键切换玩家视角 + 动作日志与 Replay 导出；跑通基础交互冒烟测试   │
└────────────────────────────────────┬─────────────────────────────────────┘
                                     │  🚧 人工审批门 #2（必填，CLI 写审批锁）
                                     │  人工直接在浏览器点玩原型：核实规则手感、操作流与桌面
                                     │  信息布局；发现交互或规则体感问题在此低成本打回调整
                                     ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ 阶段 C2：正式应用开发 + 资源链路 + 视觉验收（Antigravity 全自动闭环）        │
│ 生成 placeholders + mock-pack(full-card/artwork-only/残缺) + app/         │
│ 接入正式 2D UI、双模式资源包加载、/asset-manager 预览与 packages/server 联机│
│ 门禁：全仓构建 + 版权资产与文本查重门禁 + Playwright 端到端冒烟（占位模式 /  │
│       Mock 双模式导入 / 残缺回退 / 双端联机隐藏信息隔离）+ Gemini 截图验收   │
└────────────────────────────────────┬─────────────────────────────────────┘
                                     │  🚧 人工审批门 #3：最终人工实机测试
                                     ▼
┌──────────────────────────────────────────────────────────────────────────┐
│ 阶段 D：最终人工实机测试与回流修复                                          │
│ 同源站内占位试玩 + 用 /asset-manager 自制导包试玩（整卡/插画/文案覆写）+ 联机│
│ 遇 Bug 导出 bug-replay.json → 流水线自动转为最小失败回归用例并闭环修复       │
└──────────────────────────────────────────────────────────────────────────┘
```

### 6.3 需沉淀的 5 个核心 Antigravity Skills（`pipeline/antigravity/skills/`）
1. `rulebook-to-spec`：编排多源输入（规则书 + 卡牌/板块/骰子/图标表）解析、严格去主题化建模、完整性核对与歧义清单生成。
2. `tabletop-rules-verifier`：依据 `clauses.json` 生成规则引擎与全条款测试，驱动千局 Fuzz 自修复循环（对接 CLI 熔断器）。
3. `tabletop-interactive-prototype`：基于已验证的 `rules/engine/` 快速生成低成本可交互灰盒原型应用并挂载到 `/prototype/:gameId`，跑通基础点击冒烟测试后交付人工交互审核（门禁 #2）。
4. `asset-contract-and-mock`：抽取全品类槽位契约、生成 `full-card`/`artwork-only` 兼容占位组件与三套零版权合成测试包。
5. `tabletop-ui-smoke-test`：在原型审核通过后生成遵循 [game-presentation-spec.md](../../standards/game-presentation-spec.md) 的 1B 独立全视口客户端（按阶段 A 选定渲染栈实现 `mountApp`）并接入 Portal/Server，执行 Playwright 多模式冒烟与 Gemini 反网页表单视觉巡检闭环。

### 6.4 版权与去主题化自动门禁（`pipeline/cli/check_copyright.py`）
纳入仓库统一校验入口，每次阶段 B/C 门禁与交付前强制执行：
1. **二进制资产拦截**：拦截 `games/`、`packages/` 中任何落在白名单外的图片/音频/PDF 静态文件；校验前端图片与文案引用全部通过 `AssetResolver` / `StringResolver`。
2. **本地私有隔离检查**：校验 `.gitignore` 覆盖 `inputs/`、`*.local.*`、`*.sqlite`，且 Git 跟踪文件及前端构建产物 `dist/` 中零命中。
3. **去主题化与文本相似度查重（1A 配套）**：当 `inputs/<game-id>/` 存在时，自动比对本地 `de-theme-map.local.json` 的受保护专有名词表以及输入 PDF/文档提取的文本片段，对 `games/<game-id>/` 可入库文件执行**专有名词泄露拦截 + n-gram 文本相似度查重**，命中阈值即失败阻断。

### 6.5 渐进式 Agent Harness 体系与 `/swarm` 定位
为保证多 Agent 长期稳定协作且不撑爆上下文预算，仓库内置三层原生 Antigravity Harness：
1. **软上下文护栏（渐进式 `AGENTS.md` + `.agents/rules/`）**：
   - 根目录 `AGENTS.md` 保持极简宪章（≤ 150 行 / < 6 KB），只放全局红线、目录索引与统一命令；
   - 按子域拆分渐进式子目录 `AGENTS.md`（`packages/{core,asset-kit,asset-manager,portal,server}/AGENTS.md`、`games/AGENTS.md`、M2 增补 `pipeline/AGENTS.md`），依赖 Antigravity 目录层级向上发现机制按工作目录精准生效，避免不相关规则污染上下文；
   - 跨目录专项规范以 `trigger: model_decision` 放入 `.agents/rules/*.md` 按需渐进披露，不占用常驻 20,000-token 规则预算。
2. **确定性生命周期护栏（`.agents/hooks.json` + `.agents/hooks/`）**：
   - **M1 落地基础安全护栏**：`PreToolUse` 拦截向源码目录写入违禁二进制资源/引用私有路径/手工源码超 500 行，拦截 `git add` 误暂存私有文件；`Stop` 核验无残留测试子进程（带 `continuationActive` 防循环）。
   - **M2 增量接入流水线护栏**：同一 `.agents/hooks.json` 增补双审批锁与 5 轮熔断器守卫，并将 5 个领域 Skills 放入 `.agents/skills/`（或打包为项目本地 Plugin）。
3. **编排引擎分层与 `/swarm` 定位**：
   - **默认标准引擎**：`run_workflow` + `invoke_subagent` + 确定性 `pipeline/cli/`（成本可控、强 Schema 交接、适合常规中小桌游与未来接 `google-adk`）。
   - **重火力可选模式（`/swarm`）**：仅用于**高并行度、文件所有权清晰隔离且需要作者 ↔ 独立 Verifier 持续拉锯**的场景（如 M1 多独立共享包并行攻坚，或 M2 生成 50~150 张复杂卡牌的重策大桌游时按卡组/层级分片 + 独立 Verifier 跑千局 Fuzz 与 E2E）；因 `/swarm` 属 Preview 且高配额消耗并需显式人工触发，不作为流水线无人值守默认内核。

---

## 7. 交付里程碑与验证基准（Work Sizing）

本项目为**完整平台级工程（Full Project）**，按依赖顺序分两个核心里程碑交付：

- **里程碑 M1（统一单源底座 + 最小公版基准游戏垂直切片）**：已合并 `main`，验证三层底座与 `games/reference-duel/` 最小垂直切片。
- **里程碑 M1.1（游戏库平台、S2 本机目录、1B 60fps 舞台与三大规范定稿）**：升级为货架/统一建房/轻量 `node:sqlite` 账号/回环 S2 本机目录、`@factory/asset-kit` 零 React 根入口与 13 类 3D `.tgp`、多活跃玩家 `getActivePlayerIds`、`zh-CN` i18n、`reference-duel/app` 1B 全视口 60fps Canvas 2D 舞台，以及三大核心规范与 Worktree/Issue/Release 模板落盘。
- **里程碑 M2（自动化流水线 MVP + 真实桌游端到端跑通）**：
  - 落地 `pipeline/cli/`（多源多模态解析、FTS5 本地检索、状态机/双审批锁/5 轮熔断器、版权+文本查重扫描、Playwright + Gemini 视觉验收）与 5 个 Antigravity Skills。
  - 用 1 份真实桌游的多源输入（由你在 M2 启动时放入本地 `inputs/`）端到端跑通阶段 A → 审批门 #1 → 阶段 B → 阶段 C1 交互原型 → 审批门 #2 → 阶段 C2 正式应用 → 阶段 D 最终实机测试与 1 次 Replay 回流修复闭环。

---

## 8. 交由实现阶段（Builder）决定的细节

以下实现级选型不改变架构与契约边界，由后续制定实现计划与开发时自主选择最简稳方案：
- 前端 UI 辅助库细节（Tailwind 版本、基础图标集、图片裁切组件库、弹窗/拖拽交互库）。
- 具体工具库选型：ZIP 编解码（如 `fflate` / `jszip`）、IndexedDB 封装（如 `idb`）、Schema 校验（如 `zod` + `pydantic`）、WebSocket 服务封装（原生 `ws` vs `Fastify`）。
- 测试运行器配置（推荐 `Vitest` + `Playwright`）及 Python CLI 入口框架（如 `typer` / `argparse`）。
- 共享底座内各模块的细粒度文件拆分方式（须遵守单文件 ≤ 500 物理行的高内聚原则）。
