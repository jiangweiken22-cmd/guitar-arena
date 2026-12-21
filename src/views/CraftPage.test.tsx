import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, expect, it, vi } from 'vitest'
import { createProgress } from '../domain/progress'

const api = vi.hoisted(() => ({
  inventory: vi.fn<() => Promise<string[]>>(),
  craft: vi.fn<() => Promise<'sent' | 'queued'>>(),
  equip: vi.fn<() => Promise<'sent' | 'queued'>>(),
  unequip: vi.fn<() => Promise<'sent' | 'queued'>>(),
}))

vi.mock('../lib/api/auth', () => ({ getSessionUser: () => ({ username: 'test' }) }))
vi.mock('../lib/api/outbox', () => ({
  listOutboxEntries: async () => [],
  syncOrEnqueue: api.craft,
}))
vi.mock('../lib/api/stageSync', () => ({
  fetchInventoryItemIds: api.inventory,
  equipItemOnServer: api.equip,
  unequipItemOnServer: api.unequip,
}))
vi.mock('../lib/api/progressSync', () => ({
  markProgressPendingLocal: vi.fn(),
  onProgressResync: () => () => undefined,
  requestProgressResync: vi.fn(),
}))
vi.mock('./shared', () => ({
  SHOP_ASSETS: {},
  recordPoints: vi.fn(),
  GuideLine: ({ children }: { children: React.ReactNode }) => <p>{children}</p>,
  StageScene: () => <div data-testid="stage" />,
}))

import { CraftPage } from './CraftPage'

afterEach(() => { cleanup(); vi.clearAllMocks() })

it('晨曦边框仅在云端确认拥有后可装备，并使用合成事务', async () => {
  let owned = false
  api.inventory.mockImplementation(async () => owned ? ['frame-dawn'] : [])
  api.craft.mockImplementation(async () => { owned = true; return 'sent' })
  api.equip.mockResolvedValue('sent')
  const progress = { ...createProgress(), points: 300, inventory: ['border-pine', 'border-firefly'] }
  render(<CraftPage progress={progress} update={vi.fn()} onBack={vi.fn()} stageReaction={null} fireStageReaction={vi.fn()} />)
  const user = userEvent.setup()
  const formula = screen.getByRole('region', { name: '合成预览' })
  await user.click(within(formula).getByRole('button', { name: '合成星桥晨曦边框' }))
  expect(api.craft).toHaveBeenCalledWith(expect.objectContaining({ path: '/items/frame-dawn/craft', body: {}, idempotencyKey: expect.stringMatching(/^craft:frame-dawn:/) }), expect.anything())
  await user.click(await within(formula).findByRole('button', { name: '装备到展示台' }))
  expect(api.equip).toHaveBeenCalledWith('frame-dawn', '')
})

it('本机旧合成记录未获云端承认时不能装备', async () => {
  api.inventory.mockResolvedValue([])
  const progress = { ...createProgress(), points: 0, inventory: ['frame-dawn'] }
  render(<CraftPage progress={progress} update={vi.fn()} onBack={vi.fn()} stageReaction={null} fireStageReaction={vi.fn()} />)
  expect(await screen.findByText(/旧合成记录只存在本机/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '等待云端确认' })).toBeDisabled()
})
