import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { FretboardTrainer } from './FretboardTrainer'
import { playPracticeCue } from '../lib/audio/practiceCues'
import i18n from '../i18n'

vi.mock('../lib/audio/practiceCues', async (importOriginal) => ({
  ...await importOriginal<typeof import('../lib/audio/practiceCues')>(),
  playPracticeCue: vi.fn(async () => undefined),
}))

beforeEach(async () => {
  window.localStorage.clear()
  vi.clearAllMocks()
  vi.spyOn(Math, 'random').mockReturnValue(0)
  await i18n.changeLanguage('zh')
})
afterEach(async () => { cleanup(); vi.restoreAllMocks(); await i18n.changeLanguage('zh') })

it('plays click, answer and exactly one completion sequence through user handlers', async () => {
  const user = userEvent.setup()
  render(<FretboardTrainer course={{ title: '测试课', mode: 'find-note', settings: { firstFret: 0, lastFret: 5, stringIndex: 0, naturalOnly: true } }} />)
  for (let i = 0; i < 10; i += 1) {
    await user.click(screen.getByRole('button', { name: '第1弦第0品', exact: true }))
    if (i < 9) await user.click(screen.getByRole('button', { name: '下一题' }))
  }
  expect(vi.mocked(playPracticeCue).mock.calls.filter(([cue]) => cue === 'correct')).toHaveLength(10)
  expect(vi.mocked(playPracticeCue).mock.calls.filter(([cue]) => cue === 'click')).toHaveLength(9)
  expect(vi.mocked(playPracticeCue).mock.calls.filter(([, options]) => options?.complete)).toHaveLength(1)
})

it('plays wrong-answer feedback and exposes a persistent bilingual mute control', async () => {
  const user = userEvent.setup()
  window.localStorage.setItem('tingxian-active-account', 'alice')
  const { unmount } = render(<FretboardTrainer />)
  await user.click(within(screen.getByLabelText('十二品吉他指板')).getByRole('button', { name: '第1弦第1品' }))
  expect(playPracticeCue).toHaveBeenCalledWith('wrong', { complete: false })
  await user.click(screen.getByRole('button', { name: '练习提示音' }))
  expect(screen.getByRole('button', { name: '练习提示音' })).toHaveAttribute('aria-pressed', 'false')
  expect(window.localStorage.getItem('tingxian-practice-cues:alice')).toBe('false')
  unmount()
  await i18n.changeLanguage('en')
  render(<FretboardTrainer />)
  expect(screen.getByRole('button', { name: 'Practice sound effects' })).toHaveTextContent('Sound: off')
})

it('keeps mounted course and free-training sound controls in sync', async () => {
  const user = userEvent.setup()
  render(<><FretboardTrainer /><FretboardTrainer course={{ title: '测试课', mode: 'find-note', settings: {} }} /></>)
  await user.click(within(screen.getByRole('region', { name: '测试课' })).getByRole('button', { name: '练习提示音' }))
  for (const control of screen.getAllByRole('button', { name: '练习提示音' })) expect(control).toHaveAttribute('aria-pressed', 'false')
})
