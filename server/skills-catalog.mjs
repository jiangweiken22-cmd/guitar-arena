/**
 * P6 技能树:技能目录与判定规则(服务端唯一事实源)。
 * - 9 个技能与 routes-teacher.mjs 的 TECHNIQUE_IDS 保持一致(skills.test.mjs 有对拍校验);
 * - chord-change / melody-flow / rhythm-flow 带前置技能等级要求,后两个为组合技能;
 * - 重要边界(计划 P6 / 规格 2.1):计时只证明练习时长,不能证明演奏准确率;
 *   和弦、弦号、品位、上下扫等物理指法类技能一律「待确认」(pending-confirm),
 *   只有 single-note / string-change 允许视频分析给出“建议掌握度”,且必须用户确认后才作数。
 */

export const TIER_ORDER = ['D', 'C', 'B', 'A', 'S']
export const TIER_POINTS = { D: 50, C: 80, B: 120, A: 200, S: 300 }
/** 自助升级路径:每确认 N 首不同曲谱的 Kimi 建议升一级(计划 P6「3 首不同曲谱」)。 */
export const CONFIRM_SCORES_PER_TIER = 3

export const SKILLS = [
  { id: 'single-note', name: '单音音高', group: '基础定位', branch: 'single', description: '稳定命中谱面单音音高。', prerequisites: [], isComposite: false, videoVerifiable: true },
  { id: 'open-string', name: '空弦控制', group: '基础定位', branch: 'single', description: '在旋律中清楚控制空弦。', prerequisites: [], isComposite: false, videoVerifiable: false },
  { id: 'string-change', name: '旋律衔接', group: '基础定位', branch: 'finger', description: '让连续单音的音高与节奏保持连贯。', prerequisites: [], isComposite: false, videoVerifiable: true },
  { id: 'chord', name: '和弦弹奏', group: '和弦节奏', branch: 'chord', description: '读懂并弹出谱面标注的和弦。', prerequisites: [], isComposite: false, videoVerifiable: false },
  { id: 'chord-change', name: '和弦转换', group: '和弦节奏', branch: 'chord', description: '在不同和弦之间保持节拍。', prerequisites: [{ id: 'chord', minTier: 'C' }], isComposite: false, videoVerifiable: false },
  { id: 'down-strum', name: '下扫弦', group: '和弦节奏', branch: 'strum', description: '完成谱面明确标注的下扫。', prerequisites: [], isComposite: false, videoVerifiable: false },
  { id: 'up-strum', name: '上扫弦', group: '和弦节奏', branch: 'strum', description: '完成谱面明确标注的上扫。', prerequisites: [], isComposite: false, videoVerifiable: false },
  { id: 'melody-flow', name: '旋律连贯', group: '组合能力', branch: 'pluck', description: '把定位与换弦串成连贯旋律。', prerequisites: [{ id: 'single-note', minTier: 'C' }, { id: 'string-change', minTier: 'C' }], isComposite: true, videoVerifiable: false },
  { id: 'rhythm-flow', name: '节奏扫弦', group: '组合能力', branch: 'strum', description: '把上下扫整合成稳定节奏。', prerequisites: [{ id: 'down-strum', minTier: 'C' }, { id: 'up-strum', minTier: 'C' }], isComposite: true, videoVerifiable: false },
]

export const SKILL_BY_ID = Object.fromEntries(SKILLS.map((skill) => [skill.id, skill]))
export const SKILL_IDS = SKILLS.map((skill) => skill.id)

/* ── 62 项技巧树目录(拓扑 1:1 参照复旦大学吉他协会教材第 2、3 页) ──
   与前端 src/domain/skillChart.ts 六张图谱卡同源:六系 62 节点,id 取 NODE_SLUG 稳定 slug。
   用途:老师布置任务时的「练习技巧」下拉等结构化标注;其中 8 个节点与可追踪技巧
   (SKILLS)同 id(trackable=true 即前端 ours 节点),其余为教学路线节点。
   评级/技能证据仍只认 SKILLS 九项,本目录不改变技能树事实源口径。 */
const SKILL_TREE_GROUPS = [
  { card: 'branch-talent', title: '基本天赋', nodes: [
    ['talent-body', '基本天赋'], ['rhythm-sense', '节奏感'], ['pitch-sense', '音感'], ['groove-sense', '律动感'],
  ] },
  { card: 'branch-single', title: '基础单音', nodes: [
    ['basic-single', '基础单音'], ['harmonic', '泛音'], ['single-note', '音阶旋律'], ['mute-note', '单音消音'],
    ['hammer-on', '锤音'], ['pull-off', '勾音'], ['slide-note', '滑音'],
  ] },
  { card: 'branch-finger', title: '基础指力', nodes: [
    ['basic-finger', '基础指力'], ['string-change', '独立性'], ['finger-strength', '指力'], ['finger-span', '跨度'],
    ['finger-speed', '运指速度'], ['bend-note', '推弦'], ['vibrato', '颤音'], ['rub-string', '揉弦'],
  ] },
  { card: 'branch-chord', title: '基础和弦', nodes: [
    ['basic-chord', '基础和弦'], ['chord', '开放和弦'], ['barre-chord', '横按和弦'], ['barre-change', '横按转换'],
    ['mute-guard', '左手护弦'], ['hand-talent', '指型天赋'], ['chord-change', '开放转换'], ['open-barre-change', '开-横转换'], ['left-mute', '左手切音'],
  ] },
  { card: 'branch-pluck', title: '运指速度', nodes: [
    ['finger-speed-pluck', '运指速度'], ['down-pluck', '下拨'], ['rest-stroke', '靠拨'], ['up-pluck', '上拨'],
    ['two-finger-alt', '二指交替'], ['alt-bass', '交替根音'], ['palm-mute', '闷音'], ['melody-flow', '分解'],
    ['arpeggio', '琶音'], ['rest-alt', '点靠交替'], ['three-finger', '三指法'], ['reverse-arpeggio', '反琶音'], ['tremolo', '轮指'],
  ] },
  { card: 'branch-strum-slap', title: '手臂弹性 × 手腕弹性', nodes: [
    ['arm-elastic', '手臂弹性'], ['wrist-elastic', '手腕弹性'], ['art-harmonic', '人工泛音'], ['big-fish-cut', '大鱼切'],
    ['down-strum', '下扫'], ['up-strum', '上扫'], ['small-fish-cut', '小鱼切'], ['slap', 'SLAP'],
    ['tap-string', '拍弦技'], ['drum-board', '打板技'], ['slap-harmonic', '拍泛音'], ['power-chord', '重五和弦'],
    ['rhythm-flow', '复合扫弦'], ['zone-strum', '分区扫弦'], ['tremolo-strum', '轮扫'], ['am-tech', 'AM'],
    ['pm-tech', 'PM'], ['tap-harmonic', '点泛音'], ['combo-cut-strum', '复合切扫'], ['fast-strum', '速扫'], ['triplet-strum', '三连扫'],
  ] },
]

/* 「运指速度」在前端 NODE_SLUG 里按节点名映射为 'finger-speed'(指力系与拨弦系根节点同名,
   共用该 slug);服务端目录要求唯一 id,拨弦系根节点用 'finger-speed-pluck' 区分,不影响前端拓扑。 */
export const SKILL_TREE = SKILL_TREE_GROUPS.flatMap((group) => group.nodes.map(([id, name]) => ({
  id,
  name,
  card: group.card,
  cardTitle: group.title,
  trackable: SKILL_IDS.includes(id),
})))
export const SKILL_TREE_BY_ID = Object.fromEntries(SKILL_TREE.map((node) => [node.id, node]))

export function tierIndex(tier) {
  return TIER_ORDER.indexOf(tier)
}

export function maxTier(...tiers) {
  let best = null
  for (const tier of tiers) {
    if (tier && (best === null || tierIndex(tier) > tierIndex(best))) best = tier
  }
  return best
}

/** 自助路径等级:确认曲谱数每满 3 首升一级(D→C→B→A→S),封顶 S。 */
export function selfTierForConfirmCount(confirmedScores) {
  const unlocked = Math.min(Math.floor(confirmedScores / CONFIRM_SCORES_PER_TIER), TIER_ORDER.length)
  return unlocked === 0 ? null : TIER_ORDER[unlocked - 1]
}

/** 和弦/弦号/品位/扫弦方向类技能只能「待确认」;可视频建议的也只给建议掌握度,不给准确率。 */
export function verificationOf(skill) {
  return skill.videoVerifiable ? 'video-verifiable' : 'pending-confirm'
}

/**
 * 从曲谱 draft_json 提取技巧候选(「本曲涉及」)。候选不代表掌握。
 * 优先使用识谱流程显式写入的 draft.techniques / techniqueCandidates 数组(未知 id 丢弃);
 * 否则按与前端 src/domain/skills.ts inferScoreTechniques 相同的规则从 events 推断。
 */
export function techniquesFromDraft(draftJson) {
  if (!draftJson) return []
  let draft
  try { draft = JSON.parse(draftJson) } catch { return [] }
  if (!draft || typeof draft !== 'object') return []
  const explicitCandidates = Array.isArray(draft.techniques)
    ? draft.techniques
    : Array.isArray(draft.techniqueCandidates)
      ? draft.techniqueCandidates
      : null
  if (explicitCandidates) {
    const stable = SKILLS.filter((skill) => explicitCandidates.includes(skill.id)).map((skill) => skill.id)
    if (stable.length > 0 || !explicitCandidates.some((value) => typeof value === 'string')) return stable

    /*
     * Older confirmed P3 rows stored translated labels (for example “指弹” or
     * “空弦”) instead of the stable ids above.  Keep the id contract strict,
     * but recover only skills supported by the accompanying evidence text.  A
     * label by itself is never enough to mark a skill involved.
     */
    const labels = explicitCandidates.filter((value) => typeof value === 'string').join(' ')
    const evidence = Array.isArray(draft.measures)
      ? draft.measures.filter((value) => typeof value === 'string').join(' ')
      : ''
    const source = `${labels} ${evidence}`
    const recovered = new Set()
    if (/旋律|单音|音符|音高|品位/.test(source)) recovered.add('single-note')
    if (/空弦|0品|开弦/.test(source)) recovered.add('open-string')
    /* Melody plus bass/accompaniment is the legacy notation's evidence that
       the line crosses strings; it is still only a candidate, never mastery. */
    if (/旋律/.test(source) && /低音|伴奏|弦/.test(source)) recovered.add('string-change')
    if (/和弦/.test(labels) && /和弦/.test(evidence)) recovered.add('chord')
    return SKILLS.filter((skill) => recovered.has(skill.id)).map((skill) => skill.id)
  }
  if (!Array.isArray(draft.events)) return []

  const events = draft.events
    .filter((event) => event && event.reviewState !== 'unknown')
    .sort((left, right) => (left.bar ?? 0) - (right.bar ?? 0) || (left.beat ?? 0) - (right.beat ?? 0))
  const hasPositions = (event, minimum = 1) =>
    Array.isArray(event.strings) && Array.isArray(event.frets)
    && event.strings.length === event.frets.length && event.strings.length >= minimum

  const found = new Set()
  const singleNotes = events.filter((event) => event.kind === 'note' && hasPositions(event))
  if (singleNotes.length) found.add('single-note')
  if (singleNotes.some((event) => event.frets.includes(0))) found.add('open-string')
  if (singleNotes.some((event, index) => index > 0 && event.strings[0] !== singleNotes[index - 1].strings[0])) found.add('string-change')

  const chords = events.filter((event) => event.kind === 'chord' && (String(event.chord ?? '').trim() || hasPositions(event, 2)))
  if (chords.length) found.add('chord')
  const namedChords = chords.filter((event) => String(event.chord ?? '').trim())
  if (namedChords.some((event, index) => index > 0 && String(event.chord).trim() !== String(namedChords[index - 1].chord).trim())) found.add('chord-change')

  if (events.some((event) => event.kind === 'strum' && event.strumDirection === 'down')) found.add('down-strum')
  if (events.some((event) => event.kind === 'strum' && event.strumDirection === 'up')) found.add('up-strum')

  return SKILLS.filter((skill) => found.has(skill.id)).map((skill) => skill.id)
}
