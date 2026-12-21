/**
 * P5c 后台概览(规格 §3.3 概览):全部显示服务端实测数据
 * (GET /admin/system/overview);端点测不到时显示「未知」,不能固定显示「正常」。
 * 每项数字跳到对应过滤列表。
 * 2026-09-17 高保真重排:问候 + pastel 指标卡 + 三栏工作区(AI 任务概览 /
 * 待处理列表 / 系统健康状态)+ 运行横幅;健康行由实测数据推导,测不到即「未知」。
 * 2026-10-01 补「任务趋势」:近 14 天每日 AI 任务数(GET /admin/system/task-trends),
 * 纯 SVG 三线折线(总数/成功/失败),不引第三方图表库;趋势端点失败只降级该卡。
 */

import React, { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle, ChevronRight, Clapperboard, Cloud, Coins, DatabaseBackup, Gift, HardDrive, Hourglass, ListChecks, Server, ShieldCheck, Sparkles, Sprout, Users,
} from 'lucide-react'
import { fetchAdminSystemOverview, fetchAdminTaskTrends, type AdminSystemOverview, type AdminTaskTrendDay } from '../../lib/api/admin'
import { fmtBytes, fmtDateTime } from './shared'

type Metric = {
  key: string
  label: string
  value: string | number | null // null = 未知(测不到)
  note?: string
  path: string
  icon: React.ReactNode
  tone: 'peach' | 'lavender' | 'pink' | 'blue' | 'yellow' | 'green' | 'cyan' | 'rose'
}

/** 问候语按时段切换(纯展示,不影响数据)。 */
function greetingWord(): string {
  const hour = new Date().getHours()
  if (hour < 6) return '夜深了'
  if (hour < 12) return '上午好'
  if (hour < 14) return '中午好'
  if (hour < 18) return '下午好'
  return '晚上好'
}

/** 健康行:由实测数据推导;测不到(null)显示「未知」,不假装正常。 */
function healthBadge(kind: 'ok' | 'warn' | 'unknown', text: string) {
  const tone = kind === 'ok' ? 'admin-badge-ok' : kind === 'warn' ? 'admin-badge-warn' : 'admin-badge-muted'
  return <span className={`admin-badge ${tone}`}>{text}</span>
}

export function AdminOverviewPage({ onNavigate, userName }: { onNavigate: (path: string) => void; userName?: string }) {
  const { t } = useTranslation('adminOverview')
  const [data, setData] = useState<AdminSystemOverview | null>(null)
  const [failed, setFailed] = useState(false)
  const [loading, setLoading] = useState(true)
  const [readRequest, setReadRequest] = useState(0)
  /* 任务趋势独立拉取:失败只降级趋势卡,不影响概览主数据 */
  const [trends, setTrends] = useState<AdminTaskTrendDay[] | null>(null)
  const [trendsFailed, setTrendsFailed] = useState(false)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setFailed(false)
    void (async () => {
      try {
        const result = await fetchAdminSystemOverview()
        if (alive) setData(result)
      } catch {
        if (alive) setFailed(true)
      } finally {
        if (alive) setLoading(false)
      }
    })()
    return () => { alive = false }
  }, [readRequest])

  useEffect(() => {
    let alive = true
    setTrends(null)
    setTrendsFailed(false)
    fetchAdminTaskTrends(14)
      .then((days) => { if (alive) setTrends(days) })
      .catch(() => { if (alive) setTrendsFailed(true) })
    return () => { alive = false }
  }, [readRequest])

  const aiFailed = data ? data.aiTasks.review.failed24h + data.aiTasks.assets.failed : null
  const aiRunning = data ? data.aiTasks.review.running + data.aiTasks.assets.running : null
  const aiQueued = data ? data.aiTasks.review.queued + data.aiTasks.assets.queued : null
  const metrics: Metric[] = [
    { key: 'active-today', label: t('今日活跃学员'), value: data?.today.activeLearners ?? null, note: data ? t('今日练习 {{count}} 次', { count: data.today.practiceSessions }) : undefined, path: '/admin/users', icon: <Users size={24} aria-hidden="true" />, tone: 'blue' },
    { key: 'pending-videos', label: t('待点评视频'), value: data?.videos.pendingReview ?? null, path: '/admin/videos', icon: <Clapperboard size={24} aria-hidden="true" />, tone: 'lavender' },
    { key: 'ai-failed', label: t('失败的 AI 任务(24h)'), value: aiFailed, note: data ? t('点评 {{review}} · 素材 {{assets}}', { review: data.aiTasks.review.failed24h, assets: data.aiTasks.assets.failed }) : undefined, path: '/admin/videos', icon: <AlertTriangle size={24} aria-hidden="true" />, tone: 'rose' },
    { key: 'ai-running', label: t('运行中 AI 任务'), value: aiRunning, path: '/admin/assets', icon: <Sparkles size={24} aria-hidden="true" />, tone: 'cyan' },
    { key: 'ai-queued', label: t('排队中 AI 任务'), value: aiQueued, path: '/admin/assets', icon: <Hourglass size={24} aria-hidden="true" />, tone: 'peach' },
    { key: 'pending-gifts', label: t('待发礼品'), value: data?.gifts.pending ?? null, path: '/admin/rewards', icon: <Gift size={24} aria-hidden="true" />, tone: 'yellow' },
    {
      key: 'kimi', label: t('Kimi 本月用量'), value: data ? data.kimi.monthTokens : null,
      note: data ? t('预算 {{budget}} · 24h 调用 {{calls}} 次(失败 {{failed}})', { budget: data.kimi.monthlyBudget ?? t('未知'), calls: data.kimi.calls24h, failed: data.kimi.failed24h }) : undefined,
      path: '/admin/system', icon: <Coins size={24} aria-hidden="true" />, tone: 'green',
    },
    {
      key: 'storage', label: t('磁盘 / 清理告警'), value: data ? (data.storage.mediaBytes === null ? null : fmtBytes(data.storage.mediaBytes)) : null,
      note: data ? t('待清理过期媒体 {{count}} 份', { count: data.storage.expiredPending }) : undefined,
      path: '/admin/system', icon: <HardDrive size={24} aria-hidden="true" />, tone: 'pink',
    },
    {
      key: 'backup', label: t('备份'), value: data ? data.backup.count : null,
      note: data ? (data.backup.lastAt ? t('最近 {{date}}', { date: fmtDateTime(data.backup.lastAt) }) : t('还没有备份,建议立即创建')) : undefined,
      path: '/admin/system', icon: <DatabaseBackup size={24} aria-hidden="true" />, tone: 'lavender',
    },
  ]

  /* 待处理列表:全部由实测数字驱动,0 项也如实显示 */
  const todos = data ? [
    { key: 'videos', icon: <Clapperboard size={16} aria-hidden="true" />, tone: '#f0ebfe', color: '#8b5cf6', title: t('新视频等待老师点评'), sub: t('有点评任务排队中'), count: data.videos.pendingReview, path: '/admin/videos' },
    { key: 'ai-failed', icon: <AlertTriangle size={16} aria-hidden="true" />, tone: '#fde9ec', color: '#f43f5e', title: t('AI 任务失败需处理'), sub: t('需要检查并处理失败任务'), count: aiFailed ?? 0, path: '/admin/videos' },
    { key: 'gifts', icon: <Gift size={16} aria-hidden="true" />, tone: '#fff6dc', color: '#e3a008', title: t('待发放礼品'), sub: t('有奖励待发放给学员'), count: data.gifts.pending, path: '/admin/rewards' },
    { key: 'cleanup', icon: <HardDrive size={16} aria-hidden="true" />, tone: '#fce8f1', color: '#ec4899', title: t('过期媒体待清理'), sub: t('请及时处理存储空间告警'), count: data.storage.expiredPending, path: '/admin/system' },
  ] : []

  const pendingTotal = data ? todos.reduce((sum, item) => sum + item.count, 0) : 0
  const backupFresh = data ? (data.backup.lastAt !== null && Date.now() - new Date(data.backup.lastAt).getTime() < 48 * 3600 * 1000) : null

  return <section className="admin-overview" aria-labelledby="admin-overview-title">
    <h2 className="sd-section-title" id="admin-overview-title">{t('系统概览与待处理事项')}</h2>
    {userName && <p className="admin-overview-greeting">{t('{{greeting}}，{{name}}', { greeting: t(greetingWord()), name: userName })}</p>}
    <p className="admin-overview-sub">{t('专注音乐教育，让更多学员在音乐中成长；数据实时测自服务端,测不到的项目显示「未知」。')}</p>
    {loading && <p role="status" className="admin-overview-loading">{t('正在读取概览数据…')}</p>}
    {!loading && failed && <div><p role="alert" className="notice notice-error">{t('概览数据读取失败,请稍后刷新重试。')}</p><button type="button" onClick={() => setReadRequest((value) => value + 1)}>{t('重新读取概览')}</button></div>}
    {!loading && !failed && <>
      <div className="admin-overview-grid">
        {metrics.map((metric) => <button key={metric.key} type="button" className={`admin-overview-card tone-${metric.tone}`} onClick={() => onNavigate(metric.path)}>
          <span className="admin-overview-icon" aria-hidden="true">{metric.icon}</span>
          <span className="admin-overview-body">
            <span className="admin-overview-label">{metric.label}</span>
            <span className={`admin-overview-value${metric.value === null ? ' unknown' : ''}`}>{metric.value === null ? t('未知') : metric.value}</span>
            {metric.note && <span className="admin-overview-note">{metric.note}</span>}
          </span>
        </button>)}
      </div>

      {/* 任务趋势:近 14 天每日 AI 任务数(纯 SVG;失败如实提示,不影响其它模块) */}
      <div className="admin-mini-card admin-trend-card">
        <h3>{t('任务趋势')}<span className="admin-trend-range">{t('近 14 天')}</span></h3>
        {trends
          ? <TaskTrendChart days={trends} />
          : trendsFailed
            ? <div><p className="onboarding-hint" role="alert">{t('任务趋势读取失败，请刷新重试。')}</p><button type="button" onClick={() => setReadRequest((value) => value + 1)}>{t('重新读取任务趋势')}</button></div>
            : <p className="onboarding-hint">{t('正在读取任务趋势…')}</p>}
      </div>

      <div className="admin-overview-panels">
        {/* AI 任务概览:点评与素材两线的实测计数;每日趋势见上方「任务趋势」 */}
        <div className="admin-mini-card">
          <h3>{t('AI 任务概览')}<button type="button" className="text-button" onClick={() => onNavigate('/admin/assets')}>{t('查看任务 ›')}</button></h3>
          <ul className="admin-health-list">
            <li className="admin-health-row"><Hourglass size={15} aria-hidden="true" /><b>{t('排队中')}</b><span>{t('点评 {{review}} · 素材 {{assets}}', { review: data?.aiTasks.review.queued ?? '—', assets: data?.aiTasks.assets.queued ?? '—' })}</span></li>
            <li className="admin-health-row"><Sparkles size={15} aria-hidden="true" /><b>{t('运行中')}</b><span>{t('点评 {{review}} · 素材 {{assets}}', { review: data?.aiTasks.review.running ?? '—', assets: data?.aiTasks.assets.running ?? '—' })}</span></li>
            <li className="admin-health-row"><AlertTriangle size={15} aria-hidden="true" /><b>{t('失败')}</b><span>{t('点评 24h {{review}} · 素材 {{assets}}', { review: data?.aiTasks.review.failed24h ?? '—', assets: data?.aiTasks.assets.failed ?? '—' })}</span></li>
            <li className="admin-health-row"><Coins size={15} aria-hidden="true" /><b>{t('Kimi 24h 调用')}</b><span>{data ? t('{{calls}} 次(失败 {{failed}})', { calls: data.kimi.calls24h, failed: data.kimi.failed24h }) : '—'}</span></li>
          </ul>
          <p className="admin-health-foot">{t('每日任务总数/成功/失败趋势见上方「任务趋势」。')}</p>
        </div>

        {/* 待处理列表 */}
        <div className="admin-mini-card">
          <h3>{t('待处理列表')}<button type="button" className="text-button" onClick={() => onNavigate('/admin/videos')}>{t('查看更多 ›')}</button></h3>
          <ul className="admin-todo-list">
            {todos.map((item) => <li key={item.key}>
              <button type="button" className="admin-todo-item" onClick={() => onNavigate(item.path)}>
                <span className="admin-todo-icon" style={{ background: item.tone, color: item.color }} aria-hidden="true">{item.icon}</span>
                <span className="admin-todo-body"><b>{item.title}</b><small>{item.sub}</small></span>
                <span className="admin-todo-count">{item.count}</span>
                <ChevronRight size={15} className="admin-todo-arrow" aria-hidden="true" />
              </button>
            </li>)}
          </ul>
        </div>

        {/* 系统健康状态:由实测数据推导,测不到即「未知」 */}
        <div className="admin-mini-card">
          <h3>{t('系统健康状态')}<button type="button" className="text-button" onClick={() => onNavigate('/admin/system')}>{t('查看详情 ›')}</button></h3>
          <ul className="admin-health-list">
            <li className="admin-health-row"><Server size={15} aria-hidden="true" /><b>{t('API 服务')}</b>{data ? healthBadge('ok', t('正常')) : healthBadge('unknown', t('未知'))}</li>
            <li className="admin-health-row"><Cloud size={15} aria-hidden="true" /><b>{t('AI 服务')}</b>{data
              ? (data.kimi.failed24h === 0 ? healthBadge('ok', t('正常')) : healthBadge('warn', t('24h 失败 {{count}} 次', { count: data.kimi.failed24h })))
              : healthBadge('unknown', t('未知'))}</li>
            <li className="admin-health-row"><HardDrive size={15} aria-hidden="true" /><b>{t('存储服务')}</b>{data
              ? (data.storage.mediaBytes === null ? healthBadge('unknown', t('未知')) : healthBadge('ok', fmtBytes(data.storage.mediaBytes)))
              : healthBadge('unknown', t('未知'))}</li>
            <li className="admin-health-row"><ShieldCheck size={15} aria-hidden="true" /><b>{t('备份任务')}</b>{data
              ? (data.backup.count === 0 ? healthBadge('warn', t('还没有备份')) : backupFresh ? healthBadge('ok', t('正常')) : healthBadge('warn', t('最近备份超过 48h')))
              : healthBadge('unknown', t('未知'))}</li>
            <li className="admin-health-row"><ListChecks size={15} aria-hidden="true" /><b>{t('运维开关')}</b>{data
              ? <span>{t(data.ops.aiPaused ? 'AI 消费已暂停' : 'AI 消费运行中')} · {t(data.ops.maintenance ? '维护模式开启' : '正常服务')}</span>
              : healthBadge('unknown', t('未知'))}</li>
          </ul>
          <p className="admin-health-foot">{t('数据实时测自服务端,异常项请到「系统」栏目处理。')}</p>
        </div>
      </div>

      {/* 运行横幅:有待处理如实报数,全部清零才显示「有序运行」 */}
      {data && (pendingTotal === 0
        ? <div className="admin-banner admin-banner-green">
          <span className="admin-banner-icon" aria-hidden="true"><Sprout size={22} /></span>
          <div className="admin-banner-body"><b>{t('一切都在有序运行中')}</b><small>{t('和胖哒一起,让更多学员爱上音乐!')}</small></div>
        </div>
        : <div className="admin-banner">
          <span className="admin-banner-icon" aria-hidden="true"><ListChecks size={22} /></span>
            <div className="admin-banner-body"><b>{t('还有 {{count}} 项待处理事项', { count: pendingTotal })}</b><small>{t('点击上方待处理列表逐项跟进。')}</small></div>
        </div>)}
    </>}
  </section>
}

/**
 * 任务趋势折线图(纯 SVG,无第三方依赖):三线=AI 任务总数/成功/失败;
 * y 轴 0/半/满三档网格,x 轴首/中/末三个日期标签;每个数据点带 title 悬停详情。
 */
function TaskTrendChart({ days }: { days: AdminTaskTrendDay[] }) {
  const { t } = useTranslation('adminOverview')
  if (days.length === 0) return <p className="onboarding-hint">{t('暂无任务趋势数据。')}</p>
  const W = 720
  const H = 240
  const PAD = { top: 16, right: 16, bottom: 30, left: 44 }
  const innerW = W - PAD.left - PAD.right
  const innerH = H - PAD.top - PAD.bottom
  const maxValue = Math.max(5, ...days.map((day) => day.total))
  const x = (index: number) => PAD.left + (days.length > 1 ? (index / (days.length - 1)) * innerW : innerW / 2)
  const y = (value: number) => PAD.top + innerH - (value / maxValue) * innerH
  const line = (key: 'total' | 'succeeded' | 'failed') => days.map((day, index) => `${x(index)},${y(day[key])}`).join(' ')
  const labelIndexes = [...new Set([0, Math.floor((days.length - 1) / 2), days.length - 1])]
  return <>
    <svg viewBox={`0 0 ${W} ${H}`} className="admin-trend-svg" role="img" aria-label={t('近 {{count}} 天任务趋势折线图', { count: days.length })}>
      {[0, 0.5, 1].map((ratio) => {
        const gy = PAD.top + innerH * (1 - ratio)
        return <g key={ratio}>
          <line x1={PAD.left} x2={W - PAD.right} y1={gy} y2={gy} className="admin-trend-grid" />
          <text x={PAD.left - 8} y={gy + 4} textAnchor="end" className="admin-trend-tick">{Math.round(maxValue * ratio)}</text>
        </g>
      })}
      {labelIndexes.map((index) => (
        <text key={index} x={x(index)} y={H - 8} textAnchor="middle" className="admin-trend-tick">{days[index].date.slice(5)}</text>
      ))}
      <polyline points={line('total')} className="admin-trend-line admin-trend-total" />
      <polyline points={line('succeeded')} className="admin-trend-line admin-trend-succeeded" />
      <polyline points={line('failed')} className="admin-trend-line admin-trend-failed" />
      {days.map((day, index) => (
        <circle key={day.date} cx={x(index)} cy={y(day.total)} r="3" className="admin-trend-point">
          <title>{t('{{date}}：总数 {{total}} · 成功 {{succeeded}} · 失败 {{failed}}', { date: day.date, total: day.total, succeeded: day.succeeded, failed: day.failed })}</title>
        </circle>
      ))}
    </svg>
    <ul className="admin-trend-legend">
      <li><span className="admin-dot admin-trend-dot-total" aria-hidden="true" />{t('AI 任务总数')}</li>
      <li><span className="admin-dot admin-trend-dot-succeeded" aria-hidden="true" />{t('成功')}</li>
      <li><span className="admin-dot admin-trend-dot-failed" aria-hidden="true" />{t('失败')}</li>
    </ul>
  </>
}
