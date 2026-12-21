/**
 * P11 管理后台 · 自定义角色生成任务表格(计划 §15「自定义角色任务」)。
 * 被两个栏目复用:角色库(/admin/characters,作为 tasks 子区)与
 * 角色任务(/admin/character-tasks,独立运维视图)。
 * 数据:GET /admin/characters/tasks(?status=&userId= 服务端过滤);
 * 失败任务 POST /admin/characters/tasks/:id/retry 重新排队(failed → pending)。
 * 诚实口径:失败原因如实展示 errorCode/errorMessage;空列表显示真实空态。
 */

import React, { useCallback, useEffect, useState } from 'react'

import {
  fetchAdminCharacterTasks,
  fetchAdminUsers,
  retryAdminCharacterTask,
  type AdminCharacterTask,
  type AdminUserRow,
} from '../../lib/api/admin'
import { AdminNotice, StatusBadge, errorText, fmtDateTime, useAdminShellText } from './shared'

/** 与素材任务页一致的状态选项(generated_assets 状态机)。 */
const TASK_STATUS_OPTIONS = ['queued', 'pending', 'running', 'succeeded', 'failed', 'cancelled']
const TASK_STATUS_LABELS: Record<string, string> = {
  queued: '排队中', pending: '待处理', running: '生成中', succeeded: '已完成', failed: '失败', cancelled: '已取消',
}


export function AdminCharacterTasksSection() {
  const t = useAdminShellText()
  const [tasks, setTasks] = useState<AdminCharacterTask[]>([])
  const [users, setUsers] = useState<AdminUserRow[]>([])
  const [filterUserId, setFilterUserId] = useState('')
  const [filterStatus, setFilterStatus] = useState('')
  const [loading, setLoading] = useState(true)
  const [retriedName, setRetriedName] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async (filter: { userId?: string; status?: string }) => {
    setLoading(true)
    setError('')
    try {
      setTasks(await fetchAdminCharacterTasks(filter))
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load({})
    fetchAdminUsers().then(setUsers).catch(() => undefined)
  }, [load])

  const applyFilter = (next: { userId?: string; status?: string }) => {
    void load({ userId: next.userId || undefined, status: next.status || undefined })
  }

  const retry = async (task: AdminCharacterTask) => {
    setBusy(true)
    setRetriedName(null)
    setError('')
    try {
      await retryAdminCharacterTask(task.id)
      // Keep the server character name raw so a later locale switch can relocalize the fallback label.
      setRetriedName(task.characterName ?? '')
      await load({ userId: filterUserId || undefined, status: filterStatus || undefined })
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  return <>
    <AdminNotice notice={retriedName === null ? '' : t('已把「{{name}}」的生成任务重新排队。', { name: retriedName || t('未命名角色') })} error={error} />
    <div className="teacher-learner-controls">
      <select aria-label={t('按用户筛选角色任务')} value={filterUserId}
        onChange={(event) => { setFilterUserId(event.target.value); applyFilter({ userId: event.target.value, status: filterStatus }) }}>
        <option value="">{t('全部用户')}</option>
        {users.map((user) => <option key={user.id} value={user.id}>{user.username}</option>)}
      </select>
      <select aria-label={t('按状态筛选角色任务')} value={filterStatus}
        onChange={(event) => { setFilterStatus(event.target.value); applyFilter({ userId: filterUserId, status: event.target.value }) }}>
        <option value="">{t('全部状态')}</option>
        {TASK_STATUS_OPTIONS.map((status) => <option key={status} value={status}>{t(TASK_STATUS_LABELS[status])}</option>)}
      </select>
      <button type="button" className="quiet" aria-label={t('刷新角色任务')} disabled={loading}
        onClick={() => applyFilter({ userId: filterUserId, status: filterStatus })}>{loading ? t('刷新中…') : t('刷新')}</button>
    </div>

    {tasks.length > 0 ? <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('角色生成任务列表')}><table className="admin-table" aria-label={t('角色生成任务列表')}>
      <thead><tr>
        {['用户', '角色', '状态', 'Kimi 模型版本', 'Prompt Hash', '失败原因', '更新时间', '操作'].map((label) => <th key={label}>{t(label)}</th>)}
      </tr></thead>
      <tbody>{tasks.map((task) => <tr key={task.id}>
        <td data-label={t('用户')}>{task.username}</td>
        <td data-label={t('角色')}>{task.characterName ?? '—'}{task.characterVersion ? <><br /><small>{t('版本 {{version}}', { version: task.characterVersion })}</small></> : null}</td>
        <td data-label={t('状态')}><StatusBadge status={task.status} tone={task.status === 'pending' ? 'info' : undefined} />{task.retryCount > 0 && <small> {t('重试 {{count}} 次', { count: task.retryCount })}</small>}</td>
        <td data-label={t('Kimi 模型版本')}>{task.modelVersion ?? '—'}</td>
        <td data-label={t('Prompt Hash')}>{task.promptHash ? <small title={task.promptHash}>{task.promptHash.slice(0, 12)}…</small> : '—'}</td>
        <td data-label={t('失败原因')}>{task.status === 'failed' ? <small>{task.errorCode ?? ''}{task.errorMessage ? `:${task.errorMessage}` : ''}</small> : '—'}</td>
        <td data-label={t('更新时间')}>{fmtDateTime(task.updatedAt)}</td>
        <td className="admin-actions" data-label={t('操作')}>
          {task.status === 'failed' && <button type="button" className="quiet" disabled={busy}
            onClick={() => void retry(task)}>{t('重试')}</button>}
        </td>
      </tr>)}</tbody>
    </table></div> : !loading && <p className="onboarding-hint">{t('没有符合条件的角色生成任务。')}</p>}
    {loading && <p className="onboarding-hint" role="status">{t('正在读取角色生成任务…')}</p>}
    <small className="onboarding-hint">{t('重试只会把失败任务重新排队,不会改动角色形象设定。最近更新:')}{tasks[0] ? fmtDateTime(tasks[0].updatedAt) : '—'}</small>
  </>
}
