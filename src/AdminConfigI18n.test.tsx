import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminConfigPage } from './components/admin/AdminConfigPage'
import i18n from './i18n'
import * as api from './lib/api/admin'

vi.mock('./lib/api/admin', async (original) => ({
  ...await original<typeof import('./lib/api/admin')>(),
  fetchAdminConfig: vi.fn(), fetchAdminConfigHistory: vi.fn(), validateAdminConfig: vi.fn(),
  publishAdminConfig: vi.fn(), rollbackAdminConfig: vi.fn(),
}))

const view: api.AdminConfigView = {
  revision: 7, groups: [{ id: 'test-config', label: '配置原名', labelEn: 'Original settings', fields: [
    { key: 'tasks', label: '任务原名', labelEn: 'Original tasks', type: 'int', value: 10, source: 'published', envForced: false, envName: null, editable: true },
    { key: 'json', label: 'JSON原名', labelEn: 'Original JSON', type: 'json', value: {}, source: 'default', envForced: false, envName: null, editable: true },
  ] }],
}
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
async function language(locale: 'zh' | 'en') { await act(async () => { await i18n.changeLanguage(locale) }) }

beforeEach(async () => {
  vi.resetAllMocks()
  vi.mocked(api.fetchAdminConfig).mockResolvedValue(structuredClone(view))
  vi.mocked(api.fetchAdminConfigHistory).mockResolvedValue({ revision: 7, history: [{ revision: 6, key: 'tasks', value: 8, changedBy: '操作者原名', changedAt: '2026-10-18T01:02:03Z' }] })
  await language('zh')
})
afterEach(async () => { cleanup(); await language('zh') })

async function editAndOpen() {
  const user = userEvent.setup()
  render(<AdminConfigPage />)
  await screen.findByText('配置版本 7')
  fireEvent.change(screen.getByLabelText('任务原名'), { target: { value: '12' } })
  await user.click(screen.getByRole('button', { name: '查看摘要并发布' }))
  return user
}

describe('Configuration notifications across languages', () => {
  it('retains the draft and pending validation/publication, then re-renders the final version notice', async () => {
    const user = userEvent.setup()
    const validation = deferred<Awaited<ReturnType<typeof api.validateAdminConfig>>>()
    const publication = deferred<Awaited<ReturnType<typeof api.publishAdminConfig>>>()
    vi.mocked(api.validateAdminConfig).mockReturnValue(validation.promise)
    vi.mocked(api.publishAdminConfig).mockReturnValue(publication.promise)
    render(<AdminConfigPage />)
    await screen.findByText('配置版本 7')
    fireEvent.change(screen.getByLabelText('任务原名'), { target: { value: '12' } })
    await user.click(screen.getByRole('button', { name: /^校验/ }))
    await language('en')
    expect(screen.getByLabelText('Original tasks')).toHaveValue(12)
    expect(screen.getByRole('button', { name: /^Validate/ })).toBeDisabled()
    expect(api.validateAdminConfig).toHaveBeenCalledExactlyOnceWith({ tasks: 12 })
    await act(async () => { validation.resolve({ ok: true, errors: {} }) })
    expect(screen.getByRole('status')).toHaveTextContent('Validation passed. Review the summary and publish.')
    await language('zh')
    expect(screen.getByRole('status')).toHaveTextContent('校验通过,可以查看摘要并发布。')
    await user.click(screen.getByRole('button', { name: '查看摘要并发布' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /确认发布/ }))
    await language('en')
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Processing…' })).toBeDisabled()
    expect(api.publishAdminConfig).toHaveBeenCalledExactlyOnceWith(7, { tasks: 12 })
    await act(async () => { publication.resolve({ revision: 8, applied: ['tasks'], config: { ...view, revision: 8 } }) })
    expect(screen.getByRole('status')).toHaveTextContent('Published configuration version 8. New tasks use it immediately; running tasks are unaffected.')
    await language('zh')
    expect(screen.getByRole('status')).toHaveTextContent('已发布,配置版本 8。')
    expect(api.fetchAdminConfig).toHaveBeenCalledTimes(1)
    expect(api.publishAdminConfig).toHaveBeenCalledTimes(1)
  })

  it('translates fixed conflict and field-validation summaries while preserving API field text and drafts', async () => {
    const user = await editAndOpen()
    vi.mocked(api.publishAdminConfig).mockRejectedValueOnce(new api.AdminConfigConflictError('服务端冲突原文', 9))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /确认发布/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('配置刚被其他人修改')
    await language('en')
    expect(screen.getByRole('alert')).toHaveTextContent('Someone else changed the configuration.')
    expect(screen.getByLabelText('Original tasks')).toHaveValue(12)
    vi.mocked(api.publishAdminConfig).mockRejectedValueOnce(new api.AdminConfigFieldsError({ tasks: '服务端字段错误原文' }))
    await user.click(screen.getByRole('button', { name: 'Review summary and publish' }))
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: /Confirm publish/ }))
    expect(await screen.findByText('Validation failed. Fix the field errors; your draft is preserved.')).toBeInTheDocument()
    expect(screen.getByText('服务端字段错误原文')).toBeInTheDocument()
    await language('zh')
    expect(screen.getByText('校验未通过,请按字段提示修改;表单内容已保留。')).toBeInTheDocument()
    expect(screen.getByText('服务端字段错误原文')).toBeInTheDocument()
    expect(screen.getByLabelText('任务原名')).toHaveValue(12)
    expect(api.fetchAdminConfig).toHaveBeenCalledTimes(1)
  })

  it('retranslates rollback revision notices and keeps a pending rollback confirmation', async () => {
    const user = userEvent.setup()
    const rollback = deferred<Awaited<ReturnType<typeof api.rollbackAdminConfig>>>()
    vi.mocked(api.rollbackAdminConfig).mockReturnValue(rollback.promise)
    render(<AdminConfigPage />)
    await user.click(await screen.findByRole('button', { name: '回滚到 v6' }))
    await user.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: '确认回滚' }))
    await language('en')
    expect(within(screen.getByRole('alertdialog', { name: 'Roll back to version 6' })).getByRole('button', { name: 'Processing…' })).toBeDisabled()
    expect(api.rollbackAdminConfig).toHaveBeenCalledExactlyOnceWith(6, 7)
    await act(async () => { rollback.resolve({ revision: 8, applied: ['tasks'], config: { ...view, revision: 8 } }) })
    expect(screen.getByRole('status')).toHaveTextContent('Restored non-secret settings from version 6 and published version 8.')
    await language('zh')
    expect(screen.getByRole('status')).toHaveTextContent('已回滚到版本 6 的非密钥配置,并发布为版本 8。')
  })

  it('retranslates local JSON errors, leaving an unknown API error literal even if it matches a translation key', async () => {
    const user = userEvent.setup()
    render(<AdminConfigPage />)
    await screen.findByText('配置版本 7')
    fireEvent.change(screen.getByLabelText('JSON原名'), { target: { value: '{bad json' } })
    await user.click(screen.getByRole('button', { name: /^校验/ }))
    expect(screen.getByRole('alert')).toHaveTextContent('JSON 格式不正确')
    await language('en')
    expect(screen.getByRole('alert')).toHaveTextContent('Invalid JSON format')
    expect(screen.getByLabelText('Original JSON')).toHaveValue('{bad json')
    expect(api.validateAdminConfig).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('Original JSON'), { target: { value: '{}' } })
    fireEvent.change(screen.getByLabelText('Original tasks'), { target: { value: '12' } })
    vi.mocked(api.validateAdminConfig).mockRejectedValue(new Error('操作失败，请稍后再试。'))
    await user.click(screen.getByRole('button', { name: /^Validate/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent('操作失败，请稍后再试。')
  })
})
