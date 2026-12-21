/**
 * 全局图片加载失败兜底(规格 P11 验收:图片加载失败有 fallback)。
 * resolveAssetUrl 管的是「生成未完成时用兜底 URL」;本模块管的是「URL 本身加载失败」
 * (文件缺失/网络错误/部署路径不对)。不同资源类型使用不同尺寸/语义的内联 SVG，
 * 避免把方形通用占位图拉伸成登录或首页的整块主视觉。
 * data URI 不会再次触发加载失败;dataset 标记防重复处理。
 */

export type ImageFallbackKind = 'content' | 'scene' | 'character'

const FALLBACK_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200">
  <rect width="200" height="200" rx="16" fill="#efe9da"/>
  <text x="100" y="92" text-anchor="middle" font-size="52" fill="#8a8fb0">♪</text>
  <text x="100" y="134" text-anchor="middle" font-size="17" fill="#8a8fb0">图片走丢了</text>
</svg>`

/* 主视觉 fallback 保持自己的宽高比；角色 fallback 透明，适合叠在场景上。 */
const FALLBACK_SCENE_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1600 900">
  <defs><linearGradient id="bg" x1="0" y1="0" x2="0" y2="1"><stop stop-color="#f8f1e5"/><stop offset="1" stop-color="#e6d8c4"/></linearGradient></defs>
  <rect width="1600" height="900" fill="url(#bg)"/>
  <rect x="180" y="125" width="430" height="330" rx="24" fill="#dce8e4" stroke="#fffaf0" stroke-width="24"/>
  <path d="M395 125v330M180 290h430" stroke="#fffaf0" stroke-width="18"/>
  <rect x="900" y="170" width="360" height="24" rx="12" fill="#c8b49d"/><rect x="960" y="194" width="18" height="120" fill="#c8b49d"/><rect x="1180" y="194" width="18" height="120" fill="#c8b49d"/>
  <path d="M0 690h1600v210H0z" fill="#d6c0a1"/><path d="M0 690h1600" stroke="#bda17d" stroke-width="12"/>
  <circle cx="800" cy="360" r="70" fill="#f0c98d" opacity=".34"/>
</svg>`
const FALLBACK_CHARACTER_SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 520">
  <circle cx="200" cy="132" r="78" fill="#d7d0c5"/><path d="M92 478c8-112 58-174 108-174s100 62 108 174" fill="#b7b0aa"/>
  <circle cx="170" cy="130" r="8" fill="#6f6a66"/><circle cx="230" cy="130" r="8" fill="#6f6a66"/><path d="M174 168q26 20 52 0" fill="none" stroke="#6f6a66" stroke-width="8" stroke-linecap="round"/>
</svg>`

const toDataUri = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`

export const FALLBACK_IMAGE_URI = toDataUri(FALLBACK_SVG)
export const FALLBACK_SCENE_IMAGE_URI = toDataUri(FALLBACK_SCENE_SVG)
export const FALLBACK_CHARACTER_IMAGE_URI = toDataUri(FALLBACK_CHARACTER_SVG)

const APPLIED_FLAG = 'fallbackApplied'

export function fallbackImageUri(kind: ImageFallbackKind = 'content'): string {
  if (kind === 'scene') return FALLBACK_SCENE_IMAGE_URI
  if (kind === 'character') return FALLBACK_CHARACTER_IMAGE_URI
  return FALLBACK_IMAGE_URI
}

/** 给单张图应用按资源类型兜底;返回是否发生了替换。 */
export function applyImageFallback(img: HTMLImageElement, kind?: ImageFallbackKind): boolean {
  if (img.dataset[APPLIED_FLAG] === '1') return false
  img.dataset[APPLIED_FLAG] = '1'
  const resolvedKind = kind ?? (img.dataset.imageFallback as ImageFallbackKind | undefined) ?? 'content'
  img.src = fallbackImageUri(resolvedKind)
  return true
}

/** picture 的响应式 source 也会决定最终加载的图，统一清理而不残留旧视口资源。 */
export function applyPictureImageFallback(img: HTMLImageElement, kind?: ImageFallbackKind): void {
  img.closest('picture')?.querySelectorAll('source').forEach((source) => source.remove())
  applyImageFallback(img, kind)
}

/** 安装全局兜底(capture 阶段,img 的 error 不冒泡,必须捕获)。调用一次即可。 */
export function installImageFallback(doc: Document = document): void {
  doc.addEventListener('error', (event) => {
    const target = event.target
    if (target instanceof HTMLImageElement && target.dataset.imageFallbackChain !== 'pending') applyPictureImageFallback(target)
  }, true)
}
