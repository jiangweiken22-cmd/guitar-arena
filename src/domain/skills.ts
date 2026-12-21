import type { ScoreDraft, ScoreDraftEvent } from '../lib/omr/scoreDraft'
import { sha256Hex } from '../lib/sha256'

export type TechniqueId =
  | 'single-note'
  | 'open-string'
  | 'string-change'
  | 'chord'
  | 'chord-change'
  | 'down-strum'
  | 'up-strum'
  | 'melody-flow'
  | 'rhythm-flow'

export type Technique = {
  id: TechniqueId
  name: string
  group: '基础定位' | '和弦节奏' | '组合能力'
  /** RPG 分支（参考复旦吉他协会教材）：单/指/和/体=左手线，拨/扫=右手线。 */
  branch: 'single' | 'finger' | 'chord' | 'pluck' | 'strum'
  description: string
  prerequisites?: TechniqueId[]
}

export const TECHNIQUES: Technique[] = [
  { id: 'single-note', name: '单音音高', group: '基础定位', branch: 'single', description: '稳定命中谱面单音音高。' },
  { id: 'open-string', name: '空弦控制', group: '基础定位', branch: 'single', description: '在旋律中清楚控制空弦。' },
  { id: 'string-change', name: '旋律衔接', group: '基础定位', branch: 'finger', description: '让连续单音的音高与节奏保持连贯。' },
  { id: 'chord', name: '和弦弹奏', group: '和弦节奏', branch: 'chord', description: '读懂并弹出谱面标注的和弦。' },
  { id: 'chord-change', name: '和弦转换', group: '和弦节奏', branch: 'chord', description: '在不同和弦之间保持节拍。' },
  { id: 'down-strum', name: '下扫弦', group: '和弦节奏', branch: 'strum', description: '完成谱面明确标注的下扫。' },
  { id: 'up-strum', name: '上扫弦', group: '和弦节奏', branch: 'strum', description: '完成谱面明确标注的上扫。' },
  { id: 'melody-flow', name: '旋律连贯', group: '组合能力', branch: 'pluck', description: '把定位与换弦串成连贯旋律。', prerequisites: ['single-note', 'string-change'] },
  { id: 'rhythm-flow', name: '节奏扫弦', group: '组合能力', branch: 'strum', description: '把上下扫整合成稳定节奏。', prerequisites: ['down-strum', 'up-strum'] },
]

/* ── 分支元数据（参考复旦大学吉他协会教材的技能树结构）──
   左手线:单(基础单音)/指(基础指力)/和(基础和弦)/体(基本天赋,展示属性点)
   右手线:拨(运指速度)/扫(手腕弹性);拍(手臂弹性)为高阶预告,暂未开放。 */
export type SkillBranch = 'single' | 'finger' | 'chord' | 'body' | 'pluck' | 'strum' | 'slap'

export const BRANCH_META: Record<SkillBranch, { name: string; hand: '左手' | '右手'; base: string; note: string }> = {
  single: { name: '单', hand: '左手', base: '基础单音', note: '把每个音弹准' },
  finger: { name: '指', hand: '左手', base: '基础指力', note: '手指独立有劲' },
  chord: { name: '和', hand: '左手', base: '基础和弦', note: '和弦按稳转换顺' },
  body: { name: '体', hand: '左手', base: '基本天赋', note: '音感与节奏感' },
  pluck: { name: '拨', hand: '右手', base: '运指速度', note: '指弹连贯流畅' },
  strum: { name: '扫', hand: '右手', base: '手腕弹性', note: '扫弦稳定干净' },
  slap: { name: '拍', hand: '右手', base: '手臂弹性', note: '高阶技巧 · 暂未开放' },
}

export const BRANCH_ORDER: SkillBranch[] = ['single', 'finger', 'chord', 'body', 'pluck', 'strum', 'slap']

/* 吉他职业(教材第 4 页"请选择您的职业"):弹/唱占比条展示,选择仅作风格偏好。 */
export type GuitarClass = NonNullable<import('./progress').Progress['guitarClass']>

export const GUITAR_CLASSES: { id: GuitarClass; name: string; play: number; sing: number; tagline: string }[] = [
  { id: 'fingerstyle', name: '指弹', play: 80, sing: 20, tagline: '独奏型演奏风格，一个人就是一支乐队' },
  { id: 'classical', name: '古典', play: 90, sing: 10, tagline: '尼龙弦独奏，最纯正的音色血统' },
  { id: 'folk', name: '民谣', play: 40, sing: 60, tagline: '伴奏弹唱风格，吉他入门的最佳捷径' },
]

export const TECHNIQUE_BY_ID = Object.fromEntries(TECHNIQUES.map((technique) => [technique.id, technique])) as Record<TechniqueId, Technique>

export const VIDEO_VERIFIABLE_TECHNIQUE_IDS = ['single-note', 'string-change'] as const satisfies readonly TechniqueId[]

export function isVideoVerifiableTechnique(id: TechniqueId) {
  return VIDEO_VERIFIABLE_TECHNIQUE_IDS.includes(id as typeof VIDEO_VERIFIABLE_TECHNIQUE_IDS[number])
}

function hasPositions(event: ScoreDraftEvent, minimum = 1) {
  return Boolean(event.strings?.length && event.strings.length === event.frets?.length && event.strings.length >= minimum)
}

function orderedEvents(draft: ScoreDraft) {
  return draft.events.filter((event) => event.reviewState !== 'unknown').sort((left, right) => left.bar - right.bar || left.beat - right.beat || JSON.stringify(canonicalEvent(left)).localeCompare(JSON.stringify(canonicalEvent(right))))
}

export function inferScoreTechniques(draft: ScoreDraft): TechniqueId[] {
  const techniques = new Set<TechniqueId>()
  const events = orderedEvents(draft)
  const singleNotes = events.filter((event) => event.kind === 'note' && hasPositions(event))

  if (singleNotes.length) techniques.add('single-note')
  if (singleNotes.some((event) => event.frets!.includes(0))) techniques.add('open-string')
  if (singleNotes.some((event, index) => index > 0 && event.strings![0] !== singleNotes[index - 1].strings![0])) techniques.add('string-change')

  const chords = events.filter((event) => event.kind === 'chord' && (Boolean(event.chord?.trim()) || hasPositions(event, 2)))
  if (chords.length) techniques.add('chord')
  const namedChords = chords.filter((event) => Boolean(event.chord?.trim()))
  if (namedChords.some((event, index) => index > 0 && event.chord!.trim() !== namedChords[index - 1].chord!.trim())) techniques.add('chord-change')

  if (events.some((event) => event.kind === 'strum' && event.strumDirection === 'down')) techniques.add('down-strum')
  if (events.some((event) => event.kind === 'strum' && event.strumDirection === 'up')) techniques.add('up-strum')

  return TECHNIQUES.filter((technique) => techniques.has(technique.id)).map(({ id }) => id)
}

/**
 * The current practice analyser follows one pitched attack at a time. It can
 * evaluate a single-note melody and its continuity, but not physical string /
 * fret identity, complete chord voicing, or pick direction.
 */
export function inferVideoVerifiableTechniques(draft: ScoreDraft): TechniqueId[] {
  const notes = orderedEvents(draft).filter((event) => event.kind === 'note' && hasPositions(event))
  if (!notes.length) return []
  const techniques = new Set<TechniqueId>(['single-note'])
  if (notes.some((event, index) => index > 0 && event.strings![0] !== notes[index - 1].strings![0])) techniques.add('string-change')
  return TECHNIQUES.filter((technique) => techniques.has(technique.id)).map(({ id }) => id).filter(isVideoVerifiableTechnique)
}

function canonicalEvent(event: ScoreDraftEvent) {
  return {
    bar: event.bar,
    beat: event.beat,
    kind: event.kind,
    chord: event.chord?.trim() || null,
    strings: event.strings ?? null,
    frets: event.frets ?? null,
    strumDirection: event.strumDirection ?? null,
    fingers: event.fingers ?? null,
  }
}

export async function scoreKeyForDraft(draft: ScoreDraft) {
  const canonical = JSON.stringify({
    tuning: draft.tuning,
    events: orderedEvents(draft).map(canonicalEvent),
  })
  return sha256Hex(new TextEncoder().encode(canonical))
}
