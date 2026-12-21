/**
 * P10 管理后台 · 奖励和积分页。
 * 默认全量展示所有学员的兑换/流水/宝箱/购买记录(API 已支持不传 userId 拉全量);
 * 搜索选人只做筛选:选中后各表按该学员过滤,并解锁库存分节与积分补偿表单。
 * 兑换走状态机(pending→approved→fulfilled;可取消;pending/approved/cancelled 可退款),
 * 非法操作按钮不渲染;退款二次确认;「补偿积分」表单金额+事由必填。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { Coins, Gift, PackageOpen } from 'lucide-react'

import {
  compensateAdminPoints,
  fetchAdminRedemptions,
  fetchAdminRewardsChests,
  fetchAdminRewardsInventory,
  fetchAdminRewardsLedger,
  fetchAdminRewardsPurchases,
  fetchAdminUsers,
  refundAdminRedemption,
  transitionAdminRedemption,
  type AdminChestRow,
  type AdminInventoryItem,
  type AdminLedgerEntry,
  type AdminPurchaseRow,
  type AdminRedemptionRow,
  type AdminUserRow,
  type RedemptionStatus,
} from '../../lib/api/admin'
import { AdminDialog, AdminDialogActions, AdminNotice, REDEMPTION_STATUS_LABELS, StatusBadge, fmtDateTime } from './shared'
import BitmapImage from '../BitmapImage'
import { GENERIC_BITMAPS } from '../../domain/assetLibrary'
import { useAdminRewardsText } from '../../i18n/adminRewardsResources'
import { adminMessage as message, adminErrorMessage, renderAdminMessage, type AdminMessage } from '../../i18n/adminMessages'

/** 与服务端 REDEMPTION_TRANSITIONS 一致:非法迁移不渲染按钮;refunded 只能走退款。 */
const REDEMPTION_ACTIONS: Record<RedemptionStatus, Array<{ to: RedemptionStatus; label: string }>> = {
  pending: [{ to: 'approved', label: '批准' }, { to: 'cancelled', label: '取消' }],
  approved: [{ to: 'fulfilled', label: '发放' }, { to: 'cancelled', label: '取消' }],
  fulfilled: [],
  cancelled: [],
  refunded: [],
}

/** 与服务端 REFUNDABLE_STATUSES 一致。 */
const REFUNDABLE: RedemptionStatus[] = ['pending', 'approved', 'cancelled']

const LEDGER_TYPE_LABELS: Record<string, string> = {
  checkin: '打卡',
  milestone: '连续里程碑',
  chest: '宝箱',
  purchase: '商城购买',
  'gift-redemption': '礼品兑换',
  'redemption-refund': '兑换退款',
  compensation: '补偿积分',
  'skill-upgrade': '技能升级',
  'teacher-rating': '老师评级',
  bonus: '奖励',
}

export function AdminRewardsPage() {
  const t = useAdminRewardsText()
  const [users, setUsers] = useState<AdminUserRow[]>([])
  const [userSearch, setUserSearch] = useState('')
  const [selected, setSelected] = useState<AdminUserRow | null>(null)
  const [ledger, setLedger] = useState<AdminLedgerEntry[]>([])
  const [chests, setChests] = useState<AdminChestRow[]>([])
  const [purchases, setPurchases] = useState<AdminPurchaseRow[]>([])
  const [redemptions, setRedemptions] = useState<AdminRedemptionRow[]>([])
  const [inventory, setInventory] = useState<AdminInventoryItem[]>([])
  const [loading, setLoading] = useState(false)
  const [notice, setNotice] = useState<AdminMessage>('')
  const [error, setError] = useState<AdminMessage>('')
  const [busy, setBusy] = useState(false)
  const [refundFor, setRefundFor] = useState<AdminRedemptionRow | null>(null)
  const [compAmount, setCompAmount] = useState('')
  const [compReason, setCompReason] = useState('')

  useEffect(() => {
    fetchAdminUsers().then(setUsers).catch((cause) => setError(adminErrorMessage(cause)))
  }, [])

  /* 默认全量(不传 userId);传入 userId 时五个分节按该学员过滤(库存接口只支持按学员查询) */
  const loadRewards = useCallback(async (userId?: string) => {
    setLoading(true)
    setError('')
    try {
      const [entries, chestRows, purchaseRows, redemptionRows, items] = await Promise.all([
        fetchAdminRewardsLedger(userId),
        fetchAdminRewardsChests(userId),
        fetchAdminRewardsPurchases(userId),
        fetchAdminRedemptions(userId ? { userId } : {}),
        userId ? fetchAdminRewardsInventory(userId) : Promise.resolve([]),
      ])
      setLedger(entries)
      setChests(chestRows)
      setPurchases(purchaseRows)
      setRedemptions(redemptionRows)
      setInventory(items)
    } catch (cause) {
      setError(adminErrorMessage(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  /* 进页即拉全量列表,不再强制先选人 */
  useEffect(() => { void loadRewards() }, [loadRewards])

  const pick = (user: AdminUserRow) => {
    setSelected(user)
    setNotice('')
    setError('')
    void loadRewards(user.id)
  }

  const clearPick = () => {
    setSelected(null)
    setUserSearch('')
    setNotice('')
    setError('')
    void loadRewards()
  }

  const matchedUsers = useMemo(() => {
    const keyword = userSearch.trim().toLocaleLowerCase()
    if (!keyword) return []
    return users
      .filter((user) => user.username.toLocaleLowerCase().includes(keyword) || user.displayName.toLocaleLowerCase().includes(keyword))
      .slice(0, 8)
  }, [users, userSearch])

  /* 顶部三摘要卡(原型:兑换申请/礼品发放/积分补偿);全量口径=全部学员合计,筛选后=该学员口径 */
  const summary = useMemo(() => ({
    redemptions: redemptions.length,
    toFulfill: redemptions.filter((row) => row.status === 'approved').length,
    compensated: ledger.filter((entry) => entry.type === 'compensation').reduce((sum, entry) => sum + entry.amount, 0),
  }), [redemptions, ledger])

  /** 兑换操作:成功后按当前筛选口径重拉(全量或该学员)。 */
  const runRedemption = async (action: () => Promise<AdminMessage>) => {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      setNotice(await action())
      await loadRewards(selected?.id)
    } catch (cause) {
      setError(adminErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  const submitCompensate = () => {
    if (!selected) return
    const amount = Number(compAmount)
    const reason = compReason.trim()
    if (!Number.isInteger(amount) || amount < 1) { setError(message('补偿积分应为不小于 1 的整数')); return }
    if (!reason) { setError(message('补偿事由必填')); return }
    void runRedemption(async () => {
      const result = await compensateAdminPoints({ userId: selected.id, amount, reason })
      setCompAmount('')
      setCompReason('')
      return message('已补偿 {{username}} {{amount}} 积分（当前共 {{points}} 分）。', { username: selected.username, amount, points: result.points })
    })
  }

  return <section className="admin-page" aria-labelledby="admin-rewards-title">
    <header className="admin-page-head admin-rewards-head">
      <div>
        <h2 className="admin-page-title" id="admin-rewards-title">{t('奖励和积分')}</h2>
        <p className="admin-page-sub">{t('管理学员的奖励兑换、礼品发放与积分补偿，让每一份鼓励都被认真对待。')}</p>
      </div>
      <div className="admin-rewards-head-visual" aria-hidden="true">
        <div className="admin-rewards-head-copy">{t('好的努力')}<br /><em>{t('值得被奖励')}</em></div>
        <BitmapImage
          className="admin-rewards-head-art"
          srcs={[
            '/assets/generated/prototype-gift-panda-plush-20261001-448.webp',
            '/assets/generated/prototype-gift-panda-plush-20261001-transparent.png',
            GENERIC_BITMAPS.chestOpen,
          ]}
          alt=""
        />
      </div>
    </header>

    {/* 三摘要卡(当前筛选口径:默认全部学员合计;选中学员后为该学员口径) */}
    <div className="admin-stat-row" aria-label={t('奖励摘要')}>
      <div className="admin-stat-card tone-peach">
        <span className="admin-stat-icon" aria-hidden="true"><Gift size={20} /></span>
        <span className="admin-stat-body"><span className="admin-stat-label">{t('兑换申请')}</span>
          <span className="admin-stat-value">{summary.redemptions}</span>
          <span className="admin-stat-note">{t('查看和处理学员的礼品兑换申请')}</span></span>
      </div>
      <div className="admin-stat-card tone-blue">
        <span className="admin-stat-icon" aria-hidden="true"><PackageOpen size={20} /></span>
        <span className="admin-stat-body"><span className="admin-stat-label">{t('礼品发放')}</span>
          <span className="admin-stat-value">{summary.toFulfill}</span>
          <span className="admin-stat-note">{t('已批准、待发放的礼品')}</span></span>
      </div>
      <div className="admin-stat-card tone-lavender">
        <span className="admin-stat-icon" aria-hidden="true"><Coins size={20} /></span>
        <span className="admin-stat-body"><span className="admin-stat-label">{t('积分补偿')}</span>
          <span className="admin-stat-value">{summary.compensated}</span>
          <span className="admin-stat-note">{t(selected ? '该学员累计补偿积分' : '全部学员累计补偿积分')}</span></span>
      </div>
    </div>

    <div className="admin-cols">
    <div className="sd-panel admin-panel">
    <AdminNotice notice={renderAdminMessage(notice, t)} error={renderAdminMessage(error, t)} translate={false} />

    {/* 选人只做筛选:默认全量;选中后各分节按该学员过滤,库存与补偿也按该学员口径 */}
    <div className="admin-user-picker">
      {selected
        ? <p className="admin-selected-user">{t('当前筛选：')}<b>{selected.username}</b>（{selected.displayName}）
          <button type="button" className="text-button" onClick={clearPick}>{t('换一个')}</button></p>
        : <>
          <input type="search" aria-label={t('搜索用户')} placeholder={t('输入账号或昵称筛选学员（默认显示全部）')} value={userSearch} onChange={(event) => setUserSearch(event.target.value)} />
          {userSearch.trim() !== '' && (matchedUsers.length > 0
            ? <ul className="admin-user-matches">
              {matchedUsers.map((user) => <li key={user.id}>
                <button type="button" className="quiet" onClick={() => pick(user)}>{user.username}（{user.displayName}）</button>
              </li>)}
            </ul>
            : <p className="onboarding-hint">{t('没有匹配的用户。')}</p>)}
        </>}
    </div>

    {loading && <p className="onboarding-hint" role="status">{t('正在读取')}{selected ? ` ${selected.username} 的` : ` ${t('全部学员')}`} {t('奖励数据…')}</p>}

    <section className="admin-sub" aria-labelledby="admin-rewards-redemptions">
      <h3 id="admin-rewards-redemptions">{t('兑换记录（礼品发放走 待审批 → 已批准 → 已发放）')}</h3>
      {redemptions.length > 0 ? <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('兑换记录')}><table className="admin-table" aria-label={t('兑换记录')}>
        <thead><tr><th>{t('时间')}</th><th>{t('学员')}</th><th>{t('礼品')}</th><th>{t('积分')}</th><th>{t('状态')}</th><th>{t('操作')}</th></tr></thead>
        <tbody>{redemptions.map((row) => <tr key={row.id}>
          <td data-label={t('时间')}>{fmtDateTime(row.createdAt)}</td>
          <td data-label={t('学员')}>{row.username ?? '—'}</td>
          <td data-label={t('礼品')}>{row.name ?? row.itemId}</td>
          <td data-label={t('积分')}>{row.points}</td>
          <td data-label={t('状态')}><StatusBadge status={row.status} label={REDEMPTION_STATUS_LABELS[row.status]} /></td>
          <td className="admin-actions" data-label={t('操作')}>
            {REDEMPTION_ACTIONS[row.status].map((action) => (
              <button key={action.to} type="button" className={`quiet${action.to === 'cancelled' ? ' danger' : ''}`} disabled={busy}
                onClick={() => void runRedemption(async () => {
                  await transitionAdminRedemption(row.id, action.to)
                  return message('兑换「{{item}}」{{status}}。', { item: row.name ?? row.itemId, status: message(REDEMPTION_STATUS_LABELS[action.to]) })
                })}>{t(action.label)}</button>
            ))}
            {REFUNDABLE.includes(row.status) && (
              <button type="button" className="quiet danger" disabled={busy} onClick={() => setRefundFor(row)}>{t('退款')}</button>
            )}
          </td>
        </tr>)}</tbody>
      </table></div> : !loading && <p className="onboarding-hint">{t('没有兑换记录。')}</p>}
    </section>

    <section className="admin-sub" aria-labelledby="admin-rewards-ledger">
      <h3 id="admin-rewards-ledger">{t('积分流水')}</h3>
      {ledger.length > 0 ? <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('积分流水')}><table className="admin-table" aria-label={t('积分流水')}>
        <thead><tr><th>{t('时间')}</th><th>{t('学员')}</th><th>{t('类型')}</th><th>{t('积分变动')}</th><th>{t('引用')}</th></tr></thead>
        <tbody>{ledger.map((entry) => <tr key={entry.id}>
          <td data-label="时间">{fmtDateTime(entry.createdAt)}</td>
          <td data-label="学员">{entry.username ?? '—'}</td>
          <td data-label={t('类型')}>{LEDGER_TYPE_LABELS[entry.type] ? t(LEDGER_TYPE_LABELS[entry.type]) : entry.type}</td>
          <td data-label={t('积分变动')}>{entry.amount > 0 ? `+${entry.amount}` : entry.amount}</td>
          <td data-label={t('引用')}><small>{entry.referenceId ?? '—'}</small></td>
        </tr>)}</tbody>
      </table></div> : !loading && <p className="onboarding-hint">{t('没有积分流水。')}</p>}
    </section>

    <section className="admin-sub" aria-labelledby="admin-rewards-chests">
      <h3 id="admin-rewards-chests">{t('宝箱记录')}</h3>
      {chests.length > 0 ? <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('宝箱记录')}><table className="admin-table" aria-label={t('宝箱记录')}>
        <thead><tr><th>{t('日期')}</th><th>{t('学员')}</th><th>{t('状态')}</th><th>{t('奖励')}</th><th>{t('开启时间')}</th></tr></thead>
        <tbody>{chests.map((row) => <tr key={row.id}>
          <td data-label="日期">{row.date}</td>
          <td data-label={t('学员')}>{row.username ?? '—'}</td>
          <td data-label={t('状态')}><StatusBadge status={row.status} /></td>
          <td data-label={t('奖励')}>{row.reward ? `${row.reward.name ?? ''}${row.reward.amount ? ` +${row.reward.amount} ${t('积分')}` : ''}` : '—'}</td>
          <td data-label={t('开启时间')}>{fmtDateTime(row.openedAt)}</td>
        </tr>)}</tbody>
      </table></div> : !loading && <p className="onboarding-hint">{t('没有宝箱记录。')}</p>}
    </section>

    <section className="admin-sub" aria-labelledby="admin-rewards-purchases">
      <h3 id="admin-rewards-purchases">{t('商城购买')}</h3>
      {purchases.length > 0 ? <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('商城购买')}><table className="admin-table" aria-label={t('商城购买')}>
        <thead><tr><th>{t('时间')}</th><th>{t('学员')}</th><th>{t('道具')}</th><th>{t('花费积分')}</th></tr></thead>
        <tbody>{purchases.map((row) => <tr key={row.id}>
          <td data-label="时间">{fmtDateTime(row.createdAt)}</td>
          <td data-label={t('学员')}>{row.username ?? '—'}</td>
          <td data-label={t('道具')}>{row.name ?? row.itemId ?? '—'}</td>
          <td data-label={t('花费积分')}>{row.points}</td>
        </tr>)}</tbody>
      </table></div> : !loading && <p className="onboarding-hint">{t('没有购买记录。')}</p>}
    </section>

    {/* 库存接口只支持按学员查询:筛选出学员后展示;全量时诚实说明,不造假列表 */}
    <section className="admin-sub" aria-labelledby="admin-rewards-inventory">
      <h3 id="admin-rewards-inventory">{t('库存')}</h3>
      {!selected ? <p className="onboarding-hint">{t('库存按学员查看：在上方搜索并选择一名学员后展示。')}</p>
        : inventory.length > 0 ? <ul className="admin-inventory">
          {inventory.map((item) => <li key={item.itemId}><span className="sd-chip">{item.name ?? item.itemId}</span><small>{fmtDateTime(item.acquiredAt)}</small></li>)}
        </ul> : !loading && <p className="onboarding-hint">{t('库存是空的。')}</p>}
    </section>
    </div>

    {/* 右栏:积分补偿(原型为常驻侧栏表单) */}
    <div className="admin-rail">
      <div className="sd-panel admin-panel admin-detail-card admin-compensate-card">
        <h3>{t('积分补偿')}</h3>
        {selected ? <>
          <div className="admin-compensate-form">
            <label className="admin-field">{t('学员')}
              <input type="text" aria-label={t('补偿学员')} value={`${selected.username}（${selected.displayName}）`} readOnly disabled />
            </label>
            <label className="admin-field">{t('补偿金额（正整数）')}
              <input type="number" min={1} step={1} aria-label={t('补偿金额')} value={compAmount} onChange={(event) => setCompAmount(event.target.value)} />
            </label>
            <label className="admin-field">{t('补偿事由（必填，随流水与审计留痕）')}
              <input type="text" aria-label={t('补偿事由')} value={compReason} onChange={(event) => setCompReason(event.target.value)} />
            </label>
          </div>
          <p className="admin-compensate-hint">{t('补偿记录将自动保存至审计日志，便于后续追溯和核查。')}</p>
          <button type="button" className="primary wide" disabled={busy || !compAmount || !compReason.trim()} onClick={submitCompensate}>{t('补偿积分')}</button>
        </> : <p className="onboarding-hint">{t('补偿按学员进行：在左侧搜索并选择一名学员（左侧列表会同步按该学员筛选），再为他补偿或调整积分。')}</p>}
      </div>
    </div>
    </div>

    {refundFor && <AdminDialog danger title={t('退款:{{item}}', { item: refundFor.name ?? refundFor.itemId })} onClose={() => setRefundFor(null)}>
      <p>{t('将把这 {{points}} 积分退回给 {{username}}，兑换状态变为「已退款」。退款写积分流水与审计日志。', { points: refundFor.points, username: refundFor.username ?? '' })}</p>
      <AdminDialogActions confirmLabel={t('确认退款')} confirmDanger busy={busy}
        onCancel={() => setRefundFor(null)}
        onConfirm={() => void runRedemption(async () => {
          const result = await refundAdminRedemption(refundFor.id)
          setRefundFor(null)
          return message('已退款 {{points}} 积分（当前共 {{total}} 分）。', { points: refundFor.points, total: result.points })
        })} />
    </AdminDialog>}
  </section>
}
