import React from 'react'
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AdminApp } from './components/admin/AdminApp'
import { beginSession } from './domain/accounts'
import { API_BASE } from './lib/api/client'
import { clearLocalData } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'
import i18n from './i18n'

/* P3 配置中心页(规格 §4.2 流程):草稿 → 校验 → 摘要 → 发布 → 生效;
   422 按字段标错表单保留;409 版本冲突提示;密钥脱敏;历史回滚;Kimi 连通性测试。 */
describe('P3 配置中心页 /admin/config', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  async function enterConfig() {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('admin')
    window.history.pushState(null, '', '/admin/config')
    render(<AdminApp />)
    /* 加载态也有同名 h2,必须等真实内容(版本号)出现 */
    await screen.findByText('配置版本 0')
    return server
  }

  const aiTable = () => screen.getByRole('table', { name: 'AI 额度配置' })

  it('默认值渲染:来源徽章/版本号;编辑 → 校验通过 → 摘要 old→new → 发布生效', async () => {
    const server = await enterConfig()
    const user = userEvent.setup()

    /* 默认值:50,来源代码默认,版本 0 */
    expect(screen.getByText('配置版本 0')).toBeInTheDocument()
    const tasksInput = within(aiTable()).getByRole('spinbutton', { name: '单用户每日任务数' })
    expect(tasksInput).toHaveValue(50)
    expect(within(aiTable()).getAllByText('代码默认').length).toBeGreaterThan(0)

    /* 编辑 → 校验 */
    await user.clear(tasksInput)
    await user.type(tasksInput, '40')
    await user.click(screen.getByRole('button', { name: /校验/ }))
    expect(await screen.findByText('校验通过,可以查看摘要并发布。')).toBeInTheDocument()
    expect(server.calls.some((call) => call.path === `${API_BASE}/admin/config/validate`)).toBe(true)

    /* 摘要弹窗:50 → 40 */
    await user.click(screen.getByRole('button', { name: '查看摘要并发布' }))
    const summary = await screen.findByRole('dialog', { name: '发布前确认变更摘要' })
    expect(within(summary).getByText('50')).toBeInTheDocument()
    expect(within(summary).getByText('40')).toBeInTheDocument()
    expect(within(summary).getByText(/进行中的任务不中途切换/)).toBeInTheDocument()

    /* 发布 → 生效:版本 1,来源已发布 */
    await user.click(within(summary).getByRole('button', { name: /确认发布/ }))
    expect(await screen.findByText(/已发布,配置版本 1/)).toBeInTheDocument()
    expect(screen.getByText('配置版本 1')).toBeInTheDocument()
    expect(within(aiTable()).getByRole('spinbutton', { name: '单用户每日任务数' })).toHaveValue(40)
    expect(within(aiTable()).getByText('后台已发布')).toBeInTheDocument()
    const patch = server.calls.find((call) => call.path === `${API_BASE}/admin/config` && call.method === 'PATCH')
    expect(patch?.body).toMatchObject({ expectedRevision: 0, changes: { 'ai.dailyMaxTasks': 40 } })
  })

  it('发布被 422 拒绝:按字段标错,表单保留;前端 JSON 解析错误先拦', async () => {
    await enterConfig()
    const user = userEvent.setup()

    const tasksInput = within(aiTable()).getByRole('spinbutton', { name: '单用户每日任务数' })
    await user.clear(tasksInput)
    await user.type(tasksInput, '9999')
    await user.click(screen.getByRole('button', { name: '查看摘要并发布' }))
    const summary = await screen.findByRole('dialog', { name: '发布前确认变更摘要' })
    await user.click(within(summary).getByRole('button', { name: /确认发布/ }))

    /* 422:字段错误展示 + 表单保留 + 提示 */
    expect(await screen.findByText('每日任务数需在 1-500 之间')).toBeInTheDocument()
    expect(screen.getByText(/表单内容已保留/)).toBeInTheDocument()
    expect(within(aiTable()).getByRole('spinbutton', { name: '单用户每日任务数' })).toHaveValue(9999)
    expect(screen.getByText('配置版本 0')).toBeInTheDocument()

    /* JSON 字段格式错误:不发给服务端,直接字段标错 */
    const poolEditor = within(screen.getByRole('table', { name: '奖励配置' })).getByRole('textbox', { name: '每日宝箱奖池' })
    await user.clear(poolEditor)
    /* user.type 会把 { 当按键描述符解析,直接 change 设值 */
    fireEvent.change(poolEditor, { target: { value: '{bad json' } })
    await user.click(screen.getByRole('button', { name: /校验/ }))
    expect(await screen.findByText('JSON 格式不正确')).toBeInTheDocument()
  })

  it('版本冲突 409:他人先发布后,本地发布被拒并提示刷新', async () => {
    await enterConfig()
    const user = userEvent.setup()

    /* 模拟另一个管理员直接发布(版本 0 → 1) */
    const res = await fetch(`${API_BASE}/admin/config`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ expectedRevision: 0, changes: { 'ai.maxRetries': 5 } }),
    })
    expect(res.status).toBe(200)

    /* 本页面仍拿着版本 0 发布 → 409 提示,草稿保留 */
    const retriesInput = within(aiTable()).getByRole('spinbutton', { name: '失败重试上限' })
    await user.clear(retriesInput)
    await user.type(retriesInput, '9')
    await user.click(screen.getByRole('button', { name: '查看摘要并发布' }))
    const summary = await screen.findByRole('dialog', { name: '发布前确认变更摘要' })
    await user.click(within(summary).getByRole('button', { name: /确认发布/ }))
    expect(await screen.findByText(/配置刚被其他人修改,请刷新后再改/)).toBeInTheDocument()
    expect(within(aiTable()).getByRole('spinbutton', { name: '失败重试上限' })).toHaveValue(9)
    /* 未静默覆盖:页面仍显示旧加载的版本号 */
    expect(screen.getByText('配置版本 0')).toBeInTheDocument()
  })

  it('密钥:设置后脱敏显示、不明文落页面;可清除;历史不含密钥', async () => {
    await enterConfig()
    const user = userEvent.setup()
    const kimiTable = screen.getByRole('table', { name: 'Kimi配置' })

    const keyInput = within(kimiTable).getByLabelText('Kimi API Key')
    await user.type(keyInput, 'sk-test-aaaabbbbccccddddeeee')
    /* 同时改一个非密钥字段,让历史表有行,以验证历史不含密钥行 */
    const modelInput = within(kimiTable).getByLabelText('文本模型')
    await user.clear(modelInput)
    await user.type(modelInput, 'kimi-k3-turbo')
    await user.click(screen.getByRole('button', { name: '查看摘要并发布' }))
    const summary = await screen.findByRole('dialog', { name: '发布前确认变更摘要' })
    expect(within(summary).getByText(/\(更新密钥\)/)).toBeInTheDocument()
    expect(within(summary).queryByText(/sk-test/)).toBeNull()
    await user.click(within(summary).getByRole('button', { name: /确认发布/ }))

    expect(await screen.findByText(/已发布,配置版本 1/)).toBeInTheDocument()
    expect(screen.queryByDisplayValue(/sk-test/)).toBeNull()
    expect(document.body.textContent).not.toContain('sk-test-aaaabbbbccccddddeeee')
    expect(within(kimiTable).getAllByText('后台已发布').length).toBeGreaterThan(0)

    /* 历史表有非密钥行,但不含密钥字段行 */
    const historyTable = screen.getByRole('table', { name: '配置历史' })
    expect(within(historyTable).getByText('文本模型')).toBeInTheDocument()
    expect(within(historyTable).queryByText('Kimi API Key')).toBeNull()
  })

  it('MiniMax 配置显示 Key 状态/来源/模型/地址，发布后不回显明文', async () => {
    await enterConfig()
    const user = userEvent.setup()
    const table = screen.getByRole('table', { name: 'MiniMax配置' })
    const keyInput = within(table).getByLabelText('MiniMax API Key')
    const modelInput = within(table).getByLabelText('图片模型')
    const baseUrlInput = within(table).getByLabelText('接口地址')
    expect(keyInput).toHaveAttribute('placeholder', '未配置,输入以设置')
    expect(modelInput).toHaveValue('image-01-live')
    expect(baseUrlInput).toHaveValue('https://api.minimaxi.com')

    const secret = 'minimax-secret-aaaabbbbcccc'
    await user.type(keyInput, secret)
    await user.clear(modelInput)
    await user.type(modelInput, 'image-01-live')
    await user.clear(baseUrlInput)
    await user.type(baseUrlInput, 'https://images.example.test')
    await user.click(screen.getByRole('button', { name: '查看摘要并发布' }))
    const summary = await screen.findByRole('dialog', { name: '发布前确认变更摘要' })
    expect(summary).not.toHaveTextContent(secret)
    await user.click(within(summary).getByRole('button', { name: /确认发布/ }))

    expect(await screen.findByText(/已发布,配置版本 1/)).toBeInTheDocument()
    expect(within(table).getByLabelText('MiniMax API Key')).toHaveAttribute('placeholder', '已配置(…cccc),输入以更新')
    expect(within(table).getByLabelText('MiniMax API Key')).toHaveValue('')
    expect(within(table).getByLabelText('图片模型')).toHaveValue('image-01-live')
    expect(within(table).getByLabelText('接口地址')).toHaveValue('https://images.example.test')
    expect(document.body.textContent).not.toContain(secret)
  })

  it('历史回滚:发布两版后回滚到 v1,值恢复且作为新版本发布', async () => {
    await enterConfig()
    const user = userEvent.setup()

    /* v1:每日任务 40 */
    let input = within(aiTable()).getByRole('spinbutton', { name: '单用户每日任务数' })
    await user.clear(input)
    await user.type(input, '40')
    await user.click(screen.getByRole('button', { name: '查看摘要并发布' }))
    await user.click(within(await screen.findByRole('dialog', { name: '发布前确认变更摘要' })).getByRole('button', { name: /确认发布/ }))
    await screen.findByText(/已发布,配置版本 1/)

    /* v2:每日任务 45 */
    input = within(aiTable()).getByRole('spinbutton', { name: '单用户每日任务数' })
    await user.clear(input)
    await user.type(input, '45')
    await user.click(screen.getByRole('button', { name: '查看摘要并发布' }))
    await user.click(within(await screen.findByRole('dialog', { name: '发布前确认变更摘要' })).getByRole('button', { name: /确认发布/ }))
    await screen.findByText(/已发布,配置版本 2/)

    /* 回滚到 v1 */
    await user.click(screen.getByRole('button', { name: '回滚到 v1' }))
    const ask = await screen.findByRole('alertdialog', { name: '回滚到版本 1' })
    expect(within(ask).getByText(/密钥不受影响/)).toBeInTheDocument()
    await user.click(within(ask).getByRole('button', { name: '确认回滚' }))
    expect(await screen.findByText(/已回滚到版本 1 的非密钥配置,并发布为版本 3/)).toBeInTheDocument()
    expect(within(aiTable()).getByRole('spinbutton', { name: '单用户每日任务数' })).toHaveValue(40)
  })

  it('测试 Kimi 连接:未配置 Key 显示失败原因;配置后显示成功', async () => {
    await enterConfig()
    const user = userEvent.setup()

    expect(screen.getByText(/连接测试会发起一次真实 Kimi 请求/)).toBeInTheDocument()
    expect(screen.getByText(/上游可能产生费用/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '测试 Kimi 连接' }))
    expect(await screen.findByText(/连接失败\(KIMI_UNAVAILABLE\)/)).toBeInTheDocument()

    /* 设置密钥后再测 → 成功 */
    await user.type(within(screen.getByRole('table', { name: 'Kimi配置' })).getByLabelText('Kimi API Key'), 'sk-test-aaaabbbbccccddddeeee')
    await user.click(screen.getByRole('button', { name: '查看摘要并发布' }))
    await user.click(within(await screen.findByRole('dialog', { name: '发布前确认变更摘要' })).getByRole('button', { name: /确认发布/ }))
    await screen.findByText(/已发布,配置版本 1/)
    await user.click(screen.getByRole('button', { name: '测试 Kimi 连接' }))
    expect(await screen.findByText(/连接成功:模型 kimi-k3/)).toBeInTheDocument()
  })

  it('配置页切换英文时翻译服务端配置标签、说明、值和密钥占位符', async () => {
    await enterConfig()
    const table = screen.getByRole('table', { name: 'AI 额度配置' })
    await act(async () => { await i18n.changeLanguage('en') })

    expect(screen.getByRole('heading', { name: 'Application configuration' })).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'AI quota configuration' })).toBeInTheDocument()
    expect(within(table).getByText('Daily tasks per learner')).toBeInTheDocument()
    expect(within(table).getAllByText('Code default').length).toBeGreaterThan(0)
    expect(within(screen.getByRole('table', { name: 'Kimi configuration' })).getByLabelText('Kimi API Key')).toHaveAttribute('placeholder', 'Not configured; enter to set')
    expect(screen.getByText('Configuration matches the published version')).toBeInTheDocument()
    expect(screen.getByText('The connection test makes a real Kimi request and may incur upstream charges. It does not change business data.')).toBeInTheDocument()
    expect(table.textContent).not.toMatch(/[\p{Script=Han}]/u)
  })

  it('P4c 替换 Kimi 密钥触发重认证:403 → 密码复验 → 自动重试发布成功', async () => {
    const server = await enterConfig()
    const user = userEvent.setup()
    const kimiTable = screen.getByRole('table', { name: 'Kimi配置' })

    /* 含 kimi.apiKey 的发布第一次被服务端 403 reauth-required 拦截(规格 §4.5 第 4 条) */
    let blocked = 0
    mockApiFetch((path, method, body, init) => {
      const changes = ((body?.changes ?? {}) as Record<string, unknown>)
      if (path === `${API_BASE}/admin/config` && method === 'PATCH' && 'kimi.apiKey' in changes && blocked === 0) {
        blocked += 1
        return new Response(JSON.stringify({ error: '这个操作需要重新验证密码', code: 'reauth-required' }),
          { status: 403, headers: { 'content-type': 'application/json' } })
      }
      return server.handler(path, method, body, init)
    })

    await user.type(within(kimiTable).getByLabelText('Kimi API Key'), 'sk-reauth-aaaabbbbcccc')
    await user.click(screen.getByRole('button', { name: '查看摘要并发布' }))
    await user.click(within(await screen.findByRole('dialog', { name: '发布前确认变更摘要' })).getByRole('button', { name: /确认发布/ }))

    /* 弹密码复验框;错密码留在弹窗提示;对密码复验后自动重试发布 */
    const dialog = await screen.findByRole('dialog', { name: '需要重新验证密码' })
    await user.type(within(dialog).getByLabelText('当前密码'), 'bad-pass')
    await user.click(within(dialog).getByRole('button', { name: '验证并继续' }))
    expect(await within(dialog).findByText('密码不正确')).toBeInTheDocument()

    await user.clear(within(dialog).getByLabelText('当前密码'))
    await user.type(within(dialog).getByLabelText('当前密码'), 'admin')
    await user.click(within(dialog).getByRole('button', { name: '验证并继续' }))

    expect(await screen.findByText(/已发布,配置版本 1/)).toBeInTheDocument()
    expect(blocked).toBe(1)
  })
})
