/**
 * 前端透明抠图(MiniMax 降级素材配套,2026-09-17)。
 *
 * 背景:MiniMax 图片模型无透明通道能力,transparent 语义的素材落盘为
 * 「纯色奶油白背景 JPEG」。卡片语境(商城/宝箱)白底自然,但舞台叠加语境
 * (主角/配角/道具叠在舞台背景上)需要真透明,否则出现白色方块。
 *
 * 方案:纯函数 cutoutUniformBackground 从四角采样背景色,边缘洪泛填充去底,
 * 边界按色距做 alpha 渐变羽化(抑制 JPEG 压缩白边);组件侧 CutoutImage/useCutoutUrl
 * 用 canvas 处理并把结果缓存为 dataURL。处理 JPEG、官方默认角色与 20261001 原型批次
 * (icon-entry/skill)的 RGB PNG——webp/其余 PNG 原样直出,避免误伤谱面与已有透明素材。
 * 普通内容图在 jsdom/无 canvas 环境降级为原 src;强制舞台图不显示不透明源图。
 */

import { useEffect, useState } from 'react'
import { fallbackImageUri } from './imageFallback'

/** 从四角采样背景色(各角取 4×4 均值再取四角均值)。 */
function sampleBackgroundColor(pixels: Uint8ClampedArray, width: number, height: number): [number, number, number] {
  const corners: Array<[number, number]> = [
    [0, 0],
    [Math.max(0, width - 4), 0],
    [0, Math.max(0, height - 4)],
    [Math.max(0, width - 4), Math.max(0, height - 4)],
  ]
  let r = 0
  let g = 0
  let b = 0
  let n = 0
  for (const [cx, cy] of corners) {
    for (let y = cy; y < Math.min(cy + 4, height); y += 1) {
      for (let x = cx; x < Math.min(cx + 4, width); x += 1) {
        const index = (y * width + x) * 4
        r += pixels[index]
        g += pixels[index + 1]
        b += pixels[index + 2]
        n += 1
      }
    }
  }
  return n > 0 ? [r / n, g / n, b / n] : [253, 248, 238]
}

function colorDistance(pixels: Uint8ClampedArray, index: number, bg: [number, number, number]): number {
  const dr = pixels[index] - bg[0]
  const dg = pixels[index + 1] - bg[1]
  const db = pixels[index + 2] - bg[2]
  return Math.sqrt(dr * dr + dg * dg + db * db)
}

export const CUTOUT_DEFAULT_TOLERANCE = 34

/**
 * 均匀背景抠图(纯函数,不依赖 DOM,可直接单测)。
 * - 背景色 = 四角采样均值;
 * - 从四周边缘洪泛填充:色距 ≤ tolerance 的连通像素判为背景,alpha 置 0;
 * - 与背景相邻的主体像素按色距做 alpha 渐变(0.35–1.0),柔化 JPEG 白边;
 * - 主体内部与背景同色的像素(如白色衣服)不被误伤——只有与边缘连通的才算背景。
 * 返回新的 RGBA 数组(输入不被修改)。
 */
export function cutoutUniformBackground(
  pixels: Uint8ClampedArray,
  width: number,
  height: number,
  tolerance: number = CUTOUT_DEFAULT_TOLERANCE,
): Uint8ClampedArray {
  const out = new Uint8ClampedArray(pixels)
  const bg = sampleBackgroundColor(pixels, width, height)
  const total = width * height
  const isBackground = new Uint8Array(total)
  const queue = new Int32Array(total)
  let head = 0
  let tail = 0

  const tryPush = (x: number, y: number) => {
    if (x < 0 || x >= width || y < 0 || y >= height) return
    const pixelIndex = y * width + x
    if (isBackground[pixelIndex]) return
    if (colorDistance(pixels, pixelIndex * 4, bg) <= tolerance) {
      isBackground[pixelIndex] = 1
      queue[tail] = pixelIndex
      tail += 1
    }
  }

  for (let x = 0; x < width; x += 1) { tryPush(x, 0); tryPush(x, height - 1) }
  for (let y = 0; y < height; y += 1) { tryPush(0, y); tryPush(width - 1, y) }

  while (head < tail) {
    const pixelIndex = queue[head]
    head += 1
    const x = pixelIndex % width
    const y = Math.floor(pixelIndex / width)
    tryPush(x - 1, y)
    tryPush(x + 1, y)
    tryPush(x, y - 1)
    tryPush(x, y + 1)
  }

  for (let pixelIndex = 0; pixelIndex < total; pixelIndex += 1) {
    if (isBackground[pixelIndex]) {
      out[pixelIndex * 4 + 3] = 0
    }
  }

  /* 边界羽化:与背景相邻的主体像素,按色距映射 alpha(近背景色 = 更透明) */
  const featherBase = 0.35
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const pixelIndex = y * width + x
      if (isBackground[pixelIndex]) continue
      const touchesBackground =
        (x > 0 && isBackground[pixelIndex - 1] === 1)
        || (x < width - 1 && isBackground[pixelIndex + 1] === 1)
        || (y > 0 && isBackground[pixelIndex - width] === 1)
        || (y < height - 1 && isBackground[pixelIndex + width] === 1)
      if (!touchesBackground) continue
      const distance = colorDistance(pixels, pixelIndex * 4, bg)
      const ramp = Math.min(1, distance / (tolerance * 2))
      const alpha = featherBase + (1 - featherBase) * ramp
      out[pixelIndex * 4 + 3] = Math.round(out[pixelIndex * 4 + 3] * alpha)
    }
  }

  return out
}

/* ── 组件侧:canvas 处理 + dataURL 缓存 ── */

/** JPEG、官方默认角色、legacy 全帧角色与原型批次(20261001)的 RGB PNG 需要抠图;其余 PNG/webp 原样直出。 */
export function needsCutout(src: string | undefined | null): src is string {
  if (!src) return false
  if (/^https?:\/\//i.test(src)) {
    try {
      const url = new URL(src)
      if (typeof window !== 'undefined' && url.origin !== window.location.origin) return false
    } catch {
      return false
    }
  }
  if (/-transparent\.png(?:[?#].*)?$/i.test(src)) return false
  return /\.jpe?g([?#].*)?$/i.test(src)
    || /(?:^|\/)avatar-default-[^/?#]+\.png(?:[?#].*)?$/i.test(src)
    /* Legacy full-frame character exports are RGB PNGs with a cream matte.
       They may still arrive through an older presentation record; cut the
       uniform matte before compositing them over a scene. */
    || isLegacyFullFrameCharacterAsset(src)
    /* 20261001 原型批次:icon-entry/skill 图标为奶白底 RGB PNG(无 -transparent 变体),
       叠在彩色 tint 卡上需要先抠底;宝箱/场景等整幅不透明素材不在此列。 */
    || /(?:^|\/)prototype-(?:icon-entry|skill)-[^/?#]+\.png(?:[?#].*)?$/i.test(src)
}

const cache = new Map<string, string>()
const pending = new Map<string, Promise<string | undefined>>()
const CACHE_LIMIT = 60

/** Opaque comic/full-frame exports are never safe as homepage hero layers. */
export function isLegacyFullFrameCharacterAsset(src: string | undefined | null): boolean {
  if (!src) return false
  return /(?:^|\/)avatar-legacy-[^/?#]+-fullframe[^/?#]*\.png(?:[?#].*)?$/i.test(src)
}

/* Keep the old transparent PNG stage contract: these assets are safe, but
   decoding them once still prevents a first paint of an opaque legacy frame
   while a safe result or transparent fallback is prepared. WebP/GIF character
   media (including Ken's private avatar) is already alpha-safe and can render
   immediately. */
export function shouldPrepareForcedStageCutout(src: string | undefined): boolean {
  return Boolean(src && (needsCutout(src)
    || /(?:^|\/)avatar-default-[^/?#]+-transparent(?:-[^/?#]+)?\.(?:png|webp)(?:[?#].*)?$/i.test(src)))
}

function hasTransparentCorner(data: Uint8ClampedArray, width: number, height: number): boolean {
  const corners: Array<[number, number]> = [
    [0, 0],
    [Math.max(0, width - 1), 0],
    [0, Math.max(0, height - 1)],
    [Math.max(0, width - 1), Math.max(0, height - 1)],
  ]
  return corners.some(([x, y]) => data[(y * width + x) * 4 + 3] < 250)
}

class CutoutSourceError extends Error {
  constructor(src: string) {
    super(`图片加载失败: ${src}`)
  }
}

async function processToDataUrl(src: string, forceCutout = false): Promise<string> {
  const image = await new Promise<HTMLImageElement>((resolvePromise, rejectPromise) => {
    const element = new Image()
    element.crossOrigin = 'anonymous'
    element.onload = () => resolvePromise(element)
    element.onerror = () => rejectPromise(new CutoutSourceError(src))
    element.src = src
  })
  const canvas = document.createElement('canvas')
  const width = image.naturalWidth
  const height = image.naturalHeight
  if (!width || !height) throw new Error('图片尺寸为空')
  canvas.width = width
  canvas.height = height
  const context = canvas.getContext('2d', { willReadFrequently: true })
  if (!context) throw new Error('canvas 2d 不可用')
  context.drawImage(image, 0, 0)
  const frame = context.getImageData(0, 0, width, height)
  /* Transparent stage art is already safe.  Keep its original bytes so
     anti-aliased edges, shadows and animated frames are not flattened. */
  if (forceCutout && hasTransparentCorner(frame.data, width, height)) return src
  const cut = cutoutUniformBackground(frame.data, width, height)
  frame.data.set(cut)
  context.putImageData(frame, 0, 0)
  return canvas.toDataURL('image/png')
}

/**
 * 取抠图后的 dataURL。
 *
 * 普通内容图仍然在 canvas 不可用时回退原图，保证既有卡片/缩略图链路
 * 不会因为抠图能力缺失而破图；首页主角的 forceCutout 路径则必须保持
 * “宁可暂时不显示，也绝不把不透明全帧图画回舞台”的硬约束。
 */
export function resolveCutoutUrl(src: string, forceCutout = false): Promise<string | undefined> {
  const cacheKey = `${forceCutout ? 'force:' : 'auto:'}${src}`
  const cached = cache.get(cacheKey)
  if (cached) return Promise.resolve(cached)
  const inflight = pending.get(cacheKey)
  if (inflight) return inflight
  const job = processToDataUrl(src, forceCutout)
    .then((dataUrl) => {
      if (cache.size >= CACHE_LIMIT) {
        const oldest = cache.keys().next().value
        if (oldest !== undefined) cache.delete(oldest)
      }
      cache.set(cacheKey, dataUrl)
      pending.delete(cacheKey)
      return dataUrl
    })
    .catch((error: unknown) => {
      pending.delete(cacheKey)
      if (forceCutout && error instanceof CutoutSourceError) return fallbackImageUri('character')
      return forceCutout ? undefined : src
    })
  pending.set(cacheKey, job)
  return job
}

/**
 * React hook:JPEG/官方默认角色 RGB PNG → 抠图 dataURL;其余返回原 src。
 * jsdom 无真实 canvas:resolveCutoutUrl 自然失败降级,不阻塞渲染。
 */
export function useCutoutUrl(src: string | undefined, forceCutout = false): string | undefined {
  /* A forced stage cutout must not paint an opaque source for one frame while
     canvas processing runs; the scene background remains visible underneath. */
  const [resolved, setResolved] = useState<string | undefined>(forceCutout && shouldPrepareForcedStageCutout(src) ? undefined : src)
  useEffect(() => {
    /* RGBA WebP/GIF and reviewed transparent PNGs are already safe to layer.
       Do not send them through an async canvas pass: private character media
       otherwise spends the first paint as a 1px transparent placeholder and
       makes a valid protagonist appear to be missing. */
    const shouldPrepare = forceCutout ? shouldPrepareForcedStageCutout(src) : needsCutout(src)
    if (!src || !shouldPrepare || typeof document === 'undefined') {
      setResolved(src)
      return
    }
    let cancelled = false
    setResolved(undefined)
    void resolveCutoutUrl(src, forceCutout).then((url) => { if (!cancelled) setResolved(url) })
    return () => { cancelled = true }
  }, [src, forceCutout])
  return resolved
}

/** Ignore near-transparent antialiasing specks when locating the visible feet. */
export function transparentBottomRatio(pixels: Uint8ClampedArray, width: number, height: number): number {
  if (!width || !height) return 0
  for (let y = height - 1; y >= 0; y -= 1) {
    for (let x = 0; x < width; x += 1) {
      if (pixels[(y * width + x) * 4 + 3] > 32) return (height - y - 1) / height
    }
  }
  return 0
}

const measuredFeet = new WeakMap<HTMLImageElement, { src: string; ratio: number }>()

/** Home's contain image is bottom-aligned; compensate only its transparent pixels. */
export function alignStageAvatarFeet(image: HTMLImageElement): void {
  if (!image.closest('.sd-hero-scene') || !image.naturalWidth || !image.naturalHeight) return
  const src = image.currentSrc || image.src
  let bounds = measuredFeet.get(image)
  if (bounds?.src !== src) {
    let ratio = 0
    try {
      const canvas = document.createElement('canvas')
      // ponytail: a 512px alpha sample is sub-pixel at normal stage sizes.
      const scale = Math.min(1, 512 / Math.max(image.naturalWidth, image.naturalHeight))
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      const context = canvas.getContext('2d', { willReadFrequently: true })
      if (context) {
        context.drawImage(image, 0, 0, canvas.width, canvas.height)
        ratio = transparentBottomRatio(context.getImageData(0, 0, canvas.width, canvas.height).data, canvas.width, canvas.height)
      }
    } catch { /* Cross-origin/unsupported canvas: preserve CSS bottom alignment. */ }
    bounds = { src, ratio }
    measuredFeet.set(image, bounds)
  }
  const paintedHeight = Math.min(image.offsetHeight, image.offsetWidth * image.naturalHeight / image.naturalWidth)
  image.parentElement?.style.setProperty('--stage-avatar-transparent-bottom', `${paintedHeight * bounds.ratio}px`)
}

/* ── §四(2026-10-03):可见主体 alpha 包围盒测量 ──
   透明 PNG 外框≠可见主体:尺寸一律按 alpha bbox 的可见高度计算,
   不再按图片外框计算。测量结果按 src 缓存。 */
export type AlphaBox = {
  topRatio: number
  bottomRatio: number
  leftRatio: number
  rightRatio: number
  visibleHeightRatio: number
  visibleWidthRatio: number
}

const ALPHA_THRESHOLD = 16
const alphaBoxCache = new Map<string, AlphaBox | null>()

function computeAlphaBox(image: HTMLImageElement): AlphaBox | null {
  if (!image.naturalWidth || !image.naturalHeight) return null
  try {
    const canvas = document.createElement('canvas')
    const scale = Math.min(1, 512 / Math.max(image.naturalWidth, image.naturalHeight))
    canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
    canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) return null
    context.drawImage(image, 0, 0, canvas.width, canvas.height)
    const { data, width, height } = context.getImageData(0, 0, canvas.width, canvas.height)
    let top = height
    let bottom = -1
    let left = width
    let right = -1
    for (let y = 0; y < height; y += 1) {
      for (let x = 0; x < width; x += 1) {
        if (data[(y * width + x) * 4 + 3] > ALPHA_THRESHOLD) {
          if (y < top) top = y
          if (y > bottom) bottom = y
          if (x < left) left = x
          if (x > right) right = x
        }
      }
    }
    if (bottom < 0) return null // 全透明
    return {
      topRatio: top / height,
      bottomRatio: (height - 1 - bottom) / height,
      leftRatio: left / width,
      rightRatio: (width - 1 - right) / width,
      visibleHeightRatio: (bottom - top + 1) / height,
      visibleWidthRatio: (right - left + 1) / width,
    }
  } catch { /* 跨域/不支持 canvas:返回 null,调用方保留 CSS 尺寸 */
    return null
  }
}

export function measureAlphaBox(src: string): Promise<AlphaBox | null> {
  if (alphaBoxCache.has(src)) return Promise.resolve(alphaBoxCache.get(src) ?? null)
  return new Promise((resolve) => {
    const image = new Image()
    image.crossOrigin = 'anonymous'
    image.onload = () => {
      const box = computeAlphaBox(image)
      alphaBoxCache.set(src, box)
      resolve(box)
    }
    image.onerror = () => {
      alphaBoxCache.set(src, null)
      resolve(null)
    }
    image.src = src
  })
}
