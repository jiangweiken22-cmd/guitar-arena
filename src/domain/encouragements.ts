/**
 * 加点彩蛋:主角加点成功后有概率弹出小伙伴的一句话鼓励。
 * 说话人跟随账号故事主线(accounts.STORY_PACKS):ken 的一一女王大冒险是
 * 小云云/彩虹小猫/乱糟糟/幻影小猫;其它学员是自己故事里的主角与伙伴。
 * 文案即成品台词,随机仅在"是否触发/谁说/说哪句"上做文章,不虚构任何状态。
 */

export type EggSpeaker = {
  name: string
  asset: string
  lines: string[]
}

const avatarAsset = (id: string) => `./assets/generated/avatar-${id}-20260907.webp`

const RAINBOW_KITTY: EggSpeaker = {
  name: '彩虹小猫',
  asset: avatarAsset('rainbow-kitty'),
  lines: [
    '喵～这一格加得漂亮，彩虹桥刚才都为你闪了一下！',
    '我竖起耳朵听出来了，你每天都在变厉害一点点哦。',
    '喵！这格属性收好，明天练琴我给你加油打气！',
    '你看你看，努力真的会发光——就像我的彩虹尾巴！',
    '再加一格，离下一座彩虹桥就更近啦，喵～',
  ],
}

const PHANTOM_KITTY: EggSpeaker = {
  name: '幻影小猫',
  asset: avatarAsset('phantom-kitty'),
  lines: [
    '哼，这格加得还算有眼光。继续保持。',
    '别声张——我穿墙过来看了一眼，进步是真的。',
    '本喵很少夸人……这一格，确实加对了地方。',
    '嗯，被我盯上的潜力股，从来不出错。',
    '一步一步来。高手都是这么练出来的，哼。',
  ],
}

const LITTLE_CLOUD: EggSpeaker = {
  name: '小云云',
  asset: avatarAsset('little-cloud'),
  lines: [
    '小云云看到了哦……你今天也认真练习了呢。',
    '那、那个……我觉得你真的超努力的！',
    '软绵绵地为你鼓掌……这一格，好棒。',
    '你练琴的时候，云朵都会停下来听哦。',
    '慢慢来，小云云陪你，一格一格长大。',
  ],
}

const MESSY_CLOUD: EggSpeaker = {
  name: '乱糟糟',
  asset: avatarAsset('messy-cloud'),
  lines: [
    '轰隆隆——听见没？那是你变强的声音！',
    '嘿嘿，这格我也想要！……算了算了，让给你啦！',
    '哇哦！我刚充完电都没你这么闪亮！',
    '捣蛋鬼认证：这波加点，满分操作！',
    '加油加油！练完琴我带你去云上滑滑梯！',
  ],
}

const ALIEN: EggSpeaker = {
  name: '外星访客',
  asset: avatarAsset('alien'),
  lines: [
    '地球的努力电波已接收——信号满格！',
    '在柯伊伯带都能测到你的进步能量！',
    '这格属性，在我们星球叫"闪闪发光素"！',
    '哔哔——扫描完成：你又变强了一点点。',
  ],
}

const DRAGON: EggSpeaker = {
  name: '星光幼龙',
  asset: avatarAsset('dragon'),
  lines: [
    '嗷呜～我哼首歌给你伴奏，继续加！',
    '鳞片上的星星刚才亮了亮——是为你哦。',
    '嗷嗷！（翻译：这一格加得漂亮！）',
    '等我长大，要听你弹完整首曲子！',
  ],
}

const FOX: EggSpeaker = {
  name: '星尾小狐狸',
  asset: avatarAsset('fox'),
  lines: [
    '尾巴尖的星尘跳了一下——是你在进步！',
    '机灵如你，这格加得正是时候。',
    '森林里都传开啦：有个小家伙越练越好！',
    '嘘——我把你的进步藏进星星里了。',
  ],
}

/* ── 默认六角色(20260917 立绘批次):server/characters.mjs DEFAULT_CHARACTER_TEMPLATES
   的前端按名取图兜底;角色尚未有已批准生成素材时,小队/伙伴位展示这套官方立绘。 ── */
const TRANSPARENT_DEFAULT_IDS = new Set(['pangda', 'momo', 'lili', 'aju', 'ameng', 'qiqi'])
const defaultSixAsset = (id: string) => TRANSPARENT_DEFAULT_IDS.has(id)
  ? `./assets/generated/avatar-default-${id}-20260918-transparent-1024.webp`
  : `./assets/generated/avatar-default-${id}-20260917.png`

/** 默认六角色的稳定素材目录。展示层必须按 templateId 取图，不能按可编辑名称猜图。 */
export const DEFAULT_CHARACTER_ASSETS = Object.freeze({
  pangda: defaultSixAsset('pangda'),
  momo: defaultSixAsset('momo'),
  lili: defaultSixAsset('lili'),
  aju: defaultSixAsset('aju'),
  ameng: defaultSixAsset('ameng'),
  qiqi: defaultSixAsset('qiqi'),
} as const)

/** 没有已批准素材、且没有官方模板可对应时的中性占位，不借用另一位角色的立绘。 */
export const NEUTRAL_CHARACTER_ASSET = './assets/generated/character-placeholder-20260918.svg'

export function builtinSpeakerAssetByTemplateId(templateId: string | undefined): string | null {
  if (!templateId) return null
  return DEFAULT_CHARACTER_ASSETS[templateId as keyof typeof DEFAULT_CHARACTER_ASSETS] ?? null
}

/**
 * Resolve artwork for a server character without allowing an editable custom
 * name to impersonate a built-in role. Legacy records are the only records
 * allowed to use the historical name lookup (their template ids predate the
 * default-six catalog).
 */
export function builtinCharacterAsset(character: { templateId?: string; source?: string; name?: string }): string | null {
  /* Private Queen art is identity-bound.  A custom character may reuse the
     display name, but must never inherit the legacy character's artwork. */
  if (character.source === 'legacy' && (character.templateId === 'yiyi-queen' || character.name === '一一女王')) {
    return avatarAsset('yiyi-queen')
  }
  return builtinSpeakerAssetByTemplateId(character.templateId)
    ?? (character.source === 'legacy' ? builtinSpeakerAssetByName(character.name ?? '') : null)
}

const PANGDA: EggSpeaker = {
  name: '胖哒',
  asset: defaultSixAsset('pangda'),
  lines: [
    '这一格加得稳稳的,就像你按准的每一个和弦!',
    '胖哒为你鼓掌——每天进步一点点,就是最厉害的魔法。',
    '收好这格属性,明天练琴我陪你一起加油!',
  ],
}

const MOMO: EggSpeaker = {
  name: '墨墨',
  asset: defaultSixAsset('momo'),
  lines: [
    '哼,这格加得还算有品位。继续保持。',
    '别骄傲——但这次的进步,本主音认可了。',
    '摇滚精神就是每天上台。你今天就来了,不错。',
  ],
}

const LILI: EggSpeaker = {
  name: '栗栗',
  asset: defaultSixAsset('lili'),
  lines: [
    '好球——不对,好加点!这一格加得太漂亮了!',
    '教练看在眼里:你的努力一分都没有白费!',
    '握紧拳头再出发,下一个技巧等你攻克!',
  ],
}

const AJU: EggSpeaker = {
  name: '阿橘',
  asset: defaultSixAsset('aju'),
  lines: [
    '早安打卡员报到!你今天也闪亮亮地练完啦!',
    '尾巴都开心得翘起来了——这格加得正是时候!',
    '明天这个时候,阿橘还来提醒你练琴哦!',
  ],
}

const AMENG: EggSpeaker = {
  name: '阿蒙',
  asset: defaultSixAsset('ameng'),
  lines: [
    '嗯——让我想想,这一格加得很有道理嘛!',
    '好奇提问:明天你准备挑战哪个技巧呀?',
    '同桌为你记上一笔:今天也认真学习了!',
  ],
}

const QIQI: EggSpeaker = {
  name: '奇奇',
  asset: defaultSixAsset('qiqi'),
  lines: [
    '嘿嘿,这格属性我偷偷帮你擦亮了——骗你的,是你自己练出来的!',
    '捣蛋鬼认证:这波加点,满分操作!',
    '嘘——我在宝箱里又藏了个小惊喜,快去练琴解锁!',
  ],
}

const DINO: EggSpeaker = {
  name: '小恐龙',
  asset: avatarAsset('dino'),
  lines: [
    '吼！（翻译：这格加得漂亮！）',
    '吼吼！（翻译：明天也要一起练琴！）',
    '你的琴声，是我听过最好听的摇篮曲。',
    '背上的星星花纹，为你亮了一颗！',
  ],
}

const ICE_PRINCESS: EggSpeaker = {
  name: '冰雪公主',
  asset: avatarAsset('ice-princess'),
  lines: [
    '你的坚持，像冰凌花一样，慢慢开了。',
    '冰雪都会记住认真练习的人，加油。',
    '这一格，比冰晶还要闪亮。',
    '艾莎姐姐说过：魔法都是练出来的。',
  ],
}

const FROST_SPRITE: EggSpeaker = {
  name: '小冰冰',
  asset: avatarAsset('frost-sprite'),
  lines: [
    '地球人的练习好厉害……我也想学！',
    '冰冰凉凉的鼓励送给你：继续加油！',
    '从柯伊伯带来的掌声，请查收！',
    '哇！这一格比我的冰晶还透亮！',
  ],
}

/** 各故事包的彩蛋说话人池(与 accounts.STORY_PACKS 一一对应)。
   池内顺序即引导角色位:[0]=热情鼓励 [1]=智慧点评 [2]=温柔提醒 [3]=搞笑担当;
   成员不足时按位循环取模。ken 的一一女王大冒险四伙伴只服务 ken 的账号。 */
export const PACK_SPEAKERS: Record<string, EggSpeaker[]> = {
  'magic-queen': [RAINBOW_KITTY, PHANTOM_KITTY, LITTLE_CLOUD, MESSY_CLOUD],
  'space-voyage': [ALIEN, DRAGON],
  'cloud-kingdom': [LITTLE_CLOUD, MESSY_CLOUD],
  'storm-hero': [MESSY_CLOUD, PHANTOM_KITTY],
  'forest-friends': [FOX, DINO],
  'ice-magic': [ICE_PRINCESS, FROST_SPRITE],
  /* 默认六角色世界:按名取图兜底池(rollEncouragement 不使用该 id,行为不变) */
  'default-six': [PANGDA, MOMO, LILI, AJU, AMENG, QIQI],
}

/* 各账号人物只出现在自己账户:兜底也用非 ken 的通用伙伴(森林组合),绝不借用别人故事里的角色 */
const FALLBACK_SPEAKERS: EggSpeaker[] = [FOX, DINO]

/* ken 的主角本人(一一女王):不进任何彩蛋说话人轮换池,仅提供按名取图——
   服务端 legacy 花名册(characters.mjs LEGACY_CHARACTER_TEMPLATES)的女王行没有素材引用,
   角色管理/陪练小队/展示台通过这里拿到她的既有立绘,名图一致。 */
const LOOKUP_ONLY_SPEAKERS: EggSpeaker[] = [
  { name: '一一女王', asset: avatarAsset('yiyi-queen'), lines: [] },
]

/** 内置伙伴插画:按角色原名在所有故事包说话人池里找对应位图(彩虹小猫→彩虹小猫图等)。
   用于陪练小队等「素材未确认前保留原角色形象」的兜底;查不到返回 null,调用方再用通用兜底。 */
export function builtinSpeakerAssetByName(name: string): string | null {
  const lookup = LOOKUP_ONLY_SPEAKERS.find((speaker) => speaker.name === name)
  if (lookup) return lookup.asset
  for (const pool of Object.values(PACK_SPEAKERS)) {
    const hit = pool.find((speaker) => speaker.name === name)
    if (hit) return hit.asset
  }
  return null
}

export type EggEvent = { speakerName: string; speakerAsset: string; line: string }

/** 引导角色(页面语义位)→ 该账号故事包里的对应人物。 */
export type GuideRole = 'encourage' | 'coach' | 'gentle' | 'funny'

const ROLE_INDEX: Record<GuideRole, number> = { encourage: 0, coach: 1, gentle: 2, funny: 3 }

export function resolveGuideSpeaker(storyPackId: string | undefined, role: GuideRole): EggSpeaker {
  const pool = (storyPackId ? PACK_SPEAKERS[storyPackId] : undefined) ?? FALLBACK_SPEAKERS
  return pool[ROLE_INDEX[role] % pool.length]
}

/** 还没有选择个人故事包的普通账号使用默认六角色；Ken 的专属故事由调用方显式传入。 */
export function defaultGuidePackId(storyPackId: string | undefined): string {
  return storyPackId ?? 'default-six'
}

/** Ken 的旧故事角色属于私人素材；普通账号的旧故事包一律回默认六角色。 */
export function authorizedGuidePackId(username: string | null | undefined, storyPackId: string | undefined): string {
  return username !== 'ken' ? 'default-six' : defaultGuidePackId(storyPackId)
}

/** 加点成功后调用:probability 概率触发一个小伙伴的一句话;未触发返回 null。 */
export function rollEncouragement(storyPackId: string, probability = 0.35): EggEvent | null {
  if (Math.random() >= probability) return null
  const pool = PACK_SPEAKERS[storyPackId] ?? FALLBACK_SPEAKERS
  const speaker = pool[Math.floor(Math.random() * pool.length)]
  const line = speaker.lines[Math.floor(Math.random() * speaker.lines.length)]
  return { speakerName: speaker.name, speakerAsset: speaker.asset, line }
}
