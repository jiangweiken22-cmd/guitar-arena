import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { setSessionUser } from './auth'
import { clearLocalData, getAllRecords, getAllRecordsAny, putRecord } from '../db'
import {
  backoffDelayMs,
  enqueueMutation,
  flushOutbox,
  listOutboxEntries,
  removeOutboxEntry,
  resumeAfterRelogin,
  retryOutboxEntry,
  syncOrEnqueue,
  syncOrEnqueueWithOutcome,
  type OutboxEntry,
} from './outbox'

const ACTIVE_ACCOUNT_KEY = 'tingxian-active-account'

function jsonResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function requestKey(init?: RequestInit): string {
  return String((init?.headers as Record<string, string>)['idempotency-key'])
}

describe('离线补传队列(P11)', () => {
  beforeEach(async () => {
    await clearLocalData()
    localStorage.setItem(ACTIVE_ACCOUNT_KEY, 'user-a')
  })

  afterEach(() => localStorage.removeItem(ACTIVE_ACCOUNT_KEY))

  it('统一幂等键:直发(失败入队)与后续重试永远用同一个键', async () => {
    const keys: string[] = []
    const offlineFetch: typeof fetch = async (_input, init) => {
      keys.push(requestKey(init))
      throw new TypeError('Failed to fetch')
    }
    const result = await syncOrEnqueue(
      { path: '/checkins', body: { date: '2026-09-13', source: 'timer', minutes: 30 } },
      { fetchImpl: offlineFetch },
    )
    expect(result).toBe('queued')
    expect(keys).toHaveLength(1)

    const onlineFetch: typeof fetch = async (_input, init) => {
      keys.push(requestKey(init))
      return jsonResponse(201, { ok: true })
    }
    const summary = await flushOutbox({ fetchImpl: onlineFetch })
    expect(summary.sent).toBe(1)
    expect(keys).toHaveLength(2)
    expect(keys[1]).toBe(keys[0])
    expect(await getAllRecords<OutboxEntry>('syncOutbox')).toHaveLength(0)
  })

  it('响应丢失后用同一键安全重放:服务端只执行一次,重放返回首次响应', async () => {
    // 模拟服务端 runIdempotent:键 → 首次响应;executions 记录真实执行次数
    const firstResponses = new Map<string, unknown>()
    let executions = 0
    const serverFetch: typeof fetch = async (_input, init) => {
      const key = requestKey(init)
      const seen = firstResponses.get(key)
      if (seen) return jsonResponse(201, { ...(seen as object), replayed: true })
      executions += 1
      const response = { ok: true, execution: executions }
      firstResponses.set(key, response)
      if (executions === 1) throw new TypeError('response lost') // 请求已执行,但响应丢失
      return jsonResponse(201, response)
    }

    const result = await syncOrEnqueue(
      { path: '/checkins', body: { date: '2026-09-13', minutes: 30 } },
      { fetchImpl: serverFetch },
    )
    expect(result).toBe('queued') // 响应丢失 → 记录保留

    const summary = await flushOutbox({ fetchImpl: serverFetch })
    expect(summary.sent).toBe(1)
    expect(executions).toBe(1) // 服务端只执行了一次
    expect(firstResponses.size).toBe(1) // 两次请求携带同一个键
    expect(await getAllRecords<OutboxEntry>('syncOutbox')).toHaveLength(0)
  })

  it('401:不删除记录、标记 needs-relogin 并暂停;重新登录恢复后继续补传', async () => {
    await enqueueMutation({ path: '/checkins', body: { date: '2026-09-13' } })
    await enqueueMutation({ path: '/checkins', body: { date: '2026-09-14' } })

    const unauthorizedFetch: typeof fetch = async () => jsonResponse(401, { error: '未登录' })
    const first = await flushOutbox({ fetchImpl: unauthorizedFetch })
    expect(first.sent).toBe(0)
    expect(first.paused).toBe(2) // 401:整个 userId 组一起暂停

    const entries = await listOutboxEntries()
    expect(entries).toHaveLength(2) // 不删除
    expect(entries.every((entry) => entry.status === 'needs-relogin')).toBe(true)

    // 未恢复登录前:暂停的整组不会被重放(fetch 根本不被调用)
    let calls = 0
    const countingFetch: typeof fetch = async () => { calls += 1; return jsonResponse(201, { ok: true }) }
    const skipped = await flushOutbox({ fetchImpl: countingFetch })
    expect(skipped.sent).toBe(0)
    expect(calls).toBe(0)

    // 重新登录恢复后继续
    expect(await resumeAfterRelogin()).toBe(2)
    const resumed = await flushOutbox({ fetchImpl: countingFetch })
    expect(resumed.sent).toBe(2)
    expect(await getAllRecords<OutboxEntry>('syncOutbox')).toHaveLength(0)
  })

  it('403:保留记录并标记 permission-denied,显式重试后仍可补传', async () => {
    await enqueueMutation({ path: '/checkins', body: { date: '2026-09-13' } })
    const forbiddenFetch: typeof fetch = async () => jsonResponse(403, { error: '没有权限' })
    const summary = await flushOutbox({ fetchImpl: forbiddenFetch })
    expect(summary.kept).toBe(1)

    const entries = await listOutboxEntries()
    expect(entries).toHaveLength(1)
    expect(entries[0].status).toBe('permission-denied')
    expect(entries[0].lastError).toBe('没有权限')

    // 粘性状态:不被自动重放;用户显式重试后恢复 pending
    let calls = 0
    const onlineFetch: typeof fetch = async () => { calls += 1; return jsonResponse(201, { ok: true }) }
    await flushOutbox({ fetchImpl: onlineFetch })
    expect(calls).toBe(0)

    expect(await retryOutboxEntry(entries[0].id)).toBe(true)
    const retried = await flushOutbox({ fetchImpl: onlineFetch })
    expect(retried.sent).toBe(1)
    expect(await getAllRecords<OutboxEntry>('syncOutbox')).toHaveLength(0)
  })

  it.each(['PRACTICE_COMPLETION_PENDING', 'REWARD_DATE_NOT_OPEN'])('v2 pending %s retries the same body/key after backoff', async (code) => {
    const body = { contractVersion: 2, completionId: 'event', source: 'timer', minutes: 10 }
    const now = new Date('2026-10-18T12:00:00Z')
    await syncOrEnqueue({ path: '/checkins', body, idempotencyKey: 'checkin-v2:event' }, {
      now: () => now, fetchImpl: async () => jsonResponse(409, { code, retryable: true, error: 'pending' }),
    })
    const [queued] = await listOutboxEntries()
    expect(queued.status).toBe('pending')
    expect(queued.body).toEqual(body)
    let seenKey = ''
    const summary = await flushOutbox({ now: () => new Date(now.getTime() + 2000), fetchImpl: async (_input, init) => {
      seenKey = requestKey(init); expect(JSON.parse(String(init?.body))).toEqual(body)
      return jsonResponse(201, { points: 20 })
    } })
    expect(summary.sent).toBe(1); expect(seenKey).toBe('checkin-v2:event')
    expect(await listOutboxEntries()).toHaveLength(0)
  })

  it('409:标记 conflict 且可查;只有用户显式操作才能移除冲突记录', async () => {
    await enqueueMutation({ path: '/checkins', body: { date: '2026-09-13' } })
    const conflictFetch: typeof fetch = async () => jsonResponse(409, { error: '与服务端数据冲突' })
    const summary = await flushOutbox({ fetchImpl: conflictFetch })
    expect(summary.kept).toBe(1)
    expect(summary.dropped).toBe(0)

    const conflicts = (await listOutboxEntries()).filter((entry) => entry.status === 'conflict')
    expect(conflicts).toHaveLength(1) // 冲突对 UI 可见
    expect(conflicts[0].lastError).toBe('与服务端数据冲突')

    // 不会被自动重放或丢弃
    let calls = 0
    const anyFetch: typeof fetch = async () => { calls += 1; return jsonResponse(201, { ok: true }) }
    const again = await flushOutbox({ fetchImpl: anyFetch })
    expect(calls).toBe(0)
    expect(again.dropped).toBe(0)
    expect(await getAllRecords<OutboxEntry>('syncOutbox')).toHaveLength(1)

    // 显式移除(用户放弃本地变更)
    await removeOutboxEntry(conflicts[0].id)
    expect(await getAllRecords<OutboxEntry>('syncOutbox')).toHaveLength(0)
  })

  it('429/5xx:指数退避 1s→2s→4s…封顶 5 分钟,记录始终保留', async () => {
    let nowMs = 1_800_000_000_000
    const now = () => new Date(nowMs)
    expect(backoffDelayMs(1)).toBe(1_000)
    expect(backoffDelayMs(2)).toBe(2_000)
    expect(backoffDelayMs(3)).toBe(4_000)
    expect(backoffDelayMs(20)).toBe(300_000) // 封顶

    await enqueueMutation({ path: '/checkins', body: { date: '2026-09-13' } }, now)
    let calls = 0
    const failingFetch: typeof fetch = async () => { calls += 1; return jsonResponse(500, { error: '服务器错误' }) }

    // 第 1 轮:失败,退避 1s
    const round1 = await flushOutbox({ fetchImpl: failingFetch, now })
    expect(round1.kept).toBe(1)
    let entry = (await getAllRecords<OutboxEntry>('syncOutbox'))[0]
    expect(entry.attempts).toBe(1)
    expect(Date.parse(entry.nextRetryAt!) - nowMs).toBe(1_000)

    // 退避未到期:跳过,不再请求
    const early = await flushOutbox({ fetchImpl: failingFetch, now })
    expect(early.deferred).toBe(1)
    expect(calls).toBe(1)

    // 到期后重试:429 同样退避,间隔翻倍为 2s
    nowMs += 1_001
    const rateLimitedFetch: typeof fetch = async () => { calls += 1; return jsonResponse(429, { error: '请求太频繁' }) }
    await flushOutbox({ fetchImpl: rateLimitedFetch, now })
    entry = (await getAllRecords<OutboxEntry>('syncOutbox'))[0]
    expect(entry.attempts).toBe(2)
    expect(Date.parse(entry.nextRetryAt!) - nowMs).toBe(2_000)

    // 再翻倍为 4s
    nowMs += 2_001
    await flushOutbox({ fetchImpl: failingFetch, now })
    entry = (await getAllRecords<OutboxEntry>('syncOutbox'))[0]
    expect(entry.attempts).toBe(3)
    expect(Date.parse(entry.nextRetryAt!) - nowMs).toBe(4_000)

    // 高 attempts 时封顶 5 分钟,且记录永不自动丢弃
    nowMs += 4_001
    await retryOutboxEntry(entry.id) // 重置退避后手动构造高 attempts
    const [fresh] = await getAllRecords<OutboxEntry>('syncOutbox')
    await putRecord('syncOutbox', { ...fresh, attempts: 9 })
    nowMs += 1_000
    await flushOutbox({ fetchImpl: failingFetch, now })
    entry = (await getAllRecords<OutboxEntry>('syncOutbox'))[0]
    expect(entry.attempts).toBe(10)
    expect(Date.parse(entry.nextRetryAt!) - nowMs).toBe(300_000)
    expect(await getAllRecords<OutboxEntry>('syncOutbox')).toHaveLength(1)
  })

  it('切账号不串号:A 的记录不会带 B 的身份发出去', async () => {
    await enqueueMutation({ path: '/checkins', body: { date: '2026-09-13' } })
    await enqueueMutation({ path: '/practice-sessions', body: { date: '2026-09-13', seconds: 600 } })

    // 切到账号 B(会话与活跃命名空间都切换)
    setSessionUser({ id: 'mock-user-b', username: 'user-b', displayName: 'B', roles: ['learner'] })
    localStorage.setItem(ACTIVE_ACCOUNT_KEY, 'user-b')

    let calls = 0
    const onlineFetch: typeof fetch = async () => { calls += 1; return jsonResponse(201, { ok: true }) }
    const summary = await flushOutbox({ fetchImpl: onlineFetch })
    expect(summary.sent).toBe(0)
    expect(summary.deferred).toBe(2)
    expect(calls).toBe(0) // A 的记录一条都没发
    expect(await getAllRecordsAny<OutboxEntry>('syncOutbox')).toHaveLength(2)

    // 切回 A:正常补传
    setSessionUser(null)
    localStorage.setItem(ACTIVE_ACCOUNT_KEY, 'user-a')
    const backToA = await flushOutbox({ fetchImpl: onlineFetch })
    expect(backToA.sent).toBe(2)
    expect(calls).toBe(2)
  })

  it('同账号同一时间只运行一个 flush:并发触发只发一轮', async () => {
    await enqueueMutation({ path: '/checkins', body: { date: '2026-09-13' } })
    let release!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    let calls = 0
    const slowFetch: typeof fetch = async () => {
      calls += 1
      await gate
      return jsonResponse(201, { ok: true })
    }
    const first = flushOutbox({ fetchImpl: slowFetch })
    const second = flushOutbox({ fetchImpl: slowFetch })
    release()
    const [summary1, summary2] = await Promise.all([first, second])
    const summaries = [summary1, summary2]
    expect(summaries.filter((s) => s.locked)).toHaveLength(1) // 一轮被锁拒绝
    expect(summaries.reduce((total, s) => total + s.sent, 0)).toBe(1)
    expect(calls).toBe(1) // 只发了一轮
    expect(await getAllRecords<OutboxEntry>('syncOutbox')).toHaveLength(0)
  })

  it('记录持久化:入队后重新读取仍在,刷新(重开)后可继续补传', async () => {
    const queued = await enqueueMutation({ path: '/checkins', body: { date: '2026-09-13' } })
    // outbox 不持有任何内存态记录:每次 flush 都从 IndexedDB 重读,刷新后记录仍在
    const reread = await getAllRecords<OutboxEntry>('syncOutbox')
    expect(reread).toHaveLength(1)
    expect(reread[0].id).toBe(queued.id)
    expect(reread[0].idempotencyKey).toBe(queued.idempotencyKey)
    expect(reread[0].userId).toBe('user-a')
    expect(reread[0].status).toBe('pending')

    const onlineFetch: typeof fetch = async () => jsonResponse(201, { ok: true })
    const summary = await flushOutbox({ fetchImpl: onlineFetch })
    expect(summary.sent).toBe(1)
  })

  it('断网直发落队,恢复网络后补传;flush 途中仍断网则全部保留', async () => {
    const offlineFetch: typeof fetch = async () => { throw new TypeError('Failed to fetch') }
    const result = await syncOrEnqueue({ path: '/checkins', body: { date: '2026-09-12' } }, { fetchImpl: offlineFetch })
    expect(result).toBe('queued')
    await enqueueMutation({ path: '/checkins', body: { date: '2026-09-13' } })

    const stillOffline = await flushOutbox({ fetchImpl: offlineFetch })
    expect(stillOffline.sent).toBe(0)
    expect(stillOffline.deferred).toBe(2) // 第一条断网停下,第二条不再尝试
    expect(await getAllRecords<OutboxEntry>('syncOutbox')).toHaveLength(2)

    const onlineFetch: typeof fetch = async () => jsonResponse(201, { ok: true })
    const recovered = await flushOutbox({ fetchImpl: onlineFetch })
    expect(recovered.sent).toBe(2)
    expect(await getAllRecords<OutboxEntry>('syncOutbox')).toHaveLength(0)
  })

  it('在线时 syncOrEnqueue 直发成功,队列清空并触发 onSynced', async () => {
    const onlineFetch: typeof fetch = async () => jsonResponse(201, { ok: true })
    const synced: OutboxEntry[][] = []
    const result = await syncOrEnqueue(
      { path: '/practice-sessions', body: { date: '2026-09-13', seconds: 1800 } },
      { fetchImpl: onlineFetch, onSynced: (sent) => { synced.push(sent) } },
    )
    expect(result).toBe('sent')
    expect(synced).toHaveLength(1) // 成功后回调(供调用方重新拉取服务端权威进度)
    expect(synced[0][0].path).toBe('/practice-sessions')
    expect(await getAllRecords<OutboxEntry>('syncOutbox')).toHaveLength(0)
  })

  it('带依赖的打卡先补传练习会话,避免服务端日卡资格竞态', async () => {
    const order: string[] = []
    await enqueueMutation({
      path: '/practice-sessions', body: { seconds: 60 }, idempotencyKey: 'timer:session-1',
    })
    const onlineFetch: typeof fetch = async (input) => {
      order.push(String(input))
      return jsonResponse(201, { ok: true })
    }
    const result = await syncOrEnqueue({
      path: '/checkins', body: { date: '2026-09-13', minutes: 1 }, idempotencyKey: 'checkin:2026-09-13',
      dependsOn: ['timer:session-1'],
    }, { fetchImpl: onlineFetch })
    expect(result).toBe('sent')
    expect(order).toEqual(['/api/v1/practice-sessions', '/api/v1/checkins'])
    expect(await listOutboxEntries()).toHaveLength(0)
  })

  it('旧打卡记录没有显式依赖时,补传仍先发送排队的练习会话', async () => {
    const firstAt = new Date('2026-09-13T10:00:00.000Z')
    const laterAt = new Date('2026-09-13T10:01:00.000Z')
    await enqueueMutation({ path: '/checkins', body: { date: '2026-09-13' } }, () => firstAt)
    await enqueueMutation({ path: '/practice-sessions', body: { seconds: 60 } }, () => laterAt)

    const order: string[] = []
    const onlineFetch: typeof fetch = async (input) => {
      order.push(String(input))
      return jsonResponse(201, { ok: true })
    }
    const summary = await flushOutbox({ fetchImpl: onlineFetch })

    expect(summary.sent).toBe(2)
    expect(order).toEqual(['/api/v1/practice-sessions', '/api/v1/checkins'])
  })

  it('练习会话补传失败时保留打卡,避免打卡先于练习入账', async () => {
    await enqueueMutation({ path: '/checkins', body: { date: '2026-09-13' } })
    await enqueueMutation({ path: '/practice-sessions', body: { seconds: 60 } })

    const order: string[] = []
    const rejectingFetch: typeof fetch = async (input) => {
      order.push(String(input))
      return jsonResponse(String(input).endsWith('/practice-sessions') ? 400 : 201, { ok: true })
    }
    const summary = await flushOutbox({ fetchImpl: rejectingFetch })

    expect(order).toEqual(['/api/v1/practice-sessions'])
    expect(summary.kept).toBe(1)
    expect(summary.deferred).toBe(1)
    expect(await listOutboxEntries()).toHaveLength(2)
  })

  it('400 等其它 4xx:累加 attempts 并退避保留,永不自动丢弃', async () => {
    let nowMs = 1_800_000_000_000
    const now = () => new Date(nowMs)
    await enqueueMutation({ path: '/checkins', body: { date: 'bad-date' } }, now)
    const rejectingFetch: typeof fetch = async () => jsonResponse(400, { error: '日期格式不正确' })
    for (let round = 1; round <= 9; round += 1) {
      const summary = await flushOutbox({ fetchImpl: rejectingFetch, now })
      expect(summary.dropped).toBe(0) // 任何轮次都不丢弃
      nowMs += 300_001 // 跳过退避窗口
    }
    const kept = await getAllRecords<OutboxEntry>('syncOutbox')
    expect(kept).toHaveLength(1)
    expect(kept[0].attempts).toBe(9)
    expect(kept[0].lastError).toBe('日期格式不正确')
  })

  it('旧契约不变:syncOrEnqueue 遇到永久拒绝仍返回 queued 并保留记录', async () => {
    const rejectingFetch: typeof fetch = async () => jsonResponse(409, { error: '积分不足' })
    const result = await syncOrEnqueue(
      { path: '/items/skin-sun/purchase', body: {}, idempotencyKey: 'purchase:skin-sun:2026-10-27' },
      { fetchImpl: rejectingFetch },
    )
    expect(result).toBe('queued')
    const [queued] = await listOutboxEntries()
    expect(queued.status).toBe('conflict') // 既有状态机语义不变
  })

  it.each([
    [400, '请求参数不正确'],
    [403, '没有权限'],
    [404, '没有这件道具'],
    [409, '积分不足'],
    [422, '校验失败'],
  ])('syncOrEnqueueWithOutcome:%i 永久拒绝 → rejected,记录默认保留待调用方清理', async (status, message) => {
    const rejectingFetch: typeof fetch = async () => jsonResponse(status, { error: message })
    const outcome = await syncOrEnqueueWithOutcome(
      { path: '/items/skin-sun/purchase', body: {}, idempotencyKey: `purchase:skin-sun:${status}` },
      { fetchImpl: rejectingFetch },
    )
    expect(outcome.result).toBe('rejected')
    expect(outcome.entry.idempotencyKey).toBe(`purchase:skin-sun:${status}`)
    expect((outcome.error as { message?: string } | undefined)?.message).toBe(message)
    // 默认不替调用方做决定:记录仍在,可由 UI 显式移除或按状态机展示
    expect(await listOutboxEntries()).toHaveLength(1)
  })

  it.each([401, 408, 429, 500, 503])('syncOrEnqueueWithOutcome:%i 仍可补传 → queued 且记录保留', async (status) => {
    const failingFetch: typeof fetch = async () => jsonResponse(status, { error: '稍后再试' })
    const outcome = await syncOrEnqueueWithOutcome(
      { path: '/items/skin-sun/purchase', body: {}, idempotencyKey: `purchase:skin-sun:${status}` },
      { fetchImpl: failingFetch, discardOnReject: true },
    )
    expect(outcome.result).toBe('queued')
    expect(await listOutboxEntries()).toHaveLength(1) // discardOnReject 只作用于永久拒绝
  })

  it.each(['PRACTICE_COMPLETION_PENDING', 'REWARD_DATE_NOT_OPEN'])('syncOrEnqueueWithOutcome:v2 打卡 409 %s 是可重试冲突,不改报永久拒绝', async (code) => {
    const outcome = await syncOrEnqueueWithOutcome(
      { path: '/checkins', body: { contractVersion: 2, completionId: 'event', source: 'timer', minutes: 10 }, idempotencyKey: 'checkin-v2:event' },
      { fetchImpl: async () => jsonResponse(409, { code, retryable: true, error: 'pending' }), discardOnReject: true },
    )
    expect(outcome.result).toBe('queued')
    expect(await listOutboxEntries()).toHaveLength(1) // discardOnReject 不清理可重试冲突
  })

  it('syncOrEnqueueWithOutcome:断网 → queued(可补传),不当成永久拒绝', async () => {
    const offlineFetch: typeof fetch = async () => { throw new TypeError('Failed to fetch') }
    const outcome = await syncOrEnqueueWithOutcome(
      { path: '/items/skin-sun/purchase', body: {} },
      { fetchImpl: offlineFetch, discardOnReject: true },
    )
    expect(outcome.result).toBe('queued')
    const [entry] = await listOutboxEntries()
    expect(entry.status).toBe('pending')
  })

  it('discardOnReject:永久拒绝时删除队列记录,避免以后重放一笔已失败的变更', async () => {
    const rejectingFetch: typeof fetch = async () => jsonResponse(409, { error: '积分不足' })
    const outcome = await syncOrEnqueueWithOutcome(
      { path: '/items/skin-sun/purchase', body: {}, idempotencyKey: 'purchase:skin-sun:2026-10-27' },
      { fetchImpl: rejectingFetch, discardOnReject: true },
    )
    expect(outcome.result).toBe('rejected')
    expect(await listOutboxEntries()).toHaveLength(0)
    // 后续 flush 不会再发一次:删除后队列为空
    let calls = 0
    const summary = await flushOutbox({ fetchImpl: async () => { calls += 1; return jsonResponse(201, { ok: true }) } })
    expect(summary.sent).toBe(0)
    expect(calls).toBe(0)
  })
})
