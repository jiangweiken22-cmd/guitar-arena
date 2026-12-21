/**
 * P14 海报端点测试:主题清单、版权泛化、生成成功/失败路径、幂等、用户隔离、列表。
 * 图片路径通过 fetchImpl 注入假 MiniMax;不使用真实 Key。
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { PNG } from 'pngjs'
import { rasterFixture } from './test-raster-fixture.mjs'
import { DatabaseSync } from 'node:sqlite'
import { createApp } from './app.mjs'
import { defaultCharacterId } from './characters.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { buildCharacterSnapshot, buildPosterVisualPrompt, compositeQueenPoster, configurePosterBundleDeps, posterBuiltinCharacterReference } from './poster.mjs'
import { POSTER_THEMES, buildPosterPrompt, configurePosterDeps, scrubProtectedNames } from './routes-poster.mjs'

const FAKE_KEY = 'sk-test-dummy-poster-not-real'
const GOOD_POSTER_QC = { hasText: false, sameCharacter: true, wrongCharacter: false, extraCharacter: false, costumeMismatch: false, forbiddenCostume: false, hasScene: true, emptyBackground: false }

const VALID_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1536 1024"><rect width="1536" height="1024" fill="#ffe27a"/><circle cx="768" cy="420" r="140" fill="#ff9f1c"/></svg>'
const EVIL_SVG = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1536 1024"><rect width="1536" height="1024" fill="#fff"/><script>alert(1)</script></svg>'

async function startServer(mediaDir) {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db, mediaDir }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

async function loginStudent(db, base, username = 'haibao') {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName: '海报学员' }),
  })
  assert.equal(res.status, 201)
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], userId: db.prepare('SELECT id FROM users WHERE username = ?').get(username).id }
}

function call(base, method, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

/** 旧文字响应辅助(只供不触发图片请求的输入校验测试)。 */
function fakeKimi(content, captured) {
  return async (url, options) => {
    captured.push(JSON.parse(options.body))
    return {
      ok: true,
      status: 200,
      json: async () => ({
        model: 'kimi-k3-poster-test',
        choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
        usage: { prompt_tokens: 12, completion_tokens: 34, total_tokens: 46 },
      }),
      text: async () => '',
    }
  }
}

function fakeJpeg(width = 1536, height = 1024) {
  return rasterFixture('jpg', width, height)
}

function fakePng(width = 512, height = 768) {
  return rasterFixture('png', width, height)
}

function fakeMinimax(captured) {
  return async (url, options) => {
    captured.push(JSON.parse(options.body))
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        model: 'image-01-test',
        data: { image_base64: [fakeJpeg(1248, 832).toString('base64')] },
        base_resp: { status_code: 0, status_msg: 'success' },
      }),
    }
  }
}

function promptOf(captured) {
  assert.equal(captured.length, 1, 'Kimi 应被调用一次')
  return captured[0].messages.find((message) => message.role === 'user').content
}

function makeMediaDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-poster-'))
}

function fakeQueenAnchorPng() {
  const reference = new PNG({ width: 32, height: 32 })
  for (let i = 0; i < reference.data.length; i += 4) {
    reference.data[i] = 253; reference.data[i + 1] = 248; reference.data[i + 2] = 236; reference.data[i + 3] = 255
  }
  for (let y = 6; y < 27; y += 1) for (let x = 8; x < 24; x += 1) {
    const i = (y * 32 + x) * 4
    reference.data[i] = 130; reference.data[i + 1] = 190; reference.data[i + 2] = 245; reference.data[i + 3] = 255
  }
  return PNG.sync.write(reference)
}

/** 搭好带假图片供应商的生成环境;返回 ctx,cleanup(ctx) 负责还原 env/deps/磁盘。 */
async function boot(content, { username = 'haibao', withKey = true, imageRuntime = false, posterQc } = {}) {
  const mediaDir = makeMediaDir()
  if (username === 'ken') {
    for (const file of ['avatar-legacy-yiyi-queen-fullframe-20261005.png', 'avatar-yiyi-queen-20260907.webp']) {
      if (!fs.existsSync(path.join(process.cwd(), 'public/assets/generated', file))) {
        const target = path.join(mediaDir, 'builtins/characters', file)
        fs.mkdirSync(path.dirname(target), { recursive: true })
        fs.writeFileSync(target, fakeQueenAnchorPng())
      }
    }
  }
  const { db, server, base } = await startServer(mediaDir)
  const captured = []
  const imageFetch = typeof content === 'function' ? content : (imageRuntime ? fakeMinimax(captured) : fakeKimi(content, captured))
  const qcCaptured = []
  const fetchImpl = async (url, options) => {
    const request = JSON.parse(options.body)
    if (request.response_format?.json_schema?.name !== 'poster_identity_qc') return imageFetch(url, options)
    qcCaptured.push(request)
    if (posterQc) return posterQc(request, qcCaptured.length)
    return { ok: true, status: 200, json: async () => ({ model: 'kimi-k3-poster-qc-test', choices: [{ message: { content: JSON.stringify(GOOD_POSTER_QC) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), text: async () => '' }
  }
  configurePosterDeps({ fetchImpl, mediaDir })
  configurePosterBundleDeps({ fetchImpl, mediaDir })
  if (withKey) process.env.MOONSHOT_API_KEY = FAKE_KEY
  else delete process.env.MOONSHOT_API_KEY
  if (withKey && imageRuntime) process.env.MINIMAX_API_KEY = FAKE_KEY
  else delete process.env.MINIMAX_API_KEY
  /* 海报 mock 的就是 MiniMax 主链本身:链里只放 minimax,错误码原样抛出、fetch 计数确定 */
  if (imageRuntime) process.env.TINGXIAN_IMAGE_PROVIDER_ORDER = 'minimax'
  else delete process.env.TINGXIAN_IMAGE_PROVIDER_ORDER
  const { cookie, userId } = await loginStudent(db, base, username)
  return { db, server, base, mediaDir, captured, qcCaptured, cookie, userId, fetchImpl }
}

function cleanup(ctx) {
  ctx.server.close()
  fs.rmSync(ctx.mediaDir, { recursive: true, force: true })
  configurePosterDeps({ fetchImpl: undefined, mediaDir: undefined })
  configurePosterBundleDeps({ fetchImpl: undefined, mediaDir: undefined })
  delete process.env.MOONSHOT_API_KEY
  delete process.env.MINIMAX_API_KEY
  delete process.env.TINGXIAN_IMAGE_PROVIDER_ORDER
}

const GOOD_INPUT = { theme: 'rainbow-pony', title: '闪亮的一周', comment: '本周练习 120 分钟，节奏稳定，和弦切换更流畅了。' }

test('旧海报库迁移两次后，历史 SVG 仍能从列表/详情与私有媒体读取', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-old-poster-db-'))
  const file = path.join(dir, 'old.db')
  try {
    const raw = new DatabaseSync(file)
    raw.exec(`
      CREATE TABLE posters(
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, theme TEXT NOT NULL, title TEXT NOT NULL,
        comment TEXT NOT NULL, special_request TEXT, status TEXT NOT NULL, asset_path TEXT,
        prompt_hash TEXT NOT NULL, model_version TEXT, error_message TEXT, created_at TEXT NOT NULL
      );
      CREATE TABLE poster_bundles(
        id TEXT PRIMARY KEY, user_id TEXT NOT NULL, character_id TEXT NOT NULL,
        character_version TEXT NOT NULL, character_snapshot_json TEXT NOT NULL,
        text_card_json TEXT NOT NULL, theme TEXT NOT NULL, visual_asset_path TEXT,
        status TEXT NOT NULL, prompt_hash TEXT NOT NULL, model_version TEXT,
        error_message TEXT, created_at TEXT NOT NULL
      );
      INSERT INTO posters VALUES('old-poster', 'u', '森林', '旧海报', '旧评语', NULL,
        'generated', 'posters/u/old.svg', 'h', 'legacy-svg', NULL, '2020-01-01T00:00:00.000Z');
      INSERT INTO poster_bundles VALUES('old-bundle', 'u', 'c', 'v1',
        '{"characterId":"c","characterVersion":"v1","name":"旧角色","role":"protagonist","assetUrl":null}',
        '{"date":"2020-01-01"}', '森林', 'posters/u/old-bundle.svg', 'generated', 'hb',
        'legacy-svg', NULL, '2020-01-01T00:00:00.000Z');
    `)
    raw.close()

    const migrated = openDatabase(file)
    migrated.close()
    const db = openDatabase(file)
    const now = nowIso()
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run('u', 'legacy-poster-user', 'x', '旧海报用户', 'student', 'active', now, now)
    db.prepare("INSERT INTO user_roles(user_id, role) VALUES('u', 'learner')").run()
    const token = crypto.randomUUID()
    const tokenHash = crypto.createHash('sha256').update(token).digest('hex')
    db.prepare('INSERT INTO auth_sessions(token_hash, user_id, expires_at, created_at) VALUES(?, ?, ?, ?)')
      .run(tokenHash, 'u', new Date(Date.now() + 3_600_000).toISOString(), now)
    const mediaDir = path.join(dir, 'media')
    fs.mkdirSync(path.join(mediaDir, 'posters/u'), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, 'posters/u/old.svg'), VALID_SVG)
    fs.writeFileSync(path.join(mediaDir, 'posters/u/old-bundle.svg'), VALID_SVG)
    const previousMedia = process.env.MEDIA_DIR
    process.env.MEDIA_DIR = mediaDir
    const server = http.createServer(createApp({ db }))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${server.address().port}`
    const cookie = `tingxian_sid=${token}`
    try {
      const posters = await (await call(base, 'GET', '/api/v1/posters', cookie)).json()
      assert.equal(posters.posters[0].assetPath, 'posters/u/old.svg')
      assert.equal(posters.posters[0].mimeType, undefined)
      const bundles = await (await call(base, 'GET', '/api/v1/posters/bundles', cookie)).json()
      assert.equal(bundles.bundles[0].visualAssetPath, 'posters/u/old-bundle.svg')
      assert.equal(bundles.bundles[0].visualMimeType, undefined)
      const detail = await (await call(base, 'GET', '/api/v1/posters/bundles/old-bundle', cookie)).json()
      assert.equal(detail.bundle.characterSnapshot.name, '旧角色')
      for (const asset of ['old.svg', 'old-bundle.svg']) {
        const response = await fetch(`${base}/media/posters/u/${asset}`, { headers: { cookie } })
        assert.equal(response.status, 200)
        assert.match(response.headers.get('content-type') ?? '', /image\/svg\+xml/)
        assert.equal(await response.text(), VALID_SVG)
      }
    } finally {
      await new Promise((resolve) => server.close(resolve))
      db.close()
      if (previousMedia === undefined) delete process.env.MEDIA_DIR
      else process.env.MEDIA_DIR = previousMedia
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('海报角色快照只引用 approved 素材与版本，pending/idle 不得泄漏', () => {
  const db = openDatabase(':memory:')
  try {
    const userId = 'poster-approved-user'
    const now = nowIso()
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, 'poster-approved', 'x', '海报角色', 'student', 'active', now, now)
    db.prepare(`INSERT INTO generated_assets(
      id, user_id, world_id, kind, variant, status, asset_path, prompt_hash, generation_version, retry_count, created_at, updated_at, character_id
    ) VALUES(?, ?, 'w', 'character-base', ?, 'succeeded', ?, 'p', ?, 0, ?, ?, 'c')`).run('approved-task', userId, 'approved', 'u/approved.jpg', 'v1', now, now)
    db.prepare(`INSERT INTO generated_assets(
      id, user_id, world_id, kind, variant, status, asset_path, prompt_hash, generation_version, retry_count, created_at, updated_at, character_id
    ) VALUES(?, ?, 'w', 'character-base', ?, 'succeeded', ?, 'p2', ?, 0, ?, ?, 'c')`).run('pending-task', userId, 'pending', 'u/pending.jpg', 'v2', now, now)
    db.prepare(`INSERT INTO user_characters(
      id, user_id, source, name, role, personality, species_or_type, clothing, asset_version, status,
      idle_asset_id, approved_asset_id, approved_version, pending_asset_id, pending_version, created_at, updated_at
    ) VALUES('c', ?, 'custom', '豆豆', 'protagonist', '勇敢', '小狗', '背带裤', 'v2', 'ready',
      'pending-task', 'approved-task', 'v1', 'pending-task', 'v2', ?, ?)`).run(userId, now, now)
    const character = db.prepare("SELECT * FROM user_characters WHERE id = 'c'").get()
    assert.deepEqual(buildCharacterSnapshot(db, character, 'protagonist'), {
      characterId: 'c', characterVersion: 'v1', name: '豆豆', role: 'protagonist', assetUrl: '/media/u/approved.jpg',
    })
  } finally {
    db.close()
  }
})

test('海报的一一女王内置参考使用全帧锚定图，且不改漫画参考链', () => {
  const mediaDir = makeMediaDir()
  const prevCwd = process.cwd()
  let tempRoot = null
  try {
    const privateRefRel = 'public/assets/generated/avatar-legacy-yiyi-queen-fullframe-20261005.png'
    let expectedRefPath = path.join(prevCwd, privateRefRel)
    if (!fs.existsSync(expectedRefPath)) {
      tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-poster-ref-'))
      expectedRefPath = path.join(tempRoot, privateRefRel)
      fs.mkdirSync(path.dirname(expectedRefPath), { recursive: true })
      fs.writeFileSync(expectedRefPath, fakePng(64, 64))
      process.chdir(tempRoot)
    }
    const assetUrl = posterBuiltinCharacterReference({ source: 'legacy', template_id: 'yiyi-queen' }, mediaDir)
    assert.equal(assetUrl, '/media/builtins/characters/avatar-legacy-yiyi-queen-fullframe-20261005.png')
    const copied = path.join(mediaDir, 'builtins/characters/avatar-legacy-yiyi-queen-fullframe-20261005.png')
    assert.ok(fs.existsSync(copied), '海报全帧参考必须复制到服务端媒体目录')
    assert.equal(fs.statSync(copied).size, fs.statSync(expectedRefPath).size)
  } finally {
    process.chdir(prevCwd)
    if (tempRoot) fs.rmSync(tempRoot, { recursive: true, force: true })
    fs.rmSync(mediaDir, { recursive: true, force: true })
  }
})

test('一一女王海报合成先去奶油底再固定叠加角色，结果不依赖模型重画人物', () => {
  // MiniMax image-01-live returned this 3:2 raster despite a 1536x1024 request.
  const scene = new PNG({ width: 1248, height: 832 })
  scene.data.fill(0)
  for (let i = 0; i < scene.data.length; i += 4) {
    scene.data[i] = 38; scene.data[i + 1] = 71; scene.data[i + 2] = 112; scene.data[i + 3] = 255
  }
  const reference = new PNG({ width: 32, height: 32 })
  for (let i = 0; i < reference.data.length; i += 4) {
    reference.data[i] = 253; reference.data[i + 1] = 248; reference.data[i + 2] = 236; reference.data[i + 3] = 255
  }
  for (let y = 6; y < 27; y += 1) for (let x = 8; x < 24; x += 1) {
    const i = (y * 32 + x) * 4
    reference.data[i] = 130; reference.data[i + 1] = 190; reference.data[i + 2] = 245; reference.data[i + 3] = 255
  }
  const output = compositeQueenPoster(PNG.sync.write(scene), PNG.sync.write(reference))
  const composed = PNG.sync.read(output)
  assert.equal(composed.width, 1248)
  assert.equal(composed.height, 832)
  const backgroundPixel = 0
  assert.deepEqual([...composed.data.slice(backgroundPixel, backgroundPixel + 4)], [38, 71, 112, 255])
  const rolePixel = (100 * composed.width + 600) * 4
  assert.deepEqual([...composed.data.slice(rolePixel, rolePixel + 4)], [130, 190, 245, 255], '真实输出尺寸下角色像素应覆盖场景而非奶油方块')
})

test('主题清单:P14 的 13 个方向齐备,每个都有中文名与风格描述', () => {
  assert.equal(POSTER_THEMES.length, 13)
  const names = POSTER_THEMES.map((theme) => theme.name)
  for (const expected of ['彩色小马幻想', '黄色小伙伴冒险', '食物科普', '海洋探险', '魔法学院', '城市动物', '冰雪童话', '牧场小猪', '赛车冒险', '救援小队', '萌系精灵', '小鸡农场', '东方神话']) {
    assert.ok(names.includes(expected), `缺少主题 ${expected}`)
  }
  for (const theme of POSTER_THEMES) {
    assert.ok(/^[a-z0-9-]+$/.test(theme.id), `主题 id 应为 slug: ${theme.id}`)
    assert.ok(theme.name.length >= 2, '应有中文名')
    assert.ok(theme.style.length >= 10, `主题 ${theme.id} 应有给 Kimi 的风格描述`)
  }
})

test('未登录:POST /posters/generate 与 GET /posters 都 401', async () => {
  const { db, server, base } = await startServer()
  try {
    assert.equal((await call(base, 'POST', '/api/v1/posters/generate', null, GOOD_INPUT, 'k-1')).status, 401)
    assert.equal((await call(base, 'GET', '/api/v1/posters', null)).status, 401)
  } finally {
    server.close()
  }
})

test('缺少 Idempotency-Key → 400', async () => {
  const ctx = await boot({ svg: VALID_SVG })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT)
    assert.equal(res.status, 400)
    assert.match((await res.json()).error, /Idempotency-Key/)
    assert.equal(ctx.captured.length, 0, '缺键时不应调用 Kimi')
  } finally {
    cleanup(ctx)
  }
})

test('输入校验:缺 theme/title/comment 或 specialRequest 类型错误 → 400,且不调用 Kimi', async () => {
  const ctx = await boot({ svg: VALID_SVG })
  try {
    const badCases = [
      [{ title: 't', comment: 'c' }, '缺 theme'],
      [{ theme: 'rainbow-pony', comment: 'c' }, '缺 title'],
      [{ theme: 'rainbow-pony', title: 't' }, '缺 comment'],
      [{ ...GOOD_INPUT, specialRequest: 42 }, 'specialRequest 不是字符串'],
      [{ ...GOOD_INPUT, title: '长'.repeat(61) }, 'title 超长'],
    ]
    for (let index = 0; index < badCases.length; index += 1) {
      const [body, label] = badCases[index]
      const res = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, body, `bad-${index}`)
      assert.equal(res.status, 400, label)
    }
    assert.equal(ctx.captured.length, 0, '校验失败不应调用 Kimi')
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM posters').get().n, 0, '校验失败不落库')
  } finally {
    cleanup(ctx)
  }
})

test('版权泛化:命中受保护角色名时提示词/响应/落库均不含原名,响应 sanitized:true', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const body = {
      theme: 'ice-fairy',
      title: '艾莎的魔法音乐会',
      comment: '本周练习很投入',
      specialRequest: '想要小马宝莉和汪汪队一起出现',
    }
    const res = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, body, 'ip-1')
    assert.equal(res.status, 201)
    const payload = await res.json()
    assert.equal(payload.sanitized, true, '命中版权词必须带 sanitized 标记')

    const prompt = ctx.captured[0].prompt
    const responseText = JSON.stringify(payload)
    for (const name of ['艾莎', '小马宝莉', '汪汪队']) {
      assert.ok(!prompt.includes(name), `提示词不得包含原角色名 ${name}`)
      assert.ok(!responseText.includes(name), `响应不得包含原角色名 ${name}`)
    }
    assert.match(prompt, /泛化/, '提示词应说明已做泛化处理')

    const row = ctx.db.prepare('SELECT * FROM posters').get()
    assert.ok(!row.title.includes('艾莎'), '落库标题也已剔除版权词')
    assert.ok(!row.special_request.includes('小马宝莉'), '落库特别要求也已剔除版权词')
    assert.equal(row.status, 'generated')
  } finally {
    cleanup(ctx)
  }
})

test('scrubProtectedNames 单测:长名优先替换;未命中时 hit=false', () => {
  const hit = scrubProtectedNames('我喜欢小猪佩奇和佩奇的朋友')
  assert.equal(hit.hit, true)
  assert.ok(!hit.text.includes('佩奇'), '长短名都应被剔除')
  const clean = scrubProtectedNames('我想要彩虹和星星')
  assert.deepEqual(clean, { text: '我想要彩虹和星星', hit: false })
})

test('未命中版权词的正常输入:sanitized:false,提示词带主题风格描述', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'clean-1')
    assert.equal(res.status, 201)
    const payload = await res.json()
    assert.equal(payload.sanitized, false)
    const prompt = ctx.captured[0].prompt
    assert.match(prompt, /彩色小马幻想/, '提示词应包含主题方向')
    assert.match(prompt, /马卡龙/, '提示词应包含主题风格关键词')
    assert.match(prompt, /不含任何文字、水印、logo/, '提示词应带无文字水印约束')
    assert.match(prompt, /评语摘要/)
  } finally {
    cleanup(ctx)
  }
})

test('自由主题(不在清单内)走泛化:原创约束 + 自由主题文案入提示词', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, { ...GOOD_INPUT, theme: '恐龙合唱团' }, 'free-1')
    assert.equal(res.status, 201)
    const payload = await res.json()
    assert.equal(payload.poster.theme, '恐龙合唱团')
    const prompt = ctx.captured[0].prompt
    assert.match(prompt, /自由主题「恐龙合唱团」/, '自由主题应仅作为氛围借鉴')
    assert.match(prompt, /原创/)
  } finally {
    cleanup(ctx)
  }
})

test('成功路径:201 + MiniMax 位图落盘 + posters 行 + 调用审计', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'ok-1')
    assert.equal(res.status, 201)
    const payload = await res.json()
    assert.equal(payload.poster.status, 'generated')
    assert.equal(payload.poster.modelVersion, 'image-01-test')
    assert.ok(payload.poster.assetPath.startsWith(`posters/${ctx.userId}/`))

    const fullPath = path.join(ctx.mediaDir, payload.poster.assetPath)
    assert.ok(fs.existsSync(fullPath), '位图应真实落盘')
    assert.ok(payload.poster.assetPath.endsWith('.jpg'))

    const row = ctx.db.prepare('SELECT * FROM posters WHERE id = ?').get(payload.poster.id)
    assert.equal(row.status, 'generated')
    assert.equal(row.asset_path, payload.poster.assetPath)
    assert.equal(row.error_message, null)
    const expectedHash = crypto.createHash('sha256').update(ctx.captured[0].prompt, 'utf8').digest('hex')
    assert.equal(row.prompt_hash, expectedHash, 'prompt_hash 是真实提示词的 sha256')

    const kimiCall = ctx.db.prepare('SELECT * FROM kimi_calls WHERE asset_id = ?').get(payload.poster.id)
    assert.equal(kimiCall.status, 'succeeded')
    assert.equal(kimiCall.provider, 'minimax')
    assert.equal(kimiCall.user_id, ctx.userId)
    assert.equal(kimiCall.prompt_hash, expectedHash)
    assert.equal(kimiCall.total_tokens, null, 'MiniMax 图片响应不伪造 token 用量')
    assert.ok(ctx.db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'poster.generate'").get().n >= 1, '应写审计')
  } finally {
    cleanup(ctx)
  }
})

test('旧海报入口保存 MiniMax 真实 MIME 与尺寸，不按请求的 JPG/1536×1024 猜测', async () => {
  const pngFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      model: 'image-01-test',
      data: { image_base64: [fakePng(512, 768).toString('base64')] },
      base_resp: { status_code: 0, status_msg: 'success' },
    }),
  })
  const ctx = await boot(pngFetch, { imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'real-meta-legacy')
    assert.equal(res.status, 201)
    const poster = (await res.json()).poster
    assert.match(poster.assetPath, /\.png$/)
    assert.equal(poster.mimeType, 'image/png')
    assert.equal(poster.width, 512)
    assert.equal(poster.height, 768)
    const row = ctx.db.prepare('SELECT * FROM posters WHERE id = ?').get(poster.id)
    assert.equal(row.mime_type, 'image/png')
    assert.equal(row.width, 512)
    assert.equal(row.height, 768)
  } finally {
    cleanup(ctx)
  }
})

test('MiniMax 返回不可识别位图:502 + failed + 不落盘', async () => {
  const badImage = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      model: 'image-01-test',
      data: { image_base64: [Buffer.from('not-a-real-image').toString('base64')] },
      base_resp: { status_code: 0, status_msg: 'success' },
    }),
  })
  const ctx = await boot(badImage, { imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'evil-1')
    assert.equal(res.status, 502)
    const payload = await res.json()
    assert.equal(payload.code, 'MINIMAX_BAD_OUTPUT')
    assert.equal(payload.poster.status, 'failed')
    assert.ok(payload.poster.errorMessage.includes('MINIMAX_BAD_OUTPUT'))

    const dir = path.join(ctx.mediaDir, 'posters', ctx.userId)
    assert.ok(!fs.existsSync(dir) || fs.readdirSync(dir).length === 0, '不安全的 SVG 绝不落盘')
    const row = ctx.db.prepare('SELECT * FROM posters WHERE id = ?').get(payload.poster.id)
    assert.equal(row.status, 'failed')
    assert.equal(row.asset_path, null)
  } finally {
    cleanup(ctx)
  }
})

test('MINIMAX_UNAVAILABLE(未配置 Key):502 + failed + 不发起网络请求', async () => {
  const ctx = await boot(null, { withKey: false, imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'na-1')
    assert.equal(res.status, 502)
    const payload = await res.json()
    assert.equal(payload.code, 'MINIMAX_UNAVAILABLE')
    assert.equal(payload.poster.status, 'failed')
    assert.match(payload.poster.errorMessage, /MINIMAX_UNAVAILABLE/)
    assert.equal(ctx.captured.length + (ctx.fetchImpl.callCount ?? 0), 0, '无 Key 时不应发起网络请求')
    const kimiCall = ctx.db.prepare('SELECT * FROM kimi_calls WHERE user_id = ?').get(ctx.userId)
    assert.equal(kimiCall.status, 'failed')
    assert.equal(kimiCall.error_code, 'MINIMAX_UNAVAILABLE')
  } finally {
    cleanup(ctx)
  }
})

test('错误消息脱敏:上游错误带 Key 时落库与响应均为 ***', async () => {
  const throwingFetch = async () => {
    throw new Error(`connect failed, authorization Bearer ${FAKE_KEY} rejected`)
  }
  const ctx = await boot(throwingFetch, { imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'redact-1')
    assert.equal(res.status, 502)
    const payload = await res.json()
    assert.equal(payload.code, 'MINIMAX_UNAVAILABLE')
    const responseText = JSON.stringify(payload)
    assert.ok(!responseText.includes(FAKE_KEY), '响应不得泄露 Key')
    const row = ctx.db.prepare('SELECT * FROM posters WHERE id = ?').get(payload.poster.id)
    assert.ok(!row.error_message.includes(FAKE_KEY), '落库错误不得泄露 Key')
    assert.ok(row.error_message.includes('***'), 'Key 应被替换为 ***')
  } finally {
    cleanup(ctx)
  }
})

test('MiniMax 输出不是合法 JSON:MINIMAX_BAD_OUTPUT → 502 failed', async () => {
  const notJson = async () => ({ ok: true, status: 200, text: async () => '这不是 JSON' })
  const ctx = await boot(notJson, { imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'badjson-1')
    assert.equal(res.status, 502)
    const payload = await res.json()
    assert.equal(payload.code, 'MINIMAX_BAD_OUTPUT')
    assert.equal(payload.poster.status, 'failed')
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM posters WHERE status = ?').get('generated').n, 0)
  } finally {
    cleanup(ctx)
  }
})

test('幂等重放:同键同体返回完全相同结果,MiniMax 只调一次,海报只落一行', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const first = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'idem-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()

    const replay = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'idem-1')
    assert.equal(replay.status, 201)
    assert.deepEqual(await replay.json(), firstBody, '重放结果与首次完全一致')
    assert.equal(ctx.captured.length, 1, '重放不应再调 MiniMax')
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM posters').get().n, 1, '海报只落一行')
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM kimi_calls').get().n, 1, 'Kimi 调用审计也只有一条')
  } finally {
    cleanup(ctx)
  }
})

test('旧单卡海报并发同键:第二个请求等待首个结果,MiniMax 只调用一次', async () => {
  let calls = 0
  let firstStarted
  let releaseFirst
  const started = new Promise((resolve) => { firstStarted = resolve })
  const firstGate = new Promise((resolve) => { releaseFirst = resolve })
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) {
      firstStarted()
      await firstGate
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        model: 'image-01-test',
        data: { image_base64: [fakeJpeg().toString('base64')] },
        base_resp: { status_code: 0, status_msg: 'success' },
      }),
    }
  }
  const ctx = await boot(fetchImpl, { imageRuntime: true })
  try {
    const first = call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'legacy-concurrent-1')
    await started
    const second = call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'legacy-concurrent-1')
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(calls, 1, '同键并发请求不得在首个结果落库前重复调用 MiniMax')
    releaseFirst()
    const [firstResponse, secondResponse] = await Promise.all([first, second])
    assert.equal(firstResponse.status, 201)
    assert.equal(secondResponse.status, 201)
    const firstBody = await firstResponse.json()
    const secondBody = await secondResponse.json()
    assert.deepEqual(secondBody, firstBody, '并发请求应收到同一幂等结果')
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM posters').get().n, 1)
    assert.equal(calls, 1)
  } finally {
    releaseFirst()
    cleanup(ctx)
  }
})

test('同键异体 → 409,且不调用 MiniMax', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const first = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'conflict-1')
    assert.equal(first.status, 201)
    const conflict = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, { ...GOOD_INPUT, title: '另一个标题' }, 'conflict-1')
    assert.equal(conflict.status, 409)
    assert.equal(ctx.captured.length, 1, '同键异体不应再调 MiniMax')
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM posters').get().n, 1)
  } finally {
    cleanup(ctx)
  }
})

test('用户隔离:键空间按用户隔离,别人复用同一幂等键各自成功;海报互不可见', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const mine = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'shared-key')
    assert.equal(mine.status, 201)
    const mineBody = await mine.json()

    // 别的用户复用同一幂等键:2026-09-18 键空间迁移后按 (user_id, key) 隔离,
    // 各自执行、各自成功,不再 409(同设备多账号场景:打卡/购买固定键跨用户冲突的修复语义)
    const other = await loginStudent(ctx.db, ctx.base, 'qitatongxue')
    const theirs = await call(ctx.base, 'POST', '/api/v1/posters/generate', other.cookie, GOOD_INPUT, 'shared-key')
    assert.equal(theirs.status, 201, '跨用户同键不再冲突,各自幂等执行')
    const theirBody = await theirs.json()
    assert.notEqual(theirBody.poster.id, mineBody.poster.id, '各自生成各自的海报')

    // 我的键重放仍返回我的首次结果,不会串到对方的
    const replay = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'shared-key')
    assert.equal(replay.status, 201)
    assert.deepEqual(await replay.json(), mineBody, '重放返回本人首次结果')
    assert.equal(ctx.captured.length, 2, '双方首次各执行一次,重放不再调 MiniMax')

    // 列表互不可见
    const myList = await (await call(ctx.base, 'GET', '/api/v1/posters', ctx.cookie)).json()
    const theirList = await (await call(ctx.base, 'GET', '/api/v1/posters', other.cookie)).json()
    assert.equal(myList.posters.length, 1)
    assert.equal(theirList.posters.length, 1)
    assert.equal(myList.posters[0].id, mineBody.poster.id, '列表只返回本人海报')
    assert.equal(theirList.posters[0].id, theirBody.poster.id)
  } finally {
    cleanup(ctx)
  }
})

test('GET /posters:按创建时间新→旧排序', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/generate', ctx.cookie, GOOD_INPUT, 'order-1')
    assert.equal(res.status, 201)
    const newer = (await res.json()).poster
    // 直接插一张更早的海报,验证排序不依赖插入顺序
    ctx.db.prepare(`INSERT INTO posters(id, user_id, theme, title, comment, special_request, status, asset_path, prompt_hash, model_version, error_message, created_at)
      VALUES(?, ?, ?, ?, ?, NULL, 'generated', NULL, ?, NULL, NULL, ?)`)
      .run(crypto.randomUUID(), ctx.userId, 'ocean-adventure', '旧海报', '旧评语', 'oldhash', '2020-01-01T00:00:00.000Z')
    assert.ok(nowIso() > '2020-01-01T00:00:00.000Z')

    const list = await (await call(ctx.base, 'GET', '/api/v1/posters', ctx.cookie)).json()
    assert.equal(list.posters.length, 2)
    assert.equal(list.posters[0].id, newer.id, '新的在前')
    assert.equal(list.posters[1].title, '旧海报')
  } finally {
    cleanup(ctx)
  }
})

test('buildPosterPrompt 单测:sanitized=true 时追加版权强约束', () => {
  const prompt = buildPosterPrompt({ theme: 'magic-academy', title: 't', comment: 'c', specialRequest: 's', sanitized: true })
  assert.match(prompt, /魔法学院/)
  assert.match(prompt, /已做泛化处理/)
  const normal = buildPosterPrompt({ theme: 'magic-academy', title: 't', comment: 'c', specialRequest: null, sanitized: false })
  assert.ok(!normal.includes('已做泛化处理'))
  assert.match(normal, /1536 × 1024/)
})

/* ── P7 双卡片海报(计划 §13):bundle 幂等、角色快照绑定、文字卡组装、诚实失败 ── */

/** 合法 SceneSpec(视觉卡 svg 兼容管线的假 Kimi 输出,同 kimi-image.test.mjs)。 */
const GOOD_SCENE_SPEC = {
  style: 'storybook',
  palette: ['#ffd166', '#5d8a4f'],
  character: {
    name: '胖哒', species: 'panda', bodyShape: 'round', face: 'smile',
    hair: 'short', clothing: 'yellow hoodie', guitar: 'small acoustic',
  },
  pose: 'playing',
  props: ['star-lamp'],
  background: 'practice stage',
  promptVersion: 'v1',
}

const TEXT_CARD_FIELDS = [
  'date', 'nickname', 'scoreTitle', 'minutesToday', 'streakDays',
  'commentSummary', 'strengths', 'nextFocus', 'currentSkills', 'protagonistAvatar', 'themeColor',
]

test('bundle 未登录:POST /posters/bundle、GET /posters/bundles、GET /posters/bundles/:id 都 401', async () => {
  const { server, base } = await startServer()
  try {
    assert.equal((await call(base, 'POST', '/api/v1/posters/bundle', null, {}, 'k')).status, 401)
    assert.equal((await call(base, 'GET', '/api/v1/posters/bundles', null)).status, 401)
    assert.equal((await call(base, 'GET', '/api/v1/posters/bundles/whatever', null)).status, 401)
  } finally {
    server.close()
  }
})

test('bundle 成功:视觉卡走 MiniMax 位图主链,文字卡字段齐全,快照绑定当前主角', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, { title: '跨设备标题' }, 'bundle-ok-1')
    assert.equal(res.status, 201)
    const payload = await res.json()
    const bundle = payload.bundle
    assert.equal(bundle.status, 'generated')
    assert.equal(bundle.modelVersion, 'image-01-test')
    assert.equal(bundle.title, '跨设备标题')

    // 角色快照:默认当前主角胖哒(六默认角色注册即种子,主角胖哒 v1)
    const snapshot = bundle.characterSnapshot
    assert.equal(snapshot.name, '胖哒')
    assert.equal(snapshot.role, 'protagonist')
    assert.equal(snapshot.characterVersion, 'v1')
    assert.equal(snapshot.characterId, defaultCharacterId(ctx.userId, 'pangda'))
    /* The default reference is copied to MEDIA_DIR/builtins/characters so
       MiniMax can receive it.  Prove a normal learner can actually fetch it;
       a DB path alone is not enough to call an image "available". */
    assert.match(snapshot.assetUrl ?? '', /^\/media\/builtins\/characters\//)
    const referenceResponse = await fetch(`${ctx.base}${snapshot.assetUrl}`, { headers: { cookie: ctx.cookie } })
    assert.equal(referenceResponse.status, 200, '默认角色参考图应能从媒体路由取回')
    assert.match(referenceResponse.headers.get('content-type') ?? '', /image\/(?:png|jpeg|webp)/)

    // 文字卡:计划 §13 卡片二 11 个字段齐全(没有的数据诚实为 null/空)
    for (const field of TEXT_CARD_FIELDS) {
      assert.ok(field in bundle.textCardData, `textCardData 缺少字段 ${field}`)
    }
    assert.equal(bundle.textCardData.nickname, '海报学员')
    assert.equal(bundle.textCardData.scoreTitle, null, '没有当前曲谱时诚实为 null')
    assert.equal(bundle.textCardData.commentSummary, null, '没有点评时诚实为 null')
    assert.deepEqual(bundle.textCardData.strengths, [])
    assert.equal(bundle.textCardData.minutesToday, 0, '分钟只是练习时长,不是准确率')

    // 视觉卡真实落盘(按用户隔离的目录)
    assert.ok(bundle.visualAssetPath.startsWith(`${ctx.userId}/poster-bundle/poster-visual-`), 'kind=poster-visual 落盘路径')
    assert.ok(bundle.visualAssetPath.endsWith('.jpg'))
    assert.ok(fs.existsSync(path.join(ctx.mediaDir, bundle.visualAssetPath)), '视觉卡应真实落盘')

    // 提示词:计划 §18 海报视觉卡模板要点(含构图留白与无文字约束)
    const prompt = ctx.captured[0].prompt
    assert.match(prompt, /无文字吉他练习主题视觉海报/)
    assert.match(prompt, /主角:胖哒/)
    assert.match(prompt, /世界主题:/)
    assert.match(prompt, /练习氛围:/)
    assert.match(prompt, /吉他类型:/)
    assert.match(prompt, /场景:/)
    assert.match(prompt, /颜色:/)
    assert.match(prompt, /构图需要为后期叠加中文标题和点评留出干净留白/)
    assert.match(prompt, /不生成任何文字、汉字、字母、数字、Logo或水印/)
    assert.match(prompt, /角色外观必须与参考角色一致/)
    assert.match(prompt, /黄色连帽卫衣、棕色背包/)
    assert.equal(ctx.qcCaptured.length, 1)
    const qcImages = ctx.qcCaptured[0].messages[1].content.filter((entry) => entry.type === 'image_url')
    assert.match(qcImages[0].image_url.url, /^data:image\/jpeg;base64,/)
    assert.match(qcImages[1].image_url.url, /^data:image\/png;base64,/)

    // 落库:快照与文字卡冻结在 bundle 行上;prompt_hash 是真实提示词的 sha256
    const row = ctx.db.prepare('SELECT * FROM poster_bundles WHERE id = ?').get(bundle.id)
    assert.equal(row.status, 'generated')
    assert.equal(row.title, '跨设备标题')
    assert.equal(row.character_id, snapshot.characterId)
    assert.equal(row.character_version, 'v1')
    assert.equal(JSON.parse(row.character_snapshot_json).name, '胖哒')
    assert.equal(JSON.parse(row.text_card_json).nickname, '海报学员')
    const expectedHash = crypto.createHash('sha256').update(prompt, 'utf8').digest('hex')
    assert.equal(row.prompt_hash, expectedHash)
    assert.equal(bundle.promptHash, expectedHash)

    // 标题随服务端快照返回，换设备或清浏览器存储后仍能读到。
    const history = await (await call(ctx.base, 'GET', '/api/v1/posters/bundles', ctx.cookie)).json()
    assert.equal(history.bundles[0].title, '跨设备标题')

    const imageCall = ctx.db.prepare('SELECT * FROM kimi_calls WHERE asset_id = ?').get(bundle.id)
    assert.equal(imageCall.status, 'succeeded')
    assert.equal(imageCall.provider, 'minimax')
    assert.equal(imageCall.user_id, ctx.userId)
    assert.ok(ctx.db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'poster.bundle'").get().n >= 1, '应写审计')
  } finally {
    cleanup(ctx)
  }
})

test('ken 一一女王海报只生成无角色背景，再叠加审核全帧立绘', async () => {
  const ctx = await boot(null, { username: 'ken', imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, 'bundle-queen-composite-1')
    assert.equal(res.status, 201)
    const bundle = (await res.json()).bundle
    assert.equal(bundle.characterSnapshot.name, '一一女王')
    assert.match(bundle.visualAssetPath, /-queen-[0-9a-f-]+\.png$/)
    assert.equal(ctx.captured[0].subject_reference, undefined, '背景生成不得把角色交给模型重画')
    assert.match(ctx.captured[0].prompt, /禁止任何人物、动物、角色/)
    const composed = PNG.sync.read(fs.readFileSync(path.join(ctx.mediaDir, bundle.visualAssetPath)))
    assert.equal(composed.width, 1248)
    assert.equal(composed.height, 832)
    assert.equal(bundle.visualWidth, 1248)
    assert.equal(bundle.visualHeight, 832)
    assert.equal(bundle.modelVersion, 'image-01-test')
  } finally {
    cleanup(ctx)
  }
})

function posterQcResponse(verdict) {
  return { ok: true, status: 200, json: async () => ({ model: 'kimi-k3-qc-test', choices: [{ message: { content: JSON.stringify(verdict) } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), text: async () => '' }
}

test('海报拒绝错人、多余角色、服装漂移、文字、空场景；最多付费生成两张', async (t) => {
  for (const [field, value] of [['sameCharacter', false], ['wrongCharacter', true], ['extraCharacter', true], ['costumeMismatch', true], ['forbiddenCostume', true], ['hasText', true], ['hasScene', false], ['emptyBackground', true]]) {
    await t.test(field, async () => {
      const ctx = await boot(null, { imageRuntime: true, posterQc: () => posterQcResponse({ ...GOOD_POSTER_QC, [field]: value }) })
      try {
        const response = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, `qc-${field}`)
        assert.equal(response.status, 502)
        const payload = await response.json()
        assert.equal(payload.code, 'POSTER_QC_REJECTED')
        assert.equal(payload.bundle.status, 'failed')
        assert.equal(payload.bundle.visualAssetPath, undefined)
        assert.equal(ctx.captured.length, 2)
        assert.equal(ctx.qcCaptured.length, 2)
        const replay = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, `qc-${field}`)
        assert.equal(replay.status, 502)
        assert.equal(ctx.captured.length, 2, '失败幂等重放不能重复计费')
      } finally { cleanup(ctx) }
    })
  }
})

test('海报首图角色不符后仅重画一次，第二张通过才发布', async () => {
  const ctx = await boot(null, { imageRuntime: true, posterQc: (_, attempt) => posterQcResponse({ ...GOOD_POSTER_QC, sameCharacter: attempt !== 1 }) })
  try {
    const response = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, 'qc-redraw-pass')
    assert.equal(response.status, 201)
    const { bundle } = await response.json()
    assert.equal(bundle.status, 'generated')
    assert.equal(ctx.captured.length, 2)
    assert.match(ctx.captured[1].prompt, /上张未通过/)
    assert.equal(ctx.qcCaptured.length, 2)
  } finally { cleanup(ctx) }
})

test('海报质检断网或未返回完整判断，诚实失败且不再付费重画', async (t) => {
  for (const [kind, qc] of [['offline', () => { throw new Error('qc offline') }], ['incomplete', () => posterQcResponse({ sameCharacter: true })]]) {
    await t.test(kind, async () => {
      const ctx = await boot(null, { imageRuntime: true, posterQc: qc })
      try {
        const response = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, `qc-${kind}`)
        assert.equal(response.status, 502)
        const payload = await response.json()
        assert.equal(payload.code, 'POSTER_QC_UNAVAILABLE')
        assert.equal(payload.bundle.status, 'failed')
        assert.equal(payload.bundle.visualAssetPath, undefined)
        assert.equal(ctx.captured.length, 1)
        assert.equal(ctx.qcCaptured.length, 1)
      } finally { cleanup(ctx) }
    })
  }
})

test('一一女王海报提示词冻结皇冠、侧辫、蓝裙身份，不泛化成蓝裙少女', () => {
  const prompt = buildPosterVisualPrompt({ snapshot: { name: '一一女王' }, character: { template_id: 'yiyi-queen', species_or_type: '女王', clothing: '蓝裙', personality: '勇敢' }, worldTheme: '水晶城堡', themeStyle: null, practiceMood: '轻松', guitarType: '木吉他', stageDescription: '练琴房', themePalette: ['#89bcf0'] })
  assert.match(prompt, /缀蓝珠的侧麻花辫/)
  assert.match(prompt, /蓝色花形水晶皇冠/)
  assert.match(prompt, /浅蓝星星蓬袖长裙/)
  assert.match(prompt, /禁止深蓝\/藏蓝长袍/)
  assert.match(prompt, /只能使用浅冰蓝色星星纹样蓬袖长裙/)
  assert.match(prompt, /只允许这一位参考角色/)
})

test('新海报文字卡中性化视频点评称呼，保存与接口一致', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const review = {
      summary: '宝贝，你把《欢乐颂》弹得很稳。',
      strengths: ['你的 4/4 拍很准。', '和弦转换顺畅。'],
      improvements: ['孩子，下一次试试 80 BPM。'],
    }
    const now = nowIso()
    ctx.db.prepare(`INSERT INTO video_reviews(id, user_id, title, status, ai_review_json, created_at, updated_at)
      VALUES(?, ?, ?, 'reviewed', ?, ?, ?)`).run('poster-neutral-review', ctx.userId, '练习视频', JSON.stringify(review), now, now)

    const response = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, 'bundle-neutral-review')
    assert.equal(response.status, 201)
    const { bundle } = await response.json()
    const stored = JSON.parse(ctx.db.prepare('SELECT text_card_json FROM poster_bundles WHERE id = ?').get(bundle.id).text_card_json)
    for (const card of [bundle.textCardData, stored]) {
      assert.equal(card.commentSummary, '你把《欢乐颂》弹得很稳。')
      assert.deepEqual(card.strengths, ['你的 4/4 拍很准。', '和弦转换顺畅。'])
      assert.equal(card.nextFocus, '下一次试试 80 BPM。')
      assert.doesNotMatch(JSON.stringify(card), /宝贝|小朋友|小主角|孩子/)
    }
  } finally {
    cleanup(ctx)
  }
})

test('双卡视觉海报保存 MiniMax 真实 MIME 与尺寸，旧字段保持兼容可空', async () => {
  const pngFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({
      model: 'image-01-test',
      data: { image_base64: [fakePng(512, 768).toString('base64')] },
      base_resp: { status_code: 0, status_msg: 'success' },
    }),
  })
  const ctx = await boot(pngFetch, { imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, 'real-meta-bundle')
    assert.equal(res.status, 201)
    const bundle = (await res.json()).bundle
    assert.match(bundle.visualAssetPath, /\.png$/)
    assert.equal(bundle.visualMimeType, 'image/png')
    assert.equal(bundle.visualWidth, 512)
    assert.equal(bundle.visualHeight, 768)
    const row = ctx.db.prepare('SELECT * FROM poster_bundles WHERE id = ?').get(bundle.id)
    assert.equal(row.visual_mime_type, 'image/png')
    assert.equal(row.visual_width, 512)
    assert.equal(row.visual_height, 768)
  } finally {
    cleanup(ctx)
  }
})

test('bundle 幂等:同键同体重放完全一致,Kimi 只调一次,只落一行;同键异体 409', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const body = { stageDescription: '彩虹色练习小舞台' }
    const first = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, body, 'bundle-idem-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()

    const replay = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, body, 'bundle-idem-1')
    assert.equal(replay.status, 201)
    assert.deepEqual(await replay.json(), firstBody, '重放结果与首次完全一致')
    assert.equal(ctx.captured.length, 1, '重放不应再调 MiniMax')
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM poster_bundles').get().n, 1, 'bundle 只落一行')

    const conflict = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, { stageDescription: '另一个舞台' }, 'bundle-idem-1')
    assert.equal(conflict.status, 409, '同键异体应 409')
    assert.equal(ctx.captured.length, 1, '同键异体不应再调 MiniMax')
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM poster_bundles').get().n, 1)
  } finally {
    cleanup(ctx)
  }
})

test('bundle 并发同键:第二个请求等待首个结果,MiniMax 只调用一次', async () => {
  let calls = 0
  let firstStarted
  let releaseFirst
  const started = new Promise((resolve) => { firstStarted = resolve })
  const firstGate = new Promise((resolve) => { releaseFirst = resolve })
  const fetchImpl = async () => {
    calls += 1
    if (calls === 1) {
      firstStarted()
      await firstGate
    }
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        model: 'image-01-test',
        data: { image_base64: [fakeJpeg().toString('base64')] },
        base_resp: { status_code: 0, status_msg: 'success' },
      }),
    }
  }
  const ctx = await boot(fetchImpl, { imageRuntime: true })
  try {
    const first = call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, 'bundle-concurrent-1')
    await started
    const second = call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, 'bundle-concurrent-1')
    await new Promise((resolve) => setTimeout(resolve, 25))
    assert.equal(calls, 1, '同键并发请求不得在首个结果落库前重复调用 MiniMax')
    releaseFirst()
    const [firstResponse, secondResponse] = await Promise.all([first, second])
    assert.equal(firstResponse.status, 201)
    assert.equal(secondResponse.status, 201)
    const firstBody = await firstResponse.json()
    const secondBody = await secondResponse.json()
    assert.deepEqual(secondBody, firstBody, '并发请求应收到同一幂等结果')
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM poster_bundles').get().n, 1)
    assert.equal(calls, 1)
  } finally {
    releaseFirst()
    cleanup(ctx)
  }
})

test('bundle 角色绑定:可指定任意配角;提示词与快照都用该角色', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const momoId = defaultCharacterId(ctx.userId, 'momo')
    const res = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, { characterId: momoId }, 'bundle-companion-1')
    assert.equal(res.status, 201)
    const bundle = (await res.json()).bundle
    assert.equal(bundle.characterSnapshot.name, '墨墨')
    assert.equal(bundle.characterSnapshot.role, 'companion')
    assert.equal(bundle.characterSnapshot.characterId, momoId)
    assert.match(ctx.captured[0].prompt, /主角:墨墨/)
  } finally {
    cleanup(ctx)
  }
})

test('换主角后历史海报保持原角色快照;snapshotId 绑定历史角色版本', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    // 1) 默认主角胖哒的海报
    const first = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, 'bundle-hist-1')
    assert.equal(first.status, 201)
    const firstBundle = (await first.json()).bundle
    assert.equal(firstBundle.characterSnapshot.name, '胖哒')

    // 2) 换主角为墨墨(set-protagonist 会写角色快照)
    const momoId = defaultCharacterId(ctx.userId, 'momo')
    const sw = await call(ctx.base, 'POST', `/api/v1/characters/${encodeURIComponent(momoId)}/set-protagonist`, ctx.cookie, {}, 'sw-momo-1')
    assert.equal(sw.status, 200)
    const snap = ctx.db.prepare('SELECT * FROM character_snapshots WHERE user_id = ? AND character_id = ? ORDER BY created_at DESC LIMIT 1')
      .get(ctx.userId, momoId)
    assert.ok(snap, '换主角应写角色快照')
    assert.equal(snap.character_version, 'v1')

    // 3) 用历史版本快照生成:版本/名字以快照为准
    const hist = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, { snapshotId: snap.id }, 'bundle-hist-2')
    assert.equal(hist.status, 201)
    const histBundle = (await hist.json()).bundle
    assert.equal(histBundle.characterSnapshot.characterId, momoId)
    assert.equal(histBundle.characterSnapshot.characterVersion, 'v1')
    assert.equal(histBundle.characterSnapshot.name, '墨墨')

    // 4) 历史海报不重渲染:仍是胖哒快照
    const old = await (await call(ctx.base, 'GET', `/api/v1/posters/bundles/${firstBundle.id}`, ctx.cookie)).json()
    assert.equal(old.bundle.characterSnapshot.name, '胖哒')
    assert.equal(old.bundle.characterSnapshot.characterId, defaultCharacterId(ctx.userId, 'pangda'))

    // 5) 新海报默认绑定新主角墨墨
    const third = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, 'bundle-hist-3')
    assert.equal(third.status, 201)
    assert.equal((await third.json()).bundle.characterSnapshot.name, '墨墨')

    // 6) 列表三张都是本人的,详情接口能取回历史快照那张
    const list = await (await call(ctx.base, 'GET', '/api/v1/posters/bundles', ctx.cookie)).json()
    assert.equal(list.bundles.length, 3)
    assert.deepEqual(
      new Set(list.bundles.map((item) => item.id)),
      new Set([firstBundle.id, histBundle.id, list.bundles.find((item) => item.characterSnapshot.name === '墨墨' && item.id !== histBundle.id)?.id]),
    )
    const detail = await (await call(ctx.base, 'GET', `/api/v1/posters/bundles/${histBundle.id}`, ctx.cookie)).json()
    assert.equal(detail.bundle.id, histBundle.id)
    assert.equal(detail.bundle.characterSnapshot.characterVersion, 'v1')
  } finally {
    cleanup(ctx)
  }
})

test('历史失败视觉卡重试保留原角色与文字快照，新建副本且幂等重放不重复调用', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const first = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie,
      { theme: 'ocean-adventure', title: '原来的练习纪念' }, 'retry-source')
    assert.equal(first.status, 201)
    const original = (await first.json()).bundle
    const oldText = { ...original.textCardData, date: '2020-01-02', minutesToday: 37, scoreTitle: '当时的曲目' }
    ctx.db.prepare("UPDATE poster_bundles SET status = 'failed', visual_asset_path = NULL, text_card_json = ? WHERE id = ?")
      .run(JSON.stringify(oldText), original.id)
    const before = ctx.db.prepare('SELECT * FROM poster_bundles WHERE id = ?').get(original.id)
    const momoId = defaultCharacterId(ctx.userId, 'momo')
    await call(ctx.base, 'POST', `/api/v1/characters/${encodeURIComponent(momoId)}/set-protagonist`, ctx.cookie, {}, 'retry-switch')
    ctx.db.prepare("UPDATE user_characters SET name = '改名后的胖哒' WHERE id = ?").run(original.characterSnapshot.characterId)
    const input = { sourceBundleId: original.id, characterId: momoId, title: '不应替换', theme: 'rainbow-pony' }
    const retry = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, input, 'retry-frozen')
    assert.equal(retry.status, 201)
    const repaired = (await retry.json()).bundle
    assert.notEqual(repaired.id, original.id)
    assert.equal(repaired.theme, original.theme)
    assert.equal(repaired.title, original.title)
    assert.deepEqual(repaired.characterSnapshot, original.characterSnapshot)
    assert.deepEqual(repaired.textCardData, oldText)
    assert.deepEqual(ctx.db.prepare('SELECT * FROM poster_bundles WHERE id = ?').get(original.id), before)
    const calls = ctx.captured.length
    const now = nowIso()
    ctx.db.prepare(`INSERT INTO world_profiles(id, user_id, world_id, generation_version, identity_seed, profile_json, status, created_at, updated_at)
      VALUES('retry-world', ?, 'new-world', 'v9', 'seed', ?, 'ready', ?, ?)
      ON CONFLICT(user_id) DO UPDATE SET profile_json = excluded.profile_json`)
      .run(ctx.userId, JSON.stringify({ world: { theme: '完全不同的新世界' } }), now, now)
    ctx.db.prepare("UPDATE content_items SET status = 'disabled' WHERE type = 'poster-theme' AND key = 'ocean-adventure'").run()
    const replay = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, input, 'retry-frozen')
    assert.equal(replay.status, 201)
    assert.equal((await replay.json()).bundle.id, repaired.id)
    assert.equal(ctx.captured.length, calls)
    const newRetry = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, input, 'retry-after-disable')
    assert.equal(newRetry.status, 409)
    assert.equal((await newRetry.json()).code, 'theme-disabled')
    const changedBody = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie,
      { ...input, title: 'different request' }, 'retry-frozen')
    assert.equal(changedBody.status, 409)
    assert.equal(ctx.captured.length, calls)
    const media = await fetch(`${ctx.base}/media/${repaired.visualAssetPath}`, { headers: { cookie: ctx.cookie } })
    assert.equal(media.status, 200)
  } finally { cleanup(ctx) }
})

test('历史视觉卡重试拒绝跨账号与失效角色版本，不调用付费图片服务', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const first = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, 'retry-owned-source')
    const original = (await first.json()).bundle
    const other = await loginStudent(ctx.db, ctx.base, 'poster-other-owner')
    const calls = ctx.captured.length
    const denied = await call(ctx.base, 'POST', '/api/v1/posters/bundle', other.cookie, { sourceBundleId: original.id }, 'retry-other')
    assert.equal(denied.status, 404)
    ctx.db.prepare("UPDATE user_characters SET asset_version = 'v2' WHERE id = ?").run(original.characterSnapshot.characterId)
    const stale = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, { sourceBundleId: original.id }, 'retry-stale')
    assert.equal(stale.status, 409)
    assert.match((await stale.json()).error, /原角色版本的参考图不可用/)
    assert.equal(ctx.captured.length, calls)
    const detail = await call(ctx.base, 'GET', `/api/v1/posters/bundles/${original.id}`, ctx.cookie)
    assert.equal(detail.status, 200)
    assert.deepEqual((await detail.json()).bundle, original)
  } finally { cleanup(ctx) }
})

test('历史视觉卡重试旧版本用旧参考；供应商失败也另存副本且原记录不变', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const first = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, 'old-approved-first')
    const original = (await first.json()).bundle
    const before = ctx.db.prepare('SELECT * FROM poster_bundles WHERE id = ?').get(original.id)
    const now = nowIso()
    ctx.db.prepare(`INSERT INTO generated_assets(id, user_id, world_id, kind, variant, status, asset_path,
      prompt_hash, generation_version, retry_count, created_at, updated_at, character_id)
      VALUES('old-approved-ref', ?, 'w', 'character-base', 'original', 'succeeded', ?, 'old-reference', 'v1', 0, ?, ?, ?)`)
      .run(ctx.userId, original.characterSnapshot.assetUrl.slice('/media/'.length), now, now, original.characterSnapshot.characterId)
    ctx.db.prepare("UPDATE user_characters SET asset_version = 'v2', clothing = '新的荧光斗篷', personality = '新性格' WHERE id = ?")
      .run(original.characterSnapshot.characterId)
    let prompt = ''
    configurePosterBundleDeps({ fetchImpl: async (_url, options) => {
      prompt = JSON.parse(options.body).prompt
      return { ok: true, status: 200, text: async () => JSON.stringify({ base_resp: { status_code: 0 }, data: {} }) }
    } })
    const failed = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie,
      { sourceBundleId: original.id }, 'old-approved-retry')
    assert.equal(failed.status, 502)
    const payload = await failed.json()
    assert.notEqual(payload.bundle.id, original.id)
    assert.equal(payload.bundle.status, 'failed')
    assert.deepEqual(payload.bundle.characterSnapshot, original.characterSnapshot)
    assert.deepEqual(payload.bundle.textCardData, original.textCardData)
    assert.ok(!prompt.includes('新的荧光斗篷'))
    assert.ok(!prompt.includes('新性格'))
    assert.deepEqual(ctx.db.prepare('SELECT * FROM poster_bundles WHERE id = ?').get(original.id), before)
    const replay = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie,
      { sourceBundleId: original.id }, 'old-approved-retry')
    assert.deepEqual(await replay.json(), payload)
  } finally { cleanup(ctx) }
})

test('bundle 无 Key 诚实失败:502 + failed + 不发网络请求;文字卡仍组装,不伪造成功', async () => {
  const ctx = await boot(null, { withKey: false, imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, 'bundle-na-1')
    assert.equal(res.status, 502)
    const payload = await res.json()
    assert.equal(payload.code, 'MINIMAX_UNAVAILABLE')
    assert.match(payload.error, /请稍后重试/)
    assert.equal(payload.bundle.status, 'failed')
    assert.match(payload.bundle.errorMessage, /MINIMAX_UNAVAILABLE/)
    assert.equal(payload.bundle.visualAssetPath, undefined, '失败时不伪造素材路径')
    assert.equal(ctx.captured.length, 0, '无 Key 时不应发起网络请求')

    // 文字卡数据不受图片失败影响,仍由服务端组装返回(前端可排版文字卡 + 提示素材生成中)
    for (const field of TEXT_CARD_FIELDS) {
      assert.ok(field in payload.bundle.textCardData, `失败时 textCardData 仍应有 ${field}`)
    }
    assert.equal(payload.bundle.textCardData.nickname, '海报学员')
    assert.equal(payload.bundle.characterSnapshot.name, '胖哒')

    const row = ctx.db.prepare('SELECT * FROM poster_bundles WHERE id = ?').get(payload.bundle.id)
    assert.equal(row.status, 'failed')
    assert.equal(row.visual_asset_path, null)
    const imageCall = ctx.db.prepare('SELECT * FROM kimi_calls WHERE user_id = ?').get(ctx.userId)
    assert.equal(imageCall.status, 'failed')
    assert.equal(imageCall.provider, 'minimax')
    assert.equal(imageCall.error_code, 'MINIMAX_UNAVAILABLE')
  } finally {
    cleanup(ctx)
  }
})

test('bundle 校验:palette/类型错误 400,角色不存在 404,且不调用 Kimi', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const badCases = [
      [{ palette: 'red' }, 'palette 不是数组'],
      [{ palette: [] }, 'palette 空数组'],
      [{ palette: ['红色'] }, 'palette 非十六进制'],
      [{ palette: ['#fff', '#000', '#111', '#222', '#333', '#444', '#555'] }, 'palette 超过 6 个'],
      [{ characterId: 42 }, 'characterId 不是字符串'],
      [{ stageDescription: '长'.repeat(121) }, 'stageDescription 超长'],
    ]
    for (let index = 0; index < badCases.length; index += 1) {
      const [body, label] = badCases[index]
      const res = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, body, `bundle-bad-${index}`)
      assert.equal(res.status, 400, label)
    }
    const notFound = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, { characterId: 'no-such-character' }, 'bundle-404-1')
    assert.equal(notFound.status, 404, '角色不存在应 404')
    const snapNotFound = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, { snapshotId: 'no-such-snapshot' }, 'bundle-404-2')
    assert.equal(snapNotFound.status, 404, '快照不存在应 404')
    assert.equal(ctx.captured.length, 0, '校验/查角色失败不应调用 Kimi')
    assert.equal(ctx.db.prepare('SELECT COUNT(*) AS n FROM poster_bundles').get().n, 0, '失败请求不落库')
  } finally {
    cleanup(ctx)
  }
})

test('bundle 用户隔离:别人看不到我的 bundle 列表与详情', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const mine = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, {}, 'bundle-iso-1')
    assert.equal(mine.status, 201)
    const myBundle = (await mine.json()).bundle

    const other = await loginStudent(ctx.db, ctx.base, 'qitatongxue2')
    const myList = await (await call(ctx.base, 'GET', '/api/v1/posters/bundles', ctx.cookie)).json()
    const theirList = await (await call(ctx.base, 'GET', '/api/v1/posters/bundles', other.cookie)).json()
    assert.equal(myList.bundles.length, 1)
    assert.equal(theirList.bundles.length, 0, '列表只返回本人 bundle')

    const peek = await call(ctx.base, 'GET', `/api/v1/posters/bundles/${myBundle.id}`, other.cookie)
    assert.equal(peek.status, 404, '他人详情一律 404,不暴露存在性')
    const mine404 = await call(ctx.base, 'GET', '/api/v1/posters/bundles/not-exists', ctx.cookie)
    assert.equal(mine404.status, 404)
  } finally {
    cleanup(ctx)
  }
})

test('bundle 版权泛化:命中受保护角色名时提示词与响应不含原名,响应 sanitized:true', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const body = { stageDescription: '想要小马宝莉和汪汪队一起出现的闪亮舞台' }
    const res = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, body, 'bundle-ip-1')
    assert.equal(res.status, 201)
    const payload = await res.json()
    assert.equal(payload.sanitized, true)
    const prompt = ctx.captured[0].prompt
    const responseText = JSON.stringify(payload)
    for (const name of ['小马宝莉', '汪汪队']) {
      assert.ok(!prompt.includes(name), `提示词不得包含原角色名 ${name}`)
      assert.ok(!responseText.includes(name), `响应不得包含原角色名 ${name}`)
    }
    assert.match(prompt, /闪亮舞台/, '泛化后保留氛围描述')
  } finally {
    cleanup(ctx)
  }
})

test('bundle 自定义色:palette 进入提示词与文字卡主题色;下架主题 409', async () => {
  const ctx = await boot(null, { imageRuntime: true })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, { palette: ['#FF8800', '#FFE0B2'] }, 'bundle-color-1')
    assert.equal(res.status, 201)
    const bundle = (await res.json()).bundle
    assert.match(ctx.captured[0].prompt, /颜色:#FF8800 \/ #FFE0B2/)
    assert.equal(bundle.textCardData.themeColor, '#FF8800', '主题色取自定义色第一色')

    // P5b 同口径:命中已下架主题拒绝(content 种子里默认启用,先停用再验证)
    ctx.db.prepare("UPDATE content_items SET status = 'disabled' WHERE type = 'poster-theme' AND key = 'magic-academy'").run()
    const disabled = await call(ctx.base, 'POST', '/api/v1/posters/bundle', ctx.cookie, { theme: 'magic-academy' }, 'bundle-disabled-1')
    assert.equal(disabled.status, 409)
    assert.equal((await disabled.json()).code, 'theme-disabled')
    assert.equal(ctx.captured.length, 1, '下架主题不应再调 Kimi')
  } finally {
    cleanup(ctx)
  }
})

test('buildPosterVisualPrompt 单测:§18 模板要点与主题风格行', () => {
  const prompt = buildPosterVisualPrompt({
    snapshot: { name: '胖哒' },
    character: null,
    worldTheme: '彩虹森林',
    themeStyle: '马卡龙配色、柔软云朵',
    practiceMood: '轻松愉快',
    guitarType: '木吉他',
    stageDescription: '星光小舞台',
    themePalette: ['#F3B73F', '#5B67D8'],
  })
  assert.match(prompt, /主角:胖哒\(原创角色\)/)
  assert.match(prompt, /世界主题:彩虹森林/)
  assert.match(prompt, /主题风格:马卡龙配色、柔软云朵/)
  assert.match(prompt, /颜色:#F3B73F \/ #5B67D8/)
  assert.match(prompt, /留出干净留白/)
  assert.match(prompt, /不生成任何文字/)
  const noStyle = buildPosterVisualPrompt({
    snapshot: { name: '墨墨' },
    character: { species_or_type: '黑兔', clothing: '紫色冷酷装', personality: '傲娇摇滚主音' },
    worldTheme: 'w', themeStyle: null, practiceMood: 'm', guitarType: 'g', stageDescription: 's', themePalette: ['#000000'],
  })
  assert.ok(!noStyle.includes('主题风格'), '无主题风格时不出现该行')
  assert.match(noStyle, /主角:墨墨\(黑兔，紫色冷酷装，性格傲娇摇滚主音\)/)
})
