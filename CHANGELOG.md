# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

> 每条变更需注明关联 Issue/PR（如适用），并显式标注 `.tgp` `schemaVersion` 与 SQLite Schema 是否有变动。

## [Unreleased]

### Added
- **阶段 0 全页图文双轨对照提取、独立 AI 多模态复审与按需剧情书解析（refs #48；`.tgp` `schemaVersion` 与 SQLite Schema 无变动）**：
  - 新增纯标准库 `doc_quality.py` 逐页质量体检（空页、低字数、乱码/私用区字体、多栏碎片布局），升级 `doc_extract.py` 默认全页 `render_mode="hybrid"`（同步产出全页无损 PNG + 逐页文本 + 体检摘要，支持 `auto`/`scanned_only` 与 `--include-narrative`/`--narrative-render-mode`，升级缓存版本校验）。
  - 扩展 `LocalizedCatalog.narrativeSummaries`（向下兼容默认 `[]`）并在 `validator.py` 纳入术语锁扫描。
  - 升级 `localize_shards.py`、`localize_ops.py`、新增 `localize_prompts.py` 并升级 `intake_localize.py`：分片自动配对页段文本切片、无损页图与异常页告警，默认对全部核心规则页派发只读 `research` 多模态复审代理（`Intake-Rule-Verify-*`、`verify_model="pro"`），Fail-Closed 拦截矛盾结论并带精确页码自动回炉重试，落盘 `meta/localize-shards/verification-report.json`；支持 `include_narrative=true` 按需走同一管线提取剧情书并保持已有实体分片断点复用。
- **新会话意图分诊总控、私有仓 Skill 软链继承与防文档漂移门禁（refs #36；`.tgp` `schemaVersion` 与 SQLite Schema 无变动）**：
  - 新增自动启用顶层入口总控 Skill `.agents/skills/tabletop-game-orchestrator/SKILL.md` 并重构根 `AGENTS.md`（置顶第 0 节意图分诊与人机分工，保持 `< 6000` 字节），明确纯问答不触发 Worktree/CLI、5 处人工触点口头拍板由 AI 代执行 `tgf-pipeline` 签核。
  - 扩展 `tgf-pipeline link-platform` 同步在独立私有仓维护已忽略的 `.agents/skills` 与 `.agents/rules` 软链（零副本漂移），拆分 `private_repo_templates.py` 并在 `copyright_isolation.py` 拦截私有仓误跟踪 `.agents/{skills,rules}`。
  - 新增 1 页人类对话式快速上手指南 `docs/guides/quickstart-dialogue.md`，全面刷新 `README.md`，并在 `docs/standards/git-and-issue-workflow.md` §4.5 与 PR 模板落地变更—文档同步矩阵。
  - 新增确定性防文档漂移门禁 `scripts/check-doc-sync.mjs`（`pnpm check:docs`），纳入 `tests/architecture/harness-hooks.test.mjs`、`scripts/verify-m2.mjs` 与 GitHub Actions CI。
- **M2.1 自动化流水线底座（Antigravity 原生驱动，已完成）**：
  - 新增 `pipeline/cli/`（Python 3.13 + `uv`，依赖 `pydantic`、`pypdfium2`、`pillow`、`pytest`、`ruff`，零外部 API Key 依赖）与 `pipeline/AGENTS.md`：实现 `.pipeline-state.json` 状态机与三道审批锁、跨语言一致 SHA-256 哈希、5 轮上限 / 连续 2 轮同错硬熔断器、阶段 A `prepare-inputs`（PDF 拆页渲染与多源清单）/`ingest-spec`（失败自动回滚）/SQLite FTS5 中文检索/`approval/phase-a-review.md` 自动渲染、四重 1A 版权与 n-gram 查重门禁、阶段 C2 视觉评审校验、统一 `run-gate` 及阶段 D `ingest-bug-replay` 诊断回流。
  - 新增 `.agents/hooks/pipeline-gate-guard.mjs`（防篡改、大小写与符号链接绕过、双审批锁与熔断阻断）并为 `games/reference-duel/` 签发基线 `.pipeline-state.json`；扩展 `write-guard.mjs` 纳入 `pipeline/cli/src/**` 500 行检查。
  - 新增 5 个默认禁用、按需显式授权领域 Skills（`rulebook-to-spec`、`tabletop-rules-verifier`、`tabletop-interactive-prototype`、`asset-contract-and-mock`、`tabletop-ui-smoke-test`）、2 份 `pipeline/antigravity/workflows/` 并发编排模板与 `scripts/verify-m2.mjs`（`pnpm verify:m2` 七阶段离线门禁）。
- **开源公仓治理与 CI 基础设施**：
  - 新增根 [README.md](README.md)、[LICENSE](LICENSE)（MIT）、[SECURITY.md](SECURITY.md)、[CONTRIBUTING.md](CONTRIBUTING.md)、[CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) 与 `.github/workflows/ci.yml`（Ubuntu + Node 24 + Python 3.13 + Playwright 全量 `pnpm verify:m2`）。
- **平台规范与工程模板**：落盘四大正式规范（`docs/standards/ai-workflow-spec.md`、`docs/standards/game-presentation-spec.md`、`docs/standards/browser-playtest-spec.md`、`docs/standards/git-and-issue-workflow.md`），新增 `.github/ISSUE_TEMPLATE/{bug_report,new_game,feature_request}.yml`、`.github/pull_request_template.md` 与可显式授权项目 Skill `.agents/skills/browser-playtest/SKILL.md`。
- **M1.2 `/browser` 实机验证与 AI 全链路日志诊断底座（已完成）**：
  - 新增 `docs/standards/browser-playtest-spec.md`（6 步 SOP、6 大必测场景族、5 维度 × P0–P3 判定红线、标准报告模板）与可显式授权项目 Skill `.agents/skills/browser-playtest/SKILL.md`。
  - `@factory/core`：新增统一递归脱敏器 `redactSensitive`（覆盖密码/Cookie 含 `tgp_session` 与 `tgf_session`/`seatToken`/隐匿手牌牌库/`data:` 与 `blob:` URI/个人绝对路径）、`DiagnosticsBundle`（`schemaVersion: 1`）与 `exportDiagnosticsBundle`、`fastForwardPlaytestScenario`（经 `validateAction`/`applyAction`/`checkInvariant` 逐步校验的合法动作序列快进）。
  - `@factory/asset-kit`：新增零 `@factory/core`、零 React 运行时依赖的 `ClientDiagnosticsHandle`、`HostDiagnosticLogEntry` 与 `PlaytestScenarioRef` 宿主契约扩展。
  - `@factory/server`：新增 `JsonlLogger`（写入 `data/logs/`，按 UTC 日期与 10 MiB 分片轮转并自动清理 14 天前历史日志）、全请求 `X-Request-Id` 响应头与全链路脱敏埋点、`GET /health` 返回 `playtestScenariosEnabled` 标记，以及 `POST /api/client-logs` 端到端上报接口（同源防 CSRF、32 KiB 体积上限、严格 Zod Schema、IP 滑动窗口限流与服务端二次脱敏）。
  - `@factory/portal`：新增全局 `ClientDiagnosticsCollector`（200 条环形缓冲、5 秒去重、指数退避静音、28 KiB 分批上报）与受控单人 `?scenario=` 路由门控（仅单人模式且本地回环或服务端显式开启 `playtestScenariosEnabled` 时生效）。
  - `games/reference-duel`：新增 4 套已校验示范剧本（`natural-full-game`、`all-cards-and-zones`、`deck-reshuffle-boundary`、`pre-endgame-lethal`；其中 `deck-reshuffle-boundary` 按 Option A 裁决：在不修改规则引擎前提下快进至第 8 轮极薄牌库与负向边界态，空牌库重洗仍由 `clauses.test.ts` 中 `R-TURN-02` / `R-CARD-06` 单测直测覆盖），并在 HUD 新增 `game-scenario-badge` 与 `export-diagnostics-btn` 诊断包导出按钮。
  - `scripts/collect-ai-logs.mjs` 与第 5 个 Playwright E2E 规范（`tests/e2e/diagnostics-and-playtest-scenario.spec.ts`）：支持服务端/客户端 JSONL 与 `DiagnosticsBundle` 多维度关联、去重、二次脱敏及 Markdown/JSON 输出，并端到端覆盖 `?scenario=` 快进、真实终局结算、受控异常上报 `202` + `X-Request-Id` 与日志聚合校验。
- **轻量账号与 S2 本机目录后端（`@factory/server`）**：
  - 引入 Node 24 原生 `node:sqlite` 持久化（默认 `data/factory.db`，支持 `DATA_DIR` / `DB_PATH` 覆盖与 `:memory:` 单测模式），新增 `users`、`sessions`、`user_active_packs` 表及 `/api/auth/{register,login,logout,me}`、`/api/profile` 接口。
  - 新增 S2 本机磁盘目录接口 `/api/local-packs/*` 与 `local-pack-fs` 原子写入/读取/激活/删除能力，并支持 `createLocalApiPackStorage` 对接。
- **顶层游戏库大厅与统一房间（`@factory/portal`）**：
  - 新增顶层游戏货架 `/`（`ShelfPage`）、账号弹窗与会话管理（`AuthContext` / `AuthBar`）及统一房间大厅 `/rooms`、`/rooms/:roomCode`（支持 `CREATE_ROOM`、`SELECT_GAME` 房内选游与 Bot 配置后全屏开局）。
- **框架无关宿主契约与 3D 资源扩展（`@factory/asset-kit` / `@factory/core`）**：
  - `@factory/asset-kit` 新增 `host.ts`（`MountedHandle<TCtx>` `{ update, unmount }` 与 `FrameworkAgnosticGameAdapter`）、`i18n.ts`（`zh-CN` 强类型字典）、13 类 2D/3D 槽位扩展（新增 `model-3d`、`material-texture`、`hdri-env` 及 `model3dMeta`）与自包含 `.glb`/`.gltf` 校验。
  - `@factory/core` 新增可选 `getActivePlayerIds` / `resolveActivePlayerIds` 多活跃玩家并发契约及千局并发 Fuzz 验证。
- **统一资源中心升级（`@factory/asset-manager`）**：新增 `LocalDirectoryBar`（S2 目录配置）与 `Model3dSlotPanel`（非 2D 槽位跳过 Canvas 裁切并透传原字节），升级 `PreviewCompare` 通过 `mountSlotPreview` 原地热刷新。
- **1B 全视口 60fps Canvas 2D 游戏舞台（`games/reference-duel/app`）**：基于 `requestAnimationFrame` + DPR 缩放重构 `StageCanvas`（`stage-layout.ts`、`stage-renderer.ts`、`stage-effects.ts`、`HudOverlay.tsx`），实现扇形手牌拖拽/点击出牌、立体骰盘、飞行轨迹与飘字动效及薄层透明语义辅助层。

### Changed
- **全站简体中文 `zh-CN` 与 1B 沉浸接管**：平台外壳、资源中心、`reference-duel`（规则/槽位/占位/原型/正式端）全面切换为简体中文 `zh-CN` i18n（无语言切换 UI）；`/games/:gameId` 彻底隐藏顶层导航栏实现 `100vw × 100vh` 全视口接管，热更新资源包与房码时原地调用 `handle.update()` 不断局。
- **零 React `@factory/asset-kit` 根入口**：将 React 占位组件拆出至 `@factory/asset-kit/react`，保持 `@factory/asset-kit` 根入口零 React 运行时依赖。
- **门禁与测试升级**：`.gitignore`、`.agents/hooks/`、`eslint.config.mjs`、`tests/architecture/` 与 `tests/e2e/` 同步覆盖 `data/`（含 `data/logs/`）、`.worktrees/`、3D 静态资产拦截、M1.2 实机验收规范与 Skill 合规守卫、账号与 S2 本机目录跨上下文恢复、房内选游联机隔离与 1B Canvas 舞台全链路冷启动验收。
- **契约与 Schema 变更标注**：
  - `.tgp` `schemaVersion` 保持为 `1`（向下兼容扩展 13 类 2D/3D 槽位及 `models/`、`textures/`、`env/` 归档路径）。
  - SQLite Schema 新增 `data/factory.db` 账号库（`users`、`sessions`、`user_active_packs` 三张表，可通过 `DATA_DIR` / `DB_PATH` 配置路径；M1.2 不变更 SQLite 表结构，新增本地脱敏 JSONL 运行日志目录 `data/logs/` 且禁止入库）。

### Security
- **账号与 S2 本机目录防线**：口令采用 `crypto.scrypt` 加盐与 `timingSafeEqual` 比对并签发 `HttpOnly; SameSite=Lax` Cookie；`/api/local-packs/*` 严格校验回环来源（`127.0.0.1` / `::1`，忽略 `X-Forwarded-For`）、有效会话、同源防 CSRF、`fs.realpath` 严格子树越界防护、保留名称（`'active'` / `'import'`）拦截与写入前全量 `decodeAndVerifyTgpPack` 校验，绝不向联机同房玩家转发本地资源包。
- **M1.2 诊断与日志安全防线**：全链路强制脱敏密码/Cookie（含 `tgp_session` 与 `tgf_session`）/`seatToken`/隐匿手牌牌库/`data:image/*` 与个人绝对路径；`POST /api/client-logs` 实施同源防 CSRF、32 KiB 体积与单批 20 条上限、IP 滑动窗口限流与服务端二次脱敏；`?scenario=` 剧本快进严格限定单人模式且仅允许本地回环或显式服务端开关。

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
