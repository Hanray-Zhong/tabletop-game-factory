# Third-Party Notices

本仓库（Tabletop Game Factory，[MIT License](LICENSE)）在 `.agents/skills/` 中以工作区 Skill 形式集成了下列开源项目精选子集，并严格保留其原始许可证、版权声明与 `NOTICE` 归属。

---

## awesome-gamedev-agent-skills

- **上游仓库**：<https://github.com/gamedev-skills/awesome-gamedev-agent-skills>
- **版权声明**：Copyright 2026 Abhishek Barali and the awesome-gamedev-agent-skills contributors
- **许可证**：Apache License, Version 2.0（完整原文见 [docs/third-party/awesome-gamedev-agent-skills/LICENSE](docs/third-party/awesome-gamedev-agent-skills/LICENSE)）
- **上游 NOTICE 原文**：完整保留于 [docs/third-party/awesome-gamedev-agent-skills/NOTICE](docs/third-party/awesome-gamedev-agent-skills/NOTICE)

### 迁入的工作区 Skill 清单（18 项）

- **Web 2D/3D 渲染栈（5 项）**：`pixijs-rendering`、`phaser-core`、`threejs-scene-setup`、`threejs-gltf-loading`、`threejs-materials-lighting`
- **桌游核心机制与表现体验（9 项）**：`card-game`、`game-feel`、`game-ui-ux`、`camera-systems`、`performance-optimization`、`input-systems`、`procedural-gen`、`puzzle`、`dialogue-systems`
- **专项增强（4 项）**：`audio-design`、`shader-programming`、`ai-behavior-trees-utility-ai`、`game-ai`

### 依据 Apache-2.0 第 4(b) 条的改动说明

1. **全部 18 份 `SKILL.md`**：在 YAML frontmatter 中补充 `license: Apache-2.0` 与 `metadata`（`upstream`、`tier: workspace-domain`），并在正文首行增加本仓来源归属与优先级说明（严格低于本仓 `AGENTS.md` 与三层/1A 架构红线）。
2. **`card-game/SKILL.md`**：为满足本公开平台仓 1A 零商业作品名红线，将示例对照表、预算示例与参考说明中的商业卡牌游戏名称及外部 Wiki 链接泛化为中性玩法原型表述，保留全部数值模型、概率公式与工程约束。
3. **`input-systems/SKILL.md` 与 `input-systems/references/buffering-and-accessibility.md`**：为满足本公开平台仓 1A 零商业平台名红线，将桌面手柄重映射层的商业平台名称及专有 API/字段名称泛化为中性平台手柄重映射与标准 Gamepad API 指引。
4. **`puzzle/SKILL.md`**：为满足本公开平台仓 1A 零商业作品名红线，将三消、逻辑方格与规则推箱示例中的商业游戏名称泛化为中性解谜流派表述，保留全部求解器、撤销与关卡验证流程。
