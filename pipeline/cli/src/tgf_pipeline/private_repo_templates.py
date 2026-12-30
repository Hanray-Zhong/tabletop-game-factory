"""Static scaffold templates for standalone `private-mod` game Monorepos."""

from __future__ import annotations

PRIVATE_GITIGNORE = """# 依赖与构建产物
node_modules/
dist/
.vite/
.venv/
__pycache__/
.pytest_cache/
.ruff_cache/

# 私有原始素材、本机状态、本机 SDK/Agent 软链、打包产物与工作树（严禁提交至 Git）
inputs/
data/
.worktrees/
.tgf-sdk/
.agents/skills
.agents/rules
*.local.*
*.sqlite
*.tgp
*.tgm

# 操作系统与编辑器临时文件
.DS_Store
._*
"""

PRIVATE_PNPM_WORKSPACE_REGISTRY = """packages:
  - 'games/*/*'
"""

PRIVATE_PNPM_WORKSPACE_LOCAL = """packages:
  - 'games/*/*'
overrides:
  '@factory/core': 'link:.tgf-sdk/core'
  '@factory/asset-kit': 'link:.tgf-sdk/asset-kit'
"""

PRIVATE_TSCONFIG_BASE = """{
  "compilerOptions": {
    "target": "ES2022",
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "esModuleInterop": true,
    "skipLibCheck": true,
    "resolveJsonModule": true,
    "isolatedModules": true,
    "forceConsistentCasingInFileNames": true
  }
}
"""

PRIVATE_AGENTS_MD = """# 私有桌游 Mod 仓库宪章（`private-mod`）

本仓库为独立私有桌游 Monorepo，消费公开平台仓导出的 `@factory/core` 与 `@factory/asset-kit` SDK，
并由平台确定性 CLI（`tgf-pipeline`）以 `private-mod` 双轨合规模式驱动开发与 `.tgm` 打包。

## 0. 新会话意图分诊、Skill 软链继承与人机分工（高于全局默认）

1. **纯问答 / 咨询**：直接简洁回答，**禁止**强行建 Issue、建 Worktree、执行 CLI 或套用全局
   `brainstorming`。
2. **新游戏 / 续跑 / 迭代**：自动启用经 `link-platform` 软链继承的
   `.agents/skills/tabletop-game-orchestrator/SKILL.md`、6 个阶段 Skill 与
   18 个工作区 Web/桌游领域 Skill（零全局依赖，项目级覆盖全局默认；
   仅 `/browser`、`/swarm`、联网检索、Tag/Release 及非白名单全局 Skill 需人工授权，
   破坏性 Git 操作绝对禁止）。
3. **口头确认即放行**：5 处人工触点（阶段 0 确认点 #1/#2 + 审批门 #1/#2/#3）由用户口头拍板，
   AI 自动代执行对应 `tgf-pipeline` 签核命令，绝不要求用户手敲 CLI。
4. **文档同步**：修改工作流、脚手架或规范时同步更新本仓 `README.md` 与 `AGENTS.md`。

## 1. `private-mod` 合规红线（必守）

- **允许**：语义化 kebab-case `gameId`、正式中文译名、简明机制描述与贴合主题的程序化占位图。
- **仍绝对禁止入库（硬拦截）**：任何官方原图/扫描图（`.png/.jpg/.webp/.gif/.tif`）、
  原始规则书 `.pdf`、官方 3D 模型（`.glb/.gltf/.hdr/.exr`）、音频、
  私有输入 `inputs/`、`data/`、`.worktrees/`、`.tgf-sdk/`、`.agents/skills`、`.agents/rules`、
  `*.local.*`、`*.sqlite`，以及打包产物 `*.tgp` / `*.tgm`。
- 正式官方美术与模型始终留在本机，游玩时通过平台「资源中心」打包 `.tgp` 本地注入。

## 2. 三层解耦与单文件规模

- `games/<game-id>/rules/`：纯 TS 确定性规则引擎（零 React/DOM/`node:fs`/`Math.random()`）。
- `games/<game-id>/assets/`：13 类 2D/3D `slots.json`、程序化占位与 `mount*SlotPreview`。
- `games/<game-id>/prototype/`（C1）与 `app/`（C2）：1B 全视口舞台，
  导出 `mount*` 返回 `{ update, unmount }`。
- 手工源码文件不得超过 **500 物理行**；默认界面与规则文案统一使用简体中文（`zh-CN`）。

## 3. 标准开发与 `.tgm` 发布流

1. 初始化新游戏：`tgf-pipeline --repo-root . init --profile private-mod --game <slug>`
   （可附 `--input-dir inputs/<slug>` 登记私有输入映射）；
2. 阶段 A → 人工审批门 #1 → 阶段 B 规则引擎（100% 条款覆盖 + 千局 Fuzz）→ 阶段 C1 空间原型；
3. C1 确定性门禁与打包：`tgf-pipeline --repo-root . run-gate --game <slug> --stage C1`
   （自动串联构建、单测、`pack-mod --prototype-only`、真实货架 `.tgm` E2E 与截图核验）；
4. 过审批门 #2 后完成阶段 C2 正式应用，
   打包发布：`tgf-pipeline --repo-root . pack-mod --game <slug> --version 0.2.0`；
5. 每次验收收口后运行 `tgf-pipeline --repo-root . check-closure --check-github` 验签零残留。
"""

PRIVATE_ESLINT_CONFIG = """import tseslint from 'typescript-eslint';

const STATIC_ASSET_EXTENSIONS = [
  'png', 'jpg', 'jpeg', 'webp', 'gif', 'tif', 'tiff',
  'pdf', 'glb', 'gltf', 'hdr', 'exr', 'mp3', 'wav', 'ogg', 'tgp', 'tgm',
];
const STATIC_ASSET_PATTERNS = STATIC_ASSET_EXTENSIONS.flatMap((ext) => [
  `*.${ext}`,
  `**/*.${ext}`,
  `*.${ext}?*`,
  `**/*.${ext}?*`,
]);
const STATIC_ASSET_RESTRICTION = {
  group: STATIC_ASSET_PATTERNS,
  message:
    '禁止静态导入官方图片/PDF/3D 模型/音频或 .tgp/.tgm 归档；请通过 AssetResolver 运行期注入。',
};

export default tseslint.config(
  {
    ignores: [
      '**/dist/**',
      '**/node_modules/**',
      '**/.venv/**',
      '.worktrees/**',
      '.tgf-sdk/**',
      '.agents/skills/**',
      '.agents/rules/**',
      'data/**',
      'inputs/**',
    ],
  },
  ...tseslint.configs.recommended,
  {
    files: ['games/*/*/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': ['error', { patterns: [STATIC_ASSET_RESTRICTION] }],
    },
  },
  {
    files: ['games/*/rules/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'react', message: '规则层严禁依赖 react。' },
            { name: 'react-dom', message: '规则层严禁依赖 react-dom。' },
            { name: '@factory/asset-manager', message: '规则层严禁依赖 @factory/asset-manager。' },
            { name: '@factory/portal', message: '规则层严禁依赖 @factory/portal。' },
          ],
          patterns: [
            {
              group: ['react/*', 'react-dom/*', '@factory/asset-manager/*', '@factory/portal/*'],
              message: '规则层严禁依赖 UI 或平台门户子路径。',
            },
            STATIC_ASSET_RESTRICTION,
          ],
        },
      ],
    },
  },
  {
    files: ['games/*/app/**/*.{ts,tsx}', 'games/*/prototype/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          paths: [
            { name: 'node:fs', message: '应用与原型层严禁导入 node:fs。' },
            { name: 'node:fs/promises', message: '应用与原型层严禁导入 node:fs/promises。' },
            { name: 'fs', message: '应用与原型层严禁导入 fs。' },
          ],
          patterns: [
            {
              group: ['**/rules/kb', '**/rules/kb/*', '**/rules/kb/**', 'games/*/rules/kb/**'],
              message: '应用与原型层严禁直接导入 rules/kb 文件。',
            },
            STATIC_ASSET_RESTRICTION,
          ],
        },
      ],
    },
  },
);
"""

PRIVATE_README_MD = """# {repo_name}

私有桌游 Mod 开发仓库（`private-mod` 模式），与公开平台仓配合通过 `.tgm` + `.tgp` 双包运行期装配。

## 30 秒通过对话开发私有桌游

日常开发与迭代**无需手敲 `tgf-pipeline` 命令行**：完成首次 `link-platform` 后，
本仓会自动通过软链继承平台仓的 `.agents/skills`（含入口总控 `tabletop-game-orchestrator`、
6 个阶段 Skill 与 18 个工作区 Web/桌游领域 Skill）与 `.agents/rules`。
无论你在本私有仓还是公开平台仓开启新对话，直接提出需求（如“把 `inputs/<slug>` 做成新桌游”
或“放行 Gate #1”）即可，AI 会自动探测状态机、跑门禁并代执行签核。

## 首次环境绑定（支持任意目录分离存放，无需与平台仓共用父目录）

1. 将私有规则书与参考素材放入已 `.gitignore` 的 `inputs/<game-id>/`（绝不提交至 Git）。
2. 在平台仓执行一次 `pnpm --filter @factory/core --filter @factory/asset-kit build`。
3. 在本仓绑定本机任意位置的平台仓（同步生成已忽略的 `.tgf-repo.local.json`、`.tgf-sdk/`
   及 `.agents/skills` / `.agents/rules` 软链；可加 `--save-user-default`
   写入 `~/.config/tabletop-game-factory/config.json`）并安装依赖：

```bash
export TGF_PLATFORM_ROOT=/path/to/your/tabletop-game-factory
"$TGF_PLATFORM_ROOT/pipeline/cli/.venv/bin/tgf-pipeline" \\
  --repo-root . link-platform --platform-root "$TGF_PLATFORM_ROOT" --save-user-default
pnpm install
```

## 底层 CLI 参考（日常由 AI 自动代执行）

```bash
# 初始化游戏（自动读取 .tgf-repo.json 默认 private-mod）
tgf-pipeline --repo-root . init --game my-game --input-dir inputs/my-game

# 阶段 C1 统一门禁（自动执行构建、单测、pack-mod --prototype-only 与货架实机 E2E）
tgf-pipeline --repo-root . run-gate --game my-game --stage C1

# 阶段 C2 打包完整游戏 .tgm（自动沿用已绑定的平台仓路径）
tgf-pipeline --repo-root . pack-mod --game my-game --version 0.2.0

# 任务收口零残留验签（有未清理 Worktree/分支/Open PR 时返回非零退出码）
tgf-pipeline --repo-root . check-closure --check-github
```
"""

FALLBACK_CLAUSE_SCRIPT = """import fs from 'node:fs';
import path from 'node:path';

const TEST_FILE_RE = /\\.(ts|tsx|mjs)$/i;
const CLAUSE_TAG_RE = /\\[([A-Za-z0-9._-]+)\\]/g;

function walk(dirPath) {
  if (!fs.existsSync(dirPath)) return [];
  const out = [];
  for (const entry of fs.readdirSync(dirPath, { withFileTypes: true })) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) out.push(...walk(full));
    else if (entry.isFile() && TEST_FILE_RE.test(entry.name)) out.push(full);
  }
  return out;
}

const ids = process.argv.slice(2).filter((a) => a !== '--all');
if (ids.length === 0) {
  console.error('[clause-coverage] Usage: node scripts/check-clause-coverage.mjs <game-id>');
  process.exit(1);
}
let ok = true;
for (const gid of ids) {
  const rulesDir = path.resolve(process.cwd(), 'games', gid, 'rules');
  const clausesPath = path.join(rulesDir, 'kb', 'clauses.json');
  if (!fs.existsSync(clausesPath)) {
    console.error(`[clause-coverage] Missing ${clausesPath}`);
    ok = false;
    continue;
  }
  const raw = JSON.parse(fs.readFileSync(clausesPath, 'utf8'));
  const testable = (raw.clauses ?? []).filter((c) => c && c.testable !== false && c.clauseId);
  const tagged = new Set();
  for (const file of walk(path.join(rulesDir, 'tests'))) {
    const src = fs.readFileSync(file, 'utf8');
    for (const m of src.matchAll(CLAUSE_TAG_RE)) if (m[1]) tagged.add(m[1]);
  }
  const missing = testable.filter((c) => !tagged.has(c.clauseId));
  console.log(`[clause-coverage] ${gid}: ${testable.length - missing.length}/${testable.length}`);
  if (missing.length > 0) {
    console.error(`[clause-coverage] Uncovered: ${missing.map((c) => c.clauseId).join(', ')}`);
    ok = false;
  }
}
process.exit(ok ? 0 : 1);
"""
