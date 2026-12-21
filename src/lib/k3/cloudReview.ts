/* K3 云端视频点评·新链路(P4b,契约对齐 server/routes-videos.mjs):
   选文件即持久化 clientUploadId(同文件重选=同一档案) → 建档/打开档案 → 流式上传媒体
   → 提交点评任务 → 轮询任务到终态。Key 只留在服务端配置中心,浏览器不再直连 Moonshot。
   诚实原则:只渲染任务实际产出(succeeded 的 review);queued/running 展示「点评中」,
   failed/outcome-unknown 原样展示服务端 errorMessage,绝不编造评语。 */
import { ApiError } from '../api/client'
import {
  createVideoArchive,
  createVideoReviewJob,
  fetchVideoReviewJob,
  uploadVideoMedia,
  type MyVideoRow,
  type VideoReviewJobView,
} from '../api/teacher'
import { getRecord, putRecord } from '../db'

export type VideoInstrumentKey =
  | 'acoustic_guitar'
  | 'classical_guitar'
  | 'electric_guitar'
  | 'bass'
  | 'ukulele'
  | 'unknown'

export type VideoPlayGrade = 'effective_play' | 'no_play' | 'not_string'

export type VideoRubricDimensionKey =
  | 'posture_hands'
  | 'intonation'
  | 'rhythm_groove'
  | 'tone_clean'
  | 'fluency'

export type VideoRubricDimension = {
  key: VideoRubricDimensionKey
  score: number
  label: string
}

export type VideoTomorrowDrill = {
  bpm: number
  durationMin: number
  drill: string
}

export const VIDEO_INSTRUMENT_META: Record<VideoInstrumentKey, { emoji: string; zh: string; en: string }> = {
  acoustic_guitar: { emoji: '🎸', zh: '民谣/指弹吉他', en: 'Acoustic / Fingerstyle Guitar' },
  classical_guitar: { emoji: '🎼', zh: '古典吉他', en: 'Classical Guitar' },
  electric_guitar: { emoji: '⚡', zh: '电吉他', en: 'Electric Guitar' },
  bass: { emoji: '🔊', zh: '电贝司', en: 'Electric Bass' },
  ukulele: { emoji: '🌴', zh: '尤克里里', en: 'Ukulele' },
  unknown: { emoji: '🎵', zh: '未识别弦乐', en: 'Unrecognized Instrument' },
}

export const VIDEO_DIMENSION_META: Record<VideoRubricDimensionKey, { zh: string; en: string }> = {
  posture_hands: { zh: '持琴与手型', en: 'Posture & Hands' },
  intonation: { zh: '音准', en: 'Intonation' },
  rhythm_groove: { zh: '节奏律动', en: 'Rhythm & Groove' },
  tone_clean: { zh: '音色干净度', en: 'Tone & Clean' },
  fluency: { zh: '连贯性', en: 'Fluency' },
}

const INSTRUMENT_SET = new Set<string>(Object.keys(VIDEO_INSTRUMENT_META))
const PLAY_GRADE_SET = new Set<string>(['effective_play', 'no_play', 'not_string'])
const DIMENSION_SET = new Set<string>(Object.keys(VIDEO_DIMENSION_META))

export type K3ReviewEntry = { title: string; detail: string }
export type K3ReviewContent = {
  summary: string
  strengths: K3ReviewEntry[]
  improvements: K3ReviewEntry[]
  instrument?: VideoInstrumentKey
  playGrade?: VideoPlayGrade
  isValidPlay?: boolean
  overallScore?: number | null
  dimensions?: VideoRubricDimension[]
  tomorrowDrill?: VideoTomorrowDrill | null
}

function clampReviewInt(value: unknown, min: number, max: number): number | null {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : Number.NaN
  if (!Number.isFinite(num)) return null
  return Math.max(min, Math.min(max, Math.round(num)))
}

export function sanitizeK3Review(input: unknown): K3ReviewContent | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const candidate = input as Record<string, unknown>
  if (typeof candidate.summary !== 'string' || !candidate.summary.trim()) return null
  const summary = candidate.summary.trim()
  const entries = (value: unknown): K3ReviewEntry[] => Array.isArray(value) ? value.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const entry = item as { title?: unknown; detail?: unknown }
    const title = typeof entry.title === 'string' ? entry.title.trim() : ''
    const detail = typeof entry.detail === 'string' ? entry.detail.trim() : ''
    return title && detail ? [{ title, detail }] : []
  }) : []
  const strengths = entries(candidate.strengths)
  const improvements = entries(candidate.improvements)

  const hasRubricFields = (
    'instrument' in candidate ||
    'playGrade' in candidate ||
    'isValidPlay' in candidate ||
    'overallScore' in candidate ||
    'dimensions' in candidate ||
    'tomorrowDrill' in candidate
  )
  if (!hasRubricFields) {
    return { summary, strengths, improvements }
  }

  const rawInstrument = typeof candidate.instrument === 'string' ? candidate.instrument.trim() : ''
  let instrument: VideoInstrumentKey | undefined = INSTRUMENT_SET.has(rawInstrument) ? (rawInstrument as VideoInstrumentKey) : undefined

  const rawGrade = typeof candidate.playGrade === 'string' ? candidate.playGrade.trim() : ''
  let playGrade: VideoPlayGrade | undefined = PLAY_GRADE_SET.has(rawGrade) ? (rawGrade as VideoPlayGrade) : undefined

  const invalidByFlag = candidate.isValidPlay === false
  const invalidByGrade = playGrade === 'no_play' || playGrade === 'not_string'
  if (invalidByFlag || invalidByGrade) {
    playGrade = invalidByGrade ? playGrade : 'no_play'
    if (playGrade === 'not_string' || !instrument) {
      instrument = 'unknown'
    }
    return {
      summary,
      strengths: [],
      improvements,
      instrument,
      playGrade,
      isValidPlay: false,
      overallScore: null,
      dimensions: [],
      ...(candidate.tomorrowDrill !== undefined ? { tomorrowDrill: null } : {}),
    }
  }

  const result: K3ReviewContent = { summary, strengths, improvements }
  if (instrument) result.instrument = instrument
  if (playGrade) result.playGrade = playGrade
  if (typeof candidate.isValidPlay === 'boolean') {
    result.isValidPlay = candidate.isValidPlay
  } else if (playGrade === 'effective_play') {
    result.isValidPlay = true
  }

  if (candidate.overallScore === null) {
    result.overallScore = null
  } else if (candidate.overallScore !== undefined) {
    const score = clampReviewInt(candidate.overallScore, 0, 100)
    if (score !== null) result.overallScore = score
  }

  if (Array.isArray(candidate.dimensions)) {
    const seen = new Set<string>()
    const dims: VideoRubricDimension[] = []
    for (const item of candidate.dimensions) {
      if (!item || typeof item !== 'object') continue
      const row = item as { key?: unknown; score?: unknown; label?: unknown }
      const rawKey = typeof row.key === 'string' ? row.key.trim() : ''
      if (!DIMENSION_SET.has(rawKey) || seen.has(rawKey)) continue
      const score = clampReviewInt(row.score, 1, 5)
      const label = typeof row.label === 'string' ? row.label.trim() : ''
      if (score === null || !label) continue
      seen.add(rawKey)
      dims.push({ key: rawKey as VideoRubricDimensionKey, score, label: label.slice(0, 16) })
    }
    result.dimensions = dims
  }

  if (candidate.tomorrowDrill === null) {
    result.tomorrowDrill = null
  } else if (candidate.tomorrowDrill && typeof candidate.tomorrowDrill === 'object' && !Array.isArray(candidate.tomorrowDrill)) {
    const rawDrill = candidate.tomorrowDrill as { bpm?: unknown; durationMin?: unknown; minutes?: unknown; drill?: unknown }
    const drillText = typeof rawDrill.drill === 'string' ? rawDrill.drill.trim() : ''
    if (drillText) {
      result.tomorrowDrill = {
        bpm: clampReviewInt(rawDrill.bpm, 40, 200) ?? 60,
        durationMin: clampReviewInt(rawDrill.durationMin ?? rawDrill.minutes, 1, 15) ?? 4,
        drill: drillText.slice(0, 60),
      }
    }
  }

  return result
}

export function k3VideoMimeType(file: File): 'video/mp4' | 'video/quicktime' | 'video/webm' {
  if (file.type === 'video/mp4' || file.type === 'video/quicktime' || file.type === 'video/webm') return file.type
  const lower = file.name.toLowerCase()
  if (lower.endsWith('.mov')) return 'video/quicktime'
  if (lower.endsWith('.webm')) return 'video/webm'
  return 'video/mp4'
}

/** 云端点评失败:code 供 UI 分支,message 是可直接展示的用户文案(优先用服务端 errorMessage)。 */
export class CloudReviewError extends Error {
  readonly code: 'archive-failed' | 'upload-failed' | 'too-large' | 'job-rejected' | 'poll-failed'
  readonly errorCode: string | null
  constructor(code: CloudReviewError['code'], message: string, errorCode: string | null = null) {
    super(message)
    this.code = code
    this.errorCode = errorCode
  }
}

/* ── clientUploadId:选文件即生成并持久化(IndexedDB settings)。
   同一文件(name+size+lastModified)重选 → 同一 clientUploadId → 服务端打开已有档案,
   重评只是新增一版点评,不新增卡片。IndexedDB 不可用时退化为每次新 id(每次新档案,可接受)。 ── */

function uploadIdStorageKey(file: File): string {
  return `video-upload:${file.name}:${file.size}:${file.lastModified}`
}

export async function ensureClientUploadId(file: File): Promise<string> {
  const key = uploadIdStorageKey(file)
  try {
    const saved = await getRecord<{ id: string; value: string }>('settings', key)
    if (saved?.value) return saved.value
    const value = crypto.randomUUID()
    await putRecord('settings', { id: key, value })
    return value
  } catch {
    return crypto.randomUUID()
  }
}

/** 建档(或打开已有档案)+ 确保媒体已上传。媒体已 available 时跳过上传(断点续传/重选同文件)。 */
export async function ensureServerVideo(file: File, scoreId: string | null, clientUploadId: string): Promise<MyVideoRow> {
  let archive: MyVideoRow
  try {
    const created = await createVideoArchive(
      { clientUploadId, title: file.name, scoreId },
      { idempotencyKey: `video-archive:${clientUploadId}` },
    )
    archive = created.video
  } catch (error) {
    throw new CloudReviewError('archive-failed', errorMessageOf(error, '视频档案创建失败，请检查网络后再试'))
  }
  if (archive.mediaState === 'available') return archive
  const videoId = archive.videoId ?? archive.id
  try {
    const uploaded = await uploadVideoMedia(videoId, file, k3VideoMimeType(file), { idempotencyKey: `video-media:${clientUploadId}` })
    return uploaded.video
  } catch (error) {
    if (error instanceof ApiError && error.status === 413) {
      throw new CloudReviewError('too-large', errorMessageOf(error, '视频超过云端大小上限'))
    }
    throw new CloudReviewError('upload-failed', errorMessageOf(error, '视频上传失败，请检查网络后再试'))
  }
}

/** 提交云端点评任务。attemptId 每次分析尝试唯一(重评=新版本);同档案有进行中任务时服务端去重返回已有任务。 */
export async function submitCloudReview(videoId: string, attemptId: string): Promise<VideoReviewJobView> {
  try {
    const { job } = await createVideoReviewJob(videoId, { idempotencyKey: `video-review:${attemptId}` })
    return job
  } catch (error) {
    const code = error instanceof ApiError && typeof (error.payload as { code?: unknown })?.code === 'string'
      ? (error.payload as { code: string }).code
      : null
    throw new CloudReviewError('job-rejected', errorMessageOf(error, '点评任务提交失败，请稍后再试'), code)
  }
}

export type ReviewJobWait =
  | { kind: 'done'; job: VideoReviewJobView }
  | { kind: 'stopped' }

/** 轮询任务到终态(succeeded/failed/outcome-unknown/cancelled)。
    shouldStop 返回 true(用户停止等待/组件卸载/新一次分析)即退出,不取消服务端任务;
    onJob 每次拿到任务快照时回调(UI 更新 queued→running 按钮文案)。
    网络抖动允许连续失败 5 次,超过才抛 poll-failed。 */
export async function waitForReviewJob(
  jobId: string,
  options: { shouldStop?: () => boolean; intervalMs?: number; onJob?: (job: VideoReviewJobView) => void } = {},
): Promise<ReviewJobWait> {
  const intervalMs = options.intervalMs ?? 2000
  let failures = 0
  for (;;) {
    if (options.shouldStop?.()) return { kind: 'stopped' }
    let job: VideoReviewJobView
    try {
      const result = await fetchVideoReviewJob(jobId)
      job = result.job
      failures = 0
    } catch (error) {
      failures += 1
      if (failures >= 5) {
        throw new CloudReviewError('poll-failed', errorMessageOf(error, '点评进度查询失败，结果出来后仍会在记录里更新'))
      }
      await sleep(intervalMs)
      continue
    }
    options.onJob?.(job)
    if (job.status !== 'queued' && job.status !== 'running') return { kind: 'done', job }
    await sleep(intervalMs)
  }
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => { setTimeout(resolve, ms) })
}

function errorMessageOf(error: unknown, fallback: string): string {
  if (error instanceof ApiError && typeof error.message === 'string' && error.message.trim()) return error.message
  if (error instanceof Error && error.message.trim() && !(error instanceof TypeError)) return error.message
  return fallback
}
