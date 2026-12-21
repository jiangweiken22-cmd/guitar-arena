import { describe, expect, it } from 'vitest'

import {
  bestWeekMinutes,
  buildChapterScript,
  daySecondsMap,
  daysSinceLastPractice,
  monthBestDayMinutes,
  newlyUnlockedChapter,
  nextChapterProgress,
  personalBests,
  pieceFamiliarDays,
  piecePracticeCount,
  skillGrowthCount,
  unlockedChapterCount,
  weekSeconds,
  type PracticeSessionLite,
} from './engagement'
import { createProgress, type Progress } from './progress'

/* P13 坚持体验聚合/章节/个人最佳纯逻辑测试。 */

const session = (id: string, date: string, seconds: number, scoreKey = 'song-a', sessionId?: string): PracticeSessionLite =>
  ({ id, date, seconds, scoreKey, sessionId })

describe('练习时长聚合', () => {
  it('按日聚合:跨午夜拆段共享 sessionId 不双计', () => {
    const byDay = daySecondsMap([
      session('r1', '2026-10-05', 300, 'song-a', 's1'),
      session('r2', '2026-10-06', 120, 'song-a', 's1'), // 同一会话的另一段,不同日期,各算各的
      session('r3', '2026-10-06', 120, 'song-a', 's1'), // 重放同一段,去重
    ])
    expect(byDay.get('2026-10-05')).toBe(300)
    expect(byDay.get('2026-10-06')).toBe(120)
  })

  it('本周分钟:周一起算,跨周不计入', () => {
    const byDay = daySecondsMap([
      session('a', '2026-10-05', 600), // 周一
      session('b', '2026-10-07', 300), // 周三
      session('c', '2026-10-04', 900), // 上周日
    ])
    expect(weekSeconds(byDay, '2026-10-08')).toBe(900)
  })

  it('本月个人最佳:取月内单日最高分钟;无记录为 null', () => {
    const byDay = daySecondsMap([
      session('a', '2026-10-02', 600),
      session('b', '2026-10-09', 1500),
      session('c', '2026-09-28', 3000),
    ])
    expect(monthBestDayMinutes(byDay, '2026-10-08')).toEqual({ date: '2026-10-09', minutes: 25 })
    expect(monthBestDayMinutes(daySecondsMap([]), '2026-10-08')).toBeNull()
  })

  it('单周最高分钟:取历史各周之和的最大值', () => {
    const byDay = daySecondsMap([
      session('a', '2026-09-29', 600),
      session('b', '2026-09-30', 600), // 第一周共 20 分钟
      session('c', '2026-10-06', 1800), // 第二周 30 分钟
    ])
    expect(bestWeekMinutes(byDay)).toBe(30)
    expect(bestWeekMinutes(daySecondsMap([]))).toBeNull()
  })
})

describe('章节解锁计数', () => {
  it('每 7 次打卡解锁一章', () => {
    expect(unlockedChapterCount(0)).toBe(0)
    expect(unlockedChapterCount(6)).toBe(0)
    expect(unlockedChapterCount(7)).toBe(1)
    expect(unlockedChapterCount(14)).toBe(2)
    expect(unlockedChapterCount(20)).toBe(2)
    expect(unlockedChapterCount(21)).toBe(3)
  })

  it('下一章进度:remaining 为还需打卡次数', () => {
    expect(nextChapterProgress(0)).toEqual({ unlocked: 0, nextAt: 7, remaining: 7 })
    expect(nextChapterProgress(7)).toEqual({ unlocked: 1, nextAt: 14, remaining: 7 })
    expect(nextChapterProgress(13)).toEqual({ unlocked: 1, nextAt: 14, remaining: 1 })
  })

  it('新解锁章节只在跨过 7 的倍数时触发', () => {
    expect(newlyUnlockedChapter(6, 7)).toBe(1)
    expect(newlyUnlockedChapter(7, 8)).toBeNull()
    expect(newlyUnlockedChapter(13, 14)).toBe(2)
    expect(newlyUnlockedChapter(14, 14)).toBeNull()
  })
})

describe('章节台词生成', () => {
  it('生成 2-4 句短对话:围绕用户主角,说话人来自故事包', () => {
    const script = buildChapterScript(1, { protagonistName: '一一女王', checkInCount: 7, storyPackId: 'magic-queen' })
    expect(script.length).toBeGreaterThanOrEqual(2)
    expect(script.length).toBeLessThanOrEqual(4)
    for (const line of script) {
      expect(line.speaker.name.length).toBeGreaterThan(0)
      expect(line.text).toContain('一一女王')
      expect(line.text).not.toContain('{P}')
    }
  })

  it('模板按章序轮换,占位符全部替换', () => {
    const chapter2 = buildChapterScript(2, { protagonistName: '小弦', checkInCount: 14, storyPackId: 'forest-friends' })
    expect(chapter2.some((line) => line.text.includes('第 2 章'))).toBe(true)
    for (const line of chapter2) expect(line.text).not.toMatch(/[{][PCNM][}]/)
    // 未知故事包回退到通用伙伴(森林组合),不借用别人故事的角色
    const fallback = buildChapterScript(3, { protagonistName: '小弦', checkInCount: 21, storyPackId: 'no-such-pack' })
    for (const line of fallback) expect(['星尾小狐狸', '小恐龙']).toContain(line.speaker.name)
  })
})

describe('个人最佳', () => {
  it('本曲最快熟悉时间:首次练习到首次练满目标的天数(同日为 1)', () => {
    const sessions = [
      session('a', '2026-10-01', 300, 'song-x'),
      session('b', '2026-10-03', 1500, 'song-x'),
      session('c', '2026-10-05', 1800, 'song-x'),
    ]
    expect(pieceFamiliarDays(sessions, 'song-x', 31)).toBeNull() // 从未练满 31 分钟
    expect(pieceFamiliarDays(sessions, 'song-x', 25)).toBe(3) // 10-01 → 10-03 练满 25 分钟
    expect(pieceFamiliarDays([session('d', '2026-10-01', 1500, 'song-y')], 'song-y', 20)).toBe(1)
    expect(pieceFamiliarDays(sessions, undefined, 20)).toBeNull()
    expect(pieceFamiliarDays([], 'song-x', 20)).toBeNull()
  })

  it('本曲练习次数:按会话去重,跨午夜拆段算一次', () => {
    const sessions = [
      session('a', '2026-10-01', 600, 'song-x', 's1'),
      session('b', '2026-10-02', 300, 'song-x', 's1'), // 同一会话拆段
      session('c', '2026-10-03', 600, 'song-x', 's2'),
      session('d', '2026-10-03', 600, 'song-z', 's3'),
    ]
    expect(piecePracticeCount(sessions, 'song-x')).toBe(2)
    expect(piecePracticeCount(sessions, 'song-z')).toBe(1)
    expect(piecePracticeCount(sessions, undefined)).toBe(0)
  })

  it('技能成长数量:只数有达标记录的技能(练习中+已掌握)', () => {
    const progress = createProgress()
    expect(skillGrowthCount(progress)).toBe(0)
    const grown = {
      ...progress,
      passedScoreKeysByTechnique: { 'single-note': ['a', 'b'], 'open-chord': ['c'] } as Progress['passedScoreKeysByTechnique'],
    }
    expect(skillGrowthCount(grown)).toBe(2)
  })

  it('personalBests 汇总:缺数据字段诚实为 null', () => {
    const progress = createProgress()
    progress.checkIns = [
      { date: '2026-10-01', source: 'recognized' },
      { date: '2026-10-02', source: 'recognized' },
      { date: '2026-10-03', source: 'recognized' },
    ]
    const bests = personalBests({ progress, sessions: [], goalMinutes: 20 })
    expect(bests.longestStreakDays).toBe(3)
    expect(bests.bestWeekMinutes).toBeNull()
    expect(bests.pieceFamiliarDays).toBeNull()
    expect(bests.piecePracticeCount).toBe(0)
    expect(bests.skillGrowthCount).toBe(0)
  })
})

describe('回归判定', () => {
  it('≥3 天未练返回间隔天数;今天/昨天练过返回 0/1;从未打卡返回 null', () => {
    const list = [{ date: '2026-10-05', source: 'recognized' as const }]
    expect(daysSinceLastPractice(list, '2026-10-08')).toBe(3)
    expect(daysSinceLastPractice(list, '2026-10-05')).toBe(0)
    expect(daysSinceLastPractice(list, '2026-10-06')).toBe(1)
    expect(daysSinceLastPractice([], '2026-10-08')).toBeNull()
  })
})
