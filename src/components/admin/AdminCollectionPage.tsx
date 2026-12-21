/**
 * P11 管理后台 · 卡牌目录页(计划 §15「卡牌目录」)。
 * - GET /admin/collection/catalog:类型/稀有度/积分价值(重复补偿)/奖池权重/启用,版本号与修改人;
 * - 编辑模式:表格内联修改权重(1-10000)/重复补偿(非负整数)/启用,另可改稀有度默认重复补偿;
 * - 保存 POST 带 expectedRevision 乐观锁:409 revision-conflict 提示刷新(草稿保留,不静默覆盖),
 *   400 校验错误如实展示;保存成功后服务端返回合并后的有效目录(版本+1)。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react'

import {
  AdminRevisionConflictError,
  fetchAdminCollectionCatalog,
  updateAdminCollectionCatalog,
  type AdminCardCatalog,
  type AdminCatalogCard,
} from '../../lib/api/admin'
import { ApiError } from '../../lib/api/client'
import { AdminNotice, errorText, fmtDateTime } from './shared'
import { adminCollectionMessage as message, renderAdminCollectionMessage as renderMessage, useAdminCollectionText, type AdminCollectionMessage } from '../../i18n/adminCollectionResources'

const RARITY_LABELS: Record<string, string> = { common: '普通', rare: '稀有', special: '特别', legendary: '传奇' }
const TYPE_LABELS: Record<string, string> = {
  character: '角色', reaction: '表情', equipment: '装备', 'stage-prop': '舞台道具', skill: '技能', knowledge: '知识',
}

type CardDraft = { enabled: boolean; weight: number; duplicatePoints: number }

export function AdminCollectionPage() {
  const text = useAdminCollectionText()
  const [catalog, setCatalog] = useState<AdminCardCatalog | null>(null)
  const [editing, setEditing] = useState(false)
  const [cardDrafts, setCardDrafts] = useState<Record<string, CardDraft>>({})
  const [rarityDrafts, setRarityDrafts] = useState<Record<string, number>>({})
  const [notice, setNotice] = useState<AdminCollectionMessage>('')
  const [error, setError] = useState<AdminCollectionMessage>('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setError('')
    try {
      setCatalog(await fetchAdminCollectionCatalog())
    } catch (cause) {
      setError(errorText(cause))
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const startEdit = () => {
    if (!catalog) return
    setCardDrafts(Object.fromEntries(catalog.cards.map((card) => [card.sourceId, { enabled: card.enabled, weight: card.weight, duplicatePoints: card.duplicatePoints }])))
    setRarityDrafts({ ...catalog.rarityDuplicatePoints })
    setNotice('')
    setError('')
    setEditing(true)
  }

  /** 相对当前有效目录的稀疏变更(只发被改过的字段)。 */
  const changes = useMemo(() => {
    if (!catalog || !editing) return null
    const rarityChanged = catalog.rarities.some((rarity) => rarityDrafts[rarity] !== catalog.rarityDuplicatePoints[rarity])
    const cards = catalog.cards
      .filter((card) => {
        const draft = cardDrafts[card.sourceId]
        return draft && (draft.enabled !== card.enabled || draft.weight !== card.weight || draft.duplicatePoints !== card.duplicatePoints)
      })
      .map((card) => {
        const draft = cardDrafts[card.sourceId]
        const entry: { sourceId: string; enabled?: boolean; weight?: number; duplicatePoints?: number } = { sourceId: card.sourceId }
        if (draft.enabled !== card.enabled) entry.enabled = draft.enabled
        if (draft.weight !== card.weight) entry.weight = draft.weight
        if (draft.duplicatePoints !== card.duplicatePoints) entry.duplicatePoints = draft.duplicatePoints
        return entry
      })
    if (!rarityChanged && cards.length === 0) return null
    return { rarityDuplicatePoints: rarityChanged ? { ...rarityDrafts } : undefined, cards: cards.length > 0 ? cards : undefined }
  }, [catalog, editing, cardDrafts, rarityDrafts])

  const validate = (): AdminCollectionMessage | null => {
    for (const rarity of catalog?.rarities ?? []) {
      const value = rarityDrafts[rarity]
      if (!Number.isInteger(value) || value < 0) return message('稀有度 {{rarity}} 的重复补偿应为非负整数', { rarity: RARITY_LABELS[rarity] ? { key: RARITY_LABELS[rarity] } : rarity })
    }
    for (const card of catalog?.cards ?? []) {
      const draft = cardDrafts[card.sourceId]
      if (!draft) continue
      if (!Number.isInteger(draft.weight) || draft.weight < 1 || draft.weight > 10000) return message('卡牌「{{title}}」的奖池权重需为 1-10000 的整数', { title: card.title })
      if (!Number.isInteger(draft.duplicatePoints) || draft.duplicatePoints < 0) return message('卡牌「{{title}}」的重复补偿应为非负整数', { title: card.title })
    }
    return null
  }

  const save = async () => {
    if (!catalog || !changes) return
    const invalid = validate()
    if (invalid) { setError(invalid); return }
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const updated = await updateAdminCollectionCatalog(catalog.revision, changes)
      setCatalog(updated)
      setEditing(false)
      setNotice(message('卡牌目录已保存,配置版本 {{revision}}。新开启的宝箱立即使用新目录;已发出的卡牌不受影响。', { revision: updated.revision }))
    } catch (cause) {
      if (cause instanceof AdminRevisionConflictError) {
        setError(message('卡牌目录刚被其他人修改,请刷新后再改(你的编辑内容已保留,点「刷新目录」会读取最新版本)。'))
      } else if (cause instanceof ApiError && cause.status === 400) {
        setError(cause.message)
      } else {
        setError(errorText(cause))
      }
    } finally {
      setBusy(false)
    }
  }

  const refresh = async () => {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      setCatalog(await fetchAdminCollectionCatalog())
      setEditing(false)
      setNotice(message('已读取最新卡牌目录。'))
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  const cardCell = (card: AdminCatalogCard, field: 'weight' | 'duplicatePoints', label: string) => {
    const draft = cardDrafts[card.sourceId]
    return <input type="number" min={field === 'weight' ? 1 : 0} max={field === 'weight' ? 10000 : undefined} aria-label={text(`{{title}}${label}`, { title: card.title })}
      value={draft ? draft[field] : card[field]}
      onChange={(event) => setCardDrafts((prev) => ({ ...prev, [card.sourceId]: { ...prev[card.sourceId], [field]: Number(event.target.value) } }))} />
  }

  return <section className="admin-page" aria-labelledby="admin-collection-title">
    <header className="admin-page-head">
      <h2 className="admin-page-title" id="admin-collection-title">{text('卡牌目录')}</h2>
      <p className="admin-page-sub">{text('管理卡牌类型、奖池权重与重复补偿，保存即发布新版本。')}</p>
    </header>
    <div className="sd-panel admin-panel">
    <AdminNotice notice={renderMessage(notice)} error={renderMessage(error)} />

    {catalog === null ? (
      error ? null : <p className="onboarding-hint" role="status">{text('正在读取卡牌目录…')}</p>
    ) : <>
      <section className="admin-sub" aria-labelledby="admin-collection-meta">
        <h3 id="admin-collection-meta">{text('目录版本')}</h3>
        <p className="onboarding-hint">
          {text('配置版本 {{revision}}', { revision: catalog.revision })}
          {catalog.updatedAt ? text(' · 最近修改 {{date}}', { date: fmtDateTime(catalog.updatedAt) }) : text(' · 还没有后台修改(当前为代码默认)')}
        </p>
        <div className="admin-actions">
          {editing ? <>
            <button type="button" className="quiet" disabled={busy || !changes} onClick={() => void save()}>{text(busy ? '保存中…' : '保存目录')}</button>
            <button type="button" className="quiet" disabled={busy} onClick={() => { setEditing(false); setError('') }}>{text('取消')}</button>
            <button type="button" className="quiet" disabled={busy} onClick={() => void refresh()}>{text('刷新目录')}</button>
          </> : <>
            <button type="button" className="quiet" onClick={startEdit}>{text('编辑目录')}</button>
            <button type="button" className="quiet" disabled={busy} onClick={() => void refresh()}>{text('刷新目录')}</button>
          </>}
        </div>
      </section>

      <section className="admin-sub" aria-labelledby="admin-collection-rarity">
        <h3 id="admin-collection-rarity">{text('稀有度默认重复补偿（积分）')}</h3>
        <div className="admin-limits-grid">
          {catalog.rarities.map((rarity) => <div key={rarity} className="admin-health-card">
            <small>{RARITY_LABELS[rarity] ? text(RARITY_LABELS[rarity]) : rarity}</small>
            {editing
              ? <input type="number" min={0} aria-label={text('{{rarity}}重复补偿', { rarity: RARITY_LABELS[rarity] ? text(RARITY_LABELS[rarity]) : rarity })} value={rarityDrafts[rarity] ?? 0}
                onChange={(event) => setRarityDrafts((prev) => ({ ...prev, [rarity]: Number(event.target.value) }))} />
              : <b>{catalog.rarityDuplicatePoints[rarity] ?? 0}</b>}
          </div>)}
        </div>
        <small className="onboarding-hint">{text('单卡可在下表单独覆盖;没有覆盖的卡按稀有度默认值补偿。')}</small>
      </section>

      <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={text('卡牌目录列表')}><table className="admin-table" aria-label={text('卡牌目录列表')}>
        <thead><tr>
          <th>{text('卡牌')}</th><th>{text('类型')}</th><th>{text('稀有度')}</th><th>{text('奖池权重')}</th><th>{text('重复补偿（积分）')}</th><th>{text('状态')}</th>{editing && <th>{text('启用')}</th>}
        </tr></thead>
        <tbody>{catalog.cards.map((card) => <tr key={card.sourceId}>
          <td data-label={text('卡牌')}>{card.title}<br /><small>{card.sourceId}</small></td>
          <td data-label={text('类型')}>{TYPE_LABELS[card.type] ? text(TYPE_LABELS[card.type]) : card.type}</td>
          <td data-label={text('稀有度')}>{RARITY_LABELS[card.rarity] ? text(RARITY_LABELS[card.rarity]) : card.rarity}</td>
          <td data-label={text('奖池权重')}>{editing ? cardCell(card, 'weight', '奖池权重') : card.weight}</td>
          <td data-label={text('重复补偿（积分）')}>{editing ? cardCell(card, 'duplicatePoints', '重复补偿') : card.duplicatePoints}</td>
          <td data-label={text('状态')}><span className={`admin-badge ${(editing ? cardDrafts[card.sourceId]?.enabled : card.enabled) ? 'admin-badge-ok' : 'admin-badge-muted'}`}>
            {(editing ? cardDrafts[card.sourceId]?.enabled : card.enabled) ? text('启用中') : text('已停用')}</span></td>
          {editing && <td className="admin-actions" data-label={text('启用')}>
            <select aria-label={text('{{title}}启用状态', { title: card.title })} value={String(cardDrafts[card.sourceId]?.enabled ?? card.enabled)}
              onChange={(event) => setCardDrafts((prev) => ({ ...prev, [card.sourceId]: { ...prev[card.sourceId], enabled: event.target.value === 'true' } }))}>
              <option value="true">{text('启用')}</option>
              <option value="false">{text('停用')}</option>
            </select>
          </td>}
        </tr>)}</tbody>
      </table></div>
      <small className="onboarding-hint">{text('停用的卡牌不会进入宝箱抽卡;权重只在启用卡牌间生效,同稀有度档按权重抽取。')}</small>
    </>}
    </div>
  </section>
}
