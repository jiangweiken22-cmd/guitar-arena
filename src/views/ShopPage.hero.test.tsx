import React from 'react'
import { cleanup, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { beginSession } from '../domain/accounts'
import { createProgress } from '../domain/progress'
import { appendPointLedger } from '../lib/points/ledger'
import { clearLocalData } from '../lib/db'
import { refreshAssetTasks, resetServerAssetTasksForTest } from '../lib/assets/serverTasks'
import { setSessionUser } from '../lib/api/auth'
import { mockApiFetch } from '../test/mockAuth'
import { ShopPage } from './ShopPage'

/* 奖励页(积分商城)hero 原型节奏(20261002):
   - 已装备卡:首格「形象」主角卡 + 道具小卡(图+类目+名);
   - 我的积分:大数字 + 「积分明细」就地展开真实流水(空记录走空态);
   - 商品卡:名称 + 积分金币 + 库存(虚拟道具如实标「充足」)+ 全宽按钮(已拥有=绿按钮)。 */

function renderShop(progressOverrides: Partial<ReturnType<typeof createProgress>> = {}) {
  const progress = { ...createProgress(), points: 860, ...progressOverrides }
  render(<ShopPage progress={progress} update={() => undefined} onBack={() => undefined} stageReaction={null} fireStageReaction={() => undefined} />)
  return progress
}

beforeEach(async () => {
  localStorage.removeItem('tingxian-accounts')
  await clearLocalData()
  beginSession('ken')
  setSessionUser({ id: 'ken', username: 'ken', displayName: 'Ken', roles: ['learner'] })
})

afterEach(() => {
  resetServerAssetTasksForTest()
  setSessionUser(null)
  cleanup()
})

it('已装备卡首格是「形象」主角卡,道具小卡带类目与名称', () => {
  renderShop({ equippedItems: ['poster-star', 'gear-tent'] })
  const equipped = screen.getByText('已装备').closest('div')!
  const cards = within(equipped as HTMLElement).getAllByRole('listitem')
  expect(cards[0]).toHaveTextContent('形象')
  expect(cards[0]).toHaveTextContent('一一女王') // ken 默认主角
  expect(cards[1]).toHaveTextContent('海报边框')
  expect(cards[1]).toHaveTextContent('星光海报边框')
  expect(cards[2]).toHaveTextContent('探险装备')
  expect(cards[2]).toHaveTextContent('云朵帐篷')
})

it('我的积分卡:「积分明细」就地展开真实流水,再次点击收起', async () => {
  await appendPointLedger('ken', [
    { type: 'checkin', amount: 20, referenceId: 'checkin:2026-10-01' },
    { type: 'purchase', amount: -60, referenceId: 'purchase:sticker-sun' },
  ])
  renderShop()
  // 手机 pill 与桌面积分卡共享同一 aria-label(按断点互斥展示),断言两张都在且数字正确
  for (const region of screen.getAllByLabelText('我的积分 860')) expect(region).toHaveTextContent('860')
  const toggle = screen.getByRole('button', { name: /积分明细/ })
  const user = userEvent.setup()
  await user.click(toggle)
  const list = await screen.findByRole('list', { name: '最近积分明细' })
  expect(list).toHaveTextContent('打卡奖励')
  expect(list).toHaveTextContent('+20')
  expect(list).toHaveTextContent('兑换装扮')
  expect(list).toHaveTextContent('-60')
  await user.click(toggle)
  expect(screen.queryByRole('list', { name: '最近积分明细' })).toBeNull()
})

it('积分明细无流水时如实展示空态', async () => {
  renderShop()
  const user = userEvent.setup()
  await user.click(screen.getByRole('button', { name: /积分明细/ }))
  expect(await screen.findByText(/还没有积分流水/)).toBeInTheDocument()
})

it('商品卡含名称+积分金币+库存充足;已拥有卡也展示价格,按钮为装备', () => {
  renderShop({ inventory: ['skin-sun'] })
  const ownedCard = screen.getByRole('heading', { name: '星光皮肤' }).closest('article')!
  expect(ownedCard).toHaveTextContent('60 积分')
  expect(ownedCard).toHaveTextContent('库存：充足')
  expect(within(ownedCard).getByRole('button', { name: '装备' })).toBeInTheDocument()
  const buyCard = screen.getByRole('heading', { name: '月光水母皮肤' }).closest('article')!
  expect(buyCard).toHaveTextContent('70 积分')
  expect(buyCard).toHaveTextContent('库存：充足')
  expect(within(buyCard).getByRole('button', { name: '70 积分' })).toHaveTextContent('立即兑换')
})

it('一一女王商城里的皮肤卡分别显示本皮肤的私有 GIF', () => {
  renderShop()
  const note = screen.getByRole('heading', { name: '魔法音符皮肤' }).closest('article')!
  const moon = screen.getByRole('heading', { name: '月光水母皮肤' }).closest('article')!
  const noteImage = within(note).getByRole('img', { name: /魔法音符皮肤完整造型/ })
  const moonImage = within(moon).getByRole('img', { name: /月光水母皮肤完整造型/ })
  expect(noteImage).toHaveAttribute('src', '/api/v1/private-assets/skin-private-yiyi-queen-magic-note-v3.gif')
  expect(moonImage).toHaveAttribute('src', '/api/v1/private-assets/skin-private-yiyi-queen-moon-v3.gif')
  expect(noteImage.getAttribute('src')).not.toBe(moonImage.getAttribute('src'))
})

it('没有当前角色专属套组时不把旧贴纸当成角色皮肤预览', async () => {
  /* Non-Ken accounts cannot borrow the private Queen GIFs. Until their
     complete character-scoped suite exists, each skin card must be honest. */
  beginSession('test')
  setSessionUser({ id: 'test', username: 'test', displayName: 'Test', roles: ['learner'] })
  mockApiFetch((path, method) => path === '/api/v1/presentation' && method === 'GET'
    ? new Response(JSON.stringify({
      activeProtagonist: { id: 'test|custom|one', templateId: 'custom-one', name: '自定义主角', personality: '专注', role: 'protagonist', source: 'custom', approvedVersion: 'v1', status: 'ready', assetVersion: 'v1', asset: './assets/generated/avatar-pangda-20260907.webp' },
      activeCompanions: [], candidateCharacters: [], selectedScene: null, approvedAsset: null,
    }), { headers: { 'content-type': 'application/json' } })
    : undefined)
  render(<ShopPage progress={{ ...createProgress(), points: 860 }} update={() => undefined} onBack={() => undefined} stageReaction={null} fireStageReaction={() => undefined} />)
  const card = screen.getByRole('heading', { name: '星光皮肤' }).closest('article')!
  await waitFor(() => expect(within(card).getByRole('img', { name: /整套皮肤素材待生成/ })).toBeInTheDocument())
  expect(within(card).queryByRole('img', { name: '星光皮肤' })).toBeNull()
})

it('切换主角后已装备清单不冒称旧主角的皮肤', () => {
  renderShop({
    inventory: ['skin-magic-note'],
    appearance: { skinId: 'skin-magic-note', characterId: 'another-protagonist', characterVersion: 'v1' },
  })
  const equipped = screen.getByRole('heading', { name: '已装备' }).closest('div')!
  expect(equipped).toHaveTextContent('形象')
  expect(within(equipped).queryByText('魔法音符皮肤')).toBeNull()
})

it('皮肤装备后卡片翻「装备中」+按钮变「取下」;取下后回「已拥有」', async () => {
  /* update 必须真实写回(线上 App 语义),卡片状态才会重渲染 */
  let current = { ...createProgress(), points: 860, inventory: ['skin-sun'] }
  function Wrapper() {
    const [p, setP] = React.useState(current)
    current = p
    return <ShopPage progress={p} update={(next) => setP(next)} onBack={() => undefined} stageReaction={null} fireStageReaction={() => undefined} />
  }
  render(<Wrapper />)
  const user = userEvent.setup()
  const card = () => screen.getByRole('heading', { name: '星光皮肤' }).closest('article')!

  expect(within(card()).getByText('✓ 已拥有')).toBeInTheDocument()
  await user.click(within(card()).getByRole('button', { name: '装备' }))

  expect(await within(card()).findByText('装备中')).toBeInTheDocument()
  expect(within(card()).getByRole('button', { name: '取下' })).toBeInTheDocument()
  // 外观槽确实记录了皮肤(归一化为 skin-sun)
  const { appearanceOf } = await import('../domain/appearance')
  expect(appearanceOf(current).skinId).toBe('skin-sun')

  await user.click(within(card()).getByRole('button', { name: '取下' }))
  expect(await within(card()).findByText('✓ 已拥有')).toBeInTheDocument()
  expect(within(card()).getByRole('button', { name: '装备' })).toBeInTheDocument()
})

it('专属皮肤生成失败时优先显示失败并可重试 GIF 任务', async () => {
  let retried = false
  mockApiFetch((path, method) => {
    if (method === 'POST' && path.endsWith('/world/assets/tasks/skin-gif-failed/retry')) {
      retried = true
      return new Response(JSON.stringify({ task: { id: 'skin-gif-failed', status: 'queued' } }), { headers: { 'content-type': 'application/json' } })
    }
    return undefined
  })
  await refreshAssetTasks({ fetchImpl: async () => new Response(JSON.stringify({ tasks: [
    {
      id: 'skin-gif-failed', kind: 'skin', variant: 'skin-sun:gif', status: 'failed',
      characterId: 'yiyi-queen', generationVersion: 'v1', errorMessage: '星星墨水用完了',
      createdAt: '2026-10-08T00:00:00.000Z',
    },
  ] }), { headers: { 'content-type': 'application/json' } }) })
  const progress = {
    ...createProgress(), points: 860,
  }
  render(<ShopPage progress={progress} update={() => undefined} onBack={() => undefined} stageReaction={null} fireStageReaction={() => undefined} />)
  const card = screen.getByRole('heading', { name: '星光皮肤' }).closest('article')!
  expect(within(card).getByText('生成失败')).toBeInTheDocument()
  expect(within(card).queryByText('装备中')).toBeNull()
  expect(within(card).getByText(/星星墨水用完了/)).toBeInTheDocument()
  await userEvent.setup().click(within(card).getByRole('button', { name: '重试' }))
  await waitFor(() => expect(retried).toBe(true))
})

it('旧贴纸/头像框存档迁移后，皮肤须重新绑定主角，边框仍可取下', async () => {
  /* inventory is ownership; equippedItems is the legacy equipped record that
     migrateLegacyAppearance is expected to convert into appearance slots. */
  let current = { ...createProgress(), points: 860, inventory: ['sticker-sun', 'frame-pine'], equippedItems: ['sticker-sun', 'frame-pine'] }
  function Wrapper() {
    const [progress, setProgress] = React.useState(current)
    current = progress
    return <ShopPage progress={progress} update={setProgress} onBack={() => undefined} stageReaction={null} fireStageReaction={() => undefined} />
  }
  render(<Wrapper />)
  const user = userEvent.setup()
  const skinCard = () => screen.getByRole('heading', { name: '星光皮肤' }).closest('article')!
  const borderCard = () => screen.getByRole('heading', { name: '星辉边框' }).closest('article')!
  expect(within(skinCard()).getByText('✓ 已拥有')).toBeInTheDocument()
  expect(within(borderCard()).getByText('装备中')).toBeInTheDocument()
  await user.click(within(skinCard()).getByRole('button', { name: '装备' }))
  expect(await within(skinCard()).findByRole('button', { name: '取下' })).toBeInTheDocument()
})
