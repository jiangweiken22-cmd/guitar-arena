import { useEffect, useRef, useState, type CSSProperties } from 'react'
import { createPortal } from 'react-dom'
import { ChordFingeringPanel } from '../ChordFingeringPanel'
import { BEGINNER_CHORDS, GUITAR_STRINGS, playGuitarChord, playGuitarNote, unlockGuitarAudio } from '../../lib/guitarAudio'

type Tab = 'strings' | 'chords' | 'rhythm'

type Props = {
  open: boolean
  initialTab?: Tab
  onClose: () => void
  onStartPractice?: () => void
}

const TABS: { id: Tab; label: string }[] = [
  { id: 'strings', label: '🎸 六根弦' },
  { id: 'chords', label: '✨ 和弦馆' },
  { id: 'rhythm', label: '🥁 律动岛' },
]

const DOPAMINE_STRINGS: ReadonlyArray<{ color: string; lip: string; soft: string }> = [
  { color: '#1CB0F6', lip: '#1899D6', soft: '#E8F7FF' },
  { color: '#FFC800', lip: '#E5B400', soft: '#FFF9DF' },
  { color: '#CE82FF', lip: '#A568CC', soft: '#F8EEFF' },
  { color: '#58CC02', lip: '#46A302', soft: '#EEFCE2' },
  { color: '#FF9600', lip: '#E58700', soft: '#FFF3DF' },
  { color: '#1CB0F6', lip: '#1899D6', soft: '#E8F7FF' },
]

const PATTERN = ['↓', '·', '↓', '↑', '·', '↑', '↓', '↑'] as const
const BEAT_LABELS = ['1', '&', '2', '&', '3', '&', '4', '&'] as const
const LOOP = ['C', 'G', 'Am', 'Em'] as const

function SoundWaveSvg({ size = 14 }: { size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 20 20"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="guitar-sound-svg"
    >
      <path d="M3.5 7.5H6.8L10.8 4.2V15.8L6.8 12.5H3.5V7.5Z" fill="currentColor" stroke="none" />
      <path d="M13.5 7.2C14.7 8.4 14.7 11.6 13.5 12.8" />
      <path d="M15.8 5.2C18 7.5 18 12.5 15.8 14.8" />
    </svg>
  )
}

export function GuitarPlaygroundModal({ open, initialTab = 'strings', onClose, onStartPractice }: Props) {
  const [tab, setTab] = useState<Tab>(initialTab)
  const [selectedString, setSelectedString] = useState(GUITAR_STRINGS[0])
  const [vibrating, setVibrating] = useState<number | null>(null)
  const [soundPulse, setSoundPulse] = useState(false)
  const [chordId, setChordId] = useState('Em')
  const [chordFeedback, setChordFeedback] = useState('')
  const [challenge, setChallenge] = useState<number | null>(null)
  const [challengeWon, setChallengeWon] = useState(false)
  const [streak, setStreak] = useState(0)
  const [message, setMessage] = useState('先听声音，再点亮唱歌的那根弦。')
  const [playing, setPlaying] = useState(false)
  const [beat, setBeat] = useState(0)

  const dialogRef = useRef<HTMLDivElement>(null)
  const vibrationTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const soundPulseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const chord = BEGINNER_CHORDS.find((item) => item.id === chordId) ?? BEGINNER_CHORDS[0]

  function triggerSoundPulse() {
    setSoundPulse(true)
    if (soundPulseTimer.current) clearTimeout(soundPulseTimer.current)
    soundPulseTimer.current = setTimeout(() => {
      setSoundPulse(false)
      soundPulseTimer.current = null
    }, 950)
  }

  useEffect(() => {
    if (!open) {
      setPlaying(false)
      setBeat(0)
      setVibrating(null)
      setSoundPulse(false)
      return
    }
    setTab(initialTab)
  }, [open, initialTab])

  useEffect(() => {
    if (!open) return
    const previous = document.activeElement as HTMLElement | null
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    dialogRef.current?.focus()

    const handleEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    window.addEventListener('keydown', handleEscape)

    return () => {
      window.removeEventListener('keydown', handleEscape)
      document.body.style.overflow = previousOverflow
      if (vibrationTimer.current) {
        clearTimeout(vibrationTimer.current)
        vibrationTimer.current = null
      }
      if (soundPulseTimer.current) {
        clearTimeout(soundPulseTimer.current)
        soundPulseTimer.current = null
      }
      previous?.focus()
    }
  }, [open, onClose])

  useEffect(() => {
    if (!open || tab !== 'rhythm' || !playing) return
    let position = 0
    const tick = () => {
      const slot = position % 32
      setBeat(slot)
      const chordName = LOOP[Math.floor(slot / 8) % LOOP.length]
      const current = BEGINNER_CHORDS.find((item) => item.id === chordName) ?? BEGINNER_CHORDS[0]
      const symbol = PATTERN[slot % PATTERN.length]
      if (symbol === '↓') playGuitarChord(current.frets, 'strum', 'down')
      else if (symbol === '↑') playGuitarChord(current.frets, 'strum', 'up')
      position += 1
    }
    tick()
    const timer = setInterval(tick, 300)
    return () => clearInterval(timer)
  }, [open, tab, playing])

  function tapString(string: (typeof GUITAR_STRINGS)[number]) {
    void unlockGuitarAudio()
    playGuitarNote(string.stringNumber, 0)
    triggerSoundPulse()
    setSelectedString(string)
    setVibrating(string.stringNumber)
    if (vibrationTimer.current) clearTimeout(vibrationTimer.current)
    vibrationTimer.current = setTimeout(() => {
      setVibrating(null)
      vibrationTimer.current = null
    }, 480)

    if (challenge !== null) {
      if (string.stringNumber === challenge) {
        setStreak((value) => value + 1)
        setChallengeWon(true)
        setMessage(`🎉 找到啦！正是 ${string.label}！`)
        setChallenge(null)
      } else {
        setStreak(0)
        setChallengeWon(false)
        setMessage('很接近啦，再听一次目标音，慢慢找。')
        playGuitarNote(challenge, 0)
      }
    }
  }

  function startEarChallenge() {
    void unlockGuitarAudio()
    const target = GUITAR_STRINGS[Math.floor(Math.random() * GUITAR_STRINGS.length)]
    setChallenge(target.stringNumber)
    setChallengeWon(false)
    setMessage('哪根弦在唱歌？点一根彩色琴弦试试看。')
    playGuitarNote(target.stringNumber, 0)
    triggerSoundPulse()
  }

  function switchTab(nextTab: Tab) {
    setTab(nextTab)
    setPlaying(false)
    setBeat(0)
  }

  if (!open) return null

  const activeLoopChord = LOOP[Math.floor(beat / 8) % LOOP.length]

  const modalContent = (
    <div
      className="guitar-modal-backdrop"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div
        ref={dialogRef}
        tabIndex={-1}
        role="dialog"
        aria-modal="true"
        aria-label="吉他趣味声音实验室"
        className="guitar-playground"
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            event.stopPropagation()
            onClose()
            return
          }
          if (event.key === 'Tab') {
            const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
            if (!buttons.length) return
            const first = buttons[0]
            const last = buttons[buttons.length - 1]
            if (event.shiftKey && (document.activeElement === first || document.activeElement === event.currentTarget)) {
              event.preventDefault()
              last.focus()
            } else if (!event.shiftKey && document.activeElement === last) {
              event.preventDefault()
              first.focus()
            }
          }
        }}
      >
        <div className="guitar-modal-top">
          <header className="guitar-modal-header">
            <div className="guitar-modal-title-wrap">
              <small className="guitar-modal-kicker">动手听见音乐</small>
              <h2>吉他趣味声音实验室</h2>
            </div>
            <button type="button" className="guitar-close-btn" aria-label="关闭声音实验室" onClick={onClose}>
              ×
            </button>
          </header>

          <div
            className="guitar-tabs"
            role="tablist"
            aria-label="声音玩法"
            onKeyDown={(event) => {
              const currentIndex = TABS.findIndex((item) => item.id === tab)
              if (event.key === 'ArrowRight') {
                event.preventDefault()
                switchTab(TABS[(currentIndex + 1) % TABS.length].id)
              } else if (event.key === 'ArrowLeft') {
                event.preventDefault()
                switchTab(TABS[(currentIndex - 1 + TABS.length) % TABS.length].id)
              }
            }}
          >
            {TABS.map((item) => (
              <button
                type="button"
                key={item.id}
                role="tab"
                id={`guitar-tab-${item.id}`}
                className={`guitar-tab-btn ${tab === item.id ? 'is-active' : ''}`}
                aria-controls="guitar-playground-panel"
                aria-selected={tab === item.id}
                onClick={() => switchTab(item.id)}
              >
                {item.label}
              </button>
            ))}
          </div>
        </div>

        <section
          id="guitar-playground-panel"
          className="guitar-modal-body"
          role="tabpanel"
          aria-labelledby={`guitar-tab-${tab}`}
        >
          {tab === 'strings' && (
            <>
              <p className="guitar-panel-intro">轻点彩色琴弦，听听六根空弦的不同音色。</p>
              <div className="guitar-wood" aria-label="互动六弦">
                <span className="guitar-soundhole" aria-hidden="true" />
                {GUITAR_STRINGS.map((string, index) => {
                  const palette = DOPAMINE_STRINGS[index % DOPAMINE_STRINGS.length]
                  const style = {
                    '--str-color': palette.color,
                    '--str-lip': palette.lip,
                    '--str-soft': palette.soft,
                  } as CSSProperties
                  return (
                    <button
                      type="button"
                      key={string.stringNumber}
                      style={style}
                      className={`guitar-string-touch guitar-string-row ${vibrating === string.stringNumber ? 'is-vibrating' : ''} ${selectedString.stringNumber === string.stringNumber ? 'is-selected' : ''}`}
                      aria-label={`拨响${string.label}`}
                      onClick={() => tapString(string)}
                    >
                      <b className="guitar-string-num">{string.stringNumber}弦</b>
                      <span className="guitar-string-track" aria-hidden="true">
                        <span
                          className="guitar-string-line"
                          style={{ height: `${3 + (string.stringNumber - 1) * 0.85}px` }}
                        />
                      </span>
                      <small className="guitar-string-note">{string.note}</small>
                    </button>
                  )
                })}
              </div>

              <div className="guitar-note-card" aria-live="polite">
                <div className="guitar-note-card-head">
                  <span
                    className="guitar-string-dot"
                    style={{
                      background:
                        DOPAMINE_STRINGS[
                          Math.max(0, GUITAR_STRINGS.findIndex((s) => s.stringNumber === selectedString.stringNumber)) %
                            DOPAMINE_STRINGS.length
                        ].color,
                    }}
                    aria-hidden="true"
                  />
                  <b>{selectedString.label}</b>
                  <span className="guitar-note-pill">{selectedString.note}</span>
                  {(vibrating === selectedString.stringNumber || soundPulse) && (
                    <span className="guitar-pluck-chip">
                      <SoundWaveSvg size={13} />
                      <span>已发声</span>
                    </span>
                  )}
                </div>
                <p>{selectedString.kidTip}</p>
              </div>

              <div className={`guitar-ear-challenge guitar-challenge ${challengeWon ? 'is-won' : ''}`}>
                <div className="guitar-ear-head">
                  <h3>👂 听音寻弦</h3>
                  <span className="guitar-streak-pill">🔥 连续 {streak} 次</span>
                </div>
                <div className="guitar-ear-controls">
                  <button type="button" className="guitar-action" onClick={startEarChallenge}>
                    {challenge !== null ? '🎲 换一题听声音' : '🎧 出题听声音'}
                  </button>
                  {challenge !== null && (
                    <button
                      type="button"
                      className="guitar-secondary-btn"
                      onClick={() => {
                        void unlockGuitarAudio()
                        playGuitarNote(challenge, 0)
                        triggerSoundPulse()
                      }}
                    >
                      <SoundWaveSvg size={14} />
                      <span>再听一遍</span>
                    </button>
                  )}
                </div>
                <p aria-live="polite">{message}</p>
              </div>
            </>
          )}

          {tab === 'chords' && (
            <>
              <div className="guitar-chord-pills" role="group" aria-label="选择和弦">
                {BEGINNER_CHORDS.map((item) => (
                  <button
                    type="button"
                    key={item.id}
                    className={`guitar-chord-pill ${item.id === chordId ? 'is-selected' : ''}`}
                    aria-pressed={item.id === chordId}
                    onClick={() => {
                      void unlockGuitarAudio()
                      setChordId(item.id)
                      setChordFeedback('')
                    }}
                  >
                    {item.name}
                  </button>
                ))}
              </div>

              <ChordFingeringPanel chordName={chord.name} />

              <div className="guitar-chord-actions-row">
                <button
                  type="button"
                  className="guitar-secondary-btn"
                  onClick={() => {
                    void unlockGuitarAudio()
                    playGuitarChord(chord.frets, 'strum')
                    triggerSoundPulse()
                    setChordFeedback(`已发声 · 整把扫弦 ${chord.name}`)
                  }}
                >
                  ↓ 整把扫弦试听
                </button>
                <button
                  type="button"
                  className="guitar-secondary-btn"
                  onClick={() => {
                    void unlockGuitarAudio()
                    playGuitarChord(chord.frets, 'arpeggio')
                    triggerSoundPulse()
                    setChordFeedback(`已发声 · 逐弦分解 ${chord.name}`)
                  }}
                >
                  🎵 逐弦分解试听
                </button>
              </div>
              {chordFeedback && (
                <p className="guitar-audio-status" aria-live="polite">
                  <SoundWaveSvg size={14} />
                  <span>{chordFeedback}</span>
                </p>
              )}
            </>
          )}

          {tab === 'rhythm' && (
            <div className="guitar-rhythm">
              <h3>跟着箭头，轻轻摇摆</h3>
              <p className="guitar-panel-intro">4/4 拍民谣扫弦 · C → G → Am → Em 循环</p>

              <div className="guitar-loop-chords" aria-label="和弦循环顺序">
                {LOOP.map((name, index) => (
                  <span
                    key={name}
                    className={`guitar-loop-chip ${playing && Math.floor(beat / 8) % LOOP.length === index ? 'is-active' : ''}`}
                  >
                    {name}
                  </span>
                ))}
              </div>

              <div className="guitar-pattern" aria-label="四拍民谣扫弦节奏">
                {PATTERN.map((symbol, index) => (
                  <div
                    key={index}
                    className={`guitar-beat-cell ${playing && beat % PATTERN.length === index ? 'is-active' : ''} ${symbol === '·' ? 'is-rest' : ''}`}
                  >
                    <span className="guitar-beat-arrow">{symbol}</span>
                    <small className="guitar-beat-count">{BEAT_LABELS[index]}</small>
                  </div>
                ))}
              </div>

              <p className="guitar-rhythm-status" aria-live="polite">
                {playing ? (
                  <>
                    <SoundWaveSvg size={14} />
                    <span>正在播放 {activeLoopChord} 和弦 · 跟着亮格轻晃手腕</span>
                  </>
                ) : (
                  '圆点处手腕顺势空挥不碰弦。'
                )}
              </p>

              <button
                type="button"
                className={playing ? 'guitar-secondary-btn guitar-rhythm-toggle' : 'guitar-action guitar-rhythm-toggle'}
                aria-pressed={playing}
                onClick={() => {
                  void unlockGuitarAudio()
                  if (playing) {
                    setPlaying(false)
                    setBeat(0)
                  } else {
                    triggerSoundPulse()
                    setPlaying(true)
                  }
                }}
              >
                {playing ? '■ 停止律动' : '▶ 播放律动'}
              </button>
            </div>
          )}
        </section>

        {onStartPractice && (
          <footer className="guitar-modal-footer">
            <button
              type="button"
              className="guitar-action guitar-practice-cta"
              onClick={() => {
                setPlaying(false)
                setBeat(0)
                onStartPractice()
              }}
            >
              带着手感去练琴 →
            </button>
          </footer>
        )}
      </div>
    </div>
  )

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent
}
