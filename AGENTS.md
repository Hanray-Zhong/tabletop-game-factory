# Tabletop Game Factory — 根宪章

Web 电子桌游自动化生产平台与单源聚合站（Monorepo），前瞻兼容 2D/3D 立体舞台与框架无关架构。所有 Agent 在本仓库工作时必须遵守以下核心红线与渐进式上下文约定。

## 1. 核心架构红线

1. **严格三层与框架解耦**：每款游戏拆分为 `games/<game-id>/rules/`（纯 TS 确定性规则引擎，零 React/DOM/资产包依赖）、`assets/`（13 类 2D/3D `slots.json` 与程序化占位）与 `prototype/` / `app/`（只读调用引擎，通过 `mount()` `{ update, unmount }` 接入 1B 全视口舞台，禁止导入 `fs`、`rules/kb/**` 或静态图片/模型）。
2. **1A 去主题化与双轨合规**：本公开平台仓永久执行 `public-1a`（严禁商业桌游/平台名、官方图/模型/PDF 与原书原句），仅保留底座与基准样板；独立私有游戏仓可选 `private-mod`（允许正式中文译名与贴合主题占位，仍硬拦截官方二进制媒体），通过 `.tgm` Mod 包与 `.tgp` 资源包运行期装配；默认界面与规则统一简体中文（`zh-CN`）。
3. **私有文件、前置 Issue、Worktree 与零残留收口铁律**：`inputs/`、`data/`、`.worktrees/`、`*.local.*`、`*.sqlite` 永禁 `git add`；**任务启动前必先建 1A 脱敏 Issue，所有修改一律在 `.worktrees/<slug>` 开发并按阶段里程碑提交，验收后须同步收口 Worktree/分支/PR/Issue 并过 `check-closure`（有残留即未完成），主工作区保持干净 `main`**。
4. **单文件 ≤ 500 物理行**：手工维护源码（`packages/*/src/**`、`games/*/*/src/**`、`scripts/**`、`*.mjs` hooks）不得超过 500 行，超限按职责高内聚拆分；测试、`.md` 文档与数据/配置/锁文件豁免。

## 2. 五阶段流水线与三人工审批门

- **阶段 A**：多源规则与全品类槽位解析，生成中性 `clauses.json`、`slots.json`、`ambiguities.json` 与渲染框架选型建议 → **人工审批门 #1**。
- **阶段 B**：生成 `rules/engine/` 与全条款测试 + 千局 Fuzz + 版权查重闭环（`pipeline/cli/` 强控状态机、审批锁与最多 5 轮 / 连续 2 轮无收敛熔断）。
- **阶段 C1**：生成**空间灰盒原型** `games/<id>/prototype/`（`/prototype/:gameId`，单屏零滚动、内置交互教程，含 Playwright 截图、多模态自审、教程 `/browser` 闭环与独立 Verifier 复核）→ **人工审批门 #2**。
- **阶段 C2**：生成 1B 独立全视口 `app/`（承接交互教程）、占位与合成包，接入 S2 本机目录资源与 `packages/server` 联机，过 Playwright 与视觉验收 → **人工审批门 #3**。
- **阶段 D**：实机试玩或加载本机目录 `.tgp` 包；导出 `bug-replay.json` / `diagnostics-bundle.json` 并聚合 `data/logs/` 回流闭环修复。

## 3. 正式规范与渐进式上下文

- **平台四大正式规范**：
  - `docs/standards/ai-workflow-spec.md` — AI 开发纪律、五阶段流水线、审批锁与熔断规范
  - `docs/standards/game-presentation-spec.md` — 1B 全视口电子桌游表现、框架自由与反网页表单清单
  - `docs/standards/browser-playtest-spec.md` — `/browser` 7 场景实机验收（含 `guided-tutorial` 教程闭环）、5 维度 P0–P3 红线与日志核查
  - `docs/standards/git-and-issue-workflow.md` — 全量 Worktree 开发、Issue/PR 模板与发布规范
- **按域加载子目录 `AGENTS.md`**（每份 ≤ 80 行，自动向上继承）：
  - `packages/core/AGENTS.md` — 引擎契约、Seeded PRNG、多活跃玩家、Bot、Replay 与千局 Fuzz
  - `packages/asset-kit/AGENTS.md` — 零 React 根入口、13 类 2D/3D `.tgp`/`.tgm`、OPFS 存储与 `mount()` 契约
  - `packages/asset-manager/AGENTS.md` — `zh-CN` 工作台、S2 本机目录、2D 裁切/3D 原字节与 `mountSlotPreview`
  - `packages/portal/AGENTS.md` — 游戏货架、统一房间大厅、账号登录与 `/games/:gameId` 1B 全视口接管
  - `packages/server/AGENTS.md` — `node:sqlite` 账号、回环 S2 本地目录 API、房间选游与 `seatToken` 重连
  - `games/AGENTS.md` — 单款桌游四子目录规范、条款覆盖矩阵与 1B 全视口表现基线
  - `pipeline/AGENTS.md` — Python `uv` CLI 状态机、双轨合规、`list-mod-repos`/`--mod-repo` 双向跨仓发现与 `pack-mod`
- **按需 Rules & 分层自治策略（项目级覆盖个人全局默认）**：`.agents/rules/` 采用 `trigger: model_decision` 按需加载；本仓 5 个流水线内部 Skill、`ai-workflow-spec.md` §1.2 白名单全局 Skill（13 Web/桌游 + 7 工程/编排，若已安装）、独立 Worktree 里程碑 `git commit`、1A 脱敏 Issue/子 Issue 全生命周期管理（建单/更新/关单），以及全量门禁、独立审阅与适用审批门（Gate #1/#2/#3）通过后的非 `main` 分支推送与 PR 创建/合并，均由工作流自主执行；**仅 3 道人工审批门、Git Tag / Release 发布、破坏性 Git（强推/直推 `main`/`reset --hard`）、`/browser`（含 `browser-playtest`）、`/swarm`、阶段 A 联网查询及其他非白名单全局 Skill 维持严格人工授权/禁止**。
- **确定性 Hooks（`.agents/hooks.json`）**：`write-guard`、`pipeline-gate-guard`（双审批锁/熔断阻断/禁改 `.pipeline-state.json`）、`git-guard` 与 `stop-process-guard`。
- **运行期诊断与日志**：脱敏 JSONL 写入 `data/logs/`（严禁入库）；排障时用 `node scripts/collect-ai-logs.mjs --bundle <path>` 关联前后端日志与 Replay。

## 4. 标准验证命令

```bash
pnpm typecheck   # 全仓 TypeScript 类型检查
pnpm lint        # ESLint 三层边界与静态检查
pnpm test        # Vitest 架构与包/游戏单元测试
pnpm build       # 全仓 Workspace 构建
pnpm verify:m1   # M1/M1.1/M1.2 端到端集成验收门禁
pnpm verify:m2   # M2.1 Python CLI、跨语言哈希与 Hook 离线验收门禁
```
