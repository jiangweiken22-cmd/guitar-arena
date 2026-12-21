#!/usr/bin/env node
/**
 * 练吉他 · 妙搭发布前产物处理（在 `vite build --base=./` 之后运行）
 *
 * 1. 移除 Vite 从 public/ 复制到 dist/ 的私有角色与退役漫画素材，再压缩公开 PNG
 * 2. JS 包内残留的 "/assets/ 绝对引用改为相对（新版源码已修复，此处兜底）
 * 3. SW 注册与 workbox 动态导入改为完整公网 URL（妙搭 CDN 302 会丢签名导致相对路径 404）
 * 4. manifest.webmanifest 的 start_url / icons 兜底改相对（新版 vite.config.ts 已修复）
 * 5. 生成占位 sw.js（妙搭禁止重定向注册 SW，公网上注册会静默失败但无害）
 *
 * 用法：node scripts/prepare-deploy.mjs
 * 可选环境变量：PUBLIC_BASE（默认当前妙搭应用地址）
 */
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { removePrivateGeneratedAssets } from './private-generated-assets.mjs'
import { removeRetiredComicAssets } from './retired-comic-assets.mjs'

const PUBLIC_BASE = process.env.PUBLIC_BASE ?? 'https://lianjita.com'
const dist = path.resolve('dist')
if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('dist/ 不存在，请先运行: node_modules/.bin/vite build --base=./')
  process.exit(1)
}

// ponytail: Vite copies all public/ files verbatim. Remove Ken's private
// artwork before publishing this raw dist; the server release uses a separate
// allowlist and session-gated route for these files.
removePrivateGeneratedAssets(dist, fs, path)
removeRetiredComicAssets(dist, fs, path)

// 1. 压缩 PNG（哨兵防二次量化降质）
const sentinel = path.join(dist, '.assets-compressed')
if (fs.existsSync(sentinel)) {
  console.log('PNG: 已压缩过，跳过')
} else {
  const py = `
import os
from PIL import Image
src = 'dist/assets/generated'
before = after = 0
for f in sorted(os.listdir(src)):
    if not f.endswith('.png'): continue
    p = os.path.join(src, f)
    s0 = os.path.getsize(p); before += s0
    im = Image.open(p)
    if max(im.size) > 880:
        r = 880 / max(im.size)
        im = im.resize((max(1,int(im.width*r)), max(1,int(im.height*r))), Image.LANCZOS)
    has_alpha = im.mode in ('RGBA','LA') or (im.mode=='P' and 'transparency' in im.info)
    if has_alpha:
        im = im.convert('RGBA').quantize(colors=255, method=Image.FASTOCTREE, dither=Image.FLOYDSTEINBERG)
    else:
        im = im.convert('RGB').quantize(colors=255, method=Image.MEDIANCUT, dither=Image.FLOYDSTEINBERG)
    im.save(p, optimize=True)
    after += os.path.getsize(p)
print(f'PNG: {before/1e6:.1f}MB -> {after/1e6:.1f}MB')
`
  console.log(execFileSync('python3', ['-c', py], { encoding: 'utf8' }).trim())
  fs.writeFileSync(sentinel, new Date().toISOString())
}

// 2-4. JS / manifest 补丁
const assetsDir = path.join(dist, 'assets')
const jsFile = fs.readdirSync(assetsDir).find((x) => /^index-.*\.js$/.test(x))
const jsPath = path.join(assetsDir, jsFile)
let js = fs.readFileSync(jsPath, 'utf8')
let patched = 0
// assets 绝对路径兜底（保留引号形态逐一替换）
for (const [a, b] of [['"/assets/', '"./assets/'], ['`/assets/', '`./assets/'], ["'/assets/", "'./assets/"]]) {
  if (js.includes(a)) { js = js.split(a).join(b); patched++ }
}
const wb = fs.readdirSync(assetsDir).find((x) => /^workbox-window.*\.js$/.test(x))
if (wb) {
  const from = JSON.stringify(`./${wb}`)
  if (js.includes(from)) { js = js.split(from).join(JSON.stringify(`${PUBLIC_BASE}/assets/${wb}`)); patched++ }
}
for (const cand of ['"./sw.js"', '`./sw.js`', "'./sw.js'"]) {
  if (js.includes(cand)) { js = js.split(cand).join(JSON.stringify(`${PUBLIC_BASE}/sw.js`)); patched++ }
}
fs.writeFileSync(jsPath, js)
console.log(`JS patched (${patched} 处) in ${jsFile}`)

const manifestPath = path.join(dist, 'manifest.webmanifest')
let manifest = fs.readFileSync(manifestPath, 'utf8')
manifest = manifest.split('"/pwa-').join('"./pwa-').replace('"start_url":"/"', '"start_url":"./"')
fs.writeFileSync(manifestPath, manifest)

// 5. Minimal SW for hosts that cannot serve the generated Workbox worker.
// Keep the same prompt semantics as vite-plugin-pwa: a replacement waits for
// the current page until the user explicitly accepts the visible update.
// It does not intercept requests or provide offline caching on this host.
fs.writeFileSync(path.join(dist, 'sw.js'), `// 练吉他：妙搭兼容 Service Worker —— 不拦截请求、不做离线缓存。
self.addEventListener('message', (event) => {
  if (event.data?.type === 'SKIP_WAITING') self.skipWaiting()
})
self.addEventListener('activate', (event) => { event.waitUntil(self.clients.claim()) })
`)

// 汇总
let total = 0
const walk = (d) => { for (const f of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, f.name); if (f.isDirectory()) walk(p); else total += fs.statSync(p).size } }
walk(dist)
console.log(`dist total: ${(total / 1e6).toFixed(1)}MB（妙搭打包上限 20MB）`)
console.log('✅ prepare-deploy 完成，可运行: lark-cli apps +html-publish --app-id <YOUR_APP_ID> --path ./dist')
