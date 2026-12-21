import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminUsersPage } from './components/admin/AdminUsersPage'
import i18n from './i18n'
import { adminUsersChinese, adminUsersEnglish, adminUsersMessage, renderAdminUsersMessage } from './i18n/adminUsersResources'
import * as api from './lib/api/admin'

vi.mock('./lib/api/admin', async (original) => ({
  ...await original<typeof import('./lib/api/admin')>(),
  fetchAdminUsers: vi.fn(), fetchAdminTeacherStudents: vi.fn(), fetchAdminUserSessions: vi.fn(),
  createAdminUser: vi.fn(), setAdminUserStatus: vi.fn(), batchSetAdminUserStatus: vi.fn(),
  setAdminUserRole: vi.fn(), resetAdminUserPassword: vi.fn(), assignAdminTeacherStudent: vi.fn(),
  revokeAdminTeacherStudent: vi.fn(), revokeAdminUserSessions: vi.fn(),
}))
const date = '2026-10-16T03:00:00Z'
const rows: api.AdminUserRow[] = [
  { id: 'self', username: 'ken', displayName: '管理员原名', role: 'admin', roles: ['admin'], status: 'active', points: 10, totalSeconds: 3660, createdAt: date },
  { id: 't1', username: 'teacher', displayName: '老师原名', role: 'teacher', roles: ['teacher'], status: 'active', points: 20, totalSeconds: 60, createdAt: date },
  { id: 's1', username: 'learner', displayName: '学员原名', role: 'learner', roles: ['learner'], status: 'active', points: 30, totalSeconds: 60, createdAt: date },
]
const relation: api.AdminTeacherStudentRelation = { teacherId: 't1', studentId: 's1', teacherUsername: 'teacher', studentUsername: 'learner', status: 'active', assignedAt: date, revokedAt: null }
function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: Error) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}
async function language(locale: 'zh' | 'en') {
  await act(async () => { await i18n.changeLanguage(locale) })
}
async function enter() {
  render(<AdminUsersPage selfId="self" />)
  await within(screen.getByRole('table')).findByText('ken')
}
function userRow(name: string) {
  return within(screen.getByRole('table')).getByText(name).closest('tr')!
}

describe('账号管理固定 UI 中英文与状态保留', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    await i18n.changeLanguage('zh')
    vi.mocked(api.fetchAdminUsers).mockResolvedValue(rows)
    vi.mocked(api.fetchAdminTeacherStudents).mockResolvedValue([relation])
    vi.mocked(api.fetchAdminUserSessions).mockResolvedValue([{ id: '…abcd', createdAt: date, expiresAt: date, current: false }])
  })
  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('切语言保留搜索、两项筛选、选择和师生草稿，不重读数据，名字保持原文', async () => {
    await enter()
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('搜索账号'), 'learner')
    await user.selectOptions(screen.getByLabelText('筛选账号角色'), 'learner')
    await user.selectOptions(screen.getByLabelText('筛选账号状态'), 'active')
    await user.click(screen.getByLabelText('选择账号 learner'))
    await user.selectOptions(screen.getByLabelText('选择老师'), 't1')
    await user.selectOptions(screen.getByLabelText('选择学员'), 's1')
    await language('en')
    expect(screen.getByRole('heading', { name: 'Account management' })).toBeInTheDocument()
    expect(screen.getByLabelText('Search accounts')).toHaveValue('learner')
    expect(screen.getByLabelText('Filter accounts by role')).toHaveValue('learner')
    expect(screen.getByLabelText('Filter accounts by status')).toHaveValue('active')
    expect(screen.getByLabelText('Select account learner')).toBeChecked()
    expect(screen.getByText('1 selected')).toBeInTheDocument()
    expect(screen.getByLabelText('Select teacher')).toHaveValue('t1')
    expect(screen.getByLabelText('Select learner')).toHaveValue('s1')
    expect(screen.getByRole('button', { name: 'Save assignment' })).toBeEnabled()
    expect(screen.getByRole('table')).toHaveTextContent('学员原名')
    expect(within(userRow('learner')).getByText('Active').closest('td')).toHaveAttribute('data-label', 'Status')
    expect(api.fetchAdminUsers).toHaveBeenCalledTimes(1)
    expect(api.fetchAdminTeacherStudents).toHaveBeenCalledTimes(1)
  })

  it('建号字段、角色与本地错误跨语言保留，进行中创建只提交一次，完成提示跟随当前语言', async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.createAdminUser>>>()
    vi.mocked(api.createAdminUser).mockReturnValue(pending.promise)
    await enter()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '新建账号' }))
    const dialog = screen.getByRole('dialog', { name: '新建账号' })
    await user.type(within(dialog).getByLabelText('新账号用户名'), 'new_user')
    await user.type(within(dialog).getByLabelText('新账号显示名'), '用户自填中文')
    await user.type(within(dialog).getByLabelText('新账号初始密码'), 'secret66')
    await user.click(within(dialog).getByLabelText('学员'))
    await user.click(within(dialog).getByRole('button', { name: '创建账号' }))
    expect(within(dialog).getByRole('alert')).toHaveTextContent('请至少勾选一个角色')
    await language('en')
    expect(screen.getByRole('dialog', { name: 'New account' })).toBe(dialog)
    expect(within(dialog).getByRole('alert')).toHaveTextContent('Select at least one role')
    expect(within(dialog).getByLabelText('New account username')).toHaveValue('new_user')
    expect(within(dialog).getByLabelText('New account display name')).toHaveValue('用户自填中文')
    expect(within(dialog).getByLabelText('New account initial password')).toHaveValue('secret66')
    expect(within(dialog).getByLabelText('Learner')).not.toBeChecked()
    await user.click(within(dialog).getByLabelText('Teacher'))
    await user.click(within(dialog).getByRole('button', { name: 'Create account' }))
    await language('zh')
    expect(within(dialog).getByRole('button', { name: '处理中…' })).toBeDisabled()
    expect(within(dialog).getByLabelText('老师')).toBeChecked()
    await language('en')
    await act(async () => { pending.resolve({ ...rows[2], id: 'new', username: 'new_user', roles: ['teacher'] }) })
    expect(await screen.findByRole('status')).toHaveTextContent('Created account new_user. It can sign in immediately.')
    await language('zh')
    expect(screen.getByRole('status')).toHaveTextContent('已创建账号 new_user，创建即可登录。')
    expect(api.createAdminUser).toHaveBeenCalledExactlyOnceWith({ username: 'new_user', displayName: '用户自填中文', password: 'secret66', roles: ['teacher'] })
    expect(api.fetchAdminUsers).toHaveBeenCalledTimes(2)
    expect(api.fetchAdminTeacherStudents).toHaveBeenCalledTimes(1)
  })

  it('建号未知服务端错误保留原文和草稿', async () => {
    vi.mocked(api.createAdminUser).mockRejectedValue(new Error('服务端原文：请联系管理员 4711'))
    await enter()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '新建账号' }))
    const dialog = screen.getByRole('dialog', { name: '新建账号' })
    await user.type(within(dialog).getByLabelText('新账号用户名'), 'new_user')
    await user.type(within(dialog).getByLabelText('新账号初始密码'), 'secret66')
    await user.click(within(dialog).getByRole('button', { name: '创建账号' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('服务端原文：请联系管理员 4711')
    await language('en')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('服务端原文：请联系管理员 4711')
    expect(within(dialog).getByLabelText('New account username')).toHaveValue('new_user')
    expect(api.createAdminUser).toHaveBeenCalledTimes(1)
  })

  it('密码草稿、确认弹窗和进行中停用请求随语言切换保留', async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.setAdminUserStatus>>>()
    vi.mocked(api.setAdminUserStatus).mockReturnValue(pending.promise)
    await enter()
    const user = userEvent.setup()
    await user.click(within(userRow('learner')).getByRole('button', { name: '重置密码' }))
    let dialog = screen.getByRole('dialog', { name: '重置密码:learner' })
    await user.click(within(dialog).getByRole('button', { name: '确认重置' }))
    await language('en')
    expect(within(dialog).getByRole('alert')).toHaveTextContent('The new password must contain at least 6 characters')
    await user.type(within(dialog).getByLabelText('New password'), 'draft66')
    await language('zh')
    expect(within(dialog).getByLabelText('新密码')).toHaveValue('draft66')
    await user.click(within(dialog).getByRole('button', { name: '取消' }))
    await user.click(within(userRow('learner')).getByRole('button', { name: '停用' }))
    dialog = screen.getByRole('alertdialog', { name: '停用账号 learner' })
    await language('en')
    expect(screen.getByRole('alertdialog', { name: 'Disable account learner' })).toBe(dialog)
    await user.click(within(dialog).getByRole('button', { name: 'Confirm disable' }))
    await language('zh')
    expect(within(dialog).getByRole('button', { name: '处理中…' })).toBeDisabled()
    await act(async () => { pending.resolve({ id: 's1', username: 'learner', status: 'disabled' }) })
    expect(await screen.findByRole('status')).toHaveTextContent('已停用账号 learner。')
    await language('en')
    expect(screen.getByRole('status')).toHaveTextContent('Disabled account learner.')
    expect(api.setAdminUserStatus).toHaveBeenCalledExactlyOnceWith('s1', 'disabled')
    expect(api.resetAdminUserPassword).not.toHaveBeenCalled()
  })

  it('会话数据及全部撤销确认保持，无语言触发的重新读取', async () => {
    await enter()
    const user = userEvent.setup()
    await user.click(within(userRow('learner')).getByRole('button', { name: '更多' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '会话' }))
    const dialog = screen.getByRole('dialog', { name: '登录会话:learner' })
    await within(dialog).findByText('会话 …abcd')
    await user.click(within(dialog).getByRole('button', { name: '全部撤销' }))
    const ask = screen.getByRole('alertdialog')
    await language('en')
    expect(screen.getByRole('dialog', { name: 'Sign-in sessions: learner' })).toBe(dialog)
    expect(within(dialog).getByText('Session …abcd')).toBeInTheDocument()
    expect(screen.getByRole('alertdialog', { name: 'Revoke all sessions for learner' })).toBe(ask)
    expect(within(ask).getByRole('button', { name: 'Confirm revoke all' })).toBeInTheDocument()
    expect(api.fetchAdminUserSessions).toHaveBeenCalledExactlyOnceWith('s1')
    expect(api.fetchAdminUsers).toHaveBeenCalledTimes(1)
    expect(api.revokeAdminUserSessions).not.toHaveBeenCalled()
  })

  it('批量操作中切语言不重复提交，变更/原状态/跳过提示均可重译', async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.batchSetAdminUserStatus>>>()
    vi.mocked(api.batchSetAdminUserStatus).mockReturnValue(pending.promise)
    await enter()
    const user = userEvent.setup()
    await user.click(screen.getByLabelText('选择账号 learner'))
    await user.click(screen.getByRole('button', { name: '批量停用' }))
    const dialog = screen.getByRole('alertdialog', { name: '批量停用 1 个账号' })
    await user.click(within(dialog).getByRole('button', { name: '确认批量停用' }))
    await language('en')
    expect(screen.getByRole('alertdialog', { name: 'Disable 1 accounts' })).toBe(dialog)
    expect(within(dialog).getByRole('button', { name: 'Processing…' })).toBeDisabled()
    await act(async () => { pending.resolve({ results: [{ id: 's1', username: 'learner', status: 'disabled', unchanged: true }], skipped: [{ id: 'self', username: '原名', reason: '服务端原因原文' }, { id: 'missing', reason: '其他原因' }] }) })
    expect(await screen.findByRole('status')).toHaveTextContent('Disabled 0 accounts, 1 were already in the target state, skipped 2 (原名: 服务端原因原文 and others).')
    await language('zh')
    expect(screen.getByRole('status')).toHaveTextContent('已停用 0 个账号，1 个原本就处于目标状态，跳过 2 个（原名：服务端原因原文 等）。')
    expect(api.batchSetAdminUserStatus).toHaveBeenCalledExactlyOnceWith(['s1'], 'disabled')
  })

  it('师生绑定请求中切语言保留选择，完成通知重译且仅刷新关系一次', async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.assignAdminTeacherStudent>>>()
    vi.mocked(api.assignAdminTeacherStudent).mockReturnValue(pending.promise)
    await enter()
    const user = userEvent.setup()
    await user.selectOptions(screen.getByLabelText('选择老师'), 't1')
    await user.selectOptions(screen.getByLabelText('选择学员'), 's1')
    await user.click(screen.getByRole('button', { name: '保存绑定' }))
    await language('en')
    expect(screen.getByRole('button', { name: 'Save assignment' })).toBeDisabled()
    expect(screen.getByLabelText('Select teacher')).toHaveValue('t1')
    expect(screen.getByLabelText('Select learner')).toHaveValue('s1')
    expect(api.fetchAdminTeacherStudents).toHaveBeenCalledTimes(1)
    await act(async () => { pending.resolve({ relation, alreadyActive: false, reactivated: false }) })
    expect(await screen.findByRole('status')).toHaveTextContent('Assigned learner learner to teacher teacher.')
    await language('zh')
    expect(screen.getByRole('status')).toHaveTextContent('已把学员 learner 绑定给老师 teacher。')
    expect(api.assignAdminTeacherStudent).toHaveBeenCalledExactlyOnceWith('t1', 's1')
    expect(api.fetchAdminTeacherStudents).toHaveBeenCalledTimes(2)
    expect(api.fetchAdminUsers).toHaveBeenCalledTimes(1)
  })

  it('单个会话撤销中切语言不重复请求，当前设备提醒随语言变化', async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.revokeAdminUserSessions>>>()
    vi.mocked(api.revokeAdminUserSessions).mockReturnValue(pending.promise)
    await enter()
    const user = userEvent.setup()
    await user.click(within(userRow('learner')).getByRole('button', { name: '更多' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: '会话' }))
    const dialog = screen.getByRole('dialog', { name: '登录会话:learner' })
    await within(dialog).findByText('会话 …abcd')
    await user.click(within(dialog).getByRole('button', { name: '撤销' }))
    await language('en')
    expect(within(dialog).getByRole('button', { name: 'Revoke' })).toBeDisabled()
    expect(api.fetchAdminUserSessions).toHaveBeenCalledTimes(1)
    await act(async () => { pending.resolve({ revoked: 1, self: true }) })
    expect(await screen.findByRole('status')).toHaveTextContent('Revoked 1 sign-in sessions for learner (including your current session; this device will need to sign in again).')
    await language('zh')
    expect(screen.getByRole('status')).toHaveTextContent('已撤销 learner 的 1 个登录会话（包含你当前这个会话，本设备稍后需重新登录）。')
    expect(api.revokeAdminUserSessions).toHaveBeenCalledExactlyOnceWith('s1', 'abcd')
    expect(api.fetchAdminUserSessions).toHaveBeenCalledTimes(2)
  })

  it('中英资源完整且嵌套角色通知只翻译固定片段', async () => {
    expect(Object.keys(adminUsersEnglish).sort()).toEqual(Object.keys(adminUsersChinese).sort())
    const notice = adminUsersMessage('已为 {{username}} 授予「{{role}}」角色。', { username: '学员原名', role: { key: '老师' } })
    await language('en')
    expect(renderAdminUsersMessage(notice)).toBe('Granted the Teacher role to 学员原名.')
    expect(renderAdminUsersMessage('保留服务端原文')).toBe('保留服务端原文')
    await language('zh')
    expect(renderAdminUsersMessage(notice)).toBe('已为 学员原名 授予「老师」角色。')
  })
})
