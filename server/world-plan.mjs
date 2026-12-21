/**
 * 素材生成计划的服务端镜像(src/domain/assets.ts)。
 * 两端使用同一套 djb2 哈希与提示词模板,因此同一世界档案在客户端(IndexedDB)
 * 与服务端(SQLite)生成的素材 id / prompt_hash 完全一致,跨设备同步时能对上。
 * 客户端改动 assets.ts 时必须同步本文件。
 */

export function hashString(input) {
  let hash = 5381
  for (let index = 0; index < input.length; index += 1) {
    hash = ((hash << 5) + hash + input.charCodeAt(index)) >>> 0
  }
  return hash.toString(36)
}

export const ASSET_SPECS = {
  'avatar-idle': { format: 'webp', transparent: true },
  'avatar-guitar': { format: 'webp', transparent: true },
  'avatar-reaction': { format: 'webp', transparent: true },
  companion: { format: 'webp', transparent: true },
  stage: { format: 'jpg', transparent: false },
  'stage-prop': { format: 'webp', transparent: true },
  'shop-thumbnail': { format: 'webp', transparent: true },
  'shop-stage-item': { format: 'webp', transparent: true },
  chest: { format: 'webp', transparent: true },
  'easter-egg': { format: 'webp', transparent: true },
  'poster-background': { format: 'jpg', transparent: false },
  /* §一 角色皮肤帧/GIF(2026-10-03):variant=skinId[:frame|gif],绑定角色与版本 */
  skin: { format: 'webp', transparent: true },
}

export const FALLBACK_ASSETS = {
  // Never borrow a named character when a generated identity is unavailable.
  // The presentation layer resolves known built-in templates; this neutral
  // placeholder is the honest fallback for custom/unknown characters.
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
}

const PROMPT_BANS = 'Do not include any text, letters, numbers, watermark, logo, brand, franchise or copyrighted character. Do not include extra people or unrelated objects. Avoid overly complex backgrounds.'

export function buildAssetPrompt(profile, kind, variant, detail) {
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

export function promptHashFor(profile, kind, variant, detail) {
  return hashString(buildAssetPrompt(profile, kind, variant, detail))
}

export function assetIdempotencyKey(parts) {
  const scope = parts.characterId ? [parts.characterId] : []
  return [parts.userId, parts.worldId, parts.generationVersion, ...scope, parts.kind, parts.variant, parts.promptHash].join('|')
}

export const AVATAR_REACTION_VARIANTS = [
  'blink', 'wave', 'spin', 'jump', 'hands-on-hips', 'heart-hands',
  'surprised', 'shy', 'proud', 'play-guitar', 'high-five', 'look-at-item',
]

export const AVATAR_REACTION_DETAIL = {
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

export const BASE_STAGE_ITEM_VARIANTS = ['music-stand', 'star-lamp', 'practice-rug']

/** 与客户端 buildInitialGenerationPlan 一致:主角静态 > 舞台 > 配角 > 抱琴 > 基础道具 > 动作 > 宝箱/彩蛋。 */
export function buildInitialGenerationPlan(profile) {
  const companions = (profile.companions ?? []).slice(0, 5).map((companion) => ({
    kind: 'companion',
    variant: companion.id,
    detail: `Companion: ${companion.name}, personality ${companion.personality}; original animal-or-creature sidekick, cute and friendly.`,
  }))
  return [
    { kind: 'avatar-idle', variant: 'idle' },
    { kind: 'stage', variant: 'main-stage' },
    ...companions,
    { kind: 'avatar-guitar', variant: 'playing' },
    ...BASE_STAGE_ITEM_VARIANTS.map((variant) => ({ kind: 'shop-stage-item', variant })),
    ...AVATAR_REACTION_VARIANTS.map((variant) => ({
      kind: 'avatar-reaction', variant, detail: AVATAR_REACTION_DETAIL[variant], characterId: profile.protagonist?.id,
    })),
    { kind: 'chest', variant: 'daily-chest' },
    { kind: 'easter-egg', variant: 'random-surprise' },
  ]
}

export function assetOutputFileName(profile, kind, variant, characterId) {
  const safe = (value) => String(value).replace(/[^A-Za-z0-9._-]/g, '-')
  const characterScope = characterId ? `characters/${safe(characterId)}/` : ''
  return `${safe(profile.userId)}/${safe(profile.worldId)}-${profile.generationVersion}/${characterScope}${kind}/${safe(variant)}.${ASSET_SPECS[kind].format}`
}
