import { useMemo, useState, type CSSProperties } from 'react'
import { Check, ChevronUp, Info, Palette, Pipette } from 'lucide-react'

import {
  applyThemeForAccount,
  deriveCustomTokens,
  hexToRgb,
  loadThemePreference,
  loadSurfaceMode,
  resolveThemePreference,
  resolveThemeTokens,
  saveSurfaceMode,
  saveThemePreference,
  SURFACE_MODES,
  THEME_PRESETS,
  themePreferenceLabel,
  validateThemeTokens,
  type ThemePreference,
} from '../../lib/theme'

function formatFriendlyThemeLabel(raw: string): string {
  if (raw.includes('（Ken 默认）')) return '晴空天蓝 · 专属定制'
  return raw.replace(/（[^）]*默认）/, ' · 专属定制')
}

export function ThemeSettings({ username, inModal = false }: { username: string; inModal?: boolean }) {
  return <AccountThemeSettings key={username} username={username} inModal={inModal} />
}

function AccountThemeSettings({ username, inModal }: { username: string; inModal: boolean }) {
  const [preference, setPreference] = useState<ThemePreference | null>(() => loadThemePreference(username))
  const effective = resolveThemePreference(preference, username)
  const currentTokens = resolveThemeTokens(preference, username)
  const [notice, setNotice] = useState('')
  const [customPrimary, setCustomPrimary] = useState(() => effective.kind === 'custom' ? effective.primary : currentTokens.accent)
  const [customText, setCustomText] = useState(() => effective.kind === 'custom' ? effective.text ?? '' : '')
  const [customOpen, setCustomOpen] = useState(false)
  const [surfaceMode, setSurfaceMode] = useState(() => loadSurfaceMode(username))

  const currentId = effective.kind === 'preset' ? effective.id : 'custom'
  const isCustomActive = currentId === 'custom'
  const rawThemeLabel = themePreferenceLabel(preference, username)
  const displayThemeLabel = inModal ? formatFriendlyThemeLabel(rawThemeLabel) : rawThemeLabel
  const customTokens = useMemo(
    () => deriveCustomTokens(customPrimary, customText || undefined),
    [customPrimary, customText],
  )
  const customViolations = useMemo(() => validateThemeTokens(customTokens), [customTokens])
  const customPrimaryValid = hexToRgb(customPrimary) !== null
  const accentAdjusted = customPrimaryValid && customTokens.accent !== customPrimary.toUpperCase()

  const choosePreset = (id: string) => {
    const next: ThemePreference = { kind: 'preset', id }
    saveThemePreference(username, next)
    setPreference(next)
    setCustomPrimary(resolveThemeTokens(next).accent)
    setCustomText('')
    applyThemeForAccount(username)
    setNotice(`已换成「${themePreferenceLabel(next)}」主题。`)
  }

  const saveCustom = () => {
    if (!customPrimaryValid || customViolations.length > 0) {
      setNotice('这组颜色还不能保存，请检查主色格式和文字对比度。')
      return
    }
    const next: ThemePreference = { kind: 'custom', primary: customPrimary, ...(customText ? { text: customText } : {}) }
    saveThemePreference(username, next)
    setPreference(next)
    applyThemeForAccount(username)
    setNotice('自定义主题已保存，全站都换上新颜色啦。')
  }

  const chooseSurface = (mode: typeof surfaceMode) => {
    saveSurfaceMode(username, mode)
    setSurfaceMode(mode)
    applyThemeForAccount(username)
  }

  return (
    <section className="sd-panel sd-settings-panel set-card set-card-theme" aria-labelledby="sd-set-theme">
      <div className="set-card-head">
        <span className="set-card-icon set-icon-theme" aria-hidden="true"><Palette size={20} /></span>
        <div className="set-card-titles">
          <h2 id="sd-set-theme">主题颜色</h2>
          <p>选择你喜欢的颜色，让练吉他更有你的风格</p>
          <p className="set-card-note"><Info size={13} aria-hidden="true" />仅对当前账户生效 · 当前「{displayThemeLabel}」</p>
        </div>
        <ChevronUp size={18} aria-hidden="true" className="set-card-fold" />
      </div>

      <div className="theme-preset-grid set-swatch-row" role="radiogroup" aria-label="预设主题">
        {THEME_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            role="radio"
            aria-checked={currentId === preset.id}
            aria-label={preset.name}
            className={`theme-preset set-swatch${currentId === preset.id ? ' is-selected' : ''}`}
            style={{ '--swatch': preset.tokens.accent } as CSSProperties}
            onClick={() => choosePreset(preset.id)}
          >
            <span className="theme-preset-dots set-swatch-disc" aria-hidden="true">
              <i style={{ background: preset.tokens.accent }} />
              {currentId === preset.id && <Check size={16} strokeWidth={3} aria-hidden="true" />}
            </span>
            <span className="theme-preset-name">{preset.name}</span>
          </button>
        ))}
      </div>

      <div className="v4-surface-section">
        <p className="v4-surface-heading">画布风格</p>
        <div className="v4-surface-row" role="group" aria-label="画布风格">
          {SURFACE_MODES.map((mode) => (
            <button
              key={mode.id}
              type="button"
              aria-pressed={surfaceMode === mode.id}
              className={`v4-surface-pill${surfaceMode === mode.id ? ' is-selected' : ''}`}
              onClick={() => chooseSurface(mode.id)}
            >
              <span className="v4-surface-preview" data-surface-preview={mode.id} aria-hidden="true" />
              <span className="v4-surface-text">
                <span>{mode.name}</span>
                <small>{mode.desc}</small>
              </span>
              {surfaceMode === mode.id && (
                <span className="v4-surface-check" aria-hidden="true">
                  <Check size={13} strokeWidth={3} />
                </span>
              )}
            </button>
          ))}
        </div>
      </div>

      <div className="theme-custom set-theme-custom">
        <div className={`set-theme-custom-bar${isCustomActive ? ' is-selected' : ''}`}>
          <span className="set-theme-eyedropper">
            <Pipette size={17} aria-hidden="true" />
            <input
              type="color"
              aria-label="自定义主色"
              value={customPrimaryValid ? customPrimary : currentTokens.accent}
              onChange={(event) => setCustomPrimary(event.target.value)}
            />
          </span>
          <span className="set-theme-custom-label">
            自定义颜色
            {isCustomActive && (
              <span className="v4-custom-active-badge" aria-hidden="true">
                <Check size={12} strokeWidth={3} />
              </span>
            )}
          </span>
          <input
            className="set-theme-hex"
            aria-label="自定义主色 Hex 值"
            aria-invalid={!customPrimaryValid}
            value={customPrimary.toUpperCase()}
            maxLength={7}
            spellCheck={false}
            autoComplete="off"
            onChange={(event) => {
              const raw = event.target.value.trim()
              setCustomPrimary(raw.startsWith('#') ? raw : `#${raw}`)
            }}
          />
          <button
            type="button"
            className="set-theme-preview-toggle"
            aria-expanded={customOpen}
            onClick={() => setCustomOpen((open) => !open)}
          >
            {customOpen ? '收起预览' : '预览按钮效果'}
          </button>
        </div>

        {customOpen && (
          <div className="theme-custom-panel set-theme-custom-panel">
            <label className="onboarding-field">
              <span>文字颜色（可不选，默认使用中性深灰）</span>
              <span className="theme-custom-row">
                <input
                  type="color"
                  aria-label="自定义文字色"
                  value={customText || resolveThemeTokens(null).text}
                  onChange={(event) => setCustomText(event.target.value)}
                />
                {customText && (
                  <button type="button" className="text-button" onClick={() => setCustomText('')}>改回自动</button>
                )}
              </span>
            </label>

            <div
              className="theme-custom-preview"
              style={{ background: customTokens.bg, borderColor: customTokens.border, color: customTokens.text }}
            >
              <b>预览：练吉他，每天听见一点进步</b>
              <small style={{ color: customTokens.textMuted }}>这是弱化文字的样子</small>
              <span
                className="theme-custom-preview-btn"
                style={{ background: customTokens.accent, color: customTokens.onAccent, borderColor: customTokens.accentBorder }}
              >开始练习</span>
            </div>

            {accentAdjusted && (
              <p className="sd-settings-status" role="status">已把控件底色提亮为 {customTokens.accent}，搭配中性深灰文字更易读。</p>
            )}
            {!customPrimaryValid ? (
              <p className="sd-settings-status theme-custom-violation" role="alert">请输入完整的 6 位 Hex 主色，例如 #FF9F1C。</p>
            ) : customViolations.length > 0 ? (
              <p className="sd-settings-status theme-custom-violation" role="alert">
                还不能保存：{customViolations.map((item) => `${item.label}对比度 ${item.actual.toFixed(1)}（需要 ≥${item.required}）`).join('；')}。
              </p>
            ) : (
              <p className="sd-settings-status">对比度检查通过。高亮控件使用中性深灰文字，旧版白字控件使用同色系深色。</p>
            )}
            <div>
              <button
                type="button"
                className="sd-btn sd-btn-primary"
                disabled={!customPrimaryValid || customViolations.length > 0}
                onClick={saveCustom}
              >
                <Check size={15} />保存自定义主题
              </button>
            </div>
          </div>
        )}
      </div>
      {notice && <p className="notice" role="status">{notice}</p>}
    </section>
  )
}

export default ThemeSettings
