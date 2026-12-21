import React from 'react'
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AdminApp } from './components/admin/AdminApp'
import { beginSession } from './domain/accounts'
import { clearLocalData } from './lib/db'
import { resetProgressSyncState } from './lib/api/progressSync'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from './test/mockAuth'

/* P5c 受控运维(规格 §4.4):AI 暂停/维护模式/清理两态/备份下载/只读环境块。
   全部走 mock 服务端真实状态流转,不伪造。 */
describe('P5c 后台系统页 · 受控运维 /admin/system', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    resetProgressSyncState()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  async function enterSystem() {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    beginSession('admin')
    window.history.pushState(null, '', '/admin/system')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '系统状态' })
    await screen.findByText('运维操作')
    return server
  }

  it('渲染运维开关状态与只读环境块', async () => {
    await enterSystem()
    expect(screen.getByText('AI 消费').parentElement?.textContent).toContain('运行中')
    expect(screen.getByText('维护模式').parentElement?.textContent).toContain('正常服务')
    /* 只读环境块:备份目录/HTTPS 标注/主密钥可用性 */
    expect(screen.getByText('/mock/backups')).toBeInTheDocument()
    expect(screen.getByText(/HTTPS 在 nginx 层终止/)).toBeInTheDocument()
    const minimaxInfo = screen.getByText(/MiniMax 上游/).closest('li')!
    expect(minimaxInfo).toHaveTextContent('未配置')
    expect(minimaxInfo).toHaveTextContent('image-01-live')
    expect(minimaxInfo).toHaveTextContent('https://api.minimaxi.com')
    expect(screen.getByText(/配置主密钥/).parentElement?.textContent).toContain('可用')
  })

  it('如实显示 MiniMax 配置来源、模型、地址与 24h 成功失败，页面不含 Key', async () => {
    const server = createMockPracticeServer()
    server.setAdminMinimaxEnvKey('minimax-secret-env-value')
    server.seedAdminKimiCall({ provider: 'minimax', status: 'succeeded' })
    server.seedAdminKimiCall({ provider: 'minimax', status: 'failed', errorCode: 'MINIMAX_UNAVAILABLE', errorMessage: '上游不可用' })
    mockApiFetch(server.handler)
    beginSession('admin')
    window.history.pushState(null, '', '/admin/system')
    render(<AdminApp />)
    await screen.findByText('运维操作')

    const service = screen.getByText('MiniMax 图片').parentElement!
    expect(service).toHaveTextContent('已配置')
    expect(service).toHaveTextContent('image-01-live')
    expect(service).toHaveTextContent('环境变量')
    const health = screen.getByText('24h MiniMax 调用').parentElement!
    expect(health).toHaveTextContent('2 次')
    expect(health).toHaveTextContent('成功 1 次')
    expect(health).toHaveTextContent('失败 1 次')
    const upstream = screen.getByText(/MiniMax 上游/).closest('li')!
    expect(upstream).toHaveTextContent('Key 来源 环境变量')
    expect(upstream).toHaveTextContent('https://api.minimaxi.com')
    expect(document.body.textContent).not.toContain('minimax-secret-env-value')

    const user = userEvent.setup()
    await user.selectOptions(screen.getByLabelText('筛选调用供应商'), 'minimax')
    const table = await screen.findByRole('table', { name: 'MiniMax 调用记录' })
    expect(within(table).getAllByRole('row')).toHaveLength(3)
    expect(within(table).getByText('已完成')).toBeInTheDocument()
    expect(within(table).getByText('失败')).toBeInTheDocument()
  })

  it('暂停 AI 消费后按钮翻转为「恢复 AI 消费」,恢复后回到「运行中」', async () => {
    await enterSystem()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '暂停 AI 消费' }))
    const ask = await screen.findByRole('alertdialog', { name: '暂停 AI 消费' })
    expect(within(ask).getByText(/视频点评与素材生成任务会保持排队/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认暂停' })).toBeInTheDocument()
    await user.click(within(ask).getByRole('button', { name: '确认暂停' }))
    expect(await screen.findByRole('status')).toHaveTextContent('AI 消费已暂停')
    expect(screen.getByRole('button', { name: '恢复 AI 消费' })).toBeInTheDocument()
    expect(screen.getByText('AI 消费').parentElement?.textContent).toContain('已暂停')

    await user.click(screen.getByRole('button', { name: '恢复 AI 消费' }))
    expect(await screen.findByText('AI 消费已恢复，排队任务将继续执行。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '暂停 AI 消费' })).toBeInTheDocument()
  })

  it('开启维护模式需二次确认;确认后状态翻转为「维护中」', async () => {
    await enterSystem()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '开启维护模式' }))
    expect(await screen.findByRole('alertdialog')).toHaveTextContent('所有学员和老师将立即无法使用')
    await user.click(screen.getByRole('button', { name: '确认开启' }))
    expect(await screen.findByRole('status')).toHaveTextContent('维护模式已开启')
    expect(screen.getByRole('button', { name: '关闭维护模式' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '关闭维护模式' }))
    expect(await screen.findByRole('status')).toHaveTextContent('维护模式已关闭')
    expect(screen.getByRole('button', { name: '开启维护模式' })).toBeInTheDocument()
  })

  it('清理:先预览再输入 CLEAN 执行,执行后展示实际释放空间', async () => {
    await enterSystem()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '预览清理' }))
    /* 预览结果 + 执行入口出现 */
    expect(await screen.findByText(/预览：将清理 2 条过期记录/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '执行清理…' }))
    const dialog = await screen.findByRole('alertdialog')
    expect(dialog).toHaveTextContent('评语文案（AI 评语与老师评语）永久保留')
    /* 未输入 CLEAN 时确认不可用 */
    expect(screen.getByRole('button', { name: '确认清理' })).toBeDisabled()
    await user.type(screen.getByLabelText('输入 CLEAN 确认清理'), 'CLEAN')
    await user.click(screen.getByRole('button', { name: '确认清理' }))
    expect(await screen.findByRole('status')).toHaveTextContent('清理完成：删除 2 条过期记录、1 个孤儿文件')
  })

  it('备份列表提供下载按钮,点击触发授权下载', async () => {
    const server = await enterSystem()
    const user = userEvent.setup()
    /* 先造一条备份 */
    await user.click(screen.getByRole('button', { name: '新建备份' }))
    expect(await screen.findByRole('status')).toHaveTextContent('已创建备份')
    /* jsdom 没有 createObjectURL:打桩后验证下载流程跑通并审计 */
    const createObjectURL = vi.fn(() => 'blob:mock')
    const revokeObjectURL = vi.fn()
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true })
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true })
    await user.click(screen.getByRole('button', { name: '下载' }))
    expect(await screen.findByRole('status')).toHaveTextContent('备份已开始下载')
    expect(createObjectURL).toHaveBeenCalled()
    expect(server.state.adminAudit.some((row) => row.action === 'admin.backup-download')).toBe(true)
  })

  /* 原型(练吉他-管理系统-桌面):备份列表 = 名称/类型/创建时间/大小/状态 + 下载/恢复 + 新建备份 */
  it('备份列表:列齐全(名称/类型/创建时间/大小/操作人/状态),新建备份落表为「可用」', async () => {
    await enterSystem()
    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '新建备份' }))
    expect(await screen.findByRole('status')).toHaveTextContent('已创建备份 mock-1.sqlite')
    const table = screen.getByRole('table', { name: '备份列表' })
    expect(within(table).getAllByRole('columnheader').map((th) => th.textContent))
      .toEqual(['备份名称', '类型', '创建时间', '大小', '操作人', '状态', '操作'])
    expect(within(table).getByText('mock-1.sqlite')).toBeInTheDocument()
    expect(within(table).getByText('手动备份')).toBeInTheDocument()
    expect(within(table).getByText('可用')).toBeInTheDocument()
  })

  /* 原型(练吉他-管理系统-桌面)中部两卡:磁盘使用 donut + 任务服务概览 4 卡,全部实测 */
  it('磁盘使用 donut 与任务服务概览 4 卡:全部来自实测端点', async () => {
    await enterSystem()
    /* donut:statfs 实测(mock:总量 500GB · 可用 160GB → 68%) */
    const diskCard = await screen.findByRole('region', { name: '磁盘使用情况' })
    expect(within(diskCard).getByRole('img', { name: '磁盘已使用 68%' })).toBeInTheDocument()
    expect(within(diskCard).getByText('465.66 GB')).toBeInTheDocument()
    expect(within(diskCard).getByText('可用')).toBeInTheDocument()
    expect(within(diskCard).getByText('备份目录')).toBeInTheDocument()

    const svc = await screen.findByRole('region', { name: '任务服务概览' })
    expect(within(svc).getByText('AI 任务队列')).toBeInTheDocument()
    expect(within(svc).getByText('素材任务')).toBeInTheDocument()
    expect(within(svc).getByText('视频点评')).toBeInTheDocument()
    expect(within(svc).getByText('备份状态')).toBeInTheDocument()
    expect(within(svc).getByText('还没有备份')).toBeInTheDocument()
  })

  it('磁盘端点失败:donut 卡如实降级,不拖垮系统页其它模块', async () => {
    const server = createMockPracticeServer()
    mockApiFetch((path, method, body, init) => {
      if (path.startsWith('/api/v1/admin/system/disk')) return new Response('boom', { status: 500 })
      return server.handler(path, method, body, init)
    })
    beginSession('admin')
    window.history.pushState(null, '', '/admin/system')
    render(<AdminApp />)
    await screen.findByText('运维操作')
    expect(await screen.findByText('磁盘用量读取失败，请点上方「立即检测」重试。')).toBeInTheDocument()
    /* 任务服务概览走独立端点,不受影响 */
    expect(await screen.findByText('AI 任务队列')).toBeInTheDocument()
  })

  it('P5c-3 审计分页:翻页、总数与动作筛选', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    /* 25 条审计:13 条 admin.cleanup + 12 条 admin.ai-pause */
    for (let i = 0; i < 25; i += 1) {
      server.state.adminAudit.push({
        id: `audit-${String(i).padStart(3, '0')}`,
        action: i % 2 === 0 ? 'admin.cleanup' : 'admin.ai-pause',
        targetUserId: null,
        payload: { i },
        createdAt: new Date(Date.parse('2026-09-15T00:00:00Z') + i * 1000).toISOString(),
        actorUsername: 'ken',
      })
    }
    beginSession('admin')
    window.history.pushState(null, '', '/admin/audit')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '操作审计' })
    /* 第 1 页:20 条,共 25 条 */
    expect(await screen.findByText(/第 1 页 · 共 25 条/)).toBeInTheDocument()
    expect(screen.getAllByRole('row').length - 1).toBe(20)

    const user = userEvent.setup()
    await user.click(screen.getByRole('button', { name: '下一页' }))
    expect(await screen.findByText(/第 2 页 · 共 25 条/)).toBeInTheDocument()
    expect(screen.getAllByRole('row').length - 1).toBe(5)
    expect(screen.getByRole('button', { name: '下一页' })).toBeDisabled()
    await user.click(screen.getByRole('button', { name: '上一页' }))
    expect(await screen.findByText(/第 1 页 · 共 25 条/)).toBeInTheDocument()

    /* 动作筛选:cleanup → 13 条 */
    await user.type(screen.getByLabelText('按动作筛选审计日志'), 'cleanup')
    await user.click(screen.getByRole('button', { name: '筛选' }))
    expect(await screen.findByText(/第 1 页 · 共 13 条/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(await screen.findByText(/第 1 页 · 共 25 条/)).toBeInTheDocument()
  })

  it('审计四维筛选:日期范围/操作者/操作类型/结果 + 动作分类 chip 与成功失败徽章', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    /* 两名操作者、跨日期、含失败动作(comic.script-failed 计为失败) */
    server.state.adminAudit.push(
      { id: 'a-1', action: 'admin.cleanup', targetUserId: null, payload: {}, createdAt: '2026-09-10T08:00:00.000Z', actorUsername: 'ken', actorUserId: 'u-ken', actorDisplayName: '阿肯' },
      { id: 'a-2', action: 'admin.ai-pause', targetUserId: null, payload: {}, createdAt: '2026-09-15T08:00:00.000Z', actorUsername: 'ken', actorUserId: 'u-ken', actorDisplayName: '阿肯' },
      { id: 'a-3', action: 'comic.script-failed', targetUserId: null, payload: { code: 'COMIC_TOPIC_MISSING' }, createdAt: '2026-09-20T08:00:00.000Z', actorUsername: 'teacher-li', actorUserId: 'u-li', actorDisplayName: '李老师' },
      { id: 'a-4', action: 'admin.user-status:disabled', targetUserId: 'u-x', payload: {}, createdAt: '2026-09-25T08:00:00.000Z', actorUsername: 'teacher-li', actorUserId: 'u-li', actorDisplayName: '李老师' },
    )
    beginSession('admin')
    window.history.pushState(null, '', '/admin/audit')
    render(<AdminApp />)
    await screen.findByRole('heading', { name: '操作审计' })
    expect(await screen.findByText(/第 1 页 · 共 4 条/)).toBeInTheDocument()

    /* 四维筛选控件 + 关键字输入都在 */
    screen.getByLabelText('审计起始日期')
    screen.getByLabelText('审计截止日期')
    screen.getByLabelText('按操作者筛选审计日志')
    screen.getByLabelText('按操作类型筛选审计日志')
    screen.getByLabelText('按结果筛选审计日志')
    screen.getByLabelText('按动作筛选审计日志')

    /* 操作人列显示显示名;动作列为中文分类 chip;结果列为成功/失败徽章 */
    const table = screen.getByRole('table', { name: '审计日志' })
    expect(within(table).getAllByText('阿肯')).toHaveLength(2)
    expect(within(table).getAllByText('李老师')).toHaveLength(2)
    expect(within(table).getByText('清理过期媒体')).toHaveClass('admin-chip', 'admin-chip-system')
    expect(within(table).getByText('漫画脚本生成失败')).toHaveClass('admin-chip', 'admin-chip-content')
    expect(within(table).getByText('停用账号')).toHaveClass('admin-chip', 'admin-chip-account')
    expect(within(table).getAllByText('成功')).toHaveLength(3)
    expect(within(table).getAllByText('失败')).toHaveLength(1)

    const user = userEvent.setup()
    /* 结果=失败 → 只剩漫画失败一条,分页行出现筛选摘要 */
    await user.selectOptions(screen.getByLabelText('按结果筛选审计日志'), 'failed')
    await user.click(screen.getByRole('button', { name: '筛选' }))
    expect(await screen.findByText(/第 1 页 · 共 1 条/)).toBeInTheDocument()
    expect(screen.getByText(/筛选：失败/)).toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: '审计日志' })).getByText('漫画脚本生成失败')).toBeInTheDocument()

    /* 组合:操作者=阿肯 + 日期范围 09-12~09-30 → 只剩 a-2 */
    await user.selectOptions(screen.getByLabelText('按结果筛选审计日志'), '')
    await user.selectOptions(screen.getByLabelText('按操作者筛选审计日志'), 'u-ken')
    fireEvent.change(screen.getByLabelText('审计起始日期'), { target: { value: '2026-09-12' } })
    fireEvent.change(screen.getByLabelText('审计截止日期'), { target: { value: '2026-09-30' } })
    await user.click(screen.getByRole('button', { name: '筛选' }))
    expect(await screen.findByText(/第 1 页 · 共 1 条/)).toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: '审计日志' })).getByText('暂停 AI 消费')).toBeInTheDocument()

    /* 操作类型=清理过期媒体(其余维度清空)→ a-1 */
    await user.selectOptions(screen.getByLabelText('按操作者筛选审计日志'), '')
    fireEvent.change(screen.getByLabelText('审计起始日期'), { target: { value: '' } })
    fireEvent.change(screen.getByLabelText('审计截止日期'), { target: { value: '' } })
    await user.selectOptions(screen.getByLabelText('按操作类型筛选审计日志'), 'admin.cleanup')
    await user.click(screen.getByRole('button', { name: '筛选' }))
    expect(await screen.findByText(/第 1 页 · 共 1 条/)).toBeInTheDocument()
    expect(within(screen.getByRole('table', { name: '审计日志' })).getByText('清理过期媒体')).toBeInTheDocument()

    /* 清除筛选 → 回到 4 条 */
    await user.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(await screen.findByText(/第 1 页 · 共 4 条/)).toBeInTheDocument()
  })
})
