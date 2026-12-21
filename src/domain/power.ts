import type { Progress } from './progress'
import { skillLevel } from './progress'
import { STATS } from './stats'
import { TECHNIQUE_BY_ID, TECHNIQUES, type TechniqueId } from './skills'

/**
 * 乐力值来自本机已分配属性、旧技能记录与调用方提供的已确认技能，不写入进度或发奖。
 * 每点已分配属性 ×10；每个点亮技能 ×20，同一技能跨来源只计一次。
 * 每次旧技能 LV 升级 ×15；服务端 D/C/B/A/S 评级不换算成旧 LV。
 */
export const POWER_WEIGHTS = {
  /** 每点已分配属性点的乐力。 */
  statPoint: 10,
  /** 每个点亮技能的乐力。 */
  skillLit: 20,
  /** 每次旧技能升级（LV2/LV3）的乐力。 */
  skillUpgrade: 15
} as const

export type PowerStatDetail = {
  id: string
  name: string
  points: number
  contribution: number
}

export type PowerSkillDetail = {
  id: TechniqueId
  name: string
  /** 本机旧技能等级 0-3（见 progress.ts 的 skillLevel）。 */
  level: number
  crafted: boolean
  confirmed: boolean
  legacyLit: boolean
  lit: boolean
  /** 该技能的乐力贡献：点亮 ×20 + 旧 LV 升级 ×15。 */
  contribution: number
}

export type PowerBreakdown = {
  /** 已分配属性点总数。 */
  statPoints: number
  /** 属性点的乐力贡献。 */
  statContribution: number
  /** 逐项属性明细（含 0 点的属性，UI 可自行过滤）。 */
  statDetails: PowerStatDetail[]
  /** 点亮技能数。 */
  litSkills: number
  /** 点亮技能的乐力贡献。 */
  litContribution: number
  /** 本机旧技能升级总次数（LV2 + LV3）。 */
  upgrades: number
  /** 升级的乐力贡献。 */
  upgradeContribution: number
  /** 逐项技能明细（按目录顺序，含未点亮项）。 */
  skillDetails: PowerSkillDetail[]
  /** 乐力值总和。 */
  total: number
}

/** 乐力值分项明细：属性点 + 去重点亮 + 旧技能升级三部分。 */
export function musicPowerBreakdown(progress: Progress, confirmedSkillIds: readonly TechniqueId[] = []): PowerBreakdown {
  const allocatedStats = progress.allocatedStats ?? {}
  const statDetails: PowerStatDetail[] = STATS.map((stat) => {
    const points = Math.max(0, allocatedStats[stat.id] ?? 0)
    return { id: stat.id, name: stat.name, points, contribution: points * POWER_WEIGHTS.statPoint }
  })
  const statPoints = statDetails.reduce((sum, detail) => sum + detail.points, 0)
  const statContribution = statDetails.reduce((sum, detail) => sum + detail.contribution, 0)
  const confirmedIds = new Set(confirmedSkillIds)

  const skillDetails: PowerSkillDetail[] = TECHNIQUES.map((technique) => {
    const level = skillLevel(progress, technique.id)
    const crafted = progress.craftedTechniqueIds.includes(technique.id)
    const confirmed = confirmedIds.has(technique.id)
    const legacyLit = level > 0 || crafted
    const lit = legacyLit || confirmed
    const upgrades = Math.max(0, level - 1)
    const contribution = (lit ? POWER_WEIGHTS.skillLit : 0) + upgrades * POWER_WEIGHTS.skillUpgrade
    return { id: technique.id, name: technique.name, level, crafted, confirmed, legacyLit, lit, contribution }
  })
  const litSkills = skillDetails.filter((detail) => detail.lit).length
  const litContribution = litSkills * POWER_WEIGHTS.skillLit
  const upgrades = skillDetails.reduce((sum, detail) => sum + Math.max(0, detail.level - 1), 0)
  const upgradeContribution = upgrades * POWER_WEIGHTS.skillUpgrade

  return {
    statPoints,
    statContribution,
    statDetails,
    litSkills,
    litContribution,
    upgrades,
    upgradeContribution,
    skillDetails,
    total: statContribution + litContribution + upgradeContribution
  }
}

/** 乐力值总数值（整数），等价于相同输入的 musicPowerBreakdown().total。 */
export function musicPower(progress: Progress, confirmedSkillIds: readonly TechniqueId[] = []): number {
  return musicPowerBreakdown(progress, confirmedSkillIds).total
}

/** 乐力值明细中用到的技能名查询助手（避免 UI 再引一遍目录）。 */
export function powerSkillName(techniqueId: TechniqueId): string {
  return TECHNIQUE_BY_ID[techniqueId].name
}
