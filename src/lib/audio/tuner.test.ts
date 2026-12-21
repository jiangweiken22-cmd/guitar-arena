import { describe, expect, it, vi } from 'vitest'
import { estimatePitch, estimatePitchFloat32 } from './pitch-estimator'
import {
  GuitarTunerController,
  TUNER_PERMISSION_DENIED_MESSAGE,
  TUNER_STRINGS,
  computeCentsOffset,
  matchTunerString,
} from './tuner'

function synthesizeToneFloat32(
  frequencyHz: number,
  sampleRate: number,
  length = 4096,
  phase = 0,
  harmonics: readonly [multiplier: number, amplitude: number][] = [
    [1, 0.7],
    [2, 0.35],
    [3, 0.18],
  ],
): Float32Array {
  const buffer = new Float32Array(length)
  for (let index = 0; index < length; index += 1) {
    let sample = 0
    for (const [mult, amp] of harmonics) {
      sample += amp * Math.sin((2 * Math.PI * frequencyHz * mult * index) / sampleRate + phase * mult)
    }
    buffer[index] = sample * 0.6
  }
  return buffer
}

describe('estimatePitchFloat32 高精度基频检测', () => {
  it('保持原 estimatePitch(Uint8Array) 100% 兼容', () => {
    const sampleRate = 48_000
    const pcm = new Uint8Array(4096)
    for (let i = 0; i < pcm.length; i += 1) {
      pcm[i] = Math.round(128 + 90 * Math.sin((2 * Math.PI * 110 * i) / sampleRate))
    }
    const result = estimatePitch(pcm, sampleRate)
    expect(result.frequencyHz).toBeDefined()
    expect(Math.abs((result.frequencyHz ?? 0) - 110)).toBeLessThan(1)
    expect(result.confidence).toBeGreaterThan(0.8)
  })

  it('静音或极弱信号经过 RMS 门限过滤返回 null', () => {
    expect(estimatePitchFloat32(new Float32Array(4096), 48_000)).toBeNull()
    const quiet = new Float32Array(4096)
    for (let i = 0; i < quiet.length; i += 1) {
      quiet[i] = 0.002 * Math.sin((2 * Math.PI * 110 * i) / 48_000)
    }
    expect(estimatePitchFloat32(quiet, 48_000)).toBeNull()
  })

  it('在 fftSize = 4096 下对 6 弦 E2 (82.41 Hz) 达到 ±1 cent 精度', () => {
    for (const sampleRate of [48_000, 44_100]) {
      for (const phase of [0, 0.65, 1.85]) {
        const wave = synthesizeToneFloat32(82.41, sampleRate, 4096, phase)
        const detected = estimatePitchFloat32(wave, sampleRate)
        expect(detected).not.toBeNull()
        const errorCents = Math.abs(1200 * Math.log2((detected ?? 1) / 82.41))
        expect(errorCents).toBeLessThanOrEqual(1)
      }
    }
  })

  it('对全部六根吉他标准弦与高把位泛音均保持 ±1 cent 精度且不发生八度误判', () => {
    for (const target of TUNER_STRINGS) {
      const wave = synthesizeToneFloat32(target.freq, 48_000, 4096, 0.4)
      const detected = estimatePitchFloat32(wave, 48_000)
      expect(detected).not.toBeNull()
      const errorCents = Math.abs(1200 * Math.log2((detected ?? 1) / target.freq))
      expect(errorCents).toBeLessThanOrEqual(1)
    }

    const highNote = synthesizeToneFloat32(880, 48_000, 4096, 0.2)
    const highDetected = estimatePitchFloat32(highNote, 48_000)
    expect(highDetected).not.toBeNull()
    expect(Math.abs(1200 * Math.log2((highDetected ?? 1) / 880))).toBeLessThanOrEqual(1)
  })

  it('超出 70 Hz – 1200 Hz 范围的频率返回 null', () => {
    const subBass = synthesizeToneFloat32(45, 48_000, 4096, 0, [[1, 0.8]])
    const ultraHigh = synthesizeToneFloat32(1500, 48_000, 4096, 0, [[1, 0.8]])
    expect(estimatePitchFloat32(subBass, 48_000)).toBeNull()
    expect(estimatePitchFloat32(ultraHigh, 48_000)).toBeNull()
  })
})

describe('GuitarTunerController 调音器核心逻辑与生命周期', () => {
  it('包含完整标准六弦频率表并支持自动识弦与锁弦模式', () => {
    expect(TUNER_STRINGS.map((item) => [item.code, item.freq])).toEqual([
      ['6E', 82.41],
      ['5A', 110.0],
      ['4D', 146.83],
      ['3G', 196.0],
      ['2B', 246.94],
      ['1E', 329.63],
    ])

    expect(matchTunerString(111.2, 'auto').code).toBe('5A')
    expect(matchTunerString(111.2, 6).code).toBe('6E')
    expect(computeCentsOffset(440, 110)).toBe(50)
    expect(computeCentsOffset(55, 110)).toBe(-50)
  })

  it('通过中值滤波 + EMA 平滑计算音分偏差并在 ±5 cents 内判定已调准', () => {
    const controller = new GuitarTunerController({ medianWindowSize: 5, emaAlpha: 0.5 })

    // 连续输入接近 110 Hz (5A) 的频率，夹杂一帧毛刺，应被中值滤除并保持 inTune
    controller.ingestFrequency(110.0)
    controller.ingestFrequency(110.1)
    controller.ingestFrequency(114.5) // 单帧毛刺
    controller.ingestFrequency(109.95)
    controller.ingestFrequency(110.0)

    const tuned = controller.getState()
    expect(tuned.targetString.code).toBe('5A')
    expect(tuned.inTune).toBe(true)
    expect(tuned.pitchStatus).toBe('in-tune')
    expect(Math.abs(tuned.cents)).toBeLessThanOrEqual(5)

    // 切换锁弦至 3G (196 Hz)，输入偏低频率
    controller.setMode(3)
    const flat3G = 196 * 2 ** (-18 / 1200)
    for (let i = 0; i < 6; i += 1) {
      controller.ingestFrequency(flat3G)
    }
    expect(controller.getState().targetString.code).toBe('3G')
    expect(controller.getState().inTune).toBe(false)
    expect(controller.getState().pitchStatus).toBe('flat')
    expect(controller.getState().cents).toBeLessThan(-10)
  })

  it('无 mediaDevices 或拒绝音频输入权限时优雅降级且不抛异常', async () => {
    const unsupported = new GuitarTunerController({
      getMediaDevices: () => undefined,
    })
    await expect(unsupported.start()).resolves.toBe(false)
    expect(unsupported.getState().listening).toBe(false)
    expect(unsupported.getState().permissionState).toBe('unsupported')
    expect(unsupported.getState().statusMessage).toContain('听音对弦')

    const unlockSpy = vi.fn()
    const denied = new GuitarTunerController({
      getMediaDevices: () => ({
        getUserMedia: () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError')),
      }),
      unlockPlayback: unlockSpy,
    })
    await expect(denied.start()).resolves.toBe(false)
    expect(denied.getState().listening).toBe(false)
    expect(denied.getState().permissionState).toBe('denied')
    expect(denied.getState().statusMessage).toBe(TUNER_PERMISSION_DENIED_MESSAGE)
    expect(unlockSpy).toHaveBeenCalledTimes(1)
  })

  it('start 传递纯净音频约束，stop 与页面隐藏时立即停掉轨道、关闭 AudioContext 并恢复外放会话', async () => {
    const trackStop = vi.fn()
    const contextClose = vi.fn(() => Promise.resolve())
    const contextResume = vi.fn(() => Promise.resolve())
    const unlockSpy = vi.fn()
    const wave82 = synthesizeToneFloat32(82.41, 48_000, 4096)

    let scheduledCallback: (() => void) | null = null
    let visibilityListener: (() => void) | null = null
    let docHidden = false
    let contextState: AudioContextState = 'running'

    const getUserMedia = vi.fn(async () => ({
      getTracks: () => [{ stop: trackStop } as unknown as MediaStreamTrack],
    }) as unknown as MediaStream)

    const controller = new GuitarTunerController({
      getMediaDevices: () => ({ getUserMedia }),
      createAudioContext: () => ({
        get state() {
          return contextState
        },
        sampleRate: 48_000,
        resume: contextResume,
        close: () => {
          contextState = 'closed'
          return contextClose()
        },
        createMediaStreamSource: () => ({
          connect: vi.fn(),
          disconnect: vi.fn(),
        }),
        createAnalyser: () => ({
          fftSize: 2048,
          getFloatTimeDomainData: (target: Float32Array) => {
            target.set(wave82.subarray(0, target.length))
          },
        }),
      }),
      setRepeating: (cb) => {
        scheduledCallback = cb
        return 42
      },
      clearRepeating: vi.fn(),
      document: {
        get hidden() {
          return docHidden
        },
        addEventListener: (_name, cb) => {
          visibilityListener = cb
        },
        removeEventListener: () => {
          visibilityListener = null
        },
      },
      unlockPlayback: unlockSpy,
    })

    const started = await controller.start()
    expect(started).toBe(true)
    expect(getUserMedia).toHaveBeenCalledWith({
      audio: {
        echoCancellation: false,
        noiseSuppression: false,
        autoGainControl: false,
      },
    })
    expect(controller.getState().listening).toBe(true)

    // 触发两帧采样，验证 6E 已调准
    scheduledCallback?.()
    scheduledCallback?.()
    expect(controller.getState().targetString.code).toBe('6E')
    expect(controller.getState().inTune).toBe(true)

    // 模拟切后台 visibilitychange -> 自动停止拾音并恢复外放会话
    docHidden = true
    visibilityListener?.()

    expect(controller.getState().listening).toBe(false)
    expect(trackStop).toHaveBeenCalledTimes(1)
    expect(contextClose).toHaveBeenCalledTimes(1)
    expect(unlockSpy).toHaveBeenCalledTimes(1)
  })
})
