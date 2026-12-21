import { describe, expect, it } from 'vitest'
import { formatSeconds } from '../../views/shared'

describe('completed minute display', () => {
  it('floors minute labels without changing second values', () => {
    const seconds = [0, 1, 59, 60, 89, 90, 119, 120, 3599, 3600, 3660]
    expect(seconds.map((value) => formatSeconds(value, 'zh'))).toEqual(['0 秒', '1 秒', '59 秒', '1 分钟', '1 分钟', '1 分钟', '1 分钟', '2 分钟', '59 分钟', '1 小时 0 分', '1 小时 1 分'])
    expect(seconds.map((value) => formatSeconds(value, 'en'))).toEqual(['0 sec', '1 sec', '59 sec', '1 min', '1 min', '1 min', '1 min', '2 min', '59 min', '1 hr 0 min', '1 hr 1 min'])
  })
})
