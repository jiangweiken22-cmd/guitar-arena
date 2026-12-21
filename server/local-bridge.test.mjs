import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createServer } from 'node:net'
import { spawn } from 'node:child_process'
import test from 'node:test'

const bridgePath = new URL('./local-bridge.mjs', import.meta.url)

test('score-draft bridge rejects incomplete or malformed V2 provider events', async (t) => {
  for (const draft of [
    draftWith({ durationBeats: undefined, reviewState: undefined }),
    draftWith({ strings: [1, 2], frets: [3] }),
    { ...draftWith({}), unexpected: true },
  ]) {
    const response = await requestDraft(draft)
    assert.equal(response.status, 503)
    assert.deepEqual(response.body, {
      status: 'unavailable',
      reason: 'invalid-provider-response',
      retryable: false,
    })
  }
})

test('score-draft bridge asks the provider for all V2 event fields', async () => {
  const response = await requestDraft(draftWith({}))
  assert.equal(response.status, 200)
  assert.deepEqual(response.request.body.response_format.json_schema.schema.required, [
    'schemaVersion', 'title', 'tuning', 'tempoBpm', 'beatsPerBar', 'notation', 'rawMusicXml', 'events', 'provenance', 'warnings',
  ])
  assert.deepEqual(response.request.body.response_format.json_schema.schema.properties.tempoBpm.type, ['number', 'null'])
  assert.deepEqual(response.request.body.response_format.json_schema.schema.properties.beatsPerBar.type, ['integer', 'null'])
  assert.deepEqual(response.request.body.response_format.json_schema.schema.properties.events.items.required, [
    'id', 'bar', 'beat', 'durationBeats', 'kind', 'chord', 'strings', 'frets', 'strumDirection', 'fingers', 'confidence', 'reviewState',
  ])
})

test('score-draft bridge accepts null timing fields required by strict structured output', async () => {
  const response = await requestDraft({ ...draftWith({}), tempoBpm: null, beatsPerBar: null })
  assert.equal(response.status, 200)
  assert.equal(response.body.status, 'ready')
  assert.equal(response.body.draft.tempoBpm, null)
  assert.equal(response.body.draft.beatsPerBar, null)
})

test('score-draft bridge maps malformed upstream JSON to its provider contract', async () => {
  const response = await requestDraft(draftWith({}), { malformedProvider: true })
  assert.equal(response.status, 503)
  assert.deepEqual(response.body, {
    status: 'unavailable',
    reason: 'invalid-provider-response',
    retryable: false,
  })
})

test('score-draft calls Moonshot chat completions with kimi-k3 and the image dataUrl', async () => {
  const response = await requestDraft(draftWith({}))
  assert.equal(response.status, 200)
  assert.equal(response.body.status, 'ready')
  assert.equal(response.request.url, 'https://api.moonshot.cn/v1/chat/completions')
  assert.equal(response.request.headers.authorization, 'Bearer test-key')
  assert.equal(response.request.body.model, 'kimi-k3')
  const imagePart = response.request.body.messages.at(-1).content.find((part) => part.type === 'image_url')
  assert.equal(imagePart.image_url.url, 'data:image/png;base64,iVBORw0KGgo=')
  assert.equal(response.body.draft.provenance.providerId, 'kimi-vision')
  assert.equal(response.body.draft.provenance.modelVersion, 'kimi-k3')
})

test('score-draft honours the TINGXIAN_SCORE_MODEL override', async () => {
  const response = await requestDraft(draftWith({}), { scoreModel: 'kimi-k3-custom' })
  assert.equal(response.status, 200)
  assert.equal(response.request.body.model, 'kimi-k3-custom')
  assert.equal(response.body.draft.provenance.modelVersion, 'kimi-k3-custom')
})

test('score-draft prefers a well-formed body userApiKey over the environment key', async () => {
  const response = await requestDraft(draftWith({}), { userApiKey: 'sk-user-supplied-key-0123456789' })
  assert.equal(response.status, 200)
  assert.equal(response.request.headers.authorization, 'Bearer sk-user-supplied-key-0123456789')
})

test('score-draft treats malformed userApiKey values as missing and falls back', async () => {
  for (const userApiKey of ['not-a-key', 'sk-short', 'sk-has white space 0000', '', 42]) {
    const response = await requestDraft(draftWith({}), { userApiKey })
    assert.equal(response.status, 200)
    assert.equal(response.request.headers.authorization, 'Bearer test-key')
  }
})

test('score-draft reports missing-api-key when no credential is available', async () => {
  const response = await requestDraft(draftWith({}), { missingKey: true, userApiKey: 'sk-invalid' })
  assert.equal(response.status, 503)
  assert.deepEqual(response.body, { status: 'unavailable', reason: 'missing-api-key', retryable: false })
  assert.equal(response.request, undefined)
})

test('bridge rejects an invalid configured port with a concise startup error', async () => {
  const result = await runBridgeWithEnv({ TINGXIAN_BRIDGE_PORT: 'not-a-port' })
  assert.equal(result.code, 1)
  assert.match(result.output, /TINGXIAN_BRIDGE_PORT.*1 到 65535.*整数/)
  assert.doesNotMatch(result.output, /ERR_SOCKET_BAD_PORT/)
})

test('bridge reports a friendly error when its configured port is occupied', async () => {
  const occupied = createServer()
  occupied.listen(0, '127.0.0.1')
  await once(occupied, 'listening')
  const address = occupied.address()
  assert.ok(address && typeof address === 'object')
  try {
    const result = await runBridgeWithEnv({ TINGXIAN_BRIDGE_PORT: String(address.port) })
    assert.equal(result.code, 1)
    assert.match(result.output, new RegExp(`端口 ${address.port} 已被占用`))
    assert.doesNotMatch(result.output, /EADDRINUSE/)
  } finally {
    occupied.close()
    await once(occupied, 'close')
  }
})

test('image proxy retired: legacy MiniMax paths answer honest 501 without calling upstream', async () => {
  for (const pathname of [
    '/api/poster/upload',
    '/api/poster/submit',
    '/api/poster/file?path=tingxian-posters/x.png',
    '/api/poster/tasks/task-1',
    '/api/assets/submit',
    '/api/v1/assets/submit',
    '/api/v1/assets/tasks/v1-task-1',
    '/api/v1/assets/file?path=user-a/world-v1/avatar-idle/idle.webp',
    '/api/models/image',
  ]) {
    for (const method of ['GET', 'POST']) {
      const response = await requestBridge(pathname, method === 'POST' ? { method, body: {} } : { method })
      assert.equal(response.status, 501, `${method} ${pathname}`)
      const body = JSON.parse(response.body)
      assert.equal(body.code, 'image-proxy-retired')
      assert.match(body.error, /服务端 MiniMax/)
      assert.equal(response.request, undefined, '退役路径绝不呼叫上游')
    }
  }
})

test('score-draft rejects empty or malformed JSON bodies as 400 instead of 502', async () => {
  for (const rawBody of [undefined, '', '{oops', '[1,2,3]', 'null', '"text"']) {
    const response = await requestBridge('/api/score-draft', { method: 'POST', rawBody })
    assert.equal(response.status, 400)
    assert.deepEqual(JSON.parse(response.body), { status: 'invalid-request', errors: ['谱面请求无效'] })
    assert.equal(response.request, undefined)
  }
})

test('score-draft rejects MIME labels that do not match image bytes', async () => {
  const score = await requestBridge('/api/score-draft', {
    method: 'POST',
    body: {
      fileName: 'not-an-image.png', mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,AA==', pageNumber: 1,
    },
  })
  assert.equal(score.status, 400)
  assert.equal(score.request, undefined)
})

test('bridge answers retired image paths with 501 regardless of body shape, and never leaks upstream details', async () => {
  const retired = await requestBridge('/api/poster/upload', { method: 'POST', rawBody: 'null' })
  assert.equal(retired.status, 501)
  assert.deepEqual(JSON.parse(retired.body).code, 'image-proxy-retired')
  assert.equal(retired.request, undefined)

  const retiredV1 = await requestBridge('/api/v1/assets/submit', { method: 'POST', rawBody: '{oops' })
  assert.equal(retiredV1.status, 501)
  assert.equal(retiredV1.request, undefined)
})

test('health endpoint answers locally; image-model endpoint is retired', async () => {
  const health = await requestBridge('/api/health')
  assert.equal(health.status, 200)
  const healthBody = JSON.parse(health.body)
  assert.equal(healthBody.ok, true)
  assert.equal(healthBody.service, 'tingxian-bridge')
  assert.equal(healthBody.imageGeneration, 'cloud-kimi')
  assert.equal(health.request, undefined, '健康检查不再代理上游')

  const model = await requestBridge('/api/models/image')
  assert.equal(model.status, 501)
  assert.equal(model.request, undefined)

  for (const method of ['POST', 'PUT']) {
    const response = await requestBridge('/api/health', { method, body: { unexpected: true } })
    assert.equal(response.status, 404)
    assert.deepEqual(JSON.parse(response.body), { error: 'not-found' })
    assert.equal(response.request, undefined)
  }
})

test('bridge rejects object-valued score fields before coercion', async () => {
  const score = await requestBridge('/api/score-draft', {
    method: 'POST',
    body: {
      fileName: {},
      mimeType: 'image/png',
      dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
      pageNumber: 1,
    },
  })
  assert.equal(score.status, 400)
  assert.deepEqual(JSON.parse(score.body), { status: 'invalid-request', errors: ['谱面请求无效'] })
  assert.equal(score.request, undefined)
})

async function requestDraft(draft, { malformedProvider = false, userApiKey, scoreModel, missingKey = false } = {}) {
  const port = await unusedPort()
  const tempDirectory = await mkdtemp(join(tmpdir(), 'tingxian-bridge-'))
  const preloadPath = join(tempDirectory, 'mock-fetch.mjs')
  const requestPath = join(tempDirectory, 'provider-request.json')
  await writeFile(preloadPath, `
import { writeFile } from 'node:fs/promises'
globalThis.fetch = async (url, init) => {
  await writeFile(process.env.TEST_SCORE_REQUEST_PATH, JSON.stringify({
    url: String(url),
    headers: init.headers,
    body: JSON.parse(init.body),
  }))
  return {
    ok: true,
    status: 200,
    json: async () => {
      if (process.env.TEST_SCORE_BAD_JSON === '1') throw new Error('provider returned malformed JSON')
      return { choices: [{ message: { content: process.env.TEST_SCORE_DRAFT } }] }
    },
  }
}
`)

  const env = {
    ...process.env,
    TINGXIAN_BRIDGE_PORT: String(port),
    TEST_SCORE_DRAFT: JSON.stringify(draft),
    TEST_SCORE_REQUEST_PATH: requestPath,
    TEST_SCORE_BAD_JSON: malformedProvider ? '1' : '0',
  }
  if (missingKey) {
    delete env.MOONSHOT_API_KEY
    delete env.KIMI_API_KEY
    env.TINGXIAN_KIMI_CREDENTIAL_PATH = join(tempDirectory, 'no-such-credential.json')
  } else {
    env.MOONSHOT_API_KEY = 'test-key'
  }
  if (scoreModel) env.TINGXIAN_SCORE_MODEL = scoreModel
  const child = spawn(process.execPath, ['--import', preloadPath, bridgePath.pathname], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })

  try {
    await waitForBridge(child, () => output.includes(`127.0.0.1:${port}`))
    const response = await fetch(`http://127.0.0.1:${port}/api/score-draft`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        fileName: 'score.png',
        mimeType: 'image/png',
        dataUrl: 'data:image/png;base64,iVBORw0KGgo=',
        pageNumber: 1,
        byteLength: 1,
        ...(userApiKey !== undefined ? { userApiKey } : {}),
      }),
    })
    const request = await readFile(requestPath, 'utf8').then(JSON.parse).catch(() => undefined)
    return { status: response.status, body: await response.json(), request }
  } finally {
    child.kill('SIGINT')
    await once(child, 'exit').catch(() => undefined)
    await rm(tempDirectory, { recursive: true, force: true })
  }
}

async function runBridgeWithEnv(overrides) {
  const child = spawn(process.execPath, [bridgePath.pathname], {
    env: { ...process.env, ...overrides },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })
  const [code, signal] = await once(child, 'exit')
  return { code, signal, output }
}

async function requestBridge(pathname, { method = 'GET', body, rawBody, origin, headers = { 'content-type': 'application/json' }, upstreamStatus = 200, upstreamBody = {} } = {}) {
  const port = await unusedPort()
  const tempDirectory = await mkdtemp(join(tmpdir(), 'tingxian-bridge-regression-'))
  const preloadPath = join(tempDirectory, 'mock-fetch.mjs')
  const requestPath = join(tempDirectory, 'bridge-request.json')
  await writeFile(preloadPath, `
import { writeFile } from 'node:fs/promises'
globalThis.fetch = async (url, init = {}) => {
  await writeFile(process.env.TEST_BRIDGE_REQUEST_PATH, JSON.stringify({
    url: String(url),
    method: init.method,
    body: typeof init.body === 'string' ? init.body : undefined,
  }))
  return {
    ok: Number(process.env.TEST_BRIDGE_STATUS) >= 200 && Number(process.env.TEST_BRIDGE_STATUS) < 300,
    status: Number(process.env.TEST_BRIDGE_STATUS),
    headers: { get: () => 'application/json' },
    arrayBuffer: async () => Buffer.from(process.env.TEST_BRIDGE_RESPONSE, 'utf8'),
  }
}
`)

  const child = spawn(process.execPath, ['--import', preloadPath, bridgePath.pathname], {
    env: {
      ...process.env,
      TINGXIAN_BRIDGE_PORT: String(port),
      TEST_BRIDGE_REQUEST_PATH: requestPath,
      TEST_BRIDGE_STATUS: String(upstreamStatus),
      TEST_BRIDGE_RESPONSE: JSON.stringify(upstreamBody),
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })

  try {
    await waitForBridge(child, () => output.includes(`127.0.0.1:${port}`))
    const init = { method, headers: { ...headers, ...(origin ? { origin } : {}) } }
    if (rawBody !== undefined) init.body = rawBody
    else if (body !== undefined) init.body = JSON.stringify(body)
    const response = await fetch(`http://127.0.0.1:${port}${pathname}`, init)
    const request = await readFile(requestPath, 'utf8').then(JSON.parse).catch(() => undefined)
    return { status: response.status, body: await response.text(), request }
  } finally {
    child.kill('SIGINT')
    await once(child, 'exit').catch(() => undefined)
    await rm(tempDirectory, { recursive: true, force: true })
  }
}

function draftWith(event) {
  return {
    schemaVersion: 2,
    title: '练习',
    tuning: 'standard',
    notation: 'tab',
    rawMusicXml: null,
    events: [{
      id: '1',
      bar: 1,
      beat: 1,
      durationBeats: 1,
      kind: 'note',
      chord: null,
      strings: [1],
      frets: [3],
      strumDirection: null,
      fingers: null,
      confidence: 0.9,
      reviewState: 'needs-review',
      ...event,
    }],
    provenance: { providerId: 'kimi-vision', modelVersion: 'test', inputHash: 'sha256:test' },
    warnings: [],
  }
}

async function unusedPort() {
  const server = createServer()
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  server.close()
  await once(server, 'close')
  return address.port
}

async function waitForBridge(child, ready) {
  await new Promise((resolve, reject) => {
    const timeout = setTimeout(() => finish(() => reject(new Error('bridge did not start'))), 5_000)
    const interval = setInterval(() => {
      if (ready()) finish(resolve)
    }, 10)
    const onExit = (code) => finish(() => reject(new Error(`bridge exited early: ${code}`)))
    child.once('exit', onExit)
    function finish(callback) {
      clearTimeout(timeout)
      clearInterval(interval)
      child.off('exit', onExit)
      callback()
    }
  })
}

const SAMPLE_VIDEO_REVIEW = {
  summary: '整体节奏不错，左手手型有进步空间，继续加油。',
  strengths: [{ title: '节奏稳定', detail: '00:12 起的八分音符弹得很均匀。' }],
  improvements: [{ title: '左手按弦姿势', detail: '00:20 附近手指可以再立起来一些。' }],
}
const SAMPLE_VIDEO_BYTES = Buffer.concat([Buffer.alloc(4), Buffer.from('ftypisom'), Buffer.alloc(16)])
const SAMPLE_VIDEO_DATA_URL = `data:video/mp4;base64,${SAMPLE_VIDEO_BYTES.toString('base64')}`
const SAMPLE_VIDEO_BODY = {
  fileName: 'practice.mp4',
  mimeType: 'video/mp4',
  dataUrl: SAMPLE_VIDEO_DATA_URL,
  metrics: { pitchDeviationCents: { mean: 12.5 }, tempoStability: 0.86, pauses: 2 },
  scoreTitle: '欢乐颂',
}

test('video-review rejects invalid requests before calling Kimi', async () => {
  for (const body of [
    { ...SAMPLE_VIDEO_BODY, mimeType: 'video/avi', dataUrl: SAMPLE_VIDEO_DATA_URL.replace('data:video/mp4', 'data:video/avi') },
    { ...SAMPLE_VIDEO_BODY, dataUrl: 'data:video/mp4;base64,AA==' },
    { fileName: 'practice.mp4', mimeType: 'video/mp4' },
    { ...SAMPLE_VIDEO_BODY, metrics: [1, 2, 3] },
    { ...SAMPLE_VIDEO_BODY, scoreTitle: 42 },
    { ...SAMPLE_VIDEO_BODY, fileName: '../practice.mp4' },
  ]) {
    const response = await requestVideoReview(body)
    assert.equal(response.status, 400)
    assert.deepEqual(response.body, { status: 'invalid-request', errors: ['视频点评请求无效'] })
    assert.deepEqual(response.requests, [])
  }
})

test('video-review reports missing-api-key when no Kimi credential is available', async () => {
  const response = await requestVideoReview(SAMPLE_VIDEO_BODY, { missingKey: true })
  assert.equal(response.status, 503)
  assert.deepEqual(response.body, { status: 'unavailable', reason: 'missing-api-key', retryable: false })
  assert.deepEqual(response.requests, [])
})

test('video-review maps Kimi upload failures to its availability contract', async () => {
  const failed = await requestVideoReview(SAMPLE_VIDEO_BODY, { uploadStatus: 500 })
  assert.equal(failed.status, 503)
  assert.deepEqual(failed.body, { status: 'unavailable', reason: 'provider-unavailable', retryable: true })
  assert.equal(failed.requests.length, 1)
  assert.ok(failed.requests[0].url.endsWith('/files'))

  const unauthorized = await requestVideoReview(SAMPLE_VIDEO_BODY, { uploadStatus: 401 })
  assert.equal(unauthorized.status, 503)
  assert.deepEqual(unauthorized.body, { status: 'unavailable', reason: 'unauthorized', retryable: false })

  const chatFailed = await requestVideoReview(SAMPLE_VIDEO_BODY, { chatStatus: 500 })
  assert.equal(chatFailed.status, 503)
  assert.deepEqual(chatFailed.body, { status: 'unavailable', reason: 'provider-unavailable', retryable: true })
})

test('video-review uploads the video and asks kimi-k3 with metrics and score title', async () => {
  const response = await requestVideoReview(SAMPLE_VIDEO_BODY)
  assert.equal(response.status, 200)
  assert.deepEqual(response.body, { status: 'ready', review: SAMPLE_VIDEO_REVIEW, providerId: 'kimi-k3', usage: { prompt_tokens: 1200, completion_tokens: 320, total_tokens: 1520 } })

  assert.equal(response.requests.length, 2)
  const [upload, chat] = response.requests
  assert.ok(upload.url.endsWith('/files'))
  assert.equal(upload.method, 'POST')
  assert.equal(upload.form.purpose, 'video')
  assert.equal(upload.form.fileName, 'practice.mp4')
  assert.equal(upload.form.fileType, 'video/mp4')

  assert.ok(chat.url.endsWith('/chat/completions'))
  assert.equal(chat.json.model, 'kimi-k3')
  assert.equal(chat.json.response_format.type, 'json_schema')
  const content = chat.json.messages.at(-1).content
  const videoPart = content.find((part) => part.type === 'video_url')
  const textPart = content.find((part) => part.type === 'text')
  assert.equal(videoPart.video_url.url, 'ms://file-abc123')
  assert.match(textPart.text, /欢乐颂/)
  assert.match(textPart.text, /pitchDeviationCents/)
  assert.match(chat.json.messages[0].content, /专业的吉他陪练老师/)
})

test('video-review rejects disallowed origins without calling Kimi', async () => {
  const response = await requestVideoReview(SAMPLE_VIDEO_BODY, { origin: 'http://example.test' })
  assert.equal(response.status, 403)
  assert.deepEqual(response.body, { error: 'origin-not-allowed' })
  assert.deepEqual(response.requests, [])
})

test('video-review prefers a well-formed body userApiKey over the environment key', async () => {
  const response = await requestVideoReview({ ...SAMPLE_VIDEO_BODY, userApiKey: 'sk-user-supplied-key-0123456789' })
  assert.equal(response.status, 200)
  assert.equal(response.requests.length, 2)
  assert.equal(response.requests[0].authorization, 'Bearer sk-user-supplied-key-0123456789')
  assert.equal(response.requests[1].authorization, 'Bearer sk-user-supplied-key-0123456789')
})

test('video-review treats malformed userApiKey values as missing and falls back', async () => {
  for (const userApiKey of ['not-a-key', 'sk-short', 'sk-has white space 0000', 42]) {
    const response = await requestVideoReview({ ...SAMPLE_VIDEO_BODY, userApiKey })
    assert.equal(response.status, 200)
    assert.equal(response.requests[0].authorization, 'Bearer test-kimi-key')
  }
})

test('moonshot-ping validates the environment key against the models endpoint', async () => {
  const response = await requestPing({})
  assert.equal(response.status, 200)
  assert.deepEqual(response.body, { ok: true })
  assert.equal(response.requests.length, 1)
  assert.equal(response.requests[0].url, 'https://api.moonshot.cn/v1/models')
  assert.equal(response.requests[0].method, undefined) // fetch 默认 GET
  assert.equal(response.requests[0].authorization, 'Bearer test-kimi-key')
})

test('moonshot-ping works without a JSON body and prefers a well-formed userApiKey', async () => {
  const noBody = await requestPing(undefined)
  assert.equal(noBody.status, 200)
  assert.deepEqual(noBody.body, { ok: true })
  assert.equal(noBody.requests[0].authorization, 'Bearer test-kimi-key')

  const userKey = await requestPing({ userApiKey: 'sk-user-supplied-key-0123456789' })
  assert.equal(userKey.status, 200)
  assert.deepEqual(userKey.body, { ok: true })
  assert.equal(userKey.requests[0].authorization, 'Bearer sk-user-supplied-key-0123456789')
})

test('moonshot-ping treats malformed userApiKey values as missing and falls back', async () => {
  for (const userApiKey of ['not-a-key', 'sk-short', 'sk-has white space 0000', 42]) {
    const response = await requestPing({ userApiKey })
    assert.equal(response.status, 200)
    assert.deepEqual(response.body, { ok: true })
    assert.equal(response.requests[0].authorization, 'Bearer test-kimi-key')
  }
})

test('moonshot-ping reports missing-api-key without calling upstream', async () => {
  const response = await requestPing({ userApiKey: 'sk-invalid' }, { missingKey: true })
  assert.equal(response.status, 200)
  assert.deepEqual(response.body, { ok: false, reason: 'missing-api-key' })
  assert.deepEqual(response.requests, [])
})

test('moonshot-ping maps upstream failures to a reason', async () => {
  const unauthorized = await requestPing({}, { modelsStatus: 401 })
  assert.equal(unauthorized.status, 200)
  assert.deepEqual(unauthorized.body, { ok: false, reason: 'unauthorized' })

  const failed = await requestPing({}, { modelsStatus: 500 })
  assert.equal(failed.status, 200)
  assert.deepEqual(failed.body, { ok: false, reason: 'provider-unavailable' })
})

async function requestPing(body, { modelsStatus = 200, missingKey = false } = {}) {
  const port = await unusedPort()
  const tempDirectory = await mkdtemp(join(tmpdir(), 'tingxian-ping-bridge-'))
  const preloadPath = join(tempDirectory, 'mock-fetch.mjs')
  const requestPath = join(tempDirectory, 'ping-requests.json')
  await writeFile(preloadPath, `
import { appendFile } from 'node:fs/promises'
globalThis.fetch = async (url, init = {}) => {
  const target = String(url)
  await appendFile(process.env.TEST_PING_REQUEST_PATH, JSON.stringify({ url: target, method: init.method, authorization: init.headers?.authorization }) + '\\n')
  if (target === 'https://api.moonshot.cn/v1/models') {
    const status = Number(process.env.TEST_PING_STATUS)
    return { ok: status >= 200 && status < 300, status, json: async () => ({ data: [] }) }
  }
  throw new Error('unexpected target: ' + target)
}
`)

  const env = {
    ...process.env,
    TINGXIAN_BRIDGE_PORT: String(port),
    TEST_PING_REQUEST_PATH: requestPath,
    TEST_PING_STATUS: String(modelsStatus),
  }
  if (missingKey) {
    delete env.MOONSHOT_API_KEY
    delete env.KIMI_API_KEY
    env.TINGXIAN_KIMI_CREDENTIAL_PATH = join(tempDirectory, 'no-such-credential.json')
  } else {
    env.MOONSHOT_API_KEY = 'test-kimi-key'
  }
  const child = spawn(process.execPath, ['--import', preloadPath, bridgePath.pathname], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })

  try {
    await waitForBridge(child, () => output.includes(`127.0.0.1:${port}`))
    const response = await fetch(`http://127.0.0.1:${port}/api/moonshot-ping`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    })
    const requests = await readFile(requestPath, 'utf8')
      .then((value) => value.trim().split('\n').filter(Boolean).map(JSON.parse))
      .catch(() => [])
    return { status: response.status, body: await response.json(), requests }
  } finally {
    child.kill('SIGINT')
    await once(child, 'exit').catch(() => undefined)
    await rm(tempDirectory, { recursive: true, force: true })
  }
}

async function requestVideoReview(body, { uploadStatus = 200, chatStatus = 200, review = SAMPLE_VIDEO_REVIEW, origin, missingKey = false } = {}) {
  const port = await unusedPort()
  const tempDirectory = await mkdtemp(join(tmpdir(), 'tingxian-video-bridge-'))
  const preloadPath = join(tempDirectory, 'mock-fetch.mjs')
  const requestPath = join(tempDirectory, 'video-requests.json')
  await writeFile(preloadPath, `
import { appendFile } from 'node:fs/promises'
globalThis.fetch = async (url, init = {}) => {
  const target = String(url)
  const record = { url: target, method: init.method, authorization: init.headers?.authorization }
  if (typeof init.body === 'string') record.json = JSON.parse(init.body)
  else if (init.body && typeof init.body.get === 'function') {
    const file = init.body.get('file')
    record.form = { purpose: init.body.get('purpose'), fileName: file?.name, fileType: file?.type }
  }
  await appendFile(process.env.TEST_VIDEO_REQUEST_PATH, JSON.stringify(record) + '\\n')
  const reply = (value, status) => ({ ok: status >= 200 && status < 300, status, json: async () => value })
  if (target.endsWith('/files')) {
    const status = Number(process.env.TEST_VIDEO_UPLOAD_STATUS)
    return reply(status === 200 ? { id: 'file-abc123' } : { error: { message: 'upload failed' } }, status)
  }
  if (target.endsWith('/chat/completions')) {
    const status = Number(process.env.TEST_VIDEO_CHAT_STATUS)
    return reply(status === 200 ? { choices: [{ message: { content: process.env.TEST_VIDEO_REVIEW } }], usage: { prompt_tokens: 1200, completion_tokens: 320, total_tokens: 1520 } } : { error: { message: 'chat failed' } }, status)
  }
  throw new Error('unexpected target: ' + target)
}
`)

  const env = {
    ...process.env,
    TINGXIAN_BRIDGE_PORT: String(port),
    TEST_VIDEO_REQUEST_PATH: requestPath,
    TEST_VIDEO_UPLOAD_STATUS: String(uploadStatus),
    TEST_VIDEO_CHAT_STATUS: String(chatStatus),
    TEST_VIDEO_REVIEW: JSON.stringify(review),
  }
  if (missingKey) {
    delete env.MOONSHOT_API_KEY
    delete env.KIMI_API_KEY
    env.TINGXIAN_KIMI_CREDENTIAL_PATH = join(tempDirectory, 'no-such-credential.json')
  } else {
    env.MOONSHOT_API_KEY = 'test-kimi-key'
  }
  const child = spawn(process.execPath, ['--import', preloadPath, bridgePath.pathname], {
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  let output = ''
  child.stdout.on('data', (chunk) => { output += chunk })
  child.stderr.on('data', (chunk) => { output += chunk })

  try {
    await waitForBridge(child, () => output.includes(`127.0.0.1:${port}`))
    const response = await fetch(`http://127.0.0.1:${port}/api/video-review`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...(origin ? { origin } : {}) },
      body: JSON.stringify(body),
    })
    const requests = await readFile(requestPath, 'utf8')
      .then((value) => value.trim().split('\n').filter(Boolean).map(JSON.parse))
      .catch(() => [])
    return { status: response.status, body: await response.json(), requests }
  } finally {
    child.kill('SIGINT')
    await once(child, 'exit').catch(() => undefined)
    await rm(tempDirectory, { recursive: true, force: true })
  }
}
