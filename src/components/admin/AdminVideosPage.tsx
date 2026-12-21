/**
 * P5 管理后台 · 视频与点评(规格 §3.3 + §5.2)。
 * 两个子栏目:
 * - 全部记录:搜索/媒体状态/AI 状态/老师状态过滤 + 分页;详情弹窗看媒体、全部点评版本
 *   (可隐藏/恢复错误点评)、AI 任务与失败原因、关联;可重新点评;
 * - 重复记录检查:候选对比(差异高亮)→ 人工确认建立可撤销关联;已有关闭联可撤销;
 *   绝不物理删除,同名不同内容不自动折叠。
 * 原型补齐(2026-10-01):勾选列 + 「已选 n 项」批量关联(选主卡后其余折叠进它,
 * 逐对与单条关联同口径、已有关联去重);右上「上传记录」弹层(GET /admin/media 只读:
 * 上传时间/大小/状态/关联视频)。
 */

import React, { useCallback, useEffect, useState } from 'react'

import {
  createAdminVideoLink,
  createAdminVideoLinksBatch,
  fetchAdminMedia,
  fetchAdminVideoDetail,
  fetchAdminVideoDuplicates,
  fetchAdminVideos,
  reReviewAdminVideo,
  revokeAdminVideoLink,
  setAdminReviewVisibility,
  type AdminDuplicateCandidate,
  type AdminMediaRow,
  type AdminVideoDetail,
  type AdminVideoLink,
  type AdminVideoRow,
} from '../../lib/api/admin'
import { AdminDialog, AdminDialogActions, AdminNotice, errorText, fmtBytes, fmtDateTime } from './shared'
import { adminVideosMessage as message, renderAdminVideosMessage, useAdminVideosText, type AdminVideosMessage } from '../../i18n/adminVideosResources'

const MEDIA_STATE_LABELS: Record<string, string> = {
  'not-uploaded': '未上传',
  uploading: '上传中',
  available: '可播放',
  'upload-failed': '上传失败',
  expired: '已到期清理',
  missing: '文件丢失',
  unknown: '未知',
}

const AI_STATUS_LABELS: Record<string, string> = {
  none: '无任务',
  queued: '排队中',
  running: '点评中',
  succeeded: '已完成',
  failed: '失败',
  'outcome-unknown': '结果未知',
  cancelled: '已取消',
}

const TEACHER_STATUS_LABELS: Record<string, string> = { none: '未点评', commented: '已点评' }

function MediaBadge({ state }: { state: string }) {
  const t = useAdminVideosText()
  const tone = ['missing', 'upload-failed', 'expired'].includes(state) ? 'admin-badge-bad'
    : state === 'available' ? 'admin-badge-ok'
    : state === 'uploading' ? 'admin-badge-info'
    : 'admin-badge-muted'
  return <span className={`admin-badge ${tone}`}>{t(MEDIA_STATE_LABELS[state] ?? state)}</span>
}

function AiBadge({ status }: { status: string }) {
  const t = useAdminVideosText()
  const tone = ['failed', 'outcome-unknown'].includes(status) ? 'admin-badge-bad'
    : status === 'succeeded' ? 'admin-badge-ok'
    : status === 'running' || status === 'queued' ? 'admin-badge-info'
    : 'admin-badge-muted'
  return <span className={`admin-badge ${tone}`}>{t(AI_STATUS_LABELS[status] ?? status)}</span>
}

/* Wave 10:老师点评状态升级为徽标(原型:未点评灰 / 已点评信息浅蓝) */
function TeacherBadge({ status }: { status: string }) {
  const t = useAdminVideosText()
  const tone = status === 'commented' ? 'admin-badge-info' : 'admin-badge-muted'
  return <span className={`admin-badge ${tone}`}>{t(TEACHER_STATUS_LABELS[status] ?? status)}</span>
}

export function AdminVideosPage() {
  const t = useAdminVideosText()
  const [tab, setTab] = useState<'list' | 'duplicates'>('list')
  const [rows, setRows] = useState<AdminVideoRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [q, setQ] = useState('')
  const [mediaState, setMediaState] = useState('')
  const [aiStatus, setAiStatus] = useState('')
  const [teacherStatus, setTeacherStatus] = useState('')
  const [loading, setLoading] = useState(true)
  const [notice, setNotice] = useState<AdminVideosMessage>('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [detailFor, setDetailFor] = useState<string | null>(null)
  const [duplicates, setDuplicates] = useState<{ candidates: AdminDuplicateCandidate[]; links: AdminVideoLink[] } | null>(null)
  /* 原型勾选列(按 ref 选择,关联/撤销均以 ref 为身份) + 右上「上传记录」弹层 */
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [linkAsk, setLinkAsk] = useState(false)
  const [mediaOpen, setMediaOpen] = useState(false)

  const load = useCallback(async (targetPage = page) => {
    setLoading(true)
    setError('')
    try {
      const result = await fetchAdminVideos({ q, mediaState, aiStatus, teacherStatus, page: targetPage, pageSize: 20 })
      setRows(result.videos)
      setTotal(result.total)
      setPage(result.page)
      setSelected(new Set())
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setLoading(false)
    }
  }, [q, mediaState, aiStatus, teacherStatus, page])

  const loadDuplicates = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      setDuplicates(await fetchAdminVideoDuplicates())
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load(1) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (tab === 'duplicates') void loadDuplicates() }, [tab, loadDuplicates])

  const run = useCallback(async (action: () => Promise<AdminVideosMessage>) => {
    setBusy(true)
    setNotice('')
    setError('')
    try {
      setNotice(await action())
      return true
    } catch (cause) {
      setError(errorText(cause))
      return false
    } finally {
      setBusy(false)
    }
  }, [])

  const totalPages = Math.max(1, Math.ceil(total / 20))

  /* ── 勾选列(原型视频表首列):批量关联把多条记录折叠进同一主卡 ── */
  const selectedRows = rows.filter((row) => selected.has(row.ref))
  const allSelected = rows.length > 0 && rows.every((row) => selected.has(row.ref))
  const someSelected = !allSelected && rows.some((row) => selected.has(row.ref))
  const toggleAll = () => setSelected(allSelected ? new Set() : new Set(rows.map((row) => row.ref)))
  const toggleOne = (ref: string) => {
    setSelected((prev) => {
      const next = new Set(prev)
      if (next.has(ref)) next.delete(ref)
      else next.add(ref)
      return next
    })
  }

  return <section className="admin-page" aria-labelledby="admin-videos-title">
    <header className="admin-page-head">
      <h2 className="admin-page-title" id="admin-videos-title">{t('视频与点评')}</h2>
      <p className="admin-page-sub">{t('查看学员练习视频与点评进度，重复记录人工确认后再关联。')}</p>
    </header>
    <div className="sd-panel admin-panel">
    <AdminNotice notice={renderAdminVideosMessage(notice)} error={error} />
    <div className="admin-tabs" role="tablist">
      <button type="button" role="tab" aria-selected={tab === 'list'} className={tab === 'list' ? 'active' : ''}
        onClick={() => setTab('list')}>{t('全部记录')}</button>
      <button type="button" role="tab" aria-selected={tab === 'duplicates'} className={tab === 'duplicates' ? 'active' : ''}
        onClick={() => setTab('duplicates')}>{t('重复记录检查')}</button>
    </div>

    {tab === 'list' && <>
      <div className="teacher-learner-controls">
        <input type="search" aria-label={t('搜索视频')} placeholder={t('搜索标题 / 账号 / 曲谱')} value={q}
          onChange={(event) => setQ(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') void load(1) }} />
        <select aria-label={t('媒体状态')} value={mediaState} onChange={(event) => setMediaState(event.target.value)}>
          <option value="">{t('全部媒体状态')}</option>
          {Object.entries(MEDIA_STATE_LABELS).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
        </select>
        <select aria-label={t('AI 状态')} value={aiStatus} onChange={(event) => setAiStatus(event.target.value)}>
          <option value="">{t('全部 AI 状态')}</option>
          {Object.entries(AI_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
        </select>
        <select aria-label={t('老师状态')} value={teacherStatus} onChange={(event) => setTeacherStatus(event.target.value)}>
          <option value="">{t('全部老师状态')}</option>
          {Object.entries(TEACHER_STATUS_LABELS).map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
        </select>
        <button type="button" className="quiet" disabled={loading} onClick={() => void load(1)}>{t('查询')}</button>
        {/* 原型右上「上传记录」:media_files 只读列表(上传时间/大小/状态/关联视频) */}
        <button type="button" className="admin-push-right" onClick={() => setMediaOpen(true)}>{t('上传记录')}</button>
      </div>

      {loading ? <p className="onboarding-hint" role="status">{t('正在读取视频数据…')}</p>
        : rows.length === 0 ? <p className="onboarding-hint">{t('没有符合条件的记录。')}</p>
        : <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('视频记录')}><table className="admin-table" aria-label={t('视频记录')}>
          <thead><tr>
            <th className="admin-check-cell">
              <label className="admin-check">
                <input type="checkbox" aria-label={t('全选当前页')}
                  checked={allSelected}
                  ref={(el) => { if (el) el.indeterminate = someSelected }}
                  disabled={rows.length === 0}
                  onChange={toggleAll} />
              </label>
            </th>
            <th>{t('学员')}</th><th>{t('曲目 / 视频标题')}</th><th>{t('上传时间')}</th><th>{t('存储状态')}</th><th>{t('AI 点评')}</th><th>{t('老师点评')}</th><th>{t('点评')}</th><th>{t('操作')}</th>
          </tr></thead>
          <tbody>{rows.map((row) => <tr key={row.ref}>
            <td className="admin-check-cell">
              <label className="admin-check">
                <input type="checkbox" aria-label={t('选择视频 {{title}}', { title: row.title })}
                  checked={selected.has(row.ref)} onChange={() => toggleOne(row.ref)} />
              </label>
            </td>
            <td data-label={t('学员')}>{row.displayName}<small>（{row.username}）</small></td>
            <td data-label={t('曲目 / 视频标题')}>
              {row.title}
              {row.scoreTitle && <small> · {row.scoreTitle}</small>}
              {row.kind === 'legacy' && <small>（{t('旧记录')}）</small>}
              {row.linkedDuplicateCount > 0 && <span className="admin-badge admin-badge-muted">{t('已合并 {{count}} 份重复', { count: row.linkedDuplicateCount })}</span>}
            </td>
            <td data-label={t('上传时间')}>{fmtDateTime(row.createdAt)}</td>
            <td data-label={t('存储状态')}><MediaBadge state={row.mediaState} /></td>
            <td data-label={t('AI 点评')}><AiBadge status={row.aiStatus} /></td>
            <td data-label={t('老师点评')}><TeacherBadge status={row.teacherStatus} /></td>
            <td data-label={t('点评')}>{row.reviewCount}</td>
            <td data-label={t('操作')} className="admin-actions">
              <button type="button" className="quiet" onClick={() => setDetailFor(row.id)}>{t('详情')}</button>
            </td>
          </tr>)}</tbody>
        </table></div>}

      {/* 批量操作条(原型:勾选后「已选 n 项」);批量关联需至少两条,主卡在弹层里指定 */}
      {selected.size > 0 && <div className="admin-batch-bar" aria-label={t('批量操作')}>
        <span>{t('已选 {{count}} 项', { count: selected.size })}</span>
        <button type="button" className="quiet" disabled={busy || selected.size < 2} onClick={() => setLinkAsk(true)}>{t('批量关联')}</button>
        <button type="button" className="quiet" disabled={busy} onClick={() => setSelected(new Set())}>{t('清除选择')}</button>
      </div>}

      {total > 20 && <div className="admin-actions">
        <button type="button" className="quiet" disabled={page <= 1 || loading} onClick={() => void load(page - 1)}>{t('上一页')}</button>
        <span className="onboarding-hint">{t('第 {{page}} / {{pages}} 页 · 共 {{total}} 条', { page, pages: totalPages, total })}</span>
        <button type="button" className="quiet" disabled={page >= totalPages || loading} onClick={() => void load(page + 1)}>{t('下一页')}</button>
      </div>}
    </>}

    {tab === 'duplicates' && <DuplicatesPanel
      data={duplicates} loading={loading} busy={busy}
      onLink={(candidate) => void run(async () => {
        await createAdminVideoLink(candidate.a.ref, candidate.b.ref, '重复记录检查人工确认')
        await loadDuplicates()
        return message('已建立关联:{{title}} 保留一份主卡,原记录与文件均保留。', { title: candidate.a.title })
      })}
      onRevoke={(link) => void run(async () => {
        await revokeAdminVideoLink(link.id)
        await loadDuplicates()
        return message('已撤销关联,两份记录恢复独立显示。')
      })} />}

    {detailFor && <VideoDetailDialog id={detailFor} busy={busy} onClose={(changed) => {
      setDetailFor(null)
      if (changed) void load()
    }} run={run} />}

    {linkAsk && <BatchLinkDialog rows={selectedRows} busy={busy} onClose={() => setLinkAsk(false)} onConfirm={(primaryRef, note) => void run(async () => {
      const duplicateRefs = selectedRows.map((row) => row.ref).filter((ref) => ref !== primaryRef)
      const result = await createAdminVideoLinksBatch(primaryRef, duplicateRefs, note)
      await load()
      setLinkAsk(false)
      const parts: AdminVideosMessage[] = [message('已建立 {{count}} 条关联：所选记录折叠进主卡，原记录与文件均保留', { count: result.links.length })]
      if (result.deduped.length > 0) parts.push(message('，{{count}} 条已有关联未重复创建', { count: result.deduped.length }))
      if (result.skipped.length > 0) parts.push(message('，跳过 {{count}} 条（{{reason}}）', { count: result.skipped.length, reason: result.skipped[0].reason }))
      parts.push(message('。'))
      return parts
    })} />}

    {mediaOpen && <MediaRecordsDialog onClose={() => setMediaOpen(false)} />}
    </div>
  </section>
}

/* ── 重复记录检查:候选对比 + 人工确认 + 已有关联 ── */

function DuplicatesPanel({ data, loading, busy, onLink, onRevoke }: {
  data: { candidates: AdminDuplicateCandidate[]; links: AdminVideoLink[] } | null
  loading: boolean
  busy: boolean
  onLink: (candidate: AdminDuplicateCandidate) => void
  onRevoke: (link: AdminVideoLink) => void
}) {
  const t = useAdminVideosText()
  if (loading && !data) return <p className="onboarding-hint" role="status">{t('正在扫描重复候选…')}</p>
  if (!data) return null
  const activeLinks = data.links.filter((link) => !link.revokedAt)
  return <>
    <section className="admin-sub" aria-labelledby="dup-candidates-title">
      <h3 id="dup-candidates-title">{t('候选(须人工确认,不会自动合并)')}</h3>
      {data.candidates.length === 0
        ? <p className="onboarding-hint">{t('没有发现疑似重复的记录。')}</p>
        : data.candidates.map((candidate, index) => <div className="admin-dup-card" key={`${candidate.a.ref}|${candidate.b.ref}`}>
          <div className="admin-dup-reasons">
            {candidate.reasons.includes('same-hash') && <span className="admin-badge">{t('内容哈希相同')}</span>}
            {candidate.reasons.includes('same-name-summary') && <span className="admin-badge admin-badge-muted">{t('同名 + 时间接近 + 摘要一致')}</span>}
          </div>
          <div className="admin-dup-pair">
            <DupSide row={candidate.a} other={candidate.b} label={t('主卡(保留显示)')} />
            <DupSide row={candidate.b} other={candidate.a} label={t('重复(折叠进主卡)')} />
          </div>
          <div className="admin-actions">
            <button type="button" disabled={busy} onClick={() => onLink(candidate)}>{t('确认关联（保留全部点评与文件）')}</button>
          </div>
          {index < data.candidates.length - 1 && <hr className="admin-dup-sep" />}
        </div>)}
    </section>
    <section className="admin-sub" aria-labelledby="dup-links-title">
      <h3 id="dup-links-title">{t('已确认的关联')}</h3>
      {activeLinks.length === 0
        ? <p className="onboarding-hint">{t('还没有人工确认的关联。')}</p>
        : <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('已确认关联')}><table className="admin-table" aria-label={t('已确认关联')}>
          <thead><tr><th>{t('主卡')}</th><th>{t('折叠')}</th><th>{t('确认时间')}</th><th>{t('操作')}</th></tr></thead>
          <tbody>{activeLinks.map((link) => <tr key={link.id}>
            <td data-label={t('主卡')}>{link.primaryRef}</td>
            <td data-label={t('折叠')}>{link.duplicateRef}</td>
            <td data-label={t('确认时间')}>{fmtDateTime(link.createdAt)}</td>
            <td data-label={t('操作')} className="admin-actions">
              <button type="button" className="quiet danger" disabled={busy} onClick={() => onRevoke(link)}>{t('撤销关联')}</button>
            </td>
          </tr>)}</tbody>
        </table></div>}
    </section>
  </>
}

function DupSide({ row, other, label }: { row: AdminVideoRow; other: AdminVideoRow; label: string }) {
  const t = useAdminVideosText()
  const differs = (a: string | null, b: string | null) => (a ?? '') !== (b ?? '')
  return <div className="admin-dup-side">
    <small>{label}</small>
    <b className={differs(row.title, other.title) ? 'admin-dup-diff' : ''}>{row.title}</b>
    <small>{fmtDateTime(row.createdAt)}{differs(row.createdAt, other.createdAt) ? `（${t('时间不同')}）` : ''}</small>
    <small>{t('媒体:{{state}} · 点评 {{count}} 版', { state: t(MEDIA_STATE_LABELS[row.mediaState] ?? row.mediaState), count: row.reviewCount })}</small>
    {row.latestSummary && <small className={differs(row.latestSummary, other.latestSummary) ? 'admin-dup-diff' : ''}>{t('摘要:{{summary}}', { summary: row.latestSummary.slice(0, 60) })}</small>}
  </div>
}

/* ── 详情弹窗:媒体 / 点评版本(隐藏恢复) / AI 任务 / 关联 / 重新点评 ── */

function VideoDetailDialog({ id, busy, onClose, run }: {
  id: string
  busy: boolean
  onClose: (changed: boolean) => void
  run: (action: () => Promise<AdminVideosMessage>) => Promise<boolean>
}) {
  const t = useAdminVideosText()
  const [detail, setDetail] = useState<AdminVideoDetail | null>(null)
  const [loadError, setLoadError] = useState('')
  const [changed, setChanged] = useState(false)

  const load = useCallback(async () => {
    try {
      setDetail(await fetchAdminVideoDetail(id))
    } catch (cause) {
      setLoadError(errorText(cause))
    }
  }, [id])
  useEffect(() => { void load() }, [load])

  return <AdminDialog title={t('视频详情:{{title}}', { title: detail?.video.title ?? '…' })} onClose={() => onClose(changed)}>
    {loadError && <p className="notice notice-error" role="alert">{loadError}</p>}
    {!detail && !loadError && <p className="onboarding-hint" role="status">{t('正在读取详情…')}</p>}
    {detail && <div className="admin-video-detail">
      <p>
        <small>{detail.video.kind === 'legacy' ? t('旧记录') : t('视频档案')} · {detail.video.displayName}（{detail.video.username}） · {fmtDateTime(detail.video.createdAt)}</small><br />
        <MediaBadge state={detail.video.mediaState} /> <AiBadge status={detail.video.aiStatus} />
        {detail.media && <small> · {fmtBytes(detail.media.bytes)} · {detail.media.mimeType}{detail.media.expiresAt ? ` · ${t('到期 {{date}}', { date: fmtDateTime(detail.media.expiresAt) })}` : ''}</small>}
        {detail.media?.cleanError && <small className="admin-dup-diff"> · {t('清理失败:{{error}}', { error: detail.media.cleanError })}</small>}
      </p>

      {detail.video.kind === 'archive' && <div className="admin-actions">
        <button type="button" className="quiet" disabled={busy} onClick={() => void run(async () => {
          const result = await reReviewAdminVideo(id)
          await load()
          setChanged(true)
          return message(result.deduped ? '已有排队/进行中的点评任务,未重复创建。' : '已创建重新点评任务,结果出来后学员端自动可见。')
        })}>{t('重新点评')}</button>
      </div>}

      <h4>{t('点评版本({{count}})', { count: detail.reviews.length })}</h4>
      {detail.reviews.length === 0 && <p className="onboarding-hint">{t('还没有点评。')}</p>}
      {detail.reviews.map((review) => <div className={`admin-review-card${review.hiddenAt ? ' admin-review-hidden' : ''}`} key={review.id}>
        <small>
          {review.reviewVersion ? t('第 {{version}} 版 · ', { version: review.reviewVersion }) : ''}{fmtDateTime(review.createdAt)}
          {review.hiddenAt && <span className="admin-badge admin-badge-danger">{t('已隐藏(学员不可见)')}</span>}
        </small>
        {review.aiReview
          ? <p>{review.aiReview.summary}</p>
          : review.aiComment && <p>{review.aiComment}</p>}
        {review.teacherComment && <p><small>{t('老师评语:{{comment}}', { comment: review.teacherComment })}</small></p>}
        <div className="admin-actions">
          <button type="button" className="quiet" disabled={busy}
            onClick={() => void run(async () => {
              await setAdminReviewVisibility(review.id, !review.hiddenAt)
              await load()
              setChanged(true)
              return message(review.hiddenAt ? '已恢复该版点评,学员端重新可见。' : '已隐藏该版点评,学员端不再显示;原文保留,可随时恢复。')
            })}>{review.hiddenAt ? t('恢复显示') : t('隐藏此版')}</button>
        </div>
      </div>)}

      {detail.jobs.length > 0 && <>
        <h4>{t('AI 任务({{count}})', { count: detail.jobs.length })}</h4>
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('AI 任务')}><table className="admin-table" aria-label={t('AI 任务')}>
          <thead><tr><th>{t('时间')}</th><th>{t('状态')}</th><th>{t('版本')}</th><th>{t('失败原因')}</th></tr></thead>
          <tbody>{detail.jobs.map((job) => <tr key={job.id}>
            <td data-label={t('时间')}>{fmtDateTime(job.createdAt)}</td>
            <td data-label={t('状态')}><AiBadge status={job.status} /></td>
            <td data-label={t('版本')}>v{job.reviewVersion}</td>
            <td data-label={t('失败原因')}><small>{job.errorMessage ?? job.errorCode ?? '—'}</small></td>
          </tr>)}</tbody>
        </table></div>
      </>}

      {detail.links.length > 0 && <>
        <h4>{t('关联记录')}</h4>
        <ul className="admin-role-list">
          {detail.links.map((link) => <li key={link.id}>
            <small>{link.primaryRef} ⇄ {link.duplicateRef}{link.revokedAt ? `（${t('已于 {{date}} 撤销', { date: fmtDateTime(link.revokedAt) })}）` : `（${t('生效中')}）`}</small>
          </li>)}
        </ul>
      </>}
    </div>}
  </AdminDialog>
}

/* ── 批量关联弹层:在所选记录中指定主卡,其余折叠进它(与「重复记录归并」同语义) ── */

function BatchLinkDialog({ rows, busy, onClose, onConfirm }: {
  rows: AdminVideoRow[]
  busy: boolean
  onClose: () => void
  onConfirm: (primaryRef: string, note: string | null) => void
}) {
  const t = useAdminVideosText()
  const [primaryRef, setPrimaryRef] = useState(rows[0]?.ref ?? '')
  const [note, setNote] = useState('')
  return <AdminDialog title={t('批量关联 {{count}} 条记录', { count: rows.length })} onClose={onClose}>
    <p>{t('选择一条作为主卡（保留显示），其余 {{count}} 条折叠进主卡；原记录与文件均保留，可在「重复记录检查」里撤销。此操作逐条写入审计日志。', { count: Math.max(0, rows.length - 1) })}</p>
    <ul className="admin-role-list" role="radiogroup" aria-label={t('选择主卡')}>
      {rows.map((row) => <li key={row.ref}>
        <label className="admin-radio-row">
          <input type="radio" name="batch-link-primary" checked={primaryRef === row.ref} onChange={() => setPrimaryRef(row.ref)} />
          <span><b>{row.title}</b> <small>{row.displayName}（{row.username}） · {fmtDateTime(row.createdAt)}</small></span>
        </label>
      </li>)}
    </ul>
    <label className="admin-field">{t('备注（可选）')}
      <input type="text" value={note} maxLength={500} placeholder={t('如：同一练习重复上传')} onChange={(event) => setNote(event.target.value)} />
    </label>
    <AdminDialogActions confirmLabel={t('确认关联（{{count}} 条）', { count: Math.max(0, rows.length - 1) })} busy={busy} confirmDisabled={!primaryRef || rows.length < 2}
      onCancel={onClose}
      onConfirm={() => onConfirm(primaryRef, note.trim() ? note.trim() : null)} />
  </AdminDialog>
}

/* ── 上传记录弹层(原型右上入口):GET /admin/media 只读列表,分页浏览 ── */

function MediaRecordsDialog({ onClose }: { onClose: () => void }) {
  const t = useAdminVideosText()
  const pageSize = 20
  const [items, setItems] = useState<AdminMediaRow[]>([])
  const [total, setTotal] = useState(0)
  const [page, setPage] = useState(1)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')

  const load = useCallback(async (targetPage: number) => {
    setLoading(true)
    setError('')
    try {
      const result = await fetchAdminMedia({ page: targetPage, pageSize })
      setItems(result.items)
      setTotal(result.total)
      setPage(result.page)
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setLoading(false)
    }
  }, [])
  useEffect(() => { void load(1) }, [load])

  const totalPages = Math.max(1, Math.ceil(total / pageSize))
  return <AdminDialog title={t('上传记录')} onClose={onClose}>
    <p>{t('全部媒体文件的上传留档（只读）。文件保留策略到期后状态变为「已到期清理」，记录本身保留。')}</p>
    {error && <p className="notice notice-error" role="alert">{error}</p>}
    {loading ? <p className="onboarding-hint" role="status">{t('正在读取上传记录…')}</p>
      : items.length === 0 ? <p className="onboarding-hint">{t('还没有上传记录。')}</p>
        : <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('上传记录列表')}><table className="admin-table" aria-label={t('上传记录列表')}>
          <thead><tr><th>{t('上传时间')}</th><th>{t('账号')}</th><th>{t('文件')}</th><th>{t('大小')}</th><th>{t('状态')}</th><th>{t('关联视频')}</th></tr></thead>
          <tbody>{items.map((item) => <tr key={item.id}>
            <td data-label={t('上传时间')}>{fmtDateTime(item.uploadedAt)}</td>
            <td data-label={t('账号')}>{item.username}</td>
            <td data-label={t('文件')}><small>{item.path.split('/').pop()}</small></td>
            <td data-label={t('大小')}>{fmtBytes(item.bytes)}</td>
            <td data-label={t('状态')}><MediaBadge state={item.state} /></td>
            <td data-label={t('关联视频')}>{item.video ? item.video.title : <small>{t('未关联')}</small>}</td>
          </tr>)}</tbody>
        </table></div>}
    {total > pageSize && <div className="admin-actions">
      <button type="button" className="quiet" disabled={page <= 1 || loading} onClick={() => void load(page - 1)}>{t('上一页')}</button>
      <span className="onboarding-hint">{t('第 {{page}} / {{pages}} 页 · 共 {{total}} 条', { page, pages: totalPages, total })}</span>
      <button type="button" className="quiet" disabled={page >= totalPages || loading} onClick={() => void load(page + 1)}>{t('下一页')}</button>
    </div>}
  </AdminDialog>
}
