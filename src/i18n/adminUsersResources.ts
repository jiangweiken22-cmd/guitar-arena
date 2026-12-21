import { useTranslation } from 'react-i18next'
import i18n from '../i18n'

// Fixed interface copy only. Account names and unknown API messages stay verbatim.
export const adminUsersEnglish: Record<string, string> = {
  '学员': 'Learner', '老师': 'Teacher', '教师': 'Teachers', '管理员': 'Administrator',
  '全部账号': 'All accounts', '待审核': 'Awaiting review', '已停用': 'Disabled',
  '已停用 {{count}} 个账号': 'Disabled {{count}} accounts', '已启用 {{count}} 个账号': 'Enabled {{count}} accounts',
  '，{{count}} 个原本就处于目标状态': ', {{count}} were already in the target state',
  '，跳过 {{count}} 个（{{username}}{{separator}}{{reason}}{{more}}）': ', skipped {{count}} ({{username}}{{separator}}{{reason}}{{more}})',
  ' 等': ' and others', '。': '.', '：': ': ',
  '账号管理': 'Account management',
  '管理平台账号，维护师生关系，让教学更高效。': 'Manage accounts and teacher–learner relationships to support teaching.',
  '新建账号': 'New account', '按角色或状态快速筛选': 'Quick filter by role or status',
  '搜索账号': 'Search accounts', '搜索账号昵称、显示名…': 'Search username or display name…',
  '筛选账号角色': 'Filter accounts by role', '全部角色': 'All roles',
  '筛选账号状态': 'Filter accounts by status', '全部状态': 'All statuses',
  '正常': 'Active', '已删除': 'Deleted', '刷新账号数据': 'Refresh account data',
  '刷新中…': 'Refreshing…', '刷新': 'Refresh', '账号列表': 'Account list',
  '全选当前筛选结果': 'Select all filtered accounts', '账号': 'Account', '角色': 'Roles',
  '状态': 'Status', '积分': 'Points', '练习总时长': 'Total practice time',
  '创建时间': 'Created', '操作': 'Actions', '选择账号 {{username}}': 'Select account {{username}}',
  '当前登录': 'Signed in', '批准注册': 'Approve registration', '拒绝': 'Reject',
  '已恢复账号 {{username}}，可以正常登录了。': 'Restored account {{username}}. It can now sign in.',
  '恢复': 'Restore', '停用': 'Disable', '启用': 'Enable',
  '已启用账号 {{username}}。': 'Enabled account {{username}}.',
  '重置密码': 'Reset password', '更多': 'More', '删除': 'Delete',
  '批量操作': 'Bulk actions', '已选 {{count}} 项': '{{count}} selected',
  '批量停用': 'Disable selected', '批量启用': 'Enable selected', '清除选择': 'Clear selection',
  '正在读取账号数据…': 'Loading accounts…', '还没有账号。': 'There are no accounts yet.',
  '没有符合条件的账号。': 'No accounts match these filters.',
  '更多操作：{{username}}': 'More actions: {{username}}',
  '对 {{username}}（{{displayName}}）的次要管理操作：角色授予、登录会话与练习周期归档。': 'Additional actions for {{username}} ({{displayName}}): roles, sign-in sessions and practice cycle archives.',
  '会话': 'Sessions', '归档旧周期': 'Archive current cycle', '恢复上一周期': 'Restore previous cycle',
  '已重置 {{username}} 的密码，该账号所有登录会话已失效。': 'Reset the password for {{username}}. All sign-in sessions for this account are now invalid.',
  '批准注册：{{username}}': 'Approve registration: {{username}}',
  '拒绝注册：{{username}}': 'Reject registration: {{username}}',
  '批准后，该账号可以登录并进入学员引导。已创建的学员档案和默认角色会保留。': 'After approval, this account can sign in and start learner onboarding. Its existing learner profile and default roles are retained.',
  '拒绝后，该账号会标记为已停用，不能登录；资料不会立即删除，之后仍可恢复或软删除。此操作会写入审计日志。': 'Rejection disables this account and prevents sign-in. Its data is retained and can later be restored or soft-deleted. This action is recorded in the audit log.',
  '确认批准': 'Confirm approval', '确认拒绝': 'Confirm rejection',
  '已批准 {{username}} 的注册申请。': 'Approved the registration for {{username}}.',
  '已拒绝 {{username}} 的注册申请。': 'Rejected the registration for {{username}}.',
  '停用账号 {{username}}': 'Disable account {{username}}', '删除账号 {{username}}': 'Delete account {{username}}',
  '停用后该账号立即无法登录，所有登录会话失效；练习数据保留，随时可以启用恢复。': 'Disabling immediately blocks sign-in and invalidates all sessions. Practice data is retained; the account can be enabled again at any time.',
  '软删除后该账号无法登录；练习数据保留，之后可以在账号列表里「恢复」。此操作会写入审计日志。': 'Soft-deleting prevents sign-in and retains practice data. You can restore the account from this list later. This action is recorded in the audit log.',
  '确认停用': 'Confirm disable', '确认删除': 'Confirm delete',
  '已停用账号 {{username}}。': 'Disabled account {{username}}.',
  '已删除账号 {{username}}（软删除，可恢复）。': 'Soft-deleted account {{username}}. It can be restored.',
  '已为 {{username}} 授予「{{role}}」角色。': 'Granted the {{role}} role to {{username}}.',
  '已撤回 {{username}} 的「{{role}}」角色。': 'Revoked the {{role}} role from {{username}}.',
  '归档旧周期：{{username}}': 'Archive current cycle: {{username}}',
  '将把该账号当前周期的打卡记录、练习会话、积分流水、宝箱记录打包成只读快照存档，然后清空当期、从零开始新的练习周期。': 'This archives the current cycle’s check-ins, practice sessions, point transactions and chests as a read-only snapshot, then starts a new practice cycle from zero.',
  '归档后 30 天内可以「恢复上一周期」；超期后快照仍在服务端，但不再支持一键恢复。此操作写入审计日志。': 'The previous cycle can be restored within 30 days. After that, the snapshot remains on the server but cannot be restored with one click. This action is recorded in the audit log.',
  '确认归档并新建周期': 'Archive and start new cycle',
  '已归档 {{username}} 的第 {{cycleNo}} 个周期（打卡 {{checkins}} 条 / 会话 {{sessions}} 条 / 积分流水 {{ledger}} 条 / 宝箱 {{chests}} 条），恢复期限至 {{deadline}}。': 'Archived cycle {{cycleNo}} for {{username}} ({{checkins}} check-ins / {{sessions}} sessions / {{ledger}} point transactions / {{chests}} chests). Restore by {{deadline}}.',
  '恢复上一周期：{{username}}': 'Restore previous cycle: {{username}}',
  '将把最近一次归档的练习周期写回为该账号的当前周期。前提：当前周期没有数据（否则需先归档当前周期）；归档超过 30 天恢复期限则无法恢复。': 'This restores the most recently archived cycle as the current cycle. The current cycle must be empty; otherwise, archive it first. Restoration is unavailable after the 30-day deadline.',
  '确认恢复上一周期': 'Confirm restore previous cycle',
  '已恢复 {{username}} 的第 {{cycleNo}} 个归档周期。': 'Restored archived cycle {{cycleNo}} for {{username}}.',
  '批量停用 {{count}} 个账号': 'Disable {{count}} accounts',
  '批量启用 {{count}} 个账号': 'Enable {{count}} accounts',
  '停用后这些账号立即无法登录，所有登录会话失效；练习数据保留，之后可以逐个或批量启用恢复。当前登录的自己的账号会被自动跳过。': 'Disabling immediately blocks sign-in and invalidates all sessions for these accounts. Practice data is retained. You can enable them individually or together later. Your signed-in account is automatically skipped.',
  '启用后这些账号恢复登录。已删除的账号不在批量范围内，请在列表中单独恢复。': 'Enabling restores sign-in for these accounts. Deleted accounts are excluded; restore them individually from the list.',
  '确认批量停用': 'Confirm disable selected', '确认批量启用': 'Confirm enable selected',
  '已创建账号 {{username}}，创建即可登录。': 'Created account {{username}}. It can sign in immediately.',
  '账号激活': 'Account activation',
  '平台暂无激活邮件或短信通道；这里列出最近 7 天新建的账号，可直接停用或启用。': 'Email and SMS activation are not available. Accounts created in the last 7 days appear here and can be disabled or enabled directly.',
  '最近 7 天没有新建账号。': 'No accounts were created in the last 7 days.',
  '创建于 {{date}}': 'Created {{date}}', '师生绑定管理': 'Teacher–learner assignments',
  '为教师绑定学员，建立师生关系，便于课程安排与学习跟踪。': 'Assign learners to teachers to support lesson planning and progress tracking.',
  '重置密码:{{username}}': 'Reset password: {{username}}',
  '为该账号设置新密码（至少 6 位）。重置后该账号所有登录会话立即失效，需要用新密码重新登录。': 'Set a new password with at least 6 characters. Resetting immediately invalidates all sessions; the account must sign in again with the new password.',
  '新密码': 'New password', '确认重置': 'Confirm reset', '新密码至少 6 位': 'The new password must contain at least 6 characters',
  '角色管理:{{username}}': 'Manage roles: {{username}}',
  '一个账号可以同时拥有多个角色；至少需要保留一名管理员（服务端强制）。': 'An account can have multiple roles. At least one administrator must remain; the server enforces this rule.',
  '撤回{{role}}': 'Revoke {{role}}', '授予{{role}}': 'Grant {{role}}', '完成': 'Done',
  '选择教师': 'Choose teacher', '选择老师': 'Select teacher', '请选择老师': 'Select a teacher',
  '选择学员': 'Select learner', '请选择学员': 'Select a learner',
  '{{teacher}} 与 {{student}} 的师生关系本来就在生效中。': 'The assignment between {{teacher}} and {{student}} was already active.',
  '已重新激活 {{teacher}} 与 {{student}} 的师生关系。': 'Reactivated the assignment between {{teacher}} and {{student}}.',
  '已把学员 {{student}} 绑定给老师 {{teacher}}。': 'Assigned learner {{student}} to teacher {{teacher}}.',
  '保存绑定': 'Save assignment', '正在读取师生关系…': 'Loading assignments…',
  '还没有师生关系记录。': 'There are no assignment records yet.', '已有绑定（{{count}}）': 'Active assignments ({{count}})',
  '绑定于 {{date}}': 'Assigned {{date}}', ' · 撤回于 {{date}}': ' · Revoked {{date}}',
  '已撤回 {{teacher}} 与 {{student}} 的师生关系，老师端授权立即失效。': 'Revoked the assignment between {{teacher}} and {{student}}. Teacher access ends immediately.',
  '解除绑定': 'Remove assignment', '没有需要撤销的会话。': 'There are no sessions to revoke.',
  '已撤销 {{username}} 的 {{count}} 个登录会话{{self}}。': 'Revoked {{count}} sign-in sessions for {{username}}{{self}}.',
  '（包含你当前这个会话，本设备稍后需重新登录）': ' (including your current session; this device will need to sign in again)',
  '登录会话:{{username}}': 'Sign-in sessions: {{username}}',
  '会话标识只显示末四位。撤销后对应设备立即登出。': 'Only the last four characters of each session ID are shown. Revoking a session immediately signs out that device.',
  '正在读取会话…': 'Loading sessions…', '该账号当前没有有效会话。': 'This account has no active sessions.',
  '会话 {{id}}': 'Session {{id}}', '当前会话': 'Current session',
  '创建于 {{created}} · 过期于 {{expires}}': 'Created {{created}} · Expires {{expires}}',
  '撤销': 'Revoke', '全部撤销': 'Revoke all', '关闭': 'Close',
  '撤销 {{username}} 的全部会话': 'Revoke all sessions for {{username}}',
  '将撤销该账号所有设备的登录会话（含当前在线设备），立即生效。': 'This immediately revokes all sign-in sessions for this account, including devices currently online.',
  '确认全部撤销': 'Confirm revoke all',
  '用户名需为 2-32 位字母、数字、下划线或短横线': 'Use 2–32 letters, numbers, underscores or hyphens for the username',
  '密码至少 6 位': 'The password must contain at least 6 characters', '请至少勾选一个角色': 'Select at least one role',
  '管理员创建的账号立即可登录（不需要注册审核）。创建会写入审计日志。': 'Accounts created by an administrator can sign in immediately without registration review. Creation is recorded in the audit log.',
  '账号昵称': 'Username', '新账号用户名': 'New account username', '显示名（可选）': 'Display name (optional)',
  '新账号显示名': 'New account display name', '缺省同账号昵称': 'Defaults to the username',
  '初始密码': 'Initial password', '新账号初始密码': 'New account initial password',
  '角色（至少一个）': 'Roles (at least one)', '创建账号': 'Create account',
  '{{username}}（{{displayName}}）': '{{username}} ({{displayName}})',
  '操作失败，请稍后再试。': 'The operation failed. Please try again later.',
}

export const adminUsersChinese = Object.fromEntries(Object.keys(adminUsersEnglish).map((key) => [key, key]))

type MessageValues = Record<string, string | number | { key: string }>
export type AdminUsersMessage = string | { key: string; values?: MessageValues } | AdminUsersMessage[]
export function adminUsersMessage(key: string, values?: MessageValues): AdminUsersMessage {
  return { key, values }
}

// Locale subscriptions rerender UI without changing effect or request dependencies.
export function adminUsersText(key: string, values?: Record<string, string | number>): string {
  return String(i18n.t(key, { ...values, ns: 'adminUsers', keySeparator: false, nsSeparator: false, defaultValue: key }))
}
export function useAdminUsersText() {
  useTranslation('adminUsers')
  return adminUsersText
}
export function renderAdminUsersMessage(value: AdminUsersMessage): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(renderAdminUsersMessage).join('')
  const values = Object.fromEntries(Object.entries(value.values ?? {}).map(([key, part]) => [key, typeof part === 'object' ? adminUsersText(part.key) : part]))
  return adminUsersText(value.key, values)
}
