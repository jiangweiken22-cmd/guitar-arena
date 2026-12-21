import { describe, expect, it } from 'vitest'
import {
  applyCheckIn,
  claimExpeditionTreasure,
  createProgress,
  exploreExpedition,
  getEquippedItems,
  learningDays,
  makeUpCheckIn,
  purchaseItem,
  refreshProgress,
  SHOP_ITEMS,
  toggleEquipItem
} from './progress'

describe('daily progress', () => {
  it('treats Shanghai calendar dates independently of the device time zone', () => {
    const originalTimeZone = process.env.TZ
    process.env.TZ = 'Pacific/Kiritimati'
    try {
      const state = applyCheckIn(createProgress(), '2026-08-20', 'manual', 30)

      expect(state.checkIns).toEqual([{ date: '2026-08-20', source: 'manual' }])
    } finally {
      process.env.TZ = originalTimeZone
    }
  })

  it('rewards the first daily check-in once, then upgrades its evidence source without double rewards', () => {
    let state = createProgress()
    state = applyCheckIn(state, '2026-08-20', 'manual', 30)
    expect(state.points).toBe(20)
    expect(state.expeditionStep).toBe(1)
    expect(state.checkIns).toEqual([{ date: '2026-08-20', source: 'manual' }])

    state = applyCheckIn(state, '2026-08-20', 'recognized', 30)
    state = applyCheckIn(state, '2026-08-20', 'recognized', 30)

    expect(state.points).toBe(20)
    expect(state.expeditionStep).toBe(1)
    expect(state.checkIns).toEqual([{ date: '2026-08-20', source: 'recognized' }])
  })

  it('uses the learner target as the timer check-in threshold', () => {
    expect(applyCheckIn(createProgress(), '2026-08-20', 'manual', 14, 15).checkIns).toEqual([])
    expect(applyCheckIn(createProgress(), '2026-08-20', 'manual', 15, 15).checkIns).toEqual([
      { date: '2026-08-20', source: 'manual' },
    ])
    expect(applyCheckIn(createProgress(), '2026-08-20', 'manual', 20, 20).checkIns).toEqual([
      { date: '2026-08-20', source: 'manual' },
    ])
  })

  it('reserves milestone and weekly rewards for recognized practice', () => {
    let state = createProgress()
    for (const date of ['2026-08-17', '2026-08-18', '2026-08-19']) {
      state = applyCheckIn(state, date, 'manual', 30)
    }

    expect(state.streak).toBe(3)
    expect(state.points).toBe(60)
    expect(state.weeklyDays).toBe(3)

    state = createProgress()
    for (const date of ['2026-08-17', '2026-08-18', '2026-08-19']) {
      state = applyCheckIn(state, date, 'recognized', 30)
    }
    expect(state.points).toBe(70)
  })

  it('does not bridge a missed day or an invalid calendar date into a streak', () => {
    let state = createProgress()
    state = applyCheckIn(state, '2026-08-17', 'manual', 30)
    state = applyCheckIn(state, '2026-08-18', 'manual', 30)
    state = applyCheckIn(state, '2026-08-20', 'manual', 30)

    expect(state.streak).toBe(1)
    expect(() => applyCheckIn(state, '2026-02-30', 'manual', 30)).toThrow(/日期无效/)
    expect(() => refreshProgress(state, 'not-a-date')).toThrow(/日期无效/)
  })

  it('shows an old saved streak as broken when the learner returns after a gap', () => {
    let state = createProgress()
    state = applyCheckIn(state, '2026-08-17', 'manual', 30)
    state = applyCheckIn(state, '2026-08-18', 'manual', 30)

    expect(refreshProgress(state, '2026-08-22').streak).toBe(0)
  })

  it('normalizes a saved profile from before expedition chests existed', () => {
    const legacy = { ...createProgress(), claimedTreasures: undefined } as unknown as Parameters<typeof refreshProgress>[0]

    expect(refreshProgress(legacy, '2026-08-22').claimedTreasures).toEqual([])
  })

  it('allows one paid make-up within seven days without manufacturing rewards', () => {
    let state = { ...createProgress(), points: 100 }
    state = applyCheckIn(state, '2026-08-17', 'recognized', 30)
    state = applyCheckIn(state, '2026-08-19', 'recognized', 30)
    state = makeUpCheckIn(state, '2026-08-18', '2026-08-20')

    expect(state.points).toBe(100)
    expect(state.streak).toBe(3)
    expect(state.makeUpsByWeek['2026-08-17']).toBe(1)
    expect(() => makeUpCheckIn(state, '2026-08-16', '2026-08-20')).toThrow(/每周只能补卡一次/)
  })
})

describe('shop', () => {
  it('purchases fixed-price cosmetic items without duplicates', () => {
    const item = SHOP_ITEMS.find(({ kind }) => kind === 'skin')!
    const state = purchaseItem({ ...createProgress(), points: item.price }, item.id)

    expect(state.points).toBe(0)
    expect(state.inventory).toContain(item.id)
    expect(() => purchaseItem(state, item.id)).toThrow(/已经拥有/)
  })

  it('uses points to explore and awards a deterministic chest at each seventh step', () => {
    let state = { ...createProgress(), points: 20, expeditionStep: 6 }
    state = exploreExpedition(state)

    expect(state.points).toBe(0)
    expect(state.expeditionStep).toBe(7)

    state = claimExpeditionTreasure(state)
    expect(state.points).toBe(45)
    expect(state.inventory).toContain('easter-star-7')
    expect(() => claimExpeditionTreasure(state)).toThrow(/没有可领取的宝箱/)
  })

  it('keeps passed treasure chests claimable in order', () => {
    let state = { ...createProgress(), expeditionStep: 15 }

    state = claimExpeditionTreasure(state)
    expect(state.claimedTreasures).toEqual([7])

    state = claimExpeditionTreasure(state)
    expect(state.claimedTreasures).toEqual([7, 14])
    expect(state.points).toBe(90)
  })

  it('equips an owned cosmetic without spending points again', () => {
    const state = toggleEquipItem({ ...createProgress(), inventory: ['poster-star'] }, 'poster-star')

    expect(state.equippedItems).toEqual(['poster-star'])
    expect(state.equippedItem).toBeUndefined()
    expect(state.points).toBe(0)
    expect(() => toggleEquipItem(state, 'frame-pine')).toThrow(/尚未拥有/)
  })
})

describe('multi-slot equipment', () => {
  it('toggles an item on and off', () => {
    let state = { ...createProgress(), inventory: ['sticker-sun'] }
    state = toggleEquipItem(state, 'sticker-sun')
    expect(getEquippedItems(state)).toEqual(['skin-sun'])

    state = toggleEquipItem(state, 'sticker-sun')
    expect(getEquippedItems(state)).toEqual([])
    expect(state.equippedItem).toBeUndefined()
  })

  it('replaces the old avatar frame when equipping a new one', () => {
    let state = { ...createProgress(), inventory: ['frame-pine', 'frame-firefly', 'sticker-sun'] }
    state = toggleEquipItem(state, 'frame-pine')
    state = toggleEquipItem(state, 'sticker-sun')
    state = toggleEquipItem(state, 'frame-firefly')

    expect(getEquippedItems(state)).toEqual(['skin-sun', 'border-firefly'])
  })

  it('replaces the old poster frame when equipping a new one', () => {
    let state = { ...createProgress(), inventory: ['poster-star', 'poster-rainbow'] }
    state = toggleEquipItem(state, 'poster-star')
    state = toggleEquipItem(state, 'poster-rainbow')

    expect(getEquippedItems(state)).toEqual(['poster-rainbow'])
  })

  it('allows one active skin while preserving the full skin inventory', () => {
    let state = {
      ...createProgress(),
      inventory: ['sticker-sun', 'sticker-squirrel', 'sticker-moon', 'sticker-rainbow-cloud', 'sticker-banana', 'sticker-snowflake', 'sticker-dumpling', 'sticker-crown', 'sticker-magic-wand', 'sticker-crystal-gem', 'sticker-mini-ship']
    }
    for (const id of state.inventory) state = toggleEquipItem(state, id)

    expect(getEquippedItems(state)).toEqual(['skin-mini-ship'])
  })

  it('equips all three expedition gears on the stage', () => {
    let state = {
      ...createProgress(),
      inventory: ['gear-compass', 'gear-tent', 'gear-harmonica']
    }
    state = toggleEquipItem(state, 'gear-compass')
    state = toggleEquipItem(state, 'gear-tent')
    state = toggleEquipItem(state, 'gear-harmonica')

    expect(getEquippedItems(state)).toEqual(['gear-compass', 'gear-tent', 'gear-harmonica'])
  })

  it('reads a legacy single-slot save through getEquippedItems', () => {
    const legacy = { ...createProgress(), equippedItem: 'sticker-moon' }

    expect(getEquippedItems(legacy)).toEqual(['skin-moon'])
    expect(getEquippedItems(createProgress())).toEqual([])

    // 旧存档继续 toggle 时从回退列表起步，并清掉旧字段。
    const withInventory = { ...legacy, inventory: ['sticker-moon', 'sticker-sun'] }
    const toggled = toggleEquipItem(withInventory, 'sticker-sun')
    expect(toggled.equippedItems).toEqual(['skin-sun'])
    expect(toggled.equippedItem).toBeUndefined()
  })
})

describe('avatar and stat fields', () => {
  it('creates a new profile with the default avatar and empty stat allocation', () => {
    const state = createProgress()

    expect(state.avatarId).toBe('yiyi-queen')
    expect(state.allocatedStats).toEqual({})
    expect(state.startedAt).toBeUndefined()
  })

  it('normalizes a saved profile from before avatars and stat points existed', () => {
    const legacy = { ...createProgress(), avatarId: undefined, allocatedStats: undefined, startedAt: undefined } as unknown as Parameters<typeof refreshProgress>[0]
    const refreshed = refreshProgress(legacy, '2026-08-22')

    expect(refreshed.allocatedStats).toEqual({})
    expect(refreshed.avatarId).toBeUndefined()
  })
})

describe('stage background and schedule note fields', () => {
  it('creates a new profile with the crystal-castle stage and an empty schedule', () => {
    const state = createProgress()

    expect(state.stageBgId).toBe('stage-crystal-castle')
    expect(state.scheduleNotes).toEqual([])
  })

  it('normalizes a saved profile from before stage backgrounds and schedule notes existed', () => {
    const legacy = { ...createProgress(), stageBgId: undefined, scheduleNotes: undefined } as unknown as Parameters<typeof refreshProgress>[0]
    const refreshed = refreshProgress(legacy, '2026-08-22')

    expect(refreshed.scheduleNotes).toEqual([])
    expect(refreshed.stageBgId).toBeUndefined()
  })
})

describe('stardew shop reskin', () => {
  it('renames the four reskinned items while keeping ids, kinds and prices', () => {
    const byId = Object.fromEntries(SHOP_ITEMS.map((item) => [item.id, item]))

    expect(byId['skin-magic-note']).toMatchObject({ kind: 'skin', name: '魔法音符皮肤', price: 60 })
    expect(byId['skin-star-candy']).toMatchObject({ kind: 'skin', name: '星星糖果皮肤', price: 60 })
    expect(byId['border-lemon-goggle']).toMatchObject({ kind: 'border', name: '星际飞船边框', price: 120 })
    expect(byId['border-foodie-tour']).toMatchObject({ kind: 'border', name: '水晶花园边框', price: 120 })
  })

  it('renames the moonlight jelly, rainbow shell, winter star items with ids and prices unchanged', () => {
    const byId = Object.fromEntries(SHOP_ITEMS.map((item) => [item.id, item]))

    expect(byId['skin-moon']).toMatchObject({ kind: 'skin', name: '月光水母皮肤', price: 70 })
    expect(byId['skin-rainbow-cloud']).toMatchObject({ kind: 'skin', name: '小云云皮肤', price: 70 })
    expect(byId['skin-snowflake']).toMatchObject({ kind: 'skin', name: '冰晶雪花皮肤', price: 70 })
    expect(byId['border-ice-crystal']).toMatchObject({ kind: 'border', name: '冰晶雪花边框', price: 130 })
  })
})

describe('startedAt and learning days', () => {
  it('writes startedAt on the first check-in and never overwrites it', () => {
    let state = createProgress()
    state = applyCheckIn(state, '2026-08-18', 'manual', 30)
    expect(state.startedAt).toBe('2026-08-18')

    state = applyCheckIn(state, '2026-08-18', 'recognized', 30)
    state = applyCheckIn(state, '2026-08-20', 'recognized', 30)
    expect(state.startedAt).toBe('2026-08-18')
  })

  it('counts learning days from startedAt with a minimum of one', () => {
    let state = createProgress()
    expect(learningDays(state, '2026-08-22')).toBe(1)

    state = applyCheckIn(state, '2026-08-20', 'recognized', 30)
    expect(learningDays(state, '2026-08-22')).toBe(3)
    expect(learningDays(state, '2026-08-20')).toBe(1)
  })

  it('falls back to the earliest check-in for legacy profiles without startedAt', () => {
    let state = createProgress()
    state = applyCheckIn(state, '2026-08-19', 'manual', 30)
    state = applyCheckIn(state, '2026-08-21', 'manual', 30)
    const legacy = { ...state, startedAt: undefined }

    expect(learningDays(legacy, '2026-08-22')).toBe(4)
    expect(() => learningDays(legacy, 'not-a-date')).toThrow(/日期无效/)
  })
})

describe('周目标次数配置(weeklyGoalSessions)', () => {
  it('按自定义阈值 3 次发奖,而非写死 5 次', () => {
    let state = { ...createProgress(), weeklyGoalSessions: 3 }
    state = applyCheckIn(state, '2026-08-24', 'recognized', 30)
    state = applyCheckIn(state, '2026-08-25', 'recognized', 30)
    expect(state.completedWeeklyGoals).toEqual([])
    state = applyCheckIn(state, '2026-08-26', 'recognized', 30)
    expect(state.completedWeeklyGoals).toEqual(['2026-08-24'])
    expect(state.expeditionStep).toBe(4) // 3 次每日各 +1,周目标达成再 +1
  })

  it('缺省(未注入配置)仍为每周 5 次', () => {
    let state = createProgress()
    for (const date of ['2026-08-24', '2026-08-25', '2026-08-26', '2026-08-27']) {
      state = applyCheckIn(state, date, 'recognized', 30)
    }
    expect(state.completedWeeklyGoals).toEqual([])
    state = applyCheckIn(state, '2026-08-28', 'recognized', 30)
    expect(state.completedWeeklyGoals).toEqual(['2026-08-24'])
  })
})
