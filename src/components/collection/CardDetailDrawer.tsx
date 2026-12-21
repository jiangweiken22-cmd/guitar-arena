/**
 * 卡牌详情抽屉（计划 §11 / 任务「卡牌详情抽屉:大图/描述/获得时间/稀有度/标星切换」）。
 *
 * - 移动端底部抽屉、桌面端居中弹层(见 collection.css);Esc / 点背板 / 关闭按钮均可关闭;
 * - 标星按钮 optimistic UI 由父组件驱动:pending 期间禁用防连点,失败文案由父组件传入;
 * - 重复获得说明如实写明「重复的卡牌已经变成积分啦」(对齐服务端重复转积分契约);
 * - 儿童安全文案:只陈述事实与鼓励,不制造收集焦虑。
 */

import { Star } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { CollectionDetailDrawer } from './CollectionDetailDrawer'

import type { CollectionCard } from '../../lib/api/collection'
import { CardImage } from './CardImage'
import { cardTypeLabel, formatObtainedAt, rarityLabel } from './collectionMeta'

export type CardDetailDrawerProps = {
  card: CollectionCard
  favoritePending: boolean
  favoriteError: string | null
  onToggleFavorite: (next: boolean) => void
  onClose: () => void
}

export function CardDetailDrawer({ card, favoritePending, favoriteError, onToggleFavorite, onClose }: CardDetailDrawerProps) {
  const { t: c, i18n } = useTranslation('collection')
  return (
    <CollectionDetailDrawer label={c('{{name}}卡牌详情', { name: card.title })} className={`collection-drawer-${card.rarity}`} onClose={onClose}>
        <div className="collection-drawer-image">
          <CardImage card={card} large />
          {card.duplicateCount > 0 && (
            <span className="collection-dup-badge collection-dup-badge-drawer" role="img" aria-label={c('重复获得 {{count}} 次', { count: card.duplicateCount })}>
              ×{card.duplicateCount}
            </span>
          )}
        </div>

        <div className="collection-drawer-body">
          <div className="collection-drawer-badges">
            <span className={`collection-rarity-badge collection-rarity-${card.rarity}`}>{c(rarityLabel(card.rarity))}</span>
            <span className="collection-type-chip">{c('{{type}}卡', { type: c(cardTypeLabel(card.type)) })}</span>
          </div>

          <h2 className="collection-drawer-title">{card.title}</h2>

          {card.description
            ? <p className="collection-drawer-desc">{card.description}</p>
            : <p className="collection-drawer-desc collection-drawer-desc-muted">{c('这张卡牌还没有介绍，先好好收藏它吧。')}</p>}

          <dl className="collection-drawer-facts">
            <div className="collection-drawer-fact">
              <dt>{c('获得时间')}</dt>
              <dd>{formatObtainedAt(card.obtainedAt, i18n.resolvedLanguage ?? i18n.language)}</dd>
            </div>
            {card.duplicateCount > 0 && (
              <div className="collection-drawer-fact">
                <dt>{c('重复获得')}</dt>
                <dd>{c('{{count}} 次，重复的卡牌已经变成积分啦', { count: card.duplicateCount })}</dd>
              </div>
            )}
          </dl>

          <button
            type="button"
            className={`collection-fav-toggle${card.isFavorite ? ' is-favorite' : ''}`}
            aria-pressed={card.isFavorite}
            disabled={favoritePending}
            onClick={() => onToggleFavorite(!card.isFavorite)}
          >
            <Star size={20} fill={card.isFavorite ? 'currentColor' : 'none'} aria-hidden="true" />
            {c(card.isFavorite ? '取消标星' : '标星收藏')}
          </button>
          {favoriteError && <p className="collection-fav-error" role="alert">{favoriteError}</p>}
        </div>
    </CollectionDetailDrawer>
  )
}

export default CardDetailDrawer
