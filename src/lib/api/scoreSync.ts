/**
 * P2 曲谱库服务端化:「服务端权威 + IndexedDB 离线缓存」的曲谱同步。
 *
 * 语义对齐 server/routes-scores.mjs:
 * - 新谱永不覆盖旧谱:每次保存都是 POST /scores 新建一行(服务端自带该语义);
 * - 「当前曲谱」只是 isCurrent 指针:切换走 POST /scores/:id/select,不动谱面内容;
 * - 删除一律软删除;删除当前谱服务端 409(前端原有的「先切换」保护保留);
 * - 本地缓存记录带 serverId 与服务端行对应;断网时写操作落 syncOutbox,恢复后补传,
 *   启动时 reconcile 按 scoreKey 回填 serverId 并发现服务端独有的曲谱。
 *
 * 所有异步回调都绑定发起时 username:响应到达时账号已切换则静默丢弃。
 */

import { getAllRecords, putRecord } from '../db'
import { getSessionUser } from './auth'
import { syncOrEnqueue } from './outbox'
import { getScore, listScores, type ServerScore } from './practice'
import { inferScoreTechniques, inferVideoVerifiableTechniques, TECHNIQUES, type TechniqueId } from '../../domain/skills'
import type { ScoreDraft } from '../omr/scoreDraft'

/** 本地缓存的曲谱记录(App.tsx StoredScore 的最小结构;多余字段原样透传)。 */
export type ScoreCacheRecord = {
  id: string
  title: string
  sourceFileName: string
  createdAt: string
  scoreKey?: string
  /** 对应服务端 scores 行 id;缺失表示尚未同步上云。 */
  serverId?: string
  draft?: unknown
  /** 服务端 P3 识谱草稿原样快照;draft 会在同步边界归一为可练习的 ScoreDraft。 */
  recognition?: unknown
  detectedTechniqueIds?: TechniqueId[]
  verifiableTechniqueIds?: TechniqueId[]
  /** P3:原图来源类型(照片/PDF);缺省按 image 对待。 */
  sourceKind?: 'image' | 'pdf' | null
  /** P3:PDF 页数;照片/未知为 null。 */
  pageCount?: number | null
  /** true 表示这是服务端独有谱的占位缓存:谱面未拉回本地,选中时需先 hydrate。 */
  serverOnly?: boolean
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * P3 服务端确认谱保存的是识谱摘要,不是客户端 V2 ScoreDraft。
 * 同步边界给旧/跨设备记录补一个可迁移的空事件草稿,原摘要另存 recognition;
 * 这样技能页与练习页可以继续工作,同时不猜测识谱事件。
 */
function normalizeServerDraft(row: ServerScore): { draft?: unknown; recognition?: unknown } {
  const raw = row.draft
  if (!isRecord(raw)) return { draft: raw }
  if (raw.schemaVersion === 2 || Array.isArray(raw.events) || raw.tuning === 'standard') return { draft: raw }
  return {
    draft: {
      schemaVersion: 2,
      title: row.title,
      tuning: 'standard',
      notation: 'tab',
      events: [],
      provenance: {
        providerId: typeof raw.source === 'string' ? `server-${raw.source}` : 'server-score',
        modelVersion: null,
        inputHash: `server:${row.scoreKey}`,
      },
      warnings: ['服务端识谱摘要已同步；详细事件仍以原谱为准。'],
    },
    recognition: raw,
  }
}

export function techniqueIdsFromServerDraft(raw: unknown, draft: unknown, fallbackCandidates: unknown = []): TechniqueId[] {
  if (!isRecord(raw)) {
    const candidates = Array.isArray(fallbackCandidates) ? fallbackCandidates : []
    const ids = candidates.filter((value): value is TechniqueId => typeof value === 'string' && TECHNIQUES.some((technique) => technique.id === value))
    if (ids.length) return [...new Set(ids)]
    try { return isRecord(draft) && Array.isArray(draft.events) ? inferScoreTechniques(draft as unknown as ScoreDraft) : [] } catch { return [] }
  }
  const explicit = Array.isArray(raw.techniques) ? raw.techniques : Array.isArray(raw.techniqueCandidates) ? raw.techniqueCandidates : []
  const ids = explicit.flatMap((value) => {
    if (typeof value !== 'string') return []
    if (TECHNIQUES.some((technique) => technique.id === value)) return [value as TechniqueId]
    return []
  })
  if (ids.length > 0 || !explicit.some((value) => typeof value === 'string')) return [...new Set(ids)]

  /* Older confirmed recognition rows stored translated labels instead of
     stable ids. Keep the id contract strict, but recover only techniques that
     the same evidence fields support. This mirrors server/skills-catalog.mjs
     so Skills and Practice cannot disagree on one score. */
  const labels = explicit.filter((value): value is string => typeof value === 'string').join(' ')
  const measures = Array.isArray(raw.measures)
    ? raw.measures.filter((value): value is string => typeof value === 'string').join(' ')
    : ''
  const source = `${labels} ${measures}`
  const recovered = new Set<TechniqueId>()
  if (/旋律|单音|音符|音高|品位/.test(source)) recovered.add('single-note')
  if (/空弦|0品|开弦/.test(source)) recovered.add('open-string')
  if (/旋律/.test(source) && /低音|伴奏|弦/.test(source)) recovered.add('string-change')
  if (/和弦/.test(labels) && /和弦/.test(measures)) recovered.add('chord')
  return TECHNIQUES.filter((technique) => recovered.has(technique.id)).map(({ id }) => id)
}

function toCacheRecord(row: ServerScore, overrides: Partial<ScoreCacheRecord> = {}): ScoreCacheRecord {
  const normalized = normalizeServerDraft(row)
  const detectedTechniqueIds = techniqueIdsFromServerDraft(row.draft, normalized.draft, row.techniqueCandidates)
  let verifiableTechniqueIds: TechniqueId[] = []
  try { if (isRecord(normalized.draft) && Array.isArray(normalized.draft.events)) verifiableTechniqueIds = inferVideoVerifiableTechniques(normalized.draft as unknown as ScoreDraft) } catch { /* malformed server events remain a readable empty draft */ }
  return {
    id: `server:${row.id}`,
    serverId: row.id,
    title: row.title,
    scoreKey: row.scoreKey,
    sourceFileName: row.sourcePath ?? '',
    sourceKind: row.sourceKind ?? null,
    pageCount: row.pageCount ?? null,
    createdAt: row.createdAt,
    ...(normalized.draft !== undefined ? { draft: normalized.draft } : {}),
    ...(normalized.recognition !== undefined ? { recognition: normalized.recognition } : {}),
    detectedTechniqueIds,
    verifiableTechniqueIds,
    ...overrides,
  }
}

/** 按 scoreKey 把 serverId 回填进本地缓存(current 与历史归档同 scoreKey 一起回填)。 */
async function linkLocalScoresByKey(scoreKey: string, serverId: string, username: string): Promise<void> {
  const records = await getAllRecords<ScoreCacheRecord>('scores').catch(() => [] as ScoreCacheRecord[])
  if (getSessionUser()?.username !== username) return
  for (const record of records) {
    if (record.scoreKey === scoreKey && !record.serverId) {
      await putRecord('scores', { ...record, serverId }).catch(() => undefined)
    }
  }
}

/**
 * 新谱保存到本机后同步上云:直发成功把服务端 id 回写本地缓存;
 * 断网/失败落 syncOutbox(同一幂等键,恢复后自动补传),本地流程不受影响。
 */
export async function pushNewScore(score: ScoreCacheRecord): Promise<void> {
  const username = getSessionUser()?.username
  if (!username || !score.scoreKey) return
  try {
    await syncOrEnqueue(
      {
        path: '/scores',
        method: 'POST',
        body: {
          title: score.title,
          scoreKey: score.scoreKey,
          sourcePath: score.sourceFileName,
          ...(score.sourceKind !== undefined ? { sourceKind: score.sourceKind } : {}),
          ...(score.pageCount !== undefined ? { pageCount: score.pageCount } : {}),
          draft: score.draft ?? null,
          makeCurrent: true,
        },
      },
      {
        onSent: async (response) => {
          const serverId = (response as { score?: { id?: unknown } } | null)?.score?.id
          if (typeof serverId !== 'string' || !serverId) return
          if (getSessionUser()?.username !== username) return
          await linkLocalScoresByKey(score.scoreKey ?? '', serverId, username)
        },
      },
    )
  } catch {
    // 本地缓存已写,同步失败由 outbox/下次 reconcile 兜底
  }
}

/** 切换当前曲谱:只移动服务端 isCurrent 指针(谱面内容不动)。未上云的谱跳过服务端调用。 */
export async function pushSelectScore(score: ScoreCacheRecord): Promise<void> {
  const username = getSessionUser()?.username
  if (!username || !score.serverId) return
  try {
    await syncOrEnqueue({ path: `/scores/${score.serverId}/select`, method: 'POST', body: {} })
  } catch { /* 排队/失败由 outbox 兜底 */ }
}

/** 删除(软删除):本地缓存删除后调用;未上云的谱无需通知服务端。 */
export async function pushDeleteScore(score: ScoreCacheRecord): Promise<void> {
  const username = getSessionUser()?.username
  if (!username || !score.serverId) return
  try {
    await syncOrEnqueue({ path: `/scores/${score.serverId}`, method: 'DELETE', body: {} })
  } catch { /* 排队/失败由 outbox 兜底 */ }
}

/**
 * P3:校对确认后回写标题与草稿(PATCH /scores/:id,服务端版本 +1)。
 * 只 PATCH 该谱自己的行——新谱永远新建,校对绝不覆盖别的谱;断网落 outbox 补传。
 * onSent 时服务端已确认:调用方可拿响应里的新版本号回写本地缓存。
 */
export async function pushPatchScore(
  score: ScoreCacheRecord,
  patch: { title?: string; draft?: unknown },
  deps: { onSent?: (updated: ServerScore) => void | Promise<unknown> } = {},
): Promise<'sent' | 'queued' | 'skipped'> {
  const username = getSessionUser()?.username
  if (!username || !score.serverId) return 'skipped'
  try {
    return await syncOrEnqueue(
      { path: `/scores/${score.serverId}`, method: 'PATCH', body: patch },
      {
        onSent: async (response) => {
          const updated = (response as { score?: ServerScore } | null)?.score
          if (!updated || getSessionUser()?.username !== username) return
          await deps.onSent?.(updated)
        },
      },
    )
  } catch {
    return 'queued' // 入队后同步链路异常:记录保留在 outbox,恢复后补传
  }
}

export type ScoreReconcileResult = {
  /** 服务端有而本地没有的曲谱(占位缓存,选中时再拉谱面)。 */
  serverOnly: ScoreCacheRecord[]
  /** 服务端当前曲谱(isCurrent),供调用方决定是否采纳为本地当前谱。 */
  serverCurrent: ScoreCacheRecord | null
}

/**
 * 启动/进入练习页时与服务端对齐曲谱库:
 * 1) 按 scoreKey 给本地已上云谱回填 serverId(迁移上传的谱由此获得链接);
 * 2) 发现服务端独有的谱(换设备场景),以占位形式交给调用方展示;
 * 3) 报告服务端当前谱。服务端不可达(断网/4xx)返回 null,调用方保持纯本地行为。
 */
export async function reconcileScoreLinks(deps: { fetchImpl?: typeof fetch } = {}): Promise<ScoreReconcileResult | null> {
  const username = getSessionUser()?.username
  if (!username) return null
  let serverScores: ServerScore[]
  try {
    serverScores = await listScores(deps)
  } catch {
    return null
  }
  if (getSessionUser()?.username !== username) return null
  const local = await getAllRecords<ScoreCacheRecord>('scores').catch(() => [] as ScoreCacheRecord[])
  if (getSessionUser()?.username !== username) return null

  const byKey = new Map(serverScores.map((row) => [row.scoreKey, row]))
  const linkedServerIds = new Set(local.map((record) => record.serverId).filter((id): id is string => Boolean(id)))
  const localKeys = new Set(local.map((record) => record.scoreKey).filter((key): key is string => Boolean(key)))
  for (const record of local) {
    if (record.serverId || !record.scoreKey) continue
    const match = byKey.get(record.scoreKey)
    if (match) {
      linkedServerIds.add(match.id)
      await putRecord('scores', { ...record, serverId: match.id }).catch(() => undefined)
    }
  }
  const serverOnly = serverScores
    .filter((row) => !linkedServerIds.has(row.id) && !localKeys.has(row.scoreKey))
    .map((row) => toCacheRecord(row, { serverOnly: true }))
  const currentRow = serverScores.find((row) => row.isCurrent)
  return { serverOnly, serverCurrent: currentRow ? toCacheRecord(currentRow) : null }
}

/** 拉回服务端曲谱的完整谱面(draft),转为本地缓存记录;失败/账号已切换返回 null。 */
export async function hydrateServerScore(serverId: string, deps: { fetchImpl?: typeof fetch } = {}): Promise<ScoreCacheRecord | null> {
  const username = getSessionUser()?.username
  if (!username) return null
  try {
    const row = await getScore(serverId, deps)
    if (getSessionUser()?.username !== username) return null
    // Keep the normalized V2 draft/recognition snapshot produced by toCacheRecord;
    // passing row.draft here would reintroduce the legacy P3 summary shape.
    return toCacheRecord(row)
  } catch {
    return null
  }
}

/** Fill missing local technique metadata from the authoritative server draft. */
export async function enrichCurrentScoreTechniques<T extends ScoreCacheRecord>(score: T): Promise<T> {
  if (score.detectedTechniqueIds?.length || !score.serverId) return score
  /* The current row may already carry the server recognition snapshot even
     when older clients omitted detectedTechniqueIds from their local cache. */
  const localIds = techniqueIdsFromServerDraft(score.recognition, score.draft)
  if (localIds.length) return { ...score, detectedTechniqueIds: localIds } as T
  const hydrated = await hydrateServerScore(score.serverId)
  if (!hydrated) return score
  return {
    ...score,
    draft: hydrated.draft ?? score.draft,
    ...(hydrated.recognition !== undefined ? { recognition: hydrated.recognition } : {}),
    detectedTechniqueIds: hydrated.detectedTechniqueIds,
    verifiableTechniqueIds: hydrated.verifiableTechniqueIds,
    sourceKind: hydrated.sourceKind ?? score.sourceKind,
    pageCount: hydrated.pageCount ?? score.pageCount,
  } as T
}
