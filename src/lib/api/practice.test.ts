/**
 * practice.ts 类型化客户端的契约测试:
 * 路径/方法/请求体形状,以及显式 idempotencyKey 透传(与 outbox 复用同一键的前提)。
 */

import { describe, expect, it } from 'vitest'

import {
  createCheckin,
  createPracticeSession,
  createScore,
  deleteScore,
  fetchDailyChest,
  fetchPointLedger,
  fetchPracticeProgress,
  listPracticeSessions,
  listPracticeCompletions,
  getScore,
  listCheckins,
  listScores,
  openDailyChest,
  patchScore,
  selectScore,
} from './practice'

type Captured = { url: string; method: string; headers: Record<string, string>; body: unknown }

function capturingFetch(payload: unknown, status = 200) {
  const calls: Captured[] = []
  const fetchImpl = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    calls.push({
      url: String(input),
      method: (init?.method ?? 'GET').toUpperCase(),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) : undefined,
    })
    return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
  }
  return { calls, fetchImpl: fetchImpl as typeof fetch }
}

describe('practice api client', () => {
  it('GET /progress 返回类型化进度', async () => {
    const { calls, fetchImpl } = capturingFetch({ points: 88, streak: 4, totalSeconds: 3600, todaySeconds: 900, weekSeconds: 600, timezone: 'UTC', today: '2026-09-14', checkinDates: ['2026-09-14'] })
    const progress = await fetchPracticeProgress({ fetchImpl })
    expect(calls[0]).toMatchObject({ url: '/api/v1/progress', method: 'GET' })
    expect(calls[0].headers['idempotency-key']).toBeUndefined() // GET 不带幂等键
    expect(progress).toMatchObject({ points: 88, streak: 4, totalSeconds: 3600, todaySeconds: 900, weekSeconds: 600, timezone: 'UTC', today: '2026-09-14', checkinDates: ['2026-09-14'] })
  })

  it('GET /practice-sessions 保留服务端按档案时区拆分的会话', async () => {
    const payload = { sessions: [{ id: 's1', scoreId: null, startedAt: '2026-09-14T00:00:00.000Z', endedAt: '2026-09-14T00:10:00.000Z', seconds: 600, source: 'timer', date: '2026-09-14' }], timezone: 'UTC' }
    const { calls, fetchImpl } = capturingFetch(payload)
    expect(await listPracticeSessions({ fetchImpl })).toEqual(payload)
    expect(calls[0]).toMatchObject({ url: '/api/v1/practice-sessions', method: 'GET' })
  })

  it('POST /checkins 携带请求体并透传显式幂等键', async () => {
    const { calls, fetchImpl } = capturingFetch({ checkin: { date: '2026-09-14', source: 'timer', minutes: 30 }, streak: 1, awarded: [], points: 20, chest: null }, 201)
    const result = await createCheckin({ date: '2026-09-14', source: 'timer', minutes: 30 }, { idempotencyKey: 'fixed-key-1', fetchImpl })
    expect(calls[0]).toMatchObject({ url: '/api/v1/checkins', method: 'POST', body: { date: '2026-09-14', source: 'timer', minutes: 30 } })
    expect(calls[0].headers['idempotency-key']).toBe('fixed-key-1')
    expect(result.points).toBe(20)
  })

  it('POST /practice-sessions 缺省 scoreId/timezone 时不发送多余字段', async () => {
    const { calls, fetchImpl } = capturingFetch({ sessions: [], timezone: 'Asia/Shanghai' }, 201)
    await createPracticeSession({ seconds: 600, source: 'timer' }, { fetchImpl })
    expect(calls[0].body).toEqual({ seconds: 600, source: 'timer' })
  })

  it('练习保存与打卡透传同一个原始完成引用', async () => {
    const practice = capturingFetch({ sessions: [], timezone: 'UTC' }, 201)
    await createPracticeSession({ seconds: 60, completionId: 'original-session' }, { fetchImpl: practice.fetchImpl })
    expect(practice.calls[0].body).toMatchObject({ completionId: 'original-session' })
    const checkin = capturingFetch({ points: 20, chest: null,
      dailyKnowledgeCardQualification: { status: 'pending', code: 'DAILY_CARD_COMPLETION_PENDING' } }, 201)
    const result = await createCheckin({ date: '2026-09-14', completionId: 'original-session' }, { fetchImpl: checkin.fetchImpl })
    expect(checkin.calls[0].body).toMatchObject({ completionId: 'original-session' })
    expect(result.dailyKnowledgeCardQualification?.status).toBe('pending')
  })

  it('GET /checkins 与 GET /point-ledger 解包列表', async () => {
    const checkins = capturingFetch({ checkins: [{ date: '2026-09-14', source: 'timer', minutes: 30 }] })
    expect(await listCheckins({ fetchImpl: checkins.fetchImpl })).toHaveLength(1)
    const ledger = capturingFetch({ entries: [{ type: 'checkin', amount: 20, referenceId: 'checkin:2026-09-14', createdAt: 'x' }] })
    expect(await fetchPointLedger({ fetchImpl: ledger.fetchImpl })).toHaveLength(1)
  })

  it('曲谱 CRUD 走 /scores 契约路径', async () => {
    const row = { id: 'srv-1', title: '欢乐颂', scoreKey: 'k', sourcePath: 'a.png', version: 1, isCurrent: true, createdAt: 'c', updatedAt: 'u', techniqueCandidates: ['single-note'] }
    const list = capturingFetch({ scores: [row] })
    expect(await listScores({ fetchImpl: list.fetchImpl })).toEqual([row])

    const created = capturingFetch({ score: row }, 201)
    await createScore({ title: '欢乐颂', scoreKey: 'k', sourcePath: 'a.png', draft: null, makeCurrent: true }, { idempotencyKey: 'mk-2', fetchImpl: created.fetchImpl })
    expect(created.calls[0]).toMatchObject({ url: '/api/v1/scores', method: 'POST', body: { title: '欢乐颂', scoreKey: 'k', sourcePath: 'a.png', draft: null, makeCurrent: true } })
    expect(created.calls[0].headers['idempotency-key']).toBe('mk-2')

    const got = capturingFetch({ score: { ...row, draft: { events: [] } } })
    expect((await getScore('srv-1', { fetchImpl: got.fetchImpl })).draft).toEqual({ events: [] })
    expect(got.calls[0].url).toBe('/api/v1/scores/srv-1')

    const selected = capturingFetch({ score: row })
    await selectScore('srv-1', { fetchImpl: selected.fetchImpl })
    expect(selected.calls[0]).toMatchObject({ url: '/api/v1/scores/srv-1/select', method: 'POST' })

    const patched = capturingFetch({ score: row })
    await patchScore('srv-1', { title: '新名字' }, { fetchImpl: patched.fetchImpl })
    expect(patched.calls[0]).toMatchObject({ url: '/api/v1/scores/srv-1', method: 'PATCH', body: { title: '新名字' } })

    const removed = capturingFetch({ ok: true })
    await deleteScore('srv-1', { fetchImpl: removed.fetchImpl })
    expect(removed.calls[0]).toMatchObject({ url: '/api/v1/scores/srv-1', method: 'DELETE' })
  })

  it('每日宝箱契约:GET /chests/daily 与 POST /chests/daily/open', async () => {
    const state = capturingFetch({ date: '2026-09-14', today: null, pending: null })
    expect(await fetchDailyChest({ fetchImpl: state.fetchImpl })).toMatchObject({ date: '2026-09-14' })
    const opened = capturingFetch({ date: '2026-09-14', reward: { kind: 'points', name: '星星积分', amount: 15 }, openedAt: 'x', points: 35 }, 201)
    const result = await openDailyChest('2026-09-14', { idempotencyKey: 'chest-1', fetchImpl: opened.fetchImpl })
    expect(opened.calls[0]).toMatchObject({ url: '/api/v1/chests/daily/open', method: 'POST', body: { date: '2026-09-14' } })
    expect(opened.calls[0].headers['idempotency-key']).toBe('chest-1')
    expect(result.reward.amount).toBe(15)
  })

  it('v2练习发送独立活动快照并保留服务端冻结身份和双日期', async () => {
    const activity = { version: 1 as const, status: 'complete' as const, segments: [{ startedAt: '2026-10-18T16:58:00.000Z', endedAt: '2026-10-18T16:59:00.000Z' }] }
    const response = { sessions: [], timezone: 'UTC', contractVersion: 2, eventId: 'event', canonicalCompletionId: 'canonical', refs: ['event'], sessionIds: ['row'], rewardDate: '2026-10-18', rewardTimezone: 'UTC', cardDate: '2026-10-19', cardTimezone: 'Asia/Shanghai', activityStatus: 'complete', activity }
    const { calls, fetchImpl } = capturingFetch(response, 201)
    expect(await createPracticeSession({ contractVersion: 2, completionId: 'event', seconds: 60, activity }, { idempotencyKey: 'timer-v2:event', fetchImpl })).toEqual(response)
    expect(calls[0].body).toEqual({ contractVersion: 2, completionId: 'event', seconds: 60, activity, source: 'timer' })
    expect(calls[0].headers['idempotency-key']).toBe('timer-v2:event')
  })

  it('v2打卡只提交完成引用，不伪造客户端奖励日期', async () => {
    const payload = { points: 20, chest: null, rewardDate: '2026-10-18', cardDate: '2026-10-19', linked: true }
    const { calls, fetchImpl } = capturingFetch(payload, 201)
    expect(await createCheckin({ contractVersion: 2, completionId: 'event', minutes: 1 }, { idempotencyKey: 'checkin-v2:event', fetchImpl })).toEqual(payload)
    expect(calls[0].body).toEqual({ contractVersion: 2, completionId: 'event', source: 'timer', minutes: 1 })
    expect(calls[0].headers['idempotency-key']).toBe('checkin-v2:event')
  })

  it('事件窗口保留opaque游标与分页覆盖信息，失败不伪造空窗口', async () => {
    const window = { from: '2026-10-18T00:00:00.000Z', to: '2026-10-19T00:00:00.000Z' }
    const payload = { completions: [], nextCursor: 'opaque/+==', window, hasMore: true }
    const { calls, fetchImpl } = capturingFetch(payload)
    expect(await listPracticeCompletions({ ...window, cursor: 'opaque/+==', limit: 50 }, { fetchImpl })).toEqual(payload)
    const url = new URL(calls[0].url, 'https://example.test')
    expect(url.pathname).toBe('/api/v1/practice-completions')
    expect(Object.fromEntries(url.searchParams)).toEqual({ ...window, cursor: 'opaque/+==', limit: '50' })
    const unsupported = capturingFetch({ error: 'unsupported' }, 404)
    await expect(listPracticeCompletions(window, { fetchImpl: unsupported.fetchImpl })).rejects.toMatchObject({ status: 404 })
  })
})
