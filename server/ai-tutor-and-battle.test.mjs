/**
 * v8 后端引擎单元与集成测试：
 * 1. 阿里云百炼多模型兼容(config-center + kimi.mjs: baseUrl 防重、Qwen json_object、Omni SSE 流式聚合)；
 * 2. 在线 AI 吉他咨询问答 + 老师端师生隔离与课后微处方(routes-ai-tutor.mjs)；
 * 3. 六大吉他阵营 × 技能赋能 × 简化版炉石卡牌对战引擎 + 积分/夺卡原子结算(spirit-battle.mjs)。
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { hashPassword } from './auth.mjs'
import { grantCard, listCollection } from './collection.mjs'
import { getConfigRevision, publishConfigChanges } from './config-center.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { callAiJson, kimiConfig } from './kimi.mjs'
import {
  GUITAR_FACTION_ORDER,
  TECHNIQUE_ORDER,
  computeHeroPowerBonus,
  computeSpiritCombatBuff,
  normalizeBattleManaCost,
  resolveSpiritGuitarFaction,
  resolveSpiritLinkedTechnique,
} from './spirit-battle.mjs'
import { getSpiritCatalog } from './spirit-catalog.mjs'
import {
  VIDEO_TOO_LARGE_FOR_AI_CODE,
  detectFfmpegBinary,
  prepareVideoForAiReview,
} from './video-compress.mjs'

const DUMMY_TOKEN = 'unit-test-dummy-token-123456'

function insertUser(db, { username, password = 'pass1234', displayName = username, roles = ['learner'] }) {
  const now = nowIso()
  const id = crypto.randomUUID()
  const mirror = roles.includes('admin') ? 'admin' : roles.includes('teacher') ? 'teacher' : 'student'
  db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, username, hashPassword(password), displayName, mirror, 'active', now, now)
  for (const role of roles) {
    db.prepare('INSERT OR IGNORE INTO user_roles(user_id, role) VALUES(?, ?)').run(id, role)
  }
  if (roles.includes('learner')) {
    db.prepare('INSERT OR IGNORE INTO learner_profiles(user_id, daily_goal_minutes, weekly_sessions, timezone, onboarding_completed_at, created_at, updated_at) VALUES(?, 30, 5, ?, ?, ?, ?)')
      .run(id, 'Asia/Shanghai', now, now, now)
  }
  return id
}

function bindTeacherStudent(db, teacherId, studentId) {
  db.prepare("INSERT OR REPLACE INTO teacher_students(teacher_id, student_id, status, assigned_at, revoked_at) VALUES(?, ?, 'active', ?, NULL)")
    .run(teacherId, studentId, nowIso())
}

function addPoints(db, userId, amount, ref = crypto.randomUUID()) {
  db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), userId, 'test-seed', amount, ref, nowIso())
}

function grantSpiritById(db, userId, spiritId, keySuffix = crypto.randomUUID()) {
  const catalog = getSpiritCatalog()
  const spirit = catalog.cards.find((c) => c.id === spiritId)
  assert.ok(spirit, `catalog card ${spiritId} should exist`)
  return grantCard(db, userId, {
    sourceId: `spirit:${spirit.id}`,
    type: 'character',
    sourceVersion: catalog.version,
    rarity: spirit.rarity,
    title: spirit.title,
    description: `${spirit.faction} · ${spirit.abilityText}`,
    imageAssetPath: spirit.artPath,
    duplicatePoints: 10,
  }, `seed-spirit:${userId}:${spiritId}:${keySuffix}`)
}

async function startServer(options = {}) {
  const db = options.db ?? openDatabase(':memory:')
  const server = http.createServer(createApp({ db, dbPath: ':memory:', ...options }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return {
    db,
    server,
    base: `http://127.0.0.1:${server.address().port}`,
    close: async () => {
      await new Promise((resolve) => server.close(resolve))
      db.close()
    },
  }
}

async function login(base, username, password = 'pass1234') {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  assert.equal(res.status, 200)
  return (res.headers.get('set-cookie') ?? '').split(';')[0]
}

function api(base, method, path, cookie, body) {
  return fetch(`${base}${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(cookie ? { cookie } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

/* ── 1. 百炼多模型与配置中心兼容测试 ── */

test('百炼多模型配置中心与 callAiJson: /v1 URL 防重、Qwen json_object 与 Omni SSE 流式解析', async () => {
  const db = openDatabase(':memory:')
  try {
    const rev0 = getConfigRevision(db)
    const published = publishConfigChanges(db, {
      expectedRevision: rev0,
      changes: {
        'kimi.baseUrl': 'https://llm-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1',
        'kimi.model': 'kimi-k3.1-pro-prime',
        'kimi.visionModel': 'qwen3.8-omni-flash',
        'ai.tutorModel': 'qwen3.8-flash',
        'ai.battleModel': 'qwen3.7-flash-2026-07-15',
      },
      actorId: null,
    }, {})
    assert.equal(published.applied.length, 5)

    const cfg = kimiConfig({ DASHSCOPE_API_KEY: DUMMY_TOKEN }, db)
    assert.equal(cfg.apiKey, DUMMY_TOKEN)
    assert.equal(cfg.baseUrl, 'https://llm-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1')
    assert.equal(cfg.model, 'kimi-k3.1-pro-prime')
    assert.equal(cfg.visionModel, 'qwen3.8-omni-flash')
    assert.equal(cfg.tutorModel, 'qwen3.8-flash')
    assert.equal(cfg.battleModel, 'qwen3.7-flash-2026-07-15')

    // 1) Qwen 非 Omni 模型：URL 不重复拼 /v1，使用 json_object 且 temperature=0.3
    let seenQwen = null
    const originalMessages = [{ role: 'user', content: 'C和弦怎么按' }]
    const qwenRes = await callAiJson({
      model: 'qwen3.8-flash',
      messages: originalMessages,
      schema: { type: 'object', properties: { answer: { type: 'string' } } },
      env: { DASHSCOPE_API_KEY: DUMMY_TOKEN },
      db,
      userId: 'u-bailian',
      fetchImpl: async (url, init) => {
        seenQwen = { url, body: JSON.parse(init.body) }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            model: 'qwen3.8-flash-2026',
            choices: [{ message: { content: '{"answer":"立起指尖紧贴品丝"}' } }],
            usage: { prompt_tokens: 50, completion_tokens: 20, total_tokens: 70 },
          }),
        }
      },
    })
    assert.equal(seenQwen.url, 'https://llm-test.cn-beijing.maas.aliyuncs.com/compatible-mode/v1/chat/completions')
    assert.deepEqual(seenQwen.body.response_format, { type: 'json_object' })
    assert.equal(seenQwen.body.temperature, 0.3)
    assert.equal(originalMessages[0].content, 'C和弦怎么按', '原 messages 数组不应被污染')
    assert.deepEqual(qwenRes.json, { answer: '立起指尖紧贴品丝' })

    // 2) Omni 模型：强制 stream:true + modalities:['text'] + stream_options，解析 SSE data: 流
    let seenOmni = null
    const sseChunks = [
      'data: {"model":"qwen3.8-omni-flash","choices":[{"delta":{"content":"{\\"ok\\":"}}]}',
      'data: {"model":"qwen3.8-omni-flash","choices":[{"delta":{"content":"true,\\"score\\":95}"},"finish_reason":"stop"}]}',
      'data: {"model":"qwen3.8-omni-flash","choices":[],"usage":{"prompt_tokens":80,"completion_tokens":30,"total_tokens":110}}',
      'data: [DONE]',
    ].join('\n\n')

    const omniRes = await callAiJson({
      model: 'qwen3.8-omni-flash',
      messages: [{ role: 'user', content: [{ type: 'text', text: '请点评练习' }] }],
      schema: { type: 'object', properties: { ok: { type: 'boolean' } } },
      env: { BAILIAN_API_KEY: DUMMY_TOKEN },
      db,
      userId: 'u-bailian',
      fetchImpl: async (url, init) => {
        seenOmni = { url, body: JSON.parse(init.body) }
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'text/event-stream; charset=utf-8' }),
          text: async () => sseChunks,
        }
      },
    })
    assert.equal(seenOmni.body.stream, true)
    assert.deepEqual(seenOmni.body.modalities, ['text'])
    assert.deepEqual(seenOmni.body.stream_options, { include_usage: true })
    assert.equal(seenOmni.body.response_format, undefined)
    assert.deepEqual(omniRes.json, { ok: true, score: 95 })
    assert.deepEqual(omniRes.usage, { promptTokens: 80, completionTokens: 30, totalTokens: 110 })

    const callCount = db.prepare('SELECT COUNT(*) AS n FROM kimi_calls WHERE user_id = ? AND status = ?').get('u-bailian', 'succeeded').n
    assert.equal(callCount, 2)
  } finally {
    db.close()
  }
})

/* ── 2. 在线 AI 吉他咨询问答 + 老师端微处方测试 ── */

test('AI 吉他咨询问答: 离线优雅兜底、上下文自动注入、求助老师、师生严格越权隔离与微处方生成任务', async () => {
  const { db, base, close } = await startServer()
  try {
    const teacherA = insertUser(db, { username: 'teacher_a', displayName: '林老师', roles: ['teacher'] })
    const teacherB = insertUser(db, { username: 'teacher_b', displayName: '王老师', roles: ['teacher'] })
    const student1 = insertUser(db, { username: 'xiaoming', displayName: '小明', roles: ['learner'] })
    const student2 = insertUser(db, { username: 'xiaohong', displayName: '小红', roles: ['learner'] })

    bindTeacherStudent(db, teacherA, student1)
    bindTeacherStudent(db, teacherB, student2)

    // 给小明写入当前曲谱、练习记录与老师评级，验证上下文自动收集
    const now = nowIso()
    const scoreId = crypto.randomUUID()
    db.prepare('INSERT INTO scores(id, user_id, title, score_key, source_path, version, is_current, created_at, updated_at) VALUES(?, ?, ?, ?, ?, 1, 1, ?, ?)')
      .run(scoreId, student1, '小星星指弹版', 'twinkle-star', 'builtin', now, now)
    db.prepare('INSERT INTO practice_sessions(id, user_id, score_id, started_at, ended_at, seconds, source) VALUES(?, ?, ?, ?, ?, 900, ?)')
      .run(crypto.randomUUID(), student1, scoreId, now, now, 'timer')
    db.prepare('INSERT INTO ratings(id, student_id, teacher_id, technique_id, tier, note, rated_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(crypto.randomUUID(), student1, teacherA, 'chord', 'B', '和弦很稳', now)

    const studentCookie = await login(base, 'xiaoming')
    const teacherACookie = await login(base, 'teacher_a')
    const teacherBCookie = await login(base, 'teacher_b')

    // 过短提问返回 400
    assert.equal((await api(base, 'POST', '/api/v1/ai-tutor/ask', studentCookie, { question: '啊' })).status, 400)

    // 离线无 API Key 时优雅兜底(aiSource === 'fallback')，且包含真实上下文
    const askRes = await api(base, 'POST', '/api/v1/ai-tutor/ask', studentCookie, {
      question: '老师，我从 C 和弦换到 Am 和弦总是很慢还按不响怎么办？',
      topic: 'chord',
    })
    assert.equal(askRes.status, 200)
    const { consultation } = await askRes.json()
    assert.equal(consultation.aiSource, 'fallback')
    assert.equal(consultation.topic, 'chord')
    assert.equal(consultation.context.currentScore.title, '小星星指弹版')
    assert.equal(consultation.context.totalPracticeMinutes, 15)
    assert.ok(consultation.context.ratedSkills.some((s) => s.id === 'chord' && s.tier === 'B'))
    assert.ok(consultation.answer.summary.includes('小星星指弹版'))
    assert.ok(Array.isArray(consultation.answer.steps) && consultation.answer.steps.length >= 2)
    assert.ok(consultation.answer.chordOrFretTip.chordName)
    assert.ok(consultation.answer.practiceMicroDrill.minutes > 0)

    // 查询本人问答历史
    const histRes = await api(base, 'GET', '/api/v1/ai-tutor/history', studentCookie)
    assert.equal(histRes.status, 200)
    const histBody = await histRes.json()
    assert.equal(histBody.items.length, 1)
    assert.equal(histBody.items[0].id, consultation.id)

    // 一键升级转交绑定老师
    const escRes = await api(base, 'POST', `/api/v1/ai-tutor/${consultation.id}/escalate`, studentCookie, {})
    assert.equal(escRes.status, 200)
    const escBody = await escRes.json()
    assert.equal(escBody.ok, true)
    assert.equal(escBody.consultation.escalatedToTeacher, true)

    // 校验自动同步了师生留言通知
    const msgCount = db.prepare('SELECT COUNT(*) AS n FROM teacher_student_messages WHERE teacher_id = ? AND student_id = ?').get(teacherA, student1).n
    assert.equal(msgCount, 1)

    // 权限隔离校验：王老师(teacherB)查看列表看不到小明，且指定小明 studentId 返回 404
    const listB = await (await api(base, 'GET', '/api/v1/teacher/ai-consultations', teacherBCookie)).json()
    assert.equal(listB.items.length, 0)
    const crossCheck = await api(base, 'GET', `/api/v1/teacher/ai-consultations?studentId=${student1}`, teacherBCookie)
    assert.equal(crossCheck.status, 404)
    assert.equal((await crossCheck.json()).error, '学员不存在')
    const crossReply = await api(base, 'POST', `/api/v1/teacher/ai-consultations/${consultation.id}/reply`, teacherBCookie, {
      teacherNote: '越权回复',
    })
    assert.equal(crossReply.status, 404)

    // 林老师(teacherA)正常查看并下发微处方任务
    const listA = await (await api(base, 'GET', `/api/v1/teacher/ai-consultations?studentId=${student1}&onlyEscalated=1`, teacherACookie)).json()
    assert.equal(listA.items.length, 1)
    assert.equal(listA.items[0].studentName, '小明')
    assert.equal(listA.stats.totalCount, 1)
    assert.equal(listA.stats.escalatedCount, 1)

    const replyRes = await api(base, 'POST', `/api/v1/teacher/ai-consultations/${consultation.id}/reply`, teacherACookie, {
      teacherNote: '小明做得很好！换和弦时食指和中指保留不动，只挪无名指即可。',
      microAssignment: {
        title: 'C-Am 保留指慢速转换 5 分钟',
        notes: '跟着 56 BPM 节拍器做保留指切换',
        dueDate: '2027-01-15',
        targetMinutes: 5,
      },
    })
    assert.equal(replyRes.status, 200)
    const replyBody = await replyRes.json()
    assert.equal(replyBody.ok, true)
    assert.match(replyBody.consultation.teacherNote, /食指和中指保留不动/)
    assert.ok(replyBody.assignment?.id, '微处方应直接生成真实 assignments 记录')
    assert.equal(replyBody.assignment.title, 'C-Am 保留指慢速转换 5 分钟')
    assert.equal(replyBody.assignment.status, 'pending')
  } finally {
    await close()
  }
})

/* ── 3. 六大阵营 × 技能赋能 × 简化版炉石卡牌对战引擎测试 ── */

test('六大阵营公式同构: 卡牌阵营映射、9大技巧绑定与评级+四维属性战力加成', () => {
  assert.deepEqual(GUITAR_FACTION_ORDER, ['fingerstyle', 'strum_vocal', 'classical', 'ukulele', 'bass', 'electric'])
  assert.equal(TECHNIQUE_ORDER.length, 9)

  assert.equal(resolveSpiritGuitarFaction('spirit-001'), 'fingerstyle')
  assert.equal(resolveSpiritGuitarFaction('spirit-002'), 'strum_vocal')
  assert.equal(resolveSpiritGuitarFaction('spirit-003'), 'classical')
  assert.equal(resolveSpiritGuitarFaction('spirit-004'), 'ukulele')
  assert.equal(resolveSpiritGuitarFaction('spirit-005'), 'bass')
  assert.equal(resolveSpiritGuitarFaction('spirit-006'), 'electric')
  assert.equal(resolveSpiritLinkedTechnique('spirit-001').id, 'single-note')
  assert.equal(normalizeBattleManaCost(0), 1)
  assert.equal(normalizeBattleManaCost(9), 6)

  const buff = computeSpiritCombatBuff(
    { id: 'spirit-007', cost: 5, attack: 3, health: 4 },
    {
      activeFaction: 'fingerstyle',
      allocatedStats: { rhythm: 3, steadiness: 3, intonation: 3 },
      masteredTechniqueIds: ['up-strum'],
      ratedTiersByTechnique: { 'up-strum': 'S' }, // spirit-007 -> (7-1)%9 = 6 -> up-strum
    },
  )
  assert.equal(buff.factionId, 'fingerstyle')
  assert.equal(buff.isFactionMatch, true)
  assert.equal(buff.skillTier, 'S')
  // S 级 +2/+2，rhythm=3 -> +2 攻，steadiness=3 -> +2 血，intonation=3 & baseCost>=4 -> 减1费
  assert.equal(buff.effectiveCost, 4)
  assert.equal(buff.effectiveAttack, 3 + 2 + 2)
  assert.equal(buff.effectiveHealth, 4 + 2 + 2)
})

test('卡牌对战门禁与完整炉石战局: 积分不足 409、无卡夺卡 409、六大阵营词条、嘲讽拦截、AI 回合与积分/夺卡原子结算', async () => {
  // 注入顺序发牌 rng: 保持数组不乱序(j = i)便于精确断言每张手牌词条！
  const { db, base, close } = await startServer({
    battleRng: (_min, maxExclusive) => maxExclusive - 1,
  })
  try {
    const teacher = insertUser(db, { username: 'coach', roles: ['teacher'] })
    const alice = insertUser(db, { username: 'alice', displayName: '小艾', roles: ['learner'] })
    const bob = insertUser(db, { username: 'bob', displayName: '小博', roles: ['learner'] })
    bindTeacherStudent(db, teacher, alice)
    bindTeacherStudent(db, teacher, bob)

    const aliceCookie = await login(base, 'alice')
    const bobCookie = await login(base, 'bob')

    // 1) 初始 0 积分、0 卡牌：积分对战 409 + 夺卡挑战 409
    const lobby0 = await (await api(base, 'GET', '/api/v1/spirit-battles/lobby', aliceCookie)).json()
    assert.equal(lobby0.myStatus.points, 0)
    assert.equal(lobby0.myStatus.canPointsBattle, false)
    assert.equal(lobby0.myStatus.canCaptureBattle, false)
    assert.equal(lobby0.mentors.length, 3)
    assert.equal(lobby0.friends.length, 1)
    assert.equal(lobby0.friends[0].id, bob)

    // 社交好友列表也带增量阵营与完整 8 张出战卡预览字段
    const socialRes = await (await api(base, 'GET', '/api/v1/friends', aliceCookie)).json()
    assert.equal(socialRes.friends[0].activeFaction, 'fingerstyle')
    assert.equal(socialRes.friends[0].battleDeckPreview.length, 8)
    for (const previewCard of socialRes.friends[0].battleDeckPreview) {
      for (const field of ['cardId', 'name', 'faction', 'rarity', 'cost', 'attack', 'health', 'abilityName', 'abilityText', 'artPath']) {
        assert.ok(previewCard[field] !== undefined && previewCard[field] !== '', `battleDeckPreview 缺少字段 ${field}`)
      }
    }

    const noPtsStart = await api(base, 'POST', '/api/v1/spirit-battles/start', aliceCookie, {
      opponentId: 'npc:pangda-fingerstyle',
      stakeMode: 'points',
    })
    assert.equal(noPtsStart.status, 409)
    assert.equal((await noPtsStart.json()).code, 'SPIRIT_BATTLE_POINTS_INSUFFICIENT')

    const noCardCapture = await api(base, 'POST', '/api/v1/spirit-battles/start', aliceCookie, {
      opponentId: 'npc:pangda-fingerstyle',
      stakeMode: 'capture',
    })
    assert.equal(noCardCapture.status, 409)
    assert.equal((await noCardCapture.json()).code, 'SPIRIT_BATTLE_NO_STAKE_CARD')

    // 2) 给小艾发 3 张代表不同阵营的精灵卡(spirit-004 尤克里里轻灵, spirit-006 电吉他失真, spirit-005 贝斯低鸣)，设置电吉他阵营
    grantSpiritById(db, alice, 'spirit-004')
    grantSpiritById(db, alice, 'spirit-006')
    grantSpiritById(db, alice, 'spirit-005')
    grantSpiritById(db, bob, 'spirit-001')

    const putProfile = await api(base, 'PUT', '/api/v1/spirit-cards/profile', aliceCookie, {
      faction: 'electric',
      allocatedStats: { rhythm: 3, steadiness: 2, intonation: 1, expression: 1 },
    })
    assert.equal(putProfile.status, 200)
    assert.equal((await putProfile.json()).faction, 'electric')

    // 未拥有的卡编入卡组应被 400 拒绝
    const badDeck = await api(base, 'PUT', '/api/v1/spirit-cards/deck', aliceCookie, {
      cardIds: ['spirit-199'],
    })
    assert.equal(badDeck.status, 400)

    const goodDeck = await api(base, 'PUT', '/api/v1/spirit-cards/deck', aliceCookie, {
      name: '小艾摇滚突击队',
      faction: 'electric',
      cardIds: ['spirit-004', 'spirit-006', 'spirit-005'],
    })
    assert.equal(goodDeck.status, 200)
    const deckView = (await goodDeck.json()).deck
    assert.equal(deckView.ownedSpiritCount, 3)
    assert.equal(deckView.effectiveBattleCards.length, 8, '不足8张自动由助战见习精灵补满8张')
    assert.equal(deckView.loanerCount, 5)

    // 3) 此时小艾仍 0 积分，但拥有 3 张精灵卡 -> 发起与同学小博的【夺卡挑战】成功！
    const captureBattleRes = await api(base, 'POST', '/api/v1/spirit-battles/start', aliceCookie, {
      opponentId: bob,
      stakeMode: 'capture',
    })
    assert.equal(captureBattleRes.status, 201)
    const captureBattle = (await captureBattleRes.json()).battle

    // 小艾在夺卡挑战中主动投降 -> 真实缴获小艾 1 张自有精灵卡并转入小博收藏！
    const surrenderRes = await api(base, 'POST', `/api/v1/spirit-battles/${captureBattle.id}/action`, aliceCookie, {
      type: 'surrender',
    })
    assert.equal(surrenderRes.status, 200)
    const surrenderBody = await surrenderRes.json()
    assert.equal(surrenderBody.battle.status, 'finished')
    assert.equal(surrenderBody.battle.winnerSide, 'ai')
    assert.equal(surrenderBody.settlement.capturedCard.direction, 'lost')
    assert.equal(surrenderBody.settlement.capturedCard.transferredToOpponent, true)

    const lostCardId = surrenderBody.settlement.capturedCard.cardId
    const aliceCardsAfterLoss = listCollection(db, alice).cards.filter((c) => c.sourceId.startsWith('spirit:'))
    assert.equal(aliceCardsAfterLoss.length, 2, '小艾真实收藏应减少 1 张')
    assert.ok(!aliceCardsAfterLoss.some((c) => c.sourceId === `spirit:${lostCardId}`))

    const bobCardsAfterWin = listCollection(db, bob).cards.filter((c) => c.sourceId.startsWith('spirit:'))
    assert.ok(bobCardsAfterWin.some((c) => c.sourceId === `spirit:${lostCardId}`), '被缴获的卡牌应真实转入对手小博收藏')

    // 4) 给小艾加 30 积分，测试积分模式实战(出牌词条、嘲讽拦截、英雄技能、结束回合 AI 行动、电吉他直伤斩杀赢 +15 分)
    addPoints(db, alice, 30)
    addPoints(db, bob, 20)

    const ptsStartRes = await api(base, 'POST', '/api/v1/spirit-battles/start', aliceCookie, {
      opponentId: bob,
      stakeMode: 'points',
    })
    assert.equal(ptsStartRes.status, 201)
    let battle = (await ptsStartRes.json()).battle
    assert.equal(battle.state.playerHero.hp, 20)
    assert.equal(battle.state.playerHero.mana, 1)
    assert.equal(battle.state.playerHand.length, 3)

    // 先结束第 1 回合 -> 触发服务端 AI 回合，随后进入第 2 回合(2/2 法力)
    const endTurn1 = await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, aliceCookie, {
      type: 'end_turn',
    })
    assert.equal(endTurn1.status, 200)
    battle = (await endTurn1.json()).battle
    assert.equal(battle.state.turn, 2)
    assert.equal(battle.state.playerHero.mana, 2)
    assert.ok(battle.state.aiTaunt, 'AI 回合结束后应有对手台词气泡')

    // 第 2 回合释放电吉他英雄技能【失真推弦】(2 费，敌方英雄 -2 HP)
    const hpRes = await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, aliceCookie, {
      type: 'hero_power',
    })
    assert.equal(hpRes.status, 200)
    battle = (await hpRes.json()).battle
    assert.equal(battle.state.aiHero.hp, 18)
    assert.equal(battle.state.playerHero.heroPowerUsed, true)

    // 测试【低鸣】嘲讽拦截规则：往敌方场上放一只嘲讽护卫，己方放一只可攻击随从，直接打 hero 必须 400 TAUNT_BLOCKED
    const rawState = JSON.parse(db.prepare('SELECT state_json FROM spirit_battles WHERE id = ?').get(battle.id).state_json)
    rawState.playerBoard.push({
      instanceId: 'test-rush-1',
      id: 'spirit-004',
      title: '尤克突袭灵',
      factionId: 'ukulele',
      cost: 1,
      attack: 20,
      health: 5,
      maxHealth: 5,
      canAttack: true,
      taunt: false,
      isLoaner: false,
    })
    rawState.aiBoard = [{
      instanceId: 'enemy-taunt-1',
      id: 'spirit-005',
      title: '贝斯低鸣卫士',
      factionId: 'bass',
      cost: 2,
      attack: 1,
      health: 2,
      maxHealth: 2,
      canAttack: false,
      taunt: true,
      isLoaner: true,
    }]
    db.prepare('UPDATE spirit_battles SET state_json = ? WHERE id = ?').run(JSON.stringify(rawState), battle.id)

    const blockedAtk = await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, aliceCookie, {
      type: 'attack',
      attackerInstanceId: 'test-rush-1',
      targetId: 'hero',
    })
    assert.equal(blockedAtk.status, 400)
    const blockedBody = await blockedAtk.json()
    assert.equal(blockedBody.code, 'TAUNT_BLOCKED')
    assert.match(blockedBody.error, /低鸣/)

    // 先击破嘲讽随从
    const clearTaunt = await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, aliceCookie, {
      type: 'attack',
      attackerInstanceId: 'test-rush-1',
      targetId: 'enemy-taunt-1',
    })
    assert.equal(clearTaunt.status, 200)
    battle = (await clearTaunt.json()).battle
    assert.equal(battle.state.aiBoard.length, 0)

    // 下一回合唤醒随从斩杀敌方英雄(若 AI 新召唤了嘲讽护卫，先用尤克轻灵随从破墙再斩杀)
    const endTurn2Res = await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, aliceCookie, { type: 'end_turn' })
    battle = (await endTurn2Res.json()).battle
    const newTaunts = battle.state.aiBoard.filter((m) => m.taunt)
    if (newTaunts.length > 0) {
      const s2 = JSON.parse(db.prepare('SELECT state_json FROM spirit_battles WHERE id = ?').get(battle.id).state_json)
      for (let i = 0; i < newTaunts.length; i += 1) {
        s2.playerBoard.push({
          instanceId: `breaker-${i}`,
          id: 'spirit-004',
          title: '破墙突袭灵',
          factionId: 'ukulele',
          cost: 1,
          attack: 10,
          health: 5,
          maxHealth: 5,
          canAttack: true,
          taunt: false,
          isLoaner: true,
        })
      }
      db.prepare('UPDATE spirit_battles SET state_json = ? WHERE id = ?').run(JSON.stringify(s2), battle.id)
      for (let i = 0; i < newTaunts.length; i += 1) {
        const brk = await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, aliceCookie, {
          type: 'attack',
          attackerInstanceId: `breaker-${i}`,
          targetId: newTaunts[i].instanceId,
        })
        assert.equal(brk.status, 200)
      }
    }

    const finishAtk = await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, aliceCookie, {
      type: 'attack',
      attackerInstanceId: 'test-rush-1',
      targetId: 'hero',
    })
    assert.equal(finishAtk.status, 200)
    const finishBody = await finishAtk.json()
    assert.equal(finishBody.battle.status, 'finished')
    assert.equal(finishBody.battle.winnerSide, 'player')
    assert.equal(finishBody.settlement.pointsDelta, 15)

    // 校验账本：小艾 30 + 15 = 45 分；小博原 20 分扣除 -15 分记录存在
    const alicePts = db.prepare('SELECT COALESCE(SUM(amount), 0) AS p FROM point_ledger WHERE user_id = ?').get(alice).p
    assert.equal(alicePts, 45)
    const bobDefeatRow = db.prepare("SELECT amount FROM point_ledger WHERE user_id = ? AND type = 'spirit-battle-defeat'").get(bob)
    assert.equal(bobDefeatRow.amount, -15)

    // 断线恢复读取单场战局详情
    const detailRes = await api(base, 'GET', `/api/v1/spirit-battles/${battle.id}`, aliceCookie)
    assert.equal(detailRes.status, 200)
    assert.equal((await detailRes.json()).battle.status, 'finished')
    // 非本人读取 404
    assert.equal((await api(base, 'GET', `/api/v1/spirit-battles/${battle.id}`, bobCookie)).status, 404)
  } finally {
    await close()
  }
})

test('六大阵营 play_card 词条全覆盖 + Live 百炼模型注入(qwen3.8-flash & qwen3.7-flash-2026-07-15) + 夺卡获胜缴获', async () => {
  const db = openDatabase(':memory:')
  publishConfigChanges(db, {
    expectedRevision: 0,
    changes: { 'kimi.apiKey': DUMMY_TOKEN },
    actorId: null,
  }, {})

  const { base, close } = await startServer({
    db,
    aiFetchImpl: async (_url, init) => {
      const reqBody = JSON.parse(init.body)
      if (reqBody.model === 'qwen3.8-flash') {
        return {
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          json: async () => ({
            model: 'qwen3.8-flash',
            choices: [{
              message: {
                content: JSON.stringify({
                  summary: '大拇指放在琴颈背面中线，手腕自然放松就能按稳和弦！',
                  steps: ['左手立起指尖形成拱桥', '靠近品丝后侧轻压拨响'],
                  chordOrFretTip: { title: 'G和弦支点', chordName: 'G', frets: '320003', fingerHint: '无名指稳稳立在6弦3品' },
                  practiceMicroDrill: { title: 'G和弦清音拨弦', minutes: 5, bpm: 60 },
                  encouragement: '继续加油，你的琴声越来越清亮啦！',
                }),
              },
            }],
            usage: { prompt_tokens: 100, completion_tokens: 60, total_tokens: 160 },
          }),
        }
      }
      // qwen3.7-flash-2026-07-15 卡牌对战 AI 回合决策
      return {
        ok: true,
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        json: async () => ({
          model: 'qwen3.7-flash-2026-07-15',
          choices: [{
            message: {
              content: JSON.stringify({
                playCardIds: ['ai-card-1'],
                useHeroPower: true,
                attacks: [],
                tauntLine: '胖哒弹出了一串清脆的泛音连击，接招吧！',
              }),
            },
          }],
          usage: { prompt_tokens: 90, completion_tokens: 40, total_tokens: 130 },
        }),
      }
    },
  })

  try {
    const heroUser = insertUser(db, { username: 'rockstar', displayName: '摇滚少年', roles: ['learner'] })
    grantSpiritById(db, heroUser, 'spirit-001')
    const cookie = await login(base, 'rockstar')

    // 1) 验证 Live AI 助教问答走 qwen3.8-flash (aiSource === 'live')
    const liveAsk = await api(base, 'POST', '/api/v1/ai-tutor/ask', cookie, {
      question: 'G和弦怎么按才不酸？',
      topic: 'chord',
    })
    assert.equal(liveAsk.status, 200)
    const liveConsult = (await liveAsk.json()).consultation
    assert.equal(liveConsult.aiSource, 'live')
    assert.equal(liveConsult.model, 'qwen3.8-flash')
    assert.match(liveConsult.answer.summary, /大拇指放在琴颈背面/)

    // 2) 开启夺卡挑战对抗 AI 导师胖哒，逐一验证六大阵营召唤词条 + Live AI 回合 + 获胜缴获卡牌
    const startRes = await api(base, 'POST', '/api/v1/spirit-battles/start', cookie, {
      opponentId: 'npc:pangda-fingerstyle',
      stakeMode: 'capture',
    })
    assert.equal(startRes.status, 201)
    let battle = (await startRes.json()).battle

    // 构造 6 张 1 费手牌，覆盖六大阵营词条，英雄先设为 17 HP、6 法力测试协奏回血/连击/重奏/轻灵/低鸣/失真
    const st = JSON.parse(db.prepare('SELECT state_json FROM spirit_battles WHERE id = ?').get(battle.id).state_json)
    st.playerHero.hp = 17
    st.playerHero.mana = 6
    st.playerHero.maxMana = 6
    st.aiHero.hp = 4
    st.playerBoard = []
    st.playerHand = [
      { instanceId: 'h-strum', id: 'spirit-002', title: '弹唱星灵', factionId: 'strum_vocal', cost: 1, attack: 2, health: 2, maxHealth: 2, isLoaner: false },
      { instanceId: 'h-finger', id: 'spirit-001', title: '指弹木灵', factionId: 'fingerstyle', cost: 1, attack: 2, health: 2, maxHealth: 2, isLoaner: false },
      { instanceId: 'h-class', id: 'spirit-003', title: '古典琴灵', factionId: 'classical', cost: 1, attack: 2, health: 2, maxHealth: 2, isLoaner: false },
      { instanceId: 'h-bass', id: 'spirit-005', title: '贝斯低音灵', factionId: 'bass', cost: 1, attack: 1, health: 3, maxHealth: 3, isLoaner: false },
      { instanceId: 'h-elec', id: 'spirit-006', title: '电音摇滚灵', factionId: 'electric', cost: 1, attack: 3, health: 2, maxHealth: 2, isLoaner: false },
      { instanceId: 'h-uke', id: 'spirit-004', title: '尤克海风灵', factionId: 'ukulele', cost: 1, attack: 3, health: 2, maxHealth: 2, isLoaner: false },
    ]
    db.prepare('UPDATE spirit_battles SET state_json = ? WHERE id = ?').run(JSON.stringify(st), battle.id)

    // 打第1张: 弹唱【协奏】-> 英雄 HP 从 17 恢复至 19，新随从 canAttack=false
    battle = (await (await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, cookie, { type: 'play_card', handIndex: 0 })).json()).battle
    assert.equal(battle.state.playerHero.hp, 19)
    assert.equal(battle.state.playerBoard[0].canAttack, false)

    // 打第2张: 指弹【连击】-> 本回合已出过牌，攻击从 2 变为 3
    battle = (await (await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, cookie, { type: 'play_card', handIndex: 0 })).json()).battle
    assert.equal(battle.state.playerBoard[1].attack, 3)

    // 打第3张: 古典【重奏】-> 场上已有友军，2/2 获得 +1/+1 变成 3/3
    battle = (await (await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, cookie, { type: 'play_card', handIndex: 0 })).json()).battle
    assert.equal(battle.state.playerBoard[2].attack, 3)
    assert.equal(battle.state.playerBoard[2].health, 3)

    // 打第4张: 贝斯【低鸣】-> 自带 taunt=true
    battle = (await (await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, cookie, { type: 'play_card', handIndex: 0 })).json()).battle
    assert.equal(battle.state.playerBoard[3].taunt, true)

    // 满 4 格再出第5张应 400 拒绝
    const fullBoardRes = await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, cookie, { type: 'play_card', handIndex: 0 })
    assert.equal(fullBoardRes.status, 400)

    // 结束回合触发 Live qwen3.7-flash-2026-07-15 AI 决策
    const endRes = await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, cookie, { type: 'end_turn' })
    assert.equal(endRes.status, 200)
    battle = (await endRes.json()).battle
    assert.equal(battle.modelUsed, 'qwen3.7-flash-2026-07-15')
    assert.match(battle.state.aiTaunt, /泛音连击/)

    // 腾出一个格子测试电吉他【失真】2 点直伤 + 尤克里里【轻灵】当回合立刻出击斩杀赢卡！
    const st2 = JSON.parse(db.prepare('SELECT state_json FROM spirit_battles WHERE id = ?').get(battle.id).state_json)
    st2.playerBoard = st2.playerBoard.slice(0, 2)
    st2.aiBoard = []
    st2.aiHero.hp = 4
    st2.playerHero.mana = 6
    db.prepare('UPDATE spirit_battles SET state_json = ? WHERE id = ?').run(JSON.stringify(st2), battle.id)

    // 出电吉他 h-elec: 敌方英雄从 4 HP 被直伤打到 2 HP
    battle = (await (await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, cookie, { type: 'play_card', instanceId: 'h-elec' })).json()).battle
    assert.equal(battle.state.aiHero.hp, 2)

    // 出尤克里里 h-uke: 拥有【轻灵】canAttack === true，当回合直接攻击敌方英雄斩杀获胜，缴获对手精灵卡！
    battle = (await (await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, cookie, { type: 'play_card', instanceId: 'h-uke' })).json()).battle
    const ukeOnBoard = battle.state.playerBoard.find((m) => m.instanceId === 'h-uke')
    assert.equal(ukeOnBoard.canAttack, true)

    const winRes = await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, cookie, {
      type: 'attack',
      attackerInstanceId: 'h-uke',
      targetId: 'hero',
    })
    assert.equal(winRes.status, 200)
    const winBody = await winRes.json()
    assert.equal(winBody.battle.status, 'finished')
    assert.equal(winBody.battle.winnerSide, 'player')
    assert.equal(winBody.settlement.capturedCard.direction, 'won')
    assert.ok(winBody.settlement.capturedCard.cardId)
  } finally {
    await close()
  }
})

/* ── 4. v8.5 Wave A P0/P1 修复专项验证 ── */

test('P0-2 积分赛严格不误夺卡 + 堵住凭空印分漏洞', async () => {
  const { db, base, close } = await startServer()
  try {
    const teacher = insertUser(db, { username: 'coach_p0', roles: ['teacher'] })
    const challenger = insertUser(db, { username: 'p0_challenger', displayName: '小琴', roles: ['learner'] })
    const friend = insertUser(db, { username: 'p0_friend', displayName: '小弦', roles: ['learner'] })
    bindTeacherStudent(db, teacher, challenger)
    bindTeacherStudent(db, teacher, friend)

    const challengerCookie = await login(base, 'p0_challenger')
    grantSpiritById(db, challenger, 'spirit-001')
    grantSpiritById(db, friend, 'spirit-002')

    // 场景 A：积分赛开局时有 20 分，中途花掉 14 分只剩 6 分，战败投降只能扣 6 分，绝不能触发夺卡！
    addPoints(db, challenger, 20)
    addPoints(db, friend, 10)
    const startLose = await api(base, 'POST', '/api/v1/spirit-battles/start', challengerCookie, {
      opponentId: friend,
      stakeMode: 'points',
    })
    assert.equal(startLose.status, 201)
    const loseBattle = (await startLose.json()).battle

    // 模拟战中消费 14 分（余额降到 6 分 < 15 分）
    addPoints(db, challenger, -14)

    const surrenderRes = await api(base, 'POST', `/api/v1/spirit-battles/${loseBattle.id}/action`, challengerCookie, {
      type: 'surrender',
    })
    assert.equal(surrenderRes.status, 200)
    const surrenderBody = await surrenderRes.json()
    assert.equal(surrenderBody.battle.winnerSide, 'ai')
    assert.equal(surrenderBody.settlement.capturedCard, null, 'points 模式战败绝不能夺卡')
    assert.equal(surrenderBody.settlement.pointsDelta, -6, '仅扣除实际可用积分 6 分')

    const challengerCards = listCollection(db, challenger).cards.filter((c) => c.sourceId.startsWith('spirit:'))
    assert.equal(challengerCards.length, 1, '挑战者精灵卡必须完好保留')
    const challengerPtsAfterLose = db.prepare('SELECT COALESCE(SUM(amount), 0) AS p FROM point_ledger WHERE user_id = ?').get(challenger).p
    const friendPtsAfterDef = db.prepare('SELECT COALESCE(SUM(amount), 0) AS p FROM point_ledger WHERE user_id = ?').get(friend).p
    assert.equal(challengerPtsAfterLose, 0)
    assert.equal(friendPtsAfterDef, 16, '好友防守获胜也只拿到实际扣除的 6 分（10 + 6 = 16）')

    // 场景 B：积分赛获胜时，好友对手只有 6 分（< 15），挑战者只能赢 6 分，对手扣 6 分，绝不凭空印分！
    addPoints(db, challenger, 20) // challenger: 20
    addPoints(db, friend, -10)    // friend: 16 - 10 = 6
    const startWin = await api(base, 'POST', '/api/v1/spirit-battles/start', challengerCookie, {
      opponentId: friend,
      stakeMode: 'points',
    })
    assert.equal(startWin.status, 201)
    const winBattle = (await startWin.json()).battle

    // 安排一击必杀局面
    const st = JSON.parse(db.prepare('SELECT state_json FROM spirit_battles WHERE id = ?').get(winBattle.id).state_json)
    st.aiHero.hp = 2
    st.aiBoard = []
    st.playerBoard = [{
      instanceId: 'finisher-1',
      id: 'spirit-004',
      title: '终结音灵',
      factionId: 'ukulele',
      cost: 1,
      attack: 5,
      health: 5,
      maxHealth: 5,
      canAttack: true,
      taunt: false,
      isLoaner: false,
    }]
    db.prepare('UPDATE spirit_battles SET state_json = ? WHERE id = ?').run(JSON.stringify(st), winBattle.id)

    const winRes = await api(base, 'POST', `/api/v1/spirit-battles/${winBattle.id}/action`, challengerCookie, {
      type: 'attack',
      attackerInstanceId: 'finisher-1',
      targetId: 'hero',
    })
    assert.equal(winRes.status, 200)
    const winBody = await winRes.json()
    assert.equal(winBody.battle.winnerSide, 'player')
    assert.equal(winBody.settlement.pointsDelta, 6, '好友仅有 6 分，挑战者最多赢 6 分，禁止凭空印 15 分')

    const cPts = db.prepare('SELECT COALESCE(SUM(amount), 0) AS p FROM point_ledger WHERE user_id = ?').get(challenger).p
    const fPts = db.prepare('SELECT COALESCE(SUM(amount), 0) AS p FROM point_ledger WHERE user_id = ?').get(friend).p
    assert.equal(cPts, 26)
    assert.equal(fPts, 0)
  } finally {
    await close()
  }
})

test('P1-1 完整 capturedCard 字段与完整 8 张 deckPreview', async () => {
  const { db, base, close } = await startServer()
  try {
    const teacher = insertUser(db, { username: 'coach_p1', roles: ['teacher'] })
    const alice = insertUser(db, { username: 'p1_alice', displayName: '爱丽丝', roles: ['learner'] })
    const bob = insertUser(db, { username: 'p1_bob', displayName: '鲍勃', roles: ['learner'] })
    bindTeacherStudent(db, teacher, alice)
    bindTeacherStudent(db, teacher, bob)

    const aliceCookie = await login(base, 'p1_alice')
    grantSpiritById(db, alice, 'spirit-003') // cost=2, attack=2, health=3
    grantSpiritById(db, bob, 'spirit-001')   // cost=1, attack=1, health=2

    // 校验大厅返回完整 8 张 deckPreview（玩家、好友、导师）且字段齐全
    const lobby = await (await api(base, 'GET', '/api/v1/spirit-battles/lobby', aliceCookie)).json()
    assert.equal(lobby.myStatus.deckPreview.length, 8)
    assert.equal(lobby.friends[0].deckPreview.length, 8)
    assert.equal(lobby.mentors[0].deckPreview.length, 8)
    const requiredPreviewFields = ['cardId', 'name', 'faction', 'rarity', 'cost', 'attack', 'health', 'abilityName', 'abilityText', 'artPath']
    for (const card of [...lobby.myStatus.deckPreview, ...lobby.friends[0].deckPreview, ...lobby.mentors[0].deckPreview]) {
      for (const field of requiredPreviewFields) {
        assert.ok(card[field] !== undefined && card[field] !== '', `deckPreview 卡牌缺少字段 ${field}`)
      }
    }

    // 夺卡胜利：校验 capturedCard 补齐目录全部真实字段，绝非前端假 2费 2/2
    const startRes = await api(base, 'POST', '/api/v1/spirit-battles/start', aliceCookie, {
      opponentId: bob,
      stakeMode: 'capture',
    })
    assert.equal(startRes.status, 201)
    const battle = (await startRes.json()).battle
    const st = JSON.parse(db.prepare('SELECT state_json FROM spirit_battles WHERE id = ?').get(battle.id).state_json)
    st.aiHero.hp = 1
    st.aiBoard = []
    st.playerBoard = [{
      instanceId: 'cap-win-1',
      id: 'spirit-003',
      title: '蕨芽琴童',
      factionId: 'classical',
      cost: 2,
      attack: 5,
      health: 3,
      maxHealth: 3,
      canAttack: true,
      taunt: false,
      isLoaner: false,
    }]
    db.prepare('UPDATE spirit_battles SET state_json = ? WHERE id = ?').run(JSON.stringify(st), battle.id)

    const winBody = await (await api(base, 'POST', `/api/v1/spirit-battles/${battle.id}/action`, aliceCookie, {
      type: 'attack',
      attackerInstanceId: 'cap-win-1',
      targetId: 'hero',
    })).json()
    const cap = winBody.settlement.capturedCard
    const catalogCard = getSpiritCatalog().cards.find((c) => c.id === 'spirit-001')
    assert.equal(cap.direction, 'won')
    assert.equal(cap.id, 'spirit-001')
    assert.equal(cap.cardId, 'spirit-001')
    assert.equal(cap.name, catalogCard.name)
    assert.equal(cap.title, catalogCard.title)
    assert.equal(cap.faction, 'fingerstyle')
    assert.equal(cap.rarity, catalogCard.rarity)
    assert.equal(cap.cost, catalogCard.cost)
    assert.equal(cap.attack, catalogCard.attack)
    assert.equal(cap.health, catalogCard.health)
    assert.equal(cap.abilityName, catalogCard.abilityName)
    assert.equal(cap.abilityText, catalogCard.abilityText)
    assert.equal(cap.flavorText, catalogCard.flavorText)
    assert.equal(cap.artPath, catalogCard.artPath)
  } finally {
    await close()
  }
})

test('P0-3 courage/expression 统一加点 + 英雄技能真实增益 + 乌克丽丽召唤物真实贴图路径', async () => {
  const { db, base, close } = await startServer()
  try {
    const player = insertUser(db, { username: 'courage_hero', displayName: '勇气琴手', roles: ['learner'] })
    const cookie = await login(base, 'courage_hero')
    addPoints(db, player, 50)
    grantSpiritById(db, player, 'spirit-004')

    // 1) 传 courage: 6（不传 expression）-> 同步返回 expression=6 与 courage=6，heroPowerBonus=2
    const putUke = await api(base, 'PUT', '/api/v1/spirit-cards/profile', cookie, {
      faction: 'ukulele',
      allocatedStats: { rhythm: 1, intonation: 1, steadiness: 1, courage: 6 },
    })
    assert.equal(putUke.status, 200)
    const ukeProfile = await putUke.json()
    assert.equal(ukeProfile.allocatedStats.expression, 6)
    assert.equal(ukeProfile.allocatedStats.courage, 6)
    assert.equal(ukeProfile.factionBonusSummary.heroPowerBonus, 2)
    assert.equal(computeHeroPowerBonus({ courage: 12 }), 3, '英雄技能增幅上限为 +3')

    // 2) 尤克里里开启对战并释放英雄技能 -> 召唤 (1+2)/(1+2) = 3/3 海风音灵，且贴图路径真实存在
    const startUke = await api(base, 'POST', '/api/v1/spirit-battles/start', cookie, {
      opponentId: 'npc:pangda-fingerstyle',
      stakeMode: 'points',
    })
    assert.equal(startUke.status, 201)
    let ukeBattle = (await startUke.json()).battle
    assert.equal(ukeBattle.state.playerHero.heroPowerBonus, 2)

    const stUke = JSON.parse(db.prepare('SELECT state_json FROM spirit_battles WHERE id = ?').get(ukeBattle.id).state_json)
    stUke.playerHero.mana = 2
    db.prepare('UPDATE spirit_battles SET state_json = ? WHERE id = ?').run(JSON.stringify(stUke), ukeBattle.id)

    const ukeHpRes = await api(base, 'POST', `/api/v1/spirit-battles/${ukeBattle.id}/action`, cookie, { type: 'hero_power' })
    assert.equal(ukeHpRes.status, 200)
    ukeBattle = (await ukeHpRes.json()).battle
    const token = ukeBattle.state.playerBoard.find((m) => m.id === 'token-island-breeze')
    assert.ok(token, '应召唤出 token-island-breeze')
    assert.equal(token.artPath, '/assets/spirit-portrait-201-4d58679a5411.webp')
    assert.ok(
      fs.existsSync(path.join(process.cwd(), 'public', token.artPath.replace(/^\//, ''))),
      '召唤物贴图文件必须真实存在于 public/assets',
    )
    assert.equal(token.attack, 3, 'courage=6 -> +2 增益，海风音灵攻击 1+2=3')
    assert.equal(token.health, 3, 'courage=6 -> +2 增益，海风音灵生命 1+2=3')
    assert.ok(ukeBattle.state.battleLog.some((line) => line.includes('共鸣 +2')), '战斗日志应写明强化效果')

    // 3) 切换电吉他阵营且 expression=9 -> heroBonus=+3，失真推弦造成 2+3=5 点伤害
    const putElec = await api(base, 'PUT', '/api/v1/spirit-cards/profile', cookie, {
      faction: 'electric',
      allocatedStats: { expression: 9, courage: 2 },
    })
    assert.equal(putElec.status, 200)
    const elecProf = await putElec.json()
    assert.equal(elecProf.allocatedStats.expression, 9)
    assert.equal(elecProf.allocatedStats.courage, 9)

    const startElec = await api(base, 'POST', '/api/v1/spirit-battles/start', cookie, {
      opponentId: 'npc:momo-classical',
      stakeMode: 'points',
    })
    let elecBattle = (await startElec.json()).battle
    const stElec = JSON.parse(db.prepare('SELECT state_json FROM spirit_battles WHERE id = ?').get(elecBattle.id).state_json)
    stElec.playerHero.mana = 2
    db.prepare('UPDATE spirit_battles SET state_json = ? WHERE id = ?').run(JSON.stringify(stElec), elecBattle.id)

    elecBattle = (await (await api(base, 'POST', `/api/v1/spirit-battles/${elecBattle.id}/action`, cookie, { type: 'hero_power' })).json()).battle
    assert.equal(elecBattle.state.aiHero.hp, 15, '电吉他失真推弦 2 + 3 = 5 伤害，20 -> 15 HP')
    assert.ok(elecBattle.state.battleLog.some((line) => line.includes('5 点穿透伤害') && line.includes('共鸣 +3')))
  } finally {
    await close()
  }
})

test('P0-1 prepareVideoForAiReview: 零开销直通、伪造字节优雅回退、超大拒绝与真实 ffmpeg 转码', async () => {
  // 1) video/mp4 且 <= maxRawBytes 零开销原样返回
  const tinyMp4 = Buffer.from('fake-small-mp4-bytes')
  const fast = await prepareVideoForAiReview({ buffer: tinyMp4, mimeType: 'video/mp4' })
  assert.equal(fast.transcoded, false)
  assert.equal(fast.mimeType, 'video/mp4')
  assert.equal(fast.buffer, tinyMp4)

  // 2) 非 mp4 且 <= maxRawBytes 的伪造单测字节：ffmpeg 失败时优雅保留原 buffer/mimeType
  const fakeMov = Buffer.from('fake-quicktime-unit-test-bytes')
  const fallback = await prepareVideoForAiReview({ buffer: fakeMov, mimeType: 'video/quicktime' })
  assert.equal(fallback.transcoded, false)
  assert.equal(fallback.mimeType, 'video/quicktime')
  assert.equal(fallback.buffer, fakeMov)

  // 3) 超过 7.2MB 且无法压缩时，抛出清晰中文错误 VIDEO_TOO_LARGE_FOR_AI
  const hugeFake = Buffer.alloc(7_400_000, 0x41)
  await assert.rejects(
    prepareVideoForAiReview({ buffer: hugeFake, mimeType: 'video/mp4', ffmpegBin: null }),
    (err) => err?.code === VIDEO_TOO_LARGE_FOR_AI_CODE && /约 7MB/.test(err.message),
  )

  // 4) 若宿主机有 ffmpeg，构造真实 .mov 样本验证自动转码为标准 MP4 且清理临时目录
  const ffmpegBin = await detectFfmpegBinary()
  if (ffmpegBin) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tingxian-mov-fixture-'))
    try {
      const movPath = path.join(tmp, 'sample.mov')
      execFileSync(ffmpegBin, [
        '-y', '-hide_banner', '-loglevel', 'error',
        '-f', 'lavfi', '-i', 'color=c=blue:s=640x360:d=1',
        '-f', 'lavfi', '-i', 'sine=frequency=440:duration=1',
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p',
        '-c:a', 'aac',
        movPath,
      ])
      const movBytes = fs.readFileSync(movPath)
      const transcoded = await prepareVideoForAiReview({ buffer: movBytes, mimeType: 'video/quicktime', ffmpegBin })
      assert.equal(transcoded.transcoded, true)
      assert.equal(transcoded.mimeType, 'video/mp4')
      assert.ok(transcoded.buffer.length > 0 && transcoded.buffer.length < 6_600_000)
      assert.equal(transcoded.buffer.subarray(4, 8).toString('ascii'), 'ftyp', '输出应为合法 MP4 容器')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
})

test('P1-3 老师视频时间轴打点评语向后兼容：自动合并去重并兼容返回', async () => {
  const { db, base, close } = await startServer()
  try {
    const teacherId = insertUser(db, { username: 't_timeline', displayName: '张老师', roles: ['teacher'] })
    const studentId = insertUser(db, { username: 's_timeline', displayName: '小乐', roles: ['learner'] })
    bindTeacherStudent(db, teacherId, studentId)
    const teacherCookie = await login(base, 't_timeline')
    const studentCookie = await login(base, 's_timeline')

    // 学员提交一条视频记录
    const created = await fetch(`${base}/api/v1/videos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: studentCookie, 'idempotency-key': 'tl-v1' },
      body: JSON.stringify({ title: '小星星练习.mp4', aiComment: '节奏稳定' }),
    })
    assert.equal(created.status, 201)
    const videoReviewId = (await created.json()).video.id

    // 老师提交含内嵌 [0:15] 的评语 + 额外 timestampNotes（含重复 15 秒与新增 42 秒）
    const cmtRes = await fetch(`${base}/api/v1/teacher/comments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: teacherCookie, 'idempotency-key': 'tl-c1' },
      body: JSON.stringify({
        videoId: videoReviewId,
        comment: '整体很棒！\n[0:15] 左手虎口放松',
        timestampNotes: [
          { seconds: 15, note: '左手虎口放松' },
          { seconds: 42, note: '换弦时右手手腕不要僵硬' },
        ],
      }),
    })
    assert.equal(cmtRes.status, 200)
    const cmtBody = await cmtRes.json()
    assert.equal(cmtBody.video.teacherComment, '整体很棒！\n[0:15] 左手虎口放松\n[0:42] 换弦时右手手腕不要僵硬')
    assert.equal(cmtBody.video.timestampNotes.length, 2)
    assert.deepEqual(cmtBody.video.timestampNotes[0], { seconds: 15, timeLabel: '0:15', note: '左手虎口放松' })
    assert.deepEqual(cmtBody.video.timestampNotes[1], { seconds: 42, timeLabel: '0:42', note: '换弦时右手手腕不要僵硬' })

    // 学员端 GET /videos 与老师端 GET /teacher/videos 都能兼容读出 teacherComment 与解析后的 teacherTimestampNotes
    const learnerList = await (await api(base, 'GET', '/api/v1/videos', studentCookie)).json()
    assert.equal(learnerList.videos[0].teacherComment, cmtBody.video.teacherComment)
    assert.equal(learnerList.videos[0].teacherTimestampNotes.length, 2)

    const teacherList = await (await api(base, 'GET', '/api/v1/teacher/videos', teacherCookie)).json()
    assert.equal(teacherList.videos[0].teacherComment, cmtBody.video.teacherComment)
    assert.equal(teacherList.videos[0].teacherTimestampNotes.length, 2)

    // 仅传 timestampNotes 省略 comment 也能正常格式化并保存
    const notesOnlyRes = await fetch(`${base}/api/v1/teacher/comments`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', cookie: teacherCookie, 'idempotency-key': 'tl-c2' },
      body: JSON.stringify({
        videoId: videoReviewId,
        timestampNotes: [
          { seconds: 65, note: '副歌注意强弱对比' },
          { seconds: 8, note: '起拍很稳' },
        ],
      }),
    })
    assert.equal(notesOnlyRes.status, 200)
    const notesOnlyBody = await notesOnlyRes.json()
    assert.equal(notesOnlyBody.video.teacherComment, '[0:08] 起拍很稳\n[1:05] 副歌注意强弱对比')
    assert.equal(notesOnlyBody.video.teacherTimestampNotes.length, 2)
  } finally {
    await close()
  }
})
