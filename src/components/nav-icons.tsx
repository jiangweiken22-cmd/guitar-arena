import type { ReactNode } from 'react'

export type IconProps = { size?: number; className?: string; 'aria-hidden'?: boolean; 'aria-label'?: string }

type IconRest = Omit<IconProps, 'size' | 'className'>

/* Line-icon contract kept intact for auxiliary icons and shell-rule assertions. */
export const iconProps = {
  viewBox: '0 0 24 24',
  fill: 'none',
  stroke: 'currentColor',
  strokeWidth: 2.1,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
}

function NavLineIcon({ size, className, children, 'aria-label': ariaLabel, 'aria-hidden': ariaHidden = true }: IconProps & { children: ReactNode }) {
  return (
    <svg
      {...iconProps}
      width={size}
      height={size}
      className={className}
      focusable="false"
      role={ariaLabel ? 'img' : 'presentation'}
      aria-hidden={ariaLabel ? undefined : ariaHidden}
      aria-label={ariaLabel}
    >
      {children}
    </svg>
  )
}

function ColorfulNavIcon({
  size = 32,
  className,
  children,
  'aria-label': ariaLabel,
  'aria-hidden': ariaHidden = true,
}: IconProps & { children: ReactNode }) {
  return (
    <svg
      viewBox="0 0 32 32"
      fill="none"
      width={size}
      height={size}
      className={className}
      data-colorful-nav="true"
      focusable="false"
      role={ariaLabel ? 'img' : 'presentation'}
      aria-hidden={ariaLabel ? undefined : ariaHidden}
      aria-label={ariaLabel}
    >
      {children}
    </svg>
  )
}

/** 1 · 首页（NavHome / DuoHomeHouseIcon）：#58CC02 羽毛绿立体音乐小屋 + #FF9600 橙顶 + #FFC800 星章 */
export function NavHome({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      {/* Cottage walls 3D lip + Feather green facade */}
      <path d="M6.5 14L16 6.5L25.5 14V25.5C25.5 27.6 24.3 28.8 22.2 28.8H9.8C7.7 28.8 6.5 27.6 6.5 25.5V14Z" fill="#46A302" />
      <path d="M6.5 12.6L16 5.2L25.5 12.6V23.8C25.5 25.9 24.3 27.1 22.2 27.1H9.8C7.7 27.1 6.5 25.9 6.5 23.8V12.6Z" fill="#58CC02" />
      {/* Fox-orange 3D pitched roof lip + face */}
      <path
        d="M3.3 12.3L13.4 4.2C15 2.9 17 2.9 18.6 4.2L28.7 12.3C29.8 13.3 29.8 14.5 28.7 15.5C27.9 16.2 26.8 16.2 25.8 15.4L16 7.5L6.2 15.4C5.2 16.2 4.1 16.2 3.3 15.5C2.2 14.5 2.2 13.3 3.3 12.3Z"
        fill="#E58700"
      />
      <path
        d="M3.3 10.4L13.4 2.4C15 1.1 17 1.1 18.6 2.4L28.7 10.4C29.8 11.4 29.8 12.6 28.7 13.6C27.9 14.3 26.8 14.3 25.8 13.5L16 5.6L6.2 13.5C5.2 14.3 4.1 14.3 3.3 13.6C2.2 12.6 2.2 11.4 3.3 10.4Z"
        fill="#FF9600"
      />
      {/* Roof top-left specular shine */}
      <path d="M8.6 6.4L15 1.9" stroke="#FFD07A" strokeWidth="2" strokeLinecap="round" />
      {/* 3D Bee-gold star emblem */}
      <path
        d="M15.1 11.3C15.65 10.3 16.35 10.3 16.9 11.3L18.1 13.8L20.85 14.2C21.95 14.4 22.1 14.95 21.3 15.75L19.3 17.7L19.75 20.45C19.95 21.5 19.5 21.85 18.55 21.35L16 20L13.45 21.35C12.5 21.85 12.05 21.5 12.25 20.45L12.7 17.7L10.7 15.75C9.9 14.95 10.05 14.4 11.15 14.2L13.9 13.8L15.1 11.3Z"
        fill="#46A302"
      />
      <path
        d="M15.1 10.1C15.65 9.1 16.35 9.1 16.9 10.1L18.1 12.6L20.85 13C21.95 13.2 22.1 13.75 21.3 14.55L19.3 16.5L19.75 19.25C19.95 20.3 19.5 20.65 18.55 20.15L16 18.8L13.45 20.15C12.5 20.65 12.05 20.3 12.25 19.25L12.7 16.5L10.7 14.55C9.9 13.75 10.05 13.2 11.15 13L13.9 12.6L15.1 10.1Z"
        fill="#FFC800"
      />
      {/* Warm doorstep */}
      <rect x="11.2" y="22.8" width="9.6" height="3.2" rx="1.6" fill="#E58700" />
      <rect x="11.2" y="21.7" width="9.6" height="3.1" rx="1.55" fill="#FF9600" />
    </ColorfulNavIcon>
  )
}

/** 2 · 伙伴（NavFriends / DuoFriendsShieldIcon）：#1CB0F6 天空蓝 + #CE82FF 精灵紫双伙伴卡与金星 */
export function NavFriends({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      {/* Left tilted Macaw-blue buddy card lip + face */}
      <g transform="rotate(-11 11.5 14.5)">
        <rect x="3.5" y="4.8" width="15.8" height="21.2" rx="4.2" fill="#1899D6" />
        <rect x="3.5" y="3.1" width="15.8" height="21" rx="4.2" fill="#1CB0F6" />
        <path d="M6.8 8.6V6.4H9.8" stroke="#78D5FF" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      {/* Right tilted Beetle-purple buddy card lip + face */}
      <g transform="rotate(9 20 17.5)">
        <rect x="11.4" y="7.4" width="16.4" height="21.6" rx="4.2" fill="#A568CC" />
        <rect x="11.4" y="5.6" width="16.4" height="21.4" rx="4.2" fill="#CE82FF" />
        <path d="M14.8 11.2V9H17.8" stroke="#F0D4FF" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
      </g>
      {/* 3D Bee-gold friendship star */}
      <path
        d="M18.9 13.1C19.45 12.2 20.15 12.2 20.65 13.15L21.75 15.55L24.35 16.05C25.35 16.25 25.5 16.8 24.7 17.5L22.7 19.3L23.1 21.95C23.25 22.95 22.8 23.3 21.9 22.8L19.6 21.45L17.25 22.75C16.35 23.2 15.9 22.85 16.1 21.85L16.55 19.25L14.65 17.4C13.9 16.65 14.05 16.1 15.05 15.95L17.7 15.5L18.9 13.1Z"
        fill="#E5B400"
      />
      <path
        d="M18.9 11.8C19.45 10.9 20.15 10.9 20.65 11.85L21.75 14.25L24.35 14.75C25.35 14.95 25.5 15.5 24.7 16.2L22.7 18L23.1 20.65C23.25 21.65 22.8 22 21.9 21.5L19.6 20.15L17.25 21.45C16.35 21.9 15.9 21.55 16.1 20.55L16.55 17.95L14.65 16.1C13.9 15.35 14.05 14.8 15.05 14.65L17.7 14.2L18.9 11.8Z"
        fill="#FFC800"
      />
    </ColorfulNavIcon>
  )
}

/** 3 · 目标（NavGoals / DuoTargetBullseyeIcon）：#FF4B4B 珊瑚红立体靶盘 + #FFC800 金羽飞镖 */
export function NavGoals({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      {/* 3D Cardinal-red bullseye disc lip + face */}
      <circle cx="14.2" cy="18.2" r="11.4" fill="#EA2B2B" />
      <circle cx="13.6" cy="16.6" r="11.4" fill="#FF4B4B" />
      {/* Concentric crisp target rings */}
      <circle cx="13.6" cy="16.6" r="8.2" fill="#FFFFFF" />
      <circle cx="13.6" cy="16.6" r="5.1" fill="#FF4B4B" />
      <circle cx="13.6" cy="16.6" r="2.4" fill="#FFFFFF" />
      {/* Specular arc on red rim */}
      <path d="M6.6 10.4C8.4 8.2 10.8 7.1 13.6 7.1" stroke="#FF9494" strokeWidth="2" strokeLinecap="round" />
      {/* Golden-fletched dart shaft + fletching hitting bullseye */}
      <path d="M14.6 15.8L25.4 5" stroke="#E58700" strokeWidth="3.2" strokeLinecap="round" />
      <path d="M14.2 15.4L25 4.6" stroke="#FFC800" strokeWidth="2.4" strokeLinecap="round" />
      <path d="M13.5 11.8L18.2 16.5L12.6 18.2C11.8 18.4 11.4 18 11.6 17.2L13.5 11.8Z" fill="#FFC800" />
      <path d="M21.4 4L24.6 1.6C25.3 1.1 26.2 1.6 26.2 2.5V5.6H29.3C30.2 5.6 30.7 6.5 30.1 7.2L27.2 10.1C26.7 10.6 26.1 10.7 25.4 10.6L21.6 10C21 9.9 20.6 9.5 20.6 8.9V5.2C20.6 4.7 20.9 4.3 21.4 4Z" fill="#FF9600" />
      <path d="M21.4 3.4L24.6 1C25.3 0.5 26.2 1 26.2 1.9V5H29.3C30.2 5 30.7 5.9 30.1 6.6L27.2 9.5L21 8.8V4.6C21 4.1 21.1 3.7 21.4 3.4Z" fill="#FFC800" />
    </ColorfulNavIcon>
  )
}

/** 4 · 舞台（NavStage / DuoTrophyCupIcon）：精致 3D 皇家黄金冠军奖杯（Trophy） */
export function NavStage({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      {/* Sculpted twin golden handles with inner highlight */}
      <path
        d="M8.5 7.5H4.8C3.8 7.5 3.2 8.2 3.3 9.2C3.7 13.8 6.4 16.9 10.6 17.5M23.5 7.5H27.2C28.2 7.5 28.8 8.2 28.7 9.2C28.3 13.8 25.6 16.9 21.4 17.5"
        stroke="#D99400"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M8.5 6.8H5.1C4.3 6.8 3.9 7.3 4 8.1C4.3 12 6.6 14.9 10.2 15.6M23.5 6.8H26.9C27.7 6.8 28.1 7.3 28 8.1C27.7 12 25.4 14.9 21.8 15.6"
        stroke="#FFD43B"
        strokeWidth="1.7"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      {/* Stem & stepped 3D golden marble pedestal */}
      <rect x="13.6" y="19.2" width="4.8" height="5.4" rx="1.2" fill="#D99400" />
      <rect x="14.2" y="19.2" width="2.4" height="5.2" rx="0.8" fill="#FFC800" />
      <rect x="9.6" y="24.2" width="12.8" height="3.2" rx="1.6" fill="#FFD43B" />
      <rect x="7.6" y="27.2" width="16.8" height="3.2" rx="1.6" fill="#B87400" />
      <rect x="7.6" y="26.1" width="16.8" height="3.1" rx="1.55" fill="#FFC800" />
      <rect x="11.4" y="26.8" width="9.2" height="1.6" rx="0.8" fill="#FFFBEB" fillOpacity="0.85" />
      {/* 3D Golden Chalice Cup + shaded right contour */}
      <path
        d="M8.2 4.4H23.8C24.9 4.4 25.6 5.2 25.4 6.3L23.8 14C22.7 18.4 19.8 20.9 16 20.9C12.2 20.9 9.3 18.4 8.2 14L6.6 6.3C6.4 5.2 7.1 4.4 8.2 4.4Z"
        fill="#FFC800"
      />
      <path
        d="M20.8 4.4H23.8C24.9 4.4 25.6 5.2 25.4 6.3L23.8 14C22.7 18.4 19.8 20.9 16 20.9C14.3 20.9 12.8 20.3 11.5 19.3C16.8 19.8 19.8 16.5 20.6 11.4L20.8 4.4Z"
        fill="#E5A400"
      />
      {/* Top golden lip + specular gleam */}
      <rect x="6.6" y="3.2" width="18.8" height="2.8" rx="1.4" fill="#FFE066" />
      <path d="M9.4 4.5H15.6" stroke="#FFFBEB" strokeWidth="1.6" strokeLinecap="round" />
      {/* Center 4-point star jewel crest */}
      <circle cx="16" cy="12.2" r="4.6" fill="#FF7A00" />
      <circle cx="16" cy="11.8" r="4.2" fill="#FF9600" />
      <path
        d="M16 8.3L17.1 10.7L19.5 11.8L17.1 12.9L16 15.3L14.9 12.9L12.5 11.8L14.9 10.7L16 8.3Z"
        fill="#FFFBEB"
      />
    </ColorfulNavIcon>
  )
}

/** 5 · 技能（NavSkills / DuoGuitarPickStarIcon）：#1CB0F6 金刚鹦鹉蓝立体方块 + #FFC800 闪电徽章 */
export function NavSkills({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      {/* Macaw-blue 3D squircle badge lip + face */}
      <rect x="3" y="4.6" width="26" height="25.2" rx="7.6" fill="#1899D6" />
      <rect x="3" y="2.6" width="26" height="25" rx="7.6" fill="#1CB0F6" />
      {/* Subtle guitar fret lines */}
      <line x1="7.4" y1="9.6" x2="24.6" y2="9.6" stroke="#1899D6" strokeWidth="2" strokeLinecap="round" />
      <line x1="7.4" y1="15.1" x2="24.6" y2="15.1" stroke="#1899D6" strokeWidth="2" strokeLinecap="round" />
      <line x1="7.4" y1="20.6" x2="24.6" y2="20.6" stroke="#1899D6" strokeWidth="2" strokeLinecap="round" />
      {/* Specular corner gleam */}
      <path d="M7.6 6.2H12.4" stroke="#84D8FF" strokeWidth="2.1" strokeLinecap="round" />
      {/* Bold 3D Fox-orange lip + Bee-gold mastery lightning bolt */}
      <path
        d="M17.4 6.6C18.1 5.9 18.9 6.2 18.6 7.2L16.3 13.8H21.4C22.5 13.8 22.8 14.5 22 15.5L13.6 25.1C12.9 25.8 12.1 25.5 12.4 24.5L14.7 17.6H9.8C8.7 17.6 8.4 16.9 9.2 15.9L17.4 6.6Z"
        fill="#E58700"
      />
      <path
        d="M17.4 5.2C18.1 4.5 18.9 4.8 18.6 5.8L16.3 12.4H21.4C22.5 12.4 22.8 13.1 22 14.1L13.6 23.7C12.9 24.4 12.1 24.1 12.4 23.1L14.7 16.2H9.8C8.7 16.2 8.4 15.5 9.2 14.5L17.4 5.2Z"
        fill="#FFC800"
      />
    </ColorfulNavIcon>
  )
}

/** 6 · 商城（NavShop / DuoShopGemBagIcon）：精致 3D 宝石礼盒徽章（Gem Gift-Box Crest） */
export function NavShop({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      {/* Twin 3D golden ribbon bow loops on top */}
      <path
        d="M15.6 8.8L10.4 4.6C8.8 3.4 6.6 4.4 6.8 6.4C7 8.1 8.8 9.4 11.4 9.6H15.6V8.8ZM16.4 8.8L21.6 4.6C23.2 3.4 25.4 4.4 25.2 6.4C25 8.1 23.2 9.4 20.6 9.6H16.4V8.8Z"
        fill="#E5A400"
      />
      <path
        d="M15.6 7.8L10.8 3.9C9.3 2.7 7.2 3.7 7.4 5.6C7.6 7.2 9.3 8.4 11.8 8.6H15.6V7.8ZM16.4 7.8L21.2 3.9C22.7 2.7 24.8 3.7 24.6 5.6C24.4 7.2 22.7 8.4 20.2 8.6H16.4V7.8Z"
        fill="#FFD43B"
      />
      <circle cx="16" cy="7.8" r="2.2" fill="#FF9600" />
      {/* 3D Gift box lower body lip + coral-crimson velvet box */}
      <rect x="4.8" y="14.8" width="22.4" height="14.4" rx="4" fill="#C92A2A" />
      <rect x="4.8" y="13" width="22.4" height="14.2" rx="4" fill="#FF4B4B" />
      {/* Vertical golden satin ribbon */}
      <rect x="13.4" y="8.8" width="5.2" height="20.4" fill="#D99400" />
      <rect x="13.4" y="8.8" width="5.2" height="18.4" fill="#FFC800" />
      {/* 3D Gift box lid lip + face */}
      <rect x="3.4" y="10.2" width="25.2" height="5.2" rx="2.4" fill="#D92B2B" />
      <rect x="3.4" y="8.6" width="25.2" height="5" rx="2.4" fill="#FF6B6B" />
      <rect x="13.4" y="8.6" width="5.2" height="5" fill="#FFE066" />
      <path d="M6.4 10.4H11.4" stroke="#FFC9C9" strokeWidth="1.6" strokeLinecap="round" />
      {/* Center faceted Sky-Diamond Gem Crest */}
      <path d="M16 13.2L21.4 18.6L16 24L10.6 18.6L16 13.2Z" fill="#0F766E" />
      <path d="M16 12.2L21.4 17.6L16 23L10.6 17.6L16 12.2Z" fill="#14B8A6" stroke="#FFFBEB" strokeWidth="1.4" />
      <path d="M16 12.8L20.4 17.6H16V12.8Z" fill="#5EEAD4" />
      <circle cx="15.2" cy="16.4" r="1.1" fill="#FFFBEB" />
    </ColorfulNavIcon>
  )
}

/** Legacy & pedagogy exports preserved with 32x32 3D-flat vector geometry */
export function NavPractice({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      <path
        d="M16 5.8C23.2 5.8 27.2 9.6 26.7 15.6C26.2 21.4 20.3 27.9 16 29.5C11.7 27.9 5.8 21.4 5.3 15.6C4.8 9.6 8.8 5.8 16 5.8Z"
        fill="#E5B400"
      />
      <path
        d="M16 3.6C23.2 3.6 27.2 7.4 26.7 13.4C26.2 19.2 20.3 25.7 16 27.3C11.7 25.7 5.8 19.2 5.3 13.4C4.8 7.4 8.8 3.6 16 3.6Z"
        fill="#FFC800"
      />
      <path
        d="M17.8 18.8V9.4C17.8 8.7 18.4 8.2 19.1 8.4L24.4 9.6C25.1 9.7 25.5 10.3 25.5 11V13C25.5 13.7 24.8 14.1 24.1 13.9L20.8 13.2V19.2"
        fill="#1CB0F6"
      />
      <ellipse cx="16.2" cy="19.5" rx="3.9" ry="2.9" transform="rotate(-14 16.2 19.5)" fill="#1CB0F6" />
    </ColorfulNavIcon>
  )
}

export const NavRewards = NavShop

export function NavProfile({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      <circle cx="16" cy="17.2" r="12.6" fill="#1899D6" />
      <circle cx="16" cy="15.2" r="12.6" fill="#1CB0F6" />
      <circle cx="11.2" cy="10.6" r="3" fill="#FFFFFF" />
      <circle cx="20.8" cy="10.6" r="3" fill="#FFFFFF" />
      <circle cx="16" cy="15.8" r="7.2" fill="#FFFFFF" />
      <path d="M12.2 15.1Q13.5 13.5 14.8 15.1" stroke="#3C3C3C" strokeWidth="2.1" strokeLinecap="round" />
      <path d="M17.2 15.1Q18.5 13.5 19.8 15.1" stroke="#3C3C3C" strokeWidth="2.1" strokeLinecap="round" />
      <path d="M14.1 18Q16 19.8 17.9 18" stroke="#3C3C3C" strokeWidth="2" strokeLinecap="round" />
    </ColorfulNavIcon>
  )
}

/** Duolingo gamification & pedagogy 3D-flat helper icons */
export function DuoStreakFlameIcon({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      <path
        d="M16.8 3.2C17.4 8.2 24.8 10.6 24.8 18.4C24.8 24.4 20.6 28.8 15.8 28.8C10.8 28.8 7.2 24.6 7.2 19.2C7.2 15.2 9.4 12.2 11.8 10.4C11.4 13.2 12.8 14.6 14.2 14.2C13.2 9.8 14.8 5.8 16.8 3.2Z"
        fill="#E58700"
      />
      <path
        d="M16.8 2C17.4 7 24.8 9.4 24.8 17.2C24.8 23.2 20.6 27.6 15.8 27.6C10.8 27.6 7.2 23.4 7.2 18C7.2 14 9.4 11 11.8 9.2C11.4 12 12.8 13.4 14.2 13C13.2 8.6 14.8 4.6 16.8 2Z"
        fill="#FF9600"
      />
      <path
        d="M16.2 13.6C16.8 16.2 20.2 17.6 20.2 21.2C20.2 24.1 18.2 26 15.8 26C13.4 26 11.6 24.1 11.6 21.4C11.6 18.8 13.8 16.4 16.2 13.6Z"
        fill="#FFC800"
      />
    </ColorfulNavIcon>
  )
}

export function DuoStarGemIcon({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      <path d="M16 3.8L25.6 10.4V22.4L16 29L6.4 22.4V10.4L16 3.8Z" fill="#1899D6" />
      <path d="M16 2.4L25.6 9V20.8L16 27.4L6.4 20.8V9L16 2.4Z" fill="#1CB0F6" />
      <path d="M16 2.4L25.6 9L16 14.8L6.4 9L16 2.4Z" fill="#78D5FF" />
      <path d="M16 7.4L20.8 10.8V18.8L16 22.2L11.2 18.8V10.8L16 7.4Z" fill="#3EBCF7" />
    </ColorfulNavIcon>
  )
}

export const DuoChest3DIcon = NavShop

export function DuoMetronomeToolIcon({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      <path d="M11.2 5.8H20.8L25.4 27.6C25.7 28.8 24.8 29.8 23.5 29.8H8.5C7.2 29.8 6.3 28.8 6.6 27.6L11.2 5.8Z" fill="#1899D6" />
      <path d="M11.2 4H20.8L25.4 25.8C25.7 27 24.8 28 23.5 28H8.5C7.2 28 6.3 27 6.6 25.8L11.2 4Z" fill="#1CB0F6" />
      <rect x="12" y="8" width="8" height="14" rx="2.4" fill="#DDF4FF" />
      <line x1="16" y1="22" x2="23.2" y2="7.6" stroke="#FF9600" strokeWidth="3" strokeLinecap="round" />
      <circle cx="20.8" cy="12.4" r="2.8" fill="#FFC800" />
    </ColorfulNavIcon>
  )
}

export function DuoOnboardingCoachIcon({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      {/* Studio headphone band */}
      <path d="M6.8 14.5V12C6.8 7 10.9 3.4 16 3.4C21.1 3.4 25.2 7 25.2 12V14.5" stroke="#1E293B" strokeWidth="2.8" strokeLinecap="round" />
      {/* PickStar Sunset Guitar Pick Shield Coach Crest */}
      <path
        d="M16 8.4C22.4 8.4 26.6 11.2 26.2 16.4C25.8 21.8 20.7 26.8 17.2 29C16.4 29.5 15.6 29.5 14.8 29C11.3 26.8 6.2 21.8 5.8 16.4C5.4 11.2 9.6 8.4 16 8.4Z"
        fill="#D95F00"
      />
      <path
        d="M16 7C22.4 7 26.6 9.8 26.2 15C25.8 20.4 20.7 25.4 17.2 27.6C16.4 28.1 15.6 28.1 14.8 27.6C11.3 25.4 6.2 20.4 5.8 15C5.4 9.8 9.6 7 16 7Z"
        fill="#FF8A00"
      />
      {/* Headphone ear cups */}
      <rect x="4" y="11" width="3.8" height="6.8" rx="1.9" fill="#14B8A6" />
      <rect x="24.2" y="11" width="3.8" height="6.8" rx="1.9" fill="#14B8A6" />
      {/* Deep indigo soundhole + 4-pointed musical gold star */}
      <circle cx="16" cy="16.4" r="5.2" fill="#1E293B" stroke="#38BDF8" strokeWidth="1.4" />
      <path d="M16 12.2L17.2 15.2L20.2 16.4L17.2 17.6L16 20.6L14.8 17.6L11.8 16.4L14.8 15.2L16 12.2Z" fill="#FFFBEB" />
    </ColorfulNavIcon>
  )
}

export function DuoCrownIcon({ size = 32, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      <path d="M5.4 23.8L3.8 10.6L10.8 15.2L16 7.4L21.2 15.2L28.2 10.6L26.6 23.8H5.4Z" fill="#E5B400" />
      <path d="M5.4 21.8L3.8 8.8L10.8 13.4L16 5.6L21.2 13.4L28.2 8.8L26.6 21.8H5.4Z" fill="#FFC800" />
      <rect x="5.4" y="22.4" width="21.2" height="3.8" rx="1.9" fill="#E5B400" />
      <rect x="5.4" y="21.2" width="21.2" height="3.6" rx="1.8" fill="#FFE366" />
      <circle cx="16" cy="16.4" r="2" fill="#FF4B4B" />
    </ColorfulNavIcon>
  )
}

export function DuoMedalRankIcon({
  rank = 1,
  size = 32,
  className,
  ...rest
}: IconRest & { rank?: 1 | 2 | 3; size?: number; className?: string }) {
  const palette =
    rank === 1
      ? { face: '#FFC800', lip: '#E5B400', shine: '#FFF3B0', ribbon: '#FF4B4B' }
      : rank === 2
        ? { face: '#D7E0EA', lip: '#9FB0C3', shine: '#FFFFFF', ribbon: '#1CB0F6' }
        : { face: '#F09A53', lip: '#C56E29', shine: '#FFD2A8', ribbon: '#58CC02' }
  return (
    <ColorfulNavIcon size={size} className={className} {...rest}>
      <path d="M9.6 3.4H14.8L16 11.4H11.6L9.6 3.4Z" fill={palette.ribbon} />
      <path d="M22.4 3.4H17.2L16 11.4H20.4L22.4 3.4Z" fill={palette.ribbon} />
      <circle cx="16" cy="19.8" r="9.4" fill={palette.lip} />
      <circle cx="16" cy="18.2" r="9.4" fill={palette.face} />
      <circle cx="16" cy="18.2" r="6.4" fill={palette.shine} fillOpacity="0.35" />
      <path d="M16 13.2L17.3 16L20.4 16.4L18.1 18.6L18.7 21.6L16 20.1L13.3 21.6L13.9 18.6L11.6 16.4L14.7 16L16 13.2Z" fill="#FFFFFF" />
    </ColorfulNavIcon>
  )
}

/** Auxiliary line icons preserving the 24x24 currentColor contract. */
export function PosterIcon({ size = 20, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <NavLineIcon size={size} className={className} {...rest}>
      <rect x="4" y="4" width="16" height="16" rx="3" />
      <path d="M8 9h8M8 13h5" />
    </NavLineIcon>
  )
}

export function SettingsIcon({ size = 20, className, ...rest }: IconRest & { size?: number; className?: string }) {
  return (
    <NavLineIcon size={size} className={className} {...rest}>
      <circle cx="12" cy="12" r="3" />
      <path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z" />
    </NavLineIcon>
  )
}

export const DuoHomeHouseIcon = NavHome
export const DuoFriendsShieldIcon = NavFriends
export const DuoTargetBullseyeIcon = NavGoals
export const DuoTrophyCupIcon = NavStage
export const DuoGuitarPickStarIcon = NavSkills
export const DuoShopGemBagIcon = NavShop

export const HomeIcon = NavHome
export const FriendsIcon = NavFriends
export const GoalsIcon = NavGoals
export const StageIcon = NavStage
export const SkillIcon = NavSkills
export const ShopIcon = NavShop
export const PracticeIcon = NavPractice
export const RewardIcon = NavRewards
export const ProfileIcon = NavProfile
