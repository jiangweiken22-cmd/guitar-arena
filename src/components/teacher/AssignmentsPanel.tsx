/**
 * P9 任务管理(契约:POST /teacher/assignments|batch、PATCH /teacher/assignments/:id、
 * POST /teacher/assignments/:id/duplicate、GET /teacher/assignment-options):
 * - 结构化新建(对齐「教师任务管理」原型):单人/批量 tab + 任务标题 + 曲目下拉
 *   (单人时为该学员曲谱 + 公共曲谱库;批量时仅曲谱库)+ 技巧下拉(62 项技巧树目录)
 *   + 自由文本保留为「任务说明」补充字段;标题与说明至少填一个(说明为空时以标题为任务内容)。
 * - 勾选 1 人且单人模式走单个新建,其余走批量分配(服务端 1-50 上限)。
 * - 管理:选学员 → 该学员任务列表(来自学员详情),支持编辑、撤回、恢复、复制;
 *   已完成任务服务端 409,前端直接禁用修改类操作。
 * 完成证据(evidenceSessionCount)随列表展示,明示「完成 ≠ 演奏正确」。
 * 视觉(对齐「教师任务管理」原型):桌面端左「发布任务」表单 + 右「按学员管理」双列;
 * 移动端顶部「新建任务/管理任务」分栏,表单拆为 1 选学员 → 2 任务内容 → 3 目标与期限 三步;
 * 发布成功走页面内提示(Toast),网络失败不清空已填内容。
 */

import '../../styles/remote-teaching-v85.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Check, Copy, Pencil, Target, Undo2 } from 'lucide-react'
import {
  batchCreateTeacherAssignments,
  createTeacherAssignment,
  duplicateTeacherAssignment,
  fetchTeacherAssignmentOptions,
  fetchTeacherStudentDetail,
  patchTeacherAssignment,
  type AssignmentScoreOption,
  type AssignmentTechniqueOption,
  type AssignmentStatus,
  type PracticeAssignmentView,
  type TeacherStudentDetail,
  type TeacherStudentSummary,
} from '../../lib/api/teacher'
import { ApiError } from '../../lib/api/client'
import { getSessionRevision, getSessionUser } from '../../lib/api/auth'
import { currentSessionUsername } from '../../domain/accounts'
import { clearSubmittedAssignmentDraft, emptyAssignmentDraft, EMPTY_ASSIGNMENT_FORM, readAssignmentDraft, writeAssignmentDraft, type AssignmentDraft, type AssignmentForm as FormState, type AssignMode } from './assignmentDraft'
import { ASSIGNMENT_STATUS_LABEL, assignmentTargetLine, formatDate, useTeacherText, teacherNotice, type TeacherNoticeHandler } from './shared'

const EMPTY_FORM = EMPTY_ASSIGNMENT_FORM

type RemoteMicroTemplate = {
  id: string
  title: string
  summary: string
  text: string
  targetMinutes: string
  targetRepetitions: string
  techniqueHint: string
}

const REMOTE_MICRO_TEMPLATES: readonly RemoteMicroTemplate[] = [
  {
    id: 'c-am-60bpm',
    title: 'C→Am 60BPM 慢速换和弦',
    summary: '保留食指与中指不动，稳拍慢速转换',
    text: '保留食指 2 弦 1 品与中指 4 弦 2 品不动，仅挪动无名指，跟 60 BPM 节拍器每拍换 1 次，连续稳换 16 小节。',
    targetMinutes: '10',
    targetRepetitions: '5',
    techniqueHint: 'chord-change',
  },
  {
    id: 'right-hand-53231323',
    title: '右手 53231323 稳拍拨弦',
    summary: '拇指 5/4 弦 + 三指分工 3/2/1 弦',
    text: '大拇指负责 5/4 弦，食/中/无名指固定 3/2/1 弦，64 BPM 均匀弹奏 53231323 分解节奏，注意手腕放松不勾弦。',
    targetMinutes: '10',
    targetRepetitions: '4',
    techniqueHint: 'string-change',
  },
  {
    id: 'remote-30s-video',
    title: '30秒远程横屏回课打卡',
    summary: '横屏正光双手入镜，20-30秒快速上传',
    text: '手机横屏、正面光线充足、左右手完整入镜，录一段 20–30 秒重点片段上传视频点评，方便老师时间轴打点指导。',
    targetMinutes: '5',
    targetRepetitions: '1',
    techniqueHint: '',
  },
  {
    id: 'strum-accent-mute',
    title: '扫弦轻重拍与制音',
    summary: 'Em 和弦强弱拍对比与掌侧干净制音',
    text: 'Em 和弦 66 BPM 练「下-下上-上下上」律动，强拍饱满、弱拍轻扫 1–3 弦，句尾用右手掌侧轻触琴弦干净制音。',
    targetMinutes: '10',
    targetRepetitions: '4',
    techniqueHint: 'down-strum',
  },
] as const

type AssignmentsPanelProps = {
  students: TeacherStudentSummary[]
  manageStudentId: string | null
  onSelectManageStudent: (studentId: string | null) => void
  onChanged: () => void
  onNotice: TeacherNoticeHandler
  navigation?: { studentId: string; mode: 'create' | 'manage'; requestId: number }
  onBackToStudent?: () => void
}

type ManageState = {
  studentId: string | null
  status: 'idle' | 'loading' | 'ready' | 'error'
  detail: TeacherStudentDetail | null
  error?: { message: string; raw: boolean }
}

function assignmentOwner() { return getSessionUser()?.username ?? currentSessionUsername() }

/** 表单 → 接口字段;标题/说明至少填一个(说明空时以标题为任务内容);空串 = 清除(null)。 */
function fieldsFromForm(form: FormState): { fields: { text: string; title: string | null; techniqueId: string | null; targetMinutes: number | null; targetRepetitions: number | null; dueDate: string | null; scoreId?: string | null }; error?: string } {
  const title = form.title.trim()
  const note = form.text.trim()
  if (!title && !note) return { fields: { text: '', title: null, techniqueId: null, targetMinutes: null, targetRepetitions: null, dueDate: null }, error: '先填写任务标题或任务说明。' }
  if (title.length > 80) return { fields: { text: '', title: null, techniqueId: null, targetMinutes: null, targetRepetitions: null, dueDate: null }, error: '任务标题应为 1-80 字' }
  const text = note || title
  const parseTarget = (raw: string, label: string): { value: number | null; error?: string } => {
    if (!raw.trim()) return { value: null }
    const number = Number(raw)
    if (!Number.isInteger(number) || number < 1 || number > 100_000) return { value: null, error: `${label}应为 1-100000 的正整数` }
    return { value: number }
  }
  const minutes = parseTarget(form.targetMinutes, '目标分钟数')
  if (minutes.error) return { fields: { text, title: null, techniqueId: null, targetMinutes: null, targetRepetitions: null, dueDate: null }, error: minutes.error }
  const repetitions = parseTarget(form.targetRepetitions, '目标次数')
  if (repetitions.error) return { fields: { text, title: null, techniqueId: null, targetMinutes: null, targetRepetitions: null, dueDate: null }, error: repetitions.error }
  return {
    fields: {
      text,
      title: title || null,
      techniqueId: form.techniqueId || null,
      targetMinutes: minutes.value,
      targetRepetitions: repetitions.value,
      dueDate: form.dueDate || null,
      scoreId: form.scoreId || null,
    },
  }
}

/** 技巧下拉的展示名:62 项目录(技巧树)优先;评级九项技巧名兜底兼容。 */
function techniqueOptionName(options: AssignmentTechniqueOption[], id: string): string {
  return options.find((node) => node.id === id)?.name ?? id
}

export function AssignmentsPanel(props: AssignmentsPanelProps) {
  const owner = assignmentOwner()
  const revision = getSessionRevision()
  return <AssignmentWorkspace key={`${owner ?? ''}:${revision}`} {...props} owner={owner} revision={revision} />
}

function AssignmentWorkspace({ students, manageStudentId, onSelectManageStudent, onChanged, onNotice, navigation, onBackToStudent, owner, revision }: AssignmentsPanelProps & { owner: string | null; revision: number }) {
  const s = useTeacherText()
  const { i18n } = useTranslation()
  const english = Boolean(i18n.resolvedLanguage?.startsWith('en'))
  const [appliedTemplateId, setAppliedTemplateId] = useState<string | null>(null)
  const mounted = useRef(true)
  const sessionUsername = useRef(currentSessionUsername())
  const identityMatches = () => getSessionRevision() === revision && assignmentOwner() === owner && currentSessionUsername() === sessionUsername.current
  const stillCurrent = () => mounted.current && identityMatches()
  const studentIds = students.map((student) => student.id)
  const [draft, setDraft] = useState(() => readAssignmentDraft(owner, studentIds))
  const draftRef = useRef(draft)
  const { form, assignMode } = draft
  const checkedIds = draft.checkedIds.filter((id) => studentIds.includes(id))
  const [submitting, setSubmitting] = useState(false)
  const submittingRef = useRef(false)
  const [mobileTab, setMobileTab] = useState<'create' | 'manage'>('create')
  const [techniqueOptions, setTechniqueOptions] = useState<AssignmentTechniqueOption[]>([])
  const [libraryScores, setLibraryScores] = useState<AssignmentScoreOption[]>([])
  const [optionsStatus, setOptionsStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [optionsError, setOptionsError] = useState('')
  const optionsSequence = useRef(0)
  const scoreSequence = useRef(0)
  const [studentScores, setStudentScores] = useState<{ studentId: string | null; status: 'idle' | 'loading' | 'ready' | 'error'; scores: AssignmentScoreOption[] }>({ studentId: null, status: 'idle', scores: [] })
  const singleCheckedId = assignMode === 'single' && checkedIds.length === 1 ? checkedIds[0] : null
  const singleCheckedRef = useRef(singleCheckedId)
  singleCheckedRef.current = singleCheckedId
  const scoreOptions = singleCheckedId && studentScores.studentId === singleCheckedId && studentScores.status === 'ready' ? studentScores.scores : []
  const scoreError = singleCheckedId && studentScores.studentId === singleCheckedId && studentScores.status === 'error'
  const isAvailableScore = (id: string) => libraryScores.some((score) => score.id === id) || scoreOptions.some((score) => score.id === id)

  const updateDraft = (change: (current: AssignmentDraft) => AssignmentDraft) => {
    if (!stillCurrent()) return
    const changed = change(draftRef.current)
    const publicScoreId = libraryScores.some((score) => score.id === changed.form.scoreId)
      || (optionsStatus === 'loading' && changed.form.scoreId === changed.publicScoreId) ? changed.form.scoreId : undefined
    const next = { ...changed, publicScoreId, version: crypto.randomUUID() }
    draftRef.current = next
    writeAssignmentDraft(owner, next)
    setDraft(next)
  }
  const setForm = (change: (current: FormState) => FormState) => updateDraft((current) => ({ ...current, form: change(current.form) }))
  const setRecipients = (ids: string[], mode: AssignMode) => {
    updateDraft((current) => {
      const checkedIds = mode === 'single' ? ids.slice(0, 1) : ids
      const previousSingle = current.assignMode === 'single' ? current.checkedIds[0] : null
      const nextSingle = mode === 'single' ? checkedIds[0] : null
      const keepScore = (current.assignMode === mode && previousSingle === nextSingle) || libraryScores.some((score) => score.id === current.form.scoreId)
        || (optionsStatus === 'loading' && current.publicScoreId === current.form.scoreId)
      return { ...current, checkedIds, assignMode: mode, form: keepScore ? current.form : { ...current.form, scoreId: '' } }
    })
  }
  const toggleStudent = (id: string) => {
    if (!studentIds.includes(id)) return
    const ids = checkedIds.includes(id) ? checkedIds.filter((item) => item !== id) : assignMode === 'single' ? [id] : [...checkedIds, id]
    setRecipients(ids, assignMode)
  }
  const allStudentsSelected = students.length > 0 && checkedIds.length === students.length
  const toggleSelectAllStudents = () => {
    if (students.length === 0) return
    if (allStudentsSelected) {
      setRecipients([], assignMode)
      return
    }
    setRecipients(studentIds, students.length > 1 ? 'batch' : assignMode)
  }
  const applyRemoteTemplate = (template: RemoteMicroTemplate) => {
    const matchedTech = template.techniqueHint && techniqueOptions.some((opt) => opt.id === template.techniqueHint)
      ? template.techniqueHint
      : ''
    setForm((current) => ({
      ...current,
      title: template.title,
      text: template.text,
      targetMinutes: template.targetMinutes,
      targetRepetitions: template.targetRepetitions,
      ...(matchedTech ? { techniqueId: matchedTech } : {}),
    }))
    setAppliedTemplateId(template.id)
    onNotice(
      english
        ? `Applied remote template "${template.title}". Select students and assign.`
        : `已套用远程微处方模板「${template.title}」，勾选学员后即可一键下发。`,
      { key: '', raw: true },
    )
  }
  const switchMode = (mode: AssignMode) => { if (mode !== assignMode) setRecipients(checkedIds, mode) }

  useEffect(() => {
    mounted.current = true
    if (identityMatches()) writeAssignmentDraft(owner, draftRef.current)
    return () => { mounted.current = false }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  useEffect(() => {
    if (checkedIds.length !== draft.checkedIds.length) setRecipients(checkedIds, assignMode)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [students])

  const loadOptions = async () => {
    if (!stillCurrent()) return
    const sequence = ++optionsSequence.current
    const ownsRequest = () => stillCurrent() && sequence === optionsSequence.current
    setOptionsError('')
    setOptionsStatus('loading')
    try {
      const options = await fetchTeacherAssignmentOptions()
      if (!ownsRequest()) return
      setTechniqueOptions(options.techniques)
      setLibraryScores(options.libraryScores)
      setOptionsStatus('ready')
    } catch {
      if (!ownsRequest()) return
      setTechniqueOptions([])
      setLibraryScores([])
      setOptionsStatus('error')
      setOptionsError('技巧目录与曲谱库读取失败，仍可用任务说明布置。')
    }
  }
  useEffect(() => {
    void loadOptions()
    return () => { optionsSequence.current += 1 }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loadStudentScores = async (studentId: string) => {
    if (!stillCurrent() || singleCheckedRef.current !== studentId) return
    const sequence = ++scoreSequence.current
    const ownsRequest = () => stillCurrent() && sequence === scoreSequence.current && singleCheckedRef.current === studentId
    setStudentScores({ studentId, status: 'loading', scores: [] })
    try {
      const options = await fetchTeacherAssignmentOptions(studentId)
      if (ownsRequest()) setStudentScores({ studentId, status: 'ready', scores: options.studentScores })
    } catch {
      if (ownsRequest()) setStudentScores({ studentId, status: 'error', scores: [] })
    }
  }
  useEffect(() => {
    if (singleCheckedId) void loadStudentScores(singleCheckedId)
    else setStudentScores({ studentId: null, status: 'idle', scores: [] })
    return () => { scoreSequence.current += 1 }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [singleCheckedId])
  useEffect(() => {
    if (!form.scoreId || optionsStatus === 'loading') return
    if (singleCheckedId && (studentScores.studentId !== singleCheckedId || studentScores.status === 'loading')) return
    if (!isAvailableScore(form.scoreId)) setForm((current) => ({ ...current, scoreId: '' }))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.scoreId, optionsStatus, libraryScores, studentScores, singleCheckedId])

  const lastNavigation = useRef<number | null>(null)
  useEffect(() => {
    if (!navigation || lastNavigation.current === navigation.requestId || !studentIds.includes(navigation.studentId) || !stillCurrent()) return
    lastNavigation.current = navigation.requestId
    setMobileTab(navigation.mode)
    if (navigation.mode === 'create') setRecipients([navigation.studentId], 'single')
    else {
      setStatusFilter('all')
      if (manageStudentId !== navigation.studentId) onSelectManageStudent(navigation.studentId)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [navigation?.requestId, navigation?.studentId, navigation?.mode, students])

  const techniqueGroups = useMemo(() => {
    const groups: Array<{ cardTitle: string; nodes: AssignmentTechniqueOption[] }> = []
    for (const node of techniqueOptions) {
      const last = groups[groups.length - 1]
      if (last && last.cardTitle === node.cardTitle) last.nodes.push(node)
      else groups.push({ cardTitle: node.cardTitle, nodes: [node] })
    }
    return groups
  }, [techniqueOptions])

  const submitCreate = async () => {
    if (!stillCurrent() || submittingRef.current) return
    const submitted = draftRef.current
    const { fields, error } = fieldsFromForm(submitted.form)
    if (error) { onNotice(error); return }
    const recipients = submitted.checkedIds.filter((id) => studentIds.includes(id))
    if (recipients.length === 0) { onNotice('先勾选要布置任务的学员。'); return }
    if (fields.scoreId && !isAvailableScore(fields.scoreId)) {
      setForm((current) => ({ ...current, scoreId: '' }))
      onNotice('关联曲谱不可用，请重新选择后再布置。')
      return
    }
    submittingRef.current = true
    setSubmitting(true)
    try {
      const single = submitted.assignMode === 'single' && recipients.length === 1
      const created = single
        ? [await createTeacherAssignment({ studentId: recipients[0], ...fields })]
        : await batchCreateTeacherAssignments({ studentIds: recipients, ...fields })
      if (!identityMatches()) return
      const cleared = clearSubmittedAssignmentDraft(owner, submitted.version)
      if (!stillCurrent()) return
      if (cleared && draftRef.current.version === submitted.version) {
        const empty = emptyAssignmentDraft(submitted.assignMode)
        draftRef.current = empty
        setDraft(empty)
        setAppliedTemplateId(null)
      }
      if (single) onNotice(...teacherNotice('练习任务已发给 {{name}}。', { name: students.find((student) => student.id === created[0].studentId)?.displayName ?? '学员' }))
      else onNotice(...teacherNotice('练习任务已批量布置给 {{count}} 位学员。', { count: created.length }))
      onChanged()
      const studentId = manageStudentRef.current
      if (studentId && recipients.includes(studentId)) void reloadManage(studentId)
    } catch (err) {
      if (stillCurrent()) onNotice(err instanceof ApiError ? err.message : '任务布置失败，请稍后再试。', err instanceof ApiError ? { key: '', raw: true } : undefined)
    } finally {
      if (stillCurrent()) { submittingRef.current = false; setSubmitting(false) }
    }
  }

  const selectedManageId = manageStudentId && studentIds.includes(manageStudentId) ? manageStudentId : null
  const manageStudentRef = useRef(selectedManageId)
  manageStudentRef.current = selectedManageId
  const manageSequence = useRef(0)
  const actionSequence = useRef(0)
  const actingRef = useRef(false)
  const [manageState, setManageState] = useState<ManageState>({ studentId: null, status: 'idle', detail: null })
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editForm, setEditForm] = useState<FormState>(EMPTY_FORM)
  const [acting, setActing] = useState(false)
  const manageLoading = !!selectedManageId && (manageState.studentId !== selectedManageId || manageState.status === 'loading' || manageState.status === 'idle')
  const manageReady = stillCurrent() && !!selectedManageId && manageState.studentId === selectedManageId && manageState.status === 'ready'
  const manageError = manageState.studentId === selectedManageId && manageState.status === 'error' ? manageState.error : undefined
  const manageAssignments = manageReady ? manageState.detail?.assignments.filter((assignment) => assignment.studentId === selectedManageId) ?? [] : []

  const reloadManage = async (studentId: string) => {
    if (!stillCurrent() || manageStudentRef.current !== studentId) return
    const sequence = ++manageSequence.current
    const ownsRequest = () => stillCurrent() && sequence === manageSequence.current && manageStudentRef.current === studentId
    setManageState({ studentId, status: 'loading', detail: null })
    try {
      const detail = await fetchTeacherStudentDetail(studentId)
      if (!ownsRequest()) return
      if (detail.student.id !== studentId) throw new Error('Mismatched assignment owner')
      setManageState({ studentId, status: 'ready', detail })
    } catch (err) {
      if (!ownsRequest()) return
      setManageState({ studentId, status: 'error', detail: null, error: { message: err instanceof ApiError ? err.message : '读取任务列表失败，请稍后再试。', raw: err instanceof ApiError } })
    }
  }
  useEffect(() => {
    setEditingId(null)
    actingRef.current = false
    setActing(false)
    setStatusFilter('all')
    actionSequence.current += 1
    if (selectedManageId) void reloadManage(selectedManageId)
    else setManageState({ studentId: null, status: 'idle', detail: null })
    return () => { manageSequence.current += 1; actionSequence.current += 1 }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedManageId])

  /* 状态筛选(纯前端过滤已拉取的任务列表,对齐原型「全部/进行中/已完成/已结束」页签) */
  const [statusFilter, setStatusFilter] = useState<'all' | AssignmentStatus>('all')
  const statusTabs = useMemo(() => {
    const count = (status: AssignmentStatus) => manageAssignments.filter((assignment) => assignment.status === status).length
    return [
      { key: 'all' as const, label: '全部', count: manageAssignments.length },
      { key: 'pending' as const, label: ASSIGNMENT_STATUS_LABEL.pending, count: count('pending') },
      { key: 'completed' as const, label: ASSIGNMENT_STATUS_LABEL.completed, count: count('completed') },
      { key: 'expired' as const, label: ASSIGNMENT_STATUS_LABEL.expired, count: count('expired') },
      { key: 'withdrawn' as const, label: ASSIGNMENT_STATUS_LABEL.withdrawn, count: count('withdrawn') },
    ]
  }, [manageAssignments])
  const visibleAssignments = statusFilter === 'all' ? manageAssignments : manageAssignments.filter((assignment) => assignment.status === statusFilter)

  const canManage = (id: string) => stillCurrent() && manageReady && manageStudentRef.current === selectedManageId && manageAssignments.some((assignment) => assignment.id === id)
  const startEdit = (assignment: PracticeAssignmentView) => {
    if (!canManage(assignment.id) || actingRef.current) return
    setEditingId(assignment.id)
    setEditForm({
      title: assignment.title ?? '',
      text: assignment.text,
      techniqueId: assignment.techniqueId ?? '',
      targetMinutes: assignment.targetMinutes !== null ? String(assignment.targetMinutes) : '',
      targetRepetitions: assignment.targetRepetitions !== null ? String(assignment.targetRepetitions) : '',
      dueDate: assignment.dueDate ?? '',
      scoreId: assignment.scoreId ?? '',
    })
  }

  const runManageAction = async (id: string, operation: () => Promise<unknown>, success: string, failure: string, closeEditor = false) => {
    if (!canManage(id) || actingRef.current || !selectedManageId) return
    const studentId = selectedManageId
    const sequence = ++actionSequence.current
    const ownsAction = () => stillCurrent() && sequence === actionSequence.current && manageStudentRef.current === studentId
    actingRef.current = true
    setActing(true)
    try {
      await operation()
      if (!ownsAction()) return
      onNotice(success)
      if (closeEditor) setEditingId(null)
      await reloadManage(studentId)
      if (ownsAction()) onChanged()
    } catch (err) {
      if (ownsAction()) onNotice(err instanceof ApiError ? err.message : failure, err instanceof ApiError ? { key: '', raw: true } : undefined)
    } finally {
      if (ownsAction()) { actingRef.current = false; setActing(false) }
    }
  }
  const saveEdit = async (id: string) => {
    if (!canManage(id)) return
    const { fields, error } = fieldsFromForm(editForm)
    if (error) { onNotice(error); return }
    await runManageAction(id, () => patchTeacherAssignment(id, { text: fields.text, title: fields.title, techniqueId: fields.techniqueId, targetMinutes: fields.targetMinutes, targetRepetitions: fields.targetRepetitions, dueDate: fields.dueDate }), '任务已更新。', '任务保存失败，请稍后再试。', true)
  }
  const withdraw = (assignment: PracticeAssignmentView) => runManageAction(assignment.id, () => patchTeacherAssignment(assignment.id, { status: 'withdrawn' }), '任务已撤回，学员端不再要求完成。', '撤回失败，请稍后再试。')
  const restore = (assignment: PracticeAssignmentView) => runManageAction(assignment.id, () => patchTeacherAssignment(assignment.id, { status: 'pending' }), '任务已恢复为待完成。', '恢复失败，请稍后再试。')
  const duplicate = (assignment: PracticeAssignmentView) => runManageAction(assignment.id, () => duplicateTeacherAssignment(assignment.id), '已复制为一条新的待完成任务。', '复制失败，请稍后再试。')

  return <>
    {onBackToStudent && <button type="button" className="quiet" onClick={onBackToStudent}><ArrowLeft size={16} aria-hidden="true" />{s('返回学员详情')}</button>}
    <div className={`tch-assign-grid tch-assign-tab-${mobileTab}`}>
    {/* 移动端分栏标签(纯展示状态;桌面端隐藏,两栏并排) */}
    <div className="tch-assign-tabs" role="group" aria-label={s("任务区切换")}>
      <button type="button" className={mobileTab === 'create' ? 'active' : ''} aria-pressed={mobileTab === 'create'} onClick={() => setMobileTab('create')}>{s("新建任务")}</button>
      <button type="button" className={mobileTab === 'manage' ? 'active' : ''} aria-pressed={mobileTab === 'manage'} onClick={() => setMobileTab('manage')}>{s("管理任务")}</button>
    </div>

    <section className="sd-panel admin-panel tch-assign-create" aria-labelledby="teacher-assign-create-title">
      <div className="sd-panel-header" id="teacher-assign-create-title"><Target size={17} aria-hidden="true" />{s("布置练习任务")}<small className="tch-assign-hint">{assignMode === 'batch' ? s("批量模式：勾选多位学员") : s("单人模式：选择一位学员")}</small></div>
      {/* 单人/批量 tab(原型:「批量布置任务(多名学员) / 单人任务(选择单个学员)」) */}
      <div className="tch-assign-mode" role="group" aria-label={s("布置方式")}>
        <button type="button" className={assignMode === 'batch' ? 'active' : ''} aria-pressed={assignMode === 'batch'} onClick={() => switchMode('batch')}>
          <b>{s("批量布置任务")}</b><small>{s("多名学员")}</small>
        </button>
        <button type="button" className={assignMode === 'single' ? 'active' : ''} aria-pressed={assignMode === 'single'} onClick={() => switchMode('single')}>
          <b>{s("单人任务")}</b><small>{s("选择单个学员")}</small>
        </button>
      </div>
      <div className="tch-step">
        <p className="tch-step-title"><b>1</b>{s("选择学员")}</p>
        {students.length > 0 && (
          <div className="v85-select-all-row">
            <button
              type="button"
              className="v85-select-all-btn"
              onClick={toggleSelectAllStudents}
            >
              {allStudentsSelected
                ? (english ? 'Deselect all' : '取消全选')
                : (english ? 'Select all' : '全选')}
            </button>
            <span className="v85-select-all-count">
              {english
                ? `${checkedIds.length}/${students.length} selected`
                : `已勾选 ${checkedIds.length}/${students.length} 位学员`}
            </span>
          </div>
        )}
        <fieldset className="teacher-assign-students">
          <legend>{assignMode === 'single' ? s("布置给（单人模式选 1 人，可关联 TA 的曲谱）") : s("布置给（勾选多人即批量分配）")}</legend>
          {students.length > 0 ? students.map((student) => <label key={student.id} className={`teacher-assign-check${checkedIds.includes(student.id) ? ' checked' : ''}`}>
            <input type="checkbox" checked={checkedIds.includes(student.id)} onChange={() => toggleStudent(student.id)} />
            <span className="tch-initial tch-initial-orange" aria-hidden="true">{(student.displayName.trim()[0] ?? '·').toUpperCase()}</span>
            <span>{student.displayName}<small>（{student.username}）</small></span>
          </label>) : <p className="onboarding-hint">{s("还没有被分配的学员。")}</p>}
        </fieldset>
      </div>
      <div className="tch-step">
        <p className="tch-step-title"><b>2</b>{s("任务内容")}</p>
        <div className="v85-template-library" role="group" aria-label={english ? 'Remote micro-prescription templates' : '一键套用远程微处方模板'}>
          <div className="v85-template-head">
            <b>⚡ {english ? 'Remote Micro-Prescription Templates' : '一键套用远程微处方模板'}</b>
            <small>{english ? '1-click fill for batch remote teaching' : '点击即填充标题、要求与时长，可直接批量下发'}</small>
          </div>
          <div className="v85-template-grid">
            {REMOTE_MICRO_TEMPLATES.map((template) => (
              <button
                key={template.id}
                type="button"
                className={`v85-template-card${appliedTemplateId === template.id ? ' is-applied' : ''}`}
                onClick={() => applyRemoteTemplate(template)}
              >
                <strong>{template.title}</strong>
                <small>{template.summary}</small>
              </button>
            ))}
          </div>
        </div>
        <label className="onboarding-field"><span>{s("任务标题")}</span>
          <input aria-label={s("任务标题")} value={form.title} maxLength={80} placeholder={s("例如：每日音阶练习")}
            onChange={(event) => setForm((current) => ({ ...current, title: event.target.value }))} /></label>
        <div className="teacher-assign-fields">
          <label className="onboarding-field"><span>{s("曲目（可选）")}</span>
            <select aria-label={s("关联曲谱")} value={form.scoreId} onChange={(event) => setForm((current) => ({ ...current, scoreId: event.target.value }))}>
              <option value="">{s("不关联")}</option>
              {scoreOptions.length > 0 && <optgroup label={s("学员曲谱")}>
                {scoreOptions.map((score) => <option key={score.id} value={score.id}>{score.title}{score.isCurrent ? s("（当前谱）") : ''}</option>)}
              </optgroup>}
              {libraryScores.length > 0 && <optgroup label={s("曲谱库")}>
                {libraryScores.map((score) => <option key={score.id} value={score.id}>{score.title}</option>)}
              </optgroup>}
            </select></label>
          <label className="onboarding-field"><span>{s("练习技巧（可选）")}</span>
            <select aria-label={s("练习技巧")} value={form.techniqueId} onChange={(event) => setForm((current) => ({ ...current, techniqueId: event.target.value }))}>
              <option value="">{s("不指定技巧")}</option>
              {techniqueGroups.map((group) => <optgroup key={group.cardTitle} label={s(group.cardTitle)}>
                {group.nodes.map((node) => <option key={node.id} value={node.id}>{s(node.name)}</option>)}
              </optgroup>)}
            </select></label>
        </div>
        {optionsError && <div className="onboarding-hint"><p role="alert">{s(optionsError)}</p><button type="button" className="quiet" onClick={() => void loadOptions()}>{s('重试任务选项')}</button></div>}
        {scoreError && <div className="onboarding-hint"><p role="alert">{s('学员曲谱读取失败，仍可选择公共曲谱或用任务说明布置。')}</p><button type="button" className="quiet" onClick={() => { if (singleCheckedId) void loadStudentScores(singleCheckedId) }}>{s('重试学员曲谱')}</button></div>}
        <label className="onboarding-field"><span>{s("任务说明（可选，会同步给学员）")}</span>
          <textarea aria-label={s("练习任务内容")} value={form.text} maxLength={160} rows={3} placeholder={s("例如：欢乐颂前八小节，60 BPM 弹三遍；只填标题时，标题即任务内容")}
            onChange={(event) => setForm((current) => ({ ...current, text: event.target.value }))} /></label>
      </div>
      <div className="tch-step">
        <p className="tch-step-title"><b>3</b>{s("目标与期限（可选）")}</p>
        <div className="teacher-assign-fields">
          <label className="onboarding-field"><span>{s("目标分钟（可选）")}</span>
            <input type="number" min={1} aria-label={s("目标分钟数")} value={form.targetMinutes} placeholder={s("如 20")}
              onChange={(event) => setForm((current) => ({ ...current, targetMinutes: event.target.value }))} /></label>
          <label className="onboarding-field"><span>{s("目标次数（可选）")}</span>
            <input type="number" min={1} aria-label={s("目标次数")} value={form.targetRepetitions} placeholder={s("如 3")}
              onChange={(event) => setForm((current) => ({ ...current, targetRepetitions: event.target.value }))} /></label>
          <label className="onboarding-field"><span>{s("期限（可选）")}</span>
            <input type="date" aria-label={s("任务期限")} value={form.dueDate}
              onChange={(event) => setForm((current) => ({ ...current, dueDate: event.target.value }))} /></label>
        </div>
      </div>
      <button type="button" className="quiet teacher-assign-submit tch-submit" disabled={submitting || !stillCurrent()} onClick={() => void submitCreate()}>
        {submitting ? s("布置中…") : checkedIds.length > 1 ? s('批量布置给 {{count}} 位学员', { count: checkedIds.length }) : s("布置任务")}
      </button>
    </section>

    <section className="sd-panel admin-panel tch-assign-manage" aria-labelledby="teacher-assign-manage-title">
      <div className="sd-panel-header" id="teacher-assign-manage-title"><Check size={17} aria-hidden="true" />{s("任务管理（按学员）")}</div>
      <div className="teacher-student-picker">
        <span>{s("查看哪位学员的任务")}</span>
        <select aria-label={s("查看哪位学员的任务")} value={selectedManageId ?? ''} onChange={(event) => onSelectManageStudent(event.target.value || null)}>
          <option value="">{s("选择学员…")}</option>
          {students.map((student) => <option key={student.id} value={student.id}>{student.displayName}（{student.username}）</option>)}
        </select>
      </div>
      <div className="tch-assign-status-tabs" role="group" aria-label={s("按状态筛选任务")}>
        {/* 页签文字走 data-label + CSS ::before:不进入 DOM 文本,避免与任务状态徽章的精确文本断言撞名 */}
        {statusTabs.map((tab) => <button key={tab.key} type="button" className={statusFilter === tab.key ? 'active' : ''} aria-pressed={statusFilter === tab.key} aria-label={s('{{label}} {{count}} 条任务', { label: s(tab.label), count: tab.count })} data-label={s(tab.label)} onClick={() => setStatusFilter(tab.key)}><b>{tab.count}</b></button>)}
      </div>
      {manageLoading && <p className="onboarding-hint" role="status">{s("正在读取任务…")}</p>}
      {manageError && <div className="onboarding-hint"><p role="alert">{manageError.raw ? manageError.message : s(manageError.message)}</p><button type="button" className="quiet" onClick={() => { if (selectedManageId) void reloadManage(selectedManageId) }}>{s('重试')}</button></div>}
      {manageReady && manageAssignments.length === 0 && <p className="onboarding-hint">{s("这位学员还没有任务。")}</p>}
      {manageReady && manageAssignments.length > 0 && visibleAssignments.length === 0 && <p className="onboarding-hint">{s("这个状态下没有任务。")}</p>}
      {!selectedManageId && <p className="onboarding-hint">{s("先选择一位学员，再管理 TA 的任务。")}</p>}
      {visibleAssignments.map((assignment) => <div key={assignment.id} className={`teacher-task-row status-${assignment.status}`}>
        {editingId === assignment.id ? <div className="teacher-task-edit">
          <label className="onboarding-field"><span>{s("任务标题")}</span>
            <input aria-label={s("编辑任务标题")} value={editForm.title} maxLength={80}
              onChange={(event) => setEditForm((current) => ({ ...current, title: event.target.value }))} /></label>
          <label className="onboarding-field"><span>{s("任务说明")}</span>
            <input aria-label={s("编辑任务内容")} value={editForm.text} maxLength={160}
              onChange={(event) => setEditForm((current) => ({ ...current, text: event.target.value }))} /></label>
          <label className="onboarding-field"><span>{s("练习技巧")}</span>
            <select aria-label={s("编辑练习技巧")} value={editForm.techniqueId} onChange={(event) => setEditForm((current) => ({ ...current, techniqueId: event.target.value }))}>
              <option value="">{s("不指定技巧")}</option>
              {techniqueGroups.map((group) => <optgroup key={group.cardTitle} label={s(group.cardTitle)}>
                {group.nodes.map((node) => <option key={node.id} value={node.id}>{s(node.name)}</option>)}
              </optgroup>)}
            </select></label>
          <div className="teacher-assign-fields">
            <label className="onboarding-field"><span>{s("目标分钟")}</span>
              <input type="number" min={1} aria-label={s("编辑目标分钟数")} value={editForm.targetMinutes}
                onChange={(event) => setEditForm((current) => ({ ...current, targetMinutes: event.target.value }))} /></label>
            <label className="onboarding-field"><span>{s("目标次数")}</span>
              <input type="number" min={1} aria-label={s("编辑目标次数")} value={editForm.targetRepetitions}
                onChange={(event) => setEditForm((current) => ({ ...current, targetRepetitions: event.target.value }))} /></label>
            <label className="onboarding-field"><span>{s("期限")}</span>
              <input type="date" aria-label={s("编辑任务期限")} value={editForm.dueDate}
                onChange={(event) => setEditForm((current) => ({ ...current, dueDate: event.target.value }))} /></label>
          </div>
          <span className="teacher-task-actions">
            <button type="button" className="quiet" disabled={acting} onClick={() => void saveEdit(assignment.id)}>{s("保存修改")}</button>
            <button type="button" className="quiet" disabled={acting} onClick={() => setEditingId(null)}>{s("取消")}</button>
          </span>
        </div> : <>
          <div className="teacher-task-main">
            <b>{assignment.title ?? assignment.text}</b>
            {assignment.techniqueId && <em className="tch-chip tch-chip-purple tch-task-technique">{s(techniqueOptionName(techniqueOptions, assignment.techniqueId))}</em>}
            <small>
              {assignment.title ? <span className="tch-task-note">{assignment.text}</span> : null}
              <em className={`teacher-task-status status-${assignment.status}`}>{s(ASSIGNMENT_STATUS_LABEL[assignment.status])}</em>
              {assignmentTargetLine(assignment) ? ` · ${assignmentTargetLine(assignment)}` : ''}
              {s(' · 布置于 {{date}}', { date: formatDate(assignment.assignedAt) })}
              {assignment.completedAt ? s(' · {{date}} 完成', { date: formatDate(assignment.completedAt) }) : ''}
            </small>
            <small>{s('完成证据：布置后关联练习 {{count}} 次（完成仅表示学员标记，不证明演奏正确）', { count: assignment.evidenceSessionCount })}</small>
          </div>
          <span className="teacher-task-actions">
            {assignment.status !== 'completed' && assignment.status !== 'withdrawn' && <>
              <button type="button" className="quiet" disabled={acting} aria-label={s('编辑任务「{{title}}」', { title: assignment.title ?? assignment.text })} onClick={() => startEdit(assignment)}><Pencil size={14} aria-hidden="true" />{s("编辑")}</button>
              <button type="button" className="quiet danger" disabled={acting} onClick={() => void withdraw(assignment)}>{s("撤回")}</button>
            </>}
            {assignment.status === 'withdrawn' && <button type="button" className="quiet" disabled={acting} onClick={() => void restore(assignment)}><Undo2 size={14} aria-hidden="true" />{s("恢复为待完成")}</button>}
            <button type="button" className="quiet" disabled={acting} onClick={() => void duplicate(assignment)}><Copy size={14} aria-hidden="true" />{s("复制")}</button>
          </span>
        </>}
      </div>)}
    </section>
    </div>
  </>
}
