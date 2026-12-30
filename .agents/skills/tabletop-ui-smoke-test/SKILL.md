---
name: tabletop-ui-smoke-test
description: 流水线阶段 C2/D 自动启用（遵循 AGENTS.md 与 ai-workflow-spec.md §1.2）。指导阶段 C2 实现 1B 全视口游戏应用（含交互教程承接）、Playwright 七场景族截图、原生多模态视觉评审、run-gate 门禁与阶段 D 缺陷回流。
---

# 阶段 C2 / 阶段 D：1B 全视口应用、Playwright 与视觉验收（项目 Skill）

> **治理与安全铁律**：
> 1. 遵循 `AGENTS.md` 与 [ai-workflow-spec.md](../../../docs/standards/ai-workflow-spec.md) §1.2，本 Skill 在流水线阶段 C2/D **由工作流自动启用**；按审批门 #1 选定的渲染栈按需读取本仓 `.agents/skills/` 中的工作区领域 Skill（`pixijs-rendering` / `phaser-core` / `threejs-*` + `game-feel` / `game-ui-ux` / `input-systems` / `camera-systems` / `performance-optimization` / `audio-design` / `shader-programming`，零全局依赖），但须严格服从 `mountApp()` 与 1A/1B 规范。
> 2. 需启动 `/browser` 实机复核时，**必须另获用户显式授权**后方可启用 [browser-playtest](../browser-playtest/SKILL.md)。
> 3. 严禁未过 Gate #2 写入 `app/`、严禁篡改 `.pipeline-state.json` 或伪造 `visual-review.json` 截图哈希。

## 核心依据

- 表现与 E2E 规范：[game-presentation-spec.md](../../../docs/standards/game-presentation-spec.md)、[browser-playtest-spec.md](../../../docs/standards/browser-playtest-spec.md)
- 子域与并发模板：[games/AGENTS.md](../../../games/AGENTS.md)、[phase_b_c_parallel_build.py](../../../pipeline/antigravity/workflows/phase_b_c_parallel_build.py)
- 视觉评审 Schema：[visual-review-schema.md](./references/visual-review-schema.md)

---

## 执行步骤

### Step 1：核验审批锁 #2、生成 C2 脚手架与双端注册
- [ ] 运行状态命令确认 `canEditAppSrc === true`（Gate #1 + Gate #2 有效且 `halted === false`），并生成 `assets/`（如尚未生成）与 `app/` 标准子包配置：
  ```bash
  uv run --project pipeline/cli tgf-pipeline status --game <game-id>
  uv run --project pipeline/cli tgf-pipeline scaffold-game --game <game-id> --layer assets
  uv run --project pipeline/cli tgf-pipeline scaffold-game --game <game-id> --layer app
  ```
- [ ] **双端接入按合规档位区分**：
  - `private-mod`（私有游戏 Monorepo）：无需改动公开平台仓的 `packages/portal` 或 `packages/server`；完成后通过 `tgf-pipeline --repo-root . pack-mod --game <game-id> --version <semver>` 打包产出完整 `.tgm`（含 `app.mjs`、`preview.mjs`、`rules.mjs`、`slots.json`），导入货架热升级 C1 原型并自动延续原有 `.tgp` 绑定；
  - `public-1a`（公开平台仓基准样板）：在 `packages/portal/package.json` 补齐 `@game/<game-id>-app`、在 `packages/server/package.json` 添加 `@game/<game-id>-rules` 并运行 `CI=true pnpm install --offline --no-frozen-lockfile`，同时在 `packages/server/src/registry.ts` 与 `packages/portal/src/game-registry.ts` 补全注册。

### Step 2：实现 1B 全视口正式应用（`games/<game-id>/app/src/`）
- [ ] 采用阶段 A 批准的 `renderingStack`（框架自由）导出 `mount<Game>App(container, ctx): MountedHandle`，单文件 `≤ 500` 物理行，严禁导入 `node:fs`、`rules/kb/**` 或静态图片/模型。
- [ ] 严格满足 [game-presentation-spec.md](../../../docs/standards/game-presentation-spec.md) §1–§5：
  - `100vw × 100vh` 单屏锁定全视口（零整页滚动条，通过局部缩放、单行重叠扇形手牌与弹窗检视次级面板适配多人数与复杂牌面），舞台占比 `>= 65%`，清晰三层分区（顶部多人对手带 / 中部全体共享公共桌面 / 底部强阵营色个人区），角落悬浮辅助入口（返回货架、**独立详尽规则弹窗** `open-rules-modal-btn`、**固定流程交互式教程** `open-tutorial-btn`、资源管理、诊断导出）；
  - 空间化桌面与直接操纵（**卡牌类游戏必须以指针拖拽出牌为主＋点选兜底**，配合骰盘/缩放等）+ **完整卡牌/桌面动效体系**（摸牌飞行、手牌抬起、拖拽微倾、落位弹入、弃牌流转、奖励金光与终局结算演出，非阻塞且尊重 `prefers-reduced-motion`）+ 极薄透明语义交互层（`aria-label`、`data-testid`）；
  - 全简体中文（`zh-CN`），支持 `artwork-only` 与 `full-card`（主卡面零叠字，信息保留于详情抽屉与 `aria-label`）及残缺包无缝回退；
  - `handle.update(nextCtx)` 原地热刷新包与房码，严禁重置对局或断开 WS；接入 `?scenario=` 与 `export-diagnostics-btn`。
- [ ] 若交互模块 `>= 5` 或实体 `>= 30`，**应优先**用 `run_workflow` 执行 [phase_b_c_parallel_build.py](../../../pipeline/antigravity/workflows/phase_b_c_parallel_build.py)（`stage="C2"`，传入与 Worktree 一致的 `Cwd` 与 `repo_root`）分片并行并由只读 Verifier 复核。

### Step 3：Playwright 全链路与 4 张必采截图
- [ ] 编写 `tests/e2e/<game-id>.spec.ts`（与 C1 的 `<game-id>-prototype.spec.ts` 独立隔离）覆盖 7 大场景族（含 `guided-tutorial` 全流程教程闭环），并输出 4 张截图至 `data/pipeline/<game-id>/screenshots/`：
  `placeholder-1280x720.png`、`artwork-only.png`、`full-card.png`、`viewport-1440x900.png`。

### Step 4：原生多模态视觉评审闭环
- [ ] 生成任务清单并用 `read_file` 逐张审阅真实 PNG 截图，对照 [visual-review-schema.md](./references/visual-review-schema.md) 编写 `data/pipeline/<game-id>/visual-review.json`（完整核查 `V1`–`V8` 与 `F1`–`F6`）：
  ```bash
  uv run --project pipeline/cli tgf-pipeline prepare-visual-review --game <game-id> --screenshots-dir data/pipeline/<game-id>/screenshots
  uv run --project pipeline/cli tgf-pipeline validate-visual-review --game <game-id> --require-tag placeholder-1280x720 --require-tag artwork-only --require-tag full-card --require-tag viewport-1440x900
  ```

### Step 5：阶段 C2 门禁、Gate #3 移交与阶段 D 回流
- [ ] 执行总门禁（`build`、`typecheck`、`eslint`、`vitest`、`playwright`、`check-copyright` 与 `validate-visual-review`）：
  ```bash
  uv run --project pipeline/cli tgf-pipeline run-gate --game <game-id> --stage C2
  ```
- [ ] 若为 `private-mod` 私有仓，门禁绿灯后执行一键打包校验并产出完整 `.tgm`（默认写入已忽略的 `data/mods/`）：
  ```bash
  uv run --project <platform>/pipeline/cli tgf-pipeline --repo-root . pack-mod --game <game-id> --version 0.2.0
  ```
- [ ] 若 `halted: true`，立即停步呈报 `circuit-breaker-report.md`；门禁绿灯且清理全部测试进程后，先在独立 Worktree 完成阶段 C2 里程碑提交（`game(<uuid8>): deliver phase-c2 1b app and mock packs (refs #<N>)`）、勾选主 Issue 进度并将阶段 C2/D 状态标为待人工审批，再移交人工审批门 #3（提供本机 `http://127.0.0.1:3001/games/<game-id>` 入口；获显式授权时联动 [browser-playtest](../browser-playtest/SKILL.md) 复核并执行 `approve-gate3`）。
- [ ] 阶段 D 收到故障包时运行 `ingest-bug-replay --game <game-id> --bundle <path>` 固化回归用例后跑 `run-gate --stage D` 并提交回归修复里程碑（`fix(<uuid8>): ...`）；待人工批准审批门 #3 后，工作流可自主推送非 `main` 分支、创建并合并 PR（`Closes #<N>`）、关闭关联主/子 Issue、快进同步 `main`、清理 Worktree/分支并运行 `tgf-pipeline check-closure --check-github --expect-closed-issue <N>` 验签零残留。
