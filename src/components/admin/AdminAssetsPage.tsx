/**
 * P10 管理后台 · 素材任务页。
 * 按用户/状态/类型筛选(服务端 ?userId=&status=&kind=);行显示 model、
 * tokens(prompt/completion/合计)、耗时、状态、失败原因;failed 可重试、
 * queued/pending/running(generating 兼容别名)可取消;顶部当前生成预算卡片,
 * 五项额度可编辑并保存(PUT /admin/generation-limits)。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { CheckCircle2, Crown, Hourglass, XCircle, Zap } from 'lucide-react'

import {
  cancelAdminAssetTask,
  fetchAdminAssetTasks,
  fetchAdminUsers,
  fetchGenerationLimits,
  putGenerationLimits,
  retryAdminAssetTask,
  type AdminAssetTask,
  type AdminUserRow,
  type GenerationLimits,
} from '../../lib/api/admin'
import { AdminNotice, StatusBadge, fmtDateTime, fmtDurationMs } from './shared'
import { useAdminAssetsText } from '../../i18n/adminAssetsResources'
import { adminMessage as message, adminErrorMessage, renderAdminMessage, type AdminMessage } from '../../i18n/adminMessages'

/** 与服务端 CANCELLABLE_STATUSES 一致('generating' 为兼容别名)。 */
const CANCELLABLE = ['queued', 'pending', 'running', 'generating']

const TASK_STATUS_OPTIONS = ['queued', 'pending', 'running', 'succeeded', 'failed', 'cancelled']

const LIMIT_FIELDS: Array<{ key: keyof GenerationLimits; label: string }> = [
  { key: 'dailyMaxTasks', label: '每日任务上限' },
  { key: 'monthlyTokenBudget', label: '月度 Token 预算' },
  { key: 'perTaskMaxTokens', label: '单任务 Token 上限' },
  { key: 'concurrency', label: '并发生成数' },
  { key: 'maxRetries', label: '最大重试次数' },
]

export function AdminAssetsPage() {
  const t = useAdminAssetsText()
  const [tasks, setTasks] = useState<AdminAssetTask[]>([])
  const [users, setUsers] = useState<AdminUserRow[]>([])
  const [limits, setLimits] = useState<GenerationLimits | null>(null)
  const [limitDraft, setLimitDraft] = useState<GenerationLimits | null>(null)
  const [limitsEditing, setLimitsEditing] = useState(false)
  const [filterUserId, setFilterUserId] = useState('')
  const [filterStatus, setFilterStatus] = useState('')
  const [filterKind, setFilterKind] = useState('')
  const [kindOptions, setKindOptions] = useState<string[]>([])
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<AdminMessage>('')
  const [error, setError] = useState<AdminMessage>('')
  const [busy, setBusy] = useState(false)
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null)

  const loadTasks = useCallback(async (filter: { userId?: string; status?: string; kind?: string }) => {
    setLoading(true)
    setError('')
    try {
      setTasks(await fetchAdminAssetTasks(filter))
    } catch (cause) {
      setError(adminErrorMessage(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  /* 首屏:任务全量(顺便收集 kind 选项)、用户列表(筛选下拉)、生成额度。 */
  useEffect(() => {
    void loadTasks({})
    fetchAdminAssetTasks({}).then((all) => {
      setKindOptions([...new Set(all.map((task) => task.kind))].sort())
    }).catch(() => undefined)
    fetchAdminUsers().then(setUsers).catch(() => undefined)
    fetchGenerationLimits().then((value) => { setLimits(value); setLimitDraft(value) }).catch((cause) => setError(adminErrorMessage(cause)))
  }, [loadTasks])

  const applyFilter = (next: { userId?: string; status?: string; kind?: string }) => {
    void loadTasks({ userId: next.userId || undefined, status: next.status || undefined, kind: next.kind || undefined })
  }

  const run = async (action: () => Promise<AdminMessage>) => {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      setNotice(await action())
      await loadTasks({ userId: filterUserId || undefined, status: filterStatus || undefined, kind: filterKind || undefined })
    } catch (cause) {
      setError(adminErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  const limitDirty = useMemo(() => limits !== null && limitDraft !== null
    && LIMIT_FIELDS.some(({ key }) => limits[key] !== limitDraft[key]), [limits, limitDraft])

  /* 顶部四状态统计(对齐原型):统计的是当前已加载列表,点击卡片即按该状态筛选 */
  const statusCounts = useMemo(() => ({
    queued: tasks.filter((task) => task.status === 'queued' || task.status === 'pending').length,
    running: tasks.filter((task) => task.status === 'running' || task.status === 'generating').length,
    succeeded: tasks.filter((task) => task.status === 'succeeded').length,
    failed: tasks.filter((task) => task.status === 'failed').length,
  }), [tasks])

  const statCards: Array<{ key: string; label: string; status: string; count: number; tone: string; icon: React.ReactNode }> = [
    { key: 'queued', label: '排队中', status: 'queued', count: statusCounts.queued, tone: 'tone-yellow', icon: <Hourglass size={20} aria-hidden="true" /> },
    { key: 'running', label: '生成中', status: 'running', count: statusCounts.running, tone: 'tone-cyan', icon: <Zap size={20} aria-hidden="true" /> },
    { key: 'succeeded', label: '成功', status: 'succeeded', count: statusCounts.succeeded, tone: 'tone-green', icon: <CheckCircle2 size={20} aria-hidden="true" /> },
    { key: 'failed', label: '失败', status: 'failed', count: statusCounts.failed, tone: 'tone-rose', icon: <XCircle size={20} aria-hidden="true" /> },
  ]

  const selectedTask = selectedTaskId ? tasks.find((task) => task.id === selectedTaskId) ?? null : null

  return <section className="admin-page" aria-labelledby="admin-assets-title">
    <header className="admin-page-head">
      <h2 className="admin-page-title" id="admin-assets-title">{t('素材任务')}</h2>
      <p className="admin-page-sub">{t('管理和查看 AI 生成的图片、音频、视频等素材任务。')}</p>
    </header>
    <div className="admin-cols admin-cols-wide-rail">
    <div className="sd-panel admin-panel">
    <AdminNotice notice={renderAdminMessage(notice, t)} error={renderAdminMessage(error, t)} translate={false} />

    {/* 四状态统计卡(当前已加载列表口径;点击即筛选) */}
    <div className="admin-stat-row" role="group" aria-label={t('按状态统计当前任务列表')}>
    {statCards.map((card) => <button key={card.key} type="button"
        className={`admin-stat-card ${card.tone}${filterStatus === card.status ? ' active' : ''}`}
        aria-pressed={filterStatus === card.status}
        onClick={() => {
          const next = filterStatus === card.status ? '' : card.status
          setFilterStatus(next)
          applyFilter({ userId: filterUserId, status: next, kind: filterKind })
        }}>
        <span className="admin-stat-icon" aria-hidden="true">{card.icon}</span>
        <span className="admin-stat-body">
          <span className="admin-stat-label">{t(card.label)}</span>
          <span className="admin-stat-value">{loading ? '—' : card.count}</span>
          <span className="admin-stat-note">{t('个任务(当前列表)')}</span>
        </span>
      </button>)}
    </div>

    <div className="teacher-learner-controls">
      <select aria-label={t('按用户筛选')} value={filterUserId} onChange={(event) => { setFilterUserId(event.target.value); applyFilter({ userId: event.target.value, status: filterStatus, kind: filterKind }) }}>
        <option value="">{t('全部用户')}</option>
        {users.map((user) => <option key={user.id} value={user.id}>{user.username}</option>)}
      </select>
      <select aria-label={t('按状态筛选')} value={filterStatus} onChange={(event) => { setFilterStatus(event.target.value); applyFilter({ userId: filterUserId, status: event.target.value, kind: filterKind }) }}>
        <option value="">{t('全部状态')}</option>
        {TASK_STATUS_OPTIONS.map((status) => <option key={status} value={status}>{t(({ queued: '排队中', pending: '待处理', running: '生成中', succeeded: '成功', failed: '失败', cancelled: '已取消' } as Record<string, string>)[status] ?? status)}</option>)}
      </select>
      <select aria-label={t('按类型筛选')} value={filterKind} onChange={(event) => { setFilterKind(event.target.value); applyFilter({ userId: filterUserId, status: filterStatus, kind: event.target.value }) }}>
        <option value="">{t('全部类型')}</option>
        {kindOptions.map((kind) => <option key={kind} value={kind}>{kind}</option>)}
      </select>
      <button type="button" className="quiet" aria-label={t('刷新素材任务')} disabled={loading} onClick={() => applyFilter({ userId: filterUserId, status: filterStatus, kind: filterKind })}>{loading ? t('刷新中…') : t('刷新')}</button>
    </div>

    {tasks.length > 0 ? <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('素材任务列表')}><table className="admin-table admin-assets-table" aria-label={t('素材任务列表')}>
      <thead><tr><th>{t('用户')}</th><th>{t('类型')}</th><th>{t('模型')}</th><th>{t('Token（提示/补全/合计）')}</th><th>{t('耗时')}</th><th>{t('状态')}</th><th>{t('失败原因')}</th><th>{t('操作')}</th></tr></thead>
      <tbody>{tasks.map((task) => <tr key={task.id}>
        <td data-label={t('用户')}>{task.username}</td>
        <td data-label={t('类型')}>{task.kind}{task.variant ? <><br /><small>{task.variant}</small></> : null}</td>
        <td data-label={t('模型')}>{task.model ?? task.provider ?? '—'}</td>
        <td data-label={t('Token（提示/补全/合计）')}>
          {task.tokens === null ? '—' : `${task.promptTokens ?? 0} / ${task.completionTokens ?? 0} / ${task.tokens}`}
        </td>
        <td data-label={t('耗时')}>{fmtDurationMs(task.durationMs)}</td>
        <td data-label={t('状态')}><StatusBadge status={task.status} tone={task.status === 'pending' ? 'info' : undefined} />{task.retryCount > 0 && <small> {t('重试 {{count}} 次', { count: task.retryCount })}</small>}</td>
        <td data-label={t('失败原因')}>{task.status === 'failed' ? <small>{task.errorCode && task.errorMessage ? t('{{code}}：{{message}}', { code: task.errorCode, message: task.errorMessage }) : task.errorCode ?? task.errorMessage ?? '—'}</small> : '—'}</td>
        <td className="admin-actions" data-label={t('操作')}>
          <button type="button" className="quiet" onClick={() => setSelectedTaskId(task.id)}>{t('详情')}</button>
          {task.status === 'failed' && <button type="button" className="quiet" disabled={busy}
            onClick={() => void run(async () => {
              await retryAdminAssetTask(task.id)
              return message('已把任务重新排队（{{kind}}）。', { kind: `${task.kind}${task.variant ? ` / ${task.variant}` : ''}` })
            })}>{t('重试')}</button>}
          {CANCELLABLE.includes(task.status) && <button type="button" className="quiet danger" disabled={busy}
            onClick={() => void run(async () => {
              await cancelAdminAssetTask(task.id)
              return message('已取消任务（{{kind}}）。', { kind: `${task.kind}${task.variant ? ` / ${task.variant}` : ''}` })
            })}>{t('取消')}</button>}
        </td>
      </tr>)}</tbody>
    </table></div> : !loading && <section className="admin-assets-empty" role="status" aria-label={t('素材任务空状态')}>
      <img src="/assets/generated/admin-assets-empty-20260920-v1.png" alt="" aria-hidden="true" />
      <div className="admin-assets-empty-copy">
        <b>{t('还没有素材任务')}</b>
        <p>{filterUserId || filterStatus || filterKind ? t('当前筛选条件下没有任务，换个条件看看。') : t('角色、海报或每日知识卡开始生成后，任务状态会出现在这里。')}</p>
      </div>
    </section>}
    {loading && <p className="onboarding-hint" role="status">{t('正在读取素材任务…')}</p>}
    <small className="onboarding-hint">{t('重试会把失败任务重新排队；取消只影响排队中/生成中的任务。最近更新：')}{tasks[0] ? fmtDateTime(tasks[0].updatedAt) : '—'}</small>

    <section className="admin-sub" aria-labelledby="admin-limits-title">
      <h3 id="admin-limits-title"><Crown size={15} aria-hidden="true" style={{ color: '#8b5cf6' }} />{t('生成限额')}</h3>
      {limits === null || limitDraft === null ? <p className="onboarding-hint">{t('正在读取生成额度…')}</p> : <>
        <div className="admin-limits-grid">
          {LIMIT_FIELDS.map(({ key, label }) => <div key={key} className="admin-health-card">
            <small>{t(label)}</small>
            {limitsEditing
              ? <input type="number" min={1} aria-label={t(label)} value={limitDraft[key]}
                onChange={(event) => setLimitDraft({ ...limitDraft, [key]: Number(event.target.value) })} />
              : <b>{limits[key]}</b>}
          </div>)}
        </div>
        <div className="admin-actions">
          {limitsEditing ? <>
            <button type="button" className="quiet" disabled={busy || !limitDirty} onClick={() => void run(async () => {
              const patch: Partial<GenerationLimits> = {}
              for (const { key } of LIMIT_FIELDS) if (limitDraft[key] !== limits[key]) patch[key] = limitDraft[key]
              const updated = await putGenerationLimits(patch)
              setLimits(updated)
              setLimitDraft(updated)
              setLimitsEditing(false)
              return message('生成额度已保存。')
            })}>{t('保存额度')}</button>
            <button type="button" className="quiet" disabled={busy} onClick={() => { setLimitDraft(limits); setLimitsEditing(false) }}>{t('取消')}</button>
          </> : <button type="button" className="quiet" onClick={() => setLimitsEditing(true)}>{t('编辑额度')}</button>}
        </div>
      </>}
    </section>
    </div>

    {/* 右栏:任务详情(数据来自已加载行,无额外请求)。只在选中任务时渲染——常驻空栏会把表格挤压到逐字断行(2026-10-03 §9 页44 修复) */}
    {selectedTask ? <div className="admin-rail">
      <div className="sd-panel admin-panel admin-detail-card">
        <h3>{t('任务详情')}{selectedTask && <button type="button" className="text-button" onClick={() => setSelectedTaskId(null)}>{t('收起')}</button>}</h3>
        {selectedTask ? <>
          <dl className="admin-detail-kv">
            <dt>{t('任务 ID')}</dt><dd>{selectedTask.id}</dd>
            <dt>{t('用户')}</dt><dd>{selectedTask.username}</dd>
            <dt>{t('类型')}</dt><dd>{selectedTask.kind}{selectedTask.variant ? ` / ${selectedTask.variant}` : ''}</dd>
            <dt>{t('模型')}</dt><dd>{selectedTask.model ?? selectedTask.provider ?? '—'}</dd>
            <dt>{t('状态')}</dt><dd><StatusBadge status={selectedTask.status} tone={selectedTask.status === 'pending' ? 'info' : undefined} /></dd>
            <dt>{t('创建时间')}</dt><dd>{fmtDateTime(selectedTask.createdAt)}</dd>
            <dt>{t('最近更新')}</dt><dd>{fmtDateTime(selectedTask.updatedAt)}</dd>
            <dt>{t('耗时')}</dt><dd>{fmtDurationMs(selectedTask.durationMs)}</dd>
            <dt>{t('重试次数')}</dt><dd>{selectedTask.retryCount}</dd>
            <dt>{t('Token')}</dt><dd>{selectedTask.tokens === null ? '—' : t('提示 {{prompt}} · 补全 {{completion}} · 合计 {{total}}', { prompt: selectedTask.promptTokens ?? 0, completion: selectedTask.completionTokens ?? 0, total: selectedTask.tokens })}</dd>
          </dl>
          {selectedTask.status === 'failed' && (selectedTask.errorCode || selectedTask.errorMessage) &&
            <p className="admin-detail-error"><XCircle size={15} aria-hidden="true" />{selectedTask.errorCode && selectedTask.errorMessage ? t('{{code}}：{{message}}', { code: selectedTask.errorCode, message: selectedTask.errorMessage }) : selectedTask.errorCode ?? selectedTask.errorMessage ?? ''}</p>}
          <div className="admin-actions">
            {selectedTask.status === 'failed' && <button type="button" className="quiet" disabled={busy}
              onClick={() => void run(async () => {
                await retryAdminAssetTask(selectedTask.id)
                return message('已把任务重新排队。')
              })}>{t('重新生成')}</button>}
            {CANCELLABLE.includes(selectedTask.status) && <button type="button" className="quiet danger" disabled={busy}
              onClick={() => void run(async () => {
                await cancelAdminAssetTask(selectedTask.id)
                return message('已取消任务。')
            })}>{t('取消任务')}</button>}
          </div>
        </> : null}
      </div>
    </div> : null}
    </div>
  </section>
}
