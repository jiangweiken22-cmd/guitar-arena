import { createHash } from 'node:crypto'

const MAX_ACTIVITY_SEGMENTS = 2048
const MAX_ACTIVITY_BYTES = 256 * 1024
const MAX_WINDOW_MS = 93 * 86_400_000
const ZONED_INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/i

export function explicitInstant(value) {
  if (typeof value !== 'string' || !ZONED_INSTANT.test(value)) return null
  const calendar = value.slice(0, 10), date = new Date(`${calendar}T00:00:00Z`)
  if (!Number.isFinite(date.valueOf()) || date.toISOString().slice(0, 10) !== calendar) return null
  if (Number(value.slice(11, 13)) > 23 || Number(value.slice(14, 16)) > 59 || Number(value.slice(17, 19)) > 59) return null
  const ms = Date.parse(value)
  return Number.isSafeInteger(ms) ? ms : null
}

function invalid(message, code = 'PRACTICE_ACTIVITY_INVALID', status = 400) {
  return { error: message, code, status }
}

/** Observations may precede compressed accounting startedAt after a long pause. */
export function normalizePracticeActivity(activity, seconds, completedMs, nowMs = Date.now()) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 86_400
    || !Number.isSafeInteger(completedMs) || !Number.isSafeInteger(nowMs)) return invalid('活动会计秒数或完成时刻不合法')
  if (!activity || typeof activity !== 'object' || Array.isArray(activity) || activity.version !== 1
    || !['complete', 'partial', 'unavailable'].includes(activity.status) || !Array.isArray(activity.segments)) {
    return invalid('活动快照需要 version:1、合法状态和 segments 数组')
  }
  if (Buffer.byteLength(JSON.stringify(activity), 'utf8') > MAX_ACTIVITY_BYTES || activity.segments.length > MAX_ACTIVITY_SEGMENTS) {
    return invalid('活动快照超过 2048 段或 256 KiB，请保留本机记录', 'PRACTICE_ACTIVITY_LIMIT', 413)
  }
  if (completedMs > nowMs) return invalid('完成时刻不能晚于服务端当前时间', 'PRACTICE_COMPLETION_IN_FUTURE')
  const intervals = []
  for (const item of activity.segments) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) return invalid('活动段格式不合法')
    const start = explicitInstant(item.startedAt), end = explicitInstant(item.endedAt)
    if (start === null || end === null || end <= start || end > completedMs || end > nowMs) return invalid('活动段需合法偏移时间、正时长且不晚于完成时刻')
    intervals.push({ start, end })
  }
  intervals.sort((a, b) => a.start - b.start || a.end - b.end)
  let totalMs = 0
  for (let index = 0; index < intervals.length; index++) {
    if (index && intervals[index].start < intervals[index - 1].end) return invalid('同一完成事件的活动段不能重叠')
    totalMs += intervals[index].end - intervals[index].start
  }
  if (activity.status === 'unavailable' && intervals.length) return invalid('unavailable 不能携带已观测活动段')
  if (totalMs > seconds * 1000 || (activity.status === 'complete' && totalMs !== seconds * 1000)) {
    return invalid('已观测活动时长与会计秒数不符', 'PRACTICE_ACTIVITY_SECONDS_MISMATCH')
  }
  const normalized = { version: 1, status: activity.status,
    segments: intervals.map(({ start, end }) => ({ startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString() })) }
  return { ...normalized, json: JSON.stringify(normalized.segments),
    hash: createHash('sha256').update(JSON.stringify(normalized)).digest('hex') }
}

export function completionView(db, row, eventId) {
  const refs = db.prepare('SELECT client_ref FROM practice_completion_refs WHERE user_id = ? AND completion_id = ? ORDER BY client_ref').all(row.user_id, row.id).map((r) => r.client_ref)
  const sessionIds = db.prepare('SELECT id FROM practice_sessions WHERE user_id = ? AND completion_id = ? ORDER BY started_at, id').all(row.user_id, row.id).map((r) => r.id)
  let segments = []
  try { segments = JSON.parse(row.activity_segments_json ?? '[]') } catch { /* unavailable legacy evidence stays empty */ }
  return { id: row.id, canonicalCompletionId: row.id, ...(eventId ? { eventId, completionId: eventId } : {}), refs, sessionIds,
    contractVersion: row.contract_version ?? 1, startedAt: row.started_at, endedAt: row.completed_at, completedAt: row.completed_at,
    seconds: row.seconds, source: row.source, timezone: row.practice_timezone,
    rewardDate: row.reward_date ?? null, rewardTimezone: row.reward_timezone ?? null,
    cardDate: row.card_date, cardTimezone: row.card_timezone,
    activityStatus: row.activity_status ?? 'unavailable',
    activity: { version: row.activity_version ?? null, status: row.activity_status ?? 'unavailable', segments, hash: row.activity_hash ?? null },
    createdAt: row.created_at }
}

export function practiceCompletionWindow(db, userId, search) {
  const fromMs = explicitInstant(search.get('from')), toMs = explicitInstant(search.get('to'))
  if (fromMs === null || toMs === null || toMs <= fromMs || toMs - fromMs > MAX_WINDOW_MS) {
    return invalid('活动窗口需带明确时区偏移，且大于零、不超过 93 天', 'PRACTICE_WINDOW_INVALID')
  }
  const from = new Date(fromMs).toISOString(), to = new Date(toMs).toISOString()
  const limit = search.has('limit') ? Number(search.get('limit')) : 100
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) return invalid('每页数量应为 1–200', 'PRACTICE_WINDOW_INVALID')
  let cursor = null
  if (search.has('cursor')) {
    try {
      if (search.get('cursor').length > 2048) throw new Error('cursor')
      cursor = JSON.parse(Buffer.from(search.get('cursor'), 'base64url').toString('utf8'))
      if (cursor.v !== 1 || cursor.userId !== userId || cursor.from !== from || cursor.to !== to
        || !Number.isSafeInteger(cursor.highWater) || cursor.highWater < 0
        || typeof cursor.createdAt !== 'string' || typeof cursor.id !== 'string') throw new Error('cursor')
    } catch { return invalid('活动分页游标不匹配当前账号或窗口', 'PRACTICE_CURSOR_INVALID') }
  }
  const highWater = cursor?.highWater ?? db.prepare('SELECT COALESCE(MAX(rowid), 0) AS n FROM practice_completions WHERE user_id = ?').get(userId).n
  // ponytail: JSON EXISTS keeps all pause-spanning observations without a second mutable interval table.
  const rows = db.prepare(`SELECT c.* FROM practice_completions c WHERE c.user_id = ? AND c.rowid <= ?
    AND ((json_array_length(c.activity_segments_json) > 0 AND EXISTS(
      SELECT 1 FROM json_each(c.activity_segments_json) s
      WHERE json_extract(s.value, '$.startedAt') < ? AND json_extract(s.value, '$.endedAt') > ?))
      OR (json_array_length(c.activity_segments_json) = 0 AND c.started_at < ? AND c.completed_at > ?))
    AND (? IS NULL OR c.created_at > ? OR (c.created_at = ? AND c.id > ?))
    ORDER BY c.created_at, c.id LIMIT ?`).all(userId, highWater, to, from, to, from,
    cursor?.createdAt ?? null, cursor?.createdAt ?? null, cursor?.createdAt ?? null, cursor?.id ?? '', limit + 1)
  const hasMore = rows.length > limit, page = rows.slice(0, limit), last = page.at(-1)
  const nextCursor = hasMore ? Buffer.from(JSON.stringify({ v: 1, userId, from, to, highWater, createdAt: last.created_at, id: last.id })).toString('base64url') : null
  return { completions: page.map((row) => completionView(db, row)), hasMore, nextCursor, window: { from, to } }
}
