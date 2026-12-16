# `@factory/server` — WebSocket 权威联机服务端规范

本包负责单源 HTTP/静态托管、`/ws` WebSocket 升级、游戏注册表与房间权威裁决。

## 1. 服务端权威与防作弊

- **严禁信任客户端 `actorId`**：所有 `START_GAME`、`DISPATCH_ACTION`、`REQUEST_REPLAY` 只能读取服务端 `socket -> { roomCode, playerId }` 绑定关系，必须彻底忽略消息体中的 `actorId`。
- **全量权威校验**：每次动作必须经过目标游戏的 `GameDefinition.validateAction` 与 `applyAction`；违规或越权动作必须返回带非空 `clauseId` 的 `ACTION_REJECTED`。

## 2. 隐藏信息隔离与 `seatToken` 安全

- **逐席位裁剪推送**：每次状态变更只调用 `def.projectPlayerView(state, seat.playerId)` 与 `def.getLegalActions(state, seat.playerId)`，定向发送给对应席位 socket；严禁广播原始 `GameState`、他人手牌或未抽牌库顺序。
- **`seatToken` 保密与重连**：创建或加入房间时生成密码学随机 `seatToken`（`crypto.randomBytes(24).toString('hex')`），仅在 `ROOM_JOINED` 中单播给该席位本人，严禁写入 `ROOM_STATE`。`RECONNECT` 必须严格校验 `{ roomCode, seatToken }`，伪造令牌返回 `ERROR` 且绝不新增重复席位。

## 3. HTTP、静态托管与生命周期

- WebSocket 升级仅允许 `/ws` 路径；`GET /health` 返回 `200 {"ok":true}`；传入 `staticDir` 时严格防路径穿越并对非文件路由回退 `index.html`。
- 测试与 CLI 退出时必须关闭全部连接与服务句柄，严禁遗留后台进程。
- `packages/server/src/` 单文件必须 ≤ 500 物理行。
