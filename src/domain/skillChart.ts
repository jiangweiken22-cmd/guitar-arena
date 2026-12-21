/**
 * 吉他技能树卡片(拓扑 1:1 参照复旦大学吉他协会教材第 2、3 页)。
 * 版式重排:按技能系拆成 6 张卡片,方便逐个阅读——
 * 左手四系(体/单/指/和)在前,按 天赋 → 单音 → 指力 → 和弦 排列;
 * 右手拨弦系(运指速度)第五;手臂弹性与手腕弹性的技巧互相交叉,合在同一张卡片。
 * 每张卡片内根节点在左,流向 左 → 右;多对一汇合(如 下扫+上扫→复合扫弦)
 * 与跨系合成(如 人工泛音→SLAP→终AM)都保留教材原拓扑。
 * ours 节点才显示真实点亮/老师评级,其余节点是教学路线预告,不虚构进度。
 */
import type { TechniqueId } from './skills'

export type ChartNode = {
  name: string
  x: number
  y: number
  /** 技能系根节点(卡片左侧的紫色大节点) */
  root?: boolean
  ours?: TechniqueId
  /** 教材里的终极技巧(AM/PM),节点名前带「终」标 */
  terminal?: boolean
}

export type ChartSpec = {
  id: string
  title: string
  note: string
  width: number
  height: number
  nodes: ChartNode[]
  edges: [string, string][]
}

const NODE_W = 200
const NODE_H = 64
export const CHART_NODE_W = NODE_W
export const CHART_NODE_H = NODE_H

/* ── 卡 1 · 基本天赋(体):三感滋养全部技巧 ── */
const CARD_TALENT: ChartSpec = {
  id: 'branch-talent',
  title: '基本天赋',
  note: '节奏感、音感、律动感——所有技巧的土壤。',
  width: 800,
  height: 360,
  nodes: [
    { name: '基本天赋', x: 24, y: 148, root: true },
    { name: '节奏感', x: 340, y: 40 },
    { name: '音感', x: 340, y: 148 },
    { name: '律动感', x: 340, y: 256 },
  ],
  edges: [
    ['基本天赋', '节奏感'], ['基本天赋', '音感'], ['基本天赋', '律动感'],
  ],
}

/* ── 卡 2 · 基础单音(单):把每个音弹准 ── */
const CARD_SINGLE: ChartSpec = {
  id: 'branch-single',
  title: '基础单音',
  note: '先弹准,再弹连:泛音、音阶旋律、单音消音各带一门进阶。',
  width: 1076,
  height: 400,
  nodes: [
    { name: '基础单音', x: 24, y: 168, root: true },
    { name: '泛音', x: 340, y: 62 },
    { name: '音阶旋律', x: 340, y: 168, ours: 'single-note' },
    { name: '单音消音', x: 340, y: 274 },
    { name: '锤音', x: 656, y: 62 },
    { name: '勾音', x: 656, y: 168 },
    { name: '滑音', x: 656, y: 274 },
  ],
  edges: [
    ['基础单音', '泛音'], ['基础单音', '音阶旋律'], ['基础单音', '单音消音'],
    ['泛音', '锤音'], ['音阶旋律', '勾音'], ['单音消音', '滑音'],
  ],
}

/* ── 卡 3 · 基础指力(指):手指独立有劲 ── */
const CARD_FINGER: ChartSpec = {
  id: 'branch-finger',
  title: '基础指力',
  note: '独立性、指力、跨度练上去,运指速度是通往右手系的桥。',
  width: 1076,
  height: 480,
  nodes: [
    { name: '基础指力', x: 24, y: 208, root: true },
    { name: '独立性', x: 340, y: 56, ours: 'string-change' },
    { name: '指力', x: 340, y: 160 },
    { name: '跨度', x: 340, y: 264 },
    { name: '运指速度', x: 340, y: 368 },
    { name: '推弦', x: 656, y: 56 },
    { name: '颤音', x: 656, y: 160 },
    { name: '揉弦', x: 656, y: 264 },
  ],
  edges: [
    ['基础指力', '独立性'], ['基础指力', '指力'], ['基础指力', '跨度'], ['基础指力', '运指速度'],
    ['独立性', '推弦'], ['指力', '颤音'], ['跨度', '揉弦'],
  ],
}

/* ── 卡 4 · 基础和弦(和):一条链走到指型天赋 ── */
const CARD_CHORD: ChartSpec = {
  id: 'branch-chord',
  title: '基础和弦',
  note: '开放和弦一路走到指型天赋;三条转换支线让换把不断拍。',
  width: 1076,
  height: 620,
  nodes: [
    { name: '基础和弦', x: 24, y: 110, root: true },
    { name: '开放和弦', x: 340, y: 110, ours: 'chord' },
    { name: '横按和弦', x: 340, y: 210 },
    { name: '横按转换', x: 340, y: 310 },
    { name: '左手护弦', x: 340, y: 410 },
    { name: '指型天赋', x: 340, y: 510 },
    { name: '开放转换', x: 656, y: 80, ours: 'chord-change' },
    { name: '开-横转换', x: 656, y: 280 },
    { name: '左手切音', x: 656, y: 430 },
  ],
  edges: [
    ['基础和弦', '开放和弦'], ['开放和弦', '横按和弦'], ['横按和弦', '横按转换'], ['横按转换', '左手护弦'], ['左手护弦', '指型天赋'],
    ['开放和弦', '开放转换'], ['开放转换', '开-横转换'], ['横按转换', '开-横转换'], ['开-横转换', '左手切音'], ['左手护弦', '左手切音'],
  ],
}

/* ── 卡 5 · 运指速度(右手·拨):基础拨法汇成高阶指弹 ── */
const CARD_PLUCK: ChartSpec = {
  id: 'branch-pluck',
  title: '运指速度',
  note: '下拨、靠拨、上拨互相汇合,一路走向三指法、反琶音与轮指。',
  width: 1076,
  height: 460,
  nodes: [
    { name: '运指速度', x: 24, y: 198, root: true },
    { name: '下拨', x: 300, y: 60 },
    { name: '靠拨', x: 300, y: 152 },
    { name: '上拨', x: 300, y: 244 },
    { name: '二指交替', x: 300, y: 336 },
    { name: '交替根音', x: 576, y: 40 },
    { name: '闷音', x: 576, y: 128 },
    { name: '分解', x: 576, y: 216, ours: 'melody-flow' },
    { name: '琶音', x: 576, y: 304 },
    { name: '点靠交替', x: 576, y: 372 },
    { name: '三指法', x: 852, y: 100 },
    { name: '反琶音', x: 852, y: 210 },
    { name: '轮指', x: 852, y: 320 },
  ],
  edges: [
    ['运指速度', '下拨'], ['运指速度', '靠拨'], ['运指速度', '上拨'], ['运指速度', '交替根音'],
    ['上拨', '二指交替'], ['下拨', '交替根音'], ['下拨', '闷音'], ['靠拨', '闷音'], ['靠拨', '分解'], ['分解', '琶音'],
    ['上拨', '点靠交替'], ['二指交替', '点靠交替'],
    ['交替根音', '三指法'], ['闷音', '三指法'], ['琶音', '三指法'], ['琶音', '反琶音'], ['点靠交替', '轮指'],
  ],
}

/* ── 卡 6 · 手臂弹性 + 手腕弹性(右手·拍扫):两系交叉,同一张卡片 ── */
const CARD_STRUM_SLAP: ChartSpec = {
  id: 'branch-strum-slap',
  title: '手臂弹性 × 手腕弹性',
  note: '拍击系与扫弦系互相借招:人工泛音走进 SLAP,上下扫合成复合扫弦。',
  width: 1076,
  height: 800,
  nodes: [
    { name: '手臂弹性', x: 24, y: 210, root: true },
    { name: '手腕弹性', x: 24, y: 500, root: true },
    { name: '人工泛音', x: 300, y: 130 },
    { name: '大鱼切', x: 300, y: 350 },
    { name: '下扫', x: 300, y: 450, ours: 'down-strum' },
    { name: '上扫', x: 300, y: 550, ours: 'up-strum' },
    { name: '小鱼切', x: 300, y: 650 },
    { name: 'SLAP', x: 576, y: 60 },
    { name: '拍弦技', x: 576, y: 170 },
    { name: '打板技', x: 576, y: 280 },
    { name: '拍泛音', x: 576, y: 380 },
    { name: '重五和弦', x: 576, y: 470 },
    { name: '复合扫弦', x: 576, y: 560, ours: 'rhythm-flow' },
    { name: '分区扫弦', x: 576, y: 650 },
    { name: '轮扫', x: 576, y: 730 },
    { name: 'AM', x: 852, y: 60, terminal: true },
    { name: 'PM', x: 852, y: 240, terminal: true },
    { name: '点泛音', x: 852, y: 380 },
    { name: '复合切扫', x: 852, y: 520 },
    { name: '速扫', x: 852, y: 630 },
    { name: '三连扫', x: 852, y: 720 },
  ],
  edges: [
    ['手臂弹性', '人工泛音'], ['手臂弹性', '拍弦技'], ['手臂弹性', '打板技'],
    ['人工泛音', 'SLAP'], ['SLAP', 'AM'], ['打板技', 'PM'], ['人工泛音', '拍泛音'], ['拍泛音', '点泛音'],
    ['手腕弹性', '下扫'], ['手腕弹性', '上扫'], ['下扫', '大鱼切'], ['上扫', '小鱼切'], ['大鱼切', '重五和弦'],
    ['下扫', '复合扫弦'], ['上扫', '复合扫弦'], ['复合扫弦', '复合切扫'], ['复合扫弦', '分区扫弦'],
    ['分区扫弦', '速扫'], ['速扫', '三连扫'], ['小鱼切', '轮扫'],
  ],
}

/** 页面自上而下:天赋 → 单音 → 指力 → 和弦(左手四系),再运指速度,最后拍扫交叉卡。 */
export const SKILL_CARDS: ChartSpec[] = [CARD_TALENT, CARD_SINGLE, CARD_FINGER, CARD_CHORD, CARD_PLUCK, CARD_STRUM_SLAP]

/** Phone diagrams follow the prototype's portrait reading direction. These are
 * presentation coordinates only: node identity and every edge still come from SKILL_CARDS. */
export type MobileChartNode = { x: number; y: number; width: number; height: number }
export type MobileChartLayout = { width: number; height: number; nodes: Record<string, MobileChartNode> }
const mobileNode = (x: number, y: number, width = 104, height = 92): MobileChartNode => ({ x, y, width, height })
export const MOBILE_SKILL_CHARTS: Record<string, MobileChartLayout> = {
  'branch-talent': { width: 360, height: 320, nodes: {
    '基本天赋': mobileNode(120, 12, 120, 124),
    '节奏感': mobileNode(8, 204), '音感': mobileNode(128, 204), '律动感': mobileNode(248, 204),
  } },
  'branch-single': { width: 360, height: 426, nodes: {
    '基础单音': mobileNode(124, 12, 112, 120),
    '泛音': mobileNode(8, 184), '音阶旋律': mobileNode(128, 184), '单音消音': mobileNode(248, 184),
    '锤音': mobileNode(8, 318), '勾音': mobileNode(128, 318), '滑音': mobileNode(248, 318),
  } },
  'branch-finger': { width: 360, height: 368, nodes: {
    '基础指力': mobileNode(124, 12, 112, 120),
    '独立性': mobileNode(6, 184, 78, 78), '指力': mobileNode(96, 184, 78, 78),
    '跨度': mobileNode(186, 184, 78, 78), '运指速度': mobileNode(276, 184, 78, 78),
    '推弦': mobileNode(6, 282, 78, 78), '颤音': mobileNode(96, 282, 78, 78), '揉弦': mobileNode(186, 282, 78, 78),
  } },
  'branch-chord': { width: 360, height: 586, nodes: {
    '基础和弦': mobileNode(12, 12, 146, 78), '开放和弦': mobileNode(12, 108, 146, 78),
    '横按和弦': mobileNode(12, 204, 146, 78), '横按转换': mobileNode(12, 300, 146, 78),
    '左手护弦': mobileNode(12, 396, 146, 78), '指型天赋': mobileNode(12, 492, 146, 78),
    '开放转换': mobileNode(202, 154, 146, 78), '开-横转换': mobileNode(202, 310, 146, 78), '左手切音': mobileNode(202, 466, 146, 78),
  } },
  'branch-pluck': { width: 360, height: 614, nodes: {
    '运指速度': mobileNode(128, 12, 104, 112),
    '下拨': mobileNode(6, 168, 78, 78), '靠拨': mobileNode(96, 168, 78, 78),
    '上拨': mobileNode(186, 168, 78, 78), '二指交替': mobileNode(276, 168, 78, 78),
    '交替根音': mobileNode(6, 292, 78, 78), '闷音': mobileNode(96, 292, 78, 78),
    '分解': mobileNode(186, 292, 78, 78), '点靠交替': mobileNode(276, 292, 78, 78),
    '琶音': mobileNode(186, 402, 78, 78),
    '三指法': mobileNode(20, 518, 90, 78), '反琶音': mobileNode(136, 518, 90, 78), '轮指': mobileNode(252, 518, 90, 78),
  } },
  'branch-strum-slap': { width: 360, height: 808, nodes: {
    '手臂弹性': mobileNode(6, 144, 78, 78), '人工泛音': mobileNode(96, 38, 78, 78),
    'SLAP': mobileNode(186, 38, 78, 78), 'AM': mobileNode(276, 38, 78, 78),
    '拍弦技': mobileNode(96, 144, 78, 78), '拍泛音': mobileNode(186, 144, 78, 78),
    '点泛音': mobileNode(276, 144, 78, 78), '打板技': mobileNode(96, 250, 78, 78), 'PM': mobileNode(276, 250, 78, 78),
    '手腕弹性': mobileNode(6, 502, 78, 78), '下扫': mobileNode(96, 390, 78, 78),
    '大鱼切': mobileNode(186, 390, 78, 78), '重五和弦': mobileNode(276, 390, 78, 78),
    '上扫': mobileNode(96, 610, 78, 78), '复合扫弦': mobileNode(186, 502, 78, 78),
    '复合切扫': mobileNode(276, 502, 78, 78), '小鱼切': mobileNode(96, 714, 78, 78),
    '分区扫弦': mobileNode(186, 610, 78, 78), '速扫': mobileNode(276, 610, 78, 78),
    '轮扫': mobileNode(186, 714, 78, 78), '三连扫': mobileNode(276, 714, 78, 78),
  } },
}

/** Connect node edges rather than centers so arrowheads never sit under buttons. */
export function mobileSkillEdge(from: MobileChartNode, to: MobileChartNode): { line: string; arrow: string } {
  const ax = from.x + from.width / 2, ay = from.y + from.height / 2
  const bx = to.x + to.width / 2, by = to.y + to.height / 2
  const vertical = Math.abs(by - ay) > Math.abs(bx - ax) * 0.55
  const direction = vertical ? Math.sign(by - ay) : Math.sign(bx - ax)
  const x1 = vertical ? ax : ax + direction * from.width / 2
  const y1 = vertical ? ay + direction * from.height / 2 : ay
  const x2 = vertical ? bx : bx - direction * to.width / 2
  const y2 = vertical ? by - direction * to.height / 2 : by
  const mid = vertical ? (y1 + y2) / 2 : (x1 + x2) / 2
  return vertical
    ? { line: `M ${x1} ${y1} C ${x1} ${mid}, ${x2} ${mid}, ${x2} ${y2 - direction * 5}`, arrow: `M ${x2} ${y2} l -4 ${-direction * 6} h 8 Z` }
    : { line: `M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2 - direction * 5} ${y2}`, arrow: `M ${x2} ${y2} l ${-direction * 6} -4 v 8 Z` }
}

/** 节点名 → 可追踪技巧(从六张卡片扫描构建,供详情弹窗与状态徽章用)。 */
export const NODE_OURS: Record<string, TechniqueId> = {}
export const OURS_TO_NODE: Partial<Record<TechniqueId, string>> = {}
/** 节点名 → 素材 slug(图标与大图共用同一套命名)。 */
const NODE_SLUG: Record<string, string> = {
  '基本天赋': 'talent-body', '节奏感': 'rhythm-sense', '音感': 'pitch-sense', '律动感': 'groove-sense',
  '基础单音': 'basic-single', '泛音': 'harmonic', '音阶旋律': 'single-note', '单音消音': 'mute-note', '锤音': 'hammer-on', '勾音': 'pull-off', '滑音': 'slide-note',
  '基础指力': 'basic-finger', '独立性': 'string-change', '指力': 'finger-strength', '跨度': 'finger-span', '运指速度': 'finger-speed', '推弦': 'bend-note', '颤音': 'vibrato', '揉弦': 'rub-string',
  '基础和弦': 'basic-chord', '开放和弦': 'chord', '横按和弦': 'barre-chord', '横按转换': 'barre-change', '左手护弦': 'mute-guard', '指型天赋': 'hand-talent', '开放转换': 'chord-change', '开-横转换': 'open-barre-change', '左手切音': 'left-mute',
  '下拨': 'down-pluck', '靠拨': 'rest-stroke', '上拨': 'up-pluck', '二指交替': 'two-finger-alt', '交替根音': 'alt-bass', '闷音': 'palm-mute', '分解': 'melody-flow', '琶音': 'arpeggio', '点靠交替': 'rest-alt', '三指法': 'three-finger', '反琶音': 'reverse-arpeggio', '轮指': 'tremolo',
  '手臂弹性': 'arm-elastic', '手腕弹性': 'wrist-elastic', '人工泛音': 'art-harmonic', '大鱼切': 'big-fish-cut', '下扫': 'down-strum', '上扫': 'up-strum', '小鱼切': 'small-fish-cut',
  'SLAP': 'slap', '拍弦技': 'tap-string', '打板技': 'drum-board', '拍泛音': 'slap-harmonic', '重五和弦': 'power-chord', '复合扫弦': 'rhythm-flow', '分区扫弦': 'zone-strum', '轮扫': 'tremolo-strum',
  'AM': 'am-tech', 'PM': 'pm-tech', '点泛音': 'tap-harmonic', '复合切扫': 'combo-cut-strum', '速扫': 'fast-strum', '三连扫': 'triplet-strum',
}

/** 未进六张图谱卡的可追踪技巧(如空弦控制)也可有专属大图:按技巧 id 直挂,不走 NODE_SLUG。 */
export const TECHNIQUE_ILLUSTRATION_EXTRA: Partial<Record<TechniqueId, { transparent: string; opaque: string }>> = {
  'open-string': {
    transparent: './assets/generated/prototype-skill-ill-open-string-20261001-transparent.png',
    opaque: './assets/generated/prototype-skill-ill-open-string-20261001.png',
  },
}

/** 节点名 → 该技能的专属图示大图(详情弹窗顶部用;每个技能一张,画面演示对应手法)。
   20261001 原型批次 3D 黏土插画:-transparent 抠图版优先(融进分支色卡/弹窗渐变底),
   不透明奶白底原版为次级回退,20260910 水彩批次在并存期继续兜底。 */
export const NODE_ILLUSTRATION: Record<string, string> = {}
export const NODE_ILLUSTRATION_OPAQUE: Record<string, string> = {}
export const NODE_ILLUSTRATION_LEGACY: Record<string, string> = {}
for (const card of SKILL_CARDS) {
  for (const node of card.nodes) {
    if (node.ours) {
      NODE_OURS[node.name] = node.ours
      OURS_TO_NODE[node.ours] = node.name
    }
    const slug = NODE_SLUG[node.name]
    if (slug) {
      NODE_ILLUSTRATION[node.name] = `./assets/generated/prototype-skill-ill-${slug}-20261001-transparent.png`
      NODE_ILLUSTRATION_OPAQUE[node.name] = `./assets/generated/prototype-skill-ill-${slug}-20261001.png`
      NODE_ILLUSTRATION_LEGACY[node.name] = `./assets/generated/ill-skill-${slug}-20260910.webp`
    }
  }
}

/* ── 62 节点 → 教师布置任务「练习技巧」目录 ──
   与服务端 server/skills-catalog.mjs SKILL_TREE 同源(六卡 62 节点,id 取 NODE_SLUG);
   服务端以此目录校验任务的 techniqueId。两个「运指速度」节点同名共用 slug,
   拨弦系根节点在目录里加 -pluck 后缀保持 id 唯一(与服务端口径一致)。 */
export type SkillTreeOption = { id: string; name: string; card: string; cardTitle: string; trackable: boolean }

const SKILL_TREE_ID_OVERRIDES: Record<string, string> = { 'branch-pluck:运指速度': 'finger-speed-pluck' }

export const SKILL_TREE_OPTIONS: SkillTreeOption[] = SKILL_CARDS.flatMap((card) => card.nodes.map((node) => ({
  id: SKILL_TREE_ID_OVERRIDES[`${card.id}:${node.name}`] ?? NODE_SLUG[node.name] ?? node.name,
  name: node.name,
  card: card.id,
  cardTitle: card.title,
  trackable: node.ours !== undefined,
})))
