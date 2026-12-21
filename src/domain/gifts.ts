/**
 * 老师礼品兑换:学员用积分兑换实物礼品,老师在线下发放后
 * 在后台点"已发放"。兑换和积分由服务端事务管理。
 * 礼品不进 inventory、不可装备;它们是现实世界的小奖励。
 */
import { getRecord, getRecordAny, putRecord } from '../lib/db'
import { apiFetch } from '../lib/api/client'

export type TeacherGift = {
  id: string
  name: string
  price: number
  asset: string
  description: string
}

/** 老师线下礼品目录。名称与图片都描述真实可兑换物，不把品牌或旧周边写进商品。 */
export const TEACHER_GIFTS: TeacherGift[] = [
  { id: 'gift-snacks', name: '音乐能量零食盒', price: 120, asset: './assets/generated/prototype-gift-voucher-snacks-20261006.png', description: '由老师线下准备的小零食组合，口味可按喜好调整' },
  { id: 'gift-special-score', name: '兑换一首老师挑选的特别曲谱', price: 260, asset: './assets/generated/prototype-gift-voucher-special-score-20261006.png', description: '由老师从曲谱库中挑选一首特别曲谱' },
  { id: 'gift-blind-box', name: '音乐惊喜盲盒', price: 320, asset: './assets/generated/prototype-gift-voucher-blind-box-20261006.png', description: '由老师准备的随机音乐小礼物，打开前保留惊喜' },
  { id: 'gift-milk-tea', name: '奶茶饮料兑换券', price: 180, asset: './assets/generated/prototype-gift-voucher-milk-tea-20261006.png', description: '兑换一杯奶茶、果汁或其他约定饮品' },
]

const LEGACY_TOTE_LABEL = String.fromCodePoint(0x5e06, 0x5e03, 0x888b)
const LEGACY_MUG_LABEL = String.fromCodePoint(0x9a6c, 0x514b, 0x676f)

export function getTeacherGift(id: string): TeacherGift | undefined {
  return TEACHER_GIFTS.find((gift) => gift.id === id)
}

/** 旧订单按兑换时的物品显示，不能用今天的目录名称替代。 */
export function teacherRedemptionName(row: { itemId: string; itemName?: string | null; points: number }): string {
  if (row.itemName) {
    /* Historical snapshots keep their original item name for auditability. */
    if (row.itemName.endsWith(LEGACY_TOTE_LABEL)) return LEGACY_TOTE_LABEL
    if (row.itemName.endsWith(LEGACY_MUG_LABEL)) return LEGACY_MUG_LABEL
    return row.itemName
  }
  const oldNames: Record<string, string> = {
    'gift-pick-case': '星星拨片收纳盒',
    'gift-strings': '备用琴弦套装',
    'gift-capo': '小皇冠变调夹',
    'gift-juice': LEGACY_MUG_LABEL,
    'gift-plush': '胖哒公仔',
    'gift-sticker-pack': '音乐笔记本',
  }
  if (row.itemId === 'gift-snacks' && row.points === 200) return LEGACY_TOTE_LABEL
  return oldNames[row.itemId] ?? getTeacherGift(row.itemId)?.name ?? row.itemId
}

export type GiftRedemption = {
  id?: string
  giftId: string
  at: string
  status: 'pending' | 'approved' | 'fulfilled' | 'done'
  doneAt?: string
  updatedAt?: string
}

export type FamilyGift = {
  id: string
  name: string
  price: number
  description: string
  asset: string
  custom?: boolean
}

export type FamilyGiftRedemption = {
  id: string
  giftId: string
  giftName: string
  points: number
  at: string
  status: 'pending' | 'fulfilled'
  fulfilledAt: string | null
}

const FAMILY_VOUCHER_ASSETS: Record<string, string> = {
  'family-choose-song': './assets/generated/prototype-gift-voucher-family-song-20261006.png',
  'family-weekend-treat': './assets/generated/prototype-gift-voucher-family-treat-20261006.png',
  'family-music-time': './assets/generated/prototype-gift-voucher-family-music-20261006.png',
}
const CUSTOM_FAMILY_VOUCHER_ASSET = './assets/generated/prototype-gift-voucher-family-custom-20261006.png'

/** 展示图片只在客户端绑定；奖券规则与积分以服务端为准。 */
export const DEFAULT_FAMILY_GIFTS: FamilyGift[] = [
  { id: 'family-choose-song', name: '家庭点歌券', price: 80, description: '选择下一首全家一起听的曲子', asset: FAMILY_VOUCHER_ASSETS['family-choose-song'] },
  { id: 'family-weekend-treat', name: '周末小奖励券', price: 120, description: '周末兑换一次家庭小点心或喜欢的水果', asset: FAMILY_VOUCHER_ASSETS['family-weekend-treat'] },
  { id: 'family-music-time', name: '家庭音乐时光券', price: 180, description: '兑换一次与家人合奏、唱歌或音乐游戏的时间', asset: FAMILY_VOUCHER_ASSETS['family-music-time'] },
]

type FamilyGiftRow = Omit<FamilyGift, 'price' | 'asset'> & { points: number }

function presentFamilyGift(row: FamilyGiftRow): FamilyGift {
  return { ...row, price: row.points, asset: FAMILY_VOUCHER_ASSETS[row.id] ?? CUSTOM_FAMILY_VOUCHER_ASSET }
}

export async function loadFamilyGifts(): Promise<{ gifts: FamilyGift[]; redemptions: FamilyGiftRedemption[]; points: number }> {
  const response = await apiFetch<{ gifts: FamilyGiftRow[]; redemptions: FamilyGiftRedemption[]; points: number }>('/family-gifts')
  return { ...response, gifts: response.gifts.map(presentFamilyGift) }
}

export function validateFamilyGift(input: Pick<FamilyGift, 'name' | 'description' | 'price'>): string | null {
  if (!input.name.trim() || input.name.trim().length > 40) return '礼品名称需为 1-40 个字。'
  if (!input.description.trim() || input.description.trim().length > 120) return '礼品说明需为 1-120 个字。'
  if (!Number.isInteger(input.price) || input.price < 1 || input.price > 9999) return '积分需为 1-9999 的整数。'
  return null
}

export async function saveFamilyGift(input: Pick<FamilyGift, 'name' | 'description' | 'price'>): Promise<FamilyGift> {
  const error = validateFamilyGift(input)
  if (error) throw new Error(error)
  const response = await apiFetch<{ gift: FamilyGiftRow }>('/family-gifts', {
    method: 'POST', body: { name: input.name.trim(), description: input.description.trim(), points: input.price },
  })
  return presentFamilyGift(response.gift)
}

export async function updateFamilyGift(id: string, input: Pick<FamilyGift, 'name' | 'description' | 'price'>): Promise<FamilyGift> {
  const error = validateFamilyGift(input)
  if (error) throw new Error(error)
  const response = await apiFetch<{ gift: FamilyGiftRow }>(`/family-gifts/${encodeURIComponent(id)}`, {
    method: 'PATCH', body: { name: input.name.trim(), description: input.description.trim(), points: input.price },
  })
  return presentFamilyGift(response.gift)
}

export async function archiveFamilyGift(id: string): Promise<void> {
  await apiFetch(`/family-gifts/${encodeURIComponent(id)}`, { method: 'DELETE' })
}

export async function redeemFamilyGift(gift: FamilyGift): Promise<{ redemption: FamilyGiftRedemption; points: number }> {
  return apiFetch(`/family-gifts/${encodeURIComponent(gift.id)}/redeem`, { method: 'POST', body: {} })
}

export async function fulfillFamilyGift(id: string): Promise<void> {
  await apiFetch(`/family-redemptions/${encodeURIComponent(id)}/fulfill`, { method: 'POST', body: {} })
}

type RedemptionsRecord = { id: string; items: GiftRedemption[] }

const RECORD_ID = 'gift-redemptions'
const namespaced = (username: string) => `u:${username}:${RECORD_ID}`

/** 学员端:读自己的云端兑换记录。 */
export async function loadMyRedemptions(): Promise<GiftRedemption[]> {
  const response = await apiFetch<{ redemptions: GiftRedemption[] }>('/redemptions')
  return response.redemptions
}

/** 老师端:读指定学员的兑换记录。 */
export async function loadRedemptionsOf(username: string): Promise<GiftRedemption[]> {
  try {
    return (await getRecordAny<RedemptionsRecord>('settings', namespaced(username)))?.items ?? []
  } catch {
    return []
  }
}

/** 学员端:服务端原子扣积分并追加待发放记录。 */
export async function redeemGift(_username: string, giftId: string): Promise<{ points: number; redemption: GiftRedemption }> {
  return apiFetch('/redemptions', { method: 'POST', body: { giftId } })
}

/** 老师端:把学员某条待发放记录标记为已发放。 */
export async function fulfillRedemption(username: string, at: string): Promise<void> {
  const items = await loadRedemptionsOf(username)
  const next = items.map((item) => item.at === at && item.status === 'pending' ? { ...item, status: 'done' as const, doneAt: new Date().toISOString() } : item)
  await putRecord('settings', { id: namespaced(username), items: next })
}
