# 贡献指南（Contributing Guide）

欢迎参与 **Tabletop Game Factory** 的建设。在提交 Issue 或 Pull Request 前，请先阅读仓库根宪章 [AGENTS.md](AGENTS.md) 与 [docs/standards/git-and-issue-workflow.md](docs/standards/git-and-issue-workflow.md)。

## 1. 不可触碰的贡献红线

1. **1A 严格去主题化与零版权资产**：
   - 严禁在任何源码、JSON 契约、测试、文档、截图或提交信息中包含商业桌游/平台名称、官方图片/模型/PDF、原版规则正文或原版卡名/角色名。
   - 游戏内实体与文案必须使用中性代号与 `{{KEY}}` 模板键，界面与默认中性文案统一采用简体中文（`zh-CN`）。
2. **三层边界与单文件规模**：
   - 严格遵守规则层（纯 TS 零 React/DOM）、资源层（零版权占位 + `.tgp` 契约）、应用层（只读调用引擎 + 1B 全视口 `mount()`）三层隔离。
   - 手工维护的源代码文件不得超过 **500 物理行**（测试、文档、配置与锁文件除外）。
3. **私有文件零入库**：
   - 严禁暂存或提交 `inputs/`、`data/`、`.worktrees/`、`.venv/`、`*.local.*`、`*.sqlite` 或本地 IDE 配置。

## 2. 开发工作流（Worktree 优先）

保持本地 `main` 分支干净，所有功能开发与缺陷修复均在独立 Git Worktree 中进行：

```bash
# 1. 创建独立 Worktree
git worktree add -b feat/<short-slug> .worktrees/feat-<short-slug> main
cd .worktrees/feat-<short-slug>

# 2. 安装依赖（Node + Python 3.13）
pnpm install --frozen-lockfile
uv --no-python-downloads sync --project pipeline/cli

# 3. 编写失败测试 -> 实现最小改动 -> 运行全量验证
pnpm verify:m2
```

## 3. 提交规范与 PR 验收清单

- 提交信息遵循 Conventional Commits（如 `feat(core): ...`、`fix(portal): ...`、`docs: ...`、`chore(ci): ...`）。
- 发起 PR 前请确认以下全部通过：
  - `pnpm verify:m2` 全 7 阶段通过（含 `ruff`、`pytest`、跨语言哈希与 Hook 架构测试、`reference-duel` 1A 版权门禁及完整 6 阶段 `pnpm verify:m1`）；
  - 如有行为或 Schema 变动，同步更新对应单测与 [CHANGELOG.md](CHANGELOG.md)；
  - 无多余调试日志、个人绝对路径或残留后台进程。

## 4. 行为准则

所有参与者请共同遵守 [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)；若涉及安全漏洞请查阅 [SECURITY.md](SECURITY.md) 私密上报。
