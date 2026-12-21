import { describe, expect, it } from 'vitest'

import { createProgress, mapServerCheckInSource, mergeServerProgress, type Progress } from './progress'

const localWith = (patch: Partial<Progress>): Progress => ({ ...createProgress(), ...patch })

describe('P2 mergeServerProgress（服务端权威 + 本地缓存合并）', () => {
  it('服务端积分覆盖本地缓存值', () => {
    const merged = mergeServerProgress(localWith({ points: 5 }), { points: 130, checkIns: [] }, '2026-09-14')
    expect(merged.points).toBe(130)
  })

  it('打卡按日期取并集：服务端来源优先，本地独有的待同步日期保留', () => {
    const local = localWith({
      checkIns: [
        { date: '2026-09-12', source: 'manual' },
        { date: '2026-09-13', source: 'manual' }, // 本地待同步
      ],
    })
    const merged = mergeServerProgress(local, {
      points: 60,
      checkIns: [
        { date: '2026-09-12', source: 'recognized' }, // 服务端权威来源覆盖本地
        { date: '2026-09-11', source: 'timer' },
      ],
    }, '2026-09-14')
    expect(merged.checkIns).toEqual([
      { date: '2026-09-11', source: 'manual' }, // timer 映射为 manual
      { date: '2026-09-12', source: 'recognized' },
      { date: '2026-09-13', source: 'manual' },
    ])
  })

  it('streak/weeklyDays 由合并后的打卡重算', () => {
    const merged = mergeServerProgress(localWith({}), {
      points: 60,
      checkIns: [
        { date: '2026-09-08', source: 'timer' },
        { date: '2026-09-09', source: 'timer' },
        { date: '2026-09-10', source: 'timer' },
      ],
    }, '2026-09-10')
    expect(merged.streak).toBe(3)
    expect(merged.weeklyDays).toBe(3)
  })

  it('最新打卡距今超过一天时 streak 归零（与 refreshProgress 口径一致）', () => {
    const merged = mergeServerProgress(localWith({}), {
      points: 40,
      checkIns: [
        { date: '2026-09-10', source: 'timer' },
        { date: '2026-09-11', source: 'timer' },
      ],
    }, '2026-09-14')
    expect(merged.streak).toBe(0)
  })

  it('服务端打卡隐含的里程碑并入 awardedMilestones，防止后续本地重复发奖', () => {
    const merged = mergeServerProgress(localWith({ awardedMilestones: [] }), {
      points: 70,
      checkIns: [
        { date: '2026-09-12', source: 'timer' },
        { date: '2026-09-13', source: 'timer' },
        { date: '2026-09-14', source: 'timer' }, // 连续 3 天 → 里程碑 3 已发放
      ],
    }, '2026-09-14')
    expect(merged.awardedMilestones).toContain(3)
  })

  it('非法日期的服务端行被跳过，不污染本地状态', () => {
    const merged = mergeServerProgress(localWith({}), {
      points: 0,
      checkIns: [{ date: 'not-a-date', source: 'timer' }, { date: '2026-09-14', source: 'timer' }],
    }, '2026-09-14')
    expect(merged.checkIns).toEqual([{ date: '2026-09-14', source: 'manual' }])
  })

  it('库存/技能/pieceSeconds 等本地字段原样保留', () => {
    const local = localWith({
      inventory: ['skin-sun'],
      pieceSeconds: { 'key-a': 120 },
      evaluatedScoreKeys: ['key-a'],
    })
    const merged = mergeServerProgress(local, { points: 10, checkIns: [] }, '2026-09-14')
    expect(merged.inventory).toEqual(['skin-sun'])
    expect(merged.pieceSeconds).toEqual({ 'key-a': 120 })
    expect(merged.evaluatedScoreKeys).toEqual(['key-a'])
  })

  it('P2b 库存合并:服务端管理道具以 /inventory 为准,本地独有道具保留并入', () => {
    const local = localWith({
      inventory: ['skin-sun', 'avatar-fox', 'frame-dawn', 'easter-star-7', 'medal-b'],
    })
    const merged = mergeServerProgress(local, {
      points: 10,
      checkIns: [],
      inventoryItemIds: ['skin-moon', 'medal-d'],
    }, '2026-09-14')
    // 服务端管理类:skin-sun 不在服务端库存里 → 移除;skin-moon/medal-d 并入
    expect(merged.inventory).toContain('skin-moon')
    expect(merged.inventory).toContain('medal-d')
    expect(merged.inventory).not.toContain('skin-sun')
    expect(merged.inventory).not.toContain('medal-b') // 奖章同样以服务端为准
    // 本地独有:形象凭证/探险彩蛋保留；云端合成边框需服务端凭证。
    expect(merged.inventory).toContain('avatar-fox')
    expect(merged.inventory).not.toContain('frame-dawn')
    expect(merged.inventory).toContain('easter-star-7')
  })
})

describe('mapServerCheckInSource', () => {
  it('保留 recognized/makeup，其余来源归 manual', () => {
    expect(mapServerCheckInSource('recognized')).toBe('recognized')
    expect(mapServerCheckInSource('makeup')).toBe('makeup')
    expect(mapServerCheckInSource('timer')).toBe('manual')
    expect(mapServerCheckInSource('manual')).toBe('manual')
    expect(mapServerCheckInSource(undefined)).toBe('manual')
  })
})
