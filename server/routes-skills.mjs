/**
 * P6 技能树(计划 P6):三态分层 + 练习证据 + Kimi 建议确认升级。
 *
 * 三态口径:
 * - 本曲涉及(involved):当前曲谱 draft_json 的技巧候选,只是候选,不代表掌握;
 * - 练习中(practicing):有相关练习证据(练习会话落在涉及该技能的曲谱上,或 self-practice 证据行),
 *   只报告练习次数与分钟数——计时只证明练习时长,不能证明准确率(规格 2.1 / 计划 P6);
 * - 已掌握(mastered):老师评级(ratings 最新 tier)或「Kimi 视频建议 + 用户确认满 3 首不同曲谱」。
 *
 * 升级发奖:point_ledger 以 reference 'skill:<techniqueId>:<tier>' 幂等防重,
 * 降级后再升回同一级不重复发奖(计划 P6)。
 */

import crypto from 'node:crypto'
import { nowIso } from './db.mjs'
import { readJson, requireUser, sendJson } from './http.mjs'
import { requireIdempotencyKey, runIdempotent } from './idempotency.mjs'
import {
  CONFIRM_SCORES_PER_TIER, SKILL_BY_ID, SKILLS, TIER_ORDER, TIER_POINTS,
  maxTier, selfTierForConfirmCount, techniquesFromDraft, tierIndex, verificationOf,
} from './skills-catalog.mjs'

function writeAudit(db, actorId, action, targetUserId, payload) {
  db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), actorId, action, targetUserId ?? null, JSON.stringify(payload ?? {}), nowIso())
}

function currentScoreRow(db, userId) {
  return db.prepare('SELECT id, title, draft_json FROM scores WHERE user_id = ? AND is_current = 1 AND deleted_at IS NULL').get(userId) ?? null
}

function ownScore(db, userId, scoreId) {
  return db.prepare('SELECT id FROM scores WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(scoreId, userId) ?? null
}

/** 老师最新评级(ratings 只增不改,最新一行即当前老师评级)。 */
function teacherTier(db, userId, techniqueId) {
  const row = db.prepare('SELECT tier FROM ratings WHERE student_id = ? AND technique_id = ? ORDER BY rated_at DESC LIMIT 1').get(userId, techniqueId)
  return row?.tier ?? null
}

/** 用户已确认的 Kimi 建议覆盖的不同曲谱数(自助升级路径的计数依据)。 */
function confirmedScoreCount(db, userId, techniqueId) {
  return db.prepare(`
    SELECT COUNT(DISTINCT score_id) AS n FROM skill_evidence
    WHERE user_id = ? AND technique_id = ? AND evidence_type = 'kimi-video' AND stage = 'confirmed' AND score_id IS NOT NULL
  `).get(userId, techniqueId).n
}

/**
 * 练习统计:练习会话按曲谱 draft 是否涉及该技能归集(次数/分钟),
 * 加上 self-practice 证据行数。只证明「练过、练了多久」,不输出任何准确率类数值。
 */
function practiceStats(db, userId, techniqueId) {
  const sessions = db.prepare(`
    SELECT ps.seconds, s.draft_json FROM practice_sessions ps
    LEFT JOIN scores s ON s.id = ps.score_id AND s.user_id = ps.user_id
    WHERE ps.user_id = ?
  `).all(userId)
  let sessionCount = 0
  let seconds = 0
  for (const row of sessions) {
    if (techniquesFromDraft(row.draft_json).includes(techniqueId)) {
      sessionCount += 1
      seconds += row.seconds
    }
  }
  const evidenceCount = db.prepare(`
    SELECT COUNT(*) AS n FROM skill_evidence
    WHERE user_id = ? AND technique_id = ? AND evidence_type = 'self-practice'
  `).get(userId, techniqueId).n
  return {
    count: sessionCount + evidenceCount,
    sessionCount,
    evidenceCount,
    minutes: Math.floor(seconds / 60),
  }
}

/** 最近一次证据:skill_evidence 与 ratings(视为 teacher 证据)取时间上最新的一条。 */
function lastEvidence(db, userId, techniqueId) {
  const evidence = db.prepare(`
    SELECT evidence_type AS type, stage, score_id AS scoreId, teacher_id AS teacherId,
      model_version AS modelVersion, created_at AS createdAt
    FROM skill_evidence WHERE user_id = ? AND technique_id = ? ORDER BY created_at DESC LIMIT 1
  `).get(userId, techniqueId)
  const rating = db.prepare(`
    SELECT teacher_id AS teacherId, tier, rated_at AS createdAt
    FROM ratings WHERE student_id = ? AND technique_id = ? ORDER BY rated_at DESC LIMIT 1
  `).get(userId, techniqueId)
  const fromRating = rating
    ? { type: 'teacher', stage: null, scoreId: null, teacherId: rating.teacherId, modelVersion: null, tier: rating.tier, createdAt: rating.createdAt }
    : null
  const fromEvidence = evidence ? { ...evidence, tier: null } : null
  if (fromRating && fromEvidence) return fromRating.createdAt >= fromEvidence.createdAt ? fromRating : fromEvidence
  return fromRating ?? fromEvidence
}

/** 前置技能满足情况:前置技能的当前等级取老师评级与自助确认等级的较高者。 */
function prerequisiteStates(db, userId, skill) {
  return skill.prerequisites.map((prerequisite) => {
    const currentTier = maxTier(
      teacherTier(db, userId, prerequisite.id),
      selfTierForConfirmCount(confirmedScoreCount(db, userId, prerequisite.id)),
    )
    return {
      id: prerequisite.id,
      minTier: prerequisite.minTier,
      currentTier,
      satisfied: currentTier !== null && tierIndex(currentTier) >= tierIndex(prerequisite.minTier),
    }
  })
}

function buildSkillState(db, userId, skill, candidates) {
  const teacher = teacherTier(db, userId, skill.id)
  const confirmedScores = confirmedScoreCount(db, userId, skill.id)
  const selfTier = selfTierForConfirmCount(confirmedScores)
  const tier = maxTier(teacher, selfTier)
  const involved = candidates.includes(skill.id)
  const practice = practiceStats(db, userId, skill.id)
  const practicing = practice.count > 0
  const mastered = tier !== null
  const prerequisites = prerequisiteStates(db, userId, skill)

  const nextTierValue = tier === null ? TIER_ORDER[0] : (tierIndex(tier) < TIER_ORDER.length - 1 ? TIER_ORDER[tierIndex(tier) + 1] : null)
  const remaining = nextTierValue === null ? 0 : CONFIRM_SCORES_PER_TIER - (confirmedScores % CONFIRM_SCORES_PER_TIER)
  const nextTier = nextTierValue === null ? null : {
    tier: nextTierValue,
    selfPath: {
      confirmedScores,
      scoresPerTier: CONFIRM_SCORES_PER_TIER,
      remaining,
      note: `每确认 ${CONFIRM_SCORES_PER_TIER} 首不同曲谱的 Kimi 视频建议升一级`,
    },
    teacherPath: '老师评级可直接授予对应等级',
  }

  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    group: skill.group,
    branch: skill.branch,
    isComposite: skill.isComposite,
    verification: verificationOf(skill),
    involved,
    practicing,
    mastered,
    state: mastered ? 'mastered' : practicing ? 'practicing' : involved ? 'involved' : 'none',
    tier,
    teacherTier: teacher,
    selfTier,
    practice,
    nextTier,
    lastEvidence: lastEvidence(db, userId, skill.id),
    prerequisites,
    prerequisitesMet: prerequisites.every((row) => row.satisfied),
  }
}

/* ── GET /api/v1/skills:九技能三态总览 + 当前曲谱候选 ── */

function handleListSkills(db, req, res) {
  const session = requireUser(db, req)
  const userId = session.row.id
  const current = currentScoreRow(db, userId)
  const candidates = current ? techniquesFromDraft(current.draft_json) : []
  sendJson(res, 200, {
    skills: SKILLS.map((skill) => buildSkillState(db, userId, skill, candidates)),
    currentScore: current ? { id: current.id, title: current.title, techniqueCandidates: candidates } : null,
  })
}

/* ── POST /api/v1/skills/:techniqueId/practice-evidence:记一次相关练习(幂等) ── */

async function handlePracticeEvidence(db, req, res, url, params) {
  const session = requireUser(db, req)
  const skill = SKILL_BY_ID[params.techniqueId]
  if (!skill) return sendJson(res, 404, { error: '未认识的技能' })
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const userId = session.row.id

  let scoreId = null
  if (body.scoreId !== undefined && body.scoreId !== null) {
    scoreId = String(body.scoreId)
    if (!ownScore(db, userId, scoreId)) return sendJson(res, 404, { error: '曲谱不存在' })
  }

  const result = runIdempotent(db, userId, key, () => {
    const id = crypto.randomUUID()
    const now = nowIso()
    db.prepare(`
      INSERT INTO skill_evidence(id, user_id, technique_id, score_id, evidence_type, stage, model_version, teacher_id, created_at)
      VALUES(?, ?, ?, ?, 'self-practice', NULL, NULL, NULL, ?)
    `).run(id, userId, skill.id, scoreId, now)
    return {
      status: 201,
      body: {
        evidence: { id, techniqueId: skill.id, scoreId, type: 'self-practice', createdAt: now },
        practice: practiceStats(db, userId, skill.id),
      },
    }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── POST /api/v1/skills/:techniqueId/confirm:用户确认 Kimi 视频建议(幂等) ── */

async function handleConfirm(db, req, res, url, params) {
  const session = requireUser(db, req)
  const skill = SKILL_BY_ID[params.techniqueId]
  if (!skill) return sendJson(res, 404, { error: '未认识的技能' })
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const userId = session.row.id

  if (body.source !== 'kimi-video') return sendJson(res, 400, { error: '目前仅支持确认 Kimi 视频建议(source: kimi-video)' })
  const scoreId = String(body.scoreId ?? '')
  if (!scoreId) return sendJson(res, 400, { error: '缺少 scoreId' })
  if (!ownScore(db, userId, scoreId)) return sendJson(res, 404, { error: '曲谱不存在' })

  // 组合/带前置技能:前置技能等级不足则 409(计划 P6「组合技能必须依赖前置技能达到指定等级」)
  const unmet = prerequisiteStates(db, userId, skill).filter((row) => !row.satisfied)
  if (unmet.length) return sendJson(res, 409, { error: '前置技能等级不足', prerequisites: unmet })

  // 前置条件:该技能该曲必须已有视频分析流程写入的 Kimi 建议
  const suggestion = db.prepare(`
    SELECT * FROM skill_evidence
    WHERE user_id = ? AND technique_id = ? AND score_id = ? AND evidence_type = 'kimi-video' AND stage = 'suggestion'
    ORDER BY created_at DESC LIMIT 1
  `).get(userId, skill.id, scoreId)
  if (!suggestion) return sendJson(res, 409, { error: '该曲谱没有可确认的 Kimi 视频建议' })

  const result = runIdempotent(db, userId, key, () => {
    const already = db.prepare(`
      SELECT id FROM skill_evidence
      WHERE user_id = ? AND technique_id = ? AND score_id = ? AND evidence_type = 'kimi-video' AND stage = 'confirmed'
    `).get(userId, skill.id, scoreId)
    const candidates = techniquesFromDraft(currentScoreRow(db, userId)?.draft_json ?? null)
    if (already) {
      return {
        status: 200,
        body: {
          confirm: { techniqueId: skill.id, scoreId, alreadyConfirmed: true, confirmedScores: confirmedScoreCount(db, userId, skill.id) },
          skill: buildSkillState(db, userId, skill, candidates),
          awarded: null,
        },
      }
    }

    const beforeTier = selfTierForConfirmCount(confirmedScoreCount(db, userId, skill.id))
    const now = nowIso()
    // 确认 evidence:teacher_id 为 NULL,model_version 沿用建议行,作升级凭据(曲谱/类型/版本/时间都在行上)
    db.prepare(`
      INSERT INTO skill_evidence(id, user_id, technique_id, score_id, evidence_type, stage, model_version, teacher_id, created_at)
      VALUES(?, ?, ?, ?, 'kimi-video', 'confirmed', ?, NULL, ?)
    `).run(crypto.randomUUID(), userId, skill.id, scoreId, suggestion.model_version ?? null, now)

    const confirmedScores = confirmedScoreCount(db, userId, skill.id)
    const nextTier = selfTierForConfirmCount(confirmedScores)
    let awarded = null
    if (nextTier && nextTier !== beforeTier) {
      // 降级再升回不重复发奖:UNIQUE(user_id, type, reference_id) 兜底,重复升级 INSERT OR IGNORE 落空
      const referenceId = `skill:${skill.id}:${nextTier}`
      const ledger = db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), userId, 'skill-upgrade', TIER_POINTS[nextTier], referenceId, now)
      if (ledger.changes > 0) awarded = { tier: nextTier, points: TIER_POINTS[nextTier], referenceId }
    }
    writeAudit(db, userId, 'skill.confirm', userId, { techniqueId: skill.id, scoreId, selfTier: nextTier, awarded })

    return {
      status: 201,
      body: {
        confirm: { techniqueId: skill.id, scoreId, alreadyConfirmed: false, confirmedScores },
        skill: buildSkillState(db, userId, skill, candidates),
        awarded,
      },
    }
  }, body)
  sendJson(res, result.status, result.body)
}

export const skillsRoutes = [
  { method: 'GET', path: '/api/v1/skills', handler: handleListSkills },
  { method: 'POST', path: '/api/v1/skills/:techniqueId/practice-evidence', handler: handlePracticeEvidence },
  { method: 'POST', path: '/api/v1/skills/:techniqueId/confirm', handler: handleConfirm },
]
