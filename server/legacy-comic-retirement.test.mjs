import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { ensureAdminP11Schema } from './routes-admin-p11.mjs'

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

test('legacy comic learner/admin endpoints are absent without creating legacy schema', async () => {
  const { db, server, base } = await startServer()
  try {
    const requests = [
      ['GET', '/api/v1/comics/today'],
      ['POST', '/api/v1/comics/reserve'],
      ['GET', '/api/v1/comics'],
      ['GET', '/api/v1/comics/old-id'],
      ['POST', '/api/v1/comics/old-id/start-script'],
      ['POST', '/api/v1/comics/old-id/generate-assets'],
      ['POST', '/api/v1/comics/old-id/translate'],
      ['POST', '/api/v1/comics/old-id/retry'],
      ['POST', '/api/v1/comics/old-id/mark-saved'],
      ['GET', '/api/v1/admin/comic-topics'],
      ['POST', '/api/v1/admin/comic-topics/old-id/toggle'],
      ['GET', '/api/v1/admin/comics'],
      ['POST', '/api/v1/admin/comics/old-id/retry'],
    ]
    for (const [method, path] of requests) {
      const response = await fetch(`${base}${path}`, {
        method,
        headers: method === 'POST' ? { 'content-type': 'application/json' } : undefined,
        body: method === 'POST' ? '{}' : undefined,
      })
      assert.equal(response.status, 404, `${method} ${path}`)
      assert.deepEqual(await response.json(), { error: '接口不存在' })
    }
    assert.equal(db.prepare("SELECT COUNT(*) AS count FROM sqlite_master WHERE type = 'table' AND name IN ('comic_records', 'admin_p11_topic_states')").get().count, 0, '退役请求不得懒创建旧漫画表')
  } finally {
    server.close()
    db.close()
  }
})

test('daily-card replacement remains a separate authenticated surface', async () => {
  const { db, server, base } = await startServer()
  try {
    const response = await fetch(`${base}/api/v1/daily-cards`)
    assert.equal(response.status, 401)
  } finally {
    server.close()
    db.close()
  }
})


test('fresh application and active admin schema never create retired comic tables', () => {
  const db = openDatabase(':memory:')
  try {
    const retiredTables = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('comic_records', 'admin_p11_topic_states')").all()
    assert.deepEqual(retiredTables(), [])
    createApp({ db })
    ensureAdminP11Schema(db)
    ensureAdminP11Schema(db)
    assert.deepEqual(retiredTables(), [])
  } finally { db.close() }
})
