/**
 * P8 老师端学员三视图测试(角色、每日知识卡、卡牌收藏)。
 * 覆盖:角色卡(主角/配角/候选分组 + 素材占位 + 版本标注)、每日知识卡(9:16
 * 插画、双语知识与失败诚实文案)、卡牌收藏(分组统计/稀有度/最近获得)、
 * 诚实空态、越权 404「学员不存在」、全区块只读(无任何 mutation 按钮)。
 * 服务端由 mockApiFetch 内存模拟(契约对齐 server/routes-teacher.mjs 三端点)。
 */

import { act, cleanup, render, screen, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { dailyKnowledgeSourceFixture as sourceReference } from '../../test/dailyKnowledgeSourceFixture'
import { ApiError } from '../../lib/api/client'
import * as teacherApi from '../../lib/api/teacher'

import type { CharacterListResult, CharacterView } from '../../lib/api/characters'
import type { DailyKnowledgeCardView } from '../../lib/api/dailyKnowledgeCards'
import type { CollectionCard, CollectionOverview, CollectionStats } from '../../lib/api/collection'
import { mockApiFetch } from '../../test/mockAuth'
import { CARD_TYPE_META } from '../collection/collectionMeta'
import { StudentCharactersPanel, StudentDailyKnowledgeCardsPanel, StudentCollectionPanel } from './StudentShowcasePanels'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

const STUDENT_ID = 'mock-ken'

/* ── 测试数据 ── */

let seq = 0
function makeCharacter(overrides: Partial<CharacterView> = {}): CharacterView {
  seq += 1
  return {
    id: `char-${seq}`,
    userId: STUDENT_ID,
    source: 'default',
    name: `角色${seq}`,
    role: 'companion',
    personality: '温柔可靠',
    speciesOrType: '熊猫',
    clothing: '黄色连帽卫衣',
    colorPalette: [],
    favoriteElements: [],
    promptStatus: 'confirmed',
    assetVersion: 'v1',
    status: 'fallback',
    reactionAssetIds: [],
    stageStatus: 'candidate',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  }
}

function makeDailyCard(overrides: Partial<DailyKnowledgeCardView> = {}): DailyKnowledgeCardView {
  seq += 1
  return {
    id: `daily-card-${seq}`,
    userId: STUDENT_ID,
    date: '2026-09-10',
    topic: {
      id: 'topic-open-string',
      title: '空弦认识',
      category: '基础',
      verifiedFact: '空弦就是不按品格直接拨响的弦。',
      childFriendlyExplanation: '拨动空弦时，琴弦会自由振动并发出声音。',
      sourceNote: '教研整理',
    },
    characters: [{ id: 'char-panda', name: '胖哒', role: 'protagonist' }],
    status: 'ready',
    imageMimeType: 'image/png',
    width: 1152,
    height: 2048,
    isFavorite: false,
    retryCount: 0,
    createdAt: '2026-09-10T01:00:00.000Z',
    updatedAt: '2026-09-10T01:00:00.000Z',
    ...overrides,
  }
}

function makeCard(overrides: Partial<CollectionCard> = {}): CollectionCard {
  seq += 1
  return {
    id: `card-${seq}`,
    userId: STUDENT_ID,
    type: 'character',
    sourceId: `src-${seq}`,
    sourceVersion: 'v1',
    rarity: 'common',
    imageAssetPath: null,
    imageStatus: 'pending',
    title: `卡牌${seq}`,
    description: '',
    obtainedAt: '2026-09-10T08:00:00.000Z',
    duplicateCount: 0,
    isFavorite: false,
    ...overrides,
  }
}

function overviewOf(cards: CollectionCard[]): CollectionOverview {
  const sorted = [...cards].sort((a, b) => b.obtainedAt.localeCompare(a.obtainedAt) || a.id.localeCompare(b.id))
  const groups = Object.fromEntries(
    CARD_TYPE_META.map((meta) => [meta.type, sorted.filter((card) => card.type === meta.type)]),
  ) as CollectionOverview['groups']
  const stats: CollectionStats = { total: sorted.length, favorites: 0, duplicates: 0, byType: {}, byRarity: {} }
  for (const card of sorted) {
    stats.byType[card.type] = (stats.byType[card.type] ?? 0) + 1
    stats.byRarity[card.rarity] = (stats.byRarity[card.rarity] ?? 0) + 1
    if (card.isFavorite) stats.favorites += 1
    stats.duplicates += card.duplicateCount
  }
  return { cards: sorted, groups, stats }
}

/* ── 内存 mock 服务端 ── */

type ShowcaseSpec = {
  characters?: CharacterListResult
  dailyCards?: DailyKnowledgeCardView[]
  collection?: CollectionOverview
  /** 模拟越权/不存在:三端点一律 404「学员不存在」。 */
  notFound?: boolean
}

function installShowcaseServer(spec: ShowcaseSpec) {
  mockApiFetch((path, method) => {
    if (method !== 'GET') return undefined
    const match = new RegExp(`^/api/v1/teacher/students/([^/]+)/(characters|daily-knowledge-cards|collection)$`).exec(path)
    if (!match) return undefined
    if (spec.notFound || decodeURIComponent(match[1]) !== STUDENT_ID) return json({ error: '学员不存在' }, 404)
    if (match[2] === 'characters') return json(spec.characters ?? { roster: null, characters: [] })
    if (match[2] === 'daily-knowledge-cards') return json({ cards: spec.dailyCards ?? [] })
    return json(spec.collection ?? overviewOf([]))
  })
}

/* ── 用例 ── */

describe('老师端学员三视图(P8)', () => {
  beforeEach(async () => { await i18n.changeLanguage('zh') })
  afterEach(async () => { cleanup(); vi.restoreAllMocks(); await i18n.changeLanguage('zh') })

  it('角色卡:主角/配角/候选分组渲染,素材版本标注,未 ready 诚实占位', async () => {
    installShowcaseServer({
      characters: {
        roster: null,
        characters: [
          makeCharacter({ id: 'c-p', name: '胖哒', stageStatus: 'protagonist', assetVersion: 'v2' }),
          makeCharacter({
            id: 'c-m', name: '墨墨', speciesOrType: '长耳兔', stageStatus: 'companion', status: 'ready',
            /* 素材审批状态机(计划A §6):对外展示只取用户已确认的 approved 图 */
            approvedAssetId: 'task-c-m',
            approvedVersion: 'v1',
            approvedAsset: { status: 'succeeded', assetPath: 'mock-ken/c-m.webp' },
            generation: { status: 'succeeded', assetPath: 'mock-ken/c-m.webp' },
          }),
          makeCharacter({ id: 'c-j', name: '阿橘', stageStatus: 'candidate', source: 'custom', status: 'generating' }),
        ],
      },
    })
    render(<StudentCharactersPanel studentId={STUDENT_ID} />)

    expect(await screen.findByText('当前主角（1）')).toBeInTheDocument()
    expect(screen.getByText('舞台配角（1）')).toBeInTheDocument()
    expect(screen.getByText('候选区（1）')).toBeInTheDocument()
    // 版本标注与来源
    expect(screen.getByText(/素材版本 v2/)).toBeInTheDocument()
    expect(screen.getByText(/自定义/)).toBeInTheDocument()
    // 素材未 ready → 诚实占位与状态文案,绝不伪造已生成图
    expect(screen.getByRole('img', { name: '胖哒的形象还在准备中' })).toBeInTheDocument()
    expect(screen.getByText('素材准备中')).toBeInTheDocument()
    expect(screen.getByText('素材生成中…')).toBeInTheDocument()
    // 素材 ready → 出图
    expect(screen.getByRole('img', { name: '墨墨的角色图' })).toHaveAttribute('src', '/media/mock-ken/c-m.webp')
    // 只读:无换角/编辑/删除/重新生成等 mutation 入口
    for (const name of [/设为主角/, /设为配角/, /编辑/, /重新生成/, /删除/]) {
      expect(screen.queryByRole('button', { name })).not.toBeInTheDocument()
    }
  })

  it('角色卡空态:没有角色时诚实显示', async () => {
    installShowcaseServer({ characters: { roster: null, characters: [] } })
    render(<StudentCharactersPanel studentId={STUDENT_ID} />)
    expect(await screen.findByText('这位学员还没有角色。')).toBeInTheDocument()
  })

  it('每日知识卡:渲染 9:16 插画与知识,失败状态诚实且只读', async () => {
    installShowcaseServer({
      dailyCards: [
        makeDailyCard({ id: 'daily-ok' }),
        makeDailyCard({
          id: 'daily-bad', date: '2026-09-09', status: 'failed',
          topic: {
            id: 'topic-mute', title: '制音练习', category: '技巧',
            verifiedFact: '制音可以缩短声音的延续时间。',
            childFriendlyExplanation: '轻触琴弦可以让声音更短。', sourceNote: '教研整理',
          },
          characters: [], imageMimeType: null, width: null, height: null,
          errorCode: 'kimi-timeout', errorMessage: '生成服务暂时忙',
        }),
      ],
    })
    render(<StudentDailyKnowledgeCardsPanel studentId={STUDENT_ID} />)

    expect(await screen.findByRole('heading', { name: '空弦认识' })).toBeInTheDocument()
    expect(screen.getByText('拨动空弦时，琴弦会自由振动并发出声音。')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: '空弦认识角色冒险插画' })).toHaveAttribute(
      'src', '/api/v1/teacher/students/mock-ken/daily-knowledge-cards/daily-ok/image',
    )
    expect(screen.getByText('已完成')).toBeInTheDocument()
    expect(screen.getByText('插画生成失败')).toBeInTheDocument()
    expect(screen.getByText('生成服务暂时忙')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /重试|收藏/ })).not.toBeInTheDocument()
  })

  it('英文界面在主题没有冻结英文快照时显示统一的本地化状态', async () => {
    const { default: i18n } = await import('../../i18n')
    await i18n.changeLanguage('en')
    installShowcaseServer({ dailyCards: [makeDailyCard()] })
    render(<StudentDailyKnowledgeCardsPanel studentId={STUDENT_ID} />)
    expect(await screen.findByText(/English content is temporarily unavailable/)).toBeInTheDocument()
    expect(screen.queryByText('拨动空弦时，琴弦会自由振动并发出声音。')).not.toBeInTheDocument()
    expect(screen.queryByText('胖哒')).not.toBeInTheDocument()
    await i18n.changeLanguage('zh')
  })

  it('每日知识卡空态:还没有每日知识卡', async () => {
    installShowcaseServer({ dailyCards: [] })
    render(<StudentDailyKnowledgeCardsPanel studentId={STUDENT_ID} />)
    expect(await screen.findByText('还没有每日知识卡。')).toBeInTheDocument()
  })

  it('卡牌收藏:统计条 + 六类分组 + 稀有度分布 + 最近获得,只读无标星', async () => {
    installShowcaseServer({
      collection: overviewOf([
        makeCard({ id: 'card-a', title: '胖哒角色卡', type: 'character', rarity: 'rare', obtainedAt: '2026-09-12T08:00:00.000Z', isFavorite: true }),
        makeCard({ id: 'card-b', title: '扫弦纪念卡', type: 'skill', rarity: 'legendary', obtainedAt: '2026-09-11T08:00:00.000Z' }),
        makeCard({ id: 'card-c', title: '今日知识卡', type: 'knowledge', rarity: 'common', obtainedAt: '2026-09-10T08:00:00.000Z', duplicateCount: 2 }),
      ]),
    })
    render(<StudentCollectionPanel studentId={STUDENT_ID} />)

    // 统计条(重复获得 2 次计入)
    expect(await screen.findByText(/共收集/)).toHaveTextContent('共收集 3 张 · 标星 1 · 重复获得 2 次')
    // 六类分组统计条:空组也显示 0
    const typeStrip = screen.getByRole('list', { name: '按类型统计' })
    expect(within(typeStrip).getByText('角色', { exact: false })).toBeInTheDocument()
    expect(typeStrip).toHaveTextContent('角色 1')
    expect(typeStrip).toHaveTextContent('技能 1')
    expect(typeStrip).toHaveTextContent('知识 1')
    expect(typeStrip).toHaveTextContent('装扮 0')
    // 稀有度分布
    const rarityStrip = screen.getByRole('list', { name: '按稀有度统计' })
    expect(rarityStrip).toHaveTextContent('常见 1')
    expect(rarityStrip).toHaveTextContent('稀有 1')
    expect(rarityStrip).toHaveTextContent('传说 1')
    expect(rarityStrip).toHaveTextContent('特别 0')
    // 最近获得(新→旧,重复角标)
    expect(screen.getByText('最近获得')).toBeInTheDocument()
    expect(screen.getByText('胖哒角色卡')).toBeInTheDocument()
    expect(screen.getByText(/稀有 · 2026-09-12 获得/)).toBeInTheDocument()
    expect(screen.getByText(/重复 ×2/)).toBeInTheDocument()
    // 只读:无标星/购买等 mutation 入口
    expect(screen.queryByRole('button', { name: /标星|收藏|购买/ })).not.toBeInTheDocument()
  })

  it('语言切换保留角色、收藏原文与已载数据，固定状态和统计改为英文', async () => {
    const charactersRequest = vi.spyOn(teacherApi, 'fetchTeacherStudentCharacters').mockResolvedValue({
      roster: null,
      characters: [makeCharacter({ id: 'raw-character', name: '角色卡', speciesOrType: '当前主角', personality: '素材就绪', stageStatus: 'protagonist', source: 'custom' })],
    })
    const collectionRequest = vi.spyOn(teacherApi, 'fetchTeacherStudentCollection').mockResolvedValue(overviewOf([
      makeCard({ id: 'raw-card', title: '稀有度分布', type: 'character', rarity: 'rare', duplicateCount: 2 }),
    ]))
    const { container } = render(<>
      <StudentCharactersPanel studentId={STUDENT_ID} />
      <StudentCollectionPanel studentId={STUDENT_ID} />
    </>)
    await screen.findByText('当前主角（1）')
    await screen.findByText(/共收集/)
    const character = screen.getByRole('article', { name: '角色 角色卡' })
    const cardRow = container.querySelector('.tb-item')
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('article', { name: 'Character 角色卡' })).toBe(character)
    expect(within(character).getByText('角色卡')).toBeInTheDocument()
    expect(within(character).getByText('当前主角 · 素材就绪')).toBeInTheDocument()
    expect(within(character).getByText('Asset version v1 · Custom')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'The illustration of 角色卡 is still being prepared' })).toBeInTheDocument()
    expect(screen.getByText('Current lead (1)')).toBeInTheDocument()
    expect(screen.getByRole('list', { name: 'Cards by type' })).toHaveTextContent('Characters 1')
    expect(screen.getByRole('list', { name: 'Cards by rarity' })).toHaveTextContent('Rare 1')
    expect(screen.getByText('稀有度分布')).toBeInTheDocument()
    expect(container.querySelector('.tb-item')).toBe(cardRow)
    expect(screen.getByText(/Rare · Obtained 2026-09-10/)).toHaveTextContent('Duplicates ×2')
    expect(charactersRequest).toHaveBeenCalledOnce()
    expect(collectionRequest).toHaveBeenCalledOnce()
    expect(screen.queryByRole('button')).not.toBeInTheDocument()
  })

  it('每日知识卡切换语言只替换冻结文案，不重复读取或重置卡牌', async () => {
    const card = makeDailyCard({
      topic: {
        id: 'topic-open-string', title: '空弦认识', category: '基础', verifiedFact: '空弦就是不按品格直接拨响的弦。',
        childFriendlyExplanation: '拨动空弦时，琴弦会自由振动并发出声音。', sourceNote: '教研整理',
        copyVersion: 3, sourceReferences: [sourceReference], practiceTip: '依次拨动六根空弦', safeExamples: ['依次拨动六根空弦'],
        translations: { en: { sourceHash: 'frozen-topic', title: 'Open strings', verifiedFact: 'An open string is played without fretting.', childFriendlyExplanation: 'An open string vibrates freely.', sourceNote: 'Reviewed lesson notes', practiceTip: 'Pluck each open string in order.', characterNames: ['Panda'] } },
      },
    })
    const request = vi.spyOn(teacherApi, 'fetchTeacherStudentDailyKnowledgeCards').mockResolvedValue([card])
    const { container } = render(<StudentDailyKnowledgeCardsPanel studentId={STUDENT_ID} />)
    await screen.findByRole('heading', { name: '空弦认识' })
    expect(screen.getByRole('link', { name: '休止符时值' })).toHaveAttribute('href', sourceReference.url)
    const item = container.querySelector('.txshow-daily-card-item')
    const image = screen.getByRole('img', { name: '空弦认识角色冒险插画' })
    expect(container.querySelector('.daily-knowledge-card-tip')).toHaveTextContent('依次拨动六根空弦')
    expect(container.querySelector('.daily-knowledge-card-tip')).not.toHaveTextContent(card.topic.verifiedFact)
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('heading', { name: 'Open strings' })).toBeInTheDocument()
    expect(screen.getByText('An open string vibrates freely.')).toBeInTheDocument()
    expect(screen.getByRole('link', { name: 'Rest Duration' })).toHaveAttribute('href', sourceReference.url)
    expect(container.querySelector('.daily-knowledge-card-tip')).toHaveTextContent('Pluck each open string in order.')
    expect(screen.getByRole('img', { name: 'Open strings character adventure illustration' })).toBe(image)
    expect(container.querySelector('.txshow-daily-card-item')).toBe(item)
    expect(request).toHaveBeenCalledOnce()
    await act(async () => { await i18n.changeLanguage('zh') })
    expect(screen.getByRole('heading', { name: '空弦认识' })).toBeInTheDocument()
    expect(request).toHaveBeenCalledOnce()
  })

  it('每日知识卡的固定状态和分类随语言切换，主题与角色名保持原样', async () => {
    const card = makeDailyCard({
      status: 'generating', imageMimeType: null, width: null, height: null,
      topic: {
        id: 'topic-open-string', title: '固定主题原文', category: '基础', verifiedFact: '事实', childFriendlyExplanation: '知识', sourceNote: '来源',
        translations: { en: { sourceHash: 'frozen-topic', title: 'Open strings', verifiedFact: 'Fact', childFriendlyExplanation: 'Knowledge', sourceNote: 'Source', practiceTip: 'Try it', characterNames: ['Panda'] } },
      },
      characters: [{ id: 'char-panda', name: '原始角色名', role: 'protagonist' }],
    })
    installShowcaseServer({ dailyCards: [card] })
    render(<StudentDailyKnowledgeCardsPanel studentId={STUDENT_ID} />)
    expect(await screen.findByText('插画生成中')).toBeInTheDocument()
    expect(screen.getByText('今日吉他小知识')).toBeInTheDocument()
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByText('Preparing illustration')).toBeInTheDocument()
    expect(screen.getByText('Guitar fact of the day')).toBeInTheDocument()
    expect(screen.getByText('Open strings')).toBeInTheDocument()
    expect(screen.queryByText('固定主题原文')).not.toBeInTheDocument()
    expect(screen.queryByText('原始角色名')).not.toBeInTheDocument()
  })

  it('旧每日卡英文提示未冻结时隐藏提示行，事实保持可读', async () => {
    const card = makeDailyCard({ topic: {
      id: 'old-card-topic', title: '旧知识卡', verifiedFact: '琴弦会振动。', childFriendlyExplanation: '琴弦会振动。',
      translations: { en: { sourceHash: 'legacy', title: 'Legacy card', childFriendlyExplanation: 'Strings vibrate.', sourceNote: 'Lesson notes' } },
    } })
    vi.spyOn(teacherApi, 'fetchTeacherStudentDailyKnowledgeCards').mockResolvedValue([card])
    const { container } = render(<StudentDailyKnowledgeCardsPanel studentId={STUDENT_ID} />)
    await screen.findByRole('heading', { name: '旧知识卡' })
    expect(container.querySelector('.daily-knowledge-card-tip')).toBeNull()
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByText('Strings vibrate.')).toBeInTheDocument()
    expect(container.querySelector('.daily-knowledge-card-tip')).toBeNull()
  })

  it('卡牌收藏空态:还没有收集到卡牌', async () => {
    installShowcaseServer({ collection: overviewOf([]) })
    render(<StudentCollectionPanel studentId={STUDENT_ID} />)
    expect(await screen.findByText('还没有收集到卡牌。')).toBeInTheDocument()
  })

  it('固定读取错误随语言切换，未知服务端错误保持原文且不重发请求', async () => {
    const charactersRequest = vi.spyOn(teacherApi, 'fetchTeacherStudentCharacters').mockRejectedValue(new Error('offline'))
    const collectionRequest = vi.spyOn(teacherApi, 'fetchTeacherStudentCollection').mockRejectedValue(new ApiError(404, '读取卡牌收藏失败，请稍后再试。'))
    render(<>
      <StudentCharactersPanel studentId={STUDENT_ID} />
      <StudentCollectionPanel studentId={STUDENT_ID} />
    </>)
    await screen.findByText('读取角色失败，请稍后再试。')
    await screen.findByText('读取卡牌收藏失败，请稍后再试。')
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByText('Characters could not be loaded. Please try again later.')).toBeInTheDocument()
    expect(screen.getByText('读取卡牌收藏失败，请稍后再试。')).toBeInTheDocument()
    expect(charactersRequest).toHaveBeenCalledOnce()
    expect(collectionRequest).toHaveBeenCalledOnce()
  })

  it('越权/学员不存在:三视图都如实显示服务端 404「学员不存在」', async () => {
    installShowcaseServer({ notFound: true })
    render(<>
      <StudentCharactersPanel studentId="mock-stranger" />
      <StudentDailyKnowledgeCardsPanel studentId="mock-stranger" />
      <StudentCollectionPanel studentId="mock-stranger" />
    </>)
    const alerts = await screen.findAllByRole('alert')
    expect(alerts).toHaveLength(3)
    for (const alert of alerts) expect(alert).toHaveTextContent('学员不存在')
    // 出错时不渲染任何空态假象
    expect(screen.queryByText('还没有每日知识卡。')).not.toBeInTheDocument()
    expect(screen.queryByText('还没有收集到卡牌。')).not.toBeInTheDocument()
  })

  it('teacher daily-card view shows the saved rollout eligibility without pretending queued art is generating', async () => {
    installShowcaseServer({ dailyCards: [makeDailyCard({ id: 'closed-art', status: 'queued',
      generationAvailability: { enabled: false, code: 'DAILY_CARD_GENERATION_NOT_OPEN' } })] })
    render(<StudentDailyKnowledgeCardsPanel studentId={STUDENT_ID} />)
    expect((await screen.findAllByText(/每日冒险插画尚未开放/)).length).toBeGreaterThan(0)
    expect(screen.queryByText('正在准备今日插画…')).not.toBeInTheDocument()
    expect(screen.queryByText('插画生成中')).not.toBeInTheDocument()
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getAllByText(/Practice, check-in and card eligibility are saved/).length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: /Retry|Generate/ })).not.toBeInTheDocument()
  })
})
