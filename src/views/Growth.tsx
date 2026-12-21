import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Award, ChevronDown, ChevronRight, Flame, Medal, Sparkles, Star, Trophy, Users, Zap } from 'lucide-react'
import { normalizeCatalogItemId, SHOP_ITEMS, skillLevel, type Progress } from '../domain/progress'
import { daySecondsMap, personalBests, weekSeconds, type PersonalBests, type PracticeSessionLite } from '../domain/engagement'
import { musicPowerBreakdown } from '../domain/power'
import { TECHNIQUE_BY_ID, TECHNIQUES, type TechniqueId } from '../domain/skills'
import { fetchSkillsOverview, type SkillOverviewItem } from '../lib/api/skills'
import { currentSessionUsername, findAccount } from '../domain/accounts'
import { builtinCharacterAsset, NEUTRAL_CHARACTER_ASSET } from '../domain/encouragements'
import { resolvePrivateAssetUrl } from '../domain/privateAssets'
import { loadMySkillRatings, TIER_META, TIER_ORDER, type SkillRatings, type SkillTier } from '../domain/skillRating'
import { type StageReaction, type StageReactionTrigger } from '../domain/stageReaction'
import { fetchFriends, type SocialFriend } from '../lib/api/social'
import { getSessionRevision, getSessionUser } from '../lib/api/auth'
import { onProgressResync } from '../lib/api/progressSync'
import { PersonalBestPanel } from '../components/PersonalBestPanel'
import { getRecord, getAllRecords } from '../lib/db'
import {
  type View,
  useToday,
  type StoredScore,
  learnerDailyGoalMinutes,
  learnerWeeklyGoalSessions,
  learnerTimezone,
  loadStreakShieldRecord,
  type SessionRecordLite,
  useProtagonistPresentation,
} from './shared'
import { WeeklyProgressSummary } from '../components/progress/WeeklyProgressSummary'
import { GUITAR_FACTION_BY_ID, isGuitarFactionId, type GuitarFactionId, type GuitarFactionMeta } from '../domain/factions'
import { readActiveFaction, subscribeActiveFaction } from '../domain/factionStorage'
import './growth.css'
import '../components/progress/weekly-progress-summary.css'

function weekStart(date: string) {
  const value = new Date(`${date}T12:00:00Z`)
  if (!Number.isFinite(value.getTime())) return null
  const day = value.getUTCDay() || 7
  value.setUTCDate(value.getUTCDate() - day + 1)
  return value.toISOString().slice(0, 10)
}

function resolveUserFaction(username: string | null, progress: Progress): GuitarFactionMeta {
  const saved = readActiveFaction(username)
  if (saved) return GUITAR_FACTION_BY_ID[saved]
  const fallbackId: GuitarFactionId =
    progress.guitarClass === 'classical'
      ? 'classical'
      : progress.guitarClass === 'folk'
        ? 'strum_vocal'
        : 'fingerstyle'
  return GUITAR_FACTION_BY_ID[fallbackId]
}

type ShieldTone = 'flame' | 'green' | 'sky' | 'gold' | 'purple'

const SHIELD_PALETTES: Record<ShieldTone, { outer: string; inner: string; highlight: string; lip: string }> = {
  flame: { outer: '#FF9600', inner: '#FFB020', highlight: '#FFE07D', lip: '#CC7800' },
  green: { outer: '#58CC02', inner: '#6EE014', highlight: '#B8F774', lip: '#46A302' },
  sky: { outer: '#1CB0F6', inner: '#3CC2FF', highlight: '#A6E5FF', lip: '#1899D6' },
  gold: { outer: '#FFC800', inner: '#FFD633', highlight: '#FFF099', lip: '#E5A400' },
  purple: { outer: '#CE82FF', inner: '#DC9EFF', highlight: '#F1D4FF', lip: '#A568CC' },
}

function DuoAchievementShieldSvg({ tone, level }: { tone: ShieldTone; level: 0 | 1 | 2 | 3 }) {
  const locked = level === 0
  const palette = locked
    ? { outer: '#D4D4D8', inner: '#E4E4E7', highlight: '#F4F4F5', lip: '#A1A1AA' }
    : SHIELD_PALETTES[tone]

  return (
    <svg className="gw-v8-shield-svg" viewBox="0 0 64 72" width="56" height="62" fill="none" aria-hidden="true">
      {/* 3D Lip Base */}
      <path
        d="M32 6C19 6 10 10.5 8 13.5V35.5C8 50.8 18.8 61.5 32 67.5C45.2 61.5 56 50.8 56 35.5V13.5C54 10.5 45 6 32 6Z"
        fill={palette.lip}
      />
      {/* Main Shield Face */}
      <path
        d="M32 3.5C19 3.5 10 8 8 11V32.5C8 47.8 18.8 58.5 32 64.5C45.2 58.5 56 47.8 56 32.5V11C54 8 45 3.5 32 3.5Z"
        fill={palette.outer}
      />
      {/* Inner Bevel */}
      <path
        d="M32 9.5C21.8 9.5 14.8 12.8 13.5 14.8V32.2C13.5 44.3 21.8 53 32 58C42.2 53 50.5 44.3 50.5 32.2V14.8C49.2 12.8 42.2 9.5 32 9.5Z"
        fill={palette.inner}
      />
      {/* Glossy Top Left Diagonal Shine */}
      <path
        d="M32 9.5C21.8 9.5 14.8 12.8 13.5 14.8V28.5L35 10C34 9.7 33 9.5 32 9.5Z"
        fill={palette.highlight}
        opacity={locked ? 0.55 : 0.72}
      />
      {/* Center Star Emblem */}
      <path
        d="M32 20L35.2 26.6L42.5 27.6L37.2 32.7L38.5 40L32 36.5L25.5 40L26.8 32.7L21.5 27.6L28.8 26.6L32 20Z"
        fill={locked ? '#FFFFFF' : '#FFFDF2'}
        opacity={locked ? 0.65 : 1}
      />
    </svg>
  )
}

function PodiumCrownSvg({ rank }: { rank: 1 | 2 | 3 }) {
  const fill = rank === 1 ? '#FFC800' : rank === 2 ? '#CBD5E1' : '#F59E0B'
  const stroke = rank === 1 ? '#D97706' : rank === 2 ? '#64748B' : '#B45309'
  return (
    <svg viewBox="0 0 28 22" width="24" height="19" fill="none" aria-hidden="true">
      <path
        d="M3 18L5.2 6.5L10.8 11.5L14 4L17.2 11.5L22.8 6.5L25 18H3Z"
        fill={fill}
        stroke={stroke}
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <rect x="4" y="18" width="20" height="2.6" rx="1.3" fill={stroke} />
    </svg>
  )
}

export function Growth({
  progress,
  onView,
}: {
  progress: Progress
  update?: (next: Progress) => void
  onView: (view: View) => void
  stageReaction?: StageReaction | null
  fireStageReaction?: (trigger: StageReactionTrigger, extra?: { itemName?: string; relatedItemId?: string }) => void
}) {
  const { t, i18n } = useTranslation()
  const { t: growthText } = useTranslation('growth')
  const g = (text: string, values?: Record<string, unknown>) =>
    String(growthText(text, { keySeparator: false, nsSeparator: false, defaultValue: text, ...values }))
  const skillText = (text: string) =>
    String(t(text, { ns: 'skills', keySeparator: false, nsSeparator: false, defaultValue: text }))
  const english = i18n.language.startsWith('en')
  const copy = (zh: string, en: string) => (english ? en : zh)

  const username = currentSessionUsername()
  const sessionRevision = getSessionRevision()
  const protagonist = useProtagonistPresentation(progress)
  const goalTimezone = learnerTimezone()
  const goalDate = useToday(goalTimezone)
  const checkedInToday = progress.checkIns.some((checkIn) => checkIn.date === goalDate)

  // Listen to faction switches across SettingsPage, SpiritCardsHub, and ShopPage via canonical factionStorage
  const [activeFaction, setActiveFaction] = useState<GuitarFactionMeta>(() => resolveUserFaction(username, progress))
  useEffect(() => {
    setActiveFaction(resolveUserFaction(username, progress))
    const unsubscribe = subscribeActiveFaction(username, (factionId) => {
      setActiveFaction(GUITAR_FACTION_BY_ID[factionId])
    })
    const onLegacyFactionChange = () => setActiveFaction(resolveUserFaction(username, progress))
    window.addEventListener('tingxian:faction-changed', onLegacyFactionChange)
    return () => {
      unsubscribe()
      window.removeEventListener('tingxian:faction-changed', onLegacyFactionChange)
    }
  }, [username, progress.guitarClass]) // eslint-disable-line react-hooks/exhaustive-deps

  // Server & local skills overview + teacher ratings
  const [skillsReadRequest, setSkillsReadRequest] = useState(0)
  const [remoteSkills, setRemoteSkills] = useState<{
    username: string | null
    revision: number
    status: 'loading' | 'ready' | 'error'
    ids: TechniqueId[]
    items: SkillOverviewItem[]
  }>({ username, revision: sessionRevision, status: 'loading', ids: [], items: [] })
  const [localRatings, setLocalRatings] = useState<SkillRatings>({})

  useEffect(() => onProgressResync(() => setSkillsReadRequest((req) => req + 1)), [])
  useEffect(() => {
    let active = true
    const stillCurrent = () => active && currentSessionUsername() === username && getSessionRevision() === sessionRevision
    setRemoteSkills({ username, revision: sessionRevision, status: 'loading', ids: [], items: [] })
    void loadMySkillRatings().then((loaded) => {
      if (stillCurrent()) setLocalRatings(loaded)
    })
    void fetchSkillsOverview({ expectedUsername: username ?? undefined })
      .then((overview) => {
        if (stillCurrent()) {
          setRemoteSkills({
            username,
            revision: sessionRevision,
            status: 'ready',
            ids: overview.skills.filter((skill) => skill.mastered).map((skill) => skill.id),
            items: overview.skills,
          })
        }
      })
      .catch(() => {
        if (stillCurrent()) setRemoteSkills({ username, revision: sessionRevision, status: 'error', ids: [], items: [] })
      })
    return () => {
      active = false
    }
  }, [username, sessionRevision, skillsReadRequest])

  const skillsCurrent = remoteSkills.username === username && remoteSkills.revision === sessionRevision
  const confirmedSkillIds = skillsCurrent ? remoteSkills.ids : []
  const remoteSkillItems = skillsCurrent ? remoteSkills.items : []

  const power = musicPowerBreakdown(progress, confirmedSkillIds)
  const POWER_PER_LEVEL = 100
  const powerLevel = Math.floor(power.total / POWER_PER_LEVEL) + 1

  // Local practice sessions & Personal Bests
  const [localSessions, setLocalSessions] = useState<PracticeSessionLite[] | null>(null)
  const [localSessionsStatus, setLocalSessionsStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [localSessionsRead, setLocalSessionsRead] = useState(0)
  const [p13Bests, setP13Bests] = useState<PersonalBests | null>(null)

  useEffect(() => {
    let active = true
    setLocalSessionsStatus('loading')
    void Promise.all([
      getAllRecords<SessionRecordLite>('sessions'),
      getRecord<StoredScore>('scores', 'current').catch(() => undefined),
      loadStreakShieldRecord(),
    ])
      .then(([records, current, shield]) => {
        if (!active) return
        setLocalSessions(records)
        setLocalSessionsStatus('ready')
        setP13Bests(
          personalBests({
            progress,
            sessions: records as PracticeSessionLite[],
            scoreKey: current?.scoreKey,
            goalMinutes: learnerDailyGoalMinutes(),
            shieldProtectedDates: shield.protectedDates,
          }),
        )
      })
      .catch(() => {
        if (active) setLocalSessionsStatus('error')
      })
    return () => {
      active = false
    }
  }, [progress, localSessionsRead, username, sessionRevision])

  // Classmates / Squad Leaderboard
  const [rankMetric, setRankMetric] = useState<'points' | 'power'>('points')
  const [friendsState, setFriendsState] = useState<{ status: 'loading' | 'ready' | 'error'; friends: SocialFriend[] }>({
    status: 'loading',
    friends: [],
  })
  const [friendsRetry, setFriendsRetry] = useState(0)

  useEffect(() => {
    let active = true
    const stillCurrent = () => active && currentSessionUsername() === username && getSessionRevision() === sessionRevision
    setFriendsState({ status: 'loading', friends: [] })
    void fetchFriends({ expectedUsername: username ?? undefined })
      .then((res) => {
        if (stillCurrent()) setFriendsState({ status: 'ready', friends: res.friends ?? [] })
      })
      .catch(() => {
        if (stillCurrent()) setFriendsState({ status: 'error', friends: [] })
      })
    return () => {
      active = false
    }
  }, [username, sessionRevision, friendsRetry])

  const selfDisplayName =
    (username ? findAccount(username)?.displayName : undefined) ||
    getSessionUser()?.displayName ||
    protagonist.name ||
    username ||
    copy('我', 'Me')
  const selfTotalSeconds = localSessions?.reduce((sum, item) => sum + (item.seconds ?? 0), 0) ?? 0
  const selfSessionId = getSessionUser()?.id

  const classmateRows = friendsState.friends
    .filter((friend) => friend.id !== selfSessionId)
    .map((friend) => {
      const builtin = friend.character
        ? builtinCharacterAsset({ ...friend.character, templateId: friend.character.templateId ?? undefined })
        : null
      const fallbackAsset = builtin
        ? resolvePrivateAssetUrl(builtin, username, NEUTRAL_CHARACTER_ASSET)
        : NEUTRAL_CHARACTER_ASSET
      const rawFriendFaction =
        (friend as { activeFaction?: unknown; faction?: unknown }).activeFaction ??
        (friend as { faction?: unknown }).faction
      const friendFactionMeta = isGuitarFactionId(rawFriendFaction) ? GUITAR_FACTION_BY_ID[rawFriendFaction] : null
      return {
        id: friend.id,
        isSelf: false,
        displayName: friend.displayName,
        characterName: friend.character?.name ?? '',
        avatarSrc: friend.character?.assetUrl ?? fallbackAsset,
        points: friend.points,
        musicPower: friend.musicPower,
        totalSeconds: friend.totalSeconds,
        practicedToday: friend.practicedToday,
        factionMeta: friendFactionMeta,
      }
    })

  const leaderboardRows = [
    {
      id: '__self__',
      isSelf: true,
      displayName: selfDisplayName,
      characterName: protagonist.name,
      avatarSrc: protagonist.asset,
      points: progress.points,
      musicPower: power.total,
      totalSeconds: selfTotalSeconds,
      practicedToday: checkedInToday,
      factionMeta: activeFaction,
    },
    ...classmateRows,
  ].sort((a, b) => {
    const primaryA = rankMetric === 'points' ? a.points : a.musicPower
    const primaryB = rankMetric === 'points' ? b.points : b.musicPower
    if (primaryB !== primaryA) return primaryB - primaryA
    const secondaryA = rankMetric === 'points' ? a.musicPower : a.points
    const secondaryB = rankMetric === 'points' ? b.musicPower : b.points
    if (secondaryB !== secondaryA) return secondaryB - secondaryA
    if (b.totalSeconds !== a.totalSeconds) return b.totalSeconds - a.totalSeconds
    return a.isSelf ? -1 : b.isSelf ? 1 : a.displayName.localeCompare(b.displayName, 'zh-CN')
  })

  const selfRank = leaderboardRows.findIndex((row) => row.isSelf) + 1

  // ── 5-Tier Skill Master Trophy Shelf (D / C / B / A / S) ──
  const [selectedTier, setSelectedTier] = useState<SkillTier | null>(null)

  const skillsByTier: Record<SkillTier, Array<{ id: TechniqueId; name: string; note?: string; ratedAt?: string }>> = {
    D: [],
    C: [],
    B: [],
    A: [],
    S: [],
  }

  for (const tech of TECHNIQUES) {
    const local = localRatings[tech.id]
    const remote = remoteSkillItems.find((item) => item.id === tech.id)
    const effectiveTier: SkillTier | null = local?.tier ?? remote?.teacherTier ?? remote?.tier ?? null
    if (effectiveTier && TIER_ORDER.includes(effectiveTier)) {
      skillsByTier[effectiveTier].push({
        id: tech.id,
        name: skillText(TECHNIQUE_BY_ID[tech.id]?.name ?? tech.name),
        note: local?.note,
        ratedAt: local?.ratedAt ?? remote?.lastEvidence?.createdAt,
      })
    }
  }

  const isTierEarned = (tier: SkillTier) =>
    progress.inventory.includes(TIER_META[tier].medalItemId) || skillsByTier[tier].length > 0

  const earnedTrophyCount = TIER_ORDER.filter(isTierEarned).length

  // ── L2 Duolingo 3-Stage Achievement Badges (Lv.1 -> Lv.2 -> Lv.3) ──
  const bestStreakDays = Math.max(
    progress.streak,
    p13Bests?.longestStreakDays ?? 0,
    ...(progress.awardedMilestones ?? [0]),
  )
  const totalCheckIns = progress.checkIns.length
  const masteredSkillSet = new Set<string>([
    ...confirmedSkillIds,
    ...Object.keys(localRatings),
    ...TECHNIQUES.filter((tech) => skillLevel(progress, tech.id) > 0 || progress.craftedTechniqueIds.includes(tech.id)).map(
      (tech) => tech.id,
    ),
  ])
  const masteredSkillsCount = masteredSkillSet.size

  const ownedShopCatalogValue = SHOP_ITEMS.filter((item) =>
    progress.inventory.some((ownedId) => normalizeCatalogItemId(ownedId) === item.id),
  ).reduce((sum, item) => sum + item.price, 0)
  const cumulativePoints = Math.max(progress.points, progress.points + ownedShopCatalogValue)

  const scoreAndChestMilestones =
    (progress.evaluatedScoreKeys?.length ?? 0) +
    (progress.claimedTreasures?.length ?? 0) +
    (progress.dailyChestDates?.length ?? 0)

  type BadgeDef = {
    id: string
    tone: ShieldTone
    emoji: string
    title: string
    desc: string
    current: number
    unit: string
    thresholds: readonly [number, number, number]
  }

  const achievementBadges: BadgeDef[] = [
    {
      id: 'streak-torch',
      tone: 'flame',
      emoji: '🔥',
      title: copy('连胜火炬手', 'Streak Torchbearer'),
      desc: copy('保持每日连续练琴打卡（3 / 7 / 21 天）', 'Maintain consecutive daily practice (3 / 7 / 21 days)'),
      current: bestStreakDays,
      unit: copy('天', 'd'),
      thresholds: [3, 7, 21],
    },
    {
      id: 'studio-iron',
      tone: 'green',
      emoji: '🎸',
      title: copy('琴房铁人', 'Studio Iron'),
      desc: copy('累计完成练琴打卡里程碑（5 / 15 / 30 次）', 'Total practice check-ins completed (5 / 15 / 30)'),
      current: totalCheckIns,
      unit: copy('次', 'x'),
      thresholds: [5, 15, 30],
    },
    {
      id: 'skill-pioneer',
      tone: 'sky',
      emoji: '⚡',
      title: copy('技巧开拓者', 'Technique Pioneer'),
      desc: copy('点亮并掌握吉他核心技巧（1 / 3 / 6 项）', 'Master core guitar techniques (1 / 3 / 6 skills)'),
      current: masteredSkillsCount,
      unit: copy('项', ' skills'),
      thresholds: [1, 3, 6],
    },
    {
      id: 'points-tycoon',
      tone: 'gold',
      emoji: '🌟',
      title: copy('积分富翁', 'Points Tycoon'),
      desc: copy('认真练琴积累丰厚积分（50 / 200 / 500 分）', 'Earn practice points (50 / 200 / 500 pts)'),
      current: cumulativePoints,
      unit: copy('分', ' pts'),
      thresholds: [50, 200, 500],
    },
    {
      id: 'score-explorer',
      tone: 'purple',
      emoji: '🧭',
      title: copy('曲谱探索家', 'Score Explorer'),
      desc: copy('完成曲目评测与开启宝箱里程碑（1 / 3 / 6 次）', 'Complete score reviews & open chests (1 / 3 / 6)'),
      current: scoreAndChestMilestones,
      unit: copy('次', 'x'),
      thresholds: [1, 3, 6],
    },
  ]

  const badgeLevelOf = (current: number, thresholds: readonly [number, number, number]): 0 | 1 | 2 | 3 => {
    if (current >= thresholds[2]) return 3
    if (current >= thresholds[1]) return 2
    if (current >= thresholds[0]) return 1
    return 0
  }

  const unlockedBadgeCount = achievementBadges.filter((b) => badgeLevelOf(b.current, b.thresholds) > 0).length

  // Collapsible L2 Weekly Summary & Personal Bests
  const [weeklyOpen, setWeeklyOpen] = useState(false)
  const [bestsOpen, setBestsOpen] = useState(false)

  const weeklyGoalSessions = learnerWeeklyGoalSessions()
  const localWeekMinutes =
    localSessions === null ? null : Math.round(weekSeconds(daySecondsMap(localSessions), goalDate) / 60)
  const localWeekSessions = progress.checkIns.filter((checkIn) => weekStart(checkIn.date) === weekStart(goalDate)).length
  const weeklySummary = {
    source: 'local' as const,
    status:
      localSessionsStatus !== 'ready'
        ? localSessionsStatus
        : localWeekMinutes === 0 && localWeekSessions === 0
          ? ('empty' as const)
          : ('ready' as const),
    weekMinutes: localWeekMinutes,
    weekSessions: localWeekSessions,
    weekGoalSessions: weeklyGoalSessions,
  }

  const podiumSlots: Array<{ rank: 1 | 2 | 3; entry: (typeof leaderboardRows)[number] | null }> = [
    { rank: 2, entry: leaderboardRows[1] ?? null },
    { rank: 1, entry: leaderboardRows[0] ?? null },
    { rank: 3, entry: leaderboardRows[2] ?? null },
  ]

  return (
    <main className="view-growth page growth-page gw-v6 gw-v8">
      {/* L1 Top Honor Banner */}
      <header className="gw-v8-hero" aria-label={copy('排行与奖杯总览', 'Leaderboard & Trophies Overview')}>
        <div className="gw-v8-hero-title-row">
          <span className="gw-v8-hero-emblem" aria-hidden="true">
            <Trophy size={26} />
          </span>
          <div className="gw-v8-hero-copy">
            <h1>{copy('排行与奖杯', 'Leaderboard & Trophies')}</h1>
            <p>{copy('与同门小队切磋进步，点亮你的五阶技巧奖杯与三级成就盾徽', 'Compete with your squad and unlock 5-tier trophies & 3-stage badges')}</p>
          </div>
        </div>

        <div className="gw-v8-kpi-strip" role="list" aria-label={copy('我的荣誉核心指标', 'Core honor metrics')}>
          <div className="gw-v8-kpi-pill is-rank" role="listitem">
            <span className="gw-v8-kpi-icon" aria-hidden="true"><Trophy size={16} /></span>
            <div>
              <small>{copy('小队排位', 'Squad Rank')}</small>
              <b>{copy(`第 ${selfRank} 名`, `#${selfRank}`)}</b>
            </div>
          </div>
          <div className="gw-v8-kpi-pill is-streak" role="listitem">
            <span className="gw-v8-kpi-icon" aria-hidden="true"><Flame size={16} /></span>
            <div>
              <small>{copy('当前连胜', 'Streak')}</small>
              <b>{copy(`${progress.streak} 天`, `${progress.streak}d`)}</b>
            </div>
          </div>
          <div className="gw-v8-kpi-pill is-power" role="listitem">
            <span className="gw-v8-kpi-icon" aria-hidden="true"><Zap size={16} /></span>
            <div>
              <small>{copy('乐力等级', 'Music Power')}</small>
              <b>{power.total} · Lv.{powerLevel}</b>
            </div>
          </div>
          <div className="gw-v8-kpi-pill is-medals" role="listitem">
            <span className="gw-v8-kpi-icon" aria-hidden="true"><Award size={16} /></span>
            <div>
              <small>{copy('点亮荣誉', 'Honors')}</small>
              <b>{copy(`${earnedTrophyCount}/5 杯 · ${unlockedBadgeCount}/5 徽`, `${earnedTrophyCount}/5 · ${unlockedBadgeCount}/5`)}</b>
            </div>
          </div>
        </div>
      </header>

      {/* L1 Dual Glory Section: Squad Leaderboard + 5-Tier Trophy Cabinet */}
      <div className="gw-v8-dual-glory">
        {/* 1. Squad Leaderboard with Gold/Silver/Bronze Podium */}
        <section className="gw-v6-leaderboard-card gw-v8-leaderboard-card" aria-labelledby="gw-leaderboard-title">
          <div className="gw-v6-pane-head">
            <h2 className="gw-v6-pane-title" id="gw-leaderboard-title">
              <span className="gw-v7-trophy-badge" aria-hidden="true">
                <Trophy size={20} />
              </span>
              {copy('小队排行榜', 'Squad Leaderboard')}
            </h2>
            <div className="gw-v6-metric-switch" role="group" aria-label={copy('排行榜排序方式', 'Sort leaderboard by')}>
              <button
                type="button"
                className={`gw-v6-metric-btn${rankMetric === 'points' ? ' is-active' : ''}`}
                aria-pressed={rankMetric === 'points'}
                onClick={() => setRankMetric('points')}
              >
                {copy('积分榜 ★', 'Points ★')}
              </button>
              <button
                type="button"
                className={`gw-v6-metric-btn${rankMetric === 'power' ? ' is-active' : ''}`}
                aria-pressed={rankMetric === 'power'}
                onClick={() => setRankMetric('power')}
              >
                {copy('乐力值榜 ⚡', 'Power ⚡')}
              </button>
            </div>
          </div>

          {/* Gold / Silver / Bronze 3D Duolingo Podium */}
          <div className="gw-v8-podium" aria-label={copy('前三名领奖台', 'Top 3 Podium')}>
            {podiumSlots.map(({ rank, entry }) => (
              <div
                key={rank}
                className={`gw-v8-podium-slot is-rank-${rank}${entry?.isSelf ? ' is-self' : ''}${!entry ? ' is-empty' : ''}`}
              >
                <span className="gw-v8-podium-crown">
                  <PodiumCrownSvg rank={rank} />
                </span>
                {entry ? (
                  <>
                    <span className="gw-v8-podium-avatar">
                      <img
                        src={entry.avatarSrc}
                        alt=""
                        aria-hidden="true"
                        onError={(event) => {
                          event.currentTarget.src = NEUTRAL_CHARACTER_ASSET
                        }}
                      />
                      <i className="gw-v8-podium-rank-num">{rank}</i>
                    </span>
                    <b className="gw-v8-podium-name">
                      {entry.displayName}
                      {entry.isSelf ? (english ? ' (You)' : '（我）') : ''}
                    </b>
                    {entry.factionMeta ? (
                      <span
                        className="gw-v8-faction-tag"
                        style={{
                          background: entry.factionMeta.badgeBg,
                          color: entry.factionMeta.primaryColor,
                          borderColor: entry.factionMeta.borderColor,
                        }}
                      >
                        {english ? entry.factionMeta.nameEn : `${entry.factionMeta.name}阵营`}
                      </span>
                    ) : (
                      <span className="gw-v8-faction-tag is-squad-fallback">
                        {copy('琴友小队', 'Guitar Squad')}
                      </span>
                    )}
                    <span className="gw-v8-podium-score">
                      {rankMetric === 'points' ? `★ ${entry.points}` : `⚡ ${entry.musicPower}`}
                    </span>
                  </>
                ) : (
                  <>
                    <span className="gw-v8-podium-avatar is-placeholder" aria-hidden="true">
                      <Users size={20} />
                      <i className="gw-v8-podium-rank-num">{rank}</i>
                    </span>
                    <b className="gw-v8-podium-name is-muted">{copy('虚位以待', 'Open Spot')}</b>
                    <span className="gw-v8-faction-tag is-placeholder">{copy('待入驻', 'Open')}</span>
                    <span className="gw-v8-podium-score is-muted">—</span>
                  </>
                )}
              </div>
            ))}
          </div>

          <ol className="gw-v6-rank-list" aria-label={copy('同班伙伴排行列表', 'Classmate ranking list')}>
            {leaderboardRows.map((entry, idx) => {
              const rank = idx + 1
              const rankClass = rank <= 3 ? ` rank-${rank}` : ''
              return (
                <li key={entry.id} className={`gw-v6-rank-row${entry.isSelf ? ' is-self' : ''}`}>
                  <span className={`gw-v6-rank-badge${rankClass}`} aria-label={copy(`第 ${rank} 名`, `Rank ${rank}`)}>
                    {rank}
                  </span>
                  <span className="gw-v6-rank-avatar" aria-hidden="true">
                    <img
                      src={entry.avatarSrc}
                      alt=""
                      aria-hidden="true"
                      onError={(event) => {
                        event.currentTarget.src = NEUTRAL_CHARACTER_ASSET
                      }}
                    />
                  </span>
                  <div className="gw-v6-rank-info">
                    <span className="gw-v6-rank-name">
                      <b>{entry.displayName}</b>
                      {entry.isSelf && <span className="gw-v6-self-pill">{copy('我', 'You')}</span>}
                      {entry.factionMeta && (
                        <span
                          className="gw-v8-faction-tag"
                          style={{
                            background: entry.factionMeta.badgeBg,
                            color: entry.factionMeta.primaryColor,
                            borderColor: entry.factionMeta.borderColor,
                          }}
                        >
                          {english ? entry.factionMeta.nameEn : entry.factionMeta.name}
                        </span>
                      )}
                      {entry.practicedToday && (
                        <span className="gw-v6-today-pill">{copy('今日已练', 'Practiced today')}</span>
                      )}
                    </span>
                    <span className="gw-v6-rank-sub">
                      {entry.characterName ? `${entry.characterName} · ` : ''}
                      {rankMetric === 'points'
                        ? `${copy('乐力值', 'Music power')} ${entry.musicPower}`
                        : `${copy('积分', 'Points')} ${entry.points}`}
                    </span>
                  </div>
                  <span className={`gw-v6-rank-score${rankMetric === 'points' ? ' is-points' : ' is-power'}`}>
                    {rankMetric === 'points' ? `★ ${entry.points}` : `⚡ ${entry.musicPower}`}
                  </span>
                </li>
              )
            })}
          </ol>

          {classmateRows.length === 0 && (
            <div className="gw-v6-rank-empty-note">
              <span>
                {friendsState.status === 'loading'
                  ? copy('正在同步同班练习伙伴…', 'Loading classmates…')
                  : friendsState.status === 'error'
                    ? copy('暂未连上同班伙伴列表，当前如实展示你的个人排位。', 'Unable to load classmates right now. Showing your own standing.')
                    : copy('还没有同班练习伙伴，让老师绑定同班学员后即可一起比拼进步。', 'No classmates linked yet. Ask your teacher to connect classmates to compare progress.')}
              </span>
              {friendsState.status === 'error' ? (
                <button type="button" className="c-v6-btn" onClick={() => setFriendsRetry((n) => n + 1)}>
                  {copy('重试', 'Retry')}
                </button>
              ) : (
                <button type="button" className="c-v6-btn is-sky" onClick={() => onView('friends')}>
                  {copy('练习伙伴 →', 'Partners →')}
                </button>
              )}
            </div>
          )}
        </section>

        {/* 2. 5-Tier Skill Master Trophy Shelf (D / C / B / A / S) */}
        <section className="sd-panel medal-wall gw-v8-trophy-cabinet" aria-labelledby="medal-wall-title">
          <div className="gw-v8-section-head">
            <div>
              <h2 className="sd-section-title" id="medal-wall-title">
                <Medal size={20} aria-hidden="true" />
                {copy('我的荣誉奖杯 · 五阶技巧殿堂', 'My Honor Trophies · 5-Tier Mastery')}
              </h2>
              <p className="gw-v8-section-sub">
                {copy('点击任意奖杯查看对应阶位达标技巧明细；老师首次评定即点亮对应奖杯', 'Click any trophy to inspect rated techniques for that tier')}
              </p>
            </div>
            <span className="gw-v8-count-pill">
              {earnedTrophyCount} / {TIER_ORDER.length}
            </span>
          </div>

          <div className="medal-wall-grid gw-v8-trophy-grid">
            {TIER_ORDER.map((tier) => {
              const earned = isTierEarned(tier)
              const selected = selectedTier === tier
              const count = skillsByTier[tier].length
              return (
                <button
                  key={tier}
                  type="button"
                  className={`medal-wall-item gw-v8-trophy-btn tier-${tier}${earned ? ' is-earned' : ' is-locked'}${selected ? ' is-selected' : ''}`}
                  aria-expanded={selected}
                  aria-label={`${skillText(TIER_META[tier].name)} ${tier} · ${earned ? g('已获得') : g('未获得')}`}
                  onClick={() => setSelectedTier((prev) => (prev === tier ? null : tier))}
                >
                  <span className="gw-v8-trophy-art-wrap">
                    <img
                      src={TIER_META[tier].medalAsset}
                      alt={earned ? g(TIER_META[tier].medalName) : g('{{name}}（未获得）', { name: g(TIER_META[tier].medalName) })}
                    />
                    {!earned && <span className="medal-wall-lock" aria-hidden="true">🔒</span>}
                  </span>
                  <b className="gw-v8-trophy-tier-name">
                    {skillText(TIER_META[tier].name)} {tier}
                  </b>
                  <span className="gw-v8-trophy-status">
                    {count > 0
                      ? copy(`${count} 项技巧`, `${count} skills`)
                      : earned
                        ? g('已获得')
                        : g('未获得')}
                  </span>
                </button>
              )
            })}
          </div>

          {selectedTier ? (
            <div className={`gw-v8-trophy-detail tier-${selectedTier}`} role="region" aria-label={`${TIER_META[selectedTier].name} ${selectedTier} 明细`}>
              <div className="gw-v8-trophy-detail-head">
                <b>
                  {skillText(TIER_META[selectedTier].name)} {selectedTier} · {copy('达标技巧明细', 'Rated Techniques')}
                </b>
                <span className="gw-v8-trophy-reward-tag">
                  {copy(`首次点亮奖励 +${TIER_META[selectedTier].points} 积分`, `First unlock +${TIER_META[selectedTier].points} pts`)}
                </span>
              </div>
              {skillsByTier[selectedTier].length > 0 ? (
                <ul className="gw-v8-trophy-skill-list">
                  {skillsByTier[selectedTier].map((skill) => (
                    <li key={skill.id} className="gw-v8-trophy-skill-item">
                      <div>
                        <b>{skill.name}</b>
                        {skill.note && <small className="gw-v8-trophy-note">“{skill.note}”</small>}
                      </div>
                      {skill.ratedAt && <time dateTime={skill.ratedAt}>{skill.ratedAt.slice(0, 10)}</time>}
                    </li>
                  ))}
                </ul>
              ) : isTierEarned(selectedTier) ? (
                <p className="gw-v8-trophy-empty-copy">
                  {copy('你已点亮该阶荣誉奖杯！前往技能中心继续精进更多技巧吧。', 'You have earned this honor trophy! Visit Skill Hub to master more techniques.')}
                </p>
              ) : (
                <p className="gw-v8-trophy-empty-copy">
                  {copy(
                    `尚未获得${TIER_META[selectedTier].name} ${selectedTier} 奖杯。练习曲目并上传弹奏视频，经老师评定任一技巧达 ${selectedTier} 级即可点亮！`,
                    `Not earned yet. Upload a practice video and earn a ${selectedTier}-tier rating from your teacher to unlock!`,
                  )}
                </p>
              )}
              <div className="gw-v8-trophy-detail-actions">
                <button type="button" className="c-v6-btn is-sky" onClick={() => onView('skills')}>
                  {copy('前往技能中心 →', 'Go to Skill Hub →')}
                </button>
              </div>
            </div>
          ) : (
            !TIER_ORDER.some(isTierEarned) && (
              <p className="medal-wall-empty">{g('完成老师技能评级，点亮你的第一枚奖章。')}</p>
            )
          )}
        </section>
      </div>

      {/* L2 Duolingo 3-Stage Progressive Achievement Badges Wall */}
      <section className="sd-panel gw-v8-badges-wall" aria-labelledby="gw-v8-badges-title">
        <div className="gw-v8-section-head">
          <div>
            <h2 className="sd-section-title" id="gw-v8-badges-title">
              <Sparkles size={20} aria-hidden="true" />
              {copy('练习成就徽章 · Lv.1 → Lv.2 → Lv.3', 'Practice Achievement Badges · Lv.1 → Lv.2 → Lv.3')}
            </h2>
            <p className="gw-v8-section-sub">
              {copy('每一枚徽章均由你的真实打卡、掌握技巧与曲谱里程碑自动进阶点亮', 'Every badge levels up automatically from your real practice milestones')}
            </p>
          </div>
          <span className="gw-v8-count-pill">
            {copy(`已点亮 ${unlockedBadgeCount} / ${achievementBadges.length}`, `${unlockedBadgeCount} / ${achievementBadges.length} Unlocked`)}
          </span>
        </div>

        <div className="gw-v8-badges-grid">
          {achievementBadges.map((badge) => {
            const level = badgeLevelOf(badge.current, badge.thresholds)
            const nextTarget: number =
              level === 0 ? badge.thresholds[0] : level === 1 ? badge.thresholds[1] : badge.thresholds[2]
            const progressPct =
              level === 3
                ? 100
                : Math.min(100, Math.max(0, Math.round((badge.current / Math.max(1, nextTarget)) * 100)))

            return (
              <article
                key={badge.id}
                className={`gw-v8-badge-card tone-${badge.tone} is-lv-${level}`}
                aria-label={`${badge.title} ${level > 0 ? `Lv.${level}` : copy('未解锁', 'Locked')}`}
              >
                <div className="gw-v8-badge-emblem">
                  <DuoAchievementShieldSvg tone={badge.tone} level={level} />
                  <span className={`gw-v8-badge-lv-pill${level === 0 ? ' is-locked' : ''}`}>
                    {level === 3 ? 'MAX · Lv.3' : level > 0 ? `Lv.${level}` : copy('待点亮', 'Lv.0')}
                  </span>
                </div>

                <div className="gw-v8-badge-body">
                  <div className="gw-v8-badge-head">
                    <h3>
                      <span aria-hidden="true">{badge.emoji} </span>
                      {badge.title}
                    </h3>
                    <span className="gw-v8-badge-stars" aria-label={`Level ${level} of 3`}>
                      {[1, 2, 3].map((starIdx) => (
                        <Star
                          key={starIdx}
                          size={14}
                          className={starIdx <= level ? 'is-lit' : 'is-dim'}
                          fill={starIdx <= level ? '#FFC800' : 'none'}
                        />
                      ))}
                    </span>
                  </div>

                  <p className="gw-v8-badge-desc">{badge.desc}</p>

                  <div className="gw-v8-badge-meter">
                    <div
                      className="gw-v8-badge-track"
                      role="progressbar"
                      aria-valuemin={0}
                      aria-valuemax={nextTarget}
                      aria-valuenow={Math.min(badge.current, nextTarget)}
                      aria-label={`${badge.title} ${badge.current}/${nextTarget}`}
                    >
                      <i style={{ width: `${progressPct}%` }} />
                    </div>
                    <span className="gw-v8-badge-progress-copy">
                      <b>
                        {badge.current} / {nextTarget} {badge.unit}
                      </b>
                      <small>
                        {level === 3
                          ? copy('已达成最高荣誉殿堂！', 'Max tier reached!')
                          : copy(
                              `距离 Lv.${level + 1} 还差 ${Math.max(0, nextTarget - badge.current)} ${badge.unit}`,
                              `${Math.max(0, nextTarget - badge.current)} ${badge.unit} to Lv.${level + 1}`,
                            )}
                      </small>
                    </span>
                  </div>
                </div>
              </article>
            )
          })}
        </div>
      </section>

      {/* L2 Collapsible Panels: Weekly Progress Summary & Personal Best Records */}
      <div className="gw-v8-fold-stack">
        <section className={`v8-fold-card${weeklyOpen ? ' is-open' : ''}`} aria-label={copy('本周进步摘要', 'Weekly progress')}>
          <button
            type="button"
            className="v8-fold-header"
            aria-expanded={weeklyOpen}
            onClick={() => setWeeklyOpen((open) => !open)}
          >
            <span className="v8-fold-title">
              <span className="v8-fold-emoji" aria-hidden="true">📈</span>
              <b>{copy('本周进步摘要', 'Weekly Progress Summary')}</b>
            </span>
            <span className="v8-fold-meta">
              <span className="v8-fold-pill">
                {localWeekMinutes !== null
                  ? copy(`${localWeekMinutes} 分钟 · ${localWeekSessions}/${weeklyGoalSessions} 次`, `${localWeekMinutes}m · ${localWeekSessions}/${weeklyGoalSessions}`)
                  : copy('查看详情', 'Details')}
              </span>
              {weeklyOpen ? <ChevronDown size={18} aria-hidden="true" /> : <ChevronRight size={18} aria-hidden="true" />}
            </span>
          </button>
          {weeklyOpen && (
            <div className="v8-fold-body">
              <WeeklyProgressSummary
                compact
                data={weeklySummary}
                onRetry={() => setLocalSessionsRead((value) => value + 1)}
                onOpenFeedback={() => onView('teacherBoard')}
              />
            </div>
          )}
        </section>

        <section className={`v8-fold-card${bestsOpen ? ' is-open' : ''}`} aria-label={copy('个人最佳纪录', 'Personal Bests')}>
          <button
            type="button"
            className="v8-fold-header"
            aria-expanded={bestsOpen}
            onClick={() => setBestsOpen((open) => !open)}
          >
            <span className="v8-fold-title">
              <span className="v8-fold-emoji" aria-hidden="true">🏅</span>
              <b>{copy('个人最佳纪录', 'Personal Best Records')}</b>
            </span>
            <span className="v8-fold-meta">
              <span className="v8-fold-pill">
                {p13Bests && p13Bests.longestStreakDays > 0
                  ? copy(`最佳连胜 ${p13Bests.longestStreakDays} 天`, `Best streak ${p13Bests.longestStreakDays}d`)
                  : copy('查看五项最佳纪录', 'View 5 records')}
              </span>
              {bestsOpen ? <ChevronDown size={18} aria-hidden="true" /> : <ChevronRight size={18} aria-hidden="true" />}
            </span>
          </button>
          {bestsOpen && (
            <div className="v8-fold-body">
              {p13Bests ? (
                <PersonalBestPanel bests={p13Bests} />
              ) : (
                <p className="gw-v8-loading-note">{copy('正在汇总个人最佳练习纪录…', 'Loading personal best records…')}</p>
              )}
            </div>
          )}
        </section>
      </div>
    </main>
  )
}
