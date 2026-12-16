# Tabletop Game Factory — 根宪章

Web 2D 桌游自动化生产平台与单源聚合站（Monorepo）。所有 Agent 在本仓库工作时必须遵守以下核心红线与渐进式上下文约定。

## 1. 核心架构红线

1. **严格三层解耦**：每款游戏拆分为 `games/<game-id>/rules/`（纯 TS 确定性规则引擎，零 React/DOM/资产包依赖）、`assets/`（`slots.json` 与程序化占位）与 `prototype/` / `app/`（仅只读调用引擎，禁止导入 `fs`、`rules/kb/**` 或静态图片）。
2. **1A 严格去主题化与零版权风险**：仓库源码、JSON 契约与构建产物严禁包含任何官方图片、音频、PDF、商标、原版卡名/派系名或原书原句。规则与槽位一律使用中性代号与模板键（如 `{{CARD_014}}`），图片与文案必须分别走 `AssetResolver` 与 `StringResolver`。
3. **私有文件零入库**：`inputs/`、`*.local.*`、`*.sqlite` 严格保留在 `.gitignore` 内；禁止在 `games/` 或 `packages/` 源码中引用，禁止 `git add` 暂存。
4. **单文件 ≤ 500 物理行**：手工维护源码（`packages/*/src/**`、`games/*/*/src/**`、`scripts/**`、`*.mjs` hooks）不得超过 500 行，超限按职责高内聚拆分；测试（`tests/**`、`*.test.*`、`*.spec.*`）、文档（`.md`）与配置/数据（`.json`、`.yaml`、`pnpm-lock.yaml`）豁免。

## 2. 五阶段流水线与三人工审批门

- **阶段 A**：多源规则与全品类槽位解析，生成中性 `clauses.json`、`slots.json`、`ambiguities.json` → **人工审批门 #1**（拍板歧义、补录缺失配件、确认去主题映射）。
- **阶段 B**：生成 `rules/engine/` 与全条款测试 + 千局 Fuzz + 版权查重闭环（`pipeline/cli/` 强控状态机、审批锁与最多 5 轮 / 连续 2 轮无收敛熔断）。
- **阶段 C1**：生成灰盒交互原型 `games/<id>/prototype/`（挂载 `/prototype/:gameId`）→ **人工审批门 #2**（实操审核操作流与信息布局）。
- **阶段 C2**：生成正式 `app/`、占位与合成测试包，接入 `/asset-manager` 与 `packages/server` 联机，过 Playwright 冒烟与视觉验收 → **人工审批门 #3**（最终实机测试）。
- **阶段 D**：实机试玩或导入本地 `.tgp` 包；导出 `bug-replay.json` 回流生成回归用例闭环修复。

## 3. 渐进式上下文与扩展机制

- **按域加载子目录 `AGENTS.md`**：进入子目录时自动向上继承对应领域约束（每份 ≤ 80 行），避免无关规则占用上下文：
  - `packages/core/AGENTS.md` — 引擎契约、Seeded PRNG、Bot、Replay 与千局 Fuzz
  - `packages/asset-kit/AGENTS.md` — `.tgp` ZIP 契约、占位模板与合成测试包
  - `packages/asset-manager/AGENTS.md` — 同源 IndexedDB 存储、裁切对齐与双模式预览
  - `packages/portal/AGENTS.md` — 单源前端壳路由、`/prototype/:gameId` 与 `/games/:gameId`
  - `packages/server/AGENTS.md` — 服务端权威裁决、隐藏信息隔离与 `seatToken` 重连
  - `games/AGENTS.md` — 单款桌游四子目录规范与条款追踪矩阵
  - `pipeline/AGENTS.md` — （M2 落地）Python CLI 状态机、双审批锁、查重与视觉验收
- **按需 Rules（`.agents/rules/`）**：专项规范采用 `trigger: model_decision` 按需加载（`copyright-and-detheming.md`、`three-layer-boundaries.md`）。
- **项目 Skills 授权约束**：所有项目内置或本地 Skills 默认禁用，仅在用户当前任务中显式指定名称授权后才可读取与调用。
- **确定性 Hooks（`.agents/hooks.json`）**：自动拦截违禁静态资源/私有路径/超 500 行写入、`git add` 误暂存私有文件，并在结束前核验无残留本地 `packages/server` 或 `vite` 子进程。

## 4. 标准验证命令

```bash
pnpm typecheck   # 全仓 TypeScript 类型检查
pnpm lint        # ESLint 三层边界与静态检查
pnpm test        # Vitest 架构与包/游戏单元测试
pnpm build       # 全仓 Workspace 构建
pnpm verify:m1   # M1 端到端集成验收门禁
```
