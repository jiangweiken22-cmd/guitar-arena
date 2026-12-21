import '../../styles/ai-tutor-remote-v8.css'
import '../../styles/remote-teaching-v85.css'
import { useEffect, useMemo, useState, type FormEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ChevronDown, ChevronUp, Play, Send, Sparkles } from 'lucide-react'
import { ApiError } from '../../lib/api/client'
import {
  AI_TUTOR_TOPIC_META,
  askAiGuitarTutor,
  escalateAiConsultation,
  fetchAiTutorHistory,
  inferAiTutorTopic,
  resolveChordDiagramForConsultation,
  type AiConsultation,
  type AiTutorChordOrFretTip,
  type AiTutorTopic,
} from '../../lib/api/aiTutor'
import {
  STANDARD_SEVEN_CHORD_KEYS,
  STANDARD_SEVEN_CHORDS,
  SvgChordFretboardAid,
  type StandardSevenChordKey,
} from './SvgChordFretboardAid'

export {
  STANDARD_SEVEN_CHORD_KEYS,
  STANDARD_SEVEN_CHORDS,
  SvgChordFretboardAid,
  type StandardSevenChordKey,
}

export const PRACTICE_PRESET_STORAGE_KEY = 'tingxian-practice-preset'

export type PracticePresetPayload = {
  title: string
  bpm?: number
  minutes: number
  chord?: string
  ts: number
}

function parseBpmFromText(raw: string | undefined): number | undefined {
  if (!raw) return undefined
  const match = raw.match(/(\d{2,3})\s*bpm/i)
  if (!match) return undefined
  const n = Number(match[1])
  return Number.isFinite(n) && n >= 30 && n <= 240 ? Math.round(n) : undefined
}

const DEFAULT_CHORD_PITFALL_TIP = {
  zh: '避坑：指尖垂直立起、贴近品丝右侧 2mm，避免指腹碰到邻弦闷音。',
  en: 'Tip: Keep fingertips arched 2mm behind the fret wire so pads never mute neighboring strings.',
} as const

const CHORD_PITFALL_TIPS: Record<StandardSevenChordKey, { zh: string; en: string }> = {
  C: {
    zh: '避坑：食指第一关节垂直立起、手腕微前送，避免指腹碰到 1 弦空弦闷音。',
    en: 'Tip: Arch your index knuckle and push your wrist slightly forward so string 1 rings open.',
  },
  G: {
    zh: '避坑：无名指按 1 弦 3 品时掌心微拱，避免塌指碰到中间 4/3/2 空弦。',
    en: 'Tip: Keep a light arch under your palm so open strings 4, 3, and 2 resonate cleanly.',
  },
  Am: {
    zh: '避坑：指尖垂直立起、贴近品丝右侧 2mm，换 C 和弦时食指与中指原地不动。',
    en: 'Tip: Keep fingertips upright 2mm behind the fret wire; anchor index and middle when switching to C.',
  },
  Em: {
    zh: '避坑：中指与无名指并拢靠紧 2 品丝右侧，扫弦从 6 弦均匀流畅落到 1 弦。',
    en: 'Tip: Tuck middle and ring fingers right behind the 2nd fret and strum smoothly across all 6 strings.',
  },
  F: {
    zh: '避坑：食指稍微外侧用力贴近 1 品丝，先确保 1/2/6 弦都清晰发声。',
    en: 'Tip: Roll your index finger slightly onto its outer edge right behind the 1st fret so strings 1, 2, and 6 ring clearly.',
  },
  D: {
    zh: '避坑：无名指立直避免碰哑 1 弦，右手精准从 4 弦起扫，避开 6/5 粗弦。',
    en: 'Tip: Arch your ring finger clear of the 1st string and start strumming from the 4th string.',
  },
  Dm: {
    zh: '避坑：无名指按 2 弦 3 品务必立直别碰到 1 弦，从 4 弦往下逐弦检查清脆度。',
    en: 'Tip: Stand your ring finger tall on string 2 so it never mutes string 1; strum from string 4 down.',
  },
}

export type QuickTutorPrompt = {
  label: string
  labelEn: string
  question: string
  topic: AiTutorTopic
}

export const QUICK_AI_TUTOR_PROMPTS: readonly QuickTutorPrompt[] = [
  {
    label: '🎸 C和弦一弦总按不响怎么办？',
    labelEn: '🎸 High E string muted on C chord?',
    question: 'C和弦一弦总按不响怎么办？',
    topic: 'chord',
  },
  {
    label: '⏱️ 换和弦总是慢半拍怎么练？',
    labelEn: '⏱️ Slow chord changes off-beat?',
    question: '换和弦总是慢半拍怎么练？',
    topic: 'rhythm',
  },
  {
    label: '🖐️ 左手按弦指尖疼正常吗？',
    labelEn: '🖐️ Sore left-hand fingertips normal?',
    question: '左手按弦指尖疼正常吗？',
    topic: 'finger',
  },
  {
    label: '🎼 六线谱上的数字和0怎么看？',
    labelEn: '🎼 How to read numbers & 0 on TAB?',
    question: '六线谱上的数字和0怎么看？',
    topic: 'tab',
  },
  {
    label: '🎵 扫弦声音杂乱像刮锅怎么办？',
    labelEn: '🎵 Strumming sounds harsh & messy?',
    question: '扫弦声音杂乱像刮锅怎么办？',
    topic: 'rhythm',
  },
] as const

function SvgTabFretTipAid({ tip, english }: { tip: AiTutorChordOrFretTip; english?: boolean }) {
  const lines = ['1e', '2B', '3G', '4D', '5A', '6E']
  return (
    <div className="v8-chord-aid-card" data-testid="ai-tutor-tab-aid">
      <div className="v8-chord-aid-head">
        <b>{tip.title || (english ? 'TAB & Fretboard Tip' : '六线谱与指板要点')}</b>
        {tip.chordName && <span className="v8-chord-aid-name">{tip.chordName}</span>}
      </div>
      <svg
        className="v8-chord-svg"
        viewBox="0 0 220 142"
        role="img"
        aria-label={english ? '6-line guitar TAB diagram' : '六线谱弦位与品格示意图'}
      >
        <text x={30} y={15} fontSize="10" fontWeight="800" fill="#7E22CE">
          {english ? 'Top = Thinnest 1st String' : '↑ 上方第1线 = 最细 1 弦'}
        </text>
        {lines.map((label, idx) => {
          const y = 28 + idx * 17
          return (
            <g key={label}>
              <text x={16} y={y + 3.5} textAnchor="middle" fontSize="10" fontWeight="800" fill="#475569">
                {label}
              </text>
              <line x1={30} y1={y} x2={208} y2={y} stroke="#94A3B8" strokeWidth={1 + idx * 0.25} />
            </g>
          )
        })}
        {[
          { x: 64, val: '0', color: '#10B981', sub: english ? 'Open' : '空弦' },
          { x: 118, val: '1', color: '#0284C7', sub: english ? '1st fr' : '1品' },
          { x: 172, val: '3', color: '#EA580C', sub: english ? '3rd fr' : '3品' },
        ].map((mark) => (
          <g key={mark.x}>
            <circle cx={mark.x} cy={28} r={9.5} fill={mark.color} stroke="#FFFFFF" strokeWidth={1.8} />
            <text x={mark.x} y={31.5} textAnchor="middle" fontSize="10.5" fontWeight="800" fill="#FFFFFF">
              {mark.val}
            </text>
            <text x={mark.x} y={134} textAnchor="middle" fontSize="9.5" fontWeight="700" fill={mark.color}>
              {mark.sub}
            </text>
          </g>
        ))}
      </svg>
      {tip.frets && (
        <div className="v8-chord-legend">
          <span>🎼 {tip.frets}</span>
        </div>
      )}
      {tip.fingerHint && <p className="v8-chord-hint">{tip.fingerHint}</p>}
    </div>
  )
}

export type AiGuitarTutorPanelProps = {
  onView?: (view: string) => void
  currentScoreTitle?: string
}

export function AiGuitarTutorPanel({ onView, currentScoreTitle }: AiGuitarTutorPanelProps) {
  const { i18n } = useTranslation()
  const english = Boolean(i18n.resolvedLanguage?.startsWith('en'))
  const copy = (zh: string, en: string) => (english ? en : zh)

  const [questionInput, setQuestionInput] = useState('')
  const [asking, setAsking] = useState(false)
  const [askError, setAskError] = useState('')
  const [history, setHistory] = useState<AiConsultation[]>([])
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [historyOpen, setHistoryOpen] = useState(false)
  const [escalatingId, setEscalatingId] = useState<string | null>(null)
  const [quickChordKey, setQuickChordKey] = useState<StandardSevenChordKey>('C')

  useEffect(() => {
    let active = true
    fetchAiTutorHistory()
      .then((items) => {
        if (!active) return
        setHistory(items)
        /* 若最新历史记录有老师新补充批注，默认直接展开给孩子看 */
        if (items.length > 0 && items[0].teacherNote) {
          setSelectedId((prev) => prev ?? items[0].id)
        }
      })
      .catch(() => {
        /* 单元测试内存 mock 或离线未连接时不抛警报，保持安静空态 */
      })
    return () => { active = false }
  }, [])

  const activeConsultation = useMemo(
    () => (selectedId ? history.find((item) => item.id === selectedId) ?? null : null),
    [history, selectedId],
  )

  const chordSpec = useMemo(
    () => (activeConsultation ? resolveChordDiagramForConsultation(activeConsultation) : null),
    [activeConsultation],
  )

  const submitQuestion = async (rawQuestion: string, explicitTopic?: AiTutorTopic) => {
    const trimmed = rawQuestion.trim()
    if (!trimmed || asking) return
    setAsking(true)
    setAskError('')
    try {
      const topic = inferAiTutorTopic(trimmed, explicitTopic)
      const created = await askAiGuitarTutor({
        question: trimmed,
        topic,
        ...(currentScoreTitle ? { context: { currentScoreTitle } } : {}),
      })
      setHistory((prev) => [created, ...prev.filter((item) => item.id !== created.id)])
      setSelectedId(created.id)
      setQuestionInput('')
    } catch (err) {
      setAskError(
        err instanceof ApiError && err.message
          ? err.message
          : copy('AI 吉他助教暂时忙线，请稍后再试或直接给老师留言。', 'AI Guitar Tutor is temporarily unavailable. Please try again shortly.'),
      )
    } finally {
      setAsking(false)
    }
  }

  const handleFormSubmit = (event: FormEvent) => {
    event.preventDefault()
    void submitQuestion(questionInput)
  }

  const handleEscalate = async (consultation: AiConsultation) => {
    if (consultation.escalatedToTeacher || escalatingId === consultation.id) return
    setEscalatingId(consultation.id)
    setAskError('')
    try {
      const updated = await escalateAiConsultation(consultation.id)
      setHistory((prev) =>
        prev.map((item) =>
          item.id === consultation.id
            ? { ...item, ...updated, id: item.id, question: item.question, answer: item.answer, escalatedToTeacher: true }
            : item,
        ),
      )
    } catch (err) {
      setAskError(
        err instanceof ApiError && err.message
          ? err.message
          : copy('转交老师标记失败，请稍后重试。', 'Could not escalate to teacher. Please retry.'),
      )
    } finally {
      setEscalatingId(null)
    }
  }

  const goPractice = (preset?: Omit<PracticePresetPayload, 'ts'>) => {
    if (preset && typeof window !== 'undefined' && window.sessionStorage) {
      try {
        const payload: PracticePresetPayload = {
          title: preset.title,
          ...(typeof preset.bpm === 'number' && Number.isFinite(preset.bpm) && preset.bpm > 0 ? { bpm: Math.round(preset.bpm) } : {}),
          minutes: Math.max(1, Math.round(preset.minutes)),
          ...(preset.chord ? { chord: preset.chord } : {}),
          ts: Date.now(),
        }
        window.sessionStorage.setItem(PRACTICE_PRESET_STORAGE_KEY, JSON.stringify(payload))
      } catch {
        // 沙盒/无痕存储受限时仍继续跳转练习室
      }
    }
    if (onView) onView('practice')
    else window.location.hash = '#practice'
  }

  const activeQuickChord = STANDARD_SEVEN_CHORDS[quickChordKey]
  const activeQuickChordPitfall = CHORD_PITFALL_TIPS[quickChordKey] ?? DEFAULT_CHORD_PITFALL_TIP
  const quickChordFretsCode = activeQuickChord.frets.map((f) => (f < 0 ? 'x' : String(f))).join(' ')

  const teacherReplyCount = history.filter((item) => Boolean(item.teacherNote)).length

  return (
    <section
      className="v8-ai-tutor-panel"
      aria-labelledby="v8-ai-tutor-heading"
    >
      <header className="v8-ai-tutor-head">
        <div className="v8-ai-tutor-title-wrap">
          <div className="v8-ai-tutor-title-row">
            <h2 id="v8-ai-tutor-heading" className="v8-ai-tutor-title">
              🤖 {copy('AI 吉他助教问答', 'AI Guitar Tutor Q&A')}
            </h2>
            <span className="v8-ai-tutor-badge">
              <Sparkles size={12} aria-hidden="true" />
              {copy('qwen3.8-flash 在线助教', 'qwen3.8-flash Live Tutor')}
            </span>
            <span className="v8-ai-tutor-badge is-sync">
              {copy('老师端同步留存', 'Synced with Teacher')}
            </span>
          </div>
          <p className="v8-ai-tutor-sub">
            {copy(
              '按弦不响、换和弦慢、看不懂六线谱？点一下常见问题或直接提问，秒出分步动作拆解与彩色指板图；你的提问记录会自动留存在老师端方便老师跟进！',
              'Tap a common guitar question or ask anything for step-by-step drills & fretboard diagrams. Questions are automatically logged for your teacher.',
            )}
          </p>
        </div>
      </header>

      <div className="v8-ai-chip-row" role="group" aria-label={copy('常见吉他基础快捷提问', 'Quick Guitar Questions')}>
        {QUICK_AI_TUTOR_PROMPTS.map((chip) => (
          <button
            key={chip.question}
            type="button"
            className="v8-ai-quick-chip"
            disabled={asking}
            onClick={() => {
              setQuestionInput(chip.question)
              void submitQuestion(chip.question, chip.topic)
            }}
          >
            {english ? chip.labelEn : chip.label}
          </button>
        ))}
      </div>

      <form className="v8-ai-ask-form" onSubmit={handleFormSubmit}>
        <input
          type="text"
          className="v8-ai-ask-input"
          value={questionInput}
          disabled={asking}
          onChange={(event) => setQuestionInput(event.target.value)}
          placeholder={copy('输入练琴疑问（如：G和弦怎么按？大横按怎么简化？）', 'Ask a guitar question (e.g. How to fret G chord? Easy F barre?)')}
          aria-label={copy('向 AI 吉他助教提问', 'Ask AI Guitar Tutor')}
        />
        <button
          type="submit"
          className="v8-ai-ask-submit"
          disabled={asking || !questionInput.trim()}
        >
          <Send size={15} aria-hidden="true" />
          {asking ? copy('助教拆解中…', 'Thinking…') : copy('提问助教', 'Ask Tutor')}
        </button>
      </form>

      {/* 常驻常用 7 和弦速查与听音指板：零基础远程学员无需等待 AI 回复，随时查指法听标准音 */}
      <section className="v85-chord-studio" aria-label={copy('常用 7 和弦速查与听音指板', '7 Essential Chords Quick Lookup & Audio Fretboard')}>
        <div className="v85-chord-studio-head">
          <h3 className="v85-chord-studio-title">
            🎸 {copy('常用 7 和弦速查与听音指板', '7 Essential Chords Lookup & Audio')}
          </h3>
          <span className="v85-chord-studio-sub">
            {copy('点击切换和弦 · 支持扫弦 / 分解真实试听', 'Tap any chord · Strum & arpeggio playback')}
          </span>
        </div>

        <div className="v85-chord-pills" role="group" aria-label={copy('切换常用 7 大标准和弦', 'Switch standard 7 guitar chords')}>
          {STANDARD_SEVEN_CHORD_KEYS.map((key) => {
            const selected = quickChordKey === key
            return (
              <button
                key={key}
                type="button"
                className={`v85-chord-pill${selected ? ' is-active' : ''}`}
                aria-pressed={selected}
                onClick={() => setQuickChordKey(key)}
              >
                {key}
              </button>
            )
          })}
        </div>

        <div className="v85-chord-studio-body">
          <SvgChordFretboardAid
            spec={activeQuickChord}
            english={english}
            testId="ai-tutor-quick-chord-aid"
            hideFingerHint
          />

          <div className="v85-chord-studio-meta">
            <div className="v85-chord-meta-header">
              <div className="v85-chord-meta-top">
                <span className="v85-chord-meta-name">{activeQuickChord.chordName}</span>
                <span className="v85-chord-meta-code">{quickChordFretsCode}</span>
              </div>
              <p className="v85-chord-meta-tip">{activeQuickChord.fingerHint}</p>
            </div>

            <p className="v85-chord-pitfall-tip">
              <span aria-hidden="true">💡</span>
              <span>{english ? activeQuickChordPitfall.en : activeQuickChordPitfall.zh}</span>
            </p>

            <div className="v85-chord-drill-row">
              <span className="v85-chord-drill-text">
                {english ? activeQuickChord.drillEn : activeQuickChord.drill}
              </span>
              <button
                type="button"
                className="v8-micro-drill-cta"
                onClick={() =>
                  goPractice({
                    title: activeQuickChord.drill.replace(/^⏱️\s*建议微练习：/, ''),
                    bpm: activeQuickChord.bpm,
                    minutes: activeQuickChord.minutes,
                    chord: activeQuickChord.chordName,
                  })
                }
              >
                <Play size={14} aria-hidden="true" />
                {copy(`练 ${activeQuickChord.chordName} 和弦`, `Practice ${activeQuickChord.chordName}`)}
              </button>
            </div>
          </div>
        </div>
      </section>

      {askError && (
        <p className="notice" role="status">
          {askError}
        </p>
      )}

      {activeConsultation && (() => {
        const meta = AI_TUTOR_TOPIC_META[activeConsultation.topic] ?? AI_TUTOR_TOPIC_META.general
        const drill = activeConsultation.answer.practiceMicroDrill
        return (
          <article
            className="v8-ai-answer-card"
            aria-label={copy('AI 吉他助教解答卡片', 'AI Guitar Tutor Answer')}
          >
            <div className="v8-ai-answer-top">
              <div className="v8-ai-question-pill">
                <span
                  className="v8-ai-topic-tag"
                  style={{ background: meta.bg, color: meta.color }}
                >
                  {meta.icon} {english ? meta.labelEn : meta.label}
                </span>
                <span>{activeConsultation.question}</span>
              </div>
              <small style={{ color: '#64748b', fontWeight: 700, fontSize: 11.5 }}>
                {activeConsultation.createdAt.slice(0, 16).replace('T', ' ')} · {activeConsultation.model}
              </small>
            </div>

            <div className="v8-ai-summary-box">
              <strong>{copy('🎯 一句话核心诊断', '🎯 Core Diagnosis')}</strong>
              <p>{activeConsultation.answer.summary}</p>
            </div>

            <div className={`v8-ai-body-grid${chordSpec || activeConsultation.answer.chordOrFretTip ? '' : ' is-single'}`}>
              <ol className="v8-ai-steps-list" aria-label={copy('分步动作拆解', 'Step-by-step guide')}>
                {activeConsultation.answer.steps.map((step, idx) => (
                  <li key={`${activeConsultation.id}-step-${idx}`} className="v8-ai-step-item">
                    <span className="v8-ai-step-num" aria-hidden="true">{idx + 1}</span>
                    <span>{step.replace(/^\d+[.、)\s]+/, '')}</span>
                  </li>
                ))}
              </ol>

              {chordSpec ? (
                <SvgChordFretboardAid spec={chordSpec} english={english} />
              ) : activeConsultation.answer.chordOrFretTip ? (
                <SvgTabFretTipAid tip={activeConsultation.answer.chordOrFretTip} english={english} />
              ) : null}
            </div>

            {drill && (
              <div className="v8-micro-drill-card">
                <div className="v8-micro-drill-info">
                  <small>
                    ⚡ {copy('可执行微练习处方', 'Micro Practice Drill')} · {drill.minutes} {copy('分钟', 'min')}
                    {drill.bpm ? ` · ${drill.bpm} BPM` : ''}
                  </small>
                  <b>{drill.title}</b>
                </div>
                <button
                  type="button"
                  className="v8-micro-drill-cta"
                  onClick={() =>
                    goPractice({
                      title: drill.title,
                      bpm: drill.bpm ?? parseBpmFromText(drill.title) ?? parseBpmFromText(activeConsultation.answer.summary),
                      minutes: drill.minutes,
                      chord: chordSpec?.chordName ?? activeConsultation.answer.chordOrFretTip?.chordName,
                    })
                  }
                >
                  <Play size={14} aria-hidden="true" />
                  {copy('带入练习室开练', 'Start in Practice Studio')}
                </button>
              </div>
            )}

            {activeConsultation.teacherNote && (
              <div className="v8-teacher-reply-banner" role="region" aria-label={copy('老师补充指导', 'Teacher Follow-up Note')}>
                <b>
                  👩‍🏫 {copy('老师补充指导：', 'Teacher Follow-up: ')}
                  {activeConsultation.teacherNotedAt ? `（${activeConsultation.teacherNotedAt.slice(0, 10)}）` : ''}
                </b>
                <span>{activeConsultation.teacherNote}</span>
              </div>
            )}

            <footer className="v8-ai-answer-foot">
              <span className="v8-ai-encourage">
                {activeConsultation.answer.encouragement
                  ? `🌱 ${activeConsultation.answer.encouragement}`
                  : copy('🌱 慢慢来，每天拆解一个小卡点就是大进步！', '🌱 Step by step—every small fix builds great technique!')}
              </span>
              <button
                type="button"
                className={`v8-escalate-btn${activeConsultation.escalatedToTeacher ? ' is-escalated' : ''}`}
                disabled={activeConsultation.escalatedToTeacher || escalatingId === activeConsultation.id}
                onClick={() => void handleEscalate(activeConsultation)}
              >
                {activeConsultation.escalatedToTeacher
                  ? copy('✅ 已标记请老师重点指导', '✅ Flagged for Teacher Guidance')
                  : escalatingId === activeConsultation.id
                    ? copy('正在转交老师…', 'Escalating…')
                    : copy('🙋 还是不太懂，转交老师请教', '🙋 Still confused, ask my teacher')}
              </button>
            </footer>
          </article>
        )
      })()}

      {history.length > 0 && (
        <div className="v8-ai-history-box">
          <button
            type="button"
            className="v8-ai-history-toggle"
            aria-expanded={historyOpen}
            onClick={() => setHistoryOpen((prev) => !prev)}
          >
            <span>
              📚 {copy(`我的历史问答（${history.length}）`, `My Q&A History (${history.length})`)}
              {teacherReplyCount > 0 && ` · 👩‍🏫 ${copy(`${teacherReplyCount} 条老师已批注`, `${teacherReplyCount} teacher replies`)}`}
            </span>
            {historyOpen ? <ChevronUp size={16} aria-hidden="true" /> : <ChevronDown size={16} aria-hidden="true" />}
          </button>

          {historyOpen && (
            <ul className="v8-ai-history-list" aria-label={copy('历史问答记录', 'Past AI Consultations')}>
              {history.map((item) => {
                const meta = AI_TUTOR_TOPIC_META[item.topic] ?? AI_TUTOR_TOPIC_META.general
                const isSelected = selectedId === item.id
                return (
                  <li key={item.id}>
                    <button
                      type="button"
                      className={`v8-ai-history-item${isSelected ? ' is-selected' : ''}`}
                      onClick={() => setSelectedId(isSelected ? null : item.id)}
                    >
                      <span className="v8-ai-history-q">
                        {meta.icon} {item.question}
                      </span>
                      <span className="v8-ai-history-meta">
                        {item.teacherNote
                          ? copy('👩‍🏫 老师已回复', '👩‍🏫 Replied')
                          : item.escalatedToTeacher
                            ? copy('🙋 待老师指导', '🙋 Escalated')
                            : item.createdAt.slice(5, 10)}
                      </span>
                    </button>
                  </li>
                )
              })}
            </ul>
          )}
        </div>
      )}
    </section>
  )
}
