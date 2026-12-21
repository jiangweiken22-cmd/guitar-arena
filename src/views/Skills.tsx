import { useEffect, useMemo, useRef, useState, type ComponentProps, type CSSProperties } from 'react'
import { MotionConfig, motion } from 'motion/react'
import { useTranslation } from 'react-i18next'
import i18n from '../i18n'
import { ArrowLeft, Check, ChevronRight, ClipboardList, GitBranch, Guitar, Medal, Music2, Play, Search, Sparkles, Sprout, Target, Upload, Video } from 'lucide-react'
import { canCraftSkill, craftSkill, skillLevel, type Progress } from '../domain/progress'
import { AppDialog } from '../components/AppDialog'
import { BRANCH_META, GUITAR_CLASSES, isVideoVerifiableTechnique, TECHNIQUE_BY_ID, TECHNIQUES, type TechniqueId } from '../domain/skills'
import { LEVEL_LEGEND, SKILL_ICONS, SKILL_ICONS_LEGACY, SKILL_INFO } from '../domain/skillRoadmap'
import { CHART_NODE_H, CHART_NODE_W, MOBILE_SKILL_CHARTS, mobileSkillEdge, NODE_ILLUSTRATION, NODE_ILLUSTRATION_LEGACY, NODE_ILLUSTRATION_OPAQUE, NODE_OURS, OURS_TO_NODE, SKILL_CARDS, TECHNIQUE_ILLUSTRATION_EXTRA, type ChartSpec } from '../domain/skillChart'
import { SkillGrowthTree } from '../components/SkillGrowthTree'
import { getRecord } from '../lib/db'
import { getSessionRevision, getSessionUser, hasRole } from '../lib/api/auth'
import { CloudMessageBoard } from '../components/teacher/CloudMessageBoard'
import { ApiError } from '../lib/api/client'
import { loadMySkillRatings, TIER_META, type SkillRatings } from '../domain/skillRating'
import { fetchSkillsOverview, type SkillOverviewItem } from '../lib/api/skills'
import { techniqueIdsFromServerDraft } from '../lib/api/scoreSync'
import { completeMyAssignment, fetchMyAssignments, fetchMyVideos, fetchReferenceVideos, type MyVideoRow, type PracticeAssignmentView, type ReferenceVideoRow } from '../lib/api/teacher'
import { ASSIGNMENT_STATUS_LABEL, techniqueName } from '../components/teacher/shared'
import { uploadReferenceVideoToServer } from '../components/teacher/SkillVideoAdmin'
import { FretboardTrainer } from '../components/FretboardTrainer'
import { KnowledgeJourney } from '../components/KnowledgeJourney'
import { WeeklyProgressSummary } from '../components/progress/WeeklyProgressSummary'
import { loadSkillVideoLibrary, saveSkillVideoLibrary, type SkillVideoItem } from '../lib/skillVideos'
import { usePracticeGoal } from '../lib/practiceGoal'
import { CompactStatsAllocationCard } from './StatsPage'
import { type StoredScore, resolveStoredScore, blobPreviewUrl, releaseBlobPreviewUrl, MAX_STORED_VIDEO_BYTES, GuideLine, learnerDailyGoalMinutes, learnerTimezone, useToday, useProtagonistPresentation } from './shared'
import { currentSessionUsername } from '../domain/accounts'
import { displayVideoTitle } from '../domain/videoTitle'
import { GUITAR_FACTIONS, GUITAR_FACTION_BY_ID, factionsForTechnique, isGuitarFactionId, type GuitarFactionId } from '../domain/factions'
import { readActiveFaction, subscribeActiveFaction } from '../domain/factionStorage'
import { dedupeTimestampsBySecond, extractVideoTimestamps, seekAndPlayVideo } from '../lib/videoTimestamps'
import { AiGuitarTutorPanel } from '../components/ai-tutor/AiGuitarTutorPanel'
import BitmapImage from '../components/BitmapImage'
import './skills.css'
import '../components/progress/weekly-progress-summary.css'
import '../styles/ai-tutor-remote-v8.css'
import '../styles/remote-teaching-v85.css'

function fallbackLearnerFaction(progress?: Progress): GuitarFactionId | null {
  const raw = (progress as { guitarFaction?: unknown } | undefined)?.guitarFaction
  if (isGuitarFactionId(raw)) return raw
  if (progress?.guitarClass === 'fingerstyle') return 'fingerstyle'
  if (progress?.guitarClass === 'classical') return 'classical'
  if (progress?.guitarClass === 'folk') return 'strum_vocal'
  return null
}

function useLearnerActiveFaction(progress?: Progress): GuitarFactionId | null {
  const username = currentSessionUsername()
  const [storedFaction, setStoredFaction] = useState<GuitarFactionId | null>(() => readActiveFaction(username))

  useEffect(() => {
    setStoredFaction(readActiveFaction(username))
    return subscribeActiveFaction(username, (nextFaction) => {
      setStoredFaction(nextFaction)
    })
  }, [username])

  return storedFaction ?? fallbackLearnerFaction(progress)
}

function formatTechniqueCardBuff(tier: string | undefined, lit: boolean, english: boolean): string {
  if (tier === 'S') return english ? '+2 ATK / +2 HP' : '+2攻/+2防'
  if (tier === 'A') return english ? '+2 ATK / +1 HP' : '+2攻/+1防'
  if (tier === 'B' || lit) return english ? '+1 ATK / +1 HP' : '+1攻/+1防'
  if (tier === 'C') return english ? '+1 ATK' : '+1攻'
  if (tier === 'D') return english ? '+1 HP' : '+1防'
  return english ? '+ATK/HP' : '+攻防'
}

const SKILL_SCROLL_COPY: Record<TechniqueId, string> = {
  'single-note': '看准品格，让每个音都站得稳',
  'open-string': '松开手指，空弦也能唱歌',
  'string-change': '换弦不停顿，像小溪一样流过去',
  chord: '手指搭好小房子，一起按下去',
  'chord-change': '换和弦像换舞步，跟着拍子走',
  'down-strum': '跟着鼓点，手腕像柳叶一样落下',
  'up-strum': '轻轻一挑，像风吹过风铃',
  'melody-flow': '把每个音串成一条会唱歌的线',
  'rhythm-flow': '上下扫成一片，节奏就站稳了',
}

/* 在练技能卡图标(20261001 原型批次:白卡友好 3D 黏土小插画,透明底);缺图回退到同批次中性徽章。 */
const skillIconAsset = (id: TechniqueId) => `./assets/generated/prototype-skill-card-${id}-20261001-transparent.png`
const skillIconAssetLegacy = (id: TechniqueId) => `./assets/generated/skill-${id}-20260907.webp`
const SKILL_ICON_FALLBACK = './assets/generated/prototype-skill-card-medallion-20261001-transparent.png'
const SKILL_ICON_FALLBACK_LEGACY = './assets/generated/skill-medallion-20260907.webp'
/** 图标回退链:20261001 新徽章 → 2026-09 旧水彩(并存期) → 新中性徽章 → 旧中性徽章。 */
const skillIconChain = (...srcs: (string | undefined)[]) => srcs.filter((src): src is string => Boolean(src)).flatMap((src) =>
  /prototype-skill-(?:card|node|branch)-.*-20261001-transparent\.png$/.test(src) ? [src.replace(/\.png$/, '-192.webp'), src] : [src])
/** 详情/竖卡插画回退链:新 ill 抠图版 → 新 ill 不透明版 → 旧 ill → 技能树入口通用图。 */
const skillIllChain = (nodeName: string | undefined) => skillIconChain(nodeName ? NODE_ILLUSTRATION[nodeName] : undefined, nodeName ? NODE_ILLUSTRATION_OPAQUE[nodeName] : undefined, nodeName ? NODE_ILLUSTRATION_LEGACY[nodeName] : undefined, './assets/generated/icon-entry-skilltree-20260917.jpg')

/** One requested illustration size; on failure clear srcSet before BitmapImage advances. */
export function SkillIllustration({ srcs, sizes, ...props }: Omit<ComponentProps<typeof BitmapImage>, 'srcSet'> & { sizes: string }) {
  const [failed, setFailed] = useState(false)
  const source = srcs[0]
  const [previousSource, setPreviousSource] = useState(source)
  if (previousSource !== source) {
    setPreviousSource(source)
    setFailed(false)
  }
  const small = source.replace(/\.png$/, '-384.webp')
  const large = source.replace(/\.png$/, '-768.webp')
  return <BitmapImage {...props} srcs={[large, ...srcs]} sizes={sizes}
    srcSet={failed ? undefined : `${small} 384w, ${large} 768w`}
    onError={() => setFailed(true)} decoding="async" />
}

// Match existing CSS before mounting: CSS-hidden img elements still fetch eagerly.
function useSkillArtworkLayout() {
  const read = () => ({
    desktop: window.matchMedia?.('(min-width: 1024px)').matches ?? false,
    illustrated: (window.matchMedia?.('(min-width: 1024px)').matches ?? false)
      || (window.matchMedia?.('(min-width: 768px) and (min-height: 501px)').matches ?? false),
  })
  const [layout, setLayout] = useState(read)
  useEffect(() => {
    if (!window.matchMedia) return
    const queries = ['(min-width: 1024px)', '(min-width: 768px) and (min-height: 501px)'].map((query) => window.matchMedia(query))
    const update = () => setLayout(read())
    queries.forEach((query) => query.addEventListener('change', update))
    return () => queries.forEach((query) => query.removeEventListener('change', update))
  }, [])
  return layout
}
// Only call this for fixed UI/curriculum text, never learner or teacher content.
function useSkillText() {
  const { t, i18n } = useTranslation('skills')
  return (text: string, values?: Record<string, unknown>) => {
    const options = { ns: 'skills', keySeparator: false as const, nsSeparator: false as const, defaultValue: text, ...values }
    if (i18n.resolvedLanguage?.startsWith('en') && !i18n.exists(text, { ...options, lng: 'en', fallbackLng: false })) {
      return String(t('暂无英文译文：{{name}}', { ...options, name: text }))
    }
    return String(t(text, options))
  }
}
const matchesSkill = (text: string, keyword: string) => text.toLocaleLowerCase().includes(keyword)
  || String(i18n.getFixedT('en', 'skills')(text, { keySeparator: false, nsSeparator: false, defaultValue: text })).toLocaleLowerCase().includes(keyword)
const SERVER_SKILL_LABEL: Record<SkillOverviewItem['state'], string> = { none: '未涉及', involved: '本曲涉及', practicing: '练习中', mastered: '已掌握' }
const syncedTeacherRating = (id: TechniqueId, overview: SkillOverviewItem[] | null, ratings: SkillRatings) => {
  const skill = overview?.find((item) => item.id === id)
  if (!skill?.teacherTier) return undefined
  return { tier: skill.teacherTier, note: ratings[id]?.tier === skill.teacherTier ? ratings[id]?.note : undefined }
}

/**
 * P1 学习路径摘要：把服务端四态压缩成「正在学习 / 下一步 / 已掌握」三组。
 * 这里仅复制服务端状态，不从练习时长推断掌握，也不把老师等级替换成成长状态。
 */
function SkillPathSummary({ skills, status, onRetry, s }: { skills: SkillOverviewItem[] | null; status: 'loading' | 'ready' | 'error'; onRetry: () => void; s: (text: string, values?: Record<string, unknown>) => string }) {
  const learning = (skills ?? []).filter((skill) => skill.state === 'practicing' || skill.state === 'involved')
  const mastered = (skills ?? []).filter((skill) => skill.state === 'mastered')
  const next = learning.find((skill) => skill.state === 'practicing') ?? learning.find((skill) => skill.state === 'involved')
  const names = (items: SkillOverviewItem[]) => items.slice(0, 3).map((item) => s(item.name)).join(' · ')
  const group = (label: string, items: SkillOverviewItem[], className: string, empty: string) => <article className={`sk-path-card ${className}`}>
    <div className="sk-path-card-head"><b>{s(label)}</b><span>{items.length}</span></div>
    <p>{items.length ? names(items) : s(empty)}</p>
  </article>
  return <section className="sk-path-summary" aria-label={s('学习路径摘要')}>
    <div className="sk-path-summary-head"><h2>{s('现在练什么，下一步是什么')}</h2>{status === 'ready' && <small>{s('练熟每一项小技巧，老师点评也会同步点亮')}</small>}</div>
    {status === 'loading' ? <p role="status">{s('正在读取技能状态…')}</p> : status === 'error' ? <div><p role="alert">{s('技能状态暂时无法读取，请重试。')}</p><button type="button" onClick={onRetry}>{s('重新读取技能状态')}</button></div> : <div className="sk-path-grid">
      {group('正在学习', learning, 'is-learning', '还没有正在练的技巧。')}
      {group('下一步', next ? [next] : [], 'is-next', next ? '从这一项开始练习。' : '先确认一张曲谱，生成下一步。')}
      {group('已掌握', mastered, 'is-mastered', '完成老师或视频复核后会显示在这里。')}
    </div>}
  </section>
}

/* 可靠练习打卡生效时的鼓励语,按累计打卡次数轮换 */

export function Skills({ progress, update, onBack, onVideo, onTeacherBoard, onFullTree, onView }: { progress: Progress; update: (next: Progress) => void; onBack?: () => void; onVideo: () => void; onTeacherBoard: () => void; onFullTree: () => void; onView?: (view: any) => void }) {
  const s = useSkillText()
  const artworkLayout = useSkillArtworkLayout()
  const [currentScore, setCurrentScore] = useState<Pick<StoredScore, 'title' | 'detectedTechniqueIds'>>()
  const [ratings, setRatings] = useState<SkillRatings>({})
  const [overviewSkills, setOverviewSkills] = useState<SkillOverviewItem[] | null>(null)
  const [overviewStatus, setOverviewStatus] = useState<'loading' | 'ready' | 'error'>('loading')
  const [overviewRead, setOverviewRead] = useState(0)
  const [notice, setNotice] = useState('')
  const [noticeValues, setNoticeValues] = useState<Record<string, unknown>>({})
  /* 在练节点可直接打开技能详情(参考图每行末尾的 >):详情弹窗与技能树子页面共用同一组件 */
  const [library, setLibrary] = useState<SkillVideoItem[]>([])
  const [referenceVideos, setReferenceVideos] = useState<ReferenceVideoRow[]>([])
  const [detailNode, setDetailNode] = useState<string | null>(null)
  const [fullTreeOpen, setFullTreeOpen] = useState(false)
  const [branchQuery, setBranchQuery] = useState('')
  const [activeBranchId, setActiveBranchId] = useState<string | null>(null)
  const english = Boolean(i18n.resolvedLanguage?.startsWith('en'))
  const copy = (zh: string, en: string) => (english ? en : zh)
  const isTeacher = hasRole(getSessionUser(), 'teacher')
  const protagonist = useProtagonistPresentation(progress)
  const activeFactionId = useLearnerActiveFaction(progress)
  const matchingBranches = useMemo(() => {
    const keyword = branchQuery.trim().toLocaleLowerCase()
    if (!keyword) return SKILL_CARDS
    return SKILL_CARDS.filter((card) => [card.title, card.note, ...card.nodes.map((node) => node.name)].some((value) => matchesSkill(value, keyword)))
  }, [branchQuery])
  useEffect(() => {
    if (!branchQuery.trim()) return
    if (matchingBranches.length === 1) {
      setActiveBranchId((current) => current === matchingBranches[0].id ? current : matchingBranches[0].id)
    }
  }, [branchQuery, matchingBranches])
  useEffect(() => {
    let active = true
    const username = currentSessionUsername()
    const stillCurrent = () => active && (!username || currentSessionUsername() === username)
    void loadMySkillRatings().then((value) => { if (stillCurrent()) setRatings(value) })
    void loadSkillVideoLibrary().then((value) => { if (stillCurrent()) setLibrary(value) })
    /* 服务端示范视频(所有绑定学员可见);拉取失败回落本机库,播放处如实标注来源 */
    void fetchReferenceVideos().then((value) => { if (stillCurrent()) setReferenceVideos(value) }).catch(() => { if (stillCurrent()) setReferenceVideos([]) })
    const loadCurrentScore = async () => {
      setOverviewStatus('loading')
      const [remote, local] = await Promise.allSettled([
        fetchSkillsOverview(),
        getRecord<StoredScore>('scores', 'current'),
      ])
      if (!stillCurrent()) return
      if (remote.status === 'fulfilled') {
        setOverviewSkills(remote.value.skills)
        setOverviewStatus('ready')
        const score = remote.value.currentScore
        /* 服务端是在线权威;空 currentScore 是真实空态,不要用旧本地谱覆盖。 */
        setCurrentScore(score ? { title: score.title, detectedTechniqueIds: score.techniqueCandidates } : undefined)
        setNotice('')
        return
      }
      setOverviewStatus('error')
      /* 断网/旧服务端时回落本地;坏缓存不会阻塞技能树其余内容。
         Wave 4:候选为空时先从本地识谱摘要快照恢复(与练习页 applyCurrent 同一证据函数,
         两端离线口径一致;只按 evidence 字段恢复,不猜测)。 */
      if (local.status === 'fulfilled' && local.value) {
        try {
          const resolved = await resolveStoredScore(local.value)
          if (stillCurrent()) {
            const recoveredIds = resolved.detectedTechniqueIds.length
              ? resolved.detectedTechniqueIds
              : techniqueIdsFromServerDraft(local.value.recognition ?? resolved.draft, resolved.draft)
            setCurrentScore({ title: resolved.title, detectedTechniqueIds: recoveredIds })
            setNotice('')
          }
          return
        } catch { /* malformed legacy score: show honest empty state below */ }
      }
      if (stillCurrent()) {
        setCurrentScore(undefined)
        setNotice(local.status === 'rejected' ? '暂时无法读取已确认乐谱；技能树仍可查看。' : '')
      }
    }
    void loadCurrentScore()
    return () => { active = false }
  }, [overviewRead])
  const craft = (id: TechniqueId) => {
    try {
      update(craftSkill(progress, id))
      setNotice('已合成「{{name}}」'); setNoticeValues({ name: TECHNIQUE_BY_ID[id].name })
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '暂时无法合成')
    }
  }
  const currentTechniqueIds = currentScore?.detectedTechniqueIds ?? []
  const feedback = overviewSkills?.flatMap((skill) => skill.lastEvidence?.type === 'teacher' && skill.lastEvidence.createdAt
    ? [{ text: `${s(skill.name)} · ${skill.teacherTier ? s('老师评级 {{tier}}', { tier: skill.teacherTier }) : s('老师已更新反馈')}`, at: skill.lastEvidence.createdAt, source: 'teacher' as const }]
    : []).sort((a, b) => b.at.localeCompare(a.at)).map((item) => ({ ...item, at: item.at.slice(0, 10) })) ?? []
  const techniqueState = (technique: (typeof TECHNIQUES)[number]) => {
    const skill = overviewSkills?.find((item) => item.id === technique.id)
    const detected = currentTechniqueIds.includes(technique.id)
    return { skill, detected, lit: skill?.state === 'mastered' }
  }
  /* 琴艺卷轴节点(参考图重制):图标 + 名称/LV 徽章 + 进度条 + 状态胶囊;组合技带「合成技能」按钮 */
  const skillNode = (technique: (typeof TECHNIQUES)[number]) => {
    const state = techniqueState(technique)
    const badge = state.skill ? SERVER_SKILL_LABEL[state.skill.state] : '状态未同步'
    const stateHint = state.lit ? '掌握状态与等级已同步。' : state.detected ? '本曲已识别，上传演奏视频后由 AI 或老师复核' : '上传演奏视频，由 AI 或老师复核后点亮'
    const rating = syncedTeacherRating(technique.id, overviewSkills, ratings)
    /* 诚实口径:只有视频可复核的技巧标「在练中」;和弦/品位/上下扫等在老师确认前恒显「待确认」 */
    const pill = state.lit ? null : { text: badge, cls: state.skill?.state === 'practicing' ? 'sk-pill-practicing' : 'sk-pill-pending' }
    /* 图谱外技巧(空弦控制)的大图走 TECHNIQUE_ILLUSTRATION_EXTRA 直挂,不回退到通用图标 */
    const extraIll = TECHNIQUE_ILLUSTRATION_EXTRA[technique.id]
    const illustration = NODE_ILLUSTRATION[OURS_TO_NODE[technique.id] ?? ''] ?? extraIll?.transparent
    /* 图谱未收录的技巧(如空弦控制)也用技巧名开详情:弹窗内按名兜底解析,不留死路 */
    const detailNodeName = OURS_TO_NODE[technique.id] ?? technique.name
    return <article key={technique.id} data-progress-state={state.skill?.state ?? 'unsynced'} className={`sd-skill-node ${state.lit ? 'is-lit' : 'is-locked'}${state.detected ? ' is-current' : ''}${state.skill?.state === 'practicing' ? ' is-practicing' : ''}`}>
      {artworkLayout.illustrated && illustration
        ? <SkillIllustration className="sk-node-ill" srcs={OURS_TO_NODE[technique.id] ? skillIllChain(OURS_TO_NODE[technique.id]) : skillIconChain(extraIll?.transparent, extraIll?.opaque)} sizes={artworkLayout.desktop ? '(min-width: 1600px) 400px, 30vw' : '45vw'} alt="" aria-hidden="true" loading="lazy" />
        : <BitmapImage className="sd-skill-icon" srcs={skillIconChain(skillIconAsset(technique.id), skillIconAssetLegacy(technique.id), SKILL_ICON_FALLBACK, SKILL_ICON_FALLBACK_LEGACY)} width={192} height={192} decoding="async" loading="lazy" alt={s("{{name}}技能图标", { name: s(technique.name) })} />}
      <div className="sk-node-body">
        <span className="sk-node-titleline">
          <span className="sd-skill-name">{s(technique.name)}</span>
          <span className="sd-skill-level">{s(badge)}</span>
          {rating && <span className={`sd-skill-tier tier-${rating.tier}`} title={s("老师评定：{{tier}}（{{grade}}级）{{note}}", { tier: s(TIER_META[rating.tier].name), grade: rating.tier, note: rating.note ? ` · ${rating.note}` : '' })}>{s(TIER_META[rating.tier].name)} {rating.tier}</span>}
        </span>
        <span className="sd-skill-desc">{s(SKILL_SCROLL_COPY[technique.id])}</span>
        {(() => {
          const linkedFactions = factionsForTechnique(technique.id)
          if (linkedFactions.length === 0) return null
          const buffText = formatTechniqueCardBuff(rating?.tier, state.lit, english)
          const names = linkedFactions.map((f) => (english ? f.nameEn : f.name)).join(' / ')
          return (
            <span className={`v8-skill-faction-badge${state.lit || rating ? ' is-active-buff' : ''}`}>
              ⚡ {copy(`赋能【${names}】卡牌 ${buffText}`, `Empowers [${names}] cards ${buffText}`)}
            </span>
          )
        })()}
        {state.skill && <small className="sd-skill-hint">{s("相关练习 {{count}} 次 · {{minutes}} 分钟", { count: state.skill.practice.count, minutes: state.skill.practice.minutes })}</small>}
        <small className="sd-skill-hint">{s(technique.description)} {s(stateHint)}</small>
        {rating?.note && <small className="sd-skill-teacher-note">{s("老师评语（本机缓存）：")}{rating.note}</small>}
      </div>
      {/* 底行:状态胶囊 + 详情入口(参考图右侧 在练/待确认 + > 进入技能详情) */}
      <span className="sk-node-foot">
        {pill && <span className={`sk-node-pill ${pill.cls}`}>{s(pill.text)}</span>}
        {detailNodeName && <button type="button" className="sk-node-open" aria-label={s("查看{{name}}技能详情", { name: s(technique.name) })} onClick={() => setDetailNode(detailNodeName)}><ChevronRight size={16} aria-hidden="true" /></button>}
      </span>
    </article>
  }
  const activeBranchCard = activeBranchId ? SKILL_CARDS.find((card) => card.id === activeBranchId) ?? null : null
  const branchLitCount = (card: ChartSpec) => card.nodes.filter((node) => node.ours && overviewSkills?.find((item) => item.id === node.ours)?.state === 'mastered').length

  return <main className="view-skills page skills-page sk-v7">
    {onBack && <button className="back" onClick={onBack}><ArrowLeft size={18} />{s("返回奖励")}</button>}
    <CompactStatsAllocationCard progress={progress} update={update} />

    <section className="sk-current-hero" aria-labelledby="skills-title">
      <div className="sk-current-copy">
        <p>{s("技能")}</p>
        <h1 id="skills-title" aria-label={s("我的在练技能")}>{s("我的在练")}<span>{s("技能")}</span></h1>
        <small>{s("选好方向，踏实练习，每一点进步都看得见！")}</small>
      </div>
      <section className="sk-hero-song" aria-labelledby="current-song-title">
        <p>{s("当前曲目")} <span className="sk-current-technique-label">{s("本曲待练技巧")}</span></p>
        <div><Target size={28} aria-hidden="true" /><span><b id="current-song-title">{currentScore?.title ?? s("尚未确认乐谱")}</b></span></div>
        {currentTechniqueIds.length > 0
          ? <>
            <ul className="sk-hero-tech-chips" aria-label={s("本曲待练技巧")}>
              {currentTechniqueIds.map((id) => {
                const state = techniqueState(TECHNIQUE_BY_ID[id])
                /* 与在练技能卡同一诚实口径:点亮=已掌握,练习中=服务端 practicing,其余待确认 */
                const pill = state.lit
                  ? { text: SERVER_SKILL_LABEL.mastered, cls: 'sk-pill-lit' }
                  : state.skill?.state === 'practicing'
                    ? { text: SERVER_SKILL_LABEL.practicing, cls: 'sk-pill-practicing' }
                    : { text: state.skill ? SERVER_SKILL_LABEL[state.skill.state] : '状态未同步', cls: 'sk-pill-pending' }
                return <li key={id} className="sk-hero-tech-chip"><b>{s(TECHNIQUE_BY_ID[id].name)}</b><em className={`sk-hero-tech-pill ${pill.cls}`}>{s(pill.text)}</em></li>
              })}
            </ul>
            <small className="sk-detection-note">{s("自动识别的技巧只作为练习提示；点亮与升级以演奏视频分析或老师复核为准。")}</small>
          </>
          : <>
            <small className="sk-hero-tech-empty">{s("当前没有在练技法。到「练习」页确认一张乐谱后，这里会列出这首曲子要练的技巧。")}</small>
            {!currentScore && (
              <div className="sk-hero-empty-actions">
                <button
                  type="button"
                  className="sk-go-practice-btn"
                  onClick={() => {
                    if (onView) onView('practice')
                    else window.location.hash = '#practice'
                  }}
                >
                  <Music2 size={16} aria-hidden="true" />
                  {copy('去练习室选曲谱', 'Choose a score in Studio')}
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
              </div>
            )}
          </>}
      </section>
      <aside className="sk-hero-companion" aria-label={s("{{name}}陪练伙伴", { name: protagonist.name })}>
        <BitmapImage srcs={[protagonist.asset, './assets/generated/avatar-default-pangda-20260918-transparent-1024.webp']} alt="" aria-hidden="true" data-image-fallback="character" />
        <p>{s("慢慢来，")}<br />{s("你已经很棒了！")}</p>
      </aside>
    </section>

    {(() => {
      const isTechniqueEmpowered = (id: TechniqueId) =>
        Boolean(
          overviewSkills?.find((item) => item.id === id)?.state === 'mastered'
          || syncedTeacherRating(id, overviewSkills, ratings)
          || (progress.passedScoreKeysByTechnique?.[id]?.length ?? 0) > 0,
        )
      const empoweredCount = TECHNIQUES.filter((tech) => isTechniqueEmpowered(tech.id)).length
      const jumpTo = (target: string) => {
        if (onView) onView(target)
        else window.location.hash = `#${target}`
      }
      return (
        <section className="v8-faction-flywheel-bar" aria-label={copy('练琴赋能卡牌飞轮', 'Practice-to-Card Empowerment Flywheel')}>
          <div className="v8-flywheel-top">
            <div className="v8-flywheel-copy">
              <div className="v8-flywheel-title-row">
                <h2>⚡ {copy('练琴赋能卡牌飞轮', 'Skill-to-Card Power Flywheel')}</h2>
                <span className="v8-flywheel-stat-pill">
                  {copy(`已激活 ${empoweredCount}/${TECHNIQUES.length} 项技巧战力加成`, `${empoweredCount}/${TECHNIQUES.length} technique buffs active`)}
                </span>
              </div>
              <p>
                {copy(
                  '真练琴驱动真战力：每点亮或升级一项吉他技巧，对应阵营的精灵卡牌在对战中自动获得 +1~+2 攻击 / +1~+2 护甲生命！',
                  'Every mastered or upgraded guitar technique automatically grants +1~+2 ATK / +1~+2 HP to matching Guitar Faction Spirit Cards!',
                )}
              </p>
            </div>
            <div className="v8-flywheel-actions">
              <button type="button" className="v8-flywheel-btn" onClick={() => jumpTo('spiritCards')}>
                🃏 {copy('精灵卡册看加成', 'Spirit Deck Buffs')}
              </button>
              <button type="button" className="v8-flywheel-btn is-primary" onClick={() => jumpTo('friends')}>
                ⚔️ {copy('去伙伴对战检验战力', 'Test Power in Battle')}
              </button>
            </div>
          </div>
          <div className="v8-faction-strip v8-faction-strip-grid" role="list" aria-label={copy('六大吉他阵营赋能状态', 'Six Guitar Factions Empowerment')}>
            {GUITAR_FACTIONS.map((faction) => {
              const litCoreCount = faction.coreTechniques.filter((id) => isTechniqueEmpowered(id)).length
              const isAllegiance = activeFactionId === faction.id
              return (
                <div
                  key={faction.id}
                  role="listitem"
                  className={`v8-faction-mini-card${isAllegiance ? ' is-allegiance' : ''}`}
                  style={{
                    '--fac-color': faction.primaryColor,
                    '--fac-bg': faction.surfaceBg,
                    '--fac-badge': faction.badgeBg,
                    '--fac-border': faction.borderColor,
                  } as CSSProperties}
                >
                  <div className="v8-faction-mini-head">
                    <b className="v8-faction-mini-name">{english ? faction.nameEn : faction.name}</b>
                    <span className="v8-faction-kw">{english ? faction.keywordLabelEn : faction.keywordLabel}</span>
                  </div>
                  <small>
                    {copy(
                      `核心技 ${litCoreCount}/${faction.coreTechniques.length} 已赋能${isAllegiance ? ' · 主修' : ''}`,
                      `${litCoreCount}/${faction.coreTechniques.length} empowered${isAllegiance ? ' · Main' : ''}`,
                    )}
                  </small>
                </div>
              )
            })}
          </div>
        </section>
      )
    })()}

    <SkillPathSummary skills={overviewSkills} status={overviewStatus} onRetry={() => setOverviewRead((value) => value + 1)} s={s} />

    <WeeklyProgressSummary compact data={{
      source: overviewSkills ? 'cloud' : 'unknown',
      status: overviewStatus === 'ready' ? 'partial' : overviewStatus,
      feedback,
    }} onRetry={() => setOverviewRead((value) => value + 1)} onOpenFeedback={onTeacherBoard} />

    <div className={`sk-practice-zone${currentTechniqueIds.length === 0 ? ' is-empty-skills' : ''}`}>
      <div className={`sk-practice-head${currentTechniqueIds.length === 0 ? ' sr-only' : ''}`}>
        <h2 className="sk-practice-title">{s("在练技能")}</h2>
        <span className="sk-practice-sub">{s("专注当下，扎实提升")}</span>
      </div>
      <section className={`sd-panel sk-level-legend${currentTechniqueIds.length === 0 ? ' sr-only' : ''}`} aria-label={s("技能等级说明")}>
        <h2 className="sk-ribbon">{s("技能等级说明")}</h2>
        <div className="sk-level-grid">
          {LEVEL_LEGEND.map((level) => <div key={level.lv} className={`sk-level-card sk-level-${level.lv}`}>
            <span className="sk-level-pill-head"><span className="sk-level-badge">LV{level.lv}</span><b>{s(level.name)}</b></span><small>{s(level.note)}</small>
          </div>)}
        </div>
        <p className="sk-legend-note">{s("识别仅作练习提示，点亮与升级以演奏视频分析或老师复核为准。")}</p>
      </section>
      {currentTechniqueIds.length > 0 && <div className="sd-skill-tree current-skill-nodes" aria-label={s("本曲待练技巧节点")}>{currentTechniqueIds.map((id) => skillNode(TECHNIQUE_BY_ID[id]))}</div>}
      {currentTechniqueIds.length === 0 && <p className="onboarding-hint sk-practice-empty sr-only">{s("当前没有在练技巧。上传曲谱确认后，这里会出现这首曲子要练的技巧。")}</p>}
    </div>

    <section className="duo-sk-branches-card" aria-label={copy('六大吉他技能成长路线', 'Six Guitar Skill Routes')}>
      <div className="duo-sk-branches-top">
        <h2><GitBranch size={18} aria-hidden="true" /> {copy('六分支吉他技能路线', '6-Branch Guitar Skill Routes')}</h2>
        <label className="duo-sk-search">
          <Search size={15} aria-hidden="true" />
          <input
            value={branchQuery}
            onChange={(event) => setBranchQuery(event.target.value)}
            placeholder={copy('搜索节点或组合技…', 'Search skill nodes...')}
            aria-label={copy('搜索分支技能', 'Search branch skills')}
          />
        </label>
      </div>
      <div className="duo-sk-branch-pills">
        {SKILL_CARDS.map((card) => {
          const keyword = branchQuery.trim().toLocaleLowerCase()
          const dimmed = Boolean(keyword) && !matchesSkill(card.title, keyword) && !card.nodes.some((node) => matchesSkill(node.name, keyword))
          const isSelected = activeBranchId === card.id
          const trackedCount = card.nodes.filter((node) => node.ours).length
          const litCount = branchLitCount(card)
          return (
            <button
              key={card.id}
              type="button"
              aria-pressed={isSelected}
              className={`duo-sk-branch-pill${isSelected ? ' is-active' : ''}${dimmed ? ' is-dim' : ''}`}
              onClick={() => setActiveBranchId((prev) => (prev === card.id ? null : card.id))}
            >
              <span className="duo-sk-branch-pill-copy">
                <b>{s(card.title)}</b>
                <small>
                  {trackedCount > 0
                    ? copy(`${litCount}/${trackedCount} 已掌握 · ${card.nodes.length} 节点`, `${litCount}/${trackedCount} mastered · ${card.nodes.length} nodes`)
                    : s("{{count}} 个节点", { count: card.nodes.length })}
                </small>
              </span>
              <ChevronRight size={16} aria-hidden="true" />
            </button>
          )
        })}
      </div>
      {activeBranchCard && (
        <div className="duo-sk-inline-chart">
          <SkillChart
            spec={activeBranchCard}
            overviewSkills={overviewSkills}
            ratings={ratings}
            library={library}
            query={branchQuery}
            onOpen={setDetailNode}
          />
        </div>
      )}
    </section>

    <section className="practice-action-grid" aria-label={s("技能入口")}>
      <button type="button" className="practice-action-card sk-entry-tree" onClick={onFullTree}>
        <Sprout size={22} /><b>{s("吉他技能树")}</b><span>{s("从基础到进阶，探索更多可能")}</span><i>{s("进入子页面")} <ChevronRight size={12} aria-hidden="true" /></i>
        {artworkLayout.desktop && <BitmapImage className="sk-entry-art" srcs={[ './assets/generated/skills-tree-card-20260930-448.webp', './assets/generated/skills-tree-card-20260930.png', './assets/generated/icon-entry-skilltree-20260917.jpg' ]} width={448} height={448} decoding="async" loading="lazy" alt="" aria-hidden="true" />}
      </button>
      <button type="button" className="practice-action-card sk-entry-teacher teacher-board-link" onClick={onTeacherBoard}>
        <ClipboardList size={22} /><b>{s("老师评价")}</b><span>{s("让专业老师为你的演奏打分与建议")}</span><i>{s("进入子页面")} <ChevronRight size={12} aria-hidden="true" /></i>
        {artworkLayout.desktop && <BitmapImage className="sk-entry-art" srcs={[ './assets/generated/skills-teacher-card-20260930-448.webp', './assets/generated/skills-teacher-card-20260930.png', './assets/generated/skills-header-20260918.jpg' ]} width={448} height={448} decoding="async" loading="lazy" alt="" aria-hidden="true" />}
      </button>
    </section>
    <section className="skills-video-entry sd-panel"><Video size={26} aria-hidden="true" /><div><h2>{s("上传弹奏视频")}</h2><span>{s("让 AI 和老师一起看看你的进步吧！")}</span></div><button className="primary" onClick={onVideo}><Upload size={16} />{s("上传弹奏视频求点评")}<ChevronRight size={16} aria-hidden="true" /></button></section>
    {notice && <p className="notice" role="status">{i18n.exists(notice, { ns: 'skills', keySeparator: false, nsSeparator: false }) ? s(notice, { ...noticeValues, ...(typeof noticeValues.name === 'string' ? { name: s(noticeValues.name) } : {}) }) : notice}</p>}

    <section className="sk-full-tree-disclosure" aria-label={s("完整技能成长树")}>
      <button type="button" aria-expanded={fullTreeOpen} onClick={() => setFullTreeOpen((open) => !open)}>
        {s(fullTreeOpen ? "收起完整技能成长树" : "查看完整技能成长树")} <ChevronRight size={16} aria-hidden="true" />
      </button>
      {fullTreeOpen && <SkillGrowthTree />}
    </section>
    {detailNode && <SkillDetailModal nodeName={detailNode} overviewSkills={overviewSkills} progress={progress} ratings={ratings} isTeacher={isTeacher} library={library} onLibraryChange={setLibrary} serverVideos={referenceVideos} onServerVideosChange={setReferenceVideos} onCraft={craft} onVideo={onVideo} onClose={() => setDetailNode(null)} />}
  </main>
}

/* ── 技能详情弹窗:徽章图标 + 名称 + 等级 + 教学说明 + 状态 + 老师参考视频(可播放);
   laoshi 账号可直接在弹窗里为该技能上传/替换参考视频 ── */

function SkillDetailModal({ nodeName, overviewSkills, progress, ratings, isTeacher, library, onLibraryChange, serverVideos, onServerVideosChange, onCraft, onVideo, onClose }: {
  nodeName: string
  overviewSkills: SkillOverviewItem[] | null
  progress: Progress
  ratings: SkillRatings
  isTeacher: boolean
  library: SkillVideoItem[]
  onLibraryChange: (items: SkillVideoItem[]) => void
  serverVideos: ReferenceVideoRow[]
  onServerVideosChange: (rows: ReferenceVideoRow[]) => void
  onCraft: (id: TechniqueId) => void
  onVideo: () => void
  onClose: () => void
}) {
  const s = useSkillText()
  /* 图谱未收录的可追踪技巧(如空弦控制)按技巧名兜底:照常渲染完整详情,不白屏不死按钮 */
  const ours = NODE_OURS[nodeName] ?? TECHNIQUES.find((item) => item.name === nodeName)?.id
  const illustration = NODE_ILLUSTRATION[nodeName]
  const technique = ours ? TECHNIQUE_BY_ID[ours] : undefined
  const crafted = technique ? progress.craftedTechniqueIds.includes(technique.id) : false
  const craftable = technique ? Boolean(technique.prerequisites?.length) && !crafted && canCraftSkill(progress, technique.id) : false
  const rating = technique ? syncedTeacherRating(technique.id, overviewSkills, ratings) : undefined
  const icon = ours ? skillIconAsset(ours) : SKILL_ICONS[nodeName]
  const iconLegacy = ours ? skillIconAssetLegacy(ours) : SKILL_ICONS_LEGACY[nodeName]
  const video = library.find((item) => item.skill === nodeName)
  /* 服务端示范优先(所有绑定学员可见);无服务端条目时回落本机库并如实标注「本机」 */
  const serverVideo = ours ? serverVideos.find((row) => row.techniqueId === ours) : undefined
  const [videoUrl, setVideoUrl] = useState('')
  useEffect(() => {
    if (!video || serverVideo) { setVideoUrl(''); return }
    let active = true
    let url = ''
    void blobPreviewUrl(video.video).then((value) => {
      url = value
      if (active) setVideoUrl(value)
      else releaseBlobPreviewUrl(value)
    }).catch(() => { if (active) setVideoUrl('') })
    return () => {
      active = false
      releaseBlobPreviewUrl(url)
    }
  }, [video, serverVideo])
  const [uploading, setUploading] = useState(false)
  const [note, setNote] = useState('')
  const [uploadError, setUploadError] = useState('')
  const upload = async (file: File | undefined) => {
    if (!file) return
    if (file.size > MAX_STORED_VIDEO_BYTES) { setNote('参考视频请控制在 100MB 以内。'); return }
    setUploading(true)
    /* 本机降级:保存到这台设备的共享库并如实标注 */
    const saveLocal = async (reason: string) => {
      const rest = library.filter((item) => item.skill !== nodeName)
      const next = [...rest, { id: `sv-${Date.now()}`, skill: nodeName, fileName: file.name, uploadedAt: new Date().toISOString(), video: file }]
      await saveSkillVideoLibrary(next)
      onLibraryChange(next)
      setNote(reason)
    }
    if (ours) {
      try {
        await uploadReferenceVideoToServer({ techniqueId: ours, file })
        onServerVideosChange(await fetchReferenceVideos())
        setNote('示范视频已上传到服务端，所有绑定学员可见。')
        setUploading(false)
        return
      } catch (error) {
        if (error instanceof ApiError && (error.status === 400 || error.status === 413 || error.status === 415)) {
          /* 内容类失败如实报,不降级假装成功 */
          setNote('上传失败：{{error}}'); setUploadError(error.message)
          setUploading(false)
          return
        }
        try { await saveLocal('服务端暂不可用，已保存到本机（仅这台设备可见）。') } catch { setNote('上传失败，请稍后再试。') }
        setUploading(false)
        return
      }
    }
    /* 教学路线预告节点没有服务端技能条目,只能本机保存 */
    try { await saveLocal('该技能暂无服务端条目，已保存到本机（仅这台设备可见）。') } catch { setNote('上传失败，请稍后再试。') }
    setUploading(false)
  }
  const removeVideo = async () => {
    const next = library.filter((item) => item.skill !== nodeName)
    await saveSkillVideoLibrary(next)
    onLibraryChange(next)
    setNote('已移除本机参考视频（服务端条目不受影响）。')
  }
  /* 详情字段(计划:名称/教学说明/所属分支/前置/当前等级/练习次数/老师评级/待确认原因/合成条件);
     图谱未收录的技巧按 skills.ts 的 branch 元数据如实标注所属分支 */
  const branch = SKILL_CARDS.find((card) => card.nodes.some((node) => node.name === nodeName))
  const branchTitle = branch ? s(branch.title)
    : (technique ? `${s(BRANCH_META[technique.branch].base)} · ${s(`${BRANCH_META[technique.branch].hand}线`)}` : s('吉他技能树'))
  const serverSkill = ours ? overviewSkills?.find((item) => item.id === ours) : undefined
  const lit = serverSkill?.state === 'mastered'
  const statusLabel = serverSkill ? SERVER_SKILL_LABEL[serverSkill.state] : '状态未同步'
  const videoVerifiable = technique ? isVideoVerifiableTechnique(technique.id) : false
  const pendingReason = !technique ? ''
    : lit ? ''
    : technique.prerequisites?.length ? '前置条件与掌握状态以服务器记录为准；本机合成练习不代表演奏已掌握'
    : videoVerifiable ? '需上传演奏视频，经 AI 或老师复核后点亮'
    : '此类技巧需老师观看演奏视频后确认点亮'
  const proofLines = !technique
    ? ['此节点是教学路线预告，正式解锁前不记录进度。']
    : technique.prerequisites?.length
      ? ['完成相关技巧的演奏练习，再上传视频请老师复核', '本机合成仅记录练习组合，不授予掌握状态']
      : videoVerifiable
        ? ['在练习中完成谱面标注的该技巧', '上传演奏视频，由 AI 或老师复核后点亮']
        : ['在练习中完成谱面标注的该技巧', '上传演奏视频，由老师确认后点亮']
  /* 前后衔接(教材图谱真实连线):前置=指向本节点的边,后续=本节点指出的边,详情里分色标注 */
  const linkedEdges = useMemo(() => {
    const incoming: string[] = []
    const outgoing: string[] = []
    for (const card of SKILL_CARDS) {
      for (const [from, to] of card.edges) {
        if (to === nodeName) incoming.push(from)
        if (from === nodeName) outgoing.push(to)
      }
    }
    return { incoming, outgoing }
  }, [nodeName])
  return <AppDialog label={s("{{name}}技能详情", { name: s(nodeName) })} overlayClassName="sd-eggpop-overlay sk-detail-overlay" onClose={onClose}>
    <div className="sd-eggpop skill-detail-pop" onClick={(event) => event.stopPropagation()}>
      <button type="button" className="skill-detail-close" aria-label={s("关闭")} onClick={onClose}>✕</button>
      <div className="sk-detail-main">
        {illustration && <SkillIllustration className="skill-detail-hero" srcs={skillIllChain(nodeName)} sizes="(max-width: 767px) 100vw, 560px" alt={s("{{name}}所属技能系示意大图", { name: s(nodeName) })} loading="lazy" />}
        <div className="sk-detail-head">
          {icon && <BitmapImage className="rm-node-icon big" srcs={skillIconChain(icon, iconLegacy, SKILL_ICON_FALLBACK, SKILL_ICON_FALLBACK_LEGACY)} alt="" aria-hidden="true" />}
          <b className="sd-eggpop-name">{s(nodeName)}</b>
          <span className="skill-detail-tags">
            {technique?.prerequisites?.length ? <em className="sk-tag sk-tag-combo">{s("组合技能")}</em> : null}
            {technique
              ? <em className={`rm-state ${lit ? 'lit' : ''}`}>{s(statusLabel)}</em>
              : <em className="rm-state">{s("教学路线预告")}</em>}
            {technique && !lit && !videoVerifiable && !technique.prerequisites?.length ? <em className="sk-tag sk-tag-pending">{s("待确认")}</em> : null}
            {rating && <b className={`sd-skill-tier tier-${rating.tier}`}>{s(TIER_META[rating.tier].name)} {rating.tier}</b>}
          </span>
          <p className="sd-eggpop-line">{s(SKILL_INFO[nodeName] ?? "这项技巧的详细说明老师会补充。")}</p>
        </div>

        {/* 需要练什么(参考图蓝色卡) */}
        <div className="sk-info-card sk-info-what">
          <b className="sk-block-title">{s("需要练什么？")}</b>
          <p>{s(technique ? technique.description : (SKILL_INFO[nodeName] ?? "这项技巧的详细说明老师会补充。"))}</p>
        </div>

        {/* v8 六大阵营精灵卡牌赋能说明 */}
        {technique && (() => {
          const linkedFactions = factionsForTechnique(technique.id)
          if (linkedFactions.length === 0) return null
          const englishModal = Boolean(i18n.resolvedLanguage?.startsWith('en'))
          const buffText = formatTechniqueCardBuff(rating?.tier, Boolean(lit), englishModal)
          const names = linkedFactions.map((f) => (englishModal ? `${f.nameEn} (${f.keywordLabelEn})` : `${f.name}（${f.keywordLabel}）`)).join(' · ')
          return (
            <div className="sk-info-card">
              <b className="sk-block-title">⚡ {englishModal ? 'Spirit Card Faction Empowerment' : '六大阵营精灵卡牌赋能'}</b>
              <p>
                {englishModal
                  ? `Mastering or upgrading this skill empowers [${names}] Spirit Cards (${buffText}).`
                  : `点亮或升级此项技巧，自动赋能【${names}】阵营精灵卡牌（当前状态：${buffText}）。`}
              </p>
            </div>
          )
        })()}

        {/* 如何证明已掌握(参考图绿色卡,只写诚实路径) */}
        <div className="sk-info-card sk-info-proof">
          <b className="sk-block-title">{s("如何证明已掌握？")}</b>
          <ul>{proofLines.map((line) => <li key={line}>{s(line)}</li>)}</ul>
        </div>

        {/* 点亮说明(参考图黄色卡「老师确认后点亮」):未点亮时给出诚实的点亮路径 */}
        {pendingReason && <div className="sk-info-card sk-info-light">
          <b className="sk-block-title">{s("确认后点亮")}</b>
          <p>{s(pendingReason)}</p>
        </div>}

        {/* 合成条件(参考图「核心条件」):前置技巧 → 本技能,逐项标注达成状态 */}
        {technique?.prerequisites?.length ? <div className="sk-craft-conditions">
          <b className="sk-block-title">{s("本机合成练习")}</b>
          <small className="sk-block-note">{s("以下为这台设备的组合练习记录，不代替老师评级或服务器掌握状态。")}</small>
          <div className="sk-craft-flow">
            {technique.prerequisites.map((id) => {
              const ok = skillLevel(progress, id) >= 3
              return <span key={id} className={`sk-craft-mini ${ok ? 'is-ok' : ''}`}>
                <em className="sk-craft-state" aria-hidden="true">{ok ? '✓' : '!'}</em>
                <BitmapImage srcs={skillIconChain(skillIconAsset(id), skillIconAssetLegacy(id), SKILL_ICON_FALLBACK, SKILL_ICON_FALLBACK_LEGACY)} alt="" aria-hidden="true" />
                <b>{s(TECHNIQUE_BY_ID[id].name)}</b>
                <small>{ok ? s("已达成 LV3") : s("当前 LV{{level}}", { level: skillLevel(progress, id) })}</small>
              </span>
            })}
            <span className={`sk-craft-mini is-target ${crafted ? 'is-ok' : ''}`}>
              <em className="sk-craft-state" aria-hidden="true">{crafted ? '✓' : '!'}</em>
              {icon && <BitmapImage srcs={skillIconChain(icon, iconLegacy, SKILL_ICON_FALLBACK, SKILL_ICON_FALLBACK_LEGACY)} alt="" aria-hidden="true" />}
              <b>{s(nodeName)}</b>
              <small>{crafted ? s("已合成") : s("待合成")}</small>
            </span>
          </div>
        </div> : null}
        {craftable && technique && <button type="button" className="sd-btn sd-btn-primary sk-craft-cta" onClick={() => { onCraft(technique.id); onClose() }}>{s("合成这个组合技能")}</button>}

        {/* 前后衔接(图谱真实连线,前置=蓝 / 后续=绿 分色) */}
        {(linkedEdges.incoming.length > 0 || linkedEdges.outgoing.length > 0) && <div className="sk-info-card sk-info-links">
          <b className="sk-block-title">{s("前后衔接")}</b>
          {linkedEdges.incoming.length > 0 && <p className="sk-link-row"><em className="sk-link-tag sk-link-pre">{s("前置")}</em><span>{linkedEdges.incoming.map((name) => s(name)).join(' / ')}</span></p>}
          {linkedEdges.outgoing.length > 0 && <p className="sk-link-row"><em className="sk-link-tag sk-link-next">{s("后续")}</em><span>{linkedEdges.outgoing.map((name) => s(name)).join(' / ')}</span></p>}
        </div>}

        {/* 技能等级(教材 LV1→LV3 口径,与技能页等级说明一致,含各等级说明) */}
        <div className="sk-level-grid sk-detail-levels">
          {LEVEL_LEGEND.map((item) => <div key={item.lv} className={`sk-level-card sk-level-${item.lv}`}>
            <span className="sk-level-pill-head"><span className="sk-level-badge">LV{item.lv}</span><b>{s(item.name)}</b></span>
            <small>{s(item.note)}</small>
          </div>)}
        </div>

        {/* 上传演奏视频(原型 21 底部次按钮):关闭详情,跳「视频点评」视图求 AI/老师复核 */}
        {technique && <button type="button" className="sk-video-cta" onClick={() => { onClose(); onVideo() }}>
          <Upload size={16} aria-hidden="true" />{s("上传演奏视频求点评")}
        </button>}
      </div>

      <aside className="sk-detail-side">
        {/* 当前状态:所属分支 / 当前等级 / 练习进度 / 待确认原因 */}
        <div className="sk-side-card sk-side-state">
          <b className="sk-block-title">{s("当前状态")}</b>
          <dl>
            <div><dt>{s("所属分支")}</dt><dd>{branchTitle}</dd></div>
            <div><dt>{s("当前状态")}</dt><dd>{technique ? s(statusLabel) : s("教学路线预告")}</dd></div>
            {serverSkill?.tier && <div><dt>{s("服务端等级")}</dt><dd>{serverSkill.tier}</dd></div>}
            {technique && !technique.prerequisites?.length ? <div><dt>{s("练习进度")}</dt><dd>{serverSkill ? s("{{count}} 次 · {{minutes}} 分钟", { count: serverSkill.practice.sessionCount, minutes: serverSkill.practice.minutes }) : s("尚未同步")}</dd></div> : null}
          </dl>
        </div>

        <div className="skill-detail-video">
          <b>{s("参考视频")}</b>
          {serverVideo
            ? <>
              <video className="teacher-video-player" controls playsInline preload="metadata" poster="./assets/generated/video-poster-cover-20261019-640.webp" src={serverVideo.filePath} />
              <small className="sk-video-source">{s("服务端示范 · 所有绑定学员可见")}</small>
            </>
            : video
              ? <>
                <video className="teacher-video-player" controls playsInline preload="metadata" poster="./assets/generated/video-poster-cover-20261019-640.webp" src={videoUrl} />
                <small className="sk-video-source">{s("本机示范 · 仅这台设备可见")}</small>
              </>
              : <p className="onboarding-hint">{s("老师还没有上传这个技能的参考视频。")}</p>}
          {isTeacher && <div className="skill-detail-teacher">
            <label className="teacher-ref-upload">{serverVideo || video ? s("替换参考视频") : s("上传参考视频")}<input type="file" accept="video/mp4,video/quicktime,video/webm" disabled={uploading} onChange={(event) => { void upload(event.target.files?.[0]); event.target.value = '' }} /></label>
            {video && <button type="button" className="quiet danger" onClick={() => void removeVideo()}>{s("移除本机视频")}</button>}
          </div>}
          {note && <p className="notice" role="status">{s(note, { error: uploadError })}</p>}
        </div>

        {/* 老师评级记录(参考图右侧卡) */}
        <div className="sk-side-card sk-side-rating">
          <b className="sk-block-title">{s("老师评级记录")}</b>
          {rating
            ? <p className="sk-side-rating-line"><b className={`sd-skill-tier tier-${rating.tier}`}>{s(TIER_META[rating.tier].name)} {rating.tier}</b>{rating.note ? <small>{s("本机缓存评语：")}{rating.note}</small> : null}</p>
            : <p className="onboarding-hint">{s("暂无评级记录。上传演奏视频后，老师的评价会显示在这里。")}</p>}
        </div>
      </aside>
    </div>
  </AppDialog>
}
/* ── 技能系卡片渲染(参考图重制):分支色头卡 + 圆形图标节点 + 分支色曲线箭头;
   拓扑 1:1 参照教材;多对一/一对多的汇合线都是真实数据。 ── */

/* 20261019 原型对照重制:节点糖果色分色(与六分支色同族)+ 目标节点色连线 + Lv 深度角标。
   颜色按节点在图谱中的顺序轮转,兄弟节点天然错开;深度从根节点 BFS 得出,纯拓扑与坐标无关。 */
const SKILL_NODE_TINTS: Array<{ tint: string; soft: string }> = [
  { tint: '#4aa3f0', soft: '#d6e9fd' },
  { tint: '#3fc380', soft: '#c9f0dc' },
  { tint: '#f06ea8', soft: '#fcd9ea' },
  { tint: '#9b6ef3', soft: '#e3d7fc' },
  { tint: '#f5a23a', soft: '#fde6c8' },
  { tint: '#2bc5a8', soft: '#c8f0e8' },
]

function skillNodeTint(spec: ChartSpec, nodeName: string) {
  const index = spec.nodes.findIndex((node) => node.name === nodeName)
  return SKILL_NODE_TINTS[Math.max(0, index - 1) % SKILL_NODE_TINTS.length]
}

function skillNodeDepths(spec: ChartSpec) {
  /* Lv 层级按画布可视列(x 坐标)排名:与节点实际站位一致,汇聚节点不会标出与列不符的层级 */
  const columns = [...new Set(spec.nodes.map((node) => node.x))].sort((a, b) => a - b)
  const depths = new Map<string, number>()
  for (const node of spec.nodes) depths.set(node.name, columns.indexOf(node.x) + 1)
  return depths
}

function SkillChart({ spec, overviewSkills, ratings, library, query, onOpen }: {
  spec: ChartSpec
  overviewSkills: SkillOverviewItem[] | null
  ratings: SkillRatings
  library: SkillVideoItem[]
  query: string
  onOpen: (nodeName: string) => void
}) {
  const s = useSkillText()
  const posOf = (name: string) => spec.nodes.find((node) => node.name === name)
  const rootNodeName = spec.nodes.find((node) => node.root)?.name ?? ''
  const rootIcon = SKILL_ICONS[rootNodeName]
  const keyword = query.trim().toLocaleLowerCase()

  const mobile = MOBILE_SKILL_CHARTS[spec.id]
  const depths = useMemo(() => skillNodeDepths(spec), [spec])

  return <section className="sd-panel skill-chart-panel" data-branch={spec.id} data-size={spec.nodes.length >= 12 ? 'large' : 'standard'} id={spec.id} aria-label={s(spec.title)}>
    {/* 20261019 分支页水彩场景横幅(原型 #15-20:城堡+翅膀白猫+木牌梦幻场景);纯装饰,渐隐进分支色衬底 */}
    <BitmapImage className="branch-scene-art" srcs={['./assets/generated/skill-branch-scene-20261019-1024.webp', './assets/generated/skill-branch-scene-20261019.png']} width={1024} height={576} decoding="async" loading="lazy" alt="" aria-hidden="true" />
    <header className="branch-head">
      {rootIcon && <BitmapImage className="branch-head-icon" srcs={skillIconChain(rootIcon, SKILL_ICONS_LEGACY[rootNodeName], SKILL_ICON_FALLBACK, SKILL_ICON_FALLBACK_LEGACY)} alt="" aria-hidden="true" />}
      <div className="branch-head-text"><h2 className="branch-name">{s(spec.title)}</h2><small className="branch-note">{s(spec.note)}</small></div>
      <span className="branch-count">{s("{{nodes}} 个节点 · {{edges}} 条连线", { nodes: spec.nodes.length, edges: spec.edges.length })}</span>
    </header>
    <div className="skill-chart-scroll">
      {/* 画布 min-width 取「教材自然宽 vs 容器宽」较小值:窄桌面(1024-1180px)等比缩放,
          不再撑出页面级横向滚动;节点坐标均为百分比,缩放不改变拓扑 */}
      <div className="skill-chart-canvas" style={{ aspectRatio: `${spec.width} / ${spec.height}`, minWidth: `min(${spec.width}px, 100%)`, '--sk-mobile-ratio': `${mobile.width} / ${mobile.height}`, '--sk-pad-ratio': `${mobile.width} / ${mobile.height * .72}` } as CSSProperties}>
        <svg className="sk-desktop-connections" viewBox={`0 0 ${spec.width} ${spec.height}`} preserveAspectRatio="none" aria-hidden="true">
          {spec.edges.map(([from, to]) => {
            const a = posOf(from)
            const b = posOf(to)
            if (!a || !b) return null
            const x1 = a.x + CHART_NODE_W, y1 = a.y + CHART_NODE_H / 2
            const x2 = b.x, y2 = b.y + CHART_NODE_H / 2
            const mid = (x1 + x2) / 2
            /* 连线分色:起点已点亮的边=前置已达成(金色),其余保持分支色(待解锁路径) */
            const fromTechnique = a.ours ? TECHNIQUE_BY_ID[a.ours] : undefined
            const fromLit = Boolean(fromTechnique && overviewSkills?.find((item) => item.id === fromTechnique.id)?.state === 'mastered')
            /* 参考图的平滑 S 形曲线 + 末端小箭头(纯视觉,数据不变);
               20261019:连线取目标节点糖果色(原型彩虹路径),已点亮仍为金色 */
            return <g key={`${from}-${to}`} style={{ '--edge-tint': skillNodeTint(spec, to).tint } as CSSProperties}>
              <path className={`sk-edge${fromLit ? ' is-lit' : ''}`} d={`M ${x1} ${y1} C ${mid} ${y1}, ${mid} ${y2}, ${x2 - 9} ${y2}`} />
              <path className={`sk-edge-head${fromLit ? ' is-lit' : ''}`} d={`M ${x2} ${y2} l -10 -5.5 v 11 Z`} />
            </g>
          })}
        </svg>
        <svg className="sk-mobile-connections" viewBox={`0 0 ${mobile.width} ${mobile.height}`} preserveAspectRatio="none" aria-hidden="true">
          {spec.edges.map(([from, to]) => {
            const path = mobileSkillEdge(mobile.nodes[from], mobile.nodes[to])
            const ours = posOf(from)?.ours
            const lit = Boolean(ours && overviewSkills?.find((item) => item.id === ours)?.state === 'mastered')
            return <g key={`${from}-${to}`} data-from={from} data-to={to} style={{ '--edge-tint': skillNodeTint(spec, to).tint } as CSSProperties}>
              <path className={`sk-edge${lit ? ' is-lit' : ''}`} d={path.line} />
              <path className={`sk-edge-head${lit ? ' is-lit' : ''}`} d={path.arrow} />
            </g>
          })}
        </svg>
        <MotionConfig reducedMotion="user">
        {spec.nodes.map((node) => {
          const phone = mobile.nodes[node.name]
          const ours = node.ours
          const technique = ours ? TECHNIQUE_BY_ID[ours] : undefined
          const serverSkill = ours ? overviewSkills?.find((item) => item.id === ours) : undefined
          const state = serverSkill?.state
          const lit = state === 'mastered'
          const involved = state === 'involved'
          const practicing = state === 'practicing'
          const composite = Boolean(technique?.prerequisites?.length)
          const rating = technique ? syncedTeacherRating(technique.id, overviewSkills, ratings) : undefined
          const icon = ours ? skillIconAsset(ours) : SKILL_ICONS[node.name]
          const iconLegacy = ours ? skillIconAssetLegacy(ours) : SKILL_ICONS_LEGACY[node.name]
          const hasVideo = library.some((item) => item.skill === node.name)
          const searchCls = keyword ? (matchesSkill(node.name, keyword) ? ' is-match' : ' is-dim') : ''
          const tint = skillNodeTint(spec, node.name)
          const depth = depths.get(node.name)
          return <motion.button key={node.name} type="button"
            initial={false}
            animate={lit ? 'complete' : 'idle'}
            whileTap={{ scale: 0.96 }}
            variants={{
              idle: { scale: 1, y: 0 },
              /* 只在节点首次点亮时轻弹；初次渲染直接落在当前状态。 */
              complete: { scale: [1, 1.08, 1], y: [0, -4, 0], transition: { duration: 0.38, ease: 'easeOut' } },
            }}
            className={`skill-chart-node ${node.root ? 'is-root' : ''} ${lit ? 'is-lit' : ''}${involved ? ' is-current' : ''}${practicing ? ' is-practicing' : ''}${searchCls}`}
            data-progress-state={ours ? state ?? 'unsynced' : 'preview'}
            style={{ left: `${(node.x / spec.width) * 100}%`, top: `${(node.y / spec.height) * 100}%`, width: `${(CHART_NODE_W / spec.width) * 100}%`, minHeight: `${(CHART_NODE_H / spec.height) * 100}%`, '--sk-mobile-left': `${phone.x / mobile.width * 100}%`, '--sk-mobile-top': `${phone.y / mobile.height * 100}%`, '--sk-mobile-width': `${phone.width / mobile.width * 100}%`, '--sk-mobile-height': `${phone.height / mobile.height * 100}%`, '--node-tint': tint.tint, '--node-soft': tint.soft } as CSSProperties}
            onClick={() => onOpen(node.name)}
            aria-label={s("{{name}} 技能详情", { name: s(node.name) })}>
            {icon && <BitmapImage className="rm-node-icon" srcs={skillIconChain(icon, iconLegacy, SKILL_ICON_FALLBACK, SKILL_ICON_FALLBACK_LEGACY)} width={192} height={192} decoding="async" loading="lazy" alt="" aria-hidden="true" />}
            <span className="skill-chart-node-text">
              <span className="skill-chart-node-name">{node.terminal && <i className="rm-terminal">{s("终")}</i>}{s(node.name)}{depth ? <i className="sk-node-depth">{s("Lv.{{level}}", { level: depth })}</i> : null}</span>
              {/* 原型分支画布在名称下带一句教学说明;大画布节点密,说明行由 CSS 仅在标准画布桌面显示 */}
              {SKILL_INFO[node.name] && <span className="skill-chart-node-desc">{s(SKILL_INFO[node.name])}</span>}
            </span>
            <span className="skill-chart-node-meta">
              {ours && <i className="sk-node-lv">{state ? s(SERVER_SKILL_LABEL[state]) : s("未同步")}</i>}
              {composite && <i className="sk-node-combo" title={s("多技巧合成")} aria-hidden="true" />}
              {rating && <b className={`sd-skill-tier tier-${rating.tier}`}>{rating.tier}</b>}
              {hasVideo && <i className="rm-has-video" title={s("有参考视频")}>▶</i>}
            </span>
          </motion.button>
        })}
        </MotionConfig>

      </div>
    </div>
    <footer className="branch-footer" aria-label={s("{{name}}分支说明", { name: s(spec.title) })}>
      <span className="branch-footer-copy">{s(spec.note)}</span>
      <span className="branch-footer-hint">{s("点击节点，查看练习说明与当前状态")}</span>
    </footer>
  </section>
}

/* ── 完整吉他技能树(技能子页面):左手线 + 右手线全部节点 + LV 等级说明 ── */

export function SkillTreeFullPage({ progress, update, onBack, onVideo }: { progress: Progress; update: (next: Progress) => void; onBack: () => void; onVideo: () => void }) {
  const s = useSkillText()
  const [ratings, setRatings] = useState<SkillRatings>({})
  const [overviewSkills, setOverviewSkills] = useState<SkillOverviewItem[] | null>(null)
  const [library, setLibrary] = useState<SkillVideoItem[]>([])
  const [referenceVideos, setReferenceVideos] = useState<ReferenceVideoRow[]>([])
  const [detailNode, setDetailNode] = useState<string | null>(null)
  const [notice, setNotice] = useState('')
  const [noticeValues, setNoticeValues] = useState<Record<string, unknown>>({})
  const [query, setQuery] = useState('')
  const [selectedBranch, setSelectedBranch] = useState<string | null>(null)
  const isTeacher = hasRole(getSessionUser(), 'teacher')
  const activeFactionId = useLearnerActiveFaction(progress)
  useEffect(() => {
    let active = true
    const username = currentSessionUsername()
    const stillCurrent = () => active && (!username || currentSessionUsername() === username)
    void fetchSkillsOverview().then((value) => { if (stillCurrent()) setOverviewSkills(value.skills) }).catch(() => { if (stillCurrent()) setOverviewSkills(null) })
    void loadMySkillRatings().then((value) => { if (stillCurrent()) setRatings(value) })
    void loadSkillVideoLibrary().then((value) => { if (stillCurrent()) setLibrary(value) })
    /* 服务端示范视频(所有绑定学员可见);拉取失败回落本机库,播放处如实标注来源 */
    void fetchReferenceVideos().then((value) => { if (stillCurrent()) setReferenceVideos(value) }).catch(() => { if (stillCurrent()) setReferenceVideos([]) })
    return () => { active = false }
  }, [])
  const craft = (id: TechniqueId) => {
    try {
      update(craftSkill(progress, id))
      setNotice('已合成「{{name}}」'); setNoticeValues({ name: TECHNIQUE_BY_ID[id].name })
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '暂时无法合成')
    }
  }
  const currentClass = progress.guitarClass ? GUITAR_CLASSES.find((item) => item.id === progress.guitarClass) : undefined
  const totalNodes = SKILL_CARDS.reduce((sum, card) => sum + card.nodes.length, 0)
  const totalEdges = SKILL_CARDS.reduce((sum, card) => sum + card.edges.length, 0)
  const nodeLit = (ours: TechniqueId | undefined) => Boolean(ours && overviewSkills?.find((item) => item.id === ours)?.state === 'mastered')
  const routeStops = SKILL_CARDS.map((card) => {
    const rootNode = card.nodes.find((node) => node.root)
    const trackedNodes = card.nodes.filter((node) => node.ours)
    return {
      card,
      icon: rootNode ? skillIconChain(SKILL_ICONS[rootNode.name], SKILL_ICONS_LEGACY[rootNode.name], SKILL_ICON_FALLBACK, SKILL_ICON_FALLBACK_LEGACY) : [],
      lit: trackedNodes.filter((node) => nodeLit(node.ours)).length,
      tracked: trackedNodes.length,
    }
  })
  const matchingBranches = useMemo(() => {
    const keyword = query.trim().toLocaleLowerCase()
    if (!keyword) return SKILL_CARDS
    return SKILL_CARDS.filter((card) => [card.title, card.note, ...card.nodes.map((node) => node.name)].some((value) => matchesSkill(value, keyword)))
  }, [query])
  /* 搜索命中唯一分支时直接定位；多结果回到总览，避免把用户带到错误分支。 */
  useEffect(() => {
    if (!query.trim()) return
    if (matchingBranches.length === 1) {
      setSelectedBranch((current) => current === matchingBranches[0].id ? current : matchingBranches[0].id)
    } else {
      setSelectedBranch((current) => current && matchingBranches.some((card) => card.id === current) ? current : null)
    }
  }, [matchingBranches, query])
  useEffect(() => {
    if (!selectedBranch) return
    requestAnimationFrame(() => document.getElementById(selectedBranch)?.closest('.sk-selected-branch')?.scrollIntoView?.({ behavior: 'smooth', block: 'start' }))
  }, [selectedBranch])
  return <main className={`view-skill-tree page sub-page${selectedBranch ? ' has-selected-branch' : ''}`}>
    <button className="back" onClick={onBack}><ArrowLeft size={18} />{s("返回技能")}</button>
    {/* 原型技能树页头为干净白底,无 scenic 横幅:20260918 水彩头图按审计建议下线(assets 审计 group-skills-practice),保留标题与六系氛围条 */}
    <section className="page-title sk-hero"><p>{s("技能 · 吉他技能树")}</p><h1>{s("吉他技能树")}</h1><span>{s("教学路线与合成路径参照复旦大学吉他协会教材原图。八个可追踪节点同步演奏技能状态，其余保留为进阶路线预告。")}</span><i className="sk-aurora-bar" aria-hidden="true" /></section>
    {overviewSkills === null && <p className="notice" role="status">{s("演奏技能状态尚未同步，教学关系图仍可浏览。")}</p>}
    {notice && <p className="notice" role="status">{i18n.exists(notice, { ns: 'skills', keySeparator: false, nsSeparator: false }) ? s(notice, { ...noticeValues, ...(typeof noticeValues.name === 'string' ? { name: s(noticeValues.name) } : {}) }) : notice}</p>}
    {currentClass && <p className="skill-class-line">{s("我的职业：")}<b>{s(currentClass.name)}</b> · {s("弹 {{play}}% / 唱 {{sing}}%", { play: currentClass.play, sing: currentClass.sing })}</p>}
    {(() => {
      const englishTree = Boolean(i18n.resolvedLanguage?.startsWith('en'))
      const activeFaction = activeFactionId ? GUITAR_FACTION_BY_ID[activeFactionId] : null
      return (
        <p className="skill-class-line">
          ⚡ {englishTree ? '6 Guitar Factions Linked: ' : '六大阵营卡牌联动：'}
          <b>{GUITAR_FACTIONS.map((f) => (englishTree ? f.nameEn : f.name)).join(' · ')}</b>
          {activeFaction ? ` · ${englishTree ? `Active Faction: ${activeFaction.nameEn}` : `当前主修阵营：${activeFaction.name}（${activeFaction.keywordLabel}）`}` : ''}
        </p>
      )
    })()}
    <GuideLine role="coach">{s("一张卡片一个技能系，从起点沿箭头探索。线汇合的地方，就是几个技巧合成新技能的地方。")}</GuideLine>

    <section className="sk-serpentine" aria-labelledby="skill-route-title">
      <div className="sk-serpentine-head">
        <div><p>{s("沿着路线逛一逛")}</p><h2 id="skill-route-title">{s("技能系探索路线")}</h2></div>
        <small>{s("按教材分支顺序浏览；圆点会打开对应的技能关系图，不代表学习先后或解锁条件。")}</small>
      </div>
      <div className="sk-serpentine-grid">
        <svg className="sk-serpentine-trail" viewBox="0 0 600 272" preserveAspectRatio="none" aria-hidden="true">
          <path d="M100 52 H500 C558 52 558 190 500 190 H100" />
        </svg>
        {routeStops.map(({ card, icon, lit, tracked }, index) => <article
          key={card.id}
          className={`sk-serpentine-stop${selectedBranch === card.id ? ' is-selected' : ''}`}
          data-branch={card.id}
          style={{ gridColumn: index < 3 ? index + 1 : 6 - index, gridRow: index < 3 ? 1 : 2 } as CSSProperties}
        >
          <button
            type="button"
            className="sk-serpentine-node"
            aria-label={s("查看{{name}}技能系", { name: s(card.title) })}
            aria-pressed={selectedBranch === card.id}
            onClick={() => setSelectedBranch(card.id)}
          >
            {icon.length > 0 && <BitmapImage srcs={icon} alt="" aria-hidden="true" />}
            <span>{String(index + 1).padStart(2, '0')}</span>
          </button>
          <b>{s(card.title)}</b>
          <small>{tracked ? s("{{lit}}/{{tracked}} 项已掌握", { lit, tracked }) : s("教材关系图")}</small>
        </article>)}
      </div>
    </section>

    {/* 工具条(参考图:搜索技能 + 状态图例) */}
    <div className="sk-tree-toolbar">
      <label className="sk-tree-search">
        <Search size={15} aria-hidden="true" />
        <input value={query} onChange={(event) => setQuery(event.target.value)} placeholder={s("搜索技能（如：扫弦、推弦、爬格子…）")} aria-label={s("搜索技能")} />
      </label>
      <span className="sk-tree-legend">
        <i className="dot-practicing" />{s("本曲涉及")}
        <i className="dot-craft" />{s("练习中")}
        <i className="dot-gold" />{s("已掌握")}
        <i className="dot-preview" />{s("进阶预告")}
        <i className="dot-combo" />{s("多技巧合成")}
        <i className="dot-craft" />{s("可合成")}
      </span>
    </div>

    {/* 总览(参考图「技能树总览」):默认只展示六分支摘要；完整图按需进入单分支。 */}
    {!selectedBranch && <section className="sk-tree-overview" aria-label={s("技能树总览")}>
      {query.trim() && <p className="sk-overview-search-state" aria-live="polite">{matchingBranches.length ? s("找到 {{count}} 个相关技能系，选择一个查看完整路线。", { count: matchingBranches.length }) : s("没有找到匹配的技能，请换个关键词。")}</p>}
      <div className="sk-overview-grid">
        {SKILL_CARDS.map((card) => {
          const rootNode = card.nodes.find((node) => node.root)
          const icon = rootNode ? SKILL_ICONS[rootNode.name] : undefined
          const illustration = rootNode ? NODE_ILLUSTRATION[rootNode.name] : undefined
          const keyword = query.trim().toLocaleLowerCase()
          const dimmed = Boolean(keyword) && !matchesSkill(card.title, keyword) && !card.nodes.some((node) => matchesSkill(node.name, keyword))
          const dots = card.nodes.slice(0, 6)
          return <article key={card.id} className={`sk-branch-card${dimmed ? ' is-dim' : ''}`} data-branch={card.id}>
            {illustration && <SkillIllustration className="sk-branch-ill" srcs={skillIllChain(rootNode?.name)} sizes="(min-width: 1280px) 400px, (min-width: 768px) 45vw, 100vw" alt="" aria-hidden="true" loading="lazy" />}
            <div className="sk-branch-card-top">
              {!illustration && icon && <span className="sk-branch-icon"><BitmapImage srcs={skillIconChain(icon, rootNode ? SKILL_ICONS_LEGACY[rootNode.name] : undefined, SKILL_ICON_FALLBACK, SKILL_ICON_FALLBACK_LEGACY)} alt="" aria-hidden="true" /></span>}
              <div className="sk-branch-text"><b>{s(card.title)}</b><small>{s(card.note)}</small></div>
              <span className="sk-branch-meta"><GitBranch size={12} aria-hidden="true" />{s("{{count}} 个节点", { count: card.nodes.length })}</span>
            </div>
            <span className="sk-branch-track" aria-hidden="true">
              {dots.map((node) => <i key={node.name} className={nodeLit(node.ours) ? 'lit' : ''} />)}
              {card.nodes.length > dots.length && <em>…</em>}
            </span>
            <button type="button" className="sk-branch-cta" aria-label={s("展开{{name}}完整分支", { name: s(card.title) })} onClick={() => setSelectedBranch(card.id)}>{s("展开完整分支")}<ChevronRight size={14} aria-hidden="true" /></button>
          </article>
        })}
      </div>
      <div className="sk-overview-summary">
        <b>{s("{{nodes}} 个技能节点 · {{edges}} 条分支连线", { nodes: totalNodes, edges: totalEdges })}</b>
        <span className="sk-overview-legend" aria-hidden="true">
          <i className="dot-practicing" />{s("本曲涉及")}
          <i className="dot-craft" />{s("练习中")}
          <i className="dot-gold" />{s("已掌握")}
          <i className="dot-preview" />{s("进阶预告")}
          <i className="dot-combo" />{s("多技巧合成")}
          <i className="dot-craft" />{s("可合成")}
        </span>
      </div>
    </section>}

    {selectedBranch && (() => {
      const card = SKILL_CARDS.find((item) => item.id === selectedBranch)
      if (!card) return null
      return <section className="sk-selected-branch" aria-label={s("{{name}}完整技能路线", { name: s(card.title) })}>
        <button type="button" className="sk-back-overview" onClick={() => setSelectedBranch(null)}><ArrowLeft size={16} aria-hidden="true" />{s("返回技能树总览")}</button>
        <div className="sk-selected-branch-head"><div><p>{s("当前技能系")}</p><h2>{s(card.title)}</h2><span>{s("{{note}} · 共 {{count}} 个节点", { note: s(card.note), count: card.nodes.length })}</span></div><b>{s("单分支查看，路线更清晰")}</b></div>
        <SkillChart spec={card} overviewSkills={overviewSkills} ratings={ratings} library={library} query={query} onOpen={setDetailNode} />
      </section>
    })()}
    {detailNode && <SkillDetailModal nodeName={detailNode} overviewSkills={overviewSkills} progress={progress} ratings={ratings} isTeacher={isTeacher} library={library} onLibraryChange={setLibrary} serverVideos={referenceVideos} onServerVideosChange={setReferenceVideos} onCraft={craft} onVideo={onVideo} onClose={() => setDetailNode(null)} />}
  </main>
}

export type TeacherBoardProps = {
  onBack?: () => void
  progress?: Progress
  update?: (next: Progress) => void
  onView?: (view: any) => void
  goalMinutes?: number
}

export function TeacherBoard(props: TeacherBoardProps = {}) {
  return <TeacherBoardContent key={JSON.stringify([getSessionUser()?.username, getSessionRevision()])} {...props} />
}

const TEACHER_TIERS_ORDER = ['D', 'C', 'B', 'A', 'S'] as const
const GOAL_RING_RADIUS = 38
const GOAL_RING_CIRCUMFERENCE = 2 * Math.PI * GOAL_RING_RADIUS

function TeacherBoardContent({ onBack, progress, onView, goalMinutes }: TeacherBoardProps) {
  const s = useSkillText()
  const english = Boolean(i18n.resolvedLanguage?.startsWith('en'))
  const copy = (zh: string, en: string) => (english ? en : zh)
  const [activeTab, setActiveTab] = useState<'goals' | 'challenges' | 'records'>('goals')
  const [userSwitchedTab, setUserSwitchedTab] = useState(false)
  const [trainerOpen, setTrainerOpen] = useState(false)
  const [videos, setVideos] = useState<MyVideoRow[]>([])
  const [teacherRatings, setTeacherRatings] = useState<SkillOverviewItem[]>([])
  const [assignments, setAssignments] = useState<PracticeAssignmentView[]>([])
  const [referenceVideos, setReferenceVideos] = useState<ReferenceVideoRow[]>([])
  const [notice, setNotice] = useState('')
  const [noticeValues] = useState<Record<string, unknown>>({})
  const [busyId, setBusyId] = useState<string | null>(null)
  const boardVideoRefs = useRef<Record<string, HTMLVideoElement | null>>({})

  const timezone = learnerTimezone()
  const today = useToday(timezone)
  const timerUser = currentSessionUsername() ?? 'guest'
  const goalState = usePracticeGoal(timerUser, today, timezone)
  const resolvedGoalMinutes = Math.max(1, goalMinutes ?? learnerDailyGoalMinutes() ?? 20)
  const todayMinutes = Math.floor(goalState.seconds / 60)
  const goalRatio = Math.min(1, goalState.seconds / (resolvedGoalMinutes * 60))
  const checkedInToday = Boolean(progress?.checkIns.some((item) => item.date === today))

  useEffect(() => {
    let mounted = true
    const username = getSessionUser()?.username
    const revision = getSessionRevision()
    const active = () => mounted && revision === getSessionRevision() && username === getSessionUser()?.username
    void fetchMyAssignments().then((items) => { if (active()) setAssignments(items) }).catch(() => { if (active()) setAssignments([]) })
    void fetchMyVideos().then((items) => { if (active()) setVideos(items) }).catch(() => { if (active()) setVideos([]) })
    void fetchReferenceVideos().then((items) => { if (active()) setReferenceVideos(items) }).catch(() => { if (active()) setReferenceVideos([]) })
    void fetchSkillsOverview()
      .then((overview) => { if (active()) setTeacherRatings(overview.skills.filter((skill) => skill.teacherTier !== null)) })
      .catch(() => { if (active()) setTeacherRatings([]) })
    return () => { mounted = false }
  }, [])

  /* 「我完成了」:只表示学员完成任务要求,不证明演奏正确(pending/expired 可标记) */
  const completeAssignment = async (assignment: PracticeAssignmentView) => {
    setBusyId(assignment.id)
    try {
      const done = await completeMyAssignment(assignment.id)
      setAssignments((current) => current.map((item) => item.id === assignment.id ? { ...item, status: done.status, completedAt: done.completedAt } : item))
      setNotice('已完成这项练习任务。')
    } catch (error) {
      setNotice(error instanceof ApiError ? error.message : '任务状态保存失败，请稍后再试。')
    } finally {
      setBusyId(null)
    }
  }

  const switchTab = (next: 'goals' | 'challenges' | 'records') => {
    setActiveTab(next)
    setUserSwitchedTab(true)
  }

  const goView = (target: string) => {
    if (onView) onView(target)
    else window.location.hash = `#${target}`
  }

  const achievedTiers = new Set(teacherRatings.map((item) => item.teacherTier).filter(Boolean))
  const showGoalsSection = activeTab === 'goals'
  const showChallengesSection = activeTab === 'challenges'
  /* 当独立单测无 progress 直渲且未点击页签时，一并渲染老师记录区块以确保评级/示范视频/留言板立即可达 */
  const showRecordsSection = activeTab === 'records' || (!progress && !userSwitchedTab && activeTab === 'goals')

  return <main className="view-teacher-board page sub-page duo-bc-goals tb-v7">
    {onBack && <button className="back" onClick={onBack}><ArrowLeft size={18} />{s("返回技能")}</button>}
    <section className="page-title tb-title">
      <p className="sr-only">{copy('目标与指导', 'Goals & Guidance')}</p>
      <h1>{s("老师对你说")}</h1>
      <span className="sr-only">{copy('每日目标、指板挑战与老师点评记录', 'Daily target, fretboard challenges & teacher records')}</span>
    </section>

    <nav className="duo-bc-tabs" aria-label={copy('目标与指导切换', 'Goals & Guidance Tabs')}>
      <button
        type="button"
        aria-pressed={activeTab === 'goals'}
        className={`duo-bc-tab${activeTab === 'goals' ? ' is-active' : ''}`}
        onClick={() => switchTab('goals')}
      >
        <Target size={17} aria-hidden="true" />
        {copy('今日目标', 'Today Goal')}
      </button>
      <button
        type="button"
        aria-pressed={activeTab === 'challenges'}
        className={`duo-bc-tab${activeTab === 'challenges' ? ' is-active' : ''}`}
        onClick={() => switchTab('challenges')}
      >
        <Sparkles size={17} aria-hidden="true" />
        {copy('技巧挑战', 'Skill Challenges')}
      </button>
      <button
        type="button"
        aria-pressed={activeTab === 'records'}
        className={`duo-bc-tab${activeTab === 'records' ? ' is-active' : ''}`}
        onClick={() => switchTab('records')}
      >
        <Medal size={17} aria-hidden="true" />
        {copy('老师记录', 'Teacher Notes')}
      </button>
    </nav>

    {notice && <p className="notice" role="status">{i18n.exists(notice, { ns: 'skills', keySeparator: false, nsSeparator: false }) ? s(notice, { ...noticeValues, ...(typeof noticeValues.name === 'string' ? { name: s(noticeValues.name) } : {}) }) : notice}</p>}

    {showGoalsSection && <>
      <AiGuitarTutorPanel onView={goView} />

      <details className="v8-remote-pack-card" aria-label={copy('远程回课（可选）', 'Remote Lesson (Optional)')}>
        <summary className="v8-remote-pack-head v8-remote-pack-summary">
          <div className="v8-remote-pack-title-row">
            <h2>{copy('远程回课', 'Remote Lesson')}</h2>
            <span className="v8-remote-pack-pill">
              {copy('可选 · 按需使用', 'Optional')}
            </span>
          </div>
          <span className="v8-remote-pack-toggle-hint" aria-hidden="true">
            {copy('展开说明与入口', 'Details')}
          </span>
        </summary>
        <div className="v8-remote-pack-body">
          <div className="v8-remote-steps-grid">
            <article className="v8-remote-step-card">
              <span className="v8-remote-step-kicker">Step 1</span>
              <b>{copy('看任务与指板要点', 'Check Task & Fretboard Tips')}</b>
              <p>{copy('先读下方老师布置的今日微目标，明确重点和弦与节拍速度。', 'Read today’s micro-goal from your teacher and note the key chords & tempo.')}</p>
            </article>
            <article className="v8-remote-step-card">
              <span className="v8-remote-step-kicker">Step 2</span>
              <b>{copy('慢速跟练与 AI 排疑', 'Slow Practice & AI Q&A')}</b>
              <p>{copy('遇到按不响、换弦慢，随时点上方 AI 吉他助教看彩色指板图，开节拍器慢练。', 'Ask the AI Guitar Tutor above for SVG chord diagrams and practice slowly with the metronome.')}</p>
            </article>
            <article className="v8-remote-step-card">
              <span className="v8-remote-step-kicker">Step 3</span>
              <b>{copy('录 30~60 秒短视频回课', 'Record 30–60s Short Video')}</b>
              <p>{copy('按需录一段 30~60 秒重点片段上传，AI 预评与老师双重复核点评。', 'Optionally upload a 30–60s clip for AI pre-review and teacher feedback.')}</p>
              <small className="v8-remote-filming-tip">
                {copy(
                  '💡 拍摄建议：手机横屏对准左右手与琴颈、光线充足，老师看得更清楚',
                  '💡 Filming tip: Shoot horizontally in good light showing both hands & the guitar neck clearly',
                )}
              </small>
            </article>
          </div>
          <div className="v8-remote-pack-actions">
            <span className="v8-remote-pack-note">
              {copy('远程回课为可选项，有需要时随时录一小段发给老师指导即可。', 'Remote video submission is optional—record a short clip anytime you want teacher feedback.')}
            </span>
            <button type="button" className="v8-remote-video-btn" onClick={() => goView('video')}>
              <Video size={15} aria-hidden="true" />
              {copy('去录回课视频', 'Record Lesson Clip')}
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          </div>
        </div>
      </details>

      <section className="duo-bc-card duo-goal-ring-card" aria-label={copy('今日目标进度', 'Daily Goal Progress')}>
        <div className="duo-goal-ring-wrap">
          <svg className="duo-goal-ring-svg" viewBox="0 0 92 92" aria-hidden="true">
            <circle className="duo-goal-ring-track" cx="46" cy="46" r={GOAL_RING_RADIUS} />
            <circle
              className="duo-goal-ring-fill"
              cx="46"
              cy="46"
              r={GOAL_RING_RADIUS}
              strokeDasharray={GOAL_RING_CIRCUMFERENCE}
              strokeDashoffset={GOAL_RING_CIRCUMFERENCE * (1 - goalRatio)}
            />
          </svg>
          <div className="duo-goal-ring-center">
            <b>{todayMinutes}/{resolvedGoalMinutes}</b>
            <small>{copy('分钟', 'min')}</small>
          </div>
        </div>
        <div className="duo-goal-ring-copy">
          <span className={`duo-goal-pill${checkedInToday || goalRatio >= 1 ? '' : ' is-pending'}`}>
            {checkedInToday
              ? <><Check size={13} aria-hidden="true" />{copy('今日已打卡', 'Checked in')}</>
              : goalRatio >= 1
                ? copy('已满目标 · 可去打卡', 'Goal met · Ready to check in')
                : copy(`还差 ${Math.max(1, resolvedGoalMinutes - todayMinutes)} 分钟达标`, `${Math.max(1, resolvedGoalMinutes - todayMinutes)} min left`)}
          </span>
          <h2>{copy('今日专注练琴目标', 'Today Practice Goal')}</h2>
          <p>{copy(`每日目标 ${resolvedGoalMinutes} 分钟，看谱计时自动累计`, `Target ${resolvedGoalMinutes} min · tracked by practice timer`)}</p>
        </div>
        <button type="button" className="duo-bc-btn-primary" onClick={() => goView('practice')}>
          <Play size={16} aria-hidden="true" />
          {copy('去练习', 'Practice')}
        </button>
      </section>

      <section className="sd-panel" aria-labelledby="tb-assignments-title">
        <h2 className="sd-panel-header" id="tb-assignments-title"><Target size={17} aria-hidden="true" />{s("老师布置的练习任务")}</h2>
        {assignments.length > 0 ? <ul className="tb-list">
          {assignments.map((assignment) => <li key={assignment.id} className={`tb-item ${assignment.status === 'completed' ? 'mine' : ''}`}>
            <div>
              <p>{assignment.text}</p>
              <small>
                {s(ASSIGNMENT_STATUS_LABEL[assignment.status])}
                {assignment.targetMinutes !== null ? ` · ${s('目标 {{minutes}} 分钟', { minutes: assignment.targetMinutes })}` : ''}
                {assignment.targetRepetitions !== null ? ` · ${s('目标 {{count}} 遍', { count: assignment.targetRepetitions })}` : ''}
                {assignment.dueDate ? ` · ${s('期限 {{date}}', { date: assignment.dueDate })}` : ''}
                {` · ${s("{{date}} 布置", { date: assignment.assignedAt.slice(0, 10) })}`}
                {assignment.completedAt ? ` · ${s("{{date}} 已完成", { date: assignment.completedAt.slice(0, 10) })}` : ''}
              </small>
            </div>
            {(assignment.status === 'pending' || assignment.status === 'expired') && <button type="button" className="quiet" disabled={busyId === assignment.id} onClick={() => void completeAssignment(assignment)}>{busyId === assignment.id ? s("保存中…") : s("标记完成")}</button>}
          </li>)}
        </ul> : (
          <div className="tb-empty-assignments">
            <span className="tb-empty-badge" aria-hidden="true">
              <svg viewBox="0 0 48 48" width="44" height="44" fill="none" focusable="false">
                <circle cx="24" cy="24" r="20" fill="#DDF4FF" stroke="#84D8FF" strokeWidth="2.5" />
                <circle cx="24" cy="24" r="12" fill="#FFFFFF" stroke="#1CB0F6" strokeWidth="2.5" />
                <circle cx="24" cy="24" r="5" fill="#FFC800" />
                <path d="M33 15l6-6M35 9h4v4" stroke="#FF9600" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </span>
            <p className="onboarding-hint">{s("老师还没有布置练习任务。")}</p>
            <span className="tb-empty-sub">{copy('先按每日目标热手练熟当前曲目，老师布置新任务后会第一时间显示在这里。', 'Warm up with your current piece—new teacher assignments will appear here automatically.')}</span>
            <button type="button" className="duo-bc-btn-secondary tb-empty-cta" onClick={() => goView('practice')}>
              <Music2 size={15} aria-hidden="true" />
              {copy('先去练习当前曲目', 'Practice current piece')}
              <ChevronRight size={15} aria-hidden="true" />
            </button>
          </div>
        )}
      </section>
    </>}

    {showChallengesSection && <>
      <KnowledgeJourney />

      <section className="duo-bc-card" aria-label={copy('六模式指板训练器', '6-Mode Fretboard Trainer')}>
        <button
          type="button"
          className="duo-trainer-drawer-toggle"
          aria-expanded={trainerOpen}
          onClick={() => setTrainerOpen((open) => !open)}
        >
          <span>🎸 {copy('六模式指板训练器（音名 / 音程 / 和弦 / 调性）', '6-Mode Fretboard Trainer')}</span>
          <ChevronRight size={18} aria-hidden="true" style={{ transform: trainerOpen ? 'rotate(90deg)' : undefined }} />
        </button>
        {trainerOpen && (
          <div className="duo-trainer-drawer-body">
            <FretboardTrainer />
          </div>
        )}
      </section>

      <section className="duo-bc-card duo-bc-poster-banner" aria-label={copy('弹奏视频挑战', 'Performance Video Challenge')}>
        <div className="duo-bc-poster-copy">
          <b>{s("上传弹奏视频")}</b>
          <span>{copy('上传练习视频，获取 AI 建议与老师复核评级', 'Upload a performance video for AI feedback & teacher review')}</span>
        </div>
        <button type="button" className="duo-bc-btn-primary" onClick={() => goView('video')}>
          <Upload size={16} aria-hidden="true" />
          {s("上传弹奏视频求点评")}
          <ChevronRight size={16} aria-hidden="true" />
        </button>
      </section>
    </>}

    {showRecordsSection && <>
      <section className="duo-bc-card duo-teacher-badge-bar" aria-label={copy('老师评级勋章', 'Teacher Rating Badges')}>
        <div className="duo-teacher-profile">
          <div className="duo-teacher-avatar" aria-hidden="true">
            <BitmapImage
              srcs={[
                './assets/generated/skills-teacher-card-20260930-448.webp',
                './assets/generated/skills-teacher-card-20260930.png',
                './assets/generated/teacher-header-scene-20261019-640.webp',
              ]}
              width={112}
              height={112}
              decoding="async"
              loading="lazy"
              alt=""
            />
          </div>
          <div className="duo-teacher-profile-text">
            <b>{copy('专属吉他指导', 'Guitar Mentor')}</b>
            <small>
              {teacherRatings.length > 0
                ? copy(`已评定 ${teacherRatings.length} 项技巧`, `${teacherRatings.length} techniques rated`)
                : copy('等待老师评定技巧勋章', 'Awaiting teacher skill ratings')}
            </small>
          </div>
        </div>
        <div className="duo-tier-scale" aria-label={copy('评级勋章阶梯', 'Rating Tiers')}>
          {TEACHER_TIERS_ORDER.map((tier) => (
            <span key={tier} className={`duo-tier-chip${achievedTiers.has(tier) ? ' is-lit' : ''}`}>
              {tier}
            </span>
          ))}
        </div>
      </section>

      <section className="sd-panel" aria-labelledby="tb-ratings-title">
        <div className="sd-panel-header" id="tb-ratings-title"><Medal size={17} aria-hidden="true" />{s("老师的评级")}</div>
        {teacherRatings.length > 0 ? <ul className="tb-list">
          {teacherRatings.map((skill) => <li key={skill.id} className="tb-item">
            <b className={`sd-skill-tier tier-${skill.teacherTier}`}>{s(TIER_META[skill.teacherTier!].name)} {skill.teacherTier}</b>
            <div><b>{TECHNIQUE_BY_ID[skill.id] ? s(TECHNIQUE_BY_ID[skill.id].name) : skill.name}</b>{skill.lastEvidence?.type === 'teacher' && <small>{skill.lastEvidence.createdAt.slice(0, 10)}</small>}</div>
          </li>)}
        </ul> : <p className="onboarding-hint">{s("老师还没有写评级。多上传练习视频，老师会看到的。")}</p>}
      </section>

      <section className="sd-panel" aria-labelledby="tb-comments-title">
        <div className="duo-bc-card-head">
          <div className="sd-panel-header" id="tb-comments-title"><Guitar size={17} aria-hidden="true" />{s("视频评语")}</div>
          <button type="button" className="duo-bc-btn-secondary" onClick={() => goView('video')}>
            <Video size={15} aria-hidden="true" />
            {copy('去视频点评', 'Video Review')}
          </button>
        </div>
        {videos.length > 0 ? videos.map((video) => {
          const aiTs = dedupeTimestampsBySecond(extractVideoTimestamps(video.aiComment))
          const teacherTs = dedupeTimestampsBySecond(extractVideoTimestamps(video.teacherComment))
          return <div key={video.id} className="teacher-video-card">
            {video.filePath && (
              <video
                ref={(node) => { boardVideoRefs.current[video.id] = node }}
                className="teacher-video-player"
                controls
                playsInline
                preload="metadata"
                poster="./assets/generated/video-poster-cover-20261019-640.webp"
                src={video.filePath}
              />
            )}
            <div className="teacher-video-meta">
              {/* 标题统一走 displayVideoTitle:机器名(UUID/相机名)回退「练习视频」,与教师端/学员端点评记录同口径 */}
              <span>{displayVideoTitle(video.title) || s('练习视频')} <small>{video.createdAt.slice(0, 10)}</small></span>
              <small className="teacher-video-k3">{s("AI 点评:")}{video.aiComment ?? s("暂无 AI 点评")}</small>
              {aiTs.length > 0 && (
                <div className="v85-ts-bar" role="group" aria-label={copy('AI 点评时间轴跳转', 'AI feedback timestamps')}>
                  {aiTs.map((item) => (
                    <button
                      key={`tb-ai-${video.id}-${item.seconds}`}
                      type="button"
                      className="v85-ts-chip"
                      disabled={!video.filePath}
                      title={item.note ? `${item.label} ${item.note}` : item.label}
                      onClick={() => seekAndPlayVideo(boardVideoRefs.current[video.id], item.seconds)}
                    >
                      ▶ {item.label}
                    </button>
                  ))}
                </div>
              )}
              <small className={`teacher-video-comment ${video.teacherComment ? 'mine' : ''}`}>{video.teacherComment ? s("老师评语:{{comment}}", { comment: video.teacherComment }) : s("老师还没有写评语，等等看吧。")}</small>
              {teacherTs.length > 0 && (
                <div className="v85-ts-bar" role="group" aria-label={copy('老师评语时间轴跳转', 'Teacher comment timestamps')}>
                  {teacherTs.map((item) => (
                    <button
                      key={`tb-tch-${video.id}-${item.seconds}`}
                      type="button"
                      className="v85-ts-chip is-teacher"
                      disabled={!video.filePath}
                      title={item.note ? `${item.label} ${item.note}` : item.label}
                      onClick={() => seekAndPlayVideo(boardVideoRefs.current[video.id], item.seconds)}
                    >
                      ▶ {item.label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>
        }) : <p className="onboarding-hint">{s("还没有提交过视频。到「练习 → 视频点评」上传一段弹奏；若已绑定老师，也可以请老师查看并留言。")}</p>}
      </section>

      <section className="sd-panel" aria-labelledby="tb-ref-title">
        <div className="sd-panel-header" id="tb-ref-title"><Play size={17} aria-hidden="true" />{s("老师给你的示范")}</div>
        {referenceVideos.length > 0 ? referenceVideos.map((video) => <div key={video.id} className="teacher-video-card">
          {video.filePath && <video className="teacher-video-player" controls playsInline preload="metadata" poster="./assets/generated/video-poster-cover-20261019-640.webp" src={video.filePath} />}
          <div className="teacher-video-meta"><span>{video.title} <small>{s(techniqueName(video.techniqueId))} · {video.createdAt.slice(0, 10)}</small></span></div>
        </div>) : <p className="onboarding-hint">{s("还没有示范视频，老师上传后会出现在这里。")}</p>}
      </section>

      <CloudMessageBoard />
    </>}
  </main>
}

/* 日历月历工具:全部基于真实打卡与日程记录推导,不生成任何虚拟标记 */
