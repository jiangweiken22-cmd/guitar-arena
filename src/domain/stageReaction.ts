/**
 * 展示台动作彩蛋(规格 7.1–7.3)。
 * - 12 个动作反应,事件触发:购买/装备/换装/换舞台/每日宝箱/合成/连续练习里程碑/练习进度(新增);
 * - 连续两次不出现同一反应,每次从剩余池随机;同一变体的台词也从多条池中随机,尽量不重复上一条;
 * - 动画 1800–3000ms,完成后回静态图;台词 8–20 字,带主角/配角/道具名;
 * - 每个变体 3–5 条常设台词,其中至少一条是彩蛋梗(口头禅/隐藏梗);
 *   12 动作 × 多台词 + 练习页 12 张进度事件卡,组合出 50+ 种可见彩蛋;
 * - reduced-motion 降级由渲染层负责(只显示静态表情与台词,不播放位移动画)。
 */

import { AVATAR_REACTION_VARIANTS } from './assets'

export type StageReactionTrigger =
  | 'purchase'
  | 'equip'
  | 'change-avatar'
  | 'change-stage'
  | 'daily-chest'
  | 'craft'
  | 'streak-milestone'
  /** 练习计时进行中,按今日进度节点随机触发(练习页冒险区反应卡)。 */
  | 'practice-progress'

export type StageReaction = {
  id: string
  generatedAssetId: string
  line: string
  /** Presentation metadata for known practice templates; line remains backward-compatible. */
  copy?: { key: string; values: { p: string; c: string }; defaultProtagonist: boolean; defaultCompanion: boolean }
  relatedItemId?: string
  durationMs: number
  animationClass: string
}

export type StageReactionContext = {
  protagonistName: string
  companionName?: string
  itemName?: string
  relatedItemId?: string
}

/** 单条台词;egg=true 为彩蛋梗(主角口头禅/隐藏梗),渲染与统计都认这个标记。 */
type ReactionLine = { text: string; egg?: boolean }

type ReactionDef = {
  variant: (typeof AVATAR_REACTION_VARIANTS)[number]
  animationClass: string
  /** 触发专属台词;{p}=主角名 {c}=配角名 {i}=道具名;缺省走 default 池。 */
  lines: Partial<Record<StageReactionTrigger, ReactionLine[]>> & { default: ReactionLine[] }
}

/* 台词须 8–20 字(代入 1–5 字主角名/1–6 字配角名/1–7 字道具名后),测试会全量穷举校验。 */
const REACTION_POOL: ReactionDef[] = [
  { variant: 'blink', animationClass: 'stage-react-blink', lines: {
    default: [
      { text: '{p}眨眨眼睛：被我发现了嘛！' },
      { text: '{p}眨眨眼：谱子越看越清楚！' },
      { text: '{p}眯眼一笑：今天状态满分！' },
      { text: '{p}眨眨眼：F和弦快被我拿下啦！', egg: true },
    ],
    'change-stage': [
      { text: '{p}眨眨眼：新舞台好漂亮！' },
      { text: '{p}眨眨眼：这里灯光刚刚好！' },
    ],
    'practice-progress': [
      { text: '{p}眨眨眼：这一小节拿下啦！' },
      { text: '{p}眯眼笑：进度条在偷偷长大。' },
    ],
  } },
  { variant: 'wave', animationClass: 'stage-react-wave', lines: {
    default: [
      { text: '{p}挥挥手：今天也要加油呀！' },
      { text: '{p}招招手：一起练到会为止！' },
      { text: '{p}挥手说：新朋友你好呀！' },
      { text: '{p}挥挥手：下一个十级就是你！', egg: true },
    ],
    'change-avatar': [
      { text: '{p}挥挥手：新造型登场咯！' },
      { text: '{p}挥手：今天的我不一样！' },
    ],
    'practice-progress': [
      { text: '{p}挥挥手：新发现就在前面！' },
      { text: '{p}招手说：下一站马上就到！' },
    ],
  } },
  { variant: 'spin', animationClass: 'stage-react-pop', lines: {
    /* 2026-10-03 用户反馈「人物不要有奇怪的旋转动画」:spin 变体保留(旧反应素材引用),
       但动画从转圈改为温和弹跳(stage-react-pop),台词同步去旋转 */
    default: [
      { text: '{p}开心蹦了一下，快乐满分！' },
      { text: '{p}笑眯眯：快乐根本停不下来！' },
      { text: '{p}点点头：把烦恼都甩掉啦！' },
      { text: '{p}小声说：节奏感就是这么来的！', egg: true },
    ],
    equip: [
      { text: '{p}点头：{i}好看！' },
      { text: '{p}眼一亮：{i}亮相！' },
    ],
    'daily-chest': [{ text: '{p}开心地喊：宝箱是我的啦！' }],
    'practice-progress': [
      { text: '{p}点点头：庆祝又过一关！' },
      { text: '{p}笑眯眯：进度跟着涨起来！' },
    ],
  } },
  { variant: 'jump', animationClass: 'stage-react-jump', lines: {
    default: [
      { text: '{p}原地蹦了三下高！' },
      { text: '{p}跳高高：离舞台又近一点！' },
      { text: '{p}蹦一下：活力全部充满啦！' },
      { text: '{p}跳起来：这一拍我踩稳啦！', egg: true },
    ],
    purchase: [
      { text: '{p}跳起来：{i}到手！' },
      { text: '{p}蹦起来：{i}真香！' },
    ],
    'streak-milestone': [{ text: '{p}蹦起来：连胜纪录又涨啦！' }],
    'practice-progress': [
      { text: '{p}蹦起来：又解锁一个发现！' },
      { text: '{p}跳一下：离宝箱更近一步！' },
    ],
  } },
  { variant: 'hands-on-hips', animationClass: 'stage-react-hips', lines: {
    default: [
      { text: '{p}叉腰一站：我准备好啦！' },
      { text: '{p}叉腰说：今天也要稳稳练！' },
      { text: '{p}站得笔直：气场两米八！' },
      { text: '{p}叉腰宣布：爬格子是热身运动！', egg: true },
    ],
    equip: [{ text: '{p}叉腰：{i}正合适！' }],
    'practice-progress': [
      { text: '{p}叉腰站定：这一关交给我！' },
      { text: '{p}站稳稳：节奏一点不飘！' },
    ],
  } },
  { variant: 'heart-hands', animationClass: 'stage-react-heart', lines: {
    default: [
      { text: '{p}比个大爱心送给你！' },
      { text: '{p}比心：谢谢你的认真陪伴！' },
      { text: '{p}比心：热爱要大声说出来！' },
      { text: '{p}比心：把这首歌送给妈妈！', egg: true },
    ],
    purchase: [
      { text: '{p}比心：最爱{i}！' },
      { text: '{p}比心：{i}好可爱！' },
    ],
    'practice-progress': [
      { text: '{p}比心：练到这里真了不起！' },
      { text: '{p}比心：给坚持的自己鼓掌！' },
    ],
  } },
  { variant: 'surprised', animationClass: 'stage-react-surprised', lines: {
    default: [
      { text: '{p}睁大眼睛：哇，真的吗！' },
      { text: '{p}瞪圆眼睛：居然这么简单！' },
      { text: '{p}哇出声：这也太好听了！' },
      { text: '{p}惊呼：这根弦刚刚是不是响了！', egg: true },
    ],
    'daily-chest': [
      { text: '{p}惊呼：宝箱里闪着光呢！' },
      { text: '{p}哇：今天的宝箱好大方！' },
    ],
    craft: [{ text: '{p}惊呼：{i}合成了！' }],
    'practice-progress': [
      { text: '{p}惊呼：不知不觉练这么久！' },
      { text: '{p}睁大眼：进度条会自己跑！' },
    ],
  } },
  { variant: 'shy', animationClass: 'stage-react-shy', lines: {
    default: [
      { text: '{p}害羞地捂住笑脸。' },
      { text: '{p}脸红红：被夸得不好意思。' },
      { text: '{p}低下头：嘴角却翘起来啦。' },
      { text: '{p}害羞：其实偷偷练了好多遍。', egg: true },
    ],
    'change-avatar': [{ text: '{p}害羞：这样好看吗？' }],
    'practice-progress': [
      { text: '{p}害羞：被进度条夸脸红啦。' },
      { text: '{p}抿嘴笑：悄悄又进步一点。' },
    ],
  } },
  { variant: 'proud', animationClass: 'stage-react-proud', lines: {
    default: [
      { text: '{p}得意地扬起了下巴。' },
      { text: '{p}挺挺胸：稳得很！' },
      { text: '{p}叉腰点头：进步看得见！' },
      { text: '{p}得意：节拍器都夸我稳！', egg: true },
    ],
    'streak-milestone': [{ text: '{p}得意：坚持就是厉害！' }],
    craft: [
      { text: '{p}得意：{i}完成啦！' },
      { text: '{p}得意：{i}做好了！' },
    ],
    'practice-progress': [
      { text: '{p}得意：这一段弹得漂亮！' },
      { text: '{p}扬起头：里程碑踩在脚下！' },
    ],
  } },
  { variant: 'play-guitar', animationClass: 'stage-react-guitar', lines: {
    default: [
      { text: '{p}抱起吉他轻轻哼唱。' },
      { text: '{p}弹着琴：世界都安静啦。' },
      { text: '{p}拨动琴弦：心情跟着亮起来。' },
      { text: '{p}边弹边唱：啦啦啦跑调也算数！', egg: true },
    ],
    'streak-milestone': [{ text: '{p}弹了一小段庆祝曲！' }],
    'daily-chest': [{ text: '{p}边弹边唱：开箱歌！' }],
    'practice-progress': [
      { text: '{p}弹一段：给冒险配个背景乐。' },
      { text: '{p}哼着歌：琴声陪我往前走。' },
    ],
  } },
  { variant: 'high-five', animationClass: 'stage-react-highfive', lines: {
    default: [
      { text: '{p}和{c}击了个掌！' },
      { text: '{p}和{c}击掌：配合满分！' },
      { text: '{p}举起手：{c}快来击掌！' },
      { text: '{p}和{c}击掌：小队出击！', egg: true },
    ],
    'streak-milestone': [{ text: '{p}和{c}击掌庆祝连胜！' }],
    'practice-progress': [
      { text: '{p}和{c}击掌：又过一关！' },
      { text: '{p}和{c}击掌庆祝这一站！' },
    ],
  } },
  { variant: 'look-at-item', animationClass: 'stage-react-look', lines: {
    default: [
      { text: '{p}好奇地看向新宝贝。' },
      { text: '{p}歪着头：这是什么好东西？' },
      { text: '{p}凑近看：新发现别跑！' },
      { text: '{p}盯住{i}，好喜欢！', egg: true },
    ],
    purchase: [{ text: '{p}盯着{i}看了又看。' }],
    equip: [{ text: '{p}看看{i}，点点头。' }],
    'practice-progress': [
      { text: '{p}指着前面：新线索出现啦！' },
      { text: '{p}低头看：脚边藏着小惊喜。' },
    ],
  } },
]

const DURATION_MIN_MS = 1800
const DURATION_SPAN_MS = 1200

function fillLine(template: string, context: StageReactionContext): string {
  return template
    .replaceAll('{p}', context.protagonistName || '主角')
    .replaceAll('{c}', context.companionName || '小伙伴')
    .replaceAll('{i}', context.itemName || '新道具')
}

/**
 * 抽一个反应(规格 7.3):排除上一次的反应 id,从剩余池随机;
 * 台词按触发事件取专属文案池,缺省取 default 池;同池内尽量不重复上一条台词;
 * 时长 1800–3000ms。
 */
export function pickStageReaction(
  trigger: StageReactionTrigger,
  context: StageReactionContext,
  excludeReactionId?: string,
  random: () => number = Math.random,
  excludeLine?: string,
): StageReaction {
  const pool = REACTION_POOL.filter((entry) => `reaction-${entry.variant}` !== excludeReactionId)
  const entry = pool[Math.floor(random() * pool.length)] ?? REACTION_POOL[0]
  const sourceLines = entry.lines[trigger] ?? entry.lines.default
  const linePool = sourceLines.map((line, index) => ({ text: fillLine(line.text, context), index }))
  const freshLines = linePool.filter((line) => line.text !== excludeLine)
  const candidates = freshLines.length > 0 ? freshLines : linePool
  const selected = candidates[Math.floor(random() * candidates.length)] ?? candidates[0]
  const line = selected?.text ?? ''
  return {
    id: `reaction-${entry.variant}`,
    generatedAssetId: '',
    line,
    ...(trigger === 'practice-progress' && entry.lines['practice-progress'] && selected ? {
      copy: { key: `reactions.${entry.variant}.${selected.index}`, values: { p: context.protagonistName, c: context.companionName ?? '' }, defaultProtagonist: !context.protagonistName, defaultCompanion: !context.companionName },
    } : {}),
    relatedItemId: context.relatedItemId,
    durationMs: DURATION_MIN_MS + Math.floor(random() * DURATION_SPAN_MS),
    animationClass: entry.animationClass,
  }
}

/** 反应池完整性(测试与渲染层共用):12 个动作、变体与生成计划一致。 */
export const STAGE_REACTION_COUNT = REACTION_POOL.length
export const STAGE_REACTION_VARIANTS = REACTION_POOL.map((entry) => entry.variant)

/** 全部触发池的台词总条数(含彩蛋梗),彩蛋丰富度按「12 动作 × 多台词」呈现。 */
export const STAGE_REACTION_LINE_COUNT = REACTION_POOL
  .reduce((total, entry) => total + Object.values(entry.lines)
    .reduce((sum, lines) => sum + lines.length, 0), 0)

/** 彩蛋梗台词条数(每个变体的常设池至少一条)。 */
export const STAGE_REACTION_EASTER_EGG_COUNT = REACTION_POOL
  .reduce((total, entry) => total + Object.values(entry.lines)
    .reduce((sum, lines) => sum + lines.filter((line) => line.egg).length, 0), 0)

/** 每个变体的常设彩蛋梗台词条数(规格:每变体 ≥1)。 */
export const STAGE_REACTION_EASTER_EGG_BY_VARIANT: Readonly<Record<string, number>> = Object.freeze(
  Object.fromEntries(REACTION_POOL.map((entry) => [
    entry.variant,
    entry.lines.default.filter((line) => line.egg).length,
  ])),
)

/** 指定变体在某触发下的候选台词池(测试/调试用;已代入上下文)。 */
export function stageReactionLinePool(trigger: StageReactionTrigger, context: StageReactionContext): string[] {
  return REACTION_POOL.flatMap((entry) => (entry.lines[trigger] ?? entry.lines.default)
    .map((line) => fillLine(line.text, context)))
}

/*
 * 官方默认角色动作素材(avatar-reaction 透明 webp 1024,生成管线见
 * scripts/wave1-queue-p1-reaction-*.json + scripts/cutout_uniform_bg.py,
 * 发布白名单见 scripts/make-release.mjs)。
 * 只登记真实存在于 public/assets/generated 的文件;未登记的变体由渲染层
 * 诚实回退到角色静态立绘+台词,绝不伪造动作图。
 */
const OFFICIAL_REACTION_ASSET_ROOT = './assets/generated'
const OFFICIAL_REACTION_CHARACTERS = ['pangda', 'momo', 'lili', 'aju', 'ameng', 'qiqi'] as const
const OFFICIAL_REACTION_ASSETS: Readonly<Record<string, readonly (typeof AVATAR_REACTION_VARIANTS)[number][]>> =
  Object.fromEntries(OFFICIAL_REACTION_CHARACTERS.map((id) => [id, [...AVATAR_REACTION_VARIANTS]]))

/** 官方默认角色清单(与 DEFAULT_CHARACTER_ASSETS 的六角色一致),测试逐文件核对存在性。 */
export const OFFICIAL_REACTION_CHARACTER_IDS = OFFICIAL_REACTION_CHARACTERS

export function officialReactionAssetUrl(templateId: string | undefined, variant: string): string | null {
  if (!templateId) return null
  const variants = OFFICIAL_REACTION_ASSETS[templateId]
  if (!variants?.includes(variant as (typeof AVATAR_REACTION_VARIANTS)[number])) return null
  return `${OFFICIAL_REACTION_ASSET_ROOT}/avatar-reaction-${templateId}-${variant}-20261002.webp`
}
