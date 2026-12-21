/**
 * 非安全上下文兼容的随机 ID(规格 14 幂等键/会话 ID 等)。
 * crypto.randomUUID 只在安全上下文(HTTPS/localhost)可用;
 * 过渡期 http://IP 生产环境是普通上下文,直接调用会抛 TypeError——
 * 且 TypeError 会被 isOfflineError 误判成「断网」(2026-09-14 生产事故)。
 * getRandomValues 在普通上下文也可用;最后的 Math.random 兜底只用于极老环境。
 */
export function randomId(): string {
  const c = globalThis.crypto
  if (c?.randomUUID) return c.randomUUID()
  if (c?.getRandomValues) {
    const bytes = c.getRandomValues(new Uint8Array(12))
    return `ik-${Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')}`
  }
  return `ik-${Date.now().toString(36)}-${Math.random().toString(16).slice(2)}${Math.random().toString(16).slice(2)}`
}
