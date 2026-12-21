/** P4:练习会话时区拆分(跨午夜)、起止/秒数校验、多曲谱累计、短练、打卡后加练、幂等重放。 */

import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { getConfigRevision, publishConfigChanges } from './config-center.mjs'
import { openDatabase } from './db.mjs'

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

async function loginStudent(db, base, username = 'lianxi') {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName: '学员' }),
  })
  assert.equal(res.status, 201)
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], userId: db.prepare('SELECT id FROM users WHERE username = ?').get(username).id }
}

function call(base, method, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', cookie, ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function shanghaiToday() {
  return new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
}

test('打卡奖励拒绝不存在或未来的日历日期，并保留过去日期离线补传', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'calendar-guard')
    for (const date of ['2026-02-30', '2026-13-01', '9999-12-31']) {
      const rejected = await call(base, 'POST', '/api/v1/checkins', cookie, { date, minutes: 20 }, `bad-${date}`)
      assert.equal(rejected.status, 400)
    }
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM checkins WHERE user_id = ?').get(userId).n, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ?').get(userId).n, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chest_entitlements WHERE user_id = ?').get(userId).n, 0)
    const replay = await call(base, 'POST', '/api/v1/checkins', cookie, { date: '2020-02-29', minutes: 20 }, 'valid-offline')
    assert.equal(replay.status, 201)
    assert.equal((await replay.json()).points, 20)
  } finally { server.close(); db.close() }
})

test('UTC reward day does not advance with Shanghai midnight without a practice reference', async (t) => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'utc-reward-guard')
    db.prepare("UPDATE learner_profiles SET timezone = 'UTC' WHERE user_id = ?").run(userId)
    t.mock.method(Date, 'now', () => Date.parse('2026-09-13T16:01:00Z'))
    const current = await call(base, 'POST', '/api/v1/checkins', cookie, { date: '2026-09-13', minutes: 0 }, 'utc-current-day')
    assert.equal(current.status, 201)
    assert.equal((await current.json()).points, 20)
    const early = await call(base, 'POST', '/api/v1/checkins', cookie, { date: '2026-09-14', minutes: 0 }, 'utc-early-day')
    assert.equal(early.status, 400)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM checkins WHERE user_id = ?').get(userId).n, 1)
    assert.equal(db.prepare('SELECT SUM(amount) AS total FROM point_ledger WHERE user_id = ?').get(userId).total, 20)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM chest_entitlements WHERE user_id = ?').get(userId).n, 1)
  } finally { server.close(); db.close() }
})

test('练习后知识卡只在成功打卡后解锁，英文 endpoint 不暴露给其他账号', async () => {
  const generated = []
  const mediaDir = undefined
  const db = openDatabase(':memory:')
  publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'daily_cards.enabled': true } })
  const provider = { generate: async (input) => {
    generated.push(input)
    throw Object.assign(new Error('provider intentionally unavailable in this flow test'), { code: 'TEST_UNAVAILABLE' })
  } }
  const server = http.createServer(createApp({ db, dailyKnowledgeCardProvider: provider, mediaDir }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const base = `http://127.0.0.1:${server.address().port}`
  try {
    const learner = await loginStudent(db, base, 'daily-flow')
    const end = Date.now()
    const startedAt = new Date(end - 5 * 60_000).toISOString()
    const endedAt = new Date(end - 3 * 60_000).toISOString()
    const practice = await call(base, 'POST', '/api/v1/practice-sessions', learner.cookie, {
      startedAt, endedAt, completionTimeSource: 'original', seconds: 120, timezone: 'Asia/Shanghai', source: 'timer',
    }, 'daily-flow-practice')
    assert.equal(practice.status, 201)
    assert.equal((await practice.json()).dailyKnowledgeCards, undefined, '未打卡前不解锁知识卡')

    const date = shanghaiToday()
    const checkin = await call(base, 'POST', '/api/v1/checkins', learner.cookie, { date, minutes: 2 }, 'daily-flow-checkin')
    assert.equal(checkin.status, 201)
    const card = (await checkin.json()).dailyKnowledgeCard
    assert.equal(card.status, 'queued')
    const readyOrFailed = await call(base, 'GET', `/api/v1/daily-knowledge-cards/${date}`, learner.cookie)
    assert.equal(readyOrFailed.status, 200)
    assert.equal((await readyOrFailed.json()).card.status, 'failed')
    assert.equal(generated.length, 1, '同一练习/打卡闭环只自动生成一次')

    const stranger = await loginStudent(db, base, 'daily-other')
    assert.equal((await call(base, 'GET', `/api/v1/daily-knowledge-cards/cards/${card.id}`, stranger.cookie)).status, 404)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  }
})

test('跨午夜拆分:Asia/Shanghai 23:59→00:01 拆成两条,日期/秒数/边界正确', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    // 15:59Z → 16:01Z 即北京时间 23:59 → 次日 00:01
    const res = await call(base, 'POST', '/api/v1/practice-sessions', cookie, {
      seconds: 120, startedAt: '2026-09-13T15:59:00.000Z', endedAt: '2026-09-13T16:01:00.000Z', source: 'timer',
    }, 'split-1')
    assert.equal(res.status, 201)
    const body = await res.json()
    assert.equal(body.timezone, 'Asia/Shanghai', '缺省时区取学员档案默认值')
    assert.equal(body.sessions.length, 2)
    assert.deepEqual(body.sessions[0], {
      id: body.sessions[0].id, scoreId: null,
      startedAt: '2026-09-13T15:59:00.000Z', endedAt: '2026-09-13T16:00:00.000Z',
      seconds: 60, source: 'timer', date: '2026-09-13',
    })
    assert.deepEqual(body.sessions[1], {
      id: body.sessions[1].id, scoreId: null,
      startedAt: '2026-09-13T16:00:00.000Z', endedAt: '2026-09-13T16:01:00.000Z',
      seconds: 60, source: 'timer', date: '2026-09-14',
    })
    const rows = db.prepare('SELECT * FROM practice_sessions WHERE user_id = ? ORDER BY started_at').all(userId)
    assert.equal(rows.length, 2)
    assert.equal(rows[0].timezone, 'Asia/Shanghai')
    assert.ok(rows[0].created_at, 'created_at 落库')
    assert.equal(rows[0].seconds + rows[1].seconds, 120, '拆分后总秒数不变')
  } finally {
    server.close()
  }
})

test('时区生效:同一对 UTC 时间,UTC 拆两天,上海时区算同一天;非法时区 400', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie } = await loginStudent(db, base)
    const payload = { seconds: 120, completionTimeSource: 'original', startedAt: '2026-09-13T23:59:00.000Z', endedAt: '2026-09-14T00:01:00.000Z' }

    const utc = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { ...payload, timezone: 'UTC' }, 'tz-utc')
    assert.equal(utc.status, 201)
    const utcBody = await utc.json()
    assert.equal(utcBody.sessions.length, 2)
    assert.deepEqual(utcBody.sessions.map((row) => row.date), ['2026-09-13', '2026-09-14'])

    const { cookie: shCookie } = await loginStudent(db, base, 'shanghai-split')
    const sh = await call(base, 'POST', '/api/v1/practice-sessions', shCookie, payload, 'tz-sh')
    assert.equal(sh.status, 201)
    const shBody = await sh.json()
    assert.equal(shBody.sessions.length, 1, '北京时间 07:59→08:01 是同一天')
    assert.equal(shBody.sessions[0].date, '2026-09-14')
    assert.equal(shBody.sessions[0].seconds, 120)

    const duplicate = await call(base, 'POST', '/api/v1/practice-sessions', cookie, payload, 'tz-changed-retry')
    assert.deepEqual((await duplicate.json()).sessions, utcBody.sessions, 'same original completion keeps its first accounting split after zone change')

    const bad = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { ...payload, timezone: 'Mars/Olympus' }, 'tz-bad')
    assert.equal(bad.status, 400)
  } finally {
    server.close()
  }
})

test('校验:startedAt>=endedAt 400;秒数与起止差超容差 400;容差内放行;秒数越界 400;缺参数 400', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie } = await loginStudent(db, base)
    const at = (iso, seconds) => call(base, 'POST', '/api/v1/practice-sessions', cookie, seconds === undefined
      ? { startedAt: iso[0], endedAt: iso[1] }
      : { seconds, startedAt: iso[0], endedAt: iso[1] }, `v-${Math.random()}`)

    const same = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { seconds: 60, startedAt: '2026-09-13T01:00:00.000Z', endedAt: '2026-09-13T01:00:00.000Z' }, 'v-same')
    assert.equal(same.status, 400, 'startedAt==endedAt 不合法')

    const reversed = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { seconds: 60, startedAt: '2026-09-13T02:00:00.000Z', endedAt: '2026-09-13T01:00:00.000Z' }, 'v-rev')
    assert.equal(reversed.status, 400, '开始必须早于结束')

    const mismatch = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { seconds: 100, startedAt: '2026-09-13T01:00:00.000Z', endedAt: '2026-09-13T01:05:00.000Z' }, 'v-mis')
    assert.equal(mismatch.status, 400, '300 秒的起止对不上 100 秒')

    const within = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { seconds: 302, startedAt: '2026-09-13T01:00:00.000Z', endedAt: '2026-09-13T01:05:00.000Z' }, 'v-tol')
    assert.equal(within.status, 201, '容差 2 秒内放行,以起止差为准')
    assert.equal((await within.json()).sessions[0].seconds, 300)

    const noSeconds = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { startedAt: '2026-09-13T03:00:00.000Z', endedAt: '2026-09-13T03:01:30.000Z' }, 'v-derive')
    assert.equal(noSeconds.status, 201)
    assert.equal((await noSeconds.json()).sessions[0].seconds, 90, '缺省 seconds 按起止差推导')

    const tooSmall = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { seconds: 0 }, 'v-0')
    assert.equal(tooSmall.status, 400)
    const tooBig = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { seconds: 86_401 }, 'v-max')
    assert.equal(tooBig.status, 400)
    const nothing = await call(base, 'POST', '/api/v1/practice-sessions', cookie, {}, 'v-none')
    assert.equal(nothing.status, 400)
    const badTs = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { seconds: 60, startedAt: 'not-a-time' }, 'v-badts')
    assert.equal(badTs.status, 400)
  } finally {
    server.close()
  }
})

test('多曲谱同日累计;1 分钟短练保存;打卡后加练保存', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie } = await loginStudent(db, base)
    const day = { startedAt: '2026-09-13T01:00:00.000Z', endedAt: '2026-09-13T01:05:00.000Z' }
    const a = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { ...day, seconds: 300, scoreId: 'score-a' }, 'multi-a')
    assert.equal(a.status, 201)
    const b = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { seconds: 300, scoreId: 'score-b', startedAt: '2026-09-13T02:00:00.000Z', endedAt: '2026-09-13T02:05:00.000Z' }, 'multi-b')
    assert.equal(b.status, 201)

    let progress = await (await call(base, 'GET', '/api/v1/progress', cookie)).json()
    assert.equal(progress.totalSeconds, 600, '两首曲谱合并计时')

    const short = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { seconds: 60, startedAt: '2026-09-13T03:00:00.000Z', endedAt: '2026-09-13T03:01:00.000Z' }, 'short-1')
    assert.equal(short.status, 201, '小于目标的短练也保存')
    progress = await (await call(base, 'GET', '/api/v1/progress', cookie)).json()
    assert.equal(progress.totalSeconds, 660)

    const checkin = await call(base, 'POST', '/api/v1/checkins', cookie, { date: shanghaiToday(), source: 'timer', minutes: 11 }, 'ci-1')
    assert.equal(checkin.status, 201)

    const extra = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { seconds: 120, startedAt: '2026-09-13T04:00:00.000Z', endedAt: '2026-09-13T04:02:00.000Z' }, 'extra-1')
    assert.equal(extra.status, 201, '已打卡后继续练习照常保存')
    progress = await (await call(base, 'GET', '/api/v1/progress', cookie)).json()
    assert.equal(progress.totalSeconds, 780)
  } finally {
    server.close()
  }
})

test('同一幂等键重放不重复计时:跨午夜拆分也只写一次', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base)
    const payload = { seconds: 120, startedAt: '2026-09-13T15:59:00.000Z', endedAt: '2026-09-13T16:01:00.000Z' }
    const first = await call(base, 'POST', '/api/v1/practice-sessions', cookie, payload, 'replay-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()
    const replay = await call(base, 'POST', '/api/v1/practice-sessions', cookie, payload, 'replay-1')
    assert.equal(replay.status, 201)
    assert.deepEqual(await replay.json(), firstBody, '重放返回与首次完全相同的响应体')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM practice_sessions WHERE user_id = ?').get(userId).n, 2, '拆分两条,重放不翻倍')

    const progress = await (await call(base, 'GET', '/api/v1/progress', cookie)).json()
    assert.equal(progress.totalSeconds, 120)
  } finally {
    server.close()
  }
})

/* ── /progress todaySeconds 用户时区口径 + GET /practice-sessions 读端点 ── */

function localDateInZone(tz, utcMs) {
  const parts = {}
  for (const part of new Intl.DateTimeFormat('en-US', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(new Date(utcMs))) parts[part.type] = part.value
  return `${parts.year}-${parts.month}-${parts.day}`
}

test('/progress 返回 todaySeconds/today/timezone,按用户时区归属今日时长', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie } = await loginStudent(db, base)
    const now = Date.now()
    const startedAt = new Date(now - 600_000).toISOString()
    const endedAt = new Date(now).toISOString()
    const made = await call(base, 'POST', '/api/v1/practice-sessions', cookie, { seconds: 600, startedAt, endedAt, source: 'timer' }, 'prog-today-1')
    assert.equal(made.status, 201)

    const progress = await (await call(base, 'GET', '/api/v1/progress', cookie)).json()
    assert.equal(progress.timezone, 'Asia/Shanghai')
    assert.equal(progress.today, localDateInZone('Asia/Shanghai', now))
    assert.ok(progress.todaySeconds >= 600, `todaySeconds 应包含刚保存的 600 秒,实际 ${progress.todaySeconds}`)

    // 改时区到 UTC-4/UTC-5:同一瞬间可能落入不同的本地日期,today 字段随之变化
    // (用 America/New_York——本运行时 tzdata 不含 America/* 别名区,如 America/Honolulu)
    await call(base, 'PATCH', '/api/v1/me/learner-profile', cookie, { timezone: 'America/New_York' })
    const shifted = await (await call(base, 'GET', '/api/v1/progress', cookie)).json()
    assert.equal(shifted.timezone, 'America/New_York')
    assert.equal(shifted.today, localDateInZone('America/New_York', now))
  } finally {
    server.close()
  }
})

test('/progress changing profile timezone reassigns display seconds without changing historical rows', async (t) => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'profile-date-read-model')
    t.mock.method(Date, 'now', () => Date.parse('2026-10-18T17:00:00.000Z'))
    const saved = await call(base, 'POST', '/api/v1/practice-sessions', cookie, {
      startedAt: '2026-10-18T16:58:00.000Z', endedAt: '2026-10-18T16:59:00.000Z', seconds: 60,
      timezone: 'Asia/Shanghai', source: 'timer',
    }, 'profile-date-practice')
    assert.equal(saved.status, 201)
    const historicalRows = db.prepare('SELECT * FROM practice_sessions WHERE user_id = ? ORDER BY id').all(userId)
    const historicalList = await (await call(base, 'GET', '/api/v1/practice-sessions', cookie)).json()
    const before = await (await call(base, 'GET', '/api/v1/progress', cookie)).json()
    assert.deepEqual([before.today, before.todaySeconds, before.weekSeconds, before.totalSeconds], ['2026-10-19', 60, 60, 60])

    const changed = await call(base, 'PATCH', '/api/v1/me/learner-profile', cookie, { timezone: 'UTC' })
    assert.equal(changed.status, 200)
    const after = await (await call(base, 'GET', '/api/v1/progress', cookie)).json()
    assert.deepEqual([after.timezone, after.today, after.todaySeconds, after.weekSeconds, after.totalSeconds], ['UTC', '2026-10-18', 60, 60, 60])
    const listAfter = await (await call(base, 'GET', '/api/v1/practice-sessions', cookie)).json()
    assert.deepEqual(listAfter.sessions, historicalList.sessions, 'history keeps its saved Shanghai date after changing profile timezone')
    assert.equal(listAfter.sessions[0].date, '2026-10-19')
    assert.deepEqual(db.prepare('SELECT * FROM practice_sessions WHERE user_id = ? ORDER BY id').all(userId), historicalRows)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  }
})

test('/progress splits saved seconds at current-zone midnight and Monday without inventing elapsed activity', async (t) => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'profile-midnight-estimate')
    let now = Date.parse('2026-10-19T00:02:00.000Z')
    t.mock.method(Date, 'now', () => now)
    const saved = await call(base, 'POST', '/api/v1/practice-sessions', cookie, {
      startedAt: '2026-10-18T23:59:59.400Z', endedAt: '2026-10-19T00:00:01.400Z', seconds: 2,
      timezone: 'Asia/Shanghai', source: 'timer',
    }, 'profile-midnight-practice')
    assert.equal(saved.status, 201)
    assert.equal((await saved.json()).sessions.length, 1, 'the historical Shanghai row does not cross midnight')
    // A legacy accounting window has only 60 saved seconds across 120 wall-clock seconds.
    db.prepare(`INSERT INTO practice_sessions(id, user_id, started_at, ended_at, seconds, source, timezone, created_at)
      VALUES(?, ?, ?, ?, ?, 'legacy', 'Asia/Shanghai', ?)`)
      .run('profile-short-accounting', userId, '2026-10-18T23:59:00.000Z', '2026-10-19T00:01:00.000Z', 60, '2026-10-19T00:01:00.000Z')
    const historicalRows = db.prepare('SELECT * FROM practice_sessions WHERE user_id = ? ORDER BY id').all(userId)
    assert.equal((await call(base, 'PATCH', '/api/v1/me/learner-profile', cookie, { timezone: 'UTC' })).status, 200)
    const monday = await (await call(base, 'GET', '/api/v1/progress', cookie)).json()
    assert.deepEqual([monday.today, monday.todaySeconds, monday.weekSeconds, monday.totalSeconds], ['2026-10-19', 31, 31, 62])
    now = Date.parse('2026-10-18T23:59:59.900Z')
    const sunday = await (await call(base, 'GET', '/api/v1/progress', cookie)).json()
    assert.deepEqual([sunday.today, sunday.todaySeconds, sunday.weekSeconds, sunday.totalSeconds], ['2026-10-18', 31, 31, 62])
    assert.equal(sunday.todaySeconds + monday.todaySeconds, monday.totalSeconds, 'cumulative rounding preserves saved seconds across dates')
    now = Date.parse('2026-10-19T00:02:00.000Z')
    assert.equal((await call(base, 'PATCH', '/api/v1/me/learner-profile', cookie, { timezone: 'Asia/Shanghai' })).status, 200)
    const shanghai = await (await call(base, 'GET', '/api/v1/progress', cookie)).json()
    assert.deepEqual([shanghai.todaySeconds, shanghai.weekSeconds, shanghai.totalSeconds], [62, 62, 62])
    assert.deepEqual(db.prepare('SELECT * FROM practice_sessions WHERE user_id = ? ORDER BY id').all(userId), historicalRows)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  }
})

test('/progress legacy rows use a known timestamp or remain total-only, with corrupt spans bounded and users isolated', async (t) => {
  const { db, server, base } = await startServer()
  try {
    const learner = await loginStudent(db, base, 'profile-legacy-estimate')
    const other = await loginStudent(db, base, 'profile-legacy-other')
    t.mock.method(Date, 'now', () => Date.parse('2026-10-18T17:00:00.000Z'))
    assert.equal((await call(base, 'PATCH', '/api/v1/me/learner-profile', learner.cookie, { timezone: 'UTC' })).status, 200)
    const insert = db.prepare(`INSERT INTO practice_sessions(id, user_id, started_at, ended_at, seconds, source, timezone, created_at)
      VALUES(?, ?, ?, ?, ?, 'legacy', 'Asia/Shanghai', ?)`)
    for (const [id, start, end, seconds, created] of [
      ['start-only', '2026-10-18T16:59:00.000Z', '', 10, null],
      ['end-only', '', '2026-10-18T16:58:00.000Z', 20, null],
      ['created-only', '', '', 30, '2026-10-18T16:57:00.000Z'],
      ['no-time', '', '', 40, null],
      ['reversed', '2026-10-18T16:56:00.000Z', '2026-10-18T16:55:00.000Z', 50, null],
      ['unbounded-span', '2026-10-18T16:54:00.000Z', '9999-12-31T23:59:59.000Z', 60, null],
      ['old', '2026-10-01T01:00:00.000Z', '2026-10-01T01:01:10.000Z', 70, '2026-10-01T01:01:10.000Z'],
    ]) insert.run(id, learner.userId, start, end, seconds, created)
    insert.run('other-current', other.userId, '2026-10-18T16:58:00.000Z', '2026-10-18T16:59:30.000Z', 90, null)
    const historicalRows = db.prepare('SELECT * FROM practice_sessions ORDER BY id').all()
    const progress = await (await call(base, 'GET', '/api/v1/progress', learner.cookie)).json()
    assert.deepEqual([progress.todaySeconds, progress.weekSeconds, progress.totalSeconds], [170, 170, 280])
    const otherProgress = await (await call(base, 'GET', '/api/v1/progress', other.cookie)).json()
    assert.deepEqual([otherProgress.todaySeconds, otherProgress.weekSeconds, otherProgress.totalSeconds], [90, 90, 90])
    assert.deepEqual(db.prepare('SELECT * FROM practice_sessions ORDER BY id').all(), historicalRows)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  }
})

test('GET /practice-sessions 返回带本地日期的最近会话且用户隔离', async () => {
  const { db, server, base } = await startServer()
  try {
    const a = await loginStudent(db, base, 'userA')
    const b = await loginStudent(db, base, 'userB')
    const now = Date.now()
    await call(base, 'POST', '/api/v1/practice-sessions', a.cookie, {
      seconds: 300, startedAt: new Date(now - 300_000).toISOString(), endedAt: new Date(now).toISOString(),
    }, 'list-a-1')

    const listA = await (await call(base, 'GET', '/api/v1/practice-sessions', a.cookie)).json()
    assert.equal(listA.sessions.length, 1)
    assert.equal(listA.sessions[0].seconds, 300)
    assert.equal(listA.sessions[0].date, localDateInZone('Asia/Shanghai', now))

    const listB = await (await call(base, 'GET', '/api/v1/practice-sessions', b.cookie)).json()
    assert.equal(listB.sessions.length, 0, 'B 看不到 A 的会话')
  } finally {
    server.close()
  }
})
