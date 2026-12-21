import type { SpiritCard } from '../lib/api/spiritCards'
import {
  computeSpiritCombatBuff,
  GUITAR_FACTION_BY_ID,
  resolveSpiritGuitarFaction,
  type GuitarFactionId,
  type GuitarFactionMeta,
  type SpiritCombatBuffSummary,
} from './factions'
import type { TechniqueId } from './skills'
import {
  SPIRIT_LORE_SEED_BY_ID,
  type SpiritLineageId,
} from './spiritLoreCatalogData'

export type { SpiritLineageId } from './spiritLoreCatalogData'

export type SpiritLineageMeta = {
  id: SpiritLineageId
  name: string
  nameEn: string
  icon: string
  badgeBg: string
  borderColor: string
  textColor: string
  essence: string
  essenceEn: string
}

export const SPIRIT_LINEAGES: readonly SpiritLineageMeta[] = [
  {
    id: 'instrument_spirit',
    name: '琴灵',
    nameEn: 'Instrument Spirit',
    icon: '🎻',
    badgeBg: '#FEF3C7',
    borderColor: '#F59E0B',
    textColor: '#92400E',
    essence: '由百年云杉音板、节拍钟摆与共鸣琴弦化形的器乐之灵',
    essenceEn: 'Born from resonant spruce soundboards, strings, and chimes',
  },
  {
    id: 'unicorn_pegasus',
    name: '独角兽飞马',
    nameEn: 'Unicorn & Pegasus',
    icon: '🦄',
    badgeBg: '#FCE7F3',
    borderColor: '#F472B6',
    textColor: '#9D174D',
    essence: '踏着泛音星轨与和弦彩虹云桥翱翔天际的圣洁瑞兽',
    essenceEn: 'Winged steeds and unicorns galloping across harmonic rainbows',
  },
  {
    id: 'arcane_demon_spirit',
    name: '魔灵',
    nameEn: 'Arcane Beast',
    icon: '🔮',
    badgeBg: '#F3E8FF',
    borderColor: '#C084FC',
    textColor: '#6B21A8',
    essence: '诞生于失真音浪、篝火火花与深海低频涡流中的奇想魔兽',
    essenceEn: 'Whimsical arcane beasts forged from overdrive riffs and sparks',
  },
  {
    id: 'celestial_fairy',
    name: '仙灵',
    nameEn: 'Celestial Fairy',
    icon: '🧚',
    badgeBg: '#FFEDD5',
    borderColor: '#FB923C',
    textColor: '#9A3412',
    essence: '沐浴破晓圣咏与清澈泛音霞光、守护乐章纯净的羽翼仙灵',
    essenceEn: 'Radiant winged fairies blessing pure melodies and dawn choruses',
  },
  {
    id: 'elemental_elf',
    name: '精灵',
    nameEn: 'Melody Elf',
    icon: '✨',
    badgeBg: '#CCFBF1',
    borderColor: '#2DD4BF',
    textColor: '#115E59',
    essence: '栖居溪谷潮岸与阳光草甸、随每一次拨弦起舞的自然音灵',
    essenceEn: 'Nature and ocean melody elves dancing to every plucked note',
  },
  {
    id: 'tree_spirit',
    name: '树灵',
    nameEn: 'Tree Spirit',
    icon: '🌿',
    badgeBg: '#DCFCE7',
    borderColor: '#4ADE80',
    textColor: '#166534',
    essence: '扎根古木年轮与藤蔓琴桥、把四季风声谱成和声的森之木灵',
    essenceEn: 'Ancient woodland spirits whose branches hum like guitar strings',
  },
  {
    id: 'night_spirit',
    name: '夜灵',
    nameEn: 'Night Spirit',
    icon: '🌙',
    badgeBg: '#DBEAFE',
    borderColor: '#60A5FA',
    textColor: '#1E40AF',
    essence: '收集静夜练琴灯火、月牙星尘与银河睡前慢拍的守梦灵',
    essenceEn: 'Starlight and moon-dream spirits guarding quiet night practice',
  },
  {
    id: 'phantom_spirit',
    name: '幽灵',
    nameEn: 'Echo Phantom',
    icon: '🫧',
    badgeBg: '#E0E7FF',
    borderColor: '#818CF8',
    textColor: '#3730A3',
    essence: '凝聚空心琴箱余音、海雾残响与双生倒影的半透明回声灵',
    essenceEn: 'Translucent echo phantoms born from lingering acoustic sustain',
  },
] as const

export const SPIRIT_LINEAGE_BY_ID: Readonly<Record<SpiritLineageId, SpiritLineageMeta>> = Object.fromEntries(
  SPIRIT_LINEAGES.map((item) => [item.id, item]),
) as Record<SpiritLineageId, SpiritLineageMeta>

/** Bespoke scenic habitat names for every (Guitar Faction x Spirit Lineage) combination */
const HABITAT_BY_FACTION_AND_LINEAGE: Record<GuitarFactionId, Record<SpiritLineageId, string>> = {
  fingerstyle: {
    instrument_spirit: '森弦指弹秘境 · 萤火木琴回廊',
    unicorn_pegasus: '森弦指弹秘境 · 翠叶飞瀑彩虹谷',
    arcane_demon_spirit: '森弦指弹秘境 · 苔石低频深林',
    celestial_fairy: '森弦指弹秘境 · 晨露泛音花庭',
    elemental_elf: '森弦指弹秘境 · 清溪指拨苔岸',
    tree_spirit: '森弦指弹秘境 · 千年云杉年轮林',
    night_spirit: '森弦指弹秘境 · 星灯夜练林间小径',
    phantom_spirit: '森弦指弹秘境 · 空谷余音雾涧',
  },
  strum_vocal: {
    instrument_spirit: '弹唱星谣暖谷 · 篝火节拍鼓台',
    unicorn_pegasus: '弹唱星谣暖谷 · 朝霞虹桥云原',
    arcane_demon_spirit: '弹唱星谣暖谷 · 噼啪暖焰湖畔',
    celestial_fairy: '弹唱星谣暖谷 · 晨曦副歌花坡',
    elemental_elf: '弹唱星谣暖谷 · 暖风海岬草甸',
    tree_spirit: '弹唱星谣暖谷 · 金穗红松营地',
    night_spirit: '弹唱星谣暖谷 · 流星晚安云帐',
    phantom_spirit: '弹唱星谣暖谷 · 暮色回声山谷',
  },
  classical: {
    instrument_spirit: '古典尼龙圣殿 · 黄金钟摆奏鸣厅',
    unicorn_pegasus: '古典尼龙圣殿 · 紫晶云海天穹阶',
    arcane_demon_spirit: '古典尼龙圣殿 · 圣咏星纹回音殿',
    celestial_fairy: '古典尼龙圣殿 · 冰晶竖琴圣泉',
    elemental_elf: '古典尼龙圣殿 · 拱门五线谱长廊',
    tree_spirit: '古典尼龙圣殿 · 玫瑰木古谱庭院',
    night_spirit: '古典尼龙圣殿 · 观星赋格穹顶',
    phantom_spirit: '古典尼龙圣殿 · 极光镜面静默厅',
  },
  ukulele: {
    instrument_spirit: '尤克阳光琴岛 · 椰风彩弦海滩',
    unicorn_pegasus: '尤克阳光琴岛 · 浮空飞瀑彩虹湾',
    arcane_demon_spirit: '尤克阳光琴岛 · 奇想糖纸云礁',
    celestial_fairy: '尤克阳光琴岛 · 晴空泡泡虹桥',
    elemental_elf: '尤克阳光琴岛 · 四弦浪花珊瑚浅滩',
    tree_spirit: '尤克阳光琴岛 · 棕榈暖阳树屋',
    night_spirit: '尤克阳光琴岛 · 星环热带夜湾',
    phantom_spirit: '尤克阳光琴岛 · 荧光水母潮汐湾',
  },
  bass: {
    instrument_spirit: '贝斯低音律动社 · 极光音叉冰殿',
    unicorn_pegasus: '贝斯低音律动社 · 深蓝冰晶潮汐桥',
    arcane_demon_spirit: '贝斯低音律动社 · 根音涡流海渊城',
    celestial_fairy: '贝斯低音律动社 · 冰澜低频水晶宫',
    elemental_elf: '贝斯低音律动社 · 珊瑚律动暗流港',
    tree_spirit: '贝斯低音律动社 · 沉木低鸣水境',
    night_spirit: '贝斯低音律动社 · 新月静潮观星丘',
    phantom_spirit: '贝斯低音律动社 · 深海鲸歌回声渊',
  },
  electric: {
    instrument_spirit: '电音摇滚风暴盟 · 霓虹推弦主舞台',
    unicorn_pegasus: '电音摇滚风暴盟 · 紫电雷鸣云巅城',
    arcane_demon_spirit: '电音摇滚风暴盟 · 超载电子音箱堡',
    celestial_fairy: '电音摇滚风暴盟 · 紫晶星芒聚光塔',
    elemental_elf: '电音摇滚风暴盟 · 星环失真脉冲带',
    tree_spirit: '电音摇滚风暴盟 · 紫晶共鸣矿脉',
    night_spirit: '电音摇滚风暴盟 · 午夜雷光星穹',
    phantom_spirit: '电音摇滚风暴盟 · 残响泛音幻影台',
  },
}

const TECHNIQUE_PRACTICE_GUIDE: Record<
  TechniqueId,
  { tip: string; acousticsOrigin: string }
> = {
  'single-note': {
    tip: '左手按弦靠近品丝下沿且指尖垂直立起，右手拨弦颗粒清晰均匀，不蹭响相邻琴弦。',
    acousticsOrigin: '源自吉他「单音颗粒发声」原理——指尖精准截断有效弦长，让每一颗基频音符像水滴落入静湖般清澈穿透。',
  },
  'open-string': {
    tip: '右手拇指与食中无名指保持放松悬腕，拨动空弦时控制力度一致，学会用轻触止音收住多余杂音。',
    acousticsOrigin: '源自吉他「空弦全弦长自由振动」——不加品丝束缚的琴弦与音箱面板产生最浑厚绵长的自然共鸣。',
  },
  'string-change': {
    tip: '跨弦弹奏时提前预备下一根弦的右手指位，手腕保持平稳支点，避免大幅跳动导致断拍。',
    acousticsOrigin: '源自吉他「跨弦声部跳跃」——高低音琴弦交替振动时在空气中编织出立体交错的声波弧线。',
  },
  'chord': {
    tip: '按好和弦后逐根拨弦检查是否每根弦都清脆发声，左手虎口留出呼吸空间，右手扫出饱满和声。',
    acousticsOrigin: '源自吉他「多音和弦共振」——根音、三音与五音在同一座共鸣箱内叠加，瞬间绽放温暖立体的色彩。',
  },
  'chord-change': {
    tip: '寻找两个和弦之间的「共同指/导引指」，先移动低音根音手指再落齐其余手指，慢练卡准第一拍。',
    acousticsOrigin: '源自吉他「和弦进行与色彩转调」——当左手在一拍之间平滑切换指型，音乐情绪便如潮汐翻页般豁然开朗。',
  },
  'down-strum': {
    tip: '以下臂带动手腕像甩水珠般顺畅下扫，拨片或指甲以柔和倾角划过琴弦，重拍扎实、弱拍轻盈。',
    acousticsOrigin: '源自吉他「强拍下扫声浪」——由低音厚弦一路推进至高音亮弦，如晨鼓破晓般瞬间点燃全队士气。',
  },
  'up-strum': {
    tip: '回扫时只需轻擦高音 2~3 根琴弦，手腕保持弹性回挑，与下扫形成轻快跳跃的呼吸感。',
    acousticsOrigin: '源自尤克里里与吉他「反拍回扫与切音」——在节拍缝隙里挑起清脆高音，赋予旋律灵动先制的跳跃力。',
  },
  'melody-flow': {
    tip: '注意乐句之间的连贯呼吸与保留指延音，不要弹一个音松一次手，让前一个音自然衔接到下一个音。',
    acousticsOrigin: '源自吉他「旋律连奏（Legato）与保留指余韵」——前后音符首尾相接，让琴声化作绵延不断的光带。',
  },
  'rhythm-flow': {
    tip: '心里默数「1 & 2 & 3 & 4 &」细分拍点，脚尖随节拍器稳定轻点，即使空拍休止手腕也保持律动摆幅。',
    acousticsOrigin: '源自贝斯与节奏吉他「Groove 律动骨架」——精准掌控发声与休止符的呼吸比例，稳稳托起整支乐队。',
  },
}

const FACTION_WORLD_LORE: Record<GuitarFactionId, string> = {
  fingerstyle: '在【指弹】派系中，每一位琴灵都信奉“一人即是一支乐队”——拇指托起大地般的低音，其余手指在同一瞬间织出清亮主旋律。',
  strum_vocal: '在【弹唱】派系中，琴弦永远与歌声并肩同行——饱满的和弦像营火般聚拢伙伴，用最温暖的副歌治愈整支队伍。',
  classical: '在【古典】派系中，尼龙弦流淌着百年殿堂的严谨美学——多声部对位一丝不苟，唯有场上声部呼应，方能奏响庄严的重奏共鸣。',
  ukulele: '在【尤克里里】派系中，四根轻巧琴弦装着整座阳光海岛的风——从不拖泥带水，音乐响起的第一拍就能轻灵跃出、先发制人。',
  bass: '在【贝斯】派系中，厚重的四弦低频是一切音乐的根基——它们从不争抢高音聚光灯，却永远像礁石护卫般挡在伙伴最前方。',
  electric: '在【电吉他】派系中，拾音器与真空管音箱将指尖微震放大成璀璨雷霆——推弦与失真音浪能直接穿透防线，点燃终场高潮。',
}

function normalizeCardId(rawId: string): string {
  return rawId.startsWith('spirit:') ? rawId.slice(7) : rawId
}

/**
 * Resolves the canonical 8-Lineage ID for any Spirit Card (`spirit-001`..`spirit-200` + tokens).
 */
export function resolveSpiritLineageId(cardId: string): SpiritLineageId {
  const normalizedId = normalizeCardId(cardId)
  if (normalizedId === 'token-island-breeze') return 'elemental_elf'
  const seed = SPIRIT_LORE_SEED_BY_ID[normalizedId]
  if (seed) return seed.lineage
  const num = Number(normalizedId.match(/(\d+)$/)?.[1] ?? 1)
  return SPIRIT_LINEAGES[(Math.max(1, num) - 1) % SPIRIT_LINEAGES.length].id
}

export function resolveSpiritLineageMeta(cardId: string): SpiritLineageMeta {
  return SPIRIT_LINEAGE_BY_ID[resolveSpiritLineageId(cardId)]
}

/**
 * Hydrates preview/stub card objects (e.g. mentor deck previews) with their canonical
 * 200-card catalog title, abilityName, abilityText, and flavorText while preserving combat stats.
 */
export function hydrateCanonicalSpiritCard(card: SpiritCard): SpiritCard {
  const normalizedId = normalizeCardId(card.id)
  const seed = SPIRIT_LORE_SEED_BY_ID[normalizedId]
  if (!seed) return card
  const factionId = resolveSpiritGuitarFaction(normalizedId, card.faction)
  const fMeta = GUITAR_FACTION_BY_ID[factionId]
  const hasRealAbility =
    Boolean(card.abilityText) &&
    card.abilityText !== fMeta.keywordDesc &&
    card.abilityText !== fMeta.keywordDescEn
  return {
    ...card,
    title: seed.title || card.title,
    name: seed.title || card.name || card.title,
    abilityName: seed.abilityName || card.abilityName,
    abilityText: hasRealAbility ? card.abilityText : seed.abilityText,
    flavorText: seed.flavor || card.flavorText,
  }
}

export type SpiritQuestMilestone = {
  step: string
  title: string
  detail: string
  done: boolean
}

export type SpiritLoreDossier = {
  canonicalCard: SpiritCard
  orderNumber: string
  factionId: GuitarFactionId
  factionMeta: GuitarFactionMeta
  lineageId: SpiritLineageId
  lineageMeta: SpiritLineageMeta
  habitatRealm: string
  characterStory: string[]
  flavorQuote: string
  questTitle: string
  questIntro: string
  questPracticeTip: string
  questMilestones: SpiritQuestMilestone[]
  skillTitle: string
  skillRuleText: string
  factionKeywordTitle: string
  factionKeywordRule: string
  skillHowToUse: string[]
  skillOrigin: string
  buff: SpiritCombatBuffSummary
}

function buildTacticalHowToUse(
  card: SpiritCard,
  factionMeta: GuitarFactionMeta,
  buff: SpiritCombatBuffSummary,
  english: boolean,
): string[] {
  const cost = buff.effectiveCost
  const text = card.abilityText || ''
  const tips: string[] = []

  if (english) {
    tips.push(
      cost <= 2
        ? `Opening Tempo (${cost} Mana): Deploy in turns 1-2 to establish board presence and enable early synergy.`
        : cost <= 4
          ? `Midgame Pivot (${cost} Mana): Best played in turns 3-4 alongside another spirit or Hero Power to swing board control.`
          : `Finisher Core (${cost} Mana): Hold for turns 5-6 when your board is set up to maximize its high-impact effect.`,
    )
    tips.push(`Faction [${factionMeta.keywordLabelEn}]: ${factionMeta.keywordDescEn}.`)
    if (card.abilityText) {
      tips.push(`Card Skill "${card.abilityName}": ${card.abilityText}`)
    }
    return tips
  }

  // 1) Mana timing & curve role
  if (cost <= 2) {
    tips.push(
      `出牌时机（💎 ${cost} 费轻灵先手）：适合在第 1～2 回合抢占先手棋盘，或在中后期作为低费垫牌，用来流畅触发连击与合奏。`,
    )
  } else if (cost <= 4) {
    tips.push(
      `出牌时机（💎 ${cost} 费中盘核心）：适合在第 3～4 回合场面交锋最激烈时登场，稳住阵脚并衔接 2 费英雄技能【${factionMeta.heroPowerName}】扩大优势。`,
    )
  } else {
    tips.push(
      `出牌时机（💎 ${cost} 费终章王牌）：属于高费重磅决胜卡（音准满 3 点且主修【${factionMeta.name}】时可减 1 费提前登场），建议在场面铺开或急需一锤定音时拍下。`,
    )
  }

  // 2) Faction keyword synergy combo
  switch (factionMeta.id) {
    case 'fingerstyle':
      tips.push(
        `派系连招（指弹【连击】）：尽量先打出一张低费牌，再将【${card.title}】作为本回合第 2 张牌拍下，立即白拿 +1 攻击力！`,
      )
      break
    case 'strum_vocal':
      tips.push(
        `派系连招（弹唱【协奏】）：登场瞬间自动为我方英雄恢复 2 点生命，可在被快攻抢血后稳住血线、反守为攻。`,
      )
      break
    case 'classical':
      tips.push(
        `派系连招（古典【重奏】）：切忌空场裸下！务必在己方场上已有至少 1 只友方精灵时召唤它，登场直接额外获得 +1/+1 声部共鸣。`,
      )
      break
    case 'ukulele':
      tips.push(
        `派系连招（尤克里里【轻灵】）：登场当回合无需等待蓄力，可直接点击它发起突袭，第一时间精准吃掉敌方关键威胁随从！`,
      )
      break
    case 'bass':
      tips.push(
        `派系连招（贝斯【低鸣】）：自带嘲讽护卫气场，敌方必须先越过它才能触碰你的英雄与其他高攻脆皮琴灵。`,
      )
      break
    case 'electric':
      tips.push(
        `派系连招（电吉他【失真】）：登场战吼无视嘲讽护卫，直接对敌方英雄轰出 2 点失真穿透伤害，压低血线完成斩杀！`,
      )
      break
  }

  // 3) Card-specific `abilityText` tactical trigger guidance
  if (/合奏：/.test(text)) {
    tips.push(
      `专属技能窍门（【${card.abilityName}】· 合奏触发）：只要本回合你已打出过其他牌或场上已有同伴，就能激活它的「合奏」特效，出牌顺序一定记得“先同伴、后合奏”。`,
    )
  } else if (/离场：/.test(text)) {
    tips.push(
      `专属技能窍门（【${card.abilityName}】· 离场余音）：可在我方回合主动拿它与敌方高攻随从做优势交换，立即兑现它的离场遗赠效果，让对手解也不是、不解也不是。`,
    )
  } else if (/攻击后：/.test(text)) {
    tips.push(
      `专属技能窍门（【${card.abilityName}】· 攻击追击）：优先挑选能让它攻击后存活下来的目标（或先给它套上🔰护盾），每次出手都能滚雪球式赚取额外收益。`,
    )
  } else if (/休止|不能攻击|沉默/.test(text)) {
    tips.push(
      `专属技能窍门（【${card.abilityName}】· 节奏封锁）：留着针对敌方高费大哥或带亡语/守护的棘手护卫，一举冻住或抹除其能力，为全队打开直击英雄的突破口。`,
    )
  } else if (/护盾|守护/.test(text)) {
    tips.push(
      `专属技能窍门（【${card.abilityName}】· 护盾防线）：🔰护盾可完美免疫下一次任意数值的伤害，用来白吃敌方高攻随从最赚节奏！`,
    )
  } else if (/查看牌库顶|预见|抽.*张牌|返回手牌/.test(text)) {
    tips.push(
      `专属技能窍门（【${card.abilityName}】· 滤牌调度）：先打出它过牌或预见未来牌序，再根据抽到的新牌决定剩余法力水晶的最优分配。`,
    )
  } else if (text) {
    tips.push(`专属技能窍门（【${card.abilityName}】）：看准「${text}」的结算条件再拍下，能将单卡价值发挥到极致。`)
  }

  return tips
}

/**
 * Generates the complete Worldbuilding Dossier for any Spirit Card:
 *  - Faction + 8-Lineage identity & scenic habitat
 *  - 📜 人物故事 (Character Story)
 *  - 🎯 精灵任务介绍 (Spirit Practice Quest & 3-step awakening ladder)
 *  - ⚔️ 技能如何使用及由来 (Tactical Usage & Real Guitar Acoustic Origin)
 */
export function resolveSpiritLoreDossier(
  rawCard: SpiritCard,
  buffOptions?: Parameters<typeof computeSpiritCombatBuff>[1],
  options?: { english?: boolean; isOwned?: boolean },
): SpiritLoreDossier {
  const english = Boolean(options?.english)
  const canonicalCard = hydrateCanonicalSpiritCard(rawCard)
  const normalizedId = normalizeCardId(canonicalCard.id)
  const seed = SPIRIT_LORE_SEED_BY_ID[normalizedId]
  const num = Number(normalizedId.match(/(\d+)$/)?.[1] ?? 1)
  const orderNumber = `#${String(Math.max(1, num)).padStart(3, '0')}`

  const buff = computeSpiritCombatBuff(canonicalCard, buffOptions)
  const { factionId, factionMeta, linkedTechnique } = buff
  const lineageId = resolveSpiritLineageId(normalizedId)
  const lineageMeta = SPIRIT_LINEAGE_BY_ID[lineageId]
  const habitatRealm = HABITAT_BY_FACTION_AND_LINEAGE[factionId][lineageId]
  const techGuide = TECHNIQUE_PRACTICE_GUIDE[linkedTechnique.id] ?? TECHNIQUE_PRACTICE_GUIDE['single-note']
  const isOwned = Boolean(options?.isOwned)

  const motifText =
    seed?.motif ||
    `栖息在${habitatRealm}的${lineageMeta.name}伙伴，总在清澈的吉他声里轻轻现身`
  const flavorQuote = canonicalCard.flavorText || seed?.flavor || factionMeta.tagline

  const characterStory = english
    ? [
        `In ${factionMeta.realmName}, ${canonicalCard.title} is known among the ${lineageMeta.nameEn} kin (${lineageMeta.essenceEn}).`,
        `Whenever a guitarist practices ${linkedTechnique.name} with steady heart, ${canonicalCard.title} answers the resonance and lends "${canonicalCard.abilityName}" to your deck.`,
      ]
    : [
        `在弦星大陆的「${habitatRealm}」深处，生活着属于【${factionMeta.name}】派系的${lineageMeta.name}——「${canonicalCard.title}」。每当琴声响起，人们总能看到这样的画面：${motifText}。`,
        `${FACTION_WORLD_LORE[factionId]}作为${lineageMeta.essence}，「${canonicalCard.title}」最偏爱认真练习【${linkedTechnique.name}】的小琴师；只要你的节拍笃定、琴音清透，它便会循着弦音入队，将绝技「${canonicalCard.abilityName}」化作守护你的战力。`,
      ]

  const questTitle = english
    ? `${canonicalCard.title}'s Guitar Trial: ${linkedTechnique.name}`
    : `【${canonicalCard.title}】的琴音契约试炼 · 专精「${linkedTechnique.name}」`

  const questIntro = english
    ? `Complete daily guitar practice and master "${linkedTechnique.name}" to awaken ${canonicalCard.title}'s full +${Math.max(2, buff.attackBonus)}/+${Math.max(2, buff.healthBonus)} combat potential!`
    : `「${canonicalCard.title}」与真实吉他技巧【${linkedTechnique.name}】血脉相连。完成以下三阶精灵任务，不仅能将它收入图鉴，还能让它的面板从基础 ${buff.baseAttack}/${buff.baseHealth} 一路觉醒跃升！`

  const questMilestones: SpiritQuestMilestone[] = english
    ? [
        {
          step: 'Stage 1',
          title: 'Encounter Spirit',
          detail: 'Finish a daily guitar check-in chest or summon at the Altar (50 Pts).',
          done: isOwned,
        },
        {
          step: 'Stage 2',
          title: `Master "${linkedTechnique.name}"`,
          detail: 'Pass 3 songs with this skill in Skill Tree for permanent +1/+1.',
          done: buff.isSkillMastered,
        },
        {
          step: 'Stage 3',
          title: `S-Tier & ${factionMeta.nameEn} Resonance`,
          detail: `Earn B/A/S teacher rating (up to +2/+2) & set Active Faction to ${factionMeta.nameEn}.`,
          done: Boolean(buff.skillTier && ['B', 'A', 'S'].includes(buff.skillTier) && buff.isFactionMatch),
        },
      ]
    : [
        {
          step: '任务一 · 邂逅入队',
          title: isOwned ? `已与「${canonicalCard.title}」缔结琴音契约` : `在每日练琴宝箱或召唤圣坛邂逅「${canonicalCard.title}」`,
          detail: '每日完成看谱计时打卡开启惊喜宝箱必得 1 张精灵卡，也可在卡牌馆用 50 积分定向召唤。',
          done: isOwned,
        },
        {
          step: '任务二 · 技巧共鸣',
          title: buff.isSkillMastered
            ? `已掌握【${linkedTechnique.name}】（已激活技巧强化${buff.skillTier ? ` · ${buff.skillTier}级` : ' +1/+1'}）`
            : `前往技能树练成【${linkedTechnique.name}】（解锁永久 +1攻/+1血）`,
          detail: `练习要领：${techGuide.tip}`,
          done: buff.isSkillMastered,
        },
        {
          step: '任务三 · 满阶觉醒',
          title:
            buff.isFactionMatch && buff.skillTier && ['B', 'A', 'S'].includes(buff.skillTier)
              ? `已达成【${factionMeta.name}】主修共鸣与 ${buff.skillTier} 级大师评级`
              : `冲击【${linkedTechnique.name}】B/A/S 评级并主修【${factionMeta.name}】派系`,
          detail: `老师评定 S 级最高享 +2/+2，切换主修阵营为【${factionMeta.name}】并分配节奏/稳定/音准属性点可再叠最高 +3/+3 与高费减 1 费！`,
          done: Boolean(buff.isFactionMatch && buff.skillTier && ['B', 'A', 'S'].includes(buff.skillTier)),
        },
      ]

  const skillTitle = canonicalCard.abilityName || factionMeta.keywordLabel
  const skillRuleText = canonicalCard.abilityText || factionMeta.keywordDesc
  const factionKeywordTitle = english
    ? `${factionMeta.nameEn} Keyword [${factionMeta.keywordLabelEn}]`
    : `${factionMeta.name}派系词条【${factionMeta.keywordLabel}】`
  const factionKeywordRule = english ? factionMeta.keywordDescEn : factionMeta.keywordDesc

  const skillHowToUse = buildTacticalHowToUse(canonicalCard, factionMeta, buff, english)

  const skillOrigin = english
    ? `Inspired by ${linkedTechnique.name} in ${factionMeta.nameEn} playing, channeling ${canonicalCard.title}'s ${lineageMeta.nameEn} resonance into "${skillTitle}".`
    : `「${skillTitle}」${techGuide.acousticsOrigin}在弦星世界观里，身为【${factionMeta.name}·${lineageMeta.name}】的「${canonicalCard.title}」将这种真实琴弦声学共鸣凝练成了独门绝技——正如传记所记：“${flavorQuote}”`

  return {
    canonicalCard,
    orderNumber,
    factionId,
    factionMeta,
    lineageId,
    lineageMeta,
    habitatRealm,
    characterStory,
    flavorQuote,
    questTitle,
    questIntro,
    questPracticeTip: techGuide.tip,
    questMilestones,
    skillTitle,
    skillRuleText,
    factionKeywordTitle,
    factionKeywordRule,
    skillHowToUse,
    skillOrigin,
    buff,
  }
}
