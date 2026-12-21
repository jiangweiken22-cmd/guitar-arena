import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, 'utf8')

it('练习冒险和展示台的角色反应保持直立，不使用旋转动画', () => {
  const practice = read('src/views/practice.css')
  const stage = read('src/styles/stardew.css')

  const characterRules = practice.match(/\.practice-adventure-card\.is-running[^{}]*\.practice-adventure-character\s*\{[^}]+\}/g) ?? []
  expect(characterRules.length).toBeGreaterThan(0)
  expect(characterRules.join('\n')).not.toMatch(/rotate\s*\(/i)

  const reactionRules = stage.match(/\.sd-stage-avatar\.stage-react-[^{]+\{[^}]+\}/g) ?? []
  const reactionKeyframes = stage.match(/@keyframes stage-react-[\w-]+\s*\{[^}]+\}/g) ?? []
  expect(reactionRules.length).toBeGreaterThan(0)
  expect(reactionRules.join('\n')).not.toMatch(/rotate\s*\(/i)
  expect(reactionKeyframes.join('\n')).not.toMatch(/rotate\s*\(/i)
})

it('共享提示和错误态使用完整浅描边，不依赖厚色侧条', () => {
  const css = read('src/styles.css')
  const notice = css.match(/\.notice\s*\{[^}]+\}/)?.[0] ?? ''
  const error = css.match(/\.inline-error\s*\{[^}]+\}/)?.[0] ?? ''
  expect(notice).toContain('border: 1px solid')
  expect(error).toContain('border: 1px solid')
  expect(notice + error).not.toMatch(/border-(left|right):\s*[3-9]px/i)
})

it('常驻学习目标进度条在所有视口保持 16px pill 高度并尊重减少动态效果', () => {
  const css = read('src/styles/game-ui.css')
  const trackRules = [...css.matchAll(/\.app-shell\s+\.learning-status-track\s*\{([^}]+)\}/g)]
  const fillRule = css.match(/\.app-shell\s+\.learning-status-track\s+i\s*\{([^}]+)\}/)?.[1] ?? ''

  expect(trackRules).toHaveLength(1)
  expect(trackRules[0][1]).toMatch(/height:\s*16px/)
  expect(trackRules[0][1]).toMatch(/border-radius:\s*999px/)
  expect(trackRules[0][1]).toMatch(/overflow:\s*hidden/)
  expect(fillRule).toMatch(/height:\s*100%/)
  expect(fillRule).toMatch(/transition:\s*width 320ms ease/)
  expect(css).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.app-shell\s+\.learning-status-track\s+i\s*\{\s*transition:none;/)
})

it('桌面常驻学习状态栏停在桌面顶栏下方，滚动时不被覆盖', () => {
  const css = read('src/styles/game-ui.css')

  expect(css).toMatch(/@media\s*\(min-width:\s*1280px\)\s*\{[\s\S]*?\.app-shell\s+\.learning-status-bar\s*\{\s*top:\s*var\(--topbar-h\);\s*\}/)
})

it('手机与平板隐藏空顶栏后，状态栏取消顶栏偏移，不再遮住页面标题', () => {
  const css = read('src/styles/shell-chrome.css')
  const withoutTopbar = css.slice(css.indexOf('@media (max-width: 1279px)'), css.indexOf('@media (min-width: 1280px)'))

  expect(withoutTopbar).toMatch(/\.app-shell\s+\.learning-status-bar\s*\{\s*top:\s*0;\s*\}/)
})
