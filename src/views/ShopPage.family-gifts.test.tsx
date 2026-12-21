import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { beginSession, findAccount } from '../domain/accounts'
import { createProgress } from '../domain/progress'
import { clearLocalData } from '../lib/db'
import { mockApiFetch } from '../test/mockAuth'
import { ShopPage } from './ShopPage'
import { SettingsPage } from './SettingsPage'

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

beforeEach(async () => { await clearLocalData(); beginSession('test') })
afterEach(cleanup)

it('设置新建的家庭奖券出现在商城，可兑换并镜像服务端余额，再回设置确认兑现', async () => {
  const gifts: Array<{ id: string; name: string; description: string; points: number; custom: true }> = []
  const redemptions: Array<{ id: string; giftId: string; giftName: string; points: number; status: 'pending' | 'fulfilled'; at: string; fulfilledAt: string | null }> = []
  let points = 300
  mockApiFetch((path, method, body) => {
    if (path === '/api/v1/family-gifts' && method === 'GET') return json({ gifts, redemptions, points })
    if (path === '/api/v1/family-gifts' && method === 'POST') {
      const gift = { id: 'family-custom-film', name: String(body.name), description: String(body.description), points: Number(body.points), custom: true as const }
      gifts.push(gift)
      return json({ gift }, 201)
    }
    if (path === '/api/v1/family-gifts/family-custom-film/redeem' && method === 'POST') {
      points = 117 // server balance is authoritative, including other concurrent ledger entries
      const redemption = { id: 'family-redemption-one', giftId: gifts[0].id, giftName: gifts[0].name, points: gifts[0].points, status: 'pending' as const, at: '2026-10-10T00:00:00Z', fulfilledAt: null }
      redemptions.push(redemption)
      return json({ redemption, points }, 201)
    }
    if (path === '/api/v1/family-redemptions/family-redemption-one/fulfill' && method === 'POST') {
      redemptions[0].status = 'fulfilled'
      return json({ redemption: redemptions[0] })
    }
    return undefined
  })
  function Chain() {
    const [view, setView] = React.useState('settings')
    const [progress, update] = React.useState({ ...createProgress(), points: 300 })
    return <>
      <button onClick={() => setView('shop')}>进入商城</button>
      <button onClick={() => setView('settings')}>返回设置</button>
      {view === 'settings' ? <SettingsPage account={findAccount('test')!} roles={['learner']} progress={progress} syncState="synced" onView={setView} onLogout={() => undefined} onProgressChange={update} />
        : <ShopPage progress={progress} update={update} onBack={() => undefined} stageReaction={null} fireStageReaction={() => undefined} />}
    </>
  }
  render(<Chain />)
  const user = userEvent.setup()
  await user.click(screen.getByRole('tab', { name: /账户与偏好设置/ }))
  const settingsFamily = screen.getByRole('region', { name: '家庭礼品兑换' })
  const addGift = within(settingsFamily).getByRole('button', { name: '添加奖券' })
  await waitFor(() => expect(addGift).toBeEnabled())
  fireEvent.change(within(settingsFamily).getByLabelText('家庭奖券名称'), { target: { value: '周末电影券' } })
  fireEvent.change(within(settingsFamily).getByLabelText('家庭奖券说明'), { target: { value: '一起看电影' } })
  await user.click(addGift)
  expect(await within(settingsFamily).findByText('已添加家庭奖券「周末电影券」。')).toBeInTheDocument()
  await user.click(screen.getByText('进入商城', { selector: 'button' }))
  const categories = screen.getByRole('navigation', { name: '商品分类' })
  await user.click(within(categories).getByRole('button', { name: '家庭礼品' }))
  const family = screen.getByRole('region', { name: '家庭礼品兑换' })
  expect(await within(family).findByRole('heading', { name: '周末电影券' })).toBeInTheDocument()
  expect(within(family).getByText('一起看电影')).toBeInTheDocument()
  expect(within(family).getByRole('link', { name: '到设置自定义奖券或确认兑现' })).toHaveAttribute('href', '#settings')
  expect(screen.queryByRole('heading', { name: '魔法音符皮肤' })).toBeNull()
  const redeemGift = within(family).getByRole('button', { name: '100 积分兑换家庭奖券 周末电影券' })
  expect(redeemGift).toBeEnabled()
  await user.click(redeemGift)
  expect(await screen.findByText('已兑换「周末电影券」，请交给家人确认使用。')).toBeInTheDocument()
  expect(within(family).getByText('已兑换 1 次 · 待兑现 1 次')).toBeInTheDocument()
  expect(screen.getAllByLabelText('我的积分 117')).toHaveLength(2)
  await user.click(screen.getByText('返回设置', { selector: 'button' }))
  await user.click(screen.getByRole('tab', { name: /账户与偏好设置/ }))
  const returnedFamily = screen.getByRole('region', { name: '家庭礼品兑换' })
  const fulfillGift = await within(returnedFamily).findByRole('button', { name: '家人已兑现' })
  await waitFor(() => expect(fulfillGift).toBeEnabled())
  await user.click(fulfillGift)
  expect(await within(returnedFamily).findByText('家庭奖券已标记为兑现。')).toBeInTheDocument()
  expect(within(returnedFamily).getByText('已兑换 1 次 · 待兑现 0 次')).toBeInTheDocument()
  expect(within(returnedFamily).getByText('已兑现')).toBeInTheDocument()
  expect(redemptions[0].status).toBe('fulfilled')
})

it('家庭目录读取失败不伪造券，可重试；兑换失败不改余额', async () => {
  let reads = 0
  let changedPoints: number | undefined
  mockApiFetch((path, method) => {
    if (path === '/api/v1/family-gifts' && method === 'GET') {
      reads += 1
      return reads === 1 ? json({ error: '云端暂时不可用' }, 503) : json({ gifts: [{ id: 'family-film', name: '电影券', description: '一起看电影', points: 100, custom: true }], redemptions: [], points: 300 })
    }
    if (path === '/api/v1/family-gifts/family-film/redeem') return json({ error: '积分余额已变化，请刷新' }, 409)
    return undefined
  })
  render(<ShopPage progress={{ ...createProgress(), points: 300 }} update={(next) => { changedPoints = next.points }} onBack={() => undefined} stageReaction={null} fireStageReaction={() => undefined} />)
  const user = userEvent.setup()
  const categories = screen.getByRole('navigation', { name: '商品分类' })
  await user.click(within(categories).getByRole('button', { name: '家庭礼品' }))
  const family = screen.getByRole('region', { name: '家庭礼品兑换' })
  expect(await within(family).findByText('家庭奖券暂时无法连接云端。')).toBeInTheDocument()
  expect(within(family).queryByRole('heading', { name: '家庭点歌券' })).toBeNull()
  await user.click(within(family).getByRole('button', { name: '重试' }))
  const redeemGift = await within(family).findByRole('button', { name: '100 积分兑换家庭奖券 电影券' })
  expect(redeemGift).toBeEnabled()
  await user.click(redeemGift)
  expect(await screen.findByText('积分余额已变化，请刷新')).toBeInTheDocument()
  expect(changedPoints).toBeUndefined()
  expect(screen.getAllByLabelText('我的积分 300')).toHaveLength(2)
})
