/**
 * 抠图 <img>:JPEG(MiniMax 降级素材,纯色背景)经 canvas 抠图后显示;
 * webp/静态素材原样直出。普通图片处理中先显示原图,强制舞台图等待透明结果;
 * 抠好自动替换,失败回退到安全占位,绝不破图。
 */

import { useState, type ImgHTMLAttributes, type SyntheticEvent } from 'react'
import { useCutoutUrl } from '../lib/alphaCutout'
import { applyImageFallback, fallbackImageUri, type ImageFallbackKind } from '../lib/imageFallback'

/* One transparent pixel keeps the <img> node stable while a forced hero
   cutout is being prepared. It is never shown: the pending CSS hides it. */
const CUTOUT_PENDING_PIXEL = 'data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///ywAAAAAAQABAAACAUwAOw=='

export type CutoutImageProps = ImgHTMLAttributes<HTMLImageElement> & {
  /** 叠加在场景上的角色必须使用透明中性 fallback，图标等内容图仍用全局兜底。 */
  fallbackKind?: ImageFallbackKind
  /** Homepage hero characters must be alpha-safe before their first paint. */
  forceCutout?: boolean
}

export function CutoutImage({ src, onError, fallbackKind = 'content', forceCutout = false, ...rest }: CutoutImageProps) {
  const source = typeof src === 'string' ? src : undefined
  const resolved = useCutoutUrl(source, forceCutout)
  /* A forced stage image stays hidden while an alpha-safe cutout is pending.
     If the private URL itself fails, the old DOM-only fallback changed src but
     left data-cutout-pending=true, so CSS kept the replacement invisible. Keep
     the failure tied to its source and paint the safe character fallback. */
  const [failedSource, setFailedSource] = useState<string | undefined>()
  const failed = failedSource !== undefined && failedSource === source
  const handleError = (event: SyntheticEvent<HTMLImageElement>) => {
    const previousSrc = event.currentTarget.src
    const failedUrl = event.currentTarget.currentSrc || previousSrc
    onError?.(event)
    /* A callback that replaces src owns that recovery; do not overwrite it.
       Pending-pixel errors likewise leave the source and pending state intact. */
    if (failedUrl === CUTOUT_PENDING_PIXEL || event.currentTarget.src !== previousSrc) return
    if (source) setFailedSource(source)
    applyImageFallback(event.currentTarget, fallbackKind)
  }
  const renderedSrc = failed
    ? fallbackImageUri(fallbackKind)
    : resolved ?? (forceCutout && source ? CUTOUT_PENDING_PIXEL : undefined)
  return <img {...rest} src={renderedSrc} data-image-fallback={fallbackKind} data-image-fallback-chain="pending" data-cutout-pending={forceCutout && !resolved && !failed ? 'true' : undefined} onError={handleError} />
}

export default CutoutImage
