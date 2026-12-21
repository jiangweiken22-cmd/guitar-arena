import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import react from '@vitejs/plugin-react'
import { build, preview } from 'vite'
import { launchCdpBrowser } from './regression-cdp.mjs'

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname))
const WORK = mkdtempSync(path.join(tmpdir(), 'tingxian-landscape-layout-'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const COMPACT_QUERY = '(max-width: 1023px) and (max-height: 500px) and (orientation: landscape)'

let api
let vite
let browser
let socket
let baseUrl
let apiUrl
let sequence = 0
const pending = new Map()
const runtimeErrors = []
const pendingRequests = new Map()

function freePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.once('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const port = probe.address().port
      probe.close(() => resolve(port))
    })
  })
}

async function waitReady(url) {
  for (let attempt = 0; attempt < 80; attempt += 1) {
    try {
      const response = await fetch(url, { signal: AbortSignal.timeout(500) })
      if (response.ok) return
    } catch {
      // The owned API may still be starting.
    }
    await sleep(100)
  }
  throw new Error(`服务未就绪: ${url}`)
}

function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++sequence
    const timeout = setTimeout(() => {
      pending.delete(id)
      reject(new Error(`CDP 超时: ${method}`))
    }, 10_000)
    pending.set(id, {
      resolve: (value) => { clearTimeout(timeout); resolve(value) },
      reject: (error) => { clearTimeout(timeout); reject(error) },
    })
    socket.send(JSON.stringify({ id, method, params }))
  })
}

async function evaluate(expression) {
    const response = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
    if (response.error) throw new Error(response.error.message)
    if (response.result?.exceptionDetails) {
      throw new Error(response.result.exceptionDetails.exception?.description ?? response.result.exceptionDetails.text)
    }
    return response.result?.result?.value
}

async function waitFor(expression, timeoutMs = 20_000) {
  const started = Date.now()
  while (Date.now() - started < timeoutMs) {
    if (await evaluate(`Boolean(${expression})`)) return
    await sleep(100)
  }
  const state = await evaluate(`({ url: location.href, readyState: document.readyState, text: document.body?.innerText?.slice(0, 500) ?? '', resources: performance.getEntriesByType('resource').map((entry) => ({ name: entry.name, duration: entry.duration, responseEnd: entry.responseEnd })).slice(-20) })`)
  throw new Error(`等待超时: ${expression}; ${JSON.stringify({ ...state, runtimeErrors, pendingRequests: [...pendingRequests.values()] })}`)
}

async function fixtureApi(pathname, method, body, cookie) {
  const response = await fetch(`${apiUrl}/api/v1${pathname}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
      ...(pathname === '/checkins' ? { 'idempotency-key': `landscape-layout-${body.date}` } : {}),
    },
    body: JSON.stringify(body),
  })
  if (!response.ok) throw new Error(`${method} ${pathname}: ${response.status} ${await response.text()}`)
  return response
}

async function setViewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 1280,
    screenOrientation: { type: width > height ? 'landscapePrimary' : 'portraitPrimary', angle: width > height ? 90 : 0 },
  })
  await sleep(100)
}

async function navigate(hash, readySelector) {
  await send('Page.navigate', { url: `${baseUrl}/${hash}` })
  await waitFor(`document.querySelector(${JSON.stringify(readySelector)})`)
  await evaluate('document.fonts.ready.then(() => true)')
  await sleep(500)
}

async function measure(hash, readySelector) {
  await navigate(hash, readySelector)
  return evaluate(`(() => {
    const box = (selector) => {
      const element = document.querySelector(selector)
      if (!element) return null
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return {
        top: rect.top,
        bottom: rect.bottom,
        left: rect.left,
        width: rect.width,
        height: rect.height,
        display: style.display,
        visibility: style.visibility,
      }
    }
    const main = document.querySelector('.app-main')
    return {
      viewport: [innerWidth, innerHeight],
      compact: matchMedia(${JSON.stringify(COMPACT_QUERY)}).matches,
      mainScrollTop: main?.scrollTop ?? null,
      nav: box('.app-shell > .nav'),
      status: box('.learning-status-bar'),
      tabBar: box('.tab-bar'),
      main: box('.app-main'),
      homeGreeting: box('.home-page-greeting'),
      homeHero: box('.home-practice-card'),
      warmupCard: box('.p13-welcome-card'),
      warmup: box('.p13-warmup-btn'),
      practiceHero: box('.practice-hero'),
      practiceTitle: box('.practice-hero-copy > h1'),
      practiceGuide: box('.view-practice.page > .sd-guide'),
      practiceGuideText: box('.view-practice.page > .sd-guide .sd-guide-text'),
      timerCard: box('.practice-timer-card'),
      timerHead: box('.practice-timer-card-head'),
      timerDisplay: box('.practice-timer-display'),
      timerToday: box('.practice-timer-today'),
      timerActions: box('.practice-timer-actions'),
      start: box('.practice-timer-toggle'),
    }
  })()`)
}

function report(name, geometry) {
  console.log(`GEOMETRY ${name} ${JSON.stringify(geometry)}`)
}

before(async () => {
  const apiPort = await freePort()
  const basePort = await freePort()
  apiUrl = `http://127.0.0.1:${apiPort}`
  baseUrl = `http://127.0.0.1:${basePort}`
  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(MOONSHOT|KIMI|MINIMAX)_/i.test(key) || key === 'NODE_OPTIONS') delete env[key]
  }
  api = spawn(process.execPath, ['server/server.mjs'], {
    cwd: ROOT,
    env: {
      ...env,
      API_HOST: '127.0.0.1',
      API_PORT: String(apiPort),
      TINGXIAN_DB: path.join(WORK, 'layout.db'),
      MEDIA_DIR: path.join(WORK, 'media'),
    },
    stdio: ['ignore', 'ignore', 'pipe'],
  })
  let apiErrors = ''
  api.stderr.on('data', (chunk) => { apiErrors = `${apiErrors}${chunk}`.slice(-4000) })
  api.once('exit', (code) => {
    if (code) console.error(`隔离 API 退出(${code}): ${apiErrors}`)
  })
  await waitReady(`${apiUrl}/api/health`)

  const outDir = path.join(WORK, 'dist')
  await build({
    configFile: false,
    root: ROOT,
    publicDir: false,
    plugins: [react()],
    logLevel: 'error',
    build: { outDir, emptyOutDir: true },
  })
  for (const name of ['brand-mark.png', 'favicon.svg', 'pwa-192.png', 'pwa-512.png', 'pwa-maskable-512.png']) {
    symlinkSync(path.join(ROOT, 'public', name), path.join(outDir, name))
  }
  mkdirSync(path.join(outDir, 'assets'), { recursive: true })
  for (const name of ['demo', 'generated']) {
    symlinkSync(path.join(ROOT, 'public', 'assets', name), path.join(outDir, 'assets', name))
  }
  vite = await preview({
    configFile: false,
    root: ROOT,
    logLevel: 'error',
    build: { outDir },
    preview: {
      host: '127.0.0.1',
      port: basePort,
      strictPort: true,
      proxy: {
        '/api': { target: apiUrl },
        '/media': { target: apiUrl },
      },
    },
  })

  browser = await launchCdpBrowser({ env, width: 844, height: 390, timeoutMs: 30_000 })
  assert.match(browser.browserPath, /Google Chrome/, '本测试必须运行真实 Google Chrome')
  const target = browser.targets.find((item) => item.type === 'page')
  socket = new WebSocket(target.webSocketDebuggerUrl)
  socket.onmessage = (event) => {
    const message = JSON.parse(event.data)
    if (message.method === 'Runtime.exceptionThrown') {
      runtimeErrors.push(message.params.exceptionDetails?.exception?.description ?? message.params.exceptionDetails?.text)
    }
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      runtimeErrors.push(message.params.args?.map((arg) => arg.value ?? arg.description ?? '').join(' '))
    }
    if (message.method === 'Network.requestWillBeSent') pendingRequests.set(message.params.requestId, message.params.request.url)
    if (message.method === 'Network.loadingFinished' || message.method === 'Network.loadingFailed') pendingRequests.delete(message.params.requestId)
    if (message.method === 'Network.loadingFailed') runtimeErrors.push(message.params.errorText)
    if (message.method === 'Network.responseReceived' && message.params.response.status >= 400) {
      runtimeErrors.push(`${message.params.response.status} ${message.params.response.url}`)
    }
    if (!message.id || !pending.has(message.id)) return
    const callbacks = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) callbacks.reject(new Error(message.error.message))
    else callbacks.resolve(message)
  }
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })
  await send('Runtime.enable')
  await send('Page.enable')
  await send('Network.enable')
  await setViewport(844, 390)

  const username = `layout${Date.now().toString(36)}`
  const registration = await fixtureApi('/auth/register', 'POST', {
    username,
    password: 'secret66',
    displayName: '横屏布局测试',
  })
  const cookie = registration.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie?.startsWith('tingxian_sid='))
  await fixtureApi('/me/learner-profile', 'PATCH', { completeOnboarding: true }, cookie)
  const past = new Date(Date.now() - 5 * 86_400_000).toISOString().slice(0, 10)
  await fixtureApi('/checkins', 'POST', { date: past, source: 'timer', minutes: 10 }, cookie)
  const [name, value] = cookie.split('=')
  await send('Network.setCookie', { name, value, url: baseUrl, httpOnly: true, sameSite: 'Lax' })

  await navigate('#home', '.score-gate')
  const example = await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent.includes('先用《欢乐颂》示例谱开始'))
    if (!button) return false
    button.click()
    return true
  })()`)
  if (example) await waitFor(`document.querySelector('.p13-warmup-btn')`)
})

after(async () => {
  if (socket) socket.close()
  if (browser) await Promise.race([browser.cleanup(), sleep(2000)])
  if (vite) await Promise.race([vite.close(), sleep(2000)])
  if (api && api.exitCode === null) {
    const exited = new Promise((resolve) => api.once('exit', resolve))
    api.kill('SIGKILL')
    await Promise.race([exited, sleep(2000)])
  }
  rmSync(WORK, { recursive: true, force: true })
})

test('844×390 首页热身按钮完整位于固定底栏之上', async () => {
  const geometry = await measure('#home', '.p13-warmup-btn')
  report('home-844x390', geometry)
  assert.equal(geometry.compact, true)
  assert.equal(geometry.mainScrollTop, 0)
  assert.ok(geometry.warmup.height >= 44, '热身按钮仍须保留触控高度')
  assert.ok(
    geometry.warmup.bottom <= geometry.tabBar.top + 0.5,
    `热身按钮下缘 ${geometry.warmup.bottom} 被底栏 ${geometry.tabBar.top} 遮挡`,
  )
})

test('844×390 练习主计时按钮在初始首屏完整可见且标题与提示未隐藏', async () => {
  const geometry = await measure('#practice', '.practice-timer-toggle')
  report('practice-844x390', geometry)
  assert.equal(geometry.compact, true)
  assert.equal(geometry.mainScrollTop, 0)
  assert.ok(geometry.practiceTitle.height > 0 && geometry.practiceTitle.display !== 'none')
  assert.ok(geometry.practiceGuideText.height > 0 && geometry.practiceGuideText.display !== 'none')
  assert.ok(geometry.start.height >= 44, '主计时按钮仍须保留触控高度')
  assert.ok(
    geometry.start.bottom <= geometry.tabBar.top + 0.5,
    `开始计时下缘 ${geometry.start.bottom} 超出底栏上缘 ${geometry.tabBar.top}`,
  )
})

test('375×812 竖屏继续使用原有手机 shell，不应用紧凑横屏几何', async () => {
  await setViewport(375, 812)
  const geometry = await measure('#practice', '.practice-timer-toggle')
  report('practice-375x812', geometry)
  assert.equal(geometry.compact, false)
  assert.equal(geometry.nav.height, 58)
  assert.equal(geometry.status.height, 54)
  assert.equal(Math.round(geometry.tabBar.height), 81)
  assert.equal(Math.round(geometry.practiceHero.height), 94)
})

test('1280×900 桌面继续使用侧栏且不显示底部标签栏', async () => {
  await setViewport(1280, 900)
  const geometry = await measure('#practice', '.practice-timer-toggle')
  report('practice-1280x900', geometry)
  assert.equal(geometry.compact, false)
  assert.equal(geometry.nav.width, 256)
  assert.equal(geometry.main.left, 256)
  assert.equal(geometry.tabBar.display, 'none')
  assert.ok(geometry.start.height >= 44)
})
