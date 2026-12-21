import { TECHNIQUE_BY_ID, type TechniqueId } from './skills'

export type CheckInSource = 'recognized' | 'manual' | 'makeup'

export type CheckIn = {
  date: string
  source: CheckInSource
}

/** 日程备忘类别：lesson 课程 / performance 演出 / memo 备忘。 */
export type ScheduleNoteKind = 'lesson' | 'performance' | 'memo'

/** 日历上的一条日程备忘（见 calendar.ts 的维护 API）。 */
export type ScheduleNote = {
  id: string
  /** 上海日历日期 YYYY-MM-DD。 */
  date: string
  kind: ScheduleNoteKind
  text: string
}

export type Progress = {
  points: number
  checkIns: CheckIn[]
  streak: number
  weeklyDays: number
  expeditionStep: number
  inventory: string[]
  makeUpsByWeek: Record<string, number>
  awardedMilestones: number[]
  completedWeeklyGoals: string[]
  /** 旧版单槽装备字段，仅作旧存档回退读取；新逻辑统一写 equippedItems。 */
  equippedItem?: string
  /** 多件装备槽：旧外观/展示边框/海报边框/探险装备可同时装备多件（见 toggleEquipItem）。 */
  equippedItems?: string[]
  /** 展示台道具的自由摆放几何(QQ 秀式编辑,2026-10-03):itemId → 画布偏移/缩放;
     服务端 stage_placements 的 scale/offset 经 mergeServerStagePlacements 合入。 */
  stageLayout?: Record<string, { scale: number; offsetX: number; offsetY: number }>
  /** 统一角色外观(2026-10-03 §一):皮肤/边框/徽章,每槽最多一件,皮肤绑定角色版本。
     旧 equippedItems 里的外观经 migrateLegacyAppearance 迁移到这里。 */
  appearance?: {
    skinId?: string
    borderId?: string
    badgeId?: string
    characterId?: string
    characterVersion?: string
  }
  claimedTreasures: number[]
  evaluatedScoreKeys: string[]
  passedScoreKeysByTechnique: Partial<Record<TechniqueId, string[]>>
  craftedTechniqueIds: TechniqueId[]
  /** 当前选用的主角形象 id（见 avatar.ts 的 AVATARS 目录）。 */
  avatarId?: string
  /** 已分配的属性点（见 stats.ts 的 STATS 目录）。 */
  allocatedStats?: Record<string, number>
  /** 首次打卡日期，用于计算学习天数。 */
  startedAt?: string
  /** 主角展示台的舞台背景 id（见 avatar.ts 的 STAGE_BACKGROUNDS 目录），缺省视为 'stage-meadow'。 */
  stageBgId?: string
  /** 日历上的日程备忘，按添加顺序保存（见 calendar.ts）。 */
  scheduleNotes?: ScheduleNote[]
  /** 吉他职业（古典/指弹/民谣，见 skills.ts GUITAR_CLASSES），技能页展示用。 */
  guitarClass?: 'classical' | 'fingerstyle' | 'folk'
  /** 每张曲谱(scoreKey)累计练习秒数：计时器打卡时累加（见 recordPieceSeconds）。 */
  pieceSeconds?: Record<string, number>
  /** 已开过「每日打卡惊喜宝箱」的日期（本地展示口径，权威在服务端 chest 表）。 */
  dailyChestDates?: string[]
  /** 每周目标打卡次数（来自账户 profile.goal.weeklySessions，加载时注入；缺省 5）。 */
  weeklyGoalSessions?: number
}

export const SHOP_ITEMS = [
  { id: 'skin-sun', kind: 'skin', name: '星光皮肤', price: 60 },
  { id: 'skin-rainbow-kitty', kind: 'skin', name: '彩虹小猫皮肤', price: 70 },
  { id: 'skin-moon', kind: 'skin', name: '月光水母皮肤', price: 70 },
  { id: 'skin-rainbow-cloud', kind: 'skin', name: '小云云皮肤', price: 70 },
  { id: 'skin-magic-note', kind: 'skin', name: '魔法音符皮肤', price: 60 },
  { id: 'skin-snowflake', kind: 'skin', name: '冰晶雪花皮肤', price: 70 },
  { id: 'skin-star-candy', kind: 'skin', name: '星星糖果皮肤', price: 60 },
  { id: 'skin-crown', kind: 'skin', name: '小皇冠皮肤', price: 80 },
  { id: 'skin-magic-wand', kind: 'skin', name: '星光魔法棒皮肤', price: 80 },
  { id: 'skin-crystal-gem', kind: 'skin', name: '水晶宝石皮肤', price: 80 },
  { id: 'skin-mini-ship', kind: 'skin', name: '迷你飞船皮肤', price: 80 },
  { id: 'border-pine', kind: 'border', name: '星辉边框', price: 100 },
  { id: 'border-firefly', kind: 'border', name: '彩虹桥边框', price: 120 },
  { id: 'border-wave', kind: 'border', name: '云朵边框', price: 120 },
  { id: 'border-rainbow-cloud', kind: 'border', name: '幻影闪电边框', price: 120 },
  { id: 'border-lemon-goggle', kind: 'border', name: '星际飞船边框', price: 120 },
  { id: 'border-ice-crystal', kind: 'border', name: '冰晶雪花边框', price: 130 },
  { id: 'border-foodie-tour', kind: 'border', name: '水晶花园边框', price: 120 },
  { id: 'badge-gold', kind: 'badge', name: '金色音符徽章', price: 110 },
  { id: 'badge-silver', kind: 'badge', name: '银色音符徽章', price: 90 },
  { id: 'badge-diamond', kind: 'badge', name: '钻石音符徽章', price: 150 },
  { id: 'badge-rainbow', kind: 'badge', name: '彩虹音符徽章', price: 100 },
  { id: 'badge-moon', kind: 'badge', name: '月光音符徽章', price: 120 },
  { id: 'badge-forest', kind: 'badge', name: '森林音符徽章', price: 100 },
  { id: 'badge-rhythm', kind: 'badge', name: '节拍音符徽章', price: 110 },
  { id: 'badge-startrail', kind: 'badge', name: '星轨音符徽章', price: 140 },
  { id: 'poster-star', kind: 'poster-frame', name: '星光海报边框', price: 140 },
  { id: 'poster-rainbow', kind: 'poster-frame', name: '彩虹海报边框', price: 150 },
  { id: 'gear-compass', kind: 'expedition-gear', name: '星图罗盘', price: 180 },
  { id: 'gear-tent', kind: 'expedition-gear', name: '云朵帐篷', price: 190 },
  { id: 'gear-harmonica', kind: 'expedition-gear', name: '回声口琴', price: 190 },
  { id: 'gear-telescope', kind: 'expedition-gear', name: '星光望远镜', price: 200 },
  { id: 'gear-storybook', kind: 'expedition-gear', name: '爸爸的科普故事书', price: 200 }
] as const

/** Public catalog ids are canonical. Legacy ids remain accepted when reading
 * old local records or replaying old requests, then normalize immediately. */
export const LEGACY_APPEARANCE_ID_MAP: Readonly<Record<string, string>> = {
  'sticker-sun': 'skin-sun', 'sticker-squirrel': 'skin-rainbow-kitty', 'sticker-moon': 'skin-moon',
  'sticker-rainbow-cloud': 'skin-rainbow-cloud', 'sticker-banana': 'skin-magic-note',
  'sticker-snowflake': 'skin-snowflake', 'sticker-dumpling': 'skin-star-candy', 'sticker-crown': 'skin-crown',
  'sticker-magic-wand': 'skin-magic-wand', 'sticker-crystal-gem': 'skin-crystal-gem', 'sticker-mini-ship': 'skin-mini-ship',
  'frame-pine': 'border-pine', 'frame-firefly': 'border-firefly', 'frame-wave': 'border-wave',
  'frame-rainbow-cloud': 'border-rainbow-cloud', 'frame-lemon-goggle': 'border-lemon-goggle',
  'frame-ice-crystal': 'border-ice-crystal', 'frame-foodie-tour': 'border-foodie-tour',
}

export function normalizeCatalogItemId(itemId: string): string {
  return LEGACY_APPEARANCE_ID_MAP[itemId] ?? itemId
}

const MILESTONE_POINTS: Record<number, number> = { 3: 10, 7: 30, 14: 60, 30: 120 }
const DAILY_CHECK_IN_POINTS = 20
const MAKE_UP_COST = 40
const EXPLORE_COST = 20
const TREASURE_STEP = 7
const TREASURE_POINTS = 45

function dateFrom(date: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) throw new Error('日期无效')
  // Calendar streaks are Shanghai date labels, not instants in the device zone.
  const value = new Date(`${date}T12:00:00Z`)
  if (Number.isNaN(value.getTime()) || formatDate(value) !== date) throw new Error('日期无效')
  return value
}
const formatDate = (date: Date) => date.toISOString().slice(0, 10)

function weekStart(date: string) {
  const value = dateFrom(date)
  const day = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() - day + 1)
  return formatDate(value)
}

function dateDistance(from: string, to: string) {
  return Math.round((dateFrom(to).getTime() - dateFrom(from).getTime()) / 86_400_000)
}

function daysInWeek(checkIns: CheckIn[], date: string) {
  const currentWeek = weekStart(date)
  return checkIns.filter((checkIn) => weekStart(checkIn.date) === currentWeek).length
}

function currentStreak(checkIns: CheckIn[]) {
  const dates = [...new Set(checkIns.map(({ date }) => date))].sort()
  if (dates.length === 0) return 0

  let streak = 1
  for (let index = dates.length - 1; index > 0; index -= 1) {
    if (dateDistance(dates[index - 1], dates[index]) !== 1) break
    streak += 1
  }
  return streak
}

function rewardsForStreak(progress: Progress, streak: number) {
  const bonus = MILESTONE_POINTS[streak]
  if (!bonus || progress.awardedMilestones.includes(streak)) return progress

  return {
    ...progress,
    points: progress.points + bonus,
    awardedMilestones: [...progress.awardedMilestones, streak]
  }
}

function recognizedCheckIns(progress: Progress) {
  return progress.checkIns.filter((checkIn) => checkIn.source === 'recognized')
}

function rewardsForWeeklyGoal(progress: Progress, referenceDate: string) {
  const week = weekStart(referenceDate)
  const goalSessions = progress.weeklyGoalSessions ?? 5
  if (daysInWeek(recognizedCheckIns(progress), referenceDate) < goalSessions || progress.completedWeeklyGoals.includes(week)) {
    return progress
  }

  return {
    ...progress,
    expeditionStep: progress.expeditionStep + 1,
    completedWeeklyGoals: [...progress.completedWeeklyGoals, week]
  }
}

function refreshDerived(progress: Progress, referenceDate: string) {
  const withStreak = { ...progress, streak: currentStreak(progress.checkIns) }
  const withMilestone = rewardsForStreak(withStreak, currentStreak(recognizedCheckIns(withStreak)))
  return {
    ...rewardsForWeeklyGoal(withMilestone, referenceDate),
    weeklyDays: daysInWeek(withMilestone.checkIns, referenceDate)
  }
}

/** Recalculates displayed streak and weekly totals when a saved profile opens. */
export function refreshProgress(progress: Progress, referenceDate: string): Progress {
  dateFrom(referenceDate)
  for (const checkIn of progress.checkIns) dateFrom(checkIn.date)
  const normalized = {
    ...progress,
    claimedTreasures: progress.claimedTreasures ?? [],
    evaluatedScoreKeys: progress.evaluatedScoreKeys ?? [],
    passedScoreKeysByTechnique: progress.passedScoreKeysByTechnique ?? {},
    craftedTechniqueIds: progress.craftedTechniqueIds ?? [],
    allocatedStats: progress.allocatedStats ?? {},
    scheduleNotes: progress.scheduleNotes ?? [],
    dailyChestDates: progress.dailyChestDates ?? [],
  }
  const derived = refreshDerived(normalized, referenceDate)
  const latest = [...new Set(progress.checkIns.map((checkIn) => checkIn.date))].sort().at(-1)
  return latest && dateDistance(latest, referenceDate) > 1 ? { ...derived, streak: 0 } : derived
}

export function createProgress(): Progress {
  return {
    points: 0,
    checkIns: [],
    streak: 0,
    weeklyDays: 0,
    expeditionStep: 0,
    inventory: [],
    makeUpsByWeek: {},
    awardedMilestones: [],
    completedWeeklyGoals: [],
    claimedTreasures: [],
    evaluatedScoreKeys: [],
    passedScoreKeysByTechnique: {},
    craftedTechniqueIds: [],
    avatarId: 'yiyi-queen',
    allocatedStats: {},
    stageBgId: 'stage-crystal-castle',
    scheduleNotes: [],
  }
}

export function applyCheckIn(
  progress: Progress,
  date: string,
  source: Exclude<CheckInSource, 'makeup'>,
  effectiveMinutes: number,
  requiredMinutes = 30
): Progress {
  dateFrom(date)
  if (effectiveMinutes < requiredMinutes) return progress
  const existing = progress.checkIns.find((checkIn) => checkIn.date === date)
  if (existing?.source === 'recognized' || existing?.source === 'makeup') return progress
  if (existing) {
    // 今天已用 manual 打过卡:recognized 只把来源升级(参与周目标统计),积分与探险格不重复发
    if (source === 'recognized') {
      return refreshDerived({
        ...progress,
        checkIns: progress.checkIns.map((checkIn) => checkIn.date === date ? { ...checkIn, source } : checkIn)
      }, date)
    }
    return progress
  }

  // 首次打卡(无论 manual 计时器还是 recognized 练习识别)都发每日积分并前进一格
  return refreshDerived({
    ...progress,
    points: progress.points + DAILY_CHECK_IN_POINTS,
    expeditionStep: progress.expeditionStep + 1,
    startedAt: progress.startedAt ?? date,
    checkIns: [...progress.checkIns, { date, source }]
  }, date)
}

export function makeUpCheckIn(progress: Progress, date: string, today: string): Progress {
  dateFrom(date)
  dateFrom(today)
  const week = weekStart(today)
  if (progress.makeUpsByWeek[week]) throw new Error('每周只能补卡一次')
  if (dateDistance(date, today) < 1 || dateDistance(date, today) > 7) throw new Error('只能补卡过去 7 天内的日期')
  if (progress.checkIns.some((checkIn) => checkIn.date === date)) throw new Error('该日期已经打卡')
  if (progress.points < MAKE_UP_COST) throw new Error('积分不足，无法补卡')

  return refreshDerived({
    ...progress,
    points: progress.points - MAKE_UP_COST,
    checkIns: [...progress.checkIns, { date, source: 'makeup' }],
    makeUpsByWeek: { ...progress.makeUpsByWeek, [week]: 1 }
  }, today)
}

export function purchaseItem(progress: Progress, itemId: string): Progress {
  const canonicalId = normalizeCatalogItemId(itemId)
  const item = SHOP_ITEMS.find(({ id }) => id === canonicalId)
  if (!item) throw new Error('未找到该道具')
  if (progress.inventory.some((id) => normalizeCatalogItemId(id) === item.id)) throw new Error('已经拥有该道具')
  if (progress.points < item.price) throw new Error('积分不足')

  return {
    ...progress,
    points: progress.points - item.price,
    inventory: [...progress.inventory.filter((id) => normalizeCatalogItemId(id) !== item.id), item.id]
  }
}

/** A fixed-cost exploration choice; no random rewards or hidden probabilities. */
export function exploreExpedition(progress: Progress): Progress {
  if (progress.points < EXPLORE_COST) throw new Error('积分不足，无法继续探险')
  return { ...progress, points: progress.points - EXPLORE_COST, expeditionStep: progress.expeditionStep + 1 }
}

/** 选择吉他职业（古典/指弹/民谣）：仅作技能页展示与风格偏好，不影响评分。 */
export function chooseGuitarClass(progress: Progress, guitarClass: NonNullable<Progress['guitarClass']>): Progress {
  return { ...progress, guitarClass }
}

/** 计时器完成打卡时累加本曲练习秒数(scoreKey 维度;换曲后各自累计)。 */
export function recordPieceSeconds(progress: Progress, scoreKey: string, seconds: number): Progress {
  const key = scoreKey || 'unknown'
  return { ...progress, pieceSeconds: { ...(progress.pieceSeconds ?? {}), [key]: (progress.pieceSeconds?.[key] ?? 0) + Math.max(0, Math.round(seconds)) } }
}

export function pieceSecondsFor(progress: Progress, scoreKey: string | undefined): number {
  if (!scoreKey) return 0
  return progress.pieceSeconds?.[scoreKey] ?? 0
}

/** The earliest reached chest stays available until it is opened. */
export function pendingExpeditionTreasure(progress: Progress): number | null {
  const lastMilestone = Math.floor(progress.expeditionStep / TREASURE_STEP) * TREASURE_STEP
  for (let milestone = TREASURE_STEP; milestone <= lastMilestone; milestone += TREASURE_STEP) {
    if (!progress.claimedTreasures.includes(milestone)) return milestone
  }
  return null
}

/** Each seventh map step has one small deterministic in-app surprise. */
export function claimExpeditionTreasure(progress: Progress): Progress {
  const milestone = pendingExpeditionTreasure(progress)
  if (!milestone) throw new Error('没有可领取的宝箱')
  const egg = `easter-star-${milestone}`
  return {
    ...progress,
    points: progress.points + TREASURE_POINTS,
    claimedTreasures: [...progress.claimedTreasures, milestone],
    inventory: progress.inventory.includes(egg) ? progress.inventory : [...progress.inventory, egg],
  }
}

type ShopItemKind = (typeof SHOP_ITEMS)[number]['kind']

/** 推断道具类别：优先查商店目录，合成/彩蛋道具按 id 前缀回退。 */
function itemKind(itemId: string): ShopItemKind | undefined {
  const canonicalId = normalizeCatalogItemId(itemId)
  const found = SHOP_ITEMS.find((item) => item.id === canonicalId)
  if (found) return found.kind
  if (canonicalId.startsWith('frame-')) return 'border'
  if (canonicalId.startsWith('poster-')) return 'poster-frame'
  if (canonicalId.startsWith('gear-')) return 'expedition-gear'
  if (canonicalId.startsWith('skin-')) return 'skin'
  return undefined
}

/** 场景装备展示槽位:与商店目录数量一致,买到就能全部摆上展示台。 */
const GEAR_EQUIP_LIMIT = 5

/** 当前已装备的道具 id 列表；旧存档只有 equippedItem 单槽时回退读取。 */
export function getEquippedItems(progress: Progress): string[] {
  return [...new Set((progress.equippedItems ?? (progress.equippedItem ? [progress.equippedItem] : [])).map(normalizeCatalogItemId))]
}

/**
 * 切换装备状态：已装备则取下；未装备则装备。
 * 槽位规则：展示边框/海报边框同类互斥（新装自动替换旧装），
 * 皮肤/边框/徽章各限 1 件、探险装备最多 2 件（超出抛中文错误）。
 * 返回的新 Progress 写入 equippedItems，并把旧 equippedItem 置空以免旧逻辑误读。
 */
export function toggleEquipItem(progress: Progress, itemId: string): Progress {
  const canonicalId = normalizeCatalogItemId(itemId)
  if (!progress.inventory.some((id) => normalizeCatalogItemId(id) === canonicalId)) throw new Error('尚未拥有该装备')
  const equipped = getEquippedItems(progress)

  let next: string[]
  if (equipped.includes(canonicalId)) {
    next = equipped.filter((id) => id !== canonicalId)
  } else {
    const kind = itemKind(canonicalId)
    if (kind === 'border' || kind === 'badge' || kind === 'skin' || kind === 'poster-frame') {
      next = [...equipped.filter((id) => itemKind(id) !== kind), canonicalId]
    } else if (kind === 'expedition-gear') {
      if (equipped.filter((id) => itemKind(id) === 'expedition-gear').length >= GEAR_EQUIP_LIMIT) {
        throw new Error(`探险装备最多同时携带 ${GEAR_EQUIP_LIMIT} 件`)
      }
      next = [...equipped, itemId]
    } else {
      next = [...equipped, itemId]
    }
  }
  return { ...progress, equippedItems: next.map(normalizeCatalogItemId), equippedItem: undefined }
}

/** @deprecated 单槽时代遗留别名，请改用 toggleEquipItem。 */
export function equipItem(progress: Progress, itemId: string): Progress {
  return toggleEquipItem(progress, itemId)
}

export function skillLevel(progress: Progress, techniqueId: TechniqueId) {
  return Math.min(3, progress.passedScoreKeysByTechnique[techniqueId]?.length ?? 0)
}

export function recordFirstSkillScore(progress: Progress, input: {
  scoreKey: string
  techniqueIds: TechniqueId[]
  reliable: boolean
  accuracy: number | null
  completion?: number
}) {
  if (!input.reliable || input.accuracy === null || (input.completion ?? 1) < .8 || progress.evaluatedScoreKeys.includes(input.scoreKey)) {
    return { progress, newlyUnlockedTechniqueIds: [] as TechniqueId[], newlyUpgradedTechniqueIds: [] as TechniqueId[] }
  }

  const evaluated = { ...progress, evaluatedScoreKeys: [...progress.evaluatedScoreKeys, input.scoreKey] }
  if (input.accuracy < 80) return { progress: evaluated, newlyUnlockedTechniqueIds: [] as TechniqueId[], newlyUpgradedTechniqueIds: [] as TechniqueId[] }

  const newlyUnlockedTechniqueIds: TechniqueId[] = []
  const newlyUpgradedTechniqueIds: TechniqueId[] = []
  const passedScoreKeysByTechnique = { ...evaluated.passedScoreKeysByTechnique }
  for (const techniqueId of input.techniqueIds) {
    const scores = passedScoreKeysByTechnique[techniqueId] ?? []
    if (!scores.includes(input.scoreKey) && scores.length < 3) {
      passedScoreKeysByTechnique[techniqueId] = [...scores, input.scoreKey]
      if (scores.length === 0) newlyUnlockedTechniqueIds.push(techniqueId)
      else newlyUpgradedTechniqueIds.push(techniqueId)
    }
  }
  return { progress: { ...evaluated, passedScoreKeysByTechnique }, newlyUnlockedTechniqueIds, newlyUpgradedTechniqueIds }
}

export function canCraftSkill(progress: Progress, techniqueId: TechniqueId) {
  const prerequisites = (awaitableTechnique(techniqueId).prerequisites ?? [])
  return prerequisites.length > 0 && !progress.craftedTechniqueIds.includes(techniqueId) && prerequisites.every((id) => skillLevel(progress, id) >= 3)
}

export function craftSkill(progress: Progress, techniqueId: TechniqueId) {
  if (progress.craftedTechniqueIds.includes(techniqueId)) throw new Error('已经合成')
  if (!canCraftSkill(progress, techniqueId)) throw new Error('前置技能尚未达到 LV3')
  return { ...progress, craftedTechniqueIds: [...progress.craftedTechniqueIds, techniqueId] }
}

function awaitableTechnique(techniqueId: TechniqueId) {
  // ponytail: the static catalog prevents a second skill-tree state source.
  return TECHNIQUE_BY_ID[techniqueId]
}

/**
 * 学习天数：从首次打卡日（或最早打卡记录）到今天的自然日数，最小为 1。
 * 旧档案缺少 startedAt 时回退到最早打卡日，均无记录时视为今天第 1 天。
 */
export function learningDays(progress: Progress, today: string): number {
  dateFrom(today)
  const earliestCheckIn = [...new Set(progress.checkIns.map((checkIn) => checkIn.date))].sort()[0]
  const start = progress.startedAt ?? earliestCheckIn ?? today
  dateFrom(start)
  return Math.max(1, dateDistance(start, today) + 1)
}

/* ── P13 连续保护（streak shield）：纯逻辑，本地 settings 持久化，服务端无对应契约 ── */

/** 消耗一次保护后，重新攒回保护所需的连续打卡天数（满 7 天保护自动回到手里）。 */
export const STREAK_SHIELD_RECOVERY_DAYS = 7

/**
 * 连续保护本地记录：只记录「消耗事实」，打卡/积分等成长数据永不清空。
 * 每个用户同一时刻最多持有一次保护，不可购买、不可叠加；
 * 漏打一天时自动消耗，再次漏签才断（断签只是连续天数重新计数，不惩罚）。
 */
export type StreakShieldRecord = {
  /** 历史上被保护保住的漏签日（续链依据；保护恢复后仍保留，保证连续天数不回跳）。 */
  protectedDates: string[]
  /** 当前这次消耗保住的漏签日；null = 保护在手可用。 */
  activeGap: string | null
}

export function emptyStreakShieldRecord(): StreakShieldRecord {
  return { protectedDates: [], activeGap: null }
}

function shiftDate(date: string, deltaDays: number) {
  return formatDate(new Date(dateFrom(date).getTime() + deltaDays * 86_400_000))
}

function validSortedCheckInDates(checkIns: CheckIn[]): string[] {
  const dates: string[] = []
  for (const checkIn of checkIns) {
    try {
      dateFrom(checkIn.date)
      dates.push(checkIn.date)
    } catch { /* 跳过脏数据，不让它污染连续计算 */ }
  }
  return [...new Set(dates)].sort()
}

/**
 * 展示用连续天数：从最近一次打卡向回数连续打卡日；
 * 单日空缺且该空缺日被保护保住时续链（被保护日只是「不断」，本身不计入天数）。
 */
export function streakWithShield(checkIns: CheckIn[], protectedDates: readonly string[]): number {
  const dates = validSortedCheckInDates(checkIns)
  if (dates.length === 0) return 0
  const protectedSet = new Set(protectedDates)
  let streak = 1
  for (let index = dates.length - 1; index > 0; index -= 1) {
    const gap = dateDistance(dates[index - 1], dates[index])
    if (gap === 1) { streak += 1; continue }
    if (gap === 2 && protectedSet.has(shiftDate(dates[index], -1))) { streak += 1; continue }
    break
  }
  return streak
}

/** 历史最长连续天数（个人最佳用；同样跨过被保护的漏签日）。 */
export function longestStreakWithShield(checkIns: CheckIn[], protectedDates: readonly string[]): number {
  const dates = validSortedCheckInDates(checkIns)
  if (dates.length === 0) return 0
  const protectedSet = new Set(protectedDates)
  let best = 1
  let run = 1
  for (let index = 1; index < dates.length; index += 1) {
    const gap = dateDistance(dates[index - 1], dates[index])
    if (gap === 1) run += 1
    else if (gap === 2 && protectedSet.has(shiftDate(dates[index], -1))) run += 1
    else run = 1
    if (run > best) best = run
  }
  return best
}

/** 漏签日之后、到最近一次打卡为止的连续打卡天数（恢复保护进度）。 */
function consecutiveCheckInsAfter(dates: string[], gapDate: string): number {
  let count = 0
  for (let index = dates.length - 1; index >= 0; index -= 1) {
    if (dates[index] <= gapDate) break
    if (index < dates.length - 1 && dateDistance(dates[index], dates[index + 1]) !== 1) break
    count += 1
  }
  return count
}

export type StreakShieldStatus = {
  /** 展示用连续天数（跨过被保护的漏签日）。 */
  streak: number
  /** 连续是否仍然有效（今天/昨天有打卡，或昨天漏打但被保护保住）。 */
  alive: boolean
  /** 保护是否在手（未消耗，或消耗后已连续打卡满 7 天自动恢复）。 */
  shieldAvailable: boolean
  /** 本次计算是否新消耗了保护（一次性提示 + 持久化的时机）。 */
  justSpent: boolean
  /** 本次计算是否触发了保护恢复。 */
  recovered: boolean
  /** 恢复进度：消耗保护后已连续打卡天数（0–7）；保护在手时为 0。 */
  recoveryCheckIns: number
  /** 这次消耗保住的漏签日；保护在手为 null。 */
  activeGap: string | null
  /** 需要持久化的新记录（无变化时与传入等价）。 */
  record: StreakShieldRecord
}

/**
 * 根据打卡序列 + 本地保护记录计算当前连续状态：
 * - 最近打卡距今天 ≤1 天：连续自然有效；
 * - 恰好漏打昨天一天：保护在手则自动消耗保住连续（justSpent），不在手则断；
 * - 漏打 ≥2 天：断开（不消耗保护，也不清空任何数据）；
 * - 消耗保护后连续打卡满 7 天：保护自动恢复（recovered），可再次使用。
 */
export function resolveStreakShield(checkIns: CheckIn[], shield: StreakShieldRecord | null | undefined, today: string): StreakShieldStatus {
  dateFrom(today)
  const record: StreakShieldRecord = {
    protectedDates: [...new Set(shield?.protectedDates ?? [])].sort(),
    activeGap: shield?.activeGap ?? null,
  }
  const dates = validSortedCheckInDates(checkIns)
  const latest = dates.at(-1)
  if (!latest) {
    return { streak: 0, alive: false, shieldAvailable: record.activeGap === null, justSpent: false, recovered: false, recoveryCheckIns: 0, activeGap: record.activeGap, record }
  }

  let nextRecord = record
  let justSpent = false
  let recovered = false
  const gapToToday = dateDistance(latest, today)
  const yesterday = shiftDate(today, -1)

  // 恰好漏打昨天：保护在手 → 自动消耗保住连续
  if (gapToToday === 2 && !nextRecord.protectedDates.includes(yesterday) && nextRecord.activeGap === null) {
    nextRecord = { protectedDates: [...nextRecord.protectedDates, yesterday].sort(), activeGap: yesterday }
    justSpent = true
  }

  // 恢复判定：消耗后已连续打卡满 7 天 → 保护回到手里（protectedDates 保留，连续天数不回跳）
  let recoveryCheckIns = 0
  if (nextRecord.activeGap) {
    recoveryCheckIns = consecutiveCheckInsAfter(dates, nextRecord.activeGap)
    if (recoveryCheckIns >= STREAK_SHIELD_RECOVERY_DAYS) {
      nextRecord = { ...nextRecord, activeGap: null }
      recovered = true
      recoveryCheckIns = 0
    }
  }

  const alive = gapToToday <= 1 || (gapToToday === 2 && nextRecord.protectedDates.includes(yesterday))
  return {
    streak: alive ? streakWithShield(checkIns, nextRecord.protectedDates) : 0,
    alive,
    shieldAvailable: nextRecord.activeGap === null,
    justSpent,
    recovered,
    recoveryCheckIns,
    activeGap: nextRecord.activeGap,
    record: nextRecord,
  }
}

/* ── P2 服务端权威合并（纯函数；服务端是正式数据源，本地为离线缓存） ── */

/** 服务端打卡来源字符串 → 本地 CheckInSource（'timer' 等计时来源一律归 manual）。 */
export function mapServerCheckInSource(source: string | undefined): CheckInSource {
  if (source === 'recognized' || source === 'makeup') return source
  return 'manual'
}

/**
 * 服务端 inventory 表管理的道具 id（P2b）：商店道具（购买）、emoji 表情（每日宝箱）、
 * medal-*（教师评级奖章，routes-teacher.mjs awardForTier 写 inventory）。
 * 形象凭证 avatar-*、合成彩蛋 egg-golden、探险彩蛋 easter-*
 * 等仅本机产生（服务端暂无对应契约），合并时原样保留。
 * frame-dawn 已由服务端原子合成，库存以服务端为准。
 */
export function isServerManagedItemId(itemId: string): boolean {
  const canonicalId = normalizeCatalogItemId(itemId)
  return canonicalId === 'frame-dawn' || SHOP_ITEMS.some((item) => item.id === canonicalId) || canonicalId.startsWith('medal-') || canonicalId.startsWith('emoji-')
}

/** 服务端权威快照：积分（point_ledger 求和）+ 打卡记录（GET /checkins 行）。 */
export type ServerProgressSnapshot = {
  points: number
  /** 服务端按用户时区聚合的练习统计；客户端保留供首页/练习页消费。 */
  totalSeconds?: number
  todaySeconds?: number
  weekSeconds?: number
  timezone?: string
  today?: string
  checkIns: Array<{ date: string; source?: string }>
  /** P2b：GET /inventory 的道具 id 清单（服务端权威）；快照未带时保持本地库存。 */
  inventoryItemIds?: string[]
  /** P2b：GET /stage 的摆放行（服务端权威，一槽一件）；快照未带时保持本地装备。 */
  stagePlacements?: Array<{ slot: string; itemId: string }>
  /** §一(2026-10-03)：GET /appearance 的外观行（服务端权威）；快照未带时保持本地外观。 */
  appearanceRows?: Array<{ slot: string; itemId: string; characterId?: string | null; characterVersion?: string | null }>
}

/** 服务端打卡已隐含的连续里程碑：用于防止之后本地 refreshDerived 重复发奖。 */
function impliedMilestones(checkIns: CheckIn[]): number[] {
  const dates = new Set(checkIns.map((checkIn) => checkIn.date))
  const reached = new Set<number>()
  for (const date of dates) {
    let streak = 0
    let cursor = date
    while (dates.has(cursor)) {
      streak += 1
      cursor = formatDate(new Date(dateFrom(cursor).getTime() - 86_400_000))
    }
    if (MILESTONE_POINTS[streak]) reached.add(streak)
  }
  return [...reached]
}

/**
 * 合并服务端权威进度进本地缓存：
 * - 积分以服务端响应为准（含打卡/里程碑/宝箱/购买流水）；
 * - 打卡按日期取并集：服务端记录优先（来源以服务端为准），
 *   本地多出的日期视为尚未同步的乐观写入，予以保留；
 * - streak/weeklyDays 由合并后的打卡重算，口径与 refreshProgress 一致，
 *   但不触发里程碑/周目标发奖（积分已由服务端给定）；
 * - awardedMilestones 并入服务端打卡隐含的里程碑，避免后续本地操作重复发奖；
 * - P2b 库存：快照带 inventoryItemIds 时，服务端管理类道具（商店/宝箱/奖章）以
 *   服务端为准；本地独有道具（形象凭证/合成/彩蛋）原样保留并入；
 * - 技能/pieceSeconds 等本地字段原样保留（服务端暂无对应契约）。
 * 非法日期的服务端行会被跳过，不让脏数据污染本地状态。
 */
export function mergeServerProgress(local: Progress, server: ServerProgressSnapshot, referenceDate: string): Progress {
  dateFrom(referenceDate)
  const byDate = new Map<string, CheckIn>()
  for (const checkIn of local.checkIns) byDate.set(checkIn.date, checkIn)
  for (const row of server.checkIns) {
    try {
      dateFrom(row.date)
    } catch {
      continue // 跳过非法日期
    }
    byDate.set(row.date, { date: row.date, source: mapServerCheckInSource(row.source) })
  }
  const checkIns = [...byDate.values()].sort((a, b) => a.date.localeCompare(b.date))
  const latest = checkIns.at(-1)?.date
  const streak = latest && dateDistance(latest, referenceDate) > 1 ? 0 : currentStreak(checkIns)
  const inventory = server.inventoryItemIds
    ? [...new Set([...server.inventoryItemIds.map(normalizeCatalogItemId), ...local.inventory.filter((id) => !isServerManagedItemId(id))])]
    : local.inventory
  return {
    ...local,
    points: server.points,
    checkIns,
    streak,
    weeklyDays: daysInWeek(checkIns, referenceDate),
    awardedMilestones: [...new Set([...local.awardedMilestones, ...impliedMilestones(checkIns)])].sort((a, b) => a - b),
    inventory,
    /* P5 探险权威口径:每次有效每日打卡前进一格 → 步数与合并后的打卡天数对齐;
       本地付费探险(20 积分前进)超出的部分经 max 保留,不被服务端重拉吞掉 */
    expeditionStep: Math.max(local.expeditionStep, checkIns.length),
  }
}
