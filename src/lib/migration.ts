/**
 * P1 本机数据上云迁移。
 * 首次服务端登录后,若该账号命名空间(u:<username>:)下的 IndexedDB 里存在
 * 曲谱(scores)或练习记录(sessions / progress.checkIns),提示用户同步到云端:
 * - 曲谱 → POST /scores;计时练习 → POST /practice-sessions;打卡 → POST /checkins;
 * - 幂等:每条本机记录使用固定 Idempotency-Key(migration:<kind>:<本机记录id>),
 *   重复执行/重试不会重复创建(契约见 server/routes-scores.mjs、routes-practice.mjs);
 * - 单条失败不影响其他记录;有失败时不写完成标记,下次登录可重试;
 * - 全部成功后写 localStorage 标记(tingxian-migration-done:<username>);
 * - 本机账号密码绝不参与上传(本模块根本不接触账号注册表)。
 */

import { getAllRecordsAny } from './db'
import { apiFetch } from './api/client'

export const migrationDoneKey = (username: string) => `tingxian-migration-done:${username}`

export function isMigrationDone(username: string): boolean {
  try {
    return globalThis.localStorage?.getItem(migrationDoneKey(username)) === '1'
  } catch {
    return false
  }
}

export function markMigrationDone(username: string): void {
  try {
    globalThis.localStorage?.setItem(migrationDoneKey(username), '1')
  } catch { /* 写不进时下次登录会再提示一次,代价可接受 */ }
}

type LocalScoreRecord = {
  id: string
  title?: string
  scoreKey?: string
  sourceFileName?: string
  draft?: unknown
}

type LocalSessionRecord = {
  id: string
  date?: string
  seconds?: number
  source?: string
}

type LocalProgressRecord = {
  id: string
  checkIns?: Array<{ date?: string; source?: string }>
}

export type MigratableData = {
  scores: LocalScoreRecord[]
  sessions: LocalSessionRecord[]
  checkIns: Array<{ date: string; source: string; key: string }>
}

const CHECKIN_DATE_RE = /^\d{4}-\d{2}-\d{2}$/

/** 读取该账号命名空间下可迁移的本机数据(原始 id 含 u:<username>: 前缀,用于推导固定幂等键)。 */
export async function collectMigratableData(username: string): Promise<MigratableData> {
  const prefix = `u:${username}:`
  const inNamespace = <T extends { id: string }>(records: T[]) => records.filter((record) => record.id.startsWith(prefix))
  const [scores, sessions, progressRecords] = await Promise.all([
    getAllRecordsAny<LocalScoreRecord>('scores').catch(() => [] as LocalScoreRecord[]),
    getAllRecordsAny<LocalSessionRecord>('sessions').catch(() => [] as LocalSessionRecord[]),
    getAllRecordsAny<LocalProgressRecord>('progress').catch(() => [] as LocalProgressRecord[]),
  ])
  const checkIns = inNamespace(progressRecords).flatMap((record) =>
    (record.checkIns ?? [])
      .filter((checkIn): checkIn is { date: string; source?: string } => typeof checkIn.date === 'string' && CHECKIN_DATE_RE.test(checkIn.date))
      .map((checkIn) => ({ date: checkIn.date, source: checkIn.source ?? 'timer', key: `${record.id}:${checkIn.date}` })),
  )
  return { scores: inNamespace(scores), sessions: inNamespace(sessions), checkIns }
}

export async function hasMigratableData(username: string): Promise<boolean> {
  const data = await collectMigratableData(username)
  return data.scores.length > 0 || data.sessions.length > 0 || data.checkIns.length > 0
}

export type MigrationSummary = {
  scores: number
  sessions: number
  checkIns: number
  /** 失败条数(这些记录保留在本机,下次登录可重试)。 */
  failed: number
}

/**
 * 执行迁移上传。逐条直发;单条失败计入 failed 并继续。
 * 全部成功(failed === 0)时写完成标记;有失败则保留标记为未完成,允许重试。
 */
export async function migrateLocalDataToCloud(username: string, deps: { fetchImpl?: typeof fetch } = {}): Promise<MigrationSummary> {
  const data = await collectMigratableData(username)
  const summary: MigrationSummary = { scores: 0, sessions: 0, checkIns: 0, failed: 0 }
  const attempt = async (fn: () => Promise<unknown>, onOk: () => void) => {
    try {
      await fn()
      onOk()
    } catch {
      summary.failed += 1
    }
  }
  for (const score of data.scores) {
    const title = typeof score.title === 'string' ? score.title.trim() : ''
    const scoreKey = typeof score.scoreKey === 'string' ? score.scoreKey.trim() : ''
    if (!title || !scoreKey) continue // 缺服务端必填字段的本机记录跳过(不视为失败)
    await attempt(
      () => apiFetch('/scores', {
        method: 'POST',
        body: {
          title,
          scoreKey,
          sourcePath: typeof score.sourceFileName === 'string' ? score.sourceFileName : '',
          draft: score.draft ?? null,
          makeCurrent: score.id === `u:${username}:current`,
        },
        idempotencyKey: `migration:score:${score.id}`,
        fetchImpl: deps.fetchImpl,
      }),
      () => { summary.scores += 1 },
    )
  }
  for (const session of data.sessions) {
    const seconds = Math.trunc(Number(session.seconds) || 0)
    if (seconds < 1 || seconds > 86_400) continue
    const day = typeof session.date === 'string' && CHECKIN_DATE_RE.test(session.date) ? session.date : null
    await attempt(
      () => apiFetch('/practice-sessions', {
        method: 'POST',
        body: {
          seconds,
          /* 只传 startedAt:服务端按 seconds 反推 endedAt(parseSessionTiming 单边分支);
             旧记录只有日期精度,不能补一个相等的 endedAt(两端相等会被 400)。 */
          ...(day ? { startedAt: `${day}T00:00:00.000Z` } : {}),
          source: typeof session.source === 'string' ? session.source : 'timer',
        },
        idempotencyKey: `migration:session:${session.id}`,
        fetchImpl: deps.fetchImpl,
      }),
      () => { summary.sessions += 1 },
    )
  }
  for (const checkIn of data.checkIns) {
    await attempt(
      () => apiFetch('/checkins', {
        method: 'POST',
        body: { date: checkIn.date, source: checkIn.source },
        idempotencyKey: `migration:checkin:${checkIn.key}`,
        fetchImpl: deps.fetchImpl,
      }),
      () => { summary.checkIns += 1 },
    )
  }
  if (summary.failed === 0) markMigrationDone(username)
  return summary
}
