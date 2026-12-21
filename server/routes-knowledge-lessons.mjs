/** 指板知识学习路径。完成只表示答完一轮，不代表演奏或指法已掌握。 */
import { nowIso } from './db.mjs'
import { readJson, requireUser, sendJson } from './http.mjs'
import { requireIdempotencyKey, runIdempotent } from './idempotency.mjs'

// ponytail: two fixed lessons share the existing trainer; no curriculum engine.
export const KNOWLEDGE_LESSONS = [
  { id: 'note-find-1', title: '找到一弦上的音', titleEn: 'Find notes on string 1', mode: 'find-note', order: 1, prerequisiteId: null },
  { id: 'note-identify-1', title: '认出一弦上的音', titleEn: 'Name notes on string 1', mode: 'identify-position', order: 2, prerequisiteId: 'note-find-1' },
].map((lesson) => ({
  ...lesson,
  questionCount: 10,
  scope: { strings: [1], minFret: 0, maxFret: 5, naturalOnly: true },
}))

function listProgress(db, userId) {
  const rows = db.prepare(`
    SELECT lesson_id, COUNT(*) AS attempts, MAX(correct) AS best_correct,
      MIN(completed_at) AS completed_at
    FROM knowledge_lesson_attempts WHERE user_id = ? GROUP BY lesson_id
  `).all(userId)
  const byId = new Map(rows.map((row) => [row.lesson_id, row]))
  const latest = db.prepare(`
    SELECT correct, completed_at FROM knowledge_lesson_attempts
    WHERE user_id = ? AND lesson_id = ? ORDER BY completed_at DESC, rowid DESC LIMIT 1
  `)
  const lessons = KNOWLEDGE_LESSONS.map((lesson) => {
    const stats = byId.get(lesson.id)
    const last = stats ? latest.get(userId, lesson.id) : null
    return {
      ...lesson,
      unlocked: lesson.prerequisiteId === null || byId.has(lesson.prerequisiteId),
      completed: Boolean(stats),
      completedAt: stats?.completed_at ?? null,
      attempts: stats?.attempts ?? 0,
      bestCorrect: stats?.best_correct ?? null,
      lastCorrect: last?.correct ?? null,
      lastAttemptAt: last?.completed_at ?? null,
    }
  })
  return {
    lessons,
    nextLessonId: lessons.find((lesson) => lesson.unlocked && !lesson.completed)?.id ?? null,
    completedCount: lessons.filter((lesson) => lesson.completed).length,
    totalLessons: lessons.length,
  }
}

function handleList(db, req, res) {
  const session = requireUser(db, req)
  sendJson(res, 200, listProgress(db, session.row.id), { 'cache-control': 'no-store' })
}

async function handleAttempt(db, req, res, url, params) {
  const session = requireUser(db, req)
  const lesson = KNOWLEDGE_LESSONS.find((item) => item.id === params.lessonId)
  if (!lesson) return sendJson(res, 404, { error: '知识课程不存在' })
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return sendJson(res, 400, { error: '请求体应为答题记录' })
  }
  const { attemptId, answered, correct, durationMs } = body
  if (typeof attemptId !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(attemptId)) {
    return sendJson(res, 400, { error: 'attemptId 应为 1–100 位字母、数字、短横线或下划线' })
  }
  if (answered !== lesson.questionCount) {
    return sendJson(res, 400, { error: '请完成全部 10 题后再保存本轮记录' })
  }
  if (!Number.isInteger(correct) || correct < 0 || correct > answered) {
    return sendJson(res, 400, { error: 'correct 应为 0–10 的整数' })
  }
  if (!Number.isSafeInteger(durationMs) || durationMs < 0 || durationMs > 86_400_000) {
    return sendJson(res, 400, { error: 'durationMs 应为 0–86400000 的整数' })
  }
  const userId = session.row.id
  const result = runIdempotent(db, userId, key, () => {
    const previous = db.prepare('SELECT * FROM knowledge_lesson_attempts WHERE user_id = ? AND attempt_id = ?').get(userId, attemptId)
    if (previous) {
      if (previous.lesson_id !== lesson.id || previous.answered !== answered || previous.correct !== correct || previous.duration_ms !== durationMs) {
        return { status: 409, body: { error: 'attemptId 对应不同的答题记录' } }
      }
      return { status: 201, body: JSON.parse(previous.result_json) }
    }
    if (lesson.prerequisiteId && !db.prepare('SELECT 1 FROM knowledge_lesson_attempts WHERE user_id = ? AND lesson_id = ? LIMIT 1').get(userId, lesson.prerequisiteId)) {
      return { status: 409, body: { error: '请先完成上一节知识课', prerequisiteId: lesson.prerequisiteId } }
    }
    const completedAt = nowIso()
    db.prepare(`
      INSERT INTO knowledge_lesson_attempts(user_id, attempt_id, lesson_id, answered, correct, duration_ms, completed_at, result_json)
      VALUES(?, ?, ?, ?, ?, ?, ?, '{}')
    `).run(userId, attemptId, lesson.id, answered, correct, durationMs, completedAt)
    const response = {
      attempt: { id: attemptId, lessonId: lesson.id, answered, correct, durationMs, completedAt },
      progress: listProgress(db, userId),
    }
    db.prepare('UPDATE knowledge_lesson_attempts SET result_json = ? WHERE user_id = ? AND attempt_id = ?')
      .run(JSON.stringify(response), userId, attemptId)
    return { status: 201, body: response }
  }, body, { method: 'POST', path: url.pathname })
  sendJson(res, result.status, result.body)
}

export const knowledgeLessonRoutes = [
  { method: 'GET', path: '/api/v1/knowledge-lessons', handler: handleList },
  { method: 'POST', path: '/api/v1/knowledge-lessons/:lessonId/attempts', handler: handleAttempt },
]
