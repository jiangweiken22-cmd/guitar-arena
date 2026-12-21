/**
 * P9 技能评级(契约:GET /teacher/ratings/preview、POST /teacher/ratings、
 * POST /teacher/ratings/:id/retry-award):
 * - 面板顶部「待确认技能证据」区(对齐「教师评级礼品」原型):选中学员+技巧后展示
 *   当前等级、最新演奏视频入口、最近练习记录条数与分钟数(复用 GET /teacher/students/:id);
 *   练习记录没有技巧维度,证据区明示「仅供参考,结合视频与实际表现判断」,不伪造归因;
 * - 点级别先拉奖励预览(积分/奖章/是否已发过;降级文案不惩罚,用服务端 hint 原文);
 * - 确认才提交;提交期间按钮禁用;
 * - 发奖异常(rewardPending)→ 显示「待补发」+ 明确的「补发奖励」按钮,不要求重复评级;
 * - 补发幂等:重复调用返回 alreadyAwarded,只提示不重复发。
 */

import { useCallback, useEffect, useRef, useState } from 'react'
import { Gift, Medal, Play, ShieldCheck, Timer } from 'lucide-react'
import {
  createTeacherRating,
  fetchRatingPreview,
  fetchTeacherStudentDetail,
  retryTeacherRatingAward,
  transitionTeacherRedemption,
  type RatingPreview,
  type StudentRatingRow,
  type TeacherStudentDetail,
  type TeacherStudentSummary,
  type TeacherTodos,
} from '../../lib/api/teacher'
import { ApiError } from '../../lib/api/client'
import { getSessionRevision, getSessionUser } from '../../lib/api/auth'
import { TECHNIQUES, type TechniqueId } from '../../domain/skills'
import { SKILL_TREE_OPTIONS } from '../../domain/skillChart'
import { TIER_META, TIER_ORDER, type SkillTier } from '../../domain/skillRating'
import { teacherRedemptionName } from '../../domain/gifts'
import { displayVideoTitle } from '../../domain/videoTitle'
import { AppDialog } from '../AppDialog'
import { formatDate, formatDateTime, formatSeconds, techniqueName, useTeacherText, teacherNotice, type TeacherNoticeHandler } from './shared'

type PendingAward = { ratingId: string; studentId: string; techniqueId: TechniqueId; tier: SkillTier }
type StudentDraft = { note: string; techniqueId: TechniqueId }
type RatingDraft = { selectedId: string; students: Record<string, StudentDraft> }
type RatingConfirmation = { studentId: string; techniqueId: TechniqueId; tier: SkillTier; data: RatingPreview }

const ratingTechniques = [...SKILL_TREE_OPTIONS, { id: 'open-string', name: '空弦控制', card: 'branch-single', cardTitle: '基础单音', trackable: true }].filter((skill, index, all) => all.findIndex((item) => item.id === skill.id) === index).map((skill) => ({ ...skill, id: skill.id as TechniqueId, name: TECHNIQUES.find((technique) => technique.id === skill.id)?.name ?? skill.name }))
const ratingTechniqueName = (id: TechniqueId) => ratingTechniques.find((technique) => technique.id === id)?.name ?? techniqueName(id)

function readRatingDraft(key: string | null): RatingDraft {
  const empty: RatingDraft = { selectedId: '', students: {} }
  if (!key) return empty
  try {
    const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null') as RatingDraft | null
    if (!saved || typeof saved.selectedId !== 'string' || !saved.students || typeof saved.students !== 'object') return empty
    return {
      selectedId: saved.selectedId,
      students: Object.fromEntries(Object.entries(saved.students)
        .filter(([, draft]) => draft && typeof draft.note === 'string' && ratingTechniques.some((technique) => technique.id === draft.techniqueId))
        .map(([studentId, draft]) => [studentId, { note: draft.note.slice(0, 60), techniqueId: draft.techniqueId }])),
    }
  } catch {
    return empty
  }
}

function studentPendingAwards(awards: PendingAward[], studentId: string): PendingAward[] {
  return [...new Map(awards.filter((award) => award.studentId === studentId).map((award) => [award.ratingId, award])).values()]
}

export function RatingPanel({ students, preset, redemptions, onChanged, onNotice, onOpenVideos, onSelectionChange }: {
  students: TeacherStudentSummary[]
  preset: { studentId: string; techniqueId?: TechniqueId } | null
  redemptions: TeacherTodos['pendingRedemptions']
  onChanged: () => void
  onNotice: TeacherNoticeHandler
  onOpenVideos?: (target: { videoId: string; studentId: string; studentUsername: string }) => void
  onSelectionChange?: (studentId: string, techniqueId?: TechniqueId) => void
}) {
  const s = useTeacherText()
  const [storageKey] = useState(() => {
    const username = getSessionUser()?.username
    return username ? `tingxian-teacher-rating-draft:${username}` : null
  })
  const [draft, setDraft] = useState<RatingDraft>(() => {
    const saved = readRatingDraft(storageKey)
    const selectedId = preset?.studentId ?? saved.selectedId
    return {
      selectedId,
      students: { ...saved.students, ...(selectedId ? { [selectedId]: {
        note: saved.students[selectedId]?.note ?? '',
        techniqueId: preset?.techniqueId ?? saved.students[selectedId]?.techniqueId ?? TECHNIQUES[0].id,
      } } : {}) },
    }
  })
  const { selectedId } = draft
  const note = draft.students[selectedId]?.note ?? ''
  const evidenceTechnique = draft.students[selectedId]?.techniqueId ?? TECHNIQUES[0].id
  const [detail, setDetail] = useState<TeacherStudentDetail | null>(null)
  const [loadingRatings, setLoadingRatings] = useState(Boolean(selectedId))
  const [ratingsError, setRatingsError] = useState(false)
  const [preview, setPreview] = useState<RatingConfirmation | null>(null)
  const [previewLoading, setPreviewLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [pendingAwards, setPendingAwards] = useState<PendingAward[]>([])
  const [retryingId, setRetryingId] = useState<string | null>(null)
  const [transitioningRedemptionId, setTransitioningRedemptionId] = useState<string | null>(null)
  const mountedRef = useRef(false)
  const sessionRevisionRef = useRef(getSessionRevision())
  const selectedIdRef = useRef(selectedId)
  const draftRef = useRef(draft)
  const detailRequestRef = useRef(0)
  const previewRequestRef = useRef(0)
  const previewLoadingRef = useRef(false)
  const previewTriggerRef = useRef<HTMLButtonElement | null>(null)
  const submittingRef = useRef(false)
  const retryingRef = useRef<string | null>(null)
  const callbacksRef = useRef({ onNotice, onChanged, onSelectionChange })
  callbacksRef.current = { onNotice, onChanged, onSelectionChange }
  draftRef.current = draft

  const isActive = useCallback(() => mountedRef.current && getSessionRevision() === sessionRevisionRef.current, [])

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      detailRequestRef.current += 1
      previewRequestRef.current += 1
    }
  }, [])

  useEffect(() => {
    if (!storageKey || !isActive()) return
    try { sessionStorage.setItem(storageKey, JSON.stringify(draft)) } catch { /* storage is optional */ }
  }, [draft, storageKey, isActive])

  const reloadRatings = useCallback(async (studentId: string, preservePending = false) => {
    if (!isActive() || selectedIdRef.current !== studentId) return
    const request = ++detailRequestRef.current
    const isCurrent = () => isActive() && selectedIdRef.current === studentId && request === detailRequestRef.current
    setLoadingRatings(true)
    setRatingsError(false)
    try {
      const next = await fetchTeacherStudentDetail(studentId)
      if (!isCurrent()) return
      if (next.student.id !== studentId) throw new Error('Unexpected student detail')
      setDetail(next)
      setPendingAwards((current) => [
        ...current.filter((award) => award.studentId !== studentId),
        ...studentPendingAwards([
          ...(preservePending || next.pendingRatingAwards === undefined ? current : []),
          ...(next.pendingRatingAwards ?? []),
        ], studentId),
      ])
    } catch (err) {
      if (!isCurrent()) return
      setDetail(null)
      setRatingsError(true)
      callbacksRef.current.onNotice(err instanceof ApiError ? err.message : '读取评级失败，请稍后再试。', err instanceof ApiError ? { key: '', raw: true } : undefined)
    } finally {
      if (isCurrent()) setLoadingRatings(false)
    }
  }, [isActive])

  const selectStudent = useCallback((studentId: string, techniqueId?: TechniqueId) => {
    if (!isActive() || submittingRef.current) return
    if (studentId !== selectedIdRef.current) {
      selectedIdRef.current = studentId
      detailRequestRef.current += 1
      previewRequestRef.current += 1
      previewLoadingRef.current = false
      setPreview(null)
      setPreviewLoading(false)
      setDetail(null)
      setRatingsError(false)
      setLoadingRatings(Boolean(studentId))
    }
    const nextTechnique = techniqueId ?? draftRef.current.students[studentId]?.techniqueId ?? TECHNIQUES[0].id
    setDraft((current) => ({
      ...current,
      selectedId: studentId,
      students: { ...current.students, ...(studentId ? { [studentId]: { note: current.students[studentId]?.note ?? '', techniqueId: nextTechnique } } : {}) },
    }))
    callbacksRef.current.onSelectionChange?.(studentId, nextTechnique)
  }, [isActive])

  useEffect(() => {
    if (preset?.studentId) selectStudent(preset.studentId, preset.techniqueId)
  }, [preset?.studentId, preset?.techniqueId, selectStudent])

  useEffect(() => {
    if (selectedId) void reloadRatings(selectedId)
  }, [selectedId, reloadRatings])

  const updateNote = (value: string) => {
    if (submittingRef.current) return
    setDraft((current) => ({ ...current, students: { ...current.students, [selectedId]: { techniqueId: evidenceTechnique, note: value } } }))
  }

  const closePreview = useCallback(() => {
    if (submittingRef.current) return
    previewRequestRef.current += 1
    previewLoadingRef.current = false
    setPreviewLoading(false)
    setPreview(null)
  }, [])

  useEffect(() => {
    if (!preview && !previewLoading && !submitting && previewTriggerRef.current?.isConnected) {
      previewTriggerRef.current.focus()
      previewTriggerRef.current = null
    }
  }, [preview, previewLoading, submitting])

  const latestByTechnique = new Map<TechniqueId, StudentRatingRow>()
  for (const rating of detail?.ratings ?? []) {
    if (!latestByTechnique.has(rating.techniqueId)) latestByTechnique.set(rating.techniqueId, rating)
  }
  const visiblePendingAwards = studentPendingAwards(pendingAwards, selectedId)

  const openPreview = async (techniqueId: TechniqueId, tier: SkillTier, trigger: HTMLButtonElement) => {
    const studentId = selectedId
    if (!isActive() || !studentId || detail?.student.id !== studentId || loadingRatings || ratingsError || submittingRef.current || previewLoadingRef.current || retryingRef.current) return
    previewTriggerRef.current = trigger
    const request = ++previewRequestRef.current
    const isCurrent = () => isActive() && selectedIdRef.current === studentId && request === previewRequestRef.current
    previewLoadingRef.current = true
    setPreviewLoading(true)
    try {
      const data = await fetchRatingPreview({ studentId, techniqueId, tier })
      if (isCurrent()) setPreview({ studentId, techniqueId, tier, data })
    } catch (err) {
      if (isCurrent()) callbacksRef.current.onNotice(err instanceof ApiError ? err.message : '奖励预览读取失败，请稍后再试。', err instanceof ApiError ? { key: '', raw: true } : undefined)
    } finally {
      if (isCurrent()) {
        previewLoadingRef.current = false
        setPreviewLoading(false)
      }
    }
  }

  const submitRating = async () => {
    if (!isActive() || !preview || preview.studentId !== selectedIdRef.current || submittingRef.current || retryingRef.current) return
    const { studentId, techniqueId, tier } = preview
    submittingRef.current = true
    setSubmitting(true)
    try {
      const result = await createTeacherRating({ studentId, techniqueId, tier, ...(note.trim() ? { note: note.trim() } : {}) })
      if (!isActive() || selectedIdRef.current !== studentId) return
      const values = { technique: ratingTechniqueName(techniqueId), tierName: TIER_META[tier].name, tier }
      const fixed = ['technique', 'tierName']
      if (result.rewardPending) {
        setPendingAwards((current) => [...current.filter((award) => award.ratingId !== result.rating.id), { ratingId: result.rating.id, studentId, techniqueId, tier }])
        callbacksRef.current.onNotice(...teacherNotice('「{{technique}}」{{tierName}}（{{tier}} 级）已保存，但奖励发放失败——请到下方「待补发奖励」点补发，不需要重复评级。', values, fixed))
      } else if (result.awarded) {
        callbacksRef.current.onNotice(...teacherNotice('已把「{{technique}}」{{tierName}}（{{tier}} 级）评给学员，{{points}} 积分与奖章已发放（当前积分 {{total}}）。', { ...values, points: result.awarded.points, total: result.points }, fixed))
      } else if (preview.data.wouldAward === false && preview.data.alreadyAwarded) {
        callbacksRef.current.onNotice(...teacherNotice('「{{technique}}」{{tierName}}（{{tier}} 级）已保存；该级别奖励此前已发放，本次不重复发放。', values, fixed))
      } else {
        callbacksRef.current.onNotice(...teacherNotice('「{{technique}}」{{tierName}}（{{tier}} 级）已保存（降级或平级不发放奖励，已发积分不扣回）。', values, fixed))
      }
      setPreview(null)
      setDraft((current) => ({ ...current, students: { ...current.students, [studentId]: { ...current.students[studentId], note: '' } } }))
      await reloadRatings(studentId, result.rewardPending)
      if (isActive()) callbacksRef.current.onChanged()
    } catch (err) {
      if (isActive()) callbacksRef.current.onNotice(err instanceof ApiError ? err.message : '评级提交失败，请稍后再试。', err instanceof ApiError ? { key: '', raw: true } : undefined)
    } finally {
      submittingRef.current = false
      if (isActive()) setSubmitting(false)
    }
  }

  const retryAward = async (pending: PendingAward) => {
    if (!isActive() || pending.studentId !== selectedIdRef.current || retryingRef.current || submittingRef.current) return
    retryingRef.current = pending.ratingId
    setRetryingId(pending.ratingId)
    const isCurrent = () => isActive() && selectedIdRef.current === pending.studentId
    try {
      const result = await retryTeacherRatingAward(pending.ratingId)
      if (!isActive()) return
      setPendingAwards((current) => current.filter((item) => item.ratingId !== pending.ratingId))
      if (isCurrent()) {
        if (result.awarded) callbacksRef.current.onNotice(...teacherNotice('补发成功：{{points}} 积分与奖章已入账（当前积分 {{total}}）。', { points: result.awarded.points, total: result.points }))
        else callbacksRef.current.onNotice('该奖励此前已入账，无需重复补发。')
      }
      callbacksRef.current.onChanged()
    } catch (err) {
      if (isCurrent()) callbacksRef.current.onNotice(err instanceof ApiError ? err.message : '补发失败，请稍后再试。', err instanceof ApiError ? { key: '', raw: true } : undefined)
    } finally {
      if (isCurrent()) await reloadRatings(pending.studentId)
      retryingRef.current = null
      if (isActive()) setRetryingId(null)
    }
  }

  const transitionRedemption = async (redemption: TeacherTodos['pendingRedemptions'][number]) => {
    if (transitioningRedemptionId) return
    const next = redemption.status === 'pending' ? 'approved' : 'fulfilled'
    setTransitioningRedemptionId(redemption.id)
    try {
      await transitionTeacherRedemption(redemption.id, next)
      onNotice(next === 'approved' ? '已批准礼品兑换，线下发放后请再登记为已发放。' : '已登记礼品发放，兑换流程完成。')
      onChanged()
    } catch (err) {
      onNotice(err instanceof ApiError ? err.message : '礼品状态更新失败，请稍后再试。', err instanceof ApiError ? { key: '', raw: true } : undefined)
    } finally {
      setTransitioningRedemptionId(null)
    }
  }

  return <div className="tch-rating-grid">
    <section className="sd-panel admin-panel tch-rating" aria-label={s("技能评级")}>
      <div className="sd-panel-header"><Medal size={17} aria-hidden="true" />{s("技能评分与升级")}</div>
      <div className="teacher-student-picker">
        <span>{s("为哪位学员评分")}</span>
        <select aria-label={s("为哪位学员评分")} value={selectedId} disabled={submitting} onChange={(event) => selectStudent(event.target.value)}>
          <option value="">{s("选择学员…")}</option>
          {students.map((student) => <option key={student.id} value={student.id}>{student.displayName}（{student.username}）</option>)}
        </select>
      </div>
      {!selectedId && <p className="onboarding-hint">{s("先选择一位学员，再为 TA 的技能评分。")}</p>}
      {selectedId && loadingRatings && <p className="onboarding-hint" role="status">{s("正在读取评级…")}</p>}
      {selectedId && !loadingRatings && ratingsError && <div className="onboarding-hint" role="alert">
        <p>{s("评级与证据读取失败，当前状态未知，请重试后再评分。")}</p>
        <button type="button" className="quiet" onClick={() => void reloadRatings(selectedId)}>{s("重试")}</button>
      </div>}
      {selectedId && !loadingRatings && !ratingsError && detail?.student.id === selectedId && <section className="tch-evidence" aria-labelledby="teacher-evidence-title">
        <div className="tch-evidence-head">
          <h3 id="teacher-evidence-title"><ShieldCheck size={16} aria-hidden="true" />{s("待确认的技能证据")}</h3>
          <label className="tch-evidence-pick"><span>{s("选择技巧")}</span>
            <select aria-label={s("查看哪项技巧的证据")} value={evidenceTechnique} disabled={submitting} onChange={(event) => selectStudent(selectedId, event.target.value as TechniqueId)}>
              {ratingTechniques.map((technique) => <option key={technique.id} value={technique.id}>{s(technique.cardTitle)} · {s(technique.name)}</option>)}
            </select></label>
        </div>
        <p className="tch-evidence-current">
          {s('「{{name}}」当前等级：', { name: s(ratingTechniqueName(evidenceTechnique)) })}{latestByTechnique.get(evidenceTechnique)
            ? <b className={`sd-skill-tier tier-${latestByTechnique.get(evidenceTechnique)!.tier}`}>{s(TIER_META[latestByTechnique.get(evidenceTechnique)!.tier].name)} {latestByTechnique.get(evidenceTechnique)!.tier}</b>
            : <small>{s("尚未评级")}</small>}
        </p>
        <ul className="tch-evidence-list">
          <li>
            <span className="tch-evidence-icon tch-kind-orange" aria-hidden="true"><Play size={15} /></span>
            <div>
              <b>{s("最新演奏视频")}</b>
              {detail.videos.length > 0
                ? <small>《{displayVideoTitle(detail.videos[0].title) || s('练习视频')}》 · {formatDateTime(detail.videos[0].createdAt)}{detail.videos[0].teacherComment ? s(" · 已有点评") : detail.videos[0].aiComment ? s(" · AI 点评已完成") : s(" · 待点评")}</small>
                : <small>{s("还没有演奏视频，暂无视频证据")}</small>}
            </div>
            {detail.videos.length > 0 && onOpenVideos && <button type="button" className="quiet tch-evidence-open" disabled={submitting} onClick={() => onOpenVideos({ videoId: detail.videos[0].id, studentId: detail.student.id, studentUsername: detail.student.username })}>{s("去视频区查看")}</button>}
          </li>
          <li>
            <span className="tch-evidence-icon tch-kind-purple" aria-hidden="true"><Timer size={15} /></span>
            <div>
              <b>{s("最近练习记录")}</b>
              <small>{s('最近 {{count}} 次 · 共 {{duration}}；累计 {{total}} 次 · {{totalDuration}}', { count: detail.recentSessions.length, duration: formatSeconds(detail.recentSessions.reduce((sum, session) => sum + session.seconds, 0)), total: detail.totals.sessionCount, totalDuration: formatSeconds(detail.totals.totalSeconds) })}</small>
            </div>
          </li>
        </ul>
        <p className="tch-evidence-note">{s("评级需教师人工复核：练习记录未按技巧归因，以上数据仅供参考，请结合视频与实际表现进行判断。")}</p>
      </section>}
      {selectedId && !loadingRatings && !ratingsError && detail?.student.id === selectedId && <>
        <label className="onboarding-field tch-rating-note-field"><span>{s("评级备注（可选，会随评级保存）")}</span>
          <input aria-label={s("评级备注")} value={note} disabled={submitting} onChange={(event) => updateNote(event.target.value)} maxLength={60} placeholder={s("例如：节奏稳多了，继续加油")} />
          <small className="tch-note-count" aria-hidden="true">{note.length}/60</small></label>
        <div className="teacher-rate-head" aria-hidden="true">
          <span>{s("技巧项")}</span><span>{s("当前等级")}</span><span>{s("本次等级")}</span>
        </div>
        <div className="teacher-rate-list">
          {ratingTechniques.map((technique) => {
            const rating = latestByTechnique.get(technique.id)
            return <div key={technique.id} className="teacher-rate-row">
              <span className="teacher-rate-name">{s(technique.name)}</span>
              <span className="teacher-rate-current">
                {rating ? <b className={`sd-skill-tier tier-${rating.tier}`}>{s(TIER_META[rating.tier].name)} {rating.tier}</b> : <small>{s("未点亮")}</small>}
                {rating?.note && <small className="teacher-rate-note">「{rating.note}」</small>}
                {rating && <small className="teacher-rate-note">{formatDate(rating.ratedAt)}</small>}
              </span>
              <span className="teacher-rate-buttons" role="group" aria-label={s('为{{name}}评级', { name: s(technique.name) })}>
                {TIER_ORDER.map((tier) => <button key={tier} type="button"
                  className={`tier-btn tier-${tier} ${rating?.tier === tier ? 'selected' : ''}`}
                  disabled={submitting || previewLoading || retryingId !== null}
                  onClick={(event) => void openPreview(technique.id, tier, event.currentTarget)}>{tier}</button>)}
              </span>
            </div>
          })}
        </div>
      </>}

      {preview && preview.studentId === selectedId && <AppDialog label={s("评级奖励预览")} overlayClassName="teacher-rating-preview-overlay" onClose={closePreview}>
        <div className="rating-preview" onClick={(event) => event.stopPropagation()}>
          <b>{s('确认评级：{{name}} → {{tierName}}（{{tier}} 级）', { name: s(ratingTechniqueName(preview.techniqueId)), tierName: s(TIER_META[preview.tier].name), tier: preview.tier })}</b>
          <ul>
            <li>{s('奖励：{{points}} 积分 + {{medal}}', { points: preview.data.points, medal: s(TIER_META[preview.tier].medalName) })}</li>
            <li>{s("此前级别：")}{preview.data.previousTier ? `${s(TIER_META[preview.data.previousTier].name)} ${preview.data.previousTier}` : s("尚未评级")}</li>
            <li>{s(preview.data.hint)}</li>
          </ul>
          <span className="td-actions">
            <button type="button" className="primary" disabled={submitting} onClick={() => void submitRating()}>{submitting ? s("提交中…") : s("确认提交评级")}</button>
            <button type="button" className="quiet" disabled={submitting} onClick={closePreview}>{s("取消")}</button>
          </span>
        </div>
      </AppDialog>}
    </section>

    <aside className="tch-rating-side">
      {visiblePendingAwards.length > 0 && <section className="sd-panel admin-panel tch-pending" aria-labelledby="teacher-pending-awards-title">
        <div className="sd-panel-header" id="teacher-pending-awards-title"><Medal size={17} aria-hidden="true" />{s("待补发奖励")}</div>
        <ul className="tb-list">
          {visiblePendingAwards.map((pending) => <li key={pending.ratingId} className="tb-item">
            <div><b>{s(ratingTechniqueName(pending.techniqueId))} · {s(TIER_META[pending.tier].name)} {pending.tier}</b><small>{s("评级已保存，奖励未入账；补发不要求重新评级。")}</small></div>
            <button type="button" className="quiet" disabled={submitting || retryingId !== null} onClick={() => void retryAward(pending)}>
              {retryingId === pending.ratingId ? s("补发中…") : s("补发奖励")}
            </button>
          </li>)}
        </ul>
      </section>}

      <section className="sd-panel admin-panel tch-rating-note" aria-label={s("评级与奖励说明")}>
        <div className="sd-panel-header"><Medal size={17} aria-hidden="true" />{s("评级说明")}</div>
        <p className="onboarding-hint">{s("学员首次点亮某技巧级别时发放对应积分与奖章；降级或平级复评不重复发放，已发积分不扣回。")}</p>
        <p className="onboarding-hint">{s("若奖励发放失败，评级仍会保存并进入上方「待补发奖励」，点补发即可，重复补发不会重复入账。")}</p>
      </section>
    </aside>

    <section className="sd-panel admin-panel tch-gifts" aria-labelledby="teacher-gifts-title">
      <div className="sd-panel-header" id="teacher-gifts-title"><Gift size={17} aria-hidden="true" />{s("待发放礼品")}</div>
      <p className="onboarding-hint tch-gift-flow">{s("发放流程：待批准 → 已批准 → 线下交付 → 已发放。每一步都会记录操作，重复点击不会重复变更。")}</p>
      {redemptions.length > 0 ? <ul className="tb-list">
        {redemptions.map((redemption) => <li key={redemption.id} className="tb-item">
          <div>
            <b>{teacherRedemptionName(redemption)}</b>
            <small>{redemption.studentUsername ?? redemption.studentId} · {redemption.points}  {s("积分 ·")} {formatDateTime(redemption.createdAt)}</small>
          </div>
          <span className="tch-gift-actions">
            <em className={`tch-chip ${redemption.status === 'approved' ? 'tch-chip-blue' : 'tch-chip-yellow'}`}>{redemption.status === 'approved' ? s("已批准") : s("待批准")}</em>
            <button type="button" className="quiet" disabled={transitioningRedemptionId === redemption.id}
              onClick={() => void transitionRedemption(redemption)}>
              {transitioningRedemptionId === redemption.id ? s("保存中…") : redemption.status === 'approved' ? s("登记已发放") : s("批准兑换")}
            </button>
          </span>
        </li>)}
      </ul> : <p className="onboarding-hint">{s("暂时没有待发放的礼品。")}</p>}
      <small className="onboarding-hint">{s("批准不会再次扣除积分；确认线下交付后再点击「登记已发放」。")}</small>
    </section>
  </div>
}
