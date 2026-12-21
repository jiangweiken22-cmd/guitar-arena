#!/usr/bin/env node
/**
 * 练吉他断网恢复回归(规格 16.15 + 2.3/21 章「断网时允许练习和计时;恢复联网后自动补传」)。
 * 前置:已运行 npm run build(需要 dist/ 与 Service Worker)。
 *
 * P1 之后认证是服务端 HttpOnly Cookie 会话(POST /api/v1/auth/login),旧的 sessionStorage
 * 播种已失效。本脚本全程真实 UI 驱动:注册 → 引导四步 → 真实文件上传曲谱(CDP
 * DOM.setFileInputFiles)→ 首页/练习页就绪,与 scripts/regression-browser.mjs 同一套基建。
 *
 * 服务起停:自带 API 服务(server/server.mjs,独立测试端口 + 一次性临时 SQLite 库与 media
 * 目录,放 /tmp 不污染开发数据);静态侧用 scripts/serve-dist.mjs(托管 dist/ + 反代 /api、
 * /media,替代不带反代的 vite preview)。两侧端口运行时动态取空闲端口,不依赖固定端口占用。
 * 为离线场景外网自包含,子进程剥离 Kimi/MiniMax 配置与 NODE_OPTIONS(不调用付费生成)。
 *
 * 验证:
 *   1. 生产构建(dist/ + Service Worker)下首载、注册、曲谱与计时器就绪;
 *   2. Service Worker 预缓存完成(sw.js 可访问 + caches 非空 + 页面由 SW 接管);
 *   3. 断网(CDP Network.emulateNetworkConditions)会话内不刷新:首页/练习页核心文本仍在,
 *      最近曲谱可见,计时可开始并真实走动,「结束并保存」落离线队列
 *      (syncOutbox pending 记录 + 「已保存本机，待同步」提示与设置页徽标);
 *   4. 断网刷新(Page.navigate):应用壳由 SW 离线供出(非浏览器错误页)。
 *      离线启动回退已覆盖断网刷新(规格 16.15):/me 网络层失败且本机有本会话快照时,
 *      凭快照进入应用并显示「现在是离线模式」横幅(联网后自动消失);无快照或 /me
 *      确认 401/403(真登出/会话失效)仍诚实回登录页,断网登录尝试诚实报错;
 *   5. 恢复网络后刷新:会话经 /me 恢复、首页与曲谱正常回归,outbox 自动补传清空,
 *      同步徽标收敛到「已同步到云端」。
 *
 * 说明:联网后「同步补传」的服务端断言不在本脚本范围,由 server/sync.test.mjs 与
 * src/lib/api/outbox.test.ts 覆盖;本脚本只验证浏览器侧断网可用与联网恢复。
 *
 * 用法:node scripts/regression-offline.mjs
 * 退出码:0 全部通过;1 任一断言失败。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { launchCdpBrowser } from './regression-cdp.mjs'

const RUN_ID = Date.now().toString(36).slice(-6)
const WORK = mkdtempSync(path.join(tmpdir(), 'tingxian-offline-'))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const failures = []
const passes = []
const notes = []
function check(name, condition, detail = '') {
  if (condition) { passes.push(name); console.log(`  ✓ ${name}`) }
  else { failures.push(`${name}${detail ? ` —— ${detail}` : ''}`); console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`) }
}
function note(text) { notes.push(text); console.log(`  · ${text}`) }

/** 运行时取空闲端口:避免复用到口径不符的驻留进程(断网回归必须是自己起的干净服务)。 */
function getFreePort() {
  return new Promise((resolve, reject) => {
    const probe = net.createServer()
    probe.on('error', reject)
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
}

/* ── 测试夹具:合法 PNG 谱面照片(与 regression-browser.mjs 同一构造) ── */
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})
function crc32(buffer) {
  let crc = 0xffffffff
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}
function pngChunk(type, data) {
  const length = Buffer.alloc(4)
  length.writeUInt32BE(data.length)
  const crc = Buffer.alloc(4)
  crc.writeUInt32BE(crc32(Buffer.concat([Buffer.from(type), data])))
  return Buffer.concat([length, Buffer.from(type), data, crc])
}
function makeScorePng(rgb) {
  const width = 480
  const height = 320
  const ihdr = Buffer.alloc(13)
  ihdr.writeUInt32BE(width, 0)
  ihdr.writeUInt32BE(height, 4)
  ihdr[8] = 8 // bit depth
  ihdr[9] = 2 // truecolor RGB
  const raw = Buffer.alloc((width * 3 + 1) * height)
  for (let y = 0; y < height; y++) {
    const row = y * (width * 3 + 1)
    for (let x = 0; x < width; x++) {
      const offset = row + 1 + x * 3
      const stripe = Math.floor(x / 24) % 2 === 0
      raw[offset] = stripe ? rgb[0] : 255 - rgb[0]
      raw[offset + 1] = stripe ? rgb[1] : 255 - rgb[1]
      raw[offset + 2] = stripe ? rgb[2] : 255 - rgb[2]
    }
  }
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', deflateSync(raw)),
    pngChunk('IEND', Buffer.alloc(0)),
  ])
}
mkdirSync(WORK, { recursive: true })
const SCORE_FILE = path.join(WORK, 'offline-score.png')
writeFileSync(SCORE_FILE, makeScorePng([70, 110, 180]))

const TITLE = '离线回归曲'
const USER = `off${RUN_ID}`
const PASSWORD = 'e2e-pass-654321'

if (!existsSync('dist/index.html') || !existsSync('dist/sw.js')) {
  console.error('缺少 dist/ 构建产物 —— 请先运行 npm run build')
  process.exit(1)
}
/* ── 起服务:API(临时库/媒体目录)+ serve-dist(静态 + 反代),登记回收 ── */
const children = []
const spawnedEnv = { ...process.env }
for (const key of Object.keys(spawnedEnv)) {
  if (/^(MOONSHOT|KIMI|MINIMAX)_/i.test(key) || key === 'NODE_OPTIONS') delete spawnedEnv[key]
}

const API_PORT = await getFreePort()
const DIST_PORT = await getFreePort()
const API = `http://127.0.0.1:${API_PORT}`
const BASE = `http://127.0.0.1:${DIST_PORT}/`

async function waitReady(label, url, validate = () => true) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(1000) })
      if (res.ok && (await validate(res))) { console.log(`${label} 已启动(${url})`); return }
    } catch { /* 未就绪 */ }
    await sleep(500)
  }
  console.error(`${label} 启动失败: ${url}`)
  process.exit(1)
}

children.push(spawn(process.execPath, ['server/server.mjs'], {
  env: { ...spawnedEnv, API_HOST: '127.0.0.1', API_PORT: String(API_PORT), TINGXIAN_DB: path.join(WORK, 'offline.db'), MEDIA_DIR: path.join(WORK, 'media') },
  stdio: 'ignore',
}))
await waitReady('API 服务', `${API}/api/health`)

children.push(spawn(process.execPath, ['scripts/serve-dist.mjs', '--port', String(DIST_PORT), '--target', API], { env: spawnedEnv, stdio: 'ignore' }))
await waitReady('serve-dist(静态+反代)', `${BASE}__serve_dist_ping`, async (res) => {
  const body = await res.json().catch(() => null)
  return body?.marker === 'serve-dist' && body?.target === API // 确认端口上是本脚本自己的实例
})
process.on('exit', () => { for (const child of children) { try { child.kill('SIGKILL') } catch { /* 已退出 */ } } })

/* ── headless Chrome + CDP(独立 profile,按 PID 回收,不动用户自己的 Chrome) ── */
const cdp = await launchCdpBrowser({ env: spawnedEnv })
const chrome = cdp.process
process.on('exit', () => { try { chrome.kill('SIGKILL') } catch { /* 已退出 */ } })

const targets = cdp.targets
const page = targets.find((target) => target.type === 'page')
const ws = new WebSocket(page.webSocketDebuggerUrl)
let seq = 0
const pending = new Map()
const jsErrors = []
ws.onmessage = (event) => {
  const message = JSON.parse(event.data)
  if (message.id && pending.has(message.id)) { pending.get(message.id)(message); pending.delete(message.id) }
  if (message.method === 'Runtime.exceptionThrown') {
    jsErrors.push(message.params.exceptionDetails?.exception?.description ?? message.params.exceptionDetails?.text ?? '未知异常')
  }
  if (message.method === 'Runtime.consoleAPICalled' && message.params.type === 'error') {
    const text = (message.params.args ?? []).map((arg) => arg.value ?? arg.description ?? '').join(' ')
    // 过滤:图标/构建工具/网络层(断网阶段的 ERR_INTERNET_DISCONNECTED 属预期,由专项步骤断言)
    if (!/favicon|vite|hmr|DevTools|net::|ERR_|Failed to load resource/i.test(text)) jsErrors.push(`console.error: ${text.slice(0, 200)}`)
  }
}
const send = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
await new Promise((resolve) => { ws.onopen = resolve })
await send('Runtime.enable')
await send('Page.enable')
await send('DOM.enable')
await send('Network.enable')
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })

/** 在页面里执行 JS 并取回值。 */
async function evaljs(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.result?.exceptionDetails) throw new Error(`页面脚本错误: ${result.result.exceptionDetails.text} ${result.result.exceptionDetails.exception?.description ?? ''}`)
  return result.result?.result?.value
}
const bodyText = async () => (await evaljs('document.body ? document.body.innerText : ""')) ?? ''
const waitFor = async (fn, timeout = 20000, step = 600) => {
  const start = Date.now()
  while (Date.now() - start < timeout) { if (await fn()) return true; await sleep(step) }
  return false
}
const waitText = (marker, timeout = 20000) => waitFor(async () => (await bodyText()).includes(marker), timeout)
/** 点击文本完全匹配的第一个按钮/链接。 */
const clickText = (text) => evaljs(`(()=>{const el=[...document.querySelectorAll('button,a')].find((b)=>!b.disabled&&b.textContent.trim()===${JSON.stringify(text)});if(el){el.click();return true}return false})()`)
/* 精确选择器点击:登录页 tabs 与提交按钮同文本(「登录」),clickText 会先命中 tab,提交必须按 class 精确点击 */
const clickSel = (selector) => evaljs(`(()=>{const el=document.querySelector(${JSON.stringify(selector)});if(el&&!el.disabled){el.click();return true}return false})()`)
/** 按 aria-label 填输入框(原生 setter + input 事件,驱动 React 受控组件)。 */
const fillField = (label, value) => evaljs(`(()=>{
  const el=document.querySelector('input[aria-label=${JSON.stringify(label)}],textarea[aria-label=${JSON.stringify(label)}]')
  if(!el) return false
  const proto=el instanceof HTMLTextAreaElement?HTMLTextAreaElement.prototype:HTMLInputElement.prototype
  Object.getOwnPropertyDescriptor(proto,'value').set.call(el,${JSON.stringify(value)})
  el.dispatchEvent(new Event('input',{bubbles:true}))
  return true
})()`)
/** 按 aria-label 点击控件(checkbox 等)。 */
const clickByAria = (label) => evaljs(`(()=>{const el=document.querySelector('[aria-label=${JSON.stringify(label)}]');if(el){el.click();return true}return false})()`)
/** 在指定 radiogroup 内点击精确文本按钮(引导页分组用)。 */
const clickInRadioGroup = (groupLabel, text) => evaljs(`(()=>{
  const group=document.querySelector('[role="radiogroup"][aria-label=${JSON.stringify(groupLabel)}]')
  if(!group) return false
  const el=[...group.querySelectorAll('button')].find((b)=>b.textContent.trim()===${JSON.stringify(text)})
  if(el){el.click();return true}
  return false
})()`)
/** 真实文件上传:DOM.setFileInputFiles(触发真实 change,与 Puppeteer 同机制)。 */
async function uploadScoreFile(filePath) {
  const doc = await send('DOM.getDocument', { depth: 1 })
  const node = await send('DOM.querySelector', { nodeId: doc.result.root.nodeId, selector: 'input[aria-label="上传曲谱照片或 PDF"]' })
  if (!node.result?.nodeId) return false
  await send('DOM.setFileInputFiles', { nodeId: node.result.nodeId, files: [filePath] })
  return true
}
/** 设置曲谱标题(导入页「曲目名称」输入框无 aria-label,按 class 定位——脆弱点,同 regression-browser)。 */
const setScoreTitle = (title) => evaljs(`(()=>{
  const el=document.querySelector('.photo-score-title input')
  if(!el) return false
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(title)})
  el.dispatchEvent(new Event('input',{bubbles:true}))
  return true
})()`)
/** 当前全部按钮快照(失败诊断用)。 */
const dumpButtons = () => evaljs(`[...document.querySelectorAll('button')].map((b)=>b.textContent.trim().slice(0,12)+(b.disabled?'(disabled)':'')).join('|').slice(0,300)`)
/** 计时器大数字(MM:SS)→ 秒。 */
const timerClockSeconds = () => evaljs(`(()=>{const t=document.querySelector('.practice-timer-display b')?.textContent?.trim()??'';const m=t.match(/^(\\d+):(\\d{2})$/);return m?+m[1]*60+(+m[2]):-1})()`)
/** 页面内读离线队列(IndexedDB syncOutbox):返回 [{path,status,userId}];读不出返回 null。 */
const readOutbox = () => evaljs(`(async()=>{
  try{
    const db=await new Promise((res,rej)=>{const r=indexedDB.open('tingxian-guitar-coach');r.onsuccess=()=>res(r.result);r.onerror=()=>rej(r.error)})
    const tx=db.transaction('syncOutbox','readonly')
    const all=await new Promise((res,rej)=>{const q=tx.objectStore('syncOutbox').getAll();q.onsuccess=()=>res(q.result);q.onerror=()=>rej(q.error)})
    db.close()
    return all.map((e)=>({path:e.path,status:e.status??'pending',userId:e.userId??''}))
  }catch(error){return null}
})()`)

/* ── 可复用流程片段(与 regression-browser.mjs 同口径) ── */
async function uiRegister(username, nickname) {
  await waitFor(async () => (await evaljs(`Boolean(document.querySelector('input[aria-label="用户名"]'))`)) === true)
  check('1. 登录页就绪,切换到注册模式', await clickText('注册新账号'))
  await waitFor(async () => (await evaljs(`Boolean(document.querySelector('input[aria-label="注册用户名"]'))`)) === true)
  await fillField('注册用户名', username)
  await fillField('昵称', nickname)
  await fillField('注册密码', PASSWORD)
  check('   密码强度提示出现', await waitText('密码强度'), (await bodyText()).match(/密码强度[：:]?./)?.[0] ?? '无')
  check('   勾选服务条款', await clickByAria('同意服务条款'))
  check('2. 提交注册(服务端建会话)', await clickText('提交注册'))
}

async function uiOnboarding(childName) {
  check('3. 引导第一步渲染(认识你)', await waitText('你叫什么名字？'))
  await fillField('姓名或昵称', childName)
  check('   选择年龄段', await clickInRadioGroup('年龄段', '7–9 岁'))
  check('   选择练琴阶段', await clickInRadioGroup('当前练琴阶段', '刚开始'))
  check('   选择每日目标 20 分钟', await clickInRadioGroup('每日练习目标', '20 分钟'))
  check('   进入第二步', await clickText('下一步'))
  check('   引导第二步渲染(选择世界)', await waitText('选择一个属于你的音乐世界'))
  check('   进入第三步', await clickText('下一步'))
  check('   引导第三步渲染(创建角色)', await waitText('主角性格'))
  check('   选择主角性格', await clickInRadioGroup('主角性格', '好奇'))
  await fillField('伙伴1的名字', '团团')
  await fillField('伙伴2的名字', '圆圆')
  await fillField('伙伴3的名字', '满满')
  check('   生成我的角色', await clickText('确认提示词并生成'))
  check('   引导第四步渲染(确认我的世界)', await waitText('确认我的世界'))
  check('4. 完成引导进入应用', await clickText('进入我的世界'))
}

async function uiUploadScore(filePath, title) {
  check('   引导后落在曲谱门槛页', await waitText('先上传一张你正在练的曲谱照片'))
  await waitFor(async () => (await evaljs(`Boolean(document.querySelector('input[aria-label="上传曲谱照片或 PDF"]'))`)) === true)
  check('5. 上传曲谱照片(真实文件上传)', await uploadScoreFile(filePath))
  check('   照片已就绪(确认曲名与技巧)', await waitText('照片已就绪'))
  check('   填写曲目名称', await setScoreTitle(title))
  check('   保存曲谱，去练习', await clickText('保存曲谱，去练习'))
}

/* ═══ 阶段 1:生产构建首载 + 注册 + 引导 + 上传(全真实 UI) ═══ */
console.log('阶段 1:生产构建(dist/)首载、注册、引导、上传曲谱')
await send('Page.navigate', { url: BASE })
await uiRegister(USER, '小离')
await uiOnboarding('小离')
await uiUploadScore(SCORE_FILE, TITLE)
check('6. 在线首载进入首页', await waitText('开始今日练习'))
check('7. 首页可见刚上传的曲谱', await waitText(TITLE))
check('8. 进入练习页', await clickText('练习'))
check('9. 练习页就绪(看着谱，练起来 + 「开始计时」)', await waitText('看着谱，练起来') && await waitFor(async () => (await timerClockSeconds()) === 0, 10000), await dumpButtons())

/* ═══ 阶段 2:Service Worker 预缓存 ═══ */
console.log('阶段 2:Service Worker 预缓存')
const swJsRes = await fetch(`${BASE}sw.js`).catch(() => null)
check('10. dist/sw.js 可访问(200)', Boolean(swJsRes?.ok))
const swState = await evaljs(`(async()=>{
  if(!('serviceWorker' in navigator)) return { ready:false, caches:0, controller:false }
  await navigator.serviceWorker.ready
  const keys=await caches.keys()
  return { ready:true, caches:keys.length, controller:Boolean(navigator.serviceWorker.controller) }
})()`)
check('11. SW 就绪且预缓存非空、页面由 SW 接管', swState?.ready === true && swState.caches > 0 && swState.controller === true, JSON.stringify(swState))
await send('Page.navigate', { url: BASE })
check('12. SW 接管后再刷新仍进首页', await waitText('开始今日练习'))

/* ═══ 阶段 3:断网(会话内,不刷新)——规格「断网时允许练习和计时」 ═══ */
console.log('阶段 3:断网(CDP 离线),会话内继续练习')
await send('Network.emulateNetworkConditions', { offline: true, latency: 1, downloadThroughput: 1, uploadThroughput: 1 })
await sleep(500)
check('13. 断网后首页核心文本仍在(已渲染会话不受断网影响)', (await bodyText()).includes('开始今日练习'))
check('14. 断网可打开练习页', await clickText('练习') && await waitText('看着谱，练起来'))
check('15. 断网可见最近曲谱', await waitText(TITLE))
const beforeStart = await timerClockSeconds()
check('16. 断网可开始计时(按钮变「暂停」)', await clickText('开始计时') && await waitText('暂停', 5000), await dumpButtons())
await sleep(3500)
const clockAfter = await timerClockSeconds()
check('17. 断网计时真实走动(大数字前进)', clockAfter > beforeStart && clockAfter >= 2, `${beforeStart}s → ${clockAfter}s`)
check('18. 断网可暂停计时', await clickText('暂停') && await waitFor(async () => (await bodyText()).includes('继续'), 5000), await dumpButtons())
check('19. 断网「结束并保存」', await clickText('结束并保存'), await dumpButtons())
check('20. 出现「已保存本机，待同步」提示(离线排队证据)', await waitText('已保存本机，待同步', 10000), (await bodyText()).match(/已保存本机[^\n]*/)?.[0] ?? '无提示')
const outboxOffline = await readOutbox()
const queuedSession = (outboxOffline ?? []).find((entry) => entry.path === '/practice-sessions' && entry.status === 'pending' && entry.userId === USER)
check('21. 离线队列 syncOutbox 有 /practice-sessions pending 记录(本账号)', Boolean(queuedSession), JSON.stringify(outboxOffline))
check('22. 进入我的页', await clickText('我的') && await waitText('我的账户与设置'))
check('23. 「云端同步状态」徽标 = 已保存本机，待同步', await waitText('成长记录与曲谱：已保存本机，待同步'), (await bodyText()).match(/成长记录与曲谱：[^\n]*/)?.[0] ?? '无状态行')

/* ═══ 阶段 4:断网整页刷新(离线启动回退已覆盖断网刷新) ═══ */
console.log('阶段 4:断网整页刷新(Page.navigate)')
await send('Page.navigate', { url: BASE })
// 壳加载判定:SW 供出应用(出现首页/登录页/离线横幅任一应用文本,即非浏览器错误页;
// 注意「练吉他吉他陪练」是登录页 H1,离线回退进入首页时并不出现,不能作壳标记)
const shellOpened = await waitFor(async () => {
  const text = await bodyText()
  return text.includes('开始今日练习') || text.includes('还没有账号？') || text.includes('离线')
}, 20000)
check('24. 断网刷新后应用壳仍由 SW 打开(非浏览器错误页)', shellOpened, (await bodyText()).replace(/\s+/g, ' ').slice(0, 120))
// 有本会话快照:/me 网络层失败 → 凭快照进入应用并显示离线横幅(规格 16.15),不再落登录页
const offlineHomeText = (await bodyText()).replace(/\s+/g, ' ')
const offlineBanner = await evaljs(`document.querySelector('.app-offline-banner')?.textContent?.trim() ?? ''`)
check('25. 断网刷新进入应用(离线启动回退:首页核心文本或含「离线」横幅,不落登录页)',
  !offlineHomeText.includes('还没有账号？') && (offlineHomeText.includes('开始今日练习') || offlineBanner.includes('离线')),
  `横幅=「${offlineBanner.slice(0, 40)}」 页面: ${offlineHomeText.slice(0, 120)}`)
// 无快照场景:只删本机快照(localStorage 的 tingxian-me-cache:*;Cookie 与 IndexedDB 不动——
// 阶段 5 联网后 /me 恢复与 outbox 补传不受影响)→ 断网刷新必须回登录页,登录尝试诚实报错
const clearedKeys = await evaljs(`(()=>{const keys=[];for(let i=0;i<localStorage.length;i++){const k=localStorage.key(i);if(k&&k.startsWith('tingxian-me-cache'))keys.push(k)}keys.forEach((k)=>localStorage.removeItem(k));return keys})()`)
note(`为验证无快照场景,已删除本机会话快照(localStorage 键: ${(clearedKeys ?? []).join(', ') || '无'});Cookie 与离线队列保留,阶段 5 联网恢复不受影响。`)
await send('Page.navigate', { url: BASE })
check('   无快照时断网刷新仍回登录页(规格 16.15:无快照绝不回退)', await waitText('还没有账号？', 20000), (await bodyText()).replace(/\s+/g, ' ').slice(0, 120))
await fillField('用户名', USER)
await fillField('密码', PASSWORD)
check('26. 断网登录尝试诚实报错(现在连不上服务器)', (await clickSel('form.sd-login-form button.login-submit')) && await waitText('现在连不上服务器', 10000), (await bodyText()).match(/连不上服务器[^\n]*/)?.[0] ?? '无报错')

/* ═══ 阶段 5:恢复网络 ═══ */
console.log('阶段 5:恢复网络,验证正常回归与自动补传')
await send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 })
await send('Page.navigate', { url: BASE })
check('27. 联网刷新后会话经 /me 恢复、首页正常回归', await waitText('开始今日练习'))
check('28. 曲谱仍在首页', await waitText(TITLE))
// outbox 自动补传:main.tsx 注册的 30s 间隔 flush(CDP 断网模拟不触发 online 事件,靠间隔兜底)
const outboxCleared = await waitFor(async () => {
  const entries = await readOutbox()
  return entries !== null && !entries.some((entry) => entry.userId === USER && entry.status === 'pending')
}, 50000, 2000)
check('29. 离线队列 50s 内自动补传清空(恢复联网后自动重放)', outboxCleared, JSON.stringify(await readOutbox()))
// 自动 flush 未接 onSynced(main.tsx 无参注册在先),徽标在下一轮服务端拉取后收敛:刷新一次走真实路径
await send('Page.navigate', { url: BASE })
await waitText('开始今日练习')
check('30. 补传后进入我的页', await clickText('我的') && await waitText('我的账户与设置'))
check('31. 「云端同步状态」收敛为已同步到云端', await waitText('成长记录与曲谱：已同步到云端', 15000), (await bodyText()).match(/成长记录与曲谱：[^\n]*/)?.[0] ?? '无状态行')
note('同步徽标口径:自动补传(main.tsx 每 30s 无参 flush)不携带 onSynced 回调,徽标不随补传立即翻转;待下一次服务端拉取(此处再刷新一次)后收敛「已同步到云端」。')

/* ═══ 阶段 6:全程无 JS 异常 ═══ */
check('32. 全程无 JS 异常/未预期 console.error', jsErrors.length === 0, jsErrors.slice(0, 3).join(' | '))

ws.close()
await cdp.cleanup()
for (const child of children) { try { child.kill('SIGKILL') } catch { /* 已退出 */ } }
console.log(`\n═══ 断网恢复回归:${passes.length} 通过,${failures.length} 失败 ═══`)
if (notes.length) console.log(`说明:\n${notes.map((text) => `  · ${text}`).join('\n')}`)
if (failures.length) { console.error(failures.map((failure) => `  ✗ ${failure}`).join('\n')); process.exit(1) }
process.exit(0)
