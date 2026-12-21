import { useEffect, useState } from 'react'

export interface SourceScoreImagePreviewProps {
  /** A persisted Blob or a parent-owned URL for the originally uploaded score. */
  sourceImage?: Blob | string
  alt?: string
}

/** Original score reference for side-by-side review; generated Blob URLs are released on change. */
export function SourceScoreImagePreview({ sourceImage, alt = '上传的原始乐谱' }: SourceScoreImagePreviewProps) {
  const [url, setUrl] = useState<string>()

  useEffect(() => {
    if (typeof sourceImage === 'string') { setUrl(sourceImage); return }
    if (!sourceImage) { setUrl(undefined); return }
    if (typeof URL.createObjectURL !== 'function') { setUrl(undefined); return }

    const objectUrl = URL.createObjectURL(sourceImage)
    setUrl(objectUrl)
    return () => URL.revokeObjectURL?.(objectUrl)
  }, [sourceImage])

  return <section className="source-score-preview" aria-labelledby="source-score-image-title">
    <h2 id="source-score-image-title">原始乐谱</h2>
    {url ? <img className="source-score-preview-img" src={url} alt={alt} loading="lazy" /> : <p className="source-score-preview-empty" role="status">{sourceImage ? '当前环境无法本地预览原始乐谱' : '尚未提供原始乐谱图片'}</p>}
  </section>
}
