import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  BookOpen,
  CalendarDays,
  Check,
  ChevronRight,
  Compass,
  Guitar,
  Palette,
  PartyPopper,
  Sparkles,
  Stamp,
  X,
} from 'lucide-react'
import { AppDialog } from '../AppDialog'
import { ChestEntryCard } from '../chest/ChestEntryCard'
import { StreakPanel } from '../StreakPanel'
import {
  resolveStreakShield,
  STREAK_SHIELD_RECOVERY_DAYS,
  type Progress,
  type StreakShieldRecord,
} from '../../domain/progress'
import { daySecondsMap, monthBestDayMinutes, weekSeconds } from '../../domain/engagement'
import { currentSessionUsername } from '../../domain/accounts'
import { getAllRecords, getRecord } from '../../lib/db'
import { usePracticeGoal } from '../../lib/practiceGoal'
import { unsavedPracticeGoalSeconds } from '../../lib/practiceTimer'
import {
  learnerDailyGoalMinutes,
  learnerTimezone,
  learnerWeeklyGoalSessions,
  loadStreakShieldRecord,
  P13_SCORE_VIEWED_RECORD,
  saveStreakShieldRecord,
  useToday,
  type SessionRecordLite,
  type View,
} from '../../views/shared'

export type ChallengeFloatingRailProps = {
  view: View
  progress: Progress
  protagonist: { name: string; asset: string }
  sessionRevision?: number
  onView: (view: View) => void
  onOpenTheme?: () => void
  onOpenGuide?: () => void
  onClaimedChest?: () => void
}

export function useIsWideDesktop(): boolean {
  const read = () => {
    if (typeof window === 'undefined') return false
    return window.innerWidth >= 1160 && window.innerHeight > 500
  }
  const [wide, setWide] = useState(read)

  useEffect(() => {
    if (typeof window === 'undefined') return
    const sync = () => setWide(read())
    sync()
    window.addEventListener('resize', sync)
    const mq = window.matchMedia?.('(min-width: 1160px) and (min-height: 501px)')
    mq?.addEventListener?.('change', sync)
    return () => {
      window.removeEventListener('resize', sync)
      mq?.removeEventListener?.('change', sync)
    }
  }, [])

  return wide
}

/* Crisp Flat Geometric Duolingo 2-Tone Flame SVG (#FF9600 + #FFC800 core) */
export function DuoStreakFlameSvg({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true" focusable="false">
      <path
        d="M12.7 2.2C13.2 5.4 11.4 7.3 10.1 8.8C9.2 9.8 8.9 10.9 9.5 12C9.8 11.1 10.7 10.2 11.4 9.5C11.8 9.1 12.5 9.3 12.6 9.9C13 11.7 14.8 12.6 15.8 10.4C18 12.3 19 14.8 18.6 17.3C18.1 20.3 15.4 22.2 12.1 22.2C8.4 22.2 5.4 19.6 5.4 15.8C5.4 11.9 8 8.7 11.5 2.4C11.8 1.9 12.6 1.8 12.7 2.2Z"
        fill="#FF9600"
      />
      <path
        d="M12.2 12.1C13.9 13.7 14.9 15.4 14.7 17.2C14.5 19.1 13.1 20.3 11.6 20.3C9.9 20.3 8.7 19 8.7 17.2C8.7 15.3 10.1 13.7 11.6 12.1C11.8 11.9 12 11.9 12.2 12.1Z"
        fill="#FFC800"
      />
    </svg>
  )
}

/* Crisp Flat Geometric Duolingo Beveled 5-Point Star SVG (#FFC800 + #FFE047 shine) */
export function DuoPointsStarSvg({ size = 20 }: { size?: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} fill="none" aria-hidden="true" focusable="false">
      <path
        d="M12 3.4L14.75 8.7L20.6 9.55C21.35 9.66 21.65 10.58 21.1 11.1L16.86 15.22L17.86 21.05C17.99 21.8 17.2 22.37 16.53 22.02L12 19.64L7.47 22.02C6.8 22.37 6.01 21.8 6.14 21.05L7.14 15.22L2.9 11.1C2.35 10.58 2.65 9.66 3.4 9.55L9.25 8.7L12 3.4Z"
        fill="#E5A400"
      />
      <path
        d="M12 2.2L14.75 7.5L20.6 8.35C21.35 8.46 21.65 9.38 21.1 9.9L16.86 14.02L17.86 19.85C17.99 20.6 17.2 21.17 16.53 20.82L12 18.44L7.47 20.82C6.8 21.17 6.01 20.6 6.14 19.85L7.14 14.02L2.9 9.9C2.35 9.38 2.65 8.46 3.4 8.35L9.25 7.5L12 2.2Z"
        fill="#FFC800"
      />
      <path
        d="M12 4.3L13.8 7.85L17.7 8.42L12 11.6V4.3Z"
        fill="#FFE047"
      />
    </svg>
  )
}

function GoldenChestFabIcon() {
  return (
    <svg viewBox="0 0 32 32" width="28" height="28" fill="none" aria-hidden="true">
      <rect x="4" y="14.5" width="24" height="13" rx="4.2" fill="#C96F00" />
      <rect x="4" y="12.5" width="24" height="12.6" rx="4" fill="#FF9600" />
      <path d="M4 12.6C4 8 7.5 5 12.4 5H19.6C24.5 5 28 8 28 12.6V14H4V12.6Z" fill="#FFC800" />
      <rect x="8.8" y="5.4" width="3.2" height="19.6" rx="1.2" fill="#FFE047" />
      <rect x="20" y="5.4" width="3.2" height="19.6" rx="1.2" fill="#FFE047" />
      <rect x="4" y="12.2" width="24" height="2.6" rx="1" fill="#E5B400" />
      <rect x="12.6" y="10.2" width="6.8" height="6.4" rx="2.2" fill="#FFFDF0" />
      <circle cx="16" cy="13.4" r="1.6" fill="#FF9600" />
    </svg>
  )
}

/* Open-Source Duolingo Quest End-Cap Treasure Chest (bryanjenningz treasure-progress.svg style) */
function QuestEndCapChest({ done, tone = 'gold' }: { done: boolean; tone?: 'gold' | 'purple' }) {
  const lidFill = done ? (tone === 'purple' ? '#CE82FF' : '#FFC800') : '#E5E5E5'
  const baseFill = done ? (tone === 'purple' ? '#A568CC' : '#FF9600') : '#CECECE'
  const lockFill = done ? '#FFFFFF' : '#AFAFAF'
  return (
    <svg className="duo-quest-chest-cap" viewBox="0 0 28 28" width="26" height="26" fill="none" aria-hidden="true">
      <rect x="3.5" y="12.5" width="21" height="11.5" rx="3.4" fill={baseFill} />
      <path d="M3.5 12.5C3.5 8.2 6.8 5.5 11 5.5H17C21.2 5.5 24.5 8.2 24.5 12.5V14H3.5V12.5Z" fill={lidFill} />
      <rect x="11.2" y="10.8" width="5.6" height="5.4" rx="1.6" fill={lockFill} />
    </svg>
  )
}

function LightningBoltBadgeIcon() {
  return (
    <svg viewBox="0 0 24 24" width="20" height="20" fill="none" aria-hidden="true">
      <path
        d="M13.6 2.2L5.4 13.2H11.6L10.4 21.8L18.6 10.8H12.4L13.6 2.2Z"
        fill="#FFC800"
        stroke="#FF9600"
        strokeWidth="1.4"
        strokeLinejoin="round"
      />
    </svg>
  )
}

function weekStartIso(date: string): string {
  const value = new Date(`${date}T12:00:00Z`)
  const day = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() - day + 1)
  return value.toISOString().slice(0, 10)
}

export function ChallengeFloatingRail({
  view,
  progress,
  protagonist,
  sessionRevision = 0,
  onView,
  onOpenTheme,
  onOpenGuide,
  onClaimedChest,
}: ChallengeFloatingRailProps) {
  const { i18n } = useTranslation()
  const english = i18n.language.startsWith('en')
  const copy = (zh: string, en: string) => (english ? en : zh)

  const isWideDesktop = useIsWideDesktop()
  const [drawerOpen, setDrawerOpen] = useState(false)

  const timezone = learnerTimezone()
  const today = useToday(timezone)
  const goalDate = useToday(timezone)
  const goalMinutes = learnerDailyGoalMinutes()
  const weeklyGoal = learnerWeeklyGoalSessions()
  const username = currentSessionUsername() ?? 'guest'

  const goal = usePracticeGoal(username, goalDate, timezone, sessionRevision)
  const unsavedSeconds = unsavedPracticeGoalSeconds(username, goalDate, timezone)
  const todaySeconds = goal.seconds
  const todayMinutes = Math.floor(todaySeconds / 60)
  const checkedIn = progress.checkIns.some((item) => item.date === today)

  const [scoreViewedToday, setScoreViewedToday] = useState(false)
  useEffect(() => {
    let active = true
    void getRecord<{ id: string; dates?: string[] }>('settings', P13_SCORE_VIEWED_RECORD)
      .then((saved) => {
        if (active) setScoreViewedToday(Boolean(saved?.dates?.includes(today)))
      })
      .catch(() => {
        if (active) setScoreViewedToday(false)
      })
    return () => {
      active = false
    }
  }, [today, view, sessionRevision])

  const [sessionRecords, setSessionRecords] = useState<SessionRecordLite[]>([])
  useEffect(() => {
    let active = true
    void getAllRecords<SessionRecordLite>('sessions')
      .then((records) => {
        if (active) setSessionRecords(records)
      })
      .catch(() => {
        if (active) setSessionRecords([])
      })
    return () => {
      active = false
    }
  }, [goalDate, timezone, sessionRevision, view])

  const [shieldRecord, setShieldRecord] = useState<StreakShieldRecord | null>(null)
  useEffect(() => {
    let active = true
    void loadStreakShieldRecord().then((record) => {
      if (active) setShieldRecord(record)
    })
    return () => {
      active = false
    }
  }, [])

  const shieldStatus = resolveStreakShield(progress.checkIns, shieldRecord ?? undefined, today)
  useEffect(() => {
    if (!shieldRecord) return
    if (shieldStatus.justSpent || shieldStatus.recovered) {
      saveStreakShieldRecord(shieldStatus.record)
    }
    if (
      shieldStatus.record !== shieldRecord &&
      (shieldStatus.record.activeGap !== shieldRecord.activeGap ||
        shieldStatus.record.protectedDates.join(',') !== shieldRecord.protectedDates.join(','))
    ) {
      setShieldRecord(shieldStatus.record)
    }
  }, [shieldRecord, shieldStatus.justSpent, shieldStatus.recovered, shieldStatus.record]) // eslint-disable-line react-hooks/exhaustive-deps

  // Close mobile/tablet drawer automatically if user switches away from home
  useEffect(() => {
    if (view !== 'home') setDrawerOpen(false)
  }, [view])

  const hasPracticeToday =
    sessionRecords.some((record) => record.date === today && (record.seconds ?? 0) > 0) || unsavedSeconds > 0
  const scoreStepDone = scoreViewedToday || todaySeconds > 0 || hasPracticeToday
  const timerStepDone = todaySeconds >= goalMinutes * 60
  const stepsDone = [scoreStepDone, timerStepDone, checkedIn].filter(Boolean).length
  const timerPercent = goalMinutes > 0 ? Math.min(100, Math.round((todaySeconds / (goalMinutes * 60)) * 100)) : 0

  const daySeconds = daySecondsMap(sessionRecords)
  const weekMinutes = Math.round((weekSeconds(daySeconds, goalDate) + unsavedSeconds) / 60)
  const monthBest = monthBestDayMinutes(daySeconds, goalDate)
  const currentWeekStart = weekStartIso(today)
  const weeklyCount = progress.checkIns.filter((item) => weekStartIso(item.date) === currentWeekStart).length
  const showEligible = weeklyCount >= weeklyGoal
  const weeklyPercent = weeklyGoal > 0 ? Math.min(100, Math.round((weeklyCount / weeklyGoal) * 100)) : 0

  const go = (target: View) => {
    setDrawerOpen(false)
    onView(target)
  }

  const renderChallengeCards = () => (
    <div className="duo-rail-stack">
      {/* Daily Quests Card */}
      <section className="duo-rail-card" aria-label={copy('日挑战', 'Daily Quests')}>
        <header className="duo-rail-card-head">
          <span className="duo-rail-card-title">
            <LightningBoltBadgeIcon />
            <b>{copy('日挑战', 'Daily Quests')}</b>
          </span>
          <span className="duo-rail-badge-orange">{stepsDone}/3</span>
        </header>

        <ol className="duo-quest-list">
          <li className={`duo-quest-item${scoreStepDone ? ' is-done' : ''}`}>
            <span className="duo-quest-icon tone-sky" aria-hidden="true">
              {scoreStepDone ? <Check size={16} strokeWidth={3} /> : <BookOpen size={16} />}
            </span>
            <div className="duo-quest-body">
              <div className="duo-quest-row">
                <b>{copy('看曲谱热身', 'Read today’s score')}</b>
                <span>{scoreStepDone ? '1/1' : '0/1'}</span>
              </div>
              <div className="duo-quest-progress-wrap" aria-hidden="true">
                <div className="duo-quest-bar">
                  <i style={{ width: scoreStepDone ? '100%' : '0%' }} />
                </div>
                <QuestEndCapChest done={scoreStepDone} />
              </div>
            </div>
          </li>

          <li className={`duo-quest-item${timerStepDone ? ' is-done' : ''}`}>
            <span className="duo-quest-icon tone-green" aria-hidden="true">
              {timerStepDone ? <Check size={16} strokeWidth={3} /> : <Guitar size={16} />}
            </span>
            <div className="duo-quest-body">
              <div className="duo-quest-row">
                <b>{copy(`专注练琴 ${goalMinutes} 分钟`, `Practice ${goalMinutes} min`)}</b>
                <span>
                  {Math.min(todayMinutes, goalMinutes)}/{goalMinutes}m
                </span>
              </div>
              <div className="duo-quest-progress-wrap" aria-hidden="true">
                <div className="duo-quest-bar">
                  <i style={{ width: `${timerPercent}%` }} />
                </div>
                <QuestEndCapChest done={timerStepDone} />
              </div>
            </div>
          </li>

          <li className={`duo-quest-item${checkedIn ? ' is-done' : ''}`}>
            <span className="duo-quest-icon tone-gold" aria-hidden="true">
              {checkedIn ? <Check size={16} strokeWidth={3} /> : <Stamp size={16} />}
            </span>
            <div className="duo-quest-body">
              <div className="duo-quest-row">
                <b>{copy('完成今日打卡', 'Complete check-in')}</b>
                <span>{checkedIn ? '1/1' : '0/1'}</span>
              </div>
              <div className="duo-quest-progress-wrap" aria-hidden="true">
                <div className="duo-quest-bar">
                  <i style={{ width: checkedIn ? '100%' : '0%' }} />
                </div>
                <QuestEndCapChest done={checkedIn} />
              </div>
            </div>
          </li>
        </ol>

        <button type="button" className="duo-rail-cta-btn" onClick={() => go('practice')}>
          <Guitar size={16} aria-hidden="true" />
          <span>{checkedIn ? copy('再去练一会儿', 'Practice more') : copy('前往练习室完成挑战', 'Go to Practice Room')}</span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>

        <div className="duo-rail-chest-wrap">
          <ChestEntryCard
            goalProgress={{ todaySeconds, goalMinutes }}
            onGoPractice={() => go('practice')}
            onClaimed={() => onClaimedChest?.()}
          />
        </div>
      </section>

      {/* Special Challenge Card */}
      <section className="duo-rail-card" aria-label={copy('特别挑战', 'Special Challenge')}>
        <header className="duo-rail-card-head">
          <span className="duo-rail-card-title">
            <PartyPopper size={18} className="duo-icon-grape" aria-hidden="true" />
            <b>{copy('特别挑战', 'Special Challenge')}</b>
          </span>
          <span className="duo-rail-badge-purple">
            {weeklyCount}/{weeklyGoal}
          </span>
        </header>

        {showEligible ? (
          <section className="sd-panel p13-show-card" aria-label={copy('本周登台荣耀', 'Weekly Stage Celebration')}>
            <div className="section-kicker">
              <PartyPopper size={17} aria-hidden="true" />
              <span>{copy('每周练琴登台挑战 · 已达成', 'Weekly Stage Challenge · Done')}</span>
            </div>
            <div className="p13-show-stage">
              <span className="p13-show-spotlight" aria-hidden="true" />
              <img
                className="p13-show-avatar"
                src={protagonist.asset}
                alt={`${protagonist.name}${copy('登台喝彩', ' on stage')}`}
              />
              <span className="p13-show-platform" aria-hidden="true" />
            </div>
            <p className="p13-show-text">
              {copy(
                `这周打卡 ${weeklyCount} / ${weeklyGoal} 次，练了 `,
                `Checked in ${weeklyCount} / ${weeklyGoal} times this week with `,
              )}
              <b>{copy(`${weekMinutes} 分钟`, `${weekMinutes} min`)}</b>
              {copy(`——${protagonist.name}为你登台喝彩！`, ` — ${protagonist.name} cheers for you!`)}
            </p>
            <button type="button" className="primary wide" onClick={() => go('growth')}>
              <Sparkles size={16} aria-hidden="true" />
              {copy('查看排行与奖杯', 'View Leaderboard & Trophies')}
            </button>
            <p className="p13-show-note">
              <small>
                {copy('前往荣耀殿堂查看你的最新小队排位与成就徽章。', 'Check your squad rank and badges in the Trophy Hall.')}
              </small>
            </p>
          </section>
        ) : (
          <div className="duo-special-poster-box">
            <div className="duo-quest-row">
              <b>{copy('每周练琴登台挑战', 'Weekly Stage Challenge')}</b>
              <span>
                {weeklyCount}/{weeklyGoal} {copy('次打卡', 'days')}
              </span>
            </div>
            <div className="duo-quest-progress-wrap" aria-hidden="true">
              <div className="duo-quest-bar is-purple">
                <i style={{ width: `${weeklyPercent}%` }} />
              </div>
              <QuestEndCapChest done={showEligible} tone="purple" />
            </div>
            <p className="duo-special-sub">
              {copy(
                `本周已累计练习 ${weekMinutes} 分钟，达成周目标解锁专属登台庆典！`,
                `${weekMinutes} min practiced this week. Reach your goal to unlock the show stage!`,
              )}
            </p>
            <button type="button" className="duo-rail-link-row" onClick={() => go('growth')}>
              <Sparkles size={16} className="duo-icon-grape" aria-hidden="true" />
              <span>{copy('查看排行与奖杯', 'View Leaderboard & Trophies')}</span>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          </div>
        )}

        <div className="duo-rail-streak-wrap">
          <StreakPanel
            streak={shieldStatus.streak}
            alive={shieldStatus.alive}
            weekMinutes={weekMinutes}
            monthBest={monthBest}
            shieldAvailable={shieldStatus.shieldAvailable}
            shieldActiveGap={shieldStatus.activeGap}
            recoveryCheckIns={shieldStatus.recoveryCheckIns}
            recoveryDays={STREAK_SHIELD_RECOVERY_DAYS}
          />
        </div>

        <button type="button" className="duo-rail-link-row" onClick={() => go('calendar')}>
          <CalendarDays size={16} className="duo-icon-sky" aria-hidden="true" />
          <span>{copy('练习日历与补卡', 'Practice Calendar & Makeup')}</span>
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </section>
    </div>
  )

  // Desktop (>=1160px): Sticky right rail (<aside className="app-rail">)
  if (isWideDesktop) {
    return (
      <aside className="app-rail" aria-label={copy('挑战与连胜栏', 'Quests & Streak Rail')}>
        <div className="app-rail-inner">
          <div className="duo-rail-top-stats" aria-label={copy('连胜与积分', 'Streak and Points')}>
            <button
              type="button"
              className="duo-user-progress-pill is-streak"
              title={copy('连续打卡天数 · 点击查看练习日历', 'Day streak · View calendar')}
              onClick={() => go('calendar')}
            >
              <DuoStreakFlameSvg size={20} />
              <b>{progress.streak}</b>
            </button>
            <button
              type="button"
              className="duo-user-progress-pill is-points"
              title={copy('当前积分 · 点击前往商城', 'Points · Open shop')}
              onClick={() => go('shop')}
            >
              <DuoPointsStarSvg size={20} />
              <b>{progress.points}</b>
            </button>
            {onOpenGuide && (
              <button
                type="button"
                className="duo-rail-util-btn"
                aria-label={copy('新手玩法引导', 'Beginner guide')}
                title={copy('打开 3 步新手引导', 'Open 3-step guide')}
                onClick={onOpenGuide}
              >
                <Compass size={16} aria-hidden="true" />
                <span>{copy('引导', 'Guide')}</span>
              </button>
            )}
            {onOpenTheme && (
              <button
                type="button"
                className="duo-rail-theme-btn"
                aria-label="个性化主题"
                title="个性化主题与画布风格"
                onClick={onOpenTheme}
              >
                <Palette size={16} aria-hidden="true" />
                <span>{copy('主题', 'Theme')}</span>
              </button>
            )}
          </div>
          {renderChallengeCards()}
        </div>
      </aside>
    )
  }

  // Mobile & Tablet (<1160px): ZERO occlusion rule — ONLY render on view === 'home'!
  if (view !== 'home') {
    return null
  }

  return (
    <>
      <button
        type="button"
        className="duo-challenge-fab duo-rail-fab"
        aria-label={copy(`今日挑战 ${stepsDone}/3`, `Daily Quests ${stepsDone}/3`)}
        onClick={() => setDrawerOpen(true)}
      >
        <GoldenChestFabIcon />
        <span className="duo-challenge-fab-badge" aria-hidden="true">
          {stepsDone}/3
        </span>
      </button>

      {drawerOpen && (
        <AppDialog
          label={copy('今日挑战与特别挑战', 'Daily & Special Quests')}
          onClose={() => setDrawerOpen(false)}
          overlayClassName="duo-challenge-drawer-overlay"
        >
          <div
            className="duo-challenge-drawer-sheet"
            onClick={(event) => {
              event.stopPropagation()
            }}
          >
            <div className="duo-challenge-drawer-head">
              <h2>{copy('今日挑战与特别挑战', 'Daily & Special Quests')}</h2>
              <button
                type="button"
                className="duo-challenge-drawer-close"
                aria-label={copy('关闭挑战面板', 'Close quests panel')}
                onClick={() => setDrawerOpen(false)}
              >
                <X size={20} aria-hidden="true" />
              </button>
            </div>
            <div className="duo-challenge-drawer-body">{renderChallengeCards()}</div>
          </div>
        </AppDialog>
      )}
    </>
  )
}
