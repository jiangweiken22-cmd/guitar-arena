/**
 * 展示台固定槽位(规格 6.1–6.2 + P8)。
 * - 8 个固定槽位,固定层级 0–100;2026-10-03 起支持 QQ 秀式自由摆放:
 *   独立场景摆件可在画布内拖拽移动与缩放,几何存 progress.stageLayout
 *   并上云(stage_placements.scale/offset_x/offset_y);贴身装备与头顶覆盖物仍自动落位;
 * - 一槽一件(P8/服务端 stage_placements 主键 (user_id, slot)):同槽位装备新物品即替换旧的,
 *   替换确认由界面层负责;装备状态随 Progress.equippedItems 持久化并经 /stage 上云;
 * - 统一坐标系统:场景基准画布 1000×700(STAGE_CANVAS_*),界面用 transform: scale() 整体缩放;
 * - 商城缩略图永不进展示台:商城道具无素材记录不渲染,queued/generating/failed 三态占位,
 *   专属舞台素材 ready(本地桥接)或 succeeded(服务端 generated_assets)后自动替换;
 *   例外:官方透明素材即舞台素材的独立道具(itemBuiltinStageBitmap 命中)直接可用。
 */

import { appearanceSlotOf } from './appearance'
import { resolveAssetUrl, type GeneratedAsset, type GeneratedAssetKind } from './assets'
import { getEquippedItems, isServerManagedItemId, SHOP_ITEMS, type Progress } from './progress'

export type StageSlot =
  | 'head'
  | 'hand'
  | 'companion'
  | 'floor-left'
  | 'floor-right'
  | 'wall'
  | 'table'
  | 'atmosphere'

export type StagePlacement = {
  itemId: string
  generatedAssetId: string
  slot: StageSlot
  zIndex: number
  scale: number
  offsetX: number
  offsetY: number
}

/** 固定层级(规格 6.1):背景 0 → 反应特效 100。 */
export const STAGE_LAYER = {
  stageBackground: 0,
  wall: 10,
  floorLeft: 20,
  floorRight: 20,
  table: 30,
  companion: 40,
  mainCharacter: 50,
  hand: 60,
  head: 70,
  atmosphere: 80,
  /* 外观边框是展示台整体相框，必须压在场景/角色/徽章之上。 */
  frame: 90,
  reactionEffect: 100,
} as const

export const STAGE_SLOT_Z_INDEX: Record<StageSlot, number> = {
  wall: STAGE_LAYER.wall,
  'floor-left': STAGE_LAYER.floorLeft,
  'floor-right': STAGE_LAYER.floorRight,
  table: STAGE_LAYER.table,
  companion: STAGE_LAYER.companion,
  hand: STAGE_LAYER.hand,
  head: STAGE_LAYER.head,
  atmosphere: STAGE_LAYER.atmosphere,
}

/* P8:一槽一件(与服务端 stage_placements 主键 (user_id, slot) 对齐)。 */
export const STAGE_SLOT_CAPACITY: Record<StageSlot, number> = {
  head: 1,
  hand: 1,
  companion: 1,
  'floor-left': 1,
  'floor-right': 1,
  wall: 1,
  table: 1,
  atmosphere: 1,
}

/** 场景基准画布(P8 统一坐标系统):界面渲染用 transform: scale() 整体缩放。 */
export const STAGE_CANVAS_WIDTH = 1000
export const STAGE_CANVAS_HEIGHT = 700

/* ── 头顶道具比例体系(皇冠类贴主角头顶,20261002) ──
   全部走比例不硬编码像素:以主角立绘渲染盒为基准(立绘为竖向构图,
   未被 max-width 截断时盒=图),宽度/位置均为盒的分数。 */

/** 头顶道具宽度 = 主角头部宽度 × 此比例。 */
export const ON_HEAD_WIDTH_RATIO = 0.55

/** 皇冠盒向下压入立绘的比例:补偿素材底部透明边(皇冠抠图底边约 18% 空),
   让视觉上的皇冠沿贴在头顶而不是悬空。 */
export const ON_HEAD_TUCK_RATIO = 0.05

/**
 * 主角头型数据:widthRatio=头宽÷立绘宽;topRatio=头顶÷立绘高(自盒顶向下);
 * centerXRatio=头水平中心÷立绘宽。不同主角头宽不同(胖哒熊猫头大,皇冠也更大);
 * 无头型数据的角色用 DEFAULT_STAGE_HEAD_FIT。
 */
export type StageHeadFit = {
  widthRatio: number
  topRatio: number
  centerXRatio: number
}

export const DEFAULT_STAGE_HEAD_FIT: StageHeadFit = { widthRatio: 0.5, topRatio: 0.03, centerXRatio: 0.5 }

/** 已实测头型的角色(key = 模板 templateId 或本机 avatar id;数值为 alpha 通道实测头宽比)。 */
const STAGE_HEAD_FIT_BY_CHARACTER: Record<string, Partial<StageHeadFit>> = {
  pangda: { widthRatio: 0.63 }, // 胖哒:熊猫头大
  momo: { widthRatio: 0.49 },
  lili: { widthRatio: 0.56 },
  aju: { widthRatio: 0.51 },
  ameng: { widthRatio: 0.59 },
  qiqi: { widthRatio: 0.52 },
  'yiyi-queen': { widthRatio: 0.44 },
}

export function stageHeadFitFor(characterKey: string | null | undefined): StageHeadFit {
  return { ...DEFAULT_STAGE_HEAD_FIT, ...(characterKey ? STAGE_HEAD_FIT_BY_CHARACTER[characterKey] : undefined) }
}

/**
 * 头顶道具的独立配置(允许图标与头饰合成形态不同):
 * - scale:ON_HEAD_WIDTH_RATIO 的道具级倍率;
 * - asset:预留的专用头顶素材(必须是舞台专用生成素材,绝不许回退到商城缩略图)。
 */
export const ON_HEAD_ITEM_RULES: Record<string, { scale?: number; asset?: string }> = {
  'sticker-crown': { scale: 1 },
}

/** 头顶道具渲染宽度占立绘宽的比例 = 头宽比 × 0.55 × 道具倍率。 */
export function onHeadWidthRatio(itemId: string, characterKey?: string | null): number {
  return stageHeadFitFor(characterKey).widthRatio * ON_HEAD_WIDTH_RATIO * (ON_HEAD_ITEM_RULES[itemId]?.scale ?? 1)
}

/** 装备与角色的接触关系(P8):head/hand 槽贴身装备用角色合成图层;其余为独立透明道具。 */
export type StageItemContact = 'body' | 'standalone'

/**
 * 头顶覆盖道具(皇冠类):id 含 crown 的道具贴到主角头顶,
 * 用自己的独立透明素材按主角头宽比例缩放渲染(见 STAGE_HEAD_FIT),
 * 不走「整角色重新合成」的 body 图层——图标可与头饰合成形态不同。
 */
export function isOnHeadOverlayItem(itemId: string): boolean {
  return itemId.includes('crown')
}

export function stageItemContact(itemId: string): StageItemContact {
  if (isOnHeadOverlayItem(itemId)) return 'standalone'
  const slot = slotForItem(itemId)
  return slot === 'head' || slot === 'hand' ? 'body' : 'standalone'
}

/* 装备类道具的默认落位;同一 kind 下不同道具落位不同,用覆盖表精确指定。
   2026-10-03 §一:旧外观/皇冠/展示边框已全部迁出 placements(进外观槽),不再出现在此表。 */
const ITEM_SLOT_OVERRIDES: Record<string, StageSlot> = {
  'gear-compass': 'table', // 星图罗盘放桌上
  'gear-tent': 'floor-left', // 云朵帐篷在左侧地面
  'gear-harmonica': 'table', // 回声口琴放桌上
  'gear-telescope': 'floor-right', // 星光望远镜在右侧地面
  'gear-storybook': 'table', // 科普故事书放桌上
  'egg-golden': 'atmosphere', // 金色惊喜彩蛋化作氛围光效
}

const ITEM_KIND_SLOT: Record<string, StageSlot | null> = {
  /* 2026-10-03 §一:旧外观→皮肤、展示边框→边框,全部迁移进 stage_appearance 外观槽,
     不再占用展示台 placements 槽位(slotForItem 返回 null;装备走 equipAppearance) */
  'poster-frame': null, // 海报边框只用于海报,不上展示台
  'expedition-gear': 'floor-right',
}

/**
 * 道具 → 固定槽位。返回 null 表示该道具不参与展示台 placements 渲染
 * (外观道具走 stage_appearance;海报边框不上展示台)。
 * 合成边框(frame-*)属于整台外观，不进入道具摆放；合成彩蛋(egg-*)归 atmosphere。
 */
export function slotForItem(itemId: string): StageSlot | null {
  const override = ITEM_SLOT_OVERRIDES[itemId]
  if (override) return override
  if (appearanceSlotOf(itemId)) return null
  const shopItem = SHOP_ITEMS.find((item) => item.id === itemId)
  if (shopItem) return ITEM_KIND_SLOT[shopItem.kind] ?? null
  if (itemId.startsWith('frame-')) return null
  if (itemId.startsWith('egg-')) return 'atmosphere'
  return null
}

/**
 * 装备/取下一件展示台道具(规格 6.2 + P8):
 * - 已装备则取下;未装备则装备;
 * - 一槽一件:同槽位已有装备时新装备替换旧装备(替换确认由界面层先行);
 * - 装备状态写入 equippedItems 并清空旧 equippedItem 单槽字段,随账号持久化。
 */
export function equipStageItem(progress: Progress, itemId: string): Progress {
  const slot = slotForItem(itemId)
  if (!slot) throw new Error('这件道具只在海报里出现')
  const equipped = getEquippedItems(progress)
  if (equipped.includes(itemId)) {
    return { ...progress, equippedItems: equipped.filter((id) => id !== itemId), equippedItem: undefined }
  }
  const capacity = STAGE_SLOT_CAPACITY[slot]
  const inSlot = equipped.filter((id) => slotForItem(id) === slot)
  const overflow = Math.max(0, inSlot.length + 1 - capacity)
  const dropping = new Set(inSlot.slice(0, overflow))
  return { ...progress, equippedItems: [...equipped.filter((id) => !dropping.has(id)), itemId], equippedItem: undefined }
}

/** 当前装备在某一槽位里的道具 id(一槽一件,数组长度 ≤ 1)。 */
export function equippedInSlot(progress: Progress, slot: StageSlot): string[] {
  return getEquippedItems(progress).filter((id) => slotForItem(id) === slot)
}

/** 某槽位当前装备的道具 id(无则 undefined)。 */
export function slotOccupant(progress: Progress, slot: StageSlot): string | undefined {
  return equippedInSlot(progress, slot)[0]
}

/**
 * 服务端展示台摆放合并进本地装备列表(P2b,GET /stage 是装备的权威来源):
 * - 服务端管理类道具(商店/宝箱/奖章)的装备状态以服务端摆放为准,不在摆放里 = 已卸下;
 * - 本地独有道具(合成边框/彩蛋等,服务端 inventory 不认识)在槽位空闲时保留,
 *   槽位被服务端占用时按「一槽一件」让位;
 * - 海报边框不上展示台(slotForItem 为 null),本地装备状态原样保留;
 * - 摆放几何(scale/offsetX/offsetY)随服务端行合入 stageLayout,本地自由摆放以服务端为准。
 */
export function mergeServerStagePlacements(progress: Progress, placements: Array<{ slot: string; itemId: string; scale?: number; offsetX?: number; offsetY?: number }>): Progress {
  const serverItemIds = [...new Set(placements.map((row) => row.itemId))]
  const occupiedSlots = new Set(placements.map((row) => row.slot))
  const keptLocal = getEquippedItems(progress).filter((id) => {
    const slot = slotForItem(id)
    if (!slot) return true // 海报边框等不上展示台的道具:本地装备状态原样保留
    if (isServerManagedItemId(id)) return false // 服务端管理道具:以 /stage 摆放为准
    return !occupiedSlots.has(slot)
  })
  const equippedItems = [...serverItemIds, ...keptLocal.filter((id) => !serverItemIds.includes(id))]
  const stageLayout = { ...(progress.stageLayout ?? {}) }
  for (const row of placements) {
    if (typeof row.scale === 'number' || typeof row.offsetX === 'number' || typeof row.offsetY === 'number') {
      stageLayout[row.itemId] = {
        scale: typeof row.scale === 'number' ? row.scale : 1,
        offsetX: typeof row.offsetX === 'number' ? row.offsetX : 0,
        offsetY: typeof row.offsetY === 'number' ? row.offsetY : 0,
      }
    }
  }
  return { ...progress, equippedItems, stageLayout, equippedItem: undefined }
}

/**
 * 由装备列表计算展示台摆放(规格 6.1 StagePlacement):
 * 槽位固定、层级固定;scale/offset 读 progress.stageLayout 的自由摆放(默认 1/0/0);
 * generatedAssetId 指向本账号素材记录,缺失时为空串(渲染层回退到缩略图)。
 */
export function stagePlacements(progress: Progress, assets: GeneratedAsset[]): StagePlacement[] {
  return getEquippedItems(progress).flatMap((itemId) => {
    const slot = slotForItem(itemId)
    if (!slot) return []
    const record = assets.find((asset) => asset.kind === 'shop-stage-item' && asset.variant === itemId)
    const layout = progress.stageLayout?.[itemId]
    return [{
      itemId,
      generatedAssetId: record?.id ?? '',
      slot,
      zIndex: STAGE_SLOT_Z_INDEX[slot],
      scale: layout?.scale ?? 1,
      offsetX: layout?.offsetX ?? 0,
      offsetY: layout?.offsetY ?? 0,
    }]
  })
}

/** 自由摆放几何的取值范围(画布 1000×700,防止拖出不可恢复的位置)。 */
export const STAGE_GEOMETRY_LIMITS = {
  scaleMin: 0.4,
  scaleMax: 2.5,
  offsetXMin: -400,
  offsetXMax: 400,
  offsetYMin: -260,
  offsetYMax: 260,
} as const

export function clampStageGeometry(geometry: { scale: number; offsetX: number; offsetY: number }): { scale: number; offsetX: number; offsetY: number } {
  return {
    scale: Math.min(STAGE_GEOMETRY_LIMITS.scaleMax, Math.max(STAGE_GEOMETRY_LIMITS.scaleMin, geometry.scale)),
    offsetX: Math.min(STAGE_GEOMETRY_LIMITS.offsetXMax, Math.max(STAGE_GEOMETRY_LIMITS.offsetXMin, Math.round(geometry.offsetX))),
    offsetY: Math.min(STAGE_GEOMETRY_LIMITS.offsetYMax, Math.max(STAGE_GEOMETRY_LIMITS.offsetYMin, Math.round(geometry.offsetY))),
  }
}

/** 写入一件道具的自由摆放几何(QQ 秀式编辑);恢复默认传 undefined。 */
export function setStagePlacementGeometry(progress: Progress, itemId: string, geometry?: { scale: number; offsetX: number; offsetY: number }): Progress {
  const stageLayout = { ...(progress.stageLayout ?? {}) }
  if (geometry) stageLayout[itemId] = clampStageGeometry(geometry)
  else delete stageLayout[itemId]
  return { ...progress, stageLayout }
}

/**
 * 展示台道具图片地址:专属舞台素材 ready → 生成图;
 * 否则临时回退到商城缩略图(规格 15.2),再退到通用道具 fallback。
 */
export function stageItemImageUrl(assets: GeneratedAsset[], itemId: string, thumbnailUrl: string): string {
  const record = assets.find((asset) => asset.kind === 'shop-stage-item' && asset.variant === itemId)
  if (!record) return thumbnailUrl
  return resolveAssetUrl({ kind: record.kind, status: record.status, assetUrl: record.assetUrl, fallbackUrl: record.fallbackUrl ?? thumbnailUrl })
}

/** 按 kind+variant 取一条素材记录的展示地址;无记录时用传入的 fallback。 */
export function resolveStageAssetUrl(assets: GeneratedAsset[], kind: GeneratedAssetKind, variant: string, fallbackUrl: string): string {
  const record = assets.find((asset) => asset.kind === kind && asset.variant === variant)
  if (!record) return fallbackUrl
  return resolveAssetUrl(record)
}

/** 某条素材是否仍在生成中(衣橱卡片显示「正在为你生成展示素材」)。 */
export function isAssetPending(assets: GeneratedAsset[], kind: GeneratedAssetKind, variant: string): boolean {
  const record = assets.find((asset) => asset.kind === kind && asset.variant === variant)
  return record ? record.status === 'queued' || record.status === 'generating' : false
}

/** 槽位中文名(衣橱卡片「类型」列)。 */
export const STAGE_SLOT_LABEL: Record<StageSlot, string> = {
  head: '头部',
  hand: '手持',
  companion: '配角',
  'floor-left': '地面·左',
  'floor-right': '地面·右',
  wall: '墙面',
  table: '桌面',
  atmosphere: '氛围',
}

/** 道具落位说明(衣橱卡片用):一槽一件,装备即替换。 */
export function slotHintForItem(itemId: string): string {
  const appearanceSlot = appearanceSlotOf(itemId)
  if (appearanceSlot) return `${appearanceSlot === 'skin' ? '皮肤' : appearanceSlot === 'border' ? '边框' : '徽章'}槽 · 同类只可装备 1 件`
  const slot = slotForItem(itemId)
  if (!slot) return '用于今日海报,不上展示台'
  return `${STAGE_SLOT_LABEL[slot]}槽 · 1 件,装备即替换`
}
