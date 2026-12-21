/**
 * 云端 AI 视频点评自适应压缩转码层：
 * - 阿里云百炼 qwen3.8-omni-flash 等多模态模型对 Base64 data URL 体积有 ~10MB 上限（约 7.3MB 原始字节），
 *   且部分模型仅稳定接受标准 H.264/AAC MP4，直接送原版 .mov/.webm 或大体积手机录像容易触发 400。
 * - 快速路径：已是 video/mp4 且字节数 <= maxRawBytes(默认 6.6MB) 时零开销原样返回；
 * - 转码路径：调用宿主机 ffmpeg 压缩为轻量 H.264/AAC MP4（必要时二次降码率），并保证清理临时目录；
 * - 单测与容错友好：若输入 <= 7.2MB 且 ffmpeg 不可用或面对单测伪造字节转码失败，优雅保留原 buffer/mimeType；
 *   仅当超过上限（> 7.2MB 且无法压缩，或压缩后仍 > 7.3MB）时抛出结构化中文错误 VIDEO_TOO_LARGE_FOR_AI。
 */

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { promisify } from 'node:util'

const execFileAsync = promisify(execFile)

export const DEFAULT_AI_VIDEO_MAX_RAW_BYTES = 6_600_000
export const FALLBACK_REJECT_RAW_BYTES = 7_200_000
export const HARD_AI_VIDEO_MAX_RAW_BYTES = 7_300_000
export const VIDEO_TOO_LARGE_FOR_AI_CODE = 'VIDEO_TOO_LARGE_FOR_AI'
export const VIDEO_TOO_LARGE_FOR_AI_MESSAGE =
  '视频文件较大，超过云端快速 AI 点评上限（约 7MB）；建议录 20–30 秒短片段，或直接提交给老师批改'

export class VideoCompressError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'VideoCompressError'
    this.code = code
  }
}

let cachedFfmpegBin = undefined

function normalizeMimeType(mimeType) {
  const cleaned = String(mimeType ?? '').split(';')[0].trim().toLowerCase()
  return cleaned || 'video/mp4'
}

function extensionForMime(mimeType) {
  if (mimeType === 'video/quicktime') return '.mov'
  if (mimeType === 'video/webm') return '.webm'
  return '.mp4'
}

async function probeFfmpegCandidate(bin, timeoutMs = 5000) {
  try {
    await execFileAsync(bin, ['-version'], { timeout: timeoutMs, maxBuffer: 512 * 1024 })
    return true
  } catch {
    return false
  }
}

export async function detectFfmpegBinary({ forceRefresh = false } = {}) {
  if (!forceRefresh && cachedFfmpegBin !== undefined) return cachedFfmpegBin
  const candidates = [
    'ffmpeg',
    '/opt/homebrew/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    path.join(os.homedir(), '.local/bin/ffmpeg'),
  ]
  for (const candidate of candidates) {
    if (candidate !== 'ffmpeg' && !fs.existsSync(candidate)) continue
    if (await probeFfmpegCandidate(candidate)) {
      cachedFfmpegBin = candidate
      return candidate
    }
  }
  cachedFfmpegBin = null
  return null
}

async function runFfmpegTranscode(bin, inputPath, outputPath, { maxWidth, fps, crf, maxDurationSec }, timeoutMs) {
  const scaleExpr = `scale='trunc(min(${maxWidth},iw)/2)*2':-2`
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel', 'error',
    '-i', inputPath,
    '-vf', scaleExpr,
    '-r', String(fps),
    '-c:v', 'libx264',
    '-pix_fmt', 'yuv420p',
    '-preset', 'veryfast',
    '-crf', String(crf),
    '-c:a', 'aac',
    '-b:a', '48k',
    '-ac', '1',
    '-t', String(maxDurationSec),
    '-movflags', '+faststart',
    outputPath,
  ]
  await execFileAsync(bin, args, { timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 })
  if (!fs.existsSync(outputPath)) {
    throw new Error('ffmpeg produced no output file')
  }
  const out = fs.readFileSync(outputPath)
  if (out.length === 0) {
    throw new Error('ffmpeg produced empty output file')
  }
  return out
}

/**
 * 为云端 AI 点评准备视频字节与 MIME：
 * - video/mp4 且 <= maxRawBytes 直接零开销返回；
 * - 否则尝试通过 ffmpeg 转码为轻量 MP4（必要时二次重压）；
 * - 最终超过 7.3MB 抛 VIDEO_TOO_LARGE_FOR_AI。
 */
export async function prepareVideoForAiReview({
  buffer,
  mimeType = 'video/mp4',
  maxRawBytes = DEFAULT_AI_VIDEO_MAX_RAW_BYTES,
  ffmpegBin,
  timeoutMs = 60_000,
} = {}) {
  const buf = Buffer.isBuffer(buffer) ? buffer : Buffer.from(buffer ?? '')
  const normalizedMime = normalizeMimeType(mimeType)
  const targetMaxBytes = Number.isFinite(Number(maxRawBytes)) && Number(maxRawBytes) > 0
    ? Number(maxRawBytes)
    : DEFAULT_AI_VIDEO_MAX_RAW_BYTES

  if (normalizedMime === 'video/mp4' && buf.length <= targetMaxBytes) {
    return {
      buffer: buf,
      mimeType: 'video/mp4',
      transcoded: false,
      originalBytes: buf.length,
      outputBytes: buf.length,
    }
  }

  const bin = ffmpegBin !== undefined ? ffmpegBin : await detectFfmpegBinary()
  if (!bin) {
    if (buf.length > FALLBACK_REJECT_RAW_BYTES) {
      throw new VideoCompressError(VIDEO_TOO_LARGE_FOR_AI_CODE, VIDEO_TOO_LARGE_FOR_AI_MESSAGE)
    }
    return {
      buffer: buf,
      mimeType: normalizedMime,
      transcoded: false,
      originalBytes: buf.length,
      outputBytes: buf.length,
    }
  }

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-ai-video-'))
  try {
    const inputPath = path.join(tmpDir, `input${extensionForMime(normalizedMime)}`)
    const pass1Path = path.join(tmpDir, 'out-pass1.mp4')
    const pass2Path = path.join(tmpDir, 'out-pass2.mp4')
    fs.writeFileSync(inputPath, buf)

    let bestBuffer = null
    try {
      bestBuffer = await runFfmpegTranscode(
        bin,
        inputPath,
        pass1Path,
        { maxWidth: 480, fps: 12, crf: 30, maxDurationSec: 60 },
        timeoutMs,
      )
    } catch {
      if (buf.length > FALLBACK_REJECT_RAW_BYTES) {
        throw new VideoCompressError(VIDEO_TOO_LARGE_FOR_AI_CODE, VIDEO_TOO_LARGE_FOR_AI_MESSAGE)
      }
      return {
        buffer: buf,
        mimeType: normalizedMime,
        transcoded: false,
        originalBytes: buf.length,
        outputBytes: buf.length,
      }
    }

    if (bestBuffer.length > targetMaxBytes) {
      try {
        const pass2Buffer = await runFfmpegTranscode(
          bin,
          inputPath,
          pass2Path,
          { maxWidth: 360, fps: 8, crf: 35, maxDurationSec: 45 },
          timeoutMs,
        )
        if (pass2Buffer.length < bestBuffer.length) {
          bestBuffer = pass2Buffer
        }
      } catch {
        // 保留一次压缩结果进入最终上限判断
      }
    }

    if (bestBuffer.length > HARD_AI_VIDEO_MAX_RAW_BYTES) {
      throw new VideoCompressError(VIDEO_TOO_LARGE_FOR_AI_CODE, VIDEO_TOO_LARGE_FOR_AI_MESSAGE)
    }

    return {
      buffer: bestBuffer,
      mimeType: 'video/mp4',
      transcoded: true,
      originalBytes: buf.length,
      outputBytes: bestBuffer.length,
    }
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true })
  }
}
