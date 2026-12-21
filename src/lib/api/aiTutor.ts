import { getSessionUser } from './auth'
import { apiFetch, type ApiFetchOptions } from './client'

export type AiTutorTopic = 'chord' | 'rhythm' | 'finger' | 'tab' | 'tuning' | 'general'

export type AiTutorChordOrFretTip = {
  title?: string
  chordName?: string
  frets?: string
  fingerHint?: string
}

export type AiTutorPracticeMicroDrill = {
  title: string
  minutes: number
  bpm?: number
}

export type AiTutorAnswer = {
  summary: string
  steps: string[]
  chordOrFretTip?: AiTutorChordOrFretTip
  practiceMicroDrill?: AiTutorPracticeMicroDrill
  encouragement?: string
}

export type AiConsultation = {
  id: string
  userId: string
  studentName?: string
  studentUsername?: string
  question: string
  topic: AiTutorTopic
  context?: Record<string, unknown>
  answer: AiTutorAnswer
  model: string
  aiSource?: string
  escalatedToTeacher: boolean
  teacherNote?: string | null
  teacherNotedAt?: string | null
  createdAt: string
}

export const AI_TUTOR_TOPICS: readonly AiTutorTopic[] = [
  'chord',
  'rhythm',
  'finger',
  'tab',
  'tuning',
  'general',
] as const

export const AI_TUTOR_TOPIC_META: Record<AiTutorTopic, { label: string; labelEn: string; icon: string; color: string; bg: string }> = {
  chord: { label: '和弦按弦', labelEn: 'Chords', icon: '🎸', color: '#EA580C', bg: '#FFF7ED' },
  rhythm: { label: '节奏换弦', labelEn: 'Rhythm & Changes', icon: '⏱️', color: '#0284C7', bg: '#F0F9FF' },
  finger: { label: '左手指法', labelEn: 'Fingering', icon: '🖐️', color: '#0D9488', bg: '#F0FDFA' },
  tab: { label: '六线识谱', labelEn: 'TAB Reading', icon: '🎼', color: '#7E22CE', bg: '#FAF5FF' },
  tuning: { label: '调音音准', labelEn: 'Tuning', icon: '🎚️', color: '#CA8A04', bg: '#FEFCE8' },
  general: { label: '基础答疑', labelEn: 'General Q&A', icon: '💡', color: '#4F46E5', bg: '#EEF2FF' },
}

export function isAiTutorTopic(value: unknown): value is AiTutorTopic {
  return typeof value === 'string' && (AI_TUTOR_TOPICS as readonly string[]).includes(value)
}

export function inferAiTutorTopic(question: string, explicit?: AiTutorTopic): AiTutorTopic {
  if (explicit && isAiTutorTopic(explicit)) return explicit
  const text = question.toLowerCase()
  if (/六线谱|看谱|识谱|tab|数字和0|空弦符号/.test(text)) return 'tab'
  if (/调音|音准|跑音|弦松|弦紧|八度/.test(text)) return 'tuning'
  if (/疼|痛|起茧|水泡|手腕|大拇指|折指|手指立/.test(text)) return 'finger'
  if (/扫弦|慢半拍|节拍|节奏|bpm|刮锅|拍子|换和弦.*慢/.test(text)) return 'rhythm'
  if (/和弦|按不响|闷音|打品|横按|\b(am|em|dm|c|g|f|d)\b/i.test(text)) return 'chord'
  return 'general'
}

function normalizeAnswer(raw: unknown, fallbackQuestion = ''): AiTutorAnswer {
  let parsed: Record<string, unknown> = {}
  if (typeof raw === 'string') {
    try {
      const obj = JSON.parse(raw)
      if (obj && typeof obj === 'object') parsed = obj as Record<string, unknown>
      else parsed = { summary: raw }
    } catch {
      parsed = { summary: raw }
    }
  } else if (raw && typeof raw === 'object') {
    parsed = raw as Record<string, unknown>
  }

  const summary = typeof parsed.summary === 'string' && parsed.summary.trim()
    ? parsed.summary.trim()
    : (fallbackQuestion ? `针对「${fallbackQuestion.slice(0, 24)}」的分步练习建议` : '把动作放慢拆分，先稳住手型再跟节拍器。')

  const rawSteps = Array.isArray(parsed.steps) ? parsed.steps : []
  const steps = rawSteps
    .map((item) => (typeof item === 'string' ? item.trim() : ''))
    .filter(Boolean)

  let chordOrFretTip: AiTutorChordOrFretTip | undefined
  if (parsed.chordOrFretTip && typeof parsed.chordOrFretTip === 'object') {
    const tip = parsed.chordOrFretTip as Record<string, unknown>
    const normalizedTip: AiTutorChordOrFretTip = {
      ...(typeof tip.title === 'string' && tip.title.trim() ? { title: tip.title.trim() } : {}),
      ...(typeof tip.chordName === 'string' && tip.chordName.trim() ? { chordName: tip.chordName.trim() } : {}),
      ...(typeof tip.frets === 'string' && tip.frets.trim() ? { frets: tip.frets.trim() } : {}),
      ...(typeof tip.fingerHint === 'string' && tip.fingerHint.trim() ? { fingerHint: tip.fingerHint.trim() } : {}),
    }
    if (Object.keys(normalizedTip).length > 0) chordOrFretTip = normalizedTip
  }

  let practiceMicroDrill: AiTutorPracticeMicroDrill | undefined
  if (parsed.practiceMicroDrill && typeof parsed.practiceMicroDrill === 'object') {
    const drill = parsed.practiceMicroDrill as Record<string, unknown>
    const title = typeof drill.title === 'string' && drill.title.trim() ? drill.title.trim() : ''
    const minutesNum = Number(drill.minutes)
    const minutes = Number.isFinite(minutesNum) && minutesNum > 0 ? Math.round(minutesNum) : 3
    const bpmNum = drill.bpm !== undefined && drill.bpm !== null ? Number(drill.bpm) : NaN
    if (title) {
      practiceMicroDrill = {
        title,
        minutes,
        ...(Number.isFinite(bpmNum) && bpmNum > 0 ? { bpm: Math.round(bpmNum) } : {}),
      }
    }
  }

  const encouragement = typeof parsed.encouragement === 'string' && parsed.encouragement.trim()
    ? parsed.encouragement.trim()
    : undefined

  return {
    summary,
    steps: steps.length > 0 ? steps : ['先放慢速度单独检查左右手触弦位置，每次拨响确认音色干净后再连起来。'],
    ...(chordOrFretTip ? { chordOrFretTip } : {}),
    ...(practiceMicroDrill ? { practiceMicroDrill } : {}),
    ...(encouragement ? { encouragement } : {}),
  }
}

export function normalizeAiConsultation(raw: unknown): AiConsultation {
  const row = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>
  const question = typeof row.question === 'string' ? row.question : ''
  const topicRaw = row.topic
  const topic = isAiTutorTopic(topicRaw) ? topicRaw : inferAiTutorTopic(question)
  let context: Record<string, unknown> | undefined
  if (typeof row.context === 'string') {
    try {
      const parsed = JSON.parse(row.context)
      if (parsed && typeof parsed === 'object') context = parsed as Record<string, unknown>
    } catch { /* ignore invalid context string */ }
  } else if (row.context && typeof row.context === 'object') {
    context = row.context as Record<string, unknown>
  }

  const studentName = typeof row.studentName === 'string' && row.studentName.trim()
    ? row.studentName.trim()
    : (typeof row.displayName === 'string' && row.displayName.trim() ? row.displayName.trim() : undefined)

  const studentUsername = typeof row.studentUsername === 'string' && row.studentUsername.trim()
    ? row.studentUsername.trim()
    : (typeof row.username === 'string' && row.username.trim() ? row.username.trim() : undefined)

  return {
    id: String(row.id ?? `ai-consult-${Date.now()}`),
    userId: String(row.userId ?? row.studentId ?? ''),
    ...(studentName ? { studentName } : {}),
    ...(studentUsername ? { studentUsername } : {}),
    question,
    topic,
    ...(context ? { context } : {}),
    answer: normalizeAnswer(row.answer ?? row.answerJson ?? row, question),
    model: typeof row.model === 'string' && row.model.trim() ? row.model.trim() : 'qwen3.8-flash',
    ...(typeof row.aiSource === 'string' && row.aiSource.trim() ? { aiSource: row.aiSource.trim() } : {}),
    escalatedToTeacher: Boolean(row.escalatedToTeacher ?? row.escalated_to_teacher),
    teacherNote: typeof row.teacherNote === 'string'
      ? row.teacherNote
      : (typeof row.teacher_note === 'string' ? row.teacher_note : null),
    teacherNotedAt: typeof row.teacherNotedAt === 'string'
      ? row.teacherNotedAt
      : (typeof row.teacher_noted_at === 'string' ? row.teacher_noted_at : null),
    createdAt: typeof row.createdAt === 'string' && row.createdAt
      ? row.createdAt
      : (typeof row.created_at === 'string' && row.created_at ? row.created_at : new Date().toISOString()),
  }
}

function unwrapSingleConsultation(payload: unknown): AiConsultation {
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>
    if (record.consultation && typeof record.consultation === 'object') {
      return normalizeAiConsultation(record.consultation)
    }
    if (record.item && typeof record.item === 'object') {
      return normalizeAiConsultation(record.item)
    }
    if (record.data && typeof record.data === 'object' && !Array.isArray(record.data)) {
      return normalizeAiConsultation(record.data)
    }
  }
  return normalizeAiConsultation(payload)
}

function unwrapConsultationList(payload: unknown): AiConsultation[] {
  if (Array.isArray(payload)) return payload.map(normalizeAiConsultation)
  if (payload && typeof payload === 'object') {
    const record = payload as Record<string, unknown>
    const list = record.consultations ?? record.history ?? record.items ?? record.data
    if (Array.isArray(list)) return list.map(normalizeAiConsultation)
  }
  return []
}

function withExpectedUser(options: ApiFetchOptions = {}): ApiFetchOptions {
  const username = getSessionUser()?.username
  return username && !options.expectedUsername ? { ...options, expectedUsername: username } : options
}

export async function askAiGuitarTutor(
  payload: { question: string; topic?: AiTutorTopic; context?: Record<string, unknown> },
  options: ApiFetchOptions = {},
): Promise<AiConsultation> {
  const raw = await apiFetch<unknown>('/ai-tutor/ask', withExpectedUser({
    ...options,
    method: 'POST',
    body: {
      question: payload.question.trim(),
      topic: inferAiTutorTopic(payload.question, payload.topic),
      ...(payload.context ? { context: payload.context } : {}),
    },
  }))
  return unwrapSingleConsultation(raw)
}

export async function fetchAiTutorHistory(options: ApiFetchOptions = {}): Promise<AiConsultation[]> {
  const raw = await apiFetch<unknown>('/ai-tutor/history', withExpectedUser(options))
  return unwrapConsultationList(raw)
}

export async function escalateAiConsultation(
  id: string,
  options: ApiFetchOptions = {},
): Promise<AiConsultation> {
  const raw = await apiFetch<unknown>(
    `/ai-tutor/${encodeURIComponent(id)}/escalate`,
    withExpectedUser({ ...options, method: 'POST', body: {} }),
  )
  const parsed = unwrapSingleConsultation(raw)
  return { ...parsed, id: parsed.id || id, escalatedToTeacher: true }
}

export async function fetchTeacherAiConsultations(
  params?: { studentId?: string; onlyEscalated?: boolean },
  options: ApiFetchOptions = {},
): Promise<AiConsultation[]> {
  const search = new URLSearchParams()
  if (params?.studentId) search.set('studentId', params.studentId)
  if (params?.onlyEscalated !== undefined) search.set('onlyEscalated', params.onlyEscalated ? 'true' : 'false')
  const qs = search.toString()
  const raw = await apiFetch<unknown>(
    `/teacher/ai-consultations${qs ? `?${qs}` : ''}`,
    withExpectedUser(options),
  )
  return unwrapConsultationList(raw)
}

export async function replyTeacherAiConsultation(
  id: string,
  payload: {
    teacherNote: string
    microAssignment?: { title: string; notes?: string; dueDate?: string }
  },
  options: ApiFetchOptions = {},
): Promise<{ consultation: AiConsultation; assignment?: unknown }> {
  const raw = await apiFetch<unknown>(
    `/teacher/ai-consultations/${encodeURIComponent(id)}/reply`,
    withExpectedUser({ ...options, method: 'POST', body: payload }),
  )
  const consultation = unwrapSingleConsultation(raw)
  const assignment = raw && typeof raw === 'object' ? (raw as Record<string, unknown>).assignment : undefined
  return {
    consultation: {
      ...consultation,
      id: consultation.id || id,
      teacherNote: consultation.teacherNote ?? payload.teacherNote,
      teacherNotedAt: consultation.teacherNotedAt ?? new Date().toISOString(),
    },
    ...(assignment !== undefined ? { assignment } : {}),
  }
}

/* ── 纯 SVG 六线指板/和弦可视化辅助字典（远程儿童零门槛看图按弦） ── */

export type ChordDiagramSpec = {
  chordName: string
  title: string
  /** 从 6 弦（粗低音 E）到 1 弦（细高音 e）：-1 表示 ✕ 闷音不弹，0 表示 ○ 空弦，>=1 表示品格 */
  frets: [number, number, number, number, number, number]
  /** 对应手指编号：0 表示不按，1=食指 2=中指 3=无名指 4=小指 */
  fingers: [number, number, number, number, number, number]
  fingerHint: string
  barreFret?: number
}

export const STANDARD_CHORD_LIBRARY: Record<string, ChordDiagramSpec> = {
  C: {
    chordName: 'C',
    title: 'C 和弦指板点位（x32010）',
    frets: [-1, 3, 2, 0, 1, 0],
    fingers: [0, 3, 2, 0, 1, 0],
    fingerHint: '①食指 2弦1品 · ②中指 4弦2品 · ③无名指 5弦3品（第一关节立起来，让 1 弦空弦清脆响起）',
  },
  G: {
    chordName: 'G',
    title: 'G 和弦指板点位（320003）',
    frets: [3, 2, 0, 0, 0, 3],
    fingers: [2, 1, 0, 0, 0, 3],
    fingerHint: '①食指 5弦2品 · ②中指 6弦3品 · ③无名指 1弦3品（手掌微拱，中间 4/3/2 空弦自然共鸣）',
  },
  Am: {
    chordName: 'Am',
    title: 'Am 和弦指板点位（x02210）',
    frets: [-1, 0, 2, 2, 1, 0],
    fingers: [0, 0, 2, 3, 1, 0],
    fingerHint: '①食指 2弦1品 · ②中指 4弦2品 · ③无名指 3弦2品（换 C 和弦时食指与中指不动，只挪无名指！）',
  },
  Em: {
    chordName: 'Em',
    title: 'Em 和弦指板点位（022000）',
    frets: [0, 2, 2, 0, 0, 0],
    fingers: [0, 2, 3, 0, 0, 0],
    fingerHint: '②中指 5弦2品 · ③无名指 4弦2品（六根弦全都可以扫响，最适合新手练扫弦律动）',
  },
  F: {
    chordName: 'F',
    title: 'F 和弦指板点位（133211）',
    frets: [1, 3, 3, 2, 1, 1],
    fingers: [1, 3, 4, 2, 1, 1],
    barreFret: 1,
    fingerHint: '①食指横按1品（手小可先只按 1·2 弦 1 品练小 F）· ②中指 3弦2品 · ③无名指 5弦3品 · ④小指 4弦3品',
  },
  Fmaj7: {
    chordName: 'Fmaj7',
    title: '简化 Fmaj7 和弦点位（xx3210）',
    frets: [-1, -1, 3, 2, 1, 0],
    fingers: [0, 0, 3, 2, 1, 0],
    fingerHint: '①食指 2弦1品 · ②中指 3弦2品 · ③无名指 4弦3品（从4弦往下弹，少儿友好省力替代大横按）',
  },
  D: {
    chordName: 'D',
    title: 'D 和弦指板点位（xx0232）',
    frets: [-1, -1, 0, 2, 3, 2],
    fingers: [0, 0, 0, 1, 3, 2],
    fingerHint: '①食指 3弦2品 · ②中指 1弦2品 · ③无名指 2弦3品（从 4 弦往下扫，避开 6·5 粗弦）',
  },
  Dm: {
    chordName: 'Dm',
    title: 'Dm 和弦指板点位（xx0231）',
    frets: [-1, -1, 0, 2, 3, 1],
    fingers: [0, 0, 0, 2, 3, 1],
    fingerHint: '①食指 1弦1品 · ②中指 3弦2品 · ③无名指 2弦3品（注意无名指立直，别碰到 1 弦）',
  },
}

export function parseSixStringFrets(rawFrets: string | undefined): [number, number, number, number, number, number] | null {
  if (!rawFrets) return null
  const cleaned = rawFrets.trim()
  const tokens = cleaned.includes('-') || cleaned.includes(' ') || cleaned.includes(',')
    ? cleaned.split(/[\s,-]+/).filter(Boolean)
    : cleaned.split('')
  if (tokens.length !== 6) return null
  const nums: number[] = []
  for (const tok of tokens) {
    if (/^[xX✕×]$/.test(tok)) {
      nums.push(-1)
    } else if (/^\d+$/.test(tok)) {
      const n = Number(tok)
      if (n < 0 || n > 15) return null
      nums.push(n)
    } else {
      return null
    }
  }
  return nums as [number, number, number, number, number, number]
}

const CHORD_NAME_MATCHERS: Array<{ key: keyof typeof STANDARD_CHORD_LIBRARY; regex: RegExp }> = [
  { key: 'Am', regex: /(?:^|[^A-Za-z])Am(?![A-Za-z])/ },
  { key: 'Em', regex: /(?:^|[^A-Za-z])Em(?![A-Za-z])/ },
  { key: 'Dm', regex: /(?:^|[^A-Za-z])Dm(?![A-Za-z])/ },
  { key: 'C', regex: /(?:^|[^A-Za-z])C(?:\s*大?三?和弦|maj|\s*→|\s*-|\s*\/|(?=$|\s|[，。！？、]))/i },
  { key: 'G', regex: /(?:^|[^A-Za-z])G(?:\s*大?三?和弦|\s*→|\s*-|\s*\/|(?=$|\s|[，。！？、]))/i },
  { key: 'F', regex: /(?:^|[^A-Za-z])F(?:\s*大?横按|\s*大?三?和弦|小\s*F|\s*→|\s*-|\s*\/|(?=$|\s|[，。！？、]))/i },
  { key: 'D', regex: /(?:^|[^A-Za-z])D(?:\s*大?三?和弦|\s*→|\s*-|\s*\/|(?=$|\s|[，。！？、]))/i },
]

export function resolveChordDiagramForConsultation(item: Pick<AiConsultation, 'question' | 'answer'>): ChordDiagramSpec | null {
  const tip = item.answer.chordOrFretTip
  const explicitChordRaw = tip?.chordName?.trim()
  if (explicitChordRaw) {
    const exactKey = Object.keys(STANDARD_CHORD_LIBRARY).find(
      (k) => k.toLowerCase() === explicitChordRaw.replace(/和弦.*$/, '').trim().toLowerCase(),
    )
    if (exactKey) {
      const preset = STANDARD_CHORD_LIBRARY[exactKey]
      const customFrets = parseSixStringFrets(tip?.frets)
      return {
        ...preset,
        title: tip?.title || preset.title,
        frets: customFrets ?? preset.frets,
        fingerHint: tip?.fingerHint || preset.fingerHint,
      }
    }
  }

  const customFrets = parseSixStringFrets(tip?.frets)
  if (customFrets) {
    const matchedPreset = Object.values(STANDARD_CHORD_LIBRARY).find(
      (spec) => spec.frets.every((v, idx) => v === customFrets[idx]),
    )
    if (matchedPreset) {
      return {
        ...matchedPreset,
        title: tip?.title || matchedPreset.title,
        fingerHint: tip?.fingerHint || matchedPreset.fingerHint,
      }
    }
    return {
      chordName: explicitChordRaw || '指板图示',
      title: tip?.title || `${explicitChordRaw || '推荐按弦'} 指板点位（${tip?.frets}）`,
      frets: customFrets,
      fingers: [0, 0, 0, 0, 0, 0],
      fingerHint: tip?.fingerHint || '对照六根琴弦点位慢速按稳，指尖垂直立在品丝内侧。',
    }
  }

  const corpus = [
    tip?.chordName ?? '',
    tip?.title ?? '',
    item.question,
    item.answer.summary,
    ...item.answer.steps,
  ].join(' ')

  for (const { key, regex } of CHORD_NAME_MATCHERS) {
    if (regex.test(corpus)) {
      const preset = STANDARD_CHORD_LIBRARY[key]
      return {
        ...preset,
        title: tip?.title || preset.title,
        fingerHint: tip?.fingerHint || preset.fingerHint,
      }
    }
  }

  return null
}
