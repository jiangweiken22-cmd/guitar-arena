/** MiniMax synchronous TTS for reviewed, pre-generated metronome voice packs. */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

import { getEffectiveValue, getSecretValue } from './config-center.mjs'
import { assertAiNotPaused, recordKimiCall, redactKimiText } from './kimi.mjs'

export const MINIMAX_SPEECH_ENDPOINT_PATH = '/v1/t2a_v2'
export const MINIMAX_SPEECH_DEFAULT_MODEL = 'speech-2.8-turbo'
export const MINIMAX_SPEECH_DEFAULT_BASE_URL = 'https://api.minimaxi.com'
export const MINIMAX_SPEECH_MAX_AUDIO_BYTES = 1024 * 1024
const MINIMAX_SPEECH_TIMEOUT_MS = 60_000
const PACK_KEY_RE = /^[A-Za-z0-9_-]{2,64}$/

export class MinimaxSpeechError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'MinimaxSpeechError'
    this.code = code
  }
}

function sha256(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest('hex')
}

export function minimaxSpeechConfig(env = process.env, db = null) {
  const fromCenter = (key) => {
    if (!db) return undefined
    try { return getEffectiveValue(db, key, env) } catch { return undefined }
  }
  let apiKey = String(env.MINIMAX_API_KEY ?? '').trim()
  if (!apiKey && db) {
    try { apiKey = getSecretValue(db, 'minimax.apiKey', env) ?? '' } catch { apiKey = '' }
  }
  return {
    apiKey,
    baseUrl: String(String(env.MINIMAX_BASE_URL ?? '').trim() || fromCenter('minimax.baseUrl') || MINIMAX_SPEECH_DEFAULT_BASE_URL).replace(/\/+$/, ''),
    model: String(String(env.MINIMAX_SPEECH_MODEL ?? '').trim() || fromCenter('minimax.speechModel') || MINIMAX_SPEECH_DEFAULT_MODEL),
  }
}

/** A real MPEG audio frame is required; an ID3 tag alone is not playable audio. */
export function isMp3Audio(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 8) return false
  let start = 0
  if (bytes.subarray(0, 3).toString('ascii') === 'ID3') {
    if (bytes.length < 10 || [...bytes.subarray(6, 10)].some((value) => value > 0x7f)) return false
    start = 10 + ((bytes[6] << 21) | (bytes[7] << 14) | (bytes[8] << 7) | bytes[9])
  }
  for (let index = start; index + 3 < Math.min(bytes.length, start + 65_536); index += 1) {
    if (bytes[index] !== 0xff || (bytes[index + 1] & 0xe0) !== 0xe0) continue
    const version = (bytes[index + 1] >> 3) & 0x03
    const layer = (bytes[index + 1] >> 1) & 0x03
    const bitrate = (bytes[index + 2] >> 4) & 0x0f
    const sampleRate = (bytes[index + 2] >> 2) & 0x03
    if (version !== 1 && layer !== 0 && bitrate !== 0 && bitrate !== 15 && sampleRate !== 3) return true
  }
  return false
}

function normalizeAudio(data, { minDurationMs, maxDurationMs }) {
  const hex = data?.data?.audio
  if (data?.data?.status !== 2 || typeof hex !== 'string' || hex.length === 0 || hex.length % 2 !== 0 || !/^[0-9a-f]+$/i.test(hex)) {
    throw new MinimaxSpeechError('MINIMAX_BAD_OUTPUT', 'MiniMax 响应缺少完整的十六进制音频')
  }
  if (hex.length > MINIMAX_SPEECH_MAX_AUDIO_BYTES * 2) {
    throw new MinimaxSpeechError('ASSET_TOO_LARGE', 'MiniMax 数拍音频超过大小上限')
  }
  const bytes = Buffer.from(hex, 'hex')
  if (!isMp3Audio(bytes)) throw new MinimaxSpeechError('MINIMAX_BAD_OUTPUT', 'MiniMax 返回的数拍音频不是有效 MP3')
  const info = data?.extra_info ?? {}
  if (info.audio_format !== undefined && info.audio_format !== 'mp3') {
    throw new MinimaxSpeechError('MINIMAX_BAD_OUTPUT', 'MiniMax 返回的数拍音频格式不是 MP3')
  }
  if (Number.isInteger(info.audio_size) && info.audio_size !== bytes.length) {
    throw new MinimaxSpeechError('MINIMAX_BAD_OUTPUT', 'MiniMax 返回的数拍音频大小与元数据不一致')
  }
  const durationMs = Number(info.audio_length)
  if (!Number.isFinite(durationMs) || durationMs < minDurationMs || durationMs > maxDurationMs) {
    throw new MinimaxSpeechError('MINIMAX_BAD_OUTPUT', `MiniMax 返回的数拍音频时长不在 ${minDurationMs}-${maxDurationMs} 毫秒内`)
  }
  return { bytes, durationMs: Math.round(durationMs) }
}

export function createMinimaxSpeechProvider(options = {}) {
  const { db = null, env = process.env, fetchImpl, timeoutMs = MINIMAX_SPEECH_TIMEOUT_MS } = options

  async function synthesize(input = {}) {
    const text = String(input.text ?? '').trim()
    const voiceId = String(input.voiceId ?? '').trim()
    if (!text || text.length > 64 || !voiceId || voiceId.length > 80 || /[\u0000-\u001f\u007f]/.test(voiceId)) {
      throw new MinimaxSpeechError('MINIMAX_TASK_INVALID', 'MiniMax 数拍语音参数不合法')
    }
    const minDurationMs = Number(input.minDurationMs ?? 40)
    const maxDurationMs = Number(input.maxDurationMs ?? 10_000)
    if (!Number.isFinite(minDurationMs) || !Number.isFinite(maxDurationMs) || minDurationMs < 1 || maxDurationMs < minDurationMs) {
      throw new MinimaxSpeechError('MINIMAX_TASK_INVALID', 'MiniMax 数拍语音时长范围不合法')
    }

    assertAiNotPaused(db, env)
    const config = minimaxSpeechConfig(env, db)
    const promptHash = sha256(text)
    const inputHash = sha256(JSON.stringify({ provider: 'minimax', model: config.model, text, voiceId, format: 'mp3' }))
    const log = (fields) => {
      if (db) recordKimiCall(db, {
        provider: 'minimax', userId: input.userId, assetId: input.assetId,
        model: config.model, promptHash, inputHash, ...fields,
      })
    }
    if (!config.apiKey) {
      const error = new MinimaxSpeechError('MINIMAX_UNAVAILABLE', 'MiniMax 服务未配置密钥，数拍音色包暂不可生成')
      log({ status: 'failed', errorCode: error.code, errorMessage: error.message })
      throw error
    }

    let response
    try {
      const doFetch = fetchImpl ?? globalThis.fetch
      response = await doFetch(`${config.baseUrl}${MINIMAX_SPEECH_ENDPOINT_PATH}`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
        signal: AbortSignal.timeout(timeoutMs),
        body: JSON.stringify({
          model: config.model,
          text,
          stream: false,
          voice_setting: { voice_id: voiceId, speed: 1, vol: 1, pitch: 0 },
          audio_setting: { sample_rate: 32_000, bitrate: 128_000, format: 'mp3', channel: 1 },
          language_boost: 'Chinese',
          output_format: 'hex',
        }),
      })
    } catch (cause) {
      const error = new MinimaxSpeechError('MINIMAX_UNAVAILABLE', `MiniMax 语音网络请求失败: ${redactKimiText(cause?.message, config.apiKey)}`)
      log({ status: 'failed', errorCode: error.code, errorMessage: error.message })
      throw error
    }

    const raw = await response.text().catch(() => '')
    if (!response.ok) {
      const code = response.status === 429 ? 'MINIMAX_RATE_LIMIT' : 'MINIMAX_UNAVAILABLE'
      const detail = redactKimiText(raw, config.apiKey)
      const error = new MinimaxSpeechError(code, code === 'MINIMAX_RATE_LIMIT'
        ? 'MiniMax 语音请求被限流，请稍后重试'
        : `MiniMax 语音服务暂时不可用(HTTP ${response.status})${detail ? `: ${detail}` : ''}`)
      log({ status: 'failed', errorCode: error.code, errorMessage: error.message })
      throw error
    }

    let data
    try { data = JSON.parse(raw) } catch {
      const error = new MinimaxSpeechError('MINIMAX_BAD_OUTPUT', 'MiniMax 语音响应不是合法 JSON')
      log({ status: 'failed', errorCode: error.code, errorMessage: error.message })
      throw error
    }
    const baseResp = data?.base_resp
    if (!baseResp || !Number.isInteger(baseResp.status_code)) {
      const error = new MinimaxSpeechError('MINIMAX_BAD_OUTPUT', 'MiniMax 语音响应缺少有效状态码')
      log({ status: 'failed', errorCode: error.code, errorMessage: error.message })
      throw error
    }
    if (baseResp.status_code !== 0) {
      const rateLimited = [1002, 1039].includes(Number(baseResp.status_code))
      const error = new MinimaxSpeechError(rateLimited ? 'MINIMAX_RATE_LIMIT' : 'MINIMAX_UNAVAILABLE',
        `MiniMax 语音返回错误(${String(baseResp.status_code)}): ${redactKimiText(baseResp.status_msg, config.apiKey) || '未知错误'}`)
      log({ status: 'failed', errorCode: error.code, errorMessage: error.message })
      throw error
    }

    try {
      const audio = normalizeAudio(data, { minDurationMs, maxDurationMs })
      log({ status: 'succeeded', modelVersion: config.model })
      return { ...audio, modelVersion: config.model, promptHash, inputHash }
    } catch (cause) {
      const error = cause instanceof MinimaxSpeechError
        ? cause
        : new MinimaxSpeechError('MINIMAX_BAD_OUTPUT', 'MiniMax 数拍音频无法校验')
      log({ status: 'failed', errorCode: error.code, errorMessage: error.message })
      throw error
    }
  }

  return { id: 'minimax', synthesize }
}

/** Read-only storage probe used by both generation preflight and admin health. */
export function voicePackStorageReadiness(mediaDir, env = process.env) {
  const root = path.resolve(mediaDir ?? env.MEDIA_DIR ?? path.resolve(process.cwd(), 'media'))
  try {
    let probe = root
    while (!fs.existsSync(probe)) {
      const parent = path.dirname(probe)
      if (parent === probe) break
      probe = parent
    }
    const probeStat = fs.lstatSync(probe)
    if (!probeStat.isDirectory() || probeStat.isSymbolicLink()) {
      return { ready: false, reason: '媒体目录或其现有父目录不是安全目录' }
    }
    fs.accessSync(probe, fs.constants.W_OK | fs.constants.X_OK)
    if (fs.existsSync(root)) {
      const rootStat = fs.lstatSync(root)
      if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
        return { ready: false, reason: '媒体目录不能是符号链接或非目录' }
      }
      fs.accessSync(root, fs.constants.W_OK | fs.constants.X_OK)
      const voiceRoot = path.join(root, 'voice-packs')
      if (fs.existsSync(voiceRoot)) {
        const voiceStat = fs.lstatSync(voiceRoot)
        if (!voiceStat.isDirectory() || voiceStat.isSymbolicLink()) {
          return { ready: false, reason: 'voice-packs 目录不安全' }
        }
        fs.accessSync(voiceRoot, fs.constants.W_OK | fs.constants.X_OK)
      }
    }
    return { ready: true, reason: null }
  } catch {
    return { ready: false, reason: '媒体目录不可写' }
  }
}

function voicePackTarget(mediaDir, packKey, env = process.env) {
  if (!PACK_KEY_RE.test(String(packKey))) throw new MinimaxSpeechError('MINIMAX_TASK_INVALID', '音色包 key 不合法')
  const root = path.resolve(mediaDir ?? env.MEDIA_DIR ?? path.resolve(process.cwd(), 'media'))
  const readiness = voicePackStorageReadiness(mediaDir, env)
  if (!readiness.ready) throw new MinimaxSpeechError('VOICE_PACK_STORAGE_UNAVAILABLE', readiness.reason)
  try { fs.mkdirSync(root, { recursive: true }) } catch {
    throw new MinimaxSpeechError('VOICE_PACK_STORAGE_UNAVAILABLE', '媒体目录不可写')
  }
  const rootStat = fs.lstatSync(root)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new MinimaxSpeechError('VOICE_PACK_STORAGE_UNAVAILABLE', '媒体目录不能是符号链接或非目录')
  }
  const realRoot = fs.realpathSync(root)
  const voiceRoot = path.join(realRoot, 'voice-packs')
  try {
    const stat = fs.lstatSync(voiceRoot)
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('unsafe directory')
  } catch (error) {
    if (error.code !== 'ENOENT') throw new MinimaxSpeechError('VOICE_PACK_STORAGE_UNAVAILABLE', '音色包目录不安全或不可写')
    fs.mkdirSync(voiceRoot, { mode: 0o750 })
  }
  return {
    target: path.join(voiceRoot, String(packKey)),
    voiceRoot,
    relativeDir: `voice-packs/${packKey}/v1`,
  }
}

export function assertVoicePackOutputAvailable(mediaDir, packKey, env = process.env) {
  const target = voicePackTarget(mediaDir, packKey, env)
  try {
    const stat = fs.lstatSync(target.target)
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new MinimaxSpeechError('VOICE_PACK_STORAGE_UNAVAILABLE', '音色包目标路径不安全')
    }
    throw new MinimaxSpeechError('VOICE_PACK_EXISTS', '这个音色包已有媒体目录，请换一个 key')
  } catch (error) {
    if (error?.code === 'ENOENT') return target
    throw error
  }
}

/** Write all four files to a staging directory, then expose them with one rename. */
export function persistVoicePack(mediaDir, packKey, samples, env = process.env) {
  const target = assertVoicePackOutputAvailable(mediaDir, packKey, env)
  const stage = fs.mkdtempSync(path.join(target.voiceRoot, '.voice-pack-stage-'))
  try {
    const expectedKeys = ['one', 'two', 'three', 'four']
    const sampleKeys = Object.keys(samples ?? {}).sort()
    if (sampleKeys.length !== expectedKeys.length || sampleKeys.some((key, index) => key !== [...expectedKeys].sort()[index])) {
      throw new MinimaxSpeechError('MINIMAX_BAD_OUTPUT', '数拍音色包必须完整包含四段音频')
    }
    const versionDir = path.join(stage, 'v1')
    fs.mkdirSync(versionDir, { mode: 0o750 })
    for (const key of expectedKeys) {
      const sample = samples[key]
      const durationMs = Number(sample?.durationMs)
      if (!isMp3Audio(sample?.bytes) || !Number.isFinite(durationMs) || durationMs < 40 || durationMs > 600) {
        throw new MinimaxSpeechError('MINIMAX_BAD_OUTPUT', '数拍音色包包含无效 MP3')
      }
      fs.writeFileSync(path.join(versionDir, `${key}.mp3`), sample.bytes, { flag: 'wx', mode: 0o600 })
    }
    fs.renameSync(stage, target.target)
    return Object.fromEntries(Object.entries(samples).map(([key, sample]) => [key, {
      url: `/media/${target.relativeDir}/${key}.mp3`, durationMs: Math.round(Number(sample.durationMs)),
    }]))
  } catch (cause) {
    fs.rmSync(stage, { recursive: true, force: true })
    if (cause instanceof MinimaxSpeechError) throw cause
    throw new MinimaxSpeechError('VOICE_PACK_STORAGE_UNAVAILABLE', '数拍音色包无法写入媒体目录')
  }
}

export function removePersistedVoicePack(mediaDir, packKey, env = process.env) {
  const { target } = voicePackTarget(mediaDir, packKey, env)
  if (fs.existsSync(target)) {
    const stat = fs.lstatSync(target)
    if (!stat.isDirectory() || stat.isSymbolicLink()) {
      throw new MinimaxSpeechError('VOICE_PACK_STORAGE_UNAVAILABLE', '音色包目录不安全')
    }
  }
  fs.rmSync(target, { recursive: true, force: true })
}
