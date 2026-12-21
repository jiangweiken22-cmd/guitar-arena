import { describe, expect, it, vi } from 'vitest'
import { createScoreDraftHandler, type ScoreDraftService } from './scoreDraftRoute'

const validBody = {
  fileName: '练习谱.png', mimeType: 'image/png', dataUrl: 'data:image/png;base64,aGVsbG8=', pageNumber: 1,
}

describe('score-draft API handler', () => {
  it('returns a structured draft without exposing provider details', async () => {
    const service: ScoreDraftService = { generate: vi.fn().mockResolvedValue({ status: 'ready', draft: { title: '练习', tuning: 'standard', events: [] } }) }
    const response = await createScoreDraftHandler(service)(new Request('http://local/api/score-draft', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(validBody),
    }))

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({
      status: 'ready', draft: { schemaVersion: 2, title: '练习', tuning: 'standard', notation: 'tab', events: [] },
    })
    expect(service.generate).toHaveBeenCalledWith(validBody)
    expect(response.headers.get('cache-control')).toBe('no-store')
  })

  it('normalizes a legacy ready draft returned by a local provider before sending it to the browser', async () => {
    const service: ScoreDraftService = {
      generate: vi.fn().mockResolvedValue({ status: 'ready', draft: { title: '旧谱', tuning: 'standard', events: [] } }),
    }
    const response = await createScoreDraftHandler(service)(new Request('http://local/api/score-draft', {
      method: 'POST', body: JSON.stringify(validBody),
    }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toMatchObject({
      status: 'ready', draft: { schemaVersion: 2, notation: 'tab', provenance: { providerId: 'legacy-score-draft' } },
    })
  })

  it('turns malformed ready output into a bounded provider response error', async () => {
    const service: ScoreDraftService = {
      generate: vi.fn().mockResolvedValue({ status: 'ready', draft: { schemaVersion: 2, title: '坏谱', tuning: 'standard', notation: 'tab', events: [], warnings: [] } }),
    }
    const response = await createScoreDraftHandler(service)(new Request('http://local/api/score-draft', {
      method: 'POST', body: JSON.stringify(validBody),
    }))

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({ status: 'unavailable', reason: 'invalid-provider-response', retryable: false })
  })

  it('maps invalid input, unavailable provider and unsupported methods safely', async () => {
    const service: ScoreDraftService = {
      generate: vi.fn()
        .mockResolvedValueOnce({ status: 'invalid-request', errors: ['图片数据格式无效'] })
        .mockResolvedValueOnce({ status: 'unavailable', reason: 'provider-unavailable', retryable: true }),
    }
    const handler = createScoreDraftHandler(service)
    const invalid = await handler(new Request('http://local/api/score-draft', { method: 'POST', body: '{}' }))
    expect(invalid.status).toBe(400)
    expect(await invalid.json()).toEqual({ status: 'invalid-request', errors: ['图片数据格式无效'] })

    const unavailable = await handler(new Request('http://local/api/score-draft', { method: 'POST', body: JSON.stringify(validBody) }))
    expect(unavailable.status).toBe(503)
    expect(await unavailable.json()).toEqual({ status: 'unavailable', reason: 'provider-unavailable', retryable: true })

    const method = await handler(new Request('http://local/api/score-draft', { method: 'GET' }))
    expect(method.status).toBe(405)
    expect(method.headers.get('allow')).toBe('POST, OPTIONS')
  })

  it('answers CORS preflight without invoking the service', async () => {
    const service: ScoreDraftService = { generate: vi.fn() }
    const response = await createScoreDraftHandler(service)(new Request('http://local/api/score-draft', { method: 'OPTIONS', headers: { origin: 'http://localhost:5173' } }))

    expect(response.status).toBe(204)
    expect(response.headers.get('access-control-allow-methods')).toContain('POST')
    expect(service.generate).not.toHaveBeenCalled()
  })
})
