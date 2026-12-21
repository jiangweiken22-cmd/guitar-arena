/**
 * 素材提示词工程(2026-09-17,MiniMax 接入配套)。
 *
 * 背景:MiniMax 图片生成模型依赖明确的提示词锚点,提示词必须非常详细清晰——
 * 主体身份、外形锚点、姿态、构图、背景、禁令缺一不可,否则画面容易跑偏。
 * 因此本模块把「分 kind 详细英文模板」集中为单一事实来源,生成队列(generation.mjs)
 * 与直接调用方共用;英文描述对 MiniMax/Kimi 生图都更稳定,中文文案一律不进图。
 *
 * 硬约束:
 * - 每张图都不含任何文字/字母/数字/水印/logo/签名(中文排版全部由前端叠加);
 * - 角色类素材带完整 spec sheet(名字/物种/体型/颜色/脸/发型/服装/吉他),
 *   保证跨素材身份一致;custom_prompt(用户已确认)是外观最高优先级;
 * - 长度 ≤ MiniMax 上限 1500 字符(测试断言;provider 侧 clampMinimaxPrompt 兜底)。
 */

import { AVATAR_REACTION_DETAIL } from './world-plan.mjs'

/** 公共风格尾缀:绘本水彩 + 无文字禁令。放在末尾,MiniMax 对尾部指令服从度高。 */
export const PROMPT_STYLE_SUFFIX = [
  'Style: picture-book watercolor illustration, soft warm palette, rounded cute shapes, gentle hand-painted texture, clean edges, high detail.',
  'Strictly no text, no letters, no numbers, no watermark, no logo, no signature, no brand or copyrighted characters. No extra people, no unrelated objects.',
].join('\n')

// The runtime provider supplies its supported cutout background. Do not ask
// for alpha here and then contradict it with the provider's solid backdrop.
const CHARACTER_CUTOUT_COMPOSITION =
  'Composition: one single subject only, centered, fully visible from head to toe, nothing cropped, generous margin, prepared for background removal.'
const OBJECT_CUTOUT_COMPOSITION =
  'Composition: one single subject only, centered, entire object visible, nothing cropped, generous margin.'

const SCENE_COMPOSITION =
  'Composition: cohesive scene with clear depth and an uncluttered focal area; leave the center stage floor empty so a character can be placed there later.'

/** 宝箱五状态(英文;与 chests.mjs 中文描述同一语义,蓝金圆角箱体锚定现有素材形象)。 */
export const CHEST_STATE_PROMPTS = {
  closed: 'the chest is fully closed with the lid shut tight, waiting quietly, a faint sparkle of anticipation around it',
  shaking: 'the closed chest is gently wobbling, tiny stars and music notes hopping around it with excitement',
  ajar: 'the chest lid is lifted open just a crack, soft warm golden light glowing out from the gap',
  open: 'the chest is fully open with the lid flipped up, starlight spilling out from inside',
  'reward-reveal': 'the chest is fully open, rewards floating out: sparkling stars, a golden guitar pick and music notes swirling gently around it',
}

const CHEST_BODY_PROMPT =
  'A round, chubby wooden music treasure chest painted sky-blue and gold, with cute rounded corners, decorated with carved guitar-pick, music-note and star motifs, a small heart-shaped keyhole.'

/** 角色 spec sheet:外观锚点逐字段写全。 */
function characterSheet(protagonist, customPrompt, cutout = false) {
  const p = protagonist ?? {}
  const lines = [
    `Main character: ${p.name ?? 'Mimi'}, a ${p.personality ?? 'brave and curious'} storybook protagonist.`,
    `Appearance: ${p.appearance ?? 'original storybook character'}; signature color ${p.colorPreference ?? '#ffd166'}.`,
  ]
  if (customPrompt) {
    lines.push(`Owner-confirmed look (highest priority, follow it exactly): ${customPrompt}.`)
  }
  /* 抠图类角色资产:已存档的自定义提示词(草稿期生成)可能没有任何背景约束,
     模型会把「绘本风/世界主题」画成整片森林底。这里在角色设定末尾补一条绝对优先的背景规则,
     对历史草稿同样生效,不需要用户重新创建角色。 */
  if (cutout) {
    lines.push('Background rule (overrides anything above): character alone on a completely empty uniform backdrop — no scenery, forest, trees, grass, ground, sky, room or props.')
  }
  lines.push('Keep the same face shape, colors, body proportions and outfit as the reference identity in every asset.')
  return lines.join('\n')
}

function worldLine(world) {
  const w = world ?? {}
  const elements = Array.isArray(w.favoriteElements) && w.favoriteElements.length > 0 ? w.favoriteElements.join(', ') : 'stars'
  return `Storybook world: ${w.theme ?? 'Starlight Forest'}; palette ${w.primaryColor ?? '#ffd166'} and ${w.secondaryColor ?? '#5d8a4f'}; recurring elements: ${elements}.`
}

/**
 * 抠图任务(transparent)专用的世界行:只借色板,不借场景。
 * 20261019 线上实截驱动:自定义角色「雪球」v2 立绘带上了整片森林底——根因是
 * 任何 kind 都拼 worldLine(),模型把 "Storybook world: <森林主题>" 当成要画的场景。
 * 抠图只需要角色本体,因此这里把主题与「recurring elements」降级为配色/道具纹样提示,
 * 并显式声明画面不含任何环境元素。
 */
function cutoutWorldLine(world) {
  const w = world ?? {}
  const elements = Array.isArray(w.favoriteElements) ? w.favoriteElements.filter(Boolean).slice(0, 4) : []
  const palette = `Palette only: ${w.primaryColor ?? '#ffd166'} and ${w.secondaryColor ?? '#5d8a4f'}`
  const motifs = elements.length > 0 ? `; optional outfit motif: ${elements.join(', ')}` : ''
  return `${palette}${motifs}. Color cue for the character only — no world, setting or scenery.`
}

/**
 * Equipment jobs created by the shop freeze a small, auditable snapshot.  Keep
 * accepting the old plain-text value so historical jobs remain renderable.
 */
function equipmentSnapshot(detail) {
  if (!detail) return { description: '' }
  try {
    const value = JSON.parse(detail)
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      return {
        description: String(value.description ?? value.name ?? '').trim(),
        slot: String(value.slot ?? '').trim(),
        contact: value.contact === 'body' ? 'body' : 'standalone',
        characterId: String(value.characterId ?? '').trim(),
        characterVersion: String(value.characterVersion ?? '').trim(),
        pose: String(value.pose ?? '').trim(),
      }
    }
  } catch { /* legacy plain-text snapshot */ }
  return { description: String(detail).trim(), contact: 'standalone' }
}

/** 分 kind 主体描述。task: { kind, variant, characterId?, equipmentSnapshotJson? }。 */
function subjectBlock(profile, task) {
  const kind = String(task.kind ?? '')
  const variant = String(task.variant ?? '')
  const detail = typeof task.equipmentSnapshotJson === 'string' ? task.equipmentSnapshotJson.trim() : ''

  if (kind === 'character-base') {
    return [
      'Asset: official full-body character portrait (master identity reference).',
      'Pose: standing upright, front three-quarter view, arms relaxed, gentle confident smile.',
      'Show the complete outfit, hairstyle, face details and the character\'s small acoustic guitar.',
    ].join('\n')
  }
  if (kind === 'avatar-idle') {
    return 'Asset: the main character standing idle, relaxed gentle smile, front three-quarter view, full body.'
  }
  if (kind === 'avatar-guitar') {
    return 'Asset: the main character joyfully playing a small acoustic guitar, sitting on a small wooden stool, eyes gently closed, one hand strumming and one hand on the fretboard.'
  }
  if (kind === 'avatar-reaction') {
    const reaction = AVATAR_REACTION_DETAIL[variant] ?? 'happy cheerful pose'
    return [
      `Asset: the main character, ${reaction}. Full body, clear silhouette, expressive face.`,
      'Character-only reaction: imply the adventure event through pose and expression; do not draw scenery, props, creatures, companions or event objects.',
    ].join('\n')
  }
  if (kind === 'companion') {
    return `Asset: a cute original animal sidekick companion for the main character (${variant}), friendly round shapes, big sparkly eyes, full body.`
  }
  if (kind === 'stage') {
    return [
      `Asset: an empty cozy performance stage scene inside the storybook world (${variant}).`,
      'Warm evening string lights, soft spotlights, a small wooden stage with a practice rug, music stand and star lamp at the sides.',
      'Absolutely no characters or people in the scene.',
    ].join('\n')
  }
  if (kind === 'stage-prop' || kind === 'shop-stage-item') {
    return [
      `Asset: a single stage prop item: ${detail || variant}.`,
      'Use stage-compatible proportions and perspective, with a clear stable base for later placement. No people, animals or characters.',
    ].join('\n')
  }
  if (kind === 'shop-thumbnail') {
    return `Asset: a single cute shop item icon: ${detail || variant}, centered, clear silhouette, soft even lighting.`
  }
  /* §一 角色皮肤帧:equipmentSnapshotJson 携带 { description(装扮), frame, pose } */
  if (kind === 'skin') {
    const snapshot = equipmentSnapshot(detail)
    return [
      `Asset: the main character wearing a complete outfit set: ${snapshot.description || variant}.`,
      `Frame pose: ${snapshot.pose || 'standing front view, holding a wooden guitar, smiling'}.`,
      'Full body, the SAME character as the identity reference: same face, hairstyle, outfit and body proportions as the reference portrait, only adding the outfit elements listed above.',
      'Feet planted on an invisible ground line at the same spot as the reference; character centered with a small transparent margin on every side.',
    ].join('\n')
  }
  if (kind === 'equipment') {
    const snapshot = equipmentSnapshot(detail)
    if (snapshot.contact === 'body') {
      return [
        `Asset: a single dress-up / equipment item for the main character: ${snapshot.description || variant}.`,
        'Create the complete approved main character wearing or holding this item as one integrated full-body character design.',
        'The item must follow the character anatomy, outfit seams, hand placement, perspective and light; it must never look pasted on, floating, or like a separate sticker.',
        'Return one complete character portrait, not an isolated prop. Preserve the character identity and make the new design usable as the protagonist layer.',
      ].join('\n')
    }
    return [
      `Asset: a single dress-up / equipment item: ${snapshot.description || variant}.`,
      'Render this exact standalone object, with stage-compatible proportions and perspective and a clear stable base for later placement.',
      'No people, animals or characters. No face, eyes, limbs or anthropomorphic features. Show only the complete item, not a shop card or UI.',
    ].join('\n')
  }
  if (kind === 'chest') {
    const state = variant.replace(/^chest-/, '')
    const statePrompt = CHEST_STATE_PROMPTS[state] ?? CHEST_STATE_PROMPTS.closed
    return ['Asset: game reward treasure chest.', CHEST_BODY_PROMPT, `In this image: ${statePrompt}.`].join('\n')
  }
  if (kind === 'easter-egg') {
    return `Asset: a tiny surprise gift collectible: ${detail || variant}, whimsical, sparkly and delightful.`
  }
  if (kind === 'poster-background') {
    return [
      `Asset: a scenic storybook backdrop for a practice poster: ${detail || variant}.`,
      'Soft dreamy landscape of the storybook world, gentle light, uncluttered upper area for a title to be overlaid later. No characters.',
    ].join('\n')
  }
  /* 自定义/未登记 kind:把调用方补充说明作为主体描述,仍受统一风格与禁令约束 */
  return `Asset: ${detail || `${kind} (${variant})`}, single clear subject, picture-book look.`
}

/**
 * 位图素材详细提示词(英文,分 kind)。
 * input: { profile(world_profiles.profile_json 解析结果), task({kind, variant, characterId?, equipmentSnapshotJson?}), customPrompt?, transparent? }
 * 角色类任务(character-base / avatar- 前缀 / companion)自动带 spec sheet;其余 kind 不带,避免画面强行塞人。
 */
export function buildDetailedAssetPrompt({ profile, task, customPrompt, transparent = false }) {
  const world = profile?.world ?? {}
  const kind = String(task?.kind ?? '')
  const equipment = kind === 'equipment' ? equipmentSnapshot(task?.equipmentSnapshotJson) : null
  const isCharacterKind = kind === 'character-base' || kind.startsWith('avatar-') || kind === 'companion' || kind === 'skin'
    || (kind === 'equipment' && equipment?.contact === 'body')
  const lines = [
    'Draw one illustration asset for a guitar practice app.',
    transparent ? cutoutWorldLine(world) : worldLine(world),
  ]
  if (isCharacterKind) lines.push(characterSheet(profile?.protagonist, customPrompt, transparent))
  lines.push(subjectBlock(profile, task ?? {}))
  lines.push(transparent ? (isCharacterKind ? CHARACTER_CUTOUT_COMPOSITION : OBJECT_CUTOUT_COMPOSITION) : SCENE_COMPOSITION)
  lines.push(PROMPT_STYLE_SUFFIX)
  return lines.join('\n')
}
