import React from 'react'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { beginSession } from './domain/accounts'
import { createProgress } from './domain/progress'
import { clearLocalData } from './lib/db'
import { StageScene } from './views/shared'

/* QQ 秀式自由摆放(2026-10-03):编辑模式下独立道具可拖拽/缩放,
   松手提交几何(画布坐标);非编辑模式不出现编辑手柄。
   2026-10-03 §一 后贴纸已迁移为皮肤(外观槽),可拖拽对象改用探险装备。 */

function progressWith(equippedItems: string[]): ReturnType<typeof createProgress> {
  return { ...createProgress(), avatarId: 'fox', equippedItems, equippedItem: undefined }
}

beforeEach(async () => {
  localStorage.removeItem('tingxian-accounts')
  await clearLocalData()
})

afterEach(() => { cleanup(); vi.unstubAllGlobals() })

it('摆放编辑:拖动贴纸改位置,松手提交几何(经画布 scale 换算);键盘方向键可微调', async () => {
  beginSession('ken')
  const onGeometry = vi.fn()
  const { container } = render(<StageScene progress={progressWith(['gear-tent'])} withDecorations editing onPlacementGeometry={onGeometry} />)
  await act(async () => {})

  /* 编辑模式:贴纸渲染为可拖拽手柄(官方位图直登,无需素材记录),工具条出现 */
  const item = container.querySelector('.sd-stage-edit-item') as HTMLElement
  expect(item).not.toBeNull()
  expect(container.querySelector('.sd-stage-edit-bar')).not.toBeNull()

  /* jsdom 的 PointerEvent 不应用 clientX(已知保真度限制);用同名 MouseEvent 驱动拖拽 */
  fireEvent(item, new MouseEvent('pointerdown', { clientX: 100, clientY: 100, bubbles: true }))
  fireEvent(item, new MouseEvent('pointermove', { clientX: 160, clientY: 140, bubbles: true }))
  fireEvent(item, new MouseEvent('pointerup', { clientX: 160, clientY: 140, bubbles: true }))
  expect(onGeometry).toHaveBeenCalledTimes(1)
  const [itemId, geometry] = onGeometry.mock.calls[0] as [string, { scale: number; offsetX: number; offsetY: number }]
  expect(itemId).toBe('gear-tent')
  expect(Number.isFinite(geometry.offsetX)).toBe(true)
  expect(Number.isFinite(geometry.offsetY)).toBe(true)
  expect(geometry.offsetX).not.toBe(0) // 向右拖 → offsetX 非 0

  /* 键盘微调:选中态方向键 ← 走一步 */
  fireEvent.keyDown(item, { key: 'ArrowLeft' })
  expect(onGeometry).toHaveBeenCalledTimes(2)

  /* 工具条:放大/复位 */
  const grow = container.querySelector('button[aria-label="放大一点"]') as HTMLElement
  expect(grow).not.toBeNull()
  fireEvent.click(grow)
  expect(onGeometry).toHaveBeenCalledTimes(3)
  expect((onGeometry.mock.calls[2] as [string, { scale: number }])[1].scale).toBeGreaterThan(0.4)
})

it('非编辑模式:不出现编辑手柄与工具条', async () => {
  beginSession('ken')
  const { container } = render(<StageScene progress={progressWith(['gear-tent'])} withDecorations />)
  await act(async () => {})
  expect(container.querySelector('.sd-stage-edit-item')).toBeNull()
  expect(container.querySelector('.sd-stage-edit-bar')).toBeNull()
})
