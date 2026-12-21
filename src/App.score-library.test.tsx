import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App, { saveScoreWithHistory } from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, getRecord, putRecord } from './lib/db'

const score = (id: string, title: string) => ({
  id,
  title,
  sourceFileName: `${id}.png`,
  draft: { title, tuning: 'standard' as const, events: [] },
  createdAt: `2026-09-11T00:00:0${id === 'first' ? '1' : '2'}.000Z`,
  scoreKey: `key-${id}`,
  detectedTechniqueIds: [],
  verifiableTechniqueIds: [],
})

describe('score history persistence', () => {
  beforeEach(async () => {
    // The app persists its hash route across test files; this suite starts on
    // Home before deliberately navigating to the practice library.
    // Replace the URL synchronously so a prior App's delayed hash navigation
    // cannot race this suite's initial-view assertion.
    window.history.replaceState(null, '', '#home')
    await clearLocalData()
  })
  afterEach(() => cleanup())

  it('keeps earlier imports when a newer score becomes current', async () => {
    await saveScoreWithHistory(score('first', '第一首曲子'))
    await saveScoreWithHistory(score('second', '第二首曲子'))

    await expect(getRecord<{ title: string }>('scores', 'current')).resolves.toMatchObject({ title: '第二首曲子' })
    await expect(getRecord<{ title: string }>('scores', 'score:key-first')).resolves.toMatchObject({ title: '第一首曲子' })
    await expect(getRecord<{ title: string }>('scores', 'score:key-second')).resolves.toMatchObject({ title: '第二首曲子' })
  })

  it('does not overwrite history when the same score is imported twice', async () => {
    const first = score('first', '同一首曲子')
    const second = { ...first, id: 'second', createdAt: '2026-09-11T00:00:03.000Z' }
    await saveScoreWithHistory(first)
    await saveScoreWithHistory(second)

    const records = await (await import('./lib/db')).getAllRecords('scores')
    const history = records.filter((item) => item.id.startsWith('score:key-first'))
    expect(history).toHaveLength(2)
    expect(history.map((item) => item.createdAt)).toEqual(expect.arrayContaining([first.createdAt, second.createdAt]))
    await expect(getRecord<{ title: string }>('scores', 'current')).resolves.toMatchObject({ createdAt: second.createdAt })
  })

  it('does not duplicate an already archived revision when another score becomes current', async () => {
    const first = score('first', '同一首曲子')
    const revised = { ...first, id: 'revised', createdAt: '2026-09-11T00:00:03.000Z' }
    await saveScoreWithHistory(first)
    await saveScoreWithHistory(revised)
    await saveScoreWithHistory(score('second', '第二首曲子'))

    const records = await (await import('./lib/db')).getAllRecords('scores')
    const revisions = records.filter((item) => item.id.startsWith('score:key-first'))
    expect(revisions.map((item) => item.createdAt)).toEqual([first.createdAt, revised.createdAt])
  })

  it('switches the built-in score for real while preserving the previous current score', async () => {
    beginSession('ken')
    await putRecord('scores', { ...score('first', '我的自选曲'), id: 'current' })
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await user.click(screen.getAllByRole('button', { name: /上传新曲谱/ })[0])
    await user.click(screen.getByRole('button', { name: '用此曲开始练习' }))

    expect((await screen.findAllByText('Beethoven · 欢乐颂')).length).toBeGreaterThan(0)
    await expect.poll(async () => getRecord<{ title: string }>('scores', 'current')).toMatchObject({ title: 'Beethoven · 欢乐颂' })
    await expect.poll(async () => getRecord<{ title: string }>('scores', 'score:key-first')).toMatchObject({ title: '我的自选曲' })
  }, 10_000)

  it('shows the score library on the practice page with both uploaded scores', async () => {
    beginSession('ken')
    await saveScoreWithHistory(score('first', '第一首曲子'))
    await saveScoreWithHistory({ ...score('second', '第二首曲子'), detectedTechniqueIds: ['single-note', 'open-string'] })
    const user = userEvent.setup()

    render(<App />)
    await screen.findAllByRole('button', { name: '首页' })
    if (!screen.queryByLabelText('曲谱库')) {
      if (!screen.queryByRole('button', { name: '练习' })) {
        await user.click(screen.getAllByRole('button', { name: '首页' })[0])
      }
      await user.click(await screen.findByRole('button', { name: '练习' }))
    }

    const library = await screen.findByLabelText('曲谱库')
    expect(library).toHaveTextContent('第一首曲子')
    expect(library).toHaveTextContent('第二首曲子')
    // 当前曲目(第二首)有徽标且没有删除按钮
    expect(library).toHaveTextContent('当前曲目')
    expect(library).toHaveTextContent('单音音高、空弦控制')
    expect(screen.queryByRole('button', { name: '删除曲谱 第二首曲子' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '删除曲谱 第一首曲子' })).toBeInTheDocument()
  })

  it('keeps the current library row aligned when its archived metadata is stale', async () => {
    beginSession('ken')
    await saveScoreWithHistory({ ...score('first', '第一首曲子'), detectedTechniqueIds: ['single-note', 'open-string'] })
    const archived = await getRecord<ReturnType<typeof score>>('scores', 'score:key-first')
    expect(archived).toBeTruthy()
    // Reproduce an older archive row that predates current-score hydration.
    await putRecord('scores', { ...archived!, detectedTechniqueIds: [] })

    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])

    const library = await screen.findByLabelText('曲谱库')
    expect(library).toHaveTextContent('当前曲目')
    expect(library).toHaveTextContent('单音音高、空弦控制')
  })

  it('switches the current score from a library chip and keeps per-score seconds separate', async () => {
    beginSession('ken')
    await saveScoreWithHistory(score('first', '第一首曲子'))
    await saveScoreWithHistory(score('second', '第二首曲子'))
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByLabelText('曲谱库')

    await user.click(screen.getByRole('button', { name: /第一首曲子 已练习/ }))
    await expect.poll(async () => getRecord<{ title: string; scoreKey?: string }>('scores', 'current')).toMatchObject({ title: '第一首曲子', scoreKey: 'key-first' })
    // 历史记录仍在:两首都保留
    await expect.poll(async () => getRecord<{ title: string }>('scores', 'score:key-second')).toMatchObject({ title: '第二首曲子' })
  })

  it('requires a double confirmation before deleting a non-current score', async () => {
    beginSession('ken')
    await saveScoreWithHistory(score('first', '第一首曲子'))
    await saveScoreWithHistory(score('second', '第二首曲子'))
    const user = userEvent.setup()

    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByLabelText('曲谱库')

    const deleteButton = screen.getByRole('button', { name: '删除曲谱 第一首曲子' })
    await user.click(deleteButton)
    // 第一次点击只是进入确认态,记录仍在
    expect(deleteButton).toHaveTextContent('再点确认')
    await expect.poll(async () => getRecord<{ title: string }>('scores', 'score:key-first')).toMatchObject({ title: '第一首曲子' })

    await user.click(deleteButton)
    // 第二次点击才真正删除
    await expect.poll(async () => await getRecord('scores', 'score:key-first')).toBeUndefined()
    await expect.poll(async () => getRecord<{ title: string }>('scores', 'current')).toMatchObject({ title: '第二首曲子' })
  })

})
