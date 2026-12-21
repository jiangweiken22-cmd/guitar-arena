/**
 * P1 练习点评记录(2026-09-15,规格 §6.1/§6.2)纯函数层:
 * 媒体状态标签、老师/AI 状态、摘要与条目按规范化文本去重。
 * UI 组件只渲染这里的结果,不自造状态判断。
 */

import type { K3ReviewContent } from './k3/cloudReview'

export type VideoMediaState =
  | 'not-uploaded'
  | 'uploading'
  | 'available'
  | 'upload-failed'
  | 'expired'
  | 'missing'
  | 'unknown'

/* ── 规范化去重(§6.2):重复完整句/条目只出现一次;不删必要信息 ── */

/** 规范化:压缩空白、去收尾标点、统一大小写,用于「同一句」判断。 */
export function normalizeSentence(text: string): string {
  return text
    .replace(/\s+/g, '')
    .replace(/[。！？!?,.，、;；:：]+$/g, '')
    .toLowerCase()
}

/** 字符串数组按规范化文本去重,保序留首次出现。 */
export function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const item of items) {
    const key = normalizeSentence(item)
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

/** 点评条目(标题+详情)按规范化「标题‖详情」去重,保序留首次。 */
export function dedupeReviewEntries<T extends { title: string; detail: string }>(items: T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const item of items) {
    const key = `${normalizeSentence(item.title)}‖${normalizeSentence(item.detail)}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(item)
  }
  return out
}

/** 一份主点评:summary 与条目重复的整句从条目侧摘掉(summary 只出现一次)。 */
export function dedupeReview(review: K3ReviewContent): K3ReviewContent {
  const summaryKey = normalizeSentence(review.summary)
  const dropSummaryEcho = <T extends { title: string; detail: string }>(items: T[]) =>
    dedupeReviewEntries(items).filter((item) => normalizeSentence(item.title) !== summaryKey && normalizeSentence(item.detail) !== summaryKey)
  return { summary: review.summary, strengths: dropSummaryEcho(review.strengths), improvements: dropSummaryEcho(review.improvements) }
}

/* ── 媒体状态标签(§5.1/§6.1):七态精确展示,本机 Blob 独立叠加 ── */

export type MediaTag = {
  /** 卡片小标签 */
  text: string
  tone: 'ok' | 'warn' | 'muted'
  /** 可播放来源:null 表示不可播放 */
  playable: 'local' | 'cloud' | null
  /** 补充说明(如「云端已到期,本机仍可播放」) */
  note?: string
}

export function mediaTagFor(state: VideoMediaState | undefined, hasLocalBlob: boolean): MediaTag {
  if (hasLocalBlob) {
    const note = state === 'expired'
      ? '云端视频已到期，本机仍可播放'
      : state === 'missing'
        ? '云端文件暂时不可用，本机仍可播放'
        : undefined
    return { text: '视频可回放', tone: 'ok', playable: 'local', ...(note ? { note } : {}) }
  }
  switch (state) {
    case 'available':
      return { text: '视频可回放', tone: 'ok', playable: 'cloud' }
    case 'expired':
      return { text: '云端视频已到期', tone: 'muted', playable: null }
    case 'missing':
      return { text: '云端文件暂时不可用', tone: 'warn', playable: null }
    case 'upload-failed':
      return { text: '云端上传失败', tone: 'warn', playable: null }
    case 'uploading':
      return { text: '正在上传…', tone: 'muted', playable: null }
    case 'not-uploaded':
      return { text: '视频未上传', tone: 'muted', playable: null }
    case 'unknown':
    default:
      return { text: '本记录只保存了点评', tone: 'muted', playable: null }
  }
}

/* ── 老师状态三态(§6.1):不承诺未提交/未关联的记录会有老师点评 ── */

export function teacherStateOf(input: { teacherComment: string | null; submitted: boolean }): { text: string; tone: 'ok' | 'muted' } | null {
  if (input.teacherComment) return { text: '老师已点评', tone: 'ok' }
  if (input.submitted) return { text: '待老师点评', tone: 'muted' }
  return null
}

/** AI 状态:有结构化评语或旧摘要都算已点评。 */
export function aiStateOf(input: { aiReview: K3ReviewContent | null; aiComment: string | null }): { text: string; tone: 'ok' | 'muted' } {
  return input.aiReview || input.aiComment ? { text: 'AI 已点评', tone: 'ok' } : { text: 'AI 未点评', tone: 'muted' }
}

/** 卡片摘要(≤两行由 CSS line-clamp 保证):结构化评语总结优先,旧记录回退 aiComment。 */
export function reviewSummaryOf(input: { aiReview?: K3ReviewContent | null; aiComment?: string | null }): string | null {
  const summary = input.aiReview?.summary ?? input.aiComment ?? null
  return summary && summary.trim() ? summary.trim() : null
}
