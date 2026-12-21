import { randomId } from '../randomId'
/**
 * 服务端 API 客户端(规格 14 章)。
 * - 同源请求,Cookie 会话自动携带(credentials: 'same-origin');
 * - 非 GET 请求自动补 Idempotency-Key(crypto.randomUUID),调用方也可固定同一个键做安全重试;
 * - ApiError 区分 HTTP 错误(带 status)与断网(网络层异常,status=0)。
 */

export const API_BASE = '/api/v1'

export class ApiError extends Error {
  readonly status: number
  /** 服务端错误响应体(若有);409/422 等需要 details(如版本号、字段错误)的调用方使用。 */
  readonly payload: unknown

  constructor(status: number, message: string, payload?: unknown) {
    super(message)
    this.name = 'ApiError'
    this.status = status
    this.payload = payload
  }
}

/** 断网/服务不可达(fetch 在响应都没拿到时抛 TypeError)。 */
export function isOfflineError(error: unknown): boolean {
  return error instanceof TypeError || (error instanceof ApiError && error.status === 0)
}

export type ApiFetchOptions = {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE'
  body?: unknown
  /** 显式指定幂等键(如离线队列里已生成的键);缺省时 mutation 自动生成。 */
  idempotencyKey?: string
  fetchImpl?: typeof fetch
  /** Bind a delayed request to the account that created it, despite shared cookies. */
  expectedUsername?: string
}

export async function apiFetch<T = unknown>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const method = options.method ?? 'GET'
  const headers: Record<string, string> = {}
  if (options.expectedUsername) headers['x-tingxian-expected-user'] = options.expectedUsername
  if (options.body !== undefined) headers['content-type'] = 'application/json'
  if (method !== 'GET') headers['idempotency-key'] = options.idempotencyKey ?? randomId()
  let response: Response
  try {
    response = await (options.fetchImpl ?? fetch)(`${API_BASE}${path}`, {
      method,
      credentials: 'same-origin',
      headers,
      body: options.body === undefined ? undefined : JSON.stringify(options.body),
    })
  } catch (error) {
    throw new ApiError(0, error instanceof Error ? error.message : '网络连接失败')
  }
  const text = await response.text()
  let payload: unknown = {}
  if (text) {
    try { payload = JSON.parse(text) } catch { payload = {} }
  }
  if (!response.ok) {
    const message = typeof (payload as { error?: unknown }).error === 'string'
      ? (payload as { error: string }).error
      : `请求失败(${response.status})`
    throw new ApiError(response.status, message, payload)
  }
  return payload as T
}
