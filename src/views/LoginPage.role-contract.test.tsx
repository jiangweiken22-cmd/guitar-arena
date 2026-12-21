import { readFileSync } from 'node:fs'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import { AuthGate, LOGIN_ROLES } from './LoginPage'
import { adminShellEnglish } from '../i18n/adminShellResources'

describe('登录页公开角色契约', () => {
  afterEach(() => { cleanup(); localStorage.removeItem('tingxian-login-scene') })

  it('即使保留上次账号的城堡提示，登录主视觉也固定使用默认胖哒', () => {
    localStorage.setItem('tingxian-login-scene', 'queen')
    render(<AuthGate onSuccess={() => undefined} />)

    expect(document.querySelector('.view-login')).not.toHaveClass('login-theme-queen')
    expect(document.querySelector('.login-art-hero')).toHaveAttribute('src', LOGIN_ROLES[0].character.asset)
    expect(document.querySelector('.login-art-scene')).toHaveAttribute('src', './assets/generated/login-scene-desktop-20261108.webp')
    expect(document.querySelector('.login-art-scene')).toHaveAttribute('fetchpriority', 'high')
    expect(document.querySelector('.login-hero-art source')).toHaveAttribute('srcset', './assets/generated/login-scene-pangda-mobile-20261003.webp')
    expect(document.querySelector('.login-hero')).toHaveTextContent('和胖哒一起，把练习变成日常～')
    expect(document.querySelector('.login-hero-art')?.innerHTML).not.toMatch(/prince|castle/)
  })

  it('登录界面控件不把咖啡色 fallback 当成 UI token', () => {
    const css = readFileSync(`${process.cwd()}/src/views/login.css`, 'utf8')
    const tokenBlock = css.match(/\.view-login,\n\.view-migration \{\n  \/\* ── 本层私有别名：只在登录\/迁移门内消费，不外泄 ── \*\/([\s\S]*?)\n\}/)?.[1] ?? ''
    expect(tokenBlock).toContain('--w7-face: var(--ui-accent)')
    expect(tokenBlock).toContain('--w7-edge-ctl: var(--ui-border)')
    expect(tokenBlock).toContain('--w7-edge-field: var(--ui-border)')
    expect(tokenBlock).toContain('--w7-title: var(--ui-text)')
    expect(tokenBlock).toContain('--w7-body: var(--ui-text)')
    expect(tokenBlock).toContain('--w7-muted: var(--ui-muted)')
    expect(tokenBlock).toContain('--w7-accent-text: var(--ui-accent-strong)')
    expect(tokenBlock).toContain('--w7-berry: var(--danger)')
    expect(tokenBlock).not.toContain('#D14300')
    expect(tokenBlock).not.toContain('#3E3427')
  })

  it('展示原型规定的身份名称与对应默认角色素材', () => {
    expect(LOGIN_ROLES.map(({ role, account, character }) => [role, account, character.name, character.asset])).toEqual([
      ['学员', 'test', '胖哒', './assets/generated/avatar-default-pangda-20260918-transparent-1024.webp'],
      ['教师', 'laoshi', '墨墨', './assets/generated/avatar-default-momo-20260918-transparent-1024.webp'],
      ['管理员', 'admin', '阿蒙', './assets/generated/avatar-default-ameng-20260918-transparent-1024.webp'],
    ])

    render(<AuthGate onSuccess={() => undefined} />)
    expect(screen.getByRole('img', { name: '胖哒角色图' })).toHaveAttribute('src', LOGIN_ROLES[0].character.asset)
    expect(screen.getByRole('img', { name: '墨墨角色图' })).toHaveAttribute('src', LOGIN_ROLES[1].character.asset)
    expect(screen.getByRole('img', { name: '阿蒙角色图' })).toHaveAttribute('src', LOGIN_ROLES[2].character.asset)
    expect(document.querySelector('.login-art-buddy-momo')).toBeNull()
    expect(document.querySelector('.login-art-buddy-ameng')).toBeNull()
    const roles = screen.getByRole('region', { name: '支持的身份' })
    expect(roles).toHaveTextContent('学员')
    expect(roles).toHaveTextContent('test')
    expect(roles).toHaveTextContent('教师')
    expect(roles).toHaveTextContent('laoshi')
    expect(roles).toHaveTextContent('管理员')
    expect(roles).toHaveTextContent('admin')
    expect(screen.getByLabelText('学员演示账号：test；角色：胖哒')).toBeInTheDocument()
    expect(screen.getByLabelText('教师演示账号：laoshi；角色：墨墨')).toBeInTheDocument()
    expect(screen.getByLabelText('管理员演示账号：admin；角色：阿蒙')).toBeInTheDocument()
    expect(screen.queryByRole('img', { name: /狐狸|小熊|男孩|bear|fox/i })).toBeNull()
  })

  it('身份说明有独立可换行的文字区，三种入口都只填账号且保留手填密码', async () => {
    const user = userEvent.setup()
    render(<AuthGate onSuccess={() => undefined} />)
    await user.type(screen.getByLabelText('密码'), 'user-entered-value')

    for (const [role, account, desc] of [
      ['学员', 'test', '在音乐中遇见更好的自己'],
      ['教师', 'laoshi', '用音乐点亮更多学员'],
      ['管理员', 'admin', '让美妙的音乐传递更远'],
    ]) {
      const card = screen.getByRole('button', { name: new RegExp(`^${role}演示账号：${account}`) })
      const copy = card.querySelector('.login-role-copy')
      expect(copy).not.toBeNull()
      expect(within(copy as HTMLElement).getByText(role)).toBeInTheDocument()
      expect(within(copy as HTMLElement).getByText(account)).toBeInTheDocument()
      expect(within(copy as HTMLElement).getByText(desc)).toBeInTheDocument()
      await user.click(card)
      expect(screen.getByLabelText('用户名')).toHaveValue(account)
      expect(screen.getByLabelText('密码')).toHaveValue('user-entered-value')
    }
  })

  it('管理员拒绝访问文案不绑定个人姓名或账号', () => {
    const message = '当前账号不是管理员,进不了后台。如果你应该是管理员,请联系管理员。'
    const legacyMessage = '当前账号不是管理员,进不了后台。如果你应该是管理员,请联系 ken。'
    expect(adminShellEnglish[message]).toBe('This account does not have admin access. If you should be an administrator, please contact an administrator.')
    expect(adminShellEnglish[legacyMessage]).toBeUndefined()
    expect(adminShellEnglish[message]).not.toContain('ken')
  })

  it('手机身份卡用完整宽度承载文字，不把账号和描述挤在三列场景图上', () => {
    const css = readFileSync(`${process.cwd()}/src/views/login.css`, 'utf8')
    const copyBlock = css.match(/\.view-login \.login-role-copy\s*\{([^}]*)\}/)?.[1] ?? ''
    expect(copyBlock).toContain('min-width: 0;')
    expect(copyBlock).toContain('white-space: normal;')
    expect(copyBlock).toContain('overflow-wrap: anywhere;')
    expect(copyBlock).toContain('background: var(--w7-card);')
    expect(css).toMatch(/@media \(max-width: 767px\)[\s\S]*?\.view-login \.login-roles-grid \{\s*grid-template-columns: minmax\(0, 1fr\);/)
    expect(css).toMatch(/@media \(max-width: 767px\)[\s\S]*?\.view-login \.login-role \{[\s\S]*?display: grid;[\s\S]*?text-align: left;/)
    expect(css).toContain('.view-login .login-role small { font-size: 14px; line-height: 1.6; }')
  })
})
