/**
 * 卡牌收藏册展示元数据(纯前端排版资料;计划 §6 浅色彩色基调 + §11 卡牌类型)。
 *
 * - 分组顺序固定:角色/动作/装扮/舞台道具/技能/知识(与服务端 CARD_TYPES 同序);
 * - 稀有度中文标签:common 常见灰 / rare 稀有蓝 / special 特别紫 / legendary 传说金,
 *   具体配色在 collection.css 的 .collection-rarity-* 里(浅底深字,保证 WCAG 可读);
 * - 插画提示词由服务端生成且禁止任何文字,所有中文标签都在前端叠加。
 */

import type { CollectionCardRarity, CollectionCardType } from '../../lib/api/collection'

export type CardTypeMeta = {
  type: CollectionCardType
  label: string
  /** 分组图标(emoji,无色盲依赖——旁边永远有文字标签)。 */
  icon: string
  /** 空组引导(儿童友好,不制造压力)。 */
  emptyHint: string
}

/** 六类分组元数据;顺序即页面渲染顺序。 */
export const CARD_TYPE_META: readonly CardTypeMeta[] = [
  { type: 'character', label: '角色', icon: '🐼', emptyHint: '还没有角色卡，去开宝箱收集吧' },
  { type: 'reaction', label: '动作', icon: '💫', emptyHint: '还没有动作卡，去开宝箱收集吧' },
  { type: 'equipment', label: '装扮', icon: '🎀', emptyHint: '还没有装扮卡，去开宝箱收集吧' },
  { type: 'stage-prop', label: '舞台道具', icon: '🎪', emptyHint: '还没有舞台道具卡，去开宝箱收集吧' },
  { type: 'skill', label: '技能', icon: '🎸', emptyHint: '还没有技能卡，去开宝箱收集吧' },
  { type: 'knowledge', label: '知识', icon: '📖', emptyHint: '还没有知识卡，去开宝箱收集吧' },
]

export type RarityMeta = {
  rarity: CollectionCardRarity
  label: string
}

/** 稀有度中文标签(common 灰 / rare 蓝 / special 紫 / legendary 金,配色见 CSS)。 */
export const RARITY_META: Record<CollectionCardRarity, RarityMeta> = {
  common: { rarity: 'common', label: '常见' },
  rare: { rarity: 'rare', label: '稀有' },
  special: { rarity: 'special', label: '特别' },
  legendary: { rarity: 'legendary', label: '传说' },
}

export function rarityLabel(rarity: CollectionCardRarity): string {
  return RARITY_META[rarity]?.label ?? rarity
}

export function cardTypeLabel(type: CollectionCardType): string {
  return CARD_TYPE_META.find((meta) => meta.type === type)?.label ?? type
}

/**
 * 获得时间格式化(口径同 App.tsx 的 formatChestTime):
 * zh-CN 上海时区,含日期与时分;非法时间原样返回,不抛错。
 */
export function formatObtainedAt(iso: string, locale = 'zh-CN'): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return new Intl.DateTimeFormat(locale.startsWith('en') ? 'en' : 'zh-CN', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).format(date)
}
