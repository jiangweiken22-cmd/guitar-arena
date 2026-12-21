import { describe, expect, it } from 'vitest'
import { buildPosterBrief, POSTER_DEFAULT_TITLE, POSTER_NO_SCORE_LABEL } from './posterSummary'

describe('P14 海报摘要 buildPosterBrief', () => {
  it('数据齐全:分钟 + 连续天数 + 最高分 + AI 简评都进评语', () => {
    const brief = buildPosterBrief({ todayMinutes: 25, streak: 6, bestScore: 92, aiSummary: '节奏很稳，继续加油' })
    expect(brief.title).toBe(POSTER_DEFAULT_TITLE)
    expect(brief.comment).toContain('今天练了 25 分钟吉他')
    expect(brief.comment).toContain('已经连续打卡 6 天')
    expect(brief.comment).toContain('今日最高分 92 分')
    expect(brief.comment).toContain('AI 简评：节奏很稳，继续加油')
    expect(brief.scoreLine).toBe('92 分')
    expect(brief.minutesLine).toBe('25 分钟')
  })

  it('稀疏数据:只有连续天数时评语不含分数与分钟', () => {
    const brief = buildPosterBrief({ todayMinutes: null, streak: 3, bestScore: null, aiSummary: null })
    expect(brief.comment).toBe('已经连续打卡 3 天。')
    expect(brief.comment).not.toContain('分')
    expect(brief.scoreLine).toBe(POSTER_NO_SCORE_LABEL)
    expect(brief.minutesLine).toBe('暂无记录')
  })

  it('空数据:温和兜底文案,不编造分数', () => {
    const brief = buildPosterBrief({ todayMinutes: 0, streak: 0, bestScore: null, aiSummary: null })
    expect(brief.comment).toBe('今天完成了一次练习打卡。')
    expect(brief.scoreLine).toBe(POSTER_NO_SCORE_LABEL)
    expect(brief.minutesLine).toBe('0 分钟')
  })

  it('连续 1 天不写「连续打卡」', () => {
    const brief = buildPosterBrief({ todayMinutes: 10, streak: 1, bestScore: null, aiSummary: null })
    expect(brief.comment).toBe('今天练了 10 分钟吉他。')
    expect(brief.comment).not.toContain('连续')
  })

  it('超长 AI 简评截断引用,整体不超 500 字服务端上限', () => {
    const brief = buildPosterBrief({ todayMinutes: 30, streak: 2, bestScore: 88, aiSummary: '好'.repeat(600) })
    expect(brief.comment.length).toBeLessThanOrEqual(500)
    expect(brief.comment).toContain('…')
  })

  it('分数越界收敛到 0-100', () => {
    expect(buildPosterBrief({ todayMinutes: null, streak: 0, bestScore: 130, aiSummary: null }).scoreLine).toBe('100 分')
    expect(buildPosterBrief({ todayMinutes: null, streak: 0, bestScore: -5, aiSummary: null }).scoreLine).toBe('0 分')
  })
})
