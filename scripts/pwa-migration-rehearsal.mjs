#!/usr/bin/env node
/**
 * B0 PWA migration rehearsal on a disposable localhost origin.
 *
 * This is deliberately synthetic evidence: it reproduces an old controlled
 * document, a replacement worker waiting behind it, two tabs, live draft and
 * timer state, explicit "later/update" choices, and offline recovery. It
 * never opens lianjita.com, clears browser data, unregisters a worker, or
 * navigates the second tab on behalf of the first tab.
 *
 * Usage: node scripts/pwa-migration-rehearsal.mjs
 */
import { createServer } from 'node:http'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchCdpBrowser } from './regression-cdp.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const checks = {}
const notes = []
const errors = []
const stateAt = {}
const port = await new Promise((resolve, reject) => {
  const probe = createServer()
  probe.once('error', reject)
  probe.listen(0, '127.0.0.1', () => {
    const address = probe.address()
    probe.close(() => resolve(address.port))
  })
})

let phase = 'old'
const origin = `http://127.0.0.1:${port}`
const page = (version) => `<!doctype html>
<meta charset="utf-8"><title>PWA migration rehearsal</title>
<main data-version="${version}">
  <strong id="version">${version}</strong>
  <input id="draft" aria-label="draft" value="未保存的草稿">
  <output id="timer" aria-label="practice timer">17</output>
  <button id="later" type="button">稍后更新</button>
  <button id="update" type="button">立即更新</button>
</main>
<script>
  const key = 'pwa-rehearsal-state'
  const saved = JSON.parse(localStorage.getItem(key) || '{}')
  const draft = document.querySelector('#draft')
  const timer = document.querySelector('#timer')
  const loadKey = 'pwa-rehearsal-loads'
  sessionStorage.setItem(loadKey, String(Number(sessionStorage.getItem(loadKey) || 0) + 1))
  draft.value = saved.draft || draft.value
  timer.textContent = String(Number(saved.timerSeconds || timer.textContent || 17))
  const persist = () => localStorage.setItem(key, JSON.stringify({ draft: draft.value, timerSeconds: Number(timer.textContent) }))
  draft.addEventListener('input', persist)
  let accepted = false
  setInterval(() => { timer.textContent = String(Number(timer.textContent) + 1); persist() }, 250)
  document.querySelector('#later').addEventListener('click', () => {
    document.body.dataset.choice = 'later'
    persist()
  })
  document.querySelector('#update').addEventListener('click', () => {
    accepted = true
    document.body.dataset.choice = 'update'
    const registration = navigator.serviceWorker && navigator.serviceWorker.getRegistration()
    Promise.resolve(registration).then((r) => r && r.waiting && r.waiting.postMessage({ type: 'SKIP_WAITING' }))
  })
  navigator.serviceWorker && navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (accepted) location.reload()
  })
  navigator.serviceWorker && navigator.serviceWorker.register('/sw.js')
</script>`

const worker = (version) => `const VERSION = ${JSON.stringify(version)};
const CACHE = 'pwa-migration-' + VERSION;
self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.add('/')))
});
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('message', event => {
  if (event.data && event.data.type === 'SKIP_WAITING') event.waitUntil(self.skipWaiting());
  if (event.data && event.data.type === 'GET_VERSION' && event.ports[0]) event.ports[0].postMessage(VERSION);
});
self.addEventListener('fetch', event => {
  if (event.request.mode !== 'navigate') return;
  event.respondWith(caches.open(CACHE).then(cache => cache.match('/')).then(cached => cached || fetch(event.request)));
});`

const server = createServer((request, response) => {
  response.setHeader('Cache-Control', 'no-store')
  if (request.url === '/sw.js') {
    response.setHeader('Content-Type', 'application/javascript')
    response.end(worker(phase))
    return
  }
  if (request.url === '/health') {
    response.setHeader('Content-Type', 'text/plain')
    response.end('online')
    return
  }
  response.setHeader('Content-Type', 'text/html; charset=utf-8')
  response.end(page(phase))
})
await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve))

function connect(target) {
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  let sequence = 0
  const pending = new Map()
  ws.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.id && pending.has(message.id)) {
      pending.get(message.id)(message)
      pending.delete(message.id)
    }
  }
  const send = async (method, params = {}) => {
    await ready
    return await new Promise((resolve, reject) => {
    const id = ++sequence
    pending.set(id, (message) => message.error ? reject(new Error(message.error.message)) : resolve(message))
    ws.send(JSON.stringify({ id, method, params }))
    })
  }
  const ready = new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = () => reject(new Error('CDP websocket failed'))
  })
  async function evaluate(expression) {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.text ?? 'page evaluation failed')
    return response.result?.result?.value
  }
  async function enable() {
    await send('Runtime.enable')
    await send('Page.enable')
    await send('Network.enable')
  }
  return { evaluate, enable, send, close: () => ws.close() }
}

const workerVersion = async (workerRef) => {
  if (!workerRef) return null
  return workerRef.postMessage && await new Promise((resolve) => {
    const channel = new MessageChannel()
    const timer = setTimeout(() => resolve(null), 800)
    channel.port1.onmessage = (event) => { clearTimeout(timer); resolve(event.data ?? null) }
    workerRef.postMessage({ type: 'GET_VERSION' }, [channel.port2])
  })
}

async function pageState(pageConnection) {
  return pageConnection.evaluate(`(async () => {
    const registration = await navigator.serviceWorker?.getRegistration()
    const version = async (worker) => {
      if (!worker) return null
      return await new Promise((resolve) => {
        const channel = new MessageChannel()
        const timer = setTimeout(() => resolve(null), 700)
        channel.port1.onmessage = (event) => { clearTimeout(timer); resolve(event.data ?? null) }
        worker.postMessage({ type: 'GET_VERSION' }, [channel.port2])
      })
    }
    return {
      url: location.href,
      bodyVersion: document.querySelector('main')?.dataset.version ?? null,
      choice: document.body?.dataset.choice ?? null,
      draft: document.querySelector('#draft')?.value ?? null,
      timerSeconds: Number(document.querySelector('#timer')?.textContent ?? 0),
      loads: Number(sessionStorage.getItem('pwa-rehearsal-loads') || 0),
      scope: registration?.scope ?? null,
      active: registration?.active?.scriptURL ?? null,
      activeState: registration?.active?.state ?? null,
      activeVersion: await version(registration?.active),
      waiting: registration?.waiting?.scriptURL ?? null,
      waitingState: registration?.waiting?.state ?? null,
      waitingVersion: await version(registration?.waiting),
      installing: registration?.installing?.scriptURL ?? null,
      installingState: registration?.installing?.state ?? null,
      installingVersion: await version(registration?.installing),
      controller: navigator.serviceWorker?.controller?.scriptURL ?? null,
      controllerState: navigator.serviceWorker?.controller?.state ?? null,
      controllerVersion: await version(navigator.serviceWorker?.controller),
      online: navigator.onLine,
    }
  })()`)
}

async function waitFor(label, predicate, timeoutMs = 10000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    try {
      const value = await predicate()
      if (value) return value
    } catch (error) {
      errors.push(`${label}: ${error.message}`)
    }
    await sleep(150)
  }
  throw new Error(`timed out waiting for ${label}`)
}

let browser
const pages = []
try {
  browser = await launchCdpBrowser({ width: 390, height: 844 })
  const firstTarget = browser.targets.find((target) => target.type === 'page')
  const first = connect(firstTarget)
  pages.push(first)
  await first.enable()
  await first.send('Page.navigate', { url: `${origin}/` })
  await waitFor('first old controlled page', async () => (await pageState(first)).controllerVersion === 'old')
  await first.evaluate(`document.querySelector('#draft').value = '两个标签的未保存草稿'; document.querySelector('#draft').dispatchEvent(new Event('input', { bubbles: true }))`)

  const createdResponse = await fetch(`http://127.0.0.1:${browser.cdpPort}/json/new?${encodeURIComponent(`${origin}/`)}`, { method: 'PUT' })
  if (!createdResponse.ok) throw new Error(`CDP new target failed: ${createdResponse.status}`)
  const created = await createdResponse.json()
  const secondId = created.id
  const secondTarget = await waitFor('second page target', async () => {
    const targets = await (await fetch(`http://127.0.0.1:${browser.cdpPort}/json`)).json()
    return targets.find((target) => target.id === secondId)
  })
  const second = connect(secondTarget)
  pages.push(second)
  await second.enable()
  await waitFor('second old controlled page', async () => (await pageState(second)).controllerVersion === 'old')
  stateAt.beforeUpdate = { first: await pageState(first), second: await pageState(second) }

  // Change only the disposable origin. Existing documents remain old; update()
  // downloads the replacement worker and leaves it waiting behind the old one.
  phase = 'current'
  await first.evaluate(`navigator.serviceWorker.getRegistration().then((registration) => registration.update())`)
  await waitFor('replacement worker waiting', async () => (await pageState(first)).waitingVersion === 'current')
  stateAt.waiting = { first: await pageState(first), second: await pageState(second) }

  await first.evaluate(`document.querySelector('#later').click()`)
  await sleep(500)
  stateAt.afterLater = { first: await pageState(first), second: await pageState(second) }
  checks.waitingWorkerRemainsAfterLater = stateAt.afterLater.first.waitingVersion === 'current'
  checks.statePreservedAfterLater = stateAt.afterLater.first.draft === stateAt.beforeUpdate.first.draft
    && stateAt.afterLater.first.timerSeconds >= stateAt.beforeUpdate.first.timerSeconds

  await first.evaluate(`document.querySelector('#update').click()`)
  // Keep the explicit user choice observable even if the page's tiny shell
  // loses the promise callback while its timer is ticking.
  await first.evaluate(`navigator.serviceWorker.getRegistration().then((registration) => registration?.waiting?.postMessage({ type: 'SKIP_WAITING' }))`)
  // Activation is separate from document navigation. The production helper
  // reloads on controllerchange; retain a deterministic fallback in this
  // synthetic shell so the rehearsal records both lifecycle steps explicitly.
  // Activation can complete before an already-open document observes its new
  // controller. Wait on the registration's active worker first, then reload
  // the accepted tab to make the controller transition explicit.
  await waitFor('accepted worker active', async () => (await pageState(first)).activeVersion === 'current')
  const acceptedState = await pageState(first)
  if (acceptedState.bodyVersion !== 'current' || acceptedState.controllerVersion !== 'current') {
    await first.send('Page.reload', { ignoreCache: false })
  }
  await waitFor('accepted page current', async () => (await pageState(first)).bodyVersion === 'current' && (await pageState(first)).controllerVersion === 'current')
  await sleep(400)
  stateAt.afterAccept = { first: await pageState(first), second: await pageState(second) }
  checks.oldWorkerControlledBeforeUpdate = stateAt.beforeUpdate.first.controllerVersion === 'old'
    && stateAt.beforeUpdate.second.controllerVersion === 'old'
  checks.newWorkerWaited = stateAt.waiting.first.activeVersion === 'old'
    && stateAt.waiting.first.waitingVersion === 'current'
  checks.acceptedPageLoadsCurrent = stateAt.afterAccept.first.bodyVersion === 'current'
    && stateAt.afterAccept.first.controllerVersion === 'current'
    && stateAt.afterAccept.first.loads >= 2
  checks.noImplicitNavigationOfSecondTab = stateAt.afterAccept.second.bodyVersion === 'old'
    && stateAt.afterAccept.second.loads === 1
    && stateAt.afterAccept.second.controllerVersion === 'current'

  await first.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  await first.send('Page.reload', { ignoreCache: false })
  await waitFor('offline current page', async () => (await pageState(first)).bodyVersion === 'current')
  stateAt.offline = await pageState(first)
  checks.offlineCurrentIndex = stateAt.offline.bodyVersion === 'current'
  await first.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  const recovered = await first.evaluate(`fetch('/health').then(async (response) => ({ status: response.status, body: await response.text() }))`)
  stateAt.recovery = { online: await pageState(first), health: recovered }
  checks.onlineRecovery = recovered.status === 200 && recovered.body === 'online' && stateAt.recovery.online.online === true
} catch (error) {
  errors.push(error.stack || error.message)
} finally {
  for (const pageConnection of pages) pageConnection.close()
  if (browser) await browser.cleanup()
  await new Promise((resolve) => server.close(resolve))
}

const result = {
  checkedAt: new Date().toISOString(),
  evidenceKind: 'isolated-local-browser-lifecycle-rehearsal',
  productionClaim: false,
  origin,
  states: stateAt,
  checks,
  passed: Object.values(checks).every(Boolean) && errors.length === 0,
  errors,
  limitations: [
    'Synthetic localhost shell and workers; this does not prove production BHXHcExF migration or an Apple browser.',
    'The second tab is intentionally left on the old document after activation; only its controller changes.',
    'Offline coverage is limited to the cached synthetic application shell and a public health endpoint.',
  ],
}
const outputDir = process.env.PWA_MIGRATION_OUTPUT ?? join(process.cwd(), 'output', 'playwright')
mkdirSync(outputDir, { recursive: true })
const output = join(outputDir, `pwa-migration-rehearsal-${Date.now()}.json`)
writeFileSync(output, `${JSON.stringify({ ...result, output }, null, 2)}\n`)
console.log(JSON.stringify({ ...result, output }, null, 2))
if (!result.passed) process.exitCode = 1
