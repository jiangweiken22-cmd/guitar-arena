import type { Progress } from './progress'

/**
 * 主角形象目录（一一女王大冒险主题）。
 * 解锁方式：free 初始免费；shop 商店积分购买；craft 仅道具合成解锁（见 itemCraft.ts）。
 * 素材统一放在 public/assets/generated/，透明背景 1:1 PNG，儿童绘本水彩风。
 * 注意：商店里的主角形象不进 SHOP_ITEMS，购买走 purchaseAvatar。
 */
export type AvatarUnlock = 'free' | 'shop' | 'craft'

export type Avatar = {
  id: string
  name: string
  unlock: AvatarUnlock
  /** 仅商店形象有价格；免费与合成形象为 null。 */
  price: number | null
  asset: string
  description: string
}

/* 20261001 IP 替代:小黄人/哆啦A梦第三方形象退役,换原创星星小伙伴/机器猫(抠图版);
   其余 20260907 绘本水彩形象保留并存。 */
const AVATAR_ASSET_REDESIGN: Record<string, string> = {
  doraemon: './assets/generated/avatar-robot-cat-20261001-transparent.png',
}

const avatarAsset = (id: string) => AVATAR_ASSET_REDESIGN[id] ?? `./assets/generated/avatar-${id}-20260907.webp`

export const AVATARS: Avatar[] = [
  { id: 'yiyi-queen', name: '一一女王', unlock: 'free', price: null, asset: avatarAsset('yiyi-queen'), description: '水晶王国的女王，星空蓝裙与星光魔法棒' },
  { id: 'rainbow-kitty', name: '彩虹小猫', unlock: 'free', price: null, asset: avatarAsset('rainbow-kitty'), description: '有彩虹翅膀的小白猫，能架起通向任何地方的彩虹桥' },
  { id: 'phantom-kitty', name: '幻影小猫', unlock: 'free', price: null, asset: avatarAsset('phantom-kitty'), description: '会隐身和穿墙的黑猫，神出鬼没的智多星' },
  { id: 'little-cloud', name: '小云云', unlock: 'shop', price: 100, asset: avatarAsset('little-cloud'), description: '软绵绵的白云，一呼唤就立刻来到面前' },
  { id: 'messy-cloud', name: '乱糟糟', unlock: 'shop', price: 120, asset: avatarAsset('messy-cloud'), description: '改邪归正的闪电乌云，顽皮却勇敢有担当' },
  { id: 'frost-sprite', name: '小冰冰', unlock: 'shop', price: 120, asset: avatarAsset('frost-sprite'), description: '来自柯伊伯带的小冰人，对地球充满好奇' },
  { id: 'fox', name: '星尾小狐狸', unlock: 'shop', price: 100, asset: avatarAsset('fox'), description: '尾巴尖沾着星尘的机灵小狐狸' },
  { id: 'dino', name: '小恐龙', unlock: 'shop', price: 120, asset: avatarAsset('dino'), description: '背着星星花纹、爱听琴声的小恐龙' },
  { id: 'alien', name: '外星访客', unlock: 'shop', price: 120, asset: avatarAsset('alien'), description: '一一女王游历太阳系时认识的新朋友' },
  { id: 'ice-princess', name: '冰雪公主', unlock: 'shop', price: 140, asset: avatarAsset('ice-princess'), description: '冰雪王国的温柔公主，艾莎女王的好姐妹' },
  { id: 'star-samurai', name: '星光武士', unlock: 'shop', price: 140, asset: avatarAsset('star-samurai'), description: '佩戴星星纹章的小武士，练剑也练琴' },
  { id: 'dragon', name: '星光幼龙', unlock: 'shop', price: 150, asset: avatarAsset('dragon'), description: '鳞片上缀满小星星、只会哼歌的小幼龙' },
  { id: 'unicorn', name: '天马独角兽', unlock: 'shop', price: 160, asset: avatarAsset('unicorn'), description: '为女王拉马车的天马族，踏着彩虹而来' },
  { id: 'minion', name: '星星小伙伴', unlock: 'craft', price: null, asset: './assets/generated/avatar-star-buddy-20261002-transparent.png', description: '抱着迷你吉他的元气星星小伙伴，笑起来眼睛弯弯' },
  { id: 'doraemon', name: '机器猫伙伴', unlock: 'craft', price: null, asset: avatarAsset('doraemon'), description: '圆滚滚的蓝色机器猫，口袋里装着给你的小惊喜' },
]

export function getAvatar(avatarId: string): Avatar | undefined {
  return AVATARS.find((avatar) => avatar.id === avatarId)
}

/** 主角形象在 inventory 中的凭证 id。 */
export const avatarInventoryId = (avatarId: string) => `avatar-${avatarId}`

/** 当前是否可以使用该主角（免费形象直接可用，其余需已解锁）。 */
export function canUseAvatar(progress: Progress, avatarId: string): boolean {
  const avatar = getAvatar(avatarId)
  if (!avatar) return false
  if (avatar.unlock === 'free') return true
  return progress.inventory.includes(avatarInventoryId(avatar.id))
}

/**
 * 选用主角：免费形象直接选用；商店形象需已购买、合成形象需已合成，
 * 否则抛出中文错误提示先去解锁。
 */
export function selectAvatar(progress: Progress, avatarId: string): Progress {
  const avatar = getAvatar(avatarId)
  if (!avatar) throw new Error('未找到这位伙伴')
  if (avatar.unlock !== 'free' && !progress.inventory.includes(avatarInventoryId(avatar.id))) {
    throw new Error(
      avatar.unlock === 'shop'
        ? `还没有解锁${avatar.name}，先去商店把它带回家吧`
        : `${avatar.name}需要通过道具合成解锁，去看看合成配方吧`
    )
  }
  return { ...progress, avatarId: avatar.id }
}

/** 购买商店主角：扣积分，把 avatar-<id> 凭证放进 inventory。 */
export function purchaseAvatar(progress: Progress, avatarId: string): Progress {
  const avatar = getAvatar(avatarId)
  if (!avatar) throw new Error('未找到这位伙伴')
  if (avatar.unlock === 'free') throw new Error(`${avatar.name}是初始伙伴，无需购买`)
  if (avatar.unlock === 'craft') throw new Error(`${avatar.name}只能通过道具合成解锁`)
  if (progress.inventory.includes(avatarInventoryId(avatar.id))) throw new Error('已经拥有这位伙伴')
  if (progress.points < (avatar.price ?? 0)) throw new Error('积分不足，先去练琴打卡攒积分吧')

  return {
    ...progress,
    points: progress.points - (avatar.price ?? 0),
    inventory: [...progress.inventory, avatarInventoryId(avatar.id)]
  }
}

/**
 * 舞台背景目录（一一女王大冒险主题，主角展示台可换背景）。
 * 全部免费直接选用，素材为 3:2 不透明宽屏场景 PNG。
 */
export type StageBackground = {
  id: string
  name: string
  asset: string
  /** 移动端独立构图；缺省时由展示台沿用 desktop 或按旧命名约定推导。 */
  mobileAsset?: string
  description: string
}

const stageAsset = (id: string) => {
  const redesigned: Record<string, string> = {
    /* 20261001 新版(消除天空拼接缝;另有 mobile 独立构图,见 STAGE_BACKGROUNDS.mobileAsset) */
    'crystal-castle': './assets/generated/account-cover-crystal-castle-20261001.png',
    starship: './assets/generated/account-cover-starship-20260928-v1.jpg',
    'cloud-kingdom': './assets/generated/account-cover-cloud-kingdom-20260928-v1.jpg',
    'storm-castle': './assets/generated/account-cover-storm-castle-20260928-v1.jpg',
    'starlight-forest': './assets/generated/account-cover-starlight-forest-20260928-v1.jpg',
    'ice-kingdom': './assets/generated/account-cover-ice-kingdom-20260928-v1.jpg',
  }
  return redesigned[id] ?? `./assets/generated/stage-${id}-20260907.jpg`
}

/** 默认舞台背景 id（旧档案缺省或失效时的回退值）。 */
export const DEFAULT_STAGE_BACKGROUND_ID = 'stage-crystal-castle'

export const STAGE_BACKGROUNDS: StageBackground[] = [
  { id: 'stage-crystal-castle', name: '水晶城堡', asset: stageAsset('crystal-castle'), mobileAsset: './assets/generated/account-cover-crystal-castle-mobile-20261001.png', description: '一一女王的家，水晶王国的魔法城堡' },
  { id: 'stage-rainbow-bridge', name: '彩虹桥云端', asset: stageAsset('rainbow-bridge'), description: '彩虹小猫架起的彩虹桥，可以滑滑梯' },
  { id: 'stage-starship', name: '星际旅行', asset: stageAsset('starship'), description: '爸爸造的飞船，正路过冥王星与柯伊伯带' },
  { id: 'stage-ice-kingdom', name: '冰雪王国', asset: stageAsset('ice-kingdom'), description: '艾莎女王的冰晶宫殿，雪花轻轻飘落' },
  { id: 'stage-cloud-kingdom', name: '云之国', asset: stageAsset('cloud-kingdom'), description: '小云云的家乡，蓬松云朵搭成的柔软王国' },
  { id: 'stage-storm-castle', name: '雷霆云堡', asset: stageAsset('storm-castle'), description: '乱糟糟长大的云堡，闪电也暖暖的' },
  { id: 'stage-starlight-forest', name: '星光森林', asset: stageAsset('starlight-forest'), description: '萤火虫与星星灯笼点亮的夜晚森林' },
  { id: 'stage-kuiper-belt', name: '柯伊伯带', asset: stageAsset('kuiper-belt'), description: '冥王星与冰晶小行星带，飞船正拖着彩虹尾迹' },
  { id: 'scene-space', name: '太空', asset: './assets/generated/scene-space-desktop-20260917.png', description: '默认小队的明亮太空探索场景' },
  { id: 'scene-forest', name: '森林', asset: './assets/generated/scene-forest-desktop-20260917.png', description: '默认小队的音乐森林场景' },
  { id: 'scene-island', name: '海岛', asset: './assets/generated/scene-island-desktop-20260917.png', description: '默认小队的阳光海岛场景' },
  { id: 'scene-lab', name: '科学实验室', asset: './assets/generated/scene-lab-desktop-20260917.png', description: '默认小队的音乐科学实验室' },
  { id: 'scene-musicroom', name: '琴房', asset: './assets/generated/scene-musicroom-desktop-20261108.webp', mobileAsset: './assets/generated/scene-musicroom-mobile-20261108.webp', description: '默认小队的温暖练琴房' },
  { id: 'scene-starrynight', name: '星月夜', asset: './assets/generated/scene-starrynight-desktop-20260917.png', description: '默认小队的柔和星月夜' },
  { id: 'scene-clouds', name: '云朵', asset: './assets/generated/scene-clouds-desktop-20260917.png', description: '默认小队的彩色云朵世界' },
  { id: 'scene-light-guardian', name: '光之守护者', asset: './assets/generated/guitar-stage-light-guardian-desktop-20260929.webp', mobileAsset: './assets/generated/guitar-stage-light-guardian-mobile-20260929.webp', description: '星光回廊环绕的金色舞台' },
  { id: 'scene-rainbow-pony-fantasy', name: '彩虹小马幻想', asset: './assets/generated/guitar-stage-rainbow-pony-fantasy-desktop-20260929.webp', mobileAsset: './assets/generated/guitar-stage-rainbow-pony-fantasy-mobile-20260929.webp', description: '彩虹云端的音乐花园' },
  { id: 'scene-blocks-space-adventure', name: '积木星际冒险', asset: './assets/generated/guitar-stage-blocks-space-adventure-desktop-20260929.webp', mobileAsset: './assets/generated/guitar-stage-blocks-space-adventure-mobile-20260929.webp', description: '积木飞船与星球探索' },
]

export const DEFAULT_IP_STAGE_BACKGROUND_ID = 'scene-musicroom'

/** Ken 保留既有专属世界；其他账号的场景选择只展示默认 IP 七类场景。 */
export function availableStageBackgrounds(username: string | null | undefined): StageBackground[] {
  return username === 'ken'
    ? STAGE_BACKGROUNDS
    : STAGE_BACKGROUNDS.filter((background) => background.id.startsWith('scene-'))
}

export function getStageBackground(stageBgId: string): StageBackground | undefined {
  return STAGE_BACKGROUNDS.find((background) => background.id === stageBgId)
}

/** 选用舞台背景：全部免费，直接切换，不消耗积分与道具。 */
export function selectStageBackground(progress: Progress, stageBgId: string): Progress {
  const background = getStageBackground(stageBgId)
  if (!background) throw new Error('未找到这个舞台背景')
  return { ...progress, stageBgId: background.id }
}
