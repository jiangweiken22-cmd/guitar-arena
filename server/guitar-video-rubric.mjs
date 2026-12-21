/**
 * 吉他 / 贝司 / 电吉他（兼含古典吉他与尤克里里）弹奏视频 AI 评价体系框架 (v8.6)。
 *
 * 供 server/routes-kimi-review.mjs（同步代理）与 server/video-jobs.mjs（持久异步任务）共用，
 * 同时向后兼容历史上仅包含 { summary, strengths, improvements } 的点评结构。
 */

export const VIDEO_INSTRUMENT_META = Object.freeze({
  acoustic_guitar: Object.freeze({
    id: 'acoustic_guitar',
    zh: '民谣/指弹吉他',
    en: 'Acoustic / Fingerstyle Guitar',
    emoji: '🎸',
    focus: '和弦转换连贯、左手指尖立起不闷邻弦、右手扫弦/分解均匀度',
  }),
  classical_guitar: Object.freeze({
    id: 'classical_guitar',
    zh: '古典吉他',
    en: 'Classical Guitar',
    emoji: '🎼',
    focus: '持琴约 45° 稳定、左手拇指居中支撑、右手 pima 交替拨弦音色饱满',
  }),
  electric_guitar: Object.freeze({
    id: 'electric_guitar',
    zh: '电吉他',
    en: 'Electric Guitar',
    emoji: '⚡',
    focus: '左手护弦防杂音、拨片角度与失真/清音干净度、推弦与揉弦音准',
  }),
  bass: Object.freeze({
    id: 'bass',
    zh: '电贝司',
    en: 'Electric Bass',
    emoji: '🔊',
    focus: '左右手护弦消音、左手一指一品、右手轮指均匀与低频律动稳度',
  }),
  ukulele: Object.freeze({
    id: 'ukulele',
    zh: '尤克里里',
    en: 'Ukulele',
    emoji: '🌴',
    focus: '轻扫不刮品、和弦指法简洁、节奏同步轻快',
  }),
  unknown: Object.freeze({
    id: 'unknown',
    zh: '未识别弦乐',
    en: 'Unrecognized / No Valid Play',
    emoji: '🎵',
    focus: '未检测到有效弹奏',
  }),
})

export const VIDEO_INSTRUMENT_KEYS = Object.freeze(Object.keys(VIDEO_INSTRUMENT_META))

export const VIDEO_PLAY_GRADES = Object.freeze(['effective_play', 'no_play', 'not_string'])

export const VIDEO_RUBRIC_DIMENSIONS = Object.freeze([
  Object.freeze({
    key: 'posture_hands',
    zh: '持琴与手型',
    en: 'Posture & Hands',
    desc: '持琴角度 / 左手拇指位 / 指尖立起不闷邻弦 / 右手发力点',
  }),
  Object.freeze({
    key: 'intonation',
    zh: '音准',
    en: 'Intonation',
    desc: '单音、和弦、推弦、揉弦落点准确度',
  }),
  Object.freeze({
    key: 'rhythm_groove',
    zh: '节奏律动',
    en: 'Rhythm & Groove',
    desc: '节拍稳定性 / 轻重拍 / 扫弦或低频 Groove 均匀度',
  }),
  Object.freeze({
    key: 'tone_clean',
    zh: '音色干净度',
    en: 'Tone & Cleanliness',
    desc: '杂音、打品、失真毛刺 / 护弦消音与制音执行',
  }),
  Object.freeze({
    key: 'fluency',
    zh: '连贯性',
    en: 'Fluency',
    desc: '和弦与把位转换 / 段落衔接不断裂',
  }),
])

export const VIDEO_RUBRIC_DIMENSION_KEYS = Object.freeze(VIDEO_RUBRIC_DIMENSIONS.map((d) => d.key))
const VIDEO_INSTRUMENT_SET = new Set(VIDEO_INSTRUMENT_KEYS)
const VIDEO_PLAY_GRADE_SET = new Set(VIDEO_PLAY_GRADES)
const VIDEO_DIMENSION_SET = new Set(VIDEO_RUBRIC_DIMENSION_KEYS)

/** 阵营/主修偏好 → 参考描述（仅供背景参考，严禁覆盖视频实际画面与声音）。 */
export const FACTION_REFERENCE_META = Object.freeze({
  fingerstyle: Object.freeze({ label: '指弹秘境（民谣/指弹吉他）', instrument: 'acoustic_guitar' }),
  strum_vocal: Object.freeze({ label: '弹唱星谣（民谣弹唱吉他）', instrument: 'acoustic_guitar' }),
  classical: Object.freeze({ label: '古典圣殿（古典吉他）', instrument: 'classical_guitar' }),
  electric: Object.freeze({ label: '电音摇滚盟（电吉他）', instrument: 'electric_guitar' }),
  bass: Object.freeze({ label: '低音律动社（电贝司）', instrument: 'bass' }),
  ukulele: Object.freeze({ label: '尤克阳光岛（尤克里里）', instrument: 'ukulele' }),
  acoustic_guitar: Object.freeze({ label: '民谣/指弹吉他', instrument: 'acoustic_guitar' }),
  classical_guitar: Object.freeze({ label: '古典吉他', instrument: 'classical_guitar' }),
  electric_guitar: Object.freeze({ label: '电吉他', instrument: 'electric_guitar' }),
})

const REVIEW_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'detail'],
  properties: {
    title: { type: 'string' },
    detail: { type: 'string' },
  },
}

const RUBRIC_DIMENSION_ITEM_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['key', 'score', 'label'],
  properties: {
    key: { type: 'string', enum: [...VIDEO_RUBRIC_DIMENSION_KEYS] },
    score: { type: 'integer', minimum: 1, maximum: 5 },
    label: { type: 'string' },
  },
}

const TOMORROW_DRILL_SCHEMA = {
  anyOf: [
    {
      type: 'object',
      additionalProperties: false,
      required: ['bpm', 'durationMin', 'drill'],
      properties: {
        bpm: { type: 'integer', minimum: 40, maximum: 200 },
        durationMin: { type: 'integer', minimum: 1, maximum: 15 },
        drill: { type: 'string' },
      },
    },
    { type: 'null' },
  ],
}

/**
 * 向后兼容 JSON Schema：
 * required 仍只要求 summary / strengths / improvements，同时引导模型输出完整的
 * instrument / playGrade / isValidPlay / overallScore / dimensions / tomorrowDrill 教学框架字段。
 */
export const GUITAR_VIDEO_REVIEW_SCHEMA = {
  type: 'object',
  additionalProperties: false,
  required: ['summary', 'strengths', 'improvements'],
  properties: {
    summary: { type: 'string' },
    strengths: { type: 'array', minItems: 0, maxItems: 4, items: REVIEW_ITEM_SCHEMA },
    improvements: { type: 'array', minItems: 0, maxItems: 4, items: REVIEW_ITEM_SCHEMA },
    instrument: { type: 'string', enum: [...VIDEO_INSTRUMENT_KEYS] },
    playGrade: { type: 'string', enum: [...VIDEO_PLAY_GRADES] },
    isValidPlay: { type: 'boolean' },
    overallScore: { anyOf: [{ type: 'integer', minimum: 0, maximum: 100 }, { type: 'null' }] },
    dimensions: { type: 'array', minItems: 0, maxItems: 5, items: RUBRIC_DIMENSION_ITEM_SCHEMA },
    tomorrowDrill: TOMORROW_DRILL_SCHEMA,
  },
}

export const GUITAR_VIDEO_REVIEW_SYSTEM_PROMPT = [
  '你是一位专业的吉他 / 贝司 / 电吉他（兼含古典吉他与尤克里里）陪练点评老师，用中文点评，温柔具体、专业诚实。',
  '',
  '【第一步：音画双证据判定乐器与有效弹奏】',
  '请同时结合画面与声音判定 instrument（6 选 1）与 playGrade（3 选 1）：',
  '- acoustic_guitar（民谣/指弹吉他）：重点看和弦转换连贯、左手指尖立起不闷邻弦、右手扫弦/分解均匀度；',
  '- classical_guitar（古典吉他）：重点看持琴约 45° 稳定、左手拇指居中支撑、右手 pima 交替拨弦音色饱满；',
  '- electric_guitar（电吉他）：重点看左手护弦防杂音、拨片角度与失真/清音干净度、推弦与揉弦音准；',
  '- bass（电贝司）：重点看左右手护弦消音、左手一指一品、右手轮指均匀与低频律动稳度；',
  '- ukulele（尤克里里）：重点看轻扫不刮品、和弦指法简洁、节奏同步轻快；',
  '- unknown（未识别弦乐 / 未检测到有效弹奏）：画面未见弦乐按弦/拨弦且无稳定乐器音色。',
  '',
  'playGrade 分级与防幻觉底线：',
  '- effective_play：画面或声音中可明确确认有效吉他/贝司/尤克里里弹奏（isValidPlay = true）；',
  '- no_play：静止画面、聊天、调音试拍或环境音无有效弹奏（isValidPlay = false）；',
  '- not_string：非吉他/贝司/尤克里里弹奏（如钢琴、纯人声清唱、其他无关视频，isValidPlay = false）。',
  '当未见按弦/拨弦动作且无稳定乐器音色时，必须诚实返回 isValidPlay: false、playGrade: "no_play" 或 "not_string"、overallScore: null、dimensions: []、strengths: []，并在 summary 中诚实说明“未检测到有效弹奏”，绝不编造表扬！',
  '',
  '【第二步：通用 5 维核心教学评价模型（仅 effective_play 填写）】',
  'dimensions 为 5 项数组，每项含 { key, score, label }（score 为 1..5 整数，label <= 12 字简短观察标签）：',
  '1. posture_hands（持琴与手型）：持琴角度 / 左手拇指位 / 指尖立起不闷邻弦 / 右手发力点',
  '2. intonation（音准）：单音、和弦、推弦、揉弦落点准确度',
  '3. rhythm_groove（节奏律动）：节拍稳定性 / 轻重拍 / 扫弦或低频 Groove 均匀度',
  '4. tone_clean（音色干净度）：杂音、打品、失真毛刺 / 护弦消音与制音执行',
  '5. fluency（连贯性）：和弦与把位转换 / 段落衔接不断裂',
  'overallScore 为 0..100 整数（仅有效弹奏给出，综合以上 5 维表现）。',
  '',
  '【六条点评严规】',
  '1. 只写音画可观测事实，没看到没听到的严禁编造；看不清或无法判断的方面直接略过不提，也不向学员解释为什么没提；',
  '2. 禁用空洞套话：严禁使用“很棒”“继续加油”“潜力无限”“有天赋”“完美”等敷衍词汇；',
  '3. summary 控制在 45 字以内，温暖具体，先点出看到或听到的真实细节再给出鼓励；',
  '4. strengths（1–2 条，必须带 0:08 这类 mm:ss 时间点 + 具体现象）与 improvements（1–2 条，必须带 0:15 这类 mm:ss 时间点 + 动词开头且不超过 20 字的可执行动作指令）；',
  '5. tomorrowDrill 给出明日 3–5 分钟微练习建议：{ bpm (40..200), durationMin (1..15), drill }，例如 60 BPM · 4 分钟 · 四分音符护弦轮拨；',
  '6. isValidPlay = false 时诚实返回 playGrade ("no_play" | "not_string")、overallScore: null、dimensions: []、strengths: []，绝不瞎夸；评语里不要出现"音高""音频""指标""无法读取/识别/听到"这类技术词，只讲学员的弹奏表现和改进方法。',
  '',
  '只返回符合要求的 JSON。',
].join('\n')

/** 点评用户文本（同步代理与持久任务 worker 共用，口径必须一致）。 */
export function buildReviewUserText({ scoreTitle, skillNames = [], metrics = null, activeFaction = null } = {}) {
  const factionKey = typeof activeFaction === 'string' ? activeFaction.trim() : ''
  const factionMeta = factionKey ? FACTION_REFERENCE_META[factionKey] : null
  const factionLabel = factionMeta?.label ?? (factionKey || null)

  return [
    `曲名：《${scoreTitle || '（未知曲名）'}》`,
    ...(factionLabel
      ? [`学员主修阵营参考：${factionLabel}（仅供参考背景，乐器识别务必以视频实际画面和声音为准——例如主修民谣但视频中弹奏的是电贝司时，请准确识别为 bass 电贝司并按电贝司标准评价）`]
      : []),
    ...(skillNames.length ? [`学员当前正在练习的技巧：${skillNames.join('、')}（点评请优先围绕这些技巧观察与指导）`] : []),
    /* 没有本地分析数据时绝口不提——提了模型就会在评语里解释"读不了音高"(2026-09-14 用户反馈) */
    ...(metrics ? [`内部参考数据（仅供你自己判断，评语中不要引用"数据/指标"这些字眼）：${JSON.stringify(metrics)}`] : []),
    '请观看并聆听这段学员的练习视频做专业点评：先判定乐器类型与是否有效弹奏，再给出 5 维评估、带 mm:ss 时间点的具体表扬与可执行改进，以及明日 3–5 分钟微练习建议。',
  ].join('\n')
}

function clampInt(value, min, max) {
  const num = typeof value === 'number' ? value : typeof value === 'string' && value.trim() !== '' ? Number(value) : NaN
  if (!Number.isFinite(num)) return null
  return Math.max(min, Math.min(max, Math.round(num)))
}

function sanitizeEntries(value) {
  if (!Array.isArray(value)) return []
  return value.flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const title = typeof item.title === 'string' ? item.title.trim() : ''
    const detail = typeof item.detail === 'string' ? item.detail.trim() : ''
    return title && detail ? [{ title, detail }] : []
  })
}

function sanitizeDimensions(value) {
  if (!Array.isArray(value)) return []
  const seen = new Set()
  const out = []
  for (const item of value) {
    if (!item || typeof item !== 'object') continue
    const rawKey = typeof item.key === 'string' ? item.key.trim() : ''
    if (!VIDEO_DIMENSION_SET.has(rawKey) || seen.has(rawKey)) continue
    const score = clampInt(item.score, 1, 5)
    const rawLabel = typeof item.label === 'string' ? item.label.trim() : ''
    if (score === null || !rawLabel) continue
    seen.add(rawKey)
    out.push({ key: rawKey, score, label: rawLabel.slice(0, 16) })
  }
  return out
}

function sanitizeTomorrowDrill(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const drill = typeof value.drill === 'string' ? value.drill.trim() : ''
  if (!drill) return null
  const bpm = clampInt(value.bpm, 40, 200) ?? 60
  const durationMin = clampInt(value.durationMin ?? value.minutes, 1, 15) ?? 4
  return { bpm, durationMin, drill: drill.slice(0, 60) }
}

/**
 * 清洗并校验 AI 视频点评输出（与前端 sanitizeK3Review 严格同口径）：
 * - 结构不合格或 summary 为空一律返回 null，绝不编造评语；
 * - 100% 向后兼容旧版极简 JSON { summary, strengths, improvements }；
 * - 若返回了完整评价框架字段，严格钳制数值边界并强制防幻觉：
 *   当 isValidPlay === false 或 playGrade === 'no_play' | 'not_string' 时，
 *   强制 isValidPlay = false、overallScore = null、dimensions = []、strengths = []。
 */
export function sanitizeGuitarVideoReview(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null
  const candidate = input
  if (typeof candidate.summary !== 'string' || !candidate.summary.trim()) return null

  const summary = candidate.summary.trim()
  const strengths = sanitizeEntries(candidate.strengths)
  const improvements = sanitizeEntries(candidate.improvements)

  const hasRubricFields = (
    'instrument' in candidate ||
    'playGrade' in candidate ||
    'isValidPlay' in candidate ||
    'overallScore' in candidate ||
    'dimensions' in candidate ||
    'tomorrowDrill' in candidate
  )

  if (!hasRubricFields) {
    return { summary, strengths, improvements }
  }

  const rawInstrument = typeof candidate.instrument === 'string' ? candidate.instrument.trim() : ''
  let instrument = VIDEO_INSTRUMENT_SET.has(rawInstrument) ? rawInstrument : undefined

  const rawGrade = typeof candidate.playGrade === 'string' ? candidate.playGrade.trim() : ''
  let playGrade = VIDEO_PLAY_GRADE_SET.has(rawGrade) ? rawGrade : undefined

  const invalidByFlag = candidate.isValidPlay === false
  const invalidByGrade = playGrade === 'no_play' || playGrade === 'not_string'
  const isInvalidPlay = invalidByFlag || invalidByGrade

  if (isInvalidPlay) {
    playGrade = invalidByGrade ? playGrade : 'no_play'
    if (playGrade === 'not_string' || !instrument) {
      instrument = 'unknown'
    }
    return {
      summary,
      strengths: [],
      improvements,
      instrument,
      playGrade,
      isValidPlay: false,
      overallScore: null,
      dimensions: [],
      ...(candidate.tomorrowDrill !== undefined ? { tomorrowDrill: null } : {}),
    }
  }

  const result = { summary, strengths, improvements }
  if (instrument) result.instrument = instrument
  if (playGrade) result.playGrade = playGrade
  if (typeof candidate.isValidPlay === 'boolean') {
    result.isValidPlay = candidate.isValidPlay
  } else if (playGrade === 'effective_play') {
    result.isValidPlay = true
  }

  if (candidate.overallScore === null) {
    result.overallScore = null
  } else if (candidate.overallScore !== undefined) {
    const score = clampInt(candidate.overallScore, 0, 100)
    if (score !== null) result.overallScore = score
  }

  if (Array.isArray(candidate.dimensions)) {
    result.dimensions = sanitizeDimensions(candidate.dimensions)
  }

  if (candidate.tomorrowDrill === null) {
    result.tomorrowDrill = null
  } else if (candidate.tomorrowDrill !== undefined) {
    const drill = sanitizeTomorrowDrill(candidate.tomorrowDrill)
    if (drill) result.tomorrowDrill = drill
  }

  return result
}
