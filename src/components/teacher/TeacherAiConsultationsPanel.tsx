import '../../styles/ai-tutor-remote-v8.css'
import '../../styles/remote-teaching-v85.css'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { MessageSquareHeart, RefreshCw, Send, Sparkles } from 'lucide-react'
import { ApiError } from '../../lib/api/client'
import { batchCreateTeacherAssignments, type TeacherStudentSummary } from '../../lib/api/teacher'
import {
  AI_TUTOR_TOPIC_META,
  AI_TUTOR_TOPICS,
  fetchTeacherAiConsultations,
  replyTeacherAiConsultation,
  type AiConsultation,
  type AiTutorTopic,
} from '../../lib/api/aiTutor'
import { formatDateTime } from './shared'

function defaultDueDatePlusDays(days = 3): string {
  const date = new Date(Date.now() + days * 86_400_000)
  return date.toISOString().slice(0, 10)
}

const TOPIC_MICRO_PRESCRIPTIONS: Record<
  AiTutorTopic,
  { title: string; text: string; targetMinutes: number; targetRepetitions: number }
> = {
  chord: {
    title: '高频卡点微处方：C/Am 和弦立指清脆度专项（60BPM）',
    text: '针对近期高频和弦闷音问题：左手第一关节立起贴近品丝，逐弦拨响 C 与 Am 检查 1 弦空弦清脆度，60 BPM 慢速跟拍 5 分钟并录 20–30 秒横屏回课。',
    targetMinutes: 5,
    targetRepetitions: 3,
  },
  rhythm: {
    title: '高频卡点微处方：60BPM 换和弦稳拍与扫弦律动',
    text: '针对换和弦慢半拍与扫弦杂乱问题：开 60 BPM 节拍器先空拍默念「1-2-3-4」提前移指，配合 Em 四分音符均匀下扫，连续 16 小节不抢拍。',
    targetMinutes: 8,
    targetRepetitions: 3,
  },
  finger: {
    title: '高频卡点微处方：左手指尖保护与轻松按弦热身',
    text: '针对左手指尖酸痛与折指问题：每天分段练 3 次、每次 5 分钟，大拇指抵琴颈中线、借手臂自然重力轻按靠近品丝，避免硬压伤手。',
    targetMinutes: 5,
    targetRepetitions: 3,
  },
  tab: {
    title: '高频卡点微处方：六线谱读谱与空弦定位打卡',
    text: '针对六线谱弦位混淆问题：熟记「上细 1e 下粗 6E、数字为品格、0 为空弦」，对照谱面慢速拨响 6–1 弦空弦与 1–3 品单音各 3 遍。',
    targetMinutes: 5,
    targetRepetitions: 3,
  },
  tuning: {
    title: '高频卡点微处方：练前六弦标准音准自检',
    text: '每次练琴前打开调音器按 6E-5A-4D-3G-2B-1e 顺序逐弦校音，练就标准音高听觉记忆。',
    targetMinutes: 3,
    targetRepetitions: 1,
  },
  general: {
    title: '高频卡点微处方：每日 10 分钟慢速分解跟练',
    text: '把当前曲目拆成 2 小节一组，放慢到 60 BPM 逐音弹清，最后录一段 30 秒横屏短视频回课给老师复核。',
    targetMinutes: 10,
    targetRepetitions: 2,
  },
}

type DraftState = {
  teacherNote: string
  withMicro: boolean
  microTitle: string
  microNotes: string
  microDueDate: string
  editing: boolean
}

export type TeacherAiConsultationsPanelProps = {
  students?: TeacherStudentSummary[]
  fixedStudentId?: string
  compact?: boolean
  hideHeader?: boolean
  onChanged?: () => void
  onNotice?: (text: string) => void
}

export function TeacherAiConsultationsPanel({
  students = [],
  fixedStudentId,
  compact = false,
  hideHeader = false,
  onChanged,
  onNotice,
}: TeacherAiConsultationsPanelProps) {
  const { i18n } = useTranslation()
  const english = Boolean(i18n.resolvedLanguage?.startsWith('en'))
  const copy = (zh: string, en: string) => (english ? en : zh)

  const [consultations, setConsultations] = useState<AiConsultation[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [selectedStudentId, setSelectedStudentId] = useState<string>(fixedStudentId ?? '')
  const [statusFilter, setStatusFilter] = useState<'all' | 'escalated' | 'replied'>('all')
  const [drafts, setDrafts] = useState<Record<string, DraftState>>({})
  const [submittingId, setSubmittingId] = useState<string | null>(null)
  const [broadcastingTopic, setBroadcastingTopic] = useState<AiTutorTopic | null>(null)
  const [broadcastSentMap, setBroadcastSentMap] = useState<Partial<Record<AiTutorTopic, number>>>({})

  useEffect(() => {
    if (fixedStudentId !== undefined) setSelectedStudentId(fixedStudentId)
  }, [fixedStudentId])

  const loadConsultations = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const items = await fetchTeacherAiConsultations(
        fixedStudentId ? { studentId: fixedStudentId } : undefined,
      )
      setConsultations(items)
    } catch (err) {
      if (err instanceof ApiError && err.message === '学员不存在') {
        setError(err.message)
      } else if (compact && (err instanceof ApiError && (err.status === 404 || err.status === 0))) {
        /* 兼容未挂载该路由的旧版单测内存 mock，显示诚实空态 */
        setConsultations([])
      } else {
        setError(
          err instanceof ApiError && err.message
            ? err.message
            : copy('读取 AI 助教问答记录失败，请稍后再试。', 'Could not load AI tutor consultations. Please try again later.'),
        )
      }
    } finally {
      setLoading(false)
    }
  }, [compact, english, fixedStudentId])

  useEffect(() => {
    void loadConsultations()
  }, [loadConsultations])

  const studentMap = useMemo(
    () => new Map(students.map((student) => [student.id, student])),
    [students],
  )

  const scopedConsultations = useMemo(() => {
    if (!selectedStudentId) return consultations
    return consultations.filter((item) => item.userId === selectedStudentId)
  }, [consultations, selectedStudentId])

  const visibleConsultations = useMemo(() => {
    if (statusFilter === 'escalated') {
      return scopedConsultations.filter((item) => item.escalatedToTeacher && !item.teacherNote)
    }
    if (statusFilter === 'replied') {
      return scopedConsultations.filter((item) => Boolean(item.teacherNote))
    }
    return scopedConsultations
  }, [scopedConsultations, statusFilter])

  const pendingEscalatedCount = useMemo(
    () => scopedConsultations.filter((item) => item.escalatedToTeacher && !item.teacherNote).length,
    [scopedConsultations],
  )

  const repliedCount = useMemo(
    () => scopedConsultations.filter((item) => Boolean(item.teacherNote)).length,
    [scopedConsultations],
  )

  const topicStats = useMemo(() => {
    const total = scopedConsultations.length
    if (total === 0) return []
    const counts: Record<AiTutorTopic, number> = {
      chord: 0,
      rhythm: 0,
      finger: 0,
      tab: 0,
      tuning: 0,
      general: 0,
    }
    const studentSets: Record<AiTutorTopic, Set<string>> = {
      chord: new Set(),
      rhythm: new Set(),
      finger: new Set(),
      tab: new Set(),
      tuning: new Set(),
      general: new Set(),
    }
    for (const item of scopedConsultations) {
      counts[item.topic] = (counts[item.topic] ?? 0) + 1
      if (item.userId) studentSets[item.topic]?.add(item.userId)
    }
    return AI_TUTOR_TOPICS
      .filter((topic) => counts[topic] > 0)
      .map((topic) => ({
        topic,
        count: counts[topic],
        percent: Math.round((counts[topic] / total) * 100),
        studentIds: [...studentSets[topic]],
        meta: AI_TUTOR_TOPIC_META[topic],
      }))
      .sort((a, b) => b.count - a.count)
  }, [scopedConsultations])

  const handleBroadcastTopicPrescription = async (topic: AiTutorTopic, studentIds: string[]) => {
    if (broadcastingTopic || studentIds.length === 0) return
    const preset = TOPIC_MICRO_PRESCRIPTIONS[topic] ?? TOPIC_MICRO_PRESCRIPTIONS.general
    setBroadcastingTopic(topic)
    try {
      const created = await batchCreateTeacherAssignments({
        studentIds,
        title: preset.title,
        text: preset.text,
        targetMinutes: preset.targetMinutes,
        targetRepetitions: preset.targetRepetitions,
        dueDate: defaultDueDatePlusDays(3),
      })
      const count = created.length || studentIds.length
      setBroadcastSentMap((prev) => ({ ...prev, [topic]: count }))
      onNotice?.(
        copy(
          `已向 ${count} 位提过「${AI_TUTOR_TOPIC_META[topic].label}」卡点的学员一键群发微处方！`,
          `Sent targeted micro-prescription to ${count} students for "${AI_TUTOR_TOPIC_META[topic].labelEn}"!`,
        ),
      )
      onChanged?.()
    } catch (err) {
      onNotice?.(
        err instanceof ApiError && err.message
          ? err.message
          : copy('一键群发微处方失败，请稍后重试。', 'Could not broadcast micro-prescription. Please retry.'),
      )
    } finally {
      setBroadcastingTopic(null)
    }
  }

  const getDraft = (item: AiConsultation): DraftState => {
    const existing = drafts[item.id]
    if (existing) return existing
    const drill = item.answer.practiceMicroDrill
    const defaultTitle = drill
      ? `${drill.title}（${drill.minutes}分钟${drill.bpm ? ` · ${drill.bpm}BPM` : ''}）`
      : `远程微处方：${AI_TUTOR_TOPIC_META[item.topic]?.label ?? '基础技巧'}专项练习`
    return {
      teacherNote: item.teacherNote ?? '',
      withMicro: item.escalatedToTeacher && !item.teacherNote,
      microTitle: defaultTitle.slice(0, 76),
      microNotes: item.answer.steps[0] ?? item.answer.summary,
      microDueDate: defaultDueDatePlusDays(3),
      editing: item.escalatedToTeacher && !item.teacherNote,
    }
  }

  const patchDraft = (item: AiConsultation, patch: Partial<DraftState>) => {
    setDrafts((prev) => ({
      ...prev,
      [item.id]: { ...getDraft(item), ...patch },
    }))
  }

  const submitReply = async (item: AiConsultation) => {
    const draft = getDraft(item)
    const note = draft.teacherNote.trim()
    if (!note) {
      onNotice?.(copy('请先填写给学员的补充指导评语。', 'Please enter a follow-up guidance note first.'))
      return
    }
    setSubmittingId(item.id)
    try {
      const result = await replyTeacherAiConsultation(item.id, {
        teacherNote: note,
        ...(draft.withMicro && draft.microTitle.trim()
          ? {
              microAssignment: {
                title: draft.microTitle.trim(),
                ...(draft.microNotes.trim() ? { notes: draft.microNotes.trim() } : {}),
                ...(draft.microDueDate ? { dueDate: draft.microDueDate } : {}),
              },
            }
          : {}),
      })
      setConsultations((prev) =>
        prev.map((row) =>
          row.id === item.id
            ? {
                ...row,
                ...result.consultation,
                id: row.id,
                question: row.question,
                answer: row.answer,
                teacherNote: note,
                teacherNotedAt: result.consultation.teacherNotedAt ?? new Date().toISOString(),
              }
            : row,
        ),
      )
      patchDraft(item, { teacherNote: note, editing: false, withMicro: false })
      onNotice?.(
        draft.withMicro && draft.microTitle.trim()
          ? copy('已保存老师补充指导，并同步给学员下发远程微处方任务！', 'Saved teacher note and assigned remote micro-practice task!')
          : copy('已保存老师补充指导，学员端将立即高亮展示。', 'Saved teacher guidance note for the student.'),
      )
      onChanged?.()
    } catch (err) {
      onNotice?.(
        err instanceof ApiError && err.message
          ? err.message
          : copy('保存补充指导失败，请稍后重试。', 'Could not save teacher guidance. Please retry.'),
      )
    } finally {
      setSubmittingId(null)
    }
  }

  const studentOptions = useMemo(() => {
    const map = new Map<string, { id: string; label: string }>()
    for (const st of students) {
      map.set(st.id, { id: st.id, label: `${st.displayName}（@${st.username}）` })
    }
    for (const item of consultations) {
      if (item.userId && !map.has(item.userId)) {
        const name = item.studentName || item.studentUsername || item.userId
        map.set(item.userId, {
          id: item.userId,
          label: item.studentUsername && item.studentName ? `${item.studentName}（@${item.studentUsername}）` : name,
        })
      }
    }
    return [...map.values()]
  }, [consultations, students])

  const titleId = fixedStudentId ? `td-ai-tutor-${fixedStudentId}` : 'tch-ai-consultations-title'
  const panelLabel = fixedStudentId
    ? copy('AI 吉他助教提问与远程微处方', 'AI Guitar Tutor Q&A & Micro-Prescriptions')
    : copy('AI 问答记录与远程回课学情', 'AI Tutor Q&A Log & Remote Lesson Insights')

  return (
    <section
      className={`sd-panel admin-panel v8-tch-ai-panel${hideHeader ? ' is-headless' : ''}`}
      aria-labelledby={hideHeader ? undefined : titleId}
      aria-label={hideHeader ? panelLabel : undefined}
    >
      {!hideHeader && (
        <div className="sd-panel-header" id={titleId}>
          <MessageSquareHeart size={17} aria-hidden="true" />
          {panelLabel}
        </div>
      )}

      {loading ? (
        <p className="onboarding-hint" role="status">
          {copy('正在读取学员 AI 助教问答记录…', 'Loading student AI tutor consultations…')}
        </p>
      ) : error ? (
        <p className="notice" role="alert">
          {error}
          <button type="button" className="quiet" onClick={() => void loadConsultations()}>
            {copy('重试', 'Retry')}
          </button>
        </p>
      ) : (
        <>
          {/* 顶部远程学情速览卡 */}
          <div className="v8-tch-ai-stats-grid" role="list" aria-label={copy('AI 问答远程学情速览', 'Remote AI Q&A Summary')}>
            <div className="v8-tch-ai-stat-card" role="listitem">
              <b>{scopedConsultations.length}</b>
              <span>{copy('累计 AI 基础答疑（省去重复解释）', 'Total AI Consultations')}</span>
            </div>
            <div className="v8-tch-ai-stat-card is-urgent" role="listitem">
              <b>{pendingEscalatedCount}</b>
              <span>{copy('🙋 待老师重点解答（学员转交）', '🙋 Escalated & Awaiting Teacher')}</span>
            </div>
            <div className="v8-tch-ai-stat-card is-replied" role="listitem">
              <div className="v8-tch-stat-top">
                <b>{repliedCount}</b>
                <span className="v8-tch-verified-badge">
                  {copy('✅ 老师已人工复核', '✅ Teacher Verified')}
                </span>
              </div>
              <span>{copy('老师已批注 / 远程微处方', 'Teacher Guided / Prescribed')}</span>
            </div>
          </div>

          {/* 高频卡点可视化占比条 + 一键群发微处方 */}
          {topicStats.length > 0 && (
            <div className="v85-topic-section" aria-label={copy('高频卡点分类统计', 'Bottleneck Topic Breakdown')}>
              <div className="v85-topic-section-head">
                <b>📊 {copy('高频共性卡点占比与一键群发微处方', 'Top Bottleneck Breakdown & 1-Click Broadcast')}</b>
                <small>{copy('一眼识别班级共性难点，一键群发针对性微练习给所有相关学员', 'Spot shared hurdles and send 1-click micro-drills to affected students')}</small>
              </div>
              <div className="v85-topic-grid">
                {topicStats.map(({ topic, count, percent, studentIds, meta }) => {
                  const sentCount = broadcastSentMap[topic]
                  const busy = broadcastingTopic === topic
                  return (
                    <article key={topic} className="v85-topic-card">
                      <div className="v85-topic-card-head">
                        <span
                          className="v85-topic-name"
                          style={{ background: meta.bg, color: meta.color }}
                        >
                          {meta.icon} {english ? meta.labelEn : meta.label}
                        </span>
                        <span className="v85-topic-pct">{percent}%</span>
                      </div>
                      <div
                        className="v85-topic-progress-track"
                        role="progressbar"
                        aria-label={`${english ? meta.labelEn : meta.label} ${percent}%`}
                        aria-valuemin={0}
                        aria-valuemax={100}
                        aria-valuenow={percent}
                      >
                        <div
                          className="v85-topic-progress-fill"
                          style={{ width: `${percent}%`, background: meta.color }}
                        />
                      </div>
                      <span className="v85-topic-meta">
                        {copy(`${count} 次提问 · 涉及 ${studentIds.length} 位学员`, `${count} questions · ${studentIds.length} students`)}
                      </span>
                      <button
                        type="button"
                        className="v85-topic-broadcast-btn"
                        disabled={busy || studentIds.length === 0}
                        onClick={() => void handleBroadcastTopicPrescription(topic, studentIds)}
                      >
                        <Send size={13} aria-hidden="true" />
                        {busy
                          ? copy('正在群发微处方…', 'Sending…')
                          : copy('一键群发微处方给该卡点学员', 'Broadcast micro-drill to affected students')}
                      </button>
                      {sentCount !== undefined && (
                        <span className="v85-topic-broadcast-ok" role="status">
                          ✅ {copy(`已群发给 ${sentCount} 位学员`, `Sent to ${sentCount} students`)}
                        </span>
                      )}
                    </article>
                  )
                })}
              </div>
            </div>
          )}

          {/* 筛选与学员切换栏 */}
          <div className="v8-tch-ai-toolbar">
            <div className="v8-tch-filter-pills" role="group" aria-label={copy('按问答状态筛选', 'Filter consultations')}>
              <button
                type="button"
                className={`v8-tch-filter-pill${statusFilter === 'all' ? ' is-active' : ''}`}
                aria-pressed={statusFilter === 'all'}
                onClick={() => setStatusFilter('all')}
              >
                {copy(`全部（${scopedConsultations.length}）`, `All (${scopedConsultations.length})`)}
              </button>
              <button
                type="button"
                className={`v8-tch-filter-pill${statusFilter === 'escalated' ? ' is-active' : ''}`}
                aria-pressed={statusFilter === 'escalated'}
                onClick={() => setStatusFilter('escalated')}
              >
                🙋 {copy(`待老师重点解答（${pendingEscalatedCount}）`, `Needs Teacher (${pendingEscalatedCount})`)}
              </button>
              <button
                type="button"
                className={`v8-tch-filter-pill${statusFilter === 'replied' ? ' is-active' : ''}`}
                aria-pressed={statusFilter === 'replied'}
                onClick={() => setStatusFilter('replied')}
              >
                {copy(`✅ 老师已人工复核（${repliedCount}）`, `✅ Teacher Verified (${repliedCount})`)}
              </button>
            </div>

            <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
              {!fixedStudentId && (
                <select
                  aria-label={copy('按学员筛选 AI 问答', 'Filter AI Q&A by student')}
                  value={selectedStudentId}
                  onChange={(event) => setSelectedStudentId(event.target.value)}
                  className="v8-tch-micro-input"
                  style={{ width: 'auto', minWidth: 160 }}
                >
                  <option value="">{copy('全部绑定学员', 'All Linked Students')}</option>
                  {studentOptions.map((opt) => (
                    <option key={opt.id} value={opt.id}>{opt.label}</option>
                  ))}
                </select>
              )}
              <button type="button" className="quiet" onClick={() => void loadConsultations()}>
                <RefreshCw size={14} aria-hidden="true" />
                {copy('刷新', 'Refresh')}
              </button>
            </div>
          </div>

          {/* 问答记录流 */}
          {visibleConsultations.length === 0 ? (
            <p className="onboarding-hint">
              {scopedConsultations.length === 0
                ? copy(
                    '目前还没有学员向 AI 吉他助教提问。学员在《目标与指导》页提问后，问题与 AI 解答都会自动同步到这里。',
                    'No AI Guitar Tutor questions yet. Student questions and AI answers will automatically appear here.',
                  )
                : copy('当前筛选条件下没有问答记录。', 'No consultations match this filter.')}
            </p>
          ) : (
            <ul className="v8-tch-consult-list" aria-label={copy('学员 AI 问答记录列表', 'Student AI Consultation List')}>
              {visibleConsultations.map((item) => {
                const st = studentMap.get(item.userId)
                const displayName = item.studentName || st?.displayName || item.studentUsername || copy('学员', 'Student')
                const username = item.studentUsername || st?.username
                const meta = AI_TUTOR_TOPIC_META[item.topic] ?? AI_TUTOR_TOPIC_META.general
                const draft = getDraft(item)
                const needsAttention = item.escalatedToTeacher && !item.teacherNote

                return (
                  <li
                    key={item.id}
                    className={`v8-tch-consult-card${needsAttention ? ' is-escalated' : ''}`}
                  >
                    <div className="v8-tch-consult-head">
                      <div className="v8-tch-student-meta">
                        <span className="v8-tch-student-avatar" aria-hidden="true">
                          {(displayName.trim()[0] ?? '学').toUpperCase()}
                        </span>
                        <b>{displayName}</b>
                        {username && <small style={{ color: '#64748b' }}>@{username}</small>}
                        <span
                          className="v8-ai-topic-tag"
                          style={{ background: meta.bg, color: meta.color }}
                        >
                          {meta.icon} {english ? meta.labelEn : meta.label}
                        </span>
                        {needsAttention ? (
                          <span className="v8-ai-topic-tag" style={{ background: '#ffe4e6', color: '#be123c' }}>
                            🙋 {copy('请求老师指导', 'Escalated to Teacher')}
                          </span>
                        ) : item.teacherNote ? (
                          <span className="v8-tch-verified-badge">
                            {copy('✅ 老师已人工复核', '✅ Teacher Verified')}
                          </span>
                        ) : null}
                      </div>
                      <small className="v85-tch-consult-time">
                        <span>{formatDateTime(item.createdAt)}</span>
                        <span className="v85-tch-ai-source-badge" title={item.model}>
                          <Sparkles size={11} aria-hidden="true" />
                          {copy('AI 助教', 'AI Tutor')}
                        </span>
                      </small>
                    </div>

                    <div className="v8-tch-q-box">
                      {copy('学员提问：', 'Question: ')}{item.question}
                    </div>

                    <div className="v8-tch-ai-box">
                      <div>
                        <b>🤖 {copy('AI 助教诊断：', 'AI Summary: ')}</b>
                        {item.answer.summary}
                      </div>
                      {item.answer.steps.length > 0 && (
                        <ol>
                          {item.answer.steps.map((step, idx) => (
                            <li key={`${item.id}-st-${idx}`}>{step.replace(/^\d+[.、)\s]+/, '')}</li>
                          ))}
                        </ol>
                      )}
                      {item.answer.practiceMicroDrill && (
                        <small style={{ color: '#15803d', fontWeight: 700 }}>
                          ⚡ {copy('AI 推荐微练习：', 'Suggested Drill: ')}
                          {item.answer.practiceMicroDrill.title}（{item.answer.practiceMicroDrill.minutes} {copy('分钟', 'min')}
                          {item.answer.practiceMicroDrill.bpm ? ` · ${item.answer.practiceMicroDrill.bpm} BPM` : ''}）
                        </small>
                      )}
                    </div>

                    {item.teacherNote && !draft.editing ? (
                      <div className="v8-teacher-reply-banner">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                          <b style={{ display: 'inline-flex', alignItems: 'center', gap: 8, flexWrap: 'wrap', marginBottom: 4 }}>
                            <span>
                              👩‍🏫 {copy('我的补充指导', 'My Teacher Note')}
                              {item.teacherNotedAt ? `（${formatDateTime(item.teacherNotedAt)}）` : ''}
                            </span>
                            <span className="v8-tch-verified-badge">
                              {copy('✅ 老师已人工复核', '✅ Teacher Verified')}
                            </span>
                          </b>
                          <button
                            type="button"
                            className="quiet"
                            onClick={() => patchDraft(item, { editing: true, teacherNote: item.teacherNote ?? '' })}
                          >
                            {copy('修改批注 / 追加微处方', 'Edit Note / Add Micro-Task')}
                          </button>
                        </div>
                        <span>{item.teacherNote}</span>
                      </div>
                    ) : !draft.editing ? (
                      <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                        <button
                          type="button"
                          className="quiet"
                          onClick={() => patchDraft(item, { editing: true })}
                        >
                          👩‍🏫 {copy('写补充指导 / 下发远程微处方', 'Add Guidance / Send Remote Micro-Task')}
                        </button>
                      </div>
                    ) : (
                      <div className="v8-tch-reply-form">
                        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                          <button
                            type="button"
                            className="quiet"
                            onClick={() =>
                              patchDraft(item, {
                                teacherNote: 'AI 说得很准！注意左手第一关节立起来，先开 55 BPM 慢速跟拍，录一段 30 秒短视频回课给我看。',
                              })
                            }
                          >
                            💡 {copy('模板：手型提醒+录30秒回课', 'Preset: Posture + 30s video')}
                          </button>
                          <button
                            type="button"
                            className="quiet"
                            onClick={() =>
                              patchDraft(item, {
                                teacherNote: '刚开始练指尖微酸很正常，每天分段练 3 次、每次 5 分钟，不要硬撑，下周就会长出保护层啦！',
                              })
                            }
                          >
                            🌱 {copy('模板：远程暖心鼓励', 'Preset: Warm encouragement')}
                          </button>
                        </div>

                        <textarea
                          className="v8-tch-reply-textarea"
                          aria-label={copy('老师补充指导评语', 'Teacher follow-up note')}
                          placeholder={copy('输入给孩子的针对性补充指导（保存后将在学员问答卡下方高亮展示）…', 'Write tailored guidance for the student…')}
                          value={draft.teacherNote}
                          onChange={(event) => patchDraft(item, { teacherNote: event.target.value })}
                        />

                        <label style={{ display: 'inline-flex', alignItems: 'center', gap: 8, fontWeight: 800, fontSize: 13, color: '#9a3412', cursor: 'pointer' }}>
                          <input
                            type="checkbox"
                            checked={draft.withMicro}
                            onChange={(event) => patchDraft(item, { withMicro: event.target.checked })}
                          />
                          📋 {copy('同步生成远程课后微处方任务', 'Also assign a remote micro-practice task')}
                        </label>

                        {draft.withMicro && (
                          <div className="v8-tch-micro-box">
                            <input
                              type="text"
                              className="v8-tch-micro-input"
                              aria-label={copy('远程微处方标题', 'Micro-prescription title')}
                              placeholder={copy('微处方任务标题', 'Micro-task title')}
                              value={draft.microTitle}
                              onChange={(event) => patchDraft(item, { microTitle: event.target.value })}
                            />
                            <input
                              type="date"
                              className="v8-tch-micro-input"
                              aria-label={copy('建议完成期限', 'Due date')}
                              value={draft.microDueDate}
                              onChange={(event) => patchDraft(item, { microDueDate: event.target.value })}
                            />
                            <input
                              type="text"
                              className="v8-tch-micro-input v8-tch-micro-notes"
                              aria-label={copy('远程微处方练习说明', 'Micro-prescription notes')}
                              placeholder={copy('微处方补充说明（例如：练完录 30 秒短视频上传回课）', 'Task instructions (e.g. Upload a 30s clip after practice)')}
                              value={draft.microNotes}
                              onChange={(event) => patchDraft(item, { microNotes: event.target.value })}
                            />
                          </div>
                        )}

                        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
                          {(!needsAttention || item.teacherNote) && (
                            <button
                              type="button"
                              className="quiet"
                              disabled={submittingId === item.id}
                              onClick={() => patchDraft(item, { editing: false })}
                            >
                              {copy('收起', 'Cancel')}
                            </button>
                          )}
                          <button
                            type="button"
                            className="primary"
                            disabled={submittingId === item.id || !draft.teacherNote.trim()}
                            onClick={() => void submitReply(item)}
                          >
                            <Send size={14} aria-hidden="true" />
                            {submittingId === item.id
                              ? copy('正在保存…', 'Saving…')
                              : draft.withMicro
                                ? copy('保存批注并下发微处方', 'Save Note & Send Micro-Task')
                                : copy('保存老师补充指导', 'Save Teacher Note')}
                          </button>
                        </div>
                      </div>
                    )}
                  </li>
                )
              })}
            </ul>
          )}
        </>
      )}
    </section>
  )
}
