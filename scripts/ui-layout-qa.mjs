/**
 * UI 布局几何 QA（UI-Critic 第二把尺）：不靠肉眼，用 DOM 几何量化三类问题
 *   1) 空白：卡片内容高度远小于卡片高度（内部大片留白）、同级块之间过大的垂直间隙
 *   2) 参差不齐：同一行卡片高度/宽度/顶边不一致；同一父级下兄弟间隙忽大忽小
 *   3) 素材丢失/裁切：hero 场景图覆盖率、图片未加载、文本被裁、兄弟元素重叠、横向溢出
 *
 * 用法:
 *   node scripts/ui-layout-qa.mjs [--base https://lianjita.com] [--pages home,practice]
 *   node scripts/ui-layout-qa.mjs --json out.json
 * 依赖 scripts/regression-cdp.mjs 与 /tmp/live-{ken,laoshi,admin}.cookie。
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { launchCdpBrowser } from './regression-cdp.mjs'

const argOf = (name, dflt) => {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 ? process.argv[i + 1] : dflt
}
const BASE = argOf('base', 'https://lianjita.com')
const OUT = argOf('json', path.resolve('tmp-visual-check/layout-qa/report.json'))
mkdirSync(path.dirname(OUT), { recursive: true })
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const sid = (f) => { try { return execFileSync('awk', ['/tingxian_sid/{print $NF}', f]).toString().trim() } catch { return '' } }

const ALL_PAGES = [
  ['home', '/#home', 'ken'],
  ['practice', '/#practice', 'ken'],
  ['import', '/#import', 'ken'],
  ['video', '/#video', 'ken'],
  ['growth', '/#growth', 'ken'],
  ['stats', '/#stats', 'ken'],
  ['craft', '/#craft', 'ken'],
  ['shop', '/#shop', 'ken'],
  ['skills', '/#skills', 'ken'],
  ['skillTree', '/#skillTreeFull', 'ken'],
  ['calendar', '/#calendar', 'ken'],
  ['characters', '/#characters', 'ken'],
  ['friends', '/#friends', 'ken'],
  ['poster', '/#poster', 'ken'],
  ['settings', '/#settings', 'ken'],
  ['teacher', '/#teacher', 'laoshi'],
]
const only = argOf('pages', '')
const PAGES = only ? ALL_PAGES.filter(([id]) => only.split(',').includes(id)) : ALL_PAGES

/* 手机竖屏 / Pad 竖屏是用户点名的重点，另加手机横屏与桌面做对照 */
const VIEWPORTS = [
  [390, 844, true, 'phone-390x844'],
  [768, 1024, true, 'pad-768x1024'],
  [834, 1194, true, 'pad-834x1194'],
  [844, 390, true, 'phone-landscape-844x390'],
  [1440, 900, false, 'desktop-1440x900'],
]

const QA_JS = `(() => {
  const px = (n) => Math.round(n)
  const vis = (el) => {
    const r = el.getBoundingClientRect(); const c = getComputedStyle(el)
    return r.width > 1 && r.height > 1 && c.visibility !== 'hidden' && c.display !== 'none' && Number(c.opacity) > 0.1
  }
  const sel = (el) => {
    const cls = (el.className || '').toString().split(/\\s+/).filter(Boolean).slice(0, 2).join('.')
    return el.tagName.toLowerCase() + (cls ? '.' + cls : '')
  }
  const label = (el) => (el.getAttribute('aria-label') || el.textContent || '').trim().replace(/\\s+/g, ' ').slice(0, 28)

  /* ── 卡片识别：有背景/圆角/阴影且面积够大的块 ── */
  const isCard = (el) => {
    const c = getComputedStyle(el), r = el.getBoundingClientRect()
    if (r.width * r.height < 6000) return false
    const hasBg = c.backgroundColor !== 'rgba(0, 0, 0, 0)' && c.backgroundColor !== 'transparent'
    const hasBgImg = c.backgroundImage && c.backgroundImage !== 'none'
    return (hasBg || hasBgImg || c.boxShadow !== 'none') && parseFloat(c.borderRadius) >= 6
  }
  const main = document.querySelector('main') || document.body
  const cards = [...main.querySelectorAll('*')].filter((el) => vis(el) && isCard(el))

  /* 1) 卡内空白：内容包围盒远小于卡片盒（且不是刻意居中的小内容） */
  const deadSpace = []
  for (const card of cards) {
    const kids = [...card.children].filter(vis)
    if (!kids.length) continue
    const cr = card.getBoundingClientRect()
    let top = Infinity, bottom = -Infinity
    for (const k of kids) { const r = k.getBoundingClientRect(); top = Math.min(top, r.top); bottom = Math.max(bottom, r.bottom) }
    if (!Number.isFinite(top)) continue
    /* 只判"lopsided 空白"：内容居中（上下余量相当）属正常设计，不算缺陷；
       内容顶对齐、底部留大片空白才是真问题（下余量 > 上余量 2 倍且差 > 40px）。 */
    const cs = getComputedStyle(card)
    const padTop = parseFloat(cs.paddingTop) || 0, padBottom = parseFloat(cs.paddingBottom) || 0
    const gapTop = (top - padTop) - cr.top
    const gapBottom = cr.bottom - (bottom + padBottom)
    const lopsided = gapBottom - gapTop > 40 && gapBottom > gapTop * 2 + 24
    if (lopsided && gapBottom > 56) {
      deadSpace.push({ el: sel(card), label: label(card), h: px(cr.height), contentH: px(bottom - top), gapTop: px(gapTop), gapBottom: px(gapBottom) })
    }
  }

  /* 2) 参差不齐：同一父级下可见子块的垂直间隙方差；同一行卡片的高度/宽度差 */
  const raggedGap = [], raggedRow = []
  const parents = new Set(cards.map((c) => c.parentElement).filter(Boolean))
  const isColumnFlex = (el) => {
    const c = getComputedStyle(el)
    return c.display === 'flex' && (c.flexDirection === 'column' || c.flexDirection === 'column-reverse')
  }
  for (const p of parents) {
    const kids = [...p.children].filter(vis)
    if (kids.length < 2) continue
    const gaps = []
    if (!isColumnFlex(p)) { /* grid/横向容器不做垂直间隙判定，避免误报 */ }
    for (let i = 1; isColumnFlex(p) && i < kids.length; i++) {
      const a = kids[i - 1].getBoundingClientRect(), b = kids[i].getBoundingClientRect()
      if (b.top >= a.bottom - 2) gaps.push(px(b.top - a.bottom))
    }
    if (gaps.length >= 2) {
      const spread = Math.max(...gaps) - Math.min(...gaps)
      if (spread > 12) raggedGap.push({ el: sel(p), gaps, spread })
    }
    // 同一行（顶边接近）的卡片：高度/宽度差
    const rows = new Map()
    for (const k of kids) {
      const r = k.getBoundingClientRect()
      const key = Math.round(r.top / 6)
      const list = rows.get(key) || []
      list.push({ el: sel(k), h: px(r.height), w: px(r.width), top: px(r.top) })
      rows.set(key, list)
    }
    for (const [, list] of rows) {
      if (list.length < 2) continue
      const hs = list.map((x) => x.h), ws = list.map((x) => x.w), ts = list.map((x) => x.top)
      const dh = Math.max(...hs) - Math.min(...hs), dw = Math.max(...ws) - Math.min(...ws), dt = Math.max(...ts) - Math.min(...ts)
      if (dh > 8 || dw > 8 || dt > 4) raggedRow.push({ el: sel(p), n: list.length, dh, dw, dt, items: list.slice(0, 4) })
    }
  }

  /* 3) 素材与裁切 */
  /* 真破图 = 已加载完成但解码失败（naturalWidth 0）。
     懒加载未触发时 complete=false，那是"还没加载"，不是破图，单独计数不判缺陷。 */
  const brokenImgs = [], pendingImgs = []
  for (const im of document.images) {
    if (!vis(im)) continue
    const src = (im.currentSrc || im.src).replace(location.origin, '').slice(-70)
    const cls = (im.className || '').toString().slice(0, 40)
    if (im.complete && im.naturalWidth === 0) brokenImgs.push({ src, cls })
    else if (!im.complete) pendingImgs.push({ src, cls })
  }
  const stage = document.querySelector('.sd-avatar-stage')
  let heroCoverage = null
  if (stage) {
    const bg = stage.querySelector('img.scene-background, img.sd-stage-bg')
    const sr = stage.getBoundingClientRect()
    if (bg && bg.complete && bg.naturalWidth > 0) {
      const br = bg.getBoundingClientRect()
      const ix = Math.max(0, Math.min(sr.right, br.right) - Math.max(sr.left, br.left))
      const iy = Math.max(0, Math.min(sr.bottom, br.bottom) - Math.max(sr.top, br.top))
      heroCoverage = { loaded: true, pct: Math.round((ix * iy) / (sr.width * sr.height) * 100), stage: [px(sr.width), px(sr.height)], img: [px(br.width), px(br.height)] }
    } else heroCoverage = { loaded: false, stage: [px(sr.width), px(sr.height)] }
  }
  const clipped = []
  for (const el of main.querySelectorAll('p, span, b, h1, h2, h3, li, button, td, th, small')) {
    if (!vis(el)) continue
    const c = getComputedStyle(el)
    if (el.scrollWidth > el.clientWidth + 2 && c.textOverflow !== 'ellipsis' && c.webkitLineClamp === 'none' && c.overflow !== 'visible') {
      clipped.push({ el: sel(el), sw: el.scrollWidth, cw: el.clientWidth, label: label(el) })
    }
  }
  /* 兄弟重叠（排除装饰层） */
  const overlaps = []
  for (const p of parents) {
    const kids = [...p.children].filter(vis).filter((k) => getComputedStyle(k).position !== 'absolute')
    for (let i = 0; i < kids.length; i++) for (let j = i + 1; j < kids.length; j++) {
      const a = kids[i].getBoundingClientRect(), b = kids[j].getBoundingClientRect()
      const ox = Math.min(a.right, b.right) - Math.max(a.left, b.left)
      const oy = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
      const bothText = (el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0)
        || Boolean(el.querySelector('p, b, span, h1, h2, h3, li, button'))
      /* 装饰叠层（进度轨 + 节点、卡片 + 角标）是刻意设计，只有两边都承载文字才算真碰撞 */
      if (ox > 6 && oy > 6 && bothText(kids[i]) && bothText(kids[j])) {
        overlaps.push({ a: sel(kids[i]), b: sel(kids[j]), ox: px(ox), oy: px(oy) })
      }
    }
  }
  /* ── 真空白带：只统计承载内容的元素（有直接文本，或是 img/svg/canvas/video） ── */
  const contentEls = []
  /* 扫全 body（顶栏/底栏不在 main 内，只扫 main 会把页首误判成空带） */
  for (const el of document.body.querySelectorAll('*')) {
    if (!vis(el)) continue
    const r = el.getBoundingClientRect()
    if (r.height < 4 || r.width < 4) continue
    const hasOwnText = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 0)
    const isMedia = el.tagName === 'IMG' || el.tagName === 'SVG' || el.tagName === 'CANVAS' || el.tagName === 'VIDEO'
    /* 表单控件即使为空也是内容（否则空输入框表单会被误判成 152px 空带） */
    const isControl = el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.tagName === 'BUTTON'
    const hasBgArt = getComputedStyle(el).backgroundImage !== 'none' && r.width * r.height > 2500
    if (hasOwnText || isMedia || isControl || hasBgArt) contentEls.push(r)
    if (contentEls.length > 2500) break
  }
  const STEP = 8
  const pageH = Math.min(document.body.scrollHeight, 12000)
  const covered = new Uint8Array(Math.ceil(pageH / STEP) + 1)
  for (const r of contentEls) {
    const a = Math.max(0, Math.floor(r.top / STEP)), b = Math.min(covered.length - 1, Math.ceil(r.bottom / STEP))
    for (let y = a; y <= b; y++) covered[y] = 1
  }
  const bands = []
  let run = 0
  for (let y = 0; y < covered.length; y++) {
    if (!covered[y]) run++
    else { if (run * STEP >= 48) bands.push({ y: (y - run) * STEP, h: run * STEP }); run = 0 }
  }
  if (run * STEP >= 48) bands.push({ y: (covered.length - run) * STEP, h: run * STEP })
  /* 页尾余白（最后一块内容之后）不是缺陷，丢掉;页首带只在 body 扫描后仍有才算 */
  while (bands.length && bands[bands.length - 1].y + bands[bands.length - 1].h >= pageH - 24) bands.pop()

  return JSON.stringify({
    cardCount: cards.length,
    emptyBands: bands.slice(0, 8), emptyBandTotal: bands.length, emptyBandMax: bands.reduce((m, b) => Math.max(m, b.h), 0),
    deadSpace: deadSpace.slice(0, 8), deadSpaceTotal: deadSpace.length,
    raggedGap: raggedGap.slice(0, 6), raggedGapTotal: raggedGap.length,
    raggedRow: raggedRow.slice(0, 6), raggedRowTotal: raggedRow.length,
    brokenImgs: brokenImgs.slice(0, 6), brokenImgTotal: brokenImgs.length,
    pendingImgTotal: pendingImgs.length,
    heroCoverage,
    clipped: clipped.slice(0, 6), clippedTotal: clipped.length,
    overlaps: overlaps.slice(0, 6), overlapTotal: overlaps.length,
    overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    pageH: document.body.scrollHeight,
  })
})()`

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
  for (const [id, route, account] of PAGES) {
    if (account !== current) {
      const value = sid(`/tmp/live-${account}.cookie`)
      if (value) await send('Network.setCookie', { name: 'tingxian_sid', value, domain: 'lianjita.com', path: '/', secure: true })
      current = account
    }
    for (const [w, h, mobile, vtag] of VIEWPORTS) {
      await send('Emulation.setDeviceMetricsOverride', { width: w, height: h, deviceScaleFactor: 2, mobile })
      await send('Page.navigate', { url: 'about:blank' }); await sleep(300)
      await send('Page.navigate', { url: BASE + route }); await sleep(3300)
      /* 分段滚动逐屏触发 loading=lazy，再回顶等待解码，避免把"还没加载"误判成破图 */
      const totalH = await evalJs('document.body.scrollHeight') || 0
      const steps = Math.min(8, Math.max(1, Math.ceil(totalH / 700)))
      for (let i = 1; i <= steps; i++) { await evalJs(`window.scrollTo(0, ${(totalH * i) / steps})`); await sleep(320) }
      await evalJs('window.scrollTo(0,0)'); await sleep(900)
      const raw = await evalJs(QA_JS)
      report[`${id}|${vtag}`] = raw ? JSON.parse(raw) : { error: 'no result' }
      console.log('QA', id, vtag)
    }
  }
  writeFileSync(OUT, JSON.stringify(report, null, 1))
  console.log('WROTE', OUT)
} finally {
  browser.process.kill()
  process.exit(0)
}
