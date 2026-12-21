import type { Progress } from './progress'

export type CharacterStats = {
  characterId: string
  total: number
  posters: number
  knowledgeCards: number
  roles: { protagonist: number; companion: number; guest: number; other: number }
}

export function validateCharacterStats(value: unknown, characterId: string): value is CharacterStats {
  if (!value || typeof value !== 'object') return false
  const data = value as Partial<CharacterStats>
  if (data.characterId !== characterId || !data.roles || typeof data.roles !== 'object') return false
  const counts = [data.total, data.posters, data.knowledgeCards, data.roles.protagonist, data.roles.companion, data.roles.guest, data.roles.other]
  return counts.every((count) => typeof count === 'number' && Number.isSafeInteger(count) && count >= 0)
    && data.total === data.posters! + data.knowledgeCards!
    && data.total === data.roles.protagonist + data.roles.companion + data.roles.guest + data.roles.other
}

/**
 * 加点系统的四项属性目录。
 * 属性点只能从真实练习记录推导：可靠打卡天数 + 已开宝箱数，不做任何随机发放。
 */
export const STATS = [
  {
    id: 'intonation',
    name: '音准耳朵',
    description: '听得更准，小耳朵越来越灵',
    icon: './assets/generated/prototype-stat-intonation-20261001-transparent.png'
  },
  {
    id: 'rhythm',
    name: '节奏心跳',
    description: '跟着节拍器，心跳稳稳打拍子',
    icon: './assets/generated/prototype-stat-rhythm-20261001-transparent.png'
  },
  {
    id: 'steadiness',
    name: '稳如水晶',
    description: '像水晶城堡一样，按弦的手不发抖',
    icon: './assets/generated/prototype-stat-steadiness-20261001-transparent.png'
  },
  {
    id: 'courage',
    name: '舞台勇气',
    description: '敢在大家面前弹奏的小小勇气',
    icon: './assets/generated/prototype-stat-courage-20261001-transparent.png'
  }
] as const

export type StatId = (typeof STATS)[number]['id']

export function getStat(statId: string) {
  return STATS.find((stat) => stat.id === statId)
}

/** 已分配的属性点总数。 */
export function allocatedStatPoints(progress: Progress): number {
  return Object.values(progress.allocatedStats ?? {}).reduce((sum, count) => sum + count, 0)
}

/**
 * 可分配的属性点 = 可靠打卡天数 + 已开宝箱数 − 已分配点数，下限 0。
 * 只有这一个来源，保证每一点都对应真实练习。
 */
export function availableStatPoints(progress: Progress): number {
  const recognizedDays = progress.checkIns.filter((checkIn) => checkIn.source === 'recognized').length
  const earned = recognizedDays + (progress.claimedTreasures ?? []).length
  return Math.max(0, earned - allocatedStatPoints(progress))
}

/** 把一点属性点加到指定属性上；点数不足时抛出中文错误。 */
export function allocateStatPoint(progress: Progress, statId: StatId): Progress {
  if (!getStat(statId)) throw new Error('未找到该属性')
  if (availableStatPoints(progress) < 1) throw new Error('可分配的属性点不足，先去认真练琴打卡吧')
  const allocatedStats = { ...(progress.allocatedStats ?? {}) }
  allocatedStats[statId] = (allocatedStats[statId] ?? 0) + 1
  return { ...progress, allocatedStats }
}
