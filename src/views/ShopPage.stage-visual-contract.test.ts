import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

it('商城展示台把主角可见高度放大到约 78%,同时沿用共享脚底锚定测量', () => {
  const source = readFileSync('src/views/ShopPage.tsx', 'utf8')
  const css = readFileSync('src/views/shop.css', 'utf8')
  const stage = source.match(/<StageScene\b[^>]*visibleHeightTarget=\{0\.78\}[^>]*\/>/)?.[0]
  expect(stage).toBeTruthy()
  expect(stage).toContain('withDecorations')
  expect(stage).toContain('onPlacementGeometry={handlePlacementGeometry}')
  expect(css).toMatch(/\.shp-stage-card \.sd-stage-avatar\s*\{[\s\S]*?height:\s*560px;[\s\S]*?max-width:\s*620px;/)
})
