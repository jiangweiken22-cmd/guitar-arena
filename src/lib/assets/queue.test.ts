import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import type { GeneratedAsset } from '../../domain/assets'
import { buildInitialGenerationPlan } from '../../domain/assets'
import { buildPersonalWorldProfile, type PersonalWorldProfile } from '../../domain/world'
import { clearLocalData, getAllRecords, putRecord } from '../db'
import { ensureInitialAssets, ensureShopItemAsset, loadMyAssets, pollPendingAssets, retryFailedAssets } from './queue'

const ACTIVE_ACCOUNT_KEY = 'tingxian-active-account'

function makeProfile(userId: string): PersonalWorldProfile {
  return buildPersonalWorldProfile({
    userId,
    themeId: 'starlight-forest',
    favoriteElements: ['星星'],
    protagonistName: '小勇',
    protagonistPersonality: '勇敢',
    companions: [{ name: '团团', personality: '活泼' }],
    now: '2026-09-13T00:00:00.000Z',
  })
}

type FetchCall = { url: string; body?: Record<string, unknown> }

/** 可控的主服务 fetch:submit 依次发 taskId;任务状态由 states 决定。 */
function makeFetch(states: Record<string, unknown> = {}, options: { failSubmit?: boolean } = {}) {
  const calls: FetchCall[] = []
  let submitCount = 0
  const fetchImpl = (async (url: unknown, init?: { body?: string }) => {
    const target = String(url)
    calls.push({ url: target, body: init?.body ? JSON.parse(init.body) as Record<string, unknown> : undefined })
    const reply = (payload: unknown, status = 200) => ({
      ok: status >= 200 && status < 300,
      status,
      json: async () => payload,
      text: async () => JSON.stringify(payload),
    }) as Response
    if (target.endsWith('/api/v1/world/assets/tasks')) {
      if (options.failSubmit) throw new Error('server offline')
      submitCount += 1
      return reply({ task: { id: `task-${submitCount}` }, created: true }, 201)
    }
    const match = target.match(/\/api\/v1\/world\/assets\/([^/]+)$/)
    if (match) {
      const state = states[match[1]] ?? { asset: { status: 'queued' } }
      return reply(state)
    }
    throw new Error(`unexpected url: ${target}`)
  }) as typeof fetch
  return { calls, fetchImpl }
}

describe('素材生成队列', () => {
  beforeEach(async () => {
    await clearLocalData()
    localStorage.setItem(ACTIVE_ACCOUNT_KEY, 'user-a')
  })

  afterEach(() => localStorage.removeItem(ACTIVE_ACCOUNT_KEY))

  it('引导完成后提交首批任务;再次执行按幂等键全部跳过', async () => {
    const profile = makeProfile('user-a')
    const { fetchImpl } = makeFetch()
    const plan = buildInitialGenerationPlan(profile)

    const first = await ensureInitialAssets(profile, { fetchImpl, now: () => new Date('2026-09-13T01:00:00.000Z') })
    expect(first).toEqual({ submitted: plan.length, skipped: 0, failed: 0 })
    const records = await getAllRecords<GeneratedAsset>('assets')
    expect(records).toHaveLength(plan.length)
    expect(records.every((asset) => asset.status === 'queued' && asset.taskId)).toBe(true)
    const adventureReactions = records.filter((asset) => asset.kind === 'avatar-reaction')
    expect(adventureReactions).toHaveLength(12)
    expect(new Set(adventureReactions.map((asset) => asset.variant)).size).toBe(12)
    expect(adventureReactions.every((asset) => asset.prompt?.includes('guitar practice adventure'))).toBe(true)
    // 记录按账号命名空间保存
    const raw = await getAllRecords<GeneratedAsset>('assets')
    expect(raw.every((asset) => asset.userId === 'user-a')).toBe(true)

    const second = await ensureInitialAssets(profile, { fetchImpl })
    expect(second).toEqual({ submitted: 0, skipped: plan.length, failed: 0 })
  })

  it('主服务不可达时记录照存(无 taskId),下一轮轮询自动补交', async () => {
    const profile = makeProfile('user-a')
    const offline = makeFetch({}, { failSubmit: true })
    const result = await ensureInitialAssets(profile, { fetchImpl: offline.fetchImpl })
    expect(result.failed).toBe(buildInitialGenerationPlan(profile).length)
    let records = await getAllRecords<GeneratedAsset>('assets')
    expect(records.every((asset) => asset.status === 'queued' && asset.taskId === undefined)).toBe(true)

    const online = makeFetch()
    const summary = await pollPendingAssets(profile, { fetchImpl: online.fetchImpl })
    expect(summary.pending).toBe(records.length)
    expect(online.calls.filter((call) => call.url.endsWith('/api/v1/world/assets/tasks')).length).toBe(records.length)
    records = await getAllRecords<GeneratedAsset>('assets')
    expect(records.every((asset) => asset.taskId !== undefined)).toBe(true)
  })

  it('轮询:succeeded→ready 并带素材地址;failed→failed;running→generating', async () => {
    const profile = makeProfile('user-a')
    const setup = makeFetch()
    await ensureInitialAssets(profile, { fetchImpl: setup.fetchImpl })
    const records = await getAllRecords<GeneratedAsset>('assets')
    const [first, second, third] = records
    const states = {
      [first.taskId!]: { asset: { status: 'succeeded', assetPath: 'user-a/world-v1/avatar-idle/idle.webp' } },
      [second.taskId!]: { asset: { status: 'failed' } },
      [third.taskId!]: { asset: { status: 'running' } },
    }
    const poll = makeFetch(states)
    const summary = await pollPendingAssets(profile, { fetchImpl: poll.fetchImpl })
    expect(summary.ready).toBe(1)
    expect(summary.failed).toBe(1)

    const after = await getAllRecords<GeneratedAsset>('assets')
    const ready = after.find((asset) => asset.id === first.id)
    expect(ready?.status).toBe('ready')
    expect(ready?.assetUrl).toBe('/media/user-a/world-v1/avatar-idle/idle.webp')
    expect(after.find((asset) => asset.id === second.id)?.status).toBe('failed')
    expect(after.find((asset) => asset.id === third.id)?.status).toBe('generating')
  })

  it('超过 5 分钟标记 timeout 失败,不阻塞应用', async () => {
    const profile = makeProfile('user-a')
    const setup = makeFetch()
    await ensureInitialAssets(profile, { fetchImpl: setup.fetchImpl, now: () => new Date('2026-09-13T01:00:00.000Z') })
    const poll = makeFetch()
    const summary = await pollPendingAssets(profile, { fetchImpl: poll.fetchImpl, now: () => new Date('2026-09-13T01:06:01.000Z') })
    const records = await getAllRecords<GeneratedAsset>('assets')
    expect(summary.failed).toBe(records.length)
    expect(records.every((asset) => asset.status === 'failed' && asset.errorCode === 'timeout')).toBe(true)
  })

  it('重试失败任务:retryCount+1、计时窗口重置、旧素材字段保留', async () => {
    const profile = makeProfile('user-a')
    const record = (await getAllRecords<GeneratedAsset>('assets')).length
    expect(record).toBe(0)
    const failedAsset: GeneratedAsset = {
      id: 'user-a|world|v1|chest|daily-chest|abc',
      userId: 'user-a',
      worldId: 'world',
      kind: 'chest',
      variant: 'daily-chest',
      status: 'failed',
      assetUrl: 'http://old/chest.webp',
      fallbackUrl: './assets/generated/chest-closed-20260907.webp',
      sourcePromptHash: 'abc',
      generationVersion: 'v1',
      retryCount: 0,
      errorCode: 'timeout',
      createdAt: '2026-09-13T01:00:00.000Z',
      updatedAt: '2026-09-13T01:00:00.000Z',
    }
    await putRecord('assets', failedAsset)
    const retry = makeFetch()
    const result = await retryFailedAssets(profile, { fetchImpl: retry.fetchImpl, now: () => new Date('2026-09-13T02:00:00.000Z') })
    expect(result).toEqual({ retried: 1, failed: 0 })
    const [after] = await getAllRecords<GeneratedAsset>('assets')
    expect(after.status).toBe('queued')
    expect(after.retryCount).toBe(1)
    expect(after.taskId).toBeDefined()
    expect(after.createdAt).toBe('2026-09-13T02:00:00.000Z')
    expect(after.assetUrl).toBe('http://old/chest.webp')
    expect(after.errorCode).toBeUndefined()
  })

  it('购买道具后幂等提交舞台素材生成,提示词含道具名;独立道具官方素材直登不生成', async () => {
    const profile = makeProfile('user-a')
    const server = makeFetch()
    // 贴身装备(合成头像框,body 接触)仍走逐角色生成管线;商店头像框已迁移为边框走直登
    const first = await ensureShopItemAsset(profile, 'frame-dawn', '星桥晨曦头像框,晨光配色', { fetchImpl: server.fetchImpl })
    expect(first).toBe('submitted')
    const submit = server.calls.find((call) => call.url.endsWith('/api/v1/world/assets/tasks'))
    expect(submit?.body?.variant).toBe('frame-dawn')
    expect(String(submit?.body?.prompt)).toContain('星桥晨曦头像框')
    // 幂等:同一道具重复购买不重复生成
    expect(await ensureShopItemAsset(profile, 'frame-dawn', '星桥晨曦头像框,晨光配色', { fetchImpl: server.fetchImpl })).toBe('skipped')
    // 主服务不可达时记录照存,等待轮询补交
    const offline = makeFetch({}, { failSubmit: true })
    expect(await ensureShopItemAsset(profile, 'frame-xue', '雪松头像框', { fetchImpl: offline.fetchImpl })).toBe('failed')
    const records = await getAllRecords<GeneratedAsset>('assets')
    expect(records.find((asset) => asset.variant === 'frame-xue')?.status).toBe('queued')

    // 2026-10-03 口径:独立道具(贴纸/摆件)官方透明素材即舞台素材,直登 ready 不调上游
    const standalone = makeFetch()
    expect(await ensureShopItemAsset(profile, 'gear-tent', '云朵帐篷,蓬松白云造型的小帐篷', { fetchImpl: standalone.fetchImpl })).toBe('submitted')
    expect(standalone.calls.filter((call) => call.url.endsWith('/api/v1/world/assets/tasks'))).toHaveLength(0)
    const tentRecord = (await getAllRecords<GeneratedAsset>('assets')).find((asset) => asset.variant === 'gear-tent')
    expect(tentRecord?.status).toBe('ready')
    expect(tentRecord?.assetUrl).toContain('prototype-gear-cloud-tent')
  })

  it('用户 A 看不到用户 B 的素材(命名空间隔离)', async () => {
    const profileA = makeProfile('user-a')
    await ensureInitialAssets(profileA, { fetchImpl: makeFetch().fetchImpl })
    expect((await loadMyAssets()).length).toBeGreaterThan(0)

    localStorage.setItem(ACTIVE_ACCOUNT_KEY, 'user-b')
    expect(await loadMyAssets()).toEqual([])
    const profileB = makeProfile('user-b')
    await ensureInitialAssets(profileB, { fetchImpl: makeFetch().fetchImpl })
    expect((await loadMyAssets()).every((asset) => asset.userId === 'user-b')).toBe(true)
  })
})
