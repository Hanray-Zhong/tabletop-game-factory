# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> 每条变更需注明关联 Issue/PR（如适用），并显式标注 `.tgp` `schemaVersion` 与 SQLite Schema 是否有变动。

## [Unreleased]

### Added
- 落盘三大核心工程规范：`docs/standards/ai-workflow-spec.md`、`docs/standards/game-presentation-spec.md`、`docs/standards/git-and-issue-workflow.md`。
- 新增 `.github/ISSUE_TEMPLATE/{bug_report,new_game,feature_request}.yml` 与 `.github/pull_request_template.md`。
- `.gitignore` 与 `.agents/hooks/git-guard.mjs` 纳入 `data/` 与 `.worktrees/` 防误暂存拦截。

### Changed
- 同步更新根目录 `AGENTS.md`、子目录 `AGENTS.md` 与主设计文档，接入全量 Worktree 开发铁律、简体中文 `zh-CN` 标准语言、1B 全视口接管、`mount()` 热更新契约、13 类 3D `.tgp` 与 S2 本机目录存储规范。
- 契约兼容性标注：本条规范与模板准备阶段暂未变更 `.tgp` `schemaVersion`（仍为 `1`）与 SQLite Schema。

## [0.1.0] - 2026-12-16

### Added
- **M1 共享底座落地**：
  - `@factory/core`：纯 TS 确定性规则引擎状态机契约、Seeded PRNG、canonical JSON 状态哈希、Random/Heuristic Bot、Replay 导出校验与千局 Fuzz 测试器。
  - `@factory/asset-kit`：10 类 2D 槽位 Schema、`.tgp` ZIP 打包/SHA-256 校验协议、`AssetResolver` / `StringResolver`、`MockPackGenerator`（`artworkOnly` / `fullCard` / `partial50`）与程序化占位基类。
  - `@factory/asset-manager`：共享 Web 资源管理器（分组槽位、批量匹配、锁定宽高比裁切、热区参考线、`strings.json` 覆写与并排对比预览）。
  - `@factory/portal`：统一单源前端壳（`/`、`/prototype/:gameId`、`/games/:gameId`、`/asset-manager/:gameId?`）。
  - `@factory/server`：单源静态托管与 WebSocket 权威联机服务端（`seatToken` 断线重连、逐席位 `projectPlayerView` 隐藏信息隔离）。
- **基准样板游戏 `games/reference-duel/`**：完成 `rules/`（12 条条款 100% 覆盖 + 千局 Fuzz）、`assets/`（22 槽位）、`prototype/` 与 `app/` 全链路垂直切片。
- **工程 Harness 与端到端门禁**：落地渐进式 `AGENTS.md`、按需 `.agents/rules/`、`.agents/hooks/`（`write-guard` / `git-guard` / `stop-process-guard`）及 `pnpm verify:m1` 全 6 阶段自动化验收。
- **契约基准**：`.tgp` `schemaVersion: 1`；SQLite Schema：M1 阶段尚未引入持久化数据库。
