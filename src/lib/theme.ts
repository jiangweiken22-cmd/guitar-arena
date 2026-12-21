export type ThemeTokens = {
  bg: string
  surface: string
  surfaceSoft: string
  text: string
  textMuted: string
  border: string
  primary: string
  primarySoft: string
  primaryHover: string
  onPrimary: string
  accent: string
  accentStrong: string
  accentSoft: string
  accentBorder: string
  navBg: string
  onAccent: string
  secondary: string
  secondarySoft: string
  practice: string
  reward: string
  skill: string
  info: string
  danger: string
}

export type ThemePreference =
  | { kind: 'preset'; id: string }
  | { kind: 'custom'; primary: string; text?: string }

export type SurfaceMode = 'snow' | 'warm' | 'tinted' | 'dark'

export const SURFACE_MODES: { id: SurfaceMode; name: string; desc: string }[] = [
  { id: 'snow', name: '纯白雪地', desc: '多邻国清爽纯白' },
  { id: 'warm', name: '暖纸护眼', desc: '柔和米白阅读底' },
  { id: 'tinted', name: '微光染色', desc: '轻透主题氛围底' },
  { id: 'dark', name: '暗夜护眼', desc: '深蓝灰夜间模式' },
]

const NEUTRAL = {
  bg: '#F7F8FA',
  surface: '#FFFFFF',
  surfaceSoft: '#F0F1F3',
  text: '#3C4149',
  textMuted: '#666B73',
  border: '#DFE2E6',
} as const

const SEMANTIC = {
  secondary: '#247C42',
  secondarySoft: '#EDF5EE',
  practice: '#247C42',
  reward: '#A05E00',
  danger: '#C73C46',
} as const

/* ── 颜色工具:hex ↔ rgb、混合、调深、WCAG 相对亮度与对比度 ── */

export function hexToRgb(hex: string): { r: number; g: number; b: number } | null {
  const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim())
  if (!match) return null
  const value = Number.parseInt(match[1], 16)
  return { r: (value >> 16) & 0xff, g: (value >> 8) & 0xff, b: value & 0xff }
}

export function rgbToHex(r: number, g: number, b: number): string {
  const part = (v: number) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')
  return `#${part(r)}${part(g)}${part(b)}`.toUpperCase()
}

/** 按 ratio 把 color 混向 target(ratio=1 → 完全是 color)。 */
export function mixHex(color: string, target: string, ratio: number): string {
  const a = hexToRgb(color)
  const b = hexToRgb(target)
  if (!a || !b) return color
  const t = Math.min(1, Math.max(0, ratio))
  return rgbToHex(a.r * t + b.r * (1 - t), a.g * t + b.g * (1 - t), a.b * t + b.b * (1 - t))
}

/** 调深:ratio=0.1 表示向黑色靠 10%。 */
export function darkenHex(color: string, ratio: number): string {
  return mixHex(color, '#000000', 1 - ratio > 1 ? 0 : 1 - ratio)
}

function luminance(hex: string): number {
  const rgb = hexToRgb(hex)
  if (!rgb) return 0
  const channel = (v: number) => {
    const c = v / 255
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
  }
  return 0.2126 * channel(rgb.r) + 0.7152 * channel(rgb.g) + 0.0722 * channel(rgb.b)
}

/** WCAG 对比度(1–21)。 */
export function contrastRatio(a: string, b: string): number {
  const la = luminance(a)
  const lb = luminance(b)
  const [hi, lo] = la >= lb ? [la, lb] : [lb, la]
  return (hi + 0.05) / (lo + 0.05)
}

/** 逐步调深直到对背景达到目标对比度(至多 40 步,足够任意浅色收敛)。 */
function darkenUntilReadable(color: string, background: string, target: number): string {
  let current = color
  for (let step = 0; step < 40 && contrastRatio(current, background) < target; step += 1) {
    current = darkenHex(current, 0.06)
  }
  return current
}

/* ── AA 校验:正文 4.5,主色按钮白字 4.5,非文字主色边界 3.0 ── */

export type ContrastCheck = { label: string; foreground: string; background: string; required: number; actual: number }

export function themeContrastChecks(tokens: ThemeTokens): ContrastCheck[] {
  const check = (label: string, foreground: string, background: string, required: number): ContrastCheck =>
    ({ label, foreground, background, required, actual: contrastRatio(foreground, background) })
  return [
    check('正文文字 / 页面背景', tokens.text, tokens.bg, 4.5),
    check('正文文字 / 卡片背景', tokens.text, tokens.surface, 4.5),
    check('弱化文字 / 页面背景', tokens.textMuted, tokens.bg, 4.5),
    check('按钮白字 / 主色', tokens.onPrimary, tokens.primary, 4.5),
    check('主色文字 / 主色浅底', tokens.primary, tokens.primarySoft, 4.5),
    check('主色 / 卡片背景(图标与边框)', tokens.primary, tokens.surface, 3),
    check('正文文字 / 凹陷背景', tokens.text, tokens.surfaceSoft, 4.5),
    check('弱化文字 / 卡片背景', tokens.textMuted, tokens.surface, 4.5),
    check('控件文字 / 高亮主色', tokens.onAccent, tokens.accent, 4.5),
    check('强调文字 / 强调浅底', tokens.accentStrong, tokens.accentSoft, 4.5),
    check('控件边界 / 卡片背景', tokens.accentBorder, tokens.surface, 3),
    check('导航文字 / 导航底色', tokens.text, tokens.navBg, 4.5),
    check('弱化文字 / 导航底色', tokens.textMuted, tokens.navBg, 4.5),
    check('次色文字 / 次色浅底', tokens.secondary, tokens.secondarySoft, 4.5),
    check('危险文字 / 卡片背景', tokens.danger, tokens.surface, 4.5),
  ]
}

/** 返回不达标项(空数组 = 通过 WCAG AA)。 */
export function validateThemeTokens(tokens: ThemeTokens): ContrastCheck[] {
  return themeContrastChecks(tokens).filter((item) => item.actual < item.required)
}

export type ThemePreset = { id: string; name: string; tokens: ThemeTokens }

type PresetOptions = { canvas?: string; navBg?: string; secondary?: string; secondarySoft?: string; reward?: string }

function presetTokens(accent: string, primary = darkenUntilReadable(accent, "#FFFFFF", 5.2), options: PresetOptions = {}): ThemeTokens {
  /* 让强调色保持"亮"的一面给按钮与色块；文字/图标才用压暗档。 */
  let readableAccent = accent
  for (let step = 0; step < 40 && contrastRatio(NEUTRAL.text, readableAccent) < 4.5; step += 1) {
    readableAccent = mixHex(readableAccent, "#FFFFFF", 0.94)
  }
  /* 控件文字在亮色上取墨色、在深色上取白色，取对比度更高的一侧，永远 AA。 */
  const inkContrast = contrastRatio(NEUTRAL.text, readableAccent)
  const whiteContrast = contrastRatio("#FFFFFF", readableAccent)
  const onAccent = inkContrast >= whiteContrast ? NEUTRAL.text : "#FFFFFF"
  const accentSoft = mixHex(readableAccent, "#FFFFFF", 0.10)
  return {
    ...NEUTRAL,
    /* 页面底色带一层极淡的强调色，换主题时整站"氛围"跟着变。 */
    bg: options.canvas ?? mixHex(readableAccent, NEUTRAL.bg, 0.06),
    surfaceSoft: mixHex(readableAccent, NEUTRAL.surfaceSoft, 0.08),
    secondary: options.secondary ?? SEMANTIC.secondary,
    secondarySoft: options.secondarySoft ?? SEMANTIC.secondarySoft,
    primary,
    primarySoft: accentSoft,
    primaryHover: darkenHex(primary, 0.1),
    onPrimary: "#FFFFFF",
    accent: readableAccent,
    accentStrong: primary,
    accentSoft,
    accentBorder: primary,
    navBg: options.navBg ?? mixHex(readableAccent, "#FFFFFF", 0.05),
    onAccent,
    /* 分区语义色跟随账号主题：奖励/技能/信息不再固定成棕与绿。 */
    practice: options.secondary ?? SEMANTIC.practice,
    reward: options.reward ?? primary,
    skill: primary,
    info: primary,
    danger: SEMANTIC.danger,
  }
}

export const THEME_PRESETS: ThemePreset[] = [
  /* 互补暖橙：高饱和亮色作为控件底色，墨色字在亮色上可读。 */
  /* 多邻国绿：羽绿强调色配中性画布与纯白导航栏。 */
  { id: "grass", name: "多邻国绿", tokens: presetTokens("#58CC02", undefined, { canvas: "#F7F7F7", navBg: "#FFFFFF", reward: "#A05E00" }) },
  { id: "tangarine", name: "蜜柑橙", tokens: presetTokens("#FF9F1C", "#A05E00") },
  /* 皇室蓝金：宝蓝主色、皇家蓝分区色与金色奖励。 */
  { id: "royale", name: "皇室蓝金", tokens: presetTokens("#4B8DFF", undefined, { canvas: "#F1F5FF", navBg: "#FFFFFF", secondary: "#224A86", secondarySoft: "#EAF1FF", reward: "#9A6500" }) },
  /* 小黄人黄蓝：明亮黄强调色配清晰蓝色语义色。 */
  { id: "minions", name: "小黄人黄蓝", tokens: presetTokens("#FFD43B", undefined, { canvas: "#FFFBEA", navBg: "#FFFFFF", secondary: "#1E5A9C", secondarySoft: "#EAF4FF", reward: "#9A6500" }) },
  /* 冰雪冰晶：冰晶青蓝强调色配冷调画布与深海蓝语义色。 */
  { id: "frozen", name: "冰雪冰晶", tokens: presetTokens("#77D7F4", undefined, { canvas: "#F0FBFF", navBg: "#FFFFFF", secondary: "#176B83", secondarySoft: "#EAF8FC", reward: "#9A6500" }) },
  { id: "violet", name: "葡萄紫", tokens: presetTokens("#CE82FF") },
  { id: "coral", name: "珊瑚红", tokens: presetTokens("#FF6B6B") },
  { id: "sakura", name: "樱花粉", tokens: presetTokens("#FF86D0") },
]

export const DEFAULT_THEME_ID = 'grass'

type AccountDefaultTheme = { preference: ThemePreference; label: string }

export const ACCOUNT_DEFAULT_THEMES: Record<string, AccountDefaultTheme> = {
  ken: { preference: { kind: 'custom', primary: '#59C7F5' }, label: '天蓝（Ken 默认）' },
}

export function themePresetById(id: string): ThemePreset | undefined {
  return THEME_PRESETS.find((preset) => preset.id === id)
}

export function resolveThemePreference(preference: ThemePreference | null | undefined, username?: string | null): ThemePreference {
  const effective = preference ?? ACCOUNT_DEFAULT_THEMES[username?.toLowerCase() ?? '']?.preference
  if (effective?.kind === 'custom') return effective
  return { kind: 'preset', id: effective && themePresetById(effective.id) ? effective.id : DEFAULT_THEME_ID }
}

export function themePreferenceLabel(preference: ThemePreference | null | undefined, username?: string | null): string {
  const accountDefault = !preference ? ACCOUNT_DEFAULT_THEMES[username?.toLowerCase() ?? ''] : undefined
  if (accountDefault) return accountDefault.label
  const effective = resolveThemePreference(preference, username)
  return effective.kind === 'custom' ? '我的自定义色' : themePresetById(effective.id)!.name
}

export function deriveCustomTokens(primary: string, text?: string): ThemeTokens {
  const rgb = hexToRgb(primary)
  const base = rgb ? rgbToHex(rgb.r, rgb.g, rgb.b) : THEME_PRESETS[0].tokens.accent
  const tokens = presetTokens(base)
  const textRgb = text ? hexToRgb(text) : null
  if (textRgb) {
    tokens.text = rgbToHex(textRgb.r, textRgb.g, textRgb.b)
    tokens.textMuted = darkenUntilReadable(mixHex(tokens.text, tokens.bg, 0.45), tokens.bg, 4.5)
  }
  return tokens
}

export function resolveThemeTokens(preference: ThemePreference | null | undefined, username?: string | null): ThemeTokens {
  const effective = resolveThemePreference(preference, username)
  if (effective.kind === 'custom') return deriveCustomTokens(effective.primary, effective.text)
  return themePresetById(effective.id)!.tokens
}

/* ── 按账号持久化(localStorage 分键;损坏数据按无偏好处理) ── */

const THEME_KEY_PREFIX = 'tingxian-theme:'
const SURFACE_MODE_KEY_PREFIX = 'tingxian-surface-mode:'

export function themeStorageKey(username: string): string {
  return `${THEME_KEY_PREFIX}${username || 'guest'}`
}

export function loadThemePreference(username: string): ThemePreference | null {
  try {
    const raw = globalThis.localStorage?.getItem(themeStorageKey(username))
    if (!raw) return null
    const parsed = JSON.parse(raw) as ThemePreference
    if (parsed?.kind === 'preset' && typeof parsed.id === 'string') return parsed
    if (parsed?.kind === 'custom' && typeof parsed.primary === 'string' && hexToRgb(parsed.primary)) {
      return { kind: 'custom', primary: parsed.primary, ...(typeof parsed.text === 'string' && hexToRgb(parsed.text) ? { text: parsed.text } : {}) }
    }
    return null
  } catch {
    return null
  }
}

export function saveThemePreference(username: string, preference: ThemePreference): void {
  try {
    globalThis.localStorage?.setItem(themeStorageKey(username), JSON.stringify(preference))
  } catch { /* 存储不可用时主题只在本次会话生效,由调用方诚实提示 */ }
}

function surfaceModeStorageKey(username?: string | null): string {
  return `${SURFACE_MODE_KEY_PREFIX}${username || 'guest'}`
}

export function loadSurfaceMode(username?: string | null): SurfaceMode {
  try {
    const mode = globalThis.localStorage?.getItem(surfaceModeStorageKey(username))
    return SURFACE_MODES.some((item) => item.id === mode) ? mode as SurfaceMode : 'snow'
  } catch {
    return 'snow'
  }
}

export function saveSurfaceMode(username: string | null | undefined, mode: SurfaceMode): void {
  if (!SURFACE_MODES.some((item) => item.id === mode)) return
  try {
    globalThis.localStorage?.setItem(surfaceModeStorageKey(username), mode)
  } catch { /* 存储不可用时只保留本次 DOM 状态 */ }
}

const TOKEN_VARS: Record<keyof ThemeTokens, string[]> = {
  bg: ['--bg', '--ui-canvas'],
  surface: ['--surface', '--ui-surface'],
  surfaceSoft: ['--surface-soft'],
  text: ['--text', '--ui-text'],
  textMuted: ['--text-muted', '--ui-muted'],
  border: ['--border', '--ui-border'],
  primary: ['--primary'],
  primarySoft: ['--primary-soft'],
  primaryHover: ['--primary-hover'],
  onPrimary: ['--on-primary'],
  accent: ['--ui-accent', '--accent'],
  accentStrong: ['--ui-accent-strong'],
  accentSoft: ['--ui-accent-soft', '--accent-soft'],
  accentBorder: ['--ui-accent-border'],
  navBg: ['--ui-nav'],
  onAccent: ['--ui-on-accent'],
  secondary: ['--ui-secondary'],
  secondarySoft: ['--ui-secondary-soft'],
  practice: ['--practice'],
  reward: ['--reward'],
  skill: ['--skill'],
  info: ['--info'],
  danger: ['--danger'],
}

function themeVariables(tokens: ThemeTokens): Record<string, string> {
  return {
    ...Object.fromEntries(Object.entries(TOKEN_VARS).flatMap(([key, names]) =>
      names.map((name) => [name, tokens[key as keyof ThemeTokens]]))),
    '--paper': tokens.bg,
    '--paper-raised': tokens.surface,
    '--paper-sunk': tokens.surfaceSoft,
    '--line': tokens.border,
    '--line-strong': tokens.border,
    '--ink': tokens.text,
    '--ink-strong': tokens.text,
    '--ink-soft': tokens.textMuted,
    '--ink-faint': tokens.textMuted,
    '--brand': tokens.primary,
    '--brand-deep': tokens.primaryHover,
    '--pine': tokens.text,
    '--pine-deep': darkenHex(tokens.text, 0.1),
    '--pine-ink': tokens.surface,
    '--clay': tokens.primary,
    '--clay-ink': tokens.primary,
    '--clay-soft': tokens.accentSoft,
    '--amber': tokens.reward,
    '--amber-deep': tokens.reward,
    '--amber-soft': '#FFF3E4',
    '--moss': tokens.secondary,
    '--moss-soft': tokens.secondarySoft,
    '--sd-wood': tokens.primary,
    '--sd-wood-dark': tokens.primaryHover,
    '--sd-wood-light': tokens.accent,
    '--sd-parchment': tokens.surface,
    '--sd-parchment-deep': tokens.surfaceSoft,
    '--sd-line-warm': tokens.border,
    '--sd-ink': tokens.text,
    '--sd-ink-strong': tokens.text,
    '--sd-night': tokens.text,
    '--sd-sky': tokens.accentSoft,
    '--sd-sky-blue': tokens.accent,
    '--sd-sky-blue-deep': tokens.primary,
    '--sd-skill-purple': tokens.primary,
    '--sd-gold': tokens.reward,
    '--sd-berry': tokens.danger,
    '--sd-section-practice': tokens.practice,
    '--sd-section-reward': tokens.reward,
    '--sd-section-skill': tokens.skill,
    '--sd-section-system': tokens.info,
    '--section-practice': tokens.practice,
    '--section-reward': tokens.reward,
    '--section-skill': tokens.skill,
    '--section-system': tokens.info,
    '--section-accent': tokens.primary,
    '--sd-section-accent': tokens.primary,
  }
}

export function applyThemeForAccount(username: string | null | undefined): void {
  if (typeof document === 'undefined') return
  const root = document.documentElement
  for (const name of Object.keys(themeVariables(resolveThemeTokens(null)))) root.style.removeProperty(name)
  const preference = username ? loadThemePreference(username) : null
  if (username) {
    for (const [name, value] of Object.entries(themeVariables(resolveThemeTokens(preference, username)))) {
      root.style.setProperty(name, value)
    }
  }
  root.dataset.surfaceMode = username ? loadSurfaceMode(username) : 'snow'
  root.dataset.accountTheme = username?.toLowerCase() === 'ken' ? 'ken-crystal' : 'default'
}
