# M1: 统一单源桌游底座与基准游戏垂直切片 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use `superpowers:subagent-driven-development` (recommended) or `superpowers:executing-plans` to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 构建 `tabletop-game-factory` 的三层共享底座（规则内核、全品类资源包/占位体系、同源 Web 资源管理器、统一单源前端壳、WebSocket 权威联机服务端），并通过内置无版权基准 2D 桌游 `reference-duel` 端到端跑通交互原型审核、占位/双模式资源包热替换、单人打 Bot、双端联机隐藏信息隔离与 Replay 导出闭环。

**Architecture:** 采用 pnpm + TypeScript 同构 Monorepo：纯规则内核（`@factory/core` + `games/reference-duel/rules`）在前端单机、Bot、服务端权威联机和千局 Fuzz 测试中零翻译复用；资源层（`@factory/asset-kit` + `@factory/asset-manager`）通过 `.tgp`（ZIP + SHA-256 + `strings.json`）与同源 IndexedDB 实现客户端本地热替换和零版权隔离；统一前端壳（`@factory/portal`）与服务端（`@factory/server`）在同一源下挂载大厅 `/`、灰盒交互原型 `/prototype/:gameId`、正式游戏 `/games/:gameId` 和资源管理器 `/asset-manager/:gameId?`。

**Tech Stack:** Node.js 24, pnpm 11 workspace, TypeScript 5 (strict), React 19, Vite 6, React Router 7, Tailwind CSS v4, Zod, `fflate` (ZIP/.tgp), `idb` (IndexedDB), `ws` + Node `http`, ESLint 9 (flat config), Vitest, Testing Library, Playwright.

**Spec:** [2026-12-16-tabletop-game-factory-design.md](file:///Users/zhongzichen/workspace/github/tabletop-game-factory/docs/superpowers/specs/2026-12-16-tabletop-game-factory-design.md)

> **范围拆分说明（Scope Check）**：主设计文档包含 M1（统一单源平台底座 + 基准游戏 `reference-duel`）与 M2（Python `google-genai` 流水线 CLI + 版权查重 + 5 个 Antigravity Skills）两个可独立验收的子系统。本计划专注交付 **M1**，形成完整可运行、可联机、可换包的平台与 Golden Template；M1 门禁全绿后再另起 **M2** 实施计划，使流水线技能严格锚定 M1 验证过的契约。

---

## Global Constraints

- **三层硬边界**：应用层（`app/`）与原型层（`prototype/`）只能以只读方式调用规则引擎的 `validateAction` / `getLegalActions` / `applyAction` / `projectPlayerView`，严禁私改游戏状态；所有视觉资源与展示文案必须经过 `AssetResolver` / `StringResolver`。
- **严格去主题化（1A）**：仓库代码、条款、`slots.json` 与前端构建产物中零官方图片、零原版规则正文、零商业桌游商标/卡名/角色名；`inputs/`、`*.local.*`、`*.sqlite` 强制位于 `.gitignore`。
- **客户端资源包隐私**：资源包仅存于玩家本地浏览器 IndexedDB，绝不上传至服务器，也不向联机房间其他玩家传输；`bug-replay.json` 不含图片二进制与用户私有 `strings.json` 正文。
- **全品类槽位与双轨视觉**：`slots.json` 必须原生支持 10 类 2D 资源（`card | board | board-zone | player-board | tile | token | dice-face | icon | marker | background`），`.tgp` 原生支持 `full-card` 与 `artwork-only` 双渲染模式及残缺包占位回退。
- **代码规模约束**：手工维护的源代码文件不得超过 500 物理行（测试文件、生成物除外），按职责高内聚拆分。
- **Git 提交边界**：仅在用户明确同意初始化 Git 仓库与创建提交后，才执行各任务末尾的 Git 检查点提交步骤。

---

## Review Focus

以下 5 类高风险输入/故障形态必须由对应任务的显式测试钉死：

1. **损坏/篡改/跨游戏 `.tgp` 导入与残缺回退**：传入非 ZIP 字节流、SHA-256 哈希被篡改、`gameId` 不匹配或 `schemaVersion` 不兼容的 `.tgp` 时，导入必须明确报错拒收且保留原已激活包不受破坏；合法残缺包（缺 50% 槽位，含缺失 `dice-face`/`icon`）导入后，缺失槽位必须平滑回退程序化占位。→ **钉死于 Task 3 & Task 9**。
2. **联机隐藏信息防泄密与越权动作拦截**：客户端伪造他人 `actorId` 或在非当前回合发送 `GameAction` 时，服务端必须拒绝并返回对应 `clauseId`；任一推送给玩家 A 的 WebSocket 帧 JSON 序列化字符串中，绝对不可包含玩家 B 的隐藏手牌 ID 或未抽牌堆顶顺序。→ **钉死于 Task 6 & Task 9**。
3. **断线重连 `seatToken` 认领与防冒领**：玩家刷新重连携原 `seatToken` 必须精确恢复原席位视角与手牌，不新增重复席位；第三方携错误/伪造 `seatToken` 请求接管席位必须被拒绝。→ **钉死于 Task 6 & Task 9**。
4. **Replay 确定性与隐私边界**：`exportReplaySnapshot` 产出的 JSON 必须不包含 `data:` 图片 URI 或 `strings.json` 覆盖内容；使用相同 `seed` 与 `actionLog` 复现后的 `stateHash` 必须逐字符一致，篡改中间一步动作时 `verifyReplay` 必须精确报告首个分歧步索引。→ **钉死于 Task 2 & Task 4**。
5. **`full-card` 防重影与 `strings.json` 缺键/XSS 降级**：激活 `full-card` 资源包时，主卡面渲染节点中不得叠加卡名与数值文本（防止覆盖实体扫描图），但详情面板与 `aria-label` 仍完整保留结构化信息；`strings.json` 缺失模板键或包含 `<script>` 字符时，必须安全降级到中性占位文本并纯文本转义。→ **钉死于 Task 3, Task 8 & Task 9**。

---

## File Structure Overview

```text
tabletop-game-factory/
├── AGENTS.md                     # Task 1.5: 根目录精炼宪章（≤ 150 行 / < 6 KB）
├── .agents/
│   ├── hooks.json                # Task 1.5: Antigravity 原生生命周期护栏（PreToolUse + Stop）
│   ├── hooks/                    # Task 1.5: 确定性守卫脚本（版权/500行/私有文件/子进程清理）
│   └── rules/                    # Task 1.5: model_decision 按需渐进规则
├── .gitignore
├── package.json
├── pnpm-workspace.yaml
├── tsconfig.base.json
├── eslint.config.mjs
├── vitest.workspace.ts
├── playwright.config.ts
├── scripts/
│   ├── verify-m1.mjs
│   └── check-clause-coverage.mjs
├── packages/
│   ├── core/                     # Task 2 (+ packages/core/AGENTS.md)
│   ├── asset-kit/                # Task 3 (+ packages/asset-kit/AGENTS.md)
│   ├── server/                   # Task 6 (+ packages/server/AGENTS.md)
│   ├── asset-manager/            # Task 7 (+ packages/asset-manager/AGENTS.md)
│   └── portal/                   # Task 8 (+ packages/portal/AGENTS.md)
├── games/
│   ├── AGENTS.md                 # Task 4: 所有桌游实例共享的三层/去主题/双审批门渐进规则
│   └── reference-duel/
│       ├── rules/                # Task 4: 去主题化条款、纯 TS 引擎、全条款+千局 Fuzz 测试
│       ├── assets/               # Task 4: 全品类 slots.json + 程序化占位组件
│       ├── prototype/            # Task 5: C1 可交互灰盒原型模板
│       └── app/                  # Task 8: 正式 2D 客户端 + 规则抽屉 + QA Bridge
└── tests/
    ├── architecture/             # Task 1 & 1.5: 边界 Lint 与 Harness Hooks 单测
    └── e2e/                      # Task 9: Playwright 全链路验收
```

---

### Task 1: Monorepo 脚手架、全局配置与 ESLint 三层边界门禁

**Files:**
- Create: `.gitignore`
- Create: `package.json`
- Create: `pnpm-workspace.yaml`
- Create: `tsconfig.base.json`
- Create: `eslint.config.mjs`
- Create: `vitest.workspace.ts`
- Test: `tests/architecture/boundary-lint.test.mjs`

**Interfaces:**
- Consumes: 无（首任务）
- Produces:
  - pnpm workspace 解析 `packages/*`、`games/*/rules`、`games/*/assets`、`games/*/prototype`、`games/*/app`
  - 根脚本：`pnpm typecheck`、`pnpm lint`、`pnpm test`、`pnpm build`、`pnpm verify:m1`
  - ESLint 规则：禁止 `games/*/app/**` 与 `games/*/prototype/**` 引入 `games/*/rules/kb/**` 私有文件或直接依赖 `node:fs`；强制规则层（`games/*/rules/**`）禁止引入 `react` / `react-dom` / `@factory/asset-manager`

- [ ] **Step 1: 创建基础 Monorepo 配置文件与 `.gitignore`**

在 `.gitignore` 中包含 `node_modules/`、`dist/`、`.venv/`、`inputs/`、`*.local.*`、`*.sqlite`、`test-results/`、`playwright-report/`；在 `pnpm-workspace.yaml` 声明 `packages/*` 与 `games/*/*`；在 `tsconfig.base.json` 开启 `strict: true`、`noUncheckedIndexedAccess: true`、`moduleResolution: "Bundler"`；在 `package.json` 安装根开发依赖（`typescript`、`vitest`、`eslint`、`typescript-eslint`、`@playwright/test`）并声明根级脚本。

- [ ] **Step 2: 编写架构边界验证失败测试**

Create `tests/architecture/boundary-lint.test.mjs`：
```js
import { describe, it, expect } from 'vitest';
import { ESLint } from 'eslint';

describe('Three-layer ESLint boundary rules', () => {
  it('rejects React import inside a game rules layer', async () => {
    const eslint = new ESLint({ overrideConfigFile: 'eslint.config.mjs' });
    const [result] = await eslint.lintText(
      `import React from 'react';\nexport const x = React;\n`,
      { filePath: 'games/sample/rules/src/engine.ts' },
    );
    expect(result.errorCount).toBeGreaterThan(0);
  });

  it('rejects raw static image imports inside a game app layer', async () => {
    const eslint = new ESLint({ overrideConfigFile: 'eslint.config.mjs' });
    const [result] = await eslint.lintText(
      `import img from './card.png';\nexport const x = img;\n`,
      { filePath: 'games/sample/app/src/CardView.tsx' },
    );
    expect(result.errorCount).toBeGreaterThan(0);
  });
});
```

- [ ] **Step 3: 运行测试确认初始失败**

Run: `pnpm install && pnpm vitest run tests/architecture/boundary-lint.test.mjs`
Expected: FAIL（`eslint.config.mjs` 尚未实现对应 `no-restricted-imports` 边界规则）。

- [ ] **Step 4: 实现 `eslint.config.mjs` 与 `vitest.workspace.ts`**

在 `eslint.config.mjs` 配置 TypeScript ESLint flat config，并为以下路径配置 `no-restricted-imports` 错误级规则：
- `games/*/rules/**/*.{ts,tsx}`：禁止导入 `react`、`react-dom`、`@factory/asset-manager`、`@factory/portal`；
- `games/*/app/**/*.{ts,tsx}`、`games/*/prototype/**/*.{ts,tsx}`：禁止直接导入 `.png` / `.jpg` / `.jpeg` / `.webp` / `.gif` / `.pdf` 静态路径，强制走 `AssetResolver`。

- [ ] **Step 5: 运行边界测试确认通过**

Run: `pnpm vitest run tests/architecture/boundary-lint.test.mjs`
Expected: PASS（2 passed）。

- [ ] **Step 6: 检查点（若已获用户授权 Git 提交则提交）**

仅在用户明确允许提交时执行 `git add` 与 `git commit -m "chore: scaffold monorepo and three-layer eslint boundaries"`。

---

### Task 1.5: Antigravity 渐进式 Harness 底座（根目录 `AGENTS.md` + `.agents/rules` + `.agents/hooks.json`）

**Files:**
- Create: `AGENTS.md`
- Create: `.agents/rules/copyright-and-detheming.md`
- Create: `.agents/rules/three-layer-boundaries.md`
- Create: `.agents/hooks.json`
- Create: `.agents/hooks/write-guard.mjs`
- Create: `.agents/hooks/git-guard.mjs`
- Create: `.agents/hooks/stop-process-guard.mjs`
- Test: `tests/architecture/harness-hooks.test.mjs`

**Interfaces:**
- Consumes: Task 1 workspace 配置；Antigravity 原生 `hooks.json` camelCase protojson 协议（`PreToolUse` 阻断必须 `exit 0` 输出 `{"decision":"deny","reason":"..."}`；`Stop` 必须检查 `continuationActive` 防死循环）
- Produces:
  - 根宪章 `AGENTS.md`（≤ 150 行 / < 6 KB，包含子目录渐进式 `AGENTS.md` 地图；后续 Task 2/3/4/6/7/8 各自落地对应子域 `AGENTS.md`，每份 ≤ 80 行）
  - 2 条 `trigger: model_decision` 专项 Rules（按需渐进披露，不占常驻规则预算）
  - 3 个经单测验证的确定性 Antigravity 生命周期 Hook 脚本 + `.agents/hooks.json`

- [ ] **Step 1: 编写 Harness Hooks 行为失败测试**

Create `tests/architecture/harness-hooks.test.mjs`（通过 `child_process.spawnSync('node', ['.agents/hooks/...'])` 注入 camelCase stdin JSON，断言退出码必为 `0` 且 stdout 为合法 JSON）：
```js
import { describe, it, expect } from 'vitest';
import { spawnSync } from 'node:child_process';

function runHook(script, payload) {
  const res = spawnSync('node', [script], { input: JSON.stringify(payload), encoding: 'utf8' });
  expect(res.status).toBe(0);
  return JSON.parse(res.stdout);
}

describe('Antigravity native harness hooks', () => {
  it('denies writing binary image directly into games/ or packages/', () => {
    const out = runHook('.agents/hooks/write-guard.mjs', {
      hookEventName: 'PreToolUse',
      toolCall: { name: 'write_file', args: { Path: '/repo/games/demo/app/card.png', Content: 'x' } },
    });
    expect(out.decision).toBe('deny');
  });

  it('denies writing handwritten source file over 500 physical lines', () => {
    const out = runHook('.agents/hooks/write-guard.mjs', {
      hookEventName: 'PreToolUse',
      toolCall: { name: 'write_file', args: { Path: '/repo/packages/core/src/big.ts', Content: 'a\n'.repeat(505) } },
    });
    expect(out.decision).toBe('deny');
  });

  it('denies staging inputs/ or *.local.* via git add', () => {
    const out = runHook('.agents/hooks/git-guard.mjs', {
      hookEventName: 'PreToolUse',
      toolCall: { name: 'run_command', args: { CommandLine: 'git add inputs/game1/rulebook.pdf' } },
    });
    expect(out.decision).toBe('deny');
  });

  it('allows Stop immediately when continuationActive is true', () => {
    const out = runHook('.agents/hooks/stop-process-guard.mjs', {
      hookEventName: 'Stop',
      continuationActive: true,
      cwd: process.cwd(),
    });
    expect(out.decision).toBe('allow');
  });
});
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm vitest run tests/architecture/harness-hooks.test.mjs`
Expected: FAIL（Hook 脚本尚不存在）。

- [ ] **Step 3: 实现根 `AGENTS.md`、`.agents/rules/*.md`、`.agents/hooks/*.mjs` 与 `.agents/hooks.json`**

- `AGENTS.md`：精简宪章（≤ 150 行），覆盖三层边界、1A 版权去主题化、500 行上限、五阶段三审批门、子目录渐进式 `AGENTS.md` 索引与标准验证命令。
- `.agents/rules/copyright-and-detheming.md` 与 `three-layer-boundaries.md`：带 `trigger: model_decision` 与精准 `description`，提供深度反例与规范细节。
- `.agents/hooks/write-guard.mjs`：拦截向 `games/` 或 `packages/` 写入违禁图片/PDF、拦截源码引用 `inputs/` 或 `*.local.*` / `*.sqlite`、拦截非测试/非生成源码文件超 500 物理行；正常调用返回 `{"decision":"allow"}`。
- `.agents/hooks/git-guard.mjs`：拦截 `git add` 显式暂存 `inputs/`、`*.local.*`、`*.sqlite`。
- `.agents/hooks/stop-process-guard.mjs`：若 `continuationActive` 为真立即返回 `{"decision":"allow"}`；否则检查当前工作区残留的本地 `packages/server` / `vite` 测试进程，仅在发现残留时返回 `{"decision":"continue","reason":"..."}`。
- `.agents/hooks.json`：按 Antigravity 原生 schema 绑定 `PreToolUse`（`matcher: "write_file|edit_file"` 与 `"run_command"`）与 `Stop`，命令相对 `.agents/` 目录使用 `node ./hooks/<script>.mjs`。

- [ ] **Step 4: 运行 Harness 单测与文件体积自检**

Run: `pnpm vitest run tests/architecture/harness-hooks.test.mjs`
Expected: PASS（4 passed，且根 `AGENTS.md` 体积 < 6 KB）。

- [ ] **Step 5: 检查点（若已授权 Git 提交则提交）**

`chore(harness): add progressive root AGENTS.md, scoped rules and Antigravity lifecycle hooks`

---

### Task 2: `@factory/core` — 确定性规则引擎底座、Bot、Replay 与千局 Fuzz 框架

**Files:**
- Create: `packages/core/AGENTS.md`（≤ 80 行：纯确定性引擎、禁非确定性 API、Replay 隐私边界、千局 Fuzz 不变量）
- Create: `packages/core/package.json`
- Create: `packages/core/tsconfig.json`
- Create: `packages/core/src/types.ts`
- Create: `packages/core/src/prng.ts`
- Create: `packages/core/src/replay.ts`
- Create: `packages/core/src/bot.ts`
- Create: `packages/core/src/fuzz.ts`
- Create: `packages/core/src/index.ts`
- Test: `packages/core/tests/prng.test.ts`
- Test: `packages/core/tests/replay.test.ts`
- Test: `packages/core/tests/fuzz.test.ts`

**Interfaces:**
- Consumes: Task 1 workspace 配置
- Produces (`@factory/core`):
  - `GameConfig`, `GameAction`, `DomainEvent`, `ValidationResult` (`{ valid: true } | { valid: false; reason: string; clauseId: string }`), `ApplyResult<TState>`, `GameOutcome`, `GameDefinition<TState, TAction, TView>`
  - `SeededPrng`, `createPrng(seed: string): SeededPrng`（`next()`, `nextInt(min, maxInclusive)`, `shuffle<T>(items)`，纯确定性 mulberry32 + FNV-1a 字符串种子）
  - `computeStateHash(state: unknown): string`（稳定键排序 canonical JSON + SHA-256 hex）
  - `ReplaySnapshot`, `exportReplaySnapshot(input): ReplaySnapshot`（显式剔除图片二进制/私有文案字段）, `verifyReplay(def, snapshot): ReplayVerifyResult`（返回 `{ ok: true; finalStateHash } | { ok: false; divergeStepIndex: number; reason: string }`）
  - `BotStrategy<TView, TAction>`, `createRandomBot()`, `createHeuristicBot(scoreFn)`
  - `FuzzOptions`, `FuzzReport`, `runFuzzSuite(def, options): FuzzReport`（默认 `games: 1000`, `maxStepsPerGame: 500`, 校验无异常、不变量 `checkInvariant`、无死锁、确定性复现）

- [ ] **Step 1: 编写 PRNG、Replay（含 Review Focus #4 隐私与分歧步检测）与 Fuzz 失败测试**

在 `packages/core/tests/prng.test.ts`、`replay.test.ts`、`fuzz.test.ts` 编写以下关键断言：
```ts
// prng.test.ts
expect(createPrng('seed-1').nextInt(1, 6)).toBe(createPrng('seed-1').nextInt(1, 6));
expect(createPrng('seed-a').shuffle([1, 2, 3, 4, 5])).not.toEqual([1, 2, 3, 4, 5]);

// replay.test.ts (Review Focus #4)
const snap = exportReplaySnapshot({
  gameId: 'toy',
  config: { playerIds: ['p1', 'p2'] },
  seed: 's-42',
  actionLog,
  finalStateHash,
  activePackMeta: { packId: 'pk-1', renderMode: 'full-card' },
});
expect(JSON.stringify(snap)).not.toContain('data:image');
expect(verifyReplay(toyDef, snap)).toEqual({ ok: true, finalStateHash });
const tampered = { ...snap, actionLog: [...snap.actionLog.slice(0, 1), badEntry, ...snap.actionLog.slice(2)] };
expect(verifyReplay(toyDef, tampered)).toMatchObject({ ok: false, divergeStepIndex: 1 });

// fuzz.test.ts
const report = runFuzzSuite(toyDef, { games: 1000, maxStepsPerGame: 100, baseSeed: 'fuzz-0' });
expect(report.completedGames).toBe(1000);
expect(report.failures).toEqual([]);
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @factory/core test`
Expected: FAIL（源码文件尚不存在）。

- [ ] **Step 3: 按模块实现 `@factory/core` 源码（每文件 ≤ 200 行）**

实现 `types.ts`、`prng.ts`（FNV-1a hash + mulberry32）、`replay.ts`（canonical JSON 序列化 + Web Crypto / Node `crypto` 同步纯 JS SHA-256 以便浏览器与 Node 同构）、`bot.ts`、`fuzz.ts` 与 `index.ts`。

- [ ] **Step 4: 运行 `@factory/core` 测试与类型检查**

Run: `pnpm --filter @factory/core test && pnpm --filter @factory/core typecheck`
Expected: PASS（全部测试通过，0 类型错误）。

- [ ] **Step 5: 检查点（若已授权 Git 提交则提交）**

`feat(core): add deterministic rules contract, prng, replay, bots and fuzz runner`

---

### Task 3: `@factory/asset-kit` — 全品类槽位契约、`.tgp` 协议、`StringResolver`、IndexedDB 存储与三套 Mock 包

**Files:**
- Create: `packages/asset-kit/AGENTS.md`（≤ 80 行：10 类槽位、`.tgp` SHA-256、双模式与 `StringResolver` 纯文本转义）
- Create: `packages/asset-kit/package.json`
- Create: `packages/asset-kit/tsconfig.json`
- Create: `packages/asset-kit/src/schema.ts`
- Create: `packages/asset-kit/src/strings.ts`
- Create: `packages/asset-kit/src/tgp.ts`
- Create: `packages/asset-kit/src/storage.ts`
- Create: `packages/asset-kit/src/resolver.ts`
- Create: `packages/asset-kit/src/mock-pack.ts`
- Create: `packages/asset-kit/src/placeholder.tsx`
- Create: `packages/asset-kit/src/index.ts`
- Test: `packages/asset-kit/tests/strings.test.ts`
- Test: `packages/asset-kit/tests/tgp.test.ts`
- Test: `packages/asset-kit/tests/resolver.test.ts`
- Test: `packages/asset-kit/tests/mock-pack.test.ts`

**Interfaces:**
- Consumes: Task 1 workspace 配置；第三方库 `zod`、`fflate`、`idb`
- Produces (`@factory/asset-kit`):
  - `ASSET_TYPES = ['card','board','board-zone','player-board','tile','token','dice-face','icon','marker','background'] as const`
  - `RenderMode = 'full-card' | 'artwork-only'`
  - `NormalizedHotspot`, `AssetSlotSpec`, `GameSlotsManifest`, `validateSlotsManifest(raw)`
  - `TgpManifest`, `TgpPackData`, `encodeTgpPack(pack): Uint8Array`, `decodeAndVerifyTgpPack(bytes, expectedGameId, expectedSchemaVersion): Promise<TgpPackData>`
  - `StringResolver`, `createStringResolver(defaults: Record<string, string>, overrides?: Record<string, string>)`（支持 `{{KEY}}` 插值、缺键降级、严格纯文本输出/HTML 字符转义函数 `escapePlainText`）
  - `PackStorage`（基于 `idb` 按 `gameId` 隔离存取/列举/激活/删除资源包，附内存适配实现 `createMemoryPackStorage()` 供单测）
  - `ResolvedAsset` (`{ mode: 'placeholder'; slot } | { mode: 'pack'; renderMode: RenderMode; objectUrl: string; slot }`), `AssetResolver`
  - `generateMockPacks(slots: GameSlotsManifest): Promise<{ artworkOnly: Uint8Array; fullCard: Uint8Array; partial50: Uint8Array }>`（生成最小合法 PNG/SVG 字节与完整 SHA-256）
  - `DefaultPlaceholderCard`, `DefaultPlaceholderToken`, `DefaultPlaceholderIcon`, `DefaultPlaceholderDiceFace`

- [ ] **Step 1: 编写 `.tgp` 校验（Review Focus #1）、`StringResolver`（Review Focus #5）与 `MockPackGenerator` 失败测试**

关键断言：
```ts
// tgp.test.ts (Review Focus #1)
await expect(decodeAndVerifyTgpPack(new Uint8Array([1, 2, 3]), 'ref', 1)).rejects.toThrow(/INVALID_ZIP/);
await expect(decodeAndVerifyTgpPack(wrongGameIdBytes, 'ref', 1)).rejects.toThrow(/GAME_ID_MISMATCH/);
await expect(decodeAndVerifyTgpPack(tamperedHashBytes, 'ref', 1)).rejects.toThrow(/CHECKSUM_MISMATCH/);

// strings.test.ts (Review Focus #5)
const resolver = createStringResolver({ CARD_01: 'Card 01', RES_A: 'Resource A' }, { CARD_01: '<script>x</script>' });
expect(resolver.format('Play {{CARD_01}} for {{RES_A}} and {{MISSING}}')).toBe(
  'Play &lt;script&gt;x&lt;/script&gt; for Resource A and [MISSING]',
);

// resolver.test.ts (Review Focus #1: 残缺包回退 + 失败导入不破坏已激活包)
// 1. 激活 artworkOnly 包后尝试导入 tamperedHashBytes -> 报错且原活跃包仍为 artworkOnly
// 2. 激活 partial50 包 -> 命中槽位返回 mode:'pack'，缺失 dice-face/icon 槽位返回 mode:'placeholder'
```

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @factory/asset-kit test`
Expected: FAIL（源码未实现）。

- [ ] **Step 3: 实现 `@factory/asset-kit` 全部模块**

- `schema.ts`：用 `zod` 定义全 10 类槽位、归一化热区 `[0,1]` 校验、`TgpManifest` Schema；
- `tgp.ts`：用 `fflate` 编解码 ZIP，计算每张图片 SHA-256 并逐项比对 `manifest.slotMappings[slotId].sha256`，任一校验失败抛出带明确错误码（`INVALID_ZIP` / `MANIFEST_INVALID` / `GAME_ID_MISMATCH` / `SCHEMA_MISMATCH` / `CHECKSUM_MISMATCH` / `MISSING_IMAGE`）的 `TgpValidationError`；
- `storage.ts`：先完成 `decodeAndVerifyTgpPack` 全量校验再原子写入 `idb`（确保非法导入绝不破坏原激活包）；
- `mock-pack.ts`：纯 JS 生成零版权合法 SVG/PNG 数据（含槽位 ID 文字）并调用 `encodeTgpPack` 生成 `artworkOnly`、`fullCard`、`partial50` 三套 `.tgp`。

- [ ] **Step 4: 运行测试与类型检查确认通过**

Run: `pnpm --filter @factory/asset-kit test && pnpm --filter @factory/asset-kit typecheck`
Expected: PASS（全部单测通过）。

- [ ] **Step 5: 检查点（若已授权 Git 提交则提交）**

`feat(asset-kit): add 10-type slot schema, tgp pack codec, string resolver, idb storage and mock packs`

---

### Task 4: `games/reference-duel` 规则层与资源槽位契约（无版权基准桌游）

**Files:**
- Create: `games/AGENTS.md`（≤ 100 行：所有桌游实例共享的三层隔离、1A 中性代号、条款覆盖率、C1 交互原型与审批门规范）
- Create: `games/reference-duel/rules/package.json`
- Create: `games/reference-duel/rules/src/types.ts`
- Create: `games/reference-duel/rules/src/cards.ts`
- Create: `games/reference-duel/rules/src/engine.ts`
- Create: `games/reference-duel/rules/src/index.ts`
- Create: `games/reference-duel/rules/kb/clauses.json`
- Create: `games/reference-duel/rules/kb/ambiguities.json`
- Create: `games/reference-duel/rules/kb/public-summary.json`
- Create: `games/reference-duel/rules/tests/clauses.test.ts`
- Create: `games/reference-duel/rules/tests/fuzz-replay.test.ts`
- Create: `games/reference-duel/assets/package.json`
- Create: `games/reference-duel/assets/slots.json`
- Create: `games/reference-duel/assets/src/placeholders.tsx`
- Create: `games/reference-duel/assets/src/index.ts`
- Create: `scripts/check-clause-coverage.mjs`

**Interfaces:**
- Consumes: `@factory/core` (`GameDefinition`, `createPrng`, `runFuzzSuite`, `verifyReplay`), `@factory/asset-kit` (`GameSlotsManifest`, `validateSlotsManifest`, placeholder primitives)
- Produces:
  - `@game/reference-duel-rules`: `referenceDuelDefinition`, `ReferenceDuelState`, `ReferenceDuelAction`, `ReferenceDuelView`, `REFERENCE_DUEL_CLAUSES`, `REFERENCE_DUEL_PUBLIC_SUMMARY`
  - `@game/reference-duel-assets`: `REFERENCE_DUEL_SLOTS`（校验通过 `validateSlotsManifest`，覆盖 `card` × 6、`dice-face` × 6、`icon` × 3、`token` × 3、`board-zone` × 2、`board` × 1 带归一化热区、`background` × 1）、`ReferenceDuelPlaceholderRegistry`

**基准规则规格（严格去主题化，纯中性代号）**：
- `R-SETUP-01`：2 名玩家（`p1`, `p2`），初始各 10 `{{TOKEN_HP}}`、2 `{{TOKEN_RES}}`、0 `{{TOKEN_SHD}}`，各自 18 张由 `CARD_01`~`CARD_06` 各 3 张洗混的牌库，抽 3 张隐藏手牌。
- `R-TURN-01` (`ROLL` 阶段)：当前玩家执行 `ROLL_DIE` 投掷 6 面骰（`DIE_1_FACE_1`~`DIE_1_FACE_6`）：1-2 获 +1 `{{TOKEN_RES}}`，3-4 获 +2 `{{TOKEN_RES}}`，5 获 +1 `{{TOKEN_SHD}}`，6 获 +1 `{{TOKEN_RES}}` 且 +1 `{{TOKEN_SHD}}`，自动进入 `MAIN` 阶段。
- `R-TURN-02` (`MAIN` 阶段)：当前玩家可执行 `PLAY_CARD(cardInstanceId, targetZone: 'ZONE_FRONTLINE' | 'ZONE_RESERVE')`（扣除对应 `{{TOKEN_RES}}` 费用）、`DRAW_CARD`（消耗 1 `{{TOKEN_RES}}` 抽 1 张，牌库空时自动重洗弃牌堆，手牌上限 6）、或 `END_MAIN` 进入 `END`。
- `R-CARD-01`~`R-CARD-06`：6 种中性卡牌覆盖直接伤害（`ICON_ATK`）、护盾（`ICON_SHD`）、资源增益（`ICON_RES`）、前线部署驻场卡（回合结束触发伤害）、后备部署增益卡（回合结束产资源）、过牌卡。
- `R-END-01` (`END` 阶段)：结算当前玩家 `ZONE_FRONTLINE` 驻场卡伤害（先扣对方 `{{TOKEN_SHD}}` 再扣 `{{TOKEN_HP}}`）与 `ZONE_RESERVE` 增益，切换回合玩家；若任一方 HP ≤ 0 或满 8 完整回合，按 `R-END-02` 判定胜负（HP 高者胜，同分平局）。
- `R-VIEW-01` (`projectPlayerView`)：隐藏对手手牌 ID（仅暴露 `opponentHandCount`）以及双方未抽牌堆牌序（仅暴露 `deckCount`）。

- [ ] **Step 1: 编写 `rules/kb/clauses.json`、`public-summary.json`、`assets/slots.json` 与全条款失败测试**

在 `games/reference-duel/rules/tests/clauses.test.ts` 中，每个测试用例名称显式携带条款号（如 `it('[R-SETUP-01] initializes 10 HP, 2 RES, 3 hidden cards', ...)`），覆盖全部 `R-SETUP-01`、`R-TURN-01`、`R-TURN-02`、`R-CARD-01`~`R-CARD-06`、`R-END-01`、`R-END-02`、`R-VIEW-01`；在 `fuzz-replay.test.ts` 中编写 1,000 局 `runFuzzSuite` 与 `verifyReplay` 确定性断言（覆盖 Review Focus #4）以及 `validateSlotsManifest(REFERENCE_DUEL_SLOTS)` 断言。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @game/reference-duel-rules test`
Expected: FAIL（`engine.ts` 尚未实现）。

- [ ] **Step 3: 实现 `rules/src/*`、`assets/src/placeholders.tsx` 与 `scripts/check-clause-coverage.mjs`**

实现纯函数确定性规则引擎、去主题化占位组件，以及 `scripts/check-clause-coverage.mjs`（读取 `clauses.json` 校验每条可测试 `clauseId` 均出现在 `rules/tests/` 的测试标注中，缺失则 exit 1）。

- [ ] **Step 4: 运行规则单测、千局 Fuzz 与条款覆盖率门禁**

Run: `pnpm --filter @game/reference-duel-rules test && node scripts/check-clause-coverage.mjs reference-duel`
Expected: PASS（全部条款单测通过、1,000 局 Fuzz 零失败、条款覆盖率 100%）。

- [ ] **Step 5: 检查点（若已授权 Git 提交则提交）**

`feat(reference-duel): add de-themed rules engine, clause tests, 1000-game fuzz and full-category slots`

---

### Task 5: `games/reference-duel/prototype` — 阶段 C1 可交互灰盒原型模板

**Files:**
- Create: `games/reference-duel/prototype/package.json`
- Create: `games/reference-duel/prototype/src/PrototypeView.tsx`
- Create: `games/reference-duel/prototype/src/index.ts`
- Test: `games/reference-duel/prototype/tests/prototype.test.tsx`

**Interfaces:**
- Consumes: `@factory/core` (`createRandomBot`, `exportReplaySnapshot`, `computeStateHash`), `@game/reference-duel-rules` (`referenceDuelDefinition`, `REFERENCE_DUEL_PUBLIC_SUMMARY`)
- Produces (`@game/reference-duel-prototype`):
  - `ReferenceDuelPrototype: React.FC<{ initialSeed?: string }>`（零美术开销的灰盒线框交互界面：展示当前回合/阶段、双方核心数值、点击执行当前 `getLegalActions`、一键切换 `p1`/`p2` 视角或开启 Bot 自动出招、动作日志列表、以及 `data-testid="prototype-export-replay"` 导出 `bug-replay.json`）

- [ ] **Step 1: 编写灰盒原型交互失败测试**

在 `prototype.test.tsx` 断言：渲染 `ReferenceDuelPrototype` → 初始阶段存在 `ROLL_DIE` 可点击按钮 → 点击后进入 `MAIN` 阶段并出现合法动作列表 → 切换视角按钮切换显示另一方手牌 → 点击导出 Replay 返回合法 `ReplaySnapshot` JSON。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @game/reference-duel-prototype test`
Expected: FAIL（`PrototypeView.tsx` 未实现）。

- [ ] **Step 3: 实现 `PrototypeView.tsx` 与导出入口**

严格只通过 `referenceDuelDefinition` 驱动状态，不写任何规则计算逻辑，提供清晰 `data-testid` 标注（`prototype-phase`、`prototype-roll-btn`、`prototype-switch-viewer`、`prototype-bot-step`、`prototype-export-replay`）。

- [ ] **Step 4: 运行原型单测确认通过**

Run: `pnpm --filter @game/reference-duel-prototype test && pnpm --filter @game/reference-duel-prototype typecheck`
Expected: PASS。

- [ ] **Step 5: 检查点（若已授权 Git 提交则提交）**

`feat(prototype): add reference-duel C1 interactive greybox prototype template`

---

### Task 6: `packages/server` — 统一 WebSocket 权威联机服务端与游戏注册表

**Files:**
- Create: `packages/server/AGENTS.md`（≤ 80 行：服务端权威裁决、禁信客户端 `actorId`、`projectPlayerView` 防泄密、`seatToken` 重连）
- Create: `packages/server/package.json`
- Create: `packages/server/src/protocol.ts`
- Create: `packages/server/src/registry.ts`
- Create: `packages/server/src/room-manager.ts`
- Create: `packages/server/src/ws-server.ts`
- Create: `packages/server/src/index.ts`
- Test: `packages/server/tests/room-manager.test.ts`
- Test: `packages/server/tests/ws-server.test.ts`

**Interfaces:**
- Consumes: `@factory/core` (`GameDefinition`, `createRandomBot`, `exportReplaySnapshot`, `computeStateHash`), `@game/reference-duel-rules`
- Produces (`@factory/server`):
  - `ClientMessage` / `ServerMessage` Zod 校验协议（`CREATE_ROOM`, `JOIN_ROOM`, `RECONNECT`, `START_GAME`, `DISPATCH_ACTION`, `REQUEST_REPLAY` ↔ `ROOM_JOINED`, `ROOM_STATE`, `GAME_VIEW`, `ACTION_REJECTED`, `REPLAY_DATA`, `ERROR`）
  - `GameRegistry` (`register(def)`, `get(gameId)`, `list()`)
  - `RoomManager`（6 位短房间码生成、席位与 Bot 混编、`seatToken` 发放与重连校验、权威 `validateAction` + `applyAction`、自动驱动 Bot 回合）
  - `createFactoryServer({ registry, staticDir?, port })`（返回 `{ httpServer, wss, port, close() }`，支持随机端口 `port: 0` 便于测试）

- [ ] **Step 1: 编写房间管理、隐藏信息隔离与 `seatToken` 重连失败测试（Review Focus #2 & #3）**

在 `ws-server.test.ts` 启动 `port: 0` 测试服务端并连接 2 个 WebSocket 客户端，断言：
1. 玩家 A 创建房间获 6 位房码与 `seatTokenA`，玩家 B 加入并开局；
2. 检查发给玩家 A 的每条 `GAME_VIEW` 原始 JSON 文本，确认**不包含**玩家 B 手牌的 `instanceId` 或双方牌库顶顺序（Review Focus #2）；
3. 玩家 B 越回合发送 `ROLL_DIE` 或伪造 `actorId: 'p1'` 发送动作，服务端返回 `ACTION_REJECTED` 且携带非空 `clauseId`（Review Focus #2）；
4. 玩家 A 断开连接后用新 socket 携带 `seatTokenA` 发送 `RECONNECT`，成功恢复原 `p1` 席位与手牌；第三个连接携带伪造 `seatToken: 'fake'` 请求重连返回 `ERROR`（Review Focus #3）。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @factory/server test`
Expected: FAIL（服务端代码未实现）。

- [ ] **Step 3: 实现 `protocol.ts`、`registry.ts`、`room-manager.ts`、`ws-server.ts` 与 `index.ts`**

严格保证：服务端只从 `connection -> seat` 映射中读取 `actorId`（忽略客户端消息体中的任何伪造 `actorId`），每次广播只调用 `def.projectPlayerView(state, seat.playerId)` 定向发送，且 `ws-server.ts` 仅做静态托管（当 `staticDir` 存在时）与 WebSocket 升级。

- [ ] **Step 4: 运行服务端单测与类型检查**

Run: `pnpm --filter @factory/server test && pnpm --filter @factory/server typecheck`
Expected: PASS。

- [ ] **Step 5: 检查点（若已授权 Git 提交则提交）**

`feat(server): add authoritative websocket room server with hidden-info projection and seat reconnect`

---

### Task 7: `packages/asset-manager` — 同源共享 Web 资源管理器

**Files:**
- Create: `packages/asset-manager/AGENTS.md`（≤ 80 行：双模式裁切与热区参考线、同源 IndexedDB 隔离写入规范）
- Create: `packages/asset-manager/package.json`
- Create: `packages/asset-manager/src/SlotList.tsx`
- Create: `packages/asset-manager/src/CropAlignEditor.tsx`
- Create: `packages/asset-manager/src/StringsEditor.tsx`
- Create: `packages/asset-manager/src/PreviewCompare.tsx`
- Create: `packages/asset-manager/src/AssetManagerPage.tsx`
- Create: `packages/asset-manager/src/index.ts`
- Test: `packages/asset-manager/tests/asset-manager.test.tsx`

**Interfaces:**
- Consumes: `@factory/asset-kit` (`GameSlotsManifest`, `encodeTgpPack`, `decodeAndVerifyTgpPack`, `PackStorage`, `RenderMode`, `createStringResolver`)
- Produces (`@factory/asset-manager`):
  - `AssetManagerGameEntry`: `{ gameId: string; title: string; slots: GameSlotsManifest; renderPreview: (slotId: string, resolved: ResolvedAsset, strings: StringResolver) => React.ReactNode }`
  - `AssetManagerPage: React.FC<{ games: AssetManagerGameEntry[]; initialGameId?: string; storage: PackStorage; onPackActivated?: (gameId: string, packId: string | null) => void }>`

- [ ] **Step 1: 编写资源管理器核心交互失败测试**

在 `asset-manager.test.tsx`（使用 `createMemoryPackStorage()`）断言：
1. 渲染 `AssetManagerPage` 后按槽位类型分组展示 `card`、`dice-face`、`icon`、`token`、`board-zone`、`board` 等全部类别；
2. 模拟为槽位上传图片（或导入 Mock `.tgp`）、切换 `full-card` / `artwork-only`、在 `StringsEditor` 编辑 `CARD_01` 覆写文案；
3. 点击“一键直导并激活”后，`storage.getActivePack('reference-duel')` 返回已激活包，且 `PreviewCompare` 同步展示占位对比与生效效果；
4. 上传损坏 `.tgp` 时显示明确错误提示且不清空原有已激活包。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @factory/asset-manager test`
Expected: FAIL（组件未实现）。

- [ ] **Step 3: 实现 `AssetManagerPage` 及 4 个高内聚子组件（每文件 ≤ 300 行）**

- `SlotList.tsx`：按 10 类资产分组、显示已绑定进度与批量文件按文件名自动匹配（如 `CARD_01.png` 自动绑定 `CARD_01`）；
- `CropAlignEditor.tsx`：HTML5 Canvas 锁定目标槽位宽高比裁切/缩放归一化输出 WebP/PNG，当槽位含 `hotspots` 时叠加绘制归一化 `[0,1]` 坐标热区参考线；
- `StringsEditor.tsx`：展示所有模板键的默认中性占位文案与用户覆写输入框；
- `PreviewCompare.tsx`：并排调用 `game.renderPreview` 对比占位渲染与资源包渲染；
- `AssetManagerPage.tsx`：整合“导入 `.tgp`”、“导出 `.tgp` 下载”、“一键直导当前浏览器本地存储并激活”、“切换/卸载资源包”。

- [ ] **Step 4: 运行组件测试与类型检查**

Run: `pnpm --filter @factory/asset-manager test && pnpm --filter @factory/asset-manager typecheck`
Expected: PASS。

- [ ] **Step 5: 检查点（若已授权 Git 提交则提交）**

`feat(asset-manager): add same-origin web resource pack manager with cropper, hotspot guide and strings editor`

---

### Task 8: `games/reference-duel/app` 与 `packages/portal` — 正式 2D 客户端与统一单源聚合站

**Files:**
- Create: `games/reference-duel/app/package.json`
- Create: `games/reference-duel/app/src/CardView.tsx`
- Create: `games/reference-duel/app/src/BoardView.tsx`
- Create: `games/reference-duel/app/src/DiceTray.tsx`
- Create: `games/reference-duel/app/src/RulesDrawer.tsx`
- Create: `games/reference-duel/app/src/QaBridgeBar.tsx`
- Create: `games/reference-duel/app/src/GameClient.tsx`
- Create: `games/reference-duel/app/src/index.ts`
- Test: `games/reference-duel/app/tests/card-and-client.test.tsx`
- Create: `packages/portal/AGENTS.md`（≤ 80 行：单源路由契约、游戏注册表与零硬编码资源约束）
- Create: `packages/portal/package.json`
- Create: `packages/portal/index.html`
- Create: `packages/portal/vite.config.ts`
- Create: `packages/portal/src/game-registry.ts`
- Create: `packages/portal/src/LobbyPage.tsx`
- Create: `packages/portal/src/PrototypeRoute.tsx`
- Create: `packages/portal/src/GameRoute.tsx`
- Create: `packages/portal/src/AssetManagerRoute.tsx`
- Create: `packages/portal/src/App.tsx`
- Create: `packages/portal/src/main.tsx`

**Interfaces:**
- Consumes: `@factory/core`, `@factory/asset-kit`, `@factory/asset-manager`, `@game/reference-duel-rules`, `@game/reference-duel-assets`, `@game/reference-duel-prototype`, `@factory/server` WebSocket 协议
- Produces:
  - `@game/reference-duel-app`: `ReferenceDuelApp: React.FC<{ mode: 'solo' | 'online'; roomCode?: string; nickname?: string; assetResolver: AssetResolver; stringResolver: StringResolver; onOpenAssetManager: () => void }>`
  - `@factory/portal`: 统一单源 SPA，路由 `/`、`/prototype/:gameId`、`/games/:gameId`、`/asset-manager/:gameId?`，以及 `pnpm --filter @factory/portal build` 生成给 `@factory/server` 托管的静态产物 `packages/portal/dist/`。

- [ ] **Step 1: 编写 `CardView` 双模式合成（Review Focus #5）与 `GameClient` 失败测试**

在 `card-and-client.test.tsx` 断言：
1. 占位模式：`CardView` 渲染程序化 SVG 占位与中性文案，游戏完整可点玩至 `MAIN` 阶段；
2. `artwork-only` 包模式：渲染插画 `<img>` 且卡面上同时保留费用角标、行内 `icon` 与 `strings.json` 覆写卡名；
3. `full-card` 包模式（Review Focus #5）：主卡面 DOM 中存在 `<img>` 且**不渲染**叠加文字节点（`queryByTestId('card-overlay-title') === null`），同时 `aria-label` 与点击/悬停打开的详情抽屉（`data-testid="card-inspector"`）完整展示覆写卡名与结构化数值；
4. `RulesDrawer` 展示 `public-summary.json` 经 `StringResolver` 插值后的中性/覆写条款；`QaBridgeBar` 导出合法 `bug-replay.json`。

- [ ] **Step 2: 运行测试确认失败**

Run: `pnpm --filter @game/reference-duel-app test`
Expected: FAIL（组件未实现）。

- [ ] **Step 3: 实现 `games/reference-duel/app` 2D 客户端组件**

严格通过 `AssetResolver` 与 `StringResolver` 渲染卡牌、行内图标、骰子面、指示物与版图子区域；单人模式本地调用 `referenceDuelDefinition` + `createRandomBot()`；联机模式连接同源 WebSocket（自动持久化 `seatToken` 至 `sessionStorage`/`localStorage` 支持刷新重连）；内嵌“切换/管理资源包”抽屉入口。

- [ ] **Step 4: 实现 `packages/portal` 统一单源聚合站与生产构建**

配置 `vite.config.ts`（开发期 `/ws` 代理至 `@factory/server`），在 `game-registry.ts` 注册 `reference-duel`（绑定规则摘要、槽位、真实占位预览函数、原型组件与正式应用组件），串联 `/`、`/prototype/:gameId`、`/games/:gameId`、`/asset-manager/:gameId?` 路由。

- [ ] **Step 5: 运行组件测试、类型检查、Lint 与全仓构建**

Run: `pnpm --filter @game/reference-duel-app test && pnpm typecheck && pnpm lint && pnpm build`
Expected: PASS（0 报错，生成 `packages/portal/dist/`）。

- [ ] **Step 6: 检查点（若已授权 Git 提交则提交）**

`feat(portal,app): add reference-duel 2D client and single-origin portal hub`

---

### Task 9: M1 全链路 Playwright 端到端验证与统一验收脚本

**Files:**
- Create: `playwright.config.ts`
- Create: `tests/e2e/prototype-flow.spec.ts`
- Create: `tests/e2e/resource-pack-lifecycle.spec.ts`
- Create: `tests/e2e/multiplayer-hidden-info.spec.ts`
- Create: `scripts/verify-m1.mjs`

**Interfaces:**
- Consumes: Task 1~8 全部产出的 `packages/portal/dist/`、`packages/server`、`@factory/asset-kit` (`generateMockPacks`)
- Produces:
  - `pnpm verify:m1` 一键全量门禁命令（顺序执行：`typecheck` → `lint` → `check-clause-coverage` → 全部 Vitest 单测与 1,000 局 Fuzz → `build` → Playwright E2E，并确保测试启动的服务进程在退出时干净关闭无残留）

- [ ] **Step 1: 编写 3 个端到端验收测试与 `playwright.config.ts`**

在 `playwright.config.ts` 配置通过 `webServer` 启动编译后的 `@factory/server`（托管 `packages/portal/dist/`），并实现 3 个用例：
1. `prototype-flow.spec.ts`：访问 `/prototype/reference-duel`，完成至少 1 完整回合点击操作、切换视角、导出 Replay JSON 并断言不含 `data:image`。
2. `resource-pack-lifecycle.spec.ts`（覆盖 Review Focus #1 & #5）：
   - 先访问 `/games/reference-duel` 单人模式，验证零资源包占位模式可完整游玩 1 回合；
   - 访问同源 `/asset-manager/reference-duel`，利用 `generateMockPacks` 导入 `artwork-only` Mock `.tgp` 一键直导生效 → 回到 `/games/reference-duel` 验证卡面图片与 `strings.json` 覆写已热替换；
   - 切换导入 `full-card` Mock `.tgp` → 验证主卡面无叠加文字重影且详情抽屉数值完整；
   - 导入 `partial50` 残缺包 → 验证命中槽位显示图片、缺失槽位平滑回退占位；
   - 尝试导入篡改哈希 `.tgp` → 验证页面报明确错误且原激活包未损坏；
   - 卸载资源包 → 验证全部恢复占位模式。
3. `multiplayer-hidden-info.spec.ts`（覆盖 Review Focus #2 & #3）：
   - 开 2 个独立浏览器上下文（Context A & B）连接同一局房间；
   - 监听 Context A 的 WebSocket 收帧，断言所有帧内容均不含 Context B 手牌 `instanceId`；
   - 刷新 Context A 页面，验证凭本地 `seatToken` 自动恢复同一席位与手牌，并完成双方交替出招。

- [ ] **Step 2: 实现统一验证脚本 `scripts/verify-m1.mjs` 并在 `package.json` 绑定 `verify:m1`**

串联所有门禁，任一失败立即返回非零退出码，并在 `finally` 中回收子进程确保零进程残留。

- [ ] **Step 3: 运行全量 M1 验收门禁**

Run: `pnpm verify:m1`
Expected: PASS（Typecheck、ESLint 边界、条款覆盖 100%、全部单测 + 1,000 局 Fuzz、生产构建、Playwright 3 套 E2E 全部绿色通过）。

- [ ] **Step 4: 检查点（若已授权 Git 提交则提交）**

`test(e2e): add M1 end-to-end verification suite and unified verify:m1 gate`

---

## Self-Review Check (已执行)

1. **Spec 覆盖核对**：
   - 三层解耦与零双轨漂移 → Task 1 (ESLint 边界) + Task 2 (`@factory/core`) + Task 4 (`reference-duel/rules`) + Task 8 (`app` 只读消费)
   - 严格去主题化（1A）与零版权资产 → Task 1 (`.gitignore` & 禁静态图片) + Task 3 (`StringResolver`) + Task 4 (`clauses.json`/`slots.json` 全中性代号) + Task 9 (E2E 验证)
   - 全品类 10 类桌游槽位（2A）与双模式 `full-card`/`artwork-only` + 热区版图（3A）→ Task 3 + Task 4 + Task 7 + Task 8 + Task 9
   - 统一单源聚合站（4A）→ Task 6 + Task 7 + Task 8 (`/`, `/prototype/:gameId`, `/games/:gameId`, `/asset-manager/:gameId?`)
   - 阶段 C1 交互原型模板 → Task 5 + Task 8 (`/prototype/:gameId`) + Task 9 (`prototype-flow.spec.ts`)
   - 单人打 Bot + 联机隐藏信息裁剪 + `seatToken` 重连 + Replay 导出 → Task 2 + Task 6 + Task 8 + Task 9
   - 自动化流水线 CLI + 版权文本查重 + 5 个 Antigravity Skills → 明确拆分至独立 **M2 计划**（避免单计划过载且确保 M2 锚定 M1 实测通过的契约）。
2. **接口一致性核对**：`@factory/core`、`@factory/asset-kit`、`@factory/server`、`@factory/asset-manager`、`@game/reference-duel-*` 名称与导出签名在 Task 1~9 间完全一致。
3. **Review Focus 闭环**：5 条高风险故障形态已全部映射到对应任务的显式测试断言中。
