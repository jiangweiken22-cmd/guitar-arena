import { useId } from 'react'
import '../styles/duolingo-v7-brand-login.css'
import '../styles/spirit-tcg-v8.css'

export type BrandLogoProps = {
  size?: number
  className?: string
  showWordmark?: boolean
  wordmark?: string
  subtitle?: string
  tagline?: string
}

/**
 * 100% Original "弦星 PickStar Crest" 3D Vector Brand Mark.
 * Sunset amber-coral 3D guitar pick shield (#FF7A00 -> #FFB800, #D95F00 3D lip),
 * deep-sea indigo soundhole resonance ring (#1E293B + #38BDF8 cyan acoustic aura),
 * royal crown headstock with golden tuning pegs, 3 luminous strings crossing a
 * 4-pointed musical gold star (#FFFBEB), flanked by lake-teal musical wings (#14B8A6 / #0EA5A4).
 */
export function BrandLogo({
  size = 38,
  className = '',
  showWordmark = false,
  wordmark = '练吉他',
  subtitle,
  tagline,
}: BrandLogoProps) {
  const rawId = useId().replace(/[^a-zA-Z0-9_-]/g, '')
  const pickGradId = `pickstar-shield-${rawId}`
  const crownGradId = `pickstar-crown-${rawId}`
  const effectiveSubtitle = (subtitle ?? tagline)?.trim()
  const isCompact = size <= 44

  const badge = (
    <svg
      width={size}
      height={size}
      viewBox={isCompact ? '18 6 92 118' : '0 0 128 128'}
      fill="none"
      role="img"
      aria-label={wordmark}
      className={showWordmark ? 'brand-logo-svg' : className}
      data-brand-logo="true"
      data-brand-identity="pickstar-crest"
      style={{
        display: 'block',
        width: size,
        height: size,
        flexShrink: 0,
      }}
    >
      <defs>
        <linearGradient id={pickGradId} x1="28" y1="38" x2="98" y2="114" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFC82C" />
          <stop offset="46%" stopColor="#FF8A00" />
          <stop offset="100%" stopColor="#FF6B00" />
        </linearGradient>
        <linearGradient id={crownGradId} x1="48" y1="7" x2="80" y2="30" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFD43B" />
          <stop offset="100%" stopColor="#FF7A00" />
        </linearGradient>
      </defs>

      {/* Lake-teal musical wing accents & tuning pegs — shown only at larger emblem sizes (>44px) so 36-40px nav icons stay razor-sharp */}
      {!isCompact && (
        <>
          <path
            d="M27 57C17 53 9 56 8 63C7 69 13 74 21 76C14 78 12 83 15 88C18 93 26 93 34 88L31 59L27 57Z"
            fill="#0F766E"
          />
          <path
            d="M27 53.5C17 49.5 9 52.5 8 59.5C7 65.5 13 70.5 21 72.5C14 74.5 12 79.5 15 84.5C18 89.5 26 89.5 34 84.5L31 55.5L27 53.5Z"
            fill="#14B8A6"
          />
          <path
            d="M15 73.5C14 77.5 15.5 81.5 19 84C23 86.5 28.5 86 33.5 82.5L32 71.5C25.5 73 19.5 73.5 15 73.5Z"
            fill="#0EA5A4"
          />
          <path d="M12.5 57.5C16.5 54.5 22 54.8 27 57" stroke="#5EEAD4" strokeWidth="2.4" strokeLinecap="round" />

          <path
            d="M101 57C111 53 119 56 120 63C121 69 115 74 107 76C114 78 116 83 113 88C110 93 102 93 94 88L97 59L101 57Z"
            fill="#0F766E"
          />
          <path
            d="M101 53.5C111 49.5 119 52.5 120 59.5C121 65.5 115 70.5 107 72.5C114 74.5 116 79.5 113 84.5C110 89.5 102 89.5 94 84.5L97 55.5L101 53.5Z"
            fill="#14B8A6"
          />
          <path
            d="M113 73.5C114 77.5 112.5 81.5 109 84C105 86.5 99.5 86 94.5 82.5L96 71.5C102.5 73 108.5 73.5 113 73.5Z"
            fill="#0EA5A4"
          />
          <path d="M115.5 57.5C111.5 54.5 106 54.8 101 57" stroke="#5EEAD4" strokeWidth="2.4" strokeLinecap="round" />

          {/* Golden tuning pegs flanking the crown headstock */}
          <rect x="38" y="15.5" width="10" height="5.5" rx="2.75" fill="#D95F00" />
          <rect x="38" y="13.5" width="10" height="5.5" rx="2.75" fill="#FFB800" />
          <rect x="39.5" y="24.5" width="9.5" height="5.5" rx="2.75" fill="#D95F00" />
          <rect x="39.5" y="22.5" width="9.5" height="5.5" rx="2.75" fill="#FFB800" />
          <rect x="80" y="15.5" width="10" height="5.5" rx="2.75" fill="#D95F00" />
          <rect x="80" y="13.5" width="10" height="5.5" rx="2.75" fill="#FFB800" />
          <rect x="79" y="24.5" width="9.5" height="5.5" rx="2.75" fill="#D95F00" />
          <rect x="79" y="22.5" width="9.5" height="5.5" rx="2.75" fill="#FFB800" />
        </>
      )}

      {/* Royal crown headstock + deep indigo guitar neck */}
      <path
        d="M49.5 30L47.5 15.5C47.2 12.8 49.8 11.4 52 13L57.5 17.2L64 9.5L70.5 17.2L76 13C78.2 11.4 80.8 12.8 80.5 15.5L78.5 30H49.5Z"
        fill="#D95F00"
      />
      <path
        d="M49.5 27.5L47.5 13C47.2 10.3 49.8 8.9 52 10.5L57.5 14.7L64 7L70.5 14.7L76 10.5C78.2 8.9 80.8 10.3 80.5 13L78.5 27.5H49.5Z"
        fill={`url(#${crownGradId})`}
      />
      {!isCompact && (
        <>
          <circle cx="64" cy="11.5" r="2.1" fill="#FFFBEB" />
          <circle cx="51.5" cy="14.5" r="1.7" fill="#FFFBEB" />
          <circle cx="76.5" cy="14.5" r="1.7" fill="#FFFBEB" />
        </>
      )}

      {/* Neck & Fretboard */}
      <rect x="54.5" y="26.5" width="19" height="23" rx="3" fill="#0F172A" />
      <rect x="56" y="27" width="16" height="22" rx="2" fill="#1E293B" />
      <line x1="55.5" y1="28.5" x2="72.5" y2="28.5" stroke="#FDE68A" strokeWidth="2.4" strokeLinecap="round" />
      {!isCompact && (
        <>
          <line x1="56.5" y1="35" x2="71.5" y2="35" stroke="#FBBF24" strokeWidth="1.6" strokeOpacity="0.75" />
          <line x1="56.5" y1="41.5" x2="71.5" y2="41.5" stroke="#FBBF24" strokeWidth="1.6" strokeOpacity="0.75" />
        </>
      )}

      {/* Plump 3D Guitar Pick Shield: #D95F00 thick 3D bottom lip + Sunset Amber-Coral face */}
      <path
        d="M64 44.5C88.5 44.5 106.5 54.5 105.2 73.5C103.8 93.2 83.8 112.5 69.2 121.2C66 123.1 62 123.1 58.8 121.2C44.2 112.5 24.2 93.2 22.8 73.5C21.5 54.5 39.5 44.5 64 44.5Z"
        fill="#D95F00"
      />
      <path
        d="M64 39C88.5 39 106.5 49 105.2 68C103.8 87.7 83.8 107 69.2 115.7C66 117.6 62 117.6 58.8 115.7C44.2 107 24.2 87.7 22.8 68C21.5 49 39.5 39 64 39Z"
        fill={`url(#${pickGradId})`}
      />
      {!isCompact && (
        <path
          d="M64 43.2C85.2 43.2 100.8 51.8 99.7 68C98.5 85 81.2 101.8 68.2 109.7C65.6 111.2 62.4 111.2 59.8 109.7C46.8 101.8 29.5 85 28.3 68C27.2 51.8 42.8 43.2 64 43.2Z"
          stroke="#FFE58F"
          strokeWidth="2"
          strokeOpacity="0.72"
        />
      )}
      <path
        d="M31.5 57.5C35.2 48.8 44.2 44.2 53.5 43.4"
        stroke="#FFFBEB"
        strokeWidth={isCompact ? '4' : '3.6'}
        strokeLinecap="round"
        strokeOpacity="0.9"
      />

      {/* Central Deep-Sea Indigo Soundhole & Sky-Cyan Acoustic Resonance Ring */}
      {!isCompact && <circle cx="64" cy="73.5" r="23.5" fill="#1E293B" fillOpacity="0.2" />}
      <circle cx="64" cy="73.5" r="21.5" fill="#1E293B" stroke="#38BDF8" strokeWidth={isCompact ? '3.4' : '3'} />
      {!isCompact && (
        <>
          <circle cx="64" cy="73.5" r="17.2" fill="#0F172A" stroke="#7DD3FC" strokeWidth="1.5" strokeOpacity="0.75" />
          <path
            d="M48.5 65.5C51.2 59.8 57.1 56 64 56C70.9 56 76.8 59.8 79.5 65.5"
            stroke="#38BDF8"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeOpacity="0.65"
          />
        </>
      )}

      {/* Sculpted Indigo & Gold Acoustic Bridge */}
      <rect x="49.5" y="100.5" width="29" height="6.8" rx="3.4" fill="#B44600" />
      <rect x="49.5" y="98.8" width="29" height="6.5" rx="3.25" fill="#1E293B" stroke="#FDE68A" strokeWidth="1.5" />

      {/* Guitar Strings running from Headstock through the Soundhole Star to Bridge */}
      {!isCompact && (
        <>
          <line x1="59" y1="18.5" x2="59" y2="101.8" stroke="#FEF3C7" strokeWidth="1.75" strokeLinecap="round" strokeOpacity="0.92" />
          <line x1="69" y1="18.5" x2="69" y2="101.8" stroke="#FEF3C7" strokeWidth="1.75" strokeLinecap="round" strokeOpacity="0.92" />
          <circle cx="59" cy="102" r="1.4" fill="#FDE047" />
          <circle cx="64" cy="102" r="1.4" fill="#FDE047" />
          <circle cx="69" cy="102" r="1.4" fill="#FDE047" />
        </>
      )}
      <line x1="64" y1="16.5" x2="64" y2="101.8" stroke="#FFFBEB" strokeWidth={isCompact ? '2.2' : '1.95'} strokeLinecap="round" />

      {/* Radiant 4-Pointed Musical Gold Star at Soundhole Center (#FFFBEB + Golden Halo) */}
      <path
        d="M64 55.5L68.8 68.7L82 73.5L68.8 78.3L64 91.5L59.2 78.3L46 73.5L59.2 68.7L64 55.5Z"
        fill="#FBBF24"
      />
      <path
        d="M64 59.2L67.4 70.1L78.3 73.5L67.4 76.9L64 87.8L60.6 76.9L49.7 73.5L60.6 70.1L64 59.2Z"
        fill="#FFFBEB"
      />
      {!isCompact && (
        <>
          <circle cx="75.5" cy="63.5" r="1.8" fill="#38BDF8" />
          <circle cx="52.5" cy="82.5" r="1.6" fill="#5EEAD4" />
        </>
      )}
    </svg>
  )

  if (!showWordmark) return badge

  return (
    <span className={`brand-logo-wrap${className ? ` ${className}` : ''}`}>
      {badge}
      <span className="brand-logo-wordmark">
        <b>{wordmark}</b>
        {effectiveSubtitle ? <small>{effectiveSubtitle}</small> : null}
      </span>
    </span>
  )
}
