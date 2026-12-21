/**
 * P2 角色库测试(计划 §2 六默认角色 / §4 自定义角色流程 / §19 角色验收):
 * 六默认种子、test=胖哒、ken 的 legacy 花名册(女王+四伙伴+五默认候选)、提示词确认前不生成、主角不可删、
 * 配角升主角、角色库无限保存(显式上限策略 409)、游标分页、候选区不消失、快照写入、账号隔离与老师只读。
 *
 * 路由尚未挂进 app.mjs(主会话统一挂载):测试服务器把 characterRoutes 手动分发,
 * 认证等其余端点走真实 createApp,compilePath 逻辑与 app.mjs 保持一致。
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { rasterFixture } from './test-raster-fixture.mjs'
import { createApp } from './app.mjs'
import { DEFAULT_CHARACTER_TEMPLATES, defaultCharacterId, ensureCustomSkinSuite, ensureDefaultCharacters, writeCharacterSnapshot } from './characters.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { processGenerationQueue, updateGenerationLimits } from './generation.mjs'
import { sendJson } from './http.mjs'
import { characterRoutes } from './routes-characters.mjs'
import { seedAccounts } from './seed.mjs'

const FAKE_KEY = 'sk-characters-test-secret'

function fakeJpeg(width = 1024, height = 1024) {
  return rasterFixture('jpg', width, height)
}

/** 位图成功响应:与 MiniMax 图片接口同形,角色素材消费不依赖真实供应商。 */
const successFetch = async () => ({
  ok: true,
  status: 200,
  text: async () => JSON.stringify({
    model: 'image-01-test',
    data: { image_base64: [fakeJpeg().toString('base64')] },
    base_resp: { status_code: 0, status_msg: 'success' },
  }),
})

test('历史角色快照只使用 approved 成功素材，不把 idle/pending/fallback 占位写入 asset_url', () => {
  const db = openDatabase(':memory:')
  try {
    const now = nowIso()
    const userId = 'snapshot-approved-only'
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, 'snapshot-approved-only', 'x', '快照测试', 'student', 'active', now, now)
    db.prepare(`INSERT INTO generated_assets(id, user_id, world_id, kind, variant, status, asset_path, fallback_path, prompt_hash, generation_version, retry_count, created_at, updated_at, character_id)
      VALUES('idle-task', ?, 'w', 'character-base', 'c', 'failed', NULL, 'placeholders/neutral-character.svg', 'p', 'v2', 0, ?, ?, 'c'),
             ('approved-task', ?, 'w', 'character-base', 'c', 'succeeded', 'u/approved.jpg', 'placeholders/neutral-character.svg', 'p2', 'v1', 0, ?, ?, 'c')`).run(userId, now, now, userId, now, now)
    const character = { id: 'c', user_id: userId, name: '豆豆', asset_version: 'v2', idle_asset_id: 'idle-task', approved_asset_id: null }
    writeCharacterSnapshot(db, userId, character, 'protagonist')
    let row = db.prepare('SELECT asset_url FROM character_snapshots WHERE user_id = ?').get(userId)
    assert.equal(row.asset_url, null)
    const approved = { ...character, approved_asset_id: 'approved-task', approved_version: 'v1' }
    writeCharacterSnapshot(db, userId, approved, 'protagonist')
    /* nowIso() may legitimately return the same millisecond for two snapshots;
       insertion order is the only deterministic tie-breaker in this fixture. */
    row = db.prepare('SELECT asset_url, character_version FROM character_snapshots WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 1').get(userId)
    assert.equal(row.asset_url, '/media/u/approved.jpg')
    assert.equal(row.character_version, 'v1', '有 approved 素材时快照必须冻结 approved_version')
  } finally {
    db.close()
  }
})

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

function compilePath(path) {
  const names = []
  const pattern = path.split('/').map((segment) => {
    if (segment.startsWith(':')) {
      names.push(segment.slice(1))
      return '([^/]+)'
    }
    return segment.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
  }).join('/')
  return { regex: new RegExp(`^${pattern}$`), names }
}

async function startServer({ seed = false } = {}) {
  const db = openDatabase(':memory:')
  if (seed) seedAccounts(db)
  const app = createApp({ db })
  const compiled = characterRoutes.map((route) => ({ ...route, ...compilePath(route.path) }))
  const server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost')
    for (const route of compiled) {
      if (route.method !== req.method) continue
      const match = route.regex.exec(url.pathname)
      if (match) {
        const params = Object.fromEntries(route.names.map((name, index) => [name, decodeURIComponent(match[index + 1])]))
        // 同步 throw(如 requireUser 401)与异步 reject 都要兜住,与 app.mjs 的 try/catch 口径一致
        try {
          Promise.resolve(route.handler(db, req, res, url, params))
            .catch((error) => sendJson(res, error.status ?? 500, { error: error.status ? error.message : '服务器开小差了，请稍后再试' }))
        } catch (error) {
          sendJson(res, error.status ?? 500, { error: error.status ? error.message : '服务器开小差了，请稍后再试' })
        }
        return
      }
    }
    app(req, res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

function cookieOf(response) {
  return (response.headers.get('set-cookie') ?? '').split(';')[0]
}

async function register(base, username) {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName: '小学员' }),
  })
  assert.equal(res.status, 201)
  const body = await res.json()
  return { cookie: cookieOf(res), userId: body.user.id }
}

async function login(base, username, password) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  assert.equal(res.status, 200)
  return { cookie: cookieOf(res), userId: (await res.json()).user.id }
}

function get(base, path, cookie) {
  return fetch(`${base}${path}`, { headers: { cookie } })
}

function post(base, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', cookie, ...(key ? { 'idempotency-key': key } : {}) },
    body: JSON.stringify(body ?? {}),
  })
}

function del(base, path, cookie, key) {
  return fetch(`${base}${path}`, { method: 'DELETE', headers: { cookie, 'idempotency-key': key } })
}

function sampleDraft(name) {
  return {
    name,
    speciesOrType: '小柴犬',
    personality: '安静温柔',
    clothing: '橙色背带裤',
    colorPalette: ['#F08A3C', '#FFF3E4'],
    favoriteElements: ['木吉他'],
    extraRequest: '喜欢坐在窗边弹琴',
  }
}

test('六默认角色种子:test 账号默认主角胖哒,其余五只进候选区', async () => {
  const { server, base, db } = await startServer({ seed: true })
  try {
    const { cookie, userId } = await login(base, 'test', 'test')
    const res = await get(base, '/api/v1/characters', cookie)
    assert.equal(res.status, 200)
    const { characters, roster } = await res.json()
    assert.equal(characters.length, 6, '默认角色齐全(不含已退役水晶王子)')
    assert.deepEqual(
      characters.map((c) => c.name).sort(),
      ['奇奇', '墨墨', '胖哒', '栗栗', '阿橘', '阿蒙'].sort(),
    )
    assert.ok(characters.every((c) => c.source === 'default' && c.status === 'fallback' && c.promptStatus === 'confirmed'))
    const pangdaId = defaultCharacterId(userId, 'pangda')
    assert.equal(roster.activeProtagonistId, pangdaId, 'test 默认主角必须是胖哒')
    assert.equal(roster.activeCompanionIds.length, 0)
    assert.equal(roster.candidateCharacterIds.length, 5, '其余五只进候选区')
    assert.ok(!roster.candidateCharacterIds.includes(pangdaId))
    assert.equal(roster.maxCustomCharacters, null, '自定义角色数量不设表内上限(由资源与权限策略控制)')
    assert.equal(roster.maxActiveCharacters, 6)
    const pangda = characters.find((c) => c.id === pangdaId)
    assert.equal(pangda.role, 'protagonist')
    assert.equal(pangda.stageStatus, 'protagonist')
    assert.equal(pangda.personality, '暖心鼓励队长')
    // 幂等:重复种子不产生重复角色
    seedAccounts(db)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_characters WHERE user_id = ?').get(userId).n, 6)
  } finally {
    server.close()
  }
})

test('ken 获得 legacy 花名册:一一女王主角 + 四伙伴 + 五默认候选(幂等,不动既有数据)', async () => {
  const { server, base, db } = await startServer({ seed: true })
  try {
    const { cookie, userId } = await login(base, 'ken', '123456')
    // 启动种子不动 ken:ken 尚无 user_characters / character_rosters 行
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_characters WHERE user_id = ?').get(userId).n, 0)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM character_rosters WHERE user_id = ?').get(userId).n, 0)
    // 懒种子:ken 获得 11 行(6 默认候选 + 5 legacy),花名册主角为一一女王
    const kenRow = db.prepare('SELECT * FROM users WHERE id = ?').get(userId)
    assert.equal(ensureDefaultCharacters(db, kenRow), true)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_characters WHERE user_id = ?').get(userId).n, 11)
    // 幂等:重复种子不产生重复角色,花名册不被重置
    assert.equal(ensureDefaultCharacters(db, kenRow), true)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_characters WHERE user_id = ?').get(userId).n, 11)
    // HTTP 层面:主角一一女王(legacy),四伙伴在舞台,六默认在候选区
    const res = await get(base, '/api/v1/characters', cookie)
    assert.equal(res.status, 200)
    const { characters, roster } = await res.json()
    assert.equal(characters.length, 11)
    const queenId = `${userId}|legacy|yiyi-queen`
    assert.equal(roster.activeProtagonistId, queenId)
    assert.equal(roster.activeCompanionIds.length, 4)
    assert.equal(roster.candidateCharacterIds.length, 6)
    const queen = characters.find((character) => character.id === queenId)
    assert.equal(queen.name, '一一女王')
    assert.equal(queen.source, 'legacy')
    assert.equal(queen.stageStatus, 'protagonist')
    // legacy 角色不可删(与默认角色同口径)
    const deleteLegacy = await del(base, `/api/v1/characters/${encodeURIComponent(queenId)}`, cookie, 'del-legacy')
    assert.equal(deleteLegacy.status, 409)
    // 五默认 IP 角色是 ken 的备选:胖哒可被设为新主角,女王回候选区不消失
    const pangdaId = defaultCharacterId(userId, 'pangda')
    const setPangda = await post(base, `/api/v1/characters/${encodeURIComponent(pangdaId)}/set-protagonist`, cookie, {}, 'set-pangda')
    assert.equal(setPangda.status, 200)
    const after = await get(base, '/api/v1/characters', cookie)
    const { roster: rosterAfter } = await after.json()
    assert.equal(rosterAfter.activeProtagonistId, pangdaId)
    assert.ok(rosterAfter.candidateCharacterIds.includes(queenId))
    // 切回一一女王,保证用例结束后 ken 的舞台保持原样
    const setQueen = await post(base, `/api/v1/characters/${encodeURIComponent(queenId)}/set-protagonist`, cookie, {}, 'set-queen')
    assert.equal(setQueen.status, 200)
  } finally {
    server.close()
  }
})

test('ken 旧库已有空 roster 时补齐原主角、四伙伴和五默认候选，重复执行不变', () => {
  const db = openDatabase(':memory:')
  try {
    const now = nowIso()
    const userId = 'ken-empty-roster'
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, 'ken', 'x', 'Ken', 'student', 'active', now, now)
    db.prepare(`INSERT INTO character_rosters(
      user_id, active_protagonist_id, active_companion_ids_json, candidate_character_ids_json,
      custom_character_ids_json, max_custom_characters, max_active_characters, updated_at
    ) VALUES(?, NULL, '[]', '[]', '[]', 6, 6, ?)`).run(userId, now)

    ensureDefaultCharacters(db, { id: userId, username: 'ken' })
    const first = db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId)
    assert.equal(first.active_protagonist_id, `${userId}|legacy|yiyi-queen`)
    assert.deepEqual(JSON.parse(first.active_companion_ids_json), [
      `${userId}|legacy|rainbow-kitty`,
      `${userId}|legacy|phantom-kitty`,
      `${userId}|legacy|little-cloud`,
      `${userId}|legacy|messy-cloud`,
    ])
    assert.equal(JSON.parse(first.candidate_character_ids_json).length, 6)

    ensureDefaultCharacters(db, { id: userId, username: 'ken' })
    const again = db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId)
    assert.deepEqual(again, first, '幂等重试不应改动已补齐花名册')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_characters WHERE user_id = ?').get(userId).n, 11)
  } finally {
    db.close()
  }
})

test('ken 空 roster 但已有自定义角色时恢复自定义舞台，legacy 与默认角色只进候选', () => {
  const db = openDatabase(':memory:')
  try {
    const now = nowIso()
    const userId = 'ken-empty-custom-roster'
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, 'ken', 'x', 'Ken', 'student', 'active', now, now)
    const insert = db.prepare(`INSERT INTO user_characters(
      id, user_id, source, template_id, name, role, personality, species_or_type, clothing,
      color_palette_json, favorite_elements_json, custom_prompt, prompt_status, asset_version,
      status, idle_asset_id, guitar_asset_id, reaction_asset_ids_json, created_at, updated_at
    ) VALUES(?, ?, 'custom', NULL, ?, ?, '温柔', '小狗', '卫衣',
      '[]', '[]', NULL, 'draft', 'v1', 'fallback', NULL, NULL, '[]', ?, ?) `)
    insert.run('ken-custom-main', userId, '自定义主角', 'protagonist', now, now)
    insert.run('ken-custom-friend', userId, '自定义配角', 'companion', now, now)
    db.prepare(`INSERT INTO character_rosters(
      user_id, active_protagonist_id, active_companion_ids_json, candidate_character_ids_json,
      custom_character_ids_json, max_custom_characters, max_active_characters, updated_at
    ) VALUES(?, NULL, '[]', '[]', '[]', 6, 6, ?)`).run(userId, now)

    ensureDefaultCharacters(db, { id: userId, username: 'ken' })
    const roster = db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId)
    assert.equal(roster.active_protagonist_id, 'ken-custom-main')
    assert.deepEqual(JSON.parse(roster.active_companion_ids_json), ['ken-custom-friend'])
    assert.deepEqual(JSON.parse(roster.custom_character_ids_json), ['ken-custom-main', 'ken-custom-friend'])
    const candidates = JSON.parse(roster.candidate_character_ids_json)
    assert.equal(candidates.length, 11, '五个 legacy + 六个默认 IP 全部留作候选')
    assert.ok(candidates.includes(`${userId}|legacy|yiyi-queen`))
    assert.ok(candidates.includes(defaultCharacterId(userId, 'pangda')))
  } finally {
    db.close()
  }
})

test('ken 已有自定义舞台时不追加 legacy 伙伴上台，只补全为可选角色', () => {
  const db = openDatabase(':memory:')
  try {
    const now = nowIso()
    const userId = 'ken-custom-stage'
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, 'ken', 'x', 'Ken', 'student', 'active', now, now)
    ensureDefaultCharacters(db, { id: userId, username: 'ken' })
    const insert = db.prepare(`INSERT INTO user_characters(
      id, user_id, source, template_id, name, role, personality, species_or_type, clothing,
      color_palette_json, favorite_elements_json, custom_prompt, prompt_status, asset_version,
      status, idle_asset_id, guitar_asset_id, reaction_asset_ids_json, created_at, updated_at
    ) VALUES(?, ?, 'custom', NULL, ?, 'companion', '温柔', '小狗', '卫衣', '[]', '[]', NULL, 'draft', 'v1', 'fallback', NULL, NULL, '[]', ?, ?)`)
    insert.run('ken-own-main', userId, '自定义主角', now, now)
    insert.run('ken-own-friend', userId, '自定义配角', now, now)
    const defaultCandidates = DEFAULT_CHARACTER_TEMPLATES.map((template) => defaultCharacterId(userId, template.templateId))
    db.prepare(`UPDATE character_rosters SET active_protagonist_id = ?, active_companion_ids_json = ?,
      candidate_character_ids_json = ?, custom_character_ids_json = ?, updated_at = ? WHERE user_id = ?`)
      .run('ken-own-main', JSON.stringify(['ken-own-friend']), JSON.stringify(defaultCandidates),
        JSON.stringify(['ken-own-main', 'ken-own-friend']), now, userId)

    ensureDefaultCharacters(db, { id: userId, username: 'ken' })
    const roster = db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId)
    assert.equal(roster.active_protagonist_id, 'ken-own-main')
    assert.deepEqual(JSON.parse(roster.active_companion_ids_json), ['ken-own-friend'])
    assert.deepEqual(JSON.parse(roster.custom_character_ids_json), ['ken-own-main', 'ken-own-friend'])
    const candidates = JSON.parse(roster.candidate_character_ids_json)
    assert.equal(candidates.length, 11, '五默认 IP 与五个 legacy 角色都保留在候选')
    assert.ok(candidates.includes(`${userId}|legacy|yiyi-queen`))
    assert.ok(candidates.includes(`${userId}|legacy|rainbow-kitty`))
  } finally {
    db.close()
  }
})

test('ken 保留一一女王但已换自定义配角时，不把旧四伙伴强行拉回舞台', () => {
  const db = openDatabase(':memory:')
  try {
    const now = nowIso()
    const userId = 'ken-custom-companion'
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, 'ken', 'x', 'Ken', 'student', 'active', now, now)
    ensureDefaultCharacters(db, { id: userId, username: 'ken' })
    db.prepare(`INSERT INTO user_characters(
      id, user_id, source, template_id, name, role, personality, species_or_type, clothing,
      color_palette_json, favorite_elements_json, custom_prompt, prompt_status, asset_version,
      status, idle_asset_id, guitar_asset_id, reaction_asset_ids_json, created_at, updated_at
    ) VALUES('ken-own-friend', ?, 'custom', NULL, '自定义配角', 'companion', '温柔', '小狗', '卫衣',
      '[]', '[]', NULL, 'draft', 'v1', 'fallback', NULL, NULL, '[]', ?, ?)`).run(userId, now, now)
    const queenId = `${userId}|legacy|yiyi-queen`
    const defaultCandidates = DEFAULT_CHARACTER_TEMPLATES.map((template) => defaultCharacterId(userId, template.templateId))
    db.prepare(`UPDATE character_rosters SET active_protagonist_id = ?, active_companion_ids_json = ?,
      candidate_character_ids_json = ?, custom_character_ids_json = ?, updated_at = ? WHERE user_id = ?`)
      .run(queenId, JSON.stringify(['ken-own-friend']), JSON.stringify(defaultCandidates),
        JSON.stringify(['ken-own-friend']), now, userId)

    ensureDefaultCharacters(db, { id: userId, username: 'ken' })
    const roster = db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId)
    assert.equal(roster.active_protagonist_id, queenId)
    assert.deepEqual(JSON.parse(roster.active_companion_ids_json), ['ken-own-friend'])
    const candidates = JSON.parse(roster.candidate_character_ids_json)
    assert.equal(candidates.length, 10, '五默认 IP + 四个旧伙伴均成为候选')
    assert.ok(candidates.includes(`${userId}|legacy|rainbow-kitty`))
  } finally {
    db.close()
  }
})

test('旧花名册升级:幂等补齐默认候选,保留自定义主角/配角与自定义名单', () => {
  const db = openDatabase(':memory:')
  try {
    const now = nowIso()
    const userId = 'legacy-roster-upgrade'
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, 'legacy-roster-upgrade', 'x', '旧账号', 'student', 'active', now, now)
    ensureDefaultCharacters(db, { id: userId, username: 'legacy-roster-upgrade' })
    const customProtagonist = 'custom-protagonist'
    const customCompanion = 'custom-companion'
    const insert = db.prepare(`INSERT INTO user_characters(
      id, user_id, source, template_id, name, role, personality, species_or_type, clothing,
      color_palette_json, favorite_elements_json, custom_prompt, prompt_status, asset_version,
      status, idle_asset_id, guitar_asset_id, reaction_asset_ids_json, created_at, updated_at
    ) VALUES(?, ?, 'custom', NULL, ?, 'companion', '温柔', '小狗', '卫衣', '[]', '[]', NULL, 'draft', 'v1', 'fallback', NULL, NULL, '[]', ?, ?)`)
    insert.run(customProtagonist, userId, '自定义主角', now, now)
    insert.run(customCompanion, userId, '自定义配角', now, now)
    db.prepare(`UPDATE character_rosters SET active_protagonist_id = ?, active_companion_ids_json = ?,
      candidate_character_ids_json = '[]', custom_character_ids_json = ?, updated_at = ? WHERE user_id = ?`)
      .run(customProtagonist, JSON.stringify([customCompanion]), JSON.stringify([customProtagonist, customCompanion]), now, userId)

    ensureDefaultCharacters(db, { id: userId, username: 'legacy-roster-upgrade' })
    const roster = db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId)
    assert.equal(roster.active_protagonist_id, customProtagonist)
    assert.deepEqual(JSON.parse(roster.active_companion_ids_json), [customCompanion])
    assert.deepEqual(JSON.parse(roster.custom_character_ids_json), [customProtagonist, customCompanion])
    const candidates = JSON.parse(roster.candidate_character_ids_json)
    assert.equal(candidates.length, 6, '旧候选为空时应补齐六个默认角色')
    assert.ok(candidates.includes(defaultCharacterId(userId, 'pangda')))

    // 再执行一次不重复、不重置任何用户选择。
    ensureDefaultCharacters(db, { id: userId, username: 'legacy-roster-upgrade' })
    const again = db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId)
    assert.deepEqual(JSON.parse(again.candidate_character_ids_json), candidates)
    assert.equal(again.active_protagonist_id, customProtagonist)
  } finally {
    db.close()
  }
})

test('旧空花名册升级:从角色行恢复遗漏的自定义名单与候选，不让自定义角色变成孤儿', () => {
  const db = openDatabase(':memory:')
  try {
    const now = nowIso()
    const userId = 'orphan-custom-roster-upgrade'
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, 'orphan-custom-roster-upgrade', 'x', '旧账号', 'student', 'active', now, now)
    db.prepare(`INSERT INTO user_characters(
      id, user_id, source, template_id, name, role, personality, species_or_type, clothing,
      color_palette_json, favorite_elements_json, custom_prompt, prompt_status, asset_version,
      status, idle_asset_id, guitar_asset_id, reaction_asset_ids_json, created_at, updated_at
    ) VALUES('orphan-custom', ?, 'custom', NULL, '旧自定义角色', 'companion', '安静', '小鹿', '蓝色外套',
      '[]', '[]', NULL, 'draft', 'v1', 'fallback', NULL, NULL, '[]', ?, ?)`).run(userId, now, now)
    db.prepare(`INSERT INTO character_rosters(
      user_id, active_protagonist_id, active_companion_ids_json, candidate_character_ids_json,
      custom_character_ids_json, max_custom_characters, max_active_characters, updated_at
    ) VALUES(?, NULL, '[]', '[]', '[]', 6, 6, ?)`).run(userId, now)

    ensureDefaultCharacters(db, { id: userId, username: 'orphan-custom-roster-upgrade' })
    const roster = db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId)
    assert.deepEqual(JSON.parse(roster.custom_character_ids_json), ['orphan-custom'])
    assert.ok(JSON.parse(roster.candidate_character_ids_json).includes('orphan-custom'))
    assert.equal(roster.active_protagonist_id, defaultCharacterId(userId, 'pangda'))

    const first = JSON.stringify(roster)
    ensureDefaultCharacters(db, { id: userId, username: 'orphan-custom-roster-upgrade' })
    assert.equal(JSON.stringify(db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId)), first)
  } finally {
    db.close()
  }
})

test('旧花名册主角引用丢失时优先恢复自定义 protagonist，不擅自切回默认主角', () => {
  const db = openDatabase(':memory:')
  try {
    const now = nowIso()
    const userId = 'missing-protagonist-reference'
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, 'missing-protagonist-reference', 'x', '旧账号', 'student', 'active', now, now)
    db.prepare(`INSERT INTO user_characters(
      id, user_id, source, template_id, name, role, personality, species_or_type, clothing,
      color_palette_json, favorite_elements_json, custom_prompt, prompt_status, asset_version,
      status, idle_asset_id, guitar_asset_id, reaction_asset_ids_json, created_at, updated_at
    ) VALUES('remembered-main', ?, 'custom', NULL, '原主角', 'protagonist', '勇敢', '小鹿', '蓝色外套',
      '[]', '[]', NULL, 'draft', 'v1', 'fallback', NULL, NULL, '[]', ?, ?)`).run(userId, now, now)
    db.prepare(`INSERT INTO character_rosters(
      user_id, active_protagonist_id, active_companion_ids_json, candidate_character_ids_json,
      custom_character_ids_json, max_custom_characters, max_active_characters, updated_at
    ) VALUES(?, 'deleted-character', '[]', '[]', '["remembered-main"]', 6, 6, ?)`).run(userId, now)

    ensureDefaultCharacters(db, { id: userId, username: 'missing-protagonist-reference' })
    const roster = db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId)
    assert.equal(roster.active_protagonist_id, 'remembered-main')
    assert.deepEqual(JSON.parse(roster.custom_character_ids_json), ['remembered-main'])
    assert.ok(JSON.parse(roster.candidate_character_ids_json).includes(defaultCharacterId(userId, 'pangda')))
  } finally {
    db.close()
  }
})

test('旧账号没有花名册时从自定义角色行恢复主角和候选，且不改历史快照', () => {
  const db = openDatabase(':memory:')
  try {
    const now = nowIso()
    const userId = 'missing-roster-upgrade'
    db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
      .run(userId, 'missing-roster-upgrade', 'x', '旧账号', 'student', 'active', now, now)
    const insert = db.prepare(`INSERT INTO user_characters(
      id, user_id, source, template_id, name, role, personality, species_or_type, clothing,
      color_palette_json, favorite_elements_json, custom_prompt, prompt_status, asset_version,
      status, idle_asset_id, guitar_asset_id, reaction_asset_ids_json, created_at, updated_at
    ) VALUES(?, ?, 'custom', NULL, ?, ?, '安静', '小鹿', '蓝色外套',
      '[]', '[]', NULL, 'draft', 'v1', 'fallback', NULL, NULL, '[]', ?, ?) `)
    insert.run('old-custom-main', userId, '旧主角', 'protagonist', now, now)
    insert.run('old-custom-friend', userId, '旧伙伴', 'companion', now, now)
    db.prepare(`INSERT INTO character_snapshots(id, user_id, character_id, character_version, name, role, asset_url, created_at)
      VALUES('historic-snapshot', ?, 'old-custom-main', 'v1', '旧主角', 'protagonist', '/media/old.png', ?)`).run(userId, now)

    ensureDefaultCharacters(db, { id: userId, username: 'missing-roster-upgrade' })
    const roster = db.prepare('SELECT * FROM character_rosters WHERE user_id = ?').get(userId)
    assert.equal(roster.active_protagonist_id, 'old-custom-main')
    assert.deepEqual(JSON.parse(roster.custom_character_ids_json), ['old-custom-main', 'old-custom-friend'])
    assert.deepEqual(JSON.parse(roster.active_companion_ids_json), ['old-custom-friend'])
    const candidates = JSON.parse(roster.candidate_character_ids_json)
    assert.ok(candidates.includes(defaultCharacterId(userId, 'pangda')))
    const snapshot = db.prepare("SELECT character_id, asset_url FROM character_snapshots WHERE id = 'historic-snapshot'").get()
    assert.equal(snapshot.character_id, 'old-custom-main')
    assert.equal(snapshot.asset_url, '/media/old.png')
  } finally {
    db.close()
  }
})

test('新注册账号首次访问获得五默认候选,默认主角胖哒;未登录 401', async () => {
  const { server, base } = await startServer()
  try {
    const anonymous = await get(base, '/api/v1/characters', '')
    assert.equal(anonymous.status, 401)
    const { cookie, userId } = await register(base, 'xueyuan1')
    const res = await get(base, '/api/v1/characters', cookie)
    assert.equal(res.status, 200)
    const { characters, roster } = await res.json()
    assert.equal(characters.length, 6)
    assert.equal(roster.activeProtagonistId, defaultCharacterId(userId, 'pangda'))
    assert.equal(roster.candidateCharacterIds.length, 5)
  } finally {
    server.close()
  }
})

test('提示词确认前不生成;确认后入队 queued 且可编辑提示词;重复确认 409', async () => {
  const { server, base, db } = await startServer()
  try {
    const { cookie, userId } = await register(base, 'xueyuan2')
    const created = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('豆豆'), 'draft-1')
    assert.equal(created.status, 201)
    const draft = (await created.json()).character
    assert.equal(draft.source, 'custom')
    assert.equal(draft.promptStatus, 'draft')
    assert.equal(draft.status, 'fallback')
    assert.ok(draft.customPrompt.includes('豆豆'), '系统生成提示词包含角色名')
    assert.equal(draft.stageStatus, 'candidate', '自定义角色先进候选区')
    // 未确认:不得有任何生成任务
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ?').get(userId).n, 0)

    const noKey = await post(base, `/api/v1/characters/${draft.id}/confirm-generation`, cookie, {})
    assert.equal(noKey.status, 400, '缺少幂等键 400')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ?').get(userId).n, 0)

    const confirmed = await post(base, `/api/v1/characters/${draft.id}/confirm-generation`, cookie,
      { prompt: '生成原创吉他陪练角色“豆豆”。小柴犬，橙色背带裤，坐在窗边弹木吉他。' }, 'confirm-1')
    assert.equal(confirmed.status, 200)
    const confirmedBody = await confirmed.json()
    assert.equal(confirmedBody.character.promptStatus, 'queued')
    assert.equal(confirmedBody.character.status, 'generating')
    assert.equal(confirmedBody.character.customPrompt, '生成原创吉他陪练角色“豆豆”。小柴犬，橙色背带裤，坐在窗边弹木吉他。')
    const tasks = db.prepare('SELECT * FROM generated_assets WHERE user_id = ?').all(userId)
    assert.equal(tasks.length, 1, '确认后才入队')
    assert.equal(tasks[0].kind, 'character-base')
    assert.equal(tasks[0].status, 'queued')
    assert.equal(tasks[0].character_id, draft.id, '基础图任务必须绑定自定义角色')

    const again = await post(base, `/api/v1/characters/${draft.id}/confirm-generation`, cookie, {}, 'confirm-2')
    assert.equal(again.status, 409, '重复确认必须 409')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ?').get(userId).n, 1)
  } finally {
    server.close()
  }
})

test('当前主角不可删须先切换;默认角色不可删', async () => {
  const { server, base } = await startServer()
  try {
    const { cookie, userId } = await register(base, 'xueyuan3')
    const { roster } = await (await get(base, '/api/v1/characters', cookie)).json()
    const pangdaId = roster.activeProtagonistId
    assert.equal(pangdaId, defaultCharacterId(userId, 'pangda'))

    const deleteProtagonist = await del(base, `/api/v1/characters/${encodeURIComponent(pangdaId)}`, cookie, 'del-p')
    assert.equal(deleteProtagonist.status, 409, '当前主角不能直接删除')

    const momoId = defaultCharacterId(userId, 'momo')
    const deleteDefault = await del(base, `/api/v1/characters/${encodeURIComponent(momoId)}`, cookie, 'del-d')
    assert.equal(deleteDefault.status, 409, '默认角色固定存在不可删')
  } finally {
    server.close()
  }
})

test('配角/候选升主角:旧主角回候选不消失,换主角写快照且历史保留', async () => {
  const { server, base, db } = await startServer()
  try {
    const { cookie, userId } = await register(base, 'xueyuan4')
    const pangdaId = defaultCharacterId(userId, 'pangda')
    const momoId = defaultCharacterId(userId, 'momo')

    const promoted = await post(base, `/api/v1/characters/${encodeURIComponent(momoId)}/set-protagonist`, cookie, {}, 'sp-1')
    assert.equal(promoted.status, 200)
    const promotedBody = await promoted.json()
    assert.equal(promotedBody.character.stageStatus, 'protagonist')
    assert.equal(promotedBody.roster.activeProtagonistId, momoId)
    assert.ok(promotedBody.roster.candidateCharacterIds.includes(pangdaId), '旧主角胖哒回候选区不消失')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'avatar-reaction'").get(userId).n, 0,
      '默认角色没有 approved 衍生图时使用自己的静态图动效，不创建无锚点任务')

    // 快照:换主角写入新主角快照
    let snapshots = db.prepare('SELECT * FROM character_snapshots WHERE user_id = ? ORDER BY created_at').all(userId)
    assert.equal(snapshots.length, 1)
    assert.equal(snapshots[0].character_id, momoId)
    assert.equal(snapshots[0].role, 'protagonist')
    assert.equal(snapshots[0].character_version, 'v1')

    // 幂等:同 key 重放返回首次结果,不重复写快照
    const replay = await post(base, `/api/v1/characters/${encodeURIComponent(momoId)}/set-protagonist`, cookie, {}, 'sp-1')
    assert.equal(replay.status, 200)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM character_snapshots WHERE user_id = ?').get(userId).n, 1)

    // 再换回胖哒:新写一条快照,旧快照保留(历史内容不重渲染)
    const back = await post(base, `/api/v1/characters/${encodeURIComponent(pangdaId)}/set-protagonist`, cookie, {}, 'sp-2')
    assert.equal(back.status, 200)
    snapshots = db.prepare('SELECT * FROM character_snapshots WHERE user_id = ? ORDER BY created_at').all(userId)
    assert.equal(snapshots.length, 2)
    assert.equal(snapshots[1].character_id, pangdaId)
  } finally {
    server.close()
  }
})

test('角色库无限保存:第 7/20 个自定义角色仍可创建;显式上限策略仍 409', async () => {
  const { server, base, db } = await startServer()
  try {
    const { cookie, userId } = await register(base, 'xueyuan5')
    for (let index = 1; index <= 20; index += 1) {
      const res = await post(base, '/api/v1/characters/draft', cookie, sampleDraft(`伙伴${index}`), `draft-many-${index}`)
      assert.equal(res.status, 201, `第 ${index} 个自定义角色应创建成功(无限保存)`)
    }
    const { characters, roster } = await (await get(base, '/api/v1/characters', cookie)).json()
    assert.equal(characters.filter((c) => c.source === 'custom').length, 20, '第 7/20 个角色都可创建')
    assert.equal(roster.customCharacterIds.length, 20)
    assert.equal(roster.maxCustomCharacters, null, '默认不设自定义数量上限')
    assert.equal(roster.maxActiveCharacters, 6, '舞台仍固定 6 位出场角色')
    assert.equal(characters.filter((c) => c.source === 'default').length, 6, '默认角色库不受自定义影响')

    // 显式上限策略:资源/权限策略把上限设为 2 时,超出仍诚实 409
    db.prepare('UPDATE character_rosters SET max_custom_characters = 2 WHERE user_id = ?').run(userId)
    const capped = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('伙伴21'), 'draft-capped-21')
    assert.equal(capped.status, 409, '显式上限策略生效时超限必须 409')
    const cappedBody = await capped.json()
    assert.match(cappedBody.error, /最多可以创建 2 个自定义角色/)
    db.prepare('UPDATE character_rosters SET max_custom_characters = NULL WHERE user_id = ?').run(userId)
    const uncapped = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('伙伴21'), 'draft-uncapped-21')
    assert.equal(uncapped.status, 201, '策略解除后恢复无限保存')
  } finally {
    server.close()
  }
})

test('角色库游标分页:limit/cursor 稳定遍历不漏不重,总数与全量一致', async () => {
  const { server, base } = await startServer()
  try {
    const { cookie } = await register(base, 'fenyeman')
    for (let index = 1; index <= 9; index += 1) {
      const res = await post(base, '/api/v1/characters/draft', cookie, sampleDraft(`分页伙伴${index}`), `draft-page-${index}`)
      assert.equal(res.status, 201)
    }
    // 全量基线:7 默认(含水晶王子) + 9 自定义 = 16
    const full = await (await get(base, '/api/v1/characters', cookie)).json()
    assert.equal(full.characters.length, 15)
    assert.equal(full.nextCursor, undefined, '不带 limit 时保持原契约(无分页字段)')
    assert.equal(full.total, undefined)

    const collected = []
    let cursor = null
    let pages = 0
    do {
      const query = cursor ? `limit=4&cursor=${encodeURIComponent(cursor)}` : 'limit=4'
      const res = await get(base, `/api/v1/characters?${query}`, cookie)
      assert.equal(res.status, 200)
      const page = await res.json()
      assert.ok(page.characters.length <= 4)
      assert.equal(page.total, 15, '每页都报告角色总数')
      assert.ok(page.roster, '分页响应仍带花名册')
      collected.push(...page.characters.map((character) => character.id))
      cursor = page.nextCursor ?? null
      pages += 1
      assert.ok(pages <= 10, '分页必须在有限页内收敛')
    } while (cursor)
    assert.equal(pages, 4, '15 位角色按每页 4 位共 4 页')
    assert.equal(new Set(collected).size, 15, '游标遍历不重')
    assert.deepEqual(collected, full.characters.map((character) => character.id), '游标遍历顺序与全量一致,不漏')

    // 非法 cursor 诚实回退第一页,不报错不丢数据
    const invalid = await get(base, '/api/v1/characters?limit=4&cursor=%%%bad%%%', cookie)
    assert.equal(invalid.status, 200)
    const invalidPage = await invalid.json()
    assert.deepEqual(invalidPage.characters.map((character) => character.id), collected.slice(0, 4))
  } finally {
    server.close()
  }
})

test('自定义角色设为主角再删除:先切回默认主角,删除后默认角色候选区不消失、快照保留', async () => {
  const { server, base, db } = await startServer()
  try {
    const { cookie, userId } = await register(base, 'xueyuan6')
    const pangdaId = defaultCharacterId(userId, 'pangda')
    const created = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('滚滚'), 'draft-del-1')
    const customId = (await created.json()).character.id

    const promoted = await post(base, `/api/v1/characters/${encodeURIComponent(customId)}/set-protagonist`, cookie, {}, 'sp-custom')
    assert.equal(promoted.status, 200)
    assert.equal((await promoted.json()).roster.activeProtagonistId, customId)

    const deleteActive = await del(base, `/api/v1/characters/${encodeURIComponent(customId)}`, cookie, 'del-active')
    assert.equal(deleteActive.status, 409, '主角在任时不可删')

    const back = await post(base, `/api/v1/characters/${encodeURIComponent(pangdaId)}/set-protagonist`, cookie, {}, 'sp-back')
    assert.equal(back.status, 200)

    const deleted = await del(base, `/api/v1/characters/${encodeURIComponent(customId)}`, cookie, 'del-1')
    assert.equal(deleted.status, 200)
    const { characters, roster } = await (await get(base, '/api/v1/characters', cookie)).json()
    assert.equal(characters.length, 6, '自定义删除后默认角色都在')
    assert.equal(roster.customCharacterIds.length, 0)
    assert.equal(roster.activeProtagonistId, pangdaId)
    assert.equal(roster.candidateCharacterIds.length, 5, '默认角色回候选区不消失')
    assert.ok(!characters.some((c) => c.id === customId))
    // 历史快照不随删除消失
    const snapshots = db.prepare('SELECT * FROM character_snapshots WHERE user_id = ?').all(userId)
    assert.ok(snapshots.some((s) => s.character_id === customId), '已删自定义角色的历史快照必须保留')
  } finally {
    server.close()
  }
})

test('设为配角与移出舞台:舞台最多 6 个出场角色', async () => {
  const { server, base } = await startServer()
  try {
    const { cookie, userId } = await register(base, 'xueyuan7')
    const companionIds = ['momo', 'lili', 'aju', 'ameng', 'qiqi'].map((t) => defaultCharacterId(userId, t))
    for (const [index, id] of companionIds.entries()) {
      const res = await post(base, `/api/v1/characters/${encodeURIComponent(id)}/set-companion`, cookie, {}, `sc-${index}`)
      assert.equal(res.status, 200)
      assert.equal((await res.json()).character.stageStatus, 'companion')
    }
    // 舞台已满(1 主角 + 5 配角):再来一个自定义角色上台必须 409
    const created = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('小七'), 'draft-full')
    const customId = (await created.json()).character.id
    const full = await post(base, `/api/v1/characters/${encodeURIComponent(customId)}/set-companion`, cookie, {}, 'sc-full')
    assert.equal(full.status, 409)

    // 移出舞台:配角回候选区
    const offstage = await post(base, `/api/v1/characters/${encodeURIComponent(companionIds[0])}/set-companion`, cookie, { active: false }, 'sc-off')
    assert.equal(offstage.status, 200)
    const offstageBody = await offstage.json()
    assert.equal(offstageBody.character.stageStatus, 'candidate')
    assert.ok(offstageBody.roster.candidateCharacterIds.includes(companionIds[0]))

    // 现在舞台有空位,自定义角色可以上台
    const onstage = await post(base, `/api/v1/characters/${encodeURIComponent(customId)}/set-companion`, cookie, {}, 'sc-on')
    assert.equal(onstage.status, 200)
    assert.equal((await onstage.json()).character.stageStatus, 'companion')

    // 主角不能作为配角调整
    const { roster } = await (await get(base, '/api/v1/characters', cookie)).json()
    const asCompanion = await post(base, `/api/v1/characters/${encodeURIComponent(roster.activeProtagonistId)}/set-companion`, cookie, {}, 'sc-p')
    assert.equal(asCompanion.status, 409)
  } finally {
    server.close()
  }
})

test('重新生成:未确认提示词 409;确认后版本递增并重新入队,旧素材行保留', async () => {
  const { server, base, db } = await startServer()
  try {
    const { cookie, userId } = await register(base, 'xueyuan8')
    const created = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('芽芽'), 'draft-rg')
    const customId = (await created.json()).character.id

    const early = await post(base, `/api/v1/characters/${encodeURIComponent(customId)}/regenerate`, cookie, {}, 'rg-0')
    assert.equal(early.status, 409, '草稿未确认提示词不得生成')

    await post(base, `/api/v1/characters/${encodeURIComponent(customId)}/confirm-generation`, cookie, {}, 'rg-confirm')
    const regenerated = await post(base, `/api/v1/characters/${encodeURIComponent(customId)}/regenerate`, cookie, {}, 'rg-1')
    assert.equal(regenerated.status, 200)
    const body = await regenerated.json()
    assert.equal(body.character.assetVersion, 'v2')
    assert.equal(body.character.status, 'generating')
    const tasks = db.prepare("SELECT * FROM generated_assets WHERE user_id = ? AND kind = 'character-base' ORDER BY created_at").all(userId)
    assert.equal(tasks.length, 2, '旧版本素材任务保留,新版本另起一行')
    assert.equal(tasks[0].generation_version, 'v1')
    assert.equal(tasks[1].generation_version, 'v2')

    // 默认角色(提示词已确认)也可以重新生成
    const pangdaId = defaultCharacterId(userId, 'pangda')
    const regenDefault = await post(base, `/api/v1/characters/${encodeURIComponent(pangdaId)}/regenerate`, cookie, {}, 'rg-d')
    assert.equal(regenDefault.status, 200)
    assert.equal((await regenDefault.json()).character.assetVersion, 'v2')
  } finally {
    server.close()
  }
})

test('权限:学员互相隔离;老师只读所带学员;老师/管理员不可改;admin 可读', async () => {
  const { server, base } = await startServer({ seed: true })
  try {
    const a = await register(base, 'zhangsan2')
    const b = await register(base, 'lisi2')
    await post(base, '/api/v1/characters/draft', a.cookie, sampleDraft('小A'), 'draft-a')

    // 学员 B 看 A 的角色库:404(不暴露存在性);改自己的可以,改不了别人的(接口只面向本人)
    const bViewA = await get(base, `/api/v1/characters?userId=${a.userId}`, b.cookie)
    assert.equal(bViewA.status, 404)

    // 老师:与 test 有有效师生关系 → 只读;与学员 A 无关系 → 404
    const teacher = await login(base, 'laoshi', 'laoshi')
    const testUser = await login(base, 'test', 'test')
    const teacherViewTest = await get(base, `/api/v1/characters?userId=${testUser.userId}`, teacher.cookie)
    assert.equal(teacherViewTest.status, 200)
    const testLibrary = await teacherViewTest.json()
    assert.equal(testLibrary.characters.length, 6)
    const teacherViewA = await get(base, `/api/v1/characters?userId=${a.userId}`, teacher.cookie)
    assert.equal(teacherViewA.status, 404)

    // 老师/管理员角色不能只读原则下做写操作:老师自己不是学员,写操作 403
    const teacherWrite = await post(base, '/api/v1/characters/draft', teacher.cookie, sampleDraft('老师'), 'draft-t')
    assert.equal(teacherWrite.status, 403)

    // admin(ken 兼有 learner/admin)可读所管学员;ken 自身走 legacy 花名册(见 ken 用例)
    const admin = await login(base, 'ken', '123456')
    const adminViewTest = await get(base, `/api/v1/characters?userId=${testUser.userId}`, admin.cookie)
    assert.equal(adminViewTest.status, 200)
    assert.equal((await adminViewTest.json()).roster.activeProtagonistId, defaultCharacterId(testUser.userId, 'pangda'))
  } finally {
    server.close()
  }
})

/* ── 素材审批状态机(计划A §6 / 计划B §11)与统一展示数据(GET /presentation) ── */

test('生成成功只写 pending 不生效;approve 后 pending → approved,展示数据只出 approved 图', async () => {
  await withKey(FAKE_KEY, async () => {
    const { server, base, db } = await startServer()
    const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-char-media-'))
    try {
      const { cookie, userId } = await register(base, 'shenpi1')
      const created = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('皮皮'), 'ap-draft')
      const characterId = (await created.json()).character.id
      await post(base, `/api/v1/characters/${characterId}/confirm-generation`, cookie, {}, 'ap-confirm')

      // 消费生成队列:成功后角色行只写 pending_*,approved 仍为空(不直接生效)
      const out = await processGenerationQueue(db, { fetchImpl: successFetch, mediaDir, now: nowIso() })
      assert.equal(out.results[0].status, 'succeeded')
      let row = db.prepare('SELECT * FROM user_characters WHERE id = ?').get(characterId)
      assert.ok(row.pending_asset_id, '生成成功必须写入 pending_asset_id')
      assert.equal(row.pending_version, 'v1')
      assert.equal(row.approved_asset_id, null, '未经用户确认不得写入 approved')
      assert.equal(row.pending_asset_id, row.idle_asset_id)

      // 展示口径:未确认前 approvedAsset 为空,pendingAsset 带生成图
      const beforeApprove = await (await get(base, '/api/v1/characters', cookie)).json()
      const pendingView = beforeApprove.characters.find((c) => c.id === characterId)
      assert.equal(pendingView.approvedAsset, undefined)
      assert.ok(pendingView.pendingAsset?.assetPath, 'pending 素材路径对管理端可见')

      // approve:pending → approved,pending 清空,状态落 ready
      const approved = await post(base, `/api/v1/characters/${characterId}/approve-asset`, cookie, {}, 'ap-1')
      assert.equal(approved.status, 200)
      const approvedBody = await approved.json()
      assert.equal(approvedBody.character.status, 'ready')
      assert.equal(approvedBody.character.approvedVersion, 'v1')
      assert.ok(approvedBody.character.approvedAsset?.assetPath)
      assert.equal(approvedBody.character.pendingAssetId, undefined)
      row = db.prepare('SELECT * FROM user_characters WHERE id = ?').get(characterId)
      assert.ok(row.approved_asset_id)
      assert.equal(row.pending_asset_id, null)

      // 当前仍在候选区，审批基础图不提前消费 12 张动作图；设为主角时才幂等补齐。
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'avatar-reaction'").get(userId).n, 0)

      // 重复 approve:无 pending 必须 409(不伪造「已确认」)
      const again = await post(base, `/api/v1/characters/${characterId}/approve-asset`, cookie, {}, 'ap-2')
      assert.equal(again.status, 409)

      // 统一展示数据:该角色当主角后 approvedAsset 出现在 /presentation
      await post(base, `/api/v1/characters/${characterId}/set-protagonist`, cookie, {}, 'ap-sp')
      const reactions = db.prepare("SELECT * FROM generated_assets WHERE user_id = ? AND kind = 'avatar-reaction' ORDER BY variant").all(userId)
      assert.equal(reactions.length, 12)
      assert.ok(reactions.every((task) => task.character_id === characterId), '动作图必须全部归属当前角色')
      assert.equal(new Set(reactions.map((task) => task.id)).size, 12)
      const skins = db.prepare("SELECT * FROM generated_assets WHERE user_id = ? AND kind = 'skin' ORDER BY variant").all(userId)
      assert.equal(skins.length, 11, '自定义主角获批上台后预备全部 11 套皮肤母版')
      assert.ok(skins.every((task) => task.character_id === characterId && task.generation_version === 'v1' && task.variant.endsWith(':master')))
      // 已经是主角时重复调用仍只保留同一动作包。
      await post(base, `/api/v1/characters/${characterId}/set-protagonist`, cookie, {}, 'ap-sp-again')
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'avatar-reaction'").get(userId).n, 12)
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'skin'").get(userId).n, 11)
      const presentation = await (await get(base, '/api/v1/presentation', cookie)).json()
      assert.equal(presentation.activeProtagonist.id, characterId)
      assert.ok(presentation.approvedAsset, '主角已确认素材必须出现在展示数据里')
      assert.equal(presentation.approvedAsset.characterId, characterId)
      assert.equal(presentation.approvedAsset.version, 'v1')
      assert.ok(presentation.approvedAsset.assetUrl.startsWith('/media/'))
      assert.equal(presentation.approvedAsset.assetUrl, `/media/${presentation.approvedAsset.assetPath}`)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM user_characters WHERE user_id = ?').get(userId).n, 7)
    } finally {
      server.close()
    }
  })
})

test('已批准自定义配角加入舞台后也会入队完整十二节点动作包', async () => {
  await withKey(FAKE_KEY, async () => {
    const { server, base, db } = await startServer()
    const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-companion-reactions-'))
    try {
      const { cookie, userId } = await register(base, 'companion-reactions')
      const created = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('伙伴果果'), 'companion-draft')
      const characterId = (await created.json()).character.id
      assert.equal((await post(base, `/api/v1/characters/${characterId}/confirm-generation`, cookie, {}, 'companion-confirm')).status, 200)
      const generated = await processGenerationQueue(db, { fetchImpl: successFetch, mediaDir, now: nowIso() })
      assert.equal(generated.results[0].status, 'succeeded')
      assert.equal((await post(base, `/api/v1/characters/${characterId}/approve-asset`, cookie, {}, 'companion-approve')).status, 200)
      assert.equal((await post(base, `/api/v1/characters/${characterId}/set-companion`, cookie, {}, 'companion-place')).status, 200)
      const reactions = db.prepare("SELECT * FROM generated_assets WHERE user_id = ? AND kind = 'avatar-reaction'").all(userId)
      assert.equal(reactions.length, 12)
      assert.ok(reactions.every((task) => task.character_id === characterId))
    } finally {
      server.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  })
})

test('当前自定义主角审批成功后，动作图额度不足不得让审批失败', async () => {
  await withKey(FAKE_KEY, async () => {
    const { server, base, db } = await startServer()
    const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-char-best-effort-'))
    try {
      const { cookie, userId } = await register(base, 'reaction-approve-best-effort')
      const created = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('果果'), 'best-ap-draft')
      const characterId = (await created.json()).character.id
      const promoted = await post(base, `/api/v1/characters/${characterId}/set-protagonist`, cookie, {}, 'best-ap-promote')
      assert.equal(promoted.status, 200)
      const confirmed = await post(base, `/api/v1/characters/${characterId}/confirm-generation`, cookie, {}, 'best-ap-confirm')
      assert.equal(confirmed.status, 200)
      await processGenerationQueue(db, { fetchImpl: successFetch, mediaDir, now: nowIso() })
      db.prepare("UPDATE user_characters SET reaction_asset_ids_json = '[\"previous-reaction\"]' WHERE id = ?").run(characterId)
      updateGenerationLimits(db, { dailyMaxTasks: 1 }, 'admin-test')

      const approved = await post(base, `/api/v1/characters/${characterId}/approve-asset`, cookie, {}, 'best-ap-approve')
      assert.equal(approved.status, 200, '动作图只是衍生素材，额度不足不能回滚主角审批')
      const body = await approved.json()
      assert.equal(body.character.status, 'ready')
      assert.ok(body.character.approvedAsset?.assetPath)
      const row = db.prepare('SELECT * FROM user_characters WHERE id = ?').get(characterId)
      assert.ok(row.approved_asset_id)
      assert.equal(row.pending_asset_id, null)
      assert.equal(row.reaction_asset_ids_json, '["previous-reaction"]', '全部入队失败时保留旧动作索引')
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'avatar-reaction'").get(userId).n, 0)
    } finally {
      server.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  })
})

test('自定义主角审批时皮肤额度不足，不留下半套皮肤任务', async () => {
  await withKey(FAKE_KEY, async () => {
    const { server, base, db } = await startServer()
    const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-skin-suite-quota-'))
    try {
      const { cookie, userId } = await register(base, 'skin-suite-quota')
      const created = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('星星'), 'skin-suite-draft')
      const characterId = (await created.json()).character.id
      assert.equal((await post(base, `/api/v1/characters/${characterId}/set-protagonist`, cookie, {}, 'skin-suite-promote')).status, 200)
      assert.equal((await post(base, `/api/v1/characters/${characterId}/confirm-generation`, cookie, {}, 'skin-suite-confirm')).status, 200)
      await processGenerationQueue(db, { fetchImpl: successFetch, mediaDir, now: nowIso() })

      // 1 张身份锚点 + 12 张动作图后只剩 2 个任务位，不能插入半套 11 张皮肤母版。
      updateGenerationLimits(db, { dailyMaxTasks: 15 }, 'admin-test')
      const approved = await post(base, `/api/v1/characters/${characterId}/approve-asset`, cookie, {}, 'skin-suite-approve')
      assert.equal(approved.status, 200, '皮肤预排队失败不得回滚审批')
      assert.equal(db.prepare('SELECT active_protagonist_id FROM character_rosters WHERE user_id = ?').get(userId).active_protagonist_id, characterId)
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'avatar-reaction'").get(userId).n, 12)
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'skin'").get(userId).n, 0)

      const character = db.prepare('SELECT * FROM user_characters WHERE id = ?').get(characterId)
      assert.deepEqual(ensureCustomSkinSuite(db, userId, character, nowIso()), {
        queued: [], present: 0, total: 11, blockedCode: 'QUOTA_EXCEEDED',
      })
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'skin'").get(userId).n, 0)
    } finally {
      server.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  })
})

test('没有静态皮肤套组的默认与 legacy 主角排队完整 11 套，身份版本隔离且拒绝未批准自定义', async () => {
  const { server, base, db } = await startServer({ seed: true })
  try {
    const { cookie, userId } = await register(base, 'builtin-skin-suite')
    const momoId = defaultCharacterId(userId, 'momo')
    assert.equal((await post(base, `/api/v1/characters/${momoId}/set-protagonist`, cookie, {}, 'momo-skin-promote')).status, 200)
    let rows = db.prepare("SELECT * FROM generated_assets WHERE user_id = ? AND kind = 'skin'").all(userId)
    assert.equal(rows.length, 11)
    assert.ok(rows.every((row) => row.character_id === momoId && row.generation_version === 'v1' && row.variant.endsWith(':master')))
    const momo = db.prepare('SELECT * FROM user_characters WHERE id = ?').get(momoId)
    assert.equal(ensureCustomSkinSuite(db, userId, momo).queued.length, 0, '重复访问主角不重复排队')

    const liliId = defaultCharacterId(userId, 'lili')
    assert.equal((await post(base, `/api/v1/characters/${liliId}/set-protagonist`, cookie, {}, 'lili-skin-promote')).status, 200)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE character_id = ? AND kind = 'skin'").get(liliId).n, 11)
    assert.equal(ensureCustomSkinSuite(db, userId, momo).total, 0, '不为已退场角色追加任务')
    db.prepare("UPDATE user_characters SET asset_version = 'v2' WHERE id = ?").run(liliId)
    assert.equal(ensureCustomSkinSuite(db, userId, db.prepare('SELECT * FROM user_characters WHERE id = ?').get(liliId)).queued.length, 11)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE character_id = ? AND kind = 'skin'").get(liliId).n, 22)

    const pending = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('待确认'), 'pending-skin-draft')
    const pendingId = (await pending.json()).character.id
    assert.equal((await post(base, `/api/v1/characters/${pendingId}/set-protagonist`, cookie, {}, 'pending-skin-promote')).status, 200)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE character_id = ? AND kind = 'skin'").get(pendingId).n, 0)

    const ken = await login(base, 'ken', '123456')
    const legacy = (await (await get(base, '/api/v1/characters', ken.cookie)).json()).characters
    const queen = legacy.find((row) => row.templateId === 'yiyi-queen')
    const cat = legacy.find((row) => row.templateId === 'rainbow-kitty')
    assert.equal(ensureCustomSkinSuite(db, ken.userId, db.prepare('SELECT * FROM user_characters WHERE id = ?').get(queen.id)).total, 0, '已发布女王套组无需重复供应商任务')
    assert.equal((await post(base, `/api/v1/characters/${cat.id}/set-protagonist`, ken.cookie, {}, 'cat-skin-promote')).status, 200)
    rows = db.prepare("SELECT * FROM generated_assets WHERE user_id = ? AND kind = 'skin'").all(ken.userId)
    assert.equal(rows.length, 11)
    assert.ok(rows.every((row) => row.character_id === cat.id))
  } finally {
    server.close()
  }
})

test('默认主角皮肤整套配额不足时不留下部分任务', async () => {
  const { server, base, db } = await startServer()
  try {
    const { cookie, userId } = await register(base, 'builtin-skin-quota')
    updateGenerationLimits(db, { dailyMaxTasks: 10 }, 'admin-test')
    const momoId = defaultCharacterId(userId, 'momo')
    assert.equal((await post(base, `/api/v1/characters/${momoId}/set-protagonist`, cookie, {}, 'momo-quota-promote')).status, 200)
    const momo = db.prepare('SELECT * FROM user_characters WHERE id = ?').get(momoId)
    assert.deepEqual(ensureCustomSkinSuite(db, userId, momo), { queued: [], present: 0, total: 11, blockedCode: 'QUOTA_EXCEEDED' })
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'skin'").get(userId).n, 0)
  } finally {
    server.close()
  }
})

test('切换到已批准自定义角色时，动作图入队失败不得回滚主角与快照', async () => {
  await withKey(FAKE_KEY, async () => {
    const { server, base, db } = await startServer()
    const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-char-best-effort-'))
    try {
      const { cookie, userId } = await register(base, 'reaction-switch-best-effort')
      const created = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('米粒'), 'best-sp-draft')
      const characterId = (await created.json()).character.id
      const confirmed = await post(base, `/api/v1/characters/${characterId}/confirm-generation`, cookie, {}, 'best-sp-confirm')
      assert.equal(confirmed.status, 200)
      await processGenerationQueue(db, { fetchImpl: successFetch, mediaDir, now: nowIso() })
      const approved = await post(base, `/api/v1/characters/${characterId}/approve-asset`, cookie, {}, 'best-sp-approve')
      assert.equal(approved.status, 200)
      updateGenerationLimits(db, { dailyMaxTasks: 1 }, 'admin-test')

      const promoted = await post(base, `/api/v1/characters/${characterId}/set-protagonist`, cookie, {}, 'best-sp-promote')
      assert.equal(promoted.status, 200, '主角切换是主操作，不能被动作图队列失败拖垮')
      const body = await promoted.json()
      assert.equal(body.roster.activeProtagonistId, characterId)
      assert.equal(db.prepare('SELECT active_protagonist_id FROM character_rosters WHERE user_id = ?').get(userId).active_protagonist_id, characterId)
      assert.equal(db.prepare('SELECT COUNT(*) AS n FROM character_snapshots WHERE user_id = ? AND character_id = ?').get(userId, characterId).n, 1)
      assert.equal(db.prepare("SELECT COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND kind = 'avatar-reaction'").get(userId).n, 0)
    } finally {
      server.close()
      fs.rmSync(mediaDir, { recursive: true, force: true })
    }
  })
})

test('reject 仅清 pending 保留旧 approved;重新生成入队清空旧 pending', async () => {
  await withKey(FAKE_KEY, async () => {
    const { server, base, db } = await startServer()
    const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-char-media-'))
    try {
      const { cookie } = await register(base, 'shenpi2')
      const created = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('团团'), 'rj-draft')
      const characterId = (await created.json()).character.id
      await post(base, `/api/v1/characters/${characterId}/confirm-generation`, cookie, {}, 'rj-confirm')
      await processGenerationQueue(db, { fetchImpl: successFetch, mediaDir, now: nowIso() })
      await post(base, `/api/v1/characters/${characterId}/approve-asset`, cookie, {}, 'rj-ap')

      // 重新生成入队:旧 approved 保留,旧 pending(若有)清空,asset_version 递增
      const regenerated = await post(base, `/api/v1/characters/${characterId}/regenerate`, cookie, {}, 'rj-rg')
      assert.equal(regenerated.status, 200)
      let row = db.prepare('SELECT * FROM user_characters WHERE id = ?').get(characterId)
      assert.equal(row.asset_version, 'v2')
      assert.ok(row.approved_asset_id, '重新生成不清旧 approved')
      assert.equal(row.pending_asset_id, null)

      // v2 生成成功 → 新 pending;reject → 仅清 pending,approved(v1)保留继续展示
      await processGenerationQueue(db, { fetchImpl: successFetch, mediaDir, now: nowIso() })
      row = db.prepare('SELECT * FROM user_characters WHERE id = ?').get(characterId)
      assert.equal(row.pending_version, 'v2')
      const approvedAssetId = row.approved_asset_id
      const rejected = await post(base, `/api/v1/characters/${characterId}/reject-asset`, cookie, {}, 'rj-1')
      assert.equal(rejected.status, 200)
      const rejectedBody = await rejected.json()
      assert.equal(rejectedBody.character.status, 'ready', '有 approved 时 reject 后仍是 ready')
      assert.equal(rejectedBody.character.pendingAssetId, undefined)
      assert.ok(rejectedBody.character.approvedAsset?.assetPath, '旧 approved 保留可展示')
      row = db.prepare('SELECT * FROM user_characters WHERE id = ?').get(characterId)
      assert.equal(row.approved_asset_id, approvedAssetId, 'reject 绝不动 approved')
      assert.equal(row.pending_asset_id, null)

      // 无 pending 时 reject 409
      const again = await post(base, `/api/v1/characters/${characterId}/reject-asset`, cookie, {}, 'rj-2')
      assert.equal(again.status, 409)
    } finally {
      server.close()
    }
  })
})

test('approve/reject 权限:本人可决;有权教师可代决;其他学员与无关系教师一律 404', async () => {
  await withKey(FAKE_KEY, async () => {
    const { server, base, db } = await startServer({ seed: true })
    const mediaDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-char-media-'))
    try {
      const student = await register(base, 'shenpi3')
      const stranger = await register(base, 'shenpi4')
      const created = await post(base, '/api/v1/characters/draft', student.cookie, sampleDraft('球球'), 'pm-draft')
      const characterId = (await created.json()).character.id
      await post(base, `/api/v1/characters/${characterId}/confirm-generation`, student.cookie, {}, 'pm-confirm')
      await processGenerationQueue(db, { fetchImpl: successFetch, mediaDir, now: nowIso() })

      // 其他学员:404(不暴露存在性)
      const strangerApprove = await post(base, `/api/v1/characters/${characterId}/approve-asset`, stranger.cookie, {}, 'pm-s')
      assert.equal(strangerApprove.status, 404)

      // 无师生关系教师:404;test 学员的老师 laoshi 与该新生无关系
      const teacher = await login(base, 'laoshi', 'laoshi')
      const teacherApprove = await post(base, `/api/v1/characters/${characterId}/approve-asset`, teacher.cookie, {}, 'pm-t0')
      assert.equal(teacherApprove.status, 404)

      // 有权教师(与 test 学员有 active 师生关系)可代决 test 的角色
      const testUser = await login(base, 'test', 'test')
      const pangdaId = defaultCharacterId(testUser.userId, 'pangda')
      db.prepare("UPDATE user_characters SET pending_asset_id = 'fake-task', pending_version = 'v9' WHERE id = ?").run(pangdaId)
      const teacherApproveTest = await post(base, `/api/v1/characters/${encodeURIComponent(pangdaId)}/approve-asset`, teacher.cookie, {}, 'pm-t1')
      assert.equal(teacherApproveTest.status, 200)
      const pangda = db.prepare('SELECT * FROM user_characters WHERE id = ?').get(pangdaId)
      assert.equal(pangda.approved_asset_id, 'fake-task')
      assert.equal(pangda.pending_asset_id, null)

      // admin(ken 兼有 admin/learner)可代决学员角色
      const admin = await login(base, 'ken', '123456')
      const studentApprove = await post(base, `/api/v1/characters/${characterId}/approve-asset`, admin.cookie, {}, 'pm-a1')
      assert.equal(studentApprove.status, 200)

      // 本人 reject(先造一个 pending)
      db.prepare("UPDATE user_characters SET pending_asset_id = 'fake-task-2', pending_version = 'v3' WHERE id = ?").run(characterId)
      const ownReject = await post(base, `/api/v1/characters/${characterId}/reject-asset`, student.cookie, {}, 'pm-o1')
      assert.equal(ownReject.status, 200)
      const row = db.prepare('SELECT * FROM user_characters WHERE id = ?').get(characterId)
      assert.equal(row.pending_asset_id, null)
      assert.ok(row.approved_asset_id, 'reject 保留 approved')
    } finally {
      server.close()
    }
  })
})

test('GET /presentation:花名册序主角/配角/候选 + selectedScene + approvedAsset;ken 出 legacy 花名册', async () => {
  const { server, base, db } = await startServer({ seed: true })
  try {
    const { cookie, userId } = await register(base, 'zhanshi1')
    // 世界档案 → selectedScene 派生
    db.prepare('INSERT INTO world_profiles(id, user_id, world_id, generation_version, identity_seed, profile_json, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run('wp-1', userId, 'world-1', 'gen-1', 'seed-1',
        JSON.stringify({ world: { theme: '星光森林', style: 'storybook', primaryColor: '#FFD166', secondaryColor: '#5D8A4F' } }),
        'ready', nowIso(), nowIso())
    const res = await get(base, '/api/v1/presentation', cookie)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.activeProtagonist.id, defaultCharacterId(userId, 'pangda'))
    assert.equal(body.activeProtagonist.stageStatus, 'protagonist')
    assert.equal(body.activeCompanions.length, 0)
    assert.equal(body.candidateCharacters.length, 5)
    assert.equal(body.roster.activeProtagonistId, body.activeProtagonist.id)
    assert.deepEqual(
      { theme: body.selectedScene.theme, style: body.selectedScene.style, primary: body.selectedScene.primaryColor },
      { theme: '星光森林', style: 'storybook', primary: '#FFD166' },
    )
    assert.equal(body.approvedAsset, null, '未确认的素材绝不出现在展示数据里')

    // ken:legacy 花名册(女王主角 + 四伙伴 + 五默认候选);无 approved 素材,展示图由前端按名取内置位图
    const ken = await login(base, 'ken', '123456')
    const kenRes = await get(base, '/api/v1/presentation', ken.cookie)
    assert.equal(kenRes.status, 200)
    const kenBody = await kenRes.json()
    assert.equal(kenBody.roster.activeProtagonistId, `${ken.userId}|legacy|yiyi-queen`)
    assert.equal(kenBody.activeProtagonist.name, '一一女王')
    assert.equal(kenBody.activeProtagonist.source, 'legacy')
    assert.deepEqual(
      kenBody.activeCompanions.map((character) => character.name),
      ['彩虹小猫', '幻影小猫', '小云云', '乱糟糟'],
    )
    assert.equal(kenBody.candidateCharacters.length, 6)
    assert.equal(kenBody.approvedAsset, null)
  } finally {
    server.close()
  }
})

/* ── P0 审查修复:PATCH /characters/:id 自定义角色资料编辑(原型 30) ── */

function patch(base, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json', cookie, ...(key ? { 'idempotency-key': key } : {}) },
    body: JSON.stringify(body ?? {}),
  })
}

test('角色资料编辑(PATCH):custom 可改名字/性格/服装/配色/喜欢元素,未传字段保持原值', async () => {
  const { server, base } = await startServer()
  try {
    const { cookie } = await register(base, 'bianji1')
    const created = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('豆豆'), 'draft-e1')
    assert.equal(created.status, 201)
    const draft = (await created.json()).character

    const res = await patch(base, `/api/v1/characters/${draft.id}`, cookie, {
      name: '糖豆',
      personality: '热血小教练',
      clothing: '蓝色棒球夹克',
      colorPalette: ['#5B67D8', '#F6C9D8'],
      favoriteElements: ['电吉他', '舞台灯'],
    }, 'patch-e1')
    assert.equal(res.status, 200)
    const updated = (await res.json()).character
    assert.equal(updated.name, '糖豆')
    assert.equal(updated.personality, '热血小教练')
    assert.equal(updated.clothing, '蓝色棒球夹克')
    assert.deepEqual(updated.colorPalette, ['#5B67D8', '#F6C9D8'])
    assert.deepEqual(updated.favoriteElements, ['电吉他', '舞台灯'])
    assert.equal(updated.speciesOrType, '小柴犬', '类型不在可编辑范围,保持原值')
    assert.equal(updated.promptStatus, 'draft', '资料编辑不动提示词状态机')
    assert.equal(updated.status, 'fallback', '资料编辑不动素材状态')

    // 部分字段:只改名,其它列保持上一版的值
    const only = await patch(base, `/api/v1/characters/${draft.id}`, cookie, { name: '豆豆本豆' }, 'patch-e2')
    assert.equal(only.status, 200)
    const onlyBody = (await only.json()).character
    assert.equal(onlyBody.name, '豆豆本豆')
    assert.equal(onlyBody.clothing, '蓝色棒球夹克')
    assert.deepEqual(onlyBody.colorPalette, ['#5B67D8', '#F6C9D8'])

    // GET 复读确认落库
    const list = await get(base, '/api/v1/characters', cookie)
    const persisted = (await list.json()).characters.find((c) => c.id === draft.id)
    assert.equal(persisted.name, '豆豆本豆')
    assert.equal(persisted.personality, '热血小教练')
  } finally {
    server.close()
  }
})

test('角色资料编辑(PATCH):default 与 legacy 固定角色 409 诚实文案,一行未动', async () => {
  const { server, base } = await startServer({ seed: true })
  try {
    const { cookie, userId } = await login(base, 'test', 'test')
    const pangda = await patch(base, `/api/v1/characters/${encodeURIComponent(defaultCharacterId(userId, 'pangda'))}`, cookie, { name: '胖胖' }, 'patch-d1')
    assert.equal(pangda.status, 409)
    assert.match((await pangda.json()).error, /固定角色不能编辑/)

    // ken 的 legacy 角色同样固定不可改(先 GET 触发懒种子)
    const ken = await login(base, 'ken', '123456')
    const seedList = await get(base, '/api/v1/characters', ken.cookie)
    assert.equal(seedList.status, 200)
    const queenId = `${ken.userId}|legacy|yiyi-queen`
    const queen = await patch(base, `/api/v1/characters/${encodeURIComponent(queenId)}`, ken.cookie, { name: '女王大人' }, 'patch-l1')
    assert.equal(queen.status, 409)
    assert.match((await queen.json()).error, /固定角色不能编辑/)
    const after = await get(base, '/api/v1/characters', ken.cookie)
    const { characters } = await after.json()
    assert.equal(characters.find((c) => c.id === queenId).name, '一一女王', 'ken 的女王一行未动')
  } finally {
    server.close()
  }
})

test('角色资料编辑(PATCH):校验 400;他人角色 404;未登录 401;老师 403', async () => {
  const { server, base } = await startServer({ seed: true })
  try {
    const { cookie } = await register(base, 'bianji2')
    const created = await post(base, '/api/v1/characters/draft', cookie, sampleDraft('皮皮'), 'draft-e3')
    assert.equal(created.status, 201)
    const draft = (await created.json()).character

    const emptyName = await patch(base, `/api/v1/characters/${draft.id}`, cookie, { name: '   ' }, 'patch-v1')
    assert.equal(emptyName.status, 400)
    const badColor = await patch(base, `/api/v1/characters/${draft.id}`, cookie, { colorPalette: ['red'] }, 'patch-v2')
    assert.equal(badColor.status, 400)
    const noFields = await patch(base, `/api/v1/characters/${draft.id}`, cookie, {}, 'patch-v3')
    assert.equal(noFields.status, 400)

    // 本人校验:另一个学员改不到(404 不暴露存在性)
    const outsider = await register(base, 'wairen1')
    const denied = await patch(base, `/api/v1/characters/${draft.id}`, outsider.cookie, { name: '偷改' }, 'patch-v4')
    assert.equal(denied.status, 404)
    // 未登录 401
    const anon = await patch(base, `/api/v1/characters/${draft.id}`, '', { name: '匿名' }, 'patch-v5')
    assert.equal(anon.status, 401)
    // 老师只读 403
    const teacher = await login(base, 'laoshi', 'laoshi')
    const teacherTry = await patch(base, `/api/v1/characters/${draft.id}`, teacher.cookie, { name: '老师改' }, 'patch-v6')
    assert.equal(teacherTry.status, 403)

    // 全部失败后原值不变
    const list = await get(base, '/api/v1/characters', cookie)
    const persisted = (await list.json()).characters.find((c) => c.id === draft.id)
    assert.equal(persisted.name, '皮皮')
  } finally {
    server.close()
  }
})
