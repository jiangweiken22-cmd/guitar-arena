import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

import { SKILL_CARDS } from './domain/skillChart'

const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, 'utf8')

describe('教师端、六分支与 Pad 响应式契约', () => {
  it('教师端在 Pad 与桌面切换导航和内容列布局', () => {
    const css = read('src/components/teacher/teacherRedesign.css')

    expect(css).toMatch(/@media \(max-width: 1023px\)[\s\S]*?\.page\.teacher-page \.teacher-area-tabs \{ background:/)
    expect(css).toMatch(/@media \(min-width: 641px\) and \(max-width: 1023px\)[\s\S]*?\.page\.teacher-page \.tch-main \{ padding-inline: 24px;/)
    expect(css).toMatch(/@media \(min-width: 1024px\)[\s\S]*?\.page\.teacher-page \.teacher-area-tabs \{[\s\S]*?position: sticky;[\s\S]*?height: 100vh;/)
    expect(css).toMatch(/@media \(min-width: 1024px\) and \(max-width: 1279px\)[\s\S]*?\.page\.teacher-page \.tch-todo-board \{[\s\S]*?grid-template-columns: minmax\(0, 1fr\);/)
    expect(css).toMatch(/@media \(min-width: 1024px\) and \(max-width: 1279px\)[\s\S]*?\.page\.teacher-page \.tch-assign-grid \{ grid-template-columns: minmax\(0, 1fr\);/)
    expect(css).toMatch(/padding: 0 0 calc\(92px \+ env\(safe-area-inset-bottom, 0px\)\)/)
  })

  it('教师平板把待办与评级收为主列加单侧栏，并使用可收缩轨道', () => {
    const css = read('src/components/teacher/teacherRedesign.css')
    const tablet = css.slice(css.lastIndexOf('@media (min-width: 641px) and (max-width: 1023px)'))

    expect(tablet).toMatch(/\.page\.teacher-page \.tch-todo-board,[\s\S]*?\.page\.teacher-page \.tch-rating-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/)
    expect(tablet).toMatch(/\.page\.teacher-page \.tch-todo-side,[\s\S]*?\.page\.teacher-page \.tch-rating-side\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/)
    expect(tablet).toMatch(/\.page\.teacher-page \.teacher-rate-head\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(0,\s*1fr\)\s+auto;/)
    expect(tablet).toMatch(/\.page\.teacher-page \.tch-todo-board > \*,[\s\S]*?\.page\.teacher-page \.teacher-rate-row\s*\{[^}]*min-inline-size:\s*0;/)
  })

  it('教师 Pad 单面板任务和视频工作区占满一条轨道，不再保留第二列', () => {
    const css = read('src/components/teacher/teacherRedesign.css')
    const tablet = css.slice(css.lastIndexOf('@media (min-width: 768px) and (max-width: 1023px)'))

    expect(tablet).toMatch(/\.page\.teacher-page \.tch-assign-grid,\s*\.page\.teacher-page \.tch-video-workbench,\s*\.page\.teacher-page \.tch-editor-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/)
    expect(tablet).toMatch(/\.page\.teacher-page \.tch-assign-grid > \*,\s*\.page\.teacher-page \.tch-video-workbench > \*,\s*\.page\.teacher-page \.tch-editor-grid > \*\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/)
  })

  it('教师顶栏保留自然换行和可收缩搜索，语言控件不再绝对定位或横滚隐藏', () => {
    const css = read('src/components/teacher/teacherRedesign.css')
    const header = css.match(/\.page\.teacher-page \.tch-main > \.teacher-topbar\s*\{([^}]+)\}/)?.[1] ?? ''
    const language = css.match(/\.page\.teacher-page \.teacher-topbar \.tch-language-entry\s*\{([^}]+)\}/)?.[1] ?? ''
    const search = css.match(/\.page\.teacher-page \.tch-topbar-search\s*\{([^}]+)\}/)?.[1] ?? ''

    expect(header).toMatch(/flex-wrap:\s*wrap;/)
    expect(header).toMatch(/height:\s*auto;/)
    expect(header).toMatch(/overflow:\s*visible;/)
    expect(language).toMatch(/position:\s*static;/)
    expect(language).toMatch(/max-width:\s*100%;/)
    expect(search).toMatch(/flex:\s*1\s+1\s+\d+px;/)
    expect(search).toMatch(/min-width:\s*0;/)
    expect(css).not.toMatch(/\.teacher-topbar\s*\{[^}]*flex-wrap:\s*nowrap;/)
    expect(css).not.toMatch(/\.tch-topbar-search input\s*\{[^}]*display:\s*none;/)
    expect(css).not.toMatch(/\.language-control button\s*\{[^}]*min-width:\s*38px;/)
    expect(css).toMatch(/\.tch-theme-queen \.tch-main:has\(> \.tch-hero\) \.teacher-topbar\s*\{[^}]*position:\s*relative;/)
  })

  it('教师统计条按可读宽度换行并给键盘焦点留出空间', () => {
    const css = read('src/components/teacher/teacherRedesign.css')
    const stats = css.match(/\.page\.teacher-page \.tch-todos > \.tch-todo-stats\s*\{([^}]+)\}/)?.[1] ?? ''

    expect(stats).toMatch(/display:\s*grid;/)
    expect(stats).toMatch(/grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(/)
    expect(stats).toMatch(/overflow:\s*visible;/)
    expect(stats).toMatch(/padding:\s*6px;/)
    const label = css.match(/\.page\.teacher-page \.tch-stat-body small\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(label).toMatch(/white-space:\s*normal;/)
  })

  it('375px keeps the first actionable todo ahead of summary cards and uses a compact todo hero', () => {
    const css = read('src/components/teacher/teacherRedesign.css')
    const phone = css.slice(css.indexOf('@media (max-width: 420px)'))

    expect(phone).toMatch(/\.page\.teacher-page \.tch-todos > \.tch-todo-board\s*\{\s*order:\s*-2;/)
    expect(phone).toMatch(/\.page\.teacher-page \.tch-todos > \.tch-todo-stats\s*\{\s*order:\s*-1;/)
    expect(phone).toMatch(/\.page\.teacher-page \.tch-hero-todos\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)\s+96px;[\s\S]*?min-height:\s*0;/)
    expect(phone).toMatch(/\.page\.teacher-page \.tch-hero-todos \.tch-hero-art\s*\{[\s\S]*?width:\s*96px;[\s\S]*?height:\s*96px;/)
  })

  it('教师减少动态效果同时关闭分段页签的过渡和按压位移', () => {
    const css = read('src/components/teacher/teacherRedesign.css')
    const reducedMotion = css.slice(css.lastIndexOf('@media (prefers-reduced-motion: reduce)'), css.indexOf('/* ── T8'))

    for (const tab of ['tch-todo-tabs', 'tch-assign-tabs', 'tch-assign-status-tabs', 'tch-video-tabs', 'tch-assign-mode']) {
      expect(reducedMotion).toMatch(new RegExp(`\\.${tab} button[^}]*\\{[^}]*transition:\\s*none;`))
      expect(reducedMotion).toMatch(new RegExp(`\\.${tab} button[^}]*:active:not\\(:disabled\\)[^}]*\\{[^}]*transform:\\s*none;`))
    }
  })

  it('六条技能分支仍是同一份 62 节点图谱', () => {
    expect(SKILL_CARDS).toHaveLength(6)
    expect(SKILL_CARDS.map((card) => card.id)).toEqual([
      'branch-talent', 'branch-single', 'branch-finger', 'branch-chord', 'branch-pluck', 'branch-strum-slap',
    ])
    expect(SKILL_CARDS.flatMap((card) => card.nodes)).toHaveLength(62)
  })

  it('技能首页为 Pad 保留双栏，宽屏技能树为三列摘要', () => {
    const css = read('src/views/skills.css')

    expect(css).toMatch(/@media \(min-width: 768px\) and \(max-width: 1023px\) and \(min-height: 501px\)[\s\S]*?\.view-skills \.sk-current-hero \{[\s\S]*?grid-template-columns:/)
    expect(css).toMatch(/@media \(min-width: 1024px\)[\s\S]*?\.view-skill-tree \.sk-overview-grid \{[\s\S]*?grid-template-columns: repeat\(3, minmax\(0, 1fr\)\);/)
  })

  it('Pad 六分支使用真实竖向连线并限制画布，避免大图强制横滚', () => {
    const css = read('src/views/skills.css')

    expect(css).toMatch(/@media \(max-width: 1279px\)[\s\S]*?\.skill-chart-canvas > \.sk-mobile-connections \{ display: block; \}/)
    expect(css).toMatch(/@media \(min-width: 768px\) and \(max-width: 1279px\)[\s\S]*?width: min\(100%, 600px\);[\s\S]*?aspect-ratio: var\(--sk-pad-ratio\) !important;/)
    expect(css).not.toContain('min-width: 960px')
  })
})
