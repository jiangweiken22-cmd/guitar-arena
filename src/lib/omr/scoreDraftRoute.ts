import { parseScoreDraftResult, type ScoreDraftResult } from './scoreDraft'

export type ScoreDraftService = {
  generate(input: unknown): Promise<ScoreDraftResult>
}

export type ScoreDraftHandlerOptions = {
  allowedOrigins?: readonly string[]
}

/**
 * Framework-neutral POST handler. A real server should inject a service that
 * owns the OpenAI key; the browser only receives this bounded result shape.
 */
export function createScoreDraftHandler(
  service: ScoreDraftService,
  options: ScoreDraftHandlerOptions = {},
): (request: Request) => Promise<Response> {
  const allowedOrigins = new Set(options.allowedOrigins ?? [])

  return async (request: Request): Promise<Response> => {
    const origin = request.headers.get('origin') ?? ''
    const cors: Record<string, string> = origin && allowedOrigins.has(origin) ? {
      'access-control-allow-origin': origin,
      'access-control-allow-credentials': 'true',
      vary: 'Origin',
    } : {}

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          ...cors,
          'access-control-allow-methods': 'POST, OPTIONS',
          'access-control-allow-headers': 'content-type',
          'cache-control': 'no-store',
        },
      })
    }

    if (request.method !== 'POST') {
      return jsonResponse({ status: 'method-not-allowed' }, 405, {
        ...cors,
        allow: 'POST, OPTIONS',
      })
    }

    let input: unknown
    try {
      input = await request.json()
    } catch {
      return jsonResponse({ status: 'invalid-request', errors: ['请求格式无效'] }, 400, cors)
    }

    try {
      // The injected service performs the authoritative validation before it
      // can reach a provider, keeping this route usable with test doubles.
      const rawResult: unknown = await service.generate(input)
      const result = parseScoreDraftResult(rawResult) ?? { status: 'unavailable', reason: 'invalid-provider-response' as const, retryable: false }
      return jsonResponse(result, result.status === 'ready' ? 200 : result.status === 'invalid-request' ? 400 : 503, cors)
    } catch {
      return jsonResponse({ status: 'unavailable', reason: 'provider-unavailable', retryable: true }, 503, cors)
    }
  }
}

function jsonResponse(value: unknown, status: number, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(value), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...headers,
    },
  })
}
