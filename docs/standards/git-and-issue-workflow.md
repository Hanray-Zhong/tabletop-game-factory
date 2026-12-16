# Git、Worktree、Issue/PR 与版本发布规范（Git & Release Standard）

- **版本**：v1.0（已批准）
- **适用范围**：本仓库内所有人工与 AI Agent 的本地开发、分支协作、Issue/PR 流转、未来定时自动修单及版本发布流程。

---

## 1. 核心铁律：全量 Worktree 开发与洁净 `main`

1. **`main` 永远保持干净与门禁全绿**：
   - 主工作区根目录（`<repo-root>`）**始终停留在干净的 `main` 分支**，仅用于只读查看、合并验收、发布打标与随时启动最新稳定版试玩；
   - 严禁直接在 `main` 上开发或提交未验收改动，严禁对 `main` 执行 `push --force` 或重写历史。
2. **任何修改一律使用独立 Git Worktree**：
   - 无论单人需求、小 Bug 修复、文档更新、并发多任务还是未来自动修单，**一律从最新 `main` 创建独立分支与独立 Worktree**：
     - 目录统一放在 `.worktrees/<branch-slug>`（已纳入 `.gitignore`，绝不入库）；
     - 创建示例：`git worktree add .worktrees/feat-m1.1 -b feat/m1.1 main`；
     - 合并回 `main` 且合并后复跑全量门禁通过后，再清理 Worktree 与已合并分支：`git worktree remove .worktrees/<branch-slug>` + `git branch -d <branch>`。
3. **分支命名规范**：
   - 功能与平台升级：`feat/<scope>`（如 `feat/m1.1-platform-upgrade`）
   - 缺陷修复：`fix/<scope>` 或 `fix/issue-<N>`
   - 新桌游生产：`game/<game-id>`
   - 纯文档与规范：`docs/<topic>`
   - 发布准备：`release/v<X.Y.Z>`

---

## 2. 提交与隐私安全纪律

1. **Conventional Commits 规范**：
   - 格式：`<type>(<scope>): <subject>`（如 `feat(portal): add shelf home and room lobby`、`fix(server): reject non-loopback local pack read`、`game(ref-duel): upgrade canvas stage effects`、`docs(standards): add git and release workflow`）；
   - 单次提交只做一件可独立审阅的事；合并前审阅 `git diff` 与 `git status --short`。
2. **防私有文件泄漏**：
   - 禁止 `git add .` 盲暂存；只显式暂存任务改动文件；
   - `.gitignore` 必须永久覆盖 `inputs/`、`*.local.*`、`*.sqlite`、`data/`、`.worktrees/`、`.superpowers/`、`dist/`、`node_modules/`、`.venv/`，并由 `.agents/hooks/git-guard.mjs` 做确定性二次拦截。

---

## 3. Issue 管理与阶段 D 回流规范

### 3.1 标准化 Issue 模板（`.github/ISSUE_TEMPLATE/`）
M1.1 随仓库落地 3 类模板：
1. **缺陷报告（`bug_report.yml`）**：强制提供所属 `gameId`（或平台模块）、问题现象、**游戏内导出的 `bug-replay.json`（或复现种子与操作步骤）**、是否使用自定义 `.tgp` 资源包（严禁上传版权图片附件！）。
2. **新桌游生产需求（`new_game.yml`）**：目标中性代号 `gameId`、抽象品类与人数范围、预期渲染方向、本地 `inputs/` 准备状态核对。
3. **平台功能增强（`feature_request.yml`）**：背景痛点、预期行为与影响范围。

### 3.2 标签状态机
- 分类标签：`type:bug`、`type:feature`、`type:new-game`、`type:docs`
- 流转标签：
  - `status:needs-triage`（所有新 Issue 默认状态，等待人工分诊）
  - **`status:ai-ready`（唯一允许 AI 自动领单的白名单标签，只能由仓库所有者手动贴标）**
  - `status:ai-in-progress`（AI 领单时加锁，防止重复拉取）
  - `status:needs-human`（自动修复触发 5 轮/连续 2 轮无收敛熔断时移交人工）

---

## 4. PR 创建、审阅与合并规范

1. **PR 模板（`.github/pull_request_template.md`）**：
   - 必须包含：关联 Issue（`Closes #<N>`）、改动摘要（按三层/模块列出）、实际运行的验证门禁结果（`build` / `typecheck` / `lint` / `clause-coverage` / `vitest` / `playwright`）、兼容性影响（是否涉及 `.tgp` `schemaVersion` 或 SQLite Schema 变更）、回滚说明。
2. **合并门禁与策略**：
   - 一个 Issue / 一个聚焦里程碑对应一个 PR；
   - 合并前置条件：全量门禁绿色 + 独立代码审阅无未解决 Critical/Important 缺陷 + 人工明确批准；
   - 合并方式：推荐 **Squash Merge**（单 Issue 聚焦 PR）或 Fast-Forward/Linear Merge（多阶段里程碑），合并后立即删除远端特性分支并清理本地 Worktree。
3. **远端操作授权铁律**：
   - 未获用户明确指令前，Agent **不得**执行 `git push`、创建/修改/关闭 Issue、创建/合并 PR、打 Tag 或发布 Release。

---

## 5. 定时拉取 Issue 自动修复规范（绑定 GitHub 远端后于 M2 启用）

支持通过 Antigravity `/schedule` 定时调度 + `gh` CLI 定期巡检并自动修复可复现 Issue，但必须严格执行以下 **4 条安全红线**：

1. **白名单标签门禁**：仅拉取带有 `status:ai-ready` 且不含 `status:ai-in-progress` / `status:needs-human` 的 Issue，杜绝任意外部 Issue 注入提示词或空耗配额。
2. **隔离 Worktree + 仅开 Draft PR，绝不自动合入 `main`**：
   - 为目标 Issue 创建 `.worktrees/fix-issue-<N>`；
   - 若 Issue 附带 `bug-replay.json`，先转为最小失败回归单测（RED）再修复至全量门禁通过（GREEN）；
   - 仅推送分支并创建 **Draft PR**（关联 `Closes #<N>`），在 Issue 评论贴出验证结果等待人工审阅合并。
3. **强制复用 5 轮熔断器**：单 Issue 自动修复达 5 轮或连续 2 轮失败签名无收敛，立即停止并移除 `status:ai-ready`、贴上 `status:needs-human`、评论诊断摘要交人工处理。
4. **并发与幂等限制**：单次定时触发最多处理 1~2 个 Issue，领单即打 `status:ai-in-progress` 锁避免相邻调度撞车。

---

## 6. 版本发布与发布文档规范（Git Tag + GitHub Release）

### 6.1 版本号策略（Semantic Versioning）
- **平台主版本线**：采用 `vMAJOR.MINOR.PATCH` Annotated Tag（`git tag -a v0.2.0 -m "Release v0.2.0"`）：
  - `0.x.y` 为早期平台演进期（如 M1 底座 `v0.1.0`、M1.1 平台与 60fps 舞台升级 `v0.2.0`、M2 自动化流水线 MVP `v0.3.0`）；
  - 达到稳定公开交付标准后升至 `v1.0.0`，之后严格遵守 `MAJOR`（破坏性契约变更）、`MINOR`（向下兼容新特性/新游戏）、`PATCH`（缺陷修复）。
- **单款桌游独立演进（可选）**：当单款桌游需独立发版修规则时，可使用命名空间标签 `game/<game-id>/v<X.Y.Z>`，避免频繁抬升平台主版本。

### 6.2 发布前硬门禁与 GitHub Release 产物红线
- 必须基于**干净且全量门禁全绿的 `main` 提交**打 Tag 与创建 GitHub Release；
- **允许附带的 Release 资产**：编译打包后的平台自托管归档（`portal` + `server`）、`SHA256SUMS.txt` 完整性校验表、以及**零版权中性槽位契约导出**（各游戏 `slots.json` 打包，方便玩家离线制作 `.tgp` 资源包）；
- **严禁附带的资产（1A 红线）**：任何官方版权图片/模型/PDF、`inputs/`、私有测试 `.tgp` 包、用户 `*.local.sqlite` 数据库文件或密钥配置。

### 6.3 发布文档双层规范
1. **根目录滚动总日志 `CHANGELOG.md`**（遵循 *Keep a Changelog* 规范）：
   - 顶部常驻 `## [Unreleased]` 区块，每次合并重要 PR 时同步追加；
   - 按 `Added`（新增）、`Changed`（变更）、`Fixed`（修复）、`Security`（安全）、`Breaking Changes`（破坏性变更）分组，每条注明关联 Issue/PR 编号，并**显式标注 `.tgp` `schemaVersion` 与 SQLite Schema 是否有变动**。
2. **版本发布说明 `docs/releases/vX.Y.Z.md`**（同时直接作为 GitHub Release 正文）：
   - 固定包含 6 个标准章节：
     1. **版本摘要与核心亮点**；
     2. **升级与迁移指引**（含 `.tgp` 契约兼容性、数据库表迁移与配置项变化）；
     3. **包含的桌游与槽位契约变更**；
     4. **门禁验证摘要**（`build` / `typecheck` / `lint` / 条款覆盖 / 千局 Fuzz / E2E 实测记录）；
     5. **已知限制与遗留风险**；
     6. **关联 Issue / PR 与校验哈希说明**。
3. **发布审批边界**：Agent 可在发布准备 Worktree 中起草更新 `CHANGELOG.md` 与 `docs/releases/vX.Y.Z.md`，但**创建 Annotated Tag、推送 Tag 与调用 `gh release create`** 必须由用户明确授权后执行。
