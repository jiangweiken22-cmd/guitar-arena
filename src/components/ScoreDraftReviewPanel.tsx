import { useState } from 'react'

import { applyScoreDraftReviewEdit, REVIEW_STATES, type ScoreDraftReviewEntry } from '../lib/omr/review'
import type { ScoreDraftEventV2, ScoreDraftV2 } from '../lib/omr/scoreDraft'
import './GuitarLearningPanels.css'

export function ScoreDraftReviewPanel({ draft, onChange, history = [] }: { draft: ScoreDraftV2; onChange?: (draft: ScoreDraftV2, entry: ScoreDraftReviewEntry) => void; history?: ScoreDraftReviewEntry[] }) {
  const [current, setCurrent] = useState(draft)
  const [editingId, setEditingId] = useState<string>()
  const [error, setError] = useState('')
  const [undo, setUndo] = useState(history)
  const [redo, setRedo] = useState<ScoreDraftReviewEntry[]>([])
  const pending = current.events.filter((event) => event.reviewState === 'needs-review').length
  const editing = current.events.find((event) => event.id === editingId)

  const save = (event: ScoreDraftEventV2, form: FormData) => {
    const result = applyScoreDraftReviewEdit(current, event.id, {
      bar: numberValue(form, 'bar', event.bar),
      beat: numberValue(form, 'beat', event.beat),
      durationBeats: numberValue(form, 'duration', event.durationBeats),
      strings: numberList(form, 'strings'),
      frets: numberList(form, 'frets'),
      chord: stringValue(form, 'chord'),
      strumDirection: directionValue(form),
      reviewState: String(form.get('reviewState')) as ScoreDraftEventV2['reviewState'],
    })
    if (!result.ok) { setError(result.error); return }
    setCurrent(result.draft); setUndo((entries) => [...entries, result.entry]); setRedo([]); setEditingId(undefined); setError(''); onChange?.(result.draft, result.entry)
  }

  const restore = (entry: ScoreDraftReviewEntry, direction: 'undo' | 'redo') => {
    const result = applyScoreDraftReviewEdit(current, entry.eventId, direction === 'undo' ? entry.before : entry.after)
    if (!result.ok) { setError(result.error); return }
    setCurrent(result.draft)
    if (direction === 'undo') { setUndo((entries) => entries.slice(0, -1)); setRedo((entries) => [...entries, entry]) } else { setRedo((entries) => entries.slice(0, -1)); setUndo((entries) => [...entries, entry]) }
    onChange?.(result.draft, result.entry)
  }

  return <section className="score-review-panel" aria-label="逐事件校对">
    <header><div><h2>逐事件校对</h2><p>{pending ? `仍有 ${pending} 个事件待校对` : '所有事件已明确校对'}</p></div><div><button type="button" disabled={!undo.length} onClick={() => restore(undo.at(-1)!, 'undo')}>撤销</button><button type="button" disabled={!redo.length} onClick={() => restore(redo.at(-1)!, 'redo')}>重做</button></div></header>
    <ol>
      {current.events.map((event) => <li key={event.id} className={event.reviewState}>
        <span>第 {event.bar} 小节 · 第 {event.beat} 拍</span><b>{event.kind === 'chord' ? event.chord || '和弦' : event.kind === 'strum' ? `${event.strumDirection === 'up' ? '上' : event.strumDirection === 'down' ? '下' : '未知'}扫` : `弦 ${event.strings?.join(',') ?? '？'} / 品 ${event.frets?.join(',') ?? '？'}`}</b><small>{event.reviewState === 'confirmed' ? '已确认' : event.reviewState === 'unknown' ? '未知' : `需要确认 · 置信度 ${Math.round(event.confidence * 100)}%`}</small>
        <button type="button" aria-label={`校对 ${event.id}`} onClick={() => { setEditingId(event.id); setError('') }}>校对</button>
      </li>)}
    </ol>
    {editing && <form className="score-event-editor" onSubmit={(formEvent) => { formEvent.preventDefault(); save(editing, new FormData(formEvent.currentTarget)) }}>
      <h3>校对 {editing.id}</h3>
      <label>小节<input aria-label="小节" name="bar" type="number" min="1" defaultValue={editing.bar} /></label>
      <label>拍点<input aria-label="拍点" name="beat" type="number" min="1" step=".25" defaultValue={editing.beat} /></label>
      <label>时值<input aria-label="时值" name="duration" type="number" min=".25" step=".25" defaultValue={editing.durationBeats} /></label>
      <label>弦（逗号分隔）<input aria-label="弦" name="strings" defaultValue={editing.strings?.join(',') ?? ''} /></label>
      <label>品位<input aria-label="品位" name="frets" defaultValue={editing.frets?.join(',') ?? ''} /></label>
      <label>和弦<input aria-label="和弦" name="chord" defaultValue={editing.chord ?? ''} /></label>
      <label>扫弦<select aria-label="扫弦" name="strumDirection" defaultValue={editing.strumDirection ?? ''}><option value="">未标记</option><option value="down">下扫</option><option value="up">上扫</option></select></label>
      <label>校对状态<select aria-label="校对状态" name="reviewState" defaultValue={editing.reviewState}>{REVIEW_STATES.map((state) => <option key={state.value} value={state.value}>{state.label}</option>)}</select></label>
      <div><button type="submit" aria-label={`保存 ${editing.id}`}>保存</button><button type="button" onClick={() => setEditingId(undefined)}>取消</button></div>
    </form>}
    {error && <p role="alert">{error}</p>}
  </section>
}

function numberValue(form: FormData, name: string, fallback: number) { const value = Number(form.get(name)); return Number.isFinite(value) ? value : fallback }
function stringValue(form: FormData, name: string) { const value = String(form.get(name) ?? '').trim(); return value || undefined }
function numberList(form: FormData, name: string) { const value = String(form.get(name) ?? '').trim(); return value ? value.split(',').map((item) => Number(item.trim())) : undefined }
function directionValue(form: FormData) { const value = String(form.get('strumDirection') ?? ''); return value === 'up' || value === 'down' ? value : undefined }
