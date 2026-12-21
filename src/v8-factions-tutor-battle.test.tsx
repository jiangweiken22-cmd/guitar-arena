import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AiGuitarTutorPanel } from './components/ai-tutor/AiGuitarTutorPanel'
import { SpiritCardFace } from './components/spirit/SpiritCardFace'
import { beginSession } from './domain/accounts'
import {
  computeSpiritCombatBuff,
  GUITAR_FACTION_BY_ID,
  GUITAR_FACTION_ORDER,
  GUITAR_FACTIONS,
  resolveSpiritGuitarFaction,
  resolveSpiritLinkedTechnique,
} from './domain/factions'
import { createProgress } from './domain/progress'
import i18n from './i18n'
import type { SpiritCard } from './lib/api/spiritCards'
import { clearLocalData } from './lib/db'
import { mockApiFetch } from './test/mockAuth'
import { FriendsPage } from './views/FriendsPage'

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })

describe('v8 专项：六大阵营加成公式、炉石级卡面、对战押注门禁与 AI 吉他助教', () => {
  beforeEach(async () => {
    await clearLocalData()
    beginSession('test')
  })

  afterEach(async () => {
    cleanup()
    await i18n.changeLanguage('zh')
  })

  describe('① 六大吉他阵营与真实技巧加成公式 computeSpiritCombatBuff', () => {
    it('完整定义指弹/弹唱/古典/尤克里里/贝斯/电吉他六大阵营及专属关键词与英雄技能', () => {
      expect(GUITAR_FACTION_ORDER).toEqual([
        'fingerstyle',
        'strum_vocal',
        'classical',
        'ukulele',
        'bass',
        'electric',
      ])
      expect(GUITAR_FACTIONS).toHaveLength(6)

      const names = GUITAR_FACTIONS.map((f) => `${f.name}:${f.keywordLabel}`)
      expect(names).toEqual([
        '指弹:连击',
        '弹唱:协奏',
        '古典:重奏',
        '尤克里里:轻灵',
        '贝斯:低鸣',
        '电吉他:失真',
      ])

      for (const faction of GUITAR_FACTIONS) {
        expect(GUITAR_FACTION_BY_ID[faction.id]).toBe(faction)
        expect(faction.heroPowerCost).toBe(2)
        expect(faction.coreTechniques.length).toBeGreaterThanOrEqual(3)
      }
    })

    it('按编号确定性映射 200 张琴灵卡至六大阵营，并兼容旧阵营别名', () => {
      expect(resolveSpiritGuitarFaction('spirit-001')).toBe('fingerstyle')
      expect(resolveSpiritGuitarFaction('spirit-002')).toBe('strum_vocal')
      expect(resolveSpiritGuitarFaction('spirit-003')).toBe('classical')
      expect(resolveSpiritGuitarFaction('spirit-004')).toBe('ukulele')
      expect(resolveSpiritGuitarFaction('spirit-005')).toBe('bass')
      expect(resolveSpiritGuitarFaction('spirit-006')).toBe('electric')
      expect(resolveSpiritGuitarFaction('custom-card', 'verdant')).toBe('fingerstyle')
      expect(resolveSpiritGuitarFaction('custom-card', 'ember')).toBe('strum_vocal')
      expect(resolveSpiritGuitarFaction('custom-card', 'tide')).toBe('bass')
    })

    it('根据真实技巧掌握、老师评级 D~S 及同阵营四维加点精确计算攻防与减费增益', () => {
      const card = { id: 'spirit-006', faction: 'electric', cost: 5, attack: 4, health: 5 }
      const linked = resolveSpiritLinkedTechnique(card.id)

      // 1) 无掌握、异阵营：维持基础数值
      const base = computeSpiritCombatBuff(card, {
        activeFaction: 'fingerstyle',
        allocatedStats: { rhythm: 5, steadiness: 5, intonation: 5 },
      })
      expect(base.factionId).toBe('electric')
      expect(base.isFactionMatch).toBe(false)
      expect(base.isSkillMastered).toBe(false)
      expect(base.attackBonus).toBe(0)
      expect(base.healthBonus).toBe(0)
      expect(base.costDiscount).toBe(0)
      expect(base.effectiveCost).toBe(5)
      expect(base.effectiveAttack).toBe(4)
      expect(base.effectiveHealth).toBe(5)

      // 2) 仅技巧掌握（无老师评级）：+1 攻 / +1 血
      const mastered = computeSpiritCombatBuff(card, {
        masteredTechniqueIds: [linked.id],
      })
      expect(mastered.isSkillMastered).toBe(true)
      expect(mastered.attackBonus).toBe(1)
      expect(mastered.healthBonus).toBe(1)

      // 3) 老师评级 S（+2/+2）+ 同阵营四维加点（rhythm=3 -> +2攻，steadiness=5 -> +3防，intonation=3 且高费 >=4 -> -1费）
      const empowered = computeSpiritCombatBuff(card, {
        activeFaction: 'electric',
        allocatedStats: { rhythm: 3, steadiness: 5, intonation: 3 },
        ratedTiersByTechnique: { [linked.id]: 'S' },
      })
      expect(empowered.isFactionMatch).toBe(true)
      expect(empowered.skillTier).toBe('S')
      expect(empowered.attackBonus).toBe(4) // 2 (S tier) + 2 (rhythm 3)
      expect(empowered.healthBonus).toBe(5) // 2 (S tier) + 3 (steadiness 5)
      expect(empowered.costDiscount).toBe(1)
      expect(empowered.effectiveCost).toBe(4)
      expect(empowered.effectiveAttack).toBe(8)
      expect(empowered.effectiveHealth).toBe(10)
    })
  })

  describe('② 炉石级 SpiritCardFace 渲染法力水晶、阵营纹章、攻防与技巧强化徽标', () => {
    it('完整渲染蓝宝石法力水晶、六阵营矢量纹章、传说龙冠、技巧强化翡翠徽标与三维攻防宝石', () => {
      const sampleCard: SpiritCard = {
        id: 'spirit-024',
        title: '超载摇滚狮',
        name: '超载摇滚狮',
        faction: 'electric',
        rarity: 'legendary',
        cost: 5,
        attack: 6,
        health: 5,
        abilityName: '音浪轰鸣',
        abilityText: '战吼：对敌方英雄释放高能推弦冲击。',
        flavorText: '每一记失真推弦都能点燃整座舞台。',
        artPath: '',
      }
      const linked = resolveSpiritLinkedTechnique(sampleCard.id)

      const { container } = render(
        <SpiritCardFace
          card={sampleCard}
          inDeck
          buffOptions={{
            activeFaction: 'electric',
            allocatedStats: { rhythm: 3, steadiness: 3, intonation: 3 },
            ratedTiersByTechnique: { [linked.id]: 'S' },
          }}
        />,
      )

      const cardArticle = screen.getByRole('article', { name: /鲸歌学徒 · 电吉他 · .+ · 传说/ })
      expect(cardArticle).toHaveClass('tcg-v8-card', 'tcg-v8-faction-electric', 'tcg-v8-rarity-legendary')

      // 法力水晶：原 5 费减 1 费 -> 4 费，带 is-discounted
      const manaGem = container.querySelector('.tcg-v8-mana-gem')
      expect(manaGem).toHaveClass('is-discounted')
      expect(manaGem).toHaveAttribute('title', '法力水晶消耗 4')
      expect(manaGem?.textContent).toBe('4')

      // 右上角六大阵营矢量纹章 + 阵营名称
      const factionBadge = container.querySelector('.tcg-v8-faction-badge')
      expect(factionBadge).toHaveTextContent('电吉他')
      expect(factionBadge?.querySelector('svg.tcg-v8-faction-crest-svg')).toBeTruthy()

      // 传说龙冠 + 稀有度宝石 + 已编入卡组 + 技巧强化徽标
      expect(container.querySelector('.tcg-v8-dragon-crown')).toBeTruthy()
      expect(screen.getByText('👑SSR')).toBeInTheDocument()
      expect(screen.getByText('已编入卡组')).toBeInTheDocument()
      expect(screen.getByText('⚡技巧强化 +4/+4 (-1费)')).toBeInTheDocument()
      expect(screen.getByText('【失真】')).toBeInTheDocument()

      // 底部三维攻防宝石与关联真实技巧铭牌（6+4=10 攻，5+4=9 血）
      const atkGem = container.querySelector('.tcg-v8-stat-gem.is-attack')
      const hpGem = container.querySelector('.tcg-v8-stat-gem.is-health')
      expect(atkGem).toHaveClass('is-buffed')
      expect(atkGem).toHaveAttribute('title', '音刃攻击 10')
      expect(atkGem?.textContent).toBe('10')
      expect(hpGem).toHaveClass('is-buffed')
      expect(hpGem).toHaveAttribute('title', '共鸣生命 9')
      expect(hpGem?.textContent).toBe('9')
      expect(screen.getByText(new RegExp(`关联技巧：${linked.name}`))).toBeInTheDocument()
    })

    it('卡背模式渲染原创弦星 PickStar 徽记与真实练琴口号', () => {
      const { container } = render(<SpiritCardFace back />)
      expect(screen.getByText('弦星琴灵卡')).toBeInTheDocument()
      expect(container.querySelector('.tcg-v8-card-back svg')).toBeTruthy()
    })
  })

  describe('③ FriendsPage <15 积分禁用积分赛与夺卡挑战交互', () => {
    it('当可用积分不足 15 分时锁定积分挑战赛，但允许拥有至少 1 张战卡的学员发起夺卡挑战赛', async () => {
      const startCalls: Array<Record<string, unknown>> = []

      mockApiFetch((path, method, body) => {
        if (path === '/api/v1/friends' && method === 'GET') {
          return json({ today: '2026-12-07', friends: [], together: [] })
        }
        if (path === '/api/v1/spirit-battles/lobby' && method === 'GET') {
          return json({
            myStatus: {
              points: 10,
              wagerPoints: 15,
              ownedSpiritCount: 3,
              canPointsBattle: false,
              canCaptureBattle: true,
              activeFaction: 'fingerstyle',
              factionName: '指弹',
              allocatedStats: { rhythm: 1 },
              deckCardIds: ['spirit-001', 'spirit-007', 'spirit-013'],
              deckPreview: [
                {
                  id: 'spirit-001',
                  title: '松风竹灵',
                  rarity: 'common',
                  faction: 'fingerstyle',
                  factionName: '指弹',
                  keywordLabel: '连击',
                  cost: 1,
                  attack: 2,
                  health: 2,
                },
              ],
            },
            friends: [],
            mentors: [
              {
                id: 'npc:pangda-fingerstyle',
                displayName: '胖哒·指弹守卫',
                kind: 'mentor',
                isMentor: true,
                points: 320,
                musicPower: 260,
                ownedCount: 8,
                faction: 'fingerstyle',
                factionName: '指弹',
                deckName: '指弹秘境卡组',
                tagline: '指尖连击如竹林清风！',
                deckPreview: [],
              },
            ],
            recentBattles: [],
          })
        }
        if (path === '/api/v1/spirit-battles/start' && method === 'POST') {
          startCalls.push(body)
          return json({
            battle: {
              id: 'battle-v8-001',
              opponentId: body.opponentId,
              opponentName: '胖哒·指弹守卫',
              opponentKind: 'mentor',
              stakeMode: body.stakeMode,
              wagerPoints: 15,
              status: 'ongoing',
              state: {
                turn: 1,
                activeSide: 'player',
                boardLimit: 4,
                cardsPlayedThisTurn: 0,
                playerHero: {
                  id: 'player-test',
                  name: '测试学员',
                  faction: 'fingerstyle',
                  hp: 20,
                  maxHp: 20,
                  mana: 1,
                  maxMana: 1,
                  heroPowerUsed: false,
                },
                aiHero: {
                  id: 'npc:pangda-fingerstyle',
                  name: '胖哒·指弹守卫',
                  kind: 'mentor',
                  faction: 'fingerstyle',
                  hp: 20,
                  maxHp: 20,
                  mana: 1,
                  maxMana: 1,
                  heroPowerUsed: false,
                },
                playerHand: [
                  {
                    instanceId: 'hand-1',
                    cardId: 'spirit-001',
                    title: '松风竹灵',
                    faction: 'fingerstyle',
                    rarity: 'common',
                    cost: 1,
                    attack: 2,
                    health: 2,
                    maxHealth: 2,
                  },
                ],
                playerDeckCount: 5,
                playerBoard: [],
                aiHandCount: 3,
                aiDeckCount: 5,
                aiBoard: [],
                battleLog: ['第 1 回合开始！'],
                aiTaunt: '放马过来吧！',
              },
            },
          })
        }
        return undefined
      })

      const user = userEvent.setup()
      render(<FriendsPage progress={{ ...createProgress(), points: 10 }} />)

      // 等待大厅就绪并核验 10 分余额展示
      await screen.findByText('★ 10')

      // 点击快速挑战阵营导师，弹出对局契约选择框
      await user.click(screen.getByRole('button', { name: /快速挑战阵营导师/ }))
      const dialog = await screen.findByRole('dialog', { name: /挑战 胖哒·指弹守卫/ })

      // 校验 15 积分挑战赛因积分不足被锁定且按钮 disabled
      expect(within(dialog).getByText(/当前积分不足 15 分，无法开启积分赛/)).toBeInTheDocument()
      const pointsDuelBtn = within(dialog).getByRole('button', { name: /积分不足 15 分（已锁定）/ })
      expect(pointsDuelBtn).toBeDisabled()

      // 校验夺卡挑战赛按钮可用，点击后携带 stakeMode: 'capture' 启动对局并进入战场
      const captureDuelBtn = within(dialog).getByRole('button', { name: /接受风险 · 开启夺卡挑战赛/ })
      expect(captureDuelBtn).toBeEnabled()
      await user.click(captureDuelBtn)

      expect(startCalls).toEqual([
        {
          opponentId: 'npc:pangda-fingerstyle',
          stakeMode: 'capture',
        },
      ])
      await screen.findByText(/放马过来吧/)
    })
  })

  describe('④ AiGuitarTutorPanel 快捷提问、彩色 SVG 指板渲染与转交老师', () => {
    it('点击快捷问题发起 AI 吉他助教诊断，渲染彩色 SVG 六线指板按弦图并支持一键转交老师', async () => {
      const askPayloads: Array<Record<string, unknown>> = []
      const escalatedIds: string[] = []

      mockApiFetch((path, method, body) => {
        if (path === '/api/v1/ai-tutor/history' && method === 'GET') {
          return json({ consultations: [] })
        }
        if (path === '/api/v1/ai-tutor/ask' && method === 'POST') {
          askPayloads.push(body)
          return json({
            consultation: {
              id: 'consult-c-chord-1',
              userId: 'mock-test',
              question: body.question,
              topic: body.topic,
              model: 'qwen3.8-flash',
              escalatedToTeacher: false,
              createdAt: '2026-12-07T08:30:00.000Z',
              answer: {
                summary: '一弦不响通常是因为左手食指指腹躺平碰到了 1 弦空弦。',
                steps: [
                  '1. 左手大拇指抵在琴颈后方中线，手腕微向前送出拱形空间。',
                  '2. 食指第一关节立起来垂直按住 2 弦 1 品，检查 1 弦空弦能否清脆响起。',
                ],
                chordOrFretTip: {
                  chordName: 'C',
                  title: 'C 和弦指板点位（x32010）',
                  frets: 'x32010',
                  fingerHint: '食指立直按 2 弦 1 品，留出 1 弦空弦震动空间',
                },
                practiceMicroDrill: {
                  title: 'C 和弦逐弦拨响清脆度自检',
                  minutes: 3,
                  bpm: 60,
                },
                encouragement: '手腕送出来一点点，一弦马上就清脆啦！',
              },
            },
          })
        }
        if (path === '/api/v1/ai-tutor/consult-c-chord-1/escalate' && method === 'POST') {
          escalatedIds.push('consult-c-chord-1')
          return json({
            consultation: {
              id: 'consult-c-chord-1',
              question: 'C和弦一弦总按不响怎么办？',
              topic: 'chord',
              escalatedToTeacher: true,
              createdAt: '2026-12-07T08:30:00.000Z',
            },
          })
        }
        return undefined
      })

      const onView = vi.fn()
      const user = userEvent.setup()
      render(<AiGuitarTutorPanel onView={onView} currentScoreTitle="小星星指弹版" />)

      // 点击快捷提问芯片
      const quickChip = screen.getByRole('button', { name: '🎸 C和弦一弦总按不响怎么办？' })
      await user.click(quickChip)

      expect(askPayloads).toEqual([
        {
          question: 'C和弦一弦总按不响怎么办？',
          topic: 'chord',
          context: { currentScoreTitle: '小星星指弹版' },
        },
      ])

      // 核验解答卡片、核心诊断与分步拆解
      const answerCard = await screen.findByRole('article', { name: 'AI 吉他助教解答卡片' })
      expect(within(answerCard).getByText(/一弦不响通常是因为左手食指指腹躺平/)).toBeInTheDocument()
      expect(within(answerCard).getByText(/C 和弦逐弦拨响清脆度自检/)).toBeInTheDocument()

      // 核验彩色 SVG 六线指板图（含 6E..1e 琴弦标识与彩色手指圆点）
      const chordAid = within(answerCard).getByTestId('ai-tutor-chord-aid')
      const fretboardSvg = within(chordAid).getByRole('img', { name: 'C 六线指板按弦点位图' })
      expect(fretboardSvg.tagName.toLowerCase()).toBe('svg')
      for (const strLabel of ['6E', '5A', '4D', '3G', '2B', '1e']) {
        expect(within(chordAid).getByText(strLabel)).toBeInTheDocument()
      }
      const coloredDots = chordAid.querySelectorAll('circle[fill="#0284C7"], circle[fill="#16A34A"], circle[fill="#EA580C"]')
      expect(coloredDots.length).toBe(3)

      // 点击微练习处方跳转练习室
      await user.click(within(answerCard).getByRole('button', { name: /带入练习室开练/ }))
      expect(onView).toHaveBeenCalledWith('practice')

      // 点击一键转交老师请教
      const escalateBtn = within(answerCard).getByRole('button', { name: /还是不太懂，转交老师请教/ })
      await user.click(escalateBtn)

      expect(escalatedIds).toEqual(['consult-c-chord-1'])
      const escalatedBtn = await within(answerCard).findByRole('button', { name: /已标记请老师重点指导/ })
      expect(escalatedBtn).toBeDisabled()
    })
  })
})
