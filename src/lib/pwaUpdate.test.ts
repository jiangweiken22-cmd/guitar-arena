import { describe, expect, it, vi } from 'vitest'

import { installServiceWorkerUpdateChecks, PWA_UPDATE_CHECK_INTERVAL_MS, registerServiceWorkerWithPrompt } from './pwaUpdate'

function fakeWindow(initialVisibility: DocumentVisibilityState = 'hidden') {
  let visibilityState: DocumentVisibilityState = initialVisibility
  let visibilityHandler: (() => void) | undefined
  let intervalHandler: (() => void) | undefined
  let intervalDelay = 0
  let cleared = false
  const target = {
    document: {
      get visibilityState() { return visibilityState },
      addEventListener(_type: string, handler: EventListenerOrEventListenerObject) {
        visibilityHandler = handler as () => void
      },
      removeEventListener() { visibilityHandler = undefined },
    },
    setInterval(handler: () => void, delay: number) {
      intervalHandler = handler
      intervalDelay = delay
      return 7
    },
    clearInterval(id: number) {
      expect(id).toBe(7)
      cleared = true
    },
    setVisible() {
      visibilityState = 'visible'
      visibilityHandler?.()
    },
    tick() { intervalHandler?.() },
    get intervalDelay() { return intervalDelay },
    get cleared() { return cleared },
  } as unknown as Window & {
    setVisible: () => void
    tick: () => void
    readonly intervalDelay: number
    readonly cleared: boolean
  }
  return target
}

describe('PWA 更新检查', () => {
  it('register 返回 undefined 时安全退出（部分 webview 会这样）', async () => {
    const target = {
      navigator: { serviceWorker: { register: vi.fn().mockResolvedValue(undefined) } },
      location: { reload: vi.fn() },
    } as unknown as Window
    const dispose = await registerServiceWorkerWithPrompt('/sw.js', () => undefined, target)
    expect(typeof dispose).toBe('function')
    dispose()
  })

  it('注册完成且页面可见时立即检查新 worker', async () => {
    const target = fakeWindow('visible')
    const update = vi.fn().mockResolvedValue(undefined)
    const dispose = installServiceWorkerUpdateChecks({ update } as unknown as ServiceWorkerRegistration, { target })
    await Promise.resolve()
    expect(update).toHaveBeenCalledTimes(1)
    dispose()
  })

  it('页面回到前台或定时检查,隐藏页面不触发更新', async () => {
    const target = fakeWindow()
    const update = vi.fn().mockResolvedValue(undefined)
    const dispose = installServiceWorkerUpdateChecks({ update } as unknown as ServiceWorkerRegistration, { target })
    expect(target.intervalDelay).toBe(PWA_UPDATE_CHECK_INTERVAL_MS)

    target.tick()
    expect(update).not.toHaveBeenCalled()
    target.setVisible()
    target.tick()
    await Promise.resolve()
    expect(update).toHaveBeenCalledTimes(2)
    dispose()
    expect(target.cleared).toBe(true)
  })

  it('网络失败静默保留当前 Service Worker', async () => {
    const target = fakeWindow()
    const update = vi.fn().mockRejectedValue(new Error('offline'))
    const dispose = installServiceWorkerUpdateChecks({ update } as unknown as ServiceWorkerRegistration, { target, intervalMs: 1 })
    target.setVisible()
    await Promise.resolve()
    expect(update).toHaveBeenCalledTimes(1)
    dispose()
  })

  it('没有注册结果时不安装监听器', () => {
    expect(installServiceWorkerUpdateChecks(undefined)).toEqual(expect.any(Function))
  })
})
