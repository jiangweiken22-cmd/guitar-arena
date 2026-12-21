import { useCallback, useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError } from '../../lib/api/client'
import {
  dailyKnowledgeCardImageUrl,
  fetchDailyKnowledgeCardById,
  generateDailyKnowledgeCard,
  listDailyKnowledgeCards,
  setDailyKnowledgeCardFavorite,
  translateDailyKnowledgeCard,
  type DailyKnowledgeCardView,
} from '../../lib/api/dailyKnowledgeCards'
import { useDailyKnowledgeAccount } from './useDailyKnowledgeAccount'
import DailyKnowledgeCard, { type DailyKnowledgeCardCopy, type DailyKnowledgeLocale } from './DailyKnowledgeCard'
import { CollectionDetailDrawer } from '../collection/CollectionDetailDrawer'
import { BookOpen } from 'lucide-react'
import './daily-knowledge-card.css'

function historyCopy(card: DailyKnowledgeCardView): Record<DailyKnowledgeLocale, DailyKnowledgeCardCopy> {
  const english = card.topic.translations?.en
  const englishReady = Boolean(english?.sourceHash && english.title && (english.childFriendlyExplanation || english.verifiedFact) && english.sourceNote
    && (![2, 3].includes(card.topic.copyVersion ?? 0) || english.practiceTip))
  return {
    'zh-CN': {
      title: card.topic.title,
      fact: card.topic.childFriendlyExplanation,
      practiceTip: card.topic.practiceTip ?? card.topic.safeExamples?.[0] ?? '',
      imageAlt: `${card.topic.title}插画`,
      category: '今日吉他小知识',
      source: card.topic.sourceNote,
      sourceReferences: card.topic.sourceReferences,
    },
    en: {
      title: english?.title ?? '',
      fact: english?.childFriendlyExplanation ?? english?.verifiedFact ?? '',
      practiceTip: english?.practiceTip ?? '',
      imageAlt: englishReady ? `${english?.title} illustration` : 'Daily guitar knowledge card illustration',
      category: 'Guitar fact of the day',
      source: englishReady ? english?.sourceNote : undefined,
      sourceReferences: card.topic.sourceReferences,
      unavailable: !englishReady,
    },
  }
}

export function DailyKnowledgeCardHistory({ embedded = false }: { embedded?: boolean } = {}) {
  const { i18n, t } = useTranslation()
  const locale: DailyKnowledgeLocale = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'zh-CN'
  const { username, stillCurrent, sessionMatches } = useDailyKnowledgeAccount()
  const [cards, setCards] = useState<DailyKnowledgeCardView[]>([])
  const [owner, setOwner] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [favoritePendingId, setFavoritePendingId] = useState<string | null>(null)
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [dateFilter, setDateFilter] = useState('all')
  const [topicFilter, setTopicFilter] = useState('all')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [failedThumbIds, setFailedThumbIds] = useState<Record<string, true>>({})
  const closeDrawer = useCallback(() => setSelectedId(null), [])
  useEffect(() => { setSelectedId(null); setFailedThumbIds({}) }, [username])

  const load = useCallback(async () => {
    if (!sessionMatches) return
    setLoading(true)
    setError(null)
    setCards([])
    try {
      const next = await listDailyKnowledgeCards({ limit: 50 })
      if (!stillCurrent()) return
      setCards(next)
      setOwner(username)
    } catch (reason) {
      if (stillCurrent()) {
        setOwner(username)
        setError(reason instanceof ApiError ? reason.message : t('dailyCard.failed'))
      }
    } finally {
      if (stillCurrent()) setLoading(false)
    }
  }, [sessionMatches, stillCurrent, t, username])

  useEffect(() => { void load() }, [load])

  useEffect(() => {
    if (locale !== 'en') return
    let cancelled = false
    const untranslated = cards.filter((card) => card.generationAvailability?.enabled !== false && !card.topic.translations?.en)
    void Promise.all(untranslated.map((card) => translateDailyKnowledgeCard(card.id).catch(() => null)))
      .then((results) => {
        if (cancelled || !stillCurrent()) return
        const updates = new Map(results.filter((result): result is NonNullable<typeof result> => result !== null).map((result) => [result.card.id, result.card]))
        if (updates.size) setCards((current) => current.map((card) => updates.get(card.id) ?? card))
      })
    return () => { cancelled = true }
  }, [cards, locale, stillCurrent])

  useEffect(() => {
    if (!cards.some((card) => card.generationAvailability?.enabled !== false && card.qualification?.status !== 'pending' && (card.status === 'queued' || card.status === 'generating'))) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      const pending = cards.filter((card) => card.generationAvailability?.enabled !== false && card.qualification?.status !== 'pending' && (card.status === 'queued' || card.status === 'generating'))
      void Promise.all(pending.map((card) => fetchDailyKnowledgeCardById(card.id).catch(() => null)))
        .then((results) => {
          if (cancelled || !stillCurrent()) return
          const updates = new Map(results.filter((card): card is DailyKnowledgeCardView => card !== null).map((card) => [card.id, card]))
          setCards((current) => current.map((card) => updates.get(card.id) ?? card))
        })
    }, 2500)
    return () => { cancelled = true; window.clearTimeout(timer) }
  }, [cards, stillCurrent])

  const dates = [...new Set(cards.map((card) => card.date))].sort((a, b) => b.localeCompare(a))
  const topics = [...new Map(cards.map((card) => [card.topic.id, card.topic])).values()]
    .sort((a, b) => (locale === 'en' ? a.translations?.en?.title ?? a.id : a.title)
      .localeCompare(locale === 'en' ? b.translations?.en?.title ?? b.id : b.title, locale))
  const visibleCards = cards.filter((card) =>
    (dateFilter === 'all' || card.date === dateFilter) &&
    (topicFilter === 'all' || card.topic.id === topicFilter),
  )

  const toggleFavorite = async (card: DailyKnowledgeCardView) => {
    if (favoritePendingId || !stillCurrent()) return
    const favorite = !card.isFavorite
    setFavoritePendingId(card.id)
    setCards((current) => current.map((item) => item.id === card.id ? { ...item, isFavorite: favorite } : item))
    try {
      const updated = await setDailyKnowledgeCardFavorite(card.id, favorite)
      if (stillCurrent()) setCards((current) => current.map((item) => item.id === card.id ? updated : item))
    } catch (reason) {
      if (stillCurrent()) {
        setCards((current) => current.map((item) => item.id === card.id ? { ...item, isFavorite: card.isFavorite } : item))
        setError(reason instanceof ApiError ? reason.message : t('dailyCard.failed'))
      }
    } finally {
      if (stillCurrent()) setFavoritePendingId(null)
    }
  }

  const retry = async (card: DailyKnowledgeCardView) => {
    if (retryingId || !stillCurrent()) return
    setRetryingId(card.id)
    setError(null)
    try {
      const result = await generateDailyKnowledgeCard(card.id)
      if (stillCurrent()) setCards((current) => current.map((item) => item.id === card.id ? result.card : item))
    } catch (reason) {
      if (reason instanceof ApiError && (reason.status === 409 || reason.status === 503)) {
        try {
          const next = await fetchDailyKnowledgeCardById(card.id)
          if (stillCurrent()) setCards((current) => current.map((item) => item.id === card.id ? next : item))
        } catch (pollError) {
          if (stillCurrent()) setError(pollError instanceof ApiError ? pollError.message : t('dailyCard.failed'))
        }
      } else if (stillCurrent()) setError(reason instanceof ApiError ? reason.message : t('dailyCard.failed'))
    } finally {
      if (stillCurrent()) setRetryingId(null)
    }
  }

  const renderCard = (card: DailyKnowledgeCardView) => {
    const bilingualCopy = historyCopy(card)
    const qualificationPending = card.qualification?.status === 'pending'
    const generationNotOpen = card.status !== 'ready' && card.generationAvailability?.enabled === false
    const active = !qualificationPending && !generationNotOpen && (card.status === 'queued' || card.status === 'generating')
    return <article className="daily-knowledge-history-card" key={card.id}>
      <DailyKnowledgeCard
        illustrationSrc={card.status === 'ready' && card.width === 1152 && card.height === 2048 ? dailyKnowledgeCardImageUrl(card.id) : null}
        locale={locale}
        copy={bilingualCopy}
        loading={active}
        unavailableLabel={generationNotOpen ? t('dailyCard.notOpenArtwork') : undefined}
        favorite={card.isFavorite}
        favoritePending={favoritePendingId === card.id}
        favoriteLabel={t('dailyCard.favorite')}
        favoritedLabel={t('dailyCard.favorited')}
        onToggleFavorite={() => void toggleFavorite(card)}
        onRetry={!qualificationPending && !generationNotOpen && (card.status === 'failed' || card.status === 'queued') ? () => void retry(card) : undefined}
        retryPending={retryingId === card.id}
        retryLabel={t(card.status === 'queued' ? 'dailyCard.generate' : 'dailyCard.retry')}
        retryingLabel={t('dailyCard.queued')}
        characters={locale === 'en'
          ? (bilingualCopy.en.unavailable ? [] : (card.topic.translations?.en?.characterNames ?? []))
          : card.characters.map((character) => character.name)}
      />
      <div className="daily-knowledge-history-meta">
        <time dateTime={card.date}>{card.date}</time>
        {qualificationPending && <span role="status">{t('dailyCard.qualificationPending')}</span>}
        {active && <span role="status">{t('dailyCard.queued')}</span>}
        {!qualificationPending && generationNotOpen && <span role="status">{t('dailyCard.notOpen')}</span>}
        {!qualificationPending && !generationNotOpen && card.status === 'failed' && <span>{t('dailyCard.failed')}</span>}
      </div>
    </article>
  }
  const selectedCard = cards.find((card) => card.id === selectedId)

  if (!sessionMatches || owner !== username) return <section className="daily-knowledge-history" aria-busy="true"><p role="status">{t('dailyCard.queued')}</p></section>

  return (
    <section className="daily-knowledge-history" aria-label={t('dailyCard.history')}>
      <header className="daily-knowledge-history-head">
        {!embedded && <h2>{t('dailyCard.history')}</h2>}
        {embedded && !loading && !error && <span className="collection-group-count">{locale === 'en' ? `${cards.length} collected` : `已收集 ${cards.length} 张`}</span>}
        <button type="button" className="daily-knowledge-card-secondary" onClick={() => void load()} disabled={loading}>{locale === 'en' ? 'Refresh' : '刷新'}</button>
      </header>
      <div className="daily-knowledge-history-filters" role="group" aria-label={locale === 'en' ? 'Filter knowledge cards' : '筛选知识卡'}>
        <label>
          <span>{locale === 'en' ? 'Date' : '日期'}</span>
          <select aria-label={locale === 'en' ? 'Filter by date' : '按日期筛选'} value={dateFilter} onChange={(event) => setDateFilter(event.target.value)}>
            <option value="all">{locale === 'en' ? 'All dates' : '全部日期'}</option>
            {dates.map((date) => <option key={date} value={date}>{date}</option>)}
          </select>
        </label>
        <label>
          <span>{locale === 'en' ? 'Topic' : '主题'}</span>
          <select aria-label={locale === 'en' ? 'Filter by topic' : '按主题筛选'} value={topicFilter} onChange={(event) => setTopicFilter(event.target.value)}>
            <option value="all">{locale === 'en' ? 'All topics' : '全部主题'}</option>
            {topics.map((topic, index) => <option key={topic.id} value={topic.id}>{locale === 'en' ? topic.translations?.en?.title ?? `Topic ${index + 1} (translation unavailable)` : topic.title}</option>)}
          </select>
        </label>
      </div>
      {loading && <p role="status">{t('dailyCard.queued')}</p>}
      {error && !(embedded && selectedCard) && <p className="daily-knowledge-card-error" role="alert">{error}<button type="button" onClick={() => void load()}>{locale === 'en' ? 'Try again' : '重试'}</button></p>}
      {!loading && !error && cards.length === 0 && <p className="daily-knowledge-history-empty">{t('dailyCard.empty')}</p>}
      {!loading && !error && cards.length > 0 && visibleCards.length === 0 && <p className="daily-knowledge-history-empty">{locale === 'en' ? 'No cards match these filters.' : '没有符合筛选条件的知识卡。'}</p>}
      <div className={embedded ? 'collection-grid' : 'daily-knowledge-history-list'}>
        {visibleCards.map((card) => embedded
          ? <button key={card.id} type="button" className="collection-card" aria-label={`${historyCopy(card)[locale].title || (locale === 'en' ? 'Translation unavailable' : card.topic.title)}${locale === 'en' ? ', View details' : '，查看详情'}`} onClick={() => setSelectedId(card.id)}>
              <span className="collection-card-image">
                {card.status === 'ready' && card.width === 1152 && card.height === 2048 && !failedThumbIds[card.id]
                  ? <img
                      className="collection-card-img"
                      src={dailyKnowledgeCardImageUrl(card.id)}
                      alt=""
                      aria-hidden="true"
                      loading="lazy"
                      data-image-fallback-chain="pending"
                      onError={() => setFailedThumbIds((prev) => (prev[card.id] ? prev : { ...prev, [card.id]: true }))}
                    />
                  : <span className="collection-placeholder collection-knowledge-cover"><BookOpen size={30} aria-hidden="true" /><span className="collection-placeholder-text">{failedThumbIds[card.id] ? (historyCopy(card)[locale].title || (locale === 'en' ? 'Guitar fact' : '吉他小知识')) : card.qualification?.status === 'pending' ? t('dailyCard.qualificationPending') : card.status === 'ready' ? (locale === 'en' ? 'Illustration unavailable' : '插画暂不可用') : card.generationAvailability?.enabled === false ? t('dailyCard.notOpen') : card.status === 'failed' ? t('dailyCard.failed') : t('dailyCard.queued')}</span></span>}
              </span>
              <span className="collection-card-name">{historyCopy(card)[locale].title || (locale === 'en' ? 'Translation unavailable' : card.topic.title)}</span>
              <time dateTime={card.date}>{card.date}</time>
            </button>
          : renderCard(card))}
      </div>
      {embedded && selectedCard && <CollectionDetailDrawer label={`${historyCopy(selectedCard)[locale].title || (locale === 'en' ? 'Translation unavailable' : selectedCard.topic.title)}${locale === 'en' ? ' details' : '详情'}`} onClose={closeDrawer}>
        <div className="collection-drawer-body collection-knowledge-detail">{error && <p className="daily-knowledge-card-error" role="alert">{error}</p>}{renderCard(selectedCard)}</div>
      </CollectionDetailDrawer>}
    </section>
  )
}

export default DailyKnowledgeCardHistory
