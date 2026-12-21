/**
 * P3 识谱校对流程(服务端 recognize → 局部校对 → PATCH 确认):
 * needsReview 徽标、unknown 原样展示、标题/和弦/拍数可编辑、撤销/重做、
 * 确认保存只 PATCH 该谱自己的行(不覆盖别的谱)。
 */

import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { clearLocalData, getRecord } from './lib/db'
import { API_BASE } from './lib/api/client'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'
import { seedCurrentScoreForTest } from './test/seedScore'

async function startRecognition(user: ReturnType<typeof userEvent.setup>, fileName = 'review.png') {
  render(<App />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
  await user.click(screen.getAllByRole('button', { name: '练习' })[0])
  await screen.findByRole('button', { name: '开始计时' })
  await user.click(screen.getAllByRole('button', { name: /上传新曲谱/ })[0])
  await user.upload(screen.getByLabelText('上传曲谱照片或 PDF'), new File(['png'], fileName, { type: 'image/png' }))
  await user.click(await screen.findByRole('button', { name: /Kimi 识谱/ }))
  return await screen.findByRole('region', { name: '识谱校对' })
}

describe('P3 识谱校对流程', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
    window.sessionStorage.setItem('tingxian-auth', 'ken')
    window.localStorage.setItem('tingxian-active-account', 'ken')
    await seedCurrentScoreForTest()
  })

  afterEach(() => cleanup())

  it('needsReview 字段标「需要确认」,编辑可撤销/重做,确认后 PATCH confirmed 草稿', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    const panel = await startRecognition(user)

    expect(panel).toHaveTextContent('需要确认')
    const titleInput = screen.getByLabelText('曲目标题')
    expect(titleInput).toHaveValue('review')
    const chordsInput = screen.getByLabelText('和弦进行')
    expect(chordsInput).toHaveValue('C、G')

    await user.clear(chordsInput)
    await user.type(chordsInput, 'C、Am')
    expect(chordsInput).toHaveValue('C、Am')
    // 撤销/重做历史栈(逐字符入栈:'' → 'C' → 'C、' → 'C、A' → 'C、Am')
    const undo = screen.getByRole('button', { name: '撤销' })
    await user.click(undo)
    expect(chordsInput).toHaveValue('C、A')
    await user.click(undo)
    expect(chordsInput).toHaveValue('C、')
    await user.click(screen.getByRole('button', { name: '重做' }))
    expect(chordsInput).toHaveValue('C、A')

    await user.clear(titleInput)
    await user.type(titleInput, '校对后的曲子')
    await user.click(screen.getByRole('button', { name: '确认保存' }))

    await screen.findByRole('heading', { name: '看着谱，练起来' })
    const row = [...server.state.scores.values()].find((entry) => entry.title === '校对后的曲子')
    expect(row).toBeTruthy()
    expect((row!.draft as { status?: string }).status).toBe('confirmed')
    expect((row!.draft as { chords?: string[] }).chords).toEqual(['C', 'A'])
    const patchCalls = server.calls.filter((call) => call.path === `${API_BASE}/scores/${row!.id}` && call.method === 'PATCH')
    expect(patchCalls).toHaveLength(1)
    // 本地当前谱带 confirmed recognition 快照
    await expect.poll(async () => (await getRecord<{ title: string; recognition?: { status?: string } }>('scores', 'current'))?.title).toBe('校对后的曲子')
  })

  it('unknown 字段原样显示 unknown,前端不做猜测填充', async () => {
    const server = createMockPracticeServer({
      recognizeDraft: () => ({
        status: 'draft',
        source: 'kimi',
        recognizedAt: '2026-10-01T08:00:00.000Z',
        needsReview: [],
        titleGuess: '未知曲',
        measures: 'unknown',
        beats: 'unknown',
        chords: 'unknown',
        tabEvents: null,
        jianpu: null,
        techniqueCandidates: 'unknown',
        confidence: 'unknown',
        unknownFields: ['measures', 'beats', 'chords'],
      }),
    })
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    const panel = await startRecognition(user, 'unknown.png')

    expect(panel).toHaveTextContent('unknown')
    expect(screen.getByLabelText('和弦进行')).toHaveValue('unknown')
    expect(screen.getByLabelText('每小节拍数')).toHaveValue('unknown')

    await user.click(screen.getByRole('button', { name: '确认保存' }))
    await screen.findByRole('heading', { name: '看着谱，练起来' })
    const row = [...server.state.scores.values()].find((entry) => entry.title === '未知曲')
    // unknown 原样回传,不被前端改写
    expect((row!.draft as { chords?: unknown }).chords).toBe('unknown')
    expect((row!.draft as { beats?: unknown }).beats).toBe('unknown')
  })
})
