/**
 * 统一角色外观模型(2026-10-03 新计划 §一):皮肤/边框/徽章。
 *
 * - 旧版装扮全部迁移为「角色皮肤」(替换完整主角形象,不再缩小贴墙);
 *   旧版相框迁移为「边框」(透明独立叠加层);徽章为新类目(后续老师奖章接入)。
 * - 互斥:每槽最多一件(皮肤+边框+徽章允许,皮肤+皮肤/边框+边框/徽章+徽章禁止)。
 * - 皮肤绑定角色与版本(characterId/characterVersion),切换角色禁止沿用旧角色皮肤。
 * - 旧 ID 接口仍接受(normalizeAppearanceId 映射),与服务端 server/catalog.mjs 同一张映射表。
 */

import { getEquippedItems, normalizeCatalogItemId, SHOP_ITEMS, type Progress } from './progress'

export type AppearanceSlot = 'skin' | 'border' | 'badge'

export type AppearanceState = {
  skinId?: string
  borderId?: string
  badgeId?: string
  characterId?: string
  characterVersion?: string
}

const LEGACY_APPEARANCE_ID_MAP: Record<string, string> = {
  'sticker-sun': 'skin-sun',
  'sticker-squirrel': 'skin-rainbow-kitty',
  'sticker-moon': 'skin-moon',
  'sticker-rainbow-cloud': 'skin-rainbow-cloud',
  'sticker-banana': 'skin-magic-note',
  'sticker-snowflake': 'skin-snowflake',
  'sticker-dumpling': 'skin-star-candy',
  'sticker-crown': 'skin-crown',
  'sticker-magic-wand': 'skin-magic-wand',
  'sticker-crystal-gem': 'skin-crystal-gem',
  'sticker-mini-ship': 'skin-mini-ship',
  'frame-pine': 'border-pine',
  'frame-firefly': 'border-firefly',
  'frame-wave': 'border-wave',
  'frame-rainbow-cloud': 'border-rainbow-cloud',
  'frame-lemon-goggle': 'border-lemon-goggle',
  'frame-ice-crystal': 'border-ice-crystal',
  'frame-foodie-tour': 'border-foodie-tour',
}

const SKIN_ITEM_IDS = new Set(Object.values(LEGACY_APPEARANCE_ID_MAP).filter((id) => id.startsWith('skin-')))
const BORDER_ITEM_IDS = new Set(Object.values(LEGACY_APPEARANCE_ID_MAP).filter((id) => id.startsWith('border-')))
BORDER_ITEM_IDS.add('frame-dawn') // 合成款也占整个展示台的唯一边框槽
const BADGE_ITEM_IDS: Set<string> = new Set(SHOP_ITEMS.filter((item) => item.kind === 'badge').map((item) => item.id))

/** 旧道具 id → 新外观 id;已是新 id 或非外观道具原样返回。 */
export function normalizeAppearanceId(itemId: string): string {
  return LEGACY_APPEARANCE_ID_MAP[itemId] ?? itemId
}

/** 道具属于哪个外观槽;非外观道具(海报边框/探险装备/表情等)返回 null。 */
export function appearanceSlotOf(itemId: string): AppearanceSlot | null {
  const id = normalizeAppearanceId(itemId)
  if (SKIN_ITEM_IDS.has(id)) return 'skin'
  if (BORDER_ITEM_IDS.has(id)) return 'border'
  if (BADGE_ITEM_IDS.has(id)) return 'badge'
  return null
}

/** 当前外观(缺省空对象;旧存档未迁移时先迁移)。 */
export function appearanceOf(progress: Progress): AppearanceState {
  return progress.appearance ?? {}
}

/**
 * 装备一件外观道具(互斥:同槽新装备替换旧装备)。
 * 皮肤必须带当前角色与版本;边框/徽章不需要角色字段。
 */
export function equipAppearance(
  progress: Progress,
  itemId: string,
  character?: { characterId?: string; characterVersion?: string },
): Progress {
  const slot = appearanceSlotOf(itemId)
  if (!slot) throw new Error('这件道具不是外观装扮')
  const id = normalizeAppearanceId(itemId)
  const appearance: AppearanceState = { ...appearanceOf(progress) }
  if (slot === 'skin') appearance.skinId = id
  else if (slot === 'border') appearance.borderId = id
  else appearance.badgeId = id
  if (slot === 'skin') {
    appearance.characterId = character?.characterId
    appearance.characterVersion = character?.characterVersion
  }
  return { ...progress, appearance }
}

/** 卸下某一槽的外观。 */
export function unequipAppearance(progress: Progress, slot: AppearanceSlot): Progress {
  const appearance: AppearanceState = { ...appearanceOf(progress) }
  delete appearance[slot === 'skin' ? 'skinId' : slot === 'border' ? 'borderId' : 'badgeId']
  if (slot === 'skin') {
    delete appearance.characterId
    delete appearance.characterVersion
  }
  return { ...progress, appearance }
}

/** 恢复默认(清空三槽)。 */
export function resetAppearance(progress: Progress): Progress {
  return { ...progress, appearance: {} }
}

/**
 * 旧存档迁移(首次读取时执行):equippedItems 里的旧版外观转换为皮肤/边框凭证
 * 并从 equippedItems 移除(不再贴墙/贴头);皮肤不绑定旧角色版本,首次装备时由调用方写入。
 */
export function migrateLegacyAppearance(progress: Progress): Progress {
  const equipped = getEquippedItems(progress)
  const appearanceItems = equipped.filter((id) => appearanceSlotOf(id) !== null)
  if (appearanceItems.length === 0) return progress
  let next: Progress = { ...progress, equippedItems: equipped.filter((id) => appearanceSlotOf(id) === null), equippedItem: undefined }
  for (const legacyId of appearanceItems) {
    const slot = appearanceSlotOf(legacyId)
    const current = appearanceOf(next)
    if (slot === 'skin' && current.skinId) continue
    if (slot === 'border' && current.borderId) continue
    if (slot === 'badge' && current.badgeId) continue
    next = equipAppearance(next, legacyId)
  }
  return next
}

/** 服务端 stage_appearance 行 → 本地 appearance(服务器权威;皮肤行带角色/版本)。 */
export function appearanceFromServerRows(
  progress: Progress,
  rows: Array<{ slot: string; itemId: string; characterId?: string | null; characterVersion?: string | null }>,
): Progress {
  const appearance: AppearanceState = {}
  for (const row of rows) {
    if (row.slot === 'skin') {
      appearance.skinId = normalizeAppearanceId(row.itemId)
      if (row.characterId) appearance.characterId = row.characterId
      if (row.characterVersion) appearance.characterVersion = row.characterVersion
    } else if (row.slot === 'border') appearance.borderId = normalizeAppearanceId(row.itemId)
    else if (row.slot === 'badge') appearance.badgeId = normalizeAppearanceId(row.itemId)
  }
  /* 服务器是外观的权威来源:服务器没有的皮肤/边框不残留本地旧值 */
  return { ...progress, appearance }
}

/** 新外观 id → 旧接口 id(位图等仍以旧 id 登记的资源按此回查;无映射时原样返回)。 */
export function legacyIdOfAppearance(itemId: string): string {
  const entry = Object.entries(LEGACY_APPEARANCE_ID_MAP).find(([, next]) => next === itemId)
  return entry ? entry[0] : itemId
}

/** 外观道具展示名(经旧接口 id 回查商店目录;徽章等未登记道具原样显示 id)。 */
export function appearanceItemName(itemId: string): string {
  const canonical = normalizeCatalogItemId(itemId)
  if (canonical === 'frame-dawn') return '星桥晨曦边框'
  return SHOP_ITEMS.find((item) => item.id === canonical)?.name ?? canonical
}

/** 仅当前主角及同一版本能穿上已保存皮肤；旧未绑定记录必须重新装备。 */
export function skinForCharacter(appearance: AppearanceState, characterId?: string, version?: string): string | undefined {
  return appearance.characterId && characterId === appearance.characterId
    && (!appearance.characterVersion || !version || version === appearance.characterVersion)
    ? appearance.skinId : undefined
}

/* Published protagonist suites: each GIF's five frames come from one approved
   transparent master, avoiding identity drift from per-frame redraws. Queen
   v2 files are session-gated; Pangda v1 files are public release assets.
   Other/custom characters still use the generated-frame pipeline. */

/** 皮肤成套动图:skinId → 主角 templateId → 静态 GIF 路径(官方审核素材)。
    yiyi-queen 套组属 ken 私有素材:路径走会话鉴权的 /api/v1/private-assets/(仅 ken 可读,其他账号 404);
    pangda 套组是公开默认主角素材;模板匹配仍防止跨角色借用。 */
export const SKIN_STATIC_GIF: Readonly<Record<string, Readonly<Record<string, string>>>> = Object.freeze({
  /* Default protagonist Pangda uses the same eleven fixed, identity-anchored
     suites as the private Queen set. Each GIF is derived from one reviewed
     transparent master, so no online per-frame generation or role borrowing is
     needed when a learner switches skins. */
  'skin-sun': Object.freeze({
    pangda: './assets/generated/skin-private-pangda-sun-v1.gif',
    'yiyi-queen': '/api/v1/private-assets/skin-private-yiyi-queen-sun-v3.gif',
  }),
  'skin-rainbow-kitty': Object.freeze({ pangda: './assets/generated/skin-private-pangda-rainbow-kitty-v1.gif', 'yiyi-queen': '/api/v1/private-assets/skin-private-yiyi-queen-rainbow-kitty-v3.gif' }),
  'skin-moon': Object.freeze({ pangda: './assets/generated/skin-private-pangda-moon-v1.gif', 'yiyi-queen': '/api/v1/private-assets/skin-private-yiyi-queen-moon-v3.gif' }),
  'skin-rainbow-cloud': Object.freeze({ pangda: './assets/generated/skin-private-pangda-rainbow-cloud-v1.gif', 'yiyi-queen': '/api/v1/private-assets/skin-private-yiyi-queen-rainbow-cloud-v3.gif' }),
  'skin-magic-note': Object.freeze({ pangda: './assets/generated/skin-private-pangda-magic-note-v1.gif', 'yiyi-queen': '/api/v1/private-assets/skin-private-yiyi-queen-magic-note-v3.gif' }),
  'skin-snowflake': Object.freeze({ pangda: './assets/generated/skin-private-pangda-snowflake-v1.gif', 'yiyi-queen': '/api/v1/private-assets/skin-private-yiyi-queen-snowflake-v3.gif' }),
  'skin-star-candy': Object.freeze({ pangda: './assets/generated/skin-private-pangda-star-candy-v1.gif', 'yiyi-queen': '/api/v1/private-assets/skin-private-yiyi-queen-star-candy-v3.gif' }),
  'skin-crown': Object.freeze({ pangda: './assets/generated/skin-private-pangda-crown-v1.gif', 'yiyi-queen': '/api/v1/private-assets/skin-private-yiyi-queen-crown-v3.gif' }),
  'skin-magic-wand': Object.freeze({ pangda: './assets/generated/skin-private-pangda-magic-wand-v1.gif', 'yiyi-queen': '/api/v1/private-assets/skin-private-yiyi-queen-magic-wand-v3.gif' }),
  'skin-crystal-gem': Object.freeze({ pangda: './assets/generated/skin-private-pangda-crystal-gem-v1.gif', 'yiyi-queen': '/api/v1/private-assets/skin-private-yiyi-queen-crystal-gem-v3.gif' }),
  'skin-mini-ship': Object.freeze({ pangda: './assets/generated/skin-private-pangda-mini-ship-v1.gif', 'yiyi-queen': '/api/v1/private-assets/skin-private-yiyi-queen-mini-ship-v3.gif' }),
})

/** 装备皮肤的官方成套动图(按当前主角模板);无套组返回 null,由展示层回退 approved 形象。 */
export function staticSkinGif(skinId: string | undefined, templateId: string | undefined): string | null {
  if (!skinId || !templateId) return null
  return SKIN_STATIC_GIF[skinId]?.[templateId] ?? null
}
