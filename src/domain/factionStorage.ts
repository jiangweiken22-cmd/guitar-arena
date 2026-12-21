import { GUITAR_FACTION_ORDER, type GuitarFactionId } from './factions'

export const ACTIVE_FACTION_EVENT = 'tingxian:active-faction-changed'

const CANONICAL_PREFIX = 'tingxian-active-faction:'
const LEGACY_PREFIX = 'tingxian-spirit-faction:'

function normalizeUserKey(username?: string | null): string {
  const trimmed = String(username ?? '').trim()
  return trimmed || 'guest'
}

export function isValidGuitarFactionId(value: unknown): value is GuitarFactionId {
  return typeof value === 'string' && (GUITAR_FACTION_ORDER as readonly string[]).includes(value)
}

/**
 * Single source of truth for active Guitar Faction persistence across
 * SettingsPage, SpiritCardsHub, Growth, and Skills.
 * Transparently migrates legacy `tingxian-spirit-faction:` entries.
 */
export function readActiveFaction(username?: string | null): GuitarFactionId | null {
  if (typeof window === 'undefined' || !window.localStorage) return null
  const key = normalizeUserKey(username)
  const canonicalKey = `${CANONICAL_PREFIX}${key}`
  const legacyKey = `${LEGACY_PREFIX}${key}`
  try {
    const raw = window.localStorage.getItem(canonicalKey)
    if (isValidGuitarFactionId(raw)) return raw
    const legacy = window.localStorage.getItem(legacyKey)
    if (isValidGuitarFactionId(legacy)) {
      window.localStorage.setItem(canonicalKey, legacy)
      window.localStorage.removeItem(legacyKey)
      return legacy
    }
  } catch {
    // Ignore storage quota or sandbox restrictions
  }
  return null
}

export function writeActiveFaction(username: string | null | undefined, factionId: GuitarFactionId): void {
  if (!isValidGuitarFactionId(factionId)) return
  const key = normalizeUserKey(username)
  if (typeof window !== 'undefined' && window.localStorage) {
    try {
      window.localStorage.setItem(`${CANONICAL_PREFIX}${key}`, factionId)
      window.localStorage.removeItem(`${LEGACY_PREFIX}${key}`)
    } catch {
      // Ignore storage errors
    }
  }
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    try {
      window.dispatchEvent(new CustomEvent(ACTIVE_FACTION_EVENT, { detail: { username: key, factionId } }))
    } catch {
      // Ignore CustomEvent issues in constrained environments
    }
  }
}

export function subscribeActiveFaction(
  username: string | null | undefined,
  onChange: (factionId: GuitarFactionId) => void,
): () => void {
  if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') {
    return () => {}
  }
  const key = normalizeUserKey(username)
  const handleCustom = (ev: Event) => {
    const detail = (ev as CustomEvent<{ username?: string; factionId?: unknown }>).detail
    if (!detail || !isValidGuitarFactionId(detail.factionId)) return
    if (detail.username && detail.username !== key) return
    onChange(detail.factionId)
  }
  const handleStorage = (ev: StorageEvent) => {
    if (ev.key !== `${CANONICAL_PREFIX}${key}`) return
    if (isValidGuitarFactionId(ev.newValue)) onChange(ev.newValue)
  }
  window.addEventListener(ACTIVE_FACTION_EVENT, handleCustom)
  window.addEventListener('storage', handleStorage)
  return () => {
    window.removeEventListener(ACTIVE_FACTION_EVENT, handleCustom)
    window.removeEventListener('storage', handleStorage)
  }
}

export type UnifiedAllocatedStats = {
  intonation: number
  rhythm: number
  steadiness: number
  courage: number
  expression: number
}

/**
 * Merges local ProgressState.allocatedStats and cloud spirit profile stats via per-stat max,
 * unifying `courage` (frontend) and `expression` (backend) so cloud zero-defaults never wipe local points.
 */
export function mergeAllocatedStats(
  local?: Record<string, number> | null,
  cloud?: Record<string, number> | null,
): UnifiedAllocatedStats {
  const num = (obj: Record<string, number> | null | undefined, k: string) => {
    const v = Number(obj?.[k] ?? 0)
    return Number.isFinite(v) && v > 0 ? Math.floor(v) : 0
  }
  const intonation = Math.max(num(local, 'intonation'), num(cloud, 'intonation'))
  const rhythm = Math.max(num(local, 'rhythm'), num(cloud, 'rhythm'))
  const steadiness = Math.max(num(local, 'steadiness'), num(cloud, 'steadiness'))
  const courageExpr = Math.max(
    num(local, 'courage'),
    num(local, 'expression'),
    num(cloud, 'courage'),
    num(cloud, 'expression'),
  )
  return {
    intonation,
    rhythm,
    steadiness,
    courage: courageExpr,
    expression: courageExpr,
  }
}

/** Integer hero power empowerment bonus derived from courage/expression points (+1 per 3 pts, max +3). */
export function computeHeroPowerBonus(stats?: Record<string, number> | null): number {
  const raw = Math.max(Number(stats?.courage ?? 0), Number(stats?.expression ?? 0))
  if (!Number.isFinite(raw) || raw <= 0) return 0
  return Math.min(3, Math.floor(raw / 3))
}
