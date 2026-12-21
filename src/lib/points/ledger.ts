/**
 * 积分流水(规格 10.3):所有积分变动必须写入流水,禁止只改 progress.points。
 * - 幂等:id = userId|type|referenceId,同一事件重复写入只保留一条,不重复加分;
 * - 记录按账号命名空间隔离(沿用 lib/db 的账号前缀),用户 A 看不到用户 B 的流水;
 * - amount 正为得分、负为消费;0 不入账。
 */

import { getAllRecords, putRecord } from '../db'

export type PointLedgerType =
  | 'checkin'
  | 'chest'
  | 'milestone'
  | 'teacher-rating'
  | 'purchase'
  | 'gift-redemption'
  | 'admin-adjustment'

export type PointLedgerEntry = {
  id: string
  userId: string
  type: PointLedgerType
  amount: number
  referenceId: string
  createdAt: string
}

export type PointLedgerInput = { type: PointLedgerType; amount: number; referenceId: string }

/** 写入积分流水(幂等);返回实际写入的条目(amount 为 0 的条目被跳过)。 */
export async function appendPointLedger(userId: string, entries: PointLedgerInput[], now?: string): Promise<PointLedgerEntry[]> {
  const at = now ?? new Date().toISOString()
  const written: PointLedgerEntry[] = []
  for (const entry of entries) {
    if (!Number.isFinite(entry.amount) || entry.amount === 0) continue
    const record: PointLedgerEntry = {
      id: `${userId}|${entry.type}|${entry.referenceId}`,
      userId,
      type: entry.type,
      amount: Math.trunc(entry.amount),
      referenceId: entry.referenceId,
      createdAt: at,
    }
    await putRecord('pointLedger', record)
    written.push(record)
  }
  return written
}

/** 当前账号的全部积分流水(按账号命名空间隔离)。 */
export async function loadMyPointLedger(): Promise<PointLedgerEntry[]> {
  return getAllRecords<PointLedgerEntry>('pointLedger').catch(() => [])
}

/**
 * 跨账号写入(老师为学员评级发奖):id 显式带 `u:{username}:` 前缀,
 * lib/db 的 namespacedId 识别后原样落入目标账号命名空间,学员登录即可见。
 */
export async function appendPointLedgerFor(username: string, entries: PointLedgerInput[], now?: string): Promise<PointLedgerEntry[]> {
  const at = now ?? new Date().toISOString()
  const written: PointLedgerEntry[] = []
  for (const entry of entries) {
    if (!Number.isFinite(entry.amount) || entry.amount === 0) continue
    const record: PointLedgerEntry = {
      id: `u:${username}:${username}|${entry.type}|${entry.referenceId}`,
      userId: username,
      type: entry.type,
      amount: Math.trunc(entry.amount),
      referenceId: entry.referenceId,
      createdAt: at,
    }
    await putRecord('pointLedger', record)
    written.push(record)
  }
  return written
}

/** 流水中某一事件的已入账金额(没有则 0;对账与测试用)。 */
export async function ledgerAmountFor(userId: string, type: PointLedgerType, referenceId: string): Promise<number> {
  const records = await loadMyPointLedger()
  return records.find((entry) => entry.id === `${userId}|${type}|${referenceId}`)?.amount ?? 0
}
