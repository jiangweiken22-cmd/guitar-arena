/**
 * P3 原图查看器测试:点背景关闭/点内容不关闭/适屏原图切换/PDF 翻页步进器/缩放纯函数。
 */

import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { MAX_VIEWER_SCALE, ScoreViewer, clampViewerScale, pinchScaleFrom } from './ScoreViewer'
import type { ScoreDraft } from '../../lib/omr/scoreDraft'

vi.mock('./PdfCanvas', () => ({
  PdfCanvas: ({ title, src, page }: { title: string; src: string; page: number }) => <canvas role="img" aria-label={title} data-source={src} data-page={page} />,
}))

const metronome = {
  state: { bpm: 96, beatsPerBar: 3 as const, volume: 0.4, playing: true, beat: 1, resumeRequired: false },
  onToggle: vi.fn(),
  onStop: vi.fn(),
  onBpmChange: vi.fn(),
  onVolumeChange: vi.fn(),
  onTestSound: vi.fn(),
}

describe('查看器缩放纯函数', () => {
  it('clampViewerScale 限制在 1..MAX;pinchScaleFrom 按指距比例缩放且防除零', () => {
    expect(clampViewerScale(0.5)).toBe(1)
    expect(clampViewerScale(99)).toBe(MAX_VIEWER_SCALE)
    expect(pinchScaleFrom(1, 100, 200)).toBe(2)
    expect(pinchScaleFrom(2, 0, 100)).toBe(2) // 起始距离 0 时保持
    expect(pinchScaleFrom(3, 100, 50)).toBe(1.5)
  })
})

describe('原图查看器(照片)', () => {
  afterEach(() => cleanup())

  it('点背景关闭;点图片不关闭;关闭按钮可点', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<ScoreViewer title="小星星" kind="image" src="blob:score" onClose={onClose} />)

    const dialog = screen.getByRole('dialog', { name: '曲谱放大查看' })
    const img = screen.getByRole('img', { name: '小星星曲谱放大图' })
    fireEvent.click(img) // 点图片本身不关闭
    expect(onClose).not.toHaveBeenCalled()

    await user.click(screen.getByRole('button', { name: '关闭曲谱放大' }))
    expect(onClose).toHaveBeenCalledTimes(1)

    fireEvent.click(dialog) // 点背景关闭
    expect(onClose).toHaveBeenCalledTimes(2)
  })

  it('适屏/原图切换按钮切换 aria-pressed 与文案', async () => {
    const user = userEvent.setup()
    render(<ScoreViewer title="小星星" kind="image" src="blob:score" onClose={() => undefined} />)

    const toggle = screen.getByRole('button', { name: '切换为原图查看' })
    expect(toggle).toHaveAttribute('aria-pressed', 'false')
    await user.click(toggle)
    expect(screen.getByRole('button', { name: '切换为适屏查看' })).toHaveAttribute('aria-pressed', 'true')
  })

  it('双指捏合触发缩放(pointer events)', () => {
    // jsdom 没有 PointerEvent:用 Event + 手动挂属性模拟两指捏合
    const firePointer = (node: Element, type: string, props: { pointerId: number; clientX: number; clientY: number }) => {
      const event = new Event(type, { bubbles: true, cancelable: true })
      Object.assign(event, props)
      fireEvent(node, event)
    }
    render(<ScoreViewer title="小星星" kind="image" src="blob:score" onClose={() => undefined} />)
    const dialog = screen.getByRole('dialog', { name: '曲谱放大查看' })
    const stage = dialog.querySelector('.score-viewer-stage')!
    const img = screen.getByRole('img', { name: '小星星曲谱放大图' })
    expect(img.style.transform).toBe('')

    firePointer(stage, 'pointerdown', { pointerId: 1, clientX: 0, clientY: 0 })
    firePointer(stage, 'pointerdown', { pointerId: 2, clientX: 100, clientY: 0 })
    firePointer(stage, 'pointermove', { pointerId: 2, clientX: 200, clientY: 0 })
    expect(img.style.transform).toContain('scale(2)')

    // 捏合放大后单指拖动平移
    firePointer(stage, 'pointerup', { pointerId: 1, clientX: 0, clientY: 0 })
    firePointer(stage, 'pointerup', { pointerId: 2, clientX: 200, clientY: 0 })
    firePointer(stage, 'pointerdown', { pointerId: 3, clientX: 10, clientY: 10 })
    firePointer(stage, 'pointermove', { pointerId: 3, clientX: 40, clientY: 25 })
    expect(img.style.transform).toContain('translate(30px, 15px)')
    firePointer(stage, 'pointerup', { pointerId: 3, clientX: 40, clientY: 25 })
  })

  it('沉浸底栏显示并操作练习页传入的同一个真实节拍器状态', async () => {
    const user = userEvent.setup()
    render(<ScoreViewer title="小星星" kind="image" src="blob:score" metronome={metronome} onClose={() => undefined} />)

    expect(screen.getByRole('button', { name: '停止节拍器' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('spinbutton', { name: '节拍器速度' })).toHaveValue(96)
    expect(screen.getByRole('slider', { name: '节拍器音量' })).toHaveValue('40')
    expect(screen.queryByText('演示')).toBeNull()

    await user.click(screen.getByRole('button', { name: '停止节拍器' }))
    await user.click(screen.getByRole('button', { name: '节拍器加速' }))
    fireEvent.change(screen.getByRole('slider', { name: '节拍器音量' }), { target: { value: '0' } })

    expect(metronome.onToggle).toHaveBeenCalledTimes(1)
    expect(metronome.onBpmChange).toHaveBeenCalledWith(101)
    expect(metronome.onVolumeChange).toHaveBeenCalledWith(0)
  })

  it('关闭沉浸看谱时停止共享节拍器', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<ScoreViewer title="小星星" kind="image" src="blob:score" metronome={metronome} onClose={onClose} />)

    await user.click(screen.getByRole('button', { name: '返回练习' }))

    expect(metronome.onStop).toHaveBeenCalledTimes(1)
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('清空沉浸节拍器 BPM 输入时不把空字符串转换成 0', () => {
    const onBpmChange = vi.fn()
    render(<ScoreViewer title="小星星" kind="image" src="blob:score" metronome={{ ...metronome, onBpmChange }} onClose={() => undefined} />)
    fireEvent.change(screen.getByRole('spinbutton', { name: '节拍器速度' }), { target: { value: '' } })
    expect(onBpmChange).toHaveBeenCalledWith(Number.NaN)
  })

  it('工具区可独立通过键盘聚焦，保留内部节拍器操作且不触发背景关闭', async () => {
    const onClose = vi.fn()
    const onToggle = vi.fn()
    const user = userEvent.setup()
    render(<ScoreViewer title="小星星" kind="image" src="blob:score" metronome={{ ...metronome, onToggle }} onClose={onClose} />)
    const tools = screen.getByRole('region', { name: '曲谱练习工具' })
    expect(tools).toHaveAttribute('tabindex', '0')
    tools.focus()
    expect(tools).toHaveFocus()
    await user.tab()
    expect(within(tools).getByRole('button', { name: '停止节拍器' })).toHaveFocus()
    await user.keyboard('{Enter}')
    expect(onToggle).toHaveBeenCalledTimes(1)
    expect(onClose).not.toHaveBeenCalled()
  })
})

describe('查看器焦点契约(与 AppDialog 对齐)', () => {
  afterEach(() => cleanup())

  it('打开后初始焦点落在弹窗内;Escape 关闭,卸载后焦点回到触发按钮', async () => {
    const user = userEvent.setup()
    function Harness() {
      const [open, setOpen] = React.useState(false)
      return <>
        <button type="button" onClick={() => setOpen(true)}>打开曲谱</button>
        {open && <ScoreViewer title="小星星" kind="image" src="blob:score" onClose={() => setOpen(false)} />}
      </>
    }
    render(<Harness />)
    const trigger = screen.getByRole('button', { name: '打开曲谱' })
    await user.click(trigger)

    const dialog = screen.getByRole('dialog', { name: '曲谱放大查看' })
    expect(dialog.contains(document.activeElement)).toBe(true)
    expect(document.activeElement).not.toBe(trigger)

    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog', { name: '曲谱放大查看' })).toBeNull()
    await waitFor(() => expect(trigger).toHaveFocus())
  })

  it('Tab 从末尾回卷到开头,Shift+Tab 从开头回卷到末尾,焦点不逃出弹窗', async () => {
    const user = userEvent.setup()
    render(<ScoreViewer title="小星星" kind="image" src="blob:score" metronome={metronome} onClose={() => undefined} />)

    const first = screen.getByRole('button', { name: '返回练习' })
    const last = screen.getByRole('slider', { name: '节拍器音量' })
    expect(first).toHaveFocus() // 初始焦点 = 弹窗内第一个可聚焦控件

    last.focus()
    await user.tab()
    expect(first).toHaveFocus()

    await user.tab({ shift: true })
    expect(last).toHaveFocus()
    // 背景/文档级元素不得抢到焦点
    expect(screen.getByRole('button', { name: '关闭曲谱放大' })).not.toHaveFocus()
  })
})

describe('原图查看器(PDF)', () => {
  afterEach(() => cleanup())

  it('逐页查看:页码显示与上一页/下一页步进器驱动画布页码', async () => {
    const user = userEvent.setup()
    render(<ScoreViewer title="练习册" kind="pdf" src="blob:book" pageCount={3} onClose={() => undefined} />)

    expect(screen.getByText('第 1 页 / 共 3 页')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '练习册 第 1 页' })).toHaveAttribute('data-page', '1')
    expect(screen.getByRole('button', { name: '上一页' })).toBeDisabled()

    await user.click(screen.getByRole('button', { name: '下一页' }))
    expect(screen.getByText('第 2 页 / 共 3 页')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '练习册 第 2 页' })).toHaveAttribute('data-page', '2')

    await user.click(screen.getByRole('button', { name: '下一页' }))
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled() // 最后一页

    await user.click(screen.getByRole('button', { name: '上一页' }))
    expect(screen.getByText('第 2 页 / 共 3 页')).toBeInTheDocument()
  })

  it('PDF 不显示适屏/原图切换(翻页由步进器负责)', () => {
    render(<ScoreViewer title="练习册" kind="pdf" src="blob:book" pageCount={2} onClose={() => undefined} />)
    expect(screen.queryByRole('button', { name: /切换为/ })).toBeNull()
    expect(screen.getByRole('button', { name: '关闭曲谱放大' })).toBeInTheDocument()
  })
})

describe('沉浸查看器滚动锁与谱面切换', () => {
  afterEach(() => cleanup())

  const tabDraft: ScoreDraft = {
    title: '小星星',
    tuning: 'standard',
    events: [
      { id: 'n1', bar: 1, beat: 1, kind: 'note', strings: [1], frets: [0], confidence: 1 },
      { id: 'n2', bar: 1, beat: 2, kind: 'note', strings: [1], frets: [2], confidence: 1 },
    ],
  }

  it('查看器打开期间锁定页面滚动,卸载(退出沉浸)后恢复', () => {
    const { unmount } = render(<ScoreViewer title="小星星" kind="image" src="blob:score" onClose={() => undefined} />)
    expect(document.body.style.overflow).toBe('hidden')
    unmount()
    expect(document.body.style.overflow).toBe('')
  })

  it('草稿带六线谱事件时显示「原谱/六线谱」切换;切到六线谱后隐藏原图与缩放控件', async () => {
    const user = userEvent.setup()
    render(<ScoreViewer title="小星星" kind="image" src="blob:score" tabDraft={tabDraft} onClose={() => undefined} />)

    const tabs = screen.getByRole('group', { name: '谱面视图' })
    expect(within(tabs).getByRole('button', { name: '原谱' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('img', { name: '小星星曲谱放大图' })).toBeInTheDocument()

    await user.click(within(tabs).getByRole('button', { name: '六线谱' }))
    expect(within(tabs).getByRole('button', { name: '六线谱' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.queryByRole('img', { name: '小星星曲谱放大图' })).toBeNull()
    expect(screen.getByRole('table', { name: '六线谱' })).toBeInTheDocument()
    // 原图缩放/适屏控件只服务原谱视图
    expect(screen.queryByRole('button', { name: '放大' })).toBeNull()
    expect(screen.queryByRole('button', { name: /切换为/ })).toBeNull()

    await user.click(within(tabs).getByRole('button', { name: '原谱' }))
    expect(screen.getByRole('img', { name: '小星星曲谱放大图' })).toBeInTheDocument()
  })

  it('草稿无事件或不传草稿:单谱种,诚实隐藏谱面切换', () => {
    render(<ScoreViewer title="小星星" kind="image" src="blob:score" tabDraft={{ ...tabDraft, events: [] }} onClose={() => undefined} />)
    expect(screen.queryByRole('group', { name: '谱面视图' })).toBeNull()

    cleanup()
    render(<ScoreViewer title="小星星" kind="image" src="blob:score" onClose={() => undefined} />)
    expect(screen.queryByRole('group', { name: '谱面视图' })).toBeNull()
  })
})
