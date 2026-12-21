import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AdminApp } from './components/admin/AdminApp'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'

/* P5b 后台「内容」栏目(规格 §3.3 内容):
   五类内容列表/过滤、编辑(版本+1)、状态机(发布/停用/归档/取消归档)、
   被引用条目删除被拒改为归档、技能可靠性限制无编辑入口。 */
describe('P5b 后台内容栏目 /admin/content', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  async function enterContent() {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('admin')
    window.history.pushState(null, '', '/admin/content')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '内容管理' })
    return server
  }

  const contentTable = () => screen.getByRole('table', { name: '内容列表' })

  it('列表渲染种子目录 + 类型过滤;状态徽标正确', async () => {
    await enterContent()
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: '查询' }))
    await screen.findByRole('table', { name: '内容列表' })
    expect(within(contentTable()).getByText('星光皮肤')).toBeInTheDocument()
    expect(within(contentTable()).getByText('兑换一首老师挑选的特别曲谱')).toBeInTheDocument()
    expect(within(contentTable()).getAllByText('已发布').length).toBeGreaterThan(0)

    /* 类型过滤:只看礼品 */
    await user.selectOptions(screen.getByLabelText('内容类型'), 'gift-item')
    await user.click(screen.getByRole('button', { name: '查询' }))
    await screen.findByRole('table', { name: '内容列表' })
    expect(within(contentTable()).getByText('音乐能量零食盒')).toBeInTheDocument()
    expect(within(contentTable()).queryByText('星光皮肤')).toBeNull()
  })

  it('编辑价格保存为新版本;停用后重新发布', async () => {
    await enterContent()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '查询' }))
    await screen.findByRole('table', { name: '内容列表' })

    const row = within(contentTable()).getByText('星光皮肤').closest('tr')!
    await user.click(within(row).getByRole('button', { name: '编辑' }))
    const dialog = await screen.findByRole('dialog', { name: '编辑:星光皮肤' })
    const price = within(dialog).getByLabelText('价格(积分)')
    await user.clear(price)
    await user.type(price, '66')
    await user.click(within(dialog).getByRole('button', { name: '保存' }))
    expect(await screen.findByText(/已保存为新版,历史交易与练习记录不受影响/)).toBeInTheDocument()
    expect(within(contentTable()).getByText('星光皮肤').closest('tr')!).toHaveTextContent('v2')

    /* 停用 → 徽标变已停用 → 重新发布恢复 */
    const rowAgain = within(contentTable()).getByText('星光皮肤').closest('tr')!
    await user.click(within(rowAgain).getByRole('button', { name: '停用' }))
    expect(await screen.findByText(/已停用。/)).toBeInTheDocument()
    await user.click(within(within(contentTable()).getByText('星光皮肤').closest('tr')!).getByRole('button', { name: '重新发布' }))
    expect(await screen.findByText(/已发布。/)).toBeInTheDocument()
  })

  it('技能说明:可改教学文案,可靠性限制没有编辑入口', async () => {
    await enterContent()
    const user = userEvent.setup()
    await user.selectOptions(screen.getByLabelText('内容类型'), 'skill-content')
    await user.click(screen.getByRole('button', { name: '查询' }))
    await screen.findByRole('table', { name: '内容列表' })

    const row = within(contentTable()).getByText('和弦转换').closest('tr')!
    await user.click(within(row).getByRole('button', { name: '编辑' }))
    const dialog = await screen.findByRole('dialog', { name: '编辑:和弦转换' })
    /* 只有说明/教学文案字段,没有前置/验证/等级入口 */
    expect(within(dialog).getByText(/可靠性限制,只能在课程代码中调整/)).toBeInTheDocument()
    expect(within(dialog).queryByLabelText(/前置/)).toBeNull()
    await user.type(within(dialog).getByLabelText(/教学内容/), '每天慢速换 4 组。')
    await user.click(within(dialog).getByRole('button', { name: '保存' }))
    expect(await screen.findByText(/已保存为新版/)).toBeInTheDocument()
  })

  it('删除保护:有兑换记录的礼品只能归档;无引用草稿可删除', async () => {
    const server = await enterContent()
    const user = userEvent.setup()
    /* 造一条 gift-special-score 兑换记录 */
    server.seedAdminRedemption('ken', { itemId: 'gift-special-score', points: 300 })

    await user.selectOptions(screen.getByLabelText('内容类型'), 'gift-item')
    await user.click(screen.getByRole('button', { name: '查询' }))
    await screen.findByRole('table', { name: '内容列表' })

    /* 有引用的礼品:删除弹窗提示只能归档 → 改为归档 */
    const giftRow = within(contentTable()).getByText('兑换一首老师挑选的特别曲谱').closest('tr')!
    await user.click(within(giftRow).getByRole('button', { name: '停用' }))
    await screen.findByText(/已停用。/)
    await user.click(within(within(contentTable()).getByText('兑换一首老师挑选的特别曲谱').closest('tr')!).getByRole('button', { name: '删除' }))
    const ask = await screen.findByRole('alertdialog', { name: '删除「兑换一首老师挑选的特别曲谱」' })
    expect(within(ask).getByText(/只能归档,不能删除/)).toBeInTheDocument()
    await user.click(within(ask).getByRole('button', { name: '改为归档' }))
    expect(await screen.findByText(/已归档,历史引用保留/)).toBeInTheDocument()

    /* 新建草稿道具 → 无引用 → 可真正删除 */
    await user.click(screen.getByRole('button', { name: '新建内容' }))
    const createDialog = await screen.findByRole('dialog', { name: '新建内容' })
    await user.type(within(createDialog).getByLabelText(/key/), 'sticker-new-1')
    await user.type(within(createDialog).getByLabelText('内容名称'), '测试新贴纸')
    await user.click(within(createDialog).getByRole('button', { name: '创建(草稿)' }))
    expect(await screen.findByText(/已创建「测试新贴纸」\(草稿\)/)).toBeInTheDocument()

    await user.selectOptions(screen.getByLabelText('内容类型'), 'shop-item')
    await user.selectOptions(screen.getByLabelText('内容状态'), 'draft')
    await user.click(screen.getByRole('button', { name: '查询' }))
    await screen.findByRole('table', { name: '内容列表' })
    const draftRow = within(contentTable()).getByText('测试新贴纸').closest('tr')!
    await user.click(within(draftRow).getByRole('button', { name: '删除' }))
    const confirm = await screen.findByRole('alertdialog', { name: '删除「测试新贴纸」' })
    expect(within(confirm).getByText(/没有任何历史引用/)).toBeInTheDocument()
    await user.click(within(confirm).getByRole('button', { name: '确认删除' }))
    expect(await screen.findByText(/已删除/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '查询' }))
    expect(screen.queryByText('测试新贴纸')).toBeNull()
  })

  it('角色数拍音色包复用内容审核，录入四个单字音频与时长后再发布', async () => {
    await enterContent()
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: '新建内容' }))
    const dialog = await screen.findByRole('dialog', { name: '新建内容' })
    await user.selectOptions(within(dialog).getByLabelText('新内容类型'), 'metronome-voice-pack')

    expect(within(dialog).getByLabelText('角色 ID')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('“一”音频 URL')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('“二”音频时长（毫秒）')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('“三”音频 URL')).toBeInTheDocument()
    expect(within(dialog).getByLabelText('“四”音频时长（毫秒）')).toBeInTheDocument()
    expect(within(dialog).getByText(/发布后学员端才会看到/)).toBeInTheDocument()
  })
})
