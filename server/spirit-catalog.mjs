/** Immutable, pre-generated spirit cards. No runtime image generation or AI calls. */
import { readFileSync } from 'node:fs'

export const SPIRIT_DRAW_PRICE = 50
export const SPIRIT_RARITY_WEIGHTS = Object.freeze({ common: 70, rare: 22, special: 7, legendary: 1 })
export const SPIRIT_DUPLICATE_POINTS = Object.freeze({ common: 10, rare: 15, special: 20, legendary: 25 })
const ID = /^[a-z0-9][a-z0-9_-]{0,59}$/
let cached

export function validateSpiritCatalog(value) {
  const invalid = (message) => { throw new Error('Invalid spirit catalog: ' + message) }
  if (!value || typeof value !== 'object' || !ID.test(value.version ?? '')) invalid('version')
  if (!ID.test(value.rulesVersion ?? '')) invalid('rulesVersion')
  if (!Array.isArray(value.cards) || value.cards.length !== 200) invalid('exactly 200 cards required')
  const ids = new Set()
  const counts = Object.fromEntries(Object.keys(SPIRIT_RARITY_WEIGHTS).map((rarity) => [rarity, 0]))
  const cards = value.cards.map((card) => {
    if (!card || !ID.test(card.id ?? '') || ids.has(card.id)) invalid('unique card id')
    ids.add(card.id)
    for (const [key, limit] of [['title', 60], ['faction', 60], ['abilityId', 60], ['abilityText', 300], ['flavorText', 200]]) {
      if (typeof card[key] !== 'string' || !card[key].trim() || card[key].length > limit) invalid(card.id + '.' + key)
    }
    if (!Object.hasOwn(SPIRIT_RARITY_WEIGHTS, card.rarity)) invalid(card.id + '.rarity')
    for (const [key, min, max] of [['cost', 0, 10], ['attack', 0, 20], ['health', 1, 30]]) {
      if (!Number.isSafeInteger(card[key]) || card[key] < min || card[key] > max) invalid(card.id + '.' + key)
    }
    if (typeof card.artPath !== 'string' || !/^\/assets\/[a-zA-Z0-9/_-]+\.(?:png|webp|jpe?g)$/.test(card.artPath) || card.artPath.includes('..')) invalid(card.id + '.artPath')
    counts[card.rarity]++
    return Object.freeze({ ...card })
  })
  if (Object.values(counts).some((count) => count === 0)) invalid('every rarity needs cards')
  return Object.freeze({ ...value, cards: Object.freeze(cards), counts: Object.freeze(counts) })
}

export function getSpiritCatalog() {
  // ponytail: release file is immutable; restart when publishing a new catalog.
  return cached ??= validateSpiritCatalog(JSON.parse(readFileSync(new URL('./spirit-cards.json', import.meta.url), 'utf8')))
}

export function spiritDrawInfo(catalog = getSpiritCatalog()) {
  return {
    price: SPIRIT_DRAW_PRICE,
    rarityProbabilities: Object.fromEntries(Object.entries(SPIRIT_RARITY_WEIGHTS).map(([rarity, weight]) => [rarity, weight / 100])),
    duplicatePoints: SPIRIT_DUPLICATE_POINTS,
    duplicatePolicy: '同名卡保留一张收藏，重复卡按稀有度返还积分；已收藏卡可按组牌规则打印。',
    cardsPerRarity: catalog.counts,
  }
}

/** First select rarity, then uniformly select a card within that rarity. */
export function rollSpiritCard(catalog, randomInt) {
  let roll = randomInt(0, 100)
  if (!Number.isInteger(roll) || roll < 0 || roll >= 100) throw new Error('Invalid random rarity result')
  let rarity
  for (const [candidate, weight] of Object.entries(SPIRIT_RARITY_WEIGHTS)) {
    if (roll < weight) { rarity = candidate; break }
    roll -= weight
  }
  const pool = catalog.cards.filter((card) => card.rarity === rarity)
  const index = randomInt(0, pool.length)
  if (!Number.isInteger(index) || index < 0 || index >= pool.length) throw new Error('Invalid random card result')
  return pool[index]
}
