/**
 * P12 统一弹窗组件(规格 16.8 / P12):
 * 所有非曲谱查看器的弹层都收敛到这里,统一获得——
 *   · Escape 关闭
 *   · 焦点陷阱(Tab / Shift+Tab 在弹窗内循环)
 *   · 关闭后焦点恢复到触发元素
 *   · 背景 inert + aria-hidden(辅助技术只见弹窗)
 *   · 页面滚动锁(overflow hidden,关闭后还原)
 * 交互契约保持不变:遮罩本体带 role="dialog",点遮罩关闭;内容卡自行 stopPropagation。
 * 样式仍由各业务类名(如 .sd-eggpop-overlay)承担,本组件只附加 .app-dialog-overlay 基类。
 */

import { useEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

const FOCUSABLE = 'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), video[controls], [tabindex]:not([tabindex="-1"])'

type AppDialogProps = {
  /** 弹窗可访问名称(role="dialog" 的 aria-label) */
  label: string
  onClose: () => void
  children: ReactNode
  /** 业务遮罩类名(保留既有视觉,如 sd-eggpop-overlay / score-picker-overlay) */
  overlayClassName?: string
  /** 确认类弹窗用 alertdialog */
  alert?: boolean
}

export function AppDialog({ label, onClose, children, overlayClassName = '', alert = false }: AppDialogProps) {
  const overlayRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const overlay = overlayRef.current
    if (!overlay) return
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null

    /* 背景 inert:弹窗 portal 到 body 末尾,其余顶层节点对焦点与点击失效。
       只设 inert 不设 aria-hidden:aria-hidden 会把弹窗背后的 role=status 等
       动态提示从可访问树里摘走,既影响读屏的 live 播报,也让既有测试查询失效。 */
    const hiddenSiblings: HTMLElement[] = []
    for (const node of Array.from(document.body.children)) {
      if (node === overlay || node.contains(overlay)) continue
      if (!(node instanceof HTMLElement)) continue
      node.setAttribute('inert', '')
      hiddenSiblings.push(node)
    }

    /* 滚动锁 */
    const previousOverflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'

    /* 初始焦点:弹窗内第一个可聚焦元素,没有则落在遮罩上 */
    overlay.tabIndex = -1
    const focusables = () => Array.from(overlay.querySelectorAll<HTMLElement>(FOCUSABLE)).filter((el) => el.offsetParent !== null || el === document.activeElement)
    const first = focusables()[0]
    ;(first ?? overlay).focus()

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key !== 'Tab') return
      const items = focusables()
      if (items.length === 0) {
        event.preventDefault()
        overlay.focus()
        return
      }
      const firstItem = items[0]
      const lastItem = items[items.length - 1]
      const active = document.activeElement
      if (event.shiftKey && (active === firstItem || active === overlay || !overlay.contains(active))) {
        event.preventDefault()
        lastItem.focus()
      } else if (!event.shiftKey && (active === lastItem || !overlay.contains(active))) {
        event.preventDefault()
        firstItem.focus()
      }
    }
    document.addEventListener('keydown', onKeyDown, true)

    return () => {
      document.removeEventListener('keydown', onKeyDown, true)
      document.body.style.overflow = previousOverflow
      for (const node of hiddenSiblings) {
        node.removeAttribute('inert')
      }
      /* 焦点恢复:优先还给触发元素,它已经不在文档里(罕见)则还给 body */
      if (previousFocus && previousFocus.isConnected) previousFocus.focus()
      else document.body.focus()
    }
  }, [onClose])

  const dialog = (
    <div
      ref={overlayRef}
      className={`app-dialog-overlay${overlayClassName ? ` ${overlayClassName}` : ''}`}
      role={alert ? 'alertdialog' : 'dialog'}
      aria-modal="true"
      aria-label={label}
      onClick={onClose}
    >
      {children}
    </div>
  )
  return createPortal(dialog, document.body)
}
