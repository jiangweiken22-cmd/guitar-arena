import { TECHNIQUES, type TechniqueId } from './skills'

export type GuitarFactionId =
  | 'fingerstyle'
  | 'strum_vocal'
  | 'classical'
  | 'ukulele'
  | 'bass'
  | 'electric'

export type FactionKeywordId =
  | 'combo'
  | 'harmony'
  | 'ensemble'
  | 'nimble'
  | 'groove_taunt'
  | 'overdrive'

export type GuitarFactionMeta = {
  id: GuitarFactionId
  name: string
  realmName: string
  nameEn: string
  tagline: string
  taglineEn: string
  primaryColor: string
  secondaryColor: string
  lipColor: string
  surfaceBg: string
  badgeBg: string
  borderColor: string
  keywordId: FactionKeywordId
  keywordLabel: string
  keywordLabelEn: string
  keywordDesc: string
  keywordDescEn: string
  heroPowerName: string
  heroPowerNameEn: string
  heroPowerCost: number
  heroPowerDesc: string
  coreTechniques: TechniqueId[]
}

export const GUITAR_FACTION_ORDER: readonly GuitarFactionId[] = [
  'fingerstyle',
  'strum_vocal',
  'classical',
  'ukulele',
  'bass',
  'electric',
] as const

export const GUITAR_FACTIONS: readonly GuitarFactionMeta[] = [
  {
    id: 'fingerstyle',
    name: '指弹',
    realmName: '指弹秘境',
    nameEn: 'Fingerstyle',
    tagline: '一人即乐队，旋律与低音交织成连击星河',
    taglineEn: 'Solo orchestra with flowing fingerpicking combos',
    primaryColor: '#0D9488',
    secondaryColor: '#2DD4BF',
    lipColor: '#0F766E',
    surfaceBg: '#F0FDFA',
    badgeBg: '#CCFBF1',
    borderColor: '#5EEAD4',
    keywordId: 'combo',
    keywordLabel: '连击',
    keywordLabelEn: 'Combo',
    keywordDesc: '本回合打出第 2 张及以上卡牌时，登场额外获得 +1 攻击力',
    keywordDescEn: '+1 ATK when played after another card this turn',
    heroPowerName: '指尖泛音',
    heroPowerNameEn: 'Harmonic Pluck',
    heroPowerCost: 2,
    heroPowerDesc: '对敌方英雄造成 1 点伤害，并使一个友方精灵本回合 +1 攻击',
    coreTechniques: ['single-note', 'string-change', 'melody-flow'],
  },
  {
    id: 'strum_vocal',
    name: '弹唱',
    realmName: '弹唱星谣',
    nameEn: 'Strum & Vocal',
    tagline: '温暖和弦伴着歌声，守护全场伙伴生命',
    taglineEn: 'Warm chord progressions that heal and inspire allies',
    primaryColor: '#EA580C',
    secondaryColor: '#FB923C',
    lipColor: '#C2410C',
    surfaceBg: '#FFF7ED',
    badgeBg: '#FFEDD5',
    borderColor: '#FDBA74',
    keywordId: 'harmony',
    keywordLabel: '协奏',
    keywordLabelEn: 'Harmony',
    keywordDesc: '登场战吼：为己方英雄恢复 2 点生命值',
    keywordDescEn: 'Battlecry: Restore 2 HP to your hero',
    heroPowerName: '温暖副歌',
    heroPowerNameEn: 'Warm Chorus',
    heroPowerCost: 2,
    heroPowerDesc: '为己方英雄恢复 2 点生命，并为随机友方精灵 +1 生命',
    coreTechniques: ['chord', 'chord-change', 'down-strum'],
  },
  {
    id: 'classical',
    name: '古典',
    realmName: '古典圣殿',
    nameEn: 'Classical',
    tagline: '尼龙弦纯正血统，严谨声部凝练法力共鸣',
    taglineEn: 'Pure nylon resonance with disciplined mana mastery',
    primaryColor: '#CA8A04',
    secondaryColor: '#FACC15',
    lipColor: '#A16207',
    surfaceBg: '#FEFCE8',
    badgeBg: '#FEF9C3',
    borderColor: '#FDE047',
    keywordId: 'ensemble',
    keywordLabel: '重奏',
    keywordLabelEn: 'Ensemble',
    keywordDesc: '场上已有友方精灵时，登场获得 +1/+1 声部共鸣',
    keywordDescEn: 'Gain +1/+1 if you control another friendly spirit',
    heroPowerName: '尼龙圣咏',
    heroPowerNameEn: 'Nylon Aria',
    heroPowerCost: 2,
    heroPowerDesc: '为己方英雄叠 +2 护甲生命，若场上有精灵再为其 +1 生命',
    coreTechniques: ['open-string', 'single-note', 'melody-flow'],
  },
  {
    id: 'ukulele',
    name: '尤克里里',
    realmName: '尤克阳光岛',
    nameEn: 'Ukulele',
    tagline: '四弦海风轻快灵动，登场即刻先制出击',
    taglineEn: 'Breezy four-string island spirits with instant rush',
    primaryColor: '#DB2777',
    secondaryColor: '#F472B6',
    lipColor: '#BE185D',
    surfaceBg: '#FDF2F8',
    badgeBg: '#FCE7F3',
    borderColor: '#F9A8D4',
    keywordId: 'nimble',
    keywordLabel: '轻灵',
    keywordLabelEn: 'Rush',
    keywordDesc: '突袭先制：登场当回合即可立即发起攻击',
    keywordDescEn: 'Can attack immediately on the turn it is summoned',
    heroPowerName: '海风轻扫',
    heroPowerNameEn: 'Island Strum',
    heroPowerCost: 2,
    heroPowerDesc: '召唤一只 1/1 具有【轻灵】的海风音灵助战',
    coreTechniques: ['up-strum', 'down-strum', 'rhythm-flow'],
  },
  {
    id: 'bass',
    name: '贝斯',
    realmName: '低音律动社',
    nameEn: 'Bass Groove',
    tagline: '厚重低频稳住根音，化身坚不可摧的律动护卫',
    taglineEn: 'Deep root-note guardians shielding the entire band',
    primaryColor: '#1D4ED8',
    secondaryColor: '#60A5FA',
    lipColor: '#1E40AF',
    surfaceBg: '#EFF6FF',
    badgeBg: '#DBEAFE',
    borderColor: '#93C5FD',
    keywordId: 'groove_taunt',
    keywordLabel: '低鸣',
    keywordLabelEn: 'Taunt',
    keywordDesc: '嘲讽护卫：敌方随从必须优先攻击具有【低鸣】的精灵',
    keywordDescEn: 'Enemies must attack spirits with Taunt first',
    heroPowerName: '根音护盾',
    heroPowerNameEn: 'Root Shield',
    heroPowerCost: 2,
    heroPowerDesc: '使一个友方精灵获得 +2 生命与【低鸣】嘲讽；若无精灵则英雄 +2 生命',
    coreTechniques: ['open-string', 'rhythm-flow', 'string-change'],
  },
  {
    id: 'electric',
    name: '电吉他',
    realmName: '电音摇滚盟',
    nameEn: 'Electric Rock',
    tagline: '推弦失真高能爆发，穿透防线点燃全场',
    taglineEn: 'Overdriven riffs dealing direct burst damage',
    primaryColor: '#7E22CE',
    secondaryColor: '#C084FC',
    lipColor: '#6B21A8',
    surfaceBg: '#FAF5FF',
    badgeBg: '#F3E8FF',
    borderColor: '#D8B4FE',
    keywordId: 'overdrive',
    keywordLabel: '失真',
    keywordLabelEn: 'Overdrive',
    keywordDesc: '登场战吼：直接对敌方英雄弹射 2 点失真音浪伤害',
    keywordDescEn: 'Battlecry: Deal 2 direct Overdrive damage to enemy hero',
    heroPowerName: '失真推弦',
    heroPowerNameEn: 'Overdrive Bend',
    heroPowerCost: 2,
    heroPowerDesc: '直接对敌方英雄造成 2 点穿透失真伤害',
    coreTechniques: ['chord-change', 'melody-flow', 'rhythm-flow'],
  },
] as const

export const GUITAR_FACTION_BY_ID: Record<GuitarFactionId, GuitarFactionMeta> = Object.fromEntries(
  GUITAR_FACTIONS.map((item) => [item.id, item]),
) as Record<GuitarFactionId, GuitarFactionMeta>

export function isGuitarFactionId(value: unknown): value is GuitarFactionId {
  return typeof value === 'string' && Object.hasOwn(GUITAR_FACTION_BY_ID, value)
}

/** Deterministic mapping of all 200 Spirit Cards (spirit-001..spirit-200) into the 6 Guitar Factions. */
export function resolveSpiritGuitarFaction(cardId: string, explicitFaction?: string): GuitarFactionId {
  if (explicitFaction && isGuitarFactionId(explicitFaction)) return explicitFaction
  const num = Number(String(cardId ?? '').match(/(\d+)$/)?.[1] ?? 0)
  if (num > 0) return GUITAR_FACTION_ORDER[(num - 1) % GUITAR_FACTION_ORDER.length]
  const legacyMap: Record<string, GuitarFactionId> = {
    verdant: 'fingerstyle',
    森弦: 'fingerstyle',
    ember: 'strum_vocal',
    晨焰: 'strum_vocal',
    astral: 'classical',
    星歌: 'classical',
    prism: 'ukulele',
    奇想: 'ukulele',
    tide: 'bass',
    潮汐: 'bass',
  }
  return (explicitFaction && legacyMap[explicitFaction]) || 'fingerstyle'
}

/** Deterministic mapping from each Spirit Card to one of the real guitar techniques. */
export function resolveSpiritLinkedTechnique(cardId: string): { id: TechniqueId; name: string } {
  const num = Number(String(cardId ?? '').match(/(\d+)$/)?.[1] ?? 1)
  const tech = TECHNIQUES[(Math.max(1, num) - 1) % TECHNIQUES.length] ?? TECHNIQUES[0]
  return { id: tech.id, name: tech.name }
}

/** Clamp Hearthstone-lite battle mana cost to 1..6 while keeping balanced curve. */
export function normalizeBattleManaCost(rawCost: number): number {
  if (!Number.isFinite(rawCost)) return 2
  return Math.max(1, Math.min(6, Math.round(rawCost)))
}

export type SpiritCombatBuffSummary = {
  factionId: GuitarFactionId
  factionMeta: GuitarFactionMeta
  linkedTechnique: { id: TechniqueId; name: string }
  baseCost: number
  effectiveCost: number
  baseAttack: number
  effectiveAttack: number
  baseHealth: number
  effectiveHealth: number
  attackBonus: number
  healthBonus: number
  costDiscount: number
  isFactionMatch: boolean
  isSkillMastered: boolean
  skillTier: string | null
}

const TIER_ATK_BONUS: Record<string, number> = { D: 0, C: 1, B: 1, A: 2, S: 2 }
const TIER_HP_BONUS: Record<string, number> = { D: 1, C: 0, B: 1, A: 1, S: 2 }

/**
 * Computes real-time TCG combat stats empowered by:
 * 1. Real guitar technique mastery & teacher rating tiers (`#skills`)
 * 2. Active Guitar Faction allegiance + Protagonist 4-stat allocation (`#settings`)
 */
export function computeSpiritCombatBuff(
  card: { id: string; faction?: string; cost: number; attack: number; health: number },
  options?: {
    activeFaction?: GuitarFactionId | null
    allocatedStats?: Record<string, number> | null
    masteredTechniqueIds?: Iterable<string> | null
    ratedTiersByTechnique?: Record<string, string> | null
  },
): SpiritCombatBuffSummary {
  const factionId = resolveSpiritGuitarFaction(card.id, card.faction)
  const factionMeta = GUITAR_FACTION_BY_ID[factionId]
  const linkedTechnique = resolveSpiritLinkedTechnique(card.id)
  const baseCost = normalizeBattleManaCost(card.cost)
  const baseAttack = Math.max(1, Math.round(card.attack || 1))
  const baseHealth = Math.max(1, Math.round(card.health || 1))

  const masteredSet = options?.masteredTechniqueIds ? new Set(options.masteredTechniqueIds) : new Set<string>()
  const tier = options?.ratedTiersByTechnique?.[linkedTechnique.id] ?? null
  const isSkillMastered = masteredSet.has(linkedTechnique.id) || Boolean(tier)

  let attackBonus = 0
  let healthBonus = 0
  let costDiscount = 0

  if (tier && Object.hasOwn(TIER_ATK_BONUS, tier)) {
    attackBonus += TIER_ATK_BONUS[tier]
    healthBonus += TIER_HP_BONUS[tier]
  } else if (isSkillMastered) {
    attackBonus += 1
    healthBonus += 1
  }

  const isFactionMatch = Boolean(options?.activeFaction && options.activeFaction === factionId)
  const stats = options?.allocatedStats ?? {}
  if (isFactionMatch) {
    const rhythmPts = Math.max(0, Number(stats.rhythm ?? 0))
    const steadinessPts = Math.max(0, Number(stats.steadiness ?? 0))
    const intonationPts = Math.max(0, Number(stats.intonation ?? 0))
    attackBonus += Math.min(3, Math.floor((rhythmPts + 1) / 2))
    healthBonus += Math.min(3, Math.floor((steadinessPts + 1) / 2))
    if (intonationPts >= 3 && baseCost >= 4) {
      costDiscount = 1
    }
  }

  const effectiveCost = Math.max(1, baseCost - costDiscount)
  const effectiveAttack = baseAttack + attackBonus
  const effectiveHealth = baseHealth + healthBonus

  return {
    factionId,
    factionMeta,
    linkedTechnique,
    baseCost,
    effectiveCost,
    baseAttack,
    effectiveAttack,
    baseHealth,
    effectiveHealth,
    attackBonus,
    healthBonus,
    costDiscount,
    isFactionMatch,
    isSkillMastered,
    skillTier: tier,
  }
}

export function factionsForTechnique(techniqueId: TechniqueId): GuitarFactionMeta[] {
  return GUITAR_FACTIONS.filter((f) => f.coreTechniques.includes(techniqueId))
}
