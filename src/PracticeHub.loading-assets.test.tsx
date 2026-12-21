import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PracticeHub } from './views/PracticeHub'
import { beginSession } from './domain/accounts'
import { createProgress } from './domain/progress'
import * as db from './lib/db'
import { installImageFallback } from './lib/imageFallback'
import { seedCurrentScoreForTest } from './test/seedScore'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch } from './test/mockAuth'
import { API_BASE } from './lib/api/client'
import { setSessionUser } from './lib/api/auth'
import i18n from './i18n'

const props = { update: vi.fn(), onView: vi.fn(), onChestReaction: vi.fn() }
beforeEach(async () => {
  await db.clearLocalData()
  window.localStorage.clear()
  beginSession('ken')
  await i18n.changeLanguage('zh')
  props.onView.mockClear()
})
afterEach(() => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks() })

function deferred() {
  let resolve!: () => void
  const promise = new Promise<void>((done) => { resolve = done })
  return { promise, resolve }
}

function scoreSession(username: string) {
  beginSession(username)
  setSessionUser({ id: `mock-${username}`, username, displayName: username, roles: ['learner'] })
}

it.each(['select', 'delete'] as const)('keeps picker %s focus across an idle timer tick and restores the trigger on Escape', async (target) => {
  scoreSession('ken')
  await seedCurrentScoreForTest()
  const current = await db.getRecord('scores', 'current')
  await db.putRecord('scores', { ...current!, id: 'score:other', title: '另一首曲谱', scoreKey: 'other-key' })
  const server = createMockPracticeServer()
  mockApiFetch(server.handler)
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockReturnValue(document.body)
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  render(<PracticeHub {...props} progress={createProgress()} />)
  const library = await screen.findByRole('region', { name: '曲谱库' })
  await within(library).findByRole('button', { name: /另一首曲谱 已练习/ })
  const trigger = screen.getByRole('button', { name: '更换曲谱' })
  trigger.focus()
  fireEvent.click(trigger)
  const picker = screen.getByRole('dialog', { name: '更换曲谱' })
  const button = within(picker).getByRole('button', { name: target === 'select' ? /另一首曲谱 照片/ : '删除曲谱 另一首曲谱' })
  button.focus()
  if (target === 'delete') {
    fireEvent.click(button)
    expect(button).toHaveTextContent('再点确认')
  }
  expect(button).toHaveFocus()
  await act(async () => { vi.advanceTimersByTime(1000) })
  expect(button).toHaveFocus()
  fireEvent.keyDown(document, { key: 'Escape' })
  expect(screen.queryByRole('dialog', { name: '更换曲谱' })).toBeNull()
  expect(trigger).toHaveFocus()
})

it('keeps the picker loading until both score-list reconciliation and local reads finish, then shows a true empty library', async () => {
  scoreSession('ken')
  const server = createMockPracticeServer()
  const firstRead = deferred(), secondRead = deferred(), localRead = deferred()
  let requests = 0
  mockApiFetch(async (path, method, body, init) => {
    if (path === `${API_BASE}/scores` && method === 'GET') {
      requests += 1
      await (requests === 1 ? firstRead.promise : secondRead.promise)
    }
    return server.handler(path, method, body, init)
  })
  const getAllRecords = db.getAllRecords
  vi.spyOn(db, 'getAllRecords').mockImplementation(async (store) => {
    if (store === 'scores') await localRead.promise
    return getAllRecords(store)
  })
  render(<PracticeHub {...props} progress={createProgress()} pickerRequest={1} />)
  const picker = await screen.findByRole('dialog', { name: '更换曲谱' })
  try {
    expect(within(picker).getByRole('status')).toHaveTextContent('正在读取曲谱…')
    expect(within(picker).queryByText('还没有保存过曲谱。')).toBeNull()
    await act(async () => { firstRead.resolve() })
    expect(within(picker).getByRole('status')).toHaveTextContent('正在读取曲谱…')
    await act(async () => { localRead.resolve() })
    await expect.poll(() => requests).toBe(2)
    expect(within(picker).getByRole('status')).toHaveTextContent('正在读取曲谱…')
    expect(within(picker).queryByText('还没有保存过曲谱。')).toBeNull()
  } finally {
    await act(async () => { firstRead.resolve(); localRead.resolve(); secondRead.resolve() })
  }
  expect(await within(picker).findByText('还没有保存过曲谱。')).toBeInTheDocument()
  expect(within(picker).queryByRole('status')).toBeNull()
  expect(within(picker).queryByRole('alert')).toBeNull()
})

it.each(['local', 'server'] as const)('shows an alert instead of an empty picker after a %s read failure and retries real reads', async (failure) => {
  scoreSession('ken')
  const server = createMockPracticeServer()
  let failing = true
  mockApiFetch((path, method, body, init) => {
    if (failing && failure === 'server' && path === `${API_BASE}/scores` && method === 'GET') return Promise.reject(new Error('offline'))
    return server.handler(path, method, body, init)
  })
  const getAllRecords = db.getAllRecords
  vi.spyOn(db, 'getAllRecords').mockImplementation(async (store) => {
    if (failing && failure === 'local' && store === 'scores') throw new Error('local read unavailable')
    return getAllRecords(store)
  })
  render(<PracticeHub {...props} progress={createProgress()} pickerRequest={1} />)
  const picker = await screen.findByRole('dialog', { name: '更换曲谱' })
  expect(await within(picker).findByRole('alert')).toHaveTextContent('曲谱暂时拉取失败，请检查网络后重试。')
  expect(within(picker).queryByText('还没有保存过曲谱。')).toBeNull()
  expect(within(picker).queryByRole('status')).toBeNull()
  failing = false
  fireEvent.click(within(picker).getByRole('button', { name: '重试' }))
  expect(await within(picker).findByText('还没有保存过曲谱。')).toBeInTheDocument()
  expect(within(picker).queryByRole('alert')).toBeNull()
})

it('keeps cached scores selectable while the server list is unavailable', async () => {
  scoreSession('ken')
  await seedCurrentScoreForTest()
  const score = await db.getRecord('scores', 'current')
  await db.putRecord('scores', { ...score!, id: 'score:cached', title: '离线已存曲谱', scoreKey: 'cached-key' })
  mockApiFetch((path, method) => {
    if (path === `${API_BASE}/scores` && method === 'GET') return Promise.reject(new Error('offline'))
    return undefined
  })
  render(<PracticeHub {...props} progress={createProgress()} pickerRequest={1} />)
  const picker = await screen.findByRole('dialog', { name: '更换曲谱' })
  expect(await within(picker).findByRole('alert')).toHaveTextContent('曲谱暂时拉取失败，请检查网络后重试。')
  expect(within(picker).getByRole('button', { name: /离线已存曲谱 照片/ })).toBeEnabled()
  expect(within(picker).queryByText('还没有保存过曲谱。')).toBeNull()
})

it('ignores an old account completion even after switching away and back while its picker is pending', async () => {
  scoreSession('ken')
  await seedCurrentScoreForTest()
  const server = createMockPracticeServer()
  server.seedScore({ title: '旧会话返回的曲谱', scoreKey: 'old-session' })
  const gate = deferred()
  mockApiFetch(async (path, method, body, init) => {
    if (path === `${API_BASE}/scores` && method === 'GET') await gate.promise
    return server.handler(path, method, body, init)
  })
  render(<PracticeHub {...props} progress={createProgress()} pickerRequest={1} />)
  const picker = await screen.findByRole('dialog', { name: '更换曲谱' })
  try {
    expect(within(picker).getByRole('status')).toHaveTextContent('正在读取曲谱…')
    scoreSession('test')
    scoreSession('ken')
  } finally {
    await act(async () => { gate.resolve() })
  }
  expect(within(picker).getByRole('status')).toHaveTextContent('正在读取曲谱…')
  expect(within(picker).queryByText('旧会话返回的曲谱')).toBeNull()
  expect(within(picker).queryByText('还没有保存过曲谱。')).toBeNull()
})

it('does not let an unmounted picker completion replace a later mounted account library', async () => {
  scoreSession('ken')
  await seedCurrentScoreForTest()
  const previousServer = createMockPracticeServer(), nextServer = createMockPracticeServer()
  previousServer.seedScore({ title: '卸载前的曲谱', scoreKey: 'previous' })
  nextServer.seedScore({ title: '重新进入后的曲谱', scoreKey: 'next' })
  const gate = deferred()
  let requested!: () => void
  const started = new Promise<void>((resolve) => { requested = resolve })
  mockApiFetch(async (path, method, body, init) => {
    if (path === `${API_BASE}/scores` && method === 'GET') {
      requested()
      await gate.promise
    }
    return previousServer.handler(path, method, body, init)
  })
  const first = render(<PracticeHub {...props} progress={createProgress()} pickerRequest={1} />)
  await started
  first.unmount()
  mockApiFetch(nextServer.handler)
  render(<PracticeHub {...props} progress={createProgress()} pickerRequest={1} />)
  const picker = await screen.findByRole('dialog', { name: '更换曲谱' })
  try {
    expect(await within(picker).findByRole('button', { name: /重新进入后的曲谱 照片/ })).toBeEnabled()
  } finally {
    await act(async () => { gate.resolve() })
  }
  expect(within(picker).queryByText('卸载前的曲谱')).toBeNull()
  expect(within(picker).queryByRole('status')).toBeNull()
  expect(within(picker).getByRole('button', { name: /重新进入后的曲谱 照片/ })).toBeEnabled()
})

it('localizes picker loading, failure and retry through the existing practice-tools i18n', async () => {
  scoreSession('ken')
  const server = createMockPracticeServer()
  const gate = deferred()
  mockApiFetch(async (path, method, body, init) => {
    if (path === `${API_BASE}/scores` && method === 'GET') {
      await gate.promise
      return Promise.reject(new Error('offline'))
    }
    return server.handler(path, method, body, init)
  })
  render(<PracticeHub {...props} progress={createProgress()} pickerRequest={1} />)
  const picker = await screen.findByRole('dialog', { name: '更换曲谱' })
  expect(within(picker).getByRole('status')).toHaveTextContent('正在读取曲谱…')
  await act(async () => { await i18n.changeLanguage('en') })
  expect(within(picker).getByRole('status')).toHaveTextContent('Loading scores…')
  await act(async () => { gate.resolve() })
  await expect.poll(() => within(picker).queryByRole('alert')).not.toBeNull()
  expect(within(picker).getByRole('alert')).toHaveTextContent('Could not load the score. Check your connection and try again.')
  expect(within(picker).getByRole('button', { name: 'Retry' })).toBeEnabled()
  await act(async () => { await i18n.changeLanguage('zh') })
  expect(within(picker).getByRole('alert')).toHaveTextContent('曲谱暂时拉取失败，请检查网络后重试。')
})

it('keeps a localized upload action in the library when only the current score exists', async () => {
  await seedCurrentScoreForTest()
  render(<PracticeHub {...props} progress={createProgress()} />)
  await screen.findByText('测试练习曲')
  const library = await screen.findByRole('region', { name: '曲谱库' })
  const upload = within(library).getByRole('button', { name: '上传新曲谱' })
  expect(upload).not.toHaveClass('practice-tool-desktop')
  fireEvent.click(upload)
  expect(props.onView).toHaveBeenLastCalledWith('import')
  await act(async () => { await i18n.changeLanguage('en') })
  fireEvent.click(within(library).getByRole('button', { name: 'Upload a score' }))
  expect(props.onView).toHaveBeenCalledTimes(2)
  expect(props.onView).toHaveBeenLastCalledWith('import')
})

it('shows loading without an empty illustration until current-score reads finish', async () => {
  await seedCurrentScoreForTest()
  let release!: () => void
  const gate = new Promise<void>((resolve) => { release = resolve })
  const getRecord = db.getRecord
  vi.spyOn(db, 'getRecord').mockImplementation(async (store, id) => {
    if (store === 'scores' && id === 'current') await gate
    return getRecord(store, id)
  })
  const view = render(<PracticeHub {...props} progress={createProgress()} />)
  expect(screen.getByText('正在读取当前曲谱…')).toHaveAttribute('aria-busy', 'true')
  expect(view.container.querySelector('.practice-score-empty-art')).toBeNull()
  expect(screen.queryByText('还没有曲谱')).toBeNull()
  await act(async () => { release() })
  expect(await screen.findByText('测试练习曲')).toBeInTheDocument()
  expect(screen.queryByText('正在读取当前曲谱…')).toBeNull()
  expect(view.container.querySelector('.practice-score-empty-art')).toBeNull()
})

it('waits for the current score before starting or checking in a restored timer', async () => {
  await seedCurrentScoreForTest()
  const endedAt = new Date(Date.now() - 1000).toISOString()
  const startedAt = new Date(Date.parse(endedAt) - 30 * 60_000).toISOString()
  localStorage.setItem('tingxian-practice-timer:ken:test-score-key', JSON.stringify({
    sessionId: 'pending-score', userId: 'ken', scoreKey: 'test-score-key', startedAt,
    elapsedSeconds: 1800, lastActiveAtMs: Date.parse(endedAt), running: false, paused: true,
    saved: false, activityEvidenceVersion: 1, goalActiveIntervals: [{ startedAt, endedAt }],
  }))
  const gate = deferred()
  const getRecord = db.getRecord
  vi.spyOn(db, 'getRecord').mockImplementation(async (store, id) => {
    if (store === 'scores' && id === 'current') await gate.promise
    return getRecord(store, id)
  })
  render(<PracticeHub {...props} progress={createProgress()} />)
  try {
    expect(screen.getByRole('button', { name: '开始计时' })).toBeDisabled()
    expect(await screen.findByRole('button', { name: '完成今日打卡' })).toBeDisabled()
  } finally { await act(async () => { gate.resolve() }) }
  expect(await screen.findByRole('button', { name: '继续' })).toBeEnabled()
  expect(screen.getByRole('button', { name: '完成今日打卡' })).toBeEnabled()
})

it('shows a retryable error state instead of the empty state when the current-score read fails', async () => {
  const getRecord = db.getRecord
  vi.spyOn(db, 'getRecord').mockImplementation(async (store, id) => {
    if (store === 'scores' && id === 'current') throw new Error('local read unavailable')
    return getRecord(store, id)
  })
  const view = render(<PracticeHub {...props} progress={createProgress()} />)
  const card = screen.getByRole('region', { name: '当前曲谱' })
  expect(await within(card).findByRole('alert')).toHaveTextContent('曲谱暂时拉取失败，请检查网络后重试。')
  expect(within(card).queryByText('还没有曲谱')).toBeNull()
  expect(within(card).queryByText('正在读取当前曲谱…')).toBeNull()
  expect(within(card).getByRole('button', { name: '重试' })).toBeEnabled()
  // 失败不是空态:不显示空态插画,也不引导用户重新上传
  expect(view.container.querySelector('.practice-score-empty-art')).toBeNull()
  expect(within(card).queryByRole('button', { name: '上传新曲谱' })).toBeNull()
})

it('recovers the current score when the failed read succeeds on retry', async () => {
  scoreSession('ken')
  await seedCurrentScoreForTest()
  const getRecord = db.getRecord
  let failing = true
  vi.spyOn(db, 'getRecord').mockImplementation(async (store, id) => {
    if (store === 'scores' && id === 'current' && failing) throw new Error('local read unavailable')
    return getRecord(store, id)
  })
  render(<PracticeHub {...props} progress={createProgress()} />)
  const card = screen.getByRole('region', { name: '当前曲谱' })
  expect(await within(card).findByRole('alert')).toHaveTextContent('曲谱暂时拉取失败，请检查网络后重试。')
  expect(within(card).queryByText('测试练习曲')).toBeNull()
  failing = false
  fireEvent.click(within(card).getByRole('button', { name: '重试' }))
  expect(await within(card).findByText('测试练习曲')).toBeInTheDocument()
  expect(within(card).queryByRole('alert')).toBeNull()
  expect(within(card).queryByText('正在读取当前曲谱…')).toBeNull()
  expect(within(card).queryByText('还没有曲谱')).toBeNull()
})

it('manages WebP/PNG failure locally under the global fallback listener when there truly is no score', async () => {
  const view = render(<PracticeHub {...props} progress={createProgress()} />)
  expect(await screen.findByText('还没有曲谱')).toBeInTheDocument()
  expect(screen.queryByText('正在读取当前曲谱…')).toBeNull()
  expect(screen.queryByRole('alert')).toBeNull()
  installImageFallback(view.container.ownerDocument)
  const empty = view.container.querySelector<HTMLImageElement>('.practice-score-empty-art')!
  expect(empty.src).toMatch(/-768\.webp$/)
  fireEvent.error(empty)
  expect(empty.src).toMatch(/metronome-practice-empty-20260922-v1\.png$/)
  fireEvent.error(empty)
  expect(view.container.querySelector('.practice-score-empty-art')).toBeNull()
  expect(screen.getByText('上传照片或 PDF，就可以边看谱边计时练习。')).toBeInTheDocument()

  const scene = view.container.querySelector<HTMLImageElement>('.practice-adventure-scene-art')!
  const sceneContainer = scene.parentElement!
  expect(scene.src).toMatch(/-768\.webp$/)
  fireEvent.load(scene)
  expect(sceneContainer).toHaveClass('has-art')
  fireEvent.error(scene)
  expect(scene.src).toMatch(/practice-adventure-scene-.+-20261003\.png$/)
  expect(sceneContainer).not.toHaveClass('has-art')
  fireEvent.error(scene)
  expect(view.container.querySelector('.practice-adventure-scene-art')).toBeNull()
  expect(sceneContainer).not.toHaveClass('has-art')
  expect(screen.getByRole('region', { name: '练习冒险' })).toBeInTheDocument()
  expect(view.container.querySelector('.practice-adventure-character')).toBeInTheDocument()
})

it('opens the picker once for a pending change-score request and consumes it', async () => {
  scoreSession('ken')
  await seedCurrentScoreForTest()
  const onPickerConsumed = vi.fn()
  const view = render(<PracticeHub {...props} progress={createProgress()} pickerRequest={1} onPickerConsumed={onPickerConsumed} />)
  const picker = await screen.findByRole('dialog', { name: '更换曲谱' })
  expect(onPickerConsumed).toHaveBeenCalledTimes(1)
  fireEvent.click(within(picker).getByRole('button', { name: '关闭曲谱选择器' }))
  expect(screen.queryByRole('dialog', { name: '更换曲谱' })).toBeNull()
  view.unmount()
  // 父组件消费后请求归零:离开练习页再回来不应再自动弹出
  render(<PracticeHub {...props} progress={createProgress()} pickerRequest={0} onPickerConsumed={onPickerConsumed} />)
  await screen.findByText('测试练习曲')
  expect(screen.queryByRole('dialog', { name: '更换曲谱' })).toBeNull()
  expect(onPickerConsumed).toHaveBeenCalledTimes(1)
})

it('does not reopen a dismissed picker when the parent re-renders before the request resets', async () => {
  scoreSession('ken')
  await seedCurrentScoreForTest()
  const view = render(<PracticeHub {...props} progress={createProgress()} pickerRequest={1} onPickerConsumed={() => {}} />)
  const picker = await screen.findByRole('dialog', { name: '更换曲谱' })
  fireEvent.click(within(picker).getByRole('button', { name: '关闭曲谱选择器' }))
  expect(screen.queryByRole('dialog', { name: '更换曲谱' })).toBeNull()
  // 父组件每次渲染都传新的回调:不能用回调身份触发重开
  view.rerender(<PracticeHub {...props} progress={createProgress()} pickerRequest={1} onPickerConsumed={() => {}} />)
  await act(async () => {})
  expect(screen.queryByRole('dialog', { name: '更换曲谱' })).toBeNull()
})
