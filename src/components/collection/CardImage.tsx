/**
 * 卡牌插图（收藏册网格与详情抽屉共用）。
 *
 * 诚实边界(计划 §1):
 * - 只有 imageStatus==='ready' 且有可用资源路径时才出图；pending/generating/failed
 *   一律显示「素材生成中」占位；
 * - 公开静态路径（/assets/... 或 ./assets/...）绝不经过 mediaAssetUrl() 拼成 /media/；
 *   若 sourceId 为 spirit:spirit-XXX 且前端精灵图鉴存在最新立绘，优先取最新立绘并保留
 *   imageAssetPath 作为回退候选；
 * - 全部候选均加载失败时切换优雅的「🖌️ 插画准备中」占位，并设置
 *   data-image-fallback-chain="pending" 彻底阻止全局「图片走丢了」断图占位。
 */

import { useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import type { CollectionCard } from '../../lib/api/collection'
import { mediaAssetUrl } from '../../lib/assets/serverTasks'
import { spiritPortraitById } from '../spirit/SpiritCardFace'

function normalizePublicAssetPath(raw: string): string {
  const trimmed = raw.trim()
  if (trimmed.startsWith('/assets/')) return `.${trimmed}`
  return trimmed
}

/** 按优先级解析卡牌插图候选 URL 列表（去重）。 */
export function resolveCollectionImageCandidates(card: CollectionCard): string[] {
  if (card.imageStatus !== 'ready') return []

  const candidates: string[] = []
  const pushUnique = (url: string | null | undefined) => {
    if (!url) return
    if (!candidates.includes(url)) candidates.push(url)
  }

  // 1. 若 sourceId 为 spirit:spirit-XXX，优先取当前版本公开立绘
  const spiritMatch = /^spirit:(spirit-\d+)$/.exec((card.sourceId ?? '').trim())
  if (spiritMatch) {
    pushUnique(spiritPortraitById(spiritMatch[1]))
  }

  // 2. 处理服务端保存的 imageAssetPath
  const raw = card.imageAssetPath?.trim()
  if (raw) {
    if (raw.startsWith('/assets/') || raw.startsWith('./assets/')) {
      pushUnique(normalizePublicAssetPath(raw))
    } else if (
      raw.startsWith('/media/') ||
      raw.startsWith('http://') ||
      raw.startsWith('https://') ||
      raw.startsWith('data:')
    ) {
      pushUnique(raw)
    } else {
      pushUnique(mediaAssetUrl(raw))
    }
  }

  return candidates
}

export type CardMediaKind = 'spirit' | 'egg' | 'knowledge'

/** 识别卡牌插画媒资类别，用于收藏册差异化融底与裁切策略。 */
export function resolveCardMediaKind(
  card: Pick<CollectionCard, 'type' | 'sourceId' | 'imageAssetPath'>,
  resolvedSrc?: string | null,
): CardMediaKind | undefined {
  const sourceId = (card.sourceId ?? '').trim()
  const rawPath = (card.imageAssetPath ?? '').trim()
  const candidate = (resolvedSrc ?? '').trim()

  if (
    sourceId.startsWith('spirit:') ||
    /(?:spirit-portrait-|spirit-cards-v1)/.test(candidate) ||
    /(?:spirit-portrait-|spirit-cards-v1)/.test(rawPath)
  ) {
    return 'spirit'
  }

  if (
    sourceId.startsWith('egg:') ||
    sourceId.startsWith('egg-') ||
    /(?:^|\/)egg-[a-z0-9-]+/i.test(candidate) ||
    /(?:^|\/)egg-[a-z0-9-]+/i.test(rawPath)
  ) {
    return 'egg'
  }

  if (
    card.type === 'knowledge' ||
    sourceId.startsWith('daily-card:') ||
    sourceId.startsWith('knowledge:') ||
    /daily-(?:knowledge-)?cards?/.test(candidate) ||
    /daily-(?:knowledge-)?cards?/.test(rawPath)
  ) {
    return 'knowledge'
  }

  return undefined
}

/** 返回首选卡牌插图地址；不可用时返回 null。 */
export function resolveCollectionImageSrc(card: CollectionCard): string | null {
  return resolveCollectionImageCandidates(card)[0] ?? null
}

export function CardImage({ card, large = false }: { card: CollectionCard; large?: boolean }) {
  const { t: c } = useTranslation('collection')
  const candidates = useMemo(
    () => resolveCollectionImageCandidates(card),
    [card.imageStatus, card.sourceId, card.imageAssetPath],
  )
  const [candidateIndex, setCandidateIndex] = useState(0)
  const [loadFailed, setLoadFailed] = useState(false)

  useEffect(() => {
    setCandidateIndex(0)
    setLoadFailed(false)
  }, [card.id, card.imageStatus, card.sourceId, card.imageAssetPath])

  const currentSrc = candidates[candidateIndex] ?? null
  const mediaKind = resolveCardMediaKind(card, currentSrc)

  if (card.imageStatus === 'ready' && currentSrc && !loadFailed) {
    return (
      <img
        className={large ? 'collection-drawer-img' : 'collection-card-img'}
        src={currentSrc}
        alt={c('{{name}}卡牌插图', { name: card.title })}
        loading={large ? undefined : 'lazy'}
        data-card-media-kind={mediaKind}
        data-image-fallback-chain="pending"
        onError={() => {
          if (candidateIndex + 1 < candidates.length) {
            setCandidateIndex((index) => index + 1)
          } else {
            setLoadFailed(true)
          }
        }}
      />
    )
  }

  const placeholderLabel = loadFailed
    ? c('插画准备中')
    : c(card.imageStatus === 'failed' ? '素材生成中，稍后回来看看' : '素材生成中')

  return (
    <span
      className={`collection-placeholder${large ? ' collection-placeholder-large' : ''}`}
      role="img"
      aria-label={placeholderLabel}
    >
      <span className="collection-placeholder-icon" aria-hidden="true">🖌️</span>
      <span className="collection-placeholder-text">{placeholderLabel}</span>
    </span>
  )
}

export default CardImage
