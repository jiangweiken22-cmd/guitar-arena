import React from 'react'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AdminContentPage } from './components/admin/AdminContentPage'
import i18n from './i18n'
import { adminContentChinese, adminContentEnglish, adminContentMessage, adminContentServerMessage, renderAdminContentMessage } from './i18n/adminContentResources'
import * as api from './lib/api/admin'

vi.mock('./lib/api/admin', async (original) => ({
  ...await original<typeof import('./lib/api/admin')>(),
  fetchAdminContent: vi.fn(), fetchAdminContentDetail: vi.fn(),
  createAdminContent: vi.fn(), updateAdminContent: vi.fn(),
  setAdminContentStatus: vi.fn(), batchSetAdminContentStatus: vi.fn(), deleteAdminContent: vi.fn(),
}))
const date = '2026-10-16T03:00:00Z'
const item: api.AdminContentItem = {
  id: 'c1', type: 'shop-item', key: 'skin-one', title: '用户自填内容', payload: { kind: 'skin', price: 60 },
  status: 'draft', version: 1, createdBy: 'admin', updatedBy: 'admin', createdAt: date, updatedAt: date,
}
const list = (items = [item]): api.AdminContentListResult => ({ items, total: items.length, page: 1, pageSize: 20, types: [], statuses: ['draft', 'published', 'disabled', 'archived'] })
function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((done) => { resolve = done })
  return { promise, resolve }
}
async function language(locale: 'zh' | 'en') {
  await act(async () => { await i18n.changeLanguage(locale) })
}
async function enter() {
  render(<AdminContentPage />)
  await within(await screen.findByRole('table')).findByText(item.title)
}
function row(title = item.title) {
  return within(screen.getByRole('table')).getByText(title).closest('tr')!
}

describe('内容管理固定 UI 中英文与业务状态保留', () => {
  beforeEach(async () => {
    vi.resetAllMocks()
    await i18n.changeLanguage('zh')
    vi.mocked(api.fetchAdminContent).mockResolvedValue(list())
    vi.mocked(api.fetchAdminContentDetail).mockResolvedValue({ item, references: [] })
  })
  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('切语言保留搜索、类型、状态、勾选与批量确认，不重新请求或翻译标题', async () => {
    await enter()
    const user = userEvent.setup()
    await user.type(screen.getByLabelText('搜索内容'), '用户搜索')
    await user.selectOptions(screen.getByLabelText('内容类型'), 'skill-content')
    await user.selectOptions(screen.getByLabelText('内容状态'), 'draft')
    await user.click(screen.getByLabelText(`选择内容 ${item.title}`))
    await user.click(screen.getByRole('button', { name: '批量归档' }))
    const dialog = screen.getByRole('alertdialog', { name: '批量归档 1 条内容' })
    await language('en')
    expect(screen.getByRole('heading', { name: 'Content management' })).toBeInTheDocument()
    expect(screen.getByLabelText('Search content')).toHaveValue('用户搜索')
    expect(screen.getByLabelText('Content type')).toHaveValue('skill-content')
    expect(screen.getByLabelText('Content status')).toHaveValue('draft')
    expect(screen.getByLabelText(`Select content ${item.title}`)).toBeChecked()
    expect(screen.getByRole('alertdialog', { name: 'Archive 1 content items' })).toBe(dialog)
    expect(within(row()).getByText('Draft').closest('td')).toHaveAttribute('data-label', 'Status')
    expect(screen.getByText('1 selected')).toBeInTheDocument()
    expect(api.fetchAdminContent).toHaveBeenCalledTimes(1)
    expect(api.batchSetAdminContentStatus).not.toHaveBeenCalled()
  })

  it('新建草稿保留字段，进行中切语言仍只创建一次，完成通知跟随语言', async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.createAdminContent>>>()
    vi.mocked(api.createAdminContent).mockReturnValue(pending.promise)
    await enter()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '新建内容' }))
    const dialog = screen.getByRole('dialog', { name: '新建内容' })
    await user.type(within(dialog).getByLabelText(/key/), 'new-draft')
    await user.type(within(dialog).getByLabelText('内容名称'), '未保存原名')
    await user.clear(within(dialog).getByLabelText('价格(积分)'))
    await user.type(within(dialog).getByLabelText('价格(积分)'), '77')
    await language('en')
    expect(screen.getByRole('dialog', { name: 'New content' })).toBe(dialog)
    expect(within(dialog).getByLabelText('Content title')).toHaveValue('未保存原名')
    expect(within(dialog).getByLabelText(/Key/)).toHaveValue('new-draft')
    expect(within(dialog).getByLabelText('Price (points)')).toHaveValue(77)
    await user.click(within(dialog).getByRole('button', { name: 'Create draft' }))
    await language('zh')
    expect(within(dialog).getByRole('button', { name: '处理中…' })).toBeDisabled()
    expect(api.createAdminContent).toHaveBeenCalledTimes(1)
    expect(api.createAdminContent).toHaveBeenCalledWith({ type: 'shop-item', key: 'new-draft', title: '未保存原名', payload: { kind: 'skin', price: 77 } })
    expect(api.fetchAdminContent).toHaveBeenCalledTimes(1)
    await act(async () => { pending.resolve({ item }) })
    expect(await screen.findByText('已创建「未保存原名」(草稿),发布后学员可见。')).toBeInTheDocument()
    await language('en')
    expect(screen.getByText('Created “未保存原名” as a draft. Learners can see it after publication.')).toBeInTheDocument()
    expect(api.createAdminContent).toHaveBeenCalledTimes(1)
    expect(api.fetchAdminContent).toHaveBeenCalledTimes(2)
  })

  it('教学说明的原文和编辑草稿不被翻译，保存中语言切换不丢内容或重复提交', async () => {
    const skill = { ...item, type: 'skill-content', payload: { description: '说明原文', teaching: '教学原文' } }
    vi.mocked(api.fetchAdminContent).mockResolvedValue(list([skill]))
    const pending = deferred<Awaited<ReturnType<typeof api.updateAdminContent>>>()
    vi.mocked(api.updateAdminContent).mockReturnValue(pending.promise)
    await enter()
    const user = userEvent.setup()
    await user.click(within(row()).getByRole('button', { name: '编辑' }))
    const dialog = screen.getByRole('dialog', { name: `编辑:${item.title}` })
    await user.type(within(dialog).getByLabelText('教学内容(给学员的练习建议)'), '，新增练习')
    await language('en')
    expect(within(dialog).getByLabelText('Skill description')).toHaveValue('说明原文')
    expect(within(dialog).getByLabelText('Teaching content (practice advice for learners)')).toHaveValue('教学原文，新增练习')
    expect(within(dialog).queryByLabelText(/prerequisite/i)).toBeNull()
    await user.click(within(dialog).getByRole('button', { name: 'Save' }))
    await language('zh')
    expect(api.updateAdminContent).toHaveBeenCalledTimes(1)
    expect(api.updateAdminContent).toHaveBeenCalledWith(item.id, { title: item.title, payload: { description: '说明原文', teaching: '教学原文，新增练习' } })
    await act(async () => { pending.resolve({ item: skill }) })
    await language('en')
    expect(screen.getByText(`Saved a new version of “${item.title}”. Historical transactions and practice records are unchanged.`)).toBeInTheDocument()
  })

  it('批量结果保留未知跳过原因并切换已显示通知，确认只提交一次', async () => {
    const pending = deferred<Awaited<ReturnType<typeof api.batchSetAdminContentStatus>>>()
    vi.mocked(api.batchSetAdminContentStatus).mockReturnValue(pending.promise)
    await enter()
    const user = userEvent.setup()
    await user.click(screen.getByLabelText(`选择内容 ${item.title}`))
    await user.click(screen.getByRole('button', { name: '批量停用' }))
    await user.click(screen.getByRole('button', { name: '确认批量停用' }))
    await language('en')
    expect(screen.getByRole('button', { name: 'Processing…' })).toBeDisabled()
    expect(api.batchSetAdminContentStatus).toHaveBeenCalledExactlyOnceWith([item.id], 'disabled')
    await act(async () => { pending.resolve({ results: [{ id: item.id, key: item.key, title: item.title, status: 'disabled', unchanged: true }], skipped: [{ id: 'missing', title: '原始标题', reason: '服务端原始原因' }] }) })
    expect(await screen.findByText('Disabled 0 content items, 1 were already in the target state, skipped 1 (原始标题: 服务端原始原因).')).toBeInTheDocument()
    await language('zh')
    expect(screen.getByText('已停用 0 条内容，1 条原本就处于目标状态，跳过 1 条（原始标题：服务端原始原因）。')).toBeInTheDocument()
    expect(api.batchSetAdminContentStatus).toHaveBeenCalledTimes(1)
  })

  it('删除保护中的引用统计与归档路径跟随语言，未知引用名保留原文', async () => {
    vi.mocked(api.fetchAdminContentDetail).mockResolvedValue({ item, references: [{ kind: '兑换记录', count: 2 }, { kind: '自定义原始引用', count: 1 }] })
    vi.mocked(api.setAdminContentStatus).mockResolvedValue({ item: { ...item, status: 'archived' } })
    await enter()
    const user = userEvent.setup()
    await user.click(within(row()).getByRole('button', { name: '删除' }))
    const dialog = await screen.findByRole('alertdialog', { name: `删除「${item.title}」` })
    await language('en')
    expect(screen.getByRole('alertdialog', { name: `Delete “${item.title}”` })).toBe(dialog)
    expect(dialog).toHaveTextContent('Redemption records: 2, 自定义原始引用: 1')
    await user.click(within(dialog).getByRole('button', { name: 'Archive instead' }))
    expect(await screen.findByText(`Archived “${item.title}”. Historical references are retained.`)).toBeInTheDocument()
    expect(api.setAdminContentStatus).toHaveBeenCalledExactlyOnceWith(item.id, 'archived')
    expect(api.deleteAdminContent).not.toHaveBeenCalled()
    expect(api.fetchAdminContentDetail).toHaveBeenCalledTimes(1)
  })

  it('音色包四个音频编辑值跨语言保留，状态切换通知同时更新', async () => {
    vi.mocked(api.setAdminContentStatus).mockResolvedValue({ item: { ...item, status: 'published' } })
    await enter()
    const user = userEvent.setup()
    await user.click(within(row()).getByRole('button', { name: '发布' }))
    await screen.findByText(`「${item.title}」已发布。`)
    await language('en')
    expect(screen.getByText(`“${item.title}”: Published.`)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'New content' }))
    const dialog = screen.getByRole('dialog', { name: 'New content' })
    await user.selectOptions(within(dialog).getByLabelText('New content type'), 'metronome-voice-pack')
    await user.type(within(dialog).getByLabelText('Character ID'), 'pangda')
    await user.type(within(dialog).getByLabelText('“one” audio URL'), '/media/voice-packs/one.mp3')
    await user.clear(within(dialog).getByLabelText('“four” audio duration (ms)'))
    await user.type(within(dialog).getByLabelText('“four” audio duration (ms)'), '222')
    await language('zh')
    expect(within(dialog).getByLabelText('角色 ID')).toHaveValue('pangda')
    expect(within(dialog).getByLabelText('“一”音频 URL')).toHaveValue('/media/voice-packs/one.mp3')
    expect(within(dialog).getByLabelText('“四”音频时长（毫秒）')).toHaveValue(222)
    expect(api.fetchAdminContent).toHaveBeenCalledTimes(2)
    expect(api.setAdminContentStatus).toHaveBeenCalledTimes(1)
  })

  it('服务端已知校验切语言保留新建草稿，重试行为仍由管理员触发', async () => {
    vi.mocked(api.createAdminContent).mockRejectedValue(new Error('名称需为 1-60 字'))
    await enter()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '新建内容' }))
    const dialog = screen.getByRole('dialog', { name: '新建内容' })
    await user.type(within(dialog).getByLabelText(/key/), 'draft-key')
    await user.click(within(dialog).getByRole('button', { name: '创建(草稿)' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('名称需为 1-60 字')
    await language('en')
    expect(screen.getByRole('alert')).toHaveTextContent('The title must contain 1–60 characters')
    expect(screen.getByRole('dialog', { name: 'New content' })).toBe(dialog)
    expect(within(dialog).getByLabelText(/Key/)).toHaveValue('draft-key')
    expect(api.createAdminContent).toHaveBeenCalledTimes(1)
    expect(api.fetchAdminContent).toHaveBeenCalledTimes(1)
  })

  it('精确错误和模板覆盖源码，未知消息原样；词典键与插值成对', async () => {
    await language('en')
    expect(renderAdminContentMessage(adminContentServerMessage('“二”音频时长需为 40-600 毫秒'))).toBe('The “two” audio duration must be 40–600 ms')
    expect(renderAdminContentMessage(adminContentServerMessage('“四”音频 URL 必须是站内 voice-packs 素材'))).toBe('The “four” audio URL must use an on-site voice-packs asset')
    expect(renderAdminContentMessage(adminContentServerMessage('不能从「draft」直接变为「disabled」'))).toBe('Cannot change directly from “draft” to “disabled”')
    expect(renderAdminContentMessage(adminContentMessage('，跳过 {{count}} 条（{{title}}{{separator}}{{reason}}{{more}}）', { count: 1, title: '原名', separator: { key: '：' }, reason: adminContentServerMessage('不能从「draft」直接变为「disabled」'), more: '' }))).toBe(', skipped 1 (原名: Cannot change directly from “draft” to “disabled”)')
    expect(renderAdminContentMessage(adminContentServerMessage('道具不允许修改字段 new_field'))).toBe('The shop item field new_field cannot be changed')
    expect(renderAdminContentMessage(adminContentServerMessage('名称需为 1-60 字；未知后缀'))).toBe('名称需为 1-60 字；未知后缀')
    expect(renderAdminContentMessage(adminContentServerMessage('不能从「未知」直接变为「disabled」'))).toBe('不能从「未知」直接变为「disabled」')
    expect(Object.keys(adminContentChinese).sort()).toEqual(Object.keys(adminContentEnglish).sort())
    for (const [key, english] of Object.entries(adminContentEnglish)) {
      expect(english).toBeTruthy()
      const tokens = (text: string) => [...text.matchAll(/{{(\w+)}}/g)].map((match) => match[1]).sort()
      expect(tokens(english), key).toEqual(tokens(key))
    }
  })

  it('加载态和未知错误切语言，不重新读取或伪造错误翻译', async () => {
    const pending = deferred<api.AdminContentListResult>()
    vi.mocked(api.fetchAdminContent).mockReturnValue(pending.promise)
    render(<AdminContentPage />)
    await language('en')
    expect(screen.getByRole('status')).toHaveTextContent('Loading content…')
    expect(api.fetchAdminContent).toHaveBeenCalledTimes(1)
    await act(async () => { pending.resolve(list([])) })
    expect(screen.getByText('No content matches these filters.')).toBeInTheDocument()
    vi.mocked(api.fetchAdminContent).mockRejectedValue(new Error('服务端原文 E_CONTENT_999'))
    await userEvent.setup().click(screen.getByRole('button', { name: 'Search' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('服务端原文 E_CONTENT_999')
    await language('zh')
    expect(screen.getByRole('alert')).toHaveTextContent('服务端原文 E_CONTENT_999')
    expect(api.fetchAdminContent).toHaveBeenCalledTimes(2)
  })
})
