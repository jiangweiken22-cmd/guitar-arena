import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode, type WheelEvent as ReactWheelEvent } from 'react'
import { Gift } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import i18n from '../i18n'
import { usePracticeToolsText } from '../i18n/practiceToolsResources'
import { emptyStreakShieldRecord, getEquippedItems, SHOP_ITEMS, type Progress, type StreakShieldRecord } from '../domain/progress'
import { buildChapterScript, nextChapterProgress } from '../domain/engagement'
import { AVATARS, DEFAULT_IP_STAGE_BACKGROUND_ID, DEFAULT_STAGE_BACKGROUND_ID, getAvatar, getStageBackground, STAGE_BACKGROUNDS } from '../domain/avatar'
import { fetchDailyChest, openDailyChest, type DailyChestState, type OpenChestResult } from '../lib/api/practice'
import { announceSpiritDrop } from '../lib/api/spiritCards'
import { syncOrEnqueue } from '../lib/api/outbox'
import { requestProgressResync } from '../lib/api/progressSync'
import { enrichCurrentScoreTechniques, hydrateServerScore, reconcileScoreLinks } from '../lib/api/scoreSync'
import { AppDialog } from '../components/AppDialog'
import { type ChapterBubble, type ChapterScript } from '../components/StoryChapters'
import { inferVideoVerifiableTechniques, inferScoreTechniques, scoreKeyForDraft, type TechniqueId } from '../domain/skills'
import { getRecord, putRecord, putRecords, getRecordAny } from '../lib/db'
import { DEFAULT_SCORE_BEATS_PER_BAR, migrateScoreDraft, type ScoreDraft, type ScoreDraftV2 } from '../lib/omr/scoreDraft'
import { type ScoreDraftReviewEntry } from '../lib/omr/review'
import { type ChordFingeringCandidate } from '../lib/chords/fingerings'
import { BEETHOVEN_9_TARGETS } from '../data/beethoven9'
import { currentSessionUsername, findAccount } from '../domain/accounts'
import { resolvePrivateAssetUrl } from '../domain/privateAssets'
import { getSessionUser } from '../lib/api/auth'
import { localDateInZone, nextLocalMidnightMs, practiceGoalSeconds, type PracticeActiveInterval } from '../lib/practiceTimer'
import { ApiError, isOfflineError } from '../lib/api/client'
import { type PersonalWorldProfile } from '../domain/world'
import { authorizedGuidePackId, resolveGuideSpeaker, builtinSpeakerAssetByName, builtinSpeakerAssetByTemplateId, builtinCharacterAsset, NEUTRAL_CHARACTER_ASSET, PACK_SPEAKERS, type GuideRole } from '../domain/encouragements'
import { resolveAssetUrl, type GeneratedAsset } from '../domain/assets'
import { itemThumbnail, itemThumbnailChain, itemBuiltinStageBitmap } from '../domain/assetLibrary'
import { appearanceOf, legacyIdOfAppearance, migrateLegacyAppearance, skinForCharacter, staticSkinGif } from '../domain/appearance'
import { BitmapImage } from '../components/BitmapImage'
import { CutoutImage } from '../components/CutoutImage'
import { alignStageAvatarFeet, isLegacyFullFrameCharacterAsset, measureAlphaBox } from '../lib/alphaCutout'

/* 商城/合成道具缩略位图:唯一事实来源在 domain/assetLibrary.ts,这里 re-export 保持既有引用不破 */
export { SHOP_ITEM_BITMAPS as SHOP_ASSETS, CRAFTED_FRAME_BITMAPS as CRAFTED_FRAME_ASSETS, itemThumbnail } from '../domain/assetLibrary'
import { characterAssetDisplay, characterImageUrl, fetchPresentation, subscribePresentationInvalidation, type CharacterPresentation, type CharacterView } from '../lib/api/characters'
import { loadMyAssets } from '../lib/assets/queue'
import { clampStageGeometry, isOnHeadOverlayItem, ON_HEAD_ITEM_RULES, ON_HEAD_TUCK_RATIO, onHeadWidthRatio, resolveStageAssetUrl, stageHeadFitFor, stageItemContact, stagePlacements, STAGE_CANVAS_HEIGHT, STAGE_CANVAS_WIDTH, STAGE_LAYER, STAGE_SLOT_Z_INDEX, type StagePlacement } from '../domain/stage'
import { type StageReaction } from '../domain/stageReaction'
import { equipmentTaskStatus, latestEquipmentTask, mediaAssetUrl, useServerAssetTasks } from '../lib/assets/serverTasks'
import { appendPointLedger, type PointLedgerInput } from '../lib/points/ledger'

export type View = 'home' | 'practice' | 'import' | 'poster' | 'posterLegacy' | 'growth' | 'skills' | 'calendar' | 'video' | 'settings' | 'teacher' | 'teacherBoard' | 'stats' | 'craft' | 'shop' | 'skillTreeFull' | 'collection' | 'spiritCards' | 'dailyKnowledge' | 'characters' | 'friends'

export function todayInShanghai() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
}

/** Calendar/checkin callers keep Shanghai; practice goals can request their profile timezone. */
export function useToday(timezone = 'Asia/Shanghai') {
  const [, setRevision] = useState(0)
  useEffect(() => {
    let timer: number
    const refresh = () => {
      setRevision((value) => value + 1)
      window.clearTimeout(timer)
      const now = Date.now()
      timer = window.setTimeout(refresh, Math.max(1, Math.min(60_000, nextLocalMidnightMs(timezone, now) - now + 1)))
    }
    refresh()
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [timezone])
  return localDateInZone(timezone, Date.now())
}

export type StoredScore = {
  id: string
  title: string
  sourceFileName: string
  sourceImage?: Blob
  draft: ScoreDraft
  createdAt: string
  scoreKey?: string
  detectedTechniqueIds?: TechniqueId[]
  verifiableTechniqueIds?: TechniqueId[]
  reviewHistory?: ScoreDraftReviewEntry[]
  confirmedFingerings?: Record<string, ChordFingeringCandidate>
  /** P2:对应服务端 scores 行 id;缺失表示尚未上云(本地/待同步)。 */
  serverId?: string
  /** P2:服务端独有谱的占位缓存——谱面未拉回本地,选中时先 hydrate 再切换。 */
  serverOnly?: boolean
  /** P3:原图来源类型(照片/PDF);旧谱缺省按照片对待。 */
  sourceKind?: 'image' | 'pdf' | null
  /** P3:PDF 页数(查看器翻页用);照片/未知为 null。 */
  pageCount?: number | null
  /** P3:服务端识谱草稿原样快照(含 status/needsReview 等),随 PATCH 回传,前端不做猜测填充。 */
  recognition?: unknown
}

/**
 * 保存当前曲谱时先把旧记录和新记录写入稳定历史键，再更新 current 指针。
 * ponytail: 保留 current 兼容现有练习流程；历史归档与当前指针一次事务提交。
 */

export async function saveScoreWithHistory(score: StoredScore): Promise<void> {
  const current = await getRecord<StoredScore>('scores', 'current')
  const archiveBaseId = (item: StoredScore) => `score:${item.scoreKey || item.createdAt}`

  // 同一首曲子重复导入时 scoreKey 相同；给每个不同版本保留稳定后缀，
  // 避免同一批 put 中出现重复 id（后写入会静默覆盖先写入的历史）。
  const occupied = new Set<string>()
  const revisions = new Set<string>()
  const uniqueArchiveId = async (item: StoredScore): Promise<string> => {
    const base = archiveBaseId(item)
    const existing = await getRecord<StoredScore>('scores', base)
    if ((!existing || existing.createdAt === item.createdAt) && !occupied.has(base)) {
      occupied.add(base)
      return base
    }
    const suffix = item.createdAt.replace(/[^0-9TZ.-]/g, '') || String(Date.now())
    let candidate = `${base}:${suffix}`
    let n = 2
    let archived = await getRecord<StoredScore>('scores', candidate)
    while (occupied.has(candidate) || (archived && archived.createdAt !== item.createdAt)) {
      candidate = `${base}:${suffix}-${n++}`
      archived = await getRecord<StoredScore>('scores', candidate)
    }
    occupied.add(candidate)
    return candidate
  }

  // 归档与 current 必须同一事务提交；任一写入失败都不会留下半套状态。
  const records: StoredScore[] = []
  for (const item of current ? [current, score] : [score]) {
    const revision = `${archiveBaseId(item)}:${item.createdAt}`
    if (revisions.has(revision)) continue
    revisions.add(revision)
    records.push({ ...item, id: await uniqueArchiveId(item) })
  }
  records.push({ ...score, id: 'current' })
  await putRecords('scores', records)
}

/**
 * P2:采纳服务端当前曲谱(isCurrent)为本地当前谱——拉回完整谱面写入本地缓存
 * (历史归档 + current 指针),让换设备/迁移上云后的首次启动直接可练。
 * 本地当前谱尚未上云(无 serverId,可能仍在 outbox 待补传)时不动,避免覆盖待同步的选择;
 * 例外:内置示例谱只是占位种子(换设备后它挡住采纳,2026-09-14 用户反馈),允许被覆盖;
 * 账号在回调到达前已切换时静默放弃。返回是否发生了采纳。
 */

export async function adoptServerCurrentScore(username: string | null): Promise<boolean> {
  if (!username) return false
  const reconcile = await reconcileScoreLinks()
  if (!reconcile?.serverCurrent?.serverId) return false
  if (currentSessionUsername() !== username) return false
  const localCurrent = await getRecord<StoredScore>('scores', 'current').catch(() => undefined)
  if (localCurrent) {
    if (!localCurrent.serverId && !isSeededExampleScore(localCurrent)) return false
    if (localCurrent.serverId === reconcile.serverCurrent.serverId) return false
  }
  const hydrated = await hydrateServerScore(reconcile.serverCurrent.serverId)
  if (!hydrated || currentSessionUsername() !== username) return false
  const record: StoredScore = {
    id: 'current',
    title: hydrated.title,
    sourceFileName: hydrated.sourceFileName,
    draft: (hydrated.draft ?? { title: hydrated.title, tuning: 'standard', events: [] }) as ScoreDraft,
    ...(hydrated.recognition !== undefined ? { recognition: hydrated.recognition } : {}),
    createdAt: hydrated.createdAt,
    scoreKey: hydrated.scoreKey,
    serverId: hydrated.serverId,
    detectedTechniqueIds: hydrated.detectedTechniqueIds ?? [],
    verifiableTechniqueIds: hydrated.verifiableTechniqueIds ?? [],
    sourceKind: hydrated.sourceKind ?? null,
    pageCount: hydrated.pageCount ?? null,
  }
  const enriched = await enrichCurrentScoreTechniques(record)
  if (currentSessionUsername() !== username) return false
  await saveScoreWithHistory(enriched).catch(() => undefined)
  return true
}

export type ResolvedStoredScore = StoredScore & Required<Pick<StoredScore, 'scoreKey' | 'detectedTechniqueIds' | 'verifiableTechniqueIds'>>

/**
 * Legacy score-to-target adapter kept for saved-record migration and tests.
 * The learner-facing practice flow is intentionally photo + timer only.
 */

export async function resolveStoredScore(score: StoredScore): Promise<ResolvedStoredScore> {
  const draft = migrateScoreDraft(score.draft)
  const resolved: ResolvedStoredScore = {
    ...score,
    draft,
    scoreKey: score.scoreKey ?? await scoreKeyForDraft(draft),
    detectedTechniqueIds: score.detectedTechniqueIds ?? inferScoreTechniques(draft),
    verifiableTechniqueIds: score.verifiableTechniqueIds ?? inferVideoVerifiableTechniques(draft),
  }
  if (score.draft !== draft || !score.scoreKey || !score.detectedTechniqueIds || !score.verifiableTechniqueIds) {
    try {
      await putRecord('scores', resolved)
    } catch {
      // Metadata backfill is optional: keep this already-readable score usable for this session.
    }
  }
  return resolved
}

/* 练后报告兼容工具：实时跟弹入口已退役，但历史 session 仍可能含有 follower
   证据。保留纯数据转换，保证旧报告可读；不在任何用户流程中启动音频引擎。 */

export const ORIGINAL_ASSET_PATHS = {
  pick: './assets/generated/prototype-pick-starlight-20261001-transparent.png',
  compass: './assets/generated/prototype-gear-star-map-20261001-transparent.png',
  eggFirefly: './assets/generated/egg-firefly-note-20260907.webp',
  eggStardust: './assets/generated/egg-stardust-fork-20260907.webp',
  skillMedallion: './assets/generated/skill-medallion-20260907.webp',
} as const

/* 彩蛋收藏图鉴:六枚彩蛋固定在 7/14/21/28/35/42 站宝箱,仅按已领取记录点亮 */

export const CHEST_OPEN_ASSET = './assets/generated/prototype-chest-open-20261001-transparent.png'
/* 并存期旧版图(加载失败回退用):宝箱五态 20260907/20260916 批次仍在盘。 */
export const CHEST_OPEN_ASSET_LEGACY = './assets/generated/chest-open-20260907.webp'

/* 技能树琴艺卷轴:每个技巧一句 8-16 字进阶说明(视图层固定文案,非数据) */

export const CELEBRATION_PHRASES = [
  '太棒了，魔法琴弦又亮了一格',
  '彩虹小猫都为你的琴声转圈圈',
  '听，坚持的旋律又多响了一天',
] as const

export type Celebration = { id: number; phrase: string }

export function formatDate(date: string) {
  const [year, month, day] = date.split('-')
  return `${year}年${Number(month)}月${Number(day)}日`
}

/* 日期牌匾用:'2026年8月24日 星期一' 格式;输入是上海时区的 yyyy-mm-dd */

export async function blobPreviewUrl(blob: Blob): Promise<string> {
  if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') return URL.createObjectURL(blob)
  if (typeof FileReader === 'undefined') throw new Error('当前环境无法预览图片')
  return await new Promise<string>((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('图片预览失败'))
    reader.onerror = () => reject(reader.error ?? new Error('图片预览失败'))
    reader.readAsDataURL(blob)
  })
}

export function releaseBlobPreviewUrl(url: string): void {
  if (!url.startsWith('blob:')) return
  URL.revokeObjectURL?.(url)
}

/* 积分流水(规格 10.3):所有积分变动除改 progress.points 外必须写流水。
   统一从这里进入,失败静默(不阻塞操作),流水本身幂等。 */

export function recordPoints(entries: PointLedgerInput[]) {
  const username = currentSessionUsername()
  if (!username || entries.length === 0) return
  void appendPointLedger(username, entries).catch(() => undefined)
}

/* 打卡相关流水拆分:delta 去掉宝箱积分后,前 20 为打卡分,超出部分为连续里程碑奖励。 */

export function learnerDailyGoalMinutes(): number {
  const fromSession = getSessionUser()?.learnerProfile?.dailyGoalMinutes
  if (typeof fromSession === 'number' && fromSession > 0) return fromSession
  const username = currentSessionUsername()
  return (username ? findAccount(username)?.profile?.goal.dailyMinutes : undefined) ?? 30
}

export function learnerWeeklyGoalSessions(): number {
  const fromSession = getSessionUser()?.learnerProfile?.weeklySessions
  if (typeof fromSession === 'number' && fromSession >= 3 && fromSession <= 7) return fromSession
  const username = currentSessionUsername()
  return (username ? findAccount(username)?.profile?.goal.weeklySessions : undefined) ?? 5
}

/** Practice-goal date boundaries follow the learner profile, never the device zone. */
export function learnerTimezone(): string {
  return getSessionUser()?.learnerProfile?.timezone ?? 'Asia/Shanghai'
}

/* 会话跨午夜拆分使用的用户时区:服务端档案优先,缺省上海(与服务端 resolveTimezone 一致)。 */

export function formatChestTime(iso: string, language = i18n.resolvedLanguage ?? i18n.language): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return iso
  return new Intl.DateTimeFormat(language?.startsWith('en') ? 'en-US' : 'zh-CN', { timeZone: 'Asia/Shanghai', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(date)
}

/* ── P13 坚持体验:本地小状态(settings store,按账号自动命名空间;服务端无契约) ── */

export const P13_SHIELD_RECORD = 'p13-streak-shield'

export const P13_SCORE_VIEWED_RECORD = 'p13-score-viewed'

export const P13_STORY_RECORD = 'p13-story'

/** 看谱当天标记:打开曲谱查看器即记完成,本地 settings 持久化(保留最近 40 天)。 */

export async function loadStreakShieldRecord(): Promise<StreakShieldRecord> {
  try {
    const saved = await getRecord<{ id: string; protectedDates?: string[]; activeGap?: string | null }>('settings', P13_SHIELD_RECORD)
    return { protectedDates: [...new Set(saved?.protectedDates ?? [])].sort(), activeGap: saved?.activeGap ?? null }
  } catch {
    return emptyStreakShieldRecord()
  }
}

/** 连续保护记录变化时持久化(自动消耗/恢复);失败静默,下次打开会按同一纯逻辑重算。 */

export function saveStreakShieldRecord(record: StreakShieldRecord): void {
  void putRecord('settings', { id: P13_SHIELD_RECORD, protectedDates: record.protectedDates, activeGap: record.activeGap }).catch(() => undefined)
}

/* 当前账号故事语境:主角名 + 故事包 id,章节台词与角色互动共用(不借用别人故事的角色)。 */

export function accountStoryContext(): { protagonistName: string; storyPackId?: string } {
  const username = currentSessionUsername()
  const profile = username ? findAccount(username)?.profile : undefined
  return {
    protagonistName: profile?.world?.protagonist.name ?? profile?.childName ?? '主角',
    storyPackId: authorizedGuidePackId(username, profile?.storyPackId),
  }
}

/** 已解锁章节的台词脚本(说话人套用账号改名表;预写模板见 domain/engagement,不接 AI)。 */

export function accountChapterScripts(checkInCount: number): ChapterScript[] {
  const { protagonistName, storyPackId } = accountStoryContext()
  const unlocked = nextChapterProgress(checkInCount).unlocked
  return Array.from({ length: unlocked }, (_, index) => {
    const chapter = index + 1
    const lines: ChapterBubble[] = buildChapterScript(chapter, { protagonistName, checkInCount, storyPackId })
      .map(({ speaker, text, copy }) => ({ copy, name: customCharName(`speaker:${speaker.name}`, speaker.name), asset: resolvePrivateAssetUrl(speaker.asset, currentSessionUsername(), NEUTRAL_CHARACTER_ASSET), text }))
    return { chapter, lines }
  })
}

/** 读取故事章节「看到第几章」标记(新章节小红点用)。 */

export type SessionRecordLite = import('../lib/practiceGoal').GoalSessionRecord

export function sumTodaySessionSeconds(records: SessionRecordLite[], today: string): number {
  const seen = new Set<string>()
  let sum = 0
  for (const record of records) {
    if (record.date !== today || typeof record.seconds !== 'number') continue
    const key = record.sessionId ? `${record.sessionId}:${record.date}` : record.id
    if (seen.has(key)) continue
    seen.add(key)
    sum += record.seconds
  }
  return sum
}

/** A completion may have several accounting rows; its original goal segments count once. */
export function sumPracticeGoalSeconds(records: SessionRecordLite[], date: string, timezone: string): number {
  const observedSessions = new Set<string>()
  let seconds = 0
  for (const record of records) {
    if (!Array.isArray(record.goalActiveIntervals)) continue
    const key = record.sessionId ?? record.id
    if (observedSessions.has(key)) continue
    observedSessions.add(key)
    seconds += practiceGoalSeconds(record.goalActiveIntervals, date, timezone)
  }
  return seconds + sumTodaySessionSeconds(records.filter((record) => !Array.isArray(record.goalActiveIntervals)
    && !observedSessions.has(record.sessionId ?? record.id)), date)
}

/* 进度加载与账号命名空间绑定:登录/切账号后 namespaceKey 变化会重新读取,
   避免把上一个账号的内存数据带进新账号。
   P2「服务端权威 + 本地缓存」:先读本地缓存(离线立即可用),再拉 GET /progress + /checkins
   合并权威数据;写路径(打卡/练习落账)乐观更新本地 + syncOrEnqueue 上云,成功后经
   requestProgressResync 重新拉取纠正漂移;syncState 暴露「已同步 / 已保存本机，待同步」。
   ready 语义 = 「当前命名空间的本地缓存已装载」:切账号时不再用旧账号数据先渲染一帧
   (避免旧数据闪现/被写回新账号),服务端合并只发生在本账号本地装载完成之后。 */

export function useDailyChest({ enabled, onOpened }: { enabled: boolean; onOpened: (result: OpenChestResult) => void }) {
  const [chestState, setChestState] = useState<DailyChestState | null>(null)
  const [opened, setOpened] = useState<OpenChestResult | null>(null)
  const [opening, setOpening] = useState(false)
  const [openError, setOpenError] = useState('')
  const [openErrorCode, setOpenErrorCode] = useState<'offline' | 'failed' | null>(null)
  /* onOpened 经 ref 调用:避免因回调身份变化重拉宝箱状态 */
  const onOpenedRef = useRef(onOpened)
  onOpenedRef.current = onOpened
  const refresh = useCallback(async () => {
    try { setChestState(await fetchDailyChest()) } catch { setChestState(null) }
  }, [])
  useEffect(() => {
    setChestState(null)
    if (enabled) void refresh()
  }, [enabled, refresh])
  const open = async () => {
    if (opening) return
    setOpening(true)
    setOpenError('')
    setOpenErrorCode(null)
    try {
      const result = await openDailyChest()
      if (result.spiritDrop && !result.alreadyOpened) announceSpiritDrop(result.spiritDrop)
      setOpened(result)
      setChestState((current) => current ? {
        ...current,
        pending: null,
        today: current.today ? { ...current.today, status: 'opened', reward: result.reward, openedAt: result.openedAt } : null,
      } : current)
      onOpenedRef.current(result)
    } catch (error) {
      // 诚实口径:离线/失败都不动积分,资格由服务端保留
      if (isOfflineError(error)) {
        setOpenErrorCode('offline')
        setOpenError('打开宝箱需要联网：宝箱已为你保留，联网后再来点我吧。')
      } else if (error instanceof Error) setOpenError(error.message)
      else {
        setOpenErrorCode('failed')
        setOpenError('宝箱暂时没有打开，请稍后再试。')
      }
    } finally {
      setOpening(false)
    }
  }
  return { chestState, opened, opening, openError, openErrorCode, refresh, open, closeOpened: () => setOpened(null) }
}

/* 把开箱结果落进本地 progress:积分以服务端返回的绝对值为准;
   道具奖入道具袋去重(已拥有时服务端已折算积分,见 routes-rewards);
   dailyChestDates 记录已开日期(本地展示口径,权威在服务端 chest 表)。 */

export function applyOpenedChestToProgress(progress: Progress, result: OpenChestResult): Progress {
  const next: Progress = { ...progress, points: result.points ?? progress.points }
  if (result.reward.kind === 'item' && result.reward.itemId && !next.inventory.includes(result.reward.itemId)) {
    next.inventory = [...next.inventory, result.reward.itemId]
  }
  const dates = new Set(next.dailyChestDates ?? [])
  dates.add(result.date)
  next.dailyChestDates = [...dates].sort()
  return next
}

/* 宝箱入口条:有待开宝箱时给出「打开宝箱」按钮;打开失败的提示就地展示(资格保留)。 */

export function DailyChestEntry({ chest }: { chest: ReturnType<typeof useDailyChest> }) {
  const s = usePracticeToolsText()
  if (!chest.chestState?.pending) return null
  return <div className="daily-chest-entry">
    <span className="daily-chest-entry-label"><Gift size={15} />{s('有一个每日宝箱待打开')}</span>
    <button type="button" className="sd-btn daily-chest-open" disabled={chest.opening} onClick={() => void chest.open()}>
      {s(chest.opening ? '打开中…' : '打开宝箱')}
    </button>
    {chest.openError && <p className="notice" role="status">{chest.openErrorCode === 'offline' ? s('打开宝箱需要联网：宝箱已为你保留，联网后再来点我吧。') : chest.openErrorCode === 'failed' ? s('宝箱暂时没有打开，请稍后再试。') : chest.openError}</p>}
  </div>
}

/* 首页/练习/奖励三页共用的宝箱流程:打开成功 → 落 progress(积分用服务端绝对值)→
   记 chest 流水(referenceId chest:<date>,重放幂等)→ requestProgressResync 重拉权威值。 */

export function useDailyChestFlow(progress: Progress, update: (next: Progress) => void) {
  return useDailyChest({
    enabled: true,
    onOpened: (result) => {
      const next = applyOpenedChestToProgress(progress, result)
      const delta = next.points - progress.points
      if (delta !== 0) recordPoints([{ type: 'chest', amount: delta, referenceId: `chest:${result.date}` }])
      update(next)
      requestProgressResync()
    },
  })
}

/* P4 计时面板(纯渲染):大数字为当前曲谱会话时长;副行为今日累计(已保存+未保存)与目标。
   「结束并保存」把会话落账(syncOrEnqueue,幂等键 timer:<sessionId>);「重新计时」显式放弃。 */

export function DailyChestPop({ result, onClose }: { result: OpenChestResult; onClose: () => void }) {
  const s = usePracticeToolsText()
  const { i18n: language } = useTranslation()
  const reward = result.reward
  const quantity = reward.kind === 'points' ? s('{{count}} 积分', { count: reward.amount ?? 0 }) : s('{{count}} 件', { count: reward.quantity ?? 1 })
  return <AppDialog label={s('今日惊喜宝箱')} overlayClassName="sd-eggpop-overlay" onClose={onClose}>
    <div className="sd-eggpop" onClick={(event) => event.stopPropagation()}>
      <span className="sd-eggpop-spark" aria-hidden="true">✦</span>
      <img className="sd-eggpop-avatar daily-chest-art" src={CHEST_OPEN_ASSET} alt={s('开启的星光宝箱')} />
      <b className="sd-eggpop-name">{s('今日惊喜宝箱')}</b>
      <p className="sd-eggpop-line">{reward.kind === 'points' ? s('叮——宝箱里跳出 {{count}} 积分！明天打卡还能再开一次哦。', { count: reward.amount ?? 0 }) : s('哇，宝箱里是一件礼物：「{{name}}」！已经放进你的道具袋啦。', { name: reward.name })}</p>
      <p className="sd-eggpop-line"><small>{s('奖励：{{name}} · 数量：{{quantity}} · 来源：{{source}} · 时间：{{time}}', { name: reward.name, quantity, source: reward.source ?? s('每日宝箱'), time: formatChestTime(reward.awardedAt ?? result.openedAt, language.resolvedLanguage ?? language.language) })}</small></p>
      <button type="button" className="sd-btn sd-btn-primary" onClick={onClose}>{s('收下啦')}</button>
    </div>
  </AppDialog>
}

export type VideoAudioData = { samples: Float32Array; sampleRate: number }

export type VideoAudioDecoder = (file: File) => Promise<VideoAudioData>

export const MAX_STORED_VIDEO_BYTES = 100 * 1024 * 1024

/** 学员端本地视频记录(IndexedDB Blob)的播放器:Object URL 挂载,卸载时释放。 */

/* 斜抱木吉他透明素材:叠加在主角身前,营造正在弹奏的封面感 */

export const GUITAR_PROP_ASSET = './assets/generated/prop-guitar-playing-20260907.webp'
/* 彩蛋图鉴未获得展台的关闭宝箱素材 */

export function customCharName(key: string, fallback: string): string {
  const username = currentSessionUsername()
  const map = username ? findAccount(username)?.profile?.characterNames : undefined
  const custom = map?.[key]?.trim()
  return custom || fallback
}

export function GuideLine({ role, children, className, packId }: { role: GuideRole; children: ReactNode; className?: string; packId?: string }) {
  const { t } = useTranslation()
  const username = currentSessionUsername()
  const accountPackId = username ? findAccount(username)?.profile?.storyPackId : undefined
  const speaker = resolveGuideSpeaker(authorizedGuidePackId(username, packId ?? accountPackId), role)
  const name = customCharName(`speaker:${speaker.name}`, speaker.name)
  return <div className={`sd-guide${className ? ` ${className}` : ''}`}>
    <img className="sd-guide-avatar" src={resolvePrivateAssetUrl(speaker.asset, username, NEUTRAL_CHARACTER_ASSET)} alt={t('guide.hintAlt', { name })} />
    <span className="sd-guide-text"><b>{name}</b>{children}</span>
  </div>
}

/* 一一女王弹吉他专用整体立绘:手部与吉他一体绘制,避免"立绘+吉他道具"叠加产生的错位怪手 */

export const YIYI_GUITAR_ASSET = './assets/generated/avatar-yiyi-guitar-20260907.webp'

/* 本账号生成素材记录:挂载读取 + 4 秒轻量刷新(内容不变不 setState);
   P5 轮询负责写库,这里负责读——生成完成后展示台自动从 fallback 替换为专属素材。 */

export function useMyAssets(): GeneratedAsset[] {
  const username = currentSessionUsername()
  const [assets, setAssets] = useState<GeneratedAsset[]>([])
  useEffect(() => {
    let cancelled = false
    /* Clear the previous account immediately.  IndexedDB reads are async; without
       an account-bound effect a fast logout/login can briefly render private
       reaction or equipment artwork from the previous account. */
    setAssets([])
    const refresh = async () => {
      const records = await loadMyAssets()
      if (cancelled || currentSessionUsername() !== username) return
      setAssets((previous) => {
        const same = previous.length === records.length
          && previous.every((item, index) => item.id === records[index]?.id && item.status === records[index]?.status && item.assetUrl === records[index]?.assetUrl)
        return same ? previous : records
      })
    }
    void refresh()
    const timer = window.setInterval(() => void refresh(), 4000)
    return () => { cancelled = true; window.clearInterval(timer) }
  }, [username])
  return assets
}

/* 动作彩蛋(P7,规格 7.2–7.3):全局一个反应状态,事件触发时抽取(连续两次不重复),
   到时自动回静态;不持久化,刷新后不会重播旧动画。 */

/* cover=true 时按「铺满裁切」计算:scale 取宽/高两个方向较大者;
   focus(0–1)决定可视窗口对准画布的焦点(默认居中),并钳位不露边。 */
export function useStageCanvasScale(cover = false, focusX = 0.5, focusY = 0.5): [React.RefObject<HTMLDivElement | null>, number, number, number] {
  const ref = useRef<HTMLDivElement | null>(null)
  const [scale, setScale] = useState(1)
  const [offset, setOffset] = useState<[number, number]>([0, 0])
  useLayoutEffect(() => {
    if (!cover) return
    const avatar = ref.current?.querySelector<HTMLImageElement>('[data-stage-protagonist]')
    if (avatar) alignStageAvatarFeet(avatar)
  }, [cover, scale, offset[0], offset[1]])
  useEffect(() => {
    const element = ref.current
    if (!element) return
    const measureFeet = () => {
      const avatar = element.querySelector<HTMLImageElement>('[data-stage-protagonist]')
      if (avatar) alignStageAvatarFeet(avatar)
    }
    const apply = () => {
      const width = element.clientWidth
      if (width <= 0) return
      if (!cover) { setScale(width / STAGE_CANVAS_WIDTH); return }
      const height = element.clientHeight
      if (height <= 0) return
      const next = Math.max(width / STAGE_CANVAS_WIDTH, height / STAGE_CANVAS_HEIGHT)
      setScale(next)
      const clamp = (value: number, range: number) => Math.min(0, Math.max(-range, value))
      const x = clamp(focusX * width - (STAGE_CANVAS_WIDTH / 2) * next, STAGE_CANVAS_WIDTH * next - width)
      const y = clamp(focusY * height - (STAGE_CANVAS_HEIGHT / 2) * next, STAGE_CANVAS_HEIGHT * next - height)
      setOffset([x, y])
      // Expose the visible logical window so the Home hero can keep the whole
      // character inside a cover-cropped background. Normal stages are unchanged.
      element.style.setProperty('--stage-visible-left', `${-x / next}px`)
      element.style.setProperty('--stage-visible-width', `${width / next}px`)
      element.style.setProperty('--stage-visible-height', `${height / next}px`)
      element.style.setProperty('--stage-visible-bottom', `${Math.max(0, STAGE_CANVAS_HEIGHT - (height - y) / next)}px`)
      measureFeet()
    }
    apply()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(apply)
    observer?.observe(element)
    return () => observer?.disconnect()
  }, [cover, focusX, focusY])
  return [ref, scale, offset[0], offset[1]]
}

/** 商城道具在展示台的视觉状态(P5 红线:商城缩略图永不进展示台)。 */

export type StageItemVisual =
  | { state: 'ready'; url: string }
  | { state: 'pending' }
  | { state: 'failed'; reason?: string }
  | { state: 'missing' }

/* 主角展示台场景卡(规格 6.1 固定槽位 + P8):
   基准画布 1000×700,transform: scale() 整体缩放,槽位一律画布 px 坐标,
   不用 calc(50% - Npx) 这类窄屏负偏移定位。
   层级:背景 0 → 墙面 10 → 地面 20 → 桌面 30 → 配角 40 → 主角 50 → 手持 60 → 头部框 70 → 氛围 80 → 反应 100。
   一槽一件;placements 的 scale/offsetX/offsetY 经 CSS 变量(--slot-scale/--slot-ox/--slot-oy)参与渲染。
   商城道具按素材状态渲染:服务端 generated_assets 任务(kind='equipment')优先,
   本地桥接队列(shop-stage-item)兜底;无记录不渲染,queued/generating/failed 三态占位。
   贴身装备(head/hand 槽)锚定在主角身上(角色合成图层);独立道具走独立槽位透明素材。
   reaction 触发时主角节点原地换成动作素材(同一锚点同一节点,绝不叠加第二个主角);
   展示台只呈现人物和装扮,不在画面上叠加台词或状态提示。
   首页 hero 与奖励页展示台共用,避免两处分层逻辑漂移。 */

export function useStageMobileViewport(): boolean {
  const [mobile, setMobile] = useState(() => typeof window !== 'undefined' && Boolean(window.matchMedia?.('(max-width: 767px)').matches))
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return
    const media = window.matchMedia('(max-width: 767px)')
    const refresh = () => setMobile(media.matches)
    refresh()
    media.addEventListener('change', refresh)
    return () => media.removeEventListener('change', refresh)
  }, [])
  return mobile
}

export type StageGeometry = { scale: number; offsetX: number; offsetY: number }

export function StageScene({ progress, className, withGuitar = false, withDecorations = false, showAppearance = true, showBackground = true, reaction = null, coverFit = false, coverFocus, backgroundOverride, editing = false, onPlacementGeometry, visibleHeightTarget }: { progress: Progress; className?: string; withGuitar?: boolean; withDecorations?: boolean; /** 首页保留陪练角色但不显示商城外观。 */ showAppearance?: boolean; showBackground?: boolean; reaction?: StageReaction | null; coverFit?: boolean; coverFocus?: { x?: number; y?: number }; backgroundOverride?: { desktop: string; mobile: string }; editing?: boolean; onPlacementGeometry?: (itemId: string, geometry: StageGeometry) => void; visibleHeightTarget?: number }) {
  const avatar = getAvatar(progress.avatarId ?? 'yiyi-queen') ?? AVATARS[0]
  const assets = useMyAssets()
  const serverTasks = useServerAssetTasks()
  const effectiveFocusY = coverFit ? Math.min(coverFocus?.y ?? 0.16, 0.22) : (coverFocus?.y ?? 0.5)
  const [stageRef, stageScale, stageOx, stageOy] = useStageCanvasScale(coverFit, coverFocus?.x ?? 0.5, effectiveFocusY)
  const mobileViewport = useStageMobileViewport()
  const equipped = getEquippedItems(progress)
  const username = currentSessionUsername()
  const world = username ? findAccount(username)?.profile?.world : undefined
  /* 主角名与形象:统一展示层(计划 §5)——服务端 /presentation 的 approved 图优先;
     未确认/无花名册(如 ken)时回退本机世界档案与 idle 素材管线 */
  const protagonist = useProtagonistPresentation(progress)
  const protagonistName = protagonist.name
  /* 统一角色外观(2026-10-03 §一):皮肤替换完整主角形象(素材未完成时保留 approved 基础形象);
     边框/徽章为透明独立叠加层;旧存档里的旧版外观先迁移 */
  const appearance = appearanceOf(migrateLegacyAppearance(progress))
  /* 旧存档默认值是 Ken 的水晶城堡；普通默认角色若从未主动选过背景，改用默认 IP 琴房。
     Ken 和已有个性化世界继续尊重其原场景，不做覆盖式迁移。 */
  const storedStageId = progress.stageBgId ?? DEFAULT_STAGE_BACKGROUND_ID
  const stageId = username !== 'ken' && storedStageId === DEFAULT_STAGE_BACKGROUND_ID
    ? DEFAULT_IP_STAGE_BACKGROUND_ID
    : storedStageId
  const stageBg = getStageBackground(stageId) ?? STAGE_BACKGROUNDS[0]
  /* Only Ken's legacy queen world has a dedicated guitar-pose asset.  Never
     let that private fallback render for an ordinary learner whose
     presentation request is offline or still loading. */
  const guitarPose = withGuitar && !protagonist.isApproved && username === 'ken' && avatar.id === 'yiyi-queen'
  const placements = withDecorations ? stagePlacements(progress, assets) : []
  /* QQ 秀式自由摆放编辑(2026-10-03):独立道具可拖拽/缩放;草稿几何即改即显,
     松手经 onPlacementGeometry 提交(本地 progress.stageLayout + 服务端 PATCH) */
  const [selectedItemId, setSelectedItemId] = useState<string | null>(null)
  const [draftGeometry, setDraftGeometry] = useState<Record<string, StageGeometry>>({})
  useEffect(() => {
    if (!editing) { setSelectedItemId(null); setDraftGeometry({}) }
  }, [editing])
  const geometryOf = (placement: StagePlacement): StageGeometry =>
    draftGeometry[placement.itemId] ?? { scale: placement.scale, offsetX: placement.offsetX, offsetY: placement.offsetY }
  const commitGeometry = (itemId: string, geometry: StageGeometry) => {
    const clamped = clampStageGeometry(geometry)
    setDraftGeometry((draft) => ({ ...draft, [itemId]: clamped }))
    onPlacementGeometry?.(itemId, clamped)
  }
  const editablePlacement = (placement: StagePlacement) =>
    stageItemContact(placement.itemId) !== 'body' && !isOnHeadOverlayItem(placement.itemId)
  const startStageDrag = (event: ReactPointerEvent<HTMLDivElement>, placement: StagePlacement) => {
    if (!editing || !editablePlacement(placement)) return
    event.preventDefault()
    const element = event.currentTarget
    element.setPointerCapture?.(event.pointerId)
    setSelectedItemId(placement.itemId)
    const start = geometryOf(placement)
    /* 防守:异常环境(测试桩/ exotic 输入设备)缺 clientX 时按 0 起点,不产生 NaN 偏移 */
    const startX = typeof event.clientX === 'number' ? event.clientX : 0
    const startY = typeof event.clientY === 'number' ? event.clientY : 0
    /* 画布缩放首帧未测量时按 1 换算(防守:0/NaN 不产生无限/NaN 偏移) */
    const dragScale = stageScale > 0 && Number.isFinite(stageScale) ? stageScale : 1
    const onMove = (move: PointerEvent) => {
      const dx = (move.clientX - startX) / dragScale
      const dy = (move.clientY - startY) / dragScale
      setDraftGeometry((draft) => ({ ...draft, [placement.itemId]: clampStageGeometry({ ...start, offsetX: start.offsetX + dx, offsetY: start.offsetY + dy }) }))
    }
    const onUp = (up: PointerEvent) => {
      element.removeEventListener('pointermove', onMove)
      element.removeEventListener('pointerup', onUp)
      const dx = (up.clientX - startX) / dragScale
      const dy = (up.clientY - startY) / dragScale
      commitGeometry(placement.itemId, { ...start, offsetX: start.offsetX + dx, offsetY: start.offsetY + dy })
    }
    element.addEventListener('pointermove', onMove)
    element.addEventListener('pointerup', onUp)
  }
  const adjustStageScale = (event: ReactWheelEvent<HTMLDivElement>, placement: StagePlacement) => {
    if (!editing || !editablePlacement(placement)) return
    const current = geometryOf(placement)
    commitGeometry(placement.itemId, { ...current, scale: current.scale + (event.deltaY < 0 ? 0.1 : -0.1) })
  }
  const nudgeStageItem = (event: ReactKeyboardEvent<HTMLDivElement>, placement: StagePlacement) => {
    if (!editing || !editablePlacement(placement)) return
    const step = event.shiftKey ? 30 : 10
    const deltas: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0], ArrowRight: [step, 0], ArrowUp: [0, -step], ArrowDown: [0, step],
    }
    const delta = deltas[event.key]
    if (!delta) return
    event.preventDefault()
    const current = geometryOf(placement)
    commitGeometry(placement.itemId, { ...current, offsetX: current.offsetX + delta[0], offsetY: current.offsetY + delta[1] })
  }
  const headPlacements = placements.filter((placement) => placement.slot === 'head')
  /* 皇冠类(id 含 crown)贴主角头顶,按主角头宽比例缩放;其余 head 槽维持原逻辑 */
  const onHeadPlacements = headPlacements.filter((placement) => isOnHeadOverlayItem(placement.itemId))
  /* 头型数据的角色 key:默认角色用 templateId(已实测头宽比),本机目录形象用 avatar id,其余走默认比例 */
  const headCharacterKey = protagonist.templateId ?? avatar.id
  const slotIndexes = new Map<string, number>()
  const slotIndexOf = (placement: StagePlacement) => {
    const index = slotIndexes.get(placement.slot) ?? 0
    slotIndexes.set(placement.slot, index + 1)
    return index
  }
  const companions = withDecorations && world ? world.companions.slice(0, 2) : [] // P8:配角左/配角右两位
  const mobileStageAsset = backgroundOverride?.mobile ?? stageBg.mobileAsset ?? (stageBg.id.startsWith('scene-')
    ? stageBg.asset.replace('-desktop-', '-mobile-')
    : stageBg.asset)
  /* Landscape stage frames (`10:7` / `.stage-scene` / decorated stages & cover heroes)
     always use the landscape `desktop` background asset so a `9:16` vertical portrait
     `mobileAsset` never slices off top-edge fairies/castles inside a `10:7` stage container. */
  const landscapeStageFrame = withDecorations || coverFit || Boolean(className)
  const staticStageFallback = (mobileViewport && !landscapeStageFrame) ? mobileStageAsset : stageBg.asset
  const bgUrl = backgroundOverride
    ? (mobileViewport ? backgroundOverride.mobile : backgroundOverride.desktop)
    : resolveStageAssetUrl(assets, 'stage', 'main-stage', staticStageFallback)
  const avatarFallback = guitarPose
    ? resolvePrivateAssetUrl(YIYI_GUITAR_ASSET, username, protagonist.asset)
    : username !== null && username !== 'ken' && !world
      ? protagonist.asset
      : resolvePrivateAssetUrl(avatar.asset, username, protagonist.asset)
  const avatarUrl = resolveStageAssetUrl(assets, withGuitar ? 'avatar-guitar' : 'avatar-idle', withGuitar ? 'playing' : 'idle', avatarFallback)
  /* 商城道具视觉状态:服务端生成任务优先,本地桥接队列兜底(离线购买/旧记录) */
  const shopItemVisual = (itemId: string): StageItemVisual => {
    const contact = stageItemContact(itemId)
    const task = latestEquipmentTask(serverTasks, itemId, contact === 'body'
      ? { characterId: currentCharacterId, generationVersion: protagonist.approvedVersion }
      : undefined)
    if (task) {
      const status = equipmentTaskStatus(task)
      if (status === 'succeeded' && task.assetPath) return { state: 'ready', url: mediaAssetUrl(task.assetPath) }
      if (status === 'failed') return { state: 'failed', reason: task.errorMessage }
      if (status === 'queued' || status === 'generating') return { state: 'pending' }
    }
    const record = assets.find((asset) => asset.kind === 'shop-stage-item' && asset.variant === itemId)
    if (!record) {
      /* 官方透明素材即舞台素材的独立场景摆件:
         改名或新增道具没有逐账号生成记录也能上展示台,不再静默消失 */
      const builtin = stageItemContact(itemId) === 'standalone' ? itemBuiltinStageBitmap(itemId) : undefined
      if (builtin) return { state: 'ready', url: builtin }
      return { state: 'missing' }
    }
    if (record.status === 'ready' && record.assetUrl) return { state: 'ready', url: resolveAssetUrl(record) }
    if (record.status === 'failed') return { state: 'failed', reason: record.errorMessage }
    return { state: 'pending' }
  }
  /* scale/offsetX/offsetY 真正参与渲染(P8):经 CSS 变量注入,样式层 translate/scale 消费 */
  const slotStyle = (placement: StagePlacement): CSSProperties => ({
    zIndex: placement.zIndex,
    '--slot-scale': placement.scale,
    '--slot-ox': `${placement.offsetX}px`,
    '--slot-oy': `${placement.offsetY}px`,
  } as CSSProperties)
  /* 头顶覆盖道具(皇冠类)的比例定位:宽度=头宽×0.55、头顶线(含素材底边补偿)、头中心,全部走立绘盒分数(不硬编码像素) */
  const onHeadStyle = (placement: StagePlacement): CSSProperties => {
    const fit = stageHeadFitFor(headCharacterKey)
    return {
      '--on-head-w': `${onHeadWidthRatio(placement.itemId, headCharacterKey) * 100}%`,
      '--on-head-x': `${fit.centerXRatio * 100}%`,
      '--on-head-y': `${(1 - fit.topRatio - ON_HEAD_TUCK_RATIO) * 100}%`,
    } as CSSProperties
  }
  const renderStageItem = (placement: StagePlacement, itemClass: string, ariaHidden: boolean, extraStyle?: CSSProperties) => {
    const style = extraStyle ? { ...slotStyle(placement), ...extraStyle } : slotStyle(placement)
    const isShopItem = SHOP_ITEMS.some((item) => item.id === placement.itemId)
    if (isShopItem) {
      const visual = shopItemVisual(placement.itemId)
      if (visual.state === 'missing') return null
      if (visual.state === 'ready') {
        return <CutoutImage key={placement.itemId} className={itemClass} style={style} src={visual.url} alt={ariaHidden ? '' : itemThumbnail(placement.itemId).alt} aria-hidden={ariaHidden || undefined} fallbackKind="character" />
      }
      const label = visual.state === 'failed' ? '素材生成失败' : '素材生成中'
      /* Keep the honest state available to screen readers/tests without
         painting status text over the illustrated stage. */
      return <span key={placement.itemId} className={`${itemClass} sd-stage-slot-pending${visual.state === 'failed' ? ' is-failed' : ''}`} style={style} role="img" aria-label={`${itemThumbnail(placement.itemId).alt}：${label}`}><span className="sr-only">{label}</span></span>
    }
    const thumb = itemThumbnailChain(placement.itemId)
    return <BitmapImage key={placement.itemId} className={itemClass} style={style} srcs={thumb.srcs} alt={ariaHidden ? '' : thumb.alt} aria-hidden={ariaHidden || undefined} />
  }
  /* 头顶覆盖道具:配置了专用头顶素材(ON_HEAD_ITEM_RULES.asset,舞台专用,绝非商城缩略图)时优先;
     否则与墙面道具同一素材口径——专属生成素材 ready 渲染,三态占位,无记录不渲染 */
  const renderOnHeadItem = (placement: StagePlacement) => {
    const dedicatedAsset = ON_HEAD_ITEM_RULES[placement.itemId]?.asset
    if (dedicatedAsset) {
      return <BitmapImage key={placement.itemId} className="sd-stage-slot sd-slot-on-head" style={{ ...slotStyle(placement), ...onHeadStyle(placement) }} srcs={[dedicatedAsset]} alt="" aria-hidden="true" />
    }
    return renderStageItem(placement, 'sd-stage-slot sd-slot-on-head', true, onHeadStyle(placement))
  }
  /* 反应素材:动作素材未就绪时回退静态主角(规格 7.3,不做"商城图闪现");
     主角展示图:已确认(approved)生成图优先,否则维持现有 idle/fallback 管线 */
  const reactionVariant = reaction ? reaction.id.replace('reaction-', '') : ''
  const currentWorld = username ? findAccount(username)?.profile?.world : undefined
  const currentCharacterId = protagonist.id ?? currentWorld?.protagonist.id
  /* Body-contact equipment is generated as a complete approved-character
     design. Never render that result as a second sticker over the old avatar. */
  const bodyEquipment = placements
    .filter((placement) => stageItemContact(placement.itemId) === 'body')
    .map((placement) => ({
      placement,
      task: latestEquipmentTask(serverTasks, placement.itemId, {
        characterId: currentCharacterId,
        generationVersion: protagonist.approvedVersion,
      }),
    }))
    .find(({ task }) => task
      && task.status === 'succeeded'
      && Boolean(task.assetPath)
      && task.characterId === currentCharacterId)
  const localReaction = reaction ? assets.find((asset) => asset.kind === 'avatar-reaction'
    && asset.variant === reactionVariant
    && asset.characterId === currentCharacterId
    && asset.status === 'ready'
    && Boolean(asset.assetUrl)
    && (!currentWorld || (asset.worldId === currentWorld.worldId && asset.generationVersion === currentWorld.generationVersion))) : undefined
  const serverReaction = reaction ? serverTasks.find((task) => task.kind === 'avatar-reaction'
    && task.variant === reactionVariant
    && task.characterId === currentCharacterId
    && task.status === 'succeeded'
    && Boolean(task.assetPath)) : undefined
  /* Ordinary accounts may have a legacy avatar-idle record in IndexedDB.  It
     must not override the stable default presentation fallback. */
  const usePresentationAsset = protagonist.isRemote
    || Boolean(builtinSpeakerAssetByTemplateId(protagonist.templateId))
    || (username !== 'ken' && !world)
  /* §一 皮肤:优先取当前主角、当前版本的整套动图;
     素材未完成/生成中/失败回退 approved 基础形象,不借别人的角色图。 */
  const skinAssetSrc = (() => {
    /* The homepage uses the same stage renderer as the shop, but its hero is
       a clean scene composition.  Keep all appearance replacement layers out
       when the caller opts out: an old opaque v1 GIF must never paint a
       square patch over the hero.  Companions and standalone stage props are
       still rendered from `placements` below. */
    if (!showAppearance) return null
    const skinId = skinForCharacter(appearance, currentCharacterId, protagonist.approvedVersion)
    /* Keep a complete fixed skin visible during a reaction. Reaction motion is
       applied to the same image node; falling back to the unskinned base art
       would make an equipped outfit disappear for a moment. */
    if (!skinId) return null
    const official = staticSkinGif(skinId, protagonist.templateId)
    if (official) return official
    const variants = [`${skinId}:gif`]
    for (const variant of variants) {
      const task = serverTasks.find((entry) => entry.kind === 'skin'
        && entry.variant === variant
        && entry.characterId === currentCharacterId
        && Boolean(protagonist.approvedVersion)
        && entry.generationVersion === protagonist.approvedVersion
        && entry.status === 'succeeded'
        && Boolean(entry.assetPath))
      if (task?.assetPath) return mediaAssetUrl(task.assetPath)
      const record = assets.find((asset) => asset.kind === 'skin'
        && asset.variant === variant
        && asset.characterId === currentCharacterId
        && Boolean(protagonist.approvedVersion)
        && asset.generationVersion === protagonist.approvedVersion
        && asset.status === 'ready'
        && Boolean(asset.assetUrl))
      if (record?.assetUrl) return resolveAssetUrl(record)
    }
    return null
  })()
  const protagonistSrc = skinAssetSrc ?? (reaction && serverReaction?.assetPath
    ? mediaAssetUrl(serverReaction.assetPath)
    : reaction && localReaction
      ? resolveAssetUrl(localReaction)
      : showAppearance && bodyEquipment?.task?.assetPath
        ? mediaAssetUrl(bodyEquipment.task.assetPath)
      : (() => {
        /* Homepage is a clean scene composition.  Built-in characters have a
           stable transparent identity asset; prefer it over an old approved
           full-frame export so a cream matte can never become a rectangle in
           the hero.  Custom characters still use their approved asset. */
        /* The legacy Queen roster sometimes omits templateId while keeping
           the display name.  Do not fall through to its opaque full-frame
           export: that is the cream rectangle seen on the homepage.  Resolve
           the stable transparent identity asset from either field. */
        const homeTemplateId = protagonist.templateId
          ?? (protagonist.name === '一一女王' || avatar.id === 'yiyi-queen' ? 'yiyi-queen' : undefined)
        const homeIdentityAsset = !showAppearance && protagonist.templateId
          ? builtinCharacterAsset({
            templateId: protagonist.templateId,
            source: protagonist.templateId === 'yiyi-queen' ? 'legacy' : 'default',
            name: protagonist.name,
          })
          : null
        const homeIdentityFallback = !showAppearance && !homeIdentityAsset && homeTemplateId
          ? builtinCharacterAsset({
            templateId: homeTemplateId,
            source: homeTemplateId === 'yiyi-queen' ? 'legacy' : 'default',
            name: protagonist.name,
          })
          : null
        if (homeIdentityAsset || homeIdentityFallback) {
          const identity = homeIdentityAsset ?? homeIdentityFallback!
          return resolvePrivateAssetUrl(identity, username, identity)
        }
        const candidate = usePresentationAsset ? protagonist.asset : avatarUrl
        /* Homepage hero layers must be transparent. Old comic/full-frame
           exports have an opaque cream matte; keep the scene clean until a
           proper approved asset exists instead of flashing a rectangle. */
        return isLegacyFullFrameCharacterAsset(candidate) ? NEUTRAL_CHARACTER_ASSET : candidate
      })())
  /* §一 边框/徽章:边框是整个展示台的相框，徽章固定在画布右上角。 */
  const borderThumb = showAppearance && appearance.borderId ? itemThumbnailChain(legacyIdOfAppearance(appearance.borderId)) : null
  const badgeThumb = showAppearance && appearance.badgeId ? itemThumbnailChain(legacyIdOfAppearance(appearance.badgeId)) : null
  /* §四 可见主体尺寸:alpha bbox 实测可见高度,把主角可见高度钉在页面指定的容器比例;
     不再用透明 PNG 外框当人物尺寸。测量失败保留 CSS 高度。 */
  const applyVisibleHeightTarget = useCallback((image: HTMLImageElement) => {
    if (!visibleHeightTarget) return
    const src = image.currentSrc || image.src
    const host = stageRef.current
    if (!host) return
    void measureAlphaBox(src).then((box) => {
      if (!box || box.visibleHeightRatio <= 0 || (image.currentSrc || image.src) !== src || stageRef.current !== host) return
      const containerHeight = host.clientHeight
      const scale = stageScale > 0 && Number.isFinite(stageScale) ? stageScale : 1
      const canvasHeight = Math.min(580, (containerHeight * visibleHeightTarget) / (box.visibleHeightRatio * scale))
      image.style.height = `${Math.round(canvasHeight)}px`
      alignStageAvatarFeet(image)
    })
  }, [visibleHeightTarget, stageRef, stageScale])
  useLayoutEffect(() => {
    const image = stageRef.current?.querySelector<HTMLImageElement>('[data-stage-protagonist]')
    if (image?.complete && image.naturalWidth) applyVisibleHeightTarget(image)
  }, [applyVisibleHeightTarget, protagonistSrc, stageOx, stageOy])
  return <div className={`sd-avatar-stage${borderThumb ? ' has-stage-border' : ''}${className ? ` ${className}` : ''}${coverFit ? ' is-cover' : ''}`} ref={stageRef} style={showBackground ? { backgroundImage: `url("${bgUrl}")`, backgroundPosition: 'center 6%' } : undefined}>
    <div className="sd-stage-canvas" style={{ transform: coverFit ? `translate(${stageOx}px, ${stageOy}px) scale(${stageScale})` : `scale(${stageScale})` }}>
      {showBackground && <img className="sd-stage-bg scene-background" src={bgUrl} alt="" aria-hidden="true" data-image-fallback="scene" fetchPriority="high" decoding="async" style={{ objectPosition: 'center 6%' }} />}
      <div className="stage-spotlight-aura" aria-hidden="true" />
      <div className="stage-floor-pedestal" aria-hidden="true" />
      {placements.filter((placement) => stageItemContact(placement.itemId) !== 'body' && !isOnHeadOverlayItem(placement.itemId)).map((placement) => {
        const slotIndex = slotIndexOf(placement)
        const itemClass = `sd-stage-slot sd-slot-${placement.slot} sd-slot-${placement.slot}-${slotIndex}`
        if (!editing) return renderStageItem(placement, itemClass, false)
        const geometry = geometryOf(placement)
        return (
          <div
            key={placement.itemId}
            className={`${itemClass} sd-stage-edit-item${selectedItemId === placement.itemId ? ' is-selected' : ''}`}
            style={{ ...slotStyle({ ...placement, ...geometry }), touchAction: 'none' }}
            role="button"
            tabIndex={0}
            aria-pressed={selectedItemId === placement.itemId}
            aria-label={`调整${itemThumbnail(placement.itemId).alt}的位置和大小`}
            onPointerDown={(event) => startStageDrag(event, placement)}
            onWheel={(event) => adjustStageScale(event, placement)}
            onKeyDown={(event) => nudgeStageItem(event, placement)}
          >
            {renderStageItem(placement, 'sd-stage-edit-item-content', true)}
          </div>
        )
      })}
      {companions.map((companion, index) => {
        const record = assets.find((asset) => asset.kind === 'companion' && asset.variant === companion.id)
        if (!record) return null
        return <CutoutImage key={companion.id} className={`sd-stage-slot sd-slot-companion sd-slot-companion-${index}`} style={{ zIndex: STAGE_SLOT_Z_INDEX.companion }} src={resolveAssetUrl(record)} alt={`${companion.name}配角形象`} fallbackKind="character" />
      })}
      {/* 主角节点:反应时原地换动作素材(同锚点同节点),DOM 中永远只有一个主角;
          皇冠类头顶道具挂在锚点内,随主角立绘盒按比例缩放(头宽×0.55) */}
      <div className="sd-stage-avatar-anchor" style={{ zIndex: STAGE_LAYER.mainCharacter }}>
        {/* A presentation response can replace a fallback id with its server id
            while keeping the same artwork. Preserve the decoded/measured node;
            only a different account or source needs fresh cutout state. */}
        <CutoutImage key={`${username}:${protagonistSrc}`} className={`sd-stage-avatar${reaction ? ` ${reaction.animationClass}` : ''}`} src={protagonistSrc} alt={`${protagonistName}主角形象`} data-stage-protagonist="true" data-character-id={currentCharacterId} data-character-version={protagonist.approvedVersion} data-reaction={reaction ? reaction.id : undefined} fallbackKind="character" forceCutout={!showAppearance} onLoad={(event) => { alignStageAvatarFeet(event.currentTarget); applyVisibleHeightTarget(event.currentTarget) }} />
        {onHeadPlacements.map((placement) => renderOnHeadItem(placement))}
      </div>
      {/* 徽章是展示台级角标：固定在画布右上角，独立于主角锚点，不随角色大小或动作漂移。 */}
      {badgeThumb && <BitmapImage className="sd-stage-slot sd-stage-badge" style={{ zIndex: STAGE_LAYER.frame + 1 }} srcs={badgeThumb.srcs} alt="" aria-hidden="true" />}
      {withGuitar && !guitarPose && !reaction && !protagonist.isApproved && <img className="sd-stage-guitar" style={{ zIndex: STAGE_LAYER.hand }} src={GUITAR_PROP_ASSET} alt="" aria-hidden="true" />}
      {/* 外观边框不是头像圈：它覆盖整个 1000×700 展示台，保持场景、角色和徽章在同一相框内。 */}
      {borderThumb && <BitmapImage className="sd-stage-border sd-stage-border-frame" style={{ zIndex: STAGE_LAYER.frame }} srcs={borderThumb.srcs} alt="" aria-hidden="true" />}
    </div>
    {editing && <div className="sd-stage-edit-bar" role="toolbar" aria-label="摆放编辑工具">
      {selectedItemId && placements.some((placement) => placement.itemId === selectedItemId) ? (() => {
        const selected = placements.find((placement) => placement.itemId === selectedItemId)!
        const geometry = geometryOf(selected)
        return <>
          <span className="sd-stage-edit-name">{itemThumbnail(selected.itemId).alt}</span>
          <button type="button" aria-label="缩小一点" onClick={() => commitGeometry(selected.itemId, { ...geometry, scale: geometry.scale - 0.1 })}>−</button>
          <button type="button" aria-label="放大一点" onClick={() => commitGeometry(selected.itemId, { ...geometry, scale: geometry.scale + 0.1 })}>＋</button>
          <button type="button" onClick={() => commitGeometry(selected.itemId, { scale: 1, offsetX: 0, offsetY: 0 })}>复位</button>
        </>
      })() : null}
    </div>}
  </div>
}

/* ── 统一角色展示层(CharacterPresentation,计划 §5):首页/壳层展示主角与陪练小队
   一律从这里读,不再直接读旧 AVATARS 作为主数据。
   数据源优先级:服务端 GET /presentation(花名册 activeProtagonist/companions/candidates,
   展示图只取用户已确认的 approvedAsset;生成中/待确认的新图绝不出现)
   → 本机世界档案(world.protagonist/companions)+ 已生成素材
   → 内置插画兜底(素材未确认前保留原角色形象,诚实不伪造)。 ── */

/** 统一角色展示数据(GET /api/v1/presentation);失败/无花名册时返回 null,调用方回退本机档案。 */
export function usePresentation(): CharacterPresentation | null {
  const username = currentSessionUsername()
  const [snapshot, setSnapshot] = useState<{ username: string | null; value: CharacterPresentation | null }>(() => ({ username, value: null }))
  const refreshVersion = useRef(0)
  useEffect(() => {
    let cancelled = false
    /* Account-scoped presentation: clear the previous account immediately so
       a fast account switch cannot paint private artwork for one frame. */
    setSnapshot({ username, value: null })
    const refresh = () => {
      const version = ++refreshVersion.current
      fetchPresentation()
        .then((result) => {
          if (!cancelled && version === refreshVersion.current) setSnapshot({ username, value: result })
        })
        .catch(() => {
          if (!cancelled && version === refreshVersion.current) setSnapshot({ username, value: null })
        })
    }
    refresh()
    const unsubscribe = subscribePresentationInvalidation(refresh)
    return () => { cancelled = true; unsubscribe() }
  }, [username])
  return snapshot.username === username ? snapshot.value : null
}

export type ProtagonistPresentation = {
  /** Stable account-scoped character id; never derive asset ownership from an editable name. */
  id?: string
  /** Stable built-in template id when this is one of the published default characters. */
  templateId?: string
  name: string
  asset: string
  /** 形象描述(服务端主角给性格,本机档案给 AVATARS 文案)。 */
  description?: string
  /** true 表示 asset 是用户已确认(approved)的生成图;false 表示 fallback/idle 兜底。 */
  isApproved?: boolean
  /** true 表示当前角色来自服务端花名册（包括默认模板的静态图）。 */
  isRemote?: boolean
  /** 当前已批准角色图版本；衍生动作只能与它一致。 */
  approvedVersion?: string
}

/** 当前主角展示:名称与形象以服务端 /presentation 为准(仅 approved 图);
   无花名册(如 ken)或未确认素材时回退本机世界档案与 idle 素材管线。 */
export function useProtagonistPresentation(progress: Progress): ProtagonistPresentation {
  const avatar = getAvatar(progress.avatarId ?? 'yiyi-queen') ?? AVATARS[0]
  const assets = useMyAssets()
  const presentation = usePresentation()
  const username = currentSessionUsername()
  const world = username ? findAccount(username)?.profile?.world : undefined
  /* Ordinary learner accounts start from the default six-character world.  A
     legacy progress record may still carry Ken's yiyi avatar before the
     presentation request resolves; use the stable pangda template instead of
     leaking that private asset during the offline/first-paint fallback. */
  /* 引导把稳定默认模板 id 写入 progress；这些 id 不属于旧 AVATARS 目录。
     即使已经有 world，离线时也不能经 AVATARS[0] 退成女王/中性占位。 */
  const defaultTemplateAsset = builtinSpeakerAssetByTemplateId(progress.avatarId)
  const defaultLearnerFallback = username !== 'ken' && !world
  if ((defaultTemplateAsset || defaultLearnerFallback) && !presentation?.activeProtagonist) {
    const templateId = defaultTemplateAsset ? progress.avatarId! : 'pangda'
    const fallbackSpeaker = PACK_SPEAKERS['default-six'].find((speaker) => speaker.asset === defaultTemplateAsset)
      ?? resolveGuideSpeaker('default-six', 'encourage')
    return {
      id: world?.protagonist.id ?? `default:${templateId}`,
      templateId,
      name: world?.protagonist.name ?? customCharName(`avatar:${templateId}`, fallbackSpeaker.name),
      asset: defaultTemplateAsset ?? fallbackSpeaker.asset,
      description: world?.protagonist.personality ?? '默认练琴伙伴',
      isApproved: false,
      isRemote: false,
    }
  }
  const fallbackName = avatar.id === AVATARS[0].id && world?.protagonist.name
    ? world.protagonist.name
    : customCharName(`avatar:${avatar.id}`, avatar.name)
  const fallbackAsset = resolvePrivateAssetUrl(resolveStageAssetUrl(assets, 'avatar-idle', 'idle', avatar.asset), username, NEUTRAL_CHARACTER_ASSET)
  const remote = presentation?.activeProtagonist
  if (remote) {
    /* The aggregate approvedAsset belongs to the active protagonist only.
       Guard the id so a late response or malformed payload cannot paint the
       previous character's image after a stage switch. */
    const approved = presentation?.approvedAsset
    const approvedForRemote = approved?.characterId === remote.id ? approved : undefined
    const approvedPath = approvedForRemote?.assetPath
    return {
      id: remote.id,
      templateId: remote.templateId,
      name: remote.name,
      /* 素材优先级:已确认生成图 → 按角色原名的内置位图(女王/六默认/故事伙伴,名图一致) → 本机档案兜底 */
      /* approved 是唯一允许使用用户生成图的状态；默认六角色按稳定 templateId 取自己的图。
         未知/自定义角色没有 approved 图时使用中性占位，不能借用胖哒/狐狸等其他角色。 */
      asset: approvedPath
        ? mediaAssetUrl(approvedPath)
        : resolvePrivateAssetUrl(builtinCharacterAsset(remote) ?? NEUTRAL_CHARACTER_ASSET, username, NEUTRAL_CHARACTER_ASSET),
      description: remote.personality,
      isApproved: Boolean(approvedPath),
      isRemote: true,
      approvedVersion: approvedForRemote?.version,
    }
  }
  return { id: world?.protagonist.id ?? avatar.id, templateId: avatar.id, name: fallbackName, asset: fallbackAsset, description: avatar.description, isApproved: false, isRemote: false }
}

export type SquadCharacter = { id: string; name: string; asset: string; isProtagonist: boolean }

/** 陪练小队(最多 6 位):主角在前,随后舞台配角与候选伙伴。
   在线时以服务端 /presentation 花名册为准(展示图只取 approved 素材);
   离线/不可达/无花名册时回退本机世界档案;
   两边都没有任何角色数据时返回空数组(调用方隐藏区块,不伪造角色)。 */
export function useSquadCharacters(progress: Progress): SquadCharacter[] {
  const protagonist = useProtagonistPresentation(progress)
  const assets = useMyAssets()
  const username = currentSessionUsername()
  const world = username ? findAccount(username)?.profile?.world : undefined
  const [remoteSnapshot, setRemoteSnapshot] = useState<{ username: string | null; value: SquadCharacter[] | null }>(() => ({ username, value: null }))
  useEffect(() => {
    let cancelled = false
    setRemoteSnapshot({ username, value: null })
    void fetchPresentation().then((result) => {
      if (cancelled) return
      const ordered: CharacterView[] = []
      const push = (character: CharacterView | null | undefined) => {
        if (character && !ordered.some((item) => item.id === character.id)) ordered.push(character)
      }
      push(result.activeProtagonist)
      for (const companion of result.activeCompanions) push(companion)
      /* Ken 的候选六默认角色留在「角色管理」里，首页只展示原型规定的
         一一女王与四位专属伙伴；普通账号的六默认角色仍在首页完整展示。 */
      if (username !== 'ken') {
        for (const candidate of result.candidateCharacters) push(candidate)
      }
      if (ordered.length === 0) {
        setRemoteSnapshot({ username, value: null })
        return
      }
      setRemoteSnapshot({ username, value: ordered.slice(0, 6).map((character) => ({
        id: character.id,
        name: character.name,
        /* 素材未确认前按稳定模板 ID 取默认角色；legacy 才按历史名称取图；未知角色使用中性占位。 */
        /* 失败任务的 fallback 只在角色管理里如实展示；学员首页只能消费
           approved 图，失败/待确认统一回到稳定模板或中性占位。 */
        asset: (characterAssetDisplay(character) === 'ready' ? characterImageUrl(character) : null)
          ?? resolvePrivateAssetUrl(builtinCharacterAsset(character) ?? NEUTRAL_CHARACTER_ASSET, username, NEUTRAL_CHARACTER_ASSET),
        isProtagonist: result.roster?.activeProtagonistId === character.id,
      })) })
    }).catch(() => { if (!cancelled) setRemoteSnapshot({ username, value: null }) })
    return () => { cancelled = true }
  }, [username])
  const remote = remoteSnapshot.username === username ? remoteSnapshot.value : null
  if (remote && remote.length > 0) return remote
  const squad: SquadCharacter[] = [{ id: 'protagonist', name: protagonist.name, asset: protagonist.asset, isProtagonist: true }]
  for (const companion of world?.companions ?? []) {
    if (squad.length >= 6) break
    squad.push({
      id: companion.id,
      name: customCharName(`speaker:${companion.name}`, companion.name),
      /* 本地世界档案里的伙伴可能是用户自定义的；只有 ken 的 legacy 世界允许历史名称映射。
         其他账号即使把自定义角色改名为「胖哒」也不能借用默认六角色立绘。 */
      asset: resolveStageAssetUrl(assets, 'companion', companion.id,
        username === 'ken' ? builtinSpeakerAssetByName(companion.name) ?? NEUTRAL_CHARACTER_ASSET : NEUTRAL_CHARACTER_ASSET),
      isProtagonist: false,
    })
  }
  return squad
}

export async function migrateLegacyDataIfNeeded(username: string): Promise<void> {
  if (username !== 'ken') return
  try {
    const migrated = await getRecordAny('progress', 'u:ken:current')
    if (migrated) return
    const legacyProgress = await getRecordAny('progress', 'current')
    if (!legacyProgress) return
    await putRecord('progress', { ...legacyProgress, id: 'current' })
    const legacyScore = await getRecordAny('scores', 'current')
    if (legacyScore) await putRecord('scores', { ...legacyScore, id: 'current' })
    const legacySeed = await getRecordAny('settings', 'seeded-example-score')
    if (legacySeed) await putRecord('settings', { ...legacySeed, id: 'seeded-example-score' })
    const legacySession = await getRecordAny('sessions', 'latest')
    if (legacySession) await putRecord('sessions', { ...legacySession, id: 'latest' })
  } catch {
    // 迁移失败不阻塞登录;旧数据仍在,下次登录会重试
  }
}

/** 登录失败/注册失败的展示文案:优先服务端模糊口径,断网时给诚实提示。 */

export const SEED_SETTINGS_ID = 'seeded-example-score'

export const SEED_PROVIDER_ID = 'seeded-example'

export const SEED_SCORE_TITLE = 'Beethoven · 欢乐颂'

export function accountRecordId(username: string, id: string): string {
  return `u:${username}:${id}`
}

export function isSeededExampleScore(score: StoredScore): boolean {
  return score.draft?.provenance?.providerId === SEED_PROVIDER_ID
}

export function buildSeededExampleDraft(): ScoreDraftV2 {
  return {
    schemaVersion: 2,
    title: SEED_SCORE_TITLE,
    tuning: 'standard',
    notation: 'tab',
    tempoBpm: 120,
    beatsPerBar: DEFAULT_SCORE_BEATS_PER_BAR,
    // 由内置 17 小节六线谱数据还原的谱面事件:多音齐奏保留其最低音(分析核心是单音的),
    // 与真实识谱确认后的记录一样,全部为已确认的 note 事件
    events: BEETHOVEN_9_TARGETS.map((target) => ({
      id: target.id,
      bar: target.bar ?? 1,
      beat: target.beat ?? 1,
      durationBeats: 0.5,
      kind: 'note' as const,
      ...(typeof target.string === 'number' ? { strings: [target.string] } : {}),
      ...(typeof target.fret === 'number' ? { frets: [target.fret] } : {}),
      confidence: 1,
      reviewState: 'confirmed' as const,
    })),
    provenance: { providerId: SEED_PROVIDER_ID, modelVersion: 'beethoven-9-builtin-v1', inputHash: 'seeded:beethoven-9' },
    warnings: [],
  }
}

export async function buildSeededExampleScore(): Promise<StoredScore> {
  const draft = buildSeededExampleDraft()
  const scoreKey = await scoreKeyForDraft(draft)
  return {
    id: 'current',
    title: SEED_SCORE_TITLE,
    sourceFileName: 'builtin-structured-score',
    draft,
    createdAt: new Date().toISOString(),
    scoreKey,
    detectedTechniqueIds: inferScoreTechniques(draft),
    verifiableTechniqueIds: inferVideoVerifiableTechniques(draft),
    reviewHistory: [],
    confirmedFingerings: {},
  }
}

export async function seedExampleScoreIfNeeded(username: string | null = currentSessionUsername()): Promise<void> {
  if (!username || currentSessionUsername() !== username) return
  const scoreId = accountRecordId(username, 'current')
  const settingsId = accountRecordId(username, SEED_SETTINGS_ID)
  try {
    const existing = await getRecord<StoredScore>('scores', scoreId)
    if (existing) return
    const seeded = await getRecord<{ id: string }>('settings', settingsId)
    if (seeded) return
    const record = await buildSeededExampleScore()
    if (currentSessionUsername() !== username) return
    // Score-key hashing is asynchronous; a learner may import a score while it
    // is in flight. Re-check current immediately before writing so seeding can
    // never overwrite that newer import.
    if (await getRecord<StoredScore>('scores', scoreId)) return
    await putRecord('scores', { ...record, id: scoreId })
    if (currentSessionUsername() !== username) return
    await putRecord('settings', { id: settingsId, version: 1, seededAt: record.createdAt })
  } catch {
    // 种子只是首次体验优化;存储不可用时内置练习依然完整可用
  }
}

/* ── 新手引导(四步):个人信息与喜好 → 故事主线与人物风格确认(锚定) → 练习目标 → 完成。
   故事主线由内置王国故事机按学员选择的故事类型与姓名个性化编写(模板即成品文案,
   不虚构"AI 生成"状态);人物与场景素材均为已锚定的绘本原画。 ── */
/* ── 四步引导(所有学员统一):认识你 → 选择世界 → 创建角色 → 确认我的世界。
   第三步「生成我的角色」创建 PersonalWorldProfile 并存入账号档案;素材生成队列(P5)接手后
   自动替换主题 fallback 视觉,在此之前页面统一使用 fallback,不影响练习。 ── */

export function formatSeconds(seconds: number, language = i18n.resolvedLanguage ?? i18n.language): string {
  const text = (key: string, values: Record<string, number>) => String(i18n.t(key, { ns: 'practiceTools', keySeparator: false, nsSeparator: false, lng: language, defaultValue: key, ...values }))
  if (seconds < 60) return text('{{seconds}} 秒', { seconds })
  const minutes = Math.floor(seconds / 60)
  return minutes < 60 ? text('{{minutes}} 分钟', { minutes }) : text('{{hours}} 小时 {{minutes}} 分', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
}

/* ── P12 最小 Hash 路由:view 状态机映射 location.hash(view 名即 hash 值)。
   刷新 → 从 hash 还原当前页;浏览器后退 → popstate 回上一级;切主 Tab 回顶部;
   详情页返回列表恢复滚动位置。登录/引导/首谱等门控页不进 hash。 ── */
