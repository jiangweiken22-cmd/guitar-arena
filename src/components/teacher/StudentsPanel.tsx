/**
 * P9 老师后台「学员」区:被授权学员列表(GET /teacher/students,轻量摘要)+ 搜索过滤,
 * 点「详情」进学员详情页(才拉取 GET /teacher/students/:id 的完整数据)。
 * 底部保留学员留言(本机存储,服务端暂无留言端点,诚实标注来源)。
 *
 * 视觉:对齐参考图——统计卡(学员总数/当前激活)、圆角搜索框、
 * 桌面表格(头像/状态 chip/三色操作按钮),移动端转卡片;操作按钮对齐参考图三键。
 */

import { useEffect, useState } from 'react'
import { Medal, Search, Sparkles, Target, UserRound } from 'lucide-react'
import type { TeacherStudentSummary } from '../../lib/api/teacher'
import { getRecordAny } from '../../lib/db'
import { formatSeconds, useTeacherText } from './shared'

type TeacherMessage = { text: string; at: string }

export function StudentsPanel({ students, loading, onOpenDetail, onOpenRating, onOpenAssignments, search: controlledSearch, onSearchChange }: {
  students: TeacherStudentSummary[]
  loading: boolean
  search?: string
  onSearchChange?: (search: string) => void
  onOpenDetail: (studentId: string) => void
  onOpenRating: (studentId: string) => void
  onOpenAssignments?: (studentId: string) => void
}) {
  const s = useTeacherText()
  const [localSearch, setLocalSearch] = useState('')
  const search = controlledSearch ?? localSearch
  const setSearch = onSearchChange ?? setLocalSearch
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'inactive'>('all')
  const normalized = search.trim().toLocaleLowerCase()
  const filtered = students.filter((student) => {
    if (statusFilter !== 'all' && (statusFilter === 'active') !== (student.status === 'active')) return false
    return !normalized
      || [student.username, student.displayName, student.currentScoreTitle ?? '']
        .some((value) => value.toLocaleLowerCase().includes(normalized))
  })

  return <>
    <section className="sd-panel admin-panel tch-students" aria-labelledby="teacher-students-title">
      <div className="sd-panel-header" id="teacher-students-title"><UserRound size={17} aria-hidden="true" />{s("学员列表")}<small className="tch-students-total">{s('共 {{count}} 位学员', { count: students.length })}</small></div>
      {loading || students.length > 0 ? <>
        <div className="tch-student-controls">
          <div className="teacher-learner-controls tch-search">
            <Search size={16} aria-hidden="true" />
            <input type="search" aria-label={s("搜索学员")} placeholder={s("搜索学员昵称、账号或曲目…")} value={search} onChange={(event) => setSearch(event.target.value)} />
          </div>
          <select className="tch-status-filter" aria-label={s("按状态筛选")} value={statusFilter} onChange={(event) => setStatusFilter(event.target.value as 'all' | 'active' | 'inactive')}>
            <option value="all">{s("全部状态")}</option>
            <option value="active">{s("已激活")}</option>
            <option value="inactive">{s("未激活")}</option>
          </select>
        </div>
        <div className="admin-table-wrap"><table className="admin-table" aria-label={s("学员列表")}>
        <thead><tr><th>{s("学员")}</th><th>{s("账号")}</th><th>{s("当前曲目")}</th><th>{s("总时长")}</th><th>{s("最近打卡")}</th><th>{s("操作")}</th></tr></thead>
        <tbody>
          {filtered.map((student) => <tr key={student.id}>
            <td data-label={s("学员")}>
              <span className="tch-student-id">
                <span className="tch-initial tch-initial-orange" aria-hidden="true">{(student.displayName.trim()[0] ?? '·').toUpperCase()}</span>
                <span className="tch-student-name"><b>{student.displayName}</b><small>{student.username}</small></span>
                {student.status === 'active' && <em className="tch-chip tch-chip-green">{s("已激活")}</em>}
              </span>
            </td>
            {/* 桌面原型有独立账号列;移动端卡片里账号已在学员格姓名下,此格 CSS 隐藏 */}
            <td data-label={s("账号")}>{student.username}</td>
            <td data-label={s("当前曲目")}>{student.currentScoreTitle ?? s('（还没有曲目）')}</td>
            <td data-label={s("总时长")}>{formatSeconds(student.totalSeconds)}</td>
            <td data-label={s("最近打卡")}>{student.lastCheckinDate ?? '—'}</td>
            <td className="admin-actions" data-label={s("操作")}>
              <button type="button" className="quiet tch-action tch-action-blue" onClick={() => onOpenDetail(student.id)}>{s("查看详情")}</button>
              {onOpenAssignments && <button type="button" className="quiet tch-action tch-action-orange" onClick={() => onOpenAssignments(student.id)}><Target size={14} aria-hidden="true" />{s("布置任务")}</button>}
              <button type="button" className="quiet tch-action tch-action-purple" onClick={() => onOpenRating(student.id)}><Medal size={14} aria-hidden="true" />{s("技能评级")}</button>
            </td>
          </tr>)}
        </tbody>
        </table></div>
      </> : <div className="tch-students-empty">
        <img src="./assets/generated/teacher-empty-students-20260920-v2.png" alt="" aria-hidden="true" />
        <div className="tch-students-empty-copy">
          <b>{s("等待第一位学员加入")}</b>
          <p>{s("绑定学员后，就能在这里查看练习进度、布置任务和记录评价。")}</p>
        </div>
      </div>}
      {loading && <p className="onboarding-hint" role="status">{s("正在读取学员数据…")}</p>}
      {!loading && students.length > 0 && filtered.length === 0 && <p className="onboarding-hint">{s("没有符合条件的学员。")}</p>}
    </section>
    <StudentMessagesPanel students={students} />
  </>
}

/** 学员留言(本机存储;P9 服务端契约暂无留言端点,保留原有本机通道并标注)。 */
function StudentMessagesPanel({ students }: { students: TeacherStudentSummary[] }) {
  const s = useTeacherText()
  const [messages, setMessages] = useState<Record<string, TeacherMessage[]>>({})
  useEffect(() => {
    let cancelled = false
    void (async () => {
      const next: Record<string, TeacherMessage[]> = {}
      for (const student of students) {
        try {
          next[student.username] = (await getRecordAny<{ id: string; items: TeacherMessage[] }>('settings', `u:${student.username}:teacher-messages`))?.items ?? []
        } catch {
          next[student.username] = []
        }
      }
      if (!cancelled) setMessages(next)
    })()
    return () => { cancelled = true }
  }, [students])
  const entries = students
    .map((student) => ({ student, items: messages[student.username] ?? [] }))
    .filter((entry) => entry.items.length > 0)
  return <section className="sd-panel admin-panel tch-messages" aria-labelledby="teacher-msgs-title">
    <div className="sd-panel-header" id="teacher-msgs-title"><Sparkles size={17} aria-hidden="true" />{s("学员留言")}</div>
    {entries.length > 0 ? entries.map(({ student, items }) => <div key={student.id} className="teacher-gift-group">
      <b>{student.displayName}</b>
      {[...items].reverse().slice(0, 5).map((message) => <span key={message.at} className="teacher-gift-row">
        <span>「{message.text}」</span><small>{message.at.slice(0, 16).replace('T', ' ')}</small>
      </span>)}
    </div>) : <p className="onboarding-hint">{s("暂时没有学员留言。")}</p>}
    <small className="onboarding-hint">{s("留言保存在这台设备上（服务端留言通道未开通）；回复方式：在「视频」区写评语，或在「评级」区写备注。")}</small>
  </section>
}
