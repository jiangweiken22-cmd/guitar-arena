/**
 * P9 老师后台(服务端契约版,对齐 server/routes-teacher.mjs):
 * - 默认视图 = 待办(GET /teacher/todos):五桶合并为统一优先级列表;列表均轻量,详情/视频点进去才拉取;
 * - 学员:GET /teacher/students + 学员详情(GET /teacher/students/:id);
 * - 任务:新建/编辑/撤回/恢复/复制/批量分配;
 * - 视频:待点评列表 → 播放/AI 点评对照 → 老师评语(本机草稿 + 保存/修改)+ 已读;
 * - 评级:奖励预览 → 提交(按钮禁用)→ 发奖失败「待补发」→ 补发奖励;
 * - 礼品待发放只读(服务端暂无发放登记接口);技能参考视频沿用本机共享库入口。
 * 权限显隐不在此层做账号特判:整个后台只对 teacher/admin 角色挂载(App.tsx 路由守卫)。
 *
 * 视觉:对齐高保真参考图(教师端六页)——移动端顶部品牌条 + 底部五栏导航 +
 * 问候 hero(水彩插画,mix-blend 融入奶油底);桌面端左侧品牌侧栏 + 顶部条。
 * 样式全部 scoped 在 teacherRedesign.css(.page.teacher-page 前缀),不改全局 token。
 */

import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from 'react'
import { useTranslation } from 'react-i18next'
import { Bell, ClipboardList, GraduationCap, House, LockKeyhole, Medal, MessageSquareHeart, Play, Search, Settings, Sprout, SquareCheck, Star, TrendingUp, UserRound } from 'lucide-react'
import { fetchTeacherActivity, fetchTeacherStudents, fetchTeacherTodos, type TeacherActivityItem, type TeacherStudentSummary, type TeacherTodos } from '../../lib/api/teacher'
import { fetchTeacherAiConsultations } from '../../lib/api/aiTutor'
import { ApiError } from '../../lib/api/client'
import { getSessionRevision, getSessionUser, hasRole } from '../../lib/api/auth'
import { fetchMessages, type CloudMessage } from '../../lib/api/messages'
import type { TechniqueId } from '../../domain/skills'
import { currentSessionUsername, findAccount } from '../../domain/accounts'
import { authorizedGuidePackId } from '../../domain/encouragements'
import { resolvePrivateAssetUrl } from '../../domain/privateAssets'
import { TodosPanel } from './TodosPanel'
import { StudentsPanel } from './StudentsPanel'
import { StudentDetailPanel } from './StudentDetailPanel'
import { AssignmentsPanel } from './AssignmentsPanel'
import { VideoReviewPanel } from './VideoReviewPanel'
import { RatingPanel } from './RatingPanel'
import { CloudMessageBoard } from './CloudMessageBoard'
import { SkillVideoAdmin } from './SkillVideoAdmin'
import { TeacherAiConsultationsPanel } from './TeacherAiConsultationsPanel'
import { renderTeacherNotice, type TeacherNoticeCopy } from './shared'
import { LanguageControl } from '../LanguageControl'
import { BrandLogo } from '../BrandLogo'
import './teacherRedesign.css'
import '../../styles/remote-teaching-v85.css'

type Area = 'todos' | 'students' | 'tasks' | 'videos' | 'rating' | 'aiTutor'

/** 各功能区 hero 文案与插画(纯展示)。
 *  art = 默认主题(胖哒世界)立绘,六默认吉祥物每页一只,无文字水印;
 *  artQueen = 女王主题(一一女王与四伙伴)立绘,跟随账号故事世界切换。
 *  插画底图均为透明抠图/水彩,hero 配色由 CSS 按主题类切换。 */
const AREA_META: Record<Area, { art: string; artQueen: string }> = {
  todos: {
    art: './assets/generated/avatar-default-pangda-20260918-transparent-1024.webp',
    artQueen: './assets/generated/avatar-yiyi-queen-20260907.webp',
  },
  students: {
    art: './assets/generated/avatar-default-aju-20260918-transparent-1024.webp',
    artQueen: './assets/generated/avatar-rainbow-kitty-20260907.webp',
  },
  tasks: {
    art: './assets/generated/avatar-default-lili-20260918-transparent-1024.webp',
    artQueen: './assets/generated/avatar-little-cloud-20260907.webp',
  },
  videos: {
    art: './assets/generated/avatar-default-momo-20260918-transparent-1024.webp',
    artQueen: './assets/generated/avatar-phantom-kitty-20260907.webp',
  },
  rating: {
    art: './assets/generated/avatar-default-qiqi-20260918-transparent-1024.webp',
    artQueen: './assets/generated/avatar-messy-cloud-20260907.webp',
  },
  aiTutor: {
    art: './assets/generated/avatar-default-pangda-20260918-transparent-1024.webp',
    artQueen: './assets/generated/avatar-little-cloud-20260907.webp',
  },
}

/* 女王手机 hero 全 bleed 衬底:水晶城堡手机竖版水彩(公开共享素材,20261001 批次,
   首页女王 hero 同源);经 CSS 变量下发,加载失败时 hero 只剩渐变与立绘,不阻塞内容 */
const QUEEN_HERO_SCENE = './assets/generated/account-cover-crystal-castle-mobile-20261001.png'

type DashboardProps = { onLogout: () => void; onBack?: () => void; onOpenSettings?: () => void; onOpenAdmin?: () => void }

export function TeacherDashboard(props: DashboardProps) {
  return <TeacherDashboardContent key={JSON.stringify([getSessionUser()?.username, getSessionRevision()])} {...props} />
}

function TeacherDashboardContent({ onLogout, onBack, onOpenSettings, onOpenAdmin }: DashboardProps) {
  const { t, i18n } = useTranslation()
  const english = Boolean(i18n.resolvedLanguage?.startsWith('en'))
  /* 老师首页 = 待办(P9);学员/任务/视频/评级/AI支教围绕同一个选中学员联动 */
  const [area, setArea] = useState<Area>('todos')
  const [pendingAiEscalations, setPendingAiEscalations] = useState(0)
  const [studentSearch, setStudentSearch] = useState('')
  const [todos, setTodos] = useState<TeacherTodos | null>(null)
  const [students, setStudents] = useState<TeacherStudentSummary[]>([])
  const [messages, setMessages] = useState<CloudMessage[]>([])
  const [messagesError, setMessagesError] = useState('')
  const [messagesLoading, setMessagesLoading] = useState(true)
  const [messageStudentId, setMessageStudentId] = useState('')
  const [owner] = useState(() => ({ username: getSessionUser()?.username, revision: getSessionRevision() }))
  const mounted = useRef(false)
  const refreshId = useRef(0)
  const messagesRequest = useRef(0)
  const active = useCallback(() => mounted.current && owner.revision === getSessionRevision() && owner.username === getSessionUser()?.username, [owner])
  const refreshMessages = useCallback(async () => {
    const request = ++messagesRequest.current
    setMessagesLoading(true)
    setMessagesError('')
    try {
      const result = await fetchMessages()
      if (active() && request === messagesRequest.current) setMessages(result.messages)
    } catch (error) {
      if (active() && request === messagesRequest.current) setMessagesError(error instanceof ApiError ? error.message : '留言读取失败，请重试。')
    } finally {
      if (active() && request === messagesRequest.current) setMessagesLoading(false)
    }
  }, [active])
  /* 近期动态独立于待办主数据加载:失败只影响动态卡,不拖垮整个后台 */
  const [activity, setActivity] = useState<TeacherActivityItem[] | null>(null)
  const [activityError, setActivityError] = useState<{ message?: string } | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<{ message?: string } | null>(null)
  const [notice, setNotice] = useState<{ text: string; copy?: TeacherNoticeCopy } | null>(null)
  const showNotice = (text: string, copy?: TeacherNoticeCopy) => setNotice({ text, copy })
  /* 学员详情下钻、任务导航意图与评级证据共享学员上下文。 */
  const [detailStudentId, setDetailStudentId] = useState<string | null>(null)
  const [manageStudentId, setManageStudentId] = useState<string | null>(null)
  const [assignmentNavigation, setAssignmentNavigation] = useState<{ studentId: string; mode: 'create' | 'manage'; requestId: number }>()
  const [ratingPreset, setRatingPreset] = useState<{ studentId: string; techniqueId?: TechniqueId } | null>(null)
  const [videoTarget, setVideoTarget] = useState<{ videoId: string; studentUsername?: string; requestId: number } | null>(null)
  const navigationRequestId = useRef(0)
  const contentRef = useRef<HTMLDivElement>(null)
  const visibleStudentId = area === 'students' ? detailStudentId : null
  const previousView = useRef({ area, studentId: visibleStudentId })

  useLayoutEffect(() => {
    if (previousView.current.area === area && previousView.current.studentId === visibleStudentId) return
    previousView.current = { area, studentId: visibleStudentId }
    const content = contentRef.current
    if (!content) return

    for (let parent = content.parentElement; parent; parent = parent.parentElement) {
      if (/(auto|scroll|overlay)/.test(getComputedStyle(parent).overflowY) && parent.scrollHeight > parent.clientHeight) {
        parent.scrollTop = 0
        parent.scrollLeft = 0
      }
    }
    const documentScrollport = document.scrollingElement ?? document.documentElement
    documentScrollport.scrollTop = 0
    documentScrollport.scrollLeft = 0
    if (!document.activeElement?.matches('input[type="search"]')) content.focus({ preventScroll: true })
  }, [area, visibleStudentId])

  const refresh = useCallback(async () => {
    const request = ++refreshId.current
    const current = () => active() && request === refreshId.current
    setLoading(true)
    setLoadError(null)
    setActivity(null)
    setActivityError(null)
    try {
      const [todosResult, studentsResult] = await Promise.all([fetchTeacherTodos(), fetchTeacherStudents()])
      if (!current()) return
      setTodos(todosResult)
      setStudents(studentsResult)
    } catch (err) {
      if (current()) setLoadError({ message: err instanceof ApiError ? err.message : undefined })
    } finally {
      if (current()) setLoading(false)
    }
    try {
      const result = await fetchTeacherActivity(20)
      if (current()) setActivity(result)
    } catch (err) {
      if (current()) {
        setActivity([])
        setActivityError({ message: err instanceof ApiError ? err.message : undefined })
      }
    }
  }, [active])
  const refreshAiEscalations = useCallback(async () => {
    try {
      const list = await fetchTeacherAiConsultations({ onlyEscalated: true })
      if (active()) {
        setPendingAiEscalations(list.filter((item) => item.escalatedToTeacher && !item.teacherNote).length)
      }
    } catch {
      if (active()) setPendingAiEscalations(0)
    }
  }, [active])

  useEffect(() => {
    mounted.current = true
    void refresh()
    void refreshMessages()
    void refreshAiEscalations()
    return () => { mounted.current = false; refreshId.current += 1; messagesRequest.current += 1 }
  }, [refresh, refreshMessages, refreshAiEscalations])

  /** 任一处理区写操作成功后刷新待办计数与学员摘要 */
  const onChanged = useCallback(() => { void refresh(); void refreshAiEscalations() }, [refresh, refreshAiEscalations])

  const openStudentDetail = (studentId: string) => {
    setDetailStudentId(studentId)
    setArea('students')
  }
  const openAssignments = (studentId: string, mode: 'create' | 'manage' = 'create') => {
    setManageStudentId(studentId)
    setAssignmentNavigation({ studentId, mode, requestId: ++navigationRequestId.current })
    setArea('tasks')
  }
  const openRating = (studentId: string, techniqueId?: TechniqueId) => {
    setRatingPreset(techniqueId ? { studentId, techniqueId } : { studentId })
    setArea('rating')
  }
  const updateRatingSelection = useCallback((studentId: string, techniqueId?: TechniqueId) => {
    setRatingPreset((current) => {
      if (!studentId) return null
      if (current?.studentId === studentId && current.techniqueId === techniqueId) return current
      return techniqueId ? { studentId, techniqueId } : { studentId }
    })
  }, [])
  const openVideos = () => {
    setVideoTarget(null)
    setArea('videos')
  }
  const openRatingVideo = (target: { videoId: string; studentId: string; studentUsername: string }) => {
    setRatingPreset((current) => current?.studentId === target.studentId ? current : { studentId: target.studentId })
    setVideoTarget({ videoId: target.videoId, studentUsername: target.studentUsername, requestId: ++navigationRequestId.current })
    setArea('videos')
  }
  const backToRating = () => {
    setVideoTarget(null)
    setArea('rating')
  }

  const counts = todos?.counts
  const unreadMessages = messages.filter((message) => message.senderRole === 'learner' && !message.readAt)
  const pendingAiCount = pendingAiEscalations
  const totalTodos = (counts ? counts.pendingVideos + counts.dueSoonAssignments + counts.idleStudents + counts.techniquesToConfirm + counts.pendingRedemptions : 0) + unreadMessages.length + pendingAiCount
  const activeStudents = students.filter((student) => student.status === 'active').length
  const meta = AREA_META[area]

  /* Wave 9 主题素材跟随账号世界:ken 的一一女王大冒险(授权后才命中 magic-queen)= 女王组
     薰衣草紫/水彩城堡 + 女王与四伙伴立绘;其余账号 = 默认胖哒组浅蓝白绘本。
     一一女王立绘是 ken 的私有素材,统一经 resolvePrivateAssetUrl 走会话门禁;
     非 ken 永远不进入女王分支(authorizedGuidePackId 收口),兜底彩虹小猫也不外泄私有图。 */
  const username = currentSessionUsername()
  const queenTheme = authorizedGuidePackId(username, username ? findAccount(username)?.profile?.storyPackId : undefined) === 'magic-queen'
  const heroArt = queenTheme ? resolvePrivateAssetUrl(meta.artQueen, username, AREA_META.students.artQueen) : meta.art
  /* 品牌位立绘(顶栏装饰头像):默认墨墨导师 / 女王一一,纯装饰 */
  const brandArt = queenTheme ? resolvePrivateAssetUrl(AREA_META.todos.artQueen, username, AREA_META.students.artQueen) : AREA_META.videos.art
  /* 学员详情下钻时不再显示「学员列表」横幅(原型详情页只有返回行 + 学员 hero 卡) */
  const showHero = !(area === 'students' && detailStudentId)

  /* 桌面顶栏待办问候按时段变化(原型:「上午好，老师!」);移动 hero 大标题文案不变 */
  const hour = new Date().getHours()
  const daypart = hour < 5 ? 'evening' : hour < 11 ? 'morning' : hour < 14 ? 'noon' : hour < 18 ? 'afternoon' : 'evening'
  const aiAreaCopy = {
    nav: english ? 'AI Tutor' : 'AI 辅导',
    kicker: english ? 'AI Guitar Tutor · Remote Lesson Coaching' : 'AI 吉他助教 · 远程教学与课后辅导',
    title: english ? 'AI Q&A & Remote Lessons' : 'AI 问答与远程回课',
    sub: english
      ? 'Review student AI Q&A logs, class bottleneck stats, and send 1-click micro-prescriptions.'
      : '查看学员提问与 AI 解答全记录，一眼看穿共性卡点并一键下发课后微练习。',
    topTitle: english ? 'AI Q&A & Remote Lessons' : 'AI 问答与远程回课',
    topSub: english
      ? 'Save 80% repetitive Q&A time and follow up on student practice anytime'
      : '帮老师省下 80% 基础重复答疑时间，随时跟进学员的课后练习与回课。',
  }
  const areaTitle = area === 'aiTutor' ? aiAreaCopy.title : t(`teacher.areas.${area}.title`)
  const areaKicker = area === 'aiTutor' ? aiAreaCopy.kicker : t(`teacher.areas.${area}.kicker`)
  const areaSub = area === 'aiTutor' ? aiAreaCopy.sub : t(`teacher.areas.${area}.sub`)
  const topTitle = area === 'todos' ? t(`teacher.${daypart}`) : (area === 'aiTutor' ? aiAreaCopy.topTitle : t(`teacher.areas.${area}.topTitle`))
  const topSub = area === 'aiTutor' ? aiAreaCopy.topSub : t(`teacher.areas.${area}.topSub`)

  return <main className={`page admin-page teacher-page ${queenTheme ? 'tch-theme-queen' : 'tch-theme-default'}`}
    style={queenTheme ? { '--tch-queen-scene': `url("${QUEEN_HERO_SCENE}")` } as CSSProperties : undefined}>
    <nav className="teacher-area-tabs" aria-label={t('teacher.navigationLabel')}>
      <span className="tch-brand" aria-hidden="true">
        <span className="tch-brand-mark"><BrandLogo size={32} /></span>
        <span className="tch-brand-name">{t('teacher.brand')}<small>{t('teacher.workspace')}</small></span>
      </span>
      <div className="tch-nav-items v8-tch-nav-six">
        <button type="button" className={area === 'todos' ? 'active' : ''} aria-current={area === 'todos' ? 'true' : undefined} onClick={() => setArea('todos')}><SquareCheck size={16} aria-hidden="true" /><span className="tch-nav-label">{t('teacher.navigation.todos')}</span>{totalTodos > 0 && <span className="tab-count">{totalTodos}</span>}</button>
        <button type="button" className={area === 'students' ? 'active' : ''} aria-current={area === 'students' ? 'true' : undefined} onClick={() => { setDetailStudentId(null); setArea('students') }}><UserRound size={16} aria-hidden="true" /><span className="tch-nav-label">{t('teacher.navigation.students')}</span></button>
        <button type="button" className={area === 'tasks' ? 'active' : ''} aria-current={area === 'tasks' ? 'true' : undefined} onClick={() => { setAssignmentNavigation(undefined); setArea('tasks') }}><ClipboardList size={16} aria-hidden="true" /><span className="tch-nav-label">{t('teacher.navigation.tasks')}</span>{counts && counts.dueSoonAssignments > 0 && <span className="tab-count">{counts.dueSoonAssignments}</span>}</button>
        <button type="button" className={area === 'videos' ? 'active' : ''} aria-current={area === 'videos' ? 'true' : undefined} onClick={openVideos}><Play size={16} aria-hidden="true" /><span className="tch-nav-label">{t('teacher.navigation.videos')}</span>{counts && counts.pendingVideos > 0 && <span className="tab-count">{counts.pendingVideos}</span>}</button>
        <button type="button" className={area === 'rating' ? 'active' : ''} aria-current={area === 'rating' ? 'true' : undefined} onClick={() => setArea('rating')}><Star size={16} aria-hidden="true" /><span className="tch-nav-label">{t('teacher.navigation.rating')}</span>{counts && counts.techniquesToConfirm > 0 && <span className="tab-count">{counts.techniquesToConfirm}</span>}</button>
        <button type="button" className={area === 'aiTutor' ? 'active' : ''} aria-current={area === 'aiTutor' ? 'true' : undefined} onClick={() => setArea('aiTutor')}><MessageSquareHeart size={16} aria-hidden="true" /><span className="tch-nav-label">{aiAreaCopy.nav}</span>{pendingAiEscalations > 0 && <span className="tab-count">{pendingAiEscalations}</span>}</button>
      </div>
    </nav>

    <div className="tch-main">
      <header className="teacher-topbar">
        {hasRole(getSessionUser(), 'admin') && <button type="button" className="quiet" onClick={() => { if (onOpenAdmin) onOpenAdmin(); else window.location.hash = 'admin' }}>管理工作台</button>}
        <span className="teacher-topbar-title"><span className="tch-topbar-mark" aria-hidden="true"><BrandLogo size={32} /></span><span className="tch-topbar-name">{t('teacher.brand')}<small>{t('teacher.workspace')}</small></span></span>
        {area !== 'aiTutor' && (
          <span className="tch-topbar-heading">
            <b>{topTitle}</b>
            <small>{topSub}</small>
          </span>
        )}
        <form className="tch-topbar-search" role="search" onSubmit={(event) => { event.preventDefault(); setDetailStudentId(null); setArea('students') }}>
          <input type="search" aria-label={t('teacher.search')} placeholder={t('teacher.search')} value={studentSearch} onChange={(event) => setStudentSearch(event.target.value)} />
          <button type="submit" aria-label={t('teacher.search')}><Search size={16} aria-hidden="true" /></button>
        </form>
        <button type="button" className="quiet tch-topbar-bell" aria-label={t('teacher.notifications')} title={t('teacher.notifications')} onClick={() => setArea('todos')}>
          <Bell size={16} aria-hidden="true" />
          {totalTodos > 0 && <span className="tch-topbar-bell-dot" aria-hidden="true" />}
        </button>
        {/* 双角色账号(学员+老师)从学员端进入时提供返回口;纯老师账号不显示 */}
        {onBack && <button type="button" className="quiet tch-logout tch-back-learner" aria-label={t('teacher.back')} title={t('teacher.back')} onClick={onBack}><House size={15} aria-hidden="true" />{t('teacher.back')}</button>}
        {/* 桌面顶栏主题立绘(原型:顶栏右侧角色圆头像;纯装饰,教师账号没有头像照片数据) */}
        <img className="tch-topbar-art" src={brandArt} alt="" aria-hidden="true" loading="lazy" />
        {/* 设置入口(原型:教师侧栏/顶栏含设置):账号信息与退出登录在设置页 */}
        {onOpenSettings && <button type="button" className="quiet tch-logout tch-settings-entry" aria-label={t('teacher.settings')} title={t('teacher.settings')} onClick={onOpenSettings}><Settings size={15} aria-hidden="true" />{t('teacher.settings')}</button>}
        <button type="button" className="quiet tch-logout" aria-label={t('teacher.logout')} onClick={onLogout}><LockKeyhole size={15} aria-hidden="true" />{t('teacher.logout')}</button>
        <div className="tch-language-entry"><LanguageControl /></div>
      </header>

      {showHero && <section className={`page-title tch-hero tch-hero-${area}`}>
        <div className="tch-hero-copy">
          <p>{areaKicker}</p>
          {/* 待办问候按原型双色调:「辛苦啦」用主题强调色。<em> 边界会让可访问名被注入空格
             (dom-accessibility-api 按元素边界拼接),故用 aria-label 固定整句,保持契约不变 */}
          <h1 aria-label={areaTitle}>
            {area === 'todos' ? <>{t('teacher.greetingStart')}<em className="tch-hero-accent">{t('teacher.greetingAccent')}</em>{t('teacher.greetingEnd')}</> : areaTitle}
          </h1>
          <span>{areaSub}</span>
        </div>
        {area === 'students' && <div className="tch-hero-stats" role="list" aria-label={t('teacher.studentStats')}>
          <span role="listitem" className="tch-todo-stat tch-stat-purple">
            <span className="tch-stat-icon" aria-hidden="true"><GraduationCap size={18} /></span>
            <span className="tch-stat-body"><b>{students.length}</b><small>{t('teacher.studentTotal')}</small></span>
          </span>
          <span role="listitem" className="tch-todo-stat tch-stat-green">
            <span className="tch-stat-icon" aria-hidden="true"><TrendingUp size={18} /></span>
            <span className="tch-stat-body"><b>{activeStudents}</b><small>{t('teacher.activeStudents')}</small></span>
          </span>
        </div>}
        {area === 'tasks' && <p className="tch-hero-note">
          <Sprout size={26} aria-hidden="true" />
          <span><b>{t('teacher.practiceNote')}</b><small>{t('teacher.practiceNoteSub')}</small></span>
        </p>}
        <img className="tch-hero-art" src={heroArt} alt="" aria-hidden="true" />
      </section>}

      {notice && <p className="notice" role="status">{renderTeacherNotice(notice.text, notice.copy)}</p>}
      {loadError && <p className="notice" role="alert">{loadError.message ? loadError.message : t('teacher.loadError')}<button type="button" className="quiet" onClick={() => void refresh()}>{t('teacher.retry')}</button></p>}

      <div ref={contentRef} className="tch-content" role="region" aria-label={areaTitle} tabIndex={-1}>
        {area === 'todos' && pendingAiCount > 0 && (
          <div className="v85-tch-ai-todo-banner" role="region" aria-label={english ? 'Pending AI Tutor Escalations' : 'AI 辅导待回复提醒'}>
            <span>
              🙋 {english
                ? `${pendingAiCount} student AI tutor question(s) awaiting teacher follow-up`
                : `有 ${pendingAiCount} 条学员转交的 AI 问答待老师补充指导`}
            </span>
            <button type="button" className="quiet" onClick={() => setArea('aiTutor')}>
              {english ? 'Open AI Tutor' : '去 AI 辅导回复'}
            </button>
          </div>
        )}
        {area === 'todos' && owner.username && <section className="sd-panel" aria-label="学员留言待办">
          <div className="sd-panel-header">学员留言 · 未读 {unreadMessages.length}</div>
          {messagesLoading && <p role="status">正在读取留言…</p>}
          {messagesError && <p role="alert">{messagesError}<button type="button" className="quiet" onClick={() => void refreshMessages()}>重试</button></p>}
          {unreadMessages.map((message) => <button type="button" className="quiet" key={message.id} onClick={() => setMessageStudentId(message.studentId)}>{students.find((student) => student.id === message.studentId)?.displayName ?? '学员'}：{message.text}</button>)}
          <div className="tch-message-toolbar">
            <button type="button" className="quiet" onClick={() => void refreshMessages()}>刷新留言</button>
            <label>与学员对话 <select aria-label="选择留言学员" value={messageStudentId} onChange={(event) => setMessageStudentId(event.target.value)}><option value="">选择学员…</option>{students.map((student) => <option key={student.id} value={student.id}>{student.displayName}（{student.username}）</option>)}</select></label>
          </div>
          {messageStudentId && <CloudMessageBoard studentId={messageStudentId} teacher onChanged={() => void refreshMessages()} />}
        </section>}
        {area === 'todos' && (loading && !todos
          ? <p className="onboarding-hint" role="status">{t('teacher.loading')}</p>
          : todos
            ? <TodosPanel todos={todos} activity={activity} activityError={activityError ? (activityError.message ? activityError.message : t('teacher.activityError')) : ''}
                onOpenVideos={openVideos}
                onOpenAssignments={(studentId) => openAssignments(studentId, 'manage')}
                onOpenAssignmentIntent={openAssignments}
                onOpenStudent={openStudentDetail}
                onOpenRating={openRating}
                onOpenTasks={() => { setAssignmentNavigation(undefined); setArea('tasks') }}
                onOpenStudents={() => { setDetailStudentId(null); setArea('students') }}
                onOpenRatingArea={() => { setRatingPreset(null); setArea('rating') }} />
            : null)}

        {area === 'students' && (detailStudentId
          ? <StudentDetailPanel studentId={detailStudentId} onBack={() => setDetailStudentId(null)} onOpenRating={openRating} onOpenAssignments={openAssignments} onOpenVideos={openVideos} />
          : <StudentsPanel students={students} loading={loading} search={studentSearch} onSearchChange={setStudentSearch} onOpenDetail={openStudentDetail} onOpenRating={openRating} onOpenAssignments={openAssignments} />)}

        {area === 'tasks' && <AssignmentsPanel students={students} manageStudentId={manageStudentId} onSelectManageStudent={setManageStudentId}
          navigation={assignmentNavigation} onBackToStudent={assignmentNavigation ? () => openStudentDetail(assignmentNavigation.studentId) : undefined}
          onChanged={onChanged} onNotice={showNotice} />}

        {area === 'videos' && <>
          <VideoReviewPanel onChanged={onChanged} onNotice={showNotice} initialTarget={videoTarget} onBackToRating={videoTarget ? backToRating : undefined} />
          <section className="sd-panel admin-panel tch-skillv" aria-labelledby="teacher-skillv-title">
            <div className="sd-panel-header" id="teacher-skillv-title"><Medal size={17} aria-hidden="true" />{t('teacher.skillVideos')}<em className="tch-chip tch-chip-gray tch-local-chip">{t('teacher.sharedVideos')}</em></div>
            <SkillVideoAdmin onNotice={showNotice} />
          </section>
        </>}

        {area === 'rating' && <RatingPanel students={students} preset={ratingPreset} redemptions={todos?.pendingRedemptions ?? []}
          onChanged={onChanged} onNotice={showNotice} onOpenVideos={openRatingVideo} onSelectionChange={updateRatingSelection} />}

        {area === 'aiTutor' && (
          <TeacherAiConsultationsPanel
            hideHeader
            students={students}
            onChanged={onChanged}
            onNotice={(text) => showNotice(text, { key: text, raw: true })}
          />
        )}
      </div>
    </div>
  </main>
}
