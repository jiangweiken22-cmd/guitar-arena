/**
 * P10 管理后台 · 审计和系统页。
 * 审计日志表(动作中文标签) + 系统健康卡(uptime/db 大小/表行数/24h Kimi 成败)
 * + 磁盘使用 donut(statfs 实测,不可测如实降级) + 任务服务概览 4 卡(system/overview 实测计数)
 * + Kimi/MiniMax 调用记录(状态筛选,错误码/错误信息) + 备份列表/新建备份/下载/恢复(输入 RESTORE 二次确认,
 * 恢复前服务端自动做 pre-restore 安全快照)。配置写入统一放在 /admin/config；这里仅展示健康、运维和审计。
 * 审计筛选行(原型 管理审计):日期范围(起止)/操作者/操作类型/结果 四维 + 动作关键字;
 * 动作列为分类色 chip,结果列为成功/失败徽章,操作人显示显示名。
 */

import React, { useCallback, useEffect, useState } from 'react'
import { AlertTriangle, Clapperboard, Database, DatabaseBackup, HardDrive, Image as ImageIcon, ListChecks, Plus, RefreshCw, Server, Sparkles } from 'lucide-react'

import {
  createAdminBackup,
  downloadAdminBackup,
  fetchAdminAuditLogs,
  fetchAdminBackups,
  fetchAdminKimiCalls,
  fetchAdminSystemDisk,
  fetchAdminSystemHealth,
  fetchAdminSystemOverview,
  previewAdminCleanup,
  restoreAdminBackup,
  runAdminCleanup,
  setAdminAiConsumption,
  setAdminMaintenance,
  type AdminBackupRow,
  type AdminCleanupResult,
  type AdminKimiCallRow,
  type AdminSystemDisk,
  type AdminSystemHealth,
  type AdminSystemOverview,
} from '../../lib/api/admin'
import type { AdminAuditActor, AdminAuditLogRow } from '../../lib/api/admin'
import { AUDIT_ACTION_LABELS, auditActionCategory, auditActionLabel, auditActionResult } from './auditLabels'
import { AdminDialog, AdminDialogActions, AdminNotice, StatusBadge, fmtBytes, fmtDateTime, fmtUptime } from './shared'
import { useReauthGuard } from './useReauthGuard'
import { useAdminSystemText } from '../../i18n/adminSystemResources'
import { adminMessage as message, adminErrorMessage, renderAdminMessage, type AdminMessage } from '../../i18n/adminMessages'

const BACKUP_KIND_LABELS: Record<string, string> = {
  manual: '手动备份',
  'pre-restore': '恢复前安全快照',
  'restore-point': '恢复点',
}

/** 健康卡里优先展示的几张表(其余折叠为小字)。 */
const HEALTH_MAIN_TABLES = ['users', 'practice_sessions', 'point_ledger', 'generated_assets', 'kimi_calls', 'audit_logs']

/** 审计四维筛选 + 动作关键字;空串表示该维度不限。 */
type AuditFilterState = { q: string; from: string; to: string; actorId: string; action: string; result: '' | 'succeeded' | 'failed' }
const EMPTY_AUDIT_FILTERS: AuditFilterState = { q: '', from: '', to: '', actorId: '', action: '', result: '' }

function configSourceLabel(source: string | null | undefined): string {
  if (source === 'env') return '环境变量'
  if (source === 'db' || source === 'published') return '后台配置'
  if (source === 'default') return '默认值'
  return '未配置'
}

/* Backward-compatible health payload guard: an older API may omit the newly
 * added env/ops/provider blocks. Normalize once so the admin page never turns
 * a partial deployment response into a blank screen. */
function normalizeAdminHealth(input: AdminSystemHealth): AdminSystemHealth {
  const raw = input as AdminSystemHealth & {
    env?: Partial<AdminSystemHealth['env']>
    ops?: Partial<AdminSystemHealth['ops']>
    providers24h?: AdminSystemHealth['providers24h']
  }
  const env = raw.env
  const upstream = env?.upstream
  return {
    ...input,
    db: { path: input.db?.path ?? null, bytes: input.db?.bytes ?? null },
    providers24h: raw.providers24h ?? {
      kimi: input.kimi24h ?? { total: 0, succeeded: 0, failed: 0 },
      minimax: { total: 0, succeeded: 0, failed: 0 },
    },
    ops: { aiPaused: raw.ops?.aiPaused === true, maintenance: raw.ops?.maintenance === true },
    env: {
      api: env?.api ?? { host: null, port: null },
      paths: env?.paths ?? { dataDir: null, db: input.db?.path ?? null, media: null, backups: null },
      ...(env?.storage ? { storage: env.storage } : {}),
      https: env?.https ?? { forwardedProto: null, secureCookie: false, note: '健康接口未返回 HTTPS 信息' },
      upstream: {
        kimiBaseUrlSource: upstream?.kimiBaseUrlSource ?? 'default',
        kimiKeySource: upstream?.kimiKeySource ?? null,
        minimax: upstream?.minimax ?? {
          configured: false,
          keySource: null,
          model: null,
          modelSource: null,
          baseUrl: null,
          baseUrlSource: null,
        },
        ...(upstream?.minimaxSpeech ? { minimaxSpeech: upstream.minimaxSpeech } : {}),
      },
      secrets: env?.secrets ?? { configMasterKeySource: 'local-file', configMasterKeyAvailable: false },
    },
  }
}

export function AdminSystemPage({ section = 'all' }: { section?: 'all' | 'system' | 'audit' }) {
  const text = useAdminSystemText()
  const showSystem = section !== 'audit'
  const showAudit = section !== 'system'
  const [logs, setLogs] = useState<AdminAuditLogRow[]>([])
  /* P5c-3:审计分页与动作过滤(服务端分页,规格 §4.4);四维筛选(from/to/actorId/action/result)+ 动作关键字 */
  const [logTotal, setLogTotal] = useState(0)
  const [logPage, setLogPage] = useState(1)
  const [logFilterInputs, setLogFilterInputs] = useState<AuditFilterState>(EMPTY_AUDIT_FILTERS)
  const [logFilters, setLogFilters] = useState<AuditFilterState>(EMPTY_AUDIT_FILTERS)
  const [logActors, setLogActors] = useState<AdminAuditActor[]>([])
  const LOG_PAGE_SIZE = 20
  const [health, setHealth] = useState<AdminSystemHealth | null>(null)
  const [lastChecked, setLastChecked] = useState<Date | null>(null)
  const [calls, setCalls] = useState<AdminKimiCallRow[]>([])
  const [callStatus, setCallStatus] = useState('')
  const [callProvider, setCallProvider] = useState<'kimi' | 'minimax'>('kimi')
  const [backups, setBackups] = useState<AdminBackupRow[]>([])
  /* 磁盘使用 donut / 任务服务概览(原型中部两卡):独立失败态,诚实降级 */
  const [disk, setDisk] = useState<AdminSystemDisk | null>(null)
  const [diskFailed, setDiskFailed] = useState(false)
  const [overview, setOverview] = useState<AdminSystemOverview | null>(null)
  const [overviewFailed, setOverviewFailed] = useState(false)
  const [notice, setNotice] = useState<AdminMessage>('')
  const [error, setError] = useState<AdminMessage>('')
  const [busy, setBusy] = useState(false)
  const [restoreFor, setRestoreFor] = useState<AdminBackupRow | null>(null)
  const [auditDetail, setAuditDetail] = useState<AdminAuditLogRow | null>(null)
  /* P5c 受控运维(规格 §4.4) */
  const [aiPauseAsk, setAiPauseAsk] = useState(false)
  const [maintenanceAsk, setMaintenanceAsk] = useState(false)
  const [cleanupPreview, setCleanupPreview] = useState<AdminCleanupResult | null>(null)
  const [cleanupAsk, setCleanupAsk] = useState(false)

  /* P4c:敏感操作(整库恢复)被 403 reauth-required 拦截时弹密码复验,复验成功自动重试;取消则静默。 */
  const { guardReauth, reauthDialog } = useReauthGuard()
  const run = useCallback(async (action: () => Promise<AdminMessage>) => {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const message = await guardReauth(action)
      if (message === null) return false
      setNotice(message)
      return true
    } catch (cause) {
      setError(adminErrorMessage(cause))
      return false
    } finally {
      setBusy(false)
    }
  }, [guardReauth])

  const loadLogs = useCallback(async (page: number, filters: AuditFilterState) => {
    const result = await fetchAdminAuditLogs({
      page,
      pageSize: LOG_PAGE_SIZE,
      q: filters.q,
      from: filters.from,
      to: filters.to,
      actorId: filters.actorId,
      action: filters.action,
      result: filters.result,
    })
    setLogs(result.logs)
    setLogTotal(result.total)
    setLogPage(result.page)
    /* 滚动发布兼容:旧服务端不返回 actors 时保留现有候选,不清空下拉 */
    if (result.actors) setLogActors(result.actors)
  }, [LOG_PAGE_SIZE])
  const loadHealth = useCallback(async () => {
    setHealth(normalizeAdminHealth(await fetchAdminSystemHealth()))
    setLastChecked(new Date())
  }, [])
  const loadCalls = useCallback(async (provider: 'kimi' | 'minimax', status: string) => {
    setCalls(await fetchAdminKimiCalls({ provider, ...(status ? { status } : {}) }))
  }, [])
  const loadBackups = useCallback(async () => setBackups(await fetchAdminBackups()), [])
  /* 磁盘用量与任务计数独立降级:读取失败只影响对应卡片(卡内如实提示),不拖垮整页 */
  const loadDisk = useCallback(async () => {
    try {
      setDisk(await fetchAdminSystemDisk())
      setDiskFailed(false)
    } catch {
      setDiskFailed(true)
    }
  }, [])
  const loadOverview = useCallback(async () => {
    try {
      setOverview(await fetchAdminSystemOverview())
      setOverviewFailed(false)
    } catch {
      setOverviewFailed(true)
    }
  }, [])

  useEffect(() => {
    for (const load of [loadHealth, loadBackups]) {
      load().catch((cause) => setError(adminErrorMessage(cause)))
    }
    void loadDisk()
    void loadOverview()
  }, [loadHealth, loadBackups, loadDisk, loadOverview])
  useEffect(() => {
    loadLogs(1, logFilters).catch((cause) => setError(adminErrorMessage(cause)))
  }, [loadLogs, logFilters])
  useEffect(() => {
    loadCalls(callProvider, callStatus).catch((cause) => setError(adminErrorMessage(cause)))
  }, [callProvider, callStatus, loadCalls])

  /* 兼容前后端滚动发布：旧健康响应缺字段时如实显示“未返回”，不让系统页白屏。 */
  const minimaxUpstream = health?.env.upstream.minimax
  const minimaxSpeech = health?.env.upstream.minimaxSpeech
  const kimi24h = health?.providers24h?.kimi ?? health?.kimi24h ?? { total: 0, failed: 0 }
  const minimax24h = health?.providers24h?.minimax ?? { total: 0, failed: 0 }
  /* 审计筛选:是否有任一维度生效 + 分页行内的筛选摘要 */
  const hasLogFilters = Object.values(logFilters).some(Boolean)
  const logFilterActor = logFilters.actorId ? logActors.find((actor) => actor.id === logFilters.actorId) : null
  const logFilterDesc = [
    logFilters.from || logFilters.to ? `${logFilters.from || '…'} ~ ${logFilters.to || '…'}` : '',
    logFilterActor ? (logFilterActor.displayName ?? logFilterActor.username) : '',
    logFilters.action ? text(auditActionLabel(logFilters.action)) : '',
    logFilters.result ? (logFilters.result === 'failed' ? text('失败') : text('成功')) : '',
    logFilters.q ? text('关键字 {{q}}', { q: logFilters.q }) : '',
  ].filter(Boolean).join(' · ')

  return <section className="admin-page" aria-labelledby="admin-system-title">
    <header className="admin-page-head">
      <h2 className="admin-page-title" id="admin-system-title">{section === 'audit' ? text('操作审计') : section === 'system' ? text('系统状态') : text('审计和系统')}</h2>
      <p className="admin-page-sub">{section === 'audit' ? text('记录关键操作行为，保障平台安全与合规。') : text('保障平台稳定运行，数据安全可控。')}</p>
    </header>
    <div className="sd-panel admin-panel">
    <AdminNotice notice={renderAdminMessage(notice, text)} error={renderAdminMessage(error, text)} translate={false} />
    {reauthDialog}

    {showSystem && <div className="admin-sys-head">
        <small>{text('最后检测时间:')}{lastChecked ? fmtDateTime(lastChecked.toISOString()) : '—'}</small>
      <button type="button" className="quiet" disabled={busy} onClick={() => void run(async () => {
        await Promise.all([loadHealth(), loadBackups(), loadDisk(), loadOverview()])
        return message('系统状态已重新检测。')
      })}><RefreshCw size={14} aria-hidden="true" />{text('立即检测')}</button>
    </div>}

    {/* 服务状态卡(由健康/备份实测推导;测不到的如实标注) */}
    {showSystem && <div className="admin-service-row" aria-label={text('服务状态概览')}>
      <div className="admin-service-card">
        <span className="admin-service-icon" style={{ background: 'var(--adm-orange-grad)' }} aria-hidden="true"><Server size={20} /></span>
        <div className="admin-service-body"><b>{text('API 服务')}</b>
          {health ? <span className={`admin-badge ${health.status === 'ok' ? 'admin-badge-ok' : 'admin-badge-warn'}`}>{health.status === 'ok' ? text('运行正常') : health.status}</span> : <span className="admin-badge admin-badge-muted">{text('检测中')}</span>}
          <small>{text('接口服务状态')}{health ? ` · ${text('已运行')} ${fmtUptime(health.uptimeSeconds)}` : ''}</small></div>
      </div>
      <div className="admin-service-card">
        <span className="admin-service-icon" style={{ background: 'linear-gradient(135deg,#a78bfa,#8b5cf6)' }} aria-hidden="true"><Database size={20} /></span>
        <div className="admin-service-body"><b>{text('数据库')}</b>
          {health ? <span className="admin-badge admin-badge-ok">{text('读写正常')}</span> : <span className="admin-badge admin-badge-muted">{text('检测中')}</span>}
          <small>{text('数据读写状态')}{health ? ` · ${fmtBytes(health.db.bytes)}` : ''}</small></div>
      </div>
      <div className="admin-service-card">
        <span className="admin-service-icon" style={{ background: 'linear-gradient(135deg,#4ade80,#16a34a)' }} aria-hidden="true"><HardDrive size={20} /></span>
        <div className="admin-service-body"><b>{text('存储服务')}</b>
          {health ? <span className="admin-badge admin-badge-muted">{text('已配置')}</span> : <span className="admin-badge admin-badge-muted">{text('检测中')}</span>}
          <small>{text('对象存储状态(健康接口不探测容量)')}</small></div>
      </div>
      <div className="admin-service-card">
        <span className="admin-service-icon" style={{ background: 'linear-gradient(135deg,#60a5fa,#3b82f6)' }} aria-hidden="true"><DatabaseBackup size={20} /></span>
        <div className="admin-service-body"><b>{text('备份服务')}</b>
          {backups.length > 0 ? <span className="admin-badge admin-badge-ok">{text('{{count}} 份备份', { count: backups.length })}</span> : <span className="admin-badge admin-badge-warn">{text('还没有备份')}</span>}
          <small>{text('备份任务状态')}</small></div>
      </div>
      <div className="admin-service-card">
        <span className="admin-service-icon" style={{ background: 'linear-gradient(135deg,#a78bfa,#7c5ce8)' }} aria-hidden="true"><ImageIcon size={20} /></span>
        <div className="admin-service-body"><b>{text('MiniMax 图片')}</b>
          {minimaxUpstream
            ? <span className={`admin-badge ${minimaxUpstream.configured ? 'admin-badge-ok' : 'admin-badge-warn'}`}>{minimaxUpstream.configured ? text('已配置') : text('未配置 Key')}</span>
            : <span className="admin-badge admin-badge-muted">{text('健康接口未返回')}</span>}
          <small>{minimaxUpstream ? `${minimaxUpstream.model ?? text('未指定模型')} · ${text(configSourceLabel(minimaxUpstream.keySource))}` : text('请更新 API 服务后重新检测')}</small></div>
      </div>
    </div>}

    {/* 磁盘使用情况 + 任务服务概览(原型中部两卡):donut 由 statfs 实测;4 卡计数来自 system/overview 实测 */}
    {showSystem && <div className="admin-sys-grid">
      <section className="admin-mini-card admin-disk-card" aria-labelledby="admin-disk-title">
        <h3 id="admin-disk-title">{text('磁盘使用情况')}</h3>
        {diskFailed
          ? <p className="onboarding-hint" role="alert">{text('磁盘用量读取失败，请点上方「立即检测」重试。')}</p>
          : disk ? <DiskUsageView disk={disk} /> : <p className="onboarding-hint">{text('正在读取磁盘用量…')}</p>}
      </section>
      <section className="admin-mini-card" aria-labelledby="admin-tasksvc-title">
        <h3 id="admin-tasksvc-title">{text('任务服务概览')}</h3>
        {overviewFailed
          ? <p className="onboarding-hint" role="alert">{text('任务计数读取失败，请点上方「立即检测」重试。')}</p>
          : overview ? <TaskServiceCards overview={overview} /> : <p className="onboarding-hint">{text('正在读取任务计数…')}</p>}
      </section>
    </div>}

    {showSystem && <section className="admin-sub" aria-labelledby="admin-health-title">
      <h3 id="admin-health-title">{text('系统健康')}</h3>
      {health ? <div className="admin-health-grid">
        <div className="admin-health-card"><small>{text('运行状态')}</small><b>{health.status === 'ok' ? text('正常') : health.status}</b></div>
        <div className="admin-health-card"><small>{text('已运行')}</small><b>{fmtUptime(health.uptimeSeconds)}</b></div>
        <div className="admin-health-card"><small>{text('数据库大小')}</small><b>{fmtBytes(health.db.bytes)}</b></div>
        <div className="admin-health-card"><small>{text('24h Kimi 调用')}</small><b>{text('{{count}} 次', { count: kimi24h.total })}</b><small><span>{text('成功 {{count}} 次', { count: kimi24h.succeeded ?? Math.max(0, kimi24h.total - kimi24h.failed) })}</span> · <span>{text('失败 {{count}} 次', { count: kimi24h.failed })}</span></small></div>
        <div className="admin-health-card"><small>{text('24h MiniMax 调用')}</small><b>{text('{{count}} 次', { count: minimax24h.total })}</b><small><span>{text('成功 {{count}} 次', { count: minimax24h.succeeded ?? Math.max(0, minimax24h.total - minimax24h.failed) })}</span> · <span>{text('失败 {{count}} 次', { count: minimax24h.failed })}</span></small></div>
      </div> : <p className="onboarding-hint">{text('正在读取健康状态…')}</p>}
      {health && <details className="admin-health-tables">
        <summary>{text('数据表行数')}</summary>
        <ul>
          {HEALTH_MAIN_TABLES.map((table) => <li key={table}><b>{table}</b>：{health.tables[table] ?? 0} 行</li>)}
          {Object.entries(health.tables).filter(([table]) => !HEALTH_MAIN_TABLES.includes(table)).map(([table, count]) => <li key={table}>{table}：{count} 行</li>)}
        </ul>
      </details>}
    </section>}

    {showSystem && health && <section className="admin-sub" aria-labelledby="admin-ops-title">
      <h3 id="admin-ops-title">{text('运维操作')}</h3>

      <div className="admin-ops-row">
        <div>
          <b>{text('AI 消费')}</b>：{health.ops.aiPaused ? <StatusBadge status="paused" label={text('已暂停')} /> : <StatusBadge status="succeeded" label={text('运行中')} />}
          <p className="onboarding-hint">{text('暂停后，视频点评与素材生成任务保持排队、不再消耗 Kimi 用量；识谱等同步请求会提示已暂停。恢复后任务自动继续。')}</p>
        </div>
        <button type="button" className={health.ops.aiPaused ? 'quiet' : 'quiet danger'} disabled={busy}
          onClick={() => {
            if (health.ops.aiPaused) {
              void run(async () => {
                const ops = await setAdminAiConsumption(false)
                await loadHealth()
                return ops.aiPaused ? message('AI 消费已暂停：任务保持排队，不再消耗用量。') : message('AI 消费已恢复，排队任务将继续执行。')
              })
            } else {
              setAiPauseAsk(true)
            }
          }}>{health.ops.aiPaused ? text('恢复 AI 消费') : text('暂停 AI 消费')}</button>
      </div>

      {/* 危险操作安全区:与普通运维视觉隔离;区内操作会立即影响学员/老师,均需二次确认并写审计 */}
      <div className="admin-danger-zone">
        <h3><AlertTriangle size={15} aria-hidden="true" />{text('危险操作区')}</h3>
        <p className="admin-danger-tip">{text('以下操作会立即影响学员与老师的使用，执行前都有二次确认；全部写入审计日志。')}</p>

      <div className="admin-ops-row">
        <div>
          <b>{text('维护模式')}</b>：{health.ops.maintenance ? <StatusBadge status="paused" label={text('维护中')} /> : <StatusBadge status="succeeded" label={text('正常服务')} />}
          <p className="onboarding-hint">{text('开启后，学员与老师的业务请求一律收到「系统维护中」；登录与健康检查不受影响，管理员不受限（以便恢复）。')}</p>
        </div>
        <button type="button" className={health.ops.maintenance ? 'quiet' : 'quiet danger'} disabled={busy}
          onClick={() => {
            if (health.ops.maintenance) {
              void run(async () => {
                await setAdminMaintenance(false)
                await loadHealth()
                return message('维护模式已关闭，学员与老师可以正常使用。')
              })
            } else {
              setMaintenanceAsk(true)
            }
          }}>{health.ops.maintenance ? text('关闭维护模式') : text('开启维护模式')}</button>
      </div>

      <div className="admin-ops-row">
        <div>
          <b>{text('过期媒体清理')}</b>
          <p className="onboarding-hint">{text('练习视频超过保留期会被定时自动清理；这里可以先预览「将删除多少、释放多少空间」，确认无误后再手动执行一轮。评语文案永不删除。')}</p>
          {cleanupPreview && <p className="admin-kv" role="status">{text('预览：将清理 {{rows}} 条过期记录、{{orphans}} 个孤儿文件，约释放 {{bytes}}。', { rows: cleanupPreview.rowsCleared, orphans: cleanupPreview.orphansRemoved, bytes: fmtBytes(cleanupPreview.bytes) })}</p>}
        </div>
        <div className="admin-actions">
          <button type="button" className="quiet" disabled={busy} onClick={() => void run(async () => {
            const preview = await previewAdminCleanup()
            setCleanupPreview(preview)
            return preview.rowsCleared + preview.orphansRemoved > 0
              ? message('预览完成：可清理 {{count}} 项，约 {{bytes}}。', { count: preview.rowsCleared + preview.orphansRemoved, bytes: fmtBytes(preview.bytes) })
              : message('预览完成：当前没有需要清理的过期媒体。')
          })}>{text('预览清理')}</button>
          {cleanupPreview && cleanupPreview.rowsCleared + cleanupPreview.orphansRemoved > 0 &&
            <button type="button" className="quiet danger" disabled={busy} onClick={() => setCleanupAsk(true)}>{text('执行清理…')}</button>}
        </div>
      </div>
      </div>

      <details className="admin-health-tables">
        <summary>{text('环境信息（只读）')}</summary>
        <ul>
          <li><b>{text('API 地址')}</b>：{health.env.api.host ?? '—'}{health.env.api.port ? `（${text('端口')} ${health.env.api.port}）` : ''}</li>
          <li><b>{text('数据目录')}</b>：<code>{health.env.paths.dataDir ?? '—'}</code></li>
          <li><b>{text('数据库')}</b>：<code>{health.env.paths.db ?? '—'}</code></li>
          <li><b>{text('媒体目录')}</b>：<code>{health.env.paths.media ?? '—'}</code></li>
          <li><b>{text('备份目录')}</b>：<code>{health.env.paths.backups ?? '—'}</code></li>
          <li><b>HTTPS</b>：{health.env.https.note}；当前反代头：<code>{health.env.https.forwardedProto ?? text('无')}</code>；Secure Cookie：{health.env.https.secureCookie ? text('已开启') : text('未开启')}</li>
          <li><b>{text('Kimi 上游')}</b>：{text('地址来源')} {health.env.upstream.kimiBaseUrlSource === 'env' ? text('环境变量') : text('默认')}；{text('Key 来源')} {health.env.upstream.kimiKeySource === 'env' ? text('环境变量') : health.env.upstream.kimiKeySource === 'db' ? text('后台配置') : text('未配置')}</li>
          <li><b>{text('MiniMax 上游')}</b>：{minimaxUpstream
            ? <>{minimaxUpstream.configured ? text('已配置') : text('未配置')}；Key 来源 {text(configSourceLabel(minimaxUpstream.keySource))}；模型 <code>{minimaxUpstream.model ?? '—'}</code>（{text(configSourceLabel(minimaxUpstream.modelSource))}）；地址 <code>{minimaxUpstream.baseUrl ?? '—'}</code>（{text(configSourceLabel(minimaxUpstream.baseUrlSource))}）</>
            : text('当前健康接口未返回 MiniMax 配置，请更新 API 服务后重新检测。')}</li>
          <li><b>{text('MiniMax 数拍语音')}</b>：{minimaxSpeech
            ? <>{minimaxSpeech.ready ? text('可生成') : `未就绪（${minimaxSpeech.reason ?? text('原因未知')}）`}；模型 <code>{minimaxSpeech.model ?? '—'}</code>（{text(configSourceLabel(minimaxSpeech.modelSource))}）</>
            : text('当前健康接口未返回语音生成状态。')}</li>
          <li><b>{text('配置主密钥')}</b>：{health.env.secrets.configMasterKeyAvailable ? text('可用') : text('不可用')}（{text('来源：')}{health.env.secrets.configMasterKeySource === 'env' ? text('环境变量') : text('本机密钥文件')}）</li>
        </ul>
      </details>
    </section>}

    {showSystem && <>
    <section className="admin-sub" aria-labelledby="admin-provider-calls-title">
      <h3 id="admin-provider-calls-title">{text('供应商调用审计（兼容表 kimi_calls）')}</h3>
      <div className="teacher-learner-controls">
        <select aria-label={text('筛选调用供应商')} value={callProvider} onChange={(event) => {
          setCallProvider(event.target.value as 'kimi' | 'minimax')
          setCallStatus('')
        }}>
          <option value="kimi">Kimi</option>
          <option value="minimax">MiniMax</option>
        </select>
        <select aria-label={text('筛选调用状态')} value={callStatus} onChange={(event) => setCallStatus(event.target.value)}>
          <option value="">{text('全部状态')}</option>
          <option value="succeeded">{text('成功')}</option>
          <option value="failed">{text('失败')}</option>
        </select>
      </div>
      {calls.length > 0 ? <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={text('{{provider}} 调用记录', { provider: callProvider === 'kimi' ? 'Kimi' : 'MiniMax' })}><table className="admin-table" aria-label={text('{{provider}} 调用记录', { provider: callProvider === 'kimi' ? 'Kimi' : 'MiniMax' })}>
        <thead><tr><th>{text('时间')}</th><th>{text('用户')}</th><th>{text('模型')}</th><th>{text('Token')}</th><th>{text('状态')}</th><th>{text('错误')}</th></tr></thead>
        <tbody>{calls.map((call) => <tr key={call.id}>
          <td data-label={text('时间')}>{fmtDateTime(call.createdAt)}</td>
          <td data-label={text('用户')}>{call.username ?? '—'}</td>
          <td data-label={text('模型')}>{call.model ?? call.modelVersion ?? '—'}</td>
          <td data-label="Token">{call.totalTokens ?? '—'}</td>
          <td data-label={text('状态')}><StatusBadge status={call.status} /></td>
          <td data-label={text('错误')}>{call.status === 'failed' ? <small>{call.errorCode ?? ''}{call.errorMessage ? `：${call.errorMessage}` : ''}</small> : '—'}</td>
        </tr>)}</tbody>
      </table></div> : <p className="onboarding-hint">{text('没有调用记录。')}</p>}
    </section>

    <section className="admin-sub" aria-labelledby="admin-backups-title">
      <div className="admin-backup-head">
        <div className="admin-backup-head-text">
          <h3 id="admin-backups-title">{text('备份列表')}</h3>
          <p>{text('管理系统数据备份，支持手动备份与恢复；恢复前服务端会自动创建安全快照。')}</p>
        </div>
        <button type="button" className="primary" disabled={busy} onClick={() => void run(async () => {
          const backup = await createAdminBackup()
          await Promise.all([loadBackups(), loadDisk()])
          return message('已创建备份 {{name}}（{{bytes}}）。', { name: backup.name, bytes: fmtBytes(backup.bytes) })
        })}><Plus size={15} aria-hidden="true" />{text('新建备份')}</button>
      </div>
      {backups.length > 0 ? <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={text('备份列表')}><table className="admin-table" aria-label={text('备份列表')}>
        <thead><tr><th>{text('备份名称')}</th><th>{text('类型')}</th><th>{text('创建时间')}</th><th>{text('大小')}</th><th>{text('操作人')}</th><th>{text('状态')}</th><th>{text('操作')}</th></tr></thead>
        <tbody>{backups.map((backup) => <tr key={backup.id}>
          <td data-label={text('备份名称')}><code className="admin-backup-name">{backup.name}</code></td>
          <td data-label={text('类型')}>{text(BACKUP_KIND_LABELS[backup.kind] ?? backup.kind)}</td>
          <td data-label={text('创建时间')}>{fmtDateTime(backup.createdAt)}</td>
          <td data-label={text('大小')}>{fmtBytes(backup.bytes)}</td>
          <td data-label={text('操作人')}>{backup.actor ?? '—'}</td>
          <td data-label={text('状态')}>{backup.status === 'available'
            ? <StatusBadge status="succeeded" label={text('可用')} />
            : <StatusBadge status="failed" label={text('文件缺失')} />}</td>
          <td className="admin-actions" data-label={text('操作')}>
            <button type="button" className="quiet" disabled={busy || backup.status !== 'available'} onClick={() => void run(async () => {
              await downloadAdminBackup(backup.id)
              return message('备份已开始下载，请在浏览器下载列表中查看。')
            })}>{text('下载')}</button>
            <button type="button" className="quiet danger" disabled={busy || backup.status !== 'available'}
              title={backup.status !== 'available' ? text('备份文件已不存在，无法恢复') : undefined}
              onClick={() => setRestoreFor(backup)}>{text('恢复')}</button>
          </td>
        </tr>)}</tbody>
      </table></div> : <p className="onboarding-hint">{text('还没有备份记录。')}</p>}
    </section>
    </>}

    {showAudit && <section className="admin-sub" aria-labelledby="admin-audit-title">
      <h3 id="admin-audit-title">{text('操作审计日志')}</h3>
      {/* 四维筛选(原型 管理审计):日期范围/操作者/操作类型/结果 + 动作关键字;点「筛选」统一应用 */}
      <div className="admin-audit-controls">
        <label className="admin-field admin-audit-filter-date">{text('起始日期')}
          <input type="date" aria-label={`${text('审计')}${text('起始日期')}`} value={logFilterInputs.from}
            onChange={(event) => setLogFilterInputs((prev) => ({ ...prev, from: event.target.value }))} />
        </label>
        <label className="admin-field admin-audit-filter-date">{text('截止日期')}
          <input type="date" aria-label={`${text('审计')}${text('截止日期')}`} value={logFilterInputs.to}
            onChange={(event) => setLogFilterInputs((prev) => ({ ...prev, to: event.target.value }))} />
        </label>
        <label className="admin-field admin-audit-filter-select">{text('操作者')}
          <select aria-label={`${text('按操作者筛选')}${text('审计日志')}`} value={logFilterInputs.actorId}
            onChange={(event) => setLogFilterInputs((prev) => ({ ...prev, actorId: event.target.value }))}>
            <option value="">{text('全部操作者')}</option>
            {logActors.map((actor) => <option key={actor.id} value={actor.id}>{actor.displayName ?? actor.username}</option>)}
          </select>
        </label>
        <label className="admin-field admin-audit-filter-select">{text('操作类型')}
          <select aria-label={`${text('按操作类型筛选')}${text('审计日志')}`} value={logFilterInputs.action}
            onChange={(event) => setLogFilterInputs((prev) => ({ ...prev, action: event.target.value }))}>
            <option value="">{text('全部类型')}</option>
            {Object.entries(AUDIT_ACTION_LABELS).map(([value, label]) => <option key={value} value={value}>{text(label)}</option>)}
          </select>
        </label>
        <label className="admin-field admin-audit-filter-select">{text('结果')}
          <select aria-label={`${text('按结果筛选')}${text('审计日志')}`} value={logFilterInputs.result}
            onChange={(event) => setLogFilterInputs((prev) => ({ ...prev, result: event.target.value as AuditFilterState['result'] }))}>
            <option value="">{text('全部结果')}</option>
            <option value="succeeded">{text('成功')}</option>
            <option value="failed">{text('失败')}</option>
          </select>
        </label>
        <label className="admin-field admin-audit-filter">{text('关键字')}
          <input type="text" aria-label={text('按动作筛选审计日志')} value={logFilterInputs.q} placeholder={text('动作关键字，如 admin.cleanup')}
            onChange={(event) => setLogFilterInputs((prev) => ({ ...prev, q: event.target.value }))}
            onKeyDown={(event) => { if (event.key === 'Enter') setLogFilters({ ...logFilterInputs, q: logFilterInputs.q.trim() }) }} />
        </label>
        <div className="admin-actions">
          <button type="button" className="quiet" disabled={busy} onClick={() => setLogFilters({ ...logFilterInputs, q: logFilterInputs.q.trim() })}>{text('筛选')}</button>
          {hasLogFilters && <button type="button" className="quiet" disabled={busy} onClick={() => { setLogFilterInputs(EMPTY_AUDIT_FILTERS); setLogFilters(EMPTY_AUDIT_FILTERS) }}>{text('清除筛选')}</button>}
          <button type="button" className="quiet" disabled={busy} onClick={() => void run(async () => { await loadLogs(logPage, logFilters); return message('审计日志已刷新。') })}>{text('刷新日志')}</button>
        </div>
      </div>
      {logs.length > 0 ? <>
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={text('审计日志')}><table className="admin-table" aria-label={text('审计日志')}>
          <thead><tr><th>{text('时间')}</th><th>{text('操作人')}</th><th>{text('动作')}</th><th>{text('结果')}</th><th>{text('目标账号')}</th><th>{text('详情')}</th><th>{text('操作')}</th></tr></thead>
          <tbody>{logs.map((log) => {
            const logResult = log.result ?? auditActionResult(log.action)
            return <tr key={log.id}>
            <td data-label={text('时间')}>{fmtDateTime(log.createdAt)}</td>
            <td data-label={text('操作人')}>{log.actorDisplayName ?? log.actorUsername}</td>
            <td data-label={text('动作')}>
              <span className={`admin-chip admin-chip-${auditActionCategory(log.action)}`} title={log.action}>{text(auditActionLabel(log.action))}</span>
            </td>
            <td data-label={text('结果')}><StatusBadge status={logResult} label={logResult === 'failed' ? text('失败') : text('成功')} /></td>
            <td data-label={text('目标账号')}>{log.targetUserId ?? '—'}</td>
            <td data-label={text('详情')}><small>{summarizePayload(log.payloadJson)}</small></td>
            <td data-label={text('操作')} className="admin-actions">
              <button type="button" className="quiet" onClick={() => setAuditDetail(log)}>{text('查看详情')}</button>
            </td>
          </tr>})}</tbody>
        </table></div>
        <div className="admin-pagination">
          <button type="button" className="quiet" disabled={busy || logPage <= 1}
            onClick={() => void loadLogs(logPage - 1, logFilters).catch((cause) => setError(adminErrorMessage(cause)))}>{text('上一页')}</button>
          <span className="admin-page-info">{text('第 {{page}} 页 · 共 {{total}} 条', { page: logPage, total: logTotal })}{logFilterDesc ? text('（筛选：{{desc}}）', { desc: logFilterDesc }) : ''}</span>
          <button type="button" className="quiet" disabled={busy || logPage * LOG_PAGE_SIZE >= logTotal}
            onClick={() => void loadLogs(logPage + 1, logFilters).catch((cause) => setError(adminErrorMessage(cause)))}>{text('下一页')}</button>
        </div>
      </> : <p className="onboarding-hint">{hasLogFilters ? text('没有符合筛选条件的审计记录。') : text('还没有审计记录。停用/删除账号、重置密码、归档周期、备份恢复等危险操作都会记录在这里。')}</p>}
    </section>}

    {/* 操作详情(原型为右侧抽屉;字段全部来自当前行,无额外请求) */}
    {auditDetail && <AdminDialog title={text('操作详情')} onClose={() => setAuditDetail(null)}>
      <dl className="admin-detail-kv">
        <dt>{text('时间')}</dt><dd>{fmtDateTime(auditDetail.createdAt)}</dd>
        <dt>{text('操作人')}</dt><dd>{auditDetail.actorDisplayName ?? auditDetail.actorUsername}</dd>
        <dt>{text('动作')}</dt><dd>{text(auditActionLabel(auditDetail.action))}（{auditDetail.action}）</dd>
        <dt>{text('结果')}</dt><dd><StatusBadge
          status={auditDetail.result ?? auditActionResult(auditDetail.action)}
          label={(auditDetail.result ?? auditActionResult(auditDetail.action)) === 'failed' ? text('失败') : text('成功')} /></dd>
        <dt>{text('目标账号')}</dt><dd>{auditDetail.targetUserId ?? '—'}</dd>
        <dt>{text('详细参数')}</dt><dd>{summarizePayload(auditDetail.payloadJson)}</dd>
      </dl>
    </AdminDialog>}

    {restoreFor && <RestoreDialog backup={restoreFor} busy={busy} text={text} onClose={() => setRestoreFor(null)} onConfirm={(backup) => void run(async () => { const result = await restoreAdminBackup(backup.id, 'RESTORE')
      setRestoreFor(null)
      await Promise.all([loadBackups(), loadHealth(), loadLogs(1, logFilters)])
      return message('已从 {{date}} 的备份恢复（{{tables}} 张表）。恢复前已自动创建安全快照。', { date: fmtDateTime(backup.createdAt), tables: result.tables })
    })} />}

    {aiPauseAsk && <AdminDialog danger title={text('暂停 AI 消费')} onClose={() => setAiPauseAsk(false)}>
      <p><b>{text('暂停后，视频点评与素材生成任务会保持排队，不再消耗 AI 用量。')}</b></p>
      <p>{text('同步识谱等请求会提示已暂停；恢复后排队任务才会继续。此操作会写入审计日志。')}</p>
      <AdminDialogActions confirmLabel={text('确认暂停')} confirmDanger busy={busy}
        onCancel={() => setAiPauseAsk(false)}
        onConfirm={() => void run(async () => {
          const ops = await setAdminAiConsumption(true)
          setAiPauseAsk(false)
          await loadHealth()
          return ops.aiPaused ? message('AI 消费已暂停：任务保持排队，不再消耗用量。') : message('AI 消费未能暂停，请刷新后重试。')
        })} />
    </AdminDialog>}

    {maintenanceAsk && <AdminDialog danger title={text('开启维护模式')} onClose={() => setMaintenanceAsk(false)}>
      <p><b>{text('开启后，所有学员和老师将立即无法使用练习、奖励、技能等功能')}</b>（{text('页面提示「系统维护中」')}）。{text('登录不受影响，管理员不受限。')}</p>
      <p>{text('适用于部署升级、数据整理等需要暂时停服的场景。关闭后即刻恢复。')}</p>
      <AdminDialogActions confirmLabel={text('确认开启')} confirmDanger busy={busy}
        onCancel={() => setMaintenanceAsk(false)}
        onConfirm={() => void run(async () => {
          await setAdminMaintenance(true)
          setMaintenanceAsk(false)
          await loadHealth()
          return message('维护模式已开启：学员与老师暂时无法使用，管理员可正常管理。')
        })} />
    </AdminDialog>}

    {cleanupAsk && cleanupPreview && <CleanupDialog preview={cleanupPreview} busy={busy} text={text} onClose={() => setCleanupAsk(false)} onConfirm={() => void run(async () => {
      const result = await runAdminCleanup()
      setCleanupAsk(false)
      setCleanupPreview(null)
      await Promise.all([loadHealth(), loadLogs(1, logFilters)])
      return message('清理完成：删除 {{rows}} 条过期记录、{{orphans}} 个孤儿文件，释放 {{bytes}}{{errors}}。', { rows: result.rowsCleared, orphans: result.orphansRemoved, bytes: fmtBytes(result.bytes), errors: result.cleanErrors > 0 ? message('；{{count}} 项删除失败，将在下轮重试', { count: result.cleanErrors }) : '' })
    })} />}
    </div>
  </section>
}

/** 审计 payload 摘要:Key/密文永不出现(服务端不落),这里只做键值平铺。 */
function summarizePayload(payloadJson: string): string {
  try {
    const payload = JSON.parse(payloadJson) as Record<string, unknown>
    const entries = Object.entries(payload)
    if (entries.length === 0) return '—'
    return entries.map(([key, value]) => `${key}: ${typeof value === 'object' ? JSON.stringify(value) : String(value)}`).join('，')
  } catch {
    return payloadJson
  }
}

/** 恢复备份:二次确认,必须在输入框里完整输入 RESTORE 才能确认。 */
function RestoreDialog({ backup, busy, text, onClose, onConfirm }: {
  backup: AdminBackupRow
  busy: boolean
  text: (key: string, values?: Record<string, string | number>) => string
  onClose: () => void
  onConfirm: (backup: AdminBackupRow) => void
}) {
  const [confirmText, setConfirmText] = useState('')
  return <AdminDialog danger title={text('恢复到 {{date}} 的备份', { date: fmtDateTime(backup.createdAt) })} onClose={onClose}>
    <p><b>{text('这是危险操作：')}</b>{text('当前数据库的全部内容将被这份备份覆盖。')}</p>
    <p>{text('恢复前服务端会自动创建一份「恢复前安全快照」，出问题可以回到恢复前的状态。恢复会写入审计日志。')}</p>
    <label className="admin-field">{text('请输入 RESTORE 确认')}
      <input type="text" aria-label={text('输入 RESTORE 确认恢复')} value={confirmText} onChange={(event) => setConfirmText(event.target.value)} />
    </label>
    <AdminDialogActions confirmLabel={text('确认恢复')} confirmDanger busy={busy} confirmDisabled={confirmText !== 'RESTORE'}
      onCancel={onClose}
      onConfirm={() => onConfirm(backup)} />
  </AdminDialog>
}

/** P5c 执行清理:二次确认,必须在输入框里完整输入 CLEAN 才能确认;确认前展示 dry-run 预览结果。 */
function CleanupDialog({ preview, busy, text, onClose, onConfirm }: {
  preview: AdminCleanupResult
  busy: boolean
  text: (key: string, values?: Record<string, string | number>) => string
  onClose: () => void
  onConfirm: () => void
}) {
  const [confirmText, setConfirmText] = useState('')
  return <AdminDialog danger title={text('执行过期媒体清理')} onClose={onClose}>
    <p>{text('根据预览，本轮将删除 {{rows}} 条过期记录对应的视频文件和 {{orphans}} 个孤儿文件，约释放 {{bytes}}。', { rows: preview.rowsCleared, orphans: preview.orphansRemoved, bytes: fmtBytes(preview.bytes) })}</p>
    <p>{text('评语文案（AI 评语与老师评语）永久保留，不受清理影响；删除的文件无法恢复。清理会写入审计日志。')}</p>
    <label className="admin-field">{text('请输入 CLEAN 确认')}
      <input type="text" aria-label={text('输入 CLEAN 确认清理')} value={confirmText} onChange={(event) => setConfirmText(event.target.value)} />
    </label>
    <AdminDialogActions confirmLabel={text('确认清理')} confirmDanger busy={busy} confirmDisabled={confirmText !== 'CLEAN'}
      onCancel={onClose}
      onConfirm={onConfirm} />
  </AdminDialog>
}

/** 磁盘使用 donut:已用/可用由 statfs 实测;disk 为 null(平台不可测)时只列目录实测字节,不伪造百分比。 */
function DiskUsageView({ disk }: { disk: AdminSystemDisk }) {
  const text = useAdminSystemText()
  const measured = disk.disk
  const total = measured?.totalBytes ?? null
  const free = measured?.freeBytes ?? null
  const used = total !== null && free !== null ? total - free : null
  const percent = used !== null && total ? Math.min(100, Math.max(0, Math.round((used / total) * 100))) : null
  const radius = 54
  const circumference = 2 * Math.PI * radius
  return <div className="admin-disk-body">
    <div className="admin-donut-wrap">
      {percent !== null
        ? <svg viewBox="0 0 140 140" className="admin-donut-svg" role="img" aria-label={text('磁盘已使用 {{percent}}%', { percent })}>
          <circle className="admin-donut-track" cx="70" cy="70" r={radius} />
          <circle className="admin-donut-used" cx="70" cy="70" r={radius}
            strokeDasharray={`${(percent / 100) * circumference} ${circumference}`} transform="rotate(-90 70 70)" />
          <text x="70" y="68" textAnchor="middle" className="admin-donut-pct">{percent}%</text>
          <text x="70" y="86" textAnchor="middle" className="admin-donut-sub">{text('已使用')}</text>
        </svg>
        : <p className="onboarding-hint">{text('当前平台测不到磁盘总量，仅展示目录实测占用：')}</p>}
    </div>
    <ul className="admin-disk-legend">
      {percent !== null && used !== null && total !== null && free !== null && <>
        <li><span className="admin-dot admin-dot-used" aria-hidden="true" />{text('已使用')}<b>{fmtBytes(used)}</b></li>
        <li><span className="admin-dot admin-dot-free" aria-hidden="true" />{text('可用')}<b>{fmtBytes(free)}</b></li>
        <li><span className="admin-dot admin-dot-total" aria-hidden="true" />{text('总容量')}<b>{fmtBytes(total)}</b></li>
      </>}
      <li>{text('数据目录')}<b>{fmtBytes(disk.data.bytes)}</b></li>
      <li>{text('媒体目录')}<b>{fmtBytes(disk.media.bytes)}</b></li>
      <li>{text('备份目录')}<b>{fmtBytes(disk.backups.bytes)}</b></li>
    </ul>
  </div>
}

/** 任务服务概览 4 卡:AI 任务队列/素材任务/视频点评/备份状态,全部来自 system/overview 实测计数。 */
function TaskServiceCards({ overview }: { overview: AdminSystemOverview }) {
  const text = useAdminSystemText()
  const backupFresh = overview.backup.lastAt !== null && Date.now() - new Date(overview.backup.lastAt).getTime() < 48 * 3600 * 1000
  const cards: Array<{ key: string; tone: string; icon: React.ReactNode; title: string; badge: React.ReactNode; lines: string[] }> = [
    {
      key: 'review-queue', tone: 'cyan', icon: <ListChecks size={18} aria-hidden="true" />, title: text('AI 任务队列'),
      badge: overview.aiTasks.review.failed24h > 0
        ? <StatusBadge status="failed" label={text('24h 失败 {{count}}', { count: overview.aiTasks.review.failed24h })} />
        : <StatusBadge status="succeeded" label={text('无失败任务')} />,
      lines: [text('排队 {{queued}} · 运行中 {{running}}', { queued: overview.aiTasks.review.queued, running: overview.aiTasks.review.running })],
    },
    {
      key: 'assets', tone: 'lavender', icon: <Sparkles size={18} aria-hidden="true" />, title: text('素材任务'),
      badge: overview.aiTasks.assets.failed > 0
        ? <StatusBadge status="failed" label={text('24h 失败 {{count}}', { count: overview.aiTasks.assets.failed })} />
        : <StatusBadge status="succeeded" label={text('无失败任务')} />,
      lines: [text('排队 {{queued}} · 生成中 {{running}}', { queued: overview.aiTasks.assets.queued, running: overview.aiTasks.assets.running })],
    },
    {
      key: 'videos', tone: 'peach', icon: <Clapperboard size={18} aria-hidden="true" />, title: text('视频点评'),
      badge: overview.videos.pendingReview > 0
        ? <StatusBadge status="pending" label={text('待点评 {{count}}', { count: overview.videos.pendingReview })} />
        : <StatusBadge status="succeeded" label={text('已清空')} />,
      lines: [text('等待老师点评的视频')],
    },
    {
      key: 'backup', tone: 'blue', icon: <DatabaseBackup size={18} aria-hidden="true" />, title: text('备份状态'),
      badge: overview.backup.count === 0
        ? <StatusBadge status="pending" label={text('还没有备份')} />
        : backupFresh ? <StatusBadge status="succeeded" label={text('48h 内有备份')} /> : <StatusBadge status="pending" label={text('超过 48h')} />,
      lines: [text('共 {{count}} 份', { count: overview.backup.count }), overview.backup.lastAt ? text('最近 {{date}}', { date: fmtDateTime(overview.backup.lastAt) }) : text('建议立即创建')],
    },
  ]
  return <div className="admin-task-cards">
    {cards.map((card) => <div key={card.key} className={`admin-task-card tone-${card.tone}`}>
      <span className="admin-task-icon" aria-hidden="true">{card.icon}</span>
      <b>{card.title}</b>
      {card.badge}
      {card.lines.map((line) => <small key={line}>{line}</small>)}
    </div>)}
  </div>
}
