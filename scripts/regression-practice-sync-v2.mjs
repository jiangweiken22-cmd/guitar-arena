#!/usr/bin/env node
/**
 * M2: one account, two disposable Chrome profiles, one temporary API + serve-dist.
 * Account/profile/structured score are explicit API fixtures. Timers are operated
 * only through the rendered start/pause/save controls; IndexedDB is read-only.
 * Usage (after building the candidate): node scripts/regression-practice-sync-v2.mjs
 * Optional: --output <directory>, --dist <directory>. No build or paid provider.
 */
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { launchCdpBrowser } from './regression-cdp.mjs'

const arg = (name, fallback) => process.argv.includes(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback
const OUTPUT = path.resolve(arg('--output', 'output/project-optimization-20261018/m2-practice-sync-v2'))
const DIST = path.resolve(arg('--dist', 'dist'))
const WORK = mkdtempSync(path.join(tmpdir(), 'guitar-practice-sync-v2-'))
mkdirSync(OUTPUT, { recursive: true })
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const report = { startedAt: new Date().toISOString(), fixture: 'API register/profile/structured score only; real UI timers, no storage writes',
  environment: 'Two disposable CDP Chrome profiles; temporary API without workers; one isolated serve-dist',
  browserRoute: 'Browser plugin not available; explicit task requests reuse of regression-cdp', checks: [], snapshots: {}, screenshots: [],
  externalRequests: [], providerCalls: 0, limits: ['Sequential 2-second sessions; no simultaneous overlap/DST assertion', 'Chrome viewport emulation at390/834/1440; not Apple hardware or Safari validation', 'Structured score API fixture has no original image; no OMR or original-media sync claim', 'No production, real provider, or build performed by this script'] }
const children = []
const browsers = []
let apiServer, db, originalFetch
const check = (name, value, detail) => {
  report.checks.push({ name, passed: Boolean(value), ...(detail === undefined ? {} : { detail }) })
  console.log(`${value ? '✓' : '✗'} ${name}`)
  assert.ok(value, `${name}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`)
}
const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer()
  server.once('error', reject)
  server.listen(0, '127.0.0.1', () => { const { port } = server.address(); server.close(() => resolve(port)) })
})
async function until(fn, label, timeout = 20000) {
  const start = Date.now()
  while (Date.now() - start < timeout) { const value = await fn(); if (value) return value; await sleep(150) }
  throw new Error(`Timed out: ${label}`)
}
function observedUnion(completions) {
  const canonical = new Map(completions.map((item) => [item.canonicalCompletionId, item]))
  const spans = [...canonical.values()].flatMap((item) => item.activity?.segments ?? [])
    .map((item) => [Date.parse(item.startedAt), Date.parse(item.endedAt)]).sort((a, b) => a[0] - b[0])
  let milliseconds = 0, start = 0, end = 0
  for (const [left, right] of spans) {
    if (left > end) { milliseconds += end - start; start = left; end = right }
    else end = Math.max(end, right)
  }
  return Math.floor((milliseconds + end - start) / 1000)
}
async function connect(name, base, env) {
  const browser = await launchCdpBrowser({ env, width: 1440, height: 1000 })
  const page = browser.targets.find((target) => target.type === 'page')
  const ws = new WebSocket(page.webSocketDebuggerUrl)
  const pending = new Map()
  const errors = []
  const protocolErrors = []
  let sequence = 0
  const send = (method, params = {}) => new Promise((resolve, reject) => {
    const id = ++sequence
    const timer = setTimeout(() => { pending.delete(id); reject(new Error(`${name} CDP timeout ${method}`)) }, 20000)
    pending.set(id, (message) => { clearTimeout(timer); message.error ? reject(new Error(message.error.message)) : resolve(message.result) })
    ws.send(JSON.stringify({ id, method, params }))
  })
  ws.onmessage = ({ data }) => {
    const message = JSON.parse(data)
    if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id) }
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails?.exception?.description ?? message.params.exceptionDetails?.text)
    if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
      const text = message.params.args.map((item) => item.value ?? item.description ?? '').join(' ')
      if (!/net::|ERR_|Failed to load resource/i.test(text)) errors.push(text)
    }
    if (message.method === 'Fetch.requestPaused') {
      const { requestId, request } = message.params
      const allowed = request.url.startsWith(base) || /^(data:|blob:|about:)/.test(request.url)
      if (!allowed) report.externalRequests.push({ browser: name, url: request.url })
      void send(allowed ? 'Fetch.continueRequest' : 'Fetch.failRequest', allowed ? { requestId } : { requestId, errorReason: 'BlockedByClient' })
        .catch((error) => protocolErrors.push({ message: error.message, url: request.url, allowed }))
    }
  }
  await new Promise((resolve, reject) => { ws.onopen = resolve; ws.onerror = reject })
  for (const method of ['Runtime.enable', 'Page.enable', 'Network.enable']) await send(method)
  await send('Fetch.enable', { patterns: [{ urlPattern: '*' }] })
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (result.exceptionDetails) throw new Error(`${name} JS: ${result.exceptionDetails.exception?.description ?? result.exceptionDetails.text}`)
    return result.result?.value
  }
  const text = () => evaluate('document.body?.innerText ?? ""')
  const click = async (selector, scroll = true) => {
    const point = await evaluate(`(async () => { const e=document.querySelector(${JSON.stringify(selector)}); if(!e||e.disabled)return null; ${scroll ? "e.scrollIntoView({block:'center',behavior:'instant'});" : ''}await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);const r=e.getBoundingClientRect();const x=r.x+r.width/2,y=r.y+r.height/2;const hit=document.elementFromPoint(x,y);return r.width&&r.height?{x,y,hit:hit?.outerHTML.slice(0,400),matched:Boolean(hit&&e.contains(hit))}:null })()`)
    assert.ok(point, `${name} control unavailable: ${selector}`)
    assert.ok(point.matched, `${name} control obscured: ${selector}: ${JSON.stringify(point)}`)
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: point.x, y: point.y })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: point.x, y: point.y })
  }
  const readStore = (store) => evaluate(`(async()=>{const d=await new Promise((yes,no)=>{const r=indexedDB.open('tingxian-guitar-coach');r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error)});try{if(!d.objectStoreNames.contains(${JSON.stringify(store)}))return [];return await new Promise((yes,no)=>{const r=d.transaction(${JSON.stringify(store)},'readonly').objectStore(${JSON.stringify(store)}).getAll();r.onsuccess=()=>yes(r.result);r.onerror=()=>no(r.error)})}finally{d.close()}})()`)
  const goalSeconds = () => evaluate(`(() => { const width=document.querySelector('.practice-timer-track span')?.style.width;return width?Math.round(parseFloat(width)*6):null })()`)
  const screenshot = async (label, focusSelector) => {
    if (focusSelector) await evaluate(`document.querySelector(${JSON.stringify(focusSelector)})?.scrollIntoView({block:'center',behavior:'instant'})`)
    else await evaluate("window.scrollTo({top:0,behavior:'instant'})")
    const result = await send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false })
    const file = path.join(OUTPUT, `${name}-${label}.png`)
    writeFileSync(file, Buffer.from(result.data, 'base64')); report.screenshots.push(file)
  }
  const client = { name, browser, ws, send, evaluate, text, click, readStore, goalSeconds, screenshot, errors, protocolErrors }
  browsers.push(client)
  return client
}

try {
  assert.ok(existsSync(path.join(DIST, 'index.html')), 'Build candidate first; this script never builds')
  report.build = { dist: DIST, indexSha256: createHash('sha256').update(readFileSync(path.join(DIST, 'index.html'))).digest('hex') }
  const env = { ...process.env }
  for (const key of Object.keys(env)) if (/^(MOONSHOT|KIMI|MINIMAX|OPENAI|ANTHROPIC|TYPESAFE)_/i.test(key) || key === 'NODE_OPTIONS') delete env[key]
  env.TINGXIAN_DB = path.join(WORK, 'sync.db'); env.MEDIA_DIR = path.join(WORK, 'media')
  env.TINGXIAN_DAILY_CARDS_ENABLED = 'false'
  env.TINGXIAN_REGISTRATION_ENABLED = 'true'; env.TINGXIAN_REGISTRATION_APPROVAL_REQUIRED = 'false'
  for (const key of Object.keys(process.env)) if (/^(MOONSHOT|KIMI|MINIMAX|OPENAI|ANTHROPIC|TYPESAFE)_/i.test(key)) delete process.env[key]
  process.env.MEDIA_DIR = env.MEDIA_DIR
  process.env.TINGXIAN_DAILY_CARDS_ENABLED = 'false'
  process.env.TINGXIAN_REGISTRATION_ENABLED = 'true'; process.env.TINGXIAN_REGISTRATION_APPROVAL_REQUIRED = 'false'
  originalFetch = globalThis.fetch
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url)
    if (!['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      report.externalRequests.push({ origin: 'API', url: `${url.origin}${url.pathname}` })
      throw new Error('Regression forbids external network')
    }
    return originalFetch(input, init)
  }
  const [{ createApp }, { openDatabase }, { getEffectiveValue }] = await Promise.all([import('../server/app.mjs'), import('../server/db.mjs'), import('../server/config-center.mjs')])
  db = openDatabase(env.TINGXIAN_DB)
  const forbiddenProvider = { generate: async () => { report.providerCalls++; throw new Error('Regression forbids providers') } }
  apiServer = http.createServer(createApp({ db, mediaDir: env.MEDIA_DIR, dailyKnowledgeCardProvider: forbiddenProvider }))
  await new Promise((resolve) => apiServer.listen(0, '127.0.0.1', resolve))
  const api = `http://127.0.0.1:${apiServer.address().port}`
  const port = await freePort()
  const base = `http://127.0.0.1:${port}/`
  report.base = base
  children.push(spawn(process.execPath, ['scripts/serve-dist.mjs', '--port', String(port), '--target', api, '--dist', DIST], { env, stdio: 'ignore' }))
  await until(async () => { try { const response=await fetch(`${base}__serve_dist_ping`);const body=await response.json();return body?.marker === 'serve-dist' && body?.target === api } catch { return false } }, 'owned serve-dist')
  let cookie
  async function request(route, { method = 'GET', body, key } = {}) {
    const response = await fetch(`${api}/api/v1${route}`, { method, headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
    const payload = await response.json()
    if (!cookie) cookie = response.headers.get('set-cookie')?.split(';')[0]
    assert.ok(response.ok, `${route} ${response.status}: ${JSON.stringify(payload)}`)
    return payload
  }
  const username = `m2-sync-${Date.now().toString(36)}`
  await request('/auth/register', { method: 'POST', body: { username, password: 'sync-v2-test-password', displayName: '同步夹具' } })
  await request('/me/learner-profile', { method: 'PATCH', body: { dailyGoalMinutes: 10, timezone: 'UTC', completeOnboarding: true } })
  await request('/scores', { method: 'POST', key: 'fixture-score', body: { title: '跨设备同步测试曲（结构夹具）', scoreKey: 'm2-sync-structured-fixture', makeCurrent: true,
    draft: { schemaVersion: 2, title: '跨设备同步测试曲（结构夹具）', tuning: 'standard', notation: 'tab', events: [{ id: 'fixture-note', bar: 1, beat: 1, durationBeats: 1, kind: 'note', strings: [1], frets: [0], confidence: 1, reviewState: 'confirmed' }],
      provenance: { providerId: 'regression-fixture', inputHash: 'm2-sync-fixture' }, warnings: ['测试夹具，不是识谱结果'] } } })
  const clients = [await connect('A', base, env), await connect('B', base, env)]
  report.profiles = clients.map((client) => ({ name: client.name, browser: client.browser.browserName, profile: client.browser.profile }))
  check('two independent Chrome profiles', clients[0].browser.profile !== clients[1].browser.profile)
  const [cookieName, ...cookieValue] = cookie.split('=')
  for (const client of clients) {
    await client.send('Network.setCookie', { name: cookieName, value: cookieValue.join('='), url: base, httpOnly: true, sameSite: 'Lax' })
    await client.send('Page.navigate', { url: `${base}#practice` })
    await until(async () => (await client.text()).includes('看着谱，练起来'), `${client.name} practice page`)
    await until(async () => (await client.text()).includes('已同步保存的活动'), `${client.name} complete cloud window`)
    const identity = await client.evaluate("({url:location.href,title:document.title,bodyLength:document.body.innerText.length,overlay:Boolean(document.querySelector('vite-error-overlay'))})")
    check(`${client.name} intended nonblank practice page without framework overlay`, identity.url === `${base}#practice` && identity.title.length > 0 && identity.bodyLength > 100 && !identity.overlay, identity)
    check(`${client.name} real rendered timer ready`, await client.goalSeconds() === 0)
  }
  const [A, B] = clients
  const from = new Date(Date.now() - 3_600_000).toISOString()
  const events = async () => (await request(`/practice-completions?from=${encodeURIComponent(from)}&to=${encodeURIComponent(new Date(Date.now() + 3_600_000).toISOString())}`)).completions
  async function uiTimer(client, offline) {
    await client.click('.practice-timer-toggle')
    await until(async () => client.evaluate("document.querySelector('.practice-timer-toggle')?.textContent.includes('暂停')"), `${client.name} running`)
    await sleep(2100)
    await client.click('.practice-timer-toggle')
    await until(async () => client.evaluate("document.querySelector('.practice-timer-toggle')?.textContent.includes('继续')"), `${client.name} paused`)
    const clock = await client.evaluate("document.querySelector('.practice-timer-display b')?.textContent")
    check(`${client.name} actual clock advanced`, /^00:0[1-9]$/.test(clock), clock)
    await client.click('.practice-timer-stop')
    if (offline) await until(async () => (await client.text()).includes('已保存本机，待同步'), `${client.name} offline save notice`)
    else await until(async () => (await events()).length === 1, 'A completion saved')
    return clock
  }
  await uiTimer(A, false)
  const afterA = await events()
  report.snapshots.afterA = afterA
  check('A saved one observed complete v2 event', afterA.length === 1 && afterA[0].contractVersion === 2 && afterA[0].activity.status === 'complete')
  await B.send('Page.bringToFront')
  await B.evaluate("window.dispatchEvent(new Event('focus'))")
  await until(async () => await B.goalSeconds() === observedUnion(afterA), 'B foreground cloud activity')
  const bCache = (await B.readStore('settings')).find((row) => row.id?.includes(':practice-goal:'))
  check('B foreground read contains A canonical event', bCache?.completions?.some((item) => item.canonicalCompletionId === afterA[0].canonicalCompletionId))
  check('B goal equals A observed seconds before any local session', await B.goalSeconds() === observedUnion(afterA))
  check('B has no forged local session before timing', (await B.readStore('sessions')).length === 0)
  await B.screenshot('foreground-after-A')
  await B.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 })
  await uiTimer(B, true)
  const queued = (await B.readStore('syncOutbox')).filter((row) => row.userId === username && row.path === '/practice-sessions')
  report.snapshots.offlineOutbox = queued.map(({ userId, path: route, status, body, idempotencyKey }) => ({ userId, path: route, status, body, idempotencyKey }))
  check('B offline UI save queues exactly one immutable v2 event', queued.length === 1 && queued[0].body?.contractVersion === 2 && queued[0].body?.activity?.status === 'complete')
  check('offline event not yet on server', (await events()).length === 1)
  await B.screenshot('offline-saved')
  await B.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
  await B.evaluate("window.dispatchEvent(new Event('online'))")
  await until(async () => (await events()).length === 2, 'B online automatic upload', 45000)
  await until(async () => !(await B.readStore('syncOutbox')).some((row) => row.userId === username && row.path === '/practice-sessions'), 'B outbox cleared', 45000)
  await until(async () => B.evaluate("document.querySelector('.practice-page .notice,.notice')?.textContent.includes('已同步保存')"), 'B queued notice replaced after cloud acknowledgment', 15000)
  const syncedNotice = await B.evaluate("document.querySelector('.practice-page .notice,.notice')?.textContent ?? ''")
  report.snapshots.syncedNoticeBeforeReload = syncedNotice
  check('B pending notice changes to synced without reload', syncedNotice.includes('已同步保存') && !syncedNotice.includes('待同步'), syncedNotice)
  const finalEvents = await events()
  const expected = observedUnion(finalEvents)
  report.snapshots.finalEvents = finalEvents
  report.expectedObservedUnionSeconds = expected
  check('two real complete v2 sessions remain distinct', new Set(finalEvents.map((item) => item.canonicalCompletionId)).size === 2 && finalEvents.every((item) => item.activity?.status === 'complete'))
  await A.send('Page.reload', { ignoreCache: true })
  await until(async () => await A.goalSeconds() === expected, 'A refresh observed union')
  await B.send('Page.bringToFront'); await B.evaluate("window.dispatchEvent(new Event('focus'))")
  await until(async () => await B.goalSeconds() === expected, 'B local/cloud deduplicated union')
  check('A refresh shows exact observed union', await A.goalSeconds() === expected, { actual: await A.goalSeconds(), expected })
  check('B does not double count its local saved event plus cloud copy', await B.goalSeconds() === expected, { actual: await B.goalSeconds(), expected })
  await A.screenshot('final-union'); await B.screenshot('final-union')
  check('short real UI fixture remains exactly four observed seconds', expected === 4, { expected })
  report.stateMatrix = []
  for (const viewport of [{ name: 'phone', width: 390, height: 844 }, { name: 'pad', width: 834, height: 1112 }, { name: 'pc', width: 1440, height: 1000 }]) {
    await B.send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: viewport.width < 1000 })
    for (const language of ['zh', 'en']) {
      const selector = `.language-control button:nth-of-type(${language === 'zh' ? 1 : 2})`
      await B.evaluate("window.scrollTo({top:0,behavior:'instant'})")
      await sleep(150)
      await B.click(selector, false)
      await until(async () => B.evaluate(`document.documentElement.lang.startsWith(${JSON.stringify(language)}) && document.querySelector(${JSON.stringify(selector)})?.getAttribute('aria-pressed') === 'true'`), `${viewport.name} ${language} language`)
      await until(async () => await B.goalSeconds() === expected, `${viewport.name} ${language} exact activity seconds`)
      await until(async () => B.evaluate(`(() => { const goal=document.querySelector('.practice-goal-sync')?.textContent ?? '';const notice=document.querySelector('.practice-page .notice,.notice')?.textContent ?? '';return ${language === 'zh'
        ? "goal.includes('已同步保存的活动') && notice.includes('已同步保存') && !notice.includes('待同步')"
        : "goal.includes('Saved activity synced') && notice.includes('has synced') && !notice.includes('pending sync')"} })()`), `${viewport.name} ${language} translated synced notice`, 15000)
      const state = await B.evaluate(`(() => { const card=document.querySelector('.practice-timer-card');const notice=document.querySelector('.practice-page .notice,.notice')?.textContent ?? '';return {language:document.documentElement.lang,goal:document.querySelector('.practice-goal-sync')?.textContent ?? '',notice,timer:card?.innerText ?? '',overflow:document.documentElement.scrollWidth-innerWidth,viewport:{width:innerWidth,height:innerHeight}} })()`)
      check(`${viewport.name} ${language} renders four seconds and synced status`, await B.goalSeconds() === 4 && state.overflow <= 1
        && (language === 'zh' ? state.goal.includes('已同步保存的活动') && state.notice.includes('已同步保存') && !state.notice.includes('待同步')
          : state.goal.includes('Saved activity synced') && state.notice.includes('has synced') && !state.notice.includes('pending sync')), state)
      report.stateMatrix.push({ name: viewport.name, language, requestedViewport: viewport, goalSeconds: await B.goalSeconds(), ...state })
      await B.screenshot(`${language}-${viewport.name}-synced-4s`, '.practice-timer-card')
    }
  }
  await A.send('Page.reload', { ignoreCache: true }); await B.send('Page.reload', { ignoreCache: true })
  await until(async () => await A.goalSeconds() === expected && await B.goalSeconds() === expected, 'both repeated refresh')
  const accounting = (await request('/practice-sessions')).sessions
  check('refresh/replay creates no third completion', (await events()).length === 2)
  check('accounting is not doubled by cloud cache', accounting.reduce((sum, row) => sum + row.seconds, 0) === finalEvents.reduce((sum, row) => sum + row.seconds, 0))
  check('generation gate remains closed', getEffectiveValue(db, 'daily_cards.enabled') === false)
  check('no JavaScript exceptions', clients.every((client) => client.errors.length === 0), clients.map((client) => ({ name: client.name, errors: client.errors })))
  report.protocolErrors = clients.flatMap((client) => client.protocolErrors.map((error) => ({ browser: client.name, ...error })))
  // Reload can cancel an already paused local request before CDP continues it.
  check('no unexpected CDP protocol failures', report.protocolErrors.every((error) => error.allowed && error.message === 'Invalid InterceptionId.'), report.protocolErrors)
  check('no external network/provider calls', report.externalRequests.length === 0 && report.providerCalls === 0, { external: report.externalRequests, providerCalls: report.providerCalls })
  report.status = 'passed'
} catch (error) {
  report.status = 'failed'; report.error = error.stack ?? String(error)
  console.error(report.error)
  for (const client of browsers) {
    try {
      report.snapshots[`${client.name}FailureText`] = await client.text()
      report.snapshots[`${client.name}FailureLanguageControls`] = await client.evaluate("({url:location.href,language:document.documentElement.lang,buttons:[...document.querySelectorAll('.language-control button')].map(e=>({html:e.outerHTML,rect:e.getBoundingClientRect().toJSON()}))})")
      await client.screenshot('failure')
    } catch { /* preserve original failure */ }
  }
  process.exitCode = 1
} finally {
  report.finishedAt = new Date().toISOString()
  report.passed = report.checks.filter((item) => item.passed).length
  report.failed = report.checks.filter((item) => !item.passed).length + (report.error && report.checks.every((item) => item.passed) ? 1 : 0)
  writeFileSync(path.join(OUTPUT, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  writeFileSync(path.join(OUTPUT, 'report.md'), `# M2 双设备真实计时同步回归\n\n状态：${report.status}；${report.passed} 项通过，${report.failed} 项失败。\n\n${report.fixture}\n\n入口HTML SHA256：${report.build?.indexSha256 ?? 'unavailable'}；活动并集：${report.expectedObservedUnionSeconds ?? 'unavailable'}秒。\n\n${report.checks.map((item) => `- ${item.passed ? 'PASS' : 'FAIL'} ${item.name}`).join('\n')}\n\n${report.stateMatrix?.length ? `| 视口 | 语言 | 活动秒数 |\n|---|---|---|\n${report.stateMatrix.map((row) => `| ${row.name} ${row.viewport.width}×${row.viewport.height} | ${row.language} | ${row.goalSeconds} |`).join('\n')}\n\n` : ''}限制：${report.limits.join('；')}。\n\n截图：\n\n${report.screenshots.map((file) => `- [${path.basename(file)}](${file})`).join('\n')}\n${report.error ? `\n失败：\n\n\`\`\`\n${report.error}\n\`\`\`\n` : ''}`)
  for (const client of browsers) { client.ws.close(); await client.browser.cleanup() }
  for (const child of children) { try { child.kill('SIGKILL') } catch { /* owned child already exited */ } }
  if (apiServer) { apiServer.closeAllConnections(); await new Promise((resolve) => apiServer.close(resolve)) }
  db?.close()
  if (originalFetch) globalThis.fetch = originalFetch
  rmSync(WORK, { recursive: true, force: true })
  console.log(`Report: ${path.join(OUTPUT, 'report.json')}`)
}
