# Tabletop Game Factory — 根宪章

Web 电子桌游自动化生产平台与单源聚合站（Monorepo），兼容 2D/3D 立体舞台与框架无关架构。所有 Agent 在本仓库工作时须遵守以下红线与渐进式上下文约定。

## 0. 新会话意图分诊与人机分工（项目级高于个人全局默认）

1. **纯问答 / 方案咨询**：直接简明回答，**禁止**强行建 Issue、建 Worktree、执行 CLI 或套用全局 `brainstorming`。
2. **新游戏 / 续跑 / 迭代**：自动启用入口总控 `.agents/skills/tabletop-game-orchestrator/SKILL.md` 及 6 个阶段 Skill，自主探测 `list-mod-repos`、`.pipeline-state.json` 与 `.worktrees/` 后按流水线推进。
3. **口头确认即放行**：仅 4 处人工触点（阶段 0 完工审批 + 审批门 #1/#2/#3）需用户自然语言拍板，由 AI 代跑对应 `tgf-pipeline` 签核 CLI，**绝不要求用户手敲命令**。
4. **文档防漂移底线**：改动 Skill、Hook、Workflow、CLI/脚本或规范后，必须对照 `docs/standards/git-and-issue-workflow.md` §4.5 同步受影响文档并过 `pnpm check:docs`。

## 1. 核心架构红线

1. **三层解耦**：`games/<id>/rules/`（纯 TS 确定性规则引擎，零 React/DOM/资产依赖）、`assets/`（13 类 2D/3D `slots.json` 与占位）与 `prototype/` / `app/`（只读调引擎，经 `mount()` 返回 `{ update, unmount }` 接入 1B 全视口，禁导 `fs`、`rules/kb/**` 或静态媒体）。
2. **1A 去主题与双轨合规**：公开平台仓永久执行 `public-1a`（严禁商业桌游/平台名、官方图/模型/PDF 与原书原句）；独立私有游戏仓可选 `private-mod`（允许正式中文名与主题占位，仍硬拦官方二进制媒体），通过 `.tgm`/`.tgp` 运行期装配；默认简体中文（`zh-CN`）。
3. **私有隔离、前置 Issue、Worktree 与零残留收口**：`inputs/`、`data/`、`.worktrees/`、`*.local.*`、`*.sqlite` 永禁 `git add`；**动手改代码前必先建 1A 脱敏 Issue，一律在 `.worktrees/<slug>` 开发并按里程碑提交，验收后同步清理 Worktree/分支/PR/Issue 并过 `check-closure`，主工作区保持干净 `main`**。
4. **单文件 ≤ 500 物理行**：手工源码（`packages/*/src/**`、`games/*/*/src/**`、`scripts/**`、`*.mjs` hooks、`pipeline/cli/src/**`）不得超 500 行，按职责高内聚拆分；测试、`.md` 与数据/配置/锁文件豁免。

## 2. 流水线阶段（阶段 0 + 五阶段）与三审批门

- **阶段 0（原始资源采集）**：未限定范围时按默认全范围+自动文档分类+关闭联网直通切卡物化、完整性核验、术语草案与全页图文双轨对照+AI多模态复审（剧情书默认隔离、按需开关同管线），完工后移交人工审批锁词并过 `intake-validate`，由 `intake-manifest.json` 桥接阶段 A。
- **阶段 A**：多源规则与槽位解析，生成 `clauses.json`、`slots.json`、`ambiguities.json` 与渲染选型建议 → **审批门 #1**。
- **阶段 B**：生成 `rules/` 与全条款测试 + 千局 Fuzz + 版权查重（`pipeline/cli/` 强控状态机、审批锁与 5 轮 / 连续 2 轮同错熔断）。
- **阶段 C1**：生成单屏零滚动**空间灰盒原型** `prototype/`（`/prototype/:gameId`，含固定流程交互教程、Playwright 截图、多模态自审与独立 Verifier 复核）→ **审批门 #2**。
- **阶段 C2**：生成 1B 全视口 `app/`（承接交互教程）、占位与合成包，接入 S2 目录与联机，过 Playwright 与视觉验收 → **审批门 #3**。
- **阶段 D**：实机试玩或加载 `.tgp`；导出 `bug-replay.json` / `diagnostics-bundle.json` 并聚合 `data/logs/` 回流修复。

## 3. 正式规范与渐进式上下文

- **四大正式规范**：`docs/standards/ai-workflow-spec.md`、`game-presentation-spec.md`、`browser-playtest-spec.md`、`git-and-issue-workflow.md`；人类对话速查：[docs/guides/quickstart-dialogue.md](docs/guides/quickstart-dialogue.md)。
- **子目录 `AGENTS.md`**（≤ 80 行，向上继承）：`packages/{core,asset-kit,asset-manager,portal,server}/AGENTS.md`、`games/AGENTS.md`、`pipeline/AGENTS.md`。
- **分层自治**：`.agents/rules/` 按 `model_decision` 加载；本仓 **7 个自动启用流水线 Skill**（`tabletop-game-orchestrator` + 阶段 0~D 6 项）、**18 个工作区 Web/桌游领域 Skill**（`.agents/skills/`，零全局依赖）、`ai-workflow-spec.md` §1.2 白名单全局工程 Skill（7 项）、Worktree 提交、1A 脱敏 Issue/子 Issue 与门禁/审阅/审批门通过后的非 `main` 推送和 PR 合并均由工作流自主执行；**仅 4 处人工触点、Tag/Release、破坏性 Git（强推/直推 `main`/`reset --hard`）、`/browser`（含 `browser-playtest`）、`/swarm`、阶段 0/A 联网查询及非白名单全局 Skill 维持人工授权/禁止**。
- **确定性 Hooks（`.agents/hooks.json`）**：`write-guard`、`pipeline-gate-guard`、`git-guard`、`stop-process-guard`。
- **运行期日志**：脱敏 JSONL 写 `data/logs/`（禁入库）；排障用 `node scripts/collect-ai-logs.mjs --bundle <path>`。

## 4. 标准验证命令

```bash
pnpm check:docs  # 确定性文档防漂移与链接一致性门禁
pnpm typecheck   # 全仓 TypeScript 类型检查
pnpm lint        # ESLint 三层边界与静态检查
pnpm test        # Vitest 架构与包/游戏单元测试
pnpm build       # 全仓 Workspace 构建
pnpm verify:m1   # M1/M1.1/M1.2 端到端集成验收门禁
pnpm verify:m2   # M2 全量门禁（含 Python CLI、doc-sync、Hook 与 verify:m1）
```
