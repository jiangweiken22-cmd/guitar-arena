import React from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { beginSession } from '../domain/accounts'
import { createProgress, type Progress } from '../domain/progress'
import { clearLocalData } from '../lib/db'
import { listOutboxEntries } from '../lib/api/outbox'
import { loadMyPointLedger } from '../lib/points/ledger'
import { setSessionUser } from '../lib/api/auth'
import { mockApiFetch } from '../test/mockAuth'
import { ShopPage } from './ShopPage'

/* 购买是「本地乐观生效 + 服务端事务确认」的双写:永久拒绝必须撤销本地购买,
   离线/401 等可补传失败保持排队;替换确认弹窗遵循 AppDialog 焦点契约。 */

const json = (body: unknown, status: number) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })

function Harness({ initial, latest }: { initial: Progress; latest: { current: Progress } }) {
  const [progress, setProgress] = React.useState(initial)
  latest.current = progress
  return <ShopPage progress={progress} update={setProgress} onBack={() => undefined} stageReaction={null} fireStageReaction={() => undefined} />
}

function cardOf(name: string): HTMLElement {
  return screen.getByRole('heading', { name }).closest('article')!
}

async function purchaseLedgerNet(itemId: string): Promise<number> {
  const entries = await loadMyPointLedger()
  return entries
    .filter((entry) => entry.referenceId === `purchase:${itemId}` || entry.referenceId === `purchase-refund:${itemId}`)
    .reduce((sum, entry) => sum + entry.amount, 0)
}

beforeEach(async () => {
  localStorage.removeItem('tingxian-accounts')
  await clearLocalData()
  beginSession('ken')
  setSessionUser({ id: 'ken', username: 'ken', displayName: 'Ken', roles: ['learner'] })
})

afterEach(() => {
  setSessionUser(null)
  cleanup()
})

it('服务端永久拒绝:撤销乐观购买、成对冲正积分流水、清理补传记录,不再宣称联网后同步', async () => {
  mockApiFetch((path, method) => path === '/api/v1/items/skin-rainbow-kitty/purchase' && method === 'POST'
    ? json({ error: '积分不足，还差 30 积分' }, 409)
    : undefined)
  const latest = { current: createProgress() }
  render(<Harness initial={{ ...createProgress(), points: 860 }} latest={latest} />)
  const user = userEvent.setup()

  await user.click(within(cardOf('彩虹小猫皮肤')).getByRole('button', { name: '70 积分' }))

  // 失败提示要说明原因与积分已退回,不能再出现「联网后同步」
  const notice = await screen.findByText(/积分已退回/)
  expect(notice).toHaveTextContent('积分不足')
  expect(notice).not.toHaveTextContent('联网后同步')

  // 积分与已拥有状态恢复到购买前(按钮回到「立即兑换」)
  expect(screen.getAllByLabelText('我的积分 860')).toHaveLength(2)
  expect(latest.current.points).toBe(860)
  expect(latest.current.inventory).not.toContain('skin-rainbow-kitty')
  expect(within(cardOf('彩虹小猫皮肤')).getByRole('button', { name: '70 积分' })).toHaveTextContent('立即兑换')
  expect(within(cardOf('彩虹小猫皮肤')).queryByText('✓ 已拥有')).toBeNull()

  // 队列记录被清理:以后不会偷偷补传一笔已判定失败的购买
  await waitFor(async () => expect(await listOutboxEntries()).toHaveLength(0))
  // 积分流水成对:-70 购买 + 70 冲正,账本净额为 0
  await waitFor(async () => expect(await purchaseLedgerNet('skin-rainbow-kitty')).toBe(0))
})

it('离线:保持原有排队提示与乐观购买,不误判成永久拒绝', async () => {
  mockApiFetch((path, method) => {
    if (path === '/api/v1/items/skin-rainbow-kitty/purchase' && method === 'POST') throw new TypeError('Failed to fetch')
    return undefined
  })
  const latest = { current: createProgress() }
  render(<Harness initial={{ ...createProgress(), points: 860 }} latest={latest} />)
  const user = userEvent.setup()

  await user.click(within(cardOf('彩虹小猫皮肤')).getByRole('button', { name: '70 积分' }))

  expect(await screen.findByText(/购买已保存本机，联网后同步/)).toBeInTheDocument()
  expect(screen.getAllByLabelText('我的积分 790')).toHaveLength(2)
  expect(latest.current.points).toBe(790)
  expect(within(cardOf('彩虹小猫皮肤')).getByText('✓ 已拥有')).toBeInTheDocument()

  const entries = await listOutboxEntries()
  expect(entries).toHaveLength(1)
  expect(entries[0]).toMatchObject({ path: '/items/skin-rainbow-kitty/purchase', status: 'pending' })
  // 离线只写了购买流水,没有冲正
  expect(await purchaseLedgerNet('skin-rainbow-kitty')).toBe(-70)
})

it('替换确认弹窗:初始焦点在弹窗内,Tab 不逃逸,Escape 关闭并恢复触发按钮焦点', async () => {
  const latest = { current: createProgress() }
  render(<Harness
    initial={{ ...createProgress(), points: 860, inventory: ['gear-compass', 'gear-harmonica'], equippedItems: ['gear-compass'] }}
    latest={latest}
  />)
  const user = userEvent.setup()
  const trigger = within(cardOf('回声口琴')).getByRole('button', { name: '装备' })

  await user.click(trigger)
  const dialog = await screen.findByRole('alertdialog', { name: '替换装备确认' })
  expect(dialog).toHaveTextContent('回声口琴')
  expect(dialog).toHaveTextContent('星图罗盘') // 点名被替换的槽位旧道具
  expect(dialog.contains(document.activeElement)).toBe(true)
  expect(document.activeElement).not.toBe(trigger)

  // jsdom 没有布局(offsetParent 恒为 null),AppDialog 的可见性过滤会把焦点留在弹窗根节点;
  // 契约断言:Tab 之后焦点仍在弹窗内,不会跑到背景按钮。
  await user.keyboard('{Tab}')
  expect(dialog.contains(document.activeElement)).toBe(true)

  await user.keyboard('{Escape}')
  await waitFor(() => expect(screen.queryByRole('alertdialog', { name: '替换装备确认' })).toBeNull())
  expect(trigger).toHaveFocus()
  expect(latest.current.equippedItems).toEqual(['gear-compass']) // Escape 不执行替换

  // 点遮罩仍可关闭(保留既有交互),且不执行替换
  await user.click(trigger)
  const reopened = await screen.findByRole('alertdialog', { name: '替换装备确认' })
  fireEvent.click(reopened)
  await waitFor(() => expect(screen.queryByRole('alertdialog', { name: '替换装备确认' })).toBeNull())
  expect(trigger).toHaveFocus()
  expect(latest.current.equippedItems).toEqual(['gear-compass'])
})
