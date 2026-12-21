/**
 * 测试用「内存版服务端」:按 server/routes-practice.mjs 与 routes-scores.mjs 的契约,
 * 用内存表模拟 /progress、/checkins、/practice-sessions、/point-ledger、/scores。
 * 配合 mockApiFetch 使用:
 *
 *   const server = createMockPracticeServer()
 *   mockApiFetch(server.handler)
 *
 * 未覆盖的路径返回 undefined,交回 mockAuth 内置路由(/me、/auth/* 等照常可用)。
 * 语义与真实服务端对齐:打卡事务化加 20 分 + 连续里程碑;曲谱新谱永不覆盖旧谱、
 * isCurrent 指针、软删除、删当前谱 409。
 * P4/P5 起追加:/practice-sessions 按用户时区跨午夜拆分(端口与 routes-practice.mjs 一致);
 * 打卡只创建宝箱资格(chests 内存表,不自动开箱),POST /chests/daily/open 出奖落库、
 * 重放返回同一结果、已拥有道具折 30 积分;POST /items/:id/purchase 同事务扣分+库存+
 * 生成任务占位行(经 state.assetTasks / completeAssetTask / failAssetTask 驱动轮询测试)。
 */

import { API_BASE } from '../lib/api/client'
import type { CharacterListResult } from '../lib/api/characters'
import type { DailyKnowledgeCardView } from '../lib/api/dailyKnowledgeCards'
import type { CollectionOverview } from '../lib/api/collection'
import type { PracticeActivitySnapshot, ServerPracticeCompletion } from '../lib/api/practice'
import { SHOP_ITEMS } from '../domain/progress'
import { POSTER_THEMES } from '../lib/poster/posterThemes'
import { SKILL_TREE_OPTIONS } from '../domain/skillChart'
import { appearanceSlotOf, normalizeAppearanceId } from '../domain/appearance'
import { slotForItem, STAGE_SLOT_Z_INDEX } from '../domain/stage'

export type MockScoreRow = {
  id: string
  title: string
  scoreKey: string
  sourcePath: string
  /** P3:原图来源类型(照片/PDF);旧谱为 null。 */
  sourceKind: 'image' | 'pdf' | null
  /** P3:PDF 页数;照片/旧谱为 null。 */
  pageCount: number | null
  draft: unknown
  version: number
  isCurrent: boolean
  createdAt: string
  updatedAt: string
  deletedAt: string | null
}

/** P3 媒体行:对齐 POST /media 契约(图片与 PDF 原图分别保存)。 */
export type MockMediaRow = {
  path: string
  kind: 'image' | 'pdf'
  bytes: number
  pageCount?: number
  mimeType: string
  fileName: string
  idempotencyKey: string | null
  createdAt: string
}

export type MockApiCall = {
  path: string
  method: string
  body: Record<string, unknown>
  idempotencyKey: string | null
}

type CheckinRow = { date: string; source: string; minutes: number; created_at: string }
type SessionRow = { id: string; seconds: number; source: string; date: string; scoreId: string | null; startedAt?: string; endedAt?: string }
type LedgerRow = { type: string; amount: number; referenceId: string }

/** 每日宝箱资格行(P5:打卡只创建资格,不自动开箱)。 */
export type MockChestRow = {
  date: string
  status: 'earned' | 'opened'
  reward: MockChestReward | null
  createdAt: string
  openedAt: string | null
}

export type MockChestReward = {
  kind: 'points' | 'item'
  tier?: string
  name: string
  amount?: number
  quantity?: number
  itemId?: string
  source?: string
  awardedAt?: string
}

/** 生成任务行(对齐 routes-world.mjs taskRow 的字段)。 */
export type MockAssetTask = {
  id: string
  worldId: string
  kind: string
  variant: string
  status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled'
  assetPath?: string
  retryCount: number
  errorCode?: string
  errorMessage?: string
  createdAt: string
  updatedAt: string
}

/** 展示台摆放行(对齐 routes-rewards.mjs handleStage 输出;主键 = slot,一槽一件)。 */
export type MockStagePlacement = {
  slot: string
  itemId: string
  generatedAssetId: string
  zIndex: number
  scale: number
  offsetX: number
  offsetY: number
}

/** P14 海报行(对齐 routes-poster.mjs posterRow 的字段)。 */
export type MockPosterRow = {
  id: string
  theme: string
  title: string
  comment: string
  specialRequest: string | null
  status: 'generated' | 'failed'
  assetPath: string | null
  mimeType?: string | null
  width?: number | null
  height?: number | null
  promptHash: string
  modelVersion: string | null
  errorMessage: string | null
  createdAt: string
}

/** 道具已拥有时的宝箱积分补偿(与 routes-rewards.mjs 一致)。 */
export const MOCK_CHEST_DUPLICATE_POINTS = 30

const MILESTONE_POINTS: Record<number, number> = { 3: 10, 7: 30, 14: 60, 30: 120 }

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function nowIso() {
  return new Date().toISOString()
}

function dayAdd(date: string, delta: number) {
  const base = new Date(`${date}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + delta)
  return base.toISOString().slice(0, 10)
}

function streakEndingAt(dates: Set<string>, endDate: string) {
  let streak = 0
  let cursor = endDate
  while (dates.has(cursor)) {
    streak += 1
    cursor = dayAdd(cursor, -1)
  }
  return streak
}

/* ── 时区日期边界(端口自 server/routes-practice.mjs,供跨午夜拆分) ── */

function tzParts(tz: string, utcMs: number) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(utcMs))
  const get = (type: string) => parts.find((part) => part.type === type)?.value ?? ''
  return { year: get('year'), month: get('month'), day: get('day'), hour: get('hour'), minute: get('minute'), second: get('second') }
}

export function localDateInZone(tz: string, utcMs: number): string {
  const parts = tzParts(tz, utcMs)
  return `${parts.year}-${parts.month}-${parts.day}`
}

function tzOffsetMs(tz: string, utcMs: number): number {
  const parts = tzParts(tz, utcMs)
  const wall = Date.UTC(
    Number(parts.year), Number(parts.month) - 1, Number(parts.day),
    Number(parts.hour), Number(parts.minute), Number(parts.second),
  )
  return wall - Math.floor(utcMs / 1000) * 1000
}

function nextLocalMidnightMs(tz: string, utcMs: number): number {
  const [year, month, day] = localDateInZone(tz, utcMs).split('-').map(Number)
  const wallMidnight = Date.UTC(year, month - 1, day + 1)
  let guess = wallMidnight - tzOffsetMs(tz, utcMs)
  for (let index = 0; index < 3; index += 1) {
    const refined = wallMidnight - tzOffsetMs(tz, guess)
    if (refined === guess) break
    guess = refined
  }
  return guess
}

function isValidTimezone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** 与服务端一致的跨午夜拆分:每段带自己的 startedAt/endedAt/seconds/date,秒数分摊总和恒等。 */
export function splitSessionByLocalDate(tz: string, startedMs: number, endedMs: number) {
  const segments: Array<{ startedAt: string; endedAt: string; seconds: number; date: string }> = []
  let cursor = startedMs
  let accounted = 0
  while (cursor < endedMs) {
    const boundary = Math.min(nextLocalMidnightMs(tz, cursor), endedMs)
    if (boundary <= cursor) throw new Error('时区日期边界计算异常')
    const seconds = Math.round((boundary - startedMs) / 1000) - accounted
    accounted += seconds
    segments.push({
      startedAt: new Date(cursor).toISOString(),
      endedAt: new Date(boundary).toISOString(),
      seconds,
      date: localDateInZone(tz, cursor),
    })
    cursor = boundary
  }
  return segments
}

export type MockPracticeServerOptions = {
  /** 注入宝箱出奖(默认固定 15 积分档,测试道具档/折积分时注入);参数为已拥有道具 id。 */
  rollChest?: (ownedItemIds: string[]) => MockChestReward
  /** 用户时区(缺省 Asia/Shanghai),影响 /progress 与跨午夜拆分。 */
  timezone?: string
  /** P3:注入识谱结果(默认返回固定草稿);返回的对象会成为 score.draft。 */
  recognizeDraft?: (row: MockScoreRow) => unknown
  /** P3:true 时 POST /scores/:id/recognize 返回 503(Kimi 不可用)。 */
  recognizeUnavailable?: boolean
  /** P14:true 时 POST /posters/generate 返回 502(Kimi 不可用,落 failed 海报行)。 */
  posterUnavailable?: boolean
  /** 测试钩子:true 时独立道具(贴纸/摆件)购买也建生成任务,用于驱动客户端轮询/重试机制测试;
     生产服务端 2026-10-03 起不再为独立道具建任务(官方素材直登)。 */
  queueStandaloneAssetTasks?: boolean
}

export function createMockPracticeServer(options: MockPracticeServerOptions = {}) {
  const timezone = options.timezone ?? 'Asia/Shanghai'
  const checkins = new Map<string, CheckinRow>()
  const sessions: SessionRow[] = []
  const completions = new Map<string, ServerPracticeCompletion>()
  const completionOwners = new Map<string, string | null>()
  const completionRefs = new Map<string, string>()
  const checkinCompletions = new Map<string, string>()
  const ledger: LedgerRow[] = []
  const scores = new Map<string, MockScoreRow>()
  const media = new Map<string, MockMediaRow>()
  const chests = new Map<string, MockChestRow>()
  const inventory = new Set<string>()
  const assetTasks = new Map<string, MockAssetTask>()
  const stage = new Map<string, MockStagePlacement>()
  /* §一 外观状态(皮肤/边框/徽章):key=slot */
  const appearance = new Map<string, { slot: string; itemId: string; characterId: string | null; characterVersion: string | null }>()
  const posters = new Map<string, MockPosterRow>()
  const posterIdempotent = new Map<string, { status: number; body: unknown }>()
  const calls: MockApiCall[] = []

  const totalPoints = () => ledger.reduce((sum, entry) => sum + entry.amount, 0)
  const liveScores = () => [...scores.values()].filter((row) => row.deletedAt === null)
  const todayInZone = () => localDateInZone(timezone, Date.now())
  const ledgerHas = (type: string, referenceId: string) => ledger.some((entry) => entry.type === type && entry.referenceId === referenceId)

  /** 默认出奖:固定 15 积分档(道具档/折积分场景用 options.rollChest 注入)。 */
  const defaultRollChest = (): MockChestReward => ({ kind: 'points', tier: 'points-small', name: '星星积分', amount: 15, quantity: 15 })

  const handleGetDailyChest = () => {
    const today = todayInZone()
    const todayRow = chests.get(today) ?? null
    const pendingRow = [...chests.values()].filter((row) => row.status === 'earned').sort((a, b) => b.date.localeCompare(a.date))[0] ?? null
    return json({
      date: today,
      today: todayRow ? chestView(todayRow) : null,
      pending: pendingRow ? chestView(pendingRow) : null,
    })
  }

  const handleOpenDailyChest = (body: Record<string, unknown>) => {
    const date = body.date !== undefined ? String(body.date) : todayInZone()
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: '日期格式应为 YYYY-MM-DD' }, 400)
    const entitlement = chests.get(date)
    if (!entitlement) return json({ error: '这一天还没有宝箱，先完成打卡吧' }, 409)
    if (entitlement.status === 'opened') {
      // 重复打开:返回已保存的同一奖励,不重新随机
      return json({ alreadyOpened: true, date, reward: entitlement.reward, openedAt: entitlement.openedAt })
    }
    const openedAt = nowIso()
    let reward = (options.rollChest ?? defaultRollChest)([...inventory])
    if (reward.kind === 'item' && reward.itemId) {
      if (inventory.has(reward.itemId)) {
        // 已拥有:转换为积分补偿,不产生重复道具
        reward = { kind: 'points', tier: `${reward.tier ?? 'item'}-duplicate`, name: '星星积分', amount: MOCK_CHEST_DUPLICATE_POINTS, quantity: MOCK_CHEST_DUPLICATE_POINTS }
      } else {
        inventory.add(reward.itemId)
      }
    }
    // 流水 'chest:<date>' 防重:重复开启(含换幂等键)不重复入账
    if (!ledgerHas('chest', `chest:${date}`)) {
      ledger.push({ type: 'chest', amount: reward.kind === 'points' ? reward.amount ?? 0 : 0, referenceId: `chest:${date}` })
    }
    const stored: MockChestReward = { ...reward, source: '每日宝箱', awardedAt: openedAt }
    chests.set(date, { ...entitlement, status: 'opened', reward: stored, openedAt })
    return json({ date, reward: stored, openedAt, points: totalPoints() }, 201)
  }

  const handlePurchase = (path: string) => {
    const match = new RegExp(`^${API_BASE}/items/([^/]+)/purchase$`).exec(path)
    if (!match) return undefined
    const item = SHOP_ITEMS.find((entry) => entry.id === match[1])
    if (!item) return json({ error: '没有这件道具' }, 404)
    if (inventory.has(item.id)) {
      return json({ alreadyOwned: true, item: { id: item.id, name: item.name }, points: totalPoints() })
    }
    const points = totalPoints()
    if (points < item.price) return json({ error: `积分不足，还差 ${item.price - points} 积分`, points }, 409)
    const now = nowIso()
    ledger.push({ type: 'purchase', amount: -item.price, referenceId: `purchase:${item.id}:${crypto.randomUUID()}` })
    inventory.add(item.id)
    // 专属素材生成任务占位行(与 routes-rewards.mjs queueEquipmentAsset 对齐:kind='equipment', variant=itemId);
    // 2026-10-03 口径:独立道具(贴纸/摆件)官方素材即舞台素材,不建任务
    const contact = slotForItem(item.id) === 'head' || slotForItem(item.id) === 'hand' ? 'body' : 'standalone'
    if (contact === 'body' || options.queueStandaloneAssetTasks) {
      const task: MockAssetTask = {
        id: crypto.randomUUID(), worldId: 'default', kind: 'equipment', variant: item.id,
        status: 'queued', retryCount: 0, createdAt: now, updatedAt: now,
      }
      assetTasks.set(task.id, task)
      return json({
        item: { id: item.id, name: item.name, price: item.price },
        points: totalPoints(),
        asset: { id: task.id, status: task.status, kind: 'equipment', variant: item.id },
      }, 201)
    }
    return json({
      item: { id: item.id, name: item.name, price: item.price },
      points: totalPoints(),
      asset: null,
    }, 201)
  }

  const handleAssetTasks = (path: string, method: string) => {
    if (path === `${API_BASE}/world/assets/tasks` && method === 'GET') {
      return json({ tasks: [...assetTasks.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) })
    }
    const retry = new RegExp(`^${API_BASE}/world/assets/tasks/([^/]+)/retry$`).exec(path)
    if (retry && method === 'POST') {
      const task = assetTasks.get(retry[1])
      if (!task) return json({ error: '任务不存在' }, 404)
      const next: MockAssetTask = { ...task, status: 'queued', retryCount: task.retryCount + 1, errorCode: undefined, errorMessage: undefined, updatedAt: nowIso() }
      assetTasks.set(next.id, next)
      return json({ task: next })
    }
    return undefined
  }

  /* ── P14 海报(对齐 routes-poster.mjs):POST /posters/generate 同步生成 + GET /posters 列表 ── */

  /** 与服务端一致的输入上限与校验文案。 */
  const POSTER_INPUT_LIMITS: Record<string, number> = { theme: 60, title: 60, comment: 500, specialRequest: 300 }
  /** 版权泛化模拟(服务端 PROTECTED_IP_NAMES 的常用子集;真正的全量泛化由服务端测试兜底)。 */
  const MOCK_PROTECTED_NAMES = ['小马宝莉', '冰雪奇缘', '艾莎', '小黄人', '汪汪队', '小猪佩奇', '佩奇', '奥特曼', '皮卡丘', '哆啦A梦', '凯蒂猫']
  const scrubMockPosterText = (value: string): { text: string; hit: boolean } => {
    let text = value
    for (const name of MOCK_PROTECTED_NAMES) text = text.split(name).join('')
    text = text.replace(/\s{2,}/g, ' ').trim()
    return { text, hit: text !== value.trim() }
  }

  const posterView = (row: MockPosterRow) => ({
    id: row.id,
    theme: row.theme,
    title: row.title,
    comment: row.comment,
    ...(row.specialRequest !== null ? { specialRequest: row.specialRequest } : {}),
    status: row.status,
    ...(row.assetPath !== null ? { assetPath: row.assetPath } : {}),
    ...(row.mimeType ? { mimeType: row.mimeType } : {}),
    ...(Number.isInteger(row.width) ? { width: row.width } : {}),
    ...(Number.isInteger(row.height) ? { height: row.height } : {}),
    promptHash: row.promptHash,
    ...(row.modelVersion !== null ? { modelVersion: row.modelVersion } : {}),
    ...(row.errorMessage !== null ? { errorMessage: row.errorMessage } : {}),
    createdAt: row.createdAt,
  })

  const handleGeneratePoster = (body: Record<string, unknown>, idempotencyKey: string | null) => {
    // 400 不进幂等记录:修正参数后可用同键重试(与服务端一致)
    for (const field of ['theme', 'title', 'comment']) {
      if (typeof body[field] !== 'string' || !String(body[field]).trim()) return json({ error: `缺少 ${field}` }, 400)
      if (String(body[field]).length > POSTER_INPUT_LIMITS[field]) return json({ error: `${field} 过长(上限 ${POSTER_INPUT_LIMITS[field]} 字符)` }, 400)
    }
    if (body.specialRequest !== undefined && body.specialRequest !== null) {
      if (typeof body.specialRequest !== 'string') return json({ error: 'specialRequest 必须是字符串' }, 400)
      if (body.specialRequest.length > POSTER_INPUT_LIMITS.specialRequest) return json({ error: `specialRequest 过长(上限 ${POSTER_INPUT_LIMITS.specialRequest} 字符)` }, 400)
    }
    if (idempotencyKey && posterIdempotent.has(idempotencyKey)) {
      const stored = posterIdempotent.get(idempotencyKey)!
      return json(stored.body, stored.status)
    }
    // 版权泛化:剔除受保护角色名,sanitized 标记让前端知道做了泛化
    const scrubbed = {
      theme: scrubMockPosterText(String(body.theme)),
      title: scrubMockPosterText(String(body.title)),
      comment: scrubMockPosterText(String(body.comment)),
      special: typeof body.specialRequest === 'string' ? scrubMockPosterText(body.specialRequest) : { text: '', hit: false },
    }
    const sanitized = scrubbed.theme.hit || scrubbed.title.hit || scrubbed.comment.hit || scrubbed.special.hit
    const id = crypto.randomUUID()
    const unavailable = options.posterUnavailable === true
    const row: MockPosterRow = {
      id,
      theme: scrubbed.theme.text || 'free',
      title: scrubbed.title.text || '无题',
      comment: scrubbed.comment.text,
      specialRequest: scrubbed.special.text || null,
      status: unavailable ? 'failed' : 'generated',
      assetPath: unavailable ? null : `posters/mock-user/${id}.jpg`,
      mimeType: unavailable ? null : 'image/jpeg',
      width: unavailable ? null : 1536,
      height: unavailable ? null : 1024,
      promptHash: crypto.randomUUID().replace(/-/g, ''),
      modelVersion: unavailable ? null : 'kimi-mock',
      errorMessage: unavailable ? 'KIMI_UNAVAILABLE: Kimi 未配置或暂时不可用' : null,
      createdAt: nowIso(),
    }
    posters.set(id, row)
    const result = unavailable
      ? { status: 502, body: { error: '海报生成失败，请稍后重试', code: 'KIMI_UNAVAILABLE', poster: posterView(row), sanitized } }
      : { status: 201, body: { poster: posterView(row), sanitized } }
    if (idempotencyKey) posterIdempotent.set(idempotencyKey, result)
    return json(result.body, result.status)
  }

  const handleListPosters = () => json({
    posters: [...posters.values()].sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id)).map(posterView),
  })

  /** 种一行海报(历史列表/重新下载测试)。 */
  const seedPoster = (input: Partial<MockPosterRow> = {}) => {
    const id = input.id ?? crypto.randomUUID()
    const row: MockPosterRow = {
      id,
      theme: input.theme ?? 'rainbow-pony',
      title: input.title ?? '今日吉他练习',
      comment: input.comment ?? '认真练了一会儿吉他，继续加油！',
      specialRequest: input.specialRequest ?? null,
      status: input.status ?? 'generated',
      assetPath: input.assetPath === undefined ? `posters/mock-user/${id}.svg` : input.assetPath,
      mimeType: input.mimeType === undefined ? 'image/svg+xml' : input.mimeType,
      width: input.width === undefined ? 1536 : input.width,
      height: input.height === undefined ? 1024 : input.height,
      promptHash: input.promptHash ?? crypto.randomUUID().replace(/-/g, ''),
      modelVersion: input.modelVersion === undefined ? 'kimi-mock' : input.modelVersion,
      errorMessage: input.errorMessage ?? null,
      createdAt: input.createdAt ?? nowIso(),
    }
    posters.set(id, row)
    return row
  }

  /* ── P2b 展示台装备(对齐 routes-rewards.mjs handleEquip/handleUnequip/handleStage) ── */

  const handleEquip = (path: string, body: Record<string, unknown>) => {
    const match = new RegExp(`^${API_BASE}/items/([^/]+)/equip$`).exec(path)
    if (!match) return undefined
    const itemId = match[1]
    /* 2026-10-03 §一:外观道具(贴纸→皮肤/头像框→边框)走 appearance 状态,每槽一件 */
    const appearanceSlot = appearanceSlotOf(itemId)
    if (appearanceSlot) {
      if (!inventory.has(itemId)) return json({ error: '还没有拥有这件装扮' }, 409)
      appearance.set(appearanceSlot, {
        slot: appearanceSlot, itemId: normalizeAppearanceId(itemId),
        characterId: (body.characterId as string) ?? null,
        characterVersion: (body.characterVersion as string) ?? null,
      })
      return json({ placement: { slot: appearanceSlot, itemId: normalizeAppearanceId(itemId) } })
    }
    const slot = slotForItem(itemId)
    if (!slot) return json({ error: '这件道具不能装备到展示台' }, 400)
    if (!inventory.has(itemId)) return json({ error: '还没有拥有这件道具' }, 409)
    // 主键 (user, slot):同槽位新装备替换旧装备,一槽一件
    const placement: MockStagePlacement = {
      slot, itemId, generatedAssetId: String(body.generatedAssetId ?? ''),
      zIndex: STAGE_SLOT_Z_INDEX[slot], scale: 1, offsetX: 0, offsetY: 0,
    }
    stage.set(slot, placement)
    return json({ placement: { slot, itemId, zIndex: STAGE_SLOT_Z_INDEX[slot] } })
  }

  const handleUnequip = (path: string) => {
    const match = new RegExp(`^${API_BASE}/items/([^/]+)/unequip$`).exec(path)
    if (!match) return undefined
    const itemId = match[1]
    const appearanceSlot = appearanceSlotOf(itemId)
    if (appearanceSlot) {
      appearance.delete(appearanceSlot)
      return json({ ok: true })
    }
    const slot = slotForItem(itemId)
    if (!slot) return json({ error: '这件道具不在展示台上' }, 400)
    if (stage.get(slot)?.itemId === itemId) stage.delete(slot)
    return json({ ok: true })
  }

  /** 种一条打卡(含与真实服务端一致的 20 分流水)。 */
  const seedCheckin = (date: string, source = 'timer', minutes = 30) => {
    checkins.set(date, { date, source, minutes, created_at: nowIso() })
    ledger.push({ type: 'checkin', amount: 20, referenceId: `checkin:${date}` })
    if (!chests.has(date)) chests.set(date, { date, status: 'earned', reward: null, createdAt: nowIso(), openedAt: null })
  }
  /** 种额外积分(如宝箱/购买留下的流水)。 */
  const seedPoints = (amount: number, type = 'bonus') => {
    ledger.push({ type, amount, referenceId: `seed:${type}:${ledger.length}` })
  }
  /** 种一件已拥有道具(购买/宝箱道具档的已拥有场景)。 */
  const seedInventory = (itemId: string) => {
    inventory.add(itemId)
  }
  /** 种一行曲谱(默认带一个空事件谱面草稿)。 */
  const seedScore = (input: { title: string; scoreKey: string; isCurrent?: boolean; draft?: unknown; id?: string; sourceKind?: 'image' | 'pdf' | null; pageCount?: number | null; sourcePath?: string }) => {
    const id = input.id ?? crypto.randomUUID()
    const row: MockScoreRow = {
      id,
      title: input.title,
      scoreKey: input.scoreKey,
      sourcePath: input.sourcePath ?? `${input.title}.png`,
      sourceKind: input.sourceKind === undefined ? 'image' : input.sourceKind,
      pageCount: input.pageCount ?? null,
      draft: input.draft ?? { schemaVersion: 2, title: input.title, tuning: 'standard', notation: 'tab', events: [], provenance: { providerId: 'test', inputHash: `test:${input.scoreKey}` }, warnings: [] },
      version: 1,
      isCurrent: input.isCurrent === true,
      createdAt: nowIso(),
      updatedAt: nowIso(),
      deletedAt: null,
    }
    if (row.isCurrent) for (const other of scores.values()) other.isCurrent = false
    scores.set(id, row)
    return row
  }

  const publicScore = (row: MockScoreRow, withDraft = false) => ({
    id: row.id,
    title: row.title,
    scoreKey: row.scoreKey,
    sourcePath: row.sourcePath,
    sourceKind: row.sourceKind,
    pageCount: row.pageCount,
    version: row.version,
    isCurrent: row.isCurrent,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    techniqueCandidates: skillTechniquesFromDraft(row.draft),
    ...(withDraft ? { draft: row.draft } : {}),
  })

  const handleProgress = () => {
    const dates = new Set([...checkins.keys()])
    const today = todayInZone()
    const anchor = dates.has(today) ? today : dayAdd(today, -1)
    const streak = dates.has(anchor) ? streakEndingAt(dates, anchor) : 0
    const weekStart = dayAdd(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7))
    const todaySeconds = sessions.filter((row) => row.date === today).reduce((sum, row) => sum + row.seconds, 0)
    return json({
      points: totalPoints(),
      streak,
      totalSeconds: sessions.reduce((sum, row) => sum + row.seconds, 0),
      todaySeconds,
      weekSeconds: sessions.filter((row) => row.date >= weekStart).reduce((sum, row) => sum + row.seconds, 0),
      timezone,
      today,
      checkinDates: [...dates].sort(),
    })
  }

  const chestView = (row: MockChestRow) => ({
    date: row.date,
    status: row.status,
    reward: row.reward,
    createdAt: row.createdAt,
    openedAt: row.openedAt,
  })

  const settleCheckin = (date: string, source: string, minutes: number) => {
    if (checkins.has(date)) {
      const chest = chests.get(date) ?? null
      return { status: 200, body: { alreadyCheckedIn: true, awarded: [], points: totalPoints(), chest: chest ? { date, status: chest.status } : null } }
    }
    checkins.set(date, { date, source, minutes, created_at: nowIso() })
    const awarded: LedgerRow[] = []
    const daily: LedgerRow = { type: 'checkin', amount: 20, referenceId: `checkin:${date}` }
    ledger.push(daily)
    awarded.push(daily)
    const streak = streakEndingAt(new Set(checkins.keys()), date)
    const bonus = MILESTONE_POINTS[streak]
    if (bonus) {
      const milestone: LedgerRow = { type: 'milestone', amount: bonus, referenceId: `milestone:${streak}:${date}` }
      ledger.push(milestone)
      awarded.push(milestone)
    }
    // P4/P5:打卡只创建宝箱资格(status='earned'),不自动开箱;重复打卡不重复创建
    if (!chests.has(date)) chests.set(date, { date, status: 'earned', reward: null, createdAt: nowIso(), openedAt: null })
    return { status: 201, body: { checkin: { date, source, minutes }, streak, awarded, points: totalPoints(), chest: { date, status: 'earned' } } }
  }

  const completionRefKey = (reference: string) => JSON.stringify([currentMockUsername(), reference])
  const handleCreateCheckin = (body: Record<string, unknown>) => {
    const source = String(body.source ?? 'timer')
    const minutes = Math.max(0, Math.trunc(Number(body.minutes) || 0))
    if (body.contractVersion === 2) {
      if (typeof body.completionId !== 'string' || !body.completionId || body.date !== undefined || body.rewardDate !== undefined || body.cardDate !== undefined) {
        return json({ error: 'v2需要完成引用，日期由服务端冻结', code: 'PRACTICE_CONTRACT_INVALID' }, 400)
      }
      const canonicalId = completionRefs.get(completionRefKey(body.completionId))
      const completion = canonicalId ? completions.get(canonicalId) : undefined
      if (!completion) return json({ error: '练习完成记录待同步', code: 'PRACTICE_COMPLETION_PENDING', retryable: true }, 409)
      const date = completion.rewardDate!
      if (date > localDateInZone(completion.rewardTimezone!, Date.now())) return json({ error: '奖励日期尚未到达', code: 'REWARD_DATE_NOT_OPEN', retryable: true }, 409)
      const associationKey = completionRefKey(completion.canonicalCompletionId)
      const associated = !checkinCompletions.has(associationKey)
      const result = settleCheckin(date, source, minutes)
      checkinCompletions.set(associationKey, date)
      const row = checkins.get(date)!
      return json({ ...result.body, ...completion, eventId: body.completionId,
        checkin: { date, source: row.source, minutes: row.minutes }, associated, alreadyLinked: !associated,
        dailyKnowledgeCardQualification: { status: 'pending', date: completion.cardDate, code: 'DAILY_CARD_GENERATION_NOT_OPEN' },
      }, result.status)
    }
    const date = String(body.date ?? '')
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return json({ error: '日期格式应为 YYYY-MM-DD' }, 400)
    const result = settleCheckin(date, source, minutes)
    return json(result.body, result.status)
  }

  const handleCreateSession = (body: Record<string, unknown>, idempotencyKey: string | null) => {
    // 与 routes-practice.parseSessionTiming 完全同形:两端齐全校验 ±2s 容差;
    // 只给一端/都不给(旧客户端)用 seconds 反推;随后统一按用户时区跨午夜拆分。
    const hasStart = body.startedAt !== undefined
    const hasEnd = body.endedAt !== undefined
    const hasSeconds = body.seconds !== undefined
    const startedMs = hasStart ? Date.parse(String(body.startedAt)) : Number.NaN
    const endedMs = hasEnd ? Date.parse(String(body.endedAt)) : Number.NaN
    if (hasStart && Number.isNaN(startedMs)) return json({ error: '开始时间不是合法的时间戳' }, 400)
    if (hasEnd && Number.isNaN(endedMs)) return json({ error: '结束时间不是合法的时间戳' }, 400)
    const secondsInput = hasSeconds ? Math.trunc(Number(body.seconds)) : Number.NaN
    if (hasSeconds && (!Number.isFinite(secondsInput) || secondsInput < 1 || secondsInput > 86_400)) {
      return json({ error: '练习秒数不合法' }, 400)
    }
    if (body.timezone !== undefined && !isValidTimezone(String(body.timezone).trim())) {
      return json({ error: '时区不是合法的 IANA 名称' }, 400)
    }
    const tz = typeof body.timezone === 'string' && body.timezone.trim() ? body.timezone.trim() : timezone
    const source = String(body.source ?? 'timer')
    const scoreId = body.scoreId ? String(body.scoreId) : null

    let timing: { startedMs: number; endedMs: number; seconds: number }
    if (hasStart && hasEnd) {
      if (startedMs >= endedMs) return json({ error: '开始时间必须早于结束时间' }, 400)
      const diffSeconds = Math.round((endedMs - startedMs) / 1000)
      if (diffSeconds < 1 || diffSeconds > 86_400) return json({ error: '练习秒数不合法' }, 400)
      if (hasSeconds && Math.abs(secondsInput - diffSeconds) > 2) return json({ error: '秒数与起止时间不符' }, 400)
      timing = { startedMs, endedMs, seconds: diffSeconds }
    } else if (!hasSeconds) {
      return json({ error: '缺少起止时间或练习秒数' }, 400)
    } else if (!hasStart && !hasEnd) {
      const end = Date.now()
      timing = { startedMs: end - secondsInput * 1000, endedMs: end, seconds: secondsInput }
    } else if (hasStart) {
      timing = { startedMs, endedMs: startedMs + secondsInput * 1000, seconds: secondsInput }
    } else {
      timing = { startedMs: endedMs - secondsInput * 1000, endedMs, seconds: secondsInput }
    }
    let activity: PracticeActivitySnapshot | undefined
    const references = [...new Set([body.completionId, idempotencyKey].filter((value): value is string => typeof value === 'string' && value.length > 0))]
    if (body.contractVersion === 2) {
      if (typeof body.completionId !== 'string' || !body.completionId || body.completionTimeSource !== 'original'
        || ![body.startedAt, body.endedAt].every(value => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value))
        || !Number.isInteger(body.seconds) || timing.seconds !== body.seconds
        || body.rewardDate !== undefined || body.rewardTimezone !== undefined || body.cardDate !== undefined) {
        return json({ error: 'v2需要原始起止、整数秒数和稳定完成引用', code: 'PRACTICE_CONTRACT_INVALID' }, 400)
      }
      const input = body.activity as PracticeActivitySnapshot | undefined
      if (input?.version !== 1 || !['complete', 'partial', 'unavailable'].includes(input.status) || !Array.isArray(input.segments) || input.segments.length > 2048) {
        return json({ error: '活动证据格式不正确', code: 'PRACTICE_ACTIVITY_INVALID' }, 400)
      }
      if (timing.endedMs > Date.now() || input.segments.some(segment => !segment || ![segment.startedAt, segment.endedAt]
        .every(value => typeof value === 'string' && /(?:Z|[+-]\d{2}:\d{2})$/.test(value)))) {
        return json({ error: '活动区间需明确时区且完成时刻不能在未来', code: 'PRACTICE_ACTIVITY_INVALID' }, 400)
      }
      const segments = input.segments.map(segment => ({ startedAt: segment.startedAt, endedAt: segment.endedAt }))
      const spans = segments.map(segment => [Date.parse(segment.startedAt), Date.parse(segment.endedAt)]).sort((a, b) => a[0] - b[0])
      if (spans.some(([start, end], index) => !Number.isFinite(start) || !Number.isFinite(end) || start >= end || end > timing.endedMs
        || end > Date.now() || (index > 0 && start < spans[index - 1][1]))) {
        return json({ error: '活动区间不合法', code: 'PRACTICE_ACTIVITY_INVALID' }, 400)
      }
      const activeMs = spans.reduce((sum, [start, end]) => sum + end - start, 0)
      if ((input.status === 'complete' && activeMs !== timing.seconds * 1000)
        || (input.status === 'partial' && activeMs > timing.seconds * 1000) || (input.status === 'unavailable' && spans.length > 0)) {
        return json({ error: '活动区间与秒数不符', code: 'PRACTICE_ACTIVITY_INVALID' }, 400)
      }
      activity = { version: 1, status: input.status, segments: spans.map(([start, end]) => ({ startedAt: new Date(start).toISOString(), endedAt: new Date(end).toISOString() })) }
      const prior = [...completions.values()].find(completion => completionOwners.get(completion.canonicalCompletionId) === currentMockUsername()
        && completion.startedAt === new Date(timing.startedMs).toISOString() && completion.completedAt === new Date(timing.endedMs).toISOString())
      if ((prior && (prior.seconds !== timing.seconds || JSON.stringify(prior.activity) !== JSON.stringify(activity)))
        || references.some(reference => { const bound = completionRefs.get(completionRefKey(reference)); return bound !== undefined && bound !== prior?.canonicalCompletionId })) {
        return json({ error: '完成引用或活动证据已冻结', code: 'PRACTICE_COMPLETION_CONTENT_CONFLICT' }, 409)
      }
      if (prior) {
        prior.refs = [...new Set([...prior.refs, ...references])]
        for (const reference of references) completionRefs.set(completionRefKey(reference), prior.canonicalCompletionId)
        return json({ ...prior, eventId: body.completionId, sessions: sessions.filter(row => prior.sessionIds.includes(row.id)), timezone: prior.timezone }, 201)
      }
    }
    const rows = splitSessionByLocalDate(tz, timing.startedMs, timing.endedMs).map((segment) => {
      const row: SessionRow = {
        id: crypto.randomUUID(), seconds: segment.seconds, source, date: segment.date, scoreId,
        startedAt: segment.startedAt, endedAt: segment.endedAt,
      }
      sessions.push(row)
      return { ...row }
    })
    // P9:真实服务端里练习会话与老师端读的是同一张表——学员已分配给老师(seedTeacherStudent)时,
    // 该学员的练习会话同步进老师可见的档案(总时长/今日/本周/完成证据都源于此)。
    const sessionUsername = currentMockUsername()
    const assignedStudent = sessionUsername ? teacherStudents.get(studentIdOf(sessionUsername)) : undefined
    if (assignedStudent) {
      for (const row of rows) {
        assignedStudent.sessions.push({
          id: row.id, scoreId: row.scoreId,
          startedAt: row.startedAt ?? nowIso(), endedAt: row.endedAt ?? nowIso(),
          seconds: row.seconds, source: row.source,
        })
      }
    }
    if (activity) {
      const id = crypto.randomUUID()
      const completion: ServerPracticeCompletion = { id, canonicalCompletionId: id, contractVersion: 2, refs: references,
        sessionIds: rows.map(row => row.id), startedAt: new Date(timing.startedMs).toISOString(), completedAt: new Date(timing.endedMs).toISOString(),
        endedAt: new Date(timing.endedMs).toISOString(), seconds: timing.seconds, source, timezone: tz,
        rewardTimezone: timezone, rewardDate: localDateInZone(timezone, timing.endedMs), cardTimezone: 'Asia/Shanghai',
        cardDate: localDateInZone('Asia/Shanghai', timing.endedMs), activity, activityStatus: activity.status, createdAt: nowIso() }
      completions.set(id, completion)
      completionOwners.set(id, currentMockUsername())
      for (const reference of references) completionRefs.set(completionRefKey(reference), id)
      return json({ ...completion, eventId: body.completionId, sessions: rows }, 201)
    }
    return json({ sessions: rows, timezone: tz }, 201)
  }

  const handleCreateScore = (body: Record<string, unknown>) => {
    const title = String(body.title ?? '').trim()
    const scoreKey = String(body.scoreKey ?? '').trim()
    if (!title) return json({ error: '曲谱需要标题' }, 400)
    if (!scoreKey) return json({ error: '缺少 scoreKey' }, 400)
    const sourceKind = body.sourceKind === undefined || body.sourceKind === null ? null : String(body.sourceKind)
    if (sourceKind !== null && sourceKind !== 'image' && sourceKind !== 'pdf') return json({ error: 'sourceKind 只支持 image 或 pdf' }, 400)
    const pageCount = body.pageCount === undefined || body.pageCount === null ? null : Number(body.pageCount)
    if (pageCount !== null && (!Number.isInteger(pageCount) || pageCount < 1)) return json({ error: 'pageCount 应为正整数' }, 400)
    const row = seedScore({
      title,
      scoreKey,
      draft: body.draft ?? null,
      sourceKind,
      pageCount,
    })
    row.sourcePath = String(body.sourcePath ?? '')
    if (body.makeCurrent === true || liveScores().length === 1) {
      for (const other of scores.values()) other.isCurrent = false
      row.isCurrent = true
    }
    return json({ score: publicScore(row) }, 201)
  }

  /** P3:POST /media——JSON {fileName, mimeType, base64};图片/PDF,≤10MB。 */
  const MEDIA_MIME_KIND: Record<string, 'image' | 'pdf'> = {
    'image/png': 'image',
    'image/jpeg': 'image',
    'image/webp': 'image',
    'application/pdf': 'pdf',
  }
  const MEDIA_MAX_BYTES = 10 * 1024 * 1024

  const handleCreateMedia = (body: Record<string, unknown>, idempotencyKey: string | null) => {
    const fileName = String(body.fileName ?? '').trim()
    const mimeType = String(body.mimeType ?? '')
    const base64 = String(body.base64 ?? '')
    if (!fileName) return json({ error: '缺少文件名' }, 400)
    const kind = MEDIA_MIME_KIND[mimeType]
    if (!kind) return json({ error: '仅支持 PNG/JPG/WEBP 图片或 PDF 文件' }, 400)
    if (!base64) return json({ error: '缺少文件内容' }, 400)
    const bytes = Math.floor(base64.length * 3 / 4) - (base64.endsWith('==') ? 2 : base64.endsWith('=') ? 1 : 0)
    if (bytes > MEDIA_MAX_BYTES) return json({ error: '文件超过 10MB 上限' }, 400)
    let pageCount: number | undefined
    if (kind === 'pdf') {
      // 从 PDF 字节里数页面对象(/Type /Page);数不到时按 1 页处理
      let text = ''
      try { text = globalThis.atob?.(base64) ?? '' } catch { text = '' }
      const matches = text.match(/\/Type\s*\/Page(?![a-zA-Z])/g)
      pageCount = Math.max(1, matches?.length ?? 0)
    }
    const row: MockMediaRow = {
      path: `/media/mock-user/${fileName}`,
      kind,
      bytes,
      ...(pageCount !== undefined ? { pageCount } : {}),
      mimeType,
      fileName,
      idempotencyKey,
      createdAt: nowIso(),
    }
    media.set(row.path, row)
    return json({ media: { path: row.path, kind: row.kind, bytes: row.bytes, ...(pageCount !== undefined ? { pageCount } : {}) } }, 201)
  }

  /** P3:POST /scores/:id/recognize——PDF/无图 422;Kimi 不可用 503;成功写草稿并升版本。 */
  const handleRecognizeScore = (id: string) => {
    const row = scores.get(id)
    if (!row || row.deletedAt !== null) return json({ error: '曲谱不存在' }, 404)
    if (row.sourceKind !== 'image' || !row.sourcePath) return json({ error: '这份曲谱没有可识别的照片（PDF 暂不支持识谱）' }, 422)
    if (options.recognizeUnavailable) return json({ error: 'Kimi 识谱暂时不可用，请稍后再试' }, 503)
    const draft = options.recognizeDraft?.(row) ?? {
      status: 'draft',
      source: 'kimi',
      recognizedAt: nowIso(),
      needsReview: ['chords'],
      titleGuess: row.title,
      measures: 8,
      beats: 4,
      chords: ['C', 'G'],
      tabEvents: [{ bar: 1, beat: 1, string: 5, fret: 3 }],
      jianpu: '1 5 3 5',
      techniqueCandidates: ['single-note'],
      confidence: 0.72,
      unknownFields: [],
    }
    row.draft = draft
    row.version += 1
    row.updatedAt = nowIso()
    return json({ score: publicScore(row, true) })
  }

  const handleScoreById = (path: string, method: string, body: Record<string, unknown>) => {
    const recognize = new RegExp(`^${API_BASE}/scores/([^/]+)/recognize$`).exec(path)
    if (recognize) {
      if (method !== 'POST') return undefined
      return handleRecognizeScore(recognize[1])
    }
    const match = new RegExp(`^${API_BASE}/scores/([^/]+)(/select)?$`).exec(path)
    if (!match) return undefined
    const [, id, select] = match
    const row = scores.get(id)
    if (select) {
      if (method !== 'POST') return undefined
      if (!row || row.deletedAt !== null) return json({ error: '曲谱不存在' }, 404)
      for (const other of scores.values()) other.isCurrent = false
      row.isCurrent = true
      row.updatedAt = nowIso()
      return json({ score: publicScore(row) })
    }
    if (method === 'GET') {
      if (!row || row.deletedAt !== null) return json({ error: '曲谱不存在' }, 404)
      return json({ score: publicScore(row, true) })
    }
    if (method === 'PATCH') {
      if (!row || row.deletedAt !== null) return json({ error: '曲谱不存在' }, 404)
      if (body !== null && typeof body === 'object') {
        const patch = body as Record<string, unknown>
        if (typeof patch.title === 'string' && patch.title.trim()) row.title = patch.title.trim()
        if (patch.draft !== undefined) row.draft = patch.draft
      }
      row.version += 1
      row.updatedAt = nowIso()
      return json({ score: publicScore(row, true) })
    }
    if (method === 'DELETE') {
      if (!row || row.deletedAt !== null) return json({ error: '曲谱不存在' }, 404)
      if (row.isCurrent) return json({ error: '当前曲谱不能直接删除，请先选择其他曲谱' }, 409)
      row.deletedAt = nowIso()
      row.isCurrent = false
      return json({ ok: true })
    }
    return undefined
  }

  /* ── P6 技能树(对齐 server/routes-skills.mjs / skills-catalog.mjs 的口径) ──
     目录常量镜像服务端(源事实在 server/skills-catalog.mjs;前端 domain/skills.ts 的
     TECHNIQUES 缺少 chord-change 的前置与 minTier,故此处完整镜像,漂移由服务端测试对拍兜底)。 */

  type MockSkillEvidence = {
    id: string
    techniqueId: string
    scoreId: string | null
    type: 'self-practice' | 'kimi-video'
    stage: 'suggestion' | 'confirmed' | null
    modelVersion: string | null
    teacherId: string | null
    createdAt: string
  }
  type MockSkillRating = { tier: string; teacherId: string; ratedAt: string }

  const SKILL_TIER_ORDER = ['D', 'C', 'B', 'A', 'S']
  const SKILL_TIER_POINTS: Record<string, number> = { D: 50, C: 80, B: 120, A: 200, S: 300 }
  const SKILL_CONFIRM_SCORES_PER_TIER = 3
  const SKILL_CATALOG = [
    { id: 'single-note', name: '单音音高', group: '基础定位', branch: 'single', description: '稳定命中谱面单音音高。', prerequisites: [] as Array<{ id: string; minTier: string }>, isComposite: false, videoVerifiable: true },
    { id: 'open-string', name: '空弦控制', group: '基础定位', branch: 'single', description: '在旋律中清楚控制空弦。', prerequisites: [] as Array<{ id: string; minTier: string }>, isComposite: false, videoVerifiable: false },
    { id: 'string-change', name: '旋律衔接', group: '基础定位', branch: 'finger', description: '让连续单音的音高与节奏保持连贯。', prerequisites: [] as Array<{ id: string; minTier: string }>, isComposite: false, videoVerifiable: true },
    { id: 'chord', name: '和弦弹奏', group: '和弦节奏', branch: 'chord', description: '读懂并弹出谱面标注的和弦。', prerequisites: [] as Array<{ id: string; minTier: string }>, isComposite: false, videoVerifiable: false },
    { id: 'chord-change', name: '和弦转换', group: '和弦节奏', branch: 'chord', description: '在不同和弦之间保持节拍。', prerequisites: [{ id: 'chord', minTier: 'C' }], isComposite: false, videoVerifiable: false },
    { id: 'down-strum', name: '下扫弦', group: '和弦节奏', branch: 'strum', description: '完成谱面明确标注的下扫。', prerequisites: [] as Array<{ id: string; minTier: string }>, isComposite: false, videoVerifiable: false },
    { id: 'up-strum', name: '上扫弦', group: '和弦节奏', branch: 'strum', description: '完成谱面明确标注的上扫。', prerequisites: [] as Array<{ id: string; minTier: string }>, isComposite: false, videoVerifiable: false },
    { id: 'melody-flow', name: '旋律连贯', group: '组合能力', branch: 'pluck', description: '把定位与换弦串成连贯旋律。', prerequisites: [{ id: 'single-note', minTier: 'C' }, { id: 'string-change', minTier: 'C' }], isComposite: true, videoVerifiable: false },
    { id: 'rhythm-flow', name: '节奏扫弦', group: '组合能力', branch: 'strum', description: '把上下扫整合成稳定节奏。', prerequisites: [{ id: 'down-strum', minTier: 'C' }, { id: 'up-strum', minTier: 'C' }], isComposite: true, videoVerifiable: false },
  ]
  const SKILL_CATALOG_BY_ID = Object.fromEntries(SKILL_CATALOG.map((skill) => [skill.id, skill]))

  const skillEvidence: MockSkillEvidence[] = []
  const skillRatings = new Map<string, MockSkillRating>()
  const skillIdempotent = new Map<string, { status: number; body: unknown }>()

  /** 与服务端 techniquesFromDraft 相同的候选推断(本曲涉及;候选不代表掌握)。 */
  const skillTechniquesFromDraft = (draftJson: unknown): string[] => {
    if (!draftJson) return []
    const draft = (typeof draftJson === 'string' ? (() => { try { return JSON.parse(draftJson) } catch { return null } })() : draftJson) as Record<string, unknown> | null
    if (!draft || typeof draft !== 'object') return []
    const explicitCandidates = Array.isArray(draft.techniques)
      ? draft.techniques
      : Array.isArray(draft.techniqueCandidates)
        ? draft.techniqueCandidates
        : null
    if (explicitCandidates) {
      return SKILL_CATALOG.filter((skill) => (explicitCandidates as unknown[]).includes(skill.id)).map((skill) => skill.id)
    }
    if (!Array.isArray(draft.events)) return []
    type DraftEvent = { bar?: number; beat?: number; kind?: string; reviewState?: string; strings?: number[]; frets?: number[]; chord?: string; strumDirection?: string }
    const events = (draft.events as DraftEvent[])
      .filter((event) => event && event.reviewState !== 'unknown')
      .sort((left, right) => (left.bar ?? 0) - (right.bar ?? 0) || (left.beat ?? 0) - (right.beat ?? 0))
    const hasPositions = (event: DraftEvent, minimum = 1) =>
      Array.isArray(event.strings) && Array.isArray(event.frets)
      && event.strings.length === event.frets.length && event.strings.length >= minimum
    const found = new Set<string>()
    const singleNotes = events.filter((event) => event.kind === 'note' && hasPositions(event))
    if (singleNotes.length) found.add('single-note')
    if (singleNotes.some((event) => event.frets!.includes(0))) found.add('open-string')
    if (singleNotes.some((event, index) => index > 0 && event.strings![0] !== singleNotes[index - 1].strings![0])) found.add('string-change')
    const chords = events.filter((event) => event.kind === 'chord' && (String(event.chord ?? '').trim() || hasPositions(event, 2)))
    if (chords.length) found.add('chord')
    const namedChords = chords.filter((event) => String(event.chord ?? '').trim())
    if (namedChords.some((event, index) => index > 0 && String(event.chord).trim() !== String(namedChords[index - 1].chord).trim())) found.add('chord-change')
    if (events.some((event) => event.kind === 'strum' && event.strumDirection === 'down')) found.add('down-strum')
    if (events.some((event) => event.kind === 'strum' && event.strumDirection === 'up')) found.add('up-strum')
    return SKILL_CATALOG.filter((skill) => found.has(skill.id)).map((skill) => skill.id)
  }

  const skillTierIndex = (tier: string) => SKILL_TIER_ORDER.indexOf(tier)
  const skillMaxTier = (...tiers: Array<string | null>) => {
    let best: string | null = null
    for (const tier of tiers) if (tier && (best === null || skillTierIndex(tier) > skillTierIndex(best))) best = tier
    return best
  }
  const skillSelfTier = (confirmedScores: number) => {
    const unlocked = Math.min(Math.floor(confirmedScores / SKILL_CONFIRM_SCORES_PER_TIER), SKILL_TIER_ORDER.length)
    return unlocked === 0 ? null : SKILL_TIER_ORDER[unlocked - 1]
  }
  const skillConfirmedScoreCount = (techniqueId: string) =>
    new Set(skillEvidence.filter((row) => row.techniqueId === techniqueId && row.type === 'kimi-video' && row.stage === 'confirmed' && row.scoreId !== null).map((row) => row.scoreId)).size

  /** 练习统计:会话按曲谱 draft 是否涉及该技能归集 + self-practice 证据行数;不含任何准确率。 */
  const skillPracticeStats = (techniqueId: string) => {
    let sessionCount = 0
    let seconds = 0
    for (const session of sessions) {
      const score = session.scoreId ? scores.get(session.scoreId) : undefined
      if (score && skillTechniquesFromDraft(score.draft).includes(techniqueId)) {
        sessionCount += 1
        seconds += session.seconds
      }
    }
    const evidenceCount = skillEvidence.filter((row) => row.techniqueId === techniqueId && row.type === 'self-practice').length
    return { count: sessionCount + evidenceCount, sessionCount, evidenceCount, minutes: Math.round(seconds / 60) }
  }

  const skillLastEvidence = (techniqueId: string) => {
    const evidence = [...skillEvidence].filter((row) => row.techniqueId === techniqueId).sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
    const rating = skillRatings.get(techniqueId)
    const fromRating = rating
      ? { type: 'teacher', stage: null, scoreId: null, teacherId: rating.teacherId, modelVersion: null, tier: rating.tier, createdAt: rating.ratedAt }
      : null
    const fromEvidence = evidence
      ? { type: evidence.type, stage: evidence.stage, scoreId: evidence.scoreId, teacherId: evidence.teacherId, modelVersion: evidence.modelVersion, tier: null, createdAt: evidence.createdAt }
      : null
    if (fromRating && fromEvidence) return fromRating.createdAt >= fromEvidence.createdAt ? fromRating : fromEvidence
    return fromRating ?? fromEvidence
  }

  const skillPrerequisiteStates = (skill: (typeof SKILL_CATALOG)[number]) =>
    skill.prerequisites.map((prerequisite) => {
      const currentTier = skillMaxTier(skillRatings.get(prerequisite.id)?.tier ?? null, skillSelfTier(skillConfirmedScoreCount(prerequisite.id)))
      return {
        id: prerequisite.id,
        minTier: prerequisite.minTier,
        currentTier,
        satisfied: currentTier !== null && skillTierIndex(currentTier) >= skillTierIndex(prerequisite.minTier),
      }
    })

  const buildMockSkillState = (skill: (typeof SKILL_CATALOG)[number], candidates: string[]) => {
    const teacher = skillRatings.get(skill.id)?.tier ?? null
    const confirmedScores = skillConfirmedScoreCount(skill.id)
    const selfTier = skillSelfTier(confirmedScores)
    const tier = skillMaxTier(teacher, selfTier)
    const involved = candidates.includes(skill.id)
    const practice = skillPracticeStats(skill.id)
    const practicing = practice.count > 0
    const mastered = tier !== null
    const prerequisites = skillPrerequisiteStates(skill)
    const nextTierValue = tier === null ? SKILL_TIER_ORDER[0] : (skillTierIndex(tier) < SKILL_TIER_ORDER.length - 1 ? SKILL_TIER_ORDER[skillTierIndex(tier) + 1] : null)
    const remaining = nextTierValue === null ? 0 : SKILL_CONFIRM_SCORES_PER_TIER - (confirmedScores % SKILL_CONFIRM_SCORES_PER_TIER)
    const nextTier = nextTierValue === null ? null : {
      tier: nextTierValue,
      selfPath: {
        confirmedScores,
        scoresPerTier: SKILL_CONFIRM_SCORES_PER_TIER,
        remaining,
        note: `每确认 ${SKILL_CONFIRM_SCORES_PER_TIER} 首不同曲谱的 Kimi 视频建议升一级`,
      },
      teacherPath: '老师评级可直接授予对应等级',
    }
    return {
      id: skill.id,
      name: skill.name,
      description: skill.description,
      group: skill.group,
      branch: skill.branch,
      isComposite: skill.isComposite,
      verification: skill.videoVerifiable ? 'video-verifiable' : 'pending-confirm',
      involved,
      practicing,
      mastered,
      state: mastered ? 'mastered' : practicing ? 'practicing' : involved ? 'involved' : 'none',
      tier,
      teacherTier: teacher,
      selfTier,
      practice,
      nextTier,
      lastEvidence: skillLastEvidence(skill.id),
      prerequisites,
      prerequisitesMet: prerequisites.every((row) => row.satisfied),
    }
  }

  const currentSkillScore = () => liveScores().find((row) => row.isCurrent) ?? null

  const handleListSkills = () => {
    const current = currentSkillScore()
    const candidates = current ? skillTechniquesFromDraft(current.draft) : []
    return json({
      skills: SKILL_CATALOG.map((skill) => buildMockSkillState(skill, candidates)),
      currentScore: current ? { id: current.id, title: current.title, techniqueCandidates: candidates } : null,
    })
  }

  const handleSkillPracticeEvidence = (techniqueId: string, body: Record<string, unknown>, idempotencyKey: string | null) => {
    const skill = SKILL_CATALOG_BY_ID[techniqueId]
    if (!skill) return json({ error: '未认识的技能' }, 404)
    let scoreId: string | null = null
    if (body.scoreId !== undefined && body.scoreId !== null) {
      scoreId = String(body.scoreId)
      const score = scores.get(scoreId)
      if (!score || score.deletedAt !== null) return json({ error: '曲谱不存在' }, 404)
    }
    if (idempotencyKey && skillIdempotent.has(idempotencyKey)) {
      const stored = skillIdempotent.get(idempotencyKey)!
      return json(stored.body, stored.status)
    }
    const id = crypto.randomUUID()
    const now = nowIso()
    skillEvidence.push({ id, techniqueId: skill.id, scoreId, type: 'self-practice', stage: null, modelVersion: null, teacherId: null, createdAt: now })
    const result = {
      status: 201,
      body: {
        evidence: { id, techniqueId: skill.id, scoreId, type: 'self-practice', createdAt: now },
        practice: skillPracticeStats(skill.id),
      },
    }
    if (idempotencyKey) skillIdempotent.set(idempotencyKey, result)
    return json(result.body, result.status)
  }

  const handleSkillConfirm = (techniqueId: string, body: Record<string, unknown>, idempotencyKey: string | null) => {
    const skill = SKILL_CATALOG_BY_ID[techniqueId]
    if (!skill) return json({ error: '未认识的技能' }, 404)
    if (body.source !== 'kimi-video') return json({ error: '目前仅支持确认 Kimi 视频建议(source: kimi-video)' }, 400)
    const scoreId = String(body.scoreId ?? '')
    if (!scoreId) return json({ error: '缺少 scoreId' }, 400)
    const score = scores.get(scoreId)
    if (!score || score.deletedAt !== null) return json({ error: '曲谱不存在' }, 404)

    // 组合/带前置技能:前置技能等级不足则 409(计划 P6「组合技能必须依赖前置技能达到指定等级」)
    const unmet = skillPrerequisiteStates(skill).filter((row) => !row.satisfied)
    if (unmet.length) return json({ error: '前置技能等级不足', prerequisites: unmet }, 409)

    const suggestion = [...skillEvidence]
      .filter((row) => row.techniqueId === skill.id && row.scoreId === scoreId && row.type === 'kimi-video' && row.stage === 'suggestion')
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
    if (!suggestion) return json({ error: '该曲谱没有可确认的 Kimi 视频建议' }, 409)

    if (idempotencyKey && skillIdempotent.has(idempotencyKey)) {
      const stored = skillIdempotent.get(idempotencyKey)!
      return json(stored.body, stored.status)
    }
    const candidates = skillTechniquesFromDraft(currentSkillScore()?.draft ?? null)
    const already = skillEvidence.some((row) => row.techniqueId === skill.id && row.scoreId === scoreId && row.type === 'kimi-video' && row.stage === 'confirmed')
    if (already) {
      const result = {
        status: 200,
        body: {
          confirm: { techniqueId: skill.id, scoreId, alreadyConfirmed: true, confirmedScores: skillConfirmedScoreCount(skill.id) },
          skill: buildMockSkillState(skill, candidates),
          awarded: null,
        },
      }
      if (idempotencyKey) skillIdempotent.set(idempotencyKey, result)
      return json(result.body, result.status)
    }

    const beforeTier = skillSelfTier(skillConfirmedScoreCount(skill.id))
    const now = nowIso()
    skillEvidence.push({ id: crypto.randomUUID(), techniqueId: skill.id, scoreId, type: 'kimi-video', stage: 'confirmed', modelVersion: suggestion.modelVersion ?? null, teacherId: null, createdAt: now })
    const confirmedScores = skillConfirmedScoreCount(skill.id)
    const nextTier = skillSelfTier(confirmedScores)
    let awarded: { tier: string; points: number; referenceId: string } | null = null
    if (nextTier && nextTier !== beforeTier) {
      // 降级再升回不重复发奖:'skill:<id>:<tier>' 流水防重
      const referenceId = `skill:${skill.id}:${nextTier}`
      if (!ledgerHas('skill-upgrade', referenceId)) {
        ledger.push({ type: 'skill-upgrade', amount: SKILL_TIER_POINTS[nextTier], referenceId })
        awarded = { tier: nextTier, points: SKILL_TIER_POINTS[nextTier], referenceId }
      }
    }
    const result = {
      status: 201,
      body: {
        confirm: { techniqueId: skill.id, scoreId, alreadyConfirmed: false, confirmedScores },
        skill: buildMockSkillState(skill, candidates),
        awarded,
      },
    }
    if (idempotencyKey) skillIdempotent.set(idempotencyKey, result)
    return json(result.body, result.status)
  }

  /** 种一条老师评级(ratings 只增不改;mock 只保留最新一行)。 */
  const seedSkillRating = (techniqueId: string, tier: string, teacherId = 'teacher-1') => {
    skillRatings.set(techniqueId, { tier, teacherId, ratedAt: nowIso() })
  }
  /** 种一条 Kimi 视频「建议掌握度」(confirm 的前置条件;只是建议,不代表掌握)。 */
  const seedSkillSuggestion = (techniqueId: string, scoreId: string, modelVersion = 'kimi-k2-test') => {
    skillEvidence.push({ id: crypto.randomUUID(), techniqueId, scoreId, type: 'kimi-video', stage: 'suggestion', modelVersion, teacherId: null, createdAt: nowIso() })
  }

  /* ── P9 老师端点 + 学员侧配套(契约镜像 server/routes-teacher.mjs) ──
     与真实服务端的差异:授权闭环(teacher_students 关系/404 防枚举)由 server 侧测试兜底,
     mock 里「seedTeacherStudent 注册过的学员」即视为已分配给当前老师;身份沿用 mockAuth 的
     sessionStorage 会话标记(等价 Cookie),学员 id 规则 mock-<username> 与 mockAuth 一致。 */

  const TEACHER_TIER_ORDER = ['D', 'C', 'B', 'A', 'S'] as const
  const TEACHER_TIER_POINTS: Record<string, number> = { D: 50, C: 80, B: 120, A: 200, S: 300 }
  const TEACHER_TIER_MEDAL: Record<string, string> = { D: 'medal-d', C: 'medal-c', B: 'medal-b', A: 'medal-a', S: 'medal-s' }
  const TEACHER_TECHNIQUE_IDS = SKILL_CATALOG.map((skill) => skill.id)
  const TODO_LIMIT = 100

  type MockTeacherSession = { id: string; scoreId: string | null; startedAt: string; endedAt: string; seconds: number; source: string }
  type MockStudentScoreRow = { id: string; title: string; scoreKey: string; version: number; isCurrent: boolean; createdAt: string }
  type MockAssignmentRow = {
    id: string
    studentId: string
    teacherId: string
    scoreId: string | null
    /** 结构化标注(对齐服务端 assignments.title / technique_id 可空列)。 */
    title: string | null
    techniqueId: string | null
    text: string
    targetMinutes: number | null
    targetRepetitions: number | null
    dueDate: string | null
    status: 'pending' | 'completed' | 'withdrawn'
    assignedAt: string
    completedAt: string | null
  }
  type MockTeacherVideoRow = {
    id: string
    userId: string
    title: string
    status: string
    filePath: string | null
    aiComment: string | null
    aiReview: { summary: string; strengths: { title: string; detail: string }[]; improvements: { title: string; detail: string }[] } | null
    teacherComment: string | null
    createdAt: string
    updatedAt: string
  }
  type MockTeacherRatingRow = { id: string; studentId: string; teacherId: string; techniqueId: string; tier: string; note: string | null; ratedAt: string }
  type MockRedemptionRow = { id: string; itemId: string; points: number; status: 'pending' | 'done'; createdAt: string }

  type MockTeacherStudent = {
    id: string
    username: string
    displayName: string
    status: string
    timezone: string
    sessions: MockTeacherSession[]
    checkins: CheckinRow[]
    scores: MockStudentScoreRow[]
    ratings: MockTeacherRatingRow[]
    assignments: MockAssignmentRow[]
    videos: MockTeacherVideoRow[]
    chests: Array<{ date: string; status: string; reward: MockChestReward | null; openedAt: string | null }>
    redemptions: MockRedemptionRow[]
    world: { worldId: string; generationVersion: number; worldName?: string } | null
    /** P8 三视图(角色/每日知识卡/收藏);null 时处理器返回诚实空态。 */
    showcaseCharacters: CharacterListResult | null
    showcaseDailyKnowledgeCards: DailyKnowledgeCardView[] | null
    showcaseCollection: CollectionOverview | null
    /** 已入账的评级奖励引用(referenceId → 积分),INSERT OR IGNORE 的唯一引用兜底。 */
    awards: Map<string, number>
    bonusPoints: number
  }

  const teacherStudents = new Map<string, MockTeacherStudent>()
  const referenceVideos: Array<{ id: string; teacherId: string; techniqueId: string; title: string; filePath: string; createdAt: string }> = []
  const teacherIdempotent = new Map<string, { status: number; body: unknown }>()
  let failTeacherAwards = false

  /** 当前会话用户名(与 mockAuth 同一把 sessionStorage 钥匙,等价浏览器 Cookie)。 */
  const currentMockUsername = () => globalThis.sessionStorage?.getItem('tingxian-auth') ?? null
  const studentIdOf = (username: string) => `mock-${username}`
  const todayForStudent = (student: MockTeacherStudent) => localDateInZone(student.timezone, Date.now())
  const studentPoints = (student: MockTeacherStudent) => student.bonusPoints + [...student.awards.values()].reduce((sum, points) => sum + points, 0)

  /** 任务视图:expired 由 dueDate 派生(pending 且早于学员今天),不落库。 */
  const assignmentViewMock = (row: MockAssignmentRow, today: string) => {
    const status = row.status === 'pending' && row.dueDate && row.dueDate < today ? 'expired' : row.status
    return {
      id: row.id,
      studentId: row.studentId,
      teacherId: row.teacherId,
      scoreId: row.scoreId,
      title: row.title,
      techniqueId: row.techniqueId,
      text: row.text,
      targetMinutes: row.targetMinutes,
      targetRepetitions: row.targetRepetitions,
      dueDate: row.dueDate,
      status,
      assignedAt: row.assignedAt,
      completedAt: row.completedAt,
    }
  }

  /** 任务字段校验(镜像 parseAssignmentFields + parseAssignmentMeta):
      text 必填;目标正整数;dueDate YYYY-MM-DD;标题 ≤80 字;技巧须命中 62 项目录;
      undefined=保持现状,null/空串=清除。 */
  const parseAssignmentFieldsMock = (body: Record<string, unknown>, existing: Partial<MockAssignmentRow> = {}) => {
    const text = body.text === undefined ? existing.text ?? '' : String(body.text).trim()
    if (!text) return { error: '练习任务不能为空' }
    const fields = {
      text,
      title: existing.title ?? null,
      techniqueId: existing.techniqueId ?? null,
      targetMinutes: existing.targetMinutes ?? null,
      targetRepetitions: existing.targetRepetitions ?? null,
      dueDate: existing.dueDate ?? null,
    }
    if (body.title !== undefined) {
      const value = body.title === null ? '' : String(body.title).trim()
      if (!value) fields.title = null
      else if (value.length > 80) return { error: '任务标题应为 1-80 字' }
      else fields.title = value
    }
    if (body.techniqueId !== undefined) {
      const value = body.techniqueId === null ? '' : String(body.techniqueId).trim()
      if (!value) fields.techniqueId = null
      else if (!SKILL_TREE_OPTIONS.some((node) => node.id === value)) return { error: '未认识的技巧' }
      else fields.techniqueId = value
    }
    for (const field of ['targetMinutes', 'targetRepetitions'] as const) {
      if (body[field] === undefined) continue
      const value = body[field]
      if (value === null) { fields[field] = null; continue }
      const number = Number(value)
      if (!Number.isInteger(number) || number < 1 || number > 100_000) return { error: `${field} 应为正整数` }
      fields[field] = number
    }
    if (body.dueDate !== undefined) {
      const dueDate = body.dueDate
      if (dueDate === null || dueDate === '') fields.dueDate = null
      else if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dueDate))) return { error: 'dueDate 格式应为 YYYY-MM-DD' }
      else fields.dueDate = String(dueDate)
    }
    return { fields }
  }

  /** 评级奖励(镜像 awardForTier):唯一引用兜底,同级复评/降级返回 null;failTeacherAwards 模拟发奖异常。 */
  const awardForTierMock = (student: MockTeacherStudent, techniqueId: string, tier: string) => {
    if (failTeacherAwards) throw new Error('mock: 发奖异常')
    const referenceId = `teacher-rating:${techniqueId}:${tier}`
    if (student.awards.has(referenceId)) return null
    student.awards.set(referenceId, TEACHER_TIER_POINTS[tier])
    return { points: TEACHER_TIER_POINTS[tier], medalItemId: TEACHER_TIER_MEDAL[tier] }
  }

  const latestTierBeforeMock = (student: MockTeacherStudent, techniqueId: string, ratedAt: string, excludeId: string | null = null) => {
    const row = [...student.ratings]
      .filter((rating) => rating.techniqueId === techniqueId && rating.ratedAt < ratedAt && rating.id !== excludeId)
      .sort((a, b) => b.ratedAt.localeCompare(a.ratedAt))[0]
    return row?.tier ?? null
  }

  const findTeacherStudent = (id: string) => teacherStudents.get(id) ?? null
  const findAssignmentRow = (id: string) => {
    for (const student of teacherStudents.values()) {
      const row = student.assignments.find((assignment) => assignment.id === id)
      if (row) return { student, row }
    }
    return null
  }
  const findRatingRow = (id: string) => {
    for (const student of teacherStudents.values()) {
      const row = student.ratings.find((rating) => rating.id === id)
      if (row) return { student, row }
    }
    return null
  }
  const findVideoRow = (id: string) => {
    for (const student of teacherStudents.values()) {
      const row = student.videos.find((video) => video.id === id)
      if (row) return { student, row }
    }
    return null
  }

  /** 幂等重放:同一 idempotency-key 直接返回首次结果(对齐 runIdempotent)。 */
  const replayOrRun = (init: RequestInit | undefined, run: () => { status: number; body: unknown }) => {
    const key = (init?.headers as Record<string, string> | undefined)?.['idempotency-key'] ?? null
    if (key && teacherIdempotent.has(key)) {
      const stored = teacherIdempotent.get(key)!
      return json(stored.body, stored.status)
    }
    const result = run()
    if (key) teacherIdempotent.set(key, result)
    return json(result.body, result.status)
  }

  const studentNotFound = () => json({ error: '学员不存在' }, 404)

  const handleTeacherStudentsList = () => json({
    students: [...teacherStudents.values()].map((student) => ({
      id: student.id,
      username: student.username,
      displayName: student.displayName,
      status: student.status,
      totalSeconds: student.sessions.reduce((sum, session) => sum + session.seconds, 0),
      lastCheckinDate: student.checkins.map((checkin) => checkin.date).sort().at(-1) ?? null,
      currentScoreTitle: student.scores.find((score) => score.isCurrent)?.title ?? null,
    })),
  })

  const handleTeacherStudentDetail = (id: string) => {
    const student = findTeacherStudent(id)
    if (!student) return studentNotFound()
    const today = todayForStudent(student)
    const weekStart = dayAdd(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7))
    let todaySeconds = 0
    let weekSeconds = 0
    for (const session of student.sessions) {
      const localDate = localDateInZone(student.timezone, Date.parse(session.startedAt))
      if (localDate === today) todaySeconds += session.seconds
      if (localDate >= weekStart) weekSeconds += session.seconds
    }
    const currentScore = student.scores.find((score) => score.isCurrent) ?? null
    return json({
      student: { id: student.id, username: student.username, displayName: student.displayName, status: student.status },
      points: studentPoints(student),
      timezone: student.timezone,
      todayMinutes: Math.round(todaySeconds / 60),
      weekMinutes: Math.round(weekSeconds / 60),
      checkins: [...student.checkins].sort((a, b) => b.date.localeCompare(a.date)).slice(0, 30),
      totals: { totalSeconds: student.sessions.reduce((sum, session) => sum + session.seconds, 0), sessionCount: student.sessions.length },
      currentScore,
      scoreHistory: [...student.scores].sort((a, b) => b.createdAt.localeCompare(a.createdAt)),
      ratings: [...student.ratings].sort((a, b) => b.ratedAt.localeCompare(a.ratedAt))
        .map((rating) => ({ techniqueId: rating.techniqueId, tier: rating.tier, note: rating.note, ratedAt: rating.ratedAt })),
      assignments: [...student.assignments].sort((a, b) => b.assignedAt.localeCompare(a.assignedAt)).map((row) => ({
        ...assignmentViewMock(row, today),
        evidenceSessionCount: student.sessions.filter((session) =>
          session.startedAt >= row.assignedAt && (row.scoreId === null || session.scoreId === row.scoreId)).length,
      })),
      videos: [...student.videos].sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((video) => ({ id: video.id, title: video.title, status: video.status, aiComment: video.aiComment, teacherComment: video.teacherComment, createdAt: video.createdAt })),
      recentSessions: [...student.sessions].sort((a, b) => b.startedAt.localeCompare(a.startedAt)).slice(0, 20),
      currentWorld: student.world,
      recentChests: [...student.chests].sort((a, b) => b.date.localeCompare(a.date))
        .map((chest) => ({ date: chest.date, status: chest.status, openedAt: chest.openedAt, reward: chest.reward })),
    })
  }

  /* P8 三视图只读端点(角色/每日知识卡/收藏):越权同详情一律 404「学员不存在」;
     未 seed 时返回诚实空态(空数组/空分组),与真实服务端一致。 */
  const emptyCollectionOverview: CollectionOverview = {
    cards: [],
    groups: { character: [], reaction: [], equipment: [], 'stage-prop': [], skill: [], knowledge: [] },
    stats: { total: 0, favorites: 0, duplicates: 0, byType: {}, byRarity: {} },
  }
  const handleTeacherStudentCharacters = (id: string) => {
    const student = findTeacherStudent(id)
    if (!student) return studentNotFound()
    return json(student.showcaseCharacters ?? { roster: null, characters: [] })
  }
  const handleTeacherStudentDailyKnowledgeCards = (id: string) => {
    const student = findTeacherStudent(id)
    if (!student) return studentNotFound()
    return json({ cards: student.showcaseDailyKnowledgeCards ?? [] })
  }
  const handleTeacherStudentCollection = (id: string) => {
    const student = findTeacherStudent(id)
    if (!student) return studentNotFound()
    return json(student.showcaseCollection ?? emptyCollectionOverview)
  }

  const handleTeacherTodos = () => {
    const students = [...teacherStudents.values()].filter((student) => student.status === 'active')
    const empty = {
      counts: { pendingVideos: 0, dueSoonAssignments: 0, idleStudents: 0, techniquesToConfirm: 0, pendingRedemptions: 0 },
      pendingVideos: [], dueSoonAssignments: [], idleStudents: [], techniquesToConfirm: [], pendingRedemptions: [],
    }
    if (students.length === 0) return json(empty)

    const pendingVideos = students.flatMap((student) => student.videos
      .filter((video) => video.status === 'submitted' && video.teacherComment === null)
      .map((video) => ({ id: video.id, title: video.title, studentId: student.id, createdAt: video.createdAt, studentUsername: student.username })))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, TODO_LIMIT)

    const dueSoonAssignments = students.flatMap((student) => student.assignments
      .filter((row) => row.status === 'pending')
      .map((row) => assignmentViewMock(row, todayForStudent(student)))
      .filter((view) => view.dueDate && view.dueDate <= dayAdd(todayForStudent(student), 1))
      .map((view) => ({ ...view, studentUsername: student.username })))
      .sort((a, b) => b.assignedAt.localeCompare(a.assignedAt)).slice(0, TODO_LIMIT)

    const idleStudents = students
      .filter((student) => !student.sessions.some((session) => localDateInZone(student.timezone, Date.parse(session.startedAt)) === todayForStudent(student)))
      .map((student) => ({ studentId: student.id, username: student.username, displayName: student.displayName, date: todayForStudent(student) }))

    const techniquesToConfirm = students.flatMap((student) => {
      const seconds = student.sessions.reduce((sum, session) => sum + session.seconds, 0)
      if (seconds <= 0) return []
      const rated = new Set(student.ratings.map((rating) => rating.techniqueId))
      return TEACHER_TECHNIQUE_IDS.filter((techniqueId) => !rated.has(techniqueId))
        .map((techniqueId) => ({ studentId: student.id, username: student.username, techniqueId, practiceSeconds: seconds }))
    }).slice(0, TODO_LIMIT)

    const pendingRedemptions = students.flatMap((student) => student.redemptions
      .filter((redemption) => redemption.status === 'pending')
      .map((redemption) => ({ id: redemption.id, studentId: student.id, itemId: redemption.itemId, points: redemption.points, createdAt: redemption.createdAt, studentUsername: student.username })))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(0, TODO_LIMIT)

    return json({
      counts: {
        pendingVideos: pendingVideos.length,
        dueSoonAssignments: dueSoonAssignments.length,
        idleStudents: idleStudents.length,
        techniquesToConfirm: techniquesToConfirm.length,
        pendingRedemptions: pendingRedemptions.length,
      },
      pendingVideos, dueSoonAssignments, idleStudents, techniquesToConfirm, pendingRedemptions,
    })
  }

  /* 近期动态(镜像 GET /teacher/activity):聚合 mock 内存表,时间倒序 + id 决胜。
     老师点评时间用 video.updatedAt(mock 无媒体清理回写,语义同审计时间)。 */
  const handleTeacherActivity = (query: URLSearchParams) => {
    const rawLimit = Number(query.get('limit') ?? 20)
    const limit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 50) : 20
    const students = [...teacherStudents.values()]
    type ActivityItem = {
      id: string; type: string; actor: { id: string; name: string; role: 'student' | 'teacher' }
      studentId: string; subject: string; at: string; href: string
      assignmentId?: string; ratingId?: string; techniqueId?: string; videoId?: string | null
    }
    const teacherActor = (username: string): ActivityItem['actor'] => ({ id: studentIdOf(username), name: username, role: 'teacher' })
    const studentActor = (student: MockTeacherStudent): ActivityItem['actor'] => ({ id: student.id, name: student.displayName, role: 'student' })
    const events: ActivityItem[] = []
    for (const student of students) {
      for (const row of student.assignments) {
        const label = row.title ?? row.text
        events.push({
          id: `assignment.created:${row.id}`, type: 'assignment.created', actor: teacherActor('laoshi'), studentId: student.id,
          subject: `布置了任务「${label}」`, at: row.assignedAt, href: `assignment:${row.id}`, assignmentId: row.id,
        })
        if (row.completedAt) {
          events.push({
            id: `assignment.completed:${row.id}`, type: 'assignment.completed', actor: studentActor(student), studentId: student.id,
            subject: `完成了任务「${label}」`, at: row.completedAt, href: `assignment:${row.id}`, assignmentId: row.id,
          })
        }
      }
      for (const row of student.ratings) {
        events.push({
          id: `rating.confirmed:${row.id}`, type: 'rating.confirmed', actor: teacherActor('laoshi'), studentId: student.id,
          subject: `确认了技能评级（${SKILL_CATALOG.find((skill) => skill.id === row.techniqueId)?.name ?? row.techniqueId} · ${row.tier} 级）`,
          at: row.ratedAt, href: `rating:${row.id}`, ratingId: row.id, techniqueId: row.techniqueId,
        })
      }
      for (const video of student.videos) {
        events.push({
          id: `video.submitted:${video.id}`, type: 'video.submitted', actor: studentActor(student), studentId: student.id,
          subject: `提交了练习视频《${video.title}》`, at: video.createdAt, href: `video:${video.id}`, videoId: video.id,
        })
        if (video.aiComment) {
          events.push({
            id: `video.ai-reviewed:${video.id}`, type: 'video.ai-reviewed', actor: studentActor(student), studentId: student.id,
            subject: `练习视频《${video.title}》的 AI 点评已完成`, at: video.createdAt, href: `video:${video.id}`, videoId: video.id,
          })
        }
        if (video.teacherComment) {
          events.push({
            id: `video.teacher-commented:${video.id}`, type: 'video.teacher-commented', actor: teacherActor('laoshi'), studentId: student.id,
            subject: `点评了练习视频《${video.title}》`, at: video.updatedAt, href: `video:${video.id}`, videoId: video.id,
          })
        }
      }
      for (const checkin of student.checkins) {
        events.push({
          id: `checkin:${checkin.date}:${student.id}`, type: 'checkin', actor: studentActor(student), studentId: student.id,
          subject: `打卡 ${checkin.date}（${checkin.minutes} 分钟）`, at: checkin.created_at, href: `student:${student.id}`,
        })
      }
      for (const session of student.sessions) {
        const scoreTitle = session.scoreId ? student.scores.find((score) => score.id === session.scoreId)?.title : null
        events.push({
          id: `practice.session:${session.id}`, type: 'practice.session', actor: studentActor(student), studentId: student.id,
          subject: `练习了 ${Math.round(session.seconds / 60)} 分钟${scoreTitle ? `《${scoreTitle}》` : ''}`,
          at: session.startedAt, href: `student:${student.id}`,
        })
      }
    }
    events.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
    return json({ activity: events.slice(0, limit) })
  }

  /* 布置选项(镜像 GET /teacher/assignment-options):62 项技巧目录 + 学员曲谱;
     mock 没有公共示例曲谱注册表,曲谱库诚实返回空数组。 */
  const handleTeacherAssignmentOptions = (query: URLSearchParams) => {
    const studentId = String(query.get('studentId') ?? '')
    let studentScores: Array<{ id: string; title: string; isCurrent: boolean }> = []
    if (studentId) {
      const student = findTeacherStudent(studentId)
      if (!student) return studentNotFound()
      studentScores = [...student.scores]
        .sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent) || b.createdAt.localeCompare(a.createdAt))
        .map((score) => ({ id: score.id, title: score.title, isCurrent: score.isCurrent }))
    }
    return json({ techniques: SKILL_TREE_OPTIONS, libraryScores: [], studentScores })
  }

  const handleTeacherAssign = (body: Record<string, unknown>, init?: RequestInit) => {
    const student = findTeacherStudent(String(body.studentId ?? ''))
    if (!student) return studentNotFound()
    const { fields, error } = parseAssignmentFieldsMock(body)
    if (error) return json({ error }, 400)
    const teacherId = studentIdOf(currentMockUsername() ?? 'laoshi')
    return replayOrRun(init, () => {
      const row: MockAssignmentRow = {
        id: crypto.randomUUID(), studentId: student.id, teacherId,
        scoreId: body.scoreId ? String(body.scoreId) : null,
        title: fields!.title, techniqueId: fields!.techniqueId,
        text: fields!.text, targetMinutes: fields!.targetMinutes, targetRepetitions: fields!.targetRepetitions, dueDate: fields!.dueDate,
        status: 'pending', assignedAt: nowIso(), completedAt: null,
      }
      student.assignments.push(row)
      return { status: 201, body: { assignment: assignmentViewMock(row, todayForStudent(student)) } }
    })
  }

  const handleTeacherBatchAssign = (body: Record<string, unknown>, init?: RequestInit) => {
    const studentIds = Array.isArray(body.studentIds) ? [...new Set(body.studentIds.map(String))] : []
    if (studentIds.length === 0 || studentIds.length > 50) return json({ error: 'studentIds 应为 1-50 个学员' }, 400)
    const { fields, error } = parseAssignmentFieldsMock(body)
    if (error) return json({ error }, 400)
    const students = studentIds.map(findTeacherStudent)
    if (students.some((student) => student === null)) return studentNotFound()
    const teacherId = studentIdOf(currentMockUsername() ?? 'laoshi')
    return replayOrRun(init, () => {
      const assignments = (students as MockTeacherStudent[]).map((student) => {
        const row: MockAssignmentRow = {
          id: crypto.randomUUID(), studentId: student.id, teacherId,
          scoreId: body.scoreId ? String(body.scoreId) : null,
          title: fields!.title, techniqueId: fields!.techniqueId,
          text: fields!.text, targetMinutes: fields!.targetMinutes, targetRepetitions: fields!.targetRepetitions, dueDate: fields!.dueDate,
          status: 'pending', assignedAt: nowIso(), completedAt: null,
        }
        student.assignments.push(row)
        return assignmentViewMock(row, todayForStudent(student))
      })
      return { status: 201, body: { assignments } }
    })
  }

  const handleTeacherPatchAssignment = (id: string, body: Record<string, unknown>, init?: RequestInit) => {
    const found = findAssignmentRow(id)
    if (!found) return json({ error: '任务不存在' }, 404)
    const { student, row } = found
    const current = assignmentViewMock(row, todayForStudent(student)).status
    if (current === 'completed') return json({ error: '任务已完成，不能再修改' }, 409)
    let nextStatus = row.status
    if (body.status !== undefined) {
      const requested = String(body.status)
      const allowed = (requested === 'withdrawn' && nextStatus !== 'withdrawn') || (requested === 'pending' && nextStatus === 'withdrawn')
      if (!allowed) return json({ error: '任务状态只能撤回(withdrawn)或恢复为 pending' }, 400)
      nextStatus = requested
    }
    if (nextStatus === 'withdrawn' && body.status === undefined && body.text === undefined
      && body.targetMinutes === undefined && body.targetRepetitions === undefined && body.dueDate === undefined
      && body.title === undefined && body.techniqueId === undefined) {
      return json({ error: '没有需要更新的任务字段' }, 400)
    }
    const { fields, error } = parseAssignmentFieldsMock(body, row)
    if (error) return json({ error }, 400)
    return replayOrRun(init, () => {
      row.status = nextStatus as MockAssignmentRow['status']
      row.text = fields!.text
      row.title = fields!.title
      row.techniqueId = fields!.techniqueId
      row.targetMinutes = fields!.targetMinutes
      row.targetRepetitions = fields!.targetRepetitions
      row.dueDate = fields!.dueDate
      return { status: 200, body: { assignment: assignmentViewMock(row, todayForStudent(student)) } }
    })
  }

  const handleTeacherDuplicateAssignment = (id: string, init?: RequestInit) => {
    const found = findAssignmentRow(id)
    if (!found) return json({ error: '任务不存在' }, 404)
    const { student, row } = found
    return replayOrRun(init, () => {
      const copy: MockAssignmentRow = {
        ...row,
        id: crypto.randomUUID(),
        teacherId: studentIdOf(currentMockUsername() ?? 'laoshi'),
        status: 'pending',
        assignedAt: nowIso(),
        completedAt: null,
      }
      student.assignments.push(copy)
      return { status: 201, body: { assignment: assignmentViewMock(copy, todayForStudent(student)) } }
    })
  }

  const handleRatingPreviewMock = (query: URLSearchParams) => {
    const student = findTeacherStudent(String(query.get('studentId') ?? ''))
    if (!student) return studentNotFound()
    const techniqueId = String(query.get('techniqueId') ?? '')
    if (!TEACHER_TECHNIQUE_IDS.includes(techniqueId)) return json({ error: '未认识的技能' }, 400)
    const tier = String(query.get('tier') ?? '')
    if (!TEACHER_TIER_ORDER.includes(tier as (typeof TEACHER_TIER_ORDER)[number])) return json({ error: '评级应为 D/C/B/A/S' }, 400)
    const previousTier = latestTierBeforeMock(student, techniqueId, nowIso())
    const upgraded = !previousTier || TEACHER_TIER_ORDER.indexOf(tier as 'D') > TEACHER_TIER_ORDER.indexOf(previousTier as 'D')
    const alreadyAwarded = student.awards.has(`teacher-rating:${techniqueId}:${tier}`)
    return json({
      preview: {
        techniqueId, tier,
        points: TEACHER_TIER_POINTS[tier],
        medalItemId: TEACHER_TIER_MEDAL[tier],
        previousTier,
        alreadyAwarded,
        wouldAward: upgraded && !alreadyAwarded,
        hint: alreadyAwarded ? '该技能该级别已发过奖，同级复评不会重复发放' : upgraded ? '提交后将发放积分与奖章' : '降级或平级不发放奖励，已发积分不扣回',
      },
    })
  }

  const handleTeacherRate = (body: Record<string, unknown>, init?: RequestInit) => {
    const student = findTeacherStudent(String(body.studentId ?? ''))
    if (!student) return studentNotFound()
    const techniqueId = String(body.techniqueId ?? '')
    if (!TEACHER_TECHNIQUE_IDS.includes(techniqueId)) return json({ error: '未认识的技能' }, 400)
    const tier = String(body.tier ?? '')
    if (!TEACHER_TIER_ORDER.includes(tier as (typeof TEACHER_TIER_ORDER)[number])) return json({ error: '评级应为 D/C/B/A/S' }, 400)
    const note = body.note === undefined ? null : String(body.note).slice(0, 500)
    const teacherId = studentIdOf(currentMockUsername() ?? 'laoshi')
    return replayOrRun(init, () => {
      const previousTier = latestTierBeforeMock(student, techniqueId, nowIso())
      const now = nowIso()
      const row: MockTeacherRatingRow = { id: crypto.randomUUID(), studentId: student.id, teacherId, techniqueId, tier, note, ratedAt: now }
      student.ratings.push(row)
      let awarded: { points: number; medalItemId: string } | null = null
      let rewardPending = false
      const upgraded = !previousTier || TEACHER_TIER_ORDER.indexOf(tier as 'D') > TEACHER_TIER_ORDER.indexOf(previousTier as 'D')
      if (upgraded) {
        try {
          awarded = awardForTierMock(student, techniqueId, tier)
        } catch {
          rewardPending = true
        }
      }
      return {
        status: 201,
        body: { rating: { id: row.id, techniqueId, tier, note, ratedAt: now }, awarded, rewardPending, points: studentPoints(student) },
      }
    })
  }

  const handleTeacherRetryAward = (id: string, init?: RequestInit) => {
    const found = findRatingRow(id)
    if (!found) return json({ error: '评级不存在' }, 404)
    const { student, row } = found
    return replayOrRun(init, () => {
      const previousTier = latestTierBeforeMock(student, row.techniqueId, row.ratedAt, row.id)
      const upgraded = !previousTier || TEACHER_TIER_ORDER.indexOf(row.tier as 'D') > TEACHER_TIER_ORDER.indexOf(previousTier as 'D')
      if (!upgraded) return { status: 409, body: { error: '该评级不是升级，没有待补发的奖励' } }
      if (failTeacherAwards) return { status: 500, body: { error: '奖励发放失败，请稍后再试' } }
      const awarded = awardForTierMock(student, row.techniqueId, row.tier)
      return { status: 200, body: { awarded, alreadyAwarded: !awarded, points: studentPoints(student) } }
    })
  }

  const handleTeacherVideosList = () => json({
    videos: [...teacherStudents.values()].flatMap((student) => student.videos.map((video) => ({
      id: video.id, title: video.title, status: video.status, filePath: video.filePath,
      aiComment: video.aiComment, aiReview: video.aiReview, teacherComment: video.teacherComment, createdAt: video.createdAt,
      studentUsername: student.username, studentDisplayName: student.displayName,
    }))).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 200),
  })

  const handleTeacherComment = (body: Record<string, unknown>, init?: RequestInit) => {
    const found = findVideoRow(String(body.videoId ?? ''))
    if (!found) return json({ error: '视频不存在' }, 404)
    const comment = String(body.comment ?? '').trim()
    if (!comment) return json({ error: '评语不能为空' }, 400)
    return replayOrRun(init, () => {
      found.row.teacherComment = comment
      found.row.updatedAt = nowIso()
      return { status: 200, body: { video: { id: found.row.id, teacherComment: comment } } }
    })
  }

  const handleTeacherVideoRead = (id: string, init?: RequestInit) => {
    const found = findVideoRow(id)
    if (!found) return json({ error: '视频不存在' }, 404)
    return replayOrRun(init, () => ({ status: 200, body: { video: { id, readAt: nowIso() } } }))
  }

  const handleTeacherReferenceVideo = (body: Record<string, unknown>, init?: RequestInit) => {
    const techniqueId = String(body.techniqueId ?? '')
    if (!TEACHER_TECHNIQUE_IDS.includes(techniqueId)) return json({ error: '未认识的技能' }, 400)
    const title = String(body.title ?? '').trim()
    const filePath = String(body.filePath ?? '').trim()
    if (!title || !filePath) return json({ error: '参考视频需要标题与文件路径' }, 400)
    return replayOrRun(init, () => {
      const row = { id: crypto.randomUUID(), teacherId: studentIdOf(currentMockUsername() ?? 'laoshi'), techniqueId, title, filePath, createdAt: nowIso() }
      referenceVideos.push(row)
      return { status: 201, body: { referenceVideo: { id: row.id, techniqueId, title, filePath } } }
    })
  }

  /** 教师示范视频文件上传(mock,契约对齐 server/routes-teacher.mjs):不落盘,发伪 /media/reference-videos 路径。 */
  const handleTeacherReferenceVideoUpload = (body: Record<string, unknown>, init?: RequestInit) => {
    const techniqueId = String(body.techniqueId ?? '')
    if (!TEACHER_TECHNIQUE_IDS.includes(techniqueId)) return json({ error: '未认识的技能' }, 400)
    const fileName = String(body.fileName ?? '').trim()
    const mimeType = String(body.mimeType ?? '')
    if (!fileName) return json({ error: '缺少 fileName' }, 400)
    if (!['video/mp4', 'video/quicktime', 'video/webm'].includes(mimeType)) return json({ error: '仅支持 MP4、MOV 或 WebM 视频' }, 400)
    if (!body.base64) return json({ error: '缺少 base64 文件内容' }, 400)
    const title = String(body.title ?? '').trim() || fileName
    return replayOrRun(init, () => {
      const ext = mimeType === 'video/quicktime' ? '.mov' : mimeType === 'video/webm' ? '.webm' : '.mp4'
      const teacherId = studentIdOf(currentMockUsername() ?? 'laoshi')
      const filePath = `/media/reference-videos/${teacherId}/${crypto.randomUUID()}${ext}`
      const row = { id: crypto.randomUUID(), teacherId, techniqueId, title, filePath, createdAt: nowIso() }
      referenceVideos.push(row)
      return { status: 201, body: { referenceVideo: { id: row.id, techniqueId, title, filePath } } }
    })
  }

  /* ── 学员侧配套(我的任务/完成/提交视频/我的视频/参考视频) ── */

  /** 当前学员记录;allowCreate 时隐式注册(等价服务端「有 learner 角色即有档案」)。 */
  const currentLearnerStudent = (allowCreate = false) => {
    const username = currentMockUsername()
    if (!username) return null
    const existing = findTeacherStudent(studentIdOf(username))
    if (existing || !allowCreate) return existing
    return seedTeacherStudent(username)
  }

  const handleMyAssignments = () => {
    const student = currentLearnerStudent()
    if (!student) return json({ assignments: [] })
    const today = todayForStudent(student)
    return json({ assignments: [...student.assignments].sort((a, b) => b.assignedAt.localeCompare(a.assignedAt)).map((row) => assignmentViewMock(row, today)) })
  }

  const handleCompleteMyAssignment = (id: string, init?: RequestInit) => {
    const student = currentLearnerStudent()
    const row = student?.assignments.find((assignment) => assignment.id === id)
    if (!student || !row) return json({ error: '任务不存在' }, 404)
    const current = assignmentViewMock(row, todayForStudent(student)).status
    if (current !== 'pending' && current !== 'expired') return json({ error: '任务已结束' }, 409)
    return replayOrRun(init, () => {
      const now = nowIso()
      row.status = 'completed'
      row.completedAt = now
      return { status: 200, body: { assignment: { id, status: 'completed', completedAt: now } } }
    })
  }

  const handleSubmitMyVideo = (body: Record<string, unknown>, init?: RequestInit) => {
    const title = String(body.title ?? '').trim()
    if (!title) return json({ error: '视频需要标题' }, 400)
    const student = currentLearnerStudent(true)
    if (!student) return json({ error: '未登录' }, 401)
    return replayOrRun(init, () => {
      const now = nowIso()
      const row: MockTeacherVideoRow = {
        id: crypto.randomUUID(), userId: student.id, title, status: 'submitted',
        filePath: body.filePath ? String(body.filePath) : null,
        aiComment: body.aiComment ? String(body.aiComment) : null,
        aiReview: body.aiReview && typeof body.aiReview === 'object' ? body.aiReview as MockTeacherVideoRow['aiReview'] : null,
        teacherComment: null, createdAt: now, updatedAt: now,
      }
      student.videos.push(row)
      return { status: 201, body: { video: { id: row.id, title, status: 'submitted', createdAt: now } } }
    })
  }

  const handleMyVideos = () => {
    const username = currentMockUsername()
    const student = currentLearnerStudent()
    /* 旧未关联行(单卡,reviewCount=1,latestJob=null) + 新档案卡,按创建时间倒序(对齐服务端) */
    const legacy = student ? [...student.videos].map((video) => ({
      id: video.id, videoId: null, clientUploadId: null,
      title: video.title, status: video.status, filePath: video.filePath,
      aiComment: video.aiComment, aiReview: video.aiReview, teacherComment: video.teacherComment,
      reviewCount: 1, latestReviewId: video.id, latestJob: null, createdAt: video.createdAt,
    })) : []
    const archives = username ? [...videoArchives.values()].filter((row) => row.userId === username).map(videoArchiveCard) : []
    /* P5:已确认重复关联折叠一张卡;隐藏点评的旧行卡不显示 */
    const folded = new Set([...videoLinks.values()].filter((link) => !link.revokedAt).map((link) => link.duplicateRef))
    const linkCount = new Map<string, number>()
    for (const link of videoLinks.values()) {
      if (!link.revokedAt) linkCount.set(link.primaryRef, (linkCount.get(link.primaryRef) ?? 0) + 1)
    }
    const merged = [...legacy.filter((card) => !hiddenReviews.has(card.id) && !folded.has(`review:${card.id}`)), ...archives]
      .filter((card) => !folded.has(card.videoId ? `video:${card.videoId}` : `review:${card.id}`))
      .map((card) => {
        const ref = card.videoId ? `video:${card.videoId}` : `review:${card.id}`
        const count = linkCount.get(ref) ?? 0
        return count > 0 ? { ...card, linkedDuplicateCount: count } : card
      })
    return json({ videos: merged.sort((a, b) => b.createdAt.localeCompare(a.createdAt)) })
  }

  /** 视频文件上传(mock):不落盘,只发一个伪 /media 路径,形状对齐 POST /api/v1/videos/upload。 */
  const handleUploadVideo = (body: Record<string, unknown>, init?: RequestInit) => {
    const student = currentLearnerStudent()
    if (!student) return json({ error: '未登录' }, 401)
    const fileName = String(body.fileName ?? '').trim()
    const mimeType = String(body.mimeType ?? '')
    if (!fileName) return json({ error: '缺少 fileName' }, 400)
    if (!['video/mp4', 'video/quicktime', 'video/webm'].includes(mimeType)) return json({ error: '仅支持 MP4、MOV 或 WebM 视频' }, 400)
    if (!body.base64) return json({ error: '缺少 base64 文件内容' }, 400)
    return replayOrRun(init, () => {
      const ext = mimeType === 'video/quicktime' ? '.mov' : mimeType === 'video/webm' ? '.webm' : '.mp4'
      return { status: 201, body: { media: { path: `/media/${student.id}/videos/${crypto.randomUUID()}${ext}`, kind: 'video', bytes: 1024 } } }
    })
  }

  /* ── P4b 视频档案 + 云端点评任务(mock,契约对齐 server/routes-videos.mjs) ── */

  type MockVideoMediaView = {
    id: string
    path: string
    bytes: number
    sha256: string
    mimeType: string
    state: string
    uploadedAt: string
    expiresAt: string | null
    cleanedAt: string | null
    cleanReason: string | null
  }
  type MockVideoReviewRow = {
    id: string
    reviewVersion: number
    status: string
    aiComment: string | null
    aiReview: MockTeacherVideoRow['aiReview']
    teacherComment: string | null
    learnerReadAt: string | null
    createdAt: string
  }
  type MockVideoJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'outcome-unknown' | 'cancelled'
  type MockVideoJobRow = {
    id: string
    videoId: string
    userId: string
    reviewVersion: number
    status: MockVideoJobStatus
    errorCode: string | null
    errorMessage: string | null
    resultReviewId: string | null
    idempotencyKey: string | null
    createdAt: string
    startedAt: string | null
    finishedAt: string | null
  }
  type MockVideoArchive = {
    id: string
    userId: string
    clientUploadId: string
    title: string
    scoreId: string | null
    createdAt: string
    media: MockVideoMediaView | null
    reviews: MockVideoReviewRow[]
    jobs: MockVideoJobRow[]
  }
  const videoArchives = new Map<string, MockVideoArchive>()
  /* P5:重复关联与隐藏点评(mock 镜像 server/routes-admin-videos.mjs) */
  const videoLinks = new Map<string, {
    id: string; primaryRef: string; duplicateRef: string; note: string | null
    createdBy: string | null; createdAt: string; revokedAt: string | null; revokedBy: string | null
  }>()
  const hiddenReviews = new Set<string>()

  /* P5b 内容注册表(mock 镜像 server/content.mjs + routes-admin-content.mjs) */
  type MockContentRow = {
    id: string; type: string; key: string; title: string
    payload: Record<string, unknown>; status: 'draft' | 'published' | 'disabled' | 'archived'
    version: number; createdBy: string | null; updatedBy: string | null; createdAt: string; updatedAt: string
  }
  const contentItems = new Map<string, MockContentRow>()
  const seedContent = (type: string, key: string, title: string, payload: Record<string, unknown>) => {
    const now = nowIso()
    const row: MockContentRow = {
      id: crypto.randomUUID(), type, key, title, payload, status: 'published',
      version: 1, createdBy: null, updatedBy: null, createdAt: now, updatedAt: now,
    }
    contentItems.set(row.id, row)
  }
  SHOP_ITEMS.forEach((item) => seedContent('shop-item', item.id, item.name, { kind: item.kind, price: item.price }))
  ;[
    { id: 'gift-snacks', name: '音乐能量零食盒', points: 120 },
    { id: 'gift-special-score', name: '兑换一首老师挑选的特别曲谱', points: 260 },
    { id: 'gift-blind-box', name: '音乐惊喜盲盒', points: 320 },
    { id: 'gift-milk-tea', name: '奶茶饮料兑换券', points: 180 },
  ].forEach((gift) => seedContent('gift-item', gift.id, gift.name, { points: gift.points }))
  POSTER_THEMES.forEach((theme) => seedContent('poster-theme', theme.id, theme.name, { style: theme.tagline }))
  ;[
    { id: 'single-note', name: '单音音高', description: '稳定命中谱面单音音高。' },
    { id: 'open-string', name: '空弦控制', description: '在旋律中清楚控制空弦。' },
    { id: 'chord-change', name: '和弦转换', description: '在不同和弦之间保持节拍。' },
  ].forEach((skill) => seedContent('skill-content', skill.id, skill.name, { description: skill.description }))
  const MOCK_CONTENT_TRANSITIONS: Record<string, string[]> = {
    draft: ['published', 'archived'],
    published: ['disabled', 'archived'],
    disabled: ['published', 'archived'],
    archived: ['disabled'],
  }
  const mockContentReferences = (type: string, key: string) => {
    const refs: Array<{ kind: string; count: number }> = []
    if (type === 'gift-item') {
      const n = adminRedemptions.size + [...teacherStudents.values()].reduce((sum, student) => sum + student.redemptions.filter((row) => row.itemId === key).length, 0)
      if (n > 0) refs.push({ kind: '兑换记录', count: n })
    } else if (type === 'shop-item') {
      const n = ledger.filter((row) => row.referenceId.startsWith(`purchase:${key}:`)).length + (inventory.has(key) ? 1 : 0)
      if (n > 0) refs.push({ kind: '购买流水', count: n })
    }
    return refs
  }
  /** 自动点评模式:设置后轮询到 queued/running 任务立即落终态(等价服务端执行器);null=任务停在 queued,由测试手动驱动。 */
  let autoVideoReview: { kind: 'succeed'; review: NonNullable<MockTeacherVideoRow['aiReview']> } | { kind: 'fail'; errorCode: string; errorMessage: string } | null = null

  const videoReviewView = (row: MockVideoReviewRow) => ({
    id: row.id, reviewVersion: row.reviewVersion, status: row.status,
    aiComment: row.aiComment, aiReview: row.aiReview, teacherComment: row.teacherComment,
    learnerReadAt: row.learnerReadAt, createdAt: row.createdAt,
  })
  const videoJobView = (job: MockVideoJobRow, review?: MockVideoReviewRow) => ({
    id: job.id, videoId: job.videoId, reviewVersion: job.reviewVersion, status: job.status,
    errorCode: job.errorCode, errorMessage: job.errorMessage, resultReviewId: job.resultReviewId,
    createdAt: job.createdAt, startedAt: job.startedAt, finishedAt: job.finishedAt,
    ...(review ? { review: videoReviewView(review) } : {}),
  })
  const videoArchiveCard = (archive: MockVideoArchive) => {
    const visible = archive.reviews.filter((row) => !hiddenReviews.has(row.id))
    const latest = visible[visible.length - 1] ?? null
    const latestJob = archive.jobs[archive.jobs.length - 1] ?? null
    return {
      id: archive.id, videoId: archive.id, clientUploadId: archive.clientUploadId,
      title: archive.title, scoreId: archive.scoreId, status: latest?.status ?? 'uploaded',
      filePath: archive.media && archive.media.state === 'available' ? archive.media.path : null,
      aiComment: latest?.aiComment ?? null, aiReview: latest?.aiReview ?? null, teacherComment: latest?.teacherComment ?? null,
      mediaState: archive.media ? archive.media.state : 'not-uploaded',
      mediaCleanedAt: null, learnerReadAt: latest?.learnerReadAt ?? null,
      createdAt: archive.createdAt, reviewCount: visible.length,
      latestReviewId: latest?.id ?? null,
      latestJob: latestJob ? videoJobView(latestJob) : null,
    }
  }
  const findVideoJob = (jobId: string) => {
    for (const archive of videoArchives.values()) {
      const job = archive.jobs.find((row) => row.id === jobId)
      if (job) return { archive, job }
    }
    return null
  }
  const settleVideoReviewJob = (archive: MockVideoArchive, job: MockVideoJobRow, outcome: NonNullable<typeof autoVideoReview>) => {
    if (job.status !== 'queued' && job.status !== 'running') return
    const now = nowIso()
    job.startedAt = job.startedAt ?? now
    job.finishedAt = now
    if (outcome.kind === 'succeed') {
      const review: MockVideoReviewRow = {
        id: crypto.randomUUID(), reviewVersion: job.reviewVersion, status: 'ai-reviewed',
        aiComment: outcome.review.summary, aiReview: outcome.review,
        teacherComment: null, learnerReadAt: null, createdAt: now,
      }
      archive.reviews.push(review)
      job.status = 'succeeded'
      job.resultReviewId = review.id
    } else {
      job.status = 'failed'
      job.errorCode = outcome.errorCode
      job.errorMessage = outcome.errorMessage
    }
  }

  /** POST /videos:有 clientUploadId 走新链路建档/打开档案;否则旧格式单条点评行(契约保留)。 */
  const handlePostVideo = (body: Record<string, unknown>, init?: RequestInit): Response => {
    const clientUploadId = typeof body.clientUploadId === 'string' ? body.clientUploadId.trim() : ''
    if (!clientUploadId) return handleSubmitMyVideo(body, init)
    const username = currentMockUsername()
    if (!username) return json({ error: '未登录' }, 401)
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(clientUploadId)) return json({ error: 'clientUploadId 需为 8-64 位字母、数字、下划线或短横线' }, 400)
    const title = String(body.title ?? '').trim() || '练习视频'
    const existing = [...videoArchives.values()].find((row) => row.userId === username && row.clientUploadId === clientUploadId)
    if (existing) return json({ video: videoArchiveCard(existing), existing: true })
    return replayOrRun(init, () => {
      const archive: MockVideoArchive = {
        id: crypto.randomUUID(), userId: username, clientUploadId, title,
        scoreId: body.scoreId ? String(body.scoreId) : null,
        createdAt: nowIso(), media: null, reviews: [], jobs: [],
      }
      videoArchives.set(archive.id, archive)
      return { status: 201, body: { video: videoArchiveCard(archive), existing: false } }
    })
  }

  /** PUT /videos/:id/media:二进制 body 在 init.body(Blob),content-type 走请求头。 */
  const handlePutVideoMedia = (id: string, init?: RequestInit) => {
    const username = currentMockUsername()
    const archive = videoArchives.get(id)
    if (!username || !archive || archive.userId !== username) return json({ error: '视频不存在' }, 404)
    const headers = (init?.headers ?? {}) as Record<string, string>
    const mimeType = String(headers['content-type'] ?? '')
    if (!['video/mp4', 'video/quicktime', 'video/webm'].includes(mimeType)) return json({ error: '仅支持 MP4、MOV 或 WebM 视频', code: 'bad-mime' }, 400)
    const blob = init?.body instanceof Blob ? init.body : null
    const bytes = blob?.size ?? 0
    if (bytes <= 0) return json({ error: '上传内容为空' }, 400)
    return replayOrRun(init, () => {
      const now = nowIso()
      const ext = mimeType === 'video/quicktime' ? '.mov' : mimeType === 'video/webm' ? '.webm' : '.mp4'
      const media: MockVideoMediaView = {
        id: crypto.randomUUID(), path: `/media/${username}/videos/${crypto.randomUUID()}${ext}`,
        bytes, sha256: `mock-sha256-${bytes}`, mimeType, state: 'available',
        uploadedAt: now, expiresAt: new Date(Date.now() + 7 * 86_400_000).toISOString(), cleanedAt: null, cleanReason: null,
      }
      archive.media = media
      return { status: 201, body: { video: videoArchiveCard(archive), media } }
    })
  }

  /** POST /videos/:id/reviews:幂等键重放 → replayed;同档案进行中 → deduped;无媒体 409。 */
  const handleCreateReviewJob = (id: string, init?: RequestInit) => {
    const username = currentMockUsername()
    const archive = videoArchives.get(id)
    if (!username || !archive || archive.userId !== username) return json({ error: '视频不存在' }, 404)
    const key = (init?.headers as Record<string, string> | undefined)?.['idempotency-key'] ?? null
    const replay = archive.jobs.find((job) => key !== null && job.idempotencyKey === key)
    if (replay) return json({ job: videoJobView(replay), replayed: true })
    const inflight = [...archive.jobs].reverse().find((job) => job.status === 'queued' || job.status === 'running')
    if (inflight) return json({ job: videoJobView(inflight), deduped: true })
    if (!archive.media || archive.media.state !== 'available') return json({ error: '请先上传视频文件，再提交点评', code: 'media-missing' }, 409)
    const now = nowIso()
    const job: MockVideoJobRow = {
      id: crypto.randomUUID(), videoId: archive.id, userId: username,
      reviewVersion: archive.reviews.length + 1, status: 'queued',
      errorCode: null, errorMessage: null, resultReviewId: null, idempotencyKey: key,
      createdAt: now, startedAt: null, finishedAt: null,
    }
    archive.jobs.push(job)
    return json({ job: videoJobView(job) }, 202)
  }

  const handleGetReviewJob = (id: string) => {
    const username = currentMockUsername()
    const found = findVideoJob(id)
    if (!found || !username || found.archive.userId !== username) return json({ error: '任务不存在' }, 404)
    if (autoVideoReview) settleVideoReviewJob(found.archive, found.job, autoVideoReview)
    const review = found.job.resultReviewId ? found.archive.reviews.find((row) => row.id === found.job.resultReviewId) : undefined
    return json({ job: videoJobView(found.job, review) })
  }

  const handleCancelReviewJob = (id: string) => {
    const username = currentMockUsername()
    const found = findVideoJob(id)
    if (!found || !username || found.archive.userId !== username) return json({ error: '任务不存在' }, 404)
    const { job } = found
    if (job.status === 'queued') {
      job.status = 'cancelled'
      job.finishedAt = nowIso()
      return json({ job: videoJobView(job) })
    }
    if (job.status === 'running') return json({ error: '任务正在调用 Kimi，无法保证取消计费；你可以停止等待，结果出来后仍会保存', code: 'job-running' }, 409)
    return json({ error: '任务已结束，无法取消', code: 'job-finished' }, 409)
  }

  /** POST /videos/:id/read:档案最新一版点评标记已读(旧行 id 由用例自行覆盖)。 */
  const handleMyVideoRead = (id: string, init?: RequestInit) => {
    const username = currentMockUsername()
    const archive = videoArchives.get(id)
    if (!archive || !username || archive.userId !== username) return json({ error: '视频不存在' }, 404)
    const latest = archive.reviews[archive.reviews.length - 1]
    if (!latest) return json({ error: '视频不存在' }, 404)
    return replayOrRun(init, () => {
      latest.learnerReadAt = nowIso()
      return { status: 200, body: { video: { id: archive.id, learnerReadAt: latest.learnerReadAt } } }
    })
  }

  const handleReferenceVideoList = (query: URLSearchParams) => {
    const techniqueId = query.get('techniqueId')
    const rows = (techniqueId ? referenceVideos.filter((row) => row.techniqueId === techniqueId) : referenceVideos)
    return json({
      referenceVideos: [...rows].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, 100)
        .map((row) => ({ id: row.id, techniqueId: row.techniqueId, title: row.title, filePath: row.filePath, createdAt: row.createdAt })),
    })
  }

  /** P9 路由分发;path 可能带查询串(mockAuth 原样透传),先拆开再匹配。未命中返回 undefined。 */
  const handleTeacherRoutes = (path: string, method: string, body: Record<string, unknown>, init?: RequestInit): Response | undefined => {
    const queryIndex = path.indexOf('?')
    const pathname = queryIndex >= 0 ? path.slice(0, queryIndex) : path
    const query = new URLSearchParams(queryIndex >= 0 ? path.slice(queryIndex + 1) : '')
    const inScope = pathname.startsWith(`${API_BASE}/teacher/`)
      || pathname === `${API_BASE}/assignments` || pathname.startsWith(`${API_BASE}/assignments/`)
      || pathname === `${API_BASE}/videos` || pathname.startsWith(`${API_BASE}/videos/`)
      || pathname === `${API_BASE}/videos/upload` || pathname === `${API_BASE}/reference-videos`
      || pathname.startsWith(`${API_BASE}/video-review-jobs/`)
    if (!inScope) return undefined
    if (pathname === `${API_BASE}/videos/upload` && method === 'POST') return handleUploadVideo(body, init)
    /* P4b 视频档案与点评任务(先于通用 /videos 匹配) */
    const videoMediaPut = new RegExp(`^${API_BASE}/videos/([^/]+)/media$`).exec(pathname)
    if (videoMediaPut && method === 'PUT') return handlePutVideoMedia(decodeURIComponent(videoMediaPut[1]), init)
    const videoReviewsPost = new RegExp(`^${API_BASE}/videos/([^/]+)/reviews$`).exec(pathname)
    if (videoReviewsPost && method === 'POST') return handleCreateReviewJob(decodeURIComponent(videoReviewsPost[1]), init)
    const myVideoRead = new RegExp(`^${API_BASE}/videos/([^/]+)/read$`).exec(pathname)
    if (myVideoRead && method === 'POST') return handleMyVideoRead(decodeURIComponent(myVideoRead[1]), init)
    const reviewJobCancel = new RegExp(`^${API_BASE}/video-review-jobs/([^/]+)/cancel$`).exec(pathname)
    if (reviewJobCancel && method === 'POST') return handleCancelReviewJob(decodeURIComponent(reviewJobCancel[1]))
    const reviewJobGet = new RegExp(`^${API_BASE}/video-review-jobs/([^/]+)$`).exec(pathname)
    if (reviewJobGet && method === 'GET') return handleGetReviewJob(decodeURIComponent(reviewJobGet[1]))
    if (pathname === `${API_BASE}/teacher/students` && method === 'GET') return handleTeacherStudentsList()
    const studentDetail = new RegExp(`^${API_BASE}/teacher/students/([^/]+)$`).exec(pathname)
    if (studentDetail && method === 'GET') return handleTeacherStudentDetail(decodeURIComponent(studentDetail[1]))
    const studentShowcase = new RegExp(`^${API_BASE}/teacher/students/([^/]+)/(characters|daily-knowledge-cards|collection)$`).exec(pathname)
    if (studentShowcase && method === 'GET') {
      const showcaseId = decodeURIComponent(studentShowcase[1])
      if (studentShowcase[2] === 'characters') return handleTeacherStudentCharacters(showcaseId)
      if (studentShowcase[2] === 'daily-knowledge-cards') return handleTeacherStudentDailyKnowledgeCards(showcaseId)
      return handleTeacherStudentCollection(showcaseId)
    }
    if (pathname === `${API_BASE}/teacher/todos` && method === 'GET') return handleTeacherTodos()
    if (pathname === `${API_BASE}/teacher/activity` && method === 'GET') return handleTeacherActivity(query)
    if (pathname === `${API_BASE}/teacher/assignment-options` && method === 'GET') return handleTeacherAssignmentOptions(query)
    if (pathname === `${API_BASE}/teacher/assignments` && method === 'POST') return handleTeacherAssign(body, init)
    if (pathname === `${API_BASE}/teacher/assignments/batch` && method === 'POST') return handleTeacherBatchAssign(body, init)
    const patchAssignment = new RegExp(`^${API_BASE}/teacher/assignments/([^/]+)$`).exec(pathname)
    if (patchAssignment && method === 'PATCH') return handleTeacherPatchAssignment(patchAssignment[1], body, init)
    const duplicateAssignment = new RegExp(`^${API_BASE}/teacher/assignments/([^/]+)/duplicate$`).exec(pathname)
    if (duplicateAssignment && method === 'POST') return handleTeacherDuplicateAssignment(duplicateAssignment[1], init)
    if (pathname === `${API_BASE}/teacher/ratings/preview` && method === 'GET') return handleRatingPreviewMock(query)
    if (pathname === `${API_BASE}/teacher/ratings` && method === 'POST') return handleTeacherRate(body, init)
    const retryAward = new RegExp(`^${API_BASE}/teacher/ratings/([^/]+)/retry-award$`).exec(pathname)
    if (retryAward && method === 'POST') return handleTeacherRetryAward(retryAward[1], init)
    if (pathname === `${API_BASE}/teacher/videos` && method === 'GET') return handleTeacherVideosList()
    const videoRead = new RegExp(`^${API_BASE}/teacher/videos/([^/]+)/read$`).exec(pathname)
    if (videoRead && method === 'POST') return handleTeacherVideoRead(videoRead[1], init)
    if (pathname === `${API_BASE}/teacher/comments` && method === 'POST') return handleTeacherComment(body, init)
    if (pathname === `${API_BASE}/teacher/reference-videos` && method === 'POST') return handleTeacherReferenceVideo(body, init)
    if (pathname === `${API_BASE}/teacher/reference-videos/upload` && method === 'POST') return handleTeacherReferenceVideoUpload(body, init)
    if (pathname === `${API_BASE}/assignments` && method === 'GET') return handleMyAssignments()
    const completeAssignment = new RegExp(`^${API_BASE}/assignments/([^/]+)/complete$`).exec(pathname)
    if (completeAssignment && method === 'POST') return handleCompleteMyAssignment(completeAssignment[1], init)
    if (pathname === `${API_BASE}/videos` && method === 'POST') return handlePostVideo(body, init)
    if (pathname === `${API_BASE}/videos` && method === 'GET') return handleMyVideos()
    if (pathname === `${API_BASE}/reference-videos` && method === 'GET') return handleReferenceVideoList(query)
    return undefined
  }

  /* ── P9 测试驱动(seed) ── */

  /** 注册一名「已分配给老师」的学员(等价 teacher_students 有效关系 + learner_profiles)。 */
  const seedTeacherStudent = (username: string, options: { displayName?: string; status?: string; timezone?: string; worldId?: string; worldName?: string } = {}) => {
    const rec: MockTeacherStudent = {
      id: studentIdOf(username),
      username,
      displayName: options.displayName ?? username,
      status: options.status ?? 'active',
      timezone: options.timezone ?? timezone,
      sessions: [], checkins: [], scores: [], ratings: [], assignments: [], videos: [], chests: [], redemptions: [],
      world: options.worldId ? { worldId: options.worldId, generationVersion: 1, ...(options.worldName ? { worldName: options.worldName } : {}) } : null,
      showcaseCharacters: null, showcaseDailyKnowledgeCards: null, showcaseCollection: null,
      awards: new Map(), bonusPoints: 0,
    }
    teacherStudents.set(rec.id, rec)
    return rec
  }
  /** 种一条该学员的练习会话(默认此刻;影响今日/本周分钟与「今日未练习」桶)。 */
  const seedTeacherSession = (username: string, input: { seconds: number; startedAt?: string; scoreId?: string | null; source?: string }) => {
    const student = teacherStudents.get(studentIdOf(username))
    if (!student) throw new Error(`先 seedTeacherStudent('${username}')`)
    const startedAt = input.startedAt ?? nowIso()
    const row: MockTeacherSession = {
      id: crypto.randomUUID(), scoreId: input.scoreId ?? null, startedAt,
      endedAt: new Date(Date.parse(startedAt) + input.seconds * 1000).toISOString(),
      seconds: input.seconds, source: input.source ?? 'timer',
    }
    student.sessions.push(row)
    return row
  }
  const seedTeacherCheckin = (username: string, date: string, minutes = 30) => {
    const student = teacherStudents.get(studentIdOf(username))
    if (!student) throw new Error(`先 seedTeacherStudent('${username}')`)
    const row: CheckinRow = { date, source: 'timer', minutes, created_at: nowIso() }
    student.checkins.push(row)
    return row
  }
  const seedTeacherScore = (username: string, input: { title: string; isCurrent?: boolean }) => {
    const student = teacherStudents.get(studentIdOf(username))
    if (!student) throw new Error(`先 seedTeacherStudent('${username}')`)
    if (input.isCurrent) for (const score of student.scores) score.isCurrent = false
    const row: MockStudentScoreRow = {
      id: crypto.randomUUID(), title: input.title, scoreKey: `key-${input.title}`,
      version: 1, isCurrent: input.isCurrent === true, createdAt: nowIso(),
    }
    student.scores.push(row)
    return row
  }
  const seedTeacherVideo = (username: string, input: { title?: string; status?: string; aiComment?: string | null; aiReview?: MockTeacherVideoRow['aiReview']; teacherComment?: string | null; filePath?: string | null } = {}) => {
    const student = teacherStudents.get(studentIdOf(username))
    if (!student) throw new Error(`先 seedTeacherStudent('${username}')`)
    const now = nowIso()
    const row: MockTeacherVideoRow = {
      id: crypto.randomUUID(), userId: student.id, title: input.title ?? `${username} 的练习视频`,
      status: input.status ?? 'submitted', filePath: input.filePath ?? null,
      aiComment: input.aiComment ?? null, aiReview: input.aiReview ?? null, teacherComment: input.teacherComment ?? null,
      createdAt: now, updatedAt: now,
    }
    student.videos.push(row)
    return row
  }
  /** 种一条评级历史;alreadyAwarded=true 时同时把奖励引用标记为已入账(同级复评场景的已发奖口径)。 */
  const seedTeacherRating = (username: string, techniqueId: string, tier: string, options: { note?: string; alreadyAwarded?: boolean; ratedAt?: string } = {}) => {
    const student = teacherStudents.get(studentIdOf(username))
    if (!student) throw new Error(`先 seedTeacherStudent('${username}')`)
    const row: MockTeacherRatingRow = {
      id: crypto.randomUUID(), studentId: student.id, teacherId: studentIdOf('laoshi'),
      techniqueId, tier, note: options.note ?? null, ratedAt: options.ratedAt ?? nowIso(),
    }
    student.ratings.push(row)
    if (options.alreadyAwarded) student.awards.set(`teacher-rating:${techniqueId}:${tier}`, TEACHER_TIER_POINTS[tier])
    return row
  }
  const seedTeacherRedemption = (username: string, input: { itemId: string; points?: number; status?: 'pending' | 'done' }) => {
    const student = teacherStudents.get(studentIdOf(username))
    if (!student) throw new Error(`先 seedTeacherStudent('${username}')`)
    const row: MockRedemptionRow = { id: crypto.randomUUID(), itemId: input.itemId, points: input.points ?? 100, status: input.status ?? 'pending', createdAt: nowIso() }
    student.redemptions.push(row)
    return row
  }
  const seedTeacherChest = (username: string, input: { date: string; status?: string; reward?: MockChestReward | null }) => {
    const student = teacherStudents.get(studentIdOf(username))
    if (!student) throw new Error(`先 seedTeacherStudent('${username}')`)
    const row = { date: input.date, status: input.status ?? 'opened', reward: input.reward ?? null, openedAt: nowIso() }
    student.chests.push(row)
    return row
  }
  /* P8 三视图测试驱动:直接设定学员的角色/每日知识卡/收藏只读数据。 */
  const seedTeacherCharacters = (username: string, result: CharacterListResult) => {
    const student = teacherStudents.get(studentIdOf(username))
    if (!student) throw new Error(`先 seedTeacherStudent('${username}')`)
    student.showcaseCharacters = result
  }
  const seedTeacherDailyKnowledgeCards = (username: string, cards: DailyKnowledgeCardView[]) => {
    const student = teacherStudents.get(studentIdOf(username))
    if (!student) throw new Error(`先 seedTeacherStudent('${username}')`)
    student.showcaseDailyKnowledgeCards = cards
  }
  const seedTeacherCollection = (username: string, overview: CollectionOverview) => {
    const student = teacherStudents.get(studentIdOf(username))
    if (!student) throw new Error(`先 seedTeacherStudent('${username}')`)
    student.showcaseCollection = overview
  }
  /** 模拟「评级已保存但发奖异常」(rewardPending);置回 false 后 retry-award 可补发成功。 */
  const setTeacherAwardFailure = (fail: boolean) => {
    failTeacherAwards = fail
  }

  /* ── P10 管理后台端点(契约镜像 server/routes-admin.mjs + routes-admin-p10.mjs) ──
     与真实服务端差异:admin 角色校验由 server 侧测试兜底;mock 按会话用户名推 id(mock-<username>)。
     状态码口径与服务端对齐:self 停用/删除 409、最后一名管理员 409、兑换状态机 409、
     恢复需 confirm:'RESTORE'、归档超期恢复 410;Key 只回脱敏末四位。 */

  type MockAdminUser = {
    id: string
    username: string
    displayName: string
    status: 'active' | 'disabled' | 'deleted'
    roles: string[]
    createdAt: string
  }
  type MockAdminSession = { hash: string; createdAt: string; expiresAt: string; current: boolean }
  type MockAdminRelation = { teacherId: string; studentId: string; status: 'active' | 'revoked'; assignedAt: string; revokedAt: string | null }
  type MockAdminAssetTask = {
    id: string; userId: string; username: string; kind: string; variant: string; status: string
    retryCount: number; errorCode: string | null; errorMessage: string | null
    provider: string | null; model: string | null
    promptTokens: number | null; completionTokens: number | null; tokens: number | null
    startedAt: string | null; finishedAt: string | null; createdAt: string; updatedAt: string
  }
  type MockAdminLedgerRow = { id: string; userId: string; type: string; amount: number; referenceId: string; createdAt: string }
  type MockAdminChestRow = { id: string; userId: string; date: string; status: string; reward: MockChestReward | null; createdAt: string; openedAt: string | null }
  type MockAdminRedemptionStatus = 'pending' | 'approved' | 'fulfilled' | 'cancelled' | 'refunded'
  type MockAdminRedemption = { id: string; userId: string; itemId: string; name: string | null; points: number; status: MockAdminRedemptionStatus; createdAt: string; updatedAt: string }
  type MockAdminAuditRow = { id: string; action: string; targetUserId: string | null; payload: Record<string, unknown>; createdAt: string; actorUsername: string; actorUserId?: string; actorDisplayName?: string }
  type MockAdminKimiCall = {
    id: string; userId: string | null; assetId: string | null; provider: 'kimi' | 'minimax'; model: string | null; modelVersion: string | null
    promptTokens: number; completionTokens: number; totalTokens: number; costEstimate: number | null
    status: string; errorCode: string | null; errorMessage: string | null; createdAt: string
  }
  type MockAdminBackup = { id: string; path: string; bytes: number; kind: string; createdAt: string; actor: string | null; name: string; status: 'available' | 'missing' }
  type MockAdminCycleCounts = { checkins: number; practiceSessions: number; pointLedger: number; chests: number }
  type MockAdminCycle = { id: string; cycleNo: number; status: 'archived' | 'restored'; counts: MockAdminCycleCounts; rangeStart: string; rangeEnd: string; archivedAt: string; restoreDeadline: string }

  const adminUsers = new Map<string, MockAdminUser>()
  const adminSessions = new Map<string, MockAdminSession[]>()
  const adminRelations: MockAdminRelation[] = []
  const adminAssetTasks = new Map<string, MockAdminAssetTask>()
  let adminLimits = { dailyMaxTasks: 20, monthlyTokenBudget: 2_000_000, perTaskMaxTokens: 8_000, concurrency: 2, maxRetries: 3 }
  const adminLedger: MockAdminLedgerRow[] = []
  const adminChests: MockAdminChestRow[] = []
  const adminRedemptions = new Map<string, MockAdminRedemption>()
  const adminInventory = new Map<string, Array<{ itemId: string; name: string | null; acquiredAt: string }>>()
  const adminAudit: MockAdminAuditRow[] = []
  const adminKimiCalls: MockAdminKimiCall[] = []
  const adminBackups: MockAdminBackup[] = []
  let kimiEnvKey: string | null = null
  let kimiDbKey: string | null = null
  /* MiniMax mirrors the server-side source precedence for system-health and
     config UI tests; no plaintext value is ever returned to the client. */
  let minimaxEnvKey: string | null = null
  let minimaxDbKey: string | null = null
  const adminCycles = new Map<string, MockAdminCycle[]>()
  const adminCycleData = new Map<string, MockAdminCycleCounts>()

  const seedAdminUser = (username: string, options: { displayName?: string; roles?: string[]; status?: MockAdminUser['status'] } = {}) => {
    const record: MockAdminUser = {
      id: studentIdOf(username),
      username,
      displayName: options.displayName ?? username,
      status: options.status ?? 'active',
      roles: options.roles ?? ['learner'],
      createdAt: nowIso(),
    }
    adminUsers.set(record.id, record)
    return record
  }
  /* 与 mockAuth/服务端种子一致的默认四账号 */
  seedAdminUser('ken', { displayName: 'Ken（演示）', roles: ['learner', 'admin'] })
  seedAdminUser('laoshi', { displayName: '老师', roles: ['teacher'] })
  seedAdminUser('test', { displayName: '测试学员', roles: ['learner'] })
  seedAdminUser('admin', { displayName: '系统管理员', roles: ['admin'] })

  const adminWriteAudit = (action: string, targetUserId: string | null, payload: Record<string, unknown> = {}) => {
    adminAudit.push({ id: crypto.randomUUID(), action, targetUserId, payload, createdAt: nowIso(), actorUsername: currentMockUsername() ?? 'admin' })
  }
  const adminPointsOf = (userId: string) => adminLedger.filter((row) => row.userId === userId).reduce((sum, row) => sum + row.amount, 0)
  const adminUserView = (user: MockAdminUser) => ({
    id: user.id,
    username: user.username,
    displayName: user.displayName,
    role: user.roles[0] ?? 'learner',
    status: user.status,
    createdAt: user.createdAt,
    points: adminPointsOf(user.id),
    totalSeconds: 0,
    roles: [...user.roles],
  })
  const adminUsernameOf = (userId: string) => adminUsers.get(userId)?.username ?? null

  const seedAdminSession = (username: string, options: { current?: boolean } = {}) => {
    const userId = studentIdOf(username)
    const row: MockAdminSession = { hash: crypto.randomUUID(), createdAt: nowIso(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), current: options.current === true }
    const list = adminSessions.get(userId) ?? []
    list.push(row)
    adminSessions.set(userId, list)
    return row
  }

  const seedAdminAssetTask = (input: { username: string; kind?: string; variant?: string; status?: string; errorCode?: string; errorMessage?: string; model?: string; promptTokens?: number; completionTokens?: number; durationMs?: number }) => {
    const userId = studentIdOf(input.username)
    const now = nowIso()
    const startedAt = input.durationMs !== undefined ? new Date(Date.now() - input.durationMs).toISOString() : null
    const row: MockAdminAssetTask = {
      id: crypto.randomUUID(), userId, username: input.username,
      kind: input.kind ?? 'equipment', variant: input.variant ?? 'item-1', status: input.status ?? 'failed',
      retryCount: 0, errorCode: input.errorCode ?? null, errorMessage: input.errorMessage ?? null,
      provider: 'kimi', model: input.model ?? 'kimi-k2-test',
      promptTokens: input.promptTokens ?? null, completionTokens: input.completionTokens ?? null,
      tokens: input.promptTokens !== undefined || input.completionTokens !== undefined ? (input.promptTokens ?? 0) + (input.completionTokens ?? 0) : null,
      startedAt, finishedAt: startedAt ? now : null, createdAt: now, updatedAt: now,
    }
    adminAssetTasks.set(row.id, row)
    return row
  }

  const seedAdminRedemption = (username: string, input: { itemId: string; name?: string; points?: number; status?: MockAdminRedemptionStatus }) => {
    const now = nowIso()
    const row: MockAdminRedemption = {
      id: crypto.randomUUID(), userId: studentIdOf(username), itemId: input.itemId, name: input.name ?? null,
      points: input.points ?? 100, status: input.status ?? 'pending', createdAt: now, updatedAt: now,
    }
    adminRedemptions.set(row.id, row)
    return row
  }

  const seedAdminLedger = (username: string, input: { type?: string; amount: number }) => {
    const row: MockAdminLedgerRow = { id: crypto.randomUUID(), userId: studentIdOf(username), type: input.type ?? 'bonus', amount: input.amount, referenceId: `seed:${crypto.randomUUID()}`, createdAt: nowIso() }
    adminLedger.push(row)
    return row
  }
  const seedAdminChest = (username: string, input: { date?: string; status?: string; reward?: MockChestReward | null } = {}) => {
    const row: MockAdminChestRow = { id: crypto.randomUUID(), userId: studentIdOf(username), date: input.date ?? nowIso().slice(0, 10), status: input.status ?? 'opened', reward: input.reward ?? null, createdAt: nowIso(), openedAt: input.status === 'earned' ? null : nowIso() }
    adminChests.push(row)
    return row
  }
  const seedAdminInventory = (username: string, itemId: string, name: string | null = null) => {
    const userId = studentIdOf(username)
    const list = adminInventory.get(userId) ?? []
    list.push({ itemId, name, acquiredAt: nowIso() })
    adminInventory.set(userId, list)
  }
  const seedAdminKimiCall = (input: { username?: string; provider?: 'kimi' | 'minimax'; status?: string; model?: string; totalTokens?: number; errorCode?: string; errorMessage?: string } = {}) => {
    const provider = input.provider ?? 'kimi'
    const model = input.model ?? (provider === 'minimax' ? 'image-01-live' : 'kimi-k2-test')
    const row: MockAdminKimiCall = {
      id: crypto.randomUUID(), userId: input.username ? studentIdOf(input.username) : null, assetId: null,
      provider, model, modelVersion: model,
      promptTokens: 10, completionTokens: 20, totalTokens: input.totalTokens ?? 30, costEstimate: null,
      status: input.status ?? 'succeeded', errorCode: input.errorCode ?? null, errorMessage: input.errorMessage ?? null, createdAt: nowIso(),
    }
    adminKimiCalls.push(row)
    return row
  }
  const seedAdminCycleData = (username: string, counts: Partial<MockAdminCycleCounts>) => {
    adminCycleData.set(studentIdOf(username), { checkins: 0, practiceSessions: 0, pointLedger: 0, chests: 0, ...counts })
  }
  const setAdminKimiEnvKey = (key: string | null) => { kimiEnvKey = key }
  const setAdminMinimaxEnvKey = (key: string | null) => { minimaxEnvKey = key }

  const ADMIN_CANCELLABLE = ['queued', 'pending', 'running', 'generating']
  const ADMIN_REDEMPTION_TRANSITIONS: Record<MockAdminRedemptionStatus, MockAdminRedemptionStatus[]> = {
    pending: ['approved', 'cancelled'],
    approved: ['fulfilled', 'cancelled'],
    fulfilled: [],
    cancelled: [],
    refunded: [],
  }
  const ADMIN_REFUNDABLE: MockAdminRedemptionStatus[] = ['pending', 'approved', 'cancelled']

  /* P3 配置中心 mock 状态:必须在闭包层(handleAdminRoutes 每请求调用,不能在里面声明) */
  const configPublished = new Map<string, { value: unknown; updatedAt: string; updatedBy: string }>()
  const configHistoryRows: Array<{ revision: number; key: string; value: unknown; changedBy: string | null; changedAt: string }> = []
  let configRevision = 0
  let configSecretKey: string | null = null

  /* P5c 受控运维 mock 状态(规格 §4.4) */
  const adminOps = { aiPaused: false, maintenance: false }

  const handleAdminRoutes = (path: string, method: string, body: Record<string, unknown>): Response | undefined => {
    const queryIndex = path.indexOf('?')
    const pathname = queryIndex >= 0 ? path.slice(0, queryIndex) : path
    const query = new URLSearchParams(queryIndex >= 0 ? path.slice(queryIndex + 1) : '')
    if (!pathname.startsWith(`${API_BASE}/admin/`)) return undefined
    const selfUserId = () => {
      const username = currentMockUsername()
      return username ? studentIdOf(username) : null
    }
    const findAdminUser = (id: string) => adminUsers.get(id) ?? null

    /* ── P5 视频与点评(规格 §3.3 + §5.2) ── */
    const adminVideoRow = (archive: MockVideoArchive) => {
      const latest = archive.reviews[archive.reviews.length - 1] ?? null
      const latestJob = archive.jobs[archive.jobs.length - 1] ?? null
      return {
        kind: 'archive', ref: `video:${archive.id}`, id: archive.id,
        userId: archive.userId, username: archive.userId, displayName: archive.userId,
        title: archive.title, scoreId: archive.scoreId, scoreTitle: null,
        createdAt: archive.createdAt,
        mediaState: archive.media ? archive.media.state : 'not-uploaded',
        aiStatus: latestJob?.status ?? 'none',
        teacherStatus: archive.reviews.some((row) => row.teacherComment) ? 'commented' : 'none',
        reviewCount: archive.reviews.length,
        latestSummary: latest?.aiComment ?? null,
        linkedDuplicateCount: 0,
      }
    }
    const activeVideoLinks = () => [...videoLinks.values()].filter((link) => !link.revokedAt)

    if (pathname === `${API_BASE}/admin/videos/duplicates` && method === 'GET') {
      const candidates: Array<{ reasons: string[]; a: ReturnType<typeof adminVideoRow>; b: ReturnType<typeof adminVideoRow> }> = []
      const linkedPairs = new Set(activeVideoLinks().flatMap((link) => [
        `${link.primaryRef}|${link.duplicateRef}`, `${link.duplicateRef}|${link.primaryRef}`,
      ]))
      const rows = [...videoArchives.values()]
      for (let i = 0; i < rows.length; i += 1) {
        for (let j = i + 1; j < rows.length; j += 1) {
          const a = rows[i]
          const b = rows[j]
          if (a.userId !== b.userId) continue
          if (linkedPairs.has(`video:${a.id}|video:${b.id}`)) continue
          const summaryA = a.reviews[a.reviews.length - 1]?.aiComment ?? null
          const summaryB = b.reviews[b.reviews.length - 1]?.aiComment ?? null
          if (a.title === b.title && summaryA && summaryA === summaryB) {
            candidates.push({ reasons: ['same-name-summary'], a: adminVideoRow(a), b: adminVideoRow(b) })
          }
        }
      }
      return json({ candidates, links: [...videoLinks.values()].map((link) => ({ ...link })) })
    }
    if (pathname === `${API_BASE}/admin/videos` && method === 'GET') {
      const folded = new Map(activeVideoLinks().map((link) => [link.duplicateRef, link.primaryRef]))
      const linkCount = new Map<string, number>()
      for (const link of activeVideoLinks()) linkCount.set(link.primaryRef, (linkCount.get(link.primaryRef) ?? 0) + 1)
      let rows = [...videoArchives.values()].map(adminVideoRow)
        .filter((row) => !folded.has(row.ref))
        .map((row) => ({ ...row, linkedDuplicateCount: linkCount.get(row.ref) ?? 0 }))
      const q = (query.get('q') ?? '').toLowerCase()
      if (q) rows = rows.filter((row) => row.title.toLowerCase().includes(q) || row.username.toLowerCase().includes(q))
      const ms = query.get('mediaState') ?? ''
      if (ms) rows = rows.filter((row) => row.mediaState === ms)
      const as = query.get('aiStatus') ?? ''
      if (as) rows = rows.filter((row) => row.aiStatus === as)
      const ts = query.get('teacherStatus') ?? ''
      if (ts) rows = rows.filter((row) => row.teacherStatus === ts)
      rows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      const page = Math.max(1, Number(query.get('page') ?? 1) || 1)
      const pageSize = Math.min(100, Math.max(1, Number(query.get('pageSize') ?? 20) || 20))
      return json({ videos: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize })
    }
    const adminVideoMatch = new RegExp(`^${API_BASE}/admin/videos/([^/]+)(?:/(re-review))?$`).exec(pathname)
    if (adminVideoMatch) {
      const videoId = decodeURIComponent(adminVideoMatch[1])
      const archive = videoArchives.get(videoId)
      if (!archive) return json({ error: '视频不存在' }, 404)
      if (adminVideoMatch[2] === 're-review' && method === 'POST') {
        const inflight = archive.jobs.find((job) => job.status === 'queued' || job.status === 'running')
        if (inflight) return json({ job: videoJobView(inflight), deduped: true })
        if (!archive.media || archive.media.state !== 'available') return json({ error: '媒体不可用，无法重新点评', code: 'media-missing' }, 409)
        const job: MockVideoJobRow = {
          id: crypto.randomUUID(), videoId: archive.id, userId: archive.userId, reviewVersion: archive.reviews.length + 1,
          status: 'queued', errorCode: null, errorMessage: null, resultReviewId: null,
          idempotencyKey: `admin-rereview:${crypto.randomUUID()}`, createdAt: nowIso(), startedAt: null, finishedAt: null,
        }
        archive.jobs.push(job)
        adminWriteAudit('admin.video-rereview', archive.userId, { videoId: archive.id, jobId: job.id })
        if (autoVideoReview) settleVideoReviewJob(archive, job, autoVideoReview)
        return json({ job: videoJobView(job) }, 202)
      }
      if (method === 'GET') {
        return json({
          video: adminVideoRow(archive),
          media: archive.media,
          reviews: archive.reviews.map((row) => ({
            ...videoReviewView(row),
            teacherId: null,
            hiddenAt: hiddenReviews.has(row.id) ? nowIso() : null,
            hiddenBy: hiddenReviews.has(row.id) ? 'admin' : null,
          })),
          jobs: archive.jobs.map((job) => videoJobView(job)),
          links: [...videoLinks.values()].filter((link) => link.primaryRef === `video:${archive.id}` || link.duplicateRef === `video:${archive.id}`),
        })
      }
    }
    /* 上传记录(镜像 routes-admin-videos.mjs handleAdminListMedia):media_files 只读列表 */
    if (pathname === `${API_BASE}/admin/media` && method === 'GET') {
      type MediaRow = {
        id: string; userId: string; username: string; kind: string; path: string; bytes: number
        sha256: string | null; mimeType: string; state: string; uploadedAt: string
        expiresAt: string | null; cleanedAt: string | null; cleanReason: string | null
        video: { id: string; title: string } | null
      }
      let rows: MediaRow[] = [...videoArchives.values()]
        .filter((archive) => archive.media !== null)
        .map((archive) => ({
          id: archive.media!.id, userId: archive.userId, username: archive.userId,
          kind: 'practice-video', path: archive.media!.path, bytes: archive.media!.bytes,
          sha256: archive.media!.sha256, mimeType: archive.media!.mimeType, state: archive.media!.state,
          uploadedAt: archive.media!.uploadedAt, expiresAt: archive.media!.expiresAt,
          cleanedAt: archive.media!.cleanedAt, cleanReason: archive.media!.cleanReason,
          video: { id: archive.id, title: archive.title },
        }))
      const q = (query.get('q') ?? '').toLowerCase()
      if (q) rows = rows.filter((row) => row.path.toLowerCase().includes(q) || row.username.toLowerCase().includes(q) || (row.video?.title ?? '').toLowerCase().includes(q))
      const userId = query.get('userId') ?? ''
      if (userId) rows = rows.filter((row) => row.userId === userId)
      const state = query.get('state') ?? ''
      if (state) rows = rows.filter((row) => row.state === state)
      rows.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt) || b.id.localeCompare(a.id))
      const page = Math.max(1, Number(query.get('page') ?? 1) || 1)
      const pageSize = Math.min(100, Math.max(1, Number(query.get('pageSize') ?? 20) || 20))
      return json({ items: rows.slice((page - 1) * pageSize, page * pageSize), total: rows.length, page, pageSize })
    }
    /* 批量关联(镜像 handleAdminCreateLinksBatch):须在单条 video-links POST 之前注册 */
    if (pathname === `${API_BASE}/admin/video-links/batch` && method === 'POST') {
      const primaryRef = String(body.primaryRef ?? '')
      const primaryMatch = /^video:(.+)$/.exec(primaryRef)
      if (!primaryMatch || !videoArchives.has(primaryMatch[1])) {
        return json({ error: 'primaryRef 应为存在的 video:<id> 或 review:<id>' }, 400)
      }
      const duplicateRefs = [...new Set(Array.isArray(body.duplicateRefs) ? body.duplicateRefs.map((ref) => String(ref)) : [])]
      if (duplicateRefs.length === 0 || duplicateRefs.length > 50) return json({ error: 'duplicateRefs 需为 1-50 个 ref' }, 400)
      const note = body.note ? String(body.note) : null
      const links: Array<Record<string, unknown>> = []
      const deduped: string[] = []
      const skipped: Array<{ ref: string; reason: string }> = []
      for (const duplicateRef of duplicateRefs) {
        if (duplicateRef === primaryRef) { skipped.push({ ref: duplicateRef, reason: '不能把记录关联到自己' }); continue }
        const dupMatch = /^video:(.+)$/.exec(duplicateRef)
        if (!dupMatch || !videoArchives.has(dupMatch[1])) { skipped.push({ ref: duplicateRef, reason: '记录不存在' }); continue }
        const existing = activeVideoLinks().find((link) =>
          (link.primaryRef === primaryRef && link.duplicateRef === duplicateRef)
          || (link.primaryRef === duplicateRef && link.duplicateRef === primaryRef))
        if (existing) { deduped.push(duplicateRef); continue }
        const link = {
          id: crypto.randomUUID(), primaryRef, duplicateRef, note,
          createdBy: currentMockUsername(), createdAt: nowIso(),
          revokedAt: null as string | null, revokedBy: null as string | null,
        }
        videoLinks.set(link.id, link)
        adminWriteAudit('admin.video-link', null, { linkId: link.id, primaryRef, duplicateRef, batch: true })
        links.push({ ...link })
      }
      return json({ links, deduped, skipped }, links.length > 0 ? 201 : 200)
    }
    if (pathname === `${API_BASE}/admin/video-links` && method === 'POST') {
      const primaryRef = String(body.primaryRef ?? '')
      const duplicateRef = String(body.duplicateRef ?? '')
      if (primaryRef === duplicateRef) return json({ error: '不能把记录关联到自己' }, 400)
      const existing = activeVideoLinks().find((link) =>
        (link.primaryRef === primaryRef && link.duplicateRef === duplicateRef)
        || (link.primaryRef === duplicateRef && link.duplicateRef === primaryRef))
      if (existing) return json({ link: { ...existing }, deduped: true })
      const link = {
        id: crypto.randomUUID(), primaryRef, duplicateRef,
        note: body.note ? String(body.note) : null,
        createdBy: currentMockUsername(), createdAt: nowIso(),
        revokedAt: null as string | null, revokedBy: null as string | null,
      }
      videoLinks.set(link.id, link)
      adminWriteAudit('admin.video-link', null, { linkId: link.id, primaryRef, duplicateRef })
      return json({ link: { ...link } }, 201)
    }
    const revokeLinkMatch = new RegExp(`^${API_BASE}/admin/video-links/([^/]+)/revoke$`).exec(pathname)
    if (revokeLinkMatch && method === 'POST') {
      const link = videoLinks.get(decodeURIComponent(revokeLinkMatch[1]))
      if (!link) return json({ error: '关联不存在' }, 404)
      if (!link.revokedAt) {
        link.revokedAt = nowIso()
        link.revokedBy = currentMockUsername()
        adminWriteAudit('admin.video-link-revoke', null, { linkId: link.id })
      }
      return json({ link: { ...link } })
    }
    const visibilityMatch = new RegExp(`^${API_BASE}/admin/reviews/([^/]+)/visibility$`).exec(pathname)
    if (visibilityMatch && method === 'POST') {
      const reviewId = decodeURIComponent(visibilityMatch[1])
      const hidden = body.hidden === true
      if (hidden) hiddenReviews.add(reviewId)
      else hiddenReviews.delete(reviewId)
      adminWriteAudit(hidden ? 'admin.review-hide' : 'admin.review-unhide', null, { reviewId })
      return json({ review: { id: reviewId, hiddenAt: hidden ? nowIso() : null, hiddenBy: hidden ? 'admin' : null } })
    }

    /* ── P5b 内容栏目(mock 镜像 server/routes-admin-content.mjs) ── */
    const contentViewOf = (row: MockContentRow) => ({
      id: row.id, type: row.type, key: row.key, title: row.title, payload: { ...row.payload },
      status: row.status, version: row.version, createdBy: row.createdBy, updatedBy: row.updatedBy,
      createdAt: row.createdAt, updatedAt: row.updatedAt,
    })
    if (pathname === `${API_BASE}/admin/content` && method === 'GET') {
      let rows = [...contentItems.values()].sort((a, b) => a.type === b.type ? a.createdAt.localeCompare(b.createdAt) : a.type.localeCompare(b.type))
      const type = query.get('type') ?? ''
      const status = query.get('status') ?? ''
      const q = (query.get('q') ?? '').toLowerCase()
      if (type) rows = rows.filter((row) => row.type === type)
      if (status) rows = rows.filter((row) => row.status === status)
      if (q) rows = rows.filter((row) => row.title.toLowerCase().includes(q) || row.key.toLowerCase().includes(q))
      const page = Math.max(1, Number(query.get('page') ?? 1) || 1)
      const pageSize = Math.min(100, Math.max(1, Number(query.get('pageSize') ?? 20) || 20))
      return json({
        items: rows.slice((page - 1) * pageSize, page * pageSize).map(contentViewOf),
        total: rows.length, page, pageSize,
        types: [
          { value: 'shop-item', label: '道具' }, { value: 'gift-item', label: '礼品' },
          { value: 'poster-theme', label: '海报主题' }, { value: 'skill-content', label: '技能说明' },
          { value: 'example-score', label: '示例曲谱' },
        ],
        statuses: ['draft', 'published', 'disabled', 'archived'],
      })
    }
    if (pathname === `${API_BASE}/admin/content` && method === 'POST') {
      const type = String(body.type ?? '')
      const key = String(body.key ?? '').trim()
      const title = String(body.title ?? '').trim()
      if (!/^[A-Za-z0-9_-]{2,64}$/.test(key)) return json({ error: 'key 需为 2-64 位字母、数字、下划线或短横线' }, 400)
      if (!title) return json({ error: '名称需为 1-60 字' }, 400)
      if ([...contentItems.values()].some((row) => row.type === type && row.key === key)) return json({ error: '同类型下这个 key 已存在' }, 409)
      const now = nowIso()
      const row: MockContentRow = {
        id: crypto.randomUUID(), type, key, title,
        payload: (body.payload ?? {}) as Record<string, unknown>,
        status: body.status === 'published' ? 'published' : 'draft',
        version: 1, createdBy: currentMockUsername(), updatedBy: currentMockUsername(), createdAt: now, updatedAt: now,
      }
      contentItems.set(row.id, row)
      adminWriteAudit('admin.content-create', null, { contentId: row.id, type, key })
      return json({ item: contentViewOf(row) }, 201)
    }
    /* 批量停用/归档(镜像 routes-admin-content.mjs handleAdminBatchContentStatus);
       须在 contentMatch 之前注册:batch-status 会被其 ([^/]+) 段吞掉 */
    if (pathname === `${API_BASE}/admin/content/batch-status` && method === 'POST') {
      const to = String(body.status ?? '')
      if (!['disabled', 'archived'].includes(to)) return json({ error: '批量操作只支持 disabled/archived' }, 400)
      const ids = [...new Set(Array.isArray(body.ids) ? body.ids.map((id) => String(id)) : [])]
      if (ids.length === 0 || ids.length > 100) return json({ error: 'ids 需为 1-100 个内容 id' }, 400)
      const results: Array<{ id: string; key: string; title: string; status: string; unchanged: boolean }> = []
      const skipped: Array<{ id: string; key?: string; title?: string; reason: string }> = []
      for (const id of ids) {
        const row = contentItems.get(id)
        if (!row) { skipped.push({ id, reason: '内容不存在' }); continue }
        if (row.status === to) { results.push({ id, key: row.key, title: row.title, status: to, unchanged: true }); continue }
        if (!(MOCK_CONTENT_TRANSITIONS[row.status] ?? []).includes(to)) {
          skipped.push({ id, key: row.key, title: row.title, reason: `不能从「${row.status}」直接变为「${to}」` })
          continue
        }
        adminWriteAudit('admin.content-status', null, { contentId: row.id, from: row.status, to, batch: true })
        row.status = to as MockContentRow['status']
        row.version += 1
        row.updatedBy = currentMockUsername()
        row.updatedAt = nowIso()
        results.push({ id, key: row.key, title: row.title, status: to, unchanged: false })
      }
      return json({ results, skipped })
    }
    const contentMatch = new RegExp(`^${API_BASE}/admin/content/([^/]+)(?:/(status))?$`).exec(pathname)
    if (contentMatch) {
      const row = contentItems.get(decodeURIComponent(contentMatch[1]))
      if (!row) return json({ error: '内容不存在' }, 404)
      if (contentMatch[2] === 'status' && method === 'POST') {
        const to = String(body.status ?? '') as MockContentRow['status']
        if (!['draft', 'published', 'disabled', 'archived'].includes(to)) return json({ error: '状态只能是 draft/published/disabled/archived' }, 400)
        if (to === row.status) return json({ item: contentViewOf(row), unchanged: true })
        if (!(MOCK_CONTENT_TRANSITIONS[row.status] ?? []).includes(to)) return json({ error: `不能从「${row.status}」直接变为「${to}」` }, 409)
        adminWriteAudit('admin.content-status', null, { contentId: row.id, from: row.status, to })
        row.status = to
        row.version += 1
        row.updatedBy = currentMockUsername()
        row.updatedAt = nowIso()
        return json({ item: contentViewOf(row) })
      }
      if (!contentMatch[2] && method === 'GET') {
        return json({ item: contentViewOf(row), references: mockContentReferences(row.type, row.key) })
      }
      if (!contentMatch[2] && method === 'PATCH') {
        if (row.status === 'archived') return json({ error: '已归档的内容不能再编辑,如需恢复请先取消归档' }, 409)
        const payload = (body.payload ?? row.payload) as Record<string, unknown>
        if (row.type === 'skill-content') {
          const forbidden = ['prerequisites', 'verification', 'videoVerifiable', 'maxTier', 'isComposite', 'branch', 'group', 'tier', 'reliability']
          if (Object.keys(payload).some((field) => forbidden.includes(field))) {
            return json({ error: '技能的前置、验证方式与等级结构属于可靠性限制,不能通过后台修改' }, 422)
          }
        }
        adminWriteAudit('admin.content-update', null, { contentId: row.id })
        row.title = body.title !== undefined ? String(body.title).trim() : row.title
        row.payload = payload
        row.version += 1
        row.updatedBy = currentMockUsername()
        row.updatedAt = nowIso()
        return json({ item: contentViewOf(row) })
      }
      if (!contentMatch[2] && method === 'DELETE') {
        const refs = mockContentReferences(row.type, row.key)
        if (refs.length > 0) {
          const detail = refs.map((ref) => `${ref.kind} ${ref.count} 条`).join('、')
          return json({ error: `已有历史引用(${detail}),只能归档,不能删除`, code: 'content-referenced', references: refs }, 409)
        }
        contentItems.delete(row.id)
        adminWriteAudit('admin.content-delete', null, { contentId: row.id })
        return json({ deleted: true })
      }
    }

    /* ── 账号 ── */
    const userScoped = new RegExp(`^${API_BASE}/admin/users/([^/]+)(?:/(roles|status|reset-password|restore|sessions|archive-cycle|restore-cycle))?(?:/(revoke))?$`).exec(pathname)
    if (pathname === `${API_BASE}/admin/users` && method === 'GET') {
      return json({ users: [...adminUsers.values()].map(adminUserView) })
    }
    /* 批量端点须在 userScoped 之前注册:batch-status 会被其 ([^/]+) 段吞掉 */
    if (pathname === `${API_BASE}/admin/users/batch-status` && method === 'POST') {
      const status = String(body.status ?? '')
      if (!['active', 'disabled'].includes(status)) return json({ error: '批量操作只支持 active/disabled' }, 400)
      const ids = [...new Set(Array.isArray(body.ids) ? body.ids.map((id) => String(id)) : [])]
      if (ids.length === 0 || ids.length > 100) return json({ error: 'ids 需为 1-100 个账号 id' }, 400)
      const results: Array<{ id: string; username: string; status: string; unchanged: boolean }> = []
      const skipped: Array<{ id: string; username?: string; reason: string }> = []
      for (const id of ids) {
        const user = findAdminUser(id)
        if (!user) { skipped.push({ id, reason: '账号不存在' }); continue }
        if (user.id === selfUserId() && status !== 'active') { skipped.push({ id, username: user.username, reason: '不能停用自己' }); continue }
        if (user.status === 'deleted') { skipped.push({ id, username: user.username, reason: '已删除账号请单独恢复' }); continue }
        if (user.status === status) { results.push({ id, username: user.username, status, unchanged: true }); continue }
        const from = user.status
        user.status = status as MockAdminUser['status']
        if (status !== 'active') adminSessions.delete(user.id)
        adminWriteAudit(`admin.user-status:${status}`, user.id, { from, batch: true })
        results.push({ id, username: user.username, status, unchanged: false })
      }
      return json({ results, skipped })
    }
    if (pathname === `${API_BASE}/admin/users` && method === 'POST') {
      const username = String(body.username ?? '').trim()
      const password = String(body.password ?? '')
      const displayName = String(body.displayName ?? '').trim() || username
      const roles = [...new Set(Array.isArray(body.roles) ? body.roles.map((role) => String(role)) : [])]
      if (!/^[a-zA-Z0-9_-]{2,32}$/.test(username)) return json({ error: '用户名需为 2-32 位字母、数字、下划线或短横线' }, 400)
      if (password.length < 6) return json({ error: '密码至少 6 位' }, 400)
      if (roles.length === 0 || roles.some((role) => !['learner', 'teacher', 'admin'].includes(role))) {
        return json({ error: '角色至少一个,且只能是 learner/teacher/admin' }, 400)
      }
      if ([...adminUsers.values()].some((row) => row.username === username)) return json({ error: '用户名已被使用' }, 409)
      const record: MockAdminUser = { id: studentIdOf(username), username, displayName, status: 'active', roles, createdAt: nowIso() }
      adminUsers.set(record.id, record)
      adminWriteAudit('admin.user-create', record.id, { username, roles })
      return json({ user: adminUserView(record) }, 201)
    }
    if (userScoped) {
      const [, rawId, sub, subAction] = userScoped
      const userId = decodeURIComponent(rawId)
      const user = findAdminUser(userId)
      if (sub === 'roles' && method === 'POST') {
        if (!user) return json({ error: '账号不存在' }, 404)
        const role = String(body.role ?? '')
        const action = String(body.action ?? '')
        if (!['learner', 'teacher', 'admin'].includes(role)) return json({ error: '角色应为 learner/teacher/admin' }, 400)
        if (!['grant', 'revoke'].includes(action)) return json({ error: '操作应为 grant/revoke' }, 400)
        if (action === 'revoke' && role === 'admin' && user.roles.includes('admin')) {
          const adminCount = [...adminUsers.values()].filter((row) => row.roles.includes('admin')).length
          if (adminCount <= 1) return json({ error: '至少需要保留一名管理员' }, 409)
        }
        if (action === 'grant' && !user.roles.includes(role)) user.roles.push(role)
        if (action === 'revoke') user.roles = user.roles.filter((row) => row !== role)
        adminWriteAudit(`admin.role-${action}`, user.id, { role })
        return json({ user: { id: user.id, username: user.username, roles: [...user.roles] } })
      }
      if (sub === 'status' && method === 'PATCH') {
        if (!user) return json({ error: '账号不存在' }, 404)
        const status = String(body.status ?? '')
        if (!['active', 'disabled', 'deleted'].includes(status)) return json({ error: '状态应为 active/disabled/deleted' }, 400)
        if (user.id === selfUserId() && status !== 'active') return json({ error: '不能停用或删除自己的账号' }, 409)
        const from = user.status
        user.status = status as MockAdminUser['status']
        if (status !== 'active') adminSessions.delete(user.id)
        adminWriteAudit(`admin.user-status:${status}`, user.id, { from })
        return json({ user: { id: user.id, username: user.username, status: user.status } })
      }
      if (sub === 'reset-password' && method === 'POST') {
        if (!user) return json({ error: '账号不存在' }, 404)
        if (String(body.newPassword ?? '').length < 6) return json({ error: '新密码至少 6 位' }, 400)
        adminSessions.delete(user.id)
        adminWriteAudit('admin.reset-password', user.id)
        return json({ ok: true })
      }
      if (sub === 'restore' && method === 'POST') {
        if (!user) return json({ error: '账号不存在' }, 404)
        if (user.status !== 'deleted') return json({ error: '只有已删除的账号需要恢复' }, 409)
        user.status = 'active'
        adminWriteAudit('admin.user-restore', user.id)
        return json({ user: { id: user.id, username: user.username, status: 'active' } })
      }
      if (sub === 'sessions' && !subAction && method === 'GET') {
        if (!user) return json({ error: '账号不存在' }, 404)
        const rows = (adminSessions.get(user.id) ?? [])
          .map((row) => ({ id: `…${row.hash.slice(-4)}`, createdAt: row.createdAt, expiresAt: row.expiresAt, current: row.current }))
        return json({ sessions: rows })
      }
      if (sub === 'sessions' && subAction === 'revoke' && method === 'POST') {
        if (!user) return json({ error: '账号不存在' }, 404)
        const sessionId = body.sessionId !== undefined && body.sessionId !== null ? String(body.sessionId).trim() : ''
        let targets = adminSessions.get(user.id) ?? []
        if (sessionId) {
          targets = targets.filter((row) => row.hash === sessionId || row.hash.endsWith(sessionId))
          if (targets.length === 0) return json({ error: '会话不存在' }, 404)
          if (targets.length > 1) return json({ error: '会话标识不唯一，请使用完整 ID' }, 409)
        }
        if (targets.length === 0) return json({ revoked: 0, self: false })
        const self = targets.some((row) => row.current)
        const remaining = (adminSessions.get(user.id) ?? []).filter((row) => !targets.includes(row))
        adminSessions.set(user.id, remaining)
        adminWriteAudit('admin.sessions-revoke', user.id, { count: targets.length, self, sessionId: sessionId || null })
        return json({ revoked: targets.length, self })
      }
      if (sub === 'archive-cycle' && method === 'POST') {
        if (!user) return json({ error: '账号不存在' }, 404)
        const counts = adminCycleData.get(user.id) ?? { checkins: 0, practiceSessions: 0, pointLedger: 0, chests: 0 }
        const total = counts.checkins + counts.practiceSessions + counts.pointLedger + counts.chests
        if (total === 0) return json({ error: '该用户当前周期没有数据，无需归档' }, 409)
        const cycles = adminCycles.get(user.id) ?? []
        const now = nowIso()
        const cycle: MockAdminCycle = {
          id: crypto.randomUUID(), cycleNo: cycles.length + 1, status: 'archived', counts,
          rangeStart: now.slice(0, 10), rangeEnd: now.slice(0, 10), archivedAt: now,
          restoreDeadline: new Date(Date.now() + 30 * 86_400_000).toISOString(),
        }
        cycles.push(cycle)
        adminCycles.set(user.id, cycles)
        adminCycleData.set(user.id, { checkins: 0, practiceSessions: 0, pointLedger: 0, chests: 0 })
        adminWriteAudit('admin.archive-cycle', user.id, { cycleId: cycle.id, cycleNo: cycle.cycleNo, counts, restoreDeadline: cycle.restoreDeadline })
        return json({ cycle }, 201)
      }
      if (sub === 'restore-cycle' && method === 'POST') {
        if (!user) return json({ error: '账号不存在' }, 404)
        const cycle = (adminCycles.get(user.id) ?? []).filter((row) => row.status === 'archived').at(-1)
        if (!cycle) return json({ error: '没有可恢复的归档周期' }, 404)
        if (cycle.restoreDeadline <= nowIso()) return json({ error: '归档已超过 30 天恢复期限，无法恢复' }, 410)
        const current = adminCycleData.get(user.id) ?? { checkins: 0, practiceSessions: 0, pointLedger: 0, chests: 0 }
        if (current.checkins + current.practiceSessions + current.pointLedger + current.chests > 0) {
          return json({ error: '当前周期已有数据，请先归档当前周期再恢复' }, 409)
        }
        adminCycleData.set(user.id, { ...cycle.counts })
        cycle.status = 'restored'
        adminWriteAudit('admin.restore-cycle', user.id, { cycleId: cycle.id, cycleNo: cycle.cycleNo, counts: cycle.counts })
        return json({ cycle: { id: cycle.id, cycleNo: cycle.cycleNo, restoredAt: nowIso() }, restored: cycle.counts })
      }
      return json({ error: 'not found' }, 404)
    }

    /* ── 师生关系 ── */
    if (pathname === `${API_BASE}/admin/teacher-students` && method === 'GET') {
      const teacherId = query.get('teacherId')
      const rows = teacherId ? adminRelations.filter((row) => row.teacherId === teacherId) : adminRelations
      return json({
        relations: rows.map((row) => ({
          ...row,
          teacherUsername: adminUsernameOf(row.teacherId),
          studentUsername: adminUsernameOf(row.studentId),
        })),
      })
    }
    if (pathname === `${API_BASE}/admin/teacher-students` && method === 'POST') {
      const teacher = findAdminUser(String(body.teacherId ?? ''))
      const student = findAdminUser(String(body.studentId ?? ''))
      if (!teacher || !teacher.roles.includes('teacher')) return json({ error: 'teacherId 对应的账号不存在或没有 teacher 角色' }, 400)
      if (!student || !student.roles.includes('learner')) return json({ error: 'studentId 对应的账号不存在或没有 learner 角色' }, 400)
      if (teacher.id === student.id) return json({ error: '老师和学员不能是同一个账号' }, 400)
      const existing = adminRelations.find((row) => row.teacherId === teacher.id && row.studentId === student.id)
      const view = (row: MockAdminRelation) => ({ ...row, teacherUsername: adminUsernameOf(row.teacherId), studentUsername: adminUsernameOf(row.studentId) })
      if (existing && existing.status === 'active' && !existing.revokedAt) {
        return json({ relation: view(existing), alreadyActive: true, reactivated: false })
      }
      if (existing) {
        existing.status = 'active'
        existing.assignedAt = nowIso()
        existing.revokedAt = null
        adminWriteAudit('admin.teacher-student-assign', student.id, { teacherId: teacher.id, reactivated: true })
        return json({ relation: view(existing), alreadyActive: false, reactivated: true }, 201)
      }
      const relation: MockAdminRelation = { teacherId: teacher.id, studentId: student.id, status: 'active', assignedAt: nowIso(), revokedAt: null }
      adminRelations.push(relation)
      adminWriteAudit('admin.teacher-student-assign', student.id, { teacherId: teacher.id })
      return json({ relation: view(relation), alreadyActive: false, reactivated: false }, 201)
    }
    const revokeRelation = new RegExp(`^${API_BASE}/admin/teacher-students/([^/]+)/([^/]+)/revoke$`).exec(pathname)
    if (revokeRelation && method === 'POST') {
      const relation = adminRelations.find((row) => row.teacherId === revokeRelation[1] && row.studentId === revokeRelation[2])
      if (!relation) return json({ error: '师生关系不存在' }, 404)
      const view = { ...relation, teacherUsername: adminUsernameOf(relation.teacherId), studentUsername: adminUsernameOf(relation.studentId) }
      if (relation.status === 'revoked' || relation.revokedAt) return json({ relation: view, alreadyRevoked: true })
      relation.status = 'revoked'
      relation.revokedAt = nowIso()
      adminWriteAudit('admin.teacher-student-revoke', relation.studentId, { teacherId: relation.teacherId })
      return json({ relation: { ...view, status: 'revoked', revokedAt: relation.revokedAt }, alreadyRevoked: false })
    }

    /* ── 素材任务 ── */
    if (pathname === `${API_BASE}/admin/assets/tasks` && method === 'GET') {
      const userId = query.get('userId')
      const status = query.get('status')
      const kind = query.get('kind')
      const rows = [...adminAssetTasks.values()]
        .filter((row) => (!userId || row.userId === userId) && (!status || row.status === status) && (!kind || row.kind === kind))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt))
        .map((row) => ({
          ...row,
          durationMs: row.startedAt && row.finishedAt ? Date.parse(row.finishedAt) - Date.parse(row.startedAt) : null,
        }))
      return json({ tasks: rows })
    }
    const assetTaskAction = new RegExp(`^${API_BASE}/admin/assets/tasks/([^/]+)/(retry|cancel)$`).exec(pathname)
    if (assetTaskAction && method === 'POST') {
      const task = adminAssetTasks.get(assetTaskAction[1])
      if (!task) return json({ error: '素材任务不存在' }, 404)
      if (assetTaskAction[2] === 'retry') {
        if (task.status !== 'failed') return json({ error: '只有失败的素材任务需要重试' }, 409)
        task.status = 'pending'
        task.retryCount += 1
        task.errorCode = null
        task.errorMessage = null
        task.updatedAt = nowIso()
        adminWriteAudit('admin.asset-retry', task.userId, { assetId: task.id, kind: task.kind, variant: task.variant })
        return json({ task: { id: task.id, status: task.status, retryCount: task.retryCount } })
      }
      if (!ADMIN_CANCELLABLE.includes(task.status)) {
        return json({ error: `当前状态(${task.status})不能取消，只有排队中/生成中的任务可以取消` }, 409)
      }
      task.status = 'cancelled'
      task.finishedAt = task.finishedAt ?? nowIso()
      task.updatedAt = nowIso()
      adminWriteAudit('admin.asset-cancel', task.userId, { assetId: task.id, kind: task.kind, variant: task.variant })
      return json({ task: { id: task.id, status: 'cancelled' } })
    }

    /* ── 生成额度 ── */
    if (pathname === `${API_BASE}/admin/generation-limits` && method === 'GET') return json({ limits: { ...adminLimits } })
    if (pathname === `${API_BASE}/admin/generation-limits` && method === 'PUT') {
      const patch: Record<string, number> = {}
      for (const field of ['dailyMaxTasks', 'monthlyTokenBudget', 'perTaskMaxTokens', 'concurrency', 'maxRetries']) {
        if (body[field] === undefined) continue
        const value = Number(body[field])
        if (!Number.isInteger(value) || value < 1 || value > 1_000_000_000) return json({ error: `${field} 应为 1 到 10 亿之间的整数` }, 400)
        patch[field] = value
      }
      if (Object.keys(patch).length === 0) return json({ error: '没有需要更新的额度字段' }, 400)
      adminLimits = { ...adminLimits, ...patch }
      adminWriteAudit('admin.generation-limits', null, patch)
      return json({ limits: { ...adminLimits } })
    }

    /* ── 奖励和积分 ── */
    if (pathname === `${API_BASE}/admin/rewards/ledger` && method === 'GET') {
      const userId = query.get('userId')
      const rows = adminLedger
        .filter((row) => !userId || row.userId === userId)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((row) => ({ ...row, username: adminUsernameOf(row.userId) }))
      return json({ entries: rows })
    }
    if (pathname === `${API_BASE}/admin/rewards/chests` && method === 'GET') {
      const userId = query.get('userId')
      const rows = adminChests
        .filter((row) => !userId || row.userId === userId)
        .sort((a, b) => b.date.localeCompare(a.date))
        .map((row) => ({ ...row, username: adminUsernameOf(row.userId) }))
      return json({ chests: rows })
    }
    if (pathname === `${API_BASE}/admin/rewards/purchases` && method === 'GET') {
      const userId = query.get('userId')
      const rows = adminLedger
        .filter((row) => row.type === 'purchase' && (!userId || row.userId === userId))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((row) => ({ id: row.id, userId: row.userId, username: adminUsernameOf(row.userId), itemId: row.referenceId.split(':')[1] ?? null, name: null, points: -row.amount, referenceId: row.referenceId, createdAt: row.createdAt }))
      return json({ purchases: rows })
    }
    if (pathname === `${API_BASE}/admin/rewards/redemptions` && method === 'GET') {
      const userId = query.get('userId')
      const status = query.get('status')
      const rows = [...adminRedemptions.values()]
        .filter((row) => (!userId || row.userId === userId) && (!status || row.status === status))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((row) => ({ ...row, username: adminUsernameOf(row.userId) }))
      return json({ redemptions: rows })
    }
    const redemptionAction = new RegExp(`^${API_BASE}/admin/rewards/redemptions/([^/]+)/(transition|refund)$`).exec(pathname)
    if (redemptionAction && method === 'POST') {
      const row = adminRedemptions.get(redemptionAction[1])
      if (!row) return json({ error: '兑换记录不存在' }, 404)
      if (redemptionAction[2] === 'transition') {
        const to = String(body.to ?? '') as MockAdminRedemptionStatus
        if (!['pending', 'approved', 'fulfilled', 'cancelled', 'refunded'].includes(to)) {
          return json({ error: '目标状态应为 pending/approved/fulfilled/cancelled/refunded' }, 400)
        }
        if (to === 'refunded') return json({ error: 'refunded 状态只能通过退款动作达成' }, 409)
        if (!ADMIN_REDEMPTION_TRANSITIONS[row.status].includes(to)) {
          return json({ error: `兑换状态不能从 ${row.status} 变为 ${to}` }, 409)
        }
        const from = row.status
        row.status = to
        row.updatedAt = nowIso()
        adminWriteAudit('admin.redemption-transition', row.userId, { redemptionId: row.id, from, to })
        return json({ redemption: { id: row.id, status: row.status } })
      }
      if (row.status === 'refunded') return json({ error: '这笔兑换已经退款了' }, 409)
      if (!ADMIN_REFUNDABLE.includes(row.status)) return json({ error: `当前状态(${row.status})不能退款` }, 409)
      const from = row.status
      row.status = 'refunded'
      row.updatedAt = nowIso()
      adminLedger.push({ id: crypto.randomUUID(), userId: row.userId, type: 'redemption-refund', amount: row.points, referenceId: `redemption-refund:${row.id}`, createdAt: nowIso() })
      adminWriteAudit('admin.redemption-refund', row.userId, { redemptionId: row.id, from, points: row.points })
      return json({ redemption: { id: row.id, status: 'refunded' }, points: adminPointsOf(row.userId) })
    }
    if (pathname === `${API_BASE}/admin/rewards/compensate` && method === 'POST') {
      const userId = String(body.userId ?? '')
      const amount = Number(body.amount)
      const reason = String(body.reason ?? '').trim()
      if (!userId) return json({ error: '缺少 userId' }, 400)
      if (!Number.isInteger(amount) || amount < 1 || amount > 1_000_000) return json({ error: '补偿积分应为 1 到 100 万之间的整数' }, 400)
      if (!reason) return json({ error: '补偿原因必填' }, 400)
      const user = findAdminUser(userId)
      if (!user) return json({ error: '账号不存在' }, 404)
      const entry: MockAdminLedgerRow = { id: crypto.randomUUID(), userId, type: 'compensation', amount, referenceId: `compensation:${crypto.randomUUID()}`, createdAt: nowIso() }
      adminLedger.push(entry)
      adminWriteAudit('admin.rewards-compensate', userId, { amount, reason })
      return json({ entry: { ...entry, username: user.username }, points: adminPointsOf(userId) }, 201)
    }
    if (pathname === `${API_BASE}/admin/rewards/inventory` && method === 'GET') {
      const userId = query.get('userId')
      if (!userId) return json({ error: '缺少 userId 参数' }, 400)
      if (!findAdminUser(userId)) return json({ error: '账号不存在' }, 404)
      return json({ items: adminInventory.get(userId) ?? [] })
    }

    /* ── 审计和系统 ── */
    if (pathname === `${API_BASE}/admin/audit-logs` && method === 'GET') {
      /* P5c-3:分页 + 动作过滤;四维筛选 from/to/actorId/action/result(mock 镜像 server handleAuditLogs) */
      const q = (query.get('q') ?? '').trim()
      const actionFilter = (query.get('action') ?? '').trim()
      const actorId = (query.get('actorId') ?? '').trim()
      const resultFilter = (query.get('result') ?? '').trim()
      /* 纯日期 to 按 UTC 当日 23:59:59.999 收尾(与服务端一致) */
      const fromRaw = (query.get('from') ?? '').trim()
      const toRaw = (query.get('to') ?? '').trim()
      const fromTs = fromRaw ? Date.parse(fromRaw) : null
      const toTs = toRaw ? Date.parse(toRaw) + (/^\d{4}-\d{2}-\d{2}$/.test(toRaw) ? 86_399_999 : 0) : null
      const mockAuditResultOf = (action: string) => (action.endsWith('-failed') || action === 'teacher.authz-denied' ? 'failed' : 'succeeded')
      const page = Math.max(1, Number.parseInt(query.get('page') ?? '1', 10) || 1)
      const pageSize = Math.min(100, Math.max(1, Number.parseInt(query.get('pageSize') ?? '50', 10) || 50))
      const filtered = [...adminAudit]
        .filter((row) => !q || row.action.includes(q))
        .filter((row) => !actionFilter || row.action === actionFilter)
        .filter((row) => !actorId || (row.actorUserId ?? `mock-${row.actorUsername}`) === actorId)
        .filter((row) => fromTs === null || Date.parse(row.createdAt) >= fromTs)
        .filter((row) => toTs === null || Date.parse(row.createdAt) <= toTs)
        .filter((row) => !resultFilter || mockAuditResultOf(row.action) === resultFilter)
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.id.localeCompare(a.id))
      const rows = filtered
        .slice((page - 1) * pageSize, page * pageSize)
        .map((row) => ({ id: row.id, action: row.action, targetUserId: row.targetUserId, payloadJson: JSON.stringify(row.payload), createdAt: row.createdAt, actorUsername: row.actorUsername, actorDisplayName: row.actorDisplayName ?? null, result: mockAuditResultOf(row.action) }))
      const actorMap = new Map<string, { id: string; username: string; displayName: string | null }>()
      for (const row of adminAudit) {
        const id = row.actorUserId ?? `mock-${row.actorUsername}`
        if (!actorMap.has(id)) actorMap.set(id, { id, username: row.actorUsername, displayName: row.actorDisplayName ?? null })
      }
      const actors = [...actorMap.values()].sort((a, b) => a.username.localeCompare(b.username))
      return json({ logs: rows, total: filtered.length, page, pageSize, actors })
    }
    if (pathname === `${API_BASE}/admin/system/health` && method === 'GET') {
      const since = Date.now() - 86_400_000
      const recent = adminKimiCalls.filter((row) => Date.parse(row.createdAt) >= since)
      const recentKimi = recent.filter((row) => row.provider === 'kimi')
      const recentMinimax = recent.filter((row) => row.provider === 'minimax')
      return json({
        status: 'ok',
        startedAt: nowIso(),
        uptimeSeconds: 42,
        db: { path: ':memory:', bytes: null },
        tables: {
          users: adminUsers.size,
          auth_sessions: [...adminSessions.values()].reduce((sum, list) => sum + list.length, 0),
          generated_assets: adminAssetTasks.size,
          kimi_calls: adminKimiCalls.length,
          checkins: 0,
          practice_sessions: 0,
          point_ledger: adminLedger.length,
          chest_entitlements: adminChests.length,
          redemptions: adminRedemptions.size,
          audit_logs: adminAudit.length,
        },
        kimi24h: {
          total: recentKimi.length,
          succeeded: recentKimi.filter((row) => row.status === 'succeeded').length,
          failed: recentKimi.filter((row) => row.status === 'failed').length,
        },
        providers24h: {
          kimi: {
            total: recentKimi.length,
            succeeded: recentKimi.filter((row) => row.status === 'succeeded').length,
            failed: recentKimi.filter((row) => row.status === 'failed').length,
          },
          minimax: {
            total: recentMinimax.length,
            succeeded: recentMinimax.filter((row) => row.status === 'succeeded').length,
            failed: recentMinimax.filter((row) => row.status === 'failed').length,
          },
        },
        /* P5c:运维开关 + 只读环境块(mock 镜像 handleSystemHealth) */
        ops: { ...adminOps },
        env: {
          api: { host: 'localhost:8789', port: 8789 },
          paths: { dataDir: '/mock/data', db: ':memory:', media: '/mock/media', backups: '/mock/backups' },
          storage: { media: { ready: true, reason: null } },
          https: { forwardedProto: 'https', secureCookie: true, note: 'HTTPS 在 nginx 层终止，应用层只能看到反向代理头，无法直接测量证书状态' },
          upstream: {
            kimiBaseUrlSource: 'default',
            kimiKeySource: kimiEnvKey ? 'env' : kimiDbKey ? 'db' : null,
            minimax: {
              configured: Boolean(minimaxEnvKey || minimaxDbKey),
              keySource: minimaxEnvKey ? 'env' : minimaxDbKey ? 'db' : null,
              model: 'image-01-live', modelSource: 'default',
              baseUrl: 'https://api.minimaxi.com', baseUrlSource: 'default',
            },
            minimaxSpeech: {
              configured: Boolean(minimaxEnvKey || minimaxDbKey),
              ready: Boolean(minimaxEnvKey || minimaxDbKey),
              reason: minimaxEnvKey || minimaxDbKey ? null : 'MiniMax Key 未配置或不可用',
              keySource: minimaxEnvKey ? 'env' : minimaxDbKey ? 'db' : null,
              model: 'speech-2.8-turbo', modelSource: 'default',
              baseUrl: 'https://api.minimaxi.com', baseUrlSource: 'default',
            },
          },
          secrets: { configMasterKeySource: 'local-file', configMasterKeyAvailable: true },
        },
      })
    }
    /* P5c 概览(mock 镜像 server handleSystemOverview):全部由 mock 状态实测 */
    if (pathname === `${API_BASE}/admin/system/overview` && method === 'GET') {
      const today = nowIso().slice(0, 10)
      const sinceMs = Date.now() - 86_400_000
      const students = [...teacherStudents.values()]
      const sessionsToday = students.flatMap((student) => student.sessions)
        .filter((session) => session.startedAt.slice(0, 10) === today)
      const activeLearners = students.filter((student) =>
        student.sessions.some((session) => session.startedAt.slice(0, 10) === today)
        || student.checkins.some((row) => row.date === today)).length
      const allReviews = [...videoArchives.values()].flatMap((archive) => archive.reviews)
      const pendingReview = allReviews.filter((row) => !row.teacherComment && !hiddenReviews.has(row.id)).length
      const allJobs = [...videoArchives.values()].flatMap((archive) => archive.jobs)
      const reviewTasks = {
        queued: allJobs.filter((job) => job.status === 'queued').length,
        running: allJobs.filter((job) => job.status === 'running').length,
        failed24h: allJobs.filter((job) => ['failed', 'outcome-unknown'].includes(job.status) && Date.parse(job.createdAt) >= sinceMs).length,
      }
      const assets = { queued: 0, running: 0, failed: 0 }
      for (const task of adminAssetTasks.values()) {
        if (['queued', 'pending'].includes(task.status)) assets.queued += 1
        else if (['running', 'generating'].includes(task.status)) assets.running += 1
        else if (task.status === 'failed') assets.failed += 1
      }
      const giftsPending = [...adminRedemptions.values()].filter((row) => row.status === 'pending').length
        + students.flatMap((student) => student.redemptions).filter((row) => row.status === 'pending').length
      const kimiCalls = adminKimiCalls.filter((row) => row.provider === 'kimi')
      const kimi24 = kimiCalls.filter((row) => Date.parse(row.createdAt) >= sinceMs)
      const monthStart = today.slice(0, 7)
      const monthCalls = kimiCalls.filter((row) => row.createdAt.slice(0, 7) === monthStart)
      const expiredPending = [...videoArchives.values()]
        .filter((archive) => archive.media && archive.media.state === 'available' && archive.media.expiresAt && archive.media.expiresAt < nowIso()).length
      const mediaBytes = [...videoArchives.values()].reduce((sum, archive) => sum + (archive.media?.state === 'available' ? archive.media.bytes : 0), 0)
      const lastBackup = [...adminBackups].sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
      return json({
        today: { activeLearners, practiceSessions: sessionsToday.length },
        videos: { pendingReview },
        aiTasks: { review: reviewTasks, assets },
        gifts: { pending: giftsPending },
        kimi: {
          calls24h: kimi24.length,
          tokens24h: kimi24.reduce((sum, row) => sum + (row.totalTokens ?? 0), 0),
          failed24h: kimi24.filter((row) => row.status === 'failed').length,
          monthTokens: monthCalls.reduce((sum, row) => sum + (row.totalTokens ?? 0), 0),
          monthlyBudget: 100000,
        },
        storage: { mediaBytes, expiredPending },
        backup: { lastAt: lastBackup?.createdAt ?? null, count: adminBackups.length },
        ops: { ...adminOps },
      })
    }
    /* 磁盘用量(mock 镜像 handleSystemDisk):目录字节由 mock 状态推导,disk 总量/可用为固定实测值 */
    if (pathname === `${API_BASE}/admin/system/disk` && method === 'GET') {
      const backupsBytes = adminBackups.reduce((sum, row) => sum + row.bytes, 0)
      const mediaBytes = [...videoArchives.values()].reduce((sum, archive) => sum + (archive.media?.state === 'available' ? archive.media.bytes : 0), 0)
      return json({
        data: { path: '/mock/data', bytes: mediaBytes + backupsBytes + 65_536 },
        media: { path: '/mock/media', bytes: mediaBytes },
        backups: { path: '/mock/backups', bytes: backupsBytes },
        disk: { totalBytes: 500_000_000_000, freeBytes: 160_000_000_000, availableBytes: 160_000_000_000 },
      })
    }
    /* 任务趋势(mock 镜像 handleSystemTaskTrends):Kimi 调用 + 素材任务 + 点评任务按创建日聚合,零填充 */
    if (pathname === `${API_BASE}/admin/system/task-trends` && method === 'GET') {
      const daysParam = Number.parseInt(query.get('days') ?? '', 10)
      const days = Number.isInteger(daysParam) ? Math.min(30, Math.max(7, daysParam)) : 14
      const buckets = new Map<string, { total: number; succeeded: number; failed: number }>()
      const bump = (createdAt: string, status: string, failedStatuses: string[]) => {
        const day = createdAt.slice(0, 10)
        const bucket = buckets.get(day) ?? { total: 0, succeeded: 0, failed: 0 }
        bucket.total += 1
        if (status === 'succeeded') bucket.succeeded += 1
        if (failedStatuses.includes(status)) bucket.failed += 1
        buckets.set(day, bucket)
      }
      for (const row of adminKimiCalls) bump(row.createdAt, row.status, ['failed'])
      for (const task of adminAssetTasks.values()) bump(task.createdAt, task.status, ['failed'])
      for (const archive of videoArchives.values()) {
        for (const job of archive.jobs) bump(job.createdAt, job.status, ['failed', 'outcome-unknown'])
      }
      const result: Array<{ date: string; total: number; succeeded: number; failed: number }> = []
      for (let i = days - 1; i >= 0; i -= 1) {
        const day = new Date(Date.now() - i * 86_400_000).toISOString().slice(0, 10)
        result.push({ date: day, ...(buckets.get(day) ?? { total: 0, succeeded: 0, failed: 0 }) })
      }
      return json({ days: result })
    }
    if ([`${API_BASE}/admin/system/provider-calls`, `${API_BASE}/admin/system/kimi-calls`].includes(pathname) && method === 'GET') {
      const userId = query.get('userId')
      const status = query.get('status')
      const provider = query.get('provider') ?? 'kimi'
      const rows = adminKimiCalls
        .filter((row) => row.provider === provider && (!userId || row.userId === userId) && (!status || row.status === status))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
        .map((row) => ({ ...row, username: row.userId ? adminUsernameOf(row.userId) : null }))
      return json({ calls: rows })
    }
    if (pathname === `${API_BASE}/admin/system/backups` && method === 'GET') {
      return json({ backups: [...adminBackups].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) })
    }
    if (pathname === `${API_BASE}/admin/system/backup` && method === 'POST') {
      const path = `/backups/mock-${adminBackups.length + 1}.sqlite`
      const backup: MockAdminBackup = { id: crypto.randomUUID(), path, bytes: 123_456, kind: 'manual', createdAt: nowIso(), actor: currentMockUsername(), name: path.split('/').pop() ?? path, status: 'available' }
      adminBackups.push(backup)
      adminWriteAudit('admin.system-backup', null, { backupId: backup.id, path: backup.path })
      return json({ backup }, 201)
    }
    if (pathname === `${API_BASE}/admin/system/restore` && method === 'POST') {
      if (body.confirm !== 'RESTORE') return json({ error: '恢复是危险操作，请在请求体中带 confirm:"RESTORE" 确认' }, 400)
      const backup = adminBackups.find((row) => row.id === String(body.backupId ?? ''))
      if (!backup) return json({ error: '备份不存在' }, 404)
      const safetyPath = `/backups/mock-safety-${adminBackups.length + 1}.sqlite`
      const safety: MockAdminBackup = { id: crypto.randomUUID(), path: safetyPath, bytes: 123_000, kind: 'pre-restore', createdAt: nowIso(), actor: currentMockUsername(), name: safetyPath.split('/').pop() ?? safetyPath, status: 'available' }
      const restorePoint: MockAdminBackup = { id: crypto.randomUUID(), path: backup.path, bytes: backup.bytes, kind: 'restore-point', createdAt: nowIso(), actor: currentMockUsername(), name: backup.name, status: 'available' }
      adminBackups.push(safety, restorePoint)
      adminWriteAudit('admin.system-restore', null, { backupId: backup.id, safetyBackupId: safety.id, restorePointId: restorePoint.id, tables: 10 })
      return json({ restored: true, backupId: backup.id, safetyBackupId: safety.id, restorePointId: restorePoint.id, tables: 10 })
    }

    /* ── P5c 受控运维(规格 §4.4) ── */
    if (pathname === `${API_BASE}/admin/system/ai-consumption` && method === 'POST') {
      if (typeof body.paused !== 'boolean') return json({ error: 'paused 需要 true 或 false' }, 400)
      adminOps.aiPaused = body.paused
      adminWriteAudit(body.paused ? 'admin.ai-pause' : 'admin.ai-resume', null, { value: body.paused })
      return json({ ...adminOps })
    }
    if (pathname === `${API_BASE}/admin/system/maintenance` && method === 'POST') {
      if (typeof body.enabled !== 'boolean') return json({ error: 'enabled 需要 true 或 false' }, 400)
      adminOps.maintenance = body.enabled
      adminWriteAudit(body.enabled ? 'admin.maintenance-on' : 'admin.maintenance-off', null, { value: body.enabled })
      return json({ ...adminOps })
    }
    if (pathname === `${API_BASE}/admin/system/cleanup` && method === 'POST') {
      const dryRun = body.dryRun !== false
      if (dryRun) return json({ rowsCleared: 2, orphansRemoved: 1, cleanErrors: 0, bytes: 456_789, dryRun: true })
      if (body.confirm !== 'CLEAN') return json({ error: '执行清理是危险操作，请在请求体中带 confirm:"CLEAN" 确认' }, 400)
      adminWriteAudit('admin.cleanup', null, { dryRun: false, rowsCleared: 2, orphansRemoved: 1, cleanErrors: 0, bytes: 456_789 })
      return json({ rowsCleared: 2, orphansRemoved: 1, cleanErrors: 0, bytes: 456_789, dryRun: false })
    }
    const backupDownloadMatch = new RegExp(`^${API_BASE}/admin/system/backups/([^/]+)/download$`).exec(pathname)
    if (backupDownloadMatch && method === 'GET') {
      const backup = adminBackups.find((row) => row.id === backupDownloadMatch[1])
      if (!backup) return json({ error: '备份不存在' }, 404)
      adminWriteAudit('admin.backup-download', null, { backupId: backup.id, bytes: backup.bytes })
      return new Response(new Blob(['mock-backup-bytes']), {
        status: 200,
        headers: { 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename="${backup.path.split('/').pop()}"` },
      })
    }

    /* ── Kimi Key 配置(env 优先;只回脱敏末四位) ── */
    const kimiConfigView = () => {
      if (kimiEnvKey) return { configured: true, maskedKey: `…${kimiEnvKey.slice(-4)}`, source: 'env' }
      if (kimiDbKey) return { configured: true, maskedKey: `…${kimiDbKey.slice(-4)}`, source: 'db' }
      return { configured: false, maskedKey: null, source: null }
    }
    if (pathname === `${API_BASE}/admin/kimi-config` && method === 'GET') return json(kimiConfigView())
    if (pathname === `${API_BASE}/admin/kimi-config` && method === 'PUT') {
      const apiKey = String(body.apiKey ?? '').trim()
      if (!apiKey.startsWith('sk-') || apiKey.length < 20) return json({ error: 'Key 格式不正确：应以 sk- 开头且长度不少于 20 位' }, 400)
      kimiDbKey = apiKey
      adminWriteAudit('admin.kimi-config-set', null, { keyLength: apiKey.length })
      return json({ configured: true, maskedKey: `…${apiKey.slice(-4)}`, source: 'db', effectiveSource: kimiEnvKey ? 'env' : 'db' })
    }
    if (pathname === `${API_BASE}/admin/kimi-config` && method === 'DELETE') {
      const removed = kimiDbKey !== null
      kimiDbKey = null
      adminWriteAudit('admin.kimi-config-delete', null, { removed })
      return json({ removed, ...kimiConfigView() })
    }

    /* ── P3 配置中心(契约镜像 server/config-center.mjs + routes-admin-config.mjs) ── */
    type MockConfigField = { key: string; group: string; label: string; type: 'bool' | 'int' | 'string' | 'json' | 'secret'; default: unknown; envName: string | null; unit?: string; check?: (v: any) => string | null }
    const MB = 1024 * 1024
    const CONFIG_FIELDS: MockConfigField[] = [
      { key: 'basic.registrationEnabled', group: 'basic', label: '开放注册', type: 'bool', default: true, envName: 'TINGXIAN_REGISTRATION_ENABLED' },
      { key: 'basic.defaultDailyGoalMinutes', group: 'basic', label: '默认每日练习目标(分钟)', type: 'int', default: 30, envName: 'TINGXIAN_DEFAULT_DAILY_GOAL_MINUTES', check: (v) => [10, 20, 30].includes(v) ? null : '每日目标只能是 10 / 20 / 30 分钟' },
      { key: 'kimi.apiKey', group: 'kimi', label: 'Kimi API Key', type: 'secret', default: null, envName: 'MOONSHOT_API_KEY', check: (v) => typeof v === 'string' && v.trim().length >= 10 ? null : 'Key 长度不足,请检查后重试' },
      { key: 'kimi.model', group: 'kimi', label: '文本模型', type: 'string', default: 'kimi-k3', envName: 'KIMI_MODEL' },
      { key: 'kimi.visionModel', group: 'kimi', label: '视觉模型', type: 'string', default: 'kimi-k3', envName: 'MOONSHOT_VISION_MODEL' },
      { key: 'kimi.timeoutMs', group: 'kimi', label: '调用超时(毫秒)', type: 'int', default: 120000, envName: 'KIMI_TIMEOUT_MS', check: (v) => v >= 5000 && v <= 600000 ? null : '超时需在 5 秒到 10 分钟之间' },
      { key: 'minimax.apiKey', group: 'minimax', label: 'MiniMax API Key', type: 'secret', default: null, envName: 'MINIMAX_API_KEY', check: (v) => typeof v === 'string' && v.trim().length >= 10 ? null : 'Key 长度不足,请检查后重试' },
      { key: 'minimax.imageModel', group: 'minimax', label: '图片模型', type: 'string', default: 'image-01-live', envName: 'MINIMAX_IMAGE_MODEL' },
      { key: 'minimax.baseUrl', group: 'minimax', label: '接口地址', type: 'string', default: 'https://api.minimaxi.com', envName: 'MINIMAX_BASE_URL' },
      { key: 'ai.dailyMaxTasks', group: 'ai', label: '单用户每日任务数', type: 'int', default: 50, envName: 'TINGXIAN_AI_DAILY_MAX_TASKS', check: (v) => v >= 1 && v <= 500 ? null : '每日任务数需在 1-500 之间' },
      { key: 'ai.monthlyTokenBudget', group: 'ai', label: '单用户每月 token 预算', type: 'int', default: 2000000, envName: 'TINGXIAN_AI_MONTHLY_TOKEN_BUDGET', check: (v) => v >= 10000 && v <= 100000000 ? null : '月预算需在 1 万到 1 亿 tokens 之间' },
      { key: 'ai.perTaskMaxTokens', group: 'ai', label: '单任务输出 token 上限', type: 'int', default: 4096, envName: 'TINGXIAN_AI_PER_TASK_MAX_TOKENS', check: (v) => v >= 256 && v <= 32768 ? null : '单任务输出上限需在 256-32768 之间' },
      { key: 'ai.concurrency', group: 'ai', label: '单用户并发任务数', type: 'int', default: 2, envName: 'TINGXIAN_AI_CONCURRENCY', check: (v) => v >= 1 && v <= 8 ? null : '并发数需在 1-8 之间' },
      { key: 'ai.maxRetries', group: 'ai', label: '失败重试上限', type: 'int', default: 3, envName: 'TINGXIAN_AI_MAX_RETRIES', check: (v) => v >= 0 && v <= 10 ? null : '重试上限需在 0-10 之间' },
      { key: 'media.reviewMaxBytes', group: 'media', label: '云端点评视频上限', type: 'int', default: 80 * MB, envName: 'TINGXIAN_MEDIA_REVIEW_MAX_BYTES', unit: 'MB', check: (v) => v >= MB && v <= 200 * MB ? null : '点评上限需在 1-200MB 之间' },
      { key: 'media.uploadMaxBytes', group: 'media', label: '视频上传(存档)上限', type: 'int', default: 100 * MB, envName: 'TINGXIAN_MEDIA_UPLOAD_MAX_BYTES', unit: 'MB', check: (v) => v >= MB && v <= 500 * MB ? null : '上传上限需在 1-500MB 之间' },
      { key: 'media.retentionDays', group: 'media', label: '练习视频保留天数', type: 'int', default: 7, envName: 'TINGXIAN_VIDEO_RETENTION_DAYS', check: (v) => v >= 1 && v <= 90 ? null : '保留期需在 1-90 天之间' },
      { key: 'rewards.chestPool', group: 'rewards', label: '每日宝箱奖池', type: 'json', default: [
        { tier: 'points-small', kind: 'points', weight: 45, min: 10, max: 20 },
        { tier: 'points-mid', kind: 'points', weight: 25, min: 25, max: 40 },
        { tier: 'points-rare', kind: 'points', weight: 10, min: 66, max: 66 },
        { tier: 'sticker', kind: 'item', weight: 12, item: 'sticker' },
        { tier: 'emoji', kind: 'item', weight: 8, item: 'emoji' },
      ], envName: null, check: (v) => Array.isArray(v) && v.length >= 1 && v.length <= 12 ? null : '奖池需为 1-12 个档位' },
    ]
    const configFieldMap = new Map(CONFIG_FIELDS.map((field) => [field.key, field]))
    const configView = () => ({
      revision: configRevision,
      groups: [
        { id: 'basic', label: '基础应用' },
        { id: 'kimi', label: 'Kimi' },
        { id: 'minimax', label: 'MiniMax' },
        { id: 'ai', label: 'AI 额度' },
        { id: 'media', label: '媒体' },
        { id: 'rewards', label: '奖励' },
      ].map((group) => ({
        ...group,
        fields: CONFIG_FIELDS.filter((field) => field.group === group.id).map((field) => {
          const published = configPublished.get(field.key)
          const base = { key: field.key, label: field.label, type: field.type, unit: field.unit, envForced: false, envName: field.envName, editable: true }
          if (field.type === 'secret') {
            const secret = field.key === 'minimax.apiKey' ? (minimaxEnvKey ?? minimaxDbKey) : (kimiEnvKey ?? kimiDbKey ?? configSecretKey)
            const source = field.key === 'minimax.apiKey'
              ? (minimaxEnvKey ? 'env' : minimaxDbKey ? 'published' : 'none')
              : (kimiEnvKey ? 'env' : kimiDbKey || configSecretKey ? 'published' : 'none')
            return secret
              ? { ...base, configured: true, source, masked: `…${secret.slice(-4)}`, updatedAt: nowIso(), updatedBy: 'admin' }
              : { ...base, configured: false, source: 'none', masked: null, updatedAt: null, updatedBy: null }
          }
          return {
            ...base,
            value: published ? published.value : field.default,
            source: published ? 'published' : 'default',
            updatedAt: published?.updatedAt ?? null,
            updatedBy: published?.updatedBy ?? null,
          }
        }),
      })),
    })
    const validateConfigDraft = (changes: Record<string, unknown>) => {
      const errors: Record<string, string> = {}
      const values: Record<string, unknown> = {}
      for (const [key, raw] of Object.entries(changes)) {
        const field = configFieldMap.get(key)
        if (!field) { errors[key] = '未知配置字段'; continue }
        if (field.type === 'int' && (!Number.isInteger(raw))) { errors[key] = '需要整数'; continue }
        if (field.type === 'bool' && typeof raw !== 'boolean') { errors[key] = '需要 true 或 false'; continue }
        if (field.type === 'json' && (raw === null || typeof raw !== 'object')) { errors[key] = '需要 JSON 对象/数组'; continue }
        if (raw !== null && field.check) {
          const message = field.check(raw)
          if (message) { errors[key] = message; continue }
        }
        values[key] = raw
      }
      return { errors, values, ok: Object.keys(errors).length === 0 }
    }
    if (pathname === `${API_BASE}/admin/config` && method === 'GET') return json(configView())
    if (pathname === `${API_BASE}/admin/config/validate` && method === 'POST') {
      const { errors, ok } = validateConfigDraft((body.changes as Record<string, unknown>) ?? {})
      return json({ ok, errors })
    }
    if (pathname === `${API_BASE}/admin/config` && method === 'PATCH') {
      const expectedRevision = Number(body.expectedRevision)
      if (!Number.isInteger(expectedRevision)) return json({ error: '缺少 expectedRevision' }, 400)
      const { errors, values, ok } = validateConfigDraft((body.changes as Record<string, unknown>) ?? {})
      if (!ok) return json({ error: '配置校验未通过', errors }, 422)
      if (expectedRevision !== configRevision) return json({ error: '配置已被其他人修改，请刷新后重试', currentRevision: configRevision }, 409)
      configRevision += 1
      const applied: string[] = []
      for (const [key, value] of Object.entries(values)) {
        const field = configFieldMap.get(key)!
        if (field.type === 'secret') {
          if (key === 'minimax.apiKey') minimaxDbKey = value === null ? null : String(value)
          else configSecretKey = value === null ? null : String(value)
          applied.push(key)
          continue
        }
        configPublished.set(key, { value, updatedAt: nowIso(), updatedBy: 'admin' })
        configHistoryRows.push({ revision: configRevision, key, value, changedBy: 'admin', changedAt: nowIso() })
        applied.push(key)
      }
      adminWriteAudit('admin.config-publish', null, { revision: configRevision, fields: applied })
      return json({ revision: configRevision, applied, config: configView() })
    }
    if (pathname === `${API_BASE}/admin/config/history` && method === 'GET') {
      return json({ revision: configRevision, history: [...configHistoryRows].sort((a, b) => b.revision - a.revision || a.key.localeCompare(b.key)) })
    }
    if (pathname === `${API_BASE}/admin/config/rollback` && method === 'POST') {
      const targetRevision = Number(body.targetRevision)
      const expectedRevision = Number(body.expectedRevision)
      if (!Number.isInteger(targetRevision) || !Number.isInteger(expectedRevision)) return json({ error: '缺少 targetRevision 或 expectedRevision' }, 400)
      if (targetRevision < 0 || targetRevision >= configRevision) return json({ error: '无法回滚', errors: { _global: '目标版本不正确' } }, 422)
      if (expectedRevision !== configRevision) return json({ error: '配置已被其他人修改，请刷新后重试', currentRevision: configRevision }, 409)
      /* 目标版本状态 = 各字段 ≤target 的最后值;不在其中的已发布字段恢复默认 */
      const targetState = new Map<string, unknown>()
      for (const row of configHistoryRows.filter((row) => row.revision <= targetRevision)) targetState.set(row.key, row.value)
      configRevision += 1
      const applied: string[] = []
      for (const key of new Set([...configPublished.keys(), ...targetState.keys()])) {
        if (targetState.has(key)) {
          const value = targetState.get(key)
          configPublished.set(key, { value, updatedAt: nowIso(), updatedBy: 'admin' })
          configHistoryRows.push({ revision: configRevision, key, value, changedBy: 'admin', changedAt: nowIso() })
        } else {
          configPublished.delete(key)
          configHistoryRows.push({ revision: configRevision, key, value: null, changedBy: 'admin', changedAt: nowIso() })
        }
        applied.push(key)
      }
      adminWriteAudit('admin.config-rollback', null, { targetRevision, revision: configRevision, fields: applied })
      return json({ revision: configRevision, applied, config: configView() })
    }
    if (pathname === `${API_BASE}/admin/config/test-provider` && method === 'POST') {
      if (!configSecretKey && !kimiDbKey && !kimiEnvKey) {
        return json({ ok: false, code: 'KIMI_UNAVAILABLE', error: '未配置密钥，无法调用 Kimi' }, 503)
      }
      return json({ ok: true, model: 'kimi-k3', latencyMs: 42 })
    }

    return undefined
  }

  /** K3 云端视频点评代理 mock:默认未配置(前端回落浏览器直连);setKimiCloudReview 开启成功路径。 */
  let kimiCloudReview: Record<string, unknown> | null = null
  const setKimiCloudReview = (review: Record<string, unknown> | null) => { kimiCloudReview = review }

  /** mockApiFetch 覆盖处理器;未识别的 /api 路径返回 undefined 交回内置 auth 路由。 */
  const handler = (path: string, method: string, body: Record<string, unknown>, init?: RequestInit): Response | undefined => {
    if (path.startsWith(`${API_BASE}/`)) {
      calls.push({
        path,
        method,
        body,
        idempotencyKey: (init?.headers as Record<string, string> | undefined)?.['idempotency-key'] ?? null,
      })
    }
    if (path === `${API_BASE}/skills` && method === 'GET') return handleListSkills()
    if (method === 'POST') {
      const skillPractice = new RegExp(`^${API_BASE}/skills/([^/]+)/practice-evidence$`).exec(path)
      if (skillPractice) return handleSkillPracticeEvidence(skillPractice[1], body, (init?.headers as Record<string, string> | undefined)?.['idempotency-key'] ?? null)
      const skillConfirm = new RegExp(`^${API_BASE}/skills/([^/]+)/confirm$`).exec(path)
      if (skillConfirm) return handleSkillConfirm(skillConfirm[1], body, (init?.headers as Record<string, string> | undefined)?.['idempotency-key'] ?? null)
    }
    // P9:老师端点 + 学员侧配套(任务/视频/参考视频/评级)
    const teacher = handleTeacherRoutes(path, method, body, init)
    if (teacher) return teacher
    // P10:管理后台端点(账号/素材任务/奖励积分/审计系统)
    const admin = handleAdminRoutes(path, method, body)
    if (admin) return admin
    if (path === `${API_BASE}/progress` && method === 'GET') return handleProgress()
    if (path.startsWith(`${API_BASE}/practice-completions?`) && method === 'GET') {
      const query = new URL(path, 'https://test.invalid').searchParams
      const from = query.get('from') ?? '', to = query.get('to') ?? ''
      if (!Number.isFinite(Date.parse(from)) || !Number.isFinite(Date.parse(to)) || from >= to) return json({ error: '完成记录窗口不正确' }, 400)
      const matching = [...completions.values()].filter(completion => completionOwners.get(completion.canonicalCompletionId) === currentMockUsername()
        && (completion.activity.segments.length ? completion.activity.segments.some(segment => segment.startedAt < to && segment.endedAt > from)
          : completion.startedAt < to && completion.completedAt > from))
      return json({ completions: matching, window: { from, to }, hasMore: false, nextCursor: null })
    }
    if (path === `${API_BASE}/checkins` && method === 'GET') {
      return json({ checkins: [...checkins.values()].sort((a, b) => b.date.localeCompare(a.date)) })
    }
    if (path === `${API_BASE}/checkins` && method === 'POST') return handleCreateCheckin(body)
    if (path === `${API_BASE}/practice-sessions` && method === 'POST') return handleCreateSession(body, (init?.headers as Record<string, string> | undefined)?.['idempotency-key'] ?? null)
    if (path === `${API_BASE}/point-ledger` && method === 'GET') return json({ entries: ledger })
    if (path === `${API_BASE}/scores` && method === 'GET') {
      return json({ scores: liveScores().sort((a, b) => Number(b.isCurrent) - Number(a.isCurrent)).map((row) => publicScore(row)) })
    }
    if (path === `${API_BASE}/scores` && method === 'POST') return handleCreateScore(body)
    if (path === `${API_BASE}/media` && method === 'POST') {
      return handleCreateMedia(body, (init?.headers as Record<string, string> | undefined)?.['idempotency-key'] ?? null)
    }
    if (path === `${API_BASE}/chests/daily` && method === 'GET') return handleGetDailyChest()
    if (path === `${API_BASE}/chests/daily/open` && method === 'POST') return handleOpenDailyChest(body)
    if (path === `${API_BASE}/inventory` && method === 'GET') {
      return json({ items: [...inventory].map((itemId) => ({ itemId, acquiredAt: nowIso() })) })
    }
    if (path === `${API_BASE}/stage` && method === 'GET') {
      return json({ placements: [...stage.values()], appearance: [...appearance.values()] })
    }
    if (path === `${API_BASE}/appearance` && method === 'GET') {
      return json({ appearance: [...appearance.values()] })
    }
    if (method === 'POST') {
      const purchased = handlePurchase(path)
      if (purchased) return purchased
      const equipped = handleEquip(path, body)
      if (equipped) return equipped
      const unequipped = handleUnequip(path)
      if (unequipped) return unequipped
    }
    const tasks = handleAssetTasks(path, method)
    if (tasks) return tasks
    // P14:海报生成与历史
    if (path === `${API_BASE}/posters` && method === 'GET') return handleListPosters()
    if (path === `${API_BASE}/posters/generate` && method === 'POST') {
      return handleGeneratePoster(body, (init?.headers as Record<string, string> | undefined)?.['idempotency-key'] ?? null)
    }
    // K3 云端视频点评代理(2026-09-14):默认 503 未配置 → 前端回落浏览器直连
    if (path === `${API_BASE}/kimi/status` && method === 'GET') return json({ configured: kimiCloudReview !== null })
    if (path === `${API_BASE}/kimi/video-review` && method === 'POST') {
      if (!kimiCloudReview) return json({ error: '云端点评暂未配置，请稍后再试', code: 'kimi-unconfigured' }, 503)
      return json({ review: kimiCloudReview, modelVersion: 'kimi-k3-mock', usage: { promptTokens: 100, completionTokens: 221, totalTokens: 321 } })
    }
    return handleScoreById(path, method, body)
  }

  /** 测试驱动:把某道具的生成任务标记为成功(带 assetPath)或失败(带原因)。 */
  const completeAssetTask = (variant: string, assetPath = `/media/test/${variant}.svg`) => {
    const task = [...assetTasks.values()].find((row) => row.variant === variant)
    if (task) assetTasks.set(task.id, { ...task, status: 'succeeded', assetPath, updatedAt: nowIso() })
  }
  const failAssetTask = (variant: string, errorMessage = '这次没生成成功，可以重试') => {
    const task = [...assetTasks.values()].find((row) => row.variant === variant)
    if (task) assetTasks.set(task.id, { ...task, status: 'failed', errorCode: 'upstream', errorMessage, updatedAt: nowIso() })
  }

  /* ── P4b 视频点评任务测试驱动 ── */
  /** 自动模式:轮询到 queued/running 任务立即落终态;传 null 恢复手动驱动。 */
  const setAutoVideoReview = (outcome: typeof autoVideoReview) => { autoVideoReview = outcome }
  const runVideoReviewJob = (jobId: string) => {
    const found = findVideoJob(jobId)
    if (found && found.job.status === 'queued') {
      found.job.status = 'running'
      found.job.startedAt = nowIso()
    }
  }
  const succeedVideoReviewJob = (jobId: string, review: NonNullable<MockTeacherVideoRow['aiReview']>) => {
    const found = findVideoJob(jobId)
    if (found) settleVideoReviewJob(found.archive, found.job, { kind: 'succeed', review })
  }
  const failVideoReviewJob = (jobId: string, errorCode: string, errorMessage: string) => {
    const found = findVideoJob(jobId)
    if (found) settleVideoReviewJob(found.archive, found.job, { kind: 'fail', errorCode, errorMessage })
  }

  return {
    handler,
    calls,
    state: { checkins, sessions, completions, checkinCompletions, ledger, scores, media, chests, inventory, assetTasks, stage, appearance, posters, skillEvidence, skillRatings, teacherStudents, referenceVideos, adminUsers, adminSessions, adminRelations, adminAssetTasks, adminRedemptions, adminAudit, adminBackups, adminCycles, adminCycleData, videoArchives, videoLinks, hiddenReviews },
    seedCheckin,
    seedPoints,
    seedScore,
    seedInventory,
    seedSkillRating,
    seedSkillSuggestion,
    seedPoster,
    seedTeacherStudent,
    seedTeacherSession,
    seedTeacherCheckin,
    seedTeacherScore,
    seedTeacherVideo,
    seedTeacherRating,
    seedTeacherRedemption,
    seedTeacherChest,
    seedTeacherCharacters,
    seedTeacherDailyKnowledgeCards,
    seedTeacherCollection,
    setTeacherAwardFailure,
    completeAssetTask,
    failAssetTask,
    totalPoints,
    /* P10 管理后台测试驱动 */
    seedAdminUser,
    seedAdminSession,
    seedAdminAssetTask,
    seedAdminRedemption,
    seedAdminLedger,
    seedAdminChest,
    seedAdminInventory,
    seedAdminKimiCall,
    seedAdminCycleData,
    setAdminKimiEnvKey,
    setAdminMinimaxEnvKey,
    setKimiCloudReview,
    /* P4b 视频点评任务测试驱动 */
    setAutoVideoReview,
    runVideoReviewJob,
    succeedVideoReviewJob,
    failVideoReviewJob,
  }
}

export type MockPracticeServer = ReturnType<typeof createMockPracticeServer>
