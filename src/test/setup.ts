import '@testing-library/jest-dom/vitest'
import 'fake-indexeddb/auto'
import { beforeEach, vi } from 'vitest'
import { mockAuthFetch, resetMockAuth } from './mockAuth'
import '../i18n'

// jsdom does not implement Blob object URLs. Uploaded-score flows use the
// browser API normally, so provide the smallest shared test-environment shim.
if (typeof URL.createObjectURL !== 'function') {
  Object.defineProperty(URL, 'createObjectURL', { configurable: true, value: () => 'blob:vitest-preview' })
}
if (typeof URL.revokeObjectURL !== 'function') {
  Object.defineProperty(URL, 'revokeObjectURL', { configurable: true, value: () => undefined })
}
// jsdom 的 window.scrollTo 只抛 Not implemented 警告;P12 路由用它回顶/恢复滚动,置为空实现
Object.defineProperty(window, 'scrollTo', { configurable: true, writable: true, value: () => undefined })

// P1:身份认证走服务端 /api/v1/*。测试环境全局拦截 fetch 到 mock 服务端(见 test/mockAuth.ts),
// 每个用例前重置用户表与覆盖处理器;各用例可用 setMockAuthUser / mockApiFetch / mockNonApiFetch 定制。
vi.stubGlobal('fetch', mockAuthFetch)
beforeEach(() => {
  resetMockAuth()
  // P12 hash 路由:同一文件内前一用例可能把 hash 留在详情页;每个用例回到应用入口,
  // 保证渲染初始视图与真实冷启动一致(刷新保留页面的行为由生产代码读 hash 决定)
  window.history.replaceState(null, '', window.location.pathname)
})
