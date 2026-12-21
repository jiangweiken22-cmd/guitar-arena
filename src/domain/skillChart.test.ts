import { describe, expect, it } from 'vitest'
import { MOBILE_SKILL_CHARTS, SKILL_CARDS, mobileSkillEdge } from './skillChart'

describe('portrait skill branch diagrams', () => {
  it('keeps all 62 nodes and 63 real edges with unique non-overlapping mobile targets', () => {
    expect(SKILL_CARDS.flatMap(card => card.nodes)).toHaveLength(62)
    expect(SKILL_CARDS.flatMap(card => card.edges)).toHaveLength(63)
    for (const card of SKILL_CARDS) {
      const layout = MOBILE_SKILL_CHARTS[card.id]
      expect(Object.keys(layout.nodes).sort()).toEqual(card.nodes.map(node => node.name).sort())
      const nodes = Object.values(layout.nodes)
      for (const [index, node] of nodes.entries()) {
        expect(node.x).toBeGreaterThanOrEqual(0)
        expect(node.y).toBeGreaterThanOrEqual(0)
        expect(node.x + node.width).toBeLessThanOrEqual(layout.width)
        expect(node.y + node.height).toBeLessThanOrEqual(layout.height)
        // A 248px diagram is the conservative inner width at the 320px viewport.
        expect(node.width * 248 / layout.width).toBeGreaterThanOrEqual(44)
        expect(node.height * 248 / layout.width).toBeGreaterThanOrEqual(44)
        for (const other of nodes.slice(index + 1)) {
          expect(node.x + node.width <= other.x || other.x + other.width <= node.x || node.y + node.height <= other.y || other.y + other.height <= node.y).toBe(true)
        }
      }
      for (const [from, to] of card.edges) {
        const path = mobileSkillEdge(layout.nodes[from], layout.nodes[to])
        expect(path.line).not.toMatch(/NaN|undefined/)
        expect(path.arrow).not.toMatch(/NaN|undefined/)
      }
    }
  })

  it('ends arrowheads on the correct card boundary for vertical and horizontal paths', () => {
    const single = MOBILE_SKILL_CHARTS['branch-single']
    expect(mobileSkillEdge(single.nodes['泛音'], single.nodes['锤音']).arrow).toMatch(/^M 60 318 /)
    const strum = MOBILE_SKILL_CHARTS['branch-strum-slap']
    expect(mobileSkillEdge(strum.nodes.SLAP, strum.nodes.AM).arrow).toMatch(/^M 276 77 /)
  })
})
