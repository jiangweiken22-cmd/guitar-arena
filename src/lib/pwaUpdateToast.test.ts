import { afterEach, describe, expect, it, vi } from 'vitest'
import { toast, type ExternalToast } from 'sonner'
import i18n from '../i18n'
import { showServiceWorkerUpdatePrompt } from './pwaUpdateToast'

vi.mock('sonner', () => ({ toast: vi.fn() }))

describe('PWA update prompt', () => {
  afterEach(async () => { vi.clearAllMocks(); await i18n.changeLanguage('zh') })

  it.each(['zh', 'en'])('keeps a persistent %s prompt until the update action is clicked', async (language) => {
    await i18n.changeLanguage(language)
    const updateSW = vi.fn().mockResolvedValue(undefined)
    showServiceWorkerUpdatePrompt(updateSW)
    const [message, options] = vi.mocked(toast).mock.calls[0] as [string, ExternalToast]
    expect(message).toBe(i18n.t('pwa.updateReady'))
    expect(options.description).toBe(i18n.t('pwa.updateDescription'))
    expect(options).toMatchObject({ id: 'pwa-update-ready', duration: Infinity, dismissible: false, closeButton: false })
    expect(updateSW).not.toHaveBeenCalled()
    const action = options.action as { label: string; onClick: () => void }
    expect(action.label).toBe(i18n.t('pwa.updateAction'))
    action.onClick()
    expect(updateSW).toHaveBeenCalledExactlyOnceWith(true)
  })
})
