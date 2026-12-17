# 安全策略（Security Policy）

## 适用范围与运行定位

**Tabletop Game Factory** 当前定位为**本机或受信局域网自托管**的 Web 电子桌游构建与试玩平台，并非面向公网高并发场景的多租户云端 SaaS。

核心安全设计边界包括：
- **S2 本机资源目录隔离**：`/api/local-packs/*` 仅允许本机回环来源（`127.0.0.1` / `::1`，忽略 `X-Forwarded-For`）与有效登录会话访问，实施同源 CSRF 防护、`fs.realpath` 严格子树越界校验及写入前 `.tgp` ZIP/SHA-256 完整性校验，且绝不向联机同房玩家转发本地资源包。
- **联机隐匿信息与会话安全**：服务端权威裁决并逐席位调用 `projectPlayerView` 裁剪隐匿手牌与牌库顺序；口令采用 `crypto.scrypt` 加盐与常时比较，Session Cookie 启用 `HttpOnly; SameSite=Lax`。
- **全链路日志脱敏**：运行期日志（`data/logs/`）与导出诊断包（`DiagnosticsBundle` / `bug-replay.json`）均经过递归脱敏处理，拦截密码、Cookie、`seatToken`、隐匿手牌、`data:`/`blob:` URI 及个人绝对路径。

## 如何报告安全漏洞

如果你发现了安全漏洞（例如回环来源绕过、路径穿越、`.tgp` 解析拒绝服务、联机隐匿信息泄露、账号会话绕过或日志敏感信息泄露），**请勿直接在公开 Issue 中披露复现细节或利用代码**。

请通过以下私密渠道提交报告：
1. 优先使用本仓库的 **GitHub Security Advisories** 私密报告入口：`https://github.com/Hanray-Zhong/tabletop-game-factory/security/advisories/new`；
2. 报告中请尽可能附带受影响模块、最小复现步骤、潜在影响评估及（如有）脱敏诊断日志或修复建议。

我们将在收到私密报告后尽快确认受理、评估影响并协调修复与披露节奏。
