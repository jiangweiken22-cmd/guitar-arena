/**
 * 14.2 世界和素材端点。
 * - POST /world:保存(或同版本更新)世界档案,并按生成计划播种素材行(INSERT OR IGNORE,幂等);
 * - regenerate:generation_version 递增(v1→v2),新版本的素材行重新播种,旧素材保留(规格 4.3);
 * - retry:仅 failed 素材可重试,回到 queued 并 retry_count+1;
 * - 所有行按 user_id 隔离,学员永远看不到其他学员的世界与素材。
 */

import crypto from 'node:crypto'
import { nowIso } from './db.mjs'
import { buildSceneSpecPrompt, enqueueGeneration } from './generation.mjs'
import { readJson, requireUser, rolesOf, sendJson } from './http.mjs'
import { requireIdempotencyKey, runIdempotent } from './idempotency.mjs'
import {
  FALLBACK_ASSETS,
  assetIdempotencyKey,
  assetOutputFileName,
  buildInitialGenerationPlan,
  hashString,
  promptHashFor,
} from './world-plan.mjs'

function validateProfile(profile) {
  if (!profile || typeof profile !== 'object') return '缺少世界档案'
  if (!profile.worldId || typeof profile.worldId !== 'string') return '世界档案缺少 worldId'
  if (!profile.generationVersion || typeof profile.generationVersion !== 'string') return '世界档案缺少 generationVersion'
  if (!profile.identitySeed || typeof profile.identitySeed !== 'string') return '世界档案缺少 identitySeed'
  if (!profile.protagonist?.name) return '世界档案缺少主角'
  if (!profile.world?.theme) return '世界档案缺少世界主题'
  return null
}

function worldRow(row, assetSummary) {
  return {
    worldId: row.world_id,
    generationVersion: row.generation_version,
    identitySeed: row.identity_seed,
    status: row.status,
    profile: JSON.parse(row.profile_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(assetSummary ? { assetSummary } : {}),
  }
}

function assetRow(row) {
  return {
    id: row.id,
    worldId: row.world_id,
    characterId: row.character_id ?? undefined,
    kind: row.kind,
    variant: row.variant,
    status: row.status,
    taskId: row.task_id ?? undefined,
    assetPath: row.asset_path ?? undefined,
    ...(row.mime_type ? { mimeType: row.mime_type } : {}),
    ...(Number.isInteger(row.width) ? { width: row.width } : {}),
    ...(Number.isInteger(row.height) ? { height: row.height } : {}),
    fallbackPath: row.fallback_path ?? undefined,
    promptHash: row.prompt_hash,
    generationVersion: row.generation_version,
    retryCount: row.retry_count,
    errorCode: row.error_code ?? undefined,
    errorMessage: userFacingAssetError(row.error_message),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

/**
 * 用户可见的失败原因:SQLite 约束/引擎层原文绝不外抛,换诚实但友好的可重试文案;
 * errorCode 保持真实,原始 error_message 仍留在库里供后台 admin 路由诊断。
 */
const INTERNAL_ASSET_ERROR_PATTERN = /constraint failed|sqlite|no such (?:table|column)|syntax error/i
function userFacingAssetError(message) {
  if (typeof message !== 'string' || message.length === 0) return undefined
  return INTERNAL_ASSET_ERROR_PATTERN.test(message) ? '生成服务暂时出错，可以重试' : message
}

function summarizeAssets(db, userId, generationVersion) {
  const rows = db.prepare('SELECT status, COUNT(*) AS n FROM generated_assets WHERE user_id = ? AND generation_version = ? GROUP BY status')
    .all(userId, generationVersion)
  const summary = { total: 0, queued: 0, generating: 0, ready: 0, failed: 0 }
  for (const row of rows) {
    summary.total += row.n
    if (row.status in summary) summary[row.status] = row.n
  }
  return summary
}

/** 按生成计划播种素材行;唯一约束命中直接跳过(同计划重复播种安全)。 */
function seedAssets(db, userId, profile) {
  const now = nowIso()
  const insert = db.prepare(`INSERT OR IGNORE INTO generated_assets(
      id, user_id, world_id, character_id, kind, variant, status, task_id, asset_path, fallback_path,
      prompt_hash, generation_version, retry_count, created_at, updated_at
    ) VALUES(?, ?, ?, ?, ?, ?, 'queued', NULL, ?, NULL, ?, ?, 0, ?, ?)`)
  let seeded = 0
  for (const item of buildInitialGenerationPlan(profile)) {
    const promptHash = promptHashFor(profile, item.kind, item.variant, item.detail)
    const id = assetIdempotencyKey({
      userId, worldId: profile.worldId, generationVersion: profile.generationVersion,
      characterId: item.characterId, kind: item.kind, variant: item.variant, promptHash,
    })
    const result = insert.run(
      id, userId, profile.worldId, item.characterId ?? null, item.kind, item.variant,
      assetOutputFileName(profile, item.kind, item.variant, item.characterId),
      promptHash, profile.generationVersion, now, now,
    )
    seeded += result.changes
  }
  return seeded
}

function handleGetWorld(db, req, res) {
  const session = requireUser(db, req)
  const row = db.prepare('SELECT * FROM world_profiles WHERE user_id = ?').get(session.row.id)
  if (!row) return sendJson(res, 404, { error: '还没有创建自己的世界' })
  sendJson(res, 200, { world: worldRow(row, summarizeAssets(db, session.row.id, row.generation_version)) })
}

async function handleSaveWorld(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const profile = body.profile
  const problem = validateProfile(profile)
  if (problem) return sendJson(res, 400, { error: problem })
  const userId = session.row.id
  // 档案里的 userId 必须属于当前登录账号,防止把别人的世界挂到自己名下
  if (profile.userId && profile.userId !== userId) return sendJson(res, 403, { error: '世界档案不属于当前账号' })

  const result = runIdempotent(db, userId, key, () => {
    const now = nowIso()
    const existing = db.prepare('SELECT * FROM world_profiles WHERE user_id = ?').get(userId)
    if (existing && existing.generation_version !== profile.generationVersion) {
      return { status: 409, body: { error: '世界版本不一致，如需重新生成请调用 regenerate' } }
    }
    const status = typeof profile.status === 'string' ? profile.status : 'generating'
    if (!existing) {
      db.prepare('INSERT INTO world_profiles(id, user_id, world_id, generation_version, identity_seed, profile_json, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), userId, profile.worldId, profile.generationVersion, profile.identitySeed, JSON.stringify(profile), status, now, now)
    } else {
      db.prepare('UPDATE world_profiles SET world_id = ?, identity_seed = ?, profile_json = ?, status = ?, updated_at = ? WHERE user_id = ?')
        .run(profile.worldId, profile.identitySeed, JSON.stringify(profile), status, now, userId)
    }
    const seeded = seedAssets(db, userId, profile)
    const row = db.prepare('SELECT * FROM world_profiles WHERE user_id = ?').get(userId)
    return {
      status: existing ? 200 : 201,
      body: { world: worldRow(row, summarizeAssets(db, userId, row.generation_version)), seededAssets: seeded },
    }
  }, body)
  sendJson(res, result.status, result.body)
}

function handleRegenerate(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const userId = session.row.id
  const existing = db.prepare('SELECT * FROM world_profiles WHERE user_id = ?').get(userId)
  if (!existing) return sendJson(res, 404, { error: '还没有创建自己的世界' })

  const result = runIdempotent(db, userId, key, () => {
    const now = nowIso()
    const profile = JSON.parse(existing.profile_json)
    const currentNumber = Number.parseInt(existing.generation_version.replace(/^v/, ''), 10)
    const nextVersion = `v${(Number.isFinite(currentNumber) ? currentNumber : 1) + 1}`
    profile.generationVersion = nextVersion
    profile.status = 'generating'
    profile.updatedAt = now
    db.prepare('UPDATE world_profiles SET generation_version = ?, profile_json = ?, status = ?, updated_at = ? WHERE user_id = ?')
      .run(nextVersion, JSON.stringify(profile), 'generating', now, userId)
    const seeded = seedAssets(db, userId, profile)
    const row = db.prepare('SELECT * FROM world_profiles WHERE user_id = ?').get(userId)
    return {
      status: 200,
      body: { world: worldRow(row, summarizeAssets(db, userId, row.generation_version)), seededAssets: seeded },
    }
  })
  sendJson(res, result.status, result.body)
}

function handleListAssets(db, req, res, url) {
  const session = requireUser(db, req)
  const world = db.prepare('SELECT * FROM world_profiles WHERE user_id = ?').get(session.row.id)
  if (!world) return sendJson(res, 404, { error: '还没有创建自己的世界' })
  const includeAll = url.searchParams.get('all') === '1'
  const rows = includeAll
    ? db.prepare('SELECT * FROM generated_assets WHERE user_id = ? ORDER BY created_at, kind, variant').all(session.row.id)
    : db.prepare('SELECT * FROM generated_assets WHERE user_id = ? AND generation_version = ? ORDER BY created_at, kind, variant')
      .all(session.row.id, world.generation_version)
  sendJson(res, 200, { assets: rows.map(assetRow), generationVersion: world.generation_version })
}

function ownAsset(db, userId, id) {
  return db.prepare('SELECT * FROM generated_assets WHERE id = ? AND user_id = ?').get(id, userId) ?? null
}

function handleGetAsset(db, req, res, url, params) {
  const session = requireUser(db, req)
  const row = ownAsset(db, session.row.id, params.id)
  if (!row) return sendJson(res, 404, { error: '素材不存在' })
  sendJson(res, 200, { asset: assetRow(row) })
}

function handleRetryAsset(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const userId = session.row.id
  const row = ownAsset(db, userId, params.id)
  if (!row) return sendJson(res, 404, { error: '素材不存在' })
  if (row.status !== 'failed') return sendJson(res, 409, { error: '只有生成失败的素材才能重试' })

  const result = runIdempotent(db, userId, key, () => {
    db.prepare(`UPDATE generated_assets
      SET status = 'queued', task_id = NULL, retry_count = retry_count + 1,
          error_code = NULL, error_message = NULL, updated_at = ?
      WHERE id = ?`).run(nowIso(), params.id)
    return { status: 200, body: { asset: assetRow(db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(params.id)) } }
  })
  sendJson(res, result.status, result.body)
}

/* ── P7:世界生成与素材任务队列 ── */

const SUBMIT_TASK_KIND_PATTERN = /^[a-z0-9][a-z0-9-]{0,39}$/
const SUBMIT_TASK_VARIANT_PATTERN = /^[A-Za-z0-9._-]{1,80}$/
/* 服务端角色 id 会使用 user|scope|template 组合；仍拒绝斜杠、空白与控制字符。 */
const SUBMIT_TASK_CHARACTER_ID_PATTERN = /^[A-Za-z0-9._:|-]{1,240}$/

/**
 * POST /world/assets/tasks:前端素材队列(替代已退役的 8788 本机桥接)提交单个生成任务。
 * - 契约复用 enqueueGeneration:幂等键(user/world/kind/variant/promptHash/version)重复提交返回已有任务;
 * - worldId/generationVersion 以服务端 world_profiles 为准;前端尚未同步世界档案时
 *   才回退 body 里的值(任务始终按 user_id 隔离,不会写到别人名下);
 * - 客户端冻结的完整提示词(含道具名等 detail)经 equipment_snapshot_json 透传给队列消费
 *   (generated_assets 无独立 prompt 列,复用既有透传字段,buildSceneSpecPrompt 会拼入);
 * - 额度超限诚实 429,绝不伪造入队成功。
 */
async function handleSubmitAssetTask(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const kind = typeof body?.kind === 'string' ? body.kind.trim() : ''
  const variant = typeof body?.variant === 'string' ? body.variant.trim() : ''
  const prompt = typeof body?.prompt === 'string' ? body.prompt.trim() : ''
  const characterId = typeof body?.characterId === 'string' ? body.characterId.trim() : ''
  if (!SUBMIT_TASK_KIND_PATTERN.test(kind)) return sendJson(res, 400, { error: '素材类型不合法' })
  if (!SUBMIT_TASK_VARIANT_PATTERN.test(variant)) return sendJson(res, 400, { error: '素材变体不合法' })
  if (prompt.length < 10 || prompt.length > 4000) return sendJson(res, 400, { error: '提示词需要 10-4000 字' })
  if (characterId && !SUBMIT_TASK_CHARACTER_ID_PATTERN.test(characterId)) return sendJson(res, 400, { error: '角色标识不合法' })

  const userId = session.row.id
  const world = db.prepare('SELECT world_id, generation_version FROM world_profiles WHERE user_id = ?').get(userId)
  const bodyWorldId = typeof body?.worldId === 'string' ? body.worldId.trim() : ''
  const bodyVersion = typeof body?.generationVersion === 'string' ? body.generationVersion.trim() : ''
  const worldId = world?.world_id ?? (SUBMIT_TASK_VARIANT_PATTERN.test(bodyWorldId) ? bodyWorldId : null)
  const generationVersion = world?.generation_version ?? (/^v\d{1,9}$/.test(bodyVersion) ? bodyVersion : null)
  if (!worldId || !generationVersion) return sendJson(res, 409, { error: '还没有创建自己的世界' })

  const result = runIdempotent(db, userId, key, () => {
    try {
      const { task, created } = enqueueGeneration(db, {
        userId, worldId, characterId: characterId || undefined, kind, variant, generationVersion,
        promptHash: hashString(prompt),
        equipmentSnapshotJson: prompt,
      })
      return { status: created ? 201 : 200, body: { task: taskRow(task), created } }
    } catch (error) {
      if (error?.code === 'QUOTA_EXCEEDED') return { status: 429, body: { error: error.message, code: 'QUOTA_EXCEEDED' } }
      throw error
    }
  }, body)
  sendJson(res, result.status, result.body)
}

/** 任务视图:状态/错误码/重试次数/耗时,用户隔离后仅本人可见。 */
function taskRow(row) {
  const startedAt = row.started_at ?? null
  const finishedAt = row.finished_at ?? null
  return {
    id: row.id,
    worldId: row.world_id,
    characterId: row.character_id ?? undefined,
    kind: row.kind,
    variant: row.variant,
    status: row.status,
    provider: row.provider ?? undefined,
    modelVersion: row.model_version ?? undefined,
    taskId: row.task_id ?? undefined,
    assetPath: row.asset_path ?? undefined,
    ...(row.mime_type ? { mimeType: row.mime_type } : {}),
    ...(Number.isInteger(row.width) ? { width: row.width } : {}),
    ...(Number.isInteger(row.height) ? { height: row.height } : {}),
    fallbackPath: row.fallback_path ?? undefined,
    promptHash: row.prompt_hash,
    generationVersion: row.generation_version,
    retryCount: row.retry_count,
    errorCode: row.error_code ?? undefined,
    errorMessage: userFacingAssetError(row.error_message),
    startedAt: startedAt ?? undefined,
    finishedAt: finishedAt ?? undefined,
    durationMs: startedAt && finishedAt ? Date.parse(finishedAt) - Date.parse(startedAt) : undefined,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function validateGenerateProfile(profile) {
  if (!profile || typeof profile !== 'object') return '缺少世界档案'
  if (!profile.protagonist?.name) return '世界档案缺少主角'
  if (!profile.world?.theme) return '世界档案缺少世界主题'
  return null
}

/**
 * POST /world/generate(P7 引导完成/重建世界):
 * 服务端创建新世界版本(uuid)+ 角色行(主角 1 + 配角最多 5)
 * + 每个角色的 character-base 基础图任务入队;幂等。
 * 主角动作图在基础形象获用户批准后再入队，保证衍生图只锚定已批准身份。
 */
async function handleGenerateWorld(db, req, res) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const body = await readJson(req)
  const profile = body.profile
  const problem = validateGenerateProfile(profile)
  if (problem) return sendJson(res, 400, { error: problem })
  const userId = session.row.id
  if (profile.userId && profile.userId !== userId) return sendJson(res, 403, { error: '世界档案不属于当前账号' })

  try {
    const result = runIdempotent(db, userId, key, () => {
      const now = nowIso()
      const existing = db.prepare('SELECT * FROM world_profiles WHERE user_id = ?').get(userId)
      // 重建世界 = 服务端新发版本号;worldId/identitySeed 沿用已有身份,保证同一用户的世界连续。
      const worldId = existing?.world_id ?? profile.worldId ?? crypto.randomUUID()
      const generationVersion = crypto.randomUUID()
      const identitySeed = existing?.identity_seed ?? profile.identitySeed ?? crypto.randomUUID()
      const merged = {
        ...profile, userId, worldId, generationVersion, identitySeed,
        status: 'generating', createdAt: profile.createdAt ?? now, updatedAt: now,
      }
      if (!existing) {
        db.prepare('INSERT INTO world_profiles(id, user_id, world_id, generation_version, identity_seed, profile_json, status, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?)')
          .run(crypto.randomUUID(), userId, worldId, generationVersion, identitySeed, JSON.stringify(merged), 'generating', now, now)
      } else {
        db.prepare('UPDATE world_profiles SET world_id = ?, generation_version = ?, profile_json = ?, status = ?, updated_at = ? WHERE user_id = ?')
          .run(worldId, generationVersion, JSON.stringify(merged), 'generating', now, userId)
      }

      // 角色:主角 1 + 配角最多 5;修改同名角色 = 版本 +1,不覆盖旧版本(计划 P7 角色一致性)。
      const cast = [
        { ref: profile.protagonist, type: 'protagonist' },
        ...(Array.isArray(profile.companions) ? profile.companions : []).slice(0, 5)
          .map((companion) => ({ ref: companion, type: 'companion' })),
      ]
      const characters = []
      const tasks = []
      for (const member of cast) {
        const charKey = String(member.ref.id ?? member.ref.name)
        const characterId = `${userId}|${worldId}|${charKey}`
        const prev = db.prepare('SELECT * FROM characters WHERE id = ?').get(characterId)
        const version = (prev?.version ?? 0) + 1
        if (prev) {
          db.prepare('UPDATE characters SET name = ?, character_type = ?, version = ?, scene_spec_json = NULL, approved_asset_id = NULL, updated_at = ? WHERE id = ?')
            .run(String(member.ref.name), member.type, version, now, characterId)
        } else {
          db.prepare('INSERT INTO characters(id, user_id, world_id, character_type, name, version, scene_spec_json, approved_asset_id, created_at, updated_at) VALUES(?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)')
            .run(characterId, userId, worldId, member.type, String(member.ref.name), version, now, now)
        }
        characters.push({ id: characterId, name: String(member.ref.name), characterType: member.type, version })

        const taskSpec = { kind: 'character-base', variant: charKey, characterId }
        const enqueued = enqueueGeneration(db, {
          userId, worldId, characterId,
          kind: 'character-base', variant: charKey,
          generationVersion,
          promptHash: hashString(buildSceneSpecPrompt(merged, taskSpec)),
        }, { now })
        tasks.push(enqueued.task)
      }
      const row = db.prepare('SELECT * FROM world_profiles WHERE user_id = ?').get(userId)
      return {
        status: existing ? 200 : 201,
        body: {
          world: worldRow(row, summarizeAssets(db, userId, row.generation_version)),
          characters,
          tasks: tasks.map(taskRow),
        },
      }
    }, body)
    sendJson(res, result.status, result.body)
  } catch (error) {
    if (error.code === 'QUOTA_EXCEEDED') return sendJson(res, 429, { error: error.message, code: error.code })
    throw error
  }
}

/** GET /world/assets/tasks:当前用户自己的任务列表(状态/错误码/重试次数/耗时)。 */
function handleListAssetTasks(db, req, res) {
  const session = requireUser(db, req)
  const rows = db.prepare('SELECT * FROM generated_assets WHERE user_id = ? ORDER BY created_at DESC, kind, variant LIMIT 200')
    .all(session.row.id)
  sendJson(res, 200, { tasks: rows.map(taskRow) })
}

/** 属主或 admin 可操作任务;其它人一律 404(不泄露任务存在)。 */
function taskForAction(db, session, id) {
  const isAdmin = rolesOf(db, session.row.id).includes('admin')
  const row = isAdmin
    ? db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(id)
    : ownAsset(db, session.row.id, id)
  return row ?? null
}

/** POST /world/assets/tasks/:id/retry:failed → queued,retry_count + 1。 */
function handleRetryAssetTask(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const row = taskForAction(db, session, params.id)
  if (!row) return sendJson(res, 404, { error: '素材任务不存在' })
  if (row.status !== 'failed') return sendJson(res, 409, { error: '只有失败的任务才能重试' })

  const result = runIdempotent(db, session.row.id, key, () => {
    db.prepare(`UPDATE generated_assets
      SET status = 'queued', task_id = NULL, retry_count = retry_count + 1,
          error_code = NULL, error_message = NULL, started_at = NULL, finished_at = NULL, updated_at = ?
      WHERE id = ?`).run(nowIso(), row.id)
    return { status: 200, body: { task: taskRow(db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(row.id)) } }
  })
  sendJson(res, result.status, result.body)
}

/** POST /world/assets/tasks/:id/cancel:queued/pending/running → cancelled。 */
function handleCancelAssetTask(db, req, res, url, params) {
  const session = requireUser(db, req)
  const key = requireIdempotencyKey(req)
  const row = taskForAction(db, session, params.id)
  if (!row) return sendJson(res, 404, { error: '素材任务不存在' })
  if (!['queued', 'pending', 'running'].includes(row.status)) return sendJson(res, 409, { error: '只有排队中或生成中的任务才能取消' })

  const result = runIdempotent(db, session.row.id, key, () => {
    db.prepare("UPDATE generated_assets SET status = 'cancelled', finished_at = ?, updated_at = ? WHERE id = ?")
      .run(nowIso(), nowIso(), row.id)
    return { status: 200, body: { task: taskRow(db.prepare('SELECT * FROM generated_assets WHERE id = ?').get(row.id)) } }
  })
  sendJson(res, result.status, result.body)
}

export const worldRoutes = [
  { method: 'GET', path: '/api/v1/world', handler: handleGetWorld },
  { method: 'POST', path: '/api/v1/world', handler: handleSaveWorld },
  { method: 'POST', path: '/api/v1/world/regenerate', handler: handleRegenerate },
  { method: 'POST', path: '/api/v1/world/generate', handler: handleGenerateWorld },
  { method: 'GET', path: '/api/v1/world/assets', handler: handleListAssets },
  // tasks 字面量路由必须先于 /assets/:id,否则 'tasks' 会被当成素材 id。
  { method: 'GET', path: '/api/v1/world/assets/tasks', handler: handleListAssetTasks },
  { method: 'POST', path: '/api/v1/world/assets/tasks', handler: handleSubmitAssetTask },
  { method: 'POST', path: '/api/v1/world/assets/tasks/:id/retry', handler: handleRetryAssetTask },
  { method: 'POST', path: '/api/v1/world/assets/tasks/:id/cancel', handler: handleCancelAssetTask },
  { method: 'GET', path: '/api/v1/world/assets/:id', handler: handleGetAsset },
  { method: 'POST', path: '/api/v1/world/assets/:id/retry', handler: handleRetryAsset },
]
