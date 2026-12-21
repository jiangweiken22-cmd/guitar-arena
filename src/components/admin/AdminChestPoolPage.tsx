/**
 * P11 管理后台 · 宝箱奖池页(计划 §15「宝箱奖池」)。
 * - GET /admin/chests/pool:积分档/道具档/卡牌稀有度权重/彩蛋/概率/重复处理规则/每日上限一览;
 * - 可编辑(POST 带 expectedRevision 乐观锁,版本+1):彩蛋掉率 eggChance(0-100)、
 *   彩蛋重复补偿、道具重复补偿(非负整数)、卡牌稀有度权重(common+rare+special 合计 100);
 *   409 revision-conflict 提示刷新(草稿保留),400 校验错误如实展示;
 * - 诚实只读:积分/道具档位本身在「配置」栏目(rewards.chestPool)编辑,此处只读展示概率;
 *   每日上限为数据库硬约束(chest_entitlements UNIQUE(user_id,date)),不可配置,如实说明。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react'

import {
  AdminRevisionConflictError,
  fetchAdminChestPool,
  updateAdminChestPool,
  type AdminChestPoolView,
} from '../../lib/api/admin'
import { ApiError } from '../../lib/api/client'
import { AdminNotice, errorText, fmtDateTime } from './shared'
import { adminCollectionMessage as message, renderAdminCollectionMessage as renderMessage, useAdminCollectionText, type AdminCollectionMessage } from '../../i18n/adminCollectionResources'

const RARITY_LABELS: Record<string, string> = { common: '普通', rare: '稀有', special: '特别', legendary: '传奇' }

type PoolDraft = {
  eggChance: number
  eggDuplicatePoints: number
  itemDuplicatePoints: number
  common: number
  rare: number
  special: number
}

function draftFromPool(pool: AdminChestPoolView): PoolDraft {
  return {
    eggChance: pool.eggs.chance,
    eggDuplicatePoints: pool.duplicateRules.eggDuplicatePoints,
    itemDuplicatePoints: pool.duplicateRules.itemDuplicatePoints,
    common: pool.cards.rarityWeights.common,
    rare: pool.cards.rarityWeights.rare,
    special: pool.cards.rarityWeights.special,
  }
}

function fmtPercent(probability: number): string {
  return `${(probability * 100).toFixed(1)}%`
}

export function AdminChestPoolPage() {
  const text = useAdminCollectionText()
  const [pool, setPool] = useState<AdminChestPoolView | null>(null)
  const [editing, setEditing] = useState(false)
  const [draft, setDraft] = useState<PoolDraft | null>(null)
  const [notice, setNotice] = useState<AdminCollectionMessage>('')
  const [error, setError] = useState<AdminCollectionMessage>('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setError('')
    try {
      setPool(await fetchAdminChestPool())
    } catch (cause) {
      setError(errorText(cause))
    }
  }, [])

  useEffect(() => { void load() }, [load])

  /** 相对当前有效配置的稀疏变更。 */
  const changes = useMemo(() => {
    if (!pool || !draft || !editing) return null
    const config: { eggChance?: number; eggDuplicatePoints?: number; itemDuplicatePoints?: number; cardRarityWeights?: { common: number; rare: number; special: number } } = {}
    if (draft.eggChance !== pool.eggs.chance) config.eggChance = draft.eggChance
    if (draft.eggDuplicatePoints !== pool.duplicateRules.eggDuplicatePoints) config.eggDuplicatePoints = draft.eggDuplicatePoints
    if (draft.itemDuplicatePoints !== pool.duplicateRules.itemDuplicatePoints) config.itemDuplicatePoints = draft.itemDuplicatePoints
    if (draft.common !== pool.cards.rarityWeights.common || draft.rare !== pool.cards.rarityWeights.rare || draft.special !== pool.cards.rarityWeights.special) {
      config.cardRarityWeights = { common: draft.common, rare: draft.rare, special: draft.special }
    }
    return Object.keys(config).length > 0 ? config : null
  }, [pool, draft, editing])

  const validate = (value: PoolDraft): AdminCollectionMessage | null => {
    if (!Number.isInteger(value.eggChance) || value.eggChance < 0 || value.eggChance > 100) return message('彩蛋掉率需为 0-100 的整数')
    if (!Number.isInteger(value.eggDuplicatePoints) || value.eggDuplicatePoints < 0) return message('彩蛋重复补偿应为非负整数')
    if (!Number.isInteger(value.itemDuplicatePoints) || value.itemDuplicatePoints < 0) return message('道具重复补偿应为非负整数')
    for (const rarity of ['common', 'rare', 'special'] as const) {
      if (!Number.isInteger(value[rarity]) || value[rarity] < 0 || value[rarity] > 100) return message('卡牌{{rarity}}档权重需为 0-100 的整数', { rarity: { key: RARITY_LABELS[rarity] } })
    }
    if (value.common + value.rare + value.special !== 100) return message('卡牌稀有度权重 普通+稀有+特别 必须合计 100')
    return null
  }

  const save = async () => {
    if (!pool || !draft || !changes) return
    const invalid = validate(draft)
    if (invalid) { setError(invalid); return }
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const updated = await updateAdminChestPool(pool.revision, changes)
      setPool(updated)
      setDraft(draftFromPool(updated))
      setEditing(false)
      setNotice(message('宝箱奖池已保存,配置版本 {{revision}}。之后开出的宝箱立即使用新奖池;已获得的奖励不受影响。', { revision: updated.revision }))
    } catch (cause) {
      if (cause instanceof AdminRevisionConflictError) {
        setError(message('宝箱奖池刚被其他人修改,请刷新后再改(你的编辑内容已保留,点「刷新奖池」会读取最新版本)。'))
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
      const latest = await fetchAdminChestPool()
      setPool(latest)
      setDraft(draftFromPool(latest))
      setEditing(false)
      setNotice(message('已读取最新宝箱奖池。'))
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  const numberField = (label: string, field: keyof PoolDraft, display: number, min: number, max?: number) => (
    <div className="admin-health-card">
      <small>{text(label)}</small>
      {editing && draft
        ? <input type="number" min={min} max={max} aria-label={text(label)} value={draft[field]}
          onChange={(event) => setDraft({ ...draft, [field]: Number(event.target.value) })} />
        : <b>{display}</b>}
    </div>
  )

  return <section className="admin-page" aria-labelledby="admin-chest-pool-title">
    <header className="admin-page-head">
      <h2 className="admin-page-title" id="admin-chest-pool-title">{text('宝箱奖池')}</h2>
      <p className="admin-page-sub">{text('查看奖池概率，调整彩蛋掉率与稀有度权重。')}</p>
    </header>
    <div className="sd-panel admin-panel">
    <AdminNotice notice={renderMessage(notice)} error={renderMessage(error)} />

    {pool === null ? (
      error ? null : <p className="onboarding-hint" role="status">{text('正在读取宝箱奖池…')}</p>
    ) : <>
      <section className="admin-sub" aria-labelledby="admin-chest-pool-meta">
        <h3 id="admin-chest-pool-meta">{text('奖池版本')}</h3>
        <p className="onboarding-hint">
          {text('配置版本 {{revision}}', { revision: pool.revision })}
          {pool.updatedAt ? text(' · 最近修改 {{date}}', { date: fmtDateTime(pool.updatedAt) }) : text(' · 还没有后台修改(当前为代码默认)')}
        </p>
        <div className="admin-actions">
          {editing ? <>
            <button type="button" className="quiet" disabled={busy || !changes} onClick={() => void save()}>{text(busy ? '保存中…' : '保存奖池')}</button>
            <button type="button" className="quiet" disabled={busy} onClick={() => { setEditing(false); setDraft(draftFromPool(pool)); setError('') }}>{text('取消')}</button>
            <button type="button" className="quiet" disabled={busy} onClick={() => void refresh()}>{text('刷新奖池')}</button>
          </> : <>
            <button type="button" className="quiet" onClick={() => { setDraft(draftFromPool(pool)); setNotice(''); setError(''); setEditing(true) }}>{text('编辑奖池')}</button>
            <button type="button" className="quiet" disabled={busy} onClick={() => void refresh()}>{text('刷新奖池')}</button>
          </>}
        </div>
      </section>

      <section className="admin-sub" aria-labelledby="admin-chest-points">
        <h3 id="admin-chest-points">{text('积分档位（只读）')}</h3>
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={text('积分档位列表')}><table className="admin-table" aria-label={text('积分档位列表')}>
          <thead><tr><th>{text('档位')}</th><th>{text('积分范围')}</th><th>{text('权重')}</th><th>{text('概率')}</th></tr></thead>
          <tbody>{pool.pointsTiers.map((tier) => <tr key={tier.tier}>
            <td data-label={text('档位')}>{tier.tier}</td>
            <td data-label={text('积分范围')}>{tier.min} - {tier.max}</td>
            <td data-label={text('权重')}>{tier.weight}</td>
            <td data-label={text('概率')}>{fmtPercent(tier.probability)}</td>
          </tr>)}</tbody>
        </table></div>
        <small className="onboarding-hint">{text('积分档位的档位与权重在「配置」栏目的 rewards.chestPool 里编辑,这里只读展示当前生效概率。')}</small>
      </section>

      <section className="admin-sub" aria-labelledby="admin-chest-items">
        <h3 id="admin-chest-items">{text('道具档位')}</h3>
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={text('道具档位列表')}><table className="admin-table" aria-label={text('道具档位列表')}>
          <thead><tr><th>{text('档位')}</th><th>{text('道具来源')}</th><th>{text('权重')}</th><th>{text('概率')}</th></tr></thead>
          <tbody>{pool.itemTiers.map((tier) => <tr key={tier.tier}>
            <td data-label={text('档位')}>{tier.tier}</td>
            <td data-label={text('道具来源')}>{tier.item ?? '—'}</td>
            <td data-label={text('权重')}>{tier.weight}</td>
            <td data-label={text('概率')}>{fmtPercent(tier.probability)}</td>
          </tr>)}</tbody>
        </table></div>
        <div className="admin-limits-grid">{numberField('道具重复补偿（积分）', 'itemDuplicatePoints', pool.duplicateRules.itemDuplicatePoints, 0)}</div>
        <small className="onboarding-hint">{text('档位与权重同在「配置」栏目编辑;学员已拥有抽到的道具时,按上面的补偿折积分。')}</small>
      </section>

      <section className="admin-sub" aria-labelledby="admin-chest-cards">
        <h3 id="admin-chest-cards">{text('卡牌')}</h3>
        <p className="onboarding-hint">{text('稀有度权重（合计必须为 100）;当前概率:普通 {{common}} · 稀有 {{rare}} · 特别 {{special}}', { common: fmtPercent(pool.cards.rarityProbabilities.common ?? 0), rare: fmtPercent(pool.cards.rarityProbabilities.rare ?? 0), special: fmtPercent(pool.cards.rarityProbabilities.special ?? 0) })}</p>
        <div className="admin-limits-grid">
          {numberField('普通卡权重', 'common', pool.cards.rarityWeights.common, 0, 100)}
          {numberField('稀有卡权重', 'rare', pool.cards.rarityWeights.rare, 0, 100)}
          {numberField('特别卡权重', 'special', pool.cards.rarityWeights.special, 0, 100)}
        </div>
        <small className="onboarding-hint">{text('宝箱卡池共 {{total}} 张（启用 {{enabled}} 张）;单卡启用/权重/重复补偿在「卡牌目录」栏目编辑。', { total: pool.cards.pool.length, enabled: pool.cards.pool.filter((card) => card.enabled).length })}</small>
      </section>

      <section className="admin-sub" aria-labelledby="admin-chest-eggs">
        <h3 id="admin-chest-eggs">{text('彩蛋')}</h3>
        <p className="onboarding-hint">{text('彩蛋独立掉率（每次定奖额外摇一次,与主奖互不影响）;当前概率 {{probability}};彩蛋池:{{names}}', { probability: fmtPercent(pool.eggs.probability), names: pool.eggs.pool.map((egg) => egg.name).join(' / ') || '—' })}</p>
        <div className="admin-limits-grid">
          {numberField('彩蛋掉率（0-100）', 'eggChance', pool.eggs.chance, 0, 100)}
          {numberField('彩蛋重复补偿（积分）', 'eggDuplicatePoints', pool.duplicateRules.eggDuplicatePoints, 0)}
        </div>
        <small className="onboarding-hint">{text('学员集齐彩蛋池后再中彩蛋,按补偿折积分。')}</small>
      </section>

      <section className="admin-sub" aria-labelledby="admin-chest-duplicate">
        <h3 id="admin-chest-duplicate">{text('重复处理规则')}</h3>
        <p className="onboarding-hint">
          {text('道具重复折 {{item}} 积分 · 彩蛋重复折 {{egg}} 积分 · 卡牌重复按稀有度补偿:{{cards}}(在「卡牌目录」编辑)', { item: pool.duplicateRules.itemDuplicatePoints, egg: pool.duplicateRules.eggDuplicatePoints, cards: Object.entries(pool.duplicateRules.cardDuplicatePointsByRarity).map(([rarity, points]) => `${RARITY_LABELS[rarity] ? text(RARITY_LABELS[rarity]) : rarity} ${points}`).join(' / ') })}
        </p>
      </section>

      <section className="admin-sub" aria-labelledby="admin-chest-daily">
        <h3 id="admin-chest-daily">{text('每日上限')}</h3>
        <p className="onboarding-hint">
          {text('每位学员每天最多 {{count}} 个每日宝箱。这是数据库约束({{source}})写死的硬性规则,后台不可配置;要变更只能改服务端代码并重新部署。', { count: pool.dailyLimit.chestsPerUserPerDay, source: pool.dailyLimit.source })}
        </p>
      </section>
    </>}
    </div>
  </section>
}
