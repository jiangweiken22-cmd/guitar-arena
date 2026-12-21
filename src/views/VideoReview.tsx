import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { ArrowLeft, AudioLines, BarChart3, Check, ChevronDown, ChevronRight, Clock, Cloud, CloudUpload, Lightbulb, MessageCircle, Music, PenLine, Play, Sparkles, Star, Target, Upload, Video, Volume2, type LucideIcon } from 'lucide-react'
import './video.css'
import '../styles/remote-teaching-v85.css'
import { recordFirstSkillScore, type Progress } from '../domain/progress'
import { displayVideoTitle } from '../domain/videoTitle'
import { AppDialog } from '../components/AppDialog'
import { inferVideoVerifiableTechniques, TECHNIQUE_BY_ID, type TechniqueId } from '../domain/skills'
import { type TargetEvent } from '../lib/audio/audio'
import { analyzePerformancePcm, type VideoAnalysisReport } from '../lib/audio/video-analysis'
import { getRecord, putRecord, deleteRecord, getAllRecordsAny } from '../lib/db'
import { DEFAULT_SCORE_BEATS_PER_BAR, DEFAULT_SCORE_TEMPO_BPM, type ScoreDraft } from '../lib/omr/scoreDraft'
import { tabFrequency } from '../data/beethoven9'
import { CloudReviewError, ensureClientUploadId, k3VideoMimeType, sanitizeK3Review, submitCloudReview, VIDEO_DIMENSION_META, VIDEO_INSTRUMENT_META, waitForReviewJob, type K3ReviewContent, type VideoTomorrowDrill } from '../lib/k3/cloudReview'
import { aiStateOf, dedupeReview, mediaTagFor, reviewSummaryOf, teacherStateOf } from '../lib/videoHistory'
import { currentSessionUsername } from '../domain/accounts'
import { ApiError, apiFetch } from '../lib/api/client'
import { cancelVideoReviewJob, createVideoArchive, deleteMyVideo, fetchMyVideos, fetchVideoReviewJob, markMyVideoRead, uploadVideoMedia, type MyVideoRow, type VideoUploadProgressInfo } from '../lib/api/teacher'
import { dedupeTimestampsBySecond, extractVideoTimestamps, formatVideoTimestamp, seekAndPlayVideo, type ExtractedVideoTimestamp } from '../lib/videoTimestamps'
import { useToday, useProtagonistPresentation, type StoredScore, type ResolvedStoredScore, resolveStoredScore, blobPreviewUrl, releaseBlobPreviewUrl, type VideoAudioData, type VideoAudioDecoder, MAX_STORED_VIDEO_BYTES } from './shared'
import { authorizedGuidePackId, DEFAULT_CHARACTER_ASSETS } from '../domain/encouragements'
import { findAccount } from '../domain/accounts'
import { usePracticeToolsText } from '../i18n/practiceToolsResources'
import { useTranslation } from 'react-i18next'

type StoredVideo = {
  id: string
  /** practice=学员上传的练习视频;reference=老师给该学员的参考示范视频 */
  kind: 'practice' | 'reference'
  fileName: string
  mimeType: string
  uploadedAt: string
  scoreTitle?: string
  sizeBytes: number
  video: Blob
  k3Review?: K3ReviewContent
  teacherComment?: { text: string; at: string }
  /** 对应服务端视频档案 id;缺失表示只存本机(上传时断网/未登录) */
  serverId?: string
  /** 建档指纹:同文件重选打开同一服务端档案(重评=新版本,不新增卡) */
  clientUploadId?: string
}

export function scoreDraftToTargets(draft: ScoreDraft): TargetEvent[] {
  const beatsPerBarValue = draft.beatsPerBar
  const beatsPerBar = typeof beatsPerBarValue === 'number' && Number.isInteger(beatsPerBarValue) && beatsPerBarValue > 0 ? beatsPerBarValue : DEFAULT_SCORE_BEATS_PER_BAR
  const tempoBpmValue = draft.tempoBpm
  const tempoBpm = typeof tempoBpmValue === 'number' && Number.isFinite(tempoBpmValue) && tempoBpmValue > 0 ? tempoBpmValue : DEFAULT_SCORE_TEMPO_BPM
  const millisecondsPerBeat = 60_000 / tempoBpm
  let invalidPosition = false
  const targets = draft.events.flatMap((event, index) => {
    const strings = event.strings ?? []
    const frets = event.frets ?? []
    if (event.reviewState !== 'confirmed' || event.kind !== 'note' || strings.length !== 1 || strings.length !== frets.length) return []
    const [string] = strings
    const [fret] = frets
    // A corrupt persisted draft must not throw here and silently switch the
    // learner to the built-in Beethoven exercise. Reject the whole imported
    // score so the UI can keep it visible and ask for correction.
    if (!Number.isInteger(string) || string < 1 || string > 6 || !Number.isInteger(fret) || fret < 0 || fret > 24) {
      invalidPosition = true
      return []
    }
    return [{
      id: event.id || `imported-${index + 1}`,
      onsetMs: ((Math.max(1, event.bar) - 1) * beatsPerBar + Math.max(0, event.beat - 1)) * millisecondsPerBeat,
      kind: event.kind,
      expectedFrequenciesHz: [tabFrequency(string, fret)],
      bar: event.bar,
      beat: event.beat,
      string,
      fret,
      fingering: `右手拨第 ${string} 弦`,
    } satisfies TargetEvent]
  }).sort((left, right) => left.bar - right.bar || left.beat - right.beat || left.id.localeCompare(right.id))
  return invalidPosition ? [] : targets
}

function techniqueNames(ids: TechniqueId[]) {
  return ids.map((id) => TECHNIQUE_BY_ID[id].name).join('、')
}

const MAX_VIDEO_BYTES = 200 * 1024 * 1024

export function objectiveAudioReport(report: VideoAnalysisReport): VideoAnalysisReport & { assessmentAvailable: boolean } {
  const { metrics } = report
  const assessmentAvailable = metrics.durationSeconds >= 8 && metrics.onsetCount >= 3 && metrics.voicedRatio >= 0.08
  if (!assessmentAvailable) {
    const improvements = report.verdicts.filter((item) => item.kind === 'improvement')
    return {
      ...report,
      summary: report.summary.includes('好') ? '这次几乎没有听清琴声' : report.summary,
      verdicts: improvements.length ? improvements : [{ kind: 'improvement', title: '声音样本不足', detail: '请靠近麦克风完整弹奏至少 8 秒后再测。' }],
      assessmentAvailable,
    }
  }
  const verdicts: VideoAnalysisReport['verdicts'] = [{ kind: 'strength', title: '有声比例', detail: `录音里约 ${Math.round(metrics.voicedRatio * 100)}% 的时间检测到明显声音，不代表全部是琴声。` }]
  if (metrics.medianCentsOff !== null) verdicts.push({ kind: 'strength', title: '距最近音名', detail: `检测音高距最近音名约 ${metrics.medianCentsOff} 音分，不等于目标音准确度。` })
  if (metrics.rhythmRegularity !== null) verdicts.push({ kind: 'strength', title: '起音间隔', detail: `间隔一致度约 ${Math.round(metrics.rhythmRegularity * 100)}%；长短音和休止需结合曲谱判断。` })
  if (metrics.pauseCount > 0) verdicts.push({ kind: 'improvement', title: '声音间隔', detail: `检测到 ${metrics.pauseCount} 次超过 1.2 秒的声音间隔，也可能是谱中休止。` })
  if (metrics.targetMatched !== null && metrics.targetTotal !== null) verdicts.push({ kind: 'strength', title: '谱面对照', detail: `检测命中 ${metrics.targetMatched} / ${metrics.targetTotal} 个目标音，仅对照音高和起音。` })
  return { ...report, verdicts: report.verdicts.length ? report.verdicts : verdicts, assessmentAvailable }
}

/**
 * 是否具备送云端多模态 AI 评价的声音活动门槛：
 * - 单音可靠样本（assessmentAvailable）直接通过；
 * - 贝司低频、电吉他失真、扫弦和弦或短于 8 秒的弹奏片段，本机单音起音检测可能偏低，
 *   只要时长 >= 2 秒且存在明显连续声音活动（voicedRatio >= 15%，或 voicedRatio >= 8% 且有起音/连续发声 >= 1.2s），
 *   仍交由云端多模态 AI 综合音画做专业评估；
 * - 真正静音或极弱环境声（如 onsetCount=0 且 voicedRatio<0.08）诚实拦截不乱评。
 */
export function canTriggerCloudVideoReview(report: VideoAnalysisReport & { assessmentAvailable: boolean }): boolean {
  if (report.assessmentAvailable) return true
  const { metrics } = report
  if (metrics.durationSeconds < 2) return false
  if (metrics.voicedRatio >= 0.15) return true
  if (metrics.voicedRatio >= 0.08 && (metrics.onsetCount >= 1 || metrics.longestRunSeconds >= 1.2)) return true
  return false
}

const PRACTICE_PRESET_STORAGE_KEY = 'tingxian-practice-preset'

function launchPracticeWithTomorrowDrill(drill: VideoTomorrowDrill, onBeforeNavigate?: () => void) {
  if (typeof window !== 'undefined' && window.sessionStorage) {
    try {
      window.sessionStorage.setItem(PRACTICE_PRESET_STORAGE_KEY, JSON.stringify({
        title: drill.drill,
        drill: drill.drill,
        bpm: drill.bpm,
        minutes: drill.durationMin,
        durationMinutes: drill.durationMin,
        source: 'video-review',
        ts: Date.now(),
      }))
    } catch {
      // 无痕/沙盒存储受限时仍跳转练习室
    }
  }
  onBeforeNavigate?.()
  if (typeof window !== 'undefined') {
    if (window.location.hash !== '#practice') {
      window.location.hash = '#practice'
    }
    if (typeof PopStateEvent === 'function') {
      window.dispatchEvent(new PopStateEvent('popstate'))
    }
  }
}

/** 展示前统一清洗与去重，既保留五维评价结构又防止历史/异常载荷带入幻觉表扬。 */
function normalizeReviewForDisplay(review: K3ReviewContent | null | undefined): K3ReviewContent | null {
  if (!review) return null
  const clean = sanitizeK3Review(review)
  if (!clean) return null
  const deduped = dedupeReview(clean)
  return {
    ...clean,
    summary: deduped.summary,
    strengths: clean.isValidPlay === false ? [] : deduped.strengths,
    improvements: deduped.improvements,
  }
}

const LARGE_VIDEO_HINT_BYTES = 7 * 1024 * 1024

function formatFileSizeMb(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0.0 MB'
  const mb = bytes / (1024 * 1024)
  return `${mb < 1 ? mb.toFixed(2) : mb.toFixed(1)} MB`
}

const REMOTE_FILMING_CHECKLIST = [
  { title: '横屏拍摄', detail: '手机横放固定机位，吉他琴身与琴颈画面更完整' },
  { title: '正面光线充足', detail: '面朝明亮光线拍摄，避免背光黑影看不清指法' },
  { title: '左右手完整入镜', detail: '让 AI 与老师同时看清左手按弦与右手拨/扫弦' },
  { title: '建议 20–30 秒短片段', detail: '挑重点小节录制，上传更快、点评更聚焦' },
] as const

async function ensureServerVideoWithProgress(
  file: File,
  scoreId: string | null,
  clientUploadId: string,
  onProgress: (info: VideoUploadProgressInfo) => void,
): Promise<MyVideoRow> {
  const created = await createVideoArchive(
    { clientUploadId, title: file.name, scoreId },
    { idempotencyKey: `video-archive:${clientUploadId}` },
  )
  const archive = created.video
  if (archive.mediaState === 'available') {
    onProgress({ percent: 100, loaded: file.size, total: file.size })
    return archive
  }
  const videoId = archive.videoId ?? archive.id
  const uploaded = await uploadVideoMedia(videoId, file, k3VideoMimeType(file), {
    idempotencyKey: `video-media:${clientUploadId}`,
    onProgress,
  })
  return uploaded.video
}

const VIDEO_ANALYSIS_STEPS = [
  { id: 'parse', label: '解析视频', working: '正在解析视频…' },
  { id: 'upload', label: '上传云端', working: '正在把视频传给云端…' },
  { id: 'listen', label: '听音高与节奏', working: '正在听音高与节奏…' },
  { id: 'write', label: '整理线索', working: '正在整理声音线索…' },
  { id: 'k3', label: '请 K3 老师细看', working: '正在请 K3 老师细看视频…' },
] as const

type VideoAnalysisStepId = (typeof VIDEO_ANALYSIS_STEPS)[number]['id']

/* ── 视觉层专用(高保真重制):步骤图标/副标题、指标图标、插画素材。
   纯展示映射,不参与任何数据流;素材均为仓库内已生成的无文字插画。 ── */
const STEP_ICON: Record<VideoAnalysisStepId, LucideIcon> = {
  parse: Video,
  upload: CloudUpload,
  listen: AudioLines,
  write: PenLine,
  k3: Sparkles,
}

const STEP_SUB: Record<VideoAnalysisStepId, string> = {
  parse: '提取音频与画面',
  upload: '安全保存视频',
  listen: '本机音频测量',
  write: '整理声音线索',
  k3: '多维度深度分析',
}

type ChipTone = 'green' | 'purple' | 'pink' | 'orange' | 'blue' | 'yellow'

/* 指标图标与配色对齐原型「练习数据概览」六格:
   时长=紫 / 琴声占比=橙 / 音准偏差=绿 / 节奏稳定度=蓝 / 起音数=粉 / 命中目标=黄 */
const CHIP_ICON: Record<string, { Icon: LucideIcon; tone: ChipTone }> = {
  时长: { Icon: Clock, tone: 'purple' },
  琴声占比: { Icon: AudioLines, tone: 'orange' },
  音准偏差: { Icon: Music, tone: 'green' },
  节奏稳定度: { Icon: BarChart3, tone: 'blue' },
  起音数: { Icon: MessageCircle, tone: 'pink' },
  命中目标: { Icon: Target, tone: 'yellow' },
}

/* P1 审查修复:hero 主角不再写死女王素材,统一走 useProtagonistPresentation
   (ken=一一女王、默认账号=胖哒,按名取内置位图,名图一致) */
const GUITAR_ART = './assets/generated/prop-guitar-playing-20260907.webp'

/* ── K3 老师细评·新链路(P4b):clientUploadId 建档 → 流式上传媒体 → 持久点评任务 → 轮询。
   Key 只在服务端配置中心;浏览器不再直连 Moonshot,也不再有「去设置填 Key」入口。
   诚实原则:K3 区只渲染任务实际返回的内容;失败/未配置一律降级为提示,绝不编造评语。 ── */
/* 存档上限:超过 100MB 的视频只做本地点评不入库(IndexedDB 体积考虑),老师端只能看到已存档的视频 */

function StoredVideoPlayer({
  video,
  onVideoNode,
  pendingSeekSeconds,
  onSeekConsumed,
}: {
  video: StoredVideo
  onVideoNode?: (node: HTMLVideoElement | null) => void
  pendingSeekSeconds?: number | null
  onSeekConsumed?: () => void
}) {
  const [url, setUrl] = useState('')
  const localRef = useRef<HTMLVideoElement | null>(null)
  useEffect(() => {
    let active = true
    let nextUrl = ''
    void blobPreviewUrl(video.video).then((value) => {
      nextUrl = value
      if (active) setUrl(value)
      else releaseBlobPreviewUrl(value)
    }).catch(() => { if (active) setUrl('') })
    return () => {
      active = false
      releaseBlobPreviewUrl(nextUrl)
    }
  }, [video.video])
  useEffect(() => {
    if (pendingSeekSeconds == null || !localRef.current) return
    seekAndPlayVideo(localRef.current, pendingSeekSeconds)
    onSeekConsumed?.()
  }, [pendingSeekSeconds, url, onSeekConsumed])
  return url
    ? <video
        ref={(node) => { localRef.current = node; onVideoNode?.(node) }}
        className="teacher-video-player"
        controls
        playsInline
        preload="metadata"
        src={url}
        onLoadedMetadata={() => {
          if (pendingSeekSeconds != null && localRef.current) {
            seekAndPlayVideo(localRef.current, pendingSeekSeconds)
            onSeekConsumed?.()
          }
        }}
      />
    : <p className="onboarding-hint">这段视频暂时无法在当前设备预览。</p>
}

/* 报告页的「视频预览」:直接播放本次选择的 File(纯展示,不进存档逻辑);
   URL 生命周期由组件内部托管,卸载即释放。 */
function PickedVideoPlayer({
  file,
  onVideoNode,
}: {
  file: File
  onVideoNode?: (node: HTMLVideoElement | null) => void
}) {
  const [url, setUrl] = useState('')
  useEffect(() => {
    let active = true
    let nextUrl = ''
    void blobPreviewUrl(file).then((value) => {
      nextUrl = value
      if (active) setUrl(value)
      else releaseBlobPreviewUrl(value)
    }).catch(() => { if (active) setUrl('') })
    return () => {
      active = false
      releaseBlobPreviewUrl(nextUrl)
    }
  }, [file])
  return url
    ? <video ref={onVideoNode} className="teacher-video-player vd-report-video" controls playsInline preload="metadata" src={url} />
    : <p className="onboarding-hint">这段视频暂时无法在当前设备预览。</p>
}

function TimestampJumpBar({
  items,
  onSeek,
  tone = 'ai',
  disabled = false,
}: {
  items: ExtractedVideoTimestamp[]
  onSeek: (seconds: number) => void
  tone?: 'ai' | 'teacher'
  disabled?: boolean
}) {
  const unique = dedupeTimestampsBySecond(items)
  if (unique.length === 0) return null
  return (
    <div className="v85-ts-bar" role="group" aria-label="点击时间点跳转播放">
      {unique.map((item) => (
        <button
          key={`${tone}-${item.seconds}`}
          type="button"
          className={`v85-ts-chip${tone === 'teacher' ? ' is-teacher' : ''}`}
          disabled={disabled}
          title={item.note ? `${item.label} ${item.note}` : `跳转到 ${item.label}`}
          onClick={() => onSeek(item.seconds)}
        >
          ▶ {item.label}
        </button>
      ))}
    </div>
  )
}

/* 练习点评记录的 AI 点评摘要。
   基线样式(stardew.css .sd-review-summary)把评语硬裁成 2 行 + overflow:hidden(线上实测盒 288×37、
   内容 288×112),正文被吞掉且没有展开入口。这里改成可访问的「折叠 + 展开全文」：
   1) 全文始终留在 DOM 里(读屏、查找、测试都能拿到),CSS 只做视觉折叠并保留 ellipsis 语义;
   2) 只有真的溢出时才给「展开全文」按钮,短评语不会多出一个假入口;
   3) 按钮带 aria-expanded / aria-controls,展开态取消 clamp,收起后焦点留在按钮本身(按钮常驻不卸载)。 */
const REVIEW_SUMMARY_CLAMP_LINES = 3
/** 浏览器给不出真实布局时(测试/降级环境)的兜底阈值:中文正文约每行 20 字 */
const REVIEW_SUMMARY_FALLBACK_CHARS = REVIEW_SUMMARY_CLAMP_LINES * 20

function ReviewSummaryLine({ text }: { text: string }) {
  const bodyId = useId()
  const bodyRef = useRef<HTMLElement | null>(null)
  const toggleRef = useRef<HTMLButtonElement | null>(null)
  const [expanded, setExpanded] = useState(false)
  /* null = 还没量到真实高度(用字数兜底);true/false = 实测是否被折叠 */
  const [overflowing, setOverflowing] = useState<boolean | null>(null)

  useLayoutEffect(() => {
    const node = bodyRef.current
    if (!node || expanded) return // 展开态量不到折叠高度:保留折叠时的结论,「收起」入口不能消失
    const measure = () => {
      const box = node.clientHeight
      const content = node.scrollHeight
      if (box > 0 && content > 0) setOverflowing(content - box > 4)
      else setOverflowing(null)
    }
    measure()
    if (typeof ResizeObserver !== 'function') return
    const observer = new ResizeObserver(measure)
    observer.observe(node)
    return () => observer.disconnect()
  }, [expanded, text])

  const toggle = () => {
    const next = !expanded
    setExpanded(next)
    // 展开会把按钮往下推、收起会让下方内容上移:下一帧把焦点留在按钮上并保持在视口内
    requestAnimationFrame(() => {
      const button = toggleRef.current
      if (!button) return
      button.focus({ preventScroll: true })
      button.scrollIntoView?.({ block: 'nearest' })
    })
  }

  const showToggle = expanded || overflowing === true || (overflowing === null && text.length > REVIEW_SUMMARY_FALLBACK_CHARS)
  return <span className="vd-summary">
    <small
      id={bodyId}
      ref={bodyRef}
      className="teacher-video-k3 sd-review-summary vd-summary-text"
      data-expanded={expanded ? 'true' : 'false'}
    >{text}</small>
    {showToggle && <button
      type="button"
      ref={toggleRef}
      className="vd-summary-toggle"
      aria-expanded={expanded}
      aria-controls={bodyId}
      onClick={toggle}
    >{expanded ? '收起' : '展开全文'}<ChevronDown size={14} aria-hidden="true" /></button>}
  </span>
}

function AiReviewNotice() {
  const { i18n } = useTranslation()
  const english = (i18n.resolvedLanguage ?? i18n.language).startsWith('en')
  /* 若已绑定老师，老师也可以查看存档并留言。 */
  return <p className="onboarding-hint">{english
    ? 'K3 feedback and AI analysis are practice suggestions, not a teacher’s assessment. Teacher comments are labeled separately.'
    : 'K3 点评和 AI 分析仅供练习参考，不是老师的结论；老师评语会单独标注。'}</p>
}

function AiProfessionalReviewCard({
  review,
  mode,
  onSeek,
  seekDisabled = false,
  onStartDrill,
}: {
  review: K3ReviewContent
  mode: 'report' | 'modal'
  onSeek: (seconds: number) => void
  seekDisabled?: boolean
  onStartDrill: (drill: VideoTomorrowDrill) => void
}) {
  const instrumentMeta = review.instrument ? VIDEO_INSTRUMENT_META[review.instrument] : null
  const invalidPlay = review.isValidPlay === false || review.playGrade === 'no_play' || review.playGrade === 'not_string'
  const showScore = !invalidPlay && typeof review.overallScore === 'number'
  const dimensions = !invalidPlay && Array.isArray(review.dimensions) ? review.dimensions : []
  const drill = !invalidPlay && review.tomorrowDrill ? review.tomorrowDrill : null
  const showRubricBar = Boolean(instrumentMeta || invalidPlay || showScore)

  const content = (
    <>
      {mode === 'report' && (
        <div className="vd-k3-head">
          <span className="vd-k3-head-icon" aria-hidden="true"><Cloud size={20} /></span>
          <div className="vd-k3-head-text">
            <h2>K3 老师细评</h2>
            <p>AI 多维弹奏专业简评</p>
          </div>
        </div>
      )}
      {showRubricBar && (
        <div className="v86-rubric-top">
          {instrumentMeta && review.instrument && (
            <span className={`v86-inst-badge is-${review.instrument}`}>
              <span aria-hidden="true">{instrumentMeta.emoji}</span>
              <span>{instrumentMeta.zh}</span>
            </span>
          )}
          {invalidPlay ? (
            <span className="v86-invalid-play-badge" role="status">
              {review.playGrade === 'not_string' ? '未检测到有效弹奏 · 非弦乐' : '未检测到有效弹奏'}
            </span>
          ) : showScore ? (
            <span className="v86-score-pill" aria-label={`综合评价分 ${review.overallScore} 分（满分 100）`}>
              <Star size={14} aria-hidden="true" />
              <b>{review.overallScore}</b>
              <span>/ 100</span>
            </span>
          ) : null}
        </div>
      )}
      <p className="sd-video-k3-summary v86-rubric-summary">{review.summary}</p>
      <TimestampJumpBar items={extractVideoTimestamps(review.summary)} onSeek={onSeek} disabled={seekDisabled} />
      {dimensions.length > 0 && (
        <div className="v86-dim-grid" role="list" aria-label="五维专业弹奏评估">
          {dimensions.map((dim) => {
            const meta = VIDEO_DIMENSION_META[dim.key]
            const toneClass = dim.score >= 4 ? 'is-high' : dim.score === 3 ? 'is-mid' : 'is-low'
            return (
              <div key={dim.key} className="v86-dim-pill" role="listitem">
                <div className="v86-dim-head">
                  <span className="v86-dim-name">{meta.zh}</span>
                  <b className="v86-dim-score">{dim.score}/5</b>
                </div>
                <div className={`v86-dim-bars ${toneClass}`} aria-hidden="true">
                  {[1, 2, 3, 4, 5].map((step) => (
                    <span key={step} className={`v86-dim-seg${step <= dim.score ? ' is-filled' : ''}`} />
                  ))}
                </div>
                <span className="v86-dim-label">{dim.label}</span>
              </div>
            )
          })}
        </div>
      )}
      <div className="sd-video-k3-groups">
        {!invalidPlay && review.strengths.length > 0 && (
          <div className="sd-video-k3-group sd-video-k3-strengths">
            {/* 20261019 原型点评卡猫咪 motif:表扬=白天使猫,加油=黑猫(水彩位图,纯装饰) */}
            <img className="vd-k3-cat" src="./assets/generated/video-review-cat-praise-20261019-448.webp" alt="" aria-hidden="true" loading="lazy" decoding="async" />
            <h3><span aria-hidden="true">🌟</span>值得表扬</h3>
            <ul>
              {review.strengths.map((item, index) => (
                <li key={`${mode}-strength-${index}`}>
                  <b>{item.title}</b>
                  <p>{item.detail}</p>
                  <TimestampJumpBar items={extractVideoTimestamps(`${item.title} ${item.detail}`)} onSeek={onSeek} disabled={seekDisabled} />
                </li>
              ))}
            </ul>
          </div>
        )}
        {review.improvements.length > 0 && (
          <div className="sd-video-k3-group sd-video-k3-improvements">
            <img className="vd-k3-cat" src="./assets/generated/video-review-cat-improve-20261019-448.webp" alt="" aria-hidden="true" loading="lazy" decoding="async" />
            <h3><span aria-hidden="true">🌱</span>{invalidPlay ? '拍摄建议' : '继续加油'}</h3>
            <ul>
              {review.improvements.map((item, index) => (
                <li key={`${mode}-improvement-${index}`}>
                  <b>{item.title}</b>
                  <p>{item.detail}</p>
                  <TimestampJumpBar items={extractVideoTimestamps(`${item.title} ${item.detail}`)} onSeek={onSeek} disabled={seekDisabled} />
                </li>
              ))}
            </ul>
          </div>
        )}
      </div>
      {drill && (
        <div className="v86-drill-bar" role="region" aria-label="明日微练习建议">
          <div className="v86-drill-info">
            <span className="v86-drill-kicker">明日微练习 · {drill.bpm} BPM · {drill.durationMin} 分钟</span>
            <p className="v86-drill-text">{drill.drill}</p>
          </div>
          <button
            type="button"
            className="v86-drill-cta"
            onClick={() => onStartDrill(drill)}
          >
            去练习室开练
          </button>
        </div>
      )}
    </>
  )

  if (mode === 'modal') {
    return <div className="sd-video-k3 sd-video-k3-modal vd-k3-modal v86-rubric-card is-modal">{content}</div>
  }
  return <section className="sd-video-k3 vd-k3 v86-rubric-card" aria-label="K3 老师细评">{content}</section>
}

export function VideoReview({ progress, update, onBack, onPoster: _onPoster, onSkills, decoder }: { progress: Progress; update: (progress: Progress) => void; onBack: () => void; onPoster?: () => void; onSkills: () => void; decoder: VideoAudioDecoder }) {
  const text = usePracticeToolsText()
  const today = useToday()
  /* P1 审查修复:hero 主角形象按当前主角选图(统一展示层;ken=女王,默认账号=胖哒) */
  const protagonist = useProtagonistPresentation(progress)
  const username = currentSessionUsername()
  const [limits, setLimits] = useState({ maxVideoUploadBytes: MAX_STORED_VIDEO_BYTES, maxAiReviewBytes: 80 * 1024 * 1024 })
  useEffect(() => {
    let active = true
    void apiFetch<{ maxVideoUploadBytes?: number; maxAiReviewBytes?: number; media?: { uploadMaxBytes?: number; reviewMaxBytes?: number } }>('/capabilities').then((capabilities) => {
      if (!active) return
      const upload = capabilities.maxVideoUploadBytes ?? capabilities.media?.uploadMaxBytes
      const review = capabilities.maxAiReviewBytes ?? capabilities.media?.reviewMaxBytes
      setLimits({
        maxVideoUploadBytes: typeof upload === 'number' && Number.isSafeInteger(upload) && upload > 0 ? upload : MAX_STORED_VIDEO_BYTES,
        maxAiReviewBytes: typeof review === 'number' && Number.isSafeInteger(review) && review > 0 ? review : 80 * 1024 * 1024,
      })
    }).catch(() => undefined)
    return () => { active = false }
  }, [])
  const uploadLimitMb = Math.round(limits.maxVideoUploadBytes / 1024 / 1024 * 10) / 10
  const reviewLimitMb = Math.round(limits.maxAiReviewBytes / 1024 / 1024 * 10) / 10
  const legacyWorld = authorizedGuidePackId(username, username ? findAccount(username)?.profile?.storyPackId : undefined) === 'magic-queen'
  const encourageArt = legacyWorld ? './assets/generated/avatar-rainbow-kitty-20260907.webp' : DEFAULT_CHARACTER_ASSETS.aju
  const coachArt = legacyWorld ? './assets/generated/avatar-phantom-kitty-20260907.webp' : DEFAULT_CHARACTER_ASSETS.momo
  const gentleArt = legacyWorld ? './assets/generated/avatar-little-cloud-20260907.webp' : DEFAULT_CHARACTER_ASSETS.lili
  /* 记录删除(P1):二次确认目标(本机/云端任一存在即可删)与进行中/失败态 */
  const [deleteTarget, setDeleteTarget] = useState<{ key: string; fileName: string; local?: StoredVideo; server?: MyVideoRow } | null>(null)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState('')
  const [phase, setPhase] = useState<'pick' | 'working' | 'report'>('pick')
  const [step, setStep] = useState<VideoAnalysisStepId>('parse')
  const [fileName, setFileName] = useState('')
  const [selectedFileSize, setSelectedFileSize] = useState<number | null>(null)
  const [uploadProgress, setUploadProgress] = useState<VideoUploadProgressInfo | null>(null)
  // 报告页「视频预览」用的本次文件与曲名(纯展示状态,不影响分析链路)
  const [reportFile, setReportFile] = useState<File | null>(null)
  const [reportScoreTitle, setReportScoreTitle] = useState('')
  const reportVideoRef = useRef<HTMLVideoElement | null>(null)
  const historyVideoRefs = useRef<Record<string, HTMLVideoElement | null>>({})
  const [pendingHistorySeek, setPendingHistorySeek] = useState<{ key: string; seconds: number } | null>(null)
  // 选择页「本次练习曲目」展示(只读)
  const [currentScoreTitle, setCurrentScoreTitle] = useState('')
  const [error, setError] = useState('')
  const [report, setReport] = useState<(VideoAnalysisReport & { assessmentAvailable: boolean }) | null>(null)
  const [k3Review, setK3Review] = useState<K3ReviewContent | null>(null)
  const [k3Offline, setK3Offline] = useState(false)
  // 云端任务终态失败时的服务端说明(outcome-unknown 等),原样展示,不编造
  const [k3Error, setK3Error] = useState('')
  // 用户主动停止等待(任务仍在服务端跑,结果落到「练习点评记录」)
  const [k3Stopped, setK3Stopped] = useState(false)
  const [aiScore, setAiScore] = useState<number | null>(null)
  const [skillProgressMessage, setSkillProgressMessage] = useState('')
  const [myVideos, setMyVideos] = useState<StoredVideo[]>([])
  // 服务端视频记录(跨设备历史:完整 AI 评语 + 老师评语 + 7 天内的视频文件)
  const [serverVideos, setServerVideos] = useState<MyVideoRow[]>([])
  // P1:网络失败保留已显示内容,只提示「暂时未能更新」+重试,不清空成「没有记录」
  const [serverVideosFailed, setServerVideosFailed] = useState(false)
  // 「查看点评」弹窗:标题「本次练习点评」+ 曲名/文件名/日期 + 全量点评 + 老师评语
  const [reviewModal, setReviewModal] = useState<{
    entryKey: string
    playable: boolean
    fileName: string
    uploadedAt: string
    scoreTitle?: string
    review: K3ReviewContent | null
    aiComment: string | null
    teacherComment: string | null
    serverId?: string
  } | null>(null)
  // P1:默认 10 条 + 加载更多,不一次加载所有播放器和 Blob
  const [historyLimit, setHistoryLimit] = useState(10)
  // P1:播放器收在「播放视频」按钮后,点开才挂载
  const [playingKey, setPlayingKey] = useState<string | null>(null)
  const analyzeRequestRef = useRef(0)
  // 当前等待中的云端点评任务:「取消点评」(queued) /「停止等待」(running) 按钮用
  const k3JobRef = useRef<{ id: string; status: 'queued' | 'running' } | null>(null)
  const k3StopRef = useRef(false)
  const [k3JobActive, setK3JobActive] = useState<'queued' | 'running' | null>(null)
  useEffect(() => () => { analyzeRequestRef.current += 1 }, [])
  // 学员端:加载自己的视频记录与老师示范(本账号命名空间) + 服务端历史记录
  const loadServerVideos = () => {
    setServerVideosFailed(false)
    return fetchMyVideos()
      .then(setServerVideos)
      .catch(() => setServerVideosFailed(true)) // 保留已显示内容
  }
  useEffect(() => {
    if (phase !== 'pick') return
    const username = currentSessionUsername()
    if (!username) return
    void getAllRecordsAny<StoredVideo>('videos').then((all) => {
      setMyVideos(all.filter((video) => video.id.startsWith(`u:${username}:`)).sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt)))
    }).catch(() => setMyVideos([]))
    void loadServerVideos()
  }, [phase])
  /* 选择页展示「本次练习曲目」(只读;真正的曲目上下文仍在 analyzeFile 里按需解析) */
  useEffect(() => {
    if (phase !== 'pick') return
    void getRecord<StoredScore>('scores', 'current')
      .then((saved) => setCurrentScoreTitle(saved?.title?.trim() || ''))
      .catch(() => setCurrentScoreTitle(''))
  }, [phase])
  /* 刷新恢复:历史卡里有 queued/running 的点评任务 → 恢复轮询,终态后重拉记录(P4b) */
  useEffect(() => {
    if (phase !== 'pick') return
    const active = serverVideos.find((row) => row.latestJob && (row.latestJob.status === 'queued' || row.latestJob.status === 'running'))
    const jobId = active?.latestJob?.id
    if (!jobId) return
    let alive = true
    const timer = window.setInterval(() => {
      void fetchVideoReviewJob(jobId).then(({ job }) => {
        if (!alive) return
        if (job.status !== 'queued' && job.status !== 'running') void loadServerVideos()
      }).catch(() => undefined)
    }, 2000)
    return () => { alive = false; window.clearInterval(timer) }
  }, [phase, serverVideos])
  const reset = () => {
    analyzeRequestRef.current += 1
    k3JobRef.current = null
    k3StopRef.current = false
    setK3JobActive(null)
    setPhase('pick')
    setStep('parse')
    setFileName('')
    setSelectedFileSize(null)
    setUploadProgress(null)
    setReportFile(null)
    setReportScoreTitle('')
    setError('')
    setReport(null)
    setK3Review(null)
    setK3Offline(false)
    setK3Error('')
    setK3Stopped(false)
    setAiScore(null)
    setSkillProgressMessage('')
  }
  const analyzeFile = async (file: File) => {
    const request = ++analyzeRequestRef.current
    k3JobRef.current = null
    k3StopRef.current = false
    setK3JobActive(null)
    setError('')
    setReport(null)
    setK3Review(null)
    setK3Offline(false)
    setK3Error('')
    setK3Stopped(false)
    setAiScore(null)
    setSkillProgressMessage('')
    setFileName(file.name)
    setSelectedFileSize(file.size)
    setUploadProgress(null)
    if (file.size > MAX_VIDEO_BYTES) {
      setError('这个视频太大了，请选择 200MB 以内的视频。')
      return
    }
    setReportFile(file)
    setPhase('working')
    setStep('parse')
    let decoded: VideoAudioData | null = null
    try {
      decoded = await decoder(file)
    } catch {
      decoded = null
    }
    if (request !== analyzeRequestRef.current) return
    let scoreTitle = 'Beethoven · 欢乐颂'
    let currentScore: ResolvedStoredScore | undefined
    try {
      const saved = await getRecord<StoredScore>('scores', 'current')
      if (saved) {
        const resolved = await resolveStoredScore(saved)
        currentScore = resolved
        scoreTitle = resolved.title || scoreTitle
      }
    } catch { /* 曲名上下文是可选项 */ }
    setReportScoreTitle(scoreTitle)
    /* 云端档案(P4b 新链路):选文件即按 clientUploadId 建档(同文件重选=同一档案),
       流式上传原始媒体;≤100MB 才上云。失败(断网/未登录)不阻断:保持本机存档,云端点评同步降级。 */
    let serverVideo: MyVideoRow | null = null
    let clientUploadId: string | null = null
    if (file.size <= limits.maxVideoUploadBytes) {
      setStep('upload')
      setUploadProgress({ percent: 0, loaded: 0, total: file.size })
      try {
        clientUploadId = await ensureClientUploadId(file)
        serverVideo = await ensureServerVideoWithProgress(
          file,
          currentScore?.serverId ?? null,
          clientUploadId,
          (info) => {
            if (request === analyzeRequestRef.current) setUploadProgress(info)
          },
        )
      } catch { serverVideo = null }
      if (request !== analyzeRequestRef.current) return
    }
    /* 本机存档(IndexedDB Blob):本地回放与离线可看;serverId/clientUploadId 供历史记录合并 */
    let archived: StoredVideo | null = null
    if (file.size <= (limits.maxVideoUploadBytes || 100 * 1024 * 1024)) {
      archived = {
        id: `v-${Date.now()}`, kind: 'practice', fileName: file.name, mimeType: k3VideoMimeType(file),
        uploadedAt: new Date().toISOString(), scoreTitle, sizeBytes: file.size, video: file,
        ...(serverVideo ? { serverId: serverVideo.id } : {}),
        ...(clientUploadId ? { clientUploadId } : {}),
      }
      try { await putRecord('videos', archived) } catch { archived = null }
    }
    /* K3 云端点评任务:提交持久任务并轮询到终态;queued 可取消,running 只能停止等待。
       点评版本落服务端(跨设备可见);失败时原样展示服务端说明,绝不编造评语。 */
    const tryK3 = async (assessmentAvailable = true): Promise<{ kind: 'review'; review: K3ReviewContent } | { kind: 'stopped' } | { kind: 'error'; message: string } | { kind: 'unavailable' }> => {
      if (!assessmentAvailable) return { kind: 'error', message: '声音样本不足，本次不请求 AI 点评、不评分，也不更新技能进度。' }
      if (!serverVideo) return { kind: 'unavailable' }
      if (file.size > limits.maxAiReviewBytes) return { kind: 'error', message: `视频超过 AI 点评上限 ${reviewLimitMb}MB，本次仅提供本机测量；存档与否取决于上传结果。` }
      const videoId = serverVideo.videoId ?? serverVideo.id
      try {
        const job = await submitCloudReview(videoId, `${clientUploadId ?? videoId}:${request}`)
        if (request !== analyzeRequestRef.current) return { kind: 'stopped' }
        k3JobRef.current = { id: job.id, status: job.status === 'running' ? 'running' : 'queued' }
        setK3JobActive(job.status === 'running' ? 'running' : 'queued')
        const waited = await waitForReviewJob(job.id, {
          shouldStop: () => request !== analyzeRequestRef.current || k3StopRef.current,
          onJob: (current) => {
            if (current.status === 'running') {
              k3JobRef.current = { id: current.id, status: 'running' }
              setK3JobActive('running')
            }
          },
        })
        k3JobRef.current = null
        setK3JobActive(null)
        if (request !== analyzeRequestRef.current || waited.kind === 'stopped') return { kind: 'stopped' }
        const finalJob = waited.job
        if (finalJob.status === 'succeeded' && finalJob.review?.aiReview) {
          const sanitized = sanitizeK3Review(finalJob.review.aiReview) ?? finalJob.review.aiReview
          return { kind: 'review', review: sanitized }
        }
        if (finalJob.status === 'cancelled') return { kind: 'stopped' }
        return { kind: 'error', message: finalJob.errorMessage || 'K3 老师这次没能看完视频，稍后再传一次试试。' }
      } catch (error) {
        k3JobRef.current = null
        setK3JobActive(null)
        if (request !== analyzeRequestRef.current) return { kind: 'stopped' }
        return { kind: 'error', message: error instanceof CloudReviewError ? error.message : '云端点评暂时连不上，稍后再试。' }
      }
    }
    if (decoded === null) {
      /* 解码失败(如 iPhone 的 MOV):不阻断——视频已存档(老师可直接观看点评),
         仍提交云端 K3 任务(云端直接看视频,不依赖本地音频指标);都不行时诚实说明 */
      setStep('k3')
      const k3 = await tryK3(true)
      if (request !== analyzeRequestRef.current) return
      if (k3.kind === 'review') {
        if (archived) { try { await putRecord('videos', { ...archived, k3Review: k3.review }) } catch { /* 写回失败不阻断点评展示 */ } }
        setError('')
        setK3Error('')
        setK3Offline(false)
        setK3Stopped(false)
        setK3Review(k3.review)
        setReport(null)
        setPhase('report')
        return
      }
      setError('本机分析暂时读不了这个视频的音频。')
      setPhase('pick')
      return
    }
    try {
      setStep('listen')
      // 让出主线程,保证「正在听音高与节奏…」先渲染,再跑同步的 PCM 分析
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      // 若本地有已确认谱面,把目标传入做命中对齐;定弦偏差沿用最近一次练习的校准值
      const scoreTargets = currentScore ? scoreDraftToTargets(currentScore.draft) : []
      const targets = scoreTargets.length ? scoreTargets : undefined
      let tuningOffsetCents: number | undefined
      if (request !== analyzeRequestRef.current) return
      const result = objectiveAudioReport(analyzePerformancePcm({
        samples: decoded.samples,
        sampleRate: decoded.sampleRate,
        ...(targets ? { targets } : {}),
        ...(tuningOffsetCents !== undefined ? { tuningOffsetCents } : {}),
      }))
      setStep('write')
      await new Promise((resolve) => window.setTimeout(resolve, 0))
      if (request !== analyzeRequestRef.current) return
      // K3 云端点评:本地报告之后追加;贝司/电吉他/扫弦只要存在有效声音活动即可自动触发云端专业评价
      setStep('k3')
      const k3 = await tryK3(canTriggerCloudVideoReview(result))
      if (request !== analyzeRequestRef.current) return
      const k3Content = k3.kind === 'review' ? k3.review : null
      if (k3.kind === 'error') setK3Error(k3.message)
      if (k3.kind === 'stopped') setK3Stopped(true)
      setK3Review(k3Content)
      setK3Offline(!k3Content && k3.kind === 'unavailable')
      setReport(result)
      setPhase('report')
      // AI 打分:由命中目标率与节奏稳定度合成(两者都没有证据时诚实不打分);
      // 今日最高分写入 settings,海报分享页读取展示
      const hitRatio = result.metrics.targetMatched !== null && result.metrics.targetTotal ? result.metrics.targetMatched / result.metrics.targetTotal : null
      const aiScore = result.assessmentAvailable && hitRatio !== null ? Math.round(hitRatio * 100) : null
      setAiScore(aiScore)
      if (result.assessmentAvailable && currentScore && targets && result.metrics.targetMatched !== null && result.metrics.targetTotal !== null) {
        // Keep the raw percentage for the 80% gate. Rounding first would turn
        // 79.5% into a false pass; only the learner-facing message is rounded.
        const accuracy = result.metrics.targetTotal > 0
          ? result.metrics.targetMatched / result.metrics.targetTotal * 100
          : null
        const completion = result.metrics.targetTotal > 0
          ? Math.min(1, result.metrics.onsetCount / result.metrics.targetTotal)
          : 0
        const reliable = result.assessmentAvailable
        const techniqueIds = currentScore.verifiableTechniqueIds.filter((id) => inferVideoVerifiableTechniques(currentScore!.draft).includes(id))
        const skillResult = recordFirstSkillScore(progress, {
          scoreKey: currentScore.scoreKey,
          techniqueIds,
          reliable,
          accuracy,
          completion,
        })
        if (skillResult.progress !== progress) update(skillResult.progress)
        if (skillResult.newlyUnlockedTechniqueIds.length) {
          setSkillProgressMessage(`首次通过，已点亮：${techniqueNames(skillResult.newlyUnlockedTechniqueIds)}`)
        } else if (skillResult.newlyUpgradedTechniqueIds.length) {
          setSkillProgressMessage(`本曲通过，技能已升级：${techniqueNames(skillResult.newlyUpgradedTechniqueIds)}`)
        } else if (reliable && completion >= 0.8 && accuracy !== null && accuracy < 80) {
          setSkillProgressMessage(`本曲首次谱面命中率 ${Math.round(accuracy)}%，达到 80% 才会点亮技能。`)
        }
      }
      if (aiScore !== null) {
        try {
          const recordId = `daily-best-${today}`
          const existing = await getRecord<{ id: string; score: number }>('settings', recordId)
          if (!existing || aiScore > existing.score) {
            await putRecord('settings', { id: recordId, date: today, score: aiScore, summary: result.summary })
          }
        } catch { /* 分数记录失败不影响点评 */ }
      }
      // K3 评语写回本机存档(存档在分析前已建好并带有 serverId;写回失败不影响本次点评)
      if (archived && k3Content) {
        try { await putRecord('videos', { ...archived, k3Review: k3Content }) } catch { /* 写回失败不影响本次点评 */ }
      }
    } catch {
      if (request !== analyzeRequestRef.current) return
      setError('这次分析没有完成，请再试一次。')
      setPhase('pick')
    }
  }
  if (phase === 'working') {
    const activeIndex = VIDEO_ANALYSIS_STEPS.findIndex((item) => item.id === step)
    /* queued 时可真取消(服务端未开始调用,不产生计费);running 只能停止等待(不承诺取消计费) */
    const stopK3Wait = () => {
      const job = k3JobRef.current
      if (job && job.status !== 'running') {
        void cancelVideoReviewJob(job.id).catch(() => undefined)
      }
      k3StopRef.current = true
    }
    return <main className="view-video page video-page vd-working-page">
      <section className="sd-video-progress vd-progress" aria-live="polite">
        <div className="sd-video-progress-orb">
          <span className="vd-progress-orb-icon"><Volume2 size={30} /></span>
          <span className="sd-video-progress-file">
            {fileName}
            {selectedFileSize !== null ? ` · ${formatFileSizeMb(selectedFileSize)}` : ''}
          </span>
        </div>
        <h2>{step === 'k3' ? 'K3 老师正在细看视频（通常 1-3 分钟）…' : VIDEO_ANALYSIS_STEPS[activeIndex].working}</h2>
        {selectedFileSize !== null && selectedFileSize > LARGE_VIDEO_HINT_BYTES && (
          <p className="v85-size-warning" role="status">
            视频偏大（{formatFileSizeMb(selectedFileSize)}），云端会自动压缩转码以便流畅上传与 AI 点评。
          </p>
        )}
        {step === 'upload' && uploadProgress && (
          <div className="v85-upload-progress-card" aria-label="视频上传进度">
            <div className="v85-upload-progress-head">
              <span>视频云端上传中</span>
              <span>{uploadProgress.percent}%</span>
            </div>
            <div
              className="v85-upload-progress-track"
              role="progressbar"
              aria-label="视频上传进度条"
              aria-valuemin={0}
              aria-valuemax={100}
              aria-valuenow={uploadProgress.percent}
            >
              <div className="v85-upload-progress-fill" style={{ width: `${uploadProgress.percent}%` }} />
            </div>
            <div className="v85-upload-progress-meta">
              <span>已上传 {formatFileSizeMb(uploadProgress.loaded)} / {formatFileSizeMb(uploadProgress.total || selectedFileSize || 0)}</span>
              <span>请保持网络畅通</span>
            </div>
          </div>
        )}
        <ol className="sd-video-steps vd-steps">
          {VIDEO_ANALYSIS_STEPS.map((item, index) => {
            const StepIcon = STEP_ICON[item.id]
            return <li key={item.id} className={index < activeIndex ? 'done' : index === activeIndex ? 'active' : ''}>
              <span className="vd-step-icon" aria-hidden="true">{index < activeIndex ? <Check size={14} /> : <StepIcon size={15} />}</span>
              <span className="vd-step-text"><b>{item.label}</b><small>{STEP_SUB[item.id]}</small></span>
            </li>
          })}
        </ol>
        {step === 'k3' && <div className="sd-video-k3-wait">
          <button type="button" className="quiet vd-stop-btn" onClick={stopK3Wait}>{k3JobActive === 'running' ? '停止等待' : '取消点评'}</button>
          {k3JobActive === 'running' && <small className="onboarding-hint">点评已在进行，停止等待不影响结果；出来后会保存在「练习点评记录」里。</small>}
        </div>}
      </section>
    </main>
  }
  if (phase === 'report' && report) {
    const { metrics, verdicts } = report
    const displayK3Review = normalizeReviewForDisplay(k3Review)
    const strengths = verdicts.filter((verdict) => verdict.kind === 'strength')
    const improvements = verdicts.filter((verdict) => verdict.kind === 'improvement')
    const heroHeadline = report.assessmentAvailable ? report.summary : (displayK3Review?.summary ?? report.summary)
    const chips: { label: string; value: string }[] = [
      { label: '时长', value: `${metrics.durationSeconds.toFixed(1)} 秒` },
      { label: '有声占比', value: `${Math.round(metrics.voicedRatio * 100)}%` },
    ]
    // null 指标意味着分析核心没有足够证据,UI 同样不展示,不猜数字
    if (metrics.medianCentsOff !== null) chips.push({ label: '音准偏差', value: `${metrics.medianCentsOff > 0 ? '+' : ''}${metrics.medianCentsOff} 音分` })
    if (metrics.rhythmRegularity !== null) chips.push({ label: '间隔一致度', value: `${Math.round(metrics.rhythmRegularity * 100)}%` })
    chips.push({ label: '起音数', value: `${metrics.onsetCount}` })
    if (metrics.targetMatched !== null && metrics.targetTotal !== null) chips.push({ label: '命中目标', value: `${metrics.targetMatched} / ${metrics.targetTotal}` })
    const seekReportVideo = (seconds: number) => {
      seekAndPlayVideo(reportVideoRef.current, seconds)
      reportVideoRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
    }
    return <main className="view-video page video-page vd-report-page">
      <button className="back vd-back" onClick={onBack}><ArrowLeft size={18} />{text('返回练习')}</button>
      <section className="sd-video-summary vd-hero">
        <div className="vd-hero-text">
          <p className="tiny-tag">本次练习点评{fileName ? ` · ${fileName}` : ''}</p>
          <h1>{heroHeadline}</h1>
          <AiReviewNotice />
          {aiScore !== null && <p className="sd-video-score vd-score">谱面对照参考分 <b>{aiScore}</b> 分</p>}
          {skillProgressMessage && <p className="sd-video-skill-progress vd-skill-progress" role="status">{skillProgressMessage}</p>}
        </div>
        <div className="vd-hero-art" aria-hidden="true">
          <img className="vd-hero-kitty" src={encourageArt} alt="" />
          <img className="vd-hero-queen" src={protagonist.asset} alt="" />
        </div>
      </section>
      <div className="vd-report-grid">
        <div className="vd-report-col">
          {reportFile && <section className="vd-video-card" aria-label="练习视频">
            <div className="vd-video-card-head"><Play size={16} aria-hidden="true" />{reportScoreTitle ? `《${reportScoreTitle}》练习片段` : fileName || '练习视频'}</div>
            <PickedVideoPlayer file={reportFile} onVideoNode={(node) => { reportVideoRef.current = node }} />
          </section>}
          <section className="vd-stats-card" aria-label="练习数据概览">
            <div className="vd-stats-head">
              <h2>练习数据概览</h2>
              <p>本机音频测量仅提供声音线索，无法判断画面、手型或整体演奏水平。</p>
            </div>
            <div className="sd-video-chips vd-stats">{chips.map((chip) => {
              const meta = CHIP_ICON[chip.label] ?? { Icon: Music, tone: 'purple' as ChipTone }
              return <span key={chip.label} className={`sd-video-chip vd-stat vd-stat-${meta.tone}`}>
                <span className="vd-stat-icon" aria-hidden="true"><meta.Icon size={18} /></span>
                <span className="vd-stat-text"><small>{chip.label}</small><b>{chip.value}</b></span>
              </span>
            })}</div>
          </section>
        </div>
        <div className="vd-report-col">
          {displayK3Review ? (
            <AiProfessionalReviewCard
              review={displayK3Review}
              mode="report"
              onSeek={seekReportVideo}
              onStartDrill={(drill) => launchPracticeWithTomorrowDrill(drill)}
            />
          ) : k3Error ? <p className="sd-video-k3-offline vd-k3-offline">{k3Error}</p> : k3Offline ? <p className="sd-video-k3-offline vd-k3-offline">K3 老师现在不在线，下面是练吉他本地分析的结果</p> : k3Stopped ? <p className="sd-video-k3-offline vd-k3-offline">已停止等待 K3 老师的细评；结果出来后会在「练习点评记录」里更新。</p> : null}
          <div className="vd-verdicts-grid">
            {strengths.length > 0 && <section className="sd-video-list sd-video-strengths vd-verdicts vd-verdicts-good" aria-label="声音小发现">
              <div className="vd-verdicts-head">
                <h2>弹得好的地方</h2>
                <img className="vd-verdicts-art" src={encourageArt} alt="" aria-hidden="true" />
              </div>
              <ul>{strengths.map((verdict, index) => <li key={`strength-${index}`}>
                <span className="vd-vtag">声音线索</span>
                <div className="sd-video-verdict-head">
                  <b>{verdict.title}</b>
                  {verdict.atSeconds !== undefined && (
                    <button
                      type="button"
                      className="sd-video-time v85-ts-chip"
                      title={`点击跳转到 ${formatVideoTimestamp(verdict.atSeconds)}`}
                      onClick={() => seekReportVideo(verdict.atSeconds!)}
                    >
                      <Play size={10} aria-hidden="true" />{formatVideoTimestamp(verdict.atSeconds)}
                    </button>
                  )}
                </div>
                <p>{verdict.detail}</p>
                <TimestampJumpBar items={extractVideoTimestamps(verdict.detail)} onSeek={seekReportVideo} />
              </li>)}</ul>
            </section>}
            {improvements.length > 0 && <section className="sd-video-list sd-video-improvements vd-verdicts vd-verdicts-next" aria-label="再听听这里">
              <div className="vd-verdicts-head">
                <h2>下次可以更好</h2>
                <img className="vd-verdicts-art" src={coachArt} alt="" aria-hidden="true" />
              </div>
              <ul>{improvements.map((verdict, index) => <li key={`improvement-${index}`}>
                <span className="vd-vtag">下一步练习</span>
                <div className="sd-video-verdict-head">
                  <b>{verdict.title}</b>
                  {verdict.atSeconds !== undefined && (
                    <button
                      type="button"
                      className="sd-video-time v85-ts-chip"
                      title={`点击跳转到 ${formatVideoTimestamp(verdict.atSeconds)}`}
                      onClick={() => seekReportVideo(verdict.atSeconds!)}
                    >
                      <Play size={10} aria-hidden="true" />{formatVideoTimestamp(verdict.atSeconds)}
                    </button>
                  )}
                </div>
                <p>{verdict.detail}</p>
                <TimestampJumpBar items={extractVideoTimestamps(verdict.detail)} onSeek={seekReportVideo} />
              </li>)}</ul>
            </section>}
          </div>
        </div>
      </div>
      <div className="sd-video-actions vd-actions">
        <button className="quiet" type="button" onClick={onBack}><ArrowLeft size={16} />回到练习</button>
        <button type="button" className="quiet vd-cta-lavender" onClick={onSkills}><BarChart3 size={16} />查看技能</button>
        <button className="quiet" type="button" onClick={reset}><Upload size={16} />再评一个视频</button>
      </div>
    </main>
  }
  /* K3-only 报告:MOV 等格式本机解码失败,但云端 K3 已直接观看视频给出细评。
     没有本地音频指标,诚实说明点评来源,不编造本地数据。 */
  if (phase === 'report' && k3Review) {
    const displayK3Review = normalizeReviewForDisplay(k3Review) ?? k3Review
    const seekK3ReportVideo = (seconds: number) => {
      seekAndPlayVideo(reportVideoRef.current, seconds)
      reportVideoRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
    }
    return <main className="view-video page video-page vd-report-page">
      <button className="back vd-back" onClick={onBack}><ArrowLeft size={18} />{text('返回练习')}</button>
      <section className="sd-video-summary vd-hero">
        <div className="vd-hero-text">
          <p className="tiny-tag">本次练习点评{fileName ? ` · ${fileName}` : ''}</p>
          <h1>{displayK3Review.summary}</h1>
          <AiReviewNotice />
        </div>
        <div className="vd-hero-art" aria-hidden="true">
          <img className="vd-hero-kitty" src={encourageArt} alt="" />
          <img className="vd-hero-queen" src={protagonist.asset} alt="" />
        </div>
      </section>
      <div className="vd-report-grid">
        <div className="vd-report-col">
          {reportFile && <section className="vd-video-card" aria-label="练习视频">
            <div className="vd-video-card-head"><Play size={16} aria-hidden="true" />{reportScoreTitle ? `《${reportScoreTitle}》练习片段` : fileName || '练习视频'}</div>
            <PickedVideoPlayer file={reportFile} onVideoNode={(node) => { reportVideoRef.current = node }} />
          </section>}
          <p className="sd-video-k3-offline vd-k3-offline">本机未能读取视频音频，以下仅展示已返回的云端 AI 点评，不代表老师已查看或承诺留言。</p>
        </div>
        <div className="vd-report-col">
          <AiProfessionalReviewCard
            review={displayK3Review}
            mode="report"
            onSeek={seekK3ReportVideo}
            onStartDrill={(drill) => launchPracticeWithTomorrowDrill(drill)}
          />
        </div>
      </div>
      <div className="sd-video-actions vd-actions">
        <button className="quiet" type="button" onClick={onBack}><ArrowLeft size={16} />回到练习</button>
        <button type="button" className="quiet vd-cta-lavender" onClick={onSkills}><BarChart3 size={16} />查看技能</button>
        <button className="quiet" type="button" onClick={reset}><Upload size={16} />再评一个视频</button>
      </div>
    </main>
  }
  const referenceVideos = myVideos.filter((video) => video.kind === 'reference')
  const practiceVideos = myVideos.filter((video) => video.kind === 'practice')
  /* 练习点评记录 = 本机存档 ∪ 服务端记录(按 serverId 关联合并,一条记录只出一张卡):
     换设备后服务端记录仍在;媒体状态由服务端七态精确给出,旧空路径显示「只保存了点评」。 */
  const videoHistory = (() => {
    const serverById = new Map(serverVideos.map((row) => [row.id, row]))
    const matched = new Set<string>()
    const entries: {
      key: string
      fileName: string
      uploadedAt: string
      scoreTitle?: string
      local?: StoredVideo
      server?: MyVideoRow
    }[] = []
    for (const video of practiceVideos) {
      const server = video.serverId ? serverById.get(video.serverId) : undefined
      if (server) matched.add(server.id)
      entries.push({ key: video.id, fileName: video.fileName, uploadedAt: video.uploadedAt, scoreTitle: video.scoreTitle, local: video, server })
    }
    for (const row of serverVideos) {
      if (matched.has(row.id)) continue
      entries.push({ key: `srv-${row.id}`, fileName: row.title, uploadedAt: row.createdAt, server: row })
    }
    return entries.sort((a, b) => b.uploadedAt.localeCompare(a.uploadedAt) || a.key.localeCompare(b.key))
  })()
  const visibleHistory = videoHistory.slice(0, historyLimit)
  /* 打开「查看点评」:标记已读(通知去重),同一事件不因轮询/刷新重复提示 */
  const openReviewModal = (entry: (typeof videoHistory)[number]) => {
    const review = entry.local?.k3Review ?? entry.server?.aiReview ?? null
    const media = mediaTagFor(entry.server?.mediaState, Boolean(entry.local))
    setReviewModal({
      entryKey: entry.key,
      playable: Boolean(media.playable),
      fileName: entry.fileName,
      uploadedAt: entry.uploadedAt,
      scoreTitle: entry.scoreTitle,
      review,
      aiComment: entry.server?.aiComment ?? null,
      teacherComment: entry.server?.teacherComment ?? entry.local?.teacherComment?.text ?? null,
      serverId: entry.server?.id,
    })
    if (entry.server && !entry.server.learnerReadAt) {
      const serverId = entry.server.id
      void markMyVideoRead(serverId)
        .then(({ learnerReadAt }) => setServerVideos((rows) => rows.map((row) => (row.id === serverId ? { ...row, learnerReadAt } : row))))
        .catch(() => undefined) // 已读标记失败不影响阅读
    }
  }
  const jumpHistoryVideo = (entryKey: string, seconds: number, playable: boolean) => {
    if (!playable) return
    const existing = historyVideoRefs.current[entryKey]
    if (playingKey === entryKey && existing) {
      seekAndPlayVideo(existing, seconds)
      existing.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
      return
    }
    setPendingHistorySeek({ key: entryKey, seconds })
    setPlayingKey(entryKey)
  }
  return <main className="view-video page video-page">
    <button className="back vd-back" onClick={onBack}><ArrowLeft size={18} />{text('返回练习')}</button>
    <section className="vd-hero vd-hero-pick">
      <div className="vd-hero-text">
        <p className="tiny-tag">视频点评</p>
        <h1 aria-label="上传一段弹奏视频，听听看"><span className="vd-h1-line" aria-hidden="true">上传一段弹奏视频，</span><span className="vd-h1-line" aria-hidden="true">听听看&nbsp;🎵</span></h1>
        <p className="sd-video-pick-sub vd-hero-sub">支持 MP4 / MOV / WebM · 选择一段琴声清楚的弹奏视频</p>
        <details className="vd-limits-disclosure">
          <summary>查看文件大小与评测说明</summary>
          <p>AI 云端点评上限 {reviewLimitMb}MB，上传存档上限 {uploadLimitMb}MB；本机音频测量上限 200MB，本机存档上限 100MB。短片段或声音不足时不评分；上传成功后，已绑定的老师可查看并留言。</p>
        </details>
      </div>
      <div className="vd-hero-art" aria-hidden="true">
        <img className="vd-hero-cloud" src={gentleArt} alt="" />
        <img className="vd-hero-kitty" src={encourageArt} alt="" />
        <img className="vd-hero-queen" src={protagonist.asset} alt="" />
      </div>
    </section>
    <div className="vd-pick-grid">
      <section className="sd-video-pick vd-upload">
        <h2 className="vd-card-title">选择视频</h2>
        <label className="sd-video-drop vd-drop">
          <span className="vd-drop-icon" aria-hidden="true"><CloudUpload size={30} /></span>
          <span className="vd-drop-label">{fileName || '拖拽视频到这里，或点击选择'}</span>
          <small>MP4 / MOV / WebM · 具体大小限制见上方说明</small>
          <span className="vd-drop-cta" aria-hidden="true"><Video size={16} />选择视频</span>
          <input type="file" accept="video/*,.mov,.mp4,.webm" aria-label="选择弹奏视频" onChange={(event) => { const file = event.target.files?.[0]; if (file) void analyzeFile(file); event.target.value = '' }} />
        </label>
        {selectedFileSize !== null && (
          <div className="v85-file-meta-banner" aria-label="已选视频体积">
            <span>已选文件：{fileName || '练习视频'}</span>
            <b>{formatFileSizeMb(selectedFileSize)}</b>
          </div>
        )}
        {selectedFileSize !== null && selectedFileSize > LARGE_VIDEO_HINT_BYTES && selectedFileSize <= MAX_VIDEO_BYTES && (
          <p className="v85-size-warning" role="status">
            视频偏大，云端会自动压缩转码以便流畅上传与 AI 点评。
          </p>
        )}
        {error && <p className="inline-error" role="alert">{error}</p>}
      </section>
      <section className="vd-tips" aria-label="远程回课拍摄建议（可选）">
        <h2 className="vd-tips-title"><Lightbulb size={17} aria-hidden="true" />远程回课拍摄建议 <small style={{ fontWeight: 700, color: '#64748b', fontSize: '0.78em' }}>（可选参考）</small></h2>
        <ul className="v85-remote-checklist">
          {REMOTE_FILMING_CHECKLIST.map((item, idx) => (
            <li key={item.title} className="v85-checklist-item">
              <span className="v85-checklist-badge" aria-hidden="true">{idx + 1}</span>
              <span><b>{item.title}：</b>{item.detail}</span>
            </li>
          ))}
        </ul>
        {currentScoreTitle && <p className="vd-tips-score"><Music size={14} aria-hidden="true" />本次练习曲目：<b>{currentScoreTitle}</b></p>}
      </section>
    </div>
    <section className="vd-flow" aria-label="上传流程">
      <div className="vd-flow-head">
        <h2>上传流程</h2>
        <p>简单五步，AI 老师陪你一起进步！</p>
      </div>
      <ol className="vd-flow-steps">
        {VIDEO_ANALYSIS_STEPS.map((item, index) => {
          const StepIcon = STEP_ICON[item.id]
          return <li key={item.id}>
            <span className={`vd-flow-icon vd-flow-icon-${item.id}`} aria-hidden="true"><StepIcon size={20} /></span>
            <b>{index + 1}. {item.label}</b>
            <small>{STEP_SUB[item.id]}</small>
          </li>
        })}
      </ol>
    </section>
    {referenceVideos.length > 0 && <section className="sd-panel sd-my-videos vd-references" aria-label="老师示范视频">
      <div className="sd-panel-header vd-card-head"><Play size={17} aria-hidden="true" />老师给你的示范</div>
      {referenceVideos.map((video) => <div key={video.id} className="teacher-video-card vd-ref-card"><StoredVideoPlayer video={video} /><div className="teacher-video-meta"><span>{video.fileName} <small>{video.uploadedAt.slice(0, 10)}</small></span></div></div>)}
    </section>}
    {videoHistory.length > 0 && <section className="sd-panel sd-my-videos vd-history" aria-label="练习点评记录">
      <div className="sd-panel-header vd-card-head"><Upload size={17} aria-hidden="true" />练习点评记录</div>
      <p className="onboarding-hint">云端视频默认保留 7 天，点评继续保存。</p>
      {serverVideosFailed && <p className="sd-video-stale" role="status">暂时未能更新记录，已显示的内容保持不变。<button type="button" className="text-button" onClick={() => void loadServerVideos()}>重试</button></p>}
      {visibleHistory.map((entry) => {
        const review = normalizeReviewForDisplay(entry.local?.k3Review ?? entry.server?.aiReview ?? null)
        const instrumentMeta = review?.instrument ? VIDEO_INSTRUMENT_META[review.instrument] : null
        const reviewInvalidPlay = review?.isValidPlay === false || review?.playGrade === 'no_play' || review?.playGrade === 'not_string'
        const aiComment = entry.server?.aiComment ?? null
        const teacherComment = entry.server?.teacherComment ?? entry.local?.teacherComment?.text ?? null
        const media = mediaTagFor(entry.server?.mediaState, Boolean(entry.local))
        const teacherState = teacherStateOf({ teacherComment, submitted: Boolean(entry.server) })
        const jobActive = Boolean(entry.server?.latestJob && (entry.server.latestJob.status === 'queued' || entry.server.latestJob.status === 'running'))
        const aiState = jobActive ? { text: 'AI 点评中…', tone: 'muted' as const } : aiStateOf({ aiReview: review, aiComment })
        const summary = reviewSummaryOf({ aiReview: review, aiComment })
        const hasUnread = Boolean(entry.server && !entry.server.learnerReadAt && (review || aiComment || teacherComment))
        const aiTimestamps = extractVideoTimestamps([
          summary ?? '',
          aiComment ?? '',
          ...(review?.strengths.map((s) => s.detail) ?? []),
          ...(review?.improvements.map((s) => s.detail) ?? []),
        ].join(' '))
        const teacherTimestamps = extractVideoTimestamps(teacherComment)
        const pendingForCard = pendingHistorySeek?.key === entry.key ? pendingHistorySeek.seconds : null
        return <div key={entry.key} className="teacher-video-card sd-review-card vd-hrow">
          {playingKey === entry.key && (
            media.playable === 'local' && entry.local ? (
              <StoredVideoPlayer
                video={entry.local}
                onVideoNode={(node) => { historyVideoRefs.current[entry.key] = node }}
                pendingSeekSeconds={pendingForCard}
                onSeekConsumed={() => setPendingHistorySeek((cur) => (cur?.key === entry.key ? null : cur))}
              />
            ) : media.playable === 'cloud' && entry.server?.filePath ? (
              <video
                ref={(node) => {
                  historyVideoRefs.current[entry.key] = node
                  if (node && pendingForCard !== null) {
                    seekAndPlayVideo(node, pendingForCard)
                    setPendingHistorySeek((cur) => (cur?.key === entry.key ? null : cur))
                  }
                }}
                className="teacher-video-player"
                controls
                playsInline
                preload="metadata"
                poster="./assets/generated/video-poster-cover-20261019-640.webp"
                src={entry.server.filePath}
              />
            ) : null)}
          {playingKey !== entry.key && <div className="vd-hthumb" aria-hidden="true"><img src={GUITAR_ART} alt="" /></div>}
          <div className="teacher-video-meta sd-review-card-meta">
            <span className="sd-review-card-title">{displayVideoTitle(entry.fileName) || '练习视频'} <small>{entry.uploadedAt.slice(0, 10)}{entry.scoreTitle ? ` · ${entry.scoreTitle}` : ''}</small></span>
            <span className="sd-review-tags">
              {hasUnread && <em className="sd-review-tag sd-review-tag-new">新点评</em>}
              {instrumentMeta && review?.instrument && (
                <em className={`sd-review-tag v86-history-inst-tag is-${review.instrument}`}>
                  {instrumentMeta.emoji} {instrumentMeta.zh}
                </em>
              )}
              {reviewInvalidPlay ? (
                <em className="sd-review-tag v86-history-invalid-tag">未检测到有效弹奏</em>
              ) : typeof review?.overallScore === 'number' ? (
                <em className="sd-review-tag v86-history-score-tag">{review.overallScore} / 100</em>
              ) : null}
              <em className={`sd-review-tag sd-review-tag-${media.tone}`}>{media.text}</em>
              <em className={`sd-review-tag sd-review-tag-${aiState.tone}`}>{aiState.text}</em>
              {teacherState && <em className={`sd-review-tag sd-review-tag-${teacherState.tone}`}>{teacherState.text}</em>}
            </span>
            {media.note && <small className="onboarding-hint">{media.note}</small>}
            {summary && <ReviewSummaryLine text={summary} />}
            <TimestampJumpBar
              items={aiTimestamps}
              tone="ai"
              disabled={!media.playable}
              onSeek={(sec) => jumpHistoryVideo(entry.key, sec, Boolean(media.playable))}
            />
            {teacherComment && <small className="teacher-video-comment mine">老师评语：{teacherComment}</small>}
            <TimestampJumpBar
              items={teacherTimestamps}
              tone="teacher"
              disabled={!media.playable}
              onSeek={(sec) => jumpHistoryVideo(entry.key, sec, Boolean(media.playable))}
            />
            <span className="sd-review-card-actions">
              {(review || aiComment || teacherComment) && <button type="button" className="primary sd-review-open" onClick={() => openReviewModal(entry)}>查看点评<ChevronRight size={15} aria-hidden="true" /></button>}
              {media.playable && (
                playingKey === entry.key
                  ? <button type="button" className="quiet" onClick={() => setPlayingKey(null)}>收起视频</button>
                  : <button type="button" className="quiet" onClick={() => setPlayingKey(entry.key)}>播放视频</button>)}
              {/* P1:记录可删除(二次确认在弹层);删除后即可重新上传同名文件 */}
              <button type="button" className="quiet vd-delete-btn" aria-label={`删除记录：${displayVideoTitle(entry.fileName) || entry.fileName}`} onClick={() => {
                setDeleteError('')
                setDeleteTarget({
                  key: entry.key,
                  fileName: entry.fileName,
                  ...(entry.local ? { local: entry.local } : {}),
                  ...(entry.server ? { server: entry.server } : {}),
                })
              }}>删除</button>
            </span>
          </div>
        </div>
      })}
      {videoHistory.length > visibleHistory.length && (
        <button type="button" className="quiet sd-review-more" onClick={() => setHistoryLimit((limit) => limit + 10)}>
          加载更多（还有 {videoHistory.length - visibleHistory.length} 条）
        </button>)}
    </section>}
    {deleteTarget && (() => {
      /* P1 删除记录(二次确认):云端档案走 DELETE /videos(服务端鉴权+本人校验;点评中 409 原样透传),
         本机存档一并移除;失败诚实展示,不伪装已删。删除后可重新上传同名文件。 */
      const target = deleteTarget
      const confirmDelete = async () => {
        if (deleteBusy) return
        setDeleteBusy(true)
        setDeleteError('')
        try {
          if (target.server) await deleteMyVideo(target.server.id)
          if (target.local) {
            try { await deleteRecord('videos', target.local.id) } catch { /* 云端已删,本机清理失败不掩盖结果 */ }
          }
          if (playingKey === target.key) setPlayingKey(null)
          setReviewModal((modal) => (modal?.serverId && modal.serverId === target.server?.id ? null : modal))
          if (target.local) setMyVideos((rows) => rows.filter((row) => row.id !== target.local?.id))
          if (target.server) setServerVideos((rows) => rows.filter((row) => row.id !== target.server?.id))
          setDeleteTarget(null)
        } catch (error) {
          setDeleteError(error instanceof ApiError ? error.message : '删除没有成功，请检查网络后再试。')
          setDeleteBusy(false)
        }
      }
      const deleteName = displayVideoTitle(target.fileName) || target.fileName
      return <AppDialog label={`删除练习记录：${deleteName}`} alert onClose={() => { if (!deleteBusy) setDeleteTarget(null) }} overlayClassName="sd-review-modal-overlay vd-review-overlay">
        <div className="sd-review-modal vd-review-modal" onClick={(event) => event.stopPropagation()}>
          <header className="sd-review-modal-head">
            <h2 className="sd-review-modal-title">要删除这条练习记录吗？</h2>
          </header>
          <div className="sd-review-modal-body">
            <p className="onboarding-hint">「{deleteName}」{target.server ? '的云端视频、AI 点评与老师评语会一起删除' : '的本机存档会删除'}{target.local && target.server ? '，本机存档也会移除' : ''}；删除后不能找回。想重新点评的话，删除后可以重新上传这个视频。</p>
            {deleteError && <p className="inline-error" role="alert">{deleteError}</p>}
          </div>
          <div className="sd-video-actions vd-actions">
            <button type="button" className="quiet" disabled={deleteBusy} onClick={() => setDeleteTarget(null)}>再想想</button>
            <button type="button" className="primary" disabled={deleteBusy} onClick={() => void confirmDelete()}>{deleteBusy ? '正在删除…' : '确认删除'}</button>
          </div>
        </div>
      </AppDialog>
    })()}
    {reviewModal && (() => {
      const review = normalizeReviewForDisplay(reviewModal.review)
      const seekFromModal = (sec: number) => {
        const key = reviewModal.entryKey
        const canPlay = reviewModal.playable
        setReviewModal(null)
        jumpHistoryVideo(key, sec, canPlay)
      }
      return <AppDialog label={`本次练习点评 · ${displayVideoTitle(reviewModal.fileName) || '练习视频'}`} onClose={() => setReviewModal(null)} overlayClassName="sd-review-modal-overlay vd-review-overlay">
        {/* 内容卡 stopPropagation:点正文不关闭;背景/Esc/关闭按钮可关(AppDialog 已带焦点陷阱与焦点恢复) */}
        <div className="sd-review-modal vd-review-modal" onClick={(event) => event.stopPropagation()}>
          <header className="sd-review-modal-head">
            <div className="vd-review-title-wrap">
              <img className="vd-review-guitar" src={GUITAR_ART} alt="" aria-hidden="true" />
              <div>
                <h2 className="sd-review-modal-title">本次练习点评</h2>
                <p className="sd-review-modal-meta">{displayVideoTitle(reviewModal.fileName) || '练习视频'} · {reviewModal.uploadedAt.slice(0, 10)}{reviewModal.scoreTitle ? ` · ${reviewModal.scoreTitle}` : ''}</p>
              </div>
            </div>
            <button type="button" className="sd-review-modal-close" aria-label="关闭点评" onClick={() => setReviewModal(null)}>×</button>
          </header>
          <div className="sd-review-modal-body">
            {(review || reviewModal.aiComment) && <AiReviewNotice />}
            {review && (
              <AiProfessionalReviewCard
                review={review}
                mode="modal"
                seekDisabled={!reviewModal.playable}
                onSeek={seekFromModal}
                onStartDrill={(drill) => launchPracticeWithTomorrowDrill(drill, () => setReviewModal(null))}
              />
            )}
            {!review && reviewModal.aiComment && <p className="sd-video-k3-summary">{reviewModal.aiComment}</p>}
            {reviewModal.teacherComment && <div className="sd-review-modal-teacher vd-review-teacher">
              <h3>老师评语</h3>
              <p>{reviewModal.teacherComment}</p>
              <TimestampJumpBar
                items={extractVideoTimestamps(reviewModal.teacherComment)}
                tone="teacher"
                disabled={!reviewModal.playable}
                onSeek={seekFromModal}
              />
            </div>}
            {!review && reviewModal.aiComment && (() => {
              const modalAiTs = extractVideoTimestamps(reviewModal.aiComment)
              if (modalAiTs.length === 0) return null
              return (
                <TimestampJumpBar
                  items={modalAiTs}
                  tone="ai"
                  disabled={!reviewModal.playable}
                  onSeek={seekFromModal}
                />
              )
            })()}
          </div>
        </div>
      </AppDialog>
    })()}
  </main>
}


/* 合成工坊产出的展示边框素材(商店外的补充来源) */
