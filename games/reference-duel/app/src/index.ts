export { CardInspector, type CardInspectorProps } from './CardInspector.js';
export { HudOverlay, type HudOverlayProps } from './HudOverlay.js';
export { QaBridgeBar, type QaBridgeBarProps } from './QaBridgeBar.js';
export { RulesDrawer, type RulesDrawerProps } from './RulesDrawer.js';
export { SemanticOverlay, type SemanticOverlayProps } from './SemanticOverlay.js';
export { GameClient, ReferenceDuelApp, type ReferenceDuelAppProps } from './GameClient.js';
export { mountReferenceDuelApp } from './mount.js';
export { appI18n } from './locales/zh-CN.js';
export {
  computeStageLayout,
  hitTestBoardCard,
  hitTestDice,
  hitTestHandCard,
  hitTestZone,
  type StageLayout,
} from './stage/stage-layout.js';
