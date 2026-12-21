import { apiFetch, type ApiFetchOptions } from './client'

export type SocialFriend = {
  id: string
  displayName: string
  practicedToday: boolean
  points: number
  currentScore: string | null
  totalSeconds: number
  musicPower: number
  character: {
    id: string
    name: string
    templateId: string | null
    source: string
    assetUrl: string | null
    assetVersion: string
    equippedItems: Array<{ itemId: string; name: string }>
  } | null
  poke: { date: string; createdAt: string } | null
  incomingPoke: { date: string; createdAt: string } | null
}

export type TogetherSession = {
  id: string
  peerId: string
  ownerId: string
  date: string
  status: 'invited' | 'active' | 'completed'
  ownerSeconds: number
  peerSeconds: number
  createdAt: string
  updatedAt: string
  completedAt: string | null
}

export type FriendsResult = { today: string; friends: SocialFriend[]; together: TogetherSession[] }

export function fetchFriends(options: ApiFetchOptions = {}): Promise<FriendsResult> {
  return apiFetch<FriendsResult>('/friends', options)
}

export function pokeFriend(friendId: string, options: ApiFetchOptions = {}) {
  return apiFetch<{ ok: true; alreadySent: boolean; date: string; recipientId: string; createdAt: string }>(`/friends/${encodeURIComponent(friendId)}/poke`, {
    ...options, method: 'POST', body: options.body ?? {},
  })
}

export function inviteTogether(friendId: string, options: ApiFetchOptions = {}) {
  return apiFetch<{ session: TogetherSession; alreadyExists: boolean }>(`/friends/${encodeURIComponent(friendId)}/together`, {
    ...options, method: 'POST', body: options.body ?? {},
  })
}

export function actTogether(sessionId: string, action: 'accept' | 'complete', minutes?: number, options: ApiFetchOptions = {}) {
  return apiFetch<{ session: TogetherSession; bonus: number }>(`/friends/together/${encodeURIComponent(sessionId)}`, {
    ...options, method: 'POST', body: { action, ...(minutes === undefined ? {} : { minutes }) },
  })
}
