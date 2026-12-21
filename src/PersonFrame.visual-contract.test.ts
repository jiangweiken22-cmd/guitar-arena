import { readFileSync } from 'node:fs'
import { parse, type Root } from 'postcss'
import { describe, expect, it } from 'vitest'

const stylesheet = (path: string) => parse(readFileSync(`${process.cwd()}/${path}`, 'utf8'))
const secondary = () => stylesheet('src/styles/secondary-layout.css')
const home = () => stylesheet('src/styles/home-layout.css')

function declarations(css: Root, selector: string, media?: string) {
  const values: Record<string, string> = {}
  css.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return
    if (media ? rule.parent.type !== 'atrule' || rule.parent.params !== media : rule.parent.type !== 'root') return
    rule.walkDecls((declaration) => { values[declaration.prop] = declaration.value })
  })
  return values
}

const rowSelectors = [
  '.app-shell main:not(.view-skills) .sd-guide',
  '.app-shell main.view-home.home-page .home-dialogue .sd-guide',
  '.app-shell main.view-home .home-dialogue-companion',
  '.p13-chapter-overlay .p13-bubble',
  '.app-shell main.pbw .pbw-text-who',
]

describe('人物说明区场景与文字分层契约', () => {
  it.each(rowSelectors)('%s 只在头像矩形画场景，长文案留在主题实色区', (selector) => {
    const values = declarations(secondary(), selector)
    expect(values).toMatchObject({
      'background-image': 'var(--person-frame-scene)',
      'background-size': 'var(--person-media-size) var(--person-media-size)',
      'background-position': selector.endsWith('.pbw-text-who') ? 'right center' : 'left center',
      'background-repeat': 'no-repeat',
      'background-origin': 'content-box',
      'background-color': 'var(--ui-accent-soft)',
      gap: '12px',
    })
    expect(values.background).toBeUndefined()
  })

  it('桌面与手机媒体区分别为 64px 和 56px，透明头像不带负边距探入文字', () => {
    const css = secondary()
    expect(declarations(css, ':root')['--person-media-size']).toBe('64px')
    expect(declarations(css, ':root', '(max-width: 767px)')['--person-media-size']).toBe('56px')
    for (const selector of [
      '.app-shell main:not(.view-skills) .sd-guide > .sd-guide-avatar',
      '.app-shell main.view-home.home-page .home-dialogue-companion > img',
      '.p13-chapter-overlay .p13-bubble > .p13-bubble-avatar',
      '.app-shell main.pbw .pbw-text-who > .pbw-avatar',
      '.app-shell .app-main main.pbw .pbw-character-chip > .pbw-avatar',
    ]) {
      expect(declarations(css, selector), selector).toMatchObject({
        position: 'static',
        flex: '0 0 var(--person-media-size)',
        width: 'var(--person-media-size)',
        height: 'var(--person-media-size)',
        margin: '0',
        background: 'transparent',
        'background-image': 'none',
        'object-fit': 'contain',
      })
    }
  })

  it('左右故事气泡与纵向海报角色 chip 按真实头像位置收口，不覆盖其文字', () => {
    const css = secondary()
    expect(declarations(css, '.p13-chapter-overlay .p13-bubble.is-right')['background-position']).toBe('right center')
    expect(declarations(css, '.app-shell .app-main main.pbw .pbw-character-chip')).toMatchObject({
      'background-size': 'var(--person-media-size) var(--person-media-size)',
      'background-position': 'top center',
      'background-origin': 'content-box',
      'background-repeat': 'no-repeat',
    })
    expect(declarations(css, '.p13-chapter-overlay .p13-bubble-text')).toMatchObject({
      'min-width': '0',
      'white-space': 'normal',
      'overflow-wrap': 'anywhere',
      color: 'var(--ui-text)',
    })
  })

  it('首页文案覆盖旧紫色墨与底，小队姓名拥有不透场景的主题实色 caption', () => {
    const css = home()
    expect(declarations(css, '.app-shell main.view-home.home-page .home-dialogue-companion > span')).toMatchObject({
      'min-width': '0',
      'white-space': 'normal',
      'overflow-wrap': 'anywhere',
      color: 'var(--ui-text)',
    })
    expect(declarations(css, '.app-shell main.view-home.home-page .home-dialogue .sd-guide-text b').color).toBe('var(--ui-accent-strong)')
    expect(declarations(css, '.app-shell main.view-home.home-page .home-squad-char > span')).toMatchObject({
      background: 'var(--ui-surface)',
      color: 'var(--ui-text)',
      'overflow-wrap': 'anywhere',
    })
  })

  it('视频 Hero 正文与艺术框使用文档流单列，桌面保留隐藏插画意图', () => {
    const css = stylesheet('src/views/video.css')
    expect(declarations(css, '.view-video .vd-hero')).toMatchObject({
      display: 'grid',
      'grid-template-columns': 'minmax(0, 1fr)',
      gap: '12px',
    })
    expect(declarations(css, '.view-video .vd-hero-text')).toMatchObject({
      padding: '0',
      'white-space': 'normal',
      'overflow-wrap': 'anywhere',
    })
    expect(declarations(css, '.app-shell main.view-video .vd-hero-art')).toMatchObject({
      position: 'relative',
      inset: 'auto',
      width: '100%',
      height: '160px',
    })
    expect(declarations(css, '.app-shell main.view-video .vd-hero-art', '(min-width: 1024px)').display).toBe('none')
    const conflicting: string[] = []
    secondary().walkRules((rule) => {
      if (!rule.selectors.includes('.app-shell main.view-video .vd-hero-art')) return
      rule.walkDecls('display', (declaration) => { conflicting.push(declaration.value) })
    })
    expect(conflicting).toEqual([])
  })

  it('设置伙伴卡仅在上方头像区域绘制场景，姓名性格使用不透明可换行 caption', () => {
    const css = secondary()
    expect(declarations(css, '.app-shell main.view-settings .set-companion-grid li')).toMatchObject({
      'background-image': 'var(--person-frame-scene)',
      'background-size': 'var(--person-media-size) var(--person-media-size)',
      'background-position': 'top center',
      'background-repeat': 'no-repeat',
      'background-origin': 'content-box',
    })
    expect(declarations(css, '.app-shell main.view-settings .set-companion-grid li > img')).toMatchObject({
      width: 'var(--person-media-size)',
      height: 'var(--person-media-size)',
      background: 'transparent',
      'object-fit': 'contain',
    })
    expect(declarations(stylesheet('src/views/settings.css'), '.view-settings .set-companion-grid :is(b, small)')).toMatchObject({
      display: 'block',
      width: '100%',
      background: 'var(--ui-surface)',
      color: 'var(--ui-text)',
      'white-space': 'normal',
      'overflow-wrap': 'anywhere',
      overflow: 'visible',
      'text-overflow': 'clip',
    })
  })

  it('非 Skills 的 guide 正文以完整祖先选择器撤除单行裁切，768px 仍自然增长', () => {
    expect(declarations(secondary(), '.app-shell main:not(.view-skills) .sd-guide .sd-guide-text')).toMatchObject({
      display: 'block',
      'min-width': '0',
      height: 'auto',
      'max-height': 'none',
      overflow: 'visible',
      'text-overflow': 'clip',
      'white-space': 'normal',
      'overflow-wrap': 'anywhere',
      '-webkit-line-clamp': 'unset',
    })
  })

  it('奖励未揭晓宝箱按 88px 图片与正常流标签自然增长，不继承旧 64px 固定高度', () => {
    const css = stylesheet('src/styles/rewards-layout.css')
    expect(declarations(css, '.app-shell main.view-growth.page .sd-egg-chest')).toMatchObject({
      height: 'auto',
      'min-height': '0',
    })
    expect(declarations(css, '.app-shell main.view-growth.page .sd-egg-chest > img').height).toBe('88px')
    expect(declarations(css, '.app-shell main.view-growth.page .sd-egg-chest-label').position).toBe('static')
  })

  it('说明区补充规则显式排除 Skills，纯头像相框继续保留 scene-cover', () => {
    const css = secondary()
    const unscopedGuides: string[] = []
    css.walkRules((rule) => {
      for (const selector of rule.selectors) {
        if (selector.includes('.sd-guide') && selector.startsWith('.app-shell')
          && !selector.includes('main:not(.view-skills)') && !selector.includes('main.view-')) {
          unscopedGuides.push(selector)
        }
      }
    })
    expect(unscopedGuides).toEqual([])
    expect(declarations(css, '.app-shell .app-topbar-avatar').background).toContain('center / cover no-repeat')
    expect(declarations(css, '.app-shell main.friends-page .friend-avatar')['background-size']).toBe('cover')
  })
})
