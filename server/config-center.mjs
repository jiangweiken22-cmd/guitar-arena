/**
 * P3 配置中心(规格 §4.1/§4.2,2026-09-15):统一字段注册表 + 有效值解析 + 发布/回滚。
 *
 * 有效值优先级(每个字段独立判定):
 *   部署环境强制值(env 已设置) → 后台已发布值(app_config_values) → 代码默认值
 *
 * 红线:
 * - 只接受注册表内字段,未知字段一律拒绝;
 * - 密钥字段(kimi.apiKey)只走 admin_config 加密 KV,读视图只返回脱敏信息,
 *   历史表/审计/响应绝不出现明文;
 * - 权限检查、幂等保护、密钥加密、媒体归属等安全规则不在注册表内,不可被配置关掉;
 * - 已运行任务不在中途切换参数:消费方在任务开始时读取一次有效值(见各消费点)。
 */

import crypto from 'node:crypto'
import { KIMI_API_KEY_CONFIG, MINIMAX_API_KEY_CONFIG, deleteConfigValue, readConfigValue, writeConfigValue } from './admin-config.mjs'
import { nowIso } from './db.mjs'

/* ── 工具 ── */

function parseBoolEnv(raw) {
  const text = String(raw ?? '').trim().toLowerCase()
  if (text === '') return undefined
  return ['1', 'true', 'yes', 'on'].includes(text)
}

function parseIntEnv(raw) {
  const text = String(raw ?? '').trim()
  if (text === '') return undefined
  const value = Number(text)
  return Number.isInteger(value) ? value : undefined
}

const MB = 1024 * 1024

/** P5 宝箱默认奖池(与 routes-rewards.mjs 现行常量一致;初次迁移不改变经济规则)。
 * item 是候选来源标识(skin=角色皮肤,emoji=角色表情),运行时由 routes-rewards 解析成候选清单。 */
export const DEFAULT_CHEST_POOL = [
  { tier: 'points-small', kind: 'points', weight: 45, min: 10, max: 20 },
  { tier: 'points-mid', kind: 'points', weight: 25, min: 25, max: 40 },
  { tier: 'points-rare', kind: 'points', weight: 10, min: 66, max: 66 },
  { tier: 'skin', kind: 'item', weight: 12, item: 'skin' },
  { tier: 'emoji', kind: 'item', weight: 8, item: 'emoji' },
]

/* ── 字段注册表 ──
 * type: bool / int / string / json / secret
 * validate(value) 返回错误文案或 null(只在类型解析通过后调用)。
 * env:设置后该字段由部署环境强制,后台只读。 */

export const CONFIG_GROUPS = [
  { id: 'basic', label: '基础应用' },
  { id: 'kimi', label: 'Kimi' },
  { id: 'minimax', label: 'MiniMax' },
  { id: 'ai', label: 'AI 额度' },
  { id: 'media', label: '媒体' },
  { id: 'rewards', label: '奖励' },
  { id: 'daily_cards', label: '每日知识卡', labelEn: 'Daily knowledge cards' },
]

export const CONFIG_FIELDS = [
  {
    key: 'daily_cards.enabled', group: 'daily_cards', label: '开放知识卡生成', labelEn: 'Enable daily card generation', type: 'bool',
    default: false, env: 'TINGXIAN_DAILY_CARDS_ENABLED',
    description: '默认关闭。只控制每日知识卡图片与未缓存翻译的 AI 调用，不影响练习、打卡、积分、资格快照及已生成卡片。开放前需完成真实画质验收；发布开关不会主动批量生成历史卡片。',
    descriptionEn: 'Off by default. Controls daily card images and uncached translations only. Practice, check-ins, points, frozen eligibility and existing cards stay available. Validate real artwork before enabling. Publishing does not start a paid backlog.',
  },
  {
    key: 'basic.registrationEnabled', group: 'basic', label: '开放注册', type: 'bool',
    default: true, env: 'TINGXIAN_REGISTRATION_ENABLED',
    description: '关闭后新账号无法注册,已有账号不受影响。',
  },
  {
    key: 'basic.registrationRequiresApproval', group: 'basic', label: '注册需管理员审核', type: 'bool',
    default: false, env: 'TINGXIAN_REGISTRATION_APPROVAL_REQUIRED',
    description: '开启后新注册账号先进入待审核状态,管理员批准后才能登录；已有账号不受影响。',
  },
  {
    key: 'basic.defaultDailyGoalMinutes', group: 'basic', label: '默认每日练习目标(分钟)', type: 'int',
    default: 30, env: 'TINGXIAN_DEFAULT_DAILY_GOAL_MINUTES',
    validate: (v) => [10, 20, 30].includes(v) ? null : '每日目标只能是 10 / 20 / 30 分钟',
    description: '新注册账号的默认每日目标(现行默认 30 分钟),学员之后可自行调整。',
  },
  {
    key: 'basic.maintenanceMode', group: 'basic', label: '维护模式', type: 'bool',
    default: false, env: 'TINGXIAN_MAINTENANCE_MODE',
    description: '开启后学员与老师的业务请求一律 503「系统维护中」;健康检查/登录保持可用,管理员不受限(以便恢复)。',
  },
  {
    key: 'kimi.apiKey', group: 'kimi', label: 'Kimi API Key', type: 'secret',
    default: null, env: 'MOONSHOT_API_KEY', secretName: KIMI_API_KEY_CONFIG,
    validate: (v) => (typeof v === 'string' && v.trim().length >= 10 ? null : 'Key 长度不足,请检查后重试'),
    description: '只保存加密值;用于识谱、视频点评、知识卡翻译与质检等文字与视觉理解业务，不用于图片生成。',
  },
  {
    key: 'kimi.baseUrl', group: 'kimi', label: '接口地址', type: 'string',
    default: 'https://api.moonshot.cn', env: 'MOONSHOT_BASE_URL',
    validate: (v) => (/^https:\/\/[a-z0-9.-]+(?::\d+)?(?:\/[a-z0-9._/-]*)?$/i.test(v) ? null : '接口地址需为 https URL'),
    description: '大模型开放平台或阿里云百炼兼容模式接口地址(如 https://api.moonshot.cn 或百炼 /compatible-mode/v1)。',
  },
  {
    key: 'kimi.model', group: 'kimi', label: '文本模型', type: 'string',
    default: 'kimi-k3', env: 'KIMI_MODEL',
    validate: (v) => (/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(v) ? null : '模型名格式不正确'),
    description: '识谱、海报文案等文本业务的模型。新任务立即使用,进行中的任务不中途切换。',
  },
  {
    key: 'kimi.visionModel', group: 'kimi', label: '视觉模型', type: 'string',
    default: 'kimi-k3', env: 'MOONSHOT_VISION_MODEL',
    validate: (v) => (/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(v) ? null : '模型名格式不正确'),
    description: '视频点评、曲谱识别等视觉业务的模型。',
  },
  {
    key: 'kimi.timeoutMs', group: 'kimi', label: '调用超时(毫秒)', type: 'int',
    default: 120000, env: 'KIMI_TIMEOUT_MS',
    validate: (v) => (v >= 5000 && v <= 600000 ? null : '超时需在 5 秒到 10 分钟之间'),
    description: '单次 Kimi 调用的最长等待时间;视频理解调用建议保持 2 分钟以上。',
  },
  {
    key: 'minimax.apiKey', group: 'minimax', label: 'MiniMax API Key', type: 'secret',
    default: null, env: 'MINIMAX_API_KEY', secretName: MINIMAX_API_KEY_CONFIG,
    validate: (v) => (typeof v === 'string' && v.trim().length >= 10 ? null : 'Key 长度不足,请检查后重试'),
    description: '运行时图片生成主供应商 Key，只保存加密值；角色、场景、知识卡插画与海报视觉图统一使用 MiniMax。',
  },
  {
    key: 'minimax.imageModel', group: 'minimax', label: '图片模型', type: 'string',
    default: 'image-01-live', env: 'MINIMAX_IMAGE_MODEL',
    validate: (v) => (/^[a-z0-9][a-z0-9.-]{1,63}$/i.test(v) ? null : '模型名格式不正确'),
    description: 'MiniMax 图片生成模型(当前官方仅 image-01 / image-01-live 可用)。',
  },
  {
    key: 'minimax.speechModel', group: 'minimax', label: '语音模型', type: 'string',
    default: 'speech-2.8-turbo', env: 'MINIMAX_SPEECH_MODEL',
    validate: (v) => (/^speech-(?:2\.8|2\.6|02|01)-(?:hd|turbo)$/i.test(v) ? null : '语音模型需为 MiniMax 官方 speech 系列模型'),
    description: '预生成角色数拍音色包使用的同步 TTS 模型；生成后仍需人工审核发布。',
  },
  {
    key: 'minimax.baseUrl', group: 'minimax', label: '接口地址', type: 'string',
    default: 'https://api.minimaxi.com', env: 'MINIMAX_BASE_URL',
    validate: (v) => (/^https:\/\/[a-z0-9.-]+(?::\d+)?$/i.test(v) ? null : '接口地址需为 https URL'),
    description: 'MiniMax 开放平台接口域名；图片与可选数拍语音均由服务端调用。',
  },
  {
    key: 'ai.dailyMaxTasks', group: 'ai', label: '单用户每日任务数', type: 'int',
    default: 50, env: 'TINGXIAN_AI_DAILY_MAX_TASKS',
    validate: (v) => (v >= 1 && v <= 500 ? null : '每日任务数需在 1-500 之间'),
    description: '每个学员每天最多创建的 AI 生成任务数。',
  },
  {
    key: 'ai.monthlyTokenBudget', group: 'ai', label: '单用户每月 token 预算', type: 'int',
    default: 2000000, env: 'TINGXIAN_AI_MONTHLY_TOKEN_BUDGET',
    validate: (v) => (v >= 10000 && v <= 100000000 ? null : '月预算需在 1 万到 1 亿 tokens 之间'),
    description: '每个学员每月可用的 Kimi tokens 上限。',
  },
  {
    key: 'ai.perTaskMaxTokens', group: 'ai', label: '单任务输出 token 上限', type: 'int',
    default: 4096, env: 'TINGXIAN_AI_PER_TASK_MAX_TOKENS',
    validate: (v) => (v >= 256 && v <= 32768 ? null : '单任务输出上限需在 256-32768 之间'),
    description: '单次生成任务允许的最大输出长度。',
  },
  {
    key: 'ai.concurrency', group: 'ai', label: '单用户并发任务数', type: 'int',
    default: 2, env: 'TINGXIAN_AI_CONCURRENCY',
    validate: (v) => (v >= 1 && v <= 8 ? null : '并发数需在 1-8 之间'),
    description: '同一学员同时运行的生成任务上限。',
  },
  {
    key: 'ai.paused', group: 'ai', label: '暂停 AI 消费', type: 'bool',
    default: false, env: 'TINGXIAN_AI_PAUSED',
    description: '开启后所有 Kimi 调用被拦截:点评/素材任务保持排队不执行,同步识谱等请求直接提示已暂停。用于控制用量。',
  },
  {
    key: 'ai.maxRetries', group: 'ai', label: '失败重试上限', type: 'int',
    default: 3, env: 'TINGXIAN_AI_MAX_RETRIES',
    validate: (v) => (v >= 0 && v <= 10 ? null : '重试上限需在 0-10 之间'),
    description: '生成任务失败后的自动重试次数。',
  },
  {
    key: 'ai.tutorModel', group: 'ai', label: '吉他助教问答模型', type: 'string',
    default: 'qwen3.8-flash', env: 'TINGXIAN_AI_TUTOR_MODEL',
    validate: (v) => (/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(v) ? null : '模型名格式不正确'),
    description: '在线 AI 吉他咨询问答使用的快速文本模型。',
  },
  {
    key: 'ai.battleModel', group: 'ai', label: '卡牌对战AI模型', type: 'string',
    default: 'qwen3.7-flash-2026-07-15', env: 'TINGXIAN_AI_BATTLE_MODEL',
    validate: (v) => (/^[a-z0-9][a-z0-9._-]{1,63}$/i.test(v) ? null : '模型名格式不正确'),
    description: '精灵卡牌在线对战 AI 对手决策模型。',
  },
  {
    key: 'media.reviewMaxBytes', group: 'media', label: '云端点评视频上限', type: 'int',
    default: 80 * MB, env: 'TINGXIAN_MEDIA_REVIEW_MAX_BYTES', unit: 'MB',
    validate: (v) => (v >= 1 * MB && v <= 200 * MB ? null : '点评上限需在 1-200MB 之间'),
    description: '超过该大小的视频可存档提交老师,但云端点评会提示先压缩。',
  },
  {
    key: 'media.uploadMaxBytes', group: 'media', label: '视频上传(存档)上限', type: 'int',
    default: 100 * MB, env: 'TINGXIAN_MEDIA_UPLOAD_MAX_BYTES', unit: 'MB',
    validate: (v) => (v >= 1 * MB && v <= 500 * MB ? null : '上传上限需在 1-500MB 之间'),
    description: '超过上限的文件选择后立即提示,不启动读取与分析。',
  },
  {
    key: 'media.retentionDays', group: 'media', label: '练习视频保留天数', type: 'int',
    default: 7, env: 'TINGXIAN_VIDEO_RETENTION_DAYS',
    validate: (v) => (v >= 1 && v <= 90 ? null : '保留期需在 1-90 天之间'),
    description: '从媒体上传完成时间计算;评语不随视频删除;缩短只影响之后到期的文件,保存时不会立刻批量删除。',
  },
  {
    key: 'rewards.chestPool', group: 'rewards', label: '每日宝箱奖池', type: 'json',
    default: DEFAULT_CHEST_POOL,
    validate: validateChestPool,
    description: '服务端加权随机出奖的奖池;道具已拥有时折 30 积分补偿的规则不变。',
  },
]

const FIELD_MAP = new Map(CONFIG_FIELDS.map((field) => [field.key, field]))

/** 管理 API 用此判断发布是否触及注册表里的任一密钥字段。 */
export function hasSecretConfigChange(changes) {
  return Object.keys(changes ?? {}).some((key) => FIELD_MAP.get(key)?.type === 'secret')
}

function validateChestPool(value) {
  if (!Array.isArray(value) || value.length < 1 || value.length > 12) return '奖池需为 1-12 个档位'
  for (const tier of value) {
    if (!tier || typeof tier !== 'object') return '奖池档位格式不正确'
    if (typeof tier.tier !== 'string' || !tier.tier) return '每个档位需要 tier 名称'
    if (!Number.isInteger(tier.weight) || tier.weight < 1 || tier.weight > 10000) return `档位 ${tier.tier} 的权重需为 1-10000 的整数`
    if (tier.kind === 'points') {
      if (!Number.isInteger(tier.min) || !Number.isInteger(tier.max) || tier.min < 1 || tier.max < tier.min || tier.max > 1000) {
        return `积分档位 ${tier.tier} 的 min/max 不正确`
      }
    } else if (tier.kind === 'item') {
      /* item 是候选来源标识;新增来源需同时在 routes-rewards.resolveChestPool 注册 */
      if (!['skin', 'emoji'].includes(tier.item)) return `道具档位 ${tier.tier} 的 item 只能是 skin 或 emoji`
    } else {
      return `档位 ${tier.tier} 的 kind 只能是 points 或 item`
    }
  }
  return null
}

/* ── 类型解析与校验 ── */

class ConfigValidationError extends Error {
  constructor(errors) {
    super('配置校验未通过')
    this.name = 'ConfigValidationError'
    this.errors = errors // Record<key, message>
  }
}

class ConfigRevisionConflict extends Error {
  constructor(currentRevision) {
    super('配置已被其他人修改，请刷新后重试')
    this.name = 'ConfigRevisionConflict'
    this.currentRevision = currentRevision
  }
}

export { ConfigValidationError, ConfigRevisionConflict }

/** 解析单个字段的输入值(发布/校验共用);失败抛 ConfigValidationError(单字段)。 */
function coerceFieldValue(field, raw) {
  switch (field.type) {
    case 'bool': {
      if (typeof raw === 'boolean') return raw
      throw new ConfigValidationError({ [field.key]: '需要 true 或 false' })
    }
    case 'int': {
      const value = typeof raw === 'number' && Number.isInteger(raw) ? raw : NaN
      if (!Number.isInteger(value)) throw new ConfigValidationError({ [field.key]: '需要整数' })
      return value
    }
    case 'string': {
      if (typeof raw !== 'string' || !raw.trim()) throw new ConfigValidationError({ [field.key]: '需要非空文本' })
      return raw.trim()
    }
    case 'secret': {
      if (raw === null) return null // null = 删除后台配置(回落 env/未配置)
      if (typeof raw !== 'string') throw new ConfigValidationError({ [field.key]: '需要文本来设置密钥' })
      return raw
    }
    case 'json': {
      if (raw === null || typeof raw !== 'object') throw new ConfigValidationError({ [field.key]: '需要 JSON 对象/数组' })
      return raw
    }
    default:
      throw new ConfigValidationError({ [field.key]: '未知字段类型' })
  }
}

/** 校验一组变更:未知字段/env 强制字段/类型/业务规则。返回 { values, errors }。 */
export function validateConfigChanges(changes, env = process.env) {
  const values = {}
  const errors = {}
  for (const [key, raw] of Object.entries(changes ?? {})) {
    const field = FIELD_MAP.get(key)
    if (!field) { errors[key] = '未知配置字段'; continue }
    if (isEnvForced(field, env)) { errors[key] = `该字段由环境变量 ${field.env} 强制,后台不可修改`; continue }
    try {
      const value = coerceFieldValue(field, raw)
      const ruleError = value === null && field.type === 'secret' ? null : field.validate?.(value) ?? null
      if (ruleError) errors[key] = ruleError
      else values[key] = value
    } catch (error) {
      if (error instanceof ConfigValidationError) Object.assign(errors, error.errors)
      else throw error
    }
  }
  return { values, errors, ok: Object.keys(errors).length === 0 }
}

/* ── 存储与有效值解析 ── */

function ensureMeta(db) {
  db.prepare('INSERT OR IGNORE INTO app_config_meta(id, revision) VALUES(1, 0)').run()
}

export function getConfigRevision(db) {
  ensureMeta(db)
  return db.prepare('SELECT revision FROM app_config_meta WHERE id = 1').get().revision
}

function isEnvForced(field, env) {
  if (!field.env) return false
  if (field.type === 'bool') return parseBoolEnv(env[field.env]) !== undefined
  if (field.type === 'int') return parseIntEnv(env[field.env]) !== undefined
  return String(env[field.env] ?? '').trim() !== ''
}

function envValue(field, env) {
  if (field.type === 'bool') return parseBoolEnv(env[field.env])
  if (field.type === 'int') return parseIntEnv(env[field.env])
  return String(env[field.env] ?? '').trim()
}

function readPublished(db, key) {
  const row = db.prepare('SELECT value, updated_at, updated_by FROM app_config_values WHERE key = ?').get(key)
  if (!row) return null
  try {
    return { value: JSON.parse(row.value), updatedAt: row.updated_at, updatedBy: row.updated_by ?? null }
  } catch {
    return null // 防御:发布值只能是 JSON;损坏视为未发布
  }
}

/** 单字段有效值(非密钥):env → 已发布 → 默认。 */
export function getEffectiveValue(db, key, env = process.env) {
  const field = FIELD_MAP.get(key)
  if (!field) throw new Error(`未注册的配置字段:${key}`)
  if (field.type === 'secret') throw new Error('密钥字段请用 getSecretView')
  if (isEnvForced(field, env)) return envValue(field, env)
  const published = readPublished(db, key)
  return published ? published.value : field.default
}

/** 密钥字段脱敏视图:configured/source/updatedAt/masked,绝不返回明文。 */
function getSecretView(db, field, env) {
  const secretName = field.secretName ?? KIMI_API_KEY_CONFIG
  if (isEnvForced(field, env)) {
    const value = String(env[field.env])
    return { configured: true, source: 'env', masked: `…${value.slice(-4)}`, updatedAt: null, updatedBy: null }
  }
  const row = db.prepare('SELECT updated_at, updated_by FROM admin_config WHERE key = ?').get(secretName)
  if (!row) return { configured: false, source: 'none', masked: null, updatedAt: null, updatedBy: null }
  try {
    const plain = readConfigValue(db, secretName, env)
    return {
      configured: Boolean(plain),
      source: 'published',
      masked: plain ? `…${plain.slice(-4)}` : null,
      updatedAt: row.updated_at,
      updatedBy: row.updated_by ?? null,
    }
  } catch {
    /* ponytail: a stored ciphertext is not a configured provider when the
       runtime cannot decrypt it; keep the source for repair without exposing it. */
    return {
      configured: false,
      source: 'published',
      masked: '(密文无法解密)',
      updatedAt: row.updated_at,
      updatedBy: row.updated_by ?? null,
    }
  }
}

/**
 * 密钥字段有效值(仅服务端消费方使用,如 MiniMax provider):env 强制 → admin_config 加密存储。
 * 解密失败按未配置处理(返回 null),绝不带明文进错误。未注册/非密钥字段抛错。
 */
export function getSecretValue(db, key, env = process.env) {
  const field = FIELD_MAP.get(key)
  if (!field) throw new Error(`未注册的配置字段:${key}`)
  if (field.type !== 'secret') throw new Error('非密钥字段请用 getEffectiveValue')
  if (isEnvForced(field, env)) return String(env[field.env]).trim()
  try {
    return readConfigValue(db, field.secretName ?? KIMI_API_KEY_CONFIG, env)
  } catch {
    return null
  }
}

/** 管理视图:全部字段的有效值/来源/可编辑/修改人与时间 + 全局版本号。 */
export function getConfigView(db, env = process.env) {
  const groups = CONFIG_GROUPS.map((group) => ({
    id: group.id,
    label: group.label,
    ...(group.labelEn ? { labelEn: group.labelEn } : {}),
    fields: CONFIG_FIELDS.filter((field) => field.group === group.id).map((field) => {
      const base = {
        key: field.key, label: field.label, type: field.type, description: field.description,
        ...(field.labelEn ? { labelEn: field.labelEn, descriptionEn: field.descriptionEn } : {}),
        unit: field.unit, envForced: isEnvForced(field, env), envName: field.env ?? null,
        editable: !isEnvForced(field, env),
      }
      if (field.type === 'secret') return { ...base, ...getSecretView(db, field, env) }
      const published = readPublished(db, field.key)
      const source = isEnvForced(field, env) ? 'env' : published ? 'published' : 'default'
      return {
        ...base,
        value: source === 'env' ? envValue(field, env) : source === 'published' ? published.value : field.default,
        source,
        updatedAt: published?.updatedAt ?? null,
        updatedBy: published?.updatedBy ?? null,
      }
    }),
  }))
  return { revision: getConfigRevision(db), groups }
}

/* ── 发布与回滚 ── */

/**
 * 发布变更:校验 → 版本冲突检查(409) → 事务写入 → 版本 +1 → 非密钥历史。
 * 返回 { revision, applied: string[] }。密钥不进历史;删除密钥记 changed 但 value=null。
 */
export function publishConfigChanges(db, { expectedRevision, changes, actorId }, env = process.env) {
  const { values, errors, ok } = validateConfigChanges(changes, env)
  if (!ok) throw new ConfigValidationError(errors)
  if (Object.keys(values).length === 0) throw new ConfigValidationError({ _global: '没有可发布的变更' })

  const now = nowIso()
  /* node:sqlite 无 transaction 助手,沿用项目 BEGIN/COMMIT 手动事务惯例 */
  db.exec('BEGIN')
  try {
    ensureMeta(db)
    const current = db.prepare('SELECT revision FROM app_config_meta WHERE id = 1').get().revision
    if (expectedRevision !== current) throw new ConfigRevisionConflict(current)
    const next = current + 1
    const applied = []
    for (const [key, value] of Object.entries(values)) {
      const field = FIELD_MAP.get(key)
      if (field.type === 'secret') {
        const secretName = field.secretName ?? KIMI_API_KEY_CONFIG
        if (value === null) deleteConfigValue(db, secretName)
        else writeConfigValue(db, secretName, value, actorId, env)
        applied.push(key)
        continue // 密钥:不进 app_config_values / 历史
      }
      db.prepare(`INSERT INTO app_config_values(key, value, updated_at, updated_by) VALUES(?, ?, ?, ?)
        ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
        .run(key, JSON.stringify(value), now, actorId ?? null)
      db.prepare('INSERT INTO app_config_history(id, revision, key, value, changed_by, changed_at) VALUES(?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), next, key, JSON.stringify(value), actorId ?? null, now)
      applied.push(key)
    }
    db.prepare('UPDATE app_config_meta SET revision = ? WHERE id = 1').run(next)
    db.exec('COMMIT')
    return { revision: next, applied }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

/** 非密钥历史(倒序);密钥字段从不出现。 */
export function getConfigHistory(db, limit = 50) {
  return db.prepare(`SELECT h.revision, h.key, h.value, h.changed_by, h.changed_at, u.username AS changed_by_username
    FROM app_config_history h LEFT JOIN users u ON u.id = h.changed_by
    ORDER BY h.revision DESC, h.changed_at DESC, h.key ASC LIMIT ?`).all(limit)
    .map((row) => ({
      revision: row.revision,
      key: row.key,
      value: row.value === null ? null : JSON.parse(row.value),
      changedBy: row.changed_by_username ?? row.changed_by ?? null,
      changedAt: row.changed_at,
    }))
}

/**
 * 回滚到指定历史版本的非密钥状态:以目标版本为止每个字段的最后值重放,
 * 作为一次新发布(版本 +1,写历史,密钥不受影响)。
 */
export function rollbackConfig(db, { targetRevision, expectedRevision, actorId }, env = process.env) {
  const current = getConfigRevision(db)
  if (!Number.isInteger(targetRevision) || targetRevision < 0 || targetRevision >= current) {
    throw new ConfigValidationError({ _global: `只能回滚到 0 到 ${current - 1} 之间的历史版本` })
  }
  /* 目标版本的非密钥状态 = 各字段在 ≤targetRevision 的最后一条历史值 */
  const rows = db.prepare(`SELECT key, value FROM app_config_history h
    WHERE revision <= ? AND NOT EXISTS(
      SELECT 1 FROM app_config_history newer
      WHERE newer.key = h.key AND newer.revision <= ? AND (newer.revision > h.revision OR (newer.revision = h.revision AND newer.changed_at > h.changed_at))
    )`).all(targetRevision, targetRevision)
  const targetState = new Map(rows.map((row) => [row.key, JSON.parse(row.value)]))
  /* 与当前已发布状态的差集作为变更(目标里没有的字段 = 恢复默认,即删除已发布值) */
  const changes = {}
  for (const field of CONFIG_FIELDS) {
    if (field.type === 'secret' || isEnvForced(field, env)) continue
    const currentPublished = readPublished(db, field.key)
    const targetHas = targetState.has(field.key)
    if (targetHas) {
      const targetValue = targetState.get(field.key)
      if (JSON.stringify(currentPublished?.value) !== JSON.stringify(targetValue)) changes[field.key] = targetValue
    } else if (currentPublished) {
      changes[field.key] = RESET_TO_DEFAULT
    }
  }
  if (Object.keys(changes).length === 0) throw new ConfigValidationError({ _global: '当前配置已经与该历史版本一致' })
  const now = nowIso()
  db.exec('BEGIN')
  try {
    ensureMeta(db)
    const currentNow = db.prepare('SELECT revision FROM app_config_meta WHERE id = 1').get().revision
    if (expectedRevision !== currentNow) throw new ConfigRevisionConflict(currentNow)
    const next = currentNow + 1
    const applied = []
    for (const [key, value] of Object.entries(changes)) {
      if (value === RESET_TO_DEFAULT) {
        db.prepare('DELETE FROM app_config_values WHERE key = ?').run(key)
        db.prepare('INSERT INTO app_config_history(id, revision, key, value, changed_by, changed_at) VALUES(?, ?, ?, NULL, ?, ?)')
          .run(crypto.randomUUID(), next, key, actorId ?? null, now)
      } else {
        db.prepare(`INSERT INTO app_config_values(key, value, updated_at, updated_by) VALUES(?, ?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
          .run(key, JSON.stringify(value), now, actorId ?? null)
        db.prepare('INSERT INTO app_config_history(id, revision, key, value, changed_by, changed_at) VALUES(?, ?, ?, ?, ?, ?)')
          .run(crypto.randomUUID(), next, key, JSON.stringify(value), actorId ?? null, now)
      }
      applied.push(key)
    }
    db.prepare('UPDATE app_config_meta SET revision = ? WHERE id = 1').run(next)
    db.exec('COMMIT')
    return { revision: next, applied }
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }
}

const RESET_TO_DEFAULT = Symbol('reset-to-default')

/* ── generation_limits 一次性迁移 ──
 * 旧的单行额度表若被管理员改过(updated_by 非空),把五个值作为已发布值写入配置中心;
 * 未改动过则跳过(默认值已在注册表)。只执行一次(以 ai.dailyMaxTasks 是否已发布为标记)。 */
export function migrateGenerationLimitsToConfigCenter(db, env = process.env) {
  const already = db.prepare('SELECT 1 FROM app_config_values WHERE key = ?').get('ai.dailyMaxTasks')
  if (already) return { migrated: false }
  const row = db.prepare('SELECT * FROM generation_limits WHERE id = 1 AND updated_by IS NOT NULL').get()
  if (!row) return { migrated: false }
  const changes = {
    'ai.dailyMaxTasks': row.daily_max_tasks,
    'ai.monthlyTokenBudget': row.monthly_token_budget,
    'ai.perTaskMaxTokens': row.per_task_max_tokens,
    'ai.concurrency': row.concurrency,
    'ai.maxRetries': row.max_retries,
  }
  const { values, ok } = validateConfigChanges(changes, env)
  if (!ok) return { migrated: false } // 旧值超出新规则:保持默认,后台可再改
  const result = publishConfigChanges(db, {
    expectedRevision: getConfigRevision(db),
    changes: values,
    actorId: null,
  }, env)
  return { migrated: true, revision: result.revision, fields: result.applied }
}
