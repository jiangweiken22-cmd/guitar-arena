import { apiFetch } from './client'
import { currentSessionUsername } from '../../domain/accounts'
import {
  GUITAR_FACTION_BY_ID,
  isGuitarFactionId,
  normalizeBattleManaCost,
  resolveSpiritGuitarFaction,
  type GuitarFactionId,
} from '../../domain/factions'

export type SpiritRarity = 'common' | 'rare' | 'special' | 'legendary'
export type SpiritCard = {
  id: string
  title: string
  name: string
  faction: string
  rarity: SpiritRarity
  cost: number
  attack: number
  health: number
  abilityName: string
  abilityText: string
  flavorText: string
  artPath: string
}
export type SpiritCatalog = {
  version: string
  cards: SpiritCard[]
  draw?: { price: number }
  rules: { title: string; sections: { title: string; text: string }[] }
}
export type SpiritCollection = {
  catalogVersion: string
  points: number
  cards: { sourceId: string; sourceVersion: string; spirit: SpiritCard | null }[]
}
export type SpiritDrop = {
  card: { spirit: SpiritCard }
  duplicate: boolean
  pointsCompensation: number
  points?: number
}

export const SPIRIT_REVEAL_EVENT = 'lianjita:spirit-reveal'
export function announceSpiritDrop(drop: SpiritDrop) {
  window.dispatchEvent(new CustomEvent(SPIRIT_REVEAL_EVENT, { detail: { drop, username: currentSessionUsername() } }))
}
export const fetchSpiritCatalog = (username = currentSessionUsername() ?? '') =>
  apiFetch<SpiritCatalog>('/spirit-cards/catalog', { expectedUsername: username })
export const fetchSpiritCollection = (username = currentSessionUsername() ?? '') =>
  apiFetch<SpiritCollection>('/spirit-cards', { expectedUsername: username })

export function ownedSpiritCards(collection: SpiritCollection | null): SpiritCard[] {
  const seen = new Set<string>()
  return (collection?.cards ?? []).flatMap((row) => {
    const card = row.spirit
    if (!card || row.sourceId !== `spirit:${card.id}` || row.sourceVersion !== collection?.catalogVersion || seen.has(card.id)) return []
    seen.add(card.id)
    return [card]
  })
}

/* ── v8 Guitar Faction Profile & 8-Card Battle Deck Contracts (Aligned 1:1 with server/spirit-battle.mjs) ── */

export type SpiritProfile = {
  userId?: string
  faction: GuitarFactionId
  allocatedStats: Record<string, number>
  masteredTechniqueIds: string[]
  ratedTiersByTechnique: Record<string, string>
  updatedAt?: string | null
}

export type SpiritDeckPreviewCard = {
  id: string
  title: string
  rarity: SpiritRarity
  faction: GuitarFactionId
  factionName: string
  keywordLabel: string
  cost: number
  attack: number
  health: number
  abilityName?: string
  abilityText?: string
  flavorText?: string
  artPath?: string
  isLoaner?: boolean
}

export type SpiritDeck = {
  name: string
  faction: GuitarFactionId
  activeFaction: GuitarFactionId
  cardIds: string[]
  effectiveBattleCards: SpiritDeckPreviewCard[]
  ownedSpiritCount: number
  loanerCount: number
  maxSize: number
  updatedAt?: string | null
}

function normalizeFaction(raw: unknown, fallback: GuitarFactionId = 'fingerstyle'): GuitarFactionId {
  return isGuitarFactionId(raw) ? raw : fallback
}

function pickNonEmptyString(...values: unknown[]): string {
  for (const val of values) {
    if (typeof val === 'string' && val.trim().length > 0) return val.trim()
  }
  return ''
}

function pickFiniteNumber(...values: unknown[]): number | undefined {
  for (const val of values) {
    if (val === null || val === undefined || val === '') continue
    const num = Number(val)
    if (Number.isFinite(num)) return num
  }
  return undefined
}

function normalizeStats(raw: unknown): Record<string, number> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {}
  const out: Record<string, number> = {}
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const num = Number(v)
    if (Number.isFinite(num) && num >= 0) out[k] = Math.round(num)
  }
  if (Object.hasOwn(out, 'courage') || Object.hasOwn(out, 'expression')) {
    const unified = Math.max(out.courage ?? 0, out.expression ?? 0)
    out.courage = unified
    out.expression = unified
  }
  return out
}

function fallbackSpiritCardFromRaw(
  raw: Record<string, unknown>,
  fallbackId = 'spirit-001',
  options?: { preferBaseStats?: boolean },
): SpiritCard {
  const nested = (
    raw.card && typeof raw.card === 'object'
      ? raw.card
      : raw.spirit && typeof raw.spirit === 'object'
        ? raw.spirit
        : raw
  ) as Record<string, unknown>
  const rawId = pickNonEmptyString(nested.cardId, nested.id, raw.cardId, raw.id, fallbackId)
  const id = rawId.startsWith('spirit:') ? rawId.slice(7) : rawId
  const explicitFaction = pickNonEmptyString(nested.factionId, nested.faction, raw.factionId, raw.faction) || undefined
  const faction = resolveSpiritGuitarFaction(id, explicitFaction)
  const meta = GUITAR_FACTION_BY_ID[faction]
  const rarityRaw = pickNonEmptyString(nested.rarity, raw.rarity, 'common')
  const rarity: SpiritRarity = (['common', 'rare', 'special', 'legendary'] as const).includes(rarityRaw as SpiritRarity)
    ? (rarityRaw as SpiritRarity)
    : 'common'
  const title = pickNonEmptyString(nested.title, nested.name, raw.title, raw.name, '琴灵伙伴')
  const preferBase = Boolean(options?.preferBaseStats)
  const resolvedCost = preferBase
    ? pickFiniteNumber(nested.baseCost, raw.baseCost, nested.cost, raw.cost) ?? 2
    : pickFiniteNumber(nested.cost, raw.cost, nested.baseCost, raw.baseCost) ?? 2
  const resolvedAttack = preferBase
    ? pickFiniteNumber(nested.baseAttack, raw.baseAttack, nested.attack, raw.attack) ?? 2
    : pickFiniteNumber(nested.attack, raw.attack, nested.baseAttack, raw.baseAttack) ?? 2
  const resolvedHealth = preferBase
    ? pickFiniteNumber(nested.baseHealth, raw.baseHealth, nested.maxHealth, raw.maxHealth, nested.health, raw.health) ?? 2
    : pickFiniteNumber(nested.health, raw.health, nested.maxHealth, raw.maxHealth, nested.baseHealth, raw.baseHealth) ?? 2
  return {
    id,
    title,
    name: pickNonEmptyString(nested.name, raw.name, title),
    faction,
    rarity,
    cost: normalizeBattleManaCost(resolvedCost),
    attack: Math.max(1, Math.round(resolvedAttack)),
    health: Math.max(1, Math.round(resolvedHealth)),
    abilityName: pickNonEmptyString(
      nested.abilityName,
      raw.abilityName,
      nested.keywordLabel,
      raw.keywordLabel,
      meta.keywordLabel,
    ),
    abilityText: pickNonEmptyString(
      nested.abilityText,
      raw.abilityText,
      nested.keywordDesc,
      raw.keywordDesc,
      meta.keywordDesc,
    ),
    flavorText: pickNonEmptyString(nested.flavorText, raw.flavorText, meta.tagline),
    artPath: pickNonEmptyString(nested.artPath, raw.artPath),
  }
}

function normalizePreviewCard(raw: unknown, index: number): SpiritDeckPreviewCard {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const card = fallbackSpiritCardFromRaw(obj, `spirit-${String(index + 1).padStart(3, '0')}`)
  const faction = resolveSpiritGuitarFaction(card.id, typeof obj.factionId === 'string' ? obj.factionId : card.faction)
  const meta = GUITAR_FACTION_BY_ID[faction]
  return {
    id: card.id,
    title: card.title,
    rarity: card.rarity,
    faction,
    factionName: typeof obj.factionName === 'string' && obj.factionName ? obj.factionName : meta.name,
    keywordLabel: typeof obj.keywordLabel === 'string' && obj.keywordLabel ? obj.keywordLabel : meta.keywordLabel,
    cost: normalizeBattleManaCost(Number(obj.effectiveCost ?? obj.cost ?? card.cost)),
    attack: Math.max(1, Number(obj.effectiveAttack ?? obj.attack ?? card.attack)),
    health: Math.max(1, Number(obj.effectiveHealth ?? obj.health ?? card.health)),
    abilityName: pickNonEmptyString(obj.abilityName, card.abilityName, meta.keywordLabel),
    abilityText: pickNonEmptyString(obj.abilityText, card.abilityText, meta.keywordDesc),
    flavorText: pickNonEmptyString(obj.flavorText, card.flavorText, meta.tagline),
    artPath: card.artPath,
    isLoaner: Boolean(obj.isLoaner),
  }
}

function normalizeProfilePayload(raw: unknown): SpiritProfile {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const inner = (obj.profile && typeof obj.profile === 'object' ? obj.profile : obj) as Record<string, unknown>
  const masteredRaw = Array.isArray(inner.masteredTechniqueIds) ? inner.masteredTechniqueIds : []
  const tiersRaw =
    inner.ratedTiersByTechnique && typeof inner.ratedTiersByTechnique === 'object'
      ? (inner.ratedTiersByTechnique as Record<string, unknown>)
      : {}
  const ratedTiersByTechnique: Record<string, string> = {}
  for (const [k, v] of Object.entries(tiersRaw)) {
    if (typeof v === 'string' && v) ratedTiersByTechnique[k] = v
  }
  return {
    userId: typeof inner.userId === 'string' ? inner.userId : undefined,
    faction: normalizeFaction(inner.faction ?? obj.faction, 'fingerstyle'),
    allocatedStats: normalizeStats(inner.allocatedStats ?? obj.allocatedStats),
    masteredTechniqueIds: masteredRaw.filter((t): t is string => typeof t === 'string'),
    ratedTiersByTechnique,
    updatedAt: typeof inner.updatedAt === 'string' ? inner.updatedAt : null,
  }
}

function normalizeDeckPayload(raw: unknown): SpiritDeck {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const inner = (obj.deck && typeof obj.deck === 'object' ? obj.deck : obj) as Record<string, unknown>
  const faction = normalizeFaction(inner.faction ?? obj.faction, 'fingerstyle')
  const activeFaction = normalizeFaction(inner.activeFaction ?? inner.faction ?? faction, faction)
  const rawIds = Array.isArray(inner.cardIds)
    ? inner.cardIds
    : Array.isArray(obj.cardIds)
      ? obj.cardIds
      : []
  const cardIds = rawIds
    .filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
    .map((id) => (id.startsWith('spirit:') ? id.slice(7) : id.trim()))
    .slice(0, 8)
  const battleRaw = Array.isArray(inner.effectiveBattleCards)
    ? inner.effectiveBattleCards
    : Array.isArray(inner.cards)
      ? inner.cards
      : []
  return {
    name:
      typeof inner.name === 'string' && inner.name.trim()
        ? inner.name.trim()
        : `${GUITAR_FACTION_BY_ID[faction].name}出战卡组`,
    faction,
    activeFaction,
    cardIds,
    effectiveBattleCards: battleRaw.slice(0, 8).map(normalizePreviewCard),
    ownedSpiritCount: Math.max(cardIds.length, Number(inner.ownedSpiritCount ?? cardIds.length)),
    loanerCount: Math.max(0, Number(inner.loanerCount ?? 0)),
    maxSize: Math.max(1, Number(inner.maxSize ?? 8)),
    updatedAt: typeof inner.updatedAt === 'string' ? inner.updatedAt : null,
  }
}

export async function fetchSpiritProfile(username = currentSessionUsername() ?? ''): Promise<SpiritProfile> {
  const raw = await apiFetch<unknown>('/spirit-cards/profile', { expectedUsername: username })
  return normalizeProfilePayload(raw)
}

export async function saveSpiritProfile(
  input: { faction: GuitarFactionId; allocatedStats?: Record<string, number> },
  username = currentSessionUsername() ?? '',
): Promise<SpiritProfile> {
  const normalizedStats =
    input.allocatedStats !== undefined
      ? (() => {
          const base = normalizeStats(input.allocatedStats)
          const courageExpr = Math.max(base.courage ?? 0, base.expression ?? 0)
          return {
            intonation: base.intonation ?? 0,
            rhythm: base.rhythm ?? 0,
            steadiness: base.steadiness ?? 0,
            courage: courageExpr,
            expression: courageExpr,
          }
        })()
      : undefined
  const raw = await apiFetch<unknown>('/spirit-cards/profile', {
    method: 'PUT',
    expectedUsername: username,
    body: {
      faction: input.faction,
      ...(normalizedStats !== undefined ? { allocatedStats: normalizedStats } : {}),
    },
  })
  return normalizeProfilePayload(raw)
}

export async function fetchSpiritDeck(username = currentSessionUsername() ?? ''): Promise<SpiritDeck> {
  const raw = await apiFetch<unknown>('/spirit-cards/deck', { expectedUsername: username })
  return normalizeDeckPayload(raw)
}

export async function saveSpiritDeck(
  input: { name?: string; faction: GuitarFactionId; cardIds: string[] },
  username = currentSessionUsername() ?? '',
): Promise<SpiritDeck> {
  const uniqueIds = [...new Set(input.cardIds.map((id) => (id.startsWith('spirit:') ? id.slice(7) : id.trim())).filter(Boolean))].slice(0, 8)
  const raw = await apiFetch<unknown>('/spirit-cards/deck', {
    method: 'PUT',
    expectedUsername: username,
    body: {
      name: input.name?.trim() || `${GUITAR_FACTION_BY_ID[input.faction].name}出战卡组`,
      faction: input.faction,
      cardIds: uniqueIds,
    },
  })
  return normalizeDeckPayload(raw)
}

/* ── v8 Hearthstone-Lite Spirit Battle Lobby & Match Contracts ── */

export type SpiritBattleStakeMode = 'points' | 'capture'

export type SpiritLobbyChallenger = {
  id: string
  displayName: string
  kind: 'friend' | 'mentor'
  isMentor: boolean
  avatarUrl?: string | null
  points: number
  musicPower: number
  ownedCount: number
  faction: GuitarFactionId
  factionName: string
  deckName: string
  deckPreview: SpiritDeckPreviewCard[]
  tagline?: string
  introLine?: string
}

export type SpiritBattleCapturedCardInfo = {
  direction: 'won' | 'lost'
  cardId: string
  title: string
  rarity: SpiritRarity
  artPath: string
  factionId: GuitarFactionId
  duplicate?: boolean
  pointsCompensation?: number
  removedFromCollection?: boolean
  transferredToOpponent?: boolean
  opponentName?: string
  card: SpiritCard
}

export type SpiritBattleRecentRecord = {
  id: string
  opponentId?: string
  opponentName: string
  opponentKind: 'friend' | 'mentor'
  stakeMode: SpiritBattleStakeMode
  outcome: 'won' | 'lost' | 'ongoing'
  pointsDelta: number
  capturedCard: SpiritBattleCapturedCardInfo | null
  createdAt: string
}

export type SpiritBattleLobby = {
  myStatus: {
    points: number
    wagerPoints: number
    ownedSpiritCount: number
    canPointsBattle: boolean
    canCaptureBattle: boolean
    activeFaction: GuitarFactionId
    factionName: string
    allocatedStats: Record<string, number>
    deckCardIds: string[]
    deckPreview: SpiritDeckPreviewCard[]
  }
  friends: SpiritLobbyChallenger[]
  mentors: SpiritLobbyChallenger[]
  recentBattles: SpiritBattleRecentRecord[]
}

export type SpiritBattleCardEntity = {
  instanceId: string
  cardId: string
  card: SpiritCard
  cost: number
  attack: number
  health: number
  maxHealth: number
  baseCost?: number
  baseAttack?: number
  baseHealth?: number
  attackBonus?: number
  healthBonus?: number
  costDiscount?: number
  canAttack: boolean
  hasTaunt: boolean
  hasShield?: boolean
  shieldCount?: number
  isFrozen?: boolean
  isSilenced?: boolean
  hasDeathrattle?: boolean
  isLoaner?: boolean
  isToken?: boolean
  keywordLabel?: string
}

export type SpiritBattleHeroState = {
  id: string
  name: string
  kind?: 'friend' | 'mentor' | 'player'
  faction: GuitarFactionId
  factionName: string
  hp: number
  maxHp: number
  mana: number
  maxMana: number
  heroPowerUsed: boolean
  heroPowerCost: number
  heroPowerName: string
  heroPowerDesc: string
  heroPowerBonus?: number
}

export type SpiritBattleSettlement = {
  winnerSide: 'player' | 'ai'
  stakeMode: SpiritBattleStakeMode
  pointsDelta: number
  currentPoints?: number
  capturedCard: SpiritBattleCapturedCardInfo | null
  summaryText: string
}

export type SpiritBattleState = {
  id: string
  opponentId: string
  opponentName: string
  opponentKind: 'friend' | 'mentor'
  stakeMode: SpiritBattleStakeMode
  wagerPoints: number
  status: 'ongoing' | 'won' | 'lost'
  winnerSide: 'player' | 'ai' | null
  turn: number
  activeSide: 'player' | 'ai'
  boardLimit: number
  cardsPlayedThisTurn: number
  playerHero: SpiritBattleHeroState
  aiHero: SpiritBattleHeroState
  playerHand: SpiritBattleCardEntity[]
  playerDeckCount: number
  playerBoard: SpiritBattleCardEntity[]
  aiHandCount: number
  aiDeckCount: number
  aiBoard: SpiritBattleCardEntity[]
  battleLog: string[]
  lastAiTurnLog: string[]
  aiTaunt: string
  modelUsed: string | null
  settlement: SpiritBattleSettlement | null
}

export type SpiritBattleActionInput =
  | {
      type: 'play_card'
      handIndex: number
      instanceId?: string
    }
  | {
      type: 'attack'
      attackerInstanceId: string
      attackerId?: string
      targetId: string
    }
  | {
      type: 'hero_power'
    }
  | {
      type: 'end_turn'
    }
  | {
      type: 'surrender'
    }

function normalizeCapturedCard(raw: unknown): SpiritBattleCapturedCardInfo | null {
  if (!raw || typeof raw !== 'object') return null
  const obj = raw as Record<string, unknown>
  const nestedCard =
    obj.card && typeof obj.card === 'object' ? (obj.card as Record<string, unknown>) : null
  const baseCard = fallbackSpiritCardFromRaw(obj, String(obj.cardId ?? 'spirit-001'), { preferBaseStats: false })
  const factionId = resolveSpiritGuitarFaction(
    baseCard.id,
    pickNonEmptyString(nestedCard?.factionId, nestedCard?.faction, obj.factionId, obj.faction, baseCard.faction),
  )
  const meta = GUITAR_FACTION_BY_ID[factionId]
  const card: SpiritCard = {
    ...baseCard,
    faction: factionId,
    cost: normalizeBattleManaCost(
      pickFiniteNumber(obj.cost, nestedCard?.cost, baseCard.cost) ?? baseCard.cost,
    ),
    attack: Math.max(
      1,
      Math.round(pickFiniteNumber(obj.attack, nestedCard?.attack, baseCard.attack) ?? baseCard.attack),
    ),
    health: Math.max(
      1,
      Math.round(pickFiniteNumber(obj.health, nestedCard?.health, baseCard.health) ?? baseCard.health),
    ),
    abilityName: pickNonEmptyString(obj.abilityName, nestedCard?.abilityName, baseCard.abilityName, meta.keywordLabel),
    abilityText: pickNonEmptyString(obj.abilityText, nestedCard?.abilityText, baseCard.abilityText, meta.keywordDesc),
    flavorText: pickNonEmptyString(obj.flavorText, nestedCard?.flavorText, baseCard.flavorText, meta.tagline),
    artPath: pickNonEmptyString(obj.artPath, nestedCard?.artPath, baseCard.artPath),
  }
  return {
    direction: obj.direction === 'lost' ? 'lost' : 'won',
    cardId: card.id,
    title: card.title,
    rarity: card.rarity,
    artPath: card.artPath,
    factionId,
    duplicate: Boolean(obj.duplicate),
    pointsCompensation: Number(obj.pointsCompensation ?? 0),
    removedFromCollection: Boolean(obj.removedFromCollection),
    transferredToOpponent: Boolean(obj.transferredToOpponent),
    opponentName: typeof obj.opponentName === 'string' ? obj.opponentName : undefined,
    card,
  }
}

function normalizeChallenger(raw: unknown, isMentorDefault = false): SpiritLobbyChallenger {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const faction = normalizeFaction(obj.activeFaction ?? obj.faction, 'fingerstyle')
  const meta = GUITAR_FACTION_BY_ID[faction]
  const rawPreview = Array.isArray(obj.deckPreview) ? obj.deckPreview : []
  const kind: 'friend' | 'mentor' = obj.kind === 'mentor' || obj.isMentor || isMentorDefault ? 'mentor' : 'friend'
  return {
    id: String(obj.id ?? 'npc:pangda-fingerstyle'),
    displayName: String(obj.displayName ?? obj.name ?? '练习伙伴'),
    kind,
    isMentor: kind === 'mentor',
    avatarUrl: typeof obj.avatarUrl === 'string' ? obj.avatarUrl : null,
    points: Math.max(0, Number(obj.points ?? 0)),
    musicPower: Math.max(0, Number(obj.musicPower ?? 0)),
    ownedCount: Math.max(0, Number(obj.ownedSpiritCount ?? obj.ownedCount ?? rawPreview.length)),
    faction,
    factionName: typeof obj.factionName === 'string' && obj.factionName ? obj.factionName : meta.name,
    deckName: typeof obj.deckName === 'string' && obj.deckName ? obj.deckName : `${meta.name}卡组`,
    deckPreview: rawPreview.slice(0, 8).map(normalizePreviewCard),
    tagline: typeof obj.tagline === 'string' ? obj.tagline : meta.tagline,
    introLine: typeof obj.introLine === 'string' ? obj.introLine : undefined,
  }
}

function normalizeLobbyPayload(raw: unknown): SpiritBattleLobby {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const myObj = (
    obj.myStatus && typeof obj.myStatus === 'object'
      ? obj.myStatus
      : obj.me && typeof obj.me === 'object'
        ? obj.me
        : {}
  ) as Record<string, unknown>
  const activeFaction = normalizeFaction(myObj.activeFaction ?? myObj.faction, 'fingerstyle')
  const meta = GUITAR_FACTION_BY_ID[activeFaction]
  const points = Math.max(0, Number(myObj.points ?? 0))
  const wagerPoints = Math.max(1, Number(myObj.wagerPoints ?? 15))
  const ownedSpiritCount = Math.max(0, Number(myObj.ownedSpiritCount ?? myObj.ownedCount ?? 0))
  const previewRaw = Array.isArray(myObj.deckPreview) ? myObj.deckPreview : []
  const deckCardIds = Array.isArray(myObj.deckCardIds)
    ? myObj.deckCardIds.filter((id): id is string => typeof id === 'string')
    : previewRaw
        .map((c) => (c && typeof c === 'object' ? String((c as Record<string, unknown>).id ?? '') : ''))
        .filter(Boolean)

  const friendsRaw = Array.isArray(obj.friends) ? obj.friends : Array.isArray(obj.opponents) ? obj.opponents : []
  const mentorsRaw = Array.isArray(obj.mentors) ? obj.mentors : []
  const recentRaw = Array.isArray(obj.recentBattles) ? obj.recentBattles : []

  return {
    myStatus: {
      points,
      wagerPoints,
      ownedSpiritCount,
      canPointsBattle: typeof myObj.canPointsBattle === 'boolean' ? myObj.canPointsBattle : points >= wagerPoints,
      canCaptureBattle: typeof myObj.canCaptureBattle === 'boolean' ? myObj.canCaptureBattle : ownedSpiritCount > 0,
      activeFaction,
      factionName: typeof myObj.factionName === 'string' && myObj.factionName ? myObj.factionName : meta.name,
      allocatedStats: normalizeStats(myObj.allocatedStats),
      deckCardIds,
      deckPreview: previewRaw.slice(0, 8).map(normalizePreviewCard),
    },
    friends: friendsRaw.map((item) => normalizeChallenger(item, false)),
    mentors: mentorsRaw.map((item) => normalizeChallenger(item, true)),
    recentBattles: recentRaw.slice(0, 12).map((item, idx) => {
      const r = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>
      const statusStr = String(r.status ?? 'finished')
      const winnerSide = String(r.winnerSide ?? '')
      const outcome: 'won' | 'lost' | 'ongoing' =
        statusStr === 'ongoing' ? 'ongoing' : winnerSide === 'player' ? 'won' : 'lost'
      return {
        id: String(r.id ?? `battle-${idx}`),
        opponentId: typeof r.opponentId === 'string' ? r.opponentId : undefined,
        opponentName: String(r.opponentName ?? '练习伙伴'),
        opponentKind: r.opponentKind === 'mentor' ? 'mentor' : 'friend',
        stakeMode: r.stakeMode === 'capture' || r.stakeMode === 'card_capture' ? 'capture' : 'points',
        outcome,
        pointsDelta: Number(r.pointsDelta ?? 0),
        capturedCard: normalizeCapturedCard(r.capturedCard),
        createdAt: String(r.createdAt ?? ''),
      }
    }),
  }
}

function normalizeBattleEntity(raw: unknown, idx: number): SpiritBattleCardEntity {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const card = fallbackSpiritCardFromRaw(obj, `spirit-${String(idx + 1).padStart(3, '0')}`, { preferBaseStats: true })
  const faction = resolveSpiritGuitarFaction(card.id, typeof obj.factionId === 'string' ? obj.factionId : card.faction)
  const cost = normalizeBattleManaCost(Number(obj.cost ?? card.cost))
  const attack = Math.max(0, Number(obj.attack ?? card.attack))
  const maxHealth = Math.max(1, Number(obj.maxHealth ?? obj.health ?? card.health))
  const health = Math.max(0, Number(obj.health ?? maxHealth))
  const baseCost = pickFiniteNumber(obj.baseCost)
  const baseAttack = pickFiniteNumber(obj.baseAttack)
  const baseHealth = pickFiniteNumber(obj.baseHealth)
  const attackBonus = pickFiniteNumber(obj.attackBonus)
  const healthBonus = pickFiniteNumber(obj.healthBonus)
  const costDiscount = pickFiniteNumber(obj.costDiscount)
  const canAttack = Boolean(obj.canAttack)
  const silenced = Boolean(obj.silenced ?? obj.isSilenced)
  const innateGuard = !silenced && /(?:^|[。；\s])守护/.test(card.abilityText ?? '')
  const hasTaunt =
    typeof obj.taunt === 'boolean'
      ? obj.taunt
      : typeof obj.hasTaunt === 'boolean'
        ? obj.hasTaunt
        : faction === 'bass' || innateGuard
  const shieldCount = Math.max(0, Math.round(Number(obj.shield ?? obj.shieldCount ?? (obj.hasShield ? 1 : 0)) || 0))
  const frozenTurns = Math.max(0, Math.round(Number(obj.frozenTurns ?? (obj.isFrozen ? 1 : 0)) || 0))
  const hasDeathrattle = !silenced && /离场：/.test(card.abilityText ?? '')
  return {
    instanceId: String(obj.instanceId ?? `${card.id}-${idx}`),
    cardId: card.id,
    card: {
      ...card,
      cost: baseCost !== undefined ? normalizeBattleManaCost(baseCost) : cost,
      attack: baseAttack !== undefined ? Math.max(1, Math.round(baseAttack)) : attack,
      health: baseHealth !== undefined ? Math.max(1, Math.round(baseHealth)) : maxHealth,
    },
    cost,
    attack,
    health,
    maxHealth,
    ...(baseCost !== undefined ? { baseCost: normalizeBattleManaCost(baseCost) } : {}),
    ...(baseAttack !== undefined ? { baseAttack: Math.max(1, Math.round(baseAttack)) } : {}),
    ...(baseHealth !== undefined ? { baseHealth: Math.max(1, Math.round(baseHealth)) } : {}),
    ...(attackBonus !== undefined ? { attackBonus: Math.max(0, Math.round(attackBonus)) } : {}),
    ...(healthBonus !== undefined ? { healthBonus: Math.max(0, Math.round(healthBonus)) } : {}),
    ...(costDiscount !== undefined ? { costDiscount: Math.max(0, Math.round(costDiscount)) } : {}),
    canAttack,
    hasTaunt,
    hasShield: shieldCount > 0,
    shieldCount,
    isFrozen: frozenTurns > 0,
    isSilenced: silenced,
    hasDeathrattle,
    isLoaner: Boolean(obj.isLoaner),
    isToken: Boolean(obj.isToken),
    keywordLabel: typeof obj.keywordLabel === 'string' ? obj.keywordLabel : GUITAR_FACTION_BY_ID[faction].keywordLabel,
  }
}

function normalizeHeroState(raw: unknown, fallbackName: string): SpiritBattleHeroState {
  const obj = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const faction = normalizeFaction(obj.faction, 'fingerstyle')
  const meta = GUITAR_FACTION_BY_ID[faction]
  const heroPowerBonus = pickFiniteNumber(obj.heroPowerBonus)
  return {
    id: String(obj.id ?? fallbackName),
    name: String(obj.name ?? obj.displayName ?? fallbackName),
    kind: obj.kind === 'mentor' ? 'mentor' : obj.kind === 'friend' ? 'friend' : 'player',
    faction,
    factionName: typeof obj.factionName === 'string' && obj.factionName ? obj.factionName : meta.name,
    hp: Math.max(0, Number(obj.hp ?? 20)),
    maxHp: Math.max(1, Number(obj.maxHp ?? 20)),
    mana: Math.max(0, Math.min(6, Number(obj.mana ?? 0))),
    maxMana: Math.max(0, Math.min(6, Number(obj.maxMana ?? 0))),
    heroPowerUsed: Boolean(obj.heroPowerUsed),
    heroPowerCost: Math.max(1, Number(obj.heroPowerCost ?? meta.heroPowerCost)),
    heroPowerName: typeof obj.heroPowerName === 'string' && obj.heroPowerName ? obj.heroPowerName : meta.heroPowerName,
    heroPowerDesc: typeof obj.heroPowerDesc === 'string' && obj.heroPowerDesc ? obj.heroPowerDesc : meta.heroPowerDesc,
    ...(heroPowerBonus !== undefined && heroPowerBonus > 0 ? { heroPowerBonus: Math.round(heroPowerBonus) } : {}),
  }
}

export function normalizeSpiritBattlePayload(raw: unknown): SpiritBattleState {
  const root = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const battleObj = (root.battle && typeof root.battle === 'object' ? root.battle : root) as Record<string, unknown>
  const stateObj = (
    battleObj.state && typeof battleObj.state === 'object' ? battleObj.state : battleObj
  ) as Record<string, unknown>

  const stakeMode: SpiritBattleStakeMode =
    battleObj.stakeMode === 'capture' || battleObj.stakeMode === 'card_capture' ? 'capture' : 'points'
  const wagerPoints = Math.max(1, Number(battleObj.wagerPoints ?? 15))
  const playerHero = normalizeHeroState(stateObj.playerHero, '我方琴师')
  const aiHero = normalizeHeroState(stateObj.aiHero, String(battleObj.opponentName ?? '对手琴师'))

  const winnerSideRaw = String(battleObj.winnerSide ?? (stateObj.settlement as Record<string, unknown> | undefined)?.winnerSide ?? '')
  const winnerSide: 'player' | 'ai' | null =
    winnerSideRaw === 'player' ? 'player' : winnerSideRaw === 'ai' || winnerSideRaw === 'opponent' ? 'ai' : null

  let status: 'ongoing' | 'won' | 'lost' = 'ongoing'
  if (battleObj.status === 'finished' || winnerSide) {
    status = winnerSide === 'player' ? 'won' : 'lost'
  } else if (aiHero.hp <= 0 && playerHero.hp > 0) {
    status = 'won'
  } else if (playerHero.hp <= 0) {
    status = 'lost'
  }

  const rawSettle = (battleObj.settlement ?? stateObj.settlement ?? root.settlement) as Record<string, unknown> | null | undefined
  let settlement: SpiritBattleSettlement | null = null
  if (rawSettle && typeof rawSettle === 'object') {
    const settleWinner: 'player' | 'ai' = rawSettle.winnerSide === 'player' ? 'player' : 'ai'
    const capturedCard = normalizeCapturedCard(rawSettle.capturedCard ?? battleObj.capturedCard)
    const pointsDelta = Number(rawSettle.pointsDelta ?? battleObj.pointsDelta ?? 0)
    settlement = {
      winnerSide: settleWinner,
      stakeMode,
      pointsDelta,
      currentPoints: Number.isFinite(Number(rawSettle.currentPoints)) ? Number(rawSettle.currentPoints) : undefined,
      capturedCard,
      summaryText:
        typeof rawSettle.summaryText === 'string' && rawSettle.summaryText
          ? rawSettle.summaryText
          : settleWinner === 'player'
            ? capturedCard
              ? `恭喜获胜！成功缴获精灵卡【${capturedCard.title}】！`
              : `恭喜获胜！赢得 +${pointsDelta} 练琴积分！`
            : capturedCard
              ? `本局惜败，精灵卡【${capturedCard.title}】被对手缴获了！`
              : `本局惜败，扣除 ${Math.abs(pointsDelta)} 积分！`,
    }
  }

  const playerHandRaw = Array.isArray(stateObj.playerHand) ? stateObj.playerHand : []
  const playerBoardRaw = Array.isArray(stateObj.playerBoard) ? stateObj.playerBoard : []
  const aiBoardRaw = Array.isArray(stateObj.aiBoard) ? stateObj.aiBoard : []
  const battleLog = Array.isArray(stateObj.battleLog)
    ? stateObj.battleLog.filter((item): item is string => typeof item === 'string')
    : []
  const lastAiTurnLog = Array.isArray(stateObj.lastAiTurnLog)
    ? stateObj.lastAiTurnLog.filter((item): item is string => typeof item === 'string')
    : []

  return {
    id: String(battleObj.id ?? 'battle-live'),
    opponentId: String(battleObj.opponentId ?? aiHero.id),
    opponentName: String(battleObj.opponentName ?? aiHero.name),
    opponentKind: battleObj.opponentKind === 'mentor' ? 'mentor' : 'friend',
    stakeMode,
    wagerPoints,
    status,
    winnerSide,
    turn: Math.max(1, Number(stateObj.turn ?? 1)),
    activeSide: stateObj.activeSide === 'ai' ? 'ai' : 'player',
    boardLimit: Math.max(1, Number(stateObj.boardLimit ?? 4)),
    cardsPlayedThisTurn: Math.max(0, Number(stateObj.cardsPlayedThisTurn ?? 0)),
    playerHero,
    aiHero,
    playerHand: playerHandRaw.map(normalizeBattleEntity),
    playerDeckCount: Math.max(0, Number(stateObj.playerDeckCount ?? 0)),
    playerBoard: playerBoardRaw.slice(0, 4).map(normalizeBattleEntity),
    aiHandCount: Math.max(0, Number(stateObj.aiHandCount ?? 0)),
    aiDeckCount: Math.max(0, Number(stateObj.aiDeckCount ?? 0)),
    aiBoard: aiBoardRaw.slice(0, 4).map(normalizeBattleEntity),
    battleLog,
    lastAiTurnLog,
    aiTaunt:
      typeof stateObj.aiTaunt === 'string' && stateObj.aiTaunt.trim()
        ? stateObj.aiTaunt.trim()
        : `${aiHero.name}调好了琴弦，准备接招吧！`,
    modelUsed: typeof battleObj.modelUsed === 'string' ? battleObj.modelUsed : null,
    settlement,
  }
}

export async function fetchBattleLobby(username = currentSessionUsername() ?? ''): Promise<SpiritBattleLobby> {
  const raw = await apiFetch<unknown>('/spirit-battles/lobby', { expectedUsername: username })
  return normalizeLobbyPayload(raw)
}

export async function startSpiritBattle(
  input: { opponentId: string; stakeMode: SpiritBattleStakeMode | 'card_capture' },
  username = currentSessionUsername() ?? '',
): Promise<SpiritBattleState> {
  const normalizedStake: SpiritBattleStakeMode = input.stakeMode === 'points' ? 'points' : 'capture'
  const raw = await apiFetch<unknown>('/spirit-battles/start', {
    method: 'POST',
    expectedUsername: username,
    body: {
      opponentId: input.opponentId,
      stakeMode: normalizedStake,
    },
  })
  return normalizeSpiritBattlePayload(raw)
}

export async function sendSpiritBattleAction(
  battleId: string,
  action: SpiritBattleActionInput,
  username = currentSessionUsername() ?? '',
): Promise<SpiritBattleState> {
  const raw = await apiFetch<unknown>(`/spirit-battles/${encodeURIComponent(battleId)}/action`, {
    method: 'POST',
    expectedUsername: username,
    body: action,
  })
  return normalizeSpiritBattlePayload(raw)
}
