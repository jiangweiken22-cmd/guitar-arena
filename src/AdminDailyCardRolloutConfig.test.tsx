import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import i18n from './i18n'
import { AdminConfigPage } from './components/admin/AdminConfigPage'

const mocks = vi.hoisted(() => ({ fetchConfig: vi.fn(), fetchHistory: vi.fn() }))
vi.mock('./lib/api/admin', async (original) => ({
  ...await original<typeof import('./lib/api/admin')>(),
  fetchAdminConfig: mocks.fetchConfig, fetchAdminConfigHistory: mocks.fetchHistory,
}))
beforeEach(async () => {
  vi.clearAllMocks(); await i18n.changeLanguage('zh')
  mocks.fetchConfig.mockResolvedValue({ revision: 0, groups: [{ id: 'daily_cards', label: '每日知识卡', labelEn: 'Daily knowledge cards', fields: [{
    key: 'daily_cards.enabled', label: '开放知识卡生成', labelEn: 'Enable daily card generation',
    description: '默认关闭，练习与资格不受影响。', descriptionEn: 'Off by default. Practice and eligibility are preserved.',
    type: 'bool', value: false, source: 'default', editable: true, envForced: false, envName: 'TINGXIAN_DAILY_CARDS_ENABLED',
  }] }] })
  mocks.fetchHistory.mockResolvedValue({ revision: 0, history: [] })
})
afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

it('the audited daily card field has bilingual labels and preserves a draft across language changes', async () => {
  render(<AdminConfigPage />)
  const toggle = await screen.findByRole('combobox', { name: '开放知识卡生成' })
  expect(toggle).toHaveValue('false')
  fireEvent.change(toggle, { target: { value: 'true' } })
  await act(async () => { await i18n.changeLanguage('en') })
  expect(screen.getByRole('heading', { name: 'Daily knowledge cards' })).toBeInTheDocument()
  expect(screen.getByRole('combobox', { name: 'Enable daily card generation' })).toHaveValue('true')
  expect(screen.getByRole('option', { name: 'On' })).toBeInTheDocument()
  expect(screen.getByText('Off by default. Practice and eligibility are preserved.')).toBeInTheDocument()
  expect(mocks.fetchConfig).toHaveBeenCalledTimes(1)
  await act(async () => { await i18n.changeLanguage('zh') })
  expect(screen.getByRole('combobox', { name: '开放知识卡生成' })).toHaveValue('true')
})
