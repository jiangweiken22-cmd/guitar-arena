/**
 * P7 双卡片海报客户端(计划 §13 / 对齐 server/routes-poster.mjs 的 bundle 端点)。
 *
 * - POST /posters/bundle(幂等):body 全可选——characterId(任意配角/候选)/
 *   snapshotId(历史角色版本快照,优先于 characterId)/theme/practiceMood/guitarType/
 *   stageDescription/palette。成功 201 { bundle, sanitized };
 *   图片服务不可用 502 { error, code, bundle, sanitized }——bundle.status='failed',
 *   文字卡数据仍随包返回(诚实失败,视觉卡显示「素材生成中/稍后重试」)。
 *   与 apiFetch 的差异:502 解析为结构化结果(不抛),让页面按 code 区分
 *   「服务暂时不可用」与「这次没画出来」。
 * - GET /posters/bundles:本人历史列表(新→旧),快照冻结——换主角后旧海报仍显示旧角色。
 * - GET /posters/bundles/:id:本人详情(他人/不存在 404)。
 * - 视觉卡素材经私有媒体路由 GET /media/<assetPath> 取回(携带会话 Cookie)。
 * - 出场角色选择数据来自 GET /characters(只读,本模块不做任何角色写操作)。
 * 重试换新幂等键(服务端约定);MiniMax Key 永不进前端,这里不接触任何 Key。
 */

import { API_BASE, ApiError } from './client'
import { randomId } from '../randomId'
import { builtinCharacterAsset } from '../../domain/encouragements'
import { currentSessionUsername } from '../../domain/accounts'
import { resolvePrivateAssetUrl } from '../../domain/privateAssets'

/* ── 类型(对齐 server/poster.mjs posterBundleView / buildTextCardData) ── */

/** 角色快照(计划 §3):冻结版本,历史海报不随换主角重渲染。 */
export type BundleCharacterSnapshot = {
  characterId: string
  characterVersion: string
  name: string
  role: string
  assetUrl: string | null
}

/**
 * 文字卡数据(服务端组装的 11 项 + 主题名):
 * 日期/昵称/曲目/分钟/连续天数/点评摘要/做得好/下次重点/当前技能/主角头像/主题色。
 * 没有的数据诚实为 null/空数组,前端排版时显示「暂无」,绝不编造。
 * 分钟只是练习时长记录,不代表任何准确率。
 */
export type PosterTextCardData = {
  date?: string
  nickname?: string | null
  scoreTitle?: string | null
  minutesToday?: number
  streakDays?: number
  commentSummary?: string | null
  strengths?: string[]
  nextFocus?: string | null
  currentSkills?: string[]
  protagonistAvatar?: string | null
  themeColor?: string
  theme?: string | null
}

export type PosterBundle = {
  id: string
  userId?: string
  theme: string
  /**
   * 海报标题(印在视觉卡上)。新服务端随 poster_bundles 快照保存；旧记录
   * 仍由 bundleTitleOf 从本机登记簿或默认标题兼容读取。
   */
  title?: string
  status: 'generated' | 'failed'
  visualAssetPath?: string
  visualMimeType?: string
  visualWidth?: number
  visualHeight?: number
  textCardData: PosterTextCardData
  characterSnapshot: BundleCharacterSnapshot
  promptHash?: string
  modelVersion?: string
  errorMessage?: string
  createdAt: string
}

export type CreatePosterBundleInput = {
  /** Retry only the illustration, freezing this owned historical bundle's data. */
  sourceBundleId?: string
  /** Title rendered on the visual card; omitted keeps legacy server behavior. */
  title?: string
  characterId?: string
  /** 历史角色版本快照 id(character_snapshots 行);优先于 characterId。 */
  snapshotId?: string
  theme?: string
  practiceMood?: string
  guitarType?: string
  stageDescription?: string
  /** 自定义色,1-6 个十六进制颜色(如 #5B67D8)。 */
  palette?: string[]
}

export type CreatePosterBundleResult =
  | { ok: true; bundle: PosterBundle; sanitized: boolean }
  | { ok: false; status: number; code: string | null; message: string; bundle?: PosterBundle; sanitized: boolean }

/** 角色选择器所需的最小角色视图(来自 GET /characters,只读)。 */
export type PosterCharacterOption = {
  id: string
  name: string
  role: string
  stageStatus: 'protagonist' | 'companion' | 'candidate'
  personality?: string
  colorPalette: string[]
  /** 当前素材地址(/media/...);素材未就绪时为 null,前端用首字占位。 */
  assetUrl: string | null
  assetVersion: string
}

export type PosterRoster = {
  activeProtagonistId: string
  activeCompanionIds: string[]
}

export type PosterBundleApiDeps = {
  fetchImpl?: typeof fetch
  /** 显式幂等键;缺省每次调用自动生成(重试即新键,与服务端约定一致)。 */
  idempotencyKey?: string
}

/* ── 解析(防御式,脏数据不炸页面) ── */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function asString(value: unknown): string | undefined {
  return typeof value === 'string' ? value : undefined
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' ? value : null
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : []
}

export function parseCharacterSnapshot(value: unknown): BundleCharacterSnapshot {
  const record = isRecord(value) ? value : {}
  return {
    characterId: asString(record.characterId) ?? '',
    characterVersion: asString(record.characterVersion) ?? '',
    name: asString(record.name) ?? '小伙伴',
    role: asString(record.role) ?? 'protagonist',
    assetUrl: asNullableString(record.assetUrl),
  }
}

export function parseTextCardData(value: unknown): PosterTextCardData {
  if (!isRecord(value)) return {}
  return {
    ...(typeof value.date === 'string' ? { date: value.date } : {}),
    ...(typeof value.nickname === 'string' || value.nickname === null ? { nickname: value.nickname as string | null } : {}),
    ...(typeof value.scoreTitle === 'string' || value.scoreTitle === null ? { scoreTitle: value.scoreTitle as string | null } : {}),
    ...(typeof value.minutesToday === 'number' ? { minutesToday: value.minutesToday } : {}),
    ...(typeof value.streakDays === 'number' ? { streakDays: value.streakDays } : {}),
    ...(typeof value.commentSummary === 'string' || value.commentSummary === null ? { commentSummary: value.commentSummary as string | null } : {}),
    ...(Array.isArray(value.strengths) ? { strengths: asStringArray(value.strengths) } : {}),
    ...(typeof value.nextFocus === 'string' || value.nextFocus === null ? { nextFocus: value.nextFocus as string | null } : {}),
    ...(Array.isArray(value.currentSkills) ? { currentSkills: asStringArray(value.currentSkills) } : {}),
    ...(typeof value.protagonistAvatar === 'string' || value.protagonistAvatar === null
      ? { protagonistAvatar: value.protagonistAvatar as string | null } : {}),
    ...(typeof value.themeColor === 'string' ? { themeColor: value.themeColor } : {}),
    ...(typeof value.theme === 'string' || value.theme === null ? { theme: value.theme as string | null } : {}),
  }
}

export function parsePosterBundle(value: unknown): PosterBundle | null {
  if (!isRecord(value)) return null
  if (typeof value.id !== 'string' || typeof value.theme !== 'string') return null
  if (value.status !== 'generated' && value.status !== 'failed') return null
  return {
    id: value.id,
    ...(typeof value.userId === 'string' ? { userId: value.userId } : {}),
    theme: value.theme,
    ...(typeof value.title === 'string' ? { title: value.title } : {}),
    status: value.status,
    ...(typeof value.visualAssetPath === 'string' ? { visualAssetPath: value.visualAssetPath } : {}),
    ...(typeof value.visualMimeType === 'string' ? { visualMimeType: value.visualMimeType } : {}),
    ...(Number.isInteger(value.visualWidth) ? { visualWidth: value.visualWidth as number } : {}),
    ...(Number.isInteger(value.visualHeight) ? { visualHeight: value.visualHeight as number } : {}),
    textCardData: parseTextCardData(value.textCardData),
    characterSnapshot: parseCharacterSnapshot(value.characterSnapshot),
    ...(typeof value.promptHash === 'string' ? { promptHash: value.promptHash } : {}),
    ...(typeof value.modelVersion === 'string' ? { modelVersion: value.modelVersion } : {}),
    ...(typeof value.errorMessage === 'string' ? { errorMessage: value.errorMessage } : {}),
    createdAt: typeof value.createdAt === 'string' ? value.createdAt : '',
  }
}

/* ── 端点 ── */

/** 视觉卡素材的私有媒体地址(对齐 GET /media/* 路由;assetPath 是 MEDIA_DIR 相对路径)。 */
export function bundleAssetUrl(assetPath: string): string {
  return `/media/${assetPath.replace(/^\/+/, '')}`
}

/** 取回视觉卡素材二进制。新记录为 MiniMax 位图；历史 SVG 仍兼容读取。 */
export async function fetchBundleVisual(assetPath: string, deps: PosterBundleApiDeps = {}): Promise<Blob> {
  const doFetch = deps.fetchImpl ?? fetch
  let response: Response
  try {
    response = await doFetch(bundleAssetUrl(assetPath), { credentials: 'same-origin' })
  } catch (error) {
    throw new ApiError(0, error instanceof Error ? error.message : '网络连接失败')
  }
  if (!response.ok) throw new ApiError(response.status, '视觉卡素材暂时取不回来')
  return response.blob()
}

/**
 * 生成双卡片海报。201 与 502 都解析为结构化结果;
 * 400(参数问题)、401、404(角色/快照不存在)、409(幂等冲突/主题下架)与网络异常
 * 按 ApiError 抛出——400/404 修正参数后可用同键重试。
 */
export async function createPosterBundle(
  input: CreatePosterBundleInput,
  deps: PosterBundleApiDeps = {},
): Promise<CreatePosterBundleResult> {
  const doFetch = deps.fetchImpl ?? fetch
  const body: Record<string, unknown> = {}
  if (input.sourceBundleId) body.sourceBundleId = input.sourceBundleId
  if (typeof input.title === 'string') body.title = input.title.trim()
  if (input.characterId) body.characterId = input.characterId
  if (input.snapshotId) body.snapshotId = input.snapshotId
  for (const field of ['theme', 'practiceMood', 'guitarType', 'stageDescription'] as const) {
    const value = input[field]?.trim()
    if (value) body[field] = value
  }
  if (Array.isArray(input.palette) && input.palette.length > 0) body.palette = input.palette

  let response: Response
  try {
    response = await doFetch(`${API_BASE}/posters/bundle`, {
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
  const bundle = isRecord(payload) ? parsePosterBundle(payload.bundle) : null

  if (response.status === 201 && bundle) return { ok: true, bundle, sanitized }
  if (response.status === 502) {
    const message = isRecord(payload) && typeof payload.error === 'string' ? payload.error : '海报视觉素材生成失败，请稍后重试'
    const code = isRecord(payload) && typeof payload.code === 'string' ? payload.code : null
    return { ok: false, status: 502, code, message, ...(bundle ? { bundle } : {}), sanitized }
  }
  const message = isRecord(payload) && typeof payload.error === 'string' ? payload.error : `请求失败(${response.status})`
  throw new ApiError(response.status, message, payload)
}

/** 本人双卡片海报历史列表(新→旧);未登录/离线等异常由调用方决定降级。 */
export async function listPosterBundles(deps: PosterBundleApiDeps = {}): Promise<PosterBundle[]> {
  const doFetch = deps.fetchImpl ?? fetch
  let response: Response
  try {
    response = await doFetch(`${API_BASE}/posters/bundles`, { credentials: 'same-origin' })
  } catch (error) {
    throw new ApiError(0, error instanceof Error ? error.message : '网络连接失败')
  }
  const payload: unknown = response.status === 204 ? {} : await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = isRecord(payload) && typeof payload.error === 'string' ? payload.error : `请求失败(${response.status})`
    throw new ApiError(response.status, message, payload)
  }
  const rows = isRecord(payload) && Array.isArray(payload.bundles) ? payload.bundles : []
  return rows.map(parsePosterBundle).filter((bundle): bundle is PosterBundle => bundle !== null)
}

/** 本人海报详情;他人/不存在 404(不暴露存在性)。 */
export async function getPosterBundle(id: string, deps: PosterBundleApiDeps = {}): Promise<PosterBundle> {
  const doFetch = deps.fetchImpl ?? fetch
  let response: Response
  try {
    response = await doFetch(`${API_BASE}/posters/bundles/${encodeURIComponent(id)}`, { credentials: 'same-origin' })
  } catch (error) {
    throw new ApiError(0, error instanceof Error ? error.message : '网络连接失败')
  }
  const payload: unknown = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = isRecord(payload) && typeof payload.error === 'string' ? payload.error : `请求失败(${response.status})`
    throw new ApiError(response.status, message, payload)
  }
  const bundle = isRecord(payload) ? parsePosterBundle(payload.bundle) : null
  if (!bundle) throw new ApiError(502, '海报数据格式异常')
  return bundle
}

/**
 * 出场角色选择数据(只读 GET /characters;学员首次访问服务端会懒种子六默认角色)。
 * character-roster-v2 关闭时调用方应跳过本请求,生成时走服务端默认主角。
 */
export async function listPosterCharacters(
  deps: PosterBundleApiDeps = {},
): Promise<{ characters: PosterCharacterOption[]; roster: PosterRoster | null }> {
  const doFetch = deps.fetchImpl ?? fetch
  let response: Response
  try {
    response = await doFetch(`${API_BASE}/characters`, { credentials: 'same-origin' })
  } catch (error) {
    throw new ApiError(0, error instanceof Error ? error.message : '网络连接失败')
  }
  const payload: unknown = await response.json().catch(() => ({}))
  if (!response.ok) {
    const message = isRecord(payload) && typeof payload.error === 'string' ? payload.error : `请求失败(${response.status})`
    throw new ApiError(response.status, message, payload)
  }
  const rosterRecord = isRecord(payload) && isRecord(payload.roster) ? payload.roster : null
  const roster: PosterRoster | null = rosterRecord && typeof rosterRecord.activeProtagonistId === 'string'
    ? {
        activeProtagonistId: rosterRecord.activeProtagonistId,
        activeCompanionIds: asStringArray(rosterRecord.activeCompanionIds),
      }
    : null
  const rows = isRecord(payload) && Array.isArray(payload.characters) ? payload.characters : []
  const characters = rows.flatMap((value): PosterCharacterOption[] => {
    if (!isRecord(value) || typeof value.id !== 'string' || typeof value.name !== 'string') return []
    /* 用户生成图只消费已批准成功版本。官方默认六角色可按稳定模板读取本地立绘；
       自定义和私人旧角色不使用此回退，generation/pending 绝不冒充已批准素材。 */
    const approvedAsset = isRecord(value.approvedAsset) ? value.approvedAsset : null
    const assetPath = approvedAsset && approvedAsset.status === 'succeeded'
      ? asString(approvedAsset.assetPath) ?? null
      : null
    const source = asString(value.source)
    const builtin = source === 'default' || source === 'legacy'
      ? builtinCharacterAsset({ templateId: asString(value.templateId), source, name: value.name })
      : null
    const defaultAsset = builtin ? resolvePrivateAssetUrl(builtin, currentSessionUsername(), '') : null
    const stage = asString(value.stageStatus)
    return [{
      id: value.id,
      name: value.name,
      role: asString(value.role) ?? 'companion',
      stageStatus: stage === 'protagonist' || stage === 'companion' ? stage : 'candidate',
      ...(typeof value.personality === 'string' ? { personality: value.personality } : {}),
      colorPalette: asStringArray(value.colorPalette),
      assetUrl: assetPath ? bundleAssetUrl(assetPath) : asString(value.assetUrl) ?? defaultAsset,
      assetVersion: asString(value.assetVersion) ?? '',
    }]
  })
  return { characters, roster }
}
