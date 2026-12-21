/**
 * 在线 AI 吉他咨询问答 + 老师端记录与远程教学微处方 (v8)。
 * - 学员端随时提问指法、和弦、看谱、扫弦、节拍与调音问题，自动注入当前曲目/时长/技巧/阵营上下文；
 * - 优先调用百炼快速问答模型(ai.tutorModel，默认 qwen3.8-flash)；
 * - 遇到 KimiError(本地离线无 Key / 超时 / 限流 / 暂停)时优雅回退到内置少儿吉他专家知识库(ai_source='fallback')；
 * - 支持一键升级求助绑定老师，老师端严格按师生授权隔离查看并可回复微处方任务(直接落库 assignments)。
 */

import crypto from 'node:crypto'
import { nowIso } from './db.mjs'
import { readJson, requireRole, requireUser, rolesOf, sendJson } from './http.mjs'
import { KimiError, callAiJson, kimiConfig } from './kimi.mjs'
import { getEffectiveValue } from './config-center.mjs'
import { localDateInZone } from './routes-practice.mjs'
import { CONFIRM_SCORES_PER_TIER, SKILLS, maxTier, selfTierForConfirmCount } from './skills-catalog.mjs'

const NO_STORE = { 'cache-control': 'no-store' }
const VALID_TOPICS = ['chord', 'rhythm', 'finger', 'tab', 'tuning', 'general']
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const DEFAULT_TIMEZONE = 'Asia/Shanghai'

const FACTION_LABELS = {
  fingerstyle: '指弹秘境',
  strum_vocal: '弹唱星谣',
  classical: '古典圣殿',
  ukulele: '尤克阳光岛',
  bass: '低音律动社',
  electric: '电音摇滚盟',
}

const TUTOR_RESPONSE_SCHEMA = {
  type: 'object',
  properties: {
    summary: { type: 'string' },
    steps: { type: 'array', items: { type: 'string' } },
    chordOrFretTip: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        chordName: { type: 'string' },
        frets: { type: 'string' },
        fingerHint: { type: 'string' },
      },
      required: ['title', 'chordName', 'frets', 'fingerHint'],
    },
    practiceMicroDrill: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        minutes: { type: 'integer' },
        bpm: { type: 'integer' },
      },
      required: ['title', 'minutes', 'bpm'],
    },
    encouragement: { type: 'string' },
  },
  required: ['summary', 'steps', 'chordOrFretTip', 'practiceMicroDrill', 'encouragement'],
}

export function ensureAiTutorSchema(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS ai_guitar_consultations(
      id TEXT PRIMARY KEY,
      user_id TEXT NOT NULL,
      question TEXT NOT NULL,
      topic TEXT NOT NULL DEFAULT 'general',
      context_json TEXT NOT NULL DEFAULT '{}',
      answer_json TEXT NOT NULL,
      model TEXT NOT NULL,
      ai_source TEXT NOT NULL DEFAULT 'live',
      escalated_to_teacher INTEGER NOT NULL DEFAULT 0,
      teacher_note TEXT,
      teacher_id TEXT,
      teacher_noted_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_ai_consult_user ON ai_guitar_consultations(user_id, created_at DESC);
  `)
}

function safeJsonParse(raw, fallback) {
  if (!raw || typeof raw !== 'string') return fallback
  try {
    return JSON.parse(raw)
  } catch {
    return fallback
  }
}

function inferTopic(question) {
  const q = String(question ?? '')
  if (/调音|音准|弦松|弦紧|标准音|EADGBE/i.test(q)) return 'tuning'
  if (/六线谱|看谱|识谱|谱子|数字|品格|TAB/i.test(q)) return 'tab'
  if (/扫弦|节拍|拍子|节奏|切音|快慢|BPM/i.test(q)) return 'rhythm'
  if (/换和弦|和弦|按不响|杂音|打品|\b(?:Am|Em|Dm|C|G|D|F|A|E)\b/i.test(q)) return 'chord'
  if (/手疼|指尖|手指|跨度|大拇指|按弦|指法|左手|右手/i.test(q)) return 'finger'
  return 'general'
}

function collectLearnerContext(db, userId) {
  const currentScore = db.prepare(
    'SELECT id, title, score_key AS scoreKey FROM scores WHERE user_id = ? AND is_current = 1 AND deleted_at IS NULL',
  ).get(userId) ?? null

  const totalSeconds = Number(
    db.prepare('SELECT COALESCE(SUM(seconds), 0) AS s FROM practice_sessions WHERE user_id = ?').get(userId)?.s ?? 0,
  )
  const totalPracticeMinutes = Math.floor(totalSeconds / 60)

  const ratedSkills = []
  for (const skill of SKILLS) {
    const teacherRow = db.prepare(
      'SELECT tier FROM ratings WHERE student_id = ? AND technique_id = ? ORDER BY rated_at DESC LIMIT 1',
    ).get(userId, skill.id)
    const confirmedCount = Number(
      db.prepare(`
        SELECT COUNT(DISTINCT score_id) AS n FROM skill_evidence
        WHERE user_id = ? AND technique_id = ? AND evidence_type = 'kimi-video' AND stage = 'confirmed' AND score_id IS NOT NULL
      `).get(userId, skill.id)?.n ?? 0,
    )
    const selfTier = confirmedCount >= CONFIRM_SCORES_PER_TIER ? selfTierForConfirmCount(confirmedCount) : null
    const tier = maxTier(teacherRow?.tier ?? null, selfTier)
    if (tier) {
      ratedSkills.push({ id: skill.id, name: skill.name, tier })
    }
  }

  let faction = 'fingerstyle'
  try {
    const row = db.prepare('SELECT faction FROM learner_faction_profiles WHERE user_id = ?').get(userId)
    if (row?.faction) faction = row.faction
  } catch {
    // learner_faction_profiles 尚未初始化时使用默认阵营
  }

  return {
    currentScore: currentScore ? { id: currentScore.id, title: currentScore.title, scoreKey: currentScore.scoreKey } : null,
    totalPracticeMinutes,
    ratedSkills,
    faction,
    factionName: FACTION_LABELS[faction] ?? '指弹秘境',
  }
}

export function buildFallbackTutorAnswer(question, topic, context = {}) {
  const q = String(question ?? '')
  const scoreHint = context?.currentScore?.title ? `结合你正在练的《${context.currentScore.title}》，` : ''

  if (/换和弦|转换/.test(q)) {
    return {
      summary: `${scoreHint}换和弦卡顿是因为手指还在“排队逐个找位置”，只要练好保留指和空中预备就能顺滑连起来！`,
      steps: [
        '先找两个和弦之间的“共同手指”（保留指）或移动最短的引导指，换和弦时先定住它。',
        '不弹右手，只做左手两个和弦“抬起 1 厘米 → 同时落下”的无声慢动作 10 次。',
        '打开节拍器调到 55 BPM，第 1 拍只扫一下，利用第 2、3、4 拍提前在空中摆好下一个和弦手型。',
      ],
      chordOrFretTip: {
        title: 'C → Am 黄金保留指窍门',
        chordName: 'C ↔ Am',
        frets: 'C(x32010) → Am(x02210)',
        fingerHint: '食指(2弦1品)与中指(4弦2品)全程不用离开琴弦，只把无名指从5弦3品挪到3弦2品即可！',
      },
      practiceMicroDrill: {
        title: '双和弦空中同步落指微练习',
        minutes: 5,
        bpm: 56,
      },
      encouragement: '所有吉他高手都经历过换和弦慢的阶段，每天练 5 分钟无声落指，三天后你的小手就会长出肌肉记忆啦！',
    }
  }

  if (/F和弦|横按/.test(q)) {
    return {
      summary: `${scoreHint}大横按或 F 和弦按不响不需要靠蛮力死捏，关键是食指侧刃发力与左手手肘微收！`,
      steps: [
        '初学阶段可以先用小横按简化版 Fmaj7（食指只按 2 弦 1 品或同时轻压 1、2 弦），先把歌连起来。',
        '练习横按时，把食指稍微向琴头方向侧转一点，用骨感更清晰的食指侧面贴紧品丝后方 2 毫米处。',
        '左手大拇指放在琴颈背面正中偏下，手肘轻轻往身体内侧收拢，借手臂后拉的巧劲代替虎口死夹。',
      ],
      chordOrFretTip: {
        title: '少儿友好的简化 Fmaj7 按法',
        chordName: 'Fmaj7',
        frets: 'xx3210',
        fingerHint: '食指立起按2弦1品、中指按3弦2品、无名指按4弦3品，从4弦往下弹，声音温暖又省力！',
      },
      practiceMicroDrill: {
        title: '靠近品丝轻巧按响单弦与小F练习',
        minutes: 5,
        bpm: 60,
      },
      encouragement: '保护小手指最重要，先用巧劲把简化版弹得清脆好听，手掌力量长大了大横按自然水到渠成！',
    }
  }

  if (/按不响|杂音|打品|闷/.test(q) || topic === 'chord') {
    const chordMatch = q.match(/\b(Am|Em|Dm|C|G|D|A|E)\b/i)?.[1] ?? 'C'
    return {
      summary: `${scoreHint}琴弦按不响或有滋滋打品声，90% 是因为指尖离金属品丝太远，或者指肚不小心碰到了相邻琴弦。`,
      steps: [
        '检查左手第一指关节是否立起来像“搭一座小拱桥”，用指尖最前端垂直立在琴弦上。',
        '把按弦位置往右微移，紧贴金属品丝左侧 1~2 毫米（不要压到金属条正上方），这样只需一半力气就能按实。',
        '右手从 5 弦到 1 弦一根一根慢拨“排雷”，听到哪根闷音就微调立起旁边那根手指。',
      ],
      chordOrFretTip: {
        title: `${chordMatch.toUpperCase()} 和弦立指清音检查`,
        chordName: chordMatch.toUpperCase(),
        frets: chordMatch.toUpperCase() === 'G' ? '320003' : 'x32010',
        fingerHint: '左手虎口与琴颈下沿留出一颗小葡萄的空隙，不要把琴颈死死贴在掌心，手指立马就能立圆啦！',
      },
      practiceMicroDrill: {
        title: '单根琴弦逐弦清音排雷练习',
        minutes: 4,
        bpm: 60,
      },
      encouragement: '听到第一声清亮干净的和弦共鸣超有成就感，搭好“小拱桥”，你马上就能弹出来！',
    }
  }

  if (/手疼|指尖|痛|起茧|手酸/.test(q) || topic === 'finger') {
    return {
      summary: `${scoreHint}刚开始练琴指尖有点红印或微酸很正常，但一定要学会“少食多餐”科学放松，绝不硬撑！`,
      steps: [
        '每次连续按弦不超过 5~8 分钟，感觉指尖发烫就停下来甩甩手，改练右手空弦拨弦或打节拍。',
        '按弦不是越用力越好：先轻轻搭在弦上，一点点加力直到刚好能弹响，记住这个“最小省力点”。',
        '确认大拇指没有翻过琴颈用力抠，肩膀自然下沉不耸肩。',
      ],
      chordOrFretTip: {
        title: '零指痛右手空弦与轻压热身',
        chordName: 'Em (最省力双指和弦)',
        frets: '022000',
        fingerHint: '只用中指和无名指轻轻贴在5弦2品、4弦2品品丝旁，其余四根全是空弦，轻松弹出饱满和声！',
      },
      practiceMicroDrill: {
        title: '最小力度按响测试 + 空弦交替休息',
        minutes: 4,
        bpm: 64,
      },
      encouragement: '温柔对待自己的小手指，每天坚持短时轻松练习，很快指尖就会长出保护小软垫啦！',
    }
  }

  if (/六线谱|看谱|识谱|数字|品格|tab/i.test(q) || topic === 'tab') {
    return {
      summary: `${scoreHint}六线谱就像把吉他平放在腿上低头看：最上面那条线是最细的 1 弦，线上的数字代表左手按第几品！`,
      steps: [
        '先记口诀：“上细下粗”——谱面最上面第 1 线对应最下面最细的 1 弦，最下面第 6 线对应最上面最粗的 6 弦。',
        '看线上的数字：写着“0”表示左手不按直接弹空弦；写着“3”表示左手按在这根弦的第 3 品格里。',
        '数字上下对齐叠在一起代表同时弹响（和弦或双音），从左往右依次排开代表按节拍先后弹单音。',
      ],
      chordOrFretTip: {
        title: '六线谱数字速读对照口诀',
        chordName: 'TAB 1-6弦定位',
        frets: '1弦0品 / 1弦1品 / 1弦3品',
        fingerHint: '先在 1 弦上找准 0(Mi) - 1(Fa) - 3(Sol) 三个音，边唱音名边弹，1 分钟就能读懂六线谱！',
      },
      practiceMicroDrill: {
        title: '1弦 0-1-3 品指板寻宝慢速视奏',
        minutes: 5,
        bpm: 60,
      },
      encouragement: '六线谱是全世界吉他手最直观的密码图，掌握“线上看弦、数字看品”，任何喜欢的歌都能慢慢弹出来！',
    }
  }

  if (/扫弦|节奏|拍子|节拍|切音|快慢/i.test(q) || topic === 'rhythm') {
    return {
      summary: `${scoreHint}扫弦好听的秘诀是“手腕像甩水珠一样放松”，而且右手上下摆动像钟摆一样匀速不停！`,
      steps: [
        '左手先轻轻虚捂在全部琴弦上做“闷音制音”（发出嚓嚓鼓点声），专心找右手律动。',
        '把右手手腕放松，像刚洗完手轻轻甩掉指尖水珠，下扫擦过弦面表层，不要把手指深深插进琴弦缝里。',
        '嘴里大声数“1 哒 2 哒 3 哒 4 哒”，数字往下扫、“哒”往上带（空挥不碰弦也保持钟摆动作）。',
      ],
      chordOrFretTip: {
        title: '万能民谣摇滚律动型',
        chordName: 'Em → G 律动扫弦',
        frets: '下 - 下上 - 上下上',
        fingerHint: '第3拍的“下”做空挥假动作（手往下走但不碰弦），手腕钟摆不断，节奏瞬间稳如鼓手！',
      },
      practiceMicroDrill: {
        title: '闷音嚓嚓鼓点口数节拍练习',
        minutes: 5,
        bpm: 68,
      },
      encouragement: '敢把拍子大声数出来的同学节奏感进步最快，跟着节拍器摇摆起来吧！',
    }
  }

  if (/调音|音不准|音准/i.test(q) || topic === 'tuning') {
    return {
      summary: `${scoreHint}每次练琴前花 1 分钟调准六根弦（6→1弦依次为 E-A-D-G-B-E），耳朵音感才会越练越准哦！`,
      steps: [
        '在安静房间里，从最粗的 6 弦开始一根根拨响，确认调音器显示的字母与目标弦一致（6E 5A 4D 3G 2B 1E）。',
        '拧弦钮时遵循“宁慢勿急、由低往高调”：每次只拧八分之一圈，边拨弦听声音变化边拧，防止拧断1弦。',
        '全部调绿后，再从 6 弦到 1 弦快速复查一遍，新琴弦拉伸后复查一次就稳稳锁住音高啦。',
      ],
      chordOrFretTip: {
        title: '标准六弦音名记忆口诀',
        chordName: 'E A D G B E (6→1弦)',
        frets: '0 0 0 0 0 0',
        fingerHint: '调完音轻轻扫一下 Em 和弦(022000)，听起来和谐好听就说明调音大功告成！',
      },
      practiceMicroDrill: {
        title: '六根空弦标准音听辨与校音',
        minutes: 3,
        bpm: 60,
      },
      encouragement: '会自己调音是成为独立小乐手的第一枚勋章，慢慢拧、仔细听，你做得超棒！',
    }
  }

  return {
    summary: `${scoreHint}练好吉他的黄金法则是“拆成小块、放慢速度、先求干净再加速”，每次解决一个小难点就是大胜利！`,
    steps: [
      '把今天觉得最难的 1~2 小节单独圈出来，不要每次都从头弹到尾在老地方卡壳。',
      '把速度降到平时的一半，确保每个音都按实弹清、肩膀和手腕自然放松。',
      '连续弹对 3 遍不出错后，再把节拍器往上加 4 BPM，像闯关一样稳步提速。',
    ],
    chordOrFretTip: {
      title: '基础手指独立热身爬格简化版',
      chordName: '1弦 1-2-3-4 品慢速定音',
      frets: '1 - 2 - 3 - 4 品',
      fingerHint: '食指按完1品先保留在弦上，中指再按2品，培养手指稳定贴近指板的好习惯！',
    },
    practiceMicroDrill: {
      title: '难点两小节慢速三连胜挑战',
      minutes: 5,
      bpm: 60,
    },
    encouragement: '每天进步一点点，你的精灵伙伴和指导老师都在见证你的琴技闪闪发光！',
  }
}

function normalizeTutorAnswer(raw, question, topic, context) {
  const fallback = buildFallbackTutorAnswer(question, topic, context)
  if (!raw || typeof raw !== 'object') return fallback
  const summary = String(raw.summary ?? '').trim() || fallback.summary
  const rawSteps = Array.isArray(raw.steps)
    ? raw.steps.map((s) => String(s ?? '').trim()).filter(Boolean).slice(0, 5)
    : []
  const steps = rawSteps.length >= 2 ? rawSteps : fallback.steps

  const tip = raw.chordOrFretTip && typeof raw.chordOrFretTip === 'object' ? raw.chordOrFretTip : {}
  const chordOrFretTip = {
    title: String(tip.title ?? '').trim() || fallback.chordOrFretTip.title,
    chordName: String(tip.chordName ?? '').trim() || fallback.chordOrFretTip.chordName,
    frets: String(tip.frets ?? '').trim() || fallback.chordOrFretTip.frets,
    fingerHint: String(tip.fingerHint ?? '').trim() || fallback.chordOrFretTip.fingerHint,
  }

  const drill = raw.practiceMicroDrill && typeof raw.practiceMicroDrill === 'object' ? raw.practiceMicroDrill : {}
  const rawMinutes = Number(drill.minutes)
  const rawBpm = Number(drill.bpm)
  const practiceMicroDrill = {
    title: String(drill.title ?? '').trim() || fallback.practiceMicroDrill.title,
    minutes: Number.isFinite(rawMinutes) ? Math.max(1, Math.min(30, Math.round(rawMinutes))) : fallback.practiceMicroDrill.minutes,
    bpm: Number.isFinite(rawBpm) ? Math.max(40, Math.min(180, Math.round(rawBpm))) : fallback.practiceMicroDrill.bpm,
  }

  const encouragement = String(raw.encouragement ?? '').trim() || fallback.encouragement
  return { summary, steps, chordOrFretTip, practiceMicroDrill, encouragement }
}

export function consultationView(row) {
  return {
    id: row.id,
    userId: row.user_id,
    question: row.question,
    topic: row.topic,
    context: safeJsonParse(row.context_json, {}),
    answer: safeJsonParse(row.answer_json, {}),
    model: row.model,
    aiSource: row.ai_source,
    escalatedToTeacher: Boolean(row.escalated_to_teacher),
    teacherNote: row.teacher_note ?? null,
    teacherId: row.teacher_id ?? null,
    teacherNotedAt: row.teacher_noted_at ?? null,
    createdAt: row.created_at,
  }
}

/* ── 师生权限校验(严格对齐 routes-teacher.mjs P9 授权契约) ── */

function hasActiveTeacherRelation(db, teacherId, studentId) {
  return Boolean(
    db.prepare(
      "SELECT 1 FROM teacher_students WHERE teacher_id = ? AND student_id = ? AND status = 'active' AND revoked_at IS NULL",
    ).get(teacherId, studentId),
  )
}

function findActiveStudent(db, studentId) {
  return db.prepare(`
    SELECT u.* FROM users u
    JOIN user_roles r ON r.user_id = u.id AND r.role = 'learner'
    JOIN learner_profiles lp ON lp.user_id = u.id
    WHERE u.id = ? AND u.status = 'active'
  `).get(studentId) ?? null
}

function assertTeacherCanAccessStudent(db, session, studentId, action) {
  const student = findActiveStudent(db, studentId)
  const roles = rolesOf(db, session.row.id)
  const allowed = student && (
    roles.includes('admin')
    || (roles.includes('teacher') && hasActiveTeacherRelation(db, session.row.id, student.id))
  )
  if (!allowed) {
    if (student) {
      db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
        .run(crypto.randomUUID(), session.row.id, 'teacher.authz-denied', student.id, JSON.stringify({ action }), nowIso())
    }
    const error = new Error('学员不存在')
    error.status = 404
    throw error
  }
  return student
}

function studentToday(db, studentId) {
  const tz = db.prepare('SELECT timezone FROM learner_profiles WHERE user_id = ?').get(studentId)?.timezone || DEFAULT_TIMEZONE
  return localDateInZone(tz, Date.now())
}

function formatAssignmentView(row, today) {
  const payload = safeJsonParse(row.payload_json, {})
  let status = row.status === 'assigned' ? 'pending' : row.status === 'cancelled' ? 'withdrawn' : row.status
  if (status === 'pending' && payload.dueDate && today && payload.dueDate < today) status = 'expired'
  return {
    id: row.id,
    studentId: row.student_id,
    teacherId: row.teacher_id,
    scoreId: row.score_id ?? null,
    title: row.title ?? null,
    techniqueId: row.technique_id ?? null,
    text: payload.text ?? '',
    targetMinutes: payload.targetMinutes ?? null,
    targetRepetitions: payload.targetRepetitions ?? null,
    dueDate: payload.dueDate ?? null,
    status,
    assignedAt: row.assigned_at,
    completedAt: row.completed_at ?? null,
  }
}

/* ── 路由处理器 ── */

async function handleAskTutor(db, req, res, _url, _params, ctx) {
  ensureAiTutorSchema(db)
  const session = requireUser(db, req)
  const userId = session.row.id
  const body = await readJson(req)
  const question = typeof body?.question === 'string' ? body.question.trim() : ''
  if (question.length < 2 || question.length > 500) {
    return sendJson(res, 400, { error: '请输入 2-500 字的吉他练习问题' }, NO_STORE)
  }

  let topic
  if (body?.topic === undefined || body?.topic === null || body?.topic === '') {
    topic = inferTopic(question)
  } else {
    const rawTopic = String(body.topic).trim()
    if (!VALID_TOPICS.includes(rawTopic)) {
      return sendJson(res, 400, { error: 'topic 必须为 chord/rhythm/finger/tab/tuning/general 之一' }, NO_STORE)
    }
    topic = rawTopic
  }

  const context = collectLearnerContext(db, userId)
  const config = kimiConfig(process.env, db)
  const targetModel = config.tutorModel

  const contextPromptLines = [
    `学员昵称：${session.row.display_name}`,
    `当前练习曲目：${context.currentScore ? context.currentScore.title : '暂未选定曲谱（自由基础练习）'}`,
    `累计真实练琴时长：${context.totalPracticeMinutes} 分钟`,
    `所属吉他阵营：${context.factionName} (${context.faction})`,
    `已掌握技巧评级：${context.ratedSkills.length > 0 ? context.ratedSkills.map((s) => `${s.name}(${s.tier}级)`).join('、') : '新手起步阶段'}`,
  ].join('\n')

  let answer
  let aiSource = 'live'
  let recordedModel = targetModel

  try {
    let dailyMax = 50
    try { dailyMax = Number(getEffectiveValue(db, 'ai.dailyMaxTasks') ?? 50) } catch { dailyMax = 50 }
    const todayPrefix = nowIso().slice(0, 10)
    const todayCalls = Number(
      db.prepare("SELECT COUNT(*) AS n FROM kimi_calls WHERE user_id = ? AND status = 'succeeded' AND created_at >= ?")
        .get(userId, `${todayPrefix}T00:00:00`)?.n ?? 0,
    )
    if (todayCalls >= dailyMax) {
      throw new KimiError('KIMI_RATE_LIMIT', '今日在线 AI 助教额度已达上限，切换为内置教材知识库解答')
    }
    const aiResult = await callAiJson({
      model: targetModel,
      messages: [
        {
          role: 'system',
          content: [
            '你是「练吉他」公益少儿与青少年吉他陪练应用的专属 AI 吉他助教导师。',
            '未成年人内容安全护栏：严格仅解答吉他、尤克里里、贝斯、乐理、识谱与科学练琴习惯问题；若提问与音乐练习无关或包含不当话题，请温和礼貌地拒绝并引导回吉他练习，同时提醒拿不准的手型问题可点击「转交老师请教」。',
            '请用温暖、鼓励、专业、安全（避免手腕手指受伤）的中文解答学员提问。',
            '必须严格返回 JSON 对象，包含字段：',
            '- summary: 一句话核心诊断与解答（30-80字）',
            '- steps: 2到4条可立刻照着做的具体动作步骤数组',
            '- chordOrFretTip: { title, chordName, frets, fingerHint } 指板品位或和弦要点提示',
            '- practiceMicroDrill: { title, minutes(整数3-10), bpm(整数50-120) } 课后微练习建议',
            '- encouragement: 温暖正向鼓励语',
            '学员当前学习档案如下：',
            contextPromptLines,
          ].join('\n'),
        },
        {
          role: 'user',
          content: `[问题分类: ${topic}] ${question}`,
        },
      ],
      schema: TUTOR_RESPONSE_SCHEMA,
      schemaName: 'ai_guitar_tutor_answer',
      maxTokens: 1200,
      fetchImpl: ctx?.aiFetchImpl,
      db,
      userId,
      unavailableMessage: 'AI 吉他助教密钥暂未配置',
    })
    answer = normalizeTutorAnswer(aiResult.json, question, topic, context)
    recordedModel = aiResult.modelVersion || aiResult.model || targetModel
    aiSource = 'live'
  } catch (error) {
    if (!(error instanceof KimiError)) throw error
    answer = buildFallbackTutorAnswer(question, topic, context)
    aiSource = 'fallback'
  }

  const id = crypto.randomUUID()
  const now = nowIso()
  db.prepare(`
    INSERT INTO ai_guitar_consultations(
      id, user_id, question, topic, context_json, answer_json, model, ai_source, escalated_to_teacher, created_at
    ) VALUES(?, ?, ?, ?, ?, ?, ?, ?, 0, ?)
  `).run(id, userId, question, topic, JSON.stringify(context), JSON.stringify(answer), recordedModel, aiSource, now)

  const saved = db.prepare('SELECT * FROM ai_guitar_consultations WHERE id = ?').get(id)
  return sendJson(res, 200, { consultation: consultationView(saved) }, NO_STORE)
}

function handleGetHistory(db, req, res) {
  ensureAiTutorSchema(db)
  const session = requireUser(db, req)
  const rows = db.prepare(
    'SELECT * FROM ai_guitar_consultations WHERE user_id = ? ORDER BY created_at DESC, rowid DESC LIMIT 30',
  ).all(session.row.id)
  return sendJson(res, 200, { items: rows.map(consultationView) }, NO_STORE)
}

async function handleEscalate(db, req, res, _url, params) {
  ensureAiTutorSchema(db)
  const session = requireUser(db, req)
  const userId = session.row.id
  const row = db.prepare('SELECT * FROM ai_guitar_consultations WHERE id = ? AND user_id = ?').get(params.id, userId)
  if (!row) {
    return sendJson(res, 404, { error: '问答记录不存在' }, NO_STORE)
  }

  if (!row.escalated_to_teacher) {
    db.prepare('UPDATE ai_guitar_consultations SET escalated_to_teacher = 1 WHERE id = ?').run(row.id)
    try {
      const boundTeacher = db.prepare(`
        SELECT u.id FROM teacher_students ts
        JOIN users u ON u.id = ts.teacher_id
        JOIN user_roles r ON r.user_id = u.id AND r.role = 'teacher'
        WHERE ts.student_id = ? AND ts.status = 'active' AND ts.revoked_at IS NULL AND u.status = 'active'
        ORDER BY ts.assigned_at ASC, u.id ASC LIMIT 1
      `).get(userId)
      if (boundTeacher) {
        const msgText = `【AI助教转交老师请教】${row.question}`.slice(0, 500)
        db.prepare(`
          INSERT INTO teacher_student_messages(id, teacher_id, student_id, sender_user_id, sender_role, content, ref_type, ref_id, created_at)
          VALUES(?, ?, ?, ?, 'learner', ?, NULL, ?, ?)
        `).run(crypto.randomUUID(), boundTeacher.id, userId, userId, msgText, row.id, nowIso())
      }
    } catch {
      // teacher_student_messages 写入为增强通知，失败不影响求助状态标记
    }
  }

  const updated = db.prepare('SELECT * FROM ai_guitar_consultations WHERE id = ?').get(row.id)
  return sendJson(res, 200, { ok: true, consultation: consultationView(updated) }, NO_STORE)
}

function handleTeacherListConsultations(db, req, res, url) {
  ensureAiTutorSchema(db)
  const session = requireRole(db, req, ['teacher', 'admin'])
  const roles = rolesOf(db, session.row.id)
  const isAdmin = roles.includes('admin')

  const studentId = url.searchParams.get('studentId')?.trim() || null
  const onlyEscalated = ['1', 'true'].includes(String(url.searchParams.get('onlyEscalated') ?? '').toLowerCase())

  if (studentId) {
    assertTeacherCanAccessStudent(db, session, studentId, 'ai-consultations-list')
  }

  const whereParts = ["u.status = 'active'"]
  const baseArgs = []

  if (!isAdmin) {
    whereParts.push("EXISTS (SELECT 1 FROM teacher_students ts WHERE ts.student_id = c.user_id AND ts.teacher_id = ? AND ts.status = 'active' AND ts.revoked_at IS NULL)")
    baseArgs.push(session.row.id)
  }
  if (studentId) {
    whereParts.push('c.user_id = ?')
    baseArgs.push(studentId)
  }

  const statsRows = db.prepare(`
    SELECT c.topic, c.escalated_to_teacher
    FROM ai_guitar_consultations c
    JOIN users u ON u.id = c.user_id
    WHERE ${whereParts.join(' AND ')}
  `).all(...baseArgs)

  const topicBreakdown = {}
  let escalatedCount = 0
  for (const r of statsRows) {
    topicBreakdown[r.topic] = (topicBreakdown[r.topic] ?? 0) + 1
    if (r.escalated_to_teacher) escalatedCount += 1
  }

  const itemWhere = onlyEscalated ? [...whereParts, 'c.escalated_to_teacher = 1'] : whereParts
  const rows = db.prepare(`
    SELECT c.*, u.display_name AS student_name, u.username AS student_username
    FROM ai_guitar_consultations c
    JOIN users u ON u.id = c.user_id
    WHERE ${itemWhere.join(' AND ')}
    ORDER BY c.escalated_to_teacher DESC, c.created_at DESC, c.rowid DESC
    LIMIT 100
  `).all(...baseArgs)

  const items = rows.map((row) => ({
    ...consultationView(row),
    studentName: row.student_name,
    studentUsername: row.student_username,
  }))

  return sendJson(res, 200, {
    items,
    stats: {
      totalCount: statsRows.length,
      escalatedCount,
      topicBreakdown,
    },
  }, NO_STORE)
}

async function handleTeacherReplyConsultation(db, req, res, _url, params) {
  ensureAiTutorSchema(db)
  const session = requireRole(db, req, ['teacher', 'admin'])
  const row = db.prepare('SELECT * FROM ai_guitar_consultations WHERE id = ?').get(params.id)
  if (!row) {
    return sendJson(res, 404, { error: '问答记录不存在' }, NO_STORE)
  }

  const student = assertTeacherCanAccessStudent(db, session, row.user_id, 'ai-consultation-reply')
  const body = await readJson(req)
  const teacherNote = typeof body?.teacherNote === 'string' ? body.teacherNote.trim() : ''
  if (!teacherNote || teacherNote.length > 1000) {
    return sendJson(res, 400, { error: '老师指导备注需为 1-1000 字' }, NO_STORE)
  }

  let microSpec = null
  if (body?.microAssignment && typeof body.microAssignment === 'object') {
    const rawTitle = String(body.microAssignment.title ?? '').trim()
    if (rawTitle) {
      if (rawTitle.length > 80) {
        return sendJson(res, 400, { error: '微处方标题需在 1-80 字以内' }, NO_STORE)
      }
      const notes = String(body.microAssignment.notes ?? '').trim()
      const dueDate = body.microAssignment.dueDate ? String(body.microAssignment.dueDate).trim() : null
      if (dueDate && !DATE_RE.test(dueDate)) {
        return sendJson(res, 400, { error: 'dueDate 格式应为 YYYY-MM-DD' }, NO_STORE)
      }
      const rawMinutes = body.microAssignment.targetMinutes !== undefined ? Number(body.microAssignment.targetMinutes) : null
      const targetMinutes = Number.isInteger(rawMinutes) && rawMinutes >= 1 && rawMinutes <= 180 ? rawMinutes : null
      microSpec = {
        title: rawTitle,
        text: notes ? `${rawTitle}：${notes}` : `${rawTitle}（来自老师针对「${row.question.slice(0, 40)}」的专属微处方）`,
        ...(dueDate ? { dueDate } : {}),
        ...(targetMinutes ? { targetMinutes } : {}),
      }
    }
  }

  const now = nowIso()
  let createdAssignment = null

  db.exec('BEGIN IMMEDIATE')
  try {
    db.prepare(`
      UPDATE ai_guitar_consultations
      SET teacher_note = ?, teacher_id = ?, teacher_noted_at = ?
      WHERE id = ?
    `).run(teacherNote, session.row.id, now, row.id)

    if (microSpec) {
      const assignmentTableExists = Boolean(
        db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'assignments'").get(),
      )
      if (assignmentTableExists) {
        const assignmentId = crypto.randomUUID()
        const currentScore = db.prepare(
          'SELECT id FROM scores WHERE user_id = ? AND is_current = 1 AND deleted_at IS NULL',
        ).get(student.id)
        const payload = {
          text: microSpec.text,
          ...(microSpec.targetMinutes ? { targetMinutes: microSpec.targetMinutes } : {}),
          ...(microSpec.dueDate ? { dueDate: microSpec.dueDate } : {}),
        }
        db.prepare(`
          INSERT INTO assignments(id, student_id, teacher_id, score_id, payload_json, status, assigned_at, title, technique_id)
          VALUES(?, ?, ?, ?, ?, 'pending', ?, ?, NULL)
        `).run(assignmentId, student.id, session.row.id, currentScore?.id ?? null, JSON.stringify(payload), now, microSpec.title)

        const assignmentRow = db.prepare('SELECT * FROM assignments WHERE id = ?').get(assignmentId)
        createdAssignment = formatAssignmentView(assignmentRow, studentToday(db, student.id))
      }
    }

    db.prepare('INSERT INTO audit_logs(id, actor_user_id, action, target_user_id, payload_json, created_at) VALUES(?, ?, ?, ?, ?, ?)')
      .run(
        crypto.randomUUID(),
        session.row.id,
        'teacher.ai-consultation-reply',
        student.id,
        JSON.stringify({ consultationId: row.id, hasMicroAssignment: Boolean(createdAssignment), assignmentId: createdAssignment?.id ?? null }),
        now,
      )
    db.exec('COMMIT')
  } catch (error) {
    db.exec('ROLLBACK')
    throw error
  }

  const updated = db.prepare('SELECT * FROM ai_guitar_consultations WHERE id = ?').get(row.id)
  return sendJson(res, 200, {
    ok: true,
    consultation: consultationView(updated),
    assignment: createdAssignment,
    suggestedAssignment: createdAssignment ?? (microSpec ? { title: microSpec.title, text: microSpec.text, dueDate: microSpec.dueDate ?? null } : null),
  }, NO_STORE)
}

export const aiTutorRoutes = [
  { method: 'POST', path: '/api/v1/ai-tutor/ask', handler: handleAskTutor },
  { method: 'GET', path: '/api/v1/ai-tutor/history', handler: handleGetHistory },
  { method: 'POST', path: '/api/v1/ai-tutor/:id/escalate', handler: handleEscalate },
  { method: 'GET', path: '/api/v1/teacher/ai-consultations', handler: handleTeacherListConsultations },
  { method: 'POST', path: '/api/v1/teacher/ai-consultations/:id/reply', handler: handleTeacherReplyConsultation },
]
