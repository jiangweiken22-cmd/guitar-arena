/**
 * Kimi 图片统一层(计划 §16/§17 P1):
 * - 任务元数据完整:缺 userId/worldId/generationVersion/kind/variant/idempotencyKey → KIMI_TASK_INVALID,
 *   绝不发起上游请求;characterId 存在时 characterVersion 必填;
 * - 幂等重试:同一输入重试命中缓存(cached),不再调用上游、kimi_calls 只有一条 succeeded,不重复计费;
 *   失败记录无 usage 不计费,重试成功只计一次;
 * - 无 Key 诚实失败:KIMI_UNAVAILABLE + failed 落库,不写素材文件,绝不伪造成功;
 * - SVG 兼容输出:SceneSpec→SVG 管线保留(真实管线与注入管线两种),恶意 SVG 拒绝;
 * - 位图路径(png/webp):base64 落盘、429 限流、非法输出诚实失败、Key 不进错误消息。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { openDatabase } from './db.mjs'
import {
  KimiImageError,
  SCENE_SPEC_JSON_SCHEMA,
  assertImageTask,
  createKimiImageProvider,
  kimiImageAssetPath,
} from './kimi-image.mjs'
import { renderSceneSpecSvg, validateSceneSpec } from './scenespec.mjs'
import { sanitizeSvg } from './svg-sanitize.mjs'

const FAKE_KEY = 'sk-kimi-image-test-secret'

/** 合法 SceneSpec(计划 §3.2)。 */
const GOOD_SPEC = {
  style: 'storybook',
  palette: ['#ffd166', '#5d8a4f'],
  character: {
    name: '胖哒', species: 'panda', bodyShape: 'round', face: 'smile',
    hair: 'short', clothing: 'yellow hoodie', guitar: 'small acoustic',
  },
  pose: 'idle',
  props: ['star-lamp'],
  background: 'forest',
  promptVersion: 'v1',
}

const REAL_PIPELINE = { validateSceneSpec, renderSceneSpecSvg, sanitizeSvg }

function makeTask(overrides = {}) {
  return {
    userId: 'user-kimi-image',
    worldId: 'world-1',
    generationVersion: 'gen-1',
    kind: 'character-base',
    variant: 'hero',
    idempotencyKey: 'task-1',
    ...overrides,
  }
}

function makeMediaDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'kimi-image-test-'))
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }
}

const sceneSpecFetch = (spec = GOOD_SPEC) => async () => jsonResponse({
  model: 'kimi-k3-test',
  choices: [{ message: { content: JSON.stringify(spec) } }],
  usage: { prompt_tokens: 100, completion_tokens: 50, total_tokens: 150 },
})

const rasterFetch = (bytes = Buffer.from('fake-png-bytes'), model = 'kimi-image-v1-test') => async () => jsonResponse({
  model,
  data: [{ b64_json: bytes.toString('base64') }],
})

function withKey(value, fn) {
  const saved = process.env.MOONSHOT_API_KEY
  if (value === undefined) delete process.env.MOONSHOT_API_KEY
  else process.env.MOONSHOT_API_KEY = value
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (saved === undefined) delete process.env.MOONSHOT_API_KEY
      else process.env.MOONSHOT_API_KEY = saved
    })
}

function kimiCallRows(db, userId) {
  return db.prepare('SELECT * FROM kimi_calls WHERE user_id = ? ORDER BY created_at, rowid').all(userId)
}

/* ── 任务元数据完整 ── */

test('任务元数据:缺任一必填字段抛 KIMI_TASK_INVALID,且不发起网络请求', async () => {
  for (const field of ['userId', 'worldId', 'generationVersion', 'kind', 'variant', 'idempotencyKey']) {
    const task = makeTask()
    delete task[field]
    let called = false
    const provider = createKimiImageProvider({ fetchImpl: async () => { called = true } })
    await assert.rejects(
      provider.generate({ task, prompt: 'p', width: 1024, height: 1024, format: 'svg', transparent: false }),
      (error) => {
        assert.ok(error instanceof KimiImageError)
        assert.equal(error.code, 'KIMI_TASK_INVALID')
        assert.ok(error.message.includes(field), `错误消息应点名缺失字段 ${field}`)
        return true
      },
    )
    assert.equal(called, false, `缺 ${field} 时绝不发起上游请求`)
  }
})

test('任务元数据:characterId 存在时 characterVersion 必填;非法 format/空 prompt/坏尺寸同样拒绝', () => {
  assert.throws(
    () => assertImageTask(makeTask({ characterId: 'char-1' })),
    (error) => error.code === 'KIMI_TASK_INVALID' && error.message.includes('characterVersion'),
  )
  assert.ok(assertImageTask(makeTask({ characterId: 'char-1', characterVersion: 'v3' })))
  const provider = createKimiImageProvider({ fetchImpl: async () => { throw new Error('不应被调用') } })
  return Promise.all([
    assert.rejects(
      provider.generate({ task: makeTask(), prompt: 'p', width: 1024, height: 1024, format: 'gif', transparent: false }),
      (error) => error.code === 'KIMI_TASK_INVALID',
    ),
    assert.rejects(
      provider.generate({ task: makeTask(), prompt: '  ', width: 1024, height: 1024, format: 'svg', transparent: false }),
      (error) => error.code === 'KIMI_TASK_INVALID',
    ),
    assert.rejects(
      provider.generate({ task: makeTask(), prompt: 'p', width: 0, height: 1024, format: 'svg', transparent: false }),
      (error) => error.code === 'KIMI_TASK_INVALID',
    ),
  ])
})

/* ── SVG 兼容输出 ── */

test('SVG 兼容输出:SceneSpec→SVG 真实管线全链路成功,返回 assetPath/modelVersion/promptHash 并落库', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const provider = createKimiImageProvider({ db, mediaDir, fetchImpl: sceneSpecFetch(), pipeline: REAL_PIPELINE })
      assert.equal(provider.id, 'kimi')
      const result = await provider.generate({
        task: makeTask({ characterId: 'char-1', characterVersion: 'v2' }),
        prompt: '为胖哒生成角色素材',
        width: 1024,
        height: 1024,
        format: 'svg',
        transparent: false,
      })
      assert.equal(result.format, 'svg')
      assert.equal(result.cached, false)
      assert.equal(result.modelVersion, 'kimi-k3-test')
      assert.match(result.promptHash, /^[0-9a-f]{64}$/)
      assert.equal(provider.modelVersion, 'kimi-k3-test')

      const fullPath = path.join(mediaDir, result.assetPath)
      assert.ok(result.assetPath.startsWith('user-kimi-image/world-1/'), '按 userId/worldId 分目录隔离')
      assert.ok(fs.existsSync(fullPath), '素材文件真实写入')
      const svg = fs.readFileSync(fullPath, 'utf8')
      assert.ok(svg.startsWith('<svg'))
      assert.ok(!svg.includes('<script'), '产出 SVG 不含脚本')

      const rows = kimiCallRows(db, 'user-kimi-image')
      assert.equal(rows.length, 1)
      assert.equal(rows[0].status, 'succeeded')
      assert.equal(rows[0].provider, 'kimi')
      assert.equal(rows[0].total_tokens, 150)
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('SVG 兼容输出:注入假管线时按其契约校验/渲染/消毒;恶意 SVG 拒绝为 SVG_UNSAFE', () =>
  withKey(FAKE_KEY, async () => {
    const mediaDir = makeMediaDir()
    try {
      const evilPipeline = {
        validateSceneSpec: (input) => (input?.character ? { ok: true, spec: input } : { ok: false, errors: ['missing character'] }),
        renderSceneSpecSvg: () => '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
        sanitizeSvg: (svg) => (svg.includes('<script') ? { ok: false, error: 'script not allowed' } : { ok: true, svg }),
      }
      const provider = createKimiImageProvider({ mediaDir, fetchImpl: sceneSpecFetch(), pipeline: evilPipeline })
      await assert.rejects(
        provider.generate({ task: makeTask(), prompt: 'p', width: 1024, height: 1024, format: 'svg', transparent: false }),
        (error) => {
          assert.equal(error.code, 'SVG_UNSAFE')
          return true
        },
      )
      assert.equal(fs.readdirSync(mediaDir).length, 0, '恶意内容绝不落盘')
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('SVG 兼容输出:Kimi 输出非法 spec → KIMI_BAD_OUTPUT,不伪造成功', () =>
  withKey(FAKE_KEY, async () => {
    const mediaDir = makeMediaDir()
    try {
      const badFetch = async () => jsonResponse({
        model: 'kimi-k3-test',
        choices: [{ message: { content: JSON.stringify({ nope: true }) } }],
        usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
      })
      const provider = createKimiImageProvider({ mediaDir, fetchImpl: badFetch, pipeline: REAL_PIPELINE })
      await assert.rejects(
        provider.generate({ task: makeTask(), prompt: 'p', width: 1024, height: 1024, format: 'svg', transparent: false }),
        (error) => error.code === 'KIMI_BAD_OUTPUT',
      )
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

/* ── 无 Key 诚实失败 ── */

test('无 Key:SVG 与位图路径都诚实返回 KIMI_UNAVAILABLE,不写素材、failed 落库不计费', () =>
  withKey(undefined, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      let called = false
      const provider = createKimiImageProvider({ db, mediaDir, pipeline: REAL_PIPELINE, fetchImpl: async () => { called = true } })
      for (const format of ['svg', 'png']) {
        await assert.rejects(
          provider.generate({ task: makeTask({ variant: `hero-${format}` }), prompt: 'p', width: 1024, height: 1024, format, transparent: false }),
          (error) => {
            assert.ok(error instanceof KimiImageError)
            assert.equal(error.code, 'KIMI_UNAVAILABLE')
            assert.ok(!error.message.includes(FAKE_KEY), '错误消息不含 Key')
            return true
          },
        )
      }
      assert.equal(called, false, '无 Key 时不发起网络请求')
      assert.equal(fs.readdirSync(mediaDir).length, 0, '失败不落素材文件,不伪造成功')
      const rows = kimiCallRows(db, 'user-kimi-image')
      assert.equal(rows.length, 2, '两条路径各记一条 failed')
      assert.ok(rows.every((row) => row.status === 'failed' && row.error_code === 'KIMI_UNAVAILABLE'))
      assert.ok(rows.every((row) => row.cost_estimate === null), '失败调用不计费')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

/* ── 幂等重试不重复计费 ── */

test('幂等:同一输入重试命中缓存,不再调用上游、kimi_calls 只有一条 succeeded(不重复计费)', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      let calls = 0
      const countingFetch = async (...args) => {
        calls += 1
        return sceneSpecFetch()(...args)
      }
      const input = {
        task: makeTask(),
        prompt: '为胖哒生成角色素材',
        width: 1024,
        height: 1024,
        format: 'svg',
        transparent: false,
      }
      const provider = createKimiImageProvider({ db, mediaDir, fetchImpl: countingFetch, pipeline: REAL_PIPELINE })
      const first = await provider.generate(input)
      assert.equal(first.cached, false)
      const second = await provider.generate(input)
      assert.equal(second.cached, true, '同一输入重试命中缓存')
      assert.equal(second.assetPath, first.assetPath)
      assert.equal(second.promptHash, first.promptHash)
      assert.equal(calls, 1, '重试不再调用上游')
      const rows = kimiCallRows(db, 'user-kimi-image')
      assert.equal(rows.filter((row) => row.status === 'succeeded').length, 1, '只计费一次')

      /* 素材文件被清理后,同一输入必须重新生成(不拿空气冒充缓存) */
      fs.rmSync(path.join(mediaDir, first.assetPath))
      const third = await provider.generate(input)
      assert.equal(third.cached, false)
      assert.equal(calls, 2)
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('幂等:先失败后成功的重试只计一次费;失败行 cost_estimate 为空', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const input = { task: makeTask(), prompt: 'p', width: 1024, height: 1024, format: 'png', transparent: true }
      const badProvider = createKimiImageProvider({
        db, mediaDir, fetchImpl: async () => jsonResponse({ data: [{}] }),
      })
      await assert.rejects(badProvider.generate(input), (error) => error.code === 'KIMI_BAD_OUTPUT')

      const goodProvider = createKimiImageProvider({ db, mediaDir, fetchImpl: rasterFetch() })
      const ok = await goodProvider.generate(input)
      assert.equal(ok.cached, false)
      assert.ok(fs.existsSync(path.join(mediaDir, ok.assetPath)))

      const rows = kimiCallRows(db, 'user-kimi-image')
      assert.equal(rows.length, 2)
      assert.equal(rows[0].status, 'failed')
      assert.equal(rows[0].cost_estimate, null, '失败调用不计费')
      assert.equal(rows[1].status, 'succeeded')

      /* 成功后再重试:命中缓存,不再产生第三条 kimi_calls */
      const again = await goodProvider.generate(input)
      assert.equal(again.cached, true)
      assert.equal(kimiCallRows(db, 'user-kimi-image').length, 2)
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

/* ── 位图路径(png/webp) ── */

test('位图:png/webp base64 落盘,模型版本与格式正确;429 → KIMI_RATE_LIMIT', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const provider = createKimiImageProvider({ db, mediaDir, fetchImpl: rasterFetch(Buffer.from('webp-bytes')) })
      const result = await provider.generate({
        task: makeTask({ kind: 'chest', variant: 'daily-chest' }),
        prompt: '生成宝箱',
        referenceAssetPaths: ['user-kimi-image/world-1/ref.svg'],
        width: 1024,
        height: 1024,
        format: 'webp',
        transparent: true,
      })
      assert.equal(result.format, 'webp')
      assert.ok(result.assetPath.endsWith('.webp'))
      assert.equal(result.modelVersion, 'kimi-image-v1-test')
      assert.equal(fs.readFileSync(path.join(mediaDir, result.assetPath)).toString(), 'webp-bytes')

      const limited = createKimiImageProvider({
        mediaDir,
        fetchImpl: async () => jsonResponse({ error: 'slow down' }, 429),
      })
      await assert.rejects(
        limited.generate({ task: makeTask({ variant: 'limited' }), prompt: 'p', width: 512, height: 512, format: 'png', transparent: false }),
        (error) => error.code === 'KIMI_RATE_LIMIT',
      )
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('位图:上游错误文本即使带 Key 也会被抹掉,Key 绝不进入错误消息', () =>
  withKey(FAKE_KEY, async () => {
    const mediaDir = makeMediaDir()
    try {
      const leakyFetch = async () => { throw new Error(`upstream exploded with key ${FAKE_KEY} inside`) }
      const provider = createKimiImageProvider({ mediaDir, fetchImpl: leakyFetch })
      await assert.rejects(
        provider.generate({ task: makeTask(), prompt: 'p', width: 1024, height: 1024, format: 'png', transparent: false }),
        (error) => {
          assert.equal(error.code, 'KIMI_UNAVAILABLE')
          assert.ok(!error.message.includes(FAKE_KEY), '错误消息绝不能泄露 Key')
          assert.ok(error.message.includes('***'), 'Key 位置以 *** 代替')
          return true
        },
      )
    } finally {
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('位图是默认:未显式指定 format 走 webp 位图路径(SceneSpec schema 只在显式 svg 时下发)', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      let requestBody = null
      const captureFetch = async (url, init) => {
        requestBody = JSON.parse(init.body)
        return rasterFetch(Buffer.from('webp-bytes'))(url, init)
      }
      const provider = createKimiImageProvider({ db, mediaDir, fetchImpl: captureFetch, pipeline: REAL_PIPELINE })
      const result = await provider.generate({
        task: makeTask({ variant: 'default-format' }),
        prompt: '生成一张角色素材',
        width: 1024,
        height: 1024,
      })
      assert.equal(result.format, 'webp', '缺省 format 归位图 webp')
      assert.ok(result.assetPath.endsWith('.webp'))
      assert.equal(requestBody.response_format, 'b64_json', '走位图接口而非 SceneSpec JSON 契约')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('默认素材路径带 promptHash 短码:提示词/版本变化产新文件,历史素材不被覆盖', () => {
  const task = makeTask()
  const a = kimiImageAssetPath(task, 'svg', 'a'.repeat(64))
  const b = kimiImageAssetPath(task, 'svg', 'b'.repeat(64))
  assert.notEqual(a, b)
  assert.ok(a.startsWith('user-kimi-image/world-1/character-base-hero-'))
  assert.ok(a.endsWith('.svg'))
})
