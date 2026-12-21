/**
 * P7 双卡片海报客户端契约测试(对齐 server/routes-poster.mjs bundle 端点):
 * - 201 解析 bundle;502 结构化返回(不抛)且 bundle 仍可用(文字卡照常展示);
 * - 400/404 抛 ApiError;snapshotId/characterId/palette 透传;幂等键规则;
 * - 列表防御式过滤脏行;角色列表解析(素材路径 → /media/ URL)。
 */

import { beforeEach, describe, expect, it } from 'vitest'
import { mockApiFetch } from '../../test/mockAuth'
import {
  bundleAssetUrl,
  createPosterBundle,
  listPosterBundles,
  listPosterCharacters,
} from './posterBundle'
import { ApiError } from './client'
import { DEFAULT_CHARACTER_ASSETS } from '../../domain/encouragements'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const BUNDLE_ROW = {
  id: 'b1',
  userId: 'u1',
  theme: '彩色小马幻想',
  status: 'generated',
  visualAssetPath: 'poster-bundles/b1.svg',
  textCardData: { date: '2026-09-15', minutesToday: 30, themeColor: '#5B67D8' },
  characterSnapshot: { characterId: 'c1', characterVersion: 'v3', name: '胖哒', role: 'protagonist', assetUrl: '/media/c1.svg' },
  promptHash: 'h',
  createdAt: '2026-09-15T09:00:00.000Z',
}

describe('posterBundle 客户端', () => {
  beforeEach(() => {
    window.sessionStorage.setItem('tingxian-auth', 'ken')
  })

  it('POST /posters/bundle:字段透传(含 snapshotId 优先语义所需字段)与幂等键,201 解析', async () => {
    let seen: { body: Record<string, unknown>; key: string | null } | null = null
    mockApiFetch((path, method, body, init) => {
      if (path === '/api/v1/posters/bundle' && method === 'POST') {
        const headers = (init?.headers ?? {}) as Record<string, string>
        seen = { body, key: headers['idempotency-key'] ?? null }
        return json({ bundle: BUNDLE_ROW, sanitized: false }, 201)
      }
      return undefined
    })

    const result = await createPosterBundle({
      sourceBundleId: 'original-bundle',
      title: '跨设备标题',
      snapshotId: 'snap-1',
      characterId: 'c2',
      theme: 'rainbow-pony',
      practiceMood: '安静地攻克一个小节',
      palette: ['#b579c9', '#f7e9f5'],
    })
    expect(result.ok).toBe(true)
    if (result.ok) {
      expect(result.bundle.id).toBe('b1')
      expect(result.bundle.textCardData.minutesToday).toBe(30)
      expect(result.bundle.characterSnapshot.name).toBe('胖哒')
    }
    expect(seen).not.toBeNull()
    expect(seen!.body).toMatchObject({
      sourceBundleId: 'original-bundle',
      title: '跨设备标题',
      snapshotId: 'snap-1',
      characterId: 'c2',
      theme: 'rainbow-pony',
      practiceMood: '安静地攻克一个小节',
      palette: ['#b579c9', '#f7e9f5'],
    })
    expect(seen!.key).toBeTruthy()
  })

  it('空 body 不送可选字段;显式幂等键优先', async () => {
    let seen: { body: Record<string, unknown>; key: string | null } | null = null
    mockApiFetch((path, method, body, init) => {
      if (path === '/api/v1/posters/bundle' && method === 'POST') {
        const headers = (init?.headers ?? {}) as Record<string, string>
        seen = { body, key: headers['idempotency-key'] ?? null }
        return json({ bundle: BUNDLE_ROW, sanitized: false }, 201)
      }
      return undefined
    })
    await createPosterBundle({}, { idempotencyKey: 'fixed-key' })
    expect(seen!.body).toEqual({})
    expect(seen!.key).toBe('fixed-key')
  })

  it('显式空标题会传给服务端，保留用户选择不印标题的语义', async () => {
    let seen: Record<string, unknown> | null = null
    mockApiFetch((path, method, body) => {
      if (path === '/api/v1/posters/bundle' && method === 'POST') {
        seen = body
        return json({ bundle: { ...BUNDLE_ROW, title: '' }, sanitized: false }, 201)
      }
      return undefined
    })
    const result = await createPosterBundle({ title: '   ' })
    expect(result.ok).toBe(true)
    expect(seen).toEqual({ title: '' })
  })

  it('502 Kimi 不可用:结构化返回(不抛),bundle 仍可用于文字卡', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/posters/bundle' && method === 'POST') {
        return json({
          error: '海报视觉素材生成失败，请稍后重试',
          code: 'KIMI_UNAVAILABLE',
          bundle: { ...BUNDLE_ROW, status: 'failed', visualAssetPath: undefined },
          sanitized: true,
        }, 502)
      }
      return undefined
    })
    const result = await createPosterBundle({ theme: 'rainbow-pony' })
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.code).toBe('KIMI_UNAVAILABLE')
      expect(result.sanitized).toBe(true)
      expect(result.bundle?.status).toBe('failed')
      expect(result.bundle?.textCardData.minutesToday).toBe(30)
    }
  })

  it('400/404 抛 ApiError(修正参数后可同键重试)', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/posters/bundle' && method === 'POST') return json({ error: 'palette 里是十六进制颜色(如 #5B67D8)' }, 400)
      return undefined
    })
    await expect(createPosterBundle({ palette: ['red'] })).rejects.toMatchObject({ status: 400 })
    await expect(createPosterBundle({ palette: ['red'] })).rejects.toBeInstanceOf(ApiError)
  })

  it('GET /posters/bundles:新→旧列表,脏行被过滤', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/posters/bundles' && method === 'GET') {
        return json({ bundles: [BUNDLE_ROW, { id: 'bad' }, { ...BUNDLE_ROW, id: 'b2', status: 'failed' }] })
      }
      return undefined
    })
    const rows = await listPosterBundles()
    expect(rows.map((row) => row.id)).toEqual(['b1', 'b2'])
    expect(rows[1].status).toBe('failed')
  })

  it('列表行带 title 时解析保留(审查 P0);无 title 的旧行不留 undefined 以外的值', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/posters/bundles' && method === 'GET') {
        return json({ bundles: [{ ...BUNDLE_ROW, title: '海浪之歌' }, BUNDLE_ROW] })
      }
      return undefined
    })
    const rows = await listPosterBundles()
    expect(rows[0].title).toBe('海浪之歌')
    expect(rows[1].title).toBeUndefined()
  })

  it('GET /characters:角色选择器只接受已批准成功素材,其余状态为 null', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/characters' && method === 'GET') {
        return json({
          roster: { activeProtagonistId: 'c1', activeCompanionIds: ['c2'] },
          characters: [
            {
              id: 'c1', name: '胖哒', role: 'protagonist', stageStatus: 'protagonist',
              colorPalette: ['#F3B73F'], assetVersion: 'v3',
              approvedAsset: { status: 'succeeded', assetPath: 'characters/pangda.png' },
            },
            {
              id: 'c2', name: '阿橘', role: 'companion', stageStatus: 'candidate', colorPalette: [], assetVersion: 'v2',
              generation: { status: 'failed', fallbackPath: 'placeholders/neutral-character.svg' },
            },
            {
              id: 'c3', name: '墨墨', role: 'companion', stageStatus: 'candidate', colorPalette: [], assetVersion: 'v2',
              pendingAsset: { status: 'succeeded', assetPath: 'characters/momo-pending.png' },
            },
          ],
        })
      }
      return undefined
    })
    const { characters, roster } = await listPosterCharacters()
    expect(roster?.activeProtagonistId).toBe('c1')
    expect(characters).toHaveLength(3)
    expect(characters[0].assetUrl).toBe('/media/characters/pangda.png')
    expect(characters[1].assetUrl).toBeNull()
    expect(characters[2].assetUrl).toBeNull()
  })

  it('默认六角色按稳定 templateId 使用本地图，一一女王走私有图，自定义角色不借用默认图', async () => {
    mockApiFetch((path, method) => {
      if (path !== '/api/v1/characters' || method !== 'GET') return undefined
      return json({ characters: [
        ...Object.keys(DEFAULT_CHARACTER_ASSETS).map((templateId) => ({
          id: `default-${templateId}`, source: 'default', templateId, name: '用户改过的名字',
          pendingAsset: { status: 'succeeded', assetPath: 'characters/not-approved.png' },
        })),
        { id: 'approved', source: 'default', templateId: 'pangda', name: '胖哒', approvedAsset: { status: 'succeeded', assetPath: 'characters/approved.png' } },
        { id: 'custom', source: 'custom', templateId: 'pangda', name: '胖哒', generation: { status: 'succeeded', assetPath: 'characters/not-approved.png' } },
        { id: 'private', source: 'legacy', templateId: 'yiyi-queen', name: '一一女王' },
        { id: 'name-only', source: 'default', name: '胖哒' },
      ] })
    })
    const { characters } = await listPosterCharacters()
    /* 默认模板数量以 DEFAULT_CHARACTER_ASSETS 为准(2026-10-03 起含水晶王子,共 7 个) */
    const builtinCount = Object.keys(DEFAULT_CHARACTER_ASSETS).length
    expect(characters.slice(0, builtinCount).map((character) => character.assetUrl)).toEqual(Object.values(DEFAULT_CHARACTER_ASSETS))
    expect(characters[builtinCount].assetUrl).toBe('/media/characters/approved.png')
    expect(characters.slice(builtinCount + 1).map((character) => character.assetUrl)).toEqual([
      null, '/api/v1/private-assets/avatar-yiyi-queen-20260907.webp', null,
    ])
  })

  it('bundleAssetUrl 规整斜杠', () => {
    expect(bundleAssetUrl('poster-bundles/b1.svg')).toBe('/media/poster-bundles/b1.svg')
    expect(bundleAssetUrl('/poster-bundles/b1.svg')).toBe('/media/poster-bundles/b1.svg')
  })
})
