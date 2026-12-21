import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import confetti from 'canvas-confetti'
import { FastForward, Flag, MessageCircle, ScrollText, Shield, Sparkles, Swords, Trophy, Volume2, VolumeX, X, Zap } from 'lucide-react'
import {
  sendSpiritBattleAction,
  type SpiritBattleActionInput,
  type SpiritBattleState,
  type SpiritCard,
} from '../../lib/api/spiritCards'
import { ApiError } from '../../lib/api/client'
import { requestProgressResync } from '../../lib/api/progressSync'
import { DEFAULT_CHARACTER_ASSETS } from '../../domain/encouragements'
import { GUITAR_FACTION_BY_ID, resolveSpiritGuitarFaction, type GuitarFactionId } from '../../domain/factions'
import { summarizeSpiritSkillChips } from '../../domain/spiritSkills'
import {
  playGuitarBattleSfx,
  readInitialBattleSfxMuted,
  writeBattleSfxMuted,
  type BattleSfxKind,
} from '../../lib/battleAudio'
import { SpiritCardDossierModal } from './SpiritCardDossierModal'
import {
  SpiritBattleVfxLayer,
  type BattleAimState,
  type BattleFloatingPopup,
  type BattleVfxEvent,
  type TurnBannerState,
} from './SpiritBattleVfxLayer'
import {
  GuitarFactionCrestSvg,
  Spirit3dPortraitVisual,
  SpiritCardFace,
  type SpiritCardFaceProps,
} from './SpiritCardFace'

export type ArenaBoardThemeId = 'wood_soundhole' | 'concert_hall' | 'neon_amp' | 'island_breeze'
const ARENA_THEME_STORAGE_KEY = 'tingxian-battle-board-theme'

export const ARENA_BOARD_THEMES: ReadonlyArray<{
  id: ArenaBoardThemeId
  icon: string
  label: string
  labelEn: string
}> = [
  { id: 'wood_soundhole', icon: '🪵', label: '原木琴台', labelEn: 'Acoustic Wood' },
  { id: 'concert_hall', icon: '🏛️', label: '星光琴厅', labelEn: 'Concert Hall' },
  { id: 'neon_amp', icon: '⚡', label: '摇滚音箱', labelEn: 'Neon Amp' },
  { id: 'island_breeze', icon: '🏝️', label: '海风琴岛', labelEn: 'Ukulele Island' },
]

function defaultThemeForFaction(faction: GuitarFactionId): ArenaBoardThemeId {
  if (faction === 'classical') return 'concert_hall'
  if (faction === 'electric' || faction === 'bass') return 'neon_amp'
  if (faction === 'ukulele') return 'island_breeze'
  return 'wood_soundhole'
}

function readInitialBoardTheme(faction: GuitarFactionId): ArenaBoardThemeId {
  if (typeof window !== 'undefined') {
    try {
      const saved = window.localStorage?.getItem(ARENA_THEME_STORAGE_KEY)
      if (saved === 'wood_soundhole' || saved === 'concert_hall' || saved === 'neon_amp' || saved === 'island_breeze') {
        return saved
      }
    } catch {
      // ignore
    }
  }
  return defaultThemeForFaction(faction)
}

type CardFxKind = 'hit' | 'heal' | 'attack' | 'summon' | 'shield' | 'freeze'
type FloatingDelta = BattleFloatingPopup
type SummonShowcase = {
  id: string
  card: SpiritCard
  effectSummary: string
}

type ScreenPoint = { x: number; y: number }

type PreActionAnchors = {
  aiHero: ScreenPoint
  playerHero: ScreenPoint
  heroPower: ScreenPoint
  handPoint: ScreenPoint | null
  attackerPoint: ScreenPoint | null
  targetPoint: ScreenPoint | null
  aiBoardPoints: Record<string, ScreenPoint>
  playerBoardPoints: Record<string, ScreenPoint>
  aiSlotPoints: ScreenPoint[]
  playerSlotPoints: ScreenPoint[]
}

function isJsdomEnv(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent ?? '')
}

function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  try {
    return window.matchMedia('(prefers-reduced-motion: reduce)').matches
  } catch {
    return false
  }
}

function escapeAttrValue(value: string): string {
  return value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')
}

function fallbackViewportPoint(rx: number, ry: number): ScreenPoint {
  const width = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280
  const height = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 820
  return { x: Math.round(width * rx), y: Math.round(height * ry) }
}

function fallbackBoardSlotPoint(side: 'enemy' | 'player', slotIdx: number, boardLimit = 4): ScreenPoint {
  const count = Math.max(1, boardLimit)
  const ratioX = 0.24 + ((Math.min(slotIdx, count - 1) + 0.5) / count) * 0.52
  const ratioY = side === 'enemy' ? 0.27 : 0.56
  return fallbackViewportPoint(ratioX, ratioY)
}

function measureAnchorCenter(selector: string): ScreenPoint | null {
  if (typeof document === 'undefined' || typeof document.querySelector !== 'function') return null
  try {
    const el = document.querySelector(selector)
    if (!el || typeof el.getBoundingClientRect !== 'function') return null
    const rect = el.getBoundingClientRect()
    if (!rect || (rect.width === 0 && rect.height === 0)) return null
    return {
      x: rect.left + rect.width / 2,
      y: rect.top + rect.height / 2,
    }
  } catch {
    return null
  }
}

function capturePreActionAnchors(snapshot: SpiritBattleState, action: SpiritBattleActionInput): PreActionAnchors {
  const aiHero = measureAnchorCenter('[data-vfx-anchor="ai-hero"]') ?? fallbackViewportPoint(0.2, 0.08)
  const playerHero = measureAnchorCenter('[data-vfx-anchor="player-hero"]') ?? fallbackViewportPoint(0.2, 0.72)
  const heroPower = measureAnchorCenter('[data-vfx-anchor="player-hero-power"]') ?? fallbackViewportPoint(0.76, 0.72)

  const aiSlotPoints: ScreenPoint[] = Array.from({ length: snapshot.boardLimit }, (_, idx) => {
    return measureAnchorCenter(`[data-vfx-anchor="enemy-slot-${idx}"]`) ?? fallbackBoardSlotPoint('enemy', idx, snapshot.boardLimit)
  })
  const playerSlotPoints: ScreenPoint[] = Array.from({ length: snapshot.boardLimit }, (_, idx) => {
    return measureAnchorCenter(`[data-vfx-anchor="player-slot-${idx}"]`) ?? fallbackBoardSlotPoint('player', idx, snapshot.boardLimit)
  })

  const aiBoardPoints: Record<string, ScreenPoint> = {}
  snapshot.aiBoard.forEach((m, idx) => {
    aiBoardPoints[m.instanceId] =
      measureAnchorCenter(`.tcg-arena-board-slot[data-vfx-id="${escapeAttrValue(m.instanceId)}"]`) ??
      aiSlotPoints[idx] ??
      fallbackBoardSlotPoint('enemy', idx, snapshot.boardLimit)
  })

  const playerBoardPoints: Record<string, ScreenPoint> = {}
  snapshot.playerBoard.forEach((m, idx) => {
    playerBoardPoints[m.instanceId] =
      measureAnchorCenter(`.tcg-arena-board-slot[data-vfx-id="${escapeAttrValue(m.instanceId)}"]`) ??
      playerSlotPoints[idx] ??
      fallbackBoardSlotPoint('player', idx, snapshot.boardLimit)
  })

  let handPoint: ScreenPoint | null = null
  if (action.type === 'play_card') {
    handPoint =
      measureAnchorCenter(`[data-vfx-hand="${action.handIndex}"]`) ??
      (action.instanceId ? measureAnchorCenter(`.tcg-arena-hand-slot[data-vfx-id="${escapeAttrValue(action.instanceId)}"]`) : null) ??
      fallbackViewportPoint(0.28 + Math.min(4, action.handIndex) * 0.11, 0.88)
  }

  let attackerPoint: ScreenPoint | null = null
  let targetPoint: ScreenPoint | null = null
  if (action.type === 'attack') {
    attackerPoint =
      playerBoardPoints[action.attackerInstanceId] ??
      measureAnchorCenter(`.tcg-arena-board-slot[data-vfx-id="${escapeAttrValue(action.attackerInstanceId)}"]`) ??
      playerHero
    targetPoint =
      action.targetId === 'hero'
        ? aiHero
        : aiBoardPoints[action.targetId] ??
          measureAnchorCenter(`.tcg-arena-board-slot[data-vfx-id="${escapeAttrValue(action.targetId)}"]`) ??
          aiHero
  }

  return {
    aiHero,
    playerHero,
    heroPower,
    handPoint,
    attackerPoint,
    targetPoint,
    aiBoardPoints,
    playerBoardPoints,
    aiSlotPoints,
    playerSlotPoints,
  }
}

function isMpCapsuleActive(): boolean {
  if (typeof document !== 'undefined') {
    if (document.documentElement?.dataset?.mpCapsule === 'true') return true
    if (document.querySelector?.('.app-shell[data-mp-capsule="true"], .app-shell.is-mp-mode')) return true
  }
  if (typeof window !== 'undefined') {
    try {
      const search = new URLSearchParams(window.location.search)
      if (search.get('mp') === '1') return true
      const hashQuery = window.location.hash.split('?')[1]
      if (hashQuery && new URLSearchParams(hashQuery).get('mp') === '1') return true
      if (/[?&]mp=1(?:&|$)/.test(window.location.href)) return true
      const win = window as unknown as { __wxjs_environment?: string }
      if (win.__wxjs_environment === 'miniprogram') return true
      if (/miniProgram|MicroMessenger.*miniProgram|xhsminiapp/i.test(window.navigator?.userAgent ?? '')) return true
    } catch {
      // ignore URL parsing issues
    }
  }
  return false
}

function ManaCrystalGem({ state }: { state: 'filled' | 'preview' | 'insufficient' | 'spent' | 'locked' }) {
  return (
    <span className={`tcg-arena-mana-crystal is-${state}`} aria-hidden="true">
      <svg viewBox="0 0 22 26" width="18" height="21" fill="none">
        <polygon points="11,1.5 20.5,7 20.5,19 11,24.5 1.5,19 1.5,7" className="tcg-mana-gem-outer" strokeWidth="1.7" />
        <polygon points="11,3.8 18,7.8 11,12.5 4,7.8" className="tcg-mana-gem-top" />
        <polygon points="11,12.5 18,7.8 18,17.8 11,22" className="tcg-mana-gem-right" />
        <polygon points="4,7.8 11,12.5 11,22 4,17.8" className="tcg-mana-gem-left" />
      </svg>
    </span>
  )
}

function resolveMentorAvatar(opponentId: string, explicitUrl?: string | null): string {
  if (explicitUrl) return explicitUrl
  if (opponentId.includes('pangda')) return DEFAULT_CHARACTER_ASSETS.pangda
  if (opponentId.includes('momo')) return DEFAULT_CHARACTER_ASSETS.momo
  if (opponentId.includes('aju')) return './assets/generated/avatar-default-aju-20260918-transparent-1024.webp'
  return DEFAULT_CHARACTER_ASSETS.pangda
}

export type SpiritBattleArenaProps = {
  initialBattle: SpiritBattleState
  playerAvatarUrl?: string
  opponentAvatarUrl?: string | null
  playerBuffOptions?: SpiritCardFaceProps['buffOptions']
  onBattleUpdated?: (battle: SpiritBattleState) => void
  onPlayAgain?: () => void
  onGoPractice?: () => void
  onClose: () => void
}

export function SpiritBattleArena({
  initialBattle,
  playerAvatarUrl = DEFAULT_CHARACTER_ASSETS.pangda,
  opponentAvatarUrl,
  playerBuffOptions,
  onBattleUpdated,
  onPlayAgain,
  onGoPractice,
  onClose,
}: SpiritBattleArenaProps) {
  const { i18n } = useTranslation()
  const english = i18n.language.startsWith('en')
  const copy = (zh: string, en: string) => (english ? en : zh)

  const [battle, setBattle] = useState<SpiritBattleState>(initialBattle)
  const [boardTheme, setBoardTheme] = useState<ArenaBoardThemeId>(() =>
    readInitialBoardTheme(initialBattle.aiHero.faction ?? initialBattle.playerHero.faction),
  )
  const [selectedAttackerId, setSelectedAttackerId] = useState<string | null>(null)
  const [inspectedCard, setInspectedCard] = useState<SpiritCard | null>(null)
  const [busy, setBusy] = useState(false)
  const [pendingAction, setPendingAction] = useState<SpiritBattleActionInput['type'] | null>(null)
  const [actionHint, setActionHint] = useState('')
  const [logDrawerOpen, setLogDrawerOpen] = useState(false)
  const [confirmSurrender, setConfirmSurrender] = useState(false)
  const [sfxMuted, setSfxMuted] = useState<boolean>(readInitialBattleSfxMuted)
  const [previewManaCost, setPreviewManaCost] = useState<number | null>(null)
  const [stringsVibrating, setStringsVibrating] = useState(false)
  const [summonShowcase, setSummonShowcase] = useState<SummonShowcase | null>(null)
  const [mpCapsule] = useState<boolean>(isMpCapsuleActive)

  const [aiReplaySteps, setAiReplaySteps] = useState<string[]>([])
  const [aiReplayIndex, setAiReplayIndex] = useState(0)
  const replayTimerRef = useRef<number | null>(null)
  const pendingTurnBannerRef = useRef<{ turn: number; faction: GuitarFactionId } | null>(null)

  const [floatingDeltas, setFloatingDeltas] = useState<FloatingDelta[]>([])
  const [cardFxMap, setCardFxMap] = useState<Record<string, CardFxKind>>({})
  const [vfxEvents, setVfxEvents] = useState<BattleVfxEvent[]>([])
  const [aimState, setAimState] = useState<BattleAimState>(null)
  const [turnBanner, setTurnBanner] = useState<TurnBannerState>(null)
  const [arenaShake, setArenaShake] = useState<'light' | 'heavy' | null>(null)
  const [lungeMap, setLungeMap] = useState<Record<string, { x: number; y: number }>>({})
  const fxTimersRef = useRef<number[]>([])
  const rafIdsRef = useRef<number[]>([])
  const fxSeqRef = useRef(0)

  const scheduleFxTimeout = useCallback((fn: () => void, ms: number) => {
    const timer = window.setTimeout(fn, ms)
    fxTimersRef.current.push(timer)
    return timer
  }, [])

  const scheduleAfterFrame = useCallback(
    (fn: () => void) => {
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        try {
          const rafId = window.requestAnimationFrame(() => {
            fn()
          })
          rafIdsRef.current.push(rafId)
          return
        } catch {
          // fallback to timeout
        }
      }
      scheduleFxTimeout(fn, 16)
    },
    [scheduleFxTimeout],
  )

  const emitVfxEvent = useCallback(
    (eventInput: Omit<BattleVfxEvent, 'id'>, durationMs = 860) => {
      fxSeqRef.current += 1
      const id = `vfx-${fxSeqRef.current}`
      const nextEvent: BattleVfxEvent = { id, ...eventInput }
      setVfxEvents((curr) => [...curr.slice(-17), nextEvent])
      scheduleFxTimeout(() => {
        setVfxEvents((curr) => curr.filter((item) => item.id !== id))
      }, durationMs)
    },
    [scheduleFxTimeout],
  )

  const triggerArenaShake = useCallback(
    (intensity: 'light' | 'heavy') => {
      if (isReducedMotionPreferred()) return
      setArenaShake((curr) => (curr === 'heavy' ? 'heavy' : intensity))
      scheduleFxTimeout(() => {
        setArenaShake(null)
      }, intensity === 'heavy' ? 400 : 300)
    },
    [scheduleFxTimeout],
  )

  const showTurnBanner = useCallback(
    (turn: number) => {
      fxSeqRef.current += 1
      const bannerId = `turn-banner-${fxSeqRef.current}`
      setTurnBanner({
        id: bannerId,
        turn,
        title: english ? `Your Turn · Turn ${turn}` : `你的回合 · 第 ${turn} 回合`,
        subtitle: english ? 'Mana Crystals Refilled' : '法力水晶已充能',
      })
      scheduleFxTimeout(() => {
        setTurnBanner((curr) => (curr?.id === bannerId ? null : curr))
      }, 850)
    },
    [english, scheduleFxTimeout],
  )

  const fireVictoryConfetti = useCallback(() => {
    if (typeof window === 'undefined' || isJsdomEnv() || isReducedMotionPreferred()) return
    if (typeof confetti !== 'function') return
    const palette = ['#FACC15', '#F59E0B', '#10B981', '#34D399', '#38BDF8', '#FFFBEB']
    try {
      void confetti({
        particleCount: 54,
        angle: 60,
        spread: 62,
        startVelocity: 44,
        origin: { x: 0.16, y: 0.62 },
        colors: palette,
        zIndex: 1600,
        disableForReducedMotion: true,
      })
      void confetti({
        particleCount: 54,
        angle: 120,
        spread: 62,
        startVelocity: 44,
        origin: { x: 0.84, y: 0.62 },
        colors: palette,
        zIndex: 1600,
        disableForReducedMotion: true,
      })
      scheduleFxTimeout(() => {
        try {
          void confetti({
            particleCount: 38,
            spread: 84,
            startVelocity: 34,
            origin: { x: 0.5, y: 0.36 },
            colors: palette,
            zIndex: 1600,
            disableForReducedMotion: true,
          })
        } catch {
          // ignore confetti runtime error
        }
      }, 220)
    } catch {
      // ignore confetti canvas error
    }
  }, [scheduleFxTimeout])

  const pulseGuitarStrings = useCallback(() => {
    setStringsVibrating(true)
    scheduleFxTimeout(() => setStringsVibrating(false), 680)
  }, [scheduleFxTimeout])

  const playSfx = useCallback(
    (kind: BattleSfxKind, faction?: GuitarFactionId) => {
      playGuitarBattleSfx(kind, sfxMuted, faction ?? battle.playerHero.faction)
    },
    [sfxMuted, battle.playerHero.faction],
  )

  const handleSelectTheme = (nextTheme: ArenaBoardThemeId) => {
    setBoardTheme(nextTheme)
    try {
      window.localStorage?.setItem(ARENA_THEME_STORAGE_KEY, nextTheme)
    } catch {
      // ignore
    }
    playGuitarBattleSfx('theme_switch', sfxMuted, battle.playerHero.faction)
    pulseGuitarStrings()
  }

  const toggleSfxMuted = () => {
    setSfxMuted((prev) => {
      const next = !prev
      writeBattleSfxMuted(next)
      if (!next) playGuitarBattleSfx('play_card', false, battle.playerHero.faction)
      return next
    })
  }

  const flushPendingTurnBanner = useCallback(() => {
    const pending = pendingTurnBannerRef.current
    if (!pending) return
    pendingTurnBannerRef.current = null
    showTurnBanner(pending.turn)
    playSfx('turn_start', pending.faction)
  }, [playSfx, showTurnBanner])

  const stopAiReplay = useCallback(() => {
    if (replayTimerRef.current !== null) {
      window.clearTimeout(replayTimerRef.current)
      replayTimerRef.current = null
    }
    pendingTurnBannerRef.current = null
    setAiReplaySteps([])
    setAiReplayIndex(0)
  }, [])

  const handleSkipAiReplay = useCallback(() => {
    if (replayTimerRef.current !== null) {
      window.clearTimeout(replayTimerRef.current)
      replayTimerRef.current = null
    }
    setAiReplaySteps([])
    setAiReplayIndex(0)
    flushPendingTurnBanner()
  }, [flushPendingTurnBanner])

  useEffect(() => {
    return () => {
      if (replayTimerRef.current !== null) {
        window.clearTimeout(replayTimerRef.current)
        replayTimerRef.current = null
      }
      for (const id of fxTimersRef.current) {
        window.clearTimeout(id)
      }
      fxTimersRef.current = []
      if (typeof window !== 'undefined' && typeof window.cancelAnimationFrame === 'function') {
        for (const rafId of rafIdsRef.current) {
          try {
            window.cancelAnimationFrame(rafId)
          } catch {
            // ignore
          }
        }
      }
      rafIdsRef.current = []
    }
  }, [])

  useEffect(() => {
    if (aiReplaySteps.length === 0) return
    const currentLine = aiReplaySteps[aiReplayIndex]
    if (currentLine) {
      pulseGuitarStrings()
      if (/休止/.test(currentLine)) playSfx('freeze', battle.aiHero.faction)
      else if (/护盾/.test(currentLine)) playSfx('shield', battle.aiHero.faction)
      else if (/攻击|伤害|交锋|直伤|推弦/.test(currentLine)) playSfx('attack', battle.aiHero.faction)
      else if (/恢复|治疗|护甲/.test(currentLine)) playSfx('heal', battle.aiHero.faction)
      else if (/英雄技能/.test(currentLine)) playSfx('hero_power', battle.aiHero.faction)
      else if (/召唤/.test(currentLine)) playSfx('play_card', battle.aiHero.faction)
    }
    replayTimerRef.current = window.setTimeout(() => {
      if (aiReplayIndex + 1 < aiReplaySteps.length) {
        setAiReplayIndex((i) => i + 1)
      } else {
        setAiReplaySteps([])
        setAiReplayIndex(0)
        flushPendingTurnBanner()
      }
    }, 900)
    return () => {
      if (replayTimerRef.current !== null) {
        window.clearTimeout(replayTimerRef.current)
        replayTimerRef.current = null
      }
    }
  }, [aiReplaySteps, aiReplayIndex, playSfx, battle.aiHero.faction, pulseGuitarStrings, flushPendingTurnBanner])

  const prevBattleIdRef = useRef<string>(initialBattle.id)

  useEffect(() => {
    setBattle(initialBattle)
    if (prevBattleIdRef.current !== initialBattle.id) {
      prevBattleIdRef.current = initialBattle.id
      setSelectedAttackerId(null)
      setInspectedCard(null)
      setActionHint('')
      setPreviewManaCost(null)
      setSummonShowcase(null)
      setVfxEvents([])
      setAimState(null)
      setTurnBanner(null)
      setArenaShake(null)
      setLungeMap({})
      stopAiReplay()
    }
  }, [initialBattle, stopAiReplay])

  useEffect(() => {
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (inspectedCard) setInspectedCard(null)
        else if (selectedAttackerId) {
          setSelectedAttackerId(null)
          setActionHint('')
        } else if (logDrawerOpen) setLogDrawerOpen(false)
        else if (battle.status !== 'ongoing') onClose()
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => {
      document.body.style.overflow = previousOverflow
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [inspectedCard, selectedAttackerId, logDrawerOpen, battle.status, onClose])

  const { playerHero, aiHero } = battle
  const isFinished = battle.status !== 'ongoing'
  const isPlayerTurn = !isFinished && battle.activeSide === 'player' && !busy
  const enemyTaunts = battle.aiBoard.filter((minion) => minion.hasTaunt && minion.health > 0)
  const selectedAttacker = battle.playerBoard.find((m) => m.instanceId === selectedAttackerId && m.canAttack) ?? null

  useEffect(() => {
    if (!selectedAttackerId || isFinished || !isPlayerTurn) {
      setAimState(null)
    }
  }, [selectedAttackerId, isFinished, isPlayerTurn])

  const updateAimToTarget = useCallback(
    (targetSelector: string) => {
      if (!isPlayerTurn || !selectedAttacker) {
        setAimState(null)
        return
      }
      const from = measureAnchorCenter(`.tcg-arena-board-slot[data-vfx-id="${escapeAttrValue(selectedAttacker.instanceId)}"]`)
      const to = measureAnchorCenter(targetSelector)
      if (!from || !to) return
      setAimState({
        fromX: from.x,
        fromY: from.y,
        toX: to.x,
        toY: to.y,
        faction: resolveSpiritGuitarFaction(selectedAttacker.card.id, selectedAttacker.card.faction),
      })
    },
    [isPlayerTurn, selectedAttacker],
  )

  const canPlayAnyHandCard =
    battle.playerBoard.length < battle.boardLimit &&
    battle.playerHand.some((card) => card.cost <= playerHero.mana)
  const canUseHeroPower = !playerHero.heroPowerUsed && playerHero.mana >= playerHero.heroPowerCost
  const hasReadyAttackers = battle.playerBoard.some((m) => m.canAttack && m.attack > 0)
  const hasMoreMoves = canPlayAnyHandCard || canUseHeroPower || hasReadyAttackers

  const oppAvatar = resolveMentorAvatar(battle.opponentId, opponentAvatarUrl)
  const playerFactionMeta = GUITAR_FACTION_BY_ID[playerHero.faction]
  const aiFactionMeta = GUITAR_FACTION_BY_ID[aiHero.faction]

  const triggerBattleTransitions = useCallback(
    (
      prev: SpiritBattleState,
      next: SpiritBattleState,
      action: SpiritBattleActionInput,
      playedHandCard?: SpiritCard,
      preAnchors?: PreActionAnchors,
    ) => {
      pulseGuitarStrings()
      setAimState(null)
      const anchors = preAnchors ?? capturePreActionAnchors(prev, action)
      const nextDeltas: FloatingDelta[] = []
      const nextFx: Record<string, CardFxKind> = {}
      const pushPopup = (targetKey: string, text: string, tone: FloatingDelta['tone'], pt: ScreenPoint) => {
        fxSeqRef.current += 1
        nextDeltas.push({ id: `fx-${fxSeqRef.current}`, targetKey, text, tone, x: pt.x, y: pt.y })
      }

      const aiHeroDelta = next.aiHero.hp - prev.aiHero.hp
      if (aiHeroDelta !== 0) {
        pushPopup(
          'ai-hero',
          aiHeroDelta > 0 ? `+${aiHeroDelta}` : `${aiHeroDelta}`,
          aiHeroDelta < 0 ? 'damage' : 'heal',
          anchors.aiHero,
        )
        nextFx['ai-hero'] = aiHeroDelta < 0 ? 'hit' : 'heal'
      }

      const playerHeroDelta = next.playerHero.hp - prev.playerHero.hp
      if (playerHeroDelta !== 0) {
        pushPopup(
          'player-hero',
          playerHeroDelta > 0 ? `+${playerHeroDelta}` : `${playerHeroDelta}`,
          playerHeroDelta < 0 ? 'damage' : 'heal',
          anchors.playerHero,
        )
        nextFx['player-hero'] = playerHeroDelta < 0 ? 'hit' : 'heal'
      }

      let gainedShield = false
      let inflictedFreeze = false
      let anyKo = false

      const prevAiMap = new Map(prev.aiBoard.map((m, idx) => [m.instanceId, { m, idx }]))
      const nextAiIds = new Set(next.aiBoard.map((m) => m.instanceId))
      const newlySummonedAi: Array<{ minion: SpiritBattleState['aiBoard'][number]; slotIdx: number }> = []
      const newlyDamagedAi: Array<{ id: string; dmg: number; pt: ScreenPoint }> = []

      next.aiBoard.forEach((m, slotIdx) => {
        const before = prevAiMap.get(m.instanceId)
        const mFaction = resolveSpiritGuitarFaction(m.card.id, m.card.faction)
        const pt = anchors.aiBoardPoints[m.instanceId] ?? anchors.aiSlotPoints[slotIdx] ?? fallbackBoardSlotPoint('enemy', slotIdx, next.boardLimit)
        if (!before) {
          nextFx[m.instanceId] = 'summon'
          newlySummonedAi.push({ minion: m, slotIdx })
        } else {
          const atkDelta = m.attack - before.m.attack
          const maxHpDelta = m.maxHealth - before.m.maxHealth
          if (atkDelta > 0 && maxHpDelta > 0) {
            pushPopup(
              m.instanceId,
              english ? `+${atkDelta} ATK / +${maxHpDelta} HP` : `+${atkDelta} 攻 / +${maxHpDelta} 血`,
              'buff',
              pt,
            )
          } else if (atkDelta > 0) {
            pushPopup(m.instanceId, english ? `+${atkDelta} ATK` : `+${atkDelta} 攻`, 'buff', pt)
          } else if (maxHpDelta > 0) {
            pushPopup(m.instanceId, english ? `+${maxHpDelta} HP` : `+${maxHpDelta} 血`, 'buff', pt)
          }
          if (m.health !== before.m.health) {
            const d = m.health - before.m.health
            if (d < 0 || maxHpDelta <= 0) {
              pushPopup(m.instanceId, d > 0 ? `+${d}` : `${d}`, d < 0 ? 'damage' : 'heal', pt)
            }
            nextFx[m.instanceId] = d < 0 ? 'hit' : 'heal'
            if (d > 0) {
              emitVfxEvent({ kind: 'heal_burst', faction: mFaction, fromX: pt.x, fromY: pt.y, toX: pt.x, toY: pt.y, magnitude: d }, 860)
            } else {
              newlyDamagedAi.push({ id: m.instanceId, dmg: Math.abs(d), pt })
            }
          }
          if (m.isFrozen && !before.m.isFrozen) {
            inflictedFreeze = true
            pushPopup(m.instanceId, '❄️休止', 'freeze', pt)
            nextFx[m.instanceId] = 'freeze'
            emitVfxEvent({ kind: 'freeze_snap', faction: mFaction, fromX: pt.x, fromY: pt.y, toX: pt.x, toY: pt.y }, 820)
          }
          if (m.hasShield && !before.m.hasShield) {
            emitVfxEvent({ kind: 'shield_dome', faction: mFaction, fromX: pt.x, fromY: pt.y, toX: pt.x, toY: pt.y }, 820)
          } else if (!m.hasShield && before.m.hasShield) {
            pushPopup(m.instanceId, '🔰破盾', 'shield', pt)
            nextFx[m.instanceId] = 'shield'
            emitVfxEvent({ kind: 'shield_dome', faction: mFaction, fromX: pt.x, fromY: pt.y, toX: pt.x, toY: pt.y }, 800)
          }
        }
      })
      for (const [id, { m, idx }] of prevAiMap) {
        if (!nextAiIds.has(id)) {
          anyKo = true
          const pt = anchors.aiBoardPoints[id] ?? anchors.aiSlotPoints[idx] ?? fallbackBoardSlotPoint('enemy', idx, prev.boardLimit)
          pushPopup(`enemy-slot-${idx}`, `-${Math.max(1, m.health)}`, 'damage', pt)
          const mFaction = resolveSpiritGuitarFaction(m.card.id, m.card.faction)
          emitVfxEvent({ kind: 'ko_shatter', faction: mFaction, fromX: pt.x, fromY: pt.y, toX: pt.x, toY: pt.y, magnitude: m.health }, 880)
          newlyDamagedAi.push({ id, dmg: Math.max(1, m.health), pt })
        }
      }

      const prevPlayerMap = new Map(prev.playerBoard.map((m, idx) => [m.instanceId, { m, idx }]))
      const nextPlayerIds = new Set(next.playerBoard.map((m) => m.instanceId))
      const newlySummonedPlayer: Array<{ minion: SpiritBattleState['playerBoard'][number]; slotIdx: number }> = []
      const buffedPlayerIds: Array<{ id: string; pt: ScreenPoint }> = []
      const damagedPlayerDuringTurn: Array<{ id: string; dmg: number; pt: ScreenPoint }> = []

      next.playerBoard.forEach((m, slotIdx) => {
        const before = prevPlayerMap.get(m.instanceId)
        const mFaction = resolveSpiritGuitarFaction(m.card.id, m.card.faction)
        const pt = anchors.playerBoardPoints[m.instanceId] ?? anchors.playerSlotPoints[slotIdx] ?? fallbackBoardSlotPoint('player', slotIdx, next.boardLimit)
        if (!before) {
          nextFx[m.instanceId] = 'summon'
          newlySummonedPlayer.push({ minion: m, slotIdx })
          if (m.hasShield) gainedShield = true
        } else {
          const atkDelta = m.attack - before.m.attack
          const maxHpDelta = m.maxHealth - before.m.maxHealth
          const wasBuffed =
            atkDelta > 0 ||
            maxHpDelta > 0 ||
            m.health > before.m.health ||
            (m.hasTaunt && !before.m.hasTaunt) ||
            (m.hasShield && !before.m.hasShield)
          if (wasBuffed) {
            buffedPlayerIds.push({ id: m.instanceId, pt })
          }
          if (atkDelta > 0 && maxHpDelta > 0) {
            pushPopup(
              m.instanceId,
              english ? `+${atkDelta} ATK / +${maxHpDelta} HP` : `+${atkDelta} 攻 / +${maxHpDelta} 血`,
              'buff',
              pt,
            )
            nextFx[m.instanceId] = 'heal'
          } else if (atkDelta > 0) {
            pushPopup(m.instanceId, english ? `+${atkDelta} ATK` : `+${atkDelta} 攻`, 'buff', pt)
            nextFx[m.instanceId] = 'heal'
          } else if (maxHpDelta > 0) {
            pushPopup(m.instanceId, english ? `+${maxHpDelta} HP` : `+${maxHpDelta} 血`, 'buff', pt)
            nextFx[m.instanceId] = 'heal'
          }
          if (m.health !== before.m.health) {
            const d = m.health - before.m.health
            if (d < 0 || maxHpDelta <= 0) {
              pushPopup(m.instanceId, d > 0 ? `+${d}` : `${d}`, d < 0 ? 'damage' : 'heal', pt)
            }
            nextFx[m.instanceId] = d < 0 ? 'hit' : 'heal'
            if (d > 0) {
              emitVfxEvent({ kind: 'heal_burst', faction: mFaction, fromX: pt.x, fromY: pt.y, toX: pt.x, toY: pt.y, magnitude: d }, 860)
            } else {
              damagedPlayerDuringTurn.push({ id: m.instanceId, dmg: Math.abs(d), pt })
            }
          }
          if (m.hasShield && !before.m.hasShield) {
            gainedShield = true
            pushPopup(m.instanceId, '🔰护盾', 'shield', pt)
            nextFx[m.instanceId] = 'shield'
            emitVfxEvent({ kind: 'shield_dome', faction: mFaction, fromX: pt.x, fromY: pt.y, toX: pt.x, toY: pt.y }, 820)
          } else if (!m.hasShield && before.m.hasShield) {
            pushPopup(m.instanceId, '🔰抵挡', 'shield', pt)
            nextFx[m.instanceId] = 'shield'
            emitVfxEvent({ kind: 'shield_dome', faction: mFaction, fromX: pt.x, fromY: pt.y, toX: pt.x, toY: pt.y }, 800)
          }
          if (m.isFrozen && !before.m.isFrozen) {
            inflictedFreeze = true
            pushPopup(m.instanceId, '❄️休止', 'freeze', pt)
            nextFx[m.instanceId] = 'freeze'
            emitVfxEvent({ kind: 'freeze_snap', faction: mFaction, fromX: pt.x, fromY: pt.y, toX: pt.x, toY: pt.y }, 820)
          }
        }
      })
      for (const [id, { m, idx }] of prevPlayerMap) {
        if (!nextPlayerIds.has(id)) {
          anyKo = true
          const pt = anchors.playerBoardPoints[id] ?? anchors.playerSlotPoints[idx] ?? fallbackBoardSlotPoint('player', idx, prev.boardLimit)
          pushPopup(`player-slot-${idx}`, `-${Math.max(1, m.health)}`, 'damage', pt)
          const mFaction = resolveSpiritGuitarFaction(m.card.id, m.card.faction)
          emitVfxEvent({ kind: 'ko_shatter', faction: mFaction, fromX: pt.x, fromY: pt.y, toX: pt.x, toY: pt.y, magnitude: m.health }, 880)
          damagedPlayerDuringTurn.push({ id, dmg: Math.max(1, m.health), pt })
        }
      }

      if (playerHeroDelta > 0) {
        emitVfxEvent(
          {
            kind: 'heal_burst',
            faction: next.playerHero.faction,
            fromX: anchors.playerHero.x,
            fromY: anchors.playerHero.y,
            toX: anchors.playerHero.x,
            toY: anchors.playerHero.y,
            magnitude: playerHeroDelta,
          },
          860,
        )
      }
      if (aiHeroDelta > 0) {
        emitVfxEvent(
          {
            kind: 'heal_burst',
            faction: next.aiHero.faction,
            fromX: anchors.aiHero.x,
            fromY: anchors.aiHero.y,
            toX: anchors.aiHero.x,
            toY: anchors.aiHero.y,
            magnitude: aiHeroDelta,
          },
          860,
        )
      }

      if (action.type === 'attack' && nextPlayerIds.has(action.attackerInstanceId) && !nextFx[action.attackerInstanceId]) {
        nextFx[action.attackerInstanceId] = 'attack'
      }

      // Action-specific AAA VFX choreography
      const playedFaction = playedHandCard
        ? resolveSpiritGuitarFaction(playedHandCard.id, playedHandCard.faction)
        : next.playerHero.faction

      if (action.type === 'play_card') {
        const fromPt = anchors.handPoint ?? anchors.playerHero
        if (newlySummonedPlayer.length > 0) {
          scheduleAfterFrame(() => {
            newlySummonedPlayer.forEach(({ minion, slotIdx }, idx) => {
              const landedIdx = Math.max(0, next.playerBoard.findIndex((m) => m.instanceId === minion.instanceId))
              const resolvedSlotIdx = landedIdx >= 0 ? landedIdx : slotIdx
              const toPt =
                measureAnchorCenter(`[data-vfx-anchor="player-slot-${resolvedSlotIdx}"]`) ??
                anchors.playerSlotPoints[resolvedSlotIdx] ??
                fallbackBoardSlotPoint('player', resolvedSlotIdx, next.boardLimit)
              const mFaction = resolveSpiritGuitarFaction(
                idx === 0 && playedHandCard ? playedHandCard.id : minion.card.id,
                idx === 0 && playedHandCard ? playedHandCard.faction : minion.card.faction,
              )
              const rarity = idx === 0 && playedHandCard ? playedHandCard.rarity : minion.card.rarity
              emitVfxEvent(
                {
                  kind: 'summon_drop',
                  faction: mFaction,
                  rarity,
                  fromX: fromPt.x,
                  fromY: fromPt.y,
                  toX: toPt.x,
                  toY: toPt.y,
                },
                940,
              )
              if (minion.hasShield) {
                emitVfxEvent(
                  { kind: 'shield_dome', faction: mFaction, fromX: toPt.x, fromY: toPt.y, toX: toPt.x, toY: toPt.y },
                  820,
                )
              }
              if (idx === 0 && aiHeroDelta < 0) {
                const dmg = Math.abs(aiHeroDelta)
                emitVfxEvent(
                  {
                    kind: 'attack_strike',
                    faction: mFaction,
                    fromX: toPt.x,
                    fromY: toPt.y,
                    toX: anchors.aiHero.x,
                    toY: anchors.aiHero.y,
                    magnitude: dmg,
                    curveDir: 1,
                  },
                  760,
                )
                triggerArenaShake(dmg >= 4 ? 'heavy' : 'light')
              }
              if (idx === 0 && newlyDamagedAi.length > 0) {
                newlyDamagedAi.forEach((hit, hitIdx) => {
                  emitVfxEvent(
                    {
                      kind: 'attack_strike',
                      faction: mFaction,
                      fromX: toPt.x,
                      fromY: toPt.y,
                      toX: hit.pt.x,
                      toY: hit.pt.y,
                      magnitude: hit.dmg,
                      curveDir: hitIdx % 2 === 0 ? 1 : -1,
                    },
                    760,
                  )
                })
                triggerArenaShake(anyKo || newlyDamagedAi.some((h) => h.dmg >= 4) ? 'heavy' : 'light')
              }
            })
          })
        } else {
          const fallbackTo =
            measureAnchorCenter('[data-vfx-anchor="player-slot-0"]') ??
            anchors.playerSlotPoints[0] ??
            fallbackBoardSlotPoint('player', 0, next.boardLimit)
          emitVfxEvent(
            {
              kind: 'summon_drop',
              faction: playedFaction,
              rarity: playedHandCard?.rarity,
              fromX: fromPt.x,
              fromY: fromPt.y,
              toX: fallbackTo.x,
              toY: fallbackTo.y,
            },
            900,
          )
        }
      } else if (action.type === 'attack') {
        const fromPt = anchors.attackerPoint ?? anchors.playerHero
        const toPt = anchors.targetPoint ?? anchors.aiHero
        const prevAttacker = prevPlayerMap.get(action.attackerInstanceId)?.m
        const attackerFaction = prevAttacker
          ? resolveSpiritGuitarFaction(prevAttacker.card.id, prevAttacker.card.faction)
          : next.playerHero.faction

        const dx = toPt.x - fromPt.x
        const dy = toPt.y - fromPt.y
        const dist = Math.hypot(dx, dy) || 1
        const lungeDist = Math.min(42, Math.max(18, dist * 0.24))
        const lungeX = Math.max(-42, Math.min(42, Math.round((dx / dist) * lungeDist)))
        const lungeY = Math.max(-42, Math.min(42, Math.round((dy / dist) * lungeDist)))

        if (nextPlayerIds.has(action.attackerInstanceId)) {
          const attackerId = action.attackerInstanceId
          setLungeMap((curr) => ({ ...curr, [attackerId]: { x: lungeX, y: lungeY } }))
          scheduleFxTimeout(() => {
            setLungeMap((curr) => {
              if (!curr[attackerId]) return curr
              const copyMap = { ...curr }
              delete copyMap[attackerId]
              return copyMap
            })
          }, 480)
        }

        const prevTarget = action.targetId === 'hero' ? null : prevAiMap.get(action.targetId)?.m ?? null
        const nextTarget = action.targetId === 'hero' ? null : next.aiBoard.find((m) => m.instanceId === action.targetId) ?? null
        const strikeDamage =
          action.targetId === 'hero'
            ? Math.max(1, Math.abs(Math.min(0, aiHeroDelta)) || prevAttacker?.attack || 1)
            : prevTarget
              ? nextTarget
                ? Math.max(1, prevTarget.health - nextTarget.health)
                : Math.max(1, prevTarget.health)
              : Math.max(1, prevAttacker?.attack ?? 1)

        emitVfxEvent(
          {
            kind: 'attack_strike',
            faction: attackerFaction,
            fromX: fromPt.x,
            fromY: fromPt.y,
            toX: toPt.x,
            toY: toPt.y,
            magnitude: strikeDamage,
          },
          760,
        )
        triggerArenaShake(strikeDamage >= 4 || action.targetId === 'hero' || anyKo ? 'heavy' : 'light')
      } else if (action.type === 'hero_power') {
        const fromPt = anchors.heroPower
        const hpFaction = next.playerHero.faction
        let castEmitted = false

        if (aiHeroDelta < 0) {
          const dmg = Math.abs(aiHeroDelta)
          emitVfxEvent(
            {
              kind: 'hero_power_cast',
              faction: hpFaction,
              fromX: fromPt.x,
              fromY: fromPt.y,
              toX: anchors.aiHero.x,
              toY: anchors.aiHero.y,
              magnitude: dmg,
              curveDir: 1,
            },
            860,
          )
          triggerArenaShake(dmg >= 4 ? 'heavy' : 'light')
          castEmitted = true
        }
        if (playerHeroDelta > 0) {
          emitVfxEvent(
            {
              kind: 'hero_power_cast',
              faction: hpFaction,
              fromX: fromPt.x,
              fromY: fromPt.y,
              toX: anchors.playerHero.x,
              toY: anchors.playerHero.y,
              magnitude: playerHeroDelta,
              curveDir: -1,
            },
            860,
          )
          castEmitted = true
        }
        if (newlySummonedPlayer.length > 0) {
          castEmitted = true
          scheduleAfterFrame(() => {
            newlySummonedPlayer.forEach(({ minion, slotIdx }) => {
              const landedIdx = Math.max(0, next.playerBoard.findIndex((m) => m.instanceId === minion.instanceId))
              const resolvedSlotIdx = landedIdx >= 0 ? landedIdx : slotIdx
              const toPt =
                measureAnchorCenter(`[data-vfx-anchor="player-slot-${resolvedSlotIdx}"]`) ??
                anchors.playerSlotPoints[resolvedSlotIdx] ??
                fallbackBoardSlotPoint('player', resolvedSlotIdx, next.boardLimit)
              emitVfxEvent(
                {
                  kind: 'hero_power_cast',
                  faction: hpFaction,
                  fromX: fromPt.x,
                  fromY: fromPt.y,
                  toX: toPt.x,
                  toY: toPt.y,
                  curveDir: -1,
                },
                860,
              )
              emitVfxEvent(
                {
                  kind: 'summon_drop',
                  faction: hpFaction,
                  rarity: minion.card.rarity,
                  fromX: fromPt.x,
                  fromY: fromPt.y,
                  toX: toPt.x,
                  toY: toPt.y,
                  curveDir: 1,
                },
                900,
              )
            })
          })
        }
        if (buffedPlayerIds.length > 0) {
          buffedPlayerIds.forEach((buffed, idx) => {
            emitVfxEvent(
              {
                kind: 'hero_power_cast',
                faction: hpFaction,
                fromX: fromPt.x,
                fromY: fromPt.y,
                toX: buffed.pt.x,
                toY: buffed.pt.y,
                curveDir: idx % 2 === 0 ? -1 : 1,
              },
              860,
            )
          })
          castEmitted = true
        }
        if (!castEmitted) {
          emitVfxEvent(
            {
              kind: 'hero_power_cast',
              faction: hpFaction,
              fromX: fromPt.x,
              fromY: fromPt.y,
              toX: anchors.playerHero.x,
              toY: anchors.playerHero.y,
              curveDir: -1,
            },
            840,
          )
        }
      } else if (action.type === 'end_turn') {
        if (newlySummonedAi.length > 0) {
          scheduleAfterFrame(() => {
            newlySummonedAi.forEach(({ minion, slotIdx }, idx) => {
              const fireSummon = () => {
                const landedIdx = Math.max(0, next.aiBoard.findIndex((m) => m.instanceId === minion.instanceId))
                const resolvedSlotIdx = landedIdx >= 0 ? landedIdx : slotIdx
                const toPt =
                  measureAnchorCenter(`[data-vfx-anchor="enemy-slot-${resolvedSlotIdx}"]`) ??
                  anchors.aiSlotPoints[resolvedSlotIdx] ??
                  fallbackBoardSlotPoint('enemy', resolvedSlotIdx, next.boardLimit)
                const mFaction = resolveSpiritGuitarFaction(minion.card.id, minion.card.faction)
                emitVfxEvent(
                  {
                    kind: 'summon_drop',
                    faction: mFaction,
                    rarity: minion.card.rarity,
                    fromX: anchors.aiHero.x,
                    fromY: anchors.aiHero.y,
                    toX: toPt.x,
                    toY: toPt.y,
                  },
                  920,
                )
                if (minion.hasShield) {
                  emitVfxEvent(
                    { kind: 'shield_dome', faction: mFaction, fromX: toPt.x, fromY: toPt.y, toX: toPt.x, toY: toPt.y },
                    820,
                  )
                }
              }
              if (idx === 0) fireSummon()
              else scheduleFxTimeout(fireSummon, idx * 110)
            })
          })
        }

        const aiAttackerOrigin =
          prev.aiBoard[0] && anchors.aiBoardPoints[prev.aiBoard[0].instanceId]
            ? anchors.aiBoardPoints[prev.aiBoard[0].instanceId]
            : anchors.aiHero
        let maxAiHit = 0

        if (playerHeroDelta < 0) {
          const dmg = Math.abs(playerHeroDelta)
          maxAiHit = Math.max(maxAiHit, dmg)
          emitVfxEvent(
            {
              kind: 'attack_strike',
              faction: next.aiHero.faction,
              fromX: aiAttackerOrigin.x,
              fromY: aiAttackerOrigin.y,
              toX: anchors.playerHero.x,
              toY: anchors.playerHero.y,
              magnitude: dmg,
              curveDir: 1,
            },
            780,
          )
        }
        if (damagedPlayerDuringTurn.length > 0) {
          damagedPlayerDuringTurn.forEach((hit, idx) => {
            maxAiHit = Math.max(maxAiHit, hit.dmg)
            emitVfxEvent(
              {
                kind: 'attack_strike',
                faction: next.aiHero.faction,
                fromX: aiAttackerOrigin.x,
                fromY: aiAttackerOrigin.y,
                toX: hit.pt.x,
                toY: hit.pt.y,
                magnitude: hit.dmg,
                curveDir: idx % 2 === 0 ? -1 : 1,
              },
              780,
            )
          })
        }
        if (maxAiHit > 0) {
          triggerArenaShake(maxAiHit >= 4 || anyKo ? 'heavy' : 'light')
        }
        if (next.status === 'ongoing' && next.turn > prev.turn) {
          if (next.lastAiTurnLog.length > 0) {
            pendingTurnBannerRef.current = { turn: next.turn, faction: next.playerHero.faction }
          } else {
            showTurnBanner(next.turn)
            playSfx('turn_start', next.playerHero.faction)
          }
        }
      }

      if (action.type === 'play_card' && playedHandCard) {
        fxSeqRef.current += 1
        const showcaseId = `showcase-${fxSeqRef.current}`
        const chips = summarizeSpiritSkillChips(playedHandCard, english, 2)
        setSummonShowcase({
          id: showcaseId,
          card: playedHandCard,
          effectSummary: chips.map((c) => `${c.icon}${c.label}`).join(' · '),
        })
        scheduleFxTimeout(() => {
          setSummonShowcase((curr) => (curr?.id === showcaseId ? null : curr))
        }, 980)
      }

      if (nextDeltas.length > 0) {
        const deltaIds = new Set(nextDeltas.map((d) => d.id))
        setFloatingDeltas((curr) => [...curr, ...nextDeltas])
        scheduleFxTimeout(() => {
          setFloatingDeltas((curr) => curr.filter((item) => !deltaIds.has(item.id)))
        }, 960)
      }

      const fxKeys = Object.keys(nextFx)
      if (fxKeys.length > 0) {
        setCardFxMap((curr) => ({ ...curr, ...nextFx }))
        scheduleFxTimeout(() => {
          setCardFxMap((curr) => {
            const copyMap = { ...curr }
            for (const k of fxKeys) delete copyMap[k]
            return copyMap
          })
        }, 680)
      }

      if (next.status === 'won' && prev.status === 'ongoing') {
        fireVictoryConfetti()
      }

      if (next.status === 'won') playSfx('victory', playedFaction)
      else if (next.status === 'lost') playSfx('defeat', playedFaction)
      else if (inflictedFreeze) playSfx('freeze', playedFaction)
      else if (gainedShield) playSfx('shield', playedFaction)
      else if (action.type === 'play_card') playSfx(playerHeroDelta > 0 ? 'heal' : 'play_card', playedFaction)
      else if (action.type === 'attack') playSfx('attack', playedFaction)
      else if (action.type === 'hero_power') playSfx(playerHeroDelta > 0 ? 'heal' : 'hero_power', next.playerHero.faction)

      if (anyKo && next.status === 'ongoing') {
        scheduleFxTimeout(() => {
          playSfx('ko_shatter', playedFaction)
        }, 85)
      }
    },
    [
      emitVfxEvent,
      english,
      fireVictoryConfetti,
      playSfx,
      pulseGuitarStrings,
      scheduleAfterFrame,
      scheduleFxTimeout,
      showTurnBanner,
      triggerArenaShake,
    ],
  )

  async function dispatchAction(action: SpiritBattleActionInput, playedCard?: SpiritCard) {
    if (busy || (isFinished && action.type !== 'surrender')) return
    stopAiReplay()
    setBusy(true)
    setPendingAction(action.type)
    setActionHint('')
    setPreviewManaCost(null)
    setAimState(null)
    const prevSnapshot = battle
    const preAnchors = capturePreActionAnchors(prevSnapshot, action)
    try {
      const next = await sendSpiritBattleAction(battle.id, action)
      setBattle(next)
      setSelectedAttackerId(null)
      triggerBattleTransitions(prevSnapshot, next, action, playedCard, preAnchors)
      if (action.type === 'end_turn' && next.lastAiTurnLog.length > 0) {
        setAiReplaySteps(next.lastAiTurnLog)
        setAiReplayIndex(0)
      }
      onBattleUpdated?.(next)
      if (next.status !== 'ongoing') requestProgressResync()
    } catch (cause) {
      setActionHint(
        cause instanceof ApiError ? cause.message : copy('指令未能送达，请重试', 'Action failed, please retry.'),
      )
    } finally {
      setBusy(false)
      setPendingAction(null)
    }
  }

  function handlePlayHandCard(handIndex: number) {
    if (!isPlayerTurn) return
    const entity = battle.playerHand[handIndex]
    if (!entity) return
    if (battle.playerBoard.length >= battle.boardLimit) {
      setActionHint(copy('⚠️ 战场已满 4 格，请先攻击腾位', '⚠️ Board full (max 4)'))
      return
    }
    if (entity.cost > playerHero.mana) {
      setActionHint(copy(`💎 法力不足（需 ${entity.cost} · 当前 ${playerHero.mana}）`, `💎 Need ${entity.cost} Mana`))
      return
    }
    setSelectedAttackerId(null)
    void dispatchAction({ type: 'play_card', handIndex, instanceId: entity.instanceId }, entity.card)
  }

  function handleSelectPlayerMinion(instanceId: string) {
    if (!isPlayerTurn) return
    const minion = battle.playerBoard.find((m) => m.instanceId === instanceId)
    if (!minion) return
    if (minion.isFrozen) {
      setActionHint(copy(`❄️【${minion.card.title}】休止中，下回合恢复`, `❄️ ${minion.card.title} is Resting`))
      return
    }
    if (!minion.canAttack) {
      setActionHint(copy(`💤【${minion.card.title}】调音蓄力中，下回合出击`, `💤 ${minion.card.title} attacks next turn`))
      return
    }
    if (selectedAttackerId === instanceId) {
      setSelectedAttackerId(null)
      setAimState(null)
      setActionHint('')
      return
    }
    setSelectedAttackerId(instanceId)
    playSfx('select_target', resolveSpiritGuitarFaction(minion.card.id, minion.card.faction))
    setActionHint(
      enemyTaunts.length > 0
        ? copy(`🎯 已选【${minion.card.title}】· 请先攻击敌方🛡️守护精灵`, '🎯 Attack enemy Guard first')
        : copy(`🎯 已选【${minion.card.title}】· 点击敌方精灵或头像出击`, '🎯 Click enemy target'),
    )
  }

  function handleAttackEnemyMinion(targetInstanceId: string) {
    if (!isPlayerTurn || !selectedAttacker) {
      setActionHint(copy('👆 先点我方绿光精灵，再点敌方目标', '👆 Select a ready spirit first'))
      return
    }
    const target = battle.aiBoard.find((m) => m.instanceId === targetInstanceId)
    if (!target) return
    if (enemyTaunts.length > 0 && !target.hasTaunt) {
      setActionHint(copy('🛡️ 需先击败对方的守护精灵！', '🛡️ Defeat enemy Guard first!'))
      return
    }
    void dispatchAction({
      type: 'attack',
      attackerInstanceId: selectedAttacker.instanceId,
      attackerId: selectedAttacker.instanceId,
      targetId: target.instanceId,
    })
  }

  function handleAttackEnemyHero() {
    if (!isPlayerTurn || !selectedAttacker) return
    if (enemyTaunts.length > 0) {
      setActionHint(copy('🛡️ 需先击败敌方守护精灵才能直击英雄！', '🛡️ Enemy Guard protects hero!'))
      return
    }
    void dispatchAction({
      type: 'attack',
      attackerInstanceId: selectedAttacker.instanceId,
      attackerId: selectedAttacker.instanceId,
      targetId: 'hero',
    })
  }

  const canTargetEnemyHero = Boolean(isPlayerTurn && selectedAttacker && enemyTaunts.length === 0)
  const latestLog = battle.battleLog.at(-1) ?? copy('请出牌或释放技能', 'Your turn!')

  return createPortal(
    <div
      className={`tcg-arena-overlay theme-${boardTheme}${mpCapsule ? ' is-mp-capsule' : ''}`}
      data-board-theme={boardTheme}
      data-mp-capsule={mpCapsule ? 'true' : undefined}
      role="dialog"
      aria-modal="true"
      aria-label={copy('琴灵炉石对战竞技场', 'Spirit Battle Arena')}
    >
      <div className="tcg-arena-tabletop-decor" aria-hidden="true">
        <span className="tcg-arena-soundhole-rosette" />
      </div>
      <div className={`tcg-arena-shell${arenaShake ? ` is-shake-${arenaShake}` : ''}`}>
        {/* ── 1. Top Opponent Hero Zone + AI Real-time Taunt Bubble ── */}
        <header className={`tcg-arena-top-bar${mpCapsule ? ' is-mp-capsule' : ''}`}>
          <div className="tcg-arena-opp-cluster">
            <button
              type="button"
              data-vfx-anchor="ai-hero"
              className={`tcg-arena-hero-portrait is-opponent${canTargetEnemyHero ? ' is-valid-target' : ''}${cardFxMap['ai-hero'] ? ` fx-${cardFxMap['ai-hero']}` : ''}`}
              onClick={handleAttackEnemyHero}
              onMouseEnter={() => {
                if (canTargetEnemyHero) updateAimToTarget('[data-vfx-anchor="ai-hero"]')
              }}
              onMouseLeave={() => setAimState(null)}
              onFocus={() => {
                if (canTargetEnemyHero) updateAimToTarget('[data-vfx-anchor="ai-hero"]')
              }}
              onBlur={() => setAimState(null)}
              disabled={!canTargetEnemyHero}
              aria-label={
                canTargetEnemyHero
                  ? copy(`攻击敌方英雄 ${aiHero.name}（当前 ${aiHero.hp} 生命）`, `Attack enemy hero ${aiHero.name}`)
                  : `${aiHero.name} · ${aiHero.hp}/${aiHero.maxHp} HP`
              }
            >
              <img src={oppAvatar} alt={aiHero.name} />
              <span className="tcg-arena-hp-badge is-enemy">♥ {aiHero.hp}/{aiHero.maxHp}</span>
              {canTargetEnemyHero && (
                <span className="tcg-arena-target-reticle">🎯 {copy('点击直击英雄', 'Attack Hero')}</span>
              )}
            </button>

            <div className="tcg-arena-hero-meta">
              <div className="tcg-arena-hero-name-row">
                <strong>{aiHero.name}</strong>
                <span
                  className="tcg-arena-faction-pill"
                  style={{
                    background: aiFactionMeta.badgeBg,
                    color: aiFactionMeta.lipColor,
                    borderColor: aiFactionMeta.borderColor,
                  }}
                >
                  <GuitarFactionCrestSvg factionId={aiHero.faction} size={14} />
                  {english ? aiFactionMeta.nameEn : aiFactionMeta.name}
                </span>
                <span className="tcg-arena-mobile-vitals" aria-hidden="true">
                  <i className="tcg-arena-vital-hp is-enemy">♥ {aiHero.hp}/{aiHero.maxHp}</i>
                  <i className="tcg-arena-vital-mana">💎 {aiHero.mana}/{aiHero.maxMana}</i>
                </span>
                <span className="tcg-arena-deck-meta">
                  🃏 {copy('手牌', 'Hand')} {battle.aiHandCount} · {copy('牌库', 'Deck')} {battle.aiDeckCount}
                </span>
              </div>
              <div className="tcg-arena-hp-track" aria-hidden="true">
                <span style={{ width: `${Math.max(0, Math.min(100, (aiHero.hp / aiHero.maxHp) * 100))}%` }} />
              </div>
            </div>
          </div>

          {/* AI Tactical Taunt Bubble powered by qwen3.7-flash */}
          <div className="tcg-arena-taunt-bubble" role="status" aria-live="polite">
            <MessageCircle size={16} aria-hidden="true" className="tcg-arena-taunt-icon" />
            <p>“{battle.aiTaunt}”</p>
          </div>

          <div className="tcg-arena-top-actions">
            <div className="tcg-arena-theme-switcher" role="group" aria-label={copy('切换桌面主题', 'Board Theme')}>
              {ARENA_BOARD_THEMES.map((t) => {
                const active = boardTheme === t.id
                return (
                  <button
                    key={t.id}
                    type="button"
                    className={`tcg-arena-theme-pill${active ? ' is-active' : ''}`}
                    aria-pressed={active}
                    aria-label={english ? t.labelEn : t.label}
                    title={english ? `Theme: ${t.labelEn}` : `桌面主题：${t.label}`}
                    onClick={() => handleSelectTheme(t.id)}
                  >
                    <span aria-hidden="true">{t.icon}</span>
                  </button>
                )
              })}
            </div>
            <button
              type="button"
              className={`tcg-arena-util-btn tcg-arena-sfx-btn${sfxMuted ? ' is-muted' : ''}`}
              onClick={toggleSfxMuted}
              aria-pressed={!sfxMuted}
              aria-label={sfxMuted ? copy('开启对战音效', 'Enable Battle SFX') : copy('静音对战音效', 'Mute Battle SFX')}
              title={sfxMuted ? copy('开启吉他音效', 'Sound off · Click to unmute') : copy('静音吉他音效', 'Sound on · Click to mute')}
            >
              {sfxMuted ? <VolumeX size={15} aria-hidden="true" /> : <Volume2 size={15} aria-hidden="true" />}
              <span className="tcg-arena-sfx-label">{sfxMuted ? copy('静音', 'Mute') : copy('琴音', 'SFX')}</span>
            </button>
            <button
              type="button"
              className="tcg-arena-util-btn"
              onClick={() => setLogDrawerOpen((open) => !open)}
              aria-expanded={logDrawerOpen}
            >
              <ScrollText size={15} aria-hidden="true" />
              {copy('战报', 'Log')}
            </button>
            {!isFinished ? (
              confirmSurrender ? (
                <div className="tcg-arena-surrender-confirm">
                  <button
                    type="button"
                    className="tcg-arena-util-btn is-danger"
                    onClick={() => {
                      setConfirmSurrender(false)
                      void dispatchAction({ type: 'surrender' })
                    }}
                  >
                    {copy('确认认输', 'Confirm')}
                  </button>
                  <button
                    type="button"
                    className="tcg-arena-util-btn"
                    onClick={() => setConfirmSurrender(false)}
                  >
                    {copy('继续打', 'Cancel')}
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="tcg-arena-util-btn"
                  onClick={() => setConfirmSurrender(true)}
                  disabled={busy}
                >
                  <Flag size={15} aria-hidden="true" />
                  {copy('认输', 'Concede')}
                </button>
              )
            ) : (
              <button type="button" className="tcg-arena-util-btn" onClick={onClose}>
                <X size={16} aria-hidden="true" />
                {copy('退出棋盘', 'Exit')}
              </button>
            )}
          </div>
        </header>

        {/* Battle Log Popover */}
        {logDrawerOpen && (
          <aside className="tcg-arena-log-drawer" aria-label={copy('实时战报记录', 'Battle Log')}>
            <div className="tcg-arena-log-head">
              <b>📜 {copy('本局实时战报', 'Turn-by-Turn Battle Log')}</b>
              <button type="button" onClick={() => setLogDrawerOpen(false)} aria-label={copy('关闭战报', 'Close')}>
                ×
              </button>
            </div>
            <ul>
              {battle.battleLog.map((line, idx) => (
                <li key={`${idx}-${line}`}>{line}</li>
              ))}
            </ul>
          </aside>
        )}

        {summonShowcase && (
          <div className="tcg-arena-summon-showcase" aria-hidden="true">
            <div className="tcg-arena-summon-burst-ring" />
            <div className="tcg-arena-summon-card-pill">
              <div className="tcg-arena-summon-thumb">
                <Spirit3dPortraitVisual
                  cardId={summonShowcase.card.id}
                  faction={summonShowcase.card.faction}
                  title={summonShowcase.card.title}
                  showProp={false}
                />
              </div>
              <div className="tcg-arena-summon-copy">
                <span>♪ ♫ {copy('琴弦召唤', 'Summoned')} ♬</span>
                <strong>{summonShowcase.card.title}</strong>
                {summonShowcase.effectSummary && <small>{summonShowcase.effectSummary}</small>}
              </div>
            </div>
          </div>
        )}

        {/* ── 2. Enemy Battlefield (Max 4 Slots) ── */}
        <section className="tcg-arena-board-lane is-enemy-lane" aria-label={copy('敌方战场', 'Enemy Battlefield')}>
          {Array.from({ length: battle.boardLimit }, (_, slotIdx) => {
            const minion = battle.aiBoard[slotIdx]
            if (!minion) {
              return (
                <div
                  key={`enemy-empty-${slotIdx}`}
                  data-vfx-anchor={`enemy-slot-${slotIdx}`}
                  className="tcg-arena-board-slot is-empty"
                  aria-hidden="true"
                >
                  <span>✦</span>
                </div>
              )
            }
            const isValidMinionTarget = Boolean(
              isPlayerTurn && selectedAttacker && (enemyTaunts.length === 0 || minion.hasTaunt),
            )
            const fxClass = cardFxMap[minion.instanceId] ? ` fx-${cardFxMap[minion.instanceId]}` : ''
            return (
              <div
                key={minion.instanceId}
                data-vfx-anchor={`enemy-slot-${slotIdx}`}
                data-vfx-id={minion.instanceId}
                className={`tcg-arena-board-slot is-occupied${minion.hasTaunt ? ' has-taunt' : ''}${minion.hasShield ? ' has-shield' : ''}${minion.isFrozen ? ' is-frozen' : ''}${isValidMinionTarget ? ' is-valid-target' : ''}${fxClass}`}
                onMouseEnter={() => {
                  if (isValidMinionTarget) updateAimToTarget(`.tcg-arena-board-slot[data-vfx-id="${escapeAttrValue(minion.instanceId)}"]`)
                }}
                onMouseLeave={() => setAimState(null)}
                onFocus={() => {
                  if (isValidMinionTarget) updateAimToTarget(`.tcg-arena-board-slot[data-vfx-id="${escapeAttrValue(minion.instanceId)}"]`)
                }}
                onBlur={() => setAimState(null)}
              >
                {minion.isFrozen ? (
                  <span className="tcg-arena-taunt-crest is-frozen-crest">❄️ {copy('休止', 'Rest')}</span>
                ) : minion.hasTaunt ? (
                  <span className="tcg-arena-taunt-crest">
                    <Shield size={11} aria-hidden="true" />
                    {copy('守护', 'Guard')}
                  </span>
                ) : minion.hasShield ? (
                  <span className="tcg-arena-taunt-crest is-shield-crest">🔰 {copy('护盾', 'Shield')}</span>
                ) : null}
                <SpiritCardFace
                  card={minion.card}
                  english={english}
                  variant="compact"
                  onClick={() => handleAttackEnemyMinion(minion.instanceId)}
                  onInspectSkill={(c) => setInspectedCard(c)}
                  battleStats={{
                    currentCost: minion.cost,
                    currentAttack: minion.attack,
                    currentHealth: minion.health,
                    maxHealth: minion.maxHealth,
                    attackBonus: minion.attackBonus,
                    healthBonus: minion.healthBonus,
                    costDiscount: minion.costDiscount,
                    hasTaunt: minion.hasTaunt,
                    hasShield: minion.hasShield,
                    isFrozen: minion.isFrozen,
                    isSilenced: minion.isSilenced,
                    hasDeathrattle: minion.hasDeathrattle,
                  }}
                />
                {isValidMinionTarget && (
                  <button
                    type="button"
                    className="tcg-arena-attack-overlay-btn"
                    onClick={() => handleAttackEnemyMinion(minion.instanceId)}
                  >
                    ⚔️ {copy('攻击', 'Hit')}
                  </button>
                )}
              </div>
            )
          })}
        </section>

        {/* ── 3. Center 6 Vibrating Guitar Strings + Turn Status + 3D End Turn Button ── */}
        <div className={`tcg-arena-center-divider${stringsVibrating ? ' is-plucking' : ''}`}>
          <div className="tcg-arena-strings" aria-hidden="true">
            <span className="str-6" />
            <span className="str-5" />
            <span className="str-4" />
            <span className="str-3" />
            <span className="str-2" />
            <span className="str-1" />
          </div>

          <div className="tcg-arena-center-hud">
            <span className={`tcg-arena-stake-chip is-${battle.stakeMode}`}>
              {battle.stakeMode === 'capture'
                ? copy('🃏 夺卡赛', '🃏 Capture')
                : copy(`🏆 ±${battle.wagerPoints}分`, `🏆 ±${battle.wagerPoints}Pts`)}
            </span>

            <p className="tcg-arena-ticker tcg-arena-status-pill" role="status" aria-live="polite">
              {actionHint || latestLog}
            </p>

            <div className="tcg-arena-turn-controls">
              <span className={`tcg-arena-turn-pill${busy && pendingAction === 'end_turn' ? ' is-ai-thinking' : ''}`}>
                {busy && pendingAction === 'end_turn'
                  ? copy('🤖 AI 出牌…', '🤖 AI…')
                  : copy(`第 ${battle.turn} 回合`, `T${battle.turn}`)}
              </span>

              <button
                type="button"
                className={`tcg-arena-end-turn-btn${!hasMoreMoves && isPlayerTurn ? ' is-ready-green' : ''}`}
                disabled={!isPlayerTurn}
                onClick={() => {
                  setSelectedAttackerId(null)
                  void dispatchAction({ type: 'end_turn' })
                }}
              >
                {busy && pendingAction === 'end_turn'
                  ? copy('AI 回合…', 'AI Turn…')
                  : !hasMoreMoves && isPlayerTurn
                    ? copy('✓ 结束回合', '✓ End Turn')
                    : copy('结束回合', 'End Turn')}
              </button>
            </div>
          </div>
        </div>

        {/* ── 4. Player Battlefield (Max 4 Slots) ── */}
        <section className="tcg-arena-board-lane is-player-lane" aria-label={copy('我方战场', 'Your Battlefield')}>
          {Array.from({ length: battle.boardLimit }, (_, slotIdx) => {
            const minion = battle.playerBoard[slotIdx]
            if (!minion) {
              return (
                <div
                  key={`player-empty-${slotIdx}`}
                  data-vfx-anchor={`player-slot-${slotIdx}`}
                  className="tcg-arena-board-slot is-empty"
                  aria-hidden="true"
                >
                  <span>🎸</span>
                </div>
              )
            }
            const isSelected = selectedAttackerId === minion.instanceId
            const canReadyAttack = Boolean(isPlayerTurn && minion.canAttack && !minion.isFrozen && minion.attack > 0)
            const lungeDelta = lungeMap[minion.instanceId]
            const fxClass = `${cardFxMap[minion.instanceId] ? ` fx-${cardFxMap[minion.instanceId]}` : ''}${lungeDelta && cardFxMap[minion.instanceId] !== 'attack' ? ' fx-attack' : ''}`
            const slotStyle = lungeDelta
              ? ({ '--lunge-x': `${lungeDelta.x}px`, '--lunge-y': `${lungeDelta.y}px` } as CSSProperties)
              : undefined
            return (
              <div
                key={minion.instanceId}
                data-vfx-anchor={`player-slot-${slotIdx}`}
                data-vfx-id={minion.instanceId}
                style={slotStyle}
                className={`tcg-arena-board-slot is-occupied${canReadyAttack ? ' is-ready-attacker' : ' is-sleeping'}${isSelected ? ' is-selected-attacker' : ''}${minion.hasTaunt ? ' has-taunt' : ''}${minion.hasShield ? ' has-shield' : ''}${minion.isFrozen ? ' is-frozen' : ''}${fxClass}`}
              >
                <span className={`tcg-arena-minion-state-tag${canReadyAttack ? ' is-ready' : ''}${minion.isFrozen ? ' is-frozen' : ''}`}>
                  {minion.isFrozen
                    ? copy('❄️ 休止', '❄️ Rest')
                    : isSelected
                      ? copy('🎯 选目标', '🎯 Target')
                      : canReadyAttack
                        ? copy('⚡ 出击', '⚡ Ready')
                        : copy('💤 蓄力', '💤 Wait')}
                </span>
                <SpiritCardFace
                  card={minion.card}
                  english={english}
                  variant="compact"
                  selected={isSelected}
                  buffOptions={playerBuffOptions}
                  onClick={() => handleSelectPlayerMinion(minion.instanceId)}
                  onInspectSkill={(c) => setInspectedCard(c)}
                  battleStats={{
                    currentCost: minion.cost,
                    currentAttack: minion.attack,
                    currentHealth: minion.health,
                    maxHealth: minion.maxHealth,
                    attackBonus: minion.attackBonus,
                    healthBonus: minion.healthBonus,
                    costDiscount: minion.costDiscount,
                    canAttack: canReadyAttack,
                    hasTaunt: minion.hasTaunt,
                    hasShield: minion.hasShield,
                    isFrozen: minion.isFrozen,
                    isSilenced: minion.isSilenced,
                    hasDeathrattle: minion.hasDeathrattle,
                  }}
                />
              </div>
            )
          })}
        </section>

        {/* ── 5. Bottom Player Hero + 1..6 Mana Crystals + 2-Mana Hero Power + Hand Cards ── */}
        <footer className="tcg-arena-bottom-dock">
          <div className="tcg-arena-player-command-bar">
            <div className="tcg-arena-player-hero-cluster">
              <div
                data-vfx-anchor="player-hero"
                className={`tcg-arena-hero-portrait is-player${cardFxMap['player-hero'] ? ` fx-${cardFxMap['player-hero']}` : ''}`}
              >
                <img src={playerAvatarUrl} alt={playerHero.name} />
                <span className="tcg-arena-hp-badge is-player">♥ {playerHero.hp}/{playerHero.maxHp}</span>
              </div>
              <div className="tcg-arena-hero-meta">
                <div className="tcg-arena-hero-name-row">
                  <strong>{playerHero.name}</strong>
                  <span
                    className="tcg-arena-faction-pill"
                    style={{
                      background: playerFactionMeta.badgeBg,
                      color: playerFactionMeta.lipColor,
                      borderColor: playerFactionMeta.borderColor,
                    }}
                  >
                    <GuitarFactionCrestSvg factionId={playerHero.faction} size={14} />
                    {english ? playerFactionMeta.nameEn : playerFactionMeta.name}
                  </span>
                  <span className="tcg-arena-mobile-vitals" aria-hidden="true">
                    <i className="tcg-arena-vital-hp is-player">♥ {playerHero.hp}/{playerHero.maxHp}</i>
                    <i className="tcg-arena-vital-mana">💎 {playerHero.mana}/{playerHero.maxMana}</i>
                  </span>
                  <span className="tcg-arena-deck-meta">
                    {copy('牌库剩余', 'Deck')} {battle.playerDeckCount}
                  </span>
                </div>
                <div className="tcg-arena-hp-track is-player" aria-hidden="true">
                  <span style={{ width: `${Math.max(0, Math.min(100, (playerHero.hp / playerHero.maxHp) * 100))}%` }} />
                </div>
              </div>
            </div>

            {/* 1..6 Sculpted Sapphire Mana Crystal Capsule Tray with Hover Spend Preview */}
            <div
              className={`tcg-arena-mana-tray${previewManaCost !== null ? ' is-previewing' : ''}${previewManaCost !== null && previewManaCost > playerHero.mana ? ' is-insufficient' : ''}`}
              aria-label={copy(`当前法力水晶 ${playerHero.mana}/${playerHero.maxMana}`, `Mana ${playerHero.mana}/${playerHero.maxMana}`)}
            >
              <div className="tcg-arena-mana-gems" aria-hidden="true">
                {Array.from({ length: 6 }, (_, idx) => {
                  const crystalNum = idx + 1
                  let state: 'filled' | 'preview' | 'insufficient' | 'spent' | 'locked'
                  if (previewManaCost !== null && previewManaCost > playerHero.mana) {
                    if (crystalNum <= playerHero.mana) state = 'filled'
                    else if (crystalNum <= previewManaCost) state = 'insufficient'
                    else if (crystalNum <= playerHero.maxMana) state = 'spent'
                    else state = 'locked'
                  } else if (
                    previewManaCost !== null &&
                    previewManaCost > 0 &&
                    crystalNum <= playerHero.mana &&
                    crystalNum > playerHero.mana - previewManaCost
                  ) {
                    state = 'preview'
                  } else if (crystalNum <= playerHero.mana) {
                    state = 'filled'
                  } else if (crystalNum <= playerHero.maxMana) {
                    state = 'spent'
                  } else {
                    state = 'locked'
                  }
                  return <ManaCrystalGem key={crystalNum} state={state} />
                })}
              </div>
              <b className="tcg-arena-mana-count">
                {playerHero.mana}/{playerHero.maxMana} {copy('法力', 'Mana')}
                {previewManaCost !== null && previewManaCost > 0 && (
                  <em
                    className={`tcg-arena-mana-preview-tag${previewManaCost > playerHero.mana ? ' is-short' : ''}`}
                  >
                    {previewManaCost > playerHero.mana
                      ? copy(`需${previewManaCost}费`, `Need ${previewManaCost}`)
                      : `-${previewManaCost}`}
                  </em>
                )}
              </b>
            </div>

            {/* 2-Mana Faction Hero Power Button */}
            <button
              type="button"
              data-vfx-anchor="player-hero-power"
              className={`tcg-arena-hero-power-btn${canUseHeroPower && isPlayerTurn ? ' is-ready' : ''}`}
              disabled={!isPlayerTurn || !canUseHeroPower}
              title={`${playerHero.heroPowerName}：${playerHero.heroPowerDesc}`}
              onMouseEnter={() => {
                if (!playerHero.heroPowerUsed) setPreviewManaCost(playerHero.heroPowerCost)
              }}
              onMouseLeave={() => setPreviewManaCost(null)}
              onFocus={() => {
                if (!playerHero.heroPowerUsed) setPreviewManaCost(playerHero.heroPowerCost)
              }}
              onBlur={() => setPreviewManaCost(null)}
              onClick={() => {
                setSelectedAttackerId(null)
                void dispatchAction({ type: 'hero_power' })
              }}
            >
              <span className="tcg-arena-hp-cost">💎 {playerHero.heroPowerCost}</span>
              <span className="tcg-arena-hp-copy">
                <b>
                  <Zap size={14} aria-hidden="true" />
                  {playerHero.heroPowerName}
                  {(playerHero.heroPowerBonus ?? 0) > 0 && (
                    <em className="tcg-arena-hp-bonus-pill">+{playerHero.heroPowerBonus}</em>
                  )}
                </b>
                <small>{playerHero.heroPowerUsed ? copy('本回合已释放', 'Used this turn') : playerHero.heroPowerDesc}</small>
              </span>
              <span className="tcg-arena-hp-mobile-pill" aria-hidden="true">
                ⚡ {playerHero.heroPowerUsed
                  ? copy('已释放', 'Used')
                  : copy(`${playerHero.heroPowerCost}费 技能`, `${playerHero.heroPowerCost}MP Skill`)}
              </span>
            </button>
          </div>

          {/* Fanned / Horizontal Hand Zone */}
          <div className="tcg-arena-hand-row" aria-label={copy('我方手牌', 'Your Hand')}>
            {battle.playerHand.length === 0 ? (
              <p className="tcg-arena-empty-hand">{copy('手牌已全部打光，利用场上精灵与英雄技能决胜吧！', 'No cards in hand — use your board & Hero Power!')}</p>
            ) : (
              battle.playerHand.map((handEntity, handIdx) => {
                const isPlayable =
                  isPlayerTurn &&
                  handEntity.cost <= playerHero.mana &&
                  battle.playerBoard.length < battle.boardLimit
                return (
                  <div
                    key={handEntity.instanceId}
                    data-vfx-hand={handIdx}
                    data-vfx-id={handEntity.instanceId}
                    className={`tcg-arena-hand-slot${isPlayable ? ' is-playable' : ' is-unplayable'}`}
                    onMouseEnter={() => setPreviewManaCost(handEntity.cost)}
                    onMouseLeave={() => setPreviewManaCost(null)}
                    onFocus={() => setPreviewManaCost(handEntity.cost)}
                    onBlur={() => setPreviewManaCost(null)}
                  >
                    {isPlayable && (
                      <span className="tcg-arena-play-cta">
                        ✨ {copy(`出牌 (${handEntity.cost}费)`, `Play (${handEntity.cost})`)}
                      </span>
                    )}
                    <SpiritCardFace
                      card={handEntity.card}
                      english={english}
                      variant="compact"
                      buffOptions={playerBuffOptions}
                      onClick={() => handlePlayHandCard(handIdx)}
                      onInspectSkill={(c) => setInspectedCard(c)}
                      battleStats={{
                        currentCost: handEntity.cost,
                        currentAttack: handEntity.attack,
                        currentHealth: handEntity.health,
                        maxHealth: handEntity.maxHealth,
                        attackBonus: handEntity.attackBonus,
                        healthBonus: handEntity.healthBonus,
                        costDiscount: handEntity.costDiscount,
                        hasTaunt: handEntity.hasTaunt,
                        hasDeathrattle: handEntity.hasDeathrattle,
                      }}
                    />
                  </div>
                )
              })
            )}
          </div>
        </footer>

        {inspectedCard && (
          <SpiritCardDossierModal
            card={inspectedCard}
            english={english}
            isOwned
            buffOptions={playerBuffOptions}
            zIndex={1480}
            onClose={() => setInspectedCard(null)}
          />
        )}

        {/* ── 6. Victory / Defeat Settlement Celebration Overlay ── */}
        {isFinished && (
          <div className="tcg-arena-settlement-backdrop">
            <section
              className={`tcg-arena-settlement-card is-${battle.status}`}
              role="alertdialog"
              aria-labelledby="tcg-settlement-title"
            >
              <div className="tcg-arena-settlement-crest" aria-hidden="true">
                {battle.status === 'won' ? <Trophy size={40} /> : <Swords size={38} />}
              </div>
              <h2 id="tcg-settlement-title">
                {battle.status === 'won'
                  ? copy('🎉 恭喜获胜！琴灵对决凯旋', '🎉 Victory! Spirit Duel Won')
                  : copy('🎸 本局惜败，练琴强化再战！', '🎸 Valiant Effort! Practice & Rematch')}
              </h2>
              <p className="tcg-arena-settlement-summary">
                {battle.settlement?.summaryText ??
                  (battle.status === 'won'
                    ? copy('漂亮的节奏压制！', 'Great rhythm and tactics!')
                    : copy('对手的卡组配合很强，去升级吉他技巧强化卡牌再来赢回来吧！', 'Upgrade your guitar skills to buff your cards and rematch!'))}
              </p>

              {/* Points Stake Outcome */}
              {(battle.stakeMode === 'points' || (battle.settlement?.pointsDelta ?? 0) !== 0) &&
                !battle.settlement?.capturedCard && (
                  <div className={`tcg-arena-points-delta is-${battle.status}`}>
                    <strong>
                      {(battle.settlement?.pointsDelta ?? (battle.status === 'won' ? battle.wagerPoints : -battle.wagerPoints)) > 0
                        ? `+${battle.settlement?.pointsDelta ?? battle.wagerPoints} ${copy('积分', 'Points')}`
                        : `${battle.settlement?.pointsDelta ?? -battle.wagerPoints} ${copy('积分', 'Points')}`}
                    </strong>
                    {battle.settlement?.currentPoints !== undefined && (
                      <span>
                        {copy('当前总积分：', 'Current Balance: ')}★ {battle.settlement.currentPoints}
                      </span>
                    )}
                  </div>
                )}

              {/* Captured / Lost Card Spotlight */}
              {battle.settlement?.capturedCard && (
                <div className="tcg-arena-captured-spotlight">
                  <span className={`tcg-arena-capture-ribbon is-${battle.settlement.capturedCard.direction}`}>
                    {battle.settlement.capturedCard.direction === 'won'
                      ? copy('🏆 战利品 · 成功缴获对手战卡！', '🏆 Trophy · Captured Enemy Card!')
                      : copy('🃏 夺卡结算 · 该精灵卡被对手缴获', '🃏 Wager · Card Captured by Opponent')}
                  </span>
                  <div className="tcg-arena-captured-card-wrap">
                    <SpiritCardFace
                      card={battle.settlement.capturedCard.card}
                      english={english}
                      variant="full"
                      onClick={() => setInspectedCard(battle.settlement!.capturedCard!.card)}
                      onInspectSkill={(c) => setInspectedCard(c)}
                    />
                  </div>
                  {battle.settlement.capturedCard.duplicate &&
                    (battle.settlement.capturedCard.pointsCompensation ?? 0) > 0 && (
                      <small className="tcg-arena-capture-dup-note">
                        ✨ {copy(
                          `你已拥有该卡，重复战利品额外转化为 +${battle.settlement.capturedCard.pointsCompensation} 星尘积分！`,
                          `Duplicate converted into +${battle.settlement.capturedCard.pointsCompensation} stardust points!`,
                        )}
                      </small>
                    )}
                </div>
              )}

              <div className="tcg-arena-settlement-actions">
                {onPlayAgain && (
                  <button type="button" className="tcg-v8-btn-primary" onClick={onPlayAgain}>
                    <Swords size={17} aria-hidden="true" />
                    {copy('再战一局', 'Play Again')}
                  </button>
                )}
                {onGoPractice && (
                  <button type="button" className="tcg-v8-btn-accent" onClick={onGoPractice}>
                    <Sparkles size={17} aria-hidden="true" />
                    {copy('去练琴提升卡牌实力', 'Practice Guitar to Buff Cards')}
                  </button>
                )}
                <button type="button" className="tcg-v8-btn-ghost" onClick={onClose}>
                  {copy('返回伙伴与卡牌大厅', 'Back to Friends & Cards')}
                </button>
              </div>
            </section>
          </div>
        )}
      </div>
      {aiReplaySteps.length > 0 && (
        <div className="tcg-arena-ai-replay-banner" role="status" aria-live="polite">
          <span className="tcg-arena-replay-step-badge">
            🤖 {copy(`AI 回合 ${aiReplayIndex + 1}/${aiReplaySteps.length}`, `AI Turn ${aiReplayIndex + 1}/${aiReplaySteps.length}`)}
          </span>
          <p className="tcg-arena-replay-text">{aiReplaySteps[aiReplayIndex]}</p>
          <button type="button" className="tcg-arena-replay-skip-btn" onClick={handleSkipAiReplay}>
            <FastForward size={13} aria-hidden="true" />
            {copy('跳过回放', 'Skip')}
          </button>
        </div>
      )}
      <SpiritBattleVfxLayer
        events={vfxEvents}
        aimState={aimState}
        turnBanner={turnBanner}
        popups={floatingDeltas}
      />
    </div>,
    document.body,
  )
}
