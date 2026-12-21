/**
 * randomId 兼容性测试(2026-09-14 生产事故回归):
 * http://IP 非安全上下文没有 crypto.randomUUID,幂等键生成绝不允许抛 TypeError。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { randomId } from './randomId'

describe('randomId', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('安全上下文:优先使用 crypto.randomUUID', () => {
    const id = randomId()
    expect(id).toMatch(/^[0-9a-f-]{36}$/)
    expect(new Set([randomId(), randomId(), randomId()]).size).toBe(3)
  })

  it('非安全上下文(randomUUID 缺失):走 getRandomValues 兜底,不抛错且唯一', () => {
    const real = globalThis.crypto
    vi.stubGlobal('crypto', {
      getRandomValues: real.getRandomValues.bind(real),
      // randomUUID 故意缺失,模拟 http://IP 普通上下文
    })
    const ids = new Set(Array.from({ length: 50 }, () => randomId()))
    expect(ids.size).toBe(50)
    for (const id of ids) expect(id).toMatch(/^ik-[0-9a-f]{24}$/)
  })

  it('极老环境(crypto 完全缺失):Math.random 兜底,不抛错且基本唯一', () => {
    vi.stubGlobal('crypto', undefined)
    const ids = new Set(Array.from({ length: 50 }, () => randomId()))
    expect(ids.size).toBe(50)
  })
})
