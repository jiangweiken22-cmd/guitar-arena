/**
 * 服务端道具目录(镜像客户端 src/domain/progress.ts SHOP_ITEMS 与 stage.ts 槽位规则)。
 * 两边必须保持一致:价格/种类/落位以客户端为准,服务端只做校验与记账。
 */

export const SHOP_ITEMS = [
  { id: 'skin-sun', kind: 'skin', name: '星光皮肤', price: 60 },
  { id: 'skin-rainbow-kitty', kind: 'skin', name: '彩虹小猫皮肤', price: 70 },
  { id: 'skin-moon', kind: 'skin', name: '月光水母皮肤', price: 70 },
  { id: 'skin-rainbow-cloud', kind: 'skin', name: '小云云皮肤', price: 70 },
  { id: 'skin-magic-note', kind: 'skin', name: '魔法音符皮肤', price: 60 },
  { id: 'skin-snowflake', kind: 'skin', name: '冰晶雪花皮肤', price: 70 },
  { id: 'skin-star-candy', kind: 'skin', name: '星星糖果皮肤', price: 60 },
  { id: 'skin-crown', kind: 'skin', name: '小皇冠皮肤', price: 80 },
  { id: 'skin-magic-wand', kind: 'skin', name: '星光魔法棒皮肤', price: 80 },
  { id: 'skin-crystal-gem', kind: 'skin', name: '水晶宝石皮肤', price: 80 },
  { id: 'skin-mini-ship', kind: 'skin', name: '迷你飞船皮肤', price: 80 },
  { id: 'border-pine', kind: 'border', name: '星辉边框', price: 100 },
  { id: 'border-firefly', kind: 'border', name: '彩虹桥边框', price: 120 },
  { id: 'border-wave', kind: 'border', name: '云朵边框', price: 120 },
  { id: 'border-rainbow-cloud', kind: 'border', name: '幻影闪电边框', price: 120 },
  { id: 'border-lemon-goggle', kind: 'border', name: '星际飞船边框', price: 120 },
  { id: 'border-ice-crystal', kind: 'border', name: '冰晶雪花边框', price: 130 },
  { id: 'border-foodie-tour', kind: 'border', name: '水晶花园边框', price: 120 },
  { id: 'badge-gold', kind: 'badge', name: '金色音符徽章', price: 110 },
  { id: 'badge-silver', kind: 'badge', name: '银色音符徽章', price: 90 },
  { id: 'badge-diamond', kind: 'badge', name: '钻石音符徽章', price: 150 },
  { id: 'badge-rainbow', kind: 'badge', name: '彩虹音符徽章', price: 100 },
  { id: 'badge-moon', kind: 'badge', name: '月光音符徽章', price: 120 },
  { id: 'badge-forest', kind: 'badge', name: '森林音符徽章', price: 100 },
  { id: 'badge-rhythm', kind: 'badge', name: '节拍音符徽章', price: 110 },
  { id: 'badge-startrail', kind: 'badge', name: '星轨音符徽章', price: 140 },
  { id: 'poster-star', kind: 'poster-frame', name: '星光海报边框', price: 140 },
  { id: 'poster-rainbow', kind: 'poster-frame', name: '彩虹海报边框', price: 150 },
  { id: 'gear-compass', kind: 'expedition-gear', name: '星图罗盘', price: 180 },
  { id: 'gear-tent', kind: 'expedition-gear', name: '云朵帐篷', price: 190 },
  { id: 'gear-harmonica', kind: 'expedition-gear', name: '回声口琴', price: 190 },
  { id: 'gear-telescope', kind: 'expedition-gear', name: '星光望远镜', price: 200 },
  { id: 'gear-storybook', kind: 'expedition-gear', name: '爸爸的科普故事书', price: 200 },
]

export const itemById = (id) => SHOP_ITEMS.find((item) => item.id === normalizeCatalogItemId(id)) ?? null

/* ── 统一角色外观模型(2026-10-03 新计划 §一):皮肤/边框/徽章 ──
   旧版装扮全部迁移为「角色皮肤」(替换完整主角形象,不再贴墙);
   旧版相框迁移为「边框」;徽章为新类目(后续老师奖章等)。
   旧 ID 接口仍接受,服务端统一返回新 ID。 */
export const APPEARANCE_SLOTS = ['skin', 'border', 'badge']

/* 旧道具 id → 新外观 id(计划给定映射表;frame-* 规则迁移为 border-*) */
export const LEGACY_APPEARANCE_ID_MAP = {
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

/** All public catalog and inventory responses use canonical ids. Legacy ids are
 * accepted only at request and migration boundaries. */
export function normalizeCatalogItemId(id) {
  return LEGACY_APPEARANCE_ID_MAP[id] ?? id
}

/* 新外观目录(皮肤/整体相框/右上角徽章;每槽最多一件) */
export const APPEARANCE_ITEMS = [
  { id: 'skin-sun', slot: 'skin', name: '星光皮肤', price: 60 },
  { id: 'skin-rainbow-kitty', slot: 'skin', name: '彩虹小猫皮肤', price: 70 },
  { id: 'skin-moon', slot: 'skin', name: '月光水母皮肤', price: 70 },
  { id: 'skin-rainbow-cloud', slot: 'skin', name: '小云云皮肤', price: 70 },
  { id: 'skin-magic-note', slot: 'skin', name: '魔法音符皮肤', price: 60 },
  { id: 'skin-snowflake', slot: 'skin', name: '冰晶雪花皮肤', price: 70 },
  { id: 'skin-star-candy', slot: 'skin', name: '星星糖果皮肤', price: 60 },
  { id: 'skin-crown', slot: 'skin', name: '小皇冠皮肤', price: 80 },
  { id: 'skin-magic-wand', slot: 'skin', name: '星光魔法棒皮肤', price: 80 },
  { id: 'skin-crystal-gem', slot: 'skin', name: '水晶宝石皮肤', price: 80 },
  { id: 'skin-mini-ship', slot: 'skin', name: '迷你飞船皮肤', price: 80 },
  { id: 'border-pine', slot: 'border', name: '星辉边框', price: 100 },
  { id: 'border-firefly', slot: 'border', name: '彩虹桥边框', price: 120 },
  { id: 'border-wave', slot: 'border', name: '云朵边框', price: 120 },
  { id: 'border-rainbow-cloud', slot: 'border', name: '幻影闪电边框', price: 120 },
  { id: 'border-lemon-goggle', slot: 'border', name: '星际飞船边框', price: 120 },
  { id: 'border-ice-crystal', slot: 'border', name: '冰晶雪花边框', price: 130 },
  { id: 'border-foodie-tour', slot: 'border', name: '水晶花园边框', price: 120 },
  { id: 'frame-dawn', slot: 'border', name: '星桥晨曦边框', price: 40 },
  { id: 'badge-gold', slot: 'badge', name: '金色音符徽章', price: 110 },
  { id: 'badge-silver', slot: 'badge', name: '银色音符徽章', price: 90 },
  { id: 'badge-diamond', slot: 'badge', name: '钻石音符徽章', price: 150 },
  { id: 'badge-rainbow', slot: 'badge', name: '彩虹音符徽章', price: 100 },
  { id: 'badge-moon', slot: 'badge', name: '月光音符徽章', price: 120 },
  { id: 'badge-forest', slot: 'badge', name: '森林音符徽章', price: 100 },
  { id: 'badge-rhythm', slot: 'badge', name: '节拍音符徽章', price: 110 },
  { id: 'badge-startrail', slot: 'badge', name: '星轨音符徽章', price: 140 },
]

export const appearanceItemById = (id) => APPEARANCE_ITEMS.find((item) => item.id === id) ?? null

/** 旧道具 id → 新外观 id;已是新 id 或非外观道具原样返回。 */
export function normalizeAppearanceId(id) {
  return normalizeCatalogItemId(id)
}

/** 道具属于哪个外观槽;非外观道具返回 null(海报边框/探险装备/表情不进外观槽)。 */
export function appearanceSlotOf(id) {
  const normalized = normalizeAppearanceId(id)
  const item = appearanceItemById(normalized)
  if (item) return item.slot
  return null
}

/** 新外观 id → 旧接口 id(兼容老客户端展示;无映射时原样返回)。 */
export function legacyIdOfAppearance(id) {
  const entry = Object.entries(LEGACY_APPEARANCE_ID_MAP).find(([, next]) => next === id)
  return entry ? entry[0] : id
}


/* P5 宝箱专属候选:角色表情类虚拟道具(不出售,仅每日宝箱产出;不上展示台,slotForItem 返回 null) */
export const CHEST_EMOJI_ITEMS = [
  { id: 'emoji-clap', kind: 'emoji', name: '小弦鼓掌表情' },
  { id: 'emoji-star-eyes', kind: 'emoji', name: '小弦星星眼表情' },
  { id: 'emoji-cheer', kind: 'emoji', name: '小弦加油表情' },
  { id: 'emoji-proud', kind: 'emoji', name: '小弦得意表情' },
]

/* P5 实物礼品:找老师线下兑换,积分扣减 + redemptions(pending)。目录只保留零食、老师挑选的特别曲谱、盲盒和饮料。 */
export const GIFT_ITEMS = [
  { id: 'gift-snacks', kind: 'gift', name: '音乐能量零食盒', points: 120 },
  { id: 'gift-special-score', kind: 'gift', name: '兑换一首老师挑选的特别曲谱', points: 260 },
  { id: 'gift-blind-box', kind: 'gift', name: '音乐惊喜盲盒', points: 320 },
  { id: 'gift-milk-tea', kind: 'gift', name: '奶茶饮料兑换券', points: 180 },
]

export const giftById = (id) => GIFT_ITEMS.find((item) => item.id === id) ?? null

/* 槽位规则(镜像 src/domain/stage.ts) */
export const STAGE_SLOT_Z_INDEX = {
  wall: 10, 'floor-left': 20, 'floor-right': 20, table: 30,
  companion: 40, hand: 60, head: 70, atmosphere: 80,
}

const ITEM_SLOT_OVERRIDES = {
  'gear-compass': 'table',
  'gear-tent': 'floor-left',
  'gear-harmonica': 'table',
  'gear-telescope': 'floor-right',
  'gear-storybook': 'table',
  'egg-golden': 'atmosphere',
}

const ITEM_KIND_SLOT = {
  'poster-frame': null,
  'expedition-gear': 'floor-right',
}

export function slotForItem(itemId) {
  const canonicalId = normalizeCatalogItemId(itemId)
  if (appearanceSlotOf(canonicalId)) return null
  const override = ITEM_SLOT_OVERRIDES[canonicalId]
  if (override) return override
  const shopItem = itemById(canonicalId)
  if (shopItem) return ITEM_KIND_SLOT[shopItem.kind] ?? null
  if (canonicalId.startsWith('egg-')) return 'atmosphere'
  return null
}

/* 每日宝箱(镜像 src/domain/dailyChest.ts;同一日期同一种子,两端结果一致) */
const CHEST_SKIN_POOL = SHOP_ITEMS.filter((item) => item.kind === 'skin')

export function seededRandom(seed) {
  let h = 2166136261
  for (let index = 0; index < seed.length; index += 1) {
    h ^= seed.charCodeAt(index)
    h = Math.imul(h, 16777619)
  }
  return () => {
    h = Math.imul(h ^ (h >>> 15), 2246822519)
    h = Math.imul(h ^ (h >>> 13), 3266489917)
    const value = ((h ^= h >>> 16) >>> 0)
    return value / 4294967296
  }
}

/** 某一天的确定性宝箱结果:45% 10-20 分,25% 25-40 分,20% 未拥有皮肤(全有则折 30 分),10% 66 分。 */
export function dailyChestRewardFor(ownedItemIds, date, random = seededRandom(`daily-chest:${date}`)) {
  const roll = random()
  if (roll < 0.45) return { kind: 'points', amount: 10 + Math.floor(random() * 11) }
  if (roll < 0.7) return { kind: 'points', amount: 25 + Math.floor(random() * 16) }
  if (roll < 0.9) {
    const pool = CHEST_SKIN_POOL.filter((item) => !ownedItemIds.map(normalizeCatalogItemId).includes(item.id))
    const item = pool.length ? pool[Math.floor(random() * pool.length)] : undefined
    return item ? { kind: 'item', itemId: item.id, name: item.name } : { kind: 'points', amount: 30 }
  }
  return { kind: 'points', amount: 66 }
}

/* P5b 海报主题清单(由 routes-poster.mjs 迁入,content.mjs 种子化需要;style 是给 Kimi 的色彩/氛围关键词) */
export const POSTER_THEMES = [
  { id: 'rainbow-pony', name: '彩色小马幻想', style: '柔和马卡龙色系,彩虹、云朵与星星点缀,梦幻天空氛围,原创可爱小马风格的童趣绘本插画' },
  { id: 'yellow-buddies', name: '黄色小伙伴冒险', style: '明亮柠檬黄为主色调,圆滚滚原创小伙伴角色氛围,活泼冒险场景,高饱和童趣配色' },
  { id: 'food-science', name: '食物科普', style: '清新蔬果配色,可爱拟人化食物插画氛围,明亮田园与厨房背景,科普绘本感' },
  { id: 'ocean-adventure', name: '海洋探险', style: '深蓝到 turquoise 渐变,气泡、珊瑚与海浪元素,神秘又友好的海底探险氛围' },
  { id: 'magic-academy', name: '魔法学院', style: '深紫与金色搭配,星星、月亮与魔法光尘,温暖神秘的学院氛围,原创小魔法师风格' },
  { id: 'city-animals', name: '城市动物', style: '温暖街景配色,穿梭街道的原创小动物,柔和都市黄昏光线,治愈系绘本氛围' },
  { id: 'ice-fairy', name: '冰雪童话', style: '冰蓝、雪白与银色为主,雪花与冰晶几何图案,晶莹剔透的冬日魔法氛围' },
  { id: 'farm-piglet', name: '牧场小猪', style: '粉嫩暖色调,绿色牧场、木栅栏与干草堆元素,憨态可掬的原创农场氛围' },
  { id: 'racing-adventure', name: '赛车冒险', style: '高对比红黄蓝配色,速度线、方格旗与赛道弯道元素,动感十足的竞赛氛围' },
  { id: 'rescue-team', name: '救援小队', style: '明亮红橙黄安全色,徽章、星星与放射光芒元素,勇敢正义的原创小队氛围' },
  { id: 'cute-spirits', name: '萌系精灵', style: '粉彩柔色,圆滚滚原创小精灵、光点、蘑菇与藤蔓,软萌治愈的森林氛围' },
  { id: 'chick-farm', name: '小鸡农场', style: '嫩黄与草绿配色,毛绒绒小鸡、蛋壳与向日葵元素,明快田园氛围' },
  { id: 'eastern-myth', name: '东方神话', style: '中国红、鎏金与黛青配色,祥云、仙鹤、灯笼与山水纹样,典雅的东方幻想氛围' },
]
