/**
 * P3 配置中心端点(规格 §4/§7,2026-09-15):
 *
 *   GET  /admin/config             全量视图(有效值/来源/可编辑/修改人/版本号)
 *   POST /admin/config/validate    草稿校验(不落库)
 *   PATCH /admin/config            发布 { expectedRevision, changes }(409 版本冲突;422 校验失败)
 *   GET  /admin/config/history     非密钥变更历史(密钥字段永不出现)
 *   POST /admin/config/rollback    回滚非密钥到历史版本 { targetRevision, expectedRevision }
 *   POST /admin/config/test-provider 用当前生效 Key 实测 Kimi 连通性(不消耗业务额度,最小调用)
 *
 * 红线:密钥只返回脱敏视图;所有响应 no-store;全部写操作写审计;
 * 只接受注册表字段(未知字段 422);env 强制字段只读。
 */

import { writeAudit } from './routes-admin.mjs'
import {
  ConfigRevisionConflict, ConfigValidationError,
  getConfigHistory, getConfigRevision, getConfigView, hasSecretConfigChange, publishConfigChanges, rollbackConfig, validateConfigChanges,
} from './config-center.mjs'
import { readJson, requireRecentReauth, requireRole, sendJson } from './http.mjs'
import { callKimiJson, KimiError } from './kimi.mjs'

const NO_STORE = { 'cache-control': 'no-store' }

function handleGetConfig(db, req, res) {
  requireRole(db, req, ['admin'])
  sendJson(res, 200, getConfigView(db), NO_STORE)
}

async function handleValidateConfig(db, req, res) {
  requireRole(db, req, ['admin'])
  const body = await readJson(req)
  const { errors, ok } = validateConfigChanges(body?.changes ?? {})
  sendJson(res, 200, { ok, errors }, NO_STORE)
}

async function handlePublishConfig(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const body = await readJson(req)
  const expectedRevision = Number(body?.expectedRevision)
  if (!Number.isInteger(expectedRevision)) return sendJson(res, 400, { error: '缺少 expectedRevision' }, NO_STORE)
  /* P4c:修改任一注册 secret 都需 5 分钟重认证窗口(普通配置不要求)。 */
  if (hasSecretConfigChange(body?.changes) && !requireRecentReauth(db, session, res, NO_STORE)) return
  try {
    const result = publishConfigChanges(db, { expectedRevision, changes: body?.changes ?? {}, actorId: session.row.id })
    writeAudit(db, session.row.id, 'admin.config-publish', null, { revision: result.revision, fields: result.applied })
    sendJson(res, 200, { ...result, config: getConfigView(db) }, NO_STORE)
  } catch (error) {
    if (error instanceof ConfigRevisionConflict) {
      return sendJson(res, 409, { error: error.message, currentRevision: error.currentRevision }, NO_STORE)
    }
    if (error instanceof ConfigValidationError) {
      return sendJson(res, 422, { error: '配置校验未通过', errors: error.errors }, NO_STORE)
    }
    throw error
  }
}

function handleConfigHistory(db, req, res) {
  requireRole(db, req, ['admin'])
  sendJson(res, 200, { revision: getConfigRevision(db), history: getConfigHistory(db) }, NO_STORE)
}

async function handleRollbackConfig(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const body = await readJson(req)
  const targetRevision = Number(body?.targetRevision)
  const expectedRevision = Number(body?.expectedRevision)
  if (!Number.isInteger(targetRevision) || !Number.isInteger(expectedRevision)) {
    return sendJson(res, 400, { error: '缺少 targetRevision 或 expectedRevision' }, NO_STORE)
  }
  try {
    const result = rollbackConfig(db, { targetRevision, expectedRevision, actorId: session.row.id })
    writeAudit(db, session.row.id, 'admin.config-rollback', null, { targetRevision, revision: result.revision, fields: result.applied })
    sendJson(res, 200, { ...result, config: getConfigView(db) }, NO_STORE)
  } catch (error) {
    if (error instanceof ConfigRevisionConflict) {
      return sendJson(res, 409, { error: error.message, currentRevision: error.currentRevision }, NO_STORE)
    }
    if (error instanceof ConfigValidationError) {
      return sendJson(res, 422, { error: '无法回滚', errors: error.errors }, NO_STORE)
    }
    throw error
  }
}

/** 用生效配置实测 Kimi:一次最小 JSON 调用;成功返回模型与延迟,失败返回稳定错误码。 */
async function handleTestProvider(db, req, res) {
  const session = requireRole(db, req, ['admin'])
  const startedAt = Date.now()
  try {
    const result = await callKimiJson({
      prompt: '只回复 JSON:{"ok":true}',
      schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] },
      schemaName: 'config_provider_test',
      maxTokens: 64,
      db,
      userId: session.row.id,
    })
    writeAudit(db, session.row.id, 'admin.config-test-provider', null, { ok: true })
    sendJson(res, 200, { ok: true, model: result.model, latencyMs: Date.now() - startedAt }, NO_STORE)
  } catch (error) {
    const code = error instanceof KimiError ? error.code : 'KIMI_UNAVAILABLE'
    writeAudit(db, session.row.id, 'admin.config-test-provider', null, { ok: false, code })
    const status = code === 'KIMI_RATE_LIMIT' ? 429 : 503
    sendJson(res, status, { ok: false, code, error: error instanceof KimiError ? error.message : 'Kimi 连接测试失败' }, NO_STORE)
  }
}

export const adminConfigRoutes = [
  { method: 'GET', path: '/api/v1/admin/config', handler: handleGetConfig },
  { method: 'POST', path: '/api/v1/admin/config/validate', handler: handleValidateConfig },
  { method: 'PATCH', path: '/api/v1/admin/config', handler: handlePublishConfig },
  { method: 'GET', path: '/api/v1/admin/config/history', handler: handleConfigHistory },
  { method: 'POST', path: '/api/v1/admin/config/rollback', handler: handleRollbackConfig },
  { method: 'POST', path: '/api/v1/admin/config/test-provider', handler: handleTestProvider },
]
