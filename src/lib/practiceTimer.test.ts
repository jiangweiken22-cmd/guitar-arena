/**
 * P4 练习计时状态机单测(假时钟注入 now,不依赖真实时间流逝):
 * 全状态转换 / 刷新·锁屏·切后台恢复 / 旧格式迁移 / 防重复计时 / 防同时多会话 /
 * 切换曲谱前保存 / 多曲谱当日累计 / 短练保存 / 跨午夜参数与拆分 / 断网排队与固定幂等键 /
 * 保存失败不清零(keepOnFailure)。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const databaseMock = vi.hoisted(() => ({ putRecord: vi.fn(), realPutRecord: undefined as unknown as typeof import('./db').putRecord }))

vi.mock('./db', async (importOriginal) => {
  const actual = await importOriginal<typeof import('./db')>()
  databaseMock.realPutRecord = actual.putRecord
  return { ...actual, putRecord: databaseMock.putRecord }
})

import {
  discardPracticeSession,
  endPracticeSession,
  listPracticeSessions,
  loadPracticeSession,
  pausePracticeSession,
  practiceSessionStorageKey,
  resumePracticeSession,
  sessionElapsedSeconds,
  startPracticeSession,
  unsavedElapsedSeconds,
  type EndedPracticeSession,
} from './practiceTimer'
import { clearLocalData } from './db'
import { enqueueMutation, listOutboxEntries, flushOutbox } from './api/outbox'
import { API_BASE } from './api/client'
import { createMockPracticeServer } from '../test/mockPracticeServer'
import { mockApiFetch } from '../test/mockAuth'

const T0 = Date.parse('2026-10-20T08:00:00.000Z')

function makeClock(start = T0) {
  let current = start
  vi.setSystemTime(current)
  return {
    now: () => current,
    advance(ms: number) { current += ms; vi.setSystemTime(current) },
  }
}

describe('P4 练习计时状态机', () => {
  beforeEach(async () => {
    // The injected timer and mock server share one wall clock; real async timers stay active.
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(T0)
    await clearLocalData()
    window.localStorage.clear()
    window.localStorage.setItem('tingxian-active-account', 'ken')
    databaseMock.putRecord.mockReset()
    databaseMock.putRecord.mockImplementation((...args: Parameters<typeof databaseMock.realPutRecord>) => databaseMock.realPutRecord(...args))
  })

  afterEach(() => vi.useRealTimers())

  it('开始→暂停→继续→保存并结束:全状态转换与持久化', async () => {
    const clock = makeClock()
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)

    const { session } = startPracticeSession('ken', 'score-a', { now: clock.now })
    expect(session.running).toBe(true)
    expect(session.paused).toBe(false)
    expect(session.saved).toBe(false)
    expect(session.elapsedSeconds).toBe(0)

    clock.advance(65_000)
    const paused = pausePracticeSession('ken', 'score-a', { now: clock.now })
    expect(paused?.running).toBe(false)
    expect(paused?.paused).toBe(true)
    expect(paused?.elapsedSeconds).toBe(65)

    const resumed = resumePracticeSession('ken', 'score-a', { now: clock.now })
    expect(resumed?.running).toBe(true)
    expect(resumed?.paused).toBe(false)
    clock.advance(35_000)
    expect(sessionElapsedSeconds(loadPracticeSession('ken', 'score-a', { now: clock.now })!, clock.now())).toBe(100)

    const ended = await endPracticeSession('ken', 'score-a', { now: clock.now }, { timezone: 'Asia/Shanghai' })
    expect(ended?.seconds).toBe(100)
    expect(ended?.syncResult).toBe('sent')
    expect(loadPracticeSession('ken', 'score-a', { now: clock.now })).toBeNull()
    // 服务端收到一条会话,幂等键固定为 timer-v2:<sessionId>
    expect(server.state.sessions).toHaveLength(1)
    expect(server.state.sessions[0].seconds).toBe(100)
    const call = server.calls.find((entry) => entry.path === `${API_BASE}/practice-sessions`)
    expect(call?.idempotencyKey).toBe(`timer-v2:${session.sessionId}`)
    expect(call?.body.completionId).toBe(session.sessionId)
    expect(call?.body.completionTimeSource).toBe('original')
  })

  it('防重复计时:运行中重复开始返回同一会话,不累加第二份', async () => {
    const clock = makeClock()
    const first = startPracticeSession('ken', 'score-a', { now: clock.now })
    clock.advance(10_000)
    const second = startPracticeSession('ken', 'score-a', { now: clock.now })
    expect(second.session.sessionId).toBe(first.session.sessionId)
    expect(second.pausedOthers).toHaveLength(0)
    clock.advance(10_000)
    // 只有一个会话在走,20 秒就是 20 秒
    expect(sessionElapsedSeconds(loadPracticeSession('ken', 'score-a', { now: clock.now })!, clock.now())).toBe(20)
    expect(listPracticeSessions('ken', { now: clock.now })).toHaveLength(1)
  })

  it('刷新/锁屏/切后台恢复:按 startedAt+累计秒重建,不靠定时器精度', () => {
    const clock = makeClock()
    startPracticeSession('ken', 'score-a', { now: clock.now })
    clock.advance(40_000)
    pausePracticeSession('ken', 'score-a', { now: clock.now })
    resumePracticeSession('ken', 'score-a', { now: clock.now })
    // 模拟锁屏一小时:时钟大步前进,期间没有任何 tick
    clock.advance(3_600_000)
    const restored = loadPracticeSession('ken', 'score-a', { now: clock.now })
    expect(restored?.running).toBe(true)
    expect(sessionElapsedSeconds(restored!, clock.now())).toBe(40 + 3600)
    // 页面刷新 = 全新 deps 实例读同一份持久化记录
    expect(sessionElapsedSeconds(loadPracticeSession('ken', 'score-a', { now: clock.now })!, clock.now())).toBe(3640)
  })

  it('旧版计时记录自动迁移:暂停累计与运行中记录都能恢复', () => {
    const clock = makeClock()
    window.localStorage.setItem(practiceSessionStorageKey('ken', 'score-old'), JSON.stringify({
      startedAt: null, accumulatedMs: 65_000, running: false,
    }))
    const paused = loadPracticeSession('ken', 'score-old', { now: clock.now })
    expect(paused?.paused).toBe(true)
    expect(paused?.elapsedSeconds).toBe(65)
    expect(paused?.sessionId).toBe('legacy:ken:score-old')

    window.localStorage.setItem(practiceSessionStorageKey('ken', 'score-run'), JSON.stringify({
      startedAt: T0 - 5_000, accumulatedMs: 30_000, running: true,
    }))
    const running = loadPracticeSession('ken', 'score-run', { now: clock.now })
    expect(running?.running).toBe(true)
    expect(sessionElapsedSeconds(running!, clock.now())).toBe(35)
  })

  it('防同时多会话:开始新曲谱计时,另一曲谱的运行中会话先暂停且数据不丢', () => {
    const clock = makeClock()
    startPracticeSession('ken', 'score-a', { now: clock.now })
    clock.advance(50_000)
    const { session: b, pausedOthers } = startPracticeSession('ken', 'score-b', { now: clock.now })
    expect(b.running).toBe(true)
    expect(pausedOthers.map((session) => session.scoreKey)).toEqual(['score-a'])
    const a = loadPracticeSession('ken', 'score-a', { now: clock.now })
    expect(a?.running).toBe(false)
    expect(a?.paused).toBe(true)
    expect(a?.elapsedSeconds).toBe(50) // 暂停时落账,不丢时长
    // 同一时间只有一个 running
    expect(listPracticeSessions('ken', { now: clock.now }).filter((session) => session.running)).toHaveLength(1)
  })

  it('切换曲谱前保存:A 曲结束后 B 曲从零开始,多曲谱当日累计', async () => {
    const clock = makeClock()
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)

    startPracticeSession('ken', 'score-a', { now: clock.now })
    clock.advance(300_000) // A 练 5 分钟
    const endA = await endPracticeSession('ken', 'score-a', { now: clock.now })
    expect(endA?.seconds).toBe(300)
    expect(endA?.syncResult).toBe('sent')

    startPracticeSession('ken', 'score-b', { now: clock.now })
    clock.advance(300_000) // B 练 5 分钟
    const endB = await endPracticeSession('ken', 'score-b', { now: clock.now })
    expect(endB?.seconds).toBe(300)

    expect(server.state.sessions.map((row) => row.seconds)).toEqual([300, 300])
    // 两个会话各自独立幂等键
    const keys = server.calls.filter((call) => call.path === `${API_BASE}/practice-sessions`).map((call) => call.idempotencyKey)
    expect(new Set(keys).size).toBe(2)
    // 合计 10 分钟(10 分钟目标的 A+B 累计场景)
    expect(server.state.sessions.reduce((sum, row) => sum + row.seconds, 0)).toBe(600)
  })

  it('短练保存:小于每日目标、已打卡后加练,都照常作为练习会话上送', async () => {
    const clock = makeClock()
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    startPracticeSession('ken', 'score-a', { now: clock.now })
    clock.advance(90_000) // 1 分半,远小于目标
    const ended = await endPracticeSession('ken', 'score-a', { now: clock.now })
    expect(ended?.seconds).toBe(90)
    expect(server.state.sessions[0]?.seconds).toBe(90)
  })

  it('不足 1 秒的会话不上送,直接清除', async () => {
    const clock = makeClock()
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    startPracticeSession('ken', 'score-a', { now: clock.now })
    clock.advance(500)
    const ended = await endPracticeSession('ken', 'score-a', { now: clock.now })
    expect(ended?.syncResult).toBe('skipped')
    expect(server.calls.filter((call) => call.path === `${API_BASE}/practice-sessions`)).toHaveLength(0)
    expect(loadPracticeSession('ken', 'score-a', { now: clock.now })).toBeNull()
  })

  it('跨午夜:23:59 开始、00:01 结束,客户端发送一致的起止/秒数/时区,服务端拆成两天', async () => {
    // 上海时区 2026-10-20 23:59 = UTC 15:59
    const start = Date.parse('2026-10-20T15:59:00.000Z')
    const clock = makeClock(start)
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)

    startPracticeSession('ken', 'score-a', { now: clock.now })
    clock.advance(120_000) // 2 分钟,跨过上海 0 点
    const ended = await endPracticeSession('ken', 'score-a', { now: clock.now }, { timezone: 'Asia/Shanghai' })

    expect(ended?.startedAt).toBe('2026-10-20T15:59:00.000Z')
    expect(ended?.endedAt).toBe('2026-10-20T16:01:00.000Z')
    expect(ended?.seconds).toBe(120)
    // 服务端按上海时区拆成 10-20 与 10-21 两条,秒数守恒
    expect(server.state.sessions).toHaveLength(2)
    expect(server.state.sessions.map((row) => row.date)).toEqual(['2026-10-20', '2026-10-21'])
    expect(server.state.sessions.reduce((sum, row) => sum + row.seconds, 0)).toBe(120)
    const call = server.calls.find((entry) => entry.path === `${API_BASE}/practice-sessions`)
    expect(call?.body.timezone).toBe('Asia/Shanghai')
    expect(call?.body.startedAt).toBe('2026-10-20T15:59:00.000Z')
    expect(call?.body.endedAt).toBe('2026-10-20T16:01:00.000Z')
  })

  it('断网保存:会话排队(syncOutbox)且固定幂等键,恢复后补传不重复计时', async () => {
    const clock = makeClock()
    mockApiFetch(() => Promise.reject(new TypeError('fetch failed')))

    startPracticeSession('ken', 'score-a', { now: clock.now })
    clock.advance(120_000)
    const ended = await endPracticeSession('ken', 'score-a', { now: clock.now })
    expect(ended?.syncResult).toBe('queued')
    // 活动会话已清除(时长在队列里,不丢)
    expect(loadPracticeSession('ken', 'score-a', { now: clock.now })).toBeNull()
    const queued = await listOutboxEntries()
    expect(queued).toHaveLength(1)
    expect(queued[0].idempotencyKey).toBe(`timer-v2:${ended!.sessionId}`)
    expect(queued[0].body).toMatchObject({ completionId: ended!.sessionId, completionTimeSource: 'original',
      startedAt: ended!.startedAt, endedAt: ended!.endedAt })

    // 恢复网络后补传;同键重复提交服务端只执行一次
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const { flushOutbox } = await import('./api/outbox')
    await flushOutbox()
    expect(server.state.sessions).toHaveLength(1)
    expect(server.state.sessions[0].seconds).toBe(120)
    // 再次结束(无会话)为空操作,不会重复上送
    expect(await endPracticeSession('ken', 'score-a', { now: clock.now })).toBeNull()
    expect(server.state.sessions).toHaveLength(1)
  })

  it('多标签:另一标签页可接续同一持久化计时,重复结束不会重复上送', async () => {
    const clock = makeClock()
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)

    // Tab A starts the session. Tab B is a fresh module consumer sharing the
    // same origin localStorage, so it must observe the same session id.
    const first = startPracticeSession('ken', 'score-shared', { now: clock.now })
    clock.advance(45_000)
    const fromSecondTab = loadPracticeSession('ken', 'score-shared', { now: clock.now })
    expect(fromSecondTab?.sessionId).toBe(first.session.sessionId)
    expect(sessionElapsedSeconds(fromSecondTab!, clock.now())).toBe(45)

    const ended = await endPracticeSession('ken', 'score-shared', { now: clock.now })
    expect(ended?.syncResult).toBe('sent')
    // A stale second tab cannot send the same session again after the first
    // tab removed its persisted record; the server still sees one execution.
    expect(await endPracticeSession('ken', 'score-shared', { now: clock.now })).toBeNull()
    expect(server.state.sessions).toHaveLength(1)
    expect(server.state.sessions[0]?.seconds).toBe(45)
  })

  it('多标签离线:一标签页结束后另一标签页刷新仍保留同一离线队列记录', async () => {
    const clock = makeClock()
    mockApiFetch(() => Promise.reject(new TypeError('offline')))

    const first = startPracticeSession('ken', 'score-offline-shared', { now: clock.now })
    clock.advance(90_000)
    const ended = await endPracticeSession('ken', 'score-offline-shared', { now: clock.now })
    expect(ended?.syncResult).toBe('queued')
    const queued = await listOutboxEntries()
    expect(queued).toHaveLength(1)
    expect(queued[0]?.idempotencyKey).toBe(`timer-v2:${first.session.sessionId}`)
    // Simulate a second tab reopening after the first tab's save: the active
    // timer is gone, but the queued mutation remains durable until reconnect.
    expect(loadPracticeSession('ken', 'score-offline-shared', { now: clock.now })).toBeNull()
    expect((await listOutboxEntries()).map((entry) => entry.idempotencyKey)).toEqual([`timer-v2:${first.session.sessionId}`])
  })

  it('旧暂停记录的完成时间推断不会在恢复计时或离线补传时变成原始证据', async () => {
    const clock = makeClock()
    window.localStorage.setItem(practiceSessionStorageKey('ken', 'old-score'), JSON.stringify({
      startedAt: null, accumulatedMs: 120_000, running: false,
    }))
    expect(loadPracticeSession('ken', 'old-score', { now: clock.now })?.completionTimeSource).toBe('inferred')
    resumePracticeSession('ken', 'old-score', { now: clock.now })
    clock.advance(60_000)
    mockApiFetch(() => Promise.reject(new TypeError('offline')))
    const ended = await endPracticeSession('ken', 'old-score', { now: clock.now })
    const [queued] = await listOutboxEntries()
    expect(ended?.syncResult).toBe('queued')
    expect(queued.body).toMatchObject({ completionId: ended?.sessionId, completionTimeSource: 'inferred',
      startedAt: ended?.startedAt, endedAt: ended?.endedAt })
  })

  it('保存链路失败且 keepOnFailure 时,会话恢复为暂停态、时长不清零、可重试', async () => {
    const clock = makeClock()
    mockApiFetch(createMockPracticeServer().handler)
    databaseMock.putRecord.mockRejectedValue(new Error('indexeddb-write-failed'))

    startPracticeSession('ken', 'score-a', { now: clock.now })
    clock.advance(120_000)
    const failed = await endPracticeSession('ken', 'score-a', { now: clock.now }, { keepOnFailure: true })
    expect(failed?.syncResult).toBe('failed')
    const kept = loadPracticeSession('ken', 'score-a', { now: clock.now })
    expect(kept?.paused).toBe(true)
    expect(kept?.saved).toBe(false)
    expect(kept?.elapsedSeconds).toBe(120)

    // 恢复后重试成功,同一会话同一幂等键
    databaseMock.putRecord.mockImplementation((...args: Parameters<typeof databaseMock.realPutRecord>) => databaseMock.realPutRecord(...args))
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const retried = await endPracticeSession('ken', 'score-a', { now: clock.now })
    expect(retried?.syncResult).toBe('sent')
    expect(retried?.sessionId).toBe(failed?.sessionId)
    expect(server.state.sessions).toHaveLength(1)
    expect(server.state.sessions[0].seconds).toBe(120)
  })

  it('保存链路失败即使keepOnFailure为false也保留冻结事件，避免丢失计时', async () => {
    const clock = makeClock()
    databaseMock.putRecord.mockRejectedValue(new Error('indexeddb-write-failed'))
    startPracticeSession('ken', 'score-a', { now: clock.now })
    clock.advance(60_000)
    const ended = await endPracticeSession('ken', 'score-a', { now: clock.now }, { keepOnFailure: false })
    expect(ended?.syncResult).toBe('failed')
    expect(loadPracticeSession('ken', 'score-a', { now: clock.now })).toMatchObject({ paused: true, elapsedSeconds: 60, pendingWrite: { idempotencyKey: `timer-v2:${ended!.sessionId}` } })
  })

  it('重新计时:显式放弃本次计时,不上送不计时长', async () => {
    const clock = makeClock()
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    startPracticeSession('ken', 'score-a', { now: clock.now })
    clock.advance(60_000)
    discardPracticeSession('ken', 'score-a', { now: clock.now })
    expect(loadPracticeSession('ken', 'score-a', { now: clock.now })).toBeNull()
    expect(server.calls.filter((call) => call.path === `${API_BASE}/practice-sessions`)).toHaveLength(0)
  })

  it('未保存时长汇总:多曲谱暂停/运行中会话一并计入(今日分钟数的本地未同步部分)', () => {
    const clock = makeClock()
    startPracticeSession('ken', 'score-a', { now: clock.now })
    clock.advance(60_000)
    pausePracticeSession('ken', 'score-a', { now: clock.now })
    startPracticeSession('ken', 'score-b', { now: clock.now })
    clock.advance(30_000)
    expect(unsavedElapsedSeconds('ken', clock.now(), { now: clock.now })).toBe(90)
    expect(unsavedElapsedSeconds('someone-else', clock.now(), { now: clock.now })).toBe(0)
  })

  it('v2保存真实分离活动、秒数守恒，暂停两天不压缩活动端点', async () => {
    const clock = makeClock()
    mockApiFetch(() => Promise.reject(new TypeError('offline')))
    startPracticeSession('ken', 'paused', { now: clock.now })
    clock.advance(10_900)
    pausePracticeSession('ken', 'paused', { now: clock.now })
    clock.advance(2 * 86_400_000)
    resumePracticeSession('ken', 'paused', { now: clock.now })
    const second = clock.now()
    clock.advance(5_600)
    const ended = (await endPracticeSession('ken', 'paused', { now: clock.now }))!
    const [queued] = await listOutboxEntries()
    expect(ended.seconds).toBe(15)
    expect(ended.activity).toEqual({ version: 1, status: 'complete', segments: [
      { startedAt: new Date(T0).toISOString(), endedAt: new Date(T0 + 10_000).toISOString() },
      { startedAt: new Date(second).toISOString(), endedAt: new Date(second + 5_000).toISOString() },
    ] })
    expect(ended.activity.segments.reduce((n, p) => n + Date.parse(p.endedAt) - Date.parse(p.startedAt), 0)).toBe(ended.seconds * 1000)
    expect(Date.parse(ended.endedAt) - Date.parse(ended.startedAt)).toBe(15_000)
    expect(queued.body).toMatchObject({ contractVersion: 2, activity: ended.activity })
    expect(queued.idempotencyKey).toBe(`timer-v2:${ended.sessionId}`)
  })

  it('推断完成时刻沿用v1，original旧timer续练只partial而不造完整活动', async () => {
    mockApiFetch(() => Promise.reject(new TypeError('offline')))
    const clock = makeClock()
    localStorage.setItem(practiceSessionStorageKey('ken', 'old'), JSON.stringify({ startedAt: null, accumulatedMs: 60_000, running: false }))
    resumePracticeSession('ken', 'old', { now: clock.now })
    clock.advance(10_000)
    const partial = (await endPracticeSession('ken', 'old', { now: clock.now }))!
    expect(partial.sessionId).not.toMatch(/^legacy:/)
    expect(partial).toMatchObject({ contractVersion: 1, activity: { version: 1, status: 'unavailable', segments: [] } })
    expect(partial.goalActiveIntervals).toEqual([{ startedAt: new Date(T0).toISOString(), endedAt: new Date(T0 + 10_000).toISOString() }])
    const inferredWrite = (await listOutboxEntries()).find(x => x.idempotencyKey === `timer:${partial.sessionId}`)!
    expect(inferredWrite.body).not.toHaveProperty('contractVersion')
    expect(inferredWrite.body).not.toHaveProperty('activity')
    localStorage.setItem(practiceSessionStorageKey('ken', 'old-endpoints'), JSON.stringify({ sessionId: 'old-id', userId: 'ken', scoreKey: 'old-endpoints', startedAt: new Date(T0).toISOString(), elapsedSeconds: 10, running: false, paused: true, saved: false, lastActiveAtMs: T0 + 10_000 }))
    const old = (await endPracticeSession('ken', 'old-endpoints', { now: clock.now }))!
    expect(old.activity).toEqual({ version: 1, status: 'unavailable', segments: [] })
    localStorage.setItem(practiceSessionStorageKey('ken', 'partial'), JSON.stringify({ sessionId: 'old-original', userId: 'ken', scoreKey: 'partial', startedAt: new Date(T0).toISOString(), elapsedSeconds: 10, running: false, paused: true, saved: false, lastActiveAtMs: T0 + 10_000 }))
    resumePracticeSession('ken', 'partial', { now: clock.now });clock.advance(5_000)
    const observed = (await endPracticeSession('ken', 'partial', { now: clock.now }))!
    expect(observed).toMatchObject({ contractVersion: 2, seconds: 15, activity: { version: 1, status: 'partial', segments: [{ startedAt: new Date(T0 + 10_000).toISOString(), endedAt: new Date(T0 + 15_000).toISOString() }] } })
  })

  it('已入队旧key/body按原样补传，不附加v2字段或新key', async () => {
    const clock = makeClock()
    const { session } = startPracticeSession('ken', 'old-queue', { now: clock.now })
    clock.advance(10_000)
    pausePracticeSession('ken', 'old-queue', { now: clock.now })
    const body = { completionId: session.sessionId, completionTimeSource: 'original', seconds: 10, startedAt: new Date(T0).toISOString(), endedAt: new Date(clock.now()).toISOString(), source: 'timer', timezone: 'UTC' }
    await enqueueMutation({ path: '/practice-sessions', body, idempotencyKey: `timer:${session.sessionId}` })
    mockApiFetch(() => Promise.reject(new TypeError('offline')))
    const ended = (await endPracticeSession('ken', 'old-queue', { now: clock.now }, { timezone: 'Asia/Shanghai' }))!
    const [entry] = await listOutboxEntries()
    expect(entry.body).toEqual(body)
    expect(entry.idempotencyKey).toBe(`timer:${session.sessionId}`)
    expect(ended).toMatchObject({ contractVersion: 1, mutationId: entry.idempotencyKey, activity: { status: 'unavailable', segments: [] } })
  })

  it('已saved v1不换key重发，非唯一legacy旧队列冲突保留原计时', async () => {
    const clock = makeClock()
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    localStorage.setItem(practiceSessionStorageKey('ken', 'saved'), JSON.stringify({ sessionId: 'already-v1', userId: 'ken', scoreKey: 'saved', startedAt: new Date(T0).toISOString(), elapsedSeconds: 10, saved: true, running: false, paused: false }))
    expect(await endPracticeSession('ken', 'saved', { now: clock.now })).toBeNull()
    expect(server.calls).toHaveLength(0)
    localStorage.setItem(practiceSessionStorageKey('ken', 'old'), JSON.stringify({ startedAt: null, accumulatedMs: 60_000, running: false }))
    const body = { seconds: 10, startedAt: new Date(T0 - 10_000).toISOString(), endedAt: new Date(T0).toISOString() }
    await enqueueMutation({ path: '/practice-sessions', body, idempotencyKey: 'timer:legacy:ken:old' })
    const ended = await endPracticeSession('ken', 'old', { now: clock.now })
    expect(ended).toMatchObject({ syncResult: 'failed', errorCode: 'LEGACY_EVENT_ID_AMBIGUOUS' })
    expect(loadPracticeSession('ken', 'old', { now: clock.now })?.elapsedSeconds).toBe(60)
    expect((await listOutboxEntries())[0].body).toEqual(body)
  })

  it('冻结后的刷新重试复用原body，服务端权威日期/refs在onSent前回传', async () => {
    const clock = makeClock()
    const { session } = startPracticeSession('ken', 'retry', { now: clock.now })
    clock.advance(10_000)
    databaseMock.putRecord.mockRejectedValue(new Error('idb unavailable'))
    const failed = (await endPracticeSession('ken', 'retry', { now: clock.now }, { timezone: 'UTC' }))!
    const frozen = loadPracticeSession('ken', 'retry', { now: clock.now })!
    expect(frozen.pendingWrite?.body).toMatchObject({ timezone: 'UTC', seconds: 10 })
    expect(failed.syncResult).toBe('failed')
    // A new play request must not continue a frozen save after refresh.
    expect(startPracticeSession('ken', 'retry', { now: clock.now }).session.running).toBe(false)
    clock.advance(100_000)
    databaseMock.putRecord.mockImplementation((...args: Parameters<typeof databaseMock.realPutRecord>) => databaseMock.realPutRecord(...args))
    const response = { sessions: [], timezone: 'UTC', eventId: session.sessionId, canonicalCompletionId: 'canonical', refs: [session.sessionId], sessionIds: ['row-1'], contractVersion: 2, rewardDate: '2026-10-20', rewardTimezone: 'UTC', cardDate: '2026-10-20', cardTimezone: 'Asia/Shanghai', activityStatus: 'complete' }
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => new Response(JSON.stringify(response), { status: 201 }))
    const onSent = vi.fn((_response: unknown, ended: EndedPracticeSession) => { expect(ended.canonicalCompletionId).toBe('canonical') })
    const ended = (await endPracticeSession('ken', 'retry', { now: clock.now }, { timezone: 'Asia/Shanghai', fetchImpl, onSent }))!
    expect(JSON.parse(fetchImpl.mock.calls[0][1]!.body as string)).toMatchObject(frozen.pendingWrite!.body as object)
    expect(ended).toMatchObject({ canonicalCompletionId: 'canonical', refs: [session.sessionId], sessionIds: ['row-1'], contractVersion: 2, rewardDate: '2026-10-20', rewardTimezone: 'UTC', cardDate: '2026-10-20', cardTimezone: 'Asia/Shanghai', activityStatus: 'complete' })
    expect(ended.seconds).toBe(10)
    expect(onSent).toHaveBeenCalledOnce()
  })

  it('新事件与旧离线事件并存，flush保持旧请求体且按各自固定key发送', async () => {
    const oldBody = { completionId: 'old', seconds: 10, source: 'timer' }
    await enqueueMutation({ path: '/practice-sessions', body: oldBody, idempotencyKey: 'timer:old' })
    mockApiFetch(() => Promise.reject(new TypeError('offline')))
    const clock = makeClock()
    startPracticeSession('ken', 'new', { now: clock.now });clock.advance(10_000)
    await endPracticeSession('ken', 'new', { now: clock.now })
    const server = createMockPracticeServer();mockApiFetch(server.handler)
    await flushOutbox()
    const calls = server.calls.filter(x => x.path.endsWith('/practice-sessions'))
    expect(calls.find(x => x.idempotencyKey === 'timer:old')?.body).toMatchObject(oldBody)
    expect(calls.find(x => x.idempotencyKey.startsWith('timer-v2:'))?.body).toMatchObject({ contractVersion: 2, activity: { status: 'complete' } })
  })

  it('账号切换后不把另一个账号的timer写入当前账号outbox', async () => {
    const clock = makeClock()
    startPracticeSession('ken', 'score', { now: clock.now });clock.advance(10_000)
    localStorage.setItem('tingxian-active-account', 'other')
    const ended = await endPracticeSession('ken', 'score', { now: clock.now })
    expect(ended).toMatchObject({ syncResult: 'failed', errorCode: 'PRACTICE_TIMER_ACCOUNT_CHANGED' })
    expect(await listOutboxEntries()).toEqual([])
    expect(loadPracticeSession('ken', 'score', { now: clock.now })).toMatchObject({ elapsedSeconds: 10, paused: true })
  })

  it('非唯一legacy即使同秒数也不能靠推断结束时间认定为已入队事件', async () => {
    const clock = makeClock()
    localStorage.setItem(practiceSessionStorageKey('ken', 'legacy'), JSON.stringify({ startedAt: null, accumulatedMs: 60_000, running: false }))
    const body = { seconds: 60, startedAt: new Date(T0 - 60_000).toISOString(), endedAt: new Date(T0).toISOString() }
    await enqueueMutation({ path: '/practice-sessions', body, idempotencyKey: 'timer:legacy:ken:legacy' })
    const ended = await endPracticeSession('ken', 'legacy', { now: clock.now })
    expect(ended).toMatchObject({ syncResult: 'failed', errorCode: 'LEGACY_EVENT_ID_AMBIGUOUS' })
    expect((await listOutboxEntries())[0].body).toEqual(body)
    expect(loadPracticeSession('ken', 'legacy', { now: clock.now })?.elapsedSeconds).toBe(60)
  })
})
