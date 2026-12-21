import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, 'utf8')

describe('练习页视觉契约', () => {
  it('keeps the phone timer before the full score preview', () => {
    const css = read('src/styles/practice-layout.css')
    expect(css).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.practice-tools-group \{ display: contents;/)
    expect(css).toContain('.practice-tools-group > .practice-timer-card { order: -1; }')
  })

  it('练习页使用统一浅蓝白底，不把局部彩色卡片扩成整页粉紫底', () => {
    const css = read('src/views/practice.css')
    expect(css).toMatch(/\.view-practice\s*\{[^}]*background:\s*var\(--ui-canvas,/)
  })

  it('宽幅节拍器素材只用于无曲谱空状态，紧凑节拍器装饰保持方形透明图', () => {
    const view = read('src/views/PracticeHub.tsx')

    expect(view).toContain("const METRONOME_ART_ASSET = './assets/generated/egg-starlight-metronome-20260907.webp'")
    expect(view).toContain("const PRACTICE_EMPTY_ART_ASSET = './assets/generated/metronome-practice-empty-20260922-v1-768.webp'")
    expect(view).toContain(": PRACTICE_EMPTY_ART_ASSET}")
    expect(view).toContain('src={METRONOME_ART_ASSET}')
  })

  it('超宽桌面保留约三成练习工具栏，并限制在 520–700px', () => {
    const css = read('src/views/practice.css')

    expect(css).toMatch(/@media \(min-width: 1920px\)[\s\S]*?\.practice-layout\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+clamp\(520px,\s*30%,\s*700px\);/)
  })

  it('内置示例仅显示来自已确认内置草稿的真实六线谱，不伪造图片谱', () => {
    const view = read('src/views/PracticeHub.tsx')
    const css = read('src/views/practice.css')

    expect(view).toContain('piece.isSeededExample && previewDraft')
    expect(view).toContain('<GuitarScorePreview draft={previewDraft} showTitle={false} controls={false} />')
    expect(view).toContain("aria-label={p('zoomExample')}")
    expect(view).not.toContain('内置示例仅用于体验练习流程')
    expect(css).toMatch(/\.practice-score-tab-preview\s*\{[^}]*min-height:\s*320px;/)
  })

  it('计时器包含不遮挡文字的冒险层、进度和减少动效回退', () => {
    const view = read('src/views/PracticeHub.tsx')
    const css = read('src/views/practice.css')

    expect(view).toContain("aria-label={p('adventure')}")
    expect(view).toContain('practice-adventure-progress')
    expect(view).toContain('reactionAsset || protagonist.asset')
    expect(css).toMatch(/\.practice-adventure-copy\s*\{[^}]*z-index:\s*3/)
    expect(css).toMatch(/\.practice-adventure-progress\s*\{[^}]*z-index:\s*4/)
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.practice-adventure-card/)
  })

  it('十二个冒险节点各自有运行时动画，且减少动效会统一停用', () => {
    const css = read('src/views/practice.css')
    const eventClasses = [
      'forest', 'map', 'treasure', 'monster', 'sprite', 'star-note',
      'rainbow', 'campfire', 'gate', 'companion', 'stars', 'finish',
    ]
    for (const event of eventClasses) {
      expect(css).toContain(`.practice-adventure-${event} .practice-adventure-character`)
    }
    expect(css).toContain('animation: none !important')
  })

  it('当前冒险节点用状态驱动的光环提示下一处发现，并能降级为静态显示', () => {
    const css = read('src/views/practice.css')
    expect(css).toMatch(/\.practice-adventure-nodes i\.is-current\s*\{[^}]*animation:\s*practice-adventure-current/)
    expect(css).toContain('@keyframes practice-adventure-current')
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.practice-adventure-nodes i\.is-current\s*\{\s*animation: none !important;/)
  })

  it('冒险场景给完整角色与运动包络留白，不靠负 bottom 藏脚或放开裁切压文案', () => {
    const css = read('src/views/practice.css')
    const scene = css.match(/\.view-practice \.practice-adventure-scene\s*\{([^}]+)\}/)?.[1] ?? ''
    const character = css.match(/\.view-practice \.practice-adventure-character\s*\{([^}]+)\}/)?.[1] ?? ''

    expect(scene).toContain('min-height: 132px;')
    expect(scene).toContain('overflow: hidden;')
    expect(scene).toContain('contain: paint;')
    expect(scene).toContain('pointer-events: none;')
    expect(character).toContain('right: 12px;')
    expect(character).toContain('bottom: 12px;')
    expect(character).toContain('max-width: calc(100% - 24px);')
    expect(character).toContain('height: 104px;')
    expect(character).toContain('max-height: calc(100% - 28px);')
    expect(character).toContain('object-fit: contain;')
    expect(character).toContain('transform-origin: 50% 50%;')
    expect(css).not.toMatch(/\.practice-adventure-character\s*\{[^}]*bottom:\s*-/)
    expect(css).toMatch(/\.practice-adventure-card\s*\{[^}]*grid-template-areas:\s*"copy scene" "progress progress";/)
  })

  it('彩虹旅途使用宽幅场景明信片，人物与说明在图片下方且不再伪造 CSS 桥', () => {
    const css = read('src/views/practice.css')
    const view = read('src/views/PracticeHub.tsx')

    expect(css).toMatch(/\.practice-adventure-card\.practice-adventure-rainbow\s*\{[^}]*grid-template-areas:\s*"scene" "copy" "progress";/)
    expect(css).toMatch(/\.practice-adventure-rainbow \.practice-adventure-scene-art\s*\{[^}]*object-position:\s*center 22%;/)
    expect(css).toMatch(/\.practice-adventure-rainbow \.practice-adventure-character\s*\{[^}]*position:\s*static;/)
    expect(css).not.toContain('radial-gradient(ellipse 50% 100% at 50% 100%')
    expect(view).toContain("adventure.id === 'rainbow-bridge' && adventureCharacter")
  })

  it('手机练习 Hero 为文字和角色保留互不相交的水平安全区', () => {
    const css = read('src/views/practice.css')

    expect(css).toMatch(/@media \(max-width: 767px\)[\s\S]*?\.practice-hero-copy\s*\{[^}]*max-width:\s*60%;/)
    expect(css).toMatch(/@media \(max-width: 767px\)[\s\S]*?\.practice-hero-art\s*\{[^}]*width:\s*38%;/)
  })

  it('手机长曲名允许两行，桌面节拍器插画保持原始比例', () => {
    const css = read('src/views/practice.css')

    expect(css).toMatch(/@media \(max-width: 767px\)[\s\S]*?\.practice-piece-title\s*\{[^}]*white-space:\s*normal;[^}]*-webkit-line-clamp:\s*2;/)
    expect(css).toMatch(/\.practice-metro-art\s*\{[^}]*object-fit:\s*contain;/)
  })

  it('1024–1599px 把冒险收为 72px 进度摘要，不把节拍器推出首屏', () => {
    const css = read('src/views/practice.css')

    expect(css).toMatch(/@media \(min-width: 1024px\) and \(max-width: 1599px\)[\s\S]*?\.practice-timer-card\s*\{[^}]*padding:\s*12px 16px 12px;/)
    expect(css).toMatch(/@media \(min-width: 1024px\) and \(max-width: 1599px\)[\s\S]*?\.practice-adventure-card\s*\{[^}]*height:\s*72px;[^}]*min-height:\s*72px;/)
    expect(css).toMatch(/@media \(min-width: 1024px\) and \(max-width: 1599px\)[\s\S]*?\.practice-adventure-scene\s*\{[^}]*display:\s*none;/)
    expect(css).toMatch(/@media \(min-width: 1024px\) and \(max-width: 1599px\)[\s\S]*?\.practice-timer-actions\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/)
    expect(css).toMatch(/@media \(min-width: 1024px\) and \(max-width: 1599px\)[\s\S]*?\.practice-timer-reset\s*\{[^}]*grid-column:\s*auto;/)
  })

  it('三个练习入口：移动单列、768–1023 两列、≥1024 三等宽，无 1600 四列', () => {
    const css = read('src/views/practice.css')

    expect(css).toMatch(/\.practice-action-grid\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/)
    expect(css).toMatch(/\.practice-action-grid\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
    expect(css).toMatch(/\.practice-action-grid\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)[^}]*align-items:\s*stretch;/)
    expect(css).not.toMatch(/@media \(min-width: 1600px\)[\s\S]*?\.practice-action-grid\s*\{[^}]*repeat\(4,/)
  })

  it('320px Hero 文案与角色分区，避免标题孤字换行或图片压字', () => {
    const css = read('src/views/practice.css')
    expect(css).toMatch(/@media \(max-width: 380px\)[\s\S]*?\.practice-hero-copy\s*\{[^}]*max-width:\s*66%;[\s\S]*?\.practice-hero-art\s*\{[^}]*width:\s*34%;/)
  })

  it('平板 Hero 文案与角色保持独立安全区', () => {
    const css = read('src/views/practice.css')
    expect(css).toMatch(/@media \(min-width: 768px\) and \(max-width: 1023px\)[\s\S]*?\.practice-hero-copy\s*\{[^}]*max-width:\s*54%;[\s\S]*?\.practice-hero-art\s*\{[^}]*width:\s*40%;/)
  })

  it('桌面练习页不让通用教练条挤占原型首屏', () => {
    const css = read('src/views/practice.css')
    expect(css).toMatch(/@media \(min-width: 1280px\)[\s\S]*?\.view-practice\.page\s*>\s*\.sd-guide\s*\{[^}]*display:\s*none;/)
  })

  it('1440×900 紧桌面保持用户上传原图的可放大预览高度', () => {
    const css = read('src/views/practice.css')
    expect(css).toMatch(/@media \(min-width:\s*1280px\)\s*and\s*\(max-width:\s*1599px\)\s*and\s*\(max-height:\s*900px\)[\s\S]*?\.view-practice \.practice-score-thumb img\s*\{[^}]*max-height:\s*320px;/)
  })

  it('练习页文档顺序：当前谱 → 工具组 → 加油画框 → 冒险 → 更多入口 → 曲谱库（侧栏已移除）', () => {
    const view = read('src/views/PracticeHub.tsx')

    expect(view).toContain('function PracticeAdventureSection')
    expect(view).not.toMatch(/function PracticeTimerPanel\(\{[^}]*protagonist/)

    // 侧栏（practice-primary / practice-sidebar）在早轮次已删除：既不再出现在 DOM 里，
    // practice-layout.css 也不再为它保留网格区域，源码里必须彻底没有这两个类名。
    expect(view).not.toContain('practice-sidebar')
    expect(view).not.toContain('practice-primary')

    // 阅读顺序 == 键盘顺序 == ≥768px 网格区域顺序（score/tools → cheer/adventure → actions → library）。
    const iNowCard = view.indexOf('className="practice-now-card"')
    const iTools = view.indexOf('className="practice-tools-group"')
    const iCheer = view.indexOf('className="practice-cheer"')
    const iAdventure = view.indexOf('<PracticeAdventureSection')
    const iGrid = view.indexOf('className="practice-action-grid"')
    const iLibrary = view.indexOf('className="practice-library"')
    expect(iNowCard).toBeGreaterThan(0)
    expect(iTools).toBeGreaterThan(iNowCard)
    expect(iCheer).toBeGreaterThan(iTools)
    expect(iAdventure).toBeGreaterThan(iCheer)
    expect(iGrid).toBeGreaterThan(iAdventure)
    expect(iLibrary).toBeGreaterThan(iGrid)

    // 「加油你可以的」必须是有背景场景的画框插画：场景图、气泡、立绘都是 frame 的子元素，
    // 且绘制顺序为 场景 → 气泡 → 立绘，插画不允许脱离画框漂浮。
    const cheerBlock = view.slice(iCheer, iAdventure)
    expect(cheerBlock).toContain('className="practice-cheer-frame"')
    expect(cheerBlock).toContain('practice-encouragement-garden-20261023.webp')
    const iScene = cheerBlock.indexOf('practice-cheer-scene')
    const iBubble = cheerBlock.indexOf('practice-cheer-bubble')
    const iPanda = cheerBlock.indexOf('practice-cheer-panda')
    expect(iScene).toBeGreaterThan(0)
    expect(iBubble).toBeGreaterThan(iScene)
    expect(iPanda).toBeGreaterThan(iBubble)
  })

  it('平板在冒险旁展示现有角色陪练画框，手机仍可保持计时优先', () => {
    const layout = read('src/styles/practice-layout.css')
    expect(layout).toMatch(/\.app-shell main\.view-practice \.practice-cheer\s*\{\s*display:\s*none;/)
    expect(layout).toMatch(/@media screen and \(min-width: 768px\)[\s\S]*?\.practice-layout > \.practice-cheer\s*\{\s*grid-area:\s*cheer;[^}]*\}[\s\S]*?\.practice-layout > \.practice-cheer\s*\{\s*display:\s*grid;\s*\}/)
    expect(layout).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.practice-tools-group > \.practice-timer-card\s*\{\s*order:\s*-1;/)
  })

  it('Wave 4:静态白卡无边框走 --p-shadow-card,移动端谱面优先排序', () => {
    const css = read('src/views/practice.css')
    const wave4 = css.slice(css.indexOf('Wave 4 收口块'))

    expect(wave4).toContain('--ph-radius: var(--p-radius-hero')
    expect(wave4).toContain('--ph-shadow: var(--p-shadow-card')
    expect(wave4).toMatch(/border-color:\s*transparent/)
    expect(wave4).toMatch(/@media \(max-width: 1023px\)[\s\S]*?\.practice-now-card\s*\{\s*order:\s*1/)
    expect(wave4).toMatch(/\.practice-timer-card\s*\{\s*order:\s*2/)
    expect(wave4).toMatch(/\.practice-action-grid\s*\{\s*order:\s*5/)
    expect(wave4).toMatch(/\.practice-adventure-card\s*\{\s*order:\s*6/)
    expect(wave4).toMatch(/\.practice-library\s*\{\s*order:\s*7/)
  })

  it('Wave 4:上传页五态共用骨架，主 CTA 走 --p-cta-grad 令牌', () => {
    const view = read('src/components/scores/ScoreUploadPage.tsx')
    const css = read('src/components/scores/scores.css')
    const wave4 = css.slice(css.indexOf('Wave 4 收口块'))

    expect(view).toContain('data-stage={stage}')
    expect(view).toMatch(/stage === 'working'[\s\S]*?score-review-workspace[\s\S]*?source-score-image/)
    expect(wave4).toMatch(/background:\s*var\(--p-cta-grad/)
    expect(wave4).toMatch(/@media \(max-width: 639px\)[\s\S]*?var\(--p-cta-grad-mobile/)
    expect(wave4).toMatch(/\[data-stage='picked'\] \.drop-zone/)
  })

  it('Wave 4:沉浸查看器 chrome 去硬边框，仅软阴影分界', () => {
    const css = read('src/components/scores/scores.css')
    const wave4 = css.slice(css.indexOf('Wave 4 收口块'))

    expect(wave4).toMatch(/\.score-viewer-stage,[\s\S]*?\.score-viewer-tabs\s*\{\s*border-color:\s*transparent/)
  })
})
