import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { BookOpen, Compass, Layers, Medal, Printer, Save, SlidersHorizontal, Sparkles, Swords, Wand2, Zap } from 'lucide-react'
import { currentSessionUsername } from '../../domain/accounts'
import {
  computeSpiritCombatBuff,
  GUITAR_FACTION_BY_ID,
  GUITAR_FACTIONS,
  resolveSpiritGuitarFaction,
  type GuitarFactionId,
} from '../../domain/factions'
import {
  computeHeroPowerBonus,
  mergeAllocatedStats,
  readActiveFaction,
  subscribeActiveFaction,
  writeActiveFaction,
} from '../../domain/factionStorage'
import type { Progress } from '../../domain/progress'
import { TECHNIQUES } from '../../domain/skills'
import { loadMySkillRatings } from '../../domain/skillRating'
import { apiFetch, ApiError } from '../../lib/api/client'
import { requestProgressResync } from '../../lib/api/progressSync'
import {
  announceSpiritDrop,
  fetchSpiritCatalog,
  fetchSpiritCollection,
  fetchSpiritDeck,
  fetchSpiritProfile,
  ownedSpiritCards,
  saveSpiritDeck,
  saveSpiritProfile,
  type SpiritCard,
  type SpiritCatalog,
  type SpiritCollection,
  type SpiritDrop,
} from '../../lib/api/spiritCards'
import {
  SPIRIT_LINEAGES,
  resolveSpiritLineageId,
  resolveSpiritLineageMeta,
  type SpiritLineageId,
} from '../../domain/spiritLore'
import { randomId } from '../../lib/randomId'
import { CollectionAlbum } from '../collection/CollectionAlbum'
import { SpiritCardDossierModal } from './SpiritCardDossierModal'
import { GuitarFactionCrestSvg, SpiritCardFace, spiritRarityLabel } from './SpiritCardFace'

export type SpiritVaultTab = 'catalog' | 'deck' | 'summon' | 'memorial'
export const SPIRIT_INITIAL_TAB_KEY = 'lianjita:spirit-initial-tab'

type EmpowermentSimPreset = 'real' | 'B' | 'A' | 'S'

const TIER_RANK: Record<string, number> = { D: 1, C: 2, B: 3, A: 4, S: 5 }

const SIM_PRESET_CONFIG: Record<
  Exclude<EmpowermentSimPreset, 'real'>,
  {
    label: string
    labelEn: string
    tier: 'B' | 'A' | 'S'
    stats: { rhythm: number; steadiness: number; intonation: number; courage: number; expression: number }
  }
> = {
  B: {
    label: '模拟 B 级',
    labelEn: 'Sim B-Tier',
    tier: 'B',
    stats: { rhythm: 2, steadiness: 2, intonation: 2, courage: 3, expression: 3 },
  },
  A: {
    label: '模拟 A 级',
    labelEn: 'Sim A-Tier',
    tier: 'A',
    stats: { rhythm: 4, steadiness: 4, intonation: 3, courage: 6, expression: 6 },
  },
  S: {
    label: '模拟 S 级',
    labelEn: 'Sim S-Tier',
    tier: 'S',
    stats: { rhythm: 6, steadiness: 6, intonation: 5, courage: 9, expression: 9 },
  },
}

export type SpiritCardsHubProps = {
  onBack?: () => void
  onView?: (view: any) => void
  initialTab?: SpiritVaultTab
  progress?: Progress
}

type Snapshot = { catalog: SpiritCatalog; collection: SpiritCollection }
type PendingDraw = { key: string; catalogVersion: string }

function readSaved<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? 'null') as T | null
  } catch {
    return null
  }
}

function save(key: string, value: unknown) {
  try {
    if (value === null) localStorage.removeItem(key)
    else localStorage.setItem(key, JSON.stringify(value))
  } catch {
    /* Storage may be unavailable; server remains authoritative. */
  }
}

function readSavedDeck(key: string): string[] {
  const saved = readSaved<unknown>(key)
  if (!Array.isArray(saved)) return []
  return [...new Set(saved.filter((id): id is string => typeof id === 'string' && id.length > 0))].slice(0, 8)
}

function consumeInitialTab(explicit?: SpiritVaultTab): SpiritVaultTab {
  if (explicit) return explicit
  try {
    const raw = sessionStorage.getItem(SPIRIT_INITIAL_TAB_KEY)
    if (raw) {
      sessionStorage.removeItem(SPIRIT_INITIAL_TAB_KEY)
      if (raw === 'catalog' || raw === 'deck' || raw === 'summon' || raw === 'memorial') return raw
    }
  } catch {
    /* ignore */
  }
  return 'catalog'
}

export function SpiritCardsHub({
  onBack,
  onView,
  initialTab,
  progress,
}: SpiritCardsHubProps = {}) {
  const { i18n } = useTranslation()
  const english = i18n.language.startsWith('en')
  const text = (zh: string, en: string) => (english ? en : zh)
  const username = currentSessionUsername() ?? ''
  const cacheKey = `lianjita:spirit:${username}`
  const pendingKey = `${cacheKey}:pending`
  const deckKey = `tingxian-spirit-deck:${username || 'guest'}`

  const [vaultTab, setVaultTab] = useState<SpiritVaultTab>(() => consumeInitialTab(initialTab))
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [cached, setCached] = useState(false)
  const [loading, setLoading] = useState(true)
  const [busy, setBusy] = useState(false)
  const [deckSaving, setDeckSaving] = useState(false)
  const [deckNotice, setDeckNotice] = useState('')
  const [error, setError] = useState('')
  const [pending, setPending] = useState<PendingDraw | null>(() => readSaved(pendingKey))

  const [activeFaction, setActiveFaction] = useState<GuitarFactionId>(() => readActiveFaction(username) ?? 'fingerstyle')
  const [allocatedStats, setAllocatedStats] = useState<Record<string, number>>(() =>
    mergeAllocatedStats(progress?.allocatedStats, null),
  )
  const [masteredTechniqueIds, setMasteredTechniqueIds] = useState<string[]>([])
  const [ratedTiersByTechnique, setRatedTiersByTechnique] = useState<Record<string, string>>({})
  const [simPreset, setSimPreset] = useState<EmpowermentSimPreset>('real')
  const [empowerInfoOpen, setEmpowerInfoOpen] = useState(false)
  const [factionInfoOpen, setFactionInfoOpen] = useState(false)

  const navigateTo = useCallback(
    (view: string) => {
      if (onView) {
        onView(view)
      } else if (typeof window !== 'undefined') {
        window.location.hash = `#${view}`
      }
    },
    [onView],
  )

  useEffect(() => {
    const saved = readActiveFaction(username)
    if (saved) setActiveFaction(saved)
    return subscribeActiveFaction(username, (nextFaction) => {
      setActiveFaction(nextFaction)
    })
  }, [username])

  useEffect(() => {
    if (progress?.allocatedStats) {
      setAllocatedStats((prev) => mergeAllocatedStats(progress.allocatedStats, prev))
    }
  }, [progress?.allocatedStats])

  const [ownership, setOwnership] = useState<'all' | 'owned' | 'locked'>('all')
  const [rarity, setRarity] = useState('')
  const [factionFilter, setFactionFilter] = useState<'' | GuitarFactionId>('')
  const [lineageFilter, setLineageFilter] = useState<'' | SpiritLineageId>('')
  const [search, setSearch] = useState('')

  const [deckName, setDeckName] = useState('主力出战卡组')
  const [deck, setDeck] = useState<string[]>(() => readSavedDeck(deckKey))
  const [lastDrop, setLastDrop] = useState<SpiritDrop | null>(null)

  const [detail, setDetail] = useState<SpiritCard | null>(null)
  const [rulesOpen, setRulesOpen] = useState(false)
  const [printSide, setPrintSide] = useState<'fronts' | 'backs' | 'both'>('both')
  const [printRules, setPrintRules] = useState(true)

  useEffect(() => {
    if (initialTab) setVaultTab(initialTab)
  }, [initialTab])

  const dialogRef = useRef<HTMLElement>(null)
  useEffect(() => {
    if (!rulesOpen) return
    const previous = document.activeElement as HTMLElement | null
    dialogRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setRulesOpen(false)
      }
      if (event.key !== 'Tab') return
      const buttons = dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
      if (!buttons?.length) return
      const first = buttons[0]
      const last = buttons[buttons.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      previous?.focus()
    }
  }, [rulesOpen])

  const mounted = useRef(true)
  const locked = useRef(false)
  const valid = () => mounted.current && currentSessionUsername() === username

  const persistDeckToServer = useCallback(
    async (nextIds: string[], nextFaction: GuitarFactionId, nextName: string) => {
      save(deckKey, nextIds)
      if (!nextIds.length) return
      setDeckSaving(true)
      try {
        const savedDeck = await saveSpiritDeck(
          {
            name: nextName,
            faction: nextFaction,
            cardIds: nextIds,
          },
          username,
        )
        if (mounted.current && currentSessionUsername() === username) {
          setDeck(savedDeck.cardIds)
          save(deckKey, savedDeck.cardIds)
          setDeckNotice(text('✓ 出战卡组已云端同步保存', '✓ Battle deck synced to cloud'))
        }
      } catch {
        if (mounted.current && currentSessionUsername() === username) {
          setDeckNotice(text('已保存在本机（联网后自动同步）', 'Saved locally'))
        }
      } finally {
        if (mounted.current && currentSessionUsername() === username) setDeckSaving(false)
      }
    },
    [deckKey, username, english],
  )

  const refresh = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [catalog, collection] = await Promise.all([fetchSpiritCatalog(username), fetchSpiritCollection(username)])
      if (!mounted.current || currentSessionUsername() !== username) return
      if (!Array.isArray(catalog.cards) || !Array.isArray(collection.cards) || catalog.version !== collection.catalogVersion) {
        throw new Error(text('卡库已更新，请重新加载。', 'The catalog changed. Please reload.'))
      }
      const next = { catalog, collection }
      setSnapshot(next)
      save(cacheKey, next)
      setCached(false)

      // Hydrate v8 Guitar Faction profile, skill ratings & 8-card battle deck (non-blocking if offline)
      void Promise.allSettled([fetchSpiritProfile(username), fetchSpiritDeck(username), loadMySkillRatings()]).then(
        ([profRes, deckRes, localRatingsRes]) => {
          if (!mounted.current || currentSessionUsername() !== username) return
          if (profRes.status === 'fulfilled') {
            const localSavedFaction = readActiveFaction(username)
            if (profRes.value.updatedAt || !localSavedFaction) {
              setActiveFaction(profRes.value.faction)
              if (localSavedFaction !== profRes.value.faction) {
                writeActiveFaction(username, profRes.value.faction)
              }
            }
            setAllocatedStats((prev) =>
              mergeAllocatedStats(mergeAllocatedStats(progress?.allocatedStats, prev), profRes.value.allocatedStats),
            )
            setMasteredTechniqueIds(profRes.value.masteredTechniqueIds)
            setRatedTiersByTechnique((prev) => ({ ...prev, ...profRes.value.ratedTiersByTechnique }))
          }
          if (localRatingsRes.status === 'fulfilled') {
            const localTiers: Record<string, string> = {}
            for (const [techId, rating] of Object.entries(localRatingsRes.value)) {
              if (rating?.tier) localTiers[techId] = rating.tier
            }
            if (Object.keys(localTiers).length > 0) {
              setRatedTiersByTechnique((prev) => ({ ...localTiers, ...prev }))
            }
          }
          if (deckRes.status === 'fulfilled') {
            setDeckName(deckRes.value.name)
            if (deckRes.value.cardIds.length > 0) {
              setDeck(deckRes.value.cardIds)
              save(deckKey, deckRes.value.cardIds)
            }
          }
        },
      )
    } catch (cause) {
      if (!mounted.current || currentSessionUsername() !== username) return
      const saved = cause instanceof ApiError && [401, 403].includes(cause.status) ? null : readSaved<Snapshot>(cacheKey)
      setSnapshot(saved)
      setCached(true)
      setError(cause instanceof Error ? cause.message : text('暂时没连上，请重试。', 'Unable to connect. Please retry.'))
    } finally {
      if (mounted.current && currentSessionUsername() === username) setLoading(false)
    }
  }, [username, cacheKey, deckKey, english, progress?.allocatedStats])

  useEffect(() => {
    mounted.current = true
    setSnapshot(null)
    setDeck(readSavedDeck(deckKey))
    setDetail(null)
    setPending(readSaved(pendingKey))
    void refresh()
    window.addEventListener('online', refresh)
    return () => {
      mounted.current = false
      window.removeEventListener('online', refresh)
    }
  }, [refresh, pendingKey, deckKey])

  const localMasteredFromProgress = useMemo(() => {
    const set = new Set<string>(masteredTechniqueIds)
    if (progress) {
      for (const techId of progress.craftedTechniqueIds ?? []) set.add(techId)
      for (const [techId, keys] of Object.entries(progress.passedScoreKeysByTechnique ?? {})) {
        if ((keys?.length ?? 0) >= 3) set.add(techId)
      }
    }
    return [...set]
  }, [masteredTechniqueIds, progress])

  const realAllocatedStats = useMemo(
    () => mergeAllocatedStats(progress?.allocatedStats, allocatedStats),
    [progress?.allocatedStats, allocatedStats],
  )

  const effectiveAllocatedStats = useMemo(() => {
    if (simPreset === 'real') return realAllocatedStats
    return mergeAllocatedStats(realAllocatedStats, SIM_PRESET_CONFIG[simPreset].stats)
  }, [simPreset, realAllocatedStats])

  const effectiveMasteredTechniqueIds = useMemo(() => {
    if (simPreset === 'real') return localMasteredFromProgress
    return TECHNIQUES.map((t) => t.id)
  }, [simPreset, localMasteredFromProgress])

  const effectiveRatedTiers = useMemo(() => {
    if (simPreset === 'real') return ratedTiersByTechnique
    const simTier = SIM_PRESET_CONFIG[simPreset].tier
    const next: Record<string, string> = { ...ratedTiersByTechnique }
    for (const tech of TECHNIQUES) {
      const existing = next[tech.id]
      if (!existing || (TIER_RANK[simTier] ?? 0) > (TIER_RANK[existing] ?? 0)) {
        next[tech.id] = simTier
      }
    }
    return next
  }, [simPreset, ratedTiersByTechnique])

  const buffOptions = useMemo(
    () => ({
      activeFaction,
      allocatedStats: effectiveAllocatedStats,
      masteredTechniqueIds: effectiveMasteredTechniqueIds,
      ratedTiersByTechnique: effectiveRatedTiers,
    }),
    [activeFaction, effectiveAllocatedStats, effectiveMasteredTechniqueIds, effectiveRatedTiers],
  )

  const empowermentSummary = useMemo(() => {
    const rhythmPts = effectiveAllocatedStats.rhythm
    const steadinessPts = effectiveAllocatedStats.steadiness
    const intonationPts = effectiveAllocatedStats.intonation
    const courageExprPts = Math.max(effectiveAllocatedStats.courage, effectiveAllocatedStats.expression)
    return {
      rhythmPts,
      steadinessPts,
      intonationPts,
      courageExprPts,
      atkBonus: Math.min(3, Math.floor((rhythmPts + 1) / 2)),
      hpBonus: Math.min(3, Math.floor((steadinessPts + 1) / 2)),
      costDiscount: intonationPts >= 3 ? 1 : 0,
      heroPowerBonus: computeHeroPowerBonus(effectiveAllocatedStats),
      masteredCount: effectiveMasteredTechniqueIds.length,
      totalTechniques: TECHNIQUES.length,
    }
  }, [effectiveAllocatedStats, effectiveMasteredTechniqueIds])

  const owned = useMemo(() => ownedSpiritCards(snapshot?.collection ?? null), [snapshot])
  const ownedIds = useMemo(() => new Set(owned.map((card) => card.id)), [owned])
  const selectedDeckCards = useMemo(
    () => deck.flatMap((id) => owned.find((card) => card.id === id) ?? []).slice(0, 8),
    [deck, owned],
  )
  const selectedDeckIds = useMemo(() => new Set(selectedDeckCards.map((c) => c.id)), [selectedDeckCards])

  const matched = useMemo(() => {
    const query = search.trim().toLowerCase()
    return (snapshot?.catalog.cards ?? []).filter((card) => {
      if (ownership === 'owned' && !ownedIds.has(card.id)) return false
      if (ownership === 'locked' && ownedIds.has(card.id)) return false
      if (rarity && card.rarity !== rarity) return false
      const cardFaction = resolveSpiritGuitarFaction(card.id, card.faction)
      if (factionFilter && cardFaction !== factionFilter) return false
      const cardLineage = resolveSpiritLineageId(card.id)
      if (lineageFilter && cardLineage !== lineageFilter) return false
      if (query) {
        const buff = computeSpiritCombatBuff(card, buffOptions)
        const linMeta = resolveSpiritLineageMeta(card.id)
        const hay = `${card.title} ${card.abilityName} ${card.abilityText} ${card.flavorText} ${buff.factionMeta.name} ${buff.factionMeta.keywordLabel} ${linMeta.name} ${linMeta.nameEn} ${buff.linkedTechnique.name}`.toLowerCase()
        if (!hay.includes(query)) return false
      }
      return true
    })
  }, [snapshot, ownership, ownedIds, rarity, factionFilter, lineageFilter, search, buffOptions])

  const filtered = useMemo(
    () =>
      [...matched].sort((a, b) => {
        if (ownership === 'all') {
          const ownedDiff = Number(ownedIds.has(b.id)) - Number(ownedIds.has(a.id))
          if (ownedDiff !== 0) return ownedDiff
        }
        const orderA = (a as SpiritCard & { order?: number }).order ?? Number(a.id.match(/\d+$/)?.[0] ?? 0)
        const orderB = (b as SpiritCard & { order?: number }).order ?? Number(b.id.match(/\d+$/)?.[0] ?? 0)
        return orderA - orderB || a.id.localeCompare(b.id)
      }),
    [matched, ownership, ownedIds],
  )

  // Deck Analytics: Average Mana Curve (1..6) & Total Guitar Skill Buffs
  const deckAnalytics = useMemo(() => {
    const curve = [0, 0, 0, 0, 0, 0]
    let totalCost = 0
    let totalAtkBonus = 0
    let totalHpBonus = 0
    let factionMatchCount = 0
    for (const card of selectedDeckCards) {
      const buff = computeSpiritCombatBuff(card, buffOptions)
      const bucket = Math.max(1, Math.min(6, buff.effectiveCost)) - 1
      curve[bucket] += 1
      totalCost += buff.effectiveCost
      totalAtkBonus += buff.attackBonus
      totalHpBonus += buff.healthBonus
      if (buff.factionId === activeFaction) factionMatchCount += 1
    }
    const maxBucket = Math.max(1, ...curve)
    const avgCost = selectedDeckCards.length > 0 ? (totalCost / selectedDeckCards.length).toFixed(1) : '0.0'
    return { curve, maxBucket, avgCost, totalAtkBonus, totalHpBonus, factionMatchCount }
  }, [selectedDeckCards, buffOptions, activeFaction])

  async function handleSelectFaction(nextFaction: GuitarFactionId) {
    setActiveFaction(nextFaction)
    writeActiveFaction(username, nextFaction)
    setDeckNotice('')
    try {
      const prof = await saveSpiritProfile({ faction: nextFaction, allocatedStats: realAllocatedStats }, username)
      if (valid()) {
        setActiveFaction(prof.faction)
        writeActiveFaction(username, prof.faction)
        setAllocatedStats((prev) => mergeAllocatedStats(mergeAllocatedStats(realAllocatedStats, prev), prof.allocatedStats))
        setDeckNotice(
          text(
            `✓ 已切换主修阵营为【${GUITAR_FACTION_BY_ID[prof.faction].name}】！同阵营卡牌已激活属性点共鸣`,
            `✓ Active faction switched to ${GUITAR_FACTION_BY_ID[prof.faction].nameEn}`,
          ),
        )
        if (selectedDeckCards.length > 0) {
          void persistDeckToServer(
            selectedDeckCards.map((c) => c.id),
            prof.faction,
            deckName,
          )
        }
      }
    } catch {
      /* offline local fallback kept */
    }
  }

  function toggleCardInDeck(card: SpiritCard) {
    if (!ownedIds.has(card.id)) return
    setDeckNotice('')
    const currentValid = selectedDeckCards.map((c) => c.id)
    let next: string[]
    if (currentValid.includes(card.id)) {
      next = currentValid.filter((id) => id !== card.id)
    } else {
      if (currentValid.length >= 8) {
        setDeckNotice(text('出战卡组最多编入 8 张战卡，请先移出一张再替换～', 'Battle deck holds up to 8 cards. Remove one first!'))
        return
      }
      next = [...currentValid, card.id]
    }
    setDeck(next)
    void persistDeckToServer(next, activeFaction, deckName)
  }

  function autoBuildFactionDeck() {
    if (owned.length === 0) {
      setDeckNotice(text('还没有已拥有的战卡，快去召唤或打卡开宝箱吧！', 'Collect your first Spirit Card to build a deck!'))
      return
    }
    const scored = [...owned].sort((a, b) => {
      const buffA = computeSpiritCombatBuff(a, buffOptions)
      const buffB = computeSpiritCombatBuff(b, buffOptions)
      const matchDiff = Number(buffB.factionId === activeFaction) - Number(buffA.factionId === activeFaction)
      if (matchDiff !== 0) return matchDiff
      const bonusA = buffA.attackBonus + buffA.healthBonus + buffA.costDiscount
      const bonusB = buffB.attackBonus + buffB.healthBonus + buffB.costDiscount
      if (bonusB !== bonusA) return bonusB - bonusA
      const rarityRank = { legendary: 4, special: 3, rare: 2, common: 1 }
      return rarityRank[b.rarity] - rarityRank[a.rarity]
    })
    const best8 = scored.slice(0, 8).map((c) => c.id)
    const autoName = `${GUITAR_FACTION_BY_ID[activeFaction].name}共鸣战团`
    setDeckName(autoName)
    setDeck(best8)
    void persistDeckToServer(best8, activeFaction, autoName)
  }

  async function draw() {
    if (locked.current || !snapshot || cached || loading || !navigator.onLine || !valid()) return
    const request = pending ?? { key: randomId(), catalogVersion: snapshot.catalog.version }
    locked.current = true
    setBusy(true)
    setError('')
    setPending(request)
    save(pendingKey, request)
    try {
      const drop = await apiFetch<SpiritDrop>('/spirit-cards/draw', {
        method: 'POST',
        expectedUsername: username,
        idempotencyKey: request.key,
        body: { catalogVersion: request.catalogVersion },
      })
      if (!valid()) return
      if (!drop.card?.spirit || !Number.isFinite(drop.points)) {
        throw new Error(text('结果尚未确认，请用原请求重试。', 'Result unconfirmed. Retry the original request.'))
      }
      save(pendingKey, null)
      setPending(null)
      setLastDrop(drop)
      requestProgressResync()
      await refresh()
      if (valid()) announceSpiritDrop(drop)
    } catch (cause) {
      if (!valid()) return
      if (cause instanceof ApiError && cause.status > 0 && cause.status < 500) {
        save(pendingKey, null)
        setPending(null)
      }
      setError(cause instanceof Error ? cause.message : text('结果尚未确认，请重试。', 'Result unconfirmed. Please retry.'))
    } finally {
      locked.current = false
      if (valid()) setBusy(false)
    }
  }

  const activeFactionMeta = GUITAR_FACTION_BY_ID[activeFaction]
  const drawPrice = snapshot?.catalog.draw?.price ?? 50
  const currentPoints = snapshot?.collection.points ?? progress?.points ?? 0
  const rules = snapshot?.catalog.rules.sections ?? []
  const pages = Array.from({ length: Math.ceil(selectedDeckCards.length / 9) }, (_, index) =>
    selectedDeckCards.slice(index * 9, index * 9 + 9),
  )

  const printArea = (
    <div className="spirit-print-area">
      {pages.flatMap((cards, pageIndex) =>
        (printSide === 'both' ? ['fronts', 'backs'] : [printSide]).map((side) => (
          <section className="spirit-print-sheet" key={`${pageIndex}-${side}`}>
            {Array.from({ length: 9 }, (_, index) => {
              const row = Math.floor(index / 3)
              const column = index % 3
              const card = cards[side === 'backs' ? row * 3 + 2 - column : index]
              return (
                <div className="spirit-print-slot" key={index}>
                  {card && <SpiritCardFace card={card} back={side === 'backs'} english={english} buffOptions={buffOptions} />}
                </div>
              )
            })}
          </section>
        )),
      )}
      {printRules && (
        <section className="spirit-print-rules">
          <h1>{text('琴灵战卡 · 六大阵营对战规则', 'Spirit Cards · Six-Faction Battle Rules')}</h1>
          {rules.map((rule) => (
            <section key={rule.title}>
              <h2>{rule.title}</h2>
              <p>{rule.text}</p>
            </section>
          ))}
        </section>
      )}
    </div>
  )

  return (
    <main className="page spirit-hub tcg-vault-hub" aria-label={text('我的卡牌馆', 'My Card Vault')}>
      <div className="tcg-vault-top-nav">
        <button
          type="button"
          className="spirit-back-button"
          onClick={() => (onBack ? onBack() : (window.location.hash = '#friends'))}
        >
          {text('← 返回伙伴与卡牌大厅', '← Back to Friends & Cards')}
        </button>
        <button type="button" className="spirit-action-btn" onClick={() => setRulesOpen(true)}>
          <BookOpen size={15} aria-hidden="true" /> {text('阵营与对战规则', 'Faction & Duel Rules')}
        </button>
      </div>

      {/* ── L1 Vault Hero Overview ── */}
      <header className="spirit-hub-header tcg-vault-hero">
        <div className="spirit-hub-heading">
          <div className="tcg-vault-eyebrow-row">
            <p className="eyebrow">练吉他 · {text('六大吉他阵营 · 真实练琴赋能战卡', 'Six Guitar Factions · Real Practice Empowers Cards')}</p>
            <span
              className="tcg-vault-active-faction-chip"
              style={{
                background: activeFactionMeta.badgeBg,
                color: activeFactionMeta.lipColor,
                borderColor: activeFactionMeta.borderColor,
              }}
            >
              <GuitarFactionCrestSvg factionId={activeFaction} size={16} />
              {text(`主修阵营：${activeFactionMeta.name}（【${activeFactionMeta.keywordLabel}】）`, `Active: ${activeFactionMeta.nameEn}`)}
            </span>
          </div>
          <div className="spirit-hub-title-row">
            <h1>{text('我的卡牌馆', 'My Card Vault')}</h1>
            <p className="spirit-hub-stats">
              {text('战卡图鉴', 'Spirits')} <b>{owned.length}/200</b> · {text('出战卡组', 'Battle Deck')}{' '}
              <b>{selectedDeckCards.length}/8</b> · {text('当前积分', 'Points')} <b>★ {snapshot ? snapshot.collection.points : currentPoints}</b>
            </p>
          </div>
          <div
            className="spirit-progress-track"
            role="progressbar"
            aria-label={text('收集进度', 'Collection progress')}
            aria-valuenow={owned.length}
            aria-valuemin={0}
            aria-valuemax={200}
          >
            <span style={{ width: `${owned.length / 2}%` }} />
          </div>
        </div>

        <div className="spirit-toolbar tcg-vault-hero-ctas">
          <button
            type="button"
            className="primary"
            onClick={() => setVaultTab('summon')}
          >
            ✨ {text(`${drawPrice} 积分召唤新卡`, `${drawPrice} Pts Summon`)}
          </button>
          <button type="button" className="spirit-action-btn" onClick={() => setVaultTab('deck')}>
            <Swords size={16} aria-hidden="true" />
            {text(`配置 8 卡出战组 (${selectedDeckCards.length}/8)`, `Deck Builder (${selectedDeckCards.length}/8)`)}
          </button>
        </div>
      </header>

      {/* ── L1 Unified 4-Tab Bar (Merging Spirit Cards + Collection Album) ── */}
      <nav className="tcg-vault-tabs" aria-label={text('我的卡牌馆分页', 'Card Vault Sections')}>
        <button
          type="button"
          className={`tcg-vault-tab${vaultTab === 'catalog' ? ' is-active' : ''}`}
          aria-pressed={vaultTab === 'catalog'}
          onClick={() => setVaultTab('catalog')}
        >
          <Layers size={17} aria-hidden="true" />
          <span>{text('全部战卡图鉴', 'All Battle Cards')}</span>
          <small>{owned.length}/200</small>
        </button>
        <button
          type="button"
          className={`tcg-vault-tab${vaultTab === 'deck' ? ' is-active' : ''}`}
          aria-pressed={vaultTab === 'deck'}
          onClick={() => setVaultTab('deck')}
        >
          <Swords size={17} aria-hidden="true" />
          <span>{text('我的出战卡组', 'My Battle Deck')}</span>
          <small>{selectedDeckCards.length}/8</small>
        </button>
        <button
          type="button"
          className={`tcg-vault-tab${vaultTab === 'summon' ? ' is-active' : ''}`}
          aria-pressed={vaultTab === 'summon'}
          onClick={() => setVaultTab('summon')}
        >
          <Sparkles size={17} aria-hidden="true" />
          <span>{text('召唤新卡牌', 'Summon Spirits')}</span>
          <small>★ {drawPrice}</small>
        </button>
        <button
          type="button"
          className={`tcg-vault-tab${vaultTab === 'memorial' ? ' is-active' : ''}`}
          aria-pressed={vaultTab === 'memorial'}
          onClick={() => setVaultTab('memorial')}
        >
          <Medal size={17} aria-hidden="true" />
          <span>{text('纪念与荣誉典藏', 'Honor & Keepsakes')}</span>
        </button>
      </nav>

      {/* ── Practice Empowerment · Live Card Buff Simulator Panel (Prototype 02) ── */}
      {vaultTab !== 'memorial' && (
        <section
          className={`tcg-empower-sim-panel${simPreset !== 'real' ? ' is-simulating' : ''}`}
          aria-label={text('练琴赋能 · 卡牌实时加成面板', 'Practice Empowerment · Live Card Buff Panel')}
        >
          <div className="tcg-empower-sim-head">
            <div className="tcg-empower-sim-title">
              <span className="tcg-empower-sim-eyebrow">
                <Zap size={14} aria-hidden="true" />
                {text('练琴赋能', 'Practice Buffs')}
                <span className="tcg-l1-kpi-chip is-emerald">
                  🎸 {activeFactionMeta.name} · {empowermentSummary.masteredCount}/{empowermentSummary.totalTechniques}
                </span>
                {simPreset !== 'real' && (
                  <b className="tcg-empower-sim-live-pill">
                    {text(`预览 ${SIM_PRESET_CONFIG[simPreset].label}`, `Preview ${SIM_PRESET_CONFIG[simPreset].labelEn}`)}
                  </b>
                )}
                <button
                  type="button"
                  className="tcg-l2-info-trigger"
                  aria-expanded={empowerInfoOpen}
                  onClick={() => setEmpowerInfoOpen((v) => !v)}
                >
                  ⓘ {text('说明', 'Info')}
                </button>
              </span>
              {empowerInfoOpen && (
                <p className="tcg-l2-popover-note">
                  {text(
                    '练琴掌握吉他技巧或分配属性点，可直接强化同阵营卡牌攻/血/减费与英雄技能；切换右侧档位可实时预览绿字跃升。',
                    'Master guitar skills & allocate stats to buff card ATK, HP, cost & Hero Power; toggle tiers to preview green buffs.',
                  )}
                </p>
              )}
            </div>

            <div className="tcg-empower-preset-group" role="group" aria-label={text('模拟练琴赋能档位', 'Empowerment Simulation Presets')}>
              {(['real', 'B', 'A', 'S'] as const).map((preset) => {
                const isActive = simPreset === preset
                const label =
                  preset === 'real'
                    ? text('当前真实', 'Real Stats')
                    : english
                      ? SIM_PRESET_CONFIG[preset].labelEn
                      : SIM_PRESET_CONFIG[preset].label
                return (
                  <button
                    key={preset}
                    type="button"
                    className={`tcg-empower-preset-btn${isActive ? ' is-active' : ''}${preset !== 'real' ? ` is-tier-${preset.toLowerCase()}` : ''}`}
                    aria-pressed={isActive}
                    onClick={() => setSimPreset(preset)}
                  >
                    {label}
                  </button>
                )
              })}
            </div>
          </div>

          <div className="tcg-empower-metrics-grid">
            <div className="tcg-empower-metric-chip">
              <span className="tcg-empower-metric-label">🎸 {text('主修阵营与技巧', 'Faction & Skills')}</span>
              <strong className="tcg-empower-metric-val">
                <GuitarFactionCrestSvg factionId={activeFaction} size={15} />
                {english ? activeFactionMeta.nameEn : activeFactionMeta.name} · {empowermentSummary.masteredCount}/{empowermentSummary.totalTechniques}
              </strong>
              <small>{text('关联技巧最高 +2/+2', 'Linked skill up to +2/+2')}</small>
            </div>

            <div className={`tcg-empower-metric-chip${empowermentSummary.atkBonus > 0 ? ' is-boosted' : ''}`}>
              <span className="tcg-empower-metric-label">🥁 {text('节奏 → 攻击', 'Rhythm → ATK')}</span>
              <strong className="tcg-empower-metric-val">+{empowermentSummary.atkBonus} ATK</strong>
              <small>{text(`节奏 ${empowermentSummary.rhythmPts} 点 · 同阵营生效`, `Rhythm ${empowermentSummary.rhythmPts} pts`)}</small>
            </div>

            <div className={`tcg-empower-metric-chip${empowermentSummary.hpBonus > 0 ? ' is-boosted' : ''}`}>
              <span className="tcg-empower-metric-label">🛡️ {text('稳定 → 生命', 'Steadiness → HP')}</span>
              <strong className="tcg-empower-metric-val">+{empowermentSummary.hpBonus} HP</strong>
              <small>{text(`稳定 ${empowermentSummary.steadinessPts} 点 · 同阵营生效`, `Steadiness ${empowermentSummary.steadinessPts} pts`)}</small>
            </div>

            <div className={`tcg-empower-metric-chip${empowermentSummary.costDiscount > 0 ? ' is-boosted' : ''}`}>
              <span className="tcg-empower-metric-label">🎯 {text('音准 → 减费', 'Intonation → Cost')}</span>
              <strong className="tcg-empower-metric-val">
                {empowermentSummary.costDiscount > 0 ? text('4费以上 -1费', '4+ Cost -1') : text('0（需3点）', '0 (Need 3)')}
              </strong>
              <small>{text(`音准 ${empowermentSummary.intonationPts}/3 点`, `Intonation ${empowermentSummary.intonationPts}/3`)}</small>
            </div>

            <div className={`tcg-empower-metric-chip${empowermentSummary.heroPowerBonus > 0 ? ' is-boosted' : ''}`}>
              <span className="tcg-empower-metric-label">✨ {text('勇敢/表现力 → 英雄技能', 'Courage → Hero Power')}</span>
              <strong className="tcg-empower-metric-val">
                {text(`英雄技能 +${empowermentSummary.heroPowerBonus}`, `Hero Power +${empowermentSummary.heroPowerBonus}`)}
              </strong>
              <small>{text(`表现力 ${empowermentSummary.courageExprPts} 点（每3点+1）`, `${empowermentSummary.courageExprPts} pts (+1/3)`)}</small>
            </div>
          </div>

          <div className="tcg-empower-sim-actions">
            <button
              type="button"
              className="tcg-empower-link-btn is-skills"
              onClick={() => navigateTo('skills')}
            >
              <Compass size={15} aria-hidden="true" />
              {text('去练琴掌握该技巧', 'Practice Guitar Skills')}
            </button>
            <button
              type="button"
              className="tcg-empower-link-btn is-settings"
              onClick={() => navigateTo('settings')}
            >
              <SlidersHorizontal size={15} aria-hidden="true" />
              {text('去个人页分配点数', 'Allocate Stat Points')}
            </button>
          </div>
        </section>
      )}

      {loading && vaultTab !== 'memorial' && (
        <p role="status" className="tcg-vault-status">
          {text('正在整理六大阵营琴灵图鉴…', 'Loading your six-faction Spirit Vault…')}
        </p>
      )}
      {cached && vaultTab !== 'memorial' && (
        <p role="status" className="tcg-vault-status">
          {text('离线收藏快照 · 联网后可同步出战卡组与召唤新卡', 'Offline snapshot · Connect to sync deck & draw cards')}
        </p>
      )}
      {error && vaultTab !== 'memorial' && (
        <p role="alert" className="tcg-vault-alert">
          {error}{' '}
          <button type="button" className="spirit-action-btn" onClick={() => void refresh()}>
            {text('重新加载', 'Reload')}
          </button>
        </p>
      )}

      {/* ── TAB 1: All 200 Battle Cards Catalog ── */}
      {vaultTab === 'catalog' && (
        <section aria-label={text('全部战卡图鉴', 'All Battle Cards')}>
          <div className="tcg-vault-faction-bar" role="group" aria-label={text('按六大吉他阵营筛选', 'Filter by Guitar Faction')}>
            <button
              type="button"
              className={`tcg-vault-faction-pill${factionFilter === '' ? ' is-active' : ''}`}
              aria-pressed={factionFilter === ''}
              onClick={() => setFactionFilter('')}
            >
              🎸 {text('全部六大阵营', 'All 6 Factions')}
            </button>
            {GUITAR_FACTIONS.map((f) => (
              <button
                key={f.id}
                type="button"
                className={`tcg-vault-faction-pill${factionFilter === f.id ? ' is-active' : ''}`}
                aria-pressed={factionFilter === f.id}
                onClick={() => setFactionFilter(f.id)}
                style={
                  factionFilter === f.id
                    ? { background: f.badgeBg, borderColor: f.primaryColor, color: f.lipColor }
                    : undefined
                }
              >
                <GuitarFactionCrestSvg factionId={f.id} size={16} />
                <span>{english ? f.nameEn : f.name}</span>
                <small>【{english ? f.keywordLabelEn : f.keywordLabel}】</small>
              </button>
            ))}
          </div>

          <div className="tcg-vault-faction-bar tcg-v87-lineage-bar" role="group" aria-label={text('按八大奇幻灵族筛选', 'Filter by Spirit Lineage')}>
            <button
              type="button"
              className={`tcg-vault-faction-pill${lineageFilter === '' ? ' is-active' : ''}`}
              aria-pressed={lineageFilter === ''}
              onClick={() => setLineageFilter('')}
            >
              ✨ {text('全部八大灵族', 'All 8 Lineages')}
            </button>
            {SPIRIT_LINEAGES.map((lin) => (
              <button
                key={lin.id}
                type="button"
                className={`tcg-vault-faction-pill${lineageFilter === lin.id ? ' is-active' : ''}`}
                aria-pressed={lineageFilter === lin.id}
                onClick={() => setLineageFilter(lin.id)}
                style={
                  lineageFilter === lin.id
                    ? { background: lin.badgeBg, borderColor: lin.borderColor, color: lin.textColor }
                    : undefined
                }
                title={english ? lin.essenceEn : lin.essence}
              >
                <span aria-hidden="true">{lin.icon}</span>
                <span>{english ? lin.nameEn : lin.name}</span>
              </button>
            ))}
          </div>

          <div className="spirit-filters tcg-vault-subfilters" aria-label={text('筛选拥有状态与稀有度', 'Ownership & Rarity Filters')}>
            <div className="spirit-pill-group" aria-label={text('拥有状态', 'Ownership')}>
              {(['all', 'owned', 'locked'] as const).map((value, index) => (
                <button
                  type="button"
                  className="spirit-pill"
                  key={value}
                  aria-pressed={ownership === value}
                  onClick={() => setOwnership(value)}
                >
                  {[
                    text('全部 200 张', 'All 200'),
                    text(`已拥有 (${owned.length})`, `Owned (${owned.length})`),
                    text('未解锁', 'Locked'),
                  ][index]}
                </button>
              ))}
            </div>

            <div className="spirit-pill-group" aria-label={text('稀有度', 'Rarity')}>
              {(['', 'common', 'rare', 'special', 'legendary'] as const).map((value) => (
                <button
                  type="button"
                  className="spirit-pill"
                  key={value}
                  aria-pressed={rarity === value}
                  onClick={() => setRarity(value)}
                >
                  {value ? spiritRarityLabel(value, english) : text('全部稀有度', 'All Rarities')}
                </button>
              ))}
            </div>

            <input
              aria-label={text('搜索精灵或关联技巧', 'Search spirits or guitar skills')}
              placeholder={text('搜索卡名 / 词条 / 关联吉他技巧（如：单音、和弦）', 'Search name / keyword / guitar skill')}
              value={search}
              onChange={(event) => setSearch(event.target.value)}
            />
          </div>

          {deckNotice && <p className="tcg-vault-notice" role="status">{deckNotice}</p>}

          <div className="spirit-grid tcg-v8-catalog-grid">
            {filtered.map((card) => {
              const isOwned = ownedIds.has(card.id)
              const isInDeck = selectedDeckIds.has(card.id)
              return (
                <div className={`spirit-tile tcg-v8-tile${isOwned ? ' is-owned' : ''}`} key={card.id}>
                  <button
                    type="button"
                    className="spirit-open"
                    onClick={() => setDetail(card)}
                    aria-label={`${text('查看高清卡面与技巧加成', 'Inspect')} ${card.title}`}
                  >
                    <SpiritCardFace
                      card={card}
                      english={english}
                      variant="compact"
                      locked={!isOwned}
                      inDeck={isInDeck}
                      buffOptions={buffOptions}
                      onInspectSkill={(c) => setDetail(c)}
                    />
                  </button>
                  <div className="spirit-tile-actions tcg-v8-tile-actions">
                    <span className="tcg-v8-own-tag">
                      {isOwned ? text('✓ 已拥有', '✓ Owned') : text('🔒 待邂逅', '🔒 Locked')}
                    </span>
                    <button
                      type="button"
                      className={`spirit-action-btn${isInDeck ? ' is-in-deck-btn' : ''}`}
                      disabled={!isOwned || (!isInDeck && selectedDeckCards.length >= 8)}
                      onClick={() => toggleCardInDeck(card)}
                    >
                      {isInDeck ? text('移出卡组', 'Remove') : text('+ 编入出战', '+ Deck')}
                    </button>
                  </div>
                </div>
              )
            })}
          </div>

          {!loading && !filtered.length && (
            <p className="tcg-vault-empty">{text('没有找到匹配的琴灵战卡，试试切换阵营或清空搜索词。', 'No matching cards found. Try another faction filter.')}</p>
          )}
        </section>
      )}

      {/* ── TAB 2: Six-Faction Switcher & 8-Card Battle Deck Builder ── */}
      {vaultTab === 'deck' && (
        <section className="tcg-deck-builder" aria-label={text('六大阵营切换与 8 卡组牌器', 'Six-Faction 8-Card Deck Builder')}>
          <div className="tcg-faction-selector-panel">
            <div className="tcg-panel-head">
              <div>
                <div className="tcg-l1-title-strip">
                  <h2>1 · {text('主修吉他阵营', 'Active Guitar Faction')}</h2>
                  <button
                    type="button"
                    className="tcg-l2-info-trigger"
                    aria-expanded={factionInfoOpen}
                    onClick={() => setFactionInfoOpen((v) => !v)}
                  >
                    ⓘ {text('共鸣规则', 'Synergy')}
                  </button>
                </div>
                {factionInfoOpen && (
                  <p className="tcg-l2-popover-note">
                    {text(
                      '主修阵营决定你的 2 费英雄技能；同阵营卡牌享受节奏/稳定/音准/表现力四维属性点强化！',
                      'Active faction sets your 2-Mana Hero Power and applies protagonist stat bonuses to matching faction cards!',
                    )}
                  </p>
                )}
              </div>
              <button
                type="button"
                className="spirit-action-btn"
                onClick={() => navigateTo('settings')}
              >
                <SlidersHorizontal size={14} aria-hidden="true" />
                {text('去个人页分配点数', 'Allocate Stat Points')}
              </button>
            </div>

            <div className="tcg-faction-cards-grid">
              {GUITAR_FACTIONS.map((f) => {
                const isSelected = activeFaction === f.id
                return (
                  <button
                    key={f.id}
                    type="button"
                    className={`tcg-faction-choice-card${isSelected ? ' is-selected' : ''}`}
                    aria-pressed={isSelected}
                    onClick={() => void handleSelectFaction(f.id)}
                    style={
                      {
                        '--f-primary': f.primaryColor,
                        '--f-badge': f.badgeBg,
                        '--f-border': f.borderColor,
                        '--f-lip': f.lipColor,
                      } as React.CSSProperties
                    }
                  >
                    <div className="tcg-faction-choice-top">
                      <GuitarFactionCrestSvg factionId={f.id} size={26} />
                      <div>
                        <b>{english ? f.nameEn : `${f.name} · ${f.realmName}`}</b>
                        <small>{english ? `[${f.keywordLabelEn}]` : `阵营词条【${f.keywordLabel}】`}</small>
                      </div>
                      {isSelected && <span className="tcg-faction-active-tag">{text('当前主修', 'Active')}</span>}
                    </div>
                    <p className="tcg-faction-kw-desc">{english ? f.keywordDescEn : f.keywordDesc}</p>
                    <div className="tcg-faction-hp-line">
                      <span>💎 {f.heroPowerCost} {text('英雄技能', 'Hero Power')}：<b>{english ? f.heroPowerNameEn : f.heroPowerName}</b></span>
                    </div>
                  </button>
                )
              })}
            </div>
          </div>

          <div className="tcg-deck-workbench">
            <div className="tcg-deck-workbench-head">
              <div className="tcg-deck-title-edit">
                <h2>2 · {text('我的 8 卡出战阵容', 'My 8-Card Battle Roster')} · {selectedDeckCards.length}/8</h2>
                <div className="tcg-deck-name-row">
                  <label htmlFor="tcg-deck-name-input">{text('卡组名称：', 'Deck Name:')}</label>
                  <input
                    id="tcg-deck-name-input"
                    value={deckName}
                    maxLength={24}
                    onChange={(e) => setDeckName(e.target.value)}
                  />
                </div>
              </div>

              <div className="tcg-deck-actions-bar">
                <button type="button" className="spirit-action-btn" onClick={autoBuildFactionDeck} disabled={owned.length === 0}>
                  <Wand2 size={15} aria-hidden="true" />
                  {text('智能推荐本阵营 8 卡', 'Auto-Build Best 8')}
                </button>
                <button
                  type="button"
                  className="primary"
                  disabled={deckSaving || selectedDeckCards.length === 0}
                  onClick={() =>
                    void persistDeckToServer(
                      selectedDeckCards.map((c) => c.id),
                      activeFaction,
                      deckName,
                    )
                  }
                >
                  <Save size={15} aria-hidden="true" />
                  {deckSaving ? text('同步中…', 'Saving…') : text('保存出战卡组', 'Save Battle Deck')}
                </button>
                <button
                  type="button"
                  className="spirit-action-btn"
                  disabled={selectedDeckCards.length === 0}
                  onClick={() => {
                    setDeck([])
                    save(deckKey, [])
                    setDeckNotice(text('已清空本地卡组草稿，请重新挑选至少 1 张战卡保存', 'Cleared draft'))
                  }}
                >
                  {text('重选', 'Clear')}
                </button>
              </div>
            </div>

            {deckNotice && <p className="tcg-vault-notice" role="status">{deckNotice}</p>}

            {/* Real-Time Mana Curve & Skill Buff Summary Strip */}
            <div className="tcg-deck-analytics-strip">
              <div className="tcg-mana-curve-box" aria-label={text('法力曲线', 'Mana Curve')}>
                <span className="tcg-analytics-label">{text('法力水晶曲线 (1~6费)', 'Mana Curve (1-6)')}</span>
                <div className="tcg-mana-bars">
                  {deckAnalytics.curve.map((count, idx) => (
                    <div key={idx + 1} className="tcg-mana-bar-col">
                      <small>{count}</small>
                      <div className="tcg-mana-bar-track">
                        <span style={{ height: `${(count / deckAnalytics.maxBucket) * 100}%` }} />
                      </div>
                      <b>{idx + 1}</b>
                    </div>
                  ))}
                </div>
              </div>

              <div className="tcg-deck-kpi-grid">
                <div className="tcg-deck-kpi">
                  <span>{text('平均法力消耗', 'Avg Mana Cost')}</span>
                  <strong>💎 {deckAnalytics.avgCost}</strong>
                </div>
                <div className="tcg-deck-kpi is-emerald">
                  <span>{text('全队练琴技巧总加成', 'Total Guitar Skill Buff')}</span>
                  <strong>⚡ +{deckAnalytics.totalAtkBonus} 攻 / +{deckAnalytics.totalHpBonus} 血</strong>
                </div>
                <div className="tcg-deck-kpi">
                  <span>{text('同阵营共鸣战卡', 'Faction Synergy')}</span>
                  <strong>
                    {deckAnalytics.factionMatchCount} / {selectedDeckCards.length || 8} {text('张', 'cards')}
                  </strong>
                </div>
              </div>
            </div>

            {/* 8 Active Deck Slots */}
            <div className="tcg-deck-slots-grid">
              {Array.from({ length: 8 }, (_, slotIdx) => {
                const card = selectedDeckCards[slotIdx]
                if (!card) {
                  return (
                    <div key={`empty-slot-${slotIdx}`} className="tcg-deck-empty-slot">
                      <span>#{slotIdx + 1}</span>
                      <b>{text('空卡位', 'Empty Slot')}</b>
                      <small>{text('点击下方已拥有战卡编入（不足 8 张时对战自动补见习音灵）', 'Click an owned card below to add')}</small>
                    </div>
                  )
                }
                return (
                  <div key={card.id} className="tcg-deck-filled-slot">
                    <button type="button" className="spirit-open" onClick={() => setDetail(card)}>
                      <SpiritCardFace card={card} english={english} variant="compact" buffOptions={buffOptions} inDeck />
                    </button>
                    <button type="button" className="spirit-action-btn tcg-remove-slot-btn" onClick={() => toggleCardInDeck(card)}>
                      {text('移出卡位', 'Remove')}
                    </button>
                  </div>
                )
              })}
            </div>

            {/* Owned Cards Quick Picker + Physical A4 Print Tools */}
            <div className="tcg-owned-picker-section">
              <h3>{text(`从已拥有的战卡中挑选 (${owned.length} 张可选)`, `Pick from Owned Spirit Cards (${owned.length})`)}</h3>
              {owned.length === 0 ? (
                <p className="tcg-vault-empty">
                  {text('你还没有解锁精灵战卡～每日练琴开宝箱必得 1 张，或前往【召唤新卡牌】使用 50 积分召唤！', 'Open daily practice chests or summon with 50 points to get your first Spirit Card!')}
                </p>
              ) : (
                <div className="tcg-owned-mini-picker">
                  {owned.map((card) => {
                    const inDeck = selectedDeckIds.has(card.id)
                    const buff = computeSpiritCombatBuff(card, buffOptions)
                    return (
                      <button
                        key={card.id}
                        type="button"
                        className={`tcg-mini-pick-chip${inDeck ? ' is-picked' : ''}`}
                        disabled={!inDeck && selectedDeckCards.length >= 8}
                        onClick={() => toggleCardInDeck(card)}
                      >
                        <span className="tcg-mini-cost">💎{buff.effectiveCost}</span>
                        <GuitarFactionCrestSvg factionId={buff.factionId} size={15} />
                        <b>{card.title}</b>
                        <small>
                          {buff.effectiveAttack}/{buff.effectiveHealth}
                        </small>
                        <span className="tcg-mini-state">{inDeck ? '✓' : '+'}</span>
                      </button>
                    )
                  })}
                </div>
              )}
            </div>

            <div className="tcg-print-bar">
              <div className="spirit-pill-group" aria-label={text('打印面', 'Print sides')}>
                {(['both', 'fronts', 'backs'] as const).map((side, index) => (
                  <button
                    type="button"
                    className="spirit-pill"
                    key={side}
                    aria-pressed={printSide === side}
                    onClick={() => setPrintSide(side)}
                  >
                    {[text('双面预览', 'Double-sided'), text('正面', 'Fronts'), text('背面', 'Backs')][index]}
                  </button>
                ))}
              </div>
              <button type="button" className="spirit-pill" aria-pressed={printRules} onClick={() => setPrintRules(!printRules)}>
                {printRules ? '✓ ' : '+ '}
                {text('附带实体对战规则页', 'Include rules page')}
              </button>
              <button type="button" className="spirit-action-btn" disabled={!selectedDeckCards.length} onClick={() => window.print()}>
                <Printer size={15} aria-hidden="true" /> {text('A4 打印实体对战卡', 'Print A4 Cards')}
              </button>
            </div>
          </div>
        </section>
      )}

      {/* ── TAB 3: Summon New Spirit Cards Altar ── */}
      {vaultTab === 'summon' && (
        <section className="tcg-summon-altar" aria-label={text('琴灵召唤圣坛', 'Spirit Summon Altar')}>
          <div className="tcg-summon-stage-card">
            <div className="tcg-summon-card-preview">
              {lastDrop ? (
                <div className="tcg-summon-last-drop">
                  <span className="tcg-summon-drop-badge">
                    {lastDrop.duplicate
                      ? text(`✨ 重复转化 +${lastDrop.pointsCompensation} 星尘积分`, `✨ +${lastDrop.pointsCompensation} Stardust`)
                      : text('🎉 最新召唤入队！', '🎉 Newly Summoned!')}
                  </span>
                  <SpiritCardFace
                    card={lastDrop.card.spirit}
                    english={english}
                    variant="full"
                    buffOptions={buffOptions}
                    onClick={() => setDetail(lastDrop.card.spirit)}
                    onInspectSkill={(c) => setDetail(c)}
                  />
                </div>
              ) : (
                <div className="tcg-summon-mystery-pack">
                  <SpiritCardFace back english={english} />
                </div>
              )}
            </div>

            <div className="tcg-summon-copy">
              <span className="eyebrow">✨ {text('弦星琴灵圣坛 · 200 张 3D 琴灵角色', 'PickStar Summon Altar · 200 3D Spirits')}</span>
              <h2>{text('召唤六大阵营 3D 琴灵', 'Summon 3D Guitar Spirits')}</h2>
              <div className="tcg-l1-kpi-chips">
                <span className="tcg-l1-kpi-chip">🎁 {text('打卡宝箱每日送1卡', '1 Free Card Daily')}</span>
                <span className="tcg-l1-kpi-chip is-emerald">⚡ {text('绑定真实吉他技巧', 'Linked Guitar Skill')}</span>
              </div>

              <div className="tcg-summon-factions-mini">
                {GUITAR_FACTIONS.map((f) => (
                  <span key={f.id} style={{ background: f.badgeBg, color: f.lipColor, borderColor: f.borderColor }}>
                    <GuitarFactionCrestSvg factionId={f.id} size={14} />
                    {english ? f.nameEn : f.name}
                  </span>
                ))}
              </div>

              <div className="tcg-summon-wallet-row">
                <div>
                  <small>{text('当前可用积分', 'Available Points')}</small>
                  <strong>★ {snapshot ? snapshot.collection.points : currentPoints}</strong>
                </div>
                <div>
                  <small>{text('单次召唤消耗', 'Summon Cost')}</small>
                  <strong>✦ {drawPrice} {text('积分', 'Pts')}</strong>
                </div>
                <div>
                  <small>{text('已解锁图鉴', 'Unlocked')}</small>
                  <strong>{owned.length} / 200</strong>
                </div>
              </div>

              <button
                type="button"
                className="primary tcg-summon-cta-btn"
                onClick={() => void draw()}
                disabled={
                  busy ||
                  loading ||
                  cached ||
                  !snapshot ||
                  (!pending && snapshot.collection.points < drawPrice)
                }
              >
                {busy
                  ? text('✨ 正在拨动星弦翻开卡牌…', '✨ Summoning Spirit…')
                  : pending
                    ? text('确认上次召唤结果', 'Confirm previous summon')
                    : snapshot && snapshot.collection.points < drawPrice
                      ? text(`积分不足 ${drawPrice} 分 · 快去练琴打卡赚积分吧`, `Need ${drawPrice} Points · Practice to earn points`)
                      : text(`✦ 消耗 ${drawPrice} 积分 · 立即召唤新琴灵`, `✦ Spend ${drawPrice} Points · Summon Spirit`)}
              </button>

              <p className="spirit-practice-note">
                {text(
                  '🎁 免费获取途径：每日完成练琴打卡开启惊喜宝箱必得 1 张精灵战卡！召唤到重复卡牌会自动补偿星尘积分。',
                  '🎁 Daily guitar check-in chests always award 1 free Spirit Card! Duplicate cards convert into bonus points.',
                )}
              </p>
            </div>
          </div>
        </section>
      )}

      {/* ── TAB 4: Unified Commemorative & Honor Archive (Merged CollectionAlbum) ── */}
      {vaultTab === 'memorial' && (
        <CollectionAlbum
          progress={progress}
          embeddedInVault
          onOpenSpiritCards={() => setVaultTab('catalog')}
        />
      )}

      {/* ── L3 Complete Spirit Worldbuilding Dossier Modal (Story + Quest + Skill Usage & Origin) ── */}
      {detail && (
        <SpiritCardDossierModal
          card={detail}
          english={english}
          isOwned={ownedIds.has(detail.id)}
          ownedCopies={
            snapshot?.collection.cards.filter(
              (row) =>
                row.sourceVersion === snapshot.catalog.version &&
                row.sourceId === `spirit:${detail.id}` &&
                row.spirit?.id === detail.id,
            ).length ?? 1
          }
          inDeck={selectedDeckIds.has(detail.id)}
          deckFull={selectedDeckCards.length >= 8}
          buffOptions={buffOptions}
          onToggleDeck={(c) => toggleCardInDeck(c)}
          onNavigate={(v) => navigateTo(v)}
          onClose={() => setDetail(null)}
        />
      )}

      {rulesOpen &&
        createPortal(
          <div className="spirit-overlay" onClick={() => setRulesOpen(false)}>
            <section
              ref={dialogRef}
              className="spirit-dialog"
              role="dialog"
              aria-modal="true"
              aria-label={text('阵营与对战规则', 'Game rules')}
              onClick={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                className="spirit-close"
                aria-label={text('关闭', 'Close')}
                onClick={() => setRulesOpen(false)}
              >
                ×
              </button>
              <div className="tcg-v8-rules-sheet">
                <h2>{text('六大吉他阵营 × 八大奇幻灵族 · 对战规则', 'Six Guitar Factions × Eight Spirit Lineages · Duel Rules')}</h2>
                <section>
                  <h3>🎸 {text('六大阵营专属战术词条与英雄技能', 'Six Faction Keywords & 2-Mana Hero Powers')}</h3>
                  <ul>
                    {GUITAR_FACTIONS.map((f) => (
                      <li key={f.id}>
                        <b>{f.name}【{f.keywordLabel}】</b>：{f.keywordDesc}（英雄技能：<b>{f.heroPowerName}</b> — {f.heroPowerDesc}）
                      </li>
                    ))}
                  </ul>
                </section>
                <section>
                  <h3>✨ {text('八大奇幻灵族血脉', 'Eight Spirit Lineages')}</h3>
                  <ul>
                    {SPIRIT_LINEAGES.map((lin) => (
                      <li key={lin.id}>
                        <b>{lin.icon} {lin.name}</b>：{lin.essence}
                      </li>
                    ))}
                  </ul>
                </section>
                {rules.map((rule) => (
                  <section key={rule.title}>
                    <h3>{rule.title}</h3>
                    <p>{rule.text}</p>
                  </section>
                ))}
              </div>
            </section>
          </div>,
          document.body,
        )}

      {createPortal(printArea, document.body)}
    </main>
  )
}
