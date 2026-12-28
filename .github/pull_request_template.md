## 关联 Issue

Closes #

## 改动摘要（按三层 / 模块列出）

- **规则层（`rules/` / `@factory/core`）**：
- **资源层（`assets/` / `@factory/asset-kit` / `@factory/asset-manager`）**：
- **应用与服务层（`prototype/` / `app/` / `@factory/portal` / `@factory/server`）**：
- **规范、文档与 Harness**：

## 实际运行的验证门禁结果

请如实记录本次合并前在独立 Worktree 内实际执行的命令与结果（禁止勾选未执行项）：

- [ ] `pnpm build`：
- [ ] `pnpm typecheck`：
- [ ] `pnpm lint`（`--max-warnings 0`）：
- [ ] 文档防漂移检查（`pnpm check:docs`）：
- [ ] 条款覆盖率（`node scripts/check-clause-coverage.mjs <game-id>`）：
- [ ] `pnpm test`（Vitest）：
- [ ] Playwright E2E / `pnpm verify:m1`：
- [ ] 全量流水线门禁（`pnpm verify:m2`）：

## 兼容性影响

- **`.tgp` `schemaVersion` 是否变更**：否 / 是（说明迁移策略）
- **SQLite Schema 是否变更**：否 / 是（说明迁移策略）
- **其他破坏性接口变更**：无 / 有

## 回滚说明与自检清单

- **回滚方式**：
- [ ] 所有改动均在独立 Git Worktree（`.worktrees/<branch-slug>`）开发，主工作区保持干净 `main`
- [ ] 手工维护源码文件均 ≤ 500 物理行
- [ ] 已对照 `docs/standards/git-and-issue-workflow.md` §4.5 变更—文档同步矩阵更新受影响文档，且 `pnpm check:docs` 通过
- [ ] 严格遵守 1A 去主题化红线：零商业桌游/平台名、零官方图片/模型、零 `inputs/` / `data/` / `*.local.*` / `*.sqlite` 泄漏
- [ ] 已确认无残留本地 `packages/server` 或 `vite` 后台测试进程
