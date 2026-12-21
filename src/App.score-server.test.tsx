import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App, { saveScoreWithHistory } from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, getRecord } from './lib/db'
import { API_BASE } from './lib/api/client'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'
import { seedCurrentScoreForTest, seedExampleScoreForTest } from './test/seedScore'

const localScore = (key: string, title: string, createdAt: string) => ({
  id: 'current',
  title,
  sourceFileName: `${key}.png`,
  draft: { schemaVersion: 2, title, tuning: 'standard' as const, notation: 'tab' as const, provenance: { providerId: 'test', inputHash: `sha256:${key}` }, warnings: [], events: [] },
  createdAt,
  scoreKey: key,
  detectedTechniqueIds: [],
  verifiableTechniqueIds: [],
})

/* P2 曲谱库服务端化集成:新谱上云并回写 serverId / 切换只动 isCurrent / 删除软删 /
   服务端独有谱 hydrate / 本地无谱时采纳服务端当前谱过首谱门槛。
   服务端由 test/mockPracticeServer.ts 内存模拟(契约对齐 server/routes-scores.mjs)。 */
describe('P2 曲谱库的服务端同步', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  it('新谱保存后作为新的一行上云,本地缓存回写服务端 id', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('ken')
    await seedCurrentScoreForTest()
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click((await screen.findAllByRole('button', { name: /上传新曲谱/ }))[0])
    await user.upload(screen.getByLabelText('上传曲谱照片或 PDF'), new File(['png-bytes'], 'new-song.png', { type: 'image/png' }))
    const titleInput = await screen.findByLabelText('曲目名称')
    await user.clear(titleInput)
    await user.type(titleInput, '我的练习曲')
    await user.click(await screen.findByRole('button', { name: /保存曲谱，去练习/ }))

    // 服务端出现新的一行(标题取表单填写值)
    await expect.poll(() => server.state.scores.size).toBe(1)
    const row = [...server.state.scores.values()][0]
    expect(row.title).toBe('我的练习曲')
    expect(row.isCurrent).toBe(true) // makeCurrent: 新谱即当前谱
    // onSent 回写:本地 current 与同 scoreKey 历史都获得 serverId
    await expect.poll(async () => (await getRecord<{ serverId?: string; scoreKey?: string }>('scores', 'current'))?.serverId).toBe(row.id)
    const linked = await getRecord<{ serverId?: string }>('scores', `score:${row.scoreKey}`)
    expect(linked?.serverId).toBe(row.id)
  })

  it('切换曲谱只移动服务端 isCurrent 指针,不新建谱行', async () => {
    const server = createMockPracticeServer()
    const rowA = server.seedScore({ title: '第一首曲子', scoreKey: 'key-first' })
    server.seedScore({ title: '第二首曲子', scoreKey: 'key-second', isCurrent: true })
    mockApiFetch(server.handler)
    beginSession('ken')
    // 本地两首(未链接);reconcile 按 scoreKey 回填 serverId
    await saveScoreWithHistory(localScore('key-first', '第一首曲子', '2026-09-11T00:00:01.000Z'))
    await saveScoreWithHistory(localScore('key-second', '第二首曲子', '2026-09-11T00:00:02.000Z'))
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByLabelText('曲谱库')

    // 等待曲谱库完成 reconcile / hydrate；容器先出现不代表历史行已加载。
    await user.click(await screen.findByRole('button', { name: /第一首曲子 已练习/ }, { timeout: 10_000 }))

    await expect.poll(() => server.calls.filter((call) => call.path === `${API_BASE}/scores/${rowA.id}/select` && call.method === 'POST').length).toBe(1)
    expect(server.calls.filter((call) => call.path === `${API_BASE}/scores` && call.method === 'POST')).toHaveLength(0)
    expect([...server.state.scores.values()].find((row) => row.id === rowA.id)?.isCurrent).toBe(true)
  })

  it('删除非当前曲谱:本地删除后同步软删除服务端行', async () => {
    const server = createMockPracticeServer()
    const rowA = server.seedScore({ title: '第一首曲子', scoreKey: 'key-first' })
    server.seedScore({ title: '第二首曲子', scoreKey: 'key-second', isCurrent: true })
    mockApiFetch(server.handler)
    beginSession('ken')
    await saveScoreWithHistory(localScore('key-first', '第一首曲子', '2026-09-11T00:00:01.000Z'))
    await saveScoreWithHistory(localScore('key-second', '第二首曲子', '2026-09-11T00:00:02.000Z'))
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByLabelText('曲谱库')

    const deleteButton = await screen.findByRole('button', { name: '删除曲谱 第一首曲子' }, { timeout: 10_000 })
    await user.click(deleteButton)
    await user.click(deleteButton) // 二次确认

    await expect.poll(async () => await getRecord('scores', 'score:key-first')).toBeUndefined()
    await expect.poll(() => server.calls.filter((call) => call.path === `${API_BASE}/scores/${rowA.id}` && call.method === 'DELETE').length).toBe(1)
    expect(server.state.scores.get(rowA.id)?.deletedAt).not.toBeNull()
  })

  it('服务端独有的曲谱出现在曲谱库,选中时先拉回谱面再切换', async () => {
    const server = createMockPracticeServer()
    const cloudOnly = server.seedScore({
      title: '云端独奏',
      scoreKey: 'key-cloud-only',
      draft: { status: 'confirmed', source: 'kimi', techniqueCandidates: ['single-note', 'open-string'] },
    })
    mockApiFetch(server.handler)
    beginSession('ken')
    await seedCurrentScoreForTest() // 本地当前谱(test-score-key),服务端那首本地没有
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])

    const library = await screen.findByLabelText('曲谱库')
    await expect.poll(() => library.textContent ?? '').toContain('云端独奏')
    expect(library.textContent).toContain('单音音高、空弦控制')

    await user.click(screen.getByRole('button', { name: /云端独奏 已练习/ }))

    // hydrate(GET 带 draft)后写本地并切换为当前谱
    await expect.poll(async () => (await getRecord<{ title: string; serverId?: string; serverOnly?: boolean }>('scores', 'current'))?.title).toBe('云端独奏')
    const current = await getRecord<{ serverId?: string; serverOnly?: boolean }>('scores', 'current')
    expect(current?.serverId).toBe(cloudOnly.id)
    expect(current?.serverOnly).toBeUndefined()
    // 切换同样移动服务端 isCurrent 指针
    await expect.poll(() => server.calls.filter((call) => call.path === `${API_BASE}/scores/${cloudOnly.id}/select`).length).toBe(1)
  })

  it('本地没有曲谱时,采纳服务端当前谱直接通过首谱门槛', async () => {
    const server = createMockPracticeServer()
    server.seedScore({ title: '换设备前的曲子', scoreKey: 'key-other-device', isCurrent: true })
    mockApiFetch(server.handler)
    beginSession('ken')
    // 注意:本地完全不种曲谱

    render(<App />)

    // 不出现首谱门槛,直接进首页;服务端当前谱已拉回本地
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await expect.poll(async () => (await getRecord<{ title: string; serverId?: string }>('scores', 'current'))?.title).toBe('换设备前的曲子')
  })

  it('换设备采纳旧 P3 识谱摘要时仍可读取技能页', async () => {
    const server = createMockPracticeServer()
    server.seedScore({
      title: '云端已确认谱',
      scoreKey: 'key-p3-summary',
      isCurrent: true,
      draft: {
        status: 'confirmed', source: 'kimi', recognizedAt: '2026-09-30T00:00:00.000Z',
        needsReview: [], titleGuess: '云端已确认谱', measures: 8, beats: '4/4',
        chords: ['C'], tabEvents: [], jianpu: [], techniqueCandidates: ['single-note'],
        confidence: 0.92, unknownFields: [],
      },
    })
    mockApiFetch(server.handler)
    beginSession('ken')
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await expect.poll(async () => (await getRecord<{ title: string; recognition?: { status?: string }; detectedTechniqueIds?: string[] }>('scores', 'current'))).toMatchObject({
      title: '云端已确认谱',
      recognition: { status: 'confirmed' },
      detectedTechniqueIds: ['single-note'],
    })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])
    expect((await screen.findAllByText('云端已确认谱')).length).toBeGreaterThan(0)
    expect((await screen.findAllByText('单音音高')).length).toBeGreaterThan(0)
    expect(screen.queryByText('暂时无法读取已确认乐谱')).toBeNull()
  })

  it('本地当前谱是内置示例种子时,被服务端当前谱覆盖采纳;练习页谱面图回退服务端媒体地址', async () => {
    // 换设备场景回归(2026-09-14 用户反馈):新设备首开自动种的内置示例谱(无 serverId)
    // 曾挡住 adoptServerCurrentScore,导致同账号另一台设备看不到已上传的谱。
    const server = createMockPracticeServer()
    server.seedScore({ title: '云端新曲子', scoreKey: 'key-cloud-new', isCurrent: true, sourcePath: '/media/ken/cloud-new.png' })
    mockApiFetch(server.handler)
    beginSession('ken')
    await seedExampleScoreForTest() // 内置示例种子谱(Beethoven · 欢乐颂,无 serverId)
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    // 种子谱被服务端当前谱覆盖采纳,媒体路径随谱面一起落地
    await expect.poll(async () => (await getRecord<{ title: string }>('scores', 'current'))?.title).toBe('云端新曲子')
    const current = await getRecord<{ serverId?: string; sourceFileName?: string }>('scores', 'current')
    expect(current?.serverId).toBeTruthy()
    expect(current?.sourceFileName).toBe('/media/ken/cloud-new.png')

    // 进练习页:原图不在本机 IDB,谱面图回退到服务端媒体地址(同源带 Cookie 鉴权发放)
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByLabelText('曲谱库')
    await expect.poll(() => document.querySelector<HTMLImageElement>('img[alt="云端新曲子曲谱"]')?.getAttribute('src') ?? '').toBe('/media/ken/cloud-new.png')
  })

  it('新确认曲谱后练习页当前曲目即时渲染,技巧富化不阻塞本地谱显示', async () => {
    /* 2026-10-01 真实浏览器 E2E 回归(「B 的当前曲目是自己的 C」):直存确认谱的
       本地缓存 detectedTechniqueIds 为空且 serverId 已回写,挂载效应若在首次
       applyCurrent 前 await enrichCurrentScoreTechniques(内含 GET /scores/:id
       hydrate + IDB 回写),当前曲目会推迟到富化完成后才渲染。富化应在后台补,
       本地当前谱必须立即显示(离线可用的同一语义)。 */
    const server = createMockPracticeServer()
    const row = server.seedScore({ title: '新确认的曲子', scoreKey: 'key-just-confirmed', isCurrent: true })
    let releaseHydrate: (() => void) | undefined
    const hydrateGate = new Promise<void>((resolve) => { releaseHydrate = resolve })
    mockApiFetch((path, method, body, init) => {
      if (path === `${API_BASE}/scores/${row.id}` && method === 'GET') {
        return hydrateGate.then(() => server.handler(path, method, body, init) as Response)
      }
      return server.handler(path, method, body, init)
    })
    beginSession('ken')
    await saveScoreWithHistory({
      id: 'current',
      title: '新确认的曲子',
      sourceFileName: 'just-confirmed.png',
      draft: { schemaVersion: 2, title: '新确认的曲子', tuning: 'standard', notation: 'tab', events: [] },
      createdAt: '2026-09-30T00:00:00.000Z',
      scoreKey: 'key-just-confirmed',
      serverId: row.id,
      detectedTechniqueIds: [],
      verifiableTechniqueIds: [],
    })
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByRole('heading', { name: '看着谱，练起来' })

    // hydrate 仍挂起时,当前曲目必须已按本地缓存渲染;修复前此处永远等不到标题
    await expect.poll(() => document.querySelector('.practice-piece-title')?.textContent?.trim() ?? '').toBe('新确认的曲子')

    releaseHydrate?.()
  })

  it('离线时技能页从本地识谱摘要快照恢复技巧候选,与练习页同一证据口径', async () => {
    /* Wave 4 缺口回归:GET /skills 离线时 Skills 回落本地 current;旧缓存只有
       recognition 摘要快照、detectedTechniqueIds 缺失/为空。修复前技能页显示空候选,
       而练习页经 techniqueIdsFromServerDraft 恢复同一份候选,两端离线口径不一致。 */
    mockApiFetch((path, method) => {
      if (path === `${API_BASE}/skills` && method === 'GET') return Promise.reject(new Error('offline'))
      return undefined
    })
    beginSession('ken')
    await saveScoreWithHistory({
      id: 'current',
      title: '离线旧谱',
      sourceFileName: 'offline-old.png',
      draft: { schemaVersion: 2, title: '离线旧谱', tuning: 'standard', notation: 'tab', events: [] },
      recognition: {
        status: 'confirmed', source: 'kimi', recognizedAt: '2026-09-30T00:00:00.000Z',
        needsReview: [], titleGuess: '离线旧谱', measures: 8, beats: 4,
        chords: ['C'], tabEvents: [], jianpu: [], techniqueCandidates: ['single-note'],
        confidence: 0.92, unknownFields: [],
      },
      createdAt: '2026-09-20T00:00:00.000Z',
      scoreKey: 'key-offline-legacy',
      verifiableTechniqueIds: [],
    })
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])
    await user.click(await screen.findByRole('button', { name: '查看完整技能成长树' }))

    expect((await screen.findAllByText('离线旧谱')).length).toBeGreaterThan(0)
    expect((await screen.findAllByText('单音音高')).length).toBeGreaterThan(0)
    expect(screen.queryByText('暂时无法读取已确认乐谱')).toBeNull()
  })
})
