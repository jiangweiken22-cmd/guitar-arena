import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { beginSession, findAccount } from './domain/accounts'
import { DEFAULT_CHARACTER_ASSETS } from './domain/encouragements'
import { createProgress } from './domain/progress'
import { getWorldTheme } from './domain/world'
import { clearLocalData } from './lib/db'
import { mockApiFetch } from './test/mockAuth'
import { OnboardingFlow } from './views/Onboarding'

const themes = [
  ['starlight-forest', 'scene-forest'],
  ['crystal-castle', 'scene-starrynight'],
  ['cloud-kingdom', 'scene-clouds'],
  ['space-voyage', 'scene-space'],
  ['ice-school', 'scene-starrynight'],
  ['ocean-dream', 'scene-island'],
  ['light-guardian', 'scene-light-guardian'],
  ['rainbow-pony-fantasy', 'scene-rainbow-pony-fantasy'],
  ['brick-space-adventure', 'scene-blocks-space-adventure'],
] as const

beforeEach(async () => {
  localStorage.removeItem('tingxian-accounts')
  await clearLocalData()
  beginSession('test')
})
afterEach(() => cleanup())

describe('推荐主题的引导接线', () => {
  it.each(themes)('%s 从主题卡到确认场景和正式舞台保持一致，默认六角色不变', async (themeId, stageBgId) => {
    const theme = getWorldTheme(themeId)
    expect(theme.id).toBe(themeId)
    const mutations: string[] = []
    mockApiFetch((path, method) => {
      if (method !== 'GET') mutations.push(`${method} ${path}`)
      return undefined
    })
    const update = vi.fn()
    const onDone = vi.fn()
    const user = userEvent.setup()
    render(<OnboardingFlow account={findAccount('test')!} progress={createProgress()} update={update} onDone={onDone} onLogout={vi.fn()} />)

    await user.click(screen.getByRole('button', { name: '跳过' }))
    expect(screen.getByRole('heading', { name: '选择一个属于你的音乐世界' })).toBeInTheDocument()
    const card = screen.getByRole('button', { name: new RegExp(theme.name) })
    expect(document.querySelectorAll('.onboarding-packs > button')).toHaveLength(9)
    // 三主世界大卡 + 更多世界次级区(3 + 6),自定义世界行卡不在网格内
    expect(document.querySelectorAll('.ob-packs-main > button')).toHaveLength(3)
    expect(document.querySelectorAll('.ob-packs-more > button')).toHaveLength(6)
    expect(within(card).getByRole('img', { name: `${theme.name}风格场景` })).toHaveAttribute('src', theme.thumbnailAsset ?? theme.sceneAsset)
    // 窄屏主题卡也用横幅，不允许 picture source 将其切成竖图。
    expect(card.querySelector('source')).toBeNull()
    await user.click(card)
    expect(card).toHaveAttribute('aria-pressed', 'true')
    await user.click(screen.getByRole('button', { name: '下一步' }))
    expect(screen.getByRole('status', { name: '引导进度' })).toHaveTextContent('第 3 步')

    expect(screen.getByLabelText('主角名字')).toHaveValue('胖哒')
    expect(screen.getByRole('img', { name: '胖哒主角形象候选' })).toHaveAttribute('src', DEFAULT_CHARACTER_ASSETS.pangda)
    expect(screen.getByLabelText('伙伴1的名字')).toHaveValue('墨墨')
    expect(screen.getByLabelText('伙伴5的名字')).toHaveValue('奇奇')
    await user.click(screen.getByRole('button', { name: '确认描述并生成' }))

    await screen.findByRole('heading', { name: '确认我的世界' })
    const scene = screen.getByRole('img', { name: `${theme.name}世界场景` })
    expect(scene).toHaveAttribute('src', theme.sceneAsset)
    expect(scene.closest('picture')?.querySelector('source')).toHaveAttribute('media', '(max-width: 767px)')
    expect(scene.closest('picture')?.querySelector('source')).toHaveAttribute('srcset', theme.sceneAssetMobile)
    if (theme.thumbnailAsset) {
      expect(theme.thumbnailAsset).toContain('guitar-theme-')
      expect(theme.sceneAsset).toContain('guitar-stage-')
      expect(theme.sceneAssetMobile).toContain('guitar-stage-')
      expect(theme.thumbnailAsset).not.toBe(theme.sceneAsset)
      expect(card.textContent).not.toMatch(/原创|用户灵感标签|[（）]/)
      const sidebar = document.querySelector('.ob-art-frame')!
      expect(sidebar.querySelector('.ob-art-scene')).toHaveAttribute('src', theme.sceneAsset)
      expect(sidebar.querySelector('source')).toHaveAttribute('srcset', theme.sceneAssetMobile)
      expect(sidebar.querySelectorAll('.ob-art-avatar')).toHaveLength(1)
      expect(sidebar.querySelector('.ob-art-avatar')).toHaveAttribute('src', DEFAULT_CHARACTER_ASSETS.pangda)
      expect([...document.querySelectorAll<HTMLImageElement>('img')].some((image) => image.getAttribute('src')?.includes('guitar-theme-'))).toBe(false)
    }
    expect(screen.getByRole('img', { name: '胖哒主角形象' })).toHaveAttribute('src', DEFAULT_CHARACTER_ASSETS.pangda)
    expect(screen.getByText('6 位伙伴已就位')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '进入我的世界' }))

    expect(update).toHaveBeenCalledWith(expect.objectContaining({ avatarId: 'pangda', stageBgId }))
    expect(onDone).toHaveBeenCalledWith(expect.objectContaining({ profile: expect.objectContaining({ storyPackId: 'default-six', onboarded: true }) }))
    expect(findAccount('test')?.profile?.world).toMatchObject({
      status: 'ready',
      world: { theme: theme.name, style: theme.style },
      protagonist: { name: '胖哒' },
    })
    expect(mutations).toEqual([])
  })
})
