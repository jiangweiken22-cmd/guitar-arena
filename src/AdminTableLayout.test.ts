import { readFileSync } from 'node:fs'
import { parse, type Root } from 'postcss'
import { describe, expect, it } from 'vitest'

const adminCssText = readFileSync(`${process.cwd()}/src/components/admin/admin.css`, 'utf8')
const adminCss = parse(adminCssText)

function declarations(css: Root, selector: string, media: string) {
  const values: Record<string, string> = {}
  css.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return
    if (rule.parent.type !== 'atrule' || rule.parent.params !== media) return
    rule.walkDecls((declaration) => { values[declaration.prop] = declaration.value })
  })
  return values
}

describe('后台表格响应式布局契约（CSS 规则，不代替浏览器像素验证）', () => {
  it('768px 所在的平板断点复用带字段标签的卡片，操作不再被横向裁切', () => {
    const media = '(max-width: 1023px)'

    expect(declarations(adminCss, '.admin-v2 .admin-table-wrap', media)).toMatchObject({ 'overflow-x': 'visible' })
    expect(declarations(adminCss, '.admin-v2 .admin-table', media)).toMatchObject({ 'min-width': '0' })
    expect(declarations(adminCss, '.admin-v2 .admin-table thead', media)).toMatchObject({ display: 'none' })
    expect(declarations(adminCss, '.admin-v2 .admin-table td', media)).toMatchObject({ display: 'grid', 'overflow-wrap': 'anywhere' })
    expect(declarations(adminCss, '.admin-v2 .admin-table td::before', media)).toMatchObject({ content: 'attr(data-label)' })
    expect(declarations(adminCss, '.admin-v2 .admin-table td.admin-actions', media)).toMatchObject({ 'white-space': 'normal' })
  })

  it('1280px 所在的窄桌面断点使用合理账号列宽并允许操作换行', () => {
    const media = '(min-width: 1024px) and (max-width: 1359px)'
    const selector = (suffix: string) => `.admin-v2 .admin-users-page .admin-table ${suffix}`.trim()

    expect(declarations(adminCss, selector(''), media)).toMatchObject({ 'min-width': '0', 'table-layout': 'fixed' })
    expect(declarations(adminCss, selector('th'), media)).toMatchObject({ 'padding-inline': '8px' })
    expect(declarations(adminCss, selector('th:first-child'), media)).toMatchObject({ width: '6%' })
    expect(declarations(adminCss, selector('th:nth-child(2)'), media)).toMatchObject({ width: '17%' })
    expect(declarations(adminCss, selector('th:nth-child(7)'), media)).toMatchObject({ width: '18%' })
    expect(declarations(adminCss, selector('th:last-child'), media)).toMatchObject({ width: '20%' })
    expect(declarations(adminCss, selector('td.admin-actions'), media)).toMatchObject({ 'white-space': 'normal' })
  })
})
