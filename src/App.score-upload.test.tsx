/**
 * P3 曲谱库 + 查看器 + 识谱校对 主链集成测试:
 * 上传(照片/PDF)→ 预览 → 可选 Kimi 识谱 → 校对 → 保存为新曲谱 → 选择器切换 → 原图查看器。
 * 服务端由 test/mockPracticeServer.ts 内存模拟(/media、/scores、recognize、PATCH)。
 */

import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App, { saveScoreWithHistory } from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, getRecord } from './lib/db'
import { API_BASE } from './lib/api/client'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'
import { seedCurrentScoreForTest } from './test/seedScore'

const localScore = (key: string, title: string, createdAt: string) => ({
  id: 'current',
  title,
  sourceFileName: `${key}.png`,
  draft: { schemaVersion: 2, title, tuning: 'standard' as const, notation: 'tab' as const, events: [] },
  createdAt,
  scoreKey: key,
  detectedTechniqueIds: [],
  verifiableTechniqueIds: [],
})

const pngFile = (name = 'new-song.png') => new File(['png-bytes'], name, { type: 'image/png' })
const pdfFile = (name = 'book.pdf') => new File(['%PDF-1.4\n1 0 obj<</Type /Page>>\n2 0 obj<</Type /Page>>\n%%EOF'], name, { type: 'application/pdf' })

async function gotoPractice(user: ReturnType<typeof userEvent.setup>) {
  render(<App />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
  await user.click(screen.getAllByRole('button', { name: '练习' })[0])
  await screen.findByRole('button', { name: '开始计时' })
}

describe('P3 曲谱上传/识谱/查看主链', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
    beginSession('ken')
    await seedCurrentScoreForTest()
  })

  afterEach(() => cleanup())

  it('照片上传:先传 /media 再建谱(新行,sourceKind=image),本地缓存回填 serverId', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await gotoPractice(user)

    await user.click(screen.getAllByRole('button', { name: /上传新曲谱/ })[0])
    await user.upload(screen.getByLabelText('上传曲谱照片或 PDF'), pngFile())
    const titleInput = await screen.findByLabelText('曲目名称')
    await user.clear(titleInput)
    await user.type(titleInput, '我的新练习曲')
    await user.click(screen.getByRole('button', { name: '保存曲谱，去练习' }))

    await expect.poll(() => server.state.scores.size).toBe(1)
    const row = [...server.state.scores.values()][0]
    expect(row.title).toBe('我的新练习曲')
    expect(row.sourceKind).toBe('image')
    expect(row.sourcePath).toBe('/media/mock-user/new-song.png')
    expect(row.isCurrent).toBe(true)
    // 媒体先上传:POST /media 出现在 POST /scores 之前
    const paths = server.calls.map((call) => `${call.method} ${call.path}`)
    expect(paths.indexOf(`POST ${API_BASE}/media`)).toBeGreaterThanOrEqual(0)
    expect(paths.indexOf(`POST ${API_BASE}/media`)).toBeLessThan(paths.indexOf(`POST ${API_BASE}/scores`))
    await expect.poll(async () => (await getRecord<{ serverId?: string; sourceKind?: string }>('scores', 'current'))?.serverId).toBe(row.id)
  }, 30_000)

  it('PDF 上传:预览为逐页文档,无 Kimi 识谱按钮,保存后查看器可翻页', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await gotoPractice(user)

    await user.click(screen.getAllByRole('button', { name: /上传新曲谱/ })[0])
    await user.upload(screen.getByLabelText('上传曲谱照片或 PDF'), pdfFile())
    await screen.findByTitle('book.pdf PDF 预览')
    expect(screen.queryByRole('button', { name: /Kimi 识谱/ })).toBeNull()
    expect(screen.getByText('PDF 暂不支持识谱，可上传清晰照片。')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '保存曲谱，去练习' }))

    await expect.poll(() => server.state.scores.size).toBe(1)
    const row = [...server.state.scores.values()][0]
    expect(row.sourceKind).toBe('pdf')
    expect(row.pageCount).toBe(2)

    // 练习页缩略图显示 PDF 占位,打开查看器逐页翻
    const thumb = await screen.findByRole('button', { name: '放大查看曲谱' })
    expect(thumb).toHaveTextContent('PDF')
    await user.click(thumb)
    const dialog = await screen.findByRole('dialog', { name: '曲谱放大查看' })
    expect(dialog).toHaveTextContent('第 1 页 / 共 2 页')
    await user.click(screen.getByRole('button', { name: '下一页' }))
    expect(dialog).toHaveTextContent('第 2 页 / 共 2 页')
    await user.click(screen.getByRole('button', { name: '关闭曲谱放大' }))
    expect(screen.queryByRole('dialog', { name: '曲谱放大查看' })).toBeNull()
  }, 30_000)

  it('Kimi 识谱 → 校对 → 确认保存:PATCH 确认草稿,新谱不覆盖旧谱', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await gotoPractice(user)
    const beforeRows = server.state.scores.size

    await user.click(screen.getAllByRole('button', { name: /上传新曲谱/ })[0])
    await user.upload(screen.getByLabelText('上传曲谱照片或 PDF'), pngFile('strum.png'))
    await user.click(await screen.findByRole('button', { name: /Kimi 识谱/ }))

    // 校对界面:needsReview 徽标 + 可编辑字段
    const panel = await screen.findByRole('region', { name: '识谱校对' })
    expect(panel).toHaveTextContent('需要确认')
    await user.clear(screen.getByLabelText('曲目标题'))
    await user.type(screen.getByLabelText('曲目标题', { selector: 'input' }), '扫弦小曲')
    await user.click(screen.getByRole('button', { name: '确认保存' }))

    await screen.findByRole('heading', { name: '看着谱，练起来' })
    // 只新建一行(识谱路径复用同一行),旧谱不受影响
    expect(server.state.scores.size).toBe(beforeRows + 1)
    const row = [...server.state.scores.values()].find((entry) => entry.title === '扫弦小曲')
    expect(row).toBeTruthy()
    expect((row!.draft as { status?: string }).status).toBe('confirmed')
    const patchCalls = server.calls.filter((call) => call.path === `${API_BASE}/scores/${row!.id}` && call.method === 'PATCH')
    expect(patchCalls).toHaveLength(1)
    expect(patchCalls[0].body.title).toBe('扫弦小曲')
    expect((patchCalls[0].body.draft as { status?: string }).status).toBe('confirmed')
    // 本地当前谱 = 新谱,带 serverId 与 recognition 快照
    await expect.poll(async () => (await getRecord<{ title: string; serverId?: string; recognition?: { status?: string } }>('scores', 'current'))?.serverId).toBe(row!.id)
    const current = await getRecord<{ title: string; recognition?: { status?: string } }>('scores', 'current')
    expect(current?.title).toBe('扫弦小曲')
    expect(current?.recognition?.status).toBe('confirmed')
    // 旧谱仍可在曲谱库看到(互不影响)
    await screen.findByLabelText('曲谱库')
  }, 30_000)

  it('Kimi 识谱失败(503):回到预览并给出儿童向提示,不影响直接保存', async () => {
    const server = createMockPracticeServer({ recognizeUnavailable: true })
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await gotoPractice(user)

    await user.click(screen.getAllByRole('button', { name: /上传新曲谱/ })[0])
    await user.upload(screen.getByLabelText('上传曲谱照片或 PDF'), pngFile())
    await user.click(await screen.findByRole('button', { name: /Kimi 识谱/ }))

    expect(await screen.findByRole('alert')).toHaveTextContent('暂时休息')
    expect(screen.getByRole('button', { name: '保存曲谱，去练习' })).toBeEnabled()
  }, 30_000)

  it('「更换曲谱」打开选择器:点选只动 isCurrent;删除当前谱被拦截', async () => {
    const server = createMockPracticeServer()
    const rowA = server.seedScore({ title: '第一首曲子', scoreKey: 'key-first' })
    const rowB = server.seedScore({ title: '第二首曲子', scoreKey: 'key-second', isCurrent: true })
    let releaseScores!: () => void
    const scoresReady = new Promise<void>((resolve) => { releaseScores = resolve })
    mockApiFetch(async (path, method, body, init) => {
      if (path === `${API_BASE}/scores` && method === 'GET') await scoresReady
      return server.handler(path, method, body, init)
    })
    await saveScoreWithHistory(localScore('key-first', '第一首曲子', '2026-09-11T00:00:01.000Z'))
    await saveScoreWithHistory(localScore('key-second', '第二首曲子', '2026-09-11T00:00:02.000Z'))
    const user = userEvent.setup()
    await gotoPractice(user)
    await screen.findByLabelText('曲谱库')

    await user.click(screen.getByRole('button', { name: '更换曲谱' }))
    const picker = await screen.findByRole('dialog', { name: '更换曲谱' })
    try {
      expect(within(picker).getByRole('status')).toHaveTextContent('正在读取曲谱…')
      expect(within(picker).queryByText('还没有保存过曲谱。')).toBeNull()
    } finally {
      releaseScores()
    }
    const firstScore = await within(picker).findByRole('button', { name: /第一首曲子 照片/ })
    expect(within(picker).queryByRole('status')).toBeNull()
    expect(await within(picker).findByRole('button', { name: /第二首曲子 当前曲目/ })).toBeDisabled()
    expect(picker).toHaveTextContent('第一首曲子')
    expect(picker).toHaveTextContent('第二首曲子')

    // 点选第一首:只 POST /select,不新建谱行
    await user.click(firstScore)
    await expect.poll(() => server.calls.filter((call) => call.path === `${API_BASE}/scores/${rowA.id}/select`).length).toBe(1)
    expect(server.calls.filter((call) => call.path === `${API_BASE}/scores` && call.method === 'POST')).toHaveLength(0)
    expect(screen.queryByRole('dialog', { name: '更换曲谱' })).toBeNull()
    await expect.poll(() => server.state.scores.get(rowA.id)?.isCurrent).toBe(true)

    // 删除当前谱(第一首):前端拦截,不发 DELETE
    await user.click(screen.getByRole('button', { name: '更换曲谱' }))
    const picker2 = await screen.findByRole('dialog', { name: '更换曲谱' })
    await user.click(within(picker2).getByRole('button', { name: '删除曲谱 第一首曲子' }))
    expect(await screen.findByText('当前正在练这本谱子，请先切换到其他曲谱')).toBeInTheDocument()
    expect(server.calls.filter((call) => call.path === `${API_BASE}/scores/${rowA.id}` && call.method === 'DELETE')).toHaveLength(0)

    // 非当前谱(第二首):两次点按确认删除,服务端软删除
    const deleteB = within(picker2).getByRole('button', { name: '删除曲谱 第二首曲子' })
    await user.click(deleteB)
    await user.click(deleteB)
    await expect.poll(() => server.calls.filter((call) => call.path === `${API_BASE}/scores/${rowB.id}` && call.method === 'DELETE').length).toBe(1)
    expect(server.state.scores.get(rowB.id)?.deletedAt).not.toBeNull()
  }, 30_000)

  it('首页「切换曲谱」跳到练习页并直接打开选择器', async () => {
    const server = createMockPracticeServer()
    server.seedScore({ title: '旧曲子', scoreKey: 'key-old' })
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    await user.click(screen.getByRole('button', { name: '今日弹奏' }))
    await user.click(screen.getByRole('button', { name: '切换曲谱' }))

    await screen.findByRole('heading', { name: '看着谱，练起来' })
    await screen.findByRole('dialog', { name: '更换曲谱' })
  })
})
