/**
 * P2 角色库类型化客户端(计划 §2 六默认角色 / §3 角色数据结构 / §4 自定义角色流程;
 * 契约对齐 server/routes-characters.mjs + server/characters.mjs)。
 *
 * 口径要点:
 * - 出场状态以花名册(roster)为准,服务端派生 stageStatus:protagonist / companion / candidate;
 * - generation 是只读派生的素材任务状态(queued/running/succeeded/failed),不回写角色行,
 *   前端展示状态时优先看 generation,其次看角色行 status(诚实边界:绝不伪造「已生成」);
 * - 提示词状态机 draft → confirmed → queued:未确认不得调用任何生成,
 *   confirm-generation 是素材生成的唯一入口,body.prompt 可携带用户编辑后的提示词;
 * - 删除:默认角色与当前主角不可删(服务端 409),前端只做二次确认;
 * - 所有 mutation 由 apiFetch 自动携带 Idempotency-Key,调用方也可固定同一个键做安全重试。
 */

import { apiFetch, ApiError } from './client'
import { getSessionUser } from './auth'
import { validateCharacterStats, type CharacterStats } from '../../domain/stats'
import type { ApiDeps } from './practice'
import { mediaAssetUrl } from '../assets/serverTasks'
import { currentSessionUsername } from '../../domain/accounts'

type WriteOptions = ApiDeps & { idempotencyKey?: string }

/* 角色变更后让首页、海报和展示台立即重读同一份 presentation。
   保持一个极小的发布订阅边界，避免为跨页面失效另引状态库。 */
const presentationInvalidationListeners = new Set<() => void>()
/* Per-account in-flight GET /presentation requests. */
const presentationInflight = new Map<string, Promise<CharacterPresentation>>()

export function subscribePresentationInvalidation(listener: () => void): () => void {
  presentationInvalidationListeners.add(listener)
  return () => presentationInvalidationListeners.delete(listener)
}

function invalidatePresentation(): void {
  /* A mutation can finish while the first /presentation request is still in
     flight.  Drop that promise before notifying mounted views so their
     refresh starts from the new roster instead of reusing the old response. */
  const accountKey = currentSessionUsername() ?? 'guest'
  presentationInflight.delete(accountKey)
  for (const listener of presentationInvalidationListeners) listener()
}

async function invalidatingMutation<T>(request: Promise<T>): Promise<T> {
  const result = await request
  invalidatePresentation()
  return result
}

export type CharacterSource = 'default' | 'custom' | 'legacy'
/** 角色行 status(素材状态的落库镜像;生成队列不回写,可能与 generation 短暂不一致)。 */
export type CharacterStatus = 'fallback' | 'generating' | 'ready' | 'failed'
/** 提示词状态机:draft(草稿,未确认) → confirmed/queued(已确认,已入队)。 */
export type PromptStatus = 'draft' | 'confirmed' | 'queued'
/** 舞台出场状态(花名册派生):主角 / 配角(舞台上) / 候选区。 */
export type StageStatus = 'protagonist' | 'companion' | 'candidate'

/** 当前素材任务的只读派生状态(GET /characters 时由 generated_assets 联查)。 */
export type CharacterGeneration = {
  status: 'queued' | 'pending' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  /** 生成成功后的素材相对路径(MEDIA_DIR 相对),经 /media/ 取用。 */
  assetPath?: string
  /** 占位素材相对路径(失败时的中性占位,绝不伪装成生成成功)。 */
  fallbackPath?: string
  errorCode?: string
}

/** approved/pending 素材引用(素材审批状态机,计划A §6):由 generated_assets 联查派生。 */
export type CharacterAssetRef = {
  status: CharacterGeneration['status']
  assetPath?: string
  fallbackPath?: string
  errorCode?: string
}

export type CharacterView = {
  id: string
  userId: string
  source: CharacterSource
  templateId?: string
  name: string
  role: 'protagonist' | 'companion'
  personality: string
  speciesOrType: string
  clothing: string
  colorPalette: string[]
  favoriteElements: string[]
  customPrompt?: string
  promptStatus: PromptStatus
  assetVersion: string
  status: CharacterStatus
  idleAssetId?: string
  guitarAssetId?: string
  reactionAssetIds: string[]
  /** 已确认(approved)的展示素材:唯一可对外展示的生成图。 */
  approvedAssetId?: string
  approvedVersion?: string
  /** 生成成功但未经用户确认的新图:只在角色管理里展示待确认,不进首页/海报/漫画/展示台/对话。 */
  pendingAssetId?: string
  pendingVersion?: string
  stageStatus: StageStatus
  generation?: CharacterGeneration
  approvedAsset?: CharacterAssetRef
  pendingAsset?: CharacterAssetRef
  createdAt: string
  updatedAt: string
}

export type CharacterRoster = {
  userId: string
  activeProtagonistId: string | null
  activeCompanionIds: string[]
  candidateCharacterIds: string[]
  customCharacterIds: string[]
  /** null means the account can keep saving custom characters without a UI cap. */
  maxCustomCharacters: number | null
  maxActiveCharacters: number
  updatedAt: string
}

export type CharacterListResult = {
  characters: CharacterView[]
  roster: CharacterRoster | null
  /** 游标分页(仅带 limit 请求时返回):还有下一页时为字符串,否则为 null。 */
  nextCursor?: string | null
  /** 游标分页(仅带 limit 请求时返回):本人角色总数(含默认/legacy/custom)。 */
  total?: number
}

/** GET /characters:本人角色库(学员首次访问服务端懒种子六默认角色)。
    带 limit 时启用游标分页(角色库无限保存,角色管理分页加载);
    不带参数时保持原契约:全量返回,无 nextCursor/total。 */
export function fetchCharacters(
  deps: ApiDeps & { cursor?: string | null; limit?: number } = {},
): Promise<CharacterListResult> {
  const { cursor, limit, ...apiDeps } = deps
  const params = new URLSearchParams()
  if (typeof limit === 'number' && Number.isInteger(limit) && limit > 0) params.set('limit', String(limit))
  if (cursor) params.set('cursor', cursor)
  const query = params.toString()
  return apiFetch<CharacterListResult>(query ? `/characters?${query}` : '/characters', apiDeps)
}

export async function fetchCharacterStats(characterId: string, options: ApiDeps = {}): Promise<CharacterStats> {
  const username = getSessionUser()?.username
  if (!username) throw new ApiError(401, 'Please sign in again')
  const data = await apiFetch<unknown>(`/characters/${encodeURIComponent(characterId)}/stats`, {
    ...options,
    expectedUsername: username,
  })
  if (!validateCharacterStats(data, characterId)) throw new Error('Invalid character stats response')
  return data
}

/* ── 自定义角色:草稿与提示词确认(计划 §4) ── */

export type CharacterDraftInput = {
  name: string
  speciesOrType: string
  personality: string
  clothing: string
  /** 1-6 个十六进制颜色(主色在前)。 */
  colorPalette: string[]
  favoriteElements: string[]
  extraRequest?: string
}

export type CharacterDraftResult = { character: CharacterView }

/**
 * POST /characters/draft:保存草稿 + 服务端生成的系统提示词,不触发任何生成。
 * 退出编辑页面保存草稿即此语义;自定义角色数量由服务端资源与权限策略控制。
 */
export function createCharacterDraft(
  input: CharacterDraftInput,
  options: WriteOptions = {},
): Promise<CharacterDraftResult> {
  return apiFetch<CharacterDraftResult>('/characters/draft', {
    method: 'POST',
    body: input,
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export type ConfirmGenerationResult = { character: CharacterView; taskId: string }

/**
 * POST /characters/:id/confirm-generation:确认提示词后入队 generation 队列(唯一生成入口);
 * prompt 为用户(可能编辑过)的提示词。额度超限服务端诚实 429。
 */
export function confirmCharacterGeneration(
  characterId: string,
  input: { prompt?: string } = {},
  options: WriteOptions = {},
): Promise<ConfirmGenerationResult> {
  return apiFetch<ConfirmGenerationResult>(`/characters/${characterId}/confirm-generation`, {
    method: 'POST',
    body: input.prompt === undefined ? {} : { prompt: input.prompt },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/* ── 花名册操作 ── */

export type CharacterMutationResult = { character: CharacterView; roster: CharacterRoster }

/**
 * 按 templateId 在花名册里找换装目标(主角/配角/候选全区)。
 * 换装双写用:本地 AVATARS 目录 id 即 legacy/默认模板 id(2026-10-03)。
 */
export function findRosterCharacterByTemplateId(
  presentation: Pick<CharacterPresentation, 'activeProtagonist' | 'activeCompanions' | 'candidateCharacters'>,
  templateId: string,
): CharacterView | null {
  const all = [presentation.activeProtagonist, ...presentation.activeCompanions, ...presentation.candidateCharacters]
    .filter((character): character is CharacterView => Boolean(character))
  return all.find((character) => character.templateId === templateId) ?? null
}

/** POST /characters/:id/set-protagonist:任一配角/候选升主角;旧主角回候选区不消失。 */
export function setCharacterProtagonist(
  characterId: string,
  options: WriteOptions = {},
): Promise<CharacterMutationResult> {
  return invalidatingMutation(apiFetch<CharacterMutationResult>(`/characters/${characterId}/set-protagonist`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }))
}

/**
 * POST /characters/:id/set-companion:active=true(默认)候选 → 舞台配角;
 * active=false 配角 → 候选区(「移出舞台」,角色不消失)。主角不可移出(409)。
 */
export function setCharacterCompanion(
  characterId: string,
  input: { active?: boolean } = {},
  options: WriteOptions = {},
): Promise<CharacterMutationResult> {
  return invalidatingMutation(apiFetch<CharacterMutationResult>(`/characters/${characterId}/set-companion`, {
    method: 'POST',
    body: input.active === undefined ? {} : { active: input.active },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }))
}

/**
 * POST /characters/:id/regenerate:asset_version 递增后重新入队(生成失败重试同语义);
 * 草稿角色须先确认提示词(409);旧版本素材与历史快照保留。额度超限 429。
 */
export function regenerateCharacter(
  characterId: string,
  options: WriteOptions = {},
): Promise<ConfirmGenerationResult> {
  return apiFetch<ConfirmGenerationResult>(`/characters/${characterId}/regenerate`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export type DeleteCharacterResult = { ok: true; deletedId: string; roster: CharacterRoster | null }

/**
 * DELETE /characters/:id:仅自定义角色可删;默认角色与当前主角 409(前端先做二次确认)。
 * 历史快照保留;删除后默认角色仍在候选区。
 */
export function deleteCharacter(
  characterId: string,
  options: WriteOptions = {},
): Promise<DeleteCharacterResult> {
  return invalidatingMutation(apiFetch<DeleteCharacterResult>(`/characters/${characterId}`, {
    method: 'DELETE',
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }))
}

/* ── 角色资料编辑(原型 30;仅自定义角色) ── */

/** 可编辑字段:名字/性格(职责)/服装/配色/喜欢元素;类型、形象与提示词不在编辑范围。 */
export type CharacterUpdateInput = {
  name?: string
  personality?: string
  clothing?: string
  colorPalette?: string[]
  favoriteElements?: string[]
}

export type UpdateCharacterResult = { character: CharacterView }

/**
 * PATCH /characters/:id:改自定义角色的资料(仅 source='custom';
 * default/legacy 固定角色服务端 409 诚实文案,前端在编辑页直接显示禁用态)。
 * 只传要改的字段;形象素材与提示词不动,改形象走「重新生成」。
 */
export function updateCharacter(
  characterId: string,
  input: CharacterUpdateInput,
  options: WriteOptions = {},
): Promise<UpdateCharacterResult> {
  return invalidatingMutation(apiFetch<UpdateCharacterResult>(`/characters/${characterId}`, {
    method: 'PATCH',
    body: input,
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }))
}

/* ── 素材审批状态机(计划A §6:只有用户确认的图才对外展示) ── */

export type ApproveAssetResult = { character: CharacterView }

/**
 * POST /characters/:id/approve-asset:确认使用当前 pending 新形象(pending → approved)。
 * 无待确认形象时服务端 409。
 */
export function approveCharacterAsset(
  characterId: string,
  options: WriteOptions = {},
): Promise<ApproveAssetResult> {
  return invalidatingMutation(apiFetch<ApproveAssetResult>(`/characters/${characterId}/approve-asset`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }))
}

/**
 * POST /characters/:id/reject-asset:暂不使用当前 pending 新形象(仅清 pending,旧 approved 保留)。
 * 无待确认形象时服务端 409。
 */
export function rejectCharacterAsset(
  characterId: string,
  options: WriteOptions = {},
): Promise<ApproveAssetResult> {
  return invalidatingMutation(apiFetch<ApproveAssetResult>(`/characters/${characterId}/reject-asset`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }))
}

/* ── 统一角色展示数据(GET /api/v1/presentation,计划 §5) ── */

export type PresentationScene = {
  worldId: string
  theme?: string
  style?: string
  primaryColor?: string
  secondaryColor?: string
}

/** 当前主角的已确认展示素材;assetPath 经 mediaAssetUrl 取用。 */
export type PresentationApprovedAsset = {
  characterId: string
  assetId: string
  version: string
  assetPath: string
  assetUrl: string
}

export type CharacterPresentation = {
  roster: CharacterRoster | null
  activeProtagonist: CharacterView | null
  activeCompanions: CharacterView[]
  candidateCharacters: CharacterView[]
  selectedScene: PresentationScene | null
  approvedAsset: PresentationApprovedAsset | null
}

/* 多 hook 并发挂载时合并同一账号的请求。账号作为 key，避免切换会话时
   新账号复用旧账号尚未完成的私有角色响应。 */

/** GET /presentation:统一角色展示数据;ken 等无花名册账号 activeProtagonist 为 null(调用方回退本机档案)。 */
export function fetchPresentation(deps: ApiDeps = {}): Promise<CharacterPresentation> {
  if (deps.fetchImpl) return apiFetch<CharacterPresentation>('/presentation', deps)
  const accountKey = currentSessionUsername() ?? 'guest'
  const current = presentationInflight.get(accountKey)
  if (current) return current
  const request = apiFetch<CharacterPresentation>('/presentation', deps)
    .finally(() => { presentationInflight.delete(accountKey) })
  presentationInflight.set(accountKey, request)
  return request
}

/* ── 展示辅助 ── */

/**
 * 系统提示词预览:与服务端 buildCustomCharacterPrompt 同一公式,向导向用户展示
 * 「系统生成的 Kimi 提示词」供查看/编辑;确认后随 confirm-generation 提交编辑版。
 */
export function buildCharacterPromptPreview(input: CharacterDraftInput): string {
  const lines = [
    `生成原创吉他学习陪练角色“${input.name}”。`,
    `${input.speciesOrType}，${input.clothing}，性格${input.personality}。`,
    `主色与辅助色:${input.colorPalette.join(' / ')}。`,
    `喜欢的吉他元素:${input.favoriteElements.length > 0 ? input.favoriteElements.join('、') : '木吉他'}。`,
  ]
  const extra = (input.extraRequest ?? '').trim()
  if (extra) lines.push(`额外要求:${extra}。`)
  lines.push(
    '高质量 3D 儿童绘本风，完整全身，透明背景，正面三分之二视角，干净轮廓，柔和接触阴影。',
    '原创角色、原创世界、原创吉他学习产品视觉，不得复制任何动画片、游戏、品牌或影视角色。',
    '不要出现汉字、文字、字母、数字、Logo、水印、品牌标志。',
  )
  return lines.join('\n')
}

/** 前端视角的素材展示状态:生成中 > 待确认 > 已确认就绪 > 失败 > 占位。 */
export type CharacterAssetDisplay = 'ready' | 'generating' | 'failed' | 'fallback' | 'pending-approval'

export function characterAssetDisplay(character: CharacterView): CharacterAssetDisplay {
  const task = character.generation
  if (task) {
    if (task.status === 'queued' || task.status === 'pending' || task.status === 'running') return 'generating'
  }
  /* 素材审批状态机(计划A §6):生成成功的新图先入 pending,确认前绝不当作「就绪」展示。
     以服务端 pending_asset_id 为准;generation 已 succeeded 但 pending 尚未回写、
     且角色行仍是 generating(未被 approve/reject 落定)时也按待确认处理——
     reject 后行状态落为 fallback/ready,不会把已否决的图再次判成待确认。 */
  if (character.pendingAsset?.assetPath) return 'pending-approval'
  if (task?.status === 'succeeded' && task.assetPath && !character.approvedAsset?.assetPath
    && character.status === 'generating') return 'pending-approval'
  if (character.approvedAsset?.assetPath) return 'ready'
  if (task?.status === 'failed') return 'failed'
  if (character.status === 'generating') return 'generating'
  if (character.status === 'failed') return 'failed'
  return 'fallback'
}

/**
 * 角色图展示地址(对外展示口径,计划A §6):只有用户确认的 approved 图才返回生成素材;
 * 生成失败时取中性占位 fallbackPath(如实展示失败,不冒充成功);
 * pending(生成成功未确认)与生成中一律返回 null,由 UI 显示原角色/fallback 插画位。
 * 均为 MEDIA_DIR 相对路径,经私有媒体路由 /media/ 取用(携带会话 Cookie)。
 */
export function characterImageUrl(character: CharacterView): string | null {
  const approvedPath = character.approvedAsset?.assetPath
  if (approvedPath) return mediaAssetUrl(approvedPath)
  if (character.generation?.status === 'failed' && character.generation.fallbackPath) {
    return mediaAssetUrl(character.generation.fallbackPath)
  }
  return null
}

/**
 * 待确认新形象地址(仅角色管理内的确认入口使用):pending 素材优先,
 * 其次才是刚 succeeded 尚未回写 pending 的当前任务结果;其他状态返回 null。
 */
export function pendingImageUrl(character: CharacterView): string | null {
  const path = character.pendingAsset?.assetPath
    ?? (character.generation?.status === 'succeeded' ? character.generation.assetPath : undefined)
  return path ? mediaAssetUrl(path) : null
}

/** 自定义角色是否已达服务端上限;null 表示无限保存。 */
export function customCharacterLimitReached(result: CharacterListResult): boolean {
  const max = result.roster?.maxCustomCharacters
  if (max === null || max === undefined) return false
  const count = result.roster?.customCharacterIds.length
    ?? result.characters.filter((character) => character.source === 'custom').length
  return count >= max
}
