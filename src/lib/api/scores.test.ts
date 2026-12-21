/**
 * P3 曲谱媒体/识谱契约客户端与 mock 服务端的对齐测试:
 * /media 上传(类型/大小/pageCount/幂等键)、recognize(422/503/草稿)、
 * pushPatchScore(PATCH 回写 + 版本 +1)、pushNewScore 携带 sourceKind/pageCount。
 */

import { beforeEach, describe, expect, it } from 'vitest'

import { beginSession } from '../../domain/accounts'
import { clearLocalData, getAllRecords } from '../db'
import { setSessionUser } from './auth'
import { ApiError } from './client'
import { getAllRecordsAny } from '../db'
import {
  createServerScoreForRecognition,
  normalizeRecognizedDraft,
  recognizeErrorMessage,
  recognizeScore,
  uploadMedia,
  uploadMediaBestEffort,
} from './scores'
import { hydrateServerScore, pushNewScore, pushPatchScore, reconcileScoreLinks } from './scoreSync'
import { createMockPracticeServer } from '../../test/mockPracticeServer'
import { mockApiFetch, mockNonApiFetch } from '../../test/mockAuth'

const PNG_BASE64 = btoa('fake-png-bytes')
/** 两页 PDF(含两个 /Type /Page 页面对象)。 */
const PDF_BASE64 = btoa('%PDF-1.4\n1 0 obj<</Type /Page>>\n2 0 obj<</Type /Page>>\n%%EOF')

function loginAsKen() {
  beginSession('ken')
  setSessionUser({ id: 'mock-ken', username: 'ken', displayName: 'Ken', roles: ['learner'], learnerProfile: null })
}

describe('P3 曲谱媒体与识谱契约', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.clear()
    window.localStorage.clear()
    loginAsKen()
    mockNonApiFetch(() => Promise.reject(new Error('offline')))
  })

  it('POST /media 上传图片:带幂等键,返回 path/kind/bytes', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)

    const media = await uploadMedia({ fileName: 'song.png', mimeType: 'image/png', base64: PNG_BASE64 })

    expect(media.kind).toBe('image')
    expect(media.path).toBe('/media/mock-user/song.png')
    expect(media.bytes).toBe('fake-png-bytes'.length)
    const call = server.calls.find((entry) => entry.path === '/api/v1/media')
    expect(call?.method).toBe('POST')
    expect(call?.idempotencyKey).toBeTruthy()
  })

  it('POST /media 上传 PDF:kind=pdf 且按内容数出页数', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)

    const media = await uploadMedia({ fileName: 'book.pdf', mimeType: 'application/pdf', base64: PDF_BASE64 })

    expect(media.kind).toBe('pdf')
    expect(media.pageCount).toBe(2)
  })

  it('POST /media 拒绝不支持的类型与超大文件', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)

    await expect(uploadMedia({ fileName: 'a.gif', mimeType: 'image/gif', base64: PNG_BASE64 }))
      .rejects.toMatchObject({ status: 400 })
    const bigBase64 = btoa('x'.repeat(10 * 1024 * 1024 + 8))
    await expect(uploadMedia({ fileName: 'big.png', mimeType: 'image/png', base64: bigBase64 }))
      .rejects.toMatchObject({ status: 400 })
  })

  it('uploadMediaBestEffort 断网时落 outbox(固定幂等键),不丢文件', async () => {
    mockApiFetch(() => { throw new TypeError('fetch failed') })

    const outcome = await uploadMediaBestEffort({ fileName: 'song.png', mimeType: 'image/png', base64: PNG_BASE64, contentHash: 'hash-1' })

    expect(outcome.status).toBe('queued')
    const outbox = await getAllRecordsAny<{ path: string; idempotencyKey: string }>('syncOutbox')
    expect(outbox.some((entry) => entry.path === '/media' && entry.idempotencyKey === 'media:hash-1')).toBe(true)
  })

  it('POST /scores/:id/recognize 成功:返回带 draft 的 score,版本 +1', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const row = server.seedScore({ title: '小星星', scoreKey: 'key-star', sourceKind: 'image' })

    const updated = await recognizeScore(row.id)

    expect(updated.version).toBe(2)
    const draft = normalizeRecognizedDraft(updated.draft)
    expect(draft.status).toBe('draft')
    expect(draft.source).toBe('kimi')
    expect(draft.titleGuess).toBe('小星星')
    expect(draft.needsReview).toContain('chords')
    expect(draft.confidence).toBe(0.72)
  })

  it('recognize:PDF 谱 422;Kimi 不可用 503;提示文案儿童向', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const pdfRow = server.seedScore({ title: 'PDF 谱', scoreKey: 'key-pdf', sourceKind: 'pdf', pageCount: 3 })

    const err422 = await recognizeScore(pdfRow.id).catch((error: unknown) => error)
    expect(err422).toBeInstanceOf(ApiError)
    expect((err422 as ApiError).status).toBe(422)
    expect(recognizeErrorMessage(err422)).toContain('没法识谱')

    const down = createMockPracticeServer({ recognizeUnavailable: true })
    mockApiFetch(down.handler)
    const row = down.seedScore({ title: '照片谱', scoreKey: 'key-photo', sourceKind: 'image' })
    const err503 = await recognizeScore(row.id).catch((error: unknown) => error)
    expect((err503 as ApiError).status).toBe(503)
    expect(recognizeErrorMessage(err503)).toContain('暂时休息')
    expect(recognizeErrorMessage(new TypeError('fetch failed'))).toContain('断网')
  })

  it('createServerScoreForRecognition 直发建谱:带 sourceKind/pageCount 且不经过 outbox', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)

    const score = await createServerScoreForRecognition({ title: '识谱曲', scoreKey: 'key-omr', sourcePath: '/media/mock-user/a.png', sourceKind: 'image', pageCount: null })

    expect(score.sourceKind).toBe('image')
    expect(score.isCurrent).toBe(true)
    const outbox = await getAllRecordsAny('syncOutbox')
    expect(outbox).toHaveLength(0)
  })

  it('pushPatchScore 回写标题与确认草稿:服务端版本 +1,onSent 拿到最新行', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const row = server.seedScore({ title: '旧标题', scoreKey: 'key-patch', sourceKind: 'image' })

    let seen: { title?: string; version?: number } | null = null
    const outcome = await pushPatchScore(
      { id: `server:${row.id}`, serverId: row.id, title: '旧标题', sourceFileName: '', createdAt: row.createdAt, scoreKey: 'key-patch' },
      { title: '新标题', draft: { status: 'confirmed', chords: ['C'] } },
      { onSent: (updated) => { seen = { title: updated.title, version: updated.version } } },
    )

    expect(outcome).toBe('sent')
    expect(seen).toEqual({ title: '新标题', version: 2 })
    expect(server.state.scores.get(row.id)?.title).toBe('新标题')
    expect(server.state.scores.get(row.id)?.draft).toMatchObject({ status: 'confirmed' })
  })

  it('pushNewScore 携带 sourceKind/pageCount 上云', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)

    await pushNewScore({
      id: 'current',
      title: 'PDF 曲谱',
      sourceFileName: '/media/mock-user/book.pdf',
      createdAt: new Date().toISOString(),
      scoreKey: 'key-new-pdf',
      sourceKind: 'pdf',
      pageCount: 4,
    })

    const row = [...server.state.scores.values()].find((entry) => entry.scoreKey === 'key-new-pdf')
    expect(row?.sourceKind).toBe('pdf')
    expect(row?.pageCount).toBe(4)
    expect(row?.sourcePath).toBe('/media/mock-user/book.pdf')
    // 本地缓存回填 serverId(供后续 PATCH/DELETE)
    const records = await getAllRecords<{ serverId?: string }>('scores')
    expect(records).toHaveLength(0) // 调用方负责写本地缓存;pushNewScore 只按 scoreKey 回填已存在的记录
  })

  it('旧识谱中文候选按证据映射为与技能页一致的稳定技巧 ID', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    const row = server.seedScore({
      title: '旧识谱',
      scoreKey: 'key-legacy-techniques',
      isCurrent: true,
      draft: {
        status: 'confirmed',
        techniqueCandidates: ['旋律', '空弦', '和弦'],
        measures: ['旋律配低音伴奏', '和弦进行'],
      },
    })

    const hydrated = await hydrateServerScore(row.id)

    expect(hydrated?.detectedTechniqueIds).toEqual(['single-note', 'open-string', 'string-change', 'chord'])
  })

  it('服务端独有曲谱列表保留识别候选,练习曲谱库不显示技巧待识别', async () => {
    const server = createMockPracticeServer()
    mockApiFetch(server.handler)
    server.seedScore({
      title: '云端识别曲',
      scoreKey: 'key-server-only-techniques',
      draft: {
        status: 'confirmed',
        techniqueCandidates: ['single-note', 'open-string'],
        measures: ['旋律', '空弦'],
      },
    })

    const reconciled = await reconcileScoreLinks()

    expect(reconciled?.serverOnly).toHaveLength(1)
    expect(reconciled?.serverOnly[0].detectedTechniqueIds).toEqual(['single-note', 'open-string'])
  })
})
