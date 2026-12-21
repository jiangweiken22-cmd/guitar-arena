/**
 * 14.3 曲谱端点。
 * 规则(规格 9.2):当前曲谱不能直接删除(409);删除一律软删除;
 * 所有行都按 user_id 隔离,学员永远看不到其他学员的曲谱。
 * P3 增量:sourceKind('image'|'pdf'|null)/pageCount(正整数|null);
 * POST /api/v1/scores/:id/recognize 用 Kimi 视觉识谱(仅图片源;不确定的字段一律 'unknown',
 * 低置信/unknown 字段进 needsReview;Kimi 不可用 → 503 且不写脏 draft)。
 */

import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { nowIso } from './db.mjs'
import { resolveMediaDir } from './generation.mjs'
import { readJson, requireUser, sendJson } from './http.mjs'
import { lookupIdempotentResult, requireIdempotencyKey, runIdempotent } from './idempotency.mjs'
import { callKimiVisionJson } from './kimi.mjs'
import { SKILL_IDS, techniquesFromDraft } from './skills-catalog.mjs'

/* ── 测试注入点(生产不需要调用;MOONSHOT Key 只由 kimi.mjs 从 env 读取) ── */

const scoresDeps = { fetchImpl: undefined }

export function configureScoresDeps(overrides = {}) {
  if ('fetchImpl' in overrides) scoresDeps.fetchImpl = overrides.fetchImpl
  return { ...scoresDeps }
}

function scoreRow(row, { withDraft = false } = {}) {
  const out = {
    id: row.id,
    title: row.title,
    scoreKey: row.score_key,
    sourcePath: row.source_path,
    sourceKind: row.source_kind ?? null,
    pageCount: row.page_count ?? null,
    version: row.version,
    isCurrent: row.is_current === 1,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    /* Keep list rows useful to the practice library without shipping the
       complete recognition draft.  This is derived from the same catalog
       used by /skills, so a server-only score does not appear unclassified. */
    techniqueCandidates: techniquesFromDraft(row.draft_json),
  }
  if (withDraft) out.draft = row.draft_json ? JSON.parse(row.draft_json) : null
  return out
}

function ownScore(db, userId, id) {
  return db.prepare('SELECT * FROM scores WHERE id = ? AND user_id = ? AND deleted_at IS NULL').get(id, userId) ?? null
}

function handleListScores(db, req, res) {
  const session = requireUser(db, req)
  const rows = db.prepare('SELECT * FROM scores WHERE user_id = ? AND deleted_at IS NULL ORDER BY is_current DESC, updated_at DESC').all(session.row.id)
  sendJson(res, 200, { scores: rows.map((row) => scoreRow(row)) })
}

async function handleCreateScore(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const title = String(body.title ?? '').trim()
  const scoreKey = String(body.scoreKey ?? '').trim()
  if (!title) return sendJson(res, 400, { error: '曲谱需要标题' })
  if (!scoreKey) return sendJson(res, 400, { error: '缺少 scoreKey' })
  const sourcePath = String(body.sourcePath ?? '')
  // P3:来源类型仅 image/pdf/null;pageCount 仅正整数/null(400 不进幂等记录,修正后可用同键重试)
  const sourceKind = body.sourceKind === undefined || body.sourceKind === null ? null : String(body.sourceKind)
  if (sourceKind !== null && sourceKind !== 'image' && sourceKind !== 'pdf') {
    return sendJson(res, 400, { error: "sourceKind 只支持 'image' 或 'pdf'" })
  }
  let pageCount = null
  if (body.pageCount !== undefined && body.pageCount !== null) {
    const count = Number(body.pageCount)
    if (!Number.isInteger(count) || count < 1) return sendJson(res, 400, { error: 'pageCount 应为正整数' })
    pageCount = count
  }
  const draftJson = body.draft === undefined || body.draft === null ? null : JSON.stringify(body.draft)
  const userId = session.row.id

  const result = runIdempotent(db, userId, key, () => {
    const id = crypto.randomUUID()
    const now = nowIso()
    const existing = db.prepare('SELECT COUNT(*) AS n FROM scores WHERE user_id = ? AND deleted_at IS NULL').get(userId).n
    const makeCurrent = body.makeCurrent === true || existing === 0
    if (makeCurrent) db.prepare('UPDATE scores SET is_current = 0 WHERE user_id = ?').run(userId)
    db.prepare('INSERT INTO scores(id, user_id, title, score_key, source_path, source_kind, page_count, draft_json, version, is_current, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(id, userId, title, scoreKey, sourcePath, sourceKind, pageCount, draftJson, 1, makeCurrent ? 1 : 0, now, now)
    return { status: 201, body: { score: scoreRow(db.prepare('SELECT * FROM scores WHERE id = ?').get(id)) } }
  }, body)
  sendJson(res, result.status, result.body)
}

function handleGetScore(db, req, res, url, params) {
  const session = requireUser(db, req)
  const row = ownScore(db, session.row.id, params.id)
  if (!row) return sendJson(res, 404, { error: '曲谱不存在' })
  sendJson(res, 200, { score: scoreRow(row, { withDraft: true }) })
}

async function handleSelectScore(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const userId = session.row.id
  if (!ownScore(db, userId, params.id)) return sendJson(res, 404, { error: '曲谱不存在' })
  const result = runIdempotent(db, userId, key, () => {
    db.prepare('UPDATE scores SET is_current = 0 WHERE user_id = ?').run(userId)
    db.prepare('UPDATE scores SET is_current = 1, updated_at = ? WHERE id = ?').run(nowIso(), params.id)
    return { status: 200, body: { score: scoreRow(db.prepare('SELECT * FROM scores WHERE id = ?').get(params.id)) } }
  })
  sendJson(res, result.status, result.body)
}

async function handlePatchScore(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const userId = session.row.id
  if (!ownScore(db, userId, params.id)) return sendJson(res, 404, { error: '曲谱不存在' })
  const title = body.title === undefined ? null : String(body.title).trim()
  const hasDraft = Object.prototype.hasOwnProperty.call(body, 'draft')
  if (title === null && !hasDraft) return sendJson(res, 400, { error: '没有要更新的字段' })
  if (title !== null && !title) return sendJson(res, 400, { error: '曲谱需要标题' })

  const result = runIdempotent(db, userId, key, () => {
    const current = db.prepare('SELECT * FROM scores WHERE id = ?').get(params.id)
    db.prepare('UPDATE scores SET title = ?, draft_json = ?, version = version + 1, updated_at = ? WHERE id = ?')
      .run(title ?? current.title, hasDraft ? JSON.stringify(body.draft) : current.draft_json, nowIso(), params.id)
    return { status: 200, body: { score: scoreRow(db.prepare('SELECT * FROM scores WHERE id = ?').get(params.id), { withDraft: true }) } }
  }, body)
  sendJson(res, result.status, result.body)
}

async function handleDeleteScore(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const userId = session.row.id
  const row = ownScore(db, userId, params.id)
  if (!row) return sendJson(res, 404, { error: '曲谱不存在' })
  if (row.is_current === 1) return sendJson(res, 409, { error: '当前曲谱不能直接删除，请先选择其他曲谱' })
  const result = runIdempotent(db, userId, key, () => {
    db.prepare('UPDATE scores SET deleted_at = ?, is_current = 0, updated_at = ? WHERE id = ?').run(nowIso(), nowIso(), params.id)
    return { status: 200, body: { ok: true } }
  })
  sendJson(res, result.status, result.body)
}

/* ── P3 Kimi 视觉识谱:POST /api/v1/scores/:id/recognize ── */

/** 识谱输出 Schema:每个字段都允许 'unknown'——prompt 明确要求不确定就输出 'unknown',禁止猜测。 */
const UNKNOWN_STRING = { type: 'string', enum: ['unknown'] }
const SCORE_RECOGNITION_SCHEMA = {
  type: 'object',
  required: ['titleGuess', 'measures', 'beats', 'chords', 'tabEvents', 'jianpu', 'techniqueCandidates', 'confidence', 'unknownFields'],
  properties: {
    titleGuess: { anyOf: [{ type: 'string' }, UNKNOWN_STRING], description: "曲名猜测,看不出输出 'unknown'" },
    measures: { anyOf: [{ type: 'array' }, UNKNOWN_STRING], description: '识别到的小节数组' },
    beats: { anyOf: [{ type: 'string' }, UNKNOWN_STRING], description: "拍号(如 '4/4'),不确定输出 'unknown'" },
    chords: { anyOf: [{ type: 'array', items: { type: 'string' } }, UNKNOWN_STRING], description: '和弦序列' },
    tabEvents: { anyOf: [{ type: 'array' }, UNKNOWN_STRING], description: '六线谱事件数组' },
    jianpu: { anyOf: [{ type: 'array', items: { anyOf: [{ type: 'number' }, { type: 'string' }] } }, UNKNOWN_STRING], description: '简谱数字序列' },
    techniqueCandidates: { type: 'array', items: { type: 'string', enum: SKILL_IDS }, description: '可能涉及的稳定技能 ID' },
    confidence: { anyOf: [{ type: 'number', minimum: 0, maximum: 1 }, UNKNOWN_STRING], description: '0-1 整体置信度,无法评估输出 unknown' },
    unknownFields: { type: 'array', items: { type: 'string' }, description: "被标记为 'unknown' 的字段名列表" },
  },
}

const RECOGNIZE_PROMPT = [
  '请识别这张吉他曲谱照片,输出结构化识谱结果。',
  '硬性规则:',
  "- 任何不确定、看不清、照片里没有的信息,对应字段必须输出字符串 'unknown',禁止猜测或编造;",
  '- titleGuess: 曲名猜测,看不出输出 unknown;',
  '- measures: 识别到的小节数组(每小节一个元素,可含音符/弦品描述);',
  "- beats: 拍号(如 '4/4'、'3/4'),不确定输出 unknown;",
  '- chords: 和弦序列(字符串数组,如 ["C","G7"]),不确定输出 unknown;',
  '- tabEvents: 六线谱事件数组(建议元素含 string/fret/beat),不确定输出 unknown;',
  '- jianpu: 简谱数字序列(数字或字符串数组,含休止符 0),不确定输出 unknown;',
  `- techniqueCandidates: 仅可从 ${SKILL_IDS.join('、')} 中选与照片有明确证据的稳定技能 ID；看不出来给空数组，禁止输出中文自由文本或目录外 ID;`,
  '- confidence: 0 到 1 的整体置信度(照片模糊、缺页、反光都应拉低),无法评估输出 unknown;',
  "- unknownFields: 你输出为 'unknown' 的字段名列表。",
].join('\n')

/** 参与 needsReview 的谱面内容字段(confidence 单独按阈值/unknown 处理)。 */
const RECOGNITION_CONTENT_FIELDS = ['titleGuess', 'measures', 'beats', 'chords', 'tabEvents', 'jianpu', 'techniqueCandidates']

const IMAGE_MIME_BY_EXT = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp' }

/**
 * 读本人曲谱源文件:接受 '/media/<userId>/<file>' 或 '<userId>/<file>';
 * 拒绝路径穿越/反斜杠/绝对路径,首段必须是本人 userId;非图片扩展同样拒绝。
 */
function readOwnedScoreImage(userId, sourcePath) {
  let rel = String(sourcePath ?? '')
  if (rel.startsWith('/media/')) rel = rel.slice('/media/'.length)
  if (!rel || rel.includes('..') || rel.includes('\\') || rel.startsWith('/')) return null
  const segments = rel.split('/').filter(Boolean)
  if (segments.length < 2 || segments[0] !== userId) return null
  const mime = IMAGE_MIME_BY_EXT[path.extname(segments.at(-1) ?? '').toLowerCase()]
  if (!mime) return null
  const root = resolveMediaDir()
  const full = path.resolve(root, rel)
  if (!full.startsWith(root + path.sep)) return null
  try {
    return { bytes: fs.readFileSync(full), mime }
  } catch {
    return null
  }
}

function asNonEmptyString(value) {
  return typeof value === 'string' && value.trim() ? value.trim() : 'unknown'
}

function asArrayOr(value, fallback, filter) {
  if (!Array.isArray(value)) return fallback
  return filter ? value.filter(filter) : value
}

/** 服务端归一化:不信任模型输出,非法值一律归位;返回 { fields, needsReview }。 */
function normalizeRecognition(json) {
  const raw = json && typeof json === 'object' ? json : {}
  const fields = {
    titleGuess: asNonEmptyString(raw.titleGuess),
    measures: asArrayOr(raw.measures, 'unknown'),
    beats: asNonEmptyString(raw.beats),
    chords: asArrayOr(raw.chords, 'unknown', (item) => typeof item === 'string'),
    tabEvents: asArrayOr(raw.tabEvents, 'unknown'),
    jianpu: asArrayOr(raw.jianpu, 'unknown', (item) => typeof item === 'number' || typeof item === 'string'),
    techniqueCandidates: asArrayOr(raw.techniqueCandidates, [], (item) => typeof item === 'string' && SKILL_IDS.includes(item)),
    confidence: typeof raw.confidence === 'number' && raw.confidence >= 0 && raw.confidence <= 1 ? raw.confidence : 'unknown',
    unknownFields: asArrayOr(raw.unknownFields, [], (item) => typeof item === 'string'),
  }
  // 低置信处理:confidence < 0.7 → 全部内容字段需人工校对;任何字段值为 'unknown' → 该字段进 needsReview
  const needsReview = []
  for (const field of [...RECOGNITION_CONTENT_FIELDS, 'confidence']) {
    if (fields[field] === 'unknown') needsReview.push(field)
  }
  if (typeof fields.confidence === 'number' && fields.confidence < 0.7) {
    for (const field of RECOGNITION_CONTENT_FIELDS) {
      if (!needsReview.includes(field)) needsReview.push(field)
    }
  }
  return { fields, needsReview }
}

async function handleRecognizeScore(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const userId = session.row.id
  const row = ownScore(db, userId, params.id)
  if (!row) return sendJson(res, 404, { error: '曲谱不存在' })
  if (!row.source_path) return sendJson(res, 422, { error: '该曲谱没有源文件，请先上传曲谱照片再识谱' })
  if (row.source_kind !== 'image') {
    return sendJson(res, 422, {
      error: row.source_kind === 'pdf'
        ? '当前版本仅支持照片识谱，请上传清晰的曲谱照片进行识谱'
        : '该曲谱缺少可识别的图片源，请上传清晰的曲谱照片进行识谱',
    })
  }

  // 幂等预检:命中历史 key 直接重放,不重复调 Kimi
  const replay = lookupIdempotentResult(db, userId, key, body)
  if (replay) return sendJson(res, replay.status, replay.body)

  const image = readOwnedScoreImage(userId, row.source_path)
  if (!image) return sendJson(res, 422, { error: '曲谱源文件不存在或不可读，请重新上传清晰的曲谱照片' })
  const dataUrl = `data:${image.mime};base64,${image.bytes.toString('base64')}`

  let recognized
  try {
    recognized = await callKimiVisionJson({
      messages: [
        { role: 'system', content: '你是吉他识谱助手。只输出符合给定 JSON Schema 的 JSON，不要输出任何其他文字。' },
        { role: 'user', content: [
          { type: 'text', text: RECOGNIZE_PROMPT },
          { type: 'image_url', image_url: { url: dataUrl } },
        ] },
      ],
      schema: SCORE_RECOGNITION_SCHEMA,
      schemaName: 'score_recognition',
      // kimi-k3 推理 token 计入 max_tokens:4096 会被推理消耗截断成非法 JSON;
      // low 强度对结构化抽取足够快且稳,16384 给大图留足输出空间
      maxTokens: 16384,
      reasoningEffort: 'low',
      fetchImpl: scoresDeps.fetchImpl,
      db,
      userId,
      assetId: params.id,
    })
  } catch {
    // Kimi 未配置/网络失败/输出非法:503 诚实报错,不写脏 draft
    return sendJson(res, 503, { error: 'Kimi 服务不可用，请稍后再试或直接手动校对' })
  }

  const { fields, needsReview } = normalizeRecognition(recognized.json)
  const result = runIdempotent(db, userId, key, () => {
    const draft = { status: 'draft', source: 'kimi', recognizedAt: nowIso(), needsReview, ...fields }
    db.prepare('UPDATE scores SET draft_json = ?, version = version + 1, updated_at = ? WHERE id = ?')
      .run(JSON.stringify(draft), nowIso(), params.id)
    return { status: 200, body: { score: scoreRow(db.prepare('SELECT * FROM scores WHERE id = ?').get(params.id), { withDraft: true }) } }
  }, body)
  sendJson(res, result.status, result.body)
}

export const scoresRoutes = [
  { method: 'GET', path: '/api/v1/scores', handler: handleListScores },
  { method: 'POST', path: '/api/v1/scores', handler: handleCreateScore },
  { method: 'GET', path: '/api/v1/scores/:id', handler: handleGetScore },
  { method: 'POST', path: '/api/v1/scores/:id/select', handler: handleSelectScore },
  { method: 'POST', path: '/api/v1/scores/:id/recognize', handler: handleRecognizeScore },
  { method: 'PATCH', path: '/api/v1/scores/:id', handler: handlePatchScore },
  { method: 'DELETE', path: '/api/v1/scores/:id', handler: handleDeleteScore },
]
