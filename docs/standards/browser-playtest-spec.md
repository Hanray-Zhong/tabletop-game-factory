# 复杂桌游实机可玩性验证规范（Browser Playtest & Verification Standard）

- **版本**：v1.2（已批准，同步纳入独立详尽规则弹窗、卡牌拖拽/动效与第 7 大场景族 `guided-tutorial` 交互式教程 `/browser` 实机迭代闭环标准）
- **适用范围**：本仓库内所有进入阶段 C1（灰盒原型 `/prototype/:gameId`）、阶段 C2（1B 正式全视口桌游 `/games/:gameId`）及阶段 D（实机缺陷复现与回归验收）的平台及桌游实机测试。
- **关联规范**：[AGENTS.md](../../AGENTS.md)、[ai-workflow-spec.md](./ai-workflow-spec.md)、[game-presentation-spec.md](./game-presentation-spec.md)、[git-and-issue-workflow.md](./git-and-issue-workflow.md)
- **合规声明**：本规范严格遵循 1A 去主题化与隐私隔离原则，严禁出现任何商业桌游/平台名称、商标或本机个人绝对路径。

---

## 1. 定位、授权边界与双通道统一

### 1.1 显式授权与测试诚信铁律

- **默认禁用铁律**：`/browser`（内置浏览器子代理）与项目 Skill [browser-playtest](../../.agents/skills/browser-playtest/SKILL.md) 默认禁用，仅在用户当前会话中**显式点名授权**（如触发 `/browser` 或明确授权实机浏览器验收）时启用；任务内容匹配、或此前会话使用过，均不构成当前会话授权。
- **反作弊与反放宽红线**：测试 AI 严禁通过放宽断言、修改规则阈值、删改校验逻辑、手动注水伪造 `GameState` 或屏蔽控制台/服务端错误日志来换取绿灯。

### 1.2 三层验证体系分工与双通道标准统一

| 验证通道 | 承担职责 | 执行时机 | 标准关系 |
| :--- | :--- | :--- | :--- |
| **规则底层穷举（阶段 B）** | 全条款单测（100% `clauses.json` 覆盖）+ 1,000 局 Fuzz + `verifyReplay` 确定性校验 | 规则变动与 CI 必跑 | 数学穷举兜底，不替代界面实机测试 |
| **无头 Playwright 门禁（M1/M2 CI）** | 冷启动全链路 E2E、视口锁定断言、双模式/残缺/篡改/卸载、联机隔离与日志落盘 | `pnpm verify:m1` 与自动化门禁 | 与 `/browser` **共享同一套 7 大场景族、5 维度 P0–P3 判定红线与日志校验标准** |
| **`/browser` 交互实机验收** | 人类视角真实操纵手感（扇形手牌/拖拽/点选/骰盘/缩放）、**全流程固定脚本交互式教程闭环（高亮/锁定/零遮挡/迭代修复）**、动态演出节奏、视觉质感与开放式异常探索 | 阶段 C1 审批前、阶段 C2 交付前、阶段 D 复现/验收（须用户显式授权） | 在真实浏览器执行完整 6 步 SOP，对发现的交互/布局缺陷立即迭代修复并复测直至闭环 |

---

## 2. 六步标准执行流程（6-Step Playtest SOP）

1. **Step 1：环境就绪与基线记录（Pre-flight）**
   - 核验 `GET /health` 返回 `200` 且包含 `{ ok: true, playtestScenariosEnabled }`；
   - 确认测试环境与用户正式数据隔离（使用临时 `DATA_DIR` / 测试账号与测试 `.tgp` 合成包，不污染正式数据库或本地包目录）；
   - 记录起测 UTC 时间戳（用于日志时间窗过滤）、目标 `gameId`、页面会话生成的 `clientSessionId`（格式 `cs_<hex>`）以及运行模式（`solo` / `online`）。
2. **Step 2：平台外壳巡检（Platform Shell Walkthrough）**
   - 依次访问并验证 `/` 游戏货架、账号注册/登录与刷新会话保持、`/rooms` 与 `/rooms/:roomCode` 统一房间大厅、`/asset-manager` 资源管理工作台（S2 本地目录设置、2D 裁切或 3D 面板、预览热刷新）；
   - 确认全站仅展示简体中文（`zh-CN`）、无破图、无控制台或网络异常报错。
3. **Step 3：按 7 大必测场景族执行实机试玩（7 Mandatory Scenario Families）**
   - **禁止仅操作 1–2 回合草草收工**：必须先打完至少 1 局从开局到终局结算弹窗的完整对局，**并完整走通第 7 场景族 `guided-tutorial`（全流程固定脚本交互式教程，含非目标操作锁定验证与发现问题即时迭代修复闭环）**，再逐族覆盖全机制、负面边界、中后盘快进剧本、资产热切与多视口、联机与异常恢复；
   - 每次关键状态切换记录观察事实、截图路径、关联 `roomCode` 与 `scenarioId`。
4. **Step 4：多视口视觉与桌游质感审查（Multi-Viewport Aesthetic Audit）**
   - 至少在 **`1280×720`** 与 **`1440×900`** 两个桌面视口下实机截屏与逐项核验；
   - 逐条对照 [game-presentation-spec.md](./game-presentation-spec.md) 的 **6 大电子桌游本质特征**（全视口沉浸舞台、空间化桌面与实体隐喻、直接操纵交互、游戏反馈与动效基线、零版权高可读占位、3D 立体演进就绪）与 **10 条“反网页表单”一票拒收红线**。
5. **Step 5：控制台、网络、诊断包与服务端日志核查（Telemetry & Log Audit）**
   - 确认浏览器控制台零未预期 `console.error` / `pageerror` / `unhandledrejection`；
   - 确认网络零未预期 `4xx/5xx`（负面测试中按设计触发的拒绝响应，例如直接调用 `POST /api/local-packs/<gameId>/import` 导入篡改 `.tgp` 返回 `400`，必须在报告中**显式标注为“预期拦截”并核实错误码与中文提示**；常规 UI 上传则由前端预校验拦截并展示 `am-error-banner`，不发出该请求），且 WebSocket 无异常断连；
   - 在游戏内打开调试桥浮层点击「导出诊断包」（`export-diagnostics-btn`），读取 `diagnostics-json-output` 或导出保存为 `diagnostics-bundle.json`，核对脱敏与 Replay 合规性；
   - 运行日志聚合脚本核查同期 `data/logs/`（或临时 `logsDir`）中 `server-YYYY-MM-DD.jsonl` 与 `client-YYYY-MM-DD.jsonl` 零未预期 `ERROR` 与零敏感泄露：
     ```bash
     node scripts/collect-ai-logs.mjs --logs-dir <logsDir> --bundle <bundlePath> --since <duration> --format md
     ```
6. **Step 6：输出结构化验收报告与裁定（Verdict Report）**
   - 按第 5 节标准模板输出完整报告（场景勾选表、5 维度核查表、P0–P3 清单、证据路径与关联 ID），明确给出 `PASS`、`PASS_WITH_SUGGESTIONS` 或 `FAIL`，并在结束前确认无残留后台测试进程。

---

## 3. 复杂桌游 7 大必测场景族与合法快进规则

每款进入阶段 C1/C2 的游戏须在 `games/<game-id>/rules/src/playtest-scenarios.ts` 导出结构化 `PlaytestScenario` 剧本清单并纳入验收。进入阶段 C2/D 的正式验收须逐族覆盖以下 7 大场景族（阶段 C1 按第 6 节须覆盖场景族 1–4 及第 7 场景族 `guided-tutorial`，豁免第 ④ 维桌面质感美观阻断）：

| 场景族 ID | 名称 | 核心测试动作与覆盖目标 | Pass 判定标准 | Fail 判定标准 |
| :--- | :--- | :--- | :--- | :--- |
| `full-playthrough` | 完整终局全流程局 | 从自然开局（如 `natural-full-game`）完整游玩至真实胜负/平局结算弹窗，核验分值/回合统计/终局原因，并验证「再来一局」与「返回货架」 | 正常触发真实终局弹窗，胜负原因与数值吻合规则；重开无旧局残留，退出返回货架状态干净 | 中途死锁、回合卡住、终局条件满足未结算、结算数据错误、重开残留旧牌或崩溃 |
| `full-mechanics` | 全阶段 × 全动作 × 全实体覆盖 | 对照 `rules/kb/clauses.json` 覆盖每一种阶段/子阶段、每一种合法动作、每一种卡牌/板块/单位/指示物/触发类别（即时、永久、被动结算、资源消耗、并发多活跃玩家动作等）、**单屏零页面滚动锁屏、清晰的阵营身份/公共区归属隔离、2–5+ 多人席位展示、卡牌拖拽出牌与点选兜底双路径、基础卡牌动效反馈及顶栏独立详尽规则弹窗（分栏/检索/关闭不断局）** | 全部机制均可在单屏锁定视口内直接操纵触发（`1280×720` 与 `1440×900` 均零整页滚动条），身份与公共资源归属一目了然、多人席位单行清晰且弹窗检视对手，卡牌支持真实指针拖拽落位及动效反馈，规则弹窗详尽且开关不丢局，数值与引擎 100% 一致 | 出现整页滚动条或手牌/桌面被挤出视口、玩家归属或公共牌库/弃牌堆归属混淆、多人席位错乱撑高、无法触发合法机制、卡牌拖拽失效、缺失独立详尽规则弹窗、效果/数值算错 |
| `negative-boundaries` | 负面与边界用例族 | 故意触发资源不足、阶段不符、非法落点/目标、非当前回合操作、手牌上限、牌库空边界及联机越权动作 | 操作被稳定拦截，界面给出清晰简体中文提示与轻量反馈，对局状态零污染且可继续游玩 | 非法操作被放行、引擎崩溃、界面卡死、出现英文报错或错误提示缺失/误导 |
| `seeded-fast-forward` | 复杂中后盘定向快进接管 | 通过 `?scenario=<scenarioId>` 加载高价值中后盘剧本（稀有组合、牌库耗尽重洗、残血斩杀、终局平局等），核验 `game-scenario-badge` 后由 `/browser` AI 接管真实操作完成后续演出与结算 | 仅在合法授权单人模式下快进成功且呈现角标；接管操作后结算正确，导出诊断包中 `replay` 仍可通过 `verifyReplay` | 剧本校验失败、角标缺失、接管后状态异常/不可玩，或未授权远程/联机环境下错误生效 |
| `assets-and-viewports` | 资产形态与多视口视觉 | 占位态 → 局内热切 `artwork-only` → 热切 `full-card` → `partial50` 混合回退 → 导入篡改 `.tgp` 包拒收保原包 → 卸载恢复占位；全程检查 `1280×720` 与 `1440×900` 视口 | 热换资源包不重置当前回合与手牌；`full-card` 主卡面零叠字且详情抽屉/`aria-label` 完整；缺图无缝回退；篡改包拒收保原包；双视口零滚屏且棋盘 `>= 65%` | 热切导致重开/断线、`full-card` 叠字重影、裂图黑块、篡改包覆盖原包、出现滚动条或遮挡裁切 |
| `multiplayer-and-recovery` | 联机、隐藏信息与异常恢复 | `/rooms` 建房 → 房内 `SELECT_GAME` 选/切游 → 加房与配置 Bot → 同步进入 1B 全视口舞台 → 核验对手隐藏手牌/牌库不泄露 → 刷新通过 `seatToken` 自动重连恢复席位并完成回合 | 全流程同步一致；各端视图与日志零对手手牌/牌库/Token 泄露；刷新后自动恢复原席位且对局继续；`server-*.jsonl` 含完整房间事件 | 选游未同步、隐藏信息泄露、刷新重连失败或错位、房内动作被错误拒收或产生未预期 WS 断连 |
| `guided-tutorial` | 全流程固定脚本交互式教程闭环（C1/C2 必测） | 点击顶栏「教程」（`open-tutorial-btn`）进入固定流程教程；逐一实机执行每步高亮引导动作（覆盖开局布置/轮抽、桌面三层认知与摸牌、拖拽出牌/附着与点选兜底、费用与同色/连锁奖励、对手弹窗检视、规则书弹窗查阅、终局触发与计分直至完成），并穿插负面锁定检查（故意点击/拖拽非目标区域验证被拦截且不破坏状态）；**凡在 `/browser` 实机交互中发现任何错位、遮挡、卡死、拖拽失灵或滚屏问题，必须立即迭代修复并复测直至全流程闭环绿灯** | 全部教程步骤从第 1 步流畅推进至完成祝贺态；高亮框精准贴合目标、浮层教学卡（`tutorial-coachmark`）零遮挡且 `1280×720` / `1440×900` 均零整页滚动条；非目标点击稳定拦截并给出中文提示；退出教程无损恢复正常对局，Console/Network/日志零未预期报错 | 缺少教程入口、任一步骤软锁死、高亮错位或浮层遮挡导致目标不可点击、非目标动作未被锁定而破坏教程流、拖拽或终局结算异常、退出教程状态错乱或产生报错 |

### 3.1 合法动作序列快进铁律（Hard Rules for `seeded-fast-forward`）

1. **严禁伪造任意 `GameState`**：任何快进剧本均不得直接写入虚构内存状态、跳过动作合法性检查或手动修改内部字段。
2. **逐步引擎校验推进**：剧本仅声明起始 `config`、`seed` 与 `setupActions`；加载时必须经 `@factory/core` 的 `fastForwardPlaytestScenario` 从初始状态逐条执行 `validateAction` + `applyAction` + `checkInvariant`（及 `expectedStateHash` 防漂移校验），保留完整 `actionLog`，确保快进后再游玩导出的 `ReplaySnapshot` 仍能从第 0 步 100% 通过 `verifyReplay`。
3. **生产公平性与环境隔离**：前端路由 `?scenario=<scenarioId>` 仅在同时满足以下 3 项条件时生效：
   - 当前为单人模式（`mode === 'solo'`，联机房间强制忽略）；
   - 位于本地回环主机（`127.0.0.1` / `localhost` / `[::1]`）或服务端 `GET /health` 显式返回 `playtestScenariosEnabled === true`；
   - `scenarioId` 精确命中当前游戏适配器声明的 `playtestScenarios` 白名单。

---

## 4. 五维度 × 四级判定矩阵（5 Dimensions × P0–P3）

### 4.1 五大独立审查维度

1. **① 规则遵从**：核心数值、阶段与回合流转、合法动作边界、胜负/平局裁定、联机隐藏信息隔离及 Replay 确定性。
2. **② 页面功能与布局错误**：平台导航与房间流转、桌面直接操纵、热更新不断局、元素遮挡/溢出/截断、残缺/篡改包回退、断线重连。
3. **③ 控制台 / 网络 / 服务端日志零未预期报错**：浏览器 Console `error` / `pageerror`、HTTP 非预期 `4xx/5xx`、WS 异常断连、`diagnostics-bundle.json` 脱敏合规、`data/logs/{server,client}-*.jsonl` 零未预期 `ERROR` 与零隐私泄露。
4. **④ 美观度与桌游质感**：严格对照 `game-presentation-spec.md` 第 1 节 6 大特征与第 6 节 10 条反网页表单红线（仅适用于阶段 C2/D；阶段 C1 灰盒原型豁免视觉美观阻断，但严格执行单屏零滚屏与教程交互闭环硬性要求）。
5. **⑤ 优化项（与阻断缺陷清晰分离）**：非阻断体验润色、操作提示强化、视觉层级微调等锦上添花建议，**不计入缺陷总数，不阻断验收**。

### 4.2 四级严重程度（`P0` – `P3`）判定矩阵

| 严重级别 | 裁定影响 | ① 规则遵从 | ② 页面功能与布局 | ③ 控制台/网络/日志 | ④ 美观度与桌游质感 | ⑤ 优化项 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| **P0（致命 / 一票否决）** | **`FAIL`**（强制阻断修复） | 数值算错、非法动作放行、回合/终局死锁、胜负误判、联机隐藏手牌或 `seatToken` 泄露 | 白屏崩溃、无法进退游戏、主交互完全失效、篡改包破坏已激活资源 | 任一未预期 `console.error`、`pageerror`、HTTP `5xx`、WS 异常断连、服务端 `ERROR`、日志/诊断包泄露敏感信息 | 触发任一反网页表单红线：残留平台顶栏/页脚、出现滚动条、`full-card` 卡面叠字重影、出现英文硬编码或商业名称 | — |
| **P1（主要缺陷）** | **`FAIL`**（强制阻断修复） | 非核心稀有触发分支漏算或提示文案与实际规则明显矛盾 | 整页出现滚动条或手牌/棋盘掉出单屏、玩家身份与当前操作方不清或公共牌库/弃牌堆归属混淆、按钮/牌面遮挡导致难点击、卡牌拖拽出牌缺失或落点经常失效、缺失独立详尽规则弹窗、**固定流程交互教程缺失/高亮错位/浮层遮挡目标/非目标锁定失效或步骤软锁死**、关键中文数值裁切不可读、热换包重置当前回合、残缺包裂图、刷新重连失败 | 未预期 `4xx` 导致正常流程受阻、诊断包导出失败或缺少 `clientSessionId`/`replay` | 棋盘核心舞台占比 `< 65%`、退化为纯表单按钮列表、卡牌操作无基础动效反馈、占位态信息不可辨认 | — |
| **P2（视觉/体验瑕疵）** | **`PASS_WITH_SUGGESTIONS`**（不阻断，需记录并排期） | — | 非关键辅助信息轻微错位但不遮挡操作与阅读 | 非阻断 `console.warn` 冗余输出（需评估去噪） | 配色对比度偏弱、留白失衡、动效略显生硬或偏慢、反馈不够醒目 | — |
| **P3（优化建议）** | **`PASS_WITH_SUGGESTIONS`**（不阻断，不计缺陷） | — | — | — | — | 快捷提示、微交互润色、音效/动效节奏建议、信息层级微调 |

### 4.3 最终裁定规则

- **`PASS`**：全部适用必测场景族（C2/D 为全部 7 大场景族；阶段 C1 按第 6 节须覆盖场景族 1–4 与第 7 场景族 `guided-tutorial`，豁免第 ④ 维桌面质感美观阻断）已执行且通过，日志与诊断包已核查，且 **`P0 = 0`、`P1 = 0`、`P2 = 0`、`P3 = 0`**。
- **`PASS_WITH_SUGGESTIONS`**：全部适用必测场景族（C2/D 为全部 7 大场景族；阶段 C1 按第 6 节须覆盖场景族 1–4 与第 7 场景族 `guided-tutorial`，豁免第 ④ 维桌面质感美观阻断）已执行且通过，日志与诊断包已核查，且 **`P0 = 0`、`P1 = 0`**，存在 `P2 >= 1` 或 `P3 >= 1`。
- **`FAIL`**：存在任意 **`P0 >= 1`** 或 **`P1 >= 1`**，或**任一适用必测场景族未完整执行**、或**未完成适用阶段的多视口审查与前后端日志核查**。

---

## 5. 标准实机验收报告模板（复制使用）

```markdown
# 实机可玩性验收报告：<gameId>

- **验收阶段**：阶段 C1 / 阶段 C2 / 阶段 D
- **测试通道**：`/browser`（已获当前会话显式授权） / 无头 Playwright
- **测试基准**：分支 `<branch>`（Commit `<sha>`）
- **时间窗（UTC）**：`<start-iso>` ~ `<end-iso>`
- **关联诊断上下文**：
  - `clientSessionId`: `<cs_...>`
  - `roomCode`（联机）: `<ROOM_CODE | N/A>`
  - `scenarioId`（快进）: `<scenarioId | natural>`
  - 诊断包路径：`<path/to/diagnostics-bundle.json>`
  - 日志聚合命令：`node scripts/collect-ai-logs.mjs --logs-dir <logsDir> --bundle <bundlePath> --since <duration> --format md`
- **最终裁定**：`PASS` / `PASS_WITH_SUGGESTIONS` / `FAIL`（P0: N, P1: N, P2: N, P3: N）

## 1. 七大必测场景族执行清单

| 场景族 ID | 使用剧本 / 操作路径 | 覆盖要点与条款 | 视口 / 截图证据 | 结论 |
| :--- | :--- | :--- | :--- | :--- |
| `full-playthrough` | `natural-full-game` | 完整开局至结算、重开与退回货架 | `<path>` | PASS / FAIL |
| `full-mechanics` | `all-cards-and-zones` 等 | 全阶段、全动作、直接操纵路径 | `<path>` | PASS / FAIL |
| `negative-boundaries` | 非法操作与边界触发 | 拦截提示、状态零污染 | `<path>` | PASS / FAIL |
| `seeded-fast-forward` | `?scenario=...` | `game-scenario-badge`、快进接管、Replay 校验 | `<path>` | PASS / FAIL |
| `assets-and-viewports` | 占位 / `artwork-only` / `full-card` / `partial50` / 篡改包 / 卸载 | 不断局热切、无叠字/裂图、`1280×720` & `1440×900` | `<path>` | PASS / FAIL |
| `multiplayer-and-recovery` | `/rooms` 建房选游、双人同步、刷新重连 | 隐藏手牌隔离、`seatToken` 重连、WS 稳定性 | `<path>` | PASS / FAIL |
| `guided-tutorial` | 点击「教程」从第 1 步至完成 + 非目标锁定测试 | 全流程引导、高亮零遮挡、拖拽与终局结算、迭代闭环 | `<path>` | PASS / FAIL |

## 2. 五维度审计结论

| 审查维度 | 核查对象与数据源 | 结论 | 关联问题 ID |
| :--- | :--- | :--- | :--- |
| ① 规则遵从 | 实机数值/状态、`verifyReplay` | PASS / FAIL | - |
| ② 页面功能与布局 | 平台壳、游戏舞台、热切换、重连、固定流程交互教程 | PASS / FAIL | - |
| ③ 控制台/网络/服务端日志 | Console、Network、`diagnostics-bundle.json`、`collect-ai-logs.mjs` | PASS / FAIL | - |
| ④ 美观度与桌游质感 | `1280×720` & `1440×900` 截图对照 6 特征 & 10 红线 | PASS / PASS_WITH_SUGGESTIONS / FAIL | - |
| ⑤ 优化项 | 体验改进建议（非阻断） | 记录 N 条 | - |

## 3. 问题与建议清单（P0 / P1 / P2 / P3）

| ID | 级别 | 所属维度 | 场景族 / 位置 | 现象与复现步骤 | 证据（截图 / 日志事件 / `requestId`） | 根因或改进建议 |
| :--- | :--- | :--- | :--- | :--- | :--- | :--- |
| BUG-01 | P0/P1/P2/P3 | ①–⑤ | ... | ... | ... | ... |

## 4. 控制台、网络与 `data/logs/` 核查摘要（含预期拦截标注）

- **Console 异常数**：未预期 `0` 条（预期测试注入：`<说明>`）
- **Network 非 2xx 响应**：未预期 `0` 条；预期拦截列表：
  - `POST /api/local-packs/<gameId>/import`（若直接调用服务端导入接口进行篡改 `.tgp` 负面测试）→ `400`（预期拦截，原激活包完好；注：常规 UI 上传流程由前端预校验直接拦截并展示 `am-error-banner`，不会发出该网络请求）
- **`collect-ai-logs.mjs` 摘要**：服务端 `ERROR: 0`、客户端未预期 `error: 0`、脱敏核验通过、无隐藏手牌或 `seatToken` 泄露。
```

---

## 6. M2 流水线阶段衔接与缺陷回流

- **阶段 C1（审批门 #2 前）**：针对 `/prototype/:gameId` 执行场景族 1–4 与第 7 场景族 `guided-tutorial`（全流程固定脚本交互式教程闭环）、`1280×720` 与 `1440×900` 单屏零滚动校验、Console/Network/`data/logs/` 核查与第 5 节报告；灰盒原型豁免第 ④ 维桌面质感美观项，但**严格执行 P0 规则、单屏零滚动、日志零报错与 `/browser` 教程交互发现缺陷即刻迭代修复直至闭环**。
- **阶段 C2（发布门与审批门 #3 前）**：无头 Playwright 全链路门禁与（获用户显式授权的）`/browser` 实机验收共同依据本规范裁定；若判定 `FAIL`，由流水线提取归一化 `failureHash` 回流修复（受 `ai-workflow-spec.md` 第 4 节“最多 5 轮 / 连续 2 轮无收敛熔断”控制）。
- **阶段 D（实机试玩缺陷回流）**：
  1. 试玩或自托管发现问题时，点击游戏内「导出诊断包」（`export-diagnostics-btn`）保存 `diagnostics-bundle.json`；
  2. 开发者或 AI 运行 `node scripts/collect-ai-logs.mjs --logs-dir data/logs --bundle diagnostics-bundle.json --format md`，自动凭 `clientSessionId`、`roomCode` 与 `replay` 聚合前后端同一会话脱敏上下文定位根因；
  3. 先将复现路径固化为最小失败回归单测或 `PlaytestScenario`（RED），修复后复跑全量自动化门禁并依据本规范复核 GREEN。
