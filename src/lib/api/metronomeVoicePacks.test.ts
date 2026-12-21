import { describe, expect, it, vi } from 'vitest'

import { fetchMetronomeVoicePacks } from './metronomeVoicePacks'

describe('metronome voice pack api', () => {
  it('reads the published pack list without sending an API key or a mutation', async () => {
    const fetchImpl = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe('GET')
      expect(new Headers(init?.headers).has('authorization')).toBe(false)
      return new Response(JSON.stringify({ voicePacks: [{ id: 'pangda', name: '胖哒', version: 1, samples: [] }] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    }) as typeof fetch

    const result = await fetchMetronomeVoicePacks({ fetchImpl })

    expect(fetchImpl).toHaveBeenCalledWith('/api/v1/metronome/voice-packs', expect.objectContaining({ method: 'GET' }))
    expect(result[0]).toMatchObject({ id: 'pangda', name: '胖哒' })
  })
})
