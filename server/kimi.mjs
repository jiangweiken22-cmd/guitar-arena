/**
 * Kimi(Moonshot)服务端统一客户端(计划 §3.1)。
 * - 所有请求由服务端发起;Key 只从 process.env.MOONSHOT_API_KEY 读取,
 *   绝不写入文件、日志或错误消息;
 * - base URL 用 MOONSHOT_BASE_URL 覆盖(默认 https://api.moonshot.cn);
 * - 模型默认 kimi-k3(KIMI_MODEL 覆盖);
 * - 每次调用落库 kimi_calls:provider/model/modelVersion/promptHash/inputHash/
 *   token usage/失败原因/成本估算(单价见 KIMI_PRICE_PER_1K_TOKENS 常量)。
 */

import crypto from 'node:crypto'
import { KIMI_API_KEY_CONFIG, readConfigValue } from './admin-config.mjs'
import { getEffectiveValue } from './config-center.mjs'
import { nowIso } from './db.mjs'

export const KIMI_PROVIDER = 'kimi'
export const KIMI_DEFAULT_BASE_URL = 'https://api.moonshot.cn'
export const KIMI_DEFAULT_MODEL = 'kimi-k3'
export const KIMI_DEFAULT_TUTOR_MODEL = 'qwen3.8-flash'
export const KIMI_DEFAULT_BATTLE_MODEL = 'qwen3.7-flash-2026-07-15'
export const KIMI_DEFAULT_TIMEOUT_MS = 120000

/** 成本估算单价(元 / 1K tokens),常量配置;管理员调价只改这里。 */
export const KIMI_PRICE_PER_1K_TOKENS = { prompt: 0.012, completion: 0.012 }

/** 结构化错误:code ∈ KIMI_UNAVAILABLE / KIMI_RATE_LIMIT / KIMI_BAD_OUTPUT。 */
export class KimiError extends Error {
  constructor(code, message) {
    super(message)
    this.name = 'KimiError'
    this.code = code
  }
}

/**
 * Kimi 配置:env(MOONSHOT_API_KEY 等)优先;env 未配置且传入 db 时,
 * 回落到配置中心已发布值(P3;密钥仍为 admin_config 加密存储)。不传 db 时行为与旧版完全一致。
 * 解密失败(密钥轮换/密文损坏)按未配置处理,绝不在错误里带明文。
 */
export function kimiConfig(env = process.env, db = null) {
  let apiKey = String(env.MOONSHOT_API_KEY || env.DASHSCOPE_API_KEY || env.BAILIAN_API_KEY || '')
  if (!apiKey && db) {
    try {
      apiKey = readConfigValue(db, KIMI_API_KEY_CONFIG, env) ?? ''
    } catch {
      apiKey = ''
    }
  }
  /* P3:模型/超时走配置中心(env 强制 → 已发布 → 默认);db 缺省时保持旧 env/默认口径 */
  const fromCenter = (key) => {
    if (!db) return undefined
    try { return getEffectiveValue(db, key, env) } catch { return undefined }
  }
  return {
    apiKey,
    baseUrl: String(env.MOONSHOT_BASE_URL ?? fromCenter('kimi.baseUrl') ?? KIMI_DEFAULT_BASE_URL).replace(/\/+$/, ''),
    model: String(env.KIMI_MODEL ?? fromCenter('kimi.model') ?? KIMI_DEFAULT_MODEL),
    // 视觉模型单独走 MOONSHOT_VISION_MODEL,缺省回落到配置中心视觉模型,再回落通用默认模型
    visionModel: String(env.MOONSHOT_VISION_MODEL ?? fromCenter('kimi.visionModel') ?? KIMI_DEFAULT_MODEL),
    tutorModel: String(env.TINGXIAN_AI_TUTOR_MODEL ?? fromCenter('ai.tutorModel') ?? KIMI_DEFAULT_TUTOR_MODEL),
    battleModel: String(env.TINGXIAN_AI_BATTLE_MODEL ?? fromCenter('ai.battleModel') ?? KIMI_DEFAULT_BATTLE_MODEL),
    timeoutMs: Number(env.KIMI_TIMEOUT_MS ?? fromCenter('kimi.timeoutMs') ?? KIMI_DEFAULT_TIMEOUT_MS),
  }
}

function sha256(text) {
  return crypto.createHash('sha256').update(text, 'utf8').digest('hex')
}

/** 保险丝:任何上游文本先进来都把 Key 抹掉,再截断,才允许进入错误消息/日志。 */
function redact(text, apiKey) {
  let out = String(text ?? '')
  if (apiKey) out = out.split(apiKey).join('***')
  return out.slice(0, 200)
}

function parseStructuredJson(content) {
  const text = String(content ?? '').trim()
  try { return JSON.parse(text) } catch {}
  const fenced = text.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i)
  if (fenced) {
    try { return JSON.parse(fenced[1]) } catch {}
  }

  /* Kimi may add a short wrapper or a think block. Find complete JSON values
     while respecting quoted braces; first/last-brace slicing breaks as soon as
     a wrapper or a string contains another brace. */
  for (let start = 0; start < text.length; start += 1) {
    if (text[start] !== '{' && text[start] !== '[') continue
    const stack = []
    let quoted = false
    let escaped = false
    for (let index = start; index < text.length; index += 1) {
      const char = text[index]
      if (quoted) {
        if (escaped) escaped = false
        else if (char === '\\') escaped = true
        else if (char === '"') quoted = false
        continue
      }
      if (char === '"') { quoted = true; continue }
      if (char === '{' || char === '[') stack.push(char === '{' ? '}' : ']')
      else if (char === '}' || char === ']') {
        if (stack.at(-1) !== char) break
        stack.pop()
      }
      if (stack.length === 0) {
        try { return JSON.parse(text.slice(start, index + 1)) } catch { break }
      }
    }
  }
  throw new Error('invalid structured JSON')
}

function structuredJsonDiagnostic(content, finishReason) {
  const text = typeof content === 'string' ? content.trim() : ''
  return `finish_reason=${String(finishReason ?? 'unknown')};content_type=${typeof content};content_length=${text.length};starts_fence=${/^```/.test(text)};ends_fence=${/```$/.test(text)};has_think_tag=${/<\/?think\b/i.test(text)}`
}

/** 对外暴露的脱敏保险丝(图片统一层 kimi-image.mjs 复用),口径与内部 redact 一致。 */
export function redactKimiText(text, apiKey) {
  return redact(text, apiKey)
}

/**
 * callKimiJson 落库 kimi_calls 用的 inputHash。导出供 kimi-image.mjs 幂等预查:
 * 同一 inputHash 视为同一生成输入,预查与落库必须用同一函数,口径才一致。
 */
export function kimiJsonInputHash({ model, prompt, schema, maxTokens }) {
  return sha256(JSON.stringify({ model, prompt: String(prompt), schema, maxTokens }))
}

/**
 * P5c 受控运维(规格 §4.4):「暂停 AI 消费」总开关。
 * 所有 Kimi 调用入口统一拦截——同步请求(识谱/海报/连通性测试)直接抛 KIMI_PAUSED;
 * 异步任务执行器在认领前自查(video-jobs/generation),任务保持 queued 不消耗用量。
 * 配置读取失败按未暂停处理,绝不因开关故障阻塞业务。
 */
export function assertAiNotPaused(db, env = process.env) {
  if (!db) return
  let paused = false
  try { paused = getEffectiveValue(db, 'ai.paused', env) === true } catch { paused = false }
  if (paused) throw new KimiError('KIMI_PAUSED', 'AI 消费已被管理员暂停，请稍后再试')
}

export function estimateKimiCost(usage) {
  const prompt = (usage?.promptTokens ?? 0) / 1000 * KIMI_PRICE_PER_1K_TOKENS.prompt
  const completion = (usage?.completionTokens ?? 0) / 1000 * KIMI_PRICE_PER_1K_TOKENS.completion
  return Math.round((prompt + completion) * 1e6) / 1e6
}

/** 落库 kimi_calls;调用方传入 db 才记录。 */
export function recordKimiCall(db, record) {
  db.prepare(`INSERT INTO kimi_calls(
      id, user_id, asset_id, provider, model, model_version, prompt_hash, input_hash,
      prompt_tokens, completion_tokens, total_tokens, cost_estimate, status, error_code, error_message, created_at
    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      crypto.randomUUID(), record.userId ?? null, record.assetId ?? null,
      record.provider ?? KIMI_PROVIDER, record.model, record.modelVersion ?? null,
      record.promptHash, record.inputHash,
      record.usage?.promptTokens ?? null, record.usage?.completionTokens ?? null, record.usage?.totalTokens ?? null,
      record.usage ? estimateKimiCost(record.usage) : null,
      record.status, record.errorCode ?? null, record.errorMessage ?? null, nowIso(),
    )
}

/** 消息里的文本部分(字符串或 text 分片)拼成纯文本,用于 promptHash。 */
function textOfMessages(messages) {
  return messages.map((message) => {
    const content = message?.content
    if (typeof content === 'string') return content
    if (!Array.isArray(content)) return ''
    return content
      .filter((part) => part?.type === 'text')
      .map((part) => String(part.text ?? ''))
      .join('\n')
  }).join('\n')
}

/** 供 inputHash 的消息副本:图片/视频分片只留 sha256,不把 base64 原文写进哈希输入(避免巨型字符串)。 */
function hashableMessages(messages) {
  return messages.map((message) => {
    const content = message?.content
    if (!Array.isArray(content)) return { role: message?.role, content }
    return {
      role: message?.role,
      content: content.map((part) => {
        if (part?.type === 'image_url') return { type: 'image_url', sha256: sha256(String(part?.image_url?.url ?? '')) }
        if (part?.type === 'video_url') return { type: 'video_url', sha256: sha256(String(part?.video_url?.url ?? '')) }
        return part
      }),
    }
  })
}

/**
 * 为百炼 Qwen / Omni 模型追加 JSON 格式约束提示，深度克隆消息列表，绝不污染调用方原数组。
 */
function withJsonConstraintMessages(messages, schema) {
  const hint = schema
    ? `请严格只输出一个符合以下 JSON Schema 的合法 JSON 对象，不要输出 Markdown 代码块或额外解释：${JSON.stringify(schema)}`
    : '请严格只输出一个合法 JSON 对象，不要输出 Markdown 代码块或额外解释。'
  const cloned = messages.map((msg) => ({
    ...msg,
    content: Array.isArray(msg?.content) ? msg.content.map((part) => ({ ...part })) : msg?.content,
  }))
  for (let i = cloned.length - 1; i >= 0; i -= 1) {
    const msg = cloned[i]
    if (msg?.role !== 'user') continue
    if (typeof msg.content === 'string') {
      msg.content = `${msg.content}\n\n${hint}`
      return cloned
    }
    if (Array.isArray(msg.content)) {
      msg.content = [...msg.content, { type: 'text', text: hint }]
      return cloned
    }
  }
  const sysIdx = cloned.findIndex((msg) => msg?.role === 'system' && typeof msg.content === 'string')
  if (sysIdx >= 0) {
    cloned[sysIdx].content = `${cloned[sysIdx].content}\n${hint}`
    return cloned
  }
  return [{ role: 'system', content: hint }, ...cloned]
}

/**
 * 解析 SSE 流式响应(data: {...})，聚合 delta.content 与最后一个 chunk 的 usage。
 */
function parseSseChatPayload(rawText, fallbackModel) {
  const lines = String(rawText ?? '').split(/\r?\n/)
  let content = ''
  let usage = null
  let model = fallbackModel
  let finishReason = null
  let parsedChunks = 0
  for (const rawLine of lines) {
    const line = rawLine.trim()
    if (!line.startsWith('data:')) continue
    const payload = line.slice(5).trim()
    if (!payload || payload === '[DONE]') continue
    const chunk = JSON.parse(payload)
    parsedChunks += 1
    if (typeof chunk?.model === 'string' && chunk.model) model = chunk.model
    if (chunk?.usage && typeof chunk.usage === 'object') usage = chunk.usage
    const choice = chunk?.choices?.[0]
    if (choice?.finish_reason) finishReason = choice.finish_reason
    const deltaContent = choice?.delta?.content ?? choice?.message?.content
    if (typeof deltaContent === 'string') {
      content += deltaContent
    } else if (Array.isArray(deltaContent)) {
      content += deltaContent
        .filter((part) => part?.type === 'text' || typeof part?.text === 'string')
        .map((part) => String(part.text ?? ''))
        .join('')
    }
  }
  if (parsedChunks === 0) throw new Error('empty event-stream')
  return {
    model,
    choices: [{ finish_reason: finishReason ?? 'stop', message: { content } }],
    usage: usage ?? {},
  }
}

/**
 * chat/completions 共享核心:结构化 JSON 输出 + kimi_calls 落库。
 * model/messages 由调用方给定;文本与视觉两条路径(error 口径、redact、成本估算)完全一致。
 */
async function requestChatJson({
  config, model, messages, schema, schemaName, maxTokens, fetchImpl, db, userId, assetId,
  promptHash, inputHash, unavailableMessage, reasoningEffort,
}) {
  const log = (fields) => {
    if (db) recordKimiCall(db, { userId, assetId, model, promptHash, inputHash, ...fields })
  }

  if (!config.apiKey) {
    const error = new KimiError('KIMI_UNAVAILABLE', unavailableMessage)
    log({ status: 'failed', errorCode: error.code, errorMessage: error.message })
    throw error
  }

  const cleanBase = String(config.baseUrl ?? KIMI_DEFAULT_BASE_URL).replace(/\/+$/, '')
  const endpoint = /\/v\d+$/i.test(cleanBase)
    ? `${cleanBase}/chat/completions`
    : `${cleanBase}/v1/chat/completions`
  const isOmni = /omni/i.test(model)
  const isQwenOrBailian = isOmni || /^qwen/i.test(model) || /aliyuncs\.com|dashscope/i.test(cleanBase)

  let requestBody
  if (isOmni) {
    requestBody = {
      model,
      messages: withJsonConstraintMessages(messages, schema),
      max_tokens: maxTokens,
      temperature: 0.3,
      stream: true,
      modalities: ['text'],
      stream_options: { include_usage: true },
    }
  } else if (isQwenOrBailian) {
    requestBody = {
      model,
      messages: withJsonConstraintMessages(messages, schema),
      response_format: { type: 'json_object' },
      max_tokens: maxTokens,
      temperature: 0.3,
      ...(reasoningEffort ? {} : { enable_thinking: false }),
    }
  } else {
    requestBody = {
      model,
      messages,
      response_format: { type: 'json_schema', json_schema: { name: schemaName, schema } },
      max_tokens: maxTokens,
      // kimi-k3 only accepts temperature 1; the json_schema contract keeps output deterministic enough.
      temperature: 1,
      // 推理强度仅在调用方显式指定时下发(kimi-k3 支持 low/high/max,默认 max 太慢且易截断)
      ...(reasoningEffort ? { reasoning_effort: reasoningEffort } : {}),
    }
  }

  const doFetch = fetchImpl ?? globalThis.fetch
  let response
  try {
    response = await doFetch(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${config.apiKey}` },
      /* P3:调用超时由配置中心下发(kimi.timeoutMs,默认 120s);注入 fetch 的测试不受影响 */
      ...(fetchImpl ? {} : { signal: AbortSignal.timeout(config.timeoutMs ?? KIMI_DEFAULT_TIMEOUT_MS) }),
      body: JSON.stringify(requestBody),
    })
  } catch (cause) {
    const error = new KimiError('KIMI_UNAVAILABLE', `Kimi 网络请求失败: ${redact(cause?.message, config.apiKey)}`)
    log({ status: 'failed', errorCode: error.code, errorMessage: error.message })
    throw error
  }

  if (!response.ok) {
    const detail = redact(await response.text().catch(() => ''), config.apiKey)
    const code = response.status === 429 ? 'KIMI_RATE_LIMIT' : 'KIMI_UNAVAILABLE'
    const message = code === 'KIMI_RATE_LIMIT'
      ? 'Kimi 请求被限流，请稍后重试'
      : `Kimi 服务暂时不可用(HTTP ${response.status})`
    const error = new KimiError(code, detail ? `${message}: ${detail}` : message)
    log({ status: 'failed', errorCode: code, errorMessage: error.message })
    throw error
  }

  let data
  try {
    const contentType = String(response.headers?.get?.('content-type') ?? '').toLowerCase()
    if (contentType.includes('text/event-stream') || (isOmni && typeof response.text === 'function')) {
      const rawText = await response.text()
      const trimmed = String(rawText ?? '').trimStart()
      data = trimmed.startsWith('data:') ? parseSseChatPayload(rawText, model) : JSON.parse(rawText)
    } else {
      data = await response.json()
    }
  } catch {
    const error = new KimiError('KIMI_BAD_OUTPUT', 'Kimi 响应不是合法 JSON')
    log({ status: 'failed', errorCode: error.code, errorMessage: error.message })
    throw error
  }
  const rawContent = data?.choices?.[0]?.message?.content
  const content = typeof rawContent === 'string'
    ? rawContent
    : Array.isArray(rawContent)
      ? rawContent.filter((part) => part?.type === 'text').map((part) => String(part.text ?? '')).join('\n')
      : rawContent
  if (typeof content !== 'string' || content.trim() === '') {
    const error = new KimiError('KIMI_BAD_OUTPUT', 'Kimi 响应缺少消息内容')
    log({ status: 'failed', errorCode: error.code, errorMessage: error.message })
    throw error
  }
  let json
  try {
    json = parseStructuredJson(content)
  } catch {
    const finishReason = data?.choices?.[0]?.finish_reason
    const diagnostic = structuredJsonDiagnostic(rawContent, finishReason)
    const error = new KimiError('KIMI_BAD_OUTPUT', `Kimi 输出不是合法 JSON（${diagnostic}）`)
    log({ status: 'failed', errorCode: error.code, errorMessage: error.message })
    throw error
  }

  const usage = {
    promptTokens: data?.usage?.prompt_tokens ?? 0,
    completionTokens: data?.usage?.completion_tokens ?? 0,
    totalTokens: data?.usage?.total_tokens ?? 0,
  }
  const modelVersion = typeof data?.model === 'string' ? data.model : model
  log({ status: 'succeeded', modelVersion, usage })
  return { json, usage, model, modelVersion }
}

/**
 * 调 chat/completions 并解析结构化 JSON 输出。
 * 返回 { json, usage: { promptTokens, completionTokens, totalTokens }, model, modelVersion }。
 * fetchImpl 可注入(测试);db/userId/assetId 传入即落库 kimi_calls。
 */
export async function callKimiJson({ prompt, schema, schemaName = 'scene_spec', maxTokens = 4096, fetchImpl, db, userId, assetId, reasoningEffort }) {
  assertAiNotPaused(db ?? null)
  const config = kimiConfig(process.env, db ?? null)
  const promptHash = sha256(String(prompt))
  const inputHash = kimiJsonInputHash({ model: config.model, prompt, schema, maxTokens })
  return requestChatJson({
    config,
    model: config.model,
    messages: [
      { role: 'system', content: '你是绘本素材设计助手。只输出符合给定 JSON Schema 的 JSON，不要输出任何其他文字。' },
      { role: 'user', content: String(prompt) },
    ],
    schema,
    schemaName,
    maxTokens,
    fetchImpl,
    db,
    userId,
    assetId,
    promptHash,
    inputHash,
    unavailableMessage: 'Kimi 服务未配置密钥，素材生成能力暂停',
    reasoningEffort,
  })
}

/**
 * 视觉路径(P3 识谱):messages 里可带 base64 data URL 图片分片(image_url)。
 * 模型走 MOONSHOT_VISION_MODEL,缺省 KIMI_DEFAULT_MODEL;其余口径与 callKimiJson 一致。
 * promptHash 只哈希文本;inputHash 中图片分片以 sha256 代替,Key 与图片原文都不落库。
 */
export async function callKimiVisionJson({ messages, schema, schemaName = 'score_recognition', maxTokens = 4096, fetchImpl, db, userId, assetId, reasoningEffort }) {
  assertAiNotPaused(db ?? null)
  const config = kimiConfig(process.env, db ?? null)
  const promptHash = sha256(textOfMessages(messages))
  const inputHash = sha256(JSON.stringify({ model: config.visionModel, messages: hashableMessages(messages), schema, maxTokens }))
  return requestChatJson({
    config,
    model: config.visionModel,
    messages,
    schema,
    schemaName,
    maxTokens,
    fetchImpl,
    db,
    userId,
    assetId,
    promptHash,
    inputHash,
    unavailableMessage: 'Kimi 服务未配置密钥，识谱能力暂停',
    reasoningEffort,
  })
}

/**
 * 视频路径(K3 云端视频点评):messages 里可带 data URL 视频分片(video_url)。
 * 口径与视觉路径一致;视频分片 inputHash 同样只留 sha256,视频原文不落库。
 */
export async function callKimiVideoJson({ messages, schema, schemaName = 'guitar_video_review', maxTokens = 4096, fetchImpl, db, userId, assetId, reasoningEffort }) {
  assertAiNotPaused(db ?? null)
  const config = kimiConfig(process.env, db ?? null)
  const promptHash = sha256(textOfMessages(messages))
  const inputHash = sha256(JSON.stringify({ model: config.visionModel, messages: hashableMessages(messages), schema, maxTokens }))
  return requestChatJson({
    config,
    model: config.visionModel,
    messages,
    schema,
    schemaName,
    maxTokens,
    fetchImpl,
    db,
    userId,
    assetId,
    promptHash,
    inputHash,
    unavailableMessage: 'Kimi 服务未配置密钥，云端视频点评暂停',
    reasoningEffort,
  })
}

/**
 * 通用多模型结构化 JSON 调用(支持 Moonshot Kimi / 阿里云百炼 Qwen Flash / Omni):
 * 供 AI 吉他咨询助教(qwen3.8-flash)与精灵卡牌对战决策(qwen3.7-flash-2026-07-15)统一复用。
 */
export async function callAiJson({
  model,
  messages,
  schema,
  schemaName = 'ai_json',
  maxTokens = 1500,
  timeoutMs,
  fetchImpl,
  db,
  userId,
  assetId,
  unavailableMessage = 'AI 服务暂未配置',
  reasoningEffort,
  env = process.env,
}) {
  assertAiNotPaused(db ?? null, env)
  const baseConfig = kimiConfig(env, db ?? null)
  const config = timeoutMs !== undefined ? { ...baseConfig, timeoutMs: Number(timeoutMs) } : baseConfig
  const targetModel = String(model || config.model)
  const safeMessages = Array.isArray(messages) ? messages : [{ role: 'user', content: String(messages ?? '') }]
  const promptHash = sha256(textOfMessages(safeMessages))
  const inputHash = sha256(JSON.stringify({
    model: targetModel,
    messages: hashableMessages(safeMessages),
    schema: schema ?? null,
    maxTokens,
  }))
  return requestChatJson({
    config,
    model: targetModel,
    messages: safeMessages,
    schema: schema ?? { type: 'object' },
    schemaName,
    maxTokens,
    fetchImpl,
    db,
    userId,
    assetId,
    promptHash,
    inputHash,
    unavailableMessage,
    reasoningEffort,
  })
}
