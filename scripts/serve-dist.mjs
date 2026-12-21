#!/usr/bin/env node
/**
 * 极简「静态托管 + API 反代」服务(regression-offline 专用,替代不带反代的 vite preview)。
 *
 * - 托管 dist/ 静态产物(index.html / sw.js / manifest / assets …),SPA fallback 到 index.html;
 * - /api/* 与 /media/* 反向代理到 API 服务(与 vite.config.ts dev proxy 同口径,另补 /media);
 * - 代理保留多值 Set-Cookie(P1 登录会话 Cookie 依赖)与请求体(Post/Patch JSON);
 * - 健康探针:GET /__serve_dist_ping → 200 JSON(带 marker,供调用方确认端口上是自己)。
 *
 * 用法:node scripts/serve-dist.mjs [--port 4173] [--target http://127.0.0.1:8789] [--dist dist]
 * 环境变量等价物:SERVE_DIST_PORT / SERVE_DIST_TARGET / SERVE_DIST_DIST。
 */
import http from 'node:http'
import { existsSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
function argValue(flag) {
  const index = process.argv.indexOf(flag)
  return index >= 0 ? process.argv[index + 1] : undefined
}
const PORT = Number(argValue('--port') ?? process.env.SERVE_DIST_PORT ?? 4173)
const TARGET = (argValue('--target') ?? process.env.SERVE_DIST_TARGET ?? 'http://127.0.0.1:8789').replace(/\/+$/, '')
const DIST = path.resolve(ROOT, argValue('--dist') ?? process.env.SERVE_DIST_DIST ?? 'dist')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.woff2': 'font/woff2',
  '.pdf': 'application/pdf',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
}

/** 反代透传:逐跳头剔除 + Set-Cookie 多值保留(fetch 会自动解压,故剥掉 content-encoding)。 */
const HOP_BY_HOP = new Set(['connection', 'keep-alive', 'transfer-encoding', 'upgrade', 'host', 'content-length', 'content-encoding'])
/**
 * P6 修复:改用 http.request 并透传原始 Host(与生产 nginx `proxy_set_header Host $host` 同口径)。
 * P4c CSRF 同源校验比对 Origin 与 Host;WHATWG fetch 禁设 host 头,旧实现经 fetch 后
 * Host 变成上游端口,浏览器同源 POST 一律 403 bad-origin(回归脚本注册后全链路掉回登录页)。
 */
async function proxy(req, res) {
  const headers = {}
  for (const [name, value] of Object.entries(req.headers)) {
    if (!HOP_BY_HOP.has(name.toLowerCase()) && value !== undefined) headers[name] = value
  }
  if (req.headers.host) headers.host = req.headers.host
  const target = new URL(TARGET)
  const upstream = http.request({
    hostname: target.hostname,
    port: target.port || 80,
    path: req.url,
    method: req.method,
    headers,
  }, (upstreamRes) => {
    res.writeHead(upstreamRes.statusCode ?? 502, upstreamRes.headers)
    upstreamRes.pipe(res)
  })
  upstream.on('error', (error) => {
    if (res.headersSent) {
      res.destroy(error)
      return
    }
    res.writeHead(502, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ error: `上游不可达: ${TARGET} (${error instanceof Error ? error.message : String(error)})` }))
  })
  req.pipe(upstream)
}

/** 静态托管:路径穿越防护;目录/未命中 GET 回退 index.html(SPA)。 */
function serveStatic(req, res, pathname) {
  const relative = decodeURIComponent(pathname).replace(/^\/+/, '') || 'index.html'
  const filePath = path.normalize(path.join(DIST, relative))
  if (!filePath.startsWith(DIST + path.sep) && filePath !== DIST) {
    res.writeHead(403, { 'content-type': 'text/plain; charset=utf-8' })
    res.end('Forbidden')
    return
  }
  let target = filePath
  if (existsSync(target) && statSync(target).isDirectory()) target = path.join(target, 'index.html')
  if (!existsSync(target) || !statSync(target).isFile()) {
    if (req.method === 'GET') {
      target = path.join(DIST, 'index.html') // SPA fallback(与 SW navigateFallback 同语义)
    } else {
      res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' })
      res.end('Not Found')
      return
    }
  }
  const ext = path.extname(target).toLowerCase()
  const headers = { 'content-type': MIME[ext] ?? 'application/octet-stream' }
  // sw.js / index.html 不加启发式缓存嫌疑:显式 no-cache,保证测试拿到最新构建
  if (ext === '.html' || path.basename(target) === 'sw.js' || ext === '.webmanifest') headers['cache-control'] = 'no-cache'
  res.writeHead(200, headers)
  res.end(readFileSync(target))
}

if (!existsSync(path.join(DIST, 'index.html'))) {
  console.error(`[serve-dist] 缺少 ${DIST}/index.html —— 请先运行 npm run build`)
  process.exit(1)
}

const server = http.createServer((req, res) => {
  const pathname = new URL(req.url ?? '/', 'http://localhost').pathname
  if (pathname === '/__serve_dist_ping') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' })
    res.end(JSON.stringify({ ok: true, marker: 'serve-dist', target: TARGET, dist: path.basename(DIST) }))
    return
  }
  if (pathname.startsWith('/api/') || pathname.startsWith('/media/')) {
    void proxy(req, res)
    return
  }
  serveStatic(req, res, pathname)
})

server.listen(PORT, '127.0.0.1', () => {
  console.log(`[serve-dist] http://127.0.0.1:${PORT} → 静态 ${DIST} + 反代 /api,/media → ${TARGET}`)
})
