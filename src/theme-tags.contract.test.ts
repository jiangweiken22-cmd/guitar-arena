import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, 'utf8')

describe('theme tag contract', () => {
  it('uses account theme tokens for learner tags while preserving semantic states', () => {
    const css = read('src/styles/secondary-layout.css')
    const themeBlock = css.match(/\/\* --------------------------------------------------------------------------\n   §主题标签[\s\S]*$/)?.[0] ?? ''

    expect(themeBlock).toContain('--ui-tag-bg: var(--ui-accent-soft)')
    expect(themeBlock).toContain('--ui-tag-text: var(--ui-accent-strong)')
    expect(themeBlock).toContain('background: var(--ui-tag-bg)')
    expect(themeBlock).toContain('background: var(--ui-tag-success-bg)')
    expect(themeBlock).toContain('background: var(--ui-tag-reward-bg)')
    expect(themeBlock).toContain('background: var(--ui-tag-danger-bg)')
    expect(themeBlock).toContain('background: var(--ui-tag-muted-bg)')
    expect(themeBlock).toContain('background: var(--ui-accent)')
    expect(themeBlock).toContain('color: var(--ui-on-accent)')
    expect(themeBlock).toContain('.shp-buy')
    expect(themeBlock).toContain('.practice-start')
    expect(themeBlock).toContain('.pbw-btn-visual')
    expect(themeBlock).toContain(':not(.view-skills)')
  })

  it('does not target the protected Skills page', () => {
    const css = read('src/styles/secondary-layout.css')
    const themeBlock = css.match(/\/\* --------------------------------------------------------------------------\n   §主题标签[\s\S]*$/)?.[0] ?? ''
    expect(themeBlock.replaceAll(':not(.view-skills)', '')).not.toContain('.view-skills')
    expect(themeBlock).toContain(':not(.view-skills)')
  })
})
