/**
 * P6 技能树服务端:三态分层(本曲涉及/练习中/已掌握)、练习证据计数、
 * Kimi 建议确认升级发奖(3 首不同曲谱/级,降级不重复发)、组合技能前置、用户隔离。
 * 边界(规格 2.1 / 计划 P6):计时只证明练习时长;和弦/弦号/品位/扫弦方向为「待确认」。
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { openDatabase } from './db.mjs'
import { SKILL_IDS } from './skills-catalog.mjs'

const TEACHER_TECHNIQUE_IDS = ['single-note', 'open-string', 'string-change', 'chord', 'chord-change', 'down-strum', 'up-strum', 'melody-flow', 'rhythm-flow']

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

function call(base, method, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

async function registerStudent(db, base, username) {
  const res = await call(base, 'POST', '/api/v1/auth/register', null, { username, password: 'secret66', displayName: username })
  assert.equal(res.status, 201)
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], userId: db.prepare('SELECT id FROM users WHERE username = ?').get(username).id }
}

async function createScore(base, cookie, title, draft, key) {
  const res = await call(base, 'POST', '/api/v1/scores', cookie, { title, scoreKey: `key-${title}`, sourcePath: 'test', draft, makeCurrent: true }, key)
  assert.equal(res.status, 201, `创建曲谱失败: ${title}`)
  return (await res.json()).score
}

/** 播种 Kimi 视频建议(本阶段由测试直接写入;正式由视频分析流程写入)。 */
function insertSuggestion(db, userId, techniqueId, scoreId, modelVersion = 'kimi-k3-2026.01') {
  db.prepare(`
    INSERT INTO skill_evidence(id, user_id, technique_id, score_id, evidence_type, stage, model_version, teacher_id, created_at)
    VALUES(?, ?, ?, ?, 'kimi-video', 'suggestion', ?, NULL, ?)
  `).run(crypto.randomUUID(), userId, techniqueId, scoreId, modelVersion, new Date().toISOString())
}

/** 播种老师评级(routes-teacher 的等价写入,带显式时间保证「最新」有序)。 */
function insertRating(db, studentId, techniqueId, tier, ratedAt = new Date().toISOString()) {
  db.prepare('INSERT INTO ratings(id, student_id, teacher_id, technique_id, tier, note, rated_at) VALUES(?, ?, ?, ?, ?, NULL, ?)')
    .run(crypto.randomUUID(), studentId, 'teacher-seed', techniqueId, tier, ratedAt)
}

function skillOf(body, id) {
  return body.skills.find((skill) => skill.id === id)
}

/* 旋律草稿:单音(含空弦、跨弦)→ single-note / open-string / string-change */
const MELODY_DRAFT = {
  events: [
    { bar: 1, beat: 1, kind: 'note', strings: [2], frets: [0], reviewState: 'confirmed' },
    { bar: 1, beat: 2, kind: 'note', strings: [3], frets: [2], reviewState: 'confirmed' },
    { bar: 2, beat: 1, kind: 'note', strings: [3], frets: [2], reviewState: 'confirmed' },
  ],
}

/* 和弦草稿:C→G 换和弦 + 下/上扫 → chord / chord-change / down-strum / up-strum */
const CHORD_DRAFT = {
  events: [
    { bar: 1, beat: 1, kind: 'chord', chord: 'C', reviewState: 'confirmed' },
    { bar: 1, beat: 3, kind: 'strum', strumDirection: 'down', reviewState: 'confirmed' },
    { bar: 2, beat: 1, kind: 'chord', chord: 'G', reviewState: 'confirmed' },
    { bar: 2, beat: 3, kind: 'strum', strumDirection: 'up', reviewState: 'confirmed' },
  ],
}

test('未登录:三个技能接口一律 401', async () => {
  const { server, base } = await startServer()
  try {
    assert.equal((await call(base, 'GET', '/api/v1/skills', null)).status, 401)
    assert.equal((await call(base, 'POST', '/api/v1/skills/chord/practice-evidence', null, {}, 'k1')).status, 401)
    assert.equal((await call(base, 'POST', '/api/v1/skills/chord/confirm', null, { scoreId: 'x', source: 'kimi-video' }, 'k2')).status, 401)
  } finally {
    server.close()
  }
})

test('技能目录与老师端 TECHNIQUE_IDS 对拍;空状态:全部未涉及/未练习/未掌握', async () => {
  const { db, server, base } = await startServer()
  try {
    assert.deepEqual([...SKILL_IDS].sort(), [...TEACHER_TECHNIQUE_IDS].sort(), '技能目录必须与老师端 9 个技能一致')
    const { cookie } = await registerStudent(db, base, 'empty')
    const res = await call(base, 'GET', '/api/v1/skills', cookie)
    assert.equal(res.status, 200)
    const body = await res.json()
    assert.equal(body.skills.length, 9)
    assert.equal(body.currentScore, null)
    for (const skill of body.skills) {
      assert.equal(skill.state, 'none')
      assert.deepEqual([skill.involved, skill.practicing, skill.mastered], [false, false, false])
      assert.equal(skill.tier, null)
      assert.equal(skill.practice.count, 0)
      assert.equal(skill.lastEvidence, null)
      assert.equal(skill.nextTier.tier, 'D', '无等级时下一级是 D')
    }
    // 边界:和弦/扫弦类「待确认」,不输出假装精确的数值;单音/旋律衔接允许视频建议
    assert.equal(skillOf(body, 'chord').verification, 'pending-confirm')
    assert.equal(skillOf(body, 'down-strum').verification, 'pending-confirm')
    assert.equal(skillOf(body, 'up-strum').verification, 'pending-confirm')
    assert.equal(skillOf(body, 'single-note').verification, 'video-verifiable')
    // 组合技能定义自洽
    assert.equal(skillOf(body, 'melody-flow').isComposite, true)
    assert.deepEqual(
      skillOf(body, 'melody-flow').prerequisites.map((row) => [row.id, row.minTier, row.satisfied]),
      [['single-note', 'C', false], ['string-change', 'C', false]],
    )
    assert.equal(skillOf(body, 'chord-change').prerequisites[0].id, 'chord')
  } finally {
    server.close()
  }
})

test('本曲涉及:由当前曲谱草稿推出技巧候选,候选不等于掌握', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie } = await registerStudent(db, base, 'involved')
    await createScore(base, cookie, '旋律曲', MELODY_DRAFT, 'score-melody')
    const body = await (await call(base, 'GET', '/api/v1/skills', cookie)).json()

    assert.deepEqual(body.currentScore.techniqueCandidates, ['single-note', 'open-string', 'string-change'])
    for (const id of ['single-note', 'open-string', 'string-change']) {
      const skill = skillOf(body, id)
      assert.equal(skill.involved, true)
      assert.equal(skill.state, 'involved')
      assert.equal(skill.mastered, false, '候选不代表已掌握')
      assert.equal(skill.tier, null)
    }
    assert.equal(skillOf(body, 'chord').involved, false, '草稿没有的技能不涉及')
  } finally {
    server.close()
  }
})

test('草稿显式 techniques 数组优先,未知技能 id 被过滤', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie } = await registerStudent(db, base, 'explicit')
    await createScore(base, cookie, '显式候选', { techniques: ['chord', 'not-a-skill'] }, 'score-explicit')
    const body = await (await call(base, 'GET', '/api/v1/skills', cookie)).json()
    assert.deepEqual(body.currentScore.techniqueCandidates, ['chord'])
    assert.equal(skillOf(body, 'chord').involved, true)
    assert.equal(skillOf(body, 'single-note').involved, false)
  } finally {
    server.close()
  }
})

test('P3 已确认识谱摘要的 techniqueCandidates 会成为当前曲目涉及技能', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie } = await registerStudent(db, base, 'p3-candidates')
    await createScore(base, cookie, '已确认识谱', {
      status: 'confirmed', source: 'kimi', techniqueCandidates: ['single-note', 'not-a-skill'], tabEvents: [],
    }, 'score-p3-candidates')
    const body = await (await call(base, 'GET', '/api/v1/skills', cookie)).json()
    assert.deepEqual(body.currentScore.techniqueCandidates, ['single-note'])
    assert.equal(skillOf(body, 'single-note').state, 'involved')
  } finally {
    server.close()
  }
})

test('兼容旧版中文技巧摘要:仅按曲谱证据恢复稳定技能 ID', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie } = await registerStudent(db, base, 'legacy-labels')
    await createScore(base, cookie, '旧版欢乐颂', {
      status: 'confirmed', source: 'kimi',
      measures: ['旋律依次为0、0、1、3，低音伴奏含3品及空弦', '旋律从空弦开始，低音含2品'],
      techniqueCandidates: ['分解和弦', '指弹', '延音'], tabEvents: [],
    }, 'score-legacy-labels')
    const body = await (await call(base, 'GET', '/api/v1/skills', cookie)).json()
    assert.deepEqual(body.currentScore.techniqueCandidates, ['single-note', 'open-string', 'string-change'])
    assert.equal(skillOf(body, 'chord').involved, false, '旧标签“分解和弦”没有明确和弦结构时不误判')
  } finally {
    server.close()
  }
})

test('练习中:涉及该技能的曲谱上的练习会话计入次数与分钟,无关曲谱不计', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie } = await registerStudent(db, base, 'practice')
    const melody = await createScore(base, cookie, '旋律曲', MELODY_DRAFT, 'score-p1')
    const chord = await createScore(base, cookie, '和弦曲', CHORD_DRAFT, 'score-p2')

    const session = (seconds, scoreId, hour, key) => call(base, 'POST', '/api/v1/practice-sessions', cookie, {
      seconds, scoreId, source: 'timer',
      startedAt: `2026-09-13T0${hour}:00:00.000Z`, endedAt: `2026-09-13T0${hour}:${String(Math.floor(seconds / 60)).padStart(2, '0')}:00.000Z`,
    }, key)
    assert.equal((await session(300, melody.id, 1, 'ps-1')).status, 201)
    assert.equal((await session(600, melody.id, 2, 'ps-2')).status, 201)
    assert.equal((await session(300, chord.id, 3, 'ps-3')).status, 201)
    assert.equal((await session(300, null, 4, 'ps-4')).status, 201, '无曲谱的自由练习不计入任何技能')

    const body = await (await call(base, 'GET', '/api/v1/skills', cookie)).json()
    const single = skillOf(body, 'single-note')
    assert.equal(single.practicing, true)
    assert.deepEqual(
      { count: single.practice.count, sessionCount: single.practice.sessionCount, minutes: single.practice.minutes },
      { count: 2, sessionCount: 2, minutes: 15 },
      '900 秒 = 15 分钟,只证明练习时长',
    )
    assert.equal(single.mastered, false, '只练过不等于掌握')
    const chordSkill = skillOf(body, 'chord')
    assert.equal(chordSkill.practice.sessionCount, 1)
    assert.equal(chordSkill.practice.minutes, 5)
  } finally {
    server.close()
  }
})

test('practice-evidence:计数入「练习中」,幂等重放不翻倍,缺 Idempotency-Key 400', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await registerStudent(db, base, 'evidence')
    const score = await createScore(base, cookie, '旋律曲', MELODY_DRAFT, 'score-e1')

    assert.equal((await call(base, 'POST', '/api/v1/skills/single-note/practice-evidence', cookie, { scoreId: score.id })).status, 400, '缺 Idempotency-Key')

    const first = await call(base, 'POST', '/api/v1/skills/single-note/practice-evidence', cookie, { scoreId: score.id }, 'pe-1')
    assert.equal(first.status, 201)
    const firstBody = await first.json()
    assert.equal(firstBody.evidence.type, 'self-practice')
    assert.equal(firstBody.practice.evidenceCount, 1)
    assert.equal(firstBody.practice.count, 1)

    const replay = await call(base, 'POST', '/api/v1/skills/single-note/practice-evidence', cookie, { scoreId: score.id }, 'pe-1')
    assert.equal(replay.status, 201)
    assert.deepEqual(await replay.json(), firstBody, '重放返回首次相同响应')
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM skill_evidence WHERE user_id = ? AND evidence_type = 'self-practice'").get(userId).n,
      1, '重放不重复落库',
    )

    const second = await call(base, 'POST', '/api/v1/skills/single-note/practice-evidence', cookie, {}, 'pe-2')
    assert.equal(second.status, 201, 'scoreId 可省略')
    assert.equal((await second.json()).practice.count, 2)

    const body = await (await call(base, 'GET', '/api/v1/skills', cookie)).json()
    assert.equal(skillOf(body, 'single-note').practicing, true)
    assert.equal(skillOf(body, 'single-note').practice.evidenceCount, 2)
  } finally {
    server.close()
  }
})

test('practice-evidence 边界:未知技能 404;他人曲谱 404', async () => {
  const { db, server, base } = await startServer()
  try {
    const a = await registerStudent(db, base, 'owner-a')
    const b = await registerStudent(db, base, 'owner-b')
    const score = await createScore(base, a.cookie, 'A 的曲谱', MELODY_DRAFT, 'score-oa')

    assert.equal((await call(base, 'POST', '/api/v1/skills/not-a-skill/practice-evidence', a.cookie, {}, 'pe-x')).status, 404)
    const stolen = await call(base, 'POST', '/api/v1/skills/chord/practice-evidence', b.cookie, { scoreId: score.id }, 'pe-y')
    assert.equal(stolen.status, 404, 'B 不能给 A 的曲谱记练习证据')
  } finally {
    server.close()
  }
})

test('confirm 边界:无 Kimi 建议 409;source 非法 400;缺 scoreId 400;未知技能/他人曲谱 404', async () => {
  const { db, server, base } = await startServer()
  try {
    const a = await registerStudent(db, base, 'confirm-a')
    const b = await registerStudent(db, base, 'confirm-b')
    const score = await createScore(base, a.cookie, '旋律曲', MELODY_DRAFT, 'score-c1')

    assert.equal(
      (await call(base, 'POST', '/api/v1/skills/single-note/confirm', a.cookie, { scoreId: score.id, source: 'self' }, 'cf-bad-src')).status,
      400, 'source 只接受 kimi-video',
    )
    assert.equal(
      (await call(base, 'POST', '/api/v1/skills/single-note/confirm', a.cookie, { source: 'kimi-video' }, 'cf-no-score')).status,
      400, '缺 scoreId',
    )
    assert.equal(
      (await call(base, 'POST', '/api/v1/skills/not-a-skill/confirm', a.cookie, { scoreId: score.id, source: 'kimi-video' }, 'cf-bad-skill')).status,
      404,
    )
    assert.equal(
      (await call(base, 'POST', '/api/v1/skills/single-note/confirm', b.cookie, { scoreId: score.id, source: 'kimi-video' }, 'cf-stolen')).status,
      404, 'B 不能确认 A 的曲谱',
    )
    assert.equal(
      (await call(base, 'POST', '/api/v1/skills/single-note/confirm', a.cookie, { scoreId: score.id, source: 'kimi-video' }, 'cf-no-sugg')).status,
      409, '没有 Kimi 建议不能确认',
    )
  } finally {
    server.close()
  }
})

test('confirm 成功:确认证据沿用建议的模型版本、teacher 为空,写入审计', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await registerStudent(db, base, 'confirm-ok')
    const score = await createScore(base, cookie, '旋律曲', MELODY_DRAFT, 'score-ok')
    insertSuggestion(db, userId, 'single-note', score.id, 'kimi-k3-2026.01')

    const res = await call(base, 'POST', '/api/v1/skills/single-note/confirm', cookie, { scoreId: score.id, source: 'kimi-video' }, 'cf-ok')
    assert.equal(res.status, 201)
    const body = await res.json()
    assert.equal(body.confirm.alreadyConfirmed, false)
    assert.equal(body.confirm.confirmedScores, 1)
    assert.equal(body.awarded, null, '未满 3 首不升级')
    assert.equal(body.skill.mastered, false)
    assert.equal(body.skill.selfTier, null)

    const row = db.prepare(`
      SELECT * FROM skill_evidence WHERE user_id = ? AND technique_id = 'single-note' AND stage = 'confirmed'
    `).get(userId)
    assert.ok(row, '确认证据落库')
    assert.equal(row.score_id, score.id, '升级凭据含曲谱 ID')
    assert.equal(row.model_version, 'kimi-k3-2026.01', '沿用建议行的 Kimi 模型版本')
    assert.equal(row.teacher_id, null, '用户确认没有老师 ID')
    assert.ok(row.created_at, '确认时间落库')
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE actor_user_id = ? AND action = 'skill.confirm'").get(userId).n,
      1, '确认写审计',
    )
  } finally {
    server.close()
  }
})

test('3 首不同曲谱确认升 D 发奖;重复确认同曲不重复计数/发奖;幂等重放响应一致', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await registerStudent(db, base, 'upgrade-d')
    const scores = []
    for (const [index, title] of ['曲一', '曲二', '曲三'].entries()) {
      const score = await createScore(base, cookie, title, MELODY_DRAFT, `score-upd-${index}`)
      insertSuggestion(db, userId, 'single-note', score.id)
      scores.push(score)
    }

    const first = await call(base, 'POST', '/api/v1/skills/single-note/confirm', cookie, { scoreId: scores[0].id, source: 'kimi-video' }, 'up-1')
    assert.equal((await first.json()).awarded, null)
    const second = await call(base, 'POST', '/api/v1/skills/single-note/confirm', cookie, { scoreId: scores[1].id, source: 'kimi-video' }, 'up-2')
    assert.equal((await second.json()).awarded, null)

    const third = await call(base, 'POST', '/api/v1/skills/single-note/confirm', cookie, { scoreId: scores[2].id, source: 'kimi-video' }, 'up-3')
    const thirdBody = await third.json()
    assert.deepEqual(thirdBody.awarded, { tier: 'D', points: 50, referenceId: 'skill:single-note:D' }, '第 3 首确认升 D 并发奖')
    assert.equal(thirdBody.skill.mastered, true)
    assert.equal(thirdBody.skill.tier, 'D')
    assert.equal(thirdBody.skill.nextTier.tier, 'C')
    assert.equal(thirdBody.skill.nextTier.selfPath.remaining, 3)

    // 幂等重放:响应与首次完全一致
    const replay = await call(base, 'POST', '/api/v1/skills/single-note/confirm', cookie, { scoreId: scores[2].id, source: 'kimi-video' }, 'up-3')
    assert.deepEqual(await replay.json(), thirdBody)

    // 重复确认同一首(新幂等键):alreadyConfirmed,不计数、不发奖
    const dup = await call(base, 'POST', '/api/v1/skills/single-note/confirm', cookie, { scoreId: scores[0].id, source: 'kimi-video' }, 'up-1-again')
    assert.equal(dup.status, 200)
    const dupBody = await dup.json()
    assert.equal(dupBody.confirm.alreadyConfirmed, true)
    assert.equal(dupBody.confirm.confirmedScores, 3, '同一首不重复计数')
    assert.equal(dupBody.awarded, null)

    const ledger = db.prepare("SELECT * FROM point_ledger WHERE user_id = ? AND type = 'skill-upgrade'").all(userId)
    assert.equal(ledger.length, 1)
    assert.equal(ledger[0].reference_id, 'skill:single-note:D')
    assert.equal(ledger[0].amount, 50)
  } finally {
    server.close()
  }
})

test('6 首升 C;老师降级后等级取较高者不回退,同级奖励不重复;9 首升 B', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await registerStudent(db, base, 'upgrade-c')
    for (let index = 1; index <= 6; index += 1) {
      const score = await createScore(base, cookie, `曲${index}`, MELODY_DRAFT, `score-u${index}`)
      insertSuggestion(db, userId, 'single-note', score.id)
      const res = await call(base, 'POST', '/api/v1/skills/single-note/confirm', cookie, { scoreId: score.id, source: 'kimi-video' }, `up-c${index}`)
      const body = await res.json()
      if (index === 3) assert.equal(body.awarded.tier, 'D')
      if (index === 6) assert.deepEqual(body.awarded, { tier: 'C', points: 80, referenceId: 'skill:single-note:C' }, '第 6 首升 C')
      if (index !== 3 && index !== 6) assert.equal(body.awarded, null)
    }

    // 老师降级:最新评级 D(时间早于确认证据)。技能等级取老师/自助较高者,不回退;降级不发奖也不扣奖
    insertRating(db, userId, 'single-note', 'D', '2026-09-13T01:00:00.000Z')
    const body = await (await call(base, 'GET', '/api/v1/skills', cookie)).json()
    const skill = skillOf(body, 'single-note')
    assert.equal(skill.tier, 'C', '老师降级不影响自助已达成的等级')
    assert.equal(skill.teacherTier, 'D')
    assert.equal(skill.selfTier, 'C')
    assert.equal(skill.mastered, true)
    assert.equal(skill.lastEvidence.type, 'kimi-video', '最近证据仍是确认记录(时间晚于播种的旧评级)')

    // 再确认新曲(7、8):未到下一级边界,不发奖;同级奖励不会因任何重试重复
    for (const index of [7, 8]) {
      const score = await createScore(base, cookie, `曲${index}`, MELODY_DRAFT, `score-u${index}`)
      insertSuggestion(db, userId, 'single-note', score.id)
      const res = await call(base, 'POST', '/api/v1/skills/single-note/confirm', cookie, { scoreId: score.id, source: 'kimi-video' }, `up-c${index}`)
      assert.equal((await res.json()).awarded, null)
    }
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'skill-upgrade'").get(userId).n,
      2, 'D/C 各发一次,不重复',
    )

    // 第 9 首升 B;point_ledger 唯一约束保证 skill:single-note:B 只发一次
    const score9 = await createScore(base, cookie, '曲9', MELODY_DRAFT, 'score-u9')
    insertSuggestion(db, userId, 'single-note', score9.id)
    const ninth = await call(base, 'POST', '/api/v1/skills/single-note/confirm', cookie, { scoreId: score9.id, source: 'kimi-video' }, 'up-c9')
    assert.deepEqual((await ninth.json()).awarded, { tier: 'B', points: 120, referenceId: 'skill:single-note:B' })
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'skill-upgrade'").get(userId).n,
      3,
    )
  } finally {
    server.close()
  }
})

test('组合技能:前置技能等级不足 409 并列出缺项;前置达标后确认成功', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await registerStudent(db, base, 'composite')
    const rhythmScore = await createScore(base, cookie, '扫弦曲', CHORD_DRAFT, 'score-rhythm')
    insertSuggestion(db, userId, 'rhythm-flow', rhythmScore.id)

    const blocked = await call(base, 'POST', '/api/v1/skills/rhythm-flow/confirm', cookie, { scoreId: rhythmScore.id, source: 'kimi-video' }, 'cf-rhythm')
    assert.equal(blocked.status, 409)
    const blockedBody = await blocked.json()
    assert.equal(blockedBody.error, '前置技能等级不足')
    assert.deepEqual(
      blockedBody.prerequisites.map((row) => [row.id, row.minTier, row.currentTier]),
      [['down-strum', 'C', null], ['up-strum', 'C', null]],
      '409 响应列出未达标前置',
    )
    assert.equal(
      db.prepare("SELECT COUNT(*) AS n FROM skill_evidence WHERE user_id = ? AND stage = 'confirmed'").get(userId).n,
      0, '前置不足不落确认证据',
    )

    // 老师把 down-strum / up-strum 评到 C 后放行
    insertRating(db, userId, 'down-strum', 'C', '2026-09-13T01:00:00.000Z')
    insertRating(db, userId, 'up-strum', 'C', '2026-09-13T01:01:00.000Z')
    const ok = await call(base, 'POST', '/api/v1/skills/rhythm-flow/confirm', cookie, { scoreId: rhythmScore.id, source: 'kimi-video' }, 'cf-rhythm-2')
    assert.equal(ok.status, 201)
    assert.equal((await ok.json()).confirm.confirmedScores, 1)

    // chord-change(非组合但带前置):chord 未到 C 也 409
    const chordScore = await createScore(base, cookie, '和弦曲', CHORD_DRAFT, 'score-cc')
    insertSuggestion(db, userId, 'chord-change', chordScore.id)
    const blockedCc = await call(base, 'POST', '/api/v1/skills/chord-change/confirm', cookie, { scoreId: chordScore.id, source: 'kimi-video' }, 'cf-cc')
    assert.equal(blockedCc.status, 409)
    insertRating(db, userId, 'chord', 'C', '2026-09-13T01:02:00.000Z')
    assert.equal(
      (await call(base, 'POST', '/api/v1/skills/chord-change/confirm', cookie, { scoreId: chordScore.id, source: 'kimi-video' }, 'cf-cc-2')).status,
      201,
    )
  } finally {
    server.close()
  }
})

test('老师评级直接点亮已掌握:最近证据为老师评级,下一等级条件正确', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await registerStudent(db, base, 'teacher-master')
    await createScore(base, cookie, '和弦曲', CHORD_DRAFT, 'score-tm')
    insertRating(db, userId, 'chord', 'B', '2026-09-13T01:00:00.000Z')

    const body = await (await call(base, 'GET', '/api/v1/skills', cookie)).json()
    const chord = skillOf(body, 'chord')
    assert.equal(chord.mastered, true)
    assert.equal(chord.state, 'mastered')
    assert.equal(chord.tier, 'B')
    assert.equal(chord.teacherTier, 'B')
    assert.equal(chord.selfTier, null)
    assert.equal(chord.lastEvidence.type, 'teacher')
    assert.equal(chord.lastEvidence.teacherId, 'teacher-seed')
    assert.equal(chord.lastEvidence.tier, 'B')
    assert.equal(chord.nextTier.tier, 'A')
    // 前置视角:chord B 满足 chord-change 的 chord>=C
    assert.equal(skillOf(body, 'chord-change').prerequisitesMet, true)
  } finally {
    server.close()
  }
})

test('Kimi 路径与老师路径取较高等级;S 级封顶后 nextTier 为 null', async () => {
  const { db, server, base } = await startServer()
  try {
    const { cookie, userId } = await registerStudent(db, base, 'max-tier')
    await createScore(base, cookie, '旋律曲', MELODY_DRAFT, 'score-mt')
    insertRating(db, userId, 'single-note', 'S', '2026-09-13T01:00:00.000Z')

    const body = await (await call(base, 'GET', '/api/v1/skills', cookie)).json()
    const skill = skillOf(body, 'single-note')
    assert.equal(skill.tier, 'S')
    assert.equal(skill.nextTier, null, 'S 已是最高级')
  } finally {
    server.close()
  }
})

test('用户隔离:A 的涉及/练习/确认/评级不影响 B 的技能状态', async () => {
  const { db, server, base } = await startServer()
  try {
    const a = await registerStudent(db, base, 'iso-a')
    const b = await registerStudent(db, base, 'iso-b')

    const score = await createScore(base, a.cookie, 'A 的旋律曲', MELODY_DRAFT, 'score-iso')
    insertSuggestion(db, a.userId, 'single-note', score.id)
    await call(base, 'POST', '/api/v1/skills/single-note/practice-evidence', a.cookie, { scoreId: score.id }, 'iso-pe')
    await call(base, 'POST', '/api/v1/skills/single-note/confirm', a.cookie, { scoreId: score.id, source: 'kimi-video' }, 'iso-cf')
    insertRating(db, a.userId, 'chord', 'A', '2026-09-13T01:00:00.000Z')

    const bBody = await (await call(base, 'GET', '/api/v1/skills', b.cookie)).json()
    assert.equal(bBody.currentScore, null)
    for (const skill of bBody.skills) {
      assert.equal(skill.state, 'none', `B 的 ${skill.id} 不受 A 影响`)
      assert.equal(skill.tier, null)
      assert.equal(skill.practice.count, 0)
      assert.equal(skill.lastEvidence, null)
    }
    // A 自己的状态正常
    const aBody = await (await call(base, 'GET', '/api/v1/skills', a.cookie)).json()
    assert.equal(skillOf(aBody, 'single-note').practicing, true)
    assert.equal(skillOf(aBody, 'single-note').confirm, undefined)
    assert.equal(skillOf(aBody, 'chord').tier, 'A')
  } finally {
    server.close()
  }
})
