# `@factory/portal` — 游戏库平台外壳与 1B 全视口宿主规范

本包为整个平台唯一对外前端入口（单源 SPA，全简体中文 `zh-CN` i18n，无语言切换 UI），负责游戏货架、账号登录、统一房间大厅、资源中心与 1B 全视口游戏宿主，编译产物（`packages/portal/dist/`）由 `@factory/server` 同源托管。

## 1. 单源路由与 1B 退场契约

- `/`（`ShelfPage.tsx`）：游戏货架页，展示已注册桌游、简介、人数、激活包状态及单人/建房/原型/资源管理入口（未登录可占位试玩）。
- `/rooms` & `/rooms/:roomCode`（`RoomLobbyPage.tsx`）：顶层统一房间大厅，支持新建单人/多人房、凭 6 位房码加入、房主切换游戏（`SELECT_GAME`）与配置 Bot 后开局跳转。
- `/asset-manager/:gameId?`（`AssetManagerRoute.tsx`）：挂载顶层统一资源中心，绑定账号 `localPacksDir` 与 S2 `createLocalApiPackStorage()`。
- `/prototype/:gameId`（`PrototypeRoute.tsx`）：挂载 C1 灰盒原型（保留简洁返回栏）。
- `/games/:gameId`（`GameRoute.tsx`）：**1B 沉浸全视口模式**——彻底隐藏顶层平台外壳（`100vw × 100vh`，零滚动条），交由 `game.mountApp(container, ctx)` 全权接管。

## 2. 框架无关热更新挂载与注册表

- `src/game-registry.ts` 绑定 `FrameworkAgnosticGameAdapter`（`gameId`、`title`、`rendererKind`、`slots`、`mountApp`、`mountPrototype`、`mountSlotPreview`），禁止硬编码具体卡牌逻辑、`rules/kb/**` 或静态图片导入。
- `GameRoute.tsx` 与 `PrototypeRoute.tsx` 仅首次挂载调用 `mount*()`，资源包热更或房码变更仅调用 `handle.update(nextCtx)`（严禁重置牌局或断连），卸载调用 `handle.unmount()` 与 `resolver.dispose()`，严格 `<React.StrictMode>` 安全。

## 3. 全局诊断采集与安全剧本门控（M1.2）

- `src/diagnostics/client-diagnostics.ts` + `DiagnosticsContext.tsx` 挂载于 `App.tsx` 根部，生成 `cs_<hex>` `clientSessionId` 与 `200` 条环形缓冲，代理 `window` `error` / `unhandledrejection` 与 `console.error` / `console.warn`（含严格重入守卫），对 `level === 'error'` 执行 `5s` 去重与脱敏批量 `POST /api/client-logs`（遇 `429`/`5xx`/网络失败静默退避），并在卸载时完整恢复原方法与监听器。
- `src/diagnostics/playtest-gate.ts` 与 `GameRoute.tsx` 向任意框架适配器透传 `diagnostics`；仅在 `mode === 'solo'`、命中 `game.playtestScenarios` 白名单，且满足回环主机（`127.0.0.1` / `localhost` / `::1` / `[::1]`）或 `/health` 返回 `playtestScenariosEnabled === true` 时转发 `playtestScenarioId`，联机模式与未授权远程主机一律忽略 `?scenario=`。

## 4. 账号、构建与代理约定

- `AuthContext.tsx` / `AuthBar.tsx` 对接 `/api/auth/*` 与 `/api/profile`，登录后自动加载当前账号的 `localPacksDir` 与各游戏激活包。
- `vite.config.ts` 开发期将 `/api`、`/ws`（`ws: true`）与 `/health` 代理至 `http://127.0.0.1:3001`。
- `pnpm --filter @factory/portal build` 输出 `packages/portal/dist/`；所有手工维护源码文件须 `≤ 500` 物理行。
