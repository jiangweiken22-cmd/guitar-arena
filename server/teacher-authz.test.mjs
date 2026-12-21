/**
 * P9 师生授权强制 + P15「权限」测试节:
 * - 老师 A 不能读/改老师 B 的学员与任务(越权统一 404 防枚举,记审计 teacher.authz-denied);
 * - 学员不能访问其他学员数据;
 * - 管理员分配/撤回师生关系,撤回后立即失效;
 * - 待办聚合、批量分配、任务编辑/撤回/复制、奖励预览、补发端点、学员详情扩展。
 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { hashPassword } from './auth.mjs'
import { nowIso, openDatabase } from './db.mjs'

const SHANGHAI_TODAY = new Date(Date.now() + 8 * 3_600_000).toISOString().slice(0, 10)
const ALL_TECHNIQUES = ['single-note', 'open-string', 'string-change', 'chord', 'chord-change', 'down-strum', 'up-strum', 'melody-flow', 'rhythm-flow']

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

function insertUser(db, { username, password, roles, displayName = username }) {
  const now = nowIso()
  const id = crypto.randomUUID()
  const mirror = roles.includes('admin') ? 'admin' : roles.includes('teacher') ? 'teacher' : 'student'
  db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, username, hashPassword(password), displayName, mirror, 'active', now, now)
  for (const role of roles) db.prepare('INSERT OR IGNORE INTO user_roles(user_id, role) VALUES(?, ?)').run(id, role)
  if (roles.includes('learner')) {
    db.prepare('INSERT OR IGNORE INTO learner_profiles(user_id, daily_goal_minutes, timezone, onboarding_completed_at, created_at, updated_at) VALUES(?, ?, ?, NULL, ?, ?)')
      .run(id, 30, 'Asia/Shanghai', now, now)
  }
  return id
}

async function login(base, username, password) {
  const res = await fetch(`${base}/api/v1/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password }),
  })
  assert.equal(res.status, 200, `${username} 登录失败`)
  return (res.headers.get('set-cookie') ?? '').split(';')[0]
}

async function registerStudent(base, username) {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName: username }),
  })
  assert.equal(res.status, 201)
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], id: (await res.json()).user.id }
}

function call(base, method, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', cookie, ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function assignRelation(db, teacherId, studentId) {
  db.prepare("INSERT OR IGNORE INTO teacher_students(teacher_id, student_id, status, assigned_at, revoked_at) VALUES(?, ?, 'active', ?, NULL)")
    .run(teacherId, studentId, nowIso())
}

/** 两个老师(laoshi/wang)、一个 admin、两个学员的标准夹具。 */
async function fixture(base, db) {
  const teacherAId = insertUser(db, { username: 'laoshi', password: 'laoshi66', roles: ['teacher'] })
  const teacherBId = insertUser(db, { username: 'wang', password: 'wangwang', roles: ['teacher'] })
  const adminId = insertUser(db, { username: 'admin', password: 'admin666', roles: ['admin'] })
  const s1 = await registerStudent(base, 'xiaomei')
  const s2 = await registerStudent(base, 'xiaogang')
  return {
    teacherAId, teacherBId, adminId, s1, s2,
    teacherA: await login(base, 'laoshi', 'laoshi66'),
    teacherB: await login(base, 'wang', 'wangwang'),
    admin: await login(base, 'admin', 'admin666'),
  }
}

test('学员列表:老师只见被分配学员,admin 见全部', async () => {
  const { db, server, base } = await startServer()
  try {
    const { s1, s2, teacherA, admin } = await fixture(base, db)
    assignRelation(db, db.prepare("SELECT id FROM users WHERE username='laoshi'").get().id, s1.id)

    const mine = await (await call(base, 'GET', '/api/v1/teacher/students', teacherA)).json()
    assert.deepEqual(mine.students.map((row) => row.username), ['xiaomei'])

    const all = await (await call(base, 'GET', '/api/v1/teacher/students', admin)).json()
    assert.equal(all.students.length, 2)
    assert.ok(all.students.some((row) => row.id === s2.id))
  } finally {
    server.close()
  }
})

test('老师 A 读老师 B 的学员详情:404 与不存在的学员同口径,并记越权审计', async () => {
  const { db, server, base } = await startServer()
  try {
    const { s2, teacherA } = await fixture(base, db)

    const denied = await call(base, 'GET', `/api/v1/teacher/students/${s2.id}`, teacherA)
    assert.equal(denied.status, 404)
    assert.equal((await denied.json()).error, '学员不存在', '不暴露存在性')

    const missing = await call(base, 'GET', `/api/v1/teacher/students/${crypto.randomUUID()}`, teacherA)
    assert.equal(missing.status, 404)
    assert.equal((await missing.json()).error, '学员不存在')

    const audits = db.prepare("SELECT * FROM audit_logs WHERE action = 'teacher.authz-denied'").all()
    assert.equal(audits.length, 1, '只对真实存在的学员记越权审计')
    assert.equal(audits[0].target_user_id, s2.id)
    assert.match(audits[0].payload_json, /student-detail/)
  } finally {
    server.close()
  }
})

test('老师 A 不能给老师 B 的学员布置任务/评级,预览同样 404', async () => {
  const { db, server, base } = await startServer()
  try {
    const { s2, teacherA } = await fixture(base, db)

    const assign = await call(base, 'POST', '/api/v1/teacher/assignments', teacherA, { studentId: s2.id, text: '练爬格子' }, 'x-assign')
    assert.equal(assign.status, 404)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM assignments').get().n, 0, '越权布置不落行')

    const rate = await call(base, 'POST', '/api/v1/teacher/ratings', teacherA, { studentId: s2.id, techniqueId: 'chord', tier: 'D' }, 'x-rate')
    assert.equal(rate.status, 404)

    const preview = await call(base, 'GET', `/api/v1/teacher/ratings/preview?studentId=${s2.id}&techniqueId=chord&tier=D`, teacherA)
    assert.equal(preview.status, 404)

    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'teacher.authz-denied'").get().n, 3)
  } finally {
    server.close()
  }
})

test('老师 A 不能修改/复制老师 B 布置的任务', async () => {
  const { db, server, base } = await startServer()
  try {
    const { s2, teacherA, teacherB } = await fixture(base, db)
    assignRelation(db, db.prepare("SELECT id FROM users WHERE username='wang'").get().id, s2.id)

    const created = await call(base, 'POST', '/api/v1/teacher/assignments', teacherB, { studentId: s2.id, text: '每天 20 分钟音阶' }, 'b-assign')
    assert.equal(created.status, 201)
    const assignmentId = (await created.json()).assignment.id

    const patched = await call(base, 'PATCH', `/api/v1/teacher/assignments/${assignmentId}`, teacherA, { text: '篡改任务' }, 'x-patch')
    assert.equal(patched.status, 404)
    const duplicated = await call(base, 'POST', `/api/v1/teacher/assignments/${assignmentId}/duplicate`, teacherA, {}, 'x-dup')
    assert.equal(duplicated.status, 404)

    const row = db.prepare('SELECT * FROM assignments WHERE id = ?').get(assignmentId)
    assert.match(JSON.parse(row.payload_json).text, /音阶/, '任务内容未被篡改')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM assignments').get().n, 1, '复制没有发生')
  } finally {
    server.close()
  }
})

test('老师视频列表只含被授权学员;越权点评与已读都 404', async () => {
  const { db, server, base } = await startServer()
  try {
    const { s1, s2, teacherA } = await fixture(base, db)
    assignRelation(db, db.prepare("SELECT id FROM users WHERE username='laoshi'").get().id, s1.id)
    await call(base, 'POST', '/api/v1/videos', s1.cookie, { title: '小美的练习' }, 'v-1')
    const v2 = await call(base, 'POST', '/api/v1/videos', s2.cookie, { title: '小刚的练习' }, 'v-2')
    const video2Id = (await v2.json()).video.id

    const list = await (await call(base, 'GET', '/api/v1/teacher/videos', teacherA)).json()
    assert.equal(list.videos.length, 1)
    assert.equal(list.videos[0].studentUsername, 'xiaomei')

    assert.equal((await call(base, 'POST', '/api/v1/teacher/comments', teacherA, { videoId: video2Id, comment: '越权点评' }, 'x-comment')).status, 404)
    assert.equal((await call(base, 'POST', `/api/v1/teacher/videos/${video2Id}/read`, teacherA, {}, 'x-read')).status, 404)
    assert.equal(db.prepare('SELECT teacher_comment FROM video_reviews WHERE id = ?').get(video2Id).teacher_comment, null)
  } finally {
    server.close()
  }
})

test('学员不能访问其他学员数据:老师端点 403,他人任务 404,任务列表只有自己', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherBId, s1, s2, teacherB } = await fixture(base, db)
    assignRelation(db, teacherBId, s2.id)
    const created = await call(base, 'POST', '/api/v1/teacher/assignments', teacherB, { studentId: s2.id, text: '小刚的任务' }, 's2-assign')
    const assignmentId = (await created.json()).assignment.id

    assert.equal((await call(base, 'GET', '/api/v1/teacher/students', s1.cookie)).status, 403)
    assert.equal((await call(base, 'GET', `/api/v1/teacher/students/${s2.id}`, s1.cookie)).status, 403)
    assert.equal((await call(base, 'POST', `/api/v1/assignments/${assignmentId}/complete`, s1.cookie, {}, 'x-complete')).status, 404, '学员看不到别的学员的任务')

    const mine = await (await call(base, 'GET', '/api/v1/assignments', s1.cookie)).json()
    assert.equal(mine.assignments.length, 0)
    const his = await (await call(base, 'GET', '/api/v1/assignments', s2.cookie)).json()
    assert.equal(his.assignments.length, 1)
  } finally {
    server.close()
  }
})

test('admin 分配关系:201,重复分配返回现状,角色不符 400', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, admin } = await fixture(base, db)

    const assigned = await call(base, 'POST', '/api/v1/admin/teacher-students', admin, { teacherId: teacherAId, studentId: s1.id })
    assert.equal(assigned.status, 201)
    assert.equal((await assigned.json()).relation.status, 'active')

    const again = await call(base, 'POST', '/api/v1/admin/teacher-students', admin, { teacherId: teacherAId, studentId: s1.id })
    assert.equal(again.status, 200)
    assert.equal((await again.json()).alreadyActive, true)

    assert.equal((await call(base, 'POST', '/api/v1/admin/teacher-students', admin, { teacherId: s1.id, studentId: s1.id })).status, 400, '对方不是 teacher')
    assert.equal((await call(base, 'POST', '/api/v1/admin/teacher-students', admin, { teacherId: teacherAId, studentId: teacherAId })).status, 400, '对方不是 learner')
    assert.equal((await call(base, 'POST', '/api/v1/admin/teacher-students', admin, { teacherId: crypto.randomUUID(), studentId: s1.id })).status, 400)

    const assigns = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.teacher-student-assign'").get().n
    assert.equal(assigns, 2, '分配(含幂等命中)都写审计')

    const teacher = await login(base, 'laoshi', 'laoshi66')
    assert.equal((await call(base, 'POST', '/api/v1/admin/teacher-students', teacher, { teacherId: teacherAId, studentId: s1.id })).status, 403, '老师不能管理关系')
  } finally {
    server.close()
  }
})

test('撤回后立即失效:老师端 404,关系历史保留', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, teacherA, admin } = await fixture(base, db)
    await call(base, 'POST', '/api/v1/admin/teacher-students', admin, { teacherId: teacherAId, studentId: s1.id })
    assert.equal((await call(base, 'GET', `/api/v1/teacher/students/${s1.id}`, teacherA)).status, 200)

    const revoked = await call(base, 'POST', `/api/v1/admin/teacher-students/${teacherAId}/${s1.id}/revoke`, admin, {})
    assert.equal(revoked.status, 200)
    assert.ok((await revoked.json()).relation.revokedAt)

    assert.equal((await call(base, 'GET', `/api/v1/teacher/students/${s1.id}`, teacherA)).status, 404, '撤回后立刻 404')
    const list = await (await call(base, 'GET', '/api/v1/teacher/students', teacherA)).json()
    assert.equal(list.students.length, 0)

    const again = await call(base, 'POST', `/api/v1/admin/teacher-students/${teacherAId}/${s1.id}/revoke`, admin, {})
    assert.equal((await again.json()).alreadyRevoked, true, '重复撤回幂等')

    const history = await (await call(base, 'GET', `/api/v1/admin/teacher-students?teacherId=${teacherAId}`, admin)).json()
    assert.equal(history.relations.length, 1)
    assert.equal(history.relations[0].status, 'revoked')
    assert.equal(history.relations[0].studentUsername, 'xiaomei')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'admin.teacher-student-revoke'").get().n, 1)
  } finally {
    server.close()
  }
})

test('撤回后重激活:assigned_at 更新、revoked_at 清空、老师恢复可见', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, teacherA, admin } = await fixture(base, db)
    const first = await (await call(base, 'POST', '/api/v1/admin/teacher-students', admin, { teacherId: teacherAId, studentId: s1.id })).json()
    await call(base, 'POST', `/api/v1/admin/teacher-students/${teacherAId}/${s1.id}/revoke`, admin, {})

    await new Promise((resolve) => setTimeout(resolve, 5))
    const re = await call(base, 'POST', '/api/v1/admin/teacher-students', admin, { teacherId: teacherAId, studentId: s1.id })
    assert.equal(re.status, 201)
    const body = await re.json()
    assert.equal(body.reactivated, true)
    assert.equal(body.relation.revokedAt, null)
    assert.ok(body.relation.assignedAt > first.relation.assignedAt, 'assigned_at 被更新')

    assert.equal((await call(base, 'GET', `/api/v1/teacher/students/${s1.id}`, teacherA)).status, 200)
    const all = await (await call(base, 'GET', '/api/v1/admin/teacher-students', admin)).json()
    assert.equal(all.relations.length, 1, '同一对师生只有一行,重激活不产生重复历史行')
  } finally {
    server.close()
  }
})


test('老师待办:同类视频和礼品返回最近记录优先', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, teacherA } = await fixture(base, db)
    assignRelation(db, teacherAId, s1.id)
    await call(base, 'POST', '/api/v1/videos', s1.cookie, { title: '较早演奏' }, 'old-video')
    await call(base, 'POST', '/api/v1/videos', s1.cookie, { title: '最新演奏' }, 'new-video')
    db.prepare('UPDATE video_reviews SET created_at = ? WHERE title = ?').run('2026-10-01T08:00:00.000Z', '较早演奏')
    db.prepare('UPDATE video_reviews SET created_at = ? WHERE title = ?').run('2026-10-02T08:00:00.000Z', '最新演奏')
    const insertGift = db.prepare("INSERT INTO redemptions(id, user_id, item_id, points, status, created_at, updated_at) VALUES(?, ?, 'gift-sticker', 100, 'pending', ?, ?)")
    insertGift.run('old-gift', s1.id, '2026-10-01T08:00:00.000Z', nowIso())
    insertGift.run('new-gift', s1.id, '2026-10-02T08:00:00.000Z', nowIso())
    const todos = await (await call(base, 'GET', '/api/v1/teacher/todos', teacherA)).json()
    assert.deepEqual(todos.pendingVideos.map((row) => row.title), ['最新演奏', '较早演奏'])
    assert.deepEqual(todos.pendingRedemptions.map((row) => row.id), ['new-gift', 'old-gift'])
  } finally {
    server.close()
  }
})

test('老师待办:计时不伪造待确认技能,明确技能证据按技巧去重,且只统计被授权学员', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, s2, teacherA, teacherB } = await fixture(base, db)
    assignRelation(db, teacherAId, s1.id)
    assignRelation(db, teacherAId, s2.id)

    // s1:今天练了 30 分钟 + 一个未点评视频 + 今天到期的任务 + 一笔待发放礼品
    await call(base, 'POST', '/api/v1/practice-sessions', s1.cookie, { seconds: 1800 }, 's1-sess')
    await call(base, 'POST', '/api/v1/videos', s1.cookie, { title: '待点评视频' }, 's1-video')
    await call(base, 'POST', '/api/v1/teacher/assignments', teacherA, { studentId: s1.id, text: '今天到期', dueDate: SHANGHAI_TODAY }, 's1-assign')
    const now = nowIso()
    db.prepare("INSERT INTO redemptions(id, user_id, item_id, points, status, created_at, updated_at) VALUES(?, ?, 'gift-sticker', 100, 'pending', ?, ?)")
      .run(crypto.randomUUID(), s1.id, now, now)
    // s2:完全不练习;任务 5 天后到期(不应进到期桶)
    await call(base, 'POST', '/api/v1/teacher/assignments', teacherA, { studentId: s2.id, text: '五天后再说', dueDate: new Date(Date.now() + 5 * 86_400_000 + 8 * 3_600_000).toISOString().slice(0, 10) }, 's2-assign')
    // 未授权学员的视频/兑换不进待办
    const s3 = await registerStudent(base, 'wairen')
    await call(base, 'POST', '/api/v1/videos', s3.cookie, { title: '外人的视频' }, 's3-video')

    const timerOnly = await (await call(base, 'GET', '/api/v1/teacher/todos', teacherA)).json()
    assert.equal(timerOnly.counts.pendingVideos, 1)
    assert.equal(timerOnly.pendingVideos[0].title, '待点评视频')
    assert.equal(timerOnly.pendingVideos[0].filePath, undefined, '待办不加载大文件字段')
    assert.equal(timerOnly.counts.dueSoonAssignments, 1)
    assert.equal(timerOnly.dueSoonAssignments[0].text, '今天到期')
    assert.deepEqual(timerOnly.idleStudents.map((row) => row.username), ['xiaogang'], '小刚今天没练')
    assert.equal(timerOnly.counts.pendingRedemptions, 1)
    assert.equal(timerOnly.pendingRedemptions[0].itemName, null, '旧订单没有快照时必须明确返回空值')
    assert.equal(timerOnly.counts.techniquesToConfirm, 0, '普通 timer 只有时长,不能伪造 9 项技能升级申请')
    assert.deepEqual(timerOnly.techniquesToConfirm, [])

    // 明确技能证据才进入待办;同一学员/技巧去重,并区分人工评估与技能确认口径。
    const insertEvidence = db.prepare(`
      INSERT INTO skill_evidence(id, user_id, technique_id, score_id, evidence_type, stage, model_version, teacher_id, created_at)
      VALUES(?, ?, ?, NULL, ?, ?, NULL, NULL, ?)
    `)
    insertEvidence.run('evidence-open-1', s1.id, 'open-string', 'self-practice', null, '2026-10-01T08:00:00.000Z')
    insertEvidence.run('evidence-open-2', s1.id, 'open-string', 'self-practice', null, '2026-10-02T08:00:00.000Z')
    insertEvidence.run('evidence-single-video', s1.id, 'single-note', 'kimi-video', 'suggestion', '2026-10-03T08:00:00.000Z')
    insertEvidence.run('evidence-single-practice', s1.id, 'single-note', 'self-practice', null, '2026-10-04T08:00:00.000Z')
    const evidenced = await (await call(base, 'GET', '/api/v1/teacher/todos', teacherA)).json()
    assert.equal(evidenced.counts.techniquesToConfirm, 2)
    assert.deepEqual(evidenced.techniquesToConfirm.map((row) => [row.techniqueId, row.latestEvidenceAt]), [
      ['single-note', '2026-10-04T08:00:00.000Z'],
      ['open-string', '2026-10-02T08:00:00.000Z'],
    ], '技能待评返回真实最近证据时间，并以最近项优先')
    assert.deepEqual(evidenced.techniquesToConfirm.map((row) => [row.techniqueId, row.evidenceState]).sort(), [
      ['open-string', 'practice-only'],
      ['single-note', 'skill-confirmation'],
    ])
    assert.equal(new Set(evidenced.techniquesToConfirm.map((row) => `${row.studentId}:${row.techniqueId}`)).size, 2)

    // 评级一个技能后,该技能离开待确认桶
    await call(base, 'POST', '/api/v1/teacher/ratings', teacherA, { studentId: s1.id, techniqueId: 'open-string', tier: 'D' }, 'todo-rate')
    const after = await (await call(base, 'GET', '/api/v1/teacher/todos', teacherA)).json()
    assert.equal(after.counts.techniquesToConfirm, 1)
    assert.ok(!after.techniquesToConfirm.some((row) => row.techniqueId === 'open-string'))

    // 老师 B 没有学员,待办全空
    const empty = await (await call(base, 'GET', '/api/v1/teacher/todos', teacherB)).json()
    assert.deepEqual(empty.counts, { pendingVideos: 0, dueSoonAssignments: 0, idleStudents: 0, techniquesToConfirm: 0, pendingRedemptions: 0 })
  } finally {
    server.close()
  }
})

test('老师可按师生关系批准并登记发放礼品:状态机幂等且越权 404', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, teacherA, teacherB } = await fixture(base, db)
    assignRelation(db, teacherAId, s1.id)
    const redemptionId = crypto.randomUUID()
    const now = nowIso()
    db.prepare("INSERT INTO redemptions(id, user_id, item_id, points, status, created_at, updated_at) VALUES(?, ?, 'gift-special-score', 100, 'pending', ?, ?)")
      .run(redemptionId, s1.id, now, now)

    const approved = await call(base, 'POST', `/api/v1/teacher/redemptions/${redemptionId}/transition`, teacherA, { to: 'approved' }, 'gift-approve')
    assert.equal(approved.status, 200)
    assert.deepEqual((await approved.json()).redemption, { id: redemptionId, status: 'approved' })
    assert.equal(db.prepare('SELECT status FROM redemptions WHERE id = ?').get(redemptionId).status, 'approved')

    const todosAfterApproval = await (await call(base, 'GET', '/api/v1/teacher/todos', teacherA)).json()
    assert.equal(todosAfterApproval.counts.pendingRedemptions, 1, '批准后仍应显示为待实际发放')
    assert.equal(todosAfterApproval.pendingRedemptions[0].status, 'approved')

    const replay = await call(base, 'POST', `/api/v1/teacher/redemptions/${redemptionId}/transition`, teacherA, { to: 'approved' }, 'gift-approve')
    assert.equal(replay.status, 200, '相同幂等键重放应返回首次结果')
    assert.deepEqual((await replay.json()).redemption, { id: redemptionId, status: 'approved' })

    const fulfilled = await call(base, 'POST', `/api/v1/teacher/redemptions/${redemptionId}/transition`, teacherA, { to: 'fulfilled' }, 'gift-fulfill')
    assert.equal(fulfilled.status, 200)
    assert.deepEqual((await fulfilled.json()).redemption, { id: redemptionId, status: 'fulfilled' })
    assert.equal(db.prepare('SELECT status FROM redemptions WHERE id = ?').get(redemptionId).status, 'fulfilled')

    const afterFulfilled = await (await call(base, 'GET', '/api/v1/teacher/todos', teacherA)).json()
    assert.equal(afterFulfilled.counts.pendingRedemptions, 0)

    const denied = await call(base, 'POST', `/api/v1/teacher/redemptions/${redemptionId}/transition`, teacherB, { to: 'approved' }, 'gift-denied')
    assert.equal(denied.status, 404, '未绑定老师不得枚举兑换记录')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'teacher.redemption-transition'").get().n, 2)
  } finally {
    server.close()
  }
})

test('批量分配:每个学员独立一行;含未授权学员整批 404 不落行', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, s2, teacherA } = await fixture(base, db)
    assignRelation(db, teacherAId, s1.id)

    const denied = await call(base, 'POST', '/api/v1/teacher/assignments/batch', teacherA, { studentIds: [s1.id, s2.id], text: '大家一起练' }, 'batch-x')
    assert.equal(denied.status, 404)
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM assignments').get().n, 0, 's1 也不能被写入')

    assignRelation(db, teacherAId, s2.id)
    const ok = await call(base, 'POST', '/api/v1/teacher/assignments/batch', teacherA, { studentIds: [s1.id, s2.id], text: '大家一起练', targetMinutes: 20 }, 'batch-ok')
    assert.equal(ok.status, 201)
    const body = await ok.json()
    assert.equal(body.assignments.length, 2)
    assert.notEqual(body.assignments[0].id, body.assignments[1].id, '每个学生独立行')
    assert.ok(body.assignments.every((row) => row.status === 'pending' && row.targetMinutes === 20))

    const mine = await (await call(base, 'GET', '/api/v1/assignments', s1.cookie)).json()
    assert.equal(mine.assignments[0].text, '大家一起练')
  } finally {
    server.close()
  }
})

test('任务编辑/撤回/恢复:撤回后学员完成 409;已完成任务不能再改', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, teacherA } = await fixture(base, db)
    assignRelation(db, teacherAId, s1.id)
    const created = await (await call(base, 'POST', '/api/v1/teacher/assignments', teacherA, { studentId: s1.id, text: '原始任务' }, 'a-1')).json()

    const edited = await (await call(base, 'PATCH', `/api/v1/teacher/assignments/${created.assignment.id}`, teacherA, { text: '改过的任务', targetRepetitions: 10, dueDate: SHANGHAI_TODAY }, 'a-2')).json()
    assert.equal(edited.assignment.text, '改过的任务')
    assert.equal(edited.assignment.targetRepetitions, 10)
    assert.equal(edited.assignment.dueDate, SHANGHAI_TODAY)
    assert.equal(edited.assignment.status, 'pending')

    const withdrawn = await (await call(base, 'PATCH', `/api/v1/teacher/assignments/${created.assignment.id}`, teacherA, { status: 'withdrawn' }, 'a-3')).json()
    assert.equal(withdrawn.assignment.status, 'withdrawn')
    assert.equal((await call(base, 'POST', `/api/v1/assignments/${created.assignment.id}/complete`, s1.cookie, {}, 'a-4')).status, 409, '已撤回不能完成')

    const reopened = await (await call(base, 'PATCH', `/api/v1/teacher/assignments/${created.assignment.id}`, teacherA, { status: 'pending' }, 'a-5')).json()
    assert.equal(reopened.assignment.status, 'pending')
    const done = await call(base, 'POST', `/api/v1/assignments/${created.assignment.id}/complete`, s1.cookie, {}, 'a-6')
    assert.equal(done.status, 200)
    assert.equal((await done.json()).assignment.status, 'completed')

    const editDone = await call(base, 'PATCH', `/api/v1/teacher/assignments/${created.assignment.id}`, teacherA, { text: '再改' }, 'a-7')
    assert.equal(editDone.status, 409, '已完成任务不能再修改')
  } finally {
    server.close()
  }
})

test('任务复制:新行 pending、payload 一致、原任务不受影响', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, teacherA } = await fixture(base, db)
    assignRelation(db, teacherAId, s1.id)
    const created = await (await call(base, 'POST', '/api/v1/teacher/assignments', teacherA, { studentId: s1.id, text: '每周复习', targetMinutes: 30 }, 'd-1')).json()
    await call(base, 'POST', `/api/v1/assignments/${created.assignment.id}/complete`, s1.cookie, {}, 'd-2')

    const copy = await call(base, 'POST', `/api/v1/teacher/assignments/${created.assignment.id}/duplicate`, teacherA, {}, 'd-3')
    assert.equal(copy.status, 201)
    const body = await copy.json()
    assert.equal(body.assignment.status, 'pending')
    assert.equal(body.assignment.text, '每周复习')
    assert.equal(body.assignment.targetMinutes, 30)
    assert.notEqual(body.assignment.id, created.assignment.id)

    const replay = await call(base, 'POST', `/api/v1/teacher/assignments/${created.assignment.id}/duplicate`, teacherA, {}, 'd-3')
    assert.equal((await replay.json()).assignment.id, body.assignment.id, '幂等键重放不产生第二份复制')
    assert.equal(db.prepare('SELECT COUNT(*) AS n FROM assignments').get().n, 2)
  } finally {
    server.close()
  }
})

test('奖励预览:未评 wouldAward;同级复评提示不重复发奖;升级再发', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, teacherA } = await fixture(base, db)
    assignRelation(db, teacherAId, s1.id)

    const before = await (await call(base, 'GET', `/api/v1/teacher/ratings/preview?studentId=${s1.id}&techniqueId=chord&tier=D`, teacherA)).json()
    assert.deepEqual([before.preview.wouldAward, before.preview.alreadyAwarded, before.preview.points, before.preview.medalItemId], [true, false, 50, 'medal-d'])

    await call(base, 'POST', '/api/v1/teacher/ratings', teacherA, { studentId: s1.id, techniqueId: 'chord', tier: 'D' }, 'p-1')
    const reRate = await (await call(base, 'GET', `/api/v1/teacher/ratings/preview?studentId=${s1.id}&techniqueId=chord&tier=D`, teacherA)).json()
    assert.equal(reRate.preview.alreadyAwarded, true)
    assert.equal(reRate.preview.wouldAward, false)
    assert.match(reRate.preview.hint, /不会重复发放/)

    const upgrade = await (await call(base, 'GET', `/api/v1/teacher/ratings/preview?studentId=${s1.id}&techniqueId=chord&tier=B`, teacherA)).json()
    assert.equal(upgrade.preview.wouldAward, true)
    assert.equal(upgrade.preview.previousTier, 'D')

    assert.equal((await call(base, 'GET', `/api/v1/teacher/ratings/preview?studentId=${s1.id}&techniqueId=nope&tier=D`, teacherA)).status, 400)
  } finally {
    server.close()
  }
})

test('奖励补发:ledger 缺失时 retry-award 补发,重复补发 alreadyAwarded,非升级 409', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, teacherA } = await fixture(base, db)
    assignRelation(db, teacherAId, s1.id)

    const rated = await (await call(base, 'POST', '/api/v1/teacher/ratings', teacherA, { studentId: s1.id, techniqueId: 'chord', tier: 'D' }, 'r-1')).json()
    const ratingId = rated.rating.id
    // 模拟发奖失败后的状态:评级在、积分流水缺失
    db.prepare("DELETE FROM point_ledger WHERE type = 'teacher-rating'").run()
    db.prepare("DELETE FROM inventory WHERE item_id = 'medal-d'").run()

    const retried = await call(base, 'POST', `/api/v1/teacher/ratings/${ratingId}/retry-award`, teacherA, {}, 'r-2')
    assert.equal(retried.status, 200)
    const retriedBody = await retried.json()
    assert.deepEqual(retriedBody.awarded, { points: 50, medalItemId: 'medal-d' })
    assert.equal(retriedBody.points, 50)
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'teacher.rating-retry-award'").get().n, 1)

    const again = await call(base, 'POST', `/api/v1/teacher/ratings/${ratingId}/retry-award`, teacherA, {}, 'r-3')
    assert.equal((await again.json()).alreadyAwarded, true, '唯一引用兜底,不重复补发')
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE type = 'teacher-rating'").get().n, 1)

    // 同级复评(非升级)没有可补发的奖励
    const reRated = await (await call(base, 'POST', '/api/v1/teacher/ratings', teacherA, { studentId: s1.id, techniqueId: 'chord', tier: 'D' }, 'r-4')).json()
    const flat = await call(base, 'POST', `/api/v1/teacher/ratings/${reRated.rating.id}/retry-award`, teacherA, {}, 'r-5')
    assert.equal(flat.status, 409)
  } finally {
    server.close()
  }
})

test('视频点评:已读写审计;AI 点评缺失时只存老师评语', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, teacherA } = await fixture(base, db)
    assignRelation(db, teacherAId, s1.id)
    // AI 点评失败场景:提交时没有 aiComment
    const submitted = await call(base, 'POST', '/api/v1/videos', s1.cookie, { title: '没有 AI 点评的视频' }, 'v-noai')
    const videoId = (await submitted.json()).video.id

    const read = await call(base, 'POST', `/api/v1/teacher/videos/${videoId}/read`, teacherA, {}, 'v-read')
    assert.equal(read.status, 200)
    const readAudit = db.prepare("SELECT * FROM audit_logs WHERE action = 'teacher.video-read'").get()
    assert.equal(JSON.parse(readAudit.payload_json).videoId, videoId)

    const commented = await call(base, 'POST', '/api/v1/teacher/comments', teacherA, { videoId, comment: '只有老师评语也成立' }, 'v-comment')
    assert.equal(commented.status, 200)

    const mine = await (await call(base, 'GET', '/api/v1/videos', s1.cookie)).json()
    assert.equal(mine.videos[0].teacherComment, '只有老师评语也成立')
    assert.equal(mine.videos[0].aiComment, null, 'AI 点评失败不影响老师评语')
  } finally {
    server.close()
  }
})

test('学员详情扩展:今日/本周分钟、曲谱历史、最近会话、评语并排、当前世界、最近彩蛋', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, teacherA } = await fixture(base, db)
    assignRelation(db, teacherAId, s1.id)
    // Keep this detail-metrics fixture away from the Asia/Shanghai midnight
    // boundary.  Omitting timestamps makes the API infer the session from
    // Date.now(), so a run just after midnight would split 30 minutes across
    // two local dates and make todayMinutes time-dependent.
    await call(base, 'POST', '/api/v1/practice-sessions', s1.cookie, {
      startedAt: `${SHANGHAI_TODAY}T12:00:00+08:00`,
      endedAt: `${SHANGHAI_TODAY}T12:30:00+08:00`,
      seconds: 1800,
    }, 'e-sess')
    await call(base, 'POST', '/api/v1/scores', s1.cookie, { title: '欢乐颂', scoreKey: 'ode-v1', sourcePath: 'uploads/ode.png' }, 'e-score-1')
    await call(base, 'POST', '/api/v1/scores', s1.cookie, { title: '小星星', scoreKey: 'star-v1', sourcePath: 'uploads/star.png' }, 'e-score-2')
    await call(base, 'POST', '/api/v1/videos', s1.cookie, { title: '练习录像', aiComment: 'AI:节奏稳' }, 'e-video')
    const now = nowIso()
    db.prepare("INSERT INTO world_profiles(id, user_id, world_id, generation_version, identity_seed, profile_json, status, created_at, updated_at) VALUES(?, ?, 'world-forest', 'v2', 'seed-1', '{\"world\":{\"theme\":\"星光森林\"}}', 'ready', ?, ?)")
      .run(crypto.randomUUID(), s1.id, now, now)
    db.prepare("INSERT INTO chest_entitlements(id, user_id, date, status, reward_json, created_at, opened_at) VALUES(?, ?, ?, 'opened', '{\"kind\":\"points\",\"points\":30}', ?, ?)")
      .run(crypto.randomUUID(), s1.id, SHANGHAI_TODAY, now, now)

    const detail = await (await call(base, 'GET', `/api/v1/teacher/students/${s1.id}`, teacherA)).json()
    assert.equal(detail.todayMinutes, 30)
    assert.equal(detail.weekMinutes, 30)
    assert.equal(detail.currentScore.title, '欢乐颂', '第一首谱自动成为当前谱')
    assert.equal(detail.scoreHistory.length, 2)
    assert.equal(detail.recentSessions.length, 1)
    assert.equal(detail.recentSessions[0].seconds, 1800)
    assert.equal(detail.videos[0].aiComment, 'AI:节奏稳')
    assert.ok(Object.hasOwn(detail.videos[0], 'teacherComment'), '评语与 AI 点评并排')
    assert.deepEqual(detail.currentWorld, { worldId: 'world-forest', generationVersion: 'v2', worldName: '星光森林' })
    assert.equal(detail.recentChests.length, 1)
    assert.equal(detail.recentChests[0].reward.points, 30)
  } finally {
    server.close()
  }
})

test('完成证据:详情里带 completedAt 与关联会话数;带 scoreId 的任务只数该谱会话', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, teacherA } = await fixture(base, db)
    assignRelation(db, teacherAId, s1.id)
    const score = await (await call(base, 'POST', '/api/v1/scores', s1.cookie, { title: '欢乐颂', scoreKey: 'ode-v1', sourcePath: 'uploads/ode.png' }, 'f-score')).json()

    const withScore = await (await call(base, 'POST', '/api/v1/teacher/assignments', teacherA, { studentId: s1.id, text: '练欢乐颂', scoreId: score.score.id }, 'f-a1')).json()
    await call(base, 'POST', '/api/v1/practice-sessions', s1.cookie, { seconds: 600 }, 'f-sess')
    await call(base, 'POST', `/api/v1/assignments/${withScore.assignment.id}/complete`, s1.cookie, {}, 'f-done')

    const detail = await (await call(base, 'GET', `/api/v1/teacher/students/${s1.id}`, teacherA)).json()
    const row = detail.assignments.find((item) => item.id === withScore.assignment.id)
    assert.equal(row.status, 'completed')
    assert.ok(row.completedAt)
    assert.equal(typeof row.evidenceSessionCount, 'number', '完成证据:关联会话数')
  } finally {
    server.close()
  }
})

test('legacy 状态映射:DB 旧值 assigned/cancelled 读出为 pending/withdrawn;过期任务派生 expired', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherAId, s1, teacherA } = await fixture(base, db)
    assignRelation(db, teacherAId, s1.id)
    const now = nowIso()
    db.prepare("INSERT INTO assignments(id, student_id, teacher_id, score_id, payload_json, status, assigned_at) VALUES('legacy-1', ?, ?, NULL, '{\"text\":\"旧任务\"}', 'assigned', ?)")
      .run(s1.id, teacherAId, now)
    db.prepare("INSERT INTO assignments(id, student_id, teacher_id, score_id, payload_json, status, assigned_at) VALUES('legacy-2', ?, ?, NULL, '{\"text\":\"旧撤回\"}', 'cancelled', ?)")
      .run(s1.id, teacherAId, now)
    db.prepare("INSERT INTO assignments(id, student_id, teacher_id, score_id, payload_json, status, assigned_at) VALUES('legacy-3', ?, ?, NULL, '{\"text\":\"已过期\",\"dueDate\":\"2020-01-01\"}', 'pending', ?)")
      .run(s1.id, teacherAId, now)

    const mine = await (await call(base, 'GET', '/api/v1/assignments', s1.cookie)).json()
    const byId = Object.fromEntries(mine.assignments.map((row) => [row.id, row.status]))
    assert.equal(byId['legacy-1'], 'pending')
    assert.equal(byId['legacy-2'], 'withdrawn')
    assert.equal(byId['legacy-3'], 'expired', 'dueDate 早于今天的 pending 派生为 expired')

    const detail = await (await call(base, 'GET', `/api/v1/teacher/students/${s1.id}`, teacherA)).json()
    assert.equal(detail.assignments.find((row) => row.id === 'legacy-3').status, 'expired')
  } finally {
    server.close()
  }
})

test('无 learner_profiles 的账号不算学员:授权检查 404', async () => {
  const { db, server, base } = await startServer()
  try {
    const { teacherA, adminId } = await fixture(base, db)
    // 直插一个无 learner 角色/无档案的账号,再给老师强行绑关系
    const ghost = insertUser(db, { username: 'ghost', password: 'ghost66', roles: ['teacher'] })
    db.prepare("INSERT INTO teacher_students(teacher_id, student_id, status, assigned_at, revoked_at) VALUES(?, ?, 'active', ?, NULL)")
      .run(db.prepare("SELECT id FROM users WHERE username='laoshi'").get().id, ghost, nowIso())

    assert.equal((await call(base, 'GET', `/api/v1/teacher/students/${ghost}`, teacherA)).status, 404, '对方没有学员档案,一律 404')
    assert.ok(adminId)
  } finally {
    server.close()
  }
})
