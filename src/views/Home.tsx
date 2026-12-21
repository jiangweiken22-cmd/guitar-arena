import { usePracticeGoal } from '../lib/practiceGoal'
import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, Compass, Guitar, Sparkles } from 'lucide-react'
import { type Progress } from '../domain/progress'
import { unsavedPracticeGoalSeconds } from '../lib/practiceTimer'
import { unlockGuitarAudio } from '../lib/guitarAudio'
import { CoachTour } from '../components/CoachTour'
import { DuolingoLearningPath } from '../components/guitar/DuolingoLearningPath'
import { GuitarPlaygroundModal } from '../components/guitar/GuitarPlaygroundModal'
import { PracticeToolboxDrawer, type PracticeToolboxTab } from '../components/guitar/PracticeToolboxDrawer'
import { DuolingoOnboardingCard, useHomeOnboardingGuide } from '../components/onboarding/DuolingoOnboardingCard'
import { getRecord, getAllRecords } from '../lib/db'
import { currentSessionUsername } from '../domain/accounts'
import { DEFAULT_IP_STAGE_BACKGROUND_ID, DEFAULT_STAGE_BACKGROUND_ID, getStageBackground } from '../domain/avatar'
import { type StageReaction } from '../domain/stageReaction'
import { hydrateServerScore, pushSelectScore } from '../lib/api/scoreSync'
import { saveScoreWithHistory } from './shared'
import { fetchMyAssignments, type PracticeAssignmentView } from '../lib/api/teacher'
import type { ServerStats } from '../lib/api/progressSync'
import {
  type View,
  useToday,
  type StoredScore,
  adoptServerCurrentScore,
  type Celebration,
  learnerDailyGoalMinutes,
  learnerTimezone,
  P13_SCORE_VIEWED_RECORD,
  type SessionRecordLite,
  StageScene,
  useProtagonistPresentation,
} from './shared'
import './home.css'
import '../components/progress/weekly-progress-summary.css'

export function recentDays(today: string) {
  return Array.from({ length: 7 }, (_, index) => {
    const value = new Date(`${today}T12:00:00Z`)
    value.setUTCDate(value.getUTCDate() - (6 - index))
    return value.toISOString().slice(0, 10)
  })
}

function UnitTunerIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 3L19 19H5L12 3Z" fill="#FFC800" stroke="#E5B400" strokeWidth="1.6" strokeLinejoin="round" />
      <line x1="12" y1="7" x2="15.5" y2="15.5" stroke="#4B4B4B" strokeWidth="2.2" strokeLinecap="round" />
      <circle cx="14.2" cy="12.2" r="2.1" fill="#FF9600" />
    </svg>
  )
}

function UnitBookScoreIcon() {
  return (
    <svg width="20" height="20" viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <rect x="3.5" y="4" width="17" height="16" rx="3.5" fill="#1CB0F6" />
      <rect x="6.5" y="7.2" width="11" height="2" rx="1" fill="#FFFFFF" />
      <rect x="6.5" y="11" width="8.5" height="2" rx="1" fill="#DDF4FF" />
      <circle cx="15.5" cy="15.5" r="2" fill="#FFC800" />
    </svg>
  )
}

export function Home({
  progress,
  onView,
  celebration,
  onCelebrationDone,
  onChangeScore,
  onOpenTour,
}: {
  progress: Progress
  update: (next: Progress) => void
  onView: (view: View) => void
  celebration: Celebration | null
  onCelebrationDone: () => void
  stageReaction: StageReaction | null
  onChangeScore: () => void
  onMakeShowPoster?: () => void
  onOpenCharacters: () => void
  onOpenTour?: () => void
  serverStats?: ServerStats | null
}) {
  const { t, i18n } = useTranslation()
  const english = i18n.language.startsWith('en')
  const copy = (zh: string, en: string) => (english ? en : zh)

  const goalTimezone = learnerTimezone()
  const today = useToday(goalTimezone)
  const goalDate = useToday(goalTimezone)
  const todayCheckIn = progress.checkIns.find((item) => item.date === today)
  const done = Boolean(todayCheckIn)
  const username = currentSessionUsername()
  const goalMinutes = learnerDailyGoalMinutes()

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
  }, [today])

  const [burst, setBurst] = useState<Celebration | null>(null)
  useEffect(() => {
    if (!celebration) return
    setBurst(celebration)
    onCelebrationDone()
  }, [celebration, onCelebrationDone])

  useEffect(() => {
    if (!burst) return
    const timer = window.setTimeout(() => setBurst(null), 2400)
    return () => window.clearTimeout(timer)
  }, [burst])

  const [piece, setPiece] = useState<{ title: string } | null>(null)
  useEffect(() => {
    const activeUser = currentSessionUsername()
    let cancelled = false
    const loadCurrentPiece = async () => {
      const saved = await getRecord<StoredScore>('scores', 'current').catch(() => undefined)
      if (cancelled || currentSessionUsername() !== activeUser) return
      setPiece(saved ? { title: saved.title } : null)
    }
    void loadCurrentPiece()
    void adoptServerCurrentScore(activeUser)
      .then((adopted) => {
        if (adopted) void loadCurrentPiece()
      })
      .catch(() => {
        /* Keep local piece when offline */
      })
    return () => {
      cancelled = true
    }
  }, [])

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
  }, [goalDate, goalTimezone])

  const unsavedGoalSeconds = unsavedPracticeGoalSeconds(username ?? 'guest', goalDate, goalTimezone)
  const hasPracticeToday =
    sessionRecords.some((record) => record.date === today && (record.seconds ?? 0) > 0) || unsavedGoalSeconds > 0
  const goal = usePracticeGoal(username ?? 'guest', goalDate, goalTimezone)
  const todayTotalSeconds = goal.seconds
  const todayMinutes = Math.floor(todayTotalSeconds / 60)
  const scoreReady = scoreViewedToday || todayTotalSeconds > 0 || hasPracticeToday
  const todayQuest = [scoreReady, todayTotalSeconds >= goalMinutes * 60, done]
  const todayQuestDone = todayQuest.filter(Boolean).length
  const makeupDays = recentDays(today).filter(
    (date) => date < today && !progress.checkIns.some((checkIn) => checkIn.date === date),
  )

  const [assignments, setAssignments] = useState<PracticeAssignmentView[]>([])
  useEffect(() => {
    let active = true
    void fetchMyAssignments()
      .then((items) => {
        if (active) setAssignments(items)
      })
      .catch(() => {
        if (active) setAssignments([])
      })
    return () => {
      active = false
    }
  }, [])
  const pendingAssignments = assignments.filter((item) => item.status === 'pending' || item.status === 'expired')

  const [taskError, setTaskError] = useState('')
  const [openingTask, setOpeningTask] = useState(false)
  const startAssignment = async () => {
    if (openingTask) return
    setTaskError('')
    setOpeningTask(true)
    try {
      const scoreId = pendingAssignments[0]?.scoreId
      if (scoreId) {
        const score = await hydrateServerScore(scoreId)
        if (currentSessionUsername() !== username) return
        if (!score?.draft) {
          throw new Error(copy('暂时无法打开老师的曲谱，请重试。', 'Unable to open the assigned score. Please retry.'))
        }
        const selected = { ...score, id: 'current', serverOnly: undefined } as StoredScore
        await saveScoreWithHistory(selected)
        await pushSelectScore(selected)
      }
      if (currentSessionUsername() === username) onView('practice')
    } catch (error) {
      if (currentSessionUsername() === username) {
        setTaskError(
          error instanceof Error ? error.message : copy('选谱失败，请重试。', 'Unable to open this score. Please retry.'),
        )
      }
    } finally {
      if (currentSessionUsername() === username) setOpeningTask(false)
    }
  }

  const [greeting, setGreeting] = useState(0)
  const [stageExpanded, setStageExpanded] = useState(false)
  const [playgroundTab, setPlaygroundTab] = useState<'strings' | 'chords' | 'rhythm' | null>(null)
  const [toolboxOpen, setToolboxOpen] = useState(false)
  const [toolboxTab, setToolboxTab] = useState<PracticeToolboxTab>('tuner')
  const [localTourOpen, setLocalTourOpen] = useState(false)

  const protagonist = useProtagonistPresentation(progress)
  const storedStageId = progress.stageBgId ?? DEFAULT_STAGE_BACKGROUND_ID
  const homeStageId =
    username !== 'ken' && storedStageId === DEFAULT_STAGE_BACKGROUND_ID ? DEFAULT_IP_STAGE_BACKGROUND_ID : storedStageId
  const homeHeroFlat = !getStageBackground(homeStageId)?.asset
  const homeThemeClass = homeHeroFlat ? 'home-theme-flat' : 'home-theme-scene'

  const unitPieceLabel = piece?.title
    ? piece.title
    : copy(`${protagonist.name}的练习时间`, `${protagonist.name}’s practice`)

  const shouldDefaultOpenGuide = progress.checkIns.length === 0 || (todayMinutes === 0 && !done)
  const guide = useHomeOnboardingGuide(username, shouldDefaultOpenGuide)

  const openTunerDrawer = () => {
    unlockGuitarAudio()
    setToolboxTab('tuner')
    setToolboxOpen(true)
  }

  const handleOpenTour = () => {
    if (onOpenTour) onOpenTour()
    else setLocalTourOpen(true)
  }

  return (
    <main className={`view-home page home-page duo-v6-home ${homeThemeClass}`}>
      <div className="home-page-greeting sr-only">
        <b>{t('app.topbarGreeting')}</b>
        <span>{t('app.topbarSubcopy')}</span>
      </div>

      <div className="home-layout duo-v6-home-layout">
        <section
          className={`sd-hero home-practice-card home-area-hero duo-v6-hero${homeHeroFlat ? ' home-hero-flat' : ' home-hero-scene'}${todayQuestDone === todayQuest.length ? ' home-quest-complete' : ''}`}
          aria-labelledby="home-practice-title"
          data-quest-progress={`${todayQuestDone}/${todayQuest.length}`}
        >
          <span id="home-practice-title" className="sr-only">
            今日练习
          </span>
          <div className="sr-only" aria-label={`今日任务进度 ${todayQuestDone} / ${todayQuest.length}`} />

          {/* Layer 1: Sticky Colored 3D Duolingo UnitBanner */}
          <header className="home-unit-header duo-v6-unit-banner duo-unit-banner">
            <div className="home-unit-title-group">
              <div className="duo-v6-unit-eyebrow-row">
                <span className="home-unit-badge">{copy('阶段 1 · 每日闯关', 'UNIT 1 · DAILY QUEST')}</span>
                <span className="duo-v6-unit-goal-chip">
                  {done
                    ? copy(`已打卡 · ${todayMinutes}m`, `Done · ${todayMinutes}m`)
                    : copy(`今日目标 ${todayMinutes}/${goalMinutes}m`, `Goal ${todayMinutes}/${goalMinutes}m`)}
                </span>
              </div>
              <h1 className="sd-hero-motto" aria-label="每天，听见一点进步">
                <span>{unitPieceLabel}</span>
              </h1>
            </div>

            <div className="duo-v6-unit-actions">
              {!guide.open && (
                <button
                  type="button"
                  className="duo-v6-unit-guide-pill"
                  aria-label={copy('新手引导', 'Starter Guide')}
                  title={copy('展开新手三步闯关引导', 'Show 3-step starter guide')}
                  onClick={guide.reopen}
                >
                  <Compass size={15} aria-hidden="true" />
                  <span>{copy('新手引导', 'Guide')}</span>
                </button>
              )}

              <button
                type="button"
                className="duo-v6-unit-btn"
                onClick={openTunerDrawer}
              >
                <UnitTunerIcon />
                <span>{copy('调音·节拍', 'Tuner & Beat')}</span>
              </button>

              <button
                type="button"
                className="duo-v6-unit-btn"
                aria-label={copy('练习', 'Practice')}
                title={copy('打开完整曲谱与计时练习室', 'Open full score & timer practice room')}
                onClick={() => onView('practice')}
              >
                <UnitBookScoreIcon />
                <span>{copy('练习室', 'Practice')}</span>
              </button>
            </div>
          </header>

          {/* Layer 2: Interactive 3-Step Guided Onboarding Banner */}
          {guide.open && (
            <DuolingoOnboardingCard
              todayMinutes={todayMinutes}
              goalMinutes={goalMinutes}
              scoreViewed={scoreViewedToday}
              checkedIn={done}
              hasPracticeToday={hasPracticeToday}
              onOpenTuner={openTunerDrawer}
              onGoPractice={() => onView('practice')}
              onOpenChestOrSpirits={() => onView(done ? 'growth' : 'spiritCards')}
              onOpenTour={handleOpenTour}
              onDismiss={guide.dismiss}
            />
          )}

          {pendingAssignments[0] && (
            <section className="adventure-assignment duo-v6-assignment" aria-label="今日任务">
              <div className="duo-v6-assignment-copy">
                <b>{copy('老师布置任务', 'Teacher Quest')}</b>
                <span>{pendingAssignments[0].text}</span>
              </div>
              <div className="adventure-assignment-actions">
                <button
                  type="button"
                  className="quiet home-chip-btn"
                  disabled={openingTask}
                  onClick={() => void startAssignment()}
                >
                  {openingTask ? copy('正在准备…', 'Preparing…') : copy('练这首曲子', 'Open piece')}
                </button>
              </div>
              {taskError && <p role="alert">{taskError}</p>}
            </section>
          )}

          {/* Layer 3: Centered Sinuous 3D Puck Path + Folded Optional Companion Stage Footer */}
          <div className="home-world-canvas duo-v6-world-stage">
            <div className="home-world-path duo-v6-path-col">
              <DuolingoLearningPath
                goalMinutes={goalMinutes}
                todayMinutes={todayMinutes}
                scoreViewed={scoreViewedToday}
                checkedIn={done}
                hasPracticeToday={hasPracticeToday}
                pieceTitle={piece?.title}
                companionAsset={protagonist.asset}
                companionName={protagonist.name}
                onOpenPlayground={(tab) => setPlaygroundTab(tab)}
                onGoPractice={() => onView('practice')}
                onOpenSpirits={() => onView('spiritCards')}
                onOpenChest={() => onView('growth')}
                onOpenCalendar={() => onView('calendar')}
                onChangeScore={onChangeScore}
              />
            </div>

            <div className="duo-v6-stage-footer">
              <button
                type="button"
                className="duo-v6-stage-toggle"
                aria-expanded={stageExpanded}
                onClick={() => setStageExpanded((open) => !open)}
              >
                <Guitar size={15} aria-hidden="true" />
                <span>
                  {stageExpanded
                    ? copy('收起琴房小舞台', 'Hide Music Stage')
                    : copy(`${protagonist.name}的琴房小舞台`, `${protagonist.name}’s Music Stage`)}
                </span>
                {stageExpanded ? <ChevronUp size={15} aria-hidden="true" /> : <ChevronDown size={15} aria-hidden="true" />}
              </button>

              <div
                className={`home-hero-art duo-v6-companion-frame home-companion-stage${stageExpanded ? ' is-expanded' : ' is-folded'}`}
                onClick={() => setGreeting((value) => value + 1)}
                title={copy('点点伙伴打气', 'Tap companion to cheer')}
              >
                <div className="duo-v6-stage-caption" aria-hidden="true">
                  <Guitar size={13} aria-hidden="true" />
                  <span>{copy('琴房小舞台 · 点点互动', 'Music Stage · Tap to cheer')}</span>
                </div>
                {greeting > 0 && (
                  <p className="adventure-bubble" role="status">
                    {greeting % 2
                      ? copy('拨根弦试试看！', 'Pluck a string!')
                      : copy('今天一起拿星星！', 'Let’s earn stars today!')}
                  </p>
                )}
                <StageScene
                  progress={progress}
                  className="sd-hero-scene"
                  withDecorations
                  showAppearance={false}
                  showBackground={!homeHeroFlat}
                  reaction={null}
                  coverFit={true}
                  coverFocus={{ x: 0.64, y: 0.5 }}
                  visibleHeightTarget={homeHeroFlat ? 0.7 : 0.78}
                />
              </div>
            </div>
          </div>

          {burst && (
            <div className="checkin-celebration" role="status" aria-live="polite" key={burst.id}>
              <span className="celebration-phrase">
                <Sparkles size={15} />
                {burst.phrase}
              </span>
              <span className="fireflies" aria-hidden="true">
                {Array.from({ length: 12 }, (_, index) => (
                  <i key={index} />
                ))}
              </span>
            </div>
          )}
        </section>

        <section className="sr-only" aria-label="本周练习">
          {makeupDays.length > 0 && (
            <div className="home-week-makeup">
              <button type="button" tabIndex={-1} onClick={() => onView('calendar')}>
                选择补卡日期
              </button>
            </div>
          )}
        </section>
      </div>

      {/* Layer 4: On-Demand Practice Toolbox Drawer, Sound Lab & Standalone CoachTour */}
      {toolboxOpen && (
        <PracticeToolboxDrawer
          open={toolboxOpen}
          defaultTab={toolboxTab}
          username={username ?? undefined}
          onClose={() => setToolboxOpen(false)}
          onOpenSoundLab={() => {
            setToolboxOpen(false)
            setPlaygroundTab('strings')
          }}
        />
      )}

      {playgroundTab !== null && (
        <GuitarPlaygroundModal
          open={playgroundTab !== null}
          initialTab={playgroundTab ?? 'strings'}
          onClose={() => setPlaygroundTab(null)}
          onStartPractice={() => {
            setPlaygroundTab(null)
            onView('practice')
          }}
        />
      )}

      {localTourOpen && (
        <CoachTour
          open={localTourOpen}
          onClose={() => setLocalTourOpen(false)}
          onNavigate={(target) => onView(target)}
          onOpenTuner={openTunerDrawer}
          protagonistName={protagonist.name}
          protagonistAsset={protagonist.asset}
        />
      )}
    </main>
  )
}
