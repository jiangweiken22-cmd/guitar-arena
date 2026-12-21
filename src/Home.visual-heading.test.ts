import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('首页卡片标题不继承旧全局绿色胶囊装饰', () => {
  const css = readFileSync(`${process.cwd()}/src/views/home.css`, 'utf8')
  const heading = css.match(/\.view-home \.section-kicker\s*\{([^}]*)\}/)?.[1] ?? ''

  // The prototype uses plain card headings; the global section label is a pill.
  expect(heading).toMatch(/padding:\s*0;/)
  expect(heading).toMatch(/border:\s*0;/)
  expect(heading).toMatch(/border-radius:\s*0;/)
  expect(heading).toMatch(/background:\s*none;/)
})

it('首页主角按 cover 可视窗口定位，完整留在右侧安全区', () => {
  const css = readFileSync(`${process.cwd()}/src/views/home.css`, 'utf8')
  const stage = readFileSync(`${process.cwd()}/src/views/shared.tsx`, 'utf8')

  expect(stage).toContain("element.style.setProperty('--stage-visible-left'")
  expect(stage).toContain("element.style.setProperty('--stage-visible-bottom'")
  expect(stage).toContain("element.style.setProperty('--stage-visible-height'")
  expect(css).toMatch(/\.sd-hero-scene \.sd-stage-avatar-anchor\s*\{[^}]*bottom:\s*calc\(var\(--stage-visible-bottom, 0px\) \+ 4px\);/)
  expect(css).toMatch(/\.sd-hero-scene \.sd-stage-avatar\s*\{[^}]*height:\s*max\(34%, min\(480px, calc\(var\(--stage-visible-height, 700px\) - 40px\)\)\);/)
})

it('首页窄统计栏保留可读的七日摘要，打卡状态由圆点承载（Wave2-5 起不再反隐藏 sr-only）', () => {
  const css = readFileSync(`${process.cwd()}/src/views/home.css`, 'utf8')

  expect(css).toMatch(/\.home-area-streak,\s*\.view-home \.home-area-week\s*\{[^}]*container-type:\s*inline-size;/)
  expect(css).toMatch(/@container\s*\(max-width:\s*260px\)[\s\S]*?\.p13-streak-grid\s*\{[^}]*grid-template-columns:\s*1fr;/)
  /* Wave2-5(A2 P0):窄列保持 7 列圆点横排;旧的 2 列竖排 + 反隐藏 sr-only 会把
     「未打卡」渲染成互相压盖的乱码串(clip 对 static 元素无效),已废弃 */
  expect(css).toMatch(/\.home-area-week \.checkin-days\s*\{[^}]*grid-template-columns:\s*repeat\(7,\s*minmax\(0,\s*1fr\)\);/)
  expect(css).not.toMatch(/\.home-area-week \.checkin-days small\s*\{[^}]*position:\s*static;[^}]*clip-path:\s*none;/)
  expect(css).not.toMatch(/\.home-area-week \.checkin-days\s*\{[^}]*grid-template-columns:\s*repeat\([24],/)
})

it('首页笔记本窄统计栏把三项指标排成可读行', () => {
  const css = readFileSync(`${process.cwd()}/src/views/home.css`, 'utf8')
  const laptop = css.slice(css.lastIndexOf('@media screen and (min-width: 1280px) and (max-width: 1599px)'))
  expect(laptop).toMatch(/\.home-area-streak \.p13-streak-grid\s*\{[^}]*grid-template-columns:\s*1fr;[^}]*gap:\s*6px;/)
  expect(laptop).toMatch(/\.home-area-streak \.p13-streak-grid p\s*\{[^}]*display:\s*flex;[^}]*align-items:\s*center;/)
})

it('首页宽桌面保持 7/3/2 主视觉比例，不创建隐式第 14 条网格线', () => {
  const css = readFileSync(`${process.cwd()}/src/views/home.css`, 'utf8')
  const desktop = css.slice(css.lastIndexOf('@media (min-width: 1280px)'))
  expect(desktop).toMatch(/\.home-layout\s*\{[^}]*grid-template-columns:\s*repeat\(12,\s*minmax\(0,\s*1fr\)\);/)
  expect(desktop).toMatch(/\.home-area-hero\s*\{\s*grid-column:\s*1 \/ 8;/)
  expect(desktop).toMatch(/\.view-home \.home-area-piece,\s*\.view-home \.home-area-goal\s*\{\s*grid-column:\s*8 \/ 11;/)
  expect(desktop).toMatch(/\.view-home \.home-area-streak,\s*\.view-home \.home-area-week\s*\{\s*grid-column:\s*11 \/ 13;/)
  expect(desktop).not.toMatch(/grid-column:\s*[^;]*\/\s*14;/)
})

it('首页超宽桌面给 Hero 轻微加权，仍保留可读右侧栏', () => {
  const css = readFileSync(`${process.cwd()}/src/views/home.css`, 'utf8')
  const wide = css.slice(css.lastIndexOf('@media screen and (min-width: 1600px)'))
  expect(wide).toMatch(/\.home-layout\s*\{[^}]*grid-template-columns:[^}]*repeat\(7,\s*minmax\(0,\s*1\.15fr\)\)[\s\S]*repeat\(3,\s*minmax\(0,\s*1fr\)\)[\s\S]*repeat\(2,\s*minmax\(0,\s*1\.2fr\)\);/)
})

it('首页笔记本加宽最后两条统计轨道，避免周卡窄到逐字换行', () => {
  const css = readFileSync(`${process.cwd()}/src/views/home.css`, 'utf8')
  const laptop = css.slice(css.lastIndexOf('@media screen and (min-width: 1280px) and (max-width: 1599px)'))
  expect(laptop).toMatch(/\.home-layout\s*\{[^}]*grid-template-columns:[^}]*repeat\(2,\s*minmax\(0,\s*1\.25fr\)\);/)
  expect(laptop).toMatch(/\.home-area-streak,[\s\S]*?\.home-area-week\s*\{\s*grid-column:\s*11 \/ 13;/)
})

it('首页近正方形 Hero 保留完整角色面积，横屏采用独立完整场景', () => {
  const css = readFileSync(`${process.cwd()}/src/views/home.css`, 'utf8')
  expect(css).toMatch(/\.sd-hero\.home-practice-card\s*\{[^}]*aspect-ratio:\s*1;/)
  expect(css).toMatch(/\.sd-hero\.home-practice-card\s*\{[^}]*width:\s*min\(100%, 260px\);[^}]*min-height:\s*0;/)
})

it('所有视口按场景真实可见窗口定位主角，不保留手机固定坐标', () => {
  const css = readFileSync(`${process.cwd()}/src/views/home.css`, 'utf8')

  expect(css).toMatch(/\.sd-hero-scene \.sd-stage-avatar-anchor\s*\{[^}]*left:\s*calc\(var\(--stage-visible-left, 0px\) \+ var\(--stage-visible-width, 1000px\) \* \.77\);/)
  expect(css).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.sd-hero-scene \.sd-stage-avatar-anchor,[\s\S]*?left:\s*calc\(var\(--stage-visible-left, 0px\) \+ var\(--stage-visible-width, 1000px\) \* \.8\);/)
  expect(css).not.toMatch(/\.sd-stage-(?:avatar-anchor|guitar)\s*\{[^}]*(?:left|bottom):\s*(?:520|530|540|560|590|620|640|675|260|261)px/)
})

it('陪练小队用圆形底色完整容纳透明角色素材', () => {
  const css = readFileSync(`${process.cwd()}/src/views/home.css`, 'utf8')
  const avatar = css.match(/\.view-home \.home-squad-char img\s*\{([^}]*)\}/)?.[1] ?? ''

  expect(avatar).toMatch(/border-radius:\s*50%;/)
  expect(avatar).toMatch(/object-fit:\s*contain;/)
  expect(avatar).toMatch(/padding:\s*5px;/)
})
