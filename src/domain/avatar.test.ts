import { describe, expect, it } from 'vitest'
import { createProgress } from './progress'
import {
  AVATARS,
  availableStageBackgrounds,
  avatarInventoryId,
  canUseAvatar,
  DEFAULT_STAGE_BACKGROUND_ID,
  getAvatar,
  getStageBackground,
  purchaseAvatar,
  selectAvatar,
  selectStageBackground,
  STAGE_BACKGROUNDS
} from './avatar'

describe('avatar catalog', () => {
  it('lists fifteen active story companions with unique ids and matching assets', () => {
    expect(AVATARS).toHaveLength(15)
    expect(new Set(AVATARS.map((avatar) => avatar.id)).size).toBe(15)
    expect(getAvatar('crystal-prince')).toBeUndefined()
    /* IP 替代(20261001):小黄人→星星小伙伴、哆啦A梦→机器猫伙伴,素材走原型批次抠图版 */
    for (const avatar of AVATARS) {
      expect(avatar.name).toBeTruthy()
      expect(avatar.asset).toBe(avatar.id === 'minion'
        ? './assets/generated/avatar-star-buddy-20261002-transparent.png'
        : avatar.id === 'doraemon'
          ? './assets/generated/avatar-robot-cat-20261001-transparent.png'
          : `./assets/generated/avatar-${avatar.id}-20260907.webp`)
    }
  })

  it('keeps three free, ten shop and two craft-only companions', () => {
    const byUnlock = (unlock: string) => AVATARS.filter((avatar) => avatar.unlock === unlock).map((avatar) => avatar.id)

    expect(byUnlock('free')).toEqual(['yiyi-queen', 'rainbow-kitty', 'phantom-kitty'])
    expect(byUnlock('shop').sort()).toEqual(['alien', 'dino', 'dragon', 'fox', 'frost-sprite', 'ice-princess', 'little-cloud', 'messy-cloud', 'star-samurai', 'unicorn'])
    expect(byUnlock('craft').sort()).toEqual(['doraemon', 'minion'])
  })

  it('carries the agreed shop prices', () => {
    const prices = Object.fromEntries(AVATARS.map((avatar) => [avatar.id, avatar.price]))

    expect(prices).toMatchObject({
      'little-cloud': 100, 'messy-cloud': 120, 'frost-sprite': 120,
      dino: 120, alien: 120, fox: 100, 'ice-princess': 140,
      'star-samurai': 140, dragon: 150, unicorn: 160
    })
  })
})

describe('selectAvatar', () => {
  it('selects free companions right away', () => {
    const state = selectAvatar(createProgress(), 'rainbow-kitty')

    expect(state.avatarId).toBe('rainbow-kitty')
    expect(canUseAvatar(state, 'rainbow-kitty')).toBe(true)
  })

  it('asks for a shop purchase before selecting a shop companion', () => {
    const state = createProgress()

    expect(canUseAvatar(state, 'fox')).toBe(false)
    expect(() => selectAvatar(state, 'fox')).toThrow(/先去商店/)
  })

  it('explains that craft-only companions need crafting', () => {
    const state = createProgress()

    expect(() => selectAvatar(state, 'minion')).toThrow(/道具合成/)
  })

  it('rejects unknown companions', () => {
    expect(() => selectAvatar(createProgress(), 'dragon-knight')).toThrow(/未找到这位伙伴/)
    expect(getAvatar('dragon-knight')).toBeUndefined()
  })
})

describe('purchaseAvatar', () => {
  it('charges points, unlocks the companion and allows selecting it', () => {
    const fox = getAvatar('fox')!
    let state = { ...createProgress(), points: fox.price! }

    state = purchaseAvatar(state, 'fox')
    expect(state.points).toBe(0)
    expect(state.inventory).toContain(avatarInventoryId('fox'))
    expect(canUseAvatar(state, 'fox')).toBe(true)

    state = selectAvatar(state, 'fox')
    expect(state.avatarId).toBe('fox')
  })

  it('refuses insufficient points and duplicate purchases', () => {
    let state = { ...createProgress(), points: 10 }
    expect(() => purchaseAvatar(state, 'little-cloud')).toThrow(/积分不足/)

    state = { ...createProgress(), points: 500 }
    state = purchaseAvatar(state, 'little-cloud')
    expect(() => purchaseAvatar(state, 'little-cloud')).toThrow(/已经拥有/)
  })

  it('keeps free and craft-only companions out of the shop', () => {
    const state = { ...createProgress(), points: 999 }

    expect(() => purchaseAvatar(state, 'yiyi-queen')).toThrow(/无需购买/)
    expect(() => purchaseAvatar(state, 'doraemon')).toThrow(/道具合成/)
    expect(() => purchaseAvatar(state, 'nobody')).toThrow(/未找到这位伙伴/)
  })
})

describe('stage background catalog', () => {
  it('保留 Ken legacy 舞台，并为普通账号提供三张专用主题舞台', () => {
    expect(STAGE_BACKGROUNDS.map((background) => background.id)).toEqual([
      'stage-crystal-castle', 'stage-rainbow-bridge', 'stage-starship', 'stage-ice-kingdom',
      'stage-cloud-kingdom', 'stage-storm-castle', 'stage-starlight-forest', 'stage-kuiper-belt',
      'scene-space', 'scene-forest', 'scene-island', 'scene-lab', 'scene-musicroom', 'scene-starrynight', 'scene-clouds',
      'scene-light-guardian', 'scene-rainbow-pony-fantasy', 'scene-blocks-space-adventure',
    ])
    expect(new Set(STAGE_BACKGROUNDS.map((background) => background.id)).size).toBe(18)
    expect(getStageBackground('scene-musicroom')?.asset).toBe('./assets/generated/scene-musicroom-desktop-20261108.webp')
    for (const theme of ['light-guardian', 'rainbow-pony-fantasy', 'blocks-space-adventure']) {
      const stage = getStageBackground(`scene-${theme}`)
      expect(stage?.asset).toBe(`./assets/generated/guitar-stage-${theme}-desktop-20260929.webp`)
      expect(stage?.mobileAsset).toBe(`./assets/generated/guitar-stage-${theme}-mobile-20260929.webp`)
      expect(stage?.asset).not.toContain('guitar-theme-')
      expect(stage?.description).not.toMatch(/原创|用户灵感标签|[（）]/)
    }
    expect(DEFAULT_STAGE_BACKGROUND_ID).toBe('stage-crystal-castle')
    expect(availableStageBackgrounds('test').map((background) => background.id)).toEqual([
      'scene-space', 'scene-forest', 'scene-island', 'scene-lab', 'scene-musicroom', 'scene-starrynight', 'scene-clouds',
      'scene-light-guardian', 'scene-rainbow-pony-fantasy', 'scene-blocks-space-adventure',
    ])
    expect(availableStageBackgrounds('ken')).toHaveLength(18)
  })
})

describe('selectStageBackground', () => {
  it('switches each dedicated theme stage without touching points or inventory', () => {
    let state = { ...createProgress(), points: 35, inventory: ['sticker-sun'] }
    for (const id of ['scene-light-guardian', 'scene-rainbow-pony-fantasy', 'scene-blocks-space-adventure']) {
      state = selectStageBackground(state, id)
      expect(state.stageBgId).toBe(id)
    }
    expect(state.points).toBe(35)
    expect(state.inventory).toEqual(['sticker-sun'])
  })

  it('switches the stage background for free without touching points or inventory', () => {
    const state = { ...createProgress(), points: 35, inventory: ['sticker-sun'] }

    const switched = selectStageBackground(state, 'stage-starlight-forest')

    expect(switched.stageBgId).toBe('stage-starlight-forest')
    expect(switched.points).toBe(35)
    expect(switched.inventory).toEqual(['sticker-sun'])
    expect(getStageBackground('stage-starlight-forest')?.name).toBe('星光森林')
  })

  it('accepts every catalog background and rejects unknown ones', () => {
    let state = createProgress()
    for (const background of STAGE_BACKGROUNDS) {
      state = selectStageBackground(state, background.id)
      expect(state.stageBgId).toBe(background.id)
    }

    expect(() => selectStageBackground(state, 'stage-volcano')).toThrow(/未找到这个舞台背景/)
    expect(getStageBackground('stage-volcano')).toBeUndefined()
  })
})
