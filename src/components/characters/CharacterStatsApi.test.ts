import { afterEach, describe, expect, it, vi } from 'vitest'
import { setSessionUser } from '../../lib/api/auth'
import { fetchCharacterStats } from '../../lib/api/characters'

afterEach(() => { setSessionUser(null); vi.restoreAllMocks() })

describe('authenticated character statistics API', () => {
  it('requires a session and binds encoded requests to the authenticated account', async () => {
    const fetchImpl = vi.fn()
    setSessionUser(null)
    await expect(fetchCharacterStats('c/1', { fetchImpl })).rejects.toMatchObject({ status: 401 })
    expect(fetchImpl).not.toHaveBeenCalled()
    setSessionUser({ id: 'ken', username: 'ken', displayName: 'Ken', roles: ['learner'], learnerProfile: null })
    const data = { characterId: 'c/1', total: 0, posters: 0, knowledgeCards: 0, roles: { protagonist: 0, companion: 0, guest: 0, other: 0 } }
    fetchImpl.mockResolvedValue(new Response(JSON.stringify(data)))
    await expect(fetchCharacterStats('c/1', { fetchImpl })).resolves.toEqual(data)
    expect(fetchImpl).toHaveBeenCalledWith('/api/v1/characters/c%2F1/stats', expect.objectContaining({ credentials: 'same-origin', headers: { 'x-tingxian-expected-user': 'ken' } }))
    fetchImpl.mockResolvedValue(new Response(JSON.stringify({ ...data, total: 99 })))
    await expect(fetchCharacterStats('c/1', { fetchImpl })).rejects.toThrow('Invalid character stats')
  })
})
