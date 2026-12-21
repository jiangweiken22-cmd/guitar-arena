import { readFileSync } from 'node:fs'
import { parse } from 'postcss'
import { expect, it } from 'vitest'
import { contrastRatio, mixHex, THEME_PRESETS } from '../lib/theme'

const loginCss = () => parse(readFileSync(`${process.cwd()}/src/views/login.css`, 'utf8'))
const uiControl = /\.(?:login-input|sd-login-field|login-tab|login-pw-toggle|login-forgot-hint|login-submit|login-outline|sd-admin-entry|login-quiet|sd-login-error|sd-login-strength|sd-login-terms|login-registration-pending(?:-icon)?|language-control)(?![\w-])/
const colorProperty = /^(?:color|background(?:-color|-image)?|border(?:-color|-(?:top|right|bottom|left)(?:-color)?)?|outline(?:-color)?|box-shadow)$/

it('keeps legacy token aliases and real authentication control states free of literal UI colors', () => {
  const violations: string[] = []
  let inspected = 0
  loginCss().walkDecls((declaration) => {
    const rule = declaration.parent
    if (rule?.type !== 'rule') return
    const alias = /^--(?:lx|w7)-/.test(declaration.prop)
    if (!alias && !(uiControl.test(rule.selector) && colorProperty.test(declaration.prop))) return
    if (/^url\(/.test(declaration.value)) return
    inspected += 1
    if (/#(?:[\da-f]{3,8})\b|\b(?:rgba?|hsla?|oklch)\(/i.test(declaration.value)) {
      violations.push(`${rule.selector}: ${declaration.prop}: ${declaration.value}`)
    }
  })

  expect(inspected).toBeGreaterThan(100)
  expect(violations).toEqual([])
})

it('assigns early field, action and feedback colors to the matching semantic roles', () => {
  const css = loginCss()
  const firstValue = (selector: string, property: string) => {
    let value: string | undefined
    css.walkRules((rule) => {
      if (value !== undefined || !rule.selectors.includes(selector)) return
      const declaration = rule.nodes.find((node) => node.type === 'decl' && node.prop === property)
      if (declaration?.type === 'decl') value = declaration.value
    })
    return value
  }
  for (const [selector, property, value] of [
    ['.login-input', 'color', 'var(--ui-muted)'],
    ['.login-input:focus-within', 'background', 'var(--ui-accent-soft)'],
    ['.view-login .text-button.login-outline', 'border', '1.5px solid var(--ui-border)'],
    ['.view-login .sd-admin-entry:hover', 'color', 'var(--ui-accent-strong)'],
    ['.view-login .sd-login-error', 'color', 'var(--danger)'],
    ['.view-login .sd-login-strength.strength-弱', 'color', 'var(--danger)'],
    ['.view-login .sd-login-strength.strength-中', 'color', 'var(--reward)'],
    ['.view-login .sd-login-strength.strength-强', 'color', 'var(--ui-secondary)'],
    [".login-language-entry .language-control button[aria-pressed='true']", 'background', 'var(--ui-accent-soft)'],
    [".login-language-entry .language-control button[aria-pressed='true']", 'color', 'var(--ui-accent-strong)'],
  ]) expect(firstValue(selector, property), `${selector}: ${property}`).toBe(value)
})

it('keeps identity-button focus on the theme border without classifying avatar artwork as UI', () => {
  const outlines: string[] = []
  loginCss().walkRules((rule) => {
    if (!rule.selectors.some((selector) => /\.login-role:focus-visible$/.test(selector))) return
    rule.walkDecls('outline', (declaration) => { outlines.push(declaration.value) })
  })
  expect(outlines).toEqual(['3px solid var(--ui-accent-border)', '3px solid var(--w7-focus)'])
})

it('keeps error text at AA contrast on the actual login error tint in every preset', () => {
  const css = loginCss()
  const globalCss = parse(readFileSync(`${process.cwd()}/src/styles/duo-theme.css`, 'utf8'))
  const globals = new Map<string, string>()
  globalCss.walkDecls((declaration) => {
    if (declaration.prop.startsWith('--')) globals.set(declaration.prop, declaration.value)
  })
  css.walkDecls((declaration) => {
    if (declaration.prop.startsWith('--')) globals.set(declaration.prop, declaration.value)
  })
  const errorTints: string[] = []
  css.walkDecls((declaration) => {
    if (declaration.prop === '--w7-berry-tint'
      || declaration.prop === 'background' && declaration.parent.type === 'rule'
        && declaration.parent.selectors.some((selector) => /^\.view-(?:login|migration) \.sd-login-(?:error|strength\.strength-弱)$/.test(selector))) {
      errorTints.push(declaration.value)
    }
  })
  expect(errorTints.length).toBeGreaterThanOrEqual(5)
  for (const { id, tokens } of THEME_PRESETS) {
    const resolve = (value: string): string => {
      const variable = value.match(/^var\((--[\w-]+)\)$/)?.[1]
      if (variable) {
        const semantic: Record<string, string> = { '--danger': tokens.danger, '--ui-surface': tokens.surface }
        const next = semantic[variable] ?? globals.get(variable)
        expect(next, variable).toBeDefined()
        return resolve(next!)
      }
      const mix = value.match(/^color-mix\(in srgb, (.+) ([\d.]+)%, (.+)\)$/)
      if (mix) return mixHex(resolve(mix[1]), resolve(mix[3]), Number(mix[2]) / 100)
      expect(value).toMatch(/^#[\da-f]{6}$/i)
      return value
    }
    for (const tint of errorTints) {
      expect(contrastRatio(tokens.danger, resolve(tint)), `${id}: ${tint}`).toBeGreaterThanOrEqual(4.5)
    }
  }
})

it('bridges login UI colors to semantic theme tokens without coffee fallbacks', () => {
  const css = readFileSync(`${process.cwd()}/src/views/login.css`, 'utf8')
  const aliasBlock = css.match(/\.view-login,\n\.view-migration \{\n  \/\* ── 本层私有别名[\s\S]*?\n\}/)?.[0] ?? ''

  expect(aliasBlock).toContain('--w7-face: var(--ui-accent);')
  expect(aliasBlock).toContain('--w7-lip-color: var(--ui-accent-strong);')
  expect(aliasBlock).toContain('--w7-polar: var(--ui-accent-soft);')
  expect(aliasBlock).toContain('--w7-edge: var(--ui-border);')
  expect(aliasBlock).toContain('--w7-edge-ctl: var(--ui-border);')
  expect(aliasBlock).toContain('--w7-edge-field: var(--ui-border);')
  expect(aliasBlock).toContain('--w7-accent-text: var(--ui-accent-strong);')
  expect(aliasBlock).toContain('--w7-on-solid: var(--ui-on-accent);')
  expect(aliasBlock).toContain('--w7-berry: var(--danger);')
  expect(aliasBlock).toContain('--w7-leaf: var(--ui-secondary);')
  expect(aliasBlock).toContain('--w7-amber-ink: var(--reward);')
  expect(aliasBlock).not.toMatch(/#(?:D14300|A33400|FEFBF5|F8F3EB|3E3427|5C5448|797268|B83B00|969086|847F76|895D00)/i)
  expect(css).not.toMatch(/#(?:FEFBF5|E5E5E5)/i)
})
