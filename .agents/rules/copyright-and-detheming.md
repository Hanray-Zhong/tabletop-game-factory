---
trigger: model_decision
description: 1A 严格去主题化与版权隔离规范：在编写或审查游戏规则、槽位契约、资源包加载、UI 文案或查重门禁时加载。
---

# 1A 严格去主题化与版权隔离规范

本仓库所有可入库代码与发布构建必须满足 **零版权风险（1A）**：不含官方图片、音频、PDF、原版规则正文、原版商标名、卡名、派系/角色名或版权风味文案。

## 1. 产物隔离清单

- **严格本地私有（禁止入库、禁止打包、禁止被 `src/` 引用）**：
  - `inputs/<game-id>/`（原始规则书、扫描图、官方表）
  - `games/<game-id>/rules/kb/de-theme-map.local.json`
  - `games/<game-id>/rules/kb/index.local.sqlite`
  - 一切 `*.local.*` 与 `*.sqlite` 文件
- **可入库去主题化产物**：
  - `clauses.json`、`ambiguities.json`、`public-summary.json`、`slots.json`
  - 全部实体使用中性代号与模板插值键（如 `{{CARD_014}}`、`{{RES_A}}`、`{{ICON_ATK}}`、`{{DIE_1_FACE_3}}`）

## 2. 资产与文案解析规则

- 禁止向 `games/` 或 `packages/` 写入或静态 `import` 任何 `.png`、`.jpg`、`.jpeg`、`.webp`、`.gif`、`.pdf`。
- 图片、图标、骰面必须通过 `@factory/asset-manager` 提供的 `AssetResolver` 获取，缺失时回退至 `@factory/asset-kit` 程序化占位渲染。
- 名称与规则提示必须通过 `StringResolver` 解析模板键：
  - 未导入 `.tgp` 资源包时渲染中性占位文本；
  - 导入 `strings.json` 缺键时降级回中性占位文本，且所有外部文本必须按纯文本渲染/转义，严禁 `dangerouslySetInnerHTML`。
- `full-card` 模式防重影：主卡面节点渲染整图时隐藏卡框与叠加文字，将数值与覆盖文案改放悬停/详情抽屉与 `aria-label`。
- Replay 导出（`exportReplaySnapshot`）仅含 `gameId`、初始配置、`seed`、`actionLog`、`stateHash` 与激活包元信息/渲染模式，禁止包含 `data:` 图片 URI 或用户 `strings.json` 内容。

## 3. 常见反例（禁止）

- ❌ 在 `games/demo/rules/kb/clauses.json` 出现原版卡名、派系名或规则书原句摘录。
- ❌ 在 `games/demo/app/src/Card.tsx` 写 `import art from './card.png'` 或硬编码英文/中文官方卡名。
- ❌ 在 `packages/` 或 `games/*/src/` 中读取 `inputs/`、`*.local.*` 或 `*.sqlite`。
- ❌ 执行 `git add -f inputs/...` 或将本地测试图片放入工作区源码树。
