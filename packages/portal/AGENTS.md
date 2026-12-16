# `@factory/portal` — 统一单源聚合站规范

本包为整个平台唯一对外前端入口（单源 SPA），负责汇总门户大厅、C1 原型试玩、C2 正式游戏客户端与同源资产工作台，编译产物（`packages/portal/dist/`）由 `@factory/server` 同源托管。

## 1. 单源路由契约

- `/`（`LobbyPage.tsx`）：游戏聚合大厅，展示已注册桌游、当前激活资源包状态及单人/联机/原型/资源管理快捷入口。
- `/prototype/:gameId`（`PrototypeRoute.tsx`）：挂载对应游戏的 C1 灰盒交互原型。
- `/games/:gameId`（`GameRoute.tsx`）：挂载对应游戏的 C2 正式 2D 客户端，支持 `?mode=solo|online`、`?room=<ROOM_CODE>` 与内嵌资源包抽屉。
- `/asset-manager/:gameId?`（`AssetManagerRoute.tsx`）：挂载同源共享 `@factory/asset-manager` 工作台。

## 2. 游戏注册表与零硬编码资源约束

- `src/game-registry.ts` 是门户唯一游戏注册真相源，集中绑定 `gameId`、展示元信息、`publicSummary`、`slots`、`renderPreview`、`PrototypeComponent` 与 `AppComponent`。
- 禁止在 `packages/portal/src/` 中硬编码具体卡牌/规则逻辑、私有 `rules/kb/**` 路径或静态图片导入；所有视觉资源与文案必须委托游戏包及 `@factory/asset-manager` 解析。

## 3. 同源 IndexedDB 与 `AssetResolver` 生命周期

- 门户全路由必须共享同一个 `createIdbPackStorage()` 实例（或注入的 `PackStorage`），保证在 `/asset-manager` 激活或切换资源包后 `/games/:gameId` 即时生效。
- `GameRoute.tsx` 必须在 `useEffect` 中创建 `createAssetResolver(game.slots, activePack)` 并在清理函数调用 `resolver.dispose()`，严禁在 `useMemo` 中创建并提前吊销 Blob URL，确保 React `<StrictMode>` 安全。

## 4. 构建与代理约定

- `vite.config.ts` 开发期将 `/ws`（`ws: true`）与 `/health` 代理至 `http://127.0.0.1:3001`。
- `pnpm --filter @factory/portal build` 输出 `packages/portal/dist/`；所有手工维护源码文件须 `≤ 500` 物理行。
