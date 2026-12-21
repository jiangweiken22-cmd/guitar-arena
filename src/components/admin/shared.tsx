/**
 * P10 管理后台共享小组件与格式化助手。
 * 弹窗复用全局 sd-confirm 样式;状态徽标复用 admin-badge 色系。
 */

import React from 'react'
import { X } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import i18n from '../../i18n'

// Stable across locale changes so data effects and pending mutations keep their identity.
export function adminShellText(text: string, values?: Record<string, string | number>): string {
  return String(i18n.t(text, { ...values, ns: 'adminShell', keySeparator: false, nsSeparator: false, defaultValue: text }))
}
export function useAdminShellText() {
  useTranslation('adminShell')
  return adminShellText
}

/* ── 格式化 ── */

export function fmtDateTime(iso: string | null | undefined): string {
  if (!iso) return '—'
  return iso.slice(0, 19).replace('T', ' ')
}

export function fmtBytes(bytes: number | null | undefined): string {
  if (bytes === null || bytes === undefined) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
  if (bytes < 1024 ** 4) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  return `${(bytes / 1024 ** 4).toFixed(2)} TB`
}

export function fmtDurationMs(ms: number | null | undefined): string {
  if (ms === null || ms === undefined) return '—'
  if (ms < 1000) return `${ms} ms`
  return adminShellText('{{seconds}} 秒', { seconds: (ms / 1000).toFixed(1) })
}

export function fmtUptime(seconds: number): string {
  if (seconds < 3600) return adminShellText('{{count}} 分钟', { count: Math.floor(seconds / 60) })
  if (seconds < 86_400) return adminShellText('{{hours}} 小时 {{minutes}} 分', { hours: Math.floor(seconds / 3600), minutes: Math.floor((seconds % 3600) / 60) })
  return adminShellText('{{days}} 天 {{hours}} 小时', { days: Math.floor(seconds / 86_400), hours: Math.floor((seconds % 86_400) / 3600) })
}

/** 练习时长统一口径(与教师端 formatMinutes 一致):不足 1 小时「X 分钟」;满 1 小时「X 小时 Y 分钟」。 */
export function fmtMinutes(minutes: number): string {
  if (minutes < 60) return adminShellText('{{count}} 分钟', { count: minutes })
  return adminShellText('{{hours}} 小时 {{minutes}} 分钟', { hours: Math.floor(minutes / 60), minutes: minutes % 60 })
}

/* ── 状态徽标(中文文案 + 色系) ── */

const STATUS_LABELS: Record<string, string> = {
  /* 账号状态 */
  active: '正常',
  disabled: '已停用',
  deleted: '已删除',
  /* 素材任务状态 */
  queued: '排队中',
  pending: '待处理',
  running: '生成中',
  generating: '生成中',
  succeeded: '已完成',
  failed: '失败',
  cancelled: '已取消',
  /* 兑换状态 */
  approved: '已批准',
  fulfilled: '已发放',
  refunded: '已退款',
  /* 宝箱状态 */
  earned: '待开启',
  opened: '已开启',
  /* 师生关系 */
  revoked: '已撤回',
}

/* Wave 10 原型状态色:进行中(排队/生成/已批准待发放)= 信息浅蓝;待审批保持警示黄。 */
const STATUS_TONES: Record<string, string> = {
  active: 'ok', succeeded: 'ok', fulfilled: 'ok', opened: 'ok',
  queued: 'info', running: 'info', generating: 'info', approved: 'info',
  pending: 'warn', earned: 'warn', paused: 'warn',
  disabled: 'muted', cancelled: 'muted', revoked: 'muted',
  failed: 'bad', deleted: 'bad', refunded: 'bad',
}

export function statusLabel(status: string): string {
  return STATUS_LABELS[status] ? adminShellText(STATUS_LABELS[status]) : status
}

/** 兑换状态的中文标签(规格 P10):pending 在兑换域是「待审批」,与素材任务的「待处理」区分。 */
export const REDEMPTION_STATUS_LABELS: Record<string, string> = {
  pending: '待审批',
  approved: '已批准',
  fulfilled: '已发放',
  cancelled: '已取消',
  refunded: '已退款',
}

export function StatusBadge({ status, label, tone }: { status: string; label?: string; tone?: string }) {
  const text = useAdminShellText()
  const resolvedTone = tone ?? STATUS_TONES[status] ?? 'muted'
  return <span className={`admin-badge admin-badge-${resolvedTone}`}>{label !== undefined ? text(label) : statusLabel(status)}</span>
}

export function RoleBadge({ role }: { role: string }) {
  const text = useAdminShellText()
  const labels: Record<string, string> = { learner: '学员', teacher: '老师', admin: '管理员' }
  return <span className={`admin-badge admin-badge-role-${role}`}>{labels[role] ? text(labels[role]) : role}</span>
}

/* ── 弹窗(复用 sd-confirm 样式;danger 时用 alertdialog 语义;P1:onClose 真正生效——Esc/背景点击可关) ── */

const ADMIN_DIALOG_FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])'

export function AdminDialog(props: {
  title: string
  danger?: boolean
  onClose: () => void
  children: React.ReactNode
}) {
  const text = useAdminShellText()
  const dialogRef = React.useRef<HTMLDivElement>(null)
  const onCloseRef = React.useRef(props.onClose)
  onCloseRef.current = props.onClose
  React.useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null
    const focusables = () => Array.from(dialog.querySelectorAll<HTMLElement>(ADMIN_DIALOG_FOCUSABLE))
      .filter((element) => element.offsetParent !== null || element === document.activeElement)
    ;(focusables()[0] ?? dialog).focus()
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onCloseRef.current()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) {
        event.preventDefault()
        dialog.focus()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === first || active === dialog || !dialog.contains(active))) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && (active === last || active === dialog || !dialog.contains(active))) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)
    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      if (previousFocus?.isConnected) previousFocus.focus()
    }
  }, [])
  return <div className="sd-confirm-backdrop" onClick={props.onClose}>
    <div ref={dialogRef} tabIndex={-1} className="sd-confirm admin-dialog" role={props.danger ? 'alertdialog' : 'dialog'} aria-modal="true" aria-label={props.title}
      onClick={(event) => event.stopPropagation()}>
      <button type="button" className="admin-dialog-close" aria-label={text('关闭弹窗')} onClick={props.onClose}><X size={15} aria-hidden="true" /></button>
      <h3 className="admin-dialog-title">{props.title}</h3>
      {props.children}
    </div>
  </div>
}

/** 二次确认按钮行:确认(可禁用)+ 取消。 */
export function AdminDialogActions(props: {
  confirmLabel: string
  confirmDanger?: boolean
  confirmDisabled?: boolean
  busy?: boolean
  onConfirm: () => void
  onCancel: () => void
}) {
  const text = useAdminShellText()
  return <div className="sd-confirm-actions">
    <button type="button" className={props.confirmDanger ? 'danger-solid' : undefined} disabled={props.confirmDisabled || props.busy} onClick={props.onConfirm}>
      {props.busy ? text('处理中…') : props.confirmLabel}
    </button>
    <button type="button" className="ghost" disabled={props.busy} onClick={props.onCancel}>{text('取消')}</button>
  </div>
}

/** 行内错误/成功提示。 */
export function AdminNotice({ notice, error, translate = true }: { notice: string; error: string; translate?: boolean }) {
  const text = useAdminShellText()
  return <>
    {notice && <p className="notice" role="status">{translate ? text(notice) : notice}</p>}
    {error && <p className="notice notice-error" role="alert">{translate ? text(error) : error}</p>}
  </>
}

/** 把 ApiError/未知异常收敛成一句给用户看的话。 */
export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : '操作失败，请稍后再试。'
}
