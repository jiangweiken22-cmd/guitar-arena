import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { Readable } from 'node:stream'
import { DatabaseSync } from 'node:sqlite'
import { test } from 'node:test'
import { createSession } from './auth.mjs'
import { openDatabase, nowIso } from './db.mjs'
import { learnerRoutes, teacherRoutes } from './routes-teacher.mjs'
import { SKILL_BY_ID, SKILL_TREE } from './skills-catalog.mjs'

process.env.TINGXIAN_CONFIG_SECRET ??= 'test-only-antigravity-secret-at-least-32-characters'

function fixture(context) {
  const db = openDatabase(':memory:')
  context.after(() => db.close())
  const tokens = new Map()
  function user(id, role = 'learner', status = 'active') {
    const now = nowIso()
    db.prepare('INSERT INTO users VALUES(?, ?, ?, ?, ?, ?, ?, ?)').run(id, id, 'unused', `name-${id}`, role === 'learner' ? 'student' : role, status, now, now)
    db.prepare('INSERT INTO user_roles VALUES(?, ?)').run(id, role)
    if (role === 'learner') db.prepare('INSERT INTO learner_profiles(user_id, daily_goal_minutes, timezone, created_at, updated_at) VALUES(?, 30, ?, ?, ?)').run(id, 'Asia/Shanghai', now, now)
    tokens.set(id, createSession(db, id))
  }
  function bind(teacherId, studentId) {
    db.prepare("INSERT INTO teacher_students VALUES(?, ?, 'active', ?, NULL)").run(teacherId, studentId, nowIso())
  }
  async function call(userId, method, routePath, body = {}, query = '', headers = {}, database = db) {
    const route = [...teacherRoutes, ...learnerRoutes].find((entry) => entry.method === method && entry.path === routePath)
    assert.ok(route, `${method} ${routePath} exported`)
    const req = Readable.from([Buffer.from(JSON.stringify(body))])
    req.headers = { cookie: `tingxian_sid=${tokens.get(userId)}`, ...headers }
    req.method = method
    req.url = routePath + query
    let status
    let response
    const res = { writeHead(value) { status = value }, end(value) { response = JSON.parse(value) } }
    try { await route.handler(database, req, res, new URL(`http://localhost${req.url}`), {}) }
    catch (error) { if (!error.status) throw error; status = error.status; response = { error: error.message } }
    return { status, body: response }
  }
  user('teacher', 'teacher'); user('other-teacher', 'teacher'); user('student'); user('other-student'); user('admin', 'admin')
  bind('teacher', 'student'); bind('other-teacher', 'other-student')
  return { db, user, bind, call }
}

test('messages round trip without idempotency header, unread todos and learner read', async (context) => {
  const { call } = fixture(context)
  const sent = await call('student', 'POST', '/api/v1/messages', { content: '  今日练习  ', refType: 'praise' })
  assert.equal(sent.status, 201)
  assert.equal(sent.body.message.content, '今日练习')
  assert.equal(sent.body.message.teacherId, 'teacher')
  assert.equal(sent.body.message.senderRole, 'learner')
  const threads = await call('teacher', 'GET', '/api/v1/messages')
  assert.equal(threads.body.totalUnread, 1)
  assert.equal(threads.body.threads[0].lastMessage, '今日练习')
  const todos = await call('teacher', 'GET', '/api/v1/teacher/todos')
  assert.equal(todos.body.unreadMessages, 1)
  assert.equal(todos.body.unreadMessageThreads[0].lastContent, '今日练习')
  const detail = await call('teacher', 'GET', '/api/v1/messages', {}, '?studentId=student')
  assert.equal(detail.body.student.displayName, 'name-student')
  assert.equal(detail.body.unreadCount, 1)
  assert.equal((await call('teacher', 'POST', '/api/v1/messages/read', { studentId: 'student' })).body.marked, 1)
  assert.equal((await call('teacher', 'POST', '/api/v1/messages', { studentId: 'student', content: '继续加油' })).status, 201)
  const incoming = await call('student', 'GET', '/api/v1/messages')
  assert.equal(incoming.body.teachers[0].username, 'teacher')
  assert.equal(incoming.body.unreadCount, 1)
  assert.equal(incoming.body.messages.length, 2)
  const read = await call('student', 'POST', '/api/v1/messages/read', {})
  assert.deepEqual(read.body, { marked: 1, unreadCount: 0 })
  assert.equal((await call('student', 'GET', '/api/v1/messages')).body.unreadCount, 0)
  assert.equal((await call('teacher', 'GET', '/api/v1/teacher/todos')).body.unreadMessages, 0)
})

test('message validation, optional idempotency and tenant isolation', async (context) => {
  const { call, user, db } = fixture(context)
  const headers = { 'idempotency-key': crypto.randomUUID() }
  const body = { content: '消息' }
  const first = await call('student', 'POST', '/api/v1/messages', body, '', headers)
  assert.equal(first.status, 201)
  assert.deepEqual(await call('student', 'POST', '/api/v1/messages', body, '', headers), first)
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM teacher_student_messages').get().n, 1)
  assert.equal((await call('student', 'POST', '/api/v1/messages', { content: '异体' }, '', headers)).status, 409)
  for (const content of ['', ' ', 'x'.repeat(501), 123]) assert.equal((await call('student', 'POST', '/api/v1/messages', { content })).status, 400)
  assert.equal((await call('student', 'POST', '/api/v1/messages', { content: '消息', refType: 'bad' })).status, 400)
  assert.equal((await call('student', 'POST', '/api/v1/messages', { content: '消息', teacherId: 'other-teacher' })).status, 403)
  assert.equal((await call('other-teacher', 'GET', '/api/v1/messages', {}, '?studentId=student')).status, 404)
  assert.equal((await call('other-student', 'POST', '/api/v1/messages/read', { studentId: 'student', teacherId: 'teacher' })).status, 403)
  user('unbound')
  assert.deepEqual((await call('unbound', 'POST', '/api/v1/messages', body)).body, { error: '尚未绑定指导老师，请联系老师或管理员绑定后再留言' })
  assert.equal((await call('unbound', 'POST', '/api/v1/messages', body)).status, 409)
  assert.equal((await call('admin', 'GET', '/api/v1/messages', {}, '?studentId=student')).body.messages.length, 1)
  assert.equal((await call('admin', 'POST', '/api/v1/messages', { studentId: 'student', content: '管理员留言' })).status, 201)
  assert.equal((await call('student', 'GET', '/api/v1/messages')).body.unreadCount, 1)
  assert.equal((await call('admin', 'GET', '/api/v1/teacher/todos')).body.unreadMessages, 1)
  assert.equal((await call('admin', 'POST', '/api/v1/messages/read', { studentId: 'student' })).body.marked, 1)
  assert.equal((await call('student', 'POST', '/api/v1/messages/read', { teacherId: 'teacher' })).body.marked, 1)
})

test('reference video list filters tenants and rejects unsafe legacy paths', async (context) => {
  const { db, call } = fixture(context)
  for (const teacherId of ['teacher', 'other-teacher', null]) {
    db.prepare('INSERT INTO reference_videos VALUES(?, ?, ?, ?, ?, ?)').run(teacherId || 'public', teacherId, 'single-note', '示范', `/media/reference-videos/${teacherId || 'public'}/demo.mp4`, nowIso())
  }
  for (const id of ['student', 'teacher']) {
    const rows = (await call(id, 'GET', '/api/v1/reference-videos')).body.referenceVideos
    assert.deepEqual(rows.map((row) => row.id).sort(), ['public', 'teacher'])
    assert.equal((await call(id, 'GET', '/api/v1/reference-videos', {}, '?techniqueId=single-note')).body.referenceVideos.length, 2)
  }
  assert.equal((await call('admin', 'GET', '/api/v1/reference-videos')).body.referenceVideos.length, 3)
  for (const filePath of ['../bad.mp4', 'http://evil/video.mp4', 'javascript:bad', '/tmp/bad.mp4', '/media/reference-videos/other-teacher/demo.mp4', 'reference-videos/teacher/%2e%2e/bad.mp4']) {
    assert.equal((await call('teacher', 'POST', '/api/v1/teacher/reference-videos', { title: '示范', techniqueId: 'single-note', filePath }, '', { 'idempotency-key': crypto.randomUUID() })).status, 400)
  }
  assert.equal((await call('teacher', 'POST', '/api/v1/teacher/reference-videos', { title: '示范', techniqueId: 'single-note', filePath: '/media/reference-videos/teacher/demo.mp4' }, '', { 'idempotency-key': crypto.randomUUID() })).status, 201)
  db.prepare("UPDATE teacher_students SET revoked_at = ? WHERE student_id = 'student'").run(nowIso())
  assert.deepEqual((await call('student', 'GET', '/api/v1/reference-videos')).body.referenceVideos.map((row) => row.id), ['public'])
})

test('accessible students exclude nonactive accounts for teacher and admin', async (context) => {
  const { call, user, bind } = fixture(context)
  for (const status of ['disabled', 'deleted', 'pending']) { user(status, 'learner', status); bind('teacher', status) }
  assert.deepEqual((await call('teacher', 'GET', '/api/v1/teacher/students')).body.students.map((row) => row.id), ['student'])
  assert.equal((await call('admin', 'GET', '/api/v1/teacher/students')).body.students.length, 2)
})

test('rating accepts all 62 tree skills plus legacy nine IDs', async (context) => {
  const { call } = fixture(context)
  for (const techniqueId of new Set([...SKILL_TREE.map((node) => node.id), ...Object.keys(SKILL_BY_ID)])) {
    const preview = await call('teacher', 'GET', '/api/v1/teacher/ratings/preview', {}, `?studentId=student&techniqueId=${techniqueId}&tier=D`)
    assert.equal(preview.status, 200, techniqueId)
  }
  assert.equal((await call('teacher', 'GET', '/api/v1/teacher/ratings/preview', {}, '?studentId=student&techniqueId=not-a-skill&tier=D')).status, 400)
})

test('post-rating video evidence reopens below S but not stale or self-practice evidence', async (context) => {
  const { db, call } = fixture(context)
  const rate = db.prepare('INSERT INTO ratings VALUES(?, ?, ?, ?, ?, ?, ?)')
  const evidence = db.prepare('INSERT INTO skill_evidence(id, user_id, technique_id, evidence_type, stage, created_at) VALUES(?, ?, ?, ?, ?, ?)')
  for (const [techniqueId, tier] of [['single-note', 'D'], ['chord', 'S'], ['open-string', 'A'], ['chord-change', 'C']]) {
    rate.run(techniqueId, 'student', 'teacher', techniqueId, tier, '', '2026-12-01T00:00:00.000Z')
    evidence.run(techniqueId, 'student', techniqueId, techniqueId === 'chord-change' ? 'self-practice' : 'kimi-video', 'suggestion', techniqueId === 'open-string' ? '2026-11-30T00:00:00.000Z' : '2026-12-02T00:00:00.000Z')
  }
  const todos = await call('teacher', 'GET', '/api/v1/teacher/todos')
  assert.deepEqual(todos.body.techniquesToConfirm.map((row) => row.techniqueId), ['single-note'])
  rate.run('up-rated', 'student', 'teacher', 'up-strum', 'A', '', '2026-12-01T00:00:00.000Z')
  db.prepare(`INSERT INTO scores(id, user_id, title, score_key, source_path, draft_json, version, is_current, created_at, updated_at)
    VALUES('score', 'student', '曲谱', 'c', '', ?, 1, 0, ?, ?)`).run(JSON.stringify({ techniques: ['up-strum'] }), nowIso(), nowIso())
  db.prepare(`INSERT INTO video_reviews(id, user_id, score_id, title, status, created_at, updated_at)
    VALUES('video', 'student', 'score', '新视频', 'submitted', ?, ?)`).run('2026-12-02T00:00:00.000Z', nowIso())
  assert.ok((await call('teacher', 'GET', '/api/v1/teacher/todos')).body.techniquesToConfirm.some((row) => row.techniqueId === 'up-strum'))
  const treeOnly = SKILL_TREE.find((node) => !SKILL_BY_ID[node.id]).id
  db.prepare('UPDATE scores SET draft_json = ? WHERE id = ?').run(JSON.stringify({ techniques: [treeOnly] }), 'score')
  assert.ok((await call('teacher', 'GET', '/api/v1/teacher/todos')).body.techniquesToConfirm.some((row) => row.techniqueId === treeOnly))
})

test('activity batches lookups and applies per-source limits', async (context) => {
  const { db, call } = fixture(context)
  const insert = db.prepare("INSERT INTO assignments(id, student_id, teacher_id, payload_json, status, assigned_at) VALUES(?, 'student', 'teacher', ?, 'pending', ?)")
  for (let index = 0; index < 250; index += 1) insert.run(String(index), JSON.stringify({ text: '任务' }), new Date(Date.UTC(2026, 10, 1, 0, index)).toISOString())
  const queries = []
  const tracked = { prepare(sql) { queries.push(sql); return db.prepare(sql) } }
  const result = await call('teacher', 'GET', '/api/v1/teacher/activity', {}, '?limit=50', {}, tracked)
  assert.equal(result.status, 200)
  assert.equal(result.body.activity.length, 50)
  assert.equal(result.body.activity[0].assignmentId, '249')
  assert.ok(queries.length < 16)
  for (const sql of queries.filter((sql) => /FROM (assignments|ratings|audit_logs a|video_reviews|checkins|practice_sessions p)/.test(sql))) assert.match(sql, /LIMIT 100/)
})

test('db creates adventure/messages schemas and migrates legacy cancelled redemptions idempotently', (context) => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'teacher-db-'))
  context.after(() => fs.rmSync(directory, { recursive: true, force: true }))
  const filename = path.join(directory, 'old.db')
  const old = new DatabaseSync(filename)
  old.exec(`CREATE TABLE family_redemptions(id TEXT PRIMARY KEY, user_id TEXT NOT NULL, gift_id TEXT NOT NULL, gift_name TEXT NOT NULL,
    points INTEGER NOT NULL, status TEXT NOT NULL CHECK(status IN ('pending', 'fulfilled')), created_at TEXT NOT NULL, fulfilled_at TEXT);
    INSERT INTO family_redemptions VALUES('redeem', 'student', 'gift', '家庭礼品', 20, 'pending', '2026-12-01', NULL);
    CREATE TABLE reference_videos(id TEXT PRIMARY KEY, teacher_id TEXT NOT NULL, technique_id TEXT NOT NULL, title TEXT NOT NULL, file_path TEXT NOT NULL, created_at TEXT NOT NULL);`)
  old.close()
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const db = openDatabase(filename)
    try {
      db.prepare("UPDATE family_redemptions SET status = 'cancelled' WHERE id = 'redeem'").run()
      assert.equal(db.prepare("SELECT points FROM family_redemptions WHERE id = 'redeem'").get().points, 20)
      assert.equal(db.prepare('PRAGMA table_info(reference_videos)').all().find((column) => column.name === 'teacher_id').notnull, 0)
      assert.equal(db.prepare('PRAGMA table_info(learner_adventure_state)').all().length, 7)
      assert.ok(db.prepare('PRAGMA table_info(point_ledger)').all().some((column) => column.name === 'reason' && column.type === 'TEXT'))
      const indexes = db.prepare('PRAGMA index_list(teacher_student_messages)').all().map((row) => row.name)
      assert.ok(indexes.includes('idx_tsm_student_created')); assert.ok(indexes.includes('idx_tsm_teacher_unread'))
      assert.ok(db.prepare("SELECT name FROM sqlite_master WHERE name = 'idx_family_redemptions_user'").get())
    } finally { db.close() }
  }
})
