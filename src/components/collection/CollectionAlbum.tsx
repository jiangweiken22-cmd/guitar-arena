/**
 * P6 & v8 统一《我的卡牌馆 · 纪念与荣誉典藏》视图。
 *
 * 既可由 `#collection` 独立挂载（完整保留原有导出签名与全部 11 项单元测试契约，
 * 并提供一键直达 200 张六大阵营战卡图鉴与 8 卡组牌器的统一入口），
 * 也可作为 `SpiritCardsHub` 第 4 分页（`embeddedInVault`）无缝内嵌展示，消除两套卡牌系统的重复感。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { ArrowLeft, ChevronRight, Sparkles, Star } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { FEATURE_FLAGS } from '../../config/feature-flags'
import { ApiError } from '../../lib/api/client'
import {
  fetchCollection,
  fetchCollectionCard,
  setCollectionCardFavorite,
  type CollectionCard,
  type CollectionOverview,
} from '../../lib/api/collection'
import { CardDetailDrawer } from './CardDetailDrawer'
import { CardImage, resolveCardMediaKind } from './CardImage'
import { CARD_TYPE_META, rarityLabel } from './collectionMeta'
import type { Progress } from '../../domain/progress'
import BitmapImage from '../BitmapImage'
import { CollectionDetailDrawer } from './CollectionDetailDrawer'
import { EGG_COLLECTION, INVENTORY_EGG_COLLECTION } from './eggCollection'
import './collection.css'

/** 网格单卡:图、名称、稀有度徽章、重复角标、标星。整卡是可开详情的按钮(≥44px)。 */
function CollectionCardTile({ card, onOpen }: { card: CollectionCard; onOpen: (card: CollectionCard) => void }) {
  const { t: c } = useTranslation('collection')
  const mediaKind = resolveCardMediaKind(card)
  return (
    <button
      type="button"
      className={`collection-card collection-card-${card.rarity}`}
      data-card-media-kind={mediaKind}
      aria-label={c('{{name}}，{{rarity}}卡，查看详情', { name: card.title, rarity: c(rarityLabel(card.rarity)) })}
      onClick={() => onOpen(card)}
    >
      <span className="collection-card-image" data-card-media-kind={mediaKind}>
        <CardImage card={card} />
        <span className={`collection-rarity-badge collection-rarity-${card.rarity}`}>{c(rarityLabel(card.rarity))}</span>
        {card.duplicateCount > 0 && (
          <span className="collection-dup-badge" role="img" aria-label={c('重复获得 {{count}} 次', { count: card.duplicateCount })}>
            ×{card.duplicateCount}
          </span>
        )}
        {card.isFavorite && (
          <span className="collection-card-star" role="img" aria-label={c('已标星')}>
            <Star size={16} fill="currentColor" aria-hidden="true" />
          </span>
        )}
      </span>
      <span className="collection-card-name">{card.title}</span>
    </button>
  )
}

export type CollectionAlbumProps = {
  progress?: Pick<Progress, 'claimedTreasures' | 'inventory'>
  onBack?: () => void
  onOpenSpiritCards?: () => void
  embeddedInVault?: boolean
}

export function CollectionAlbum({
  progress,
  onBack,
  onOpenSpiritCards,
  embeddedInVault = false,
}: CollectionAlbumProps = {}) {
  const { t: c, i18n } = useTranslation('collection')
  const english = Boolean((i18n.resolvedLanguage ?? i18n.language)?.startsWith('en'))
  const copy = (zh: string, en: string) => (english ? en : zh)

  const [overview, setOverview] = useState<CollectionOverview | null>(null)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [loadError, setLoadError] = useState<string | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [favoritePending, setFavoritePending] = useState(false)
  const [favoriteError, setFavoriteError] = useState<string | null>(null)
  const [selectedEgg, setSelectedEgg] = useState<{ name: string; src?: string; milestone?: number } | null>(null)
  const closeEgg = useCallback(() => setSelectedEgg(null), [])

  const load = useCallback(async () => {
    setLoadState('loading')
    setLoadError(null)
    try {
      setOverview(await fetchCollection())
      setLoadState('ready')
    } catch (error) {
      setLoadError(error instanceof ApiError ? error.message : null)
      setLoadState('error')
    }
  }, [])

  useEffect(() => {
    if (FEATURE_FLAGS['collection-cards-v1']) void load()
  }, [load])

  /** 用服务端返回的最新卡面覆盖本地(cards 与 groups 同步,stats.favorites 重算)。 */
  const applyCardUpdate = useCallback((updated: CollectionCard) => {
    setOverview((prev) => {
      if (!prev) return prev
      const patch = (list: CollectionCard[]) => list.map((card) => (card.id === updated.id ? updated : card))
      const cards = patch(prev.cards)
      const groups = Object.fromEntries(
        Object.entries(prev.groups).map(([type, list]) => [type, patch(list)]),
      ) as CollectionOverview['groups']
      return { ...prev, cards, groups, stats: { ...prev.stats, favorites: cards.filter((card) => card.isFavorite).length } }
    })
  }, [])

  const openCard = useCallback(
    (card: CollectionCard) => {
      setSelectedId(card.id)
      setFavoriteError(null)
      void fetchCollectionCard(card.id).then(applyCardUpdate).catch(() => undefined)
    },
    [applyCardUpdate],
  )

  const closeDrawer = useCallback(() => {
    setSelectedId(null)
    setFavoriteError(null)
  }, [])

  const toggleFavorite = useCallback(
    async (card: CollectionCard, next: boolean) => {
      if (favoritePending) return
      setFavoritePending(true)
      setFavoriteError(null)
      applyCardUpdate({ ...card, isFavorite: next })
      try {
        applyCardUpdate(await setCollectionCardFavorite(card.id, next))
      } catch (error) {
        applyCardUpdate(card)
        setFavoriteError(error instanceof ApiError ? error.message : c('星星没点上，请再试一次'))
      } finally {
        setFavoritePending(false)
      }
    },
    [favoritePending, applyCardUpdate, c],
  )

  const selectedCard = useMemo(
    () => overview?.cards.find((card) => card.id === selectedId) ?? null,
    [overview, selectedId],
  )

  if (!FEATURE_FLAGS['collection-cards-v1']) {
    return (
      <main className="collection-album" aria-label={c('卡牌收藏册')}>
        <p className="collection-flag-off">{c('卡牌收藏册正在准备中，先去练一会儿琴吧。')}</p>
      </main>
    )
  }

  const eggs = [
    ...EGG_COLLECTION.filter((egg) => progress?.claimedTreasures.includes(egg.milestone)),
    ...INVENTORY_EGG_COLLECTION.filter((egg) => progress?.inventory.includes(egg.id)),
  ]
  const stats = overview?.stats
  const legendaryCount = stats?.byRarity.legendary ?? 0
  const RETIRED_EMPTY_TYPES = new Set(['reaction', 'equipment', 'stage-prop', 'skill'])
  const activeCardTypes = CARD_TYPE_META.filter((meta) => meta.type !== 'knowledge')
  const primaryGroups = activeCardTypes.filter((meta) => {
    if (loadState !== 'ready') return false
    const groupCards = overview?.groups[meta.type] ?? []
    return groupCards.length > 0 || !RETIRED_EMPTY_TYPES.has(meta.type)
  })
  const secondaryEmptyGroups =
    loadState === 'ready'
      ? activeCardTypes.filter((meta) => {
          const groupCards = overview?.groups[meta.type] ?? []
          return groupCards.length === 0 && RETIRED_EMPTY_TYPES.has(meta.type)
        })
      : []

  const handleOpenSpiritVault = () => {
    if (onOpenSpiritCards) {
      onOpenSpiritCards()
      return
    }
    window.location.hash = '#spiritCards'
  }

  const renderGroupSection = (meta: (typeof CARD_TYPE_META)[number], compact = false) => {
    const groupCards = overview?.groups[meta.type] ?? []
    return (
      <section
        key={meta.type}
        className={`collection-group${compact ? ' collection-group-compact-empty' : ''}`}
        data-collection-group={meta.type}
        aria-label={c('{{type}}卡分组', { type: c(meta.label) })}
      >
        <header className="collection-group-head">
          <h2 className="collection-group-title">
            <span aria-hidden="true">{meta.icon}</span> {c(meta.label)}
          </h2>
          <span className="collection-group-count">
            {groupCards.length} {c('张')}
          </span>
        </header>
        {groupCards.length === 0 ? (
          <p className="collection-empty-hint">
            <span aria-hidden="true">🎁 </span>
            {c(meta.emptyHint)}
          </p>
        ) : (
          <div className="collection-grid">
            {groupCards.map((card) => (
              <CollectionCardTile key={card.id} card={card} onOpen={openCard} />
            ))}
          </div>
        )}
      </section>
    )
  }

  const WrapperTag = embeddedInVault ? 'section' : 'main'

  return (
    <WrapperTag className={`collection-album${embeddedInVault ? ' is-embedded-vault' : ''}`} aria-label={c('卡牌收藏册')}>
      {onBack && !embeddedInVault && (
        <button type="button" className="tcg-vault-back-link" onClick={onBack}>
          <ArrowLeft size={16} aria-hidden="true" />
          {copy('返回', 'Back')}
        </button>
      )}

      <header className="collection-header">
        {!embeddedInVault ? (
          <>
            <h1 className="collection-title">{c('我的收藏')}</h1>
            <p className="collection-subtitle">
              {copy(
                '我的卡牌馆 · 角色纪念典藏、装扮徽章与探险彩蛋统一收纳，点击任意藏品查看详情。',
                'My Card Vault · Commemorative cards, badges, and adventure eggs in one place.',
              )}
            </p>
            <div className="tcg-vault-merge-banner">
              <div className="tcg-vault-merge-copy">
                <b>
                  <Sparkles size={16} aria-hidden="true" />
                  {copy('我的卡牌馆 · 六大阵营战卡与出战组牌', 'My Card Vault · 6-Faction Battle Cards & Deck Builder')}
                </b>
                <span>
                  {copy(
                    '200 张手绘琴灵战卡、真实练琴技巧加成与 8 卡炉石出战卡组已整合至《我的卡牌馆》',
                    'Explore 200 illustrated Spirit Battle Cards, guitar skill buffs, and your 8-card battle deck.',
                  )}
                </span>
              </div>
              <button type="button" className="tcg-v8-btn-primary" onClick={handleOpenSpiritVault}>
                {copy('进入战卡图鉴与组牌器', 'Open Battle Cards & Deck')}
                <ChevronRight size={16} aria-hidden="true" />
              </button>
            </div>
          </>
        ) : (
          <div className="tcg-vault-embedded-head">
            <h2>{copy('🎖️ 纪念与荣誉典藏册', '🎖️ Commemorative & Honor Archive')}</h2>
            <p>
              {copy(
                '这里统一收纳你的角色纪念卡、装扮道具卡、技能纪念卡、标星最爱与探险彩蛋。',
                'All your character keepsakes, outfit cards, skill mementos, favorites, and adventure eggs.',
              )}
            </p>
          </div>
        )}

        {stats && (
          <ul className="collection-stats" aria-label={c('收集统计')}>
            <li className="collection-stat">
              {c('已收集')} <b>{stats.total}</b> {c('张')}
            </li>
            <li className="collection-stat collection-stat-legendary">
              {c('传说')} <b>{legendaryCount}</b> {c('张')}
            </li>
            <li className="collection-stat collection-stat-favorites">
              {c('最爱')} <b>{stats.favorites}</b> {c('张')}
            </li>
          </ul>
        )}
      </header>

      {loadState === 'loading' && (
        <p className="collection-loading" role="status">
          {c('正在打开你的收藏册……')}
        </p>
      )}
      {loadState === 'error' && (
        <div className="collection-load-error" role="alert">
          <p>{loadError ?? c('卡牌暂时打不开，请稍后再试')}</p>
          <button type="button" className="collection-retry-btn" onClick={() => void load()}>
            {c('再试一次')}
          </button>
        </div>
      )}
      {loadState === 'ready' && stats?.total === 0 && (
        <section className="collection-hero-empty" aria-label={c('收藏册空状态')}>
          <span className="collection-hero-icon" aria-hidden="true">
            🎁
          </span>
          <h2>{c('卡牌收藏还空着')}</h2>
          <p>{c('完成今天的练习打卡，打开宝箱，就能收集到第一张卡牌啦！')}</p>
        </section>
      )}

      {primaryGroups.map((meta) => renderGroupSection(meta, false))}

      <section className="collection-group" data-collection-group="egg" aria-label={c('彩蛋收藏')}>
        <header className="collection-group-head">
          <h2 className="collection-group-title">{c('冒险彩蛋')}</h2>
          <span className="collection-group-count">
            {c('已收集')} {eggs.length} / {EGG_COLLECTION.length + INVENTORY_EGG_COLLECTION.length}
          </span>
        </header>
        {eggs.length === 0 ? (
          <p className="collection-empty-hint">
            {c('还没有获得彩蛋。沿探险地图前进并打开宝箱，或在合成工坊收集材料合成。')}
          </p>
        ) : (
          <div className="collection-grid">
            {eggs.map((egg) => (
              <button
                key={egg.name}
                type="button"
                className="collection-card"
                data-card-media-kind="egg"
                aria-label={c('{{name}}，查看详情', { name: egg.name })}
                onClick={() => setSelectedEgg(egg)}
              >
                <span className="collection-card-image" data-card-media-kind="egg">
                  {egg.src ? (
                    <BitmapImage
                      className="collection-card-img"
                      data-card-media-kind="egg"
                      srcs={[egg.src, './brand-mark.png']}
                      alt=""
                      aria-hidden="true"
                    />
                  ) : (
                    <span className="collection-placeholder">
                      <span className="collection-placeholder-text">{c('暂无插图')}</span>
                    </span>
                  )}
                </span>
                <span className="collection-card-name">{egg.name}</span>
              </button>
            ))}
          </div>
        )}
      </section>

      {secondaryEmptyGroups.length > 0 && (
        <div className="collection-more-groups" aria-label={c('更多纪念分类')}>
          <p className="collection-more-groups-label">{c('更多纪念分类')}</p>
          <div className="collection-more-groups-grid">{secondaryEmptyGroups.map((meta) => renderGroupSection(meta, true))}</div>
        </div>
      )}

      {selectedEgg && (
        <CollectionDetailDrawer label={c('{{name}}详情', { name: selectedEgg.name })} onClose={closeEgg}>
          <div className="collection-drawer-image" data-card-media-kind="egg">
            {selectedEgg.src ? (
              <BitmapImage
                className="collection-drawer-img"
                data-card-media-kind="egg"
                srcs={[selectedEgg.src, './brand-mark.png']}
                alt={selectedEgg.name}
              />
            ) : (
              <span className="collection-placeholder collection-placeholder-large">
                <span className="collection-placeholder-text">{c('暂无插图')}</span>
              </span>
            )}
          </div>
          <div className="collection-drawer-body">
            <h2 className="collection-drawer-title">{selectedEgg.name}</h2>
            <p className="collection-drawer-desc">
              {selectedEgg.milestone != null ? c('第 {{stop}} 站宝箱已获得', { stop: selectedEgg.milestone }) : c('已获得')}
            </p>
          </div>
        </CollectionDetailDrawer>
      )}

      {selectedCard && (
        <CardDetailDrawer
          card={selectedCard}
          favoritePending={favoritePending}
          favoriteError={favoriteError}
          onToggleFavorite={(next) => void toggleFavorite(selectedCard, next)}
          onClose={closeDrawer}
        />
      )}
    </WrapperTag>
  )
}

export default CollectionAlbum
