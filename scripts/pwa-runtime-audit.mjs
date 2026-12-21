#!/usr/bin/env node
/**
 * Read-only production PWA audit.
 *
 * It uses a disposable CDP profile, so it cannot clear or mutate the user's
 * browser data.  The audit records the active/waiting/controller workers,
 * precache entry hashes, a second same-origin tab, and anonymous responsive
 * geometry.  It deliberately does not log in or exercise write endpoints.
 *
 * Usage:
 *   PWA_AUDIT_URL=https://lianjita.com/ node scripts/pwa-runtime-audit.mjs
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { launchCdpBrowser } from './regression-cdp.mjs'

const BASE = (process.env.PWA_AUDIT_URL ?? 'https://lianjita.com/').replace(/\/?$/, '/')
const VIEWPORTS = [
  [320, 568], [390, 844], [430, 932],
  [768, 1024], [834, 1194], [1112, 834], [1440, 900],
]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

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
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    pending.set(id, (message) => message.error ? reject(new Error(message.error.message)) : resolve(message))
    ws.send(JSON.stringify({ id, method, params }))
  })
  const ready = new Promise((resolve, reject) => {
    ws.onopen = resolve
    ws.onerror = () => reject(new Error('CDP websocket failed'))
  })
  async function evaluate(expression) {
    await ready
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (response.result?.exceptionDetails) throw new Error(response.result.exceptionDetails.text ?? 'page evaluation failed')
    return response.result?.result?.value
  }
  async function enable() {
    await ready
    await send('Runtime.enable')
    await send('Page.enable')
  }
  async function close() {
    try { ws.close() } catch { /* already closed */ }
  }
  return { evaluate, enable, send, close }
}

async function targetsAt(port) {
  const response = await fetch(`http://127.0.0.1:${port}/json`)
  return response.json()
}

async function waitForTarget(port, predicate, timeoutMs = 5000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    const target = (await targetsAt(port)).find(predicate)
    if (target) return target
    await sleep(100)
  }
  throw new Error('timed out waiting for CDP page')
}

async function pageState(page) {
  return page.evaluate(`(async()=>{
    const registration = await navigator.serviceWorker?.getRegistration()
    const names = await caches.keys()
    const cacheEntries = []
    for (const name of names) {
      const cache = await caches.open(name)
      const keys = await cache.keys()
      cacheEntries.push({ name, count: keys.length, urls: keys.map((request) => new URL(request.url).pathname).filter((url) => /assets\\/index-[^/]+\\.(?:js|css)$/.test(url)) })
    }
    return {
      url: location.href,
      title: document.title,
      active: registration?.active?.scriptURL ?? null,
      waiting: registration?.waiting?.scriptURL ?? null,
      installing: registration?.installing?.scriptURL ?? null,
      controller: navigator.serviceWorker?.controller?.scriptURL ?? null,
      activeState: registration?.active?.state ?? null,
      cacheEntries,
      viewport: { width: innerWidth, height: innerHeight },
      scrollWidth: document.scrollingElement?.scrollWidth ?? null,
      clientWidth: document.documentElement.clientWidth,
      bodyText: document.body?.innerText?.slice(0, 120) ?? '',
    }
  })()`)
}

const browser = await launchCdpBrowser({ width: 390, height: 844 })
const pages = []
try {
  const firstTarget = browser.targets.find((target) => target.type === 'page')
  const first = connect(firstTarget)
  pages.push(first)
  await first.enable()
  await first.send('Page.navigate', { url: BASE })
  await sleep(1200)

  const indexResponse = await fetch(BASE)
  const indexHtml = await indexResponse.text()
  const scriptPath = indexHtml.match(/<script[^>]+src="([^"]+\.js)"/)?.[1] ?? null
  const swResponse = await fetch(new URL('sw.js', BASE))
  const swText = await swResponse.text()
  const precacheScripts = [...swText.matchAll(/url:"(assets\/index-[^"]+\.js)"/g)].map((match) => `/${match[1]}`)

  const firstState = await pageState(first)
  // CDP creates a distinct page target without touching any existing browser
  // profile. `window.open` is unreliable in headless Chrome because it may be
  // collapsed into the opener's target.
  const createdResponse = await fetch(`http://127.0.0.1:${browser.cdpPort}/json/new?${encodeURIComponent(BASE)}`, { method: 'PUT' })
  if (!createdResponse.ok) throw new Error(`CDP second-tab creation failed: ${createdResponse.status}`)
  const createdTarget = await createdResponse.json()
  const secondTarget = await waitForTarget(browser.cdpPort, (target) => target.type === 'page' && target.id === createdTarget.id)
  const second = connect(secondTarget)
  pages.push(second)
  await second.enable()
  await sleep(1200)
  const secondState = await pageState(second)

  const responsive = []
  for (const [width, height] of VIEWPORTS) {
    await first.send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: width < 768 })
    await sleep(80)
    const state = await first.evaluate(`({ width: innerWidth, height: innerHeight, scrollWidth: document.scrollingElement?.scrollWidth ?? null, clientWidth: document.documentElement.clientWidth, overflow: (document.scrollingElement?.scrollWidth ?? 0) > innerWidth + 1 })`)
    responsive.push({ requested: { width, height }, ...state })
  }

  const result = {
    checkedAt: new Date().toISOString(),
    url: BASE,
    headers: {
      index: { status: indexResponse.status, cacheControl: indexResponse.headers.get('cache-control'), etag: indexResponse.headers.get('etag') },
      serviceWorker: { status: swResponse.status, cacheControl: swResponse.headers.get('cache-control'), etag: swResponse.headers.get('etag') },
    },
    staticEntry: { scriptPath, precacheScripts },
    tabs: [
      { targetId: firstTarget.id, ...firstState },
      { targetId: secondTarget.id, ...secondState },
    ],
    responsive,
    checks: {
      distinctTabTargets: firstTarget.id !== secondTarget.id,
      bothControlled: [firstState, secondState].every((state) => state.controller?.endsWith('/sw.js')),
      noWaitingWorker: [firstState, secondState].every((state) => !state.waiting),
      precachePresent: [firstState, secondState].every((state) => state.cacheEntries.some((entry) => entry.count > 0)),
      precacheMatchesHtml: Boolean(scriptPath && precacheScripts.some((path) => path.endsWith(scriptPath))),
      noAnonymousHorizontalOverflow: responsive.every((state) => !state.overflow),
    },
    limitations: [
      'Anonymous pages only; no account state, practice audio, teacher/admin routes, or authenticated daily-card media were exercised.',
      'A clean disposable profile proves current-worker convergence only; it cannot prove an arbitrary previously suspended profile has already migrated.',
      'Real Safari, iPhone, and iPad hardware remain unverified by this Chromium CDP audit.',
    ],
  }
  const outputDir = process.env.PWA_AUDIT_OUTPUT ?? join(process.cwd(), 'output', 'playwright')
  mkdirSync(outputDir, { recursive: true })
  const output = join(outputDir, `pwa-runtime-audit-${Date.now()}.json`)
  writeFileSync(output, `${JSON.stringify(result, null, 2)}\n`)
  console.log(JSON.stringify({ output, ...result }, null, 2))
} finally {
  for (const page of pages) await page.close()
  await browser.cleanup()
}
