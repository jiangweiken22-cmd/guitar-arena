import { afterEach, describe, expect, it } from 'vitest'
import { setSessionUser } from '../api/auth'
import { latestEquipmentTask, latestSkinTask, refreshAssetTasks, resetServerAssetTasksForTest, skinTaskStatus, type ServerAssetTask } from './serverTasks'

const task = (overrides: Partial<ServerAssetTask>): ServerAssetTask => ({
  id: 'task',
  kind: 'equipment',
  variant: 'frame-pine',
  status: 'succeeded',
  createdAt: '2026-09-25T00:00:00.000Z',
  ...overrides,
})

afterEach(() => {
  resetServerAssetTasksForTest()
  setSessionUser(null)
  sessionStorage.removeItem('tingxian-auth')
})

describe('latestEquipmentTask', () => {
  it('filters body-contact equipment by character and approved generation version', () => {
    const oldCharacter = task({ id: 'old', characterId: 'c-old', generationVersion: 'v1', createdAt: '2026-09-25T00:02:00.000Z' })
    const newCharacter = task({ id: 'new', characterId: 'c-new', generationVersion: 'v2', createdAt: '2026-09-25T00:01:00.000Z' })
    const current = task({ id: 'current', characterId: 'c-new', generationVersion: 'v3', createdAt: '2026-09-25T00:00:00.000Z' })

    expect(latestEquipmentTask([oldCharacter, newCharacter, current], 'frame-pine', {
      characterId: 'c-new',
      generationVersion: 'v3',
    })?.id).toBe('current')
    expect(latestEquipmentTask([oldCharacter, newCharacter], 'frame-pine', {
      characterId: 'c-new',
      generationVersion: 'v3',
    })).toBeUndefined()
  })

  it('keeps legacy item lookup unscoped when no character scope is supplied', () => {
    const older = task({ id: 'older', createdAt: '2026-09-25T00:00:00.000Z', characterId: 'c-old' })
    const newer = task({ id: 'newer', createdAt: '2026-09-25T00:01:00.000Z', characterId: 'c-new' })
    expect(latestEquipmentTask([older, newer], 'frame-pine')?.id).toBe('newer')
  })

  it('切换账号后旧请求完成不会把旧任务返回给新账号', async () => {
    setSessionUser({ id: 'a', username: 'user-a', displayName: 'A', roles: ['learner'] })
    sessionStorage.setItem('tingxian-auth', 'user-a')
    let resolveA!: (response: Response) => void
    const pendingA = refreshAssetTasks({
      fetchImpl: () => new Promise<Response>((resolve) => { resolveA = resolve }),
    })

    setSessionUser({ id: 'b', username: 'user-b', displayName: 'B', roles: ['learner'] })
    sessionStorage.setItem('tingxian-auth', 'user-b')
    resolveA(new Response(JSON.stringify({ tasks: [task({ id: 'a-private' })] }), { status: 200, headers: { 'content-type': 'application/json' } }))

    expect(await pendingA).toEqual([])
  })
})

describe('latestSkinTask', () => {
  it('uses the scoped GIF task ahead of its master task', () => {
    const master = task({ id: 'master', kind: 'skin', variant: 'skin-sun:master', status: 'failed', characterId: 'custom-a', generationVersion: 'v2', createdAt: '2026-09-25T00:02:00.000Z' })
    const gif = task({ id: 'gif', kind: 'skin', variant: 'skin-sun:gif', status: 'queued', characterId: 'custom-a', generationVersion: 'v2', createdAt: '2026-09-25T00:01:00.000Z' })
    const otherVersion = task({ id: 'old', kind: 'skin', variant: 'skin-sun:gif', status: 'succeeded', characterId: 'custom-a', generationVersion: 'v1', createdAt: '2026-09-25T00:03:00.000Z' })

    expect(latestSkinTask([master, gif, otherVersion], 'skin-sun', {
      characterId: 'custom-a', generationVersion: 'v2',
    })?.id).toBe('gif')
  })

  it('does not treat a succeeded master as a readable skin until GIF assembly succeeds', () => {
    const master = task({ id: 'master', kind: 'skin', variant: 'skin-sun:master', characterId: 'custom-a', generationVersion: 'v2', createdAt: '2026-09-25T00:02:00.000Z' })
    expect(skinTaskStatus(master)).toBe('generating')
    const gif = task({ id: 'gif', kind: 'skin', variant: 'skin-sun:gif', status: 'succeeded', assetPath: 'skins/sun.gif', characterId: 'custom-a', generationVersion: 'v2', createdAt: '2026-09-25T00:03:00.000Z' })
    expect(skinTaskStatus(master, [master, gif])).toBe('succeeded')
  })
})
