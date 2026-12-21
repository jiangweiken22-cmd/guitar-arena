/** 规格 14.2:世界档案保存/版本递增/素材播种与重试、账号隔离。 */

import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { ASSET_SPECS, AVATAR_REACTION_DETAIL, AVATAR_REACTION_VARIANTS, buildAssetPrompt, buildInitialGenerationPlan } from './world-plan.mjs'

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
  const body = await res.json()
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], userId: body.user.id }
}

function post(base, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, ...(key ? { 'idempotency-key': key } : {}) },
    body: JSON.stringify(body ?? {}),
  })
}

function sampleProfile(userId, version = 'v1') {
  return {
    userId,
    worldId: 'world-test-001',
    generationVersion: version,
    identitySeed: 'seed123',
    visualStyle: 'storybook',
    promptHash: 'ph123',
    status: 'generating',
    protagonist: {
      id: 'hero', name: '小米', role: 'protagonist',
      personality: '勇敢好奇', appearance: '短发小女孩', colorPreference: '#ffd166', favoriteElements: ['星星'],
    },
    companions: [
      { id: 'cat-1', name: '彩虹猫', role: 'companion', personality: '粘人', appearance: '白色带翅膀', colorPreference: '#ffffff', favoriteElements: ['彩虹'] },
    ],
    world: {
      theme: '星光森林', style: 'forest', primaryColor: '#5d8a4f', secondaryColor: '#ffd166',
      favoriteElements: ['星星', '树木'],
    },
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  }
}

function sixRoleProfile(userId) {
  const profile = sampleProfile(userId)
  profile.companions = Array.from({ length: 5 }, (_, index) => ({
    id: `companion-${index + 1}`,
    name: `配角${index + 1}`,
    role: 'companion',
    personality: '友善',
    appearance: '原创小动物',
    colorPreference: '#ffffff',
    favoriteElements: ['星星'],
  }))
  return profile
}

test('服务端素材提示词默认年龄中立，保留绘本风格', () => {
  const profile = sampleProfile('age-neutral-default')
  profile.protagonist.appearance = ''
  for (const kind of Object.keys(ASSET_SPECS)) {
    const prompt = buildAssetPrompt(profile, kind, 'default')
    assert.doesNotMatch(prompt, /\bchild(?:ren|hood)?\b/i)
    assert.match(prompt, /original storybook design/)
  }
})

test('服务端素材提示词不改写用户明确设定的儿童外观', () => {
  const profile = sampleProfile('explicit-child-character')
  const appearance = 'a child wearing a blue cape，短发小女孩'
  profile.protagonist.appearance = appearance
  const prompt = buildAssetPrompt(profile, 'avatar-idle', 'idle')
  assert.ok(prompt.includes(`Character appearance: ${appearance};`))
  assert.equal(profile.protagonist.appearance, appearance)
})

test('六角色引导档案为五位配角完整播种素材计划', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(base, 'six-role-plan')
    const created = await post(base, '/api/v1/world', cookie, { profile: sixRoleProfile(userId) }, 'six-role-plan')
    assert.equal(created.status, 201)

    const variants = db.prepare("SELECT variant FROM generated_assets WHERE user_id = ? AND kind = 'companion' ORDER BY variant")
      .all(userId).map((row) => row.variant)
    assert.deepEqual(variants, ['companion-1', 'companion-2', 'companion-3', 'companion-4', 'companion-5'])
  } finally {
    server.close()
  }
})

test('练习冒险复用 12 个 avatar-reaction 任务，不建立平行素材系统', () => {
  const plan = buildInitialGenerationPlan(sampleProfile('adventure-plan'))
  const reactions = plan.filter((item) => item.kind === 'avatar-reaction')
  assert.equal(reactions.length, 12)
  assert.equal(new Set(reactions.map((item) => item.variant)).size, 12)
  assert.deepEqual(reactions.map((item) => item.variant), AVATAR_REACTION_VARIANTS)
  for (const item of reactions) {
    assert.equal(item.detail, AVATAR_REACTION_DETAIL[item.variant])
    assert.match(item.detail, /guitar practice adventure/)
  }
})

test('POST /world/generate 持久化一位主角和五位配角且逐一创建基础图任务', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(base, 'six-role-persist')
    const generated = await post(base, '/api/v1/world/generate', cookie, { profile: sixRoleProfile(userId) }, 'six-role-persist')
    assert.equal(generated.status, 201)
    const body = await generated.json()

    assert.equal(body.characters.length, 6)
    assert.deepEqual(body.characters.map((item) => item.characterType), ['protagonist', ...Array(5).fill('companion')])
    assert.equal(body.tasks.length, 6)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM characters WHERE user_id = ?').get(userId).n, 6)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'character-base'").get(userId).n, 6)
  } finally {
    server.close()
  }
})

test('保存世界档案后按生成计划播种素材;同版本重复保存不重复播种', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(base)
    const notFound = await fetch(`${base}/api/v1/world`, { headers: { cookie } })
    assert.equal(notFound.status, 404)

    const created = await post(base, '/api/v1/world', cookie, { profile: sampleProfile(userId) }, 'world-1')
    assert.equal(created.status, 201)
    const createdBody = await created.json()
    assert.equal(createdBody.world.worldId, 'world-test-001')
    // 计划:主角静态1 + 舞台1 + 配角1 + 抱琴1 + 基础道具3 + 动作12 + 宝箱1 + 彩蛋1 = 21
    assert.equal(createdBody.world.assetSummary.total, 21)
    assert.equal(createdBody.seededAssets, 21)

    const again = await post(base, '/api/v1/world', cookie, { profile: sampleProfile(userId) }, 'world-2')
    assert.equal(again.status, 200)
    const againBody = await again.json()
    assert.equal(againBody.seededAssets, 0, '同版本重复保存不能再播重复素材')
    assert.equal(againBody.world.assetSummary.total, 21)

    const count = db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ?').get(userId).n
    assert.equal(count, 21)
  } finally {
    server.close()
  }
})

test('regenerate 递增版本并播种新版本素材,旧版本素材保留;版本不一致的保存返回 409', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(base)
    await post(base, '/api/v1/world', cookie, { profile: sampleProfile(userId) }, 'world-1')

    const stale = await post(base, '/api/v1/world', cookie, { profile: sampleProfile(userId, 'v2') }, 'world-stale')
    assert.equal(stale.status, 409, '未 regenerate 直接提交新版本必须 409')

    const regenerated = await post(base, '/api/v1/world/regenerate', cookie, {}, 'regen-1')
    assert.equal(regenerated.status, 200)
    const body = await regenerated.json()
    assert.equal(body.world.generationVersion, 'v2')
    assert.equal(body.seededAssets, 21)
    assert.equal(body.world.assetSummary.total, 21, '汇总只统计当前版本')

    const total = db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ?').get(userId).n
    assert.equal(total, 42, '旧版本素材必须保留')

    const allAssets = await (await fetch(`${base}/api/v1/world/assets?all=1`, { headers: { cookie } })).json()
    assert.equal(allAssets.assets.length, 42)
    const currentAssets = await (await fetch(`${base}/api/v1/world/assets`, { headers: { cookie } })).json()
    assert.equal(currentAssets.assets.length, 21)
  } finally {
    server.close()
  }
})

test('failed 素材可重试回 queued 且 retry_count+1;非 failed 重试 409', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(base)
    await post(base, '/api/v1/world', cookie, { profile: sampleProfile(userId) }, 'world-1')
    const asset = db.prepare("SELECT * FROM generated_assets WHERE user_id = ? AND kind = 'stage'").get(userId)

    const notFailed = await post(base, `/api/v1/world/assets/${encodeURIComponent(asset.id)}/retry`, cookie, {}, 'retry-early')
    assert.equal(notFailed.status, 409)

    db.prepare("UPDATE generated_assets SET status = 'failed', error_code = 'upstream', error_message = 'x' WHERE id = ?").run(asset.id)
    const retried = await post(base, `/api/v1/world/assets/${encodeURIComponent(asset.id)}/retry`, cookie, {}, 'retry-1')
    assert.equal(retried.status, 200)
    const body = await retried.json()
    assert.equal(body.asset.status, 'queued')
    assert.equal(body.asset.retryCount, 1)
    assert.equal(body.asset.errorCode, undefined)
  } finally {
    server.close()
  }
})

test('学员看不到其他学员的世界与素材;未登录 401;缺少幂等键 400', async () => {
  const { db, server, base } = await startServer()
  try {
    const a = await loginStudent(base, 'zhangsan')
    const b = await loginStudent(base, 'lisi')
    await post(base, '/api/v1/world', a.cookie, { profile: sampleProfile(a.userId) }, 'world-a')

    const bWorld = await fetch(`${base}/api/v1/world`, { headers: { cookie: b.cookie } })
    assert.equal(bWorld.status, 404)

    const aAsset = db.prepare('SELECT id FROM generated_assets WHERE user_id = ? LIMIT 1').get(a.userId)
    const bGet = await fetch(`${base}/api/v1/world/assets/${encodeURIComponent(aAsset.id)}`, { headers: { cookie: b.cookie } })
    assert.equal(bGet.status, 404, '他人的素材对自己必须 404')

    const anonymous = await fetch(`${base}/api/v1/world`)
    assert.equal(anonymous.status, 401)

    const noKey = await post(base, '/api/v1/world', b.cookie, { profile: sampleProfile(b.userId) })
    assert.equal(noKey.status, 400)

    const foreign = await post(base, '/api/v1/world', b.cookie, { profile: sampleProfile(a.userId) }, 'world-foreign')
    assert.equal(foreign.status, 403, '档案 userId 不是当前账号必须 403')
  } finally {
    server.close()
  }
})


test('用户可见素材错误脱敏:SQLite 约束原文不外抛,换友好可重试文案;errorCode 保持真实', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(base)
    await post(base, '/api/v1/world', cookie, { profile: sampleProfile(userId) }, 'world-1')
    const asset = db.prepare("SELECT * FROM generated_assets WHERE user_id = ? AND kind = 'stage'").get(userId)
    const rawSql = 'UNIQUE constraint failed: generated_assets.user_id, generated_assets.world_id, generated_assets.kind, generated_assets.variant, generated_assets.prompt_hash, generated_assets.generation_version'
    db.prepare("UPDATE generated_assets SET status = 'failed', error_code = 'GENERATION_FAILED', error_message = ? WHERE id = ?").run(rawSql, asset.id)

    const tasksBody = await (await fetch(`${base}/api/v1/world/assets/tasks`, { headers: { cookie } })).json()
    const taskView = tasksBody.tasks.find((task) => task.id === asset.id)
    assert.equal(taskView.errorCode, 'GENERATION_FAILED', 'errorCode 如实保留')
    assert.equal(taskView.errorMessage, '生成服务暂时出错，可以重试')
    assert.ok(!JSON.stringify(tasksBody).includes('UNIQUE constraint failed'), 'SQLite 原文绝不外抛')

    const assetsBody = await (await fetch(`${base}/api/v1/world/assets`, { headers: { cookie } })).json()
    const assetView = assetsBody.assets.find((entry) => entry.id === asset.id)
    assert.equal(assetView.errorMessage, '生成服务暂时出错，可以重试')
    assert.ok(!JSON.stringify(assetsBody).includes('UNIQUE constraint failed'))

    /* 用户可读的友好原因原样透传(诚实展示,不一刀切吞掉) */
    db.prepare("UPDATE generated_assets SET error_message = '星星墨水用完了' WHERE id = ?").run(asset.id)
    const again = await (await fetch(`${base}/api/v1/world/assets/tasks`, { headers: { cookie } })).json()
    assert.equal(again.tasks.find((task) => task.id === asset.id).errorMessage, '星星墨水用完了')
  } finally {
    server.close()
  }
})
