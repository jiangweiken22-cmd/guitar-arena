/**
 * 前端透明抠图(alphaCutout.ts):
 * - 纯函数:均匀背景连通区域 alpha 置 0,主体保留;主体内部同色(白衣服)不误伤;
 * - 背景色从四角采样(主体染不到角落时估计准确);
 * - 边界羽化:与背景相邻的主体像素 alpha 在 0-255 之间;
 * - needsCutout:JPEG、默认角色与 20261001 原型批次(icon-entry/skill)的 RGB PNG 需要抠图;其余 PNG/跨域 URL 跳过。
 */

import { describe, expect, it } from 'vitest'
import { CUTOUT_DEFAULT_TOLERANCE, cutoutUniformBackground, isLegacyFullFrameCharacterAsset, needsCutout } from './alphaCutout'

/** 造一张 RGBA 图:fill 背景色,然后在 rect 里填 subject 色。 */
function makeImage(
  width: number,
  height: number,
  bg: [number, number, number],
  subject?: { x: number; y: number; w: number; h: number; color: [number, number, number] },
): Uint8ClampedArray {
  const pixels = new Uint8ClampedArray(width * height * 4)
  for (let i = 0; i < width * height; i += 1) {
    pixels[i * 4] = bg[0]
    pixels[i * 4 + 1] = bg[1]
    pixels[i * 4 + 2] = bg[2]
    pixels[i * 4 + 3] = 255
  }
  if (subject) {
    for (let y = subject.y; y < subject.y + subject.h; y += 1) {
      for (let x = subject.x; x < subject.x + subject.w; x += 1) {
        const index = (y * width + x) * 4
        pixels[index] = subject.color[0]
        pixels[index + 1] = subject.color[1]
        pixels[index + 2] = subject.color[2]
      }
    }
  }
  return pixels
}

const CREAM: [number, number, number] = [253, 248, 238]
const ORANGE: [number, number, number] = [230, 126, 34]

describe('cutoutUniformBackground', () => {
  it('纯背景图:所有像素 alpha 置 0', () => {
    const pixels = makeImage(16, 16, CREAM)
    const out = cutoutUniformBackground(pixels, 16, 16)
    for (let i = 0; i < 16 * 16; i += 1) {
      expect(out[i * 4 + 3]).toBe(0)
    }
  })

  it('中央主体保留,四周边缘背景去底;输入数组不被修改', () => {
    const pixels = makeImage(32, 32, CREAM, { x: 8, y: 8, w: 16, h: 16, color: ORANGE })
    const out = cutoutUniformBackground(pixels, 32, 32)
    /* 输入不可变 */
    expect(pixels[0 * 4 + 3]).toBe(255)
    /* 角落 = 背景 → 透明 */
    expect(out[3]).toBe(0)
    expect(out[(31 * 32 + 31) * 4 + 3]).toBe(0)
    /* 主体中心 = 保留不透明 */
    const center = (16 * 32 + 16) * 4 + 3
    expect(out[center]).toBe(255)
  })

  it('主体内部与背景同色(白衣服)不误伤:只有边缘连通才算背景', () => {
    /* 橙色主体中央有一块背景色"补丁"(不接触边缘) */
    const pixels = makeImage(32, 32, CREAM, { x: 4, y: 4, w: 24, h: 24, color: ORANGE })
    for (let y = 12; y < 20; y += 1) {
      for (let x = 12; x < 20; x += 1) {
        const index = (y * 32 + x) * 4
        pixels[index] = CREAM[0]
        pixels[index + 1] = CREAM[1]
        pixels[index + 2] = CREAM[2]
      }
    }
    const out = cutoutUniformBackground(pixels, 32, 32)
    const patch = (16 * 32 + 16) * 4 + 3
    expect(out[patch]).toBe(255, '主体内部的同色像素保留')
    expect(out[3]).toBe(0, '边缘背景仍然去底')
  })

  it('JPEG 噪声容差:接近背景色的边缘噪点同样去底', () => {
    const noisyBg: [number, number, number] = [248, 243, 233] /* 与采样均值差 ~7 */
    const pixels = makeImage(16, 16, CREAM, { x: 6, y: 6, w: 4, h: 4, color: ORANGE })
    /* 把底边一行涂成微噪背景色 */
    for (let x = 0; x < 16; x += 1) {
      const index = (15 * 16 + x) * 4
      pixels[index] = noisyBg[0]
      pixels[index + 1] = noisyBg[1]
      pixels[index + 2] = noisyBg[2]
    }
    const out = cutoutUniformBackground(pixels, 16, 16)
    expect(out[(15 * 16 + 8) * 4 + 3]).toBe(0, '容差内噪点去底')
  })

  it('边界羽化:与背景相邻且近背景色的主体像素 alpha 介于 0 与 255', () => {
    /* 主体带一圈抗锯齿过渡色(近背景色,色距在 tolerance 与 2*tolerance 之间),模拟真实 JPEG 边缘 */
    const blend: [number, number, number] = [250, 225, 200]
    const pixels = makeImage(32, 32, CREAM, { x: 7, y: 7, w: 18, h: 18, color: blend })
    for (let y = 9; y < 23; y += 1) {
      for (let x = 9; x < 23; x += 1) {
        const index = (y * 32 + x) * 4
        pixels[index] = ORANGE[0]
        pixels[index + 1] = ORANGE[1]
        pixels[index + 2] = ORANGE[2]
      }
    }
    const out = cutoutUniformBackground(pixels, 32, 32)
    const edge = (7 * 32 + 7) * 4 + 3 /* 过渡色边缘像素:与背景相邻且近背景色 */
    const center = (16 * 32 + 16) * 4 + 3
    expect(out[edge]).toBeGreaterThan(0)
    expect(out[edge]).toBeLessThan(255)
    expect(out[center]).toBe(255)
  })

  it('容差可调:极小容差下噪点保留', () => {
    const pixels = makeImage(16, 16, CREAM)
    /* 一个色差 10 的像素(默认容差 34 会吃掉) */
    pixels[(15 * 16 + 0) * 4] = CREAM[0] - 6
    pixels[(15 * 16 + 0) * 4 + 1] = CREAM[1] - 6
    pixels[(15 * 16 + 0) * 4 + 2] = CREAM[2] - 6
    const out = cutoutUniformBackground(pixels, 16, 16, 3)
    expect(out[(15 * 16 + 0) * 4 + 3]).toBe(255, '容差 3 时色差 10 像素保留')
    expect(CUTOUT_DEFAULT_TOLERANCE).toBeGreaterThan(10)
  })
})

describe('needsCutout', () => {
  it('JPEG 与默认角色 RGB PNG 需要抠图,不误处理普通 PNG', () => {
    expect(needsCutout('/media/u/w/avatar-hero.jpg')).toBe(true)
    expect(needsCutout('/media/u/w/avatar-hero.JPEG?v=2')).toBe(true)
    expect(needsCutout('./assets/generated/avatar-default-pangda-20260917.png')).toBe(true)
    expect(needsCutout('/assets/generated/avatar-default-MOMO.png?v=2')).toBe(true)
    expect(needsCutout('./assets/generated/avatar-default-pangda-20260918-transparent.png')).toBe(false)
      // 20261001 性能优化:默认六角色前端改用 1024px webp 变体(已带透明,不触发抠图)
      expect(needsCutout('./assets/generated/avatar-default-pangda-20260918-transparent-1024.webp')).toBe(false)
    expect(needsCutout('/assets/generated/avatar-default-MOMO-transparent.png?v=2')).toBe(false)
    expect(needsCutout('./assets/generated/avatar-legacy-yiyi-queen-fullframe-20261005.png')).toBe(true)
    expect(needsCutout('/assets/score-page.png')).toBe(false)
    expect(needsCutout('/media/u/w/custom-avatar.png')).toBe(false)
    expect(needsCutout('/media/u/w/avatar-hero.webp')).toBe(false)
    expect(needsCutout('./assets/generated/avatar-fox-20260907.webp')).toBe(false)
    expect(needsCutout(undefined)).toBe(false)
    expect(needsCutout('')).toBe(false)
  })

  it('20261001 原型批次(icon-entry/skill)奶白底 PNG 需要抠图,已抠透明变体跳过', () => {
    expect(needsCutout('./assets/generated/prototype-icon-entry-tasks-20261001.png')).toBe(true)
    expect(needsCutout('./assets/generated/prototype-icon-entry-piece-20261001.png')).toBe(true)
    expect(needsCutout('/assets/generated/prototype-skill-card-chord-20261001.png?v=1')).toBe(true)
    expect(needsCutout('./assets/generated/prototype-skill-node-alt-bass-20261001.png')).toBe(true)
    expect(needsCutout('./assets/generated/prototype-skill-card-chord-20261001-transparent.png')).toBe(false)
    /* 宝箱等整幅不透明素材不在抠图范围 */
    expect(needsCutout('./assets/generated/prototype-chest-closed-20261001.png')).toBe(false)
  })

  it('识别旧全帧角色图,供首页透明素材白名单拦截', () => {
    expect(isLegacyFullFrameCharacterAsset('/media/builtins/characters/avatar-legacy-yiyi-queen-fullframe-20261005.png')).toBe(true)
    expect(isLegacyFullFrameCharacterAsset('./assets/generated/avatar-yiyi-queen-20260907.webp')).toBe(false)
    expect(isLegacyFullFrameCharacterAsset('/media/u/custom-avatar.png')).toBe(false)
  })

  it('跨域 URL 跳过(canvas 污染风险);同源绝对 URL 放行', () => {
    expect(needsCutout('https://evil.example.com/x.jpg')).toBe(false)
    expect(needsCutout(`${window.location.origin}/media/x.jpg`)).toBe(true)
  })
})
