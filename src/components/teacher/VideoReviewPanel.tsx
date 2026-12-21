/**
 * P9 视频点评(契约:GET /teacher/videos、POST /teacher/comments、POST /teacher/videos/:id/read):
 * - 列表只渲染端点返回的轻量字段;点「点评」才进详情(播放 filePath / 读 AI 点评 / 写评语);
 * - 评语草稿按教师与视频分版本存 localStorage;保存成功仅清理请求对应版本;
 * - AI 点评缺失不阻塞:仍可只保存老师评语;
 * - 已读标记:服务端以审计表达,本地记住已读时间,刷新后不再显示(诚实说明)。
 * 视觉:对齐原型「视频点评工作台」——桌面端左列表 + 右点评区主从同屏(未选中显示占位卡);
 * 列表带状态页签(全部/待点评/已点评)与按学员筛选,均为纯前端过滤;
 * 点评侧快捷标签(节奏/音准/手型…)一键插入评语,字数角标提示 500 上限。
 */

import '../../styles/remote-teaching-v85.css'
import { useEffect, useMemo, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Check, Play, Sparkles } from 'lucide-react'
import { createTeacherComment, fetchTeacherVideos, markTeacherVideoRead, type TeacherVideoRow } from '../../lib/api/teacher'
import { ApiError } from '../../lib/api/client'
import { getSessionRevision, getSessionUser } from '../../lib/api/auth'
import { randomId } from '../../lib/randomId'
import type { VideoMediaState } from '../../lib/videoHistory'
import { displayVideoTitle } from '../../domain/videoTitle'
import { dedupeTimestampsBySecond, extractVideoTimestamps, formatVideoTimestamp, seekAndPlayVideo } from '../../lib/videoTimestamps'
import { formatDateTime, useTeacherText, teacherNotice, type TeacherNoticeHandler } from './shared'

const DRAFT_PREFIX = 'tingxian-teacher-comment-draft:v2:'
type CommentDraft = { version: string; text: string }
type TeacherIdentity = { teacherId: string | null; sessionRevision: number }
type VideoReviewPanelProps = {
  onChanged: () => void
  onNotice: TeacherNoticeHandler
  initialTarget?: { videoId: string; studentUsername?: string; requestId: number } | null
  onBackToRating?: () => void
}

function draftKey(teacherId: string, videoId: string): string {
  return `${DRAFT_PREFIX}${encodeURIComponent(teacherId)}:${encodeURIComponent(videoId)}`
}
function loadDraft(teacherId: string | null, videoId: string): CommentDraft | null {
  if (!teacherId) return null
  try {
    const raw = globalThis.localStorage?.getItem(draftKey(teacherId, videoId))
    if (!raw) return null
    const draft: unknown = JSON.parse(raw)
    return draft && typeof draft === 'object' && 'version' in draft && typeof draft.version === 'string' && 'text' in draft && typeof draft.text === 'string'
      ? { version: draft.version, text: draft.text }
      : null
  } catch { return null }
}
function saveDraft(teacherId: string | null, videoId: string, draft: CommentDraft): void {
  if (!teacherId) return
  try { globalThis.localStorage?.setItem(draftKey(teacherId, videoId), JSON.stringify(draft)) } catch { /* 存储不可用时草稿仅保留在内存 */ }
}
function clearSavedDraft(teacherId: string | null, videoId: string, version: string): void {
  if (!teacherId || loadDraft(teacherId, videoId)?.version !== version) return
  try { globalThis.localStorage?.removeItem(draftKey(teacherId, videoId)) } catch { /* 保留草稿 */ }
}
function isCurrentTeacher({ teacherId, sessionRevision }: TeacherIdentity): boolean {
  return getSessionRevision() === sessionRevision && (getSessionUser()?.id ?? null) === teacherId
}

export function VideoReviewPanel(props: VideoReviewPanelProps) {
  const identity = { teacherId: getSessionUser()?.id ?? null, sessionRevision: getSessionRevision() }
  return <VideoReviewWorkbench key={`${identity.teacherId}:${identity.sessionRevision}`} {...props} {...identity} />
}

function VideoReviewWorkbench({ onChanged, onNotice, initialTarget, onBackToRating, teacherId, sessionRevision }: VideoReviewPanelProps & TeacherIdentity) {
  const s = useTeacherText()
  const [videos, setVideos] = useState<TeacherVideoRow[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<{ message?: string } | null>(null)
  const [reloadVersion, setReloadVersion] = useState(0)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [statusTab, setStatusTab] = useState<'all' | 'pending' | 'reviewed'>('all')
  const [studentFilter, setStudentFilter] = useState('')
  const [targetUnavailable, setTargetUnavailable] = useState(false)
  const handledTarget = useRef<string | null>(null)
  const saveVersions = useRef(new Map<string, string>())
  const mounted = useRef(false)
  const callbacks = useRef({ onChanged, onNotice })
  callbacks.current = { onChanged, onNotice }

  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  useEffect(() => {
    let cancelled = false
    const active = () => !cancelled && isCurrentTeacher({ teacherId, sessionRevision })
    setLoading(true)
    setLoadError(null)
    fetchTeacherVideos()
      .then((rows) => { if (active()) setVideos(rows) })
      .catch((err) => {
        if (!active()) return
        setLoadError({ message: err instanceof ApiError ? err.message : undefined })
        callbacks.current.onNotice(err instanceof ApiError ? err.message : '读取视频列表失败，请稍后再试。', err instanceof ApiError ? { key: '', raw: true } : undefined)
      })
      .finally(() => { if (active()) setLoading(false) })
    return () => { cancelled = true }
  }, [teacherId, sessionRevision, reloadVersion])

  const targetVideoId = initialTarget?.videoId
  const targetUsername = initialTarget?.studentUsername
  const targetRequestId = initialTarget?.requestId
  useEffect(() => {
    if (!targetVideoId) {
      if (handledTarget.current !== null) {
        handledTarget.current = null
        setSelectedId(null)
        setStudentFilter('')
        setTargetUnavailable(false)
      }
      return
    }
    if (loading || loadError) return
    const targetKey = JSON.stringify([targetRequestId, targetVideoId, targetUsername])
    if (handledTarget.current === targetKey) return
    handledTarget.current = targetKey
    const target = videos.find((video) => video.id === targetVideoId && (!targetUsername || video.studentUsername === targetUsername))
    setStatusTab('all')
    setStudentFilter(targetUsername ?? '')
    setSelectedId(target?.id ?? null)
    setTargetUnavailable(!target)
  }, [videos, loading, loadError, targetVideoId, targetUsername, targetRequestId])

  const pendingCount = videos.filter((video) => !video.teacherComment).length
  /* 学员下拉去重(username 唯一);只有 1 位学员时不渲染筛选器 */
  const studentOptions = useMemo(() => {
    const seen = new Map<string, string>()
    for (const video of videos) if (!seen.has(video.studentUsername)) seen.set(video.studentUsername, video.studentDisplayName)
    return [...seen.entries()].map(([username, displayName]) => ({ username, displayName }))
  }, [videos])
  const visibleVideos = videos.filter((video) => {
    if (statusTab === 'pending' && video.teacherComment) return false
    if (statusTab === 'reviewed' && !video.teacherComment) return false
    if (studentFilter && video.studentUsername !== studentFilter) return false
    return true
  })

  const selected = videos.find((video) => video.id === selectedId) ?? null

  const backToRating = onBackToRating && <button type="button" className="back tch-back" onClick={onBackToRating}><ArrowLeft size={18} aria-hidden="true" />{s('返回评级')}</button>

  return <div className={`tch-video-workbench${selected ? ' has-selection' : ''}`}>
    <section className="sd-panel admin-panel tch-videos" aria-labelledby="teacher-videos-title">
      {!selected && backToRating}
      <div className="sd-panel-header" id="teacher-videos-title"><Play size={17} aria-hidden="true" />{s("学员视频")}</div>
      {videos.length > 0 && <div className="tch-video-controls">
        <div className="tch-video-tabs" role="group" aria-label={s("按点评状态筛选")}>
          {/* 页签文字走 data-label + CSS ::before:不进入 DOM 文本,避免与列表状态徽章的精确文本断言撞名 */}
          <button type="button" className={statusTab === 'all' ? 'active' : ''} aria-pressed={statusTab === 'all'} aria-label={s('{{label}} {{count}} 个视频', { label: s('全部'), count: videos.length })} data-label={s("全部")} onClick={() => setStatusTab('all')}><b>{videos.length}</b></button>
          <button type="button" className={statusTab === 'pending' ? 'active' : ''} aria-pressed={statusTab === 'pending'} aria-label={s('{{label}} {{count}} 个视频', { label: s('待点评'), count: pendingCount })} data-label={s("待点评")} onClick={() => setStatusTab('pending')}><b>{pendingCount}</b></button>
          <button type="button" className={statusTab === 'reviewed' ? 'active' : ''} aria-pressed={statusTab === 'reviewed'} aria-label={s('{{label}} {{count}} 个视频', { label: s('已点评'), count: videos.length - pendingCount })} data-label={s("已点评")} onClick={() => setStatusTab('reviewed')}><b>{videos.length - pendingCount}</b></button>
        </div>
        {studentOptions.length > 1 && <select className="tch-video-student-filter" aria-label={s("按学员筛选视频")} value={studentFilter} onChange={(event) => setStudentFilter(event.target.value)}>
          <option value="">{s("全部学员")}</option>
          {studentOptions.map((option) => <option key={option.username} value={option.username}>{option.displayName}（{option.username}）</option>)}
        </select>}
      </div>}
      {loading && <p className="onboarding-hint" role="status">{s("正在读取视频列表…")}</p>}
      {loadError && <div role="alert">
        <p className="onboarding-hint">{loadError.message ?? s('读取视频列表失败，请稍后再试。')}</p>
        <button type="button" className="quiet tch-action tch-action-orange" onClick={() => setReloadVersion((value) => value + 1)}>{s('重试')}</button>
      </div>}
      {!loading && !loadError && targetUnavailable && <p className="onboarding-hint" role="status">{s('此视频不存在或当前不可见。')}</p>}
      {!loading && !loadError && videos.length === 0 && <p className="onboarding-hint">{s("学员还没有提交过视频。")}</p>}
      {!loading && !loadError && videos.length > 0 && visibleVideos.length === 0 && <p className="onboarding-hint">{s("没有符合条件的视频。")}</p>}
      {visibleVideos.length > 0 && <ul className="tb-list">
        {visibleVideos.map((video) => <li key={video.id} className={`tb-item tch-video-row ${video.teacherComment ? 'mine' : ''} ${video.id === selectedId ? 'selected' : ''}`}>
          <span className="tch-initial tch-initial-orange" aria-hidden="true">{(video.studentDisplayName.trim()[0] ?? '·').toUpperCase()}</span>
          <div>
            <b>{displayVideoTitle(video.title) || s('练习视频')}</b>
            <small>{video.studentDisplayName}（{video.studentUsername}） · {formatDateTime(video.createdAt)}</small>
          </div>
          <span className="teacher-task-actions">
            {video.teacherComment ? <b className="teacher-task-status status-completed">{s("已点评")}</b> : <b className="teacher-task-status status-pending">{s("待点评")}</b>}
            <button type="button" className="quiet tch-action tch-action-orange" onClick={() => { setSelectedId(video.id); setTargetUnavailable(false) }}>{video.teacherComment ? s("查看/修改评语") : s("点评")}</button>
          </span>
        </li>)}
      </ul>}
    </section>

    {selected
      ? <VideoCommentEditor
        key={selected.id}
        video={selected}
        teacherId={teacherId}
        sessionRevision={sessionRevision}
        onBack={() => setSelectedId(null)}
        onBackToRating={onBackToRating}
        beginSave={() => {
          const version = randomId()
          saveVersions.current.set(selected.id, version)
          return () => saveVersions.current.get(selected.id) === version
        }}
        onSaved={(teacherComment) => {
          if (!mounted.current || !isCurrentTeacher({ teacherId, sessionRevision })) return
          setVideos((current) => current.map((video) => video.id === selected.id ? { ...video, teacherComment } : video))
          callbacks.current.onChanged()
        }}
        onNotice={onNotice}
      />
      : <section className="sd-panel admin-panel tch-video-empty" aria-label={s("视频点评区")}>
        <span className="tch-video-empty-icon" aria-hidden="true"><Play size={22} /></span>
        <p><b>{s("还没有选中视频")}</b></p>
        <p className="onboarding-hint">{s("从列表点「点评」，在这里播放视频、对照 AI 点评并写下你的评语。")}</p>
      </section>}
  </div>
}

const QUICK_TAGS = ['节奏', '音准', '手型', '表现力', '完整性', '很棒']
const MEDIA_PLACEHOLDER: Record<VideoMediaState, string> = {
  'not-uploaded': '视频尚未上传，暂时无法播放。',
  uploading: '视频正在上传，暂时无法播放。',
  available: '服务端未返回播放地址，暂时无法播放。',
  'upload-failed': '视频上传失败，暂时无法播放。',
  expired: '云端视频已到期，无法播放；点评仍可查看。',
  missing: '云端文件缺失，暂时无法播放；点评仍可查看。',
  unknown: '暂无可播放的视频文件：媒体状态未知，无法确认文件是否上传或仍然保留。',
}

function VideoCommentEditor({ video, onBack, onBackToRating, beginSave, onSaved, onNotice, teacherId, sessionRevision }: {
  video: TeacherVideoRow
  onBack: () => void
  onBackToRating?: () => void
  beginSave: () => () => boolean
  onSaved: (teacherComment: string) => void
  onNotice: TeacherNoticeHandler
} & TeacherIdentity) {
  const s = useTeacherText()
  const { i18n } = useTranslation()
  const english = Boolean(i18n.resolvedLanguage?.startsWith('en'))
  const [draft, setDraft] = useState(() => loadDraft(teacherId, video.id))
  const [text, setText] = useState(() => draft?.text ?? video.teacherComment ?? '')
  const [saving, setSaving] = useState(false)
  const [reading, setReading] = useState(false)
  const [readAt, setReadAt] = useState<string | null>(null)
  const [videoFailed, setVideoFailed] = useState(false)
  const videoRef = useRef<HTMLVideoElement | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const draftRef = useRef(draft)
  const savingRef = useRef(false)
  const readingRef = useRef(false)
  const mounted = useRef(false)
  const active = () => mounted.current && isCurrentTeacher({ teacherId, sessionRevision })
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false }
  }, [])

  const changeText = (value: string) => {
    if (!active()) return
    const next = { version: randomId(), text: value }
    draftRef.current = next
    setDraft(next)
    setText(value)
    saveDraft(teacherId, video.id, next)
  }

  const appendTag = (tag: string) => {
    const separator = text && !/[，。、\s!！]$/.test(text) ? '，' : ''
    changeText(`${text}${separator}${tag}`.slice(0, 500))
  }

  const insertCurrentTimestamp = () => {
    const currentSeconds = videoRef.current?.currentTime ?? 0
    const stamp = `[${formatVideoTimestamp(currentSeconds)}] `
    const area = textareaRef.current
    const start = area && typeof area.selectionStart === 'number' ? area.selectionStart : text.length
    const end = area && typeof area.selectionEnd === 'number' ? area.selectionEnd : text.length
    const prefix = text.slice(0, start)
    const suffix = text.slice(end)
    const needsLeadingSpace = prefix.length > 0 && !/[\s\n]$/.test(prefix)
    const inserted = `${needsLeadingSpace ? ' ' : ''}${stamp}`
    const nextValue = `${prefix}${inserted}${suffix}`.slice(0, 500)
    const nextCaret = Math.min(nextValue.length, start + inserted.length)
    changeText(nextValue)
    requestAnimationFrame(() => {
      const node = textareaRef.current
      if (!node) return
      node.focus()
      try {
        node.setSelectionRange(nextCaret, nextCaret)
      } catch {
        // 忽略受限环境下的光标设置异常
      }
    })
  }

  const savedTimestamps = useMemo(
    () => dedupeTimestampsBySecond(extractVideoTimestamps(video.teacherComment)),
    [video.teacherComment],
  )
  const aiTimestamps = useMemo(
    () => dedupeTimestampsBySecond(extractVideoTimestamps(video.aiComment)),
    [video.aiComment],
  )

  const save = async () => {
    if (!active() || savingRef.current) return
    const submittedDraft = draftRef.current ?? { version: randomId(), text }
    const comment = submittedDraft.text.trim()
    if (!comment) { onNotice('先写点评语再保存哦。'); return }
    draftRef.current = submittedDraft
    setDraft(submittedDraft)
    saveDraft(teacherId, video.id, submittedDraft)
    savingRef.current = true
    setSaving(true)
    const isLatestSave = beginSave()
    try {
      const parsedTimestamps = extractVideoTimestamps(comment).map((item) => ({
        seconds: item.seconds,
        note: item.note,
      }))
      const result = await createTeacherComment(
        parsedTimestamps.length > 0
          ? { videoId: video.id, comment, timestampNotes: parsedTimestamps }
          : { videoId: video.id, comment },
      )
      if (!isCurrentTeacher({ teacherId, sessionRevision }) || !isLatestSave()) return
      clearSavedDraft(teacherId, video.id, submittedDraft.version)
      onSaved(result.teacherComment)
      if (!active()) return
      if (draftRef.current?.version === submittedDraft.version) {
        draftRef.current = null
        setDraft(null)
      }
      onNotice(...teacherNotice('评语已保存并同步给 {{name}}。', { name: video.studentDisplayName }))
    } catch (err) {
      if (active()) onNotice(err instanceof ApiError ? err.message : '评语保存失败，草稿已保留在本机，稍后可再试。', err instanceof ApiError ? { key: '', raw: true } : undefined)
    } finally {
      if (active()) { savingRef.current = false; setSaving(false) }
    }
  }

  const markRead = async () => {
    if (!active() || readingRef.current || readAt) return
    readingRef.current = true
    setReading(true)
    try {
      const result = await markTeacherVideoRead(video.id)
      if (!active()) return
      setReadAt(result.readAt)
      onNotice('已标记为已读。')
    } catch (err) {
      if (active()) onNotice(err instanceof ApiError ? err.message : '已读标记失败，请稍后再试。', err instanceof ApiError ? { key: '', raw: true } : undefined)
    } finally {
      if (active()) { readingRef.current = false; setReading(false) }
    }
  }

  const mediaState = video.mediaState ?? (video.filePath ? 'available' : 'unknown')
  const playable = mediaState === 'available' && video.filePath && !videoFailed

  return <section className="sd-panel admin-panel tch-video-editor" aria-labelledby="teacher-video-detail-title">
    <div className="td-actions">
      <button type="button" className="back tch-back" onClick={onBack}><ArrowLeft size={18} aria-hidden="true" />{s("返回视频列表")}</button>
      {onBackToRating && <button type="button" className="back tch-back" onClick={onBackToRating}><ArrowLeft size={18} aria-hidden="true" />{s('返回评级')}</button>}
    </div>
    <div className="sd-panel-header" id="teacher-video-detail-title"><Play size={17} aria-hidden="true" />{displayVideoTitle(video.title) || s('练习视频')}</div>
    <p className="td-kv-line"><b>{video.studentDisplayName}</b><small>（{video.studentUsername}） · {formatDateTime(video.createdAt)} · {s(({ submitted: '已提交', 'ai-reviewed': 'AI 已点评', 'teacher-commented': '老师已点评' } as Record<string, string>)[video.status] ?? video.status)}</small></p>
    <div className="tch-editor-grid">
      <div className="tch-editor-main">
        {playable
          ? <video ref={videoRef} className="teacher-video-player" controls preload="metadata" poster="./assets/generated/video-poster-cover-20261019-640.webp" src={video.filePath!} onError={() => setVideoFailed(true)} />
          : <div className="tch-video-placeholder">
            <p className="onboarding-hint">{s(videoFailed ? '这段视频暂时无法播放（文件不可达）。' : MEDIA_PLACEHOLDER[mediaState])}</p>
            {mediaState === 'expired' && video.mediaCleanedAt && <p className="onboarding-hint">{s('清理时间：{{time}}', { time: formatDateTime(video.mediaCleanedAt) })}</p>}
          </div>}
        <div className="td-comment-block tch-ai-card">
          <b><Sparkles size={14} aria-hidden="true" />{s("AI 点评")}</b>
          {video.aiComment
            ? <>
              <p>{video.aiComment}</p>
              {aiTimestamps.length > 0 && (
                <div className="v85-ts-bar" role="group" aria-label={english ? 'AI feedback timestamps' : 'AI 点评时间点跳转'}>
                  {aiTimestamps.map((item) => (
                    <button
                      key={`ai-ts-${item.seconds}`}
                      type="button"
                      className="v85-ts-chip"
                      disabled={!playable}
                      title={item.note ? `${item.label} ${item.note}` : item.label}
                      onClick={() => seekAndPlayVideo(videoRef.current, item.seconds)}
                    >
                      ▶ {item.label}
                    </button>
                  ))}
                </div>
              )}
            </>
            : <p className="onboarding-hint">{s("暂无 AI 点评（可能分析失败或离线）。不影响你直接写老师评语。")}</p>}
        </div>
      </div>
      <div className="tch-editor-side">
        <div className="v85-ts-insert-bar">
          <button
            type="button"
            className="v85-ts-insert-btn"
            onClick={insertCurrentTimestamp}
          >
            {english ? '⏱ Insert Timestamp' : '⏱ 插入当前秒数打点'}
          </button>
          <small className="onboarding-hint">
            {english ? 'Inserts [M:SS] from current video position' : '读取视频当前秒数并插入 [M:SS]'}
          </small>
        </div>
        <label className="onboarding-field teacher-comment-field">
          <span>{s("老师评语")}{video.teacherComment ? s("（已保存，可修改后再保存）") : ''}</span>
          <textarea ref={textareaRef} aria-label={s("老师评语")} rows={4} maxLength={500} value={text} onChange={(event) => changeText(event.target.value)}
            placeholder={s("写下你的评语，会同步给学员")} />
          <small className="tch-note-count" aria-hidden="true">{text.length}/500</small>
        </label>
        {savedTimestamps.length > 0 && (
          <div className="v85-saved-ts-box" aria-label={english ? 'Saved timestamp markers' : '已保存的时间轴打点'}>
            <span className="v85-saved-ts-title">
              {english ? '⏱ Saved Timeline Markers (click to jump)' : '⏱ 已保存时间轴打点（点击精准跳转）'}
            </span>
            <div className="v85-saved-ts-list">
              {savedTimestamps.map((item) => (
                <div key={`saved-ts-${item.seconds}`} className="v85-saved-ts-item">
                  <button
                    type="button"
                    className="v85-ts-chip is-teacher"
                    disabled={!playable}
                    onClick={() => seekAndPlayVideo(videoRef.current, item.seconds)}
                  >
                    ▶ {item.label}
                  </button>
                  {item.note && <span>{item.note}</span>}
                </div>
              ))}
            </div>
          </div>
        )}
        <div className="tch-quick-tags" role="group" aria-label={s("快捷标签")}>
          {QUICK_TAGS.map((tag) => <button key={tag} type="button" onClick={() => appendTag(s(tag))}>{s(tag)}</button>)}
        </div>
        {draft && draft.text !== video.teacherComment && <small className="onboarding-hint">{s("草稿已自动保存在本机。")}</small>}
        <div className="td-actions">
          <button type="button" className="quiet tch-submit" disabled={saving} onClick={() => void save()}>{saving ? s("保存中…") : video.teacherComment ? s("保存修改") : s("保存评语")}</button>
          <button type="button" className="quiet" onClick={() => { changeText(text); onNotice('草稿已保存在本机。') }}>{s("存草稿")}</button>
          {readAt
            ? <b className="teacher-task-status status-completed"><Check size={14} aria-hidden="true" />{s("已读 ·")} {formatDateTime(readAt)}</b>
            : <button type="button" className="quiet" disabled={reading} onClick={() => void markRead()}>{s("标记已读")}</button>}
        </div>
        <small className="onboarding-hint">{s("已读状态记录在服务端审计里；刷新页面后不再回显。")}</small>
      </div>
    </div>
  </section>
}
