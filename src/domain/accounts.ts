/**
 * 账号注册表(P1 起仅作「迁移数据源 + 本机档案」)。
 * 身份认证已迁移到服务端 Cookie 会话(见 lib/api/auth.ts):登录/注册/登出/改密全部走服务端,
 * 前端不再保存、校验任何明文密码,注册表中的 Account 也不再有 password 字段。
 * 本注册表保留:学员档案(故事世界/目标/人物名)、统计、软删除标记,以及
 * 会话标记(sessionStorage tingxian-auth)与数据命名空间(localStorage tingxian-active-account,
 * lib/db 据此给记录加 `u:<用户名>:` 前缀)。P2 会把档案数据也统一上云。
 */

import type { PersonalWorldProfile } from './world'

export type AccountGoal = {
  /** 每周目标练习次数(如 5)。 */
  weeklySessions: number
  /** 每次目标分钟数(如 30)。 */
  dailyMinutes: number
}

export type AccountProfile = {
  /** 学员姓名/昵称。 */
  childName: string
  /** 学员喜欢的动漫人物或故事(自由文本)。 */
  favorites: string
  /** 选中的故事主线主题包 id(见 STORY_PACKS)。 */
  storyPackId: string
  /** 生成/模板化的定制故事主线文本(可被学员/家长自由编辑)。 */
  storyline: string
  /** 自定义人物名字:`avatar:<形象id>` 或 `speaker:<角色名>` → 自定义名字。 */
  characterNames?: Record<string, string>
  goal: AccountGoal
  /** 四步引导完成后置 true,之后登录直接进入正式界面。 */
  onboarded: boolean
  /** 年龄段(引导第一步)。 */
  ageGroup?: string
  /** 当前练琴阶段(引导第一步)。 */
  skillStage?: string
  /** 个性化世界档案(见 domain/world.ts);旧账号在首次启动时由 storyPackId 迁移生成。 */
  world?: PersonalWorldProfile
}

export type AccountStats = {
  /** K3 云端细评调用次数。 */
  k3Calls: number
  /** Moonshot 返回的累计 total_tokens(桥接透传时才累计,否则为 0)。 */
  tokens: number
}

export type Account = {
  username: string
  displayName: string
  /** 本机档案上的历史角色标记:仅供后台账号列表展示;当前会话的身份判断一律用服务端 roles(lib/api/auth.ts)。 */
  isAdmin?: boolean
  /** 同上:老师标记仅作展示;入口显隐以 roles.includes('teacher') 为准。 */
  isTeacher?: boolean
  createdAt: string
  /** 软删除标记(规格 12:危险操作支持恢复);存在时数据保留。登录拦截由服务端负责。 */
  deletedAt?: string
  profile?: AccountProfile
  stats?: AccountStats
}

const ACCOUNTS_KEY = 'tingxian-accounts'
export const ACTIVE_ACCOUNT_KEY = 'tingxian-active-account'
export const AUTH_SESSION_KEY = 'tingxian-auth'

/** 内置种子账号的本机档案(不含密码;密码只存在于服务端)。ken 的档案是一一女王大冒险,test 是全新普通用户。 */
const SEED_ACCOUNTS: Account[] = [
  {
    username: 'ken',
    displayName: 'Ken（演示）',
    isAdmin: true,
    createdAt: '2026-08-30T00:00:00.000Z',
    profile: {
      childName: '一一',
      favorites: '小马宝莉、冰雪奇缘、魔法与宇宙探险',
      storyPackId: 'magic-queen',
      storyline: '一一女王住在水晶王国的魔法城堡里,和彩虹小猫、幻影小猫、小云云、乱糟糟一起探险。她正在太阳系游历,每天回到地球练琴——琴声会让王国里的星星一颗一颗亮起来。',
      goal: { weeklySessions: 5, dailyMinutes: 30 },
      onboarded: true,
    },
    stats: { k3Calls: 0, tokens: 0 },
  },
  {
    username: 'test',
    displayName: '测试学员',
    createdAt: '2026-09-07T00:00:00.000Z',
    stats: { k3Calls: 0, tokens: 0 },
  },
  {
    username: 'laoshi',
    displayName: '老师',
    isTeacher: true,
    createdAt: '2026-09-07T00:00:00.000Z',
    profile: {
      childName: '老师',
      favorites: '',
      storyPackId: 'magic-queen',
      storyline: '',
      goal: { weeklySessions: 5, dailyMinutes: 30 },
      onboarded: true,
    },
    stats: { k3Calls: 0, tokens: 0 },
  },
]

function readAccounts(): Account[] {
  try {
    const raw = globalThis.localStorage?.getItem(ACCOUNTS_KEY)
    if (!raw) return []
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is Account => !!item && typeof item === 'object' && typeof (item as Account).username === 'string')
  } catch {
    return []
  }
}

function writeAccounts(accounts: Account[]): void {
  try {
    globalThis.localStorage?.setItem(ACCOUNTS_KEY, JSON.stringify(accounts))
  } catch {
    // 隐私模式等写不进时,本次会话内仍可用内存态,刷新后回到种子账号
  }
}

/** 读取账号注册表;首次调用时写入种子账号,之后每次调用补齐新增的种子账号(不覆盖已有账号)。 */
export function loadAccounts(): Account[] {
  const existing = readAccounts()
  if (existing.length === 0) {
    writeAccounts(SEED_ACCOUNTS)
    return [...SEED_ACCOUNTS]
  }
  const missing = SEED_ACCOUNTS.filter((seed) => !existing.some((account) => account.username === seed.username))
  if (missing.length > 0) {
    const merged = [...existing, ...missing]
    writeAccounts(merged)
    return merged
  }
  return existing
}

export function findAccount(username: string): Account | undefined {
  return loadAccounts().find((account) => account.username === username)
}

/** 服务端登录/注册成功后,保证本机注册表里有同名档案(无密码);已有档案原样保留(迁移数据源)。 */
export function ensureLocalAccount(user: { username: string; displayName?: string }): Account {
  const existing = findAccount(user.username)
  if (existing) return existing
  const account: Account = {
    username: user.username,
    displayName: user.displayName?.trim() || user.username,
    createdAt: new Date().toISOString(),
    stats: { k3Calls: 0, tokens: 0 },
  }
  writeAccounts([...loadAccounts(), account])
  return account
}

export function updateAccount(username: string, patch: (account: Account) => Account): Account | undefined {
  const accounts = loadAccounts()
  const index = accounts.findIndex((account) => account.username === username)
  if (index < 0) return undefined
  accounts[index] = patch(accounts[index])
  writeAccounts(accounts)
  return accounts[index]
}

/** 软删除账号(规格 12:危险操作可恢复):标记 deletedAt,账号与练习数据全部保留;管理员账号不可删除。 */
export function deleteAccount(username: string): void {
  updateAccount(username, (account) => account.isAdmin === true ? account : { ...account, deletedAt: new Date().toISOString() })
}

/** 恢复被软删除的账号。 */
export function restoreAccount(username: string): void {
  updateAccount(username, (account) => {
    const { deletedAt: _, ...rest } = account
    return rest
  })
}

/** 累计账号统计(K3 调用次数 / token 用量)。 */
export function addAccountStats(username: string, delta: Partial<AccountStats>): void {
  updateAccount(username, (account) => ({
    ...account,
    stats: {
      k3Calls: (account.stats?.k3Calls ?? 0) + (delta.k3Calls ?? 0),
      tokens: (account.stats?.tokens ?? 0) + (delta.tokens ?? 0),
    },
  }))
}

/* ── 会话与命名空间 ── */

export function currentSessionUsername(): string | null {
  try {
    return globalThis.sessionStorage?.getItem(AUTH_SESSION_KEY)
  } catch {
    return null
  }
}

/** 登录成功:写会话(sessionStorage)与数据命名空间(localStorage)。 */
export function beginSession(username: string): void {
  try {
    globalThis.sessionStorage?.setItem(AUTH_SESSION_KEY, username)
  } catch { /* 会话不可用时本次仍放行 */ }
  try {
    globalThis.localStorage?.setItem(ACTIVE_ACCOUNT_KEY, username)
  } catch { /* 命名空间写不进时退化为共享存储 */ }
}

export function endSession(): void {
  try {
    globalThis.sessionStorage?.removeItem(AUTH_SESSION_KEY)
  } catch { /* 忽略 */ }
  try {
    globalThis.localStorage?.removeItem(ACTIVE_ACCOUNT_KEY)
  } catch { /* 忽略 */ }
}

/* ── 新手引导:故事主线主题包(素材均为已锚定的绘本原画) ── */

export type StoryPack = {
  id: string
  name: string
  /** 仅该用户名可见/可选(专属故事,如 ken 的一一女王大冒险)。 */
  lockedTo?: string
  /** 引导页展示的场景风格图。 */
  sceneAsset: string
  /** 锚定的主角形象 id(对应 avatar.ts)与素材。 */
  avatarId: string
  avatarName: string
  avatarAsset: string
  /** 锚定的舞台背景 id(对应 avatar.ts STAGE_BACKGROUNDS)。 */
  stageBgId: string
  /** 模板故事主线(K3 不可用时的诚实兜底;{name} 会被用户姓名替换)。 */
  storylineTemplate: string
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

export const STORY_PACKS: StoryPack[] = [
  {
    id: 'magic-queen',
    name: '魔法女王与水晶王国',
    /** 一一女王与四伙伴是 ken 账号的专属故事,不出现在其它账号的引导与页面中 */
    lockedTo: 'ken',
    sceneAsset: stageAsset('crystal-castle'),
    avatarId: 'yiyi-queen',
    avatarName: '一一女王',
    avatarAsset: avatarAsset('yiyi-queen'),
    stageBgId: 'stage-crystal-castle',
    storylineTemplate: '{name}是水晶王国的小女王,住在闪闪发光的魔法城堡里。她有一支星光魔法棒,还有彩虹小猫、小云云这些好朋友。每天认真练琴,王国上空的星星就会多亮一颗——练得越久,夜空越璀璨。',
  },
  {
    id: 'space-voyage',
    name: '星际航行大冒险',
    sceneAsset: stageAsset('starship'),
    avatarId: 'alien',
    avatarName: '外星访客',
    avatarAsset: avatarAsset('alien'),
    stageBgId: 'stage-starship',
    storylineTemplate: '{name}是一名小小的星际航行员,驾驶着爸爸造的飞船穿越太阳系。每练好一首曲子,飞船的星图就点亮一个新的星球——下一站,是神秘的柯伊伯带。',
  },
  {
    id: 'cloud-kingdom',
    name: '云朵王国的柔软日常',
    sceneAsset: stageAsset('cloud-kingdom'),
    avatarId: 'little-cloud',
    avatarName: '小云云',
    avatarAsset: avatarAsset('little-cloud'),
    stageBgId: 'stage-cloud-kingdom',
    storylineTemplate: '{name}住在蓬松柔软的云朵王国,那里的房子都是云做的。只要听到琴声,云朵们就会聚在一起跳舞。每天练一点,云之国就会多一道彩虹。',
  },
  {
    id: 'storm-hero',
    name: '雷霆小勇士',
    sceneAsset: stageAsset('storm-castle'),
    avatarId: 'messy-cloud',
    avatarName: '乱糟糟',
    avatarAsset: avatarAsset('messy-cloud'),
    stageBgId: 'stage-storm-castle',
    storylineTemplate: '{name}是雷霆云堡的小勇士,虽然偶尔调皮,但练琴的时候最认真。每坚持一天,云堡的闪电就变得更温暖一分——勇气都是练出来的。',
  },
  {
    id: 'forest-friends',
    name: '星光森林音乐会',
    sceneAsset: stageAsset('starlight-forest'),
    avatarId: 'fox',
    avatarName: '星尾小狐狸',
    avatarAsset: avatarAsset('fox'),
    stageBgId: 'stage-starlight-forest',
    storylineTemplate: '{name}是星光森林里的小音乐家,和萤火虫、小狐狸一起办森林音乐会。每学会一个技巧,森林里就多一盏星星灯笼,照亮夜晚的小路。',
  },
  {
    id: 'ice-magic',
    name: '冰雪魔法学园',
    sceneAsset: stageAsset('ice-kingdom'),
    avatarId: 'ice-princess',
    avatarName: '冰雪公主',
    avatarAsset: avatarAsset('ice-princess'),
    stageBgId: 'stage-ice-kingdom',
    storylineTemplate: '{name}是冰雪王国的小公主,正在学习用琴声施展温柔的冰雪魔法。每完成一次练习,冰晶宫殿就会开出新的一朵冰凌花。',
  },
]

export function getStoryPack(id: string): StoryPack {
  return STORY_PACKS.find((pack) => pack.id === id) ?? STORY_PACKS[0]
}

/** 该账号可选的故事包:专属包(lockedTo)只对属主账号开放。 */
export function availableStoryPacks(username: string): StoryPack[] {
  return STORY_PACKS.filter((pack) => pack.lockedTo === undefined || pack.lockedTo === username)
}
