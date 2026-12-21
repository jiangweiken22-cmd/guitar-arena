import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { WeeklyProgressSummary } from './WeeklyProgressSummary'

describe('WeeklyProgressSummary', () => {
  afterEach(cleanup)
  it('shows an honest empty state with a next action', () => {
    const onOpenFeedback = vi.fn()
    render(<WeeklyProgressSummary data={{ source: 'local', status: 'empty' }} onOpenFeedback={onOpenFeedback} />)
    expect(screen.getByRole('region', { name: '本周进步摘要' })).toHaveAttribute('data-status', 'empty')
    expect(screen.getByText('还没有本周记录。先完成一次练习，进步会显示在这里。')).toBeInTheDocument()
    screen.getByRole('button', { name: /老师评价/ }).click()
    expect(onOpenFeedback).toHaveBeenCalledTimes(1)
  })

  it('labels mixed sources and keeps teacher feedback separate from progress metrics', () => {
    render(<WeeklyProgressSummary data={{ source: 'mixed', status: 'ready', weekMinutes: 42, weekGoalMinutes: 60, weekSessions: 2, weekGoalSessions: 5, feedback: [{ text: '换和弦更稳了', source: 'teacher', at: '昨天' }] }} />)
    const region = screen.getByRole('region', { name: '本周进步摘要' })
    expect(region).toHaveTextContent('云端分钟 · 本机打卡')
    expect(region).toHaveTextContent('42 分钟')
    expect(region).toHaveTextContent('2 次')
    expect(region).toHaveTextContent('换和弦更稳了')
    expect(region).toHaveTextContent('目标 70%')
    expect(region).toHaveTextContent('目标 40%')
  })

  it('shows partial offline data without inventing missing values', () => {
    render(<WeeklyProgressSummary data={{ source: 'local', status: 'offline', weekSessions: 1, weekGoalSessions: 3 }} />)
    const region = screen.getByRole('region', { name: '本周进步摘要' })
    expect(region).toHaveTextContent('暂无记录')
    expect(region).toHaveTextContent('当前显示本机记录')
    expect(region).toHaveAttribute('data-source', 'local')
  })

  it('does not call unrequested feedback empty and separates loading from empty', () => {
    render(<WeeklyProgressSummary compact data={{ status: 'loading' }} onOpenFeedback={vi.fn()} />)
    const region = screen.getByRole('region', { name: '本周进步摘要' })
    expect(region).toHaveTextContent('正在读取本周记录…')
    expect(region).not.toHaveTextContent('还没有')
    expect(region).not.toHaveTextContent('暂无记录')
    expect(region).toHaveClass('is-compact')
    expect(screen.getByRole('button', { name: /查看老师评价/ })).toBeInTheDocument()
  })
})

