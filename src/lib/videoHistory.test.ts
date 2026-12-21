import { describe, expect, it } from 'vitest'
import {
  aiStateOf,
  dedupeReview,
  dedupeStrings,
  mediaTagFor,
  normalizeSentence,
  reviewSummaryOf,
  teacherStateOf,
} from './videoHistory'

describe('P1 规范化去重', () => {
  it('规范化:压缩空白、去收尾标点、忽略大小写', () => {
    expect(normalizeSentence(' 节奏很稳。 ')).toBe('节奏很稳')
    expect(normalizeSentence('节奏很稳！')).toBe(normalizeSentence('节奏很稳。'))
    expect(normalizeSentence('Good Job!')).toBe(normalizeSentence('good job'))
  })

  it('重复完整句只留首次,空句丢弃,顺序不变', () => {
    expect(dedupeStrings(['节奏很稳。', '左手靠近品丝', '节奏很稳！', '', '左手靠近品丝。']))
      .toEqual(['节奏很稳。', '左手靠近品丝'])
  })

  it('主点评:summary 与条目整句重复时条目侧摘掉,不删不同内容', () => {
    const review = dedupeReview({
      summary: '这一遍弹得很投入',
      strengths: [
        { title: '这一遍弹得很投入。', detail: '重复句应被摘掉' },
        { title: '节奏很稳', detail: '全程没有抢拍。' },
        { title: '节奏很稳', detail: '全程没有抢拍。' },
      ],
      improvements: [{ title: '左手靠近品丝', detail: '声音会更亮。' }],
    })
    expect(review.summary).toBe('这一遍弹得很投入')
    expect(review.strengths).toEqual([{ title: '节奏很稳', detail: '全程没有抢拍。' }])
    expect(review.improvements).toHaveLength(1)
  })
})

describe('P1 媒体状态七态标签', () => {
  it('本机有 Blob:永远可播放;云端过期/丢失只加补充说明', () => {
    expect(mediaTagFor('expired', true)).toEqual({ text: '视频可回放', tone: 'ok', playable: 'local', note: '云端视频已到期，本机仍可播放' })
    expect(mediaTagFor('missing', true).note).toBe('云端文件暂时不可用，本机仍可播放')
    expect(mediaTagFor('available', true).note).toBeUndefined()
    expect(mediaTagFor(undefined, true).playable).toBe('local')
  })

  it('无本机 Blob:available 云端可播;expired/missing/unknown 各不相同', () => {
    expect(mediaTagFor('available', false)).toEqual({ text: '视频可回放', tone: 'ok', playable: 'cloud' })
    expect(mediaTagFor('expired', false)).toEqual({ text: '云端视频已到期', tone: 'muted', playable: null })
    expect(mediaTagFor('missing', false).text).toBe('云端文件暂时不可用')
    expect(mediaTagFor('unknown', false).text).toBe('本记录只保存了点评')
    expect(mediaTagFor('upload-failed', false).text).toBe('云端上传失败')
    expect(mediaTagFor(undefined, false).text).toBe('本记录只保存了点评')
  })
})

describe('P1 老师/AI 状态', () => {
  it('老师三态:已点评 / 待点评 / 未提交不承诺', () => {
    expect(teacherStateOf({ teacherComment: '有进步', submitted: true })?.text).toBe('老师已点评')
    expect(teacherStateOf({ teacherComment: null, submitted: true })?.text).toBe('待老师点评')
    expect(teacherStateOf({ teacherComment: null, submitted: false })).toBeNull()
  })

  it('AI 状态:结构化评语或旧摘要都算已点评', () => {
    expect(aiStateOf({ aiReview: null, aiComment: '旧摘要' }).text).toBe('AI 已点评')
    expect(aiStateOf({ aiReview: null, aiComment: null }).text).toBe('AI 未点评')
  })

  it('摘要:结构化总结优先,旧记录回退 aiComment', () => {
    expect(reviewSummaryOf({ aiReview: { summary: '总结', strengths: [], improvements: [] }, aiComment: '旧' })).toBe('总结')
    expect(reviewSummaryOf({ aiReview: null, aiComment: '旧摘要' })).toBe('旧摘要')
    expect(reviewSummaryOf({ aiReview: null, aiComment: '  ' })).toBeNull()
  })
})
