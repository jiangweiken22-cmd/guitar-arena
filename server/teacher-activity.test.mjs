/** 教师端原型补齐(2026-10-01 偏差登记):近期动态聚合端点(GET /teacher/activity)、
 * 任务结构化字段(title/techniqueId 可空列)与任务布置选项(GET /teacher/assignment-options)。
 * 授权口径与 teacher-admin.test.mjs 一致:老师只见生效师生关系内的学员动态,越权 404/403。 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import test from 'node:test'
import { createApp } from './app.mjs'
import { hashPassword } from './auth.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { SKILL_TREE } from './skills-catalog.mjs'

async function startServer() {
  const db = openDatabase(':memory:')
  const server = http.createServer(createApp({ db }))
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  return { db, server, base: `http://127.0.0.1:${server.address().port}` }
}

function insertUser(db, { username, password, role, displayName = username, status = 'active' }) {
  const now = nowIso()
  const id = crypto.randomUUID()
  db.prepare('INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?)')
    .run(id, username, hashPassword(password), displayName, role, status, now, now)
  db.prepare('INSERT OR IGNORE INTO user_roles(user_id, role) VALUES(?, ?)')
    .run(id, role === 'student' ? 'learner' : role)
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

async function registerStudent(base, username = 'xueyuan', displayName = '小学员') {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName }),
  })
  assert.equal(res.status, 201)
  return { cookie: (res.headers.get('set-cookie') ?? '').split(';')[0], id: (await res.json()).user.id }
}

function call(base, method, path, cookie, body, key) {
  return fetch(`${base}${path}`, {
    method,
    headers: { 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(key ? { 'idempotency-key': key } : {}) },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

function assignRelation(db, teacherUsername, studentId) {
  const teacherId = db.prepare('SELECT id FROM users WHERE username = ?').get(teacherUsername).id
  db.prepare("INSERT OR IGNORE INTO teacher_students(teacher_id, student_id, status, assigned_at, revoked_at) VALUES(?, ?, 'active', ?, NULL)")
    .run(teacherId, studentId, nowIso())
  return teacherId
}

/* ── 近期动态 ── */

test('近期动态:聚合任务/评级/视频/打卡/练习,按时间倒序,越权学员不混入', async () => {
  const { db, server, base } = await startServer()
  try {
    insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher', displayName: '周老师' })
    const student = await registerStudent(base, 'xueyuan', '胖哒')
    const outsider = await registerStudent(base, 'wairen', '局外人')
    assignRelation(db, 'laoshi', student.id)
    const teacher = await login(base, 'laoshi', 'laoshi66')

    // 被授权学员的动态素材:练习会话、打卡、提交视频(带 AI 点评)、任务创建
    await call(base, 'POST', '/api/v1/practice-sessions', student.cookie, { seconds: 600 }, 'sess-1')
    await call(base, 'POST', '/api/v1/checkins', student.cookie, { date: '2026-10-01', minutes: 20 }, 'chk-1')
    await call(base, 'POST', '/api/v1/videos', student.cookie, { title: '欢乐颂练习', filePath: 'videos/ode.mp4', aiComment: '节奏稳' }, 'vid-1')
    const assigned = await call(base, 'POST', '/api/v1/teacher/assignments', teacher, { studentId: student.id, text: '每天两遍', title: '每日音阶', techniqueId: 'chord' }, 'asn-1')
    assert.equal(assigned.status, 201)
    const assignmentId = (await assigned.json()).assignment.id
    await call(base, 'POST', `/api/v1/assignments/${assignmentId}/complete`, student.cookie, {}, 'done-1')
    await call(base, 'POST', '/api/v1/teacher/ratings', teacher, { studentId: student.id, techniqueId: 'chord', tier: 'C' }, 'rate-1')
    const videoId = (await (await call(base, 'GET', '/api/v1/teacher/videos', teacher)).json()).videos[0].id
    await call(base, 'POST', '/api/v1/teacher/comments', teacher, { videoId, comment: '进步很大' }, 'cmt-1')

    // 局外学员的动态绝不能混入(防枚举口径与待办一致)
    await call(base, 'POST', '/api/v1/practice-sessions', outsider.cookie, { seconds: 999 }, 'sess-out')
    await call(base, 'POST', '/api/v1/videos', outsider.cookie, { title: '局外视频', filePath: 'videos/out.mp4' }, 'vid-out')

    const res = await call(base, 'GET', '/api/v1/teacher/activity?limit=20', teacher)
    assert.equal(res.status, 200)
    const { activity } = await res.json()
    const types = activity.map((item) => item.type)
    for (const expected of ['assignment.created', 'assignment.completed', 'rating.confirmed', 'video.submitted', 'video.ai-reviewed', 'video.teacher-commented', 'checkin', 'practice.session']) {
      assert.ok(types.includes(expected), `动态里应有 ${expected},实际:${types.join(',')}`)
    }
    // 每条都带契约字段 type/actor/subject/at/href
    for (const item of activity) {
      assert.ok(item.type && item.actor?.name && item.subject && item.at && item.href, `字段齐全:${JSON.stringify(item)}`)
      assert.notEqual(item.actor.name, '局外人', '局外学员动态不得混入')
    }
    // 时间倒序(同毫秒 id 决胜由服务端保证,这里校验非递减反序)
    for (let index = 1; index < activity.length; index += 1) {
      assert.ok(activity[index - 1].at >= activity[index].at, '动态应按时间倒序')
    }
    // 具体文案:任务完成带标题;评级带技能名与级别;老师点评带视频名
    assert.ok(activity.find((item) => item.type === 'assignment.completed')?.subject.includes('每日音阶'))
    assert.ok(activity.find((item) => item.type === 'rating.confirmed')?.subject.includes('和弦弹奏'))
    assert.equal(activity.find((item) => item.type === 'rating.confirmed')?.actor.name, '周老师')
    assert.ok(activity.find((item) => item.type === 'video.teacher-commented')?.subject.includes('欢乐颂练习'))
    // limit 生效
    const limited = await (await call(base, 'GET', '/api/v1/teacher/activity?limit=2', teacher)).json()
    assert.equal(limited.activity.length, 2)
  } finally {
    server.close()
  }
})

test('近期动态:学员 403、未登录 401、无学员老师为空数组', async () => {
  const { db, server, base } = await startServer()
  try {
    insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher' })
    const student = await registerStudent(base)
    const teacher = await login(base, 'laoshi', 'laoshi66')

    assert.equal((await call(base, 'GET', '/api/v1/teacher/activity', student.cookie)).status, 403)
    assert.equal((await call(base, 'GET', '/api/v1/teacher/activity', null)).status, 401)
    const empty = await (await call(base, 'GET', '/api/v1/teacher/activity', teacher)).json()
    assert.deepEqual(empty, { activity: [] }, '无绑定学员时诚实空态')
  } finally {
    server.close()
  }
})

/* ── 任务结构化字段(title/scoreId/techniqueId 可空,兼容旧数据) ── */

test('任务结构化:标题/技巧随创建写入并回显;旧式纯文本创建保持兼容', async () => {
  const { db, server, base } = await startServer()
  try {
    insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher' })
    const student = await registerStudent(base)
    assignRelation(db, 'laoshi', student.id)
    const teacher = await login(base, 'laoshi', 'laoshi66')

    const created = await call(base, 'POST', '/api/v1/teacher/assignments', teacher,
      { studentId: student.id, text: '注意手型', title: '每日音阶练习', techniqueId: 'finger-speed', targetMinutes: 20 }, 'st-1')
    assert.equal(created.status, 201)
    const view = (await created.json()).assignment
    assert.equal(view.title, '每日音阶练习')
    assert.equal(view.techniqueId, 'finger-speed')
    assert.equal(view.text, '注意手型')

    // 学员端同一视图契约可见结构化字段
    const mine = await (await call(base, 'GET', '/api/v1/assignments', student.cookie)).json()
    assert.equal(mine.assignments[0].title, '每日音阶练习')
    assert.equal(mine.assignments[0].techniqueId, 'finger-speed')

    // 旧式创建(仅 text):新字段为 null,不虚构
    const legacy = await call(base, 'POST', '/api/v1/teacher/assignments', teacher, { studentId: student.id, text: '旧任务' }, 'st-2')
    const legacyView = (await legacy.json()).assignment
    assert.equal(legacyView.title, null)
    assert.equal(legacyView.techniqueId, null)

    // 校验:未知技巧 400;标题超 80 字 400
    assert.equal((await call(base, 'POST', '/api/v1/teacher/assignments', teacher, { studentId: student.id, text: 'x', techniqueId: 'nope' }, 'st-3')).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/teacher/assignments', teacher, { studentId: student.id, text: 'x', title: '长'.repeat(81) }, 'st-4')).status, 400)
  } finally {
    server.close()
  }
})

test('任务结构化:批量分配/编辑/复制都保留标题与技巧', async () => {
  const { db, server, base } = await startServer()
  try {
    insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher' })
    const s1 = await registerStudent(base, 'xueyuan')
    const s2 = await registerStudent(base, 'xiaomei')
    assignRelation(db, 'laoshi', s1.id)
    assignRelation(db, 'laoshi', s2.id)
    const teacher = await login(base, 'laoshi', 'laoshi66')

    const batch = await call(base, 'POST', '/api/v1/teacher/assignments/batch', teacher,
      { studentIds: [s1.id, s2.id], text: '跟节拍器 60 BPM', title: '节奏训练', techniqueId: 'rhythm-sense' }, 'bt-1')
    assert.equal(batch.status, 201)
    const rows = (await batch.json()).assignments
    assert.equal(rows.length, 2)
    for (const row of rows) {
      assert.equal(row.title, '节奏训练')
      assert.equal(row.techniqueId, 'rhythm-sense')
    }

    // 编辑:改标题+清技巧;不带 title/techniqueId 的 PATCH 保持原值
    const kept = await (await call(base, 'PATCH', `/api/v1/teacher/assignments/${rows[0].id}`, teacher, { text: '改成 80 BPM' }, 'pt-0')).json()
    assert.equal(kept.assignment.title, '节奏训练', 'PATCH 不带结构化字段时保留')
    assert.equal(kept.assignment.techniqueId, 'rhythm-sense')
    const patched = await (await call(base, 'PATCH', `/api/v1/teacher/assignments/${rows[0].id}`, teacher, { title: '节奏训练(进阶)', techniqueId: '' }, 'pt-1')).json()
    assert.equal(patched.assignment.title, '节奏训练(进阶)')
    assert.equal(patched.assignment.techniqueId, null, '空串清除技巧标注')
    assert.equal((await call(base, 'PATCH', `/api/v1/teacher/assignments/${rows[0].id}`, teacher, { techniqueId: 'nope' }, 'pt-2')).status, 400)

    // 复制:标题/技巧随新任务保留
    const copy = await (await call(base, 'POST', `/api/v1/teacher/assignments/${rows[1].id}/duplicate`, teacher, {}, 'dp-1')).json()
    assert.equal(copy.assignment.title, '节奏训练')
    assert.equal(copy.assignment.techniqueId, 'rhythm-sense')
    assert.equal(copy.assignment.status, 'pending')
  } finally {
    server.close()
  }
})

/* ── 任务布置选项(只读) ── */

test('布置选项:62 项技巧目录 + 学员曲谱(授权)+ 已发布示例曲谱库', async () => {
  const { db, server, base } = await startServer()
  try {
    insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher' })
    const student = await registerStudent(base)
    const outsider = await registerStudent(base, 'wairen')
    assignRelation(db, 'laoshi', student.id)
    const teacher = await login(base, 'laoshi', 'laoshi66')

    // 学员自己的一份曲谱 + 另一份已发布示例曲谱(公共曲谱库,曲名以 scores 表为准)
    const mine = await call(base, 'POST', '/api/v1/scores', student.cookie, { title: '欢乐颂', scoreKey: 'ode', sourcePath: 'scores/ode.pdf' }, 'sc-1')
    assert.equal(mine.status, 201)
    const shared = await call(base, 'POST', '/api/v1/scores', student.cookie, { title: '小星星', scoreKey: 'star', sourcePath: 'scores/star.pdf' }, 'sc-2')
    assert.equal(shared.status, 201)
    const sharedId = (await shared.json()).score.id
    const now = nowIso()
    db.prepare("INSERT INTO content_items(id, type, key, title, payload_json, status, version, created_at, updated_at) VALUES(?, 'example-score', ?, '小星星', '{}', 'published', 1, ?, ?)")
      .run(crypto.randomUUID(), sharedId, now, now)

    const options = await (await call(base, 'GET', `/api/v1/teacher/assignment-options?studentId=${student.id}`, teacher)).json()
    assert.equal(options.techniques.length, 62, '62 项技巧树目录')
    assert.equal(new Set(options.techniques.map((node) => node.id)).size, 62, '技巧 id 唯一')
    assert.ok(options.techniques.every((node) => node.name && node.cardTitle), '技巧带名称与分组')
    assert.ok(options.techniques.find((node) => node.id === 'chord')?.trackable, '可追踪技巧带标记')
    assert.deepEqual(SKILL_TREE.length, 62, '服务端目录自洽')
    assert.ok(options.studentScores.some((score) => score.title === '欢乐颂'), '学员曲谱在列')
    assert.deepEqual(options.libraryScores.map((score) => score.title), ['小星星'], '曲谱库只含已发布示例曲谱')

    // 不带 studentId(批量模式):不返回任何学员曲谱
    const batch = await (await call(base, 'GET', '/api/v1/teacher/assignment-options', teacher)).json()
    assert.deepEqual(batch.studentScores, [])
    assert.equal(batch.techniques.length, 62)

    // 越权学员 404 防枚举;学员角色 403
    assert.equal((await call(base, 'GET', `/api/v1/teacher/assignment-options?studentId=${outsider.id}`, teacher)).status, 404)
    assert.equal((await call(base, 'GET', '/api/v1/teacher/assignment-options', student.cookie)).status, 403)
  } finally {
    server.close()
  }
})
