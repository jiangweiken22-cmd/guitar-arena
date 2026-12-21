import type { Progress, ScheduleNote, ScheduleNoteKind } from './progress'

/**
 * 日历与日程备忘领域逻辑（一一女王大冒险主题）。
 * 日程是用户在日历上亲手记下的课程、演出与小备忘，全部确定可见，没有随机。
 */

const MAX_SCHEDULE_NOTES = 30
const MAX_NOTE_TEXT_LENGTH = 30
const SCHEDULE_NOTE_KINDS: ScheduleNoteKind[] = ['lesson', 'performance', 'memo']
/** 连续打卡里程碑天数，与 progress.ts 的 MILESTONE_POINTS 保持一致。 */
const STREAK_MILESTONE_DAYS = [3, 7, 14, 30] as const

const formatDate = (date: Date) => date.toISOString().slice(0, 10)

/** 与 progress.ts 相同的上海日历日期校验：YYYY-MM-DD 且真实存在。 */
function assertCalendarDate(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日期无效')
  const value = new Date(`${date}T12:00:00Z`)
  if (Number.isNaN(value.getTime()) || formatDate(value) !== date) throw new Error('日期无效')
}

function scheduleNotesOf(progress: Progress): ScheduleNote[] {
  return progress.scheduleNotes ?? []
}

/**
 * 添加一条日程备忘。
 * 校验：日期格式真实有效、text 去掉首尾空白后 1–30 字、总量不超过 30 条。
 * id 形如 `note-<date>-<kind>-<计数>`，计数从 1 递增并跳过已占用的 id。
 */
export function addScheduleNote(
  progress: Progress,
  input: { date: string; kind: ScheduleNoteKind; text: string }
): Progress {
  assertCalendarDate(input.date)
  if (!SCHEDULE_NOTE_KINDS.includes(input.kind)) throw new Error('未知的日程类型')
  const text = input.text.trim()
  if (text.length < 1 || text.length > MAX_NOTE_TEXT_LENGTH) throw new Error('日程内容需要 1–30 个字')

  const notes = scheduleNotesOf(progress)
  if (notes.length >= MAX_SCHEDULE_NOTES) throw new Error('日程最多记 30 条，先删掉一些旧的吧')

  let counter = notes.length + 1
  let id = `note-${input.date}-${input.kind}-${counter}`
  while (notes.some((note) => note.id === id)) {
    counter += 1
    id = `note-${input.date}-${input.kind}-${counter}`
  }

  return { ...progress, scheduleNotes: [...notes, { id, date: input.date, kind: input.kind, text }] }
}

/** 删除一条日程备忘；找不到时抛出中文错误且不改数据。 */
export function removeScheduleNote(progress: Progress, noteId: string): Progress {
  const notes = scheduleNotesOf(progress)
  if (!notes.some((note) => note.id === noteId)) throw new Error('未找到这条日程')
  return { ...progress, scheduleNotes: notes.filter((note) => note.id !== noteId) }
}

/** 总练习天数：去重后的打卡日期数（手动、识别、补卡都算练习过）。 */
export function totalPracticeDays(progress: Progress): number {
  return new Set(progress.checkIns.map((checkIn) => checkIn.date)).size
}

/** 未来日程：今天及之后的备忘，按日期升序（同日期保持添加顺序）。 */
export function upcomingSchedule(progress: Progress, today: string): ScheduleNote[] {
  assertCalendarDate(today)
  return scheduleNotesOf(progress)
    .filter((note) => note.date >= today)
    .sort((a, b) => a.date.localeCompare(b.date))
}

/** 日历打标用的里程碑：连续打卡 3/7/14/30 天，或已开启的探险宝箱站点。 */
export type CalendarMilestone =
  | { kind: 'streak'; days: number }
  | { kind: 'treasure'; step: number }

/**
 * 返回到达的里程碑：
 * - 连续打卡：历史上领过奖励的里程碑（awardedMilestones）加上当前连续天数已跨过的门槛；
 * - 宝箱站点：claimedTreasures 中已开启的步数。
 */
export function calendarMilestones(progress: Progress): CalendarMilestone[] {
  const streakDays = new Set<number>(progress.awardedMilestones)
  for (const days of STREAK_MILESTONE_DAYS) {
    if (progress.streak >= days) streakDays.add(days)
  }

  const milestones: CalendarMilestone[] = [...streakDays]
    .sort((a, b) => a - b)
    .map((days) => ({ kind: 'streak', days }))
  for (const step of [...progress.claimedTreasures].sort((a, b) => a - b)) {
    milestones.push({ kind: 'treasure', step })
  }
  return milestones
}
