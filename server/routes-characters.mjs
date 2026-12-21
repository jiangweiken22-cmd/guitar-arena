/**
 * P2 角色库端点(计划 §16 角色接口;权限:学员读写自己,teacher/admin 只读)。
 *
 * - GET /api/v1/characters:本人角色库(学员首次访问懒种子六默认角色:主角胖哒 + 五只候选,
 *   ken 豁免见 characters.mjs);teacher/admin 带 ?userId= 只读查看学员(admin 全量,
 *   teacher 需有效师生关系,越权一律 404 不暴露存在性,口径同 routes-teacher.mjs)。
 * - POST /characters/draft:保存自定义角色草稿 + 系统提示词,不触发任何生成(计划 §4)。
 * - POST /characters/:id/confirm-generation:确认提示词后入队 generation 队列
 *   (draft → confirmed → queued,fallback 先显示,生成完成后由队列替换,绝不伪造成功)。
 * - POST /characters/:id/set-protagonist | set-companion(含 active=false 移出舞台)。
 * - POST /characters/:id/regenerate:asset_version 递增后重新入队,旧素材与快照保留。
 * - POST /characters/:id/approve-asset | reject-asset(计划A §6 素材审批状态机):
 *   生成成功先写 pending_*,approve 后 pending → approved 才对外展示;reject 仅清 pending。
 *   权限:本人(学员)或有权教师/管理员(admin 全量,teacher 需有效师生关系),越权一律 404。
 * - GET /api/v1/presentation:统一角色展示数据(计划 §5),聚合花名册 + world_profiles,
 *   返回 activeProtagonist/activeCompanions/candidateCharacters/selectedScene/approvedAsset;
 *   生成图一律取 approved,未确认的新图(pending)不会出现在该接口的展示素材里。
 * - DELETE /characters/:id:仅自定义角色可删(二次确认在前端);当前主角不可删须先切换;
 *   默认角色固定存在,自定义删除后默认角色仍在候选区。
 * - PATCH /characters/:id:自定义角色资料编辑(名字/性格/服装/配色/喜欢元素,原型 30);
 *   default/legacy 固定角色 409 诚实文案;形象与提示词不动,改形象走重新生成。
 *
 * 所有 mutation 走 Idempotency-Key + runIdempotent(规格 14.8);额度超限 429。
 * 挂载:主会话在 app.mjs 的 ROUTES 里 `...characterRoutes`(或 install(ROUTES) 追加)。
 */

import {
  approveAsset,
  buildPresentation,
  characterAppearanceStats,
  confirmCharacterGeneration,
  createCustomDraft,
  deleteCharacter,
  ensureDefaultCharacters,
  listCharacterViews,
  regenerateCharacter,
  rejectAsset,
  setCompanion,
  setProtagonist,
  updateCustomCharacter,
} from './characters.mjs'
import { readJson, requireUser, rolesOf, sendJson } from './http.mjs'
import { requireIdempotencyKey, runIdempotent } from './idempotency.mjs'

/** 有效师生关系(与 routes-teacher.mjs 同口径:active 且未撤回)。 */
function hasActiveRelation(db, teacherId, studentId) {
  return !!db.prepare("SELECT 1 FROM teacher_students WHERE teacher_id = ? AND student_id = ? AND status = 'active' AND revoked_at IS NULL")
    .get(teacherId, studentId)
}

/** 老师/管理员只读查看学员角色库:学员不存在或越权一律 404「学员不存在」。 */
function requireReadableStudent(db, session, studentId) {
  const student = db.prepare(`
    SELECT u.* FROM users u
    JOIN user_roles r ON r.user_id = u.id AND r.role = 'learner'
    WHERE u.id = ?`).get(studentId) ?? null
  const roles = rolesOf(db, session.row.id)
  const allowed = student && (
    roles.includes('admin')
    || (roles.includes('teacher') && hasActiveRelation(db, session.row.id, student.id))
  )
  if (!allowed) {
    const error = new Error('学员不存在')
    error.status = 404
    throw error
  }
  return student
}

/** 角色库分页(可选):带 limit 时返回 { characters, roster, nextCursor, total };不带时保持原契约。 */
function sendCharacterList(db, res, userRow, url) {
  const limitParam = url?.searchParams.get('limit')
  const limit = limitParam === null || limitParam === undefined || limitParam === ''
    ? null
    : Number.parseInt(limitParam, 10)
  const cursor = url?.searchParams.get('cursor') ?? undefined
  if (limit === null || !Number.isInteger(limit) || limit <= 0) {
    const { roster, characters } = listCharacterViews(db, userRow.id)
    sendJson(res, 200, { characters, roster })
    return
  }
  const { roster, characters, nextCursor, total } = listCharacterViews(db, userRow.id, { limit, cursor })
  sendJson(res, 200, { characters, roster, nextCursor, total })
}

function handleListCharacters(db, req, res, url) {
  const session = requireUser(db, req)
  const targetUserId = url.searchParams.get('userId')
  if (targetUserId && targetUserId !== session.row.id) {
    // teacher/admin 只读他学员的角色库;学员看别人的一律 404
    return sendCharacterList(db, res, requireReadableStudent(db, session, targetUserId), url)
  }
  // 本人:学员首次访问时懒种子六默认角色(ken 在 characters.mjs 内豁免);纯 teacher/admin 自身通常无角色库
  if (rolesOf(db, session.row.id).includes('learner')) {
    ensureDefaultCharacters(db, session.row)
  }
  sendCharacterList(db, res, session.row, url)
}

/** Pure read: own learner or an authorized reader of the owning learner. */
function handleCharacterStats(db, req, res, url, params) {
  const session = requireUser(db, req)
  const owner = db.prepare('SELECT user_id FROM user_characters WHERE id = ?').get(params.id)
  const notFound = () => sendJson(res, 404, { error: '角色不存在' })
  if (!owner) return notFound()
  if (owner.user_id === session.row.id) {
    if (!rolesOf(db, session.row.id).includes('learner')) return notFound()
  } else {
    try { requireReadableStudent(db, session, owner.user_id) } catch (error) {
      if (error.status === 404) return notFound()
      throw error
    }
  }
  const stats = characterAppearanceStats(db, owner.user_id, params.id)
  if (!stats) return notFound()
  sendJson(res, 200, stats)
}

/** mutation 统一入口:必须是学员(learner 角色),且只能操作自己的角色;teacher/admin 只读 403。 */
function requireLearner(db, req) {
  const session = requireUser(db, req)
  if (!rolesOf(db, session.row.id).includes('learner')) {
    const error = new Error('老师和管理员只能查看角色，不能修改哦')
    error.status = 403
    throw error
  }
  return session
}

/** 学员本人 mutation 前确保花名册存在(已种子的账号是 no-op)。 */
function prepare(db, req) {
  const session = requireLearner(db, req)
  ensureDefaultCharacters(db, session.row)
  return session
}

async function handleCreateDraft(db, req, res) {
  const session = prepare(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const result = runIdempotent(db, session.row.id, key, () => createCustomDraft(db, session.row.id, body), body)
  sendJson(res, result.status, result.body)
}

/** 提示词确认是生成的唯一入口;额度超限诚实 429,不伪造成功。 */
async function handleConfirmGeneration(db, req, res, url, params) {
  const session = prepare(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  try {
    const result = runIdempotent(db, session.row.id, key,
      () => confirmCharacterGeneration(db, session.row.id, params.id, body), body)
    sendJson(res, result.status, result.body)
  } catch (error) {
    if (error.code === 'QUOTA_EXCEEDED') return sendJson(res, 429, { error: error.message, code: error.code })
    throw error
  }
}

async function handleSetProtagonist(db, req, res, url, params) {
  const session = prepare(db, req)
  const key = requireIdempotencyKey(req)
  const result = runIdempotent(db, session.row.id, key, () => setProtagonist(db, session.row.id, params.id), {})
  sendJson(res, result.status, result.body)
}

async function handleSetCompanion(db, req, res, url, params) {
  const session = prepare(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const result = runIdempotent(db, session.row.id, key, () => setCompanion(db, session.row.id, params.id, body), body)
  sendJson(res, result.status, result.body)
}

async function handleRegenerate(db, req, res, url, params) {
  const session = prepare(db, req)
  const key = requireIdempotencyKey(req)
  try {
    const result = runIdempotent(db, session.row.id, key, () => regenerateCharacter(db, session.row.id, params.id), {})
    sendJson(res, result.status, result.body)
  } catch (error) {
    if (error.code === 'QUOTA_EXCEEDED') return sendJson(res, 429, { error: error.message, code: error.code })
    throw error
  }
}

function handleDeleteCharacter(db, req, res, url, params) {
  const session = prepare(db, req)
  const key = requireIdempotencyKey(req)
  const result = runIdempotent(db, session.row.id, key, () => deleteCharacter(db, session.row.id, params.id), {})
  sendJson(res, result.status, result.body)
}

/** PATCH /characters/:id:学员本人改自定义角色资料;default/legacy 固定角色 409(域函数口径)。 */
async function handleUpdateCharacter(db, req, res, url, params) {
  const session = prepare(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const result = runIdempotent(db, session.row.id, key, () => updateCustomCharacter(db, session.row.id, params.id, body), body)
  sendJson(res, result.status, result.body)
}

/**
 * approve/reject 鉴权(计划A §6):本人(学员)或有权教师/管理员;
 * 角色不存在或越权一律 404「角色不存在」,不暴露存在性。
 * 返回角色归属用户 id(域函数与幂等键都按归属用户记账)。
 */
function requireAssetApprover(db, req, characterId) {
  const session = requireUser(db, req)
  const owner = db.prepare('SELECT user_id FROM user_characters WHERE id = ?').get(characterId)
  if (!owner) {
    const error = new Error('角色不存在')
    error.status = 404
    throw error
  }
  if (owner.user_id === session.row.id) {
    if (!rolesOf(db, session.row.id).includes('learner')) {
      const error = new Error('老师和管理员只能查看角色，不能修改哦')
      error.status = 403
      throw error
    }
    ensureDefaultCharacters(db, session.row)
    return owner.user_id
  }
  const roles = rolesOf(db, session.row.id)
  const allowed = roles.includes('admin')
    || (roles.includes('teacher') && hasActiveRelation(db, session.row.id, owner.user_id))
  if (!allowed) {
    const error = new Error('角色不存在')
    error.status = 404
    throw error
  }
  return owner.user_id
}

async function handleApproveAsset(db, req, res, url, params) {
  const ownerId = requireAssetApprover(db, req, params.id)
  const key = requireIdempotencyKey(req)
  const result = runIdempotent(db, ownerId, key, () => approveAsset(db, ownerId, params.id), {})
  sendJson(res, result.status, result.body)
}

async function handleRejectAsset(db, req, res, url, params) {
  const ownerId = requireAssetApprover(db, req, params.id)
  const key = requireIdempotencyKey(req)
  const result = runIdempotent(db, ownerId, key, () => rejectAsset(db, ownerId, params.id), {})
  sendJson(res, result.status, result.body)
}

/** GET /api/v1/presentation:本人统一角色展示数据;学员首次访问同样懒种子(ken 豁免)。 */
function handlePresentation(db, req, res) {
  const session = requireUser(db, req)
  if (rolesOf(db, session.row.id).includes('learner')) {
    ensureDefaultCharacters(db, session.row)
  }
  sendJson(res, 200, buildPresentation(db, session.row.id))
}

export const characterRoutes = [
  { method: 'GET', path: '/api/v1/characters', handler: handleListCharacters },
  { method: 'GET', path: '/api/v1/characters/:id/stats', handler: handleCharacterStats },
  { method: 'GET', path: '/api/v1/presentation', handler: handlePresentation },
  // draft 字面量路由必须先于 /characters/:id 系路由。
  { method: 'POST', path: '/api/v1/characters/draft', handler: handleCreateDraft },
  { method: 'POST', path: '/api/v1/characters/:id/confirm-generation', handler: handleConfirmGeneration },
  { method: 'POST', path: '/api/v1/characters/:id/approve-asset', handler: handleApproveAsset },
  { method: 'POST', path: '/api/v1/characters/:id/reject-asset', handler: handleRejectAsset },
  { method: 'POST', path: '/api/v1/characters/:id/set-protagonist', handler: handleSetProtagonist },
  { method: 'POST', path: '/api/v1/characters/:id/set-companion', handler: handleSetCompanion },
  { method: 'POST', path: '/api/v1/characters/:id/regenerate', handler: handleRegenerate },
  { method: 'PATCH', path: '/api/v1/characters/:id', handler: handleUpdateCharacter },
  { method: 'DELETE', path: '/api/v1/characters/:id', handler: handleDeleteCharacter },
]

/**
 * 挂载入口(主会话统一在 app.mjs 调用):
 * install(ROUTES 数组) 追加并返回;或直接展开 characterRoutes。
 */
export function install(routes) {
  if (Array.isArray(routes)) {
    routes.push(...characterRoutes)
    return routes
  }
  return characterRoutes
}
