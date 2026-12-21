import { describe, expect, it } from 'vitest'

import {
  PRACTICE_ADVENTURE_EVENTS,
  calculatePracticeProgress,
  isPracticeAdventureAssetForCharacter,
  practiceAdventureAssetManifest,
  practiceAdventureAssetKey,
  pickPracticeAdventureEvent,
} from './practiceAdventure'

describe('练习计时冒险事件', () => {
  it('至少提供 10 个稳定事件，并覆盖冒险、宝箱、怪兽和精灵', () => {
    expect(PRACTICE_ADVENTURE_EVENTS.length).toBeGreaterThanOrEqual(10)
    const text = PRACTICE_ADVENTURE_EVENTS.map((event) => `${event.id} ${event.title} ${event.prompt}`).join(' ')
    expect(text).toMatch(/冒险|森林|地图/)
    expect(text).toMatch(/宝箱|挖掘/)
    expect(text).toMatch(/怪兽/)
    expect(text).toMatch(/精灵/)
    expect(new Set(PRACTICE_ADVENTURE_EVENTS.map((event) => event.id)).size).toBe(PRACTICE_ADVENTURE_EVENTS.length)
    for (const event of PRACTICE_ADVENTURE_EVENTS) {
      expect(event.animationClass).toMatch(/^practice-adventure-/)
      expect(event.assetVariant.length).toBeGreaterThan(0)
      expect(event.progressStart).toBeGreaterThanOrEqual(0)
      expect(event.progressEnd).toBeGreaterThan(event.progressStart)
    }
  })

  it('同一 sessionId 与节点稳定返回同一个事件', () => {
    expect(pickPracticeAdventureEvent('session-a', 0)).toEqual(pickPracticeAdventureEvent('session-a', 0))
    expect(pickPracticeAdventureEvent('session-a', 4)).toEqual(pickPracticeAdventureEvent('session-a', 4))
  })

  it('相邻节点不会连续选中同一事件', () => {
    let previous: string | undefined
    for (let node = 0; node < 40; node += 1) {
      const event = pickPracticeAdventureEvent('session-repeat-check', node, previous)
      expect(event.id).not.toBe(previous)
      previous = event.id
    }
  })

  it('调用方不保存上一事件时，相邻节点也不会重复', () => {
    for (let seed = 0; seed < 100; seed += 1) {
      let previous: string | undefined
      for (let node = 0; node < 40; node += 1) {
        const event = pickPracticeAdventureEvent(`session-${seed}`, node)
        expect(event.id).not.toBe(previous)
        previous = event.id
      }
    }
  })

  it('显式排除上一事件时仍返回有效事件', () => {
    const first = pickPracticeAdventureEvent('session-b', 0)
    const next = pickPracticeAdventureEvent('session-b', 1, first.id)
    expect(next.id).not.toBe(first.id)
    expect(PRACTICE_ADVENTURE_EVENTS.some((event) => event.id === next.id)).toBe(true)
  })

  it('按今日目标计算 0–100 的进度与节点提示', () => {
    expect(calculatePracticeProgress(0, 0, 20)).toMatchObject({
      elapsedSeconds: 0,
      todaySeconds: 0,
      goalSeconds: 1200,
      percent: 0,
      reached: false,
      nodeIndex: 0,
    })
    const middle = calculatePracticeProgress(300, 600, 20)
    expect(middle.percent).toBe(50)
    expect(middle.reached).toBe(false)
    expect(middle.prompt.length).toBeGreaterThan(0)
    expect(middle.nodeIndex).toBeGreaterThanOrEqual(0)
    expect(middle.nodeIndex).toBeLessThan(PRACTICE_ADVENTURE_EVENTS.length)
    expect(calculatePracticeProgress(10, 1200, 20).reached).toBe(true)
  })

  it('目标和输入异常时仍返回诚实的边界值', () => {
    expect(calculatePracticeProgress(-5, -10, 0)).toMatchObject({
      elapsedSeconds: 0,
      todaySeconds: 0,
      goalSeconds: 60,
      percent: 0,
      reached: false,
    })
    expect(calculatePracticeProgress(99, 9999, 1).percent).toBe(100)
  })

  it('按角色稳定生成逻辑素材键，不把逻辑键当作图片 URL', () => {
    const event = PRACTICE_ADVENTURE_EVENTS[0]
    expect(practiceAdventureAssetKey('pangda', event)).toBe(`practice-adventure/pangda/${event.assetVariant}`)
    expect(practiceAdventureAssetKey('custom-abc', event)).toBe(`practice-adventure/custom-abc/${event.assetVariant}`)
    expect(practiceAdventureAssetKey('', event)).toBe(`practice-adventure/default/${event.assetVariant}`)
  })

  it('manifest 只生成角色隔离的任务标识，不声称存在可加载图片', () => {
    const custom = practiceAdventureAssetManifest('custom/role')
    const pangda = practiceAdventureAssetManifest('pangda')
    const entries = Object.values(custom)
    expect(Object.keys(custom)).toHaveLength(PRACTICE_ADVENTURE_EVENTS.length)
    expect(new Set(entries.map((entry) => entry.logicalKey)).size).toBe(PRACTICE_ADVENTURE_EVENTS.length)
    expect(entries.every((entry) => entry.characterId === 'custom-role')).toBe(true)
    expect(entries.every((entry) => entry.logicalKey.startsWith('practice-adventure/custom-role/'))).toBe(true)
    expect(entries.every((entry) => !('assetUrl' in entry))).toBe(true)
    expect(entries.every((entry) => !entry.logicalKey.startsWith('/'))).toBe(true)
    expect(entries.map((entry) => entry.logicalKey)).not.toEqual(Object.values(pangda).map((entry) => entry.logicalKey))
  })

  it('动作任务只接受同角色、当前已批准版本和当前世界或引导前置桶', () => {
    const event = PRACTICE_ADVENTURE_EVENTS[0]
    const base = { kind: 'avatar-reaction', variant: event.reactionVariant, characterId: 'custom-1', generationVersion: 'v2', status: 'succeeded', assetPath: 'u/reaction.webp' }
    expect(isPracticeAdventureAssetForCharacter({ ...base, worldId: 'world-v2' }, event, 'custom-1', 'world-v2', 'v2')).toBe(true)
    expect(isPracticeAdventureAssetForCharacter({ ...base, worldId: 'character-roster' }, event, 'custom-1', 'world-v2', 'v2')).toBe(true)
    expect(isPracticeAdventureAssetForCharacter({ ...base, generationVersion: 'v1', worldId: 'world-v2' }, event, 'custom-1', 'world-v2', 'v2')).toBe(false)
    expect(isPracticeAdventureAssetForCharacter({ ...base, worldId: 'old-world' }, event, 'custom-1')).toBe(false)
    expect(isPracticeAdventureAssetForCharacter({ ...base, worldId: 'world-v1' }, event, 'custom-1', 'world-v2')).toBe(false)
    expect(isPracticeAdventureAssetForCharacter({ ...base, worldId: 'world-v2' }, event, 'other', 'world-v2')).toBe(false)
    const wrongEvent = PRACTICE_ADVENTURE_EVENTS.find((item) => item.reactionVariant !== event.reactionVariant)!
    expect(isPracticeAdventureAssetForCharacter({ ...base, worldId: 'world-v2' }, wrongEvent, 'custom-1', 'world-v2')).toBe(false)
  })
})
