import { useTranslation } from 'react-i18next'
import { useEffect, useRef, useState } from 'react'
import {
  BookOpen,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  CloudDownload,
  Crown,
  Egg,
  Globe2,
  GraduationCap,
  HeartHandshake,
  Image as ImageIcon,
  LockKeyhole,
  LogOut,
  Medal,
  ScrollText,
  Settings2,
  Shield,
  Sparkles,
  Swords,
  Target,
  UserRound,
  Users,
  X,
  Zap,
} from 'lucide-react'
import { skillLevel, type Progress } from '../domain/progress'
import {
  DEFAULT_IP_STAGE_BACKGROUND_ID,
  DEFAULT_STAGE_BACKGROUND_ID,
  getStageBackground,
  STAGE_BACKGROUNDS,
} from '../domain/avatar'
import { allocateStatPoint, availableStatPoints, STATS, type StatId } from '../domain/stats'
import { musicPowerBreakdown } from '../domain/power'
import {
  GUITAR_FACTIONS,
  GUITAR_FACTION_BY_ID,
  isGuitarFactionId,
  type GuitarFactionId,
  type GuitarFactionMeta,
} from '../domain/factions'
import { readActiveFaction, subscribeActiveFaction, writeActiveFaction } from '../domain/factionStorage'
import { EGG_COLLECTION, INVENTORY_EGG_COLLECTION } from '../components/collection/eggCollection'
import { AppDialog } from '../components/AppDialog'
import BitmapImage from '../components/BitmapImage'
import { PROGRESS_SYNC_LABEL, onProgressResync, type ProgressSyncState } from '../lib/api/progressSync'
import { fetchSkillsOverview } from '../lib/api/skills'
import { TECHNIQUE_BY_ID, type TechniqueId } from '../domain/skills'
import { getAllRecords, getRecord, putRecord } from '../lib/db'
import { ThemeSettings } from '../components/theme/ThemeSettings'
import { LanguageControl } from '../components/LanguageControl'
import { currentSessionUsername, getStoryPack, updateAccount, type Account } from '../domain/accounts'
import {
  changePassword as changePasswordOnServer,
  getSessionUser,
  getSessionRevision,
  patchLearnerProfile,
} from '../lib/api/auth'
import { apiFetch, ApiError } from '../lib/api/client'
import { type PointLedgerEntry } from '../lib/api/practice'
import { DAILY_GOAL_OPTIONS } from '../domain/world'
import { loadMySkillRatings, TIER_META, type SkillRatings } from '../domain/skillRating'
import {
  archiveFamilyGift,
  fulfillFamilyGift,
  loadFamilyGifts,
  redeemFamilyGift,
  saveFamilyGift,
  updateFamilyGift,
  type FamilyGift,
  type FamilyGiftRedemption,
} from '../domain/gifts'
import { authorizedGuidePackId, DEFAULT_CHARACTER_ASSETS, PACK_SPEAKERS } from '../domain/encouragements'
import { resolvePrivateAssetUrl } from '../domain/privateAssets'
import {
  type View,
  type StoredScore,
  type SessionRecordLite,
  customCharName,
  useProtagonistPresentation,
  useSquadCharacters,
} from './shared'
import './settings.css'

const CHEST_CLOSED_ASSET = './assets/generated/prototype-chest-closed-20261001-transparent.png'
const CHEST_CLOSED_ASSET_LEGACY = './assets/generated/chest-closed-20260907.webp'

type EggModalItem = {
  id: string
  name: string
  src: string
  lit: boolean
  unlockLabel: string
  story: string
}

const EGG_STORY_BY_NAME: Record<string, string> = {
  萤火音符: '夏夜林间飘落的微光音符，坚持练琴走完探险第 7 站，它就会飞进你的琴箱为你打光。',
  星尘调音叉: '轻敲一下就能震出清澈 A440 标准音的神奇音叉，在第 14 站宝箱里静静守候。',
  星光节拍器: '藏着稳稳心跳节律的魔法摆锤，第 21 站解锁后，它会提醒你“慢一点，稳一点，音乐更有力量”。',
  月光拨片: '用弯弯月色打磨而成的柔光拨片，第 28 站宝箱的珍藏，扫弦时宛如一阵轻柔晚风拂过琴弦。',
  彩虹变调夹: '夹在任意一品都能瞬间切换明亮色彩心情，是第 35 站探险旅途中最耀眼的收藏。',
  彩虹滑棒: '穿越 42 站音乐山谷的终极彩蛋，滑过指板就像一道跨越琴颈的音阶彩虹！',
  金色惊喜蛋: '集齐练习掉落材料或奇遇宝箱方能收入囊中的金色珍藏蛋，象征满满的坚持与好运。',
  奇奇的拨片彩蛋: '捣蛋伙伴奇奇偷偷藏在每日宝箱里的涂鸦拨片蛋，每次打开总能听见一声俏皮的泛音。',
  星星琴弦彩蛋: '绕着微光星轨的魔法琴弦彩蛋，来自每日奇遇宝箱，为你的音乐冒险添上一抹星辉。',
}

type SettingsPageProps = {
  account: Account
  roles: string[]
  progress: Progress
  syncState: ProgressSyncState
  onView: (view: View) => void
  onLogout: () => void
  onProgressChange?: (next: Progress) => void
}

function resolveInitialFaction(username: string, progress: Progress): GuitarFactionId {
  const saved = readActiveFaction(username)
  if (saved) return saved
  if (progress.guitarClass === 'classical') return 'classical'
  if (progress.guitarClass === 'folk') return 'strum_vocal'
  return 'fingerstyle'
}

function mapFactionToLegacyGuitarClass(
  factionId: GuitarFactionId,
  fallback?: Progress['guitarClass'],
): NonNullable<Progress['guitarClass']> {
  if (factionId === 'classical') return 'classical'
  if (factionId === 'strum_vocal' || factionId === 'ukulele') return 'folk'
  if (factionId === 'fingerstyle') return 'fingerstyle'
  return fallback ?? 'fingerstyle'
}

export function SettingsPage(props: SettingsPageProps) {
  return props.roles.includes('teacher') && !props.roles.includes('learner') ? (
    <TeacherSettingsPage {...props} />
  ) : (
    <LearnerSettingsPage {...props} />
  )
}

function TeacherSettingsPage({ account, roles, onView, onLogout }: SettingsPageProps) {
  const [oldPassword, setOldPassword] = useState('')
  const [newPassword, setNewPassword] = useState('')
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const changePassword = async () => {
    if (busy || !oldPassword || newPassword.length < 6) return
    setBusy(true)
    try {
      await changePasswordOnServer(oldPassword, newPassword)
      setOldPassword('')
      setNewPassword('')
      setNotice('密码已更新。')
    } catch (error) {
      setNotice(error instanceof ApiError ? error.message : '修改失败，请检查网络后再试。')
    } finally {
      setBusy(false)
    }
  }
  return (
    <main className="view-settings page settings-page settings-teacher set-v6 set-v7 set-v8">
      <section className="page-title">
        <h1>我的账户与设置</h1>
        <span>
          {account.displayName} · {account.username}
        </span>
      </section>
      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}
      <section className="sd-panel set-card" aria-label="教师工作台">
        <h2>教师工作台</h2>
        <p>管理学员、任务、视频与评级；此账号没有学员练习档案。</p>
        <button type="button" className="primary" onClick={() => onView('teacher')}>
          返回老师后台
        </button>
        {roles.includes('admin') && <a href="/admin/overview">管理后台</a>}
      </section>
      <section className="sd-panel set-card" aria-label="修改密码">
        <h2>修改密码</h2>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void changePassword()
          }}
        >
          <label className="onboarding-field">
            <span>当前密码</span>
            <input
              aria-label="当前密码"
              autoComplete="current-password"
              type="password"
              value={oldPassword}
              onChange={(event) => setOldPassword(event.target.value)}
            />
          </label>
          <label className="onboarding-field">
            <span>新密码</span>
            <input
              aria-label="新密码"
              autoComplete="new-password"
              minLength={6}
              type="password"
              value={newPassword}
              onChange={(event) => setNewPassword(event.target.value)}
            />
          </label>
          <button type="submit" className="primary" disabled={busy || !oldPassword || newPassword.length < 6}>
            {busy ? '正在保存…' : '修改密码'}
          </button>
        </form>
      </section>
      <section className="sd-panel set-card set-card-language" aria-label="界面语言">
        <div className="set-card-head">
          <span className="set-card-icon set-icon-account" aria-hidden="true">
            <Globe2 size={20} />
          </span>
          <div className="set-card-titles">
            <h2>界面语言</h2>
            <p>切换简体中文或英文界面</p>
          </div>
          <LanguageControl />
        </div>
      </section>
      <ThemeSettings username={account.username} />
      <section className="sd-panel set-card">
        <button type="button" className="quiet" onClick={onLogout}>
          退出登录
        </button>
      </section>
    </main>
  )
}

function CloudPointLedger({ username }: { username: string }) {
  const [open, setOpen] = useState(false)
  const [entries, setEntries] = useState<PointLedgerEntry[] | null>(null)
  const [error, setError] = useState('')
  const [revision, setRevision] = useState(0)

  useEffect(() => {
    if (!open) return
    let active = true
    setEntries(null)
    setError('')
    const sessionRevision = getSessionRevision()
    void apiFetch<{ entries: PointLedgerEntry[] }>('/point-ledger', { expectedUsername: username })
      .then(({ entries: rows }) => {
        if (active && getSessionRevision() === sessionRevision) setEntries(rows)
      })
      .catch(() => {
        if (active && getSessionRevision() === sessionRevision) setError('云端积分流水加载失败，请联网后重试。')
      })
    return () => {
      active = false
    }
  }, [username, revision, open])

  const labels: Record<string, string> = {
    checkin: '打卡奖励',
    chest: '惊喜宝箱',
    milestone: '连续里程碑',
    'teacher-rating': '老师评级',
    purchase: '兑换装扮',
    'gift-redemption': '礼品兑换',
    'admin-adjustment': '积分调整',
    'spirit-draw': '精灵卡牌召唤',
    'collection-duplicate': '重复卡牌转化',
    'spirit-battle': '精灵卡牌切磋',
    'spirit-battle-win': '卡牌对战胜利',
    'spirit-battle-defeat': '卡牌对战惜败',
    'spirit-battle-loss': '卡牌对战惜败',
    'spirit-battle-defense-win': '卡牌守擂成功',
    'spirit-battle-capture': '卡牌对战缴获',
  }

  return (
    <section className="sd-panel sd-settings-panel set-card set-card-ledger v8-fold-card" aria-label="云端积分流水">
      <button
        type="button"
        className="v8-fold-header"
        aria-expanded={open}
        onClick={() => setOpen((current) => !current)}
      >
        <span className="v8-fold-title">
          <span className="set-card-icon set-icon-account" aria-hidden="true">
            <ScrollText size={18} />
          </span>
          <div>
            <h2>云端积分流水</h2>
            <small>以服务器记录为准，按需展开查看最近 20 笔变动</small>
          </div>
        </span>
        <span className="v8-fold-meta">
          <span className="v8-fold-pill">{open ? '点击收起' : '展开查看'}</span>
          {open ? <ChevronDown size={18} aria-hidden="true" /> : <ChevronRight size={18} aria-hidden="true" />}
        </span>
      </button>

      {open && (
        <div className="v8-fold-body">
          {error ? (
            <>
              <p role="alert">{error}</p>
              <button type="button" className="quiet" onClick={() => setRevision((value) => value + 1)}>
                重试
              </button>
            </>
          ) : entries === null ? (
            <p role="status">正在读取云端积分流水…</p>
          ) : entries.length === 0 ? (
            <p>还没有云端积分流水。</p>
          ) : (
            <ul className="set-point-ledger" aria-label="最近云端积分明细">
              {[...entries]
                .sort((left, right) => right.createdAt.localeCompare(left.createdAt))
                .slice(0, 20)
                .map((entry, index) => (
                  <li key={`${entry.type}:${entry.referenceId}:${entry.createdAt}:${index}`}>
                    <span>{labels[entry.type] ?? '积分变动'}</span>
                    <b>
                      {entry.amount > 0 ? '+' : ''}
                      {entry.amount}
                    </b>
                    <time dateTime={entry.createdAt}>{entry.createdAt.slice(0, 10)}</time>
                  </li>
                ))}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}

function LearnerSettingsPage({
  account,
  roles,
  progress,
  syncState,
  onView,
  onLogout,
  onProgressChange,
}: SettingsPageProps) {
  const { t, i18n } = useTranslation()
  const { t: collectionText } = useTranslation('collection')
  const english = i18n.language.startsWith('en')
  const copy = (zh: string, en: string) => (english ? en : zh)
  const skillText = (text: string) =>
    String(t(text, { ns: 'skills', keySeparator: false, nsSeparator: false, defaultValue: text }))

  // L1 Segmented Filter: default to focused 'growth' (Faction & Stats), switch to 'account' (Account & Preferences)
  const [activeTab, setActiveTab] = useState<'growth' | 'account'>('growth')

  const profile = account.profile
  const storyPackId = profile ? authorizedGuidePackId(account.username, profile.storyPackId) : undefined
  const pack = profile && storyPackId && storyPackId !== 'default-six' ? getStoryPack(storyPackId) : null
  const hasWorldStory = Boolean(profile?.world)
  const storyTitle = pack?.name ?? profile?.world?.world.theme ?? '我的音乐世界'
  const storyCompanions = pack
    ? (PACK_SPEAKERS[pack.id] ?? []).filter((speaker) => speaker.name !== pack.avatarName)
    : []
  const canEditStory = Boolean(profile && (pack || hasWorldStory))

  const protagonist = useProtagonistPresentation(progress)
  const squad = useSquadCharacters(progress)
  const companionPersonalities = new Map(
    (profile?.world?.companions ?? []).map((companion) => [
      customCharName(`speaker:${companion.name}`, companion.name),
      companion.personality,
    ]),
  )

  const storedStageId = progress.stageBgId ?? DEFAULT_STAGE_BACKGROUND_ID
  const availableStageIds = new Set(
    STAGE_BACKGROUNDS.filter((background) => background.id.startsWith('scene-')).map((background) => background.id),
  )
  const safeStageId =
    account.username === 'ken'
      ? storedStageId
      : availableStageIds.has(storedStageId)
        ? storedStageId
        : DEFAULT_IP_STAGE_BACKGROUND_ID
  const stageBg = getStageBackground(safeStageId) ?? STAGE_BACKGROUNDS[0]

  const [displayName, setDisplayName] = useState(account.displayName)
  const [oldPwd, setOldPwd] = useState('')
  const [newPwd, setNewPwd] = useState('')
  const session = getSessionUser()
  const cloudProfile = session?.username === account.username ? session.learnerProfile : null
  const [weekly, setWeekly] = useState(cloudProfile?.weeklySessions ?? profile?.goal.weeklySessions ?? 5)
  const [minutes, setMinutes] = useState(cloudProfile?.dailyGoalMinutes ?? profile?.goal.dailyMinutes ?? 30)
  const [goalSaving, setGoalSaving] = useState(false)
  const goalSavePending = useRef(false)
  const latestProgress = useRef(progress)
  latestProgress.current = progress
  const goalMounted = useRef(true)
  useEffect(() => {
    goalMounted.current = true
    return () => {
      goalMounted.current = false
    }
  }, [])

  const [notice, setNotice] = useState('')
  const [statNotice, setStatNotice] = useState('')
  const [factionNotice, setFactionNotice] = useState('')
  const [accountEditor, setAccountEditor] = useState<'profile' | 'password' | null>(null)
  const [songTitle, setSongTitle] = useState('')
  const [techniqueIds, setTechniqueIds] = useState<TechniqueId[]>([])
  const [ratings, setRatings] = useState<SkillRatings>({})
  const [storylineDraft, setStorylineDraft] = useState(profile?.storyline ?? '')
  const [protagonistDraft, setProtagonistDraft] = useState(
    profile && pack ? customCharName(`avatar:${pack.avatarId}`, pack.avatarName) : protagonist.name,
  )
  const [companionDrafts, setCompanionDrafts] = useState<Record<string, string>>({})

  // ── 6-Faction Allegiance State & Cloud Sync (`PUT /api/v1/spirit-cards/profile`) ──
  const [activeFactionId, setActiveFactionId] = useState<GuitarFactionId>(() =>
    resolveInitialFaction(account.username, progress),
  )
  const [selectedEgg, setSelectedEgg] = useState<EggModalItem | null>(null)

  useEffect(() => {
    const localInitial = resolveInitialFaction(account.username, latestProgress.current)
    setActiveFactionId(localInitial)
    const unsubscribe = subscribeActiveFaction(account.username, (factionId) => {
      setActiveFactionId(factionId)
    })
    let cancelled = false
    const revision = getSessionRevision()
    void apiFetch<{ faction?: string; allocatedStats?: Record<string, number> }>('/spirit-cards/profile', {
      expectedUsername: account.username,
    })
      .then((res) => {
        if (cancelled || getSessionRevision() !== revision || currentSessionUsername() !== account.username) return
        if (res?.faction && isGuitarFactionId(res.faction)) {
          setActiveFactionId(res.faction)
          writeActiveFaction(account.username, res.faction)
        }
      })
      .catch(() => {
        /* Offline or test mock without /spirit-cards/profile: keep local faction */
      })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [account.username])

  const syncSpiritProfileToCloud = (nextFaction: GuitarFactionId, nextAllocatedStats: Record<string, number>) => {
    void apiFetch('/spirit-cards/profile', {
      method: 'PUT',
      body: {
        faction: nextFaction,
        allocatedStats: nextAllocatedStats,
      },
      expectedUsername: account.username,
    }).catch(() => {
      /* Local storage & progress remain authoritative while offline */
    })
  }

  const handleSelectFaction = (faction: GuitarFactionMeta) => {
    setActiveFactionId(faction.id)
    writeActiveFaction(account.username, faction.id)
    try {
      window.dispatchEvent(
        new CustomEvent('tingxian:faction-changed', { detail: { faction: faction.id, username: account.username } }),
      )
    } catch {
      /* ignore */
    }
    const compatClass = mapFactionToLegacyGuitarClass(faction.id, latestProgress.current.guitarClass)
    if (onProgressChange && latestProgress.current.guitarClass !== compatClass) {
      onProgressChange({ ...latestProgress.current, guitarClass: compatClass })
    }
    syncSpiritProfileToCloud(faction.id, latestProgress.current.allocatedStats ?? {})
    setFactionNotice(
      copy(
        `已宣誓加入「${faction.name}·${faction.realmName}」！《我的卡牌馆》中同阵营精灵卡已激活专属攻防与减费共鸣。`,
        `Pledged to ${faction.nameEn} (${faction.realmName})! Same-faction Spirit Cards now receive your stat bonuses.`,
      ),
    )
  }

  const activeFactionMeta = GUITAR_FACTION_BY_ID[activeFactionId]

  // ── Musical Power & Server Mastery Hydration ──
  const [skillsReadReq, setSkillsReadReq] = useState(0)
  const [confirmedSkillIds, setConfirmedSkillIds] = useState<TechniqueId[]>([])
  const [reliableMinutes, setReliableMinutes] = useState(0)

  useEffect(() => onProgressResync(() => setSkillsReadReq((n) => n + 1)), [])
  useEffect(() => {
    let active = true
    const revision = getSessionRevision()
    void fetchSkillsOverview({ expectedUsername: account.username })
      .then((overview) => {
        if (active && getSessionRevision() === revision) {
          setConfirmedSkillIds(overview.skills.filter((s) => s.mastered).map((s) => s.id))
        }
      })
      .catch(() => {
        if (active) setConfirmedSkillIds([])
      })
    void getAllRecords<SessionRecordLite>('sessions')
      .then((records) => {
        if (active) {
          const totalSec = records.reduce((sum, r) => sum + (r.seconds ?? 0), 0)
          setReliableMinutes(Math.floor(totalSec / 60))
        }
      })
      .catch(() => {
        if (active) setReliableMinutes(0)
      })
    return () => {
      active = false
    }
  }, [account.username, skillsReadReq, progress.checkIns.length])

  const power = musicPowerBreakdown(progress, confirmedSkillIds)
  const POWER_PER_LEVEL = 100
  const powerLevel = Math.floor(power.total / POWER_PER_LEVEL) + 1
  const powerIntoLevel = power.total - (powerLevel - 1) * POWER_PER_LEVEL

  // ── Protagonist 4-Stat Allocation & Live TCG Buff Preview ──
  const statPoints = availableStatPoints(progress)
  const allocated = progress.allocatedStats ?? {}
  const rhythmPts = Math.max(0, Number(allocated.rhythm ?? 0))
  const steadinessPts = Math.max(0, Number(allocated.steadiness ?? 0))
  const intonationPts = Math.max(0, Number(allocated.intonation ?? 0))
  const couragePts = Math.max(0, Number(allocated.courage ?? 0))

  const rhythmAtkBonus = rhythmPts > 0 ? Math.min(3, Math.floor((rhythmPts + 1) / 2)) : 0
  const steadinessHpBonus = steadinessPts > 0 ? Math.min(3, Math.floor((steadinessPts + 1) / 2)) : 0
  const intonationDiscount = intonationPts >= 3 ? 1 : 0

  const statTcgBuffCopy: Record<StatId, { tag: string; detail: string }> = {
    rhythm: {
      tag: copy('⚔️ +本阵营卡牌攻击', '⚔️ +Same-Faction Card ATK'),
      detail: copy(
        `当前同阵营精灵卡 +${rhythmAtkBonus} 攻击（1 / 3 / 5 点分别获得 +1 / +2 / +3 攻击）`,
        `Current same-faction cards: +${rhythmAtkBonus} ATK (+1/+2/+3 at 1/3/5 pts)`,
      ),
    },
    steadiness: {
      tag: copy('🛡️ +本阵营卡牌护甲生命', '🛡️ +Same-Faction Card HP'),
      detail: copy(
        `当前同阵营精灵卡 +${steadinessHpBonus} 生命（1 / 3 / 5 点分别获得 +1 / +2 / +3 护甲生命）`,
        `Current same-faction cards: +${steadinessHpBonus} HP (+1/+2/+3 at 1/3/5 pts)`,
      ),
    },
    intonation: {
      tag: copy('💎 高费卡法力减费', '💎 High-Cost Mana Discount'),
      detail:
        intonationDiscount > 0
          ? copy('已激活：本阵营 4 费及以上高费精灵卡 -1 法力消耗！', 'Active: Same-faction 4+ cost cards cost 1 less Mana!')
          : copy(
              `达 3 点激活本阵营 ≥4 费高费卡 -1 费（当前进度 ${intonationPts}/3 点）`,
              `Reach 3 pts so same-faction 4+ cost cards cost 1 less Mana (${intonationPts}/3)`,
            ),
    },
    courage: {
      tag: copy('✨ 英雄技能强化', '✨ Hero Power Mastery'),
      detail: copy(
        `强化主修阵营英雄技能「${activeFactionMeta.heroPowerName}」舞台共鸣（当前 LV.${couragePts}）`,
        `Empowers ${activeFactionMeta.heroPowerNameEn} hero resonance (LV.${couragePts})`,
      ),
    },
  }

  const handleAllocateStat = (statId: StatId, statName: string) => {
    try {
      const next = allocateStatPoint(latestProgress.current, statId)
      onProgressChange?.(next)
      syncSpiritProfileToCloud(activeFactionId, next.allocatedStats ?? {})
      setStatNotice(copy(`「${statName}」提升了一格！同阵营精灵卡共鸣同步升级。`, `${statName} +1! Same-faction Spirit Cards empowered.`))
    } catch (error) {
      setStatNotice(error instanceof Error ? error.message : copy('暂时无法加点', 'Unable to allocate point'))
    }
  }

  // ── Easter Egg Collection (6 Milestone Eggs + 3 Inventory Eggs = 9 Watercolor Eggs) ──
  const unlockedMilestoneEggCount = EGG_COLLECTION.filter((egg) =>
    progress.claimedTreasures.includes(egg.milestone),
  ).length
  const unlockedInventoryEggCount = INVENTORY_EGG_COLLECTION.filter((egg) =>
    progress.inventory.includes(egg.id),
  ).length
  const totalEggCount = EGG_COLLECTION.length + INVENTORY_EGG_COLLECTION.length
  const collectedEggCount = unlockedMilestoneEggCount + unlockedInventoryEggCount

  // ── Family Gifts & Story & Account Handlers ──
  const [familyGifts, setFamilyGifts] = useState<FamilyGift[]>([])
  const [familyRedemptions, setFamilyRedemptions] = useState<FamilyGiftRedemption[]>([])
  const [familyDraft, setFamilyDraft] = useState({ name: '', description: '', price: 100 })
  const [editingFamilyId, setEditingFamilyId] = useState<string | null>(null)
  const [familyNotice, setFamilyNotice] = useState('')
  const [familyBusy, setFamilyBusy] = useState(false)
  const [familyLoading, setFamilyLoading] = useState(true)
  const [familyLoadError, setFamilyLoadError] = useState(false)
  const [familyReadAttempt, setFamilyReadAttempt] = useState(0)
  const [familyPoints, setFamilyPoints] = useState<number | null>(null)
  const familyEditorRef = useRef<HTMLDetailsElement>(null)

  const saveStory = () => {
    if (!profile || !canEditStory) return
    const characterNames: Record<string, string> = { ...(profile.characterNames ?? {}) }
    if (pack) {
      const speakers = storyCompanions
      if (protagonistDraft.trim() && protagonistDraft.trim() !== pack.avatarName) {
        characterNames[`avatar:${pack.avatarId}`] = protagonistDraft.trim()
        characterNames[`speaker:${pack.avatarName}`] = protagonistDraft.trim()
      } else delete characterNames[`avatar:${pack.avatarId}`]
      for (const speaker of speakers) {
        const custom = companionDrafts[speaker.name]?.trim()
        if (custom && custom !== speaker.name) characterNames[`speaker:${speaker.name}`] = custom
      }
    }
    updateAccount(account.username, (current) =>
      current.profile
        ? {
            ...current,
            profile: {
              ...current.profile,
              storyline: storylineDraft.trim() || current.profile.storyline,
              characterNames,
            },
          }
        : current,
    )
    setNotice('故事主线已保存在这台设备上；角色名字请到“我的角色”中修改。')
  }

  useEffect(() => {
    void loadMySkillRatings().then(setRatings)
    void getRecord<StoredScore>('scores', 'current')
      .then((saved) => {
        setSongTitle(saved?.title ?? '')
        setTechniqueIds(saved?.detectedTechniqueIds ?? [])
      })
      .catch(() => undefined)
  }, [])

  useEffect(() => {
    let cancelled = false
    setFamilyLoading(true)
    setFamilyLoadError(false)
    setFamilyNotice('')
    setFamilyGifts([])
    setFamilyRedemptions([])
    setFamilyPoints(null)
    setEditingFamilyId(null)
    setFamilyDraft({ name: '', description: '', price: 100 })
    void loadFamilyGifts()
      .then((data) => {
        if (cancelled) return
        setFamilyGifts(data.gifts)
        setFamilyRedemptions(data.redemptions)
        setFamilyPoints(data.points)
      })
      .catch(() => {
        if (cancelled) return
        setFamilyLoadError(true)
        setFamilyNotice('家庭奖券暂时无法连接云端，稍后重试。')
      })
      .finally(() => {
        if (!cancelled) setFamilyLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [account.username, familyReadAttempt])

  const addFamilyGift = async () => {
    if (familyBusy) return
    setFamilyBusy(true)
    try {
      const gift = editingFamilyId
        ? await updateFamilyGift(editingFamilyId, familyDraft)
        : await saveFamilyGift(familyDraft)
      setFamilyGifts((items) =>
        editingFamilyId ? items.map((item) => (item.id === editingFamilyId ? gift : item)) : [...items, gift],
      )
      setFamilyDraft({ name: '', description: '', price: 100 })
      setEditingFamilyId(null)
      setFamilyNotice(`已${editingFamilyId ? '更新' : '添加'}家庭奖券「${gift.name}」。`)
    } catch (error) {
      setFamilyNotice(error instanceof Error ? error.message : '家庭奖券保存失败。')
    } finally {
      setFamilyBusy(false)
    }
  }

  const removeFamilyGift = async (gift: FamilyGift) => {
    if (familyBusy || !gift.custom || !window.confirm(`移除「${gift.name}」？已有兑换记录会保留。`)) return
    setFamilyBusy(true)
    try {
      await archiveFamilyGift(gift.id)
      setFamilyGifts((items) => items.filter((item) => item.id !== gift.id))
      if (editingFamilyId === gift.id) {
        setEditingFamilyId(null)
        setFamilyDraft({ name: '', description: '', price: 100 })
      }
      setFamilyNotice(`已移除「${gift.name}」，原有兑换记录仍保留。`)
    } catch (error) {
      setFamilyNotice(error instanceof Error ? error.message : '移除家庭奖券失败。')
    } finally {
      setFamilyBusy(false)
    }
  }

  const redeemFamily = async (gift: FamilyGift) => {
    if (familyBusy) return
    if (familyPoints !== null && familyPoints < gift.price) {
      setFamilyNotice('积分不足，先完成练习再兑换家庭奖券。')
      return
    }
    setFamilyBusy(true)
    try {
      const result = await redeemFamilyGift(gift)
      setFamilyPoints(result.points)
      onProgressChange?.({ ...progress, points: result.points })
      setFamilyRedemptions((current) => [result.redemption, ...current])
      setFamilyNotice(`已兑换「${gift.name}」，请交给家人确认使用。`)
    } catch (error) {
      setFamilyNotice(error instanceof Error ? error.message : '家庭奖券兑换失败，请稍后重试。')
    } finally {
      setFamilyBusy(false)
    }
  }

  const fulfillFamily = async (id: string) => {
    if (familyBusy) return
    setFamilyBusy(true)
    try {
      await fulfillFamilyGift(id)
      setFamilyRedemptions((current) =>
        current.map((item) =>
          item.id === id ? { ...item, status: 'fulfilled', fulfilledAt: new Date().toISOString() } : item,
        ),
      )
      setFamilyNotice('家庭奖券已标记为兑现。')
    } catch (error) {
      setFamilyNotice(error instanceof Error ? error.message : '确认失败，请稍后重试。')
    } finally {
      setFamilyBusy(false)
    }
  }

  const saveName = () => {
    const trimmed = displayName.trim()
    if (!trimmed) {
      setNotice('账户名称不能为空。')
      return
    }
    updateAccount(account.username, (current) => ({ ...current, displayName: trimmed }))
    setNotice('账户名称已保存在这台设备上（不会同步到云端）。')
  }

  const changePassword = async () => {
    if (newPwd.trim().length < 6) {
      setNotice('新密码至少 6 位。')
      return
    }
    try {
      await changePasswordOnServer(oldPwd, newPwd.trim())
      setOldPwd('')
      setNewPwd('')
      setNotice('密码已更新，下次登录请用新密码。')
    } catch (error) {
      setNotice(error instanceof ApiError ? error.message : '修改失败，请检查网络后再试。')
    }
  }

  const saveGoal = async () => {
    if (goalSavePending.current || (!profile && !cloudProfile)) return
    goalSavePending.current = true
    setGoalSaving(true)
    const revision = getSessionRevision()
    const sessionIsCurrent = () => getSessionRevision() === revision && getSessionUser()?.username === account.username
    let savedWeekly = weekly
    let savedMinutes = minutes
    try {
      try {
        const syncedProfile = await patchLearnerProfile({ dailyGoalMinutes: minutes, weeklySessions: weekly })
        if (!sessionIsCurrent()) return
        savedWeekly = syncedProfile.weeklySessions
        savedMinutes = syncedProfile.dailyGoalMinutes
        if (goalMounted.current) {
          setWeekly(savedWeekly)
          setMinutes(savedMinutes)
          setNotice(`目标已更新：每周 ${savedWeekly} 次、每次 ${savedMinutes} 分钟。`)
        }
      } catch {
        if (!sessionIsCurrent()) return
        if (!profile) {
          if (goalMounted.current) setNotice('目标尚未更新：同步云端失败，请联网后重试。')
          return
        }
        if (goalMounted.current) {
          setNotice(`目标已存本机（每周 ${weekly} 次、每次 ${minutes} 分钟），但同步云端失败，联网后会以云端为准。`)
        }
      }
      updateAccount(account.username, (current) =>
        current.profile
          ? {
              ...current,
              profile: { ...current.profile, goal: { weeklySessions: savedWeekly, dailyMinutes: savedMinutes } },
            }
          : current,
      )
      if (onProgressChange) onProgressChange({ ...latestProgress.current, weeklyGoalSessions: savedWeekly })
      else {
        void getRecord<Progress & { id: string }>('progress', 'current')
          .then((saved) => {
            if (saved && sessionIsCurrent()) void putRecord('progress', { ...saved, weeklyGoalSessions: savedWeekly })
          })
          .catch(() => undefined)
      }
    } finally {
      goalSavePending.current = false
      if (goalMounted.current) setGoalSaving(false)
    }
  }

  const roleBadges = [
    roles.includes('admin') ? '管理员' : '',
    roles.includes('teacher') ? '老师' : '',
    roles.includes('learner') ? '学员' : '',
  ].filter(Boolean)
  const roleBadge = roleBadges.length > 0 ? roleBadges.join(' · ') : '普通用户'
  const ratedSkillCount = Object.keys(ratings).length
  const checkInCount = progress.checkIns.length
  const hasCurrentPiece = Boolean(songTitle.trim())

  const showGrowthGroup = activeTab === 'growth'
  const showAccountGroup = activeTab === 'account'

  return (
    <main className="view-settings page settings-page set-v6 set-v7 set-v8">
      <header className="set-v8-header">
        <div className="set-v8-header-copy">
          <p className="set-v8-kicker">{copy('个人主页与设置', 'Profile & Settings')}</p>
          <h1>{copy('我的个人主页与设置', 'My Profile & Account Settings')}</h1>
          <span>
            {copy(
              '宣誓你的吉他主修阵营、分配主角四维能力点，管理陪练伙伴与账户偏好',
              'Choose your guitar faction, allocate protagonist stats, and manage companions & preferences',
            )}
          </span>
        </div>

        {/* L1 Segmented Filter Bar */}
        <div
          className="set-v8-l1-tabs"
          role="tablist"
          aria-label={copy('个人主页视图分段', 'Profile view sections')}
          style={{ maxWidth: '100%', boxSizing: 'border-box', justifyContent: 'center' }}
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'growth'}
            className={`set-v8-l1-tab${activeTab === 'growth' ? ' is-active' : ''}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flex: '1 1 auto',
              minWidth: 0,
              maxWidth: '100%',
              textAlign: 'center',
            }}
            onClick={() => setActiveTab('growth')}
          >
            {copy('🌟 个人成长与阵营加点', '🌟 Faction & Stats')}
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'account'}
            className={`set-v8-l1-tab${activeTab === 'account' ? ' is-active' : ''}`}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              justifyContent: 'center',
              flex: '1 1 auto',
              minWidth: 0,
              maxWidth: '100%',
              textAlign: 'center',
            }}
            onClick={() => setActiveTab('account')}
          >
            {copy('⚙️ 账户与偏好设置', '⚙️ Account & Preferences')}
          </button>
        </div>
      </header>

      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}

      {/* Always-visible Protagonist Card + Shortcut Hub + 2x2 Stats */}
      <section className="set-v6-overview set-v8-hero-card" aria-label={copy('个人档案总览与核心统计', 'Profile overview and core stats')}>
        <div className="set-v6-profile-hero">
          <div className="set-v6-profile-main">
            <span
              className="set-v6-avatar-ring"
              style={{ borderColor: activeFactionMeta.primaryColor }}
              aria-hidden="true"
            >
              <img src={protagonist.asset} alt="" aria-hidden="true" />
            </span>
            <div className="set-v6-profile-copy">
              <div className="set-v6-profile-name-row">
                <h2 className="set-v6-profile-name">{account.displayName}</h2>
                <span className="set-v6-role-badge">{roleBadge}</span>
                <span
                  className="set-v8-faction-pill"
                  style={{
                    background: activeFactionMeta.badgeBg,
                    color: activeFactionMeta.primaryColor,
                    borderColor: activeFactionMeta.borderColor,
                  }}
                >
                  {english
                    ? `${activeFactionMeta.nameEn} · ${activeFactionMeta.keywordLabelEn}`
                    : `${activeFactionMeta.name}阵营 · 【${activeFactionMeta.keywordLabel}】`}
                </span>
              </div>
              <p className="set-v6-profile-handle">
                @{account.username} · {protagonist.name} · {copy(`乐力值 Lv.${powerLevel}`, `Power Lv.${powerLevel}`)}
              </p>
            </div>
          </div>

          <div className="set-v8-shortcut-row">
            <button type="button" className="c-v6-btn is-sky" onClick={() => onView('spiritCards')}>
              <Swords size={16} aria-hidden="true" />
              {copy('我的卡牌馆', 'Spirit Cards')}
            </button>
            <button type="button" className="c-v6-btn" onClick={() => onView('characters')}>
              <Users size={16} aria-hidden="true" />
              {copy('角色伙伴管理', 'Characters')}
            </button>
          </div>
        </div>

        <div className="set-v6-stats-grid">
          <div className="set-v6-stat-card is-streak">
            <span className="set-v6-stat-label">
              <span className="set-v7-stat-badge is-streak" aria-hidden="true">🔥</span>
              {copy('连续练琴天数', 'Practice Streak')}
            </span>
            <b className="set-v6-stat-value">{copy(`${progress.streak} 天`, `${progress.streak} days`)}</b>
            <span className="set-v6-stat-sub">{copy(`每周目标 ${weekly} 次`, `Weekly goal: ${weekly} sessions`)}</span>
          </div>

          <div className="set-v6-stat-card is-points">
            <span className="set-v6-stat-label">
              <span className="set-v7-stat-badge is-points" aria-hidden="true">⭐</span>
              {copy('当前可用积分', 'Available Points')}
            </span>
            <b className="set-v6-stat-value">{progress.points}</b>
            <span className="set-v6-stat-sub">{copy('可在积分与奖励兑换装扮礼品', 'Redeem outfits & gifts in Rewards')}</span>
          </div>

          <div className="set-v6-stat-card is-trophies">
            <span className="set-v6-stat-label">
              <span className="set-v7-stat-badge is-trophies" aria-hidden="true">⚡</span>
              {copy('乐力值与加点', 'Musical Power & Stats')}
            </span>
            <b className="set-v6-stat-value">
              {power.total} · Lv.{powerLevel}
            </b>
            <span className="set-v6-stat-sub">
              {statPoints > 0
                ? copy(`有 ${statPoints} 点可用能力点待分配`, `${statPoints} stat points ready to allocate`)
                : copy(`已分配 ${power.statPoints} 点主角属性`, `${power.statPoints} protagonist stat points`)}
            </span>
          </div>

          <div className="set-v6-stat-card is-guitar">
            <span className="set-v6-stat-label">
              <span className="set-v7-stat-badge is-guitar" aria-hidden="true">🎸</span>
              {copy('在练曲目与打卡', 'Pieces & Check-ins')}
            </span>
            <b className="set-v6-stat-value">
              {hasCurrentPiece
                ? copy(`1 首 · ${checkInCount} 次`, `1 piece · ${checkInCount}`)
                : copy(`${checkInCount} 次打卡`, `${checkInCount} check-ins`)}
            </b>
            <span className="set-v6-stat-sub">
              {songTitle
                ? copy(
                    `在练《${songTitle}》${ratedSkillCount > 0 ? ` · ${ratedSkillCount} 项评级` : ''}`,
                    `Current: ${songTitle}`,
                  )
                : ratedSkillCount > 0
                  ? copy(`已获 ${ratedSkillCount} 项技能评级`, `${ratedSkillCount} rated skills`)
                  : copy('去曲谱页添加练习曲目', 'Upload a score to start')}
            </span>
          </div>
        </div>
      </section>

      {/* =====================================================================
         L1 GROUP 1: 🌟 个人成长与阵营加点 (6 Factions + Musical Power + 4-Stat Allocation + Easter Eggs + Squad)
         ===================================================================== */}
      {showGrowthGroup && (
        <div className="set-v8-group" aria-label={copy('个人成长与阵营加点', 'Personal Growth & Faction')}>
          {/* 1. Six Guitar Factions Allegiance Panel */}
          <section className="sd-panel set-card set-v8-faction-panel" aria-labelledby="set-v8-faction-title">
            <div className="set-v8-section-head">
              <div>
                <h2 id="set-v8-faction-title" className="sd-section-title">
                  <Shield size={20} aria-hidden="true" />
                  {copy('六大吉他阵营宣誓 · 精灵卡牌战术共鸣', 'Six Guitar Factions · Spirit Card Allegiance')}
                </h2>
                <p className="set-v8-section-sub">
                  {copy(
                    '选择你的主修吉他阵营：每个阵营拥有专属炉石被动词条与英雄技能，主角加点将直接强化《我的卡牌馆》同阵营精灵卡！',
                    'Choose your main guitar faction to unlock its hero power and boost same-faction Spirit Cards!',
                  )}
                </p>
              </div>
              <button type="button" className="c-v6-btn is-sky" onClick={() => onView('spiritCards')}>
                <Swords size={15} aria-hidden="true" />
                {copy('去卡牌馆组牌对战 →', 'Open Spirit Cards →')}
              </button>
            </div>

            {/* Live Same-Faction Buff Summary Strip */}
            <div
              className="set-v8-faction-buff-banner"
              style={{
                background: activeFactionMeta.surfaceBg,
                borderColor: activeFactionMeta.borderColor,
              }}
            >
              <div className="set-v8-faction-buff-main">
                <span
                  className="set-v8-faction-active-chip"
                  style={{ background: activeFactionMeta.primaryColor, color: '#FFFFFF' }}
                >
                  {english ? activeFactionMeta.nameEn : `${activeFactionMeta.name} · ${activeFactionMeta.realmName}`}
                </span>
                <b>
                  {copy(
                    `当前同阵营精灵卡实战加成：攻击 +${rhythmAtkBonus} · 护甲生命 +${steadinessHpBonus} · ${
                      intonationDiscount > 0 ? '4+费高费卡 -1 费已激活' : `高费减费 (${intonationPts}/3)`
                    }`,
                    `Same-Faction Card Bonus: +${rhythmAtkBonus} ATK · +${steadinessHpBonus} HP · ${
                      intonationDiscount > 0 ? '-1 Cost on 4+ Mana Cards' : `Discount (${intonationPts}/3)`
                    }`,
                  )}
                </b>
              </div>
              <small>
                {copy(
                  `英雄技能【${activeFactionMeta.heroPowerName}（${activeFactionMeta.heroPowerCost} 费）】：${activeFactionMeta.heroPowerDesc}`,
                  `Hero Power [${activeFactionMeta.heroPowerNameEn} (${activeFactionMeta.heroPowerCost} Mana)]: ${activeFactionMeta.heroPowerDesc}`,
                )}
              </small>
            </div>

            {factionNotice && (
              <p className="notice set-v8-inline-notice" role="status">
                {factionNotice}
              </p>
            )}

            <div className="set-v8-faction-grid" role="radiogroup" aria-label={copy('选择主修吉他阵营', 'Choose main guitar faction')}>
              {GUITAR_FACTIONS.map((faction) => {
                const selected = faction.id === activeFactionId
                return (
                  <button
                    key={faction.id}
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    className={`set-v8-faction-card${selected ? ' is-selected' : ''}`}
                    style={{
                      background: selected ? faction.surfaceBg : '#FFFFFF',
                      borderColor: selected ? faction.primaryColor : '#E5E5E5',
                      boxShadow: selected ? `0 4px 0 ${faction.lipColor}` : '0 3px 0 #E5E5E5',
                    }}
                    onClick={() => handleSelectFaction(faction)}
                  >
                    <div className="set-v8-faction-card-top">
                      <div>
                        <b className="set-v8-faction-name" style={{ color: faction.primaryColor }}>
                          {english ? faction.nameEn : faction.name}
                        </b>
                        <small className="set-v8-faction-realm">{faction.realmName}</small>
                      </div>
                      <span
                        className="set-v8-keyword-badge"
                        style={{
                          background: faction.badgeBg,
                          color: faction.primaryColor,
                          borderColor: faction.borderColor,
                        }}
                      >
                        {english ? faction.keywordLabelEn : `词条·${faction.keywordLabel}`}
                      </span>
                    </div>

                    <p className="set-v8-faction-tagline">{english ? faction.taglineEn : faction.tagline}</p>

                    <div className="set-v8-faction-mechanics">
                      <div className="set-v8-mechanic-row">
                        <span className="set-v8-mechanic-label">{copy('被动', 'Passive')}</span>
                        <small>{english ? faction.keywordDescEn : faction.keywordDesc}</small>
                      </div>
                      <div className="set-v8-mechanic-row">
                        <span className="set-v8-mechanic-label">{copy('技能', 'Hero')}</span>
                        <small>
                          <b>{english ? faction.heroPowerNameEn : faction.heroPowerName}</b> ({faction.heroPowerCost}💎)：
                          {faction.heroPowerDesc}
                        </small>
                      </div>
                    </div>

                    <div className="set-v8-faction-footer">
                      <span className="set-v8-tech-chips">
                        {faction.coreTechniques.map((techId) => (
                          <i key={techId}>{skillText(TECHNIQUE_BY_ID[techId]?.name ?? techId)}</i>
                        ))}
                      </span>
                      <span
                        className="set-v8-pledge-status"
                        style={selected ? { color: faction.primaryColor } : undefined}
                      >
                        {selected ? (
                          <>
                            <Check size={14} aria-hidden="true" />
                            {copy('当前主修', 'Active')}
                          </>
                        ) : (
                          copy('点击宣誓', 'Select')
                        )}
                      </span>
                    </div>
                  </button>
                )
              })}
            </div>
          </section>

          {/* 2. Musical Power & Embedded 4-Stat Allocation Dual Panel */}
          <div className="set-v8-power-stats-grid">
            {/* Musical Power Breakdown */}
            <section className="sd-panel set-card set-v8-power-card" aria-labelledby="set-v8-power-title">
              <div className="set-v8-section-head">
                <div>
                  <h2 id="set-v8-power-title" className="sd-section-title">
                    <Zap size={20} aria-hidden="true" />
                    {copy('乐力值与成长构成', 'Musical Power Breakdown')}
                  </h2>
                  <p className="set-v8-section-sub">
                    {copy('汇集可靠练琴积累、点亮掌握技巧、老师评级与属性成长', 'Built from real practice, mastered techniques, teacher ratings & stats')}
                  </p>
                </div>
                <span className="set-v8-lv-badge">Lv.{powerLevel}</span>
              </div>

              <div className="set-v8-power-hero">
                <div className="set-v8-power-num">
                  <span aria-hidden="true">🎵</span>
                  <b>{power.total}</b>
                  <small>{copy('总乐力值', 'Total Power')}</small>
                </div>
                <div className="set-v8-power-bar-wrap">
                  <div className="set-v8-power-bar-labels">
                    <span>Lv.{powerLevel}</span>
                    <span>
                      {powerIntoLevel} / {POWER_PER_LEVEL}
                    </span>
                  </div>
                  <div
                    className="set-v8-power-track"
                    role="progressbar"
                    aria-valuemin={0}
                    aria-valuemax={POWER_PER_LEVEL}
                    aria-valuenow={powerIntoLevel}
                    aria-label={copy(
                      `距离 Lv.${powerLevel + 1} 还需 ${POWER_PER_LEVEL - powerIntoLevel} 乐力值`,
                      `${POWER_PER_LEVEL - powerIntoLevel} power to Lv.${powerLevel + 1}`,
                    )}
                  >
                    <i style={{ width: `${Math.min(100, powerIntoLevel)}%` }} />
                  </div>
                </div>
              </div>

              <ul className="set-v8-power-sources">
                <li>
                  <span>🎸 {copy('累计计时练琴', 'Recorded Practice')}</span>
                  <b>{copy(`${reliableMinutes} 分钟`, `${reliableMinutes} min`)}</b>
                </li>
                <li>
                  <span>✨ {copy(`点亮掌握技巧（${power.litSkills} 项 ×20）`, `Mastered Skills (${power.litSkills} ×20)`)}</span>
                  <b>+{power.litContribution}</b>
                </li>
                <li>
                  <span>🌱 {copy(`已分配主角属性（${power.statPoints} 点 ×10）`, `Allocated Stats (${power.statPoints} ×10)`)}</span>
                  <b>+{power.statContribution}</b>
                </li>
                <li>
                  <span>🏅 {copy('老师技能评级 / 探险开箱', 'Teacher Ratings / Chests')}</span>
                  <b>
                    {copy(
                      `${ratedSkillCount} 项评级 · ${progress.claimedTreasures.length} 宝箱`,
                      `${ratedSkillCount} rated · ${progress.claimedTreasures.length} chests`,
                    )}
                  </b>
                </li>
                {power.upgradeContribution > 0 && (
                  <li>
                    <span>⭐ {copy(`历史技巧进阶（${power.upgrades} 次 ×15）`, `Legacy Skill Upgrades`)}</span>
                    <b>+{power.upgradeContribution}</b>
                  </li>
                )}
              </ul>

              {power.total > 0 && (
                <details className="sd-power-details set-v8-power-details">
                  <summary>
                    {copy('展开查看逐项乐力来源', 'View item-by-item power sources')}
                    <ChevronRight size={16} aria-hidden="true" />
                  </summary>
                  <ul className="sd-power-detail-list">
                    {power.statDetails
                      .filter((d) => d.points > 0)
                      .map((d) => (
                        <li key={d.id}>
                          <span>
                            {d.name} ×{d.points}
                          </span>
                          <b>+{d.contribution}</b>
                        </li>
                      ))}
                    {power.skillDetails
                      .filter((d) => d.contribution > 0)
                      .map((d) => (
                        <li key={d.id}>
                          <span>{skillText(d.name)}</span>
                          <b>+{d.contribution}</b>
                        </li>
                      ))}
                  </ul>
                </details>
              )}
            </section>

            {/* Protagonist 4-Stat Allocation with TCG Buff Explanation */}
            <section className="sd-panel set-card set-v8-stats-card" aria-labelledby="set-v8-stats-title">
              <div className="set-v8-section-head">
                <div>
                  <h2 id="set-v8-stats-title" className="sd-section-title">
                    <Sparkles size={20} aria-hidden="true" />
                    {copy('主角四维能力加点', 'Protagonist 4-Stat Allocation')}
                  </h2>
                  <p className="set-v8-section-sub">
                    {copy('点数来源：可靠打卡 +1 · 开启里程碑宝箱 +1；直接强化本阵营精灵卡战力', 'Earn +1 per verified check-in or milestone chest to buff your Spirit Cards')}
                  </p>
                </div>
                <span className={`set-v8-stat-pts-pill${statPoints === 0 ? ' is-zero' : ''}`}>
                  ★ {copy(`可用 ${statPoints} 点`, `${statPoints} pts`)}
                </span>
              </div>

              {statNotice && (
                <p className="notice set-v8-inline-notice" role="status">
                  {statNotice}
                </p>
              )}

              <div className="set-v8-stat-rows">
                {STATS.map((stat) => {
                  const filled = allocated[stat.id] ?? 0
                  const totalCells = Math.max(filled + (statPoints > 0 ? 1 : 0), 5)
                  const tcg = statTcgBuffCopy[stat.id]
                  return (
                    <div key={stat.id} className={`set-v8-stat-row is-${stat.id}`}>
                      <img className="set-v8-stat-icon" src={stat.icon} alt="" aria-hidden="true" />
                      <div className="set-v8-stat-main">
                        <div className="set-v8-stat-title-line">
                          <b>{stat.name}</b>
                          <span className="set-v8-stat-tcg-tag">{tcg.tag}</span>
                          <span className="set-v8-stat-lv">LV.{filled}</span>
                        </div>
                        <small className="set-v8-stat-tcg-desc">{tcg.detail}</small>
                        <span className="set-v8-stat-cells" aria-hidden="true">
                          {Array.from({ length: totalCells }, (_, idx) => (
                            <i key={idx} className={idx < filled ? 'is-filled' : ''} />
                          ))}
                        </span>
                      </div>
                      <button
                        type="button"
                        className="set-v8-stat-plus"
                        aria-label={`为${stat.name}加一点`}
                        disabled={statPoints < 1}
                        onClick={() => handleAllocateStat(stat.id, stat.name)}
                      >
                        +
                      </button>
                    </div>
                  )
                })}
              </div>

              <div className="set-v8-stats-footer">
                <small>{copy('提示：加点立即生效并同步至卡牌对战档案。', 'Stat points apply immediately and sync to your Spirit Battle profile.')}</small>
                <button type="button" className="c-v6-btn" onClick={() => onView('stats')}>
                  {copy('查看完整属性详情 →', 'Full Attribute View →')}
                </button>
              </div>
            </section>
          </div>

          {/* 3. Easter Egg Collection Box (9 Transparent Watercolor Eggs) */}
          <section className="sd-panel set-card set-v8-egg-panel" aria-labelledby="set-v8-egg-title">
            <div className="set-v8-section-head">
              <div>
                <h2 id="set-v8-egg-title" className="sd-section-title">
                  <Egg size={20} aria-hidden="true" />
                  {copy('彩蛋收藏盒 · 9 枚音乐奇遇水彩彩蛋', 'Easter Egg Collection · 9 Musical Surprises')}
                </h2>
                <p className="set-v8-section-sub">
                  {copy('在《积分与奖励》探险寻宝每走满 7 格开箱，或在道具合成工坊合成即可点亮珍藏彩蛋', 'Unlock watercolor eggs from 7-step expedition chests and the Craft Workshop')}
                </p>
              </div>
              <span className="set-v8-lv-badge">
                {copy(`已收集 ${collectedEggCount} / ${totalEggCount}`, `${collectedEggCount} / ${totalEggCount}`)}
              </span>
            </div>

            <div className="set-v8-egg-grid">
              {EGG_COLLECTION.map((egg) => {
                const lit = progress.claimedTreasures.includes(egg.milestone)
                const unlockLabel = lit ? `第 ${egg.milestone} 站已解锁` : `探险第 ${egg.milestone} 站开箱`
                const story =
                  EGG_STORY_BY_NAME[egg.name] ??
                  `探险走满第 ${egg.milestone} 站里程碑宝箱即可点亮的音乐奇遇水彩彩蛋。`
                return (
                  <button
                    key={`m-${egg.milestone}`}
                    type="button"
                    className={`set-v8-egg-cell${lit ? ' is-lit' : ' is-locked'}`}
                    aria-label={lit ? `${egg.name}，查看彩蛋详情` : `第 ${egg.milestone} 站未解锁彩蛋，查看解锁说明`}
                    onClick={() =>
                      setSelectedEgg({
                        id: `m-${egg.milestone}`,
                        name: egg.name,
                        src: egg.src,
                        lit,
                        unlockLabel,
                        story,
                      })
                    }
                    style={{ cursor: 'pointer', font: 'inherit', width: '100%' }}
                  >
                    <div className="set-v8-egg-art">
                      {lit ? (
                        <img src={egg.src} alt={egg.name} />
                      ) : (
                        <BitmapImage srcs={[CHEST_CLOSED_ASSET, CHEST_CLOSED_ASSET_LEGACY]} alt="尚未开启的木宝箱" />
                      )}
                    </div>
                    <b>{lit ? egg.name : '？？？'}</b>
                    <small>{unlockLabel}</small>
                  </button>
                )
              })}

              {INVENTORY_EGG_COLLECTION.map((invEgg) => {
                const lit = progress.inventory.includes(invEgg.id)
                const unlockLabel = lit ? '已收入珍藏' : '合成工坊 / 宝箱奇遇'
                const story =
                  EGG_STORY_BY_NAME[invEgg.name] ??
                  '在每日宝箱奇遇或道具合成工坊中收集材料合成即可点亮的珍藏水彩彩蛋。'
                return (
                  <button
                    key={invEgg.id}
                    type="button"
                    className={`set-v8-egg-cell${lit ? ' is-lit' : ' is-locked'}`}
                    aria-label={lit ? `${invEgg.name}，查看彩蛋详情` : '神秘珍藏彩蛋，查看解锁说明'}
                    onClick={() =>
                      setSelectedEgg({
                        id: invEgg.id,
                        name: invEgg.name,
                        src: invEgg.src,
                        lit,
                        unlockLabel,
                        story,
                      })
                    }
                    style={{ cursor: 'pointer', font: 'inherit', width: '100%' }}
                  >
                    <div className="set-v8-egg-art">
                      {lit ? (
                        <img src={invEgg.src} alt={invEgg.name} />
                      ) : (
                        <BitmapImage srcs={[CHEST_CLOSED_ASSET, CHEST_CLOSED_ASSET_LEGACY]} alt="尚未开启的木宝箱" />
                      )}
                    </div>
                    <b>{lit ? invEgg.name : '？？？'}</b>
                    <small>{unlockLabel}</small>
                  </button>
                )
              })}
            </div>
          </section>

          {/* 4. Practice Companion Squad (100% preserving Ken's Queen & 4 Companions + Roster Contract) */}
          <section
            className="sd-panel sd-settings-panel set-card set-card-characters"
            aria-labelledby="sd-set-characters"
          >
            <div className="set-card-head">
              <span className="set-card-icon set-icon-characters" aria-hidden="true">
                <Users size={20} />
              </span>
              <div className="set-card-titles">
                <h2 id="sd-set-characters">
                  我的陪练小队<b className="set-squad-count">{squad.length}/6</b>
                </h2>
                <p>和可爱的伙伴们一起练习，让音乐学习更有趣！</p>
              </div>
              <button
                type="button"
                className="sd-btn sd-btn-quiet set-enter-btn"
                onClick={() => onView('characters')}
              >
                管理我的角色
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            </div>
            <div className="set-squad-body">
              <figure className="set-hero-card">
                <span className="set-hero-badge">
                  <Crown size={13} aria-hidden="true" />
                  当前主角
                </span>
                <span className="set-hero-image">
                  <img src={protagonist.asset} alt={`${protagonist.name}主角形象`} />
                </span>
                <figcaption className="set-hero-meta">
                  <b>{protagonist.name}</b>
                  {protagonist.description && <small>{protagonist.description}</small>}
                </figcaption>
              </figure>
              <div className="set-squad-companions">
                <div className="set-squad-companions-head">
                  <span className="set-card-icon set-icon-story" aria-hidden="true">
                    <Users size={18} />
                  </span>
                  <div className="set-card-titles">
                    <h3>陪练伙伴</h3>
                    <p>和伙伴们一起，发现更多音乐的乐趣～</p>
                  </div>
                </div>
                <ul className="set-companion-grid">
                  {squad.filter((character) => character.id !== protagonist.id && !character.isProtagonist).map(
                    (character) => (
                      <li key={character.id}>
                        <img src={character.asset} alt={`${character.name}伙伴形象`} data-image-fallback="character" />
                        <b>{character.name}</b>
                        {companionPersonalities.get(character.name) && (
                          <small>{companionPersonalities.get(character.name)}</small>
                        )}
                      </li>
                    ),
                  )}
                </ul>
              </div>
            </div>
            <p className="sd-settings-status">
              <small>换装与换舞台背景在「积分与奖励」页进行；角色素材由 AI 绘师绘制并经你确认后使用。</small>
            </p>
          </section>

          {profile && canEditStory && (
            <section className="sd-panel sd-settings-panel set-card set-card-story" aria-labelledby="sd-set-story">
              <div className="set-card-head">
                <span className="set-card-icon set-icon-story" aria-hidden="true">
                  <BookOpen size={20} />
                </span>
                <div className="set-card-titles">
                  <h2 id="sd-set-story">我的故事与世界</h2>
                  <p>
                    当前昵称 {profile.childName} · 故事世界 {storyTitle}
                  </p>
                </div>
              </div>
              <div className="set-fields">
                <label className="onboarding-field set-field">
                  <span>故事主线（随时可以改写）</span>
                  <textarea
                    aria-label="故事主线"
                    rows={3}
                    value={storylineDraft}
                    onChange={(event) => setStorylineDraft(event.target.value)}
                    maxLength={400}
                  />
                </label>
                {pack && (
                  <label className="onboarding-field set-field">
                    <span>故事主角昵称（仅本机故事文案）</span>
                    <input
                      aria-label="主角名字"
                      value={protagonistDraft}
                      onChange={(event) => setProtagonistDraft(event.target.value)}
                      maxLength={12}
                    />
                  </label>
                )}
              </div>
              {pack && (
                <div className="onboarding-companions set-companions">
                  {storyCompanions.map((speaker) => (
                    <label key={speaker.name} className="onboarding-companion">
                      <img
                        src={resolvePrivateAssetUrl(
                          speaker.asset,
                          account.username,
                          DEFAULT_CHARACTER_ASSETS.pangda,
                        )}
                        alt={`${customCharName(`speaker:${speaker.name}`, speaker.name)}伙伴形象`}
                      />
                      <input
                        aria-label={`${speaker.name}的名字`}
                        value={companionDrafts[speaker.name] ?? customCharName(`speaker:${speaker.name}`, speaker.name)}
                        onChange={(event) =>
                          setCompanionDrafts((map) => ({ ...map, [speaker.name]: event.target.value }))
                        }
                        maxLength={12}
                      />
                    </label>
                  ))}
                </div>
              )}
              {!pack && (
                <p className="sd-settings-status">
                  <small>
                    世界主题：{profile.world?.world.theme ?? '我的音乐世界'} ·
                    故事主线只保存在这台设备；角色名字与伙伴请在“我的角色”中管理。
                  </small>
                </p>
              )}
              <div>
                <button type="button" className="sd-btn sd-btn-primary" onClick={saveStory}>
                  <Check size={15} />
                  保存故事主线
                </button>
              </div>
              <p className="sd-settings-status">
                <small>喜欢：{profile.favorites || '音乐与练习'}</small>
              </p>
            </section>
          )}
        </div>
      )}

      {/* =====================================================================
         L1 GROUP 2: ⚙️ 账户与偏好设置 (Sync + Account + Goal + Theme + Language + Ledger + Family Gifts + Logout)
         ===================================================================== */}
      {showAccountGroup && (
        <div className="set-v8-group" aria-label={copy('账户与偏好设置', 'Account & Preferences')}>
          <section className={`set-sync-panel${syncState === 'synced' ? ' is-synced' : ''}`} aria-label="同步状态">
            <span className="set-sync-icon" aria-hidden="true">
              {syncState === 'synced' ? <CheckCircle2 size={20} /> : <CloudDownload size={20} />}
            </span>
            <div className="set-sync-text">
              <b>{PROGRESS_SYNC_LABEL[syncState]}</b>
              <small role="status" aria-label="云端同步状态">
                {syncState === 'synced'
                  ? '成长记录与曲谱：已同步到云端。'
                  : `成长记录与曲谱：${PROGRESS_SYNC_LABEL[syncState]}。`}
              </small>
            </div>
          </section>

          <section
            className="sd-panel sd-settings-panel set-card set-card-account"
            aria-label={collectionText('我的收藏')}
          >
            <div className="set-card-head set-account-head">
              <span className="set-card-icon set-icon-story" aria-hidden="true">
                <BookOpen size={20} />
              </span>
              <div className="set-card-titles">
                <h2>{collectionText('我的收藏')}</h2>
                <p>{copy('精灵卡牌与探险收藏纪念册都在这里回顾。', 'Review your Spirit Cards and adventure collection album here.')}</p>
              </div>
              <div className="set-account-actions" aria-label={collectionText('收藏操作')}>
                <button type="button" className="sd-btn sd-btn-quiet" onClick={() => onView('spiritCards')}>
                  {collectionText('打开收藏')} <ChevronRight size={14} aria-hidden="true" />
                </button>
              </div>
            </div>
          </section>

          <section className="sd-panel sd-settings-panel set-card set-card-account" aria-labelledby="sd-set-account">
            <div className="set-card-head set-account-head">
              <span className="set-card-icon set-icon-account" aria-hidden="true">
                <UserRound size={20} />
              </span>
              <div className="set-card-titles">
                <h2 id="sd-set-account">账户信息</h2>
                <p>管理你的账户和登录信息</p>
              </div>
              <div className="set-account-actions" aria-label="账户操作">
                <button
                  type="button"
                  className="set-account-action"
                  aria-expanded={accountEditor === 'profile'}
                  onClick={() => setAccountEditor((current) => (current === 'profile' ? null : 'profile'))}
                >
                  <UserRound size={18} aria-hidden="true" />
                  <span>修改资料</span>
                  <ChevronDown size={16} aria-hidden="true" />
                </button>
                <button
                  type="button"
                  className="set-account-action"
                  aria-expanded={accountEditor === 'password'}
                  onClick={() => setAccountEditor((current) => (current === 'password' ? null : 'password'))}
                >
                  <LockKeyhole size={18} aria-hidden="true" />
                  <span>修改密码</span>
                  <ChevronDown size={16} aria-hidden="true" />
                </button>
              </div>
            </div>
            <div className="set-profile">
              <span className="set-profile-avatar">
                <img src={protagonist.asset} alt={`${protagonist.name}主角形象`} />
              </span>
              <div className="set-profile-meta">
                <p className="set-profile-name">{account.displayName}</p>
                <p className="set-profile-sub">登录名 {account.username} · 登录名不可修改</p>
                <p className="set-profile-badges">
                  <span className="set-badge">{roleBadge}</span>
                </p>
              </div>
            </div>
            <div className={`sd-settings-grid set-fields set-account-editor${accountEditor ? ' is-open' : ''}`}>
              {!accountEditor && <p className="set-account-editor-hint">选择上方入口后再编辑，常用设置保持简洁。</p>}
              {(accountEditor === 'profile' || !accountEditor) && (
                <div className="set-account-editor-group" hidden={!accountEditor}>
                  <label className="onboarding-field set-field">
                    <span>显示名</span>
                    <span className="sd-settings-input-row">
                      <input
                        aria-label="账户名称"
                        value={displayName}
                        onChange={(event) => setDisplayName(event.target.value)}
                        maxLength={20}
                      />
                      <button type="button" className="sd-btn sd-btn-quiet" onClick={saveName}>
                        保存
                      </button>
                    </span>
                    <small className="onboarding-hint">显示名只保存在这台设备上，不会同步到云端。</small>
                  </label>
                </div>
              )}
              {(accountEditor === 'password' || !accountEditor) && (
                <div className="set-account-editor-group" hidden={!accountEditor}>
                  <label className="onboarding-field set-field">
                    <span>当前密码</span>
                    <input
                      aria-label="当前密码"
                      type="password"
                      autoComplete="current-password"
                      value={oldPwd}
                      onChange={(event) => setOldPwd(event.target.value)}
                    />
                  </label>
                  <label className="onboarding-field set-field">
                    <span>新密码（至少 6 位）</span>
                    <span className="sd-settings-input-row">
                      <input
                        aria-label="新密码"
                        type="password"
                        autoComplete="new-password"
                        value={newPwd}
                        onChange={(event) => setNewPwd(event.target.value)}
                      />
                      <button
                        type="button"
                        className="sd-btn sd-btn-primary set-btn-warm"
                        disabled={!oldPwd || !newPwd}
                        onClick={() => void changePassword()}
                      >
                        修改密码
                      </button>
                    </span>
                  </label>
                </div>
              )}
            </div>
          </section>

          <section className="sd-panel sd-settings-panel set-card set-card-stage">
            <button type="button" className="quiet set-entry-row" onClick={() => onView('shop')}>
              <span className="set-card-icon set-icon-stage" aria-hidden="true">
                <ImageIcon size={20} />
              </span>
              <span className="set-entry-text">
                <b>舞台背景与装扮</b>
                <small>前往「积分与奖励」切换舞台背景与角色皮肤～</small>
              </span>
              <img className="set-stage-thumb" src={stageBg.asset} alt="" aria-hidden="true" />
              <b className="set-stage-name">{stageBg.name}</b>
              <ChevronRight size={18} aria-hidden="true" className="set-entry-chevron" />
            </button>
          </section>

          <section className="sd-panel sd-settings-panel set-card set-card-friends" aria-labelledby="sd-set-friends">
            <button type="button" className="quiet set-entry-row" onClick={() => onView('friends')}>
              <span className="set-card-icon set-icon-characters" aria-hidden="true">
                <HeartHandshake size={20} />
              </span>
              <span className="set-entry-text">
                <b>练习伙伴</b>
                <small>查看同一位老师的学员动态，提醒一下或一起练习</small>
              </span>
              <ChevronRight size={18} aria-hidden="true" className="set-entry-chevron" />
            </button>
          </section>

          {(profile || cloudProfile) && (
            <section className="sd-panel sd-settings-panel set-card set-card-goal" aria-labelledby="sd-set-goal">
              <div className="set-card-head">
                <span className="set-card-icon set-icon-goal" aria-hidden="true">
                  <Target size={20} />
                </span>
                <div className="set-card-titles">
                  <h2 id="sd-set-goal">练习目标</h2>
                  <p>
                    每周 {weekly} 次 · 每次 {minutes} 分钟，坚持更进一步
                  </p>
                </div>
              </div>
              <div className="onboarding-goal set-goal">
                <div className="set-goal-row">
                  <p>每周练习不少于</p>
                  <div className="onboarding-choice-row" role="radiogroup" aria-label="每周练习次数">
                    {[3, 4, 5, 6, 7].map((n) => (
                      <button
                        type="button"
                        key={n}
                        className={weekly === n ? 'selected' : ''}
                        onClick={() => setWeekly(n)}
                      >
                        {n} 次
                      </button>
                    ))}
                  </div>
                </div>
                <div className="set-goal-row">
                  <p>每次练习不少于</p>
                  <div className="onboarding-choice-row" role="radiogroup" aria-label="每次练习分钟数">
                    {[...DAILY_GOAL_OPTIONS].map((n) => (
                      <button
                        type="button"
                        key={n}
                        className={minutes === n ? 'selected' : ''}
                        onClick={() => setMinutes(n)}
                      >
                        {n} 分钟
                      </button>
                    ))}
                  </div>
                </div>
              </div>
              <div>
                <button
                  type="button"
                  className="sd-btn sd-btn-primary"
                  disabled={goalSaving}
                  onClick={() => void saveGoal()}
                >
                  <Check size={15} />
                  {goalSaving ? '正在保存目标…' : '保存目标'}
                </button>
              </div>
            </section>
          )}

          <ThemeSettings username={account.username} />

          <section
            className="sd-panel sd-settings-panel set-card set-card-language"
            aria-label={english ? 'Interface language' : '界面语言'}
          >
            <div className="set-card-head">
              <span className="set-card-icon set-icon-account" aria-hidden="true">
                <Globe2 size={20} />
              </span>
              <div className="set-card-titles">
                <h2>{english ? 'Language' : '中英文切换'}</h2>
                <p>{english ? 'Switch between Simplified Chinese and English.' : '随时切换简体中文与 English 界面语言。'}</p>
              </div>
              <LanguageControl />
            </div>
          </section>

          {roles.includes('learner') && <CloudPointLedger key={account.username} username={account.username} />}

          <section className="sd-panel sd-settings-panel set-card set-card-family" aria-labelledby="sd-set-family">
            <div className="set-card-head">
              <span className="set-card-icon set-icon-family" aria-hidden="true">
                <HeartHandshake size={20} />
              </span>
              <div className="set-card-titles">
                <h2 id="sd-set-family">家庭礼品兑换</h2>
                <p>日常兑换已整合至「积分与奖励」，这里可快速管理自定义家庭奖券与确认兑现。</p>
              </div>
              <button type="button" className="sd-btn sd-btn-quiet set-enter-btn" onClick={() => onView('shop')}>
                {copy('前往奖励页兑换', 'Open Rewards Shop')}
                <ChevronRight size={15} aria-hidden="true" />
              </button>
            </div>
            {familyNotice && (
              <p className="notice" role="status">
                {familyNotice}
              </p>
            )}
            {familyLoading && <p role="status">正在读取家庭奖券…</p>}
            {familyLoadError && (
              <button
                type="button"
                className="sd-btn sd-btn-quiet"
                disabled={familyLoading}
                onClick={() => setFamilyReadAttempt((attempt) => attempt + 1)}
              >
                重试家庭奖券
              </button>
            )}
            <div className="set-family-grid">
              {familyGifts.map((gift) => {
                const redeemed = familyRedemptions.filter((entry) => entry.giftId === gift.id)
                return (
                  <article key={gift.id} className="set-family-gift">
                    <img src={gift.asset} alt="" aria-hidden="true" />
                    <div>
                      <b>{gift.name}</b>
                      <small>{gift.description}</small>
                    </div>
                    <span className="set-family-price">{gift.price} 积分</span>
                    <button
                      type="button"
                      className="sd-btn sd-btn-quiet"
                      disabled={familyBusy || familyPoints === null}
                      onClick={() => void redeemFamily(gift)}
                    >
                      {familyPoints !== null && familyPoints < gift.price ? '积分不足' : '兑换'}
                    </button>
                    {gift.custom && (
                      <div className="set-family-actions">
                        <button
                          type="button"
                          className="sd-btn sd-btn-quiet"
                          disabled={familyBusy}
                          onClick={() => {
                            familyEditorRef.current?.setAttribute('open', '')
                            setEditingFamilyId(gift.id)
                            setFamilyDraft({ name: gift.name, description: gift.description, price: gift.price })
                          }}
                        >
                          编辑
                        </button>
                        <button
                          type="button"
                          className="sd-btn sd-btn-quiet"
                          disabled={familyBusy}
                          onClick={() => void removeFamilyGift(gift)}
                        >
                          移除
                        </button>
                      </div>
                    )}
                    {redeemed.length > 0 && (
                      <small className="set-family-history">
                        已兑换 {redeemed.length} 次 · 待兑现 {redeemed.filter((entry) => entry.status === 'pending').length} 次
                      </small>
                    )}
                  </article>
                )
              })}
            </div>
            {familyRedemptions.length > 0 && (
              <div className="set-family-redemptions">
                <h3>家庭奖券兑换记录</h3>
                {familyRedemptions.map((item) => (
                  <div key={item.id} className="set-family-redemption">
                    <span>
                      {item.giftName} · {item.points} 积分 · {new Date(item.at).toLocaleDateString('zh-CN')}
                    </span>
                    {item.status === 'pending' ? (
                      <button
                        type="button"
                        className="sd-btn sd-btn-quiet"
                        disabled={familyBusy}
                        onClick={() => void fulfillFamily(item.id)}
                      >
                        家人已兑现
                      </button>
                    ) : (
                      <small>已兑现</small>
                    )}
                  </div>
                ))}
              </div>
            )}
            <details ref={familyEditorRef} className="set-family-editor-disclosure">
              <summary>
                {editingFamilyId ? '编辑家庭奖券' : '自定义家庭奖券'}
                <ChevronDown size={16} aria-hidden="true" />
              </summary>
              <div className="set-family-editor">
                <h3>{editingFamilyId ? '编辑家庭奖券' : '自定义家庭奖券'}</h3>
                <div className="set-family-fields">
                  <input
                    aria-label="家庭奖券名称"
                    placeholder="例如：周末电影券"
                    value={familyDraft.name}
                    onChange={(event) => setFamilyDraft((draft) => ({ ...draft, name: event.target.value }))}
                    maxLength={40}
                  />
                  <input
                    aria-label="家庭奖券说明"
                    placeholder="例如：周末一起看一部电影"
                    value={familyDraft.description}
                    onChange={(event) => setFamilyDraft((draft) => ({ ...draft, description: event.target.value }))}
                    maxLength={120}
                  />
                  <input
                    aria-label="家庭奖券积分"
                    type="number"
                    min={1}
                    max={9999}
                    value={familyDraft.price}
                    onChange={(event) =>
                      setFamilyDraft((draft) => ({ ...draft, price: Number(event.target.value) || 0 }))
                    }
                  />
                  <button
                    type="button"
                    className="sd-btn sd-btn-primary"
                    disabled={familyBusy || familyPoints === null}
                    onClick={() => void addFamilyGift()}
                  >
                    {editingFamilyId ? '保存修改' : '添加奖券'}
                  </button>
                  {editingFamilyId && (
                    <button
                      type="button"
                      className="sd-btn sd-btn-quiet"
                      disabled={familyBusy}
                      onClick={() => {
                        setEditingFamilyId(null)
                        setFamilyDraft({ name: '', description: '', price: 100 })
                      }}
                    >
                      取消编辑
                    </button>
                  )}
                </div>
              </div>
            </details>
          </section>

          <section className="sd-panel sd-settings-panel set-card set-card-skills" aria-labelledby="sd-set-skills">
            <div className="set-card-head">
              <span className="set-card-icon set-icon-skills" aria-hidden="true">
                <Medal size={20} />
              </span>
              <div className="set-card-titles">
                <h2 id="sd-set-skills">技能任务</h2>
                <p>{songTitle ? <>当前曲目：{songTitle}</> : '还没有当前曲目；去「曲谱」上传一张乐谱吧。'}</p>
              </div>
            </div>
            {songTitle &&
              (techniqueIds.length > 0 ? (
                <ul className="sd-settings-skills">
                  {techniqueIds.map((id) => {
                    const rating = ratings[id]
                    return (
                      <li key={id}>
                        <span>{TECHNIQUE_BY_ID[id]?.name ?? id}</span>
                        <small>LV{skillLevel(progress, id)}</small>
                        {rating && (
                          <b className={`sd-skill-tier tier-${rating.tier}`}>
                            {TIER_META[rating.tier].name} {rating.tier}
                          </b>
                        )}
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <p className="sd-settings-status">
                  <small>这首曲子还没有标记待练技巧。</small>
                </p>
              ))}
          </section>

          {roles.includes('teacher') && (
            <section className="sd-panel sd-settings-panel set-card set-card-admin set-card-teacher">
              <button type="button" className="quiet set-entry-row" onClick={() => onView('teacher')}>
                <span className="set-card-icon set-icon-teacher" aria-hidden="true">
                  <GraduationCap size={20} />
                </span>
                <span className="set-entry-text">
                  <b>老师后台</b>
                  <small>进入老师后台（待办 · 学员 · 任务 · 视频 · 评级）</small>
                </span>
                <ChevronRight size={18} aria-hidden="true" className="set-entry-chevron" />
              </button>
            </section>
          )}

          {roles.includes('admin') && (
            <section className="sd-panel sd-settings-panel set-card set-card-admin">
              <button
                type="button"
                className="quiet set-entry-row"
                onClick={() => {
                  window.location.assign('/admin/overview')
                }}
              >
                <span className="set-card-icon set-icon-admin" aria-hidden="true">
                  <Settings2 size={20} />
                </span>
                <span className="set-entry-text">
                  <b>管理后台</b>
                  <small>进入管理后台（独立工作台）</small>
                </span>
                <ChevronRight size={18} aria-hidden="true" className="set-entry-chevron" />
              </button>
            </section>
          )}

          <section className="sd-panel sd-settings-panel set-card set-card-logout" aria-labelledby="sd-set-session">
            <div className="set-card-head">
              <span className="set-card-icon set-icon-logout" aria-hidden="true">
                <LogOut size={20} />
              </span>
              <div className="set-card-titles">
                <h2 id="sd-set-session">退出登录</h2>
                <p>退出后本机的练习数据都会保留，重新登录就能接着练。</p>
              </div>
              <button type="button" className="sd-btn sd-btn-quiet set-logout-btn" onClick={onLogout}>
                退出登录
              </button>
            </div>
          </section>
        </div>
      )}

      {selectedEgg && (
        <AppDialog
          label={selectedEgg.lit ? `${selectedEgg.name}彩蛋图鉴详情` : '未解锁彩蛋图鉴详情'}
          overlayClassName="collection-drawer-backdrop"
          onClose={() => setSelectedEgg(null)}
        >
          <section
            className="collection-drawer set-v8-egg-modal"
            onClick={(event) => event.stopPropagation()}
            style={{
              background: '#FFFFFF',
              borderRadius: '24px',
              border: '2px solid #E5E5E5',
              boxShadow: '0 8px 32px rgba(15, 23, 42, 0.18)',
              maxWidth: '400px',
              width: 'min(92vw, 400px)',
              padding: '22px',
              position: 'relative',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
              gap: '12px',
              textAlign: 'center',
            }}
          >
            <button
              type="button"
              aria-label={copy('关闭彩蛋详情', 'Close egg details')}
              onClick={() => setSelectedEgg(null)}
              style={{
                position: 'absolute',
                top: '12px',
                right: '12px',
                width: '36px',
                height: '36px',
                borderRadius: '12px',
                border: '2px solid #E5E5E5',
                background: '#F8FAFC',
                color: '#475569',
                display: 'inline-flex',
                alignItems: 'center',
                justifyContent: 'center',
                cursor: 'pointer',
              }}
            >
              <X size={18} aria-hidden="true" />
            </button>
            <div
              style={{
                width: '148px',
                height: '148px',
                borderRadius: '24px',
                background: selectedEgg.lit ? '#FFFBEB' : '#F8FAFC',
                border: `2px solid ${selectedEgg.lit ? '#FDE047' : '#E2E8F0'}`,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                padding: '14px',
              }}
            >
              {selectedEgg.lit ? (
                <img
                  src={selectedEgg.src}
                  alt={selectedEgg.name}
                  style={{ width: '116px', height: '116px', objectFit: 'contain' }}
                />
              ) : (
                <BitmapImage
                  srcs={[CHEST_CLOSED_ASSET, CHEST_CLOSED_ASSET_LEGACY]}
                  alt="尚未解锁的神秘彩蛋"
                  style={{ width: '96px', height: '96px', objectFit: 'contain', opacity: 0.78 }}
                />
              )}
            </div>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                padding: '4px 12px',
                borderRadius: '999px',
                fontSize: '12px',
                fontWeight: 800,
                background: selectedEgg.lit ? '#ECFCCB' : '#F1F5F9',
                color: selectedEgg.lit ? '#3F6212' : '#475569',
                border: `1.5px solid ${selectedEgg.lit ? '#84CC16' : '#CBD5E1'}`,
              }}
            >
              {selectedEgg.lit
                ? selectedEgg.unlockLabel.includes('珍藏')
                  ? copy('✨ 已解锁彩蛋', '✨ Unlocked')
                  : copy('✨ 已解锁珍藏', '✨ Unlocked')
                : copy('🔒 尚未解锁', '🔒 Locked')}{' '}
              · {selectedEgg.unlockLabel}
            </span>
            <h2 style={{ margin: 0, fontSize: '20px', fontWeight: 900, color: '#1E293B' }}>
              {selectedEgg.lit ? selectedEgg.name : `${selectedEgg.name}（未点亮）`}
            </h2>
            <p style={{ margin: 0, fontSize: '14px', lineHeight: 1.6, color: '#475569' }}>{selectedEgg.story}</p>
            <div style={{ display: 'flex', gap: '10px', width: '100%', justifyContent: 'center', marginTop: '6px' }}>
              {!selectedEgg.lit && (
                <button
                  type="button"
                  className="c-v6-btn is-sky"
                  onClick={() => {
                    setSelectedEgg(null)
                    onView('shop')
                  }}
                >
                  {copy('去探险寻宝解锁 →', 'Go Explore →')}
                </button>
              )}
              <button type="button" className="c-v6-btn" onClick={() => setSelectedEgg(null)}>
                {copy('知道了', 'Close')}
              </button>
            </div>
          </section>
        </AppDialog>
      )}
    </main>
  )
}
