import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import {
  fetchAdminDailyKnowledgeTopics,
  toggleAdminDailyKnowledgeTopic,
  type AdminDailyKnowledgeTopic,
} from '../../lib/api/admin'
import { KnowledgeSources } from '../daily-card/KnowledgeSources'
import { AdminNotice } from './shared'

export function AdminDailyKnowledgeTopicsPage() {
  const { t, i18n } = useTranslation('adminDailyCard')
  const locale = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'zh-CN'
  const [topics, setTopics] = useState<AdminDailyKnowledgeTopic[] | null>(null)
  const [query, setQuery] = useState('')
  const [notice, setNotice] = useState<{ key: string; title: string } | null>(null)
  const [error, setError] = useState<string | null>('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setError('')
    try { setTopics((await fetchAdminDailyKnowledgeTopics()).topics) }
    catch (cause) { setError(cause instanceof Error ? cause.message : null) }
  }, [])
  useEffect(() => { void load() }, [load])

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase()
    return (topics ?? []).filter((topic) => !q || [topic.title, topic.id, topic.category, topic.verifiedFact, topic.sourceNote, topic.translations?.en?.title ?? '', topic.translations?.en?.verifiedFact ?? '', ...(topic.sourceReferences ?? []).flatMap((ref) => [ref.title['zh-CN'], ref.title.en, ref.publisher['zh-CN'], ref.publisher.en, ref.url])]
      .some((value) => value.toLowerCase().includes(q)))
  }, [topics, query])

  const grouped = useMemo(() => {
    const map = new Map<string, AdminDailyKnowledgeTopic[]>()
    for (const topic of filtered) map.set(topic.category, [...(map.get(topic.category) ?? []), topic])
    return [...map.entries()]
  }, [filtered])

  const toggle = async (topic: AdminDailyKnowledgeTopic) => {
    setBusy(true); setNotice(null); setError('')
    try {
      const active = !topic.active
      const result = await toggleAdminDailyKnowledgeTopic(topic.id, active)
      setTopics((previous) => previous?.map((item) => item.id === topic.id ? result.topic : item) ?? null)
      setNotice({ title: topic.title, key: result.unchanged
        ? active ? '主题「{{title}}」本来就是启用状态。' : '主题「{{title}}」本来就是停用状态。'
        : active ? '已启用每日知识主题「{{title}}」。此设置只影响练习后生成的每日知识卡。' : '已停用每日知识主题「{{title}}」。此设置只影响练习后生成的每日知识卡。' })
    } catch (cause) { setError(cause instanceof Error ? cause.message : null) }
    finally { setBusy(false) }
  }

  return <section className="admin-page" aria-labelledby="admin-daily-knowledge-topics-title">
    <header className="admin-page-head">
      <h2 className="admin-page-title" id="admin-daily-knowledge-topics-title">{t('每日知识主题')}</h2>
      <p className="admin-page-sub">{t('管理练习后生成的 9:16 竖屏插画知识卡选题。')}</p>
    </header>
    <div className="sd-panel admin-panel">
      <AdminNotice notice={notice ? t(notice.key, { title: notice.title }) : ''} error={error === null ? t('操作失败，请稍后再试。') : error} />
      <div className="teacher-learner-controls">
        <input aria-label={t('搜索每日知识主题')} placeholder={t('搜索主题 / 知识事实 / 来源…')} value={query} onChange={(event) => setQuery(event.target.value)} />
      </div>
      {topics === null ? error !== '' ? null : <p className="onboarding-hint" role="status">{t('正在读取每日知识主题…')}</p>
        : filtered.length === 0 ? <p className="onboarding-hint">{query ? t('没有找到匹配的主题。') : t('当前没有每日知识主题。')}</p>
          : grouped.map(([category, list]) => <section className="admin-sub" key={category} aria-labelledby={`admin-daily-topic-cat-${category}`}>
            <h3 id={`admin-daily-topic-cat-${category}`}>{t('{{category}}（{{count}}）', { category, count: list.length })}</h3>
            <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('{{category}}每日知识主题列表', { category })}><table className="admin-table" aria-label={t('{{category}}每日知识主题列表', { category })}>
              <thead><tr>{['主题', '难度', '知识事实', '来源说明', '状态', '操作'].map((label) => <th key={label}>{t(label)}</th>)}</tr></thead>
              <tbody>{list.map((topic) => <tr key={topic.id}>
                <td data-label={t('主题')}>{locale === 'en' ? topic.translations?.en?.title ?? topic.title : topic.title}<br /><small>{topic.id}</small></td>
                <td data-label={t('难度')}>{topic.difficulty}</td>
                <td data-label={t('知识事实')}><small>{locale === 'en' ? topic.translations?.en?.verifiedFact ?? topic.verifiedFact : topic.verifiedFact}</small></td>
                <td data-label={t('来源说明')}><KnowledgeSources references={topic.sourceReferences} categoryNote={locale === 'en' ? topic.translations?.en?.sourceNote ?? topic.sourceNote : topic.sourceNote} locale={locale} showEvidence /></td>
                <td data-label={t('状态')}><span className={`admin-badge ${topic.active ? 'admin-badge-ok' : 'admin-badge-muted'}`}>{topic.active ? t('启用中') : t('已停用')}</span></td>
                <td className="admin-actions" data-label={t('操作')}><button type="button" className={topic.active ? 'quiet danger' : 'quiet'} disabled={busy}
                  onClick={() => void toggle(topic)}>{topic.active ? t('停用') : t('启用')}</button></td>
              </tr>)}</tbody>
            </table></div>
          </section>)}
    </div>
  </section>
}
