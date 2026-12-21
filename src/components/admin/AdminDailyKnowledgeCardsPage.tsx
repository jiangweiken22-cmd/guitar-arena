import React, { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  fetchAdminDailyKnowledgeCardTasks,
  fetchAdminDailyKnowledgeTopics,
  fetchAdminUsers,
  retryAdminDailyKnowledgeCard,
  type AdminDailyKnowledgeCardStatus,
  type AdminDailyKnowledgeCardTask,
  type AdminDailyKnowledgeTopic,
  type AdminUserRow,
} from '../../lib/api/admin'
import { KnowledgeSources } from '../daily-card/KnowledgeSources'
import { AdminNotice, StatusBadge, fmtDateTime } from './shared'

const STATUSES: AdminDailyKnowledgeCardStatus[] = ['queued', 'generating', 'ready', 'failed']
const STATUS_LABELS: Record<AdminDailyKnowledgeCardStatus, string> = { queued: '排队中', generating: '生成中', ready: '已就绪', failed: '失败' }

export function AdminDailyKnowledgeCardsPage() {
  const { t, i18n } = useTranslation('adminDailyCard')
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'zh-CN'
  const [tasks, setTasks] = useState<AdminDailyKnowledgeCardTask[]>([])
  const [users, setUsers] = useState<AdminUserRow[]>([])
  const [topics, setTopics] = useState<AdminDailyKnowledgeTopic[]>([])
  const [filterUserId, setFilterUserId] = useState('')
  const [filterStatus, setFilterStatus] = useState<AdminDailyKnowledgeCardStatus | ''>('')
  const [filterDate, setFilterDate] = useState('')
  const [filterTopicId, setFilterTopicId] = useState('')
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState<string | null>(null)
  const [retriedTitle, setRetriedTitle] = useState<string | null>(null)
  const [error, setError] = useState<string | null>('')

  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      const result = await fetchAdminDailyKnowledgeCardTasks({
        userId: filterUserId || undefined,
        status: filterStatus || undefined,
        date: filterDate || undefined,
        topicId: filterTopicId || undefined,
      })
      setTasks(result.tasks)
    } catch (cause) { setError(cause instanceof Error ? cause.message : null) }
    finally { setLoading(false) }
  }, [filterDate, filterStatus, filterTopicId, filterUserId])

  useEffect(() => { void load() }, [load])
  useEffect(() => {
    fetchAdminUsers().then(setUsers).catch(() => undefined)
    fetchAdminDailyKnowledgeTopics().then((result) => setTopics(result.topics)).catch(() => undefined)
  }, [])

  const retry = async (task: AdminDailyKnowledgeCardTask) => {
    setBusyId(task.id); setRetriedTitle(null); setError('')
    try {
      const result = await retryAdminDailyKnowledgeCard(task.id)
      setRetriedTitle(task.topic.title ?? task.topicId)
      setTasks((current) => current.map((item) => item.id === task.id ? result.task : item))
    } catch (cause) { setError(cause instanceof Error ? cause.message : null) }
    finally { setBusyId(null) }
  }

  return <section className="admin-page" aria-labelledby="admin-daily-knowledge-cards-title">
    <header className="admin-page-head">
      <h2 className="admin-page-title" id="admin-daily-knowledge-cards-title">{t('每日知识卡任务')}</h2>
      <p className="admin-page-sub">{t('查看练习打卡后生成的 9:16 知识卡任务；失败任务保留原主题与角色快照后重试。')}</p>
    </header>
    <div className="sd-panel admin-panel">
      <AdminNotice notice={retriedTitle === null ? '' : t('已重新处理「{{title}}」的每日知识卡任务。', { title: retriedTitle })} error={error === null ? t('操作失败，请稍后再试。') : error} />
      <div className="teacher-learner-controls">
        <select aria-label={t('按用户筛选每日知识卡任务')} value={filterUserId} onChange={(event) => setFilterUserId(event.target.value)}>
          <option value="">{t('全部用户')}</option>
          {users.map((user) => <option key={user.id} value={user.id}>{user.username}</option>)}
        </select>
        <select aria-label={t('按状态筛选每日知识卡任务')} value={filterStatus} onChange={(event) => setFilterStatus(event.target.value as AdminDailyKnowledgeCardStatus | '')}>
          <option value="">{t('全部状态')}</option>
          {STATUSES.map((status) => <option key={status} value={status}>{t(STATUS_LABELS[status])}</option>)}
        </select>
        <select aria-label={t('按主题筛选每日知识卡任务')} value={filterTopicId} onChange={(event) => setFilterTopicId(event.target.value)}>
          <option value="">{t('全部主题')}</option>
          {topics.map((topic) => <option key={topic.id} value={topic.id}>{topic.title} · {topic.category}</option>)}
        </select>
        <label><span className="sr-only">{t('按日期筛选每日知识卡任务')}</span><input aria-label={t('按日期筛选每日知识卡任务')} type="date" value={filterDate} onChange={(event) => setFilterDate(event.target.value)} /></label>
        <button type="button" className="quiet" aria-label={t('刷新每日知识卡任务')} disabled={loading} onClick={() => void load()}>{loading ? t('刷新中…') : t('刷新')}</button>
      </div>
      {tasks.length > 0 ? <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('每日知识卡任务列表')}><table className="admin-table" aria-label={t('每日知识卡任务列表')}>
        <thead><tr>{['用户', '日期', '主题', '状态', '画面', '失败原因', '更新时间', '操作'].map((label) => <th key={label}>{t(label)}</th>)}</tr></thead>
        <tbody>{tasks.map((task) => <tr key={task.id}>
          <td data-label={t('用户')}>{task.username}</td>
          <td data-label={t('日期')}>{task.date}</td>
          <td data-label={t('主题')}>{locale === 'en' ? task.topic.translations?.en?.title ?? task.topic.title ?? task.topicId : task.topic.title ?? task.topicId}<br /><small>{task.topic.category ?? '—'}</small><KnowledgeSources references={task.topic.sourceReferences} categoryNote={locale === 'en' ? task.topic.translations?.en?.sourceNote ?? task.topic.sourceNote : task.topic.sourceNote} locale={locale} showEvidence /></td>
          <td data-label={t('状态')}><StatusBadge status={task.status} label={t(STATUS_LABELS[task.status])} />{task.retryCount > 0 && <small> {t('重试 {{count}} 次', { count: task.retryCount })}</small>}</td>
          <td data-label={t('画面')}>{task.imageReady ? `${task.width ?? '—'}×${task.height ?? '—'}` : '—'}</td>
          <td data-label={t('失败原因')}>{task.qualification?.status === 'pending' ? <small>{t('待确认原始练习来源，暂不能重新生成。')}</small> : task.status === 'failed' ? <small>{task.errorMessage ? t('{{code}}：{{message}}', { code: task.errorCode ?? '', message: task.errorMessage }) : task.errorCode ?? ''}</small> : '—'}</td>
          <td data-label={t('更新时间')}>{fmtDateTime(task.updatedAt)}</td>
          <td className="admin-actions" data-label={t('操作')}>{task.status !== 'ready' && task.generationAvailability?.enabled === false && <small>{t('生成尚未开放，资格和快照已保留')}</small>}{task.status === 'failed' && task.generationAvailability?.enabled !== false && task.qualification?.status !== 'pending' && <button type="button" className="quiet" disabled={busyId !== null} onClick={() => void retry(task)}>{busyId === task.id ? t('处理中…') : t('重试')}</button>}</td>
        </tr>)}</tbody>
      </table></div> : !loading && <p className="onboarding-hint">{t('没有符合条件的每日知识卡任务。')}</p>}
      {loading && <p className="onboarding-hint" role="status">{t('正在读取每日知识卡任务…')}</p>}
      <small className="onboarding-hint">{t('状态来自 daily_knowledge_cards 真实记录；失败重试不会重抽主题或角色。')}</small>
    </div>
  </section>
}
