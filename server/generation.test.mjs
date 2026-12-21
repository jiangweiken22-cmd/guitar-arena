/**
 * P7 生成任务队列(审计问题 #10,位图方案):
 * 入队幂等 / 位图成功 / 失败 / 重试 / 取消 / 用户隔离 / 非法与超大位图拒绝 / 额度 QUOTA_EXCEEDED / 占位素材语义。
 * 队列消费走 MiniMax 位图主链(POST /v1/image_generation,image_base64),
 * 测试注入位图响应 fetch;SceneSpec→SVG 只保留历史兼容读取。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { PNG } from 'pngjs'
import { rasterFixture } from './test-raster-fixture.mjs'
import { createApp } from './app.mjs'
import { nowIso, openDatabase } from './db.mjs'
import {
  PLACEHOLDER_RELATIVE_PATH,
  enqueueGeneration,
  formatSpecFor,
  getGenerationLimits,
  processGenerationQueue,
  updateGenerationLimits,
} from './generation.mjs'

const FAKE_KEY = 'sk-generation-test-secret'

function fakeJpeg(width = 1024, height = 1024, trailingBytes = 0) {
  const header = rasterFixture('jpg', width, height)
  return trailingBytes > 0 ? Buffer.concat([header, Buffer.alloc(trailingBytes)]) : header
}

function jsonResponse(payload, status = 200) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => payload,
    text: async () => JSON.stringify(payload),
  }
}

/** 位图成功响应:与 MiniMax 图片接口契约同形。 */
const rasterFetch = (bytes = fakeJpeg(), model = 'image-01-test') => async () => jsonResponse({
  model,
  data: { image_base64: [bytes.toString('base64')] },
  base_resp: { status_code: 0, status_msg: 'success' },
})

function makeMediaDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-media-'))
}

function makeUser(db, username) {
  const id = `user-${username}`
  db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, username, 'x', username, 'student', 'active', nowIso(), nowIso())
  db.prepare('INSERT INTO user_roles(user_id, role) VALUES(?, ?)').run(id, 'learner')
  return id
}

function taskParams(userId, overrides = {}) {
  return {
    userId, worldId: 'world-1', kind: 'character-base', variant: 'hero',
    generationVersion: 'gen-1', promptHash: `ph-${Math.random()}`,
    ...overrides,
  }
}

function withKey(value, fn) {
  const saved = process.env.MINIMAX_API_KEY
  if (value === undefined) delete process.env.MINIMAX_API_KEY
  else process.env.MINIMAX_API_KEY = value
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      if (saved === undefined) delete process.env.MINIMAX_API_KEY
      else process.env.MINIMAX_API_KEY = saved
    })
}

test('enqueue 幂等:同 UNIQUE 键重复入队返回已有任务,不产生重复行', () => {
  const db = openDatabase(':memory:')
  try {
    const userId = makeUser(db, 'a')
    const params = taskParams(userId, { promptHash: 'ph-fixed' })
    const first = enqueueGeneration(db, params)
    const second = enqueueGeneration(db, params)
    assert.equal(first.created, true)
    assert.equal(second.created, false)
    assert.equal(first.task.id, second.task.id)
    assert.equal(first.task.status, 'queued')
    const count = db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ?').get(userId).n
    assert.equal(count, 1)
  } finally {
    db.close()
  }
})

test('旧库 UNIQUE 不含 characterId:历史无角色任务不会合并后续两个角色动作包', () => {
  const db = openDatabase(':memory:')
  try {
    const userId = makeUser(db, 'legacy-reaction-scope')
    const shared = {
      kind: 'avatar-reaction', variant: 'wave', generationVersion: 'v1', promptHash: 'legacy-shared-prompt',
    }
    const legacy = enqueueGeneration(db, taskParams(userId, shared))
    const firstA = enqueueGeneration(db, taskParams(userId, { ...shared, characterId: 'char-a' }))
    const firstB = enqueueGeneration(db, taskParams(userId, { ...shared, characterId: 'char-b' }))
    const repeatedA = enqueueGeneration(db, taskParams(userId, { ...shared, characterId: 'char-a' }))
    const repeatedB = enqueueGeneration(db, taskParams(userId, { ...shared, characterId: 'char-b' }))

    assert.equal(legacy.created, true)
    assert.equal(firstA.created, true)
    assert.equal(firstB.created, true)
    assert.equal(repeatedA.created, false)
    assert.equal(repeatedB.created, false)
    assert.equal(repeatedA.task.id, firstA.task.id)
    assert.equal(repeatedB.task.id, firstB.task.id)
    const rows = db.prepare(`SELECT character_id FROM generated_assets
      WHERE user_id = ? AND kind = 'avatar-reaction' AND variant = 'wave'
      ORDER BY character_id`).all(userId)
    assert.deepEqual(rows.map((row) => row.character_id), [null, 'char-a', 'char-b'])
  } finally {
    db.close()
  }
})

test('角色动作任务按 characterId 隔离，输出路径不会被另一位主角覆盖', async () => {
  await withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'reaction-scope')
      const now = nowIso()
      for (const id of ['char-a', 'char-b']) {
        db.prepare(`INSERT INTO user_characters(
          id, user_id, source, template_id, name, role, personality, species_or_type, clothing,
          color_palette_json, favorite_elements_json, custom_prompt, prompt_status,
          asset_version, status, idle_asset_id, guitar_asset_id, reaction_asset_ids_json, created_at, updated_at
        ) VALUES(?, ?, 'custom', NULL, ?, 'companion', '勇敢', '小动物', '练琴服',
          '["#ffcc66"]', '[]', ?, 'queued', 'v1', 'ready', NULL, NULL, '[]', ?, ?)`)
          .run(id, userId, id, `角色 ${id}`, now, now)
      }
      const first = enqueueGeneration(db, taskParams(userId, {
        characterId: 'char-a', kind: 'avatar-reaction', variant: 'wave', generationVersion: 'v1', promptHash: 'same-prompt',
      }))
      const second = enqueueGeneration(db, taskParams(userId, {
        characterId: 'char-b', kind: 'avatar-reaction', variant: 'wave', generationVersion: 'v1', promptHash: 'same-prompt',
      }))
      assert.notEqual(first.task.id, second.task.id)
      const out = await processGenerationQueue(db, { fetchImpl: rasterFetch(), mediaDir, now, limit: 2 })
      assert.equal(out.processed, 2)
      const rows = db.prepare("SELECT character_id, asset_path FROM generated_assets WHERE kind = 'avatar-reaction' ORDER BY character_id").all()
      assert.match(rows[0].asset_path, /characters\/char-a\/v1\/avatar-reaction-wave\.jpg$/)
      assert.match(rows[1].asset_path, /characters\/char-b\/v1\/avatar-reaction-wave\.jpg$/)
      assert.notEqual(rows[0].asset_path, rows[1].asset_path)
    } finally {
      db.close()
    }
  })
})

test('已批准角色母版生成透明 GIF；失败只重试本地组装，角色和版本文件互不覆盖', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    const savedPython = process.env.PYTHON
    try {
      const userId = makeUser(db, 'skin-master-paths')
      const now = nowIso()
      const image = new PNG({ width: 1024, height: 1024 })
      for (let y = 80; y < 990; y++) for (let x = 300; x < 724; x++) {
        image.data.set([220, 145, 70, 255], (y * 1024 + x) * 4)
      }
      const pixels = PNG.sync.write(image)
      const requests = []
      const fetchImpl = async (_url, init) => {
        requests.push(JSON.parse(init.body))
        return jsonResponse({ model: 'image-01-test', data: { image_base64: [pixels.toString('base64')] }, base_resp: { status_code: 0 } })
      }
      const insertCharacter = db.prepare(`INSERT INTO user_characters(
        id, user_id, source, name, role, personality, species_or_type, clothing,
        asset_version, status, approved_asset_id, approved_version, created_at, updated_at
      ) VALUES(?, ?, 'custom', ?, 'protagonist', '勇敢', '小熊', '练琴服', ?, 'ready', ?, ?, ?, ?) `)
      const insertBase = db.prepare(`INSERT INTO generated_assets(
        id, user_id, world_id, character_id, kind, variant, status, asset_path,
        prompt_hash, generation_version, created_at, updated_at
      ) VALUES(?, ?, 'world-1', ?, 'character-base', ?, 'succeeded', ?, ?, ?, ?, ?) `)
      const approve = (characterId, version) => {
        const baseId = `${characterId}-${version}-base`
        const basePath = `${userId}/approved/${baseId}.png`
        fs.mkdirSync(path.dirname(path.join(mediaDir, basePath)), { recursive: true })
        fs.writeFileSync(path.join(mediaDir, basePath), pixels)
        insertBase.run(baseId, userId, characterId, characterId, basePath, baseId, version, now, now)
        return baseId
      }
      for (const characterId of ['char-a', 'char-b']) {
        const baseId = approve(characterId, 'v1')
        insertCharacter.run(characterId, userId, characterId, 'v1', baseId, 'v1', now, now)
      }
      const enqueueSkin = (characterId, version) => enqueueGeneration(db, taskParams(userId, {
        characterId, kind: 'skin', variant: 'skin-crown:master', generationVersion: version,
        promptHash: `skin-crown-${characterId}-${version}`,
        equipmentSnapshotJson: JSON.stringify({ slot: 'skin', contact: 'body', description: 'a small golden crown' }),
      })).task

      enqueueSkin('char-a', 'v1')
      process.env.PYTHON = 'missing-python-for-gif-test'
      const first = await processGenerationQueue(db, { fetchImpl, mediaDir, now, limit: 1 })
      assert.equal(first.results[0].status, 'succeeded', '母版生成和 GIF 组装是独立状态')
      let gif = db.prepare("SELECT * FROM generated_assets WHERE character_id = 'char-a' AND generation_version = 'v1' AND variant = 'skin-crown:gif'").get()
      assert.equal(gif.status, 'failed')
      assert.equal(gif.error_code, 'SKIN_GIF_ASSEMBLY_FAILED')
      assert.equal(requests.length, 1)

      if (savedPython === undefined) delete process.env.PYTHON
      else process.env.PYTHON = savedPython
      const retried = await processGenerationQueue(db, { fetchImpl, mediaDir, now, limit: 1 })
      assert.equal(retried.results[0].status, 'succeeded')
      assert.equal(requests.length, 1, 'GIF 重试不得再次调用付费图片接口')
      gif = db.prepare("SELECT * FROM generated_assets WHERE character_id = 'char-a' AND generation_version = 'v1' AND variant = 'skin-crown:gif'").get()
      assert.equal(gif.mime_type, 'image/gif')
      assert.ok(fs.readFileSync(path.join(mediaDir, gif.asset_path)).subarray(0, 6).equals(Buffer.from('GIF89a')))

      enqueueSkin('char-b', 'v1')
      const second = await processGenerationQueue(db, { fetchImpl, mediaDir, now, limit: 1 })
      assert.equal(second.results[0].status, 'succeeded', JSON.stringify(second.results))
      const baseV2 = approve('char-a', 'v2')
      db.prepare("UPDATE user_characters SET asset_version = 'v2', approved_asset_id = ?, approved_version = 'v2' WHERE id = 'char-a'").run(baseV2)
      enqueueSkin('char-a', 'v2')
      assert.equal((await processGenerationQueue(db, { fetchImpl, mediaDir, now, limit: 1 })).results[0].status, 'succeeded')

      const rows = db.prepare("SELECT character_id, generation_version, asset_path FROM generated_assets WHERE kind = 'skin' AND variant = 'skin-crown:gif' ORDER BY character_id, generation_version").all()
      assert.equal(rows.length, 3)
      assert.equal(new Set(rows.map((row) => row.asset_path)).size, 3)
      assert.ok(rows.every((row) => fs.existsSync(path.join(mediaDir, row.asset_path))))
      assert.ok(requests.every((request) => request.subject_reference?.[0]?.image_file?.startsWith('data:image/png;base64,')), '母版须使用已批准角色参考图')
    } finally {
      if (savedPython === undefined) delete process.env.PYTHON
      else process.env.PYTHON = savedPython
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('默认兔与 legacy 猫皮肤使用各自内置身份参考，pending 自定义不得借用模板', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'builtin-skin-reference')
      const now = nowIso()
      const insert = db.prepare(`INSERT INTO user_characters(
        id, user_id, source, template_id, name, role, personality, species_or_type, clothing,
        asset_version, status, created_at, updated_at
      ) VALUES(?, ?, ?, ?, ?, 'protagonist', '勇敢', ?, '练琴服', 'v1', 'ready', ?, ?)`)
      const identities = [
        { id: 'momo-ref', source: 'default', template: 'momo', name: '墨墨', species: '黑兔', file: 'avatar-default-momo-20260918-transparent.png' },
        { id: 'cat-ref', source: 'legacy', template: 'rainbow-kitty', name: '彩虹小猫', species: '彩虹小猫', file: 'avatar-rainbow-kitty-20260907.webp' },
        { id: 'pending-ref', source: 'custom', template: 'momo', name: '尚未确认的兔子', species: '兔子' },
      ]
      for (const identity of identities) {
        insert.run(identity.id, userId, identity.source, identity.template, identity.name, identity.species, now, now)
        enqueueGeneration(db, taskParams(userId, {
          characterId: identity.id, kind: 'skin', variant: 'skin-crown:identity-test', generationVersion: 'v1', promptHash: identity.id,
          equipmentSnapshotJson: JSON.stringify({ slot: 'skin', contact: 'body', description: 'a small golden crown' }),
        }))
      }
      const requests = []
      const out = await processGenerationQueue(db, { mediaDir, now, limit: 3, fetchImpl: async (_url, init) => {
        requests.push(JSON.parse(init.body))
        return jsonResponse({ model: 'image-01-test', data: { image_base64: [fakeJpeg().toString('base64')] }, base_resp: { status_code: 0 } })
      } })
      assert.equal(requests.length, 2, '未批准自定义皮肤不得调用供应商')
      for (const identity of identities.slice(0, 2)) {
        const copied = fs.readFileSync(path.join(mediaDir, 'builtins/characters', identity.file))
        const request = requests.find((row) => row.prompt.includes(identity.name))
        assert.ok(request, `提示词须保持 ${identity.name} 的角色身份`)
        const dataUrl = request.subject_reference?.[0]?.image_file
        assert.ok(dataUrl)
        assert.deepEqual(Buffer.from(dataUrl.split(',')[1], 'base64'), copied, '供应商必须收到对应身份原图，不是女王/胖哒回退图')
      }
      const pending = out.results.find((row) => row.id === db.prepare("SELECT id FROM generated_assets WHERE character_id = 'pending-ref'").get().id)
      assert.equal(pending.status, 'failed')
      assert.equal(db.prepare("SELECT error_code FROM generated_assets WHERE character_id = 'pending-ref'").get().error_code, 'CHARACTER_REFERENCE_UNAVAILABLE')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('额度:超每日任务上限抛 QUOTA_EXCEEDED', () => {
  const db = openDatabase(':memory:')
  try {
    const userId = makeUser(db, 'a')
    assert.equal(getGenerationLimits(db).dailyMaxTasks, 50, '默认额度应存在')
    updateGenerationLimits(db, { dailyMaxTasks: 1 }, 'admin-1')
    enqueueGeneration(db, taskParams(userId, { variant: 'v1' }))
    assert.throws(
      () => enqueueGeneration(db, taskParams(userId, { variant: 'v2' })),
      (error) => {
        assert.equal(error.code, 'QUOTA_EXCEEDED')
        assert.equal(error.status, 429)
        return true
      },
    )
  } finally {
    db.close()
  }
})

test('成功:queued→running→succeeded,写私有媒体位图文件与 kimi_calls', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'a')
      const { task } = enqueueGeneration(db, taskParams(userId))
      const out = await processGenerationQueue(db, { fetchImpl: rasterFetch(), mediaDir, now: nowIso() })
      assert.equal(out.processed, 1)
      assert.deepEqual(out.results, [{ id: task.id, status: 'succeeded' }])

      const row = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(task.id)
      assert.equal(row.status, 'succeeded')
      assert.equal(row.format, 'jpg', 'MiniMax 原生 JPEG 应如实记录')
      assert.equal(row.width, 1024)
      assert.equal(row.height, 1024)
      assert.equal(row.provider, 'minimax')
      assert.equal(row.model_version, 'image-01-test')
      assert.ok(row.started_at && row.finished_at, 'started_at/finished_at 必须写')
      assert.ok(row.task_id)
      const fullPath = path.join(mediaDir, row.asset_path)
      assert.ok(row.asset_path.startsWith(`${userId}/world-1/`), '按 userId/worldId 分目录')
      assert.ok(row.asset_path.endsWith('.jpg'), '扩展名随真实位图格式')
      assert.ok(fs.existsSync(fullPath), '素材文件已写入私有媒体目录')
      assert.deepEqual(fs.readFileSync(fullPath), fakeJpeg(), '落盘的是有效 JPEG 字节,不是代码绘制的 SVG')

      const calls = db.prepare('SELECT * FROM kimi_calls WHERE asset_id = ?').all(task.id)
      assert.equal(calls.length, 1)
      assert.equal(calls[0].status, 'succeeded')
      assert.equal(calls[0].provider, 'minimax')
      assert.equal(calls[0].total_tokens, null, 'MiniMax 图片响应没有伪造 token 用量')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('孪生任务成功落库撞 generated_assets 唯一索引:复用同键素材行落成功,不写 SQLite 原文', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'twin-collision')
      /* 购买占位行:prompt_hash 先是输入占位哈希,成功后改写为真实提示词哈希(P5/P7 接缝) */
      const first = enqueueGeneration(db, taskParams(userId, { kind: 'equipment', variant: 'sticker-sun', promptHash: 'placeholder-input-hash' }))
      const run1 = await processGenerationQueue(db, { fetchImpl: rasterFetch(), mediaDir, now: nowIso() })
      assert.deepEqual(run1.results, [{ id: first.task.id, status: 'succeeded' }])
      const firstRow = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(first.task.id)
      assert.notEqual(firstRow.prompt_hash, 'placeholder-input-hash', '成功后 prompt_hash 已改写为真实提示词哈希')

      /* 重复入队的孪生行(仍是占位哈希,唯一键不同):消费成功时同样的改写会撞唯一索引——
         此前直接把 'UNIQUE constraint failed: generated_assets...' 写进 error_message 并显示在商店卡上 */
      const second = enqueueGeneration(db, taskParams(userId, { kind: 'equipment', variant: 'sticker-sun', promptHash: 'placeholder-input-hash-scoped' }))
      assert.equal(second.created, true)
      const run2 = await processGenerationQueue(db, { fetchImpl: rasterFetch(), mediaDir, now: nowIso() })
      assert.deepEqual(run2.results, [{ id: second.task.id, status: 'succeeded' }])
      const secondRow = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(second.task.id)
      assert.equal(secondRow.status, 'succeeded')
      assert.equal(secondRow.error_code, null)
      assert.equal(secondRow.error_message, null, 'SQLite 约束原文绝不写进用户可见的失败原因')
      assert.equal(secondRow.prompt_hash, 'placeholder-input-hash-scoped', '撞键行保留占位哈希,不再改写')
      assert.equal(secondRow.asset_path, firstRow.asset_path, '复用同键素材行的成品文件')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('失败:MiniMax 响应缺少图片数据 → failed + MINIMAX_BAD_OUTPUT + finished_at;未超上限会被重新拾取并最终成功', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'a')
      const { task } = enqueueGeneration(db, taskParams(userId))
      const badFetch = async () => jsonResponse({ model: 'image-01-test', data: {}, base_resp: { status_code: 0 } })
      const first = await processGenerationQueue(db, { fetchImpl: badFetch, mediaDir })
      assert.equal(first.results[0].status, 'failed')
      let row = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(task.id)
      assert.equal(row.error_code, 'MINIMAX_BAD_OUTPUT')
      assert.ok(row.finished_at)

      // failed 且 retry_count(0) 未超上限 → 下一轮被重新拾取
      const second = await processGenerationQueue(db, { fetchImpl: rasterFetch(), mediaDir })
      assert.equal(second.results[0].status, 'succeeded')
      row = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(task.id)
      assert.equal(row.status, 'succeeded')
      assert.equal(row.error_code, null)
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('批次逐个记录真实认领与完成时间，不把异步生成耗时记成零', (t) =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    const start = Date.parse('2026-09-26T12:00:00.000Z')
    t.mock.timers.enable({ apis: ['Date'], now: start })
    try {
      const userId = makeUser(db, 'timing-batch')
      enqueueGeneration(db, taskParams(userId, { variant: 'first' }))
      enqueueGeneration(db, taskParams(userId, { variant: 'second' }))
      const seen = []
      const fetchImpl = async (...args) => {
        const running = db.prepare("SELECT id, started_at, finished_at FROM generated_assets WHERE status = 'running'").get()
        assert.equal(running.started_at, new Date(start + seen.length * 2500).toISOString())
        assert.equal(running.finished_at, null)
        seen.push(running.id)
        t.mock.timers.setTime(start + seen.length * 2500)
        return rasterFetch()(...args)
      }
      const out = await processGenerationQueue(db, { fetchImpl, mediaDir, limit: 2 })
      assert.equal(out.processed, 2)
      for (const [index, id] of seen.entries()) {
        const row = db.prepare('SELECT status, started_at, finished_at, updated_at FROM generated_assets WHERE id = ?').get(id)
        assert.equal(row.status, 'succeeded')
        assert.equal(row.started_at, new Date(start + index * 2500).toISOString())
        assert.equal(row.finished_at, new Date(start + (index + 1) * 2500).toISOString())
        assert.equal(row.updated_at, row.finished_at)
        assert.equal(Date.parse(row.finished_at) - Date.parse(row.started_at), 2500)
      }
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('失败记录失败时刻，重试清除旧完成时间并记录新一轮真实耗时', (t) =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    const start = Date.parse('2026-09-26T13:00:00.000Z')
    t.mock.timers.enable({ apis: ['Date'], now: start })
    try {
      const userId = makeUser(db, 'timing-retry')
      const { task } = enqueueGeneration(db, taskParams(userId))
      await processGenerationQueue(db, { mediaDir, fetchImpl: async () => {
        t.mock.timers.setTime(start + 1700)
        return jsonResponse({ data: {}, base_resp: { status_code: 0 } })
      } })
      let row = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(task.id)
      assert.equal(row.status, 'failed')
      assert.equal(row.started_at, new Date(start).toISOString())
      assert.equal(row.finished_at, new Date(start + 1700).toISOString())
      t.mock.timers.setTime(start + 10000)
      await processGenerationQueue(db, { mediaDir, fetchImpl: async (...args) => {
        const running = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(task.id)
        assert.equal(running.status, 'running')
        assert.equal(running.started_at, new Date(start + 10000).toISOString())
        assert.equal(running.finished_at, null)
        assert.equal(running.retry_count, 1)
        t.mock.timers.setTime(start + 13500)
        return rasterFetch()(...args)
      } })
      row = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(task.id)
      assert.equal(row.status, 'succeeded')
      assert.equal(row.finished_at, new Date(start + 13500).toISOString())
      assert.equal(row.updated_at, row.finished_at)
      assert.equal(Date.parse(row.finished_at) - Date.parse(row.started_at), 3500)
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('队首失败任务不饿死后续 queued 任务:重试计数递增,超过上限后让位', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'a')
      /* 6 个任务(单波上限 5):持续失败时,前 5 个失败任务的重试次数必须递增,
         超过 maxRetries(3) 后退出候选集,第 6 个 queued 任务最终也能被消费到终态。 */
      const badFetch = async () => jsonResponse({ model: 'image-01-test', data: {}, base_resp: { status_code: 0 } })
      for (let i = 0; i < 6; i += 1) enqueueGeneration(db, taskParams(userId, { variant: `v${i}` }))
      /* 波1:0-4 首次失败(rc0);波2-4:0-4 重试至 rc3 封顶;波5:0-4 退出候选,5 号被消费 */
      for (let wave = 0; wave < 5; wave += 1) await processGenerationQueue(db, { fetchImpl: badFetch, mediaDir })
      const rows = db.prepare('SELECT variant, status, retry_count FROM generated_assets ORDER BY created_at').all()
      assert.ok(rows.every((row) => row.status === 'failed'), `全部到达 failed 终态: ${JSON.stringify(rows)}`)
      assert.equal(rows[0].retry_count, 3, '队首失败任务重试计数封顶于 maxRetries')
      assert.equal(rows[5].retry_count, 0, '队尾 queued 任务被直接消费,未被饿死')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('MiniMax 响应不是合法 JSON → failed + MINIMAX_BAD_OUTPUT,不伪造成功', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'a')
      const { task } = enqueueGeneration(db, taskParams(userId))
      const notJsonFetch = async () => ({
        ok: true,
        status: 200,
        json: async () => { throw new Error('invalid json') },
        text: async () => '<html>bad gateway</html>',
      })
      const out = await processGenerationQueue(db, { fetchImpl: notJsonFetch, mediaDir })
      assert.equal(out.results[0].status, 'failed')
      assert.equal(out.results[0].errorCode, 'MINIMAX_BAD_OUTPUT')
      assert.equal(db.prepare('SELECT asset_path FROM generated_assets WHERE id = ?').get(task.id).asset_path, null)
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('超大位图(超过 8MB 上限)被拒绝 → failed + ASSET_TOO_LARGE,不落素材文件', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'a')
      const { task } = enqueueGeneration(db, taskParams(userId))
      const oversized = fakeJpeg(1024, 1024, 12 * 1024 * 1024)
      const out = await processGenerationQueue(db, { fetchImpl: rasterFetch(oversized), mediaDir })
      assert.equal(out.results[0].status, 'failed')
      assert.equal(out.results[0].errorCode, 'ASSET_TOO_LARGE')
      const row = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(task.id)
      assert.equal(row.asset_path, null, '超限内容绝不能落盘')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('MiniMax 不可用:failed + MINIMAX_UNAVAILABLE + fallback 占位素材,绝不伪装成功', () =>
  withKey(undefined, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'a')
      const { task } = enqueueGeneration(db, taskParams(userId))
      const out = await processGenerationQueue(db, { mediaDir })
      assert.equal(out.results[0].status, 'failed')
      assert.equal(out.results[0].errorCode, 'MINIMAX_UNAVAILABLE')
      const row = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(task.id)
      assert.equal(row.status, 'failed', '占位素材不能伪装成生成成功')
      assert.equal(row.asset_path, null)
      assert.equal(row.fallback_path, PLACEHOLDER_RELATIVE_PATH)
      assert.ok(fs.existsSync(path.join(mediaDir, PLACEHOLDER_RELATIVE_PATH)), '占位文件真实存在')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('角色任务:消费 user_characters.custom_prompt 拼入提示词;空提示词保持现状', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'a')
      const insertCharacter = db.prepare(`INSERT INTO user_characters(
          id, user_id, source, name, role, personality, species_or_type, clothing,
          asset_version, status, created_at, updated_at
        ) VALUES(?, ?, 'custom', ?, 'companion', '勇敢', '柴犬', '橙色背带裤', 'v1', 'generating', ?, ?)`)
      insertCharacter.run('char-1', userId, '豆豆', nowIso(), nowIso())
      db.prepare('UPDATE user_characters SET custom_prompt = ? WHERE id = ?')
        .run('生成原创吉他陪练角色“豆豆”。小柴犬，橙色背带裤，坐在窗边弹木吉他。', 'char-1')

      const seen = []
      const captureFetch = async (url, init) => {
        seen.push(JSON.parse(init.body).prompt ?? '')
        return jsonResponse({
          model: 'image-01-test',
          data: { image_base64: [fakeJpeg().toString('base64')] },
          base_resp: { status_code: 0, status_msg: 'success' },
        })
      }
      const { task } = enqueueGeneration(db, taskParams(userId, { characterId: 'char-1', variant: 'char-1' }))
      const out = await processGenerationQueue(db, { fetchImpl: captureFetch, mediaDir })
      assert.equal(out.results[0].status, 'succeeded')
      assert.equal(seen.length, 1)
      assert.ok(seen[0].includes('Owner-confirmed look'), '角色任务必须消费 custom_prompt')
      assert.ok(seen[0].includes('小柴犬，橙色背带裤'), '提示词含用户确认的外观描述')

      // custom_prompt 为空:保持现状,不出现自定义提示词行
      insertCharacter.run('char-2', userId, '空空', nowIso(), nowIso())
      enqueueGeneration(db, taskParams(userId, { characterId: 'char-2', variant: 'char-2' }))
      const out2 = await processGenerationQueue(db, { fetchImpl: captureFetch, mediaDir })
      assert.equal(out2.results[0].status, 'succeeded')
      assert.equal(seen.length, 2)
      assert.ok(!seen[1].includes('Owner-confirmed look'), '空 custom_prompt 不改变提示词')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('角色衍生素材不会读取越界或跨用户的 approved 参考图', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    const outsideDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'anchor-owner')
      const otherId = makeUser(db, 'anchor-other')
      const now = nowIso()
      db.prepare(`INSERT INTO user_characters(
          id, user_id, source, name, role, personality, species_or_type, clothing,
          asset_version, status, approved_asset_id, approved_version, created_at, updated_at
        ) VALUES('char-safe', ?, 'custom', '豆豆', 'protagonist', '勇敢', '柴犬', '背带裤', 'v1', 'ready', 'anchor-task', 'v1', ?, ?)`)
        .run(userId, now, now)
      const outside = path.join(outsideDir, 'outside.jpg')
      fs.writeFileSync(outside, fakeJpeg())
      fs.mkdirSync(path.join(mediaDir, userId), { recursive: true })
      fs.symlinkSync(outside, path.join(mediaDir, userId, 'linked.jpg'))
      db.prepare(`INSERT INTO generated_assets(
          id, user_id, world_id, character_id, kind, variant, status, asset_path,
          prompt_hash, generation_version, retry_count, created_at, updated_at
        ) VALUES('anchor-task', ?, 'world-1', 'char-safe', 'character-base', 'base', 'succeeded', ?, 'p', 'v1', 0, ?, ?)`)
        .run(userId, `${userId}/linked.jpg`, now, now)

      const requests = []
      const captureFetch = async (url, init) => {
        requests.push(JSON.parse(init.body))
        return jsonResponse({
          model: 'image-01-test',
          data: { image_base64: [fakeJpeg().toString('base64')] },
          base_resp: { status_code: 0, status_msg: 'success' },
        })
      }
      enqueueGeneration(db, taskParams(userId, {
        kind: 'character-reaction', variant: 'happy', characterId: 'char-safe', generationVersion: 'v1', promptHash: 'reaction-owner',
      }))
      await processGenerationQueue(db, { fetchImpl: captureFetch, mediaDir })
      assert.equal(requests[0].subject_reference, undefined, '符号链接越界素材不得作为参考图')

      db.prepare("UPDATE generated_assets SET user_id = ? WHERE id = 'anchor-task'").run(otherId)
      enqueueGeneration(db, taskParams(userId, {
        kind: 'character-reaction', variant: 'surprised', characterId: 'char-safe', generationVersion: 'v1', promptHash: 'reaction-cross-user',
      }))
      await processGenerationQueue(db, { fetchImpl: captureFetch, mediaDir })
      assert.equal(requests[1].subject_reference, undefined, '其他用户素材不得作为参考图')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
      fs.rmSync(outsideDir, { recursive: true, force: true })
    }
  }))

test('旧版角色动作任务不使用当前新版 approved 参考图', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'stale-character-reaction')
      const now = nowIso()
      const approvedPath = `${userId}/character-v2.jpg`
      fs.mkdirSync(path.dirname(path.join(mediaDir, approvedPath)), { recursive: true })
      fs.writeFileSync(path.join(mediaDir, approvedPath), fakeJpeg())
      db.prepare(`INSERT INTO user_characters(
          id, user_id, source, name, role, personality, species_or_type, clothing,
          asset_version, status, approved_asset_id, approved_version, created_at, updated_at
        ) VALUES('char-versioned', ?, 'custom', '豆豆', 'protagonist', '勇敢', '柴犬', '背带裤', 'v2', 'ready', 'base-v2', 'v2', ?, ?)`)
        .run(userId, now, now)
      db.prepare(`INSERT INTO generated_assets(
          id, user_id, world_id, character_id, kind, variant, status, asset_path,
          prompt_hash, generation_version, retry_count, created_at, updated_at
        ) VALUES('base-v2', ?, 'character-roster', 'char-versioned', 'character-base', 'char-versioned',
          'succeeded', ?, 'base-v2-prompt', 'v2', 0, ?, ?)`)
        .run(userId, approvedPath, now, now)
      const queued = enqueueGeneration(db, taskParams(userId, {
        worldId: 'character-roster', characterId: 'char-versioned', kind: 'avatar-reaction',
        variant: 'wave', generationVersion: 'v1', promptHash: 'stale-v1-reaction',
      })).task
      let supplierCalls = 0
      const fetchImpl = async () => {
        supplierCalls += 1
        return jsonResponse({
          model: 'image-01-test',
          data: { image_base64: [fakeJpeg().toString('base64')] },
          base_resp: { status_code: 0, status_msg: 'success' },
        })
      }

      const out = await processGenerationQueue(db, { fetchImpl, mediaDir, now })

      assert.equal(out.results[0]?.errorCode, 'CHARACTER_VERSION_STALE')
      assert.equal(supplierCalls, 0, '过期任务不得调用付费供应商')
      const row = db.prepare('SELECT status, error_code FROM generated_assets WHERE id = ?').get(queued.id)
      assert.equal(row.status, 'failed')
      assert.equal(row.error_code, 'CHARACTER_VERSION_STALE')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('取消:queued→cancelled 后队列不再消费;running 任务取消后不被成功覆盖', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'a')
      const queued = enqueueGeneration(db, taskParams(userId, { variant: 'v1' })).task
      db.prepare("UPDATE generated_assets SET status = 'cancelled', finished_at = ? WHERE id = ?").run(nowIso(), queued.id)
      const out = await processGenerationQueue(db, { fetchImpl: rasterFetch(), mediaDir })
      assert.equal(out.processed, 0)
      assert.equal(db.prepare('SELECT status FROM generated_assets WHERE id = ?').get(queued.id).status, 'cancelled')

      // running 中被取消:成功回写带 status='running' 守卫,cancelled 不被覆盖
      const running = enqueueGeneration(db, taskParams(userId, { variant: 'v2' })).task
      const slowFetch = async () => {
        db.prepare("UPDATE generated_assets SET status = 'cancelled', finished_at = ? WHERE id = ?").run(nowIso(), running.id)
        return jsonResponse({
          model: 'image-01-test',
          data: { image_base64: [fakeJpeg().toString('base64')] },
          base_resp: { status_code: 0, status_msg: 'success' },
        })
      }
      await processGenerationQueue(db, { fetchImpl: slowFetch, mediaDir })
      assert.equal(db.prepare('SELECT status FROM generated_assets WHERE id = ?').get(running.id).status, 'cancelled')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

/* ── HTTP 路由层:generate / tasks / retry / cancel / 隔离 / admin 额度 ── */

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

async function register(base, username, displayName = '学员') {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName }),
  })
  assert.equal(res.status, 201)
  const body = await res.json()
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], userId: body.user.id }
}

function call(base, method, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  })
}

function generateProfile() {
  return {
    protagonist: { id: 'hero', name: '小米', personality: '勇敢好奇', appearance: '短发小女孩', colorPreference: '#ffd166' },
    companions: [
      { id: 'cat-1', name: '彩虹猫', personality: '粘人' },
      { id: 'dog-1', name: '汪汪', personality: '热心' },
      { id: 'bird-1', name: '啾啾', personality: '活泼' },
      { id: 'rabbit-1', name: '跳跳', personality: '机灵' },
      { id: 'bear-1', name: '抱抱', personality: '温柔' },
    ],
    world: { theme: '星光森林', style: 'forest', primaryColor: '#5d8a4f', secondaryColor: '#ffd166', favoriteElements: ['星星'] },
  }
}

test('POST /world/generate:建世界版本(uuid)+ 主角1配角5 + 每角色 character-base 任务;幂等', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await register(base, 'genuser')
    const res = await call(base, 'POST', '/api/v1/world/generate', cookie, { profile: generateProfile() }, 'gen-1')
    assert.equal(res.status, 201)
    const body = await res.json()
    assert.ok(body.world.generationVersion, '服务端新发版本号')
    assert.equal(body.characters.length, 6, '主角 1 + 配角 5 均被持久化')
    assert.deepEqual(body.characters.map((c) => c.characterType), ['protagonist', ...Array(5).fill('companion')])
    assert.equal(body.tasks.length, 6)
    assert.ok(body.tasks.every((t) => t.kind === 'character-base' && t.status === 'queued'))

    const replay = await call(base, 'POST', '/api/v1/world/generate', cookie, { profile: generateProfile() }, 'gen-1')
    assert.equal(replay.status, 201)
    const replayBody = await replay.json()
    assert.deepEqual(replayBody.world, body.world, '同幂等键重放返回首次结果')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ?').get(userId).n, 6)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM characters WHERE user_id = ?').get(userId).n, 6)

    // 重建世界:新 uuid 版本,角色版本 +1,旧任务保留
    const rebuild = await call(base, 'POST', '/api/v1/world/generate', cookie, { profile: generateProfile() }, 'gen-2')
    assert.equal(rebuild.status, 200)
    const rebuilt = await rebuild.json()
    assert.notEqual(rebuilt.world.generationVersion, body.world.generationVersion)
    assert.ok(rebuilt.characters.every((c) => c.version === 2))
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ?').get(userId).n, 12)
  } finally {
    server.close()
  }
})

test('GET /world/assets/tasks:只看得到自己的任务;retry/cancel 属主可用、他人 404;admin 可操作', async () => {
  const { db, server, base } = await startServer()
  try {
    const a = await register(base, 'owner1')
    const b = await register(base, 'other1')
    const { seedAccounts } = await import('./seed.mjs')
    seedAccounts(db)
    const adminLogin = await call(base, 'POST', '/api/v1/auth/login', null, { username: 'ken', password: '123456' })
    assert.equal(adminLogin.status, 200)
    const adminCookie = (adminLogin.headers.get('set-cookie') ?? '').split(';')[0]

    await call(base, 'POST', '/api/v1/world/generate', a.cookie, { profile: generateProfile() }, 'gen-a')

    const mine = await (await call(base, 'GET', '/api/v1/world/assets/tasks', a.cookie)).json()
    assert.equal(mine.tasks.length, 6)
    assert.ok(mine.tasks.every((t) => t.status === 'queued' && t.retryCount === 0))

    const others = await (await call(base, 'GET', '/api/v1/world/assets/tasks', b.cookie)).json()
    assert.equal(others.tasks.length, 0, '他人任务不可见')

    const taskId = mine.tasks[0].id
    assert.equal((await call(base, 'POST', `/api/v1/world/assets/tasks/${encodeURIComponent(taskId)}/retry`, b.cookie, {}, 'b-retry')).status, 404)
    assert.equal((await call(base, 'POST', `/api/v1/world/assets/tasks/${encodeURIComponent(taskId)}/cancel`, b.cookie, {}, 'b-cancel')).status, 404)

    // 未失败不能重试
    assert.equal((await call(base, 'POST', `/api/v1/world/assets/tasks/${encodeURIComponent(taskId)}/retry`, a.cookie, {}, 'a-early')).status, 409)
    db.prepare("UPDATE generated_assets SET status = 'failed', error_code = 'X' WHERE id = ?").run(taskId)
    const retried = await call(base, 'POST', `/api/v1/world/assets/tasks/${encodeURIComponent(taskId)}/retry`, a.cookie, {}, 'a-retry')
    assert.equal(retried.status, 200)
    const retriedBody = await retried.json()
    assert.equal(retriedBody.task.status, 'queued')
    assert.equal(retriedBody.task.retryCount, 1)
    assert.equal(retriedBody.task.errorCode, undefined)

    // admin 也能重试别人的失败任务
    db.prepare("UPDATE generated_assets SET status = 'failed', error_code = 'X' WHERE id = ?").run(taskId)
    const adminRetried = await call(base, 'POST', `/api/v1/world/assets/tasks/${encodeURIComponent(taskId)}/retry`, adminCookie, {}, 'admin-retry')
    assert.equal(adminRetried.status, 200)

    // 取消 queued → cancelled;已 cancelled 再取消 409
    const cancelled = await call(base, 'POST', `/api/v1/world/assets/tasks/${encodeURIComponent(taskId)}/cancel`, a.cookie, {}, 'a-cancel')
    assert.equal(cancelled.status, 200)
    assert.equal((await cancelled.json()).task.status, 'cancelled')
    assert.equal((await call(base, 'POST', `/api/v1/world/assets/tasks/${encodeURIComponent(taskId)}/cancel`, a.cookie, {}, 'a-cancel-2')).status, 409)
  } finally {
    server.close()
  }
})

test('POST /world/assets/tasks:前端素材队列提交单个任务(替代 8788 桥接);幂等/校验/服务端世界优先', async () => {
  const { db, server, base } = await startServer()
  try {
    const a = await register(base, 'submitter')
    const shopBody = {
      kind: 'shop-stage-item', variant: 'gear-tent',
      prompt: '云朵帐篷,蓬松白云造型的小帐篷,儿童绘本风',
      worldId: 'world-x', generationVersion: 'v1',
    }
    // 尚无服务端世界档案:回退 body 的 worldId/generationVersion
    const submit = await call(base, 'POST', '/api/v1/world/assets/tasks', a.cookie, shopBody, 'submit-1')
    assert.equal(submit.status, 201)
    const body = await submit.json()
    assert.equal(body.task.kind, 'shop-stage-item')
    assert.equal(body.task.status, 'queued')
    assert.equal(body.created, true)
    const row = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(body.task.id)
    assert.equal(row.user_id, a.userId, '任务永远挂在当前登录账号名下')
    assert.equal(row.world_id, 'world-x')
    assert.equal(row.equipment_snapshot_json, shopBody.prompt, '客户端冻结提示词透传给队列消费')

    // 幂等:同参数再提交返回已有任务,不重复建行
    const again = await call(base, 'POST', '/api/v1/world/assets/tasks', a.cookie, shopBody, 'submit-2')
    assert.equal(again.status, 200)
    assert.equal((await again.json()).created, false)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ?').get(a.userId).n, 1)

    // 校验:坏 kind / 坏 variant / 短提示词 400;缺世界信息 409
    assert.equal((await call(base, 'POST', '/api/v1/world/assets/tasks', a.cookie, { ...shopBody, kind: 'BAD KIND' }, 'k-1')).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/world/assets/tasks', a.cookie, { ...shopBody, variant: 'v x' }, 'k-2')).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/world/assets/tasks', a.cookie, { ...shopBody, prompt: '短' }, 'k-3')).status, 400)
    const b = await register(base, 'noworld')
    assert.equal((await call(base, 'POST', '/api/v1/world/assets/tasks', b.cookie, { kind: 'stage', variant: 'v', prompt: '0123456789abcd' }, 'k-4')).status, 409)

    // 服务端已有世界档案:worldId/版本以服务端为准,body 值被忽略
    await call(base, 'POST', '/api/v1/world/generate', a.cookie, { profile: generateProfile() }, 'gen-s')
    const world = db.prepare('SELECT world_id, generation_version FROM world_profiles WHERE user_id = ?').get(a.userId)
    const pinned = await call(base, 'POST', '/api/v1/world/assets/tasks', a.cookie, {
      kind: 'stage', variant: 'main-stage', prompt: '舞台背景,星光森林,儿童绘本风',
      worldId: 'wrong', generationVersion: 'v99',
    }, 'submit-3')
    assert.equal(pinned.status, 201)
    const pinnedRow = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get((await pinned.json()).task.id)
    assert.equal(pinnedRow.world_id, world.world_id)
    assert.equal(pinnedRow.generation_version, world.generation_version)
  } finally {
    server.close()
  }
})

test('admin 生成额度:GET 默认值,PUT 更新并写审计;非 admin 403;非法值 400', async () => {
  const { db, server, base } = await startServer()
  try {
    const { seedAccounts } = await import('./seed.mjs')
    seedAccounts(db)
    const learner = await register(base, 'learner1')
    const adminLogin = await call(base, 'POST', '/api/v1/auth/login', null, { username: 'ken', password: '123456' })
    const adminCookie = (adminLogin.headers.get('set-cookie') ?? '').split(';')[0]

    assert.equal((await call(base, 'GET', '/api/v1/admin/generation-limits', learner.cookie)).status, 403)
    assert.equal((await call(base, 'PUT', '/api/v1/admin/generation-limits', learner.cookie, { dailyMaxTasks: 5 })).status, 403)

    const got = await (await call(base, 'GET', '/api/v1/admin/generation-limits', adminCookie)).json()
    assert.equal(got.limits.dailyMaxTasks, 50)
    assert.equal(got.limits.maxRetries, 3)

    assert.equal((await call(base, 'PUT', '/api/v1/admin/generation-limits', adminCookie, { dailyMaxTasks: 0 })).status, 400)
    assert.equal((await call(base, 'PUT', '/api/v1/admin/generation-limits', adminCookie, {})).status, 400)

    const put = await call(base, 'PUT', '/api/v1/admin/generation-limits', adminCookie, { dailyMaxTasks: 5, maxRetries: 2 })
    assert.equal(put.status, 200)
    const updated = (await put.json()).limits
    assert.equal(updated.dailyMaxTasks, 5)
    assert.equal(updated.maxRetries, 2)
    assert.equal(updated.monthlyTokenBudget, 2000000, '未提供的字段保持不变')

    const audit = db.prepare("SELECT * FROM audit_logs WHERE action = 'admin.generation-limits'").all()
    assert.equal(audit.length, 1)
    assert.deepEqual(JSON.parse(audit[0].payload_json), { dailyMaxTasks: 5, maxRetries: 2 })
  } finally {
    server.close()
  }
})

test('位图管线:按 kind 路由格式/尺寸/透明(stage 横版非透明;character-base/equipment 1024 透明 webp)', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'a')
      /* formatSpecFor 纯函数口径:对齐 world-plan.mjs ASSET_SPECS;jpg 目标归一 webp 不透明 */
      assert.deepEqual(formatSpecFor('stage'), { format: 'webp', transparent: false })
      assert.deepEqual(formatSpecFor('poster-background'), { format: 'webp', transparent: false })
      assert.deepEqual(formatSpecFor('character-base'), { format: 'webp', transparent: true })
      assert.deepEqual(formatSpecFor('equipment'), { format: 'webp', transparent: true })
      assert.deepEqual(formatSpecFor('chest'), { format: 'webp', transparent: true })

      const requests = []
      const captureFetch = async (url, init) => {
        const request = JSON.parse(init.body)
        requests.push(request)
        const dimensions = request.aspect_ratio === '3:2' ? [1536, 1024] : [1024, 1024]
        return jsonResponse({
          model: 'image-01-test',
          data: { image_base64: [fakeJpeg(dimensions[0], dimensions[1]).toString('base64')] },
          base_resp: { status_code: 0, status_msg: 'success' },
        })
      }
      const stage = enqueueGeneration(db, taskParams(userId, { kind: 'stage', variant: 'main-stage' })).task
      const hero = enqueueGeneration(db, taskParams(userId, { kind: 'character-base', variant: 'hero' })).task
      const gear = enqueueGeneration(db, taskParams(userId, { kind: 'equipment', variant: 'gear-tent' })).task
      const out = await processGenerationQueue(db, { fetchImpl: captureFetch, mediaDir })
      assert.equal(out.processed, 3)
      assert.equal(requests.length, 3)

      /* 同刻入队顺序不作假设:按提示词里的分 kind 主体描述定位各请求(asset-prompts.mjs) */
      const byKind = (marker) => requests.find((request) => request.prompt.includes(marker))
      const stageReq = byKind('empty cozy performance stage scene')
      assert.equal(stageReq.aspect_ratio, '3:2', '舞台横版宽高比')
      const heroReq = byKind('official full-body character portrait')
      assert.equal(heroReq.aspect_ratio, '1:1')
      assert.ok(heroReq.prompt.includes('single subject only'), '提示词同步声明单主体透明构图')
      const gearReq = byKind('single dress-up / equipment item')
      assert.equal(gearReq.aspect_ratio, '1:1')
      assert.ok(gearReq.prompt.includes('uniform solid cream-white background'), '透明语义由纯色抠图背景实现')

      for (const [task, wide] of [[stage, true], [hero, false], [gear, false]]) {
        const row = db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(task.id)
        assert.equal(row.status, 'succeeded')
        assert.equal(row.format, 'jpg')
        assert.ok(row.asset_path.endsWith('.jpg'), '扩展名随真实位图格式')
        assert.equal(row.width, wide ? 1536 : 1024)
        assert.equal(row.height, 1024)
      }
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))

test('位图提示词:画面描述导向,不含 SceneSpec 输出契约;保留角色一致性与无文字水印要求', () =>
  withKey(FAKE_KEY, async () => {
    const db = openDatabase(':memory:')
    const mediaDir = makeMediaDir()
    try {
      const userId = makeUser(db, 'a')
      let prompt = ''
      const captureFetch = async (url, init) => {
        prompt = JSON.parse(init.body).prompt
        return jsonResponse({
          model: 'image-01-test',
          data: { image_base64: [fakeJpeg().toString('base64')] },
          base_resp: { status_code: 0, status_msg: 'success' },
        })
      }
      enqueueGeneration(db, taskParams(userId))
      const out = await processGenerationQueue(db, { fetchImpl: captureFetch, mediaDir })
      assert.equal(out.results[0].status, 'succeeded')
      assert.ok(!prompt.includes('SceneSpec'), '位图提示词不再要求 SceneSpec JSON')
      assert.ok(!prompt.includes('bodyShape'), '不再携带 SceneSpec 字段输出契约')
      assert.ok(prompt.includes('Keep the same face shape'), '保留角色跨素材一致性要求')
      assert.ok(prompt.includes('Strictly no text'), '保留无文字/水印/logo 要求')
    } finally {
      db.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  }))
