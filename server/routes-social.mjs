/** 学员社交端点：同一老师的 learner 才能互相读取和互动。
 * 动态字段全部来自服务端已有事实表；角色只暴露当前主角和已批准素材。
 * 一起练习必须双方都提交至少 60 秒，完成后各发一次 +10 加成。
 */

import crypto from 'node:crypto'
import { buildPresentation, defaultCharacterId, ensureDefaultCharacters } from './characters.mjs'
import { itemById } from './catalog.mjs'
import { nowIso } from './db.mjs'
import { readJson, requireUser, rolesOf, sendJson } from './http.mjs'
import { requireIdempotencyKey, runIdempotent } from './idempotency.mjs'
import { localDateInZone, resolveTimezone } from './routes-practice.mjs'
import { sendMediaFile } from './routes-media.mjs'
import { getPeerSpiritSummary } from './spirit-battle.mjs'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TOGETHER_BONUS = 10
const MIN_TOGETHER_SECONDS = 60

function todayFor(db, userId) {
  return localDateInZone(resolveTimezone(db, userId), Date.now())
}

function sameTeacherPeers(db, userId, targetId = null) {
  const rows = db.prepare(`
    SELECT DISTINCT u.id, u.display_name AS displayName, u.status, lp.timezone
    FROM users u
    JOIN user_roles learner_role ON learner_role.user_id = u.id AND learner_role.role = 'learner'
    JOIN learner_profiles lp ON lp.user_id = u.id
    JOIN teacher_students target_rel ON target_rel.student_id = u.id
      AND target_rel.status = 'active' AND target_rel.revoked_at IS NULL
    JOIN teacher_students my_rel ON my_rel.teacher_id = target_rel.teacher_id
      AND my_rel.student_id = ? AND my_rel.status = 'active' AND my_rel.revoked_at IS NULL
    WHERE u.id <> ? AND u.status = 'active'${targetId ? ' AND u.id = ?' : ''}
    ORDER BY u.display_name COLLATE NOCASE, u.id`).all(...(targetId ? [userId, userId, targetId] : [userId, userId]))
  return rows
}

function requirePeer(db, userId, peerId) {
  const peer = sameTeacherPeers(db, userId, peerId)[0] ?? null
  if (!peer) {
    const error = new Error('这位学员暂时不在你的练习小队里')
    error.status = 404
    throw error
  }
  return peer
}

function totalPoints(db, userId) {
  return Number(db.prepare('SELECT COALESCE(SUM(amount), 0) AS points FROM point_ledger WHERE user_id = ?').get(userId).points ?? 0)
}

function currentScore(db, userId) {
  return db.prepare('SELECT title FROM scores WHERE user_id = ? AND is_current = 1 AND deleted_at IS NULL').get(userId)?.title ?? null
}

function totalSeconds(db, userId) {
  return Number(db.prepare('SELECT COALESCE(SUM(seconds), 0) AS seconds FROM practice_sessions WHERE user_id = ?').get(userId).seconds ?? 0)
}

function practiceSecondsForDate(db, userId, date) {
  const timezone = resolveTimezone(db, userId)
  return db.prepare('SELECT started_at, timezone, seconds FROM practice_sessions WHERE user_id = ?').all(userId)
    .reduce((total, row) => total + (localDateInZone(row.timezone || timezone, Date.parse(row.started_at)) === date ? Number(row.seconds) : 0), 0)
}

function musicPower(db, userId, seconds) {
  // 服务端没有本地 allocatedStats；练习分钟 + 最新老师评级是可回放的公开口径。
  const tierWeight = { D: 20, C: 40, B: 60, A: 80, S: 100 }
  const ratings = db.prepare('SELECT technique_id, tier FROM ratings WHERE student_id = ? ORDER BY rated_at DESC').all(userId)
  const latest = new Map()
  for (const row of ratings) if (!latest.has(row.technique_id)) latest.set(row.technique_id, row.tier)
  return Math.round(seconds / 60) + [...latest.values()].reduce((sum, tier) => sum + (tierWeight[tier] ?? 0), 0)
}

function characterSummary(db, userId) {
  try { ensureDefaultCharacters(db, db.prepare('SELECT * FROM users WHERE id = ?').get(userId)) } catch { /* 动态仍可显示 */ }
  const presentation = buildPresentation(db, userId)
  let character = presentation.activeProtagonist
  if (!character) return null
  /* Ken 的 legacy 世界只属于 Ken 自己。学员互动可以看到一个公开的
     默认 IP 角色，但不能通过动态、名称或头像接口泄露一一女王/私人道具。 */
  const isPrivateLegacy = character.source === 'legacy'
  if (isPrivateLegacy) {
    /* Ken 的 legacy 主角不能出现在同学动态里。用候选区里的胖哒作为
       公共身份回退；若该槽位后来被用户确认成自定义角色，才允许分享
       它自己的 approved 素材。这样既不泄露女王/私人素材，也不会因为
       legacy 主角存在而让社交卡片变成空白。 */
    const fallbackId = defaultCharacterId(userId, 'pangda')
    const fallback = presentation.candidateCharacters.find((item) => item.id === fallbackId)
    if (!fallback) return null
    character = fallback
    const approved = fallback.source === 'custom' ? fallback.approvedAsset : null
    return {
      id: character.id,
      name: character.name,
      templateId: character.templateId ?? null,
      source: character.source,
      assetUrl: approved
        ? `/api/v1/friends/${encodeURIComponent(userId)}/avatar?v=${encodeURIComponent(fallback.approvedVersion ?? fallback.assetVersion)}`
        : null,
      assetVersion: fallback.approvedVersion ?? fallback.assetVersion,
      /* legacy 的私人道具仍不可对外暴露，即使公共回退槽位已有自定义图。 */
      equippedItems: [],
    }
  }
  const approved = isPrivateLegacy ? null : presentation.approvedAsset
  const equippedItems = db.prepare(`
    SELECT item_id AS itemId FROM stage_placements WHERE user_id = ? ORDER BY z_index, slot`).all(userId)
    .map((row) => ({ itemId: row.itemId, name: itemById(row.itemId)?.name ?? row.itemId }))
  return {
    id: character.id,
    name: character.name,
    templateId: character.templateId ?? null,
    source: character.source,
    assetUrl: approved ? `/api/v1/friends/${encodeURIComponent(userId)}/avatar?v=${encodeURIComponent(approved.version)}` : null,
    assetVersion: approved?.version ?? character.assetVersion,
    equippedItems: isPrivateLegacy ? [] : equippedItems,
  }
}

function socialStatus(db, userId, peer, today) {
  const seconds = totalSeconds(db, peer.id)
  const peerToday = todayFor(db, peer.id)
  const dayRows = db.prepare('SELECT started_at, timezone FROM practice_sessions WHERE user_id = ? AND started_at >= ?')
    .all(peer.id, new Date(Date.now() - 36 * 60 * 60 * 1000).toISOString())
  const practicedToday = dayRows.some((row) => localDateInZone(row.timezone || peer.timezone, Date.parse(row.started_at)) === peerToday)
  const character = characterSummary(db, peer.id)
  const recentPoke = db.prepare('SELECT date, created_at AS createdAt FROM social_pokes WHERE sender_id = ? AND recipient_id = ? ORDER BY date DESC LIMIT 1')
    .get(userId, peer.id)
  const incomingPoke = db.prepare('SELECT date, created_at AS createdAt FROM social_pokes WHERE sender_id = ? AND recipient_id = ? ORDER BY date DESC LIMIT 1')
    .get(peer.id, userId)
  const spiritSummary = getPeerSpiritSummary(db, peer.id)
  return {
    id: peer.id,
    displayName: peer.displayName,
    practicedToday,
    points: totalPoints(db, peer.id),
    currentScore: currentScore(db, peer.id),
    totalSeconds: seconds,
    musicPower: musicPower(db, peer.id, seconds),
    character,
    activeFaction: spiritSummary.activeFaction,
    battleDeckPreview: spiritSummary.deckPreview,
    // 不暴露消息正文；前端仅提示“对方今天已收到提醒”。
    poke: recentPoke ? { date: recentPoke.date, createdAt: recentPoke.createdAt } : null,
    // 接收方只看到同班提醒的日期，不暴露任何自由文本。
    incomingPoke: incomingPoke ? { date: incomingPoke.date, createdAt: incomingPoke.createdAt } : null,
  }
}

function sessionView(row) {
  if (!row) return null
  return {
    id: row.id,
    peerId: row.peer_id,
    ownerId: row.owner_id,
    date: row.date,
    status: row.status,
    ownerSeconds: row.owner_seconds,
    peerSeconds: row.peer_seconds,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    completedAt: row.completed_at ?? null,
  }
}

function writeAudit(db, actorId, action, targetUserId, payload) {
  db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), actorId, action, targetUserId ?? null, JSON.stringify(payload ?? {}), nowIso())
}

function awardTogether(db, row, now, actorId) {
  if (row.owner_seconds < MIN_TOGETHER_SECONDS || row.peer_seconds < MIN_TOGETHER_SECONDS) return false
  let changed = false
  for (const userId of [row.owner_id, row.peer_id]) {
    const result = db.prepare(`INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at)
      VALUES(?, ?, 'together-practice', ?, ?, ?)`).run(
      crypto.randomUUID(), userId, TOGETHER_BONUS, `together:${row.id}:${userId}`, now,
    )
    changed ||= result.changes > 0
  }
  db.prepare("UPDATE social_together_sessions SET status = 'completed', completed_at = COALESCE(completed_at, ?), updated_at = ? WHERE id = ?")
    .run(now, now, row.id)
  if (changed) writeAudit(db, actorId, 'social.together-award', null, { sessionId: row.id, date: row.date, seconds: { owner: row.owner_seconds, peer: row.peer_seconds } })
  return changed
}

function handleFriends(db, req, res) {
  const session = requireUser(db, req)
  if (!rolesOf(db, session.row.id).includes('learner')) return sendJson(res, 403, { error: '只有学员可以查看练习小队' })
  const today = todayFor(db, session.row.id)
  const peers = sameTeacherPeers(db, session.row.id)
  const peerIds = new Set(peers.map((peer) => peer.id))
  const active = db.prepare(`SELECT * FROM social_together_sessions WHERE date = ?
    AND (owner_id = ? OR peer_id = ?) ORDER BY updated_at DESC`).all(today, session.row.id, session.row.id)
    .filter((row) => peerIds.has(row.owner_id === session.row.id ? row.peer_id : row.owner_id))
  sendJson(res, 200, { today, friends: peers.map((peer) => socialStatus(db, session.row.id, peer, today)), together: active.map(sessionView) })
}

function handleFriendAvatar(db, req, res, _url, params, ctx) {
  const session = requireUser(db, req)
  if (!rolesOf(db, session.row.id).includes('learner')) return sendJson(res, 403, { error: '只有学员可以查看练习小队' })
  const peer = requirePeer(db, session.row.id, params.id)
  const presentation = buildPresentation(db, peer.id)
  let active = presentation.activeProtagonist
  let approved = presentation.approvedAsset
  /* 列表对 legacy 主角使用了同一账号的公开胖哒槽位作为回退；头像
     读取也必须解析同一槽位，否则列表会给出永远 404 的 URL。 */
  if (active?.source === 'legacy') {
    const fallbackId = defaultCharacterId(peer.id, 'pangda')
    const fallback = presentation.candidateCharacters.find((item) => item.id === fallbackId)
    active = fallback ?? null
    approved = fallback?.source === 'custom' ? fallback.approvedAsset ?? null : null
  }
  if (!active || !approved) return sendJson(res, 404, { error: '头像暂不可用' })
  /* No caller-supplied file path: resolve the live protagonist's approved
     image on every read. Pending, historical and other private files stay
     under the ordinary /media owner-only boundary. */
  if (!approved?.assetPath.startsWith(`${peer.id}/`) || !/\.(png|webp|jpe?g|svg)$/i.test(approved.assetPath)) {
    return sendJson(res, 404, { error: '头像暂不可用' })
  }
  return sendMediaFile(res, approved.assetPath, ctx?.mediaDir, 'private, no-store', req)
}

async function handlePoke(db, req, res, url, params) {
  const session = requireUser(db, req)
  if (!rolesOf(db, session.row.id).includes('learner')) return sendJson(res, 403, { error: '只有学员可以发练习提醒' })
  const peer = requirePeer(db, session.row.id, params.id)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const date = todayFor(db, session.row.id)
  const result = runIdempotent(db, session.row.id, key, () => {
    const now = nowIso()
    const inserted = db.prepare('INSERT OR IGNORE INTO social_pokes(sender_id, recipient_id, date, created_at) VALUES(?, ?, ?, ?)')
      .run(session.row.id, peer.id, date, now)
    if (inserted.changes > 0) writeAudit(db, session.row.id, 'social.poke', peer.id, { date })
    return { status: 201, body: { ok: true, alreadySent: inserted.changes === 0, date, recipientId: peer.id, createdAt: now } }
  }, body)
  sendJson(res, result.status, result.body)
}

async function handleInviteTogether(db, req, res, url, params) {
  const session = requireUser(db, req)
  if (!rolesOf(db, session.row.id).includes('learner')) return sendJson(res, 403, { error: '只有学员可以发起一起练习' })
  const peer = requirePeer(db, session.row.id, params.id)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const date = todayFor(db, session.row.id)
  const result = runIdempotent(db, session.row.id, key, () => {
    const existing = db.prepare(`SELECT * FROM social_together_sessions WHERE date = ?
      AND ((owner_id = ? AND peer_id = ?) OR (owner_id = ? AND peer_id = ?)) LIMIT 1`)
      .get(date, session.row.id, peer.id, peer.id, session.row.id)
    if (existing) return { status: 200, body: { session: sessionView(existing), alreadyExists: true } }
    const now = nowIso()
    const id = crypto.randomUUID()
    db.prepare(`INSERT INTO social_together_sessions(id, owner_id, peer_id, date, status, created_at, updated_at)
      VALUES(?, ?, ?, ?, 'invited', ?, ?)`).run(id, session.row.id, peer.id, date, now, now)
    writeAudit(db, session.row.id, 'social.together-invite', peer.id, { sessionId: id, date })
    return { status: 201, body: { session: sessionView(db.prepare('SELECT * FROM social_together_sessions WHERE id = ?').get(id)), alreadyExists: false } }
  }, body)
  sendJson(res, result.status, result.body)
}

async function handleTogetherAction(db, req, res, url, params) {
  const session = requireUser(db, req)
  if (!rolesOf(db, session.row.id).includes('learner')) return sendJson(res, 403, { error: '只有学员可以参加一起练习' })
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const action = String(body.action ?? '')
  const result = runIdempotent(db, session.row.id, key, () => {
    const row = db.prepare('SELECT * FROM social_together_sessions WHERE id = ?').get(params.id)
    if (!row || ![row.owner_id, row.peer_id].includes(session.row.id)) return { status: 404, body: { error: '一起练习邀请不存在' } }
    // Re-check the live teacher relationship on every action.  An invitation
    // must not become a capability that survives revocation or a role change.
    const counterpartId = row.owner_id === session.row.id ? row.peer_id : row.owner_id
    if (!sameTeacherPeers(db, session.row.id, counterpartId)[0]) {
      return { status: 404, body: { error: '一起练习邀请不存在' } }
    }
    if (action === 'accept') {
      if (row.peer_id !== session.row.id) return { status: 403, body: { error: '只有被邀请的学员可以接受' } }
      if (row.status === 'invited') {
        db.prepare("UPDATE social_together_sessions SET status = 'active', updated_at = ? WHERE id = ?").run(nowIso(), row.id)
        writeAudit(db, session.row.id, 'social.together-accept', row.owner_id, { sessionId: row.id, date: row.date })
      }
    } else if (action === 'complete') {
      if (!['active', 'completed'].includes(row.status)) return { status: 409, body: { error: '先接受一起练习邀请' } }
      if (row.status === 'completed') return { status: 200, body: { session: sessionView(row), bonus: TOGETHER_BONUS, alreadyCompleted: true } }
      const column = row.owner_id === session.row.id ? 'owner_seconds' : 'peer_seconds'
      const actualSeconds = Math.min(24 * 60 * 60, practiceSecondsForDate(db, session.row.id, row.date))
      if (actualSeconds < MIN_TOGETHER_SECONDS && row[column] < MIN_TOGETHER_SECONDS) return { status: 409, body: { error: '先完成至少 1 分钟真实练习，再提交一起练习' } }
      const delta = Math.max(0, actualSeconds - row[column])
      if (row.status !== 'completed' && delta > 0) db.prepare(`UPDATE social_together_sessions SET ${column} = MIN(86400, ?), updated_at = ? WHERE id = ?`).run(actualSeconds, nowIso(), row.id)
      const updated = db.prepare('SELECT * FROM social_together_sessions WHERE id = ?').get(row.id)
      writeAudit(db, session.row.id, 'social.together-complete', row.owner_id === session.row.id ? row.peer_id : row.owner_id, { sessionId: row.id, date: row.date, seconds: actualSeconds, delta })
      awardTogether(db, updated, nowIso(), session.row.id)
    } else return { status: 400, body: { error: 'action 应为 accept 或 complete' } }
    return { status: 200, body: { session: sessionView(db.prepare('SELECT * FROM social_together_sessions WHERE id = ?').get(row.id)), bonus: TOGETHER_BONUS } }
  }, body)
  sendJson(res, result.status, result.body)
}

export const socialRoutes = [
  { method: 'GET', path: '/api/v1/friends', handler: handleFriends },
  { method: 'GET', path: '/api/v1/friends/:id/avatar', handler: handleFriendAvatar },
  { method: 'POST', path: '/api/v1/friends/:id/poke', handler: handlePoke },
  { method: 'POST', path: '/api/v1/friends/:id/together', handler: handleInviteTogether },
  { method: 'POST', path: '/api/v1/friends/together/:id', handler: handleTogetherAction },
]
