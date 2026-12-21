import { apiFetch, ApiError } from './client'
import type { ApiDeps } from './practice'

export type DailyKnowledgeCardStatus = 'queued' | 'generating' | 'ready' | 'failed'

export type DailyKnowledgeCardQualification = {
  status: 'qualified' | 'pending' | 'legacy-unverified'
  code?: string
  version?: 1 | 2
  completionId?: string
  checkinId?: string
  sessionIds?: string[]
  timezone?: string
  completedAt?: string
  cardDate?: string
  cardTimezone?: string
  rewardDate?: string | null
  rewardTimezone?: string | null
}

export type DailyKnowledgeSourceReference = {
  id: string
  url: string
  title: Record<'zh-CN' | 'en', string>
  publisher: Record<'zh-CN' | 'en', string>
  verifiedAt: string
  evidenceId: string
  captureSha256: string
}

export type DailyKnowledgeTopic = {
  id: string
  category?: string
  title: string
  verifiedFact: string
  childFriendlyExplanation: string
  sourceNote?: string
  sourceReferences?: DailyKnowledgeSourceReference[]
  safeExamples?: string[]
  copyVersion?: number
  practiceTip?: string
  /** Frozen English, including reviewed catalog copy for researched topics. */
  translations?: Partial<Record<'en', {
    title?: string
    verifiedFact?: string
    childFriendlyExplanation?: string
    practiceTip?: string
    sourceHash?: string
    language?: string
    modelVersion?: string
    sourceNote?: string
    characterNames?: string[]
  }>>
}

export type DailyKnowledgeCharacter = {
  id: string
  name: string
  role: 'protagonist' | 'companion' | 'guest'
  source?: string
}

export type DailyKnowledgeCardView = {
  id: string
  date: string
  topic: DailyKnowledgeTopic
  characters: DailyKnowledgeCharacter[]
  status: DailyKnowledgeCardStatus
  generationAvailability?: { enabled: boolean; code?: string }
  qualification?: DailyKnowledgeCardQualification
  imageMimeType: string | null
  width: number | null
  height: number | null
  isFavorite: boolean
  retryCount: number
  errorCode?: string
  errorMessage?: string
  createdAt: string
  updatedAt: string
}

type WriteOptions = ApiDeps & { idempotencyKey?: string }

/** Canonical endpoint for the replacement daily-card domain. */
const DAILY_CARDS_PATH = '/daily-cards'

/** GET /daily-cards/:date; 404 means today's card has not been reserved. */
export async function fetchDailyKnowledgeCard(date: string, deps: ApiDeps = {}): Promise<DailyKnowledgeCardView | null> {
  try {
    const result = await apiFetch<{ card: DailyKnowledgeCardView }>(`${DAILY_CARDS_PATH}/${encodeURIComponent(date)}`, deps)
    return result.card
  } catch (error) {
    // No row is the normal pre-check-in state; keep all other API failures visible.
    if (error instanceof ApiError && error.status === 404) return null
    throw error
  }
}

/** GET /daily-cards?limit=: newest-first history. */
export async function listDailyKnowledgeCards(input: { limit?: number } = {}, deps: ApiDeps = {}): Promise<DailyKnowledgeCardView[]> {
  const query = input.limit ? `?limit=${encodeURIComponent(String(input.limit))}` : ''
  const result = await apiFetch<{ cards: DailyKnowledgeCardView[] }>(`${DAILY_CARDS_PATH}${query}`, deps)
  return result.cards
}

/** GET /daily-cards/cards/:id for polling after generation/retry. */
export async function fetchDailyKnowledgeCardById(cardId: string, deps: ApiDeps = {}): Promise<DailyKnowledgeCardView> {
  const result = await apiFetch<{ card: DailyKnowledgeCardView }>(`${DAILY_CARDS_PATH}/cards/${encodeURIComponent(cardId)}`, deps)
  return result.card
}

/** POST /daily-cards/cards/:id/favorite. */
export async function setDailyKnowledgeCardFavorite(
  cardId: string,
  favorite: boolean,
  options: WriteOptions = {},
): Promise<DailyKnowledgeCardView> {
  const result = await apiFetch<{ card: DailyKnowledgeCardView }>(`${DAILY_CARDS_PATH}/cards/${encodeURIComponent(cardId)}/favorite`, {
    method: 'POST',
    body: { favorite },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
  return result.card
}

/** POST /daily-cards/cards/:id/generate; used for an explicit retry. */
export async function generateDailyKnowledgeCard(
  cardId: string,
  options: WriteOptions = {},
): Promise<{ status: DailyKnowledgeCardStatus | 409; card: DailyKnowledgeCardView; errorCode?: string }> {
  return apiFetch(`${DAILY_CARDS_PATH}/cards/${encodeURIComponent(cardId)}/generate`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/** POST /daily-cards/cards/:id/translate; server caches by source hash. */
export function translateDailyKnowledgeCard(cardId: string, options: WriteOptions = {}): Promise<{ card: DailyKnowledgeCardView; cached?: boolean }> {
  return apiFetch(`${DAILY_CARDS_PATH}/cards/${encodeURIComponent(cardId)}/translate`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/** Private image endpoint; browser same-origin credentials carry the learner session. */
export function dailyKnowledgeCardImageUrl(cardId: string): string {
  return `/api/v1${DAILY_CARDS_PATH}/cards/${encodeURIComponent(cardId)}/image`
}
