import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { ThemeSettings } from '../components/theme/ThemeSettings'

import {
  applyThemeForAccount,
  contrastRatio,
  deriveCustomTokens,
  DEFAULT_THEME_ID,
  hexToRgb,
  loadThemePreference,
  resolveThemeTokens,
  saveThemePreference,
  THEME_PRESETS,
  themeStorageKey,
  validateThemeTokens,
} from './theme'

/* P3 主题系统(计划 §6):预设出厂即过 WCAG AA;自定义派生色同样必须可读;
   持久化按账号分键;应用走 documentElement inline 覆盖。 */
describe('主题系统(计划 §6)', () => {
  beforeEach(() => {
    window.localStorage.clear()
    applyThemeForAccount(null) // 清掉上一个用例留下的 inline 覆盖
  })

  it('提供 8 个高饱和预设主题,默认主题为多邻国绿', () => {
    expect(THEME_PRESETS).toHaveLength(8)
    expect(THEME_PRESETS[0].id).toBe(DEFAULT_THEME_ID)
  })

  it('提供四套识别主题与四套互补主题,并让画布/导航/语义色跟随', () => {
    expect(THEME_PRESETS.map(({ id, name }) => ({ id, name }))).toEqual([
      { id: 'grass', name: '多邻国绿' },
      { id: 'tangarine', name: '蜜柑橙' },
      { id: 'royale', name: '皇室蓝金' },
      { id: 'minions', name: '小黄人黄蓝' },
      { id: 'frozen', name: '冰雪冰晶' },
      { id: 'violet', name: '葡萄紫' },
      { id: 'coral', name: '珊瑚红' },
      { id: 'sakura', name: '樱花粉' },
    ])

    const grass = THEME_PRESETS.find((preset) => preset.id === 'grass')!
    const royale = THEME_PRESETS.find((preset) => preset.id === 'royale')!
    const minions = THEME_PRESETS.find((preset) => preset.id === 'minions')!
    const frozen = THEME_PRESETS.find((preset) => preset.id === 'frozen')!
    expect(grass.tokens.bg).toBe('#F7F7F7')
    expect(grass.tokens.navBg).toBe('#FFFFFF')
    expect(royale.tokens.secondary).not.toBe(grass.tokens.secondary)
    expect(minions.tokens.secondary).not.toBe(grass.tokens.secondary)
    expect(frozen.tokens.secondary).not.toBe(grass.tokens.secondary)
    expect(royale.tokens.reward).not.toBe(royale.tokens.primary)
    expect(minions.tokens.reward).not.toBe(minions.tokens.primary)
    expect(frozen.tokens.reward).not.toBe(frozen.tokens.primary)
    for (const { tokens } of [grass, royale, minions, frozen]) {
      expect(tokens.practice).toBe(tokens.secondary)
      expect(tokens.skill).toBe(tokens.primary)
      expect(tokens.info).toBe(tokens.primary)
      expect(tokens.danger).not.toBe(tokens.primary)
    }
  })

  it('每个预设都通过 WCAG AA 校验(正文/弱文字/按钮白字/主色边界)', () => {
    for (const preset of THEME_PRESETS) {
      expect(validateThemeTokens(preset.tokens), `预设「${preset.name}」应过 AA`).toEqual([])
    }
  })

  it('对比度计算符合 WCAG 定义(黑白 21:1,同色 1:1)', () => {
    expect(contrastRatio('#000000', '#FFFFFF')).toBeCloseTo(21, 1)
    expect(contrastRatio('#293044', '#293044')).toBeCloseTo(1, 5)
  })

  it('自定义主色自动派生浅色背景/边框/hover/可读文字色,且整套过 AA', () => {
    const tokens = deriveCustomTokens('#8ECAE6') // 偏浅的蓝:主色应被自动调深
    expect(validateThemeTokens(tokens)).toEqual([])
    expect(tokens.primary).not.toBe('#8ECAE6')
    expect(contrastRatio(tokens.onPrimary, tokens.primary)).toBeGreaterThanOrEqual(4.5)
    // 派生物确实是"浅色"背景(亮度高)
    expect(contrastRatio(tokens.bg, '#FFFFFF')).toBeLessThan(1.3)
  })

  it('自定义文字色太浅时拒绝通过校验(禁止浅色底浅色字)', () => {
    const tokens = deriveCustomTokens('#5B67D8', '#F5F5F5')
    expect(validateThemeTokens(tokens).length).toBeGreaterThan(0)
  })

  it('纯白色主色不会产生白底白字:派生主色被调深到白字可读', () => {
    const tokens = deriveCustomTokens('#FFFFFF')
    expect(contrastRatio('#FFFFFF', tokens.primary)).toBeGreaterThanOrEqual(4.5)
    expect(validateThemeTokens(tokens)).toEqual([])
  })

  it('主题偏好按账号分键持久化,互不影响;损坏数据回退无偏好', () => {
    saveThemePreference('ken', { kind: 'preset', id: 'grass' })
    saveThemePreference('test', { kind: 'custom', primary: '#2B6CB0' })
    expect(loadThemePreference('ken')).toEqual({ kind: 'preset', id: 'grass' })
    expect(loadThemePreference('test')).toEqual({ kind: 'custom', primary: '#2B6CB0' })
    expect(themeStorageKey('ken')).not.toBe(themeStorageKey('test'))

    window.localStorage.setItem(themeStorageKey('ken'), '{broken')
    expect(loadThemePreference('ken')).toBeNull()
  })

  it('未知 preset id 回退默认主题;hex 解析拒绝非法输入', () => {
    expect(resolveThemeTokens({ kind: 'preset', id: 'not-exist' })).toEqual(THEME_PRESETS[0].tokens)
    expect(hexToRgb('not-a-color')).toBeNull()
    expect(hexToRgb('#FFF')).toBeNull() // 只接受 6 位 hex,避免歧义
  })

  afterEach(() => cleanup())

  it('默认绿与 Ken 晴空蓝使用亮色控件和中性正文，旧白字控件仍通过 AA', () => {
    const defaults = resolveThemeTokens(null)
    const sky = resolveThemeTokens(null, 'ken')
    expect(defaults.accent).toBe('#58CC02')
    expect(sky.accent).toBe('#59C7F5')
    for (const tokens of [defaults, sky, deriveCustomTokens('#8ECAE6')]) {
      expect(tokens.text).toBe('#3C4149')
      expect(tokens.onAccent).toBe('#3C4149')
      expect(contrastRatio(tokens.onAccent, tokens.accent)).toBeGreaterThanOrEqual(4.5)
      expect(contrastRatio(tokens.onPrimary, tokens.primary)).toBeGreaterThanOrEqual(4.5)
      expect(validateThemeTokens(tokens)).toEqual([])
    }
    expect(hexToRgb(sky.primary)!.g).toBeGreaterThanOrEqual(100)
  })

  it.each(['#000000', '#FFFFFF', '#777777', '#0000FF', '#FF0000', '#00FF00'])('自定义 %s 的高亮控件保持中性文字可读', (color) => {
    const tokens = deriveCustomTokens(color)
    expect(tokens.text).toBe('#3C4149')
    expect(contrastRatio(tokens.onAccent, tokens.accent)).toBeGreaterThanOrEqual(4.5)
    expect(validateThemeTokens(tokens)).toEqual([])
  })

  it('高亮控件和次色文字也受对比度门禁保护', () => {
    const tokens = deriveCustomTokens('#59C7F5')
    expect(validateThemeTokens({ ...tokens, onAccent: tokens.accent })).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: '控件文字 / 高亮主色' }),
    ]))
    expect(validateThemeTokens({ ...tokens, secondary: tokens.secondarySoft })).toEqual(expect.arrayContaining([
      expect.objectContaining({ label: '次色文字 / 次色浅底' }),
    ]))
  })

  it('技能与信息不新增色相，真正错误仍使用独立可读危险红', () => {
    for (const { tokens } of THEME_PRESETS) {
      expect(tokens.skill).toBe(tokens.primary)
      expect(tokens.info).toBe(tokens.primary)
      expect(tokens.practice).toBe(tokens.secondary)
      expect(tokens.danger).not.toBe(tokens.primary)
      expect(contrastRatio(tokens.danger, tokens.surface)).toBeGreaterThanOrEqual(4.5)
    }
  })

  it('应用主题写满新旧变量，Ken/Test/退出切换会清理所有输出而不影响其它变量', () => {
    const root = document.documentElement
    root.style.setProperty('--unrelated-token', 'keep')
    saveThemePreference('ken', { kind: 'preset', id: 'frozen' })
    applyThemeForAccount('ken')
    const frozen = THEME_PRESETS.find((preset) => preset.id === 'frozen')!.tokens
    expect(root.style.getPropertyValue('--bg')).toBe(frozen.bg)
    expect(root.style.getPropertyValue('--primary')).toBe(frozen.primary)
    expect(root.style.getPropertyValue('--brand')).toBe(frozen.primary)
    expect(root.style.getPropertyValue('--sd-wood')).toBe(frozen.primary)
    expect(root.style.getPropertyValue('--ui-accent')).toBe(frozen.accent)
    expect(root.style.getPropertyValue('--ui-on-accent')).toBe(frozen.onAccent)
    expect(root.style.getPropertyValue('--ui-secondary')).toBe(frozen.secondary)
    expect(root.style.getPropertyValue('--ui-text')).toBe('#3C4149')
    const managedNames = Array.from({ length: root.style.length }, (_, index) => root.style.item(index))
      .filter((name) => name !== '--unrelated-token')
    expect(managedNames.filter((name) => name.startsWith('--ui-')).sort()).toEqual([
      '--ui-accent', '--ui-accent-border', '--ui-accent-soft', '--ui-accent-strong',
      '--ui-border', '--ui-canvas', '--ui-muted', '--ui-nav', '--ui-on-accent', '--ui-secondary',
      '--ui-secondary-soft', '--ui-surface', '--ui-text',
    ])
    for (const name of managedNames) expect(root.style.getPropertyValue(name), name).toMatch(/^#[\dA-F]{6}$/)

    window.localStorage.clear()
    applyThemeForAccount('KeN')
    expect(root.style.getPropertyValue('--ui-accent')).toBe('#59C7F5')
    expect(root.style.getPropertyValue('--ui-text')).toBe('#3C4149')
    applyThemeForAccount('test')
    expect(root.style.getPropertyValue('--ui-accent')).toBe('#58CC02')
    expect(root.style.getPropertyValue('--unrelated-token')).toBe('keep')

    saveThemePreference('test', { kind: 'custom', primary: '#FF9F1C' })
    applyThemeForAccount('test')
    expect(root.style.getPropertyValue('--ui-accent')).toBe('#FF9F1C')
    applyThemeForAccount(null)
    for (const name of managedNames) expect(root.style.getPropertyValue(name), name).toBe('')
    root.style.removeProperty('--unrelated-token')
  })

  it('设置的账号默认选中态、文案和运行时主题来自同一解析链路', () => {
    applyThemeForAccount('ken')
    const view = render(createElement(ThemeSettings, { username: 'ken' }))
    expect(screen.getAllByRole('radio').filter((element) => element.getAttribute('aria-checked') === 'true')).toHaveLength(0)
    expect(screen.getByText(/当前「天蓝（Ken 默认）」/)).toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '自定义主色 Hex 值' })).toHaveValue('#59C7F5')

    fireEvent.click(screen.getByRole('radio', { name: '冰雪冰晶' }))
    expect(document.documentElement.style.getPropertyValue('--ui-accent')).toBe(THEME_PRESETS.find((preset) => preset.id === 'frozen')!.tokens.accent)
    view.rerender(createElement(ThemeSettings, { username: 'test' }))
    expect(screen.getByRole('radio', { name: '多邻国绿' })).toHaveAttribute('aria-checked', 'true')
    expect(screen.getByRole('textbox', { name: '自定义主色 Hex 值' })).toHaveValue('#58CC02')
  })

  it('默认 CSS 与运行时预设完全一致，变量桥接没有循环或布局声明', () => {
    const style = document.createElement('style')
    style.textContent = readFileSync(`${process.cwd()}/src/styles/theme-library.css`, 'utf8')
    document.head.append(style)
    try {
      const rules = Array.from(style.sheet!.cssRules) as CSSStyleRule[]
      expect(rules).toHaveLength(1)
      expect(rules[0].selectorText).toBe(':root')
      const declarations = rules[0].style
      const names = Array.from(declarations)
      expect(names.every((name) => name.startsWith('--'))).toBe(true)
      const resolveVariable = (name: string, inline = false, path: string[] = []): string => {
        if (path.includes(name)) throw new Error(`循环主题变量: ${[...path, name].join(' → ')}`)
        const value = (inline ? document.documentElement.style.getPropertyValue(name) : '') || declarations.getPropertyValue(name)
        expect(value, `缺失主题变量 ${name}`).not.toBe('')
        return value.trim().replace(/var\((--[\w-]+)\)/g, (_, dependency: string) => resolveVariable(dependency, inline, [...path, name]))
      }
      for (const name of names) expect(resolveVariable(name), name).not.toContain('var(')
      saveThemePreference('test', { kind: 'preset', id: DEFAULT_THEME_ID })
      applyThemeForAccount('test')
      const root = document.documentElement
      for (let index = 0; index < root.style.length; index += 1) {
        const name = root.style.item(index)
        expect(resolveVariable(name), name).toBe(root.style.getPropertyValue(name))
      }
      for (const username of ['ken', 'test', null]) {
        applyThemeForAccount(username)
        for (const name of names) expect(resolveVariable(name, true), `${username}: ${name}`).not.toContain('var(')
      }
    } finally {
      style.remove()
    }
  })

  it('非法 Hex 和低对比度文字不会被设置页保存', () => {
    render(createElement(ThemeSettings, { username: 'test' }))
    fireEvent.click(screen.getByRole('button', { name: '预览按钮效果' }))
    const saveButton = screen.getByRole('button', { name: '保存自定义主题' })
    fireEvent.change(screen.getByRole('textbox', { name: '自定义主色 Hex 值' }), { target: { value: '#ABC' } })
    expect(saveButton).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('6 位 Hex')
    fireEvent.change(screen.getByRole('textbox', { name: '自定义主色 Hex 值' }), { target: { value: '#59C7F5' } })
    fireEvent.change(screen.getByLabelText('自定义文字色'), { target: { value: '#F5F5F5' } })
    expect(saveButton).toBeDisabled()
    expect(screen.getByRole('alert')).toHaveTextContent('对比度')
    fireEvent.click(saveButton)
    expect(loadThemePreference('test')).toBeNull()
  })

  it('自定义预览保持亮色与中性字，保存后输出和预览一致', () => {
    render(createElement(ThemeSettings, { username: 'test' }))
    fireEvent.change(screen.getByRole('textbox', { name: '自定义主色 Hex 值' }), { target: { value: '#59C7F5' } })
    fireEvent.click(screen.getByRole('button', { name: '预览按钮效果' }))
    const previewButton = screen.getByText('开始练习')
    expect(previewButton).toHaveStyle({ background: '#59C7F5', color: '#3C4149' })
    fireEvent.click(screen.getByRole('button', { name: '保存自定义主题' }))
    expect(loadThemePreference('test')).toEqual({ kind: 'custom', primary: '#59C7F5' })
    expect(document.documentElement.style.getPropertyValue('--ui-accent')).toBe('#59C7F5')
    expect(document.documentElement.style.getPropertyValue('--ui-on-accent')).toBe('#3C4149')
  })
})
