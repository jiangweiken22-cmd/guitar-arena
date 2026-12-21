import { getSessionRevision } from './auth'
import { currentSessionUsername } from '../../domain/accounts'
import { apiFetch, isOfflineError } from './client'
import { syncOrEnqueueWithOutcome } from './outbox'
import type { Progress } from '../../domain/progress'
import { getStageBackground } from '../../domain/avatar'
import { getAllRecords } from '../db'
import type { OutboxEntry } from './outbox'

export type AdventureState = {
  step: number; claimedMilestones: number[]; activeStageId: string; unlockedAvatars: string[]
  parentPinSet: boolean; pointsBalance: number; updatedAt: string | null
}
export type AdventureAction =
  | { action: 'advance'; cost: 20 }
  | { action: 'claim_milestone'; milestone: number; reward: 45 }
  | { action: 'set_stage'; activeStageId: string }
  | { action: 'unlock_avatar'; avatarId: string; cost: number }

const path = '/learner/adventure-state'
const cacheKey = (username: string) => `tingxian-adventure-state:${username}`
function cacheState(username: string, state: AdventureState) {
  try { localStorage.setItem(cacheKey(username), JSON.stringify(state)) } catch {}
}
function validState(state: unknown): state is AdventureState {
  const value = state as AdventureState | null
  return Boolean(value && Number.isSafeInteger(value.step) && value.step >= 0
    && Array.isArray(value.claimedMilestones) && value.claimedMilestones.every((step) => Number.isSafeInteger(step) && step > 0)
    && Array.isArray(value.unlockedAvatars) && value.unlockedAvatars.every((id) => typeof id === 'string')
    && typeof value.activeStageId === 'string' && typeof value.parentPinSet === 'boolean' && Number.isFinite(value.pointsBalance))
}

export async function fetchAdventureState(): Promise<{ state: AdventureState; cached: boolean }> {
  const username = currentSessionUsername()
  const revision = getSessionRevision()
  if (!username) throw new Error('Not signed in')
  const pending = await getAllRecords<OutboxEntry>('syncOutbox')
  if (currentSessionUsername() !== username || getSessionRevision() !== revision) throw new Error('Account changed')
  if (pending.some((entry) => entry.path === path)) throw new Error('Adventure changes pending sync')
  try {
    const state = await apiFetch<AdventureState>(path, { expectedUsername: username })
    if (!validState(state)) throw new Error('Invalid adventure state')
    if (currentSessionUsername() !== username || getSessionRevision() !== revision) throw new Error('Account changed')
    const remaining = await getAllRecords<OutboxEntry>('syncOutbox')
    if (currentSessionUsername() !== username || getSessionRevision() !== revision) throw new Error('Account changed')
    if (remaining.some((entry) => entry.path === path)) throw new Error('Adventure changes pending sync')
    cacheState(username, state)
    return { state, cached: false }
  } catch (error) {
    if (!isOfflineError(error)) throw error
    let cached: AdventureState | null = null
    try { cached = JSON.parse(localStorage.getItem(cacheKey(username)) ?? 'null') } catch {}
    if (!validState(cached)) throw error
    return { state: cached, cached: true }
  }
}

export async function mutateAdventureState(action: AdventureAction) {
  const username = currentSessionUsername()
  const revision = getSessionRevision()
  if (!username) throw new Error('Not signed in')
  let state: AdventureState | undefined
  const pending = await getAllRecords<OutboxEntry>('syncOutbox')
  if (currentSessionUsername() !== username || getSessionRevision() !== revision) throw new Error('Account changed')
  const dependsOn = pending.filter((entry) => entry.path === path).map((entry) => entry.idempotencyKey)
  const result = await syncOrEnqueueWithOutcome({ path, body: action, dependsOn }, {
    discardOnReject: true,
    onSent: (response) => {
      if (!username || currentSessionUsername() !== username || getSessionRevision() !== revision) return
      state = (response as { state: AdventureState }).state
      if (!validState(state)) { state = undefined; return }
      cacheState(username, state)
    },
  })
  return { ...result, state }
}

export function mergeAdventureState(progress: Progress, state: AdventureState): Progress {
  return {
    ...progress, points: state.pointsBalance, expeditionStep: state.step, claimedTreasures: state.claimedMilestones,
    ...(getStageBackground(state.activeStageId) ? { stageBgId: state.activeStageId } : {}),
    inventory: [...new Set([...progress.inventory, ...state.unlockedAvatars.map((id) => `avatar-${id}`), ...state.claimedMilestones.map((step) => `easter-star-${step}`)])],
  }
}

export function setParentPin(pin: string, currentPin?: string) {
  if (!currentSessionUsername()) throw new Error('Not signed in')
  if (!/^\d{4}$/.test(pin) || (currentPin !== undefined && !/^\d{4}$/.test(currentPin))) throw new Error('PIN must contain four digits')
  return apiFetch<{ ok: true; state: AdventureState }>(path, {
    method: 'POST', expectedUsername: currentSessionUsername() ?? undefined,
    body: { action: 'set_parent_pin', pin, ...(currentPin ? { currentPin } : {}) },
  })
}
