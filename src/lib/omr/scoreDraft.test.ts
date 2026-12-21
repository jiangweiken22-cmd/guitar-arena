import { describe, expect, it, vi } from 'vitest'
import {
  createOpenAIScoreDraftClient,
  migrateScoreDraft,
  parseScoreDraftResult,
  validateScoreDraft,
  validateScoreDraftRequest,
  type ScoreDraftRequest,
  type ScoreDraft,
  type ScoreDraftV2,
} from './scoreDraft'

const request: ScoreDraftRequest = {
  fileName: '练习谱.png',
  mimeType: 'image/png',
  dataUrl: 'data:image/png;base64,aGVsbG8=',
  pageNumber: 1,
}

describe('score draft request validation', () => {
  it('accepts a supported, bounded image page', () => {
    expect(validateScoreDraftRequest(request)).toEqual({ ok: true, value: request })
  })

  it('rejects unsupported media and malformed data URLs', () => {
    const result = validateScoreDraftRequest({
      ...request,
      mimeType: 'text/plain',
      dataUrl: 'not-an-image',
    })

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors).toEqual(expect.arrayContaining([
      '仅支持 JPG、PNG 或 WEBP',
      '图片数据格式无效',
    ]))
  })

  it('rejects invalid metadata and keeps errors bounded', () => {
    const result = validateScoreDraftRequest({
      fileName: ' ', mimeType: 'image/png', dataUrl: 'data:image/png;base64,aGVsbG8=', pageNumber: 0,
    })
    expect(result).toMatchObject({ ok: false, errors: expect.arrayContaining(['文件名无效', '页码无效']) })
    expect(validateScoreDraftRequest(null)).toEqual({ ok: false, errors: ['请求格式无效'] })
  })

  it('measures the encoded image instead of trusting a client-supplied byte count', () => {
    const result = validateScoreDraftRequest({
      ...request,
      dataUrl: `data:image/png;base64,${'A'.repeat(16 * 1024 * 1024 + 4)}`,
      byteLength: 1,
    })

    expect(result.ok).toBe(false)
    if (!result.ok) expect(result.errors).toContain('文件不能超过 12MB')
  })

  it('requires PDF uploads to be rendered to an image page before the vision call', () => {
    const result = validateScoreDraftRequest({
      ...request,
      fileName: '练习谱.pdf',
      mimeType: 'application/pdf',
      dataUrl: 'data:application/pdf;base64,aGVsbG8=',
    })

    expect(result).toEqual({ ok: false, errors: ['请先将 PDF 渲染为图片页'] })
  })
})

describe('score draft V2 canonical data', () => {
  it('migrates a legacy guitar-tab draft to an editable V2 draft that still needs review', () => {
    expect(migrateScoreDraft({
      title: '旧版旋律',
      tuning: 'standard',
      events: [{ id: 'n1', bar: 1, beat: 1, kind: 'note', strings: [1], frets: [3], confidence: 0.92 }],
    })).toEqual({
      schemaVersion: 2,
      title: '旧版旋律',
      tuning: 'standard',
      notation: 'tab',
      events: [{
        id: 'n1', bar: 1, beat: 1, kind: 'note', strings: [1], frets: [3], confidence: 0.92,
        durationBeats: 1, reviewState: 'needs-review',
      }],
      provenance: { providerId: 'legacy-score-draft', inputHash: 'legacy:unknown' },
      warnings: ['已从旧版谱面草稿迁移，请在练习前完成校对。'],
    })
  })

  it('preserves a reviewed V2 numbered-notation draft, including MusicXML compatibility data', () => {
    const draft: ScoreDraftV2 = {
      schemaVersion: 2,
      title: '简谱练习',
      tuning: 'standard',
      notation: 'numbered',
      rawMusicXml: '<score-partwise version="4.0" />',
      events: [{
        id: 'c1', bar: 2, beat: 1, durationBeats: 2, kind: 'chord', chord: 'Am',
        strings: [2, 3, 4], frets: [1, 2, 2], fingers: [1, 2, 3], confidence: 0.97, reviewState: 'confirmed',
      }],
      provenance: { providerId: 'local-bridge', modelVersion: 'vision-v1', inputHash: 'sha256:abc' },
      warnings: [],
    }

    expect(migrateScoreDraft(draft)).toEqual(draft)
  })

  it('does not trust a V2 marker when persisted metadata is malformed', () => {
    expect(() => migrateScoreDraft({
      schemaVersion: 2,
      title: '不可信草稿',
      tuning: 'standard',
      notation: 'tab',
      events: [],
      provenance: {} as never,
      warnings: {} as never,
    } as unknown as ScoreDraft)).toThrow(/谱面草稿格式无效/)
  })

  it('rejects unsafe V2 event data instead of silently guessing a duration or TAB position', () => {
    const invalid = validateScoreDraft({
      schemaVersion: 2,
      title: '坏草稿',
      tuning: 'standard',
      notation: 'tab',
      events: [{
        id: 'n1', bar: 1, beat: 1, durationBeats: 0, kind: 'note',
        strings: [1], frets: [3, 5], confidence: 0.8, reviewState: 'needs-review',
      }],
      provenance: { providerId: 'test', inputHash: 'sha256:test' },
      warnings: [],
    })

    expect(invalid).toEqual({ ok: false, errors: expect.arrayContaining(['事件 n1 的时值无效', '事件 n1 的弦品位置无效']) })
  })

  it('rejects duplicate event IDs so each review row remains addressable', () => {
    const result = validateScoreDraft({
      schemaVersion: 2,
      title: '重复事件',
      tuning: 'standard',
      notation: 'tab',
      events: [
        { id: 'same', bar: 1, beat: 1, durationBeats: 1, kind: 'note', strings: [1], frets: [0], confidence: .9, reviewState: 'confirmed' },
        { id: 'same', bar: 1, beat: 2, durationBeats: 1, kind: 'note', strings: [1], frets: [2], confidence: .9, reviewState: 'confirmed' },
      ],
      provenance: { providerId: 'test', inputHash: 'sha256:test' },
      warnings: [],
    })

    expect(result).toEqual({ ok: false, errors: ['事件 same 的 ID 重复'] })
  })

  it('preserves valid tempo and meter metadata and rejects unsafe ranges', () => {
    const valid = validateScoreDraft({
      schemaVersion: 2,
      title: '三拍子练习',
      tuning: 'standard',
      tempoBpm: 72,
      beatsPerBar: 3,
      notation: 'tab',
      events: [],
      provenance: { providerId: 'test', inputHash: 'sha256:test' },
      warnings: [],
    })
    expect(valid).toMatchObject({ ok: true, value: { tempoBpm: 72, beatsPerBar: 3 } })

    expect(validateScoreDraft({ title: '坏速度', tuning: 'standard', tempoBpm: 0, events: [] })).toEqual({ ok: false, errors: ['速度格式无效'] })
    expect(validateScoreDraft({ title: '坏拍号', tuning: 'standard', beatsPerBar: 2.5, events: [] })).toEqual({ ok: false, errors: ['拍号格式无效'] })
  })

  it('accepts null timing fields from strict provider output and uses defaults later', () => {
    const result = validateScoreDraft({
      schemaVersion: 2,
      title: '未知速度',
      tuning: 'standard',
      tempoBpm: null,
      beatsPerBar: null,
      notation: 'tab',
      rawMusicXml: null,
      events: [],
      provenance: { providerId: 'test', modelVersion: null, inputHash: 'sha256:test' },
      warnings: [],
    })

    expect(result).toMatchObject({ ok: true, value: { schemaVersion: 2, title: '未知速度' } })
    if (result.ok) {
      expect(result.value.tempoBpm).toBeUndefined()
      expect(result.value.beatsPerBar).toBeUndefined()
    }
  })

  it('normalizes a legacy ready response but rejects malformed provider output', () => {
    expect(parseScoreDraftResult({
      status: 'ready',
      draft: { title: '旧草稿', tuning: 'standard', events: [] },
    })).toMatchObject({
      status: 'ready',
      draft: { schemaVersion: 2, notation: 'tab', provenance: { providerId: 'legacy-score-draft' } },
    })

    expect(parseScoreDraftResult({
      status: 'ready',
      draft: { title: '坏草稿', tuning: 'standard', events: [{ id: 'n1', bar: 1, beat: 1, durationBeats: 0, kind: 'note', confidence: 1 }] },
    })).toBeUndefined()
  })
})

describe('OpenAI score draft boundary', () => {
  it('returns a structured draft and sends the image as a vision input', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        schemaVersion: 2,
        title: 'C 大调练习',
        tuning: 'standard',
        notation: 'tab',
        rawMusicXml: null,
        events: [{ id: 'e1', bar: 1, beat: 1, durationBeats: 1, kind: 'chord', chord: 'C', strings: null, frets: null, strumDirection: null, fingers: null, confidence: 0.93, reviewState: 'needs-review' }],
        provenance: { providerId: 'openai-vision', modelVersion: null, inputHash: 'sha256:test' },
        warnings: [],
      }) } }],
    }), { status: 200, headers: { 'content-type': 'application/json' } }))

    const result = await createOpenAIScoreDraftClient({
      apiKey: 'test-key',
      fetch: fetcher,
      endpoint: 'https://example.test/v1/chat/completions',
    }).generate(request)

    if (result.status !== 'ready') throw new Error(JSON.stringify(result))
    expect(result).toMatchObject({ status: 'ready', draft: { title: 'C 大调练习' } })
    expect(fetcher).toHaveBeenCalledOnce()
    const [, init] = fetcher.mock.calls[0]
    const body = JSON.parse(String(init?.body))
    expect(body.model).toBe('gpt-4.1-mini')
    expect(body.messages.flatMap((message: { content: unknown }) => Array.isArray(message.content) ? message.content : [])).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'image_url', image_url: expect.objectContaining({ url: request.dataUrl }) }),
    ]))
    expect(body.response_format.type).toBe('json_schema')
    expect(body.response_format.json_schema.strict).toBe(true)
    expect(body.response_format.json_schema.schema.properties.events.items.required).toEqual(expect.arrayContaining([
      'durationBeats', 'chord', 'strings', 'frets', 'strumDirection', 'fingers', 'reviewState',
    ]))
  })

  it('does not call the network when the server key is unavailable', async () => {
    const fetcher = vi.fn<typeof fetch>()
    const result = await createOpenAIScoreDraftClient({ fetch: fetcher }).generate(request)

    expect(result).toMatchObject({ status: 'unavailable', reason: 'missing-api-key', retryable: false })
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('turns provider errors and malformed output into retryable/unavailable results', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response('busy', { status: 503 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: '{bad json' } }] }), { status: 200 }))
    const client = createOpenAIScoreDraftClient({ apiKey: 'test-key', fetch: fetcher })

    await expect(client.generate(request)).resolves.toMatchObject({
      status: 'unavailable', reason: 'provider-unavailable', retryable: true,
    })
    await expect(client.generate(request)).resolves.toMatchObject({
      status: 'unavailable', reason: 'invalid-provider-response', retryable: false,
    })
  })

  it('maps client failures, missing choices and invalid events without throwing', async () => {
    const fetcher = vi.fn<typeof fetch>()
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [] }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ title: 'x', tuning: 'standard', events: [{ id: 'x', bar: 0, beat: 1, kind: 'note', confidence: 1 }] }) } }] }), { status: 200 }))
    const client = createOpenAIScoreDraftClient({ apiKey: 'test-key', fetch: fetcher })
    await expect(client.generate(request)).resolves.toMatchObject({ status: 'unavailable', reason: 'provider-unavailable', retryable: true })
    await expect(client.generate(request)).resolves.toMatchObject({ status: 'unavailable', reason: 'invalid-provider-response' })
    await expect(client.generate(request)).resolves.toMatchObject({ status: 'unavailable', reason: 'invalid-provider-response' })
  })

  it('accepts strict-schema nulls for fields that do not apply to a note event', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({
      choices: [{ message: { content: JSON.stringify({
        schemaVersion: 2, title: '单音', tuning: 'standard', notation: 'tab', rawMusicXml: null,
        events: [{ id: 'e1', bar: 1, beat: 1, durationBeats: 1, kind: 'note', chord: null, strings: null, frets: null, strumDirection: null, fingers: null, confidence: 0.9, reviewState: 'unknown' }],
        provenance: { providerId: 'openai-vision', modelVersion: null, inputHash: 'sha256:test' }, warnings: [],
      }) } }],
    }), { status: 200 }))

    const result = await createOpenAIScoreDraftClient({ apiKey: 'test-key', fetch: fetcher }).generate(request)
    if (result.status !== 'ready') throw new Error(JSON.stringify(result))
    expect(result).toMatchObject({ status: 'ready', draft: { events: [{ id: 'e1', kind: 'note' }] } })
  })
})
