/**
 * 本地一键开发启动器:同时拉起 API(127.0.0.1:8789)与 Vite 前端。
 *
 * 背景:vite.config.ts 把 /api 代理到 8789,只起前端会在登录等 API 调用处报 500。
 * Kimi Work 预览生命周期执行 `npm run dev -- --host <h> --port <p>`,
 * 本脚本把 CLI 参数原样转发给 Vite;API 侧固定走 server/server.mjs 的默认端口。
 * 任一子进程退出都会带上另一个一起退出——API 挂了不装没事,日志直说。
 */
import { spawn } from 'node:child_process'
import process from 'node:process'

const viteArgs = process.argv.slice(2)

const api = spawn(process.execPath, ['server/server.mjs'], { stdio: 'inherit', env: process.env })
const vite = spawn(
  process.execPath,
  ['node_modules/vite/bin/vite.js', '--config', 'vite.config.ts', ...viteArgs],
  { stdio: 'inherit', env: process.env },
)

let shuttingDown = false
function shutdown(code = 0) {
  if (shuttingDown) return
  shuttingDown = true
  for (const child of [api, vite]) {
    if (child && !child.killed) child.kill('SIGTERM')
  }
  setTimeout(() => process.exit(code), 300).unref()
}

api.on('exit', (code, signal) => {
  if (!shuttingDown) console.error(`[dev] API 进程退出(code=${code ?? signal}),前端一并停止。单独排障可用 npm run api。`)
  shutdown(code ?? 0)
})
vite.on('exit', (code) => shutdown(code ?? 0))
process.on('SIGINT', () => shutdown(0))
process.on('SIGTERM', () => shutdown(0))
