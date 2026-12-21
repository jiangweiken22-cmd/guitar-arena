import { useState } from 'react'
import { usePracticeToolsText } from '../i18n/practiceToolsResources'

import type { ScoreDraft, ScoreDraftEvent } from '../lib/omr/scoreDraft'

type NotationView = 'tab' | 'numbered'

export interface GuitarScorePreviewProps {
  draft: ScoreDraft
  showTitle?: boolean
  controls?: boolean
}

const STRING_NOTES = ['e′', 'B', 'G', 'D', 'A', 'E']
const OPEN_MIDI_BY_STRING = [64, 59, 55, 50, 45, 40]
const C_MAJOR_PITCH_CLASSES = ['1', '#1', '2', '#2', '3', '4', '#4', '5', '#5', '6', '#6', '7']

/** Lightweight learner preview: six-line TAB first, numbered notation on demand. */
export function GuitarScorePreview({ draft, showTitle = true, controls = true }: GuitarScorePreviewProps) {
  const s = usePracticeToolsText()
  const [view, setView] = useState<NotationView>('tab')
  const events = [...draft.events].sort(compareEvents)

  return <section aria-label={s('{{title}} 乐谱预览', { title: draft.title })}>
    <header>
      {showTitle && <h2>{draft.title}</h2>}
      {controls && <div role="group" aria-label={s('谱面视图')}>
        <button type="button" aria-pressed={view === 'tab'} onClick={() => setView('tab')}>{s('六线谱')}</button>
        <button type="button" aria-pressed={view === 'numbered'} onClick={() => setView('numbered')}>{s('简谱')}</button>
      </div>}
    </header>
    {view === 'tab' ? <TabPreview events={events} /> : <NumberedPreview events={events} />}
  </section>
}

function TabPreview({ events }: { events: ScoreDraftEvent[] }) {
  const s = usePracticeToolsText()
  return <table aria-label={s('六线谱')}>
    <tbody>
      {STRING_NOTES.map((note, index) => {
        const string = index + 1
        return <tr key={string}>
          <th scope="row">{s('{{string}} 弦 {{note}}', { string, note })}</th>
          {events.map((event) => <td key={event.id} aria-label={s('第 {{bar}} 小节第 {{beat}} 拍第 {{string}} 弦', { bar: event.bar, beat: event.beat, string })}>
            {fretForString(event, string) ?? '—'}
          </td>)}
        </tr>
      })}
      <tr><th scope="row">{s('标记')}</th>{events.map((event) => <td key={event.id}>{event.chord ? <span>{s('和弦 {{chord}}', { chord: event.chord })}</span> : event.strumDirection === 'down' ? '↓' : event.strumDirection === 'up' ? '↑' : ''}</td>)}</tr>
    </tbody>
  </table>
}

function NumberedPreview({ events }: { events: ScoreDraftEvent[] }) {
  const s = usePracticeToolsText()
  return <>
    <p>{s('以 C 大调相对音级显示，升降音以 # 表示。')}</p>
    <ol aria-label={s('简谱内容')}>
      {events.map((event) => <li key={event.id}>{numberedLabel(event)}</li>)}
    </ol>
  </>
}

function fretForString(event: ScoreDraftEvent, string: number): number | undefined {
  const index = event.strings?.indexOf(string) ?? -1
  return index >= 0 ? event.frets?.[index] : undefined
}

function numberedLabel(event: ScoreDraftEvent): string {
  if (event.chord) return event.chord
  const string = event.strings?.[0]
  const fret = event.frets?.[0]
  if (!string || fret === undefined || !Number.isInteger(fret)) return '？'
  const midi = OPEN_MIDI_BY_STRING[string - 1] + fret
  const pitchClass = C_MAJOR_PITCH_CLASSES[((midi % 12) + 12) % 12]
  const octaveMarks = midi >= 72 ? '·'.repeat(Math.floor((midi - 60) / 12)) : midi < 60 ? '˙'.repeat(Math.ceil((60 - midi) / 12)) : ''
  return `${pitchClass}${octaveMarks}`
}

function compareEvents(left: ScoreDraftEvent, right: ScoreDraftEvent): number {
  return left.bar - right.bar || left.beat - right.beat || left.id.localeCompare(right.id)
}
