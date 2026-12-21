/**
 * 技能参考视频库(示范视频服务端化):
 * - 上传成功走服务端(POST /teacher/reference-videos/upload),列表标注「服务端 · 所有绑定学员可见」;
 * - 服务端不可用(5xx/断网)降级本机 IndexedDB,如实标注「本机」,旧本机条目不丢;
 * - 内容类失败(413/415)如实报错,不降级假装成功。
 */

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockApiFetch } from '../../test/mockAuth'
import { loadSkillVideoLibrary, saveSkillVideoLibrary } from '../../lib/skillVideos'
import { SkillVideoAdmin } from './SkillVideoAdmin'

afterEach(cleanup)

/* fake-indexeddb 在同一文件内跨用例持久:每个用例前清空本机参考视频库,互不影响 */
beforeEach(async () => { await saveSkillVideoLibrary([]) })

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function pickSkillAndUpload(file: File) {
  fireEvent.change(screen.getByLabelText('选择技能'), { target: { value: 'chord' } })
  const input = document.querySelector<HTMLInputElement>('.teacher-ref-upload input[type=file]')
  expect(input).toBeTruthy()
  fireEvent.change(input!, { target: { files: [file] } })
}

describe('技能参考视频(服务端化)', () => {
  it('上传成功走服务端:登记后可播放 /media URL,列表标注「服务端 · 所有绑定学员可见」', async () => {
    const rows: Array<{ id: string; techniqueId: string; title: string; filePath: string; createdAt: string }> = []
    mockApiFetch((path, method, body) => {
      if (path === '/api/v1/reference-videos' && method === 'GET') return json({ referenceVideos: rows })
      if (path === '/api/v1/teacher/reference-videos/upload' && method === 'POST') {
        const row = {
          id: 'rv-1',
          techniqueId: String(body.techniqueId),
          title: String(body.fileName),
          filePath: `/media/reference-videos/mock-laoshi/${crypto.randomUUID()}.mp4`,
          createdAt: new Date().toISOString(),
        }
        rows.push(row)
        return json({ referenceVideo: { id: row.id, techniqueId: row.techniqueId, title: row.title, filePath: row.filePath } }, 201)
      }
      return undefined
    })
    const notice = vi.fn()
    render(<SkillVideoAdmin onNotice={notice} />)
    pickSkillAndUpload(new File(['fake-mp4'], 'demo.mp4', { type: 'video/mp4' }))
    await waitFor(() => expect(notice).toHaveBeenCalledWith(expect.stringContaining('已上传到服务端'), expect.any(Object)))
    expect(notice).toHaveBeenCalledWith(expect.stringContaining('所有绑定学员可见'), expect.any(Object))
    expect(await screen.findByText(/服务端 · 所有绑定学员可见/)).toBeInTheDocument()
    expect(screen.getByText('demo.mp4')).toBeInTheDocument()
    /* 服务端成功时不写本机库 */
    expect(await loadSkillVideoLibrary()).toEqual([])
  })

  it('服务端不可用:降级保存本机并如实标注「本机」,提示学员端暂时看不到', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/reference-videos' && method === 'GET') return json({ error: '服务器开小差了' }, 500)
      if (path === '/api/v1/teacher/reference-videos/upload' && method === 'POST') return json({ error: '服务器开小差了，请稍后再试' }, 500)
      return undefined
    })
    const notice = vi.fn()
    render(<SkillVideoAdmin onNotice={notice} />)
    /* 列表拉取失败即提示服务端不可用 */
    expect(await screen.findByText(/服务端暂不可用/)).toBeInTheDocument()
    pickSkillAndUpload(new File(['fake-mp4'], 'offline.mp4', { type: 'video/mp4' }))
    await waitFor(() => expect(notice).toHaveBeenCalledWith(expect.stringContaining('已保存到本机'), expect.any(Object)))
    expect(await screen.findByText(/本机（仅这台设备可见）/)).toBeInTheDocument()
    const local = await loadSkillVideoLibrary()
    expect(local.length).toBe(1)
    expect(local[0].fileName).toBe('offline.mp4')
  })

  it('内容类失败(413 超上限)如实报错,不降级到本机假装成功', async () => {
    mockApiFetch((path, method) => {
      if (path === '/api/v1/reference-videos' && method === 'GET') return json({ referenceVideos: [] })
      if (path === '/api/v1/teacher/reference-videos/upload' && method === 'POST') return json({ error: '视频超过 100MB 大小上限' }, 413)
      return undefined
    })
    const notice = vi.fn()
    render(<SkillVideoAdmin onNotice={notice} />)
    pickSkillAndUpload(new File(['fake-mp4'], 'big.mp4', { type: 'video/mp4' }))
    await waitFor(() => expect(notice).toHaveBeenCalledWith(expect.stringContaining('视频超过 100MB 大小上限'), expect.any(Object)))
    expect(await loadSkillVideoLibrary()).toEqual([])
  })
})
