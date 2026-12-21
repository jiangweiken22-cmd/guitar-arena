/**
 * 老师端学员展示(角色、每日知识卡、卡牌收藏):
 * 学员详情页追加的三个只读区块——
 * - 角色卡:花名册派生的主角/舞台配角/候选分组,素材未 ready 一律诚实占位,
 *   标注素材版本;失败只显示「素材生成失败」,不提供重试(老师端只读);
 * - 每日知识卡:只读展示单张 9:16 角色冒险插画与吉他知识;
 * - 卡牌收藏:六类分组统计条 + 稀有度分布 + 最近获得;只读,不提供标星。
 * 越权时服务端一律 404「学员不存在」,前端原样展示,不做任何存在性猜测。
 */

import { useEffect, useState, type ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { BookOpen, Image as ImageIcon, Layers } from 'lucide-react'
import {
  fetchTeacherStudentCharacters,
  fetchTeacherStudentCollection,
  fetchTeacherStudentDailyKnowledgeCards,
  teacherStudentDailyKnowledgeCardImageUrl,
} from '../../lib/api/teacher'
import { ApiError } from '../../lib/api/client'
import {
  characterAssetDisplay,
  characterImageUrl,
  type CharacterAssetDisplay,
  type CharacterListResult,
  type CharacterView,
} from '../../lib/api/characters'
import { builtinCharacterAsset, NEUTRAL_CHARACTER_ASSET } from '../../domain/encouragements'
import { currentSessionUsername } from '../../domain/accounts'
import { resolvePrivateAssetUrl } from '../../domain/privateAssets'
import type { DailyKnowledgeCardView } from '../../lib/api/dailyKnowledgeCards'
import DailyKnowledgeCard, { type DailyKnowledgeCardCopy, type DailyKnowledgeLocale } from '../daily-card/DailyKnowledgeCard'
import type { CollectionOverview } from '../../lib/api/collection'
import { CARD_TYPE_META, RARITY_META, rarityLabel } from '../collection/collectionMeta'
import { TeacherAiConsultationsPanel } from './TeacherAiConsultationsPanel'
import { formatDate, teacherText, useTeacherText } from './shared'
import './teacherShowcase.css'

/* ── 共用:按学员拉取一个只读数据集 ── */

type RemoteState<T> = { data: T | null; loading: boolean; error: string; rawError?: boolean }

function useStudentData<T>(studentId: string, fetcher: (id: string) => Promise<T>, fallbackError: string): RemoteState<T> {
  const [state, setState] = useState<RemoteState<T>>({ data: null, loading: true, error: '' })
  useEffect(() => {
    let cancelled = false
    setState({ data: null, loading: true, error: '' })
    fetcher(studentId)
      .then((data) => { if (!cancelled) setState({ data, loading: false, error: '' }) })
      .catch((err) => {
        if (!cancelled) {
          setState({ data: null, loading: false, error: err instanceof ApiError ? err.message : fallbackError, rawError: err instanceof ApiError })
        }
      })
    return () => { cancelled = true }
  }, [studentId, fetcher, fallbackError])
  return state
}

function ShowcaseSection({ titleId, icon, title, state, empty, children }: {
  titleId: string
  icon: ReactNode
  title: string
  state: RemoteState<unknown>
  /** 数据为空时的诚实文案;null 表示非空(渲染 children)。 */
  empty: string | null
  children: ReactNode
}) {
  const s = useTeacherText()
  return <section className="sd-panel admin-panel" aria-labelledby={titleId}>
    <div className="sd-panel-header" id={titleId}>{icon}{title}</div>
    {state.loading
      ? <p className="onboarding-hint" role="status">{s('正在读取{{title}}…', { title })}</p>
      : state.error
        ? <p className="notice" role="alert">{state.rawError ? state.error : s(state.error)}</p>
        : empty !== null
          ? <p className="onboarding-hint">{empty}</p>
          : children}
  </section>
}

/* ── ① 角色卡 ── */

/** 素材状态文案(老师端只读:失败不提供「可重试」动作暗示)。 */
const CHARACTER_ASSET_LABEL: Record<CharacterAssetDisplay, string> = {
  ready: '素材就绪',
  generating: '素材生成中…',
  failed: '素材生成失败',
  fallback: '素材准备中',
  'pending-approval': '新形象待学员确认',
}

function TeacherCharacterImage({ character }: { character: CharacterView }) {
  const s = useTeacherText()
  const url = characterImageUrl(character)
  const display = characterAssetDisplay(character)
  if (url && display === 'ready') {
    return <img className="txshow-char-img" src={url} alt={s('{{name}}的角色图', { name: character.name })} loading="lazy" />
  }
  if (url && display === 'failed') {
    // 失败时服务端给的是中性占位图,如实展示,不冒充生成成功
    return <img className="txshow-char-img" src={url} alt={s('{{name}}的占位形象', { name: character.name })} loading="lazy" />
  }
  const builtin = resolvePrivateAssetUrl(builtinCharacterAsset(character) ?? '', currentSessionUsername(), '')
  return builtin
    ? <img className="txshow-char-img" src={builtin} alt={s('{{name}}的角色图', { name: character.name })} loading="lazy" />
    : <img className="txshow-char-img txshow-char-img-placeholder" src={NEUTRAL_CHARACTER_ASSET} alt={s('{{name}}的形象还在准备中', { name: character.name })} loading="lazy" />
}

function TeacherCharacterCard({ character }: { character: CharacterView }) {
  const s = useTeacherText()
  const display = characterAssetDisplay(character)
  return <article className="txshow-char-card" aria-label={s('角色 {{name}}', { name: character.name })}>
    <TeacherCharacterImage character={character} />
    <div className="txshow-char-body">
      <b>{character.name}</b>
      <small>{character.speciesOrType} · {character.personality}</small>
      <small>{s('素材版本 {{version}} · {{source}}', { version: character.assetVersion, source: s(character.source === 'custom' ? '自定义' : '默认角色') })}</small>
      <span className={`txshow-asset-badge txshow-asset-${display}`}>{s(CHARACTER_ASSET_LABEL[display])}</span>
    </div>
  </article>
}

const loadCharacters = (id: string) => fetchTeacherStudentCharacters(id)

export function StudentCharactersPanel({ studentId }: { studentId: string }) {
  const s = useTeacherText()
  const state = useStudentData<CharacterListResult>(studentId, loadCharacters, '读取角色失败，请稍后再试。')
  const characters = state.data?.characters ?? []
  const groups: Array<{ key: string; label: string; emptyText: string; list: CharacterView[] }> = [
    { key: 'protagonist', label: '当前主角', emptyText: '还没有主角。', list: characters.filter((c) => c.stageStatus === 'protagonist') },
    { key: 'companion', label: '舞台配角', emptyText: '舞台上还没有配角。', list: characters.filter((c) => c.stageStatus === 'companion') },
    { key: 'candidate', label: '候选区', emptyText: '候选区还没有角色。', list: characters.filter((c) => c.stageStatus === 'candidate') },
  ]
  return <ShowcaseSection
    titleId="td-chars-title"
    icon={<ImageIcon size={17} aria-hidden="true" />}
    title={s('角色卡')}
    state={state}
    empty={characters.length === 0 && !state.loading && !state.error ? s('这位学员还没有角色。') : null}
  >
    {groups.map((group) => (
      <div className="txshow-char-group" key={group.key}>
        <p className="txshow-group-title">{s('{{group}}（{{count}}）', { group: s(group.label), count: group.list.length })}</p>
        {group.list.length === 0
          ? <p className="onboarding-hint">{s(group.emptyText)}</p>
          : <div className="txshow-char-grid">
              {group.list.map((character) => <TeacherCharacterCard key={character.id} character={character} />)}
            </div>}
      </div>
    ))}
  </ShowcaseSection>
}

/* ── ② 每日知识卡 ── */

function teacherDailyCardCopy(card: DailyKnowledgeCardView): Record<DailyKnowledgeLocale, DailyKnowledgeCardCopy> {
  const english = card.topic.translations?.en
  const englishReady = Boolean(english?.sourceHash && english.title && (english.childFriendlyExplanation || english.verifiedFact) && english.sourceNote
    && (![2, 3].includes(card.topic.copyVersion ?? 0) || english.practiceTip))
  return {
    'zh-CN': {
      title: card.topic.title,
      fact: card.topic.childFriendlyExplanation,
      practiceTip: card.topic.practiceTip ?? card.topic.safeExamples?.[0] ?? '',
      imageAlt: `${card.topic.title}${teacherText('角色冒险插画')}`,
      category: teacherText('今日吉他小知识'),
      source: card.topic.sourceNote,
      sourceReferences: card.topic.sourceReferences,
    },
    en: {
      title: english?.title ?? '',
      fact: english?.childFriendlyExplanation ?? english?.verifiedFact ?? '',
      practiceTip: english?.practiceTip ?? '',
      imageAlt: englishReady ? `${english?.title} ${teacherText('角色冒险插画')}` : 'Daily guitar knowledge card illustration',
      category: teacherText('今日吉他小知识'),
      source: englishReady ? english?.sourceNote : undefined,
      sourceReferences: card.topic.sourceReferences,
      unavailable: !englishReady,
    },
  }
}

function teacherDailyCardStatusLabel(status: DailyKnowledgeCardView['status'], locale: DailyKnowledgeLocale): string {
  if (locale === 'en') return { queued: 'Queued', generating: 'Preparing illustration', ready: 'Ready', failed: 'Illustration failed' }[status]
  switch (status) {
    case 'queued': return teacherText('排队中')
    case 'generating': return teacherText('插画生成中')
    case 'ready': return teacherText('已完成')
    case 'failed': return teacherText('插画生成失败')
  }
}

const loadDailyKnowledgeCards = (id: string) => fetchTeacherStudentDailyKnowledgeCards(id)

export function StudentDailyKnowledgeCardsPanel({ studentId }: { studentId: string }) {
  const s = useTeacherText()
  const { i18n } = useTranslation()
  const locale: DailyKnowledgeLocale = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'zh-CN'
  const state = useStudentData<DailyKnowledgeCardView[]>(studentId, loadDailyKnowledgeCards, '读取每日知识卡失败，请稍后再试。')
  const cards = state.data ?? []
  return <ShowcaseSection
    titleId="td-daily-cards-title"
    icon={<BookOpen size={17} aria-hidden="true" />}
    title={s('每日知识卡')}
    state={state}
    empty={cards.length === 0 && !state.loading && !state.error ? s('还没有每日知识卡。') : null}
  >
    <div className="txshow-daily-card-list">
      {cards.map((card) => {
        const cardCopy = teacherDailyCardCopy(card)
        const generationNotOpen = card.status !== 'ready' && card.generationAvailability?.enabled === false
        const notOpen = teacherText('每日冒险插画尚未开放，练习、打卡和知识卡资格已保存。')
        return <article className="txshow-daily-card-item" key={card.id}>
        <DailyKnowledgeCard
          illustrationSrc={card.status === 'ready' ? teacherStudentDailyKnowledgeCardImageUrl(studentId, card.id) : null}
          locale={locale}
          copy={cardCopy}
          loading={!generationNotOpen && (card.status === 'queued' || card.status === 'generating')}
          unavailableLabel={generationNotOpen ? notOpen : undefined}
          characters={locale === 'en'
            ? (cardCopy.en.unavailable ? [] : (card.topic.translations?.en?.characterNames ?? []))
            : card.characters.map((character) => character.name)}
        />
        <div className="txshow-daily-card-meta">
          <time dateTime={card.date}>{card.date}</time>
          <span>{generationNotOpen ? notOpen : teacherDailyCardStatusLabel(card.status, locale)}</span>
          {!generationNotOpen && card.status === 'failed' && card.errorMessage && <p>{locale === 'en' ? 'The illustration could not be generated.' : card.errorMessage}</p>}
        </div>
      </article>
      })}
    </div>
  </ShowcaseSection>
}

/* ── ③ 卡牌收藏 ── */

const loadCollection = (id: string) => fetchTeacherStudentCollection(id)

export function StudentCollectionPanel({ studentId }: { studentId: string }) {
  const s = useTeacherText()
  const state = useStudentData<CollectionOverview>(studentId, loadCollection, '读取卡牌收藏失败，请稍后再试。')
  const overview = state.data
  const isEmpty = (overview?.stats.total ?? 0) === 0
  return <ShowcaseSection
    titleId="td-collection-title"
    icon={<Layers size={17} aria-hidden="true" />}
    title={s('卡牌收藏')}
    state={state}
    empty={isEmpty && !state.loading && !state.error ? s('还没有收集到卡牌。') : null}
  >
    {overview && <>
      <p className="txshow-stats-line">
        {s('共收集')} <b>{overview.stats.total}</b> {s('张 · 标星')} <b>{overview.stats.favorites}</b> {s('· 重复获得')} <b>{overview.stats.duplicates}</b> {s('次')}
      </p>
      <p className="txshow-group-title">{s("六类分组")}</p>
      <ul className="txshow-strip" aria-label={s("按类型统计")}>
        {CARD_TYPE_META.map((meta) => (
          <li key={meta.type}>
            <span aria-hidden="true">{meta.icon}</span> {s(meta.label)} <b>{overview.stats.byType[meta.type] ?? 0}</b>
          </li>
        ))}
      </ul>
      <p className="txshow-group-title">{s("稀有度分布")}</p>
      <ul className="txshow-strip" aria-label={s("按稀有度统计")}>
        {(Object.keys(RARITY_META) as Array<keyof typeof RARITY_META>).map((rarity) => (
          <li key={rarity}>{s(rarityLabel(rarity))} <b>{overview.stats.byRarity[rarity] ?? 0}</b></li>
        ))}
      </ul>
      <p className="txshow-group-title">{s("最近获得")}</p>
      {overview.cards.length > 0 ? <ul className="tb-list">
        {overview.cards.slice(0, 5).map((card) => (
          <li key={card.id} className="tb-item">
            <div>
              <b>{card.title}</b>
              <small>
                {s('{{rarity}} · {{date}} 获得', { rarity: s(rarityLabel(card.rarity)), date: formatDate(card.obtainedAt) })}
                {card.duplicateCount > 0 ? s(' · 重复 ×{{count}}', { count: card.duplicateCount }) : ''}
              </small>
            </div>
          </li>
        ))}
      </ul> : <p className="onboarding-hint">{s("还没有卡牌。")}</p>}
    </>}
  </ShowcaseSection>
}

export function StudentAiConsultationsSummaryPanel({ studentId }: { studentId: string }) {
  return <TeacherAiConsultationsPanel fixedStudentId={studentId} compact />
}

/** 学员详情页的三视图组合(角色卡 / AI 助教提问记录与微处方 / 卡牌收藏);
 *  保留 StudentDailyKnowledgeCardsPanel 命名导出以兼容旧单测，同时消除学员详情冗余知识卡入口。 */
export function StudentShowcasePanels({ studentId }: { studentId: string }) {
  return <>
    <StudentCharactersPanel studentId={studentId} />
    <StudentAiConsultationsSummaryPanel studentId={studentId} />
    <StudentCollectionPanel studentId={studentId} />
  </>
}
