import { describe, expect, it, vi } from 'vitest'

import {
  approveCharacterAsset,
  setCharacterProtagonist,
  subscribePresentationInvalidation,
} from './characters'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('角色展示数据失效', () => {
  it('切换主角成功后通知所有展示入口刷新', async () => {
    const listener = vi.fn()
    const unsubscribe = subscribePresentationInvalidation(listener)
    const fetchImpl = vi.fn(async () => json({ character: {}, roster: {} })) as unknown as typeof fetch

    await setCharacterProtagonist('char-2', { fetchImpl })

    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('批准新形象成功后通知所有展示入口刷新', async () => {
    const listener = vi.fn()
    const unsubscribe = subscribePresentationInvalidation(listener)
    const fetchImpl = vi.fn(async () => json({ character: {} })) as unknown as typeof fetch

    await approveCharacterAsset('char-1', { fetchImpl })

    expect(listener).toHaveBeenCalledTimes(1)
    unsubscribe()
  })

  it('请求失败时不发布伪刷新事件', async () => {
    const listener = vi.fn()
    const unsubscribe = subscribePresentationInvalidation(listener)
    const fetchImpl = vi.fn(async () => json({ error: '失败' }, 500)) as unknown as typeof fetch

    await expect(setCharacterProtagonist('char-2', { fetchImpl })).rejects.toThrow('失败')
    expect(listener).not.toHaveBeenCalled()
    unsubscribe()
  })
})
