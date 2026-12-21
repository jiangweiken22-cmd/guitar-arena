import '../../styles/ai-tutor-remote-v8.css'
import '../../styles/remote-teaching-v85.css'
import { useEffect, useRef, useState } from 'react'
import { STANDARD_CHORD_LIBRARY, type ChordDiagramSpec } from '../../lib/api/aiTutor'
import { playGuitarChord, playGuitarNote, unlockGuitarAudio } from '../../lib/guitarAudio'

export type StandardSevenChordKey = 'C' | 'G' | 'Am' | 'Em' | 'F' | 'D' | 'Dm'

export type StandardChordPreset = ChordDiagramSpec & {
  key: StandardSevenChordKey
  drill: string
  drillEn: string
  bpm: number
  minutes: number
}

export const STANDARD_SEVEN_CHORD_KEYS: readonly StandardSevenChordKey[] = [
  'C',
  'G',
  'Am',
  'Em',
  'F',
  'D',
  'Dm',
] as const

/**
 * 标准 7 大和弦预置数据表（与 design/figma-v8-code-layer/app.js 100% 同步）：
 * frets 从 6 弦（粗低音 E）到 1 弦（细高音 e）：-1 = ✕ 闷音，0 = ○ 空弦，>=1 = 品位。
 */
export const STANDARD_SEVEN_CHORDS: Record<StandardSevenChordKey, StandardChordPreset> = {
  C: {
    key: 'C',
    chordName: 'C',
    title: 'C 和弦指板点位（x32010）',
    frets: [-1, 3, 2, 0, 1, 0],
    fingers: [0, 3, 2, 0, 1, 0],
    fingerHint: '①食指 2弦1品 · ②中指 4弦2品 · ③无名指 5弦3品（第一关节立起来，让 1 弦空弦清脆响起）',
    drill: '⏱️ 建议微练习：C ↔ Am 保留指无声落指 5 分钟 · 56 BPM',
    drillEn: '⏱️ Drill: C ↔ Am anchor-finger silent switches · 5 min · 56 BPM',
    bpm: 56,
    minutes: 5,
  },
  G: {
    key: 'G',
    chordName: 'G',
    title: 'G 和弦指板点位（320003）',
    frets: [3, 2, 0, 0, 0, 3],
    fingers: [2, 1, 0, 0, 0, 3],
    fingerHint: '①食指 5弦2品 · ②中指 6弦3品 · ③无名指 1弦3品（手掌微拱，中间 4/3/2 空弦自然共鸣）',
    drill: '⏱️ 建议微练习：G 大三六弦分解音色检查 4 分钟 · 60 BPM',
    drillEn: '⏱️ Drill: G major 6-string arpeggio clarity check · 4 min · 60 BPM',
    bpm: 60,
    minutes: 4,
  },
  Am: {
    key: 'Am',
    chordName: 'Am',
    title: 'Am 和弦指板点位（x02210）',
    frets: [-1, 0, 2, 2, 1, 0],
    fingers: [0, 0, 2, 3, 1, 0],
    fingerHint: '①食指 2弦1品 · ②中指 4弦2品 · ③无名指 3弦2品（换 C 和弦时食指与中指不动，只挪无名指！）',
    drill: '⏱️ 建议微练习：Am → C 黄金保留指切换 5 分钟 · 58 BPM',
    drillEn: '⏱️ Drill: Am → C anchor-finger switch · 5 min · 58 BPM',
    bpm: 58,
    minutes: 5,
  },
  Em: {
    key: 'Em',
    chordName: 'Em',
    title: 'Em 和弦指板点位（022000）',
    frets: [0, 2, 2, 0, 0, 0],
    fingers: [0, 2, 3, 0, 0, 0],
    fingerHint: '②中指 5弦2品 · ③无名指 4弦2品（六根弦全都可以扫响，最适合新手练扫弦律动）',
    drill: '⏱️ 建议微练习：Em 稳定四分音符下扫弦 3 分钟 · 66 BPM',
    drillEn: '⏱️ Drill: Em steady quarter-note downstrums · 3 min · 66 BPM',
    bpm: 66,
    minutes: 3,
  },
  F: {
    key: 'F',
    chordName: 'F',
    title: 'F 和弦指板点位（133211）',
    frets: [1, 3, 3, 2, 1, 1],
    fingers: [1, 3, 4, 2, 1, 1],
    barreFret: 1,
    fingerHint: '①食指侧刃横按 1 品（手小可先练简化 Fmaj7 xx3210）· ②中指 3弦2品 · ③无名指 5弦3品 · ④小指 4弦3品',
    drill: '⏱️ 建议微练习：食指贴品丝 2mm 侧刃轻压练习 5 分钟 · 54 BPM',
    drillEn: '⏱️ Drill: Index barre side-edge fret pressure · 5 min · 54 BPM',
    bpm: 54,
    minutes: 5,
  },
  D: {
    key: 'D',
    chordName: 'D',
    title: 'D 和弦指板点位（xx0232）',
    frets: [-1, -1, 0, 2, 3, 2],
    fingers: [0, 0, 0, 1, 3, 2],
    fingerHint: '①食指 3弦2品 · ②中指 1弦2品 · ③无名指 2弦3品（从 4 弦往下扫，避开 6·5 粗弦）',
    drill: '⏱️ 建议微练习：D 和弦精准 4 弦起扫定位 4 分钟 · 60 BPM',
    drillEn: '⏱️ Drill: D chord 4th-string target strumming · 4 min · 60 BPM',
    bpm: 60,
    minutes: 4,
  },
  Dm: {
    key: 'Dm',
    chordName: 'Dm',
    title: 'Dm 和弦指板点位（xx0231）',
    frets: [-1, -1, 0, 2, 3, 1],
    fingers: [0, 0, 0, 2, 3, 1],
    fingerHint: '①食指 1弦1品 · ②中指 3弦2品 · ③无名指 2弦3品（注意无名指立直，别碰到 1 弦）',
    drill: '⏱️ 建议微练习：Dm 逐弦爬音消杂音检查 4 分钟 · 56 BPM',
    drillEn: '⏱️ Drill: Dm string-by-string clarity check · 4 min · 56 BPM',
    bpm: 56,
    minutes: 4,
  },
}

export const STANDARD_SEVEN_CHORD_LIST: readonly StandardChordPreset[] = STANDARD_SEVEN_CHORD_KEYS.map(
  (key) => STANDARD_SEVEN_CHORDS[key],
)

const FINGER_COLORS: Record<number, string> = {
  1: '#0284C7', // 食指
  2: '#16A34A', // 中指
  3: '#EA580C', // 无名指
  4: '#9333EA', // 小指
}

const STRING_NOTES = ['6E', '5A', '4D', '3G', '2B', '1e'] as const
const STRING_WIDTHS = [2.4, 2.1, 1.8, 1.5, 1.25, 1.05] as const

function matchCanonicalChordKey(rawLabel: string | undefined): keyof typeof STANDARD_CHORD_LIBRARY | null {
  if (!rawLabel) return null
  const clean = rawLabel.replace(/[()（）【】[\]]/g, ' ').replace(/和弦.*$/i, '').trim()
  if (!clean) return null
  if (/^fmaj7\b|^简化\s*f\b|^小\s*f\b/i.test(clean)) return 'Fmaj7'
  if (/^(am|a\s*minor|a\s*min|a\s*小调|a\s*小三)(?:\s|$)/i.test(clean)) return 'Am'
  if (/^(em|e\s*minor|e\s*min|e\s*小调|e\s*小三)(?:\s|$)/i.test(clean)) return 'Em'
  if (/^(dm|d\s*minor|d\s*min|d\s*小调|d\s*小三)(?:\s|$)/i.test(clean)) return 'Dm'
  if (/^(c|c\s*major|c\s*maj|c\s*大调|c\s*大三)(?:\s|$)/i.test(clean)) return 'C'
  if (/^(g|g\s*major|g\s*maj|g\s*大调|g\s*大三)(?:\s|$)/i.test(clean)) return 'G'
  if (/^(d|d\s*major|d\s*maj|d\s*大调|d\s*大三)(?:\s|$)/i.test(clean)) return 'D'
  if (/^(f|f\s*major|f\s*maj|f\s*大调|f\s*大三|f\s*大横按)(?:\s|$)/i.test(clean)) return 'F'
  return null
}

function matchCanonicalChordFromTitle(title: string | undefined): keyof typeof STANDARD_CHORD_LIBRARY | null {
  if (!title) return null
  if (/fmaj7|简化\s*f/i.test(title)) return 'Fmaj7'
  if (/(?:^|[^A-Za-z])Am(?![A-Za-z])|A\s*Minor|A小调/i.test(title)) return 'Am'
  if (/(?:^|[^A-Za-z])Em(?![A-Za-z])|E\s*Minor|E小调/i.test(title)) return 'Em'
  if (/(?:^|[^A-Za-z])Dm(?![A-Za-z])|D\s*Minor|D小调/i.test(title)) return 'Dm'
  if (/(?:^|[^A-Za-z])C(?:\s*Major|\s*maj|大调|\s*和弦)/i.test(title)) return 'C'
  if (/(?:^|[^A-Za-z])G(?:\s*Major|\s*maj|大调|\s*和弦)/i.test(title)) return 'G'
  if (/(?:^|[^A-Za-z])D(?:\s*Major|\s*maj|大调|\s*和弦)/i.test(title)) return 'D'
  if (/(?:^|[^A-Za-z])F(?:\s*Major|\s*maj|大调|大横按|\s*和弦)/i.test(title)) return 'F'
  return null
}

function normalizeStandardChordSpec(rawSpec: ChordDiagramSpec): ChordDiagramSpec {
  const key = matchCanonicalChordKey(rawSpec.chordName) ?? matchCanonicalChordFromTitle(rawSpec.title)
  if (!key) return rawSpec
  const preset =
    (key in STANDARD_SEVEN_CHORDS ? STANDARD_SEVEN_CHORDS[key as StandardSevenChordKey] : undefined) ??
    STANDARD_CHORD_LIBRARY[key]
  if (!preset) return rawSpec
  return {
    ...rawSpec,
    chordName: rawSpec.chordName && rawSpec.chordName !== '指板图示' ? rawSpec.chordName : preset.chordName,
    frets: preset.frets,
    fingers: preset.fingers,
    barreFret: preset.barreFret,
    fingerHint: rawSpec.fingerHint || preset.fingerHint,
  }
}

export type SvgChordFretboardAidProps = {
  spec: ChordDiagramSpec
  english?: boolean
  testId?: string
  hideFingerHint?: boolean
}

export function SvgChordFretboardAid({
  spec: rawSpec,
  english,
  testId = 'ai-tutor-chord-aid',
  hideFingerHint = false,
}: SvgChordFretboardAidProps) {
  const spec = normalizeStandardChordSpec(rawSpec)
  const [playingMode, setPlayingMode] = useState<'strum' | 'arpeggio' | null>(null)
  const timerRef = useRef<number | null>(null)

  useEffect(() => () => {
    if (timerRef.current !== null) {
      globalThis.clearTimeout(timerRef.current)
    }
  }, [])

  const playableFrets = spec.frets.map((fret) => (fret < 0 ? null : fret))

  const handlePlayChord = (mode: 'strum' | 'arpeggio') => {
    setPlayingMode(mode)
    if (timerRef.current !== null) {
      globalThis.clearTimeout(timerRef.current)
    }
    try {
      unlockGuitarAudio()
      playGuitarChord(playableFrets, mode, 'down')
    } catch {
      // 无音频上下文或测试环境优雅兜底，不抛异常
    }
    timerRef.current = globalThis.setTimeout(
      () => {
        setPlayingMode(null)
        timerRef.current = null
      },
      mode === 'strum' ? 680 : 980,
    ) as unknown as number
  }

  const handlePlaySingleString = (stringIndex: number, fret: number) => {
    if (fret < 0) return
    try {
      unlockGuitarAudio()
      playGuitarNote(6 - stringIndex, fret)
    } catch {
      // 无音频环境静默兜底
    }
  }

  const positiveFrets = spec.frets.filter((f) => f > 0)
  const maxFret = positiveFrets.length > 0 ? Math.max(...positiveFrets) : 4
  const minFret = positiveFrets.length > 0 ? Math.min(...positiveFrets) : 1
  const baseFret = maxFret <= 4 ? 1 : Math.max(1, minFret)

  const xStart = 38
  const xStep = 28
  const yStart = 38
  const yStep = 34
  const fretCount = 4

  return (
    <div
      className={`v8-chord-aid-card${playingMode ? ' is-sounding' : ''}`}
      data-testid={testId}
      data-playing-mode={playingMode ?? ''}
    >
      <div className="v8-chord-aid-head">
        <b>{spec.title}</b>
        <span className="v8-chord-aid-name">{spec.chordName}</span>
      </div>

      <svg
        className="v8-chord-svg"
        viewBox="0 0 212 206"
        role="img"
        aria-label={english ? `${spec.chordName} guitar fretboard diagram` : `${spec.chordName} 六线指板按弦点位图`}
      >
        {/* 琴枕或起始品位线 */}
        {baseFret === 1 ? (
          <rect x={xStart - 2} y={yStart - 5} width={xStep * 5 + 4} height={6} rx={2} fill="#1E293B" />
        ) : (
          <line x1={xStart} y1={yStart} x2={xStart + xStep * 5} y2={yStart} stroke="#475569" strokeWidth={2} />
        )}

        {/* 品丝横线 + 左侧品位标注 */}
        {Array.from({ length: fretCount }, (_, idx) => {
          const fretNum = baseFret + idx
          const lineY = yStart + (idx + 1) * yStep
          const labelY = yStart + idx * yStep + yStep * 0.6
          return (
            <g key={`fret-${fretNum}`}>
              <line x1={xStart} y1={lineY} x2={xStart + xStep * 5} y2={lineY} stroke="#CBD5E1" strokeWidth={1.6} />
              <text x={18} y={labelY} textAnchor="middle" fontSize="10.5" fontWeight="700" fill="#64748B">
                {english ? `${fretNum}fr` : `${fretNum}品`}
              </text>
            </g>
          )
        })}

        {/* 六根琴弦（左粗 6E → 右细 1e） + 顶部空弦 ○ / 闷音 ✕ + 底部弦名 */}
        {spec.frets.map((fret, idx) => {
          const cx = xStart + idx * xStep
          return (
            <g key={`str-${STRING_NOTES[idx]}`}>
              <line
                x1={cx}
                y1={yStart}
                x2={cx}
                y2={yStart + fretCount * yStep}
                stroke={playingMode && fret >= 0 ? '#EA580C' : '#64748B'}
                strokeWidth={STRING_WIDTHS[idx]}
              />
              {fret < 0 && (
                <g className="v8-chord-mute-glyph">
                  <rect
                    x={cx - 7.5}
                    y={yStart - 24.5}
                    width={15}
                    height={15}
                    rx={4.5}
                    fill="#FFF1F2"
                    stroke="#FDA4AF"
                    strokeWidth={1.2}
                  />
                  <text x={cx} y={yStart - 13.2} textAnchor="middle" fontSize="11" fontWeight="900" fill="#BE123C">
                    ✕
                  </text>
                </g>
              )}
              {fret === 0 && (
                <circle
                  className="v85-chord-dot-btn"
                  cx={cx}
                  cy={yStart - 17}
                  r={5.5}
                  fill="none"
                  stroke="#10B981"
                  strokeWidth={2.2}
                  onClick={() => handlePlaySingleString(idx, 0)}
                />
              )}
              <text
                x={cx}
                y={yStart + fretCount * yStep + 18}
                textAnchor="middle"
                fontSize="10.5"
                fontWeight="800"
                fill="#334155"
              >
                {STRING_NOTES[idx]}
              </text>
            </g>
          )
        })}

        {/* 大横按辅助条（如 F 和弦 1 品） */}
        {spec.barreFret && spec.barreFret >= baseFret && spec.barreFret < baseFret + fretCount && (
          <rect
            x={xStart - 6}
            y={yStart + (spec.barreFret - baseFret) * yStep + yStep / 2 - 7}
            width={xStep * 5 + 12}
            height={14}
            rx={7}
            fill="rgba(2, 132, 199, 0.22)"
            stroke="#0284C7"
            strokeWidth={1.2}
          />
        )}

        {/* 按弦圆点 + 手指编号（点击单弦圆点亦可听单音） */}
        {spec.frets.map((fret, idx) => {
          if (fret <= 0) return null
          const relFret = Math.max(1, Math.min(fretCount, fret - baseFret + 1))
          const cx = xStart + idx * xStep
          const cy = yStart + (relFret - 0.5) * yStep
          const finger = spec.fingers[idx] ?? 0
          const color = FINGER_COLORS[finger] ?? '#0F172A'
          return (
            <g key={`dot-${idx}`} className="v85-chord-dot-btn" onClick={() => handlePlaySingleString(idx, fret)}>
              <circle cx={cx} cy={cy} r={10.5} fill={color} stroke="#FFFFFF" strokeWidth={2} />
              <text x={cx} y={cy + 3.8} textAnchor="middle" fontSize="11" fontWeight="800" fill="#FFFFFF">
                {finger > 0 ? finger : fret}
              </text>
            </g>
          )
        })}
      </svg>

      {/* 扫弦听音 + 分解听音 双发声按钮 */}
      <div className="v85-chord-audio-row" role="group" aria-label={english ? `${spec.chordName} chord audio preview` : `${spec.chordName} 和弦听音`}>
        <button
          type="button"
          className={`v85-chord-audio-btn${playingMode === 'strum' ? ' is-playing' : ''}`}
          aria-pressed={playingMode === 'strum'}
          onClick={() => handlePlayChord('strum')}
        >
          {english ? '🔊 Strum Chord' : '🔊 扫弦听音'}
        </button>
        <button
          type="button"
          className={`v85-chord-audio-btn is-arpeggio${playingMode === 'arpeggio' ? ' is-playing' : ''}`}
          aria-pressed={playingMode === 'arpeggio'}
          onClick={() => handlePlayChord('arpeggio')}
        >
          {english ? '🎵 Arpeggio' : '🎵 分解听音'}
        </button>
      </div>

      <div className="v8-chord-legend" aria-label={english ? 'Finger legend' : '按弦手指编号说明'}>
        {spec.frets.some((f) => f < 0) && (
          <span>
            <i className="v8-chord-mute-dot">✕</i>
            {english ? 'Mute' : '不弹'}
          </span>
        )}
        <span><i className="v8-chord-finger-dot" style={{ background: FINGER_COLORS[1] }}>1</i>{english ? 'Index' : '食指'}</span>
        <span><i className="v8-chord-finger-dot" style={{ background: FINGER_COLORS[2] }}>2</i>{english ? 'Middle' : '中指'}</span>
        <span><i className="v8-chord-finger-dot" style={{ background: FINGER_COLORS[3] }}>3</i>{english ? 'Ring' : '无名指'}</span>
        <span><i className="v8-chord-finger-dot" style={{ background: FINGER_COLORS[4] }}>4</i>{english ? 'Pinky' : '小指'}</span>
      </div>

      {!hideFingerHint && spec.fingerHint && <p className="v8-chord-hint">{spec.fingerHint}</p>}
    </div>
  )
}
