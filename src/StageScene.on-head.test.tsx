import React from 'react'
import { act, cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { beginSession } from './domain/accounts'
import { equipAppearance, migrateLegacyAppearance, unequipAppearance } from './domain/appearance'
import type { GeneratedAsset } from './domain/assets'
import { createProgress } from './domain/progress'
import { clearLocalData, putRecord } from './lib/db'
import { StageScene } from './views/shared'

/* 统一角色外观(2026-10-03 §一):贴纸→皮肤(替换完整主角形象,素材未完成保留 approved 基础形象);
   边框/徽章为透明独立叠加层;旧皇冠贴纸不再是头顶覆盖道具。 */

function shopStageAsset(variant: string, status: GeneratedAsset['status'], assetUrl?: string): GeneratedAsset {
  return {
    id: `u|w|v1|shop-stage-item|${variant}|h`,
    userId: 'u',
    worldId: 'w',
    kind: 'shop-stage-item',
    variant,
    status,
    assetUrl,
    sourcePromptHash: 'h',
    generationVersion: 'v1',
    retryCount: 0,
    createdAt: '2026-10-02T00:00:00.000Z',
    updatedAt: '2026-10-02T00:00:00.000Z',
  }
}

function progressWith(equippedItems: string[], avatarId: string): ReturnType<typeof createProgress> {
  return { ...createProgress(), avatarId, equippedItems, equippedItem: undefined }
}

beforeEach(async () => {
  localStorage.removeItem('tingxian-accounts')
  await clearLocalData()
})

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('皇冠贴纸迁移为皮肤:不再渲染头顶覆盖层;皮肤素材未完成时保留主角基础形象', async () => {
  beginSession('ken')
  /* 旧存档:equippedItems 里直接带着 sticker-crown —— 迁移后应成为 skin-crown(外观槽),
     不再是头顶覆盖道具;没有皮肤素材时主角保持原样(绝不静默消失) */
  const { container } = render(<StageScene progress={progressWith(['sticker-crown'], 'fox')} withDecorations />)
  await act(async () => {})
  expect(container.querySelector('.sd-slot-on-head')).toBeNull()
  const protagonist = container.querySelector('[data-stage-protagonist]')
  expect(protagonist).not.toBeNull()
  expect(container.querySelectorAll('[data-stage-protagonist]')).toHaveLength(1)
})

it('边框渲染为叠加层;卸下后消失;皮肤不产生边框层', async () => {
  beginSession('ken')
  let progress = progressWith([], 'fox')
  progress = equipAppearance(progress, 'border-pine')
  const framed = render(<StageScene progress={progress} withDecorations />)
  await act(async () => {})
  const border = framed.container.querySelector('.sd-stage-border')
  expect(border).not.toBeNull()
  expect(border).toHaveClass('sd-stage-border-frame')
  expect(border?.parentElement).toHaveClass('sd-stage-canvas')
  expect(framed.container.querySelector('.sd-avatar-stage')).toHaveClass('has-stage-border')
  expect(framed.container.querySelector('.sd-stage-avatar-anchor .sd-stage-border')).toBeNull()
  expect(framed.container.querySelector('img.sd-stage-border')?.getAttribute('src')).toContain('prototype-stage-frame-starlight-20261006-v6')
  cleanup()

  progress = unequipAppearance(progress, 'border')
  const bare = render(<StageScene progress={progress} withDecorations />)
  await act(async () => {})
  expect(bare.container.querySelector('.sd-stage-border')).toBeNull()
  expect(bare.container.querySelector('.sd-avatar-stage')).not.toHaveClass('has-stage-border')

  progress = equipAppearance(progress, 'sticker-crown')
  const skinned = render(<StageScene progress={progress} withDecorations />)
  await act(async () => {})
  expect(skinned.container.querySelector('.sd-stage-border')).toBeNull()
  expect(skinned.container.querySelectorAll('[data-stage-protagonist]')).toHaveLength(1)
})

it('徽章固定在展示台画布右上角，不随主角立绘缩放', async () => {
  beginSession('ken')
  const progress = equipAppearance(progressWith([], 'fox'), 'badge-gold')
  const { container } = render(<StageScene progress={progress} withDecorations />)
  await act(async () => {})
  const badge = container.querySelector('img.sd-stage-badge')
  expect(badge?.parentElement).toHaveClass('sd-stage-canvas')
  expect(badge?.getAttribute('src')).toContain('prototype-stage-badge-gold-note-20261007-v2.png')
  expect(container.querySelector('.sd-stage-avatar-anchor .sd-stage-badge')).toBeNull()
})

it('皮肤、整体相框、徽章同时装备时各只有一层', async () => {
  beginSession('test')
  let progress = progressWith([], 'pangda')
  progress = equipAppearance(progress, 'skin-sun', { characterId: 'default:pangda' })
  progress = equipAppearance(progress, 'border-pine')
  progress = equipAppearance(progress, 'badge-gold')
  const { container } = render(<StageScene progress={progress} withDecorations />)
  await act(async () => {})
  expect(container.querySelectorAll('[data-stage-protagonist]')).toHaveLength(1)
  expect(container.querySelector('[data-stage-protagonist]')?.getAttribute('src')).toContain('skin-private-pangda-sun-v1.gif')
  expect(container.querySelectorAll('.sd-stage-border')).toHaveLength(1)
  expect(container.querySelectorAll('.sd-stage-badge')).toHaveLength(1)
})

it('合成边框覆盖整台并替换商城边框；海报边框不叠到展示台', async () => {
  beginSession('ken')
  let progress = equipAppearance(progressWith(['poster-star'], 'fox'), 'border-pine')
  progress = equipAppearance(progress, 'frame-dawn')
  const { container } = render(<StageScene progress={progress} withDecorations />)
  await act(async () => {})
  const border = container.querySelector('img.sd-stage-border')
  expect(border?.getAttribute('src')).toContain('prototype-stage-frame-dawn-20261006-v6')
  expect(container.querySelectorAll('.sd-stage-border')).toHaveLength(1)
  expect(border?.parentElement).toHaveClass('sd-stage-canvas')
  expect(container.querySelector('.sd-avatar-stage')).not.toHaveClass('star-frame')
  expect(container.querySelector('.sd-slot-head')).toBeNull()
})

it('没有已确认角色版本时不套用旧版皮肤素材', async () => {
  beginSession('ken')
  const skinRecord: GeneratedAsset = {
    id: 'u|w|v1|skin|skin-crown-gif|h',
    userId: 'u',
    worldId: 'w',
    kind: 'skin',
    variant: 'skin-crown:gif',
    characterId: 'fox',
    status: 'ready',
    assetUrl: '/media/u/skin-crown-v1.webp',
    sourcePromptHash: 'h',
    generationVersion: 'v1',
    retryCount: 0,
    createdAt: '2026-10-03T00:00:00.000Z',
    updatedAt: '2026-10-03T00:00:00.000Z',
  }
  await putRecord('assets', skinRecord)
  const progress = equipAppearance(progressWith([], 'fox'), 'sticker-crown', { characterId: 'fox', characterVersion: 'v1' })
  const { container } = render(<StageScene progress={progress} withDecorations />)
  await act(async () => {})
  const protagonist = container.querySelector('[data-stage-protagonist]')
  expect(protagonist?.getAttribute('src')).toContain('avatar-fox-20260907.webp')
  expect(protagonist?.getAttribute('data-character-id')).toBe('fox')
})

it('首页 showAppearance=false 时不消费皮肤 GIF，避免不透明旧素材形成矩形补丁', async () => {
  beginSession('ken')
  const progress = equipAppearance(
    progressWith([], 'yiyi-queen'),
    'sticker-crown',
    { characterId: 'yiyi-queen' },
  )
  const { container } = render(<StageScene progress={progress} withDecorations showAppearance={false} />)
  await act(async () => {})
  const protagonist = container.querySelector<HTMLImageElement>('[data-stage-protagonist]')
  expect(protagonist).not.toBeNull()
  expect(protagonist?.getAttribute('src')).not.toContain('skin-private-yiyi-queen-crown')
  expect(container.querySelector('.sd-stage-border')).toBeNull()
  expect(container.querySelector('.sd-stage-badge')).toBeNull()
})

it('旧 equippedItems 里的贴纸/头像框迁移:进外观槽并从 equippedItems 移除', () => {
  const migrated = migrateLegacyAppearance(progressWith(['sticker-sun', 'frame-pine', 'gear-tent'], 'fox'))
  expect(migrated.appearance?.skinId).toBe('skin-sun')
  expect(migrated.appearance?.borderId).toBe('border-pine')
  expect(migrated.equippedItems).toEqual(['gear-tent'])
})
