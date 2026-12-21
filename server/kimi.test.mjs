/**
 * Kimi 服务端统一客户端(计划 §3.1):
 * 无 Key 抛 KIMI_UNAVAILABLE;结构化 JSON + usage;错误消息绝不泄露 Key;调用落库 kimi_calls。
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { openDatabase } from './db.mjs'
import { KimiError, callKimiJson, estimateKimiCost, kimiConfig } from './kimi.mjs'

const SCHEMA = { type: 'object', properties: { ok: { type: 'boolean' } } }
const FAKE_KEY = 'sk-unit-test-secret-key'

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }
}

function okPayload(json, usage = { prompt_tokens: 120, completion_tokens: 80, total_tokens: 200 }) {
  return {
    model: 'kimi-k3-2026-01',
    choices: [{ message: { content: JSON.stringify(json) } }],
    usage,
  }
}

function withEnv(key, value, fn) {
  const saved = process.env[key]
  if (value === undefined) delete process.env[key]
  else process.env[key] = value
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (saved === undefined) delete process.env[key]
      else process.env[key] = saved
    })
}

test('配置:默认 base URL 与 kimi-k3;env 可覆盖', () => {
  withEnv('MOONSHOT_BASE_URL', undefined, () => {
    withEnv('KIMI_MODEL', undefined, () => {
      const config = kimiConfig({})
      assert.equal(config.baseUrl, 'https://api.moonshot.cn')
      assert.equal(config.model, 'kimi-k3')
      const custom = kimiConfig({ MOONSHOT_BASE_URL: 'https://proxy.example.com/', KIMI_MODEL: 'kimi-x' })
      assert.equal(custom.baseUrl, 'https://proxy.example.com')
      assert.equal(custom.model, 'kimi-x')
    })
  })
})

test('无 MOONSHOT_API_KEY 抛 KIMI_UNAVAILABLE,且不发起网络请求', () =>
  withEnv('MOONSHOT_API_KEY', undefined, async () => {
    let called = false
    await assert.rejects(
      callKimiJson({ prompt: 'p', schema: SCHEMA, fetchImpl: async () => { called = true } }),
      (error) => {
        assert.ok(error instanceof KimiError)
        assert.equal(error.code, 'KIMI_UNAVAILABLE')
        return true
      },
    )
    assert.equal(called, false)
  }))

test('成功路径:返回结构化 JSON + usage + model/modelVersion,请求带 Bearer Key', () =>
  withEnv('MOONSHOT_API_KEY', FAKE_KEY, async () => {
    let seen
    const fetchImpl = async (url, init) => {
      seen = { url, init }
      return jsonResponse(okPayload({ ok: true }))
    }
    const result = await callKimiJson({ prompt: '生成角色', schema: SCHEMA, maxTokens: 1024, fetchImpl })
    assert.deepEqual(result.json, { ok: true })
    assert.deepEqual(result.usage, { promptTokens: 120, completionTokens: 80, totalTokens: 200 })
    assert.equal(result.model, 'kimi-k3')
    assert.equal(result.modelVersion, 'kimi-k3-2026-01')

    assert.equal(seen.url, 'https://api.moonshot.cn/v1/chat/completions')
    assert.equal(seen.init.headers.authorization, `Bearer ${FAKE_KEY}`)
    const sent = JSON.parse(seen.init.body)
    assert.equal(sent.model, 'kimi-k3')
    assert.equal(sent.max_tokens, 1024)
    assert.equal(sent.response_format.json_schema.schema.type, 'object')
  }))

test('结构化输出兼容 fenced/wrapper/内容分片，并拒绝不完整 JSON', () =>
  withEnv('MOONSHOT_API_KEY', FAKE_KEY, async () => {
    const payloads = [
      '```json\n{"ok":true}\n```',
      '这里是结果：{"ok":true}。',
      [{ type: 'text', text: '{"ok":' }, { type: 'text', text: 'true}' }],
    ]
    for (const content of payloads) {
      const result = await callKimiJson({
        prompt: 'p', schema: SCHEMA,
        fetchImpl: async () => jsonResponse({ model: 'kimi-k3', choices: [{ message: { content } }], usage: {} }),
      })
      assert.deepEqual(result.json, { ok: true })
    }
    await assert.rejects(
      callKimiJson({
        prompt: 'p', schema: SCHEMA,
        fetchImpl: async () => jsonResponse({ choices: [{ finish_reason: 'length', message: { content: '{"ok":' } }] }),
      }),
      (error) => error.code === 'KIMI_BAD_OUTPUT' && /finish_reason=length/.test(error.message) && /content_length=6/.test(error.message),
    )
  }))

test('HTTP 429 → KIMI_RATE_LIMIT;500/401 → KIMI_UNAVAILABLE;错误消息不含 Key', () =>
  withEnv('MOONSHOT_API_KEY', FAKE_KEY, async () => {
    for (const [status, code] of [[429, 'KIMI_RATE_LIMIT'], [500, 'KIMI_UNAVAILABLE'], [401, 'KIMI_UNAVAILABLE']]) {
      await assert.rejects(
        callKimiJson({ prompt: 'p', schema: SCHEMA, fetchImpl: async () => jsonResponse({ error: 'x' }, status) }),
        (error) => {
          assert.equal(error.code, code)
          assert.ok(!error.message.includes(FAKE_KEY), '错误消息绝不能包含 Key')
          return true
        },
      )
    }
  }))

test('网络失败 → KIMI_UNAVAILABLE;上游文本里即使含 Key 也会被抹掉', () =>
  withEnv('MOONSHOT_API_KEY', FAKE_KEY, async () => {
    await assert.rejects(
      callKimiJson({ prompt: 'p', schema: SCHEMA, fetchImpl: async () => { throw new Error(`connect refused ${FAKE_KEY}`) } }),
      (error) => {
        assert.equal(error.code, 'KIMI_UNAVAILABLE')
        assert.ok(!error.message.includes(FAKE_KEY))
        assert.ok(error.message.includes('***'))
        return true
      },
    )
    await assert.rejects(
      callKimiJson({
        prompt: 'p', schema: SCHEMA,
        fetchImpl: async () => ({ ok: false, status: 500, text: async () => `upstream auth failed for ${FAKE_KEY}`, json: async () => ({}) }),
      }),
      (error) => {
        assert.ok(!error.message.includes(FAKE_KEY), 'HTTP 错误详情里的 Key 必须被抹掉')
        return true
      },
    )
  }))

test('输出不是 JSON / 缺少内容 → KIMI_BAD_OUTPUT', () =>
  withEnv('MOONSHOT_API_KEY', FAKE_KEY, async () => {
    await assert.rejects(
      callKimiJson({ prompt: 'p', schema: SCHEMA, fetchImpl: async () => jsonResponse({ choices: [{ message: { content: 'not-json{{{' } }] }) }),
      (error) => error.code === 'KIMI_BAD_OUTPUT',
    )
    await assert.rejects(
      callKimiJson({ prompt: 'p', schema: SCHEMA, fetchImpl: async () => jsonResponse({ choices: [] }) }),
      (error) => error.code === 'KIMI_BAD_OUTPUT',
    )
  }))

test('传入 db 时每次调用落库 kimi_calls:成功记 usage/成本,失败记 error_code', () =>
  withEnv('MOONSHOT_API_KEY', FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    try {
      await callKimiJson({
        prompt: 'p1', schema: SCHEMA, fetchImpl: async () => jsonResponse(okPayload({ a: 1 })),
        db, userId: 'u1', assetId: 'a1',
      })
      await assert.rejects(callKimiJson({
        prompt: 'p2', schema: SCHEMA, fetchImpl: async () => jsonResponse({}, 429),
        db, userId: 'u1', assetId: 'a2',
      }))

      const rows = db.prepare('SELECT * FROM kimi_calls ORDER BY created_at, prompt_hash').all()
      assert.equal(rows.length, 2)
      const ok = rows.find((row) => row.status === 'succeeded')
      assert.equal(ok.provider, 'kimi')
      assert.equal(ok.model, 'kimi-k3')
      assert.equal(ok.model_version, 'kimi-k3-2026-01')
      assert.equal(ok.user_id, 'u1')
      assert.equal(ok.asset_id, 'a1')
      assert.equal(ok.prompt_tokens, 120)
      assert.equal(ok.total_tokens, 200)
      assert.equal(ok.cost_estimate, estimateKimiCost({ promptTokens: 120, completionTokens: 80 }))
      assert.ok(ok.prompt_hash && ok.input_hash, 'prompt/input 只存哈希')
      const bad = rows.find((row) => row.status === 'failed')
      assert.equal(bad.error_code, 'KIMI_RATE_LIMIT')
      const dump = JSON.stringify(rows)
      assert.ok(!dump.includes(FAKE_KEY), 'kimi_calls 里绝不能出现 Key')
    } finally {
      db.close()
    }
  }))
