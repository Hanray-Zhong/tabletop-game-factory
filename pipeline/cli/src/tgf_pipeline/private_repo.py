"""Scaffold a clean standalone `private-mod` game Monorepo (`init-private-repo`)."""

from __future__ import annotations

import json
import re
from pathlib import Path
from typing import Any

from tgf_pipeline.mod_repo_registry import (
    precheck_user_config_path,
    read_user_config,
    register_mod_repo_in_user_config,
    validate_mod_repo_alias,
)
from tgf_pipeline.paths import (
    PRIVATE_REPO_CONFIG_FILE,
    is_public_platform_repo,
    user_config_file_path,
)
from tgf_pipeline.platform_link import link_platform, validate_platform_root
from tgf_pipeline.state.store import atomic_write_text

REPO_NAME_RE = re.compile(r"\A[a-z0-9][a-z0-9._-]{0,62}\Z")

_PRIVATE_GITIGNORE = """# 依赖与构建产物
node_modules/
dist/
.vite/
.venv/
__pycache__/
.pytest_cache/
.ruff_cache/

# 私有原始素材、本机状态、本机 SDK 链接、打包产物与工作树（严禁提交至 Git）
inputs/
data/
.worktrees/
.tgf-sdk/
*.local.*
*.sqlite
*.tgp
*.tgm

# 操作系统与编辑器临时文件
.DS_Store
._*
"""

_PRIVATE_PNPM_WORKSPACE_REGISTRY = """packages:
  - 'games/*/*'
"""

_PRIVATE_PNPM_WORKSPACE_LOCAL = """packages:
  - 'games/*/*'
overrides:
  '@factory/core': 'link:.tgf-sdk/core'
  '@factory/asset-kit': 'link:.tgf-sdk/asset-kit'
"""

_PRIVATE_TSCONFIG_BASE = """{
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

_PRIVATE_AGENTS_MD = """# 私有桌游 Mod 仓库宪章（`private-mod`）

本仓库为独立私有桌游 Monorepo，消费公开平台仓导出的 `@factory/core` 与 `@factory/asset-kit` SDK，
并由平台确定性 CLI（`tgf-pipeline`）以 `private-mod` 双轨合规模式驱动开发与 `.tgm` 打包。

## 1. `private-mod` 合规红线（必守）

- **允许**：语义化 kebab-case `gameId`、正式中文译名、简明机制描述与贴合主题的程序化占位图。
- **仍绝对禁止入库（硬拦截）**：任何官方原图/扫描图（`.png/.jpg/.webp/.gif/.tif`）、
  原始规则书 `.pdf`、官方 3D 模型（`.glb/.gltf/.hdr/.exr`）、音频、
  私有输入 `inputs/`、`data/`、`*.local.*`、`*.sqlite`，以及打包产物 `*.tgp` / `*.tgm`。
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

_PRIVATE_ESLINT_CONFIG = """import tseslint from 'typescript-eslint';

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

_PRIVATE_README_MD = """# {repo_name}

私有桌游 Mod 开发仓库（`private-mod` 模式），与公开平台仓配合通过 `.tgm` + `.tgp` 双包运行期装配。

## 快速开始（支持任意目录分离存放，无需与平台仓共用父目录）

1. 将私有规则书与参考素材放入已 `.gitignore` 的 `inputs/<game-id>/`（绝不提交至 Git）。
2. 在平台仓执行一次 `pnpm --filter @factory/core --filter @factory/asset-kit build`。
3. 在本仓绑定本机任意位置的平台仓（可加 `--save-user-default`
   写入 `~/.config/tabletop-game-factory/config.json`）并安装依赖：

```bash
export TGF_PLATFORM_ROOT=/path/to/your/tabletop-game-factory
"$TGF_PLATFORM_ROOT/pipeline/cli/.venv/bin/tgf-pipeline" \\
  --repo-root . link-platform --platform-root "$TGF_PLATFORM_ROOT" --save-user-default
pnpm install
```

4. 使用平台 `tgf-pipeline` 驱动开发与打包（自动读取 `TGF_PLATFORM_ROOT` /
   `.tgf-repo.local.json` / 用户默认配置）：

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

_FALLBACK_CLAUSE_SCRIPT = """import fs from 'node:fs';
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


def _read_pkg_caret_version(pkg_dir: Path, fallback: str = "^0.1.0") -> str:
    pkg_json = pkg_dir / "package.json"
    if pkg_json.is_file():
        try:
            ver = json.loads(pkg_json.read_text(encoding="utf-8")).get("version")
            if isinstance(ver, str) and ver.strip():
                return f"^{ver.strip()}"
        except (OSError, ValueError):
            pass
    return fallback


def _resolve_sdk_specifiers(
    platform_root: Path | None,
) -> dict[str, str]:
    """Return clean SemVer SDK specifiers (decoupled from any sibling filesystem layout)."""
    if platform_root is None:
        module_platform = Path(__file__).resolve().parents[4]
        return {
            "@factory/core": _read_pkg_caret_version(module_platform / "packages" / "core"),
            "@factory/asset-kit": _read_pkg_caret_version(
                module_platform / "packages" / "asset-kit"
            ),
        }
    resolved_platform = platform_root.expanduser().resolve()
    core_dir = resolved_platform / "packages" / "core"
    kit_dir = resolved_platform / "packages" / "asset-kit"
    if not core_dir.is_dir() or not kit_dir.is_dir():
        raise FileNotFoundError(
            f"Invalid --platform-root {resolved_platform}: expected packages/core and "
            "packages/asset-kit directories"
        )
    return {
        "@factory/core": _read_pkg_caret_version(core_dir),
        "@factory/asset-kit": _read_pkg_caret_version(kit_dir),
    }


def _load_clause_coverage_script(platform_root: Path | None) -> str:
    candidates: list[Path] = []
    if platform_root is not None:
        script_path = (
            platform_root.expanduser().resolve() / "scripts" / "check-clause-coverage.mjs"
        )
        candidates.append(script_path)
    module_platform = Path(__file__).resolve().parents[4]
    candidates.append(module_platform / "scripts" / "check-clause-coverage.mjs")
    for candidate in candidates:
        if candidate.is_file():
            return candidate.read_text(encoding="utf-8")
    return _FALLBACK_CLAUSE_SCRIPT


def _dump_json(payload: dict[str, Any]) -> str:
    return json.dumps(payload, indent=2, ensure_ascii=False) + "\n"


def init_private_repo(
    target_dir: Path,
    *,
    platform_root: Path | None = None,
    repo_name: str | None = None,
    force: bool = False,
    register_mod_repo: bool = False,
) -> dict[str, Any]:
    """Scaffold a standalone private-mod game Monorepo ready for `tgf-pipeline` and `pack-mod`."""
    resolved_target = target_dir.expanduser().resolve()
    if is_public_platform_repo(resolved_target):
        raise ValueError(
            f"Refusing to scaffold private-mod repo inside public platform repo: {resolved_target}"
        )

    final_name = (repo_name or resolved_target.name).strip().lower()
    if not REPO_NAME_RE.fullmatch(final_name):
        raise ValueError(
            f"Invalid repo name {final_name!r}: must match ^[a-z0-9][a-z0-9._-]{{0,62}}$"
        )

    if platform_root is not None:
        validate_platform_root(platform_root)
    if register_mod_repo:
        validate_mod_repo_alias(final_name)
        user_cfg = user_config_file_path()
        precheck_user_config_path(user_cfg)
        read_user_config(user_cfg)
    sdk_specifiers = _resolve_sdk_specifiers(platform_root)
    sdk_mode = "local-link" if platform_root is not None else "registry"
    resolved_target.mkdir(parents=True, exist_ok=True)

    root_pkg: dict[str, Any] = {
        "name": final_name,
        "version": "0.1.0",
        "private": True,
        "type": "module",
        "scripts": {
            "build": "pnpm -r --if-present build",
            "typecheck": "pnpm -r --if-present typecheck",
            "lint": "eslint --max-warnings 0 games",
            "test": "vitest run",
        },
        "dependencies": dict(sdk_specifiers),
        "devDependencies": {
            "@types/node": "^22.0.0",
            "@types/react": "^19.0.0",
            "@types/react-dom": "^19.0.0",
            "eslint": "^10.0.0",
            "jsdom": "^26.0.0",
            "react": "^19.0.0",
            "react-dom": "^19.0.0",
            "typescript": "^5.9.0",
            "typescript-eslint": "^8.25.0",
            "vitest": "^3.2.0",
        },
    }

    tgf_repo_cfg: dict[str, Any] = {
        "schemaVersion": 1,
        "defaultProfile": "private-mod",
        "sdkMode": sdk_mode,
        "sdkVersion": sdk_specifiers["@factory/core"],
        "sdkSpecifiers": dict(sdk_specifiers),
    }

    workspace_yaml = (
        _PRIVATE_PNPM_WORKSPACE_LOCAL
        if platform_root is not None
        else _PRIVATE_PNPM_WORKSPACE_REGISTRY
    )
    planned: dict[Path, str] = {
        resolved_target / ".gitignore": _PRIVATE_GITIGNORE,
        resolved_target / PRIVATE_REPO_CONFIG_FILE: _dump_json(tgf_repo_cfg),
        resolved_target / "pnpm-workspace.yaml": workspace_yaml,
        resolved_target / "package.json": _dump_json(root_pkg),
        resolved_target / "tsconfig.base.json": _PRIVATE_TSCONFIG_BASE,
        resolved_target / "eslint.config.mjs": _PRIVATE_ESLINT_CONFIG,
        resolved_target / "AGENTS.md": _PRIVATE_AGENTS_MD,
        resolved_target / "README.md": _PRIVATE_README_MD.format(repo_name=final_name),
        resolved_target / "scripts" / "check-clause-coverage.mjs": _load_clause_coverage_script(
            platform_root
        ),
        resolved_target / "games" / ".gitkeep": "",
    }

    created: list[str] = []
    skipped: list[str] = []
    for file_path, content in planned.items():
        rel = file_path.relative_to(resolved_target).as_posix()
        if file_path.exists() and not force:
            skipped.append(rel)
            continue
        atomic_write_text(file_path, content)
        created.append(rel)

    platform_link_result: dict[str, Any] | None = None
    registered_mod_repo: dict[str, Any] | None = None
    if platform_root is not None:
        platform_link_result = link_platform(
            resolved_target,
            platform_root=platform_root,
            register_mod_repo=register_mod_repo,
            mod_repo_alias=final_name if register_mod_repo else None,
        )
        if register_mod_repo and platform_link_result.get("registeredModRepoAlias"):
            registered_mod_repo = {
                "configPath": platform_link_result["userConfigPath"],
                "alias": platform_link_result["registeredModRepoAlias"],
                "repoPath": platform_link_result["registeredModRepoPath"],
                "defaultModRepo": platform_link_result["defaultModRepo"],
                "isDefault": (
                    platform_link_result["defaultModRepo"]
                    == platform_link_result["registeredModRepoAlias"]
                ),
            }
    elif register_mod_repo:
        registered_mod_repo = register_mod_repo_in_user_config(
            repo_root=resolved_target,
            alias=final_name,
        )

    return {
        "ok": True,
        "repoName": final_name,
        "targetDir": str(resolved_target),
        "defaultProfile": "private-mod",
        "sdkMode": sdk_mode,
        "sdkSpecifiers": sdk_specifiers,
        "platformLink": platform_link_result,
        "registeredModRepo": registered_mod_repo,
        "createdFiles": created,
        "skippedFiles": skipped,
    }
