import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { Toaster, toast } from 'sonner'
import i18n from '../i18n'
import { showServiceWorkerUpdatePrompt } from './pwaUpdateToast'

afterEach(() => { cleanup(); toast.dismiss() })

it('replays an existing update toast when a cold-start entry mounts its toast host', async () => {
  await i18n.changeLanguage('zh')
  const updateSW = vi.fn().mockResolvedValue(undefined)
  showServiceWorkerUpdatePrompt(updateSW)
  render(<Toaster />)
  expect(await screen.findByText(i18n.t('pwa.updateReady'))).toBeInTheDocument()
  expect(updateSW).not.toHaveBeenCalled()
  await act(async () => { screen.getByRole('button', { name: i18n.t('pwa.updateAction') }).click() })
  expect(updateSW).toHaveBeenCalledExactlyOnceWith(true)
})
