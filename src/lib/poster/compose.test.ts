import { describe, expect, it } from 'vitest'
import {
  buildPosterLayout,
  buildPosterThemeTag,
  clampPosterComment,
  POSTER_CANVAS,
  wrapPosterLines,
  posterPngFileName,
} from './compose'

/** 等宽假测量:每字符 10px。 */
const fakeMeasure = (text: string) => text.length * 10

describe('P14 海报合成纯函数', () => {
  it('布局:竖版 3:4(900×1200),相框居中,评语面板在底部且不越界', () => {
    const layout = buildPosterLayout()
    expect(POSTER_CANVAS.width / POSTER_CANVAS.height).toBeCloseTo(3 / 4)
    expect(layout.photoFrame.x + layout.photoFrame.width / 2).toBe(POSTER_CANVAS.width / 2)
    expect(layout.photoFrame.y + layout.photoFrame.height).toBeLessThan(layout.commentPanel.y)
    expect(layout.commentPanel.y + layout.commentPanel.height).toBeLessThanOrEqual(POSTER_CANVAS.height)
    expect(layout.commentPanel.x).toBeGreaterThanOrEqual(0)
    expect(layout.commentPanel.x + layout.commentPanel.width).toBeLessThanOrEqual(POSTER_CANVAS.width)
    /* 标题/标签在相框上方 */
    expect(layout.titleAnchor.y + layout.titleAnchor.height).toBeLessThan(layout.photoFrame.y)
    expect(layout.themeTagAnchor.y + layout.themeTagAnchor.height).toBeLessThan(layout.photoFrame.y)
    /* 评语正文区在面板内 */
    expect(layout.commentText.y).toBeGreaterThan(layout.commentPanel.y)
    expect(layout.commentText.x + layout.commentText.maxWidth).toBeLessThanOrEqual(layout.commentPanel.x + layout.commentPanel.width)
  })

  it('主题标签:已知主题加书名号,空主题为自由主题', () => {
    expect(buildPosterThemeTag('彩色小马幻想')).toBe('《彩色小马幻想》主题')
    expect(buildPosterThemeTag('本周小演出 · 坚持的一周')).toBe('《本周小演出 · 坚持的一周》主题')
    expect(buildPosterThemeTag('  ')).toBe('自由主题')
  })

  it('换行:按宽度贪心换行', () => {
    const lines = wrapPosterLines(fakeMeasure, '一二三四五六七八九十', 50, 3)
    expect(lines).toEqual(['一二三四五', '六七八九十'])
  })

  it('换行:超行数截断并省略号收尾', () => {
    const lines = wrapPosterLines(fakeMeasure, '一二三四五六七八九十甲乙丙丁戊己庚辛', 50, 2)
    expect(lines).toHaveLength(2)
    expect(lines[1].endsWith('…')).toBe(true)
    expect(fakeMeasure(lines[1])).toBeLessThanOrEqual(50)
  })

  it('换行:手动换行符分段', () => {
    expect(wrapPosterLines(fakeMeasure, '第一行\n第二行', 100, 3)).toEqual(['第一行', '第二行'])
  })

  it('评语收敛:超 140 字截断加省略号', () => {
    const long = '长'.repeat(200)
    const clamped = clampPosterComment(long)
    expect(clamped.length).toBe(140)
    expect(clamped.endsWith('…')).toBe(true)
    expect(clampPosterComment('  短评  ')).toBe('短评')
  })

  it('下载文件名带日期', () => {
    expect(posterPngFileName('2026-09-07')).toBe('练习海报-2026-09-07.png')
  })
})
