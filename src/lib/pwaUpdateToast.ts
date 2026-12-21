import { toast } from 'sonner'
import i18n from '../i18n'
import type { UpdateServiceWorker } from './pwaUpdate'

export function showServiceWorkerUpdatePrompt(updateSW: UpdateServiceWorker): void {
  toast(i18n.t('pwa.updateReady'), {
    id: 'pwa-update-ready',
    description: i18n.t('pwa.updateDescription'),
    duration: Infinity,
    dismissible: false,
    closeButton: false,
    action: {
      label: i18n.t('pwa.updateAction'),
      onClick: () => { void updateSW(true) },
    },
  })
}
