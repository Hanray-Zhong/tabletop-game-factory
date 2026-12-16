# Tabletop Game Factory — 自动化电子桌游构建流水线设计文档

- **日期**：2026-12-16
- **状态**：已批准（Approved — 已合入 5 项默认决策与交互原型前置审核门）
- **目标仓库**：`tabletop-game-factory`（当前为空目录）

---

## 1. 背景与核心意图（Intent & Why）

本项目旨在构建一套以 **Gemini + Antigravity** 为主力的自动化电子桌游开发流水线与共享运行底座，实现从“输入桌游规则书及配件资料”到“交付可玩的 Web 2D 电子桌游（支持单人与在线联机）”的高度自动化生产。

核心诉求有三点：
1. **极低人工干涉**：通过确定性阶段契约与自动化质量门禁（规则全覆盖测试、千局随机模拟、端到端冒烟与多模态视觉检查），让 AI 自主完成生成与修复闭环；人工只介入 **规则/槽位审批、交互原型体验审核、最终实机测试** 三个高价值节点。
2. **严格三层解耦（规则 / 资源 / 应用）**：防止规则逻辑与 UI 耦合、防止测试用例与游戏运行代码漂移。
3. **彻底的版权隔离（严格去主题化）**：代码仓库与发布应用本身**零官方版权资源**（不含官方图片、模型、原版规则正文、原版商标名、卡名、派系/角色名或版权风味文案），靠内置中性代号与程序化占位渲染即可完整游玩；玩家或开发者通过配套**资源管理器**自行上传本地图片、配置文本覆盖（`strings.json`）打包为标准资源包，并在浏览器本地导入热替换。

---

## 2. 目标、非目标与反目标

### 目标（Goals）
- 建立统一单源聚合站形态（Portal + 多游戏 + 独立资源管理器）的三层 Web 2D 桌游共享底座。
- 建立 5 阶段自动化构建流水线（规则与配件拆解 → 规则引擎与全量验证 → 可交互灰盒原型审核 → 正式应用组装与双轨冒烟 → 最终实机测试与回流修复）。
- 保证每款生成的游戏具备：
  - **规则可检索与全覆盖验证**：结构化机械条款索引、行为合法性校验、条款级覆盖测试矩阵、1,000 局随机合法动作模拟零崩溃/零死锁。
  - **无外部资源完整可玩**：纯中性占位模式下信息清晰、操作完整、不依赖任何官方图片或版权文本。
  - **全品类桌游资源包闭环**：覆盖卡牌、版图、板块、指示物、骰子各面、行内图标、玩家面板等一切 2D 桌游资源；支持 `full-card`（整卡扫描图）与 `artwork-only`（纯插画）双模式合成，以及 `strings.json` 术语/名称/文案覆写；同源资源管理器支持一键直导生效与 `.tgp` 导出导入。
  - **单人与联机同构**：支持单人（Solo 规则或对 AI Bot）与 WebSocket 在线联机（隐藏信息由服务端严格裁剪）。
  - **实机反馈可自动回流**：游戏内支持一键导出对局状态与操作回放（Replay JSON），用于流水线自动复现并修复实机发现的 Bug。

### 非目标（Non-Goals — v1 不包含）
- **3D 渲染与 3D 模型管线**：首期专注 Web 2D 平面桌游；3D（Three.js/glTF）留待后续扩展。
- **原生客户端打包（Desktop/iOS/Android）**：首期仅交付浏览器 Web 端。
- **独立部署的 `google-adk` 多租户 Web 编排后台**：v1 采用仓库内确定性 CLI + Antigravity 原生工作流落地，仅在文件与 CLI 契约层保持与 ADK 兼容。
- **商业级账号体系、匹配天梯、支付或云端资源包分发站**：v1 联机为轻量房间码模式，资源包严格仅存于玩家浏览器本地。

### 反目标（Anti-Goals — 即使功能跑通也算失败）
- **版权资产或专有名词泄漏**：任何官方图片、原版规则书 PDF、原书句子、版权风味文案，或商业桌游的官方商标名/卡名/角色名/专有名词进入 Git 仓库、打进前端构建产物，或经由联机服务器上传/分发给其他玩家。
- **规则双轨漂移**：应用层在前端私自编写裁决逻辑，导致规则层测试全绿但实机游玩出现不同行为。
- **静默脑补模糊规则或缺失配件数值**：规则书存在歧义或缺少卡牌/骰子/板块明细时，AI 自行猜测并直接写死，未在审批门 #1 显式列出并取得人工裁决/补录。
- **半成品交人工排错**：未通过千局自动模拟或无头 E2E/视觉门禁、存在明显排版重叠或基础死锁的版本直接推给人工实机测试。
- **无限自修复空转**：自动化修复循环没有硬性重试上限与熔断机制，导致无限消耗 Gemini Token 却无法收敛。

---

## 3. 约束条件（Constraints）

- **AI 主力技术栈**：主力模型为 **Gemini**（推理/规则拆解用高推理档，批量单测/常规视觉巡检用高速低成本档）；编码执行与自动修复闭环由 **Antigravity** 驱动；多模态文档解析与截图验收通过 Python `google-genai` SDK 做确定性脚本调用。
- **开发运行环境**：Node.js（TypeScript + pnpm workspace）+ Python（`uv` 管理 `.venv`）。
- **代码组织约束**：手工维护的源代码文件不超过 500 物理行，按职责模块化拆分；`inputs/` 私有输入区及本地私有解析/查重缓存（`*.local.*`、`*.sqlite`）一律加入 `.gitignore`。
- **联机与隐私约束**：联机模式下玩家导入的资源包仅作用于本机浏览器渲染，**绝不上传至服务器，也不向同房其他玩家传输**；不同玩家可各自使用占位图或不同资源包同局联机。
- **安全与权限边界**：自动化流水线默认在沙箱与显式门禁内运行；人工审批锁与熔断计数由确定性 CLI 硬性落盘校验，不得绕过。

---

## 4. 架构方案选型（Approaches）

我们评估了三套可行方案，并**由用户选定方案 A**：

| 方案 | 核心做法 | 主要权衡 | 结论 |
| :--- | :--- | :--- | :--- |
| **方案 A（已选定）** | **TS 同构 Monorepo + 自研轻量确定性规则内核 + 统一单源聚合站与共享 Web 资源管理器 + Antigravity 原生流水线（Python `google-genai` 辅助）** | 规则引擎在前端单机、Bot、权威联机服务端和千局测试间 100% 同构复用；React/SVG/DOM 对 AI 生成与 Playwright 自动化测试成功率最高；单源站解决 IndexedDB 同源直导与真实占位预览；前期需先把共享底座设计扎实。 | **采用**（预留平滑升级到方案 C 的契约） |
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
├── packages/
│   ├── core/                # 共享规则底座：状态机契约、Seeded PRNG、PlayerView、Bot、Replay、Fuzz 测试器
│   ├── asset-kit/           # 共享资源契约：全品类 slots Schema、占位渲染基类、.tgp 协议、IndexedDB PackLoader、MockPackGenerator
│   ├── asset-manager/       # 共享 Web 资源管理器组件库（挂载于 /asset-manager 与游戏内抽屉，同源共享 IndexedDB）
│   ├── portal/              # 统一单源 Web 前端壳（大厅 /、游戏运行态 /games/:gameId、独立资源管理器 /asset-manager/:gameId?）
│   └── server/              # 共享统一服务端：托管 portal 静态产物 + WebSocket 权威联机服务 + GameRegistry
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

1. **全品类资源槽位契约（`games/<game-id>/assets/slots.json`）**
   - 强类型 JSON Schema，覆盖一切常见 2D 桌游视觉与文本资源（2A）：
     - 支持槽位类型：`card`（卡牌）、`board`（主版图）、`board-zone`（版图可替换子区域/格子）、`player-board`（个人面板）、`tile`（板块/地图块）、`token`（指示物/筹码/资源块）、`dice-face`（多面骰子的单个面，绑定该面符号/数值）、`icon`（行内规则图标/资源符号/行动图标）、`marker`（轨条标记/顺位指示物）、`background`（桌面背景）。
     - 每个槽位声明：`slotId`、`assetType`、逻辑宽高比、裁切安全区、支持的视觉合成模式（`allowedRenderModes: ["full-card", "artwork-only"]` 或单项）、默认中性占位元数据（代号标题、颜色语义组、几何图形/占位图标与带模板键的中性机械描述）。
     - 交互版图支持两种布局声明（3A）：默认采用**独立可替换子槽位**（`board-zone` / `tile`）拼装交互格以防点位偏移；若某版图允许用户上传整张底图扫描，则在 `slots.json` 声明归一化坐标热区（`[0, 1]` 相对坐标矩形/多边形）。
2. **程序化占位渲染器（`@factory/asset-kit` + `games/<game-id>/assets/placeholders/`）**
   - 基于 SVG / HTML 模板动态渲染简洁高可读占位元素（带边界、色块分类、代号编号、占位图标/骰面点符、核心数值与模板化机械摘要），**确保零外部资源即可舒适完整地游玩**。
   - 同时把占位渲染器注册到游戏元信息中，使同源的独立资源管理器可以直接调用对应游戏的真实占位组件做并排对比预览（4A）。
3. **标准资源包协议（`.tgp` — Tabletop Game Pack）`[设计者默认值]`**
   - 标准 ZIP 归档文件（扩展名 `.tgp`，兼容 `.zip`），内部结构：
     ```text
     my-pack.tgp (ZIP)
     ├── manifest.json     # packId, gameId, schemaVersion, name, version,
     │                     # defaultRenderMode ("full-card" | "artwork-only"),
     │                     # slotMappings: { [slotId]: { path, renderMode?, sha256, cropMeta? } }
     ├── strings.json      # [可选] 按模板键覆盖卡名、资源名、派系名、风味文案、规则摘要术语、多语言
     └── images/           # 用户归一化后的 WebP/PNG 图片资源（涵盖卡牌、图标、骰面、指示物、版图等）
     ```
   - **双模式视觉合成规则（3A）**：
     - `full-card`（完整扫描图模式）：主视图直接渲染整张图片并自动隐藏叠加在图面上的占位文字与卡框，彻底避免重影遮挡；该卡牌的结构化数值与 `strings.json` 文本改在悬停提示/详情抽屉与无障碍属性中呈现。
     - `artwork-only`（纯插画模式）：图片填充卡面/板块的插画窗区域，由游戏 UI 统一绘制外框、费用/数值角标、行内图标（走 `icon` 槽位解析）与 `strings.json` 文本。
   - **容错与局部替换**：导入时校验 `gameId`、`schemaVersion` 与 SHA-256；支持**残缺资源包**（用户仅替换部分卡牌、图标或骰面，未提供槽位平滑回退到程序化占位渲染）。
4. **共享 Web 资源管理器（`packages/asset-manager/` — 单源集成 4A）**
   - 既可通过 `/asset-manager`（或 `/asset-manager/:gameId`）独立访问，也可在任意游戏界面内以抽屉/弹层打开，与所有游戏**严格同源**：
     1. 自动读取目标游戏的 `slots.json`，按资产类型分组（卡牌、图标、骰子面、指示物、版图等）展示槽位清单与完成度；
     2. 支持用户拖拽批量上传本地图片（按文件名/槽位 ID 辅助自动匹配或手动绑定）；
     3. 内置可视化裁切/缩放/对齐器：锁定槽位宽高比、支持切换 `full-card` / `artwork-only` 模式，针对整张版图槽位叠加显示归一化热区对齐参考线；
     4. 内置 `strings.json` 文本覆盖编辑器（逐条展示中性占位文本与用户输入覆写文本）；
     5. 调用目标游戏的真实占位/卡面组件进行**并排实时对比预览**；
     6. 校验通过后支持**一键直导至当前浏览器 IndexedDB**（按 `gameId` 命名空间存储，回到游戏立即热刷新生效），同时支持**导出 `.tgp` 文件**用于本地备份或个人跨设备转移。
5. **合成测试资源包（`MockPackGenerator`）**
   - 开发期与 CI 自动根据 `slots.json` 生成三套零版权合成测试包：① 全量 `artwork-only` 假包（纯色+槽位编号+测试符号，含图标/骰面/卡牌/版图）；② 全量 `full-card` 假包；③ 故意缺失 50% 槽位的残缺假包，用于自动化验证导入、双模式渲染、文本覆盖、残缺回退与卸载清理全链路。

---

### 5.4 第三层：应用层（Application Layer）

采用**统一单源聚合站架构（4A）**：`packages/portal/` 作为前端统一外壳，`packages/server/` 作为统一后端托管与联机权威服务，每款游戏的界面模块位于 `games/<game-id>/app/`。

1. **统一单源前端壳（`packages/portal/`）**
   - `/`：大厅页，读取统一游戏注册表展示所有可用游戏，支持进入单人模式、创建/加入联机房间，或直达 `/asset-manager`。
   - `/prototype/:gameId`：开发审批期挂载目标游戏的**可交互灰盒原型应用**（`games/<game-id>/prototype/`），直接绑定已通过验证的 `rules/engine/`（支持本地打 Bot 与一键切换玩家视角/查看合法动作列表），供人工在正式应用开发前实操审核核心操作流与信息架构。
   - `/games/:gameId`：动态挂载目标游戏的正式 2D 客户端组件（`games/<game-id>/app/`），注入统一的 `AssetResolver`（读取同源 IndexedDB 中该 `gameId` 当前激活的资源包）、`PackLoader` 与联机传输客户端。
   - `/asset-manager/:gameId?`：独立版资源管理器路由，同源直读写各游戏的 IndexedDB 资源包，可直接预览真实游戏组件。
2. **游戏 2D 桌面客户端（`games/<game-id>/app/`）**
   - 默认使用 React + TypeScript + SVG/DOM 构建 2D 桌面（手牌区、公共版图/子区域、骰盘、指示物托盘、行动日志、回合阶段条）；超大版图可局部嵌入 2D Canvas，但全部交互入口暴露稳定 `data-testid`。
   - **渲染与文案零硬编码**：所有图片、图标、骰面必须通过 `AssetResolver` 获取，所有名称与规则提示必须通过 `StringResolver` 解析（未导包用中性占位文案，导包后用 `strings.json` 覆写）。
   - **单人模式**：浏览器本地运行 `rules/engine/`；原桌游支持 Solo 模式则走单人规则，多人桌游则由 `@factory/core` 的通用 Bot（`Random` / `Heuristic` / 可选 `MCTS`）填补其余席位。
3. **在线联机架构（`packages/server/`）`[设计者默认值]`**
   - 通过 `GameRegistry` 动态注册全部 `games/*/rules/engine/` 并执行服务端权威裁决；客户端仅发送 `GameAction`。
   - **房间模型（v1 轻量模式）**：玩家输入昵称创建房间获取 6 位短房间码，他人凭码加入；房主可配置真人席位与 Bot 席位混编。
   - **隐藏信息隔离**：每次状态转移后，服务端对每个连接分别调用 `projectPlayerView(state, seat.playerId)` 并定向推送，杜绝抓包窥牌。
   - **断线重连**：客户端本地保存随机 `seatToken`，刷新或短时断网重连后凭 `seatToken` 恢复原席位视角。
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
5. `tabletop-ui-smoke-test`：在原型审核通过后生成正式 2D 桌面 UI 并接入 Portal/Server，执行 Playwright 多模式冒烟与 Gemini 截图视觉巡检闭环。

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

- **里程碑 M1（统一单源底座 + 最小公版基准游戏垂直切片）**：
  - 落地 `packages/core`、`packages/asset-kit`、`packages/asset-manager`、`packages/portal`、`packages/server` 及仓库统一验证命令。
  - 实现 1 款内置极简无版权基准 2D 桌游（`games/reference-duel/`，刻意涵盖卡牌、骰子面、行内图标、指示物与版图子区域等代表性槽位类型）作为 Golden Template，完整包含 `/prototype/reference-duel` 交互原型模板与 `/games/reference-duel` 正式应用，端到端跑通：条款测试与千局 Fuzz、交互原型审核流、中性占位完整可玩、同源资源管理器制作/直导/导出 `.tgp`（覆盖 `full-card`、`artwork-only`、`strings.json` 与残缺回退）、单人打 Bot、双浏览器 WebSocket 联机隐藏信息隔离、Replay 快照导出。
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
