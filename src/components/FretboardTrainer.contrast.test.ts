import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const css = readFileSync(`${process.cwd()}/src/styles/game-ui.css`, 'utf8')
const color = (name: string) => css.match(new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`))![1]
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((offset) => Number.parseInt(hex.slice(offset, offset + 2), 16) / 255)
  return channels.map((v) => v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4).reduce((sum, v, index) => sum + v * [0.2126, 0.7152, 0.0722][index], 0)
}

it('uses readable normal-size text on actual bright brand and answer fills', () => {
  const foreground = luminance(color('game-label'))
  for (const token of ['game-orange', 'game-green', 'game-red', 'game-blue']) {
    expect((luminance(color(token)) + 0.05) / (foreground + 0.05), token).toBeGreaterThanOrEqual(4.5)
  }
  const filledRules = [...css.matchAll(/\.app-shell \.fretboard-(?:wheel button\.(?:is-correct|is-wrong|is-answer)|string button\.(?:is-target|is-selected-wrong) small)\s*\{([^}]+)\}/g)].filter((rule) => /background:/.test(rule[1]))
  expect(filledRules).toHaveLength(5)
  for (const rule of filledRules) {
    expect(rule[1]).toContain('color: var(--game-label)')
  }
})
