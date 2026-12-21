/**
 * P3 曲谱媒体与识谱契约客户端。
 *
 * 契约(与并行实现的服务端对齐):
 * - POST /media(JSON {fileName, mimeType, base64},需 Idempotency-Key)→ 201 { media }:
 *   仅 image/png、image/jpeg、image/webp、application/pdf,≤10MB;
 *   响应 { path:'/media/<userId>/<file>', kind:'image'|'pdf', bytes, pageCount? }。
 * - POST /scores/:id/recognize(需 Idempotency-Key)→ { score } 带识谱 draft:
 *   { status:'draft'|'confirmed', source:'kimi', recognizedAt, needsReview, titleGuess,
 *     measures, beats, chords, tabEvents, jianpu, techniqueCandidates, confidence, unknownFields };
 *   PDF 或无图 → 422;Kimi 不可用 → 503。
 *
 * 诚实原则:识别草稿各字段原样保留(含 'unknown'),前端不做任何猜测填充;
 * 归一化只做「形状整理」,不发明内容。
 */

import { apiFetch, type ApiError } from './client'
import { syncOrEnqueue } from './outbox'
import { createScore, type ApiDeps, type ServerScore } from './practice'

type WriteOptions = ApiDeps & { idempotencyKey?: string }

/* ── 媒体上传 ── */

export type ScoreMediaKind = 'image' | 'pdf'

export type ScoreMediaInfo = {
  path: string
  kind: ScoreMediaKind
  bytes: number
  pageCount?: number
}

export const SCORE_MEDIA_MAX_BYTES = 10 * 1024 * 1024

/** 服务端接受的曲谱媒体 MIME;不在表内的一律拒收。 */
export const SCORE_MEDIA_MIME_KIND: Record<string, ScoreMediaKind> = {
  'image/png': 'image',
  'image/jpeg': 'image',
  'image/webp': 'image',
  'application/pdf': 'pdf',
}

export const SCORE_MEDIA_ACCEPT = 'image/png,image/jpeg,image/webp,application/pdf'

export function mediaKindForMime(mimeType: string): ScoreMediaKind | null {
  return SCORE_MEDIA_MIME_KIND[mimeType] ?? null
}

/** 直发 POST /media;失败(含断网)抛 ApiError,调用方决定提示或排队。 */
export function uploadMedia(input: { fileName: string; mimeType: string; base64: string }, options: WriteOptions = {}): Promise<ScoreMediaInfo> {
  return apiFetch<{ media: ScoreMediaInfo }>('/media', {
    method: 'POST',
    body: { fileName: input.fileName, mimeType: input.mimeType, base64: input.base64 },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.media)
}

export type MediaUploadOutcome =
  | { status: 'sent'; media: ScoreMediaInfo }
  | { status: 'queued' }

/**
 * 离线友好上传:固定幂等键(contentHash 维度去重),先直发,断网落 outbox 恢复后补传。
 * 返回 'sent' 时带服务端 media(path/kind/pageCount);'queued' 表示已入队、稍后才上云。
 */
export async function uploadMediaBestEffort(
  input: { fileName: string; mimeType: string; base64: string; contentHash: string },
  deps: { fetchImpl?: typeof fetch } = {},
): Promise<MediaUploadOutcome> {
  let uploaded: ScoreMediaInfo | null = null
  const outcome = await syncOrEnqueue(
    {
      path: '/media',
      method: 'POST',
      body: { fileName: input.fileName, mimeType: input.mimeType, base64: input.base64 },
      idempotencyKey: `media:${input.contentHash}`,
    },
    {
      fetchImpl: deps.fetchImpl,
      onSent: (response) => {
        const media = (response as { media?: ScoreMediaInfo } | null)?.media
        if (media && typeof media.path === 'string') uploaded = media
      },
    },
  )
  return outcome === 'sent' && uploaded ? { status: 'sent', media: uploaded } : { status: 'queued' }
}

/* ── 服务端识谱 ── */

/** 字段值可能是「unknown」字面量;unknown 原样展示,前端禁止猜测填充。 */
export type Unknownable<T> = T | 'unknown'

/** 服务端识谱草稿(归一化后的形状;原始字段值不做内容改写)。 */
export type RecognizedScoreDraft = {
  status: 'draft' | 'confirmed'
  source: string
  recognizedAt: string
  needsReview: string[]
  titleGuess: string | null
  measures: Unknownable<number | null>
  beats: Unknownable<number | null>
  chords: Unknownable<string[] | null>
  tabEvents: unknown
  jianpu: unknown
  techniqueCandidates: Unknownable<string[] | null>
  confidence: number | 'unknown'
  unknownFields: string[]
}

const UNKNOWN = 'unknown'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringArrayOrUnknown(value: unknown): Unknownable<string[] | null> {
  if (value === UNKNOWN) return UNKNOWN
  if (Array.isArray(value)) return value.filter((item): item is string => typeof item === 'string')
  return null
}

function numberOrUnknown(value: unknown): Unknownable<number | null> {
  if (value === UNKNOWN) return UNKNOWN
  if (typeof value === 'number' && Number.isFinite(value)) return value
  return null
}

function stringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

/**
 * 把服务端 recognize 返回的原始 draft 整理成稳定形状。
 * 只做形状归一(类型不对归为 null/unknown),绝不替字段发明内容。
 */
export function normalizeRecognizedDraft(raw: unknown): RecognizedScoreDraft {
  const record = isRecord(raw) ? raw : {}
  const confidence = record.confidence === UNKNOWN
    ? UNKNOWN
    : typeof record.confidence === 'number' && Number.isFinite(record.confidence)
      ? record.confidence
      : UNKNOWN
  return {
    status: record.status === 'confirmed' ? 'confirmed' : 'draft',
    source: typeof record.source === 'string' ? record.source : 'kimi',
    recognizedAt: typeof record.recognizedAt === 'string' ? record.recognizedAt : '',
    needsReview: stringArray(record.needsReview),
    titleGuess: typeof record.titleGuess === 'string' && record.titleGuess.trim() ? record.titleGuess : null,
    measures: numberOrUnknown(record.measures),
    beats: numberOrUnknown(record.beats),
    chords: stringArrayOrUnknown(record.chords),
    tabEvents: record.tabEvents ?? null,
    jianpu: record.jianpu ?? null,
    techniqueCandidates: stringArrayOrUnknown(record.techniqueCandidates),
    confidence,
    unknownFields: stringArray(record.unknownFields),
  }
}

/**
 * POST /scores/:id/recognize(必须在线,识谱由服务端调 Kimi)。
 * 成功返回带 draft 的 score;PDF/无图 → ApiError 422;Kimi 不可用 → ApiError 503。
 */
export function recognizeScore(scoreId: string, options: WriteOptions = {}): Promise<ServerScore> {
  return apiFetch<{ score: ServerScore }>(`/scores/${scoreId}/recognize`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.score)
}

/** 识谱错误 → 儿童向提示文案(422=这份谱不能识,503=稍后再试,断网=先直接保存)。 */
export function recognizeErrorMessage(error: unknown): string {
  const status = (error as ApiError | undefined)?.status
  if (status === 422) return '这份曲谱没法识谱（PDF 或照片缺失）。可以先直接保存，或换一张清晰照片。'
  if (status === 503) return '识谱的小伙伴暂时休息了，请稍后再试；也可以先直接保存曲谱。'
  return '识谱需要网络，现在好像断网了。可以先点「保存曲谱，去练习」，不识别也能练。'
}

/** 识谱前必须先把媒体与曲谱行建到服务端(直发,不排队);任一步离线即抛错交调用方提示。 */
export async function createServerScoreForRecognition(input: {
  title: string
  scoreKey: string
  sourcePath: string
  sourceKind: ScoreMediaKind
  pageCount: number | null
}, deps: ApiDeps = {}): Promise<ServerScore> {
  return await createScore(
    {
      title: input.title,
      scoreKey: input.scoreKey,
      sourcePath: input.sourcePath,
      sourceKind: input.sourceKind,
      pageCount: input.pageCount,
      draft: null,
      makeCurrent: true,
    },
    { fetchImpl: deps.fetchImpl },
  )
}
