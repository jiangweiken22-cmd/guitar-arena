import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AdminApp } from './components/admin/AdminApp'
import { beginSession } from './domain/accounts'
import { API_BASE } from './lib/api/client'
import { clearLocalData } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'

/* 原型偏差补齐(2026-10-01,output/prototype-deviation-register-20261001.md P1):
   管理账号/内容/视频三页勾选列 + 批量操作(契约镜像 server/admin-batch.test.mjs);
   账号页右上「新建账号」弹层(重名/非法角色错误态在弹层内);
   账号页左下「账号激活」卡(平台无激活邮件流,诚实呈现为最近 7 天新建账号 + 快捷停用/启用);
   视频页右上「上传记录」弹层(GET /admin/media 只读)。 */
describe('管理端原型补齐:批量操作 / 新建账号 / 账号激活 / 上传记录', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  type MockServer = ReturnType<typeof createMockPracticeServer>

  async function enter(path: string, heading: string): Promise<MockServer> {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('admin')
    window.history.pushState(null, '', path)
    render(<AdminApp />)
    await screen.findByRole('heading', { name: heading })
    return server
  }

  /** 直接走 mock 建一份带媒体的视频档案(admin 名下)。 */
  async function seedArchive(input: { uploadId: string; title: string }) {
    const create = await fetch(`${API_BASE}/videos`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'idempotency-key': `seed-${input.uploadId}` },
      body: JSON.stringify({ clientUploadId: input.uploadId, title: input.title }),
    })
    expect(create.status).toBe(201)
    const { video } = await create.json() as { video: { id: string } }
    const put = await fetch(`${API_BASE}/videos/${video.id}/media`, {
      method: 'PUT',
      headers: { 'content-type': 'video/mp4' },
      body: new Blob(['x'.repeat(128)], { type: 'video/mp4' }),
    })
    expect(put.status).toBe(201)
    return video.id
  }

  it('账号页:勾选列 + 全选 + 批量停用/启用(二次确认,汇总文案)', async () => {
    const server = await enter('/admin/users', '账号管理')
    const user = userEvent.setup()
    const table = await screen.findByRole('table', { name: '账号列表' })
    await within(table).findByText('ken')

    /* 勾选两个账号 → 批量条出现「已选 2 项」 */
    await user.click(screen.getByRole('checkbox', { name: '选择账号 laoshi' }))
    await user.click(screen.getByRole('checkbox', { name: '选择账号 test' }))
    const bar = screen.getByText('已选 2 项').closest('.admin-batch-bar')!
    expect(within(bar as HTMLElement).getByRole('button', { name: '批量停用' })).toBeInTheDocument()

    /* 批量停用:二次确认;确认前不发请求 */
    await user.click(within(bar as HTMLElement).getByRole('button', { name: '批量停用' }))
    const ask = await screen.findByRole('alertdialog', { name: '批量停用 2 个账号' })
    expect(server.calls.some((call) => call.path.includes('/admin/users/batch-status'))).toBe(false)
    await user.click(within(ask).getByRole('button', { name: '确认批量停用' }))
    expect(await screen.findByText('已停用 2 个账号。')).toBeInTheDocument()
    const batch = server.calls.find((call) => call.path === `${API_BASE}/admin/users/batch-status` && call.method === 'POST')
    expect(batch).toBeTruthy()
    expect((batch!.body as { status: string }).status).toBe('disabled')
    expect(await within(screen.getByRole('table', { name: '账号列表' })).findAllByText('已停用')).not.toHaveLength(0)

    /* 全选 → 批量启用恢复(已选不含已停用之外的状态变化,汇总如实) */
    await user.click(screen.getByRole('checkbox', { name: '全选当前筛选结果' }))
    await user.click(screen.getByRole('button', { name: '批量启用' }))
    const enableAsk = await screen.findByRole('dialog', { name: '批量启用 4 个账号' })
    await user.click(within(enableAsk).getByRole('button', { name: '确认批量启用' }))
    expect(await screen.findByText(/已启用 2 个账号/)).toBeInTheDocument()
  })

  it('账号页:右上「新建账号」弹层(创建成功/重名与本地校验错误态留在弹层)', async () => {
    const server = await enter('/admin/users', '账号管理')
    const user = userEvent.setup()
    const table = await screen.findByRole('table', { name: '账号列表' })
    await within(table).findByText('ken')

    await user.click(screen.getByRole('button', { name: '新建账号' }))
    const dialog = await screen.findByRole('dialog', { name: '新建账号' })

    /* 本地校验:填好用户名/密码后取消勾选唯一角色 → 角色错误就地展示,不发请求 */
    await user.type(within(dialog).getByLabelText('新账号用户名'), 'xiaoxin')
    await user.type(within(dialog).getByLabelText('新账号初始密码'), 'secret66')
    await user.click(within(dialog).getByRole('checkbox', { name: '学员' }))
    await user.click(within(dialog).getByRole('button', { name: '创建账号' }))
    expect(await within(dialog).findByRole('alert')).toHaveTextContent('请至少勾选一个角色')
    expect(server.calls.some((call) => call.path === `${API_BASE}/admin/users` && call.method === 'POST')).toBe(false)

    /* 重新勾选学员+老师双角色后创建成功 */
    await user.click(within(dialog).getByRole('checkbox', { name: '学员' }))
    await user.click(within(dialog).getByRole('checkbox', { name: '老师' }))
    await user.type(within(dialog).getByLabelText('新账号显示名'), '小新同学')
    await user.click(within(dialog).getByRole('button', { name: '创建账号' }))
    expect(await screen.findByText('已创建账号 xiaoxin，创建即可登录。')).toBeInTheDocument()
    const usersTable = await screen.findByRole('table', { name: '账号列表' })
    expect(await within(usersTable).findByText('xiaoxin')).toBeInTheDocument()
    expect(within(usersTable).getByText('小新同学')).toBeInTheDocument()

    /* 重名:服务端 409 文案在弹层内展示,表单不丢 */
    await user.click(screen.getByRole('button', { name: '新建账号' }))
    const again = await screen.findByRole('dialog', { name: '新建账号' })
    await user.type(within(again).getByLabelText('新账号用户名'), 'xiaoxin')
    await user.type(within(again).getByLabelText('新账号初始密码'), 'secret66')
    await user.click(within(again).getByRole('button', { name: '创建账号' }))
    expect(await within(again).findByRole('alert')).toHaveTextContent('用户名已被使用')
    expect(screen.getByRole('dialog', { name: '新建账号' })).toBeInTheDocument()
  })

  it('账号页:左下「账号激活」卡诚实呈现最近 7 天新建账号,支持快捷停用/启用', async () => {
    await enter('/admin/users', '账号管理')
    const user = userEvent.setup()
    const table = await screen.findByRole('table', { name: '账号列表' })
    await within(table).findByText('ken')

    const card = screen.getByText('账号激活').closest('div')!
    expect(within(card).getByText(/平台暂无激活邮件或短信通道/)).toBeInTheDocument()
    /* 种子账号均为当下创建 → 都在 7 天窗内;自己(admin)不渲染停用 */
    expect(within(card).getByText('test')).toBeInTheDocument()
    expect(within(card).getByText('ken')).toBeInTheDocument()

    /* 快捷停用 test(复用二次确认)→ 卡内变为「启用」;再启用回来 */
    const testRow = within(card).getByText('test').closest('li')!
    await user.click(within(testRow).getByRole('button', { name: '停用' }))
    const ask = await screen.findByRole('alertdialog', { name: '停用账号 test' })
    await user.click(within(ask).getByRole('button', { name: '确认停用' }))
    expect(await screen.findByText('已停用账号 test。')).toBeInTheDocument()
    const cardAfter = screen.getByText('账号激活').closest('div')!
    const testRowAfter = within(cardAfter).getByText('test').closest('li')!
    await user.click(within(testRowAfter).getByRole('button', { name: '启用' }))
    expect(await screen.findByText('已启用账号 test。')).toBeInTheDocument()
  })

  it('内容页:勾选列 + 批量归档(确认后状态徽标变化)', async () => {
    await enter('/admin/content', '内容管理')
    const user = userEvent.setup()
    const table = await screen.findByRole('table', { name: '内容列表' })
    await within(table).findByText('星光皮肤')

    await user.click(screen.getByRole('checkbox', { name: '选择内容 星光皮肤' }))
    await user.click(screen.getByRole('checkbox', { name: '选择内容 兑换一首老师挑选的特别曲谱' }))
    const bar = screen.getByText('已选 2 项').closest('.admin-batch-bar')!
    await user.click(within(bar as HTMLElement).getByRole('button', { name: '批量归档' }))
    const ask = await screen.findByRole('alertdialog', { name: '批量归档 2 条内容' })
    await user.click(within(ask).getByRole('button', { name: '确认批量归档' }))
    expect(await screen.findByText('已归档 2 条内容。')).toBeInTheDocument()

    const rows = screen.getByRole('table', { name: '内容列表' })
    expect(within(within(rows).getByText('星光皮肤').closest('tr')!).getByText('已归档')).toBeInTheDocument()
    expect(within(within(rows).getByText('兑换一首老师挑选的特别曲谱').closest('tr')!).getByText('已归档')).toBeInTheDocument()
  })

  it('视频页:勾选列 + 批量关联(指定主卡折叠,原记录保留);「上传记录」弹层只读列表', async () => {
    const server = await enter('/admin/videos', '视频与点评')
    const user = userEvent.setup()
    await seedArchive({ uploadId: 'batch-a1', title: '练习甲' })
    await seedArchive({ uploadId: 'batch-b2', title: '练习乙' })

    await user.click(screen.getByRole('button', { name: '查询' }))
    const table = await screen.findByRole('table', { name: '视频记录' })
    await within(table).findByText('练习甲')
    await within(table).findByText('练习乙')

    /* 只勾一条时批量关联不可用(至少需要主卡+一条折叠) */
    await user.click(screen.getByRole('checkbox', { name: '选择视频 练习甲' }))
    expect(screen.getByRole('button', { name: '批量关联' })).toBeDisabled()
    await user.click(screen.getByRole('checkbox', { name: '选择视频 练习乙' }))
    await user.click(screen.getByRole('button', { name: '批量关联' }))

    /* 弹层里指定 练习甲 为主卡,练习乙 折叠进去 */
    const dialog = await screen.findByRole('dialog', { name: '批量关联 2 条记录' })
    await user.click(within(dialog).getByRole('radio', { name: /练习甲/ }))
    await user.type(within(dialog).getByLabelText('备注（可选）'), '同一练习重复上传')
    await user.click(within(dialog).getByRole('button', { name: '确认关联（1 条）' }))
    expect(await screen.findByText(/已建立 1 条关联/)).toBeInTheDocument()
    const folded = await screen.findByRole('table', { name: '视频记录' })
    expect(within(folded).getByText('练习甲')).toBeInTheDocument()
    expect(within(folded).queryByText('练习乙')).toBeNull()
    expect(within(folded).getByText('已合并 1 份重复')).toBeInTheDocument()
    expect(server.calls.some((call) => call.path === `${API_BASE}/admin/video-links/batch` && call.method === 'POST')).toBe(true)

    /* 「上传记录」:列出两份媒体(大小/状态/关联视频) */
    await user.click(screen.getByRole('button', { name: '上传记录' }))
    const media = await screen.findByRole('dialog', { name: '上传记录' })
    const mediaTable = await within(media).findByRole('table', { name: '上传记录列表' })
    expect(within(mediaTable).getAllByText('128 B')).toHaveLength(2)
    expect(within(mediaTable).getAllByText('可播放')).toHaveLength(2)
    expect(within(mediaTable).getByText('练习甲')).toBeInTheDocument()
    expect(within(mediaTable).getByText('练习乙')).toBeInTheDocument()
    await user.click(within(media).getByRole('button', { name: '关闭弹窗' }))
    expect(screen.queryByRole('dialog', { name: '上传记录' })).toBeNull()
  })
})
