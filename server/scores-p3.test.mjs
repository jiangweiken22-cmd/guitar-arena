/**
 * P3 服务端:曲谱媒体上传(POST /api/v1/media) + Kimi 视觉识谱(POST /api/v1/scores/:id/recognize)。
 * 模式同 media.test.mjs / kimi.test.mjs / poster.test.mjs:
 * 内存库 + 临时 MEDIA_DIR + 注入 fetchImpl 假 Kimi;MOONSHOT_API_KEY 只用 Dummy 值,绝不使用真实 Key。
 */

import assert from 'node:assert/strict'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { configureScoresDeps } from './routes-scores.mjs'

const FAKE_KEY = 'sk-test-dummy-p3-not-real'

/* ── 最小合法文件字节(魔数正确即可,内容不需要真能渲染) ── */
const PNG_BYTES = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0, 1, 2, 3, 4])
const JPEG_BYTES = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70, 0, 1, 2, 3])
const WEBP_BYTES = Buffer.concat([Buffer.from('RIFF', 'latin1'), Buffer.from([16, 0, 0, 0]), Buffer.from('WEBPVP8 ', 'latin1'), Buffer.alloc(8)])
const PDF_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<</Type /Catalog/Pages 2 0 R>>\nendobj\n2 0 obj\n<</Type /Pages/Count 3/Kids[3 0 R 4 0 R 5 0 R]>>\nendobj\n%%EOF', 'latin1')
const PDF_NO_PAGES_BYTES = Buffer.from('%PDF-1.4\n1 0 obj\n<</Type /Catalog>>\nendobj\n%%EOF', 'latin1')

let dir
let db
let server
let base

function loginCookie(res) {
  return (res.headers.get('set-cookie') ?? '').split(';')[0]
}

async function register(username) {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'secret66' }),
  })
  assert.equal(res.status, 201)
  return { cookie: loginCookie(res), userId: (await res.json()).user.id }
}

function call(method, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function uploadBody(fileName, mimeType, bytes) {
  return { fileName, mimeType, base64: Buffer.from(bytes).toString('base64') }
}

async function upload(cookie, fileName, mimeType, bytes, key) {
  const res = await call('POST', '/api/v1/media', cookie, uploadBody(fileName, mimeType, bytes), key)
  assert.equal(res.status, 201)
  return (await res.json()).media
}

async function createScore(cookie, body, key) {
  const res = await call('POST', '/api/v1/scores', cookie, body, key)
  assert.equal(res.status, 201)
  return (await res.json()).score
}

/** 假 Kimi 视觉:捕获请求体(供断言),返回固定识谱 JSON。 */
function fakeVisionKimi(payload, captured) {
  return async (url, init) => {
    captured.push({ url, body: JSON.parse(init.body) })
    return {
      ok: true,
      status: 200,
      json: async () => ({
        model: 'kimi-vision-2026-02',
        choices: [{ message: { content: JSON.stringify(payload) } }],
        usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
      }),
      text: async () => '',
    }
  }
}

const FULL_RECOGNITION = {
  titleGuess: '小星星',
  measures: [{ index: 1, notes: ['1', '1', '5', '5'] }],
  beats: '4/4',
  chords: ['C', 'F', 'G7'],
  tabEvents: [{ string: 2, fret: 1, beat: 1 }],
  jianpu: [1, 1, 5, 5, 6, 6, 5],
  techniqueCandidates: ['single-note'],
  confidence: 0.92,
  unknownFields: [],
}

test.beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'tingxian-p3-'))
  process.env.MEDIA_DIR = dir
  delete process.env.MOONSHOT_API_KEY
  delete process.env.MOONSHOT_VISION_MODEL
  db = openDatabase(':memory:')
  server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  base = `http://127.0.0.1:${server.address().port}`
})

test.afterEach(async () => {
  server.close()
  db.close()
  configureScoresDeps({ fetchImpl: undefined })
  delete process.env.MEDIA_DIR
  delete process.env.MOONSHOT_API_KEY
  delete process.env.MOONSHOT_VISION_MODEL
  rmSync(dir, { recursive: true, force: true })
})

/* ── 上传 ── */

test('上传成功:PNG/JPEG/WebP 各 mime 写盘并返回 kind/bytes,属主可经 GET /media 读回', async () => {
  const { cookie, userId } = await register('p3-up1')
  const cases = [
    ['tab.png', 'image/png', PNG_BYTES, '.png'],
    ['tab.jpeg', 'image/jpeg', JPEG_BYTES, '.jpg'],
    ['tab.webp', 'image/webp', WEBP_BYTES, '.webp'],
  ]
  let index = 0
  for (const [fileName, mimeType, bytes, ext] of cases) {
    index += 1
    const media = await upload(cookie, fileName, mimeType, bytes, `up-${index}`)
    assert.equal(media.kind, 'image')
    assert.equal(media.bytes, bytes.length)
    assert.match(media.path, new RegExp(`^/media/${userId}/[^/]+\\${ext}$`), '路径应是 /media/<userId>/<uuid>.<ext>')
    assert.equal(media.pageCount, undefined, '图片不带 pageCount')
    const rel = media.path.slice('/media/'.length)
    assert.deepEqual(readFileSync(join(dir, rel)), Buffer.from(bytes), '落盘字节与上传一致')
  }
  const list = readdirSync(join(dir, userId))
  assert.equal(list.length, 3)

  const readBack = await fetch(`${base}/media/${userId}/${list[0]}`, { headers: { cookie } })
  assert.equal(readBack.status, 200, '上传后的图片属主可读')
})

test('上传 PDF:返回 kind=pdf 与解析页数;页树缺失时 pageCount=null 不报错', async () => {
  const { cookie } = await register('p3-up2')
  const media = await upload(cookie, 'score.pdf', 'application/pdf', PDF_BYTES, 'up-pdf-1')
  assert.equal(media.kind, 'pdf')
  assert.equal(media.pageCount, 3)
  const noPages = await upload(cookie, 'raw.pdf', 'application/pdf', PDF_NO_PAGES_BYTES, 'up-pdf-2')
  assert.equal(noPages.kind, 'pdf')
  assert.equal(noPages.pageCount, null, '取不到页数时 pageCount 为 null 而不是报错')
})

test('魔数与声明类型不符 → 415', async () => {
  const { cookie } = await register('p3-up3')
  const fakePng = await call('POST', '/api/v1/media', cookie, uploadBody('a.png', 'image/png', JPEG_BYTES), 'mm-1')
  assert.equal(fakePng.status, 415)
  const fakePdf = await call('POST', '/api/v1/media', cookie, uploadBody('a.pdf', 'application/pdf', PNG_BYTES), 'mm-2')
  assert.equal(fakePdf.status, 415)
  const garbage = await call('POST', '/api/v1/media', cookie, uploadBody('a.png', 'image/png', Buffer.from('not-an-image')), 'mm-3')
  assert.equal(garbage.status, 415)
})

test('超过 10MB → 413;不支持的 mimeType / 缺字段 → 400;缺幂等键 → 400', async () => {
  const { cookie } = await register('p3-up4')
  const big = Buffer.concat([PNG_BYTES, Buffer.alloc(10 * 1024 * 1024 + 1 - PNG_BYTES.length)])
  const tooBig = await call('POST', '/api/v1/media', cookie, uploadBody('big.png', 'image/png', big), 'big-1')
  assert.equal(tooBig.status, 413)

  const badMime = await call('POST', '/api/v1/media', cookie, uploadBody('a.gif', 'image/gif', PNG_BYTES), 'bm-1')
  assert.equal(badMime.status, 400)
  const noBase64 = await call('POST', '/api/v1/media', cookie, { fileName: 'a.png', mimeType: 'image/png' }, 'bm-2')
  assert.equal(noBase64.status, 400)

  const noKey = await call('POST', '/api/v1/media', cookie, uploadBody('a.png', 'image/png', PNG_BYTES))
  assert.equal(noKey.status, 400)
})

test('上传幂等:同键同体重放返回同一路径且不重复写盘;同键异体 → 409', async () => {
  const { cookie, userId } = await register('p3-up5')
  const body = uploadBody('tab.png', 'image/png', PNG_BYTES)
  const first = await (await call('POST', '/api/v1/media', cookie, body, 'idem-1')).json()
  const replay = await call('POST', '/api/v1/media', cookie, body, 'idem-1')
  assert.equal(replay.status, 201)
  assert.deepEqual(await replay.json(), first, '同键同体返回首次完全相同的结果')
  assert.equal(readdirSync(join(dir, userId)).length, 1, '重放不重复写盘')

  const conflict = await call('POST', '/api/v1/media', cookie, uploadBody('other.png', 'image/png', PNG_BYTES), 'idem-1')
  assert.equal(conflict.status, 409, '同键不同请求体冲突')
})

/* ── scores 表扩展 ── */

test('创建曲谱带 sourceKind/pageCount 并回读;非法值 → 400', async () => {
  const { cookie } = await register('p3-sc1')
  const imageScore = await createScore(cookie, { title: '照片谱', scoreKey: 'img-1', sourcePath: '/media/x/y.png', sourceKind: 'image' }, 'sc-1')
  assert.equal(imageScore.sourceKind, 'image')
  assert.equal(imageScore.pageCount, null)

  const pdfScore = await createScore(cookie, { title: 'PDF谱', scoreKey: 'pdf-1', sourcePath: '/media/x/z.pdf', sourceKind: 'pdf', pageCount: 3 }, 'sc-2')
  assert.equal(pdfScore.sourceKind, 'pdf')
  assert.equal(pdfScore.pageCount, 3)

  const detail = await (await call('GET', `/api/v1/scores/${pdfScore.id}`, cookie)).json()
  assert.equal(detail.score.sourceKind, 'pdf')
  assert.equal(detail.score.pageCount, 3)
  const list = await (await call('GET', '/api/v1/scores', cookie)).json()
  assert.equal(list.scores.length, 2)

  const badKind = await call('POST', '/api/v1/scores', cookie, { title: 'x', scoreKey: 'k', sourceKind: 'video' }, 'sc-3')
  assert.equal(badKind.status, 400)
  const zeroPages = await call('POST', '/api/v1/scores', cookie, { title: 'x', scoreKey: 'k', sourceKind: 'pdf', pageCount: 0 }, 'sc-4')
  assert.equal(zeroPages.status, 400)
  const floatPages = await call('POST', '/api/v1/scores', cookie, { title: 'x', scoreKey: 'k', sourceKind: 'pdf', pageCount: 1.5 }, 'sc-5')
  assert.equal(floatPages.status, 400)
})

/* ── Kimi 视觉识谱 ── */

/** 上传一张图片并建一份 sourceKind=image 的曲谱,返回 { cookie, userId, score }。 */
async function seedImageScore(username, { suffix = '' } = {}) {
  const { cookie, userId } = await register(username)
  const media = await upload(cookie, `tab${suffix}.png`, 'image/png', PNG_BYTES, `seed-up-${username}`)
  const score = await createScore(cookie, {
    title: '识谱用谱', scoreKey: `rec-${username}`, sourcePath: media.path, sourceKind: 'image',
  }, `seed-sc-${username}`)
  return { cookie, userId, score }
}

test('识谱:他人曲谱 404;无源文件 / PDF 源 422(中文诚实报错)', async () => {
  const owner = await seedImageScore('p3-rec1')
  const stranger = await register('p3-rec2')
  const stolen = await call('POST', `/api/v1/scores/${owner.score.id}/recognize`, stranger.cookie, {}, 'rec-x')
  assert.equal(stolen.status, 404, '学员不能识谱其他学员的曲谱')

  const noSource = await createScore(owner.cookie, { title: '无源', scoreKey: 'no-src' }, 'rec-ns')
  const noSourceRes = await call('POST', `/api/v1/scores/${noSource.id}/recognize`, owner.cookie, {}, 'rec-ns-1')
  assert.equal(noSourceRes.status, 422)

  const pdfMedia = await upload(owner.cookie, 'score.pdf', 'application/pdf', PDF_BYTES, 'rec-pdf-up')
  const pdfScore = await createScore(owner.cookie, {
    title: 'PDF谱', scoreKey: 'pdf-src', sourcePath: pdfMedia.path, sourceKind: 'pdf', pageCount: 3,
  }, 'rec-pdf-sc')
  const pdfRes = await call('POST', `/api/v1/scores/${pdfScore.id}/recognize`, owner.cookie, {}, 'rec-pdf-1')
  assert.equal(pdfRes.status, 422)
  assert.match((await pdfRes.json()).error, /请上传清晰的曲谱照片进行识谱/)
})

test('识谱:未配置 MOONSHOT_API_KEY → 503,不写脏 draft', async () => {
  const { cookie, score } = await seedImageScore('p3-rec3')
  const res = await call('POST', `/api/v1/scores/${score.id}/recognize`, cookie, {}, 'rec-503')
  assert.equal(res.status, 503)
  assert.equal((await res.json()).error, 'Kimi 服务不可用，请稍后再试或直接手动校对')
  const detail = await (await call('GET', `/api/v1/scores/${score.id}`, cookie)).json()
  assert.equal(detail.score.draft, null, 'Kimi 不可用时不写 draft')
  assert.equal(detail.score.version, 1)
})

test('识谱成功:draft 落库(status/source/recognizedAt/字段),version+1,调用落 kimi_calls', async () => {
  const { cookie, userId, score } = await seedImageScore('p3-rec4')
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  process.env.MOONSHOT_VISION_MODEL = 'kimi-vision-test'
  const captured = []
  configureScoresDeps({ fetchImpl: fakeVisionKimi(FULL_RECOGNITION, captured) })

  const res = await call('POST', `/api/v1/scores/${score.id}/recognize`, cookie, {}, 'rec-ok-1')
  assert.equal(res.status, 200)
  const { score: done } = await res.json()
  assert.equal(done.version, 2, '识谱成功后版本 +1')
  assert.equal(done.draft.status, 'draft')
  assert.equal(done.draft.source, 'kimi')
  assert.equal(typeof done.draft.recognizedAt, 'string')
  assert.deepEqual(done.draft.needsReview, [], '高置信且无 unknown 时无需校对')
  assert.equal(done.draft.titleGuess, '小星星')
  assert.equal(done.draft.confidence, 0.92)
  assert.deepEqual(done.draft.jianpu, [1, 1, 5, 5, 6, 6, 5])

  // 请求确为视觉模型 + 图片以 base64 data URL 进 messages
  assert.equal(captured.length, 1, 'Kimi 只被调用一次')
  assert.equal(captured[0].body.model, 'kimi-vision-test', '视觉模型走 MOONSHOT_VISION_MODEL')
  const parts = captured[0].body.messages.find((message) => message.role === 'user').content
  const imagePart = parts.find((part) => part.type === 'image_url')
  assert.ok(imagePart.image_url.url.startsWith('data:image/png;base64,'), '图片以 data URL 形式发给 Kimi')
  assert.equal(captured[0].body.response_format.json_schema.name, 'score_recognition')

  // kimi_calls 审计:成功 + usage,Key 绝不落库
  const callRow = db.prepare('SELECT * FROM kimi_calls WHERE user_id = ?').get(userId)
  assert.equal(callRow.status, 'succeeded')
  assert.equal(callRow.model, 'kimi-vision-test')
  assert.equal(callRow.model_version, 'kimi-vision-2026-02')
  assert.equal(callRow.total_tokens, 150)
  assert.ok(!JSON.stringify(callRow).includes(FAKE_KEY), 'kimi_calls 里绝不能出现 Key')
})

test('识谱幂等:同键重放返回同一结果,不重复调 Kimi,版本不重复递增', async () => {
  const { cookie, score } = await seedImageScore('p3-rec5')
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  const captured = []
  configureScoresDeps({ fetchImpl: fakeVisionKimi(FULL_RECOGNITION, captured) })

  const first = await (await call('POST', `/api/v1/scores/${score.id}/recognize`, cookie, {}, 'rec-idem')).json()
  const replayRes = await call('POST', `/api/v1/scores/${score.id}/recognize`, cookie, {}, 'rec-idem')
  assert.equal(replayRes.status, 200)
  assert.deepEqual(await replayRes.json(), first)
  assert.equal(captured.length, 1, '重放不再调 Kimi')
  const detail = await (await call('GET', `/api/v1/scores/${score.id}`, cookie)).json()
  assert.equal(detail.score.version, 2, '重放不再递增版本')

  const conflict = await call('POST', `/api/v1/scores/${score.id}/recognize`, cookie, { hint: '不同体' }, 'rec-idem')
  assert.equal(conflict.status, 409, '同键不同请求体冲突')
})

test('低置信与 unknown 字段进入 needsReview', async () => {
  const { cookie, score } = await seedImageScore('p3-rec6')
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  const captured = []

  // 低置信:confidence 0.5 → 全部内容字段需人工校对(beats 本身也是 unknown)
  configureScoresDeps({ fetchImpl: fakeVisionKimi({ ...FULL_RECOGNITION, beats: 'unknown', confidence: 0.5, unknownFields: ['beats'] }, captured) })
  const low = await (await call('POST', `/api/v1/scores/${score.id}/recognize`, cookie, {}, 'rec-low')).json()
  assert.equal(low.score.draft.confidence, 0.5)
  assert.equal(low.score.draft.beats, 'unknown')
  for (const field of ['titleGuess', 'measures', 'beats', 'chords', 'tabEvents', 'jianpu', 'techniqueCandidates']) {
    assert.ok(low.score.draft.needsReview.includes(field), `低置信时 ${field} 应进 needsReview`)
  }

  // confidence 本身 unknown → 只标 confidence
  const another = await createScore(cookie, { title: '第二谱', scoreKey: 'rec-2', sourcePath: (await upload(cookie, 'b.png', 'image/png', PNG_BYTES, 'rec6-up2')).path, sourceKind: 'image' }, 'rec6-sc2')
  configureScoresDeps({ fetchImpl: fakeVisionKimi({ ...FULL_RECOGNITION, confidence: 'unknown' }, captured) })
  const unknownConfidence = await (await call('POST', `/api/v1/scores/${another.id}/recognize`, cookie, {}, 'rec-uc')).json()
  assert.deepEqual(unknownConfidence.score.draft.needsReview, ['confidence'])
})

test('识谱技巧候选只接受稳定技能 ID，目录外文本不会进入已确认谱', async () => {
  const { cookie, score } = await seedImageScore('p3-rec7')
  process.env.MOONSHOT_API_KEY = FAKE_KEY
  const captured = []
  configureScoresDeps({ fetchImpl: fakeVisionKimi({ ...FULL_RECOGNITION, techniqueCandidates: ['single-note', '击弦'] }, captured) })

  const result = await (await call('POST', `/api/v1/scores/${score.id}/recognize`, cookie, {}, 'rec-skill-id')).json()
  assert.deepEqual(result.score.draft.techniqueCandidates, ['single-note'])
  assert.match(captured[0].body.messages[1].content[0].text, /single-note/)
})
