/**
 * Keep an already-open PWA from running an old hashed bundle forever.
 *
 * The service worker still owns cache/offline behavior; these checks only ask
 * the browser to look for a newer worker while the app is visible.
 */
export const PWA_UPDATE_CHECK_INTERVAL_MS = 30 * 60 * 1000

export type UpdateServiceWorker = (reloadPage?: boolean) => Promise<void>

/** The plugin helper reloads even on external activation; gate navigation locally. */
export async function registerServiceWorkerWithPrompt(
  scriptUrl: string,
  onNeedRefresh: (updateSW: UpdateServiceWorker) => void,
  target: Window = window,
): Promise<() => void> {
  const workers = target.navigator.serviceWorker
  if (!workers) return () => undefined
  let registration: ServiceWorkerRegistration
  try {
    registration = await workers.register(scriptUrl)
  } catch {
    return () => undefined // No offline cache on first install; keep the online app usable.
  }
  // Some webviews/headless profiles report a serviceWorker container but resolve
  // register() to undefined; without this guard the next addEventListener throws.
  if (!registration) return () => undefined

  let hadController = Boolean(workers.controller)
  let accepted = false
  let reloading = false
  const reload = () => {
    if (!reloading) {
      reloading = true
      target.location.reload()
    }
  }
  const updateSW: UpdateServiceWorker = async (reloadPage = true) => {
    accepted = reloadPage
    if (registration.waiting) registration.waiting.postMessage({ type: 'SKIP_WAITING' })
    else if (reloadPage) reload() // Another tab may have already activated the update.
  }
  const prompt = () => onNeedRefresh(updateSW)
  const onControllerChange = () => {
    if (accepted) reload()
    else if (hadController) prompt()
    hadController = Boolean(workers.controller)
  }
  const observed = new Map<ServiceWorker, () => void>()
  const onUpdateFound = () => {
    const installing = registration.installing
    if (!installing || observed.has(installing)) return
    const onStateChange = () => {
      if (installing.state === 'installed' && workers.controller) prompt()
    }
    observed.set(installing, onStateChange)
    installing.addEventListener('statechange', onStateChange)
  }
  workers.addEventListener('controllerchange', onControllerChange)
  registration.addEventListener('updatefound', onUpdateFound)
  onUpdateFound()
  // A first install can briefly expose a waiting worker before this page has a
  // controller. There is no older app to update in that case, so do not show a
  // misleading refresh prompt; only prompt for a replacement of a controlled
  // page (or for a worker that becomes installed after one is already active).
  if (registration.waiting && workers.controller) prompt()
  const stopChecks = installServiceWorkerUpdateChecks(registration, { target })

  return () => {
    stopChecks()
    workers.removeEventListener('controllerchange', onControllerChange)
    registration.removeEventListener('updatefound', onUpdateFound)
    for (const [worker, listener] of observed) worker.removeEventListener('statechange', listener)
  }
}

export function installServiceWorkerUpdateChecks(
  registration: ServiceWorkerRegistration | undefined,
  options: {
    target?: Window
    intervalMs?: number
  } = {},
): () => void {
  if (!registration) return () => undefined

  const target = options.target ?? window
  const intervalMs = options.intervalMs ?? PWA_UPDATE_CHECK_INTERVAL_MS
  const check = () => {
    // Do not wake a hidden tab or replace a page while it is in the background.
    if (target.document.visibilityState !== 'visible') return
    void Promise.resolve().then(() => registration.update()).catch(() => {
      // Network failures are expected while offline; the current worker remains valid.
    })
  }
  const onVisibilityChange = () => {
    if (target.document.visibilityState === 'visible') check()
  }

  target.document.addEventListener('visibilitychange', onVisibilityChange)
  const timer = target.setInterval(check, intervalMs)

  // Check once as soon as registration completes. This closes the race where
  // a just-opened page receives an older registration while a deploy is
  // already serving a newer sw.js. Failed checks remain harmless offline.
  check()

  return () => {
    target.document.removeEventListener('visibilitychange', onVisibilityChange)
    target.clearInterval(timer)
  }
}
