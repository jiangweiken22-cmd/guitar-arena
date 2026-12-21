/**
 * 个性化世界档案(PersonalWorldProfile)。
 * 每个学员账号在第四步引导「创建角色」后得到一份属于自己的世界档案:
 * 主角、配角、世界主题与生成状态都从这里读取,不再依赖静态故事包做账号限制。
 * 静态故事包(STORY_PACKS)只作为素材生成完成前的通用 fallback 视觉。
 */

export type WorldStyle =
  | 'storybook'
  | 'space'
  | 'forest'
  | 'ocean'
  | 'ice'
  | 'castle'
  | 'custom'

export type CharacterBrief = {
  id: string
  name: string
  role: 'protagonist' | 'companion'
  personality: string
  appearance: string
  colorPreference: string
  favoriteElements: string[]
}

export type WorldBrief = {
  theme: string
  style: WorldStyle
  primaryColor: string
  secondaryColor: string
  favoriteElements: string[]
  customPrompt?: string
}

export type PersonalWorldProfile = {
  userId: string
  worldId: string
  generationVersion: string
  identitySeed: string
  visualStyle: string
  protagonist: CharacterBrief
  companions: CharacterBrief[]
  world: WorldBrief
  promptHash: string
  status: 'draft' | 'generating' | 'ready' | 'needs-retry'
  createdAt: string
  updatedAt: string
}

/* ── 引导第二步「选择世界」的推荐主题。fallbackAvatarId / fallbackStageId 只是
   素材生成完成前的通用兜底形象;fallbackPackId 决定引导小伙伴(说话人池),
   只映射到不含其他账号专属角色的通用池。 ── */
export type WorldTheme = {
  id: string
  name: string
  style: WorldStyle
  primaryColor: string
  secondaryColor: string
  elements: string[]
  /** 确认页与侧栏场景；新主题使用空舞台，不含预览插画里的固定角色。 */
  sceneAsset: string
  /** 手机竖屏构图场景；无则退回 sceneAsset 横图。 */
  sceneAssetMobile?: string
  /** 引导第二步专用横幅预览，可以包含示意角色，不得用作叠层舞台底图。 */
  thumbnailAsset?: string
  fallbackAvatarId: string
  fallbackAvatarName: string
  fallbackAvatarAsset: string
  fallbackStageId: string
  fallbackPackId: string
}

const stageAsset = (id: string) => {
  const accountCover: Record<string, string> = {
    /* 20261001 新版(消除天空拼接缝),与 avatar.ts STAGE_BACKGROUNDS 保持一致 */
    'crystal-castle': './assets/generated/account-cover-crystal-castle-20261001.png',
    starship: './assets/generated/account-cover-starship-20260928-v1.jpg',
    'cloud-kingdom': './assets/generated/account-cover-cloud-kingdom-20260928-v1.jpg',
    'storm-castle': './assets/generated/account-cover-storm-castle-20260928-v1.jpg',
    'starlight-forest': './assets/generated/account-cover-starlight-forest-20260928-v1.jpg',
    'ice-kingdom': './assets/generated/account-cover-ice-kingdom-20260928-v1.jpg',
  }
  return accountCover[id] ?? `./assets/generated/stage-${id}-20260907.jpg`
}
const avatarAsset = (id: string) => `./assets/generated/avatar-${id}-20260907.webp`
/* 20260917 默认场景批次(16:9 桌面 / 9:16 手机独立构图) */
const sceneAsset = (id: string) => `./assets/generated/scene-${id}-desktop-20260917.png`
const sceneAssetMobile = (id: string) => `./assets/generated/scene-${id}-mobile-20260917.png`

export const WORLD_THEMES: WorldTheme[] = [
  {
    id: 'starlight-forest', name: '星光森林', style: 'forest',
    primaryColor: '#5d8a4f', secondaryColor: '#ffd166', elements: ['星星', '萤火虫', '树木', '音乐'],
    sceneAsset: stageAsset('starlight-forest'), sceneAssetMobile: sceneAssetMobile('forest'),
    fallbackAvatarId: 'fox', fallbackAvatarName: '星尾小狐狸', fallbackAvatarAsset: avatarAsset('fox'),
    fallbackStageId: 'stage-starlight-forest', fallbackPackId: 'forest-friends',
  },
  {
    id: 'crystal-castle', name: '水晶城堡', style: 'castle',
    primaryColor: '#7d6bc4', secondaryColor: '#9be7ff', elements: ['水晶', '星光', '城堡', '魔法'],
    sceneAsset: stageAsset('crystal-castle'),
    /* 20261001 原型批次手机竖屏城堡(与 avatar.ts stage-crystal-castle.mobileAsset 同图,双端一致) */
    sceneAssetMobile: './assets/generated/account-cover-crystal-castle-mobile-20261001.png',
    fallbackAvatarId: 'pangda', fallbackAvatarName: '胖哒', fallbackAvatarAsset: './assets/generated/avatar-default-pangda-20260918-transparent-1024.webp',
    fallbackStageId: 'stage-crystal-castle', fallbackPackId: 'ice-magic',
  },
  {
    id: 'cloud-kingdom', name: '云朵王国', style: 'storybook',
    primaryColor: '#8ecae6', secondaryColor: '#fff3d6', elements: ['云朵', '彩虹', '微风', '滑梯'],
    sceneAsset: stageAsset('cloud-kingdom'), sceneAssetMobile: sceneAssetMobile('clouds'),
    fallbackAvatarId: 'dino', fallbackAvatarName: '小恐龙', fallbackAvatarAsset: avatarAsset('dino'),
    fallbackStageId: 'stage-cloud-kingdom', fallbackPackId: 'forest-friends',
  },
  {
    id: 'space-voyage', name: '星际旅行', style: 'space',
    primaryColor: '#3d5a99', secondaryColor: '#ffd166', elements: ['星球', '飞船', '银河', '流星'],
    sceneAsset: stageAsset('starship'), sceneAssetMobile: sceneAssetMobile('space'),
    fallbackAvatarId: 'alien', fallbackAvatarName: '外星访客', fallbackAvatarAsset: avatarAsset('alien'),
    fallbackStageId: 'stage-starship', fallbackPackId: 'space-voyage',
  },
  {
    id: 'ice-school', name: '冰雪学园', style: 'ice',
    primaryColor: '#6fa8dc', secondaryColor: '#e8f6ff', elements: ['雪花', '冰晶', '极光', '雪人'],
    sceneAsset: stageAsset('ice-kingdom'),
    /* 20260918 手机竖屏构图(banana-2 水彩,9:16) */
    sceneAssetMobile: './assets/generated/scene-ice-academy-mobile-20260918.jpg',
    fallbackAvatarId: 'ice-princess', fallbackAvatarName: '冰雪公主', fallbackAvatarAsset: avatarAsset('ice-princess'),
    fallbackStageId: 'stage-ice-kingdom', fallbackPackId: 'ice-magic',
  },
  {
    id: 'ocean-dream', name: '海洋幻想', style: 'ocean',
    primaryColor: '#2a6f97', secondaryColor: '#a9e5dd', elements: ['海浪', '贝壳', '珊瑚', '鲸鱼'],
    sceneAsset: sceneAsset('island'), sceneAssetMobile: sceneAssetMobile('island'),
    fallbackAvatarId: 'unicorn', fallbackAvatarName: '天马独角兽', fallbackAvatarAsset: avatarAsset('unicorn'),
    fallbackStageId: 'stage-rainbow-bridge', fallbackPackId: 'forest-friends',
  },
  {
    id: 'light-guardian', name: '光之守护者', style: 'storybook',
    primaryColor: '#f6c453', secondaryColor: '#6bd6d0', elements: ['光芒', '护盾', '星纹', '音乐'],
    sceneAsset: './assets/generated/guitar-stage-light-guardian-desktop-20260929.webp',
    sceneAssetMobile: './assets/generated/guitar-stage-light-guardian-mobile-20260929.webp',
    thumbnailAsset: './assets/generated/guitar-theme-light-guardian-desktop.webp',
    fallbackAvatarId: 'fox', fallbackAvatarName: '星尾小狐狸', fallbackAvatarAsset: avatarAsset('fox'),
    fallbackStageId: 'scene-light-guardian', fallbackPackId: 'forest-friends',
  },
  {
    id: 'rainbow-pony-fantasy', name: '彩虹小马幻想', style: 'storybook',
    primaryColor: '#ef7fb5', secondaryColor: '#76d8c8', elements: ['彩虹', '云朵', '花朵', '音乐'],
    sceneAsset: './assets/generated/guitar-stage-rainbow-pony-fantasy-desktop-20260929.webp',
    sceneAssetMobile: './assets/generated/guitar-stage-rainbow-pony-fantasy-mobile-20260929.webp',
    thumbnailAsset: './assets/generated/guitar-theme-rainbow-pony-fantasy-desktop.webp',
    fallbackAvatarId: 'unicorn', fallbackAvatarName: '天马独角兽', fallbackAvatarAsset: avatarAsset('unicorn'),
    fallbackStageId: 'scene-rainbow-pony-fantasy', fallbackPackId: 'forest-friends',
  },
  {
    id: 'brick-space-adventure', name: '积木星际冒险', style: 'space',
    primaryColor: '#d95c4a', secondaryColor: '#66b6e8', elements: ['积木', '星球', '飞船', '机械'],
    sceneAsset: './assets/generated/guitar-stage-blocks-space-adventure-desktop-20260929.webp',
    sceneAssetMobile: './assets/generated/guitar-stage-blocks-space-adventure-mobile-20260929.webp',
    thumbnailAsset: './assets/generated/guitar-theme-blocks-space-adventure-desktop.webp',
    fallbackAvatarId: 'alien', fallbackAvatarName: '外星访客', fallbackAvatarAsset: avatarAsset('alien'),
    fallbackStageId: 'scene-blocks-space-adventure', fallbackPackId: 'space-voyage',
  },
  {
    id: 'custom-world', name: '自定义世界', style: 'custom',
    primaryColor: '#8a6f4d', secondaryColor: '#ffd166', elements: ['梦想', '勇气', '朋友', '音乐'],
    sceneAsset: sceneAsset('musicroom'), sceneAssetMobile: sceneAssetMobile('musicroom'),
    fallbackAvatarId: 'fox', fallbackAvatarName: '星尾小狐狸', fallbackAvatarAsset: avatarAsset('fox'),
    fallbackStageId: 'stage-starlight-forest', fallbackPackId: 'forest-friends',
  },
]

export function getWorldTheme(id: string): WorldTheme {
  return WORLD_THEMES.find((theme) => theme.id === id) ?? WORLD_THEMES[0]
}

/* ── 引导表单常量(规格 3.2) ── */
export const AGE_GROUPS = ['4–6 岁', '7–9 岁', '10–12 岁', '13 岁以上'] as const
export const SKILL_STAGES = ['刚开始', '会弹简单旋律', '正在学习和弦', '已经可以完整弹奏歌曲'] as const
export const DAILY_GOAL_OPTIONS = [10, 20, 30] as const
export const PERSONALITY_OPTIONS = ['勇敢', '温柔', '调皮', '好奇', '安静'] as const
export const FAVORITE_ELEMENT_OPTIONS = ['星星', '猫咪', '彩虹', '花朵', '海洋', '音乐', '恐龙', '太空', '雪花', '云朵'] as const

/* ── 输入安全处理 ── */
/** 通用文本清洗:去 HTML/脚本字符、压缩空白、限长。 */
export function sanitizeText(input: string, maxLength: number): string {
  return input
    .replace(/<[^>]*>/g, '')
    .replace(/[<>`${}\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLength)
}

/** 品牌、明星与版权角色名:过滤复制指令,保留风格特征词。 */
const COPYRIGHT_PATTERNS = [
  /小马宝莉|彩虹小马|my\s*little\s*pony/giu,
  /冰雪奇缘|艾莎|安娜公主|frozen|elsa|anna/giu,
  /小黄人|minions?/giu,
  /哆啦\s*a\s*梦|机器猫|doraemon/giu,
  /迪士尼|disney/giu,
  /奥特曼|ultraman/giu,
  /皮卡丘|宝可梦|pokemon|pikachu/giu,
  /海绵宝宝|spongebob/giu,
  /熊出没|喜羊羊|灰太狼/giu,
  /斗罗大陆|叶罗丽/giu,
]

/** 自定义关键词:去 HTML、限 120 字、过滤版权角色名(保留其余风格描述)。 */
export function sanitizeCustomPrompt(input: string, maxLength = 120): string {
  let text = sanitizeText(input, maxLength * 2)
  for (const pattern of COPYRIGHT_PATTERNS) text = text.replace(pattern, '')
  return text.replace(/\s{2,}/g, ' ').replace(/[、,，\s]*$/, '').trim().slice(0, maxLength)
}

/** 稳定短哈希(djb2),用于 identitySeed 与 promptHash。 */
export function hashString(input: string): string {
  let hash = 5381
  for (let index = 0; index < input.length; index += 1) {
    hash = ((hash << 5) + hash + input.charCodeAt(index)) >>> 0
  }
  return hash.toString(36)
}

/* ── 世界档案构建 ── */
export type BuildWorldInput = {
  userId: string
  themeId: string
  themeName?: string
  primaryColor?: string
  secondaryColor?: string
  favoriteElements: string[]
  customPrompt?: string
  protagonistName: string
  protagonistPersonality: string
  protagonistAppearance?: string
  companions: Array<{ name: string; personality: string }>
  now?: string
}

export function buildPersonalWorldProfile(input: BuildWorldInput): PersonalWorldProfile {
  const theme = getWorldTheme(input.themeId)
  const now = input.now ?? new Date().toISOString()
  const themeName = (input.themeName ?? theme.name).trim() || theme.name
  const promptParts = [
    themeName,
    input.primaryColor ?? theme.primaryColor,
    input.secondaryColor ?? theme.secondaryColor,
    ...input.favoriteElements,
    input.customPrompt ?? '',
  ]
  const protagonist: CharacterBrief = {
    id: 'protagonist-1',
    name: input.protagonistName,
    role: 'protagonist',
    personality: input.protagonistPersonality,
    appearance: input.protagonistAppearance ?? '',
    colorPreference: input.primaryColor ?? theme.primaryColor,
    favoriteElements: input.favoriteElements,
  }
  const companions: CharacterBrief[] = input.companions.map((companion, index) => ({
    id: `companion-${index + 1}`,
    name: companion.name,
    role: 'companion',
    personality: companion.personality,
    appearance: '',
    colorPreference: input.secondaryColor ?? theme.secondaryColor,
    favoriteElements: input.favoriteElements,
  }))
  return {
    userId: input.userId,
    worldId: `world-${hashString(`${input.userId}|${themeName}|${input.protagonistName}|${now.slice(0, 10)}`)}`,
    generationVersion: 'v1',
    identitySeed: hashString(`${input.userId}|${themeName}|${input.protagonistName}|${companions.map((item) => item.name).join(',')}`),
    visualStyle: theme.style,
    protagonist,
    companions,
    world: {
      theme: themeName,
      style: theme.style,
      primaryColor: input.primaryColor ?? theme.primaryColor,
      secondaryColor: input.secondaryColor ?? theme.secondaryColor,
      favoriteElements: input.favoriteElements,
      ...(input.customPrompt ? { customPrompt: input.customPrompt } : {}),
    },
    promptHash: hashString(promptParts.join('|')),
    status: 'draft',
    createdAt: now,
    updatedAt: now,
  }
}

/** 世界档案 → 给学员看的故事主线文本(引导与设置页共用,可随时被用户改写)。 */
export function buildStoryline(profile: PersonalWorldProfile, childName: string): string {
  const companionText = profile.companions.length
    ? `，还有好伙伴${profile.companions.map((item) => item.name).join('、')}`
    : ''
  return `${profile.protagonist.name}住在${profile.world.theme}，是一位${profile.protagonist.personality}的练琴主角${companionText}。每次认真练琴，${profile.world.theme}就会多一分光亮——听说${childName}最喜欢${profile.world.favoriteElements.join('、') || '音乐'}，冒险路上说不定会遇见它们的影子哦。`
}

/* ── 旧故事包账号的世界档案迁移(§15.4:ken 的魔法女王世界变成普通档案数据,
   迁移后 ken 与其他学员走同一套生成与展示流程,代码里不再有 ken 分支)。 ── */
const PACK_MIGRATION_TABLE: Record<string, { themeId: string; protagonist: string; companions: Array<{ name: string; personality: string }>; elements: string[] }> = {
  'magic-queen': {
    themeId: 'crystal-castle',
    protagonist: '一一女王',
    companions: [
      { name: '彩虹小猫', personality: '可爱粘人' },
      { name: '幻影小猫', personality: '机敏高傲' },
      { name: '小云云', personality: '温和胆小' },
      { name: '乱糟糟', personality: '顽皮勇敢' },
    ],
    elements: ['魔法', '星光', '猫咪', '云朵'],
  },
  'space-voyage': { themeId: 'space-voyage', protagonist: '外星访客', companions: [{ name: '星光幼龙', personality: '热情' }], elements: ['星球', '飞船'] },
  'cloud-kingdom': { themeId: 'cloud-kingdom', protagonist: '小恐龙', companions: [{ name: '星尾小狐狸', personality: '机灵' }], elements: ['云朵', '彩虹'] },
  'storm-hero': { themeId: 'cloud-kingdom', protagonist: '小恐龙', companions: [{ name: '星尾小狐狸', personality: '机灵' }], elements: ['闪电', '勇气'] },
  'forest-friends': { themeId: 'starlight-forest', protagonist: '星尾小狐狸', companions: [{ name: '小恐龙', personality: '憨厚' }], elements: ['星星', '森林'] },
  'ice-magic': { themeId: 'ice-school', protagonist: '冰雪公主', companions: [{ name: '小冰冰', personality: '好奇' }], elements: ['雪花', '冰晶'] },
}

/** 由旧 storyPackId 生成普通世界档案;已迁移过(调用方判空)或不认识的包返回 undefined。 */
export function migratePackWorldProfile(userId: string, storyPackId: string, now?: string): PersonalWorldProfile | undefined {
  const entry = PACK_MIGRATION_TABLE[storyPackId]
  if (!entry) return undefined
  const profile = buildPersonalWorldProfile({
    userId,
    themeId: entry.themeId,
    protagonistName: entry.protagonist,
    protagonistPersonality: entry.companions.length ? '温柔勇敢' : '好奇',
    favoriteElements: entry.elements,
    companions: entry.companions,
    now: now ?? new Date().toISOString(),
  })
  /* 旧账号的锚定素材已存在,档案直接视为 ready;新建档案才是 draft(等素材生成)。 */
  return { ...profile, status: 'ready' }
}
