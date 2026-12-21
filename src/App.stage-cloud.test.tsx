import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import App from './App'
import { beginSession } from './domain/accounts'
import { clearLocalData, getRecord } from './lib/db'
import { API_BASE } from './lib/api/client'
import { createMockPracticeServer } from './test/mockPracticeServer'
import { mockApiFetch } from './test/mockAuth'
import { seedCurrentScoreForTest } from './test/seedScore'
import { resetServerAssetTasksForTest } from './lib/assets/serverTasks'

/* P2b+P8 数据上云与展示台:库存合并 / 装备写服务端(幂等键) / 一槽一件替换确认 /
   购买→生成轮询闭环(成功自动替换、失败原因+重试) / 反应防重影 / 画布坐标系统静态断言。
   服务端由 test/mockPracticeServer.ts 内存模拟(契约对齐 server/routes-rewards.mjs / routes-world.mjs)。 */

type User = ReturnType<typeof userEvent.setup>

async function openShop(user: User) {
  const navigation = screen.getByRole('navigation', { name: '主导航' })
  await user.click(within(navigation).getByRole('button', { name: '奖励' }))
  await screen.findByRole('navigation', { name: '商品分类' })
}

async function renderHome() {
  render(<App />)
  await screen.findByRole('heading', { name: '每天，听见一点进步' })
}

/** 等 P2b 库存合并(GET /inventory → mergeServerProgress)落进本地进度缓存。 */
async function waitServerInventory(itemId: string) {
  await expect
    .poll(async () => (await getRecord<{ inventory?: string[] }>('progress', 'current'))?.inventory ?? [])
    .toContain(itemId)
}

function shopCard(name: string) {
  const products = screen.getByRole('region', { name: /商品$/ })
  const card = within(products).getByRole('heading', { name }).closest('article')
  expect(card).not.toBeNull()
  return card!
}

describe('展示台数据上云与生成闭环', () => {
  beforeEach(async () => {
    await clearLocalData()
    resetServerAssetTasksForTest()
    beginSession('ken')
    await seedCurrentScoreForTest()
  })

  afterEach(() => {
    resetServerAssetTasksForTest()
    cleanup()
  })

  it('服务端库存经 GET /inventory 合并进本地进度(跨设备已拥有)', async () => {
    const server = createMockPracticeServer()
    server.seedInventory('skin-moon')
    mockApiFetch(server.handler)
    await renderHome()
    await waitServerInventory('skin-moon')
  })

  it('装备写服务端:POST /items/:id/equip,幂等键 equip:<itemId>:<动作id>;贴纸归皮肤槽', async () => {
    const server = createMockPracticeServer()
    server.seedInventory('skin-sun')
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await renderHome()
    await waitServerInventory('skin-sun')

    await openShop(user)
    await user.click(within(shopCard('星光皮肤')).getByRole('button', { name: '装备' }))

    await expect
      .poll(() => server.calls.some((call) =>
        call.method === 'POST'
        && call.path === `${API_BASE}/items/skin-sun/equip`
        && (call.idempotencyKey ?? '').startsWith('equip:skin-sun:')))
      .toBe(true)
    /* 2026-10-03 §一:贴纸归皮肤槽(stage_appearance),不再占 wall placements */
    expect(server.state.appearance.get('skin')?.itemId).toBe('skin-sun')
    expect(server.state.stage.size).toBe(0)
  })

  it('外观互斥:装备第二件皮肤直接替换第一件(皮肤+皮肤禁止并存)', async () => {
    const server = createMockPracticeServer()
    server.seedInventory('skin-sun')
    server.seedInventory('skin-moon')
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await renderHome()
    await waitServerInventory('skin-moon')

    await openShop(user)
    const categories = screen.getByRole('navigation', { name: '商品分类' })
    await user.click(within(categories).getByRole('button', { name: '角色皮肤' }))
    const sun = within(shopCard('星光皮肤'))
    const moon = within(shopCard('月光水母皮肤'))
    await user.click(await sun.findByRole('button', { name: '装备' }))
    await expect.poll(() => server.state.appearance.get('skin')?.itemId).toBe('skin-sun')
    expect(sun.getByRole('button', { name: '取下' })).toBeInTheDocument()

    // 皮肤槽最多一件:第二件皮肤直接替换,不并存
    await user.click(await moon.findByRole('button', { name: '装备' }))
    await expect.poll(() => server.state.appearance.get('skin')?.itemId).toBe('skin-moon')
    expect(server.state.appearance.size).toBe(1)
    expect(moon.getByRole('button', { name: '取下' })).toBeInTheDocument()
    expect(sun.getByRole('button', { name: '装备' })).toBeInTheDocument()
  })

  it('购买→生成轮询闭环:queued 占位 → 成功后展示台自动换成生成图', async () => {
    /* queueStandaloneAssetTasks:生产服务端不再为独立道具建任务(官方素材直登);
       此钩子只为驱动客户端「轮询→替换」机制的端到端覆盖(贴身装备在生产仍走此管线)。 */
    const server = createMockPracticeServer({ queueStandaloneAssetTasks: true })
    server.seedPoints(200)
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await renderHome()
    await expect.poll(async () => (await getRecord<{ points: number }>('progress', 'current'))?.points).toBe(200)

    /* 闭环改用非外观 placements 道具(云朵帐篷):贴纸/边框已迁出 placements(2026-10-03 §一) */
    await openShop(user)
    await user.click(within(shopCard('云朵帐篷')).getByRole('button', { name: '190 积分' }))
    expect(await screen.findByText(/已收入你的装扮盒/)).toBeInTheDocument()
    // 购买事务建了生成任务占位行,首拍轮询即看到 queued → 卡片「生成中」
    await screen.findByText(/正在为你生成展示素材/, undefined, { timeout: 4000 })

    // 生成中也允许装备:槽位先占位,生成图好了自动换新
    await user.click(within(shopCard('云朵帐篷')).getByRole('button', { name: '装备' }))
    await screen.findByText('素材生成中')

    server.completeAssetTask('gear-tent')
    await expect
      .poll(() => document.querySelectorAll('img[src*="/media/"]').length, { timeout: 8000 })
      .toBeGreaterThan(0)
  }, 15_000)

  it('生成失败:卡片显示原因与重试,重试走 POST /world/assets/tasks/:id/retry', async () => {
    const server = createMockPracticeServer({ queueStandaloneAssetTasks: true })
    server.seedPoints(200)
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await renderHome()
    await expect.poll(async () => (await getRecord<{ points: number }>('progress', 'current'))?.points).toBe(200)

    await openShop(user)
    await user.click(within(shopCard('云朵帐篷')).getByRole('button', { name: '190 积分' }))
    await screen.findByText(/正在为你生成展示素材/, undefined, { timeout: 4000 })

    server.failAssetTask('gear-tent', '星星墨水用完了')
    // 下一拍轮询看到 failed → 卡片显示失败原因 + 重试入口(轮询随即停下)
    await screen.findByText(/星星墨水用完了/, undefined, { timeout: 8000 })

    await user.click(within(shopCard('云朵帐篷')).getByRole('button', { name: '重试' }))
    await expect
      .poll(() => server.calls.some((call) =>
        call.method === 'POST' && new RegExp(`^${API_BASE}/world/assets/tasks/[^/]+/retry$`).test(call.path)))
      .toBe(true)
    // 重试后任务回到 queued,轮询重启
    expect([...server.state.assetTasks.values()][0]?.status).toBe('queued')
  }, 15_000)

  it('反应防重影:装备触发动作彩蛋时 DOM 中永远只有一个主角节点', async () => {
    const server = createMockPracticeServer()
    server.seedInventory('skin-sun')
    mockApiFetch(server.handler)
    const user = userEvent.setup()
    await renderHome()
    await waitServerInventory('skin-sun')

    await openShop(user)
    await user.click(within(shopCard('星光皮肤')).getByRole('button', { name: '装备' }))

    // 反应激活期间:主角节点唯一(原地换素材,不叠加第二个 img);
    // 展示台保持纯画面，不在相框内叠加动作台词。
    expect(document.querySelectorAll('[data-stage-protagonist]')).toHaveLength(1)
    expect(screen.getAllByRole('img', { name: /主角形象/ })).toHaveLength(1)
    expect(document.querySelector('.sd-stage-reaction-line')).toBeNull()
  })

  it('展示台坐标系统:1000×700 画布,无 calc(50% - Npx) 负偏移,不绘制台词', () => {
    const css = readFileSync(resolve(process.cwd(), 'src/styles/stardew.css'), 'utf8')
    expect(css).not.toMatch(/calc\(50%\s*-/)
    expect(css).toContain('.sd-stage-canvas')
    expect(css).toContain('width: 1000px')
    expect(css).toContain('height: 700px')
    expect(css).toContain('prefers-reduced-motion')
    expect(css).not.toContain('.sd-stage-reaction-line')
  })
})
