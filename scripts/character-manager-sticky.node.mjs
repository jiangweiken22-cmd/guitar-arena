import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import test, { after, before } from 'node:test'
import react from '@vitejs/plugin-react'
import { build, preview } from 'vite'
import { launchCdpBrowser } from './regression-cdp.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const WORK = mkdtempSync(path.join(tmpdir(), 'tingxian-character-sticky-'))
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const characters = Array.from({ length: 13 }, (_, index) => {
  const id = `layout-${index + 1}`
  const stageStatus = index === 0 ? 'protagonist' : index < 6 ? 'companion' : 'candidate'
  return {
    id,
    userId: 'layout-user',
    source: 'custom',
    name: `测试伙伴${index + 1}`,
    role: stageStatus === 'protagonist' ? 'protagonist' : 'companion',
    personality: '温柔耐心',
    speciesOrType: '小狐狸',
    clothing: '连帽卫衣',
    colorPalette: ['#F3B73F'],
    favoriteElements: ['木吉他'],
    promptStatus: 'confirmed',
    assetVersion: 'v1',
    status: 'ready',
    approvedAssetId: `asset-${id}`,
    approvedVersion: 'v1',
    approvedAsset: { status: 'succeeded', assetPath: `layout/${id}.svg` },
    reactionAssetIds: [],
    stageStatus,
    createdAt: `2026-09-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
    updatedAt: `2026-09-${String(index + 1).padStart(2, '0')}T00:00:00.000Z`,
  }
})
const roster = {
  userId: 'layout-user',
  activeProtagonistId: characters[0].id,
  activeCompanionIds: characters.slice(1, 6).map((character) => character.id),
  candidateCharacterIds: characters.slice(6).map((character) => character.id),
  customCharacterIds: characters.map((character) => character.id),
  maxCustomCharacters: null,
  maxActiveCharacters: 6,
  updatedAt: '2026-09-13T00:00:00.000Z',
}

let browser
let vite
let socket
let sequence = 0
const pending = new Map()
const writes = []
const interceptionErrors = []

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
  if (response.exceptionDetails) {
    throw new Error(response.exceptionDetails.exception?.description ?? response.exceptionDetails.text)
  }
  return response.result?.value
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

function fulfill(requestId, body) {
  return send('Fetch.fulfillRequest', {
    requestId,
    responseCode: 200,
    responseHeaders: [{ name: 'content-type', value: 'application/json; charset=utf-8' }],
    body: Buffer.from(JSON.stringify(body)).toString('base64'),
  })
}

async function handleRequest(params) {
  const { requestId, request } = params
  const url = new URL(request.url)
  if (/^\/media\/layout\/layout-\d+\.svg$/.test(url.pathname)) {
    const id = url.pathname.match(/layout-(\d+)\.svg$/)?.[1] ?? '1'
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="96" height="96" viewBox="0 0 96 96"><rect width="96" height="96" rx="20" fill="#EEF0FB"/><circle cx="48" cy="48" r="30" fill="#7C5CBF"/><text x="48" y="55" text-anchor="middle" font-size="20" fill="white">${id}</text></svg>`
    await send('Fetch.fulfillRequest', {
      requestId,
      responseCode: 200,
      responseHeaders: [{ name: 'content-type', value: 'image/svg+xml' }],
      body: Buffer.from(svg).toString('base64'),
    })
    return
  }
  if (!url.pathname.startsWith('/api/')) {
    await send('Fetch.continueRequest', { requestId })
    return
  }
  if (request.method !== 'GET') {
    writes.push({ method: request.method, path: url.pathname })
    await send('Fetch.failRequest', { requestId, errorReason: 'Aborted' })
    return
  }
  if (url.pathname === '/api/v1/characters') {
    const limit = Number(url.searchParams.get('limit') ?? characters.length)
    const offset = Number(url.searchParams.get('cursor') ?? 0)
    const page = characters.slice(offset, offset + limit)
    await fulfill(requestId, {
      characters: page,
      roster,
      nextCursor: offset + limit < characters.length ? String(offset + limit) : null,
      total: characters.length,
    })
    return
  }
  await send('Fetch.failRequest', { requestId, errorReason: 'ConnectionFailed' })
}

async function setViewport(width, height) {
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height,
    deviceScaleFactor: 1,
    mobile: width < 1280,
    screenOrientation: { type: width > height ? 'landscapePrimary' : 'portraitPrimary', angle: width > height ? 90 : 0 },
  })
  await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
}

async function measure(label, position) {
  const geometry = await evaluate(`(async () => {
    const main = document.querySelector('.app-main')
    const internal = main && main.scrollHeight > main.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(main).overflowY)
    const scroller = internal ? main : document.scrollingElement
    scroller.scrollTop = ${JSON.stringify(position)} === 'mid'
      ? (scroller.scrollHeight - scroller.clientHeight) / 2
      : scroller.scrollHeight - scroller.clientHeight
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const read = (selector) => {
      const element = document.querySelector(selector)
      if (!element) return null
      const rect = element.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        display: getComputedStyle(element).display,
        position: getComputedStyle(element).position,
        hit: Boolean(hit && (element.contains(hit) || hit.contains(element))),
      }
    }
    const root = document.querySelector('.txchars-root')
    const page = root?.closest('main.page')
    const lastContent = read('.txchars-create-section')
    const contentBottom = lastContent
      ? scroller.scrollTop + lastContent.bottom - (internal ? main.getBoundingClientRect().top : 0)
      : null
    return {
      viewport: [innerWidth, innerHeight],
      scrollTop: scroller.scrollTop,
      scrollHeight: scroller.scrollHeight,
      clientHeight: scroller.clientHeight,
      bottomAtBottom: Math.abs(scroller.scrollTop + scroller.clientHeight - scroller.scrollHeight) <= 1,
      bottomResidualAfterLastContent: contentBottom === null ? null : scroller.scrollHeight - contentBottom,
      mainPaddingBottom: page ? parseFloat(getComputedStyle(page).paddingBottom) : null,
      rootPaddingBottom: root ? parseFloat(getComputedStyle(root).paddingBottom) : null,
      cardCount: document.querySelectorAll('.txchars-card:not(.txchars-card-create)').length,
      cardTops: [...document.querySelectorAll('.txchars-card:not(.txchars-card-create)')].slice(0, 3).map((card) => card.getBoundingClientRect().top),
      gridColumnCount: getComputedStyle(document.querySelector('.txchars-grid')).gridTemplateColumns.split(' ').length,
      overflowX: document.documentElement.scrollWidth - innerWidth,
      topbar: read('.app-topbar'),
      status: read('.learning-status-bar'),
      toolbar: read('.txchars-sticky-actions'),
      back: read('.character-back-button'),
      create: read('.txchars-sticky-create, .txchars-card-create'),
      lastContent,
    }
  })()`)
  console.log(`CHARACTER_STICKY ${label} ${JSON.stringify(geometry)}`)
  return geometry
}

async function measureGrid(width, height) {
  await setViewport(width, height)
  const geometry = await evaluate(`(async () => {
    const main = document.querySelector('.app-main')
    const internal = main && main.scrollHeight > main.clientHeight + 1 && ['auto', 'scroll'].includes(getComputedStyle(main).overflowY)
    const scroller = internal ? main : document.scrollingElement
    const cards = [...document.querySelectorAll('.txchars-card:not(.txchars-card-create)')]
    const images = cards.map((card) => card.querySelector('.txchars-card-img')).filter(Boolean)
    for (const image of images) {
      image.scrollIntoView({ block: 'center', inline: 'nearest' })
      await new Promise((resolve) => requestAnimationFrame(resolve))
      if (!image.complete) {
        await new Promise((resolve) => {
          image.addEventListener('load', resolve, { once: true })
          image.addEventListener('error', resolve, { once: true })
        })
      }
      await image.decode().catch(() => {})
    }
    scroller.scrollTop = (scroller.scrollHeight - scroller.clientHeight) / 2
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const rows = []
    for (const card of cards) {
      const rect = card.getBoundingClientRect()
      const row = rows.find((items) => Math.abs(items[0].top - rect.top) <= 1)
      if (row) row.push(rect)
      else rows.push([rect])
    }
    const read = (selector) => {
      const element = document.querySelector(selector)
      if (!element) return null
      const rect = element.getBoundingClientRect()
      const hit = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2)
      return {
        top: rect.top,
        bottom: rect.bottom,
        position: getComputedStyle(element).position,
        hit: Boolean(hit && (element.contains(hit) || hit.contains(element))),
      }
    }
    return {
      viewport: [innerWidth, innerHeight],
      cardCount: cards.length,
      rowCounts: rows.map((row) => row.length),
      cardHeights: cards.slice(0, 4).map((card) => card.getBoundingClientRect().height),
      cardRadii: cards.map((card) => getComputedStyle(card).borderRadius),
      mediaRatios: cards.slice(0, 4).map((card) => {
        const rect = card.querySelector('.txchars-card-media').getBoundingClientRect()
        return rect.width / rect.height
      }),
      images: images.map((image) => ({
        complete: image.complete,
        naturalWidth: image.naturalWidth,
        naturalHeight: image.naturalHeight,
        objectFit: getComputedStyle(image).objectFit,
      })),
      overflowX: document.documentElement.scrollWidth - innerWidth,
      sticky: read('.txchars-sticky-actions'),
    }
  })()`)
  console.log(`CHARACTER_GRID ${width}x${height} ${JSON.stringify(geometry)}`)
  return geometry
}

function assertReachable(geometry, label) {
  assert.equal(geometry.cardCount, 13, `${label} 应展开全部 13 位角色`)
  assert.ok(geometry.scrollHeight > geometry.clientHeight * 2, `${label} 应覆盖真实长页`)
  assert.ok(geometry.overflowX <= 1, `${label} 横向溢出 ${geometry.overflowX}px`)
  for (const action of ['back', 'create']) {
    const rect = geometry[action]
    assert.ok(rect, `${label} 缺少 ${action} 动作`)
    assert.ok(rect.top >= 0 && rect.bottom <= geometry.viewport[1], `${label} ${action} 已离开视口: ${JSON.stringify(rect)}`)
    assert.ok(rect.hit, `${label} ${action} 中心被其他内容遮挡`)
    assert.ok(rect.width >= 44 && rect.height >= 44, `${label} ${action} 触控目标小于 44px`)
  }
}

function assertStatusOffset(geometry, label) {
  assert.ok(geometry.toolbar && geometry.status, `${label} 缺少工具条或状态栏`)
  assert.equal(geometry.toolbar.position, 'sticky', `${label} 工具条应保持 sticky`)
  assert.ok(
    Math.abs(geometry.toolbar.top - geometry.status.bottom - 8) <= 1,
    `${label} 工具条 top=${geometry.toolbar.top}，应为状态栏底 ${geometry.status.bottom}+8`,
  )
}

async function click(selector) {
  const point = await evaluate(`(async () => {
    const element = document.querySelector(${JSON.stringify(selector)})
    if (!element) return null
    element.scrollIntoView({ block: 'center', inline: 'nearest' })
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    const rect = element.getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  assert.ok(point, `缺少可点击元素 ${selector}`)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...point, button: 'left', clickCount: 1 })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...point, button: 'left', clickCount: 1 })
}

before(async () => {
  const outDir = path.join(WORK, 'dist')
  await build({
    configFile: false,
    root: ROOT,
    publicDir: false,
    plugins: [react()],
    logLevel: 'error',
    build: { outDir, emptyOutDir: true },
  })
  vite = await preview({
    configFile: false,
    root: ROOT,
    logLevel: 'error',
    build: { outDir },
    preview: { host: '127.0.0.1', port: 0, strictPort: false },
  })
  const address = vite.httpServer.address()
  assert.ok(address && typeof address === 'object')
  const baseUrl = `http://127.0.0.1:${address.port}`

  browser = await launchCdpBrowser({ width: 375, height: 812, timeoutMs: 30_000 })
  assert.match(browser.browserPath, /Google Chrome/, '本测试必须运行真实 Google Chrome')
  const target = browser.targets.find((item) => item.type === 'page')
  socket = new WebSocket(target.webSocketDebuggerUrl)
  socket.onmessage = (event) => {
    const message = JSON.parse(String(event.data))
    if (message.method === 'Fetch.requestPaused') {
      void handleRequest(message.params).catch((error) => interceptionErrors.push(String(error)))
      return
    }
    if (!message.id || !pending.has(message.id)) return
    const callbacks = pending.get(message.id)
    pending.delete(message.id)
    if (message.error) callbacks.reject(new Error(message.error.message))
    else callbacks.resolve(message.result)
  }
  await new Promise((resolve, reject) => {
    socket.onopen = resolve
    socket.onerror = reject
  })
  await send('Runtime.enable')
  await send('Page.enable')
  await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  const snapshot = {
    user: { id: 'layout-user', username: 'test', displayName: '角色布局测试' },
    roles: ['learner'],
    learnerProfile: {
      dailyGoalMinutes: 20,
      weeklySessions: 5,
      timezone: 'Asia/Shanghai',
      onboardingCompletedAt: '2026-09-01T00:00:00.000Z',
    },
    cachedAt: '2026-09-13T00:00:00.000Z',
  }
  await send('Page.addScriptToEvaluateOnNewDocument', {
    source: `localStorage.setItem('tingxian-me-cache:test', ${JSON.stringify(JSON.stringify(snapshot))}); localStorage.setItem('tingxian-me-cache-last', 'test')`,
  })
  await setViewport(375, 812)
  await send('Page.navigate', { url: `${baseUrl}/#characters` })
  await waitFor(`document.querySelectorAll('.txchars-card:not(.txchars-card-create)').length === 12`)
  await click('.txchars-loadmore button')
  await waitFor(`document.querySelectorAll('.txchars-card:not(.txchars-card-create)').length === 13`)
})

after(async () => {
  if (socket) socket.close()
  if (browser) await browser.cleanup()
  if (vite) await vite.close()
  rmSync(WORK, { recursive: true, force: true })
})

test('13 位角色长页中段与底部始终可见返回设置和添加伙伴', async () => {
  for (const [width, height] of [[375, 812], [844, 390], [768, 1024], [1024, 768], [1280, 900]]) {
    await setViewport(width, height)
    const mid = await measure(`${width}x${height}-mid`, 'mid')
    assertReachable(mid, `${width}×${height} 中段`)
    const bottom = await measure(`${width}x${height}-bottom`, 'bottom')
    assertReachable(bottom, `${width}×${height} 底部`)
    if (width >= 768) {
      assertStatusOffset(mid, `${width}×${height} 中段`)
      assertStatusOffset(bottom, `${width}×${height} 底部`)
    }
    if (width === 768 || width === 1024) {
      assert.equal(mid.topbar.display, 'none', `${width}×${height} 顶栏应处于隐藏状态`)
    }
    assert.equal(mid.gridColumnCount, width === 375 ? 1 : 2, `${width} 实际栅格列数不应改变`)
  }
  assert.deepEqual(writes, [], '布局巡检不得产生写请求')
  assert.deepEqual(interceptionErrors, [])
})

test('平板非矮横屏角色页底部余量不超过 66px，最后内容与工具条保持可用', async () => {
  for (const [width, height] of [[768, 1024], [1024, 768]]) {
    await setViewport(width, height)
    const bottom = await measure(`${width}x${height}-bottom-gap`, 'bottom')
    const label = `${width}×${height}`
    assertReachable(bottom, `${label} 底部`)
    assertStatusOffset(bottom, `${label} 底部`)
    assert.equal(bottom.bottomAtBottom, true, `${label} 应到达真实页面底部`)
    assert.ok(bottom.lastContent, `${label} 缺少最后内容`)
    assert.ok(
      bottom.lastContent.top >= 0 && bottom.lastContent.bottom <= height && bottom.lastContent.hit,
      `${label} 最后内容应完整可见且未被遮挡: ${JSON.stringify(bottom.lastContent)}`,
    )
    assert.ok(
      bottom.bottomResidualAfterLastContent > 0 && bottom.bottomResidualAfterLastContent <= 66,
      `${label} 最后内容后的余量应大于 0 且不超过 66px，实际 ${bottom.bottomResidualAfterLastContent}px（外层 ${bottom.mainPaddingBottom}px + root ${bottom.rootPaddingBottom}px）`,
    )
  }
  assert.deepEqual(writes, [], '底部余量巡检不得产生写请求')
  assert.deepEqual(interceptionErrors, [])
})

test('宽屏 13 位角色按实际视口使用三列或四列，图片与粘性动作保持可用', async () => {
  const cases = [
    { width: 1280, height: 900, rows: [2, 2, 2, 2, 2, 2, 1] },
    { width: 1440, height: 900, rows: [3, 3, 3, 3, 1] },
    { width: 1800, height: 1000, rows: [4, 4, 4, 1] },
    { width: 1920, height: 1080, rows: [4, 4, 4, 1] },
  ]
  for (const { width, height, rows } of cases) {
    const geometry = await measureGrid(width, height)
    const label = `${width}×${height}`
    assert.equal(geometry.cardCount, 13, `${label} 应渲染全部角色`)
    assert.deepEqual(geometry.rowCounts, rows, `${label} 实际列数不符合断点`)
    assert.ok(geometry.overflowX <= 1, `${label} 横向溢出 ${geometry.overflowX}px`)
    assert.equal(geometry.images.length, 13, `${label} 每位角色都应有图片`)
    for (const image of geometry.images) {
      assert.ok(image.complete && image.naturalWidth === 96 && image.naturalHeight === 96, `${label} 图片未完成正常解码: ${JSON.stringify(image)}`)
      assert.equal(image.objectFit, 'contain', `${label} 图片仍应完整等比呈现`)
    }
    for (const radius of geometry.cardRadii) assert.equal(radius, '20px', `${label} 卡片圆角应保持 20px`)
    assert.ok(geometry.sticky, `${label} 缺少 sticky 快捷区`)
    assert.equal(geometry.sticky.position, 'sticky', `${label} 快捷区应保持 sticky`)
    assert.ok(geometry.sticky.top >= 0 && geometry.sticky.bottom <= height, `${label} sticky 快捷区离开视口`)
    assert.ok(geometry.sticky.hit, `${label} sticky 快捷区被角色内容遮挡`)
  }
  assert.deepEqual(writes, [], '宽屏布局巡检不得产生写请求')
  assert.deepEqual(interceptionErrors, [])
})

test('宽屏角色卡不被同行最高内容强制拉成等高', async () => {
  const geometry = await measureGrid(1440, 900)
  assert.ok(geometry.cardHeights.length >= 2)
  assert.ok(
    Math.abs(geometry.cardHeights[0] - geometry.cardHeights[1]) > 8,
    `主角短卡不应被同行角色的额外操作撑成等高: ${JSON.stringify(geometry.cardHeights)}`,
  )
})

test('粘性管理动作打开原创建向导，返回动作回到设置且不提交表单', async () => {
  await setViewport(375, 812)
  await measure('actions-mid', 'mid')
  await click('.txchars-sticky-create')
  await waitFor(`document.querySelector('[role="dialog"][aria-label="创建角色"]')`)
  assert.deepEqual(writes, [], '打开创建向导不得保存草稿或生成角色')
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 })
  await waitFor(`!document.querySelector('[role="dialog"][aria-label="创建角色"]')`)

  await click('.character-back-button')
  await waitFor(`location.hash === '#settings' && document.querySelector('.view-settings')`)
  assert.deepEqual(writes, [], '返回设置不得提交表单')
  assert.deepEqual(interceptionErrors, [])
})
