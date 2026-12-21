import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../i18n'
import { ScorePicker } from './scores/ScorePicker'
import { ScoreViewer } from './scores/ScoreViewer'
import { GuitarScorePreview } from './GuitarScorePreview'
import { ChapterInteractionDialog, StoryChaptersDialog, type ChapterBubble } from './StoryChapters'
import { buildChapterScript } from '../domain/engagement'
import { DailyChestEntry, DailyChestPop, formatChestTime, formatSeconds, useDailyChest } from '../views/shared'
import type { ScoreDraft } from '../lib/omr/scoreDraft'
import type { OpenChestResult } from '../lib/api/practice'
import * as practiceApi from '../lib/api/practice'
import { ApiError } from '../lib/api/client'

const language = (value: 'zh' | 'en') => act(async () => { await i18n.changeLanguage(value) })
beforeEach(async () => { await language('zh') })
afterEach(async () => { cleanup(); vi.useRealTimers(); vi.restoreAllMocks(); await language('zh') })

const draft: ScoreDraft = { title: '我的曲子 {{name}}', tuning: 'standard', events: [
  { id: 'a', bar: 1, beat: 1, kind: 'note', strings: [1], frets: [3], confidence: 1 },
  { id: 'b', bar: 1, beat: 2, kind: 'chord', chord: 'C', strings: [1, 2], frets: [0, 1], confidence: 1 },
] }
const scores = [
  { id: 'current', title: '当前中文曲名', scoreKey: 'current-key', sourceFileName: '原谱.png', createdAt: '2026-10-18' },
  { id: 'other', title: '另一首 {{title}}', scoreKey: 'other-key', sourceFileName: '备选.pdf', createdAt: '2026-10-17', sourceKind: 'pdf' as const, serverOnly: true },
]
function pointer(node: Element, type: string, x: number, y: number) {
  const event = new Event(type, { bubbles: true, cancelable: true })
  Object.assign(event, { pointerId: 1, clientX: x, clientY: y })
  fireEvent(node, event)
}

describe('practice tools translation preserves state and raw content', () => {
  it('keeps exact duration rounding in both languages, including the current language default', async () => {
    const seconds = [0, 1, 59, 60, 89, 90, 3599, 3600, 3660]
    expect(seconds.map((value) => formatSeconds(value, 'zh'))).toEqual(['0 秒', '1 秒', '59 秒', '1 分钟', '1 分钟', '1 分钟', '59 分钟', '1 小时 0 分', '1 小时 1 分'])
    expect(seconds.map((value) => formatSeconds(value, 'en'))).toEqual(['0 sec', '1 sec', '59 sec', '1 min', '1 min', '1 min', '59 min', '1 hr 0 min', '1 hr 1 min'])
    await language('en')
    expect(formatSeconds(2)).toBe('2 sec')
    expect(formatChestTime('2026-10-18T08:00:00Z', 'en')).toContain('16:00')
    expect(formatChestTime('invalid-date', 'en')).toBe('invalid-date')
  })

  it('preserves current-score protection and pending delete identity through language switches', async () => {
    const user = userEvent.setup()
    const onDelete = vi.fn(), onSelect = vi.fn()
    render(<ScorePicker scores={scores} currentScoreKey="current-key" onDelete={onDelete} onSelect={onSelect} onClose={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '删除曲谱 当前中文曲名' }))
    await language('en')
    expect(screen.getByRole('status')).toHaveTextContent('Switch to another score before deleting it.')
    expect(screen.getByRole('button', { name: /当前中文曲名 Current piece/ })).toBeDisabled()
    expect(onDelete).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Delete score 另一首 {{title}}' }))
    expect(screen.getByRole('button', { name: 'Delete score 另一首 {{title}}' })).toHaveTextContent('Confirm delete')
    await language('zh')
    expect(screen.getByRole('button', { name: '删除曲谱 另一首 {{title}}' })).toHaveTextContent('再点确认')
    await user.click(screen.getByRole('button', { name: '删除曲谱 另一首 {{title}}' }))
    expect(onDelete).toHaveBeenCalledTimes(1)
    expect(onDelete).toHaveBeenCalledWith(scores[1])
    expect(onSelect).not.toHaveBeenCalled()
  })

  it('keeps viewer image node, zoom, drag, timer and metronome props when translating', async () => {
    const user = userEvent.setup()
    const timer = { elapsedSeconds: 87, running: false, canFinish: true, onToggle: vi.fn(), onFinish: vi.fn() }
    const metronome = { state: { bpm: 96, beatsPerBar: 3 as const, volume: .4, playing: true, beat: 1, resumeRequired: false }, onToggle: vi.fn(), onStop: vi.fn(), onBpmChange: vi.fn(), onVolumeChange: vi.fn(), onTestSound: vi.fn(), error: 'practice.stop' }
    render(<ScoreViewer title={draft.title} kind="image" src="blob:original" tabDraft={draft} timer={timer} metronome={metronome} onClose={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '切换为原图查看' }))
    const image = screen.getByRole('img')
    const stage = image.parentElement!
    pointer(stage, 'pointerdown', 10, 10)
    pointer(stage, 'pointermove', 40, 25)
    pointer(stage, 'pointerup', 40, 25)
    const transform = image.style.transform
    expect(transform).toBe('translate(30px, 15px) scale(2)')
    const tempo = screen.getByRole('spinbutton', { name: '节拍器速度' })
    await language('en')
    expect(screen.getByRole('img', { name: `${draft.title} enlarged score` })).toBe(image)
    expect(image.style.transform).toBe(transform)
    expect(screen.getByRole('button', { name: 'Switch to fit' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('spinbutton', { name: 'Metronome tempo' })).toBe(tempo)
    expect(tempo).toHaveValue(96)
    expect(screen.getByRole('slider', { name: 'Metronome volume' })).toHaveValue('40')
    expect(screen.getByRole('button', { name: 'Stop metronome' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByText('01:27')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('practice.stop')
    for (const callback of [timer.onToggle, timer.onFinish, metronome.onToggle, metronome.onStop, metronome.onBpmChange]) expect(callback).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Resume' }))
    expect(timer.onToggle).toHaveBeenCalledTimes(1)
    await user.click(screen.getByRole('button', { name: 'Finish & save' }))
    expect(timer.onFinish).toHaveBeenCalledTimes(1)
    const tabs = within(document.querySelector('.score-viewer-tabs')!)
    await user.click(tabs.getByRole('button', { name: 'Guitar TAB' }))
    await language('zh')
    expect(tabs.getByRole('button', { name: '六线谱' })).toHaveAttribute('aria-pressed', 'true')
    await user.click(tabs.getByRole('button', { name: '原谱' }))
    expect(screen.getByRole('img').style.transform).toBe(transform)
  })

  it('keeps a temporary empty BPM input through language and audio-state updates', async () => {
    const onBpmChange = vi.fn()
    const metronome = { state: { bpm: 96, beatsPerBar: 3 as const, volume: .4, playing: true, beat: 1, resumeRequired: false }, onToggle: vi.fn(), onStop: vi.fn(), onBpmChange, onVolumeChange: vi.fn(), onTestSound: vi.fn() }
    const view = render(<ScoreViewer title="原曲名" kind="image" src="blob:score" metronome={metronome} onClose={vi.fn()} />)
    const input = screen.getByRole('spinbutton', { name: '节拍器速度' })
    fireEvent.focus(input)
    fireEvent.change(input, { target: { value: '' } })
    expect(onBpmChange).toHaveBeenLastCalledWith(Number.NaN)
    await language('en')
    view.rerender(<ScoreViewer title="原曲名" kind="image" src="blob:score" metronome={{ ...metronome, state: { ...metronome.state, beat: 2 } }} onClose={vi.fn()} />)
    expect(screen.getByRole('spinbutton', { name: 'Metronome tempo' })).toBe(input)
    expect(input).toHaveValue(null)
    expect(onBpmChange).toHaveBeenCalledTimes(1)
    expect(metronome.onStop).not.toHaveBeenCalled()
    fireEvent.blur(input)
    expect(input).toHaveValue(96)
  })

  it('keeps the PDF page and iframe identity, without reloading it for language changes', async () => {
    const user = userEvent.setup()
    render(<ScoreViewer title="中文练习册" kind="pdf" src="blob:book" pageCount={3} onClose={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '下一页' }))
    const frame = screen.getByTitle('中文练习册 第 2 页')
    await language('en')
    expect(screen.getByText('Page 2 of 3')).toBeInTheDocument()
    expect(screen.getByTitle('中文练习册 · Page 2')).toBe(frame)
    expect(frame).toHaveAttribute('src', 'blob:book#page=2')
    await language('zh')
    expect(screen.getByText('第 2 页 / 共 3 页')).toBeInTheDocument()
  })

  it('keeps numbered notation selected and leaves the draft unchanged', async () => {
    const user = userEvent.setup(), original = JSON.stringify(draft)
    render(<GuitarScorePreview draft={draft} />)
    await user.click(screen.getByRole('button', { name: '简谱' }))
    const list = screen.getByRole('list', { name: '简谱内容' })
    await language('en')
    expect(screen.getByRole('list', { name: 'Numbered notation content' })).toBe(list)
    expect(screen.getByRole('button', { name: 'Numbered notation' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('heading')).toHaveTextContent(draft.title)
    expect(JSON.stringify(draft)).toBe(original)
  })
})

const storyLines = (chapter = 1): ChapterBubble[] => buildChapterScript(chapter, { protagonistName: '小弦 {{name}}', checkInCount: 28 }).map(({ text, copy }, index) => ({ name: `自定义伙伴${index}`, asset: '/partner.png', text, copy }))

describe('story and chest presentation keeps progress, raw names and rewards', () => {
  it('translates all built-in dialogue templates from metadata, preserving custom names and raw untagged text', async () => {
    await language('en')
    for (let chapter = 1; chapter <= 4; chapter++) {
      const lines = storyLines(chapter)
      render(<ChapterInteractionDialog chapter={chapter} lines={lines} onClose={vi.fn()} />)
      fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
      await language('zh')
      lines.forEach((line, index) => expect(document.querySelectorAll('.p13-bubble-text')[index].textContent).toBe(line.name + line.text))
      cleanup()
      await language('en')
      render(<ChapterInteractionDialog chapter={chapter} lines={[...lines, { name: '自定义名字', asset: '/custom.png', text: 'chapter-1-1' }]} onClose={vi.fn()} />)
      fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
      const bubbles = [...document.querySelectorAll('.p13-bubble-text')]
      expect(bubbles).toHaveLength(4)
      lines.forEach((line, index) => {
        expect(bubbles[index].textContent).toContain(line.name)
        expect(bubbles[index].textContent).not.toContain(line.text)
      })
      expect(bubbles[3].textContent).toBe('自定义名字chapter-1-1')
      expect(document.querySelector('.p13-bubbles')?.textContent).toContain('小弦 {{name}}')
      cleanup()
    }
  })

  it('does not restart already revealed, skipped or finished dialogue when language changes', async () => {
    vi.useFakeTimers()
    const onClose = vi.fn(), lines = storyLines()
    render(<ChapterInteractionDialog chapter={1} lines={lines} onClose={onClose} />)
    await act(async () => { vi.advanceTimersByTime(1800) })
    expect(document.querySelectorAll('.p13-bubble')).toHaveLength(2)
    const second = document.querySelectorAll('.p13-bubble')[1]
    await language('en')
    expect(document.querySelectorAll('.p13-bubble')).toHaveLength(2)
    expect(document.querySelectorAll('.p13-bubble')[1]).toBe(second)
    fireEvent.click(screen.getByRole('button', { name: 'Skip' }))
    await language('zh')
    expect(document.querySelectorAll('.p13-bubble')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: '跳过' })).toBeNull()
    expect(screen.getByRole('button', { name: '收下这一章' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    cleanup()
    render(<ChapterInteractionDialog chapter={1} lines={lines} onClose={onClose} />)
    await act(async () => { vi.advanceTimersByTime(3600) })
    await act(async () => { vi.advanceTimersByTime(1800) })
    await language('en')
    expect(screen.getByRole('button', { name: 'Keep this chapter' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull()
  })

  it('keeps finished playback finished and shows all lines with reduced motion', async () => {
    Object.defineProperty(window, 'matchMedia', { configurable: true, value: vi.fn(() => ({ matches: true })) })
    const onClose = vi.fn()
    render(<ChapterInteractionDialog chapter={1} lines={storyLines()} onClose={onClose} />)
    expect(document.querySelectorAll('.p13-bubble')).toHaveLength(3)
    await language('en')
    expect(document.querySelectorAll('.p13-bubble')).toHaveLength(3)
    expect(screen.queryByRole('button', { name: 'Skip' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Keep this chapter' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    Reflect.deleteProperty(window, 'matchMedia')
  })

  it('keeps the chosen replay chapter and custom story text', async () => {
    const user = userEvent.setup(), onClose = vi.fn()
    render(<StoryChaptersDialog chapters={[{ chapter: 2, lines: [{ name: '我的伙伴', asset: '/raw.png', text: '自编中文对白' }] }]} remaining={4} onClose={onClose} />)
    await user.click(screen.getByRole('button', { name: /第 2 章/ }))
    await language('en')
    expect(screen.getByRole('dialog', { name: 'Replay · Chapter 2' })).toBeInTheDocument()
    expect(screen.getByText('自编中文对白')).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Back to chapters' }))
    expect(screen.getByRole('dialog', { name: 'Story chapters' })).toBeInTheDocument()
  })

  it('does not open again on a language change and preserves unknown errors verbatim', async () => {
    const open = vi.fn()
    const chest = { chestState: { pending: { date: '2026-10-18' } }, opening: true, openError: '打开宝箱', openErrorCode: null, open } as unknown as ReturnType<typeof useDailyChest>
    render(<DailyChestEntry chest={chest} />)
    await language('en')
    expect(screen.getByRole('button', { name: 'Opening…' })).toBeDisabled()
    expect(screen.getByRole('status')).toHaveTextContent('打开宝箱')
    expect(open).not.toHaveBeenCalled()
  })

  it.each([
    [new ApiError(409, '打开宝箱'), '打开宝箱'],
    [new Error('practice.stop'), 'practice.stop'],
    [new TypeError('offline'), 'Connect to open your chest. It is saved for you until you reconnect.'],
  ])('keeps error provenance across language changes: %s', async (error, expected) => {
    const onOpened = vi.fn()
    vi.spyOn(practiceApi, 'fetchDailyChest').mockResolvedValue({ date: '2026-10-18', today: null, pending: { date: '2026-10-18', status: 'earned', reward: null, createdAt: '2026-10-18T08:00:00Z', openedAt: null } })
    const open = vi.spyOn(practiceApi, 'openDailyChest').mockRejectedValue(error)
    function Chest() { return <DailyChestEntry chest={useDailyChest({ enabled: true, onOpened })} /> }
    render(<Chest />)
    fireEvent.click(await screen.findByRole('button', { name: '打开宝箱' }))
    await screen.findByRole('status')
    await language('en')
    expect(screen.getByRole('status')).toHaveTextContent(expected)
    expect(open).toHaveBeenCalledTimes(1)
    expect(onOpened).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Open chest' })).toBeEnabled()
  })

  it('preserves the shown reward, quantities, source and Shanghai award time', async () => {
    const user = userEvent.setup(), onClose = vi.fn()
    const result: OpenChestResult = { date: '2026-10-18', openedAt: '2026-10-18T08:00:00Z', reward: { kind: 'item', name: '我的礼物 {{name}}', quantity: 3, source: '自定义来源', awardedAt: '2026-10-18T08:00:00Z' } }
    const original = JSON.stringify(result)
    render(<DailyChestPop result={result} onClose={onClose} />)
    const dialog = screen.getByRole('dialog')
    await language('en')
    expect(screen.getByRole('dialog', { name: 'Today’s surprise chest' })).toBe(dialog)
    expect(dialog).toHaveTextContent('我的礼物 {{name}}')
    expect(dialog).toHaveTextContent('Quantity: 3 items')
    expect(dialog).toHaveTextContent('Source: 自定义来源')
    expect(dialog).toHaveTextContent('16:00')
    expect(onClose).not.toHaveBeenCalled()
    expect(JSON.stringify(result)).toBe(original)
    await user.click(screen.getByRole('button', { name: 'Collect' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })
})
