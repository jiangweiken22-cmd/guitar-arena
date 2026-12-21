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
const WORK = mkdtempSync(path.join(tmpdir(), 'tingxian-tablet-navigation-'))
const LABELS = ['首页', '伙伴', '目标', '奖杯', '技能', '奖励']
const DESKTOP_LABELS = ['首页', '伙伴与卡牌', '目标与指导', '排行与奖杯', '技能中心', '积分与奖励']
const HASHES = ['#home', '#friends', '#teacherBoard', '#growth', '#skills', '#shop']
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
    if (await evaluate(`Boolean(${expression})`)) return
    await sleep(100)
  }
  const text = await evaluate('document.body?.innerText?.slice(0, 500) ?? ""')
  throw new Error(`等待超时: ${expression}; ${text}`)
}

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

async function measureHome(width, height) {
  await setViewport(width, height)
  await send('Page.navigate', { url: `${baseUrl}/#home` })
  await waitFor(`document.querySelector('.app-shell .nav-links') && document.querySelector('.home-practice-card')`)
  await evaluate('document.fonts.ready.then(() => true)')
  return evaluate(`(() => {
    const box = (element) => {
      if (!element) return null
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return {
        left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        width: rect.width, height: rect.height,
        display: style.display, visibility: style.visibility,
      }
    }
    const items = [...document.querySelectorAll('.app-shell .nav-links button')].map((button) => {
      const label = button.querySelector('span')
      const icon = button.querySelector('svg')
      const buttonBox = box(button)
      const labelBox = box(label)
      const iconBox = box(icon)
      const hit = document.elementFromPoint(buttonBox.left + buttonBox.width / 2, buttonBox.top + buttonBox.height / 2)
      return {
        text: label?.textContent.trim() ?? '',
        button: buttonBox,
        label: labelBox,
        icon: iconBox,
        labelVisible: Boolean(label && labelBox.display !== 'none' && labelBox.visibility !== 'hidden' && labelBox.width > 0 && labelBox.height > 0),
        labelFits: Boolean(label && label.scrollWidth <= label.clientWidth + 1 && labelBox.left >= buttonBox.left - 0.5 && labelBox.right <= buttonBox.right + 0.5 && labelBox.top >= buttonBox.top - 0.5 && labelBox.bottom <= buttonBox.bottom + 0.5),
        vertical: Boolean(iconBox && labelBox && iconBox.bottom <= labelBox.top + 0.5),
        hit: Boolean(hit && button.contains(hit)),
      }
    })
    const tabItems = [...document.querySelectorAll('.app-shell .tab-bar button')].map((button) => ({
      text: button.querySelector('span')?.textContent.trim() ?? '',
      box: box(button),
    }))
    const scroller = document.scrollingElement || document.documentElement
    return {
      viewport: [innerWidth, innerHeight],
      nav: box(document.querySelector('.app-shell > .nav')),
      navLinks: box(document.querySelector('.app-shell .nav-links')),
      main: box(document.querySelector('.app-main')),
      tabBar: box(document.querySelector('.app-shell .tab-bar')),
      items,
      tabItems,
      overlap: items.some((item, index) => index > 0 && item.button.top < items[index - 1].button.bottom - 0.5),
      horizontalOverflow: scroller.scrollWidth > innerWidth + 1,
      scrollWidth: scroller.scrollWidth,
    }
  })()`)
}

function report(name, geometry) {
  console.log(`GEOMETRY ${name} ${JSON.stringify(geometry)}`)
}

function assertTabletGeometry(geometry) {
  assert.deepEqual(geometry.items.map((item) => item.text), LABELS)
  assert.equal(geometry.nav.width, 88, '平板不得扩大既有 88px 导航轨')
  assert.equal(geometry.main.left, 88, '主内容偏移必须继续等于导航轨宽度')
  assert.equal(geometry.tabBar.display, 'none')
  assert.equal(geometry.horizontalOverflow, false, `横向溢出: scrollWidth=${geometry.scrollWidth}`)
  assert.equal(geometry.overlap, false, '主导航按钮不得重叠')
  for (const [index, item] of geometry.items.entries()) {
    assert.ok(item.labelVisible, `${LABELS[index]} 的现有文字标签必须在平板可见`)
    assert.ok(item.labelFits, `${LABELS[index]} 标签必须完整位于按钮内且不被裁切`)
    assert.ok(item.vertical, `${LABELS[index]} 必须采用图标在上、文字在下的纵向排列`)
    assert.ok(item.button.width >= 44 && item.button.height >= 44, `${LABELS[index]} 命中区必须至少 44×44`)
    assert.ok(item.hit, `${LABELS[index]} 中心点必须真实命中对应按钮`)
  }
}

async function clickThroughMainNavigation() {
  for (const [index, label] of LABELS.entries()) {
    const point = await evaluate(`(() => {
      const button = [...document.querySelectorAll('.nav-links button')].find(b => b.textContent.trim() === ${JSON.stringify(label)})
      if (!button) return null
      const rect = button.getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })()`)
    assert.ok(point, `${label} 必须可定位`)
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: point.x, y: point.y })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: point.x, y: point.y })
    await waitFor(`location.hash === ${JSON.stringify(HASHES[index])}`)
  }
  const home = await evaluate(`(() => {
    const rect = document.querySelector('.nav-links button[aria-label="首页"]').getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: home.x, y: home.y })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: home.x, y: home.y })
  await waitFor(`location.hash === '#home'`)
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

  browser = await launchCdpBrowser({ env, width: 768, height: 1024, timeoutMs: 30_000 })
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

  const username = `tablet${Date.now().toString(36)}`
  const registration = await fixtureApi('/auth/register', 'POST', {
    username,
    password: 'secret66',
    displayName: '平板导航测试',
  })
  const cookie = registration.headers.get('set-cookie')?.split(';')[0]
  assert.ok(cookie?.startsWith('tingxian_sid='))
  await fixtureApi('/me/learner-profile', 'PATCH', { completeOnboarding: true }, cookie)
  const [name, value] = cookie.split('=')
  await send('Network.setCookie', { name, value, url: baseUrl, httpOnly: true, sameSite: 'Lax' })

  await setViewport(768, 1024)
  await send('Page.navigate', { url: `${baseUrl}/#home` })
  await waitFor(`document.querySelector('.score-gate')`)
  const example = await evaluate(`(() => {
    const button = [...document.querySelectorAll('button')].find((item) => item.textContent.includes('先用《欢乐颂》示例谱开始'))
    if (!button) return false
    button.click()
    return true
  })()`)
  assert.ok(example)
  await waitFor(`document.querySelector('.app-shell .nav-links') && document.querySelector('.home-practice-card')`)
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

for (const [width, height] of [[768, 1024], [1024, 768]]) {
  test(`${width}×${height} 平板一级导航显示五个短标签且可真实点击`, async () => {
    const geometry = await measureHome(width, height)
    report(`home-${width}x${height}`, geometry)
    assertTabletGeometry(geometry)
    await clickThroughMainNavigation()
  })
}

test('375×812 保持底部五项标签，平板规则不得介入手机壳层', async () => {
  const geometry = await measureHome(375, 812)
  report('home-375x812', geometry)
  assert.equal(geometry.navLinks.display, 'none')
  assert.notEqual(geometry.tabBar.display, 'none')
  assert.deepEqual(geometry.tabItems.map((item) => item.text), LABELS)
  assert.equal(geometry.tabItems.every((item) => item.box.width > 0 && item.box.height >= 44), true)
  assert.equal(geometry.horizontalOverflow, false)
})

test('1280×900 保持 256px 桌面文字侧栏', async () => {
  const geometry = await measureHome(1280, 900)
  report('home-1280x900', geometry)
  assert.equal(geometry.nav.width, 256)
  assert.equal(geometry.main.left, 256)
  assert.equal(geometry.tabBar.display, 'none')
  assert.deepEqual(geometry.items.map((item) => item.text), DESKTOP_LABELS)
  assert.equal(geometry.items.every((item) => item.labelVisible && item.hit), true)
  assert.equal(geometry.horizontalOverflow, false)
})
