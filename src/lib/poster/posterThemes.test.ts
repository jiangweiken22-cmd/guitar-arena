import { describe, expect, it } from 'vitest'
import { COPYRIGHT_GENERALIZE_HINT, hitsProtectedName, POSTER_THEMES, posterThemeById, posterThemePalette } from './posterThemes'

describe('P14 主题清单', () => {
  it('13 个主题,id 唯一,与服务端清单一致', () => {
    expect(POSTER_THEMES).toHaveLength(13)
    expect(new Set(POSTER_THEMES.map((theme) => theme.id)).size).toBe(13)
    expect(POSTER_THEMES.map((theme) => theme.id)).toEqual([
      'rainbow-pony', 'yellow-buddies', 'food-science', 'ocean-adventure', 'magic-academy',
      'city-animals', 'ice-fairy', 'farm-piglet', 'racing-adventure', 'rescue-team',
      'cute-spirits', 'chick-farm', 'eastern-myth',
    ])
  })

  it('按 id 或中文名解析主题', () => {
    expect(posterThemeById('rainbow-pony')?.name).toBe('彩色小马幻想')
    expect(posterThemePalette('海洋探险').accent).toBe('#3d8fb5')
    /* 自由主题(P13 演出预选等)回退品牌默认色 */
    expect(posterThemePalette('本周小演出 · 坚持的一周').accent).toBe('#2e6966')
  })
})

describe('P14 版权提示命中(仅提示,不阻断)', () => {
  it('命中受保护角色名', () => {
    expect(hitsProtectedName('我想要小马宝莉的海报')).toBe(true)
    expect(hitsProtectedName('画一个艾莎')).toBe(true)
    expect(hitsProtectedName('hello kitty 风格')).toBe(true)
    /* 长名优先策略下「小猪佩奇」也能整体命中 */
    expect(hitsProtectedName('小猪佩奇')).toBe(true)
  })

  it('普通输入不误报', () => {
    expect(hitsProtectedName('更多星星和彩虹的颜色')).toBe(false)
    expect(hitsProtectedName('')).toBe(false)
    expect(hitsProtectedName('小马')).toBe(false)
  })

  it('提示文案固定(计划 P14 口径)', () => {
    expect(COPYRIGHT_GENERALIZE_HINT).toBe('小伙伴会提取你喜欢的颜色和氛围，画成原创的样子哦')
  })
})
