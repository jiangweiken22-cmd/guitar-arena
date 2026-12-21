import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { expect, it } from 'vitest'

const css = readFileSync(resolve(process.cwd(), 'src/styles/stardew.css'), 'utf8')

function rule(selector: string) {
  const match = css.match(new RegExp(`${selector.replace(/[.*+?^${}()|[\\]\\]/g, '\\$&')}\\s*\\{([^}]*)\\}`))
  expect(match, `missing ${selector}`).not.toBeNull()
  return match![1]
}

it('keeps the stage badge as a ribbon-free canvas corner mark and the frame at canvas size', () => {
  const badge = rule('.sd-stage-canvas .sd-stage-badge')
  expect(badge).toMatch(/position:\s*absolute/)
  expect(badge).toMatch(/width:\s*12\.5%/)
  expect(badge).toMatch(/top:\s*7%/)
  expect(badge).toMatch(/right:\s*7%/)

  const frame = rule('.sd-stage-canvas .sd-stage-border-frame')
  expect(frame).toMatch(/inset:\s*0/)
  expect(frame).toMatch(/width:\s*100%/)
  expect(frame).toMatch(/height:\s*100%/)
  expect(frame).toMatch(/object-fit:\s*contain/)
})
