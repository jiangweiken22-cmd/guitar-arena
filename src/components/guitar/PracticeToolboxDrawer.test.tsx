import React from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as guitarAudio from '../../lib/guitarAudio'
import { GuitarTunerController, TUNER_PERMISSION_DENIED_MESSAGE } from '../../lib/audio/tuner'
import { MetronomeController } from '../../lib/audio/metronome'
import { PracticeToolboxDrawer } from './PracticeToolboxDrawer'

describe('PracticeToolboxDrawer 节拍器与调音器工具箱', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  afterEach(() => {
    cleanup()
    vi.restoreAllMocks()
  })

  it('默认打开节拍器分段，支持 BPM ±5、拍号胶囊、语音包加载与本地持久化', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    const onOpenSoundLab = vi.fn()
    const metro = new MetronomeController({
      createContext: () =>
        ({
          state: 'running',
          currentTime: 0,
          resume: () => Promise.resolve(),
          close: () => Promise.resolve(),
          addEventListener: vi.fn(),
          removeEventListener: vi.fn(),
          createOscillator: () => ({
            type: 'triangle',
            frequency: { value: 880, setValueAtTime: vi.fn() },
            connect: vi.fn(),
            start: vi.fn(),
            stop: vi.fn(),
            addEventListener: vi.fn(),
          }),
          createGain: () => ({
            gain: {
              value: 1,
              setValueAtTime: vi.fn(),
              exponentialRampToValueAtTime: vi.fn(),
            },
            connect: vi.fn(),
          }),
          destination: {},
        }) as unknown as AudioContext,
    })

    render(
      <PracticeToolboxDrawer
        username="ken"
        onClose={onClose}
        onOpenSoundLab={onOpenSoundLab}
        metronomeController={metro}
        loadVoicePacks={() =>
          Promise.resolve([
            {
              id: 'pack-hero',
              name: '元气伙伴数拍',
              characterId: 'hero',
              version: 1,
              samples: [
                { beat: 1, text: '1', url: '/1.mp3', durationMs: 120 },
                { beat: 2, text: '2', url: '/2.mp3', durationMs: 120 },
                { beat: 3, text: '3', url: '/3.mp3', durationMs: 120 },
                { beat: 4, text: '4', url: '/4.mp3', durationMs: 120 },
              ],
            },
          ])
        }
      />,
    )

    expect(screen.getByRole('dialog', { name: '练琴工具箱' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '节拍器' })).toBeInTheDocument()
    expect(await screen.findByRole('option', { name: '元气伙伴数拍' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '加快速度 5 BPM' }))
    expect(screen.getByLabelText('节拍速度 BPM')).toHaveValue(105)

    await user.click(screen.getByRole('button', { name: '3/4' }))
    const saved = JSON.parse(window.localStorage.getItem('tingxian:metronome:ken') ?? '{}') as {
      bpm?: number
      beatsPerBar?: number
    }
    expect(saved.bpm).toBe(105)
    expect(saved.beatsPerBar).toBe(3)

    await user.click(screen.getByRole('button', { name: /开始打拍/ }))
    expect(screen.getByRole('button', { name: /停止/ })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /停止/ }))

    await user.click(screen.getByRole('button', { name: /吉他声音实验室/ }))
    expect(onOpenSoundLab).toHaveBeenCalledTimes(1)

    await metro.destroy()
  })

  it('支持默认打开调音器分段：点弦播放标准音参考、切换锁弦、展示三态音分表盘与无权限优雅降级', async () => {
    const user = userEvent.setup()
    const unlockSpy = vi.spyOn(guitarAudio, 'unlockGuitarAudio').mockReturnValue(true)
    const playNoteSpy = vi.spyOn(guitarAudio, 'playGuitarNote').mockReturnValue(true)

    const tuner = new GuitarTunerController({
      getMediaDevices: () => ({
        getUserMedia: () => Promise.reject(new Error('denied')),
      }),
      medianWindowSize: 3,
      emaAlpha: 1,
    })

    render(
      <PracticeToolboxDrawer
        defaultTab="tuner"
        onClose={vi.fn()}
        tunerController={tuner}
      />,
    )

    expect(screen.getByRole('region', { name: '调音器' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '自动识弦' })).toHaveAttribute('aria-pressed', 'true')

    // 点击 6E 琴弦按钮播放吉他标准音
    await user.click(screen.getByRole('button', { name: /标准音参考 6E/ }))
    expect(unlockSpy).toHaveBeenCalled()
    expect(playNoteSpy).toHaveBeenCalledWith(6, 0)

    // 关闭自动识弦后点按 2B 锁定第 2 弦
    await user.click(screen.getByRole('button', { name: '自动识弦' }))
    expect(screen.getByRole('button', { name: '自动识弦' })).toHaveAttribute('aria-pressed', 'false')
    await user.click(screen.getByRole('button', { name: /标准音参考 2B/ }))
    expect(playNoteSpy).toHaveBeenCalledWith(2, 0)
    expect(screen.getByText('已锁 2B 弦')).toBeInTheDocument()

    // 验证偏低 / 已调准 / 偏高 三态文案呈现
    act(() => {
      tuner.setMode('auto')
      tuner.ingestFrequency(108.0)
      tuner.ingestFrequency(108.0)
      tuner.ingestFrequency(108.0)
    })
    expect(screen.getByText('琴音偏低')).toBeInTheDocument()

    act(() => {
      tuner.ingestFrequency(110.0)
      tuner.ingestFrequency(110.0)
      tuner.ingestFrequency(110.0)
    })
    expect(screen.getByText('已调准')).toBeInTheDocument()

    act(() => {
      tuner.ingestFrequency(112.5)
      tuner.ingestFrequency(112.5)
      tuner.ingestFrequency(112.5)
    })
    expect(screen.getByText('琴音偏高')).toBeInTheDocument()

    // 点击开启拾音调弦，权限被拒绝时优雅降级提示
    await user.click(screen.getByRole('button', { name: '开启拾音调弦' }))
    expect(await screen.findByText(TUNER_PERMISSION_DENIED_MESSAGE)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '开启拾音调弦' })).toHaveAttribute('aria-pressed', 'false')
  })

  it('严格遵守诚实文案与年龄中性规范', async () => {
    const user = userEvent.setup()
    render(
      <PracticeToolboxDrawer
        onClose={vi.fn()}
        onOpenSoundLab={vi.fn()}
        loadVoicePacks={() => Promise.resolve([])}
      />,
    )

    const forbidden = [
      ['麦克', '风'].join(''),
      ['校', '准'].join(''),
      ['实时', '识别'].join(''),
      ['实时', '跟弹'].join(''),
      ['录', '音'].join(''),
      ['小朋', '友'].join(''),
      ['宝', '宝'].join(''),
    ]

    const collectVisibleAndAriaCopy = () => {
      const dialog = screen.getByRole('dialog', { name: '练琴工具箱' })
      const attrs: string[] = [dialog.textContent ?? '']
      dialog.querySelectorAll('*').forEach((el) => {
        const aria = el.getAttribute('aria-label')
        const title = el.getAttribute('title')
        if (aria) attrs.push(aria)
        if (title) attrs.push(title)
      })
      return attrs.join(' ')
    }

    const metroCopy = collectVisibleAndAriaCopy()
    for (const word of forbidden) {
      expect(metroCopy).not.toContain(word)
    }

    await user.click(screen.getByRole('tab', { name: /调音器/ }))
    const tunerCopy = collectVisibleAndAriaCopy()
    for (const word of forbidden) {
      expect(tunerCopy).not.toContain(word)
    }
    fireEvent.keyDown(document, { key: 'Escape' })
  })
})
