/**
 * P14 海报「今日练习摘要」派生(纯函数,不碰 idb/网络)。
 * 数据来源由调用方组装:今日分钟(sessions 记录 + 未保存计时)、连续天数(progress.streak)、
 * 今日最高 AI 分与简评(视频点评写入的 daily-best 记录)。所有文案诚实来自输入,
 * 没有数据就明说「暂无」,不编造分数与评价。
 */

export type PosterBriefInput = {
  /** 今日已练分钟;null 表示读不到记录(按 0 展示但不写进评语)。 */
  todayMinutes: number | null
  /** 连续打卡天数(progress.streak)。 */
  streak: number
  /** 今日视频 AI 最高分;无则 null。 */
  bestScore: number | null
  /** 今日最好的那次 AI 简评;无则 null。 */
  aiSummary: string | null
}

export type PosterBrief = {
  /** 海报标题默认值(用户可改,服务端上限 60 字)。 */
  title: string
  /** 海报评语摘要默认值(用户可改,服务端上限 500 字)。 */
  comment: string
  /** 摘要卡评分区文案:有分显示分数,无分诚实说明。 */
  scoreLine: string
  /** 摘要卡分钟区文案。 */
  minutesLine: string
}

export const POSTER_DEFAULT_TITLE = '今日吉他练习'
/** 无 AI 评分时的诚实口径(与旧海报页「待补充」一致,多处既有测试依赖这句)。 */
export const POSTER_NO_SCORE_LABEL = '计时自记录，未自动评分'
/** 评语摘要里 AI 简评的最大引用长度,给分钟/连续/分数前缀留出余量(服务端上限 500)。 */
const AI_SUMMARY_QUOTE_LIMIT = 120

export function buildPosterBrief(input: PosterBriefInput): PosterBrief {
  const minutes = input.todayMinutes !== null && Number.isFinite(input.todayMinutes)
    ? Math.max(0, Math.round(input.todayMinutes))
    : null
  const streak = Number.isFinite(input.streak) ? Math.max(0, Math.round(input.streak)) : 0
  const score = input.bestScore !== null && Number.isFinite(input.bestScore)
    ? Math.min(100, Math.max(0, Math.round(input.bestScore)))
    : null
  const aiSummary = input.aiSummary?.trim() ?? ''

  const facts: string[] = []
  if (minutes !== null && minutes > 0) facts.push(`今天练了 ${minutes} 分钟吉他`)
  else if (minutes === 0) facts.push('今天完成了一次练习打卡')
  if (streak >= 2) facts.push(`已经连续打卡 ${streak} 天`)
  if (score !== null) facts.push(`今日最高分 ${score} 分`)

  let comment = facts.length > 0 ? `${facts.join('，')}。` : '认真练了一会儿吉他，继续加油！'
  if (aiSummary) {
    const quote = aiSummary.length > AI_SUMMARY_QUOTE_LIMIT ? `${aiSummary.slice(0, AI_SUMMARY_QUOTE_LIMIT)}…` : aiSummary
    comment = `${comment}AI 简评：${quote}`
  }

  return {
    title: POSTER_DEFAULT_TITLE,
    comment,
    scoreLine: score !== null ? `${score} 分` : POSTER_NO_SCORE_LABEL,
    minutesLine: minutes !== null ? `${minutes} 分钟` : '暂无记录',
  }
}
