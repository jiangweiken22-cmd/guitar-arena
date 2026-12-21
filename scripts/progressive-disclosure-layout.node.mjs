import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
import { launchCdpBrowser } from './regression-cdp.mjs'

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname))
const WORK = mkdtempSync(path.join(tmpdir(), 'tingxian-progressive-disclosure-'))
const VIEWPORTS = [[375, 812], [844, 390], [1280, 900]]
const PAGES = [
  {
    id: 'growth',
    main: '.view-growth',
    card: '#growth-power',
    details: '#growth-rules',
    content: '#growth-rules-content',
    alwaysVisible: ['#growth-status', '#growth-progress'],
  },
  {
    id: 'settings',
    main: '.view-settings',
    card: '#settings-family',
    details: '#family-editor',
    content: '#family-editor-content',
    alwaysVisible: ['#family-status', '#family-redeem'],
  },
]

let browser
let socket
let sequence = 0
const pending = new Map()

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

async function showPage(page) {
  await evaluate(`(() => {
    for (const main of document.querySelectorAll('main')) main.style.display = main.matches(${JSON.stringify(page.main)}) ? '' : 'none'
    const details = document.querySelector(${JSON.stringify(page.details)})
    details.open = false
    return true
  })()`)
}

async function measure(page, width, height, phase) {
  const geometry = await evaluate(`(() => {
    const read = (selector) => {
      const element = document.querySelector(selector)
      if (!element) return null
      const rect = element.getBoundingClientRect()
      const style = getComputedStyle(element)
      return {
        left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom,
        width: rect.width, height: rect.height,
        visible: rect.width > 0 && rect.height > 0 && style.display !== 'none' && style.visibility !== 'hidden' && element.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }),
        scrollWidth: element.scrollWidth, clientWidth: element.clientWidth,
      }
    }
    const details = document.querySelector(${JSON.stringify(page.details)})
    return {
      open: details.open,
      card: read(${JSON.stringify(page.card)}),
      summary: read(${JSON.stringify(page.details + ' > summary')}),
      content: read(${JSON.stringify(page.content)}),
      alwaysVisible: Object.fromEntries(${JSON.stringify(page.alwaysVisible)}.map((selector) => [selector, read(selector)])),
      overflowX: document.documentElement.scrollWidth - innerWidth,
      activeElement: document.activeElement?.tagName,
    }
  })()`)
  console.log(`GEOMETRY ${page.id}-${width}x${height}-${phase} ${JSON.stringify(geometry)}`)
  return geometry
}

function overlaps(left, right) {
  return Math.min(left.right, right.right) - Math.max(left.left, right.left) > 1
    && Math.min(left.bottom, right.bottom) - Math.max(left.top, right.top) > 1
}

function assertLayout(page, geometry, expanded) {
  assert.equal(geometry.open, expanded, `${page.id} details.open 与实际阶段不符`)
  assert.ok(geometry.summary?.visible, `${page.id} summary 必须可见`)
  assert.ok(geometry.summary.height >= 44, `${page.id} summary 高度 ${geometry.summary.height}px < 44px`)
  assert.equal(geometry.content?.visible, expanded, `${page.id} 次级内容只在展开时占据布局`)
  assert.ok(geometry.overflowX <= 1, `${page.id} 横向文档溢出 ${geometry.overflowX}px`)
  for (const [selector, rect] of Object.entries(geometry.alwaysVisible)) {
    assert.ok(rect?.visible, `${selector} 必须在折叠与展开时均直接可见`)
  }
  const visible = [geometry.summary, geometry.content, ...Object.values(geometry.alwaysVisible)].filter((rect) => rect?.visible)
  for (let left = 0; left < visible.length; left += 1) {
    for (let right = left + 1; right < visible.length; right += 1) {
      assert.equal(overlaps(visible[left], visible[right]), false, `${page.id} 可见内容发生重叠`)
    }
  }
  if (expanded) {
    assert.ok(geometry.content.scrollWidth <= geometry.content.clientWidth + 1, `${page.id} 展开内容横向裁切`)
    assert.ok(geometry.card.height > 0 && geometry.content.bottom <= geometry.card.bottom + 1, `${page.id} 展开内容超出卡片`)
  }
}

async function clickSummary(page) {
  const point = await evaluate(`(() => {
    const rect = document.querySelector(${JSON.stringify(page.details + ' > summary')}).getBoundingClientRect()
    return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
  })()`)
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point })
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point })
}

async function pressKey(key) {
  const enter = key === 'Enter'
  const code = enter ? 'Enter' : 'Space'
  const windowsVirtualKeyCode = enter ? 13 : 32
  const text = enter ? '\r' : ' '
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode, text, unmodifiedText: text })
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode, nativeVirtualKeyCode: windowsVirtualKeyCode })
  await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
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
  const html = readFileSync(path.join(outDir, 'index.html'), 'utf8')
  const stylesheets = [...html.matchAll(/href="([^"]+\.css)"/g)].map((match) => match[1])
  assert.ok(stylesheets.length > 0, '生产构建应提供实际入口 CSS')
  const css = stylesheets.map((href) => readFileSync(path.join(outDir, href.replace(/^\/+/, '')), 'utf8')).join('\n')

  browser = await launchCdpBrowser({ width: 375, height: 812, timeoutMs: 30_000 })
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

  const chevron = '<svg aria-hidden="true" viewBox="0 0 24 24" width="16" height="16"><path d="m6 9 6 6 6-6" fill="none" stroke="currentColor" stroke-width="2"/></svg>'
  const fixture = `<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>*,*::before,*::after{animation:none!important;transition:none!important}</style></head><body><div class="app-shell"><div class="app-main">
    <main class="page view-growth growth-page"><section id="growth-power" class="sd-panel sd-power-panel"><h2 class="sd-section-title">乐力值</h2><p id="growth-status" class="sd-power-level-note" role="status">已读取服务端已掌握技能；本机属性与旧技能记录仍保留。</p><div class="sd-power-hero"><span class="sd-power-number">0</span><span class="sd-power-caption">乐力从今天开始积累</span></div><div id="growth-progress" class="sd-power-level-row"><span class="sd-power-level-badge">Lv.1</span><span class="sd-power-level-track"><i class="sd-power-level-bar"></i></span><span class="sd-power-level-num">0/100</span></div><p class="sd-power-encourage">普通计时打卡不会直接增加乐力值；请查看下方的真实来源。</p><details id="growth-rules" class="sd-power-details sd-power-rules"><summary>乐力值怎么获得${chevron}</summary><div id="growth-rules-content"><p class="sd-power-level-note">本机属性与旧技能记录仅反映本机存档；D/C/B/A/S 评级不换算为旧 LV。未分配的属性点不计入乐力值。</p><ul class="sd-power-earn" aria-label="乐力值怎么获得"><li><span>🎸</span><div><b>普通计时打卡</b><small>记录练习时长，不直接增加乐力值。</small></div></li><li><span>🌱</span><div><b>本机属性点</b><small>当前来源为 recognized 旧记录和已开启的探险里程碑宝箱；分配后每点计 10 乐力。</small></div></li><li><span>✨</span><div><b>点亮技能树</b><small>服务端已掌握技能与本机旧点亮记录合并，每项只计一次。</small></div></li></ul></div></details></section></main>
    <main class="page view-settings settings-page"><section id="settings-family" class="sd-panel sd-settings-panel set-card set-card-family"><div class="set-card-head"><div class="set-card-titles"><h2>家庭礼品兑换</h2><p>把练琴积分换成家庭约定的小奖励，奖券规则可自行设置。</p></div></div><p id="family-status" class="notice" role="status">家庭奖券状态保持直接可见。</p><div class="set-family-grid"><article class="set-family-gift"><div><b>家庭点歌券</b><small>选择下一首全家一起听的曲子</small></div><span class="set-family-price">80 积分</span><button id="family-redeem" type="button" class="sd-btn sd-btn-quiet">兑换</button></article></div><details id="family-editor" class="set-family-editor-disclosure"><summary>自定义家庭奖券${chevron}</summary><div id="family-editor-content" class="set-family-editor"><h3>自定义家庭奖券</h3><div class="set-family-fields"><input aria-label="家庭奖券名称" value="周末电影券"><input aria-label="家庭奖券说明" value="周末一起看一部电影"><input aria-label="家庭奖券积分" type="number" value="100"><button type="button" class="sd-btn sd-btn-primary">添加奖券</button></div></div></details></section></main>
  </div></div></body></html>`
  await evaluate(`document.open(); document.write(${JSON.stringify(fixture)}); document.close(); true`)
  await evaluate('document.fonts.ready.then(() => true)')
})

after(async () => {
  if (socket) socket.close()
  if (browser) await browser.cleanup()
  rmSync(WORK, { recursive: true, force: true })
})

for (const page of PAGES) {
  test(`${page.id} 原生披露在 375/844/1280 下保持主状态可见、内容不重叠且支持键盘`, async () => {
    for (const [width, height] of VIEWPORTS) {
      await setViewport(width, height)
      await showPage(page)
      const collapsed = await measure(page, width, height, 'collapsed')
      assertLayout(page, collapsed, false)

      await clickSummary(page)
      const expanded = await measure(page, width, height, 'expanded-click')
      assertLayout(page, expanded, true)
      assert.ok(expanded.card.height > collapsed.card.height, `${page.id} 折叠必须减少卡片实际高度`)

      await evaluate(`document.querySelector(${JSON.stringify(page.details + ' > summary')}).focus(); true`)
      await pressKey('Enter')
      assertLayout(page, await measure(page, width, height, 'collapsed-enter'), false)
      await pressKey('Enter')
      assertLayout(page, await measure(page, width, height, 'expanded-enter'), true)
    }
  })
}
