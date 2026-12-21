/**
 * P6 技能树类型化客户端(对齐 server/routes-skills.mjs)。
 *
 * 三态口径(服务端权威):
 * - involved(本曲涉及):当前曲谱 draft 的技巧候选,只是候选,不代表掌握;
 * - practicing(练习中):有相关练习证据,只报告练习次数与分钟数——
 *   计时只证明练习时长,不能证明准确率(规格 2.1 / 计划 P6 红线);
 * - mastered(已掌握):老师评级,或「Kimi 视频建议 + 用户确认满 3 首不同曲谱」。
 *
 * 诚实边界:本模块只搬运服务端字段,前端不得据此展示任何准确率类断言;
 * 和弦/弦号/品位/上下扫类技能 verification 恒为 'pending-confirm'(待确认)。
 */

import { apiFetch } from './client'
import type { TechniqueId } from '../../domain/skills'
import type { SkillTier } from '../../domain/skillRating'
import type { ApiDeps } from './practice'

type WriteOptions = ApiDeps & { idempotencyKey?: string }

/** 学员侧成长三态(+ none=未涉及);与老师评级 D/C/B/A/S 是两套并存的维度。 */
export type SkillGrowthState = 'none' | 'involved' | 'practicing' | 'mastered'

/** video-verifiable:允许视频分析给「建议掌握度」;pending-confirm:只能待老师确认。 */
export type SkillVerification = 'video-verifiable' | 'pending-confirm'

/** 练习统计:只证明「练过、练了多久」,永远不含准确率。 */
export type SkillPracticeStats = {
  count: number
  sessionCount: number
  evidenceCount: number
  minutes: number
}

/** 最近一次证据(skill_evidence 或老师 ratings 中取最新一条)。 */
export type SkillEvidenceRef = {
  type: 'self-practice' | 'kimi-video' | 'teacher'
  stage: 'suggestion' | 'confirmed' | null
  scoreId: string | null
  teacherId: string | null
  modelVersion: string | null
  tier: SkillTier | null
  createdAt: string
} | null

/** 前置技能达成情况(组合/带前置技能用)。 */
export type SkillPrerequisiteState = {
  id: TechniqueId
  minTier: SkillTier
  currentTier: SkillTier | null
  satisfied: boolean
}

/** 下一等级条件:自助路径带 x/3 确认进度,老师路径为固定说明。 */
export type SkillNextTier = {
  tier: SkillTier
  selfPath: {
    confirmedScores: number
    scoresPerTier: number
    remaining: number
    note: string
  }
  teacherPath: string
} | null

export type SkillOverviewItem = {
  id: TechniqueId
  name: string
  description: string
  group: string
  branch: string
  isComposite: boolean
  verification: SkillVerification
  involved: boolean
  practicing: boolean
  mastered: boolean
  state: SkillGrowthState
  /** 当前等级 = 老师评级与自助确认等级的较高者;null 表示尚未掌握。 */
  tier: SkillTier | null
  teacherTier: SkillTier | null
  selfTier: SkillTier | null
  practice: SkillPracticeStats
  nextTier: SkillNextTier
  lastEvidence: SkillEvidenceRef
  prerequisites: SkillPrerequisiteState[]
  prerequisitesMet: boolean
}

export type SkillsOverview = {
  skills: SkillOverviewItem[]
  currentScore: { id: string; title: string; techniqueCandidates: TechniqueId[] } | null
}

/** GET /skills:九技能三态总览 + 当前曲谱候选。 */
export function fetchSkillsOverview(deps: ApiDeps = {}): Promise<SkillsOverview> {
  return apiFetch<SkillsOverview>('/skills', deps)
}

export type SkillPracticeEvidenceResult = {
  evidence: { id: string; techniqueId: TechniqueId; scoreId: string | null; type: 'self-practice'; createdAt: string }
  practice: SkillPracticeStats
}

/** POST /skills/:techniqueId/practice-evidence:记一次相关练习(幂等)。 */
export function postSkillPracticeEvidence(
  techniqueId: TechniqueId,
  input: { scoreId?: string | null } = {},
  options: WriteOptions = {},
): Promise<SkillPracticeEvidenceResult> {
  return apiFetch<SkillPracticeEvidenceResult>(`/skills/${techniqueId}/practice-evidence`, {
    method: 'POST',
    body: input.scoreId ? { scoreId: input.scoreId } : {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export type SkillConfirmResult = {
  confirm: { techniqueId: TechniqueId; scoreId: string; alreadyConfirmed: boolean; confirmedScores: number }
  skill: SkillOverviewItem
  /** 升级发奖(降级后再升回同级不重复发,服务端幂等)。 */
  awarded: { tier: SkillTier; points: number; referenceId: string } | null
}

/** POST /skills/:techniqueId/confirm:用户确认 Kimi 视频建议(幂等;目前仅支持 source: kimi-video)。 */
export function confirmSkillSuggestion(
  techniqueId: TechniqueId,
  input: { scoreId: string },
  options: WriteOptions = {},
): Promise<SkillConfirmResult> {
  return apiFetch<SkillConfirmResult>(`/skills/${techniqueId}/confirm`, {
    method: 'POST',
    body: { source: 'kimi-video', scoreId: input.scoreId },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}
