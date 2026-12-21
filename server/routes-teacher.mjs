/**
 * 14.6 老师端点 + 学员侧配套读取。
 * P9 师生授权强制:所有老师端点要求「当前用户有 teacher/admin 角色 AND teacher_students 存在有效关系
 * (status='active' AND revoked_at IS NULL) AND 目标学员有 learner 角色与 learner_profiles」;
 * admin 不受师生关系限制。越权统一 404「学员不存在」(防枚举)并写审计 teacher.authz-denied。
 * 评级发奖事务化(规格 14.8):ratings 行 + 积分流水(teacher-rating 唯一引用防重复发奖)
 * + 奖章入库 + 审计,同一事务;同级复评/降级不重复发奖;发奖异常记 teacher.reward-pending,
 * 可用 POST /teacher/ratings/:id/retry-award 补发,不要求老师重复评级。
 * 任务状态词汇(P9):API 用 pending/completed/expired/withdrawn;
 * DB 旧值 assigned→pending、cancelled→withdrawn 在读出时映射,新写入直接用新词汇;
 * expired 由 dueDate 派生( pending 且 dueDate 早于学员今天),不落库。
 * 示范视频(产品计划):POST /teacher/reference-videos/upload 真正上传文件(落盘媒体目录
 * reference-videos/<teacherId>/,复用 routes-media 的魔数/大小校验);旧 POST /teacher/reference-videos
 * 只登记 filePath 字符串,保留给旧客户端;GET /reference-videos(师生共用)返回可播放 /media URL。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { listCharacterViews } from './characters.mjs'
import { listCollection } from './collection.mjs'
import { ensureDailyKnowledgeCardMedia, listDailyKnowledgeCards } from './daily-knowledge-cards.mjs'
import { publishedCatalog } from './content.mjs'
import { nowIso } from './db.mjs'
import { resolveMediaDir } from './generation.mjs'
import { readJson, requireRole, requireUser, rolesOf, sendJson } from './http.mjs'
import { requireIdempotencyKey, runIdempotent } from './idempotency.mjs'
import { sendMediaFile, sniffVideo, VIDEO_JSON_LIMIT, VIDEO_MIME_WHITELIST, videoUploadMaxBytes } from './routes-media.mjs'
import { localDateInZone, practiceSecondsByProfileDate } from './routes-practice.mjs'
/* P4:withMediaState 与学员视频端点一起迁至 routes-videos(老师视频列表继续复用同一媒体状态口径) */
import { mergeTeacherCommentWithTimestampNotes, parseTeacherTimestampNotes, withMediaState } from './routes-videos.mjs'
import { SKILL_BY_ID, SKILL_TREE, SKILL_TREE_BY_ID, techniquesFromDraft } from './skills-catalog.mjs'
import { videoSubjectVerb } from './video-title.mjs'

const TIER_ORDER = ['D', 'C', 'B', 'A', 'S']
const TIER_POINTS = { D: 50, C: 80, B: 120, A: 200, S: 300 }
const TIER_MEDAL = { D: 'medal-d', C: 'medal-c', B: 'medal-b', A: 'medal-a', S: 'medal-s' }
const TECHNIQUE_IDS = [...new Set([...Object.keys(SKILL_TREE_BY_ID), ...Object.keys(SKILL_BY_ID)])]
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const DEFAULT_TIMEZONE = 'Asia/Shanghai'
const TODO_LIST_LIMIT = 100

function writeAudit(db, actorId, action, targetUserId, payload) {
  db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), actorId, action, targetUserId ?? null, JSON.stringify(payload ?? {}), nowIso())
}

function dayAdd(date, delta) {
  const base = new Date(`${date}T00:00:00Z`)
  base.setUTCDate(base.getUTCDate() + delta)
  return base.toISOString().slice(0, 10)
}

function totalPoints(db, userId) {
  return db.prepare('SELECT COALESCE(SUM(amount), 0) AS points FROM point_ledger WHERE user_id = ?').get(userId).points
}

/** 学员时区(learner_profiles,缺省 Asia/Shanghai)下的今天。 */
function todayFor(db, studentId) {
  const profile = db.prepare('SELECT timezone FROM learner_profiles WHERE user_id = ?').get(studentId)
  return localDateInZone(profile?.timezone || DEFAULT_TIMEZONE, Date.now())
}

/* ── P9 师生授权 ── */

function hasActiveRelation(db, teacherId, studentId) {
  return !!db.prepare("SELECT 1 FROM teacher_students WHERE teacher_id = ? AND student_id = ? AND status = 'active' AND revoked_at IS NULL")
    .get(teacherId, studentId)
}

/** 目标学员:有 learner 角色且有 learner_profiles。 */
function findStudent(db, id) {
  return db.prepare(`
    SELECT u.* FROM users u
    JOIN user_roles r ON r.user_id = u.id AND r.role = 'learner'
    JOIN learner_profiles lp ON lp.user_id = u.id
    WHERE u.id = ? AND u.status = 'active'`).get(id) ?? null
}

/**
 * 老师端点统一授权(规格 P9):学员不存在或越权一律 404「学员不存在」,不暴露存在性;
 * 学员存在但无关系时写审计 teacher.authz-denied;admin 不受师生关系限制。
 * 撤回后立即失效:关系查询要求 status='active' AND revoked_at IS NULL。
 */
function requireStudentAccess(db, session, studentId, action) {
  const student = findStudent(db, studentId)
  const roles = rolesOf(db, session.row.id)
  const allowed = student && (
    roles.includes('admin')
    || (roles.includes('teacher') && hasActiveRelation(db, session.row.id, student.id))
  )
  if (!allowed) {
    if (student) writeAudit(db, session.row.id, 'teacher.authz-denied', student.id, { action })
    const error = new Error('学员不存在')
    error.status = 404
    throw error
  }
  return student
}

/** 当前用户可见的学员集合:teacher 只见被分配学员;admin 见全部。 */
function accessibleStudents(db, session) {
  const roles = rolesOf(db, session.row.id)
  const base = `
    SELECT u.id, u.username, u.display_name AS displayName, u.status, lp.timezone
    FROM users u
    JOIN user_roles r ON r.user_id = u.id AND r.role = 'learner'
    JOIN learner_profiles lp ON lp.user_id = u.id`
  if (roles.includes('admin')) return db.prepare(`${base} WHERE u.status = 'active' ORDER BY u.created_at ASC`).all()
  return db.prepare(`
    ${base}
    JOIN teacher_students ts ON ts.student_id = u.id AND ts.teacher_id = ?
      AND ts.status = 'active' AND ts.revoked_at IS NULL
    WHERE u.status = 'active'
    ORDER BY u.created_at ASC`).all(session.row.id)
}

function messageView(row) {
  return {
    id: row.id, teacherId: row.teacherId, teacherName: row.teacherName,
    studentId: row.studentId, studentName: row.studentName,
    senderUserId: row.senderUserId, senderId: row.senderUserId,
    senderName: row.senderRole === 'learner' ? row.studentName : row.teacherName,
    senderRole: row.senderRole,
    content: row.content, text: row.content,
    refType: row.refType, kind: row.refType === 'praise' ? 'praise' : 'message',
    refId: row.refId, readAt: row.readAt, createdAt: row.createdAt,
  }
}

function messageRows(db, teacherId, studentId, limit = 50) {
  return db.prepare(`
    SELECT m.id, m.teacher_id AS teacherId, t.display_name AS teacherName,
      m.student_id AS studentId, s.display_name AS studentName,
      m.sender_user_id AS senderUserId, m.sender_role AS senderRole, m.content,
      m.ref_type AS refType, m.ref_id AS refId, m.read_at AS readAt, m.created_at AS createdAt
    FROM teacher_student_messages m
    JOIN users t ON t.id = m.teacher_id JOIN users s ON s.id = m.student_id
    WHERE (? IS NULL OR m.teacher_id = ?) AND m.student_id = ?
    ORDER BY m.created_at DESC, m.id DESC LIMIT ?`).all(teacherId, teacherId, studentId, limit).reverse().map(messageView)
}

function unreadFor(db, teacherId, studentId, recipientId) {
  return db.prepare(`SELECT COUNT(*) AS n FROM teacher_student_messages
    WHERE teacher_id = ? AND student_id = ? AND read_at IS NULL
      AND CASE WHEN ? = student_id THEN sender_role <> 'learner' ELSE sender_role = 'learner' END`)
    .get(teacherId, studentId, recipientId).n
}

function learnerMessageView(session, roles, studentId) {
  if (!roles.includes('learner')) return false
  if (studentId) return studentId === session.row.id
  return !roles.includes('teacher')
}

function boundTeachers(db, studentId) {
  return db.prepare(`SELECT u.id, u.display_name AS displayName, u.username
    FROM teacher_students ts JOIN users u ON u.id = ts.teacher_id
    JOIN user_roles r ON r.user_id = u.id AND r.role = 'teacher'
    WHERE ts.student_id = ? AND ts.status = 'active' AND ts.revoked_at IS NULL AND u.status = 'active'
    ORDER BY ts.assigned_at, u.id`).all(studentId)
}

function messageTeacher(db, id) {
  return db.prepare(`SELECT u.id, u.display_name AS displayName, u.username FROM users u
    JOIN user_roles r ON r.user_id = u.id AND r.role = 'teacher'
    WHERE u.id = ? AND u.status = 'active'`).get(id)
}

function handleMessagesGet(db, req, res, url) {
  const session = requireUser(db, req)
  const roles = rolesOf(db, session.row.id)
  const studentId = url.searchParams.get('studentId')
  const rawLimit = Number(url.searchParams.get('limit') ?? 50)
  const limit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 100) : 50
  if (learnerMessageView(session, roles, studentId)) {
    if (studentId && studentId !== session.row.id) return sendJson(res, 403, { error: '没有权限查看该留言' })
    const teachers = boundTeachers(db, session.row.id)
    const messages = teachers.flatMap((teacher) => messageRows(db, teacher.id, session.row.id, limit))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt)).slice(-limit)
    return sendJson(res, 200, { messages, unreadCount: teachers.reduce((sum, teacher) => sum + unreadFor(db, teacher.id, session.row.id, session.row.id), 0), teachers })
  }
  requireRole(db, req, ['teacher', 'admin'])
  if (studentId) {
    const student = requireStudentAccess(db, session, studentId, 'messages-read')
    const teacherId = roles.includes('admin') ? (url.searchParams.get('teacherId') || null) : session.row.id
    const teacher = messageTeacher(db, teacherId)
    if (!teacher && !roles.includes('admin')) return sendJson(res, 404, { error: '老师不存在' })
    const messages = messageRows(db, teacherId, student.id, limit)
    const unreadCount = db.prepare(`SELECT COUNT(*) AS n FROM teacher_student_messages WHERE student_id = ?
      AND (? IS NULL OR teacher_id = ?) AND sender_role = 'learner' AND read_at IS NULL`).get(student.id, teacherId, teacherId).n
    return sendJson(res, 200, { messages, unreadCount, student: { id: student.id, displayName: student.display_name } })
  }
  const students = accessibleStudents(db, session)
  const teacherId = roles.includes('admin') ? null : session.row.id
  const summaries = new Map(db.prepare(`SELECT student_id AS studentId,
    SUM(CASE WHEN sender_role = 'learner' AND read_at IS NULL THEN 1 ELSE 0 END) AS unreadCount,
    (SELECT content FROM teacher_student_messages latest WHERE latest.student_id = m.student_id
      AND (? IS NULL OR latest.teacher_id = ?) ORDER BY created_at DESC, id DESC LIMIT 1) AS lastMessage
    FROM teacher_student_messages m WHERE (? IS NULL OR teacher_id = ?) GROUP BY student_id`)
    .all(teacherId, teacherId, teacherId, teacherId).map((row) => [row.studentId, row]))
  const threads = students.map((student) => ({ studentId: student.id, studentName: student.displayName,
    lastMessage: summaries.get(student.id)?.lastMessage ?? null, unreadCount: summaries.get(student.id)?.unreadCount ?? 0 }))
  const totalUnread = threads.reduce((sum, thread) => sum + thread.unreadCount, 0)
  const studentIds = students.map((s) => s.id)
  const messages = studentIds.length
    ? db.prepare(`SELECT m.id, m.teacher_id AS teacherId, t.display_name AS teacherName,
        m.student_id AS studentId, s.display_name AS studentName,
        m.sender_user_id AS senderUserId, m.sender_role AS senderRole, m.content,
        m.ref_type AS refType, m.ref_id AS refId, m.read_at AS readAt, m.created_at AS createdAt
      FROM teacher_student_messages m
      JOIN users t ON t.id = m.teacher_id JOIN users s ON s.id = m.student_id
      WHERE (? IS NULL OR m.teacher_id = ?) AND m.student_id IN (${studentIds.map(() => '?').join(',')})
      ORDER BY m.created_at DESC, m.id DESC LIMIT ?`).all(teacherId, teacherId, ...studentIds, limit).reverse().map(messageView)
    : []
  return sendJson(res, 200, { threads, totalUnread, messages, unreadCount: totalUnread })
}

async function handleMessagesPost(db, req, res) {
  const session = requireUser(db, req)
  const body = await readJson(req)
  const rawContent = typeof body.content === 'string' ? body.content : typeof body.text === 'string' ? body.text : null
  const content = String(rawContent ?? '').trim()
  if (typeof rawContent !== 'string' || content.length < 1 || content.length > 500) return sendJson(res, 400, { error: '留言长度应为 1-500 字' })
  if (body.kind != null && !['message', 'praise'].includes(body.kind)) return sendJson(res, 400, { error: '留言类型无效' })
  const effectiveRefType = body.refType !== undefined ? body.refType : (body.kind === 'praise' ? 'praise' : null)
  if (effectiveRefType != null && !['assignment', 'score', 'video', 'praise'].includes(effectiveRefType)) return sendJson(res, 400, { error: '留言引用类型无效' })
  if (body.refId != null && typeof body.refId !== 'string') return sendJson(res, 400, { error: '留言引用 ID 无效' })
  const roles = rolesOf(db, session.row.id)
  let teacherId = String(body.teacherId ?? '') || null
  let studentId = String(body.studentId ?? '') || null
  const asLearner = learnerMessageView(session, roles, studentId)
  if (asLearner) {
    studentId = session.row.id
    if (!teacherId && body.recipientUserId) teacherId = String(body.recipientUserId)
    if (!teacherId) teacherId = boundTeachers(db, studentId)[0]?.id
    if (!teacherId) return sendJson(res, 409, { error: '尚未绑定指导老师，请联系老师或管理员绑定后再留言' })
    if (!boundTeachers(db, studentId).some((teacher) => teacher.id === teacherId)) return sendJson(res, 403, { error: '没有权限向该老师留言' })
  } else {
    requireRole(db, req, ['teacher', 'admin'])
    if (!studentId && body.recipientUserId) studentId = String(body.recipientUserId)
    const student = requireStudentAccess(db, session, studentId, 'messages-send')
    studentId = student.id
    teacherId = roles.includes('admin') ? String(body.teacherId || boundTeachers(db, studentId)[0]?.id || session.row.id) : session.row.id
    if (!messageTeacher(db, teacherId) && teacherId !== session.row.id) return sendJson(res, 404, { error: '老师不存在' })
  }
  const payload = { teacherId, studentId, content, refType: effectiveRefType ?? null, refId: body.refId ?? null }
  const key = req.headers['idempotency-key'] === undefined ? null : requireIdempotencyKey(req)
  const save = () => {
    const id = crypto.randomUUID(); const createdAt = nowIso()
    db.prepare(`INSERT INTO teacher_student_messages(id, teacher_id, student_id, sender_user_id, sender_role, content, ref_type, ref_id, created_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(id, teacherId, studentId, session.row.id, asLearner ? 'learner' : roles.includes('admin') ? 'admin' : 'teacher', content, payload.refType, payload.refId, createdAt)
    const row = db.prepare(`SELECT m.id, m.teacher_id AS teacherId, t.display_name AS teacherName, m.student_id AS studentId, s.display_name AS studentName, m.sender_user_id AS senderUserId, m.sender_role AS senderRole, m.content, m.ref_type AS refType, m.ref_id AS refId, m.read_at AS readAt, m.created_at AS createdAt FROM teacher_student_messages m JOIN users t ON t.id = m.teacher_id JOIN users s ON s.id = m.student_id WHERE m.id = ?`).get(id)
    return { status: 201, body: { message: messageView(row), unreadCount: unreadFor(db, teacherId, studentId, session.row.id) } }
  }
  const result = key ? runIdempotent(db, session.row.id, key, save, payload, { method: req.method, path: req.url }) : save()
  sendJson(res, result.status, result.body)
}

async function handleMessagesRead(db, req, res) {
  const session = requireUser(db, req); const body = await readJson(req); const roles = rolesOf(db, session.row.id)
  if (body.messageIds !== undefined && (!Array.isArray(body.messageIds) || body.messageIds.length > 500 || body.messageIds.some((id) => typeof id !== 'string'))) return sendJson(res, 400, { error: 'messageIds 无效' })
  const asLearner = learnerMessageView(session, roles, body.studentId)
  let where; let args
  if (asLearner) {
    const teachers = boundTeachers(db, session.row.id).map((teacher) => teacher.id)
    if (body.teacherId && !teachers.includes(body.teacherId)) return sendJson(res, 404, { error: '老师不存在' })
    if (!teachers.length) return sendJson(res, 200, { marked: 0, unreadCount: 0 })
    where = `student_id = ? AND teacher_id IN (${teachers.map(() => '?').join(',')}) AND sender_role <> 'learner'`
    args = [session.row.id, ...teachers]
  } else {
    requireRole(db, req, ['teacher', 'admin'])
    const students = accessibleStudents(db, session).map((student) => student.id)
    if (body.studentId && !students.includes(body.studentId)) return sendJson(res, 404, { error: '学员不存在' })
    if (!students.length) return sendJson(res, 200, { marked: 0, unreadCount: 0 })
    const teacherId = roles.includes('admin') ? body.teacherId || null : session.row.id
    where = `(? IS NULL OR teacher_id = ?) AND student_id IN (${students.map(() => '?').join(',')}) AND sender_role = 'learner'`
    args = [teacherId, teacherId, ...students]
  }
  if (body.studentId) { where += ' AND student_id = ?'; args.push(body.studentId) }
  if (body.teacherId) { where += ' AND teacher_id = ?'; args.push(body.teacherId) }
  if (body.messageIds) { where += ` AND id IN (${body.messageIds.map(() => '?').join(',') || 'NULL'})`; args.push(...body.messageIds) }
  const marked = db.prepare(`UPDATE teacher_student_messages SET read_at = ? WHERE ${where} AND read_at IS NULL`).run(nowIso(), ...args).changes
  const unreadCount = db.prepare(`SELECT COUNT(*) AS n FROM teacher_student_messages WHERE ${where} AND read_at IS NULL`).get(...args).n
  sendJson(res, 200, { marked, unreadCount })
}

/* ── 任务(assignment)视图:状态词汇映射 + payload 展开 + expired 派生 ── */

function assignmentView(row, today) {
  const payload = JSON.parse(row.payload_json)
  let status = row.status === 'assigned' ? 'pending' : row.status === 'cancelled' ? 'withdrawn' : row.status
  if (status === 'pending' && payload.dueDate && today && payload.dueDate < today) status = 'expired'
  return {
    id: row.id,
    studentId: row.student_id,
    teacherId: row.teacher_id,
    scoreId: row.score_id ?? null,
    /* 结构化字段(可空列,旧数据为 NULL):标题缺省时前端回退展示 text */
    title: row.title ?? null,
    techniqueId: row.technique_id ?? null,
    text: payload.text ?? '',
    targetMinutes: payload.targetMinutes ?? null,
    targetRepetitions: payload.targetRepetitions ?? null,
    dueDate: payload.dueDate ?? null,
    status,
    assignedAt: row.assigned_at,
    completedAt: row.completed_at ?? null,
  }
}

/** 解析任务字段(P9):text 必填;targetMinutes/targetRepetitions/dueDate 可选。 */
function parseAssignmentFields(body, existingPayload = null) {
  const source = existingPayload ?? {}
  const text = body.text === undefined ? source.text : String(body.text).trim()
  if (!text) return { error: '练习任务不能为空' }
  const payload = { text }
  for (const field of ['targetMinutes', 'targetRepetitions']) {
    const value = body[field] === undefined ? source[field] : body[field]
    if (value === null || value === undefined) continue
    const number = Number(value)
    if (!Number.isInteger(number) || number < 1 || number > 100_000) return { error: `${field} 应为正整数` }
    payload[field] = number
  }
  const dueDate = body.dueDate === undefined ? source.dueDate : body.dueDate
  if (dueDate !== null && dueDate !== undefined && dueDate !== '') {
    if (!DATE_RE.test(String(dueDate))) return { error: 'dueDate 格式应为 YYYY-MM-DD' }
    payload.dueDate = String(dueDate)
  }
  return { payload }
}

/**
 * 结构化标注(任务标题/技巧,可空列):undefined=保持现状(PATCH 合并),
 * null 或空串=清除;标题 1-80 字;技巧须命中 62 项技巧树目录(SKILL_TREE)。
 */
function parseAssignmentMeta(body, existing = { title: null, techniqueId: null }) {
  let title = existing.title ?? null
  if (body.title !== undefined) {
    const value = body.title === null ? '' : String(body.title).trim()
    if (!value) title = null
    else if (value.length > 80) return { error: '任务标题应为 1-80 字' }
    else title = value
  }
  let techniqueId = existing.techniqueId ?? null
  if (body.techniqueId !== undefined) {
    const value = body.techniqueId === null ? '' : String(body.techniqueId).trim()
    if (!value) techniqueId = null
    else if (!SKILL_TREE_BY_ID[value]) return { error: '未认识的技巧' }
    else techniqueId = value
  }
  return { meta: { title, techniqueId } }
}

/* ── 老师 ── */

function handleStudents(db, req, res) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const students = accessibleStudents(db, session)
  const stats = db.prepare(`
    SELECT
      (SELECT COALESCE(SUM(seconds), 0) FROM practice_sessions WHERE user_id = ?) AS totalSeconds,
      (SELECT MAX(date) FROM checkins WHERE user_id = ?) AS lastCheckinDate,
      (SELECT title FROM scores WHERE user_id = ? AND is_current = 1 AND deleted_at IS NULL) AS currentScoreTitle`)
  sendJson(res, 200, {
    students: students.map((student) => ({
      id: student.id,
      username: student.username,
      displayName: student.displayName,
      status: student.status,
      ...stats.get(student.id, student.id, student.id),
    })),
  })
}

/** 学员详情(P9):在原有基础上补齐今日/本周分钟、曲谱历史、最近 20 条会话、AI 点评与老师评语并排、技能现状、当前世界、最近彩蛋。 */
function handleStudentDetail(db, req, res, url, params) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const student = requireStudentAccess(db, session, params.id, 'student-detail')
  const userId = student.id
  const timezone = db.prepare('SELECT timezone FROM learner_profiles WHERE user_id = ?').get(userId)?.timezone || DEFAULT_TIMEZONE
  const today = localDateInZone(timezone, Date.now())
  const weekStart = dayAdd(today, -((new Date(`${today}T00:00:00Z`).getUTCDay() + 6) % 7))

  const checkins = db.prepare('SELECT date, source, minutes FROM checkins WHERE user_id = ? ORDER BY date DESC LIMIT 30').all(userId)
  const totals = db.prepare('SELECT COALESCE(SUM(seconds), 0) AS totalSeconds, COUNT(*) AS sessionCount FROM practice_sessions WHERE user_id = ?').get(userId)
  const currentScore = db.prepare('SELECT id, title, score_key AS scoreKey FROM scores WHERE user_id = ? AND is_current = 1 AND deleted_at IS NULL').get(userId) ?? null
  const scoreHistory = db.prepare(`
    SELECT id, title, score_key AS scoreKey, version, is_current AS isCurrent, created_at AS createdAt
    FROM scores WHERE user_id = ? AND deleted_at IS NULL ORDER BY created_at DESC`).all(userId)
  const ratings = db.prepare('SELECT technique_id AS techniqueId, tier, note, rated_at AS ratedAt FROM ratings WHERE student_id = ? ORDER BY rated_at DESC').all(userId)
  // AI 点评与老师评语并排返回,老师一屏对照
  const videos = db.prepare(`
    SELECT id, title, status, ai_comment AS aiComment, teacher_comment AS teacherComment, created_at AS createdAt
    FROM video_reviews WHERE user_id = ? ORDER BY created_at DESC`).all(userId)
    .map((v) => ({ ...v, teacherTimestampNotes: parseTeacherTimestampNotes(v.teacherComment) }))
  const recentSessions = db.prepare(`
    SELECT id, score_id AS scoreId, started_at AS startedAt, ended_at AS endedAt, seconds, source
    FROM practice_sessions WHERE user_id = ? ORDER BY started_at DESC LIMIT 20`).all(userId)
  const worldRow = db.prepare('SELECT world_id AS worldId, generation_version AS generationVersion, profile_json AS profileJson FROM world_profiles WHERE user_id = ?').get(userId)
  // 世界 id 是实例 UUID,直接展示不可读;从档案 JSON 取主题名(如「星光森林」)给老师看。
  let currentWorld = null
  if (worldRow) {
    let worldName = null
    try { worldName = JSON.parse(worldRow.profileJson)?.world?.theme ?? null } catch { worldName = null }
    currentWorld = { worldId: worldRow.worldId, generationVersion: worldRow.generationVersion, worldName }
  }
  const recentChests = db.prepare(`
    SELECT date, status, reward_json, opened_at AS openedAt FROM chest_entitlements
    WHERE user_id = ? AND date >= ? ORDER BY date DESC`).all(userId, dayAdd(today, -7))
    .map((row) => ({
      date: row.date,
      status: row.status,
      openedAt: row.openedAt ?? null,
      reward: row.reward_json ? JSON.parse(row.reward_json) : null,
    }))

  // Match the learner's current-profile date display without changing saved seconds.
  const byDate = practiceSecondsByProfileDate(db, userId, timezone)
  const todaySeconds = byDate.get(today) ?? 0
  const weekSeconds = [...byDate].reduce((sum, [date, seconds]) => sum + (date >= weekStart && date <= today ? seconds : 0), 0)

  // 完成证据:任务「完成」只表示学员标记完成要求,不证明演奏正确;附完成时间与关联会话数供老师核对
  const assignments = db.prepare('SELECT * FROM assignments WHERE student_id = ? ORDER BY assigned_at DESC').all(userId)
    .map((row) => {
      const evidence = row.score_id
        ? db.prepare('SELECT COUNT(*) AS n FROM practice_sessions WHERE user_id = ? AND score_id = ? AND started_at >= ?').get(userId, row.score_id, row.assigned_at).n
        : db.prepare('SELECT COUNT(*) AS n FROM practice_sessions WHERE user_id = ? AND started_at >= ?').get(userId, row.assigned_at).n
      return { ...assignmentView(row, today), evidenceSessionCount: evidence }
    })

  sendJson(res, 200, {
    student: { id: student.id, username: student.username, displayName: student.display_name, status: student.status },
    points: totalPoints(db, userId),
    timezone,
    todayMinutes: Math.floor(todaySeconds / 60),
    weekMinutes: Math.floor(weekSeconds / 60),
    pendingRatingAwards: pendingRatingAwardsFor(db, userId),
    checkins, totals, currentScore, scoreHistory, ratings, assignments, videos, recentSessions, currentWorld, recentChests,
  })
}

/* ── 任务:新建/编辑/撤回/复制/批量分配(P9) ── */

async function handleAssign(db, req, res) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const student = requireStudentAccess(db, session, String(body.studentId ?? ''), 'assign')
  const { payload, error } = parseAssignmentFields(body)
  if (error) return sendJson(res, 400, { error })
  const { meta, error: metaError } = parseAssignmentMeta(body)
  if (metaError) return sendJson(res, 400, { error: metaError })
  const teacherId = session.row.id

  const result = runIdempotent(db, teacherId, key, () => {
    const id = crypto.randomUUID()
    const now = nowIso()
    db.prepare('INSERT INTO assignments(id, student_id, teacher_id, score_id, payload_json, status, assigned_at, title, technique_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, student.id, teacherId, body.scoreId ? String(body.scoreId) : null, JSON.stringify(payload), 'pending', now, meta.title, meta.techniqueId)
    writeAudit(db, teacherId, 'teacher.assign', student.id, { assignmentId: id, ...meta, ...payload })
    const row = db.prepare('SELECT * FROM assignments WHERE id = ?').get(id)
    return { status: 201, body: { assignment: assignmentView(row, todayFor(db, student.id)) } }
  }, body)
  sendJson(res, result.status, result.body)
}

async function handleBatchAssign(db, req, res) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const studentIds = Array.isArray(body.studentIds) ? [...new Set(body.studentIds.map(String))] : []
  if (studentIds.length === 0 || studentIds.length > 50) return sendJson(res, 400, { error: 'studentIds 应为 1-50 个学员' })
  const { payload, error } = parseAssignmentFields(body)
  if (error) return sendJson(res, 400, { error })
  const { meta, error: metaError } = parseAssignmentMeta(body)
  if (metaError) return sendJson(res, 400, { error: metaError })
  // 先逐个校验授权:任一越权整个请求 404(并记审计),不落任何行
  const students = studentIds.map((id) => requireStudentAccess(db, session, id, 'assign-batch'))

  const result = runIdempotent(db, session.row.id, key, () => {
    const now = nowIso()
    const assignments = students.map((student) => {
      const id = crypto.randomUUID()
      db.prepare('INSERT INTO assignments(id, student_id, teacher_id, score_id, payload_json, status, assigned_at, title, technique_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(id, student.id, session.row.id, body.scoreId ? String(body.scoreId) : null, JSON.stringify(payload), 'pending', now, meta.title, meta.techniqueId)
      writeAudit(db, session.row.id, 'teacher.assign', student.id, { assignmentId: id, batch: true, ...meta, ...payload })
      return assignmentView(db.prepare('SELECT * FROM assignments WHERE id = ?').get(id), todayFor(db, student.id))
    })
    return { status: 201, body: { assignments } }
  }, body)
  sendJson(res, result.status, result.body)
}

async function handlePatchAssignment(db, req, res, url, params) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const row = db.prepare('SELECT * FROM assignments WHERE id = ?').get(params.id)
  if (!row) return sendJson(res, 404, { error: '任务不存在' })
  requireStudentAccess(db, session, row.student_id, 'assignment-update')

  const current = assignmentView(row, todayFor(db, row.student_id)).status
  if (current === 'completed') return sendJson(res, 409, { error: '任务已完成，不能再修改' })
  let nextStatus = row.status === 'assigned' ? 'pending' : row.status === 'cancelled' ? 'withdrawn' : row.status
  if (body.status !== undefined) {
    const requested = String(body.status)
    const allowed = (requested === 'withdrawn' && nextStatus !== 'withdrawn') || (requested === 'pending' && nextStatus === 'withdrawn')
    if (!allowed) return sendJson(res, 400, { error: '任务状态只能撤回(withdrawn)或恢复为 pending' })
    nextStatus = requested
  }
  if (nextStatus === 'withdrawn' && body.status === undefined && body.text === undefined
    && body.targetMinutes === undefined && body.targetRepetitions === undefined && body.dueDate === undefined
    && body.title === undefined && body.techniqueId === undefined) {
    return sendJson(res, 400, { error: '没有需要更新的任务字段' })
  }
  const { payload, error } = parseAssignmentFields(body, JSON.parse(row.payload_json))
  if (error) return sendJson(res, 400, { error })
  const { meta, error: metaError } = parseAssignmentMeta(body, { title: row.title, techniqueId: row.technique_id })
  if (metaError) return sendJson(res, 400, { error: metaError })

  const result = runIdempotent(db, session.row.id, key, () => {
    db.prepare('UPDATE assignments SET status = ?, payload_json = ?, title = ?, technique_id = ? WHERE id = ?')
      .run(nextStatus, JSON.stringify(payload), meta.title, meta.techniqueId, params.id)
    writeAudit(db, session.row.id, 'teacher.assignment-update', row.student_id, { assignmentId: params.id, status: nextStatus, ...meta, ...payload })
    const updated = db.prepare('SELECT * FROM assignments WHERE id = ?').get(params.id)
    return { status: 200, body: { assignment: assignmentView(updated, todayFor(db, row.student_id)) } }
  }, body)
  sendJson(res, result.status, result.body)
}

async function handleDuplicateAssignment(db, req, res, url, params) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const key = requireIdempotencyKey(req)
  const row = db.prepare('SELECT * FROM assignments WHERE id = ?').get(params.id)
  if (!row) return sendJson(res, 404, { error: '任务不存在' })
  requireStudentAccess(db, session, row.student_id, 'assignment-duplicate')

  const result = runIdempotent(db, session.row.id, key, () => {
    const id = crypto.randomUUID()
    const now = nowIso()
    db.prepare('INSERT INTO assignments(id, student_id, teacher_id, score_id, payload_json, status, assigned_at, title, technique_id) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, row.student_id, session.row.id, row.score_id, row.payload_json, 'pending', now, row.title ?? null, row.technique_id ?? null)
    writeAudit(db, session.row.id, 'teacher.assignment-duplicate', row.student_id, { assignmentId: id, from: row.id })
    const created = db.prepare('SELECT * FROM assignments WHERE id = ?').get(id)
    return { status: 201, body: { assignment: assignmentView(created, todayFor(db, row.student_id)) } }
  })
  sendJson(res, result.status, result.body)
}

/* ── 技能评级:提交 + 奖励预览 + 补发(P9) ── */

function awardForTier(db, studentId, techniqueId, tier, now) {
  const points = TIER_POINTS[tier]
  const ledger = db.prepare('INSERT OR IGNORE INTO point_ledger(id, user_id, type, amount, reference_id, created_at) VALUES(?, ?, ?, ?, ?, ?)')
    .run(crypto.randomUUID(), studentId, 'teacher-rating', points, `teacher-rating:${techniqueId}:${tier}`, now)
  db.prepare('INSERT OR IGNORE INTO inventory(user_id, item_id, acquired_at) VALUES(?, ?, ?)').run(studentId, TIER_MEDAL[tier], now)
  return ledger.changes > 0 ? { points, medalItemId: TIER_MEDAL[tier] } : null
}

function latestTierBefore(db, studentId, techniqueId, ratedAt, excludeId = null) {
  const row = excludeId
    ? db.prepare(`SELECT tier FROM ratings WHERE student_id = ? AND technique_id = ?
        AND (rated_at < ? OR (rated_at = ? AND rowid < (SELECT rowid FROM ratings WHERE id = ?)))
        ORDER BY rated_at DESC, rowid DESC LIMIT 1`)
      .get(studentId, techniqueId, ratedAt, ratedAt, excludeId)
    : db.prepare('SELECT tier FROM ratings WHERE student_id = ? AND technique_id = ? ORDER BY rated_at DESC, rowid DESC LIMIT 1')
      .get(studentId, techniqueId)
  return row?.tier ?? null
}

function pendingRatingAwardsFor(db, studentId) {
  const audits = db.prepare("SELECT payload_json FROM audit_logs WHERE action = 'teacher.reward-pending' AND target_user_id = ? ORDER BY created_at DESC, rowid DESC").all(studentId)
  const ratingById = db.prepare('SELECT * FROM ratings WHERE id = ? AND student_id = ?')
  const ledgerFor = db.prepare("SELECT 1 FROM point_ledger WHERE user_id = ? AND type = 'teacher-rating' AND reference_id = ?")
  const medalFor = db.prepare('SELECT 1 FROM inventory WHERE user_id = ? AND item_id = ?')
  const seen = new Set()
  const pending = []
  for (const audit of audits) {
    let ratingId
    try { ratingId = JSON.parse(audit.payload_json)?.ratingId } catch { continue }
    if (typeof ratingId !== 'string' || seen.has(ratingId)) continue
    seen.add(ratingId)
    const rating = ratingById.get(ratingId, studentId)
    if (!rating || !TECHNIQUE_IDS.includes(rating.technique_id) || !TIER_ORDER.includes(rating.tier)) continue
    const previousTier = latestTierBefore(db, studentId, rating.technique_id, rating.rated_at, rating.id)
    if (previousTier && TIER_ORDER.indexOf(rating.tier) <= TIER_ORDER.indexOf(previousTier)) continue
    if (ledgerFor.get(studentId, `teacher-rating:${rating.technique_id}:${rating.tier}`)
      && medalFor.get(studentId, TIER_MEDAL[rating.tier])) continue
    pending.push({ ratingId: rating.id, studentId, techniqueId: rating.technique_id, tier: rating.tier })
  }
  return pending
}

/** 评级前奖励预览(P9):返回积分/奖章/是否已发过;同级复评不重复发奖会明确提示。 */
function handleRatingPreview(db, req, res, url) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const student = requireStudentAccess(db, session, String(url.searchParams.get('studentId') ?? ''), 'rating-preview')
  const techniqueId = String(url.searchParams.get('techniqueId') ?? '')
  if (!TECHNIQUE_IDS.includes(techniqueId)) return sendJson(res, 400, { error: '未认识的技能' })
  const tier = String(url.searchParams.get('tier') ?? '')
  if (!TIER_ORDER.includes(tier)) return sendJson(res, 400, { error: '评级应为 D/C/B/A/S' })

  const previousTier = latestTierBefore(db, student.id, techniqueId, nowIso())
  const upgraded = !previousTier || TIER_ORDER.indexOf(tier) > TIER_ORDER.indexOf(previousTier)
  const alreadyAwarded = !!db.prepare("SELECT 1 FROM point_ledger WHERE user_id = ? AND type = 'teacher-rating' AND reference_id = ?")
    .get(student.id, `teacher-rating:${techniqueId}:${tier}`)
  sendJson(res, 200, {
    preview: {
      techniqueId,
      tier,
      points: TIER_POINTS[tier],
      medalItemId: TIER_MEDAL[tier],
      previousTier,
      alreadyAwarded,
      wouldAward: upgraded && !alreadyAwarded,
      hint: alreadyAwarded ? '该技能该级别已发过奖，同级复评不会重复发放' : upgraded ? '提交后将发放积分与奖章' : '降级或平级不发放奖励，已发积分不扣回',
    },
  })
}

async function handleRate(db, req, res) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const student = requireStudentAccess(db, session, String(body.studentId ?? ''), 'rating')
  const techniqueId = String(body.techniqueId ?? '')
  if (!TECHNIQUE_IDS.includes(techniqueId)) return sendJson(res, 400, { error: '未认识的技能' })
  const tier = String(body.tier ?? '')
  if (!TIER_ORDER.includes(tier)) return sendJson(res, 400, { error: '评级应为 D/C/B/A/S' })
  const note = body.note === undefined ? null : String(body.note).slice(0, 500)
  const teacherId = session.row.id

  const result = runIdempotent(db, teacherId, key, () => {
    const previousTier = latestTierBefore(db, student.id, techniqueId, nowIso())
    const now = nowIso()
    const ratingId = crypto.randomUUID()
    db.prepare('INSERT INTO ratings(id, student_id, teacher_id, technique_id, tier, note, rated_at) VALUES(?, ?, ?, ?, ?, ?, ?)')
      .run(ratingId, student.id, teacherId, techniqueId, tier, note, now)

    // 升级发奖:仅当新评级高于旧评级;teacher-rating 唯一引用兜底,同级复评/降级不发。
    // 发奖出现异常时评级保留、记 teacher.reward-pending,老师可用 retry-award 补发,不重复评级。
    let awarded = null
    let rewardPending = false
    const upgraded = !previousTier || TIER_ORDER.indexOf(tier) > TIER_ORDER.indexOf(previousTier)
    if (upgraded) {
      try {
        awarded = awardForTier(db, student.id, techniqueId, tier, now)
      } catch {
        rewardPending = true
        writeAudit(db, teacherId, 'teacher.reward-pending', student.id, { ratingId, techniqueId, tier })
      }
    }
    writeAudit(db, teacherId, 'teacher.rating', student.id, { ratingId, techniqueId, tier, awarded, rewardPending })
    return {
      status: 201,
      body: { rating: { id: ratingId, techniqueId, tier, note, ratedAt: now }, awarded, rewardPending, points: totalPoints(db, student.id) },
    }
  }, body)
  sendJson(res, result.status, result.body)
}

/** 奖励补发(P9):针对已存在但奖励未入账的评级;幂等(唯一引用兜底),重复调用返回 alreadyAwarded。 */
async function handleRetryAward(db, req, res, url, params) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const key = requireIdempotencyKey(req)
  const rating = db.prepare('SELECT * FROM ratings WHERE id = ?').get(params.id)
  if (!rating) return sendJson(res, 404, { error: '评级不存在' })
  requireStudentAccess(db, session, rating.student_id, 'rating-retry-award')

  const result = runIdempotent(db, session.row.id, key, () => {
    const previousTier = latestTierBefore(db, rating.student_id, rating.technique_id, rating.rated_at, rating.id)
    const upgraded = !previousTier || TIER_ORDER.indexOf(rating.tier) > TIER_ORDER.indexOf(previousTier)
    if (!upgraded) return { status: 409, body: { error: '该评级不是升级，没有待补发的奖励' } }
    const awarded = awardForTier(db, rating.student_id, rating.technique_id, rating.tier, nowIso())
    writeAudit(db, session.row.id, 'teacher.rating-retry-award', rating.student_id, { ratingId: rating.id, techniqueId: rating.technique_id, tier: rating.tier, awarded })
    return {
      status: 200,
      body: { awarded, alreadyAwarded: !awarded, points: totalPoints(db, rating.student_id) },
    }
  })
  sendJson(res, result.status, result.body)
}

/* ── 视频点评(P9):老师只看被授权学员;评语保存即「已点评」;已读写审计 ── */

function handleTeacherVideos(db, req, res) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const roles = rolesOf(db, session.row.id)
  const rows = roles.includes('admin')
    ? db.prepare(`
      SELECT v.id, v.title, v.status, v.file_path AS filePath, v.ai_comment AS aiComment, v.ai_review_json AS aiReviewJson,
        v.teacher_comment AS teacherComment, v.media_state, v.media_cleaned_at, v.created_at AS createdAt,
        u.username AS studentUsername, u.display_name AS studentDisplayName
      FROM video_reviews v JOIN users u ON u.id = v.user_id
      ORDER BY v.created_at DESC, v.id DESC LIMIT 200`).all()
    : db.prepare(`
      SELECT v.id, v.title, v.status, v.file_path AS filePath, v.ai_comment AS aiComment, v.ai_review_json AS aiReviewJson,
        v.teacher_comment AS teacherComment, v.media_state, v.media_cleaned_at, v.created_at AS createdAt,
        u.username AS studentUsername, u.display_name AS studentDisplayName
      FROM video_reviews v
      JOIN users u ON u.id = v.user_id
      JOIN teacher_students ts ON ts.student_id = v.user_id AND ts.teacher_id = ?
        AND ts.status = 'active' AND ts.revoked_at IS NULL
      ORDER BY v.created_at DESC, v.id DESC LIMIT 200`).all(session.row.id)
  sendJson(res, 200, { videos: rows.map(withMediaState) })
}

async function handleTeacherComment(db, req, res) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const video = db.prepare('SELECT * FROM video_reviews WHERE id = ?').get(String(body.videoId ?? ''))
  if (!video) return sendJson(res, 404, { error: '视频不存在' })
  requireStudentAccess(db, session, video.user_id, 'comment')
  const rawComment = typeof body.comment === 'string'
    ? body.comment
    : typeof body.teacherComment === 'string'
      ? body.teacherComment
      : ''
  const merged = mergeTeacherCommentWithTimestampNotes(rawComment, body.timestampNotes)
  if (merged.error) return sendJson(res, 400, { error: merged.error })
  const comment = merged.comment
  if (!comment) return sendJson(res, 400, { error: '评语不能为空' })

  const result = runIdempotent(db, session.row.id, key, () => {
    db.prepare('UPDATE video_reviews SET teacher_comment = ?, teacher_id = ?, updated_at = ? WHERE id = ?')
      .run(comment, session.row.id, nowIso(), video.id)
    writeAudit(db, session.row.id, 'teacher.comment', video.user_id, {
      videoId: video.id,
      comment,
      ...(merged.timestampNotes.length ? { timestampNotes: merged.timestampNotes } : {}),
    })
    return {
      status: 200,
      body: {
        video: {
          id: video.id,
          teacherComment: comment,
          timestampNotes: merged.timestampNotes,
          teacherTimestampNotes: merged.timestampNotes,
        },
      },
    }
  }, body)
  sendJson(res, result.status, result.body)
}

/** 视频已读(P9):video_reviews 不加列,已读用审计表达(teacher.video-read)。 */
async function handleVideoRead(db, req, res, url, params) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const key = requireIdempotencyKey(req)
  const video = db.prepare('SELECT * FROM video_reviews WHERE id = ?').get(params.id)
  if (!video) return sendJson(res, 404, { error: '视频不存在' })
  requireStudentAccess(db, session, video.user_id, 'video-read')

  const result = runIdempotent(db, session.row.id, key, () => {
    const readAt = nowIso()
    writeAudit(db, session.row.id, 'teacher.video-read', video.user_id, { videoId: video.id, readAt })
    return { status: 200, body: { video: { id: video.id, readAt } } }
  })
  sendJson(res, result.status, result.body)
}

async function handleReferenceVideo(db, req, res) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const techniqueId = String(body.techniqueId ?? '')
  if (!TECHNIQUE_IDS.includes(techniqueId)) return sendJson(res, 400, { error: '未认识的技能' })
  const title = String(body.title ?? '').trim()
  const filePath = String(body.filePath ?? '').trim()
  if (!title || !filePath) return sendJson(res, 400, { error: '参考视频需要标题与文件路径' })
  const legacyPath = !filePath.startsWith('/media/') && !filePath.startsWith('reference-videos/')
    && !filePath.includes('://') && !filePath.startsWith('/')
  const relativePath = legacyPath ? `reference-videos/${session.row.id}/${filePath}` : filePath.replace(/^\/media\//, '')
  if (!relativePath.startsWith(`reference-videos/${session.row.id}/`) || relativePath.includes('..')
    || /[\\:%?#\u0000-\u001f]/.test(relativePath) || relativePath.startsWith('/')
    || relativePath.split('/').some((segment) => !segment || segment === '.')) {
    return sendJson(res, 400, { error: '参考视频文件路径无效' })
  }

  const result = runIdempotent(db, session.row.id, key, () => {
    const id = crypto.randomUUID()
    db.prepare('INSERT INTO reference_videos(id, teacher_id, technique_id, title, file_path, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(id, session.row.id, techniqueId, title, filePath, nowIso())
    writeAudit(db, session.row.id, 'teacher.reference-video', null, { id, techniqueId, title })
    return { status: 201, body: { referenceVideo: { id, techniqueId, title, filePath } } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── 教师示范视频文件上传(2026 产品计划:示范视频服务端化) ──
   JSON { techniqueId, title?, fileName, mimeType, base64 };仅教师/管理员可传;
   类型/魔数/大小校验与学员视频上传同口径(routes-media 的白名单与嗅探,大小读 media.uploadMaxBytes);
   落盘 <MEDIA_DIR>/reference-videos/<teacherId>/<uuid>.<ext>,登记行写入 reference_videos,
   file_path 即可播放的 /media/... URL(读取鉴权见 routes-media:教师本人+生效师生关系学员+admin);
   幂等(带请求体指纹),重放返回同一行不重写文件。 */
async function handleReferenceVideoUpload(db, req, res) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req, VIDEO_JSON_LIMIT)
  const techniqueId = String(body.techniqueId ?? '')
  if (!TECHNIQUE_IDS.includes(techniqueId)) return sendJson(res, 400, { error: '未认识的技能' })
  const fileName = String(body.fileName ?? '').trim()
  const mimeType = String(body.mimeType ?? '').trim().toLowerCase()
  const base64 = typeof body.base64 === 'string' ? body.base64 : ''
  if (!fileName) return sendJson(res, 400, { error: '缺少 fileName' })
  if (fileName.length > 200) return sendJson(res, 400, { error: 'fileName 过长' })
  const spec = VIDEO_MIME_WHITELIST[mimeType]
  if (!spec) return sendJson(res, 400, { error: '仅支持 MP4、MOV 或 WebM 视频' })
  if (!base64) return sendJson(res, 400, { error: '缺少 base64 文件内容' })
  const bytes = Buffer.from(base64, 'base64')
  if (bytes.length === 0) return sendJson(res, 400, { error: 'base64 内容无法解码' })
  const uploadMaxBytes = videoUploadMaxBytes(db)
  if (bytes.length > uploadMaxBytes) return sendJson(res, 413, { error: `视频超过 ${Math.round(uploadMaxBytes / 1024 / 1024)}MB 大小上限` })
  const sniffed = sniffVideo(bytes)
  /* 与学员视频同口径:iPhone MOV 品牌互认 mp4 族,webm 必须精确,只拦完全对不上的 */
  if (!sniffed || (sniffed === 'webm') !== (spec.sniff === 'webm')) {
    return sendJson(res, 415, { error: '文件内容与声明的类型不符' })
  }
  const title = String(body.title ?? '').trim() || fileName
  const teacherId = session.row.id

  const result = runIdempotent(db, teacherId, key, () => {
    const id = crypto.randomUUID()
    const rel = `reference-videos/${teacherId}/${crypto.randomUUID()}${spec.ext}`
    const root = resolveMediaDir()
    const full = path.resolve(root, rel)
    if (!full.startsWith(root + path.sep)) {
      const error = new Error('素材路径非法')
      error.status = 400
      throw error
    }
    fs.mkdirSync(path.dirname(full), { recursive: true })
    fs.writeFileSync(full, bytes)
    const filePath = `/media/${rel}`
    db.prepare('INSERT INTO reference_videos(id, teacher_id, technique_id, title, file_path, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(id, teacherId, techniqueId, title, filePath, nowIso())
    writeAudit(db, teacherId, 'teacher.reference-video', null, { id, techniqueId, title, upload: true })
    return { status: 201, body: { referenceVideo: { id, techniqueId, title, filePath } } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── 老师首页待办(P9):只统计被授权学员;不 SELECT file_path 等大文件字段 ── */

function handleTodos(db, req, res) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const students = accessibleStudents(db, session).filter((student) => student.status === 'active')
  const messageTeacherId = rolesOf(db, session.row.id).includes('admin') ? null : session.row.id
  const ids = students.map((student) => student.id)
  const byId = new Map(students.map((student) => [student.id, student]))
  const empty = {
    counts: { pendingVideos: 0, dueSoonAssignments: 0, idleStudents: 0, techniquesToConfirm: 0, pendingRedemptions: 0 },
    pendingVideos: [], dueSoonAssignments: [], idleStudents: [], techniquesToConfirm: [], pendingRedemptions: [], unreadMessageThreads: [], unreadMessages: 0,
  }
  if (ids.length === 0) return sendJson(res, 200, empty)
  const marks = ids.map(() => '?').join(',')

  // 待点评视频:已提交且尚无老师评语
  const pendingVideos = db.prepare(`
    SELECT v.id, v.title, v.user_id AS studentId, v.created_at AS createdAt
    FROM video_reviews v WHERE v.user_id IN (${marks}) AND v.status = 'submitted' AND v.teacher_comment IS NULL
    ORDER BY v.created_at DESC, v.id DESC LIMIT ${TODO_LIST_LIMIT}`).all(...ids)
    .map((row) => ({ ...row, studentUsername: byId.get(row.studentId)?.username }))

  // 即将到期任务:待完成且 dueDate 在学员今天起 48 小时内(含已过期未完成)
  const dueSoonAssignments = db.prepare(`
    SELECT * FROM assignments WHERE student_id IN (${marks}) AND status IN ('assigned', 'pending')
    ORDER BY assigned_at DESC`).all(...ids)
    .map((row) => ({ row, view: assignmentView(row, todayFor(db, row.student_id)) }))
    .filter(({ view }) => view.dueDate && view.dueDate <= dayAdd(todayFor(db, view.studentId), 1))
    .slice(0, TODO_LIST_LIMIT)
    .map(({ view }) => ({ ...view, studentUsername: byId.get(view.studentId)?.username }))

  // 今日未练习学员:学员时区当日没有练习会话
  const sessionProbe = db.prepare('SELECT started_at FROM practice_sessions WHERE user_id = ? AND started_at >= ?')
  const idleStudents = []
  for (const student of students) {
    const today = localDateInZone(student.timezone || DEFAULT_TIMEZONE, Date.now())
    const cutoff = new Date(Date.now() - 40 * 3_600_000).toISOString()
    const practiced = sessionProbe.all(student.id, cutoff)
      .some((row) => localDateInZone(student.timezone || DEFAULT_TIMEZONE, Date.parse(row.started_at)) === today)
    if (!practiced) idleStudents.push({ studentId: student.id, username: student.username, displayName: student.displayName, date: today })
  }

  // 待确认技能:只接受 skill_evidence 的技巧级事实,不把普通计时练习扩展成九项升级申请。
  // self-practice 仅供人工判断; kimi-video suggestion 才是可确认的技能证据。
  const ratedStmt = db.prepare('SELECT technique_id, tier, rated_at FROM ratings WHERE student_id = ? ORDER BY rated_at DESC, id DESC')
  const evidenceStmt = db.prepare(`
    SELECT technique_id AS techniqueId,
      CASE WHEN MAX(CASE WHEN evidence_type = 'kimi-video' AND stage = 'suggestion' THEN 1 ELSE 0 END) = 1
        THEN 'skill-confirmation' ELSE 'practice-only' END AS evidenceState,
      0 AS practiceSeconds,
      MAX(created_at) AS latestEvidenceAt,
      MAX(CASE WHEN evidence_type = 'kimi-video' AND stage = 'suggestion' THEN created_at END) AS latestConfirmableAt
    FROM skill_evidence
    WHERE user_id = ? AND (
      evidence_type = 'self-practice'
      OR (evidence_type = 'kimi-video' AND stage = 'suggestion')
    )
    GROUP BY technique_id
    ORDER BY latestEvidenceAt DESC, technique_id
  `)
  const techniquesToConfirm = []
  const videoEvidence = new Map()
  const scoreTechniques = new Map()
  const videos = db.prepare(`SELECT v.user_id, MAX(v.created_at) AS created_at, s.id AS scoreId, s.draft_json
    FROM (SELECT user_id, score_id, created_at FROM videos WHERE user_id IN (${marks})
      UNION ALL SELECT user_id, score_id, created_at FROM video_reviews WHERE user_id IN (${marks}) AND status = 'submitted') v
    JOIN scores s ON s.id = v.score_id AND s.user_id = v.user_id
    GROUP BY v.user_id, s.id ORDER BY created_at DESC`).all(...ids, ...ids)
  for (const video of videos) {
    if (!scoreTechniques.has(video.scoreId)) {
      let draft
      try { draft = JSON.parse(video.draft_json) } catch { draft = null }
      const explicit = draft?.techniques ?? draft?.techniqueCandidates
      scoreTechniques.set(video.scoreId, [...new Set([...techniquesFromDraft(video.draft_json),
        ...(Array.isArray(explicit) ? explicit.filter((id) => TECHNIQUE_IDS.includes(id)) : [])])])
    }
    for (const techniqueId of scoreTechniques.get(video.scoreId)) {
      const key = `${video.user_id}:${techniqueId}`
      if (!videoEvidence.has(key)) videoEvidence.set(key, { techniqueId, evidenceState: 'skill-confirmation', practiceSeconds: 0, latestEvidenceAt: video.created_at, latestConfirmableAt: video.created_at })
    }
  }
  for (const student of students) {
    const rated = new Map()
    for (const rating of ratedStmt.all(student.id)) {
      if (!rated.has(rating.technique_id)) rated.set(rating.technique_id, rating)
    }
    const evidenceByTechnique = new Map(evidenceStmt.all(student.id).map((row) => [row.techniqueId, row]))
    for (const [key, evidence] of videoEvidence) {
      if (!key.startsWith(`${student.id}:`)) continue
      const existing = evidenceByTechnique.get(evidence.techniqueId)
      if (!existing) {
        evidenceByTechnique.set(evidence.techniqueId, { ...evidence })
      } else {
        if (evidence.latestEvidenceAt > existing.latestEvidenceAt) existing.latestEvidenceAt = evidence.latestEvidenceAt
        if (!existing.latestConfirmableAt || evidence.latestConfirmableAt > existing.latestConfirmableAt) {
          existing.latestConfirmableAt = evidence.latestConfirmableAt
          existing.evidenceState = 'skill-confirmation'
        }
      }
    }
    for (const evidence of evidenceByTechnique.values()) {
      if (!TECHNIQUE_IDS.includes(evidence.techniqueId)) continue
      const rating = rated.get(evidence.techniqueId)
      if (rating && (rating.tier === 'S' || !evidence.latestConfirmableAt || evidence.latestConfirmableAt <= rating.rated_at)) continue
      techniquesToConfirm.push({
        studentId: student.id,
        username: student.username,
        techniqueId: evidence.techniqueId,
        evidenceState: evidence.evidenceState,
        practiceSeconds: evidence.practiceSeconds,
        latestEvidenceAt: evidence.latestEvidenceAt,
      })
    }
  }

  techniquesToConfirm.sort((a, b) => b.latestEvidenceAt.localeCompare(a.latestEvidenceAt))

  // 待发放礼品:我的学员的 pending/approved 兑换(批准后仍等待实际发放)
  const pendingRedemptions = db.prepare(`
    SELECT r.id, r.user_id AS studentId, r.item_id AS itemId, r.item_name AS itemName, r.points, r.status, r.created_at AS createdAt
    FROM redemptions r WHERE r.user_id IN (${marks}) AND r.status IN ('pending', 'approved')
    ORDER BY r.created_at DESC, r.id DESC LIMIT ${TODO_LIST_LIMIT}`).all(...ids)
    .map((row) => ({ ...row, studentUsername: byId.get(row.studentId)?.username }))

  const unreadMessageThreads = db.prepare(`
    SELECT m.student_id AS studentId, u.display_name AS studentName, COUNT(*) AS unreadCount,
      (SELECT content FROM teacher_student_messages x WHERE (? IS NULL OR x.teacher_id = ?)
        AND x.student_id = m.student_id AND x.read_at IS NULL AND x.sender_role = 'learner'
        ORDER BY x.created_at DESC, x.id DESC LIMIT 1) AS lastContent,
      MAX(m.created_at) AS lastCreatedAt
    FROM teacher_student_messages m JOIN users u ON u.id = m.student_id
    WHERE (? IS NULL OR m.teacher_id = ?) AND m.sender_role = 'learner' AND m.read_at IS NULL
      AND m.student_id IN (${marks}) GROUP BY m.student_id
    ORDER BY lastCreatedAt DESC`).all(messageTeacherId, messageTeacherId, messageTeacherId, messageTeacherId, ...ids)
  sendJson(res, 200, {
    counts: {
      pendingVideos: pendingVideos.length,
      dueSoonAssignments: dueSoonAssignments.length,
      idleStudents: idleStudents.length,
      techniquesToConfirm: techniquesToConfirm.length,
      pendingRedemptions: pendingRedemptions.length,
    },
    pendingVideos,
    dueSoonAssignments,
    idleStudents,
    techniquesToConfirm: techniquesToConfirm.slice(0, TODO_LIST_LIMIT),
    pendingRedemptions,
    unreadMessageThreads,
    unreadMessages: unreadMessageThreads.reduce((sum, row) => sum + row.unreadCount, 0),
  })
}

/* ── 近期动态(P9 补齐,对齐「教师待办」原型右栏):聚合被授权学员的
   任务创建/完成、评级确认、视频提交/AI 点评完成/老师点评完成、打卡与练习会话。
   事件时间全部取自源表真实时间戳(点评完成用 teacher.comment 审计时间,不用会被
   媒体清理任务回写的 video_reviews.updated_at),不伪造;按 at DESC + id DESC 稳定排序。 ── */

function handleActivity(db, req, res, url) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const rawLimit = Number(url.searchParams.get('limit') ?? 20)
  const limit = Number.isInteger(rawLimit) ? Math.min(Math.max(rawLimit, 1), 50) : 20
  const students = accessibleStudents(db, session)
  if (students.length === 0) return sendJson(res, 200, { activity: [] })
  const ids = students.map((student) => student.id)
  const byId = new Map(students.map((student) => [student.id, student]))
  const marks = ids.map(() => '?').join(',')
  const assignmentRows = db.prepare(`SELECT * FROM assignments WHERE student_id IN (${marks})
    ORDER BY MAX(assigned_at, COALESCE(completed_at, assigned_at)) DESC, id DESC LIMIT 100`).all(...ids)
  const ratingRows = db.prepare(`SELECT * FROM ratings WHERE student_id IN (${marks}) ORDER BY rated_at DESC, id DESC LIMIT 100`).all(...ids)
  const commentRows = db.prepare(`SELECT a.id, a.actor_user_id, a.target_user_id, a.payload_json, a.created_at, v.title
    FROM audit_logs a LEFT JOIN video_reviews v ON v.id = CASE WHEN json_valid(a.payload_json) THEN json_extract(a.payload_json, '$.videoId') END
      AND v.user_id = a.target_user_id
    WHERE a.action = 'teacher.comment' AND a.target_user_id IN (${marks}) ORDER BY a.created_at DESC, a.id DESC LIMIT 100`).all(...ids)
  const actorIds = [...new Set([...assignmentRows.map((row) => row.teacher_id), ...ratingRows.map((row) => row.teacher_id), ...commentRows.map((row) => row.actor_user_id)].filter(Boolean))]
  const actors = new Map(actorIds.length ? db.prepare(`SELECT id, display_name AS displayName FROM users WHERE id IN (${actorIds.map(() => '?').join(',')})`).all(...actorIds).map((row) => [row.id, row]) : [])
  const todayById = new Map(students.map((student) => [student.id, localDateInZone(student.timezone || DEFAULT_TIMEZONE, Date.now())]))
  const actorOf = (userId) => {
    const student = byId.get(userId)
    if (student) return { id: student.id, name: student.displayName, role: 'student' }
    const user = actors.get(userId)
    return { id: userId, name: user?.displayName ?? userId, role: 'teacher' }
  }
  const events = []

  // 任务:创建(assigned_at)与完成(completed_at)两条独立事件
  for (const row of assignmentRows) {
    const view = assignmentView(row, todayById.get(row.student_id))
    const label = view.title ?? view.text
    events.push({
      id: `assignment.created:${row.id}`, type: 'assignment.created',
      actor: actorOf(row.teacher_id), studentId: row.student_id,
      subject: `布置了任务「${label}」`, at: row.assigned_at,
      href: `assignment:${row.id}`, assignmentId: row.id,
    })
    if (row.completed_at) {
      events.push({
        id: `assignment.completed:${row.id}`, type: 'assignment.completed',
        actor: actorOf(row.student_id), studentId: row.student_id,
        subject: `完成了任务「${label}」`, at: row.completed_at,
        href: `assignment:${row.id}`, assignmentId: row.id,
      })
    }
  }

  // 评级确认(ratings 只增不改,rated_at 即确认时间)
  for (const row of ratingRows) {
    events.push({
      id: `rating.confirmed:${row.id}`, type: 'rating.confirmed',
      actor: actorOf(row.teacher_id), studentId: row.student_id,
      subject: `确认了技能评级（${SKILL_BY_ID[row.technique_id]?.name ?? SKILL_TREE_BY_ID[row.technique_id]?.name ?? row.technique_id} · ${row.tier} 级）`, at: row.rated_at,
      href: `rating:${row.id}`, ratingId: row.id, techniqueId: row.technique_id,
    })
  }

  // 视频:提交(created_at)与 AI 点评完成(点评行创建即 AI 结果落库时刻,新旧链路一致)
  for (const row of db.prepare('SELECT id, user_id, title, ai_comment, created_at FROM video_reviews WHERE user_id IN (' + marks + ') ORDER BY created_at DESC, id DESC LIMIT 100').all(...ids)) {
    events.push({
      id: `video.submitted:${row.id}`, type: 'video.submitted',
      actor: actorOf(row.user_id), studentId: row.user_id,
      subject: videoSubjectVerb(row.title, '提交了练习视频'), at: row.created_at,
      href: `video:${row.id}`, videoId: row.id,
    })
    if (row.ai_comment) {
      events.push({
        id: `video.ai-reviewed:${row.id}`, type: 'video.ai-reviewed',
        actor: actorOf(row.user_id), studentId: row.user_id,
        subject: videoSubjectVerb(row.title, '练习视频') + '的 AI 点评已完成', at: row.created_at,
        href: `video:${row.id}`, videoId: row.id,
      })
    }
  }

  // 老师点评完成:用 teacher.comment 审计时间(updated_at 会被媒体清理回写,不作数)
  for (const row of commentRows) {
    let videoId = null
    try { videoId = JSON.parse(row.payload_json).videoId ?? null } catch { videoId = null }
    const title = row.title
    events.push({
      id: `video.teacher-commented:${row.id}`, type: 'video.teacher-commented',
      actor: actorOf(row.actor_user_id), studentId: row.target_user_id,
      subject: title ? videoSubjectVerb(title, '点评了练习视频') : '点评了一条练习视频',
      at: row.created_at, href: videoId ? `video:${videoId}` : `student:${row.target_user_id}`, videoId,
    })
  }

  // 打卡(created_at 为真实打卡时间;date 为学员本地日)
  for (const row of db.prepare('SELECT id, user_id, date, minutes, created_at FROM checkins WHERE user_id IN (' + marks + ') ORDER BY created_at DESC, id DESC LIMIT 100').all(...ids)) {
    events.push({
      id: `checkin:${row.id}`, type: 'checkin',
      actor: actorOf(row.user_id), studentId: row.user_id,
      subject: `打卡 ${row.date}（${row.minutes} 分钟）`, at: row.created_at,
      href: `student:${row.user_id}`,
    })
  }

  // 练习会话(started_at;有关联曲谱时带上曲名)
  for (const row of db.prepare(`SELECT p.id, p.user_id, p.score_id, p.seconds, p.started_at, s.title AS scoreTitle
    FROM practice_sessions p LEFT JOIN scores s ON s.id = p.score_id AND s.user_id = p.user_id
    WHERE p.user_id IN (${marks}) ORDER BY p.started_at DESC, p.id DESC LIMIT 100`).all(...ids)) {
    const scoreTitle = row.scoreTitle
    events.push({
      id: `practice.session:${row.id}`, type: 'practice.session',
      actor: actorOf(row.user_id), studentId: row.user_id,
      subject: `练习了 ${Math.floor(row.seconds / 60)} 分钟${scoreTitle ? `《${scoreTitle}》` : ''}`, at: row.started_at,
      href: `student:${row.user_id}`,
    })
  }

  events.sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id))
  sendJson(res, 200, { activity: events.slice(0, limit) })
}

/* ── 任务布置选项(只读):技巧树 62 项目录 + 公共曲谱库(已发布示例曲谱)
   + 指定学员的曲谱(单人模式,需师生关系授权;批量/未带 studentId 时不返回)。 ── */
function handleAssignmentOptions(db, req, res, url) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const studentId = String(url.searchParams.get('studentId') ?? '')
  let studentScores = []
  if (studentId) {
    const student = requireStudentAccess(db, session, studentId, 'assignment-options')
    studentScores = db.prepare(`
      SELECT id, title, is_current AS isCurrent FROM scores
      WHERE user_id = ? AND deleted_at IS NULL ORDER BY is_current DESC, updated_at DESC`).all(student.id)
  }
  const { exampleScores } = publishedCatalog(db)
  sendJson(res, 200, {
    techniques: SKILL_TREE.map((node) => ({ id: node.id, name: node.name, card: node.card, cardTitle: node.cardTitle, trackable: node.trackable })),
    libraryScores: exampleScores.map((score) => ({ id: score.id, title: score.title })),
    studentScores: studentScores.map((score) => ({ id: score.id, title: score.title, isCurrent: !!score.isCurrent })),
  })
}

/* ── 礼品发放(P9):老师只能处理自己已绑定学员的兑换 ── */

const TEACHER_REDEMPTION_TRANSITIONS = {
  pending: ['approved'],
  approved: ['fulfilled'],
  fulfilled: [],
}

/**
 * 礼品状态机只开放老师工作流需要的两步:
 * pending → approved → fulfilled。
 * 退款、取消等财务动作仍由独立管理后台处理,避免扩大老师权限。
 */
async function handleTeacherRedemptionTransition(db, req, res, url, params) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const to = String(body.to ?? '')
  if (!['approved', 'fulfilled'].includes(to)) return sendJson(res, 400, { error: '老师只能把兑换标记为 approved 或 fulfilled' })

  const existing = db.prepare('SELECT * FROM redemptions WHERE id = ?').get(params.id)
  if (!existing) return sendJson(res, 404, { error: '兑换记录不存在' })
  requireStudentAccess(db, session, existing.user_id, 'redemption-transition')

  const result = runIdempotent(db, session.row.id, key, () => {
    const row = db.prepare('SELECT * FROM redemptions WHERE id = ?').get(params.id)
    if (!TEACHER_REDEMPTION_TRANSITIONS[row.status]?.includes(to)) {
      return { status: 409, body: { error: `兑换状态不能从 ${row.status} 变为 ${to}` } }
    }
    const now = nowIso()
    db.prepare('UPDATE redemptions SET status = ?, updated_at = ? WHERE id = ?').run(to, now, row.id)
    writeAudit(db, session.row.id, 'teacher.redemption-transition', row.user_id, {
      redemptionId: row.id, from: row.status, to,
    })
    return { status: 200, body: { redemption: { id: row.id, status: to } } }
  }, body)
  sendJson(res, result.status, result.body)
}

/* ── 学员侧配套(任务显示到首页/完成任务/提交视频/看参考视频) ── */

function handleMyAssignments(db, req, res) {
  const session = requireUser(db, req)
  const today = todayFor(db, session.row.id)
  const rows = db.prepare('SELECT * FROM assignments WHERE student_id = ? ORDER BY assigned_at DESC').all(session.row.id)
  sendJson(res, 200, { assignments: rows.map((row) => assignmentView(row, today)) })
}

async function handleCompleteAssignment(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const row = db.prepare('SELECT * FROM assignments WHERE id = ? AND student_id = ?').get(params.id, session.row.id)
  if (!row) return sendJson(res, 404, { error: '任务不存在' })
  const current = assignmentView(row, todayFor(db, session.row.id)).status
  if (current !== 'pending' && current !== 'expired') return sendJson(res, 409, { error: '任务已结束' })

  const result = runIdempotent(db, session.row.id, key, () => {
    const now = nowIso()
    db.prepare("UPDATE assignments SET status = 'completed', completed_at = ? WHERE id = ?").run(now, params.id)
    // 「完成」只表示学员标记完成了任务要求,不证明演奏正确——正确性由老师看视频与评级把关
    return { status: 200, body: { assignment: { id: params.id, status: 'completed', completedAt: now } } }
  })
  sendJson(res, result.status, result.body)
}

/* ── GET /videos:档案卡 + 旧未关联行已迁至 routes-videos.mjs(P4);此处只保留师生域 ── */

function handleReferenceVideoList(db, req, res, url) {
  const session = requireUser(db, req)
  const roles = rolesOf(db, session.row.id)
  const techniqueId = url.searchParams.get('techniqueId')
  const conditions = []
  const args = []
  if (techniqueId) { conditions.push('technique_id = ?'); args.push(techniqueId) }
  if (!roles.includes('admin')) {
    conditions.push(roles.includes('teacher') ? '(teacher_id IS NULL OR teacher_id = ?)' : `(teacher_id IS NULL OR teacher_id IN (
      SELECT teacher_id FROM teacher_students WHERE student_id = ? AND status = 'active' AND revoked_at IS NULL))`)
    args.push(session.row.id)
  }
  const rows = db.prepare(`SELECT id, technique_id AS techniqueId, title, file_path AS filePath, created_at AS createdAt
    FROM reference_videos ${conditions.length ? `WHERE ${conditions.join(' AND ')}` : ''}
    ORDER BY created_at DESC, id DESC LIMIT 100`).all(...args)
  sendJson(res, 200, { referenceVideos: rows })
}

/* ── 老师只读:学员的角色库/每日知识卡/收藏册 ──
 * 授权与详情端点同口径(requireStudentAccess:越权 404 防枚举 + teacher.authz-denied 审计);
 * 返回的都是该学员本人域内数据,不含其他账号的任何信息。 */

function handleStudentCharacters(db, req, res, url, params) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const student = requireStudentAccess(db, session, params.id, 'student-characters')
  sendJson(res, 200, listCharacterViews(db, student.id))
}

function handleStudentDailyKnowledgeCards(db, req, res, url, params) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const student = requireStudentAccess(db, session, params.id, 'student-daily-knowledge-cards')
  sendJson(res, 200, { cards: listDailyKnowledgeCards(db, student.id, { limit: url.searchParams.get('limit') }) })
}

function handleStudentDailyKnowledgeCardImage(db, req, res, _url, params, ctx) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const student = requireStudentAccess(db, session, params.id, 'student-daily-knowledge-card-image')
  const asset = ensureDailyKnowledgeCardMedia(db, params.cardId, student.id)
  if (!asset) return sendJson(res, 404, { error: '知识卡素材不存在' })
  return sendMediaFile(res, asset.path, ctx?.mediaDir, 'private, no-store', req)
}

function handleStudentCollection(db, req, res, url, params) {
  const session = requireRole(db, req, ['teacher', 'admin'])
  const student = requireStudentAccess(db, session, params.id, 'student-collection')
  const { cards, groups, stats } = listCollection(db, student.id)
  sendJson(res, 200, { cards, groups, stats })
}

export const teacherRoutes = [
  { method: 'GET', path: '/api/v1/teacher/students', handler: handleStudents },
  { method: 'GET', path: '/api/v1/teacher/students/:id', handler: handleStudentDetail },
  { method: 'GET', path: '/api/v1/teacher/students/:id/characters', handler: handleStudentCharacters },
  { method: 'GET', path: '/api/v1/teacher/students/:id/daily-knowledge-cards', handler: handleStudentDailyKnowledgeCards },
  { method: 'GET', path: '/api/v1/teacher/students/:id/daily-knowledge-cards/:cardId/image', handler: handleStudentDailyKnowledgeCardImage },
  { method: 'GET', path: '/api/v1/teacher/students/:id/collection', handler: handleStudentCollection },
  { method: 'GET', path: '/api/v1/teacher/todos', handler: handleTodos },
  { method: 'GET', path: '/api/v1/teacher/activity', handler: handleActivity },
  { method: 'GET', path: '/api/v1/teacher/assignment-options', handler: handleAssignmentOptions },
  { method: 'POST', path: '/api/v1/teacher/assignments', handler: handleAssign },
  { method: 'POST', path: '/api/v1/teacher/assignments/batch', handler: handleBatchAssign },
  { method: 'PATCH', path: '/api/v1/teacher/assignments/:id', handler: handlePatchAssignment },
  { method: 'POST', path: '/api/v1/teacher/assignments/:id/duplicate', handler: handleDuplicateAssignment },
  { method: 'GET', path: '/api/v1/teacher/ratings/preview', handler: handleRatingPreview },
  { method: 'POST', path: '/api/v1/teacher/ratings', handler: handleRate },
  { method: 'POST', path: '/api/v1/teacher/ratings/:id/retry-award', handler: handleRetryAward },
  { method: 'POST', path: '/api/v1/teacher/redemptions/:id/transition', handler: handleTeacherRedemptionTransition },
  { method: 'GET', path: '/api/v1/teacher/videos', handler: handleTeacherVideos },
  { method: 'POST', path: '/api/v1/teacher/videos/:id/read', handler: handleVideoRead },
  { method: 'POST', path: '/api/v1/teacher/comments', handler: handleTeacherComment },
  { method: 'POST', path: '/api/v1/teacher/reference-videos', handler: handleReferenceVideo },
  { method: 'POST', path: '/api/v1/teacher/reference-videos/upload', handler: handleReferenceVideoUpload },
]

export const learnerRoutes = [
  { method: 'GET', path: '/api/v1/messages', handler: handleMessagesGet },
  { method: 'POST', path: '/api/v1/messages', handler: handleMessagesPost },
  { method: 'POST', path: '/api/v1/messages/read', handler: handleMessagesRead },
  { method: 'GET', path: '/api/v1/assignments', handler: handleMyAssignments },
  { method: 'POST', path: '/api/v1/assignments/:id/complete', handler: handleCompleteAssignment },
  { method: 'GET', path: '/api/v1/reference-videos', handler: handleReferenceVideoList },
]
