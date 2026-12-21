import type { ReactNode } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { AppDialog } from '../AppDialog'

/** Shared collection sheet uses the app's focus, background and scroll boundaries. */
export function CollectionDetailDrawer({ label, className = '', children, onClose }: {
  label: string
  className?: string
  children: ReactNode
  onClose: () => void
}) {
  const { t } = useTranslation('collection')
  return <AppDialog label={label} onClose={onClose} overlayClassName="collection-drawer-backdrop">
    <section className={`collection-drawer ${className}`} onClick={(event) => event.stopPropagation()}>
      <button type="button" className="collection-drawer-close" aria-label={t('关闭详情')} onClick={onClose}><X size={20} aria-hidden="true" /></button>
      {children}
    </section>
  </AppDialog>
}
