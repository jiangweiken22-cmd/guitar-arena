import { describe, expect, it } from 'vitest'
import { ApiError } from '../api/client'
import { fetchPosterAsset, generatePoster, listPosters, posterAssetUrl } from './posterApi'

const POSTER_ROW = {
  id: 'p-1',
  theme: 'rainbow-pony',
  title: '今日吉他练习',
  comment: '今天练了 25 分钟吉他。',
  status: 'generated',
  assetPath: 'posters/u-1/p-1.svg',
  promptHash: 'abc123',
  modelVersion: 'kimi-k2',
  createdAt: '2026-09-07T08:00:00.000Z',
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('P14 posterApi.generatePoster', () => {
  const input = { theme: 'rainbow-pony', title: '今日吉他练习', comment: '认真练习' }

  it('201:解析 poster 与 sanitized', async () => {
    const result = await generatePoster(input, { fetchImpl: async () => jsonResponse({ poster: POSTER_ROW, sanitized: false }, 201) })
    expect(result).toEqual({ ok: true, poster: expect.objectContaining({ id: 'p-1', assetPath: 'posters/u-1/p-1.svg' }), sanitized: false })
  })

  it('请求带幂等键与 JSON 体;specialRequest 去空白,空串不发送', async () => {
    let seen: { url: string; init?: RequestInit } | null = null
    await generatePoster({ ...input, specialRequest: '  更多星星  ' }, {
      idempotencyKey: 'key-1',
      fetchImpl: async (url, init) => { seen = { url: String(url), init }; return jsonResponse({ poster: POSTER_ROW, sanitized: false }, 201) },
    })
    expect(seen!.url).toBe('/api/v1/posters/generate')
    expect((seen!.init?.headers as Record<string, string>)['idempotency-key']).toBe('key-1')
    expect(JSON.parse(String(seen!.init?.body))).toEqual({ ...input, specialRequest: '更多星星' })

    let secondBody: Record<string, unknown> | null = null
    await generatePoster({ ...input, specialRequest: '   ' }, {
      fetchImpl: async (_url, init) => { secondBody = JSON.parse(String(init?.body)) as Record<string, unknown>; return jsonResponse({ poster: POSTER_ROW, sanitized: false }, 201) },
    })
    expect(secondBody).toEqual(input)
  })

  it('未显式给键时自动带幂等键', async () => {
    let key: string | undefined
    await generatePoster(input, { fetchImpl: async (_url, init) => { key = (init?.headers as Record<string, string>)['idempotency-key']; return jsonResponse({ poster: POSTER_ROW, sanitized: false }, 201) } })
    expect(key).toBeTruthy()
  })

  it('502:不抛错,返回 code 与 failed poster(供「服务暂时不可用」展示)', async () => {
    const failed = { ...POSTER_ROW, status: 'failed', assetPath: undefined, errorMessage: 'KIMI_UNAVAILABLE: 未配置' }
    const result = await generatePoster(input, { fetchImpl: async () => jsonResponse({ error: '海报生成失败，请稍后重试', code: 'KIMI_UNAVAILABLE', poster: failed, sanitized: true }, 502) })
    expect(result).toMatchObject({ ok: false, status: 502, code: 'KIMI_UNAVAILABLE', sanitized: true })
    expect((result as { poster?: { status: string } }).poster?.status).toBe('failed')
  })

  it('400/401/409:抛 ApiError 带 status', async () => {
    await expect(generatePoster(input, { fetchImpl: async () => jsonResponse({ error: '缺少 theme' }, 400) })).rejects.toMatchObject({ status: 400, message: '缺少 theme' })
    await expect(generatePoster(input, { fetchImpl: async () => jsonResponse({ error: '未登录' }, 401) })).rejects.toBeInstanceOf(ApiError)
  })

  it('断网:ApiError status 0', async () => {
    await expect(generatePoster(input, { fetchImpl: async () => { throw new TypeError('fetch failed') } })).rejects.toMatchObject({ status: 0 })
  })
})

describe('P14 posterApi.listPosters / posterAssetUrl', () => {
  it('列表解析并过滤畸形行', async () => {
    const rows = await listPosters({
      fetchImpl: async () => jsonResponse({ posters: [POSTER_ROW, { broken: true }, { ...POSTER_ROW, id: 'p-2', status: 'failed', errorMessage: 'KIMI_BAD_OUTPUT: 输出缺 svg' }] }),
    })
    expect(rows).toHaveLength(2)
    expect(rows[0]).toMatchObject({ id: 'p-1', status: 'generated' })
    expect(rows[1]).toMatchObject({ id: 'p-2', status: 'failed', errorMessage: 'KIMI_BAD_OUTPUT: 输出缺 svg' })
  })

  it('列表失败抛 ApiError', async () => {
    await expect(listPosters({ fetchImpl: async () => jsonResponse({ error: '未登录' }, 401) })).rejects.toMatchObject({ status: 401 })
  })

  it('assetPath → /media/ 私有媒体地址', () => {
    expect(posterAssetUrl('posters/u-1/p-1.svg')).toBe('/media/posters/u-1/p-1.svg')
    expect(posterAssetUrl('/posters/u-1/p-1.svg')).toBe('/media/posters/u-1/p-1.svg')
  })

  it('读取素材保留服务端真实 MIME，兼容历史 SVG 与新位图', async () => {
    const jpg = await fetchPosterAsset('posters/u-1/p-1.jpg', {
      fetchImpl: async () => new Response(new Uint8Array([0xff, 0xd8, 0xff, 0xd9]), { headers: { 'content-type': 'image/jpeg' } }),
    })
    expect(jpg.type).toBe('image/jpeg')

    const svg = await fetchPosterAsset('posters/u-1/p-legacy.svg', {
      fetchImpl: async () => new Response('<svg xmlns="http://www.w3.org/2000/svg"/>', { headers: { 'content-type': 'image/svg+xml' } }),
    })
    expect(svg.type).toBe('image/svg+xml')
  })
})
