import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import react from '@vitejs/plugin-react'
import { createServer } from 'vite'
import { launchCdpBrowser } from './regression-cdp.mjs'

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname))
const WORK = mkdtempSync(path.join(tmpdir(), 'tingxian-collection-layout-'))
const SCREENSHOT_DIR = process.env.COLLECTION_LAYOUT_SCREENSHOT_DIR
const VIEWPORTS = [[375, 812], [768, 1024], [1280, 900], [1920, 1080]]
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

const FIXTURE_HTML = `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>收藏布局测试</title></head><body><div class="app-shell"><div class="app-main"><div id="root"></div></div></div><script type="module">
import React from 'react'
import { createRoot } from 'react-dom/client'
import { CollectionAlbum } from '/src/components/collection/CollectionAlbum.tsx'
import '/src/styles.css'
import '/src/styles/game-ui.css'
import '/src/styles/duo-theme.css'
import '/src/styles/duo-cta.css'
import '/src/styles/duo-progress.css'
import '/src/styles/duo-layout.css'
import '/src/styles/duo-shell.css'
import '/src/styles/nunito.css'
import '/src/styles/duo-brand.css'
import '/src/styles/duo-final.css'
import '/src/styles/theme-library.css'
import '/src/styles/home-layout.css'
import '/src/styles/practice-layout.css'
import '/src/styles/rewards-layout.css'
import '/src/styles/secondary-layout.css'
import '/src/styles/shell-chrome.css'
import '/src/i18n.ts'

const populated = new URLSearchParams(location.search).get('state') === 'cards'
const makeCard = (id, title, rarity = 'common') => ({
  id, userId: 'layout-fixture', type: 'character', sourceId: id, sourceVersion: 'v1', rarity,
  imageAssetPath: 'layout-fixture/card.svg', imageStatus: 'ready', title, description: '',
  obtainedAt: '2026-11-01T08:00:00.000Z', duplicateCount: 0, isFavorite: id === 'card-b',
})
const cards = populated ? [
  makeCard('card-a', '胖哒的吉他', 'legendary'),
  makeCard('card-b', '星星舞台上的闪闪吉他', 'rare'),
  makeCard('card-c', '云朵音符'),
] : []
const types = ['character', 'reaction', 'equipment', 'stage-prop', 'skill', 'knowledge']
const overview = {
  cards,
  groups: Object.fromEntries(types.map((type) => [type, cards.filter((card) => card.type === type)])),
  stats: {
    total: cards.length,
    favorites: cards.filter((card) => card.isFavorite).length,
    duplicates: 0,
    byType: populated ? { character: cards.length } : {},
    byRarity: populated ? { legendary: 1, rare: 1, common: 1 } : {},
  },
}
window.__collectionFixtureMethods = []
window.fetch = async (input, init = {}) => {
  const method = String(init.method ?? 'GET').toUpperCase()
  window.__collectionFixtureMethods.push(method)
  const url = new URL(typeof input === 'string' ? input : input.url, location.href)
  const payload = url.pathname === '/api/v1/collection'
    ? overview
    : url.pathname === '/api/v1/daily-cards'
      ? { cards: [] }
      : { error: 'Unexpected fixture request' }
  const status = method === 'GET' && (url.pathname === '/api/v1/collection' || url.pathname === '/api/v1/daily-cards') ? 200 : 405
  return new Response(JSON.stringify(payload), { status, headers: { 'content-type': 'application/json' } })
}
sessionStorage.setItem('tingxian-auth', 'layout-fixture')
createRoot(document.getElementById('root')).render(React.createElement(CollectionAlbum))
</script></body></html>`

let vite
let browser
let socket
let baseUrl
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
  const text = await evaluate('document.body?.innerText?.slice(0, 800) ?? ""')
  throw new Error(`等待超时: ${expression}; ${text}`)
}

async function measure(width, height, state) {
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width === 375,
    screenOrientation: { type: width > height ? 'landscapePrimary' : 'portraitPrimary', angle: width > height ? 90 : 0 },
  })
  await send('Page.navigate', { url: `${baseUrl}/collection-layout?state=${state}` })
  await waitFor(`document.querySelectorAll('.collection-stats .collection-stat').length === 3 && document.querySelector('.daily-knowledge-history-empty')`)
  if (state === 'cards') {
    await waitFor(`[...document.querySelectorAll('.collection-card-img')].length === 3 && [...document.querySelectorAll('.collection-card-img')].every((img) => img.complete && img.naturalWidth > 0)`)
  }
  await evaluate('document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve))))')
  const geometry = await evaluate(`(() => {
    const box = (element) => {
      if (!element) return null
      const rect = element.getBoundingClientRect()
      return {
        left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        width: rect.width, height: rect.height,
        clientWidth: element.clientWidth, scrollWidth: element.scrollWidth,
      }
    }
    const stats = document.querySelector('.collection-stats')
    return {
      viewport: [innerWidth, innerHeight],
      scrollWidth: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth),
      stats: box(stats),
      statItems: [...document.querySelectorAll('.collection-stat')].map((item) => ({
        text: item.textContent.replace(/\\s+/g, ' ').trim(),
        ...box(item),
      })),
      hero: box(document.querySelector('.collection-hero-empty')),
      groupTitles: [...document.querySelectorAll('.collection-group-title')].map((item) => item.textContent.replace(/\\s+/g, ' ').trim()),
      hints: [...document.querySelectorAll('.collection-empty-hint')].map((item) => ({
        text: item.textContent.replace(/\\s+/g, ' ').trim(),
        ...box(item),
      })),
      knowledge: document.querySelector('.daily-knowledge-history')?.textContent.replace(/\\s+/g, ' ').trim() ?? '',
      cards: [...document.querySelectorAll('.collection-grid .collection-card')].map((card) => {
        const image = card.querySelector('img')
        const name = card.querySelector('.collection-card-name')
        return {
          card: box(card), image: box(image), name: box(name),
          nameText: name?.textContent ?? '',
          imageLoaded: Boolean(image?.complete && image.naturalWidth > 0),
        }
      }),
      methods: window.__collectionFixtureMethods,
    }
  })()`)
  console.log(`GEOMETRY ${state}-${width}x${height} ${JSON.stringify(geometry)}`)
  if (SCREENSHOT_DIR) {
    const screenshot = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true })
    writeFileSync(path.join(SCREENSHOT_DIR, `${state}-${width}x${height}.png`), Buffer.from(screenshot.result.data, 'base64'))
  }
  return geometry
}

function assertNoOverflow(geometry) {
  assert.ok(geometry.scrollWidth <= geometry.viewport[0] + 1, `页面横向溢出: scrollWidth=${geometry.scrollWidth}, viewport=${geometry.viewport[0]}`)
  assert.ok(geometry.methods.every((method) => method === 'GET'), `测试夹具不得发出写请求: ${geometry.methods.join(', ')}`)
}

before(async () => {
  if (SCREENSHOT_DIR) mkdirSync(SCREENSHOT_DIR, { recursive: true })
  const port = await freePort()
  baseUrl = `http://127.0.0.1:${port}`
  vite = await createServer({
    configFile: false,
    root: ROOT,
    logLevel: 'error',
    plugins: [react(), {
      name: 'collection-layout-fixture',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const url = new URL(req.url ?? '/', 'http://localhost')
          if (url.pathname === '/media/layout-fixture/card.svg') {
            res.setHeader('content-type', 'image/svg+xml')
            res.end('<svg xmlns="http://www.w3.org/2000/svg" width="240" height="240"><rect width="240" height="240" fill="#e3defb"/><circle cx="120" cy="120" r="72" fill="#8a7bf7"/></svg>')
            return
          }
          if (url.pathname !== '/collection-layout') { next(); return }
          res.setHeader('content-type', 'text/html')
          void server.transformIndexHtml(req.url ?? '/collection-layout', FIXTURE_HTML).then((html) => res.end(html), next)
        })
      },
    }],
    server: { host: '127.0.0.1', port, strictPort: true, hmr: false },
  })
  await vite.listen()

  const env = { ...process.env }
  for (const key of Object.keys(env)) {
    if (/^(MOONSHOT|KIMI|MINIMAX)_/i.test(key) || key === 'NODE_OPTIONS') delete env[key]
  }
  browser = await launchCdpBrowser({ env, width: 375, height: 812, timeoutMs: 30_000 })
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
})

after(async () => {
  if (socket) socket.close()
  if (browser) await Promise.race([browser.cleanup(), sleep(2000)])
  if (vite) await Promise.race([vite.close(), sleep(2000)])
  rmSync(WORK, { recursive: true, force: true })
})

for (const [width, height] of VIEWPORTS) {
  test(`${width}×${height} 收藏统计三项同排等宽，文字完整且页面无横向溢出`, async () => {
    const geometry = await measure(width, height, 'empty')
    assert.deepEqual(geometry.statItems.map((item) => item.text), ['已收集 0 张', '传说 0 张', '最爱 0 张'])
    assert.ok(geometry.statItems.every((item) => Math.abs(item.top - geometry.statItems[0].top) <= 1), '三项统计不得出现孤行')
    for (const item of geometry.statItems) {
      assert.ok(Math.abs(item.width - geometry.statItems[0].width) <= 1, `统计项不等宽: ${item.text}`)
      assert.ok(item.scrollWidth <= item.clientWidth + 1, `统计文字被裁切: ${item.text}`)
    }
    assertNoOverflow(geometry)
  })

  test(`${width}×${height} 空态保留分类、知识卡和下一步指引，同时收敛连续大框`, async () => {
    const geometry = await measure(width, height, 'empty')
    assert.equal(geometry.groupTitles.length, 7, '六个卡牌分类与彩蛋分类都应保留')
    assert.ok(geometry.hero, '必须保留全册空态引导')
    assert.match(geometry.knowledge, /完成今天的练习后，这张卡片就会出现在这里/)
    assert.equal(geometry.hints.length, 6, '五个卡牌分类与彩蛋的下一步指引都应保留')
    assert.ok(geometry.hints.every((hint) => /宝箱|探险地图/.test(hint.text)))
    assert.ok(geometry.hero.height <= (width === 375 ? 160 : 144), `全册空态仍过高: ${geometry.hero.height}px`)
    const hintLimit = width === 375 ? 64 : 48
    assert.ok(geometry.hints.every((hint) => hint.height <= hintLimit), `分组空态仍是连续大框: ${geometry.hints.map((hint) => hint.height).join(', ')}`)
    assertNoOverflow(geometry)
  })

  test(`${width}×${height} 有卡状态的图片、文字和卡片对齐且不溢出`, async () => {
    const geometry = await measure(width, height, 'cards')
    assert.equal(geometry.cards.length, 3)
    for (const [index, item] of geometry.cards.entries()) {
      assert.ok(item.imageLoaded, `图片 ${index + 1} 必须真实加载成功`)
      assert.ok(Math.abs(item.image.width - item.image.height) <= 1, `卡片图片 ${index + 1} 应保持方形画幅`)
      assert.ok(item.image.left >= item.card.left - 1 && item.image.right <= item.card.right + 1, `图片 ${index + 1} 超出卡片`)
      assert.ok(item.nameText.length > 0 && item.name.scrollWidth <= item.name.clientWidth + 1, `卡名 ${index + 1} 被横向裁切`)
      const previous = geometry.cards[index - 1]
      if (previous && Math.abs(previous.card.top - item.card.top) <= 1) {
        assert.ok(Math.abs(previous.card.height - item.card.height) <= 1, '同一行卡片应等高')
        assert.ok(Math.abs(previous.image.width - item.image.width) <= 1, '同一行图片应等宽')
      }
    }
    assertNoOverflow(geometry)
  })
}
