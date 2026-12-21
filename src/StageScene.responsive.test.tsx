import React from 'react'
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { beginSession, updateAccount } from './domain/accounts'
import { DEFAULT_CHARACTER_ASSETS } from './domain/encouragements'
import { createProgress } from './domain/progress'
import { buildPersonalWorldProfile } from './domain/world'
import { clearLocalData } from './lib/db'
import { mockApiFetch } from './test/mockAuth'
import { StageScene, useProtagonistPresentation, useStageMobileViewport } from './views/shared'

beforeEach(async () => {
  localStorage.removeItem('tingxian-accounts')
  await clearLocalData()
  beginSession('test')
})

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('舞台背景跟随断点 change 更新并释放订阅，无需刷新页面', () => {
  let change: (() => void) | undefined
  const media = {
    matches: true,
    addEventListener: vi.fn((_event, listener) => { change = listener }),
    removeEventListener: vi.fn(),
  }
  vi.stubGlobal('matchMedia', vi.fn(() => media))
  const hook = renderHook(() => useStageMobileViewport())
  expect(hook.result.current).toBe(true)
  act(() => { media.matches = false; change?.() })
  expect(hook.result.current).toBe(false)
  act(() => { media.matches = true; change?.() })
  expect(hook.result.current).toBe(true)
  hook.unmount()
  expect(media.removeEventListener).toHaveBeenCalledWith('change', change)
})

it('无 matchMedia 的环境使用桌面回退', () => {
  vi.stubGlobal('matchMedia', undefined)
  expect(renderHook(() => useStageMobileViewport()).result.current).toBe(false)
})

it('纯色首页可以省略背景请求节点，恢复场景时保留同一个主角', async () => {
  const progress = { ...createProgress(), stageBgId: 'scene-light-guardian' }
  const view = render(<StageScene progress={progress} showBackground={false} />)
  const protagonist = view.container.querySelector('[data-stage-protagonist]')
  expect(view.container.querySelector('.sd-stage-bg')).toBeNull()
  view.rerender(<StageScene progress={progress} showBackground />)
  expect(view.container.querySelector('.sd-stage-bg')).toHaveAttribute('src', './assets/generated/guitar-stage-light-guardian-desktop-20260929.webp')
  expect(view.container.querySelector('[data-stage-protagonist]')).toBe(protagonist)
  await act(async () => {})
})

it.each([
  ['scene-light-guardian', 'guitar-stage-light-guardian-desktop-20260929.webp', 'guitar-stage-light-guardian-mobile-20260929.webp'],
  ['scene-rainbow-pony-fantasy', 'guitar-stage-rainbow-pony-fantasy-desktop-20260929.webp', 'guitar-stage-rainbow-pony-fantasy-mobile-20260929.webp'],
  ['scene-blocks-space-adventure', 'guitar-stage-blocks-space-adventure-desktop-20260929.webp', 'guitar-stage-blocks-space-adventure-mobile-20260929.webp'],
  ['scene-forest', 'scene-forest-desktop-20260917.png', 'scene-forest-mobile-20260917.png'],
  ['scene-musicroom', 'scene-musicroom-desktop-20261108.webp', 'scene-musicroom-mobile-20261108.webp'],
  ['stage-starship', 'account-cover-starship-20260928-v1.jpg', 'account-cover-starship-20260928-v1.jpg'],
])('%s 的展示台消费显式手机素材，同时兼容旧命名与旧舞台', async (stageBgId, desktop, mobile) => {
  let change: (() => void) | undefined
  const media = { matches: true, addEventListener: vi.fn((_event, listener) => { change = listener }), removeEventListener: vi.fn() }
  vi.stubGlobal('matchMedia', vi.fn(() => media))
  const view = render(<StageScene progress={{ ...createProgress(), stageBgId }} />)
  const background = () => view.container.querySelector('.sd-stage-bg')
  expect(background()).toHaveAttribute('src', `./assets/generated/${mobile}`)
  act(() => { media.matches = false; change?.() })
  expect(background()).toHaveAttribute('src', `./assets/generated/${desktop}`)
  if (desktop.startsWith('guitar-stage-')) {
    expect(background()?.getAttribute('src')).not.toContain('guitar-theme-')
    expect(view.container.querySelectorAll('.sd-stage-bg')).toHaveLength(1)
    expect(view.container.querySelectorAll('[data-stage-protagonist]')).toHaveLength(1)
  }
  await act(async () => {})
})

it('显式场景覆盖在手机和桌面仍高于目录 fallback', async () => {
  vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })))
  const override = {
    desktop: './assets/generated/scene-forest-desktop-20260917.png',
    mobile: './assets/generated/scene-forest-mobile-20260917.png',
  }
  const view = render(<StageScene progress={{ ...createProgress(), stageBgId: 'scene-light-guardian' }} backgroundOverride={override} />)
  expect(view.container.querySelector('.sd-stage-bg')).toHaveAttribute('src', override.mobile)
  await act(async () => {})
})

it.each(Object.entries(DEFAULT_CHARACTER_ASSETS))('完成主题引导后服务不可用，默认角色 %s 在舞台和统一展示层仍用自己的素材', async (templateId, asset) => {
  mockApiFetch((path) => path === '/api/v1/presentation'
    ? new Response(JSON.stringify({ error: 'offline' }), { status: 503 })
    : undefined)
  const world = buildPersonalWorldProfile({
    userId: 'test', themeId: 'light-guardian', favoriteElements: ['音乐'], protagonistName: '我的主角',
    protagonistPersonality: '温柔', companions: [],
  })
  updateAccount('test', (account) => ({
    ...account,
    profile: {
      childName: '学员', favorites: '音乐', storyPackId: 'default-six', storyline: '',
      goal: { weeklySessions: 5, dailyMinutes: 20 }, onboarded: true, world,
    },
  }))
  const progress = { ...createProgress(), avatarId: templateId, stageBgId: 'scene-light-guardian' }
  const presentation = renderHook(() => useProtagonistPresentation(progress))
  const view = render(<StageScene progress={progress} />)
  await act(async () => {})
  expect(presentation.result.current).toMatchObject({ templateId, asset, isRemote: false })
  expect(view.container.querySelector('.sd-stage-avatar')).toHaveAttribute('src', asset)
})
