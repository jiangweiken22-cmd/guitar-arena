import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('教师端各设备沿用浅蓝白页面底色，不用全页暖黄色', () => {
  const css = readFileSync(`${process.cwd()}/src/components/teacher/teacherRedesign.css`, 'utf8')
  const page = css.match(/\.page\.teacher-page\s*\{([^}]+)\}/)?.[1] ?? ''
  const topbar = css.match(/\.page\.teacher-page \.teacher-topbar\s*\{([^}]+)\}/)?.[1] ?? ''
  expect(page).toMatch(/background:\s*var\(--paper, #f7f8fc\);/)
  expect(topbar).toMatch(/background:\s*rgba\(255, 255, 255, 0\.92\);/)
})

it('桌面教师问候在风景背景上使用浅色衬底，避免上部笔画视觉丢失', () => {
  const css = readFileSync(`${process.cwd()}/src/components/teacher/teacherRedesign.css`, 'utf8')
  const desktop = css.slice(css.indexOf('@media (min-width: 1024px)'))
  const heading = desktop.match(/\.page\.teacher-page \.tch-topbar-heading\s*\{([^}]+)\}/)?.[1] ?? ''

  expect(heading).toMatch(/display:\s*flex;/)
  expect(heading).toMatch(/background-color:\s*rgba\(255,\s*255,\s*255,\s*0\.88\);/)
})

it('现役故事章节与每日知识卡保留独立容器主题，退役漫画不进入前端入口', () => {
  const story = readFileSync(`${process.cwd()}/src/components/StoryChapters.css`, 'utf8')
  const knowledge = readFileSync(`${process.cwd()}/src/components/daily-card/daily-knowledge-card.css`, 'utf8')
  const app = readFileSync(`${process.cwd()}/src/App.tsx`, 'utf8')
  expect(story).toMatch(/\.p13-pop\s*\{[\s\S]*?background:\s*[\s\S]*?var\(--p13-surface\)/)
  expect(story).toMatch(/\.p13-pop__title\s*\{[\s\S]*?color:\s*var\(--p13-text\)/)
  expect(knowledge).toMatch(/\.daily-knowledge-card\s*\{[\s\S]*?background:/)
  expect(knowledge).toMatch(/\.daily-knowledge-card-art\s*\{[\s\S]*?aspect-ratio:\s*9\s*\/\s*16;/)
  expect(app).toContain("import { DailyKnowledgeCardHistory } from './components/daily-card/DailyKnowledgeCardHistory'")
  expect(app).not.toMatch(/components\/comic|ComicReader|ComicPage|comic\.css/)
  expect(app).not.toMatch(/components\/poster|PosterBundleWorkspace|PosterPage/)
})

it('管理表格状态徽章保留完整短语，不逐字竖排', () => {
  const css = readFileSync(`${process.cwd()}/src/components/admin/admin.css`, 'utf8')
  const badge = css.match(/\.admin-v2 \.admin-badge\s*\{([^}]+)\}/)?.[1] ?? ''
  expect(badge).toMatch(/white-space:\s*nowrap;/)
})

it('独立人物素材使用主题相框，并保留语义按钮颜色', () => {
  const css = readFileSync(`${process.cwd()}/src/styles/secondary-layout.css`, 'utf8')
  expect(css).toMatch(/\.app-shell main\.page \.txchars-card-media,[\s\S]*?border:\s*2px solid var\(--ui-accent-border\);[\s\S]*?background:[\s\S]*?var\(--ui-accent-soft\);/)
  expect(css).toMatch(/\.app-shell main\.page \.txchars-btn-primary,[\s\S]*?background:\s*var\(--ui-accent\);[\s\S]*?color:\s*var\(--ui-on-accent\);/)
  expect(css).toMatch(/\.view-onboarding\.onboarding-page \.onboarding-avatar-row img,[\s\S]*?object-fit:\s*contain;/)
  expect(css).toMatch(/\.app-shell main\.view-settings \.set-profile-avatar img,[\s\S]*?object-fit:\s*contain;/)
  expect(css).toMatch(/\.app-shell main\.friends-page \.friend-avatar,[\s\S]*?border:\s*2px solid var\(--ui-accent-border\);/)
  expect(css).toMatch(/main\.view-home \.home-squad-char,[\s\S]*?background-image:\s*var\(--person-frame-scene\);[\s\S]*?background-color:\s*var\(--ui-accent-soft\);/)
  expect(css).toMatch(/main\.pbw \.pbw-character-chip,[\s\S]*?background-image:\s*var\(--person-frame-scene\);[\s\S]*?background-size:\s*var\(--person-media-size\) var\(--person-media-size\);[\s\S]*?background-color:\s*var\(--ui-accent-soft\);/)
  expect(css).toContain('.app-shell .app-topbar-avatar')
  expect(css).toContain('background-image: var(--person-frame-scene);')
  expect(css).toContain('background-color: var(--ui-accent-soft);')
  expect(css).toContain('main.view-shop .shp-equipped-item:first-child .shp-equipped-thumb')
  expect(css).toContain("main.view-shop .shp-card-media:has(img[alt$='完整造型'])")
  expect(css).toContain('background: var(--person-frame-scene) center / cover no-repeat, var(--ui-accent-soft);')
  expect(css).toMatch(/\.app-shell main\.view-shop \.shp-card-media img\[alt\$='完整造型'\]\s*\{[\s\S]*?object-fit:\s*contain;/)
  expect(css).toMatch(/\.view-login \.login-role img,[\s\S]*?\.app-shell \.app-topbar-avatar img,[\s\S]*?object-fit:\s*contain;/)
})

it('人物相框补充规则不触及受保护的 Skills 页面', () => {
  const css = readFileSync(`${process.cwd()}/src/styles/secondary-layout.css`, 'utf8')
  const personFrameRules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
    .filter(([, selector, declarations]) => /person-frame-(?:scene|border|surface)/.test(declarations))
    .map(([, selector, declarations]) => `${selector}{${declarations}}`)

  expect(personFrameRules.length).toBeGreaterThan(0)
  expect(personFrameRules.join('\n').replaceAll(':not(.view-skills)', '')).not.toContain('.view-skills')
})

it('练习日历、视频和设置页的可见功能色从账号主题语义 token 取得', () => {
  const practice = readFileSync(`${process.cwd()}/src/views/practice.css`, 'utf8')
  const calendar = readFileSync(`${process.cwd()}/src/views/calendar.css`, 'utf8')
  const video = readFileSync(`${process.cwd()}/src/views/video.css`, 'utf8')
  const settings = readFileSync(`${process.cwd()}/src/views/settings.css`, 'utf8')

  expect(practice).toMatch(/--ph-purple:\s*var\(--ui-accent-strong/)
  expect(practice).toMatch(/--ph-pink:\s*var\(--ui-secondary/)
  expect(practice).toMatch(/--ph-orange:\s*var\(--ui-accent/)
  expect(practice).toMatch(/\.practice-timer-stop[^{}]*\.practice-ctl-circle\s*\{[^}]*background:\s*var\(--danger/)

  expect(calendar).toMatch(/--cal-pink:\s*var\(--ui-secondary/)
  expect(calendar).toMatch(/--cal-blue:\s*var\(--ui-muted/)
  expect(calendar).toMatch(/--cal-btn-grad:\s*var\(--ui-accent/)
  expect(calendar).toMatch(/\.sd-schedule-item\.is-performance \.sd-schedule-kind\s*\{[^}]*color:\s*var\(--ui-secondary/)

  expect(video).toMatch(/--vd-orange:\s*var\(--reward/)
  expect(video).toMatch(/--vd-purple:\s*var\(--ui-accent-strong/)
  expect(video).toMatch(/--vd-pink:\s*var\(--ui-secondary/)
  expect(video).toMatch(/--vd-blue:\s*var\(--ui-accent-strong/)

  expect(settings).toMatch(/\.set-icon-account,[\s\S]*?background:\s*var\(--ui-accent/)
  expect(settings).toMatch(/\.set-icon-goal,[\s\S]*?background:\s*var\(--ui-secondary/)
  expect(settings).toMatch(/\.set-icon-skills\s*\{[^}]*background:\s*var\(--reward/)
  expect(settings).toMatch(/\.set-icon-logout\s*\{[^}]*background:\s*var\(--danger/)
})
