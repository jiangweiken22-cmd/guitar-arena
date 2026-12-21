import { useEffect, useState } from 'react'
import './daily-knowledge-card.css'
import type { DailyKnowledgeSourceReference } from '../../lib/api/dailyKnowledgeCards'
import { KnowledgeSources } from './KnowledgeSources'

export type DailyKnowledgeLocale = 'zh-CN' | 'en'

export type DailyKnowledgeCardCopy = {
  title: string
  fact: string
  practiceTip: string
  imageAlt: string
  category?: string
  source?: string
  sourceReferences?: DailyKnowledgeSourceReference[]
  unavailable?: boolean
}

/** Preserve the complete 9:16 artwork; localized copy and actions follow outside it. */
export function DailyKnowledgeCard({
  illustrationSrc,
  locale,
  copy,
  loading = false,
  favorite = false,
  favoritePending = false,
  favoriteLabel,
  favoritedLabel,
  onToggleFavorite,
  onOpenCollection,
  collectionLabel,
  characters = [],
  onRetry,
  retryPending = false,
  retryLabel,
  retryingLabel,
  unavailableLabel,
}: {
  illustrationSrc: string | null
  locale: DailyKnowledgeLocale
  copy: Record<DailyKnowledgeLocale, DailyKnowledgeCardCopy>
  loading?: boolean
  favorite?: boolean
  favoritePending?: boolean
  favoriteLabel?: string
  favoritedLabel?: string
  onToggleFavorite?: () => void
  onOpenCollection?: () => void
  collectionLabel?: string
  characters?: string[]
  onRetry?: () => void
  retryPending?: boolean
  retryLabel?: string
  retryingLabel?: string
  unavailableLabel?: string
}) {
  const [imageFailed, setImageFailed] = useState(false)
  const text = copy[locale]

  useEffect(() => setImageFailed(false), [illustrationSrc])

  return (
    <section className="daily-knowledge-card" aria-label={locale === 'zh-CN' ? '每日知识卡' : 'Daily knowledge card'}>
      <figure className="daily-knowledge-card-art" data-aspect-ratio="9:16">
        {illustrationSrc && !imageFailed && !loading ? (
          <img
            className="daily-knowledge-card-image"
            src={illustrationSrc}
            alt={text.imageAlt}
            width={1152}
            height={2048}
            loading="lazy"
            onError={() => setImageFailed(true)}
          />
        ) : (
          <div className="daily-knowledge-card-art-placeholder" role="status">
            <span aria-hidden="true">{loading ? '✦' : '🎨'}</span>
            <span>{loading
              ? (locale === 'zh-CN' ? '正在准备今日插画…' : 'Preparing today’s illustration…')
              : (unavailableLabel ?? (locale === 'zh-CN' ? '插画暂时无法显示' : 'Illustration is unavailable'))}</span>
          </div>
        )}
      </figure>

      <div
        className="daily-knowledge-card-copy"
        role="region"
        aria-label={locale === 'zh-CN' ? '知识卡文字内容' : 'Knowledge card text'}
        data-copy-placement="outside-illustration"
      >
        <p className="daily-knowledge-card-eyebrow">
          <span aria-hidden="true">✦</span>
          {text.category ?? (locale === 'zh-CN' ? '今日吉他小知识' : 'Guitar fact of the day')}
        </p>
        {text.unavailable
          ? <p className="daily-knowledge-card-translation-unavailable" role="status">{locale === 'zh-CN' ? '英文内容暂时无法显示，请切换为中文阅读。' : 'English content is temporarily unavailable. Switch to Chinese to read this card.'}</p>
          : <>
            <h2>{text.title}</h2>
            <p className="daily-knowledge-card-fact">{text.fact}</p>
            {text.practiceTip && <p className="daily-knowledge-card-tip"><strong>{locale === 'zh-CN' ? '练习提示：' : 'Practice tip: '}</strong>{text.practiceTip}</p>}
          </>}
        <KnowledgeSources references={text.sourceReferences} categoryNote={text.unavailable ? undefined : text.source} locale={locale} />
        {!text.unavailable && characters.length > 0 && <p className="daily-knowledge-card-cast">{locale === 'zh-CN' ? '本次冒险：' : 'Cast: '}{characters.join(' · ')}</p>}
        {(onToggleFavorite || onOpenCollection || onRetry) && <div className="daily-knowledge-card-actions">
          {onRetry && <button type="button" className="daily-knowledge-card-primary" disabled={retryPending} onClick={onRetry}>{retryPending ? retryingLabel : retryLabel}</button>}
          {onToggleFavorite && <button type="button" className="daily-knowledge-card-favorite" aria-pressed={favorite} disabled={favoritePending} onClick={onToggleFavorite}>{favorite ? favoritedLabel : favoriteLabel}</button>}
          {onOpenCollection && <button type="button" className="daily-knowledge-card-collection" onClick={onOpenCollection}>{collectionLabel ?? (locale === 'zh-CN' ? '在知识卡册中回顾' : 'View in your collection')}</button>}
        </div>}
      </div>
    </section>
  )
}

export default DailyKnowledgeCard
