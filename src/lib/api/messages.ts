import { getSessionRevision, getSessionUser } from './auth'
import { apiFetch, ApiError } from './client'

export type CloudMessage = {
  id: string
  studentId: string
  senderId: string
  senderRole: 'learner' | 'teacher' | 'admin'
  text: string
  kind: 'message' | 'praise'
  createdAt: string
  readAt: string | null
}

export type MessageConversation = {
  messages: CloudMessage[]
  teacherId?: string | null
  bound?: boolean
  unreadCount?: number
}

async function request<T>(path: string, options: { method?: 'POST'; body?: unknown; idempotencyKey?: string } = {}): Promise<T> {
  const username = getSessionUser()?.username
  const revision = getSessionRevision()
  if (!username) throw new ApiError(401, '请先登录后再查看留言。')
  const result = await apiFetch<T>(path, { ...options, expectedUsername: username })
  if (getSessionRevision() !== revision || getSessionUser()?.username !== username) throw new ApiError(409, '账号已切换，请重新打开留言。')
  return result
}

export async function fetchMessages(studentId?: string): Promise<MessageConversation> {
  const query = studentId ? `?studentId=${encodeURIComponent(studentId)}` : ''
  const result = await request<MessageConversation>(`/messages${query}`)
  if (!result || !Array.isArray(result.messages) || result.messages.some((message) =>
    !message || typeof message.id !== 'string' || typeof message.studentId !== 'string' ||
    typeof message.senderId !== 'string' || typeof message.text !== 'string' || typeof message.createdAt !== 'string' ||
    !['learner', 'teacher', 'admin'].includes(message.senderRole) || !['message', 'praise'].includes(message.kind) ||
    (message.readAt !== null && typeof message.readAt !== 'string'))) throw new ApiError(502, '留言数据格式异常，请重试。')
  return result
}

export function sendMessage(input: { studentId?: string; text: string; kind: 'message' | 'praise' }, idempotencyKey?: string) {
  return request<{ message: CloudMessage }>('/messages', { method: 'POST', body: input, idempotencyKey })
}

export function markMessagesRead(messageIds: string[], studentId?: string) {
  return request<unknown>('/messages/read', { method: 'POST', body: { messageIds, ...(studentId ? { studentId } : {}) } })
}
