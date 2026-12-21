import { useEffect, useRef, useState } from 'react'
import { Volume2 } from 'lucide-react'
import {
  GuitarTunerController,
  TUNER_STRINGS,
  type TunerPitchStatus,
  type TunerState,
  type TunerStringTarget,
} from '../../lib/audio/tuner'
import { playGuitarNote, unlockGuitarAudio } from '../../lib/guitarAudio'
import './guitar-toolbox.css'

const GAUGE_CX = 130
const GAUGE_CY = 126
const GAUGE_RADIUS = 94

function polarPoint(cx: number, cy: number, radius: number, angleDeg: number): { x: number; y: number } {
  const rad = (angleDeg * Math.PI) / 180
  return {
    x: Number((cx + radius * Math.sin(rad)).toFixed(2)),
    y: Number((cy - radius * Math.cos(rad)).toFixed(2)),
  }
}

function describeArc(cx: number, cy: number, radius: number, startDeg: number, endDeg: number): string {
  const start = polarPoint(cx, cy, radius, startDeg)
  const end = polarPoint(cx, cy, radius, endDeg)
  const largeArcFlag = Math.abs(endDeg - startDeg) > 180 ? 1 : 0
  return `M ${start.x} ${start.y} A ${radius} ${radius} 0 ${largeArcFlag} 1 ${end.x} ${end.y}`
}

function pitchStatusCopy(status: TunerPitchStatus, listening: boolean): string {
  if (status === 'in-tune') return '已调准'
  if (status === 'flat') return '琴音偏低'
  if (status === 'sharp') return '琴音偏高'
  return listening ? '请单拨一根琴弦' : '标准音参考 · 听音对弦'
}

function statusClassSuffix(status: TunerPitchStatus): string {
  if (status === 'in-tune') return ' is-in-tune'
  if (status === 'flat') return ' is-flat'
  if (status === 'sharp') return ' is-sharp'
  return ''
}

function needleColor(status: TunerPitchStatus): string {
  if (status === 'in-tune') return '#58CC02'
  if (status === 'flat') return '#FF9600'
  if (status === 'sharp') return '#FF4B4B'
  return '#1CB0F6'
}

export type GuitarTunerProps = {
  controller?: GuitarTunerController
}

const TICK_MARKS = [-50, -25, -5, 0, 5, 25, 50] as const

export function GuitarTuner({ controller: externalController }: GuitarTunerProps) {
  const ownedControllerRef = useRef<GuitarTunerController | null>(null)
  if (!externalController && !ownedControllerRef.current) {
    ownedControllerRef.current = new GuitarTunerController()
  }
  const controller = externalController ?? ownedControllerRef.current!

  const [state, setState] = useState<TunerState>(() => controller.getState())
  const [ringingString, setRingingString] = useState<number | null>(null)
  const ringTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => {
    const unsubscribe = controller.subscribe(setState)
    return () => {
      unsubscribe()
      controller.stop()
      if (ownedControllerRef.current) {
        ownedControllerRef.current.destroy()
        ownedControllerRef.current = null
      }
      if (ringTimerRef.current) {
        clearTimeout(ringTimerRef.current)
        ringTimerRef.current = null
      }
    }
  }, [controller])

  const isAutoMode = state.mode === 'auto'
  const needleAngle = Math.max(-75, Math.min(75, (state.cents / 50) * 75))
  const activeColor = needleColor(state.pitchStatus)
  const statusSuffix = statusClassSuffix(state.pitchStatus)

  const handleToggleAutoMode = () => {
    if (isAutoMode) {
      controller.setMode(state.targetString.stringNumber)
    } else {
      controller.setMode('auto')
    }
  }

  const handleStringClick = (target: TunerStringTarget) => {
    unlockGuitarAudio()
    playGuitarNote(target.stringNumber, 0)
    if (!isAutoMode) {
      controller.setMode(target.stringNumber)
    } else {
      controller.selectReferenceString(target.stringNumber)
    }
    setRingingString(target.stringNumber)
    if (ringTimerRef.current) clearTimeout(ringTimerRef.current)
    ringTimerRef.current = setTimeout(() => {
      setRingingString(null)
      ringTimerRef.current = null
    }, 480)
  }

  const handleToggleListening = async () => {
    if (state.listening) {
      controller.stop()
      return
    }
    await controller.start()
  }

  const trackArc = describeArc(GAUGE_CX, GAUGE_CY, GAUGE_RADIUS, -75, 75)
  const sweetSpotArc = describeArc(GAUGE_CX, GAUGE_CY, GAUGE_RADIUS, -8.5, 8.5)

  const formattedCents =
    state.frequencyHz !== null
      ? `${state.cents > 0 ? '+' : ''}${Math.round(state.cents)} 音分`
      : `目标 ${state.targetString.freq.toFixed(2)} Hz`

  const displayedHz =
    state.frequencyHz !== null
      ? `${state.frequencyHz.toFixed(1)} Hz · ${formattedCents}`
      : `标准音参考 ${state.targetString.freq.toFixed(2)} Hz`

  return (
    <section className="duo-tuner-card" aria-label="调音器">
      <div className="duo-tuner-top">
        <span className="duo-tuner-heading">
          <Volume2 size={16} aria-hidden="true" style={{ color: '#1CB0F6', flexShrink: 0 }} />
          点按琴弦试听标准音
        </span>
        <button
          type="button"
          className={`duo-tuner-auto-pill${isAutoMode ? ' is-active' : ''}`}
          aria-pressed={isAutoMode}
          onClick={handleToggleAutoMode}
        >
          自动识弦
        </button>
      </div>

      <div className={`duo-tuner-gauge-panel${statusSuffix}`}>
        <svg
          className="duo-tuner-svg"
          viewBox="0 0 260 142"
          role="img"
          aria-label={`音分表盘：${state.targetString.code} ${pitchStatusCopy(state.pitchStatus, state.listening)}`}
        >
          {/* Base semicircle arc */}
          <path
            d={trackArc}
            fill="none"
            stroke="#E5E5E5"
            strokeWidth="12"
            strokeLinecap="round"
          />

          {/* In-tune green sweet spot arc */}
          <path
            d={sweetSpotArc}
            fill="none"
            stroke="#58CC02"
            strokeWidth="14"
            strokeLinecap="round"
            className={state.inTune ? 'duo-tuner-glow' : undefined}
          />

          {/* Radial tick marks */}
          {TICK_MARKS.map((centsMark) => {
            const deg = (centsMark / 50) * 75
            const outer = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_RADIUS + 11, deg)
            const inner = polarPoint(GAUGE_CX, GAUGE_CY, GAUGE_RADIUS + (centsMark === 0 ? 1 : 4), deg)
            return (
              <line
                key={centsMark}
                x1={inner.x}
                y1={inner.y}
                x2={outer.x}
                y2={outer.y}
                stroke={centsMark === 0 ? '#58CC02' : '#C4C4C4'}
                strokeWidth={centsMark === 0 ? 3 : 2}
                strokeLinecap="round"
              />
            )
          })}

          {/* Flat / Sharp labels */}
          <text x="26" y="132" fontSize="12" fontWeight="800" fill="#FF9600" textAnchor="middle">
            -50
          </text>
          <text x="130" y="16" fontSize="12" fontWeight="900" fill="#58CC02" textAnchor="middle">
            0
          </text>
          <text x="234" y="132" fontSize="12" fontWeight="800" fill="#FF4B4B" textAnchor="middle">
            +50
          </text>

          {/* Animated pointer needle */}
          <g
            className={`duo-tuner-needle${state.inTune ? ' duo-tuner-glow' : ''}`}
            transform={`rotate(${needleAngle} ${GAUGE_CX} ${GAUGE_CY})`}
          >
            <line
              x1={GAUGE_CX}
              y1={GAUGE_CY}
              x2={GAUGE_CX}
              y2={GAUGE_CY - GAUGE_RADIUS + 12}
              stroke={activeColor}
              strokeWidth="5"
              strokeLinecap="round"
            />
            <circle cx={GAUGE_CX} cy={GAUGE_CY} r="9" fill="#FFFFFF" stroke={activeColor} strokeWidth="4" />
          </g>
        </svg>

        <div className="duo-tuner-readout">
          <div className="duo-tuner-note-row">
            <span className={`duo-tuner-note${statusSuffix}`}>{state.targetString.code}</span>
            <span className="duo-tuner-hz">{state.targetString.note}</span>
          </div>
          <span className="duo-tuner-hz">{displayedHz}</span>
          <span className={`duo-tuner-badge${statusSuffix}`} role="status">
            {pitchStatusCopy(state.pitchStatus, state.listening)}
          </span>
        </div>
      </div>

      <div className="duo-tuner-strings-section">
        <div className="duo-tuner-strings-head">
          <span>标准六弦（6E → 1E）</span>
          <span style={{ whiteSpace: 'nowrap', flexShrink: 0 }}>
            {isAutoMode ? '自动识弦中' : `已锁 ${state.targetString.code} 弦`}
          </span>
        </div>

        <div className="duo-tuner-strings-grid" role="group" aria-label="标准音参考琴弦">
          {TUNER_STRINGS.map((item) => {
            const isTarget = state.targetString.stringNumber === item.stringNumber
            const isInTuneTarget = isTarget && state.inTune
            const isRinging = ringingString === item.stringNumber
            return (
              <button
                key={item.stringNumber}
                type="button"
                className={`duo-tuner-string-btn${isInTuneTarget ? ' is-in-tune' : isTarget ? ' is-target' : ''}${isRinging ? ' is-ringing' : ''}`}
                aria-label={`标准音参考 ${item.code} (${item.freq.toFixed(2)} Hz)`}
                aria-pressed={!isAutoMode && isTarget}
                onClick={() => handleStringClick(item)}
              >
                <span className="duo-tuner-string-code">{item.code}</span>
                <span className="duo-tuner-string-freq">{Math.round(item.freq)}Hz</span>
              </button>
            )
          })}
        </div>
      </div>

      <button
        type="button"
        className={`duo-tuner-primary-btn${state.listening ? ' is-listening' : ''}`}
        aria-pressed={state.listening}
        onClick={() => void handleToggleListening()}
      >
        {state.listening ? '停止拾音' : '开启拾音调弦'}
      </button>

      {state.statusMessage && (
        <p className="duo-tuner-notice" role="status">
          {state.statusMessage}
        </p>
      )}
    </section>
  )
}
