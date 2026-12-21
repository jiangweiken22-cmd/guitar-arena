import { useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, CalendarDays, ChevronRight, Guitar, Music2, Sparkles, X, Zap } from 'lucide-react'
import { NEUTRAL_CHARACTER_ASSET } from '../../domain/encouragements'
import { unlockGuitarAudio } from '../../lib/guitarAudio'
import { CutoutImage } from '../CutoutImage'

type Props = {
  goalMinutes: number
  todayMinutes: number
  scoreViewed: boolean
  checkedIn: boolean
  hasPracticeToday?: boolean
  pieceTitle?: string
  companionAsset?: string
  companionName?: string
  onOpenPlayground: (tab: 'strings' | 'chords' | 'rhythm') => void
  onGoPractice: () => void
  onOpenSpirits: () => void
  onOpenChest?: () => void
  onOpenCalendar?: () => void
  onMakePoster?: () => void
  onChangeScore?: () => void
}

type NodeKind = 'strings' | 'chords' | 'practice' | 'chest'

/* Centered Sinuous Horizontal Offsets (px from center column):
   Station 0: 0px (center)
   Station 1: -48px (left bend)
   Station 2: +48px (right bend — active hero puck + 102x102 ring)
   Station 3: 0px (center boss chest) */
const NODE_OFFSET_PX: Record<NodeKind, number> = {
  strings: 0,
  chords: -48,
  practice: 48,
  chest: 0,
}

/* Isometric 3D Duolingo Puck Center Icons (42x34 viewBox, bold flat planes) */
function MapNodeSvgIcon({ kind, done, unlocked }: { kind: NodeKind; done?: boolean; unlocked?: boolean }) {
  if (done) {
    return (
      <svg width="34" height="28" viewBox="0 0 42 34" fill="none" aria-hidden="true">
        <path
          d="M10.5 17.5L17.8 24.8L32 10.2"
          stroke="currentColor"
          strokeWidth="5.2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    )
  }

  switch (kind) {
    case 'strings':
      /* Isometric Guitar Pick + Sound Waves */
      return (
        <svg width="34" height="28" viewBox="0 0 42 34" fill="none" aria-hidden="true">
          <path
            d="M21 4.5C13.6 4.5 9.8 8.6 10.6 15.8C11.4 22.6 17.4 29 21 31C24.6 29 30.6 22.6 31.4 15.8C32.2 8.6 28.4 4.5 21 4.5Z"
            fill="currentColor"
            fillOpacity="0.96"
          />
          <path d="M16 14.2H26" stroke="#1CB0F6" strokeWidth="2.8" strokeLinecap="round" />
          <path d="M17.5 18.8H24.5" stroke="#1CB0F6" strokeWidth="2.8" strokeLinecap="round" />
        </svg>
      )
    case 'chords':
      /* Isometric Eighth Notes */
      return (
        <svg width="34" height="28" viewBox="0 0 42 34" fill="none" aria-hidden="true">
          <path
            d="M17 24V8.5L31 5.5V21"
            stroke="currentColor"
            strokeWidth="3.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path d="M17 13.5L31 10.5" stroke="currentColor" strokeWidth="3.4" strokeLinecap="round" />
          <ellipse cx="13.2" cy="24.8" rx="4.6" ry="3.6" fill="currentColor" />
          <ellipse cx="27.2" cy="21.8" rx="4.6" ry="3.6" fill="currentColor" />
        </svg>
      )
    case 'practice':
      /* Isometric Duolingo 5-Point Lesson Star */
      return (
        <svg width="36" height="30" viewBox="0 0 42 34" fill="none" aria-hidden="true">
          <path
            d="M21 3.5L25.1 11.4L34 12.6L27.5 18.6L29.1 27.3L21 23.2L12.9 27.3L14.5 18.6L8 12.6L16.9 11.4L21 3.5Z"
            fill="currentColor"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinejoin="round"
          />
        </svg>
      )
    case 'chest':
      /* Isometric 3D Treasure Chest */
      return (
        <svg width="34" height="28" viewBox="0 0 42 34" fill="none" aria-hidden="true">
          <rect
            x="9"
            y="14.5"
            width="24"
            height="14"
            rx="3.6"
            fill={unlocked ? '#FFFFFF' : 'currentColor'}
            fillOpacity={unlocked ? 0.95 : 0.85}
          />
          <path
            d="M9 15C9 10.8 12.2 8 16.5 8H25.5C29.8 8 33 10.8 33 15V16.5H9V15Z"
            fill={unlocked ? '#FFF5D6' : 'currentColor'}
          />
          <rect
            x="18"
            y="13.2"
            width="6"
            height="6.4"
            rx="1.8"
            fill={unlocked ? '#FF9600' : '#E5E5E5'}
          />
          {unlocked && (
            <path
              d="M21 2.8V5.2M32.5 5.8L34.5 4M9.5 5.8L7.5 4"
              stroke="#FFFFFF"
              strokeWidth="2.6"
              strokeLinecap="round"
            />
          )}
        </svg>
      )
  }
}

/* Full-Body Duolingo Guitar-Owl Vector Fallback (`mascot-onboarding.svg` cutout) */
function DuoFullBodyGuitarOwlSvg() {
  return (
    <svg className="duo-path-mascot-svg" viewBox="16 32 224 206" fill="none" aria-hidden="true" focusable="false">
      <path d="M29 137V108C29 105.333 30.3333 104.333 33 105L49 111C51.6666 112.333 52.6666 114.333 52 117C51.3333 119 49.6666 119.667 47 119L36 115V138C36 143.333 33 146.667 27 148C21.6666 149.333 18.3333 148 17 144C15.6666 140 17.6666 137 23 135C25 134.333 27 134.333 29 135V137Z" fill="#1CB0F6" />
      <path d="M218 66V37C218 34.3333 219.333 33.6667 222 35L235 42C237.667 43.3333 238.333 45.3333 237 48C235.667 50 234 50.3333 232 49L225 45V67C225 72.3333 222.333 75.6667 217 77C211.667 78.3333 208 77 206 73C204.667 69 206.667 66 212 64C214 63.3333 216 63.3333 218 64V66Z" fill="#CE82FF" />
      <path d="M94 209L92 222L82 225C79.3333 227 79.6667 229 83 231H111C114.333 230.333 115 228.333 113 225L107 219V209H94Z" fill="#FFC800" />
      <path d="M148 209V220L142 225C140 228.333 140.667 230.333 144 231H171C174.333 229 174.333 227 171 225L161 222L160 209H148Z" fill="#FFC800" />
      <path d="M68 101V87C68 57 89 39 123 39C157 39 180 58 180 88V101" strokeWidth="10" strokeLinecap="round" stroke="#304B69" />
      <path d="M80 61C100 37 143 35 166 60" strokeWidth="4" strokeLinecap="round" stroke="#577693" />
      <path d="M67 101L64 62C63.3333 56 65.6667 54.3333 71 57L94 67C113.333 59 132.667 59 152 67L175 57C180.333 54.3333 182.667 56.3333 182 63L179 103C194 125 199 164 189 188C178 214 154 222 125 222C95 222 70 213 60 190C48 162 53 125 67 101Z" fill="#58CC02" />
      <path d="M84 156C91 144 107 139 124 139C149 139 168 154 169 176C169 200 150 211 126 211C100 211 81 198 80 179C78.6667 169.667 80 162 84 156Z" fill="#89E219" />
      <path d="M72 132C54 134 39 119 32 103C27 93 28 80 35 77C39 75.6667 42 78.3333 44 85L48 95C48 85.6667 50 81.6667 54 83C57.3333 83.6667 58.3333 89.3333 57 100C62 105 71 108 80 108L72 132Z" fill="#58CC02" />
      <path d="M48 105C54.6667 113 62.6667 117 72 117L71 130C61.6667 127.333 54 122 48 114C44.6667 109.333 44.6667 106.333 48 105Z" fill="#46A302" />
      <path d="M23 77C22.3333 73.6667 24 71.3333 28 70C34 67.3333 39 67.6667 43 71C45 73 45 76 43 80L38 89C36.6666 91.6667 34.6666 91.6667 32 89L23 77Z" fill="#FFC800" />
      <path d="M28 75C32 72.3333 35.6667 72 39 74C40.3333 76 40 77.3333 38 78L30 79C28 79 27.3333 77.6667 28 75Z" fill="#FFE479" />
      <path d="M77 91C77 78 88 75 100 79L119 91C122.333 93 125.667 93 129 91L147 79C160 74 171 79 171 92V111C171 125 162 135 149 135C138.333 135 130 130.667 124 122C118 130.667 110 135 100 135C86 135 77 125 77 111V91Z" fill="#FFFFFF" />
      <path d="M92 100C92 96 94 94 98 94C102 94 104 96 104 100V109C104 113 102 115 98 115C94 115 92 113 92 109V100Z" fill="#304B69" />
      <path d="M145 100C145 96 147 94 151 94C155 94 157 96 157 100V109C157 113 155 115 151 115C147 115 145 113 145 109V100Z" fill="#304B69" />
      <circle cx="97" cy="99" r="2" fill="#FFFFFF" />
      <circle cx="150" cy="99" r="2" fill="#FFFFFF" />
      <path d="M114 121H135C133 131.667 129.667 137.333 125 138C119.667 137.333 116 131.667 114 121Z" fill="#E99500" />
      <path d="M113 121L121 112C123.667 109.333 126.333 109.333 129 112L137 121C138.333 123.667 137.333 125.333 134 126H116C112.667 126 111.667 124.333 113 121Z" fill="#FFC800" />
      <path d="M75 95C75 90.5817 71.4183 87 67 87C62.5817 87 59 90.5817 59 95V114C59 118.418 62.5817 122 67 122C71.4183 122 75 118.418 75 114V95Z" fill="#304B69" />
      <path d="M68 96C68 93.2386 65.7614 91 63 91C60.2386 91 58 93.2386 58 96V112C58 114.761 60.2386 117 63 117C65.7614 117 68 114.761 68 112V96Z" fill="#1CB0F6" />
      <path d="M190 95C190 90.5817 186.418 87 182 87C177.582 87 174 90.5817 174 95V114C174 118.418 177.582 122 182 122C186.418 122 190 118.418 190 114V95Z" fill="#304B69" />
      <path d="M191 96C191 93.2386 188.761 91 186 91C183.239 91 181 93.2386 181 96V112C181 114.761 183.239 117 186 117C188.761 117 191 114.761 191 112V96Z" fill="#1CB0F6" />
      <path d="M143 150C136 144 125 148 122 156C120 160.667 116.333 163.333 111 164C96 163 86 175 89 190C92 207 109 216 123 209C132.333 205 137 199 137 191C137 185.667 140 181.667 146 179C158 173 155 157 143 150Z" fill="#E99500" />
      <path d="M140 146C132 141 122 145 119 153C117 157.667 113.333 160.333 108 161C93 160 83 172 86 187C89 204 106 213 120 206C129.333 202 134 196 134 188C134 182.667 137 178.667 143 176C155 170 152 153 140 146Z" fill="#FFC800" />
      <path d="M130 157L182 110L191 120L140 167L130 157Z" fill="#B87525" />
      <path d="M179 111L190 99C192 97 194 97 196 99L204 107C206 109 206 111 204 113L192 124L179 111Z" fill="#FFC800" />
      <path d="M190 100L187 97M199 99L202 96M203 113L207 116" strokeWidth="4" strokeLinecap="round" stroke="#B87525" />
      <circle cx="123" cy="172" r="13" fill="#E99500" />
      <circle cx="123" cy="172" r="9" fill="#63452B" />
      <path d="M99 184C97.6667 182.667 97.6667 181.333 99 180L102 177L115 191L112 194C110.667 195.333 109.333 195.333 108 194L99 184Z" fill="#B87525" />
      <path d="M103 182L194 103M106 185L197 106M109 188L200 109" strokeWidth="1.3" strokeLinecap="round" stroke="#FFE9A2" />
      <path d="M154 137L160 144M165 127L171 134M176 117L182 124" strokeWidth="2" stroke="#E7B76E" />
      <path d="M180 136C192 139 195 150 189 159C183.667 169 173.667 174.333 159 175C153 175 149.667 172.667 149 168C148.333 164 151.333 161 158 159L170 153C170 143 173.333 137.333 180 136Z" fill="#58CC02" />
      <path d="M159 168C167.667 166.667 174 164.333 178 161" strokeWidth="3" strokeLinecap="round" stroke="#46A302" />
    </svg>
  )
}

/* Learner Protagonist Character Sticker beside the S-curve (with Guitar-Owl vector fallback) */
function SinuousMascotCallout({
  checkedIn,
  goalMinutes,
  english,
  companionAsset,
  companionName,
}: {
  checkedIn: boolean
  goalMinutes: number
  english: boolean
  companionAsset?: string
  companionName?: string
}) {
  const [vectorFallback, setVectorFallback] = useState(false)
  useEffect(() => {
    setVectorFallback(false)
  }, [companionAsset])

  const showCharacterSticker =
    Boolean(companionAsset) && companionAsset !== NEUTRAL_CHARACTER_ASSET && !vectorFallback

  return (
    <div className="duo-path-mascot" aria-hidden="true" data-companion-name={companionName || undefined}>
      <div className="duo-path-mascot-bubble">
        {checkedIn
          ? english
            ? 'Awesome job!'
            : '今日打卡完成！'
          : english
            ? `${goalMinutes}m to open chest!`
            : `弹满 ${goalMinutes}m 开宝箱！`}
      </div>
      <div className="duo-path-mascot-figure">
        {showCharacterSticker ? (
          <CutoutImage
            className="duo-path-mascot-img"
            src={companionAsset}
            alt=""
            aria-hidden="true"
            fallbackKind="character"
            onError={() => setVectorFallback(true)}
          />
        ) : (
          <DuoFullBodyGuitarOwlSvg />
        )}
        <span className="duo-path-mascot-shadow" />
      </div>
    </div>
  )
}

export function DuolingoLearningPath({
  goalMinutes,
  todayMinutes,
  scoreViewed,
  checkedIn,
  hasPracticeToday = false,
  pieceTitle,
  companionAsset,
  companionName,
  onOpenPlayground,
  onGoPractice,
  onOpenSpirits,
  onOpenChest,
  onOpenCalendar,
  onMakePoster,
  onChangeScore,
}: Props) {
  const { i18n } = useTranslation()
  const english = i18n.language.startsWith('en')
  const copy = (zh: string, en: string) => (english ? en : zh)

  const [activePopover, setActivePopover] = useState<NodeKind | null>(null)
  const containerRef = useRef<HTMLElement>(null)

  useEffect(() => {
    if (!activePopover) return
    const onPointerDown = (event: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(event.target as Node)) {
        setActivePopover(null)
      }
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setActivePopover(null)
    }
    document.addEventListener('mousedown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('mousedown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [activePopover])

  const completedStops = (scoreViewed ? 1 : 0) + (checkedIn ? 2 : todayMinutes > 0 ? 1 : 0)
  const chargePercent =
    checkedIn && scoreViewed
      ? 100
      : checkedIn
        ? 82
        : scoreViewed
          ? 42
          : completedStops > 0
            ? 24
            : 0

  /* 102x102 Active Progress Ring circumference: 2 * PI * 46 = 289.03 */
  const ringCircumference = 289.03
  const ringProgressRatio = checkedIn
    ? 1
    : goalMinutes > 0 && todayMinutes > 0
      ? Math.min(1, Math.max(0.14, todayMinutes / goalMinutes))
      : hasPracticeToday
        ? 0.16
        : 0
  const ringDashOffset = Number((ringCircumference * (1 - ringProgressRatio)).toFixed(2))

  /* Centered sinusoidal cubic Bezier connector behind the 4 pucks (viewBox 260 x 464):
     (130, 50) -> (82, 168) -> (178, 298) -> (130, 418) */
  const trailPath = 'M 130 50 C 130 109, 82 109, 82 168 C 82 233, 178 233, 178 298 C 178 358, 130 358, 130 418'

  const toggleNodePopover = (kind: NodeKind) => {
    setActivePopover((current) => (current === kind ? null : kind))
  }

  const popoverMeta = activePopover
    ? (() => {
        switch (activePopover) {
          case 'strings':
            return {
              badge: copy('热身关卡 1', 'WARMUP 1'),
              title: copy('拨弦热身 · 听音找弦', 'String Pluck Warmup'),
              sub: copy(
                '轻点六根空弦唤醒耳朵，或直接进入今日练习',
                'Pluck open strings to warm up your ears or jump into practice',
              ),
              tone: hasPracticeToday || checkedIn ? 'gold' : 'sky',
            }
          case 'chords':
            return {
              badge: copy('热身关卡 2', 'WARMUP 2'),
              title: copy('和弦魔法 · 常用指型', 'Chord Shapes'),
              sub: scoreViewed
                ? copy('今日已读谱热身 · 随时复习和弦音响', 'Score viewed today · Review chord voicings anytime')
                : copy('听一听常用和弦分解与扫弦律动', 'Explore common chord strums and arpeggios'),
              tone: scoreViewed ? 'gold' : 'grape',
            }
          case 'practice':
            return {
              badge: copy('主线关卡 · 核心任务', 'MAIN LESSON'),
              title: pieceTitle
                ? copy(`今日弹奏 · ${pieceTitle}`, `Today’s Piece · ${pieceTitle}`)
                : copy('今日弹奏 · 专注练琴', 'Today’s Focused Practice'),
              sub: checkedIn
                ? copy(`今日已打卡达标（已练 ${todayMinutes} 分钟）`, `Checked in today (${todayMinutes} min practiced)`)
                : copy(
                    `今日已练 ${todayMinutes} / ${goalMinutes} 分钟 · 达标自动解锁宝箱`,
                    `${todayMinutes} / ${goalMinutes} min today · Finish to unlock daily chest`,
                  ),
              tone: checkedIn ? 'gold' : 'green',
            }
          case 'chest':
            return {
              badge: copy('每日奖励', 'DAILY CHEST'),
              title: checkedIn ? copy('每日宝箱已就绪！', 'Daily Chest Unlocked!') : copy('每日惊喜宝箱', 'Daily Surprise Chest'),
              sub: checkedIn
                ? copy('已完成今日打卡，快去开启宝箱或抽取精灵卡吧', 'Check-in complete! Open your chest or spirit card')
                : copy('完成今日练习并打卡即可解锁宝箱与精灵卡', 'Complete today’s practice check-in to unlock'),
              tone: checkedIn ? 'flame' : 'locked',
            }
        }
      })()
    : null

  const renderPopover = (kind: NodeKind) => {
    if (activePopover !== kind || !popoverMeta) return null
    const offsetPx = NODE_OFFSET_PX[kind]
    return (
      <div
        className={`duo-lesson-popover is-${popoverMeta.tone}`}
        role="region"
        aria-label={copy('关卡开始卡片', 'Lesson start card')}
        style={
          {
            '--popover-caret-offset': `${offsetPx}px`,
          } as React.CSSProperties
        }
      >
        <div className="duo-lesson-popover-head">
          <div className="duo-lesson-popover-titles">
            <span className="duo-lesson-popover-badge">{popoverMeta.badge}</span>
            <h3>{popoverMeta.title}</h3>
            <p>{popoverMeta.sub}</p>
          </div>
          <button
            type="button"
            className="duo-lesson-popover-close"
            aria-label={copy('收起卡片', 'Close card')}
            onClick={() => setActivePopover(null)}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <button
          type="button"
          className="primary duo-lesson-primary-cta"
          onClick={() => {
            setActivePopover(null)
            if (activePopover === 'chest' && checkedIn) {
              if (onOpenChest) onOpenChest()
              else onOpenSpirits()
              return
            }
            onGoPractice()
          }}
        >
          <Guitar size={18} aria-hidden="true" />
          <span>
            {activePopover === 'chest' && checkedIn
              ? copy('前往领取宝箱奖励', 'Claim Daily Chest')
              : hasPracticeToday
                ? copy('继续今日练习', 'Continue today’s practice')
                : copy('开始今日练习', 'Start today’s practice')}
          </span>
          <ChevronRight size={18} aria-hidden="true" />
        </button>

        <div className="duo-lesson-pills" aria-label={copy('轻量快捷入口', 'Quick shortcuts')}>
          <button
            type="button"
            className="duo-lesson-pill"
            onClick={() => {
              void unlockGuitarAudio()
              setActivePopover(null)
              onOpenPlayground('strings')
            }}
          >
            <Zap size={14} aria-hidden="true" />
            <span>{copy('30秒热身', '30s Warmup')}</span>
          </button>

          <button
            type="button"
            className="duo-lesson-pill"
            onClick={() => {
              void unlockGuitarAudio()
              setActivePopover(null)
              onOpenPlayground(activePopover === 'chords' ? 'chords' : 'strings')
            }}
          >
            <Music2 size={14} aria-hidden="true" />
            <span>{copy('声音实验室', 'Sound Lab')}</span>
          </button>

          {onOpenCalendar && (
            <button
              type="button"
              className="duo-lesson-pill"
              onClick={() => {
                setActivePopover(null)
                onOpenCalendar()
              }}
            >
              <CalendarDays size={14} aria-hidden="true" />
              <span>{copy('日历补卡', 'Calendar')}</span>
            </button>
          )}

          {onMakePoster && (
            <button
              type="button"
              className="duo-lesson-pill"
              onClick={() => {
                setActivePopover(null)
                onMakePoster()
              }}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>{copy('演出海报', 'Poster')}</span>
            </button>
          )}

          {onChangeScore && (
            <button
              type="button"
              className="duo-lesson-pill"
              onClick={() => {
                setActivePopover(null)
                onChangeScore()
              }}
            >
              <BookOpen size={14} aria-hidden="true" />
              <span>{copy('切换曲谱', 'Switch Score')}</span>
            </button>
          )}
        </div>
      </div>
    )
  }

  return (
    <section ref={containerRef} className="guitar-path duo-map" aria-label={copy('吉他学习路线', 'Guitar learning path')}>
      <div className="duo-map-canvas">
        {/* Centered S-Curve SVG Connector Trail */}
        <svg className="duo-map-trail" viewBox="0 0 260 464" aria-hidden="true">
          <path className="duo-map-trail-base" d={trailPath} />
          {chargePercent > 0 && (
            <path
              className="duo-map-trail-charge"
              d={trailPath}
              pathLength={100}
              strokeDasharray="100"
              strokeDashoffset={100 - chargePercent}
            />
          )}
        </svg>

        {/* Cutout Learner Companion Sticker + Speech Bubble beside the S-bend */}
        <SinuousMascotCallout
          checkedIn={checkedIn}
          goalMinutes={goalMinutes}
          english={english}
          companionAsset={companionAsset}
          companionName={companionName}
        />

        <ol className="duo-map-nodes duo-sinuous-track">
          {/* Station 1: Sky Blue — Pluck Warmup (offset: 0px) */}
          <li className="duo-map-slot duo-map-slot-1">
            <div className="duo-puck-anchor" style={{ '--puck-x': `${NODE_OFFSET_PX.strings}px` } as React.CSSProperties}>
              <button
                type="button"
                className={`duo-map-node duo-puck ${hasPracticeToday || checkedIn ? 'tone-gold duo-puck--completed is-done' : 'tone-sky'}`}
                aria-label={copy('拨弦热身', 'Pluck warmup')}
                aria-expanded={activePopover === 'strings'}
                onClick={() => toggleNodePopover('strings')}
              >
                <MapNodeSvgIcon kind="strings" done={checkedIn} />
              </button>
              <span className="duo-map-caption" aria-hidden="true">
                {copy('拨弦热身', 'Warmup')}
              </span>
            </div>
            {renderPopover('strings')}
          </li>

          {/* Station 2: Grape Purple -> Crown Gold when scoreViewed (offset: -48px) */}
          <li className="duo-map-slot duo-map-slot-2">
            <div className="duo-puck-anchor" style={{ '--puck-x': `${NODE_OFFSET_PX.chords}px` } as React.CSSProperties}>
              <button
                type="button"
                className={`duo-map-node duo-puck ${scoreViewed ? 'tone-gold duo-puck--completed is-done' : 'tone-grape'}`}
                aria-label={copy('和弦魔法', 'Chord shapes')}
                aria-expanded={activePopover === 'chords'}
                data-state={scoreViewed ? 'done' : 'ready'}
                onClick={() => toggleNodePopover('chords')}
              >
                <MapNodeSvgIcon kind="chords" done={scoreViewed} />
              </button>
              <span className="duo-map-caption" aria-hidden="true">
                {copy('和弦魔法', 'Chords')}
              </span>
            </div>
            {renderPopover('chords')}
          </li>

          {/* Station 3: 102x102 Progress Ring + 70x65 Feather Green Hero Puck + Bouncing '开始' (offset: +48px) */}
          <li className="duo-map-slot duo-map-slot-3">
            <div className="duo-puck-anchor is-ring-slot" style={{ '--puck-x': `${NODE_OFFSET_PX.practice}px` } as React.CSSProperties}>
              <div className="duo-ring-wrap">
                {!checkedIn && activePopover !== 'practice' && (
                  <span className="duo-start-bubble" aria-hidden="true">
                    {hasPracticeToday ? copy('继续', 'CONTINUE') : copy('开始', 'START')}
                  </span>
                )}
                <svg className="duo-ring-svg" viewBox="0 0 102 102" aria-hidden="true">
                  <circle cx="51" cy="51" r="46" fill="none" stroke="#E5E5E5" strokeWidth="8" />
                  {ringProgressRatio > 0 && (
                    <circle
                      cx="51"
                      cy="51"
                      r="46"
                      fill="none"
                      stroke={checkedIn ? '#FFC800' : todayMinutes > 0 ? '#FFC800' : '#58CC02'}
                      strokeWidth="8"
                      strokeLinecap="round"
                      strokeDasharray={ringCircumference}
                      strokeDashoffset={ringDashOffset}
                      style={{ transition: 'stroke-dashoffset 400ms ease' }}
                    />
                  )}
                </svg>
                <button
                  type="button"
                  className={`duo-map-node duo-puck ${checkedIn ? 'tone-gold duo-puck--completed is-done' : 'tone-green duo-puck--active is-current'}`}
                  aria-label={copy('今日弹奏', 'Today’s practice')}
                  aria-current={!checkedIn ? 'step' : undefined}
                  aria-expanded={activePopover === 'practice'}
                  data-state={checkedIn ? 'done' : 'current'}
                  onClick={() => toggleNodePopover('practice')}
                >
                  <MapNodeSvgIcon kind="practice" done={checkedIn} />
                </button>
              </div>
              <span className="duo-map-caption is-active-caption">
                <span aria-hidden="true">{copy('今日弹奏', 'Practice')}</span>
                {todayMinutes > 0 && !checkedIn && (
                  <span className="duo-map-mini-tag">
                    {todayMinutes}/{goalMinutes}m
                  </span>
                )}
              </span>
            </div>
            {renderPopover('practice')}
          </li>

          {/* Station 4: Flame Gold Chest when unlocked; Swan Gray when locked (offset: 0px) */}
          <li className="duo-map-slot duo-map-slot-4">
            <div className="duo-puck-anchor" style={{ '--puck-x': `${NODE_OFFSET_PX.chest}px` } as React.CSSProperties}>
              {checkedIn && activePopover !== 'chest' && (
                <span className="duo-start-bubble is-gold" aria-hidden="true">
                  {copy('开箱', 'OPEN')}
                </span>
              )}
              <button
                type="button"
                className={`duo-map-node duo-puck ${checkedIn ? 'tone-flame is-unlocked' : 'tone-locked duo-puck--locked is-locked'}`}
                aria-label={copy('每日宝箱', 'Daily chest')}
                aria-expanded={activePopover === 'chest'}
                data-state={checkedIn ? 'unlocked' : 'locked'}
                onClick={() => toggleNodePopover('chest')}
              >
                <MapNodeSvgIcon kind="chest" unlocked={checkedIn} />
              </button>
              <span className="duo-map-caption" aria-hidden="true">
                {copy('每日宝箱', 'Chest')}
              </span>
            </div>
            {renderPopover('chest')}
          </li>
        </ol>
      </div>
    </section>
  )
}
