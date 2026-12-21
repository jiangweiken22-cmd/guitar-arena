import { existsSync, readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { AVATAR_REACTION_VARIANTS } from './assets'
import i18n from '../i18n'
import {
  OFFICIAL_REACTION_CHARACTER_IDS,
  officialReactionAssetUrl,
  pickStageReaction,
  STAGE_REACTION_COUNT,
  STAGE_REACTION_EASTER_EGG_BY_VARIANT,
  STAGE_REACTION_EASTER_EGG_COUNT,
  STAGE_REACTION_LINE_COUNT,
  STAGE_REACTION_VARIANTS,
  stageReactionLinePool,
  type StageReactionTrigger,
} from './stageReaction'

const TRIGGERS: StageReactionTrigger[] = ['purchase', 'equip', 'change-avatar', 'change-stage', 'daily-chest', 'craft', 'streak-milestone', 'practice-progress']
const ctx = { protagonistName: '一一女王', companionName: '彩虹小猫', itemName: '星图罗盘', relatedItemId: 'gear-compass' }

describe('展示台动作彩蛋', () => {
  it('反应池为 12 个动作,变体与生成计划一致', () => {
    expect(STAGE_REACTION_COUNT).toBe(12)
    expect([...STAGE_REACTION_VARIANTS].sort()).toEqual([...AVATAR_REACTION_VARIANTS].sort())
  })

  it('每种触发事件都能产出反应,台词代入角色与道具名', () => {
    for (const trigger of TRIGGERS) {
      const reaction = pickStageReaction(trigger, ctx, undefined, () => 0)
      expect(reaction.line).not.toContain('{p}')
      expect(reaction.line).not.toContain('{i}')
      expect(reaction.durationMs).toBeGreaterThanOrEqual(1800)
    }
  })

  it('全部台词在名字代入前后都保持 8–20 字(穷举每个触发池)', () => {
    const minCtx = { protagonistName: '丁', companionName: '猫', itemName: '鼓' }
    const maxCtx = { protagonistName: '克里斯托弗', companionName: '彩虹小猫咪咪', itemName: '爸爸的科普故事书' }
    for (const trigger of TRIGGERS) {
      for (const line of stageReactionLinePool(trigger, minCtx)) {
        expect(line.length, `${trigger} 短名: ${line}`).toBeGreaterThanOrEqual(8)
        expect(line.length, `${trigger} 短名: ${line}`).toBeLessThanOrEqual(20)
      }
      for (const line of stageReactionLinePool(trigger, maxCtx)) {
        expect(line.length, `${trigger} 长名: ${line}`).toBeGreaterThanOrEqual(8)
        expect(line.length, `${trigger} 长名: ${line}`).toBeLessThanOrEqual(20)
      }
    }
  })

  it('彩蛋丰富度:台词总数 ≥48,每个变体至少一条彩蛋梗台词', () => {
    expect(STAGE_REACTION_LINE_COUNT).toBeGreaterThanOrEqual(48)
    expect(STAGE_REACTION_EASTER_EGG_COUNT).toBeGreaterThanOrEqual(12)
    for (const variant of AVATAR_REACTION_VARIANTS) {
      expect(STAGE_REACTION_EASTER_EGG_BY_VARIANT[variant], `${variant} 应有彩蛋梗`).toBeGreaterThanOrEqual(1)
    }
  })

  it('练习进度触发的台词带主角名且 8–20 字', () => {
    for (let seed = 0; seed < 40; seed += 1) {
      const reaction = pickStageReaction('practice-progress', { protagonistName: '胖哒' }, undefined, () => seed / 40)
      expect(reaction.line).toContain('胖哒')
      expect(reaction.line.length).toBeGreaterThanOrEqual(8)
      expect(reaction.line.length).toBeLessThanOrEqual(20)
    }
  })

  it('known practice templates keep translation identity and raw names without changing legacy dialogue', () => {
    const protagonistName = '自定 Hero 名'
    const companionName = '伙伴 42'
    for (let variant = 0; variant < AVATAR_REACTION_VARIANTS.length; variant += 1) {
      for (const lineChoice of [0, 0.75]) {
        let call = 0
        const reaction = pickStageReaction('practice-progress', { protagonistName, companionName }, undefined,
          () => ++call === 1 ? variant / AVATAR_REACTION_VARIANTS.length : lineChoice)
        expect(reaction.copy).toMatchObject({ values: { p: protagonistName, c: companionName }, defaultProtagonist: false, defaultCompanion: false })
        const copy = reaction.copy!
        const translate = (lng: string) => String(i18n.t(copy.key, { ns: 'practiceFlow', lng, ...copy.values }))
        expect(translate('zh')).toBe(reaction.line)
        expect(translate('en')).not.toBe(copy.key)
        expect(translate('en')).not.toBe(reaction.line)
        expect(translate('en')).toContain(protagonistName)
        if (reaction.id === 'reaction-high-five') expect(translate('en')).toContain(companionName)
        expect(translate('en')).not.toMatch(/\{\{[pc]\}\}/)
      }
    }
    expect(pickStageReaction('purchase', ctx, undefined, () => 0)).not.toHaveProperty('copy')
    expect(pickStageReaction('practice-progress', { protagonistName: '' }, undefined, () => 0).copy)
      .toMatchObject({ defaultProtagonist: true, defaultCompanion: true })
  })

  it('连续两次不出现同一反应(排除上一次 id)', () => {
    let last: string | undefined
    for (let round = 0; round < 30; round += 1) {
      const reaction = pickStageReaction('equip', ctx, last, Math.random)
      expect(reaction.id).not.toBe(last)
      last = reaction.id
    }
  })

  it('同一变体连续触发时台词不重复(池大于 1 时)', () => {
    const first = pickStageReaction('practice-progress', ctx, 'reaction-wave', () => 0)
    const second = pickStageReaction('practice-progress', ctx, 'reaction-wave', () => 0, first.line)
    expect(second.id).toBe(first.id)
    expect(second.line).not.toBe(first.line)
  })

  it('动画时长在 1800–3000ms 区间', () => {
    for (let seed = 0; seed < 100; seed += 1) {
      const reaction = pickStageReaction('purchase', ctx, undefined, () => seed / 100)
      expect(reaction.durationMs).toBeGreaterThanOrEqual(1800)
      expect(reaction.durationMs).toBeLessThan(3000)
    }
  })

  it('排除后剩余池仍覆盖 11 个动作', () => {
    const seen = new Set<string>()
    for (let seed = 0; seed < 200; seed += 1) {
      seen.add(pickStageReaction('craft', ctx, 'reaction-blink', () => (seed % 97) / 97).id)
    }
    expect(seen.size).toBe(11)
    expect(seen.has('reaction-blink')).toBe(false)
  })

  it('官方动作素材只登记真实生成并入白名单的文件', async () => {
    const { isRedistributableGeneratedAsset } = await import('../../scripts/release-public-assets.mjs')
    expect(officialReactionAssetUrl('pangda', 'blink')).toBe('./assets/generated/avatar-reaction-pangda-blink-20261002.webp')
    expect(officialReactionAssetUrl('pangda', 'not-a-variant')).toBeNull()
    expect(officialReactionAssetUrl(undefined, 'blink')).toBeNull()
    expect(officialReactionAssetUrl('yiyi-queen', 'blink')).toBeNull()
    const releaseScript = readFileSync('scripts/make-release.mjs', 'utf8')
    expect(releaseScript).toMatch(/import\s*\{[^}]*\bisRedistributableGeneratedAsset\b[^}]*\}\s*from\s*['"]\.\/release-public-assets\.mjs['"]/)
    expect(releaseScript).toMatch(/if\s*\(!isRedistributableGeneratedAsset\(file\)\)\s*continue/)
    expect(isRedistributableGeneratedAsset('avatar-reaction-pangda-not-a-variant-20261002.webp')).toBe(false)
    for (const variant of AVATAR_REACTION_VARIANTS) {
      expect(isRedistributableGeneratedAsset(`avatar-reaction-yiyi-queen-${variant}-20261002.webp`)).toBe(false)
    }
    const files = new Set<string>()
    for (const templateId of OFFICIAL_REACTION_CHARACTER_IDS) {
      for (const variant of AVATAR_REACTION_VARIANTS) {
        const url = officialReactionAssetUrl(templateId, variant)
        expect(url, `${templateId} ${variant} 应登记`).not.toBeNull()
        const file = url!.replace('./', 'public/')
        expect(existsSync(file), `${file} 必须真实存在(未生成时不许登记)`).toBe(true)
        expect(isRedistributableGeneratedAsset(file.replace('public/assets/generated/', '')), `${file} 必须允许发布`).toBe(true)
        files.add(file)
      }
    }
    expect(files.size).toBe(72)
  })
})
