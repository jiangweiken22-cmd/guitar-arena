import { useEffect, useId, useRef, useState } from 'react'
import { ChordFingeringPanel } from '../ChordFingeringPanel'
import { BEGINNER_CHORDS, GUITAR_STRINGS, playGuitarChord, playGuitarNote } from '../../lib/guitarAudio'
import './guitar-pedagogy.css'

export function PracticeWarmupDrawer() {
  const [expanded, setExpanded] = useState(false)
  const [chordId, setChordId] = useState('Em')
  const [ringingString, setRingingString] = useState<number | null>(null)
  const [lastHeard, setLastHeard] = useState('')
  const panelId = useId()
  const ringTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chord = BEGINNER_CHORDS.find((item) => item.id === chordId) ?? BEGINNER_CHORDS[0]

  useEffect(() => {
    return () => {
      if (ringTimer.current) clearTimeout(ringTimer.current)
    }
  }, [])

  function pluckOpenString(string: (typeof GUITAR_STRINGS)[number]) {
    playGuitarNote(string.stringNumber, 0)
    setRingingString(string.stringNumber)
    setLastHeard(`正在试听：${string.label}（${string.note}）`)
    if (ringTimer.current) clearTimeout(ringTimer.current)
    ringTimer.current = setTimeout(() => {
      setRingingString(null)
      ringTimer.current = null
    }, 450)
  }

  return (
    <section className="guitar-warmup" aria-label="练前热身">
      <button
        type="button"
        className="guitar-warmup-toggle"
        aria-expanded={expanded}
        aria-controls={panelId}
        onClick={() => setExpanded((open) => !open)}
      >
        <span className="guitar-warmup-title">🎸 练前 30 秒热身：6 弦标准音试听 &amp; 和弦指法</span>
        <span className="guitar-warmup-caret" aria-hidden="true">
          {expanded ? '▴' : '▾'}
        </span>
      </button>

      {expanded && (
        <div id={panelId} className="guitar-warmup-body">
          <div className="guitar-warmup-block">
            <div className="guitar-warmup-label-row">
              <b>六弦标准音试听</b>
              {lastHeard && (
                <small className="guitar-warmup-heard" aria-live="polite">
                  {lastHeard}
                </small>
              )}
            </div>
            <div className="guitar-quick-strings" role="group" aria-label="六弦标准音试听">
              {GUITAR_STRINGS.map((string) => (
                <button
                  type="button"
                  key={string.stringNumber}
                  className={ringingString === string.stringNumber ? 'is-ringing' : ''}
                  aria-label={string.label}
                  onClick={() => pluckOpenString(string)}
                >
                  {string.stringNumber}
                  {string.note[0]}
                </button>
              ))}
            </div>
          </div>

          <div className="guitar-warmup-block">
            <div className="guitar-chord-pills" role="group" aria-label="选择热身和弦">
              {BEGINNER_CHORDS.map((item) => (
                <button
                  type="button"
                  key={item.id}
                  aria-pressed={item.id === chordId}
                  onClick={() => setChordId(item.id)}
                >
                  {item.name}
                </button>
              ))}
            </div>

            <ChordFingeringPanel chordName={chord.name} />

            <button
              type="button"
              className="guitar-action guitar-warmup-strum"
              onClick={() => playGuitarChord(chord.frets, 'strum')}
            >
              ↓ 试听和弦
            </button>
          </div>
        </div>
      )}
    </section>
  )
}
