/**
 * P5b 后台「内容」栏目(规格 §3.3 内容):
 *
 *   GET    /api/v1/admin/content              列表(type/status/q 过滤 + 分页)
 *   POST   /api/v1/admin/content              新建(默认 draft;key 在类型内唯一)
 *   GET    /api/v1/admin/content/:id          详情(含历史引用统计)
 *   PATCH  /api/v1/admin/content/:id          编辑标题/payload(版本 +1,写审计)
 *   POST   /api/v1/admin/content/:id/status   状态迁移(draft/published/disabled/archived,写审计)
 *   DELETE /api/v1/admin/content/:id          仅无历史引用可删;有引用 409 提示只能归档
 *
 * 另:GET /api/v1/catalog(学员端公开目录,已发布的道具/礼品/海报主题/技能说明/示例曲谱)。
 *
 * 红线(规格 §3.3):被历史练习或交易引用的条目只能归档,不物理删除;
 * 技能可靠性限制不能通过后台修改(validateContentPayload 拒绝);所有变更写审计。
 */

import crypto from 'node:crypto'
import {
  canTransition, CONTENT_STATUSES, CONTENT_TYPE_LABELS, CONTENT_TYPES,
  contentView, publishedCatalog, referencesFor, validateContentPayload,
} from './content.mjs'
import { nowIso } from './db.mjs'
import { readJson, requireRecentReauth, requireRole, requireUser, sendJson } from './http.mjs'
import { lookupIdempotentResult, requireIdempotencyKey, runIdempotent, withIdempotencyLock } from './idempotency.mjs'
import {
  assertVoicePackOutputAvailable, createMinimaxSpeechProvider, MinimaxSpeechError,
  persistVoicePack, removePersistedVoicePack,
} from './minimax-speech.mjs'
import { writeAudit } from './routes-admin.mjs'

const adminContentDeps = { fetchImpl: undefined, mediaDir: undefined, speechProvider: undefined }

export function configureAdminContentDeps(overrides = {}) {
  if ('fetchImpl' in overrides) adminContentDeps.fetchImpl = overrides.fetchImpl
  if ('mediaDir' in overrides) adminContentDeps.mediaDir = overrides.mediaDir
  if ('speechProvider' in overrides) adminContentDeps.speechProvider = overrides.speechProvider
  return { ...adminContentDeps }
}

function parsePage(url) {
  const page = Math.max(1, Number(url.searchParams.get('page') ?? 1) || 1)
  const pageSize = Math.min(100, Math.max(1, Number(url.searchParams.get('pageSize') ?? 20) || 20))
  return { page, pageSize }
}

function handleAdminListContent(db, req, res, url) {
  requireRole(db, req, ['admin'])
  const type = url.searchParams.get('type') ?? ''
  const status = url.searchParams.get('status') ?? ''
  const q = (url.searchParams.get('q') ?? '').trim().toLowerCase()
  const { page, pageSize } = parsePage(url)

  let rows = db.prepare('SELECT * FROM content_items ORDER BY type, rowid').all().map(contentView)
  if (type) rows = rows.filter((row) => row.type === type)
  if (status) rows = rows.filter((row) => row.status === status)
  if (q) rows = rows.filter((row) => row.title.toLowerCase().includes(q) || row.key.toLowerCase().includes(q))
  const total = rows.length
  sendJson(res, 200, {
    items: rows.slice((page - 1) * pageSize, page * pageSize),
    total, page, pageSize,
    types: CONTENT_TYPES.map((value) => ({ value, label: CONTENT_TYPE_LABELS[value] })),
    statuses: CONTENT_STATUSES,
  })
}

async function handleAdminCreateContent(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const body = await readJson(req)
  const type = String(body.type ?? '')
  if (!CONTENT_TYPES.includes(type)) return sendJson(res, 400, { error: `类型只能是 ${CONTENT_TYPES.join('/')}` })
  const key = String(body.key ?? '').trim()
  if (!/^[A-Za-z0-9_-]{2,64}$/.test(key)) return sendJson(res, 400, { error: 'key 需为 2-64 位字母、数字、下划线或短横线' })
  const title = String(body.title ?? '').trim()
  if (!title || title.length > 60) return sendJson(res, 400, { error: '名称需为 1-60 字' })
  const payload = body.payload ?? {}
  const payloadError = validateContentPayload(db, type, key, payload, { isCreate: true })
  if (payloadError) return sendJson(res, 422, { error: payloadError })
  if (db.prepare('SELECT id FROM content_items WHERE type = ? AND key = ?').get(type, key)) {
    return sendJson(res, 409, { error: '同类型下这个 key 已存在' })
  }
  const now = nowIso()
  const id = crypto.randomUUID()
  const status = body.status === 'published' ? 'published' : 'draft'
  db.prepare(`INSERT INTO content_items(id, type, key, title, payload_json, status, version, created_by, updated_by, created_at, updated_at)
    VALUES(?, ?, ?, ?, ?, ?, 1, ?, ?, ?, ?)`)
    .run(id, type, key, title, JSON.stringify(payload), status, session.row.id, session.row.id, now, now)
  writeAudit(db, session.row.id, 'admin.content-create', null, { contentId: id, type, key, title, status })
  const row = db.prepare('SELECT * FROM content_items WHERE id = ?').get(id)
  sendJson(res, 201, { item: contentView(row) })
}

function handleAdminGetContent(db, req, res, url, params) {
  requireRole(db, req, ['admin'])
  const row = db.prepare('SELECT * FROM content_items WHERE id = ?').get(params.id)
  if (!row) return sendJson(res, 404, { error: '内容不存在' })
  const view = contentView(row)
  sendJson(res, 200, { item: view, references: referencesFor(db, view.type, view.key) })
}

async function handleAdminUpdateContent(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const row = db.prepare('SELECT * FROM content_items WHERE id = ?').get(params.id)
  if (!row) return sendJson(res, 404, { error: '内容不存在' })
  if (row.status === 'archived') return sendJson(res, 409, { error: '已归档的内容不能再编辑,如需恢复请先取消归档' })
  const body = await readJson(req)
  const view = contentView(row)
  const title = body.title !== undefined ? String(body.title).trim() : view.title
  if (!title || title.length > 60) return sendJson(res, 400, { error: '名称需为 1-60 字' })
  const payload = body.payload !== undefined ? body.payload : view.payload
  const payloadError = validateContentPayload(db, view.type, view.key, payload, { isCreate: false })
  if (payloadError) return sendJson(res, 422, { error: payloadError })
  const now = nowIso()
  db.prepare('UPDATE content_items SET title = ?, payload_json = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?')
    .run(title, JSON.stringify(payload), session.row.id, now, row.id)
  writeAudit(db, session.row.id, 'admin.content-update', null, {
    contentId: row.id, type: view.type, key: view.key,
    from: { title: view.title, payload: view.payload }, to: { title, payload },
  })
  /* 名称/价格改动只影响新交易;point_ledger/redemptions 历史快照行保持不动(规格 §3.3) */
  const updated = db.prepare('SELECT * FROM content_items WHERE id = ?').get(row.id)
  sendJson(res, 200, { item: contentView(updated) })
}

async function handleAdminContentStatus(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const row = db.prepare('SELECT * FROM content_items WHERE id = ?').get(params.id)
  if (!row) return sendJson(res, 404, { error: '内容不存在' })
  const body = await readJson(req)
  const to = String(body.status ?? '')
  if (!CONTENT_STATUSES.includes(to)) return sendJson(res, 400, { error: `状态只能是 ${CONTENT_STATUSES.join('/')}` })
  if (to === row.status) return sendJson(res, 200, { item: contentView(row), unchanged: true })
  if (!canTransition(row.status, to)) {
    return sendJson(res, 409, { error: `不能从「${row.status}」直接变为「${to}」` })
  }
  const now = nowIso()
  db.prepare('UPDATE content_items SET status = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?')
    .run(to, session.row.id, now, row.id)
  writeAudit(db, session.row.id, 'admin.content-status', null, { contentId: row.id, type: row.type, key: row.key, from: row.status, to })
  const updated = db.prepare('SELECT * FROM content_items WHERE id = ?').get(row.id)
  sendJson(res, 200, { item: contentView(updated) })
}

function handleAdminDeleteContent(db, req, res, url, params) {
  const session = requireRole(db, req, ['admin'])
  const row = db.prepare('SELECT * FROM content_items WHERE id = ?').get(params.id)
  if (!row) return sendJson(res, 404, { error: '内容不存在' })
  const view = contentView(row)
  const refs = referencesFor(db, view.type, view.key)
  if (refs.length > 0) {
    const detail = refs.map((ref) => `${ref.kind} ${ref.count} 条`).join('、')
    return sendJson(res, 409, { error: `已有历史引用(${detail}),只能归档,不能删除`, code: 'content-referenced', references: refs })
  }
  db.prepare('DELETE FROM content_items WHERE id = ?').run(row.id)
  writeAudit(db, session.row.id, 'admin.content-delete', null, { contentId: row.id, type: view.type, key: view.key, title: view.title })
  sendJson(res, 200, { deleted: true })
}

/**
 * 批量停用/归档(原型内容表勾选列配套):只接受 disabled/archived 两个收敛方向。
 * 逐条走与单条一致的状态机(canTransition);不合法迁移/不存在记入 skipped,不整批失败;
 * 已是目标状态记 unchanged。每条变更写与单条相同的 admin.content-status 审计(payload 带 batch)。
 */
async function handleAdminBatchContentStatus(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const to = String(body.status ?? '')
  if (!['disabled', 'archived'].includes(to)) return sendJson(res, 400, { error: '批量操作只支持 disabled/archived' })
  const ids = [...new Set(Array.isArray(body.ids) ? body.ids.map((id) => String(id)) : [])]
  if (ids.length === 0 || ids.length > 100) return sendJson(res, 400, { error: 'ids 需为 1-100 个内容 id' })

  const result = runIdempotent(db, session.row.id, key, () => {
    const results = []
    const skipped = []
    const now = nowIso()
    for (const id of ids) {
      const row = db.prepare('SELECT * FROM content_items WHERE id = ?').get(id)
      if (!row) { skipped.push({ id, reason: '内容不存在' }); continue }
      if (row.status === to) { results.push({ id, key: row.key, title: row.title, status: to, unchanged: true }); continue }
      if (!canTransition(row.status, to)) { skipped.push({ id, key: row.key, title: row.title, reason: `不能从「${row.status}」直接变为「${to}」` }); continue }
      db.prepare('UPDATE content_items SET status = ?, version = version + 1, updated_by = ?, updated_at = ? WHERE id = ?')
        .run(to, session.row.id, now, row.id)
      writeAudit(db, session.row.id, 'admin.content-status', null, { contentId: row.id, type: row.type, key: row.key, from: row.status, to, batch: true })
      results.push({ id, key: row.key, title: row.title, status: to, unchanged: false })
    }
    return { status: 200, body: { results, skipped } }
  }, body)
  sendJson(res, result.status, result.body)
}

const VOICE_PACK_SAMPLES = [
  ['one', '一'], ['two', '二'], ['three', '三'], ['four', '四'],
]

function voicePackInput(body) {
  const key = String(body?.key ?? '').trim()
  const title = String(body?.title ?? '').trim()
  const characterId = String(body?.characterId ?? '').trim()
  const voiceId = String(body?.voiceId ?? '').trim()
  if (!/^[A-Za-z0-9_-]{2,64}$/.test(key)) return { error: 'key 需为 2-64 位字母、数字、下划线或短横线' }
  if (!title || title.length > 60) return { error: '名称需为 1-60 字' }
  if (!/^[A-Za-z0-9_-]{2,64}$/.test(characterId)) return { error: '音色包必须填写合法的角色 ID' }
  if (!voiceId || voiceId.length > 80 || /[\u0000-\u001f\u007f]/.test(voiceId)) return { error: 'voiceId 不合法' }
  return { key, title, characterId, voiceId }
}

/** Paid generation creates a draft only; the existing status transition is the review gate. */
async function handleGenerateVoicePack(db, req, res, url, params, ctx) {
  const session = requireRole(db, req, ['admin'])
  if (!requireRecentReauth(db, session, res)) return
  const idempotencyKey = requireIdempotencyKey(req)
  const body = await readJson(req)
  const input = voicePackInput(body)
  if (input.error) return sendJson(res, 400, { error: input.error })
  /* Two narrow locks close both paid-call races: the request lock rejects a
     concurrent same-key/different-body call before billing; the pack lock
     prevents two different request keys from generating the same pack. */
  const result = await withIdempotencyLock(db, session.row.id, `voice-pack-request:${idempotencyKey}`, () =>
    withIdempotencyLock(db, 'admin-content', `voice-pack:${input.key}`, async () => {
      const routeContext = { method: 'POST', path: '/api/v1/admin/content/voice-packs/generate' }
      const replay = lookupIdempotentResult(db, session.row.id, idempotencyKey, body, routeContext)
      if (replay) return replay
      if (db.prepare("SELECT 1 FROM content_items WHERE type = 'metronome-voice-pack' AND key = ?").get(input.key)) {
        return { status: 409, body: { error: '这个音色包 key 已存在' } }
      }

      const mediaDir = adminContentDeps.mediaDir ?? ctx?.mediaDir
      try { assertVoicePackOutputAvailable(mediaDir, input.key) } catch (error) {
        const status = error?.code === 'VOICE_PACK_EXISTS' ? 409 : 503
        return { status, body: { error: error?.message ?? '音色包媒体目录不可用', code: error?.code ?? 'VOICE_PACK_STORAGE_UNAVAILABLE' } }
      }
      const provider = adminContentDeps.speechProvider ?? createMinimaxSpeechProvider({ db, fetchImpl: adminContentDeps.fetchImpl })
      const generated = {}
      let persisted = false
      try {
        for (const [sampleKey, text] of VOICE_PACK_SAMPLES) {
          generated[sampleKey] = await provider.synthesize({
            text, voiceId: input.voiceId, minDurationMs: 40, maxDurationMs: 600,
            userId: session.row.id, assetId: `voice-pack:${input.key}:${sampleKey}`,
          })
        }
        const samples = persistVoicePack(mediaDir, input.key, generated)
        persisted = true
        const now = nowIso()
        const contentId = crypto.randomUUID()
        return runIdempotent(db, session.row.id, idempotencyKey, () => {
          db.prepare(`INSERT INTO content_items(id, type, key, title, payload_json, status, version, created_by, updated_by, created_at, updated_at)
            VALUES(?, 'metronome-voice-pack', ?, ?, ?, 'draft', 1, ?, ?, ?, ?)`).run(
            contentId, input.key, input.title,
            JSON.stringify({ characterId: input.characterId, voiceId: input.voiceId, samples }),
            session.row.id, session.row.id, now, now,
          )
          writeAudit(db, session.row.id, 'admin.voice-pack-generate', null, {
            contentId, key: input.key, characterId: input.characterId,
            provider: provider.id ?? 'minimax', status: 'draft',
          })
          return { status: 201, body: { item: contentView(db.prepare('SELECT * FROM content_items WHERE id = ?').get(contentId)) } }
        }, body, routeContext)
      } catch (error) {
        /* Only remove a directory this request successfully exposed. A provider
           or preflight failure must never delete an existing/concurrent pack. */
        let cleanupFailed = false
        if (persisted) {
          try { removePersistedVoicePack(mediaDir, input.key) } catch { cleanupFailed = true }
        }
        const code = error instanceof MinimaxSpeechError ? error.code : error?.code ?? 'MINIMAX_UNAVAILABLE'
        const status = code === 'MINIMAX_RATE_LIMIT' ? 429
          : code === 'MINIMAX_TASK_INVALID' ? 400
            : code === 'KIMI_PAUSED' ? 503
              : 502
        return {
          status,
          body: {
            error: error instanceof MinimaxSpeechError ? error.message : '数拍音色包生成失败，请稍后重试',
            code,
            ...(cleanupFailed ? { cleanupRequired: true } : {}),
          },
        }
      }
    }))
  sendJson(res, result.status, result.body)
}

/** 学员端公开目录:只含已发布内容;示例曲谱媒体可读性由 routes-media 另行校验。 */
function handlePublicCatalog(db, req, res) {
  requireUser(db, req)
  sendJson(res, 200, publishedCatalog(db))
}

export const adminContentRoutes = [
  { method: 'GET', path: '/api/v1/admin/content', handler: handleAdminListContent },
  { method: 'POST', path: '/api/v1/admin/content', handler: handleAdminCreateContent },
  /* 字面路由先于 :id,避免 batch-status 被当内容 id */
  { method: 'POST', path: '/api/v1/admin/content/batch-status', handler: handleAdminBatchContentStatus },
  { method: 'POST', path: '/api/v1/admin/content/voice-packs/generate', handler: handleGenerateVoicePack },
  { method: 'GET', path: '/api/v1/admin/content/:id', handler: handleAdminGetContent },
  { method: 'PATCH', path: '/api/v1/admin/content/:id', handler: handleAdminUpdateContent },
  { method: 'POST', path: '/api/v1/admin/content/:id/status', handler: handleAdminContentStatus },
  { method: 'DELETE', path: '/api/v1/admin/content/:id', handler: handleAdminDeleteContent },
  { method: 'GET', path: '/api/v1/catalog', handler: handlePublicCatalog },
]
