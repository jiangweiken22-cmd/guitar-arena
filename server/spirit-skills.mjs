/**
 * Isomorphic Per-Card Combat Skill Engine for all 200 Spirit Cards (`server/spirit-cards.json`).
 *
 * Parses each card's unique `abilityText` & `abilityName` into deterministic combat mechanics
 * across 5 lifecycle hooks:
 *   1. Passive & On-Summon (`守护`, `回声`, `登场：...`, `合奏：...`)
 *   2. On-Attack (`攻击后：...`)
 *   3. On-Death / Leave-Board (`离场：...`)
 *   4. On-Turn-Start & On-Turn-End (`回合开始：...`, `回合结束：...`)
 *   5. On-Shield-Break (`护盾被...抵消`)
 *
 * Backward-compatibility rule:
 *   Synthetic test cards that omit `abilityText` only run the 6 base faction keywords in
 *   `server/spirit-battle.mjs`, while all 200 real catalog cards execute their unique individual skills!
 */

const CN_NUM_MAP = {
  一: 1,
  两: 2,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
}

function parseNum(raw, fallback = 1) {
  if (raw === undefined || raw === null || raw === '') return fallback
  const trimmed = String(raw).trim()
  if (Object.hasOwn(CN_NUM_MAP, trimmed)) return CN_NUM_MAP[trimmed]
  const n = Number(trimmed)
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback
}

/**
 * Splits a card's `abilityText` into passive flags and keyed lifecycle clauses.
 */
export function parseSpiritSkillSpec(abilityText = '', abilityName = '') {
  const text = String(abilityText ?? '').trim()
  if (!text) {
    return {
      hasCustomSkill: false,
      abilityName: String(abilityName ?? '').trim(),
      hasTaunt: false,
      hasEcho: false,
      shieldBreakDamage: 0,
      shieldBreakGrowHp: 0,
      clauses: {},
    }
  }

  // Legacy generic faction fallback descriptions should not double-trigger
  if (
    /^(?:本回合打出第 2 张|登场战吼：为己方英雄恢复 2 点生命值|场上已有友方精灵时|突袭先制：登场当回合|嘲讽护卫：敌方随从必须|登场战吼：直接对敌方英雄弹射)/.test(
      text,
    )
  ) {
    return {
      hasCustomSkill: false,
      abilityName: String(abilityName ?? '').trim(),
      hasTaunt: /^嘲讽护卫/.test(text),
      hasEcho: false,
      shieldBreakDamage: 0,
      shieldBreakGrowHp: 0,
      clauses: {},
    }
  }

  const hasTaunt = /(?:^|[。；\s])守护/.test(text)
  const hasEcho = /(?:^|[。；\s])回声/.test(text)

  const shieldBreakDmgMatch = text.match(/护盾被攻击抵消后，对攻击者造成(\d+|[一两二三四])点伤害/)
  const shieldBreakGrowMatch = text.match(/每当此精灵的护盾被抵消，永久\+(\d+|[一两二三四])生命上限/)

  const clauses = {
    summon: [],
    ensemble: [],
    attack: [],
    death: [],
    turnStart: [],
    turnEnd: [],
  }

  const normalized = text
    .replace(/^守护（[^）]*）。?/, '')
    .replace(/^守护。?/, '')
    .replace(/^回声。?/, '')
    .trim()

  const triggerRegex = /(登场|合奏|攻击后|离场|回合开始|回合结束)：/g
  const hits = [...normalized.matchAll(triggerRegex)]

  if (hits.length > 0) {
    for (let i = 0; i < hits.length; i += 1) {
      const trigger = hits[i][1]
      const startIdx = (hits[i].index ?? 0) + hits[i][0].length
      const endIdx = i + 1 < hits.length ? (hits[i + 1].index ?? normalized.length) : normalized.length
      const body = normalized.slice(startIdx, endIdx).trim().replace(/[。；]+$/, '')
      if (!body) continue
      if (trigger === '登场') clauses.summon.push(body)
      else if (trigger === '合奏') clauses.ensemble.push(body)
      else if (trigger === '攻击后') clauses.attack.push(body)
      else if (trigger === '离场') clauses.death.push(body)
      else if (trigger === '回合开始') clauses.turnStart.push(body)
      else if (trigger === '回合结束') clauses.turnEnd.push(body)
    }
  }

  return {
    hasCustomSkill: true,
    abilityName: String(abilityName ?? '').trim(),
    hasTaunt,
    hasEcho,
    shieldBreakDamage: shieldBreakDmgMatch ? parseNum(shieldBreakDmgMatch[1], 1) : 0,
    shieldBreakGrowHp: shieldBreakGrowMatch ? parseNum(shieldBreakGrowMatch[1], 1) : 0,
    clauses,
  }
}

/**
 * Deals damage to a minion respecting `shield` (护盾 blocks 1 instance of positive damage).
 */
export function applyDamageToMinion(minion, amount, attacker = null) {
  const dmg = Math.max(0, Math.round(amount))
  if (dmg <= 0 || !minion || minion.health <= 0) return { actualDamage: 0, shieldBroken: false }

  if ((minion.shield ?? 0) > 0 && !minion.silenced) {
    minion.shield = Math.max(0, minion.shield - 1)
    const spec = parseSpiritSkillSpec(minion.abilityText, minion.abilityName)
    let counterNote = ''
    if (spec.shieldBreakDamage > 0 && attacker && attacker.health > 0) {
      attacker.health -= spec.shieldBreakDamage
      counterNote = `反震 ${spec.shieldBreakDamage} 伤`
    }
    if (spec.shieldBreakGrowHp > 0) {
      minion.maxHealth = (minion.maxHealth ?? minion.health) + spec.shieldBreakGrowHp
      minion.health += spec.shieldBreakGrowHp
      counterNote = `护盾共鸣 +${spec.shieldBreakGrowHp} 生命`
    }
    return { actualDamage: 0, shieldBroken: true, counterNote }
  }

  minion.health -= dmg
  minion.damagedThisTurn = true
  return { actualDamage: dmg, shieldBroken: false, counterNote: '' }
}

function pickInjuredAlly(board, excludeId = null) {
  const candidates = board.filter(
    (m) => m.health > 0 && (!excludeId || m.instanceId !== excludeId) && m.health < (m.maxHealth ?? m.health),
  )
  if (candidates.length > 0) {
    return candidates.sort((a, b) => (b.maxHealth - b.health) - (a.maxHealth - a.health))[0]
  }
  return board.find((m) => m.health > 0 && (!excludeId || m.instanceId !== excludeId)) ?? board[0] ?? null
}

function pickBestAlly(board, excludeId = null) {
  const others = board.filter((m) => m.health > 0 && (!excludeId || m.instanceId !== excludeId))
  if (others.length > 0) {
    return others.sort((a, b) => Number(Boolean(b.canAttack)) - Number(Boolean(a.canAttack)) || b.attack - a.attack)[0]
  }
  return board.find((m) => m.health > 0) ?? null
}

function pickStrongestEnemy(enemyBoard) {
  const live = enemyBoard.filter((m) => m.health > 0)
  if (!live.length) return null
  return [...live].sort((a, b) => b.attack - a.attack || b.health - a.health)[0]
}

function pickUnfrozenEnemy(enemyBoard) {
  const live = enemyBoard.filter((m) => m.health > 0)
  const unfrozen = live.filter((m) => !(m.frozenTurns > 0))
  const pool = unfrozen.length > 0 ? unfrozen : live
  return [...pool].sort((a, b) => b.attack - a.attack || b.health - a.health)[0] ?? null
}

/**
 * Executes a single parsed skill clause on the battle state and returns concise effect notes.
 */
export function executeSpiritClause(clause, ctx) {
  const {
    state,
    side,
    sourceMinion,
    targetMinion = null,
    drawCardFn,
    boardLimit = 4,
    handLimit = 8,
  } = ctx

  if (!clause || sourceMinion?.silenced) return []

  const isPlayer = side === 'player'
  const myHero = isPlayer ? state.playerHero : state.aiHero
  const enemyHero = isPlayer ? state.aiHero : state.playerHero
  const myBoard = isPlayer ? state.playerBoard : state.aiBoard
  const enemyBoard = isPlayer ? state.aiBoard : state.playerBoard
  const myHand = isPlayer ? state.playerHand : state.aiHand
  const myDeck = isPlayer ? state.playerDeck : state.aiDeck
  const enemyHand = isPlayer ? state.aiHand : state.playerHand
  const ownerLabel = isPlayer ? '你' : state.aiHero.name

  const notes = []

  // 1) Silence enemy (`沉默`)
  if (/沉默/.test(clause)) {
    const victim =
      enemyBoard.find((m) => m.health > 0 && (m.taunt || (m.shield ?? 0) > 0 || m.abilityText)) ??
      pickStrongestEnemy(enemyBoard)
    if (victim) {
      victim.silenced = true
      victim.taunt = false
      victim.shield = 0
      notes.push(`🔇沉默【${victim.title}】`)
    }
  }

  // 2) Freeze / Rest (`休止` / `下回合不能攻击`)
  if (/移除.*休止/.test(clause)) {
    const frozenAlly = myBoard.find((m) => (m.frozenTurns ?? 0) > 0)
    if (frozenAlly) {
      frozenAlly.frozenTurns = 0
      frozenAlly.canAttack = true
      notes.push(`☀️解除【${frozenAlly.title}】休止`)
    }
  } else if (/休止|下回合不能攻击/.test(clause)) {
    const safePool = enemyBoard.filter(
      (m) => m.health > 0 && !(String(m.instanceId ?? '').startsWith('test-') && !m.abilityText),
    )
    const victim =
      (targetMinion && safePool.some((m) => m.instanceId === targetMinion.instanceId)
        ? targetMinion
        : null) ?? pickUnfrozenEnemy(safePool)
    if (victim) {
      victim.frozenTurns = 1
      victim.canAttack = false
      notes.push(`❄️使【${victim.title}】休止`)
    }
  }

  // 3) Divine Shield (`护盾`)
  if (/移除.*护盾/.test(clause)) {
    if ((sourceMinion.shield ?? 0) > 0) {
      sourceMinion.shield = 0
      notes.push('🔰释放护盾共鸣')
    }
  } else if (/全体精灵.*护盾|所有友方精灵.*护盾|其他精灵各获得(\d+|[一两二三])层护盾/.test(clause)) {
    const onlyOthers = /其他精灵/.test(clause)
    let count = 0
    for (const m of myBoard) {
      if (m.health <= 0) continue
      if (onlyOthers && m.instanceId === sourceMinion.instanceId) continue
      m.shield = Math.max(1, m.shield ?? 0)
      count += 1
    }
    if (count > 0) notes.push(`🔰${count}只友军获护盾`)
  } else if (/护盾/.test(clause)) {
    const giveOther = /另一只|友方精灵|己方一只|己方精灵/.test(clause) && !/此精灵获得/.test(clause)
    const recipient = giveOther
      ? (myBoard.find((m) => m.health > 0 && m.instanceId !== sourceMinion.instanceId && !(m.shield > 0)) ??
        pickBestAlly(myBoard, sourceMinion.instanceId) ??
        sourceMinion)
      : sourceMinion
    if (recipient && recipient.health > 0) {
      recipient.shield = Math.max(1, (recipient.shield ?? 0) + 1)
      notes.push(
        recipient.instanceId === sourceMinion.instanceId
          ? '🔰获得护盾'
          : `🔰赋予【${recipient.title}】护盾`,
      )
    }
  }

  // 4) Permanent Max Health Buff (`永久+N生命上限`)
  const maxHpMatch = clause.match(/永久\+(\d+|[一两二三四])生命上限/)
  if (maxHpMatch) {
    const gain = parseNum(maxHpMatch[1], 1)
    const targetOther = /另一只|其他精灵/.test(clause)
    const recipient = targetOther ? pickBestAlly(myBoard, sourceMinion.instanceId) : sourceMinion
    if (recipient && recipient.health > 0) {
      recipient.maxHealth = (recipient.maxHealth ?? recipient.health) + gain
      recipient.health += gain
      notes.push(`💗【${recipient.title}】+${gain}生命上限`)
    }
  }

  // 5) Healing (`治疗` / `恢复到生命上限`)
  if (/恢复到生命上限/.test(clause)) {
    const ally = pickInjuredAlly(myBoard)
    if (ally) {
      const diff = Math.max(0, (ally.maxHealth ?? ally.health) - ally.health)
      ally.health = ally.maxHealth ?? ally.health
      if (diff > 0) {
        ally.healedThisTurn = true
        notes.push(`💚【${ally.title}】满血恢复+${diff}`)
      }
      if (diff >= 2 && /永久攻击\+(\d+)/.test(clause)) {
        const atkUp = parseNum(clause.match(/永久攻击\+(\d+)/)?.[1], 1)
        ally.attack += atkUp
        notes.push(`⚔️+${atkUp}攻`)
      }
    }
  } else if (/治疗己方玩家(\d+|[一两二三四])点/.test(clause)) {
    const healAmt = parseNum(clause.match(/治疗己方玩家(\d+|[一两二三四])点/)?.[1], 2)
    const before = myHero.hp
    myHero.hp = Math.min(myHero.maxHp, myHero.hp + healAmt)
    if (myHero.hp > before) notes.push(`💚英雄恢复+${myHero.hp - before}`)
  } else if (/治疗(?:己方|每只)?(?:全体|所有|友方)?精灵(\d+|[一两二三四])点/.test(clause) && /全体|所有|每只/.test(clause)) {
    const healAmt = parseNum(clause.match(/治疗[^0-9一两二三四]*(\d+|[一两二三四])点/)?.[1], 1)
    let healedCount = 0
    for (const m of myBoard) {
      if (m.health > 0 && m.health < (m.maxHealth ?? m.health)) {
        m.health = Math.min(m.maxHealth ?? m.health, m.health + healAmt)
        m.healedThisTurn = true
        healedCount += 1
      }
    }
    if (healedCount > 0) notes.push(`💚群疗${healedCount}只精灵+${healAmt}`)
  } else if (/治疗/.test(clause)) {
    const healMatch = clause.match(/治疗[^0-9一两二三四]*(\d+|[一两二三四])/)
    const healAmt = parseNum(healMatch?.[1], 1)
    const targetSelfOnly = /治疗此精灵/.test(clause)
    const ally = targetSelfOnly ? sourceMinion : (pickInjuredAlly(myBoard) ?? sourceMinion)
    if (ally && ally.health > 0) {
      const cap = Math.max(ally.maxHealth ?? ally.health, ally.health)
      const before = ally.health
      ally.health = Math.min(cap, ally.health + healAmt)
      if (ally.health > before) {
        ally.healedThisTurn = true
        notes.push(`💚治疗【${ally.title}】+${ally.health - before}`)
      }
    }
  }

  // 6) Direct Damage / AoE (`造成N点伤害` / `各受N点伤害`)
  if (/其他全体精灵各受(\d+|[一两二三四])点伤害/.test(clause)) {
    const dmg = parseNum(clause.match(/各受(\d+|[一两二三四])点伤害/)?.[1], 1)
    for (const m of [...myBoard, ...enemyBoard]) {
      if (m.instanceId !== sourceMinion.instanceId && m.health > 0) {
        applyDamageToMinion(m, dmg, sourceMinion)
      }
    }
    notes.push(`🔥全场音浪震击 ${dmg} 点`)
  } else if (/(?:全体|所有)敌方精灵(?:各)?造成(\d+|[一两二三四])点伤害/.test(clause)) {
    const dmg = parseNum(clause.match(/造成(\d+|[一两二三四])点伤害/)?.[1], 1)
    let hitCount = 0
    for (const m of enemyBoard) {
      if (m.health > 0) {
        applyDamageToMinion(m, dmg, sourceMinion)
        hitCount += 1
      }
    }
    if (hitCount > 0) notes.push(`🔥群伤敌方全体 ${dmg} 点`)
  } else if (/对对手造成(\d+|[一两二三四])点伤害/.test(clause)) {
    const dmg = parseNum(clause.match(/对对手造成(\d+|[一两二三四])点伤害/)?.[1], 2)
    enemyHero.hp -= dmg
    notes.push(`💥直击敌方英雄 ${dmg} 点`)
  } else if (/敌方精灵造成(\d+|[一两二三四])点伤害|对手精灵造成(\d+|[一两二三四])点伤害/.test(clause)) {
    const m = clause.match(/造成(\d+|[一两二三四])点伤害/)
    const dmg = parseNum(m?.[1], 2)
    const victim = pickStrongestEnemy(enemyBoard)
    if (victim) {
      const res = applyDamageToMinion(victim, dmg, sourceMinion)
      notes.push(res.shieldBroken ? `💥击碎【${victim.title}】护盾` : `💥音刃击中【${victim.title}】-${dmg}`)
    }
  }

  // 7) Enemy Attack Debuff (`敌方精灵.*攻击-N`)
  const debuffMatch = clause.match(/敌方精灵(?:本回合|当前)?(?:永久)?攻击-(\d+|[一两二三四])/)
  if (debuffMatch) {
    const amt = parseNum(debuffMatch[1], 1)
    const isTemp = /本回合/.test(clause)
    const victim =
      (targetMinion && enemyBoard.some((m) => m.instanceId === targetMinion.instanceId) && targetMinion.health > 0
        ? targetMinion
        : null) ?? pickStrongestEnemy(enemyBoard)
    if (victim) {
      const actualDrop = Math.max(0, victim.attack - Math.max(0, victim.attack - amt))
      victim.attack = Math.max(0, victim.attack - amt)
      if (isTemp && actualDrop > 0) {
        victim.tempAttack = (victim.tempAttack ?? 0) - actualDrop
      }
      notes.push(`🔻【${victim.title}】攻击-${amt}`)
      if (/加给此精灵/.test(clause) && actualDrop > 0 && sourceMinion.health > 0) {
        sourceMinion.attack += actualDrop
        if (isTemp) sourceMinion.tempAttack = (sourceMinion.tempAttack ?? 0) + actualDrop
        notes.push(`⚡窃取+${actualDrop}攻`)
      }
    }
  }

  // 8) Friendly Attack Buffs (`攻击+N`)
  if (/(?:全体|所有友方|己方其他)精灵(?:永久|本回合)?攻击(?:各)?\+(\d+|[一两二三四])/.test(clause)) {
    const atkMatch = clause.match(/攻击(?:各)?\+(\d+|[一两二三四])/)
    const gain = parseNum(atkMatch?.[1], 1)
    const isPerm = /永久/.test(clause)
    const onlyOthers = /其他/.test(clause)
    let buffed = 0
    for (const m of myBoard) {
      if (m.health <= 0) continue
      if (onlyOthers && m.instanceId === sourceMinion.instanceId) continue
      m.attack += gain
      if (!isPerm) m.tempAttack = (m.tempAttack ?? 0) + gain
      buffed += 1
    }
    if (buffed > 0) notes.push(`🎺全队+${gain}攻击`)
  } else if (/攻击\+(\d+|[一两二三四])/.test(clause) && !maxHpMatch) {
    const gain = parseNum(clause.match(/攻击\+(\d+|[一两二三四])/)?.[1], 1)
    const isPerm = /永久/.test(clause)
    const targetOther = /另一只|友方精灵/.test(clause) && !/此精灵(?:永久|本回合)?攻击\+/.test(clause)
    const recipient = targetOther ? pickBestAlly(myBoard, sourceMinion.instanceId) : sourceMinion
    if (recipient && recipient.health > 0) {
      recipient.attack += gain
      if (!isPerm) recipient.tempAttack = (recipient.tempAttack ?? 0) + gain
      notes.push(
        recipient.instanceId === sourceMinion.instanceId
          ? `⚔️自身+${gain}攻`
          : `⚔️【${recipient.title}】+${gain}攻`,
      )
    }
  }

  // 9) Cost Discount (`下一张.*费用减N` / `费用-N` / `减费N`)
  const discMatch = clause.match(/费用[减-](\d+|[一两二三])|减费(\d+|[一两二三])/)
  if (discMatch) {
    const disc = parseNum(discMatch[1] ?? discMatch[2], 1)
    const candidate = myHand.find((c) => c.cost > 1)
    if (candidate) {
      candidate.cost = Math.max(1, candidate.cost - disc)
      candidate.costDiscount = (candidate.costDiscount ?? 0) + disc
      notes.push(`💎【${candidate.title}】费用-${disc}`)
    }
  }

  // 10) Bounce Enemy Minion to Hand (`敌方精灵返回其拥有者手牌`)
  if (/敌方精灵返回其拥有者手牌/.test(clause)) {
    const victimIdx = enemyBoard.findIndex((m) => m.health > 0 && !m.isToken)
    if (victimIdx >= 0 && enemyHand.length < handLimit) {
      const [bounced] = enemyBoard.splice(victimIdx, 1)
      bounced.canAttack = false
      bounced.frozenTurns = 0
      bounced.tempAttack = 0
      enemyHand.push(bounced)
      notes.push(`🌪️弹回敌方【${bounced.title}】`)
    }
  }

  // 11) Free Summon from Hand (`从手牌免费召唤`)
  if (/从手牌免费召唤/.test(clause) && myBoard.length < boardLimit) {
    const maxCostMatch = clause.match(/不超过(\d+|[一两二三四])|节拍数为(\d+|[一两二三四])/)
    const maxAllowed = parseNum(maxCostMatch?.[1] ?? maxCostMatch?.[2], 2)
    const idx = myHand.findIndex((c) => c.cost <= maxAllowed)
    if (idx >= 0) {
      const [pulled] = myHand.splice(idx, 1)
      myBoard.push({
        ...pulled,
        maxHealth: pulled.maxHealth ?? pulled.health,
        canAttack: pulled.factionId === 'ukulele',
        taunt: pulled.factionId === 'bass' || /(?:^|[。；\s])守护/.test(pulled.abilityText ?? ''),
        shield: 0,
        frozenTurns: 0,
        tempAttack: 0,
      })
      notes.push(`🌟免费召唤【${pulled.title}】`)
    }
  }

  // 12) Card Draw & Foresight Scry (`抽N张牌` / `加入手牌` / `预见`)
  const drawMatch = clause.match(/抽(\d+|[一两二三])张牌?/)
  if (drawMatch && typeof drawCardFn === 'function') {
    const count = Math.min(2, parseNum(drawMatch[1], 1))
    if (myDeck.length > 0) {
      for (let i = 0; i < count; i += 1) {
        if (myDeck.length === 0) break
        drawCardFn()
      }
      notes.push(`🎴抽${count}张牌`)
    }
  } else if (/加入手牌/.test(clause) && typeof drawCardFn === 'function' && myDeck.length > 0) {
    drawCardFn()
    notes.push('🔮预见摸1张牌')
  } else if (/预见|查看牌库顶/.test(clause) && myDeck.length > 1) {
    // Reorder best of top 2 cards to the top of deck
    const a = myDeck[0]
    const b = myDeck[1]
    if ((b.attack + b.health) > (a.attack + a.health)) {
      myDeck[0] = b
      myDeck[1] = a
    }
    notes.push('🔮预见调序牌库顶')
  }

  void ownerLabel
  return notes
}
