/**
 * iOS / 移动端真机音频会话破冰工具：
 * 1. iOS 17+ Safari：将 navigator.audioSession.type 设为 'playback'，绕过侧边静音拨片；
 * 2. 旧版 iOS WebKit：首次用户手势内用内存生成的 40ms 静音 16-bit PCM WAV 驱动单例
 *    HTMLAudioElement.play()，激活系统 AVAudioSession Playback 通道；
 * 3. jsdom / 无音频环境下静默兜底，绝不抛错也不产生未捕获 Promise 拒绝。
 */

let silentAudioElement: HTMLAudioElement | null = null
let silentWavUri: string | null = null
let htmlAudioUnlocked = false

function isJsdomEnvironment(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent ?? '')
}

function bytesToBase64(bytes: Uint8Array): string {
  if (typeof btoa === 'function') {
    let binary = ''
    const chunkSize = 0x8000
    for (let offset = 0; offset < bytes.length; offset += chunkSize) {
      const slice = bytes.subarray(offset, offset + chunkSize)
      binary += String.fromCharCode(...slice)
    }
    return btoa(binary)
  }
  const maybeBuffer = (globalThis as typeof globalThis & { Buffer?: { from(input: Uint8Array): { toString(encoding: string): string } } }).Buffer
  if (maybeBuffer) return maybeBuffer.from(bytes).toString('base64')
  return ''
}

/** 将 [-1, 1] 浮点单声道 PCM 样本编码为标准 16-bit PCM WAV DataURI。 */
export function encodePcm16WavDataUri(samples: Float32Array, sampleRate: number): string {
  const numSamples = samples.length
  const dataBytes = numSamples * 2
  const buffer = new ArrayBuffer(44 + dataBytes)
  const view = new DataView(buffer)

  const writeAscii = (offset: number, text: string) => {
    for (let index = 0; index < text.length; index += 1) {
      view.setUint8(offset + index, text.charCodeAt(index))
    }
  }

  writeAscii(0, 'RIFF')
  view.setUint32(4, 36 + dataBytes, true)
  writeAscii(8, 'WAVE')
  writeAscii(12, 'fmt ')
  view.setUint32(16, 16, true) // PCM header size
  view.setUint16(20, 1, true) // PCM format
  view.setUint16(22, 1, true) // mono
  view.setUint32(24, sampleRate, true)
  view.setUint32(28, sampleRate * 2, true) // byte rate
  view.setUint16(32, 2, true) // block align
  view.setUint16(34, 16, true) // bits per sample
  writeAscii(36, 'data')
  view.setUint32(40, dataBytes, true)

  let byteOffset = 44
  for (let index = 0; index < numSamples; index += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[index] ?? 0))
    view.setInt16(byteOffset, clamped < 0 ? Math.round(clamped * 0x8000) : Math.round(clamped * 0x7fff), true)
    byteOffset += 2
  }

  return `data:audio/wav;base64,${bytesToBase64(new Uint8Array(buffer))}`
}

function getSilentWavDataUri(): string {
  if (!silentWavUri) {
    // 40ms @ 8000 Hz = 320 samples of silence
    silentWavUri = encodePcm16WavDataUri(new Float32Array(320), 8000)
  }
  return silentWavUri
}

/**
 * 同步解锁移动端 Playback 音频会话（须在用户手势调用栈内同步触发）。
 */
export function unlockPlaybackAudioSession(): void {
  try {
    const nav = typeof navigator !== 'undefined'
      ? (navigator as Navigator & { audioSession?: { type: string } })
      : undefined
    if (nav?.audioSession && nav.audioSession.type !== 'playback') {
      nav.audioSession.type = 'playback'
    }
  } catch {
    // 部分浏览器不支持或限制修改 navigator.audioSession
  }

  if (htmlAudioUnlocked) return
  if (typeof window === 'undefined' || typeof Audio === 'undefined' || isJsdomEnvironment()) return

  try {
    if (!silentAudioElement) {
      const element = new Audio(getSilentWavDataUri())
      element.preload = 'auto'
      element.volume = 1
      element.setAttribute('playsinline', '')
      ;(element as HTMLAudioElement & { playsInline?: boolean }).playsInline = true
      silentAudioElement = element
    }
    const result = silentAudioElement.play()
    if (result && typeof result.then === 'function') {
      void result.then(() => {
        htmlAudioUnlocked = true
      }).catch(() => undefined)
    } else {
      htmlAudioUnlocked = true
    }
  } catch {
    // 静默兜底，绝不阻塞主流程
  }
}
