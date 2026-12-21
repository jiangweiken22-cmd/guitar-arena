import { describe, expect, it } from 'vitest'
import { applyCheckIn, createProgress } from './progress'
import { allocateStatPoint } from './stats'
import { musicPower, musicPowerBreakdown, POWER_WEIGHTS } from './power'

describe('POWER_WEIGHTS', () => {
  it('keeps the simple transparent weights', () => {
    expect(POWER_WEIGHTS).toEqual({ statPoint: 10, skillLit: 20, skillUpgrade: 15 })
  })
})

describe('musicPowerBreakdown', () => {
  it('is zero for a fresh archive with honest empty details', () => {
    const breakdown = musicPowerBreakdown(createProgress())
    expect(breakdown.total).toBe(0)
    expect(breakdown.statPoints).toBe(0)
    expect(breakdown.statContribution).toBe(0)
    expect(breakdown.litSkills).toBe(0)
    expect(breakdown.litContribution).toBe(0)
    expect(breakdown.upgrades).toBe(0)
    expect(breakdown.upgradeContribution).toBe(0)
    expect(breakdown.statDetails).toHaveLength(4)
    expect(breakdown.skillDetails.every((detail) => detail.contribution === 0)).toBe(true)
  })

  it('counts each allocated stat point with the stat weight', () => {
    let state = createProgress()
    for (const date of ['2026-08-18', '2026-08-19', '2026-08-20']) {
      state = applyCheckIn(state, date, 'recognized', 30)
    }
    state = allocateStatPoint(state, 'intonation')
    state = allocateStatPoint(state, 'intonation')
    state = allocateStatPoint(state, 'courage')

    const breakdown = musicPowerBreakdown(state)
    expect(breakdown.statPoints).toBe(3)
    expect(breakdown.statContribution).toBe(30)
    expect(breakdown.total).toBe(30)
    expect(breakdown.statDetails.find((detail) => detail.id === 'intonation')).toEqual({ id: 'intonation', name: '音准耳朵', points: 2, contribution: 20 })
    expect(breakdown.statDetails.find((detail) => detail.id === 'courage')?.contribution).toBe(10)
    expect(breakdown.statDetails.find((detail) => detail.id === 'rhythm')?.contribution).toBe(0)
  })

  it('counts lit skills and each upgrade level separately', () => {
    const state = {
      ...createProgress(),
      passedScoreKeysByTechnique: {
        'single-note': ['score-a', 'score-b', 'score-c'], // LV3：点亮 20 + 升级 2×15
        'down-strum': ['score-a'] // LV1：点亮 20
      }
    }
    const breakdown = musicPowerBreakdown(state)
    expect(breakdown.litSkills).toBe(2)
    expect(breakdown.litContribution).toBe(40)
    expect(breakdown.upgrades).toBe(2)
    expect(breakdown.upgradeContribution).toBe(30)
    expect(breakdown.total).toBe(70)

    const singleNote = breakdown.skillDetails.find((detail) => detail.id === 'single-note')
    expect(singleNote).toMatchObject({ level: 3, lit: true, contribution: 50 })
    expect(breakdown.skillDetails.find((detail) => detail.id === 'down-strum')).toMatchObject({ level: 1, lit: true, contribution: 20 })
  })

  it('treats crafted combo skills as lit without phantom upgrade levels', () => {
    const state = {
      ...createProgress(),
      craftedTechniqueIds: ['melody-flow' as const]
    }
    const breakdown = musicPowerBreakdown(state)
    const melody = breakdown.skillDetails.find((detail) => detail.id === 'melody-flow')
    expect(melody).toMatchObject({ level: 0, crafted: true, lit: true, contribution: 20 })
    expect(breakdown.total).toBe(20)
    expect(breakdown.upgrades).toBe(0)
  })

  it('combines stats, lit skills and upgrades into one integer total', () => {
    let state = applyCheckIn(createProgress(), '2026-08-18', 'recognized', 30)
    state = allocateStatPoint(state, 'rhythm') // 10
    const withSkills = {
      ...state,
      passedScoreKeysByTechnique: {
        'single-note': ['a', 'b'], // LV2：20 + 15
        'string-change': ['a'] // LV1：20
      }
    }
    const breakdown = musicPowerBreakdown(withSkills)
    expect(breakdown.total).toBe(10 + 20 + 15 + 20)
    expect(musicPower(withSkills)).toBe(breakdown.total)
    expect(Number.isInteger(breakdown.total)).toBe(true)
  })

  it('counts confirmed skill ids once without inventing legacy upgrade levels', () => {
    const progress = createProgress()
    const original = structuredClone(progress)
    const breakdown = musicPowerBreakdown(progress, ['chord', 'chord', 'single-note'])

    expect(breakdown.total).toBe(40)
    expect(breakdown.litSkills).toBe(2)
    expect(breakdown.upgrades).toBe(0)
    expect(breakdown.skillDetails.find((detail) => detail.id === 'chord')).toMatchObject({ level: 0, crafted: false, confirmed: true, legacyLit: false, lit: true, contribution: 20 })
    expect(musicPower(progress, ['chord'])).toBe(20)
    expect(progress).toEqual(original)
  })

  it('merges confirmed skills with legacy levels and crafted skills without double counting', () => {
    const progress = {
      ...createProgress(),
      passedScoreKeysByTechnique: { 'single-note': ['a', 'b'] },
      craftedTechniqueIds: ['melody-flow' as const],
    }
    const breakdown = musicPowerBreakdown(progress, ['single-note', 'melody-flow', 'chord'])

    expect(breakdown.total).toBe(75)
    expect(breakdown.litSkills).toBe(3)
    expect(breakdown.litContribution).toBe(60)
    expect(breakdown.upgrades).toBe(1)
    expect(breakdown.upgradeContribution).toBe(15)
    expect(breakdown.skillDetails.find((detail) => detail.id === 'single-note')).toMatchObject({ level: 2, confirmed: true, legacyLit: true, contribution: 35 })
    expect(breakdown.skillDetails.find((detail) => detail.id === 'melody-flow')).toMatchObject({ level: 0, crafted: true, confirmed: true, legacyLit: true, contribution: 20 })
  })

  it('does not count unallocated points or timer-only check-ins as power', () => {
    const timer = applyCheckIn(createProgress(), '2026-10-28', 'manual', 30)
    const recognized = applyCheckIn(createProgress(), '2026-10-28', 'recognized', 30)
    expect(musicPowerBreakdown(timer).total).toBe(0)
    expect(musicPowerBreakdown(recognized).total).toBe(0)
  })

  it('caps skill levels at LV3 even with extra recorded scores', () => {
    const state = {
      ...createProgress(),
      passedScoreKeysByTechnique: { 'single-note': ['a', 'b', 'c', 'd', 'e'] }
    }
    const breakdown = musicPowerBreakdown(state)
    expect(breakdown.skillDetails.find((detail) => detail.id === 'single-note')?.level).toBe(3)
    expect(breakdown.upgrades).toBe(2)
    expect(breakdown.total).toBe(50)
  })
})
