import crypto from 'node:crypto'
import { hashPassword, verifyPassword } from './auth.mjs'
import { nowIso } from './db.mjs'
import { readJson, requireUser, sendJson } from './http.mjs'
import { inTransaction, requireIdempotencyKey, runIdempotent } from './idempotency.mjs'

const identifier = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/
const balance = (db, userId) => db.prepare('SELECT COALESCE(SUM(amount), 0) AS points FROM point_ledger WHERE user_id = ?').get(userId).points
const pinAttempts = new Map()
const PIN_MAX_FAILURES = 5
const PIN_LOCK_MS = 10 * 60_000

function checkPinWithRateLimit(userId, candidate, pinHash) {
  const now = Date.now()
  const entry = pinAttempts.get(userId)
  if (entry?.lockedUntil && entry.lockedUntil > now) {
    return { ok: false, locked: true }
  }
  const matched = /^\d{4}$/.test(String(candidate ?? '')) && Boolean(pinHash) && verifyPassword(String(candidate), pinHash)
  if (matched) {
    pinAttempts.delete(userId)
    return { ok: true, locked: false }
  }
  const failures = (entry && (!entry.lockedUntil || entry.lockedUntil <= now) ? entry.failures : 0) + 1
  pinAttempts.set(userId, { failures, lockedUntil: failures >= PIN_MAX_FAILURES ? now + PIN_LOCK_MS : 0 })
  return { ok: false, locked: failures >= PIN_MAX_FAILURES }
}

export function adventureState(db, userId) {
  const row = db.prepare('SELECT * FROM learner_adventure_state WHERE user_id = ?').get(userId)
  return {
    step: row?.step ?? 0, claimedMilestones: JSON.parse(row?.claimed_milestones_json ?? '[]'),
    activeStageId: row?.active_stage_id ?? 'bedroom', unlockedAvatars: JSON.parse(row?.unlocked_avatars_json ?? '["panda"]'),
    parentPinSet: Boolean(row?.parent_pin_hash), pointsBalance: balance(db, userId), updatedAt: row?.updated_at ?? null,
  }
}

function getState(db, req, res) {
  sendJson(res, 200, adventureState(db, requireUser(db, req).row.id))
}

async function updateState(db, req, res) {
  const userId = requireUser(db, req).row.id
  const body = await readJson(req)
  const key = req.headers['idempotency-key'] ? requireIdempotencyKey(req) : null
  const mutate = () => {
    const state = adventureState(db, userId)
    const row = db.prepare('SELECT parent_pin_hash FROM learner_adventure_state WHERE user_id = ?').get(userId)
    let pinHash = row?.parent_pin_hash ?? null
    if (body.action === 'verify_parent_pin') {
      const check = checkPinWithRateLimit(userId, body.pin, pinHash)
      if (check.locked && !check.ok) return { status: 429, body: { error: '确认码错误次数过多，请 10 分钟后再试' } }
      return { status: 200, body: { ok: true, verified: check.ok } }
    }
    let points = 0
    let reason
    if (body.action === 'advance') {
      if (body.cost !== undefined && body.cost !== 20) return { status: 400, body: { error: '探险前进需要 20 积分' } }
      points = -20
      reason = 'adventure_advance'
      state.step++
    } else if (body.action === 'claim_milestone') {
      const milestone = body.milestone
      if (!Number.isSafeInteger(milestone) || milestone < 1 || milestone > state.step || state.claimedMilestones.includes(milestone)) {
        return { status: 409, body: { error: '该里程碑尚未到达或已领取' } }
      }
      if (body.reward !== undefined && body.reward !== 45) return { status: 400, body: { error: '里程碑奖励为 45 积分' } }
      points = 45
      reason = 'adventure_chest'
      state.claimedMilestones.push(milestone)
    } else if (body.action === 'set_stage') {
      if (typeof body.activeStageId !== 'string' || !identifier.test(body.activeStageId)) return { status: 400, body: { error: '舞台标识不合法' } }
      state.activeStageId = body.activeStageId
    } else if (body.action === 'unlock_avatar') {
      const avatarId = body.avatarId
      const cost = body.cost ?? 20
      if (typeof avatarId !== 'string' || !identifier.test(avatarId) || !Number.isSafeInteger(cost) || cost < 0 || cost > 10000) {
        return { status: 400, body: { error: '头像或积分不合法' } }
      }
      if (state.unlockedAvatars.includes(avatarId)) return { status: 409, body: { error: '头像已解锁' } }
      points = -cost
      reason = 'unlock_avatar'
      state.unlockedAvatars.push(avatarId)
    } else if (body.action === 'set_parent_pin') {
      if (typeof body.pin !== 'string' || !/^\d{4}$/.test(body.pin)) return { status: 400, body: { error: '确认码必须为 4 位数字' } }
      if (pinHash) {
        const check = checkPinWithRateLimit(userId, body.currentPin, pinHash)
        if (!check.ok) return { status: check.locked ? 429 : 403, body: { error: check.locked ? '确认码错误次数过多，请 10 分钟后再试' : '当前家长确认码不正确' } }
      }
      pinHash = hashPassword(body.pin)
    } else return { status: 400, body: { error: '不支持的探险操作' } }
    if (state.pointsBalance + points < 0) return { status: 409, body: { error: '积分不足', pointsBalance: state.pointsBalance } }
    const now = nowIso()
    db.prepare(`INSERT INTO learner_adventure_state(user_id, step, claimed_milestones_json, active_stage_id, unlocked_avatars_json, parent_pin_hash, updated_at)
      VALUES(?, ?, ?, ?, ?, ?, ?) ON CONFLICT(user_id) DO UPDATE SET step=excluded.step,
      claimed_milestones_json=excluded.claimed_milestones_json, active_stage_id=excluded.active_stage_id,
      unlocked_avatars_json=excluded.unlocked_avatars_json, parent_pin_hash=excluded.parent_pin_hash, updated_at=excluded.updated_at`)
      .run(userId, state.step, JSON.stringify(state.claimedMilestones), state.activeStageId, JSON.stringify(state.unlockedAvatars), pinHash, now)
    if (reason) db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at, reason) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), userId, reason, points, `${reason}:${crypto.randomUUID()}`, now, reason)
    return { status: 200, body: { ok: true, state: adventureState(db, userId) } }
  }
  const result = key ? runIdempotent(db, userId, key, mutate, body, { method: 'POST', path: '/api/v1/learner/adventure-state' }) : inTransaction(db, mutate)
  sendJson(res, result.status, result.body)
}

export const adventureRoutes = [
  { method: 'GET', path: '/api/v1/learner/adventure-state', handler: getState },
  { method: 'POST', path: '/api/v1/learner/adventure-state', handler: updateState },
]
