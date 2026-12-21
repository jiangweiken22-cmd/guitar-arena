import { afterEach, describe, expect, it, vi } from 'vitest'
import { alignStageAvatarFeet, transparentBottomRatio } from './alphaCutout'

afterEach(() => { vi.restoreAllMocks(); document.body.replaceChildren() })

describe('舞台主角可见脚底', () => {
  it('测量透明下边距，而不是把图片框底边当成脚底', () => {
    const pixels = new Uint8ClampedArray(4 * 6 * 4)
    pixels[(3 * 4 + 2) * 4 + 3] = 255
    expect(transparentBottomRatio(pixels, 4, 6)).toBeCloseTo(2 / 6)
  })

  it('忽略几乎透明的边缘噪点，但保留正常半透明轮廓', () => {
    const pixels = new Uint8ClampedArray(2 * 6 * 4)
    pixels[(3 * 2) * 4 + 3] = 128
    pixels[(5 * 2) * 4 + 3] = 10
    expect(transparentBottomRatio(pixels, 2, 6)).toBeCloseTo(2 / 6)
  })

  it('不透明、全透明和无尺寸素材不需要偏移', () => {
    expect(transparentBottomRatio(new Uint8ClampedArray(16).fill(255), 2, 2)).toBe(0)
    expect(transparentBottomRatio(new Uint8ClampedArray(16), 2, 2)).toBe(0)
    expect(transparentBottomRatio(new Uint8ClampedArray(), 0, 0)).toBe(0)
  })

  it('使用底对齐的实际图像高度，resize 复用 alpha，换图重新测量', () => {
    const stage = document.createElement('div')
    stage.className = 'sd-hero-scene'
    const anchor = document.createElement('div')
    const image = document.createElement('img')
    image.src = '/character-a.png'
    anchor.append(image); stage.append(anchor); document.body.append(stage)
    Object.defineProperties(image, {
      naturalWidth: { value: 4 }, naturalHeight: { value: 6 },
      offsetWidth: { value: 40, configurable: true }, offsetHeight: { value: 120 },
    })
    const pixels = new Uint8ClampedArray(4 * 6 * 4)
    pixels[(3 * 4) * 4 + 3] = 255
    const getImageData = vi.fn(() => ({ data: pixels }))
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({ drawImage: vi.fn(), getImageData } as unknown as CanvasRenderingContext2D)
    alignStageAvatarFeet(image)
    expect(anchor.style.getPropertyValue('--stage-avatar-transparent-bottom')).toBe('20px')
    Object.defineProperty(image, 'offsetWidth', { value: 20 })
    alignStageAvatarFeet(image)
    expect(anchor.style.getPropertyValue('--stage-avatar-transparent-bottom')).toBe('10px')
    expect(getImageData).toHaveBeenCalledTimes(1)
    image.src = '/character-b.png'
    alignStageAvatarFeet(image)
    expect(getImageData).toHaveBeenCalledTimes(2)
  })

  it('无法读取像素时不偏移，奖励舞台不进入首页校正', () => {
    const anchor = document.createElement('div')
    anchor.className = 'sd-hero-scene'
    const image = document.createElement('img')
    image.src = 'https://example.com/cross-origin.png'
    Object.defineProperties(image, { naturalWidth: { value: 2 }, naturalHeight: { value: 2 }, offsetWidth: { value: 100 }, offsetHeight: { value: 100 } })
    anchor.append(image); document.body.append(anchor)
    const getContext = vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockImplementation(() => { throw new Error('tainted canvas') })
    alignStageAvatarFeet(image)
    expect(anchor.style.getPropertyValue('--stage-avatar-transparent-bottom')).toBe('0px')
    anchor.className = 'gw-stage-scene'
    alignStageAvatarFeet(image)
    expect(getContext).toHaveBeenCalledTimes(1)
  })
})
