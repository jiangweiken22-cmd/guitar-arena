import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminCharactersPage } from './components/admin/AdminCharactersPage'
import i18n from './i18n'
import * as api from './lib/api/admin'

vi.mock('./lib/api/admin', async (original) => ({
  ...await original<typeof import('./lib/api/admin')>(),
  fetchAdminCharacterDefaults: vi.fn(), toggleAdminCharacterDefault: vi.fn(),
  fetchAdminCharacterTasks: vi.fn(), fetchAdminUsers: vi.fn(),
}))

const template: api.AdminCharacterDefaultTemplate = {
  templateId: 'custom-template-id', name: '胖哒原名', personality: '温柔可靠原文', speciesOrType: '熊猫原文',
  clothing: '黄色卫衣', colorPalette: '暖黄', favoriteElements: [], prompt: '服务端提示词原文 {"pose":"wave"}',
  assetVersion: 'custom-v7', isProtagonistDefault: true, enabled: true,
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
async function language(locale: 'zh' | 'en') { await act(async () => { await i18n.changeLanguage(locale) }) }

beforeEach(async () => {
  vi.clearAllMocks()
  vi.mocked(api.fetchAdminCharacterDefaults).mockResolvedValue([structuredClone(template)])
  vi.mocked(api.fetchAdminCharacterTasks).mockResolvedValue([])
  vi.mocked(api.fetchAdminUsers).mockResolvedValue([])
  await language('zh')
})
afterEach(async () => { cleanup(); await language('zh') })

describe('Character library fixed UI languages', () => {
  it('translates a pending load and the actual empty state without refetching', async () => {
    const pending = deferred<api.AdminCharacterDefaultTemplate[]>()
    vi.mocked(api.fetchAdminCharacterDefaults).mockReturnValue(pending.promise)
    render(<AdminCharactersPage />)
    expect(screen.getByText('正在读取默认角色库…')).toBeInTheDocument()
    await language('en')
    expect(screen.getByText('Loading default character templates…')).toBeInTheDocument()
    await act(async () => { pending.resolve([]) })
    expect(screen.getByText('The server has no default character templates yet.')).toBeInTheDocument()
    expect(api.fetchAdminCharacterDefaults).toHaveBeenCalledTimes(1)
  })

  it('keeps the prompt preview and task filter while translating fixed labels and preserving server content', async () => {
    const user = userEvent.setup()
    render(<AdminCharactersPage />)
    const table = await screen.findByRole('table', { name: '默认角色列表' })
    await user.selectOptions(screen.getByLabelText('按状态筛选角色任务'), 'failed')
    await user.click(within(table).getByRole('button', { name: '预览提示词' }))
    const dialog = screen.getByRole('dialog', { name: '「胖哒原名」的 Kimi 提示词' })
    await language('en')
    expect(screen.getByRole('heading', { name: 'Character library' })).toBeInTheDocument()
    expect(screen.getByText('Manage default character templates and custom character generation tasks.')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Custom character generation tasks' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'Default character list' })).toBe(table)
    expect(within(table).getAllByRole('columnheader').map((cell) => cell.textContent)).toEqual(['Name', 'Personality', 'Type', 'Asset version', 'Status', 'Actions'])
    for (const value of [template.name, template.personality, template.speciesOrType, template.assetVersion, 'Default protagonist', 'Enabled']) {
      expect(within(table).getByText(value)).toBeInTheDocument()
    }
    expect(within(table).getByText(template.personality)).toHaveAttribute('data-label', 'Personality')
    expect(screen.getByRole('dialog', { name: 'Kimi prompt for “胖哒原名”' })).toBe(dialog)
    expect(dialog).toHaveTextContent('Template custom-template-id · Asset version custom-v7')
    expect(within(dialog).getByText(template.prompt)).toBeInTheDocument()
    expect(screen.getByLabelText('Filter character tasks by status')).toHaveValue('failed')
    expect(api.fetchAdminCharacterDefaults).toHaveBeenCalledTimes(1)
    expect(api.fetchAdminCharacterTasks).toHaveBeenCalledTimes(2)
    expect(api.fetchAdminCharacterTasks).toHaveBeenLastCalledWith({ userId: undefined, status: 'failed' })
    await user.click(within(dialog).getByRole('button', { name: 'Close' }))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('retains a pending toggle and renders changed and unchanged notices in the current language', async () => {
    const user = userEvent.setup()
    const pending = deferred<Awaited<ReturnType<typeof api.toggleAdminCharacterDefault>>>()
    vi.mocked(api.toggleAdminCharacterDefault).mockReturnValueOnce(pending.promise)
    render(<AdminCharactersPage />)
    const table = await screen.findByRole('table', { name: '默认角色列表' })
    await user.click(within(table).getByRole('button', { name: '停用' }))
    await language('en')
    expect(within(table).getByRole('button', { name: 'Disable' })).toBeDisabled()
    expect(api.toggleAdminCharacterDefault).toHaveBeenCalledExactlyOnceWith(template.templateId, false)
    expect(api.fetchAdminCharacterDefaults).toHaveBeenCalledTimes(1)
    await act(async () => { pending.resolve({ template: { ...template, enabled: false } }) })
    expect(screen.getByRole('status')).toHaveTextContent('Disabled the default character “胖哒原名”. New learners will no longer see this template')
    expect(within(table).getByText('Disabled')).toBeInTheDocument()
    await language('zh')
    expect(screen.getByRole('status')).toHaveTextContent('已停用默认角色「胖哒原名」')
    vi.mocked(api.toggleAdminCharacterDefault).mockResolvedValueOnce({ template, unchanged: true })
    await user.click(within(table).getByRole('button', { name: '启用' }))
    expect(await screen.findByRole('status')).toHaveTextContent('「胖哒原名」本来就是启用状态,无需变更。')
    await language('en')
    expect(screen.getByRole('status')).toHaveTextContent('“胖哒原名” was already enabled; no change was needed.')
    expect(api.toggleAdminCharacterDefault).toHaveBeenLastCalledWith(template.templateId, true)
    expect(within(table).getByText('Enabled')).toBeInTheDocument()
  })

  it('keeps a server failure verbatim across language changes without changing template state', async () => {
    const user = userEvent.setup()
    vi.mocked(api.toggleAdminCharacterDefault).mockRejectedValue(new Error('服务端原文错误 XYZ'))
    await language('en')
    render(<AdminCharactersPage />)
    const table = await screen.findByRole('table', { name: 'Default character list' })
    await user.click(within(table).getByRole('button', { name: 'Disable' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('服务端原文错误 XYZ')
    expect(within(table).getByText('Enabled')).toBeInTheDocument()
    await language('zh')
    expect(screen.getByRole('alert')).toHaveTextContent('服务端原文错误 XYZ')
    expect(within(table).getByText('启用中')).toBeInTheDocument()
    expect(api.toggleAdminCharacterDefault).toHaveBeenCalledTimes(1)
  })
})
