/**
 * 老师后台共享小工具(格式化/标签/技能名解析)。
 */

import i18n from '../../i18n'
import { useTranslation } from 'react-i18next'
import { TECHNIQUE_BY_ID, type TechniqueId } from '../../domain/skills'
import type { AssignmentStatus } from '../../lib/api/teacher'

export type TeacherNoticeCopy = { key: string; values?: Record<string, unknown>; fixed?: string[]; raw?: boolean }
export type TeacherNoticeHandler = (text: string, copy?: TeacherNoticeCopy) => void

// Exact built-in copy only. Names, comments, titles and unknown API text stay verbatim.
export function teacherText(text: string, values?: Record<string, unknown>): string {
  const options = { keySeparator: false as const, nsSeparator: false as const, ...values }
  const ns = i18n.exists(text, { ...options, ns: 'teacherPanel', lng: 'en', fallbackLng: false }) ? 'teacherPanel' : 'skills'
  return String(i18n.t(text, { ...options, ns, defaultValue: text }))
}
export function useTeacherText() {
  useTranslation('teacherPanel')
  return teacherText
}
export function teacherNotice(key: string, values?: Record<string, unknown>, fixed?: string[]): [string, TeacherNoticeCopy] {
  const text = String(i18n.getFixedT('zh', 'teacherPanel')(key, { keySeparator: false, nsSeparator: false, defaultValue: key, ...values }))
  return [text, { key, values, fixed }]
}

export const ASSIGNMENT_STATUS_LABEL: Record<AssignmentStatus, string> = {
  pending: '待完成',
  completed: '已完成',
  expired: '已过期',
  withdrawn: '已撤回',
}

/** 时长统一口径:不足 1 小时「X 分钟」;满 1 小时「X 小时 Y 分钟」。 */
export function formatMinutes(minutes: number): string {
  if (minutes < 60) return teacherText('{{count}} 分钟', { count: minutes })
  return teacherText('{{hours}} 小时 {{minutes}} 分钟', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
}

export function formatSeconds(seconds: number): string {
  if (seconds < 60) return teacherText('{{count}} 秒', { count: seconds })
  return formatMinutes(Math.round(seconds / 60))
}

export function formatDate(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 10) : '—'
}

export function formatDateTime(iso: string | null | undefined): string {
  return iso ? iso.slice(0, 16).replace('T', ' ') : '—'
}

export function techniqueName(id: string): string {
  return TECHNIQUE_BY_ID[id as TechniqueId]?.name ?? id
}

/** 任务目标简述(目标分钟/次数/期限);都没有时返回 null,调用方不渲染。 */
export function assignmentTargetLine(assignment: { targetMinutes: number | null; targetRepetitions: number | null; dueDate: string | null }): string | null {
  const parts: string[] = []
  if (assignment.targetMinutes !== null) parts.push(teacherText('目标 {{count}} 分钟', { count: assignment.targetMinutes }))
  if (assignment.targetRepetitions !== null) parts.push(teacherText('目标 {{count}} 遍', { count: assignment.targetRepetitions }))
  if (assignment.dueDate) parts.push(teacherText('期限 {{date}}', { date: assignment.dueDate }))
  return parts.length > 0 ? parts.join(' · ') : null
}

export function renderTeacherNotice(text: string, copy?: TeacherNoticeCopy): string {
  if (copy?.raw) return text
  if (!copy) return teacherText(text)
  const values = { ...copy.values }
  for (const key of copy.fixed ?? []) if (typeof values[key] === 'string') values[key] = teacherText(values[key])
  return teacherText(copy.key, values)
}
