/**
 * K3 云端视频点评代理端点测试(routes-kimi-review):
 * status 开关、成功代理(视频 data URL 透传 + kimi_calls 落库)、未配置 503、
 * 参数校验(400/413)、上游故障(429/502/坏输出)。fetchImpl 注入假 Kimi;Key 只用 Dummy 值。
 */

import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { configureKimiReviewDeps, sanitizeReview } from './routes-kimi-review.mjs'
import { VIDEO_INSTRUMENT_META, VIDEO_RUBRIC_DIMENSIONS } from './guitar-video-rubric.mjs'

const FAKE_KEY = 'sk-test-dummy-review-not-real'

const GOOD_REVIEW = {
  summary: '整体很认真，左手按弦还可以更稳。',
  strengths: [{ title: '右手拨弦很放松', detail: '0:03 起拨弦动作自然。' }],
  improvements: [{ title: '左手按弦靠近品丝', detail: '0:41 处音有点闷。' }],
}

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

async function loginStudent(db, base, username = 'qinTong') {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName: '测试学员' }),
  })
  assert.equal(res.status, 201)
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], userId: db.prepare('SELECT id FROM users WHERE username = ?').get(username).id }
}

function call(base, method, path, cookie, body) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

/** 假 Kimi:捕获请求体,返回固定 review。 */
function fakeKimi(content, captured, status = 200) {
  return async (url, options) => {
    captured.push(JSON.parse(options.body))
    if (status !== 200) return { ok: false, status, json: async () => ({}), text: async () => 'rate limited' }
    return {
      ok: true,
      status: 200,
      json: async () => ({
        model: 'kimi-k3-review-test',
        choices: [{ message: { content: typeof content === 'string' ? content : JSON.stringify(content) } }],
        usage: { prompt_tokens: 120, completion_tokens: 230, total_tokens: 350 },
      }),
      text: async () => '',
    }
  }
}

function videoBody(overrides = {}) {
  return {
    fileName: 'take.mov',
    mimeType: 'video/quicktime',
    base64: Buffer.from('fake-video-bytes').toString('base64'),
    scoreTitle: '欢乐颂',
    skillNames: ['单音音高'],
    metrics: { onsetCount: 24, rhythmRegularity: 0.91 },
    ...overrides,
  }
}

async function boot({ content = GOOD_REVIEW, withKey = true, kimiStatus = 200 } = {}) {
  const { db, server, base } = await startServer()
  const captured = []
  configureKimiReviewDeps({ fetchImpl: fakeKimi(content, captured, kimiStatus) })
  if (withKey) process.env.MOONSHOT_API_KEY = FAKE_KEY
  else delete process.env.MOONSHOT_API_KEY
  const { cookie, userId } = await loginStudent(db, base)
  return {
    db, server, base, cookie, userId, captured,
    async cleanup() {
      configureKimiReviewDeps({ fetchImpl: undefined, maxVideoBytes: undefined })
      delete process.env.MOONSHOT_API_KEY
      await new Promise((resolve) => server.close(resolve))
      db.close()
    },
  }
}

test('kimi/status:未登录 401;无 Key configured=false;有 Key configured=true', async () => {
  const ctx = await boot({ withKey: false })
  try {
    const anon = await call(ctx.base, 'GET', '/api/v1/kimi/status', null)
    assert.equal(anon.status, 401)
    const off = await call(ctx.base, 'GET', '/api/v1/kimi/status', ctx.cookie)
    assert.deepEqual(await off.json(), { configured: false })
  } finally { await ctx.cleanup() }

  const ctx2 = await boot({ withKey: true })
  try {
    const on = await call(ctx2.base, 'GET', '/api/v1/kimi/status', ctx2.cookie)
    assert.deepEqual(await on.json(), { configured: true })
  } finally { await ctx2.cleanup() }
})

test('video-review 成功:视频 data URL 透传上游,review 返回,kimi_calls 按用户落库', async () => {
  const ctx = await boot()
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/kimi/video-review', ctx.cookie, videoBody())
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.review.summary, GOOD_REVIEW.summary)
    assert.equal(body.modelVersion, 'kimi-k3-review-test')
    assert.equal(body.usage.totalTokens, 350)

    // 上游请求:video_url data URL 原样透传 + 曲名/技巧进入用户文本;
    // 分析数据以「内部参考数据」名义给模型(评语不再向孩子解释"读不了音高",2026-09-14 用户反馈)
    assert.equal(ctx.captured.length, 1)
    const upstream = ctx.captured[0]
    assert.equal(upstream.model, 'kimi-k3')
    const parts = upstream.messages.find((message) => message.role === 'user').content
    assert.ok(parts[0].video_url.url.startsWith('data:video/quicktime;base64,'))
    assert.ok(parts[1].text.includes('《欢乐颂》'))
    assert.ok(parts[1].text.includes('单音音高'))
    assert.ok(parts[1].text.includes('"onsetCount":24'))
    assert.ok(parts[1].text.includes('内部参考数据'))
    assert.ok(!parts[1].text.includes('本地音频指标'))
    const systemText = upstream.messages.find((message) => message.role === 'system').content
    assert.ok(systemText.includes('不要出现"音高""音频""指标"'))
    assert.ok(!systemText.includes('音频指标判断音准'))

    // kimi_calls 落库:按用户记账,视频原文不入库(input_hash 只是哈希)
    const row = ctx.db.prepare('SELECT * FROM kimi_calls WHERE user_id = ?').get(ctx.userId)
    assert.ok(row, 'kimi_calls 应有记录')
    assert.equal(row.status, 'succeeded')
    assert.equal(row.total_tokens, 350)
  } finally { await ctx.cleanup() }
})

test('video-review:服务端未配置 Key → 503 kimi-unconfigured(前端回落直连)', async () => {
  const ctx = await boot({ withKey: false })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/kimi/video-review', ctx.cookie, videoBody())
    assert.equal(res.status, 503)
    assert.equal((await res.json()).code, 'kimi-unconfigured')
    assert.equal(ctx.captured.length, 0, '未配置 Key 不应触达上游')
  } finally { await ctx.cleanup() }
})

test('video-review:参数校验——坏 mime 400、缺 base64 400、超过上限 413', async () => {
  const ctx = await boot()
  try {
    const badMime = await call(ctx.base, 'POST', '/api/v1/kimi/video-review', ctx.cookie, videoBody({ mimeType: 'video/avi' }))
    assert.equal(badMime.status, 400)
    const noPayload = await call(ctx.base, 'POST', '/api/v1/kimi/video-review', ctx.cookie, videoBody({ base64: '' }))
    assert.equal(noPayload.status, 400)
    // 上限注入缩小到 1KB,免造 80MB 大 body;生产默认 80MB(routes 内常量)
    configureKimiReviewDeps({ fetchImpl: fakeKimi(GOOD_REVIEW, ctx.captured), maxVideoBytes: 1024 })
    const tooBig = await call(ctx.base, 'POST', '/api/v1/kimi/video-review', ctx.cookie, videoBody({
      base64: Buffer.alloc(2048, 7).toString('base64'),
    }))
    assert.equal(tooBig.status, 413)
    assert.equal((await tooBig.json()).code, 'too-large')
    assert.equal(ctx.captured.length, 0, '参数校验失败不应触达上游')
    // 上限以下仍可正常通过(确认注入恢复)
    configureKimiReviewDeps({ fetchImpl: fakeKimi(GOOD_REVIEW, ctx.captured), maxVideoBytes: undefined })
    const ok = await call(ctx.base, 'POST', '/api/v1/kimi/video-review', ctx.cookie, videoBody())
    assert.equal(ok.status, 200)
  } finally { await ctx.cleanup() }
})

test('video-review:上游限流 429 → kimi-rate-limit;坏输出 → 502 kimi-bad-output', async () => {
  const limited = await boot({ kimiStatus: 429 })
  try {
    const res = await call(limited.base, 'POST', '/api/v1/kimi/video-review', limited.cookie, videoBody())
    assert.equal(res.status, 429)
    assert.equal((await res.json()).code, 'kimi-rate-limit')
    const row = limited.db.prepare('SELECT * FROM kimi_calls WHERE user_id = ?').get(limited.userId)
    assert.equal(row.status, 'failed')
    assert.equal(row.error_code, 'KIMI_RATE_LIMIT')
  } finally { await limited.cleanup() }

  const bad = await boot({ content: '{"summary":""}' })
  try {
    const res = await call(bad.base, 'POST', '/api/v1/kimi/video-review', bad.cookie, videoBody())
    assert.equal(res.status, 502)
    assert.equal((await res.json()).code, 'kimi-bad-output')
  } finally { await bad.cleanup() }
})

test('video-review:超过百炼 AI 压缩上限的不可压缩大文件返回 413 VIDEO_TOO_LARGE_FOR_AI', async () => {
  const ctx = await boot()
  try {
    const oversized = Buffer.alloc(7_400_000, 0x33).toString('base64')
    const res = await call(ctx.base, 'POST', '/api/v1/kimi/video-review', ctx.cookie, videoBody({
      mimeType: 'video/mp4',
      base64: oversized,
    }))
    assert.equal(res.status, 413)
    const body = await res.json()
    assert.equal(body.code, 'VIDEO_TOO_LARGE_FOR_AI')
    assert.match(body.error, /约 7MB/)
    assert.equal(ctx.captured.length, 0, '超限视频不得触达上游模型')
  } finally { await ctx.cleanup() }
})

test('video-review:电吉他/贝司/民谣五维评价结构完整透传并严格钳制越界值', async () => {
  const dirtyElectricReview = {
    instrument: 'electric_guitar',
    playGrade: 'effective_play',
    isValidPlay: true,
    overallScore: 128,
    summary: '0:06 失真音色干净，护弦意识已经建立起来。',
    dimensions: [
      { key: 'posture_hands', score: 6, label: '左手护弦稳定指尖贴品非常清晰超长截断测试' },
      { key: 'intonation', score: 4, label: '推弦落点较准' },
      { key: 'rhythm_groove', score: 0, label: '切分节拍略晃' },
      { key: 'tone_clean', score: 5, label: '失真护弦干净' },
      { key: 'fluency', score: 4, label: '乐句衔接顺畅' },
      { key: 'invalid_dim', score: 5, label: '应被过滤' },
      { key: 'tone_clean', score: 1, label: '重复维应过滤' },
    ],
    strengths: [{ title: '护弦干净', detail: '0:06 换弦时低音弦没有多余杂音。' }],
    improvements: [{ title: '稳住推弦音准', detail: '0:14 推弦到全音后停稳两拍再松手。' }],
    tomorrowDrill: { bpm: 260, durationMin: 30, drill: '60 BPM 慢速护弦推弦核对' },
  }
  const ctx = await boot({ content: dirtyElectricReview })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/kimi/video-review', ctx.cookie, videoBody({ scoreTitle: '蓝调小品' }))
    assert.equal(res.status, 200)
    const { review } = await res.json()
    assert.equal(review.instrument, 'electric_guitar')
    assert.equal(review.playGrade, 'effective_play')
    assert.equal(review.isValidPlay, true)
    assert.equal(review.overallScore, 100)
    assert.equal(review.dimensions.length, 5)
    assert.equal(review.dimensions[0].score, 5)
    assert.ok(review.dimensions[0].label.length <= 16)
    assert.equal(review.dimensions[2].score, 1)
    assert.deepEqual(review.tomorrowDrill, { bpm: 200, durationMin: 15, drill: '60 BPM 慢速护弦推弦核对' })

    const systemText = ctx.captured[0].messages.find((m) => m.role === 'system').content
    for (const key of Object.keys(VIDEO_INSTRUMENT_META)) {
      assert.ok(systemText.includes(key), `system prompt 应包含乐器枚举 ${key}`)
    }
    for (const dim of VIDEO_RUBRIC_DIMENSIONS) {
      assert.ok(systemText.includes(dim.key), `system prompt 应包含维度 ${dim.key}`)
    }
  } finally { await ctx.cleanup() }
})

test('video-review 防幻觉:no_play 与 not_string 强制清空表扬、分数与五维指标', async () => {
  const hallucinatedNoPlay = {
    instrument: 'acoustic_guitar',
    playGrade: 'no_play',
    isValidPlay: true,
    overallScore: 91,
    summary: '未检测到有效弹奏，画面仅见持琴静止。',
    dimensions: [{ key: 'posture_hands', score: 5, label: '姿势端正' }],
    strengths: [{ title: '编造表扬', detail: '0:03 弹得很稳' }],
    improvements: [{ title: '开始弹奏后再录', detail: '0:01 镜头对准左右手并弹满 10 秒。' }],
    tomorrowDrill: { bpm: 70, durationMin: 5, drill: '不应保留的练习' },
  }
  const ctx = await boot({ content: hallucinatedNoPlay })
  try {
    const res = await call(ctx.base, 'POST', '/api/v1/kimi/video-review', ctx.cookie, videoBody())
    assert.equal(res.status, 200)
    const { review } = await res.json()
    assert.equal(review.isValidPlay, false)
    assert.equal(review.playGrade, 'no_play')
    assert.equal(review.overallScore, null)
    assert.deepEqual(review.dimensions, [])
    assert.deepEqual(review.strengths, [])
    assert.equal(review.tomorrowDrill, null)
    assert.equal(review.improvements.length, 1)
  } finally { await ctx.cleanup() }

  const notString = sanitizeReview({
    instrument: 'bass',
    playGrade: 'not_string',
    overallScore: 80,
    summary: '未检测到有效弹奏，视频中为钢琴弹奏而非吉他或贝司。',
    dimensions: [{ key: 'intonation', score: 4, label: '音准稳' }],
    strengths: [{ title: '误夸', detail: '0:02 很稳' }],
    improvements: [{ title: '改录弦乐视频', detail: '0:00 请上传吉他/贝司/尤克里里弹奏视频。' }],
  })
  assert.equal(notString.isValidPlay, false)
  assert.equal(notString.playGrade, 'not_string')
  assert.equal(notString.instrument, 'unknown')
  assert.equal(notString.overallScore, null)
  assert.deepEqual(notString.dimensions, [])
  assert.deepEqual(notString.strengths, [])
})
