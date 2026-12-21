import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { ApiError } from '../../lib/api/client'
import { setSessionUser } from '../../lib/api/auth'
import * as api from '../../lib/api/teacher'
import type { TechniqueId } from '../../domain/skills'
import type { SkillTier } from '../../domain/skillRating'
import { RatingPanel } from './RatingPanel'

type PendingAward = { ratingId: string; studentId: string; techniqueId: TechniqueId; tier: SkillTier }
type Detail = api.TeacherStudentDetail & { pendingRatingAwards?: PendingAward[] }

const students: api.TeacherStudentSummary[] = [
  { id: 'student-a', username: 'a', displayName: '学员甲', status: 'active', totalSeconds: 0, lastCheckinDate: null, currentScoreTitle: null },
  { id: 'student-b', username: 'b', displayName: '学员乙', status: 'active', totalSeconds: 0, lastCheckinDate: null, currentScoreTitle: null },
]
const ratingPreview: api.RatingPreview = { techniqueId: 'single-note', tier: 'B', points: 120, medalItemId: 'gold', previousTier: null, alreadyAwarded: false, wouldAward: true, hint: '提交后将发放积分与奖章' }
const pendingAward: PendingAward = { ratingId: 'pending-a', studentId: 'student-a', techniqueId: 'single-note', tier: 'B' }
const pendingResult: api.TeacherRatingResult = {
  rating: { id: 'pending-a', techniqueId: 'single-note', tier: 'B', note: null, ratedAt: '2026-10-28T00:00:00Z' },
  awarded: null, rewardPending: true, points: 0,
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function detail(studentId: string, overrides: Partial<Detail> = {}): Detail {
  return {
    student: students.find((student) => student.id === studentId)!,
    points: 0, timezone: 'Asia/Shanghai', todayMinutes: 0, weekMinutes: 0,
    checkins: [], totals: { totalSeconds: 0, sessionCount: 0 }, currentScore: null, scoreHistory: [],
    ratings: [{ techniqueId: 'single-note', tier: studentId === 'student-a' ? 'D' : 'S', note: null, ratedAt: '2026-10-28T00:00:00Z' }],
    assignments: [], videos: [{ id: `video-${studentId}`, title: `${studentId} 的证据视频`, status: 'submitted', aiComment: null, teacherComment: null, createdAt: '2026-10-28T00:00:00Z' }],
    recentSessions: [], currentWorld: null, recentChests: [], ...overrides,
  }
}

function props() {
  return { students, preset: null, redemptions: [], onChanged: vi.fn(), onNotice: vi.fn() }
}

function picker() { return screen.getByRole('combobox', { name: '为哪位学员评分' }) }
function ratingButton() { return within(screen.getByRole('group', { name: '为单音音高评级' })).getByRole('button', { name: 'B' }) }
async function selectStudent(user: ReturnType<typeof userEvent.setup>, id = 'student-a') {
  await user.selectOptions(picker(), id)
  await screen.findByRole('group', { name: '为单音音高评级' })
}
async function openPreview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(ratingButton())
  return screen.findByRole('dialog', { name: '评级奖励预览' })
}

beforeEach(async () => {
  sessionStorage.clear()
  localStorage.clear()
  setSessionUser({ id: 'teacher-a', username: 'teacher-a', displayName: '甲老师', roles: ['teacher'] })
  await i18n.changeLanguage('zh')
  vi.spyOn(api, 'fetchTeacherStudentDetail').mockImplementation((id) => Promise.resolve(detail(id)))
  vi.spyOn(api, 'fetchRatingPreview').mockResolvedValue(ratingPreview)
})
afterEach(() => { cleanup(); vi.restoreAllMocks(); setSessionUser(null) })

describe('RatingPanel request ownership', () => {
  it('keeps B loading when the older A detail finishes and only shows B evidence', async () => {
    const a = deferred<Detail>()
    const b = deferred<Detail>()
    vi.mocked(api.fetchTeacherStudentDetail).mockImplementation((id) => id === 'student-a' ? a.promise : b.promise)
    const user = userEvent.setup()
    render(<RatingPanel {...props()} />)
    await user.selectOptions(picker(), 'student-a')
    await user.selectOptions(picker(), 'student-b')
    await act(async () => a.resolve(detail('student-a')))
    expect(screen.getByRole('status')).toHaveTextContent('正在读取评级')
    expect(screen.queryByRole('group', { name: '为单音音高评级' })).not.toBeInTheDocument()
    await act(async () => b.resolve(detail('student-b')))
    expect(picker()).toHaveValue('student-b')
    expect(screen.getByText(/student-b 的证据视频/)).toBeInTheDocument()
    expect(screen.queryByText(/student-a 的证据视频/)).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: '待确认的技能证据' })).toHaveTextContent('钻石 S')
  })

  it('invalidates A preview immediately on switching and submits only a fresh B preview with B note', async () => {
    const a = deferred<api.RatingPreview>()
    vi.mocked(api.fetchRatingPreview).mockReturnValueOnce(a.promise).mockResolvedValue(ratingPreview)
    const submit = vi.spyOn(api, 'createTeacherRating').mockRejectedValue(new Error('isolated write rejected'))
    const user = userEvent.setup()
    render(<RatingPanel {...props()} />)
    await selectStudent(user)
    await user.type(screen.getByRole('textbox', { name: '评级备注' }), '甲的备注')
    await user.click(ratingButton())
    await selectStudent(user, 'student-b')
    expect(ratingButton()).toBeEnabled()
    await act(async () => a.resolve(ratingPreview))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    await user.type(screen.getByRole('textbox', { name: '评级备注' }), '乙的备注')
    const dialog = await openPreview(user)
    await user.click(within(dialog).getByRole('button', { name: '确认提交评级' }))
    expect(submit).toHaveBeenCalledExactlyOnceWith({ studentId: 'student-b', techniqueId: 'single-note', tier: 'B', note: '乙的备注' })
  })

  it('does not revive an old preview after A → B → A or leak its loading flag into the fresh request', async () => {
    const old = deferred<api.RatingPreview>()
    const fresh = deferred<api.RatingPreview>()
    vi.mocked(api.fetchRatingPreview).mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise)
    const user = userEvent.setup()
    render(<RatingPanel {...props()} />)
    await selectStudent(user)
    await user.click(ratingButton())
    await selectStudent(user, 'student-b')
    await selectStudent(user)
    await user.click(ratingButton())
    await act(async () => old.resolve(ratingPreview))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(ratingButton()).toBeDisabled()
    await act(async () => fresh.resolve({ ...ratingPreview, points: 321 }))
    expect(await screen.findByRole('dialog')).toHaveTextContent('321 积分')
  })

  it('ignores late detail and preview failures after unmount', async () => {
    const request = deferred<Detail>()
    vi.mocked(api.fetchTeacherStudentDetail).mockReturnValueOnce(request.promise)
    const onNotice = vi.fn()
    const user = userEvent.setup()
    const first = render(<RatingPanel {...props()} onNotice={onNotice} />)
    await user.selectOptions(picker(), 'student-a')
    first.unmount()
    await act(async () => request.reject(new ApiError(500, '迟到详情错误')))
    expect(onNotice).not.toHaveBeenCalled()
    const preview = deferred<api.RatingPreview>()
    vi.mocked(api.fetchRatingPreview).mockReturnValueOnce(preview.promise)
    const second = render(<RatingPanel {...props()} onNotice={onNotice} />)
    await screen.findByRole('group', { name: '为单音音高评级' })
    await user.click(ratingButton())
    second.unmount()
    await act(async () => preview.reject(new ApiError(500, '迟到预览错误')))
    expect(onNotice).not.toHaveBeenCalled()
  })

  it('shows an unknown-state error instead of actionable unlit skills, then retries the actual detail', async () => {
    vi.mocked(api.fetchTeacherStudentDetail).mockRejectedValueOnce(new ApiError(500, 'synthetic rating error'))
    const user = userEvent.setup()
    render(<RatingPanel {...props()} />)
    await user.selectOptions(picker(), 'student-a')
    expect(await screen.findByRole('alert')).toHaveTextContent('当前状态未知')
    expect(screen.queryByText('未点亮')).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '为单音音高评级' })).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByRole('group', { name: '为单音音高评级' })
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    expect(screen.getByRole('region', { name: '待确认的技能证据' })).toHaveTextContent('青铜 D')
    expect(api.fetchTeacherStudentDetail).toHaveBeenCalledTimes(2)
  })
})

describe('RatingPanel confirmation dialog', () => {
  it('opens the shared modal immediately, preserves focus across parent rerenders, and restores it on Escape', async () => {
    vi.spyOn(HTMLElement.prototype, 'offsetParent', 'get').mockImplementation(function (this: HTMLElement) { return this.parentElement })
    const user = userEvent.setup()
    const initial = props()
    const { rerender } = render(<RatingPanel {...initial} />)
    await selectStudent(user)
    const trigger = ratingButton()
    const dialog = await openPreview(user)
    expect(dialog).toHaveClass('app-dialog-overlay', 'teacher-rating-preview-overlay')
    expect(dialog).toHaveAttribute('aria-modal', 'true')
    expect(within(dialog).getByRole('button', { name: '确认提交评级' })).toHaveFocus()
    await user.tab()
    const cancel = within(dialog).getByRole('button', { name: '取消' })
    expect(cancel).toHaveFocus()
    rerender(<RatingPanel {...initial} onNotice={vi.fn()} />)
    expect(cancel).toHaveFocus()
    await user.tab()
    expect(within(dialog).getByRole('button', { name: '确认提交评级' })).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('restores the preview trigger even if disabling it during the async preview removed browser focus', async () => {
    const request = deferred<api.RatingPreview>()
    vi.mocked(api.fetchRatingPreview).mockReturnValueOnce(request.promise)
    const user = userEvent.setup()
    render(<RatingPanel {...props()} />)
    await selectStudent(user)
    const trigger = ratingButton()
    await user.click(trigger)
    document.body.tabIndex = -1
    document.body.focus()
    document.body.removeAttribute('tabindex')
    expect(trigger).not.toHaveFocus()
    await act(async () => request.resolve(ratingPreview))
    await screen.findByRole('dialog', { name: '评级奖励预览' })
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(trigger).toHaveFocus()
  })

  it('locks student selection, cancel and duplicate submit until the bound write fails, then permits recovery', async () => {
    const request = deferred<api.TeacherRatingResult>()
    const submit = vi.spyOn(api, 'createTeacherRating').mockReturnValue(request.promise)
    const user = userEvent.setup()
    render(<RatingPanel {...props()} />)
    await selectStudent(user)
    await user.type(screen.getByRole('textbox', { name: '评级备注' }), '失败保留备注')
    const dialog = await openPreview(user)
    await user.dblClick(within(dialog).getByRole('button', { name: '确认提交评级' }))
    expect(picker()).toBeDisabled()
    fireEvent.change(picker(), { target: { value: 'student-b' } })
    expect(picker()).toHaveValue('student-a')
    await user.keyboard('{Escape}')
    await user.click(dialog)
    expect(dialog).toBeInTheDocument()
    expect(within(dialog).getByRole('button', { name: '取消' })).toBeDisabled()
    expect(submit).toHaveBeenCalledExactlyOnceWith({ studentId: 'student-a', techniqueId: 'single-note', tier: 'B', note: '失败保留备注' })
    await act(async () => request.reject(new Error('isolated write failed')))
    expect(within(dialog).getByRole('button', { name: '确认提交评级' })).toBeEnabled()
    expect(picker()).toBeEnabled()
    expect(screen.getByRole('textbox', { name: '评级备注' })).toHaveValue('失败保留备注')
    await user.keyboard('{Escape}')
    await selectStudent(user, 'student-b')
    expect(ratingButton()).toBeEnabled()
  })

  it('does not apply a new preset while the original student submission is in flight', async () => {
    const request = deferred<api.TeacherRatingResult>()
    vi.spyOn(api, 'createTeacherRating').mockReturnValue(request.promise)
    const initial = props()
    const user = userEvent.setup()
    const { rerender } = render(<RatingPanel {...initial} preset={{ studentId: 'student-a' }} />)
    await screen.findByRole('group', { name: '为单音音高评级' })
    const dialog = await openPreview(user)
    await user.click(within(dialog).getByRole('button', { name: '确认提交评级' }))
    rerender(<RatingPanel {...initial} preset={{ studentId: 'student-b' }} />)
    expect(picker()).toHaveValue('student-a')
    expect(dialog).toBeInTheDocument()
    await act(async () => request.resolve({ ...pendingResult, rewardPending: false }))
    expect(api.createTeacherRating).toHaveBeenCalledExactlyOnceWith({ studentId: 'student-a', techniqueId: 'single-note', tier: 'B' })
  })
})

describe('RatingPanel pending awards and navigation drafts', () => {
  it('restores deduplicated pending awards from detail on remount, isolates students and reloads after retry', async () => {
    let awarded = false
    vi.mocked(api.fetchTeacherStudentDetail).mockImplementation((id) => Promise.resolve(detail(id, {
      pendingRatingAwards: id === 'student-a' && !awarded ? [pendingAward, pendingAward, { ...pendingAward, ratingId: 'wrong-owner', studentId: 'student-b' }] : [],
    })))
    const retry = vi.spyOn(api, 'retryTeacherRatingAward').mockImplementation(async () => { awarded = true; return { awarded: { points: 120, medalItemId: 'gold' }, alreadyAwarded: false, points: 120 } })
    const user = userEvent.setup()
    const first = render(<RatingPanel {...props()} preset={{ studentId: 'student-a' }} />)
    expect(await screen.findAllByRole('button', { name: '补发奖励' })).toHaveLength(1)
    await selectStudent(user, 'student-b')
    expect(screen.queryByRole('button', { name: '补发奖励' })).not.toBeInTheDocument()
    first.unmount()
    render(<RatingPanel {...props()} preset={{ studentId: 'student-a' }} />)
    await user.click(await screen.findByRole('button', { name: '补发奖励' }))
    await vi.waitFor(() => expect(screen.queryByRole('button', { name: '补发奖励' })).not.toBeInTheDocument())
    expect(retry).toHaveBeenCalledExactlyOnceWith('pending-a')
    expect(api.fetchTeacherStudentDetail).toHaveBeenCalledTimes(4)
    expect(picker()).toHaveValue('student-a')
  })

  it('keeps an immediate pending result during reload and deduplicates it against the server response', async () => {
    const reload = deferred<Detail>()
    vi.mocked(api.fetchTeacherStudentDetail).mockResolvedValueOnce(detail('student-a')).mockReturnValueOnce(reload.promise)
    vi.spyOn(api, 'createTeacherRating').mockResolvedValue(pendingResult)
    const user = userEvent.setup()
    render(<RatingPanel {...props()} />)
    await selectStudent(user)
    const dialog = await openPreview(user)
    await user.click(within(dialog).getByRole('button', { name: '确认提交评级' }))
    expect(await screen.findAllByRole('button', { name: '补发奖励' })).toHaveLength(1)
    await act(async () => reload.resolve(detail('student-a', { pendingRatingAwards: [pendingAward] })))
    expect(screen.getAllByRole('button', { name: '补发奖励' })).toHaveLength(1)
    await selectStudent(user, 'student-b')
    expect(screen.queryByRole('button', { name: '补发奖励' })).not.toBeInTheDocument()
  })

  it('retains the immediate pending result per student when an older server omits pendingRatingAwards', async () => {
    vi.spyOn(api, 'createTeacherRating').mockResolvedValue(pendingResult)
    const user = userEvent.setup()
    render(<RatingPanel {...props()} />)
    await selectStudent(user)
    const dialog = await openPreview(user)
    await user.click(within(dialog).getByRole('button', { name: '确认提交评级' }))
    await screen.findByRole('button', { name: '补发奖励' })
    await selectStudent(user, 'student-b')
    expect(screen.queryByRole('button', { name: '补发奖励' })).not.toBeInTheDocument()
    await selectStudent(user)
    expect(await screen.findAllByRole('button', { name: '补发奖励' })).toHaveLength(1)
  })

  it('reloads real award state after a failed retry and does not allow concurrent retry clicks', async () => {
    const request = deferred<api.RetryAwardResult>()
    vi.mocked(api.fetchTeacherStudentDetail).mockResolvedValue(detail('student-a', { pendingRatingAwards: [pendingAward] }))
    const retry = vi.spyOn(api, 'retryTeacherRatingAward').mockReturnValue(request.promise)
    const user = userEvent.setup()
    render(<RatingPanel {...props()} preset={{ studentId: 'student-a' }} />)
    await user.dblClick(await screen.findByRole('button', { name: '补发奖励' }))
    expect(screen.getByRole('button', { name: '补发中…' })).toBeDisabled()
    await act(async () => request.reject(new ApiError(500, 'synthetic retry failed')))
    expect(await screen.findByRole('button', { name: '补发奖励' })).toBeEnabled()
    expect(retry).toHaveBeenCalledOnce()
    expect(api.fetchTeacherStudentDetail).toHaveBeenCalledTimes(2)
  })

  it('keeps per-student notes and selection across remounts without resetting on an equivalent preset refresh or sharing teachers', async () => {
    const user = userEvent.setup()
    const initial = props()
    const onSelectionChange = vi.fn()
    const first = render(<RatingPanel {...initial} preset={{ studentId: 'student-a', techniqueId: 'single-note' }} onSelectionChange={onSelectionChange} />)
    await user.type(await screen.findByRole('textbox', { name: '评级备注' }), '甲的备注')
    first.rerender(<RatingPanel {...initial} preset={{ studentId: 'student-a', techniqueId: 'single-note' }} onSelectionChange={onSelectionChange} />)
    expect(screen.getByRole('textbox', { name: '评级备注' })).toHaveValue('甲的备注')
    await selectStudent(user, 'student-b')
    expect(screen.getByRole('textbox', { name: '评级备注' })).toHaveValue('')
    await user.type(screen.getByRole('textbox', { name: '评级备注' }), '乙的备注')
    await selectStudent(user)
    expect(screen.getByRole('textbox', { name: '评级备注' })).toHaveValue('甲的备注')
    await user.selectOptions(screen.getByRole('combobox', { name: '查看哪项技巧的证据' }), 'chord')
    expect(onSelectionChange).toHaveBeenLastCalledWith('student-a', 'chord')
    first.unmount()
    const second = render(<RatingPanel {...initial} />)
    expect(picker()).toHaveValue('student-a')
    expect(await screen.findByRole('textbox', { name: '评级备注' })).toHaveValue('甲的备注')
    expect(screen.getByRole('combobox', { name: '查看哪项技巧的证据' })).toHaveValue('chord')
    await selectStudent(user, 'student-b')
    expect(screen.getByRole('textbox', { name: '评级备注' })).toHaveValue('乙的备注')
    second.unmount()
    setSessionUser({ id: 'teacher-b', username: 'teacher-b', displayName: '乙老师', roles: ['teacher'] })
    render(<RatingPanel {...initial} />)
    expect(picker()).toHaveValue('')
    await selectStudent(user)
    expect(screen.getByRole('textbox', { name: '评级备注' })).toHaveValue('')
  })

  it('normalizes machine video titles and opens the exact evidence video with its student identity', async () => {
    const evidence = detail('student-a')
    evidence.videos[0].title = 'IMG_6012.mov'
    vi.mocked(api.fetchTeacherStudentDetail).mockResolvedValue(evidence)
    const onOpenVideos = vi.fn()
    const user = userEvent.setup()
    render(<RatingPanel {...props()} onOpenVideos={onOpenVideos} />)
    await selectStudent(user)
    expect(screen.queryByText(/IMG_6012/)).not.toBeInTheDocument()
    expect(screen.getByText(/《练习视频》/)).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '去视频区查看' }))
    expect(onOpenVideos).toHaveBeenCalledExactlyOnceWith({ videoId: 'video-student-a', studentId: 'student-a', studentUsername: 'a' })
  })
})
