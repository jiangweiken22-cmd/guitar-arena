import { useEffect, useRef, useState, type FormEvent, type SyntheticEvent } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowRight, Eye, EyeOff, Lock, Smile, Star, User } from 'lucide-react'
import { BrandLogo } from '../components/BrandLogo'
import { isRegistrationPending, login as loginOnServer, PASSWORD_STRENGTH_LABEL, passwordStrength, register as registerOnServer, type SessionUser } from '../lib/api/auth'
import { migrateLocalDataToCloud, type MigrationSummary } from '../lib/migration'
import { ApiError, isOfflineError } from '../lib/api/client'
import { DEFAULT_CHARACTER_ASSETS } from '../domain/encouragements'
import { migrateLegacyDataIfNeeded } from './shared'
import { applyPictureImageFallback } from '../lib/imageFallback'
import { LanguageControl } from '../components/LanguageControl'
import { AppDialog } from '../components/AppDialog'
import { fetchCapabilities } from '../lib/api/capabilities'
import { applyThemeForAccount } from '../lib/theme'
import { renderAuthMessage, useAuthText, type AuthMessage } from '../i18n/authResources'
import './login.css'
import '../styles/duolingo-v7-brand-login.css'

function authErrorMessage(error: unknown): AuthMessage {
  if (error instanceof ApiError && error.status > 0) return error.message
  if (isOfflineError(error)) return { key: '现在连不上服务器，请检查网络后再试。' }
  return { key: '登录没有成功，请稍后再试。' }
}

const LOGIN_CHARACTER_ART = {
  pangda: { name: '胖哒', asset: DEFAULT_CHARACTER_ASSETS.pangda },
  momo: { name: '墨墨', asset: DEFAULT_CHARACTER_ASSETS.momo },
  ameng: { name: '阿蒙', asset: DEFAULT_CHARACTER_ASSETS.ameng },
} as const

type LoginSceneSet = { desktop: string; mobile: string }

const LOGIN_SCENE: LoginSceneSet = {
  desktop: './assets/generated/login-scene-desktop-20261108.webp',
  mobile: './assets/generated/login-scene-pangda-mobile-20261003.webp',
}
const LOGIN_SCENE_LEGACY: LoginSceneSet = {
  desktop: './assets/generated/login-scene-desktop-20260928-v1.png',
  mobile: './assets/generated/login-scene-mobile-20260928-v1.png',
}
const LOGIN_ART = {
  hero: LOGIN_CHARACTER_ART.pangda.asset,
}

function handleLoginImageError(event: SyntheticEvent<HTMLImageElement>) {
  const image = event.currentTarget
  applyPictureImageFallback(image, image.classList.contains('login-art-scene') ? 'scene' : 'character')
}

function LoginBrand() {
  const text = useAuthText()
  return (
    <p className="login-brand">
      <span className="login-brand-mark" aria-hidden="true">
        <BrandLogo size={40} showWordmark={false} />
        <img src="./brand-mark.png" alt="" aria-hidden="true" className="login-brand-compat-img" />
      </span>
      <span className="login-brand-name">
        <b>{text('练吉他')}</b>
        <small>{text('让音乐陪伴每一个喜欢的你')}</small>
      </span>
    </p>
  )
}

/** Original 3D Sunset Amber-Gold Acoustic Guitar + Lake-Teal Soundwave Stage + Floating Star Note Badges */
function DuoGuitarAdventureIllustration() {
  return (
    <svg
      className="duo-login-vector-svg"
      viewBox="0 0 360 240"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <defs>
        <linearGradient id="pickstar-stage-wave" x1="46" y1="196" x2="314" y2="226" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#14B8A6" />
          <stop offset="52%" stopColor="#0EA5A4" />
          <stop offset="100%" stopColor="#0284C7" />
        </linearGradient>
        <linearGradient id="pickstar-guitar-face" x1="120" y1="74" x2="232" y2="196" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFD43B" />
          <stop offset="48%" stopColor="#FF8A00" />
          <stop offset="100%" stopColor="#F95700" />
        </linearGradient>
        <linearGradient id="pickstar-aura-ribbon" x1="54" y1="158" x2="306" y2="96" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#5EEAD4" stopOpacity="0.2" />
          <stop offset="50%" stopColor="#38BDF8" stopOpacity="0.55" />
          <stop offset="100%" stopColor="#FBBF24" stopOpacity="0.3" />
        </linearGradient>
      </defs>

      {/* Lake-Teal 3D Acoustic Soundwave Stage & Resonance Rings */}
      <ellipse cx="180" cy="214" rx="124" ry="18" fill="#0F766E" fillOpacity="0.28" />
      <ellipse cx="180" cy="209" rx="114" ry="16" fill="url(#pickstar-stage-wave)" />
      <ellipse cx="180" cy="206" rx="98" ry="12" fill="#CCFBF1" />
      <ellipse cx="180" cy="206" rx="76" ry="8.5" stroke="#14B8A6" strokeWidth="2" strokeDasharray="8 6" />

      {/* Flowing Lake-Teal & Sky-Cyan Acoustic Ribbon Waves */}
      <path
        d="M42 162C84 134 128 178 180 146C232 114 274 152 318 118"
        stroke="url(#pickstar-aura-ribbon)"
        strokeWidth="12"
        strokeLinecap="round"
      />
      <path
        d="M52 174C96 150 136 184 184 156C232 128 268 158 310 132"
        stroke="#2DD4BF"
        strokeWidth="3"
        strokeLinecap="round"
        strokeOpacity="0.65"
      />

      {/* Left Floating 3D PickStar Shield Badge Puck */}
      <g transform="translate(26 132)">
        <ellipse cx="28" cy="30" rx="23" ry="21" fill="#D95F00" />
        <ellipse cx="28" cy="24" rx="23" ry="21" fill="#FF8A00" />
        <ellipse cx="28" cy="24" rx="18" ry="16.5" stroke="#FFE58F" strokeWidth="1.8" strokeOpacity="0.8" />
        <path
          d="M28 11.5L31.4 20.6L40.5 24L31.4 27.4L28 36.5L24.6 27.4L15.5 24L24.6 20.6L28 11.5Z"
          fill="#FFFBEB"
        />
      </g>

      {/* Right Floating 3D Lake-Teal Musical Crest Puck */}
      <g transform="translate(280 128)">
        <ellipse cx="26" cy="28" rx="22" ry="20" fill="#0F766E" />
        <ellipse cx="26" cy="22" rx="22" ry="20" fill="#14B8A6" />
        <ellipse cx="26" cy="22" rx="17" ry="15.5" stroke="#99F6E4" strokeWidth="1.6" strokeOpacity="0.75" />
        <path
          d="M24 12.5V25.2C24 27.5 22 29.2 19.5 29.2C17.2 29.2 15.6 27.8 15.6 25.8C15.6 23.7 17.5 22.2 20 22.2C20.8 22.2 21.5 22.4 22 22.6V15L31 17.4V20.8L24 18.9"
          fill="#FFFBEB"
        />
      </g>

      {/* Floating Star-Notes & Stardust Gems */}
      <path
        d="M66 76V50C66 47.6 67.2 46.7 69.6 47.3L84 52.7C86.4 53.9 87.3 55.7 86.7 58.1C86.1 59.9 84.6 60.5 82.2 59.9L72.3 56.3V77C72.3 81.8 69.6 84.8 64.2 86C59.4 87.2 56.4 86 55.2 82.4C54 78.8 55.8 76.1 60.6 74.3C62.4 73.7 64.2 73.7 66 74.3V76Z"
        fill="#0EA5A4"
      />
      <path
        d="M286 62V36C286 33.6 287.2 33 289.6 34.2L301.3 40.5C303.7 41.7 304.3 43.5 303.1 45.9C301.9 47.7 300.4 48 298.6 46.8L292.3 43.2V63C292.3 67.8 289.9 70.8 285.1 72C280.3 73.2 277 72 275.2 68.4C274 64.8 275.8 62.1 280.6 60.3C282.4 59.7 284.2 59.7 286 60.3V62Z"
        fill="#FF7A00"
      />
      <path d="M108 32L111 39.5L118.5 42.5L111 45.5L108 53L105 45.5L97.5 42.5L105 39.5L108 32Z" fill="#FFB800" />
      <path d="M248 28L250.4 34L256.4 36.4L250.4 38.8L248 44.8L245.6 38.8L239.6 36.4L245.6 34L248 28Z" fill="#14B8A6" />
      <circle cx="92" cy="108" r="4" fill="#38BDF8" />
      <circle cx="264" cy="96" r="4.5" fill="#FBBF24" />

      {/* Centerpiece: 3D Sunset Amber-Gold Acoustic Guitar tilted at heroic stage angle */}
      <g transform="translate(180 124) rotate(-32) translate(-64 -84)">
        {/* Acoustic Figure-8 Guitar 3D Mahogany-Amber Side Depth Lip */}
        <path
          d="M64 68C45 68 33 78 35 94C36.4 104 42 110 41 117C39.6 126 26 134 25 151C23.8 173 40 189 64 189C88 189 104.2 173 103 151C102 134 88.4 126 87 117C86 110 91.6 104 93 94C95 78 83 68 64 68Z"
          fill="#C2410C"
          transform="translate(4 7)"
        />
        {/* Acoustic Figure-8 Guitar Top Soundboard */}
        <path
          d="M64 68C45 68 33 78 35 94C36.4 104 42 110 41 117C39.6 126 26 134 25 151C23.8 173 40 189 64 189C88 189 104.2 173 103 151C102 134 88.4 126 87 117C86 110 91.6 104 93 94C95 78 83 68 64 68Z"
          fill="url(#pickstar-guitar-face)"
          stroke="#FFFBEB"
          strokeWidth="2.6"
        />
        {/* Warm Specular Highlight & Pickguard */}
        <path d="M42 84C46 76 54 73 62 73" stroke="#FFFBEB" strokeWidth="3.2" strokeLinecap="round" strokeOpacity="0.82" />
        <path d="M73 118C81 120 86 128 84 138C82 145 76 148 72 145C75 136 75 127 73 118Z" fill="#9A3412" fillOpacity="0.65" />

        {/* Deep-Sea Indigo Soundhole & Sky-Cyan Resonance Halo */}
        <circle cx="64" cy="122" r="18.5" fill="#1E293B" stroke="#38BDF8" strokeWidth="2.8" />
        <circle cx="64" cy="122" r="14.2" fill="#0F172A" stroke="#FBBF24" strokeWidth="1.5" />

        {/* Sculpted Indigo & Gold Rosewood Bridge */}
        <rect x="46" y="156" width="36" height="8" rx="4" fill="#1E293B" stroke="#FDE68A" strokeWidth="1.5" />

        {/* Golden Tuning Pegs & Royal Crown Headstock */}
        <rect x="46" y="4" width="8" height="4.8" rx="2.4" fill="#FFB800" />
        <rect x="46" y="12" width="8" height="4.8" rx="2.4" fill="#FFB800" />
        <rect x="46" y="20" width="8" height="4.8" rx="2.4" fill="#FFB800" />
        <rect x="74" y="4" width="8" height="4.8" rx="2.4" fill="#FFB800" />
        <rect x="74" y="12" width="8" height="4.8" rx="2.4" fill="#FFB800" />
        <rect x="74" y="20" width="8" height="4.8" rx="2.4" fill="#FFB800" />
        <path
          d="M53 28L51 4C51 1.5 53.5 0.5 55.5 2L60 5.5L64 0L68 5.5L72.5 2C74.5 0.5 77 1.5 77 4L75 28H53Z"
          fill="#FF8A00"
          stroke="#FFFBEB"
          strokeWidth="1.6"
        />

        {/* Deep Indigo Fretboard & Golden Frets */}
        <rect x="55" y="27" width="18" height="74" rx="2.5" fill="#1E293B" stroke="#0F172A" strokeWidth="1.5" />
        <line x1="55.5" y1="30" x2="72.5" y2="30" stroke="#FFFBEB" strokeWidth="2.4" />
        <line x1="56" y1="42" x2="72" y2="42" stroke="#FBBF24" strokeWidth="1.4" strokeOpacity="0.8" />
        <line x1="56" y1="54" x2="72" y2="54" stroke="#FBBF24" strokeWidth="1.4" strokeOpacity="0.8" />
        <line x1="56" y1="66" x2="72" y2="66" stroke="#FBBF24" strokeWidth="1.4" strokeOpacity="0.8" />
        <line x1="56" y1="78" x2="72" y2="78" stroke="#FBBF24" strokeWidth="1.4" strokeOpacity="0.8" />
        <line x1="56" y1="90" x2="72" y2="90" stroke="#FBBF24" strokeWidth="1.4" strokeOpacity="0.8" />

        {/* Luminous Guitar Strings */}
        <line x1="58.5" y1="10" x2="57.5" y2="160" stroke="#FEF3C7" strokeWidth="1.3" strokeOpacity="0.92" />
        <line x1="62" y1="8" x2="61.8" y2="160" stroke="#FFFBEB" strokeWidth="1.5" />
        <line x1="66" y1="8" x2="66.2" y2="160" stroke="#FFFBEB" strokeWidth="1.5" />
        <line x1="69.5" y1="10" x2="70.5" y2="160" stroke="#FEF3C7" strokeWidth="1.3" strokeOpacity="0.92" />

        {/* Radiant 4-Pointed PickStar Burst over the Soundhole */}
        <path
          d="M64 107L67.6 118.4L79 122L67.6 125.6L64 137L60.4 125.6L49 122L60.4 118.4L64 107Z"
          fill="#FFFBEB"
        />
      </g>
    </svg>
  )
}

function DuoFeatureNoteIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false">
      <path
        d="M7.2 13.1V4.3C7.2 3.4 7.9 2.9 8.8 3.2L14.4 5.1C15.1 5.4 15.5 6 15.5 6.8C15.5 7.7 14.7 8.3 13.8 8L9.6 6.6V13.2C9.6 15 8.1 16.3 6.1 16.3C4.3 16.3 3 15.2 3 13.7C3 12.1 4.4 11 6.3 11C6.6 11 6.9 11.05 7.2 11.15V13.1Z"
        fill="#14B8A6"
      />
      <circle cx="5.6" cy="13.4" r="1.1" fill="#5EEAD4" />
    </svg>
  )
}

function DuoFeatureMapPinIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false">
      <path
        d="M9 1.6C5.5 1.6 2.8 4.2 2.8 7.6C2.8 11.6 7.4 15.5 8.4 16.3C8.75 16.58 9.25 16.58 9.6 16.3C10.6 15.5 15.2 11.6 15.2 7.6C15.2 4.2 12.5 1.6 9 1.6Z"
        fill="#1CB0F6"
      />
      <circle cx="9" cy="7.5" r="2.7" fill="#FFFFFF" />
      <circle cx="9" cy="7.5" r="1.15" fill="#1899D6" />
    </svg>
  )
}

function DuoFeatureStarCardIcon() {
  return (
    <svg width="18" height="18" viewBox="0 0 18 18" fill="none" aria-hidden="true" focusable="false">
      <rect x="2.5" y="3.2" width="13" height="12.6" rx="3.2" fill="#E5B400" />
      <rect x="2.5" y="1.8" width="13" height="12.4" rx="3.2" fill="#FFC800" />
      <path
        d="M9 4.1L10.25 6.65L13.05 7.05L11.02 9.02L11.5 11.8L9 10.48L6.5 11.8L6.98 9.02L4.95 7.05L7.75 6.65L9 4.1Z"
        fill="#FFFFFF"
      />
    </svg>
  )
}

function LoginHero() {
  const text = useAuthText()
  const { i18n } = useTranslation('auth')
  const english = Boolean((i18n.resolvedLanguage ?? i18n.language)?.startsWith('en'))
  const copy = (zh: string, en: string) => (english ? en : zh)
  const [legacy, setLegacy] = useState(false)
  const scene = legacy ? LOGIN_SCENE_LEGACY : LOGIN_SCENE
  return (
    <div className="login-hero">
      <div className="login-hero-stage">
        <div className="login-hero-bubble">
          <span>{copy('每天 10 分钟，把枯燥爬格子变成快乐闯关日常～', '10 minutes a day turns guitar drills into a fun daily quest!')}</span>
        </div>
        <div className="duo-login-vector-stage" aria-hidden="true">
          <DuoGuitarAdventureIllustration />
        </div>
        {/* Preserve scene & default protagonist fallback contract hooks in DOM */}
        <div className="login-hero-art duo-login-compat-art" aria-hidden="true">
          <span className="login-sr-only">{text('和胖哒一起，把练习变成日常～')}</span>
          <div className="login-scene-island">
            <picture>
              <source media="(max-width: 767px)" srcSet={scene.mobile} />
              <img
                className="login-art-scene"
                src={scene.desktop}
                alt=""
                data-image-fallback="scene"
                data-image-fallback-chain={legacy ? undefined : 'pending'}
                fetchPriority="high"
                decoding="async"
                width={2560}
                height={1440}
                onError={(event) => {
                  if (!legacy) setLegacy(true)
                  else handleLoginImageError(event)
                }}
              />
            </picture>
          </div>
          <img
            className="login-art-hero"
            src={LOGIN_ART.hero}
            alt=""
            data-image-fallback="character"
            onError={handleLoginImageError}
          />
        </div>
      </div>
      <div className="login-hero-top">
        <p className="login-hero-slogan">
          {text('音乐点亮成长')}
          <Star size={13} fill="currentColor" />
        </p>
      </div>
      <div className="login-hero-copy">
        <p className="login-hero-title">
          {text('每天，')}
          <br />
          <span className="login-hero-accent">{text('听见')}</span>
          <span className="login-hero-mark">{text('一点进步')}</span>
        </p>
        <p className="duo-login-hero-lead">
          {copy('像闯关一样轻松练琴，每天 10 分钟养成吉他陪练好习惯。', 'Practice like a game and build a 10-minute daily guitar habit.')}
        </p>
      </div>
      <ul className="duo-login-highlights" aria-label={copy('核心特色', 'Key features')}>
        <li className="duo-login-highlight-pill">
          <DuoFeatureNoteIcon />
          <span>{copy('真实吉他弦音与调音节拍', 'Real guitar tones, tuner & beat')}</span>
        </li>
        <li className="duo-login-highlight-pill">
          <DuoFeatureMapPinIcon />
          <span>{copy('闯关式每日 10 分钟路线', '10-minute daily quest path')}</span>
        </li>
        <li className="duo-login-highlight-pill">
          <DuoFeatureStarCardIcon />
          <span>{copy('200 张绘本精灵卡收集', '200 illustrated spirit cards')}</span>
        </li>
      </ul>
    </div>
  )
}

export const LOGIN_ROLES = [
  { role: '学员', account: 'test', character: LOGIN_CHARACTER_ASSETS_SAFE('pangda'), desc: '在音乐中遇见更好的自己', tint: 'pink' },
  { role: '教师', account: 'laoshi', character: LOGIN_CHARACTER_ASSETS_SAFE('momo'), desc: '用音乐点亮更多学员', tint: 'lavender' },
  { role: '管理员', account: 'admin', character: LOGIN_CHARACTER_ASSETS_SAFE('ameng'), desc: '让美妙的音乐传递更远', tint: 'mint' },
]

function LOGIN_CHARACTER_ASSETS_SAFE(key: keyof typeof LOGIN_CHARACTER_ART) {
  return LOGIN_CHARACTER_ART[key]
}

export function AuthGate({ onSuccess }: { onSuccess: (user: SessionUser) => void }) {
  const text = useAuthText()
  const [mode, setMode] = useState<'login' | 'register'>('login')
  const [username, setUsername] = useState('')
  const [password, setPassword] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [agreed, setAgreed] = useState(false)
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<AuthMessage>('')
  const [busy, setBusy] = useState(false)
  const [registrationSubmitted, setRegistrationSubmitted] = useState(false)
  const [registrationEnabled, setRegistrationEnabled] = useState(true)
  const [termsOpen, setTermsOpen] = useState(false)
  const [roleTip, setRoleTip] = useState('')
  const passwordInputRef = useRef<HTMLInputElement | null>(null)
  useEffect(() => {
    applyThemeForAccount(null)
    let active = true
    void fetchCapabilities().then((capabilities) => {
      if (active) setRegistrationEnabled((capabilities.selfRegistrationEnabled ?? capabilities.registrationEnabled) === true)
    }).catch(() => { if (active) setRegistrationEnabled(true) })
    return () => { active = false }
  }, [])
  const strength = passwordStrength(password)
  const enter = (user: SessionUser) => {
    setBusy(true)
    if (!user.roles.includes('learner')) { onSuccess(user); return }
    void migrateLegacyDataIfNeeded(user.username).finally(() => onSuccess(user))
  }
  const submitLogin = async (event: FormEvent) => {
    event.preventDefault()
    if (busy) return
    setBusy(true)
    try {
      enter(await loginOnServer(username.trim(), password))
    } catch (cause) {
      setBusy(false)
      setError(authErrorMessage(cause))
    }
  }
  const submitRegister = async (event: FormEvent) => {
    event.preventDefault()
    if (busy || !agreed || registrationEnabled !== true) return
    setBusy(true)
    try {
      const result = await registerOnServer(username.trim(), password, displayName.trim() || username.trim())
      if (isRegistrationPending(result)) {
        setBusy(false)
        setRegistrationSubmitted(true)
        setError('')
        return
      }
      enter(result)
    } catch (cause) {
      setBusy(false)
      setError(authErrorMessage(cause))
    }
  }
  return <main className="view-login login-page">
    {termsOpen && <AppDialog label="服务条款" onClose={() => setTermsOpen(false)} overlayClassName="auth-terms-overlay">
      <section className="auth-terms-card" onClick={(event) => event.stopPropagation()}>
        <h2>服务条款</h2>
        <p>请妥善保管账号，不要共享密码；请仅上传你有权使用的曲谱、照片和演奏视频。</p>
        <p>练习记录和上传内容用于学习、同步与老师反馈功能。AI 识谱和点评仅供学习参考，不能代替老师确认。</p>
        <p>未成年人请在监护人指导下使用。账号、内容或数据相关问题，请联系老师或管理员。</p>
        <button type="button" className="primary" onClick={() => { setAgreed(true); setTermsOpen(false) }}>同意并继续</button>
        <button type="button" className="quiet" onClick={() => setTermsOpen(false)}>关闭</button>
      </section>
    </AppDialog>}
    <header className="login-topbar">
      <div className="login-topbar-inner">
        <LoginBrand />
        <div className="login-language-entry"><LanguageControl /></div>
      </div>
    </header>
    <div className="login-shell">
      <LoginHero />
      <div className="login-panel">
        <section className="sd-login-card login-card">
          {/* Keep the product title available to screen readers and existing auth-flow tests. */}
          <h1 className="login-sr-only">{text('练吉他')}</h1>
          <div className="login-tabs" role="tablist" aria-label={text('登录或注册')}>
            <button type="button" role="tab" aria-selected={mode === 'login'} className={`login-tab${mode === 'login' ? ' active' : ''}`} onClick={() => { setMode('login'); setError('') }}>{text('登录')}</button>
            {registrationEnabled === true && <button type="button" role="tab" aria-selected={mode === 'register'} className={`login-tab${mode === 'register' ? ' active' : ''}`} onClick={() => { setMode('register'); setError('') }}>{text('注册')}</button>}
          </div>
          {mode === 'login' ? <>
            <form className={`sd-login-form${error ? ' has-error' : ''}`} onSubmit={submitLogin}>
              <label className="sd-login-field"><span>{text('用户名')}</span>
                <span className="login-input"><User size={18} /><input aria-label={text('用户名')} autoComplete="username" placeholder={text('请输入账号')} value={username} onChange={(event) => { setUsername(event.target.value); setError('') }} /></span>
              </label>
              <label className="sd-login-field"><span>{text('密码')}</span>
                <span className="login-input"><Lock size={18} /><input ref={passwordInputRef} aria-label={text('密码')} type={showPassword ? 'text' : 'password'} autoComplete="current-password" placeholder={text('请输入密码')} value={password} onChange={(event) => { setPassword(event.target.value); setError('') }} /><button type="button" className="login-pw-toggle" aria-label={text(showPassword ? '隐藏密码' : '显示密码')} onClick={() => setShowPassword((show) => !show)}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button></span>
              </label>
              <p className="login-forgot-hint">{text('忘记密码？请联系老师或管理员重置')}</p>
              {error && <p className="sd-login-error" role="alert">{renderAuthMessage(error)}</p>}
              <button type="submit" className="primary wide login-submit" disabled={busy}>{text(busy ? '登录中…' : '登录')}<ArrowRight size={18} aria-hidden="true" /></button>
              {registrationEnabled === true ? <p className="login-register-row"><span>{text('还没有账号？')}</span><button type="button" className="text-button login-inline-register" onClick={() => { setMode('register'); setError('') }}>{text('注册新账号')}</button></p> : <p className="login-forgot-hint" role="status">{registrationEnabled === false ? '当前暂未开放注册，请联系老师或管理员开通账号。' : '暂时无法确认注册状态，已有账号仍可登录。'}</p>}
            </form>
          </> : registrationSubmitted ? <section className="login-registration-pending" role="status" aria-live="polite">
            <div className="login-registration-pending-icon" aria-hidden="true"><Star size={24} fill="currentColor" /></div>
            <h2>{text('注册申请已提交')}</h2>
            <p>{text('账号 ')}<b>{username.trim()}</b>{text(' 已进入审核队列。管理员审核通过后，你就可以用这个账号登录练吉他。')}</p>
            <button type="button" className="primary wide login-submit" onClick={() => { setRegistrationSubmitted(false); setMode('login'); setPassword(''); setAgreed(false); setError('') }}>{text('返回登录')}</button>
          </section> : <>
            <form className={`sd-login-form${error ? ' has-error' : ''}`} onSubmit={submitRegister}>
              <label className="sd-login-field"><span>{text('用户名')}</span>
                <span className="login-input"><User size={18} /><input aria-label={text('注册用户名')} autoComplete="username" placeholder={text('给自己起一个账号名')} value={username} onChange={(event) => { setUsername(event.target.value); setError('') }} /></span>
              </label>
              <label className="sd-login-field"><span>{text('昵称')}</span>
                <span className="login-input"><Smile size={18} /><input aria-label={text('昵称')} placeholder={text('比如：小明')} value={displayName} maxLength={20} onChange={(event) => { setDisplayName(event.target.value); setError('') }} /></span>
              </label>
              <label className="sd-login-field"><span>{text('密码')}</span>
                <span className="login-input"><Lock size={18} /><input aria-label={text('注册密码')} type={showPassword ? 'text' : 'password'} autoComplete="new-password" placeholder={text('设置一个密码')} value={password} onChange={(event) => { setPassword(event.target.value); setError('') }} /><button type="button" className="login-pw-toggle" aria-label={text(showPassword ? '隐藏密码' : '显示密码')} onClick={() => setShowPassword((show) => !show)}>{showPassword ? <EyeOff size={18} /> : <Eye size={18} />}</button></span>
              </label>
              {password && <p className={`sd-login-strength strength-${strength}`} role="status">{text('密码强度：{{strength}}', { strength: text(PASSWORD_STRENGTH_LABEL[strength]) })}</p>}
              <div className="sd-login-terms"><label><input type="checkbox" aria-label={text('同意服务条款')} checked={agreed} onChange={(event) => setAgreed(event.target.checked)} /><span>{text('我已阅读并同意服务条款')}</span></label><button type="button" className="text-button" onClick={() => setTermsOpen(true)}>查看服务条款</button></div>
              {error && <p className="sd-login-error" role="alert">{renderAuthMessage(error)}</p>}
              <button type="submit" className="primary wide login-submit" disabled={busy || !agreed || registrationEnabled !== true}>{text(busy ? '提交中…' : '提交注册')}<ArrowRight size={18} aria-hidden="true" /></button>
              <p className="login-register-row"><button type="button" className="text-button login-inline-register" onClick={() => { setMode('login'); setError('') }}>{text('已有账号？去登录')}</button></p>
            </form>
          </>}
        </section>
        <section className="login-roles" aria-label={text('支持的身份')}>
          <div className="login-roles-head"><b>{text('试试看不同身份')}</b><small>{text('点一下卡片，直接填入演示账号')}</small></div>
          <div className="login-roles-grid">
            {LOGIN_ROLES.map((role) => <button type="button" key={role.role} className={`login-role tint-${role.tint}${username === role.account ? ' is-picked' : ''}`} aria-label={text('{{role}}演示账号：{{account}}；角色：{{character}}', { role: text(role.role), account: role.account, character: text(role.character.name) })} onClick={() => { setMode('login'); setUsername(role.account); setError(''); setRoleTip(role.account); if (!password) passwordInputRef.current?.focus() }}>
              <img src={role.character.asset} alt={text('{{character}}角色图', { character: text(role.character.name) })} data-image-fallback="character" onError={handleLoginImageError} />
              <span className="login-role-copy">
                <b>{text(role.role)}</b>
                <small className="login-role-character">{role.account}</small>
                <small className="login-role-desc">{text(role.desc)}</small>
              </span>
            </button>)}
          </div>
          {roleTip && <p className="login-role-tip">✨ {text('已填入演示账号')} <b>{roleTip}</b>，{text('请输入密码登录体验～')}</p>}
        </section>
        <footer className="login-foot">
          <span>{text('练吉他 · 音乐让成长更美好')}</span>
          <span className="login-foot-dot" aria-hidden="true">·</span>
          <a className="text-button sd-admin-entry" href="/admin/login">{text('管理登录')}</a>
        </footer>
      </div>
    </div>
  </main>
}

export function MigrationPrompt({ username, onClose }: { username: string; onClose: () => void }) {
  const text = useAuthText()
  const [state, setState] = useState<'ask' | 'busy' | 'done' | 'error'>('ask')
  const [summary, setSummary] = useState<MigrationSummary | null>(null)
  const run = async () => {
    setState('busy')
    try {
      const result = await migrateLocalDataToCloud(username)
      setSummary(result)
      setState(result.failed === 0 ? 'done' : 'error')
    } catch {
      setState('error')
    }
  }
  return <main className="view-migration login-page">
    <div className="login-shell login-shell-compact">
      <section className="sd-login-card login-card login-dialog" role="dialog" aria-label={text('本机数据同步')}>
        <div className="login-language-entry"><LanguageControl /></div>
        <div className="login-card-brand login-card-brand-visible"><LoginBrand /></div>
        <h1 className="login-dialog-title">{text('把本机练习数据同步到云端？')}</h1>
        {state === 'ask' && <>
          <p className="sd-login-sub">{text('这台设备上保存着你的曲谱和练习记录。同步到云端后，换设备也能接着练；本机的数据会原样保留。')}</p>
          <div className="sd-login-form">
            <button type="button" className="primary wide login-submit" onClick={() => void run()}>{text('同步到云端')}</button>
            <button type="button" className="text-button login-quiet" onClick={onClose}>{text('暂不，下次再问')}</button>
          </div>
        </>}
        {state === 'busy' && <p className="sd-login-sub" role="status">{text('正在同步，请稍等…')}</p>}
        {state === 'done' && <>
          <p className="sd-login-sub" role="status">{text('同步完成啦！曲谱 {{scores}} 首、练习记录 {{records}} 条都已安全上云。', { scores: summary?.scores ?? 0, records: (summary?.sessions ?? 0) + (summary?.checkIns ?? 0) })}</p>
          <div className="sd-login-form"><button type="button" className="primary wide login-submit" onClick={onClose}>{text('开始今天的练习')}</button></div>
        </>}
        {state === 'error' && <>
          <p className="sd-login-sub" role="alert">{text('有 {{failed}} 条记录没能同步成功。本机数据都在，可以重试。', { failed: summary?.failed ?? 0 })}</p>
          <div className="sd-login-form">
            <button type="button" className="primary wide login-submit" onClick={() => void run()}>{text('再试一次')}</button>
            <button type="button" className="text-button login-quiet" onClick={onClose}>{text('先进入应用')}</button>
          </div>
        </>}
      </section>
    </div>
  </main>
}
