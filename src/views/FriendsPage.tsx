import { Fragment, useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import {
  AlertTriangle,
  BarChart3,
  Bell,
  Check,
  ChevronRight,
  Clock3,
  Eye,
  Gift,
  GraduationCap,
  HeartHandshake,
  Layers,
  Lock,
  Medal,
  Music2,
  Play,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Swords,
  Trophy,
  Users,
  UsersRound,
  X,
  Zap,
} from 'lucide-react'
import { ApiError } from '../lib/api/client'
import {
  actTogether,
  fetchFriends,
  inviteTogether,
  pokeFriend,
  type FriendsResult,
  type SocialFriend,
  type TogetherSession,
} from '../lib/api/social'
import {
  fetchBattleLobby,
  startSpiritBattle,
  type SpiritBattleLobby,
  type SpiritBattleStakeMode,
  type SpiritBattleState,
  type SpiritCard,
  type SpiritDeckPreviewCard,
  type SpiritLobbyChallenger,
} from '../lib/api/spiritCards'
import { builtinCharacterAsset, DEFAULT_CHARACTER_ASSETS, NEUTRAL_CHARACTER_ASSET } from '../domain/encouragements'
import { currentSessionUsername } from '../domain/accounts'
import { GUITAR_FACTION_BY_ID, GUITAR_FACTION_ORDER, type GuitarFactionId } from '../domain/factions'
import { mergeAllocatedStats, readActiveFaction, subscribeActiveFaction } from '../domain/factionStorage'
import { resolvePrivateAssetUrl } from '../domain/privateAssets'
import { createProgress, type Progress } from '../domain/progress'
import { loadMySkillRatings } from '../domain/skillRating'
import { hydrateCanonicalSpiritCard } from '../domain/spiritLore'
import { summarizeSpiritSkillChips } from '../domain/spiritSkills'
import { CollectionAlbum } from '../components/collection/CollectionAlbum'
import { SpiritBattleArena } from '../components/spirit/SpiritBattleArena'
import { SpiritCardDossierModal } from '../components/spirit/SpiritCardDossierModal'
import { GuitarFactionCrestSvg, Spirit3dPortraitVisual, SpiritCardFace } from '../components/spirit/SpiritCardFace'
import { SPIRIT_INITIAL_TAB_KEY, SpiritCardsHub, type SpiritVaultTab } from '../components/spirit/SpiritCardsHub'
import { saveScoreWithHistory, type StoredScore, usePresentation } from './shared'
import { getAllRecords } from '../lib/db'
import { getSessionRevision } from '../lib/api/auth'
import { hydrateServerScore, pushSelectScore, reconcileScoreLinks } from '../lib/api/scoreSync'
import './friends.css'
import '../styles/spirit-tcg-v8.css'

const FRIENDS_HERO_BG = '/assets/generated/practice-adventure-scene-meet-companion-20261003.png'
const FRIENDS_HERO_DEFAULT = { lead: DEFAULT_CHARACTER_ASSETS.pangda, buddy: DEFAULT_CHARACTER_ASSETS.momo }

const FALLBACK_MENTORS: SpiritLobbyChallenger[] = [
  {
    id: 'npc:pangda-fingerstyle',
    displayName: '胖哒·指弹守卫',
    kind: 'mentor',
    isMentor: true,
    avatarUrl: DEFAULT_CHARACTER_ASSETS.pangda,
    points: 320,
    musicPower: 260,
    ownedCount: 8,
    faction: 'fingerstyle',
    factionName: '指弹',
    deckName: '指弹秘境卡组',
    tagline: '指尖连击如竹林清风，小心我的第 2 张连击精灵哦！',
    deckPreview: [
      { id: 'spirit-001', title: '芽弦丁', rarity: 'common', faction: 'fingerstyle', factionName: '指弹', keywordLabel: '连击', cost: 1, attack: 2, health: 2 },
      { id: 'spirit-007', title: '溪苔水弦', rarity: 'rare', faction: 'fingerstyle', factionName: '指弹', keywordLabel: '连击', cost: 2, attack: 3, health: 3 },
      { id: 'spirit-013', title: '藤蔓合奏团', rarity: 'special', faction: 'fingerstyle', factionName: '指弹', keywordLabel: '连击', cost: 3, attack: 4, health: 3 },
      { id: 'spirit-019', title: '枯枝静默者', rarity: 'rare', faction: 'fingerstyle', factionName: '指弹', keywordLabel: '连击', cost: 4, attack: 4, health: 5 },
      { id: 'spirit-025', title: '潮线信使', rarity: 'common', faction: 'fingerstyle', factionName: '指弹', keywordLabel: '连击', cost: 2, attack: 2, health: 3 },
      { id: 'spirit-031', title: '退潮拾音者', rarity: 'rare', faction: 'fingerstyle', factionName: '指弹', keywordLabel: '连击', cost: 3, attack: 3, health: 4 },
      { id: 'spirit-037', title: '静潮守望', rarity: 'special', faction: 'fingerstyle', factionName: '指弹', keywordLabel: '连击', cost: 4, attack: 5, health: 4 },
      { id: 'spirit-043', title: '节拍小鼬', rarity: 'legendary', faction: 'fingerstyle', factionName: '指弹', keywordLabel: '连击', cost: 5, attack: 6, health: 5 },
    ],
  },
  {
    id: 'npc:momo-classical',
    displayName: '墨墨·古典琴师',
    kind: 'mentor',
    isMentor: true,
    avatarUrl: DEFAULT_CHARACTER_ASSETS.momo,
    points: 450,
    musicPower: 340,
    ownedCount: 8,
    faction: 'classical',
    factionName: '古典',
    deckName: '古典圣殿卡组',
    tagline: '严谨双声部共鸣，场上有伙伴时重奏精灵会更加强大！',
    deckPreview: [
      { id: 'spirit-003', title: '蕨芽琴童', rarity: 'common', faction: 'classical', factionName: '古典', keywordLabel: '重奏', cost: 2, attack: 2, health: 3 },
      { id: 'spirit-009', title: '荨麻弦刺', rarity: 'rare', faction: 'classical', factionName: '古典', keywordLabel: '重奏', cost: 3, attack: 3, health: 4 },
      { id: 'spirit-015', title: '白桦共鸣柱', rarity: 'special', faction: 'classical', factionName: '古典', keywordLabel: '重奏', cost: 4, attack: 4, health: 5 },
      { id: 'spirit-021', title: '滴答水精', rarity: 'legendary', faction: 'classical', factionName: '古典', keywordLabel: '重奏', cost: 5, attack: 5, health: 6 },
      { id: 'spirit-027', title: '浅滩回音', rarity: 'common', faction: 'classical', factionName: '古典', keywordLabel: '重奏', cost: 1, attack: 1, health: 3 },
      { id: 'spirit-033', title: '涡流歌者', rarity: 'rare', faction: 'classical', factionName: '古典', keywordLabel: '重奏', cost: 3, attack: 4, health: 3 },
      { id: 'spirit-039', title: '鲸落合唱团', rarity: 'special', faction: 'classical', factionName: '古典', keywordLabel: '重奏', cost: 4, attack: 4, health: 6 },
      { id: 'spirit-045', title: '火星瓢虫', rarity: 'legendary', faction: 'classical', factionName: '古典', keywordLabel: '重奏', cost: 6, attack: 6, health: 7 },
    ],
  },
  {
    id: 'npc:aju-electric',
    displayName: '阿橘·摇滚队长',
    kind: 'mentor',
    isMentor: true,
    avatarUrl: './assets/generated/avatar-default-aju-20260918-transparent-1024.webp',
    points: 580,
    musicPower: 420,
    ownedCount: 8,
    faction: 'electric',
    factionName: '电吉他',
    deckName: '电音摇滚卡组',
    tagline: '高能失真音浪直穿防线，速战速决点燃舞台！',
    deckPreview: [
      { id: 'spirit-006', title: '蘑菇节拍手', rarity: 'common', faction: 'electric', factionName: '电吉他', keywordLabel: '失真', cost: 2, attack: 3, health: 2 },
      { id: 'spirit-012', title: '腐木回声匠', rarity: 'rare', faction: 'electric', factionName: '电吉他', keywordLabel: '失真', cost: 3, attack: 4, health: 3 },
      { id: 'spirit-018', title: '菌伞回响使', rarity: 'special', faction: 'electric', factionName: '电吉他', keywordLabel: '失真', cost: 4, attack: 5, health: 4 },
      { id: 'spirit-024', title: '鲸歌学徒', rarity: 'legendary', faction: 'electric', factionName: '电吉他', keywordLabel: '失真', cost: 5, attack: 6, health: 5 },
      { id: 'spirit-030', title: '珊瑚节拍', rarity: 'common', faction: 'electric', factionName: '电吉他', keywordLabel: '失真', cost: 1, attack: 2, health: 1 },
      { id: 'spirit-036', title: '涌潮双生', rarity: 'rare', faction: 'electric', factionName: '电吉他', keywordLabel: '失真', cost: 3, attack: 4, health: 2 },
      { id: 'spirit-042', title: '火绒雀', rarity: 'special', faction: 'electric', factionName: '电吉他', keywordLabel: '失真', cost: 4, attack: 5, health: 4 },
      { id: 'spirit-048', title: '微光火苗', rarity: 'legendary', faction: 'electric', factionName: '电吉他', keywordLabel: '失真', cost: 6, attack: 7, health: 5 },
    ],
  },
]

function mentorAvatarFor(id: string, explicit?: string | null): string {
  if (explicit) return explicit
  if (id.includes('momo')) return DEFAULT_CHARACTER_ASSETS.momo
  if (id.includes('aju')) return './assets/generated/avatar-default-aju-20260918-transparent-1024.webp'
  return DEFAULT_CHARACTER_ASSETS.pangda
}

function deterministicFriendFaction(friendId: string): GuitarFactionId {
  let hash = 0
  for (let i = 0; i < friendId.length; i += 1) hash = (hash * 31 + friendId.charCodeAt(i)) >>> 0
  return GUITAR_FACTION_ORDER[hash % GUITAR_FACTION_ORDER.length]
}

function formatMinutes(seconds: number) {
  return `${Math.round(seconds / 60)} 分钟`
}

function friendSession(friendId: string, sessions: TogetherSession[]) {
  return sessions.find((session) => session.ownerId === friendId || session.peerId === friendId) ?? null
}

function togetherState(friendId: string, session: TogetherSession | null) {
  if (!session) return null
  if (session.status === 'completed') return { tone: 'done', label: '今日一起练完成 · 各 +10 分' }
  if (session.status === 'active') return { tone: 'active', label: '一起练进行中 · 双方各练满 1 分钟即可得奖励' }
  return session.ownerId === friendId
    ? { tone: 'incoming', label: '收到一起练邀请，接受后就可以开始' }
    : { tone: 'pending', label: '邀请已发出，等对方接受后开始' }
}

type StepState = 'active' | 'done' | 'pending'
const PROGRESS_STEPS = [
  { label: '待开始', Icon: Play },
  { label: '练习中', Icon: BarChart3 },
  { label: '今日完成', Icon: Check },
] as const

const RING_RADIUS = 64
const RING_LENGTH = 2 * Math.PI * RING_RADIUS

function FriendAvatar({ friend, src, fallbackAsset }: { friend: SocialFriend; src: string; fallbackAsset: string }) {
  const [failedSources, setFailedSources] = useState<string[]>([])
  const sources = [...new Set([src, fallbackAsset, NEUTRAL_CHARACTER_ASSET])]
  const source = sources.find((candidate) => !failedSources.includes(candidate))
  const unavailable = `${friend.displayName}的头像暂不可用`

  return (
    <div className="friend-avatar">
      {source ? (
        <img
          src={source}
          alt={source === NEUTRAL_CHARACTER_ASSET ? unavailable : `${friend.displayName}的${friend.character?.name ?? ''}头像`}
          data-image-fallback-chain="pending"
          onError={() => setFailedSources((failed) => [...failed, source])}
        />
      ) : (
        <span className="friend-avatar-unavailable" role="img" aria-label={unavailable}>
          头像暂不可用
        </span>
      )}
    </div>
  )
}

function previewCardToSpiritCard(card: SpiritDeckPreviewCard): SpiritCard {
  const meta = GUITAR_FACTION_BY_ID[card.faction] ?? GUITAR_FACTION_BY_ID.fingerstyle
  return hydrateCanonicalSpiritCard({
    id: card.id,
    title: card.title,
    name: card.title,
    faction: card.faction,
    rarity: card.rarity,
    cost: card.cost,
    attack: card.attack,
    health: card.health,
    abilityName: card.abilityName || card.keywordLabel || meta.keywordLabel,
    abilityText: card.abilityText || meta.keywordDesc,
    flavorText: card.flavorText || meta.tagline,
    artPath: card.artPath ?? '',
  })
}

function summarizeDeckMana(cards: SpiritDeckPreviewCard[]) {
  const curve = [0, 0, 0, 0, 0, 0]
  let totalCost = 0
  for (const card of cards) {
    const c = Math.max(1, Math.min(6, Math.round(card.cost || 1)))
    curve[c - 1] += 1
    totalCost += c
  }
  const maxBucket = Math.max(1, ...curve)
  const avgCost = cards.length > 0 ? (totalCost / cards.length).toFixed(1) : '0.0'
  return { curve, maxBucket, avgCost }
}

function MiniDeckPreviewTags({
  cards,
  faction,
  english,
  maxVisible = 4,
  onInspectCard,
}: {
  cards: SpiritDeckPreviewCard[]
  faction: GuitarFactionId
  english: boolean
  maxVisible?: number
  onInspectCard?: (card: SpiritCard) => void
}) {
  const meta = GUITAR_FACTION_BY_ID[faction]
  if (cards.length === 0) {
    return (
      <div className="tcg-friend-deck-tags">
        <span className="tcg-friend-deck-tag" style={{ borderColor: meta.borderColor, background: meta.surfaceBg }}>
          <GuitarFactionCrestSvg factionId={faction} size={13} />
          <b>{english ? `${meta.nameEn} 8-Card` : `${meta.name} 8卡组`}</b>
        </span>
      </div>
    )
  }
  const visible = cards.slice(0, maxVisible)
  const hiddenCount = Math.max(0, cards.length - visible.length)
  return (
    <div className="tcg-friend-deck-tags" aria-label={english ? 'Battle Deck Preview' : '出战卡组预览'}>
      {visible.map((card) => {
        const full = previewCardToSpiritCard(card)
        const chip = summarizeSpiritSkillChips(full, english, 1)[0]
        return (
          <button
            type="button"
            key={card.id}
            className={`tcg-friend-deck-tag is-clickable-tag is-rarity-${card.rarity}`}
            title={`${full.title} · 点击查看人物故事、精灵任务与技能详解`}
            onClick={() => onInspectCard?.(full)}
          >
            <i className="tcg-mini-mana">💎{card.cost}</i>
            <b>{full.title}</b>
            {chip && <em className="tcg-mini-skill-dot">{chip.icon}</em>}
            <small>
              {card.attack}/{card.health}
            </small>
          </button>
        )
      })}
      {hiddenCount > 0 && (
        <span className="tcg-friend-deck-tag is-more-chip">
          +{hiddenCount}
        </span>
      )}
    </div>
  )
}

type ChallengeTarget = {
  id: string
  displayName: string
  isMentor: boolean
  avatarUrl: string
  points: number
  faction: GuitarFactionId
  deckName?: string
  deckPreview: SpiritDeckPreviewCard[]
  tagline?: string
}

export function FriendsPage({ progress, onView }: { progress?: Progress; onView?: (view: any) => void } = {}) {
  const { i18n } = useTranslation()
  const english = i18n.language.startsWith('en')
  const copy = (zh: string, en: string) => (english ? en : zh)
  const username = currentSessionUsername()
  const sessionRevision = getSessionRevision()

  const [activeTab, setActiveTab] = useState<'friends' | 'spirit' | 'badges'>('friends')
  const [vaultInitialTab, setVaultInitialTab] = useState<SpiritVaultTab>('catalog')
  const [openingScore, setOpeningScore] = useState(false)
  const [data, setData] = useState<FriendsResult | null>(null)
  const [lobby, setLobby] = useState<SpiritBattleLobby | null>(null)
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState('')
  const [error, setError] = useState('')

  const [challengeTarget, setChallengeTarget] = useState<ChallengeTarget | null>(null)
  const [inspectDeckTarget, setInspectDeckTarget] = useState<ChallengeTarget | null>(null)
  const [dossierCard, setDossierCard] = useState<SpiritCard | null>(null)
  const [vaultInfoOpen, setVaultInfoOpen] = useState(false)
  const [arenaInfoOpen, setArenaInfoOpen] = useState(false)
  const [startingBattle, setStartingBattle] = useState(false)
  const [battleStartError, setBattleStartError] = useState('')
  const [activeBattle, setActiveBattle] = useState<SpiritBattleState | null>(null)
  const [activeBattleOppAvatar, setActiveBattleOppAvatar] = useState<string | null>(null)
  const lastChallengeTargetRef = useRef<ChallengeTarget | null>(null)
  const [localActiveFaction, setLocalActiveFaction] = useState<GuitarFactionId | null>(() =>
    readActiveFaction(username),
  )
  const [localSkillTiers, setLocalSkillTiers] = useState<Record<string, string>>({})

  useEffect(() => {
    setLocalActiveFaction(readActiveFaction(username))
    return subscribeActiveFaction(username, (nextFaction) => {
      setLocalActiveFaction(nextFaction)
    })
  }, [username])

  useEffect(() => {
    let active = true
    void loadMySkillRatings().then((ratings) => {
      if (!active) return
      const tiers: Record<string, string> = {}
      for (const [techId, rating] of Object.entries(ratings)) {
        if (rating?.tier) tiers[techId] = rating.tier
      }
      setLocalSkillTiers(tiers)
    })
    return () => {
      active = false
    }
  }, [username, sessionRevision])

  useEffect(() => {
    if (!inspectDeckTarget) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setInspectDeckTarget(null)
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [inspectDeckTarget])

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    const stillCurrent = () => currentSessionUsername() === username && getSessionRevision() === sessionRevision
    try {
      const [friendsRes, lobbyRes] = await Promise.allSettled([
        fetchFriends({ expectedUsername: username ?? undefined }),
        fetchBattleLobby(username ?? ''),
      ])
      if (!stillCurrent()) return
      if (friendsRes.status === 'fulfilled') {
        setData(friendsRes.value)
      } else {
        const reason = friendsRes.reason
        setError(reason instanceof ApiError ? reason.message : '暂时无法读取练习小队')
      }
      if (lobbyRes.status === 'fulfilled') {
        setLobby(lobbyRes.value)
      }
    } finally {
      if (stillCurrent()) setLoading(false)
    }
  }, [username, sessionRevision])

  useEffect(() => {
    setData(null)
    setLobby(null)
    setNotice('')
    setError('')
    setOpeningScore(false)
    setChallengeTarget(null)
    setInspectDeckTarget(null)
    setActiveBattle(null)
    lastChallengeTargetRef.current = null
  }, [username, sessionRevision])

  useEffect(() => {
    void load()
  }, [load])

  const sessions = data?.together ?? []
  const actionable = useMemo(() => new Set(sessions.map((session) => session.id)), [sessions])
  const friendCount = data?.friends.length ?? 0
  const practicedCount = data?.friends.filter((friend) => friend.practicedToday).length ?? 0
  const invitedCount = sessions.filter((session) => session.status === 'invited').length
  const presentation = usePresentation()
  const isQueenWorld = presentation?.activeProtagonist?.templateId === 'yiyi-queen'
  const heroArt = isQueenWorld
    ? {
        lead: resolvePrivateAssetUrl('./assets/generated/avatar-yiyi-queen-20260907.webp', username, DEFAULT_CHARACTER_ASSETS.pangda),
        buddy: resolvePrivateAssetUrl('./assets/generated/avatar-rainbow-kitty-20260907.webp', username, DEFAULT_CHARACTER_ASSETS.momo),
      }
    : FRIENDS_HERO_DEFAULT
  const ringRatio = friendCount > 0 ? practicedCount / friendCount : 0

  const myPoints = lobby?.myStatus.points ?? progress?.points ?? 0
  const wagerPoints = lobby?.myStatus.wagerPoints ?? 15
  const myOwnedCount = lobby?.myStatus.ownedSpiritCount ?? 0
  const myFaction: GuitarFactionId = localActiveFaction ?? lobby?.myStatus.activeFaction ?? 'fingerstyle'
  const myFactionMeta = GUITAR_FACTION_BY_ID[myFaction]
  const myDeckPreview = lobby?.myStatus.deckPreview ?? []
  const canPointsBattle = myPoints >= wagerPoints
  const canCaptureBattle = lobby ? lobby.myStatus.canCaptureBattle : myOwnedCount > 0

  const playerBuffOptions = useMemo(() => {
    const mastered = new Set<string>(Object.keys(localSkillTiers))
    if (progress) {
      for (const techId of progress.craftedTechniqueIds ?? []) mastered.add(techId)
      for (const [techId, keys] of Object.entries(progress.passedScoreKeysByTechnique ?? {})) {
        if ((keys?.length ?? 0) >= 3) mastered.add(techId)
      }
    }
    return {
      activeFaction: myFaction,
      allocatedStats: mergeAllocatedStats(progress?.allocatedStats, lobby?.myStatus.allocatedStats),
      masteredTechniqueIds: [...mastered],
      ratedTiersByTechnique: localSkillTiers,
    }
  }, [myFaction, progress, lobby?.myStatus.allocatedStats, localSkillTiers])

  const lobbyFriendById = useMemo(() => {
    const map = new Map<string, SpiritLobbyChallenger>()
    for (const f of lobby?.friends ?? []) map.set(f.id, f)
    return map
  }, [lobby])

  const mentors = useMemo(() => {
    if (lobby?.mentors && lobby.mentors.length > 0) {
      return lobby.mentors.map((m) => ({
        ...m,
        avatarUrl: mentorAvatarFor(m.id, m.avatarUrl),
      }))
    }
    return FALLBACK_MENTORS
  }, [lobby])

  const recentStats = useMemo(() => {
    const list = lobby?.recentBattles ?? []
    const wins = list.filter((b) => b.outcome === 'won').length
    const losses = list.filter((b) => b.outcome === 'lost').length
    return { wins, losses, latest: list[0] ?? null }
  }, [lobby])

  const openCardVault = (targetTab: SpiritVaultTab = 'catalog') => {
    try {
      sessionStorage.setItem(SPIRIT_INITIAL_TAB_KEY, targetTab)
    } catch {
      /* ignore */
    }
    setVaultInitialTab(targetTab)
    if (onView) onView('spiritCards')
    else setActiveTab('spirit')
  }

  const handleOpenStakeDialog = (target: ChallengeTarget) => {
    setBattleStartError('')
    lastChallengeTargetRef.current = target
    setChallengeTarget(target)
  }

  const handleConfirmStartBattle = async (stakeMode: SpiritBattleStakeMode) => {
    if (!challengeTarget || startingBattle) return
    setStartingBattle(true)
    setBattleStartError('')
    try {
      const battle = await startSpiritBattle({ opponentId: challengeTarget.id, stakeMode }, username ?? '')
      lastChallengeTargetRef.current = challengeTarget
      setActiveBattleOppAvatar(challengeTarget.avatarUrl)
      setActiveBattle(battle)
      setChallengeTarget(null)
    } catch (cause) {
      setBattleStartError(
        cause instanceof ApiError
          ? cause.message
          : copy('暂时无法发起对战，请稍后重试。', 'Unable to start duel right now. Please retry.'),
      )
    } finally {
      setStartingBattle(false)
    }
  }

  const run = async (task: () => Promise<unknown>, success: string) => {
    setNotice('')
    setError('')
    const stillCurrent = () => currentSessionUsername() === username && getSessionRevision() === sessionRevision
    try {
      await task()
      if (stillCurrent()) {
        setNotice(success)
        await load()
      }
    } catch (reason) {
      if (stillCurrent()) setError(reason instanceof ApiError ? reason.message : copy('操作失败，请稍后重试', 'Action failed. Please try again.'))
    }
  }

  const openScore = async (title: string) => {
    if (openingScore) return
    setOpeningScore(true)
    setNotice('')
    setError('')
    const stillCurrent = () => currentSessionUsername() === username && getSessionRevision() === sessionRevision
    try {
      const remote = await reconcileScoreLinks()
      if (!stillCurrent()) return
      const local = await getAllRecords<StoredScore>('scores')
      if (!stillCurrent()) return
      const matches = [...local, ...(remote?.serverOnly ?? [])].filter((score) => score.title === title)
      const unique = new Map(matches.map((score) => [score.serverId ?? score.scoreKey ?? score.id, score]))
      if (unique.size !== 1) {
        setNotice(
          unique.size === 0
            ? copy('你的曲谱库还没有这首曲目，请先添加曲谱。', 'This piece is not in your library yet. Add the score first.')
            : copy('曲谱库中有多首同名曲目，请在练习页手动选谱。', 'Several scores share this title. Select the right score in Practice.'),
        )
        return
      }
      const match = [...unique.values()][0]
      const full = match.serverOnly && match.serverId ? await hydrateServerScore(match.serverId) : match
      if (!stillCurrent()) return
      if (!full?.draft) throw new Error(copy('暂时无法打开这张曲谱，请稍后重试。', 'Unable to open this score. Please try again.'))
      const score = { ...full, id: 'current', serverOnly: undefined } as StoredScore
      await saveScoreWithHistory(score)
      if (!stillCurrent()) return
      await pushSelectScore(score)
      if (stillCurrent()) {
        if (onView) onView('practice')
        else window.location.hash = '#practice'
      }
    } catch (reason) {
      if (stillCurrent()) setError(reason instanceof Error ? reason.message : copy('选谱失败，请重试。', 'Unable to select the score. Please retry.'))
    } finally {
      if (stillCurrent()) setOpeningScore(false)
    }
  }

  return (
    <main className="page friends-page duo-bc-friends friends-v7" aria-label="练习伙伴">
      <header className="friends-page-head" style={{ ['--friends-hero-bg' as never]: `url("${FRIENDS_HERO_BG}")` }}>
        <div className="friends-hero-text">
          <div className="friends-head-title-row">
            <h1>
              <UsersRound size={24} aria-hidden="true" />
              练习伙伴
            </h1>
            {activeTab === 'friends' && (
              <button type="button" className="quiet friends-refresh" onClick={() => void load()} disabled={loading}>
                <RefreshCw size={15} className={loading ? 'friends-spin' : ''} />
                刷新
              </button>
            )}
          </div>
          <div className="friends-hero-badges-row">
            <span className="friends-hero-visual-pill">🎸 {copy('同班共练', 'Co-Practice')}</span>
            <span className="friends-hero-visual-pill">🃏 {copy('3D琴灵卡', '3D Spirits')}</span>
            <span className="friends-hero-visual-pill">⚔️ {copy('炉石对战', 'Card Duel')}</span>
            {data && (
              <span className="friends-count-pill">
                <Users size={14} aria-hidden="true" />
                {friendCount}位同班伙伴
              </span>
            )}
          </div>
        </div>
        <div className="friends-hero-art" aria-hidden="true">
          <img className="friends-hero-lead" src={heroArt.lead} alt="" />
          <img className="friends-hero-buddy" src={heroArt.buddy} alt="" />
        </div>
      </header>

      <nav className="duo-bc-tabs" aria-label={copy('伙伴与卡牌切换', 'Friends & Cards Tabs')}>
        <button
          type="button"
          aria-pressed={activeTab === 'friends'}
          className={`duo-bc-tab${activeTab === 'friends' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('friends')}
        >
          <UsersRound size={17} aria-hidden="true" />
          {copy('伙伴与对战大厅', 'Friends & Arena')}
        </button>
        <button
          type="button"
          aria-pressed={activeTab === 'spirit'}
          className={`duo-bc-tab${activeTab === 'spirit' ? ' is-active' : ''}`}
          onClick={() => {
            setVaultInitialTab('catalog')
            setActiveTab('spirit')
          }}
        >
          <Sparkles size={17} aria-hidden="true" />
          {copy('我的卡牌馆', 'My Card Vault')}
        </button>
        <button
          type="button"
          aria-pressed={activeTab === 'badges'}
          className={`duo-bc-tab${activeTab === 'badges' ? ' is-active' : ''}`}
          onClick={() => setActiveTab('badges')}
        >
          <Trophy size={17} aria-hidden="true" />
          {copy('收藏与荣誉', 'Collection & Honors')}
        </button>
      </nav>

      {activeTab === 'friends' && (
        <>
          {/* ── L1 Dual-Core Hero Entry Banner (My Card Vault + Hearthstone Spirit Arena) ── */}
          <section className="tcg-friends-dual-hero" aria-label={copy('我的卡牌馆与对战竞技场入口', 'Card Vault & Battle Arena')}>
            {/* Left Hero Card: My Card Vault & Six-Faction Deck */}
            <article className="tcg-hero-vault-card">
              <div className="tcg-hero-card-top">
                <div className="tcg-l1-card-head-row">
                  <span
                    className="tcg-vault-active-faction-chip"
                    style={{
                      background: myFactionMeta.badgeBg,
                      color: myFactionMeta.lipColor,
                      borderColor: myFactionMeta.borderColor,
                    }}
                  >
                    <GuitarFactionCrestSvg factionId={myFaction} size={15} />
                    {copy(`${myFactionMeta.name}【${myFactionMeta.keywordLabel}】`, `${myFactionMeta.nameEn}`)}
                  </span>
                  <button
                    type="button"
                    className="tcg-l2-info-trigger"
                    aria-expanded={vaultInfoOpen}
                    onClick={() => setVaultInfoOpen((v) => !v)}
                    title={copy('查看练琴赋能说明', 'How guitar practice buffs cards')}
                  >
                    ⓘ {copy('赋能说明', 'Buff Info')}
                  </button>
                </div>
                <div className="tcg-l1-title-strip">
                  <h2>{copy('我的卡牌馆', 'My Card Vault')}</h2>
                  <div className="tcg-l1-kpi-chips">
                    <span className="tcg-l1-kpi-chip">🃏 {myOwnedCount}/200</span>
                    <span className="tcg-l1-kpi-chip is-emerald">⚡ {copy('练琴强化', 'Skill Buff')}</span>
                  </div>
                </div>
                {vaultInfoOpen && (
                  <p className="tcg-l2-popover-note">
                    {copy(
                      `六大吉他阵营共 200 张 3D 琴灵战卡。真实练琴掌握技巧与分配属性点，可直接强化卡牌攻防与减费！`,
                      `200 3D Spirit Cards across 6 Guitar Factions. Real guitar practice directly buffs card ATK, HP & cost!`,
                    )}
                  </p>
                )}
              </div>

              {/* 4 Mini 3D Plush TCG Cards Preview with Distinct Skill Chips */}
              <div className="tcg-hero-mini-fan" aria-label={copy('我的出战卡组预览', 'My Active Deck Preview')}>
                {(myDeckPreview.length > 0 ? myDeckPreview : FALLBACK_MENTORS[0].deckPreview).slice(0, 4).map((card) => {
                  const fMeta = GUITAR_FACTION_BY_ID[card.faction] ?? myFactionMeta
                  const fullCard = previewCardToSpiritCard(card)
                  const skillChip = summarizeSpiritSkillChips(fullCard, english, 1)[0]
                  return (
                    <button
                      type="button"
                      key={card.id}
                      className="tcg-hero-mini-card"
                      style={{ borderColor: fMeta.borderColor, background: fMeta.surfaceBg }}
                      onClick={() => setDossierCard(fullCard)}
                      title={`${fullCard.title} · 点击查看人物故事、精灵任务与技能详解`}
                    >
                      <div className="tcg-hero-mini-top">
                        <span className="tcg-hero-mini-cost">💎{card.cost}</span>
                        <GuitarFactionCrestSvg factionId={card.faction} size={13} />
                      </div>
                      <div className="tcg-hero-mini-art is-3d-frame">
                        <Spirit3dPortraitVisual
                          cardId={fullCard.id}
                          faction={fullCard.faction}
                          title={fullCard.title}
                        />
                      </div>
                      <b>{fullCard.title}</b>
                      {skillChip && (
                        <span className={`tcg-hero-mini-skill is-tone-${skillChip.tone}`}>
                          {skillChip.icon}{skillChip.label}
                        </span>
                      )}
                      <small>
                        ⚔{card.attack} · ♥{card.health}
                      </small>
                    </button>
                  )
                })}
              </div>

              <div className="tcg-hero-card-ctas">
                <button type="button" className="tcg-v8-btn-primary" onClick={() => openCardVault('catalog')}>
                  <Layers size={16} aria-hidden="true" />
                  {copy('进入卡牌馆', 'Card Vault')}
                </button>
                <button type="button" className="tcg-v8-btn-ghost" onClick={() => openCardVault('deck')}>
                  <Sparkles size={16} aria-hidden="true" />
                  {copy('组牌 (8卡)', 'Build Deck')}
                </button>
              </div>
            </article>

            {/* Right Hero Card: Hearthstone-Lite Spirit Battle Arena */}
            <article className="tcg-hero-arena-card">
              <div className="tcg-hero-arena-top">
                <div className="tcg-l1-card-head-row">
                  <span className="tcg-arena-eyebrow">
                    <Swords size={14} aria-hidden="true" />
                    {copy('AI 实时对战', 'Live AI Duel')}
                  </span>
                  <button
                    type="button"
                    className="tcg-l2-info-trigger is-purple"
                    aria-expanded={arenaInfoOpen}
                    onClick={() => setArenaInfoOpen((v) => !v)}
                    title={copy('查看赛制规则', 'View match rules')}
                  >
                    ⓘ {copy('赛制说明', 'Rules')}
                  </button>
                </div>
                <h2>{copy('琴灵对战竞技场', 'Spirit Duel Arena')}</h2>
              </div>

              <div className="tcg-hero-arena-stats">
                <div className="tcg-arena-stat-pill">
                  <span>{copy('可用积分', 'Points')}</span>
                  <strong>★ {myPoints}</strong>
                </div>
                <div className="tcg-arena-stat-pill">
                  <span>{copy('战绩', 'Record')}</span>
                  <strong>
                    {recentStats.wins} {copy('胜', 'W')} · {recentStats.losses} {copy('负', 'L')}
                  </strong>
                </div>
              </div>

              <div className="tcg-arena-mode-badges">
                <span className="tcg-mode-visual-badge is-points">🏆 {copy(`积分赛 ±${wagerPoints}分`, `±${wagerPoints} Pts`)}</span>
                <span className="tcg-mode-visual-badge is-capture">🃏 {copy('夺卡赛 ±1卡', '±1 Card')}</span>
                <span className="tcg-mode-visual-badge is-theme">🪵 {copy('4大琴台', '4 Boards')}</span>
              </div>

              {arenaInfoOpen && (
                <div className="tcg-hero-arena-rules-hint">
                  <span>🏆 {copy(`积分赛：胜 +${wagerPoints} / 败 -${wagerPoints} 分（<${wagerPoints} 分锁定，绝不丢卡）`, `${wagerPoints} Pts Wager`)}</span>
                  <span>🃏 {copy('夺卡赛：0 分也能玩，胜者缴获对方 1 张战卡，败方损失 1 张卡！', 'Winner captures 1 Spirit Card!')}</span>
                </div>
              )}

              {recentStats.latest && (
                <p className="tcg-hero-recent-line">
                  📜 {copy('最近一局：', 'Latest: ')}
                  {recentStats.latest.opponentName} ·{' '}
                  {recentStats.latest.outcome === 'won' ? copy('🎉 获胜', '🎉 Won') : copy('🎸 惜败', '🎸 Defeat')}
                  {recentStats.latest.capturedCard
                    ? `（${recentStats.latest.capturedCard.direction === 'won' ? '缴获' : '损失'}【${recentStats.latest.capturedCard.title}】）`
                    : recentStats.latest.pointsDelta !== 0
                      ? `（${recentStats.latest.pointsDelta > 0 ? `+${recentStats.latest.pointsDelta}` : recentStats.latest.pointsDelta} 积分）`
                      : ''}
                </p>
              )}

              <div className="tcg-hero-card-ctas">
                <button
                  type="button"
                  className="tcg-v8-btn-duel"
                  onClick={() => {
                    const firstMentor = mentors[0]
                    if (firstMentor) {
                      handleOpenStakeDialog({
                        id: firstMentor.id,
                        displayName: firstMentor.displayName,
                        isMentor: true,
                        avatarUrl: mentorAvatarFor(firstMentor.id, firstMentor.avatarUrl),
                        points: firstMentor.points,
                        faction: firstMentor.faction,
                        deckPreview: firstMentor.deckPreview,
                        tagline: firstMentor.tagline,
                      })
                    }
                  }}
                >
                  <Swords size={16} aria-hidden="true" />
                  {copy('快速挑战阵营导师', 'Quick Duel Mentor')}
                </button>
              </div>
            </article>
          </section>

          {notice && (
            <p className="notice friends-notice" role="status">
              {notice}
            </p>
          )}
          {error && (
            <p className="notice" role="alert">
              {error}
              <button type="button" className="quiet" onClick={() => void load()}>
                重试
              </button>
            </p>
          )}
          {loading && !data && (
            <section className="sd-panel friends-empty friends-loading" role="status" aria-live="polite">
              <span className="friends-skel" />
              <span className="friends-skel friends-skel-short" />
              <b>正在寻找练习伙伴…</b>
            </section>
          )}
          {!loading && data && data.friends.length === 0 && (
            <section className="sd-panel friends-empty">
              <UsersRound size={34} />
              <b>还没有同班练习伙伴</b>
              <span>让老师绑定更多学员后，就能在这里一起练琴、互相挑战卡组啦；现在可以先挑战下方三位阵营导师！</span>
            </section>
          )}

          {data && data.friends.length > 0 && (
            <div className="friends-stage">
              <section className="friends-list" aria-label="练习伙伴动态">
                {data.friends.map((friend: SocialFriend) => {
                  const session = friendSession(friend.id, sessions)
                  const together = togetherState(friend.id, session)
                  const builtin = friend.character
                    ? builtinCharacterAsset({ ...friend.character, templateId: friend.character.templateId ?? undefined })
                    : null
                  const fallbackAsset = builtin
                    ? resolvePrivateAssetUrl(builtin, currentSessionUsername(), NEUTRAL_CHARACTER_ASSET)
                    : NEUTRAL_CHARACTER_ASSET
                  const characterAsset = friend.character?.assetUrl ?? fallbackAsset
                  const incoming = session?.ownerId === friend.id && session.status === 'invited'
                  const canInvite = !session
                  const canComplete = session?.status === 'active'
                  const stepStates: StepState[] = friend.practicedToday
                    ? ['done', 'done', 'active']
                    : ['active', 'pending', 'pending']

                  const friendLobby = lobbyFriendById.get(friend.id)
                  const friendFaction = friendLobby?.faction ?? deterministicFriendFaction(friend.id)
                  const friendFactionMeta = GUITAR_FACTION_BY_ID[friendFaction]
                  const friendDeckPreview = friendLobby?.deckPreview ?? []

                  return (
                    <article className={`friend-card${friend.practicedToday ? ' is-practiced' : ''}`} key={friend.id}>
                      <div className="friend-card-head">
                        <FriendAvatar
                          key={`${username}:${friend.id}:${characterAsset}:${fallbackAsset}`}
                          friend={friend}
                          src={characterAsset}
                          fallbackAsset={fallbackAsset}
                        />
                        <div className="friend-name">
                          <div className="tcg-friend-title-line">
                            <b>{friend.displayName}</b>
                            <span
                              className="tcg-friend-faction-badge"
                              style={{
                                background: friendFactionMeta.badgeBg,
                                color: friendFactionMeta.lipColor,
                                borderColor: friendFactionMeta.borderColor,
                              }}
                            >
                              <GuitarFactionCrestSvg factionId={friendFaction} size={14} />
                              {english ? friendFactionMeta.nameEn : `${friendFactionMeta.name}阵营`}
                            </span>
                          </div>
                          <small>{friend.character?.name ?? '角色准备中'}</small>
                          <span className="friend-class-badge">
                            <GraduationCap size={13} aria-hidden="true" />
                            同一位老师 · 同一支练习小队
                          </span>
                        </div>
                        <div className={`friend-status-card${friend.practicedToday ? ' is-done' : ''}`}>
                          <span className="friend-status-icon" aria-hidden="true">
                            {friend.practicedToday ? <Check size={22} /> : <Clock3 size={22} />}
                          </span>
                          <div className="friend-status-text">
                            <b>{friend.practicedToday ? '今天已练' : '今天还没练'}</b>
                            <small>{friend.practicedToday ? '保持节奏，明天也一起加油！' : '开始练习吧，一起加油！'}</small>
                          </div>
                        </div>
                      </div>

                      <div className="friend-progress" role="group" aria-label={friend.practicedToday ? '今日练习已完成' : '今日练习待开始'}>
                        {PROGRESS_STEPS.map(({ label, Icon }, index) => (
                          <Fragment key={label}>
                            {index > 0 && <span className="friend-step-line" aria-hidden="true" />}
                            <div className={`friend-step is-${stepStates[index]}`}>
                              <span className="friend-step-dot">
                                <Icon size={19} aria-hidden="true" {...(label === '待开始' ? { fill: 'currentColor' } : {})} />
                              </span>
                              <span className="friend-step-label">{label}</span>
                            </div>
                          </Fragment>
                        ))}
                      </div>

                      <button
                        type="button"
                        className="friend-score-row"
                        style={{ width: '100%', textAlign: 'start', color: 'inherit', font: 'inherit', border: 0 }}
                        disabled={!friend.currentScore || openingScore}
                        onClick={() => friend.currentScore && void openScore(friend.currentScore)}
                        aria-label={copy(
                          `练习曲目：${friend.currentScore ?? '还没有选曲'}`,
                          `Practice piece: ${friend.currentScore ?? 'No score selected'}`,
                        )}
                      >
                        <span className="friend-score-icon" aria-hidden="true">
                          <Music2 size={21} />
                        </span>
                        <div className="friend-score-text">
                          <b>
                            {copy('在练曲目', 'Practicing')} · {friend.currentScore ?? copy('还没有选曲', 'No score selected')}
                          </b>
                        </div>
                        <ChevronRight className="friend-score-arrow" size={20} aria-hidden="true" />
                      </button>

                      {friend.character?.equippedItems.length ? (
                        <p className="friend-items">道具：{friend.character.equippedItems.map((item) => item.name).join('、')}</p>
                      ) : null}

                      <div className="friend-stats">
                        <div className="friend-stat">
                          <span className="friend-stat-icon friend-stat-icon-points" aria-hidden="true">
                            <Medal size={20} />
                          </span>
                          <div className="friend-stat-text">
                            <span>积分</span>
                            <b>★ {friendLobby?.points ?? friend.points}</b>
                          </div>
                        </div>
                        <div className="friend-stat">
                          <span className="friend-stat-icon friend-stat-icon-power" aria-hidden="true">
                            <BarChart3 size={20} />
                          </span>
                          <div className="friend-stat-text">
                            <span>乐力值</span>
                            <b>{friend.musicPower}</b>
                          </div>
                        </div>
                        <div className="friend-stat">
                          <span className="friend-stat-icon friend-stat-icon-time" aria-hidden="true">
                            <Clock3 size={20} />
                          </span>
                          <div className="friend-stat-text">
                            <span>累计练习</span>
                            <b>{formatMinutes(friend.totalSeconds)}</b>
                          </div>
                        </div>
                      </div>

                      {/* Friend's Battle Deck Preview Strip + Full 8-Card Inspector Trigger */}
                      <div className="tcg-friend-deck-strip">
                        <div className="tcg-friend-deck-strip-head">
                          <span className="tcg-friend-deck-label">
                            🃏 {copy(`TA 的出战卡组（${friendDeckPreview.length || 8}张）`, `Battle Deck (${friendDeckPreview.length || 8})`)}
                          </span>
                          <button
                            type="button"
                            className="tcg-inspect-deck-btn"
                            onClick={() =>
                              setInspectDeckTarget({
                                id: friend.id,
                                displayName: friend.displayName,
                                isMentor: false,
                                avatarUrl: characterAsset,
                                points: friendLobby?.points ?? friend.points,
                                faction: friendFaction,
                                deckName: friendLobby?.deckName,
                                deckPreview: friendDeckPreview,
                                tagline: friendLobby?.tagline,
                              })
                            }
                          >
                            <Eye size={13} aria-hidden="true" />
                            {copy('查看完整卡组', 'Inspect Deck')}
                          </button>
                        </div>
                        <MiniDeckPreviewTags cards={friendDeckPreview} faction={friendFaction} english={english} onInspectCard={(c) => setDossierCard(c)} />
                      </div>

                      {together && (
                        <p className={`friend-together-state is-${together.tone}`} role={together.tone === 'incoming' ? 'status' : undefined}>
                          <HeartHandshake size={15} aria-hidden="true" />
                          {together.label}
                        </p>
                      )}
                      {friend.incomingPoke?.date === data.today && (
                        <p className="friend-incoming-poke" role="status">
                          对方刚刚提醒了你，今天一起练琴吗？
                        </p>
                      )}

                      <div className="friend-actions tcg-friend-actions">
                        <button
                          type="button"
                          className="quiet friend-poke"
                          disabled={Boolean(friend.poke?.date === data.today)}
                          onClick={() =>
                            void run(
                              () => pokeFriend(friend.id),
                              friend.poke?.date === data.today ? '今天已经提醒过啦' : `已提醒 ${friend.displayName}，一起练琴吧`,
                            )
                          }
                        >
                          <Bell size={15} />
                          {friend.poke?.date === data.today ? '今天已提醒' : '提醒一下'}
                        </button>
                        {incoming && session && (
                          <button type="button" className="primary" onClick={() => void run(() => actTogether(session.id, 'accept'), '已加入一起练习')}>
                            <HeartHandshake size={15} />
                            接受一起练
                          </button>
                        )}
                        {canInvite && (
                          <button
                            type="button"
                            className="primary"
                            onClick={() => void run(() => inviteTogether(friend.id), `已向 ${friend.displayName} 发出一起练习邀请`)}
                          >
                            <HeartHandshake size={15} />
                            一起练习
                          </button>
                        )}
                        {canComplete && session && (
                          <button
                            type="button"
                            className="primary"
                            onClick={() => void run(() => actTogether(session.id, 'complete'), '已提交真实练习记录；双方完成后各得 +10 分')}
                          >
                            <HeartHandshake size={15} />
                            提交练习记录
                          </button>
                        )}
                        {session && actionable.has(session.id) && session.status === 'completed' && (
                          <span className="friend-complete">一起练完成 · 各 +10 分</span>
                        )}

                        <button
                          type="button"
                          className="tcg-v8-btn-duel"
                          onClick={() =>
                            handleOpenStakeDialog({
                              id: friend.id,
                              displayName: friend.displayName,
                              isMentor: false,
                              avatarUrl: characterAsset,
                              points: friendLobby?.points ?? friend.points,
                              faction: friendFaction,
                              deckName: friendLobby?.deckName,
                              deckPreview: friendDeckPreview,
                              tagline: friendLobby?.tagline,
                            })
                          }
                        >
                          <Swords size={15} aria-hidden="true" />
                          {copy('挑战 TA 的卡组', 'Challenge Deck')}
                        </button>
                      </div>
                    </article>
                  )
                })}
              </section>

              <aside className="friends-together" aria-label="一起练">
                <div className="friends-together-head">
                  <span className="friends-together-icon" aria-hidden="true">
                    <HeartHandshake size={22} />
                  </span>
                  <div className="friends-together-title">
                    <b>一起练</b>
                    <small>和伙伴完成练习，获得额外积分！</small>
                  </div>
                </div>
                <div className="friends-ring-wrap">
                  <Music2 className="friends-ring-note friends-ring-note-a" size={26} aria-hidden="true" />
                  <Music2 className="friends-ring-note friends-ring-note-b" size={21} aria-hidden="true" />
                  <Music2 className="friends-ring-note friends-ring-note-c" size={17} aria-hidden="true" />
                  <svg className="friends-ring" viewBox="0 0 160 160" role="img" aria-label={`今日练习进度 ${practicedCount}/${friendCount}`}>
                    <circle className="friends-ring-track" cx="80" cy="80" r={RING_RADIUS} />
                    <circle
                      className="friends-ring-value"
                      cx="80"
                      cy="80"
                      r={RING_RADIUS}
                      strokeDasharray={RING_LENGTH}
                      strokeDashoffset={RING_LENGTH * (1 - ringRatio)}
                    />
                  </svg>
                  <div className="friends-ring-text">
                    <b>
                      {practicedCount}/{friendCount}
                    </b>
                    <span>今日练习进度</span>
                  </div>
                </div>
                <div className="friends-reward">
                  <span className="friends-reward-icon" aria-hidden="true">
                    <Gift size={24} />
                  </span>
                  <div className="friends-reward-text">
                    <b>+10</b>
                    <small>一起练奖励</small>
                  </div>
                </div>
                <p className="friends-together-note">双方都完成今天的真实练习后，会各得额外积分。</p>
                {invitedCount > 0 && (
                  <p className="friends-invite-alert">
                    <b>{invitedCount}</b> 个待处理邀请
                  </p>
                )}
              </aside>
            </div>
          )}

          {/* ── All-Weather AI Faction Mentor Challenge Section ── */}
          <section className="tcg-mentors-section" aria-label={copy('阵营导师 AI 挑战赛', 'Faction Mentor AI Challenges')}>
            <div className="tcg-mentors-head tcg-mentors-head-compact">
              <h2>⚔️ {copy('阵营导师挑战', 'Faction Mentors')}</h2>
              <div className="tcg-l1-kpi-chips">
                <span className="tcg-l1-kpi-chip">🤖 {copy('AI 实时控牌', 'Live AI')}</span>
                <span className="tcg-l1-kpi-chip">🏆 ±{wagerPoints} / 🃏 {copy('夺卡', 'Capture')}</span>
              </div>
            </div>

            <div className="tcg-mentors-grid">
              {mentors.map((mentor) => {
                const fMeta = GUITAR_FACTION_BY_ID[mentor.faction]
                const avatar = mentorAvatarFor(mentor.id, mentor.avatarUrl)
                return (
                  <article key={mentor.id} className="tcg-mentor-card" title={mentor.tagline}>
                    <div className="tcg-mentor-top">
                      <img src={avatar} alt={mentor.displayName} className="tcg-mentor-avatar" />
                      <div className="tcg-mentor-meta">
                        <div className="tcg-friend-title-line">
                          <b>{mentor.displayName}</b>
                          <span
                            className="tcg-friend-faction-badge"
                            style={{
                              background: fMeta.badgeBg,
                              color: fMeta.lipColor,
                              borderColor: fMeta.borderColor,
                            }}
                          >
                            <GuitarFactionCrestSvg factionId={mentor.faction} size={14} />
                            {english ? fMeta.nameEn : `${fMeta.name}【${fMeta.keywordLabel}】`}
                          </span>
                        </div>
                        <span className="tcg-mentor-kpis">
                          ★ {mentor.points} · 🎵 {mentor.musicPower}
                        </span>
                      </div>
                    </div>
                    <div className="tcg-mentor-deck-block">
                      <div className="tcg-friend-deck-strip-head">
                        <span className="tcg-friend-deck-label">
                          🃏 {copy(`导师卡组（${mentor.deckPreview.length || 8}张）`, `Deck (${mentor.deckPreview.length || 8})`)}
                        </span>
                        <button
                          type="button"
                          className="tcg-inspect-deck-btn"
                          onClick={() =>
                            setInspectDeckTarget({
                              id: mentor.id,
                              displayName: mentor.displayName,
                              isMentor: true,
                              avatarUrl: avatar,
                              points: mentor.points,
                              faction: mentor.faction,
                              deckName: mentor.deckName,
                              deckPreview: mentor.deckPreview,
                              tagline: mentor.tagline,
                            })
                          }
                        >
                          <Eye size={13} aria-hidden="true" />
                          {copy('查看完整卡组', 'Inspect Deck')}
                        </button>
                      </div>
                      <MiniDeckPreviewTags cards={mentor.deckPreview} faction={mentor.faction} english={english} onInspectCard={(c) => setDossierCard(c)} />
                    </div>

                    <button
                      type="button"
                      className="tcg-v8-btn-duel is-full"
                      onClick={() =>
                        handleOpenStakeDialog({
                          id: mentor.id,
                          displayName: mentor.displayName,
                          isMentor: true,
                          avatarUrl: avatar,
                          points: mentor.points,
                          faction: mentor.faction,
                          deckName: mentor.deckName,
                          deckPreview: mentor.deckPreview,
                          tagline: mentor.tagline,
                        })
                      }
                    >
                      <Swords size={16} aria-hidden="true" />
                      {copy('挑战 TA 的卡组', 'Challenge Mentor Deck')}
                    </button>
                  </article>
                )
              })}
            </div>
          </section>
        </>
      )}

      {activeTab === 'spirit' && (
        <section aria-label={copy('我的卡牌馆', 'My Card Vault')}>
          <SpiritCardsHub
            initialTab={vaultInitialTab}
            progress={progress}
            onView={onView}
            onBack={() => setActiveTab('friends')}
          />
        </section>
      )}

      {activeTab === 'badges' && (
        <section aria-label={copy('挑战徽章与收藏', 'Badges & Collection')}>
          <CollectionAlbum
            progress={progress ?? createProgress()}
            embeddedInVault
            onOpenSpiritCards={() => openCardVault('catalog')}
          />
        </section>
      )}

      {/* ── Friend / Mentor Full 8-Card Deck Inspector Modal ── */}
      {inspectDeckTarget &&
        createPortal(
          (() => {
            const fMeta = GUITAR_FACTION_BY_ID[inspectDeckTarget.faction]
            const cards = inspectDeckTarget.deckPreview.slice(0, 8)
            const mana = summarizeDeckMana(cards)
            return (
              <div className="tcg-stake-overlay" onClick={() => setInspectDeckTarget(null)}>
                <section
                  className="tcg-deck-inspect-modal"
                  role="dialog"
                  aria-modal="true"
                  aria-labelledby="tcg-deck-inspect-title"
                  onClick={(event) => event.stopPropagation()}
                >
                  <button
                    type="button"
                    className="tcg-stake-close"
                    aria-label={copy('关闭', 'Close')}
                    onClick={() => setInspectDeckTarget(null)}
                  >
                    <X size={18} />
                  </button>

                  <header className="tcg-stake-head">
                    <img
                      src={inspectDeckTarget.avatarUrl}
                      alt={inspectDeckTarget.displayName}
                      className="tcg-stake-avatar"
                    />
                    <div className="tcg-stake-head-copy">
                      <span className="tcg-stake-eyebrow">
                        {copy('完整 8 卡出战阵容详情 · 赛前侦察', 'Full 8-Card Battle Roster · Scout Opponent')}
                      </span>
                      <h2 id="tcg-deck-inspect-title">
                        {inspectDeckTarget.displayName} · {inspectDeckTarget.deckName || `${fMeta.name}出战卡组`}
                      </h2>
                      <p className="tcg-inspect-meta-line">
                        <span
                          className="tcg-friend-faction-badge"
                          style={{
                            background: fMeta.badgeBg,
                            color: fMeta.lipColor,
                            borderColor: fMeta.borderColor,
                          }}
                        >
                          <GuitarFactionCrestSvg factionId={inspectDeckTarget.faction} size={14} />
                          {english ? fMeta.nameEn : `${fMeta.name} · ${fMeta.realmName}`}
                        </span>
                        <span>★ {inspectDeckTarget.points} {copy('积分', 'Pts')}</span>
                        <span>🃏 {cards.length || 8}/8 {copy('张战卡', 'Cards')}</span>
                      </p>
                    </div>
                  </header>

                  <div className="tcg-inspect-summary-grid">
                    <div
                      className="tcg-inspect-faction-hero-box"
                      style={{ borderColor: fMeta.borderColor, background: fMeta.surfaceBg }}
                    >
                      <div className="tcg-inspect-hero-power-title">
                        <Zap size={15} aria-hidden="true" />
                        <b>
                          {copy(
                            `阵营英雄技能：${fMeta.heroPowerName}（💎 ${fMeta.heroPowerCost} 费）`,
                            `Hero Power: ${fMeta.heroPowerNameEn} (${fMeta.heroPowerCost} Mana)`,
                          )}
                        </b>
                      </div>
                      <p>{fMeta.heroPowerDesc}</p>
                      <small>
                        {copy(
                          `专属词条【${fMeta.keywordLabel}】：${fMeta.keywordDesc}`,
                          `Keyword [${fMeta.keywordLabelEn}]: ${fMeta.keywordDescEn}`,
                        )}
                      </small>
                    </div>

                    <div className="tcg-inspect-mana-box" aria-label={copy('法力分布摘要', 'Mana Curve Summary')}>
                      <div className="tcg-inspect-mana-head">
                        <span>{copy('法力分布 (1~6费)', 'Mana Curve (1-6)')}</span>
                        <b>💎 {copy(`均费 ${mana.avgCost}`, `Avg ${mana.avgCost}`)}</b>
                      </div>
                      <div className="tcg-mana-bars tcg-inspect-mana-bars">
                        {mana.curve.map((count, idx) => (
                          <div key={idx + 1} className="tcg-mana-bar-col">
                            <small>{count}</small>
                            <div className="tcg-mana-bar-track">
                              <span style={{ height: `${(count / mana.maxBucket) * 100}%` }} />
                            </div>
                            <b>{idx + 1}</b>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>

                  {cards.length > 0 ? (
                    <div className="tcg-inspect-cards-grid" aria-label={copy('完整出战卡牌列表', 'Full Deck Cards')}>
                      {cards.map((card, idx) => {
                        const full = previewCardToSpiritCard(card)
                        return (
                          <div key={`${card.id}-${idx}`} className="tcg-inspect-card-cell">
                            <SpiritCardFace
                              card={full}
                              english={english}
                              variant="compact"
                              onClick={() => setDossierCard(full)}
                              onInspectSkill={(c) => setDossierCard(c)}
                            />
                            {card.isLoaner && (
                              <span className="tcg-inspect-loaner-pill">{copy('见习助战', 'Starter')}</span>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  ) : (
                    <p className="tcg-inspect-empty-note">
                      {copy(
                        `该伙伴当前将携带【${fMeta.name}】见习守护 8 卡阵容出战，开战后即可交锋！`,
                        `This opponent deploys the 8-card ${fMeta.nameEn} starter roster in battle!`,
                      )}
                    </p>
                  )}

                  <footer className="tcg-inspect-footer">
                    <button
                      type="button"
                      className="tcg-v8-btn-ghost"
                      onClick={() => setInspectDeckTarget(null)}
                    >
                      {copy('关闭', 'Close')}
                    </button>
                    <button
                      type="button"
                      className="tcg-v8-btn-duel"
                      onClick={() => {
                        const target = inspectDeckTarget
                        setInspectDeckTarget(null)
                        handleOpenStakeDialog(target)
                      }}
                    >
                      <Swords size={16} aria-hidden="true" />
                      {copy('挑战 TA', 'Challenge Now')}
                    </button>
                  </footer>
                </section>
              </div>
            )
          })(),
          document.body,
        )}

      {/* ── Duel Stake Contract Confirmation Modal ── */}
      {challengeTarget &&
        createPortal(
          <div className="tcg-stake-overlay" onClick={() => !startingBattle && setChallengeTarget(null)}>
            <section
              className="tcg-stake-modal"
              role="dialog"
              aria-modal="true"
              aria-labelledby="tcg-stake-modal-title"
              onClick={(event) => event.stopPropagation()}
            >
              <button
                type="button"
                className="tcg-stake-close"
                aria-label={copy('关闭', 'Close')}
                disabled={startingBattle}
                onClick={() => setChallengeTarget(null)}
              >
                <X size={18} />
              </button>

              <header className="tcg-stake-head">
                <img src={challengeTarget.avatarUrl} alt={challengeTarget.displayName} className="tcg-stake-avatar" />
                <div className="tcg-stake-head-copy">
                  <span className="tcg-stake-eyebrow">{copy('炉石在线卡牌对决 · 选择本局契约', 'Spirit Card Duel · Select Match Wager')}</span>
                  <h2 id="tcg-stake-modal-title">
                    {copy(`挑战 ${challengeTarget.displayName}`, `Challenge ${challengeTarget.displayName}`)}
                  </h2>
                  <p>
                    ★ {challengeTarget.points} {copy('积分', 'Pts')} ·{' '}
                    {GUITAR_FACTION_BY_ID[challengeTarget.faction].name}阵营（【
                    {GUITAR_FACTION_BY_ID[challengeTarget.faction].keywordLabel}】）
                  </p>
                </div>
              </header>

              <div className="tcg-stake-wallet-banner">
                <span>
                  {copy('你的当前积分：', 'Your Points: ')}
                  <b>★ {myPoints}</b>
                </span>
                <span>
                  {copy('你的精灵战卡：', 'Your Spirit Cards: ')}
                  <b>{myOwnedCount} {copy('张', 'Cards')}</b>
                </span>
              </div>

              {/* Opponent Battle Deck Preview Summary inside Stake Dialog */}
              <div className="tcg-stake-deck-summary" aria-label={copy('对手出战卡组摘要', 'Opponent Deck Preview')}>
                <div className="tcg-stake-deck-summary-head">
                  <span>
                    🃏 {copy(
                      `对手出战卡组（${challengeTarget.deckPreview.length || 8}张${challengeTarget.deckPreview.length > 0 ? ` · 均费 💎 ${summarizeDeckMana(challengeTarget.deckPreview).avgCost}` : ''}）`,
                      `Opponent Deck (${challengeTarget.deckPreview.length || 8})`,
                    )}
                  </span>
                  <button
                    type="button"
                    className="tcg-inspect-deck-btn"
                    disabled={startingBattle}
                    onClick={() => {
                      const target = challengeTarget
                      setChallengeTarget(null)
                      setInspectDeckTarget(target)
                    }}
                  >
                    <Eye size={13} aria-hidden="true" />
                    {copy('查看完整8卡', 'View Full Deck')}
                  </button>
                </div>
                <MiniDeckPreviewTags
                  cards={challengeTarget.deckPreview}
                  faction={challengeTarget.faction}
                  english={english}
                  maxVisible={8}
                  onInspectCard={(c) => setDossierCard(c)}
                />
              </div>

              <div className="tcg-stake-options">
                {/* Option 1: 15 Points Wager Duel */}
                <div className={`tcg-stake-option-card${!canPointsBattle ? ' is-locked' : ''}`}>
                  <div className="tcg-stake-opt-head">
                    <Trophy size={22} className="tcg-stake-opt-icon is-gold" aria-hidden="true" />
                    <div>
                      <h3>{copy(`积分挑战赛（押注 ${wagerPoints} 积分）`, `Points Duel (Wager ${wagerPoints} Pts)`)}</h3>
                      <p>
                        {copy(
                          `获胜赢取 +${wagerPoints} 积分，战败扣除 ${wagerPoints} 积分，卡牌安全不损失。`,
                          `Win +${wagerPoints} points, lose -${wagerPoints} points. Your cards stay safe.`,
                        )}
                      </p>
                    </div>
                  </div>

                  {!canPointsBattle && (
                    <p className="tcg-stake-lock-warning" role="status">
                      <Lock size={14} aria-hidden="true" />
                      {copy(
                        `当前积分不足 ${wagerPoints} 分，无法开启积分赛（快去练琴打卡赚积分，或选择下方夺卡挑战）`,
                        `Under ${wagerPoints} points — practice guitar to earn points, or choose Card Capture Duel below!`,
                      )}
                    </p>
                  )}

                  <button
                    type="button"
                    className="tcg-v8-btn-primary is-full"
                    disabled={!canPointsBattle || startingBattle}
                    onClick={() => void handleConfirmStartBattle('points')}
                  >
                    {!startingBattle &&
                      (!canPointsBattle ? (
                        <Lock size={15} aria-hidden="true" />
                      ) : (
                        <Trophy size={16} aria-hidden="true" />
                      ))}
                    {startingBattle
                      ? copy('正在连接棋盘…', 'Starting…')
                      : !canPointsBattle
                        ? copy(`积分不足 ${wagerPoints} 分（已锁定）`, `Need ${wagerPoints} Points`)
                        : copy(`开启 ${wagerPoints} 积分挑战赛`, `Start ${wagerPoints}-Point Duel`)}
                  </button>
                </div>

                {/* Option 2: High-Stakes Card Capture Duel */}
                <div className={`tcg-stake-option-card is-capture${!canCaptureBattle ? ' is-locked' : ''}`}>
                  <div className="tcg-stake-opt-head">
                    <ShieldAlert size={22} className="tcg-stake-opt-icon is-crimson" aria-hidden="true" />
                    <div>
                      <h3>{copy('夺卡挑战赛（败方被缴获 1 张卡牌）', 'Card Capture Duel (Loser Loses 1 Card)')}</h3>
                      <p>
                        {copy(
                          '积分不足 15 分也能开启！只要拥有至少 1 张精灵战卡即可押注出战。',
                          'Playable even under 15 points as long as you own at least 1 Spirit Card!',
                        )}
                      </p>
                    </div>
                  </div>

                  <p className="tcg-stake-risk-banner">
                    <AlertTriangle size={15} aria-hidden="true" />
                    <span>
                      {copy(
                        '刺激夺卡局：AI 将操控对手卡组应战，获胜可缴获对方 1 张战卡，战败将损失自己 1 张精灵卡！',
                        'High-Stakes Capture: AI controls opponent deck. Win to capture 1 enemy card; lose and 1 of your Spirit Cards is captured!',
                      )}
                    </span>
                  </p>

                  {!canCaptureBattle && (
                    <p className="tcg-stake-lock-warning" role="status">
                      <Lock size={14} aria-hidden="true" />
                      {copy(
                        '你还没有已解锁的精灵战卡，请先去练琴开每日宝箱或前往卡牌馆召唤 1 张战卡！',
                        'Unlock at least 1 Spirit Card from a daily practice chest or summon altar first!',
                      )}
                    </p>
                  )}

                  <button
                    type="button"
                    className="tcg-v8-btn-duel is-full"
                    disabled={!canCaptureBattle || startingBattle}
                    onClick={() => void handleConfirmStartBattle('capture')}
                  >
                    {!startingBattle &&
                      (!canCaptureBattle ? (
                        <Lock size={15} aria-hidden="true" />
                      ) : (
                        <Swords size={16} aria-hidden="true" />
                      ))}
                    {startingBattle
                      ? copy('正在开启夺卡战场…', 'Starting…')
                      : !canCaptureBattle
                        ? copy('需至少拥有 1 张精灵卡', 'Need ≥1 Spirit Card')
                        : copy('接受风险 · 开启夺卡挑战赛', 'Start Card Capture Duel')}
                  </button>
                </div>
              </div>

              {battleStartError && (
                <p className="tcg-stake-error" role="alert">
                  {battleStartError}
                </p>
              )}
            </section>
          </div>,
          document.body,
        )}

      {/* ── Full Spirit Worldbuilding Dossier Modal from any Card on FriendsPage ── */}
      {dossierCard && (
        <SpiritCardDossierModal
          card={dossierCard}
          english={english}
          isOwned
          buffOptions={playerBuffOptions}
          onNavigate={(v) => {
            if (onView) onView(v)
            else window.location.hash = `#${v}`
          }}
          zIndex={1520}
          onClose={() => setDossierCard(null)}
        />
      )}

      {/* ── Live Hearthstone-Lite Spirit Battle Arena ── */}
      {activeBattle && (
        <SpiritBattleArena
          initialBattle={activeBattle}
          playerAvatarUrl={heroArt.lead}
          opponentAvatarUrl={activeBattleOppAvatar}
          playerBuffOptions={playerBuffOptions}
          onBattleUpdated={(updated) => {
            setActiveBattle(updated)
            if (updated.status !== 'ongoing') {
              void load()
            }
          }}
          onPlayAgain={() => {
            const oppId = activeBattle.opponentId
            const oppKind = activeBattle.opponentKind
            const matchedMentor = mentors.find((m) => m.id === oppId)
            const matchedLobbyFriend = lobbyFriendById.get(oppId)
            const matchedSocialFriend = data?.friends.find((f) => f.id === oppId)
            const fallbackTarget = lastChallengeTargetRef.current?.id === oppId ? lastChallengeTargetRef.current : null

            const resolvedAvatar =
              matchedMentor
                ? mentorAvatarFor(matchedMentor.id, matchedMentor.avatarUrl)
                : activeBattleOppAvatar ?? fallbackTarget?.avatarUrl ?? DEFAULT_CHARACTER_ASSETS.pangda
            const resolvedPoints =
              matchedMentor?.points ??
              matchedLobbyFriend?.points ??
              matchedSocialFriend?.points ??
              fallbackTarget?.points ??
              0
            const resolvedDeckPreview =
              matchedMentor?.deckPreview ??
              matchedLobbyFriend?.deckPreview ??
              fallbackTarget?.deckPreview ??
              []
            const resolvedFaction =
              matchedMentor?.faction ??
              matchedLobbyFriend?.faction ??
              fallbackTarget?.faction ??
              activeBattle.aiHero.faction

            setActiveBattle(null)
            void load()
            handleOpenStakeDialog({
              id: oppId,
              displayName: matchedMentor?.displayName ?? matchedLobbyFriend?.displayName ?? matchedSocialFriend?.displayName ?? activeBattle.opponentName,
              isMentor: oppKind === 'mentor',
              avatarUrl: resolvedAvatar,
              points: resolvedPoints,
              faction: resolvedFaction,
              deckName: matchedMentor?.deckName ?? matchedLobbyFriend?.deckName ?? fallbackTarget?.deckName,
              deckPreview: resolvedDeckPreview,
              tagline: matchedMentor?.tagline ?? matchedLobbyFriend?.tagline ?? fallbackTarget?.tagline,
            })
          }}
          onGoPractice={() => {
            setActiveBattle(null)
            if (onView) onView('practice')
            else window.location.hash = '#practice'
          }}
          onClose={() => {
            setActiveBattle(null)
            void load()
          }}
        />
      )}
    </main>
  )
}
