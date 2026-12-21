import { randomId } from '../randomId'
/**
 * P14 海报服务端契约客户端(对齐 server/routes-poster.mjs)。
 * - POST /posters/generate:同步短任务,201 返回 { poster, sanitized };
 *   Kimi 不可用/输出不安全时落 failed 行并 502 { error, code, poster, sanitized }。
 *   与 apiFetch 的差异:502 也返回结构化结果(不抛),让页面能按 code 区分
 *   「服务暂时不可用」与「这次没画出来」,并拿到 failed 海报行。
 * - GET /posters:当前用户海报列表(新→旧)。
 * - 新海报视觉素材是 MiniMax 位图；历史 SVG 仍可经私有媒体路由读取。
 * 重试换新幂等键(服务端约定);MiniMax Key 永不进前端,这里不接触任何 Key。
 */

import { API_BASE, ApiError } from '../api/client'

/** 对齐 routes-poster.mjs posterRow 的字段。 */
export type PosterRecord = {
  id: string
  theme: string
  title: string
  comment: string
  specialRequest?: string
  status: 'generated' | 'failed'
  assetPath?: string
  mimeType?: string
  width?: number
  height?: number
  promptHash: string
  modelVersion?: string
  errorMessage?: string
  createdAt: string
}

export type GeneratePosterInput = {
  theme: string
  title: string
  comment: string
  specialRequest?: string
}

export type GeneratePosterResult =
  | { ok: true; poster: PosterRecord; sanitized: boolean }
  | { ok: false; status: number; code: string | null; message: string; poster?: PosterRecord; sanitized: boolean }

export type PosterApiDeps = {
  fetchImpl?: typeof fetch
  /** 显式幂等键;缺省每次调用自动生成(重试即新键,与服务端约定一致)。 */
  idempotencyKey?: string
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function parsePoster(value: unknown): PosterRecord | null {
  if (!isRecord(value)) return null
  if (typeof value.id !== 'string' || typeof value.theme !== 'string') return null
  if (typeof value.title !== 'string' || typeof value.comment !== 'string') return null
  if (value.status !== 'generated' && value.status !== 'failed') return null
  return {
    id: value.id,
    theme: value.theme,
    title: value.title,
    comment: value.comment,
    ...(typeof value.specialRequest === 'string' ? { specialRequest: value.specialRequest } : {}),
    status: value.status,
    ...(typeof value.assetPath === 'string' ? { assetPath: value.assetPath } : {}),
    ...(typeof value.mimeType === 'string' ? { mimeType: value.mimeType } : {}),
    ...(Number.isInteger(value.width) ? { width: value.width as number } : {}),
    ...(Number.isInteger(value.height) ? { height: value.height as number } : {}),
    promptHash: typeof value.promptHash === 'string' ? value.promptHash : '',
    ...(typeof value.modelVersion === 'string' ? { modelVersion: value.modelVersion } : {}),
    ...(typeof value.errorMessage === 'string' ? { errorMessage: value.errorMessage } : {}),
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
  }
}

/** 当前用户海报列表(新→旧);未登录/离线等异常由调用方决定降级。 */
export async function listPosters(deps: PosterApiDeps = {}): Promise<PosterRecord[]> {
  const doFetch = deps.fetchImpl ?? fetch
  let response: Response
  try {
    response = await doFetch(`${API_BASE}/posters`, { credentials: 'same-origin' })
  } catch (error) {
    throw new ApiError(0, error instanceof Error ? error.message : '网络连接失败')
  }
  const payload: unknown = response.status === 204 ? {} : await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = isRecord(payload) && typeof payload.error === 'string' ? payload.error : `请求失败(${response.status})`
    throw new ApiError(response.status, message)
  }
  const rows = isRecord(payload) && Array.isArray(payload.posters) ? payload.posters : []
  return rows.map(parsePoster).filter((poster): poster is PosterRecord => poster !== null)
}

/**
 * 生成海报视觉位图。201 与 502 都解析为结构化结果;400(参数问题)、401、
 * 409(幂等冲突)与网络异常按 ApiError 抛出——400 修正参数后可用同键重试。
 */
export async function generatePoster(input: GeneratePosterInput, deps: PosterApiDeps = {}): Promise<GeneratePosterResult> {
  const doFetch = deps.fetchImpl ?? fetch
  const body: Record<string, string> = {
    theme: input.theme,
    title: input.title,
    comment: input.comment,
  }
  const special = input.specialRequest?.trim()
  if (special) body.specialRequest = special

  let response: Response
  try {
    response = await doFetch(`${API_BASE}/posters/generate`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'content-type': 'application/json', 'idempotency-key': deps.idempotencyKey ?? randomId() },
      body: JSON.stringify(body),
    })
  } catch (error) {
    throw new ApiError(0, error instanceof Error ? error.message : '网络连接失败')
  }
  const payload: unknown = await response.json().catch(() => ({}))
  const sanitized = isRecord(payload) && payload.sanitized === true
  const poster = isRecord(payload) ? parsePoster(payload.poster) : null

  if (response.status === 201 && poster) return { ok: true, poster, sanitized }
  if (response.status === 502) {
    const message = isRecord(payload) && typeof payload.error === 'string' ? payload.error : '海报生成失败，请稍后重试'
    const code = isRecord(payload) && typeof payload.code === 'string' ? payload.code : null
    return { ok: false, status: 502, code, message, ...(poster ? { poster } : {}), sanitized }
  }
  const message = isRecord(payload) && typeof payload.error === 'string' ? payload.error : `请求失败(${response.status})`
  throw new ApiError(response.status, message)
}

/** 海报视觉素材的私有媒体地址(历史 SVG 与新位图均可读取)。 */
export function posterAssetUrl(assetPath: string): string {
  return `/media/${assetPath.replace(/^\/+/, '')}`
}

/** 取回历史 SVG 或新位图二进制，保留服务端真实 MIME。 */
export async function fetchPosterAsset(assetPath: string, deps: PosterApiDeps = {}): Promise<Blob> {
  const doFetch = deps.fetchImpl ?? fetch
  let response: Response
  try {
    response = await doFetch(posterAssetUrl(assetPath), { credentials: 'same-origin' })
  } catch (error) {
    throw new ApiError(0, error instanceof Error ? error.message : '网络连接失败')
  }
  if (!response.ok) throw new ApiError(response.status, '海报装饰素材暂时取不回来')
  return response.blob()
}

/** 旧调用方别名：仅在历史 SVG 合成入口使用。 */
export function posterSvgUrl(assetPath: string): string { return posterAssetUrl(assetPath) }

/** 旧调用方别名：读取历史 SVG 文本；位图应使用 fetchPosterAsset。 */
export async function fetchPosterSvg(assetPath: string, deps: PosterApiDeps = {}): Promise<string> {
  const blob = await fetchPosterAsset(assetPath, deps)
  return blob.text()
}
