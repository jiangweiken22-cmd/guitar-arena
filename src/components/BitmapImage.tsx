/**
 * 位图回退链 <img>：srcs 首项为主图，加载失败（onError）逐级降级到下一项；
 * 链尾必须是已确认存在的通用位图（见 domain/assetLibrary.ts）。
 * 若链尾仍加载失败，交由全局 installImageFallback 的「图片走丢了」占位收尾。
 * 绝不显示破图，也绝不回退到代码绘制的假图。
 */

import { useLayoutEffect, useRef, useState, type ImgHTMLAttributes } from 'react'

export type BitmapImageProps = Omit<ImgHTMLAttributes<HTMLImageElement>, 'src'> & {
  /** 位图回退链：首项主图，后续为逐级降级位图。 */
  srcs: readonly string[]
}

export function BitmapImage({ srcs, onError, ...rest }: BitmapImageProps) {
  const [index, setIndex] = useState(0)
  const imageRef = useRef<HTMLImageElement>(null)
  const chainKey = srcs.join('|')
  const [previousChainKey, setPreviousChainKey] = useState(chainKey)
  /* 换链（换道具/换阶段）时在当次渲染从链首开始，不串扰上一张图的失败记录 */
  if (previousChainKey !== chainKey) {
    setPreviousChainKey(chainKey)
    setIndex(0)
  }
  const safeIndex = Math.min(index, srcs.length - 1)
  const sourceKey = srcs[safeIndex] ?? ''
  useLayoutEffect(() => {
    /* A new candidate may reuse the same DOM node as the old failed chain. */
    const image = imageRef.current
    if (image) delete image.dataset.fallbackApplied
  }, [sourceKey])
  return (
    <img
      {...rest}
      key={chainKey}
      ref={imageRef}
      src={srcs[safeIndex]}
      data-image-fallback-chain={safeIndex < srcs.length - 1 ? 'pending' : undefined}
      onError={(event) => {
        if (safeIndex < srcs.length - 1) setIndex(safeIndex + 1)
        onError?.(event)
      }}
    />
  )
}

export default BitmapImage
