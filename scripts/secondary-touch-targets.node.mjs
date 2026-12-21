import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import test, { after, before } from 'node:test'
import react from '@vitejs/plugin-react'
import { build } from 'vite'
import { launchCdpBrowser } from './regression-cdp.mjs'

const ROOT = path.dirname(path.dirname(new URL(import.meta.url).pathname))
const WORK = mkdtempSync(path.join(tmpdir(), 'tingxian-secondary-touch-'))
const CARD_SELECTORS = ['#gift-a', '#gift-b', '#avatar-a', '#avatar-b', '#video-actions']
const TEXT_SELECTORS = ['#avatar-name-a', '#avatar-price-a', '#avatar-image-a', '#avatar-buy-a']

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
    mobile: true,
    screenOrientation: { type: width > height ? 'landscapePrimary' : 'portraitPrimary', angle: width > height ? 90 : 0 },
  })
  await evaluate('new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
}

async function measure(label, selectors) {
  const geometry = await evaluate(`(() => {
    const read = (selector) => {
      const element = document.querySelector(selector)
      if (!element) return null
      const rect = element.getBoundingClientRect()
      let effectiveOpacity = 1
      for (let node = element; node; node = node.parentElement) {
        effectiveOpacity *= Number(getComputedStyle(node).opacity)
      }
      return {
        left: rect.left,
        top: rect.top,
        right: rect.right,
        bottom: rect.bottom,
        width: rect.width,
        height: rect.height,
        effectiveOpacity,
        ownOpacity: Number(getComputedStyle(element).opacity),
        fontSize: getComputedStyle(element).fontSize,
      }
    }
    return {
      viewport: [innerWidth, innerHeight],
      overflowX: document.documentElement.scrollWidth - innerWidth,
      elements: Object.fromEntries(${JSON.stringify(selectors)}.map((selector) => [selector, read(selector)])),
    }
  })()`)
  console.log(`GEOMETRY ${label} ${JSON.stringify(geometry)}`)
  return geometry
}

function assertTargets(geometry, selectors) {
  for (const selector of selectors) {
    const rect = geometry.elements[selector]
    assert.ok(rect, `${selector} 应渲染在真实 DOM 中`)
    assert.ok(rect.width >= 44, `${selector} 宽度 ${rect.width}px < 44px`)
    assert.ok(rect.height >= 44, `${selector} 高度 ${rect.height}px < 44px`)
  }
  assert.ok(geometry.overflowX <= 1, `页面横向溢出 ${geometry.overflowX}px`)
}

function assertSameRowAndHeight(geometry, leftSelector, rightSelector) {
  const left = geometry.elements[leftSelector]
  const right = geometry.elements[rightSelector]
  assert.ok(left && right)
  assert.ok(Math.abs(left.top - right.top) <= 1, `${leftSelector} 与 ${rightSelector} 不在同一排`)
  assert.ok(Math.abs(left.height - right.height) <= 1, `${leftSelector} 与 ${rightSelector} 高度不一致`)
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

  browser = await launchCdpBrowser({ width: 844, height: 390, timeoutMs: 30_000 })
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

  const fixture = `<!doctype html><html lang="zh-CN"><head><meta name="viewport" content="width=device-width, initial-scale=1"><style>${css}</style><style>*,*::before,*::after{animation:none!important;transition:none!important}</style></head><body><div class="app-shell"><div class="app-main">
    <main class="page view-settings"><section class="sd-panel set-card set-card-family"><div class="set-family-grid">
      <article id="gift-a" class="set-family-gift"><img alt=""><div><b>一次电影之夜</b><small>和家人一起挑一部电影</small></div><span class="set-family-price">100 积分</span><button id="settings-redeem" class="sd-btn sd-btn-quiet">兑换</button></article>
      <article id="gift-b" class="set-family-gift"><img alt=""><div><b>自定义奖励</b><small>保留更多文字的奖券说明</small></div><span class="set-family-price">120 积分</span><button id="settings-custom-redeem" class="sd-btn sd-btn-quiet">兑换</button><div class="set-family-actions"><button id="settings-edit" class="sd-btn sd-btn-quiet">编辑</button><button id="settings-remove" class="sd-btn sd-btn-quiet">移除</button></div></article>
    </div></section></main>
    <main class="page view-video"><section class="sd-panel sd-my-videos vd-history"><p class="sd-video-stale">暂时未能更新记录。<button id="video-retry" class="text-button">重试</button></p><div class="teacher-video-card vd-hrow"><div class="teacher-video-meta sd-review-card-meta"><span class="sd-review-card-title">练习视频</span><span id="video-actions" class="sd-review-card-actions"><button class="primary sd-review-open">查看点评</button><button id="video-play" class="quiet">播放视频</button><button id="video-delete" class="quiet vd-delete-btn">删除</button></span></div></div><button id="video-more" class="quiet sd-review-more">加载更多</button></section></main>
    <main class="page view-growth growth-page"><section class="sd-panel avatar-stage-panel"><div class="gw-stage-customizer"><div class="sd-avatar-picker-grid">
      <div id="avatar-a" class="sd-avatar-cell is-locked"><img id="avatar-image-a" alt=""><span id="avatar-name-a" class="sd-avatar-name">小云云</span><small id="avatar-price-a" class="sd-avatar-unlock">商店 100 积分</small><button id="avatar-buy-a" class="sd-btn sd-btn-quiet sd-avatar-buy">购买</button></div>
      <div id="avatar-b" class="sd-avatar-cell is-locked"><img alt=""><span class="sd-avatar-name">星尾小狐狸</span><small class="sd-avatar-unlock">商店 100 积分</small><button id="avatar-buy-b" class="sd-btn sd-btn-quiet sd-avatar-buy">购买</button></div>
      <div class="sd-avatar-cell is-locked"><img alt=""><span class="sd-avatar-name">小恐龙</span><small class="sd-avatar-unlock">商店 120 积分</small><button class="sd-btn sd-btn-quiet sd-avatar-buy">购买</button></div>
    </div></div></section></main>
  </div></div></body></html>`
  await evaluate(`document.open(); document.write(${JSON.stringify(fixture)}); document.close(); true`)
  await evaluate('document.fonts.ready.then(() => true)')
})

after(async () => {
  if (socket) socket.close()
  if (browser) await browser.cleanup()
  rmSync(WORK, { recursive: true, force: true })
})

test('设置兑换与自定义奖券次级按钮达到 44px，双列卡片仍等高', async () => {
  const selectors = ['#settings-redeem', '#settings-custom-redeem', '#settings-edit', '#settings-remove']
  for (const [width, height] of [[375, 812], [844, 390]]) {
    await setViewport(width, height)
    const geometry = await measure(`settings-${width}x${height}`, [...selectors, ...CARD_SELECTORS.slice(0, 2)])
    assertTargets(geometry, selectors)
    if (width === 844) assertSameRowAndHeight(geometry, '#gift-a', '#gift-b')
  }
})

test('视频播放、删除、加载更多与重试的实际触控矩形达到 44px', async () => {
  const selectors = ['#video-play', '#video-delete', '#video-more', '#video-retry']
  for (const [width, height] of [[375, 812], [844, 390]]) {
    await setViewport(width, height)
    const geometry = await measure(`video-${width}x${height}`, [...selectors, '#video-actions'])
    assertTargets(geometry, selectors)
    const actions = geometry.elements['#video-actions']
    for (const selector of ['#video-play', '#video-delete']) {
      const button = geometry.elements[selector]
      assert.ok(button.left >= actions.left - 1 && button.right <= actions.right + 1, `${selector} 超出操作区`)
    }
  }
})

test('锁定装扮只淡化图片，名称价格与购买按钮不透明且卡片排列保持等高', async () => {
  const selectors = ['#avatar-buy-a', '#avatar-buy-b']
  for (const [width, height] of [[375, 812], [844, 390]]) {
    await setViewport(width, height)
    const geometry = await measure(`avatars-${width}x${height}`, [...selectors, ...TEXT_SELECTORS, '#avatar-a', '#avatar-b'])
    assertTargets(geometry, selectors)
    for (const selector of ['#avatar-name-a', '#avatar-price-a', '#avatar-buy-a']) {
      assert.equal(geometry.elements[selector].effectiveOpacity, 1, `${selector} 不应随锁定卡片淡化`)
    }
    assert.ok(geometry.elements['#avatar-image-a'].effectiveOpacity < 1, '锁定淡化应保留在图片上')
    if (width === 844) assertSameRowAndHeight(geometry, '#avatar-a', '#avatar-b')
  }
})

test('奖励页周摘要反馈链接在 375×812 下达到 44px，保持单行链接样式且不侵入后续卡片', async () => {
  await setViewport(375, 812)
  await evaluate(`(() => {
    const main = document.querySelector('.view-growth')
    main.querySelector('#weekly-summary-fixture')?.remove()
    main.querySelector('#weekly-next-fixture')?.remove()
    main.insertAdjacentHTML('beforeend', ${JSON.stringify(`<section id="weekly-summary-fixture" class="sd-panel weekly-progress-summary is-compact" aria-label="本周进步摘要">
      <header class="weekly-progress-summary-head"><div><h2>本周进步摘要</h2></div><span class="weekly-progress-source">本机记录</span></header>
      <p class="weekly-progress-state">还没有本周记录。先完成一次练习，进步会显示在这里。</p>
      <button type="button" class="weekly-progress-feedback-link text-button"><svg aria-hidden="true" width="15" height="15"></svg>查看老师评价<svg aria-hidden="true" width="14" height="14"></svg></button>
    </section><section id="weekly-next-fixture" class="reward-entry-grid"><button type="button" class="practice-action-card gw-entry-stats"><span><b>主角加点</b><small>用点数提升音准、节奏、稳定与勇气</small></span></button></section>`)})
    document.querySelector('.weekly-progress-feedback-link').scrollIntoView({ block: 'center' })
    return new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))
  })()`)
  const buttonSelector = '.weekly-progress-feedback-link.text-button'
  const summarySelector = '#weekly-summary-fixture'
  const nextSelector = '#weekly-next-fixture'
  const geometry = await measure('weekly-progress-375x812', [buttonSelector, summarySelector, nextSelector])
  const details = await evaluate(`(() => {
    const button = document.querySelector(${JSON.stringify(buttonSelector)})
    const rect = button.getBoundingClientRect()
    const textNode = [...button.childNodes].find((node) => node.nodeType === Node.TEXT_NODE && node.textContent.trim() === '查看老师评价')
    const range = document.createRange()
    range.selectNode(textNode)
    const style = getComputedStyle(button)
    const hit = (y) => {
      const element = document.elementFromPoint(rect.left + rect.width / 2, y)
      return Boolean(element && button.contains(element))
    }
    return {
      textLines: [...range.getClientRects()].length,
      background: style.backgroundColor,
      borderWidth: style.borderTopWidth,
      minHeight: style.minHeight,
      topHit: hit(rect.top + 2),
      centerHit: hit(rect.top + rect.height / 2),
      bottomHit: hit(rect.bottom - 2),
    }
  })()`)
  console.log(`WEEKLY_PROGRESS_DETAILS ${JSON.stringify(details)}`)
  const button = geometry.elements[buttonSelector]
  const summary = geometry.elements[summarySelector]
  const next = geometry.elements[nextSelector]
  assert.ok(button.height >= 44, `反馈链接真实可点高度 ${button.height}px < 44px；computed min-height=${details.minHeight}`)
  assert.ok(button.width >= 44, `反馈链接真实可点宽度 ${button.width}px < 44px`)
  assert.ok(details.topHit && details.centerHit && details.bottomHit, '按钮顶部、中心与底部都应命中按钮自身')
  assert.equal(details.textLines, 1, '链接文本不应异常换行')
  assert.equal(details.background, 'rgba(0, 0, 0, 0)', '应保持无底色文字链接样式')
  assert.equal(details.borderWidth, '0px', '应保持无边框文字链接样式')
  assert.ok(button.bottom <= summary.bottom + 1, '按钮应留在周摘要卡片内部')
  assert.ok(summary.bottom <= next.top + 1, `周摘要底边 ${summary.bottom}px 不应与后续卡片顶边 ${next.top}px 重叠`)
  assert.ok(geometry.overflowX <= 1, `页面横向溢出 ${geometry.overflowX}px`)
})
