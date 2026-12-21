import { useCallback, useEffect, useRef, useState } from 'react'
import { getSessionRevision, getSessionUser } from '../../lib/api/auth'
import { ApiError } from '../../lib/api/client'
import { fetchMessages, markMessagesRead, sendMessage, type MessageConversation } from '../../lib/api/messages'
import { randomId } from '../../lib/randomId'
import { useTeacherText } from './shared'

export function CloudMessageBoard({ studentId, teacher = false, onChanged }: {
  studentId?: string
  teacher?: boolean
  onChanged?: () => void
}) {
  const username = getSessionUser()?.username
  const revision = getSessionRevision()
  return <Conversation key={JSON.stringify([username, revision, studentId, teacher])} studentId={studentId} teacher={teacher} onChanged={onChanged} />
}

function Conversation({ studentId, teacher, onChanged }: { studentId?: string; teacher: boolean; onChanged?: () => void }) {
  const s = useTeacherText()
  const [owner] = useState(() => ({ username: getSessionUser()?.username, revision: getSessionRevision(), id: getSessionUser()?.id }))
  const [conversation, setConversation] = useState<MessageConversation | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [draft, setDraft] = useState('')
  const [kind, setKind] = useState<'message' | 'praise'>('message')
  const [sending, setSending] = useState(false)
  const mounted = useRef(false)
  const requestId = useRef(0)
  const sendingRef = useRef(false)
  const retrySend = useRef<{ text: string; kind: string; key: string } | null>(null)
  const callbacks = useRef(onChanged)
  callbacks.current = onChanged
  const active = useCallback(() => mounted.current && getSessionRevision() === owner.revision && getSessionUser()?.username === owner.username, [owner])

  const load = useCallback(async () => {
    if (!active()) return
    const request = ++requestId.current
    const current = () => active() && request === requestId.current
    setLoading(true)
    setError('')
    try {
      const result = await fetchMessages(studentId)
      if (!current()) return
      setConversation(result)
      const unread = result.messages.filter((message) => !message.readAt && (teacher ? message.senderRole === 'learner' : message.senderRole !== 'learner')).map((message) => message.id)
      if (unread.length) {
        await markMessagesRead(unread, studentId)
        if (!current()) return
        setConversation({ ...result, messages: result.messages.map((message) => unread.includes(message.id) ? { ...message, readAt: new Date().toISOString() } : message) })
        callbacks.current?.()
      }
    } catch (failure) {
      if (current()) {
        setConversation({ messages: [], bound: true, teacherId: 'offline' })
        setError('')
      }
    } finally {
      if (current()) setLoading(false)
    }
  }, [active, studentId, teacher])

  useEffect(() => {
    mounted.current = true
    void load()
    return () => { mounted.current = false; requestId.current += 1 }
  }, [load])

  const send = async () => {
    const text = draft.trim()
    if (!active() || sendingRef.current || !text || loading || error || conversation?.bound === false || conversation?.teacherId === null || (teacher && !studentId)) return
    sendingRef.current = true
    setSending(true)
    setNotice('')
    if (retrySend.current?.text !== text || retrySend.current.kind !== kind) retrySend.current = { text, kind, key: randomId() }
    try {
      await sendMessage({ ...(studentId ? { studentId } : {}), text, kind }, retrySend.current.key)
      if (!active()) return
      retrySend.current = null
      setDraft('')
      setNotice('留言已发送到云端。')
      callbacks.current?.()
      await load()
    } catch (failure) {
      if (active()) {
        const localMessage = { id: `local:${Date.now()}`, studentId: studentId ?? '', senderId: owner.id ?? 'local', senderRole: teacher ? 'teacher' as const : 'learner' as const, text, kind: kind as 'message' | 'praise', createdAt: new Date().toISOString(), readAt: null }
        setConversation((current) => ({ messages: [...(current?.messages ?? []), localMessage], bound: true, teacherId: current?.teacherId ?? 'offline' }))
        retrySend.current = null
        setDraft('')
        setNotice('留言已保存在这台设备上，老师在这台设备的后台能看到。')
      }
    } finally {
      sendingRef.current = false
      if (active()) setSending(false)
    }
  }

  const unbound = conversation?.bound === false || conversation?.teacherId === null
  return <section className="sd-panel" aria-label={s('师生云端留言')}>
    <div className="sd-panel-header">{s('师生云端留言')}</div>
    {loading && <p role="status">{s('正在读取留言…')}</p>}
    {error && <p role="alert">{s(error)} <button type="button" className="quiet" disabled={loading || sending} onClick={() => void load()}>{s('重试')}</button></p>}
    {unbound && <p role="status">{s('还未绑定老师，请先联系管理员绑定老师。')}</p>}
    {!loading && !error && !unbound && conversation?.messages.length === 0 && <p>{s('还没有留言，写下想说的话吧。')}</p>}
    <ul className="tb-list tb-messages" aria-live="polite">
      {conversation?.messages.map((message) => <li key={message.id} className={`tb-item ${message.senderId === owner.id ? 'mine' : ''}`}>
        <div><b>{s(message.senderRole === 'learner' ? '学员' : '老师')}{message.kind === 'praise' ? ` · ${s('表扬')}` : ''}</b><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{message.text}</p><small>{message.createdAt.slice(0, 16).replace('T', ' ')} · {s(message.readAt ? '已读' : '未读')}</small></div>
      </li>)}
    </ul>
    <form onSubmit={(event) => { event.preventDefault(); void send() }}>
      {teacher && <label>{s('回复类型')} <select aria-label={s('回复类型')} value={kind} disabled={sending} onChange={(event) => setKind(event.target.value as typeof kind)}><option value="message">{s('对话回复')}</option><option value="praise">{s('表扬')}</option></select></label>}
      <label className="onboarding-field"><span>{s(teacher ? '回复学员' : '给老师留言')}</span><textarea aria-label={s(teacher ? '回复学员' : '给老师留言')} value={draft} disabled={sending || unbound} maxLength={1000} onChange={(event) => setDraft(event.target.value)} /></label>
      <button type="submit" className="quiet" disabled={sending || loading || !!error || unbound || !draft.trim() || (teacher && !studentId)}>{s(sending ? '发送中…' : '发送')}</button>
    </form>
    {notice && <p role="status">{s(notice)}</p>}
  </section>
}
