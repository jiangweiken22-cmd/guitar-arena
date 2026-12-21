/**
 * P5b 后台「内容」栏目(规格 §3.3 内容)。
 * 管理五类内容:道具、礼品、海报主题、技能说明、公共示例曲谱。
 * 状态机:草稿 → 发布 ⇄ 停用 → 归档(归档只能取消回停用);
 * 被历史引用的条目只能归档,删除时服务端 409 并展示引用统计;
 * 技能可靠性限制(前置/验证/等级)不提供编辑入口——payload 只允许说明与教学文案。
 * 原型补齐(2026-10-01):勾选列 + 「已选 n 项」批量停用/归档(逐条走单条同款状态机,
 * 不允许迁移的条目由服务端记入 skipped,汇总文案如实呈现)。
 */

import React, { useCallback, useEffect, useState } from 'react'

import {
  batchSetAdminContentStatus,
  createAdminContent,
  deleteAdminContent,
  fetchAdminContent,
  fetchAdminContentDetail,
  setAdminContentStatus,
  updateAdminContent,
  type AdminContentItem,
  type AdminContentReference,
  type AdminContentStatus,
} from '../../lib/api/admin'
import { AdminDialog, AdminDialogActions, AdminNotice, errorText, fmtDateTime } from './shared'
import { adminContentMessage as message, adminContentServerMessage, renderAdminContentMessage, useAdminContentText, type AdminContentMessage } from '../../i18n/adminContentResources'

const TYPE_LABELS: Record<string, string> = {
  'shop-item': '道具',
  'gift-item': '礼品',
  'poster-theme': '海报主题',
  'skill-content': '技能说明',
  'example-score': '示例曲谱',
  'metronome-voice-pack': '角色数拍音色包',
}

const STATUS_LABELS: Record<AdminContentStatus, string> = {
  draft: '草稿',
  published: '已发布',
  disabled: '已停用',
  archived: '已归档',
}

function StatusBadge({ status }: { status: AdminContentStatus }) {
  const t = useAdminContentText()
  const tones: Record<AdminContentStatus, string> = {
    published: 'admin-badge-ok',
    draft: 'admin-badge-muted',
    disabled: 'admin-badge-warn',
    archived: 'admin-badge-muted',
  }
  return <span className={`admin-badge ${tones[status]}`}>{t(STATUS_LABELS[status])}</span>
}

type Payload = Record<string, unknown>

/** 各类型的 payload 默认值(新建用)。 */
function emptyPayload(type: string): Payload {
  switch (type) {
    case 'shop-item': return { kind: 'skin', price: 60 }
    case 'gift-item': return { points: 100 }
    case 'poster-theme': return { style: '' }
    case 'skill-content': return { description: '', teaching: '' }
    case 'example-score': return { note: '' }
    case 'metronome-voice-pack': return {
      characterId: '', voiceId: '',
      samples: {
        one: { url: '', durationMs: 180 }, two: { url: '', durationMs: 180 },
        three: { url: '', durationMs: 180 }, four: { url: '', durationMs: 180 },
      },
    }
    default: return {}
  }
}

/** 按类型渲染 payload 编辑字段;技能可靠性限制没有入口(服务端同样 422 拒绝)。 */
function PayloadFields({ type, payload, onChange }: { type: string; payload: Payload; onChange: (next: Payload) => void }) {
  const t = useAdminContentText()
  const set = (field: string, value: unknown) => onChange({ ...payload, [field]: value })
  if (type === 'shop-item') {
    return <>
      <label>{t("种类")}
        <select value={String(payload.kind ?? 'skin')} onChange={(event) => set('kind', event.target.value)}>
          <option value="skin">{t("角色皮肤")}</option>
          <option value="border">{t("边框")}</option>
          <option value="badge">{t("徽章")}</option>
          <option value="poster-frame">{t("海报边框")}</option>
          <option value="expedition-gear">{t("探险装备")}</option>
        </select>
      </label>
      <label>{t("价格(积分)")}
        <input type="number" min={1} max={100000} value={Number(payload.price ?? 0)}
          onChange={(event) => set('price', Number(event.target.value))} />
      </label>
    </>
  }
  if (type === 'gift-item') {
    return <label>{t("兑换积分")}
      <input type="number" min={1} max={100000} value={Number(payload.points ?? 0)}
        onChange={(event) => set('points', Number(event.target.value))} />
    </label>
  }
  if (type === 'poster-theme') {
    return <label>{t("风格描述(交给 Kimi 的色彩/氛围关键词)")}
      <textarea rows={3} maxLength={300} value={String(payload.style ?? '')}
        onChange={(event) => set('style', event.target.value)} />
    </label>
  }
  if (type === 'skill-content') {
    return <>
      <label>{t("技能说明")}
        <textarea rows={2} maxLength={500} value={String(payload.description ?? '')}
          onChange={(event) => set('description', event.target.value)} />
      </label>
      <label>{t("教学内容(给学员的练习建议)")}
        <textarea rows={3} maxLength={2000} value={String(payload.teaching ?? '')}
          onChange={(event) => set('teaching', event.target.value)} />
      </label>
      <p className="onboarding-hint">{t("技能的前置、验证方式与等级结构属于可靠性限制,只能在课程代码中调整,这里不能修改。")}</p>
    </>
  }
  if (type === 'example-score') {
    return <>
      <label>{t("备注")}
        <input type="text" maxLength={120} value={String(payload.note ?? '')}
          onChange={(event) => set('note', event.target.value)} />
      </label>
      <p className="onboarding-hint">{t("key 填一份已存在曲谱的 id;发布后所有学员都能在示例中看到并打开源图。")}</p>
    </>
  }
  if (type === 'metronome-voice-pack') {
    const samples = (payload.samples && typeof payload.samples === 'object' ? payload.samples : {}) as Record<string, Record<string, unknown>>
    const updateSample = (key: string, field: string, value: unknown) => set('samples', { ...samples, [key]: { ...(samples[key] ?? {}), [field]: value } })
    return <>
      <label>{t("角色 ID")}
        <input type="text" value={String(payload.characterId ?? '')} placeholder={t("如 pangda")} onChange={(event) => set('characterId', event.target.value)} />
      </label>
      <label>{t("官方音色 ID（可选）")}
        <input type="text" value={String(payload.voiceId ?? '')} placeholder={t("如 official-warm")} onChange={(event) => set('voiceId', event.target.value)} />
      </label>
      {(['one', 'two', 'three', 'four'] as const).map((key, index) => {
        const text = t(['一', '二', '三', '四'][index])
        const sample = samples[key] ?? {}
        return <div key={key} className="admin-inline-fields">
          <label>{t('“{{beat}}”音频 URL', { beat: text })}
            <input type="url" value={String(sample.url ?? '')} placeholder="/media/voice-packs/...mp3" onChange={(event) => updateSample(key, 'url', event.target.value)} />
          </label>
          <label>{t('“{{beat}}”音频时长（毫秒）', { beat: text })}
            <input type="number" min={40} max={600} value={Number(sample.durationMs ?? 180)} onChange={(event) => updateSample(key, 'durationMs', Number(event.target.value))} />
          </label>
        </div>
      })}
      <p className="onboarding-hint">{t("只接受站内 voice-packs 素材；发布后学员端才会看到。下载失败或速度不适配时自动回退标准点音。")}</p>
    </>
  }
  return null
}

/** 按状态给出可用操作(与服务端状态机一致)。 */
function statusActions(status: AdminContentStatus): Array<{ to: AdminContentStatus; label: string; danger?: boolean }> {
  switch (status) {
    case 'draft': return [{ to: 'published', label: '发布' }, { to: 'archived', label: '归档', danger: true }]
    case 'published': return [{ to: 'disabled', label: '停用' }, { to: 'archived', label: '归档', danger: true }]
    case 'disabled': return [{ to: 'published', label: '重新发布' }, { to: 'archived', label: '归档', danger: true }]
    case 'archived': return [{ to: 'disabled', label: '取消归档' }]
  }
}

export function AdminContentPage() {
  const t = useAdminContentText()
  const [type, setType] = useState('')
  const [status, setStatus] = useState('')
  const [q, setQ] = useState('')
  const [items, setItems] = useState<AdminContentItem[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<AdminContentMessage>('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [editing, setEditing] = useState<AdminContentItem | 'new' | null>(null)
  const [deleting, setDeleting] = useState<{ item: AdminContentItem; references: AdminContentReference[] | null } | null>(null)
  /* 原型勾选列:批量停用/归档(状态机不允许的条目由服务端记入 skipped,不整批失败) */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [batchAsk, setBatchAsk] = useState<'disabled' | 'archived' | null>(null)

  const load = useCallback(async (targetPage = page) => {
    setLoading(true)
    setError('')
    try {
      const result = await fetchAdminContent({ type, status, q, page: targetPage, pageSize: 20 })
      setItems(result.items)
      setTotal(result.total)
      setPage(result.page)
      setSelected(new Set())
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setLoading(false)
    }
  }, [type, status, q, page])

  useEffect(() => { void load(1) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const run = useCallback(async (action: () => Promise<AdminContentMessage>) => {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      setNotice(await action())
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }, [])

  const changeStatus = (item: AdminContentItem, to: AdminContentStatus) => void run(async () => {
    await setAdminContentStatus(item.id, to)
    await load()
    return message('「{{title}}」{{status}}。', { title: item.title, status: { key: STATUS_LABELS[to] } })
  })

  const openDelete = async (item: AdminContentItem) => {
    setBusy(true)
    setError('')
    try {
      const detail = await fetchAdminContentDetail(item.id)
      setDeleting({ item, references: detail.references })
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  const totalPages = Math.max(1, Math.ceil(total / 20))

  /* ── 勾选列(原型:表格首列 checkbox + 全选/「已选择 n 项」) ── */
  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id))
  const someSelected = !allSelected && items.some((item) => selected.has(item.id))
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(items.map((item) => item.id)))
  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  return <section className="admin-page" aria-labelledby="admin-content-title">
    <header className="admin-page-head">
      <h2 className="admin-page-title" id="admin-content-title">{t("内容管理")}</h2>
      <p className="admin-page-sub">{t("管理平台内容，发布优质音乐学习内容。")}</p>
    </header>
    <div className="sd-panel admin-panel">
    <AdminNotice notice={renderAdminContentMessage(notice)} error={renderAdminContentMessage(adminContentServerMessage(error))} />

    <div className="teacher-learner-controls">
      <input type="search" aria-label={t("搜索内容")} placeholder={t("搜索名称 / key")} value={q}
        onChange={(event) => setQ(event.target.value)}
        onKeyDown={(event) => { if (event.key === 'Enter') void load(1) }} />
      <select aria-label={t("内容类型")} value={type} onChange={(event) => setType(event.target.value)}>
        <option value="">{t("全部类型")}</option>
        {Object.entries(TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
      </select>
      <select aria-label={t("内容状态")} value={status} onChange={(event) => setStatus(event.target.value)}>
        <option value="">{t("全部状态")}</option>
        {Object.entries(STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
      </select>
      <button type="button" className="quiet" disabled={loading} onClick={() => void load(1)}>{t("查询")}</button>
      <button type="button" className="admin-push-right" disabled={busy} onClick={() => setEditing('new')}>{t("新建内容")}</button>
    </div>

    {loading ? <p className="onboarding-hint" role="status">{t("正在读取内容…")}</p>
      : items.length === 0 ? <p className="onboarding-hint">{t("没有符合条件的内容。")}</p>
      : <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t("内容列表")}><table className="admin-table" aria-label={t("内容列表")}>
        <thead><tr>
          <th className="admin-check-cell">
            <label className="admin-check">
              <input type="checkbox" aria-label={t("全选当前页")}
                checked={allSelected}
                ref={(el) => { if (el) el.indeterminate = someSelected }}
                disabled={items.length === 0}
                onChange={toggleAll} />
            </label>
          </th>
          <th>{t("名称")}</th><th>{t("类型")}</th><th>{t("状态")}</th><th>{t("版本")}</th><th>{t("更新时间")}</th><th>{t("操作")}</th>
        </tr></thead>
        <tbody>{items.map((item) => <tr key={item.id}>
          <td className="admin-check-cell">
            <label className="admin-check">
              <input type="checkbox" aria-label={t('选择内容 {{title}}', { title: item.title })}
                checked={selected.has(item.id)} onChange={() => toggleOne(item.id)} />
            </label>
          </td>
          <td data-label={t("名称")}>{item.title}<small>（{item.key}）</small></td>
          <td data-label={t("类型")}>{TYPE_LABELS[item.type] ? t(TYPE_LABELS[item.type]) : item.type}</td>
          <td data-label={t("状态")}><StatusBadge status={item.status} /></td>
          <td data-label={t("版本")}>v{item.version}</td>
          <td data-label={t("更新时间")}>{fmtDateTime(item.updatedAt)}</td>
          <td data-label={t("操作")} className="admin-actions">
            {item.status !== 'archived' && <button type="button" className="quiet" disabled={busy} onClick={() => setEditing(item)}>{t("编辑")}</button>}
            {statusActions(item.status).map((action) => (
              <button key={action.to} type="button" className={`quiet${action.danger ? ' danger' : ''}`} disabled={busy}
                onClick={() => changeStatus(item, action.to)}>{t(action.label)}</button>
            ))}
            {item.status !== 'archived' && item.status !== 'published' && (
              <button type="button" className="quiet danger" disabled={busy} onClick={() => void openDelete(item)}>{t("删除")}</button>
            )}
          </td>
        </tr>)}</tbody>
      </table></div>}

    {/* 批量操作条(原型:勾选后「已选择 n 项」);归档为收敛动作,二次确认 */}
    {selected.size > 0 && <div className="admin-batch-bar" aria-label={t("批量操作")}>
      <span>{t('已选 {{count}} 项', { count: selected.size })}</span>
      <button type="button" className="quiet" disabled={busy} onClick={() => setBatchAsk('disabled')}>{t("批量停用")}</button>
      <button type="button" className="quiet danger" disabled={busy} onClick={() => setBatchAsk('archived')}>{t("批量归档")}</button>
      <button type="button" className="quiet" disabled={busy} onClick={() => setSelected(new Set())}>{t("清除选择")}</button>
    </div>}

    {batchAsk && <AdminDialog danger={batchAsk === 'archived'} title={t(batchAsk === 'disabled' ? '批量停用 {{count}} 条内容' : '批量归档 {{count}} 条内容', { count: selected.size })} onClose={() => setBatchAsk(null)}>
      {batchAsk === 'disabled'
        ? <p>{t("停用后学员端不再可见，之后可逐条重新发布。状态机不允许迁移的条目（如草稿停用）会被跳过并在结果里说明。")}</p>
        : <p>{t("归档后学员端不再可见，只能取消回停用。已归档或状态机不允许迁移的条目会被跳过并在结果里说明。")}</p>}
      <AdminDialogActions confirmLabel={t(batchAsk === 'disabled' ? '确认批量停用' : '确认批量归档')} confirmDanger={batchAsk === 'archived'} busy={busy}
        onCancel={() => setBatchAsk(null)}
        onConfirm={() => void run(async () => {
          const result = await batchSetAdminContentStatus([...selected], batchAsk)
          await load()
          setBatchAsk(null)
          const changed = result.results.filter((row) => !row.unchanged).length
          const unchanged = result.results.length - changed
          const parts: AdminContentMessage[] = [message(batchAsk === 'disabled' ? '已停用 {{count}} 条内容' : '已归档 {{count}} 条内容', { count: changed })]
          if (unchanged > 0) parts.push(message('，{{count}} 条原本就处于目标状态', { count: unchanged }))
          if (result.skipped.length > 0) parts.push(message('，跳过 {{count}} 条（{{title}}{{separator}}{{reason}}{{more}}）', { count: result.skipped.length, title: result.skipped[0].title ?? '', separator: { key: result.skipped[0].title ? '：' : '' }, reason: adminContentServerMessage(result.skipped[0].reason), more: { key: result.skipped.length > 1 ? ' 等' : '' } }))
          parts.push(message('。'))
          return parts
        })} />
    </AdminDialog>}

    {total > 20 && <div className="admin-actions">
      <button type="button" className="quiet" disabled={page <= 1 || loading} onClick={() => void load(page - 1)}>{t("上一页")}</button>
      <span className="onboarding-hint">{t('第 {{page}} / {{pages}} 页 · 共 {{total}} 条', { page, pages: totalPages, total })}</span>
      <button type="button" className="quiet" disabled={page >= totalPages || loading} onClick={() => void load(page + 1)}>{t("下一页")}</button>
    </div>}

    {editing && <ContentEditDialog
      item={editing === 'new' ? null : editing}
      busy={busy}
      onClose={() => setEditing(null)}
      onSave={(input) => void run(async () => {
        if (editing === 'new') {
          await createAdminContent(input as { type: string; key: string; title: string; payload: Payload })
          await load()
          setEditing(null)
          return message('已创建「{{title}}」(草稿),发布后学员可见。', { title: input.title })
        }
        await updateAdminContent((editing as AdminContentItem).id, { title: input.title, payload: input.payload })
        await load()
        setEditing(null)
        return message('「{{title}}」已保存为新版,历史交易与练习记录不受影响。', { title: input.title })
      })} />}

    {deleting && <AdminDialog danger title={t('删除「{{title}}」', { title: deleting.item.title })} onClose={() => setDeleting(null)}>
      {deleting.references && deleting.references.length > 0 ? (
        <p>{t('这条内容已有历史引用:{{references}}。只能归档,不能删除——归档后学员端不再可见,历史记录完整保留。', { references: deleting.references.map((ref) => t('{{kind}} {{count}} 条', { kind: t(ref.kind), count: ref.count })).join(t('、')) })}</p>
      ) : (
        <p>{t("这条内容没有任何历史引用,可以安全删除。删除后不可恢复。")}</p>
      )}
      <AdminDialogActions
        confirmLabel={t(deleting.references && deleting.references.length > 0 ? '改为归档' : '确认删除')}
        confirmDanger
        busy={busy}
        onCancel={() => setDeleting(null)}
        onConfirm={() => void run(async () => {
          const item = deleting.item
          if (deleting.references && deleting.references.length > 0) {
            await setAdminContentStatus(item.id, 'archived')
            await load()
            setDeleting(null)
            return message('「{{title}}」已归档,历史引用保留。', { title: item.title })
          }
          await deleteAdminContent(item.id)
          await load()
          setDeleting(null)
          return message('「{{title}}」已删除。', { title: item.title })
        })} />
    </AdminDialog>}
    </div>
  </section>
}

function ContentEditDialog({ item, busy, onClose, onSave }: {
  item: AdminContentItem | null
  busy: boolean
  onClose: () => void
  onSave: (input: { type: string; key: string; title: string; payload: Payload }) => void
}) {
  const t = useAdminContentText()
  const [type, setType] = useState(item?.type ?? 'shop-item')
  const [key, setKey] = useState(item?.key ?? '')
  const [title, setTitle] = useState(item?.title ?? '')
  const [payload, setPayload] = useState<Payload>(item ? { ...item.payload } : emptyPayload('shop-item'))
  return <AdminDialog title={item ? t('编辑:{{title}}', { title: item.title }) : t('新建内容')} onClose={onClose}>
    {!item && <>
      <label>{t("类型")}
        <select aria-label={t("新内容类型")} value={type} onChange={(event) => {
          setType(event.target.value)
          setPayload(emptyPayload(event.target.value))
        }}>
          {Object.entries(TYPE_LABELS).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
        </select>
      </label>
      <label>{t("key(类型内唯一,2-64 位字母数字)")}
        <input type="text" value={key} maxLength={64} onChange={(event) => setKey(event.target.value)} />
      </label>
    </>}
    <label>{t("名称")}
      <input type="text" aria-label={t("内容名称")} value={title} maxLength={60} onChange={(event) => setTitle(event.target.value)} />
    </label>
    <PayloadFields type={type} payload={payload} onChange={setPayload} />
    <AdminDialogActions
      confirmLabel={t(item ? '保存' : '创建(草稿)')}
      busy={busy}
      onCancel={onClose}
      onConfirm={() => onSave({ type, key, title, payload })} />
  </AdminDialog>
}
