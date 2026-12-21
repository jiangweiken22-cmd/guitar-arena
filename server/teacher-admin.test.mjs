/** 规格 14.6 + 14.7:老师端点(任务/评级/视频/参考视频)与管理员端点(账号/素材/审计)。
 * P9:老师端点强制师生关系授权——测试里用 assignRelation 直插 teacher_students(active)。 */

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import http from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { createApp } from './app.mjs'
import { hashPassword } from './auth.mjs'
import { nowIso, openDatabase } from './db.mjs'
import { configureMediaDeps } from './routes-media.mjs'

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
  // 多角色模型:权限判断走 user_roles(旧 student 映射为 learner)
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
  const cookie = (res.headers.get('set-cookie') ?? '').split(';')[0]
  /* P4c:登录后顺手完成重认证,敏感管理操作测试不再各自补一次 */
  const reauth = await fetch(`${base}/api/v1/auth/reauth`, {
    method: 'POST', headers: { 'content-type': 'application/json', cookie },
    body: JSON.stringify({ password }),
  })
  assert.equal(reauth.status, 200, `${username} 重认证失败`)
  return cookie
}

async function registerStudent(base, username = 'xueyuan') {
  const res = await fetch(`${base}/api/v1/auth/register`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username, password: 'secret66', displayName: '小学员' }),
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

/** P9:直插一条 active 师生关系(种子/测试夹具用)。 */
function assignRelation(db, teacherUsername, studentId) {
  const teacherId = db.prepare('SELECT id FROM users WHERE username = ?').get(teacherUsername).id
  db.prepare("INSERT OR IGNORE INTO teacher_students(teacher_id, student_id, status, assigned_at, revoked_at) VALUES(?, ?, 'active', ?, NULL)")
    .run(teacherId, studentId, nowIso())
  return teacherId
}

test('老师看到学员列表与统计;学员访问老师端点 403', async () => {
  const { db, server, base } = await startServer()
  try {
    insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher', displayName: '周老师' })
    const student = await registerStudent(base)
    await call(base, 'POST', '/api/v1/practice-sessions', student.cookie, { seconds: 1800 }, 'sess-1')
    assignRelation(db, 'laoshi', student.id)

    const teacher = await login(base, 'laoshi', 'laoshi66')
    const list = await (await call(base, 'GET', '/api/v1/teacher/students', teacher)).json()
    assert.equal(list.students.length, 1)
    assert.equal(list.students[0].username, 'xueyuan')
    assert.equal(list.students[0].totalSeconds, 1800)

    const forbidden = await call(base, 'GET', '/api/v1/teacher/students', student.cookie)
    assert.equal(forbidden.status, 403, '学员不能访问老师端点')
  } finally {
    server.close()
  }
})

test('任务闭环:老师布置→学员看到并完成→老师看到完成状态', async () => {
  const { db, server, base } = await startServer()
  try {
    insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher' })
    const student = await registerStudent(base)
    assignRelation(db, 'laoshi', student.id)
    const teacher = await login(base, 'laoshi', 'laoshi66')

    const assigned = await call(base, 'POST', '/api/v1/teacher/assignments', teacher, { studentId: student.id, text: '每天练习《欢乐颂》前两行 10 遍' }, 'assign-1')
    assert.equal(assigned.status, 201)
    const assignmentId = (await assigned.json()).assignment.id

    const mine = await (await call(base, 'GET', '/api/v1/assignments', student.cookie)).json()
    assert.equal(mine.assignments.length, 1)
    assert.equal(mine.assignments[0].status, 'pending', 'P9 状态词汇:新任务是 pending')

    const done = await call(base, 'POST', `/api/v1/assignments/${assignmentId}/complete`, student.cookie, {}, 'complete-1')
    assert.equal(done.status, 200)

    const detail = await (await call(base, 'GET', `/api/v1/teacher/students/${student.id}`, teacher)).json()
    assert.equal(detail.assignments[0].status, 'completed')
    assert.notEqual(detail.assignments[0].completedAt, null)
  } finally {
    server.close()
  }
})

test('评级发奖事务化:首评发积分奖章,同级复评不重复发,升级再发', async () => {
  const { db, server, base } = await startServer()
  try {
    insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher' })
    const student = await registerStudent(base)
    assignRelation(db, 'laoshi', student.id)
    const teacher = await login(base, 'laoshi', 'laoshi66')

    const first = await call(base, 'POST', '/api/v1/teacher/ratings', teacher, { studentId: student.id, techniqueId: 'chord', tier: 'D' }, 'rate-1')
    const firstBody = await first.json()
    assert.equal(firstBody.awarded.points, 50)
    assert.equal(firstBody.points, 50)

    const replay = await call(base, 'POST', '/api/v1/teacher/ratings', teacher, { studentId: student.id, techniqueId: 'chord', tier: 'D' }, 'rate-1')
    assert.deepEqual(await replay.json(), firstBody)

    const reRate = await call(base, 'POST', '/api/v1/teacher/ratings', teacher, { studentId: student.id, techniqueId: 'chord', tier: 'D', note: '保持' }, 'rate-2')
    const reRateBody = await reRate.json()
    assert.equal(reRateBody.awarded, null, '同级复评不发奖')
    assert.equal(reRateBody.points, 50)

    const upgraded = await call(base, 'POST', '/api/v1/teacher/ratings', teacher, { studentId: student.id, techniqueId: 'chord', tier: 'B' }, 'rate-3')
    const upgradedBody = await upgraded.json()
    assert.equal(upgradedBody.awarded.points, 120)
    assert.equal(upgradedBody.points, 170)

    const medals = db.prepare('SELECT item_id FROM inventory WHERE user_id = ?').all(student.id).map((row) => row.item_id)
    assert.deepEqual(medals.sort(), ['medal-b', 'medal-d'])
    const audits = db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action = 'teacher.rating'").get().n
    assert.equal(audits, 3, '每次评级(含复评)都进审计')
  } finally {
    server.close()
  }
})

test('视频闭环:学员提交→老师看到并写评语→学员看到评语;参考视频按技能可查', async () => {
  const { db, server, base } = await startServer()
  try {
    insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher' })
    const student = await registerStudent(base)
    assignRelation(db, 'laoshi', student.id)
    const teacher = await login(base, 'laoshi', 'laoshi66')

    const submitted = await call(base, 'POST', '/api/v1/videos', student.cookie, { title: '欢乐颂练习 0913', filePath: 'videos/ode-0913.mp4', aiComment: '节奏稳,注意 3 品按弦' }, 'video-1')
    assert.equal(submitted.status, 201)
    const videoId = (await submitted.json()).video.id

    const teacherList = await (await call(base, 'GET', '/api/v1/teacher/videos', teacher)).json()
    assert.equal(teacherList.videos.length, 1)
    assert.equal(teacherList.videos[0].studentUsername, 'xueyuan')

    const commented = await call(base, 'POST', '/api/v1/teacher/comments', teacher, { videoId, comment: '进步很大！下节课我们练换和弦' }, 'comment-1')
    assert.equal(commented.status, 200)

    const mine = await (await call(base, 'GET', '/api/v1/videos', student.cookie)).json()
    assert.equal(mine.videos[0].teacherComment, '进步很大！下节我们练换和弦'.replace('下节', '下节课'))

    await call(base, 'POST', '/api/v1/teacher/reference-videos', teacher, { techniqueId: 'chord-change', title: 'C-G 转换示范', filePath: 'refs/c-g.mp4' }, 'ref-1')
    const refs = await (await call(base, 'GET', '/api/v1/reference-videos?techniqueId=chord-change', student.cookie)).json()
    assert.equal(refs.referenceVideos.length, 1)
    assert.equal(refs.referenceVideos[0].title, 'C-G 转换示范')
  } finally {
    server.close()
  }
})

/* 最小 mp4 头(ftyp box 位于偏移 4,过 sniffVideo 嗅探)。 */
const REF_MP4_BASE64 = Buffer.from('\x00\x00\x00\x18ftypisom\x00\x00\x00\x00', 'latin1').toString('base64')

test('示范视频服务端化:教师上传落盘→学员可见可回放;越权 403/404', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'tingxian-ref-'))
  process.env.MEDIA_DIR = dir
  const { db, server, base } = await startServer()
  try {
    insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher' })
    const student = await registerStudent(base)
    const outsider = await registerStudent(base, 'wairen')
    assignRelation(db, 'laoshi', student.id)
    const teacher = await login(base, 'laoshi', 'laoshi66')
    const teacherId = db.prepare('SELECT id FROM users WHERE username = ?').get('laoshi').id

    // 学员(非教师角色)不能上传
    const forbidden = await call(base, 'POST', '/api/v1/teacher/reference-videos/upload', student.cookie, { techniqueId: 'chord', fileName: 'a.mp4', mimeType: 'video/mp4', base64: REF_MP4_BASE64 }, 'refup-0')
    assert.equal(forbidden.status, 403)

    // 诚实校验:未认识的技能 400;类型白名单 400;魔数不符 415;超上限 413
    assert.equal((await call(base, 'POST', '/api/v1/teacher/reference-videos/upload', teacher, { techniqueId: 'nope', fileName: 'a.mp4', mimeType: 'video/mp4', base64: REF_MP4_BASE64 }, 'refup-1')).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/teacher/reference-videos/upload', teacher, { techniqueId: 'chord', fileName: 'a.gif', mimeType: 'image/gif', base64: REF_MP4_BASE64 }, 'refup-2')).status, 400)
    assert.equal((await call(base, 'POST', '/api/v1/teacher/reference-videos/upload', teacher, { techniqueId: 'chord', fileName: 'a.webm', mimeType: 'video/webm', base64: REF_MP4_BASE64 }, 'refup-3')).status, 415, '声明 webm 实为 mp4 族')
    configureMediaDeps({ maxVideoUploadBytes: 8 })
    assert.equal((await call(base, 'POST', '/api/v1/teacher/reference-videos/upload', teacher, { techniqueId: 'chord', fileName: 'a.mp4', mimeType: 'video/mp4', base64: REF_MP4_BASE64 }, 'refup-4')).status, 413)
    configureMediaDeps({ maxVideoUploadBytes: undefined })

    // 上传成功:落盘媒体目录 + 登记行返回可播放 /media URL
    const uploaded = await call(base, 'POST', '/api/v1/teacher/reference-videos/upload', teacher, { techniqueId: 'chord', title: 'C 和弦示范', fileName: 'chord.mp4', mimeType: 'video/mp4', base64: REF_MP4_BASE64 }, 'refup-5')
    assert.equal(uploaded.status, 201)
    const { referenceVideo } = await uploaded.json()
    assert.ok(referenceVideo.filePath.startsWith(`/media/reference-videos/${teacherId}/`), '返回服务端媒体 URL')
    assert.ok(existsSync(join(dir, referenceVideo.filePath.slice('/media/'.length))), '示范视频应落盘')

    // 幂等重放:同一行,不重复登记
    const replay = await call(base, 'POST', '/api/v1/teacher/reference-videos/upload', teacher, { techniqueId: 'chord', title: 'C 和弦示范', fileName: 'chord.mp4', mimeType: 'video/mp4', base64: REF_MP4_BASE64 }, 'refup-5')
    assert.equal((await replay.json()).referenceVideo.id, referenceVideo.id)

    // 学员列表可见(filePath 即可播放 URL)
    const refs = await (await call(base, 'GET', '/api/v1/reference-videos?techniqueId=chord', student.cookie)).json()
    const mine = refs.referenceVideos.find((row) => row.id === referenceVideo.id)
    assert.ok(mine, '绑定学员应看到老师上传的示范视频')
    assert.equal(mine.filePath, referenceVideo.filePath)
    assert.equal(mine.title, 'C 和弦示范')

    // 回放鉴权:绑定学员 200;教师本人 200;无师生关系学员 404 防枚举
    assert.equal((await fetch(`${base}${referenceVideo.filePath}`, { headers: { cookie: student.cookie } })).status, 200)
    assert.equal((await fetch(`${base}${referenceVideo.filePath}`, { headers: { cookie: teacher } })).status, 200)
    assert.equal((await fetch(`${base}${referenceVideo.filePath}`, { headers: { cookie: outsider.cookie } })).status, 404)
  } finally {
    server.close()
    configureMediaDeps({ maxVideoUploadBytes: undefined })
    delete process.env.MEDIA_DIR
    rmSync(dir, { recursive: true, force: true })
  }
})

test('管理员:账号列表/停用踢会话/恢复/重置密码/素材重试/审计,学员与老师 403', async () => {
  const { db, server, base } = await startServer()
  try {
    insertUser(db, { username: 'admin', password: 'admin666', role: 'admin' })
    insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher' })
    const student = await registerStudent(base)
    const admin = await login(base, 'admin', 'admin666')
    const teacher = await login(base, 'laoshi', 'laoshi66')

    assert.equal((await call(base, 'GET', '/api/v1/admin/users', student.cookie)).status, 403)
    assert.equal((await call(base, 'GET', '/api/v1/admin/users', teacher)).status, 403)

    const users = await (await call(base, 'GET', '/api/v1/admin/users', admin)).json()
    assert.equal(users.users.length, 3)

    // 停用学员 → 其会话立刻失效,登录被统一口径拒绝
    const disabled = await call(base, 'PATCH', `/api/v1/admin/users/${student.id}/status`, admin, { status: 'disabled' }, 'dis-1')
    assert.equal(disabled.status, 200)
    assert.equal((await call(base, 'GET', '/api/v1/me', student.cookie)).status, 401)
    const reLogin = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'xueyuan', password: 'secret66' }) })
    assert.equal(reLogin.status, 401)

    // 删除 → 恢复
    await call(base, 'PATCH', `/api/v1/admin/users/${student.id}/status`, admin, { status: 'deleted' }, 'del-1')
    const restored = await call(base, 'POST', `/api/v1/admin/users/${student.id}/restore`, admin, {}, 'restore-1')
    assert.equal(restored.status, 200)
    const reLogin2 = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'xueyuan', password: 'secret66' }) })
    assert.equal(reLogin2.status, 200, '恢复后可以重新登录')

    // 重置密码
    const adminId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id
    await call(base, 'POST', `/api/v1/admin/users/${student.id}/reset-password`, admin, { newPassword: 'newpass88' }, 'reset-1')
    const oldLogin = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'xueyuan', password: 'secret66' }) })
    assert.equal(oldLogin.status, 401)
    const newLogin = await fetch(`${base}/api/v1/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'xueyuan', password: 'newpass88' }) })
    assert.equal(newLogin.status, 200)

    // 不能停用自己
    const selfDisable = await call(base, 'PATCH', `/api/v1/admin/users/${adminId}/status`, admin, { status: 'disabled' }, 'self-1')
    assert.equal(selfDisable.status, 409)

    // 素材任务重试
    const now = nowIso()
    db.prepare(`INSERT INTO generated_assets(id, user_id, world_id, kind, variant, status, prompt_hash, generation_version, retry_count, error_code, error_message, created_at, updated_at)
      VALUES(?, ?, ?, ?, ?, 'failed', ?, 'v1', 0, 'timeout', '生成超时', ?, ?)`)
      .run('asset-1', student.id, 'world-1', 'stage-bg', 'default', 'hash-1', now, now)
    const retried = await call(base, 'POST', '/api/v1/admin/assets/tasks/asset-1/retry', admin, {}, 'retry-1')
    assert.equal(retried.status, 200)
    const task = db.prepare('SELECT status, retry_count FROM generated_assets WHERE id = ?').get('asset-1')
    assert.equal(task.status, 'pending')
    assert.equal(task.retry_count, 1)

    // 审计日志可见
    const logs = await (await call(base, 'GET', '/api/v1/admin/audit-logs', admin)).json()
    const actions = logs.logs.map((row) => row.action)
    for (const expected of ['admin.user-status:disabled', 'admin.user-status:deleted', 'admin.user-restore', 'admin.reset-password', 'admin.asset-retry']) {
      assert.ok(actions.includes(expected), `审计里应有 ${expected}`)
    }
  } finally {
    server.close()
  }
})

test('P0c:同毫秒多条审计日志返回顺序确定(created_at DESC, id DESC 决胜)', async () => {
  const { db, server, base } = await startServer()
  try {
    insertUser(db, { username: 'admin', password: 'admin66', role: 'admin', displayName: '站长' })
    const admin = await login(base, 'admin', 'admin66')

    const actorId = db.prepare("SELECT id FROM users WHERE username = 'admin'").get().id
    const sameTs = '2026-09-15T00:00:00.000Z'
    const insert = db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, NULL, ?, ?)')
    // 写入顺序与期望返回顺序相反:不依赖插入顺序
    insert.run('audit-p0-a', actorId, 'test.order', '{}', sameTs)
    insert.run('audit-p0-c', actorId, 'test.order', '{}', sameTs)
    insert.run('audit-p0-b', actorId, 'test.order', '{}', sameTs)

    const logs = await (await call(base, 'GET', '/api/v1/admin/audit-logs', admin)).json()
    const mine = logs.logs.filter((row) => row.action === 'test.order').map((row) => row.id)
    assert.deepEqual(mine, ['audit-p0-c', 'audit-p0-b', 'audit-p0-a'], '同毫秒必须按 id DESC 稳定排序')
  } finally {
    server.close()
  }
})

test('待补发评级恢复:失败奖赏持久化,GET 恢复,补全后消失且重复请求不双发', async (t) => {
  for (const scenario of [
    { name: '积分与奖章都缺失', failTable: 'point_ledger', seedMedal: false },
    { name: '只有积分已到账', failTable: 'inventory', seedMedal: false },
    { name: '只有奖章已到账', failTable: 'point_ledger', seedMedal: true },
  ]) {
    await t.test(scenario.name, async () => {
      const { db, server, base } = await startServer()
      try {
        insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher' })
        const student = await registerStudent(base)
        const teacherId = assignRelation(db, 'laoshi', student.id)
        const teacher = await login(base, 'laoshi', 'laoshi66')
        if (scenario.seedMedal) {
          db.prepare("INSERT INTO inventory(user_id, item_id, acquired_at) VALUES(?, 'medal-d', ?)").run(student.id, nowIso())
        }
        db.exec(`CREATE TRIGGER fail_rating_award BEFORE INSERT ON ${scenario.failTable}
          WHEN ${scenario.failTable === 'point_ledger' ? "NEW.type = 'teacher-rating'" : "NEW.item_id = 'medal-d'"}
          BEGIN SELECT RAISE(ABORT, 'test award failure'); END`)

        const response = await call(base, 'POST', '/api/v1/teacher/ratings', teacher, { studentId: student.id, techniqueId: 'chord', tier: 'D' }, 'pending-rate')
        assert.equal(response.status, 201)
        const rated = await response.json()
        assert.equal(rated.rewardPending, true)
        assert.equal(db.prepare('SELECT COUNT(*) AS n FROM ratings WHERE student_id = ?').get(student.id).n, 1)
        const audit = db.prepare("SELECT payload_json FROM audit_logs WHERE action = 'teacher.reward-pending' AND target_user_id = ?").get(student.id)
        assert.equal(JSON.parse(audit.payload_json).ratingId, rated.rating.id)
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'teacher-rating'").get(student.id).n, scenario.failTable === 'inventory' ? 1 : 0)
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM inventory WHERE user_id = ? AND item_id = 'medal-d'").get(student.id).n, scenario.seedMedal ? 1 : 0)
        db.exec('DROP TRIGGER fail_rating_award')

        const pending = await call(base, 'GET', `/api/v1/teacher/students/${student.id}`, teacher)
        assert.equal(pending.status, 200)
        assert.deepEqual((await pending.json()).pendingRatingAwards, [
          { ratingId: rated.rating.id, studentId: student.id, techniqueId: 'chord', tier: 'D' },
        ])

        const retried = await call(base, 'POST', `/api/v1/teacher/ratings/${rated.rating.id}/retry-award`, teacher, {}, 'pending-retry')
        assert.equal(retried.status, 200)
        const retriedBody = await retried.json()
        assert.equal(retriedBody.points, 50)
        const after = await call(base, 'GET', `/api/v1/teacher/students/${student.id}`, teacher)
        assert.equal(after.status, 200)
        assert.deepEqual((await after.json()).pendingRatingAwards, [])

        const replay = await call(base, 'POST', `/api/v1/teacher/ratings/${rated.rating.id}/retry-award`, teacher, {}, 'pending-retry')
        assert.deepEqual(await replay.json(), retriedBody)
        const repeated = await call(base, 'POST', `/api/v1/teacher/ratings/${rated.rating.id}/retry-award`, teacher, {}, 'pending-retry-again')
        assert.equal(repeated.status, 200)
        assert.equal((await repeated.json()).alreadyAwarded, true)
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'teacher-rating' AND reference_id = 'teacher-rating:chord:D'").get(student.id).n, 1)
        assert.equal(db.prepare("SELECT COUNT(*) AS n FROM inventory WHERE user_id = ? AND item_id = 'medal-d'").get(student.id).n, 1)
        assert.equal(db.prepare("SELECT SUM(amount) AS points FROM point_ledger WHERE user_id = ? AND type = 'teacher-rating'").get(student.id).points, 50)

        db.prepare("UPDATE teacher_students SET status = 'revoked', revoked_at = ? WHERE teacher_id = ? AND student_id = ?")
          .run(nowIso(), teacherId, student.id)
        assert.equal((await call(base, 'GET', `/api/v1/teacher/students/${student.id}`, teacher)).status, 404)
        assert.equal((await call(base, 'POST', `/api/v1/teacher/ratings/${rated.rating.id}/retry-award`, teacher, {}, 'pending-retry')).status, 404, '撤回后即使重放成功幂等键也不得补发')
      } finally {
        await new Promise((resolve) => server.close(resolve))
        db.close()
      }
    })
  }
})

test('待补发评级只信已授权学员的真实升级行:忽略损坏审计、他人评级、复评降级与完整到账', async () => {
  const { db, server, base } = await startServer()
  try {
    const teacherId = insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher' })
    insertUser(db, { username: 'otherteacher', password: 'laoshi66', role: 'teacher' })
    const student = await registerStudent(base)
    const outsider = await registerStudent(base, 'otherstudent')
    assignRelation(db, 'laoshi', student.id)
    const teacher = await login(base, 'laoshi', 'laoshi66')
    const otherTeacher = await login(base, 'otherteacher', 'laoshi66')
    const insertRating = db.prepare('INSERT INTO ratings(id, student_id, teacher_id, technique_id, tier, note, rated_at) VALUES(?, ?, ?, ?, ?, NULL, ?)')
    for (const [id, studentId, techniqueId, tier, ratedAt] of [
      ['pending-valid', student.id, 'single-note', 'D', '2026-10-01T00:00:00.000Z'],
      ['without-audit', student.id, 'open-string', 'D', '2026-10-01T00:00:00.000Z'],
      ['previous-high', student.id, 'chord', 'A', '2026-10-01T00:00:00.000Z'],
      ['flat-rating', student.id, 'chord', 'A', '2026-10-01T00:00:01.000Z'],
      ['downgrade-rating', student.id, 'chord', 'D', '2026-10-01T00:00:02.000Z'],
      ['completed-award', student.id, 'up-strum', 'C', '2026-10-01T00:00:00.000Z'],
      ['outsider-rating', outsider.id, 'down-strum', 'D', '2026-10-01T00:00:00.000Z'],
      ['bad-technique', student.id, 'not-a-technique', 'D', '2026-10-01T00:00:00.000Z'],
      ['bad-tier', student.id, 'melody-flow', 'Q', '2026-10-01T00:00:00.000Z'],
    ]) insertRating.run(id, studentId, teacherId, techniqueId, tier, ratedAt)
    const insertAudit = db.prepare("INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, 'teacher.reward-pending', ?, ?, ?)")
    for (const payload of [
      '{', 'null', '[]', '{}', '{"ratingId":42}', '"pending-valid"',
      ...['missing-rating', 'outsider-rating', 'flat-rating', 'downgrade-rating', 'completed-award', 'bad-technique', 'bad-tier']
        .map((ratingId) => JSON.stringify({ ratingId })),
      JSON.stringify({ ratingId: 'pending-valid', techniqueId: 'chord', tier: 'S' }),
      JSON.stringify({ ratingId: 'pending-valid' }),
    ]) insertAudit.run(crypto.randomUUID(), teacherId, student.id, payload, nowIso())
    insertAudit.run(crypto.randomUUID(), teacherId, outsider.id, JSON.stringify({ ratingId: 'without-audit' }), nowIso())
    db.prepare("INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, 'teacher.rating', ?, ?, ?)")
      .run(crypto.randomUUID(), teacherId, student.id, JSON.stringify({ ratingId: 'without-audit' }), nowIso())
    const insertLedger = db.prepare('INSERT INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    insertLedger.run(crypto.randomUUID(), student.id, 'teacher-rating', 80, 'teacher-rating:up-strum:C', nowIso())
    insertLedger.run(crypto.randomUUID(), outsider.id, 'teacher-rating', 50, 'teacher-rating:single-note:D', nowIso())
    insertLedger.run(crypto.randomUUID(), student.id, 'test-adjustment', 50, 'teacher-rating:single-note:D', nowIso())
    insertLedger.run(crypto.randomUUID(), student.id, 'teacher-rating', 50, 'teacher-rating:single-note:D:other', nowIso())
    db.prepare("INSERT INTO inventory(user_id, item_id, acquired_at) VALUES(?, 'medal-c', ?)").run(student.id, nowIso())
    db.prepare("INSERT INTO inventory(user_id, item_id, acquired_at) VALUES(?, 'medal-d', ?)").run(outsider.id, nowIso())

    const response = await call(base, 'GET', `/api/v1/teacher/students/${student.id}`, teacher)
    assert.equal(response.status, 200)
    assert.deepEqual((await response.json()).pendingRatingAwards, [
      { ratingId: 'pending-valid', studentId: student.id, techniqueId: 'single-note', tier: 'D' },
    ], '缺少流水本身不是待补发证据,审计内的技巧和级别也不能覆盖真实评级')
    const denied = await call(base, 'GET', `/api/v1/teacher/students/${student.id}`, otherTeacher)
    assert.equal(denied.status, 404)
    assert.equal((await denied.json()).error, '学员不存在')
    assert.equal((await call(base, 'POST', '/api/v1/teacher/ratings/pending-valid/retry-award', otherTeacher, {}, 'denied-retry')).status, 404)
    for (const ratingId of ['flat-rating', 'downgrade-rating']) {
      assert.equal((await call(base, 'POST', `/api/v1/teacher/ratings/${ratingId}/retry-award`, teacher, {}, `retry-${ratingId}`)).status, 409)
    }
  } finally {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  }
})

test('同毫秒复评与降级仍非升级:不恢复为待补发,也不得通过 retry-award 发奖', async () => {
  const { db, server, base } = await startServer()
  try {
    const teacherId = insertUser(db, { username: 'laoshi', password: 'laoshi66', role: 'teacher' })
    const student = await registerStudent(base)
    assignRelation(db, 'laoshi', student.id)
    const teacher = await login(base, 'laoshi', 'laoshi66')
    const sameTime = '2026-10-01T00:00:00.000Z'
    const insertRating = db.prepare('INSERT INTO ratings(id, student_id, teacher_id, technique_id, tier, rated_at) VALUES(?, ?, ?, ?, ?, ?)')
    insertRating.run('tied-z-first', student.id, teacherId, 'string-change', 'A', sameTime)
    insertRating.run('tied-a-flat', student.id, teacherId, 'string-change', 'A', sameTime)
    insertRating.run('tied-0-down', student.id, teacherId, 'string-change', 'D', sameTime)
    for (const ratingId of ['tied-a-flat', 'tied-0-down']) {
      db.prepare("INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, 'teacher.reward-pending', ?, ?, ?)")
        .run(crypto.randomUUID(), teacherId, student.id, JSON.stringify({ ratingId }), sameTime)
      const response = await call(base, 'POST', `/api/v1/teacher/ratings/${ratingId}/retry-award`, teacher, {}, `retry-${ratingId}`)
      assert.equal(response.status, 409, `${ratingId} 不能因为时间戳相同就被当作首评`)
    }
    const detail = await call(base, 'GET', `/api/v1/teacher/students/${student.id}`, teacher)
    assert.equal(detail.status, 200)
    assert.deepEqual((await detail.json()).pendingRatingAwards, [])
    assert.equal(db.prepare("SELECT COUNT(*) AS n FROM point_ledger WHERE user_id = ? AND type = 'teacher-rating'").get(student.id).n, 0)
  } finally {
    await new Promise((resolve) => server.close(resolve))
    db.close()
  }
})
