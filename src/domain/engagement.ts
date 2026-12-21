/**
 * P13 坚持体验域逻辑（纯函数）：
 * - 练习时长聚合：本周分钟、本月单日最佳、历史单周最高（数据来自本地 sessions 记录，
 *   与 /practice-sessions 同一来源口径，不发明新服务端端点）；
 * - 章节故事：每 7 次打卡解锁一章，台词为预写模板（PACK_SPEAKERS 角色与语气），不接 AI；
 * - 个人最佳：最长连续、单周最高、本曲最快熟悉、本曲练习次数、技能成长数量；
 * - 回归判定：≥3 天未练时首页显示「欢迎回来」。
 * 所有文案口径都是鼓励式：不惩罚、不清空任何成长数据。
 */

import { resolveGuideSpeaker, type EggSpeaker, type GuideRole } from './encouragements'
import { longestStreakWithShield, type CheckIn, type Progress } from './progress'

/* 练习会话记录的最小读取口径（App 从 sessions store 取全量后传入）。 */
export type PracticeSessionLite = {
  id: string
  sessionId?: string
  date?: string
  seconds?: number
  scoreKey?: string
}

function toUtcDay(date: string): number {
  return new Date(`${date}T12:00:00Z`).getTime()
}

function isValidDateLabel(date: string | undefined): date is string {
  return Boolean(date && /^\d{4}-\d{2}-\d{2}$/.test(date) && !Number.isNaN(toUtcDay(date)))
}

function weekStartOf(date: string): string {
  const value = new Date(`${date}T12:00:00Z`)
  const day = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() - day + 1)
  return value.toISOString().slice(0, 10)
}

export function dateDistanceDays(from: string, to: string): number {
  return Math.round((toUtcDay(to) - toUtcDay(from)) / 86_400_000)
}

/**
 * 按日聚合练习秒数：同一计时会话跨午夜拆出的多段共享 sessionId，
 * 按 sessionId:date 去重兜底（与 App 首页今日时长同一口径，双写/重放不双计）。
 */
export function daySecondsMap(sessions: PracticeSessionLite[]): Map<string, number> {
  const seen = new Set<string>()
  const byDay = new Map<string, number>()
  for (const record of sessions) {
    if (!isValidDateLabel(record.date) || typeof record.seconds !== 'number' || record.seconds <= 0) continue
    const key = record.sessionId ? `${record.sessionId}:${record.date}` : record.id
    if (seen.has(key)) continue
    seen.add(key)
    byDay.set(record.date, (byDay.get(record.date) ?? 0) + record.seconds)
  }
  return byDay
}

/** 本周（周一起）练习秒数。 */
export function weekSeconds(byDay: Map<string, number>, today: string): number {
  const week = weekStartOf(today)
  let sum = 0
  for (const [date, seconds] of byDay) {
    if (weekStartOf(date) === week) sum += seconds
  }
  return sum
}

/** 本月个人最佳：月内单日最高分钟（没有练习记录时诚实返回 null）。 */
export function monthBestDayMinutes(byDay: Map<string, number>, today: string): { date: string; minutes: number } | null {
  const month = today.slice(0, 7)
  let best: { date: string; minutes: number } | null = null
  for (const [date, seconds] of byDay) {
    if (!date.startsWith(month)) continue
    const minutes = Math.round(seconds / 60)
    if (!best || minutes > best.minutes) best = { date, minutes }
  }
  return best
}

/** 单周最高分钟（个人最佳用；没有任何记录时返回 null）。 */
export function bestWeekMinutes(byDay: Map<string, number>): number | null {
  const byWeek = new Map<string, number>()
  for (const [date, seconds] of byDay) {
    const week = weekStartOf(date)
    byWeek.set(week, (byWeek.get(week) ?? 0) + seconds)
  }
  if (byWeek.size === 0) return null
  return Math.round(Math.max(...byWeek.values()) / 60)
}

/* ── 章节故事：每 7 次打卡解锁一章（7/14/21…，按 checkIns 计数） ── */

export const CHAPTER_CHECK_IN_STEP = 7

/** 已解锁章节数：打卡 7 次解锁第 1 章，14 次解锁第 2 章，依此类推。 */
export function unlockedChapterCount(checkInCount: number): number {
  return Math.floor(Math.max(0, checkInCount) / CHAPTER_CHECK_IN_STEP)
}

/** 距下一章还需的打卡次数；已解锁数与下一章门槛一起返回。 */
export function nextChapterProgress(checkInCount: number): { unlocked: number; nextAt: number; remaining: number } {
  const unlocked = unlockedChapterCount(checkInCount)
  const nextAt = (unlocked + 1) * CHAPTER_CHECK_IN_STEP
  return { unlocked, nextAt, remaining: Math.max(0, nextAt - checkInCount) }
}

/** 打卡计数从 before 增至 after 时,新解锁的章节序号（没有则为 null）。 */
export function newlyUnlockedChapter(before: number, after: number): number | null {
  const chapter = unlockedChapterCount(after)
  return chapter > unlockedChapterCount(before) ? chapter : null
}

/** Provenance for local built-in dialogue; raw/custom story text has no copy metadata. */
export type ChapterLineCopy = {
  templateId: string
  values: { protagonist: string; chapter: number; checkIns: number; nextAt: number }
}
export type ChapterLine = { speaker: EggSpeaker; text: string; copy?: ChapterLineCopy }

type ChapterTemplateLine = { templateId: string; role: GuideRole; text: string }

/**
 * 章节台词模板:围绕用户自己的主角({P})展开,语气落在角色位上
 * (热情/智慧/温柔/搞笑),说话人由账号故事包解析,不接 AI、不虚构状态。
 * {P}=主角名 {C}=章节号 {N}=累计打卡次数。
 */
const CHAPTER_TEMPLATES: ChapterTemplateLine[][] = [
  [
    { templateId: 'chapter-1-1', role: 'encourage', text: '{P}已经认真打卡 {N} 次啦，琴弦都记住这段坚持的旋律了！' },
    { templateId: 'chapter-1-2', role: 'funny', text: '嘿嘿，第 {C} 章开演——{P}可是咱们故事里最能坚持的主角！' },
    { templateId: 'chapter-1-3', role: 'gentle', text: '一章一章慢慢来……{P}弹过的每一天，都被好好收进故事里了呢。' },
  ],
  [
    { templateId: 'chapter-2-1', role: 'coach', text: '第 {C} 章的重点只有一句：{P}的 {N} 次打卡，没有一次是白练的。' },
    { templateId: 'chapter-2-2', role: 'encourage', text: '翻到第 {C} 章啦！{P}的小手越来越稳，我们都听见啦！' },
    { templateId: 'chapter-2-3', role: 'gentle', text: '累的时候歇一歇也没关系……{P}的故事，我们一直陪着写下去。' },
  ],
  [
    { templateId: 'chapter-3-1', role: 'funny', text: '第 {C} 章到！我宣布：{P}是本周的「坚持小明星」，鼓掌——！' },
    { templateId: 'chapter-3-2', role: 'encourage', text: '{N} 次打卡叠起来，{P}已经站得比第一页高多啦！' },
    { templateId: 'chapter-3-3', role: 'coach', text: '下一章在 {M} 次打卡后解锁。每天一小段，故事就会自己往前走。' },
  ],
  [
    { templateId: 'chapter-4-1', role: 'gentle', text: '第 {C} 章的夜晚很安静……{P}把 {N} 天的琴声，轻轻放进了星星口袋。' },
    { templateId: 'chapter-4-2', role: 'encourage', text: '这一章最亮的一页，是{P}没有放弃的那几天！' },
    { templateId: 'chapter-4-3', role: 'funny', text: '嘿嘿，下一章预告：{P}继续练，惊喜继续来！' },
  ],
]

/** 生成第 chapter 章(1 起)的 2–4 句角色短对话;模板按章序轮换, deterministic。 */
export function buildChapterScript(chapter: number, input: {
  protagonistName: string
  checkInCount: number
  storyPackId?: string
}): ChapterLine[] {
  const safeChapter = Math.max(1, Math.floor(chapter))
  const templateIndex = (safeChapter - 1) % CHAPTER_TEMPLATES.length
  const template = CHAPTER_TEMPLATES[templateIndex]
  const fill = (text: string) => text
    .replaceAll('{P}', input.protagonistName)
    .replaceAll('{C}', String(safeChapter))
    .replaceAll('{N}', String(input.checkInCount))
    .replaceAll('{M}', String((safeChapter + 1) * CHAPTER_CHECK_IN_STEP))
  return template.map(({ templateId, role, text }) => ({
    speaker: resolveGuideSpeaker(input.storyPackId, role),
    text: fill(text),
    copy: {
      templateId,
      values: { protagonist: input.protagonistName, chapter: safeChapter, checkIns: input.checkInCount, nextAt: (safeChapter + 1) * CHAPTER_CHECK_IN_STEP },
    },
  }))
}

/* ── 个人最佳:数据全部来自真实打卡与练习记录,缺数据诚实返回 null ── */

export type PersonalBests = {
  /** 最长连续天数(含被连续保护保住的链)。 */
  longestStreakDays: number
  /** 单周最高分钟;无记录为 null。 */
  bestWeekMinutes: number | null
  /** 本曲最快熟悉时间:当前谱首次练习 → 首次练满每日目标的天数;缺数据为 null。 */
  pieceFamiliarDays: number | null
  /** 本曲练习次数(按会话去重)。 */
  piecePracticeCount: number
  /** 技能成长数量(已掌握 + 练习中:有达标曲谱记录的技能数)。 */
  skillGrowthCount: number
}

/** 本曲最快熟悉时间:首次练习日到首次单日练满 goalMinutes 的天数(同日为 1 天);缺数据为 null。 */
export function pieceFamiliarDays(sessions: PracticeSessionLite[], scoreKey: string | undefined, goalMinutes: number): number | null {
  if (!scoreKey) return null
  const byDay = new Map<string, number>()
  const seen = new Set<string>()
  for (const record of sessions) {
    if (record.scoreKey !== scoreKey || !isValidDateLabel(record.date) || typeof record.seconds !== 'number' || record.seconds <= 0) continue
    const key = record.sessionId ? `${record.sessionId}:${record.date}` : record.id
    if (seen.has(key)) continue
    seen.add(key)
    byDay.set(record.date, (byDay.get(record.date) ?? 0) + record.seconds)
  }
  if (byDay.size === 0) return null
  const days = [...byDay.keys()].sort()
  const goalSeconds = Math.max(1, goalMinutes) * 60
  const metDay = days.find((date) => (byDay.get(date) ?? 0) >= goalSeconds)
  if (!metDay) return null
  return dateDistanceDays(days[0], metDay) + 1
}

/** 本曲练习次数:同一计时会话跨午夜拆段只算一次。 */
export function piecePracticeCount(sessions: PracticeSessionLite[], scoreKey: string | undefined): number {
  if (!scoreKey) return 0
  const seen = new Set<string>()
  for (const record of sessions) {
    if (record.scoreKey !== scoreKey) continue
    seen.add(record.sessionId ?? record.id)
  }
  return seen.size
}

/** 技能成长数量:有达标曲谱记录(练习中)或已达 LV3/合成(已掌握)的技能总数。 */
export function skillGrowthCount(progress: Progress): number {
  return Object.values(progress.passedScoreKeysByTechnique ?? {}).filter((keys) => (keys?.length ?? 0) > 0).length
}

export function personalBests(input: {
  progress: Progress
  sessions: PracticeSessionLite[]
  scoreKey?: string
  goalMinutes: number
  shieldProtectedDates?: readonly string[]
}): PersonalBests {
  const byDay = daySecondsMap(input.sessions)
  return {
    longestStreakDays: longestStreakWithShield(input.progress.checkIns, input.shieldProtectedDates ?? []),
    bestWeekMinutes: bestWeekMinutes(byDay),
    pieceFamiliarDays: pieceFamiliarDays(input.sessions, input.scoreKey, input.goalMinutes),
    piecePracticeCount: piecePracticeCount(input.sessions, input.scoreKey),
    skillGrowthCount: skillGrowthCount(input.progress),
  }
}

/* ── 回归机制:≥3 天未练时显示「欢迎回来」(不扣积分不扣等级,只给鼓励) ── */

export const WELCOME_BACK_GAP_DAYS = 3

/** 距上次练习的自然日数;从未打卡过返回 null(新学员走引导,不是回归)。 */
export function daysSinceLastPractice(checkIns: CheckIn[], today: string): number | null {
  const dates = [...new Set(checkIns.map((checkIn) => checkIn.date))].filter(isValidDateLabel).sort()
  const latest = dates.at(-1)
  if (!latest) return null
  return dateDistanceDays(latest, today)
}
