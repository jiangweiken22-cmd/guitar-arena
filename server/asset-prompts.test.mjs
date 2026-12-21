/**
 * 素材提示词工程(asset-prompts.mjs):
 * - 所有 kind 的提示词 ≤ MiniMax 上限 1500 字符(低阶模型硬约束);
 * - 公共约束:无文字/水印/logo 禁令、绘本水彩风格尾缀;
 * - 角色类 kind 带完整 spec sheet;custom_prompt 是外观最高优先级;非角色 kind 不塞角色;
 * - 宝箱五状态各有专属状态描述,箱体蓝金圆角锚定现有素材;
 * - 透明素材单主体构图,场景素材留空舞台中央。
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { CHEST_STATE_PROMPTS, PROMPT_STYLE_SUFFIX, buildDetailedAssetPrompt } from './asset-prompts.mjs'
import { MINIMAX_CUTOUT_BACKGROUND_DIRECTIVE, MINIMAX_IMAGE_MAX_PROMPT_CHARS } from './minimax-image.mjs'
import { AVATAR_REACTION_DETAIL, AVATAR_REACTION_VARIANTS } from './world-plan.mjs'

const PROFILE = {
  world: {
    theme: '星光森林', style: '温暖手绘', primaryColor: '#ffd166', secondaryColor: '#5d8a4f',
    favoriteElements: ['星星', '音符'],
  },
  protagonist: {
    name: '一一', personality: '勇敢好奇', appearance: '扎双马尾的小女孩，穿星星斗篷', colorPreference: '#ffd166',
  },
}

const ALL_KIND_CASES = [
  { kind: 'character-base', variant: 'hero' },
  { kind: 'avatar-idle', variant: 'idle' },
  { kind: 'avatar-guitar', variant: 'playing' },
  ...AVATAR_REACTION_VARIANTS.map((variant) => ({ kind: 'avatar-reaction', variant })),
  { kind: 'companion', variant: 'fox' },
  { kind: 'stage', variant: 'main-stage' },
  { kind: 'stage-prop', variant: 'star-lamp' },
  { kind: 'shop-stage-item', variant: 'music-stand' },
  { kind: 'shop-thumbnail', variant: 'cape' },
  { kind: 'equipment', variant: 'gear-cape', equipmentSnapshotJson: '一件星星图案的蓝色小斗篷' },
  ...Object.keys(CHEST_STATE_PROMPTS).map((state) => ({ kind: 'chest', variant: `chest-${state}` })),
  { kind: 'easter-egg', variant: 'golden-pick' },
  { kind: 'poster-background', variant: 'starlight' },
  { kind: 'custom-kind', variant: 'whatever', equipmentSnapshotJson: '一把彩虹色的小吉他' },
]

test('所有 kind:提示词 ≤ 1500 字符(MiniMax 硬上限),且非空', () => {
  for (const task of ALL_KIND_CASES) {
    for (const transparent of [true, false]) {
      const prompt = buildDetailedAssetPrompt({ profile: PROFILE, task, transparent })
      assert.ok(prompt.length > 100, `${task.kind}/${task.variant} 提示词过短`)
      assert.ok(prompt.length <= MINIMAX_IMAGE_MAX_PROMPT_CHARS,
        `${task.kind}/${task.variant} 提示词 ${prompt.length} 字符超过 ${MINIMAX_IMAGE_MAX_PROMPT_CHARS}`)
    }
  }
})

test('公共约束:无文字禁令与绘本风格尾缀;custom_prompt 最高优先级', () => {
  const prompt = buildDetailedAssetPrompt({
    profile: PROFILE,
    task: { kind: 'character-base', variant: 'hero' },
    customPrompt: '小柴犬，橙色背带裤，坐在窗边弹木吉他',
    transparent: true,
  })
  assert.ok(prompt.includes('Strictly no text'), '无文字禁令')
  assert.ok(prompt.includes('no watermark') && prompt.includes('no logo'), '无水印/logo')
  assert.ok(prompt.includes('picture-book watercolor illustration'), '绘本水彩风格')
  assert.ok(prompt.includes('Owner-confirmed look (highest priority'), 'custom_prompt 最高优先级标记')
  assert.ok(prompt.includes('小柴犬，橙色背带裤'), '用户确认的外观原文进入提示词')
  assert.ok(prompt.includes('一一') && prompt.includes('双马尾'), '角色 spec sheet 锚点')
  assert.ok(prompt.includes('single subject only'), '透明素材单主体构图')
})

test('非角色 kind 不带角色 spec sheet,避免画面强行塞人', () => {
  for (const task of [
    { kind: 'stage', variant: 'main-stage' },
    { kind: 'chest', variant: 'chest-open' },
    { kind: 'equipment', variant: 'gear-cape', equipmentSnapshotJson: '蓝色小斗篷' },
    { kind: 'shop-thumbnail', variant: 'cape' },
  ]) {
    const prompt = buildDetailedAssetPrompt({ profile: PROFILE, task, transparent: true })
    assert.ok(!prompt.includes('Main character:'), `${task.kind} 不应带角色 spec sheet`)
  }
  const stage = buildDetailedAssetPrompt({ profile: PROFILE, task: { kind: 'stage', variant: 'main-stage' }, transparent: false })
  assert.ok(stage.includes('no characters or people'), '舞台场景明确无人')
  assert.ok(stage.includes('leave the center stage floor empty'), '场景留空中央')
})

test('宝箱五状态:各有专属状态描述,箱体蓝金圆角锚定', () => {
  for (const [state, marker] of Object.entries({
    closed: 'fully closed with the lid shut tight',
    shaking: 'gently wobbling',
    ajar: 'just a crack',
    open: 'fully open with the lid flipped up',
    'reward-reveal': 'rewards floating out',
  })) {
    const prompt = buildDetailedAssetPrompt({ profile: PROFILE, task: { kind: 'chest', variant: `chest-${state}` }, transparent: true })
    assert.ok(prompt.includes(marker), `chest-${state} 状态描述`)
    assert.ok(prompt.includes('sky-blue and gold'), '箱体蓝金锚定')
    assert.ok(prompt.includes('rounded corners'), '圆角箱体')
  }
  assert.equal(Object.keys(CHEST_STATE_PROMPTS).length, 5, '五状态齐全')
})

test('装备/自定义补充说明进入提示词;风格尾缀常量含全部禁令', () => {
  const prompt = buildDetailedAssetPrompt({
    profile: PROFILE,
    task: { kind: 'equipment', variant: 'gear-tent', equipmentSnapshotJson: '印着小星星的黄色帐篷' },
    transparent: true,
  })
  assert.ok(prompt.includes('印着小星星的黄色帐篷'), 'equipmentSnapshotJson 进入提示词')
  assert.ok(PROMPT_STYLE_SUFFIX.includes('no text') && PROMPT_STYLE_SUFFIX.includes('no signature'))
})

test('贴身装备生成完整角色设计而不是独立贴图', () => {
  const prompt = buildDetailedAssetPrompt({
    profile: PROFILE,
    task: {
      kind: 'equipment',
      variant: 'frame-pine',
      equipmentSnapshotJson: JSON.stringify({
        name: '星辉头像框', description: '一圈暖金色星星与蓝色丝带', contact: 'body',
        characterId: 'u|default|pangda', characterVersion: 'v1',
      }),
    },
    transparent: true,
  })
  assert.ok(prompt.includes('complete approved main character wearing or holding this item'), '贴身装备必须生成完整角色')
  assert.ok(prompt.includes('not an isolated prop'), '禁止把贴身装备当独立道具')
  assert.ok(prompt.includes('Main character:'), '贴身装备必须带角色身份锚点')
})

test('12 个 avatar-reaction 复用旧 ID 并覆盖完整练习冒险事件', () => {
  const eventMarkers = {
    blink: 'star rain',
    wave: 'forest discovery',
    spin: 'rainbow bridge',
    jump: 'buried treasure chest',
    'hands-on-hips': 'music gate',
    'heart-hands': 'music sprite',
    surprised: 'friendly little monster',
    shy: 'campfire rest',
    proud: 'finish treasure chest',
    'play-guitar': 'starlight music note',
    'high-five': 'adventure companion',
    'look-at-item': 'map clue',
  }

  assert.equal(AVATAR_REACTION_VARIANTS.length, 12)
  assert.equal(new Set(AVATAR_REACTION_VARIANTS).size, 12)
  assert.deepEqual(Object.keys(AVATAR_REACTION_DETAIL).sort(), [...AVATAR_REACTION_VARIANTS].sort())
  for (const variant of AVATAR_REACTION_VARIANTS) {
    const prompt = buildDetailedAssetPrompt({
      profile: PROFILE,
      task: { kind: 'avatar-reaction', variant },
      transparent: true,
    })
    assert.ok(prompt.includes(eventMarkers[variant]), `${variant} 应含冒险事件语义`)
    assert.ok(prompt.includes('guitar practice adventure'), `${variant} 应限定为练习冒险动作`)
    assert.ok(prompt.includes('one single subject only'), `${variant} 保持单角色`)
    assert.ok(prompt.includes('fully visible from head to toe'), `${variant} 保持全身`)
    assert.ok(prompt.includes('prepared for background removal'), `${variant} 背景由实际供应商统一指定，供后续抠图`)
    assert.ok(prompt.includes('Strictly no text'), `${variant} 禁止图内文字`)
    assert.ok(prompt.length <= MINIMAX_IMAGE_MAX_PROMPT_CHARS, `${variant} 不得超过 MiniMax 上限`)
  }
})

test('默认素材文案不把应用或学员限定为儿童，明确用户角色外观仍原样保留', () => {
  for (const task of ALL_KIND_CASES) {
    const prompt = buildDetailedAssetPrompt({ profile: {}, task, transparent: true })
    assert.doesNotMatch(prompt, /\bchild(?:ren)?(?:'s|-friendly|-story)?\b/i, `${task.kind} 不应默认儿童定位`)
  }
  const customPrompt = 'an 8-year-old child character in a blue coat'
  const prompt = buildDetailedAssetPrompt({ profile: {}, task: { kind: 'character-base' }, customPrompt, transparent: true })
  assert.ok(prompt.includes(customPrompt), '用户明确角色外观不能被年龄中立规则改写')
})

test('独立木质节拍器完整透传主体，不混入人物身体或互相冲突的背景阴影要求', () => {
  for (const detail of ['一只木质节拍器', JSON.stringify({ description: '一只木质节拍器', contact: 'standalone' })]) {
    const prompt = buildDetailedAssetPrompt({ profile: PROFILE, task: { kind: 'equipment', variant: 'metronome', equipmentSnapshotJson: detail }, transparent: true })
    assert.ok(prompt.includes('一只木质节拍器'))
    assert.match(prompt, /No people, animals or characters/)
    assert.doesNotMatch(prompt, /for the main character|head to toe|character face|fully transparent background|contact shadow/)
    assert.match(prompt, /entire object visible/)
    const providerPrompt = `${prompt}\n${MINIMAX_CUTOUT_BACKGROUND_DIRECTIVE}`
    assert.ok(providerPrompt.length <= MINIMAX_IMAGE_MAX_PROMPT_CHARS)
    assert.match(providerPrompt, /solid cream-white background/)
    assert.doesNotMatch(providerPrompt, /fully transparent background|contact shadow/)
  }
  const character = buildDetailedAssetPrompt({ profile: PROFILE, task: { kind: 'avatar-idle' }, transparent: true })
  assert.match(character, /fully visible from head to toe/)
  assert.doesNotMatch(character, /No people, animals or characters/)
})

test('抠图类素材只借世界色板、不借场景（雪球立绘带森林底的回归锁）', () => {
  const forestProfile = {
    ...PROFILE,
    protagonist: { ...(PROFILE.protagonist ?? {}), name: '雪球' },
    world: { theme: 'Starlight Forest', primaryColor: '#c9a227', secondaryColor: '#5d8a4f', favoriteElements: ['竹子', '森林'] },
  }
  for (const task of [{ kind: 'character-base' }, { kind: 'avatar-idle' }, { kind: 'avatar-reaction' }, { kind: 'companion' }]) {
    const prompt = buildDetailedAssetPrompt({ profile: forestProfile, task, transparent: true })
    assert.doesNotMatch(prompt, /Storybook world:/, `${task.kind} 抠图任务不得把世界主题当场景描述`)
    assert.doesNotMatch(prompt, /Starlight Forest/, `${task.kind} 抠图任务不得出现世界主题名`)
    assert.match(prompt, /Palette only/)
    assert.match(prompt, /no scenery, forest, trees, grass, ground, sky, room or props/, `${task.kind} 必须显式禁止森林/地面等环境`)
  }
  /* 场景类任务仍应保留世界描述,避免把「不要场景」的规则带进首页舞台 */
  const scene = buildDetailedAssetPrompt({ profile: forestProfile, task: { kind: 'stage', variant: 'main-stage' }, transparent: false })
  assert.match(scene, /Storybook world: Starlight Forest/)
})
