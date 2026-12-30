# AI 开发与自动化工作流规范（AI Workflow & Development Standard）

- **版本**：v1.1（已批准）
- **适用范围**：本仓库内所有由人工或 AI Agent 执行的平台开发任务、桌游生产任务及 M2 自动化流水线实现。

---

## 1. 规范层级与 Skill 授权铁律

### 1.1 规范优先级（从高到低）
1. 用户当前会话明确指令；
2. 仓库根宪章 [AGENTS.md](../../AGENTS.md)；
3. 子目录渐进式 `AGENTS.md`（按工作路径向上继承，单文件 ≤ 80 行）；
4. 正式标准规范：`docs/standards/ai-workflow-spec.md`（本文件）、`docs/standards/game-presentation-spec.md`、`docs/standards/browser-playtest-spec.md` 与 `docs/standards/git-and-issue-workflow.md`；
5. 按需规则 `.agents/rules/*.md`（`trigger: model_decision` 渐进披露）；
6. 项目与内置 Skills（`.agents/skills/*/SKILL.md`）。

### 1.2 分层 Skill 与高权限自治策略（项目级覆盖个人全局默认）
依据项目根宪章 [AGENTS.md](../../AGENTS.md) 的最高项目级优先级，本仓库将能力明确划分为「工作流自动按需启用」与「严格显式授权启用」两层：

1. **自动按需启用（工作流自治，无需每次点名授权）**：
   - **7 个本仓流水线内部 Skill**：`tabletop-game-orchestrator`（顶层入口总控与意图分诊）、`raw-asset-intake`、`rulebook-to-spec`、`tabletop-rules-verifier`、`tabletop-interactive-prototype`、`asset-contract-and-mock`、`tabletop-ui-smoke-test`（全流程受 `pipeline/cli/` 状态机、双审批锁与熔断器强约束）；
   - **新会话意图分诊与口头审批代执行铁律**：纯问答或方案咨询直接答复，禁止强行创建 Issue/Worktree、运行 CLI 或套用全局 `brainstorming`；新游戏或续跑/迭代任务由 `tabletop-game-orchestrator` 自动探测本机已登记私有仓（`list-mod-repos`）、`.worktrees/` 与 `.pipeline-state.json` 并路由至对应阶段 Skill；在 4 处人工触点（阶段 0 完工审批、审批门 Gate #1/#2/#3）由用户自然语言口头拍板后，**由 AI 代执行**对应 `tgf-pipeline` 签核命令（`intake-lock-glossary` / `intake-record-completeness --waive-l0` / `resolve-ambiguity` / `approve-gate1/2/3`），绝不要求用户手敲命令行；
   - **18 个工作区 Web/桌游领域 Skill（已内嵌于本仓 `.agents/skills/`，零全局依赖）**：源自开源项目 `gamedev-skills/awesome-gamedev-agent-skills`（Apache-2.0，许可证与修改说明见 [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md)），按 Antigravity 官方 Workspace Skills 规范扁平部署于 `.agents/skills/<name>/SKILL.md`（单文件 ≤ 500 行 / 正文 ≤ 24 KB，精简控制 20,000 token 自定义总额度；独立私有仓通过 `link-platform` 的 `.agents/skills` 软链自动零复制继承）。工作流在命中对应子任务时按需自动读取，优先级**严格低于**本仓 `AGENTS.md`、三层解耦、1A/双轨合规与 `mountApp()` 契约：
     - Web 2D/3D 渲染栈（5 项，阶段 C2 按审批门 #1 选型择一加载）：`pixijs-rendering`、`phaser-core`、`threejs-scene-setup`、`threejs-gltf-loading`、`threejs-materials-lighting`；
     - 桌游核心机制与表现体验（9 项，阶段 B/C1/C2 按需）：`card-game`、`game-feel`、`game-ui-ux`、`camera-systems`、`performance-optimization`、`input-systems`、`procedural-gen`、`puzzle`、`dialogue-systems`；
     - 专项增强（4 项，仅当该款桌游涉及对应需求时加载）：`audio-design`、`shader-programming`、`ai-behavior-trees-utility-ai`、`game-ai`；
   - **核心工程、排障与并发编排白名单全局 Skill（7 项，可选优雅降级）**：若当前运行环境已安装，工作流可在 TDD 实现、门禁排障、独立审阅、并行拆派与动态 `run_workflow` 脚本编写时按需自动读取，优先级同样**严格低于**本仓状态机与审批门约束：
     - `test-driven-development`、`systematic-debugging`、`verification-before-completion`、`requesting-code-review`、`receiving-code-review`、`dispatching-parallel-agents`、`run-workflow`；
   - **Worktree 与 GitHub 协作自治动作（I-A+）**：
     - **任务前置建单**：所有流水线任务启动前**必须**自主创建 1A 脱敏追踪 Issue（并可按阶段/模块拆建并关联子 Issue），随阶段推进自主更新进度与关闭已完成 Issue/子 Issue；
     - **里程碑本地提交**：在独立 `.worktrees/<slug>` 内自动执行依赖安装（`CI=true pnpm install --offline --no-frozen-lockfile`）、构建、测试、Playwright、`run-gate`、`run_workflow` 分片并行，并在每道阶段门禁通过后**必须**执行原子里程碑 `git commit`（带 `refs #<N>`）；
     - **PR 全闭环自主合入与零残留收口**：本地全量门禁（平台仓为 `pnpm verify:m2`，含 Playwright E2E）全绿、独立只读审阅 `PASS` 且已越过全部适用人工审批门（新游戏须过 Gate #1/#2/#3）后，工作流可自主推送非 `main` 特性分支并创建 PR（带 `Closes #<N>`）；**若目标仓库启用了 GitHub Actions CI，必须通过 `gh pr checks <PR> --watch` 等待远端 CI 全部 `pass` 后方可合并 PR（严禁创建 PR 后跳过远端 CI 检查直接秒合）**；合并后将本地 `main` 快进同步、删除已合并 Worktree/分支并关闭关联 Issue，最终执行 `tgf-pipeline check-closure --check-github` 验签零残留；有任意 Worktree/分支/PR/Issue 残留即视为任务未完成。
2. **严格默认禁用 / 严守人工边界（仅用户显式授权或绝对禁止）**：
   - `/browser`（内置浏览器子代理）与项目 Skill [browser-playtest](../../.agents/skills/browser-playtest/SKILL.md)；
   - 原生 `/swarm` 多代理群协作；
   - 阶段 0 / 阶段 A 可选联网检索补录（见 §3.3 与 §3.5）；
   - 其余一切未列入上述白名单的全局/第三方 Skill（含 `router`、`create-game-assets`、`prototype-fast`、`game-docs`、`save-systems`、`game-jam`、非 Web 引擎技能，以及交互访谈/独立编排类 `using-superpowers`、`brainstorming`、`writing-plans`、`executing-plans`、`subagent-driven-development`、`using-git-worktrees`、`finishing-a-development-branch`），防止打断免打扰流水线、跨引擎误加载或与本仓状态机冲突；
   - **4 处人工触点（阶段 0 完工审批 + Gate #1/#2/#3 三道审批门）**、**版本打标与发布（`git tag` / `gh release create`）**，以及**绝对禁止的破坏性操作（`git push --force`、直推 `main`、改写已发布历史、`git reset --hard`）**。

---

## 2. AI 编码开发通用纪律

### 2.1 三层解耦与契约先行
1. **严格三层边界**：
   - `games/<id>/rules/`：纯 TypeScript 确定性规则引擎，零 React/DOM/资产包依赖，禁止 `Math.random()` / `Date.now()`，所有随机性走 `SeededPrng`；
   - `games/<id>/assets/`：全品类槽位契约 `slots.json`、中性占位渲染与零版权合成测试包；
   - `games/<id>/prototype/` 与 `app/`：只读调用规则引擎与宿主上下文，禁止私写裁决逻辑、禁止导入 `node:fs` / `rules/kb/**` 或静态图片/PDF（含 `?url`/`?raw`/`?inline`）。
2. **接口变更先对齐契约**：改动 `packages/core`、`packages/asset-kit`、`packages/server` 公共类型或消息协议前，先更新契约定义与对应测试，确保 `pnpm build` 与全仓 `typecheck` 零报错。
3. **应用框架零强制绑定**：流水线与共享底座仅约束宿主挂载契约（`mount*` 返回 `{ update, unmount }`）与验收门禁，严禁在文档、规则或脚手架中假定所有游戏必须使用同一种前端框架。

### 2.2 1A 严格去主题化与隐私红线
- 源码、规范文档、JSON 契约、测试与前端构建产物中**零商业桌游名称、商标、原版卡名/派系名/角色名、原书原句、官方图片或官方模型**；
- 一律使用中性代号与模板键（如 `{{CARD_01}}`、`{{TOKEN_HP}}`），正式主题名称与素材仅允许用户通过本地目录中的 `.tgp` 资源包（含 `strings.json`）在本地注入；
- `inputs/`、`*.local.*`、`*.sqlite`、`data/` 强制保留在 `.gitignore`，严禁入库或暴露给前端构建产物；
- 本机本地资源目录读写接口强制校验回环地址（`127.0.0.1` / `::1`）与已登录用户会话，绝不向联机同房他人转发本地资源包；`bug-replay.json` 严禁包含二进制图片或用户私有文案。

### 2.3 语言、代码规模与交付验证
- **标准语言**：所有面向用户的界面文案与默认中性规则/槽位文本均以**简体中文（`zh-CN`）**为准，强制通过强类型 i18n 字典或 `StringResolver` 获取，暂不提供多语言切换 UI。
- **代码规模**：手工维护的源代码文件不得超过 **500 物理行**（测试、文档、配置/数据、锁文件除外），按职责高内聚拆分，禁止无边界的机械拆分。
- **TDD 与实证交付**：行为改动必须先写失败测试（RED）再实现最小代码（GREEN）；禁止未实际运行命令就宣称通过；任何启动过测试服务器或浏览器的任务必须在结束前核验零残留子进程。
- **最小改动、前置追踪 Issue 与里程碑提交纪律**：仅修改与当前任务直接相关的文件；所有流水线任务执行前必须先落地 1A 脱敏追踪 Issue（支持子 Issue）；每通过一道阶段门禁必须在独立 `.worktrees/<slug>` 内完成里程碑 `git commit`（带 `refs #<N>`）；本地全量门禁（平台仓含 `pnpm verify:m2`）、独立审阅与适用审批门（Gate #1/#2/#3）均通过后可自主推送非 `main` 分支并创建 PR，待远端 `gh pr checks <PR> --watch` 全绿后再合并 PR、关闭关联 Issue 并清理 Worktree；`git tag` / `gh release create` 须人工授权，严禁直推 `main` 或强推改写历史。

---

## 3. 五阶段自动化桌游生产流水线契约（M2 执行标准）

所有阶段严格通过**强类型文件系统产物 + 无状态幂等 CLI 子命令**交接状态（天然支持断点续跑与未来无缝外接 `google-adk`）。

| 阶段 | 输入源 | 强制产出物 | 自动化门禁 | 人工门禁 |
| :--- | :--- | :--- | :--- | :--- |
| **阶段 0：原始资源采集与中文化** | 原始桌面模拟模组（`Workshop/*.json` + 本地缓存）或通用原始桌游目录 | `inputs/<slug>/` 下私有 `meta/intake-{scan,state}.json`、`intake-manifest.json`、规范化 `rulebook/`/`components/`/`assets/`（含已切单卡）、`completeness-report.{json,md}`、`glossary.json`、`localized-catalog.json` 与 `meta/localize-shards/verification-report.json` | `intake-scan` → 默认全范围+文档分类+离线直通（`intake-confirm-scope` + `intake-materialize`）→ `intake-record-completeness` → 术语草案 + `intake_localize.py` 全页 `hybrid` 图文双轨提取、独立多模态复审（剧情书默认隔离、按需开关同管线）与 `intake-validate --allow-draft-glossary` → 审批后 `intake-lock-glossary` + 严格 `intake-validate` | **🚧 阶段 0 完工审批**：审阅完整整理结果、PDF 分类、多模态复审摘要、完整性报告与 `glossary.json` 后口头放行锁词（支持顺带豁免或修订译名） |
| **阶段 A：多源解析与选型** | 私有输入目录（经 `data/pipeline/game-registry.local.json` 映射至 UUID `gameId`，自动优先桥接阶段 0 `intake-manifest.json`，同时兼容 `rulebook/components/reference` 与实机 `rule-book/assets` 目录布局） | 去主题化 `rules/kb/{clauses,ambiguities,public-summary}.json`、`assets/slots.json`、本地私有 `de-theme-map.local.json` / `index.local.sqlite` / `web-research.local.json`（可选）、`approval/phase-a-review.md`（含状态机图、缺失配件清单、歧义清单、联网补录核验清单、**渲染框架选型推荐**与复杂度评估） | `check-readiness` L0/L1/L2 预检、JSON Schema 校验、1A 去主题查重、配件完整性交叉核对 | **🚧 审批门 #1（必填）**：裁决歧义、复核联网补录（如有）、补录缺失配件、确认渲染框架选型，CLI 写 `gate1Hash` 锁 |
| **阶段 B：规则引擎与全量验证** | 审批锁 #1 + `rules/kb/` | `games/<id>/rules/src/` + `rules/tests/` | `build` + `typecheck` + `lint` + 条款 100% 覆盖 + 1,000 局 Fuzz 零失败 + Replay 确定性 + 版权/文本相似度查重 | 全自动闭环（仅熔断时升级人工） |
| **阶段 C1：空间灰盒桌游原型** | 已过门禁的 `rules/` | `games/<id>/prototype/`（挂载 `/prototype/:gameId`；**必须是单屏零滚动、可直观游玩的空间灰盒桌游桌面**，禁止退化为网页表单或无样式裸按钮，支持单机 Bot、视角切换、拖拽/点选高亮空间落位、独立详尽规则弹窗、**同步内置固定流程高亮锁定式全流程交互教程**、`playtest-scenarios`、浮层调试抽屉与 Replay/诊断包导出） | 原型组件单测（含教程脚本全步骤引擎校验）+ `run-gate --stage C1`（`private-mod` 仓自动串联 `pack-mod --prototype-only` + 真实货架 `.tgm` Playwright E2E 与 `c1-screenshots/` ≥ 4 张非空截图校验）+ **`/browser` 教程交互实机检查与缺陷迭代闭环（获授权时产出并过 `validate-browser-playtest` 绑定 `prototypeHash` 与截图 SHA-256 的 `c1-browser-playtest.json`）** + **原生多模态截图自审与独立只读 Verifier `PASS`** + 里程碑提交 | **🚧 审批门 #2（必填）**：人工在 `http://127.0.0.1:3001/prototype/:gameId` 实操（含跟随交互教程与查阅多态截图 / 显式授权 `/browser`）确认规则手感与空间布局，CLI 验签 `c1-browser-playtest.json`（存在或传 `--require-browser-playtest` 时硬拦截过期/篡改证据）并写 `gate2Hash` 锁 |
| **阶段 C2：1B 独立正式游戏** | 审批锁 #2 + `rules/` + `assets/slots.json` | 占位渲染器 + 3 套合成 Mock `.tgp` + 独立全视口 `games/<id>/app/`（按选定渲染栈实现 `mountApp` 返回 `{ update, unmount }`，完整承接**固定流程交互式教程**并支持 `playtest-scenarios` 与 `diagnostics-bundle.json` 导出） | 全仓 `build` + `typecheck` + `lint` + 版权查重 + Playwright 全链路（依 `browser-playtest-spec.md` 7 大场景族覆盖 `guided-tutorial` 教程闭环、`?scenario=` 快进、全视口零滚动、双模式/残缺/篡改/卸载、联机隐藏信息隔离与重连、前后端 `data/logs/` 零报错）+ **`/browser` 教程与全流程实机闭环（获授权时必跑）** + **Antigravity 原生多模态反网页表单视觉验收**（CLI 绑定 `appHash` 与截图校验 `visual-review.json`） | 全自动闭环（仅熔断时升级人工） |
| **阶段 D：人工实机与回流** | 正式运行态 + 用户本机目录 `.tgp` 包 | `bug-replay.json` / `diagnostics-bundle.json` → `scripts/collect-ai-logs.mjs` 聚合 `data/logs/` 脱敏上下文 → 最小失败回归单测 / 剧本 → 修复补丁 | 回归用例由 RED 转 GREEN + 全量门禁与 `browser-playtest-spec.md` 复测绿灯 | **🚧 审批门 #3**：依 `browser-playtest-spec.md` 完成最终实机测试与体验验收（含显式授权 `/browser` 复核） |

### 3.1 脱敏游戏标识（UUID v4）与本地私有映射表

- 所有通过自动化流水线生产的新游戏，其可入库目录 `games/<game-id>/` **固定使用标准小写 RFC 4122 UUID v4** 作为 `gameId`（如 `550e8400-e29b-41d4-a716-446655440000`），避免目录名、包名、路由或任何源码片段泄露原版商业名称。
- 本机私有映射关系仅保存于 `data/pipeline/game-registry.local.json`（受 `data/` 与 `*.local.*` 双重 `.gitignore` 隔离），记录 `gameId ↔ inputDir` 与可选本机备注（`localAlias`）。
- 执行 `uv run --project pipeline/cli tgf-pipeline init --input-dir <private-dir>` 时自动生成 UUID 并登记映射；可通过 `tgf-pipeline list-local-games` 在本机查阅映射列表；后续 `check-readiness`、`prepare-inputs` 与 `check-copyright` 自动按映射定位对应私有输入目录。

### 3.2 原始输入完备度三级门禁（L0 / L1 / L2）

阶段 A 启动前须先执行只读预检 `uv run --project pipeline/cli tgf-pipeline check-readiness --input-dir <private-dir>`（或 `--game <uuid>`），CLI 自动兼容标准三目录（`rulebook/components/reference`）与常见实机目录结构（如 `rule-book/`、`assets/Images/`、`assets/Models/`、根目录 PDF），按以下三级判定是否满足开发底线：

| 级别 | 涵盖内容 | 缺失时的处理策略 |
| :--- | :--- | :--- |
| **L0 阻断级（必须齐备）** | ① 完整核心规则文本（PDF/MD/TXT 或规则书扫描页图）；② 全部卡牌/实体机制数据（规则书附录、结构化配件表或可切分的卡表图集） | 任一 L0 缺失立即返回 `BLOCKED`（退出码 `1`），暂停进入阶段 A，提示用户补齐材料或显式授权阶段 A 联网补录 |
| **L1 降级级（缺失不阻塞）** | 指示物/Token、行内图标、版图插画、卡背、桌面背景、3D 模型（`.obj`/`.fbx` 提示在打包 `.tgp` 前转为 `.glb`） | 缺失**绝不阻塞**流水线，严格遵循 1A 策略在占位模式下以程序化几何/中性标签可玩呈现，待用户后续通过本地 `.tgp` 注入正式素材 |
| **L2 忽略级（自动跳过）** | 封面、盒绘、缩略图、宣传图（如 `thumbnails/`、`covers/`、`promo/`、`__MACOSX/`） | 预处理与就绪检直接忽略并列明清单，不纳入槽位或规则解析 |

- 当输入包含多张同尺寸卡表图集（Sprite Sheet）时，`check-readiness` 与 `prepare-inputs` 自动推断（或接受 `--sheet-grid <列>x<行>` 显式指定）网格布局，切出非空单卡 PNG 至 `data/pipeline/<game-id>/prepared/sheets/` 供多模态核验，同时自动过滤纯白/纯黑/透明空位。

### 3.3 阶段 A 可选联网检索补录规范（默认关闭）

为应对官方勘误（FAQ/Errata）、边界规则澄清或缺失配件参数表，阶段 A 允许在严格约束下使用联网检索，但必须同时满足**四条护栏**：

1. **默认关闭、显式授权**：流水线默认纯离线运行；仅在用户当前会话显式授权联网搜索时启用。
2. **严格限定用途与 1A 零抄录**：仅用于核对官方 FAQ/勘误、规则边界澄清或缺失配件清单；严禁将原版说明长句复制到仓库，严禁下载官方图片/模型/PDF 进入 `games/`。
3. **原始链接与查询词严格私有**：所有联网查询词（`query`）与外部链接（`url`）仅允许写入已 `.gitignore` 的 `data/pipeline/<game-id>/web-research.local.json`，**严禁**写入 `games/<uuid>/approval/phase-a-review.md` 或任何可入库文件（防止 URL 路径泄露商业游戏名）。
4. **审批门 #1 人工逐条签字**：所有联网补录条目必须以去主题化中性中文摘要（不含任何 URL 与原版专有名词）、来源权威级别（`official_faq_errata` / `community_ruling` / `third_party_cardlist`）与置信度呈现于 `approval/phase-a-review.md` 第 7 节，经审批门 #1 人工确认后方可锁定进入阶段 B。

### 3.4 双轨合规模式（`public-1a` / `private-mod`）、`pack-mod` 与私有游戏仓

为在永久守住公开平台仓 1A 红线的同时消除私有桌游术语晦涩痛点，M3 演进引入双轨合规档位与 `.tgm` Mod 运行期装配：

| 检查项 | `public-1a`（公开平台仓强制默认） | `private-mod`（独立私有游戏 Monorepo） |
| :--- | :--- | :--- |
| `gameId` 命名 | 强制 RFC 4122 UUID v4（带 `--input-dir` 时硬校验） | 允许语义化 kebab-case（或 UUID） |
| 文本与名称 | 强制中性代号 + 专有名词词表硬拦截 | 放行正式中文译名与简明机制描述（跳过专有名词拦截，仍建议保留 `StringResolver` 键） |
| 占位图与色系 | 抽象几何占位 | 允许贴合主题的程序化矢量剪影与生态色系 |
| 官方图片 / PDF / 3D 模型 / 音频 / `inputs/` / `*.local.*` / `*.tgp` / `*.tgm` | **绝对禁止入库（硬拦截）** | **绝对禁止入库（硬拦截）** |
| 原书超长原文 n-gram 抄录 | 硬拦截（`error`） | 降级为告警（`warning`），仍严禁入库原书 PDF/扫描图 |
| 交付与加载方式 | 基准样板内置于平台仓 | `tgf-pipeline pack-mod --game <id>` 产出 `.tgm` 热导入平台货架 |

- **防降级与公开仓保护**：`profile` 持久化于 `games/<id>/.pipeline-state.json`（禁止直接手改）。在含 `packages/portal` + `packages/server` 的公开平台仓中，CLI 硬拒绝 `init --profile private-mod` 与 `check-copyright --profile private-mod`，且任何仓库均禁止将已持久化的 `public-1a` 降级为 `private-mod`。
- **私有游戏 Monorepo 脚手架与双向跨目录解耦（方案 C + `modRepos` 注册表）**：执行 `tgf-pipeline init-private-repo --target <dir> [--platform-root <dir>] [--register-mod-repo]` 可在**任意磁盘路径（无需与平台仓共用父目录）**初始化独立私有仓：Git 跟踪文件（`.tgf-repo.json`、根 `package.json`、`games/<id>/*/package.json`）仅保留标准 SemVer（如 `^0.1.0`），零跨仓相对路径，向前无缝兼容未来 npm/GitHub Packages 发布；本地研发期通过 `tgf-pipeline --repo-root . link-platform [--platform-root <dir>] [--save-user-default] [--alias <name>] [--set-default-mod-repo]` 一键完成双向本机绑定：
  1. **`module -> factory`**：写入已忽略的 `.tgf-repo.local.json`（工作树自动镜像主仓），维护 `.tgf-sdk/{core,asset-kit}` 软链供 `pnpm-workspace.yaml` `overrides` 接管，并同步维护已忽略的 `.agents/skills` 与 `.agents/rules` 软链（私有仓零复制继承平台 Skill 与规则，零副本漂移）；平台定位统一遵循 `--platform-root` > `TGF_PLATFORM_ROOT` > 自身为平台仓 > 仓内/主仓 `.tgf-repo.local.json` > `.tgf-sdk/` > `~/.config/tabletop-game-factory/config.json` > 旧 `.tgf-repo.json` > CLI 安装目录。
  2. **`factory -> module`（由平台仓冷启动主导工作流）**：`link-platform` 默认将该私有仓的主仓根目录（自动规整 `.worktrees/<slug>`）登记到永不入库的用户级 `~/.config/tabletop-game-factory/config.json`（`TGF_USER_CONFIG_PATH`）`modRepos` 与 `defaultModRepo`；在公开平台仓主导流水线时，通过 `tgf-pipeline list-mod-repos` 发现本机已登记私有仓及活跃工作树，并使用 `tgf-pipeline --mod-repo <alias|default> [--worktree <slug>] ...` 或在 `run_workflow` 参数传入 `mod_repo` / `worktree` 直接操作目标私有仓，无需记忆或硬编码物理绝对路径。
- **`.tgm` 一键打包与双重验证**：执行 `uv run --project pipeline/cli tgf-pipeline pack-mod --game <id> [--prototype-only] [--version <semver>]` 时，CLI 依次校验审批锁（C1 须过 Gate #1，完整 `app.mjs` 须过 Gate #2）、运行合规检查、调用 `scripts/pack-mod.mjs` 打包并扫描 `server/rules.mjs` 静态安全红线，再由 Python 侧独立复核 ZIP 路径、SHA-256、Profile 一致性与零二进制媒体，最终产出至已忽略的 `data/mods/<gameId>-v<version>.tgm`。

### 3.5 阶段 0：原始桌游资源采集、完整性核验与锁定术语汉化

面对混杂多模块、多份 PDF（含叙事/剧本大书）与整张卡表图集的原始桌游目录，流水线在阶段 A 前置提供自动启用的 [raw-asset-intake](../../.agents/skills/raw-asset-intake/SKILL.md) 阶段 0 工作流，所有产物严格隔离于已忽略的 `inputs/<slug>/`：

1. **扫描与默认策略直通物化**：执行 `tgf-pipeline intake-scan --source <raw-dir>` 识别桌面模拟模组（`Workshop/*.json` + 缓存资源，并在 `unmatchedUrlRefs` 直出未匹配 URL 对象上下文）或通用目录。若用户未在对话中显式限定范围或要求联网，默认按「全范围（`--modules all`）+ 规则书/剧情书/其他文档自动分类 + 关闭联网搜索」直接执行 `intake-confirm-scope` 与 `intake-materialize`（默认 `hardlink`、跨盘降级 `copy`，无损切分单卡，隔离叙事/剧本 PDF 不进入阶段 A 拆页）。
2. **完整性核验与术语草案生成**：交叉比对本地清单（及已获授权时的社区配件表）生成 `completeness-report.json` 并由 `intake-record-completeness` 渲染 `completeness-report.md`；随后基于核心规则与配件提炼 `glossary.json` 草案（`locked: false`，不中途拦截），任何未豁免 L0 缺失一并留待完工审批时由人工补齐或附理由 `--waive-l0`。
3. **全页图文双轨对照汉化、AI 多模态复审与完工后人工审批**：核心规则 `>= 16` 页或待汉化实体 `>= 40` 项时调用 `run_workflow` 执行 `intake_localize.py`——默认 `render_mode="hybrid"` 全页无损渲图（`max_render_pages=None` 全页不截断、`scale >= 1.0` 严禁降采样、超限自动无损重叠分块切图）叠加逐页提取文本与逐页质量体检（空页/低字数/乱码/多栏碎片），按 `rule_page_chunk_size` 切分并发分片，提取以页图视觉排版、表格数值与行内图标为准；每片通过确定性校验后默认由只读 `research` 复审代理（`Intake-Rule-Verify-*`、`verify_scope="all"`、`verify_model="pro"`）逐页对照原图复核，不通过带精确页码自动回炉重试并落盘 `meta/localize-shards/verification-report.json`；剧情书默认隔离，显式开启 `include_narrative=true` 时走同一管线写入 `narrativeSummaries`；草案模式强制全词条一致并经 `intake-validate --allow-draft-glossary` 预检后进入**完工人工审批**。用户口头批准后 AI 代跑 `intake-lock-glossary`（未修改草案时自动无感同步 `localized-catalog.json` 与分片索引哈希）及严格 `intake-validate` 放行下游（启用联网核查时须留存私有 `meta/web-research.local.json` 溯源）。
4. **无缝桥接阶段 A**：`check-readiness`、`prepare-inputs` 与 `check-copyright` 自动识别 `intake-manifest.json`，零重复切卡、跳过叙事 PDF 渲染并按合规档位消费 `glossary.json` 与 `localized-catalog.json`（`private-mod` 直接复用锁定中文译名与机制；`public-1a` 将官方中英原词全量写入 `deThemeMap` 防泄露、公共字段仅写中性中文 `{{KEY}}`）。

---

## 4. 状态机、双审批锁与硬熔断规范

- **确定性状态文件**：每款游戏由 `pipeline/cli/` 维护 `games/<game-id>/.pipeline-state.json`，严禁依赖 LLM 记忆追踪阶段或修复次数：
  ```json
  {
    "gameId": "example-game",
    "profile": "public-1a",
    "phase": "B",
    "gate1": { "approved": true, "approvedAt": "...", "specHash": "sha256:..." },
    "gate2": { "approved": false, "approvedAt": null, "prototypeHash": null },
    "fixLoop": { "round": 0, "maxRounds": 5, "lastFailureHash": null, "consecutiveSameFailures": 0 }
  }
  ```
- **审批锁硬拦截（M2 Hook 强化）**：
  - 写入 `games/<id>/rules/src/**` 前硬校验 `gate1.approved === true` 且 `specHash` 与当前 `clauses.json`/`slots.json` 一致；
  - 写入 `games/<id>/app/**` 前硬校验 `gate2.approved === true` 且 `prototypeHash` 有效。
- **自动修复硬熔断**：
  - 单阶段自动修复上限为 **5 轮**；
  - 每次门禁失败由 CLI 计算归一化错误签名 `failureHash`；若**连续 2 轮** `failureHash` 相同（无收敛）或超过 5 轮，立即熔断阻断继续修改，输出诊断报告（含 `diagnostics-bundle.json`、`scripts/collect-ai-logs.mjs` 聚合的 `data/logs/` 脱敏摘要、diff 与尝试历史）移交人工裁定。

---

## 5. 多 Agent 编排引擎与 Gemini 模型分层规范

### 5.1 三档编排模式
1. **Antigravity 原生多模态驱动 + Python CLI 确定性 `prepare/ingest/validate` 契约（零外部 API Key）**：`pipeline/cli/`（Python 3.13 + `uv`）负责确定性预处理与强门禁（`prepare-inputs` PDF 拆页与文本提取、SQLite FTS5 索引构建、Pydantic 契约校验、1A 版权与 n-gram 文本查重、`prepare-visual-review` / `validate-visual-review` 截图绑定校验、统一 `run-gate` 与熔断器）；规则书多模态页图解析与 C2 截图视觉评审由 Antigravity 会话 / `run_workflow` 子代理按专属 Skill 直接读图产出强类型 JSON 交由 CLI 入库验收，同时保留未来零重构外接 `google-genai` / `google-adk` 的无状态扩展口。
2. **标准编码与动态并发（默认无人值守引擎）**：
   - 平台建设与有序强耦合任务：采用 `Subagent-driven`（每任务独立实现子代理 + 独立审阅子代理 + 终审单波修复）；
   - M2 桌游生产与审批门打回后的迭代整改：CLI 根据规则与槽位规模自动判别——轻中体量顺序执行；中大型复杂桌游（如阶段 0 核心规则 `>= 16` 页或待汉化实体 `>= 40` 项，以及阶段 A/B/C1/C2 页数 `>= 16`、含卡表图集、卡牌/实体 `>= 30` 或独立交互模块 `>= 5`）自动使用 Antigravity `run_workflow`（`intake_localize.py` / `phase_a_parallel_extract.py` / `phase_b_c_parallel_build.py`，通过 `parallel()` + `pipeline()` 原生兼容 `private-mod` 独立仓）分片并发，并由独立只读 `research` Verifier（C1/C2 同步看图复审）收口验收。严禁因用户提出小改反馈而脱离 `run_workflow` + `run-gate` 退回手工脚本硬改。
3. **重火力协作模式（原生 `/swarm` — 仅人工显式授权启用）**：
   - 阶段 A CLI 在 `approval/phase-a-review.md` 中对超大型复杂桌游给出启用建议；
   - 严禁模型静默自启 `/swarm`，仅在用户显式输入 `/swarm` 或点名授权专属调度 Skill 时启用；
   - 启用时强制满足：**单文件所有权严格互不重叠 + `workspace:"share"` 隔离写入 + 至少 1 名专职只读 `verifier` 跑测把关**。

### 5.2 Gemini 模型分层原则
- **旗舰推理档（高推理/高视觉能力）**：架构设计、规则书复杂条款与多模态图标解析、跨包核心契约实现、重要安全模块审阅、全分支终审与修复第 4–5 轮升级接管；
- **标准/高速档（Flash 级）**：明确单文件实现、机械数据/槽位生成、常规批量单测补写、范围复审（Scoped Re-review）与常规视觉巡检；
- 每次派发子代理必须显式声明模型档位，避免无意识继承最高成本模型造成配额浪费。

---

## 6. 项目 Skills 与 Hooks 工程标准

### 6.1 Skills 规范（`.agents/skills/<name>/`）
- `SKILL.md` 必须含 YAML frontmatter（`name`、`description`），正文精简聚焦流程与门禁（建议 ≤ 200 行）；
- 冗长 Schema、示例模板放 `references/` 按需读取；复杂确定性校验封装在 `scripts/` 以相对链接调用；
- 禁止在 Skill 中复制仓库通用编码常识，只写该阶段专属流程与验收标准。

### 6.2 Hooks 规范（`.agents/hooks.json` + `.agents/hooks/*.mjs`）
- 严格遵守 Antigravity camelCase protojson 契约：
  - `PreToolUse` 阻断必须以**退出码 `0`** 向 `stdout` 输出 `{"decision":"deny","reason":"..."}`（非零退出会 fail-open 导致放行）；
  - `Stop` 钩子必须先判断 `payload.continuationActive === true` 立即放行，防止触发无限续跑循环；
- 每一条新增 Hook 必须配套独立的确定性单元测试（置于 `tests/architecture/harness-hooks.test.mjs`），覆盖拦截、放行与异常兜底三条路径。
