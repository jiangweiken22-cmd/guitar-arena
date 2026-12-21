/**
 * 静态位图库映射（位图方案的前端单一事实来源）。
 *
 * 口径：对齐服务端 world-plan.mjs FALLBACK_ASSETS，但以本机 public/assets/generated/
 * 实际文件与前端 catalog（domain/progress.ts SHOP_ITEMS）为准。
 *
 * 规则：
 * - 素材未就绪（queued/generating/failed/missing）时优先映射到这里的静态位图；
 *   确实无任何位图可映射的场景才保留「生成中/生成失败」诚实文字占位，
 *   绝不允许用代码绘制的 SVG/CSS 假图冒充素材。
 * - 缺口素材由生成批次补齐，统一命名 `<catalog或状态id>-20260916.webp`；
 *   链首引用该约定路径，链尾必须是已确认存在的通用位图，
 *   渲染层（BitmapImage / ChestFigure）用 onError 逐级降级，绝不破图。
 */

import { SHOP_ITEMS } from './progress'
import type { ChestAssetState } from '../lib/api/chests'

const generated = (name: string) => `./assets/generated/${name}`

/** 通用兜底位图（文件已确认存在于 public/assets/generated/，回退链终点专用）。 */
export const GENERIC_BITMAPS = {
  /* A generic character fallback must not impersonate the fox or another
     named role; stable built-in/template artwork is resolved upstream. */
  avatar: generated('character-placeholder-20260918.svg'),
  stage: generated('stage-starlight-forest-20260907.jpg'),
  stageItem: generated('prop-guitar-playing-20260907.webp'),
  chestClosed: generated('chest-closed-20260907.webp'),
  chestOpen: generated('chest-open-20260907.webp'),
} as const

/**
 * 宝箱五状态位图回退链（对齐 server/chests.mjs CHEST_ASSET_STATES）。
 * 20261001 原型批次（同模连拍 3D 紫金星宝箱，-transparent 抠图版）为链首；
 * 并存期旧 20260907/20260916 webp 居中兜底，链尾是已确认存在的通用位图。
 */
export const CHEST_STATE_BITMAPS: Record<ChestAssetState, readonly string[]> = {
  closed: [generated('prototype-chest-closed-20261001-transparent.png'), GENERIC_BITMAPS.chestClosed],
  shaking: [generated('prototype-chest-shaking-20261001-transparent.png'), generated('chest-shaking-20260916.webp'), GENERIC_BITMAPS.chestClosed],
  ajar: [generated('prototype-chest-ajar-20261001-transparent.png'), generated('chest-ajar-20260916.webp'), GENERIC_BITMAPS.chestOpen],
  open: [generated('prototype-chest-open-20261001-transparent.png'), GENERIC_BITMAPS.chestOpen],
  'reward-reveal': [generated('prototype-chest-reward-reveal-20261001-transparent.png'), generated('chest-reward-reveal-20260916.webp'), GENERIC_BITMAPS.chestOpen],
}

/**
 * 基础展示台道具（domain/assets.ts BASE_STAGE_ITEM_VARIANTS）位图回退链：
 * 20260916 批次专属位图 + 通用道具兜底。
 */
export const BASE_STAGE_ITEM_BITMAPS: Record<string, readonly string[]> = {
  'music-stand': [generated('music-stand-20260916.webp'), GENERIC_BITMAPS.stageItem],
  'star-lamp': [generated('star-lamp-20260916.webp'), GENERIC_BITMAPS.stageItem],
  'practice-rug': [generated('practice-rug-20260916.webp'), GENERIC_BITMAPS.stageItem],
}

export type ItemBitmap = { src: string; alt: string }

/** 商城道具缩略位图（catalog id → 20261001 原型批次抠图位图；迁移自 views/shared.tsx，文案不变）。 */
export const SHOP_ITEM_BITMAPS: Record<string, ItemBitmap> = {
  'skin-sun': { src: generated('prototype-sticker-starlight-20261001-transparent.png'), alt: '星光皮肤' },
  'skin-rainbow-kitty': { src: generated('prototype-sticker-rainbow-kitty-20261001-transparent.png'), alt: '彩虹小猫皮肤' },
  'skin-moon': { src: generated('prototype-sticker-moon-jelly-20261001-transparent.png'), alt: '月光水母皮肤' },
  'skin-rainbow-cloud': { src: generated('prototype-sticker-little-cloud-20261001-transparent.png'), alt: '小云云皮肤' },
  'skin-magic-note': { src: generated('prototype-sticker-music-note-20261002-transparent.png'), alt: '魔法音符皮肤' },
  'skin-snowflake': { src: generated('prototype-sticker-snowflake-20261001-transparent.png'), alt: '冰晶雪花皮肤' },
  'skin-star-candy': { src: generated('prototype-sticker-star-candy-20261001-transparent.png'), alt: '星星糖果皮肤' },
  'skin-crown': { src: generated('prototype-sticker-crown-20261001-transparent.png'), alt: '小皇冠皮肤' },
  'skin-magic-wand': { src: generated('prototype-sticker-magic-wand-20261001-transparent.png'), alt: '星光魔法棒皮肤' },
  'skin-crystal-gem': { src: generated('prototype-sticker-crystal-gem-20261001-transparent.png'), alt: '水晶宝石皮肤' },
  'skin-mini-ship': { src: generated('prototype-sticker-mini-ship-20261001-transparent.png'), alt: '迷你飞船皮肤' },
  /* 20261005:边框是展示台整体相框，旧圆环素材不再进入商城或舞台。 */
  'border-pine': { src: generated('prototype-stage-frame-starlight-20261006-v6.png'), alt: '星辉边框' },
  'border-firefly': { src: generated('prototype-stage-frame-rainbow-20261006-v6.png'), alt: '彩虹桥边框' },
  'border-wave': { src: generated('prototype-stage-frame-cloud-20261006-v6.png'), alt: '云朵边框' },
  'border-rainbow-cloud': { src: generated('prototype-stage-frame-storm-20261006-v6.png'), alt: '幻影闪电边框' },
  'border-lemon-goggle': { src: generated('prototype-stage-frame-sky-explorer-20261006-v6.png'), alt: '星际飞船边框' },
  'border-ice-crystal': { src: generated('prototype-stage-frame-ice-20261006-v6.png'), alt: '冰晶雪花边框' },
  'border-foodie-tour': { src: generated('prototype-stage-frame-crystal-20261006-v6.png'), alt: '水晶花园边框' },
  /* 20261007 v2: corner badges are independent ribbon-free transparent marks;
     keep the previous batch out of the production chain. */
  'badge-gold': { src: generated('prototype-stage-badge-gold-note-20261007-v2.png'), alt: '金色音符徽章' },
  'badge-silver': { src: generated('prototype-stage-badge-silver-note-20261007-v2.png'), alt: '银色音符徽章' },
  'badge-diamond': { src: generated('prototype-stage-badge-diamond-note-20261007-v2.png'), alt: '钻石音符徽章' },
  'badge-rainbow': { src: generated('prototype-stage-badge-rainbow-note-20261007-v1.png'), alt: '彩虹音符徽章' },
  'badge-moon': { src: generated('prototype-stage-badge-moon-note-20261007-v1.png'), alt: '月光音符徽章' },
  'badge-forest': { src: generated('prototype-stage-badge-forest-note-20261007-v1.png'), alt: '森林音符徽章' },
  'badge-rhythm': { src: generated('prototype-stage-badge-rhythm-note-20261007-v1.png'), alt: '节拍音符徽章' },
  'badge-startrail': { src: generated('prototype-stage-badge-startrail-note-20261007-v1.png'), alt: '星轨音符徽章' },
  'poster-star': { src: generated('prototype-poster-frame-starlight-20261001-transparent.png'), alt: '星光海报边框装扮样稿' },
  'poster-rainbow': { src: generated('prototype-poster-frame-rainbow-20261001-transparent.png'), alt: '彩虹海报边框装扮样稿' },
  'gear-compass': { src: generated('prototype-gear-star-map-20261001-transparent.png'), alt: '星图罗盘商店装备' },
  'gear-tent': { src: generated('prototype-gear-cloud-tent-20261001-transparent.png'), alt: '云朵帐篷商店装备' },
  'gear-harmonica': { src: generated('prototype-gear-harmonica-20261001-transparent.png'), alt: '回声口琴商店装备' },
  'gear-telescope': { src: generated('prototype-gear-telescope-20261001-transparent.png'), alt: '星光望远镜商店装备' },
  'gear-storybook': { src: generated('prototype-gear-storybook-20261001-transparent.png'), alt: '爸爸的科普故事书商店装备' },
}

/* 旧本地缓存和历史截图仍可能请求这些键；保留只读别名，正式目录不再暴露它们。 */
Object.assign(SHOP_ITEM_BITMAPS, {
  'sticker-sun': { ...SHOP_ITEM_BITMAPS['skin-sun'] },
  'sticker-squirrel': { ...SHOP_ITEM_BITMAPS['skin-rainbow-kitty'] },
  'sticker-moon': { ...SHOP_ITEM_BITMAPS['skin-moon'] },
  'sticker-rainbow-cloud': { ...SHOP_ITEM_BITMAPS['skin-rainbow-cloud'] },
  'sticker-banana': { ...SHOP_ITEM_BITMAPS['skin-magic-note'] },
  'sticker-snowflake': { ...SHOP_ITEM_BITMAPS['skin-snowflake'] },
  'sticker-dumpling': { ...SHOP_ITEM_BITMAPS['skin-star-candy'] },
  'sticker-crown': { ...SHOP_ITEM_BITMAPS['skin-crown'] },
  'sticker-magic-wand': { ...SHOP_ITEM_BITMAPS['skin-magic-wand'] },
  'sticker-crystal-gem': { ...SHOP_ITEM_BITMAPS['skin-crystal-gem'] },
  'sticker-mini-ship': { ...SHOP_ITEM_BITMAPS['skin-mini-ship'] },
  'frame-pine': { ...SHOP_ITEM_BITMAPS['border-pine'] },
  'frame-firefly': { ...SHOP_ITEM_BITMAPS['border-firefly'] },
  'frame-wave': { ...SHOP_ITEM_BITMAPS['border-wave'] },
  'frame-rainbow-cloud': { ...SHOP_ITEM_BITMAPS['border-rainbow-cloud'] },
  'frame-lemon-goggle': { ...SHOP_ITEM_BITMAPS['border-lemon-goggle'] },
  'frame-ice-crystal': { ...SHOP_ITEM_BITMAPS['border-ice-crystal'] },
  'frame-foodie-tour': { ...SHOP_ITEM_BITMAPS['border-foodie-tour'] },
})

/** 道具合成产出的边框位图（非商城目录）。 */
export const CRAFTED_FRAME_BITMAPS: Record<string, ItemBitmap> = {
  'frame-dawn': { src: generated('prototype-stage-frame-dawn-20261006-v6.png'), alt: '星桥晨曦边框' },
}

/** 道具的官方舞台位图(场景摆件等不随角色合成的独立道具:官方透明素材即舞台素材,无需逐账号生成)。 */
export function itemBuiltinStageBitmap(itemId: string): string | undefined {
  return (SHOP_ITEM_BITMAPS as Record<string, ItemBitmap>)[itemId]?.src
}

/**
 * 道具缩略图位图回退链：商城目录 → 合成边框 → 基础展示台道具 → 通用道具兜底。
 * srcs 首项为主图，其余为 onError 逐级降级位图（全部已确认存在或为批次约定路径）。
 */
export function itemThumbnailChain(itemId: string): { srcs: readonly string[]; alt: string } {
  const shop = (SHOP_ITEM_BITMAPS as Record<string, ItemBitmap>)[itemId]
  if (shop) return { srcs: [shop.src], alt: shop.alt }
  const crafted = CRAFTED_FRAME_BITMAPS[itemId]
  if (crafted) return { srcs: [crafted.src], alt: crafted.alt }
  const stageItem = BASE_STAGE_ITEM_BITMAPS[itemId]
  if (stageItem) return { srcs: stageItem, alt: '展示台道具' }
  return { srcs: [GENERIC_BITMAPS.stageItem], alt: '展示台道具' }
}

/** 道具缩略图（只取回退链首项；需要完整降级链时用 itemThumbnailChain）。 */
export function itemThumbnail(itemId: string): ItemBitmap {
  const chain = itemThumbnailChain(itemId)
  return { src: chain.srcs[0], alt: chain.alt }
}
