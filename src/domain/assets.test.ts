import { describe, expect, it } from 'vitest'

import {
  ASSET_SPECS,
  AVATAR_REACTION_DETAIL,
  AVATAR_REACTION_VARIANTS,
  assetIdempotencyKey,
  assetOutputFileName,
  buildAssetPrompt,
  buildAssetRecord,
  buildInitialGenerationPlan,
  FALLBACK_ASSETS,
  pollIntervalForAttempt,
  promptHashFor,
  resolveAssetUrl,
  type GeneratedAssetKind,
} from './assets'
import { buildPersonalWorldProfile } from './world'

const profile = buildPersonalWorldProfile({
  userId: 'user-a',
  themeId: 'starlight-forest',
  favoriteElements: ['星星', '猫咪'],
  customPrompt: '蓝色的夜晚',
  protagonistName: '小勇',
  protagonistPersonality: '勇敢',
  protagonistAppearance: '星星披风',
  companions: [{ name: '团团', personality: '活泼' }, { name: '豆豆', personality: '安静' }],
  now: '2026-09-13T00:00:00.000Z',
})

describe('ASSET_SPECS / FALLBACK_ASSETS', () => {
  it('11 种素材都有规格与 fallback(规格 4.2/4.6)', () => {
    const kinds: GeneratedAssetKind[] = ['avatar-idle', 'avatar-guitar', 'avatar-reaction', 'companion', 'stage', 'stage-prop', 'shop-thumbnail', 'shop-stage-item', 'chest', 'easter-egg', 'poster-background']
    for (const kind of kinds) {
      expect(ASSET_SPECS[kind].width).toBeGreaterThan(0)
      expect(FALLBACK_ASSETS[kind]).toMatch(/^\.\/assets\/generated\//)
    }
    expect(ASSET_SPECS.stage).toMatchObject({ width: 1600, height: 1000, format: 'jpg', transparent: false })
    expect(ASSET_SPECS['poster-background']).toMatchObject({ width: 1440, height: 2160, aspectRatio: '2:3' })
    expect(FALLBACK_ASSETS['avatar-idle']).toContain('character-placeholder')
    expect(FALLBACK_ASSETS['avatar-guitar']).toContain('character-placeholder')
    expect(FALLBACK_ASSETS['avatar-reaction']).toContain('character-placeholder')
    expect(FALLBACK_ASSETS.companion).toContain('character-placeholder')
  })
})

describe('resolveAssetUrl', () => {
  it('ready 且有 assetUrl 时用生成图,否则用 fallback', () => {
    expect(resolveAssetUrl({ kind: 'stage', status: 'ready', assetUrl: 'http://x/y.jpg' })).toBe('http://x/y.jpg')
    expect(resolveAssetUrl({ kind: 'stage', status: 'generating' })).toBe(FALLBACK_ASSETS.stage)
    expect(resolveAssetUrl({ kind: 'chest', status: 'queued', fallbackUrl: './custom.webp' })).toBe('./custom.webp')
  })
})

describe('幂等键与提示词', () => {
  it('幂等键包含 userId+worldId+version+kind+variant+promptHash', () => {
    expect(assetIdempotencyKey({ userId: 'u', worldId: 'w', generationVersion: 'v1', kind: 'chest', variant: 'daily-chest', promptHash: 'abc' }))
      .toBe('u|w|v1|chest|daily-chest|abc')
  })

  it('提示词包含世界设定、角色、素材类型、透明背景与禁止项(规格 5.2)', () => {
    const prompt = buildAssetPrompt(profile, 'avatar-idle', 'idle')
    expect(prompt).toContain('星光森林')
    expect(prompt).toContain('小勇')
    expect(prompt).toContain('勇敢')
    expect(prompt).toContain('星星披风')
    expect(prompt).toContain('avatar-idle')
    expect(prompt).toContain('transparent background')
    expect(prompt).toMatch(/Do not include any text.*watermark.*brand/)
  })

  it('展示台道具提示词包含光线、比例与防漂浮要求', () => {
    const prompt = buildAssetPrompt(profile, 'shop-stage-item', 'music-stand')
    expect(prompt).toMatch(/Lighting must match/)
    expect(prompt).toMatch(/must not float/)
    expect(prompt).toMatch(/contact shadow/)
  })

  it('默认素材提示词不推定角色或学习者为儿童', () => {
    const unspecifiedAppearance = { ...profile, protagonist: { ...profile.protagonist, appearance: '' } }
    for (const kind of Object.keys(ASSET_SPECS) as GeneratedAssetKind[]) {
      const prompt = buildAssetPrompt(unspecifiedAppearance, kind, 'default')
      expect(prompt).not.toMatch(/\bchild(?:ren|hood)?\b/i)
      expect(prompt).toContain('original storybook design')
    }
  })

  it('用户明确设定的儿童外观原样保留', () => {
    const appearance = 'a child wearing a blue cape，短发小女孩'
    const customProfile = { ...profile, protagonist: { ...profile.protagonist, appearance } }
    const prompt = buildAssetPrompt(customProfile, 'avatar-idle', 'idle')
    expect(prompt).toContain(`Character appearance: ${appearance};`)
    expect(customProfile.protagonist.appearance).toBe(appearance)
  })

  it('promptHashFor 稳定且随内容变化', () => {
    expect(promptHashFor(profile, 'chest', 'daily-chest')).toBe(promptHashFor(profile, 'chest', 'daily-chest'))
    expect(promptHashFor(profile, 'chest', 'daily-chest')).not.toBe(promptHashFor(profile, 'chest', 'other'))
  })
})

describe('buildInitialGenerationPlan(规格 4.4 优先级)', () => {
  it('主角静态 > 舞台 > 配角 > 主角抱琴 > 基础道具 > 动作 > 宝箱/彩蛋', () => {
    const plan = buildInitialGenerationPlan(profile)
    const kinds = plan.map((item) => item.kind)
    expect(kinds[0]).toBe('avatar-idle')
    expect(kinds[1]).toBe('stage')
    expect(kinds[2]).toBe('companion')
    expect(kinds.indexOf('avatar-guitar')).toBeGreaterThan(kinds.indexOf('companion'))
    expect(kinds.indexOf('shop-stage-item')).toBeGreaterThan(kinds.indexOf('avatar-guitar'))
    expect(kinds.indexOf('avatar-reaction')).toBeGreaterThan(kinds.indexOf('shop-stage-item'))
    expect(kinds.filter((kind) => kind === 'avatar-reaction')).toHaveLength(12)
    expect(kinds.at(-2)).toBe('chest')
    expect(kinds.at(-1)).toBe('easter-egg')
    expect(plan.filter((item) => item.kind === 'companion')).toHaveLength(2)
  })

  it('12 个旧动作 ID 唯一且完整覆盖练习冒险事件', () => {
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
    } as const

    expect(AVATAR_REACTION_VARIANTS).toHaveLength(12)
    expect(new Set(AVATAR_REACTION_VARIANTS).size).toBe(12)
    expect(Object.keys(AVATAR_REACTION_DETAIL).sort()).toEqual([...AVATAR_REACTION_VARIANTS].sort())
    for (const variant of AVATAR_REACTION_VARIANTS) {
      expect(AVATAR_REACTION_DETAIL[variant]).toContain(eventMarkers[variant])
      expect(AVATAR_REACTION_DETAIL[variant]).toContain('guitar practice adventure')
    }
  })

  it('所有冒险动作最终提示词保持单角色、全身、透明和无文字约束', () => {
    for (const variant of AVATAR_REACTION_VARIANTS) {
      const prompt = buildAssetPrompt(profile, 'avatar-reaction', variant, AVATAR_REACTION_DETAIL[variant])
      expect(prompt).toContain('single subject centered')
      expect(prompt).toContain('full body visible')
      expect(prompt).toContain('fully transparent background')
      expect(prompt).toContain('Do not include any text')
    }
  })
})

describe('buildAssetRecord / assetOutputFileName', () => {
  it('记录带幂等键 id、queued 状态与 fallback', () => {
    const record = buildAssetRecord(profile, { kind: 'chest', variant: 'daily-chest' }, '2026-09-13T01:00:00.000Z')
    expect(record.status).toBe('queued')
    expect(record.id).toBe(assetIdempotencyKey({ userId: profile.userId, worldId: profile.worldId, generationVersion: profile.generationVersion, kind: 'chest', variant: 'daily-chest', promptHash: record.sourcePromptHash }))
    expect(record.fallbackUrl).toBe(FALLBACK_ASSETS.chest)
    expect(record.retryCount).toBe(0)
  })

  it('输出文件名落在 userId/world-version/kind/variant.ext 结构', () => {
    expect(assetOutputFileName(profile, 'avatar-idle', 'idle')).toBe(`user-a/${profile.worldId}-v1/avatar-idle/idle.webp`)
    expect(assetOutputFileName(profile, 'stage', 'main-stage')).toBe(`user-a/${profile.worldId}-v1/stage/main-stage.jpg`)
    expect(assetOutputFileName(profile, 'avatar-reaction', 'wave', 'user-a|default|pangda'))
      .toBe(`user-a/${profile.worldId}-v1/characters/user-a-default-pangda/avatar-reaction/wave.webp`)
  })
})

describe('pollIntervalForAttempt(规格 4.5)', () => {
  it('按 1/2/4/8/15/30 秒递增并封顶', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 100].map(pollIntervalForAttempt)).toEqual([1000, 2000, 4000, 8000, 15000, 30000, 30000, 30000])
  })
})
