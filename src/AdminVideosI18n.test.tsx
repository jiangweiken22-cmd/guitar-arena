import React from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { AdminVideosPage } from './components/admin/AdminVideosPage'
import i18n from './i18n'
import { adminVideosChinese, adminVideosEnglish } from './i18n/adminVideosResources'
import * as adminApi from './lib/api/admin'

vi.mock('./lib/api/admin', async (original) => ({
  ...await original<typeof import('./lib/api/admin')>(),
  fetchAdminVideos: vi.fn(),
  fetchAdminVideoDuplicates: vi.fn(),
  fetchAdminMedia: vi.fn(),
}))

async function language(value: 'zh' | 'en') {
  await act(async () => { await i18n.changeLanguage(value) })
}

describe('后台视频与点评页中英文', () => {
  beforeEach(async () => {
    await i18n.changeLanguage('zh')
    vi.mocked(adminApi.fetchAdminVideos).mockResolvedValue({ videos: [], total: 0, page: 1, pageSize: 20 })
    vi.mocked(adminApi.fetchAdminVideoDuplicates).mockResolvedValue({ candidates: [], links: [] })
    vi.mocked(adminApi.fetchAdminMedia).mockResolvedValue({ items: [], total: 0, page: 1, pageSize: 20 })
  })

  afterEach(async () => { cleanup(); vi.clearAllMocks(); await i18n.changeLanguage('zh') })

  it('切换语言只重译固定界面，不重新读取视频列表', async () => {
    render(<AdminVideosPage />)
    expect(await screen.findByRole('heading', { name: '视频与点评' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '上传记录' })).toBeInTheDocument()
    expect(adminApi.fetchAdminVideos).toHaveBeenCalledTimes(1)

    await language('en')
    expect(screen.getByRole('heading', { name: 'Videos and reviews' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Upload records' })).toBeInTheDocument()
    expect(screen.getByText('No records match these filters.')).toBeInTheDocument()
    expect(adminApi.fetchAdminVideos).toHaveBeenCalledTimes(1)
  })

  it('词典键完全对应且英文固定文案不含中文', () => {
    expect(Object.keys(adminVideosChinese).sort()).toEqual(Object.keys(adminVideosEnglish).sort())
    for (const [key, value] of Object.entries(adminVideosEnglish)) {
      expect(value.trim(), key).not.toBe('')
      expect(value, key).not.toMatch(/[\p{Script=Han}]/u)
      const placeholders = (copy: string) => [...copy.matchAll(/{{(\w+)}}/g)].map((match) => match[1]).sort()
      expect(placeholders(value), key).toEqual(placeholders(key))
    }
  })

  it('切换语言保留学员账号、视频标题和点评摘要原文', async () => {
    vi.mocked(adminApi.fetchAdminVideos).mockResolvedValueOnce({ videos: [{
      kind: 'archive', ref: 'video:1', id: 'video-1', userId: 'user-1', username: '学员原名', displayName: '学员显示名',
      title: '欢乐颂 周一', scoreId: null, scoreTitle: '练习曲谱', createdAt: '2026-10-16T01:02:03Z',
      mediaState: 'available', aiStatus: 'succeeded', teacherStatus: 'commented', reviewCount: 1,
      latestSummary: '节奏稳定，按弦干净。', linkedDuplicateCount: 0,
    }], total: 1, page: 1, pageSize: 20 })
    render(<AdminVideosPage />)
    expect(await screen.findByText('欢乐颂 周一')).toBeInTheDocument()
    await language('en')
    expect(screen.getByText('欢乐颂 周一')).toBeInTheDocument()
    expect(screen.getByText('学员显示名')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: 'Video records' })).toHaveTextContent('练习曲谱')
    expect(screen.getByRole('table', { name: 'Video records' })).toHaveTextContent('Playable')
    expect(screen.getByRole('heading', { name: 'Videos and reviews' })).toBeInTheDocument()
    expect(adminApi.fetchAdminVideos).toHaveBeenCalledTimes(1)
  })
})
