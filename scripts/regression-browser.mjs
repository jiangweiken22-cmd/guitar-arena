#!/usr/bin/env node
/**
 * 练吉他真实 UI 主流程 E2E(docs/audit-fix-plan-v2.txt P15「浏览器测试」)。
 *
 * 与旧版的本质区别:全程真实 UI 驱动(点击/填表/文件上传),不再直接写 IndexedDB 造状态。
 * CDP Runtime.evaluate 只用于「读取断言」(DOM 文本/状态)与页面内 fetch;
 * 文件上传走 CDP DOM.setFileInputFiles(与 Puppeteer uploadFile 同机制,触发真实 change 事件)。
 *
 * 主流程(计划 P15 清单):
 *   注册 → 登录 → 引导(四步) → 上传曲谱 A → 上传曲谱 B → 切换曲谱 → 计时 → 切换另一曲谱再计时
 *   → 完成打卡 → 获得宝箱 → 手动打开宝箱 → 购买道具 → 等待生成 → 装备到展示台
 *   → 触发角色反应 → 查看技能树
 * 附加:双账号隔离(注册第二个账号,互相看不到对方曲谱/宝箱/积分)。
 *
 * 诚实口径(计划红线,不假装成功):
 *   - 「完成今日打卡」按钮要求今日真实练满每日目标(10 分钟起步),E2E 不等真实 10 分钟——
 *     打卡创建用页面内 API 兜底(已标注 [API兜底],不算主证据);打卡结果、宝箱打开、购买等仍走真实 UI。
 *     分钟级达标数学由单元测试覆盖(src/App.p4-timer.test.tsx 等)。
 *   - 素材生成:MiniMax 未配置或上游不可用时服务端任务会 failed——验证「生成中占位 / 失败原因 / 重试」的
 *     诚实状态;供应商可用时允许真实成功路径。客户端素材不依赖本机桥接,上游不在时任务诚实停留
 *     「生成中」,绝不渲染假成功图。
 *
 * 默认使用动态端口、一次性临时 SQLite 库与媒体目录，并剥离 Kimi/MiniMax 配置。
 * 绝不自动复用开发服务。外部环境需同时设置 TINGXIAN_API/TINGXIAN_URL 和
 * TINGXIAN_E2E_ALLOW_EXTERNAL=1；这明确允许该环境的测试写入及可能的 AI 消费。
 *
 * 用法:node scripts/regression-browser.mjs
 * 退出码:0 全部通过;1 任一断言失败。
 */
import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import net from 'node:net'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { deflateSync } from 'node:zlib'
import { launchCdpBrowser } from './regression-cdp.mjs'

const external = Boolean(process.env.TINGXIAN_URL || process.env.TINGXIAN_API)
if (external && (process.env.TINGXIAN_E2E_ALLOW_EXTERNAL !== '1' || !process.env.TINGXIAN_URL || !process.env.TINGXIAN_API)) {
  console.error('拒绝复用外部服务：请同时设置 TINGXIAN_URL、TINGXIAN_API 和 TINGXIAN_E2E_ALLOW_EXTERNAL=1，明确允许测试写入及可能的 AI 消费。')
  process.exit(1)
}
if (external && [process.env.TINGXIAN_URL, process.env.TINGXIAN_API].some((url) => !/^https?:\/\//.test(url))) {
  console.error('外部回归地址必须使用 http:// 或 https://。')
  process.exit(1)
}
const API_PORT = await getFreePort()
const BASE_PORT = await getFreePort()
const API = external ? process.env.TINGXIAN_API.replace(/\/$/, '') : `http://127.0.0.1:${API_PORT}`
const BASE = external ? process.env.TINGXIAN_URL.replace(/\/?$/, '/') : `http://127.0.0.1:${BASE_PORT}/`
const RUN_ID = Date.now().toString(36).slice(-6)
const WORK = mkdtempSync(path.join(tmpdir(), 'tingxian-e2e-'))

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const failures = []
const passes = []
const notes = []
function check(name, condition, detail = '') {
  if (condition) { passes.push(name); console.log(`  ✓ ${name}`) }
  else { failures.push(`${name}${detail ? ` —— ${detail}` : ''}`); console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`) }
}
function note(text) { notes.push(text); console.log(`  · ${text}`) }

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

/* ── 测试夹具:两张内容不同的合法 PNG 谱面照片(条纹配色不同 → scoreKey 指纹不同) ── */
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
const SCORE_FILE_A = path.join(WORK, 'e2e-score-jia.png')
const SCORE_FILE_B = path.join(WORK, 'e2e-score-yi.png')
const SCORE_FILE_C = path.join(WORK, 'e2e-score-bing.png')
writeFileSync(SCORE_FILE_A, makeScorePng([70, 110, 180]))
writeFileSync(SCORE_FILE_B, makeScorePng([190, 90, 60]))
writeFileSync(SCORE_FILE_C, makeScorePng([60, 160, 110]))

const TITLE_A = 'E2E曲目甲'
const TITLE_B = 'E2E曲目乙'
const TITLE_C = 'E2E曲目丙'
const USER_A = `e2e${RUN_ID}a`
const USER_B = `e2e${RUN_ID}b`
const PASSWORD = 'e2e-pass-654321'
/** 上海时区本地日期(与服务端 resolveTimezone 默认口径一致)。 */
const shanghaiDate = (offsetDays = 0) => {
  const date = new Date(Date.now() + offsetDays * 86400000)
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(date)
}
const TODAY = shanghaiDate(0)

/* ── 默认只启动隔离服务，不复用开发 API 或持久数据库 ── */
const children = []
const spawnedEnv = { ...process.env }
for (const key of Object.keys(spawnedEnv)) {
  if (/^(MOONSHOT|KIMI|MINIMAX)_/i.test(key) || key === 'NODE_OPTIONS') delete spawnedEnv[key]
}
// NODE_OPTIONS 也须剥离，避免 --env-file / --import 重新注入真实供应商密钥。
process.on('exit', () => { for (const child of children) { try { child.kill('SIGKILL') } catch { /* 已退出 */ } } })
async function waitReady(label, readyUrl, validate = () => true) {
  for (let i = 0; i < 60; i++) {
    try {
      const res = await fetch(readyUrl, { signal: AbortSignal.timeout(1000) })
      if (res.ok && await validate(res)) { console.log(`${label} 已启动(${readyUrl})`); return }
    } catch { /* 未就绪 */ }
    await sleep(500)
  }
  console.error(`${label} 启动失败: ${readyUrl}`)
  process.exit(1)
}

if (!external && !existsSync('dist/index.html')) { console.error('缺少 dist/ —— 请先运行 npm run build'); process.exit(1) }
if (external) {
  note('已显式启用外部环境：测试会创建账号、练习和奖励记录，且可能触发该环境的 AI 消费。')
  await waitReady('外部 API 服务', `${API}/api/health`)
  await waitReady('外部前端服务', BASE)
} else {
  children.push(spawn(process.execPath, ['server/server.mjs'], {
    env: { ...spawnedEnv, API_HOST: '127.0.0.1', API_PORT: String(API_PORT), TINGXIAN_DB: path.join(WORK, 'e2e.db'), MEDIA_DIR: path.join(WORK, 'media') },
    stdio: 'ignore',
  }))
  await waitReady('隔离 API 服务', `${API}/api/health`)
  children.push(spawn(process.execPath, ['scripts/serve-dist.mjs', '--port', String(BASE_PORT), '--target', API], { env: spawnedEnv, stdio: 'ignore' }))
  await waitReady('serve-dist(隔离反代)', `${BASE}__serve_dist_ping`, async (res) => {
    const body = await res.json().catch(() => null)
    return body?.marker === 'serve-dist' && body?.target === API
  })
}

/* ── headless Chrome/Edge + CDP ── */
const cdp = await launchCdpBrowser({ env: spawnedEnv })
const chrome = cdp.process
process.on('exit', () => {
  try { chrome.kill('SIGKILL') } catch { /* 已退出 */ }
})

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
    // 过滤:构建工具/图标/网络层(桥接离线时的 ERR_CONNECTION_REFUSED 属预期诚实降级,由生成步骤专门断言)
    if (!/favicon|vite|hmr|DevTools|net::|ERR_|Failed to load resource/i.test(text)) jsErrors.push(`console.error: ${text.slice(0, 200)}`)
  }
}
const send = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
await new Promise((resolve) => { ws.onopen = resolve })
await send('Runtime.enable')
await send('Page.enable')
await send('DOM.enable')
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
const waitGone = (marker, timeout = 15000) => waitFor(async () => !(await bodyText()).includes(marker), timeout)
/** 点击文本完全匹配的第一个按钮/链接。 */
const clickText = (text) => evaljs(`(()=>{const el=[...document.querySelectorAll('button,a')].find((b)=>!b.disabled&&b.textContent.trim()===${JSON.stringify(text)});if(el){el.click();return true}return false})()`)
/** 点击文本包含片段的第一个按钮/链接(脆弱点兜底:无 data-testid 时的稳健文本匹配)。 */
const clickTextPart = (part) => evaljs(`(()=>{const el=[...document.querySelectorAll('button,a')].find((b)=>!b.disabled&&b.textContent.includes(${JSON.stringify(part)}));if(el){el.click();return true}return false})()`)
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
/** 在指定 radiogroup 内点击精确文本按钮(设置页目标/次数分组用)。 */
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
/** 页面内 API 调用(带会话 Cookie)。仅用于标注过的兜底/断言,不用于造主流程状态。 */
const apiInPage = (method, apiPath, body, idempotencyKey) => evaljs(`(async()=>{
  const headers={}
  if(${body ? 'true' : 'false'})headers['content-type']='application/json'
  if(${JSON.stringify(idempotencyKey ?? '')})headers['idempotency-key']=${JSON.stringify(idempotencyKey ?? '')}
  let res
  try{res=await fetch('/api/v1${apiPath}',{method:${JSON.stringify(method)},credentials:'same-origin',headers,${body ? `body:JSON.stringify(${JSON.stringify(body)}),` : ''}})}catch(error){return{status:0,error:String(error)}}
  let payload=null;try{payload=await res.json()}catch{}
  return{status:res.status,payload}
})()`)
/** 设置曲谱标题(导入页「曲目名称」输入框无 aria-label,按 class 定位——脆弱点,见报告)。 */
const setScoreTitle = (title) => evaljs(`(()=>{
  const el=document.querySelector('.photo-score-title input')
  if(!el) return false
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value').set.call(el,${JSON.stringify(title)})
  el.dispatchEvent(new Event('input',{bubbles:true}))
  return true
})()`)
const currentPieceTitle = () => evaljs(`document.querySelector('.practice-piece-title')?.textContent?.trim() ?? ''`)
const libraryTitles = () => evaljs(`[...document.querySelectorAll('.practice-library-main b')].map((b)=>b.textContent.trim())`)
/** 商城卡片操作:按道具名找卡片(高保真重排后 .shp-card 结构),返回卡片状态文本或点击其按钮。 */
const shopCardStatus = (itemName) => evaljs(`(()=>{
  const card=[...document.querySelectorAll('.shp-card')].find((c)=>c.querySelector('h3')?.textContent.trim()===${JSON.stringify(itemName)})
  if(!card) return null
  return card.querySelector('.shp-status')?.textContent?.trim() ?? card.querySelector('.shp-card-hint')?.textContent?.trim() ?? ''
})()`)
const clickShopCardButton = (itemName) => evaljs(`(()=>{
  const card=[...document.querySelectorAll('.shp-card')].find((c)=>c.querySelector('h3')?.textContent.trim()===${JSON.stringify(itemName)})
  const btn=card?.querySelector('button.shp-buy,button.shp-equip')
  if(!card||!btn||btn.disabled) return null
  const label=(btn.getAttribute('aria-label')||btn.textContent).trim()
  btn.click()
  return label
})()`)

/* ── Node 侧管理员 API(生成任务失败/重试的确定性断言;标注 [API断言]) ── */
async function nodeApi(method, apiPath, { cookie, body, key } = {}) {
  const headers = {}
  if (cookie) headers.cookie = cookie
  if (body !== undefined) headers['content-type'] = 'application/json'
  if (method !== 'GET') headers['idempotency-key'] = key ?? crypto.randomUUID()
  const res = await fetch(`${API}${apiPath}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) })
  let payload = null
  try { payload = await res.json() } catch { /* 空响应 */ }
  return { status: res.status, payload, setCookie: res.headers.get('set-cookie') ?? '' }
}

/* ── 可复用流程片段 ── */
async function uiRegister(username, nickname) {
  await waitFor(async () => (await evaljs(`Boolean(document.querySelector('input[aria-label="用户名"]'))`)) === true)
  check(`注册页：切换到注册模式(${username})`, await clickText('注册新账号'))
  await waitFor(async () => (await evaljs(`Boolean(document.querySelector('input[aria-label="注册用户名"]'))`)) === true)
  await fillField('注册用户名', username)
  await fillField('昵称', nickname)
  await fillField('注册密码', PASSWORD)
  check('   密码强度提示出现', await waitText('密码强度'), (await bodyText()).match(/密码强度[：:]?./)?.[0] ?? '无')
  check('   勾选服务条款', await clickByAria('同意服务条款'))
  check('   提交注册', await clickText('提交注册'))
}

async function uiOnboarding(childName) {
  // 第一步:认识你
  check('引导第一步渲染(认识你)', await waitText('你叫什么名字？'))
  await fillField('姓名或昵称', childName)
  check('   选择年龄段', await clickInRadioGroup('年龄段', '7–9 岁'))
  check('   选择练琴阶段', await clickInRadioGroup('当前练琴阶段', '刚开始'))
  check('   选择每日目标 20 分钟', await clickInRadioGroup('每日练习目标', '20 分钟'))
  check('   进入第二步', await clickText('下一步'))
  // 第二步:选择世界(默认主题,直接下一步)
  check('引导第二步渲染(选择世界)', await waitText('选择一个属于你的音乐世界'))
  check('   进入第三步', await clickText('下一步'))
  // 第三步:创建角色(主角名预填,选性格,三个伙伴填名)
  check('引导第三步渲染(创建角色)', await waitText('主角性格'))
  check('   选择主角性格', await clickInRadioGroup('主角性格', '好奇'))
  await fillField('伙伴1的名字', '团团')
  await fillField('伙伴2的名字', '圆圆')
  await fillField('伙伴3的名字', '满满')
  check('   生成我的角色', await clickText('确认提示词并生成'))
  // 第四步:确认我的世界
  check('引导第四步渲染(确认我的世界)', await waitText('确认我的世界'))
  check('   完成引导进入应用', await clickText('进入我的世界'))
}

async function uiUploadScore(filePath, title) {
  await waitFor(async () => (await evaljs(`Boolean(document.querySelector('input[aria-label="上传曲谱照片或 PDF"]'))`)) === true)
  check(`上传曲谱照片(${title},真实文件上传)`, await uploadScoreFile(filePath))
  check('   照片已就绪(确认曲名与技巧)', await waitText('照片已就绪'))
  check('   填写曲目名称', await setScoreTitle(title))
  check('   保存曲谱，去练习', await clickText('保存曲谱，去练习'))
}

async function uiLogout() {
  check('进入设置页(准备退出)', await clickText('我的'))
  await waitText('我的账户与设置')
  check('退出登录', await clickText('退出登录'))
  await waitFor(async () => (await evaljs(`Boolean(document.querySelector('input[aria-label="用户名"]'))`)) === true)
}

async function uiLogin(username) {
  await waitFor(async () => (await evaljs(`Boolean(document.querySelector('input[aria-label="用户名"]'))`)) === true)
  await fillField('用户名', username)
  await fillField('密码', PASSWORD)
  /* 新登录页有「登录」页签与「登录」提交按钮同名:必须点 submit,clickText 会先命中页签 */
  check(`提交登录(${username})`, await evaljs(`(()=>{const el=document.querySelector('button.login-submit[type="submit"]');if(el&&!el.disabled){el.click();return true}return false})()`))
  // 该账号在本机已有数据时,二次登录会弹「本机数据同步到云端?」一次性询问;选「暂不」继续
  const prompted = await waitFor(async () => (await bodyText()).includes('把本机练习数据同步到云端'), 6000, 500)
  if (prompted) {
    note('检测到本机数据迁移询问弹窗(二次登录预期行为),选择「暂不,下次再问」继续。')
    check('   关闭迁移询问(暂不,下次再问)', await clickText('暂不，下次再问'))
  }
}

/** 当前全部按钮快照(失败诊断用)。 */
const dumpButtons = () => evaljs(`[...document.querySelectorAll('button')].map((b)=>b.textContent.trim().slice(0,12)+(b.disabled?'(disabled)':'')).join('|').slice(0,300)`)

/** 练习页计一轮真实短计时:开始 → 暂停 → 继续 → 结束并保存。 */
async function uiTimerRound(label) {
  check(`${label}：开始计时`, await clickText('开始计时'), await dumpButtons())
  await sleep(1200)
  check('   计时进行中(按钮变「暂停」)', (await bodyText()).includes('暂停'), await dumpButtons())
  await sleep(2200)
  check('   暂停计时', await clickText('暂停'), await dumpButtons())
  await sleep(600)
  check('   暂停后可继续', await clickText('继续'), await dumpButtons())
  await sleep(2200)
  check('   结束并保存', await clickText('结束并保存'), await dumpButtons())
  const saved = await waitFor(async () => (await evaljs(`(()=>{const btns=[...document.querySelectorAll('button')].map((b)=>b.textContent.trim());return btns.includes('开始计时')})()`)) === true, 15000)
  check('   会话已保存(计时器复位为「开始计时」)', saved, await dumpButtons())
}

/* ═══ 阶段 0:账号 A 注册 + 引导 ═══ */
console.log('阶段 0:注册 + 四步引导(账号 A)')
await send('Page.navigate', { url: BASE })
await uiRegister(USER_A, '小甲')
await uiOnboarding('小甲')
check('引导完成后进入曲谱门槛页', await waitText('先上传一张你正在练的曲谱照片'))

/* ═══ 阶段 1:上传曲谱 A ═══ */
console.log('阶段 1:上传曲谱 A')
await uiUploadScore(SCORE_FILE_A, TITLE_A)
check('曲谱 A 保存后进入首页', await waitText('开始今日练习'))
check('首页当前曲目为 A', await waitText(TITLE_A))

/* ═══ 阶段 2:上传曲谱 B 并切换 ═══ */
console.log('阶段 2:上传曲谱 B + 切换曲谱')
check('进入练习页', await clickText('练习'))
await waitText('看着谱，练起来')
check('打开上传曲谱页', await clickTextPart('上传新曲谱'))
await waitText('拍下你的曲谱')
await uiUploadScore(SCORE_FILE_B, TITLE_B)
check('曲谱 B 成为当前曲目', await waitFor(async () => (await currentPieceTitle()) === TITLE_B))
await waitFor(async () => {
  const titles = await libraryTitles()
  return titles.includes(TITLE_A) && titles.includes(TITLE_B)
})
const libraryAfterB = await libraryTitles()
check('曲谱库保留 A(未被 B 覆盖)', libraryAfterB.includes(TITLE_A), `库内: ${libraryAfterB.join('/') || '空'}`)
// 切回 A
await evaljs(`(()=>{const chip=[...document.querySelectorAll('.practice-library-main')].find((b)=>b.querySelector('b')?.textContent.trim()===${JSON.stringify(TITLE_A)});if(chip){chip.click();return true}return false})()`)
check('切换曲谱回 A', await waitFor(async () => (await currentPieceTitle()) === TITLE_A))
check('切换提示出现', await waitText('已切换到'))

/* ═══ 阶段 3:计时(A 一轮 → 切 B 再一轮) ═══ */
console.log('阶段 3:真实计时(短会话,验证流程接线)')
await uiTimerRound('曲谱 A 第一轮')
await evaljs(`(()=>{const chip=[...document.querySelectorAll('.practice-library-main')].find((b)=>b.querySelector('b')?.textContent.trim()===${JSON.stringify(TITLE_B)});if(chip){chip.click();return true}return false})()`)
check('切换到曲谱 B', await waitFor(async () => (await currentPieceTitle()) === TITLE_B))
await uiTimerRound('曲谱 B 第二轮')
const sessions = await apiInPage('GET', '/practice-sessions')
const sessionSeconds = (sessions.payload?.sessions ?? []).reduce((sum, row) => sum + (row.seconds ?? 0), 0)
check('两轮短会话已落服务端([API断言] GET /practice-sessions ≥2 条且秒数>0)',
  sessions.status === 200 && (sessions.payload?.sessions ?? []).length >= 2 && sessionSeconds > 0,
  `status=${sessions.status} 条数=${sessions.payload?.sessions?.length ?? '?'} 总秒数=${sessionSeconds}`)
// 切回 A,让当前曲目与后续技能页口径一致
await evaljs(`(()=>{const chip=[...document.querySelectorAll('.practice-library-main')].find((b)=>b.querySelector('b')?.textContent.trim()===${JSON.stringify(TITLE_A)});if(chip){chip.click();return true}return false})()`)
await waitFor(async () => (await currentPieceTitle()) === TITLE_A)

/* ═══ 阶段 4:设置页把每日目标改为 10 分钟(真实 UI) ═══ */
console.log('阶段 4:设置页修改每日目标(真实 UI)')
check('进入设置页', await clickText('我的'))
await waitText('我的账户与设置')
check('每日目标改为 10 分钟', await clickInRadioGroup('每次练习分钟数', '10 分钟'))
check('保存目标', await clickText('保存目标'))
check('目标已更新提示(写入服务端学员档案)', await waitText('目标已更新'), (await bodyText()).match(/目标已更新[^。\n]*/)?.[0] ?? '无提示')
const profileCheck = await apiInPage('GET', '/me')
check('[API断言] 服务端每日目标已是 10 分钟', profileCheck.payload?.user?.learnerProfile?.dailyGoalMinutes === 10, JSON.stringify(profileCheck.payload?.user?.learnerProfile ?? null))

/* ═══ 阶段 5:打卡(API 兜底创建,UI 验证结果) ═══ */
console.log('阶段 5:完成打卡')
note('[API兜底]「完成今日打卡」按钮要求真实练满 10 分钟;E2E 不等真实时长,打卡创建走页面内 POST /checkins(幂等键与客户端一致),结果仍由真实 UI 验证。分钟级数学由单元测试覆盖。')
const checkins = []
for (const offset of [-2, -1, 0]) {
  const date = shanghaiDate(offset)
  // 幂等键带 RUN_ID，避免显式选择外部测试环境时与既有测试记录碰撞。
  const result = await apiInPage('POST', '/checkins', { date, source: 'timer', minutes: 10 }, `checkin:${RUN_ID}:${date}`)
  checkins.push(`${date}:${result.status}`)
}
check('[API兜底] 三日打卡创建成功(今天 + 两天历史,凑够购买积分)', checkins.every((entry) => entry.endsWith(':201')), checkins.join(' '))
await send('Page.navigate', { url: BASE })
check('刷新后首页显示「今日已打卡」(服务端权威合并进 UI)', await waitText('今日已打卡'))
/* P12:首页不再重复堆叠积分胶囊；积分的可见展示位是奖励/商城页。
   这里使用服务端权威响应断言到账，后续奖励页再做真实 UI 展示断言。 */
const pointsProgress = await apiInPage('GET', '/progress')
const pointsValue = Number(pointsProgress.payload?.points ?? NaN)
check('积分到账(≥70:三日打卡 60 + 3 天里程碑 10)', pointsProgress.status === 200 && pointsValue >= 70, `服务端积分=${Number.isFinite(pointsValue) ? pointsValue : '未读到'}`)

/* ═══ 阶段 6:每日宝箱 v2(已解锁 → 开启 → 跳过动画 → 收下奖励) ═══ */
console.log('阶段 6:获得宝箱 + 手动打开(v2 状态机)')
check('首页出现「今日宝箱已解锁」入口', await waitText('今日宝箱已解锁'))
check('点击宝箱入口卡', await clickTextPart('今日宝箱已解锁'))
check('宝箱弹窗出现(每日宝箱)', await waitText('每日宝箱'))
check('点击「开启宝箱」', (await waitText('开启宝箱', 8000)) && await clickText('开启宝箱'))
check('摇晃中可「跳过动画」', (await waitText('跳过动画', 5000)) && await clickText('跳过动画'))
check('奖励已揭晓(出现「收下奖励」)', await waitText('收下奖励'))
const rewardList = await evaljs(`(()=>{const ul=document.querySelector('ul[aria-label="宝箱奖励清单"]');return ul ? { items: ul.querySelectorAll('li').length, text: ul.innerText.replace(/\\n/g, ' ').slice(0, 80) } : null})()`)
check('奖励清单非空(积分/道具/卡牌/彩蛋至少一项)', rewardList !== null && rewardList.items >= 1, rewardList ? rewardList.text : '未找到清单')
check('收下奖励(claim 入账)', await clickText('收下奖励'))
check('入账完成(奖励已收好)', await waitText('奖励已收好！'))
check('收下啦关闭抽屉', await clickText('收下啦'))
check('首页回「今日宝箱已领取」', await waitText('今日宝箱已领取'))

/* ═══ 阶段 7:商城购买 + 生成中/失败/重试 + 装备 + 角色反应 ═══ */
console.log('阶段 7:购买道具 + 等待生成 + 装备展示台 + 角色反应')
check('进入奖励页', await clickText('奖励'))
// 奖励页视觉标题已按高保真原型改为「奖励与探险」；旧文案只保留在 aria-label 兼容口径，
// 回归应断言用户实际看到的标题，避免旧标题等待静默失效。
await waitText('奖励与探险')
check('进入积分商城', await clickTextPart('积分商城'))
await waitText('全部道具')
const buyLabel = await clickShopCardButton('星光皮肤')
check('购买「星光皮肤」(60 积分)', buyLabel === '60 积分', buyLabel ? `按钮:「${buyLabel}」` : '卡片或按钮不可用')
check('购买成功提示(收入装扮盒)', await waitText('已收入你的装扮盒'))
check('购买后展示台不叠台词', !(await evaljs(`Boolean(document.querySelector('.sd-stage-reaction-line'))`)))
// 素材任务诚实状态为生成中占位或失败原因；本地隔离回归不配置供应商。
// 2026-10-03 §一:官方素材(星光贴纸等)直登拥有,不再走生成任务——「✓ 已拥有」同样是诚实终态。
let cardStatus = null
await waitFor(async () => {
  cardStatus = await shopCardStatus('星光皮肤')
  return typeof cardStatus === 'string' && (cardStatus.includes('已拥有') || cardStatus.includes('生成中') || cardStatus.includes('生成失败'))
}, 15000, 1000)
check('素材诚实状态:卡片显示「已拥有/生成中/生成失败」(绝不假装成功)', cardStatus !== null && (cardStatus.includes('已拥有') || cardStatus.includes('生成中') || cardStatus.includes('生成失败')), `卡片状态=${cardStatus ?? '未读到'}`)
if (cardStatus?.includes('已拥有')) note('官方素材直登:购买即「✓ 已拥有」,不建占位生成任务(§一 皮肤体系);皮肤专属素材在装备后走皮肤管线。')
if (cardStatus?.includes('生成中')) note('客户端素材停留「生成中」:MiniMax 上游暂不可达时任务保持 queued,UI 显示占位而非假图(诚实降级)。')
// 服务端素材任务：验证失败原因与重试；官方素材直登时购买不建任务，允许未出现。
const adminLogin = await nodeApi('POST', '/api/v1/auth/login', { body: { username: 'admin', password: 'admin' } })
const adminCookie = (adminLogin.setCookie.match(/^([^;]+)/) ?? [])[1] ?? ''
if (adminLogin.status !== 200 || !adminCookie) {
  check('[API断言] 管理员登录(读取素材任务)', false, `status=${adminLogin.status}`)
} else {
  check('[API断言] 管理员登录(读取素材任务)', true)
  let task = null
  const findTask = async () => {
    const list = await nodeApi('GET', '/api/v1/admin/assets/tasks', { cookie: adminCookie })
    const mine = (list.payload?.tasks ?? []).filter((row) => row.username === USER_A && row.kind === 'equipment' && row.variant === 'sticker-sun')
    return mine[0] ?? null
  }
  task = await findTask()
  if (!task) {
    note('[API断言] 购买未建素材任务:官方素材直登(§一),无 equipment/sticker-sun 任务属预期。')
    check('[API断言] 官方素材直登不建占位任务(§一)', true)
  } else {
  await waitFor(async () => {
    task = await findTask()
    return task && (task.status === 'failed' || task.status === 'succeeded')
    /* FIFO 单 worker(每 5s 一波、波内串行):购买任务排在引导初始生成计划(约 18 个任务)
       与宝箱 v2 的 5 个状态素材之后;真实 MiniMax 调用需等待上游,队首全部消化完才会轮到
       购买任务,故终态等待放宽到 600s(终态即返回,通常远早于此)。 */
  }, 600000, 2000)
  check('[API断言] 服务端素材任务到达终态(购买已入队,Worker 已消费)', Boolean(task && (task.status === 'failed' || task.status === 'succeeded')), task ? `status=${task.status} errorCode=${task.errorCode ?? '-'}` : '任务未出现/未终态')
  if (task?.status === 'failed') {
    check('[API断言] 失败任务带原因(errorCode/errorMessage,不伪装成功)', Boolean(task.errorCode), `${task.errorCode}: ${String(task.errorMessage ?? '').slice(0, 60)}`)
    const retry = await nodeApi('POST', `/api/v1/admin/assets/tasks/${task.id}/retry`, { cookie: adminCookie })
    check('[API断言] 重试失败任务(重新排队)', retry.status === 200 && retry.payload?.task?.status === 'pending', `status=${retry.status}`)
    let retried = null
    await waitFor(async () => {
      retried = await findTask()
      return retried && retried.status !== 'pending' && retried.status !== 'queued' && retried.status !== 'running'
    }, 240000, 2000)
    check('[API断言] 重试后 Worker 重新消费并到达终态', Boolean(retried && (retried.status === 'failed' || retried.status === 'succeeded')), retried ? `status=${retried.status} errorCode=${retried.errorCode ?? '-'} retryCount=${retried.retryCount}` : '未再到达终态')
    note(`MiniMax 素材任务失败属预期降级(${task.errorCode ?? '上游不可用'}),重试后再次失败仍保留诚实原因;供应商可用时应走 succeeded。`)
  } else if (task?.status === 'succeeded') {
    note('MiniMax 素材任务真实生成成功(succeeded),失败/重试分支不适用。')
    check('素材真实生成成功(succeeded)', true)
  }
  }
}
// 装备到展示台(§一:贴纸=皮肤,走外观槽,提示「已换上…」;装备后皮肤素材走皮肤管线)
const equipLabel = await clickShopCardButton('星光皮肤')
check('装备「星光皮肤」到展示台', equipLabel === '装备', equipLabel ? `按钮:「${equipLabel}」` : '卡片按钮不可用')
check('装备成功提示', await waitFor(async () => /已换上|已装备到/.test(await evaljs(`document.body.innerText ?? ''`)), 10000, 300).then((ok) => ok, () => false))
check('装备后展示台不叠台词', !(await evaljs(`Boolean(document.querySelector('.sd-stage-reaction-line'))`)))
/* 外观皮肤的服务端权威回拉可能在装备请求后立即刷新卡片：
   - 已确认当前角色/版本的皮肤显示「装备中」；
   - 生成素材或角色快照仍在回拉时，卡片暂显示「✓ 已拥有」，但展示台已诚实回退 approved 主角。
   两者都是真实终态/过渡态，不应把「已拥有」误报成回归失败。 */
const equippedCardStatus = await waitFor(async () => {
  const status = (await shopCardStatus('星光皮肤')) ?? ''
  return status.includes('装备中') || status.includes('已拥有')
}, 10000)
check('卡片状态保持真实(装备中/已拥有)', equippedCardStatus)
const stageSlot = await evaljs(`(()=>{
  const pending=document.querySelector('.sd-stage-slot-pending')
  if(pending) return pending.textContent.trim()
  /* §一:皮肤不走展示台槽位——主角节点(带 data-character-id)在,皮肤未就绪时保留 approved 基础形象 */
  const protagonist=document.querySelector('.sd-avatar-stage [data-character-id]')
  if(protagonist) return 'SKIN:'+protagonist.getAttribute('data-character-id')
  const img=document.querySelector('.sd-avatar-stage .sd-stage-slot')
  return img ? 'IMG:'+(img.currentSrc||img.src).slice(0,80) : null
})()`)
check('展示台主角层诚实渲染(皮肤 approved 回退/生成占位/真实皮肤图)', typeof stageSlot === 'string' && stageSlot.length > 0, `槽位=${stageSlot ?? '空'}`)
if (typeof stageSlot === 'string' && stageSlot.startsWith('SKIN:')) note(`展示台主角节点在线(data-character-id=${stageSlot.slice(5)}):皮肤素材未就绪时显示 approved 基础形象(§1C 诚实回退)。`)
if (typeof stageSlot === 'string' && stageSlot.startsWith('素材生成')) note(`展示台占位文案:「${stageSlot}」(素材未就绪时的诚实占位,不用商城缩略图冒充)。`)

/* ═══ 阶段 8:查看技能树 ═══ */
console.log('阶段 8:查看技能树')
check('进入技能页', await clickText('技能'))
check('技能页渲染(我的在练技能)', await waitText('我的在练技能'))
check('本曲待练技巧来自上传的曲谱 A', await waitText(TITLE_A))
check('打开吉他技能树', await clickTextPart('吉他技能树'))
check('技能树全页渲染', await waitText('教学路线与合成路径'))
/* 技能树默认先显示六分支总览；进入某一分支后才挂载 skill-chart-node。两种都是
   真正的技能树内容，不能用旧版「必须展开六张大图」的选择器误报空树。 */
const skillNodes = await evaljs(`document.querySelectorAll('.sd-skill-node, .skill-chart-node, .sk-branch-card').length`)
check('技能树节点渲染(>0)', skillNodes > 0, `节点数=${skillNodes}`)

/* ═══ 阶段 9:双账号隔离(账号 B 注册,互不可见) ═══ */
console.log('阶段 9:账号隔离(注册账号 B)')
await uiLogout()
check('退出后回到登录页', await waitText('让音乐陪伴每一个喜欢的你'))
await uiRegister(USER_B, '小乙')
await uiOnboarding('小乙')
check('账号 B 进入曲谱门槛页', await waitText('先上传一张你正在练的曲谱照片'))
await uiUploadScore(SCORE_FILE_C, TITLE_C)
check('账号 B 进入首页', await waitText('开始今日练习'))
check('账号 B 首页看不到 A 的曲目', !(await bodyText()).includes(TITLE_A) && !(await bodyText()).includes(TITLE_B))
check('进入 B 的练习页', await clickText('练习'))
await waitText('看着谱，练起来')
const libraryB = await libraryTitles()
check('B 的曲谱库为空(A 的曲谱不可见)', !libraryB.includes(TITLE_A) && !libraryB.includes(TITLE_B), `库内: ${libraryB.join('/') || '空'}`)
check('B 的当前曲目是自己的 C', (await currentPieceTitle()) === TITLE_C)
const scoresB = await apiInPage('GET', '/scores')
const titlesB = (scoresB.payload?.scores ?? []).map((row) => row.title)
check('[API断言] 服务端 B 的曲谱只有 C,无 A/B', scoresB.status === 200 && titlesB.includes(TITLE_C) && !titlesB.includes(TITLE_A) && !titlesB.includes(TITLE_B), JSON.stringify(titlesB))
const chestB = await apiInPage('GET', '/chests/daily')
check('[API断言] B 无宝箱资格(未打卡,A 的宝箱不串号)', chestB.status === 200 && chestB.payload?.pending === null, JSON.stringify(chestB.payload))
const progressB = await apiInPage('GET', '/progress')
check('[API断言] B 的积分为 0(A 的积分不串号)', progressB.status === 200 && progressB.payload?.points === 0, `points=${progressB.payload?.points}`)

/* ═══ 阶段 10:登录回 A,确认数据仍在且互不污染 ═══ */
console.log('阶段 10:登录回 A 复核')
await uiLogout()
await uiLogin(USER_A)
const reloginLanded = await waitFor(async () => /(?:开始|继续)今日练习/.test(await bodyText()))
const reloginPageText = await bodyText()
check('A 交互式重登录未误入引导页', !reloginPageText.includes('你叫什么名字？'), `当前页面: ${reloginPageText.replace(/\s+/g, ' ').slice(0, 160)}`)
check('A 交互式重新登录后直接回到首页(有曲谱不再进门槛)', reloginLanded, reloginLanded ? '' : `当前页面: ${reloginPageText.replace(/\s+/g, ' ').slice(0, 160)}`)
check('进入 A 的练习页', await clickText('练习'))
await waitText('看着谱，练起来')
let libraryA2 = await libraryTitles()
const libraryRestored = await waitFor(async () => { libraryA2 = await libraryTitles(); return libraryA2.includes(TITLE_A) && libraryA2.includes(TITLE_B) }, 20000)
check('A 的曲谱库仍有 A 与 B,且无 C', libraryRestored && !libraryA2.includes(TITLE_C), `库内: ${libraryA2.join('/') || '空'}`)
check('A 的打卡状态仍在(今日已打卡)', await waitText('今日已打卡'))
const scoresA = await apiInPage('GET', '/scores')
const titlesA = (scoresA.payload?.scores ?? []).map((row) => row.title)
check('[API断言] 服务端 A 的曲谱有 A/B,无 C', scoresA.status === 200 && titlesA.includes(TITLE_A) && titlesA.includes(TITLE_B) && !titlesA.includes(TITLE_C), JSON.stringify(titlesA))

/* ═══ 阶段 11:全程无 JS 异常 ═══ */
check('全程无 JS 异常/未预期 console.error', jsErrors.length === 0, jsErrors.slice(0, 3).join(' | '))

ws.close()
await cdp.cleanup()
for (const child of children) { try { child.kill('SIGKILL') } catch { /* 已退出 */ } }
console.log(`\n═══ 真实 UI 主流程 E2E:${passes.length} 通过,${failures.length} 失败 ═══`)
if (notes.length) console.log(`说明:\n${notes.map((text) => `  · ${text}`).join('\n')}`)
if (failures.length) { console.error(failures.map((failure) => `  ✗ ${failure}`).join('\n')); process.exit(1) }
process.exit(0)
