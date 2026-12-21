import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  buildPersonalWorldProfile,
  buildStoryline,
  getWorldTheme,
  hashString,
  migratePackWorldProfile,
  sanitizeCustomPrompt,
  sanitizeText,
  WORLD_THEMES,
} from './world'

describe('sanitizeText', () => {
  it('去除 HTML 标签与脚本字符并限制长度', () => {
    expect(sanitizeText('<b>小明</b><script>alert(1)</script>', 12)).toBe('小明alert(1)')
    expect(sanitizeText('  好多   空格  ', 20)).toBe('好多 空格')
    expect(sanitizeText('一二三四五六七八九十百千万', 12)).toBe('一二三四五六七八九十百千')
  })
})

describe('sanitizeCustomPrompt', () => {
  it('限制 120 字并去除 HTML', () => {
    const long = '星'.repeat(200)
    expect(sanitizeCustomPrompt(long)).toHaveLength(120)
    expect(sanitizeCustomPrompt('<img src=x>蓝色海洋')).toBe('蓝色海洋')
  })

  it('过滤品牌与版权角色名,保留其余风格描述', () => {
    expect(sanitizeCustomPrompt('我喜欢小马宝莉和星星')).toBe('我喜欢和星星')
    expect(sanitizeCustomPrompt('艾莎、冰雪奇缘、蓝色')).not.toContain('艾莎')
    expect(sanitizeCustomPrompt('温柔的音乐、猫咪')).toBe('温柔的音乐、猫咪')
  })
})

describe('buildPersonalWorldProfile', () => {
  it('按输入生成完整世界档案,状态为 draft', () => {
    const profile = buildPersonalWorldProfile({
      userId: 'xiaoming',
      themeId: 'space-voyage',
      favoriteElements: ['星球', '猫咪'],
      customPrompt: '蓝色的银河',
      protagonistName: '小明船长',
      protagonistPersonality: '勇敢',
      companions: [
        { name: '团团', personality: '活泼' },
        { name: '豆豆', personality: '安静' },
      ],
      now: '2026-09-13T00:00:00.000Z',
    })
    expect(profile.userId).toBe('xiaoming')
    expect(profile.status).toBe('draft')
    expect(profile.visualStyle).toBe('space')
    expect(profile.world.theme).toBe('星际旅行')
    expect(profile.world.primaryColor).toBe(getWorldTheme('space-voyage').primaryColor)
    expect(profile.protagonist).toMatchObject({ name: '小明船长', role: 'protagonist', personality: '勇敢' })
    expect(profile.companions).toHaveLength(2)
    expect(profile.companions[0]).toMatchObject({ name: '团团', role: 'companion' })
    expect(profile.identitySeed).toBeTruthy()
    expect(profile.promptHash).toBe(hashString('星际旅行|#3d5a99|#ffd166|星球|猫咪|蓝色的银河'))
  })

  it('不同输入得到不同 identitySeed', () => {
    const base = {
      userId: 'a', themeId: 'starlight-forest', favoriteElements: ['星星'],
      protagonistName: '小勇', protagonistPersonality: '勇敢', companions: [{ name: '甲', personality: '活泼' }],
    }
    const first = buildPersonalWorldProfile(base)
    const second = buildPersonalWorldProfile({ ...base, protagonistName: '小柔' })
    expect(first.identitySeed).not.toBe(second.identitySeed)
  })

  it('自定义世界使用用户起的世界名', () => {
    const profile = buildPersonalWorldProfile({
      userId: 'a', themeId: 'custom-world', themeName: '糖果星云', favoriteElements: [],
      protagonistName: '甜甜', protagonistPersonality: '温柔', companions: [],
    })
    expect(profile.world.theme).toBe('糖果星云')
    expect(profile.world.style).toBe('custom')
  })
})

describe('buildStoryline', () => {
  it('故事主线包含主角、世界与伙伴名', () => {
    const profile = buildPersonalWorldProfile({
      userId: 'a', themeId: 'cloud-kingdom', favoriteElements: ['云朵'],
      protagonistName: '小云', protagonistPersonality: '温柔',
      companions: [{ name: '团团', personality: '活泼' }],
    })
    const storyline = buildStoryline(profile, '小明')
    expect(storyline).toContain('小云')
    expect(storyline).toContain('云朵王国')
    expect(storyline).toContain('团团')
    expect(storyline).toContain('小明')
    expect(storyline).toContain('是一位温柔的练琴主角')
    expect(storyline).not.toContain('是一个温柔的孩子')
  })
})

describe('migratePackWorldProfile', () => {
  it('ken 的 magic-queen 世界迁移为普通档案(含四伙伴,状态 ready)', () => {
    const profile = migratePackWorldProfile('ken', 'magic-queen', '2026-09-13T00:00:00.000Z')
    expect(profile).toBeDefined()
    expect(profile!.userId).toBe('ken')
    expect(profile!.status).toBe('ready')
    expect(profile!.protagonist.name).toBe('一一女王')
    expect(profile!.companions.map((item) => item.name)).toEqual(['彩虹小猫', '幻影小猫', '小云云', '乱糟糟'])
  })

  it('未知故事包返回 undefined', () => {
    expect(migratePackWorldProfile('someone', 'not-a-pack')).toBeUndefined()
  })
})

describe('WORLD_THEMES', () => {
  it('保留原有推荐主题并追加三套原创主题', () => {
    expect(WORLD_THEMES.map((theme) => theme.name)).toEqual([
      '星光森林', '水晶城堡', '云朵王国', '星际旅行', '冰雪学园', '海洋幻想',
      '光之守护者', '彩虹小马幻想', '积木星际冒险', '自定义世界',
    ])
  })

  it('三套原创主题具备专用 WebP 双比例场景、横幅缩略图与完整 fallback 设定', () => {
    const originalThemes = ['light-guardian', 'rainbow-pony-fantasy', 'brick-space-adventure']
      .map((id) => getWorldTheme(id))
    for (const theme of originalThemes) {
      expect(theme.sceneAsset).toMatch(/^\.\/assets\/generated\/guitar-stage-.+-desktop-20260929\.webp$/)
      expect(theme.sceneAssetMobile).toMatch(/^\.\/assets\/generated\/guitar-stage-.+-mobile-20260929\.webp$/)
      expect(theme.thumbnailAsset).toMatch(/^\.\/assets\/generated\/guitar-theme-.+-desktop\.webp$/)
      expect(theme.thumbnailAsset).not.toBe(theme.sceneAsset)
      expect(theme.thumbnailAsset).not.toBe(theme.sceneAssetMobile)
      expect(existsSync(join(process.cwd(), 'public', theme.sceneAsset.slice(2)))).toBe(true)
      expect(existsSync(join(process.cwd(), 'public', theme.sceneAssetMobile!.slice(2)))).toBe(true)
      expect(theme.primaryColor).toMatch(/^#[0-9a-f]{6}$/i)
      expect(theme.secondaryColor).toMatch(/^#[0-9a-f]{6}$/i)
      expect(theme.elements.length).toBeGreaterThanOrEqual(4)
      expect(theme.fallbackAvatarId).toBeTruthy()
      expect(theme.fallbackAvatarName).toBeTruthy()
      expect(theme.fallbackAvatarAsset).toMatch(/^\.\/assets\/generated\/.+/)
      expect(theme.fallbackStageId).toMatch(/^scene-/)
      expect(theme.fallbackPackId).toBeTruthy()
    }
  })

  it('原创主题说明和素材引用不写入受保护品牌名或角色名', () => {
    const source = JSON.stringify(WORLD_THEMES.filter((theme) => [
      'light-guardian', 'rainbow-pony-fantasy', 'brick-space-adventure',
    ].includes(theme.id)))
    expect(source).not.toMatch(/奥特曼|小马宝莉|星球大战/)
  })

  it('fallback 说话人池不使用 ken 专属故事包', () => {
    for (const theme of WORLD_THEMES) expect(theme.fallbackPackId).not.toBe('magic-queen')
  })
})
