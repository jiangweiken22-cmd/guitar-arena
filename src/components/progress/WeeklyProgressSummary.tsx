import { ChevronRight, MessageCircle, WifiOff } from 'lucide-react'
import { useTranslation } from 'react-i18next'

export type WeeklyProgressSource = 'cloud' | 'local' | 'mixed' | 'unknown'
export type WeeklyProgressStatus = 'loading' | 'ready' | 'partial' | 'offline' | 'empty' | 'error'

export type WeeklyProgressFeedback = {
  text: string
  at?: string
  source?: 'teacher' | 'cloud'
}

/**
 * A display read model. Values are supplied by the caller's real API/local
 * records; this component never infers skill mastery from time or attendance.
 */
export type WeeklyProgressSummaryData = {
  source?: WeeklyProgressSource
  status?: WeeklyProgressStatus
  weekMinutes?: number | null
  weekGoalMinutes?: number | null
  weekSessions?: number | null
  weekGoalSessions?: number | null
  feedback?: WeeklyProgressFeedback[]
}

function valueOf(value: number | null | undefined): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : null
}

function sourceLabel(source: WeeklyProgressSource, t: (key: string, options?: Record<string, unknown>) => string): string {
  if (source === 'cloud') return t('progress.weekly.cloud', { defaultValue: '云端记录' })
  if (source === 'mixed') return t('progress.weekly.mixed', { defaultValue: '云端分钟 · 本机打卡' })
  if (source === 'local') return t('progress.weekly.local', { defaultValue: '本机记录' })
  return t('progress.weekly.unknown', { defaultValue: '来源未知' })
}

export function WeeklyProgressSummary({ data, onOpenFeedback, compact = false, onRetry }: { data: WeeklyProgressSummaryData; onOpenFeedback?: () => void; compact?: boolean; onRetry?: () => void }) {
  const { t } = useTranslation()
  const minutes = valueOf(data.weekMinutes)
  const minutesGoal = valueOf(data.weekGoalMinutes)
  const sessions = valueOf(data.weekSessions)
  const sessionsGoal = valueOf(data.weekGoalSessions)
  const feedback = data.feedback ?? []
  const status = data.status ?? (minutes === null && sessions === null ? 'empty' : 'ready')
  const source = data.source ?? 'unknown'
  const percent = (current: number | null, goal: number | null) => current !== null && goal && goal > 0
    ? Math.min(100, Math.round((current / goal) * 100))
    : null
  const minutesPercent = percent(minutes, minutesGoal)
  const sessionsPercent = percent(sessions, sessionsGoal)
  const unavailable = t('progress.weekly.unavailable', { defaultValue: '暂无记录' })

  return <section className={`sd-panel weekly-progress-summary${compact ? ' is-compact' : ''}`} aria-label={t('progress.weekly.title', { defaultValue: '本周进步摘要' })} data-source={source} data-status={status}>
    <header className="weekly-progress-summary-head">
      <div>
        <h2>{t('progress.weekly.title', { defaultValue: '本周进步摘要' })}</h2>
      </div>
      <span className="weekly-progress-source" aria-label={t('progress.weekly.source', { defaultValue: '数据来源' })}>{sourceLabel(source, t)}</span>
    </header>

    {status === 'loading'
      ? <p className="weekly-progress-state" role="status">{t('progress.weekly.loading', { defaultValue: '正在读取本周记录…' })}</p>
      : status === 'error'
      ? <div><p className="weekly-progress-state" role="alert">{t('progress.weekly.error', { defaultValue: '本周进步暂时无法读取，请稍后重试。' })}</p>{onRetry && <button type="button" className="text-button" onClick={onRetry}>{t('progress.weekly.retry', { defaultValue: '重试读取' })}</button>}</div>
      : status === 'empty'
        ? <p className="weekly-progress-state" role="status">{t('progress.weekly.empty', { defaultValue: '还没有本周记录。先完成一次练习，进步会显示在这里。' })}</p>
        : <div className="weekly-progress-metrics">
          {(!compact || minutes !== null) && <div className="weekly-progress-metric">
            <span>{t('progress.weekly.minutes', { defaultValue: '练习时长' })}</span>
            <b>{minutes === null ? unavailable : `${minutes} ${t('progress.weekly.minuteUnit', { defaultValue: '分钟' })}`}</b>
            {minutesPercent !== null && <small>{t('progress.weekly.goal', { defaultValue: '目标 {{current}}%', current: minutesPercent })}</small>}
          </div>}
          {(!compact || sessions !== null) && <div className="weekly-progress-metric">
            <span>{t('progress.weekly.sessions', { defaultValue: '目标打卡' })}</span>
            <b>{sessions === null ? unavailable : `${sessions} ${t('progress.weekly.sessionUnit', { defaultValue: '次' })}`}</b>
            {sessionsPercent !== null && <small>{t('progress.weekly.sessionGoal', { defaultValue: '目标 {{current}}%', current: sessionsPercent })}</small>}
          </div>}
        </div>}

    {status === 'offline' && <p className="weekly-progress-offline" role="status"><WifiOff size={14} aria-hidden="true" />{t('progress.weekly.offline', { defaultValue: '当前显示本机记录，联网后会更新云端数据。' })}</p>}

    {feedback.length > 0
      ? <div className="weekly-progress-feedback" aria-label={t('progress.weekly.feedback', { defaultValue: '最近反馈' })}>
        <div className="weekly-progress-feedback-head"><span><MessageCircle size={15} aria-hidden="true" />{t('progress.weekly.feedback', { defaultValue: '最近反馈' })}</span>{onOpenFeedback && <button type="button" className="text-button" onClick={onOpenFeedback}>{t('progress.weekly.openFeedback', { defaultValue: '查看全部' })}<ChevronRight size={14} aria-hidden="true" /></button>}</div>
        <ul>{feedback.slice(0, 2).map((item, index) => <li key={`${item.at ?? 'feedback'}-${index}`}><span>{item.text}</span>{item.at && <small>{item.at}</small>}</li>)}</ul>
      </div>
      : onOpenFeedback && <button type="button" className="weekly-progress-feedback-link text-button" onClick={onOpenFeedback}><MessageCircle size={15} aria-hidden="true" />{t('progress.weekly.viewFeedback', { defaultValue: '查看老师评价' })}<ChevronRight size={14} aria-hidden="true" /></button>}
  </section>
}

