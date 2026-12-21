import { describe, expect, it } from 'vitest'
import { createProgress } from './progress'
import {
  appearanceItemName,
  appearanceOf,
  appearanceSlotOf,
  equipAppearance,
  legacyIdOfAppearance,
  migrateLegacyAppearance,
  normalizeAppearanceId,
  resetAppearance,
  skinForCharacter,
  staticSkinGif,
  unequipAppearance,
} from './appearance'
import { skinTaskStatus } from '../lib/assets/serverTasks'

/* 统一角色外观模型(2026-10-03 §一):旧贴纸→皮肤、旧头像框→边框;互斥每槽一件。 */

describe('统一角色外观', () => {
  it('旧 ID 归一与槽位映射;海报边框/探险装备/表情不进外观槽', () => {
    expect(normalizeAppearanceId('sticker-sun')).toBe('skin-sun')
    expect(normalizeAppearanceId('sticker-banana')).toBe('skin-magic-note')
    expect(normalizeAppearanceId('frame-pine')).toBe('border-pine')
    expect(normalizeAppearanceId('skin-crown')).toBe('skin-crown')
    expect(appearanceSlotOf('sticker-sun')).toBe('skin')
    expect(appearanceSlotOf('skin-magic-note')).toBe('skin')
    expect(appearanceSlotOf('frame-pine')).toBe('border')
    expect(appearanceSlotOf('border-wave')).toBe('border')
    expect(appearanceSlotOf('frame-dawn')).toBe('border')
    expect(appearanceSlotOf('badge-gold')).toBe('badge')
    expect(appearanceSlotOf('poster-star')).toBeNull()
    expect(appearanceSlotOf('gear-tent')).toBeNull()
    expect(appearanceSlotOf('emoji-clap')).toBeNull()
    expect(legacyIdOfAppearance('skin-magic-note')).toBe('sticker-banana')
  })

  it('互斥:皮肤+边框+徽章允许;皮肤+皮肤/边框+边框替换不并存', () => {
    let progress = equipAppearance(createProgress(), 'sticker-sun', { characterId: 'c1', characterVersion: 'v1' })
    progress = equipAppearance(progress, 'frame-pine')
    progress = equipAppearance(progress, 'badge-gold')
    expect(appearanceOf(progress)).toMatchObject({ skinId: 'skin-sun', borderId: 'border-pine', badgeId: 'badge-gold', characterId: 'c1', characterVersion: 'v1' })

    progress = equipAppearance(progress, 'sticker-moon', { characterId: 'c1', characterVersion: 'v1' })
    expect(progress.appearance?.skinId).toBe('skin-moon')
    progress = equipAppearance(progress, 'frame-wave')
    expect(progress.appearance?.borderId).toBe('border-wave')
    expect(progress.appearance?.skinId).toBe('skin-moon') // 换边框不动皮肤
    progress = equipAppearance(progress, 'frame-dawn')
    expect(progress.appearance?.borderId).toBe('frame-dawn')
    expect(progress.appearance?.skinId).toBe('skin-moon')
  })

  it('卸下与恢复默认;非外观道具装备抛错', () => {
    let progress = equipAppearance(createProgress(), 'sticker-sun', { characterId: 'c1', characterVersion: 'v1' })
    progress = unequipAppearance(progress, 'skin')
    expect(progress.appearance?.skinId).toBeUndefined()
    expect(progress.appearance?.characterId).toBeUndefined()

    progress = equipAppearance(progress, 'frame-pine')
    progress = resetAppearance(progress)
    expect(appearanceOf(progress)).toEqual({})
    expect(() => equipAppearance(createProgress(), 'gear-tent')).toThrow(/外观/)
  })

  it('旧存档迁移:贴纸/头像框进外观槽,装备类道具留在 equippedItems', () => {
    const migrated = migrateLegacyAppearance({
      ...createProgress(),
      equippedItems: ['sticker-sun', 'frame-pine', 'gear-tent', 'poster-star'],
    })
    expect(migrated.appearance?.skinId).toBe('skin-sun')
    expect(migrated.appearance?.borderId).toBe('border-pine')
    expect(migrated.equippedItems).toEqual(['gear-tent', 'poster-star'])
    // 幂等:再迁移一次不变
    expect(migrateLegacyAppearance(migrated).appearance).toEqual(migrated.appearance)
  })

  it('旧合成晨曦边框从头部装备迁入整台相框槽', () => {
    const migrated = migrateLegacyAppearance({ ...createProgress(), equippedItems: ['frame-dawn', 'gear-tent'] })
    expect(migrated.appearance?.borderId).toBe('frame-dawn')
    expect(migrated.equippedItems).toEqual(['gear-tent'])
    expect(appearanceItemName('frame-dawn')).toBe('星桥晨曦边框')
  })

  it('展示名经旧接口 id 回查', () => {
    expect(appearanceItemName('skin-magic-note')).toBe('魔法音符皮肤')
    expect(appearanceItemName('border-pine')).toBe('星辉边框')
    expect(appearanceItemName('badge-gold')).toBe('金色音符徽章')
  })

  it('皮肤只渲染当前主角同版本，旧迁移不会覆盖已经换好的皮肤', () => {
    const appearance = { skinId: 'skin-sun', characterId: 'c1', characterVersion: 'v1' }
    expect(skinForCharacter(appearance, 'c1', 'v1')).toBe('skin-sun')
    expect(skinForCharacter(appearance, 'c2', 'v1')).toBeUndefined()
    expect(skinForCharacter(appearance, 'c1', 'v2')).toBeUndefined()
    expect(skinForCharacter({ skinId: 'skin-sun' }, 'c1', 'v1')).toBeUndefined()
    const migrated = migrateLegacyAppearance({ ...createProgress(), appearance, equippedItems: ['sticker-moon'] })
    expect(migrated.appearance).toEqual(appearance)
    expect(migrated.equippedItems).toEqual([])
  })

  it('主角固定皮肤套组按模板选择，不能借给其他角色模板', () => {
    expect(staticSkinGif('skin-magic-note', 'yiyi-queen')).toBe('/api/v1/private-assets/skin-private-yiyi-queen-magic-note-v3.gif')
    expect(staticSkinGif('skin-magic-note', 'pangda')).toBe('./assets/generated/skin-private-pangda-magic-note-v1.gif')
    expect(staticSkinGif('skin-crown', 'pangda')).toBe('./assets/generated/skin-private-pangda-crown-v1.gif')
    expect(staticSkinGif('skin-magic-note', 'momo')).toBeNull()
  })

  it('胖哒的全部十一套皮肤都有固定 GIF 套组', () => {
    for (const skinId of [
      'skin-sun', 'skin-rainbow-kitty', 'skin-moon', 'skin-rainbow-cloud',
      'skin-magic-note', 'skin-snowflake', 'skin-star-candy', 'skin-crown',
      'skin-magic-wand', 'skin-crystal-gem', 'skin-mini-ship',
    ]) {
      expect(staticSkinGif(skinId, 'pangda')).toMatch(/^\.\/assets\/generated\/skin-private-pangda-.+-v1\.gif$/)
    }
  })

  it('生成套组候选必须同时匹配当前角色和已确认版本', () => {
    const skinId = 'skin-moon'
    const characterId = 'user|default|momo'
    const version = 'v1'
    const candidates = [
      { kind: 'skin', variant: `${skinId}:gif`, characterId, generationVersion: version, status: 'succeeded', assetPath: 'user/world/characters/momo/v1/skin-moon-gif.gif' },
      { kind: 'skin', variant: `${skinId}:gif`, characterId: 'user|legacy|rainbow-kitty', generationVersion: version, status: 'succeeded', assetPath: 'user/world/characters/cat/v1/skin-moon-gif.gif' },
      { kind: 'skin', variant: `${skinId}:gif`, characterId, generationVersion: 'v2', status: 'succeeded', assetPath: 'user/world/characters/momo/v2/skin-moon-gif.gif' },
    ]
    const selected = candidates.find((asset) => asset.kind === 'skin'
      && asset.variant === `${skinId}:gif`
      && asset.characterId === characterId
      && asset.generationVersion === version
      && asset.status === 'succeeded')
    expect(selected?.assetPath).toContain('/momo/v1/')
  })

  it('母版成功但 GIF 尚未组装时保持生成中，不把半套素材显示为可用', () => {
    const master = {
      id: 'master', kind: 'skin', variant: 'skin-sun:master', characterId: 'c1',
      generationVersion: 'v1', status: 'succeeded' as const, createdAt: '2026-10-09T00:00:00.000Z',
    }
    expect(skinTaskStatus(master)).toBe('generating')
    expect(skinTaskStatus(master, [{ ...master, id: 'gif', variant: 'skin-sun:gif', mimeType: 'image/gif', assetPath: 'skins/sun.gif' }])).toBe('succeeded')
    expect(skinTaskStatus({ ...master, status: 'failed' })).toBe('failed')
  })
})
