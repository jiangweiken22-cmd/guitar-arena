import React from 'react'
import { cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { beginSession, endSession } from './domain/accounts'
import { clearLocalData, putRecord } from './lib/db'
import { migrateLocalDataToCloud } from './lib/migration'
import { seedCurrentScoreForTest } from './test/seedScore'
import { mockApiFetch, mockNonApiFetch, setMockAuthUser } from './test/mockAuth'

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

/* P1 服务端认证:登录/注册/启动恢复/登出/迁移提示/roles 入口显隐。
   服务端由 test/mockAuth.ts 全局 mock;「已登录」= beginSession(等价于浏览器持有会话 Cookie)。 */
describe('P1 服务端认证', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.removeItem('tingxian-auth')
    window.localStorage.removeItem('tingxian-active-account')
    window.localStorage.removeItem('tingxian-migration-done:ken')
    // 登录页封面等图片请求(非 API)默认离线,不影响断言
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  afterEach(() => cleanup())

  it('/me 返回 401 时显示登录页', async () => {
    render(<App />)

    expect(await screen.findByRole('heading', { name: '练吉他' })).toBeInTheDocument()
    expect(screen.getByLabelText('用户名')).toBeInTheDocument()
    expect(screen.getByLabelText('密码')).toBeInTheDocument()
  })

  it('/me 网络错误(服务不可达)时同样显示登录页', async () => {
    mockApiFetch((path) => {
      if (path === '/api/v1/me') return Promise.reject(new TypeError('fetch failed'))
      return undefined
    })
    render(<App />)

    expect(await screen.findByRole('heading', { name: '练吉他' })).toBeInTheDocument()
  })

  it('登录失败统一显示服务端的模糊错误:不区分「账号不存在」与「密码错误」', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '练吉他' })

    // 不存在的账号
    await user.type(screen.getByLabelText('用户名'), 'meiyouzhegeren')
    await user.type(screen.getByLabelText('密码'), 'whatever1')
    await user.click(screen.getByRole('button', { name: '登录' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('用户名或密码不对，再试一次吧。')

    // 存在但密码错误:口径完全一致
    await user.clear(screen.getByLabelText('用户名'))
    await user.clear(screen.getByLabelText('密码'))
    await user.type(screen.getByLabelText('用户名'), 'ken')
    await user.type(screen.getByLabelText('密码'), 'cuodema')
    await user.click(screen.getByRole('button', { name: '登录' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('用户名或密码不对，再试一次吧。')
    expect(window.sessionStorage.getItem('tingxian-auth')).toBeNull()
  })

  it('注册页:密码强度实时提示(弱/中/强),未勾选服务条款禁止提交;注册成功即进入应用', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '练吉他' })

    await user.click(screen.getByRole('button', { name: '注册新账号' }))
    const submit = screen.getByRole('button', { name: /注册并进入|提交注册申请|提交注册/ })
    expect(submit).toBeDisabled('未勾选服务条款时禁止提交')

    await user.type(screen.getByLabelText('注册用户名'), 'xinxuesheng')
    await user.type(screen.getByLabelText('昵称'), '小新')
    await user.type(screen.getByLabelText('注册密码'), 'abc')
    expect(screen.getByRole('status')).toHaveTextContent('密码强度：弱')
    await user.clear(screen.getByLabelText('注册密码'))
    await user.type(screen.getByLabelText('注册密码'), 'abc123')
    expect(screen.getByRole('status')).toHaveTextContent('密码强度：中')
    await user.clear(screen.getByLabelText('注册密码'))
    await user.type(screen.getByLabelText('注册密码'), 'Abc12345!x')
    expect(screen.getByRole('status')).toHaveTextContent('密码强度：强')
    expect(submit).toBeDisabled()

    await user.click(screen.getByLabelText('同意服务条款'))
    expect(submit).toBeEnabled()
    await user.click(submit)

    // 注册成功即建立会话并进入应用:新学员(learnerProfile 为 null)先进四步引导
    expect(await screen.findByRole('heading', { name: '认识你' }, { timeout: 3_000 })).toBeInTheDocument()
    expect(window.sessionStorage.getItem('tingxian-auth')).toBe('xinxuesheng')
    expect(window.localStorage.getItem('tingxian-active-account')).toBe('xinxuesheng')
  })

  it('注册需审核时显示申请已提交,不建立会话也不进入引导', async () => {
    const user = userEvent.setup()
    mockApiFetch((path, method) => {
      if (path === '/api/v1/auth/register' && method === 'POST') {
        return json({
          registration: { status: 'pending', username: 'waitingstudent', displayName: '待审核学生' },
          message: '注册申请已提交，请等待管理员审核通过后再登录。',
        }, 202)
      }
      return undefined
    })
    render(<App />)
    await screen.findByRole('heading', { name: '练吉他' })
    await user.click(screen.getByRole('button', { name: '注册新账号' }))
    await user.type(screen.getByLabelText('注册用户名'), 'waitingstudent')
    await user.type(screen.getByLabelText('昵称'), '待审核学生')
    await user.type(screen.getByLabelText('注册密码'), 'Abc12345!x')
    await user.click(screen.getByLabelText('同意服务条款'))
    await user.click(screen.getByRole('button', { name: '提交注册' }))
    expect(await screen.findByRole('heading', { name: '注册申请已提交' })).toBeInTheDocument()
    expect(screen.getByText(/管理员审核通过后/)).toBeInTheDocument()
    expect(window.sessionStorage.getItem('tingxian-auth')).toBeNull()
    expect(window.localStorage.getItem('tingxian-active-account')).toBeNull()
    expect(screen.queryByRole('heading', { name: '认识你' })).not.toBeInTheDocument()
  })

  it('首次服务端登录后出现迁移提示;上传用固定幂等键,重复执行不重复创建;成功后写完成标记', async () => {
    // 本机 ken 命名空间下预置一首曲谱 + 一条计时练习记录
    beginSession('ken')
    await seedCurrentScoreForTest()
    await putRecord('sessions', { id: 'timer-2026-09-01-1', date: '2026-09-01', seconds: 1200, source: 'timer' })
    endSession()

    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '练吉他' })
    await user.type(screen.getByLabelText('用户名'), 'ken')
    await user.type(screen.getByLabelText('密码'), '123456')
    await user.click(screen.getByRole('button', { name: '登录' }))

    // 一次性提示出现
    expect(await screen.findByRole('dialog', { name: '本机数据同步' })).toBeInTheDocument()

    // 只捕获上传端点,其他 /api 仍走内置路由
    const calls: Array<{ path: string; key: string }> = []
    mockApiFetch((path, method, _body, init) => {
      if (method === 'POST' && ['/api/v1/scores', '/api/v1/practice-sessions', '/api/v1/checkins'].includes(path)) {
        calls.push({ path, key: String((init?.headers as Record<string, string> | undefined)?.['idempotency-key'] ?? '') })
        return json({ ok: true }, 201)
      }
      return undefined
    })
    await user.click(screen.getByRole('button', { name: '同步到云端' }))
    expect(await screen.findByText(/同步完成啦/)).toBeInTheDocument()

    expect(calls.find((call) => call.path === '/api/v1/scores')?.key).toBe('migration:score:u:ken:current')
    expect(calls.find((call) => call.path === '/api/v1/practice-sessions')?.key).toBe('migration:session:u:ken:timer-2026-09-01-1')
    expect(window.localStorage.getItem('tingxian-migration-done:ken')).toBe('1')

    await user.click(screen.getByRole('button', { name: '开始今天的练习' }))
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()

    // 幂等:同一批本机记录重跑迁移,幂等键逐条相同(服务端据此去重,不重复创建)
    calls.length = 0
    await migrateLocalDataToCloud('ken')
    expect(calls.map((call) => call.key)).toEqual(['migration:score:u:ken:current', 'migration:session:u:ken:timer-2026-09-01-1'])
  })

  it('上传失败时保留本机数据、不写完成标记,可重试', async () => {
    beginSession('ken')
    await seedCurrentScoreForTest()
    endSession()

    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '练吉他' })
    await user.type(screen.getByLabelText('用户名'), 'ken')
    await user.type(screen.getByLabelText('密码'), '123456')
    await user.click(screen.getByRole('button', { name: '登录' }))
    await screen.findByRole('dialog', { name: '本机数据同步' })

    mockApiFetch((path, method) => {
      if (method === 'POST' && path === '/api/v1/scores') return json({ error: '服务器繁忙' }, 503)
      if (method === 'POST' && ['/api/v1/practice-sessions', '/api/v1/checkins'].includes(path)) return json({ ok: true }, 201)
      return undefined
    })
    await user.click(screen.getByRole('button', { name: '同步到云端' }))
    expect(await screen.findByText(/没能同步成功/)).toBeInTheDocument()
    expect(window.localStorage.getItem('tingxian-migration-done:ken')).toBeNull('有失败时不写完成标记')
    expect(screen.getByRole('button', { name: '再试一次' })).toBeInTheDocument()

    // 本机数据原样保留
    expect(await import('./lib/db').then((db) => db.getRecordAny('scores', 'u:ken:current'))).toBeDefined()
  })

  it('「暂不」不写完成标记,下次登录会再次提示', async () => {
    beginSession('ken')
    await seedCurrentScoreForTest()
    endSession()

    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '练吉他' })
    await user.type(screen.getByLabelText('用户名'), 'ken')
    await user.type(screen.getByLabelText('密码'), '123456')
    await user.click(screen.getByRole('button', { name: '登录' }))
    await screen.findByRole('dialog', { name: '本机数据同步' })

    await user.click(screen.getByRole('button', { name: '暂不，下次再问' }))
    expect(await screen.findByRole('heading', { name: '每天，听见一点进步' })).toBeInTheDocument()
    expect(window.localStorage.getItem('tingxian-migration-done:ken')).toBeNull()
  })

  it('入口显隐由 roles 驱动:纯 learner 看不到管理入口;ken 去掉 admin 角色后管理入口消失', async () => {
    setMockAuthUser({
      username: 'putong',
      roles: ['learner'],
      learnerProfile: { dailyGoalMinutes: 20, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-09-01T00:00:00.000Z' },
    })
    beginSession('putong')
    await seedCurrentScoreForTest()
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await user.click(await screen.findByRole('tab', { name: /账户与偏好设置/ }))
    expect(screen.queryByRole('button', { name: /进入管理后台/ })).toBeNull()
    cleanup()

    // 同一用户名 ken,但服务端 roles 不含 admin → 管理入口不出现(不允许按用户名特判)
    setMockAuthUser({
      username: 'ken',
      roles: ['learner'],
      learnerProfile: { dailyGoalMinutes: 30, timezone: 'Asia/Shanghai', onboardingCompletedAt: '2026-08-30T00:00:00.000Z' },
    })
    await clearLocalData()
    // P12:上一段已导航到「设置」,hash 被保留;这里重置回应用入口再重渲染
    window.history.replaceState(null, '', window.location.pathname)
    beginSession('ken')
    await seedCurrentScoreForTest()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await user.click(await screen.findByRole('tab', { name: /账户与偏好设置/ }))
    expect(screen.queryByRole('button', { name: /进入管理后台/ })).toBeNull()
  })

  it('兼容 ken 的历史 admin 角色：设置页可进入独立后台，且不渲染内嵌后台(P2)', async () => {
    beginSession('ken')
    await seedCurrentScoreForTest()
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await user.click(await screen.findByRole('tab', { name: /账户与偏好设置/ }))
    const entry = await screen.findByRole('button', { name: /进入管理后台/ })
    expect(entry).toHaveTextContent('独立工作台')
    /* P2:入口改为跳转 /admin/overview(jsdom 不做真实导航),学员端不再渲染内嵌「全部账号管理」 */
    await user.click(entry)
    expect(screen.queryByRole('button', { name: '全部账号管理' })).toBeNull()
  })

  it('laoshi(仅 teacher 角色)直接进老师后台,看不到学员端导航', async () => {
    beginSession('laoshi')
    render(<App />)

    expect(await screen.findByRole('heading', { name: '老师，今天辛苦啦！' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '全部账号管理' })).toBeNull()
    expect(screen.queryByRole('button', { name: '开始练习' })).toBeNull()
  })

  it('纯 admin 根路径显示后台交接页,不进入学员曲谱门槛', async () => {
    beginSession('admin')
    render(<App />)

    expect(await screen.findByRole('heading', { name: '当前账号是管理员' })).toBeInTheDocument()
    expect(screen.getByRole('link', { name: '进入管理后台' })).toHaveAttribute('href', '/admin/overview')
    expect(screen.queryByText('先上传第一张曲谱')).toBeNull()
    expect(screen.queryByText('首页')).toBeNull()
  })

  it('登出调用服务端 logout,清理会话与命名空间,回到登录页', async () => {
    beginSession('ken')
    await seedCurrentScoreForTest()
    let logoutCalled = false
    mockApiFetch((path, method) => {
      if (path === '/api/v1/auth/logout' && method === 'POST') logoutCalled = true
      return undefined
    })
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    // P12:退出登录移到设置页底部（账户与偏好设置 Tab 内）
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await user.click(await screen.findByRole('tab', { name: /账户与偏好设置/ }))
    await user.click(await screen.findByRole('button', { name: '退出登录' }))

    expect(await screen.findByRole('heading', { name: '练吉他' })).toBeInTheDocument()
    expect(window.sessionStorage.getItem('tingxian-auth')).toBeNull()
    expect(window.localStorage.getItem('tingxian-active-account')).toBeNull()
    expect(logoutCalled).toBe(true)
  })
})
