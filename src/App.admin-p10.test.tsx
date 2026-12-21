import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { AdminApp } from './components/admin/AdminApp'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { API_BASE } from './lib/api/client'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'

/* P10 管理后台四页(账号管理/素材任务/奖励积分/审计系统)与服务端契约的集成测试。
   服务端由 test/mockPracticeServer.ts 内存模拟(契约对齐 server/routes-admin.mjs +
   routes-admin-p10.mjs);后台验收使用独立 admin/admin，会话用户 id 规则 mock-<username>。 */
describe('P10 管理后台四页', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  /** P2:直达独立后台 /admin/users(学员端内嵌入口已移除,见 AdminApp.test.tsx 的路由/权限用例)。 */
  async function enterAdmin(_user: ReturnType<typeof userEvent.setup>) {
    window.history.pushState(null, '', '/admin/users')
    render(<AdminApp />)
    const table = await screen.findByRole('table', { name: '账号列表' })
    /* 等数据行出现(空表壳会先渲染,role 查询会提前 resolve) */
    await within(table).findByText('ken')
  }

  const usersTable = () => screen.getByRole('table', { name: '账号列表' })
  const rowOf = (table: HTMLElement, text: string) => within(table).getByText(text).closest('tr')!
  /* 次要操作(角色/会话/归档/恢复周期)已收进行内「更多」弹层:先开弹层再点动作 */
  const openMore = async (user: ReturnType<typeof userEvent.setup>, rowText: string) => {
    await user.click(within(rowOf(usersTable(), rowText)).getByRole('button', { name: '更多' }))
    return screen.findByRole('dialog', { name: `更多操作：${rowText}` })
  }

  it('账号管理:列表渲染多角色徽标,停用二次确认,自己行不渲染停用/删除', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('admin')
    const user = userEvent.setup()
    await enterAdmin(user)

    /* 列表:四账号，独立 admin 当前登录；Ken 的多角色资料仍可管理。 */
    const table = await usersTable()
    const adminRow = rowOf(table, 'admin')
    expect(within(adminRow).getByText('系统管理员')).toBeInTheDocument()
    expect(within(adminRow).getByText('管理员')).toBeInTheDocument()
    expect(within(adminRow).getByText('当前登录')).toBeInTheDocument()
    expect(within(adminRow).getByText('正常')).toBeInTheDocument()
    expect(within(adminRow).queryByRole('button', { name: '停用' })).not.toBeInTheDocument()
    expect(within(adminRow).queryByRole('button', { name: '删除' })).not.toBeInTheDocument()
    const kenRow = rowOf(table, 'ken')
    expect(within(kenRow).getByText('学员')).toBeInTheDocument()
    expect(within(kenRow).getByText('管理员')).toBeInTheDocument()
    expect(within(kenRow).getByText('正常')).toBeInTheDocument()

    /* 停用:二次确认;确认前与取消后都不发请求 */
    const laoshiRow = rowOf(table, 'laoshi')
    await user.click(within(laoshiRow).getByRole('button', { name: '停用' }))
    const ask = await screen.findByRole('alertdialog', { name: '停用账号 laoshi' })
    expect(within(ask).getByText(/停用后该账号立即无法登录/)).toBeInTheDocument()
    expect(server.calls.some((call) => call.path.includes('/admin/users/mock-laoshi/status'))).toBe(false)
    await user.click(within(ask).getByRole('button', { name: '取消' }))
    expect(server.calls.some((call) => call.path.includes('/admin/users/mock-laoshi/status'))).toBe(false)

    await user.click(within(rowOf(usersTable(), 'laoshi')).getByRole('button', { name: '停用' }))
    const askAgain = await screen.findByRole('alertdialog', { name: '停用账号 laoshi' })
    await user.click(within(askAgain).getByRole('button', { name: '确认停用' }))
    expect(await screen.findByText('已停用账号 laoshi。')).toBeInTheDocument()
    expect(await within(usersTable()).findByText('已停用')).toBeInTheDocument()
    const patch = server.calls.find((call) => call.path === `${API_BASE}/admin/users/mock-laoshi/status` && call.method === 'PATCH')
    expect(patch?.body.status).toBe('disabled')
    expect(patch?.idempotencyKey).toBeTruthy()
  })

  it('素材任务:状态筛选 + 失败重试 + 运行中取消 + 额度编辑保存', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('admin')
    const failedTask = server.seedAdminAssetTask({ username: 'test', kind: 'equipment', variant: 'frame-1', status: 'failed', errorCode: 'upstream', errorMessage: '模型超时', promptTokens: 100, completionTokens: 50, durationMs: 2300 })
    const runningTask = server.seedAdminAssetTask({ username: 'ken', kind: 'character-base', variant: 'fox', status: 'running' })
    const user = userEvent.setup()
    await enterAdmin(user)
    await user.click(screen.getByRole('button', { name: '素材任务' }))

    const tasksTable = () => screen.getByRole('table', { name: '素材任务列表' })
    await within(await tasksTable()).findByText('frame-1')
    expect(within(tasksTable()).getByText('fox')).toBeInTheDocument()
    /* model / tokens(提示/补全/合计) / 耗时 / 失败原因 */
    expect(within(tasksTable()).getAllByText('kimi-k2-test').length).toBeGreaterThan(0)
    expect(within(tasksTable()).getByText('100 / 50 / 150')).toBeInTheDocument()
    expect(within(tasksTable()).getByText('2.3 秒')).toBeInTheDocument()
    expect(within(tasksTable()).getByText(/模型超时/)).toBeInTheDocument()

    /* 按状态筛选(走服务端 ?status=):failed 只剩失败行 */
    await user.selectOptions(screen.getByRole('combobox', { name: '按状态筛选' }), 'failed')
    await within(tasksTable()).findByText('frame-1')
    expect(within(tasksTable()).queryByText('fox')).not.toBeInTheDocument()
    const filtered = server.calls.filter((call) => call.path === `${API_BASE}/admin/assets/tasks?status=failed`)
    expect(filtered.length).toBeGreaterThan(0)

    /* 失败 → 重试(回 pending);failed 行没有取消按钮 */
    const failedRow = rowOf(tasksTable(), 'frame-1')
    expect(within(failedRow).queryByRole('button', { name: '取消' })).not.toBeInTheDocument()
    await user.click(within(failedRow).getByRole('button', { name: '重试' }))
    expect(await screen.findByText(/已把任务重新排队/)).toBeInTheDocument()
    expect(server.state.adminAssetTasks.get(failedTask.id)?.status).toBe('pending')

    /* 切回全部:running 行可取消 */
    await user.selectOptions(screen.getByRole('combobox', { name: '按状态筛选' }), '')
    const runningRow = rowOf(await tasksTable(), 'fox')
    await user.click(within(runningRow).getByRole('button', { name: '取消' }))
    expect(await screen.findByText(/已取消任务/)).toBeInTheDocument()
    expect(server.state.adminAssetTasks.get(runningTask.id)?.status).toBe('cancelled')

    /* 生成预算卡片:五项额度展示,编辑并保存 */
    expect(screen.getByText('月度 Token 预算')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '编辑额度' }))
    const input = screen.getByRole('spinbutton', { name: '每日任务上限' })
    await user.clear(input)
    await user.type(input, '30')
    await user.click(screen.getByRole('button', { name: '保存额度' }))
    expect(await screen.findByText('生成额度已保存。')).toBeInTheDocument()
    const put = server.calls.find((call) => call.path === `${API_BASE}/admin/generation-limits` && call.method === 'PUT')
    expect(put?.body.dailyMaxTasks).toBe(30)
  })

  it('素材任务为空时显示带正式插画的引导，不留下单行占位文字', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('admin')
    const user = userEvent.setup()
    await enterAdmin(user)
    await user.click(screen.getByRole('button', { name: '素材任务' }))

    const emptyState = await screen.findByRole('status', { name: '素材任务空状态' })
    expect(within(emptyState).getByText('还没有素材任务')).toBeInTheDocument()
    expect(emptyState.querySelector('img')).toHaveAttribute(
      'src',
      '/assets/generated/admin-assets-empty-20260920-v1.png',
    )
    expect(screen.queryByText('没有符合条件的素材任务。')).not.toBeInTheDocument()
  })

  it('奖励积分:选用户分节渲染,兑换状态机流转(非法不渲染),退款二次确认,补偿积分', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('admin')
    server.seedAdminRedemption('test', { itemId: 'gift-milk-tea', name: '果汁', points: 50, status: 'pending' })
    server.seedAdminLedger('test', { type: 'checkin', amount: 20 })
    server.seedAdminChest('test', { status: 'opened', reward: { kind: 'points', name: '星星积分', amount: 15 } })
    server.seedAdminInventory('test', 'frame-1', '相框')
    const user = userEvent.setup()
    await enterAdmin(user)
    await user.click(screen.getByRole('button', { name: '奖励' }))

    /* 搜索选择器选用户 → 五个分节渲染 */
    await user.type(screen.getByRole('searchbox', { name: '搜索用户' }), 'test')
    await user.click(await screen.findByRole('button', { name: /test（测试学员）/ }))
    expect(await screen.findByRole('heading', { name: '积分流水' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: /兑换记录/ })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '宝箱记录' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '商城购买' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '库存' })).toBeInTheDocument()
    expect(screen.getByText('相框')).toBeInTheDocument()

    const redemptionsTable = () => screen.getByRole('table', { name: '兑换记录' })
    await within(redemptionsTable()).findByText('果汁')
    expect(within(redemptionsTable()).getByText('待审批')).toBeInTheDocument()
    /* pending:批准/取消/退款;发放(非法)不渲染 */
    expect(within(redemptionsTable()).getByRole('button', { name: '批准' })).toBeInTheDocument()
    expect(within(redemptionsTable()).queryByRole('button', { name: '发放' })).not.toBeInTheDocument()

    /* pending → approved(礼品发放操作流第一步) */
    await user.click(within(redemptionsTable()).getByRole('button', { name: '批准' }))
    await within(redemptionsTable()).findByText('已批准')
    expect(within(redemptionsTable()).queryByRole('button', { name: '批准' })).not.toBeInTheDocument()
    expect(within(redemptionsTable()).getByRole('button', { name: '发放' })).toBeInTheDocument()
    let transition = server.calls.find((call) => call.path.includes('/transition') && call.method === 'POST')
    expect(transition?.body.to).toBe('approved')

    /* approved → fulfilled */
    await user.click(within(redemptionsTable()).getByRole('button', { name: '发放' }))
    await within(redemptionsTable()).findByText('已发放')
    /* fulfilled 后无任何操作按钮 */
    expect(within(rowOf(redemptionsTable(), '果汁')).queryByRole('button')).not.toBeInTheDocument()
    transition = server.calls.filter((call) => call.path.includes('/transition')).at(-1)
    expect(transition?.body.to).toBe('fulfilled')

    /* 退款:新 seed 一笔 approved,退款需二次确认,确认前不发请求 */
    server.seedAdminRedemption('test', { itemId: 'gift-book', name: '绘本', points: 80, status: 'approved' })
    await user.click(screen.getByRole('button', { name: '换一个' }))
    await user.type(screen.getByRole('searchbox', { name: '搜索用户' }), 'test')
    await user.click(await screen.findByRole('button', { name: /test（测试学员）/ }))
    await within(redemptionsTable()).findByText('绘本')
    const bookRow = rowOf(redemptionsTable(), '绘本')
    await user.click(within(bookRow).getByRole('button', { name: '退款' }))
    const refundAsk = await screen.findByRole('alertdialog', { name: '退款:绘本' })
    expect(server.calls.some((call) => call.path.includes('/refund'))).toBe(false)
    await user.click(within(refundAsk).getByRole('button', { name: '确认退款' }))
    expect(await screen.findByText(/已退款 80 积分/)).toBeInTheDocument()
    await within(redemptionsTable()).findByText('已退款')
    /* 退款写回积分流水(reference 防重由服务端负责,mock 校验口径) */
    expect(server.calls.find((call) => call.path.includes('/refund'))?.idempotencyKey).toBeTruthy()

    /* 补偿积分:金额+事由必填 */
    await user.type(screen.getByRole('spinbutton', { name: '补偿金额' }), '20')
    await user.type(screen.getByRole('textbox', { name: '补偿事由' }), '活动补偿')
    await user.click(screen.getByRole('button', { name: '补偿积分' }))
    expect(await screen.findByText(/已补偿 test 20 积分/)).toBeInTheDocument()
    const compensate = server.calls.find((call) => call.path === `${API_BASE}/admin/rewards/compensate`)
    expect(compensate?.body).toMatchObject({ userId: 'mock-test', amount: 20, reason: '活动补偿' })
  })

  it('审计系统:供应商调用分开、备份恢复(RESTORE 二次确认+安全快照文案)、Key 脱敏配置', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('admin')
    server.seedAdminKimiCall({ username: 'test', status: 'failed', errorCode: 'rate-limit', errorMessage: 'Too Many Requests' })
    server.seedAdminKimiCall({ username: 'test', provider: 'minimax', model: 'image-01', totalTokens: 0 })
    const user = userEvent.setup()
    await enterAdmin(user)
    await user.click(screen.getByRole('button', { name: '系统' }))

    /* 系统健康卡(「正常」限定在健康卡内查找——服务概览卡也有同名徽章) */
    const healthSection = screen.getByRole('heading', { name: '系统健康' }).closest('section')!
    expect(await within(healthSection).findByText('正常')).toBeInTheDocument()
    expect(screen.getByText('24h Kimi 调用')).toBeInTheDocument()
    expect(screen.getByText('24h MiniMax 调用')).toBeInTheDocument()
    expect(screen.getByText('失败 1 次')).toBeInTheDocument()
    expect(screen.getByText('供应商调用审计（兼容表 kimi_calls）')).toBeInTheDocument()

    /* Kimi 默认口径:状态筛选 + 错误码/错误信息 */
    await user.selectOptions(screen.getByRole('combobox', { name: '筛选调用状态' }), 'failed')
    const callsTable = await screen.findByRole('table', { name: 'Kimi 调用记录' })
    expect(await within(callsTable).findByText(/rate-limit：Too Many Requests/)).toBeInTheDocument()

    /* 切到 MiniMax 后独立查询、独立命名，不混进 Kimi 记录 */
    await user.selectOptions(screen.getByRole('combobox', { name: '筛选调用供应商' }), 'minimax')
    const minimaxTable = await screen.findByRole('table', { name: 'MiniMax 调用记录' })
    expect(await within(minimaxTable).findByText('image-01')).toBeInTheDocument()

    /* 备份 → 恢复:输入 RESTORE 才能确认;提示恢复前自动安全快照 */
    await user.click(screen.getByRole('button', { name: '新建备份' }))
    expect(await screen.findByText(/已创建备份/)).toBeInTheDocument()
    const backupsTable = () => screen.getByRole('table', { name: '备份列表' })
    await user.click(within(backupsTable()).getAllByRole('button', { name: '恢复' })[0])
    const restoreAsk = await screen.findByRole('alertdialog', { name: /恢复到/ })
    expect(within(restoreAsk).getByText(/恢复前服务端会自动创建/)).toBeInTheDocument()
    const confirmRestore = within(restoreAsk).getByRole('button', { name: '确认恢复' })
    expect(confirmRestore).toBeDisabled()
    await user.type(within(restoreAsk).getByRole('textbox', { name: '输入 RESTORE 确认恢复' }), 'RESTORE')
    expect(confirmRestore).toBeEnabled()
    await user.click(confirmRestore)
    expect(await screen.findByText(/恢复前已自动创建安全快照/)).toBeInTheDocument()
    expect(await within(backupsTable()).findByText('恢复前安全快照')).toBeInTheDocument()
    expect(server.calls.find((call) => call.path === `${API_BASE}/admin/system/restore`)?.body.confirm).toBe('RESTORE')

    /* 审计日志(/admin/audit):刷新后能看到备份/恢复动作的中文标签 */
    await user.click(screen.getByRole('button', { name: '审计' }))
    await user.click(await screen.findByRole('button', { name: '刷新日志' }))
    const auditTable = await screen.findByRole('table', { name: '审计日志' })
    expect(await within(auditTable).findByText('创建数据库备份')).toBeInTheDocument()
    expect(within(auditTable).getByText('从备份恢复')).toBeInTheDocument()

    /* 配置写入统一在 /admin/config；系统页只读展示上游来源，不重复提供 Key 写入口。 */
    await user.click(screen.getByRole('button', { name: '系统' }))
    expect(await screen.findByText(/MiniMax 上游/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '设置 Key' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '更新 Key' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除配置' })).not.toBeInTheDocument()
  })

  it('Kimi Key 由服务器环境变量配置时只读展示', async () => {
    const server = createMockPracticeServer()
    server.setAdminKimiEnvKey('sk-env-000011112222abcd')
    mockApiFetch(server.handler)
    beginSession('admin')
    const user = userEvent.setup()
    await enterAdmin(user)
    await user.click(screen.getByRole('button', { name: '系统' }))

    expect(await screen.findByText(/MiniMax 上游/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '设置 Key' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '更新 Key' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '删除配置' })).not.toBeInTheDocument()
  })

  it('归档周期:二次确认展示影响范围,归档→恢复,超期 410 诚实提示', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('admin')
    server.seedAdminCycleData('test', { checkins: 3, practiceSessions: 2, pointLedger: 4, chests: 1 })
    const user = userEvent.setup()
    await enterAdmin(user)

    /* 归档:二次确认弹窗展示将归档的范围与影响,确认前不发请求(归档入口已收进「更多」弹层) */
    await user.click(within(await openMore(user, 'test')).getByRole('button', { name: '归档旧周期' }))
    const archiveAsk = await screen.findByRole('alertdialog', { name: '归档旧周期：test' })
    expect(within(archiveAsk).getByText(/打卡记录、练习会话、积分流水、宝箱记录/)).toBeInTheDocument()
    expect(within(archiveAsk).getByText(/30 天内/)).toBeInTheDocument()
    expect(server.calls.some((call) => call.path.includes('/archive-cycle'))).toBe(false)
    await user.click(within(archiveAsk).getByRole('button', { name: '确认归档并新建周期' }))
    expect(await screen.findByText(/已归档 test 的第 1 个周期（打卡 3 条 \/ 会话 2 条 \/ 积分流水 4 条 \/ 宝箱 1 条）/)).toBeInTheDocument()

    /* 恢复上一周期:二次确认后写回 */
    await user.click(within(await openMore(user, 'test')).getByRole('button', { name: '恢复上一周期' }))
    const restoreAsk = await screen.findByRole('alertdialog', { name: '恢复上一周期：test' })
    await user.click(within(restoreAsk).getByRole('button', { name: '确认恢复上一周期' }))
    expect(await screen.findByText('已恢复 test 的第 1 个归档周期。')).toBeInTheDocument()

    /* 超期 410:归档新周期后把恢复期限改到过去,恢复应诚实报错 */
    server.seedAdminCycleData('test', { checkins: 1 })
    await user.click(within(await openMore(user, 'test')).getByRole('button', { name: '归档旧周期' }))
    const archiveAsk2 = await screen.findByRole('alertdialog', { name: '归档旧周期：test' })
    await user.click(within(archiveAsk2).getByRole('button', { name: '确认归档并新建周期' }))
    expect(await screen.findByText(/已归档 test 的第 2 个周期/)).toBeInTheDocument()
    const cycle = server.state.adminCycles.get('mock-test')!.at(-1)!
    cycle.restoreDeadline = '2020-01-01T00:00:00.000Z'
    await user.click(within(await openMore(user, 'test')).getByRole('button', { name: '恢复上一周期' }))
    const restoreAsk2 = await screen.findByRole('alertdialog', { name: '恢复上一周期：test' })
    await user.click(within(restoreAsk2).getByRole('button', { name: '确认恢复上一周期' }))
    expect(await screen.findByText('归档已超过 30 天恢复期限，无法恢复')).toBeInTheDocument()
  })
})
