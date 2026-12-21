type MessageValues = Record<string, string | number | { key: string; values?: MessageValues }>
export type AdminMessage = string | { key: string; values?: MessageValues }

// Keep raw API text literal; only explicitly tagged UI messages are translated.
export function adminMessage(key: string, values?: MessageValues): { key: string; values?: MessageValues } { return { key, values } }
export function adminErrorMessage(cause: unknown): AdminMessage {
  return cause instanceof Error ? cause.message : adminMessage('操作失败，请稍后再试。')
}
export function renderAdminMessage(value: AdminMessage, text: (key: string, values?: Record<string, string | number>) => string): string {
  if (typeof value === 'string') return value
  const values = Object.fromEntries(Object.entries(value.values ?? {}).map(([key, part]) => [key, typeof part === 'object' ? renderAdminMessage(part, text) : part]))
  return text(value.key, values)
}
