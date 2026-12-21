import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, putRecord } from './lib/db'
import { seedCurrentScoreForTest } from './test/seedScore'
import { MetronomeController } from './lib/audio/metronome'
import { mockApiFetch } from './test/mockAuth'
import i18n from './i18n'

describe('看谱计时练习流程', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('ken')
    localStorage.removeItem('tingxian:metronome:ken')
    await i18n.changeLanguage('zh')
    await seedCurrentScoreForTest()
  })

  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('练习页节拍器固定控件随显示语言切换', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByRole('heading', { name: '看着谱，练起来' })
    await act(async () => { await i18n.changeLanguage('en') })

    expect(screen.getByRole('region', { name: 'Metronome' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: 'Metronome voice' })).toBeInTheDocument()
    expect(screen.getByRole('group', { name: 'Beat: 0/4' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Start metronome' })).toBeInTheDocument()
    expect(screen.getByRole('slider', { name: 'Metronome volume' })).toBeInTheDocument()
  })

  it('known metronome errors follow the locale while unknown Error messages remain literal', async () => {
    const start = vi.spyOn(MetronomeController.prototype, 'start')
      .mockRejectedValueOnce(new Error('当前浏览器不支持节拍器声音。'))
      .mockRejectedValueOnce(new Error('audioUnsupported'))
      .mockRejectedValueOnce(new Error('toString'))
    const user = userEvent.setup()
    try {
      render(<App />)
      await screen.findByRole('heading', { name: '每天，听见一点进步' })
      await user.click(screen.getAllByRole('button', { name: '练习' })[0])
      await screen.findByRole('heading', { name: '看着谱，练起来' })
      await user.click(screen.getByRole('button', { name: '开始节拍器' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('当前浏览器不支持节拍器声音。')
      await act(async () => { await i18n.changeLanguage('en') })
      expect(screen.getByRole('alert')).toHaveTextContent('This browser does not support metronome sound.')
      await user.click(screen.getByRole('button', { name: 'Start metronome' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('audioUnsupported')
      await act(async () => { await i18n.changeLanguage('zh') })
      expect(screen.getByRole('alert')).toHaveTextContent('audioUnsupported')
      await user.click(screen.getByRole('button', { name: '开始节拍器' }))
      expect(await screen.findByRole('alert')).toHaveTextContent('toString')
    } finally { start.mockRestore() }
  })

  it('keeps an empty BPM draft through language and beat updates, then restores the accepted value on blur', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    await screen.findByRole('heading', { name: '看着谱，练起来' })
    const input = screen.getByRole('spinbutton', { name: '节拍器速度' })
    await user.clear(input)
    expect(input).toHaveValue(null)
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('spinbutton', { name: 'Metronome tempo' })).toBe(input)
    expect(input).toHaveValue(null)
    // Changing meter emits a new controller state without stealing input focus.
    fireEvent.change(screen.getByRole('combobox', { name: 'Metronome time signature' }), { target: { value: '3' } })
    expect(input).toHaveValue(null)
    await user.tab()
    expect(input).toHaveValue(100)
    await user.clear(input)
    await user.type(input, '101')
    await user.tab()
    expect(input).toHaveValue(101)
    expect(JSON.parse(localStorage.getItem('tingxian:metronome:ken')!)).toMatchObject({ bpm: 101, beatsPerBar: 3 })
  })

  it('首页主操作进入看谱计时练习，不请求麦克风', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    // 首页点开主线关卡节点后唯一主按钮命名为「开始今日练习」
    await user.click(screen.getByRole('button', { name: '今日弹奏' }))
    await user.click(screen.getByRole('button', { name: '开始今日练习' }))

    expect(await screen.findByRole('heading', { name: '看着谱，练起来' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '开始计时' })).toBeInTheDocument()
    expect(screen.queryByText(/跟弹|开始校准|监听中|麦克风/)).toBeNull()
  })

  it('练习页提供上传曲谱和视频点评，但不暴露实时识别入口', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    expect(await screen.findByRole('heading', { name: '看着谱，练起来' })).toBeInTheDocument()
    // 「上传新曲谱」在谱面卡工具组(无谱时为空态卡主按钮),底部卡带按原型只放视频/海报/我的曲子
    expect(screen.getAllByRole('button', { name: /上传新曲谱/ })[0]).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /上传弹奏视频/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '开始跟弹' })).toBeNull()
  })

  it('切离练习页时释放唯一节拍器实例', async () => {
    const destroy = vi.spyOn(MetronomeController.prototype, 'destroy')
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    expect(await screen.findByRole('heading', { name: '看着谱，练起来' })).toBeInTheDocument()
    await user.click(screen.getAllByRole('button', { name: '首页' })[0])

    expect(destroy).toHaveBeenCalledTimes(1)
  })

  it('技能页把自动点亮说明为视频或老师复核，不再声称麦克风核验', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])

    expect(await screen.findByText(/自动识别的技巧只作为练习提示/)).toBeInTheDocument()
    expect(screen.queryByText(/麦克风可核验|当前麦克风/)).toBeNull()
  })

  it('不同曲谱使用独立计时，切曲后不继承上一首的时长', async () => {
    const user = userEvent.setup()
    window.localStorage.setItem('tingxian-practice-timer:ken:score-a', JSON.stringify({ startedAt: null, accumulatedMs: 65_000, running: false }))
    await putRecord('scores', {
      id: 'current', title: '曲子 A', sourceFileName: 'a.png', scoreKey: 'score-a',
      draft: { title: '曲子 A', tuning: 'standard', events: [] }, createdAt: '2026-09-12T00:00:00.000Z',
      detectedTechniqueIds: [], verifiableTechniqueIds: [],
    })

    const first = render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    expect(await screen.findByText('01:05')).toBeInTheDocument()
    first.unmount()

    await putRecord('scores', {
      id: 'current', title: '曲子 B', sourceFileName: 'b.png', scoreKey: 'score-b',
      draft: { title: '曲子 B', tuning: 'standard', events: [] }, createdAt: '2026-09-12T00:01:00.000Z',
      detectedTechniqueIds: [], verifiableTechniqueIds: [],
    })
    render(<App />)
    // P12:刷新保留当前页,重渲染后直接落在练习页,无需先回首页
    await screen.findByRole('heading', { name: '看着谱，练起来' })
    expect(await screen.findByText('00:00')).toBeInTheDocument()
  })

  it('只展示服务端已发布的角色数拍包，并保留标准点音作为默认与回退', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/metronome/voice-packs' && method === 'GET') {
        return new Response(JSON.stringify({
          voicePacks: [{
            id: 'pangda-clear-v1', name: '胖哒清晰数拍', characterId: 'pangda', version: 1,
            samples: [
              { beat: 1, text: '一', url: '/media/voice-packs/pangda/one.mp3', durationMs: 180 },
              { beat: 2, text: '二', url: '/media/voice-packs/pangda/two.mp3', durationMs: 180 },
              { beat: 3, text: '三', url: '/media/voice-packs/pangda/three.mp3', durationMs: 180 },
              { beat: 4, text: '四', url: '/media/voice-packs/pangda/four.mp3', durationMs: 180 },
            ],
          }],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return undefined
    })
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    const selector = await screen.findByRole('combobox', { name: '节拍器音色' })
    expect(selector).toHaveValue('standard')
    expect(within(selector).getByRole('option', { name: '胖哒清晰数拍' })).toBeInTheDocument()
  })

  it('节拍器显示与拍号同步的逐拍指示器', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    const beats = await screen.findByRole('group', { name: '当前节拍：0/4' })
    expect(beats.querySelectorAll('.practice-metro-beat')).toHaveLength(4)
    expect(beats.querySelectorAll('.practice-metro-beat.is-active')).toHaveLength(0)
  })

  it('BPM 输入临时清空可编辑，失焦恢复已接受速度，仍支持逐 1 调整', async () => {
    const user = userEvent.setup()
    localStorage.removeItem('tingxian:metronome:ken')
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '练习' })[0])
    const input = await screen.findByRole('spinbutton', { name: '节拍器速度' })
    expect(input).toHaveValue(100)
    fireEvent.change(input, { target: { value: '' } })
    expect(input).toHaveValue(null)
    fireEvent.blur(input)
    expect(input).toHaveValue(100)
    fireEvent.change(input, { target: { value: '101' } })
    expect(input).toHaveValue(101)
  })
})
