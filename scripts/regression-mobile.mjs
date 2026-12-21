#!/usr/bin/env node
/**
 * 练吉他移动端四尺寸页面回归(真实 Chrome CDP,生产构建 dist/)。
 *
 * 视口:320×568/390×844/430×932(phone)、768×1024/834×1194/1112×834(Pad)、
 * 1440×900(desktop) 与 844×390(紧凑横屏)。
 * Pad 使用图标侧栏；844×390 属于紧凑横屏,继续使用底部标签栏。
 *
 * 流程:
 *   阶段 0:登录页四视口巡检(未登录态,先单独巡检);
 *   阶段 1:390×844 下真实 UI 装状态:注册 → 四步引导 → 真实文件上传曲谱(CDP DOM.setFileInputFiles)
 *          → 设置页每日目标改 10 分钟 → [API兜底] 创建今日打卡(与 regression-browser 同口径:
 *          打卡创建走页面内 POST /checkins 并明确标注,结果仍由真实 UI 验证);
 *   阶段 2:四视口逐页巡检——首页(含伙伴入口)/练习/曲谱上传/海报/技能/奖励/商店/设置/日历
 *          (底部标签栏主 Tab 全覆盖;子页面按父级 Tab 往返;导航助手也兼容桌面侧栏)。
 *   阶段 2b:管理后台四视口巡检——独立管理员 admin/admin 经 /admin 登录,
 *          概览/账号/视频点评/系统状态/审计五页直接 URL 进入逐视口巡检;
 *          首个视口做真实「管理列表筛选与详情」交互:账号搜索筛选、
 *          登录会话详情弹窗开闭、审计日志按动作筛选。
 *
 * 每页 check:
 *   ① 无横向溢出:document.scrollingElement.scrollWidth ≤ innerWidth + 1;
 *   ② 根容器渲染非空:#root 有实质内容且出现该页标志文本;
 *   ③ 主交互元素 ≥44×44 占比 ≥95%:统计 button/[role=button]/input/select/textarea 中可见、
 *      在视口内、非 disabled 的元素;豁免——纯文本链接样式(.text-button/.ghost-link)、
 *      被 <label> 整行包裹的原生 checkbox/radio(真实点击面是整行 label);
 *      全局导航壳(.nav 顶栏/.tab-bar 底部标签)不计入每页占比,改为每视口专项审计一次
 *      (同一全局元素不在 9 个页面重复计失败);
 *   ④ 高频弹窗:练习页「更换曲谱」选择器(每个视口)+ 首页「每日宝箱」(仅首个视口,奖励一次性),
 *      断言弹窗卡片不超出视口且关闭/收下按钮 ≥44×44。
 *
 * 未覆盖:视频点评页(需真实视频文件与解码,超出布局巡检范围)、老师端学员视图、
 * 技能树全页/加点合成/统计等二级子页(主 Tab 与一级子页已覆盖;管理后台五页由阶段 2b 覆盖)。
 *
 * 基建(与 scripts/regression-offline.mjs 同套):动态空闲端口;API 用一次性临时 SQLite 库与
 * media 目录(/tmp),剥离 Kimi/MiniMax 配置与 NODE_OPTIONS;静态侧 scripts/serve-dist.mjs(dist 静态 + 反代
 * /api、/media);headless Chrome CDP。Chrome profile 用 /tmp 下 PID 独立目录,退出时按 PID
 * kill 并回收目录——绝不 pkill 用户的 Chrome。
 *
 * 前置:已运行 npm run build(需要 dist/index.html);缺失则提示并退出 1。
 * 用法:node scripts/regression-mobile.mjs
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
const WORK = mkdtempSync(path.join(tmpdir(), 'tingxian-mobile-'))

const VIEWPORTS = [
  { name: '320×568', width: 320, height: 568 },
  { name: '390×844', width: 390, height: 844 },
  { name: '430×932', width: 430, height: 932 },
  { name: '768×1024(Pad portrait)', width: 768, height: 1024 },
  { name: '834×1194(Pad portrait)', width: 834, height: 1194 },
  { name: '1112×834(Pad landscape)', width: 1112, height: 834 },
  { name: '1440×900(desktop)', width: 1440, height: 900 },
  { name: '844×390(横屏)', width: 844, height: 390 },
]
const TOUCH_MIN = 44
const TOUCH_RATIO_MIN = 0.95

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const failures = []
const passes = []
const notes = []
const vpStats = { passes: 0, failures: 0 } // 每个视口小结计数,随视口重置
let vpTag = '[安装]'
function check(name, condition, detail = '') {
  if (condition) { passes.push(name); vpStats.passes++; console.log(`  ✓ ${name}`) }
  else { failures.push(`${name}${detail ? ` —— ${detail}` : ''}`); vpStats.failures++; console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`) }
}
function note(text) { notes.push(text); console.log(`  · ${text}`) }

/** 运行时取空闲端口:避免复用到口径不符的驻留进程。 */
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
  ihdr[8] = 8
  ihdr[9] = 2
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
const SCORE_FILE = path.join(WORK, 'mobile-score.png')
writeFileSync(SCORE_FILE, makeScorePng([70, 110, 180]))

const TITLE = '移动端巡检曲'
const USER = `mob${RUN_ID}`
const PASSWORD = 'e2e-pass-654321'
/** 上海时区本地日期(与服务端 resolveTimezone 默认口径一致)。 */
const shanghaiDate = (offsetDays = 0) => {
  const date = new Date(Date.now() + offsetDays * 86400000)
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(date)
}
const TODAY = shanghaiDate(0)

if (!existsSync('dist/index.html')) {
  console.error('缺少 dist/ 构建产物 —— 请先运行 npm run build')
  process.exit(1)
}
/* ── 起服务:API(临时库/媒体目录,剥离供应商配置)+ serve-dist,登记回收 ── */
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
  env: { ...spawnedEnv, API_HOST: '127.0.0.1', API_PORT: String(API_PORT), TINGXIAN_DB: path.join(WORK, 'mobile.db'), MEDIA_DIR: path.join(WORK, 'media') },
  stdio: 'ignore',
}))
await waitReady('API 服务', `${API}/api/health`)

children.push(spawn(process.execPath, ['scripts/serve-dist.mjs', '--port', String(DIST_PORT), '--target', API], { env: spawnedEnv, stdio: 'ignore' }))
await waitReady('serve-dist(静态+反代)', `${BASE}__serve_dist_ping`, async (res) => {
  const body = await res.json().catch(() => null)
  return body?.marker === 'serve-dist' && body?.target === API
})

/* ── headless Chrome + CDP(profile 按 PID 独立,退出回收;不动用户自己的 Chrome) ── */
const cdp = await launchCdpBrowser({ env: spawnedEnv, timeoutMs: 30_000 })
const chrome = cdp.process
let cleanedUp = false
function cleanup() {
  if (cleanedUp) return
  cleanedUp = true
  void cdp.cleanup()
  for (const child of children) { try { child.kill('SIGKILL') } catch { /* 已退出 */ } }
}
process.on('exit', cleanup)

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
    // 过滤:图标/构建工具/网络层(媒体 404 与连接拒绝属资源层,不属 JS 异常)
    if (!/favicon|vite|hmr|DevTools|net::|ERR_|Failed to load resource/i.test(text)) jsErrors.push(`console.error: ${text.slice(0, 200)}`)
  }
}
const send = (method, params = {}) => new Promise((resolve) => { const id = ++seq; pending.set(id, resolve); ws.send(JSON.stringify({ id, method, params })) })
await new Promise((resolve) => { ws.onopen = resolve })
await send('Runtime.enable')
await send('Page.enable')
await send('DOM.enable')

/** 在页面里执行 JS 并取回值。 */
async function evaljs(expression) {
  const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
  if (result.result?.exceptionDetails) throw new Error(`页面脚本错误: ${result.result.exceptionDetails.text} ${result.result.exceptionDetails.exception?.description ?? ''}`)
  return result.result?.result?.value
}
const bodyText = async () => (await evaljs('document.body ? document.body.innerText : ""')) ?? ''
const waitFor = async (fn, timeout = 15000, step = 500) => {
  const start = Date.now()
  while (Date.now() - start < timeout) { if (await fn()) return true; await sleep(step) }
  return false
}
const waitText = (marker, timeout = 12000) => waitFor(async () => (await bodyText()).includes(marker), timeout)
const waitGone = (marker, timeout = 8000) => waitFor(async () => !(await bodyText()).includes(marker), timeout)
/** 点击文本完全匹配的第一个按钮/链接。 */
const clickText = (text) => evaljs(`(()=>{const el=[...document.querySelectorAll('button,a')].find((b)=>!b.disabled&&b.textContent.trim()===${JSON.stringify(text)});if(el){el.click();return true}return false})()`)
/** 点击文本包含片段的第一个按钮/链接。 */
const clickTextPart = (part) => evaljs(`(()=>{const el=[...document.querySelectorAll('button,a')].find((b)=>!b.disabled&&b.textContent.includes(${JSON.stringify(part)}));if(el){el.click();return true}return false})()`)
/** 曲谱库真实上传入口:排除手机隐藏按钮,滚入视口并由 CDP 发出真实指针点击。 */
async function clickLibraryUpload() {
  /* 已知抖动(台账 2026-10-19):练习页刷新曲谱库时按钮可能在 scrollIntoView 与派发点击之间
     位移,导致命中空白、页面不跳转。改为最多 3 轮「重新取点 + 点击 + 等文案」,命中即返回。 */
  for (let attempt = 0; attempt < 3; attempt++) {
    if (attempt > 0) note(`[retry] 曲谱上传入口第 ${attempt + 1} 次尝试`)
    let point = null
    const ready = await waitFor(async () => {
      point = await evaljs(`(async()=>{
        const el=[...document.querySelectorAll('.practice-library .practice-library-upload')].find((b)=>{
          const r=b.getBoundingClientRect(),c=getComputedStyle(b)
          return !b.disabled&&c.display!=='none'&&c.visibility!=='hidden'&&r.width>0&&r.height>0
        })
        if(!el)return null
        el.scrollIntoView({block:'center',behavior:'instant'})
        await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame)
        const r=el.getBoundingClientRect(),x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y)
        return hit&&el.contains(hit)?{x,y}:null
      })()`)
      return point !== null
    }, 8000, 100)
    if (!ready) continue
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, x: point.x, y: point.y })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, x: point.x, y: point.y })
    if (await waitText('拍下你的曲谱', 8000)) return true
  }
  return false
}
/** 底部标签/桌面侧栏:点首个可见的对应按钮。 */
const clickTab = (label) => evaljs(`(()=>{
  const cands=[...document.querySelectorAll('.tab-bar button[aria-label=${JSON.stringify(label)}],.nav-links button[aria-label=${JSON.stringify(label)}]')]
  const el=cands.find((b)=>{const r=b.getBoundingClientRect();return r.width>0&&r.height>0}) ?? cands[0]
  if(el){el.click();return true}
  return false
})()`)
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
/** 在指定 radiogroup 内点击精确文本按钮(引导/设置分组用)。 */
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

/* ── 每页三项断言:① 无横向溢出 ② 根容器渲染非空 ③ 主交互元素 ≥44×44 占比 ≥95% ── */
async function waitForTouchRectsStable() {
  return evaljs(`(async()=>{
    const snapshot=()=>[...document.querySelectorAll('button,[role="button"],input,select,textarea')].filter(el=>{
      if(el.disabled||el.classList.contains('text-button')||el.classList.contains('ghost-link'))return false
      if((el.type==='checkbox'||el.type==='radio')&&el.closest('label'))return false
      if(el.closest('.nav')||el.closest('.tab-bar'))return false
      const c=getComputedStyle(el),r=el.getBoundingClientRect()
      return c.display!=='none'&&c.visibility!=='hidden'&&r.width>=1&&r.height>=1&&r.bottom>=0&&r.right>=0&&r.top<=innerHeight&&r.left<=innerWidth
    }).map(el=>{
      const r=el.getBoundingClientRect()
      return [el.tagName,el.className,el.getAttribute('aria-label'),el.textContent,r.x,r.y,r.width,r.height]
    })
    const deadline=performance.now()+2000
    let previous=JSON.stringify(snapshot())
    while(performance.now()<deadline){
      await new Promise(resolve=>setTimeout(resolve,100))
      const current=JSON.stringify(snapshot())
      if(current===previous)return true
      previous=current
    }
    return false
  })()`)
}

async function inspectPage(pageName, marker) {
  const overflow = await evaljs(`(()=>{const el=document.scrollingElement||document.documentElement;return {sw:el.scrollWidth,iw:window.innerWidth,ok:el.scrollWidth<=window.innerWidth+1}})()`)
  check(`${vpTag} ${pageName}:无横向溢出(scrollWidth ≤ innerWidth+1)`, overflow?.ok === true, overflow ? `scrollWidth=${overflow.sw} innerWidth=${overflow.iw}` : '读取失败')
  const markerOk = await waitText(marker, 12000)
  const rootOk = await evaljs(`(()=>{const r=document.getElementById('root');return Boolean(r&&r.textContent.trim().length>20)})()`)
  check(`${vpTag} ${pageName}:根容器渲染非空(标志文本「${marker.length > 10 ? `${marker.slice(0, 10)}…` : marker}」)`, rootOk && markerOk, markerOk ? '' : `页面文本: ${(await bodyText()).replace(/\s+/g, ' ').slice(0, 100)}`)
  check(`${vpTag} ${pageName}:视口内触控元素布局稳定`, await waitForTouchRectsStable(), '2 秒内未获得连续两次完全相同的 DOMRect')
  const audit = await evaljs(`(()=>{
    const vw=window.innerWidth, vh=window.innerHeight
    const exempt=(el)=>{
      if(el.classList.contains('text-button')||el.classList.contains('ghost-link')) return true // 纯文本链接
      if((el.type==='checkbox'||el.type==='radio')&&el.closest('label')) return true // 点击面是整行 label
      return false
    }
    const els=[...document.querySelectorAll('button,[role="button"],input,select,textarea')].filter((el)=>{
      if(el.disabled) return false
      if(exempt(el)) return false
      if(el.closest('.nav')||el.closest('.tab-bar')) return false // 全局导航壳:每视口专项审计一次,不逐页重复计
      const cs=getComputedStyle(el)
      if(cs.display==='none'||cs.visibility==='hidden') return false
      const r=el.getBoundingClientRect()
      if(r.width<1||r.height<1) return false
      if(r.bottom<0||r.right<0||r.top>vh||r.left>vw) return false // 屏外不计
      return true
    })
    const bad=[]
    for(const el of els){
      const r=el.getBoundingClientRect()
      if(r.width<${TOUCH_MIN}||r.height<${TOUCH_MIN}){
        const t=(el.getAttribute('aria-label')||el.textContent||'').trim().replace(/\\s+/g,' ').slice(0,12)
        bad.push(\`\${t||el.tagName}:\${Math.round(r.width)}×\${Math.round(r.height)}\`)
      }
    }
    return { total:els.length, badCount:bad.length, bad:bad.slice(0,6), ratio:els.length?(els.length-bad.length)/els.length:1 }
  })()`)
  const pct = audit ? Math.round(audit.ratio * 100) : 0
  check(`${vpTag} ${pageName}:主交互元素 ≥44×44 占比 ${pct}%(${audit ? audit.total - audit.badCount : '?'}/${audit?.total ?? '?'},阈值≥${TOUCH_RATIO_MIN * 100}%)`,
    audit !== null && audit.ratio >= TOUCH_RATIO_MIN,
    audit && audit.badCount ? `不达标: ${audit.bad.join('、')}` : '')
}

/* ── 全局导航壳触控专项(每视口一次):顶栏 .nav 与底部标签 .tab-bar 中可见按钮 ≥44×44 ── */
async function globalChromeNavCheck() {
  const audit = await evaljs(`(()=>{
    const bars=[...document.querySelectorAll('.nav,.tab-bar')].filter((el)=>{const r=el.getBoundingClientRect();return r.width>0&&r.height>0})
    const els=bars.flatMap((bar)=>[...bar.querySelectorAll('button')]).filter((el)=>{
      const r=el.getBoundingClientRect()
      return r.width>=1&&r.height>=1
    })
    const bad=[]
    for(const el of els){
      const r=el.getBoundingClientRect()
      if(r.width<${TOUCH_MIN}||r.height<${TOUCH_MIN}){
        const t=(el.getAttribute('aria-label')||el.textContent||'').trim().replace(/\\s+/g,' ').slice(0,12)
        bad.push(\`\${t||el.tagName}:\${Math.round(r.width)}×\${Math.round(r.height)}\`)
      }
    }
    return { total:els.length, badCount:bad.length, bad:bad.slice(0,6), ratio:els.length?(els.length-bad.length)/els.length:1 }
  })()`)
  const pct = audit ? Math.round(audit.ratio * 100) : 0
  check(`${vpTag} 全局导航(顶栏/底部标签)触控 ≥44×44 占比 ${pct}%(${audit ? audit.total - audit.badCount : '?'}/${audit?.total ?? '?'})`,
    audit !== null && audit.total > 0 && audit.ratio >= TOUCH_RATIO_MIN,
    audit && audit.badCount ? `不达标: ${audit.bad.join('、')}` : '')

  const navigation = await evaljs(`(()=>{
    const visible=(selector)=>{const el=document.querySelector(selector);if(!el)return false;const r=el.getBoundingClientRect();return r.width>0&&r.height>0}
    return { tabBar:visible('.tab-bar'), sideNav:visible('.nav-links') }
  })()`)
  const compactLandscape = (await evaljs('window.innerWidth < 1280 && window.innerHeight <= 500')) === true
  if (compactLandscape) {
    check(`${vpTag} 紧凑横屏使用底部导航`, navigation?.tabBar === true && navigation?.sideNav === false,
      navigation ? `tabBar=${navigation.tabBar}, sideNav=${navigation.sideNav}` : '读取导航状态失败')
  }
}

/* 紧凑横屏的 document 本身固定为三行 App 壳，长页面由中间的 .app-main
   承载滚动。仅查 document.scrollHeight 会把正确布局误判为裁切；这里真实
   滚到底部，确认奖励页末尾内容可达，再恢复原位置供后续导航使用。 */
async function compactLandscapeRewardScrollCheck() {
  const compactLandscape = (await evaljs('window.innerWidth < 1280 && window.innerHeight <= 500')) === true
  if (!compactLandscape) return

  // Growth loads the final PersonalBestPanel from IndexedDB after the title.
  // Sampling max before it mounts scrolls to a stale endpoint (184px short).
  const finalPanelReady = await waitFor(async () => (await evaljs(`Boolean(document.querySelector('.view-growth .p13-bests-panel'))`)) === true, 8000)
  const before = await evaljs(`(()=>{
    const scroller=document.querySelector('.app-main')
    if(!scroller)return null
    const max=Math.max(0,scroller.scrollHeight-scroller.clientHeight)
    const initial=scroller.scrollTop
    scroller.scrollTop=max
    return {initial,max,scrollHeight:scroller.scrollHeight,clientHeight:scroller.clientHeight}
  })()`)
  await sleep(80)
  const after = await evaljs(`(()=>{
    const scroller=document.querySelector('.app-main')
    if(!scroller)return null
    const shell=scroller.getBoundingClientRect()
    const target=document.querySelector('.view-growth > .medal-wall')
      ?? document.querySelector('.view-growth .egg-dex')
      ?? document.querySelector('.view-growth.page')?.lastElementChild
    const rect=target?.getBoundingClientRect()
    const reached=Math.abs(scroller.scrollTop-Math.max(0,scroller.scrollHeight-scroller.clientHeight))<=2
    const targetReachable=Boolean(rect&&rect.bottom<=shell.bottom+2&&rect.bottom>shell.top)
    const result={scrollTop:scroller.scrollTop,max:Math.max(0,scroller.scrollHeight-scroller.clientHeight),scrollHeight:scroller.scrollHeight,clientHeight:scroller.clientHeight,reached,targetReachable,target:target?.className??'',targetBottom:rect?.bottom,shellTop:shell.top,shellBottom:shell.bottom}
    scroller.scrollTop=${before?.initial ?? 0}
    return result
  })()`)
  check(`${vpTag} 奖励:紧凑横屏主内容可滚至底部`,
    Boolean(finalPanelReady && before && before.max > 0 && after?.reached && after?.targetReachable),
    before && after
      ? `finalPanelReady=${finalPanelReady}, before=${JSON.stringify(before)}, after=${JSON.stringify(after)}`
      : '未找到 .app-main 滚动容器')
}

/* ── 弹窗断言:卡片不超出视口 + 关闭/收下按钮 ≥44×44 ── */
const fitJs = (selector) => `(()=>{
  const el=document.querySelector(${JSON.stringify(selector)})
  if(!el) return null
  const r=el.getBoundingClientRect()
  return { l:Math.round(r.left), t:Math.round(r.top), rr:Math.round(r.right), b:Math.round(r.bottom), iw:window.innerWidth, ih:window.innerHeight,
    ok:r.left>=-1&&r.top>=-1&&r.right<=window.innerWidth+1&&r.bottom<=window.innerHeight+1 }
})()`
const fitDetail = (fit) => fit ? `卡片(${fit.l},${fit.t})→(${fit.rr},${fit.b}) 视口 ${fit.iw}×${fit.ih}` : '读取失败'

async function scorePickerModalCheck() {
  // 曲谱库异步装载(本地 IndexedDB + 服务端对齐):静态标题先于库渲染,先等入口出现
  const entryReady = await waitFor(async () => (await evaljs(`[...document.querySelectorAll('button')].some((b)=>!b.disabled&&b.textContent.trim()==='更换曲谱')`)) === true, 8000)
  check(`${vpTag} 弹窗:打开「更换曲谱」选择器`, entryReady && (await clickText('更换曲谱')), entryReady ? '' : '8s 内未出现「更换曲谱」入口(曲谱库未渲染)')
  const open = await waitFor(async () => (await evaljs(`Boolean(document.querySelector('.score-picker-card'))`)) === true, 8000)
  check(`${vpTag} 弹窗:曲谱选择器已渲染`, open)
  if (!open) return
  const fit = await evaljs(fitJs('.score-picker-card'))
  check(`${vpTag} 弹窗:曲谱选择器不超出视口`, fit?.ok === true, fitDetail(fit))
  const closeSize = await evaljs(`(()=>{const el=document.querySelector('[aria-label="关闭曲谱选择器"]');if(!el)return null;const r=el.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height)}})()`)
  check(`${vpTag} 弹窗:关闭按钮 ≥44×44`, closeSize !== null && closeSize.w >= TOUCH_MIN && closeSize.h >= TOUCH_MIN, closeSize ? `${closeSize.w}×${closeSize.h}` : '未找到关闭按钮')
  check(`${vpTag} 弹窗:关闭曲谱选择器(恢复原页面)`, (await clickByAria('关闭曲谱选择器')) && await waitFor(async () => (await evaljs(`!document.querySelector('.score-picker-card')`)) === true, 5000))
}

async function chestModalCheck() {
  // 宝箱 v2(计划 §9):入口卡「今日宝箱已解锁」→ 抽屉 → 开启宝箱 → 跳过动画 → 收下奖励(claim 不可跳过)
  const entry = await waitText('今日宝箱已解锁', 8000)
  check(`${vpTag} 弹窗:首页出现待打开宝箱入口`, entry)
  if (!entry) return
  check(`${vpTag} 弹窗:点击宝箱入口卡`, await clickTextPart('今日宝箱已解锁'))
  const open = await waitText('每日宝箱', 8000)
  check(`${vpTag} 弹窗:宝箱弹窗已渲染(每日宝箱)`, open)
  if (!open) return
  const fit = await evaljs(fitJs('.chest-sheet'))
  check(`${vpTag} 弹窗:宝箱弹窗不超出视口`, fit?.ok === true, fitDetail(fit))
  check(`${vpTag} 弹窗:点击「开启宝箱」`, (await waitText('开启宝箱', 8000)) && await clickText('开启宝箱'))
  check(`${vpTag} 弹窗:摇晃中可「跳过动画」`, (await waitText('跳过动画', 5000)) && await clickText('跳过动画'))
  const revealed = await waitText('收下奖励', 8000)
  check(`${vpTag} 弹窗:奖励已揭晓(出现「收下奖励」)`, revealed)
  if (!revealed) return
  const btn = await evaljs(`(()=>{const el=[...document.querySelectorAll('button')].find((b)=>b.textContent.trim()==='收下奖励');if(!el)return null;const r=el.getBoundingClientRect();return {w:Math.round(r.width),h:Math.round(r.height)}})()`)
  check(`${vpTag} 弹窗:「收下奖励」按钮 ≥44×44`, btn !== null && btn.w >= TOUCH_MIN && btn.h >= TOUCH_MIN, btn ? `${btn.w}×${btn.h}` : '未找到按钮')
  check(`${vpTag} 弹窗:收下奖励(claim 入账)`, (await clickText('收下奖励')) && await waitText('奖励已收好！', 8000))
  check(`${vpTag} 弹窗:收下啦关闭抽屉,首页回「今日宝箱已领取」`, (await clickText('收下啦')) && await waitText('今日宝箱已领取', 8000))
}

/* ── 可复用流程片段(与 regression-offline.mjs 同口径) ── */
async function uiRegister(username, nickname) {
  await waitFor(async () => (await evaljs(`Boolean(document.querySelector('input[aria-label="用户名"]'))`)) === true)
  check('安装:登录页就绪,切换到注册模式', await clickText('注册新账号'))
  await waitFor(async () => (await evaljs(`Boolean(document.querySelector('input[aria-label="注册用户名"]'))`)) === true)
  await fillField('注册用户名', username)
  await fillField('昵称', nickname)
  await fillField('注册密码', PASSWORD)
  check('   勾选服务条款', await clickByAria('同意服务条款'))
  check('安装:提交注册(服务端建会话)', await clickText('提交注册'))
}

async function uiOnboarding(childName) {
  check('安装:引导第一步渲染(认识你)', await waitText('你叫什么名字？'))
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
  check('安装:完成引导进入应用', await clickText('进入我的世界'))
}

async function uiUploadScore(filePath, title) {
  check('   引导后落在曲谱门槛页', await waitText('先上传一张你正在练的曲谱照片'))
  await waitFor(async () => (await evaljs(`Boolean(document.querySelector('input[aria-label="上传曲谱照片或 PDF"]'))`)) === true)
  check('安装:上传曲谱照片(真实文件上传)', await uploadScoreFile(filePath))
  check('   照片已就绪(确认曲名与技巧)', await waitText('照片已就绪'))
  check('   填写曲目名称', await setScoreTitle(title))
  check('   保存曲谱，去练习', await clickText('保存曲谱，去练习'))
}

/* ═══ 阶段 0:登录页四视口巡检(未登录态,先单独巡检) ═══ */
console.log('阶段 0:登录页四视口巡检')
for (const viewport of VIEWPORTS) {
  vpTag = `[${viewport.name}]`
  vpStats.passes = 0; vpStats.failures = 0
  console.log(`\n── 视口 ${viewport.name} ──`)
  await send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: true })
  await send('Page.navigate', { url: BASE })
  await sleep(400)
  await inspectPage('登录页', '让音乐陪伴每一个喜欢的你')
  console.log(`── 视口 ${viewport.name} 小结:${vpStats.passes} 通过,${vpStats.failures} 失败 ──`)
}

/* ═══ 阶段 1:装状态(390×844,全真实 UI;打卡为标注过的 API 兜底) ═══ */
console.log('\n阶段 1:注册 + 引导 + 上传曲谱 + 打卡(装巡检状态)')
vpTag = '[安装]'
vpStats.passes = 0; vpStats.failures = 0
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
await send('Page.navigate', { url: BASE })
await uiRegister(USER, '小巡')
await uiOnboarding('小巡')
await uiUploadScore(SCORE_FILE, TITLE)
check('安装:曲谱保存后进入首页', await waitText('开始今日练习'))
check('安装:首页可见刚上传的曲谱', await waitText(TITLE))
check('安装:进入设置页', (await clickTab('我的')) && await waitText('我的账户与设置'))
check('安装:每日目标改为 10 分钟', await clickInRadioGroup('每次练习分钟数', '10 分钟'))
check('安装:保存目标', await clickText('保存目标'))
check('安装:目标已更新提示', await waitText('目标已更新'), (await bodyText()).match(/目标已更新[^。\n]*/)?.[0] ?? '无提示')
note('[API兜底]「完成今日打卡」要求真实练满每日目标;本回归不等真实时长,打卡创建走页面内 POST /checkins(幂等键与客户端一致),首页状态与宝箱仍由真实 UI 验证。')
const checkin = await apiInPage('POST', '/checkins', { date: TODAY, source: 'timer', minutes: 10 }, `checkin:${TODAY}`)
check('安装:[API兜底] 今日打卡创建成功', checkin.status === 201, `status=${checkin.status}`)
await send('Page.navigate', { url: BASE })
check('安装:刷新后首页显示「今日已打卡」', await waitText('今日已打卡'))
console.log(`── 安装小结:${vpStats.passes} 通过,${vpStats.failures} 失败 ──`)

/* ═══ 阶段 2:四视口逐页巡检 ═══ */
console.log('\n阶段 2:四视口逐页巡检')
/* 诊断:页面内导航/点击追踪(排查巡检中意外跳转到 /admin 的来源) */
await evaljs(`(()=>{
  window.__navTrace=[]
  const rec=(kind,info)=>{try{window.__navTrace.push({kind,info:String(info).slice(0,120),href:location.href,stack:(new Error()).stack?.split('\\n').slice(2,6).join('|')})}catch{}}
  const op=history.pushState.bind(history), oq=history.replaceState.bind(history)
  history.pushState=function(s,t,u){rec('pushState',u);return op(s,t,u)}
  history.replaceState=function(s,t,u){rec('replaceState',u);return oq(s,t,u)}
  document.addEventListener('click',(e)=>{const el=e.target&&e.target.closest?e.target.closest('button,a'):null;if(el)rec('click',(el.getAttribute('href')||el.textContent||'').trim().replace(/\\s+/g,' '))},true)
  window.addEventListener('beforeunload',()=>rec('beforeunload',location.href))
  return true
})()`)
let chestChecked = false // 每日宝箱奖励一次性:只在首个视口做弹窗断言
for (const viewport of VIEWPORTS) {
  vpTag = `[${viewport.name}]`
  vpStats.passes = 0; vpStats.failures = 0
  console.log(`\n── 视口 ${viewport.name} ──`)
  await send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: true })
  await sleep(500) // 等布局重排稳定
  await globalChromeNavCheck() // 全局导航壳(顶栏/底部标签)每视口专项审计一次

  // 首页(首个视口顺带做宝箱弹窗断言)
  check(`${vpTag} 导航:进入首页`, await clickTab('首页'))
  await inspectPage('首页', '开始今日练习')
  if (!chestChecked) { await chestModalCheck(); chestChecked = true }
  else note('每日宝箱已在首个视口开过(奖励一次性),本视口不再重复弹窗断言。')

  // 练习 + 曲谱选择器弹窗
  check(`${vpTag} 导航:进入练习页`, await clickTab('练习'))
  await inspectPage('练习', '看着谱，练起来')
  await scorePickerModalCheck()

  // 伙伴互动并入首页：验证入口真实存在并能打开好友页，再回到练习。
  check(`${vpTag} 首页:伙伴入口并入首页且无独立标签`,
    (await clickTab('首页')) && await waitText('开始今日练习', 8000) &&
    await evaljs(`(()=>{
      const entry=[...document.querySelectorAll('button')].find((b)=>{
        const r=b.getBoundingClientRect(); return b.textContent.includes('伙伴互动')&&r.width>0&&r.height>0
      })
      const nav=[...document.querySelectorAll('.tab-bar button,.nav-links button')].some((b)=>b.textContent.includes('伙伴'))
      if(entry) entry.click()
      return Boolean(entry)&&!nav
    })()`) && await waitText('练习伙伴', 8000))
  check(`${vpTag} 导航:伙伴区巡检后返回练习`, await clickTab('练习') && await waitText('看着谱，练起来', 8000))

  // 曲谱上传(练习子页,巡检后回练习)
  check(`${vpTag} 导航:进入曲谱上传页`, await clickLibraryUpload())
  await inspectPage('曲谱上传', '拍下你的曲谱')
  check(`${vpTag} 导航:曲谱上传返回练习页`, (await clickTab('练习')) && await waitText('看着谱，练起来', 8000))

  // 海报(练习子页,巡检后回练习)
  check(`${vpTag} 导航:进入海报页`, await clickTextPart('海报分享'))
  await inspectPage('海报', '海报双卡工作区')
  check(`${vpTag} 导航:海报返回练习页`, (await clickTab('练习')) && await waitText('看着谱，练起来', 8000))

  // 技能
  check(`${vpTag} 导航:进入技能页`, await clickTab('技能'))
  await inspectPage('技能', '我的在练技能')

  // 奖励 + 积分商城(奖励子页,巡检后回奖励)
  check(`${vpTag} 导航:进入奖励页`, await clickTab('奖励'))
  await inspectPage('奖励', '奖励与探险')
  await compactLandscapeRewardScrollCheck()
  check(`${vpTag} 导航:进入积分商城`, await clickTextPart('积分商城'))
  await sleep(600)
  const shopFailBefore = vpStats.failures
  await inspectPage('商店', '积分商城与装扮')
  if (vpStats.failures > shopFailBefore) note(`[trace] ${JSON.stringify((await evaljs('window.__navTrace||[]')).slice(-10)).slice(0, 900)}`)
  check(`${vpTag} 导航:商城返回奖励页`, (await clickTab('奖励')) && await waitText('奖励与探险', 8000))

  // 设置
  check(`${vpTag} 导航:进入我的`, await clickTab('我的'))
  await inspectPage('设置', '我的账户与设置')

  // 日历(首页子页:看练习日历;巡检后回首页,为下一个视口归位)
  check(`${vpTag} 导航:回首页准备进日历`, (await clickTab('首页')) && await waitText('开始今日练习', 8000))
  check(`${vpTag} 导航:进入练习日历`, await clickTextPart('看练习日历'))
  await inspectPage('日历', '每一个练过琴的日子')

  console.log(`── 视口 ${viewport.name} 小结:${vpStats.passes} 通过,${vpStats.failures} 失败 ──`)
}

/* ═══ 阶段 2b:管理后台四视口巡检(独立入口 /admin;含管理列表筛选与详情) ═══ */
console.log('\n阶段 2b:管理后台四视口巡检(独立管理员 admin)')
vpTag = '[管理登录]'
vpStats.passes = 0; vpStats.failures = 0
await send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 1, mobile: true })
await send('Page.navigate', { url: `${BASE}admin` })
// 阶段 1/2 的学员会话仍在:/admin 会显示「没有管理权限」而非登录页,先退出学员再管理登录
const adminGate = await waitFor(async () => { const text = await bodyText(); return text.includes('练吉他 · 管理登录') || text.includes('没有管理权限') }, 12000)
check('[管理登录] 进入 /admin 出现登录页或无权限页', adminGate, (await bodyText()).replace(/\s+/g, ' ').slice(0, 80))
if ((await bodyText()).includes('没有管理权限')) {
  check('[管理登录] 退出当前学员账号', (await clickText('退出当前账号')) && await waitText('练吉他 · 管理登录', 12000))
}
check('[管理登录] 填写管理用户名', await fillField('管理用户名', 'admin'))
check('[管理登录] 填写管理密码', await fillField('管理密码', 'admin'))
check('[管理登录] 提交登录', await clickText('登录后台'))
check('[管理登录] 登录后进入系统概览', await waitText('系统概览与待处理事项'), (await bodyText()).replace(/\s+/g, ' ').slice(0, 100))
console.log(`── 管理登录小结:${vpStats.passes} 通过,${vpStats.failures} 失败 ──`)

const ADMIN_PAGES = [
  { path: 'admin/overview', name: '管理·概览', marker: '系统概览与待处理事项' },
  { path: 'admin/users', name: '管理·账号', marker: '账号管理' },
  { path: 'admin/videos', name: '管理·视频点评', marker: '视频与点评' },
  { path: 'admin/system', name: '管理·系统状态', marker: '系统状态' },
  { path: 'admin/audit', name: '管理·审计', marker: '操作审计' },
]
let adminDetailChecked = false // 筛选与详情交互一次性:只在首个视口做
for (const viewport of VIEWPORTS) {
  vpTag = `[管理 ${viewport.name}]`
  vpStats.passes = 0; vpStats.failures = 0
  console.log(`\n── 管理视口 ${viewport.name} ──`)
  await send('Emulation.setDeviceMetricsOverride', { width: viewport.width, height: viewport.height, deviceScaleFactor: 1, mobile: true })
  await sleep(500) // 等布局重排稳定
  for (const page of ADMIN_PAGES) {
    await send('Page.navigate', { url: `${BASE}${page.path}` })
    await sleep(400)
    await inspectPage(page.name, page.marker)
  }
  if (!adminDetailChecked) {
    // 管理列表筛选与详情(仅首个视口,真实交互)
    await send('Page.navigate', { url: `${BASE}admin/users` })
    await waitText('账号管理')
    check(`${vpTag} 账号列表:搜索筛选 admin`, (await fillField('搜索账号', 'admin')) && await waitText('当前登录'))
    // 次要操作已收进「更多」弹层:先点 admin 行「更多」,再在弹层里点「会话」
    const moreBtn = await evaljs(`(()=>{const rows=[...document.querySelectorAll('table[aria-label="账号列表"] tbody tr')];const row=rows.find((r)=>r.textContent.includes('当前登录'));const btn=row?[...row.querySelectorAll('button')].find((b)=>b.textContent.trim()==='更多'):null;if(btn){btn.click();return true}return false})()`)
    const sessionsBtn = moreBtn && await waitText('更多操作：admin') && await evaljs(`(()=>{const btn=[...document.querySelectorAll('button')].find((b)=>b.textContent.trim()==='会话');if(btn){btn.click();return true}return false})()`)
    check(`${vpTag} 账号详情:打开 admin 登录会话弹窗`, sessionsBtn && await waitText('登录会话:admin'))
    check(`${vpTag} 账号详情:关闭弹窗回列表`, (await clickText('关闭')) && await waitText('账号管理'))
    await send('Page.navigate', { url: `${BASE}admin/audit` })
    await waitText('操作审计')
    check(`${vpTag} 审计日志:填写动作筛选 cleanup`, await fillField('按动作筛选审计日志', 'cleanup'))
    check(`${vpTag} 审计日志:点击筛选`, await clickText('筛选'))
    const auditFiltered = await waitFor(async () => { const text = await bodyText(); return text.includes('（筛选：cleanup）') || text.includes('没有符合筛选条件') }, 8000)
    check(`${vpTag} 审计日志:筛选生效(命中记录或明确空结果提示)`, auditFiltered)
    adminDetailChecked = true
  } else note('管理列表筛选与详情已在首个视口验证,本视口只巡检布局。')
  console.log(`── 管理视口 ${viewport.name} 小结:${vpStats.passes} 通过,${vpStats.failures} 失败 ──`)
}

/* ═══ 阶段 3:全程无 JS 异常 ═══ */
vpTag = '[全程]'
check('全程无 JS 异常/未预期 console.error', jsErrors.length === 0, jsErrors.slice(0, 3).join(' | '))

ws.close()
await cdp.cleanup()
cleanup()
console.log(`\n═══ 移动端四尺寸页面回归:${passes.length} 通过,${failures.length} 失败 ═══`)
if (notes.length) console.log(`说明:\n${notes.map((text) => `  · ${text}`).join('\n')}`)
if (failures.length) { console.error(failures.map((failure) => `  ✗ ${failure}`).join('\n')); process.exit(1) }
process.exit(0)
