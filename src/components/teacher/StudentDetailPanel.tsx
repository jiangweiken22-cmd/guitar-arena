/**
 * P9 学员详情页(GET /teacher/students/:id):今日/本周分钟、当前曲谱、曲谱历史、
 * 练习会话、视频、AI 点评与老师评语并排、技能评级、当前世界、最近彩蛋、任务完成证据。
 * 服务端没给的块诚实显示「暂无」;「完成」只表示学员标记,不证明演奏正确(页面明示)。
 *
 * 视觉:对齐参考图学员详情——顶部学员 hero 卡(头像/姓名/状态/三枚渐变操作钮:
 * 布置任务/视频点评/技能评级)、数据快照 stat chips、分区白卡;桌面端双列排布。
 */

import { useEffect, useState } from 'react'
import { ArrowLeft, BookOpen, CalendarDays, Gift, Guitar, Medal, Play, Target, Trophy } from 'lucide-react'
import { fetchTeacherStudentDetail, type TeacherStudentDetail } from '../../lib/api/teacher'
import { ApiError } from '../../lib/api/client'
import { TIER_META } from '../../domain/skillRating'
import { WORLD_THEMES } from '../../domain/world'
import { displayVideoTitle } from '../../domain/videoTitle'
import { ASSIGNMENT_STATUS_LABEL, assignmentTargetLine, formatDate, formatDateTime, formatMinutes, formatSeconds, techniqueName, useTeacherText } from './shared'
import { StudentShowcasePanels } from './StudentShowcasePanels'

export function StudentDetailPanel({ studentId, onBack, onOpenRating, onOpenAssignments, onOpenVideos }: {
  studentId: string
  onBack: () => void
  onOpenRating: (studentId: string) => void
  onOpenAssignments: (studentId: string) => void
  onOpenVideos: () => void
}) {
  const s = useTeacherText()
  const [detail, setDetail] = useState<TeacherStudentDetail | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [rawError, setRawError] = useState(false)
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError('')
    setRawError(false)
    setDetail(null)
    fetchTeacherStudentDetail(studentId)
      .then((result) => { if (!cancelled) setDetail(result) })
      .catch((err) => {
        if (!cancelled) {
          setRawError(err instanceof ApiError)
          setError(err instanceof ApiError ? err.message : '读取学员详情失败，请稍后再试。')
        }
      })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
  }, [studentId])

  if (loading) return <p className="onboarding-hint" role="status">{s("正在读取学员详情…")}</p>
  if (error || !detail) {
    return <section className="sd-panel admin-panel" role="alert">
      <p className="notice">{error ? (rawError ? error : s(error)) : s('读取学员详情失败。')}</p>
      <button type="button" className="quiet" onClick={onBack}><ArrowLeft size={15} />{s("返回学员列表")}</button>
    </section>
  }

  const { student } = detail
  return <div className="teacher-detail">
    <button type="button" className="back tch-back" onClick={onBack}><ArrowLeft size={18} />{s("返回学员列表")}</button>
    <section className="sd-panel admin-panel tch-detail-hero td-sec-overview" aria-labelledby="td-overview-title">
      <div className="tch-detail-hero-top">
        <span className="tch-detail-avatar" aria-hidden="true">{(student.displayName.trim()[0] ?? '·').toUpperCase()}</span>
        <div className="tch-detail-id">
          <div className="sd-panel-header" id="td-overview-title"><Guitar size={17} aria-hidden="true" />{student.displayName}<small>（@{student.username}）</small></div>
          <p className="tch-detail-sub">{s("正在学习的每一个音符，都是通往更好自己的路～")}</p>
          <em className={`tch-chip ${student.status === 'active' ? 'tch-chip-green' : 'tch-chip-gray'}`}>{student.status === 'active' ? s('在读') : student.status}</em>
        </div>
      </div>
      <div className="td-hero-stats" role="list" aria-label={s("练习概览")}>
        <p role="listitem"><small>{s("当前曲目")}</small><b>{detail.currentScore?.title ?? s('暂无曲目')}</b></p>
        <p role="listitem"><small>{s("累计练习")}</small><b>{formatSeconds(detail.totals.totalSeconds)}</b></p>
        <p role="listitem"><small>{s("最近打卡")}</small><b>{detail.checkins[0]?.date ?? s('暂无打卡')}</b></p>
      </div>
      <div className="td-kv-grid">
        <p><small>{s("今日练习")}</small><b>{formatMinutes(detail.todayMinutes)}</b></p>
        <p><small>{s("本周练习")}</small><b>{formatMinutes(detail.weekMinutes)}</b></p>
        <p><small>{s("练习次数")}</small><b>{s('{{count}} 次', { count: detail.totals.sessionCount })}</b></p>
        <p><small>{s("积分")}</small><b>{detail.points}</b></p>
        <p><small>{s("时区")}</small><b>{detail.timezone}</b></p>
        <p><small>{s("账号状态")}</small><b>{student.status === 'active' ? s('在读') : student.status}</b></p>
      </div>
      {detail.checkins.length > 0
        ? <small className="onboarding-hint">{s('最近打卡：{{dates}}', { dates: detail.checkins.slice(0, 5).map((checkin) => checkin.date).join('、') })}</small>
        : <small className="onboarding-hint">{s("暂无打卡记录。")}</small>}
    </section>

    {/* 桌面端右侧操作栏(原型三枚渐变 CTA);紧桌面/移动端横置一行 */}
    <aside className="sd-panel admin-panel td-rail" aria-label={s("快捷操作")}>
      <button type="button" className="quiet tch-cta tch-cta-orange" onClick={() => onOpenAssignments(student.id)}><Target size={15} aria-hidden="true" />{s("布置任务")}</button>
      <button type="button" className="quiet tch-cta tch-cta-purple" onClick={onOpenVideos}><Play size={15} aria-hidden="true" />{s("视频点评")}</button>
      <button type="button" className="quiet tch-cta tch-cta-green" onClick={() => onOpenRating(student.id)}><Medal size={15} aria-hidden="true" />{s("技能评级")}</button>
    </aside>

    <section className="sd-panel admin-panel td-sec-sessions" aria-labelledby="td-sessions-title">
      <div className="sd-panel-header" id="td-sessions-title"><CalendarDays size={17} aria-hidden="true" />{s("近期练习记录")}<small className="tch-sec-note">{s('最近 {{count}} 条', { count: Math.min(detail.recentSessions.length, 20) })}</small></div>
      {detail.recentSessions.length > 0 ? <ul className="tb-list">
        {detail.recentSessions.map((session) => <li key={session.id} className="tb-item">
          <div><b>{formatSeconds(session.seconds)}</b><small>{formatDateTime(session.startedAt)} · {session.source}{session.scoreId ? s(' · 关联曲谱') : ''}</small></div>
          <em className="tch-chip tch-chip-green">{s("完成")}</em>
        </li>)}
      </ul> : <p className="onboarding-hint">{s("还没有练习记录呢～可以布置任务，鼓励学员开始练习吧！")}</p>}
    </section>

    <section className="sd-panel admin-panel td-sec-assignments" aria-labelledby="td-assignments-title">
      <div className="sd-panel-header" id="td-assignments-title"><Target size={17} aria-hidden="true" />{s("任务完成情况")}</div>
      {detail.assignments.length > 0 ? <>
        <ul className="tb-list">
          {detail.assignments.map((assignment) => <li key={assignment.id} className={`tb-item ${assignment.status === 'completed' ? 'mine' : ''}`}>
            <div>
              <b>{assignment.text}</b>
              <small>
                {s(ASSIGNMENT_STATUS_LABEL[assignment.status])}
                {assignmentTargetLine(assignment) ? ` · ${assignmentTargetLine(assignment)}` : ''}
                {s(' · 布置于 {{date}}', { date: formatDate(assignment.assignedAt) })}
                {assignment.completedAt ? s(' · {{date}} 完成', { date: formatDate(assignment.completedAt) }) : ''}
              </small>
              <small>{s('完成证据：布置后关联练习 {{count}} 次（完成仅表示学员标记，不证明演奏正确）', { count: assignment.evidenceSessionCount })}</small>
            </div>
          </li>)}
        </ul>
      </> : <p className="onboarding-hint">{s("暂无任务记录，去布置第一个任务吧！")}</p>}
    </section>

    <section className="sd-panel admin-panel td-sec-videos" aria-labelledby="td-videos-title">
      <div className="sd-panel-header" id="td-videos-title"><Play size={17} aria-hidden="true" />{s("视频记录")}</div>
      {detail.videos.length > 0 ? <ul className="tb-list">
        {detail.videos.map((video) => <li key={video.id} className="tb-item td-video-item">
          <div>
            <b>{displayVideoTitle(video.title) || s('练习视频')}</b>
            <small>{formatDateTime(video.createdAt)} · {video.status}</small>
            <p className="td-comment"><small>{s("AI 点评")}</small>{video.aiComment ?? s('暂无 AI 点评')}</p>
            <p className="td-comment"><small>{s("老师评语")}</small>{video.teacherComment ?? s('暂无老师评语')}</p>
          </div>
        </li>)}
      </ul> : <p className="onboarding-hint">{s("暂无视频记录，学员上传的练习视频将显示在这里。")}</p>}
    </section>

    <section className="sd-panel admin-panel td-sec-ratings" aria-labelledby="td-ratings-title">
      <div className="sd-panel-header" id="td-ratings-title"><Medal size={17} aria-hidden="true" />{s("技能发展")}</div>
      {detail.ratings.length > 0 ? <ul className="tb-list">
        {detail.ratings.map((rating) => <li key={`${rating.techniqueId}:${rating.ratedAt}`} className="tb-item">
          <b className={`sd-skill-tier tier-${rating.tier}`}>{s(TIER_META[rating.tier].name)} {rating.tier}</b>
          <div><b>{s(techniqueName(rating.techniqueId))}</b>{rating.note && <p>「{rating.note}」</p>}<small>{formatDateTime(rating.ratedAt)}</small></div>
        </li>)}
      </ul> : <p className="onboarding-hint">{s("暂无技能记录，完成评级后可在这里查看成长轨迹。")}</p>}
    </section>

    <section className="sd-panel admin-panel td-sec-score" aria-labelledby="td-score-title">
      <div className="sd-panel-header" id="td-score-title"><BookOpen size={17} aria-hidden="true" />{s("当前曲谱与历史")}</div>
      {detail.currentScore
        ? <p className="td-current-score"><b>{detail.currentScore.title}</b><small>{s("（当前曲目）")}</small></p>
        : <p className="onboarding-hint">{s("暂无当前曲谱。")}</p>}
      {detail.scoreHistory.length > 0 ? <ul className="tb-list">
        {detail.scoreHistory.map((score) => <li key={score.id} className={`tb-item ${score.isCurrent ? 'mine' : ''}`}>
          <div><b>{score.title}</b><small>v{score.version} · {formatDate(score.createdAt)}{score.isCurrent ? s(' · 当前') : ''}</small></div>
        </li>)}
      </ul> : <p className="onboarding-hint">{s("暂无曲谱历史。")}</p>}
    </section>

    <section className="sd-panel admin-panel td-sec-world" aria-labelledby="td-world-title">
      <div className="sd-panel-header" id="td-world-title"><Trophy size={17} aria-hidden="true" />{s("当前世界与最近彩蛋")}</div>
      {detail.currentWorld
        ? (() => {
          const { worldId, generationVersion, worldName } = detail.currentWorld
          /* 世界 id 是实例 UUID,直接展示不可读:优先档案主题名,其次内置主题表,最后「自定义世界」;
             素材版本同为 UUID,只展示前 8 位短码供对照。 */
          const themeName = worldName ?? WORLD_THEMES.find((t) => t.id === worldId)?.name ?? null
          const shortVersion = String(generationVersion).replace(/^v/i, '').slice(0, 8)
          return <p className="td-kv-line"><b>{themeName ?? s('自定义世界')}</b><small>{s(' · 素材版本 {{version}}', { version: shortVersion })}</small></p>
        })()
        : <p className="onboarding-hint">{s("暂无世界档案。")}</p>}
      {detail.recentChests.length > 0 ? <ul className="tb-list">
        {detail.recentChests.map((chest) => <li key={chest.date} className="tb-item">
          <div>
            <b><Gift size={14} aria-hidden="true" /> {chest.date}</b>
            <small>{chest.status === 'opened' ? s('已开启 · {{reward}}', { reward: chest.reward?.name ?? s('奖励') }) : s('待开启')}</small>
          </div>
        </li>)}
      </ul> : <p className="onboarding-hint">{s("最近 7 天暂无彩蛋。")}</p>}
    </section>

    {/* P8:角色卡 / 每日知识卡 / 卡牌收藏(全部只读;key 按学员重置内部状态) */}
    <StudentShowcasePanels key={studentId} studentId={studentId} />
  </div>
}
