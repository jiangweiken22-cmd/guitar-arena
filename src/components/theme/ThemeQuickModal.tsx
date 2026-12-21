import { useEffect } from 'react'

import { ThemeSettings } from './ThemeSettings'

export function ThemeQuickModal({ open, username, onClose }: { open: boolean; username: string; onClose: () => void }) {
  useEffect(() => {
    if (!open) return undefined
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [onClose, open])

  if (!open) return null

  return (
    <div
      className="v4-theme-modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="个性化主题工坊"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose()
      }}
    >
      <div className="v4-theme-modal" role="document">
        <div className="v4-theme-modal-head">
          <h2>🎨 个性化主题与画布风格</h2>
          <button type="button" className="v4-theme-modal-close" aria-label="关闭主题工坊" onClick={onClose}>×</button>
        </div>
        <ThemeSettings username={username} inModal />
      </div>
    </div>
  )
}
