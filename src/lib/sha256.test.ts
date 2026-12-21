/**
 * sha256Hex 兼容性测试(2026-09-14 生产事故回归):
 * http://IP 非安全上下文没有 crypto.subtle,曲谱内容指纹绝不允许抛 TypeError;
 * 且纯 JS 兜底必须与 WebCrypto 输出完全一致(幂等键跨设备一致)。
 */
import { afterEach, describe, expect, it, vi } from 'vitest'

import { sha256Hex } from './sha256'

// FIPS 180-4 标准测试向量
const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const LONG_SHA256 = '248d6a61d20638b8e5c026930c3e6039a33ce45964ff2167f6ecedd419db06c1' // "abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq"

describe('sha256Hex', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('安全上下文:走 crypto.subtle,输出标准 SHA-256', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(ABC_SHA256)
    expect(await sha256Hex(new Uint8Array(0))).toBe(EMPTY_SHA256)
  })

  it('非安全上下文(subtle 缺失):纯 JS 兜底,结果与 WebCrypto 逐位一致', async () => {
    const real = globalThis.crypto
    expect(real?.subtle).toBeDefined()
    vi.stubGlobal('crypto', {}) // subtle 故意缺失,模拟 http://IP 普通上下文
    expect(await sha256Hex(new TextEncoder().encode('abc'))).toBe(ABC_SHA256)
    expect(await sha256Hex(new Uint8Array(0))).toBe(EMPTY_SHA256)
    expect(await sha256Hex(new TextEncoder().encode('abcdbcdecdefdefgefghfghighijhijkijkljklmklmnlmnomnopnopq'))).toBe(LONG_SHA256)
  })

  it('非安全上下文:多块输入(>64 字节)与中文内容哈希正确', async () => {
    vi.stubGlobal('crypto', undefined)
    // 200KB 伪随机内容,覆盖多块压缩路径
    const big = new Uint8Array(200 * 1024)
    for (let i = 0; i < big.length; i++) big[i] = (i * 31 + 7) & 0xff
    const fallback = await sha256Hex(big)
    expect(fallback).toMatch(/^[0-9a-f]{64}$/)
    vi.unstubAllGlobals()
    // 恢复 WebCrypto 后同一内容必须得到同一指纹(跨设备幂等一致性)
    expect(await sha256Hex(big)).toBe(fallback)

    const chinese = new TextEncoder().encode('photo-score:欢乐颂:谱子.jpg:')
    vi.stubGlobal('crypto', undefined)
    const chineseFallback = await sha256Hex(chinese)
    vi.unstubAllGlobals()
    expect(await sha256Hex(chinese)).toBe(chineseFallback)
  })

  it('极老环境(crypto 完全缺失):不抛错', async () => {
    vi.stubGlobal('crypto', undefined)
    await expect(sha256Hex(new TextEncoder().encode('test'))).resolves.toMatch(/^[0-9a-f]{64}$/)
  })
})
