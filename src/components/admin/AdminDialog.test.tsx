import { useState } from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { AdminDialog } from './shared'

function DialogHarness({ onClose }: { onClose: () => void }) {
  const [open, setOpen] = useState(false)
  const [note, setNote] = useState('')
  return <>
    <button type="button" onClick={() => setOpen(true)}>打开详情</button>
    <button type="button">背景下一项</button>
    {open && <AdminDialog title="视频详情" onClose={() => { onClose(); setOpen(false) }}>
      <input aria-label="备注" value={note} onChange={(event) => setNote(event.target.value)} />
      <button type="button" disabled>不可用操作</button>
      <button type="button">重新点评</button>
    </AdminDialog>}
  </>
}

beforeEach(async () => {
  await i18n.changeLanguage('zh')
  vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) { return this.parentElement })
})

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
})

describe('AdminDialog keyboard focus', () => {
  it('moves focus inside and cycles Tab and Shift+Tab through enabled controls across rerenders', async () => {
    const user = userEvent.setup()
    render(<DialogHarness onClose={vi.fn()} />)
    await user.click(screen.getByRole('button', { name: '打开详情' }))

    const dialog = screen.getByRole('dialog', { name: '视频详情' })
    const close = within(dialog).getByRole('button', { name: '关闭弹窗' })
    const input = within(dialog).getByRole('textbox', { name: '备注' })
    const action = within(dialog).getByRole('button', { name: '重新点评' })
    expect(close).toHaveFocus()

    await user.tab()
    expect(input).toHaveFocus()
    await user.type(input, '补注')
    expect(input).toHaveFocus()
    await user.tab()
    expect(action).toHaveFocus()
    await user.tab()
    expect(close).toHaveFocus()
    await user.tab({ shift: true })
    expect(action).toHaveFocus()
    await user.tab({ shift: true })
    expect(input).toHaveFocus()
    expect(within(dialog).getByRole('button', { name: '不可用操作' })).toBeDisabled()
  })

  it('closes on Escape and restores focus to the trigger', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<DialogHarness onClose={onClose} />)
    const trigger = screen.getByRole('button', { name: '打开详情' })
    await user.click(trigger)
    within(screen.getByRole('dialog', { name: '视频详情' })).getByRole('button', { name: '重新点评' }).focus()

    await user.keyboard('{Escape}')

    expect(screen.queryByRole('dialog', { name: '视频详情' })).not.toBeInTheDocument()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(trigger).toHaveFocus()
  })

  it('keeps backdrop dismissal and restores focus after it', async () => {
    const onClose = vi.fn()
    const user = userEvent.setup()
    render(<DialogHarness onClose={onClose} />)
    const trigger = screen.getByRole('button', { name: '打开详情' })
    await user.click(trigger)
    const dialog = screen.getByRole('dialog', { name: '视频详情' })
    const backdrop = dialog.parentElement
    expect(backdrop).toHaveClass('sd-confirm-backdrop')

    await user.click(dialog)
    expect(onClose).not.toHaveBeenCalled()
    within(dialog).getByRole('button', { name: '重新点评' }).focus()
    await user.click(backdrop!)

    expect(screen.queryByRole('dialog', { name: '视频详情' })).not.toBeInTheDocument()
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(trigger).toHaveFocus()
  })
})
