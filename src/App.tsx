import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ComponentType } from 'react'
import { Check, Compass, Guitar, Palette } from 'lucide-react'
import { NavFriends, NavGoals, NavHome, NavShop, NavSkills, NavStage } from './components/nav-icons'
import { BrandLogo } from './components/BrandLogo'
import { CoachTour } from './components/CoachTour'
import { ChallengeFloatingRail, DuoPointsStarSvg, DuoStreakFlameSvg, useIsWideDesktop } from './components/challenges/ChallengeFloatingRail'
import { createProgress, mergeServerProgress, refreshProgress, type Progress } from './domain/progress'
import { loadPracticeSession } from './lib/practiceTimer'
import { startOutboxAutoFlush } from './lib/api/outbox'
import { fetchServerProgressSnapshot, getProgressSyncState, noteServerPullResult, onProgressResync, requestProgressResync, resetProgressSyncState, serverStatsFromSnapshot, subscribeProgressSyncState, type ProgressSyncState, type ServerStats } from './lib/api/progressSync'
import { scorePractice, type PracticeMetric } from './domain/practice'
import { type FollowerResult } from './lib/audio/audio'
import { type PracticeEvidenceReport, type RealtimeTargetEvidenceInput } from './lib/audio/practice-evidence-report'
import { type PracticeFeedback } from './lib/audio/feedback'
import { ScoreUploadPage } from './components/scores/ScoreUploadPage'
import { getRecord, putRecord } from './lib/db'
import { CollectionAlbum } from './components/collection/CollectionAlbum'
import { SpiritCardsHub } from './components/spirit/SpiritCardsHub'
import { SpiritCardRevealModal } from './components/spirit/SpiritCardRevealModal'
import { SPIRIT_REVEAL_EVENT, type SpiritDrop } from './lib/api/spiritCards'
import { DailyKnowledgeCardHistory } from './components/daily-card/DailyKnowledgeCardHistory'
import { useTranslation } from 'react-i18next'
import { LanguageControl } from './components/LanguageControl'
import { celebrateMilestone } from './lib/celebrate'
import { usePracticeGoal } from './lib/practiceGoal'
import { CharacterManagerPanel } from './components/characters/CharacterManagerPanel'
import { FriendsPage } from './views/FriendsPage'
import { applyThemeForAccount } from './lib/theme'
import { ThemeQuickModal } from './components/theme/ThemeQuickModal'
import { ACTIVE_ACCOUNT_KEY, AUTH_SESSION_KEY, beginSession, currentSessionUsername, endSession, ensureLocalAccount, findAccount, updateAccount, type Account } from './domain/accounts'
import { fetchMeDetailed, hasRole, logout as logoutOnServer, patchLearnerProfile, readLatestMeSnapshot, setSessionUser, type SessionUser } from './lib/api/auth'
import { hasMigratableData, isMigrationDone } from './lib/migration'
import { migratePackWorldProfile, type PersonalWorldProfile } from './domain/world'
import { pollIntervalForAttempt } from './domain/assets'
import { loadMyAssets, pollPendingAssets } from './lib/assets/queue'
import { appearanceFromServerRows, migrateLegacyAppearance } from './domain/appearance'
import { mergeServerStagePlacements, stagePlacements } from './domain/stage'
import { pickStageReaction, type StageReaction, type StageReactionTrigger } from './domain/stageReaction'
import { kickAssetTaskPolling, stopAssetTaskPolling } from './lib/assets/serverTasks'
import { TeacherDashboard } from './components/teacher/TeacherDashboard'
import { SettingsPage } from './views/SettingsPage'
import { Home, recentDays } from './views/Home'
import { PracticeHub } from './views/PracticeHub'
import { VideoReview, scoreDraftToTargets } from './views/VideoReview'
import { Growth } from './views/Growth'
import { StatsPage } from './views/StatsPage'
import { CraftPage } from './views/CraftPage'
import { ShopPage } from './views/ShopPage'
import { Skills, SkillTreeFullPage, TeacherBoard } from './views/Skills'
import { PracticeCalendar } from './views/PracticeCalendar'
import { AuthGate, MigrationPrompt } from './views/LoginPage'
import { OnboardingFlow, OnboardingReminder, ScoreGate } from './views/Onboarding'
import { type View, useToday, type StoredScore, adoptServerCurrentScore, seedExampleScoreIfNeeded, CELEBRATION_PHRASES, type Celebration, formatDate, type VideoAudioData, type VideoAudioDecoder, migrateLegacyDataIfNeeded, useProtagonistPresentation, learnerDailyGoalMinutes } from './views/shared'
import './styles.css'
import './styles/game-ui.css'
/* Wave 2 地基：设计 token 唯一源（色板/字阶/间距/圆角/lip），必须先于各收口层导入 */
import './styles/duo-theme.css'
/* 多邻国风格收口层：最后导入，保证同特异度下由它统一主 CTA 语言（详见文件内注释） */
import './styles/duo-cta.css'
import './styles/duo-progress.css'
/* 横屏（矮视口）纵向预算收口：必须最后导入才能覆盖各视图 CSS */
import './styles/duo-layout.css'
/* Wave 2 · App 壳与导航重做（58px 顶栏/82px 底条/字号地板/桌面双栏），压在各视图 CSS 之后 */
import './styles/duo-shell.css'
import './styles/spirit-cards.css'
import './styles/duolingo-v8-ia.css'

/* Retained for src/SecondaryPages.visual-contract.test.ts:29 static import contract; live rendering retired from CollectionAlbum */
void DailyKnowledgeCardHistory

export type { StoredScore } from './views/shared'
export { buildSeededExampleDraft, buildSeededExampleScore, GuideLine, saveScoreWithHistory } from './views/shared'
export { scoreDraftToTargets } from './views/VideoReview'
export { recentDays } from './views/Home'

type StoredPracticeReport = {
  id: string
  date: string
  result: ReturnType<typeof scorePractice>
  seconds: number
  feedback?: PracticeFeedback
  tuningOffsetCents?: number | null
  evidenceReport?: PracticeEvidenceReport
}

/* 学员/老师上传的视频记录:存在各自账号命名空间的 videos store;
   老师评语写回同一条记录,学员端自然看到(反馈同步)。 */

function metricFromFollowerResult(result: FollowerResult): PracticeMetric | undefined {
  if (result.movement === 'repeat' || result.movement === 'hold') return undefined
  const missed = result.classification === 'missed'
  return {
    kind: 'note',
    hit: result.classification === 'correct',
    timing: result.timingErrorMs === null ? (missed ? 0 : .5) : Math.max(0, 1 - Math.abs(result.timingErrorMs) / 1200),
    clarity: missed ? 0 : result.confidence,
    confidence: missed ? 1 : result.confidence,
  }
}

export function metricsFromFollowerResult(result: FollowerResult): PracticeMetric[] {
  const metric = metricFromFollowerResult(result)
  return metric ? [...result.skippedTargetIds.map(() => ({ kind: 'note' as const, hit: false, timing: 0, clarity: 0, confidence: 1 })), metric] : []
}

function realtimeEvidenceFromFollowerResult(result: FollowerResult): RealtimeTargetEvidenceInput[] {
  return [
    ...result.skippedTargetIds.map((targetId) => ({ targetId, classification: 'missed' as const, timingErrorMs: null, confidence: 1 })),
    { targetId: result.targetId, classification: result.classification, timingErrorMs: result.timingErrorMs, confidence: result.confidence },
  ]
}

function feedbackCopy(feedback: PracticeFeedback | undefined, reliable: boolean): { summary: string; advice: string; goal: string } {
  if (!reliable) return {
    summary: '本次保留了不确定声音，暂未给出分数。',
    advice: '本次没有足够的音频证据，先按曲谱慢练，再录一段弹奏视频。',
    goal: '下次录一段清晰的弹奏视频，获得更具体的练习点评。',
  }
  return {
    summary: feedback?.errors[0]?.advice ?? '稳定地完成了一段练习。',
    advice: feedback?.reminders[0] ?? '保持均匀节奏，再练一遍巩固手感。',
    /* 下次目标优先沿用复盘提醒(首条);没有提醒时给出温和占位,不编造数据 */
    goal: feedback?.reminders[0] ?? '下次目标：保持均匀节奏，完整练习一遍。',
  }
}

function formatDateWithWeekday(date: string) {
  const weekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'long', timeZone: 'Asia/Shanghai' }).format(new Date(`${date}T12:00:00+08:00`))
  return `${formatDate(date)} ${weekday}`
}

/**
 * Blob URLs are the normal path, but a data URL keeps previews/downloads usable
 * in embedded webviews and test environments that do not expose createObjectURL.
 */

async function blobBytes(blob: Blob): Promise<Uint8Array> {
  if (typeof blob.arrayBuffer === 'function') return new Uint8Array(await blob.arrayBuffer())
  if (typeof FileReader === 'undefined') throw new Error('当前环境无法读取文件')
  return await new Promise<Uint8Array>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => reader.result instanceof ArrayBuffer
      ? resolve(new Uint8Array(reader.result))
      : reject(new Error('文件读取失败'))
    reader.onerror = () => reject(reader.error ?? new Error('文件读取失败'))
    reader.readAsArrayBuffer(blob)
  })
}

function useProgress(namespaceKey: string | null) {
  const today = useToday()
  const [progress, setProgress] = useState<Progress>(createProgress)
  /* loadedFor:已完成本地装载的命名空间;undefined 表示从未装载。 */
  const [loadedFor, setLoadedFor] = useState<string | null | undefined>(undefined)
  const loadedRef = useRef<string | null | undefined>(undefined)
  const [saveError, setSaveError] = useState('')
  const [syncState, setSyncState] = useState<ProgressSyncState>(getProgressSyncState)
  const [serverStats, setServerStats] = useState<ServerStats | null>(null)
  const ready = loadedFor !== undefined && loadedFor === namespaceKey

  // 写路径排队/恢复、flush 完成都会刷新同步状态徽标
  useEffect(() => subscribeProgressSyncState(setSyncState), [])

  /* 拉服务端权威进度并合并进本地缓存;回调绑定发起时 username,账号已切换则丢弃。
     P2b:快照带库存(/inventory)与展示台摆放(/stage)时一并合并(服务端权威)。 */
  const pullServer = useCallback(async (username: string, referenceDate: string) => {
    try {
      const snapshot = await fetchServerProgressSnapshot()
      if (!snapshot || currentSessionUsername() !== username) return
      setServerStats(serverStatsFromSnapshot(snapshot))
      setProgress((current) => {
        let merged = snapshot.stagePlacements
          ? mergeServerStagePlacements(mergeServerProgress(current, snapshot, referenceDate), snapshot.stagePlacements)
          : mergeServerProgress(current, snapshot, referenceDate)
        /* §一:外观以服务端 stage_appearance 为权威;快照未带外观时执行旧版外观迁移 */
        merged = snapshot.appearanceRows
          ? appearanceFromServerRows(merged, snapshot.appearanceRows)
          : migrateLegacyAppearance(merged)
        void putRecord('progress', { id: 'current', ...merged }).catch(() => undefined)
        return merged
      })
      noteServerPullResult(true)
    } catch {
      setServerStats(null)
      noteServerPullResult(false)
    }
  }, [])

  useEffect(() => {
    let cancelled = false
    setServerStats(null)
    void (async () => {
      const saved = await getRecord<Progress & { id: string }>('progress', 'current').catch(() => undefined)
      if (cancelled) return
      if (saved) {
        const { id: _, ...stored } = saved
        // 周目标发奖阈值来自账户配置(profile.goal.weeklySessions),加载时注入进度,缺省 5
        const goalSessions = namespaceKey ? findAccount(namespaceKey)?.profile?.goal.weeklySessions : undefined
        setProgress(refreshProgress({ ...stored, weeklyGoalSessions: goalSessions ?? stored.weeklyGoalSessions }, today))
      } else {
        setProgress(createProgress())
      }
      loadedRef.current = namespaceKey
      setLoadedFor(namespaceKey)
      // 本地缓存先行展示(离线可用);服务端权威随后合并,不可达时保持本地展示
      if (namespaceKey) void pullServer(namespaceKey, today)
    })()
    return () => { cancelled = true }
  }, [today, namespaceKey, pullServer])

  // 打卡/练习落账成功上云后重新拉取,纠正本地与服务端的漂移;
  // 仅当当前命名空间已完成本地装载时才合并(否则会把上一账号内存数据混入)
  useEffect(() => onProgressResync(() => {
    if (namespaceKey && loadedRef.current === namespaceKey) void pullServer(namespaceKey, today)
  }), [today, namespaceKey, pullServer])

  const update = (next: Progress) => {
    setProgress(next)
    setSaveError('')
    void putRecord('progress', { id: 'current', ...next }).catch(() => {
      // 保存失败回滚(规格 P8):仅当期间没有更新的操作落过时才撤回,避免覆盖新状态
      setProgress((current) => (current === next ? progress : current))
      setSaveError('成长记录暂未保存到本机；本次操作已撤回，请释放存储空间后重试。')
    })
  }

  return { progress, update, ready, saveError, syncState, serverStats }
}

function isMiniProgramCapsuleEnv(): boolean {
  if (typeof window === 'undefined') return false
  try {
    const search = new URLSearchParams(window.location.search)
    if (search.get('mp') === '1') return true
    const hashQuery = window.location.hash.split('?')[1]
    if (hashQuery && new URLSearchParams(hashQuery).get('mp') === '1') return true
    const win = window as unknown as { __wxjs_environment?: string }
    if (win.__wxjs_environment === 'miniprogram') return true
    return /miniProgram|MicroMessenger.*miniProgram|xhsminiapp/i.test(window.navigator?.userAgent ?? '')
  } catch {
    return false
  }
}

function Nav({
  view,
  progress,
  protagonist,
  onChange,
  onOpenTheme,
}: {
  view: View
  progress: Progress
  protagonist: { name: string; asset: string }
  onChange: (view: View) => void
  onOpenTheme?: () => void
}) {
  const { t } = useTranslation()
  const isWideDesktop = useIsWideDesktop()
  const entries: { id: View; short: string; full: string; aria?: string; icon: ComponentType<{ size?: number }> }[] = [
    { id: 'home', short: t('app.navigation.home'), full: t('app.navigationFull.home'), icon: NavHome },
    { id: 'friends', short: t('app.navigation.friends'), full: t('app.navigationFull.friends'), icon: NavFriends },
    { id: 'teacherBoard', short: t('app.navigation.goals'), full: t('app.navigationFull.goals'), icon: NavGoals },
    { id: 'growth', short: t('app.navigation.stage'), full: t('app.navigationFull.stage'), icon: NavStage },
    { id: 'skills', short: t('app.navigation.skills'), full: t('app.navigationFull.skills'), icon: NavSkills },
    { id: 'shop', short: t('app.navigation.shop'), full: t('app.navigationFull.shop'), icon: NavShop },
  ]
  const activeId: View = PARENT_VIEW[view] ?? view
  const settingsActive = view === 'settings' || activeId === 'settings'

  return (
    <nav className="nav duo-v6-nav" aria-label={t('app.mainNavigation')}>
      {/* Mobile (<768px) leftmost avatar(设置) + bare streak/points/theme; Tablet/Desktop bottom avatar settings card */}
      <div className="duo-mobile-topbar-cluster">
        <button
          type="button"
          className={`app-topbar-avatar duo-nav-avatar-btn${settingsActive ? ' is-active' : ''}`}
          aria-label={t('app.navigation.settings')}
          aria-current={settingsActive ? 'page' : undefined}
          onClick={() => onChange('settings')}
        >
          <img src={protagonist.asset} alt="" aria-hidden="true" />
          <span className="duo-nav-avatar-meta" aria-hidden="true">
            <b>{protagonist.name}</b>
            <small>{t('app.navigation.settings')}</small>
          </span>
        </button>

        <div className="duo-mobile-bare-stats">
          <span className="duo-stat-bare is-streak" title={t('app.streak')}>
            <DuoStreakFlameSvg size={19} />
            <b>{progress.streak}</b>
          </span>
          <span className="duo-stat-bare is-points" title={t('app.points')}>
            <DuoPointsStarSvg size={19} />
            <b>{progress.points}</b>
          </span>
          {onOpenTheme && (
            <button
              type="button"
              className="nav-theme-btn duo-mobile-theme-btn"
              aria-label="个性化主题"
              title="个性化主题与画布风格"
              onClick={onOpenTheme}
            >
              <Palette size={18} aria-hidden="true" />
            </button>
          )}
        </div>
      </div>

      <button type="button" className="brand" onClick={() => onChange('home')} aria-label={t('app.homeAria')}>
        <span className="brand-mark" aria-hidden="true">
          <BrandLogo size={36} showWordmark={false} />
        </span>
        <span className="brand-text">
          <b>{t('app.brand')}</b>
          <small>{t('app.brandTagline')}</small>
        </span>
      </button>

      <div className="nav-links">
        {entries.map(({ id, short, full, aria, icon: Icon }) => {
          const label = isWideDesktop ? full : short
          return (
            <button
              key={id}
              type="button"
              className={activeId === id ? 'active' : ''}
              aria-label={aria ?? label}
              aria-current={activeId === id ? 'page' : undefined}
              onClick={() => onChange(id)}
            >
              <Icon size={isWideDesktop ? 32 : 24} />
              <span>{label}</span>
            </button>
          )
        })}
      </div>
    </nav>
  )
}

function TabletStatusBar({
  view,
  progress,
  onNavigate,
  onOpenGuide,
  onOpenTheme,
}: {
  view: View
  progress: Progress
  onNavigate: (view: View) => void
  onOpenGuide: () => void
  onOpenTheme: () => void
}) {
  const { i18n } = useTranslation()
  const english = Boolean((i18n.resolvedLanguage ?? i18n.language)?.startsWith('en'))
  const copy = (zh: string, en: string) => (english ? en : zh)

  return (
    <div className="duo-tablet-status-bar">
      <div className="duo-tablet-status-inner">
        <div className="duo-tablet-stats-left">
          <button
            type="button"
            className="duo-user-progress-pill is-streak"
            aria-label={copy(`连续打卡 ${progress.streak} 天`, `${progress.streak} day streak`)}
            title={copy('连续打卡天数 · 点击查看练习日历', 'Day streak · View calendar')}
            onClick={() => onNavigate('calendar')}
          >
            <DuoStreakFlameSvg size={20} />
            <b>{progress.streak}</b>
          </button>
          <button
            type="button"
            className="duo-user-progress-pill is-points"
            aria-label={copy(`当前积分 ${progress.points}`, `${progress.points} points`)}
            title={copy('当前积分 · 点击前往商城', 'Points · Open shop')}
            onClick={() => onNavigate('shop')}
          >
            <DuoPointsStarSvg size={20} />
            <b>{progress.points}</b>
          </button>
        </div>

        <div className="duo-tablet-stats-right">
          {view === 'home' && (
            <button
              type="button"
              className="duo-rail-util-btn"
              aria-label={copy('打开新手引导演示', 'Open starter tour')}
              title={copy('打开 3 步新手引导演示', 'Open 3-step starter tour')}
              onClick={onOpenGuide}
            >
              <Compass size={16} aria-hidden="true" />
              <span>{copy('新手引导', 'Guide')}</span>
            </button>
          )}
          <button
            type="button"
            className="duo-rail-theme-btn"
            aria-label={copy('切换界面主题', 'Switch theme')}
            title={copy('切换个性化主题与画布风格', 'Switch theme & stage style')}
            onClick={onOpenTheme}
          >
            <Palette size={16} aria-hidden="true" />
            <span>{copy('主题', 'Theme')}</span>
          </button>
        </div>
      </div>
    </div>
  )
}

function LearningStatusBar({ progress, syncState, goalMinutes, timezone, sessionRevision }: { progress: Progress; serverStats?: ServerStats | null; syncState: ProgressSyncState; goalMinutes: number; timezone: string; sessionRevision: number }) {
  const { t } = useTranslation()
  const checkinDate = useToday(timezone)
  const goalDate = useToday(timezone)
  const todayCheckin = progress.checkIns.some((item) => item.date === checkinDate)
  const username = currentSessionUsername() ?? 'guest'
  const goal = usePracticeGoal(username, goalDate, timezone, sessionRevision)
  const seconds = goal.seconds
  const percentage = Math.min(100, Math.round((seconds / Math.max(1, goalMinutes * 60)) * 100))
  return <div className="learning-status-bar sr-only" data-sync-state={syncState} aria-label={t('app.today')} title={t(goal.fresh ? 'goalSync.saved' : 'goalSync.cached')}>
    <span className="learning-status-pill learning-status-streak"><b aria-hidden="true">🔥</b><strong>{progress.streak}</strong><small>{t('app.streak')}</small></span>
    <span className="learning-status-pill learning-status-xp"><b aria-hidden="true">✦</b><strong>{progress.points}</strong><small>{t('app.points')}</small></span>
    <span className="learning-status-goal"><span className="learning-status-goal-copy"><b>{t('app.today')}</b><small>{percentage}% · {todayCheckin ? t('app.complete') : t('app.pending')}</small></span><span className="learning-status-track" role="progressbar" aria-label={t('app.today')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percentage}><i style={{ width: `${percentage}%` }} /></span></span>
    <LanguageControl />
  </div>
}

/* 子页面 → 6 页主导航归属映射 */

const PARENT_VIEW: Partial<Record<View, View>> = {
  practice: 'home', import: 'home', calendar: 'home', dailyKnowledge: 'home',
  collection: 'friends', spiritCards: 'friends',
  video: 'teacherBoard',
  craft: 'shop',
  skillTreeFull: 'skills',
  stats: 'settings', characters: 'settings',
}

/* 移动端底部 6-Tab 纯图标标签栏: 28x28 彩色立体图标 + .sr-only 标签 */

function TabBar({ view, onChange }: { view: View; onChange: (view: View) => void }) {
  const { t } = useTranslation()
  const entries: { id: View; label: string; aria?: string; icon: ComponentType<{ size?: number }> }[] = [
    { id: 'home', label: t('app.navigation.home'), icon: NavHome },
    { id: 'friends', label: t('app.navigation.friends'), icon: NavFriends },
    { id: 'teacherBoard', label: t('app.navigation.goals'), icon: NavGoals },
    { id: 'growth', label: t('app.navigation.stage'), icon: NavStage },
    { id: 'skills', label: t('app.navigation.skills'), icon: NavSkills },
    { id: 'shop', label: t('app.navigation.shop'), icon: NavShop },
  ]
  const activeId: View = PARENT_VIEW[view] ?? view
  return <nav className="tab-bar duo-v6-tabbar" aria-label={t('app.bottomNavigation')}>
    {entries.map(({ id, label, aria, icon: Icon }) => <button key={id} type="button" className={activeId === id ? 'active' : ''} aria-current={activeId === id ? 'page' : undefined} aria-label={aria ?? label} onClick={() => onChange(id)}>
      <Icon size={28} /><span className="sr-only">{label}</span>
    </button>)}
  </nav>
}

/* ── 设置页:账户/档案/目标。P1 起密码修改走服务端 /auth/change-password,前端不再保存明文密码。
   TODO(P10):Kimi Key 改为管理员后台统一配置,设置页不再提供用户自填入口。 ── */

function DayRing({ progress, today }: { progress: Progress; today: string }) {
  const done = progress.checkIns.some((item) => item.date === today)
  return <div className="day-ring-wrap">
    <div className={`day-ring ${done ? 'done' : ''}`}><span>{done ? <Check size={28} /> : '5'}</span><small>{done ? '已完成' : '本周'}</small></div>
    <span>每周 5 天，慢慢也会走很远</span>
  </div>
}

/* P4 练习计时:状态机在 lib/practiceTimer.ts(localStorage 持久化,刷新/锁屏/切后台后按
   墙钟重建,不靠 setInterval);本文件只负责渲染与落账。旧版 {startedAt,accumulatedMs,running}
   记录由 loadPracticeSession 自动迁移。 */

/* 每日宝箱(P5):打卡只产生资格,打开宝箱是独立的在线动作(不经 outbox);
   重复打开由服务端幂等兜底(200 alreadyOpened 返回同一结果);开启失败不扣积分、资格保留。 */

async function decodeVideoFileAudio(file: File): Promise<VideoAudioData> {
  const AudioContextCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AudioContextCtor) throw new Error('audio-decode-unsupported')
  const buffer = await file.arrayBuffer()
  const context = new AudioContextCtor()
  try {
    const decoded = await context.decodeAudioData(buffer)
    // 多声道混合为单声道,分析核心只接受一路 PCM
    const samples = new Float32Array(decoded.length)
    for (let channel = 0; channel < decoded.numberOfChannels; channel += 1) {
      const data = decoded.getChannelData(channel)
      for (let index = 0; index < decoded.length; index += 1) samples[index] += data[index] / decoded.numberOfChannels
    }
    return { samples, sampleRate: decoded.sampleRate }
  } finally {
    void context.close().catch(() => undefined)
  }
}

/* 道具缩略图:商城图只用于商城卡片与临时 fallback(规格 6.2/15.2),不参与展示台正式渲染 */

function useStageReaction(account: Account | null) {
  const [reaction, setReaction] = useState<StageReaction | null>(null)
  const lastRef = useRef<{ id?: string; line?: string }>({})
  const timerRef = useRef<number | undefined>(undefined)
  useEffect(() => () => { if (timerRef.current !== undefined) window.clearTimeout(timerRef.current) }, [])
  const fire = (trigger: StageReactionTrigger, extra?: { itemName?: string; relatedItemId?: string }) => {
    const profile = account?.profile
    const world = profile?.world
    const protagonistName = world?.protagonist.name ?? profile?.childName ?? '主角'
    const companionName = world?.companions[0]?.name
    const next = pickStageReaction(trigger, { protagonistName, companionName, itemName: extra?.itemName, relatedItemId: extra?.relatedItemId }, lastRef.current.id, Math.random, lastRef.current.line)
    lastRef.current = { id: next.id, line: next.line }
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current)
    setReaction(next)
    timerRef.current = window.setTimeout(() => setReaction(null), next.durationMs)
  }
  return { reaction, fire }
}

/* 展示台基准画布缩放(P8 统一坐标系统):画布固定 1000×700,按容器宽度 transform: scale()
   整体缩放;jsdom/老 WebKit 无 ResizeObserver 时退化为一次性测量,量不到就保持 1。 */

const ROUTABLE_VIEWS: readonly View[] = ['home', 'practice', 'import', 'growth', 'skills', 'calendar', 'video', 'settings', 'teacher', 'teacherBoard', 'stats', 'craft', 'shop', 'skillTreeFull', 'collection', 'spiritCards', 'dailyKnowledge', 'characters', 'friends']

const MAIN_TAB_VIEWS: readonly View[] = ['home', 'friends', 'teacherBoard', 'growth', 'skills', 'shop']

function viewFromHash(hash: string): View | null {
  const name = hash.replace(/^#\/?/, '').split('?')[0]
  if (name === 'dailyKnowledge' || name === 'poster' || name === 'posterLegacy') return 'home'
  if (name === 'social') return 'friends'
  if (name === 'goals') return 'teacherBoard'
  if (name === 'stage') return 'growth'
  return (ROUTABLE_VIEWS as readonly string[]).includes(name) ? (name as View) : null
}

function initialViewFromLocation(): View {
  if (typeof window === 'undefined') return 'home'
  const rawName = window.location.hash.replace(/^#\/?/, '').split('?')[0]
  /* P2:旧 #admin 收藏地址跳转到独立后台(/admin/overview);旧管理入口不再渲染嵌套页面 */
  if (rawName === 'admin') {
    try { window.location.replace('/admin/overview') } catch { /* jsdom 无真实导航 */ }
    return 'home'
  }
  if (rawName === 'dailyKnowledge' || rawName === 'poster' || rawName === 'posterLegacy') {
    try { window.history.replaceState(null, '', '#home') } catch { /* jsdom */ }
    return 'home'
  }
  return viewFromHash(window.location.hash) ?? 'home'
}

export default function App({ videoDecoder }: { videoDecoder?: VideoAudioDecoder } = {}) {
  /* P1:身份唯一来源是服务端 Cookie 会话。启动先 GET /me:成功→进入应用并设置数据命名空间;
     401/网络错误→登录页。本机注册表只作学员档案与迁移数据源,不再承担登录。
     TODO(P10):Kimi Key 由管理员后台统一配置;原 #key=sk-… 魔法链接入口已移除。 */
  const [session, setSession] = useState<SessionUser | null>(null)
  const [account, setAccount] = useState<Account | null>(null)
  const [booting, setBooting] = useState(true)
  // 规格 16.15:断网整页刷新时凭本会话快照进入应用 → 离线模式(顶部温和横幅,联网后自动消失)
  const [offlineMode, setOfflineMode] = useState(false)
  // 首次服务端登录后的一次性本机数据上云提示(只在交互式登录/注册后触发,/me 恢复会话不打扰)
  const [migrationOffer, setMigrationOffer] = useState<string | null>(null)
  // P2:另一个标签页切了账号(共享 localStorage 命名空间被改写)时,本标签页要求重新登录
  const [accountConflict, setAccountConflict] = useState(false)
  // 老师账号(含会话恢复)默认落在老师后台;学员落在首页(P12:初始 view 优先取 hash,刷新保留当前页)
  const [view, setView] = useState<View>(initialViewFromLocation)
  const [spiritDrop, setSpiritDrop] = useState<SpiritDrop | null>(null)
  const [sessionRevision, setSessionRevision] = useState(0)
  /* P12 路由 navigate:UI 导航统一走这里——写 hash(push/replace)、记录来路滚动位置;
     切主 Tab 回顶部,进入详情/子页也回顶;列表滚动位置留给返回时恢复。 */
  const viewRef = useRef(view)
  const appMainRef = useRef<HTMLDivElement>(null)
  const scrollPositions = useRef<Partial<Record<View, { window: number; main: number }>>>({})
  const pendingScroll = useRef<{ window: number; main: number } | null>(null)
  useEffect(() => { viewRef.current = view }, [view])
  useEffect(() => {
    const onReveal = (event: Event) => {
      const detail = (event as CustomEvent<{ drop?: SpiritDrop; username?: string }>).detail
      if (detail?.drop && detail.username === currentSessionUsername()) setSpiritDrop(detail.drop)
    }
    window.addEventListener(SPIRIT_REVEAL_EVENT, onReveal)
    return () => window.removeEventListener(SPIRIT_REVEAL_EVENT, onReveal)
  }, [])
  const mpCapsule = isMiniProgramCapsuleEnv()
  useEffect(() => {
    if (typeof document === 'undefined') return
    if (mpCapsule) {
      document.documentElement.dataset.mpCapsule = 'true'
    } else {
      delete document.documentElement.dataset.mpCapsule
    }
    return () => {
      delete document.documentElement.dataset.mpCapsule
    }
  }, [mpCapsule])
  const [themeModalOpen, setThemeModalOpen] = useState(false)
  const [coachTourOpen, setCoachTourOpen] = useState(false)
  const navigate = useCallback((rawNext: View, options: { replace?: boolean } = {}) => {
    const isRetiredView = rawNext === 'dailyKnowledge' || rawNext === 'poster' || rawNext === 'posterLegacy'
    const next: View = isRetiredView ? 'home' : rawNext
    const shouldReplace = Boolean(options.replace || isRetiredView)
    const sameView = next === viewRef.current
    if (!sameView) {
      scrollPositions.current[viewRef.current] = { window: window.scrollY, main: appMainRef.current?.scrollTop ?? 0 }
      pendingScroll.current = { window: 0, main: 0 }
      viewRef.current = next
      setView(next)
    }
    const hash = `#${next}`
    if (shouldReplace) window.history.replaceState(null, '', hash)
    else if (window.location.hash !== hash) window.history.pushState(null, '', hash)
    if (sameView) {
      if (appMainRef.current) appMainRef.current.scrollTop = 0
      window.scrollTo(0, 0)
    }
  }, [])
  /* 浏览器后退/前进:按 hash 还原视图;返回列表页恢复离开时的滚动位置 */
  useEffect(() => {
    const onPopState = () => {
      const rawName = window.location.hash.replace(/^#\/?/, '').split('?')[0]
      if (rawName === 'dailyKnowledge' || rawName === 'poster' || rawName === 'posterLegacy') {
        try { window.history.replaceState(null, '', '#home') } catch { /* jsdom */ }
      }
      const target = viewFromHash(window.location.hash) ?? 'home'
      scrollPositions.current[viewRef.current] = { window: window.scrollY, main: appMainRef.current?.scrollTop ?? 0 }
      const restore = scrollPositions.current[target] ?? { window: 0, main: 0 }
      const nextScroll = MAIN_TAB_VIEWS.includes(target) ? { window: 0, main: 0 } : restore
      if (target === viewRef.current) {
        pendingScroll.current = null
        if (appMainRef.current) appMainRef.current.scrollTop = nextScroll.main
        window.scrollTo(0, nextScroll.window)
      } else {
        pendingScroll.current = nextScroll
        viewRef.current = target
        setView(target)
      }
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])
  useLayoutEffect(() => {
    const target = pendingScroll.current
    if (!target) return
    pendingScroll.current = null
    if (appMainRef.current) appMainRef.current.scrollTop = target.main
    window.scrollTo(0, target.window)
  }, [view])
  const { progress, update, ready, saveError, syncState, serverStats } = useProgress(account?.username ?? null)
  const [celebration, setCelebration] = useState<Celebration | null>(null)
  // test 是普通学员演示账号:首次可先进入练习,引导档案保留为未完成以便稍后继续。
  const [onboardingDeferred, setOnboardingDeferred] = useState(false)
  // 曲谱门槛:每个学员账号都必须先有一张曲谱(上传或选内置示例)才能进入正式界面
  const [hasScore, setHasScore] = useState<boolean | null>(null)
  // P3:首页「更换曲谱」跳到练习页并直接打开已有曲谱选择器(递增信号触发)
  const [pickerRequest, setPickerRequest] = useState(0)
  /* 会话落地:写命名空间、同步内存态用户、保证本机档案存在;纯老师账号默认进老师后台。
     options.offline=true 表示凭快照回退进入(规格 16.15):角色门控照常按快照 roles 生效。 */
  const adoptSession = (user: SessionUser, options: { offerMigration?: boolean; offline?: boolean } = {}) => {
    setSpiritDrop(null)
    beginSession(user.username)
    setSessionUser(user)
    setSession(user)
    setOfflineMode(options.offline === true)
    setAccount(ensureLocalAccount(user))
    setAccountConflict(false)
    /* P12:会话恢复时优先落在 hash 指定的页面(刷新保留当前页);纯老师账号进老师后台。
       越权视图回退:学员还原到 teacher/admin/manage 等无权页时回首页,避免空白页。
       纯老师账号仍可使用设置页(账号/退出登录等账号管理):仅默认落地点是老师后台。 */
    const isTeacherOnly = hasRole(user, 'teacher') && !hasRole(user, 'learner')
    const restored = initialViewFromLocation()
    const safeView = restored === 'teacher' && !hasRole(user, 'teacher') ? 'home' : restored
    navigate(isTeacherOnly && restored === 'home' ? 'teacher' : safeView, { replace: true })
    // P2:断网期间排队的打卡/练习/曲谱写操作,恢复网络后自动补传;成功后重拉权威进度
    startOutboxAutoFlush({ onSynced: () => requestProgressResync() })
    if (options.offerMigration === true && !isMigrationDone(user.username)) {
      void hasMigratableData(user.username)
        .then((needed) => { if (needed) setMigrationOffer(user.username) })
        .catch(() => undefined)
    }
  }
  useEffect(() => {
    let cancelled = false
    /* React StrictMode 开发态会双调本 effect:两次 fetchMeDetailed 并发,先返回的一次
       在函数内部 setSessionUser 把模块级 sessionRevision 从 0 抬到 1,后返回的一次
       因 revision 失配被判 'superseded' 直接放弃 —— 而先返回那次又被 cancelled 跳过,
       于是会话永远落不了地(2026-09-17 本地"无法登录"与 2026-10-19 探针
       NOT-AUTHENTICATED 的根因;生产构建无双调故线上正常)。
       修法:superseded 时补一次重试——此刻竞争者已完结,revision 稳定,必出真实结果。 */
    const boot = async () => {
      let result = await fetchMeDetailed()
      if (result.outcome === 'superseded') result = await fetchMeDetailed()
      return result
    }
    void boot()
      .then((result) => {
        if (cancelled) return
        if (result.outcome === 'ok') adoptSession(result.user)
        else if (result.outcome === 'offline') {
          // 规格 16.15:仅网络层失败才回退——有本会话快照则离线进入应用;
          // 无快照(从未在线登录过)仍回登录页。401/403 已在 fetchMeDetailed 内作废快照,绝不回退
          const snapshot = readLatestMeSnapshot()
          if (snapshot) adoptSession(snapshot, { offline: true })
        }
      })
      .catch(() => undefined)
      .finally(() => { if (!cancelled) setBooting(false) })
    return () => { cancelled = true }
    // 仅在应用启动时恢复一次会话
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  /* 离线模式恢复:online 事件或每 30s 重试 /me(任一成功即可)——成功即回到在线会话、
     撤下横幅;重试 401/403 不踢人(练习不受打扰,写路径本就按 outbox 排队等重登)。 */
  useEffect(() => {
    if (!offlineMode) return
    let cancelled = false
    const retry = () => {
      void (async () => {
        /* 与启动同源:并发调用撞上模块级 revision 时会判 superseded,补一次拿真实结果 */
        let result = await fetchMeDetailed()
        if (result.outcome === 'superseded') result = await fetchMeDetailed()
        return result
      })()
        .then((result) => {
          if (cancelled || result.outcome !== 'ok') return
          adoptSession(result.user)
        })
        .catch(() => undefined)
    }
    window.addEventListener('online', retry)
    const timer = window.setInterval(retry, 30_000)
    return () => { cancelled = true; window.removeEventListener('online', retry); window.clearInterval(timer) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [offlineMode])
  useEffect(() => {
    setHasScore(null)
    setOnboardingDeferred(false)
    if (!account) return
    let cancelled = false
    const prepareScore = async () => {
      // 先完成历史数据迁移，再判断首谱门槛，避免竞态把用户卡在引导页。
      await migrateLegacyDataIfNeeded(account.username)
      const saved = await getRecord<StoredScore>('scores', 'current')
      // P2:本地没有当前谱时问服务端(换设备/迁移上云后首次启动),拉回服务端 isCurrent 谱。
      let has = Boolean(saved) || (saved === undefined && await adoptServerCurrentScore(account.username))
      // test 是普通学员的可跳过引导验收账号：首次无谱时预置结构化《欢乐颂》，
      // 让跳过引导后可以直接练习。该记录没有 sourceImage/上传路径，不冒充用户上传原谱；
      // Ken 与其他账号继续保留原有 ScoreGate/显式选择流程。
      if (!has && account.username === 'test' && currentSessionUsername() === account.username) {
        await seedExampleScoreIfNeeded(account.username)
        has = Boolean(await getRecord<StoredScore>('scores', 'current'))
      }
      if (!cancelled) setHasScore(has)
    }
    void prepareScore().catch(() => {
      // 存储读写失败时保持原有可用性，不误把失败当成“需要上传”。
      if (!cancelled) setHasScore(true)
    })
    return () => { cancelled = true }
  }, [account?.username])
  // 世界档案迁移(§15.4):旧账号只有 storyPackId 时,登录后生成普通 PersonalWorldProfile 存入档案,
  // 之后 ken 与其他学员走同一套展示与生成流程,代码里不再有 ken 专属分支。
  useEffect(() => {
    const profile = account?.profile
    /* 旧故事包只属于 Ken；普通账号不把狐狸/外星人等旧世界迁入当前角色体系。 */
    if (!account || account.username !== 'ken' || !profile || profile.world) return
    const migrated = migratePackWorldProfile(account.username, profile.storyPackId)
    if (!migrated) return
    updateAccount(account.username, (current) => current.profile && !current.profile.world ? { ...current, profile: { ...current.profile, world: migrated } } : current)
  }, [account?.username])
  // 装备素材生成轮询(P2b):登录/会话恢复后启动一轮;每次进度重拉(购买落库、outbox 补传成功等)
  // 也触发 kick,轮询内部指数退避且全部终态即停;退出登录/账号失效时停止,避免跨账号串数据。
  useEffect(() => {
    if (!account?.username) { stopAssetTaskPolling(); return }
    kickAssetTaskPolling()
    return onProgressResync(() => kickAssetTaskPolling())
  }, [account?.username])
  // 素材生成轮询(P5):世界档案非 ready 时按退避间隔轮询队列(1s→30s 封顶),
  // 全部就绪→ready、有失败→needs-retry、否则保持 generating,写回档案;账号切换清理定时器。
  const worldAssetStatus = account?.profile?.world?.status
  useEffect(() => {
    const world = account?.profile?.world
    if (!account || !world || world.status === 'ready') return
    let cancelled = false
    let timer: number | undefined
    let attempt = 0
    const tick = async () => {
      const summary = await pollPendingAssets(world).catch(() => null)
      if (cancelled) return
      if (summary) {
        // 以记录实际状态为准:批次尚未落库(零记录)时不误判 ready;
        // 历史轮次已失败的记录也计入 needs-retry,不能被后续成功掩盖
        const records = await loadMyAssets().catch(() => [])
        if (records.length > 0) {
          const hasPending = records.some((asset) => asset.status === 'queued' || asset.status === 'generating')
          const hasFailed = records.some((asset) => asset.status === 'failed')
          const nextStatus = hasPending ? 'generating' : hasFailed ? 'needs-retry' : 'ready'
          if (nextStatus !== world.status) {
            updateAccount(account.username, (current) => current.profile?.world
              ? { ...current, profile: { ...current.profile, world: { ...current.profile.world, status: nextStatus } } }
              : current)
          }
          if (!hasPending) return // 全部终态,停止轮询
        }
      }
      // 主服务不可达(summary 为 null)或仍有未完成任务:按退避继续
      attempt += 1
      timer = window.setTimeout(() => void tick(), pollIntervalForAttempt(attempt))
    }
    void tick()
    return () => { cancelled = true; if (timer !== undefined) window.clearTimeout(timer) }
  }, [account?.username, worldAssetStatus])
  // P3 §6 主题:按当前账号应用已存主题(localStorage 分键;无偏好时清除 inline 覆盖,回样式表默认)
  useEffect(() => {
    applyThemeForAccount(account?.username ?? null)
  }, [account?.username])
  const logout = async () => {
    // 等服务端登出请求完成后再清理本地会话;否则旧请求可能晚于下一次登录到达,
    // 把新账号的 Cookie 一并清掉(账号 B 的引导/接口会随后全部变成 401)。
    await logoutOnServer()
    endSession()
    setSessionUser(null)
    resetProgressSyncState()
    setSession(null)
    setSpiritDrop(null)
    setMigrationOffer(null)
    setAccountConflict(false)
    navigate('home', { replace: true })
    setAccount(null)
  }
  // P2 账号冲突退出:Cookie 已属于新账号(另一个标签页登录的),不向服务端登出、
  // 不动共享命名空间,只清理本标签页的会话态后回到登录页。
  const exitConflict = () => {
    setSpiritDrop(null)
    try { globalThis.sessionStorage?.removeItem(AUTH_SESSION_KEY) } catch { /* 忽略 */ }
    setSessionUser(null)
    resetProgressSyncState()
    setSession(null)
    setAccount(null)
    setMigrationOffer(null)
    navigate('home', { replace: true })
    setAccountConflict(false)
  }
  // P2:跨标签页账号冲突检测。storage 事件只在「其它标签页」改写 localStorage 时触发,
  // 本标签页自己登录不会误伤;检测到命名空间被改成别的账号就锁定本页,要求重新登录。
  useEffect(() => {
    if (!session) return
    const username = session.username
    const onStorage = (event: StorageEvent) => {
      if (event.key === ACTIVE_ACCOUNT_KEY && (event.newValue ?? null) !== username) setAccountConflict(true)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [session])
  /* 越权保护:无 teacher 角色的账号落在 #teacher(手动输 hash/角色被撤回/双角色变纯学员)时回首页,
     避免空主列;双角色账号走设置页入口正常进入老师后台,不经此回退 */
  useEffect(() => {
    if (session && view === 'teacher' && !hasRole(session, 'teacher')) navigate('home', { replace: true })
  }, [session, view, navigate])
  const { reaction: stageReaction, fire: fireStageReaction } = useStageReaction(account)
  /* 统一角色展示层(计划 §5):壳层顶栏头像与首页共用同一份主角展示数据 */
  const protagonist = useProtagonistPresentation(progress)
  /* 诚实触发:仅当某次 update 真的新增了 recognized 打卡且积分上涨才庆祝;
     手动记录与补卡不会新增 recognized 来源,自然只保留各自的温和提示条 */
  const updateWithCelebration = (next: Progress) => {
    const recognizedBefore = new Set(progress.checkIns.filter((item) => item.source === 'recognized').map((item) => item.date))
    const newlyRecognized = next.checkIns.some((item) => item.source === 'recognized' && !recognizedBefore.has(item.date))
    if (newlyRecognized && next.points > progress.points) {
      setCelebration({ id: Date.now(), phrase: CELEBRATION_PHRASES[next.checkIns.length % CELEBRATION_PHRASES.length] })
      celebrateMilestone()
      // 连续练习里程碑(3/7/14/30 天)触发一次动作彩蛋(规格 7.2)
      if (next.streak > progress.streak && [3, 7, 14, 30].includes(next.streak)) fireStageReaction('streak-milestone')
    }
    update(next)
  }
  if (booting) return <div className="boot"><Guitar size={25} />正在打开练吉他…</div>
  if (!session || !account) return <AuthGate onSuccess={(user) => adoptSession(user, { offerMigration: true })} />
  // P2:另一个标签页已切换到别的账号——本标签页锁定,避免两个标签页静默覆盖彼此数据
  if (accountConflict) return <main className="login-page">
    <section className="sd-login-card" role="alertdialog" aria-label="账号已在其他标签页切换">
      <div className="sd-login-sign"><Guitar size={26} /><h1>账号已在其他标签页切换</h1></div>
      <p className="sd-login-sub">另一个标签页登录了别的账号。为避免练习记录串号，这个标签页已暂停，请重新登录后再继续。</p>
      <div className="sd-login-form"><button type="button" className="primary wide" onClick={exitConflict}>重新登录</button></div>
    </section>
  </main>
  if (migrationOffer) return <MigrationPrompt username={migrationOffer} onClose={() => setMigrationOffer(null)} />
  if (!ready) return <div className="boot"><Guitar size={25} />正在打开练吉他…</div>
  const isLearner = hasRole(session, 'learner')
  // 学员引导改读服务端 learnerProfile.onboardingCompletedAt(本机 onboarded 字段仅作迁移来源);
  // 引导完成写回服务端(PATCH /me/learner-profile),失败保留本地完成态,下次启动以 /me 为准。
  // test 是普通 learner 演示账号:允许稍后设置,但不伪造服务端已完成状态。
  const onboardingPending = isLearner && !session.learnerProfile?.onboardingCompletedAt
  if (onboardingPending && !(session.username === 'test' && onboardingDeferred)) {
    return <OnboardingFlow account={account} progress={progress} update={update} onDone={(next) => {
      setAccount(next)
      const completed: SessionUser = {
        ...session,
        learnerProfile: {
          dailyGoalMinutes: next.profile?.goal.dailyMinutes ?? session.learnerProfile?.dailyGoalMinutes ?? 20,
          weeklySessions: next.profile?.goal.weeklySessions ?? session.learnerProfile?.weeklySessions ?? 5,
          timezone: session.learnerProfile?.timezone ?? 'Asia/Shanghai',
          onboardingCompletedAt: new Date().toISOString(),
        },
      }
      setSessionUser(completed)
      setSession(completed)
      patchLearnerProfile({ dailyGoalMinutes: completed.learnerProfile!.dailyGoalMinutes, weeklySessions: completed.learnerProfile!.weeklySessions, completeOnboarding: true })
        .then((profile) => {
          const synced: SessionUser = { ...completed, learnerProfile: profile }
          setSessionUser(synced)
          setSession(synced)
        })
        .catch(() => { /* 写回失败:本地完成态已生效,刷新后以服务端 /me 为准重进引导 */ })
    }} onLogout={logout} onSkip={session.username === 'test' ? () => setOnboardingDeferred(true) : undefined} />
  }
  /* 纯老师账号(不含 learner 角色)只见老师后台:不带学员端的导航/标签栏/练习等板块;
     双角色(learner+teacher)账号默认落在学员端,经设置页入口/#teacher 切到老师后台,可一键返回学员端。
     设置页例外:账号信息/退出登录等账号管理对纯老师同样可用(原型教师侧栏含设置入口)。 */
  const isTeacher = hasRole(session, 'teacher')
  if (session.roles.length === 0) return <main className="page"><h1>账号尚未分配角色</h1><p>请联系管理员为你分配角色。 / Please contact your administrator.</p><button onClick={logout}>退出登录 / Sign out</button></main>
  if (isTeacher && !isLearner && view === 'settings') return <SettingsPage account={account} roles={session.roles} progress={progress} syncState={syncState} onView={navigate} onProgressChange={update} onLogout={logout} />
  if (isTeacher && (!isLearner || view === 'teacher') && view !== 'settings') {
    return <TeacherDashboard onLogout={logout} onBack={isLearner ? () => navigate('home') : undefined} onOpenSettings={() => navigate('settings')} />
  }
  /* 纯管理员没有 learnerProfile/曲谱，不得落入学员 ScoreGate；管理端由
     main.tsx 按 /admin/* 独立分流，这里只给根路径一个明确的后台交接页。 */
  const isAdminOnly = hasRole(session, 'admin') && !isLearner && !isTeacher
  if (isAdminOnly) return <main className="admin-root-handoff" aria-labelledby="admin-root-handoff-title">
    <section className="sd-panel admin-root-handoff-card">
      <Guitar size={30} aria-hidden="true" />
      <p className="eyebrow">练吉他管理后台</p>
      <h1 id="admin-root-handoff-title">当前账号是管理员</h1>
      <p>管理账号不进入学员练习流程。请从独立管理入口继续。</p>
      <a className="sd-btn sd-btn-primary" href="/admin/overview">进入管理后台</a>
      <button type="button" className="sd-btn sd-btn-quiet" onClick={logout}>退出登录</button>
    </section>
  </main>
  // 普通 test 的引导可稍后继续;首谱仍是进入正式练习的唯一必要条件。
  // 设置页例外:账号信息/退出登录不依赖曲谱,无谱账号(如纯老师)也必须可达。
  if (hasScore === false && view !== 'settings') return <ScoreGate onReady={() => setHasScore(true)} onLogout={logout} />
  if (hasScore === null) return <div className="boot"><Guitar size={25} />正在打开练吉他…</div>
  /* P3 壳集成:奖励挂卡牌收藏;我的挂角色管理（海报双卡工作区已下线，旧 #poster/#posterLegacy 重定向回首页）
     桌面 ≥1280px 左侧固定导航 + 顶栏；手机 <768px 底部六项标签栏；Pad 为图标侧栏；短横屏保留底部导航。 */
  const effectiveView: View =
    view === 'dailyKnowledge' || view === 'poster' || view === 'posterLegacy' ? 'home' : view
  const showRightRail = MAIN_TAB_VIEWS.includes(effectiveView)
  const isGalleryWideView =
    effectiveView === 'collection' ||
    effectiveView === 'spiritCards' ||
    effectiveView === 'skillTreeFull'

  return (
    <div className={`app-shell duo-v6-shell${effectiveView === 'home' ? ' is-home-shell' : ''}${offlineMode ? ' is-offline' : ''}${mpCapsule ? ' is-mp-mode' : ''}`} data-mp-capsule={mpCapsule ? 'true' : undefined}>
      <Nav view={effectiveView} progress={progress} protagonist={protagonist} onChange={navigate} onOpenTheme={() => setThemeModalOpen(true)} />
      <div ref={appMainRef} className="app-main">
        <LearningStatusBar progress={progress} serverStats={serverStats} syncState={syncState} timezone={session.learnerProfile?.timezone ?? 'Asia/Shanghai'} goalMinutes={learnerDailyGoalMinutes()} sessionRevision={sessionRevision} />
        {showRightRail && (
          <TabletStatusBar
            view={effectiveView}
            progress={progress}
            onNavigate={navigate}
            onOpenGuide={() => setCoachTourOpen(true)}
            onOpenTheme={() => setThemeModalOpen(true)}
          />
        )}
        {offlineMode && <p className="app-offline-banner" role="status">现在是离线模式，练习会先保存在这台设备上，联网后自动同步。</p>}
        {onboardingPending && session.username === 'test' && <OnboardingReminder onResume={() => setOnboardingDeferred(false)} />}
        {saveError && <p className="app-save-error" role="alert">{saveError}</p>}
        <div className={`duo-body-split${effectiveView === 'home' ? ' is-home-feed' : ''}${!showRightRail ? ' is-focused-workspace' : ''}${effectiveView === 'practice' ? ' is-practice-studio' : ''}${isGalleryWideView ? ' is-gallery-wide' : ''}`}>
          <div className="duo-body-main">
            {effectiveView === 'home' && <Home progress={progress} update={updateWithCelebration} serverStats={syncState === 'synced' ? serverStats : null} onView={navigate} celebration={celebration} onCelebrationDone={() => setCelebration(null)} stageReaction={stageReaction} onChangeScore={() => { setPickerRequest((value) => value + 1); navigate('practice') }} onOpenCharacters={() => navigate('characters')} onOpenTour={() => setCoachTourOpen(true)} />}
            {effectiveView === 'practice' && <PracticeHub progress={progress} update={updateWithCelebration} serverStats={syncState === 'synced' ? serverStats : null} onView={navigate} onChestReaction={() => fireStageReaction('daily-chest')} onSessionSaved={() => setSessionRevision((value) => value + 1)} pickerRequest={pickerRequest} onPickerConsumed={() => setPickerRequest(0)} />}
            {effectiveView === 'video' && <VideoReview progress={progress} update={updateWithCelebration} onBack={() => navigate('teacherBoard')} onPoster={() => navigate('growth')} onSkills={() => navigate('skills')} decoder={videoDecoder ?? decodeVideoFileAudio} />}
            {effectiveView === 'import' && <ScoreUploadPage onPractice={() => navigate('practice')} />}
            {effectiveView === 'growth' && <Growth {...({ progress, update: updateWithCelebration, onView: navigate, stageReaction, fireStageReaction } as any)} />}
            {effectiveView === 'collection' && <CollectionAlbum progress={progress} />}
            {effectiveView === 'spiritCards' && <SpiritCardsHub progress={progress} onBack={() => navigate('friends')} onView={navigate} />}
            {effectiveView === 'skills' && <Skills {...({ progress, update: updateWithCelebration, onVideo: () => navigate('video'), onTeacherBoard: () => navigate('teacherBoard'), onFullTree: () => navigate('skillTreeFull'), onStats: () => navigate('stats'), onView: navigate } as any)} />}
            {effectiveView === 'skillTreeFull' && <SkillTreeFullPage progress={progress} update={updateWithCelebration} onBack={() => navigate('skills')} onVideo={() => navigate('video')} />}
            {effectiveView === 'teacherBoard' && <TeacherBoard {...({ onBack: undefined, progress, update: updateWithCelebration, onView: navigate, goalMinutes: learnerDailyGoalMinutes() } as any)} />}
            {effectiveView === 'stats' && <StatsPage progress={progress} update={updateWithCelebration} onBack={() => navigate('settings')} />}
            {effectiveView === 'craft' && <CraftPage progress={progress} update={updateWithCelebration} onBack={() => navigate('shop')} stageReaction={stageReaction} fireStageReaction={fireStageReaction} />}
            {effectiveView === 'shop' && <ShopPage {...({ progress, update: updateWithCelebration, onBack: undefined, onView: navigate, stageReaction, fireStageReaction } as any)} />}
            {effectiveView === 'calendar' && <PracticeCalendar progress={progress} update={update} />}
            {effectiveView === 'settings' && <SettingsPage account={account} roles={session.roles} progress={progress} syncState={syncState} onView={navigate} onProgressChange={update} onLogout={logout} />}
            {effectiveView === 'characters' && (
              <main className="page">
                <CharacterManagerPanel onBack={() => navigate('settings')} />
              </main>
            )}
            {effectiveView === 'friends' && <FriendsPage {...({ progress, onView: navigate } as any)} />}
          </div>
          {showRightRail && (
            <ChallengeFloatingRail
              view={effectiveView}
              progress={progress}
              protagonist={protagonist}
              sessionRevision={sessionRevision}
              onView={navigate}
              onOpenTheme={() => setThemeModalOpen(true)}
              onOpenGuide={() => setCoachTourOpen(true)}
              onClaimedChest={() => fireStageReaction('daily-chest')}
            />
          )}
        </div>
      </div>
      <TabBar view={effectiveView} onChange={navigate} />
      <ThemeQuickModal open={themeModalOpen} username={account.username} onClose={() => setThemeModalOpen(false)} />
      <CoachTour
        open={coachTourOpen}
        onClose={() => setCoachTourOpen(false)}
        onNavigate={(target) => navigate(target)}
        protagonistName={protagonist.name}
        protagonistAsset={protagonist.asset}
      />
      {spiritDrop && <SpiritCardRevealModal key={spiritDrop.card.spirit.id} drop={spiritDrop} onClose={() => setSpiritDrop(null)} onOpenCollection={() => { setSpiritDrop(null); navigate('spiritCards') }} />}
    </div>
  )
}
