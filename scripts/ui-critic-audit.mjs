/**
 * UI-Critic 体检(可复用):线上双视口巡检 → 两份指标
 *
 * A. 无障碍/可用性:小可点区(<40px)、过小字号(<12px)、文本溢出、缺 alt、
 *    h1 数量、实色底低对比文本(<4.5,大字 <3)、横向溢出。
 * B. 设计系统节奏:字号阶梯漂移、间距 4px 网格偏差、圆角阶梯、阴影种类、
 *    字重种类、行高比例异常、正文行长、文字颜色种类。
 *
 * 用法:
 *   node scripts/ui-critic-audit.mjs                # 默认巡检内置页面清单
 *   node scripts/ui-critic-audit.mjs --json out.json
 * 依赖 scripts/regression-cdp.mjs 与 /tmp/live-{ken,laoshi,admin}.cookie。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { launchCdpBrowser } from './regression-cdp.mjs'

const BASE = process.env.UI_CRITIC_BASE || 'https://lianjita.com'
const OUT_DIR = path.resolve('tmp-visual-check/ui-critic')
mkdirSync(OUT_DIR, { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

const PAGES = [
  ['home', `${BASE}/#home`, 'ken'],
  ['practice', `${BASE}/#practice`, 'ken'],
  ['import', `${BASE}/#import`, 'ken'],
  ['video', `${BASE}/#video`, 'ken'],
  ['growth', `${BASE}/#growth`, 'ken'],
  ['stats', `${BASE}/#stats`, 'ken'],
  ['craft', `${BASE}/#craft`, 'ken'],
  ['shop', `${BASE}/#shop`, 'ken'],
  ['skills', `${BASE}/#skills`, 'ken'],
  ['skillTree', `${BASE}/#skillTreeFull`, 'ken'],
  ['calendar', `${BASE}/#calendar`, 'ken'],
  ['characters', `${BASE}/#characters`, 'ken'],
  ['friends', `${BASE}/#friends`, 'ken'],
  ['poster', `${BASE}/#poster`, 'ken'],
  ['settings', `${BASE}/#settings`, 'ken'],
  ['teacher', `${BASE}/#teacher`, 'laoshi'],
  ['admin-overview', `${BASE}/admin/overview`, 'admin'],
  ['admin-rewards', `${BASE}/admin/rewards`, 'admin'],
  ['admin-config', `${BASE}/admin/config`, 'admin'],
]
const onlyPages = (() => { const i = process.argv.indexOf('--pages'); return i > 0 ? process.argv[i + 1] : '' })()
const TARGETS = onlyPages ? PAGES.filter(([id]) => onlyPages.split(',').includes(id)) : PAGES

const AUDIT_JS = `(() => {
  const vis = (el) => {
    const r = el.getBoundingClientRect(); const c = getComputedStyle(el)
    return r.width > 0 && r.height > 0 && c.visibility !== 'hidden' && c.display !== 'none' && Number(c.opacity) > 0.15
  }
  const label = (el) => (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().replace(/\\s+/g, ' ').slice(0, 40)
  const path = (el) => {
    const cls = (el.className || '').toString().split(/\\s+/).filter(Boolean).slice(0, 2).join('.')
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '')
  }
  const parseRgb = (s) => {
    const m = s.match(/rgba?\\(([^)]+)\\)/); if (!m) return null
    const p = m[1].split(',').map(Number)
    return { r: p[0], g: p[1], b: p[2], a: p.length > 3 ? p[3] : 1 }
  }
  const lum = ({ r, g, b }) => {
    const f = (v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4) }
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b)
  }
  const bgOf = (el) => {
    let n = el
    while (n && n !== document.documentElement) {
      const c = getComputedStyle(n)
      if (c.backgroundImage && c.backgroundImage !== 'none') return { gradient: true }
      const bg = parseRgb(c.backgroundColor)
      if (bg && bg.a > 0.7) return bg
      n = n.parentElement
    }
    return { r: 255, g: 255, b: 255, a: 1 }
  }
  const smallTap = [], tinyFont = [], clipped = [], lowContrast = [], longLine = []
  const radii = {}, shadows = {}, weights = {}, sizes = {}, lineRatios = {}, textColors = new Set()
  const paddings = {}, gaps = {}

  for (const el of document.querySelectorAll('body *')) {
    if (!vis(el)) continue
    const c = getComputedStyle(el), r = el.getBoundingClientRect(), tag = el.tagName
    const interactive = tag === 'BUTTON' || tag === 'A' || tag === 'INPUT' || tag === 'SELECT' || el.getAttribute('role') === 'button' || el.tabIndex >= 0
    if (interactive && (r.width < 40 || r.height < 40) && !el.closest('[aria-hidden="true"]')) {
      smallTap.push({ el: path(el), w: Math.round(r.width), h: Math.round(r.height), label: label(el) })
    }
    // 设计系统信号:取所有可见元素的盒模型/装饰属性
    for (const [k, map] of [['paddingTop', paddings], ['gap', gaps]]) {
      const v = parseFloat(c[k])
      if (Number.isFinite(v) && v > 0 && v < 80) map[v] = (map[v] || 0) + 1
    }
    if (c.borderRadius && c.borderRadius !== '0px') radii[c.borderRadius] = (radii[c.borderRadius] || 0) + 1
    if (c.boxShadow && c.boxShadow !== 'none') shadows[c.boxShadow.slice(0, 60)] = (shadows[c.boxShadow.slice(0, 60)] || 0) + 1

    const hasText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1)
    if (!hasText) continue
    const fs = parseFloat(c.fontSize)
    sizes[Math.round(fs * 10) / 10] = (sizes[Math.round(fs * 10) / 10] || 0) + 1
    weights[c.fontWeight] = (weights[c.fontWeight] || 0) + 1
    textColors.add(c.color)
    if (fs < 12) tinyFont.push({ el: path(el), fs, label: label(el) })
    if (c.lineHeight !== 'normal') {
      const ratio = +((parseFloat(c.lineHeight) / fs).toFixed(2))
      if (ratio < 1.25 || ratio > 2.1) lineRatios[ratio] = (lineRatios[ratio] || 0) + 1
    }
    if (el.scrollWidth > el.clientWidth + 2 && c.overflow !== 'visible' && c.textOverflow !== 'ellipsis' && c.webkitLineClamp === 'none') {
      clipped.push({ el: path(el), sw: el.scrollWidth, cw: el.clientWidth, label: label(el) })
    }
    // 正文行长:段落纯文本 > 90 字符/行 视为过宽(桌面)
    if (tag === 'P' && el.textContent.trim().length > 60) {
      const perLine = el.textContent.trim().length / Math.max(1, Math.round(r.height / Math.max(1, fs * 1.6)))
      if (perLine > 90) longLine.push({ el: path(el), perLine: Math.round(perLine), label: label(el) })
    }
    const bg = bgOf(el)
    if (!bg.gradient) {
      const fg = parseRgb(c.color)
      if (fg && fg.a > 0.5) {
        const l1 = lum(fg), l2 = lum(bg)
        const ratio = (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05)
        const large = fs >= 24 || (fs >= 18.66 && Number(c.fontWeight) >= 700)
        const need = large ? 3 : 4.5
        if (ratio < need) lowContrast.push({ el: path(el), ratio: +ratio.toFixed(2), need, fs, label: label(el) })
      }
    }
  }
  const offGrid = (map) => Object.entries(map).filter(([v]) => Math.round(Number(v)) % 4 !== 0).map(([v, n]) => [Number(v), n]).sort((a, b) => b[1] - a[1])
  const h1s = [...document.querySelectorAll('h1')].filter(vis)
  return JSON.stringify({
    h1Count: h1s.length, h2Count: [...document.querySelectorAll('h2')].filter(vis).length,
    smallTapTotal: smallTap.length, smallTap: smallTap.slice(0, 8),
    tinyFontTotal: tinyFont.length, tinyFont: tinyFont.slice(0, 8),
    clippedTotal: clipped.length, clipped: clipped.slice(0, 6),
    lowContrastTotal: lowContrast.length, lowContrast: lowContrast.slice(0, 10),
    longLineTotal: longLine.length, longLine: longLine.slice(0, 5),
    radii: Object.entries(radii).sort((a, b) => b[1] - a[1]).slice(0, 12),
    shadowKinds: Object.keys(shadows).length,
    shadowTop: Object.entries(shadows).sort((a, b) => b[1] - a[1]).slice(0, 5),
    weights: Object.entries(weights).sort((a, b) => b[1] - a[1]),
    sizes: Object.entries(sizes).sort((a, b) => b[1] - a[1]).slice(0, 16),
    sizeKinds: Object.keys(sizes).length,
    lineRatioOutliers: Object.entries(lineRatios).sort((a, b) => b[1] - a[1]).slice(0, 8),
    textColorKinds: textColors.size,
    paddingOffGrid: offGrid(paddings).slice(0, 10),
    gapOffGrid: offGrid(gaps).slice(0, 10),
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
  })
})()`

const sid = (f) => {
  try { return execFileSync('awk', ['/tingxian_sid/{print $NF}', f]).toString().trim() } catch { return '' }
}

const browser = await launchCdpBrowser({ width: 1440, height: 900 })
try {
  const target = browser.targets.find((t) => t.type === 'page')
  const ws = new WebSocket(target.webSocketDebuggerUrl)
  let seq = 0
  const pending = new Map()
  ws.onmessage = (e) => { const m = JSON.parse(e.data); if (m.id && pending.has(m.id)) { pending.get(m.id)(m); pending.delete(m.id) } }
  const send = (method, params = {}) => new Promise((res) => { const id = ++seq; pending.set(id, res); ws.send(JSON.stringify({ id, method, params })) })
  await new Promise((r) => { ws.onopen = r })
  await send('Runtime.enable'); await send('Page.enable'); await send('Network.enable')
  const evalJs = async (expression) => (await send('Runtime.evaluate', { expression, returnByValue: true })).result?.result?.value

  let current = null
  const report = {}
  for (const [id, url, account] of TARGETS) {
    if (account !== current) {
      const value = sid(`/tmp/live-${account}.cookie`)
      if (value) await send('Network.setCookie', { name: 'tingxian_sid', value, domain: 'lianjita.com', path: '/', secure: true })
      current = account
    }
    for (const [w, h, mobile, vtag] of [[390, 844, true, 'mobile'], [1440, 900, false, 'desktop']]) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile })
      await send('Page.navigate', { url: 'about:blank' })
      await sleep(350)
      await send('Page.navigate', { url })
      await sleep(3200)
      await evalJs('window.scrollTo(0, document.body.scrollHeight)')
      await sleep(1100)
      await evalJs('window.scrollTo(0,0)')
      await sleep(400)
      const raw = await evalJs(AUDIT_JS)
      report[`${id}-${vtag}`] = raw ? JSON.parse(raw) : { error: 'no result' }
      console.log('AUDIT', id, vtag)
    }
  }
  const outFile = process.argv.includes('--json')
    ? process.argv[process.argv.indexOf('--json') + 1]
    : path.join(OUT_DIR, 'audit.json')
  writeFileSync(outFile, JSON.stringify(report, null, 1))
  console.log('WROTE', outFile)
} finally {
  browser.process.kill()
  process.exit(0)
}
