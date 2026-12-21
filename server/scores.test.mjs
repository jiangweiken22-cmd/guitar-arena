/** 规格 14.3 + 9.2:曲谱 CRUD、当前指针、软删除、账号隔离。 */

import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

async function loginStudent(base, username = 'xueyuan') {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName: '学员' }),
  })
  assert.equal(res.status, 201)
  return (res.headers.get('set-cookie') ?? '').split(';')[0]
}

function call(base, method, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', cookie, ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

const ODE = { title: '欢乐颂', scoreKey: 'ode-joy-v1', sourcePath: 'uploads/ode.png', draft: { notation: 'tab', events: [] } }
const LAMB = { title: '小星星', scoreKey: 'twinkle-v1', sourcePath: 'uploads/star.png' }

test('创建曲谱:第一首自动成为当前曲谱;同一 key 重放只建一行', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await loginStudent(base)
    const first = await call(base, 'POST', '/api/v1/scores', cookie, ODE, 'score-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()
    assert.equal(firstBody.score.isCurrent, true)
    assert.equal(firstBody.score.version, 1)

    const replay = await call(base, 'POST', '/api/v1/scores', cookie, ODE, 'score-1')
    assert.deepEqual(await replay.json(), firstBody)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM scores').get().n, 1)

    const list = await (await call(base, 'GET', '/api/v1/scores', cookie)).json()
    assert.equal(list.scores.length, 1)
    assert.equal(list.scores[0].title, '欢乐颂')
  } finally {
    server.close()
  }
})

test('曲谱列表带由识谱草稿派生的稳定技巧候选,不暴露完整草稿', async () => {
  const { server, base } = await startServer()
  try {
    const cookie = await loginStudent(base, 'score-techniques')
    const created = await call(base, 'POST', '/api/v1/scores', cookie, {
      title: '已识别曲谱',
      scoreKey: 'recognized-techniques',
      sourcePath: 'uploads/recognized.png',
      draft: {
        status: 'confirmed',
        techniqueCandidates: ['single-note', 'not-a-skill'],
        measures: ['旋律'],
      },
    }, 'score-techniques-1')
    const score = (await created.json()).score

    const list = await (await call(base, 'GET', '/api/v1/scores', cookie)).json()
    const listed = list.scores.find((row) => row.id === score.id)
    assert.deepEqual(listed.techniqueCandidates, ['single-note'])
    assert.equal(Object.hasOwn(listed, 'draft'), false, '列表只给候选摘要,完整草稿仍由详情端点返回')
  } finally {
    server.close()
  }
})

test('切换当前曲谱:select 翻转指针;读取详情带 draft;他人曲谱 404', async () => {
  const { server, base } = await startServer()
  try {
    const cookieA = await loginStudent(base, 'user-a')
    const ode = (await (await call(base, 'POST', '/api/v1/scores', cookieA, ODE, 's1')).json()).score
    const lamb = (await (await call(base, 'POST', '/api/v1/scores', cookieA, LAMB, 's2')).json()).score
    assert.equal(lamb.isCurrent, false, '第二首不自动抢当前指针')

    const selected = await call(base, 'POST', `/api/v1/scores/${lamb.id}/select`, cookieA, {}, 'sel-1')
    assert.equal((await selected.json()).score.isCurrent, true)
    const list = await (await call(base, 'GET', '/api/v1/scores', cookieA)).json()
    assert.equal(list.scores.find((row) => row.id === ode.id).isCurrent, false)
    assert.equal(list.scores[0].id, lamb.id, '当前曲谱排在最前')

    const detail = await (await call(base, 'GET', `/api/v1/scores/${ode.id}`, cookieA)).json()
    assert.deepEqual(detail.score.draft, ODE.draft)

    const cookieB = await loginStudent(base, 'user-b')
    const stolen = await call(base, 'GET', `/api/v1/scores/${ode.id}`, cookieB)
    assert.equal(stolen.status, 404, '学员不能读到其他学员的曲谱')
    const otherList = await (await call(base, 'GET', '/api/v1/scores', cookieB)).json()
    assert.equal(otherList.scores.length, 0)
  } finally {
    server.close()
  }
})

test('PATCH 更新标题/草稿并递增版本;当前曲谱禁止删除;软删除后从列表消失', async () => {
  const { db, server, base } = await startServer()
  try {
    const cookie = await loginStudent(base)
    const ode = (await (await call(base, 'POST', '/api/v1/scores', cookie, ODE, 's1')).json()).score
    const lamb = (await (await call(base, 'POST', '/api/v1/scores', cookie, LAMB, 's2')).json()).score

    const blocked = await call(base, 'DELETE', `/api/v1/scores/${ode.id}`, cookie, undefined, 'del-0')
    assert.equal(blocked.status, 409, '当前曲谱不能直接删除')

    const patched = await call(base, 'PATCH', `/api/v1/scores/${lamb.id}`, cookie, { title: '小星星变奏', draft: { notation: 'numbered' } }, 'patch-1')
    const patchedBody = await patched.json()
    assert.equal(patchedBody.score.title, '小星星变奏')
    assert.equal(patchedBody.score.version, 2)
    assert.deepEqual(patchedBody.score.draft, { notation: 'numbered' })

    const deleted = await call(base, 'DELETE', `/api/v1/scores/${lamb.id}`, cookie, undefined, 'del-1')
    assert.equal(deleted.status, 200)
    const list = await (await call(base, 'GET', '/api/v1/scores', cookie)).json()
    assert.equal(list.scores.length, 1)
    assert.notEqual(db.prepare('SELECT deleted_at FROM scores WHERE id = ?').get(lamb.id).deleted_at, null, '软删除保留行')

    const gone = await call(base, 'GET', `/api/v1/scores/${lamb.id}`, cookie)
    assert.equal(gone.status, 404)
  } finally {
    server.close()
  }
})

test('曲谱端点权限与约束:未登录 401;缺 Idempotency-Key 400;缺 scoreKey 400', async () => {
  const { server, base } = await startServer()
  try {
    const anon = await call(base, 'GET', '/api/v1/scores', '')
    assert.equal(anon.status, 401)
    const cookie = await loginStudent(base)
    const noKey = await call(base, 'POST', '/api/v1/scores', cookie, ODE)
    assert.equal(noKey.status, 400)
    const noScoreKey = await call(base, 'POST', '/api/v1/scores', cookie, { title: '无 key' }, 'k1')
    assert.equal(noScoreKey.status, 400)
  } finally {
    server.close()
  }
})
