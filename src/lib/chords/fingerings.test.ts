import { describe, expect, it } from 'vitest'

import { findChordFingerings } from './fingerings'

describe('standard-tuning chord fingerings', () => {
  it('returns a UI-ready, six-string C major shape with finger and strum guidance', () => {
    const result = findChordFingerings(' C ')

    expect(result).toMatchObject({
      status: 'found',
      chordName: 'C',
      tuning: 'standard',
    })
    if (result.status !== 'found') throw new Error('expected C to be available')

    const [shape] = result.candidates
    expect(shape).toMatchObject({
      id: 'C-open',
      positions: [
        { string: 6, fret: null },
        { string: 5, fret: 3, finger: 3 },
        { string: 4, fret: 2, finger: 2 },
        { string: 3, fret: 0 },
        { string: 2, fret: 1, finger: 1 },
        { string: 1, fret: 0 },
      ],
      difficulty: { barres: 0, fretSpan: 2, openStrings: 2 },
      strum: { direction: 'down', fromString: 5, toString: 1 },
    })
    expect(shape.fingerGuide).toContain('食指按第 2 弦 1 品')
    expect(shape.strum.instruction).toContain('第 5 弦')
  })

  it('includes the requested common open chords as ranked standard-tuning candidates', () => {
    for (const chordName of ['G', 'D', 'Am', 'Em', 'E', 'A', 'Dm', 'F']) {
      const result = findChordFingerings(chordName)
      expect(result.status).toBe('found')
      if (result.status === 'found') {
        expect(result.candidates.length).toBeGreaterThan(0)
        expect(result.candidates).toEqual([...result.candidates].sort((left, right) => left.rank - right.rank))
      }
    }
  })

  it('represents F as a full first-fret barre shape instead of silently simplifying it', () => {
    const result = findChordFingerings('F')

    expect(result).toMatchObject({ status: 'found', chordName: 'F' })
    if (result.status !== 'found') throw new Error('expected F to be available')

    expect(result.candidates[0]).toMatchObject({
      id: 'F-barre',
      difficulty: { barres: 1, fretSpan: 2, openStrings: 0 },
      positions: [
        { string: 6, fret: 1, finger: 1 },
        { string: 5, fret: 3, finger: 3 },
        { string: 4, fret: 3, finger: 4 },
        { string: 3, fret: 2, finger: 2 },
        { string: 2, fret: 1, finger: 1 },
        { string: 1, fret: 1, finger: 1 },
      ],
    })
    expect(result.candidates[0].fingerGuide).toContain('食指横按第 6 弦至第 1 弦 1 品')
  })

  it('returns an explicit missing result for unsupported or blank chord names without inventing a shape', () => {
    expect(findChordFingerings('B7')).toEqual({
      status: 'missing',
      requestedChord: 'B7',
      tuning: 'standard',
      message: '暂未收录 B7 的标准调弦指法，请手动补充后再练习。',
    })
    expect(findChordFingerings('   ')).toEqual({
      status: 'missing',
      requestedChord: '',
      tuning: 'standard',
      message: '未提供和弦名称，无法推荐指法。',
    })
  })
})
