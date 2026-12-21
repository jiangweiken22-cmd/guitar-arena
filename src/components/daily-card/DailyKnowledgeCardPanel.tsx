import { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'

import { ApiError } from '../../lib/api/client'
import { listCheckins } from '../../lib/api/practice'
import {
  dailyKnowledgeCardImageUrl,
  fetchDailyKnowledgeCard,
  fetchDailyKnowledgeCardById,
  generateDailyKnowledgeCard,
  setDailyKnowledgeCardFavorite,
  translateDailyKnowledgeCard,
  type DailyKnowledgeCardView,
} from '../../lib/api/dailyKnowledgeCards'
import DailyKnowledgeCard, { type DailyKnowledgeCardCopy, type DailyKnowledgeLocale } from './DailyKnowledgeCard'
import { useDailyKnowledgeAccount } from './useDailyKnowledgeAccount'

function localDate(): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date())
}

function copyForCard(card: DailyKnowledgeCardView): Record<DailyKnowledgeLocale, DailyKnowledgeCardCopy> {
  const english = card.topic.translations?.en
  const englishReady = Boolean(english?.sourceHash && english.title && (english.childFriendlyExplanation || english.verifiedFact) && english.sourceNote
    && (![2, 3].includes(card.topic.copyVersion ?? 0) || english.practiceTip))
  const englishTitle = english?.title ?? ''
  const englishFact = english?.childFriendlyExplanation ?? english?.verifiedFact ?? ''
  const chineseTip = card.topic.practiceTip ?? card.topic.safeExamples?.[0] ?? ''
  const englishTip = english?.practiceTip ?? ''
  return {
    'zh-CN': {
      title: card.topic.title,
      fact: card.topic.childFriendlyExplanation,
      practiceTip: chineseTip,
      imageAlt: `${card.topic.title}插画`,
      category: '今日吉他小知识',
      source: card.topic.sourceNote,
      sourceReferences: card.topic.sourceReferences,
    },
    en: {
      title: englishReady ? englishTitle : '',
      fact: englishFact,
      practiceTip: englishTip,
      imageAlt: englishReady ? `${englishTitle} illustration` : 'Daily guitar knowledge card illustration',
      category: 'Guitar fact of the day',
      source: englishReady ? english?.sourceNote : undefined,
      sourceReferences: card.topic.sourceReferences,
      unavailable: !englishReady,
    },
  }
}

function statusText(status: DailyKnowledgeCardView['status'], t: (key: string) => string): string {
  if (status === 'queued' || status === 'generating') return t('dailyCard.queued')
  if (status === 'failed') return t('dailyCard.failed')
  return ''
}

export type DailyKnowledgeCardPanelProps = {
  date?: string
  onOpenHistory?: () => void
}

/** Learner-facing daily card: fetches one date, polls generation, and keeps mutations account-safe. */
export function DailyKnowledgeCardPanel({ date = localDate(), onOpenHistory }: DailyKnowledgeCardPanelProps) {
  const { i18n, t } = useTranslation()
  const locale: DailyKnowledgeLocale = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'zh-CN'
  const { username, stillCurrent, sessionMatches } = useDailyKnowledgeAccount()
  const [card, setCard] = useState<DailyKnowledgeCardView | null>(null)
  const [cardOwner, setCardOwner] = useState<string | null>(null)
  const [completionPending, setCompletionPending] = useState(false)
  const [loadState, setLoadState] = useState<'loading' | 'ready' | 'error'>('loading')
  const [error, setError] = useState<string | null>(null)
  const [retrying, setRetrying] = useState(false)
  const [favoritePending, setFavoritePending] = useState(false)

  const load = useCallback(async () => {
    if (!sessionMatches) return
    setLoadState('loading')
    setError(null)
    try {
      const next = await fetchDailyKnowledgeCard(date)
      if (!stillCurrent()) return
      const checkins = next ? [] : await listCheckins().catch(() => [])
      if (!stillCurrent()) return
      setCard(next)
      setCompletionPending(checkins.some((row) => row.date === date && row.dailyKnowledgeCardQualification?.status === 'pending'))
      setCardOwner(username)
      setLoadState('ready')
    } catch (reason) {
      if (!stillCurrent()) return
      setCardOwner(username)
      setError(reason instanceof ApiError ? reason.message : t('dailyCard.failed'))
      setLoadState('error')
    }
  }, [date, username, sessionMatches, stillCurrent, t])

  useEffect(() => {
    setCard(null)
    setCompletionPending(false)
    setCardOwner(null)
    setError(null)
    setLoadState('loading')
  }, [date, username])

  useEffect(() => {
    void load()
  }, [load])

  useEffect(() => {
    if (locale !== 'en' || !card || card.generationAvailability?.enabled === false || card.topic.translations?.en) return
    let cancelled = false
    void translateDailyKnowledgeCard(card.id).then(({ card: updated }) => {
      if (!cancelled && stillCurrent()) setCard(updated)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [card?.id, card?.topic.translations?.en?.sourceHash, card?.generationAvailability?.enabled, locale, stillCurrent])

  /* Generation starts after check-in on the server; poll only while it is active. */
  useEffect(() => {
    if (!card || card.generationAvailability?.enabled === false || card.qualification?.status === 'pending' || (card.status !== 'queued' && card.status !== 'generating')) return
    let cancelled = false
    const timer = window.setTimeout(() => {
      void fetchDailyKnowledgeCardById(card.id).then((next) => {
      if (!cancelled && stillCurrent()) setCard(next)
      }).catch(() => undefined)
    }, 2200)
    return () => {
      cancelled = true
      window.clearTimeout(timer)
    }
  }, [card, stillCurrent])

  const bilingualCopy = useMemo(() => (card ? copyForCard(card) : null), [card])

  const retry = async () => {
    if (!card || retrying || !stillCurrent()) return
    setRetrying(true)
    setError(null)
    try {
      const result = await generateDailyKnowledgeCard(card.id)
      if (stillCurrent()) setCard(result.card)
    } catch (reason) {
      // A 409 means another generation is already running; fetch its latest state.
      if (reason instanceof ApiError && (reason.status === 409 || reason.status === 503)) {
        try {
          const next = await fetchDailyKnowledgeCardById(card.id)
          if (stillCurrent()) setCard(next)
        } catch (pollError) {
          if (stillCurrent()) setError(pollError instanceof ApiError ? pollError.message : t('dailyCard.failed'))
        }
      } else if (stillCurrent()) {
        setError(reason instanceof ApiError ? reason.message : t('dailyCard.failed'))
      }
    } finally {
      if (stillCurrent()) setRetrying(false)
    }
  }

  const toggleFavorite = async () => {
    if (!card || favoritePending || !stillCurrent()) return
    const previous = card.isFavorite
    setFavoritePending(true)
    setCard({ ...card, isFavorite: !previous })
    try {
      const next = await setDailyKnowledgeCardFavorite(card.id, !previous)
      if (stillCurrent()) setCard(next)
    } catch (reason) {
      if (stillCurrent()) {
        setCard((current) => current ? { ...current, isFavorite: previous } : current)
        setError(reason instanceof ApiError ? reason.message : t('dailyCard.failed'))
      }
    } finally {
      if (stillCurrent()) setFavoritePending(false)
    }
  }

  // Do not render a prior learner's private card during the account-change render.
  if (!sessionMatches || cardOwner !== username) {
    return <section className="daily-knowledge-card-panel" aria-busy="true"><p role="status">{t('dailyCard.loading')}</p></section>
  }

  if (loadState === 'loading' && !card) {
    return <section className="daily-knowledge-card-panel" aria-busy="true"><p role="status">{t('dailyCard.loading')}</p></section>
  }

  if (loadState === 'error') {
    return <section className="daily-knowledge-card-panel" aria-label={t('dailyCard.title')}>
      <p className="daily-knowledge-card-error" role="alert">{error ?? t('dailyCard.unavailable')}</p>
      <button type="button" className="daily-knowledge-card-secondary" onClick={() => void load()}>{t('dailyCard.retryLoad')}</button>
      {onOpenHistory && <button type="button" className="daily-knowledge-card-secondary" onClick={onOpenHistory}>{t('dailyCard.history')}</button>}
    </section>
  }

  if (!card) {
    return (
      <section className="daily-knowledge-card-panel daily-knowledge-card-locked" aria-label={t('dailyCard.title')}>
        <h2>{t('dailyCard.title')}</h2>
        <p role={completionPending ? 'status' : undefined}>{t(completionPending ? 'dailyCard.qualificationPending' : 'dailyCard.locked')}</p>
        {error && <p className="daily-knowledge-card-error" role="alert">{error}</p>}
        {onOpenHistory && <button type="button" className="daily-knowledge-card-secondary" onClick={onOpenHistory}>{t('dailyCard.history')}</button>}
      </section>
    )
  }

  const qualificationPending = card.qualification?.status === 'pending'
  const generationNotOpen = card.status !== 'ready' && card.generationAvailability?.enabled === false
  const active = !qualificationPending && !generationNotOpen && (card.status === 'queued' || card.status === 'generating')
  const english = card.topic.translations?.en
  return (
    <section className="daily-knowledge-card-panel" aria-label={t('dailyCard.title')}>
      {bilingualCopy && <DailyKnowledgeCard
        illustrationSrc={card.status === 'ready' && card.width === 1152 && card.height === 2048 ? dailyKnowledgeCardImageUrl(card.id) : null}
        locale={locale}
        copy={bilingualCopy}
        loading={active}
        unavailableLabel={generationNotOpen ? t('dailyCard.notOpenArtwork') : undefined}
        favorite={card.isFavorite}
        favoritePending={favoritePending}
        favoriteLabel={t('dailyCard.favorite')}
        favoritedLabel={t('dailyCard.favorited')}
        onToggleFavorite={() => void toggleFavorite()}
        onOpenCollection={onOpenHistory}
        collectionLabel={t('dailyCard.collection')}
        characters={locale === 'en'
          ? (bilingualCopy.en.unavailable ? [] : (english?.characterNames ?? []))
          : card.characters.map((character) => character.name)}
        onRetry={!qualificationPending && !generationNotOpen && (card.status === 'failed' || card.status === 'queued') ? () => void retry() : undefined}
        retryPending={retrying}
        retryLabel={t(card.status === 'queued' ? 'dailyCard.generate' : 'dailyCard.retry')}
        retryingLabel={t('dailyCard.queued')}
      />}
      <div className="daily-knowledge-card-panel-actions">
        {qualificationPending && <p className="daily-knowledge-card-status" role="status">{t('dailyCard.qualificationPending')}</p>}
        {!qualificationPending && generationNotOpen && <p className="daily-knowledge-card-status" role="status">{t('dailyCard.notOpen')}</p>}
        {!qualificationPending && !generationNotOpen && statusText(card.status, t) && <p className="daily-knowledge-card-status" role="status">{statusText(card.status, t)}</p>}
        {error && <p className="daily-knowledge-card-error" role="alert">{error}</p>}
      </div>
    </section>
  )
}

export default DailyKnowledgeCardPanel
