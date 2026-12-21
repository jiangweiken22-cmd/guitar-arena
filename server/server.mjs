/** 练吉他 API 服务入口:默认 8789 端口,可用 API_PORT / TINGXIAN_DB 覆盖。
 *  默认仅绑定本机回环(规格 2.2:8789 不对外);确需对外时显式设 API_HOST。 */

import http from 'node:http'
import { createApp } from './app.mjs'
import { defaultDbPath } from './backup.mjs'
import { openDatabase } from './db.mjs'
import { processGenerationQueue } from './generation.mjs'
import { seedAccounts } from './seed.mjs'
import { sweepExpiredVideos } from './video-retention.mjs'
import { fileURLToPath } from 'node:url'

const port = Number(process.env.API_PORT ?? 8789)
const host = process.env.API_HOST ?? '127.0.0.1'
const db = openDatabase()
seedAccounts(db)
const server = http.createServer(createApp({
  db,
  dbPath: defaultDbPath(),
  privateAssetDir: process.env.PRIVATE_ASSET_DIR ?? fileURLToPath(new URL('../public/assets/generated/', import.meta.url)),
}))

// P7 生成任务 Worker:每 5 秒消费一次 generated_assets 队列(真实 fetch)。
// Kimi 不可用时任务落 failed + 占位素材,不影响看谱/计时/打卡。
// A slow provider call must not let later interval ticks start overlapping batches.
let generationWorkerRunning = false
const worker = setInterval(async () => {
  if (generationWorkerRunning) return
  generationWorkerRunning = true
  try {
    await processGenerationQueue(db)
  } catch (error) {
    console.error('[generation-worker] tick failed:', error.message)
  } finally {
    generationWorkerRunning = false
  }
}, 5000)

// 练习视频 7 天留存:启动即扫一轮,之后每 6 小时扫一轮;文件删除,评语文本保留。
const runSweep = () => {
  try {
    const result = sweepExpiredVideos(db)
    if (result.rowsCleared || result.orphansRemoved) {
      console.log(`[video-retention] cleared ${result.rowsCleared} rows, removed ${result.orphansRemoved} orphan files`)
    }
  } catch (error) {
    console.error('[video-retention] sweep failed:', error.message)
  }
}
runSweep()
const retention = setInterval(runSweep, 6 * 60 * 60 * 1000)

server.listen(port, host, () => {
  console.log(`[tingxian-api] listening on http://${host}:${port}/api/v1`)
})

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    clearInterval(worker)
    clearInterval(retention)
    server.close(() => {
      db.close()
      process.exit(0)
    })
  })
}
