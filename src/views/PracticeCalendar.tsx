import { useState } from 'react'
import { ChevronLeft, ChevronRight, X } from 'lucide-react'
import { type Progress, type ScheduleNote, type ScheduleNoteKind } from '../domain/progress'
import { addScheduleNote, removeScheduleNote, totalPracticeDays, upcomingSchedule } from '../domain/calendar'
import { useToday, GuideLine, useProtagonistPresentation } from './shared'
import './calendar.css'

function shiftCalendarDate(date: string, deltaDays: number) {
  const value = new Date(`${date}T12:00:00Z`)
  value.setUTCDate(value.getUTCDate() + deltaDays)
  return value.toISOString().slice(0, 10)
}

/* 当月月历格子(周日起始,与高保真参考图一致;补齐前后月的淡化格) */

function monthCalendarCells(month: string) {
  const [year, mon] = month.split('-').map(Number)
  const daysInMonth = new Date(Date.UTC(year, mon, 0)).getUTCDate()
  const lead = new Date(Date.UTC(year, mon - 1, 1)).getUTCDay()
  const cells: { date: string; otherMonth: boolean }[] = []
  for (let index = lead; index > 0; index -= 1) cells.push({ date: shiftCalendarDate(`${month}-01`, -index), otherMonth: true })
  for (let day = 1; day <= daysInMonth; day += 1) cells.push({ date: `${month}-${String(day).padStart(2, '0')}`, otherMonth: false })
  while (cells.length % 7 !== 0) cells.push({ date: shiftCalendarDate(cells[cells.length - 1].date, 1), otherMonth: true })
  return cells
}

/* 里程碑日:历史上连续打卡恰好走到 3/7/14/30 天的那一天(由真实打卡序列推导) */

function streakMilestoneDates(progress: Progress): Set<string> {
  const dates = [...new Set(progress.checkIns.map((checkIn) => checkIn.date))].sort()
  const result = new Set<string>()
  let run = 0
  let previous = ''
  for (const date of dates) {
    run = previous && Math.round((new Date(`${date}T12:00:00Z`).getTime() - new Date(`${previous}T12:00:00Z`).getTime()) / 86_400_000) === 1 ? run + 1 : 1
    if (run === 3 || run === 7 || run === 14 || run === 30) result.add(date)
    previous = date
  }
  return result
}

const SCHEDULE_KIND_LABELS: Record<ScheduleNoteKind, string> = { lesson: '上课', performance: '表演', memo: '备忘' }

/* 日程行图标(桌面图标块)与 chip 内小图标(手机版):对齐两张参考图各自口径 */
const SCHEDULE_KIND_ICONS: Record<ScheduleNoteKind, string> = { lesson: '📅', performance: '🎭', memo: '📗' }
const SCHEDULE_KIND_CHIP_ICONS: Record<ScheduleNoteKind, string> = { lesson: '🎵', performance: '👑', memo: '📝' }
const KIND_PRIORITY: Record<ScheduleNoteKind, number> = { lesson: 0, performance: 1, memo: 2 }

/* 同日多条日程时格子只露出一枚标记,按 上课 > 表演 > 备忘 取舍(纯展示口径) */
function noteKindByDate(notes: ScheduleNote[]): Map<string, ScheduleNoteKind> {
  const map = new Map<string, ScheduleNoteKind>()
  for (const note of notes) {
    const previous = map.get(note.date)
    if (!previous || KIND_PRIORITY[note.kind] < KIND_PRIORITY[previous]) map.set(note.date, note.kind)
  }
  return map
}

/* 统计卡用短日期:'9月29日 · 周二' 口径对齐参考图 */
function shortDateWithWeekday(date: string) {
  const weekday = '日一二三四五六'[new Date(`${date}T12:00:00Z`).getUTCDay()]
  return `${Number(date.slice(5, 7))}月${Number(date.slice(8, 10))}日 · 周${weekday}`
}

export function PracticeCalendar({ progress, update }: { progress: Progress; update: (next: Progress) => void }) {
  const today = useToday()
  /* P1 审查修复:桌面横幅按当前主角选图(ken=女王,默认账号=胖哒),不再错用小云云 */
  const protagonist = useProtagonistPresentation(progress)
  const [month, setMonth] = useState(() => today.slice(0, 7))
  const [noteDate, setNoteDate] = useState(today)
  const [noteKind, setNoteKind] = useState<ScheduleNoteKind>('lesson')
  const [noteText, setNoteText] = useState('')
  const [notice, setNotice] = useState('')
  const [kindFilter, setKindFilter] = useState<'all' | ScheduleNoteKind>('all')
  const practicedDates = new Set(progress.checkIns.map((checkIn) => checkIn.date))
  const notedDates = new Set((progress.scheduleNotes ?? []).map((note) => note.date))
  const kindMarks = noteKindByDate(progress.scheduleNotes ?? [])
  const milestoneDates = streakMilestoneDates(progress)
  const upcoming = upcomingSchedule(progress, today)
  const nextLesson = upcoming.find((note) => note.kind === 'lesson')
  const nextPerformance = upcoming.find((note) => note.kind === 'performance')
  const visibleNotes = kindFilter === 'all' ? upcoming : upcoming.filter((note) => note.kind === kindFilter)
  /* 手机版「本月已练习 / 比上月」双卡:全部由真实打卡日期推导 */
  const thisMonth = today.slice(0, 7)
  const prevMonth = new Date(Date.UTC(Number(today.slice(0, 4)), Number(today.slice(5, 7)) - 2, 1)).toISOString().slice(0, 7)
  const monthCount = [...practicedDates].filter((date) => date.startsWith(thisMonth)).length
  const prevMonthCount = [...practicedDates].filter((date) => date.startsWith(prevMonth)).length
  const monthCompareText = monthCount === 0
    ? '这个月还没打卡，练起来吧！'
    : monthCount > prevMonthCount
      ? `比上月多了 ${monthCount - prevMonthCount} 天！`
      : monthCount === prevMonthCount
        ? '和上月一样棒，继续加油！'
        : '再加把劲，就能超过上月啦！'
  const shiftMonth = (delta: number) => {
    const [year, mon] = month.split('-').map(Number)
    setMonth(new Date(Date.UTC(year, mon - 1 + delta, 1)).toISOString().slice(0, 7))
  }
  const submit = () => {
    try {
      update(addScheduleNote(progress, { date: noteDate, kind: noteKind, text: noteText }))
      setNoteText('')
      setNotice('已记到日历上啦。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '暂时无法记录日程')
    }
  }
  const remove = (noteId: string) => {
    try {
      update(removeScheduleNote(progress, noteId))
      setNotice('这条日程已删除。')
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '暂时无法删除日程')
    }
  }
  return <main className="view-calendar page calendar-page">
    <section className="page-title cal-hero">
      <img className="cal-hero-cloud" src={protagonist.asset} alt="" aria-hidden="true" />
      <p>练习日历</p>
      <h1 aria-label="每一个练过琴的日子，都会发光">每一个练过琴的日子，都会<em className="cal-hero-glow">发光</em></h1>
      <span className="cal-hero-sub cal-hero-sub-desktop">琴声里的坚持，会让更好的你，慢慢发光～</span>
      <span className="cal-hero-sub cal-hero-sub-mobile">每天一点进步，让音乐的星星亮起来～</span>
    </section>
    <GuideLine role="gentle" className="cal-guide">下次上课和表演的日子，我帮你记得牢牢的……练过琴的那一天，就会亮起小星星哦。</GuideLine>
    {notice && <p className="notice cal-notice" role="status">{notice}</p>}
    <div className="cal-layout">
      <div className="cal-main-col">
        <section className="sd-panel cal-card calendar-month-block" aria-label="月历">
          <div className="calendar-month-nav">
            <button type="button" className="cal-nav-btn" aria-label="上个月" onClick={() => shiftMonth(-1)}><ChevronLeft size={20} /></button>
            <h2>{Number(month.slice(0, 4))}年 {Number(month.slice(5))}月</h2>
            <button type="button" className="cal-nav-btn" aria-label="下个月" onClick={() => shiftMonth(1)}><ChevronRight size={20} /></button>
            <button type="button" className="cal-today-btn" onClick={() => setMonth(today.slice(0, 7))}>今天</button>
            <div className="cal-legend cal-legend-mobile" aria-hidden="true">
              <span><i className="cal-mark cal-mark-star">⭐</i>已练习</span>
              <span><i className="cal-mark cal-mark-lesson">🎵</i>上课</span>
              <span><i className="cal-mark cal-mark-performance">👑</i>表演</span>
              <span><i className="cal-mark cal-mark-dot"></i>有备忘</span>
            </div>
            <div className="cal-legend cal-legend-desktop" aria-hidden="true">
              <span><i className="cal-mark cal-mark-star">⭐</i>有练习</span>
              <span><i className="cal-mark cal-mark-lesson">🎵</i>有课程/表演</span>
            </div>
          </div>
          <div className="sd-calendar">
            {['日', '一', '二', '三', '四', '五', '六'].map((weekday, index) => <span key={weekday} className={`sd-calendar-week${index === 0 ? ' cal-week-sun' : ''}${index === 6 ? ' cal-week-sat' : ''}`}>{weekday}</span>)}
            {monthCalendarCells(month).map((cell) => {
              const weekday = new Date(`${cell.date}T12:00:00Z`).getUTCDay()
              const kind = kindMarks.get(cell.date)
              return <span key={cell.date} className={`sd-calendar-day${cell.otherMonth ? ' is-other-month' : ''}${cell.date === today ? ' is-today' : ''}${practicedDates.has(cell.date) ? ' is-practiced' : ''}${milestoneDates.has(cell.date) ? ' is-milestone' : ''}${notedDates.has(cell.date) ? ' has-note' : ''}${weekday === 0 ? ' is-sunday' : ''}${weekday === 6 ? ' is-saturday' : ''}`}>
                <span className="cal-day-num">{Number(cell.date.slice(8))}</span>
                <span className="cal-day-marks" aria-hidden="true">
                  {practicedDates.has(cell.date) && <i className="cal-mark cal-mark-star">⭐</i>}
                  {kind === 'lesson' && <i className="cal-mark cal-mark-lesson">🎵</i>}
                  {kind === 'performance' && <i className="cal-mark cal-mark-note-d">🎵</i>}
                  {kind === 'performance' && <i className="cal-mark cal-mark-performance">👑</i>}
                  {kind === 'memo' && <i className="cal-mark cal-mark-dot"></i>}
                </span>
              </span>
            })}
          </div>
        </section>
        {/* 手机版双卡(对齐 女王手机版-12:本月已练习 + 即将到来的课程);桌面隐藏,由右侧四卡摘要承担 */}
        <section className="cal-duo" aria-label="本月练习与即将到来的课程">
          <div className="cal-duo-card cal-duo-month">
            <img className="cal-duo-guitar" src={protagonist.asset} alt="" aria-hidden="true" />
            <span className="cal-duo-body">
              <span className="cal-duo-label">本月已练习</span>
              <span className="cal-duo-value">{monthCount}<small>天</small></span>
              <span className="cal-duo-sub">{monthCompareText}</span>
            </span>
            <span className="cal-duo-chevron" aria-hidden="true">›</span>
          </div>
          <div className="cal-duo-card cal-duo-lesson">
            <span className="cal-duo-ico" aria-hidden="true">🎵</span>
            <span className="cal-duo-body">
              <span className="cal-duo-label">即将到来的课程</span>
              <span className="cal-duo-date">{nextLesson ? shortDateWithWeekday(nextLesson.date) : '—'}</span>
              <span className="cal-duo-sub">{nextLesson ? nextLesson.text : '还没安排，记一笔吧'}</span>
            </span>
            <span className="cal-duo-chevron" aria-hidden="true">›</span>
          </div>
        </section>
        <aside className="cal-banner" aria-hidden="true">
          <img src={protagonist.asset} alt="" />
          <p>坚持练习的你<br /><b>真的很棒！</b></p>
        </aside>
      </div>
      <div className="cal-side-col">
        <section className="calendar-summary cal-stats" aria-label="练习摘要">
          <div className="cal-stat cal-stat-total">
            <span className="cal-stat-ico" aria-hidden="true">🌱</span>
            <span className="cal-stat-body">
              <span className="cal-stat-label">累计练习天数</span>
              <span className="cal-stat-value">{totalPracticeDays(progress)}<small>天</small></span>
              <span className="cal-stat-sub">一点一滴，积累热爱</span>
            </span>
          </div>
          <div className="cal-stat cal-stat-streak">
            <span className="cal-stat-ico" aria-hidden="true">🔥</span>
            <span className="cal-stat-body">
              <span className="cal-stat-label">连续练习天数</span>
              <span className="cal-stat-value">{progress.streak}<small>天</small></span>
              <span className="cal-stat-sub">{progress.streak > 0 ? '保持节奏，继续加油！' : '今天，先练一小段吧'}</span>
            </span>
          </div>
          <div className="cal-stat cal-stat-lesson">
            <span className="cal-stat-ico" aria-hidden="true">📘</span>
            <span className="cal-stat-body">
              <span className="cal-stat-label">下次上课</span>
              <span className="cal-stat-date">{nextLesson ? shortDateWithWeekday(nextLesson.date) : '—'}</span>
              <span className="cal-stat-sub">{nextLesson ? nextLesson.text : '还没安排，记一笔吧'}</span>
            </span>
          </div>
          <div className="cal-stat cal-stat-perf">
            <span className="cal-stat-ico" aria-hidden="true">🎭</span>
            <span className="cal-stat-body">
              <span className="cal-stat-label">下次表演</span>
              <span className="cal-stat-date">{nextPerformance ? shortDateWithWeekday(nextPerformance.date) : '—'}</span>
              <span className="cal-stat-sub">{nextPerformance ? nextPerformance.text : '还没安排，记一笔吧'}</span>
            </span>
          </div>
        </section>
        <section className="sd-panel schedule-panel cal-memo" aria-label="日程备忘">
          <div className="cal-memo-head">
            <span className="cal-memo-ico" aria-hidden="true">📅</span>
            <h2 className="sd-section-title">日程备忘</h2>
            <span className="cal-memo-hint cal-hint-mobile">记录你的音乐生活，让每一个重要时刻都被珍藏 ✨</span>
            <span className="cal-memo-hint cal-hint-desktop">把重要的日子，记下来吧！</span>
          </div>
          <form className="schedule-form cal-form" onSubmit={(event) => { event.preventDefault(); submit() }}>
            <label className="cal-field cal-field-date"><span>日期</span><input aria-label="日程日期" type="date" value={noteDate} onChange={(event) => setNoteDate(event.target.value)} /></label>
            <label className="cal-field cal-field-kind"><span>类型</span><select aria-label="日程类型" value={noteKind} onChange={(event) => setNoteKind(event.target.value as ScheduleNoteKind)}>
              <option value="lesson">上课</option><option value="performance">表演</option><option value="memo">备忘</option>
            </select></label>
            <label className="schedule-form-text cal-field cal-field-text"><span>内容</span><input aria-label="日程内容" value={noteText} maxLength={30} placeholder="请输入内容（如：练习曲目、老师点评、演出准备…）" onChange={(event) => setNoteText(event.target.value)} /></label>
            <button type="submit" className="sd-btn sd-btn-primary cal-add"><span aria-hidden="true" className="cal-add-plus">＋</span>添加日程</button>
          </form>
        </section>
        {/* 我的日程:桌面独立卡片(时钟标题 + 类型筛选);手机版头隐藏,列表直接接在备忘卡下 */}
        <section className="sd-panel cal-memo cal-list-card" aria-label="我的日程">
          <div className="cal-list-head">
            <span className="cal-list-ico" aria-hidden="true">🕒</span>
            <h2 className="sd-section-title">我的日程</h2>
            <select className="cal-filter" aria-label="日程筛选" value={kindFilter} onChange={(event) => setKindFilter(event.target.value as 'all' | ScheduleNoteKind)}>
              <option value="all">全部类型</option>
              <option value="lesson">上课</option>
              <option value="performance">表演</option>
              <option value="memo">备忘</option>
            </select>
          </div>
          <div className="sd-schedule-list cal-list">
            {upcoming.length === 0 && <p className="schedule-empty">还没有往后的日程，记一笔吧。</p>}
            {upcoming.length > 0 && visibleNotes.length === 0 && <p className="schedule-empty">这个类型还没有日程。</p>}
            {visibleNotes.map((note) => <div key={note.id} className={`sd-schedule-item is-${note.kind}`}>
              <span className="cal-item-ico" aria-hidden="true">{SCHEDULE_KIND_ICONS[note.kind]}</span>
              <span className="sd-schedule-date">{shortDateWithWeekday(note.date)}</span>
              <span className="sd-schedule-kind"><i className="cal-kind-ico" aria-hidden="true">{SCHEDULE_KIND_CHIP_ICONS[note.kind]}</i>{SCHEDULE_KIND_LABELS[note.kind]}</span>
              <span className="sd-schedule-text">{note.text}</span>
              <button type="button" className="sd-btn sd-btn-quiet schedule-remove" aria-label={`删除日程：${note.text}`} onClick={() => remove(note.id)}><X size={14} /></button>
            </div>)}
          </div>
        </section>
      </div>
    </div>
  </main>
}

/* P14:旧单卡页仅保留历史媒体兼容；新海报统一由 MiniMax 位图 + 前端准确排版。 */
/* P3 §13/§14:海报子页换成双卡工作区(MiniMax 无文字视觉卡 + 前端文字排版卡);
   旧单卡海报 PosterPage 保留在组件库中(组件级测试仍覆盖),路由不再挂载。 */

/* ── 登录/注册门(P1):身份唯一来源是服务端 Cookie 会话,登录/注册都调服务端接口。
   成功后写会话标记(sessionStorage)与数据命名空间(localStorage)并进入应用;
   失败错误直接透传服务端模糊文案(不区分「账号不存在」与「密码错误」)。 ── */

/** ken 的历史数据存在无前缀记录里;首次以 ken 登录时整体搬入 ken 的命名空间。 */
