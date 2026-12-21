/**
 * 14.4 练习和打卡端点。
 * 事务化(规格 14.8):每日打卡 = checkins 插入 + 积分流水写入 + 宝箱资格创建 + 审计 + sync_mutations,同一事务;
 * point_ledger 的 UNIQUE(user_id, type, reference_id) 让奖励天然幂等——
 * 即便客户端换了 mutation key 重发同一天打卡,也不会重复加分。
 * P4:练习会话按用户时区的本地日期边界拆分跨午夜记录,同一事务写入,响应带回每条的本地日期;
 * 打卡只创建宝箱资格(chest_entitlements, status='earned', reward_json=NULL),不自动开箱。
 */

import crypto from 'node:crypto'
import { dailyKnowledgeCardQualification, ensureDailyKnowledgeCardSchema, generateDailyKnowledgeCard, reserveDailyKnowledgeCard } from './daily-knowledge-cards.mjs'
import { nowIso } from './db.mjs'
import { readJson, requireUser, sendJson } from './http.mjs'
import { lookupIdempotentResult, requireIdempotencyKey, runIdempotent } from './idempotency.mjs'
import { completionView, explicitInstant, normalizePracticeActivity, practiceCompletionWindow } from './practice-activity.mjs'

const DAILY_CHECK_IN_POINTS = 20
const MILESTONE_POINTS = { 3: 10, 7: 30, 14: 60, 30: 120 }
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const MAX_SESSION_SECONDS = 86_400
const SECONDS_TOLERANCE = 2
const DEFAULT_TIMEZONE = 'Asia/Shanghai'

function dayAdd(date, delta) {
  const base = new Date(`${date}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + delta)
  return base.toISOString().slice(0, 10)
}

/** 连续天数:以 endDate 为最后一天向前逐日计数。 */
export function streakEndingAt(dates, endDate) {
  let streak = 0
  let cursor = endDate
  while (dates.has(cursor)) {
    streak += 1
    cursor = dayAdd(cursor, -1)
  }
  return streak
}

function totalPoints(db, userId) {
  return db.prepare('SELECT COALESCE(SUM(amount), 0) AS points FROM point_ledger WHERE user_id = ?').get(userId).points
}

function insertLedger(db, userId, type, amount, referenceId) {
  const result = db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), userId, type, amount, referenceId, nowIso())
  return result.changes > 0 ? { type, amount, referenceId } : null
}

function writeAudit(db, actorId, action, targetUserId, payload) {
  db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), actorId, action, targetUserId ?? null, JSON.stringify(payload ?? {}), nowIso())
}

/* ── P4 时区工具(用户配置优先,默认 Asia/Shanghai) ── */

const tzFormatters = new Map()

function tzFormatter(tz) {
  let dtf = tzFormatters.get(tz)
  if (!dtf) {
    dtf = new Intl.DateTimeFormat('en-US', {
      timeZone: tz,
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
      hourCycle: 'h23',
    })
    tzFormatters.set(tz, dtf)
  }
  return dtf
}

function tzParts(tz, utcMs) {
  const parts = {}
  for (const part of tzFormatter(tz).formatToParts(new Date(utcMs))) parts[part.type] = part.value
  return parts
}

/** utcMs 瞬间在 tz 时区的本地日期(YYYY-MM-DD)。 */
export function localDateInZone(tz, utcMs) {
  const parts = tzParts(tz, utcMs)
  return `${parts.year}-${parts.month}-${parts.day}`
}

/** tz 时区在 utcMs 瞬间的偏移(本地墙钟视为 UTC 与真实 UTC 之差),秒级精度。 */
function tzOffsetMs(tz, utcMs) {
  const parts = tzParts(tz, utcMs)
  const wall = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second),
  )
  return wall - Math.floor(utcMs / 1000) * 1000
}

/** utcMs 所在本地日期的下一个 0 点对应的 UTC 毫秒;迭代收敛以兼容边界处的偏移变化(如夏令时)。 */
function nextLocalMidnightMs(tz, utcMs) {
  const [year, month, day] = localDateInZone(tz, utcMs).split('-').map(Number)
  const wallMidnight = Date.UTC(year, month - 1, day + 1)
  let guess = wallMidnight - tzOffsetMs(tz, utcMs)
  for (let index = 0; index < 3; index += 1) {
    const refined = wallMidnight - tzOffsetMs(tz, guess)
    if (refined === guess) break
    guess = refined
  }
  return guess
}

export function isValidTimezone(tz) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** 时区优先级:请求自带 > learner_profiles.timezone > Asia/Shanghai。 */
export function resolveTimezone(db, userId, requested) {
  const tz = requested === undefined || requested === null ? '' : String(requested).trim()
  if (tz) return tz
  const profile = db.prepare('SELECT timezone FROM learner_profiles WHERE user_id = ?').get(userId)
  return profile?.timezone || DEFAULT_TIMEZONE
}

/**
 * P4 跨午夜拆分:把 [startedMs, endedMs) 按 tz 时区的本地日期边界切成若干段,
 * 每段带自己的 startedAt/endedAt/seconds/date;秒数按累计取整分摊,各段之和恒等于总秒数。
 */
export function splitSessionByLocalDate(tz, startedMs, endedMs) {
  const segments = []
  let cursor = startedMs
  let accounted = 0
  while (cursor < endedMs) {
    const boundary = Math.min(nextLocalMidnightMs(tz, cursor), endedMs)
    if (boundary <= cursor) throw new Error('时区日期边界计算异常')
    const seconds = Math.round((boundary - startedMs) / 1000) - accounted
    accounted += seconds
    segments.push({
      startedAt: new Date(cursor).toISOString(),
      endedAt: new Date(boundary).toISOString(),
      seconds,
      date: localDateInZone(tz, cursor),
    })
    cursor = boundary
  }
  return segments
}

/**
 * 解析练习起止/秒数:
 * - 起止都给了:校验 startedAt<endedAt、时长 1-86400 秒;seconds 缺省按起止差推导,给了则必须与起止差一致(容差 2 秒);
 * - 只给一端或都不给(旧客户端):用 seconds 反推,保持既有行为。
 */
function parseSessionTiming(body) {
  const hasStart = body.startedAt !== undefined
  const hasEnd = body.endedAt !== undefined
  const hasSeconds = body.seconds !== undefined
  const startedMs = hasStart ? Date.parse(body.startedAt) : Number.NaN
  const endedMs = hasEnd ? Date.parse(body.endedAt) : Number.NaN
  if (hasStart && Number.isNaN(startedMs)) return { error: '开始时间不是合法的时间戳' }
  if (hasEnd && Number.isNaN(endedMs)) return { error: '结束时间不是合法的时间戳' }
  const seconds = hasSeconds ? Math.trunc(Number(body.seconds)) : Number.NaN
  if (hasSeconds && (!Number.isFinite(seconds) || seconds < 1 || seconds > MAX_SESSION_SECONDS)) {
    return { error: '练习秒数不合法' }
  }

  if (hasStart && hasEnd) {
    if (startedMs >= endedMs) return { error: '开始时间必须早于结束时间' }
    const diffSeconds = Math.round((endedMs - startedMs) / 1000)
    if (diffSeconds < 1 || diffSeconds > MAX_SESSION_SECONDS) return { error: '练习秒数不合法' }
    if (hasSeconds && Math.abs(seconds - diffSeconds) > SECONDS_TOLERANCE) return { error: '秒数与起止时间不符' }
    const hasOriginalZone = [body.startedAt, body.endedAt].every((value) =>
      typeof value === 'string' && /T.*(?:Z|[+-]\d{2}:\d{2})$/i.test(value))
    return { startedMs, endedMs, seconds: diffSeconds, explicitCompletion: hasOriginalZone && body.completionTimeSource === 'original' }
  }
  if (!hasSeconds) return { error: '缺少起止时间或练习秒数' }
  if (!hasStart && !hasEnd) {
    const end = Date.now()
    return { startedMs: end - seconds * 1000, endedMs: end, seconds }
  }
  if (hasStart) return { startedMs, endedMs: startedMs + seconds * 1000, seconds }
  return { startedMs: endedMs - seconds * 1000, endedMs, seconds }
}

function validCompletionRef(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 200 && value.trim() === value
}

function knowledgeQualification(result, date) {
  const card = result.body?.card
  return card ? { status: card.qualification?.status ?? 'qualified', date: card.date,
    ...(card.qualification?.code ? { code: card.qualification.code } : {}) }
    : { status: 'pending', date, code: result.body?.code ?? 'DAILY_CARD_COMPLETION_PENDING' }
}

async function handleCreateCheckin(db, req, res, _url, _params, ctx) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  if (body.contractVersion === 2) return handleCreateCheckinV2(db, res, session.row.id, key, body, ctx)
  if (body.contractVersion !== undefined && body.contractVersion !== 1) return sendJson(res, 400, { error: '不支持的练习合同版本', code: 'PRACTICE_CONTRACT_INVALID' })
  const date = String(body.date ?? '')
  const source = String(body.source ?? 'timer').slice(0, 20) || 'timer'
  const minutes = Math.max(0, Math.trunc(Number(body.minutes) || 0))
  if (body.completionId !== undefined && !validCompletionRef(body.completionId)) return sendJson(res, 400, { error: '练习完成引用不合法' })
  if (!DATE_RE.test(date)) return sendJson(res, 400, { error: '日期格式应为 YYYY-MM-DD' })
  const parsedDate = new Date(`${date}T00:00:00Z`)
  if (Number.isNaN(parsedDate.valueOf()) || parsedDate.toISOString().slice(0, 10) !== date) {
    return sendJson(res, 400, { error: '打卡日期不是有效的日历日期' })
  }

  const userId = session.row.id
  // Valid past dates remain replayable offline; future dates cannot mint daily rewards.
  const timezone = resolveTimezone(db, userId)
  const today = localDateInZone(isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE, Date.now())
  if (date > today) return sendJson(res, 400, { error: '不能提前领取未来日期的打卡奖励' })
  const result = runIdempotent(db, userId, key, () => {
    ensureDailyKnowledgeCardSchema(db)
    const prior = db.prepare('SELECT practice_completion_ref FROM checkins WHERE user_id = ? AND date = ?').get(userId, date)
    if (prior?.practice_completion_ref && body.completionId && prior.practice_completion_ref !== body.completionId) {
      return { status: 409, body: { error: '该日打卡已冻结其他练习完成引用', code: 'DAILY_CARD_COMPLETION_REFERENCE_CONFLICT' } }
    }
    if (body.completionId && prior) {
      const frozen = db.prepare('SELECT source_completion_id FROM daily_knowledge_cards WHERE user_id = ? AND card_date = ?').get(userId, date)
      const requested = db.prepare('SELECT completion_id FROM practice_completion_refs WHERE user_id = ? AND client_ref = ?').get(userId, body.completionId)
      if (frozen?.source_completion_id && frozen.source_completion_id !== requested?.completion_id) {
        return { status: 409, body: { error: '知识卡的练习来源已冻结', code: 'DAILY_CARD_COMPLETION_REFERENCE_CONFLICT' } }
      }
    }
    const inserted = db.prepare('INSERT OR IGNORE INTO checkins(id, user_id, date, source, minutes, created_at, practice_completion_ref) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), userId, date, source, minutes, nowIso(), body.completionId ?? null)
    if (body.completionId) db.prepare('UPDATE checkins SET practice_completion_ref = ? WHERE user_id = ? AND date = ? AND practice_completion_ref IS NULL')
      .run(body.completionId, userId, date)
    if (inserted.changes === 0) {
      const chest = db.prepare('SELECT status FROM chest_entitlements WHERE user_id = ? AND date = ?').get(userId, date)
      const knowledge = reserveDailyKnowledgeCard(db, userId, date, { mediaDir: ctx?.mediaDir })
      return { status: 200, body: { alreadyCheckedIn: true, awarded: [], points: totalPoints(db, userId), chest: chest ? { date, status: chest.status } : null, dailyKnowledgeCardQualification: knowledgeQualification(knowledge, date), ...(knowledge.body?.card ? { dailyKnowledgeCard: knowledge.body.card } : {}) } }
    }
    const now = nowIso()
    const awarded = []
    const daily = insertLedger(db, userId, 'checkin', DAILY_CHECK_IN_POINTS, `checkin:${date}`)
    if (daily) awarded.push(daily)
    const dates = new Set(db.prepare('SELECT date FROM checkins WHERE user_id = ?').all(userId).map((row) => row.date))
    const streak = streakEndingAt(dates, date)
    const bonus = MILESTONE_POINTS[streak]
    if (bonus) {
      const milestone = insertLedger(db, userId, 'milestone', bonus, `milestone:${streak}:${date}`)
      if (milestone) awarded.push(milestone)
    }
    // P4/P5:打卡只创建宝箱资格(status='earned'),不自动开箱;重复打卡(唯一约束兜底)不重复创建
    db.prepare("INSERT OR IGNORE INTO chest_entitlements(id, user_id, date, status, reward_json, created_at) VALUES(?, ?, ?, 'earned', NULL, ?)")
      .run(crypto.randomUUID(), userId, date, now)
    const knowledge = reserveDailyKnowledgeCard(db, userId, date, { now, mediaDir: ctx?.mediaDir })
    writeAudit(db, userId, 'practice.checkin', userId, { date, source, minutes, streak })
    return { status: 201, body: { checkin: { date, source, minutes }, streak, awarded, points: totalPoints(db, userId), chest: { date, status: 'earned' }, dailyKnowledgeCardQualification: knowledgeQualification(knowledge, date), ...(knowledge.body?.card ? { dailyKnowledgeCard: knowledge.body.card } : {}) } }
  }, body)
  const reservedCard = result.body?.dailyKnowledgeCard
  if (reservedCard?.status === 'queued') void generateDailyKnowledgeCard(db, reservedCard.id, {
    mediaDir: ctx?.mediaDir, provider: ctx?.dailyKnowledgeCardProvider,
    qualityCheck: ctx?.dailyKnowledgeCardQualityCheck,
  }).catch(() => undefined)
  sendJson(res, result.status, result.body)
}

function handleCreateCheckinV2(db, res, userId, key, body, ctx) {
  // Successful replay must precede mutable profile/date checks. Pending is never cached.
  const replay = lookupIdempotentResult(db, userId, key, body)
  if (replay) return sendJson(res, replay.status, replay.body)
  if (!validCompletionRef(body.completionId) || body.date !== undefined || body.rewardDate !== undefined || body.cardDate !== undefined) {
    return sendJson(res, 400, { error: 'v2打卡需要完成引用，日期由服务端冻结', code: 'PRACTICE_CONTRACT_INVALID' })
  }
  const completion = db.prepare(`SELECT c.* FROM practice_completion_refs r JOIN practice_completions c ON c.id = r.completion_id
    WHERE r.user_id = ? AND c.user_id = ? AND r.client_ref = ?`).get(userId, userId, body.completionId)
  if (!completion) return sendJson(res, 409, { error: '练习完成尚未同步，请保留请求稍后重试', code: 'PRACTICE_COMPLETION_PENDING', retryable: true })
  if (completion.contract_version !== 2 || !completion.reward_date || !completion.reward_timezone) {
    return sendJson(res, 409, { error: '旧完成事件不能自动升级为v2奖励来源', code: 'PRACTICE_COMPLETION_VERSION_CONFLICT' })
  }
  const date = completion.reward_date
  const timezone = resolveTimezone(db, userId)
  const today = localDateInZone(isValidTimezone(timezone) ? timezone : DEFAULT_TIMEZONE, Date.now())
  if (date > today) return sendJson(res, 409, { error: '冻结的奖励日期尚未开放，请稍后领取', code: 'REWARD_DATE_NOT_OPEN', retryable: true,
    rewardDate: date, rewardTimezone: completion.reward_timezone, cardDate: completion.card_date })
  const source = String(body.source ?? 'timer').slice(0, 20) || 'timer'
  const minutes = Math.max(0, Math.trunc(Number(body.minutes) || 0))
  const result = runIdempotent(db, userId, key, () => {
    const now = nowIso()
    const inserted = db.prepare('INSERT OR IGNORE INTO checkins(id,user_id,date,source,minutes,created_at) VALUES(?,?,?,?,?,?)')
      .run(crypto.randomUUID(), userId, date, source, minutes, now)
    const checkin = db.prepare('SELECT * FROM checkins WHERE user_id = ? AND date = ?').get(userId, date)
    const priorLink = db.prepare('SELECT checkin_id FROM checkin_practice_completions WHERE user_id = ? AND completion_id = ?').get(userId, completion.id)
    if (priorLink && priorLink.checkin_id !== checkin.id) throw Object.assign(new Error('完成事件已关联其他奖励打卡'), { status: 409 })
    const associated = db.prepare('INSERT OR IGNORE INTO checkin_practice_completions(user_id,checkin_id,completion_id,created_at) VALUES(?,?,?,?)')
      .run(userId, checkin.id, completion.id, now).changes > 0
    const awarded = []
    const dates = new Set(db.prepare('SELECT date FROM checkins WHERE user_id = ?').all(userId).map((row) => row.date))
    const streak = streakEndingAt(dates, date)
    if (inserted.changes) {
      const daily = insertLedger(db, userId, 'checkin', DAILY_CHECK_IN_POINTS, `checkin:${date}`)
      if (daily) awarded.push(daily)
      const bonus = MILESTONE_POINTS[streak]
      if (bonus) {
        const milestone = insertLedger(db, userId, 'milestone', bonus, `milestone:${streak}:${date}`)
        if (milestone) awarded.push(milestone)
      }
      db.prepare("INSERT OR IGNORE INTO chest_entitlements(id,user_id,date,status,reward_json,created_at) VALUES(?,?,?,'earned',NULL,?)")
        .run(crypto.randomUUID(), userId, date, now)
    }
    const chest = db.prepare('SELECT status FROM chest_entitlements WHERE user_id = ? AND date = ?').get(userId, date)
    const knowledge = reserveDailyKnowledgeCard(db, userId, completion.card_date, { now, mediaDir: ctx?.mediaDir })
    writeAudit(db, userId, 'practice.checkin', userId, { contractVersion: 2, date, completionId: completion.id, associated, awarded: awarded.length })
    return { status: inserted.changes ? 201 : 200, body: {
      contractVersion: 2, eventId: body.completionId, canonicalCompletionId: completion.id,
      rewardDate: date, rewardTimezone: completion.reward_timezone, cardDate: completion.card_date, cardTimezone: completion.card_timezone,
      checkin: { id: checkin.id, date, source: checkin.source, minutes: checkin.minutes },
      associated: true, associationCreated: associated, alreadyCheckedIn: !inserted.changes,
      streak, awarded, points: totalPoints(db, userId), chest: chest ? { date, status: chest.status } : null,
      dailyKnowledgeCardQualification: knowledgeQualification(knowledge, completion.card_date),
      ...(knowledge.body?.card ? { dailyKnowledgeCard: knowledge.body.card } : {}),
    } }
  }, body)
  const card = result.body?.dailyKnowledgeCard
  if (card?.status === 'queued') void generateDailyKnowledgeCard(db, card.id, {
    mediaDir: ctx?.mediaDir, provider: ctx?.dailyKnowledgeCardProvider, qualityCheck: ctx?.dailyKnowledgeCardQualityCheck,
  }).catch(() => undefined)
  return sendJson(res, result.status, result.body)
}

async function handleCreatePracticeSession(db, req, res, _url, _params, ctx) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  if (body.contractVersion === 2) return handleCreatePracticeSessionV2(db, res, session.row.id, key, body, ctx)
  if (body.contractVersion !== undefined && body.contractVersion !== 1) return sendJson(res, 400, { error: '不支持的练习合同版本', code: 'PRACTICE_CONTRACT_INVALID' })
  const timing = parseSessionTiming(body)
  if (timing.error) return sendJson(res, 400, { error: timing.error })
  if (body.completionTimeSource !== undefined && !['original', 'inferred'].includes(body.completionTimeSource)) return sendJson(res, 400, { error: '完成时间来源不合法' })
  if (body.completionId !== undefined && !validCompletionRef(body.completionId)) return sendJson(res, 400, { error: '练习完成引用不合法' })
  if (body.timezone !== undefined && !isValidTimezone(String(body.timezone).trim())) {
    return sendJson(res, 400, { error: '时区不是合法的 IANA 名称' })
  }
  const source = String(body.source ?? 'timer').slice(0, 20) || 'timer'
  const scoreId = body.scoreId ? String(body.scoreId) : null
  const userId = session.row.id
  const timezone = resolveTimezone(db, userId, body.timezone)

  const result = runIdempotent(db, userId, key, () => {
    const createdAt = nowIso()
    let completion = null
    const references = [...new Set([key, ...(body.completionId ? [body.completionId] : [])])]
    if (timing.explicitCompletion) {
      const startedAt = new Date(timing.startedMs).toISOString()
      const completedAt = new Date(timing.endedMs).toISOString()
      for (const reference of references) {
        const prior = db.prepare(`SELECT c.* FROM practice_completion_refs r JOIN practice_completions c ON c.id = r.completion_id
          WHERE r.user_id = ? AND r.client_ref = ?`).get(userId, reference)
        if (prior && ((prior.contract_version ?? 1) !== 1 || prior.started_at !== startedAt || prior.completed_at !== completedAt)) {
          return { status: 409, body: { error: '练习完成引用不能改绑其他时间', code: 'DAILY_CARD_COMPLETION_REFERENCE_CONFLICT' } }
        }
      }
      const frozen = db.prepare('SELECT contract_version FROM practice_completions WHERE user_id = ? AND started_at = ? AND completed_at = ?').get(userId, startedAt, completedAt)
      if (frozen && frozen.contract_version !== 1) return { status: 409, body: { error: '已接受的v2完成事件不能降级为旧合同', code: 'PRACTICE_COMPLETION_VERSION_CONFLICT' } }
      db.prepare(`INSERT OR IGNORE INTO practice_completions(id, user_id, started_at, completed_at, seconds, source,
        practice_timezone, card_timezone, card_date, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, 'Asia/Shanghai', ?, ?)`)
        .run(crypto.randomUUID(), userId, startedAt, completedAt, timing.seconds, source, timezone, localDateInZone(DEFAULT_TIMEZONE, timing.endedMs), createdAt)
      completion = db.prepare('SELECT * FROM practice_completions WHERE user_id = ? AND started_at = ? AND completed_at = ?').get(userId, startedAt, completedAt)
      for (const reference of references) db.prepare('INSERT OR IGNORE INTO practice_completion_refs(user_id, client_ref, completion_id) VALUES(?, ?, ?)')
        .run(userId, reference, completion.id)
    }
    // 跨午夜拆分:按用户时区的日期边界拆成多条,同一事务写入,每条带自己的本地日期
    const stored = completion ? db.prepare(`SELECT id, score_id, started_at, ended_at, seconds, source, timezone
      FROM practice_sessions WHERE user_id = ? AND completion_id = ? ORDER BY started_at, id`).all(userId, completion.id) : []
    const sessions = stored.length ? stored.map((row) => ({ id: row.id, scoreId: row.score_id,
      startedAt: row.started_at, endedAt: row.ended_at, seconds: row.seconds, source: row.source,
      date: localDateInZone(row.timezone, Date.parse(row.started_at)),
    })) : splitSessionByLocalDate(timezone, timing.startedMs, timing.endedMs).map((segment) => {
      const id = crypto.randomUUID()
      db.prepare('INSERT INTO practice_sessions(id, user_id, score_id, started_at, ended_at, seconds, source, timezone, created_at, completion_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, userId, scoreId, segment.startedAt, segment.endedAt, segment.seconds, source, timezone, createdAt, completion?.id ?? null)
      return { id, scoreId, startedAt: segment.startedAt, endedAt: segment.endedAt, seconds: segment.seconds, source, date: segment.date }
    })
    const knowledge = completion ? reserveDailyKnowledgeCard(db, userId, completion.card_date, { mediaDir: ctx?.mediaDir }) : null
    const dailyKnowledgeCards = knowledge?.body?.card ? [knowledge.body.card] : []
    return { status: 201, body: { sessions, timezone: completion?.practice_timezone ?? timezone,
      ...(completion ? { completionId: body.completionId ?? key, completedAt: completion.completed_at,
        dailyKnowledgeCardQualification: knowledgeQualification(knowledge, completion.card_date) }
        : { dailyKnowledgeCardQualification: { status: 'pending', code: 'DAILY_CARD_LEGACY_SOURCE_PENDING' } }),
      ...(dailyKnowledgeCards.length ? { dailyKnowledgeCards } : {}) } }
  }, body)
  for (const card of result.body?.dailyKnowledgeCards ?? []) {
    if (card.status === 'queued') void generateDailyKnowledgeCard(db, card.id, {
      mediaDir: ctx?.mediaDir, provider: ctx?.dailyKnowledgeCardProvider,
      qualityCheck: ctx?.dailyKnowledgeCardQualityCheck,
    }).catch(() => undefined)
  }
  sendJson(res, result.status, result.body)
}

function handleCreatePracticeSessionV2(db, res, userId, key, body, ctx) {
  const replay = lookupIdempotentResult(db, userId, key, body)
  if (replay) return sendJson(res, replay.status, replay.body)
  if (!validCompletionRef(body.completionId) || body.completionTimeSource !== 'original'
    || explicitInstant(body.startedAt) === null || explicitInstant(body.endedAt) === null
    || !Number.isInteger(body.seconds) || body.rewardDate !== undefined || body.rewardTimezone !== undefined || body.cardDate !== undefined) {
    return sendJson(res, 400, { error: 'v2需要稳定完成引用、原始明确起止和整数秒数', code: 'PRACTICE_CONTRACT_INVALID' })
  }
  const timing = parseSessionTiming(body)
  if (timing.error || timing.seconds !== body.seconds) return sendJson(res, 400, { error: timing.error ?? 'v2秒数需与会计窗口精确对应', code: 'PRACTICE_CONTRACT_INVALID' })
  const activity = normalizePracticeActivity(body.activity, timing.seconds, timing.endedMs)
  if (activity.error) return sendJson(res, activity.status, { error: activity.error, code: activity.code })
  if (body.timezone !== undefined && !isValidTimezone(String(body.timezone).trim())) return sendJson(res, 400, { error: '时区不是合法的 IANA 名称' })
  const timezone = resolveTimezone(db, userId, body.timezone)
  const profileTimezone = resolveTimezone(db, userId)
  const rewardTimezone = isValidTimezone(profileTimezone) ? profileTimezone : DEFAULT_TIMEZONE
  const source = String(body.source ?? 'timer').slice(0, 20) || 'timer'
  const scoreId = body.scoreId ? String(body.scoreId) : null
  const startedAt = new Date(timing.startedMs).toISOString(), completedAt = new Date(timing.endedMs).toISOString()
  const result = runIdempotent(db, userId, key, () => {
    const references = [...new Set([key, body.completionId])]
    const prior = db.prepare('SELECT * FROM practice_completions WHERE user_id = ? AND started_at = ? AND completed_at = ?').get(userId, startedAt, completedAt)
    if (prior && (prior.contract_version !== 2 || prior.seconds !== timing.seconds || prior.activity_hash !== activity.hash)) {
      return { status: 409, body: { error: '相同完成端点已冻结其他合同或活动证据', code: 'PRACTICE_COMPLETION_CONTENT_CONFLICT' } }
    }
    for (const reference of references) {
      const bound = db.prepare(`SELECT c.* FROM practice_completion_refs r JOIN practice_completions c ON c.id=r.completion_id
        WHERE r.user_id=? AND r.client_ref=?`).get(userId, reference)
      if (bound && (bound.id !== prior?.id || bound.started_at !== startedAt || bound.completed_at !== completedAt
        || bound.seconds !== timing.seconds || bound.contract_version !== 2 || bound.activity_hash !== activity.hash)) {
        return { status: 409, body: { error: '完成引用不能改绑或修改活动证据', code: 'PRACTICE_COMPLETION_CONTENT_CONFLICT' } }
      }
    }
    const createdAt = nowIso()
    let completion = prior
    if (!completion) {
      const id = crypto.randomUUID()
      db.prepare(`INSERT INTO practice_completions(id,user_id,started_at,completed_at,seconds,source,practice_timezone,card_timezone,card_date,created_at,
        contract_version,reward_timezone,reward_date,activity_version,activity_status,activity_segments_json,activity_hash)
        VALUES(?,?,?,?,?,?,?,'Asia/Shanghai',?,?,2,?,?,1,?,?,?)`)
        .run(id,userId,startedAt,completedAt,timing.seconds,source,timezone,localDateInZone(DEFAULT_TIMEZONE,timing.endedMs),createdAt,
          rewardTimezone,localDateInZone(rewardTimezone,timing.endedMs),activity.status,activity.json,activity.hash)
      completion = db.prepare('SELECT * FROM practice_completions WHERE id=?').get(id)
      for (const segment of splitSessionByLocalDate(timezone, timing.startedMs, timing.endedMs)) {
        db.prepare('INSERT INTO practice_sessions(id,user_id,score_id,started_at,ended_at,seconds,source,timezone,created_at,completion_id) VALUES(?,?,?,?,?,?,?,?,?,?)')
          .run(crypto.randomUUID(),userId,scoreId,segment.startedAt,segment.endedAt,segment.seconds,source,timezone,createdAt,id)
      }
    }
    for (const reference of references) db.prepare('INSERT OR IGNORE INTO practice_completion_refs(user_id,client_ref,completion_id) VALUES(?,?,?)').run(userId,reference,completion.id)
    const sessions = db.prepare('SELECT * FROM practice_sessions WHERE user_id=? AND completion_id=? ORDER BY started_at,id').all(userId,completion.id)
      .map((row) => ({ id: row.id, scoreId: row.score_id, startedAt: row.started_at, endedAt: row.ended_at, seconds: row.seconds, source: row.source,
        date: localDateInZone(row.timezone,Date.parse(row.started_at)) }))
    const knowledge = reserveDailyKnowledgeCard(db,userId,completion.card_date,{mediaDir:ctx?.mediaDir})
    return { status: 201, body: { ...completionView(db,completion,body.completionId), sessions,
      dailyKnowledgeCardQualification: knowledgeQualification(knowledge,completion.card_date),
      ...(knowledge.body?.card ? { dailyKnowledgeCards:[knowledge.body.card] } : {}) } }
  },body)
  for (const card of result.body?.dailyKnowledgeCards ?? []) {
    if (card.status === 'queued') void generateDailyKnowledgeCard(db, card.id, {
      mediaDir: ctx?.mediaDir, provider: ctx?.dailyKnowledgeCardProvider,
      qualityCheck: ctx?.dailyKnowledgeCardQualityCheck,
    }).catch(() => undefined)
  }
  return sendJson(res,result.status,result.body)
}

function handleListCheckins(db, req, res) {
  const session = requireUser(db, req)
  const rows = db.prepare('SELECT date, source, minutes, created_at, practice_completion_ref AS completionId FROM checkins WHERE user_id = ? ORDER BY date DESC').all(session.row.id)
  sendJson(res, 200, { checkins: rows.map((row) => ({ ...row,
    dailyKnowledgeCardQualification: dailyKnowledgeCardQualification(db, session.row.id, row.date),
  })) })
}

function handlePointLedger(db, req, res) {
  const session = requireUser(db, req)
  const rows = db.prepare('SELECT type, amount, reference_id AS referenceId, created_at AS createdAt FROM point_ledger WHERE user_id = ? ORDER BY created_at DESC LIMIT 500').all(session.row.id)
  sendJson(res, 200, { entries: rows })
}

/** 近 N 天会话按「行时区的本地日期」归并(拆分行保证每行只属于一个本地日期)。 */
function recentSessionsByLocalDate(db, userId, timezone, daysBack = 10) {
  const sinceUtc = new Date(Date.now() - daysBack * 86_400_000).toISOString()
  const rows = db.prepare('SELECT id, score_id, started_at, ended_at, seconds, source, timezone FROM practice_sessions WHERE user_id = ? AND started_at >= ? ORDER BY started_at DESC')
    .all(userId, sinceUtc)
  return rows.map((row) => ({
    id: row.id,
    scoreId: row.score_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    seconds: row.seconds,
    source: row.source,
    date: localDateInZone(row.timezone || timezone, Date.parse(row.started_at)),
  }))
}

/** Display estimate only: redistribute saved accounting seconds, not original pause activity. */
export function practiceSecondsByProfileDate(db, userId, timezone) {
  const sinceUtc = new Date(Date.now() - 10 * 86_400_000).toISOString()
  const rows = db.prepare(`SELECT started_at, ended_at, seconds, created_at FROM practice_sessions
    WHERE user_id = ? AND (started_at >= ? OR ended_at >= ? OR created_at >= ?)`)
    .all(userId, sinceUtc, sinceUtc, sinceUtc)
  const byDate = new Map()
  const add = (date, seconds) => byDate.set(date, (byDate.get(date) ?? 0) + seconds)
  for (const row of rows) {
    if (!Number.isFinite(row.seconds) || row.seconds <= 0) continue
    const start = Date.parse(row.started_at)
    const end = Date.parse(row.ended_at)
    // Current writes allow at most 24 hours. Do not expand corrupt legacy spans into unbounded days.
    if (Number.isFinite(start) && Number.isFinite(end) && end > start && Math.round((end - start) / 1000) <= MAX_SESSION_SECONDS) {
      let accounted = 0
      for (const segment of splitSessionByLocalDate(timezone, start, end)) {
        const cumulative = Math.round(row.seconds * ((Date.parse(segment.endedAt) - start) / (end - start)))
        add(segment.date, cumulative - accounted)
        accounted = cumulative
      }
    } else {
      // ponytail: a legacy row without a usable window keeps one known timestamp; no invented interval.
      const anchor = [start, end, Date.parse(row.created_at)].find(Number.isFinite)
      if (anchor !== undefined) add(localDateInZone(timezone, anchor), row.seconds)
      // No timestamp means total-only: the unchanged SUM(seconds) still retains the record.
    }
  }
  return byDate
}

function handleProgress(db, req, res) {
  const session = requireUser(db, req)
  const userId = session.row.id
  const timezone = resolveTimezone(db, userId)
  const points = totalPoints(db, userId)
  const dates = new Set(db.prepare('SELECT date FROM checkins WHERE user_id = ?').all(userId).map((row) => row.date))
  const today = localDateInZone(timezone, Date.now())
  const anchor = dates.has(today) ? today : dayAdd(today, -1)
  const streak = dates.has(anchor) ? streakEndingAt(dates, anchor) : 0
  const totalSeconds = db.prepare('SELECT COALESCE(SUM(seconds), 0) AS total FROM practice_sessions WHERE user_id = ?').get(userId).total
  const weekStart = dayAdd(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7))
  const byDate = practiceSecondsByProfileDate(db, userId, timezone)
  const todaySeconds = byDate.get(today) ?? 0
  const weekSeconds = [...byDate].reduce((sum, [date, seconds]) => sum + (date >= weekStart && date <= today ? seconds : 0), 0)
  sendJson(res, 200, { points, streak, totalSeconds, todaySeconds, weekSeconds, timezone, today, checkinDates: [...dates].sort() })
}

function handleListPracticeSessions(db, req, res) {
  const session = requireUser(db, req)
  const timezone = resolveTimezone(db, session.row.id)
  sendJson(res, 200, { sessions: recentSessionsByLocalDate(db, session.row.id, timezone, 31), timezone })
}

function handleListPracticeCompletions(db, req, res, url) {
  const session = requireUser(db, req)
  const result = practiceCompletionWindow(db, session.row.id, url.searchParams)
  if (result.error) return sendJson(res, result.status, { error: result.error, code: result.code })
  return sendJson(res, 200, result)
}

export const practiceRoutes = [
  { method: 'GET', path: '/api/v1/progress', handler: handleProgress },
  { method: 'GET', path: '/api/v1/practice-sessions', handler: handleListPracticeSessions },
  { method: 'GET', path: '/api/v1/practice-completions', handler: handleListPracticeCompletions },
  { method: 'POST', path: '/api/v1/practice-sessions', handler: handleCreatePracticeSession },
  { method: 'POST', path: '/api/v1/checkins', handler: handleCreateCheckin },
  { method: 'GET', path: '/api/v1/checkins', handler: handleListCheckins },
  { method: 'GET', path: '/api/v1/point-ledger', handler: handlePointLedger },
]
