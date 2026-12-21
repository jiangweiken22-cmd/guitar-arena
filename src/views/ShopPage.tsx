import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import {
  ArrowLeft,
  Check,
  ChevronDown,
  ChevronRight,
  Coins,
  Compass,
  Crown,
  Gift,
  Home as HomeIcon,
  Image as ImageIcon,
  LayoutGrid,
  Move,
  Palette,
  RotateCcw,
  ScrollText,
  ShoppingCart,
  Sparkles,
  UserRound,
  WandSparkles,
} from 'lucide-react'
import {
  claimExpeditionTreasure,
  exploreExpedition,
  getEquippedItems,
  isServerManagedItemId,
  normalizeCatalogItemId,
  pendingExpeditionTreasure,
  purchaseItem,
  SHOP_ITEMS,
  toggleEquipItem,
  type Progress,
} from '../domain/progress'
import {
  AVATARS,
  availableStageBackgrounds,
  canUseAvatar,
  DEFAULT_IP_STAGE_BACKGROUND_ID,
  DEFAULT_STAGE_BACKGROUND_ID,
  getAvatar,
  getStageBackground,
  purchaseAvatar,
  selectAvatar,
  selectStageBackground,
  STAGE_BACKGROUNDS,
} from '../domain/avatar'
import { resolvePrivateAssetUrl } from '../domain/privateAssets'
import { fetchPresentation, findRosterCharacterByTemplateId, setCharacterProtagonist } from '../lib/api/characters'
import { syncOrEnqueueWithOutcome } from '../lib/api/outbox'
import { AppDialog } from '../components/AppDialog'
import { BitmapImage } from '../components/BitmapImage'
import { ChestEntryCard } from '../components/chest/ChestEntryCard'
import { FEATURE_FLAGS } from '../config/feature-flags'
import { GUITAR_FACTION_BY_ID, type GuitarFactionId } from '../domain/factions'
import { readActiveFaction, subscribeActiveFaction } from '../domain/factionStorage'
import { GENERIC_BITMAPS, itemThumbnailChain } from '../domain/assetLibrary'
import { markProgressPendingLocal, requestProgressResync } from '../lib/api/progressSync'
import { currentSessionUsername, findAccount } from '../domain/accounts'
import { ensureShopItemAsset, retryFailedAssets } from '../lib/assets/queue'
import {
  equipStageItem,
  equippedInSlot,
  isAssetPending,
  setStagePlacementGeometry,
  slotForItem,
  slotHintForItem,
  STAGE_SLOT_LABEL,
} from '../domain/stage'
import {
  appearanceItemName,
  appearanceOf,
  appearanceSlotOf,
  equipAppearance,
  legacyIdOfAppearance,
  migrateLegacyAppearance,
  normalizeAppearanceId,
  resetAppearance,
  skinForCharacter,
  staticSkinGif,
  unequipAppearance,
} from '../domain/appearance'
import { type StageReaction, type StageReactionTrigger } from '../domain/stageReaction'
import { equipItemOnServer, unequipItemOnServer, updateStagePlacementGeometry } from '../lib/api/stageSync'
import {
  equipmentTaskStatus,
  kickAssetTaskPolling,
  latestEquipmentTask,
  latestSkinTask,
  mediaAssetUrl,
  retryServerAssetTask,
  skinTaskStatus,
  useServerAssetTasks,
} from '../lib/assets/serverTasks'
import {
  loadFamilyGifts,
  loadMyRedemptions,
  redeemFamilyGift,
  redeemGift,
  TEACHER_GIFTS,
  type FamilyGift,
  type FamilyGiftRedemption,
  type GiftRedemption,
} from '../domain/gifts'
import { loadMyPointLedger } from '../lib/points/ledger'
import { fetchPointLedger, type PointLedgerEntry as ServerPointLedgerEntry } from '../lib/api/practice'
import { getSessionRevision } from '../lib/api/auth'
import { apiFetch, isOfflineError } from '../lib/api/client'
import {
  fetchAdventureState,
  mergeAdventureState,
  mutateAdventureState,
  setParentPin,
  type AdventureAction,
} from '../lib/api/adventureState'
import {
  type View,
  useToday,
  learnerTimezone,
  SHOP_ASSETS,
  itemThumbnail,
  recordPoints,
  useMyAssets,
  StageScene,
  useProtagonistPresentation,
  customCharName,
} from './shared'
import './shop.css'

type ShopItemKind = (typeof SHOP_ITEMS)[number]['kind']

const SHOP_TABS = [
  { label: '全部', labelEn: 'All', kind: null, Icon: LayoutGrid },
  { label: '角色皮肤', labelEn: 'Skins', kind: 'skin', Icon: Sparkles },
  { label: '展示台边框', labelEn: 'Borders', kind: 'border', Icon: Crown },
  { label: '音符徽章', labelEn: 'Badges', kind: 'badge', Icon: Gift },
  { label: '海报边框', labelEn: 'Poster Frames', kind: 'poster-frame', Icon: ImageIcon },
  { label: '探险装备', labelEn: 'Expedition Gear', kind: 'expedition-gear', Icon: Compass },
  { label: '老师礼品', labelEn: 'Teacher Gifts', kind: 'gifts', Icon: Gift },
  { label: '家庭礼品', labelEn: 'Family Rewards', kind: 'family-gifts', Icon: HomeIcon },
] as const satisfies readonly {
  label: string
  labelEn: string
  kind: ShopItemKind | 'gifts' | 'family-gifts' | null
  Icon: typeof LayoutGrid
}[]

type ShopTab = (typeof SHOP_TABS)[number]

function shopKindLabel(kind: ShopItemKind): string {
  return kind === 'skin'
    ? '角色皮肤'
    : kind === 'border'
      ? '边框'
      : kind === 'badge'
        ? '徽章'
        : kind === 'poster-frame'
          ? '海报边框'
          : '探险装备'
}

const INTERNAL_FAIL_PATTERN = /constraint failed|sqlite|no such (?:table|column)/i
function assetFailCopy(reason: string | undefined): string {
  if (!reason || INTERNAL_FAIL_PATTERN.test(reason)) return '素材生成失败，点「重试」再来一次。'
  return `素材生成失败：${reason}`
}

const POINT_LEDGER_TYPE_LABEL: Record<string, string> = {
  checkin: '打卡奖励',
  chest: '惊喜宝箱',
  milestone: '连续里程碑',
  'teacher-rating': '老师评级',
  purchase: '兑换装扮',
  'gift-redemption': '礼品兑换',
  'admin-adjustment': '老师调整',
  'spirit-draw': '精灵卡牌召唤',
  'collection-duplicate': '重复卡牌转化',
  'spirit-battle': '精灵卡牌切磋',
  'spirit-battle-win': '卡牌对战胜利',
  'spirit-battle-defeat': '卡牌对战惜败',
  'spirit-battle-loss': '卡牌对战惜败',
  'spirit-battle-defense-win': '卡牌守擂成功',
  'spirit-battle-capture': '卡牌对战缴获',
}
const POINT_LEDGER_TYPE_LABEL_EN: Record<string, string> = {
  checkin: 'Check-in reward',
  chest: 'Daily chest',
  milestone: 'Streak milestone',
  'teacher-rating': 'Teacher rating',
  purchase: 'Shop item',
  'gift-redemption': 'Gift redemption',
  'admin-adjustment': 'Teacher adjustment',
  'spirit-draw': 'Spirit card summon',
  'collection-duplicate': 'Duplicate card conversion',
  'spirit-battle': 'Spirit card spar',
  'spirit-battle-win': 'Spirit battle win',
  'spirit-battle-defeat': 'Spirit battle defeat',
  'spirit-battle-loss': 'Spirit battle defeat',
  'spirit-battle-defense-win': 'Spirit battle defense win',
  'spirit-battle-capture': 'Spirit battle capture',
}
const POINT_LEDGER_PREVIEW_COUNT = 6

export function ShopPage({
  progress,
  update,
  onBack,
  onView,
  stageReaction,
  fireStageReaction,
}: {
  progress: Progress
  update: (next: Progress) => void
  onBack?: () => void
  onView?: (view: View) => void
  stageReaction: StageReaction | null
  fireStageReaction: (trigger: StageReactionTrigger, extra?: { itemName?: string; relatedItemId?: string }) => void
}) {
  const { i18n } = useTranslation()
  const english = i18n.language.startsWith('en')
  const copy = (zh: string, en: string) => (english ? en : zh)
  const navigateTo = useCallback(
    (target: View) => {
      if (onView) {
        onView(target)
        return
      }
      if (typeof window !== 'undefined') {
        window.history.pushState(null, '', `#${target}`)
        window.dispatchEvent(new HashChangeEvent('hashchange'))
      }
    },
    [onView],
  )

  const [expeditionBusy, setExpeditionBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [myGifts, setMyGifts] = useState<GiftRedemption[]>([])
  const [familyGifts, setFamilyGifts] = useState<FamilyGift[]>([])
  const [familyRedemptions, setFamilyRedemptions] = useState<FamilyGiftRedemption[]>([])
  const [familyLoaded, setFamilyLoaded] = useState(false)
  const [familyError, setFamilyError] = useState(false)
  const [familyRetry, setFamilyRetry] = useState(0)
  const [redeemingId, setRedeemingId] = useState<string | null>(null)
  const [pinSet, setPinSet] = useState<boolean | null>(null)
  const [pin, setPin] = useState('')
  const [currentPin, setCurrentPin] = useState('')
  const [pinBusy, setPinBusy] = useState(false)
  const [cancelledRedemptions, setCancelledRedemptions] = useState<string[]>([])
  const [shopTab, setShopTab] = useState<ShopTab>(SHOP_TABS[0])
  const [replaceAsk, setReplaceAsk] = useState<{ item: (typeof SHOP_ITEMS)[number]; occupantId: string } | null>(null)
  const dismissReplaceAsk = useCallback(() => setReplaceAsk(null), [])

  // Stage background & wardrobe drawer state (migrated from Growth.tsx)
  const [stageBgOpen, setStageBgOpen] = useState(false)

  // Collapsible Accordion states (outfits expanded by default; daily chest & secondary sections collapsed to keep initial height concise)
  const pendingTreasure = pendingExpeditionTreasure(progress)
  const chestReady = pendingTreasure !== null
  const [openSections, setOpenSections] = useState<{
    dailyChest: boolean
    outfits: boolean
    expedition: boolean
    teacherGifts: boolean
    familyGifts: boolean
  }>(() => ({
    dailyChest: false,
    outfits: true,
    expedition: chestReady,
    teacherGifts: false,
    familyGifts: false,
  }))

  const toggleSection = (key: keyof typeof openSections) => {
    setOpenSections((prev) => ({ ...prev, [key]: !prev[key] }))
  }

  const selectShopCategory = (tab: ShopTab) => {
    setShopTab(tab)
    if (tab.kind === 'gifts') {
      setOpenSections((prev) => ({ ...prev, teacherGifts: true }))
    } else if (tab.kind === 'family-gifts') {
      setOpenSections((prev) => ({ ...prev, familyGifts: true }))
    } else {
      setOpenSections((prev) => ({ ...prev, outfits: true }))
    }
  }

  const progressRef = useRef(progress)
  progressRef.current = progress
  const assets = useMyAssets()
  const serverTasks = useServerAssetTasks()
  const showNotice = (error: unknown, fallback: string) => setNotice(error instanceof Error ? error.message : fallback)

  const migratedProgress = migrateLegacyAppearance(progress)
  const equippedItems = getEquippedItems(migratedProgress)
  const username = currentSessionUsername()
  const sessionRevision = getSessionRevision()

  // Live-synced active guitar faction from canonical factionStorage
  const resolveShopFaction = useCallback((): GuitarFactionId => {
    const saved = readActiveFaction(username)
    if (saved) return saved
    if (progress.guitarClass === 'classical') return 'classical'
    if (progress.guitarClass === 'folk') return 'strum_vocal'
    return 'fingerstyle'
  }, [username, progress.guitarClass])
  const [activeFactionId, setActiveFactionId] = useState<GuitarFactionId>(resolveShopFaction)
  useEffect(() => {
    setActiveFactionId(resolveShopFaction())
    const unsubscribe = subscribeActiveFaction(username, (factionId) => setActiveFactionId(factionId))
    const onLegacy = () => setActiveFactionId(resolveShopFaction())
    window.addEventListener('tingxian:faction-changed', onLegacy)
    return () => {
      unsubscribe()
      window.removeEventListener('tingxian:faction-changed', onLegacy)
    }
  }, [username, resolveShopFaction])
  const activeFactionMeta = GUITAR_FACTION_BY_ID[activeFactionId]

  useEffect(() => {
    let active = true
    setPin('')
    setCurrentPin('')
    setPinSet(null)
    setPinBusy(false)
    setCancelledRedemptions([])
    setRedeemingId(null)
    void fetchAdventureState()
      .then(({ state }) => {
        if (active && currentSessionUsername() === username && getSessionRevision() === sessionRevision) {
          setPinSet(state.parentPinSet)
        }
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [username, sessionRevision])

  const savePin = async () => {
    if (pinBusy || !/^\d{4}$/.test(pin) || (pinSet && !/^\d{4}$/.test(currentPin))) return
    setPinBusy(true)
    try {
      await setParentPin(pin, pinSet ? currentPin : undefined)
      if (currentSessionUsername() === username && getSessionRevision() === sessionRevision) {
        setPinSet(true)
        setNotice(copy('家长确认码已保存。', 'Parent PIN saved.'))
      }
    } catch {
      if (currentSessionUsername() === username && getSessionRevision() === sessionRevision) {
        setNotice(copy('确认码保存失败，请检查当前确认码后重试。', 'Unable to save PIN. Check the current PIN and retry.'))
      }
    } finally {
      if (currentSessionUsername() === username && getSessionRevision() === sessionRevision) {
        setPin('')
        setCurrentPin('')
        setPinBusy(false)
      }
    }
  }

  const cancelRedemption = async (entry: FamilyGiftRedemption) => {
    if (redeemingId) return
    setRedeemingId(entry.id)
    try {
      const result = await apiFetch<{ redemptionId: string; pointsBalance: number }>(
        `/rewards/redemptions/${encodeURIComponent(entry.id)}/cancel`,
        {
          method: 'POST',
          body: {},
          expectedUsername: username ?? undefined,
          idempotencyKey: `cancel:${entry.id}`,
        },
      )
      if (currentSessionUsername() !== username || getSessionRevision() !== sessionRevision) return
      update({ ...progressRef.current, points: result.pointsBalance })
      setCancelledRedemptions((entries) => [...entries, result.redemptionId])
      setFamilyRedemptions((entries) => entries.filter((item) => item.id !== result.redemptionId))
      setNotice(copy('兑换已撤销，积分已退回。', 'Redemption cancelled. Points refunded.'))
      requestProgressResync()
    } catch {
      if (currentSessionUsername() === username && getSessionRevision() === sessionRevision) {
        setNotice(copy('撤销失败，请刷新兑换状态后重试。', 'Unable to cancel. Refresh the redemption status and retry.'))
      }
    } finally {
      if (currentSessionUsername() === username && getSessionRevision() === sessionRevision) setRedeemingId(null)
    }
  }

  useEffect(() => {
    let active = true
    setMyGifts([])
    void loadMyRedemptions()
      .then((entries) => {
        if (active && currentSessionUsername() === username && getSessionRevision() === sessionRevision) setMyGifts(entries)
      })
      .catch(() => undefined)
    return () => {
      active = false
    }
  }, [username, sessionRevision])

  useEffect(() => {
    let cancelled = false
    setFamilyLoaded(false)
    setFamilyError(false)
    setFamilyGifts([])
    setFamilyRedemptions([])
    void loadFamilyGifts()
      .then((data) => {
        if (cancelled || currentSessionUsername() !== username || getSessionRevision() !== sessionRevision) return
        setFamilyGifts(data.gifts)
        setFamilyRedemptions(data.redemptions)
        setFamilyLoaded(true)
      })
      .catch(() => {
        if (!cancelled) setFamilyError(true)
      })
    return () => {
      cancelled = true
    }
  }, [username, sessionRevision, familyRetry])

  const world = username ? findAccount(username)?.profile?.world : undefined
  const protagonist = useProtagonistPresentation(progress)
  const appearance = appearanceOf(migratedProgress)
  const activeSkinId = skinForCharacter(appearance, protagonist.id, protagonist.approvedVersion)

  // Stage background selection (strictly account-isolated for Ken vs standard accounts)
  const availableBackgrounds = availableStageBackgrounds(username)
  const storedStageId = progress.stageBgId ?? DEFAULT_STAGE_BACKGROUND_ID
  const allowedStageIds = new Set(availableBackgrounds.map((background) => background.id))
  const safeStageId =
    username === 'ken'
      ? storedStageId
      : allowedStageIds.has(storedStageId)
        ? storedStageId
        : DEFAULT_IP_STAGE_BACKGROUND_ID
  const stageBg = getStageBackground(safeStageId) ?? availableBackgrounds[0] ?? STAGE_BACKGROUNDS[0]
  const currentAvatar = getAvatar(progress.avatarId ?? 'farmer-boy') ?? AVATARS[0]

  const persistStageAdventure = async (next: Progress, action: AdventureAction, success: string) => {
    try {
      const result = await mutateAdventureState(action)
      if (currentSessionUsername() !== username || getSessionRevision() !== sessionRevision) return
      const current = progressRef.current
      if (result.result === 'rejected') {
        update({ ...current, points: next.points, inventory: [...new Set(next.inventory)] })
        setNotice(success)
        return
      }
      const local: Progress = {
        ...current,
        points: current.points + next.points - progress.points,
        ...(action.action === 'set_stage' ? { stageBgId: action.activeStageId } : {}),
        inventory: [...new Set([...current.inventory, ...next.inventory])],
      }
      update(result.state ? mergeAdventureState(current, result.state) : local)
      if (result.result === 'queued') markProgressPendingLocal()
      setNotice(result.state ? success : copy('已离线保存，联网后同步。', 'Saved offline. Will sync when online.'))
      if (result.state) requestProgressResync()
    } catch (error) {
      if (currentSessionUsername() === username && getSessionRevision() === sessionRevision) {
        if (action.action === 'unlock_avatar') {
          update({ ...progressRef.current, points: next.points, inventory: [...new Set(next.inventory)] })
          setNotice(success)
        } else {
          showNotice(error, copy('舞台背景保存失败，请稍后重试。', 'Unable to update stage background.'))
        }
      }
    }
  }

  const chooseStageBg = (id: string, name: string) => {
    try {
      const next = selectStageBackground(progress, id)
      update(next)
      fireStageReaction('change-stage')
      void persistStageAdventure(next, { action: 'set_stage', activeStageId: id }, copy(`舞台背景已切换为「${name}」。`, `Stage background set to ${name}.`))
    } catch (error) {
      showNotice(error, copy('暂时无法更换背景', 'Unable to change stage background'))
    }
  }

  const syncRosterProtagonistByTemplate = async (avatarId: string) => {
    try {
      const presentation = await fetchPresentation()
      if (currentSessionUsername() !== username || getSessionRevision() !== sessionRevision) return
      const target = findRosterCharacterByTemplateId(presentation, avatarId)
      if (target && presentation.activeProtagonist?.id !== target.id) await setCharacterProtagonist(target.id)
    } catch {
      /* local avatar selection stays active */
    }
  }

  const chooseAvatar = (id: string, name: string) => {
    try {
      update(selectAvatar(progress, id))
      setNotice(`已换上${name}，今天也要加油练琴。`)
      fireStageReaction('change-avatar')
      void syncRosterProtagonistByTemplate(id)
    } catch (error) {
      showNotice(error, '暂时无法换装')
    }
  }

  const buyAvatar = (id: string, name: string) => {
    try {
      const next = purchaseAvatar(progress, id)
      void persistStageAdventure(
        next,
        { action: 'unlock_avatar', avatarId: id, cost: getAvatar(id)?.price ?? 0 },
        `已把${name}带回家，点它的头像就能换上啦。`,
      )
    } catch (error) {
      showNotice(error, '暂时无法购买')
    }
  }

  const isKenQueen = username === 'ken' && protagonist.templateId === 'yiyi-queen'
  const skinTemplate = isKenQueen ? 'yiyi-queen' : protagonist.templateId === 'yiyi-queen' ? undefined : protagonist.templateId
  const skinPreview = (skinId: string): string | undefined => {
    const official = staticSkinGif(skinId, skinTemplate)
    if (official) return official
    const generated = serverTasks.find(
      (task) =>
        task.kind === 'skin' &&
        task.variant === `${skinId}:gif` &&
        task.characterId === protagonist.id &&
        task.generationVersion === protagonist.approvedVersion &&
        task.status === 'succeeded' &&
        task.assetPath,
    )
    if (generated?.assetPath) return mediaAssetUrl(generated.assetPath)
    return undefined
  }

  const [ledgerOpen, setLedgerOpen] = useState(false)
  const [ledgerEntries, setLedgerEntries] = useState<ServerPointLedgerEntry[]>([])
  const [ledgerStatus, setLedgerStatus] = useState<'loading' | 'ready' | 'cached' | 'error'>('loading')
  const [stageEditing, setStageEditing] = useState(false)

  const handlePlacementGeometry = (itemId: string, geometry: { scale: number; offsetX: number; offsetY: number }) => {
    update(setStagePlacementGeometry(progress, itemId, geometry))
    void updateStagePlacementGeometry(itemId, geometry).catch(() => undefined)
  }

  useEffect(() => {
    if (!ledgerOpen) return
    let cancelled = false
    const stillCurrent = () => !cancelled && currentSessionUsername() === username && getSessionRevision() === sessionRevision
    const cacheKey = `tingxian-point-ledger:${username ?? 'guest'}`
    setLedgerEntries([])
    setLedgerStatus('loading')
    void fetchPointLedger({ expectedUsername: username ?? undefined })
      .then((entries) => {
        if (!stillCurrent()) return
        setLedgerEntries(entries)
        setLedgerStatus('ready')
        try {
          localStorage.setItem(cacheKey, JSON.stringify(entries))
        } catch {
          /* ignore */
        }
      })
      .catch(async (error) => {
        if (!stillCurrent()) return
        let entries: typeof ledgerEntries = []
        try {
          const cached: unknown = JSON.parse(localStorage.getItem(cacheKey) ?? 'null')
          if (Array.isArray(cached)) {
            entries = cached.filter(
              (entry) =>
                entry &&
                typeof entry.type === 'string' &&
                Number.isFinite(entry.amount) &&
                typeof entry.referenceId === 'string' &&
                typeof entry.createdAt === 'string',
            )
          } else {
            entries = await loadMyPointLedger()
          }
        } catch {
          entries = await loadMyPointLedger()
        }
        if (stillCurrent()) {
          setLedgerEntries(entries)
          setLedgerStatus(isOfflineError(error) ? 'cached' : 'ready')
        }
      })
    return () => {
      cancelled = true
    }
  }, [ledgerOpen, username, sessionRevision, progress.points])

  const recentLedgerEntries = [...ledgerEntries]
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, POINT_LEDGER_PREVIEW_COUNT)

  const quickUnequipById = (entryId: string) => {
    const normalized = normalizeCatalogItemId(entryId)
    const catalogItem = SHOP_ITEMS.find((entry) => entry.id === normalized)
    if (catalogItem) {
      toggleEquip(catalogItem)
      return
    }
    const slot = appearanceSlotOf(entryId)
    if (slot) {
      update(unequipAppearance(migrateLegacyAppearance(progress), slot))
      setNotice('已取下，装扮收回盒子里啦。')
      if (isServerManagedItemId(legacyIdOfAppearance(entryId))) {
        void unequipItemOnServer(legacyIdOfAppearance(entryId)).catch(() => markProgressPendingLocal())
      }
      return
    }
    if (slotForItem(entryId)) {
      update(equipStageItem(progress, entryId))
      setNotice('已取下，装扮收回盒子里啦。')
    } else {
      update(toggleEquipItem(progress, entryId))
      setNotice('已取下装扮。')
    }
  }

  const equippedDetails = [
    {
      id: '__protagonist__',
      name: protagonist.name,
      srcs: [protagonist.asset, GENERIC_BITMAPS.avatar],
      meta: '形象',
      removable: false,
    },
    ...(['skinId', 'borderId', 'badgeId'] as const)
      .filter((key) => Boolean(key === 'skinId' ? activeSkinId : appearance[key]))
      .map((key) => {
        const rawId = appearance[key]!
        const legacyFallback = itemThumbnailChain(legacyIdOfAppearance(rawId)).srcs
        const previewSrc = key === 'skinId' ? skinPreview(rawId) : undefined
        return {
          id: rawId,
          name: appearanceItemName(rawId),
          srcs: [...new Set([previewSrc, ...legacyFallback].filter((s): s is string => Boolean(s)))],
          meta: key === 'skinId' ? '皮肤' : key === 'borderId' ? '边框' : '徽章',
          removable: true,
        }
      }),
    ...equippedItems.slice(0, 5).map((id) => {
      const item = SHOP_ITEMS.find((entry) => entry.id === id)
      const slot = slotForItem(id)
      return {
        id,
        name: item?.name ?? (id.startsWith('frame-') ? '合成边框' : id.startsWith('egg-') ? '合成彩蛋' : id),
        srcs: itemThumbnailChain(id).srcs,
        meta: item ? shopKindLabel(item.kind) : slot ? `${STAGE_SLOT_LABEL[slot]}槽` : '合成装扮',
        removable: true,
      }
    }),
  ]

  const today = useToday(learnerTimezone())
  const buy = (item: (typeof SHOP_ITEMS)[number]) => {
    try {
      const pointsBefore = progress.points
      const next = purchaseItem(progress, item.id)
      const spent = pointsBefore - next.points
      recordPoints([{ type: 'purchase', amount: next.points - pointsBefore, referenceId: `purchase:${item.id}` }])
      update(next)
      setNotice(`已收入你的装扮盒：${item.name}，点「装备」就能上台。`)
      fireStageReaction('purchase', { itemName: item.name, relatedItemId: item.id })
      void syncOrEnqueueWithOutcome(
        {
          path: `/items/${item.id}/purchase`,
          body: {},
          idempotencyKey: `purchase:${item.id}:${today}`,
        },
        {
          discardOnReject: true,
          onSent: (response) => {
            if ((response as { alreadyOwned?: boolean } | undefined)?.alreadyOwned) {
              setNotice(`「${item.name}」已经在你的装扮盒里啦，不重复扣积分。`)
            }
          },
          onSynced: () => requestProgressResync(),
        },
      )
        .then(({ result, error }) => {
          if (result === 'sent') {
            kickAssetTaskPolling()
            return
          }
          if (result === 'queued') {
            markProgressPendingLocal()
            setNotice(`已收入你的装扮盒：${item.name}（购买已保存本机，联网后同步）。`)
            return
          }
          const latest = progressRef.current
          update({
            ...latest,
            points: latest.points + spent,
            inventory: latest.inventory.filter((id) => normalizeCatalogItemId(id) !== item.id),
          })
          recordPoints([{ type: 'purchase', amount: spent, referenceId: `purchase-refund:${item.id}` }])
          const reason = error instanceof Error && error.message ? error.message : '购买未通过'
          setNotice(`「${item.name}」${reason}。积分已退回，可以稍后再试。`)
        })
        .catch(() => markProgressPendingLocal())

      if (world && slotForItem(item.id)) {
        const kindLabel = shopKindLabel(item.kind)
        void ensureShopItemAsset(world, item.id, `${item.name}(${kindLabel})，绘本风舞台道具`).catch(() => undefined)
      }
    } catch (error) {
      showNotice(error, '暂时无法购买')
    }
  }

  const retryAssets = async () => {
    if (!world) return
    const result = await retryFailedAssets(world).catch(() => null)
    if (result) setNotice(result.retried > 0 ? '已重新提交素材生成，完成后展示台自动换新。' : '暂时没有可重试的素材。')
  }

  const generatedAssetIdFor = (itemId: string) =>
    latestEquipmentTask(serverTasks, itemId)?.id ??
    assets.find((asset) => asset.kind === 'shop-stage-item' && asset.variant === itemId)?.id ??
    ''

  const doEquip = (item: (typeof SHOP_ITEMS)[number]) => {
    const slot = slotForItem(item.id)!
    update(equipStageItem(progress, item.id))
    setNotice(`已装备到${STAGE_SLOT_LABEL[slot]}槽，展示台马上换新。`)
    fireStageReaction('equip', { itemName: item.name, relatedItemId: item.id })
    if (isServerManagedItemId(item.id)) {
      void equipItemOnServer(item.id, generatedAssetIdFor(item.id))
        .then((result) => {
          if (result === 'queued') markProgressPendingLocal()
        })
        .catch(() => markProgressPendingLocal())
    }
  }

  const doUnequip = (item: (typeof SHOP_ITEMS)[number]) => {
    update(equipStageItem(progress, item.id))
    setNotice('已取下，装扮收回盒子里啦。')
    if (isServerManagedItemId(item.id)) {
      void unequipItemOnServer(item.id)
        .then((result) => {
          if (result === 'queued') markProgressPendingLocal()
        })
        .catch(() => markProgressPendingLocal())
    }
  }

  function toggleEquip(item: (typeof SHOP_ITEMS)[number]) {
    try {
      const appearanceSlot = appearanceSlotOf(item.id)
      if (appearanceSlot) {
        const appearanceProgress = migrateLegacyAppearance(progress)
        const current = appearanceOf(appearanceProgress)
        const equippedNow =
          appearanceSlot === 'skin'
            ? skinForCharacter(current, protagonist.id, protagonist.approvedVersion) === normalizeAppearanceId(item.id)
            : appearanceSlot === 'border'
              ? current.borderId === normalizeAppearanceId(item.id)
              : current.badgeId === normalizeAppearanceId(item.id)
        if (equippedNow) {
          update(unequipAppearance(appearanceProgress, appearanceSlot))
          setNotice('已取下，装扮收回盒子里啦。')
        } else {
          update(
            equipAppearance(
              appearanceProgress,
              item.id,
              appearanceSlot === 'skin'
                ? { characterId: protagonist.id, characterVersion: protagonist.approvedVersion }
                : undefined,
            ),
          )
          setNotice(
            appearanceSlot === 'skin'
              ? `已换上${item.name}。专属形象准备好后会显示在展示台。`
              : appearanceSlot === 'border'
                ? `已装备${item.name}，展示台换上了新相框。`
                : `已装备${item.name}，展示台已显示新徽章。`,
          )
          fireStageReaction('equip', { itemName: item.name, relatedItemId: item.id })
        }
        if (isServerManagedItemId(item.id)) {
          const call = equippedNow
            ? unequipItemOnServer(item.id)
            : equipItemOnServer(
                item.id,
                '',
                {},
                appearanceSlot === 'skin'
                  ? { characterId: protagonist.id, characterVersion: protagonist.approvedVersion }
                  : undefined,
              )
          void call
            .then((result) => {
              if (result === 'queued') markProgressPendingLocal()
              else if (!equippedNow && appearanceSlot === 'skin') kickAssetTaskPolling()
            })
            .catch(() => markProgressPendingLocal())
        }
        return
      }
      const wasEquipped = getEquippedItems(progress).some((id) => normalizeCatalogItemId(id) === item.id)
      const slot = slotForItem(item.id)
      if (slot) {
        if (wasEquipped) {
          doUnequip(item)
          return
        }
        const occupantId = equippedInSlot(progress, slot).find((id) => normalizeCatalogItemId(id) !== item.id)
        if (occupantId) {
          setReplaceAsk({ item, occupantId })
          return
        }
        doEquip(item)
      } else {
        update(toggleEquipItem(progress, item.id))
        setNotice(wasEquipped ? '已取下，海报恢复默认边框。' : '已装备，会同步在今天的海报中体现。')
      }
    } catch (error) {
      showNotice(error, '暂时无法装备')
    }
  }

  const retryGeneration = (item: (typeof SHOP_ITEMS)[number]) => {
    const task =
      item.kind === 'skin'
        ? protagonist.id
          ? latestSkinTask(serverTasks, item.id, {
              characterId: protagonist.id,
              generationVersion: protagonist.approvedVersion,
            })
          : undefined
        : latestEquipmentTask(serverTasks, item.id)
    if (task && equipmentTaskStatus(task) === 'failed') {
      void retryServerAssetTask(task.id)
        .then(() => setNotice('已重新提交素材生成，完成后展示台自动换新。'))
        .catch(() => setNotice('重试没有成功，请再试一次。'))
      return
    }
    void retryAssets()
  }

  const redeem = async (gift: (typeof TEACHER_GIFTS)[number]) => {
    if (redeemingId) return
    if (progress.points < gift.price) {
      setNotice('积分不足，继续练琴攒积分吧。')
      return
    }
    setRedeemingId(gift.id)
    try {
      const result = await redeemGift(currentSessionUsername() ?? '', gift.id)
      if (currentSessionUsername() !== username || getSessionRevision() !== sessionRevision) return
      update({ ...progressRef.current, points: result.points })
      setMyGifts((current) => [
        { ...result.redemption, giftId: gift.id, at: result.redemption.at ?? new Date().toISOString(), status: 'pending' },
        ...current,
      ])
      setNotice(`已兑换「${gift.name}」，等老师线下发给你哦。`)
    } catch {
      if (currentSessionUsername() === username && getSessionRevision() === sessionRevision) {
        setNotice('兑换没有成功，请再试一次。')
      }
    } finally {
      if (currentSessionUsername() === username && getSessionRevision() === sessionRevision) setRedeemingId(null)
    }
  }

  const redeemFamily = async (gift: FamilyGift) => {
    if (redeemingId || !familyLoaded) return
    if (progress.points < gift.price) {
      setNotice('积分不足，继续练琴攒积分吧。')
      return
    }
    setRedeemingId(gift.id)
    try {
      const result = await redeemFamilyGift(gift)
      if (currentSessionUsername() !== username || getSessionRevision() !== sessionRevision) return
      update({ ...progressRef.current, points: result.points })
      setFamilyRedemptions((current) => [result.redemption, ...current])
      setNotice(`已兑换「${gift.name}」，请交给家人确认使用。`)
    } catch (error) {
      if (currentSessionUsername() === username && getSessionRevision() === sessionRevision) {
        showNotice(error, '家庭奖券兑换失败，请稍后重试。')
      }
    } finally {
      if (currentSessionUsername() === username && getSessionRevision() === sessionRevision) setRedeemingId(null)
    }
  }

  const visibleItems =
    shopTab.kind === null || shopTab.kind === 'gifts' || shopTab.kind === 'family-gifts'
      ? SHOP_ITEMS
      : SHOP_ITEMS.filter((item) => item.kind === shopTab.kind)

  const ownedOutfitsCount = SHOP_ITEMS.filter((item) =>
    progress.inventory.some((id) => normalizeCatalogItemId(id) === item.id),
  ).length
  const affordableOutfitsCount = SHOP_ITEMS.filter(
    (item) =>
      !progress.inventory.some((id) => normalizeCatalogItemId(id) === item.id) && progress.points >= item.price,
  ).length

  const legProgress = chestReady ? 7 : progress.expeditionStep % 7
  const nextChest = (Math.floor(progress.expeditionStep / 7) + 1) * 7

  const runShopExpedition = async () => {
    if (expeditionBusy) return
    try {
      const milestone = pendingExpeditionTreasure(progress)
      const next = milestone !== null ? claimExpeditionTreasure(progress) : exploreExpedition(progress)
      const action: AdventureAction =
        milestone !== null ? { action: 'claim_milestone', milestone, reward: 45 } : { action: 'advance', cost: 20 }
      const successMsg =
        milestone !== null
          ? copy('宝箱已开启：获得 45 积分和星光彩蛋。', 'Chest opened: earned 45 points and a star egg.')
          : copy('消耗 20 积分，探险前进一格。', 'Spent 20 points to advance one step.')
      setExpeditionBusy(true)
      try {
        const result = await mutateAdventureState(action)
        if (currentSessionUsername() !== username || getSessionRevision() !== sessionRevision) return
        const current = progressRef.current
        const local = {
          ...current,
          points: current.points + next.points - progress.points,
          ...(action.action === 'advance'
            ? { expeditionStep: next.expeditionStep }
            : { claimedTreasures: [...new Set([...current.claimedTreasures, action.milestone])] }),
          inventory: [...new Set([...current.inventory, ...next.inventory])],
        }
        update(result.state ? mergeAdventureState(current, result.state) : local)
        if (result.result === 'queued') markProgressPendingLocal()
        if (result.state) requestProgressResync()
        setNotice(
          result.state ? successMsg : copy('已离线保存，联网后同步。', 'Saved offline. Changes will sync when connected.'),
        )
      } catch (error) {
        if (currentSessionUsername() === username && getSessionRevision() === sessionRevision) {
          showNotice(error, copy('探险同步失败，请稍后重试。', 'Expedition sync failed. Please retry later.'))
        }
      } finally {
        setExpeditionBusy(false)
      }
    } catch (error) {
      showNotice(error, copy('暂时无法探险', 'Unable to explore right now'))
    }
  }

  const allExpanded =
    openSections.dailyChest &&
    openSections.outfits &&
    openSections.expedition &&
    openSections.teacherGifts &&
    openSections.familyGifts

  const showOutfitsAccordion = shopTab.kind !== 'gifts' && shopTab.kind !== 'family-gifts'
  const showTeacherGiftsAccordion = shopTab.kind === null || shopTab.kind === 'gifts'
  const showFamilyGiftsAccordion = shopTab.kind === null || shopTab.kind === 'family-gifts'
  const pendingFamilyCount = familyRedemptions.filter(
    (entry) => entry.status === 'pending' && !cancelledRedemptions.includes(entry.id),
  ).length

  return (
    <main className="view-shop page sub-page shp-v6 shp-v7 shp-v8">
      {/* Page Header: Points & Rewards + Quick Actions */}
      <div className="shp-topbar shp-v8-topbar">
        {onBack && (
          <button className="back" onClick={onBack}>
            <ArrowLeft size={18} />
            {copy('返回', 'Back')}
          </button>
        )}
        <header className="shp-head shp-v8-head">
          <div className="shp-v8-head-row">
            <div className="shp-v8-head-brand">
              <span className="shp-v7-store-icon" aria-hidden="true">
                <svg viewBox="0 0 32 32" width="28" height="28" fill="none" focusable="false">
                  <rect x="5" y="13" width="22" height="14" rx="4" fill="#EA2B2B" />
                  <rect x="5" y="11.5" width="22" height="13.5" rx="4" fill="#FF4B4B" />
                  <rect x="3.5" y="8" width="25" height="5.5" rx="2.75" fill="#FF6B6B" />
                  <rect x="14" y="8" width="4" height="17" rx="1" fill="#FFC800" />
                  <path
                    d="M16 8c-3 0-5.5-1.8-5.3-3.6.2-1.5 2.7-1.5 5.3 1.4 2.6-2.9 5.1-2.9 5.3-1.4.2 1.8-2.3 3.6-5.3 3.6Z"
                    fill="#FFC800"
                  />
                </svg>
              </span>
              <h1>{copy('积分与奖励', 'Points & Rewards')}</h1>
            </div>
            <span className="shp-points-pill shp-v8-points-pill" aria-label={`我的积分 ${progress.points}`}>
              <span className="shp-v7-star" aria-hidden="true">★</span>
              <b>{progress.points}</b>
            </span>
          </div>
          <p className="shp-v8-subtitle">
            {copy(
              `装扮你的专属舞台、合成稀有道具、兑换老师与家庭奖励 · 当前阵营：${activeFactionMeta.name}`,
              `Customize your stage, craft rare items, and redeem rewards · Faction: ${activeFactionMeta.nameEn}`,
            )}
          </p>
        </header>

        <div className="shp-v7-topbar-right shp-v8-quick-actions">
          <button
            type="button"
            className={`c-v6-btn shp-v8-quick-btn${stageBgOpen ? ' is-sky' : ''}`}
            aria-expanded={stageBgOpen}
            onClick={() => setStageBgOpen((open) => !open)}
          >
            <Palette size={15} aria-hidden="true" />
            {copy('舞台背景切换', 'Stage Background')}
          </button>
          <button type="button" className="c-v6-btn shp-v8-quick-btn" onClick={() => navigateTo('craft')}>
            <WandSparkles size={15} aria-hidden="true" />
            {copy('道具合成工坊', 'Craft Workshop')}
          </button>
          <button
            type="button"
            className="shp-points-ledger-toggle c-v6-btn shp-v8-quick-btn"
            aria-expanded={ledgerOpen}
            onClick={() => setLedgerOpen((open) => !open)}
          >
            <ScrollText size={15} aria-hidden="true" />
            {copy('积分明细', 'Point ledger')}
            <ChevronRight size={14} aria-hidden="true" />
          </button>
        </div>
      </div>

      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}

      {ledgerOpen && (
        <section className="shp-v6-ledger-drawer" aria-label={copy('积分流水抽屉', 'Point ledger drawer')}>
          {ledgerStatus === 'loading' && (
            <p role="status">{copy('正在读取云端积分流水…', 'Loading cloud point ledger…')}</p>
          )}
          {ledgerStatus === 'error' && (
            <p role="alert">
              {copy('云端积分流水读取失败，请收起后重试。', 'Unable to load the point ledger. Close and reopen to retry.')}
            </p>
          )}
          {ledgerStatus === 'cached' && (
            <p role="status">{copy('离线缓存，可能不是最新流水。', 'Offline cache; entries may be out of date.')}</p>
          )}
          {(ledgerStatus === 'ready' || ledgerStatus === 'cached') &&
            (recentLedgerEntries.length === 0 ? (
              <p className="shp-ledger-empty">
                {copy('还没有积分流水，去打卡攒下第一笔吧。', 'No point entries yet. Practice and check in to earn points.')}
              </p>
            ) : (
              <ul className="shp-ledger" aria-label={copy('最近积分明细', 'Recent point entries')}>
                {recentLedgerEntries.map((entry) => (
                  <li key={`${entry.type}:${entry.referenceId}:${entry.createdAt}`} className="shp-ledger-row">
                    <span className="shp-ledger-type">
                      {english
                        ? (POINT_LEDGER_TYPE_LABEL_EN[entry.type] ?? entry.type)
                        : (POINT_LEDGER_TYPE_LABEL[entry.type] ?? entry.type)}
                    </span>
                    <b className={`shp-ledger-amount${entry.amount > 0 ? ' is-plus' : ''}`}>
                      {entry.amount > 0 ? `+${entry.amount}` : entry.amount}
                    </b>
                    <time className="shp-ledger-date" dateTime={entry.createdAt}>
                      {Number.isFinite(Date.parse(entry.createdAt))
                        ? new Intl.DateTimeFormat(english ? 'en' : 'zh-CN', { timeZone: learnerTimezone() }).format(
                            new Date(entry.createdAt),
                          )
                        : entry.createdAt.slice(0, 10)}
                    </time>
                  </li>
                ))}
              </ul>
            ))}
        </section>
      )}

      {replaceAsk &&
        (() => {
          const slot = slotForItem(replaceAsk.item.id)!
          const occupantName =
            SHOP_ITEMS.find((entry) => entry.id === replaceAsk.occupantId)?.name ??
            (replaceAsk.occupantId.startsWith('frame-')
              ? '合成边框'
              : replaceAsk.occupantId.startsWith('egg-')
                ? '合成彩蛋'
                : replaceAsk.occupantId)
          const confirm = () => {
            const item = replaceAsk.item
            setReplaceAsk(null)
            doEquip(item)
          }
          return (
            <AppDialog label="替换装备确认" alert overlayClassName="sd-confirm-backdrop" onClose={dismissReplaceAsk}>
              <div className="sd-confirm" onClick={(event) => event.stopPropagation()}>
                <p>
                  「{replaceAsk.item.name}」会替换{STAGE_SLOT_LABEL[slot]}槽的「{occupantName}」，要换上吗？
                </p>
                <div className="sd-confirm-actions">
                  <button type="button" onClick={confirm}>
                    换上
                  </button>
                  <button type="button" className="ghost" onClick={dismissReplaceAsk}>
                    先不换
                  </button>
                </div>
              </div>
            </AppDialog>
          )
        })()}

      {/* L1 Hero Centerpiece: Stage Showcase + Stage Background Switcher + Equipped Slots + Points Card */}
      <section className="shp-hero shp-v8-stage-hub" aria-label="我的专属展示台与积分">
        <div className="shp-stage-card">
          <div className="shp-stage-tools" role="group" aria-label="展示台操作">
            <button
              type="button"
              className="shp-stage-tool"
              aria-label="更换形象"
              title="更换形象"
              onClick={() => navigateTo('characters')}
            >
              <UserRound size={17} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`shp-stage-tool${stageBgOpen ? ' is-active' : ''}`}
              aria-label={stageBgOpen ? '收起舞台背景' : '切换舞台背景'}
              title={stageBgOpen ? '收起舞台背景' : '切换舞台背景'}
              aria-pressed={stageBgOpen}
              onClick={() => setStageBgOpen((open) => !open)}
            >
              <Palette size={17} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`shp-stage-tool${stageEditing ? ' is-active' : ''}`}
              aria-label={stageEditing ? '完成摆放编辑' : '编辑摆放'}
              title={stageEditing ? '完成摆放编辑' : '编辑摆放'}
              aria-pressed={stageEditing}
              onClick={() => setStageEditing((open) => !open)}
            >
              <Move size={17} aria-hidden="true" />
            </button>
            {(appearance.skinId || appearance.borderId || appearance.badgeId) && (
              <button
                type="button"
                className="shp-stage-tool"
                aria-label="恢复默认形象"
                title="恢复默认形象"
                onClick={() => {
                  update(resetAppearance(progress))
                  setNotice('已恢复默认形象，装扮收回盒子里啦。')
                  if (appearance.skinId) {
                    void unequipItemOnServer(legacyIdOfAppearance(appearance.skinId)).catch(() =>
                      markProgressPendingLocal(),
                    )
                  }
                  if (appearance.borderId) {
                    void unequipItemOnServer(legacyIdOfAppearance(appearance.borderId)).catch(() =>
                      markProgressPendingLocal(),
                    )
                  }
                  if (appearance.badgeId) {
                    void unequipItemOnServer(legacyIdOfAppearance(appearance.badgeId)).catch(() =>
                      markProgressPendingLocal(),
                    )
                  }
                }}
              >
                <RotateCcw size={17} aria-hidden="true" />
              </button>
            )}
          </div>
          <StageScene progress={progress} withDecorations reaction={stageReaction} editing={stageEditing} onPlacementGeometry={handlePlacementGeometry} visibleHeightTarget={0.78} />
        </div>

        <div className="shp-equipped-card">
          <h3 className="shp-card-title">{copy('已装备', 'Equipped')}</h3>
          <ul className="shp-equipped-list">
            {equippedDetails.map((entry) => (
              <li key={entry.id} className="shp-equipped-item shp-v8-equipped-item">
                <span className="shp-equipped-thumb">
                  <BitmapImage srcs={entry.srcs} alt="" aria-hidden="true" />
                </span>
                <span className="shp-equipped-meta">{entry.meta}</span>
                <b className="shp-equipped-name">{entry.name}</b>
                {entry.removable && (
                  <button
                    type="button"
                    className="shp-v8-quick-unequip"
                    aria-label={`卸下${entry.name}`}
                    onClick={() => quickUnequipById(entry.id)}
                  >
                    {copy('卸下', 'Off')}
                  </button>
                )}
              </li>
            ))}
          </ul>
          {equippedItems.length === 0 && !activeSkinId && !appearance.borderId && !appearance.badgeId && (
            <p className="shp-equipped-empty">道具格还空着，去下面挑一件喜欢的装备上吧。</p>
          )}
        </div>

        <div className="shp-points-card" aria-label={`我的积分 ${progress.points}`}>
          <div className="shp-points-head">
            <h3 className="shp-card-title">{copy('我的积分', 'My Points')}</h3>
          </div>
          <p className="shp-points-num">
            <span className="shp-points-coin" aria-hidden="true">
              <Coins size={30} />
            </span>
            <b>{progress.points}</b> {copy('分', 'pts')}
          </p>
          <p className="shp-points-enc">{copy('认真练琴打卡，兑换专属舞台与心愿好礼！', 'Practice daily to unlock outfits & gifts!')}</p>
        </div>
      </section>

      {/* Expandable Stage Background & Avatar Picker Drawer */}
      {stageBgOpen && (
        <section className="shp-v8-bg-drawer" aria-label={copy('舞台背景选择', 'Stage background picker')}>
          <div className="shp-v8-bg-drawer-head">
            <div>
              <h2>{copy('🎨 选择你的专属舞台背景', '🎨 Choose Your Stage Background')}</h2>
              <p>{copy('点击场景即可立即切换展示台背景，云端同步保存', 'Select any scene to switch your showcase backdrop immediately')}</p>
            </div>
            <button type="button" className="c-v6-btn" onClick={() => setStageBgOpen(false)}>
              {copy('完成', 'Done')}
            </button>
          </div>

          <div className="shp-v8-bg-grid">
            {availableBackgrounds.map((background) => {
              const active = background.id === stageBg.id
              return (
                <button
                  key={background.id}
                  type="button"
                  className={`shp-v8-bg-cell${active ? ' is-selected' : ''}`}
                  aria-label={`选择舞台背景${background.name}`}
                  aria-pressed={active}
                  onClick={() => chooseStageBg(background.id, background.name)}
                >
                  <img src={background.asset} alt="" aria-hidden="true" />
                  <span className="shp-v8-bg-name">
                    {active && <Check size={14} aria-hidden="true" />}
                    {background.name}
                  </span>
                </button>
              )
            })}
          </div>

          {username === 'ken' && (
            <div className="shp-v8-ken-avatars" aria-label="主角换装列表">
              <h3>专属主角造型快速切换</h3>
              <div className="shp-v8-ken-avatar-grid">
                {AVATARS.map((avatar) => {
                  const usable = canUseAvatar(progress, avatar.id)
                  const selected = currentAvatar.id === avatar.id
                  const display = customCharName(`avatar:${avatar.id}`, avatar.name)
                  if (usable) {
                    return (
                      <button
                        key={avatar.id}
                        type="button"
                        className={`shp-v8-avatar-cell${selected ? ' is-selected' : ''}`}
                        aria-label={`选择${display}`}
                        onClick={() => chooseAvatar(avatar.id, display)}
                      >
                        <img src={resolvePrivateAssetUrl(avatar.asset, username)} alt="" aria-hidden="true" />
                        <span>{display}</span>
                      </button>
                    )
                  }
                  return (
                    <div key={avatar.id} className="shp-v8-avatar-cell is-locked">
                      <img src={resolvePrivateAssetUrl(avatar.asset, username)} alt="" aria-hidden="true" />
                      <span>{display}</span>
                      <small>{avatar.unlock === 'shop' ? `${avatar.price} 积分` : '合成工坊解锁'}</small>
                      {avatar.unlock === 'shop' && (
                        <button
                          type="button"
                          className="c-v6-btn"
                          aria-label={`购买${avatar.name}`}
                          onClick={() => buyAvatar(avatar.id, avatar.name)}
                        >
                          购买
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}
        </section>
      )}

      {/* Category Filter Pills */}
      <div className="shp-v8-filter-row">
        <nav className="shp-tabs" aria-label="商品分类">
          {SHOP_TABS.map((tab) => {
            const active = shopTab.label === tab.label
            return (
              <button
                key={tab.label}
                type="button"
                className={`shp-tab${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => selectShopCategory(tab)}
              >
                <tab.Icon size={17} aria-hidden="true" />
                {english ? tab.labelEn : tab.label}
              </button>
            )
          })}
        </nav>
      </div>

      {/* Rewards & Redemption Catalog Heading + Global Expand/Collapse Control */}
      <div className="shp-v8-catalog-head">
        <span className="shp-v8-catalog-title">
          <LayoutGrid size={16} aria-hidden="true" />
          {copy('奖励与兑换目录', 'Rewards & Redemption Catalog')}
        </span>
        {shopTab.kind === null && (
          <button
            type="button"
            className="c-v6-btn shp-v8-fold-all-btn"
            onClick={() =>
              setOpenSections({
                dailyChest: !allExpanded,
                outfits: !allExpanded,
                expedition: !allExpanded,
                teacherGifts: !allExpanded,
                familyGifts: !allExpanded,
              })
            }
          >
            {allExpanded ? copy('收起全部分区', 'Collapse All') : copy('展开全部分区', 'Expand All')}
          </button>
        )}
      </div>

      {/* Collapsible Duolingo Reward Accordions */}
      <div className="shp-v8-accordions">
        {/* Accordion 0: Daily Chest & Today's Rewards (collapsed by default to preserve compact 375px layout) */}
        {shopTab.kind === null && (
          <div className={`v8-fold-card shp-v8-accordion${openSections.dailyChest ? ' is-open' : ''}`}>
            <button
              type="button"
              className="v8-fold-header"
              aria-expanded={openSections.dailyChest}
              onClick={() => toggleSection('dailyChest')}
            >
              <span className="v8-fold-title">
                <span className="v8-fold-emoji" aria-hidden="true">🎁</span>
                <div>
                  <b>{copy('每日宝箱与今日奖励', "Daily Chest & Today's Rewards")}</b>
                  <small>
                    {copy(
                      '完成今日练习目标即可开启惊喜宝箱，获取积分、水彩彩蛋与精灵战卡',
                      "Hit today's practice goal to open your daily chest for points, eggs & spirit cards",
                    )}
                  </small>
                </div>
              </span>
              <span className="v8-fold-meta">
                <span className="v8-fold-pill is-gold">{copy('今日宝箱', 'Daily Chest')}</span>
                {openSections.dailyChest ? (
                  <ChevronDown size={20} aria-hidden="true" />
                ) : (
                  <ChevronRight size={20} aria-hidden="true" />
                )}
              </span>
            </button>

            {openSections.dailyChest && (
              <div className="v8-fold-body">
                {FEATURE_FLAGS['chest-opening-v2'] ? (
                  <ChestEntryCard
                    onGoPractice={() => navigateTo('practice')}
                    onClaimed={() => {
                      requestProgressResync()
                      fireStageReaction('daily-chest')
                    }}
                  />
                ) : (
                  <div className="shp-v8-craft-card">
                    <div className="shp-v8-craft-copy">
                      <h3>{copy('🎁 前往练习室开启今日宝箱', "🎁 Open Today's Chest in Practice Studio")}</h3>
                      <p>{copy('完成今日计时练琴打卡即可领取每日宝箱奖励。', 'Finish your practice timer check-in to claim your daily chest.')}</p>
                    </div>
                    <button type="button" className="c-v6-btn is-sky" onClick={() => navigateTo('practice')}>
                      {copy('去练习室领宝箱 →', 'Go to Practice →')}
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Accordion 1: Stage Outfits & Cosmetics */}
        {showOutfitsAccordion && (
          <div className={`v8-fold-card shp-v8-accordion${openSections.outfits ? ' is-open' : ''}`}>
            <button
              type="button"
              className="v8-fold-header"
              aria-expanded={openSections.outfits}
              onClick={() => toggleSection('outfits')}
            >
              <span className="v8-fold-title">
                <span className="v8-fold-emoji" aria-hidden="true">🎭</span>
                <div>
                  <b>{copy('舞台外观与装扮兑换', 'Stage Outfits & Cosmetics')}</b>
                  <small>
                    {copy(
                      '角色整套皮肤 · 展示台边框 · 音符徽章 · 海报边框 · 探险装备',
                      'Character skins, stage frames, note badges, poster frames & gear',
                    )}
                  </small>
                </div>
              </span>
              <span className="v8-fold-meta">
                <span className="v8-fold-pill is-green">
                  {copy(
                    `已拥有 ${ownedOutfitsCount}/${SHOP_ITEMS.length} · 可兑 ${affordableOutfitsCount}`,
                    `Owned ${ownedOutfitsCount}/${SHOP_ITEMS.length} · Affordable ${affordableOutfitsCount}`,
                  )}
                </span>
                {openSections.outfits ? <ChevronDown size={20} aria-hidden="true" /> : <ChevronRight size={20} aria-hidden="true" />}
              </span>
            </button>

            {openSections.outfits && (
              <div className="v8-fold-body">
                <section className="shp-grid" aria-label={`${shopTab.label}商品`}>
                  {visibleItems.map((item, index) => {
                    const owned = progress.inventory.some((id) => normalizeCatalogItemId(id) === item.id)
                    const appearanceSlot = appearanceSlotOf(item.id)
                    const currentAppearance = appearanceOf(migrateLegacyAppearance(progress))
                    const equippedNow =
                      appearanceSlot === 'skin'
                        ? skinForCharacter(currentAppearance, protagonist.id, protagonist.approvedVersion) ===
                          normalizeAppearanceId(item.id)
                        : appearanceSlot === 'border'
                          ? currentAppearance.borderId === normalizeAppearanceId(item.id)
                          : appearanceSlot === 'badge'
                            ? currentAppearance.badgeId === normalizeAppearanceId(item.id)
                            : equippedItems.includes(item.id)
                    const kindLabel = shopKindLabel(item.kind)
                    const assetRecord = assets.find((asset) => asset.kind === 'shop-stage-item' && asset.variant === item.id)
                    const serverTask =
                      item.kind === 'skin'
                        ? protagonist.id
                          ? latestSkinTask(serverTasks, item.id, {
                              characterId: protagonist.id,
                              generationVersion: protagonist.approvedVersion,
                            })
                          : undefined
                        : latestEquipmentTask(serverTasks, item.id)
                    const serverStatus =
                      item.kind === 'skin'
                        ? skinTaskStatus(serverTask, serverTasks)
                        : serverTask
                          ? equipmentTaskStatus(serverTask)
                          : undefined
                    const taskVisible = item.kind === 'skin' && Boolean(serverTask)
                    const equipmentVisible = owned && slotForItem(item.id) !== null
                    const pending =
                      (taskVisible || equipmentVisible) &&
                      (serverStatus
                        ? serverStatus === 'queued' || serverStatus === 'generating'
                        : isAssetPending(assets, 'shop-stage-item', item.id))
                    const failed =
                      (taskVisible || equipmentVisible) &&
                      (serverStatus ? serverStatus === 'failed' : assetRecord?.status === 'failed')
                    const failReason =
                      (serverStatus === 'failed' ? serverTask?.errorMessage : undefined) ?? assetRecord?.errorMessage
                    const affordable = progress.points >= item.price
                    const preview = item.kind === 'skin' ? skinPreview(item.id) : null
                    const staticThumb =
                      (SHOP_ASSETS as Record<string, { src: string; alt: string }>)[item.id] ??
                      itemThumbnail(item.id)
                    const fallbackChain = [...new Set([staticThumb.src, ...itemThumbnailChain(item.id).srcs])]

                    return (
                      <article key={item.id} className={`shp-card shp-tint-${index % 6}${equippedNow ? ' is-equipped' : ''}`}>
                        <div className="shp-card-media">
                          {preview ? (
                            <BitmapImage
                              srcs={[...new Set([preview, ...fallbackChain])]}
                              alt={`${protagonist.name}的${item.name}完整造型`}
                            />
                          ) : item.kind === 'skin' ? (
                            <div
                              className="shp-skin-pending"
                              role="img"
                              aria-label={`${protagonist.name}的${item.name}整套皮肤素材待生成`}
                            >
                              <Sparkles size={28} aria-hidden="true" />
                              <strong>整套皮肤</strong>
                              <small>专属素材生成后显示</small>
                            </div>
                          ) : (
                            <BitmapImage srcs={fallbackChain} alt={staticThumb.alt} />
                          )}
                        </div>
                        <div className="shp-card-content">
                          <div className="shp-card-meta">
                            <span className="shp-kind">{kindLabel}</span>
                            {(owned || failed || pending) && (
                              <span
                                className={`shp-status${
                                  failed ? ' is-failed' : pending ? ' is-pending' : equippedNow ? ' is-equipped' : ''
                                }`}
                              >
                                {failed ? '生成失败' : pending ? '生成中' : equippedNow ? '装备中' : '✓ 已拥有'}
                              </span>
                            )}
                          </div>
                          <h3 className="shp-card-name">{item.name}</h3>
                          <p className="shp-card-price">
                            <Coins size={14} aria-hidden="true" />
                            <b>{item.price}</b> 积分
                          </p>
                          <small className="shp-card-stock">库存：充足</small>
                          <small className="shp-card-slot">{slotHintForItem(item.id)}</small>
                          {pending && <small className="shp-card-hint">正在为你生成展示素材…</small>}
                          {failed && (
                            <small className="shp-card-hint is-failed">
                              {assetFailCopy(failReason)}{' '}
                              <button type="button" className="text-button" onClick={() => retryGeneration(item)}>
                                重试
                              </button>
                            </small>
                          )}
                          {owned ? (
                            <button
                              type="button"
                              className={`shp-equip${equippedNow ? ' is-on' : ''}`}
                              onClick={() => toggleEquip(item)}
                            >
                              {equippedNow ? '取下' : '装备'}
                            </button>
                          ) : (
                            <button
                              type="button"
                              className={`shp-buy${affordable ? '' : ' is-short'}`}
                              aria-label={`${item.price} 积分`}
                              onClick={() => buy(item)}
                            >
                              <ShoppingCart size={15} aria-hidden="true" />
                              {affordable ? '立即兑换' : '积分不足'}
                            </button>
                          )}
                        </div>
                      </article>
                    )
                  })}
                </section>
              </div>
            )}
          </div>
        )}

        {/* Accordion 2: 20-Point Expedition Treasure Hunt & Item Crafting Workshop */}
        {shopTab.kind === null && (
          <div className={`v8-fold-card shp-v8-accordion${openSections.expedition ? ' is-open' : ''}`}>
            <button
              type="button"
              className="v8-fold-header"
              aria-expanded={openSections.expedition}
              onClick={() => toggleSection('expedition')}
            >
              <span className="v8-fold-title">
                <span className="v8-fold-emoji" aria-hidden="true">🧭</span>
                <div>
                  <b>{copy('积分探险寻宝与道具合成', 'Expedition Treasure Hunt & Crafting')}</b>
                  <small>
                    {copy(
                      '花 20 积分向前探索奇遇，每 7 格开启星光彩蛋宝箱，或集齐材料合成稀有装扮',
                      'Spend 20 pts to advance toward milestone chests or craft rare frames & companions',
                    )}
                  </small>
                </div>
              </span>
              <span className="v8-fold-meta">
                <span className={`v8-fold-pill${chestReady ? ' is-gold' : ' is-purple'}`}>
                  {chestReady
                    ? copy(`🎁 第 ${pendingTreasure} 站宝箱可开`, `🎁 Station ${pendingTreasure} Chest!`)
                    : copy(`本段 ${legProgress}/7 格`, `${legProgress}/7 Steps`)}
                </span>
                {openSections.expedition ? <ChevronDown size={20} aria-hidden="true" /> : <ChevronRight size={20} aria-hidden="true" />}
              </span>
            </button>

            {openSections.expedition && (
              <div className="v8-fold-body">
                <div className="shp-v8-expedition-split">
                  <section
                    className="shp-v6-purple-banner shp-v8-expedition-box"
                    aria-label={copy('探险寻宝与积分流水', 'Expedition treasure & point ledger')}
                  >
                    <div className="shp-v6-banner-copy">
                      <h2 className="shp-v6-banner-title">
                        <Compass size={18} aria-hidden="true" />
                        {chestReady
                          ? copy(`第 ${pendingTreasure} 站探险宝箱已就绪`, `Station ${pendingTreasure} treasure chest ready`)
                          : copy('20 积分探险寻宝', '20-Point Expedition Hunt')}
                      </h2>
                      <p className="shp-v6-banner-sub">
                        {chestReady
                          ? copy('立即开启里程碑宝箱，领取 45 积分与水彩彩蛋！', 'Open the milestone chest to claim 45 points and an egg!')
                          : copy(
                              `本段已走 ${legProgress} / 7 格 · 再走 ${nextChest - progress.expeditionStep} 格遇见惊喜宝箱（可靠打卡也会免费前进 1 格）`,
                              `${legProgress} / 7 spaces · ${nextChest - progress.expeditionStep} more to the next chest`,
                            )}
                      </p>
                      <div className="shp-v8-route-dots" aria-hidden="true">
                        {Array.from({ length: 7 }, (_, idx) => (
                          <span
                            key={idx}
                            className={`shp-v8-route-dot${idx < legProgress ? ' is-lit' : idx === legProgress && !chestReady ? ' is-current' : ''}`}
                          >
                            {idx === 6 ? '🎁' : idx < legProgress ? '✓' : idx + 1}
                          </span>
                        ))}
                      </div>
                    </div>
                    <div className="shp-v6-banner-actions">
                      <button
                        type="button"
                        className="shp-v6-banner-btn"
                        disabled={expeditionBusy}
                        onClick={() => void runShopExpedition()}
                      >
                        {chestReady ? <Gift size={16} aria-hidden="true" /> : <Compass size={16} aria-hidden="true" />}
                        {chestReady ? copy('开启探险宝箱', 'Open chest') : copy('20 积分探险寻宝', 'Explore (20 pts)')}
                      </button>
                    </div>
                  </section>

                  <div className="shp-v8-craft-card">
                    <div className="shp-v8-craft-copy">
                      <h3>
                        <WandSparkles size={18} aria-hidden="true" />
                        {copy('道具合成工坊', 'Item Craft Workshop')}
                      </h3>
                      <p>
                        {copy(
                          '集齐练习与宝箱掉落的琴弦、拨片与星尘材料，亲手合成稀有展示边框与金色惊喜彩蛋！',
                          'Combine strings, picks, and stardust from chests to craft rare stage frames and golden eggs!',
                        )}
                      </p>
                    </div>
                    <button type="button" className="c-v6-btn is-sky" onClick={() => navigateTo('craft')}>
                      <WandSparkles size={16} aria-hidden="true" />
                      {copy('进入道具合成工坊 →', 'Open Craft Workshop →')}
                    </button>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {/* Accordion 3: Teacher Gifts Wishlist */}
        {showTeacherGiftsAccordion && (
          <div className={`v8-fold-card shp-v8-accordion${openSections.teacherGifts || shopTab.kind === 'gifts' ? ' is-open' : ''}`}>
            <button
              type="button"
              className="v8-fold-header"
              aria-expanded={openSections.teacherGifts || shopTab.kind === 'gifts'}
              onClick={() => toggleSection('teacherGifts')}
            >
              <span className="v8-fold-title">
                <span className="v8-fold-emoji" aria-hidden="true">🎁</span>
                <div>
                  <b>{copy('老师小礼物心愿单', 'Teacher Gift Wishlist')}</b>
                  <small>{copy('用练琴攒下的积分兑换实物小礼物，找老师线下领取', 'Redeem physical gifts from your guitar teacher')}</small>
                </div>
              </span>
              <span className="v8-fold-meta">
                <span className="v8-fold-pill is-gold">
                  {copy(
                    `${TEACHER_GIFTS.length} 款好礼 · 可兑 ${TEACHER_GIFTS.filter((g) => progress.points >= g.price).length} 款`,
                    `${TEACHER_GIFTS.length} Gifts · ${TEACHER_GIFTS.filter((g) => progress.points >= g.price).length} Affordable`,
                  )}
                </span>
                {openSections.teacherGifts || shopTab.kind === 'gifts' ? (
                  <ChevronDown size={20} aria-hidden="true" />
                ) : (
                  <ChevronRight size={20} aria-hidden="true" />
                )}
              </span>
            </button>

            {(openSections.teacherGifts || shopTab.kind === 'gifts') && (
              <div className="v8-fold-body">
                <section className="shp-gifts" aria-labelledby="shp-gifts-title">
                  <header className="shp-gifts-head">
                    <span className="shp-gifts-icon" aria-hidden="true">
                      <Gift size={26} />
                    </span>
                    <div>
                      <h2 id="shp-gifts-title">老师实物礼品兑换</h2>
                      <p>用音乐的热爱，兑换一份特别的礼物，找老师线下领取。</p>
                    </div>
                  </header>
                  <div className="shp-gift-strip">
                    {TEACHER_GIFTS.map((gift) => {
                      const redeemed = myGifts.filter((entry) => entry.giftId === gift.id)
                      const affordable = progress.points >= gift.price
                      return (
                        <article key={gift.id} className="shp-gift-card">
                          <span className="shp-gift-media">
                            <img src={gift.asset} alt={`${gift.name}礼品`} />
                          </span>
                          <div className="shp-card-content">
                            <h3 className="shp-card-name">{gift.name}</h3>
                            <small className="shp-gift-desc">{gift.description}</small>
                            <p className="shp-card-price">
                              <Coins size={14} aria-hidden="true" />
                              <b>{gift.price}</b> 积分
                            </p>
                            <button
                              type="button"
                              className={`shp-buy shp-gift-buy${affordable ? '' : ' is-short'}`}
                              aria-label={`${gift.price} 积分兑换`}
                              disabled={redeemingId !== null}
                              onClick={() => void redeem(gift)}
                            >
                              <Gift size={15} aria-hidden="true" />
                              {redeemingId === gift.id ? '兑换中…' : affordable ? '兑换' : '积分不足'}
                            </button>
                            {redeemed.length > 0 && (
                              <small className="shp-gift-status">
                                {redeemed
                                  .map((entry) =>
                                    entry.status === 'fulfilled' || entry.status === 'done'
                                      ? `✓ 已发放（${(entry.updatedAt ?? entry.doneAt)?.slice(0, 10)}）`
                                      : entry.status === 'approved'
                                        ? '· 已批准，待发放'
                                        : '· 待老师批准',
                                  )
                                  .join('　')}
                              </small>
                            )}
                          </div>
                        </article>
                      )
                    })}
                  </div>
                </section>
              </div>
            )}
          </div>
        )}

        {/* Accordion 4: Family Exclusive Reward Vouchers */}
        {showFamilyGiftsAccordion && (
          <div
            className={`v8-fold-card shp-v8-accordion${
              openSections.familyGifts || shopTab.kind === 'family-gifts' ? ' is-open' : ''
            }`}
          >
            <button
              type="button"
              className="v8-fold-header"
              aria-expanded={openSections.familyGifts || shopTab.kind === 'family-gifts'}
              onClick={() => toggleSection('familyGifts')}
            >
              <span className="v8-fold-title">
                <span className="v8-fold-emoji" aria-hidden="true">🏠</span>
                <div>
                  <b>{copy('家庭专属奖励券', 'Family Exclusive Reward Vouchers')}</b>
                  <small>{copy('兑换与家人约定的专属心愿，支持家长 PIN 码核销与自定义奖券', 'Redeem family reward vouchers with optional Parent PIN')}</small>
                </div>
              </span>
              <span className="v8-fold-meta">
                <span className="v8-fold-pill">
                  {familyLoaded
                    ? copy(
                        `${familyGifts.length} 张奖券${pendingFamilyCount > 0 ? ` · 待兑现 ${pendingFamilyCount}` : ''}`,
                        `${familyGifts.length} Vouchers`,
                      )
                    : copy('家庭心愿券', 'Family Vouchers')}
                </span>
                {openSections.familyGifts || shopTab.kind === 'family-gifts' ? (
                  <ChevronDown size={20} aria-hidden="true" />
                ) : (
                  <ChevronRight size={20} aria-hidden="true" />
                )}
              </span>
            </button>

            {(openSections.familyGifts || shopTab.kind === 'family-gifts') && (
              <div className="v8-fold-body">
                <section className="shp-gifts" aria-labelledby="shp-family-gifts-title">
                  <header className="shp-gifts-head">
                    <span className="shp-gifts-icon" aria-hidden="true">
                      <Gift size={26} />
                    </span>
                    <div>
                      <h2 id="shp-family-gifts-title">家庭礼品兑换</h2>
                      <p>
                        兑换与家人约定的奖励，
                        <a
                          href="#settings"
                          onClick={(event) => {
                            if (onView) {
                              event.preventDefault()
                              onView('settings')
                            }
                          }}
                        >
                          到设置自定义奖券或确认兑现
                        </a>
                        。
                      </p>
                    </div>
                  </header>
                  {pinSet !== null && (
                    <form
                      className="shp-pin-form"
                      onSubmit={(event) => {
                        event.preventDefault()
                        void savePin()
                      }}
                    >
                      <h3>{copy('家长确认码（可选）', 'Parent PIN (optional)')}</h3>
                      <p>
                        {copy(
                          '用于确认家庭奖券兑现；输入仅用于本次请求，不保存到离线缓存。',
                          'Required to confirm family reward delivery. PIN input is never saved offline.',
                        )}
                      </p>
                      {pinSet && (
                        <label className="shp-pin-field">
                          {copy('当前确认码', 'Current PIN')}
                          <input
                            className="shp-pin-input"
                            type="password"
                            inputMode="numeric"
                            pattern="[0-9]{4}"
                            maxLength={4}
                            autoComplete="off"
                            required
                            value={currentPin}
                            onChange={(event) => setCurrentPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                          />
                        </label>
                      )}
                      <label className="shp-pin-field">
                        {copy('新的 4 位确认码', 'New 4-digit PIN')}
                        <input
                          className="shp-pin-input"
                          type="password"
                          inputMode="numeric"
                          pattern="[0-9]{4}"
                          maxLength={4}
                          autoComplete="new-password"
                          required
                          value={pin}
                          onChange={(event) => setPin(event.target.value.replace(/\D/g, '').slice(0, 4))}
                        />
                      </label>
                      <button
                        className="shp-pin-submit"
                        type="submit"
                        disabled={pinBusy || pin.length !== 4 || Boolean(pinSet && currentPin.length !== 4)}
                      >
                        {copy('保存确认码', 'Save PIN')}
                      </button>
                    </form>
                  )}
                  {familyError ? (
                    <p className="notice" role="status">
                      家庭奖券暂时无法连接云端。
                      <button
                        type="button"
                        className="text-button"
                        onClick={() => setFamilyRetry((current) => current + 1)}
                      >
                        重试
                      </button>
                    </p>
                  ) : !familyLoaded ? (
                    <p className="onboarding-hint" role="status">
                      正在读取家庭奖券…
                    </p>
                  ) : (
                    <div className="shp-gift-strip">
                      {familyGifts.map((gift) => {
                        const redeemed = familyRedemptions.filter(
                          (entry) => entry.giftId === gift.id && !cancelledRedemptions.includes(entry.id),
                        )
                        const affordable = progress.points >= gift.price
                        return (
                          <article key={gift.id} className="shp-gift-card">
                            <span className="shp-gift-media">
                              <img src={gift.asset} alt={`${gift.name}家庭奖券`} />
                            </span>
                            <div className="shp-card-content">
                              <h3 className="shp-card-name">{gift.name}</h3>
                              <small className="shp-gift-desc">{gift.description}</small>
                              <p className="shp-card-price">
                                <Coins size={14} aria-hidden="true" />
                                <b>{gift.price}</b> 积分
                              </p>
                              <button
                                type="button"
                                className={`shp-buy shp-gift-buy${affordable ? '' : ' is-short'}`}
                                aria-label={`${gift.price} 积分兑换家庭奖券 ${gift.name}`}
                                disabled={redeemingId !== null}
                                onClick={() => void redeemFamily(gift)}
                              >
                                <Gift size={15} aria-hidden="true" />
                                {redeemingId === gift.id ? '兑换中…' : affordable ? '兑换' : '积分不足'}
                              </button>
                              {redeemed.length > 0 && (
                                <small className="shp-gift-status">
                                  已兑换 {redeemed.length} 次 · 待兑现{' '}
                                  {redeemed.filter((entry) => entry.status === 'pending').length} 次
                                </small>
                              )}
                              {redeemed
                                .filter((entry) => entry.status === 'pending')
                                .map((entry) => (
                                  <button
                                    type="button"
                                    key={entry.id}
                                    disabled={redeemingId !== null}
                                    onClick={() => void cancelRedemption(entry)}
                                  >
                                    {copy('撤销兑换并退分', 'Cancel and refund')} ·{' '}
                                    {new Intl.DateTimeFormat(english ? 'en' : 'zh-CN', {
                                      timeZone: learnerTimezone(),
                                    }).format(new Date(entry.at))}
                                  </button>
                                ))}
                            </div>
                          </article>
                        )
                      })}
                    </div>
                  )}
                </section>
              </div>
            )}
          </div>
        )}
      </div>
    </main>
  )
}
