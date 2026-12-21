/**
 * P3 识谱校对器(首期:局部校对 + 撤销/重做,不做完整编曲器)。
 * - 展示识别草稿各字段;needsReview 里的字段标「需要确认」徽标;
 * - unknown 原样显示「unknown」,前端绝不猜测填充;
 * - 可编辑:标题(可采纳 titleGuess)、chords、beats;其它字段只读展示;
 * - 局部撤销/重做:校对操作的本地历史栈(上限 50 步,远超要求的 20 步);
 * - 「确认保存」→ 回调 { title, chords, beats },由调用方 PATCH { title, draft:{...status:'confirmed'} }。
 */

import { useMemo, useState } from 'react'
import { Check, Redo2, Undo2 } from 'lucide-react'
import type { RecognizedScoreDraft } from '../../lib/api/scores'

/* ── 校对历史栈(纯函数,便于单测) ── */

export type ProofreadEdits = {
  title: string
  chordsText: string
  beatsText: string
}

export type ProofreadHistory = {
  past: ProofreadEdits[]
  present: ProofreadEdits
  future: ProofreadEdits[]
}

export const PROOFREAD_HISTORY_LIMIT = 50

export function createProofreadHistory(initial: ProofreadEdits): ProofreadHistory {
  return { past: [], present: initial, future: [] }
}

function sameEdits(a: ProofreadEdits, b: ProofreadEdits): boolean {
  return a.title === b.title && a.chordsText === b.chordsText && a.beatsText === b.beatsText
}

export function pushProofreadEdit(history: ProofreadHistory, next: ProofreadEdits): ProofreadHistory {
  if (sameEdits(history.present, next)) return history
  const past = [...history.past, history.present]
  return {
    past: past.length > PROOFREAD_HISTORY_LIMIT ? past.slice(past.length - PROOFREAD_HISTORY_LIMIT) : past,
    present: next,
    future: [],
  }
}

export function undoProofread(history: ProofreadHistory): ProofreadHistory {
  const previous = history.past[history.past.length - 1]
  if (!previous) return history
  return { past: history.past.slice(0, -1), present: previous, future: [history.present, ...history.future] }
}

export function redoProofread(history: ProofreadHistory): ProofreadHistory {
  const next = history.future[0]
  if (!next) return history
  return { past: [...history.past, history.present], present: next, future: history.future.slice(1) }
}

/* ── 确认保存时的解析(unknown 原样保留,不做猜测填充) ── */

export type ProofreadConfirm = {
  title: string
  chords: string[] | 'unknown' | null
  beats: number | 'unknown' | null
}

export function parseProofreadConfirm(draft: RecognizedScoreDraft, edits: ProofreadEdits): ProofreadConfirm {
  const title = edits.title.trim() || draft.titleGuess || '我的练习曲'
  let chords: ProofreadConfirm['chords']
  if (draft.chords === 'unknown' && edits.chordsText.trim() === 'unknown') chords = 'unknown'
  else if (!edits.chordsText.trim()) chords = draft.chords === 'unknown' ? 'unknown' : null
  else chords = edits.chordsText.split(/[,，、\s]+/).map((item) => item.trim()).filter(Boolean)
  let beats: ProofreadConfirm['beats']
  const beatsNumber = Number(edits.beatsText)
  if (draft.beats === 'unknown' && edits.beatsText.trim() === 'unknown') beats = 'unknown'
  else if (edits.beatsText.trim() && Number.isFinite(beatsNumber) && beatsNumber > 0) beats = Math.round(beatsNumber)
  else beats = draft.beats
  return { title, chords, beats }
}

/** 只读字段的诚实摘要:null→「—」,unknown→「unknown」,数组→条数,字符串→原文。 */
export function summarizeDraftField(value: unknown): string {
  if (value === 'unknown') return 'unknown'
  if (value === null || value === undefined || value === '') return '—'
  if (typeof value === 'string') return value
  if (typeof value === 'number') return String(value)
  if (Array.isArray(value)) return value.length === 0 ? '—' : `共 ${value.length} 条`
  return '—'
}

function chordsTextOf(value: RecognizedScoreDraft['chords']): string {
  if (value === 'unknown') return 'unknown'
  return Array.isArray(value) ? value.join('、') : ''
}

function beatsTextOf(value: RecognizedScoreDraft['beats']): string {
  if (value === 'unknown') return 'unknown'
  return typeof value === 'number' ? String(value) : ''
}

type ScoreProofreadPanelProps = {
  draft: RecognizedScoreDraft
  busy?: boolean
  onConfirm: (edits: ProofreadConfirm) => void
}

export function ScoreProofreadPanel({ draft, busy, onConfirm }: ScoreProofreadPanelProps) {
  const [history, setHistory] = useState<ProofreadHistory>(() => createProofreadHistory({
    title: draft.titleGuess ?? '',
    chordsText: chordsTextOf(draft.chords),
    beatsText: beatsTextOf(draft.beats),
  }))
  const edits = history.present
  const apply = (next: Partial<ProofreadEdits>) => setHistory((current) => pushProofreadEdit(current, { ...current.present, ...next }))
  const needsReview = useMemo(() => new Set(draft.needsReview), [draft.needsReview])
  const unknownFields = useMemo(() => new Set(draft.unknownFields), [draft.unknownFields])

  /* 不确定字段徽标统一为「待确认」(不静默猜测);低置信度字段为黄色「需要确认」 */
  const badgeFor = (field: string) => unknownFields.has(field)
    ? <span className="score-proof-badge is-unknown">待确认</span>
    : needsReview.has(field) ? <span className="score-proof-badge">需要确认</span> : null

  const readonlyRow = (field: string, label: string, display: string) => (
    <div className="score-proof-row" data-field={field}>
      <span className="score-proof-label">{label}{badgeFor(field)}</span>
      <span className="score-proof-value">{display}</span>
    </div>
  )

  return <section className="score-proof-panel" aria-label="识谱校对">
    <div className="score-proof-toolbar">
      <button type="button" className="score-proof-history-btn" aria-label="撤销" disabled={history.past.length === 0} onClick={() => setHistory((current) => undoProofread(current))}><Undo2 size={16} /></button>
      <button type="button" className="score-proof-history-btn" aria-label="重做" disabled={history.future.length === 0} onClick={() => setHistory((current) => redoProofread(current))}><Redo2 size={16} /></button>
      <small>改错了可以撤销哦</small>
    </div>

    <div className="score-proof-row is-editable" data-field="title">
      <span className="score-proof-label">曲目标题{badgeFor('titleGuess')}</span>
      <span className="score-proof-edit">
        <input aria-label="曲目标题" value={edits.title} maxLength={40} onChange={(event) => apply({ title: event.target.value })} placeholder="例如：欢乐颂" />
        {draft.titleGuess && edits.title !== draft.titleGuess && <button type="button" className="text-button" onClick={() => apply({ title: draft.titleGuess ?? '' })}>采纳「{draft.titleGuess}」</button>}
      </span>
    </div>

    <div className="score-proof-row is-editable" data-field="chords">
      <span className="score-proof-label">和弦进行{badgeFor('chords')}</span>
      <span className="score-proof-edit">
        <input aria-label="和弦进行" value={edits.chordsText} onChange={(event) => apply({ chordsText: event.target.value })} placeholder="例如：C、G、Am" />
        <small>用顿号或逗号隔开；认不出来就保留 unknown，不瞎猜。</small>
      </span>
    </div>

    <div className="score-proof-row is-editable" data-field="beats">
      <span className="score-proof-label">每小节拍数{badgeFor('beats')}</span>
      <span className="score-proof-edit">
        <input aria-label="每小节拍数" inputMode="numeric" value={edits.beatsText} onChange={(event) => apply({ beatsText: event.target.value })} placeholder="例如：4" />
      </span>
    </div>

    {readonlyRow('measures', '小节数', summarizeDraftField(draft.measures))}
    {readonlyRow('tabEvents', '六线谱事件', summarizeDraftField(draft.tabEvents))}
    {readonlyRow('jianpu', '简谱', summarizeDraftField(draft.jianpu))}
    {readonlyRow('techniqueCandidates', '技巧候选', draft.techniqueCandidates === 'unknown' ? 'unknown' : Array.isArray(draft.techniqueCandidates) && draft.techniqueCandidates.length > 0 ? draft.techniqueCandidates.join('、') : '—')}
    {readonlyRow('confidence', '识别把握', draft.confidence === 'unknown' ? 'unknown' : `${Math.round(draft.confidence * 100)}%`)}
    {readonlyRow('recognizedAt', '识别时间', draft.recognizedAt ? draft.recognizedAt.slice(0, 19).replace('T', ' ') : '—')}

    <button type="button" className="primary" disabled={busy} onClick={() => onConfirm(parseProofreadConfirm(draft, edits))}>
      <Check size={16} />{busy ? '正在保存…' : '确认保存'}
    </button>
  </section>
}
