import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { setSessionUser } from '../../lib/api/auth'
import { API_BASE, ApiError } from '../../lib/api/client'
import * as api from '../../lib/api/teacher'
import type { VideoMediaState } from '../../lib/videoHistory'
import { beginSession } from '../../domain/accounts'
import { createMockPracticeServer } from '../../test/mockPracticeServer'
import { mockApiFetch } from '../../test/mockAuth'
import { VideoReviewPanel } from './VideoReviewPanel'

const video: api.TeacherVideoRow = {
  id: 'video-a', title: '甲的练习', studentUsername: 'a', studentDisplayName: '学员甲',
  status: 'submitted', filePath: null, aiComment: null, teacherComment: null, createdAt: '2026-10-28T00:00:00Z',
}
const secondVideo: api.TeacherVideoRow = { ...video, id: 'video-b', title: '乙的练习', studentUsername: 'b', studentDisplayName: '学员乙' }

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail })
  return { promise, resolve, reject }
}

function signIn(id = 'teacher-a') {
  setSessionUser({ id, username: id, displayName: id, roles: ['teacher'], learnerProfile: null })
}

function props() { return { onChanged: vi.fn(), onNotice: vi.fn() } }

async function openVideo(title = video.title) {
  const row = (await screen.findByText(title)).closest('li')!
  await userEvent.click(within(row).getByRole('button', { name: /点评|查看\/修改评语/ }))
  return screen.getByRole('textbox', { name: '老师评语' })
}

beforeEach(async () => {
  localStorage.clear()
  sessionStorage.clear()
  signIn()
  await i18n.changeLanguage('zh')
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('视频列表与请求身份', () => {
  it('读取失败不声称从未提交视频，重试后才呈现真实列表', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockRejectedValueOnce(new ApiError(500, '视频服务暂不可用')).mockResolvedValueOnce([video])
    render(<VideoReviewPanel {...props()} />)
    expect(await screen.findByRole('alert')).toHaveTextContent('视频服务暂不可用')
    expect(screen.queryByText('学员还没有提交过视频。')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByText(video.title)).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('只有成功读取空列表才显示空态', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([])
    render(<VideoReviewPanel {...props()} />)
    expect(await screen.findByText('学员还没有提交过视频。')).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('离开面板后迟到的读取失败不再发通知', async () => {
    const load = deferred<api.TeacherVideoRow[]>()
    vi.spyOn(api, 'fetchTeacherVideos').mockReturnValue(load.promise)
    const callbacks = props()
    const view = render(<VideoReviewPanel {...callbacks} />)
    view.unmount()
    await act(async () => load.reject(new ApiError(500, '旧账号的读取错误')))
    expect(callbacks.onNotice).not.toHaveBeenCalled()
  })

  it('账号切换后不接收旧账号的视频列表', async () => {
    const oldLoad = deferred<api.TeacherVideoRow[]>()
    vi.spyOn(api, 'fetchTeacherVideos').mockReturnValueOnce(oldLoad.promise).mockResolvedValueOnce([secondVideo])
    const callbacks = props()
    const view = render(<VideoReviewPanel {...callbacks} />)
    signIn('teacher-b')
    view.rerender(<VideoReviewPanel {...callbacks} />)
    expect(await screen.findByText(secondVideo.title)).toBeInTheDocument()
    await act(async () => oldLoad.resolve([video]))
    expect(screen.queryByText(video.title)).not.toBeInTheDocument()
    expect(screen.getByText(secondVideo.title)).toBeInTheDocument()
  })
})

describe('视频评语草稿版本', () => {
  it('保存期间新增的输入在旧响应后保留，返回列表及重新挂载后仍可恢复', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video])
    const save = deferred<{ id: string; teacherComment: string }>()
    vi.spyOn(api, 'createTeacherComment').mockReturnValue(save.promise)
    const callbacks = props()
    const user = userEvent.setup()
    const view = render(<VideoReviewPanel {...callbacks} />)
    const editor = await openVideo()
    await user.type(editor, '首次评语')
    await user.click(screen.getByRole('button', { name: '保存评语' }))
    await user.type(editor, '，保存中的新输入')
    await act(async () => save.resolve({ id: video.id, teacherComment: '首次评语' }))
    expect(editor).toHaveValue('首次评语，保存中的新输入')
    await user.click(screen.getByRole('button', { name: '返回视频列表' }))
    expect(await openVideo()).toHaveValue('首次评语，保存中的新输入')
    view.unmount()
    render(<VideoReviewPanel {...callbacks} />)
    expect(await openVideo()).toHaveValue('首次评语，保存中的新输入')
  })

  it('保存后清空再重写相同内容也属于新版草稿，不能按文本相等删除', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video])
    const save = deferred<{ id: string; teacherComment: string }>()
    vi.spyOn(api, 'createTeacherComment').mockReturnValue(save.promise)
    const callbacks = props()
    const user = userEvent.setup()
    const view = render(<VideoReviewPanel {...callbacks} />)
    const editor = await openVideo()
    await user.type(editor, '同样的文字')
    await user.click(screen.getByRole('button', { name: '保存评语' }))
    await user.clear(editor)
    await user.type(editor, '同样的文字')
    await act(async () => save.resolve({ id: video.id, teacherComment: '同样的文字' }))
    view.unmount()
    render(<VideoReviewPanel {...callbacks} />)
    expect(await openVideo()).toHaveValue('同样的文字')
  })

  it('编辑器卸载重开产生的新草稿不会被旧编辑器的保存响应删除', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video])
    const save = deferred<{ id: string; teacherComment: string }>()
    vi.spyOn(api, 'createTeacherComment').mockReturnValue(save.promise)
    const user = userEvent.setup()
    const callbacks = props()
    const view = render(<VideoReviewPanel {...callbacks} />)
    await user.type(await openVideo(), '请求中的评语')
    await user.click(screen.getByRole('button', { name: '保存评语' }))
    await user.click(screen.getByRole('button', { name: '返回视频列表' }))
    const reopened = await openVideo()
    await user.clear(reopened)
    await user.type(reopened, '重开后的新版草稿')
    await act(async () => save.resolve({ id: video.id, teacherComment: '请求中的评语' }))
    expect(reopened).toHaveValue('重开后的新版草稿')
    view.unmount()
    render(<VideoReviewPanel {...callbacks} />)
    expect(await openVideo()).toHaveValue('重开后的新版草稿')
  })

  it('没有后续编辑时只清理成功请求对应的草稿', async () => {
    const load = vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video])
    vi.spyOn(api, 'createTeacherComment').mockResolvedValue({ id: video.id, teacherComment: '已成功保存' })
    const callbacks = props()
    const user = userEvent.setup()
    const view = render(<VideoReviewPanel {...callbacks} />)
    await user.type(await openVideo(), '已成功保存')
    await user.click(screen.getByRole('button', { name: '保存评语' }))
    await screen.findByRole('button', { name: '保存修改' })
    view.unmount()
    load.mockResolvedValue([{ ...video, teacherComment: '服务端的新评语' }])
    render(<VideoReviewPanel {...callbacks} />)
    expect(await openVideo()).toHaveValue('服务端的新评语')
  })

  it('草稿按老师账号与视频隔离，不导入无法确认所属老师的旧共享草稿', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video, secondVideo])
    localStorage.setItem(`tingxian-teacher-comment-draft:${video.id}`, '旧共享草稿')
    const callbacks = props()
    const user = userEvent.setup()
    let view = render(<VideoReviewPanel {...callbacks} />)
    expect(await openVideo()).toHaveValue('')
    await user.type(screen.getByRole('textbox', { name: '老师评语' }), '甲老师的草稿')
    await user.click(screen.getByRole('button', { name: '返回视频列表' }))
    expect(await openVideo(secondVideo.title)).toHaveValue('')
    view.unmount()
    signIn('teacher-b')
    view = render(<VideoReviewPanel {...callbacks} />)
    expect(await openVideo()).toHaveValue('')
    await user.type(screen.getByRole('textbox', { name: '老师评语' }), '乙老师的草稿')
    view.unmount()
    signIn()
    render(<VideoReviewPanel {...callbacks} />)
    expect(await openVideo()).toHaveValue('甲老师的草稿')
  })

  it('已保存评语被清空后的空草稿也能重挂恢复，不回填旧评语', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([{ ...video, teacherComment: '旧的已保存评语' }])
    const callbacks = props()
    const user = userEvent.setup()
    const view = render(<VideoReviewPanel {...callbacks} />)
    await user.clear(await openVideo())
    view.unmount()
    render(<VideoReviewPanel {...callbacks} />)
    expect(await openVideo()).toHaveValue('')
  })

  it('离开面板后保存与已读的迟到响应不发通知或刷新新面板', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video])
    const save = deferred<{ id: string; teacherComment: string }>()
    const read = deferred<{ id: string; readAt: string }>()
    vi.spyOn(api, 'createTeacherComment').mockReturnValue(save.promise)
    vi.spyOn(api, 'markTeacherVideoRead').mockReturnValue(read.promise)
    const callbacks = props()
    const user = userEvent.setup()
    const view = render(<VideoReviewPanel {...callbacks} />)
    await user.type(await openVideo(), '已提交的评语')
    await user.click(screen.getByRole('button', { name: '保存评语' }))
    await user.click(screen.getByRole('button', { name: '标记已读' }))
    view.unmount()
    await act(async () => {
      save.resolve({ id: video.id, teacherComment: '已提交的评语' })
      read.resolve({ id: video.id, readAt: '2026-10-28T01:00:00Z' })
    })
    expect(callbacks.onNotice).not.toHaveBeenCalled()
    expect(callbacks.onChanged).not.toHaveBeenCalled()
  })

  it('旧视频的保存结果只更新该行，不覆盖当前另一个视频的输入', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video, secondVideo])
    const save = deferred<{ id: string; teacherComment: string }>()
    vi.spyOn(api, 'createTeacherComment').mockReturnValue(save.promise)
    const callbacks = props()
    const user = userEvent.setup()
    render(<VideoReviewPanel {...callbacks} />)
    await user.type(await openVideo(), '甲的评语')
    await user.click(screen.getByRole('button', { name: '保存评语' }))
    await user.click(screen.getByRole('button', { name: '返回视频列表' }))
    await user.type(await openVideo(secondVideo.title), '乙的新草稿')
    await act(async () => save.resolve({ id: video.id, teacherComment: '甲的评语' }))
    expect(screen.getByRole('textbox', { name: '老师评语' })).toHaveValue('乙的新草稿')
    expect(within(screen.getByText(video.title).closest('li')!).getByText('已点评')).toBeInTheDocument()
    expect(within(screen.getAllByText(secondVideo.title)[0].closest('li')!).getByText('待点评')).toBeInTheDocument()
  })
})

describe('评语保存顺序与真实客户端契约', () => {
  it('同一视频重开后新保存先完成，迟到的旧保存不能把已保存评语倒退', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video])
    const oldSave = deferred<{ id: string; teacherComment: string }>()
    const newSave = deferred<{ id: string; teacherComment: string }>()
    vi.spyOn(api, 'createTeacherComment').mockReturnValueOnce(oldSave.promise).mockReturnValueOnce(newSave.promise)
    const user = userEvent.setup()
    render(<VideoReviewPanel {...props()} />)
    await user.type(await openVideo(), '旧请求的评语')
    await user.click(screen.getByRole('button', { name: '保存评语' }))
    await user.click(screen.getByRole('button', { name: '返回视频列表' }))
    const editor = await openVideo()
    await user.clear(editor)
    await user.type(editor, '最新保存的评语')
    await user.click(screen.getByRole('button', { name: '保存评语' }))
    await act(async () => newSave.resolve({ id: video.id, teacherComment: '最新保存的评语' }))
    await act(async () => oldSave.resolve({ id: video.id, teacherComment: '旧请求的评语' }))
    await user.click(screen.getByRole('button', { name: '返回视频列表' }))
    expect(await openVideo()).toHaveValue('最新保存的评语')
  })

  it('实际客户端保存与已读沿用原端点、载荷和幂等键，重挂从服务端读回已保存评语', async () => {
    const server = createMockPracticeServer()
    beginSession('teacher-a')
    server.seedTeacherStudent('a')
    const seeded = server.seedTeacherVideo('a', { title: video.title, aiComment: null })
    mockApiFetch(server.handler)
    const callbacks = props()
    const user = userEvent.setup()
    const view = render(<VideoReviewPanel {...callbacks} />)
    await user.type(await openVideo(), '保存到隔离服务端的评语')
    await user.click(screen.getByRole('button', { name: '保存评语' }))
    await screen.findByRole('button', { name: '保存修改' })
    await user.click(screen.getByRole('button', { name: '标记已读' }))
    expect(await screen.findByText(/已读 ·/)).toBeInTheDocument()
    const writes = server.calls.filter((call) => call.method === 'POST')
    expect(writes).toEqual([
      { path: `${API_BASE}/teacher/comments`, method: 'POST', body: { videoId: seeded.id, comment: '保存到隔离服务端的评语' }, idempotencyKey: expect.any(String) },
      { path: `${API_BASE}/teacher/videos/${seeded.id}/read`, method: 'POST', body: {}, idempotencyKey: expect.any(String) },
    ])
    view.unmount()
    render(<VideoReviewPanel {...callbacks} />)
    expect(await openVideo()).toHaveValue('保存到隔离服务端的评语')
    expect(screen.getByRole('button', { name: '标记已读' })).toBeInTheDocument()
  })
})

describe('视频媒体事实与标题', () => {
  it('列表与详情统一隐藏原始 UUID 文件标题', async () => {
    const rawTitle = 'f_f56a6071-969f-4baf-9d0f-e6ba22e2f6bc.mp4'
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([{ ...video, title: rawTitle }])
    render(<VideoReviewPanel {...props()} />)
    await userEvent.click(await screen.findByRole('button', { name: '点评' }))
    expect(screen.getByRole('region', { name: '练习视频' })).toBeInTheDocument()
    expect(screen.queryByText(rawTitle)).not.toBeInTheDocument()
  })

  it.each<{ state: VideoMediaState; message: RegExp }>([
    { state: 'not-uploaded', message: /视频尚未上传/ },
    { state: 'uploading', message: /视频正在上传/ },
    { state: 'available', message: /未返回播放地址/ },
    { state: 'upload-failed', message: /视频上传失败/ },
    { state: 'expired', message: /云端视频已到期/ },
    { state: 'missing', message: /云端文件缺失/ },
    { state: 'unknown', message: /媒体状态未知/ },
  ])('$state 空路径只展示该媒体事实，不推测学员设备或清理时间', async ({ state, message }) => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([{ ...video, mediaState: state }])
    const { container } = render(<VideoReviewPanel {...props()} />)
    await openVideo()
    expect(screen.getByText(message)).toBeInTheDocument()
    expect(screen.queryByText(/仍在学员设备|清理时间|上传时间/)).not.toBeInTheDocument()
    expect(container.querySelector('video')).not.toBeInTheDocument()
    expect(screen.getByRole('textbox', { name: '老师评语' })).toBeEnabled()
  })

  it('旧服务端空路径回退未知状态，不伪造过期或本机副本', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video])
    render(<VideoReviewPanel {...props()} />)
    await openVideo()
    expect(screen.getByText(/暂无可播放的视频文件.*媒体状态未知/)).toBeInTheDocument()
    expect(screen.queryByText(/仍在学员设备|已到期|清理时间/)).not.toBeInTheDocument()
  })

  it.each([true, false])('可用路径能播放并在真实播放错误后诚实降级（显式状态=%s）', async (explicitState) => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([{ ...video, filePath: '/media/video-a.mp4', ...(explicitState ? { mediaState: 'available' as const } : {}) }])
    const { container } = render(<VideoReviewPanel {...props()} />)
    await openVideo()
    const player = container.querySelector('video')!
    expect(player).toHaveAttribute('src', '/media/video-a.mp4')
    expect(player).toHaveAttribute('controls')
    fireEvent.error(player)
    expect(screen.getByText('这段视频暂时无法播放（文件不可达）。')).toBeInTheDocument()
  })

  it('过期即使残留路径也不播放，只显示服务端实际提供的清理时间', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([{ ...video, filePath: '/media/expired.mp4', mediaState: 'expired', mediaCleanedAt: '2026-10-20T09:30:00Z' }])
    const { container } = render(<VideoReviewPanel {...props()} />)
    await openVideo()
    expect(screen.getByText(/云端视频已到期/)).toBeInTheDocument()
    expect(screen.getByText('清理时间：2026-10-20 09:30')).toBeInTheDocument()
    expect(container.querySelector('video')).not.toBeInTheDocument()
  })
})

describe('评级证据精确视频跳转', () => {
  it('按 videoId 打开确切视频，应用可选学员过滤并提供返回评级回调', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video, secondVideo, { ...video, id: 'video-a-older', title: '甲更早的练习' }])
    const onBackToRating = vi.fn()
    render(<VideoReviewPanel {...props()} initialTarget={{ videoId: 'video-a-older', studentUsername: 'a', requestId: 1 }} onBackToRating={onBackToRating} />)
    expect(await screen.findByRole('region', { name: '甲更早的练习' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '按学员筛选视频' })).toHaveValue('a')
    expect(screen.queryByText(secondVideo.title)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '返回评级' }))
    expect(onBackToRating).toHaveBeenCalledOnce()
  })

  it('不带 username 时也必须按 videoId 打开，而不是第一条视频', async () => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video, secondVideo])
    render(<VideoReviewPanel {...props()} initialTarget={{ videoId: secondVideo.id, requestId: 2 }} />)
    expect(await screen.findByRole('region', { name: secondVideo.title })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '按学员筛选视频' })).toHaveValue('')
  })

  it.each([
    { videoId: 'not-authorized', studentUsername: 'a', requestId: 3 },
    { videoId: secondVideo.id, studentUsername: 'a', requestId: 4 },
  ])('视频不存在或学员身份不匹配时明确不可见，不自动打开其他视频', async (initialTarget) => {
    vi.spyOn(api, 'fetchTeacherVideos').mockResolvedValue([video, secondVideo])
    render(<VideoReviewPanel {...props()} initialTarget={initialTarget} />)
    expect(await screen.findByText('此视频不存在或当前不可见。')).toBeInTheDocument()
    expect(screen.queryByRole('textbox', { name: '老师评语' })).not.toBeInTheDocument()
  })

  it('加载中目标变化只打开最新目标，相同视频的新 requestId 可以再次打开', async () => {
    const load = deferred<api.TeacherVideoRow[]>()
    vi.spyOn(api, 'fetchTeacherVideos').mockReturnValue(load.promise)
    const callbacks = props()
    const user = userEvent.setup()
    const view = render(<VideoReviewPanel {...callbacks} initialTarget={{ videoId: video.id, requestId: 5 }} />)
    view.rerender(<VideoReviewPanel {...callbacks} initialTarget={{ videoId: secondVideo.id, requestId: 6 }} />)
    await act(async () => load.resolve([video, secondVideo]))
    expect(screen.getByRole('region', { name: secondVideo.title })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '返回视频列表' }))
    expect(screen.queryByRole('textbox', { name: '老师评语' })).not.toBeInTheDocument()
    view.rerender(<VideoReviewPanel {...callbacks} initialTarget={{ videoId: secondVideo.id, requestId: 7 }} />)
    expect(await screen.findByRole('region', { name: secondVideo.title })).toBeInTheDocument()
  })
})
