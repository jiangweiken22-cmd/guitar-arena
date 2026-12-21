/**
 * 练习计时的轻量冒险层。
 *
 * 事件只负责稳定地选择展示内容，不改变计时、积分、打卡或技能证据。
 * 生成素材若未就绪，渲染层只使用角色专属的已批准素材或 CSS 回退。
 * 逻辑 key 仅用于任务/追踪标识，绝不是可直接加载的图片 URL。
 */

export type PracticeAdventureEvent = {
  id: string
  title: string
  prompt: string
  progressStart: number
  progressEnd: number
  animationClass: string
  assetVariant: string
  /** Existing approved avatar-reaction variant used when the account owns one. */
  reactionVariant: PracticeAdventureReactionVariant
}

export type PracticeAdventureReactionVariant =
  | 'blink' | 'wave' | 'spin' | 'jump' | 'hands-on-hips' | 'heart-hands'
  | 'surprised' | 'shy' | 'proud' | 'play-guitar' | 'high-five' | 'look-at-item'

/**
 * Logical task identity only. It is deliberately not an image URL: no
 * `practice-adventure/...` directory is shipped by the client. A real image
 * URL may only come from a ready/succeeded, character-scoped asset record.
 */
export type PracticeAdventureAssetManifestEntry = Readonly<{
  logicalKey: string
  characterId: string
  eventId: string
  reactionVariant: PracticeAdventureReactionVariant
}>

export type PracticeAdventureAssetManifest = Readonly<Record<string, PracticeAdventureAssetManifestEntry>>

const EVENT_SEEDS: Array<Omit<PracticeAdventureEvent, 'progressStart' | 'progressEnd'>> = [
  { id: 'forest-discovery', title: '森林发现', prompt: '前方出现一条发光的小路，继续探索吧！', animationClass: 'practice-adventure-forest', assetVariant: 'forest-discovery', reactionVariant: 'wave' },
  { id: 'map-clue', title: '发现神秘地图', prompt: '地图亮起了新的标记，冒险正在展开！', animationClass: 'practice-adventure-map', assetVariant: 'map-clue', reactionVariant: 'look-at-item' },
  { id: 'dig-treasure', title: '挖掘宝箱', prompt: '叮叮当！一起把藏好的宝箱挖出来吧！', animationClass: 'practice-adventure-treasure', assetVariant: 'dig-treasure', reactionVariant: 'jump' },
  { id: 'friendly-monster', title: '遇到小怪兽', prompt: '小怪兽在挥手，它也想听你的练习！', animationClass: 'practice-adventure-monster', assetVariant: 'friendly-monster', reactionVariant: 'surprised' },
  { id: 'cute-sprite', title: '可爱精灵出现', prompt: '音乐精灵送来一颗闪亮的鼓励星！', animationClass: 'practice-adventure-sprite', assetVariant: 'cute-sprite', reactionVariant: 'heart-hands' },
  { id: 'star-note', title: '找到星光音符', prompt: '一颗星光音符被你找到了，弹得真棒！', animationClass: 'practice-adventure-star-note', assetVariant: 'star-note', reactionVariant: 'play-guitar' },
  { id: 'rainbow-bridge', title: '彩虹桥已亮起', prompt: '沿着发光的节拍，前往下一站。', animationClass: 'practice-adventure-rainbow', assetVariant: 'rainbow-bridge', reactionVariant: 'wave' },
  { id: 'campfire-rest', title: '营火休息', prompt: '在温暖营火旁歇一歇，再弹一小段吧！', animationClass: 'practice-adventure-campfire', assetVariant: 'campfire-rest', reactionVariant: 'shy' },
  { id: 'music-gate', title: '解锁音乐门', prompt: '旋律打开了音乐门，新的风景在等你！', animationClass: 'practice-adventure-gate', assetVariant: 'music-gate', reactionVariant: 'hands-on-hips' },
  { id: 'meet-companion', title: '遇到伙伴', prompt: '伙伴来陪你练琴啦，和它一起前进！', animationClass: 'practice-adventure-companion', assetVariant: 'meet-companion', reactionVariant: 'high-five' },
  { id: 'star-rain', title: '星星雨', prompt: '星星雨落下来了，每一拍都在发光！', animationClass: 'practice-adventure-stars', assetVariant: 'star-rain', reactionVariant: 'blink' },
  { id: 'finish-chest', title: '终点宝箱', prompt: '终点宝箱在闪耀，完成今天的练习吧！', animationClass: 'practice-adventure-finish', assetVariant: 'finish-chest', reactionVariant: 'proud' },
]

const hash = (input: string): number => {
  let value = 5381
  for (let index = 0; index < input.length; index += 1) value = ((value * 33) ^ input.charCodeAt(index)) >>> 0
  return value >>> 0
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))

/** 默认事件表；冻结数组避免组件渲染时意外改动全局顺序。 */
export const PRACTICE_ADVENTURE_EVENTS: readonly PracticeAdventureEvent[] = EVENT_SEEDS.map((event, index, all) => ({
  ...event,
  progressStart: (index * 100) / all.length,
  progressEnd: ((index + 1) * 100) / all.length,
}))

export const PRACTICE_ADVENTURE_EVENT_COUNT = PRACTICE_ADVENTURE_EVENTS.length

/**
 * Stable runtime manifest for a protagonist's practice-adventure pack.
 *
 * The image queue stores the same twelve beats as `avatar-reaction` variants,
 * while the timer UI can still run entirely from its CSS/approved-avatar
 * fallback. Keeping this mapping in one place makes the account/character
 * scope explicit and prevents a custom character from accidentally borrowing
 * another account's reaction asset.
 */
export function practiceAdventureAssetManifest(characterId: string | undefined): PracticeAdventureAssetManifest {
  const safeCharacter = (characterId || 'default').trim().replace(/[^A-Za-z0-9_-]/g, '-') || 'default'
  return Object.freeze(Object.fromEntries(
    PRACTICE_ADVENTURE_EVENTS.map((event) => [event.id, Object.freeze({
      logicalKey: `practice-adventure/${safeCharacter}/${event.assetVariant}`,
      characterId: safeCharacter,
      eventId: event.id,
      reactionVariant: event.reactionVariant,
    })]),
  )) as PracticeAdventureAssetManifest
}

/**
 * 根据会话和节点稳定挑选事件。
 * previousEventId 可由渲染层传入，避免跨节点切换时出现连续重复。
 */
export function pickPracticeAdventureEvent(sessionId: string, nodeIndex: number, previousEventId?: string): PracticeAdventureEvent {
  const safeNode = Math.max(0, Math.floor(Number.isFinite(nodeIndex) ? nodeIndex : 0))
  const seed = hash(sessionId || 'practice')
  // 奇数步长且不与 12 共享因子：节点推进时不会停在同一事件，也能遍历整个事件池。
  const steps = [1, 5, 7, 11] as const
  const step = steps[(seed >>> 4) % steps.length]
  let index = (seed + safeNode * step) % PRACTICE_ADVENTURE_EVENT_COUNT
  if (PRACTICE_ADVENTURE_EVENT_COUNT > 1 && PRACTICE_ADVENTURE_EVENTS[index]?.id === previousEventId) index = (index + 1) % PRACTICE_ADVENTURE_EVENT_COUNT
  return PRACTICE_ADVENTURE_EVENTS[index] ?? PRACTICE_ADVENTURE_EVENTS[0]
}

export type PracticeAdventureProgress = {
  elapsedSeconds: number
  todaySeconds: number
  goalSeconds: number
  percent: number
  reached: boolean
  nodeIndex: number
  event: PracticeAdventureEvent
  prompt: string
}

/** 按今日累计时长计算游戏进度；计时器自身仍以 elapsedSeconds 为唯一计时来源。 */
export function calculatePracticeProgress(elapsedSeconds: number, todaySeconds: number, goalMinutes: number): PracticeAdventureProgress {
  const safeElapsed = Math.max(0, Math.floor(Number.isFinite(elapsedSeconds) ? elapsedSeconds : 0))
  const safeToday = Math.max(0, Math.floor(Number.isFinite(todaySeconds) ? todaySeconds : 0))
  const goalSeconds = Math.max(1, Math.floor(Number.isFinite(goalMinutes) ? goalMinutes : 0)) * 60
  const percent = clamp(Math.round((safeToday / goalSeconds) * 100), 0, 100)
  const nodeIndex = Math.min(PRACTICE_ADVENTURE_EVENT_COUNT - 1, Math.floor((percent / 100) * PRACTICE_ADVENTURE_EVENT_COUNT))
  const event = PRACTICE_ADVENTURE_EVENTS[nodeIndex] ?? PRACTICE_ADVENTURE_EVENTS[0]
  return {
    elapsedSeconds: safeElapsed,
    todaySeconds: safeToday,
    goalSeconds,
    percent,
    reached: safeToday >= goalSeconds,
    nodeIndex,
    event,
    prompt: event.prompt,
  }
}

/** 角色动画素材的稳定逻辑键；它不是 URL，也不应直接赋给 img.src。 */
export function practiceAdventureAssetKey(characterId: string | undefined, event: PracticeAdventureEvent): string {
  return practiceAdventureAssetManifest(characterId)[event.id]?.logicalKey
    ?? `practice-adventure/default/${event.assetVariant}`
}

/** Server task guard used by the timer's optional generated-reaction layer. */
export function isPracticeAdventureAssetForCharacter(
  task: { kind?: string; variant?: string; worldId?: string; characterId?: string; generationVersion?: string; status?: string; assetPath?: string },
  event: PracticeAdventureEvent,
  characterId: string | undefined,
  currentWorldId?: string,
  approvedVersion?: string,
): boolean {
  if (task.kind !== 'avatar-reaction' || task.variant !== event.reactionVariant || task.status !== 'succeeded' || !task.assetPath) return false
  if (!characterId || task.characterId !== characterId) return false
  if (approvedVersion && task.generationVersion !== approvedVersion) return false
  // Character-roster is the intentional pre-world onboarding bucket. When a
  // world id is unavailable, do not let a stale world-version asset win.
  return currentWorldId
    ? task.worldId === currentWorldId || task.worldId === 'character-roster'
    : task.worldId === 'character-roster'
}
