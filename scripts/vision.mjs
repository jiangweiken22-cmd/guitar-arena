/**
 * vision.mjs —— 会话内的"读图"能力（走本机 MiniMax Design 网关的视觉端点）
 *
 * 背景：本 runtime 的 ReadMediaFile 工具未挂载（Read 会提示"请用 ReadMediaFile"），
 * 子代理同样没有该工具，导致 UI 评审只能靠 DOM 几何指标，无法真正"看"画面。
 * 2026-10-20 探明：本机网关 http://127.0.0.1:8001/api/edit/analyze-media 是多模态端点，
 *   - 请求：{ file_path: <绝对路径>, question: <中文提问> }（其它字段会被 400 拒绝）
 *   - 响应：{ ok: true, text: "<看图回答>" }
 * 于是用本脚本把它包成 CLI/批量模式，供人工与子代理共用。
 *
 * 用法：
 *   node scripts/vision.mjs <图片路径> "<问题>"
 *   node scripts/vision.mjs <图片路径> "<问题>" --json
 *   node scripts/vision.mjs --batch <目录或glob> --question "<问题>" [--out report.md] [--concurrency 3]
 *   node scripts/vision.mjs --ping                # 只探测端点可用性
 *
 * 注意：
 * - 网关需要 MiniMax Design 应用在运行并已登录（127.0.0.1:8001 在监听）。
 * - 单图 >8MB 会先用 macOS 自带 sips 缩到 1600px 长边再送（写成 /tmp 临时文件，不改原图）。
 * - 端点不可用时会以退出码 2 结束，调用方（人或子代理）必须如实说明"读不到图"，不得编造。
 */
import { execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readdirSync, statSync, writeFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'

const ENDPOINT = process.env.VISION_ENDPOINT || 'http://127.0.0.1:8001/api/edit/analyze-media'
const MAX_BYTES = 8 * 1024 * 1024
const TIMEOUT_MS = Number(process.env.VISION_TIMEOUT_MS || 120000)

const argv = process.argv.slice(2)
const has = (f) => argv.includes(f)
const valOf = (f, dflt = '') => { const i = argv.indexOf(f); return i >= 0 ? argv[i + 1] : dflt }

async function askVision(filePath, question) {
  const abs = path.resolve(filePath)
  if (!existsSync(abs)) throw new Error(`图片不存在: ${abs}`)
  let sendPath = abs
  let tmpDir = null
  if (statSync(abs).size > MAX_BYTES) {
    tmpDir = mkdtempSync(path.join(tmpdir(), 'vision-'))
    sendPath = path.join(tmpDir, 'scaled.jpg')
    // sips 是 macOS 自带，不引入新依赖；-Z 按长边等比缩放
    execFileSync('sips', ['-Z', '1600', '-s', 'format', 'jpeg', abs, '--out', sendPath], { stdio: 'pipe' })
  }
  try {
    const res = await fetch(ENDPOINT, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ file_path: sendPath, question }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    const body = await res.json().catch(() => null)
    if (!res.ok || !body?.text) {
      const detail = body ? JSON.stringify(body).slice(0, 300) : '(无响应体)'
      throw new Error(`视觉端点返回 ${res.status}: ${detail}`)
    }
    return String(body.text)
  } finally {
    if (tmpDir) rmSync(tmpDir, { recursive: true, force: true })
  }
}

async function ping() {
  try {
    const res = await fetch(ENDPOINT.replace('/edit/analyze-media', '/models'), { signal: AbortSignal.timeout(4000) })
    console.log(res.ok ? '视觉端点可用(网关在线)' : `网关在线但 /models 返回 ${res.status}`)
    return 0
  } catch (e) {
    console.error('视觉端点不可用：', e.message)
    console.error('排查：① MiniMax Design 应用是否在运行并已登录 ② 端口 127.0.0.1:8001 是否监听')
    return 2
  }
}

function collectImages(target) {
  const out = []
  const walk = (p) => {
    const st = statSync(p)
    if (st.isDirectory()) { for (const n of readdirSync(p)) walk(path.join(p, n)); return }
    if (/\.(png|jpe?g|webp)$/i.test(p)) out.push(p)
  }
  if (existsSync(target)) walk(target)
  else {
    // 退化：把 target 当通配符目录 + 关键字处理
    const dir = path.dirname(target), key = path.basename(target).replace(/\*/g, '')
    if (existsSync(dir)) for (const n of readdirSync(dir)) if (n.includes(key) && /\.(png|jpe?g|webp)$/i.test(n)) out.push(path.join(dir, n))
  }
  return out.sort()
}

async function runPool(items, limit, worker) {
  const results = new Array(items.length)
  let cursor = 0
  const runners = Array.from({ length: Math.max(1, limit) }, async () => {
    while (cursor < items.length) {
      const i = cursor++
      try { results[i] = { item: items[i], ok: true, text: await worker(items[i]) } }
      catch (e) { results[i] = { item: items[i], ok: false, text: e.message } }
    }
  })
  await Promise.all(runners)
  return results
}

const main = async () => {
  if (has('--ping')) process.exit(await ping())

  const batchTarget = valOf('--batch')
  if (batchTarget) {
    const question = valOf('--question', '请客观描述这张界面截图：布局、留白、对齐、配色与任何视觉缺陷。')
    const files = collectImages(batchTarget)
    if (!files.length) { console.error('没有匹配到图片:', batchTarget); process.exit(1) }
    const concurrency = Number(valOf('--concurrency', '3'))
    console.log(`批量看图：${files.length} 张，并发 ${concurrency}`)
    const results = await runPool(files, concurrency, (f) => askVision(f, question))
    const okCount = results.filter((r) => r.ok).length
    const outFile = valOf('--out')
    const md = [
      `# 视觉评审报告（${new Date().toISOString()}）`,
      '',
      `- 图片数：${files.length}（成功 ${okCount}，失败 ${files.length - okCount}）`,
      `- 提问：${question}`,
      '',
      ...results.map((r) => `## ${path.basename(r.item)}\n\n${r.ok ? r.text.trim() : `> 失败：${r.text}`}\n`),
    ].join('\n')
    if (outFile) { writeFileSync(outFile, md); console.log('报告已写入', outFile) }
    else console.log(md)
    process.exit(okCount === files.length ? 0 : okCount ? 0 : 2)
  }

  const [file, ...rest] = argv.filter((a) => a !== '--json')
  const question = rest.join(' ').trim()
  if (!file || !question) {
    console.error('用法：node scripts/vision.mjs <图片路径> "<问题>" [--json]')
    console.error('     node scripts/vision.mjs --batch <目录> --question "<问题>" [--out report.md]')
    console.error('     node scripts/vision.mjs --ping')
    process.exit(1)
  }
  try {
    const text = await askVision(file, question)
    console.log(has('--json') ? JSON.stringify({ ok: true, file, question, text }, null, 1) : text)
  } catch (e) {
    console.error(has('--json') ? JSON.stringify({ ok: false, file, error: e.message }) : `读图失败：${e.message}`)
    process.exit(2)
  }
}

main()
