/**
 * P10 管理后台 · 账号管理页。
 * 数据全部走服务端(契约 server/routes-admin.mjs + routes-admin-p10.mjs):
 * 搜索/角色筛选/多角色徽标/状态徽标;停用/启用、重置密码、软删除(二次确认)、恢复、
 * 角色授予撤回、教师绑定(含历史与撤回)、会话撤销(末四位脱敏)、
 * 归档旧周期 → 创建新练习周期 / 恢复上一周期(替代旧「清空进度」)。
 * 危险操作全部二次确认;管理员不能停用/删除自己(selfId 行不渲染这些按钮)。
 * 原型补齐(2026-10-01):勾选列 + 「已选 n 项」批量停用/启用(批量端点,自己由服务端跳过);
 * 右上「新建账号」弹层(管理员直接建号,创建即 active);左下「账号激活」卡——
 * 平台无激活邮件流,诚实呈现为「最近 7 天新建账号」+ 快捷停用/启用。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react'

import {
  archiveAdminUserCycle,
  approveAdminUser,
  assignAdminTeacherStudent,
  batchSetAdminUserStatus,
  createAdminUser,
  fetchAdminTeacherStudents,
  fetchAdminUserSessions,
  fetchAdminUsers,
  resetAdminUserPassword,
  rejectAdminUser,
  restoreAdminUser,
  restoreAdminUserCycle,
  revokeAdminTeacherStudent,
  revokeAdminUserSessions,
  setAdminUserRole,
  setAdminUserStatus,
  type AdminRole,
  type AdminSessionView,
  type AdminTeacherStudentRelation,
  type AdminUserRow,
} from '../../lib/api/admin'
import { AdminDialog, AdminDialogActions, AdminNotice, RoleBadge, StatusBadge, errorText, fmtDateTime, fmtMinutes } from './shared'
import { useReauthGuard } from './useReauthGuard'
import { adminUsersMessage as message, renderAdminUsersMessage, useAdminUsersText, type AdminUsersMessage } from '../../i18n/adminUsersResources'

const ROLE_ORDER: AdminRole[] = ['learner', 'teacher', 'admin']
const roleNames: Record<AdminRole, string> = { learner: '学员', teacher: '老师', admin: '管理员' }

export function AdminUsersPage({ selfId }: { selfId: string }) {
  const [users, setUsers] = useState<AdminUserRow[]>([])
  const [loading, setLoading] = useState(true)
  const t = useAdminUsersText()
  const [notice, setNotice] = useState<AdminUsersMessage>('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [search, setSearch] = useState('')
  const [roleFilter, setRoleFilter] = useState<'all' | AdminRole>('all')
  const [statusFilter, setStatusFilter] = useState<'all' | 'pending' | 'active' | 'disabled' | 'deleted'>('all')
  /* 弹层状态 */
  const [resetFor, setResetFor] = useState<AdminUserRow | null>(null)
  const [statusAsk, setStatusAsk] = useState<{ user: AdminUserRow; to: 'disabled' | 'deleted' } | null>(null)
  const [approvalAsk, setApprovalAsk] = useState<{ user: AdminUserRow; decision: 'approve' | 'reject' } | null>(null)
  const [rolesFor, setRolesFor] = useState<AdminUserRow | null>(null)
  const [sessionsFor, setSessionsFor] = useState<AdminUserRow | null>(null)
  const [archiveFor, setArchiveFor] = useState<AdminUserRow | null>(null)
  const [restoreCycleFor, setRestoreCycleFor] = useState<AdminUserRow | null>(null)
  /* 操作列收纳:次要操作(角色/会话/归档/恢复周期)收进「更多」弹层,避免 7 键平铺 */
  const [moreFor, setMoreFor] = useState<AdminUserRow | null>(null)
  /* 原型勾选列/「新建账号」:批量选择与建号弹层 */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [createOpen, setCreateOpen] = useState(false)
  const [batchAsk, setBatchAsk] = useState<'active' | 'disabled' | null>(null)

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setUsers(await fetchAdminUsers())
      setSelected(new Set())
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void refresh() }, [refresh])

  /** 操作收敛:跑 mutation → 提示 → 重拉;失败诚实显示服务端文案。
      P4c:敏感操作被 403 reauth-required 拦截时弹密码复验,复验成功自动重试;用户取消则静默收尾。 */
  const { guardReauth, reauthDialog } = useReauthGuard()
  const run = useCallback(async (action: () => Promise<AdminUsersMessage>) => {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      const message = await guardReauth(action)
      if (message === null) return false
      setNotice(message)
      await refresh()
      return true
    } catch (cause) {
      setError(errorText(cause))
      return false
    } finally {
      setBusy(false)
    }
  }, [refresh, guardReauth])

  const normalizedSearch = search.trim().toLocaleLowerCase()
  const filtered = useMemo(() => users.filter((user) => {
    const matchesSearch = !normalizedSearch
      || user.username.toLocaleLowerCase().includes(normalizedSearch)
      || user.displayName.toLocaleLowerCase().includes(normalizedSearch)
    const matchesRole = roleFilter === 'all' || user.roles.includes(roleFilter)
    const matchesStatus = statusFilter === 'all' || user.status === statusFilter
    return matchesSearch && matchesRole && matchesStatus
  }), [users, normalizedSearch, roleFilter, statusFilter])

  /* 计数页签(原型:全部账号/管理员/教师/学员/已停用);与右侧两个下拉保持同一份筛选状态 */
  const counts = useMemo(() => ({
    all: users.length,
    admin: users.filter((user) => user.roles.includes('admin')).length,
    teacher: users.filter((user) => user.roles.includes('teacher')).length,
    learner: users.filter((user) => user.roles.includes('learner')).length,
    pending: users.filter((user) => user.status === 'pending').length,
    disabled: users.filter((user) => user.status === 'disabled').length,
  }), [users])
  const quickTabs: Array<{ key: string; label: string; count: number; role: 'all' | AdminRole; status: typeof statusFilter }> = [
    { key: 'all', label: '全部账号', count: counts.all, role: 'all', status: 'all' },
    { key: 'admin', label: '管理员', count: counts.admin, role: 'admin', status: 'all' },
    { key: 'teacher', label: '教师', count: counts.teacher, role: 'teacher', status: 'all' },
    { key: 'learner', label: '学员', count: counts.learner, role: 'learner', status: 'all' },
    { key: 'pending', label: '待审核', count: counts.pending, role: 'all', status: 'pending' },
    { key: 'disabled', label: '已停用', count: counts.disabled, role: 'all', status: 'disabled' },
  ]
  const activeQuickTab = statusFilter === 'disabled' && roleFilter === 'all' ? 'disabled'
    : statusFilter === 'pending' && roleFilter === 'all' ? 'pending'
    : statusFilter === 'all' ? roleFilter : ''

  /* ── 勾选列(原型:表格首列 checkbox + 全选):已删除账号不参与批量(恢复走行内单条) ── */
  const selectable = useMemo(() => filtered.filter((user) => user.status !== 'deleted'), [filtered])
  const allSelected = selectable.length > 0 && selectable.every((user) => selected.has(user.id))
  const someSelected = !allSelected && selectable.some((user) => selected.has(user.id))
  const toggleAll = () => {
    setSelected(allSelected ? new Set() : new Set(selectable.map((user) => user.id)))
  }
  const toggleOne = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(id)) next.delete(id)
      else next.add(id)
      return next
    })
  }

  /** 批量停用/启用结果汇总文案:变更 n / 已是该状态 m / 跳过 k(附首个原因)。 */
  const batchSummary = (label: '停用' | '启用', result: { results: Array<{ unchanged: boolean }>; skipped: Array<{ reason: string; username?: string }> }): AdminUsersMessage => {
    const changed = result.results.filter((row) => !row.unchanged).length
    const unchanged = result.results.length - changed
    const parts: AdminUsersMessage[] = [message(label === '停用' ? '已停用 {{count}} 个账号' : '已启用 {{count}} 个账号', { count: changed })]
    if (unchanged > 0) parts.push(message('，{{count}} 个原本就处于目标状态', { count: unchanged }))
    if (result.skipped.length > 0) {
      const first = result.skipped[0]
      parts.push(message('，跳过 {{count}} 个（{{username}}{{separator}}{{reason}}{{more}}）', {
        count: result.skipped.length, username: first.username ?? '', separator: first.username ? { key: '：' } : '', reason: first.reason,
        more: result.skipped.length > 1 ? { key: ' 等' } : '',
      }))
    }
    return [...parts, message('。')]
  }

  /* 「账号激活」卡(原型左下):平台无激活邮件流——诚实呈现为「最近 7 天新建账号」+ 快捷停用/启用 */
  const recentCreated = useMemo(() => {
    const cutoff = Date.now() - 7 * 86_400_000
    return users
      .filter((user) => user.status !== 'deleted' && Date.parse(user.createdAt) >= cutoff)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  }, [users])

  return <section className="admin-page admin-users-page" aria-labelledby="admin-users-title">
    <div className="admin-page-head-row">
      <header className="admin-page-head">
        <h2 className="admin-page-title" id="admin-users-title">{t("账号管理")}</h2>
        <p className="admin-page-sub">{t("管理平台账号，维护师生关系，让教学更高效。")}</p>
      </header>
      {/* 原型右上「新建账号」:管理员直接建号(无需注册审核流) */}
      <button type="button" className="primary" disabled={busy} onClick={() => setCreateOpen(true)}>{t("新建账号")}</button>
    </div>
    <div className="admin-cols">
    <div className="admin-main-col">
    <div className="sd-panel admin-panel">
    <AdminNotice notice={renderAdminUsersMessage(notice)} error={error} />
    {/* 计数页签:原型为下划线式(admin-tabs),激活橙字+橙下划线;与右侧两个下拉保持同一份筛选状态 */}
    <div className="admin-tabs" role="group" aria-label={t("按角色或状态快速筛选")}>
      {quickTabs.map((tab) => <button key={tab.key} type="button"
        className={activeQuickTab === tab.key ? 'active' : undefined}
        aria-pressed={activeQuickTab === tab.key}
        onClick={() => { setRoleFilter(tab.role); setStatusFilter(tab.status) }}>
        {t(tab.label)}<small>({tab.count})</small>
      </button>)}
    </div>
    <div className="teacher-learner-controls">
      <input type="search" aria-label={t("搜索账号")} placeholder={t("搜索账号昵称、显示名…")} value={search} onChange={(event) => setSearch(event.target.value)} />
      <select aria-label={t("筛选账号角色")} value={roleFilter} onChange={(event) => setRoleFilter(event.target.value as typeof roleFilter)}>
        <option value="all">{t("全部角色")}</option>
        <option value="learner">{t("学员")}</option>
        <option value="teacher">{t("老师")}</option>
        <option value="admin">{t("管理员")}</option>
      </select>
      <select aria-label={t("筛选账号状态")} value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as typeof statusFilter)}>
        <option value="all">{t("全部状态")}</option>
        <option value="pending">{t("待审核")}</option>
        <option value="active">{t("正常")}</option>
        <option value="disabled">{t("已停用")}</option>
        <option value="deleted">{t("已删除")}</option>
      </select>
      <button type="button" className="quiet" aria-label={t("刷新账号数据")} disabled={loading} onClick={() => void refresh()}>{loading ? t('刷新中…') : t('刷新')}</button>
    </div>
    <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t("账号列表")}><table className="admin-table" aria-label={t("账号列表")}>
      <thead><tr><th className="admin-check-cell">
        <label className="admin-check">
          <input type="checkbox" aria-label={t("全选当前筛选结果")}
            checked={allSelected}
            ref={(el) => { if (el) el.indeterminate = someSelected }}
            disabled={selectable.length === 0}
            onChange={toggleAll} />
        </label>
      </th><th>{t("账号")}</th><th>{t("角色")}</th><th>{t("状态")}</th><th>{t("积分")}</th><th>{t("练习总时长")}</th><th>{t("创建时间")}</th><th>{t("操作")}</th></tr></thead>
      <tbody>
        {filtered.map((user) => {
          const isSelf = user.id === selfId
          const selectableRow = user.status !== 'deleted'
          return <tr key={user.id}>
            <td className="admin-check-cell">
              {selectableRow && <label className="admin-check">
                <input type="checkbox" aria-label={t('选择账号 {{username}}', { username: user.username })}
                  checked={selected.has(user.id)} onChange={() => toggleOne(user.id)} />
              </label>}
            </td>
            <td data-label={t("账号")}>
              <span className="admin-user-cell">
                <span className="admin-user-cell-avatar" aria-hidden="true">{(user.displayName || user.username).slice(0, 1)}</span>
                <span className="admin-user-cell-meta">
                  <b>{user.username}{isSelf && <span className="admin-badge admin-badge-muted">{t("当前登录")}</span>}</b>
                  <small>{user.displayName}</small>
                </span>
              </span>
            </td>
            <td data-label={t("角色")}>{user.roles.length > 0 ? user.roles.map((role) => <RoleBadge key={role} role={role} />) : '—'}</td>
            <td data-label={t("状态")}><StatusBadge status={user.status} label={user.status === 'pending' ? t('待审核') : undefined} /></td>
            <td data-label={t("积分")}>{user.points}</td>
            <td data-label={t("练习总时长")}>{fmtMinutes(Math.round(user.totalSeconds / 60))}</td>
            <td data-label={t("创建时间")}>{fmtDateTime(user.createdAt)}</td>
            <td className="admin-actions" data-label={t("操作")}>
              {user.status === 'pending' ? <>
                <button type="button" className="quiet" disabled={busy} onClick={() => setApprovalAsk({ user, decision: 'approve' })}>{t("批准注册")}</button>
                <button type="button" className="quiet danger" disabled={busy} onClick={() => setApprovalAsk({ user, decision: 'reject' })}>{t("拒绝")}</button>
                <button type="button" className="quiet" disabled={busy} onClick={() => setRolesFor(user)}>{t("角色")}</button>
              </> : user.status === 'deleted' ? <>
                <button type="button" className="quiet" disabled={busy} onClick={() => void run(async () => {
                  await restoreAdminUser(user.id)
                  return message('已恢复账号 {{username}}，可以正常登录了。', { username: user.username })
                })}>{t("恢复")}</button>
              </> : <>
                {user.status === 'active' && !isSelf && <button type="button" className="quiet" disabled={busy} onClick={() => setStatusAsk({ user, to: 'disabled' })}>{t("停用")}</button>}
                {user.status === 'disabled' && <button type="button" className="quiet" disabled={busy} onClick={() => void run(async () => {
                  await setAdminUserStatus(user.id, 'active')
                  return message('已启用账号 {{username}}。', { username: user.username })
                })}>{t("启用")}</button>}
                <button type="button" className="quiet" disabled={busy} onClick={() => setResetFor(user)}>{t("重置密码")}</button>
                {/* 次要操作(角色/会话/练习周期)收进「更多」弹层,操作列不再 7 键平铺 */}
                <button type="button" className="quiet" disabled={busy} aria-haspopup="dialog" onClick={() => setMoreFor(user)}>{t("更多")}</button>
                {!isSelf && <button type="button" className="quiet danger" disabled={busy} onClick={() => setStatusAsk({ user, to: 'deleted' })}>{t("删除")}</button>}
              </>}
            </td>
          </tr>
        })}
      </tbody>
    </table></div>
    {/* 批量操作条(原型:勾选后表格下方出现「已选择 n 项」+ 批量动作);停用需二次确认 */}
    {selected.size > 0 && <div className="admin-batch-bar" aria-label={t("批量操作")}>
      <span>{t('已选 {{count}} 项', { count: selected.size })}</span>
      <button type="button" className="quiet danger" disabled={busy} onClick={() => setBatchAsk('disabled')}>{t("批量停用")}</button>
      <button type="button" className="quiet" disabled={busy} onClick={() => setBatchAsk('active')}>{t("批量启用")}</button>
      <button type="button" className="quiet" disabled={busy} onClick={() => setSelected(new Set())}>{t("清除选择")}</button>
    </div>}
    {loading ? <p className="onboarding-hint" role="status">{t("正在读取账号数据…")}</p> : users.length === 0 && !error && <p className="onboarding-hint">{t("还没有账号。")}</p>}
    {!loading && users.length > 0 && filtered.length === 0 && <p className="onboarding-hint">{t("没有符合条件的账号。")}</p>}

    {moreFor && <AdminDialog title={t('更多操作：{{username}}', { username: moreFor.username })} onClose={() => setMoreFor(null)}>
      <p>{t('对 {{username}}（{{displayName}}）的次要管理操作：角色授予、登录会话与练习周期归档。', { username: moreFor.username, displayName: moreFor.displayName })}</p>
      <div className="admin-more-actions">
        <button type="button" className="quiet" disabled={busy} onClick={() => { setRolesFor(moreFor); setMoreFor(null) }}>{t("角色")}</button>
        <button type="button" className="quiet" disabled={busy} onClick={() => { setSessionsFor(moreFor); setMoreFor(null) }}>{t("会话")}</button>
        <button type="button" className="quiet" disabled={busy} onClick={() => { setArchiveFor(moreFor); setMoreFor(null) }}>{t("归档旧周期")}</button>
        <button type="button" className="quiet" disabled={busy} onClick={() => { setRestoreCycleFor(moreFor); setMoreFor(null) }}>{t("恢复上一周期")}</button>
      </div>
    </AdminDialog>}

    {resetFor && <ResetPasswordDialog user={resetFor} busy={busy} onClose={() => setResetFor(null)} onSubmit={(password) => void run(async () => {
      await resetAdminUserPassword(resetFor.id, password)
      setResetFor(null)
      return message('已重置 {{username}} 的密码，该账号所有登录会话已失效。', { username: resetFor.username })
    })} />}

    {approvalAsk && <AdminDialog danger={approvalAsk.decision === 'reject'} title={approvalAsk.decision === 'approve' ? t('批准注册：{{username}}', { username: approvalAsk.user.username }) : t('拒绝注册：{{username}}', { username: approvalAsk.user.username })} onClose={() => setApprovalAsk(null)}>
      {approvalAsk.decision === 'approve'
        ? <p>{t("批准后，该账号可以登录并进入学员引导。已创建的学员档案和默认角色会保留。")}</p>
        : <p>{t("拒绝后，该账号会标记为已停用，不能登录；资料不会立即删除，之后仍可恢复或软删除。此操作会写入审计日志。")}</p>}
      <AdminDialogActions confirmLabel={approvalAsk.decision === 'approve' ? t('确认批准') : t('确认拒绝')} confirmDanger={approvalAsk.decision === 'reject'} busy={busy}
        onCancel={() => setApprovalAsk(null)}
        onConfirm={() => void run(async () => {
          const user = approvalAsk.decision === 'approve' ? await approveAdminUser(approvalAsk.user.id) : await rejectAdminUser(approvalAsk.user.id)
          setApprovalAsk(null)
          return approvalAsk.decision === 'approve' ? message('已批准 {{username}} 的注册申请。', { username: user.username }) : message('已拒绝 {{username}} 的注册申请。', { username: user.username })
        })} />
    </AdminDialog>}

    {statusAsk && <AdminDialog danger title={statusAsk.to === 'disabled' ? t('停用账号 {{username}}', { username: statusAsk.user.username }) : t('删除账号 {{username}}', { username: statusAsk.user.username })} onClose={() => setStatusAsk(null)}>
      {statusAsk.to === 'disabled'
        ? <p>{t("停用后该账号立即无法登录，所有登录会话失效；练习数据保留，随时可以启用恢复。")}</p>
        : <p>{t("软删除后该账号无法登录；练习数据保留，之后可以在账号列表里「恢复」。此操作会写入审计日志。")}</p>}
      <AdminDialogActions confirmLabel={statusAsk.to === 'disabled' ? t('确认停用') : t('确认删除')} confirmDanger busy={busy}
        onCancel={() => setStatusAsk(null)}
        onConfirm={() => void run(async () => {
          await setAdminUserStatus(statusAsk.user.id, statusAsk.to)
          setStatusAsk(null)
          return statusAsk.to === 'disabled' ? message('已停用账号 {{username}}。', { username: statusAsk.user.username }) : message('已删除账号 {{username}}（软删除，可恢复）。', { username: statusAsk.user.username })
        })} />
    </AdminDialog>}

    {rolesFor && <RolesDialog user={rolesFor} busy={busy} onClose={() => setRolesFor(null)} onToggle={(role, action) => void run(async () => {
      const updated = await setAdminUserRole(rolesFor.id, role, action)
      setRolesFor({ ...rolesFor, roles: updated.roles })
      return action === 'grant' ? message('已为 {{username}} 授予「{{role}}」角色。', { username: rolesFor.username, role: { key: roleNames[role] } }) : message('已撤回 {{username}} 的「{{role}}」角色。', { username: rolesFor.username, role: { key: roleNames[role] } })
    })} />}

    {sessionsFor && <SessionsDialog user={sessionsFor} busy={busy} onClose={() => setSessionsFor(null)}
      onError={setError} onNotice={setNotice} />}

    {archiveFor && <AdminDialog danger title={t('归档旧周期：{{username}}', { username: archiveFor.username })} onClose={() => setArchiveFor(null)}>
      <p>{t('将把该账号当前周期的打卡记录、练习会话、积分流水、宝箱记录打包成只读快照存档，然后清空当期、从零开始新的练习周期。')}</p>
      <p>{t('归档后 30 天内可以「恢复上一周期」；超期后快照仍在服务端，但不再支持一键恢复。此操作写入审计日志。')}</p>
      <AdminDialogActions confirmLabel={t("确认归档并新建周期")} confirmDanger busy={busy}
        onCancel={() => setArchiveFor(null)}
        onConfirm={() => void run(async () => {
          const cycle = await archiveAdminUserCycle(archiveFor.id)
          setArchiveFor(null)
          const counts = cycle.counts
          return message('已归档 {{username}} 的第 {{cycleNo}} 个周期（打卡 {{checkins}} 条 / 会话 {{sessions}} 条 / 积分流水 {{ledger}} 条 / 宝箱 {{chests}} 条），恢复期限至 {{deadline}}。', { username: archiveFor.username, cycleNo: cycle.cycleNo, checkins: counts.checkins ?? 0, sessions: counts.practiceSessions ?? 0, ledger: counts.pointLedger ?? 0, chests: counts.chests ?? 0, deadline: fmtDateTime(cycle.restoreDeadline) })
        })} />
    </AdminDialog>}

    {restoreCycleFor && <AdminDialog danger title={t('恢复上一周期：{{username}}', { username: restoreCycleFor.username })} onClose={() => setRestoreCycleFor(null)}>
      <p>{t("将把最近一次归档的练习周期写回为该账号的当前周期。前提：当前周期没有数据（否则需先归档当前周期）；归档超过 30 天恢复期限则无法恢复。")}</p>
      <AdminDialogActions confirmLabel={t("确认恢复上一周期")} confirmDanger busy={busy}
        onCancel={() => setRestoreCycleFor(null)}
        onConfirm={() => void run(async () => {
          const cycle = await restoreAdminUserCycle(restoreCycleFor.id)
          setRestoreCycleFor(null)
          return message('已恢复 {{username}} 的第 {{cycleNo}} 个归档周期。', { username: restoreCycleFor.username, cycleNo: cycle.cycleNo })
        })} />
    </AdminDialog>}

    {/* 批量停用/启用二次确认(停用语义危险):自己由服务端记入 skipped 并在汇总文案中如实呈现 */}
    {batchAsk && <AdminDialog danger={batchAsk === 'disabled'} title={batchAsk === 'disabled' ? t('批量停用 {{count}} 个账号', { count: selected.size }) : t('批量启用 {{count}} 个账号', { count: selected.size })} onClose={() => setBatchAsk(null)}>
      {batchAsk === 'disabled'
        ? <p>{t("停用后这些账号立即无法登录，所有登录会话失效；练习数据保留，之后可以逐个或批量启用恢复。当前登录的自己的账号会被自动跳过。")}</p>
        : <p>{t("启用后这些账号恢复登录。已删除的账号不在批量范围内，请在列表中单独恢复。")}</p>}
      <AdminDialogActions confirmLabel={batchAsk === 'disabled' ? t('确认批量停用') : t('确认批量启用')} confirmDanger={batchAsk === 'disabled'} busy={busy}
        onCancel={() => setBatchAsk(null)}
        onConfirm={() => void run(async () => {
          const result = await batchSetAdminUserStatus([...selected], batchAsk)
          const summary = batchSummary(batchAsk === 'disabled' ? '停用' : '启用', result)
          setBatchAsk(null)
          return summary
        })} />
    </AdminDialog>}

    {createOpen && <CreateUserDialog busy={busy} onClose={() => setCreateOpen(false)} onSubmit={async (input) => {
      setBusy(true)
      setNotice('')
      setError('')
      try {
        const created = await createAdminUser(input)
        setCreateOpen(false)
        setNotice(message('已创建账号 {{username}}，创建即可登录。', { username: created.username }))
        await refresh()
        return null
      } catch (cause) {
        /* 错误态留在弹层内展示(重名/角色非法等),表单不丢 */
        return cause instanceof Error ? cause.message : message('操作失败，请稍后再试。')
      } finally {
        setBusy(false)
      }
    }} />}
    </div>

    {/* 「账号激活」卡(原型左下):平台没有激活邮件/短信通道,诚实呈现为最近 7 天新建账号 + 快捷停用/启用 */}
    <div className="sd-panel admin-panel admin-detail-card admin-activation-card" aria-labelledby="admin-activation-title">
      <h3 id="admin-activation-title">{t("账号激活")}</h3>
      <p className="onboarding-hint" style={{ margin: 0 }}>{t("平台暂无激活邮件或短信通道；这里列出最近 7 天新建的账号，可直接停用或启用。")}</p>
      {recentCreated.length === 0
        ? <p className="onboarding-hint" style={{ margin: 0 }}>{t("最近 7 天没有新建账号。")}</p>
        : <ul className="tb-list admin-relation-list">
          {recentCreated.map((user) => <li key={user.id} className="tb-item">
            <div>
              <b>{user.username}</b>
              <StatusBadge status={user.status} label={user.status === 'pending' ? t('待审核') : undefined} />
              <p><small>{user.displayName} · {t('创建于 {{date}}', { date: fmtDateTime(user.createdAt) })}</small></p>
            </div>
            {user.status === 'active' && user.id !== selfId
              && <button type="button" className="quiet danger" disabled={busy} onClick={() => setStatusAsk({ user, to: 'disabled' })}>{t("停用")}</button>}
            {user.status === 'disabled'
              && <button type="button" className="quiet" disabled={busy} onClick={() => void run(async () => {
                await setAdminUserStatus(user.id, 'active')
                return message('已启用账号 {{username}}。', { username: user.username })
              })}>{t("启用")}</button>}
          </li>)}
        </ul>}
    </div>
    </div>

    {/* 右栏:师生绑定管理(原型为常驻侧栏;窄屏自然堆叠到主列之下) */}
    <div className="admin-rail">
      <div className="sd-panel admin-panel admin-detail-card">
        <h3>{t("师生绑定管理")}</h3>
        <p className="onboarding-hint" style={{ margin: 0 }}>{t("为教师绑定学员，建立师生关系，便于课程安排与学习跟踪。")}</p>
        <TeacherBindPanel users={users} busy={busy} onError={setError} onNotice={setNotice} />
      </div>
    </div>
    </div>
    {reauthDialog}
  </section>
}

/* ── 重置密码弹窗:新密码 ≥6 位,不回显 ── */

function ResetPasswordDialog({ user, busy, onClose, onSubmit }: {
  user: AdminUserRow
  busy: boolean
  onClose: () => void
  onSubmit: (password: string) => void
}) {
  const t = useAdminUsersText()
  const [password, setPassword] = useState('')
  const [localError, setLocalError] = useState<AdminUsersMessage>('')
  return <AdminDialog title={t('重置密码:{{username}}', { username: user.username })} onClose={onClose}>
    <p>{t("为该账号设置新密码（至少 6 位）。重置后该账号所有登录会话立即失效，需要用新密码重新登录。")}</p>
    <label className="admin-field">{t("新密码")}
      <input type="password" autoComplete="new-password" value={password} minLength={6}
        onChange={(event) => { setPassword(event.target.value); setLocalError('') }} />
    </label>
    {localError && <p className="notice notice-error" role="alert">{renderAdminUsersMessage(localError)}</p>}
    <AdminDialogActions confirmLabel={t("确认重置")} confirmDanger busy={busy} confirmDisabled={password.length > 0 && password.length < 6}
      onCancel={onClose}
      onConfirm={() => {
        if (password.length < 6) { setLocalError(message('新密码至少 6 位')); return }
        onSubmit(password)
      }} />
  </AdminDialog>
}

/* ── 角色管理弹层:三角色并列,各自授予/撤回 ── */

function RolesDialog({ user, busy, onClose, onToggle }: {
  user: AdminUserRow
  busy: boolean
  onClose: () => void
  onToggle: (role: AdminRole, action: 'grant' | 'revoke') => void
}) {
  const t = useAdminUsersText()
  return <AdminDialog title={t('角色管理:{{username}}', { username: user.username })} onClose={onClose}>
    <p>{t("一个账号可以同时拥有多个角色；至少需要保留一名管理员（服务端强制）。")}</p>
    <ul className="admin-role-list">
      {ROLE_ORDER.map((role) => {
        const has = user.roles.includes(role)
        return <li key={role}>
          <RoleBadge role={role} />
          <button type="button" className={`quiet${has ? ' danger' : ''}`} disabled={busy}
            onClick={() => onToggle(role, has ? 'revoke' : 'grant')}>
            {has ? t('撤回{{role}}', { role: t(roleNames[role]) }) : t('授予{{role}}', { role: t(roleNames[role]) })}
          </button>
        </li>
      })}
    </ul>
    <div className="sd-confirm-actions"><button type="button" className="ghost" onClick={onClose}>{t("完成")}</button></div>
  </AdminDialog>
}

/* ── 师生绑定面板(常驻右栏):选老师+学员分配;列出现有关系(含历史)并可撤回 ── */

function TeacherBindPanel({ users, busy, onError, onNotice }: {
  users: AdminUserRow[]
  busy: boolean
  onError: (text: string) => void
  onNotice: (text: AdminUsersMessage) => void
}) {
  const t = useAdminUsersText()
  const teachers = users.filter((user) => user.roles.includes('teacher') && user.status !== 'deleted')
  const students = users.filter((user) => user.roles.includes('learner') && user.status !== 'deleted')
  const [teacherId, setTeacherId] = useState('')
  const [studentId, setStudentId] = useState('')
  const [relations, setRelations] = useState<AdminTeacherStudentRelation[] | null>(null)
  const [localBusy, setLocalBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setRelations(await fetchAdminTeacherStudents())
    } catch (cause) {
      onError(errorText(cause))
    }
  }, [onError])
  useEffect(() => { void load() }, [load])

  const act = async (action: () => Promise<AdminUsersMessage>) => {
    setLocalBusy(true)
    try {
      onNotice(await action())
      await load()
    } catch (cause) {
      onError(errorText(cause))
    } finally {
      setLocalBusy(false)
    }
  }

  return <>
    <div className="admin-bind-form">
      <label className="admin-field">{t("选择教师")}
        <select aria-label={t("选择老师")} value={teacherId} onChange={(event) => setTeacherId(event.target.value)}>
          <option value="">{t("请选择老师")}</option>
          {teachers.map((user) => <option key={user.id} value={user.id}>{t('{{username}}（{{displayName}}）', { username: user.username, displayName: user.displayName })}</option>)}
        </select>
      </label>
      <label className="admin-field">{t("选择学员")}
        <select aria-label={t("选择学员")} value={studentId} onChange={(event) => setStudentId(event.target.value)}>
          <option value="">{t("请选择学员")}</option>
          {students.map((user) => <option key={user.id} value={user.id}>{t('{{username}}（{{displayName}}）', { username: user.username, displayName: user.displayName })}</option>)}
        </select>
      </label>
      <button type="button" className="quiet" disabled={!teacherId || !studentId || localBusy || busy}
        onClick={() => void act(async () => {
          const result = await assignAdminTeacherStudent(teacherId, studentId)
          const studentName = students.find((user) => user.id === studentId)?.username ?? studentId
          const teacherName = teachers.find((user) => user.id === teacherId)?.username ?? teacherId
          return result.alreadyActive
            ? message('{{teacher}} 与 {{student}} 的师生关系本来就在生效中。', { teacher: teacherName, student: studentName })
            : result.reactivated
              ? message('已重新激活 {{teacher}} 与 {{student}} 的师生关系。', { teacher: teacherName, student: studentName })
              : message('已把学员 {{student}} 绑定给老师 {{teacher}}。', { teacher: teacherName, student: studentName })
        })}>{t("保存绑定")}</button>
    </div>
    {relations === null ? <p className="onboarding-hint">{t("正在读取师生关系…")}</p>
      : relations.length === 0 ? <p className="onboarding-hint">{t("还没有师生关系记录。")}</p>
        : <>
          <p className="onboarding-hint" style={{ margin: '4px 0 0' }}>{t('已有绑定（{{count}}）', { count: relations.filter((relation) => relation.status === 'active' && !relation.revokedAt).length })}</p>
          <ul className="tb-list admin-relation-list">
          {relations.map((relation) => {
            const active = relation.status === 'active' && !relation.revokedAt
            return <li key={`${relation.teacherId}:${relation.studentId}`} className="tb-item">
              <div>
                <b>{relation.teacherUsername ?? relation.teacherId}</b> → <b>{relation.studentUsername ?? relation.studentId}</b>
                <StatusBadge status={active ? 'active' : 'revoked'} />
                <p><small>{t('绑定于 {{date}}', { date: fmtDateTime(relation.assignedAt) })}{relation.revokedAt ? t(' · 撤回于 {{date}}', { date: fmtDateTime(relation.revokedAt) }) : ''}</small></p>
              </div>
              {active && <button type="button" className="quiet danger" disabled={localBusy || busy}
                onClick={() => void act(async () => {
                  await revokeAdminTeacherStudent(relation.teacherId, relation.studentId)
                  return message('已撤回 {{teacher}} 与 {{student}} 的师生关系，老师端授权立即失效。', { teacher: relation.teacherUsername ?? '', student: relation.studentUsername ?? '' })
                })}>{t("解除绑定")}</button>}
            </li>
          })}
        </ul>
        </>}
  </>
}

/* ── 会话撤销弹层:末四位脱敏;单个撤销或全部撤销(二次确认) ── */

function SessionsDialog({ user, busy, onClose, onError, onNotice }: {
  user: AdminUserRow
  busy: boolean
  onClose: () => void
  onError: (text: string) => void
  onNotice: (text: AdminUsersMessage) => void
}) {
  const t = useAdminUsersText()
  const [sessions, setSessions] = useState<AdminSessionView[] | null>(null)
  const [revokeAllAsk, setRevokeAllAsk] = useState(false)
  const [localBusy, setLocalBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      setSessions(await fetchAdminUserSessions(user.id))
    } catch (cause) {
      onError(errorText(cause))
    }
  }, [user.id, onError])
  useEffect(() => { void load() }, [load])

  const revoke = async (sessionId?: string) => {
    setLocalBusy(true)
    try {
      const result = await revokeAdminUserSessions(user.id, sessionId)
      onNotice(result.revoked === 0
        ? message('没有需要撤销的会话。')
        : message('已撤销 {{username}} 的 {{count}} 个登录会话{{self}}。', { username: user.username, count: result.revoked, self: result.self ? { key: '（包含你当前这个会话，本设备稍后需重新登录）' } : '' }))
      await load()
    } catch (cause) {
      onError(errorText(cause))
    } finally {
      setLocalBusy(false)
    }
  }

  return <AdminDialog title={t('登录会话:{{username}}', { username: user.username })} onClose={onClose}>
    <p>{t("会话标识只显示末四位。撤销后对应设备立即登出。")}</p>
    {sessions === null ? <p className="onboarding-hint">{t("正在读取会话…")}</p>
      : sessions.length === 0 ? <p className="onboarding-hint">{t("该账号当前没有有效会话。")}</p>
        : <ul className="tb-list">
          {sessions.map((session) => <li key={session.id} className="tb-item">
            <div>
              <b>{t('会话 {{id}}', { id: session.id })}</b>
              {session.current && <span className="admin-badge admin-badge-muted">{t("当前会话")}</span>}
              <p><small>{t('创建于 {{created}} · 过期于 {{expires}}', { created: fmtDateTime(session.createdAt), expires: fmtDateTime(session.expiresAt) })}</small></p>
            </div>
            <button type="button" className="quiet danger" disabled={localBusy || busy} onClick={() => void revoke(session.id.slice(-4))}>{t("撤销")}</button>
          </li>)}
        </ul>}
    <div className="sd-confirm-actions">
      {sessions !== null && sessions.length > 0 && <button type="button" className="quiet danger" disabled={localBusy || busy} onClick={() => setRevokeAllAsk(true)}>{t("全部撤销")}</button>}
      <button type="button" className="ghost" onClick={onClose}>{t("关闭")}</button>
    </div>
    {revokeAllAsk && <AdminDialog danger title={t('撤销 {{username}} 的全部会话', { username: user.username })} onClose={() => setRevokeAllAsk(false)}>
      <p>{t("将撤销该账号所有设备的登录会话（含当前在线设备），立即生效。")}</p>
      <AdminDialogActions confirmLabel={t("确认全部撤销")} confirmDanger busy={localBusy}
        onCancel={() => setRevokeAllAsk(false)}
        onConfirm={() => { setRevokeAllAsk(false); void revoke() }} />
    </AdminDialog>}
  </AdminDialog>
}

/* ── 新建账号弹层(原型右上入口):用户名/显示名/密码 + 角色勾选;错误态就地展示(含服务端重名/非法角色) ── */

function CreateUserDialog({ busy, onClose, onSubmit }: {
  busy: boolean
  onClose: () => void
  /** 返回 null 表示成功(父级关闭弹层);否则返回给管理员看的错误文案,表单保留。 */
  onSubmit: (input: { username: string; password: string; displayName: string; roles: AdminRole[] }) => Promise<AdminUsersMessage | null>
}) {
  const t = useAdminUsersText()
  const [username, setUsername] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [password, setPassword] = useState('')
  const [roles, setRoles] = useState<AdminRole[]>(['learner'])
  const [localError, setLocalError] = useState<AdminUsersMessage>('')
  const toggleRole = (role: AdminRole) => {
    setRoles((prev) => (prev.includes(role) ? prev.filter((row) => row !== role) : [...prev, role]))
    setLocalError('')
  }
  const submit = async () => {
    if (!/^[a-zA-Z0-9_-]{2,32}$/.test(username.trim())) { setLocalError(message('用户名需为 2-32 位字母、数字、下划线或短横线')); return }
    if (password.length < 6) { setLocalError(message('密码至少 6 位')); return }
    if (roles.length === 0) { setLocalError(message('请至少勾选一个角色')); return }
    const failure = await onSubmit({ username: username.trim(), password, displayName: displayName.trim(), roles })
    if (failure) setLocalError(failure)
  }
  return <AdminDialog title={t("新建账号")} onClose={onClose}>
    <p>{t("管理员创建的账号立即可登录（不需要注册审核）。创建会写入审计日志。")}</p>
    <label className="admin-field">{t("账号昵称")}
      <input type="text" aria-label={t("新账号用户名")} autoComplete="off" value={username} maxLength={32}
        onChange={(event) => { setUsername(event.target.value); setLocalError('') }} />
    </label>
    <label className="admin-field">{t("显示名（可选）")}
      <input type="text" aria-label={t("新账号显示名")} value={displayName} maxLength={32} placeholder={t("缺省同账号昵称")}
        onChange={(event) => setDisplayName(event.target.value)} />
    </label>
    <label className="admin-field">{t("初始密码")}
      <input type="password" aria-label={t("新账号初始密码")} autoComplete="new-password" value={password} minLength={6}
        onChange={(event) => { setPassword(event.target.value); setLocalError('') }} />
    </label>
    <fieldset className="admin-field admin-role-checks">
      <legend>{t("角色（至少一个）")}</legend>
      {ROLE_ORDER.map((role) => <label key={role}>
        <input type="checkbox" checked={roles.includes(role)} onChange={() => toggleRole(role)} />
        {t(roleNames[role])}
      </label>)}
    </fieldset>
    {localError && <p className="notice notice-error" role="alert">{renderAdminUsersMessage(localError)}</p>}
    <AdminDialogActions confirmLabel={t("创建账号")} busy={busy}
      onCancel={onClose}
      onConfirm={() => void submit()} />
  </AdminDialog>
}
