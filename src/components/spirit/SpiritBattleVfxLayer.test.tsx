import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SpiritBattleVfxLayer, type BattleVfxEvent } from './SpiritBattleVfxLayer'
import { SpiritBattleArena } from './SpiritBattleArena'
import type { SpiritBattleState, SpiritCard } from '../../lib/api/spiritCards'
import { playGuitarBattleSfx } from '../../lib/battleAudio'

const mockSendAction = vi.fn()

vi.mock('../../lib/api/spiritCards', async () => {
  const actual = await vi.importActual<typeof import('../../lib/api/spiritCards')>('../../lib/api/spiritCards')
  return {
    ...actual,
    sendSpiritBattleAction: (...args: unknown[]) => mockSendAction(...args),
  }
})

const sampleCard: SpiritCard = {
  id: 'spirit-006',
  title: '电音闪电喵',
  name: '电音闪电喵',
  faction: 'electric',
  rarity: 'legendary',
  cost: 2,
  attack: 4,
  health: 4,
  abilityName: '失真推弦',
  abilityText: '战吼：对敌方英雄造成 2 点直伤。',
  flavorText: '电音炸裂全场。',
  artPath: '',
}

function makeBattle(overrides?: Partial<SpiritBattleState>): SpiritBattleState {
  return {
    id: 'battle-vfx-test-1',
    opponentId: 'npc:pangda-fingerstyle',
    opponentName: '胖哒·指弹守卫',
    opponentKind: 'mentor',
    stakeMode: 'points',
    wagerPoints: 15,
    status: 'ongoing',
    winnerSide: null,
    turn: 2,
    activeSide: 'player',
    boardLimit: 4,
    cardsPlayedThisTurn: 0,
    playerHero: {
      id: 'player-1',
      name: '小吉他手',
      faction: 'electric',
      factionName: '电吉他',
      hp: 18,
      maxHp: 20,
      mana: 4,
      maxMana: 4,
      heroPowerUsed: false,
      heroPowerCost: 2,
      heroPowerName: '失真推弦',
      heroPowerDesc: '直接对敌方英雄造成 2 点穿透失真伤害',
    },
    aiHero: {
      id: 'npc:pangda-fingerstyle',
      name: '胖哒·指弹守卫',
      kind: 'mentor',
      faction: 'fingerstyle',
      factionName: '指弹',
      hp: 20,
      maxHp: 20,
      mana: 2,
      maxMana: 2,
      heroPowerUsed: false,
      heroPowerCost: 2,
      heroPowerName: '指尖泛音',
      heroPowerDesc: '对敌方英雄造成 1 点伤害',
    },
    playerHand: [
      {
        instanceId: 'hand-leg-1',
        cardId: sampleCard.id,
        card: sampleCard,
        cost: 2,
        attack: 4,
        health: 4,
        maxHealth: 4,
        canAttack: false,
        hasTaunt: false,
      },
    ],
    playerDeckCount: 5,
    playerBoard: [
      {
        instanceId: 'p-min-1',
        cardId: 'spirit-006',
        card: sampleCard,
        cost: 2,
        attack: 4,
        health: 4,
        maxHealth: 4,
        canAttack: true,
        hasTaunt: false,
      },
    ],
    aiHandCount: 3,
    aiDeckCount: 5,
    aiBoard: [
      {
        instanceId: 'ai-min-1',
        cardId: 'spirit-001',
        card: { ...sampleCard, id: 'spirit-001', title: '竹韵灵', faction: 'fingerstyle', rarity: 'common' },
        cost: 1,
        attack: 2,
        health: 3,
        maxHealth: 3,
        canAttack: true,
        hasTaunt: false,
      },
    ],
    battleLog: ['第 2 回合开始'],
    lastAiTurnLog: [],
    aiTaunt: '接招吧！',
    modelUsed: null,
    settlement: null,
    ...overrides,
  }
}

describe('v9.2 SpiritBattleVfxLayer & SpiritBattleArena VFX integration', () => {
  afterEach(() => {
    cleanup()
    mockSendAction.mockReset()
  })

  it('renders all 7 BattleVfxEvent kinds, trail notes, edge-safe top burst, top-layer popups, aiming arc, and turn banner', () => {
    const events: BattleVfxEvent[] = [
      { id: 'e1', kind: 'summon_drop', faction: 'electric', rarity: 'legendary', fromX: 200, fromY: 700, toX: 400, toY: 460 },
      { id: 'e2', kind: 'attack_strike', faction: 'electric', fromX: 400, fromY: 460, toX: 420, toY: 50, magnitude: 4 },
      { id: 'e3', kind: 'attack_strike', faction: 'fingerstyle', fromX: 500, fromY: 460, toX: 520, toY: 220, magnitude: 2 },
      { id: 'e4', kind: 'hero_power_cast', faction: 'strum_vocal', fromX: 900, fromY: 600, toX: 240, toY: 48, curveDir: 1 },
      { id: 'e5', kind: 'heal_burst', faction: 'strum_vocal', fromX: 240, fromY: 600, toX: 240, toY: 600, magnitude: 2 },
      { id: 'e6', kind: 'shield_dome', faction: 'bass', fromX: 400, fromY: 460, toX: 400, toY: 460 },
      { id: 'e7', kind: 'freeze_snap', faction: 'classical', fromX: 420, fromY: 220, toX: 420, toY: 220 },
      { id: 'e8', kind: 'ko_shatter', faction: 'ukulele', fromX: 420, fromY: 220, toX: 420, toY: 220 },
    ]
    const { container } = render(
      <SpiritBattleVfxLayer
        events={events}
        aimState={{ fromX: 400, fromY: 460, toX: 420, toY: 52, faction: 'electric' }}
        turnBanner={{ id: 'tb-1', turn: 3, title: '你的回合 · 第 3 回合', subtitle: '法力水晶已充能' }}
        popups={[
          { id: 'p1', targetKey: 'ai-hero', text: '-2', tone: 'damage', x: 240, y: 48 },
          { id: 'p2', targetKey: 'p-min-1', text: '+1 攻', tone: 'buff', x: 420, y: 460 },
        ]}
      />,
    )

    expect(container.querySelector('.tcg-vfx-layer')).toBeTruthy()
    expect(container.querySelector('.tcg-vfx-spotlight-pillar.is-legendary')).toBeTruthy()
    expect(container.querySelectorAll('.tcg-vfx-note-particle').length).toBe(18) // 10 summon + 8 hero_power
    expect(container.querySelectorAll('.tcg-vfx-arc-note').length).toBe(12) // 4 projectile events * 3 trail notes
    expect(container.querySelectorAll('.tcg-vfx-svg-bolt polyline').length).toBe(3)
    expect(container.querySelectorAll('.tcg-vfx-cross-slash').length).toBe(2)
    expect(container.querySelector('.tcg-vfx-shield-dome')).toBeTruthy()
    expect(container.querySelector('.tcg-vfx-frost-star')).toBeTruthy()
    expect(container.querySelectorAll('.tcg-vfx-ko-shard').length).toBe(12)
    expect(container.querySelector('.tcg-vfx-aim-group')).toBeTruthy()
    expect(container.querySelector('.tcg-vfx-turn-banner')).toHaveTextContent('你的回合 · 第 3 回合')

    // Edge-safe scaling applied to top-edge enemy hero burst (y=50 -> safeScale < 1)
    const topAttackBurst = container.querySelector('.tcg-vfx-burst.is-attack') as HTMLElement
    expect(Number(topAttackBurst.style.getPropertyValue('--vfx-scale'))).toBeLessThan(0.8)

    // Top-layer high-contrast popups (enemy hero gets is-top-edge down-right class, buff gets is-buff)
    expect(container.querySelector('.tcg-vfx-popups-layer .tcg-arena-float-num.is-damage.is-top-edge')).toHaveTextContent('-2')
    expect(container.querySelector('.tcg-vfx-popups-layer .tcg-arena-float-num.is-buff')).toHaveTextContent('+1 攻')
  })

  it('safely handles select_target & ko_shatter SFX in jsdom without throwing', () => {
    expect(() => playGuitarBattleSfx('select_target', false, 'electric')).not.toThrow()
    expect(() => playGuitarBattleSfx('ko_shatter', false, 'fingerstyle')).not.toThrow()
  })

  it('wires DOM vfx anchors and triggers attack_strike, ko_shatter, hero_power_cast, and end_turn banner safely in jsdom', async () => {
    const initial = makeBattle()
    const afterAttack = makeBattle({
      aiBoard: [], // enemy minion KO'd!
      playerBoard: [{ ...initial.playerBoard[0], canAttack: false, health: 2 }],
    })
    const afterEndTurn = makeBattle({
      turn: 3,
      aiBoard: [
        {
          instanceId: 'ai-min-2',
          cardId: 'spirit-003',
          card: { ...sampleCard, id: 'spirit-003', title: '古典星灵', faction: 'classical', rarity: 'rare' },
          cost: 2,
          attack: 3,
          health: 3,
          maxHealth: 3,
          canAttack: false,
          hasTaunt: false,
        },
      ],
      playerBoard: [{ ...initial.playerBoard[0], canAttack: true, health: 2 }],
      playerHero: { ...initial.playerHero, hp: 16 },
    })

    mockSendAction.mockResolvedValueOnce(afterAttack).mockResolvedValueOnce(afterEndTurn)

    render(<SpiritBattleArena initialBattle={initial} onClose={() => {}} />)

    // Verify all VFX DOM anchors exist
    expect(document.querySelector('[data-vfx-anchor="ai-hero"]')).toBeTruthy()
    expect(document.querySelector('[data-vfx-anchor="player-hero"]')).toBeTruthy()
    expect(document.querySelector('[data-vfx-anchor="player-hero-power"]')).toBeTruthy()
    expect(document.querySelector('[data-vfx-anchor="enemy-slot-0"][data-vfx-id="ai-min-1"]')).toBeTruthy()
    expect(document.querySelector('[data-vfx-anchor="player-slot-0"][data-vfx-id="p-min-1"]')).toBeTruthy()
    expect(document.querySelector('[data-vfx-hand="0"][data-vfx-id="hand-leg-1"]')).toBeTruthy()

    // Select ready player minion & attack enemy minion to trigger attack_strike + ko_shatter
    const playerMinionCard = document.querySelector('[data-vfx-id="p-min-1"] .tcg-v8-card') as HTMLElement
    fireEvent.click(playerMinionCard)

    const enemySlot = document.querySelector('[data-vfx-id="ai-min-1"]') as HTMLElement
    fireEvent.mouseEnter(enemySlot)
    const attackBtn = within(enemySlot).getByRole('button', { name: /攻击/ })
    fireEvent.click(attackBtn)

    await waitFor(() => {
      expect(document.querySelector('.tcg-vfx-burst.is-attack')).toBeTruthy()
      expect(document.querySelector('.tcg-vfx-burst.is-ko')).toBeTruthy()
    })

    // Play hand card -> summon_drop with legendary golden spotlight pillar!
    const afterPlayCard = makeBattle({
      aiBoard: [],
      playerHand: [],
      playerBoard: [
        { ...initial.playerBoard[0], canAttack: false, health: 2 },
        {
          instanceId: 'p-min-2',
          cardId: sampleCard.id,
          card: sampleCard,
          cost: 2,
          attack: 4,
          health: 4,
          maxHealth: 4,
          canAttack: false,
          hasTaunt: false,
          hasShield: true,
        },
      ],
      playerHero: { ...initial.playerHero, mana: 2 },
    })
    const afterHeroPower = makeBattle({
      ...afterPlayCard,
      aiHero: { ...initial.aiHero, hp: 18 },
      playerHero: { ...initial.playerHero, mana: 0, heroPowerUsed: true },
      playerBoard: [
        { ...afterPlayCard.playerBoard[0], attack: afterPlayCard.playerBoard[0].attack + 1 },
        afterPlayCard.playerBoard[1],
      ],
    })
    const afterEndTurnWithReplay = makeBattle({
      ...afterEndTurn,
      lastAiTurnLog: ['AI 召唤了古典星灵', 'AI 攻击了你的英雄'],
    })
    mockSendAction
      .mockReset()
      .mockResolvedValueOnce(afterPlayCard)
      .mockResolvedValueOnce(afterHeroPower)
      .mockResolvedValueOnce(afterEndTurnWithReplay)

    const handCard = document.querySelector('[data-vfx-hand="0"] .tcg-v8-card') as HTMLElement
    fireEvent.click(handCard)
    await waitFor(() => {
      expect(document.querySelector('.tcg-vfx-burst.is-summon')).toBeTruthy()
      expect(document.querySelector('.tcg-vfx-spotlight-pillar.is-legendary')).toBeTruthy()
      expect(document.querySelector('.tcg-vfx-shield-dome')).toBeTruthy()
    })

    // Cast Hero Power -> hero_power_cast VFX + high-contrast +1 攻 buff popup & -2 enemy hero popup!
    const heroPowerBtn = document.querySelector('[data-vfx-anchor="player-hero-power"]') as HTMLElement
    fireEvent.click(heroPowerBtn)
    await waitFor(() => {
      expect(document.querySelector('.tcg-vfx-hero-power-group')).toBeTruthy()
      expect(document.querySelector('.tcg-vfx-popups-layer .tcg-arena-float-num.is-buff')).toHaveTextContent('+1 攻')
      const dmgPopups = Array.from(document.querySelectorAll('.tcg-vfx-popups-layer .tcg-arena-float-num.is-damage'))
      expect(dmgPopups.some((el) => el.textContent === '-2' && el.classList.contains('is-top-edge'))).toBe(true)
    })

    // End turn with AI replay steps -> replay banner appears FIRST without overlapping Turn 3 banner
    const endTurnBtn = screen.getByRole('button', { name: /结束回合/ })
    fireEvent.click(endTurnBtn)

    await waitFor(() => {
      expect(document.querySelector('.tcg-arena-ai-replay-banner')).toBeTruthy()
    })
    expect(document.querySelector('.tcg-vfx-turn-banner')).toBeNull()

    // Clicking Skip cleanly dismisses replay and immediately triggers Turn 3 banner
    const skipBtn = screen.getByRole('button', { name: /跳过回放/ })
    fireEvent.click(skipBtn)
    await waitFor(() => {
      expect(document.querySelector('.tcg-vfx-turn-banner')).toHaveTextContent('你的回合 · 第 3 回合')
    })
  })

  it('anchors play_card summon burst strictly on the landed board slot even if instanceId matches hand card', async () => {
    const initial = makeBattle()
    const afterPlaySameId = makeBattle({
      playerHand: [],
      playerBoard: [
        initial.playerBoard[0],
        {
          instanceId: 'hand-leg-1', // same instanceId moved from hand to board slot 1
          cardId: sampleCard.id,
          card: sampleCard,
          cost: 2,
          attack: 4,
          health: 4,
          maxHealth: 4,
          canAttack: false,
          hasTaunt: false,
        },
      ],
      playerHero: { ...initial.playerHero, mana: 2 },
    })
    mockSendAction.mockResolvedValueOnce(afterPlaySameId)

    render(<SpiritBattleArena initialBattle={initial} onClose={() => {}} />)

    const handSlot = document.querySelector('[data-vfx-hand="0"]') as HTMLElement
    const boardSlot1 = document.querySelector('[data-vfx-anchor="player-slot-1"]') as HTMLElement
    vi.spyOn(handSlot, 'getBoundingClientRect').mockReturnValue({
      left: 720,
      top: 580,
      right: 866,
      bottom: 730,
      width: 146,
      height: 150,
      x: 720,
      y: 580,
      toJSON: () => ({}),
    })
    vi.spyOn(boardSlot1, 'getBoundingClientRect').mockReturnValue({
      left: 440,
      top: 410,
      right: 590,
      bottom: 560,
      width: 150,
      height: 150,
      x: 440,
      y: 410,
      toJSON: () => ({}),
    })

    const handCard = handSlot.querySelector('.tcg-v8-card') as HTMLElement
    fireEvent.click(handCard)

    await waitFor(() => {
      const burst = document.querySelector('.tcg-vfx-burst.is-summon') as HTMLElement | null
      expect(burst).toBeTruthy()
      expect(burst?.style.left).toBe('515px')
      expect(burst?.style.top).toBe('485px')
    })
  })
})
