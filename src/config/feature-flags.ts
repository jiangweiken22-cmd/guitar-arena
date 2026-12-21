/** Release defaults: experimental analysis must be opted into explicitly. */
export const FEATURE_FLAGS = {
  stablePitchProvider: true,
  localPostPracticeTranscription: false,
  autoStringFretUnlock: false,
  /* 练吉他最终计划 §17 P0:五项新能力开关,默认全开;灰度/回滚时单独关闭。
     名称沿用计划的 kebab-case,跨端(前端/服务端/文档)保持一致。 */
  'character-roster-v2': true, // 角色库 v2:六默认角色 + 自定义角色 + 主角/配角切换
  /* 保留 flag 名称以兼容已有配置；运行时图片统一走 MiniMax image-01-live
     (server/image-provider.mjs),Kimi 仅负责文字/视觉理解与历史 SVG 兼容读取。 */
  'kimi-image-only': true,
  'chest-opening-v2': true, // 宝箱开启状态机与动画
  'collection-cards-v1': true, // 卡牌收集系统
} as const
