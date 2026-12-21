import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test, { after, before } from 'node:test'
import react from '@vitejs/plugin-react'
import { build, preview } from 'vite'
import { launchCdpBrowser } from './regression-cdp.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const WORK = mkdtempSync(path.join(tmpdir(), 'tingxian-navigation-scroll-'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

let api
let vite
let browser
let socket
let baseUrl
let apiUrl
let sequence = 0
const pending = new Map()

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
    try {
      if (await evaluate(`Boolean(${expression})`)) return
    } catch {
      // A navigation can briefly destroy the current execution context.
    }
    await sleep(100)
  }
  const text = await evaluate('document.body?.innerText?.slice(0, 800) ?? ""').catch(() => '')
  throw new Error(`等待超时: ${expression}; ${text}`)
}

const waitText = (text) => waitFor(`document.body?.innerText.includes(${JSON.stringify(text)})`)

async function fixtureApi(pathname, method, body, cookie) {
  const response = await fetch(`${apiUrl}/api/v1${pathname}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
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

async function settle() {
  await evaluate(`(async () => {
    await document.fonts.ready
    await new Promise(requestAnimationFrame)
    await new Promise(requestAnimationFrame)
    return true
  })()`)
}

async function openHome(width, height) {
  await setViewport(width, height)
  await send('Page.navigate', { url: `${baseUrl}/#home` })
  await waitFor(`document.querySelector('.view-home') || [...document.querySelectorAll('button')].some((item) => item.textContent.includes('先用《欢乐颂》示例谱开始'))`)
  const example = await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent.includes('先用《欢乐颂》示例谱开始'))
    if (!button) return false
    button.click()
    return true
  })()`)
  if (example) await waitFor(`document.querySelector('.view-home')`)
  await evaluate(`history.scrollRestoration = 'manual'; true`)
  await settle()
}

async function clickTab(label) {
  const clicked = await evaluate(`(() => {
    const candidates = [...document.querySelectorAll('.tab-bar button[aria-label=${JSON.stringify(label)}],.nav-links button[aria-label=${JSON.stringify(label)}]')]
    const button = candidates.find((item) => {
      const rect = item.getBoundingClientRect()
      return rect.width > 0 && rect.height > 0
    })
    if (!button) return false
    button.click()
    return true
  })()`)
  assert.ok(clicked, `找不到主导航: ${label}`)
}

async function clickButtonPart(text) {
  const clicked = await evaluate(`(() => {
    const button = [...document.querySelectorAll('.app-main button')].find((item) => item.textContent.includes(${JSON.stringify(text)}))
    if (!button) return false
    button.click()
    return true
  })()`)
  assert.ok(clicked, `找不到按钮: ${text}`)
}

async function openLongDetail() {
  await clickTab('奖励')
  await waitText('奖励与探险')
  await clickButtonPart('主角加点')
  await waitText('把点数加在喜欢的能力上')
  await settle()
}

async function scrollLongDetailToEnd(internal) {
  return evaluate(`(() => {
    const main = document.querySelector('.app-main')
    if (${internal}) {
      const max = main.scrollHeight - main.clientHeight
      main.scrollTop = max
      return { position: main.scrollTop, max, mode: 'app-main' }
    }
    const scrollingElement = document.scrollingElement
    const max = scrollingElement.scrollHeight - innerHeight
    window.scrollTo(0, max)
    return { position: window.scrollY, max, mode: 'window' }
  })()`)
}

async function openShortDetail() {
  await evaluate(`location.hash = '#dailyKnowledge'; true`)
  await waitFor(`document.querySelector('.daily-knowledge-history')`)
  await settle()
  return evaluate(`(() => {
    const main = document.querySelector('.app-main')
    return {
      appMainMax: main.scrollHeight - main.clientHeight,
      windowMax: document.scrollingElement.scrollHeight - innerHeight,
    }
  })()`)
}

async function backToLongDetail(internal) {
  await evaluate('history.back(); true')
  await waitText('把点数加在喜欢的能力上')
  await settle()
  return evaluate(`(${internal} ? document.querySelector('.app-main').scrollTop : window.scrollY)`)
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
      TINGXIAN_DB: path.join(WORK, 'navigation.db'),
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

  const username = `scroll${Date.now().toString(36)}`
  const registration = await fixtureApi('/auth/register', 'POST', {
    username,
    password: 'secret66',
    displayName: '滚动恢复测试',
  })
  const cookie = registration.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie?.startsWith('tingxian_sid='))
  await fixtureApi('/me/learner-profile', 'PATCH', { completeOnboarding: true }, cookie)
  const [name, value] = cookie.split('=')
  await send('Network.setCookie', { name, value, url: baseUrl, httpOnly: true, sameSite: 'Lax' })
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

test('844×390 长详情深滚到较短详情后，后退在新 DOM 提交后恢复 app-main', async () => {
  await openHome(844, 390)
  await openLongDetail()
  const before = await scrollLongDetailToEnd(true)
  assert.ok(before.position > 400, `长详情夹具需要足够滚动空间: ${JSON.stringify(before)}`)
  const short = await openShortDetail()
  assert.ok(short.appMainMax < before.position, `较短详情必须小于原滚动位置: ${JSON.stringify({ before, short })}`)
  const after = await backToLongDetail(true)
  console.log(`SCROLL 844x390 ${JSON.stringify({ before, short, after })}`)
  assert.equal(after, before.position, '旧详情 DOM 不得在恢复时钳制长详情滚动位置')
})

for (const [width, height] of [[375, 812], [1280, 900]]) {
  test(`${width}×${height} 文档滚动与 app-main 分开保存，后退恢复 window.scrollY`, async () => {
    await openHome(width, height)
    await openLongDetail()
    const before = await scrollLongDetailToEnd(false)
    assert.ok(before.position > 100, `长详情夹具需要足够文档滚动空间: ${JSON.stringify(before)}`)
    await openShortDetail()
    const after = await backToLongDetail(false)
    console.log(`SCROLL ${width}x${height} ${JSON.stringify({ before, after })}`)
    assert.equal(after, before.position, '存在的 app-main 不得把真实 window.scrollY 覆盖成 0')
  })
}
