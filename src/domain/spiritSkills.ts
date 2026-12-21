import type { SpiritCard } from '../lib/api/spiritCards'

/**
 * Frontend Graphical Skill Chip & L1/L2 Progressive Disclosure Parser.
 *
 * Converts every Spirit Card's `abilityText` and `abilityName` into 1-3 ultra-concise,
 * color-coded graphical skill pills for L1 card faces, deck tags, and board minions,
 * keeping L1 visual & fun while exposing complete rules in L2 popovers/modals.
 */

export type SpiritSkillChipTone =
  | 'guard'
  | 'shield'
  | 'freeze'
  | 'heal'
  | 'damage'
  | 'buff'
  | 'debuff'
  | 'draw'
  | 'mana'
  | 'echo'

export type SpiritSkillChip = {
  id: string
  icon: string
  label: string
  tone: SpiritSkillChipTone
  triggerLabel?: string
}

const CN_NUM: Record<string, number> = {
  一: 1,
  两: 2,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
}

function toNum(raw: string | undefined, fallback = 1): number {
  if (!raw) return fallback
  if (CN_NUM[raw] !== undefined) return CN_NUM[raw]
  const n = Number(raw)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback
}

export function detectSkillTriggerBadge(
  abilityText: string,
  english = false,
): { icon: string; label: string } | null {
  const t = (abilityText ?? '').trim()
  if (!t) return null
  if (/离场：/.test(t)) return { icon: '💀', label: english ? 'Deathrattle' : '离场' }
  if (/攻击后：/.test(t)) return { icon: '⚔️', label: english ? 'On Attack' : '攻击' }
  if (/回合开始：/.test(t)) return { icon: '🌅', label: english ? 'Turn Start' : '每回合' }
  if (/回合结束：/.test(t)) return { icon: '🌙', label: english ? 'Turn End' : '回合末' }
  if (/合奏：/.test(t) && !/登场：/.test(t)) return { icon: '🎶', label: english ? 'Ensemble' : '合奏' }
  if (/登场：/.test(t)) return { icon: '✨', label: english ? 'Battlecry' : '登场' }
  return null
}

export function hasDeathrattleSkill(abilityText?: string): boolean {
  return Boolean(abilityText && /离场：/.test(abilityText))
}

export function hasInnateTauntSkill(abilityText?: string): boolean {
  return Boolean(abilityText && /(?:^|[。；\s])守护/.test(abilityText))
}

/**
 * Extracts 1-3 crisp graphical skill chips (4-6 chars each) from a card's unique `abilityText`.
 */
export function summarizeSpiritSkillChips(
  card: Pick<SpiritCard, 'id' | 'abilityName' | 'abilityText' | 'faction'>,
  english = false,
  maxChips = 3,
): SpiritSkillChip[] {
  const text = (card.abilityText ?? '').trim()
  const chips: SpiritSkillChip[] = []
  const push = (chip: SpiritSkillChip) => {
    if (chips.length < maxChips && !chips.some((c) => c.id === chip.id)) {
      chips.push(chip)
    }
  }

  if (!text) return chips

  const trigger = detectSkillTriggerBadge(text, english)
  const trigPrefix =
    trigger && trigger.label !== '登场' && trigger.label !== 'Battlecry'
      ? `${trigger.label}·`
      : ''

  // 1) Passive Guard / Taunt
  if (/(?:^|[。；\s])守护/.test(text)) {
    push({
      id: 'guard',
      icon: '🛡️',
      label: english ? 'Guard' : '守护',
      tone: 'guard',
    })
  }

  // 2) Divine Shield (`护盾`)
  if (/护盾/.test(text) && !/移除.*护盾/.test(text)) {
    const all = /全体|其他精灵各/.test(text)
    push({
      id: 'shield',
      icon: '🔰',
      label: english ? (all ? 'Team Shield' : 'Shield') : all ? `${trigPrefix}群盾` : `${trigPrefix}护盾`,
      tone: 'shield',
    })
  }

  // 3) Freeze / Rest (`休止` / `不能攻击`)
  if ((/休止|下回合不能攻击/.test(text)) && !/移除.*休止/.test(text)) {
    push({
      id: 'freeze',
      icon: '❄️',
      label: english ? 'Rest' : `${trigPrefix}休止`,
      tone: 'freeze',
    })
  }

  // 4) Silence (`沉默`)
  if (/沉默/.test(text)) {
    push({
      id: 'silence',
      icon: '🔇',
      label: english ? 'Silence' : `${trigPrefix}沉默`,
      tone: 'debuff',
    })
  }

  // 5) Direct Damage / AoE (`伤害`)
  if (/(?:全体|所有)敌方精灵.*造成(\d+|[一两二三四])点伤害|其他全体精灵各受(\d+|[一两二三四])点伤害/.test(text)) {
    const m = text.match(/(?:造成|各受)(\d+|[一两二三四])点伤害/)
    const n = toNum(m?.[1], 1)
    push({
      id: 'aoe',
      icon: '🔥',
      label: english ? `AoE ${n}` : `${trigPrefix}群伤${n}`,
      tone: 'damage',
    })
  } else if (/造成(\d+|[一两二三四])点.*伤害|造成等于/.test(text)) {
    const m = text.match(/造成(\d+|[一两二三四])点/)
    const n = toNum(m?.[1], 2)
    push({
      id: 'dmg',
      icon: '💥',
      label: english ? `Deal ${n}` : `${trigPrefix}直伤${n}`,
      tone: 'damage',
    })
  }

  // 6) Healing & Max HP (`治疗` / `+N生命上限`)
  const maxHpM = text.match(/永久\+(\d+|[一两二三四])生命上限/)
  if (maxHpM) {
    const n = toNum(maxHpM[1], 1)
    push({
      id: 'maxhp',
      icon: '💗',
      label: english ? `+${n} MaxHP` : `${trigPrefix}+${n}血限`,
      tone: 'heal',
    })
  } else if (/恢复到生命上限/.test(text)) {
    push({
      id: 'fullheal',
      icon: '💚',
      label: english ? 'Full Heal' : `${trigPrefix}满血`,
      tone: 'heal',
    })
  } else if (/治疗/.test(text)) {
    const m = text.match(/治疗[^0-9一两二三四]*(\d+|[一两二三四])/)
    const n = toNum(m?.[1], 1)
    const all = /全体|所有|每只/.test(text)
    push({
      id: 'heal',
      icon: '💚',
      label: english ? (all ? `Team +${n}HP` : `Heal +${n}`) : all ? `${trigPrefix}群疗+${n}` : `${trigPrefix}疗愈+${n}`,
      tone: 'heal',
    })
  }

  // 7) Enemy Attack Debuff (`攻击-N`)
  const debuffM = text.match(/敌方精灵(?:本回合|当前)?(?:永久)?攻击-(\d+|[一两二三四])/)
  if (debuffM) {
    const n = toNum(debuffM[1], 1)
    push({
      id: 'debuff',
      icon: '🔻',
      label: english ? `-${n} Enemy ATK` : `${trigPrefix}降攻-${n}`,
      tone: 'debuff',
    })
  }

  // 8) Friendly Attack Buff (`攻击+N`)
  const atkBuffM = text.match(/攻击(?:各)?\+(\d+|[一两二三四])/)
  if (atkBuffM) {
    const n = toNum(atkBuffM[1], 1)
    const all = /全体|所有友方|其他精灵/.test(text)
    push({
      id: 'atkbuff',
      icon: all ? '🎺' : '⚔️',
      label: english ? (all ? `Team +${n}ATK` : `+${n} ATK`) : all ? `${trigPrefix}全队+${n}攻` : `${trigPrefix}+${n}攻`,
      tone: 'buff',
    })
  }

  // 9) Cost Discount / Free Summon (`费用减N` / `免费召唤`)
  const discM = text.match(/费用[减-](\d+|[一两二三])|减费(\d+|[一两二三])/)
  if (/免费召唤/.test(text)) {
    push({
      id: 'freesummon',
      icon: '🌟',
      label: english ? 'Free Summon' : `${trigPrefix}免召`,
      tone: 'mana',
    })
  } else if (discM) {
    const n = toNum(discM[1] ?? discM[2], 1)
    push({
      id: 'discount',
      icon: '💎',
      label: english ? `-${n} Cost` : `减${n}费`,
      tone: 'mana',
    })
  }

  // 10) Bounce (`返回...手牌`)
  if (/敌方精灵返回其拥有者手牌|双方各将自己场上/.test(text)) {
    push({
      id: 'bounce',
      icon: '🌪️',
      label: english ? 'Bounce' : `${trigPrefix}弹回`,
      tone: 'debuff',
    })
  }

  // 11) Draw & Foresight (`抽N张` / `加入手牌` / `预见`)
  const drawM = text.match(/抽(\d+|[一两二三])张/)
  if (drawM) {
    const n = toNum(drawM[1], 1)
    push({
      id: 'draw',
      icon: '🎴',
      label: english ? `Draw ${n}` : `${trigPrefix}抽${n}牌`,
      tone: 'draw',
    })
  } else if (/加入手牌|预见|查看牌库顶/.test(text)) {
    push({
      id: 'scry',
      icon: '🔮',
      label: english ? 'Foresight' : `${trigPrefix}预见`,
      tone: 'draw',
    })
  }

  // 12) Echo / Copy fallback (`回声` / `复制`)
  if (chips.length === 0) {
    if (/复制/.test(text)) {
      push({
        id: 'copy',
        icon: '🪞',
        label: english ? 'Mimic' : '复制战吼',
        tone: 'echo',
      })
    } else if (card.abilityName) {
      push({
        id: 'named',
        icon: trigger?.icon ?? '✨',
        label: card.abilityName.slice(0, 6),
        tone: 'echo',
      })
    }
  }

  return chips
}
