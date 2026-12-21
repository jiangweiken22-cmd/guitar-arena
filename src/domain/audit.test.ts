import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearLocalData, getAllRecordsAny } from '../lib/db'
import { appendAudit, loadAuditLog } from './audit'
import { deleteAccount, ensureLocalAccount, findAccount, loadAccounts, restoreAccount } from './accounts'

const ACCOUNTS_KEY = 'tingxian-accounts'

describe('审计日志与账号软删除', () => {
  beforeEach(async () => {
    await clearLocalData()
    localStorage.removeItem(ACCOUNTS_KEY)
  })

  afterEach(() => localStorage.removeItem(ACCOUNTS_KEY))

  it('审计记录追加后可按时间倒序读取,id 使用全局管理命名空间(不随活跃账号变)', async () => {
    await appendAudit({ actor: 'ken', action: 'delete-account', target: 'test', detail: '软删除，可恢复' }, '2026-09-13T01:00:00.000Z')
    await appendAudit({ actor: 'ken', action: 'restore-account', target: 'test' }, '2026-09-13T02:00:00.000Z')
    const rows = await loadAuditLog()
    expect(rows).toHaveLength(2)
    expect(rows[0].action).toBe('restore-account', '新的记录排在前面')
    expect(rows[1].actor).toBe('ken')

    // id 显式带 u:_admin_: 前缀,任何管理员登录都读到同一份日志
    const raw = await getAllRecordsAny<{ id: string }>('settings')
    expect(raw.every((row) => row.id.startsWith('u:_admin_:audit-'))).toBe(true)
  })

  it('P1:本机注册表不再保存任何明文密码(登录校验完全在服务端)', () => {
    for (const account of loadAccounts()) {
      expect(account).not.toHaveProperty('password')
    }
  })

  it('软删除后账号记录保留并带删除标记;恢复后标记清除;管理员账号不可删除', () => {
    loadAccounts()
    // 登录拦截由服务端按账号状态负责;本机注册表只负责标记与保留数据
    expect(findAccount('test')?.deletedAt).toBeUndefined()

    deleteAccount('test')
    expect(findAccount('test')?.deletedAt).toBeTruthy('账号记录保留并带删除标记')
    expect(findAccount('test')?.stats).toBeDefined('软删除不清空账号数据')

    restoreAccount('test')
    expect(findAccount('test')?.deletedAt).toBeUndefined('恢复后删除标记清除')

    deleteAccount('ken')
    expect(findAccount('ken')?.deletedAt).toBeUndefined('管理员账号不可删除')
  })

  it('ensureLocalAccount:服务端登录后补齐本机档案;已有档案(含故事世界)原样保留', () => {
    loadAccounts()
    const created = ensureLocalAccount({ username: 'xintongxue', displayName: '新同学' })
    expect(created.username).toBe('xintongxue')
    expect(created.displayName).toBe('新同学')
    expect(created).not.toHaveProperty('password')
    expect(findAccount('xintongxue')).toBeDefined()

    // 已有档案不被覆盖(ken 的一一女王档案是迁移数据源)
    const kenBefore = findAccount('ken')
    const kenAfter = ensureLocalAccount({ username: 'ken', displayName: '别的名字' })
    expect(kenAfter.profile?.storyPackId).toBe(kenBefore?.profile?.storyPackId)
    expect(findAccount('ken')?.displayName).toBe(kenBefore?.displayName)
  })
})
