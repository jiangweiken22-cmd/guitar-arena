import { readFileSync } from 'node:fs'
import { parse, type Root } from 'postcss'
import { describe, expect, it } from 'vitest'
import { THEME_PRESETS } from './lib/theme'

const stylesheet = (path: string) => parse(readFileSync(`${process.cwd()}/${path}`, 'utf8'))
const rewards = stylesheet('src/styles/rewards-layout.css')
const teacher = stylesheet('src/components/teacher/teacherRedesign.css')
const stardew = stylesheet('src/styles/stardew.css')

function declarations(css: Root, selector: string, media?: string) {
  const values: Record<string, string> = {}
  css.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return
    if (media ? rule.parent.type !== 'atrule' || rule.parent.params !== media : rule.parent.type !== 'root') return
    rule.walkDecls((declaration) => { values[declaration.prop] = declaration.value })
  })
  return values
}

const rootTokens = {
  ...declarations(stylesheet('src/styles/duo-theme.css'), ':root'),
  ...declarations(stylesheet('src/styles/theme-library.css'), ':root'),
  ...declarations(teacher, '.page.teacher-page'),
}
const themes = [
  { id: 'css-default', values: rootTokens },
  ...THEME_PRESETS.map(({ id, tokens }) => ({
    id,
    values: {
      ...rootTokens,
      '--ui-text': tokens.text,
      '--ui-surface': tokens.surface,
      '--ui-canvas': tokens.bg,
      '--ui-accent-soft': tokens.accentSoft,
      '--ui-accent-strong': tokens.accentStrong,
      '--ui-accent-border': tokens.accentBorder,
      '--surface-soft': tokens.surfaceSoft,
    },
  })),
]

function resolveColor(value: string, tokens: Record<string, string>, depth = 0): string {
  if (depth > 12) throw new Error(`Unresolved color: ${value}`)
  const reference = /^var\((--[\w-]+)(?:,\s*(.+))?\)$/.exec(value)
  return reference ? resolveColor(tokens[reference[1]] ?? reference[2] ?? '', tokens, depth + 1) : value
}

function contrast(a: string, b: string) {
  const luminance = (hex: string) => {
    expect(hex).toMatch(/^#[\da-f]{6}$/i)
    const rgb = hex.slice(1).match(/../g)!.map((channel) => {
      const value = parseInt(channel, 16) / 255
      return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4
    })
    return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2]
  }
  const pair = [luminance(a), luminance(b)].sort((x, y) => y - x)
  return (pair[0] + .05) / (pair[1] + .05)
}

const stageSelector = '.app-shell main.view-growth.page .avatar-stage-panel .gw-stage-scene'
const summarySelector = '.app-shell main.view-growth.page .sd-power-details summary'
const tierSelector = '.page.teacher-page .teacher-rate-buttons .tier-btn'
const previewSelector = '.teacher-rating-preview-overlay .rating-preview'

function tierStyles(tier: string, state: string) {
  return {
    ...declarations(stardew, '.tier-btn'),
    ...declarations(stardew, `.tier-btn.tier-${tier}`),
    ...declarations(teacher, tierSelector),
    ...declarations(teacher, `${tierSelector}.tier-${tier}`),
    ...declarations(teacher, `${tierSelector}${state}`),
  }
}

describe('成长与教师已确认缺陷的视觉合同（CSS 与颜色数学，不代替浏览器布局）', () => {
  it.each([375, 768, 1280, 1920])('%ipx 的舞台始终由 10:7 宽高比决定高度', (width) => {
    const values = {
      ...declarations(rewards, stageSelector),
      ...(width >= 768 ? declarations(rewards, stageSelector, '(min-width: 768px)') : {}),
    }
    expect(values).toMatchObject({ height: 'auto', 'min-height': '0', 'max-height': 'none', 'aspect-ratio': '10 / 7', 'align-self': 'center' })
    expect(declarations(rewards, '.app-shell main.view-growth.page .avatar-stage-panel')['grid-template-columns']).toBe('minmax(0, 1fr)')
    expect(declarations(rewards, '.app-shell main.view-growth.page .avatar-stage-panel', '(min-width: 768px)')['grid-template-columns']).toBe('minmax(0, 1fr) minmax(0, 1.05fr)')
  })

  it('summary 使用不透明主题焦点环，与各预设浅底至少有 3:1 对比', () => {
    const values = {
      ...declarations(stardew, '.sd-power-details summary:focus-visible'),
      ...declarations(rewards, `${summarySelector}:focus-visible`),
    }
    expect(values.outline).toBe('3px solid var(--ui-accent-strong)')
    expect(values['outline-offset']).toBe('3px')
    for (const theme of themes) {
      const ring = resolveColor(values.outline.replace('3px solid ', ''), theme.values)
      for (const surface of ['--ui-surface', '--ui-canvas', '--ui-accent-soft']) {
        expect(contrast(ring, resolveColor(`var(${surface})`, theme.values)), `${theme.id} / ${surface}`).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('summary 的直属方向图标在展开时转向下方，默认不增加过渡动画', () => {
    expect(declarations(rewards, summarySelector)).toMatchObject({ 'min-height': '44px', gap: '8px' })
    expect(declarations(rewards, `${summarySelector} > svg`)).toMatchObject({ flex: 'none', width: '16px', height: '16px', transform: 'rotate(0deg)', transition: 'none' })
    expect(declarations(rewards, '.app-shell main.view-growth.page .sd-power-details[open] > summary > svg').transform).toBe('rotate(90deg)')
  })

  it.each(['D', 'C', 'B', 'A', 'S'])('可用 %s 级在普通、悬停、选中状态均不靠透明度区分且文字达到 4.5:1', (tier) => {
    for (const state of ['', ':hover', '.selected', "[aria-pressed='true']"]) {
      const values = tierStyles(tier, state)
      expect(values.opacity, `${tier}${state}`).toBe('1')
      expect(values.color, `${tier}${state}`).toBe('var(--tch-ink)')
      expect(values.background, `${tier}${state}`).toMatch(/^var\(--tch-/)
      for (const theme of themes) {
        const foreground = resolveColor(values.color, theme.values)
        const background = resolveColor(values.background, theme.values)
        expect(contrast(foreground, background), `${theme.id} ${tier}${state}`).toBeGreaterThanOrEqual(4.5)
      }
    }
  })

  it('评级选中状态以可见中性描边表示，aria-pressed 与现有 selected 类一致', () => {
    const selected = declarations(teacher, `${tierSelector}.selected`)
    expect(selected['box-shadow']).toContain('inset 0 0 0 2px var(--tch-ink)')
    expect(declarations(teacher, `${tierSelector}[aria-pressed='true']`)).toEqual(selected)
    for (const tier of ['D', 'C', 'B', 'A', 'S']) {
      for (const theme of themes) {
        expect(contrast(resolveColor('var(--tch-ink)', theme.values), resolveColor(tierStyles(tier, '').background, theme.values))).toBeGreaterThanOrEqual(3)
      }
    }
  })

  it('手机纵排身份区重置 200px flex basis，桌面仍保留原有弹性', () => {
    expect(declarations(teacher, '.page.teacher-page .tch-detail-id').flex).toBe('1 1 200px')
    expect(declarations(teacher, '.page.teacher-page .tch-detail-id', '(max-width: 720px)').flex).toBe('initial')
  })

  it('评级预览 portal 不依赖 teacher-page 祖先，短屏有独立限高滚动与遮罩', () => {
    expect(declarations(teacher, '.app-dialog-overlay.teacher-rating-preview-overlay').background).toBe('var(--duo-scrim)')
    expect(declarations(teacher, previewSelector)).toMatchObject({
      'box-sizing': 'border-box', width: '100%', 'max-width': '560px', 'min-width': '0', 'min-height': '0',
      'max-height': 'calc(100dvh - 40px - env(safe-area-inset-top, 0px) - env(safe-area-inset-bottom, 0px))',
      'overflow-y': 'auto', margin: '0', background: 'var(--ui-surface)', color: 'var(--ui-text)',
      'overflow-wrap': 'anywhere',
    })
    expect(declarations(teacher, `${previewSelector} .td-actions`)).toMatchObject({ display: 'flex', 'flex-wrap': 'wrap' })
    expect(declarations(teacher, `${previewSelector} .td-actions button`)).toMatchObject({ 'min-width': '44px', 'min-height': '44px', 'max-width': '100%', 'white-space': 'normal' })
    expect(declarations(teacher, `${previewSelector} button:focus-visible`).outline).toBe('3px solid var(--ui-accent-strong)')
  })
})
