---
name: tabletop-interactive-prototype
description: 流水线阶段 C1 自动启用（遵循 AGENTS.md 与 ai-workflow-spec.md §1.2）。指导阶段 C1 构建挂载于 /prototype/:gameId 的空间灰盒桌游原型与固定流程交互式教程、执行 Playwright 多态截图、/browser 教程交互闭环检查与独立多模态视觉复审、完成里程碑提交，并移交人工审批门 #2。
---

# 阶段 C1：空间灰盒桌游原型与审批门 #2 移交（项目 Skill）

> **治理与安全铁律**：
> 1. 遵循 `AGENTS.md` 与 [ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §1.2，本 Skill 在流水线阶段 C1 **由工作流自动启用**；设计单屏空间布局、拖拽交互与反馈手感时，按需读取本仓 `.agents/skills/` 中的工作区领域 Skill（`game-ui-ux`、`game-feel`、`input-systems`，零全局依赖），但须严格服从本仓三层边界与 1A/双轨规范。
> 2. 阶段 C1 虽无需正式美术插画与特效，但**必须是可直观游玩的空间灰盒桌游桌面（Spatial Greybox Tabletop）**，**严禁退化为白底纯文本表单、无样式裸按钮或暴露内部实例 ID**；**严禁在 `prototype/` 中私写规则裁决逻辑**，且**严禁自行签核审批门 #2**。
> 3. 若需使用 `/browser` 进行实机点玩，必须额外获得用户在当前会话的显式授权。

## 核心依据

- 子域、表现与三层边界：[games/AGENTS.md](../../../games/AGENTS.md)、[game-presentation-spec.md](../../../docs/standards/game-presentation-spec.md) §1、[three-layer-boundaries.md](../../../.agents/rules/three-layer-boundaries.md)
- 流水线、并发与验收：[ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §3、[phase_b_c_parallel_build.py](../../../pipeline/antigravity/workflows/phase_b_c_parallel_build.py)、[browser-playtest-spec.md](../../../docs/standards/browser-playtest-spec.md) §6

---

## 执行步骤

### Step 1：前置状态核查、原型脚手架与 Portal 接入
- [ ] 运行状态命令确认 Gate #1 有效且 `halted === false`，生成 `prototype/` 与 `assets/`（自动含最小可编译 `src/index.ts` 与 `tests/slots.test.ts`）子包骨架：
  ```bash
  uv run --project pipeline/cli tgf-pipeline status --game <game-id>
  uv run --project pipeline/cli tgf-pipeline scaffold-game --game <game-id> --layer prototype
  uv run --project pipeline/cli tgf-pipeline scaffold-game --game <game-id> --layer assets
  ```
- [ ] **接入方式按合规档位区分**：
  - `private-mod`（私有游戏 Monorepo）：无需改动公开仓 `packages/portal/src/game-registry.ts`；在阶段 C1 完成后执行 `tgf-pipeline --repo-root . pack-mod --game <game-id> --prototype-only` 产出仅原型 `.tgm`（默认输出至 `data/mods/`），通过平台货架「导入游戏 Mod（`.tgm`）」动态挂载验收；
  - `public-1a`（公开平台仓基准样板）：在 `packages/portal/package.json` 添加 `@game/<game-id>-{rules,assets,prototype}` 依赖并运行 `CI=true pnpm install --offline --no-frozen-lockfile`，在 `packages/portal/src/game-registry.ts` 注册 C1 仅原型条目（**严禁**提前编写被 Gate #2 锁定的 `app/`）。
- [ ] 核对禁止在 `prototype/` 中导入 `node:fs`、`rules/kb/**` 或静态图片/模型文件。

### Step 2：实现空间灰盒桌游原型（`games/<game-id>/prototype/src/`）
- [ ] 导出入口 `mount<Game>Prototype(container, ctx): MountedHandle`（`{ update, unmount }`），接入路由 `/prototype/:gameId`，全部手工源码文件 `≤ 500` 物理行；交互模块 `>= 5` 或实体 `>= 30` 时优先调用 `run_workflow` 执行 [phase_b_c_parallel_build.py](../../../pipeline/antigravity/workflows/phase_b_c_parallel_build.py)（`stage="C1"`）。
- [ ] 遵循简体中文（`zh-CN`）**空间灰盒桌游原型基线**（严禁表单化退化）：
  - **零规则复写**：全部合法动作、同色/奖励判定、状态推进与错误提示只读调用 `rules/`；
  - **单屏锁定与三层清晰空间分区（零页面滚动条）**：必须占满挂载容器 `100% × 100%` 且 `overflow: hidden`（在 `1280×720` 与 `1440×900` 均严禁出现整页垂直/水平滚动条）；清晰拆分为「顶部 2–5+ 人单行等宽对手带（点击以弹窗查看对手阵地）」「中部显式标注“全体共享”的公共桌面（叠放公共牌库、单行防折行公共陈列区、公共弃牌堆）」「底部强阵营色标识的个人阵营区（醒目标明当前操控席位与行动方、内置阵地缩放与放大全览弹窗 + 单行重叠扇形手牌，悬停抬起置顶）」；
  - **实体卡牌、拖拽出牌与核心卡牌动效**：卡牌清晰呈现名称、费用、色系/符号徽记、区段分隔与简明中文效果，**严禁向玩家界面暴露内部实例 ID（如 `c-*`）**；卡牌类游戏须以**指针拖拽出牌（起手跟手预览 → 合法槽位脉动高亮 → 拖入吸附松手落位 / 拖出回弹）**为主交互路径并保留**点选 → 点击槽位**兜底；配齐摸牌入场、悬停抬起、落位弹入、奖励高亮与关键触发提示等非阻塞动效；显式声明按钮边框/底色与键盘焦点环（防止 Portal Tailwind Preflight 吞边）；
  - **独立详尽规则弹窗与浮层调试抽屉分离**：顶栏常驻独立的 **「规则书」** 按钮（`data-testid="open-rules-modal-btn"`），点击打开分栏/可检索的**详尽规则弹窗**（覆盖玩法开局、回合出牌、终局计分、全实体图鉴与 FAQ，数据由 `rules/` 导出，严禁直接导入 `rules/kb/**`）；单机 Bot、视角切换、人数设置、行动日志（对私有手牌/暗置牌脱敏）、`?scenario=` 快进（`data-testid="game-scenario-badge"`）及 `data-testid="export-diagnostics-btn"` 导出 `ReplaySnapshot`/`DiagnosticsBundle`，收纳于精简顶栏与**浮层/弹窗式「调试工具」面板**（打开绝不撑高页面）；
  - **同步内置固定流程交互式教程（Guided Interactive Tutorial）**：在 `rules/` 导出纯 TS 确定性教程脚本（固定种子、全流程步骤与允许动作校验器，经单测逐步骤通过引擎校验），并在 `prototype/` 顶栏常驻 **「🎓 教程」** 按钮（`data-testid="open-tutorial-btn"`）；教程严格锁定每步仅放行当前目标操作（拖拽步兼容对应源牌→目标槽位拖拽与点选兜底，非目标操作拦截并给出中文提示），通过精准高亮光圈与智能避让不遮挡的浮层教学卡（`data-testid="tutorial-coachmark"`）覆盖开局布置、摸牌、拖拽出牌/附着、奖励结算、检视对手弹窗、查阅规则书到终局触发与计分的完整流程，退出教程无损恢复正常对局。

### Step 3：原型与教程单测、Playwright 冒烟、多态实机截图与 `/browser` 教程闭环
- [ ] 编写单元测试（`rules/tests/` + `games/<game-id>/prototype/tests/`）：覆盖挂载/卸载、兜底中文文案零 key 泄漏、视角切换隐私隔离、`?scenario=` 快进、Replay 校验，以及**教程全步骤引擎确定性推进、非目标操作锁定与退出恢复**。
- [ ] 编写 `tests/e2e/<game-id>-prototype.spec.ts`（`public-1a` 平台仓）或 `games/<game-id>/prototype/scripts/verify-c1-e2e.mjs`（`private-mod` 私有仓定制 E2E，接受 `--repo-root`/`--game`/`--platform-root` 参数；未提供时 `run-gate --stage C1` 自动回退至平台通用 `scripts/verify-mod-c1-e2e.mjs`），覆盖场景族 1–4 与第 7 场景族 `guided-tutorial` 且日志零报错，并**强制输出 4+ 张 Chromium `1440×900` / `1280×720` 实机截图**至 `data/pipeline/<game-id>/c1-screenshots/`。
- [ ] **教程交互 `/browser` 实机检查与证据绑定（若当前会话已授权 `/browser` 则强制执行；未获授权时在移交审批门 #2 前显式提示用户授权）**：启动本机服务并调用 `/browser` 逐步骤实机走通 `guided-tutorial`（含真实鼠标拖拽、高亮对齐、非遮挡、非目标点击锁定与双视口零滚屏），对发现的缺陷通过 `run_workflow(phase_b_c_parallel_build.py, mode="iterate")` 闭环修复后，产出 `data/pipeline/<game-id>/c1-browser-playtest.json` 并运行 `tgf-pipeline validate-browser-playtest --game <game-id> --stage C1` 验签实时 `prototypeHash` 与截图 SHA-256。

### Step 4：阶段 C1 门禁 + 多模态截图自审 + 独立只读 Verifier 复核
- [ ] 执行阶段 C1 确定性门禁（`prototype-build`、`typecheck`、`eslint`、`vitest`、共享 `portal` 校验、`c1-playwright` 或 `private-mod` 自动 `c1-pack-mod` + `c1-mod-e2e` + `c1-screenshots`、`check-copyright`）：
  ```bash
  uv run --project pipeline/cli tgf-pipeline run-gate --game <game-id> --stage C1
  ```
- [ ] 若触发熔断（`halted: true`），**立即停止修改**并向用户呈报 `data/pipeline/<game-id>/circuit-breaker-report.md`。
- [ ] **强制多模态看图自审 + 独立只读 Verifier 终审**：使用 `read_file` 逐张检视 `data/pipeline/<game-id>/c1-screenshots/*.png`（并派发独立只读 `research` Verifier 同步审码与逐张看图），确认无白边、无吞边按钮、无裁切溢出、无误导性高亮、终局分项算术严格可加总，直至 Verifier 返回 **`PASS`**。

### Step 5：Worktree 里程碑提交、更新追踪 Issue 与移交人工审批门 #2
- [ ] 在独立 Worktree 显式暂存阶段 C1 文件并提交里程碑：`game(<uuid8>): build phase-c1 spatial greybox prototype (refs #<N>)`，同步更新主 Issue 进度并将阶段 C1 子 Issue 标为 `status:needs-human`。
- [ ] 若为 `private-mod` 私有仓，打包产出 C1 仅原型 `.tgm` 并附于预审说明（`data/mods/<game-id>-v*.tgm`，严禁 `git add`）：
  ```bash
  uv run --project <platform>/pipeline/cli tgf-pipeline --repo-root . pack-mod --game <game-id> --prototype-only
  ```
- [ ] 里程碑提交后执行 `tgf-pipeline check-closure --allow-worktree .worktrees/<slug> --allow-branch <branch>` 确认除当前待审分支外无其他脏文件或陈旧残留；**立即停止**，将验证后的多态截图嵌入预审报告并给出本机试玩入口（默认端口 **`http://127.0.0.1:3001/prototype/<game-id>`**），等待人工验收后执行：
  ```bash
  uv run --project pipeline/cli tgf-pipeline approve-gate2 --game <game-id> --require-browser-playtest
  ```
