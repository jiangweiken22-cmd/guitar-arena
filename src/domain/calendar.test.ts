import { describe, expect, it } from 'vitest'
import { applyCheckIn, createProgress } from './progress'
import {
  addScheduleNote,
  calendarMilestones,
  removeScheduleNote,
  totalPracticeDays,
  upcomingSchedule
} from './calendar'

describe('addScheduleNote', () => {
  it('adds a note with a deterministic id and trims the text', () => {
    const state = addScheduleNote(createProgress(), { date: '2026-09-01', kind: 'lesson', text: '  周三吉他课  ' })

    expect(state.scheduleNotes).toEqual([
      { id: 'note-2026-09-01-lesson-1', date: '2026-09-01', kind: 'lesson', text: '周三吉他课' }
    ])
  })

  it('keeps ids unique across additions and removals', () => {
    let state = createProgress()
    state = addScheduleNote(state, { date: '2026-09-01', kind: 'lesson', text: '第一节课' })
    state = addScheduleNote(state, { date: '2026-09-01', kind: 'lesson', text: '第二节课' })
    expect(state.scheduleNotes?.map((note) => note.id)).toEqual([
      'note-2026-09-01-lesson-1',
      'note-2026-09-01-lesson-2'
    ])

    state = removeScheduleNote(state, 'note-2026-09-01-lesson-1')
    state = addScheduleNote(state, { date: '2026-09-01', kind: 'lesson', text: '第三节课' })
    expect(state.scheduleNotes?.map((note) => note.id)).toEqual([
      'note-2026-09-01-lesson-2',
      'note-2026-09-01-lesson-3'
    ])
  })

  it('rejects invalid dates, bad kinds and out-of-range text', () => {
    const state = createProgress()

    expect(() => addScheduleNote(state, { date: '2026-02-30', kind: 'memo', text: '演出' })).toThrow(/日期无效/)
    expect(() => addScheduleNote(state, { date: 'not-a-date', kind: 'memo', text: '演出' })).toThrow(/日期无效/)
    expect(() => addScheduleNote(state, { date: '2026-09-01', kind: 'party' as never, text: '演出' })).toThrow(/未知的日程类型/)
    expect(() => addScheduleNote(state, { date: '2026-09-01', kind: 'memo', text: '   ' })).toThrow(/1–30 个字/)
    expect(() => addScheduleNote(state, { date: '2026-09-01', kind: 'memo', text: '字'.repeat(31) })).toThrow(/1–30 个字/)
    expect(addScheduleNote(state, { date: '2026-09-01', kind: 'memo', text: '字'.repeat(30) }).scheduleNotes).toHaveLength(1)
  })

  it('caps the schedule at thirty notes', () => {
    let state = createProgress()
    for (let index = 0; index < 30; index += 1) {
      state = addScheduleNote(state, { date: '2026-09-01', kind: 'memo', text: `备忘 ${index + 1}` })
    }

    expect(state.scheduleNotes).toHaveLength(30)
    expect(() => addScheduleNote(state, { date: '2026-09-02', kind: 'memo', text: '装不下了' })).toThrow(/最多记 30 条/)
  })
})

describe('removeScheduleNote', () => {
  it('removes an existing note and complains about unknown ones', () => {
    let state = createProgress()
    state = addScheduleNote(state, { date: '2026-09-01', kind: 'performance', text: '秋收演出' })

    state = removeScheduleNote(state, 'note-2026-09-01-performance-1')
    expect(state.scheduleNotes).toEqual([])
    expect(() => removeScheduleNote(state, 'note-2026-09-01-performance-1')).toThrow(/未找到这条日程/)
  })
})

describe('totalPracticeDays', () => {
  it('counts distinct check-in dates across all sources', () => {
    let state = createProgress()
    expect(totalPracticeDays(state)).toBe(0)

    state = applyCheckIn(state, '2026-08-20', 'manual', 30)
    state = applyCheckIn(state, '2026-08-20', 'recognized', 30)
    state = applyCheckIn(state, '2026-08-21', 'recognized', 30)

    expect(totalPracticeDays(state)).toBe(2)
  })
})

describe('upcomingSchedule', () => {
  it('returns today and future notes sorted by date', () => {
    let state = createProgress()
    state = addScheduleNote(state, { date: '2026-09-10', kind: 'performance', text: '丰收演出' })
    state = addScheduleNote(state, { date: '2026-08-30', kind: 'memo', text: '买新琴弦' })
    state = addScheduleNote(state, { date: '2026-09-01', kind: 'lesson', text: '吉他课' })
    state = addScheduleNote(state, { date: '2026-09-01', kind: 'memo', text: '带琴谱' })

    const upcoming = upcomingSchedule(state, '2026-09-01')

    expect(upcoming.map((note) => note.text)).toEqual(['吉他课', '带琴谱', '丰收演出'])
    expect(() => upcomingSchedule(state, 'not-a-date')).toThrow(/日期无效/)
  })
})

describe('calendarMilestones', () => {
  it('marks reached streak thresholds and claimed treasure stops', () => {
    let state = createProgress()
    expect(calendarMilestones(state)).toEqual([])

    for (const date of ['2026-08-17', '2026-08-18', '2026-08-19']) {
      state = applyCheckIn(state, date, 'recognized', 30)
    }
    state = { ...state, claimedTreasures: [7, 14] }

    expect(calendarMilestones(state)).toEqual([
      { kind: 'streak', days: 3 },
      { kind: 'treasure', step: 7 },
      { kind: 'treasure', step: 14 }
    ])
  })

  it('remembers historically awarded streak milestones even after the streak breaks', () => {
    const state = {
      ...createProgress(),
      streak: 0,
      awardedMilestones: [3, 7],
      claimedTreasures: []
    }

    expect(calendarMilestones(state)).toEqual([
      { kind: 'streak', days: 3 },
      { kind: 'streak', days: 7 }
    ])
  })
})
