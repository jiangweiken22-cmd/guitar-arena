/**
 * 个性化素材生成队列(规格第 4 章)。
 * 每个学员的世界档案(PersonalWorldProfile)引导完成后,按优先级提交首批生成任务;
 * 任务记录带幂等键(userId+worldId+generationVersion+kind+variant+promptHash),
 * 相同键不重复生成;失败可重试,重试递增 generationVersion,旧素材保留。
 */

import type { PersonalWorldProfile } from './world'
import { hashString } from './world'

export type GeneratedAssetKind =
  | 'avatar-idle'
  | 'avatar-guitar'
  | 'avatar-reaction'
  | 'companion'
  | 'stage'
  | 'stage-prop'
  | 'shop-thumbnail'
  | 'shop-stage-item'
  | 'chest'
  | 'easter-egg'
  | 'poster-background'
  /** §一 角色皮肤整套素材(2026-10-03):variant=skinId,绑定 characterId/characterVersion */
  | 'skin'

export type GeneratedAssetStatus =
  | 'queued'
  | 'generating'
  | 'ready'
  | 'failed'
  | 'cancelled'

export type GeneratedAsset = {
  id: string
  userId: string
  worldId: string
  /** 角色专属素材的稳定归属；旧世界级记录可缺省，展示层只把它当兼容数据。 */
  characterId?: string
  kind: GeneratedAssetKind
  variant: string
  status: GeneratedAssetStatus
  taskId?: string
  assetUrl?: string
  fallbackUrl?: string
  sourcePromptHash: string
  /** 提交时冻结的完整提示词(detail 不丢失,与 sourcePromptHash 一致);旧记录可能缺失。 */
  prompt?: string
  generationVersion: string
  retryCount: number
  errorCode?: string
  errorMessage?: string
  createdAt: string
  updatedAt: string
}

/* ── 素材规格(规格 4.2) ── */
export type AssetSpec = { width: number; height: number; format: 'webp' | 'jpg'; transparent: boolean; aspectRatio: string }

export const ASSET_SPECS: Record<GeneratedAssetKind, AssetSpec> = {
  'avatar-idle': { width: 1024, height: 1024, format: 'webp', transparent: true, aspectRatio: '1:1' },
  'avatar-guitar': { width: 1024, height: 1024, format: 'webp', transparent: true, aspectRatio: '1:1' },
  'avatar-reaction': { width: 1024, height: 1024, format: 'webp', transparent: true, aspectRatio: '1:1' },
  companion: { width: 768, height: 768, format: 'webp', transparent: true, aspectRatio: '1:1' },
  stage: { width: 1600, height: 1000, format: 'jpg', transparent: false, aspectRatio: '8:5' },
  'stage-prop': { width: 1024, height: 1024, format: 'webp', transparent: true, aspectRatio: '1:1' },
  'shop-thumbnail': { width: 512, height: 512, format: 'webp', transparent: true, aspectRatio: '1:1' },
  'shop-stage-item': { width: 1024, height: 1024, format: 'webp', transparent: true, aspectRatio: '1:1' },
  chest: { width: 768, height: 768, format: 'webp', transparent: true, aspectRatio: '1:1' },
  'easter-egg': { width: 768, height: 768, format: 'webp', transparent: true, aspectRatio: '1:1' },
  'poster-background': { width: 1440, height: 2160, format: 'jpg', transparent: false, aspectRatio: '2:3' },
  skin: { width: 1024, height: 1024, format: 'webp', transparent: true, aspectRatio: '1:1' },
}

/* ── fallback 素材(规格 4.6:每种生成素材都有兜底,比例与界面一致,不破图) ── */
export const FALLBACK_ASSETS: Record<GeneratedAssetKind, string> = {
  /*
   * A generated character asset has no safe identity fallback.  Reusing a
   * named character (the old fox/dinosaur fallbacks) makes a failed custom
   * character look like somebody else.  The presentation layer supplies the
   * account/template-specific artwork when it is known; generation records
   * use this neutral placeholder until then.
   */
  'avatar-idle': './assets/generated/character-placeholder-20260918.svg',
  'avatar-guitar': './assets/generated/character-placeholder-20260918.svg',
  'avatar-reaction': './assets/generated/character-placeholder-20260918.svg',
  companion: './assets/generated/character-placeholder-20260918.svg',
  stage: './assets/generated/stage-starlight-forest-20260907.jpg',
  'stage-prop': './assets/generated/prop-guitar-playing-20260907.webp',
  'shop-thumbnail': './assets/generated/prop-guitar-playing-20260907.webp',
  'shop-stage-item': './assets/generated/prop-guitar-playing-20260907.webp',
  chest: './assets/generated/chest-closed-20260907.webp',
  'easter-egg': './assets/generated/chest-closed-20260907.webp',
  'poster-background': './assets/generated/stage-starlight-forest-20260907.jpg',
  skin: './assets/generated/character-placeholder-20260918.svg',
}

/** 素材展示地址:已生成用生成图,否则用 fallback(规格 4.6/生成完成后自动替换)。 */
export function resolveAssetUrl(asset: Pick<GeneratedAsset, 'kind' | 'status' | 'assetUrl' | 'fallbackUrl'>): string {
  if (asset.status === 'ready' && asset.assetUrl) return asset.assetUrl
  return asset.fallbackUrl ?? FALLBACK_ASSETS[asset.kind]
}

/* ── 幂等键(规格 4.3) ── */
export function assetIdempotencyKey(parts: { userId: string; worldId: string; generationVersion: string; characterId?: string; kind: GeneratedAssetKind; variant: string; promptHash: string }): string {
  const scope = parts.characterId ? [parts.characterId] : []
  return [parts.userId, parts.worldId, parts.generationVersion, ...scope, parts.kind, parts.variant, parts.promptHash].join('|')
}

/* ── 轮询节奏(规格 4.5):1s 2s 4s 8s 15s 30s;超过 5 分钟判 failed ── */
export const POLL_INTERVALS_MS = [1000, 2000, 4000, 8000, 15000, 30000] as const
export const GENERATION_TIMEOUT_MS = 5 * 60 * 1000

export function pollIntervalForAttempt(attempt: number): number {
  return POLL_INTERVALS_MS[Math.min(Math.max(0, attempt), POLL_INTERVALS_MS.length - 1)]
}

/* ── 提示词固定模板(规格 5.2) ── */
const PROMPT_BANS = 'Do not include any text, letters, numbers, watermark, logo, brand, franchise or copyrighted character. Do not include extra people or unrelated objects. Avoid overly complex backgrounds.'

export function buildAssetPrompt(profile: PersonalWorldProfile, kind: GeneratedAssetKind, variant: string, detail?: string): string {
  const { world, protagonist } = profile
  const spec = ASSET_SPECS[kind]
  const lines = [
    `Storybook world: ${world.theme}; style: ${world.style}; palette ${world.primaryColor} and ${world.secondaryColor}; elements: ${world.favoriteElements.join(', ')}.`,
    `Character identity: ${protagonist.name}, a ${protagonist.personality} storybook protagonist.`,
    `Character appearance: ${protagonist.appearance || 'original storybook design'}; main color ${protagonist.colorPreference}.`,
    `Asset type: ${kind} (variant: ${variant}).`,
    spec.transparent
      ? 'Composition: single subject centered, full body visible, isolated on a fully transparent background.'
      : 'Composition: cohesive scene with clear depth, uncluttered focal area.',
    'Perspective and proportions: consistent picture-book proportions, gentle front three-quarter view.',
    'Style: warm hand-painted picture-book illustration, soft light, clean edges, high detail.',
    PROMPT_BANS,
  ]
  if (kind === 'stage-prop' || kind === 'shop-stage-item') {
    lines.push(
      'Lighting must match a cozy evening stage scene; keep the item proportionate to the approved character.',
      'Include a natural contact shadow at the base; the item must not float and must not cover a character face.',
      'Do not copy a shop thumbnail directly; design for stage placement.',
    )
  }
  if (kind === 'avatar-reaction') {
    lines.push('This is a character-only beat for a guitar practice adventure. Show the event through pose and expression only; do not draw scenery, props, creatures, companions or event objects.')
  }
  if (detail) lines.push(`Requested visual direction: ${detail}.`)
  return lines.join('\n')
}

/** 提示词哈希:同一世界+素材+版本下稳定(幂等键的一部分)。 */
export function promptHashFor(profile: PersonalWorldProfile, kind: GeneratedAssetKind, variant: string, detail?: string): string {
  return hashString(buildAssetPrompt(profile, kind, variant, detail))
}

/* ── 首次生成任务(规格 4.4)与优先级 ── */
export type GenerationPlanItem = { kind: GeneratedAssetKind; variant: string; detail?: string; characterId?: string }

/** 12 个主角动作(规格 7.1):眨眼/挥手/转圈/跳跃/叉腰/比心/惊喜/害羞/得意/弹琴/和配角击掌/看向新道具。 */
export const AVATAR_REACTION_VARIANTS = [
  'blink', 'wave', 'spin', 'jump', 'hands-on-hips', 'heart-hands',
  'surprised', 'shy', 'proud', 'play-guitar', 'high-five', 'look-at-item',
] as const

/** 动作的中文描述(生成提示词 detail 用,保证出图确实是对应动作)。 */
export const AVATAR_REACTION_DETAIL: Record<(typeof AVATAR_REACTION_VARIANTS)[number], string> = {
  blink: 'for the star rain beat of a guitar practice adventure, gently blinking with a warm smile, eyes closed happily',
  wave: 'for the forest discovery beat of a guitar practice adventure, waving one hand high in greeting, big smile',
  spin: 'for the rainbow bridge beat of a guitar practice adventure, spinning around joyfully, arms open, subtle body motion',
  jump: 'for the buried treasure chest beat of a guitar practice adventure, jumping up with excitement, feet off the ground',
  'hands-on-hips': 'for the music gate beat of a guitar practice adventure, standing proudly with both hands on hips, confident smile',
  'heart-hands': 'for the music sprite beat of a guitar practice adventure, making a heart shape with both hands above the head',
  surprised: 'for the friendly little monster beat of a guitar practice adventure, wide-eyed surprised expression, hands on cheeks',
  shy: 'for the campfire rest beat of a guitar practice adventure, shy bashful pose, hands near a blushing smile',
  proud: 'for the finish treasure chest beat of a guitar practice adventure, proud triumphant pose, chin up, sparkling eyes',
  'play-guitar': 'for the starlight music note beat of a guitar practice adventure, happily strumming a small acoustic guitar, eyes closed',
  'high-five': 'for the adventure companion beat of a guitar practice adventure, reaching out one open palm to high-five an unseen friend off-canvas',
  'look-at-item': 'for the map clue beat of a guitar practice adventure, leaning slightly to one side, looking curiously and pointing toward an unseen clue off-canvas',
}

/** 基础展示台道具(规格 4.4 第 6 项)。 */
export const BASE_STAGE_ITEM_VARIANTS = ['music-stand', 'star-lamp', 'practice-rug'] as const

/** 优先级:主角静态 > 舞台 > 配角 > 主角抱琴 > 基础展示台道具 > 动作素材 > 商城其他。 */
export function buildInitialGenerationPlan(profile: PersonalWorldProfile): GenerationPlanItem[] {
  const companions = profile.companions.slice(0, 5).map((companion): GenerationPlanItem => ({
    kind: 'companion',
    variant: companion.id,
    detail: `Companion: ${companion.name}, personality ${companion.personality}; original animal-or-creature sidekick, cute and friendly.`,
  }))
  return [
    { kind: 'avatar-idle', variant: 'idle' },
    { kind: 'stage', variant: 'main-stage' },
    ...companions,
    { kind: 'avatar-guitar', variant: 'playing' },
    ...BASE_STAGE_ITEM_VARIANTS.map((variant): GenerationPlanItem => ({ kind: 'shop-stage-item', variant })),
    ...AVATAR_REACTION_VARIANTS.map((variant): GenerationPlanItem => ({
      kind: 'avatar-reaction', variant, detail: AVATAR_REACTION_DETAIL[variant], characterId: profile.protagonist.id,
    })),
    { kind: 'chest', variant: 'daily-chest' },
    { kind: 'easter-egg', variant: 'random-surprise' },
  ]
}

/** 输出文件名:角色素材额外进入 characterId 目录，换主角/换版本不会覆盖旧角色文件。 */
export function assetOutputFileName(profile: PersonalWorldProfile, kind: GeneratedAssetKind, variant: string, characterId?: string): string {
  const safe = (value: string) => value.replace(/[^A-Za-z0-9._-]/g, '-')
  const characterScope = characterId ? `characters/${safe(characterId)}/` : ''
  return `${safe(profile.userId)}/${safe(profile.worldId)}-${profile.generationVersion}/${characterScope}${kind}/${safe(variant)}.${ASSET_SPECS[kind].format}`
}

/** 由计划项构建一条待提交任务记录(queued,未带 taskId)。 */
export function buildAssetRecord(profile: PersonalWorldProfile, item: GenerationPlanItem, now?: string): GeneratedAsset {
  const at = now ?? new Date().toISOString()
  const promptHash = promptHashFor(profile, item.kind, item.variant, item.detail)
  return {
    id: assetIdempotencyKey({ userId: profile.userId, worldId: profile.worldId, generationVersion: profile.generationVersion, characterId: item.characterId, kind: item.kind, variant: item.variant, promptHash }),
    userId: profile.userId,
    worldId: profile.worldId,
    ...(item.characterId ? { characterId: item.characterId } : {}),
    kind: item.kind,
    variant: item.variant,
    status: 'queued',
    fallbackUrl: FALLBACK_ASSETS[item.kind],
    sourcePromptHash: promptHash,
    prompt: buildAssetPrompt(profile, item.kind, item.variant, item.detail),
    generationVersion: profile.generationVersion,
    retryCount: 0,
    createdAt: at,
    updatedAt: at,
  }
}
