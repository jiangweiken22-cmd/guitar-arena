/**
 * P2 独立管理后台入口(规格 §3.1/§3.2,2026-09-15):
 * - 真实 URL 路由:/admin → /admin/overview(replace);/admin/users|content|videos|assets|characters|character-tasks|daily-knowledge-topics|daily-knowledge-cards|collection|chest-pool|rewards|config|system|audit;
 *   刷新/收藏/前进后退可用(popstate);/admin/users/:id 归入账号栏目(详情在栏目内弹层承担,P5 独立详情页)。
 * - 在线会话验证:进入 /admin/* 总是 GET /me,不使用缓存角色授予权限;
 *   未登录 → 管理登录(成功后回到原目标页);learner-only / teacher-only → 无权限页,不进后台壳;
 *   admin / learner+admin / teacher+admin 均可进入。
 * - 不执行学员引导/世界生成/首谱检查;不渲染学员成长条、每日任务与底部导航。
 * - 旧 #admin 收藏地址由学员端 App 启动时 301 到 /admin/overview(见 App.tsx)。
 * - 退出登录:明确说明共享会话影响(本浏览器其他相关页面也需重新登录)。
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Bell, BookOpen, Clapperboard, ClipboardList, FolderKanban, Gauge, Gift, Guitar, Home, ImagePlus, Layers, LibraryBig, LogOut, Menu, PackageOpen, Search, Settings2, Shield, Sparkles, Users, X,
} from 'lucide-react'

import './admin.css'
import './admin-shell-i18n.css'
import i18n from '../../i18n'
import { adminShellEnglish } from '../../i18n/adminShellResources'

import { fetchMeDetailed, hasRole, login, logout, setSessionUser, type SessionUser } from '../../lib/api/auth'
import { ApiError } from '../../lib/api/client'
import { applyThemeForAccount } from '../../lib/theme'
import { AdminAssetsPage } from './AdminAssetsPage'
import { AdminCharactersPage } from './AdminCharactersPage'
import { AdminCharacterTasksPage } from './AdminCharacterTasksPage'
import { AdminChestPoolPage } from './AdminChestPoolPage'
import { AdminCollectionPage } from './AdminCollectionPage'
import { AdminDailyKnowledgeTopicsPage } from './AdminDailyKnowledgeTopicsPage'
import { AdminDailyKnowledgeCardsPage } from './AdminDailyKnowledgeCardsPage'
import { AdminConfigPage } from './AdminConfigPage'
import { AdminContentPage } from './AdminContentPage'
import { AdminOverviewPage } from './AdminOverviewPage'
import { AdminRewardsPage } from './AdminRewardsPage'
import { AdminSystemPage } from './AdminSystemPage'
import { AdminUsersPage } from './AdminUsersPage'
import { AdminVideosPage } from './AdminVideosPage'
import { AdminDialog, AdminDialogActions, useAdminShellText } from './shared'
import { BrandLogo } from '../BrandLogo'

type AdminSectionId = 'overview' | 'users' | 'content' | 'videos' | 'assets' | 'characters' | 'character-tasks' | 'daily-knowledge-topics' | 'daily-knowledge-cards' | 'collection' | 'chest-pool' | 'rewards' | 'config' | 'system' | 'audit'

/* 旧漫画后台只保留历史数据/API 退役边界；旧书签落到对应的每日知识卡栏目。 */
const LEGACY_ADMIN_REDIRECTS: Record<string, string> = {
  '/admin/comic-topics': '/admin/daily-knowledge-topics',
  '/admin/comics': '/admin/daily-knowledge-cards',
}

/* 栏目顺序对齐高保真原型(概览/账号/内容/视频与点评/素材任务/奖励/配置/系统/审计);
   角色/知识卡/卡牌等扩展栏目归入「扩展管理」分组,排在九个主栏目之后。 */
const SECTIONS: Array<{ id: AdminSectionId; path: string; label: string; icon: React.ReactNode; group?: 'extra' }> = [
  { id: 'overview', path: '/admin/overview', label: '概览', icon: <Gauge size={18} aria-hidden="true" /> },
  { id: 'users', path: '/admin/users', label: '账号', icon: <Users size={18} aria-hidden="true" /> },
  { id: 'content', path: '/admin/content', label: '内容', icon: <FolderKanban size={18} aria-hidden="true" /> },
  { id: 'videos', path: '/admin/videos', label: '视频与点评', icon: <Clapperboard size={18} aria-hidden="true" /> },
  { id: 'assets', path: '/admin/assets', label: '素材任务', icon: <ImagePlus size={18} aria-hidden="true" /> },
  { id: 'rewards', path: '/admin/rewards', label: '奖励', icon: <Gift size={18} aria-hidden="true" /> },
  { id: 'config', path: '/admin/config', label: '配置', icon: <Settings2 size={18} aria-hidden="true" /> },
  { id: 'system', path: '/admin/system', label: '系统', icon: <Shield size={18} aria-hidden="true" /> },
  { id: 'audit', path: '/admin/audit', label: '审计', icon: <BookOpen size={18} aria-hidden="true" /> },
  { id: 'characters', path: '/admin/characters', label: '角色库', icon: <Sparkles size={18} aria-hidden="true" />, group: 'extra' },
  { id: 'character-tasks', path: '/admin/character-tasks', label: '角色任务', icon: <ClipboardList size={18} aria-hidden="true" />, group: 'extra' },
  { id: 'daily-knowledge-topics', path: '/admin/daily-knowledge-topics', label: '每日知识主题', icon: <LibraryBig size={18} aria-hidden="true" />, group: 'extra' },
  { id: 'daily-knowledge-cards', path: '/admin/daily-knowledge-cards', label: '每日知识卡任务', icon: <ClipboardList size={18} aria-hidden="true" />, group: 'extra' },
  { id: 'collection', path: '/admin/collection', label: '卡牌目录', icon: <Layers size={18} aria-hidden="true" />, group: 'extra' },
  { id: 'chest-pool', path: '/admin/chest-pool', label: '宝箱奖池', icon: <PackageOpen size={18} aria-hidden="true" />, group: 'extra' },
]

/* 手机底部导航(计划B 第七章):只放 概览/账号/内容/任务/更多;「任务」= 素材任务;「更多」开完整后台抽屉。 */
const MOBILE_TABS: Array<{ id: AdminSectionId; path: string; label: string; icon: React.ReactNode }> = [
  { id: 'overview', path: '/admin/overview', label: '概览', icon: <Gauge size={20} aria-hidden="true" /> },
  { id: 'users', path: '/admin/users', label: '账号', icon: <Users size={20} aria-hidden="true" /> },
  { id: 'content', path: '/admin/content', label: '内容', icon: <FolderKanban size={20} aria-hidden="true" /> },
  { id: 'assets', path: '/admin/assets', label: '任务', icon: <ImagePlus size={20} aria-hidden="true" /> },
]

/** 由 pathname 解析栏目;/admin 与未知路径一律回落 overview。 */
function sectionFromPath(pathname: string): { section: AdminSectionId; canonical: string } {
  /* 登录页是独立的可收藏入口，不应被后台栏目规范化到概览。 */
  if (pathname === '/admin/login') return { section: 'overview', canonical: '/admin/login' }
  const legacyRedirect = LEGACY_ADMIN_REDIRECTS[pathname]
  if (legacyRedirect) return sectionFromPath(legacyRedirect)
  if (pathname === '/admin/users' || pathname.startsWith('/admin/users/')) return { section: 'users', canonical: pathname }
  const match = SECTIONS.find((item) => item.path === pathname)
  if (match) return { section: match.id, canonical: match.path }
  return { section: 'overview', canonical: '/admin/overview' }
}

/* ── 管理登录(独立入口;登录后返回原目标页) ── */
function AdminLanguageSelect() {
  const text = useAdminShellText()
  return <label className="admin-language-select">
    <span>{text('后台显示语言')}</span>
    <select aria-label={text('后台显示语言')} value={i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'zh'}
      onChange={(event) => { void i18n.changeLanguage(event.target.value) }}>
      <option value="zh" lang="zh-CN">中文</option>
      <option value="en" lang="en">English</option>
    </select>
  </label>
}

function AdminLogin({ onSuccess }: { onSuccess: (user: SessionUser) => void }) {
  const text = useAdminShellText()
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const submit = async (event: React.FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      onSuccess(await login(username.trim(), password))
    } catch (cause) {
      setBusy(false)
      setError(cause instanceof ApiError ? cause.message : '登录失败,请稍后再试')
    }
  }
  return <main className="admin-login admin-v2">
    <section className="admin-login-card" aria-labelledby="admin-login-title">
      <AdminLanguageSelect />
      <h1 id="admin-login-title">{text('练吉他 · 管理登录')}</h1>
      <p className="admin-login-sub">{text('管理员请在此登录；其他账号请返回首页。')}</p>
      <form onSubmit={submit} className="admin-login-form">
        <label><span>{text('用户名')}</span><input aria-label={text('管理用户名')} autoComplete="username" value={username} onChange={(event) => { setUsername(event.target.value); setError('') }} /></label>
        <label><span>{text('密码')}</span><input aria-label={text('管理密码')} type="password" autoComplete="current-password" value={password} onChange={(event) => { setPassword(event.target.value); setError('') }} /></label>
        {error && <p role="alert" className="admin-login-error">{text(error)}</p>}
        <button type="submit" className="primary wide" disabled={busy}>{text(busy ? '登录中…' : '登录后台')}</button>
      </form>
      <a className="admin-login-home" href="/">{text('返回练吉他首页')}</a>
    </section>
  </main>
}

/* ── 无权限(不进入后台壳) ── */
function AdminForbidden({ user, onLogout }: { user: SessionUser | null; onLogout: () => void }) {
  const text = useAdminShellText()
  return <main className="admin-login admin-v2">
    <section className="admin-login-card admin-forbidden-card" aria-labelledby="admin-forbidden-title">
      <img className="admin-forbidden-art" src="/assets/generated/admin-permission-denied-20260920-v1.png" alt="" aria-hidden="true" />
      <div className="admin-forbidden-copy">
        <AdminLanguageSelect />
        <h1 id="admin-forbidden-title">{text('没有管理权限')}</h1>
        <p className="admin-login-sub">{text('当前账号不是管理员,进不了后台。如果你应该是管理员,请联系管理员。')}</p>
        <div className="admin-forbidden-actions">
          <a className="primary wide admin-home-link" href={hasRole(user, 'teacher') && !hasRole(user, 'learner') ? '/#teacher' : '/'}><Home size={15} aria-hidden="true" />{text(hasRole(user, 'teacher') && !hasRole(user, 'learner') ? '老师后台' : '返回练吉他首页')}</a>
          <a className="quiet admin-login-switch" href="/admin/login">{text('使用管理员账号登录')}</a>
          <button type="button" className="quiet" onClick={onLogout}><LogOut size={15} aria-hidden="true" />{text('退出当前账号')}</button>
        </div>
      </div>
    </section>
  </main>
}

export function AdminApp() {
  const text = useAdminShellText()
  useEffect(() => { applyThemeForAccount(null) }, [])
  const [path, setPath] = useState(() => window.location.pathname)
  const [auth, setAuth] = useState<{ state: 'loading' | 'login' | 'forbidden' | 'ready' | 'offline'; user: SessionUser | null }>({ state: 'loading', user: null })
  const [drawerOpen, setDrawerOpen] = useState(false)
  const [mobileNav, setMobileNav] = useState(() => Boolean(window.matchMedia?.('(max-width: 1023px)').matches))
  const [navigationRevision, setNavigationRevision] = useState(0)
  const [logoutAsk, setLogoutAsk] = useState(false)
  const [logoutBusy, setLogoutBusy] = useState(false)
  const [navQuery, setNavQuery] = useState('')
  const moreButtonRef = useRef<HTMLButtonElement>(null)
  const sidebarRef = useRef<HTMLElement>(null)
  /* 壳层改造后栏目内容自成滚动容器:切栏目要归零的是它自己的滚动位置,
     而不是不再滚动的文档(window.scrollTo 已无效果)。 */
  const contentRef = useRef<HTMLElement>(null)
  const resetContentScroll = useCallback(() => {
    if (contentRef.current) {
      contentRef.current.scrollTop = 0
      contentRef.current.scrollLeft = 0
    }
    window.scrollTo(0, 0)
  }, [])

  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(max-width: 1023px)')
    const apply = () => {
      setMobileNav(media.matches)
      if (!media.matches) setDrawerOpen(false)
    }
    apply()
    media.addEventListener?.('change', apply)
    return () => media.removeEventListener?.('change', apply)
  }, [])

  /* 在线会话验证:每次进入 /admin/* 都真实请求 /me,不用缓存角色 */
  const verify = useCallback(async () => {
    /* /admin/login 是显式管理员登录页：即使浏览器里还留着学员会话，
       也先展示管理员表单，登录成功后由服务端会话替换当前身份。 */
    if (window.location.pathname === '/admin/login') {
      setAuth({ state: 'login', user: null })
      return
    }
    /* 与学员端 App 启动同一竞态:StrictMode 双调 verify → 两次 fetchMeDetailed 并发,
       先返回者内部 setSessionUser 抬高模块级 sessionRevision,后返回者被判
       'superseded' 而落入登录页(线上生产构建无双调,仅开发态必现)。
       superseded 不代表未认证,补一次重试拿真实结果。 */
    let result = await fetchMeDetailed()
    if (result.outcome === 'superseded') result = await fetchMeDetailed()
    if (result.outcome === 'ok') {
      setSessionUser(result.user)
      setAuth(hasRole(result.user, 'admin') ? { state: 'ready', user: result.user } : { state: 'forbidden', user: result.user })
    } else if (result.outcome === 'offline') {
      setAuth({ state: 'offline', user: null })
    } else {
      setAuth({ state: 'login', user: null })
    }
  }, [])
  useEffect(() => { void verify() }, [verify])

  /* /admin 与未知路径 → /admin/overview(replace,不产生多余历史) */
  useEffect(() => {
    const { canonical } = sectionFromPath(path)
    if (canonical !== window.location.pathname) {
      window.history.replaceState(null, '', canonical)
      setPath(canonical)
    }
  }, [path])

  const navigate = useCallback((nextPath: string) => {
    if (window.location.pathname !== nextPath) window.history.pushState(null, '', nextPath)
    setPath(nextPath)
    setDrawerOpen(false)
    setNavigationRevision((revision) => revision + 1)
  }, [])
  useEffect(() => {
    const onPopState = () => {
      setPath(window.location.pathname)
      setDrawerOpen(false)
      setNavigationRevision((revision) => revision + 1)
    }
    window.addEventListener('popstate', onPopState)
    return () => window.removeEventListener('popstate', onPopState)
  }, [])

  useEffect(() => {
    if (auth.state !== 'ready') return
    resetContentScroll()
    if (navigationRevision > 0) contentRef.current?.focus({ preventScroll: true })
  }, [path, navigationRevision, auth.state, resetContentScroll])

  const { section } = useMemo(() => sectionFromPath(path), [path])

  /* 「更多」抽屉:关闭后焦点回到「更多」按钮(计划B:关闭后焦点回原按钮) */
  const closeDrawer = useCallback(() => {
    setDrawerOpen(false)
    moreButtonRef.current?.focus()
  }, [])

  /* 手机抽屉无障碍:打开时焦点进抽屉、Escape 关闭、Tab 焦点锁定、锁定页面滚动。 */
  useEffect(() => {
    if (auth.state !== 'ready' || !mobileNav || !drawerOpen) return
    const sidebar = sidebarRef.current
    const focusables = () => Array.from(
      sidebar?.querySelectorAll<HTMLElement>('button, a[href], input, select, textarea, [tabindex]:not([tabindex="-1"])') ?? [],
    ).filter((el) => !el.hasAttribute('disabled'))
    focusables()[0]?.focus()
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      /* 上层弹窗(如退出确认)打开时,Escape 交给弹窗,抽屉不收起 */
      if (document.querySelector('.sd-confirm-backdrop')) return
      if (event.key === 'Escape') {
        event.preventDefault()
        closeDrawer()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) return
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement as HTMLElement | null
      if (event.shiftKey && (!active || active === first || !sidebar?.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (!active || active === last || !sidebar?.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.body.style.overflow = previousOverflow
    }
  }, [auth.state, mobileNav, drawerOpen, closeDrawer])

  const doLogout = async () => {
    if (logoutBusy) return
    setLogoutBusy(true)
    await logout()
    setLogoutBusy(false)
    setLogoutAsk(false)
    setDrawerOpen(false)
    setAuth({ state: 'login', user: null })
  }

  if (auth.state === 'loading') {
    return <main className="admin-login admin-v2"><p className="admin-boot" role="status">{text('正在验证管理员身份…')}</p></main>
  }
  if (auth.state === 'offline') {
    return <main className="admin-login admin-v2"><section className="admin-login-card"><AdminLanguageSelect /><h1>{text('暂时连不上服务器')}</h1>
      <p className="admin-login-sub">{text('管理后台需要在线验证身份,请检查网络后再试。')}</p>
      <button type="button" className="primary wide" onClick={() => { setAuth({ state: 'loading', user: null }); void verify() }}>{text('重试')}</button>
    </section></main>
  }
  if (auth.state === 'login') return <AdminLogin onSuccess={(user) => {
    setSessionUser(user)
    if (hasRole(user, 'admin')) {
      const nextPath = path === '/admin/login' ? '/admin/overview' : path
      if (window.location.pathname !== nextPath) window.history.replaceState(null, '', nextPath)
      setPath(nextPath)
      setAuth({ state: 'ready', user })
    } else {
      setAuth({ state: 'forbidden', user })
    }
  }} />
  if (auth.state === 'forbidden' || !auth.user) {
    return <AdminForbidden user={auth.user} onLogout={() => void doLogout()} />
  }

  const user = auth.user
  const normalizedNavQuery = navQuery.trim().toLocaleLowerCase()
  const visibleSections = normalizedNavQuery
    ? SECTIONS.filter((item) => [item.label, adminShellEnglish[item.label]].some((label) => label?.toLocaleLowerCase().includes(normalizedNavQuery)))
    : SECTIONS
  const nav = (item: (typeof SECTIONS)[number]) => (
    <button key={item.id} type="button"
      className={`admin-shell-nav-item${section === item.id ? ' active' : ''}`}
      aria-current={section === item.id ? 'page' : undefined}
      onClick={() => navigate(item.path)}>
      {item.icon}{text(item.label)}
    </button>
  )

  return <div className="admin-shell admin-v2">
    <header className="admin-shell-topbar">
      <span className="admin-shell-title"><small className="admin-shell-title-brand">{text('练吉他管理后台')}</small><b className="admin-shell-current-section">{text(SECTIONS.find((item) => item.id === section)?.label ?? '概览')}</b></span>
      <label className="admin-shell-search">
        <Search size={15} aria-hidden="true" />
        <input type="search" aria-label={text('搜索后台栏目')} placeholder={text('搜索功能、账号或内容…')}
          value={navQuery} onChange={(event) => setNavQuery(event.target.value)} />
      </label>
      <button type="button" className="admin-shell-bell" aria-label={text('查看待处理事项')} onClick={() => navigate('/admin/overview')}>
        <Bell size={17} aria-hidden="true" />
      </button>
      <span className="admin-shell-user">
        <span className="admin-shell-avatar" aria-hidden="true">{(user.displayName || user.username).slice(0, 1)}</span>
        <span className="admin-shell-user-meta"><b>{user.displayName}</b><small>{text('管理员')} · {user.username}</small></span>
      </span>
    </header>
    <aside ref={sidebarRef} className={`admin-shell-sidebar${drawerOpen ? ' open' : ''}`} aria-label={text('后台栏目')} inert={mobileNav && !drawerOpen}>
      <div className="admin-shell-sidebar-head">
        <span className="admin-shell-brand">
          <span className="admin-shell-brand-icon" aria-hidden="true">
            <BrandLogo size={32} />
            <img src="/brand-mark.png" alt="" aria-hidden="true" className="login-brand-compat-img" />
          </span>
          <span className="admin-shell-brand-text"><b>{text('练吉他')}</b><small>{text('让音乐陪伴每一个喜欢的你')}</small></span>
        </span>
        <button type="button" className="admin-shell-drawer-close" aria-label={text('关闭栏目菜单')} onClick={closeDrawer}><X size={18} /></button>
      </div>
      <nav className="admin-shell-nav">
        {visibleSections.map((item, index) => (
          <React.Fragment key={item.id}>
            {item.group === 'extra' && (index === 0 || visibleSections[index - 1].group !== 'extra') &&
              <p className="admin-shell-nav-group" aria-hidden="true">{text('扩展管理')}</p>}
            {nav(item)}
          </React.Fragment>
        ))}
        {visibleSections.length === 0 && <p className="admin-shell-nav-empty">{text('没有匹配「{{query}}」的栏目。', { query: navQuery.trim() })}</p>}
      </nav>
      <div className="admin-shell-sidebar-foot">
        <AdminLanguageSelect />
        {hasRole(user, 'learner') && <a className="admin-shell-nav-item admin-shell-home" href="/"><Home size={18} aria-hidden="true" />{text('返回学员首页')}</a>}
        {hasRole(user, 'teacher') && <a className="admin-shell-nav-item admin-shell-home" href="/#teacher"><BookOpen size={18} aria-hidden="true" />{text('老师后台')}</a>}
        <button type="button" className="admin-shell-nav-item" onClick={() => setLogoutAsk(true)}><LogOut size={18} aria-hidden="true" />{text('退出登录')}</button>
      </div>
    </aside>
    {drawerOpen && <button type="button" className="admin-shell-scrim" aria-label={text('点击空白处关闭栏目菜单')} onClick={closeDrawer} />}
    <main ref={contentRef} className="admin-shell-content" tabIndex={-1}>
      {section === 'overview' && <AdminOverviewPage onNavigate={navigate} userName={user.displayName} />}
      {section === 'users' && <AdminUsersPage selfId={user.id} />}
      {section === 'assets' && <AdminAssetsPage />}
      {section === 'rewards' && <AdminRewardsPage />}
      {section === 'system' && <AdminSystemPage section="system" />}
      {section === 'audit' && <AdminSystemPage section="audit" />}
      {section === 'content' && <AdminContentPage />}
      {section === 'videos' && <AdminVideosPage />}
      {section === 'config' && <AdminConfigPage />}
      {section === 'characters' && <AdminCharactersPage />}
      {section === 'character-tasks' && <AdminCharacterTasksPage />}
      {section === 'daily-knowledge-topics' && <AdminDailyKnowledgeTopicsPage />}
      {section === 'daily-knowledge-cards' && <AdminDailyKnowledgeCardsPage />}
      {section === 'collection' && <AdminCollectionPage />}
      {section === 'chest-pool' && <AdminChestPoolPage />}
    </main>
    <nav className="admin-shell-tabbar" aria-label={text('后台底部导航')}>
      {MOBILE_TABS.map((tab) => (
        <button key={tab.id} type="button"
          className={`admin-shell-tabbar-item${section === tab.id ? ' active' : ''}`}
          aria-current={section === tab.id ? 'page' : undefined}
          onClick={() => navigate(tab.path)}>
          {tab.icon}<span>{text(tab.label)}</span>
        </button>
      ))}
      <button type="button" ref={moreButtonRef}
        className={`admin-shell-tabbar-item${drawerOpen ? ' active' : ''}`}
        aria-expanded={drawerOpen} aria-haspopup="dialog"
        onClick={() => setDrawerOpen(true)}>
        <Menu size={20} aria-hidden="true" /><span>{text('更多')}</span>
      </button>
    </nav>
    {logoutAsk && <AdminDialog danger title={text('退出管理后台登录')} onClose={() => setLogoutAsk(false)}>
      <p>{text('退出当前账号后,本浏览器其他相关页面(包括学员端)也都需要重新登录。确定要退出吗?')}</p>
      <AdminDialogActions confirmLabel={text('确认退出')} confirmDanger busy={logoutBusy} onConfirm={() => void doLogout()} onCancel={() => setLogoutAsk(false)} />
    </AdminDialog>}
  </div>
}
