import { readFileSync } from 'node:fs'
import { act, cleanup, render, screen } from '@testing-library/react'
import { parse, type Root } from 'postcss'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import userEvent from '@testing-library/user-event'
import i18n from '../../i18n'

import { StudentsPanel } from './StudentsPanel'

const teacherCss = parse(readFileSync(`${process.cwd()}/src/components/teacher/teacherRedesign.css`, 'utf8'))

function declarations(css: Root, selector: string, media: string) {
  const values: Record<string, string> = {}
  css.walkRules((rule) => {
    if (!rule.selectors.includes(selector)) return
    if (rule.parent.type !== 'atrule' || rule.parent.params !== media) return
    rule.walkDecls((declaration) => { values[declaration.prop] = declaration.value })
  })
  return values
}

describe('教师学员列表', () => {
  beforeEach(async () => { await i18n.changeLanguage('zh') })
  afterEach(async () => { cleanup(); await i18n.changeLanguage('zh') })

  it('没有绑定学员时显示独立空状态，不渲染空表格', () => {
    render(<StudentsPanel students={[]} loading={false} onOpenDetail={() => undefined} onOpenRating={() => undefined} />)

    expect(screen.getByText('等待第一位学员加入')).toBeInTheDocument()
    expect(screen.getByText(/绑定学员后/)).toBeInTheDocument()
    expect(screen.queryByRole('table', { name: '学员列表' })).not.toBeInTheDocument()
  })
  it('retains search and status filters while translating controls and preserving student names and pieces', async () => {
    const onOpenDetail = vi.fn()
    render(<StudentsPanel students={[
      { id: 'active', username: 'ken', displayName: '学员列表', status: 'active', totalSeconds: 90, lastCheckinDate: null, currentScoreTitle: '当前曲目' },
      { id: 'inactive', username: 'lee', displayName: '等待第一位学员加入', status: 'disabled', totalSeconds: 0, lastCheckinDate: null, currentScoreTitle: null },
    ]} loading={false} onOpenDetail={onOpenDetail} onOpenRating={vi.fn()} />)
    const user = userEvent.setup()
    await user.type(screen.getByRole('searchbox', { name: '搜索学员' }), 'ken')
    await user.selectOptions(screen.getByRole('combobox', { name: '按状态筛选' }), 'active')
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByRole('searchbox', { name: 'Search students' })).toHaveValue('ken')
    expect(screen.getByRole('combobox', { name: 'Filter by status' })).toHaveValue('active')
    expect(screen.getByRole('table', { name: 'Student list' })).toHaveTextContent('学员列表')
    expect(screen.getByText('当前曲目')).toBeInTheDocument()
    expect(screen.queryByText('等待第一位学员加入')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'View details' }))
    expect(onOpenDetail).toHaveBeenCalledWith('active')
  })

  it('768px 学员表切换为无横滑卡片，三键完整占满操作行', () => {
    const media = '(min-width: 721px) and (max-width: 1023px)'
    const selector = (suffix: string) => `.page.teacher-page .tch-students ${suffix}`

    expect(declarations(teacherCss, selector('.admin-table-wrap'), media)).toMatchObject({ 'overflow-x': 'visible' })
    expect(declarations(teacherCss, selector('.admin-table'), media)).toMatchObject({ display: 'block', width: '100%', 'min-width': '0' })
    expect(declarations(teacherCss, selector('.admin-table tbody'), media)).toMatchObject({ display: 'block', width: '100%' })
    expect(declarations(teacherCss, selector('.admin-table thead'), media)).toMatchObject({ display: 'none' })
    expect(declarations(teacherCss, selector('.admin-table tbody tr'), media)).toMatchObject({ display: 'grid', 'grid-template-columns': 'repeat(3, minmax(0, 1fr))' })
    expect(declarations(teacherCss, selector('.admin-table td'), media)).toMatchObject({ display: 'block', 'min-width': '0', 'overflow-wrap': 'anywhere' })
    expect(declarations(teacherCss, selector('.admin-table td:nth-child(2)'), media)).toMatchObject({ display: 'none' })
    expect(declarations(teacherCss, selector('.admin-table td.admin-actions'), media)).toMatchObject({
      display: 'grid', 'grid-column': '1 / -1', 'grid-template-columns': 'repeat(3, minmax(0, 1fr))', 'white-space': 'normal',
    })
    expect(declarations(teacherCss, selector('.admin-table .admin-actions button'), media)).toMatchObject({ width: '100%', 'min-height': '44px' })
    expect(declarations(teacherCss, selector('.admin-actions button + button'), media)).toMatchObject({ margin: '0' })
  })

  it('学员行三键分别回调当前学员', async () => {
    const onOpenDetail = vi.fn()
    const onOpenAssignments = vi.fn()
    const onOpenRating = vi.fn()
    render(<StudentsPanel students={[
      { id: 'active', username: 'ken', displayName: '测试学员', status: 'active', totalSeconds: 90, lastCheckinDate: null, currentScoreTitle: '当前曲目' },
    ]} loading={false} onOpenDetail={onOpenDetail} onOpenAssignments={onOpenAssignments} onOpenRating={onOpenRating} />)
    const user = userEvent.setup()

    await user.click(screen.getByRole('button', { name: '查看详情' }))
    await user.click(screen.getByRole('button', { name: '布置任务' }))
    await user.click(screen.getByRole('button', { name: '技能评级' }))

    expect(onOpenDetail).toHaveBeenCalledWith('active')
    expect(onOpenAssignments).toHaveBeenCalledWith('active')
    expect(onOpenRating).toHaveBeenCalledWith('active')
  })
})
