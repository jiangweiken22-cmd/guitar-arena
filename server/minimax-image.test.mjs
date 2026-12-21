/**
 * MiniMax 图片供应商(minimax-image.mjs):
 * - 同契约:任务元数据校验 / 幂等预查(provider='minimax')/ 落盘与返回结构;
 * - 原生 JPEG:format 如实返回 'jpg',落盘 .jpg;
 * - 诚实失败:无 Key → MINIMAX_UNAVAILABLE;HTTP 429 / base_resp 1002 → MINIMAX_RATE_LIMIT;
 *   缺图 → MINIMAX_BAD_OUTPUT;Key 绝不进错误消息;
 * - 尺寸契约:512-2048 且 8 的倍数,越界 MINIMAX_TASK_INVALID,绝不发起请求;svg 拒绝;
 * - 透明底替代方案:transparent=true 自动追加纯色背景指令;
 * - 人物锚定:referenceAssetPaths 转 subject_reference data URL;读不到/超限明确失败;
 * - 提示词长度:>1500 字符截断保头尾(尾部禁令不丢);
 * - Key 来源:env MINIMAX_API_KEY → 配置中心 minimax.apiKey(加密存储)。
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { deflateSync } from 'node:zlib'
import { rasterFixture as validImage } from './test-raster-fixture.mjs'
import { publishConfigChanges, getConfigRevision } from './config-center.mjs'
import { openDatabase } from './db.mjs'
import {
  MINIMAX_CUTOUT_BACKGROUND_DIRECTIVE,
  MINIMAX_IMAGE_MAX_PROMPT_CHARS,
  MinimaxImageError,
  clampMinimaxPrompt,
  createMinimaxImageProvider,
  detectRasterMetadata,
  minimaxResponseShape,
} from './minimax-image.mjs'

const FAKE_KEY = 'sk-cp-minimax-test-secret-key'

function makeTask(overrides = {}) {
  return {
    userId: 'user-minimax',
    worldId: 'world-1',
    generationVersion: 'gen-1',
    kind: 'equipment',
    variant: 'gear-tent',
    idempotencyKey: 'task-1',
    ...overrides,
  }
}

function makeMediaDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'minimax-image-test-'))
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }
}

function headerOnlyJpeg(width = 1024, height = 1024) {
  return Buffer.from([
    0xff, 0xd8,
    0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x11, 0x08,
    (height >> 8) & 0xff, height & 0xff, (width >> 8) & 0xff, width & 0xff,
    0x03, 0x01, 0x11, 0x00, 0x02, 0x11, 0x00, 0x03, 0x11, 0x00,
    0xff, 0xd9,
  ])
}

function headerOnlyPng(width = 512, height = 768) {
  const bytes = Buffer.alloc(33)
  Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').copy(bytes)
  bytes.writeUInt32BE(width, 16)
  bytes.writeUInt32BE(height, 20)
  bytes[24] = 8
  bytes[25] = 6
  return bytes
}

function fakeWebp() {
  return Buffer.from([0x52, 0x49, 0x46, 0x46, 0x04, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50])
}

const minimaxFetch = (bytes = validImage('jpg'), model = 'image-01-live') => async () => jsonResponse({
  model,
  data: { image_base64: [bytes.toString('base64')] },
  metadata: { success_count: 1 },
  base_resp: { status_code: 0, status_msg: 'success' },
})

function withEnv(patch, fn) {
  const keys = ['MINIMAX_API_KEY', 'MINIMAX_BASE_URL', 'MINIMAX_IMAGE_MODEL', 'MOONSHOT_API_KEY']
  const saved = Object.fromEntries(keys.map((key) => [key, process.env[key]]))
  for (const key of keys) delete process.env[key]
  Object.assign(process.env, patch)
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      for (const key of keys) {
        if (saved[key] === undefined) delete process.env[key]
        else process.env[key] = saved[key]
      }
    })
}

function generateInput(overrides = {}) {
  return {
    task: makeTask(),
    prompt: 'A cute little tent for a child character, picture-book style.',
    width: 1024,
    height: 1024,
    format: 'webp',
    transparent: true,
    ...overrides,
  }
}

test('位图成功:base64 落盘 .jpg、format 如实 jpg、kimi_calls provider=minimax', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    const requests = []
    try {
      const provider = createMinimaxImageProvider({
        db,
        mediaDir,
        fetchImpl: async (_url, init) => {
          requests.push(JSON.parse(init.body))
          const response = await minimaxFetch()()
          const payload = JSON.parse(await response.text())
          delete payload.model
          return jsonResponse(payload)
        },
      })
      const result = await provider.generate(generateInput())
      assert.equal(result.format, 'jpg')
      assert.equal(result.cached, false)
      assert.equal(result.modelVersion, 'image-01-live')
      assert.equal(requests[0].model, 'image-01-live', '请求必须实际使用生产默认模型')
      assert.equal(requests[0].aspect_ratio, '1:1')
      assert.ok(!('width' in requests[0]) && !('height' in requests[0]), 'image-01-live uses aspect_ratio, not pixel dimensions')
      const fullPath = path.join(mediaDir, result.assetPath)
      assert.ok(result.assetPath.endsWith('.jpg'), '落盘 .jpg')
      assert.deepEqual(fs.readFileSync(fullPath), validImage('jpg'))
      const rows = db.prepare("SELECT * FROM kimi_calls WHERE user_id = ?").all('user-minimax')
      assert.equal(rows.length, 1)
      assert.equal(rows[0].provider, 'minimax')
      assert.equal(rows[0].status, 'succeeded')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('image-01-live 将像素尺寸契约映射为受支持的宽高比', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    const requests = []
    try {
      const provider = createMinimaxImageProvider({
        mediaDir,
        fetchImpl: async (_url, init) => {
          requests.push(JSON.parse(init.body))
          return minimaxFetch(validImage('jpg', 1024, 1536))()
        },
      })
      await provider.generate(generateInput({ width: 1024, height: 1536, assetRelativePath: 'u/tall.jpg' }))
      assert.equal(requests[0].aspect_ratio, '2:3')
      assert.ok(!('width' in requests[0]) && !('height' in requests[0]))
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('横屏图片必须保持请求比例，允许不同分辨率和一像素舍入', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    try {
      for (const [index, [width, height]] of [[1536, 864], [1024, 576], [1024, 575]].entries()) {
        const requests = []
        const provider = createMinimaxImageProvider({
          mediaDir,
          fetchImpl: async (_url, init) => {
            requests.push(JSON.parse(init.body))
            return minimaxFetch(validImage('png', width, height))()
          },
        })
        const result = await provider.generate(generateInput({
          width: 1536, height: 864, assetRelativePath: `landscape-${index}.png`,
        }))
        assert.equal(requests[0].aspect_ratio, '16:9')
        assert.equal(result.width, width)
        assert.equal(result.height, height)
      }
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('横屏请求返回方图或超出舍入容差时不得落盘或记成功', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      for (const [index, [width, height]] of [[1024, 1024], [1024, 574], [1456, 800]].entries()) {
        const provider = createMinimaxImageProvider({ db, mediaDir, fetchImpl: minimaxFetch(validImage('png', width, height)) })
        await assert.rejects(() => provider.generate(generateInput({
          width: 1536, height: 864, assetRelativePath: `wrong-ratio-${index}.png`,
        })), (error) => error.code === 'MINIMAX_BAD_OUTPUT' && /宽高比不符/.test(error.message))
      }
      assert.equal(db.prepare("SELECT COUNT(*) n FROM kimi_calls WHERE status='succeeded'").get().n, 0)
      assert.equal(db.prepare("SELECT COUNT(*) n FROM kimi_calls WHERE status='failed'").get().n, 3)
      assert.deepEqual(fs.readdirSync(mediaDir), [])
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('image-01-live 允许真实 16px 网格小于 0.5% 的比例量化，其他模型不放宽', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    try {
      const bytes = validImage('jpg', 1456, 816)
      const live = createMinimaxImageProvider({ mediaDir, fetchImpl: minimaxFetch(bytes) })
      const result = await live.generate(generateInput({ width: 1536, height: 864, assetRelativePath: 'live-quantized.jpg' }))
      assert.equal(result.width, 1456)
      assert.equal(result.height, 816)
      const exactModel = createMinimaxImageProvider({ mediaDir, imageModel: 'image-01', fetchImpl: minimaxFetch(bytes, 'image-01') })
      await assert.rejects(() => exactModel.generate(generateInput({ width: 1536, height: 864, assetRelativePath: 'non-live-quantized.jpg' })),
        (error) => error.code === 'MINIMAX_BAD_OUTPUT')
      assert.equal(fs.existsSync(path.join(mediaDir, 'non-live-quantized.jpg')), false)
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('每日知识卡允许供应商近 9:16 原图，其他任务仍严格拒绝错误比例', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    const nearPortrait = validImage('jpg', 1536, 2752)
    try {
      const daily = createMinimaxImageProvider({
        mediaDir,
        fetchImpl: minimaxFetch(nearPortrait),
      })
      const result = await daily.generate(generateInput({
        task: makeTask({ kind: 'daily-knowledge-card', variant: 'six-strings', idempotencyKey: 'daily-source' }),
        width: 1152,
        height: 2048,
        assetRelativePath: 'user-minimax/daily-source.jpg',
      }))
      assert.deepEqual([result.width, result.height], [1536, 2752])
      assert.ok(fs.existsSync(path.join(mediaDir, result.assetPath)))

      const other = createMinimaxImageProvider({
        mediaDir,
        fetchImpl: minimaxFetch(nearPortrait),
      })
      await assert.rejects(() => other.generate(generateInput({
        task: makeTask({ kind: 'equipment', variant: 'wrong-ratio', idempotencyKey: 'non-daily-source' }),
        width: 1152,
        height: 2048,
        assetRelativePath: 'user-minimax/non-daily-source.jpg',
      })), (error) => error.code === 'MINIMAX_BAD_OUTPUT' && /宽高比不符/.test(error.message))
      assert.equal(fs.existsSync(path.join(mediaDir, 'user-minimax/non-daily-source.jpg')), false)
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('缓存图片也必须保持请求比例，不静默拉伸或再次付费', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    let calls = 0
    try {
      const provider = createMinimaxImageProvider({
        db, mediaDir,
        fetchImpl: async () => { calls += 1; return minimaxFetch(validImage('png', 1024, 576))() },
      })
      const input = generateInput({ width: 1536, height: 864 })
      const first = await provider.generate(input)
      fs.writeFileSync(path.join(mediaDir, first.assetPath), validImage('png', 1024, 1024))
      await assert.rejects(() => provider.generate(input), (error) => error.code === 'MINIMAX_BAD_OUTPUT' && /宽高比不符/.test(error.message))
      assert.equal(calls, 1)
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('幂等:同一输入重试命中缓存,不再调用上游,不重复落库', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    let calls = 0
    try {
      const provider = createMinimaxImageProvider({
        db, mediaDir,
        fetchImpl: async () => { calls += 1; return minimaxFetch()() },
      })
      const input = generateInput()
      const first = await provider.generate(input)
      const second = await provider.generate(input)
      assert.equal(first.cached, false)
      assert.equal(second.cached, true)
      assert.equal(calls, 1, '第二次命中缓存不再请求上游')
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM kimi_calls WHERE status = 'succeeded'").get().n, 1)
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('参考内容参与缓存：同路径换图不命中旧图，恢复原参考重放原素材且不覆盖历史', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    fs.mkdirSync(path.join(mediaDir, 'ref'))
    const referencePath = path.join(mediaDir, 'ref/approved.png')
    const original = validImage('png', 512, 512)
    const replacement = validImage('png', 640, 640)
    fs.writeFileSync(referencePath, original)
    const seen = []
    try {
      const provider = createMinimaxImageProvider({ db, mediaDir, fetchImpl: async (_url, init) => {
        seen.push(JSON.parse(init.body))
        return minimaxFetch(validImage('jpg', seen.length === 1 ? 512 : 1024, seen.length === 1 ? 512 : 1024))()
      } })
      const input = generateInput({ referenceAssetPaths: ['ref/approved.png'], assetRelativePath: 'user-minimax/action.jpg' })
      const first = await provider.generate(input)
      const firstBytes = fs.readFileSync(path.join(mediaDir, first.assetPath))
      assert.equal((await provider.generate(input)).cached, true)
      fs.writeFileSync(referencePath, replacement)
      const changed = await provider.generate(input)
      assert.equal(changed.cached, false)
      assert.notEqual(changed.inputHash, first.inputHash)
      assert.notEqual(changed.assetPath, first.assetPath)
      assert.equal((await provider.generate(input)).cached, true)
      assert.deepEqual(fs.readFileSync(path.join(mediaDir, first.assetPath)), firstBytes)
      assert.deepEqual(Buffer.from(seen[1].subject_reference[0].image_file.split(',')[1], 'base64'), replacement)
      fs.writeFileSync(referencePath, original)
      const restored = await provider.generate(input)
      assert.equal(restored.cached, true)
      assert.equal(restored.assetPath, first.assetPath)
      assert.deepEqual(fs.readFileSync(path.join(mediaDir, restored.assetPath)), firstBytes)
      assert.equal(seen.length, 2)
    } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
  }))

test('已有生成缓存也不能绕过缺失或不支持格式的参考校验', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    fs.mkdirSync(path.join(mediaDir, 'ref'))
    const referencePath = path.join(mediaDir, 'ref/approved.png')
    fs.writeFileSync(referencePath, validImage('png'))
    let calls = 0
    try {
      const provider = createMinimaxImageProvider({ db, mediaDir, fetchImpl: async () => { calls += 1; return minimaxFetch()() } })
      const input = generateInput({ referenceAssetPaths: ['ref/approved.png'] })
      await provider.generate(input)
      fs.unlinkSync(referencePath)
      await assert.rejects(() => provider.generate(input), (error) => error.code === 'REFERENCE_ASSET_UNAVAILABLE')
      fs.writeFileSync(referencePath, Buffer.from('not an image'))
      await assert.rejects(() => provider.generate(input), (error) => error.code === 'REFERENCE_ASSET_UNAVAILABLE')
      assert.equal(calls, 1)
    } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
  }))

test('相同参考内容仍按账号隔离缓存，每次请求发送已冻结的参考字节', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    fs.mkdirSync(path.join(mediaDir, 'ref'))
    const referencePath = path.join(mediaDir, 'ref/approved.png')
    const original = validImage('png')
    fs.writeFileSync(referencePath, original)
    let calls = 0
    try {
      const provider = createMinimaxImageProvider({ db, mediaDir, fetchImpl: async (_url, init) => {
        calls += 1
        // Mutating disk during the pending request cannot change its already-hashed payload.
        fs.writeFileSync(referencePath, validImage('png', 640, 640))
        const payload = JSON.parse(init.body)
        assert.deepEqual(Buffer.from(payload.subject_reference[0].image_file.split(',')[1], 'base64'), original)
        return minimaxFetch()()
      } })
      const input = generateInput({ referenceAssetPaths: ['ref/approved.png'] })
      const first = await provider.generate(input)
      fs.writeFileSync(referencePath, original)
      const otherInput = { ...input, task: makeTask({ userId: 'other-user' }) }
      const other = await provider.generate(otherInput)
      assert.equal(other.cached, false)
      assert.notEqual(other.assetPath, first.assetPath)
      fs.writeFileSync(referencePath, original)
      assert.equal((await provider.generate(otherInput)).cached, true)
      assert.equal((await provider.generate(input)).cached, true)
      assert.equal(calls, 2)
    } finally { db.close(); fs.rmSync(mediaDir, { recursive: true, force: true }) }
  }))

test('无 Key:MINIMAX_UNAVAILABLE 诚实失败,failed 落库,不写素材', () =>
  withEnv({}, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const provider = createMinimaxImageProvider({
        db, mediaDir,
        fetchImpl: async () => { throw new Error('不应被调用') },
      })
      await assert.rejects(
        () => provider.generate(generateInput()),
        (error) => error instanceof MinimaxImageError && error.code === 'MINIMAX_UNAVAILABLE' && error.message.includes('未配置密钥'),
      )
      const row = db.prepare('SELECT * FROM kimi_calls').get()
      assert.equal(row.status, 'failed')
      assert.equal(row.error_code, 'MINIMAX_UNAVAILABLE')
      assert.equal(row.provider, 'minimax')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('限流:HTTP 429 → MINIMAX_RATE_LIMIT;base_resp 1002 → MINIMAX_RATE_LIMIT', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    try {
      const http429 = createMinimaxImageProvider({ mediaDir, fetchImpl: async () => jsonResponse({}, 429) })
      await assert.rejects(() => http429.generate(generateInput()), (e) => e.code === 'MINIMAX_RATE_LIMIT')
      const rateLimited = createMinimaxImageProvider({
        mediaDir,
        fetchImpl: async () => jsonResponse({ base_resp: { status_code: 1002, status_msg: 'rate limit' } }),
      })
      await assert.rejects(() => rateLimited.generate(generateInput()), (e) => e.code === 'MINIMAX_RATE_LIMIT')
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('坏输出:缺 image_base64 → MINIMAX_BAD_OUTPUT + 脱敏响应结构;非 JSON 同样', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    try {
      const privateUrl = 'https://private.example/image?token=super-secret'
      const encoded = validImage('jpg').toString('base64')
      const missing = createMinimaxImageProvider({
        mediaDir,
        fetchImpl: async () => jsonResponse({
          id: 'provider-request-id',
          data: { image_urls: [privateUrl], image_base64: [] },
          metadata: { debug_blob: encoded },
          base_resp: { status_code: 0, status_msg: 'success' },
        }),
      })
      await assert.rejects(() => missing.generate(generateInput()), (e) => {
        assert.equal(e.code, 'MINIMAX_BAD_OUTPUT')
        assert.match(e.message, /响应结构:root:\{base_resp,data,id,metadata\}/)
        assert.match(e.message, /data:\{image_base64,image_urls\}/)
        assert.match(e.message, /image_base64:array\(0\)/)
        assert.ok(!e.message.includes(privateUrl), '诊断不得泄露 URL')
        assert.ok(!e.message.includes(encoded), '诊断不得泄露 base64')
        assert.ok(!e.message.includes(FAKE_KEY), '诊断不得泄露 Key')
        assert.equal(e.details?.responseShape, 'root:{base_resp,data,id,metadata};data:{image_base64,image_urls};image_base64:array(0);base_resp:{status_code,status_msg}')
        return true
      })
      const notJson = createMinimaxImageProvider({
        mediaDir,
        fetchImpl: async () => ({ ok: true, status: 200, text: async () => '<html>oops</html>' }),
      })
      await assert.rejects(() => notJson.generate(generateInput()), (e) => e.code === 'MINIMAX_BAD_OUTPUT')
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('响应结构诊断只保留字段名、类型和列表长度', () => {
  assert.equal(minimaxResponseShape(null), 'root:not-object')
  assert.equal(minimaxResponseShape([]), 'root:not-object')
  assert.equal(
    minimaxResponseShape({
      id: 'secret request id',
      data: { image_base64: ['private-data'], url: 'https://private.example/token' },
      base_resp: { status_code: 0, status_msg: 'secret status' },
    }),
    'root:{base_resp,data,id};data:{image_base64,url};image_base64:array(1);base_resp:{status_code,status_msg}',
  )
})

test('Key 脱敏:上游错误文本带 Key 也会被抹掉', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    try {
      const provider = createMinimaxImageProvider({
        mediaDir,
        fetchImpl: async () => jsonResponse({ error: `invalid key ${FAKE_KEY} provided` }, 401),
      })
      await assert.rejects(
        () => provider.generate(generateInput()),
        (error) => error.code === 'MINIMAX_UNAVAILABLE' && !error.message.includes(FAKE_KEY) && error.message.includes('***'),
      )
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('尺寸契约:越界/非 8 倍数 MINIMAX_TASK_INVALID,不发起请求;svg 拒绝', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    let calls = 0
    const provider = createMinimaxImageProvider({
      mediaDir: makeMediaDir(),
      fetchImpl: async () => { calls += 1; return minimaxFetch()() },
    })
    await assert.rejects(() => provider.generate(generateInput({ width: 100 })), (e) => e.code === 'MINIMAX_TASK_INVALID')
    await assert.rejects(() => provider.generate(generateInput({ height: 1025 })), (e) => e.code === 'MINIMAX_TASK_INVALID')
    await assert.rejects(() => provider.generate(generateInput({ height: 4096 })), (e) => e.code === 'MINIMAX_TASK_INVALID')
    await assert.rejects(() => provider.generate(generateInput({ format: 'svg' })), (e) => e.code === 'MINIMAX_TASK_INVALID')
    assert.equal(calls, 0, '非法输入绝不发起上游请求')
  }))

test('transparent=true:提示词自动追加纯色背景指令(前端抠图配套)', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    const seen = []
    try {
      const provider = createMinimaxImageProvider({
        mediaDir,
        fetchImpl: async (url, init) => { seen.push(JSON.parse(init.body)); return minimaxFetch()(url, init) },
      })
      await provider.generate(generateInput({ transparent: true }))
      await provider.generate(generateInput({ transparent: false, idempotencyKey: undefined, task: makeTask({ idempotencyKey: 'task-2' }), prompt: 'Another asset, a wooden stool.' }))
      assert.ok(seen[0].prompt.includes('uniform solid cream-white background'), '透明语义 → 纯色背景指令')
      assert.ok(!seen[1].prompt.includes('cream-white'), '非透明素材不追加')
      assert.equal(seen[0].prompt_optimizer, false, '关闭官方提示词改写,保留详细描述控制权')
      assert.equal(seen[0].n, 1)
      assert.equal(seen[0].response_format, 'base64')
      assert.equal(typeof seen[0].seed, 'number')
      assert.ok(MINIMAX_CUTOUT_BACKGROUND_DIRECTIVE.includes('no shadow'))
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('人物锚定:参考图转 subject_reference data URL;显式参考缺失时诚实失败', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    fs.mkdirSync(path.join(mediaDir, 'ref'), { recursive: true })
    // Filename labels never override the actual supported PNG reference MIME.
    fs.writeFileSync(path.join(mediaDir, 'ref/base.webp'), validImage('png'))
    const seen = []
    try {
      const provider = createMinimaxImageProvider({
        mediaDir,
        fetchImpl: async (url, init) => { seen.push(JSON.parse(init.body)); return minimaxFetch()(url, init) },
      })
      await provider.generate(generateInput({ referenceAssetPaths: ['ref/base.webp'] }))
      const ref = seen[0].subject_reference?.[0]
      assert.equal(ref?.type, 'character')
      assert.ok(ref.image_file.startsWith('data:image/png;base64,'), '真实 PNG 转官方支持的 data URL，不能按扩展名猜 MIME')

      await assert.rejects(
        () => provider.generate(generateInput({
          task: makeTask({ idempotencyKey: 'task-3' }),
          prompt: 'Third asset with missing reference.',
          referenceAssetPaths: ['ref/missing.webp'],
        })),
        (error) => error.code === 'REFERENCE_ASSET_UNAVAILABLE',
      )
      assert.equal(seen.length, 1, '参考图缺失时不应降级为纯文生图')
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('官方未支持的 WebP 参考不会发送或降级为无参考图片', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    fs.mkdirSync(path.join(mediaDir, 'ref'))
    fs.writeFileSync(path.join(mediaDir, 'ref/unsupported.webp'), fakeWebp())
    let calls = 0
    try {
      const provider = createMinimaxImageProvider({ mediaDir, fetchImpl: async () => { calls += 1; return minimaxFetch()() } })
      await assert.rejects(() => provider.generate(generateInput({ referenceAssetPaths: ['ref/unsupported.webp'] })),
        (error) => error.code === 'REFERENCE_ASSET_UNAVAILABLE')
      assert.equal(calls, 0)
    } finally { fs.rmSync(mediaDir, { recursive: true, force: true }) }
  }))

test('人物锚定拒绝 MEDIA_DIR 内指向外部文件的符号链接', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    const outsideDir = makeMediaDir()
    fs.mkdirSync(path.join(mediaDir, 'ref'), { recursive: true })
    fs.writeFileSync(path.join(outsideDir, 'outside.webp'), fakeWebp())
    fs.symlinkSync(path.join(outsideDir, 'outside.webp'), path.join(mediaDir, 'ref/link.webp'))
    let calls = 0
    try {
      const provider = createMinimaxImageProvider({
        mediaDir,
        fetchImpl: async () => { calls += 1; return minimaxFetch()() },
      })
      await assert.rejects(
        () => provider.generate(generateInput({ referenceAssetPaths: ['ref/link.webp'] })),
        (error) => error.code === 'REFERENCE_ASSET_UNAVAILABLE',
      )
      assert.equal(calls, 0, '越界参考图不得发送到 MiniMax')
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  }))

test('输出路径拒绝绝对路径与上级穿越，且不调用 MiniMax', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    const escapedName = `minimax-escape-${crypto.randomUUID()}.jpg`
    const escapedPath = path.join(path.dirname(mediaDir), escapedName)
    let calls = 0
    try {
      const provider = createMinimaxImageProvider({
        mediaDir,
        fetchImpl: async () => { calls += 1; return minimaxFetch()() },
      })
      for (const [index, assetRelativePath] of [`../${escapedName}`, escapedPath].entries()) {
        await assert.rejects(
          () => provider.generate(generateInput({
            task: makeTask({ idempotencyKey: `bad-output-${index}` }),
            assetRelativePath,
          })),
          (error) => error.code === 'MINIMAX_TASK_INVALID' && /素材路径/.test(error.message),
        )
      }
      assert.equal(calls, 0)
      assert.equal(fs.existsSync(escapedPath), false)
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
      fs.rmSync(escapedPath, { force: true })
    }
  }))

test('首次运行会创建尚不存在的 MEDIA_DIR 后再落盘', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const parentDir = makeMediaDir()
    const mediaDir = path.join(parentDir, 'fresh-media-root')
    try {
      assert.equal(fs.existsSync(mediaDir), false)
      const provider = createMinimaxImageProvider({ mediaDir, fetchImpl: minimaxFetch() })
      const result = await provider.generate(generateInput({
        task: makeTask({ idempotencyKey: 'fresh-media-root' }),
        assetRelativePath: 'u/fresh.jpg',
      }))
      assert.equal(result.format, 'jpg')
      assert.ok(fs.existsSync(path.join(mediaDir, result.assetPath)))
    } finally {
      fs.rmSync(parentDir, { recursive: true, force: true })
    }
  }))

test('输出路径拒绝指向 MEDIA_DIR 外部的目录符号链接', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    const outsideDir = makeMediaDir()
    fs.symlinkSync(outsideDir, path.join(mediaDir, 'linked-dir'))
    let calls = 0
    try {
      const provider = createMinimaxImageProvider({
        mediaDir,
        fetchImpl: async () => { calls += 1; return minimaxFetch()() },
      })
      await assert.rejects(
        () => provider.generate(generateInput({ assetRelativePath: 'linked-dir/out.jpg' })),
        (error) => error.code === 'MINIMAX_TASK_INVALID' && /素材路径/.test(error.message),
      )
      assert.equal(calls, 0)
      assert.equal(fs.existsSync(path.join(outsideDir, 'out.jpg')), false)
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  }))

test('多人物参考不会静默取第一张:当前 MiniMax 单角色参考契约明确拒绝', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const mediaDir = makeMediaDir()
    fs.mkdirSync(path.join(mediaDir, 'ref'), { recursive: true })
    fs.writeFileSync(path.join(mediaDir, 'ref/a.webp'), fakeWebp())
    fs.writeFileSync(path.join(mediaDir, 'ref/b.webp'), fakeWebp())
    let calls = 0
    try {
      const provider = createMinimaxImageProvider({ mediaDir, fetchImpl: async () => { calls += 1; return minimaxFetch()() } })
      await assert.rejects(
        () => provider.generate(generateInput({ referenceAssetPaths: ['ref/a.webp', 'ref/b.webp'] })),
        (error) => error.code === 'MINIMAX_TASK_INVALID' && /一个角色参考/.test(error.message),
      )
      assert.equal(calls, 0)
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('真实图片决定 MIME、扩展名与尺寸，不能相信请求格式或伪造字节', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    assert.deepEqual(detectRasterMetadata(validImage('jpg', 640, 960)), {
      format: 'jpg', mimeType: 'image/jpeg', width: 640, height: 960,
    })
    assert.deepEqual(detectRasterMetadata(validImage('png', 512, 768)), {
      format: 'png', mimeType: 'image/png', width: 512, height: 768,
    })
    assert.throws(
      () => detectRasterMetadata(Buffer.from('not-an-image')),
      (error) => error.code === 'MINIMAX_BAD_OUTPUT',
    )

    const mediaDir = makeMediaDir()
    try {
      const provider = createMinimaxImageProvider({ mediaDir, fetchImpl: minimaxFetch(validImage('png', 512, 768)) })
      const result = await provider.generate(generateInput({ width: 512, height: 768, assetRelativePath: 'u/poster.jpg' }))
      assert.equal(result.format, 'png')
      assert.equal(result.mimeType, 'image/png')
      assert.equal(result.assetPath, 'u/poster.png')
      assert.equal(result.width, 512)
      assert.equal(result.height, 768)
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('仅有图片头或被截断的 PNG/JPEG 不得落盘或记成功', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    const png = validImage('png')
    const badCrc = Buffer.from(png)
    badCrc[29] ^= 1
    const compressedBomb = deflateSync(Buffer.alloc(512 * 512 * 16))
    const bombChunk = Buffer.alloc(compressedBomb.length + 12)
    bombChunk.writeUInt32BE(compressedBomb.length)
    bombChunk.write('IDAT', 4)
    compressedBomb.copy(bombChunk, 8)
    const inflatedBomb = Buffer.concat([png.subarray(0, 33), bombChunk, png.subarray(-12)])
    const images = [headerOnlyPng(), headerOnlyJpeg(), png.subarray(0, -12), validImage('jpg').subarray(0, -32), badCrc, inflatedBomb]
    try {
      for (const [index, bytes] of images.entries()) {
        const provider = createMinimaxImageProvider({ db, mediaDir, fetchImpl: minimaxFetch(bytes) })
        await assert.rejects(
          () => provider.generate(generateInput({ assetRelativePath: `invalid-${index}.jpg` })),
          (error) => error.code === 'MINIMAX_BAD_OUTPUT',
        )
      }
      assert.equal(db.prepare("SELECT COUNT(*) n FROM kimi_calls WHERE status='succeeded'").get().n, 0)
      assert.equal(db.prepare("SELECT COUNT(*) n FROM kimi_calls WHERE status='failed'").get().n, images.length)
      assert.deepEqual(fs.readdirSync(mediaDir), [])
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('真实解码前拒绝超大尺寸和像素数，缓存损坏不再复用或重调供应商', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    let calls = 0
    try {
      for (const bytes of [headerOnlyPng(65535, 65535), headerOnlyJpeg(65535, 65535)]) {
        const provider = createMinimaxImageProvider({ mediaDir, fetchImpl: minimaxFetch(bytes) })
        await assert.rejects(() => provider.generate(generateInput()), (error) => error.code === 'ASSET_TOO_LARGE')
      }
      const provider = createMinimaxImageProvider({ db, mediaDir, fetchImpl: async () => { calls += 1; return minimaxFetch()() } })
      const input = generateInput()
      const first = await provider.generate(input)
      fs.writeFileSync(path.join(mediaDir, first.assetPath), headerOnlyJpeg())
      await assert.rejects(() => provider.generate(input), (error) => error.code === 'MINIMAX_BAD_OUTPUT')
      assert.equal(calls, 1, '坏缓存不应静默产生第二次付费请求')
      assert.equal(db.prepare("SELECT COUNT(*) n FROM kimi_calls WHERE status='succeeded'").get().n, 1)
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('提示词长度:>1500 字符截断保头尾(尾部禁令不丢);短提示词原样', () => {
    const longPrompt = `${'A'.repeat(1200)}\nTAIL-BAN-MARKER${'B'.repeat(400)}`
    const clamped = clampMinimaxPrompt(longPrompt)
    assert.ok(clamped.length <= MINIMAX_IMAGE_MAX_PROMPT_CHARS, `截断后 ${clamped.length} ≤ ${MINIMAX_IMAGE_MAX_PROMPT_CHARS}`)
    assert.ok(clamped.startsWith('AAAA'), '保留头部主体描述')
    assert.ok(clamped.endsWith('BBBB'), '保留尾部禁令')
    const short = 'short prompt'
    assert.equal(clampMinimaxPrompt(short), short)
  })

test('Key 来源:配置中心 minimax.apiKey(加密存储)在 env 缺失时生效', () =>
  withEnv({}, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      publishConfigChanges(db, {
        expectedRevision: getConfigRevision(db),
        changes: { 'minimax.apiKey': FAKE_KEY },
        actorId: null,
      })
      const provider = createMinimaxImageProvider({ db, mediaDir, fetchImpl: minimaxFetch() })
      const result = await provider.generate(generateInput())
      assert.equal(result.format, 'jpg', '配置中心 Key 让生成走通')
      /* env 优先于配置中心 */
      process.env.MINIMAX_API_KEY = 'sk-cp-env-override-key'
      const seen = []
      const provider2 = createMinimaxImageProvider({
        db, mediaDir,
        fetchImpl: async (url, init) => { seen.push(init.headers.authorization); return minimaxFetch()(url, init) },
      })
      await provider2.generate(generateInput({ task: makeTask({ idempotencyKey: 'task-4' }), prompt: 'Fourth asset, a tiny star lamp.' }))
      assert.equal(seen[0], 'Bearer sk-cp-env-override-key')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('同步 MiniMax 图片同样服从 AI 暂停与每日额度，不绕过统一消费门禁', () =>
  withEnv({ MINIMAX_API_KEY: FAKE_KEY }, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    let calls = 0
    try {
      const provider = createMinimaxImageProvider({
        db, mediaDir,
        fetchImpl: async (...args) => { calls += 1; return minimaxFetch()(...args) },
      })
      publishConfigChanges(db, {
        expectedRevision: getConfigRevision(db), changes: { 'ai.paused': true }, actorId: null,
      })
      await assert.rejects(() => provider.generate(generateInput()), (error) => error.code === 'KIMI_PAUSED')
      assert.equal(calls, 0, '暂停后不能发付费请求')

      publishConfigChanges(db, {
        expectedRevision: getConfigRevision(db), changes: { 'ai.paused': false, 'ai.dailyMaxTasks': 1 }, actorId: null,
      })
      await provider.generate(generateInput({ task: makeTask({ idempotencyKey: 'quota-first' }), prompt: 'first paid image' }))
      await assert.rejects(
        () => provider.generate(generateInput({ task: makeTask({ idempotencyKey: 'quota-second' }), prompt: 'second paid image' })),
        (error) => error.code === 'QUOTA_EXCEEDED',
      )
      assert.equal(calls, 1, '达到每日额度后不能继续发请求')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))
