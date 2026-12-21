/**
 * 统一角色外观模型(2026-10-03 §一)服务端测试:
 * 旧贴纸/头像框迁移为皮肤/边框;互斥(每槽一件);旧 ID 兼容;GET /stage 携带外观。
 */
import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { PNG } from 'pngjs'

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

async function loginStudent(db, base, username = 'xueyuan') {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName: '学员' }),
  })
  assert.equal(res.status, 201)
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], userId: db.prepare('SELECT id FROM users WHERE username = ?').get(username).id }
}

function call(base, method, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      ...(cookie ? { cookie } : {}),
      'content-type': 'application/json',
      ...(key ? { 'idempotency-key': key } : {}),
    },
    ...(method === 'GET' || method === 'HEAD' ? {} : { body: JSON.stringify(body ?? {}) }),
  })
}

function grantPoints(db, userId, amount, referenceId = 'test:grant') {
  const now = new Date().toISOString()
  db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), userId, 'grant', amount, `${referenceId}:${crypto.randomUUID()}`, now)
}

import crypto from 'node:crypto'


test('外观装备:旧贴纸 ID 归一为皮肤,每槽一件互斥替换,卸下清除', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'app-user')
    grantPoints(db, userId, 500)
    await call(base, 'POST', '/api/v1/items/sticker-sun/purchase', cookie, {}, 'ap-buy-1')
    await call(base, 'POST', '/api/v1/items/sticker-moon/purchase', cookie, {}, 'ap-buy-2')

    // 旧接口 ID(sticker-sun)装备 → 服务端落 skin-sun
    const equipped = await call(base, 'POST', '/api/v1/items/sticker-sun/equip', cookie, {}, 'ap-eq-1')
    assert.equal(equipped.status, 200)
    const active = db.prepare(`SELECT r.active_protagonist_id AS id, c.asset_version AS version
      FROM character_rosters r JOIN user_characters c ON c.id = r.active_protagonist_id
      WHERE r.user_id = ?`).get(userId)
    const appearance = await (await call(base, 'GET', '/api/v1/appearance', cookie)).json()
    assert.equal(appearance.appearance.length, 1)
    assert.deepEqual(
      { slot: appearance.appearance[0].slot, itemId: appearance.appearance[0].itemId, characterId: appearance.appearance[0].characterId, characterVersion: appearance.appearance[0].characterVersion },
      { slot: 'skin', itemId: 'skin-sun', characterId: active.id, characterVersion: active.version },
    )

    // 互斥:第二件皮肤替换第一件,不会并存
    await call(base, 'POST', '/api/v1/items/sticker-moon/equip', cookie, {}, 'ap-eq-2')
    const after = await (await call(base, 'GET', '/api/v1/appearance', cookie)).json()
    assert.equal(after.appearance.length, 1)
    assert.equal(after.appearance[0].itemId, 'skin-moon')

    // 卸下
    await call(base, 'POST', '/api/v1/items/sticker-moon/unequip', cookie, {}, 'ap-un-1')
    const empty = await (await call(base, 'GET', '/api/v1/appearance', cookie)).json()
    assert.equal(empty.appearance.length, 0)
  } finally {
    server.close()
  }
})

test('外观装备:头像框迁移为边框;GET /stage 同时携带 placements 与 appearance', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'app-frame')
    grantPoints(db, userId, 500)
    await call(base, 'POST', '/api/v1/items/frame-pine/purchase', cookie, {}, 'ap-buy-f')
    await call(base, 'POST', '/api/v1/items/sticker-sun/purchase', cookie, {}, 'ap-buy-s')

    await call(base, 'POST', '/api/v1/items/frame-pine/equip', cookie, {}, 'ap-eq-f')
    await call(base, 'POST', '/api/v1/items/sticker-sun/equip', cookie, {}, 'ap-eq-s')

    const stage = await (await call(base, 'GET', '/api/v1/stage', cookie)).json()
    assert.equal(stage.placements.length, 0, '外观道具不再占用 placements 槽位')
    assert.equal(stage.appearance.length, 2)
    const slots = Object.fromEntries(stage.appearance.map((row) => [row.slot, row.itemId]))
    assert.deepEqual(slots, { skin: 'skin-sun', border: 'border-pine' })
  } finally {
    server.close()
  }
})

test('旧展示台行迁移:stage_placements 里的旧贴纸首次读取时转为皮肤凭证并移除', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'app-migrate')
    db.prepare(`INSERT INTO stage_placements(user_id, item_id, generated_asset_id, slot, z_index, scale, offset_x, offset_y)
      VALUES(?, 'sticker-banana', '', 'wall', 10, 1, 0, 0)`).run(userId)

    const stage = await (await call(base, 'GET', '/api/v1/stage', cookie)).json()
    assert.equal(stage.placements.length, 0, '迁移后 placements 不再有贴纸行')
    assert.equal(stage.appearance.length, 1)
    assert.equal(stage.appearance[0].slot, 'skin')
    assert.equal(stage.appearance[0].itemId, 'skin-magic-note')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stage_placements WHERE user_id = ? AND slot = 'wall'").get(userId).n, 0)
  } finally {
    server.close()
  }
})

test('旧线上皮肤记录:缺少角色绑定时首次读取补齐当前主角和版本', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'app-legacy-skin')
    const active = db.prepare(`SELECT r.active_protagonist_id AS id, c.asset_version AS version,
        c.approved_version AS approvedVersion
      FROM character_rosters r JOIN user_characters c ON c.id = r.active_protagonist_id
      WHERE r.user_id = ?`).get(userId)
    db.prepare(`INSERT INTO stage_appearance(user_id, slot, item_id, character_id, character_version, asset_id, updated_at)
      VALUES(?, 'skin', 'skin-magic-note', NULL, NULL, NULL, ?)`).run(userId, new Date().toISOString())

    const appearance = await (await call(base, 'GET', '/api/v1/appearance', cookie)).json()
    assert.deepEqual(
      { characterId: appearance.appearance[0].characterId, characterVersion: appearance.appearance[0].characterVersion },
      { characterId: active.id, characterVersion: active.approvedVersion ?? active.version },
    )
    const stored = db.prepare(`SELECT character_id AS characterId, character_version AS characterVersion
      FROM stage_appearance WHERE user_id = ? AND slot = 'skin'`).get(userId)
    assert.deepEqual({ ...stored }, { characterId: active.id, characterVersion: active.approvedVersion ?? active.version })
  } finally {
    server.close()
  }
})

test('外观守卫:未拥有 409;外观装备不创建 placements 行', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'app-guard')
    const notOwned = await call(base, 'POST', '/api/v1/items/sticker-sun/equip', cookie, {}, 'ap-eq-x')
    assert.equal(notOwned.status, 409)

    grantPoints(db, userId, 200)
    await call(base, 'POST', '/api/v1/items/sticker-sun/purchase', cookie, {}, 'ap-buy-g')
    await call(base, 'POST', '/api/v1/items/sticker-sun/equip', cookie, {}, 'ap-eq-g')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stage_placements WHERE user_id = ?").get(userId).n, 0)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM stage_appearance WHERE user_id = ? AND slot = 'skin'").get(userId).n, 1)
  } finally {
    server.close()
  }
})

test('皮肤严格绑定当前主角，旧卸装和旧摆放迁移不能覆盖新外观', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'app-identity')
    grantPoints(db, userId, 600)
    for (const [itemId, key] of [['sticker-sun', 's'], ['sticker-moon', 'm'], ['frame-pine', 'f'], ['badge-gold', 'b']]) {
      assert.equal((await call(base, 'POST', `/api/v1/items/${itemId}/purchase`, cookie, {}, `buy-${key}`)).status, 201)
    }
    const spoofed = await call(base, 'POST', '/api/v1/items/sticker-sun/equip', cookie,
      { characterId: 'another-user-character' }, 'spoof')
    assert.equal(spoofed.status, 409)
    assert.equal((await call(base, 'POST', '/api/v1/items/sticker-sun/equip', cookie, {}, 'skin-old')).status, 200)
    assert.equal((await call(base, 'POST', '/api/v1/items/sticker-moon/equip', cookie, {}, 'skin-new')).status, 200)
    assert.equal((await call(base, 'POST', '/api/v1/items/frame-pine/equip', cookie, {}, 'border')).status, 200)
    assert.equal((await call(base, 'POST', '/api/v1/items/badge-gold/equip', cookie, {}, 'badge')).status, 200)
    db.prepare(`INSERT INTO stage_placements(user_id, item_id, generated_asset_id, slot, z_index, scale, offset_x, offset_y)
      VALUES(?, 'sticker-sun', '', 'wall', 10, 1, 0, 0)`).run(userId)
    const rows = (await (await call(base, 'GET', '/api/v1/appearance', cookie)).json()).appearance
    assert.deepEqual(Object.fromEntries(rows.map((row) => [row.slot, row.itemId])),
      { skin: 'skin-moon', border: 'border-pine', badge: 'badge-gold' })
    await call(base, 'POST', '/api/v1/items/sticker-sun/unequip', cookie, {}, 'late-unequip')
    const stillEquipped = (await (await call(base, 'GET', '/api/v1/appearance', cookie)).json()).appearance
    assert.equal(stillEquipped.find((row) => row.slot === 'skin')?.itemId, 'skin-moon')
  } finally {
    server.close()
  }
})

test('已确认自定义主角装备皮肤时只补缺失母版，同版本幂等', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'skin-queue')
    /* This case exercises the generated custom-character path. Published
       Pangda now has a fixed GIF suite and must intentionally skip the queue. */
    const activeId = db.prepare('SELECT active_protagonist_id AS id FROM character_rosters WHERE user_id = ?').get(userId).id
    db.prepare("UPDATE user_characters SET source = 'custom', template_id = NULL, name = '自定义主角', approved_asset_id = 'approved-skin-base', approved_version = 'v1' WHERE id = ? AND user_id = ?")
      .run(activeId, userId)
    grantPoints(db, userId, 200)
    await call(base, 'POST', '/api/v1/items/sticker-crown/purchase', cookie, {}, 'sq-buy')

    const equipped = await call(base, 'POST', '/api/v1/items/sticker-crown/equip', cookie, {}, 'sq-eq')
    assert.equal(equipped.status, 200)
    /* A confirmed protagonist receives the complete eleven-skin suite. The
       purchased item is equipped immediately; the remaining suite masters
       are queued together so later skin changes never borrow another identity. */
    assert.equal((await equipped.json()).framesQueued, 11)
    const frames = db.prepare("SELECT variant, status, character_id AS characterId, generation_version AS version FROM generated_assets WHERE user_id = ? AND kind = 'skin' ORDER BY variant").all(userId)
    assert.equal(frames.length, 11)
    assert.deepEqual(frames.map((row) => row.variant), [
      'skin-crown:master', 'skin-crystal-gem:master', 'skin-magic-note:master',
      'skin-magic-wand:master', 'skin-mini-ship:master', 'skin-moon:master',
      'skin-rainbow-cloud:master', 'skin-rainbow-kitty:master', 'skin-snowflake:master',
      'skin-star-candy:master', 'skin-sun:master',
    ])
    assert.ok(frames.every((row) => row.characterId === activeId && row.version === 'v1' && row.status === 'queued'))

    // 幂等:同皮肤同角色重复装备不重复建行
    await call(base, 'POST', '/api/v1/items/sticker-crown/equip', cookie, {}, 'sq-eq-2')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'skin'").get(userId).n, 11)
  } finally {
    server.close()
  }
})

test('Ken 的一一女王使用私有 v3 套组，不排入付费皮肤帧队列', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'ken')
    grantPoints(db, userId, 200)
    assert.equal((await call(base, 'POST', '/api/v1/items/sticker-sun/purchase', cookie, {}, 'queen-buy')).status, 201)
    const character = db.prepare(`SELECT c.template_id AS templateId FROM character_rosters r
      JOIN user_characters c ON c.id = r.active_protagonist_id WHERE r.user_id = ?`).get(userId)
    assert.equal(character?.templateId, 'yiyi-queen')
    const result = await call(base, 'POST', '/api/v1/items/sticker-sun/equip', cookie, {}, 'queen-equip')
    assert.equal(result.status, 200)
    assert.equal((await result.json()).framesQueued, 0)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'skin'").get(userId).n, 0)
  } finally { server.close() }
})

test('默认主角胖哒使用公开固定 GIF 套组，不排入付费皮肤帧队列', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'pangda-static')
    grantPoints(db, userId, 200)
    assert.equal((await call(base, 'POST', '/api/v1/items/sticker-sun/purchase', cookie, {}, 'pangda-buy')).status, 201)
    const character = db.prepare(`SELECT c.template_id AS templateId FROM character_rosters r
      JOIN user_characters c ON c.id = r.active_protagonist_id WHERE r.user_id = ?`).get(userId)
    assert.equal(character?.templateId, 'pangda')
    const result = await call(base, 'POST', '/api/v1/items/sticker-sun/equip', cookie, {}, 'pangda-equip')
    assert.equal(result.status, 200)
    assert.equal((await result.json()).framesQueued, 0)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'skin'").get(userId).n, 0)
  } finally { server.close() }
})

test('皮肤帧集齐且透明锚点一致才组装 GIF', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await loginStudent(db, base, 'skin-gif')
    const { maybeAssembleSkinGif, SKIN_FRAME_IDS } = await import('./generation.mjs')
    const { default: fs } = await import('node:fs')
    const { default: path } = await import('node:path')
    const mediaDir = path.join(process.cwd(), '.tmp-skin-gif-test')
    fs.rmSync(mediaDir, { recursive: true, force: true })
    fs.mkdirSync(path.join(mediaDir, userId), { recursive: true })
    for (const [frameIndex, frame] of SKIN_FRAME_IDS.entries()) {
      const rel = `${userId}/skin-skin-crown-${frame}.png`
      const image = new PNG({ width: 512, height: 512 })
      for (let y = 50; y < 490; y++) for (let x = 140; x < 370; x++) {
        const at = (y * 512 + x) * 4
        image.data.set([230, 170, 80, 255], at)
      }
      for (let y = 100; y < 150; y++) for (let x = 190 + frameIndex * 8; x < 220 + frameIndex * 8; x++) {
        image.data.set([20, 70, 200, 255], (y * 512 + x) * 4)
      }
      fs.writeFileSync(path.join(mediaDir, rel), PNG.sync.write(image))
      db.prepare(`INSERT INTO generated_assets(id, user_id, world_id, character_id, kind, variant, status, asset_path, prompt_hash, input_hash, generation_version, created_at, updated_at)
        VALUES(?, ?, 'default', 'char-x', 'skin', ?, 'succeeded', ?, 'h', 'h', 'v9', '2026-10-03', '2026-10-03')`)
        .run(`id-${userId}-${frame}`, userId, `skin-crown:${frame}`, rel)
    }
    const ok = maybeAssembleSkinGif(db, {
      kind: 'skin', variant: 'skin-crown:idle', user_id: userId, world_id: 'default', character_id: 'char-x', generation_version: 'v9',
    }, { mediaDir, clock: () => new Date().toISOString() })
    assert.equal(ok, true)
    const gifRow = db.prepare("SELECT * FROM generated_assets WHERE user_id = ? AND kind = 'skin' AND variant = 'skin-crown:gif'").get(userId)
    assert.ok(gifRow)
    assert.equal(gifRow.status, 'succeeded')
    assert.equal(gifRow.mime_type, 'image/gif')
    assert.ok(fs.existsSync(path.join(mediaDir, gifRow.asset_path)), 'GIF 文件真实落盘')
    const { spawnSync } = await import('node:child_process')
    const inspect = spawnSync(process.env.PYTHON ?? 'python3', ['-c',
      'from PIL import Image; import sys; i=Image.open(sys.argv[1]); n=i.n_frames; corners=[]; centers=[]; [(i.seek(f), corners.append(i.convert("RGBA").getpixel((0,0))[3]), centers.append(i.convert("RGBA").getpixel((256,256))[3])) for f in range(n)]; print(n, corners, centers)',
      path.join(mediaDir, gifRow.asset_path)], { encoding: 'utf8' })
    assert.equal(inspect.status, 0, inspect.stderr)
    assert.equal(inspect.stdout.trim(), '5 [0, 0, 0, 0, 0] [255, 255, 255, 255, 255]', '每帧背景透明、人物不透明')
    const opaque = new PNG({ width: 512, height: 512 })
    opaque.data.fill(255)
    fs.writeFileSync(path.join(mediaDir, `${userId}/skin-skin-crown-idle.png`), PNG.sync.write(opaque))
    assert.equal(maybeAssembleSkinGif(db, {
      kind: 'skin', variant: 'skin-crown:idle', user_id: userId, world_id: 'default', character_id: 'char-x', generation_version: 'v9',
    }, { mediaDir, clock: () => new Date().toISOString() }), false, '不透明帧不得登记为合格 GIF')
    const failedGif = db.prepare("SELECT status, error_code FROM generated_assets WHERE user_id = ? AND kind = 'skin' AND variant = 'skin-crown:gif'").get(userId)
    assert.equal(failedGif?.status, 'failed', 'GIF 组装失败必须留下可重试的派生任务')
    assert.equal(failedGif?.error_code, 'SKIN_GIF_ASSEMBLY_FAILED')
    const shifted = new PNG({ width: 512, height: 512 })
    for (let y = 50; y < 490; y++) for (let x = 240; x < 470; x++) {
      shifted.data.set([230, 170, 80, 255], (y * 512 + x) * 4)
    }
    fs.writeFileSync(path.join(mediaDir, `${userId}/skin-skin-crown-idle.png`), PNG.sync.write(shifted))
    assert.equal(maybeAssembleSkinGif(db, {
      kind: 'skin', variant: 'skin-crown:idle', user_id: userId, world_id: 'default', character_id: 'char-x', generation_version: 'v9',
    }, { mediaDir, clock: () => new Date().toISOString() }), false, '角色横向锚点漂移不得组装')
    fs.rmSync(mediaDir, { recursive: true, force: true })
  } finally {
    server.close()
  }
})
