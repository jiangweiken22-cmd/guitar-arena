/**
 * 双卡海报标题登记簿(审查 P0)测试:
 * - 生成时登记标题,之后能按 bundle id 取回;
 * - 解析优先级:bundle.title > 登记簿 > 旧记录默认标题;
 * - 空串是「明确无标题」,与「未登记」区分;
 * - 登记簿有上限,超限时淘汰最早记录;损坏数据不炸;
 * - 账号 A/B 各自读写命名空间,旧版全局 key 只作兼容回退。
 */

import { beforeEach, describe, expect, it } from 'vitest'
import {
  BUNDLE_TITLE_MAX_ENTRIES,
  BUNDLE_TITLE_STORAGE_KEY,
  bundleTitleOf,
  bundleTitleStorageKey,
  LEGACY_BUNDLE_TITLE,
  loadBundleTitleMap,
  rememberBundleTitle,
} from './bundleTitles'

describe('poster/bundleTitles 标题登记簿', () => {
  beforeEach(() => {
    window.localStorage.clear()
  })

  it('登记后可按 id 取回;重复登记同一 id 更新为最新', () => {
    rememberBundleTitle('b1', '海浪之歌')
    rememberBundleTitle('b2', '森林练习曲')
    expect(loadBundleTitleMap()).toEqual({ b1: '海浪之歌', b2: '森林练习曲' })

    rememberBundleTitle('b1', '新的标题')
    expect(loadBundleTitleMap().b1).toBe('新的标题')
  })

  it('账号 A/B 使用隔离登记簿,相同 bundle id 也不会串读', () => {
    rememberBundleTitle('same-bundle', 'A 的标题', window.localStorage, 'account-a')
    rememberBundleTitle('same-bundle', 'B 的标题', window.localStorage, 'account-b')

    expect(loadBundleTitleMap(window.localStorage, 'account-a')).toEqual({ 'same-bundle': 'A 的标题' })
    expect(loadBundleTitleMap(window.localStorage, 'account-b')).toEqual({ 'same-bundle': 'B 的标题' })
    expect(bundleTitleOf({ id: 'same-bundle' }, loadBundleTitleMap(window.localStorage, 'account-a'))).toBe('A 的标题')
    expect(bundleTitleOf({ id: 'same-bundle' }, loadBundleTitleMap(window.localStorage, 'account-b'))).toBe('B 的标题')
    expect(window.localStorage.getItem(BUNDLE_TITLE_STORAGE_KEY)).toBeNull()
    expect(window.localStorage.getItem(bundleTitleStorageKey('account-a'))).not.toBeNull()
    expect(window.localStorage.getItem(bundleTitleStorageKey('account-b'))).not.toBeNull()
  })

  it('旧版全局数据仅在无账号时回退;有账号不读取,新写入迁移到账号 key', () => {
    window.localStorage.setItem(BUNDLE_TITLE_STORAGE_KEY, JSON.stringify({ legacy: '升级前标题' }))

    expect(loadBundleTitleMap(window.localStorage, 'account-a')).toEqual({})
    expect(loadBundleTitleMap(window.localStorage, null)).toEqual({ legacy: '升级前标题' })
    rememberBundleTitle('new', '账号 A 新标题', window.localStorage, 'account-a')

    expect(loadBundleTitleMap(window.localStorage, 'account-a')).toEqual({ new: '账号 A 新标题' })
    expect(loadBundleTitleMap(window.localStorage, 'account-b')).toEqual({})
    expect(window.localStorage.getItem(BUNDLE_TITLE_STORAGE_KEY)).toBe(JSON.stringify({ legacy: '升级前标题' }))
  })

  it('bundleTitleOf:bundle 自带 title 优先,其次登记簿,最后旧记录默认标题', () => {
    rememberBundleTitle('b-persisted', '登记簿里的标题')
    // 1. 生成时附着/服务端返回的 title 最高优先
    expect(bundleTitleOf({ id: 'b-persisted', title: '附着的标题' })).toBe('附着的标题')
    // 2. 无附着时读本机登记簿
    expect(bundleTitleOf({ id: 'b-persisted' })).toBe('登记簿里的标题')
    // 3. 旧记录(无附着、未登记)回填默认标题
    expect(bundleTitleOf({ id: 'b-legacy' })).toBe(LEGACY_BUNDLE_TITLE)
    expect(LEGACY_BUNDLE_TITLE).toBe('每一步都算数')
  })

  it('空串标题是「明确无标题」,不回落默认标题', () => {
    rememberBundleTitle('b-blank', '')
    expect(bundleTitleOf({ id: 'b-blank' })).toBe('')
    expect(bundleTitleOf({ id: 'b-blank', title: '' })).toBe('')
  })

  it('登记簿超限淘汰最早记录,最新记录仍在', () => {
    for (let index = 0; index < BUNDLE_TITLE_MAX_ENTRIES + 5; index += 1) {
      rememberBundleTitle(`b-${index}`, `标题${index}`)
    }
    const map = loadBundleTitleMap()
    expect(Object.keys(map)).toHaveLength(BUNDLE_TITLE_MAX_ENTRIES)
    expect(map[`b-${BUNDLE_TITLE_MAX_ENTRIES + 4}`]).toBe(`标题${BUNDLE_TITLE_MAX_ENTRIES + 4}`)
    expect(map['b-0']).toBeUndefined()
  })

  it('损坏的存储数据当空表处理,不抛错', () => {
    window.localStorage.setItem(BUNDLE_TITLE_STORAGE_KEY, '{broken json')
    expect(loadBundleTitleMap()).toEqual({})
    window.localStorage.setItem(BUNDLE_TITLE_STORAGE_KEY, JSON.stringify(['not-an-object']))
    expect(loadBundleTitleMap()).toEqual({})
    window.localStorage.setItem(BUNDLE_TITLE_STORAGE_KEY, JSON.stringify({ b1: 42, b2: 'ok' }))
    expect(loadBundleTitleMap()).toEqual({ b2: 'ok' })
  })

  it('无账号时也只写 guest 命名空间,但仍可读取 legacy 全局表', () => {
    window.localStorage.removeItem('tingxian-active-account')
    window.sessionStorage.removeItem('tingxian-auth')
    rememberBundleTitle('guest-bundle', '访客标题')
    expect(window.localStorage.getItem(BUNDLE_TITLE_STORAGE_KEY)).toBeNull()
    expect(loadBundleTitleMap()).toEqual({ 'guest-bundle': '访客标题' })
  })
})
