/**
 * 技能等级评定(老师评分体系)。
 * 每个学员账号一份 ratings 记录,存在该账号命名空间的 settings store(id=skill-ratings);
 * 老师端通过显式 `u:<用户名>:skill-ratings` 读写,学员端按自身命名空间读取——天然同步。
 * 等级:D 青铜(绿) → C 白银 → B 黄金 → A 铂金(亮青) → S 钻石(透明辉光)。
 */
import { getRecord, getRecordAny, putRecord } from '../lib/db'
import type { TechniqueId } from './skills'

export type SkillTier = 'D' | 'C' | 'B' | 'A' | 'S'

export const TIER_ORDER: SkillTier[] = ['D', 'C', 'B', 'A', 'S']

export const TIER_META: Record<SkillTier, {
  name: string
  /** 徽章主色(亮青/辉光等特殊质感在 CSS 类里补充)。 */
  color: string
  /** 首次评到该级时奖励的积分(降级后重新评回不再重复发)。 */
  points: number
  /** 奖励的奖章道具 id(inventory 凭证)与素材。 */
  medalItemId: string
  medalAsset: string
  medalName: string
}> = {
  D: { name: '青铜', color: '#4f9e58', points: 50, medalItemId: 'medal-d', medalAsset: './assets/generated/prototype-medal-bronze-20261001-transparent.png', medalName: '青铜奖章' },
  C: { name: '白银', color: '#aeb9c9', points: 80, medalItemId: 'medal-c', medalAsset: './assets/generated/prototype-medal-silver-20261001-transparent.png', medalName: '白银奖章' },
  B: { name: '黄金', color: '#e2a92e', points: 120, medalItemId: 'medal-b', medalAsset: './assets/generated/prototype-medal-gold-20261001-transparent.png', medalName: '黄金奖章' },
  A: { name: '铂金', color: '#2fc5d0', points: 200, medalItemId: 'medal-a', medalAsset: './assets/generated/prototype-medal-platinum-20261001-transparent.png', medalName: '铂金奖章' },
  S: { name: '钻石', color: '#b8e6ff', points: 300, medalItemId: 'medal-s', medalAsset: './assets/generated/prototype-medal-diamond-20261001-transparent.png', medalName: '钻石奖章' },
}

export type SkillRating = { tier: SkillTier; note?: string; ratedAt: string }
export type SkillRatings = Partial<Record<TechniqueId, SkillRating>>

type RatingsRecord = { id: string; ratings: SkillRatings }

const RECORD_ID = 'skill-ratings'
const namespaced = (username: string) => `u:${username}:${RECORD_ID}`

/** 学员端:读自己的评级(依赖当前登录命名空间)。 */
export async function loadMySkillRatings(): Promise<SkillRatings> {
  try {
    return (await getRecord<RatingsRecord>('settings', RECORD_ID))?.ratings ?? {}
  } catch {
    return {}
  }
}

/** 老师端:读指定学员的评级。 */
export async function loadSkillRatingsOf(username: string): Promise<SkillRatings> {
  try {
    return (await getRecordAny<RatingsRecord>('settings', namespaced(username)))?.ratings ?? {}
  } catch {
    return {}
  }
}

/** 老师端:写入指定学员某项技能的评级(note 可选;Tier 变化由调用方负责发奖)。 */
export async function saveSkillRating(username: string, techniqueId: TechniqueId, rating: SkillRating | null): Promise<SkillRatings> {
  const current = await loadSkillRatingsOf(username)
  const next = { ...current }
  if (rating === null) delete next[techniqueId]
  else next[techniqueId] = rating
  await putRecord('settings', { id: namespaced(username), ratings: next })
  return next
}
