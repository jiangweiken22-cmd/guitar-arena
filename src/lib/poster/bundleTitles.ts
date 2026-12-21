/**
 * 双卡海报(P7)标题的本机登记簿。
 *
 * 兼容层:新服务端会把标题随 poster_bundles 快照保存；本机登记簿继续兼容旧服务端
 * 和旧历史记录，并让当前设备在请求完成后立即使用自己的标题。
 *
 * 口径:
 * - 生成成功(含 502 诚实失败但拿到 bundle 行)时,把当时输入框里的标题按 bundle id
 *   登记到本机 localStorage;空串也登记(用户明确不要标题,与「未登记」区分);
 * - 读取优先级:bundle.title(服务端/生成时已附着)→ 登记簿 → 旧记录兜底;
 * - 旧记录兜底:登记簿上线前生成的海报找不回当时输入,统一回填工作区默认标题
 *   LEGACY_BUNDLE_TITLE(与工作区 DEFAULT_TITLE 同文),并在 UI 层如实展示;
 * - 登记簿只存在本机:换设备后历史海报标题回落兜底文案,不会伪造出别的标题。
 */

import type { PosterBundle } from '../api/posterBundle'

/** 旧记录(无 title)回填的默认标题,与 PosterBundleWorkspace 的 DEFAULT_TITLE 一致。 */
export const LEGACY_BUNDLE_TITLE = '每一步都算数'

export const BUNDLE_TITLE_STORAGE_KEY = 'tingxian-poster-bundle-titles'
/** 账号隔离登记簿的 key 前缀;BUNDLE_TITLE_STORAGE_KEY 本身永久保留为旧版 key。 */
export const BUNDLE_TITLE_STORAGE_KEY_PREFIX = `${BUNDLE_TITLE_STORAGE_KEY}:`
export const BUNDLE_TITLE_GUEST_NAMESPACE = 'guest'

/** 登记簿上限(条):超出时淘汰最早登记的,避免 localStorage 无限增长。 */
export const BUNDLE_TITLE_MAX_ENTRIES = 200

export type BundleTitleMap = Record<string, string>
export type BundleTitleAccount = string | null | undefined

function safeStorage(): Storage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null // 隐私模式等场景读不到 localStorage,登记簿退化为内存外无持久化
  }
}

/**
 * 读取当前账号:active-account 是正式命名空间;sessionStorage 仅作登录切换瞬间的回退。
 * 不把用户名直接拼入 key,避免特殊字符造成 key 碰撞。
 */
function currentBundleTitleAccount(storage: Storage | null): string | null {
  try {
    const activeAccount = storage?.getItem('tingxian-active-account')?.trim()
    if (activeAccount) return activeAccount
    const sessionAccount = typeof window !== 'undefined' ? window.sessionStorage.getItem('tingxian-auth')?.trim() : undefined
    return sessionAccount || null
  } catch {
    return null
  }
}

/** 返回账号(或 guest)专属 key;旧版全局 key 不经过此函数写入。 */
export function bundleTitleStorageKey(account: BundleTitleAccount): string {
  const namespace = account?.trim() || BUNDLE_TITLE_GUEST_NAMESPACE
  return `${BUNDLE_TITLE_STORAGE_KEY_PREFIX}${encodeURIComponent(namespace)}`
}

function parseBundleTitleMap(raw: string | null): BundleTitleMap | null {
  if (!raw) return null
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null
    const map: BundleTitleMap = {}
    for (const [id, title] of Object.entries(parsed)) {
      if (typeof title === 'string') map[id] = title
    }
    return map
  } catch {
    return null
  }
}

/**
 * 读出当前账号的登记表。
 * - 有账号:只读账号 key;绝不读取无法归属账号的旧版全局 key,避免 A/B 串读;
 * - 无账号:读 guest key,再回退旧版全局 key,兼容未登录旧页面/旧记录;
 * - 新写入从不写回旧版全局 key,避免 A/B 继续串写。
 */
export function loadBundleTitleMap(
  storage: Storage | null = safeStorage(),
  account: BundleTitleAccount = currentBundleTitleAccount(storage),
): BundleTitleMap {
  if (!storage) return {}
  try {
    const namespaced = parseBundleTitleMap(storage.getItem(bundleTitleStorageKey(account)))
    if (namespaced) return namespaced
    if (account?.trim()) return {}
    return parseBundleTitleMap(storage.getItem(BUNDLE_TITLE_STORAGE_KEY)) ?? {}
  } catch {
    return {}
  }
}

/**
 * 登记一张海报的标题(空串=明确不印标题)。重复登记同一 id 时更新并视为最新。
 * 写入失败(隐私模式/超限)静默放弃——标题只影响本机下载/预览,不影响海报本体。
 * account 只用于测试/调用方显式锁定账号;省略时读取当前本机账号。
 */
export function rememberBundleTitle(
  bundleId: string,
  title: string,
  storage: Storage | null = safeStorage(),
  account: BundleTitleAccount = currentBundleTitleAccount(storage),
): void {
  if (!storage || !bundleId) return
  try {
    const map = loadBundleTitleMap(storage, account)
    delete map[bundleId] // 重新插入到末尾,保持 Object.keys 顺序≈登记新旧
    map[bundleId] = title
    const keys = Object.keys(map)
    if (keys.length > BUNDLE_TITLE_MAX_ENTRIES) {
      for (const stale of keys.slice(0, keys.length - BUNDLE_TITLE_MAX_ENTRIES)) delete map[stale]
    }
    storage.setItem(bundleTitleStorageKey(account), JSON.stringify(map))
  } catch {
    // 见函数头注释:写不进去就不持久化,绝不因此报错
  }
}

/**
 * 解析一张海报「自己的」标题:
 * 1. bundle.title(生成时附着/服务端未来可能返回);2. 本机登记簿;3. 旧记录默认标题。
 * 返回空串是合法结果(用户当时选择不印标题),调用方不要再用别的标题覆盖。
 */
export function bundleTitleOf(
  bundle: Pick<PosterBundle, 'id'> & { title?: string },
  map: BundleTitleMap = loadBundleTitleMap(),
): string {
  if (typeof bundle.title === 'string') return bundle.title
  if (Object.prototype.hasOwnProperty.call(map, bundle.id)) return map[bundle.id]
  return LEGACY_BUNDLE_TITLE
}
