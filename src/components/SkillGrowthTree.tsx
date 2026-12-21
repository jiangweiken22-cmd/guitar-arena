/**
 * P6 技能树 · 学员侧三态成长面板(计划 P6,对接 server/routes-skills.mjs)。
 *
 * 四态配色(硬性要求):
 * - 灰   = 未涉及(none)
 * - 浅蓝 = 本曲涉及(involved,只是候选,不代表掌握)
 * - 金   = 练习中(practicing,只报告练习次数与分钟数)
 * - 发光 = 已掌握(mastered,老师确认 或 Kimi 视频建议 + 用户确认满 3 首不同曲谱)
 *
 * 诚实边界(红线,违者不许上线):
 * - 计时达标只增加练习次数,绝不显示「准确率 80%」之类的仪器级断言;
 * - Kimi 视频点评只显示「建议掌握度」;
 * - 和弦、弦号、品位、上下扫(verification === 'pending-confirm')在老师确认前显示「待确认」;
 * - 老师确认后才点亮「已掌握」发光态;
 * - 失败/降级文案不惩罚:不出现冻结/扣除,只用「继续练就会点亮」式鼓励。
 *
 * 与老师评级徽章(sd-skill-tier,D/C/B/A/S)共存:三态是学员侧成长状态,
 * 评级是老师给的等级,徽章放在节点角落与详情里。
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Sprout } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { AppDialog } from './AppDialog'
import BitmapImage from './BitmapImage'

import { isVideoVerifiableTechnique, TECHNIQUE_BY_ID, TECHNIQUES, type TechniqueId } from '../domain/skills'
import { loadMySkillRatings, TIER_META, TIER_ORDER, type SkillRatings, type SkillTier } from '../domain/skillRating'
import { getAllRecords, getRecord } from '../lib/db'
import { ApiError, isOfflineError } from '../lib/api/client'
import {
  confirmSkillSuggestion,
  fetchSkillsOverview,
  postSkillPracticeEvidence,
  type SkillEvidenceRef,
  type SkillOverviewItem,
  type SkillPracticeStats,
  type SkillsOverview,
} from '../lib/api/skills'
import './SkillGrowthTree.css'

/* 视图层固定素材/版式约定(20261001 原型批次:白卡友好 3D 黏土小插画,透明底;缺图回退同批次中性徽章)。 */
const skillIcon = (id: TechniqueId) => `./assets/generated/prototype-skill-card-${id}-20261001-transparent.png`
const skillIconLegacy = (id: TechniqueId) => `./assets/generated/skill-${id}-20260907.webp`
const SKILL_ICON_FALLBACK = './assets/generated/prototype-skill-card-medallion-20261001-transparent.png'
const skillIconChain = (id: TechniqueId) => [skillIcon(id).replace(/\.png$/, '-192.webp'), skillIcon(id), skillIconLegacy(id), SKILL_ICON_FALLBACK.replace(/\.png$/, '-192.webp'), SKILL_ICON_FALLBACK]
const GROUP_ORDER = ['基础定位', '和弦节奏', '组合能力']

const STATE_LABEL: Record<SkillOverviewItem['state'], string> = {
  none: '未涉及',
  involved: '本曲涉及',
  practicing: '练习中',
  mastered: '已掌握',
}

/* 技能详情里的所属分支名(与六分支技能树标题一致) */
const BRANCH_LABEL: Record<string, string> = {
  single: '基础单音',
  finger: '基础指力',
  chord: '基础和弦',
  pluck: '运指速度',
  strum: '手臂弹性 × 手腕弹性',
}

/* 四态配色复用琴艺卷轴视觉:灰=is-locked / 浅蓝=is-current / 发光=is-lit;
   金(练习中)is-practicing 与发光增强 is-mastered 是本面板新增类(见 SkillGrowthTree.css)。 */
const STATE_VISUAL: Record<SkillOverviewItem['state'], string> = {
  none: 'is-locked',
  involved: 'is-current',
  practicing: 'is-practicing',
  mastered: 'is-lit is-mastered',
}

type LocalScore = { id: string; title: string; scoreKey?: string; serverId?: string; detectedTechniqueIds?: TechniqueId[] }
type LocalProgress = {
  id: string
  passedScoreKeysByTechnique?: Partial<Record<TechniqueId, string[]>>
  craftedTechniqueIds?: TechniqueId[]
}

type SkillText = (text: string, values?: Record<string, unknown>) => string

const tierIndex = (tier: SkillTier) => TIER_ORDER.indexOf(tier)

/** 离线/服务端不可用时的本地兜底:仍按同一套四态口径渲染,只是没有证据与确认动作。 */
function buildLocalOverview(current: LocalScore | null, ratings: SkillRatings, progress: LocalProgress | null): SkillsOverview {
  const candidates = current?.detectedTechniqueIds ?? []
  const skills: SkillOverviewItem[] = TECHNIQUES.map((technique) => {
    const rating = ratings[technique.id]
    const tier = rating?.tier ?? null
    const passed = progress?.passedScoreKeysByTechnique?.[technique.id]?.length ?? 0
    const mastered = tier !== null
    const practicing = !mastered && passed > 0
    const involved = !mastered && !practicing && candidates.includes(technique.id)
    const state: SkillOverviewItem['state'] = mastered ? 'mastered' : practicing ? 'practicing' : involved ? 'involved' : 'none'
    const nextTierValue = tier === null ? TIER_ORDER[0] : (tierIndex(tier) < TIER_ORDER.length - 1 ? TIER_ORDER[tierIndex(tier) + 1] : null)
    const prerequisites = (technique.prerequisites ?? []).map((id) => {
      const currentTier = ratings[id]?.tier ?? null
      return { id, minTier: 'C' as SkillTier, currentTier, satisfied: currentTier !== null && tierIndex(currentTier) >= tierIndex('C') }
    })
    return {
      id: technique.id,
      name: technique.name,
      description: technique.description,
      group: technique.group,
      branch: technique.branch,
      isComposite: Boolean(technique.prerequisites?.length),
      verification: isVideoVerifiableTechnique(technique.id) ? 'video-verifiable' : 'pending-confirm',
      involved: candidates.includes(technique.id),
      practicing: passed > 0,
      mastered,
      state,
      tier,
      teacherTier: tier,
      selfTier: null,
      practice: { count: passed, sessionCount: passed, evidenceCount: 0, minutes: 0 },
      nextTier: nextTierValue === null ? null : {
        tier: nextTierValue,
        selfPath: { confirmedScores: 0, scoresPerTier: 3, remaining: 3, note: '每确认 3 首不同曲谱的 Kimi 视频建议升一级' },
        teacherPath: '老师评级可直接授予对应等级',
      },
      lastEvidence: rating ? { type: 'teacher', stage: null, scoreId: null, teacherId: null, modelVersion: null, tier: rating.tier, createdAt: rating.ratedAt } : null,
      prerequisites,
      prerequisitesMet: prerequisites.every((row) => row.satisfied),
    }
  })
  return {
    skills,
    currentScore: current ? { id: current.serverId ?? current.id, title: current.title, techniqueCandidates: candidates } : null,
  }
}

function formatEvidenceTime(createdAt: string) {
  return createdAt.replace('T', ' ').slice(0, 16)
}

/** 最近一次证据的诚实文案:Kimi 视频只叫「建议掌握度」,绝不写成准确率。 */
function evidenceLine(evidence: SkillEvidenceRef, scoreTitle: (scoreId: string | null) => string | null, s: SkillText): string {
  if (!evidence) return ''
  const when = formatEvidenceTime(evidence.createdAt)
  const score = scoreTitle(evidence.scoreId)
  const values = { when, score: score ? ` · 《${score}》` : '' }
  if (evidence.type === 'teacher' && evidence.tier) return s('老师评级 · {{name}} {{tier}} · {{when}}', { ...values, name: s(TIER_META[evidence.tier].name), tier: evidence.tier })
  if (evidence.type === 'kimi-video' && evidence.stage === 'suggestion') return s('Kimi 视频点评 · 建议掌握度(仅供参考,待确认){{score}} · {{when}}', values)
  if (evidence.type === 'kimi-video' && evidence.stage === 'confirmed') return s('Kimi 视频建议 · 已确认{{score}} · {{when}}', values)
  return s('自主练习记录{{score}} · {{when}}', values)
}

export function SkillGrowthTree() {
  const { t, i18n } = useTranslation('skills')
  const s: SkillText = (text, values) => String(t(text, { keySeparator: false, nsSeparator: false, defaultValue: text, ...values }))
  // Server-authored text is translated only when it exactly matches known interface copy.
  const serverText = (text: string) => i18n.exists(text, { ns: 'skills', keySeparator: false, nsSeparator: false, lng: 'en', fallbackLng: false }) ? s(text) : text
  const skillName = (skill: SkillOverviewItem) => s(TECHNIQUE_BY_ID[skill.id].name)
  const skillDescription = (skill: SkillOverviewItem) => s(TECHNIQUE_BY_ID[skill.id].description)
  const [overview, setOverview] = useState<SkillsOverview | null>(null)
  const [ratings, setRatings] = useState<SkillRatings>({})
  const [scores, setScores] = useState<LocalScore[]>([])
  /** serverBacked=false 表示走本地兜底(离线或旧服务端),不提供证据/确认动作。 */
  const [serverBacked, setServerBacked] = useState(true)
  const [detailId, setDetailId] = useState<TechniqueId | null>(null)
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState<{ key: string; values?: Record<string, unknown>; raw?: boolean } | null>(null)

  useEffect(() => {
    let active = true
    const load = async () => {
      const [localScores, localRatings, localCurrent, localProgress] = await Promise.all([
        getAllRecords<LocalScore>('scores').catch(() => [] as LocalScore[]),
        loadMySkillRatings(),
        getRecord<LocalScore>('scores', 'current').catch(() => undefined),
        getRecord<LocalProgress>('progress', 'current').catch(() => undefined),
      ])
      if (!active) return
      setScores(localScores)
      setRatings(localRatings)
      try {
        const remote = await fetchSkillsOverview()
        if (!active) return
        setOverview(remote)
        setServerBacked(true)
      } catch {
        if (!active) return
        setOverview(buildLocalOverview(localCurrent ?? null, localRatings, localProgress ?? null))
        setServerBacked(false)
      }
    }
    void load()
    return () => { active = false }
  }, [])

  const detail = detailId ? overview?.skills.find((skill) => skill.id === detailId) ?? null : null
  const detailRating = detail ? ratings[detail.id] : undefined

  /** 推荐曲谱:本机曲谱库中真实涉及该技巧的谱(识谱候选),去重后最多 3 首。 */
  const recommendedScores = useMemo(() => {
    if (!detail) return [] as string[]
    const seen = new Set<string>()
    const titles: string[] = []
    for (const score of scores) {
      if (!score.detectedTechniqueIds?.includes(detail.id)) continue
      const key = score.scoreKey ?? score.title
      if (seen.has(key)) continue
      seen.add(key)
      titles.push(score.title)
      if (titles.length >= 3) break
    }
    return titles
  }, [detail, scores])

  const scoreTitle = useCallback((scoreId: string | null) => {
    if (!scoreId) return null
    if (overview?.currentScore?.id === scoreId) return overview.currentScore.title
    return scores.find((score) => score.serverId === scoreId || score.id === scoreId)?.title ?? null
  }, [overview, scores])

  const applySkill = (next: SkillOverviewItem) => {
    setOverview((current) => current ? { ...current, skills: current.skills.map((skill) => skill.id === next.id ? next : skill) } : current)
  }
  const applyPractice = (techniqueId: TechniqueId, practice: SkillPracticeStats) => {
    setOverview((current) => current ? {
      ...current,
      skills: current.skills.map((skill) => skill.id === techniqueId && !skill.mastered
        ? { ...skill, practice, practicing: true, state: 'practicing' }
        : skill.id === techniqueId ? { ...skill, practice } : skill),
    } : current)
  }

  const actionError = (error: unknown, fallback: string) => {
    if (isOfflineError(error)) return { key: '现在网络不通，恢复后再试试。' }
    if (error instanceof ApiError && error.message) return { key: error.message, raw: true }
    return { key: fallback }
  }

  /* 练过一次记一笔(POST practice-evidence,幂等键由 apiFetch 自动生成,重试安全)。 */
  const markPracticed = async () => {
    if (!detail || busy) return
    setBusy(true)
    setMessage(null)
    try {
      const result = await postSkillPracticeEvidence(detail.id, { scoreId: overview?.currentScore?.id ?? null })
      applyPractice(detail.id, result.practice)
      setMessage({ key: '已记下这次练习，继续练就会点亮✨' })
    } catch (error) {
      setMessage(actionError(error, '暂时没记上，稍后再试试。'))
    } finally {
      setBusy(false)
    }
  }

  /* 确认 Kimi「建议掌握度」(POST confirm):3 首不同曲谱升一级;服务端已确认过时返回 alreadyConfirmed。 */
  const confirmSuggestion = async () => {
    if (!detail || busy) return
    const scoreId = detail.lastEvidence?.type === 'kimi-video' && detail.lastEvidence.stage === 'suggestion' ? detail.lastEvidence.scoreId : null
    if (!scoreId) return
    setBusy(true)
    setMessage(null)
    try {
      const result = await confirmSkillSuggestion(detail.id, { scoreId })
      applySkill(result.skill)
      if (result.confirm.alreadyConfirmed) setMessage({ key: '这条建议之前已经确认过啦。' })
      else if (result.awarded) setMessage({ key: '确认成功，点亮{{name}} {{tier}}！奖励 {{points}} 积分✨', values: { name: TIER_META[result.awarded.tier].name, tier: result.awarded.tier, points: result.awarded.points } })
      else setMessage({ key: '已确认。同一技能确认满 3 首不同曲谱就会升级，继续加油！' })
    } catch (error) {
      setMessage(actionError(error, '暂时没确认上，稍后再试试。'))
    } finally {
      setBusy(false)
    }
  }

  if (!overview) return null
  const currentCandidates = overview.currentScore?.techniqueCandidates ?? []
  const involvedNames = currentCandidates.map((id) => TECHNIQUE_BY_ID[id] ? s(TECHNIQUE_BY_ID[id].name) : id)
  const confirmable = serverBacked && detail?.lastEvidence?.type === 'kimi-video' && detail.lastEvidence.stage === 'suggestion' && Boolean(detail.lastEvidence.scoreId)

  return <section className="sd-panel p6-growth-panel" aria-label={s('技能成长树')}>
    <div className="p6-growth-head">
      <h2 className="sd-section-title"><Sprout size={17} aria-hidden="true" />{s('技能成长树')}</h2>
      <p className="p6-growth-caption">{s('灰 未涉及 · 浅蓝 本曲涉及 · 金 练习中 · 发光 已掌握。计时只记练习时长，不评判准确率；点亮以老师确认或 Kimi 视频建议确认为准。')}</p>
    </div>

    {/* 硬性要求 1:技能树顶部显示当前曲谱涉及技能 */}
    <div className="p6-growth-current" aria-label={s('当前曲谱涉及技能')}>
      {overview.currentScore
        ? <>
          <p className="tiny-tag">{overview.currentScore.title}</p>
          <b>{s('当前曲谱涉及技能')}</b>
          <span>{involvedNames.length ? involvedNames.join(' · ') : s('这张谱还在分析涉及哪些技巧。')}</span>
        </>
        : <span>{s('先确认一张乐谱，练吉他会在这里标出本曲涉及的技能。')}</span>}
    </div>
    {!serverBacked && <p className="p6-growth-offline">{s('离线模式：先看着本地进度，联网后自动和服务器对齐。')}</p>}

    {GROUP_ORDER.map((group) => {
      const groupSkills = overview.skills.filter((skill) => skill.group === group)
      if (!groupSkills.length) return null
      return <section key={group} className="p6-growth-group" aria-label={s(group)}>
        <h3 className="p6-growth-group-title">{s(group)}</h3>
        <div className="sd-skill-tree p6-growth-grid">
          {groupSkills.map((skill) => {
            const tier = skill.tier
            return <button key={skill.id} type="button"
              className={`sd-skill-node p6-skill-node p6-state-${skill.state} ${STATE_VISUAL[skill.state]}`}
              onClick={() => { setDetailId(skill.id); setMessage(null) }}
              aria-label={s('{{name}} 技能详情', { name: skillName(skill) })}>
              <span className="sd-skill-level">{s(STATE_LABEL[skill.state])}</span>
              {tier && <span className={`sd-skill-tier tier-${tier} p6-skill-tier`} title={s('老师评级/已确认等级：{{name}}（{{tier}}级）', { name: s(TIER_META[tier].name), tier })}>{s(TIER_META[tier].name)} {tier}</span>}
              {/* 图标为装饰(名称在按钮 aria-label 上),alt 置空避免与技能卷轴的可访问名冲突 */}
              <BitmapImage className="sd-skill-icon" srcs={skillIconChain(skill.id)} width={192} height={192} loading="lazy" decoding="async" alt="" aria-hidden="true" />
              <span className="p6-skill-name">{skillName(skill)}</span>
              <small className="p6-skill-subline">
                {skill.practice.count > 0 ? s('已练 {{count}} 次 · {{minutes}} 分钟', { count: skill.practice.count, minutes: skill.practice.minutes }) : s(STATE_LABEL[skill.state])}
              </small>
              {skill.verification === 'pending-confirm' && !skill.mastered && <em className="p6-chip p6-chip-pending">{s('待确认')}</em>}
            </button>
          })}
        </div>
      </section>
    })}

    {/* 硬性要求 3:点击节点弹出详情 */}
    {detail && <AppDialog label={s('{{name}}技能详情', { name: skillName(detail) })} overlayClassName="sd-eggpop-overlay sk-growth-overlay" onClose={() => setDetailId(null)}>
      <div className="sd-eggpop p6-skill-detail" onClick={(event) => event.stopPropagation()}>
        <button type="button" className="skill-detail-close" aria-label={s('关闭')} onClick={() => setDetailId(null)}>✕</button>
        <BitmapImage className="rm-node-icon big" srcs={skillIconChain(detail.id)} width={192} height={192} decoding="async" alt="" aria-hidden="true" />
        <b className="sd-eggpop-name">{skillName(detail)}</b>
        <span className="skill-detail-tags">
          <em className={`rm-state p6-tag-${detail.state}`}>{s(STATE_LABEL[detail.state])}</em>
          {detail.tier && <b className={`sd-skill-tier tier-${detail.tier}`}>{s(TIER_META[detail.tier].name)} {detail.tier}</b>}
          {detail.verification === 'pending-confirm' && !detail.mastered && <em className="p6-chip p6-chip-pending">{s('待确认 · 老师确认后点亮')}</em>}
          {detail.isComposite && <em className="p6-chip">{s('组合技能')}</em>}
        </span>

        <dl className="p6-detail-list">
          <div><dt>{s('需要练什么')}</dt><dd>{skillDescription(detail)}</dd></div>
          <div><dt>{s('所属分支')}</dt><dd>{BRANCH_LABEL[detail.branch] ? s(BRANCH_LABEL[detail.branch]) : detail.branch}</dd></div>
          <div><dt>{s('推荐曲谱')}</dt><dd>{recommendedScores.length ? recommendedScores.join('、') : s('导入包含这个技巧的曲谱后，会出现在这里。')}</dd></div>
          <div><dt>{s('练习记录')}</dt><dd>{detail.practice.count > 0
            ? s('已练 {{count}} 次 · 累计 {{minutes}} 分钟（计时只说明练习时长，不代表准确率）', { count: detail.practice.count, minutes: detail.practice.minutes })
            : s('还没有练习记录，练过一次就会记在这里。')}</dd></div>
          <div><dt>{s('最近一次证据')}</dt><dd>{detail.lastEvidence ? evidenceLine(detail.lastEvidence, scoreTitle, s) : s('还没有证据。')}</dd></div>
          <div><dt>{s('老师评语')}</dt><dd>{detailRating?.note ? detailRating.note : s('老师还没写评语，先把技巧练稳吧。')}</dd></div>
          <div><dt>{s('下一等级')}</dt><dd>{detail.nextTier
            ? <>
              {s(TIER_META[detail.nextTier.tier].name)} {detail.nextTier.tier}
              <small>{s('Kimi 视频建议确认进度 {{count}}/{{total}}（{{note}}）', { count: detail.nextTier.selfPath.scoresPerTier - detail.nextTier.selfPath.remaining, total: detail.nextTier.selfPath.scoresPerTier, note: serverText(detail.nextTier.selfPath.note) })}</small>
              <small>{serverText(detail.nextTier.teacherPath)}</small>
            </>
            : s('已是最高等级 钻石 S，继续保持！')}</dd></div>
          {detail.prerequisites.length > 0 && <div><dt>{s('前置技能')}</dt><dd>
            <ul className="p6-prereq-list">
              {detail.prerequisites.map((prerequisite) => <li key={prerequisite.id} className={prerequisite.satisfied ? 'ok' : ''}>
                {TECHNIQUE_BY_ID[prerequisite.id] ? s(TECHNIQUE_BY_ID[prerequisite.id].name) : prerequisite.id} ≥ {s(TIER_META[prerequisite.minTier].name)} {prerequisite.minTier}
                {s('（当前 {{tier}}{{status}}）', { tier: prerequisite.currentTier ? `${s(TIER_META[prerequisite.currentTier].name)} ${prerequisite.currentTier}` : s('未掌握'), status: prerequisite.satisfied ? ' ✅' : ` · ${s('还没达成')}` })}
              </li>)}
            </ul>
            {detail.isComposite && <small>{s('组合技能要把前置技能全部练到达标。')}</small>}
          </dd></div>}
        </dl>

        {serverBacked && <div className="p6-detail-actions">
          <button type="button" className="sd-btn sd-btn-quiet" disabled={busy} onClick={() => void markPracticed()}>{s('练过一次，记一笔')}</button>
          {confirmable && <button type="button" className="sd-btn sd-btn-primary" disabled={busy} onClick={() => void confirmSuggestion()}>{s('确认 Kimi 建议掌握度')}</button>}
        </div>}
        {message && <p className="notice" role="status">{message.raw ? message.key : s(message.key, { ...message.values, ...(typeof message.values?.name === 'string' ? { name: s(message.values.name) } : {}) })}</p>}
        {/* 硬性要求 6:失败/降级不惩罚,只有鼓励 */}
        <p className="p6-encourage">{detail.mastered ? s('已点亮！保持练习，向下一等级出发。') : s('继续练就会点亮✨ 练得不好也不会扣掉任何进度。')}</p>
      </div>
    </AppDialog>}
  </section>
}
