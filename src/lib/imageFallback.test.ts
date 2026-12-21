import { describe, expect, it } from 'vitest'
import { applyImageFallback, FALLBACK_CHARACTER_IMAGE_URI, FALLBACK_IMAGE_URI, FALLBACK_SCENE_IMAGE_URI, installImageFallback } from './imageFallback'

describe('图片加载失败兜底', () => {
  it('破图被替换成内联 SVG 占位;同一张图不重复处理', () => {
    const img = document.createElement('img')
    expect(applyImageFallback(img)).toBe(true)
    expect(img.src).toBe(FALLBACK_IMAGE_URI)
    expect(applyImageFallback(img)).toBe(false, '已处理的图不再替换(防循环)')
  })

  it('按资源类型使用宽幅场景和透明角色 fallback', () => {
    const scene = document.createElement('img')
    const character = document.createElement('img')
    applyImageFallback(scene, 'scene')
    applyImageFallback(character, 'character')
    expect(scene.src).toBe(FALLBACK_SCENE_IMAGE_URI)
    expect(character.src).toBe(FALLBACK_CHARACTER_IMAGE_URI)
    expect(decodeURIComponent(FALLBACK_SCENE_IMAGE_URI)).toContain('viewBox="0 0 1600 900"')
    expect(decodeURIComponent(FALLBACK_CHARACTER_IMAGE_URI)).toContain('viewBox="0 0 400 520"')
  })

  it('全局监听在捕获阶段拦截 img error 事件;非图片元素不受影响', () => {
    installImageFallback(document)
    const img = document.createElement('img')
    img.dataset.imageFallback = 'scene'
    document.body.appendChild(img)
    img.dispatchEvent(new Event('error'))
    expect(img.src).toBe(FALLBACK_SCENE_IMAGE_URI)

    const div = document.createElement('div')
    div.dispatchEvent(new Event('error'))
    expect(div.outerHTML).not.toContain('data:image')
    img.remove()
  })

  it('picture 的 source 也随最终占位切换，不让旧视口资源继续压过 img', () => {
    const picture = document.createElement('picture')
    const source = document.createElement('source')
    const image = document.createElement('img')
    image.dataset.imageFallback = 'scene'
    source.srcset = '/failed-mobile.webp'
    picture.append(source, image)
    document.body.appendChild(picture)
    installImageFallback(document)
    image.dispatchEvent(new Event('error'))
    expect(picture.querySelector('source')).toBeNull()
    expect(image.src).toBe(FALLBACK_SCENE_IMAGE_URI)
  })

  it('兜底 URI 是内联 data URI(不会再加载失败),且含占位说明', () => {
    expect(FALLBACK_IMAGE_URI.startsWith('data:image/svg+xml,')).toBe(true)
    expect(decodeURIComponent(FALLBACK_IMAGE_URI)).toContain('图片走丢了')
  })
})
