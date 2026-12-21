import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, 'utf8')

it('首页主角脚底贴近舞台底线，不保留 20px 悬空偏移', () => {
  const css = read('src/views/home.css')

  expect(css).toMatch(/\.sd-hero-scene \.sd-stage-avatar-anchor\s*\{[^}]*bottom:\s*calc\(var\(--stage-visible-bottom, 0px\) \+ 4px\);/)
})

it('首页不把独立吉他道具叠到胖哒 idle 立绘上', () => {
  const home = read('src/views/Home.tsx')

  expect(home).not.toMatch(/<StageScene[\s\S]*?withGuitar/)
})

it('首页舞台尊重选中的场景，不用固定琴房 backgroundOverride 覆盖主题', () => {
  const home = read('src/views/Home.tsx')
  const stage = home.match(/<StageScene\b[^>]*\/>/)?.[0]
  expect(stage).toBeTruthy()
  expect(stage).toContain('progress={progress}')
  expect(stage).not.toContain('backgroundOverride')
})

it('首页展示台保留陪练但隐藏皮肤边框和徽章外观层', () => {
  const home = read('src/views/Home.tsx')
  const stageSource = read('src/views/shared.tsx')
  const stage = home.match(/<StageScene\b[^>]*\/>/)?.[0]
  expect(stage).toBeTruthy()
  expect(stage).toContain('withDecorations')
  expect(stage).toContain('showAppearance={false}')
  expect(stage).toContain('reaction={null}')
  /* `showAppearance=false` is a hard visual boundary: it must also prevent
     a legacy opaque skin/body composite from becoming the hero image. */
  expect(stageSource).toMatch(/const skinAssetSrc = \(\(\) => \{[\s\S]*?if \(!showAppearance\) return null/)
  expect(stageSource).toMatch(/showAppearance && bodyEquipment\?\.task\?\.assetPath/)
  expect(stage).toContain('visibleHeightTarget={homeHeroFlat ? 0.7 : 0.78}')
  expect(stageSource).toMatch(/<CutoutImage[\s\S]*data-stage-protagonist="true"[\s\S]*forceCutout=\{!showAppearance\}/)
})

it('首页主角白名单拦截旧全帧图,避免奶油色矩形补丁回归', () => {
  const stageSource = read('src/views/shared.tsx')
  const alphaSource = read('src/lib/alphaCutout.ts')
  expect(alphaSource).toMatch(/export function isLegacyFullFrameCharacterAsset\(/)
  expect(stageSource).toMatch(/isLegacyFullFrameCharacterAsset\(candidate\) \? NEUTRAL_CHARACTER_ASSET : candidate/)
  expect(stageSource).toMatch(/const homeIdentityAsset = !showAppearance && protagonist\.templateId/)
})

it('首页主角在 alpha 测量完成前也保留至少三分之一 Hero 的稳定首帧高度', () => {
  const css = read('src/views/home.css')
  expect(css).toMatch(/\.sd-hero-scene \.sd-stage-avatar\s*\{[^}]*height:\s*max\(34%,/)
})

it('默认主题为宽胖哒保留独立横向安全区，手机操作放在左下避免遮脸', () => {
  const css = read('src/views/home.css')
  expect(css).toMatch(/\.home-hero-flat \.sd-hero-scene \.sd-stage-avatar-anchor\s*\{[^}]*left:\s*calc\(var\(--stage-visible-left, 0px\) \+ var\(--stage-visible-width, 1000px\) \* \.63\);/)
  expect(css).toMatch(/\.home-hero-flat \.hero-actions\s*\{[^}]*position:\s*absolute;[^}]*bottom:\s*24px;/)
  expect(css).toMatch(/@media\s*\(max-width:\s*360px\)\s*\{[^}]*\.home-hero-flat \.hero-actions\s*\{[^}]*width:\s*31%;/)
})

it('首页包含图底对齐，并补偿图片自身透明下边距', () => {
  const css = read('src/views/home.css')
  expect(css).toMatch(/\.sd-hero-scene \.sd-stage-avatar\s*\{[^}]*object-position:\s*center bottom;/)
  expect(css).toMatch(/\.sd-hero-scene \.sd-stage-avatar-anchor\s*\{[^}]*transform:\s*translate\(-50%, var\(--stage-avatar-transparent-bottom, 0px\)\);/)
})

it('减少动态效果设置不能为首页主角引入尺寸过渡，破坏脚底尺寸测量', () => {
  const css = read('src/views/home.css')
  expect(css).toMatch(/\.sd-hero-scene \.sd-stage-avatar\s*\{[^}]*transition:\s*none\s*!important;/)
})
