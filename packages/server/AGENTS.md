# `@factory/server` — 权威联机服务端、账号与 S2 本机目录规范

本包负责单源 HTTP/静态托管、`node:sqlite` 轻量账号、S2 本机磁盘目录受控接口、结构化 JSONL 诊断日志、`/ws` WebSocket 升级与房间权威裁决。

## 1. 服务端权威、房间选游与多活跃玩家

- **严禁信任客户端 `actorId`**：所有 `SELECT_GAME`、`START_GAME`、`DISPATCH_ACTION`、`REQUEST_REPLAY` 只能读取服务端 `socket -> { roomCode, playerId }` 绑定，忽略消息体中的 `actorId`。
- **顶层建房与房内选游**：`CREATE_ROOM` 支持可选 `gameId` 与 `mode?: 'solo' | 'online'`；`SELECT_GAME` 仅允许房主在 `WAITING` 阶段切换游戏与调整 Bot 席位并广播最新 `ROOM_STATE`。
- **多活跃玩家并发裁决**：使用 `@factory/core` 的 `resolveActivePlayerIds(def, state)` 判定当前可执行动作的席位集合，向每个活跃席位推送非空 `legalActions`，`driveBotTurns` 推进全部活跃 Bot 席位；违规动作返回带非空 `clauseId` 的 `ACTION_REJECTED`。

## 2. 隐藏信息隔离与 `seatToken` 安全

- **逐席位裁剪推送**：每次状态变更只调用 `def.projectPlayerView(state, seat.playerId)` 与 `def.getLegalActions(state, seat.playerId)` 定向发送，严禁广播原始 `GameState`、他人手牌或未抽牌库顺序。
- **`seatToken` 保密与重连**：生成密码学随机 `seatToken` 仅在 `ROOM_JOINED` 单播给本人，严禁写入 `ROOM_STATE`；`RECONNECT` 校验 `{ roomCode, seatToken }`，伪造令牌返回 `ERROR`。

## 3. `node:sqlite` 账号与 S2 本机目录安全守卫

- **账号存储（`src/auth/`）**：基于 Node 24 内置 `node:sqlite`（默认 `data/factory.db`，支持 `DATA_DIR` / `DB_PATH` 覆盖与测试 `:memory:`）持久化 `users`、`sessions` 与 `user_active_packs`，口令使用 `crypto.scrypt` 加盐与 `timingSafeEqual` 比对，`HttpOnly; SameSite=Lax` Cookie 鉴权。
- **S2 本地目录守卫（`src/local-packs.ts`）**：`/api/local-packs/*` 强制校验三道防线——① `req.socket.remoteAddress` 严格为回环（`127.0.0.1` / `::1`，忽略 `X-Forwarded-For`，非回环返回 `403 LOOPBACK_ONLY`）；② 有效登录 Session 与同源校验；③ `fs.realpath` 严格位于 `localPacksDir` 子树内且写入前过 `decodeAndVerifyTgpPack`。绝不向联机同房他人转发本地 `.tgp`。

## 4. HTTP、静态托管与生命周期

- WebSocket 升级仅允许 `/ws`；`GET /health` 返回 `200 {"ok":true,"playtestScenariosEnabled":boolean}`（非生产环境或 `ENABLE_PLAYTEST_SCENARIOS=1` 为 `true`）；`staticDir` 严格防路径穿越并回退 `index.html`。
- 每个 HTTP 响应附加 `X-Request-Id`；测试与 CLI 退出时必须关闭连接、HTTP 服务、`logger.close()` 与 `db.close()`，严禁遗留后台进程；单文件必须 ≤ 500 物理行。

## 5. 结构化 JSONL 日志与 `POST /api/client-logs`

- **按天轮转日志（`src/logging/jsonl-logger.ts`）**：默认落盘至 `<dirname(dbPath)>/logs/`（支持 `LOG_DIR` / `logsDir` 与 `LOG_RETENTION_DAYS` 默认 14 天，`:memory:` 默认关闭落盘）；按 UTC 写入 `server-YYYY-MM-DD.jsonl` 与 `client-YYYY-MM-DD.jsonl`（单分片软上限 10 MiB 递增 `.1.jsonl`），全链路经 `redactSensitive` 脱敏，严禁记录密码、Cookie、`seatToken` 或 `GAME_VIEW` 手牌。
- **受控客户端上报（`POST /api/client-logs`）**：允许访客与登录用户上报，强制四道防线——① 同源 CSRF 校验（`403 FORBIDDEN_ORIGIN`）；② 体积上限 `32 KiB`（`413 PAYLOAD_TOO_LARGE`）；③ `1..20` 条白名单校验（`400 INVALID_CLIENT_LOGS`）；④ 按 IP 滑动窗口限流（默认 `60 req/min` & `300 entries/min` → `429 RATE_LIMITED`）与服务端二次脱敏，返回 `202` `{ accepted, requestId }`。
