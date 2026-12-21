import { findChordFingerings, type ChordFingeringCandidate, type GuitarString } from '../lib/chords/fingerings'
import './GuitarLearningPanels.css'

type ChordMoodMeta = {
  mood: string
  switchTip: string
}

const CHORD_META: Record<string, ChordMoodMeta> = {
  Em: {
    mood: '🧭 神秘冒险',
    switchTip: '换弦贴士：只需两根手指并排落 2 品，适合做第一把入门和弦。',
  },
  Am: {
    mood: '🌙 温柔抒情',
    switchTip: '换弦贴士：保持食指落在 2 弦 1 品不动，转到 C 和弦超顺手。',
  },
  C: {
    mood: '☀️ 开心明亮',
    switchTip: '换弦贴士：指尖尽量垂直立起，留出 1 弦与 3 弦空弦空间不碰闷。',
  },
  G: {
    mood: '☀️ 开心明亮',
    switchTip: '换弦贴士：先落低音 6 弦 3 品稳住重心，再自然舒展按好 1 弦。',
  },
  D: {
    mood: '☀️ 开心明亮',
    switchTip: '换弦贴士：三指像小三角聚在 1–3 弦，扫弦时从 4 弦起扫最清亮。',
  },
  Dm: {
    mood: '🧭 神秘冒险',
    switchTip: '换弦贴士：与 D 和弦手型接近，把 1 弦换到食指 1 品即可完成切换。',
  },
  E: {
    mood: '✨ 饱满有力',
    switchTip: '换弦贴士：在 Em 基础上加上食指 3 弦 1 品，6 根弦可全部扫响。',
  },
  A: {
    mood: '☀️ 明快温暖',
    switchTip: '换弦贴士：三指紧凑排在 2 品内，靠向品丝右侧按压更省力。',
  },
  F: {
    mood: '🌟 进阶挑战',
    switchTip: '换弦贴士：食指微微侧转用外侧贴紧 1 品，拇指落在琴颈正后方借力。',
  },
}

const STRING_ORDER: GuitarString[] = [6, 5, 4, 3, 2, 1]
const STRING_OPEN_NAMES: Record<GuitarString, string> = {
  6: '6E',
  5: '5A',
  4: '4D',
  3: '3G',
  2: '2B',
  1: '1e',
}

export function ChordFingeringPanel({
  chordName,
  onSelect,
}: {
  chordName: string
  onSelect?: (candidate: ChordFingeringCandidate) => void
}) {
  const result = findChordFingerings(chordName)
  if (result.status === 'missing') {
    return (
      <section className="chord-fingering-panel" aria-label="和弦指法">
        <p>{result.message}</p>
      </section>
    )
  }

  const candidate = result.candidates[0]
  const meta = CHORD_META[result.chordName] ?? {
    mood: '✨ 常用和弦',
    switchTip: '换弦贴士：指尖垂直立起靠近品丝按压，逐弦轻拨确认颗颗清脆。',
  }
  const steps = candidate.fingerGuide
    .split('；')
    .map((item) => item.trim())
    .filter(Boolean)

  return (
    <section className="chord-fingering-panel" aria-label={`${result.chordName} 和弦指法`}>
      <div className="chord-fingering-layout">
        <div className="chord-diagram-card">
          <ChordDiagram chordName={result.chordName} candidate={candidate} />
        </div>

        <div className="chord-guide-col">
          <header className="chord-guide-header">
            <h2>{result.chordName} 和弦指法</h2>
            <span className="chord-mood-chip">{meta.mood}</span>
          </header>

          <p className="chord-difficulty-line">
            {candidate.barres.length ? `横按：${candidate.barres.length} 处` : '无需横按'} · {candidate.difficulty.openStrings} 根空弦
          </p>

          {steps.length > 0 && (
            <ol className="chord-finger-steps" aria-label="按弦步骤">
              {steps.map((step, index) => (
                <li key={step}>
                  <span className="chord-step-index" aria-hidden="true">
                    {index + 1}
                  </span>
                  <span>{step}</span>
                </li>
              ))}
            </ol>
          )}

          <div className="chord-strum-box">
            <p className="chord-strum-instruction">{candidate.strum.instruction}</p>
            <p className="chord-switch-tip">{meta.switchTip}</p>
          </div>

          {onSelect && (
            <button type="button" className="chord-select-btn" onClick={() => onSelect(candidate)}>
              使用此指法
            </button>
          )}
        </div>
      </div>

      <small className="chord-panel-footnote">标准六弦指法 · 按好后逐弦轻拨，听听每根弦是否颗颗清晰。</small>
    </section>
  )
}

function ChordDiagram({ chordName, candidate }: { chordName: string; candidate: ChordFingeringCandidate }) {
  const byString = new Map(candidate.positions.map((position) => [position.string, position]))
  const frettedValues = candidate.positions
    .map((position) => position.fret)
    .filter((fret): fret is number => fret !== null && fret > 0)
  const maxFret = frettedValues.length ? Math.max(...frettedValues) : 4
  const minFret = frettedValues.length ? Math.min(...frettedValues) : 1
  const baseFret = maxFret > 4 ? minFret : 1
  const fretCount = 4

  const startX = 32
  const stringGap = 24
  const topY = 36
  const fretHeight = 30
  const boardWidth = stringGap * 5
  const boardHeight = fretHeight * fretCount

  const xOfString = (stringNumber: GuitarString) => startX + (6 - stringNumber) * stringGap
  const yOfFretCenter = (fret: number) => topY + (fret - baseFret + 0.5) * fretHeight

  const coveredByBarre = new Set<string>()
  for (const barre of candidate.barres) {
    const hi = Math.max(barre.fromString, barre.toString)
    const lo = Math.min(barre.fromString, barre.toString)
    for (let s = lo; s <= hi; s += 1) {
      coveredByBarre.add(`${s}:${barre.fret}`)
    }
  }

  return (
    <div className="chord-diagram chord-diagram-svg-wrap" aria-label={`${chordName} 六线和弦图`}>
      <svg
        className="chord-svg"
        viewBox="0 0 184 188"
        width="100%"
        role="img"
        aria-label={`${chordName} 6弦4品指板图`}
      >
        {/* Wooden fret board background */}
        <rect
          x={startX - 6}
          y={topY}
          width={boardWidth + 12}
          height={boardHeight}
          rx={8}
          className="chord-svg-board"
        />

        {/* Top Nut (thick wooden nut at fret 1, or fret indicator if higher) */}
        {baseFret === 1 ? (
          <rect
            x={startX - 6}
            y={topY - 5}
            width={boardWidth + 12}
            height={8}
            rx={3}
            className="chord-svg-nut"
          />
        ) : (
          <text x={11} y={topY + fretHeight * 0.6} className="chord-svg-fret-num" textAnchor="middle">
            {baseFret}品
          </text>
        )}

        {/* Horizontal metallic fret wires (4 frets) */}
        {Array.from({ length: fretCount }, (_, idx) => {
          const y = topY + (idx + 1) * fretHeight
          return (
            <line
              key={`fret-${idx}`}
              x1={startX - 4}
              y1={y}
              x2={startX + boardWidth + 4}
              y2={y}
              className="chord-svg-fret-wire"
            />
          )
        })}

        {/* Subtle left fret numbers 1-4 */}
        {baseFret === 1 &&
          Array.from({ length: fretCount }, (_, idx) => (
            <text
              key={`fnum-${idx}`}
              x={14}
              y={topY + (idx + 0.5) * fretHeight + 4}
              className="chord-svg-fret-num"
              textAnchor="middle"
            >
              {idx + 1}
            </text>
          ))}

        {/* 6 Vertical metallic strings (left-to-right: 6 -> 1, graduated thickness) */}
        {STRING_ORDER.map((stringNumber) => {
          const x = xOfString(stringNumber)
          const strokeWidth = 1.15 + (stringNumber - 1) * 0.28
          return (
            <line
              key={`str-${stringNumber}`}
              x1={x}
              y1={topY + 2}
              x2={x}
              y2={topY + boardHeight}
              strokeWidth={strokeWidth}
              className="chord-svg-string"
            />
          )
        })}

        {/* Barre pills (if any) */}
        {candidate.barres.map((barre) => {
          const x1 = xOfString(barre.fromString)
          const x2 = xOfString(barre.toString)
          const left = Math.min(x1, x2) - 10
          const width = Math.abs(x2 - x1) + 20
          const cy = yOfFretCenter(barre.fret)
          return (
            <g key={`barre-${barre.fret}-${barre.finger}`}>
              <rect x={left} y={cy - 10} width={width} height={20} rx={10} className="chord-svg-dot" />
              <text x={(x1 + x2) / 2} y={cy + 4.5} textAnchor="middle" className="chord-svg-finger-num">
                {barre.finger}
              </text>
            </g>
          )
        })}

        {/* Top open/mute markers + fretted finger dots + bottom string labels */}
        {STRING_ORDER.map((stringNumber) => {
          const position = byString.get(stringNumber)
          const x = xOfString(stringNumber)
          const fret = position?.fret ?? null
          const inBarre = fret !== null && fret > 0 && coveredByBarre.has(`${stringNumber}:${fret}`)

          return (
            <g key={`marker-${stringNumber}`}>
              {fret === null && (
                <text x={x} y={22} textAnchor="middle" className="chord-svg-mute">
                  ×
                </text>
              )}
              {fret === 0 && (
                <g>
                  <circle cx={x} cy={17} r={6.5} className="chord-svg-open" />
                  <title>空弦 O</title>
                </g>
              )}
              {fret !== null && fret > 0 && !inBarre && (
                <g>
                  <circle cx={x} cy={yOfFretCenter(fret)} r={10.5} className="chord-svg-dot" />
                  <text
                    x={x}
                    y={yOfFretCenter(fret) + 4.2}
                    textAnchor="middle"
                    className="chord-svg-finger-num"
                  >
                    {position?.finger ?? fret}
                  </text>
                </g>
              )}
              <text x={x} y={topY + boardHeight + 19} textAnchor="middle" className="chord-svg-str-label">
                {STRING_OPEN_NAMES[stringNumber]}
              </text>
            </g>
          )
        })}
      </svg>
    </div>
  )
}
