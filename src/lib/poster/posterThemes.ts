/**
 * P14 海报主题清单(镜像 server/routes-poster.mjs 的 POSTER_THEMES 13 个方向)。
 * 服务端按 id 或中文名识别主题;前端卡片只展示 id/name,swatch 仅用于卡片与
 * 合成时的底色/文字配色(与服务端交给 Kimi 的 style 描述同色系,但不参与提示词)。
 * 新增主题必须先加服务端清单,再同步这里,顺序保持一致。
 */

export type PosterThemeInfo = {
  id: string
  name: string
  /** 主题卡片与合成海报的底色/强调色/墨色(绘本浅色系)。 */
  swatch: { bg: string; accent: string; ink: string }
  /** 卡片上一句给学习者看的氛围短句。 */
  tagline: string
}

export const POSTER_THEMES: readonly PosterThemeInfo[] = [
  { id: 'rainbow-pony', name: '彩色小马幻想', swatch: { bg: '#f7e9f5', accent: '#b579c9', ink: '#54386e' }, tagline: '彩虹、云朵与梦幻天空' },
  { id: 'yellow-buddies', name: '黄色小伙伴冒险', swatch: { bg: '#fff3c4', accent: '#e3a90d', ink: '#4a3c10' }, tagline: '圆滚滚小伙伴的明亮冒险' },
  { id: 'food-science', name: '食物科普', swatch: { bg: '#eef7e2', accent: '#7aa95c', ink: '#39511f' }, tagline: '可爱食物的田园课堂' },
  { id: 'ocean-adventure', name: '海洋探险', swatch: { bg: '#e2f2f7', accent: '#3d8fb5', ink: '#1d4b63' }, tagline: '气泡、珊瑚与友好海底' },
  { id: 'magic-academy', name: '魔法学院', swatch: { bg: '#eee7fa', accent: '#7d6fc4', ink: '#3d3670' }, tagline: '星星、月亮与魔法光尘' },
  { id: 'city-animals', name: '城市动物', swatch: { bg: '#fdeee0', accent: '#d08a4b', ink: '#5f4123' }, tagline: '黄昏街道的治愈小动物' },
  { id: 'ice-fairy', name: '冰雪童话', swatch: { bg: '#eaf5fc', accent: '#7fb6d9', ink: '#2c4a6b' }, tagline: '雪花与冰晶的冬日魔法' },
  { id: 'farm-piglet', name: '牧场小猪', swatch: { bg: '#fdeef0', accent: '#e08a97', ink: '#6b3742' }, tagline: '木栅栏与干草堆的农场' },
  { id: 'racing-adventure', name: '赛车冒险', swatch: { bg: '#fdeaea', accent: '#d94f3d', ink: '#5f2620' }, tagline: '速度线与方格旗的赛道' },
  { id: 'rescue-team', name: '救援小队', swatch: { bg: '#fdeee2', accent: '#e07b39', ink: '#63381a' }, tagline: '徽章与光芒的勇敢小队' },
  { id: 'cute-spirits', name: '萌系精灵', swatch: { bg: '#f3ecfa', accent: '#a98fd4', ink: '#4e3a6e' }, tagline: '蘑菇藤蔓间的软萌精灵' },
  { id: 'chick-farm', name: '小鸡农场', swatch: { bg: '#fbf6dd', accent: '#d9b53d', ink: '#5c4d12' }, tagline: '毛绒小鸡与向日葵田园' },
  { id: 'eastern-myth', name: '东方神话', swatch: { bg: '#fbeaea', accent: '#c0453e', ink: '#59201f' }, tagline: '祥云、仙鹤与灯笼山水' },
]

export function posterThemeById(id: string): PosterThemeInfo | undefined {
  return POSTER_THEMES.find((theme) => theme.id === id)
}

/** 主题卡片/合成配色:已知主题用 swatch;自由主题(含 P13 演出预选)用品牌默认色。 */
export function posterThemePalette(themeIdOrName: string): PosterThemeInfo['swatch'] {
  const known = POSTER_THEMES.find((theme) => theme.id === themeIdOrName || theme.name === themeIdOrName)
  return known?.swatch ?? { bg: '#f5f2e8', accent: '#2e6966', ink: '#203c3d' }
}

/**
 * 受版权保护角色/作品名词表(镜像 server/routes-poster.mjs PROTECTED_IP_NAMES)。
 * 前端只用它做「会泛化处理」的即时提示,不阻断输入;真正的剔除泛化在服务端完成,
 * 两端清单漂移时以服务端为准(生成响应的 sanitized 标记会再补一次提示)。
 */
export const PROTECTED_IP_NAMES: readonly string[] = [
  '小马宝莉', '彩虹小马', '小马利亚', '紫悦', '云宝黛西', '云宝', '碧琪', '苹果嘉儿', '珍奇', '柔风', '穗龙',
  '冰雪奇缘', '艾莎', '爱莎', '安娜公主', '雪宝',
  '小黄人', '汪汪队', '小猪佩奇', '佩奇',
  '奥特曼', '迪士尼', '米老鼠', '米奇', '米妮', '唐老鸭',
  '凯蒂猫', 'Hello Kitty', 'HelloKitty',
  '皮卡丘', '精灵宝可梦', '神奇宝贝', '宝可梦',
  '哆啦A梦', '机器猫', '小叮当',
  '熊出没', '熊大', '熊二', '光头强',
  '喜羊羊', '灰太狼', '懒羊羊',
  '海绵宝宝', '派大星',
  '超级飞侠', '巴啦啦小魔仙', '叶罗丽', '迷你特工队', '睡衣小英雄',
]

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/** 长名优先,与服务端 IP_PATTERN 同一策略(避免「佩奇」抢先命中「小猪佩奇」)。 */
const IP_HINT_PATTERN = new RegExp(
  [...PROTECTED_IP_NAMES].sort((a, b) => b.length - a.length).map(escapeRegExp).join('|'),
  'i',
)

/** 输入命中受版权保护角色名时返回 true(仅驱动提示文案,不阻断)。 */
export function hitsProtectedName(text: string): boolean {
  if (!text.trim()) return false
  return IP_HINT_PATTERN.test(text)
}

/** 版权提示统一文案(计划 P14:UI 不阻断,服务端做泛化)。 */
export const COPYRIGHT_GENERALIZE_HINT = '小伙伴会提取你喜欢的颜色和氛围，画成原创的样子哦'
