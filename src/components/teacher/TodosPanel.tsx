/**
 * P9 老师首页 = 待办(契约 GET /teacher/todos)。
 * 高保真重排(对齐「教师待办」桌面/手机原型 + 计划书「待办统一列表」):
 * - 顶部五项粉彩统计卡(待点评视频/到期任务/未练习学员/待确认技能/待发礼品);
 * - 五个分桶合并为一张统一待办列表,优先级排序:逾期/待点评 = 高,
 *   48 小时内到期/待确认 = 中,其他 = 低;同优先级按真实记录时间倒序,缺失时间排在后面;
 * - 桌面端右侧栏:近期动态(GET /teacher/activity,加载/失败/空态都诚实展示)+ 快捷发布任务
 *   + 礼品发放说明;移动端:统计卡横向滚动 + 列表 + 动态 + 快捷发布;
 * - 「待发放礼品」可进入评级区批准兑换并登记线下发放,状态由服务端幂等保存。
 * 技能待评按学员合并,多项默认折叠;只渲染端点返回的摘要和证据时间。
 */

import { useState, type ReactNode } from 'react'
import { Activity, CalendarCheck, CheckCircle2, ChevronRight, Clock3, Gift, Medal, MessageSquareText, Play, Send, Sparkles, Target, Timer } from 'lucide-react'
import type { TeacherActivityItem, TeacherActivityType, TeacherTodos } from '../../lib/api/teacher'
import type { TechniqueId } from '../../domain/skills'
import { teacherRedemptionName } from '../../domain/gifts'
import { displayVideoTitle } from '../../domain/videoTitle'
import { assignmentTargetLine, formatDate, formatDateTime, techniqueName, useTeacherText, teacherText } from './shared'

/** 优先级:高 = 逾期/待点评;中 = 48h 内到期/待确认;低 = 其他。 */
type Priority = 'high' | 'mid' | 'low'

const PRIORITY_META: Record<Priority, { label: string; order: number }> = {
  high: { label: '高', order: 0 },
  mid: { label: '中', order: 1 },
  low: { label: '低', order: 2 },
}

type TodoItem = {
  key: string
  bucket: 'videos' | 'assignments' | 'students' | 'skills' | 'gifts'
  priority: Priority
  tone: string
  icon: ReactNode
  student: string
  title: string
  sub: string
  time: string
  sortAt?: string
  skills?: TeacherTodos['techniquesToConfirm']
  actionLabel: string
  onAction: () => void
}

/** 学员名/标题首字圆形头像(装饰,读屏忽略)。 */
function InitialBubble({ text, tone }: { text: string; tone: string }) {
  return <span className={`tch-initial tch-initial-${tone}`} aria-hidden="true">{(text.trim()[0] ?? '·').toUpperCase()}</span>
}

/* ── 近期动态(原型右栏):类型 → 图标/色调/动作;时间为服务端真实时间戳的相对口径 ── */

const ACTIVITY_META: Record<TeacherActivityType, { tone: string; icon: ReactNode; actionLabel: string }> = {
  'assignment.created': { tone: 'yellow', icon: <Send size={15} aria-hidden="true" />, actionLabel: '查看任务' },
  'assignment.completed': { tone: 'green', icon: <CheckCircle2 size={15} aria-hidden="true" />, actionLabel: '查看任务' },
  'rating.confirmed': { tone: 'purple', icon: <Medal size={15} aria-hidden="true" />, actionLabel: '查看评级' },
  'video.submitted': { tone: 'orange', icon: <Play size={15} aria-hidden="true" />, actionLabel: '去视频区' },
  'video.ai-reviewed': { tone: 'blue', icon: <Sparkles size={15} aria-hidden="true" />, actionLabel: '去视频区' },
  'video.teacher-commented': { tone: 'blue', icon: <MessageSquareText size={15} aria-hidden="true" />, actionLabel: '去视频区' },
  checkin: { tone: 'green', icon: <CalendarCheck size={15} aria-hidden="true" />, actionLabel: '查看学员' },
  'practice.session': { tone: 'purple', icon: <Timer size={15} aria-hidden="true" />, actionLabel: '查看学员' },
}

/** 相对时间(对齐原型「2小时前/昨天 20:12」):>7 天落回日期。 */
export function formatActivityTime(iso: string): string {
  const at = Date.parse(iso)
  if (Number.isNaN(at)) return '—'
  const diffMs = Date.now() - at
  if (diffMs < 60_000) return teacherText('刚刚')
  if (diffMs < 3_600_000) return teacherText('{{count}} 分钟前', { count: Math.floor(diffMs / 60_000) })
  if (diffMs < 86_400_000) return teacherText('{{count}} 小时前', { count: Math.floor(diffMs / 3_600_000) })
  if (diffMs < 7 * 86_400_000) return teacherText('{{count}} 天前', { count: Math.floor(diffMs / 86_400_000) })
  return formatDate(iso)
}

export function TodosPanel({ todos, activity, activityError, onOpenVideos, onOpenAssignments, onOpenAssignmentIntent, onOpenStudent, onOpenRating, onOpenTasks, onOpenStudents, onOpenRatingArea }: {
  todos: TeacherTodos
  /** null = 仍在加载;加载失败时 activityError 带原因,activity 为空数组。 */
  activity: TeacherActivityItem[] | null
  activityError: string
  onOpenVideos: () => void
  onOpenAssignments: (studentId: string) => void
  onOpenAssignmentIntent?: (studentId: string, mode: 'create' | 'manage') => void
  onOpenStudent: (studentId: string) => void
  onOpenRating: (studentId: string, techniqueId?: TechniqueId) => void
  onOpenTasks: () => void
  onOpenStudents: () => void
  onOpenRatingArea: () => void
}) {
  const s = useTeacherText()
  const [priorityFilter, setPriorityFilter] = useState<Priority | 'all'>('all')
  const [bucketFilter, setBucketFilter] = useState<TodoItem['bucket'] | 'all'>('all')
  const openAssignment = (studentId: string) => {
    if (onOpenAssignmentIntent) onOpenAssignmentIntent(studentId, 'manage')
    else onOpenAssignments(studentId)
  }

  /* 统计卡筛选当前待办列表，处理区仍由列表行的明确动作打开。 */
  const stats: Array<{ tone: string; icon: ReactNode; count: number; label: string; sub: string; bucket: TodoItem['bucket'] }> = [
    { tone: 'orange', icon: <Play size={18} aria-hidden="true" />, count: todos.counts.pendingVideos, label: '待点评视频', sub: '需要您的点评与鼓励', bucket: 'videos' },
    { tone: 'yellow', icon: <Target size={18} aria-hidden="true" />, count: todos.counts.dueSoonAssignments, label: '到期任务', sub: '即将到期，请及时处理', bucket: 'assignments' },
    { tone: 'purple', icon: <Clock3 size={18} aria-hidden="true" />, count: todos.counts.idleStudents, label: '未练习学员', sub: '已超过设定天数', bucket: 'students' },
    { tone: 'green', icon: <Medal size={18} aria-hidden="true" />, count: todos.counts.techniquesToConfirm, label: '待确认技能', sub: '练习记录与技能证据分开判断', bucket: 'skills' },
    { tone: 'blue', icon: <Gift size={18} aria-hidden="true" />, count: todos.counts.pendingRedemptions, label: '待发礼品', sub: '完成目标可发放奖励', bucket: 'gifts' },
  ]

  const skillGroups = new Map<string, TeacherTodos['techniquesToConfirm']>()
  for (const skill of todos.techniquesToConfirm) {
    const group = skillGroups.get(skill.studentId) ?? []
    group.push(skill)
    skillGroups.set(skill.studentId, group)
  }
  for (const group of skillGroups.values()) {
    group.sort((a, b) => (Date.parse(b.latestEvidenceAt ?? '') || 0) - (Date.parse(a.latestEvidenceAt ?? '') || 0))
  }
  const skillContext = (item: TeacherTodos['techniquesToConfirm'][number]) => item.evidenceState === 'skill-confirmation'
    ? s('{{name}} · 有明确技能证据，还没有评级', { name: s(techniqueName(item.techniqueId)) })
    : s('{{name}} · 练习记录仅供人工判断，不证明掌握', { name: s(techniqueName(item.techniqueId)) })

  /* ── 五桶 → 统一列表 ── */
  const items: TodoItem[] = [
    ...todos.pendingVideos.map((video): TodoItem => {
      /* 上传默认把原始文件名当标题;UUID/相机名(如 f_….mp4、IMG_6012.mov)不可读,
         统一走 displayVideoTitle 口径:机器名回退「练习视频」,与其他三处列表一致。 */
      const cleanTitle = displayVideoTitle(video.title)
      return {
        key: `video-${video.id}`,
        bucket: 'videos',
        priority: 'high',
        tone: 'orange',
        icon: <Play size={15} aria-hidden="true" />,
        student: video.studentUsername ?? video.studentId,
        title: '待点评视频',
        sub: cleanTitle ? s('《{{title}}》练习视频', { title: cleanTitle }) : s('练习视频'),
        time: formatDateTime(video.createdAt),
        sortAt: video.createdAt,
        actionLabel: '去点评',
        onAction: onOpenVideos,
      }
    }),
    ...todos.dueSoonAssignments.map((assignment): TodoItem => ({
      key: `assignment-${assignment.id}`,
      bucket: 'assignments',
      priority: assignment.status === 'expired' ? 'high' : 'mid',
      tone: 'yellow',
      icon: <Target size={15} aria-hidden="true" />,
      student: assignment.studentUsername ?? assignment.studentId,
      title: assignment.status === 'expired' ? s('任务已逾期') : s('任务即将到期'),
      sub: assignment.text + (assignmentTargetLine(assignment) ? ` · ${assignmentTargetLine(assignment)}` : ''),
      time: assignment.dueDate ?? formatDate(assignment.assignedAt),
      sortAt: assignment.assignedAt,
      actionLabel: '去查看',
      onAction: () => openAssignment(assignment.studentId),
    })),
    ...Array.from(skillGroups.values()).map((group): TodoItem => {
      const item = group[0]
      return {
        key: `skills-${item.studentId}`,
        bucket: 'skills',
        priority: 'mid',
        tone: 'green',
        icon: <Medal size={15} aria-hidden="true" />,
        student: item.username,
        title: group.length > 1 ? '技能待评' : item.evidenceState === 'skill-confirmation' ? '技能证据待确认' : '练习记录待人工判断',
        sub: group.length > 1 ? s('{{count}} 项待评，展开查看各项证据', { count: group.length }) : skillContext(item),
        time: item.latestEvidenceAt ? formatDateTime(item.latestEvidenceAt) : '—',
        sortAt: item.latestEvidenceAt,
        skills: group.length > 1 ? group : undefined,
        actionLabel: group.length > 1 ? '查看评级' : '去确认',
        onAction: () => onOpenRating(item.studentId, group.length > 1 ? undefined : item.techniqueId),
      }
    }),
    ...todos.idleStudents.map((student): TodoItem => ({
      key: `idle-${student.studentId}`,
      bucket: 'students',
      priority: 'low',
      tone: 'purple',
      icon: <Clock3 size={15} aria-hidden="true" />,
      student: student.displayName,
      title: '今日还未练习',
      sub: s('@{{username}} · {{date}} 还没有练习', { username: student.username, date: student.date }),
      time: student.date,
      actionLabel: '去提醒',
      onAction: () => onOpenStudent(student.studentId),
    })),
    ...todos.pendingRedemptions.map((redemption): TodoItem => ({
      key: `gift-${redemption.id}`,
      bucket: 'gifts',
      priority: 'low',
      tone: 'blue',
      icon: <Gift size={15} aria-hidden="true" />,
      student: redemption.studentUsername ?? redemption.studentId,
      title: '待发放礼品',
      sub: s('{{name}} · {{points}} 积分', { name: teacherRedemptionName(redemption), points: redemption.points }),
      time: formatDate(redemption.createdAt),
      sortAt: redemption.createdAt,
      actionLabel: '去查看',
      onAction: () => onOpenRating(redemption.studentId),
    })),
  ].sort((a, b) => PRIORITY_META[a.priority].order - PRIORITY_META[b.priority].order
    || (Date.parse(b.sortAt ?? '') || 0) - (Date.parse(a.sortAt ?? '') || 0))

  /* 优先级筛选(纯前端过滤,不触发新请求);计数随桶固定,不随筛选变化 */
  const priorityCounts: Record<Priority, number> = {
    high: items.filter((item) => item.priority === 'high').length,
    mid: items.filter((item) => item.priority === 'mid').length,
    low: items.filter((item) => item.priority === 'low').length,
  }
  const filterTabs: Array<{ key: Priority | 'all'; label: string; count: number }> = [
    { key: 'all', label: '全部', count: items.length },
    { key: 'high', label: '高优先级', count: priorityCounts.high },
    { key: 'mid', label: '中优先级', count: priorityCounts.mid },
    { key: 'low', label: '低优先级', count: priorityCounts.low },
  ]
  const visibleItems = items.filter((item) => (bucketFilter === 'all' || item.bucket === bucketFilter)
    && (priorityFilter === 'all' || item.priority === priorityFilter))

  /* 动态点击:按类型跳对应处理区(assignment→任务、rating→评级、video→视频、其他→学员详情) */
  const openActivity = (item: TeacherActivityItem) => {
    if (item.type.startsWith('video.')) onOpenVideos()
    else if (item.type.startsWith('assignment.')) openAssignment(item.studentId)
    else if (item.type === 'rating.confirmed') onOpenRating(item.studentId, item.techniqueId as TechniqueId | undefined)
    else onOpenStudent(item.studentId)
  }

  return <div className="tch-todos">
    <div className="tch-todo-stats" role="list" aria-label={s("待办统计")}>
      {stats.map((stat) => <span key={stat.tone} role="listitem" className="tch-todo-stat-slot">
        <button type="button" className={`tch-todo-stat tch-stat-${stat.tone}${bucketFilter === stat.bucket ? ' active' : ''}`} onClick={() => { setBucketFilter((current) => current === stat.bucket ? 'all' : stat.bucket); setPriorityFilter('all') }}
          aria-label={s('{{label}} {{count}} 项，点击进入处理', { label: s(stat.label), count: stat.count })}>
          <span className="tch-stat-icon" data-count={stat.count} aria-hidden="true">{stat.icon}</span>
          <span className="tch-stat-body"><b>{stat.count}</b><small>{s(stat.label)}<ChevronRight size={11} aria-hidden="true" /></small><em className="tch-stat-sub">{s(stat.sub)}</em></span>
        </button>
      </span>)}
    </div>

    <button type="button" className="tch-quickpost" onClick={onOpenTasks}>
      <span className="tch-quickpost-icon" aria-hidden="true"><Send size={20} /></span>
      <span className="tch-quickpost-copy"><b>{s("快捷布置任务")}</b><small>{s("一键为学员布置练习任务，让音乐陪伴不断档")}</small></span>
      <span className="tch-quickpost-go">{s("去布置")}</span>
    </button>

    <div className="tch-todo-board">
      <section className="sd-panel tch-todo-list-panel" aria-labelledby="todo-list-title">
        <div className="tch-todo-panel-top">
          <h2 className="sd-panel-header" id="todo-list-title"><Clock3 size={17} aria-hidden="true" />{s("待办列表")}</h2>
          <div className="tch-todo-tabs" role="group" aria-label={s("按优先级筛选待办")}>
            {filterTabs.map((tab) => <button key={tab.key} type="button"
              className={priorityFilter === tab.key ? 'active' : ''}
              aria-pressed={priorityFilter === tab.key}
              onClick={() => setPriorityFilter(tab.key)}>{s(tab.label)}<b>{tab.count}</b></button>)}
          </div>
        </div>
        {visibleItems.length > 0 ? <>
          <div className="tch-todo-head" aria-hidden="true">
            <span>{s("优先级")}</span><span>{s("学员")}</span><span>{s("事项")}</span><span>{s("时间")}</span><span>{s("操作")}</span>
          </div>
          <ul className="tch-todo-list" aria-label={s("待办列表")}>
            {visibleItems.map((item) => <li key={item.key} className="tch-todo-item">
              <span className={`tch-pri tch-pri-${item.priority}`}>{s(PRIORITY_META[item.priority].label)}</span>
              <span className="tch-todo-student">
                <InitialBubble text={item.student} tone={item.tone} />
                <b>{item.student}</b>
              </span>
              <div className="tch-todo-matter">
                <span className={`tch-todo-kind tch-kind-${item.tone}`}>{item.icon}{s(item.title)}</span>
                <small>{item.sub}</small>
                {item.skills && <details className="tch-todo-skill-details">
                  <summary>{s('展开 {{count}} 项技能待评', { count: item.skills.length })}</summary>
                  <ul>{item.skills.map((skill) => <li key={skill.techniqueId}>
                    <small>{skillContext(skill)}</small>
                    <button type="button" className="quiet tch-action tch-action-green"
                      aria-label={s('确认{{name}}', { name: s(techniqueName(skill.techniqueId)) })}
                      onClick={() => onOpenRating(skill.studentId, skill.techniqueId)}>{s('去确认')}</button>
                  </li>)}</ul>
                </details>}
              </div>
              <span className="tch-todo-time">{item.time}</span>
              <span className="tch-todo-action">
                <button type="button" className={`quiet tch-action tch-action-${item.tone}`} onClick={item.onAction}>{s(item.actionLabel)}</button>
              </span>
            </li>)}
          </ul>
        </> : bucketFilter === 'all' && priorityFilter === 'all' && items.length === 0
          ? <div className="tch-todos-empty" role="status" aria-label={s("待办空状态")}>
            <img src="./assets/generated/teacher-empty-tasks-20260920-v1.png" alt="" aria-hidden="true" />
            <div className="tch-todos-empty-copy">
              <b>{s("待办都处理完啦")}</b>
              <p>{s("现在没有需要处理的视频、任务、技能或礼品，可以提前为学员布置下一次练习。")}</p>
              <button type="button" className="tch-submit" onClick={onOpenTasks}><Send size={16} aria-hidden="true" />{s("布置新任务")}</button>
            </div>
          </div>
          : <p className="onboarding-hint">{s('当前筛选没有待办。')}</p>}
      </section>

      <aside className="tch-todo-side">
        <section className="sd-panel tch-side-activity" aria-labelledby="todo-activity-title">
          <h2 className="sd-panel-header" id="todo-activity-title"><Activity size={17} aria-hidden="true" />{s("近期动态")}</h2>
          {activity === null && <p className="onboarding-hint" role="status">{s("正在读取近期动态…")}</p>}
          {activity !== null && activityError && <p className="onboarding-hint" role="alert">{activityError}</p>}
          {activity !== null && !activityError && activity.length === 0
            && <p className="onboarding-hint">{s("最近还没有学员动态。有练习、打卡、任务或点评时，会按时间倒序列在这里。")}</p>}
          {activity !== null && activity.length > 0 && <ul className="tch-activity-list" aria-label={s("近期动态")}>
            {activity.map((item) => {
              const meta = ACTIVITY_META[item.type] ?? ACTIVITY_META['practice.session']
              return <li key={item.id}>
                <button type="button" className="tch-activity-item" onClick={() => openActivity(item)}
                  aria-label={s('{{name}} {{subject}}，{{action}}', { name: item.actor.name, subject: item.subject, action: s(meta.actionLabel) })}>
                  <span className={`tch-activity-icon tch-kind-${meta.tone}`} aria-hidden="true">{meta.icon}</span>
                  <span className="tch-activity-body">
                    <b>{item.actor.name}</b> {item.subject}
                    <small>{formatActivityTime(item.at)}</small>
                  </span>
                  <ChevronRight size={14} aria-hidden="true" className="tch-activity-go" />
                </button>
              </li>
            })}
          </ul>}
        </section>
        <section className="sd-panel tch-side-post" aria-labelledby="todo-quickpost-title">
          <h2 className="sd-panel-header" id="todo-quickpost-title"><Send size={17} aria-hidden="true" />{s("快捷发布任务")}</h2>
          <p className="onboarding-hint">{s("为学员定制个性化练习内容，布置后可在「任务」区跟踪进度。")}</p>
          <button type="button" className="tch-submit" onClick={onOpenTasks}><Send size={16} aria-hidden="true" />{s("发布任务")}</button>
        </section>
        <section className="sd-panel tch-side-note" aria-labelledby="todo-gift-note-title">
          <h2 className="sd-panel-header" id="todo-gift-note-title"><Gift size={17} aria-hidden="true" />{s("礼品发放说明")}</h2>
          <p className="onboarding-hint">{todos.counts.pendingRedemptions > 0 ? s('有 {{count}} 份礼品待发放。', { count: todos.counts.pendingRedemptions }) : s("暂无待发放的礼品。")}</p>
          <p className="onboarding-hint">{s("进入「评级」即可批准兑换；线下交付后再登记为已发放。")}</p>
        </section>
      </aside>
    </div>
  </div>
}
