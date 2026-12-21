/**
 * P9 老师后台 + 学员侧配套的类型化客户端(契约对齐 server/routes-teacher.mjs)。
 *
 * 老师侧(全部要求 teacher/admin 角色 + 有效师生关系,越权 404「学员不存在」):
 * - GET  /teacher/students             被授权学员列表(含总时长/最近打卡/当前曲目)
 * - GET  /teacher/students/:id         学员详情(今日/本周分钟、曲谱、会话、视频、评级、世界、彩蛋)
 * - GET  /teacher/students/:id/characters|daily-knowledge-cards|collection  只读:学员角色/每日知识卡/卡牌收藏
 * - GET  /teacher/todos                待办五桶(待点评视频/即将到期任务/今日未练习/待确认技能/待发放礼品)
 * - GET  /teacher/activity?limit=20    近期动态(任务/评级/视频/打卡/练习,时间倒序;actor/subject/at/href)
 * - GET  /teacher/assignment-options(?studentId=)  布置选项:62 项技巧树目录 + 公共曲谱库 + 该学员曲谱
 * - POST /teacher/assignments          新建任务(支持 title/techniqueId 结构化标注);POST /teacher/assignments/batch 批量(1-50 学员)
 * - PATCH /teacher/assignments/:id     编辑字段 / 撤回(withdrawn) / 恢复(pending);已完成 409
 * - POST /teacher/assignments/:id/duplicate  复制为新 pending 任务
 * - GET  /teacher/ratings/preview      评级前奖励预览(积分/奖章/是否已发过)
 * - POST /teacher/ratings              提交评级(升级发奖事务化;发奖异常返回 rewardPending)
 * - POST /teacher/ratings/:id/retry-award    奖励补发(幂等,非升级 409)
 * - POST /teacher/redemptions/:id/transition  礼品批准/实际发放登记(pending→approved→fulfilled)
 * - GET  /teacher/videos               被授权学员的视频列表(含 filePath/AI 点评/老师评语)
 * - POST /teacher/videos/:id/read      已读标记(审计表达,不改行)
 * - POST /teacher/comments             老师评语保存(保存即「已点评」)
 * - POST /teacher/reference-videos     登记技能参考视频(techniqueId + title + filePath,旧通道)
 * - POST /teacher/reference-videos/upload  上传示范视频文件(落盘服务端媒体目录,学员可播)
 *
 * 学员侧配套:
 * - GET  /assignments + POST /assignments/:id/complete   我的任务与「我完成了」
 * - POST /videos + GET /videos         提交点评视频(元数据)与我的视频记录
 * - GET  /reference-videos(?techniqueId=)                老师登记的参考视频
 *
 * 全部走 apiFetch:同源 Cookie 会话;非 GET 自动补 Idempotency-Key(规格 14.8)。
 */

import { API_BASE, ApiError, apiFetch } from './client'
import type { ApiDeps } from './practice'
import type { CharacterListResult } from './characters'
import type { DailyKnowledgeCardView } from './dailyKnowledgeCards'
import type { CollectionOverview } from './collection'
import type { TechniqueId } from '../../domain/skills'
import type { SkillTier } from '../../domain/skillRating'
import type { K3ReviewContent } from '../k3/cloudReview'

type WriteOptions = ApiDeps & { idempotencyKey?: string }

/* ── 共享视图:任务(状态词汇 pending/completed/expired/withdrawn;expired 由 dueDate 派生) ── */

export type AssignmentStatus = 'pending' | 'completed' | 'expired' | 'withdrawn'

export type PracticeAssignmentView = {
  id: string
  studentId: string
  teacherId: string
  scoreId: string | null
  /** 结构化标题(可空列;旧任务为 null,展示回退 text)。 */
  title: string | null
  /** 技巧树标注(62 项目录 slug;旧任务为 null)。 */
  techniqueId: string | null
  text: string
  targetMinutes: number | null
  targetRepetitions: number | null
  dueDate: string | null
  status: AssignmentStatus
  assignedAt: string
  completedAt: string | null
}

/** 新建/编辑任务的字段(text 必填;目标与期限可选;scoreId 关联学员的曲谱;title/techniqueId 为结构化标注,可选)。 */
export type AssignmentFields = {
  text: string
  title?: string | null
  techniqueId?: string | null
  targetMinutes?: number | null
  targetRepetitions?: number | null
  dueDate?: string | null
  scoreId?: string | null
}

/* ── 老师:学员列表与详情 ── */

export type TeacherStudentSummary = {
  id: string
  username: string
  displayName: string
  status: string
  totalSeconds: number
  lastCheckinDate: string | null
  currentScoreTitle: string | null
}

export function fetchTeacherStudents(deps: ApiDeps = {}): Promise<TeacherStudentSummary[]> {
  return apiFetch<{ students: TeacherStudentSummary[] }>('/teacher/students', deps).then((result) => result.students)
}

export type StudentScoreRow = { id: string; title: string; scoreKey: string; version: number; isCurrent: number | boolean; createdAt: string }
export type StudentRatingRow = { techniqueId: TechniqueId; tier: SkillTier; note: string | null; ratedAt: string }
export type StudentVideoRow = { id: string; title: string; status: string; aiComment: string | null; teacherComment: string | null; createdAt: string }
export type StudentSessionRow = { id: string; scoreId: string | null; startedAt: string; endedAt: string; seconds: number; source: string }
export type StudentChestRow = { date: string; status: string; openedAt: string | null; reward: { name?: string; kind?: string; amount?: number } | null }

/** 学员详情(P9):完成证据 evidenceSessionCount 供老师核对,「完成」不证明演奏正确。 */
export type TeacherStudentDetail = {
  student: { id: string; username: string; displayName: string; status: string }
  points: number
  timezone: string
  todayMinutes: number
  weekMinutes: number
  checkins: Array<{ date: string; source: string; minutes: number }>
  totals: { totalSeconds: number; sessionCount: number }
  currentScore: { id: string; title: string; scoreKey: string } | null
  scoreHistory: StudentScoreRow[]
  ratings: StudentRatingRow[]
  pendingRatingAwards?: Array<{ ratingId: string; studentId: string; techniqueId: TechniqueId; tier: SkillTier }>
  assignments: Array<PracticeAssignmentView & { evidenceSessionCount: number }>
  videos: StudentVideoRow[]
  recentSessions: StudentSessionRow[]
  currentWorld: { worldId: string; generationVersion: number; worldName?: string | null } | null
  recentChests: StudentChestRow[]
}

export function fetchTeacherStudentDetail(studentId: string, deps: ApiDeps = {}): Promise<TeacherStudentDetail> {
  return apiFetch<TeacherStudentDetail>(`/teacher/students/${encodeURIComponent(studentId)}`, deps)
}

/* ── 老师:学员角色/每日知识卡/卡牌只读视图 ──
   端点复用学员侧视图契约,服务端只做
   teacher/admin 角色 + 师生关系校验,越权一律 404「学员不存在」。全部只读,
   前端不得提供重试/标星/换角等任何 mutation 入口。 */

export function fetchTeacherStudentCharacters(studentId: string, deps: ApiDeps = {}): Promise<CharacterListResult> {
  return apiFetch<CharacterListResult>(`/teacher/students/${encodeURIComponent(studentId)}/characters`, deps)
}

export function fetchTeacherStudentDailyKnowledgeCards(studentId: string, deps: ApiDeps = {}): Promise<DailyKnowledgeCardView[]> {
  return apiFetch<{ cards: DailyKnowledgeCardView[] }>(`/teacher/students/${encodeURIComponent(studentId)}/daily-knowledge-cards`, deps)
    .then((result) => result.cards)
}

export function teacherStudentDailyKnowledgeCardImageUrl(studentId: string, cardId: string): string {
  return `${API_BASE}/teacher/students/${encodeURIComponent(studentId)}/daily-knowledge-cards/${encodeURIComponent(cardId)}/image`
}

export function fetchTeacherStudentCollection(studentId: string, deps: ApiDeps = {}): Promise<CollectionOverview> {
  return apiFetch<CollectionOverview>(`/teacher/students/${encodeURIComponent(studentId)}/collection`, deps)
}

/* ── 老师:待办五桶 ── */

export type TeacherRedemptionStatus = 'pending' | 'approved'

export type TeacherRedemptionRow = {
  id: string
  studentId: string
  itemId: string
  itemName?: string | null
  points: number
  status: TeacherRedemptionStatus
  createdAt: string
  studentUsername?: string
}

export type TeacherTodos = {
  counts: {
    pendingVideos: number
    dueSoonAssignments: number
    idleStudents: number
    techniquesToConfirm: number
    pendingRedemptions: number
  }
  pendingVideos: Array<{ id: string; title: string; studentId: string; createdAt: string; studentUsername?: string }>
  dueSoonAssignments: Array<PracticeAssignmentView & { studentUsername?: string }>
  idleStudents: Array<{ studentId: string; username: string; displayName: string; date: string }>
  techniquesToConfirm: Array<{
    studentId: string
    username: string
    techniqueId: TechniqueId
    practiceSeconds: number
    /** Optional until the teacher-todos API migration is deployed. */
    evidenceState?: 'practice-only' | 'skill-confirmation'
    /** Most recent stored evidence time; older servers may omit it. */
    latestEvidenceAt?: string
  }>
  pendingRedemptions: TeacherRedemptionRow[]
}

export function fetchTeacherTodos(deps: ApiDeps = {}): Promise<TeacherTodos> {
  return apiFetch<TeacherTodos>('/teacher/todos', deps)
}

/* ── 老师:近期动态(待办右栏 feed;聚合被授权学员近 N 条动态,时间倒序) ── */

export type TeacherActivityType =
  | 'assignment.created' | 'assignment.completed' | 'rating.confirmed'
  | 'video.submitted' | 'video.ai-reviewed' | 'video.teacher-commented'
  | 'checkin' | 'practice.session'

/** 动态条目:actor 为动作发出者(学员或老师);href 为应用内资源引用(非 URL,前端按前缀映射跳转)。 */
export type TeacherActivityItem = {
  id: string
  type: TeacherActivityType
  actor: { id: string; name: string; role: 'student' | 'teacher' }
  studentId: string
  subject: string
  at: string
  href: string
  assignmentId?: string
  ratingId?: string
  techniqueId?: string
  videoId?: string | null
}

export function fetchTeacherActivity(limit = 20, deps: ApiDeps = {}): Promise<TeacherActivityItem[]> {
  return apiFetch<{ activity: TeacherActivityItem[] }>(`/teacher/activity?limit=${Math.trunc(limit) || 20}`, deps)
    .then((result) => result.activity)
}

/* ── 老师:任务布置选项(技巧树 62 项目录 + 公共曲谱库 + 指定学员曲谱) ── */

export type AssignmentTechniqueOption = { id: string; name: string; card: string; cardTitle: string; trackable: boolean }
export type AssignmentScoreOption = { id: string; title: string; isCurrent?: boolean }

export type TeacherAssignmentOptions = {
  techniques: AssignmentTechniqueOption[]
  libraryScores: AssignmentScoreOption[]
  studentScores: AssignmentScoreOption[]
}

export function fetchTeacherAssignmentOptions(studentId?: string, deps: ApiDeps = {}): Promise<TeacherAssignmentOptions> {
  const query = studentId ? `?studentId=${encodeURIComponent(studentId)}` : ''
  return apiFetch<TeacherAssignmentOptions>(`/teacher/assignment-options${query}`, deps)
}

/* ── 老师:任务管理 ── */

export function createTeacherAssignment(input: AssignmentFields & { studentId: string }, options: WriteOptions = {}): Promise<PracticeAssignmentView> {
  return apiFetch<{ assignment: PracticeAssignmentView }>('/teacher/assignments', {
    method: 'POST',
    body: { ...assignmentBody(input), studentId: input.studentId },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.assignment)
}

export function batchCreateTeacherAssignments(input: AssignmentFields & { studentIds: string[] }, options: WriteOptions = {}): Promise<PracticeAssignmentView[]> {
  return apiFetch<{ assignments: PracticeAssignmentView[] }>('/teacher/assignments/batch', {
    method: 'POST',
    body: { ...assignmentBody(input), studentIds: input.studentIds },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.assignments)
}

/** 编辑字段与状态(撤回 withdrawn / 恢复 pending);已完成任务服务端 409。 */
export function patchTeacherAssignment(
  id: string,
  patch: Partial<AssignmentFields> & { status?: 'withdrawn' | 'pending' },
  options: WriteOptions = {},
): Promise<PracticeAssignmentView> {
  return apiFetch<{ assignment: PracticeAssignmentView }>(`/teacher/assignments/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: patch,
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.assignment)
}

export function duplicateTeacherAssignment(id: string, options: WriteOptions = {}): Promise<PracticeAssignmentView> {
  return apiFetch<{ assignment: PracticeAssignmentView }>(`/teacher/assignments/${encodeURIComponent(id)}/duplicate`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.assignment)
}

function assignmentBody(input: AssignmentFields) {
  return {
    text: input.text,
    ...(input.title ? { title: input.title } : {}),
    ...(input.techniqueId ? { techniqueId: input.techniqueId } : {}),
    ...(input.targetMinutes !== undefined && input.targetMinutes !== null ? { targetMinutes: input.targetMinutes } : {}),
    ...(input.targetRepetitions !== undefined && input.targetRepetitions !== null ? { targetRepetitions: input.targetRepetitions } : {}),
    ...(input.dueDate ? { dueDate: input.dueDate } : {}),
    ...(input.scoreId ? { scoreId: input.scoreId } : {}),
  }
}

/* ── 老师:技能评级(预览 → 提交 → 补发) ── */

export type RatingPreview = {
  techniqueId: TechniqueId
  tier: SkillTier
  points: number
  medalItemId: string
  previousTier: SkillTier | null
  /** 该技能该级别历史上已发过奖(同级复评不重复发放)。 */
  alreadyAwarded: boolean
  /** 本次提交会真实发奖(升级且未发过)。 */
  wouldAward: boolean
  /** 服务端口径的人性化提示(含降级不惩罚文案)。 */
  hint: string
}

export function fetchRatingPreview(input: { studentId: string; techniqueId: TechniqueId; tier: SkillTier }, deps: ApiDeps = {}): Promise<RatingPreview> {
  const query = new URLSearchParams({ studentId: input.studentId, techniqueId: input.techniqueId, tier: input.tier })
  return apiFetch<{ preview: RatingPreview }>(`/teacher/ratings/preview?${query.toString()}`, deps).then((result) => result.preview)
}

export type TeacherRatingResult = {
  rating: { id: string; techniqueId: TechniqueId; tier: SkillTier; note: string | null; ratedAt: string }
  /** 实际入账的奖励(同级复评/降级为 null)。 */
  awarded: { points: number; medalItemId: string } | null
  /** 发奖异常:评级已保留,可用 retryTeacherRatingAward 补发,不要求重复评级。 */
  rewardPending: boolean
  points: number
}

export function createTeacherRating(
  input: { studentId: string; techniqueId: TechniqueId; tier: SkillTier; note?: string },
  options: WriteOptions = {},
): Promise<TeacherRatingResult> {
  return apiFetch<TeacherRatingResult>('/teacher/ratings', {
    method: 'POST',
    body: {
      studentId: input.studentId,
      techniqueId: input.techniqueId,
      tier: input.tier,
      ...(input.note !== undefined ? { note: input.note } : {}),
    },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export type RetryAwardResult = {
  awarded: { points: number; medalItemId: string } | null
  /** 奖励此前已入账(补发幂等,不重复发)。 */
  alreadyAwarded: boolean
  points: number
}

export function retryTeacherRatingAward(ratingId: string, options: WriteOptions = {}): Promise<RetryAwardResult> {
  return apiFetch<RetryAwardResult>(`/teacher/ratings/${encodeURIComponent(ratingId)}/retry-award`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

/** 老师礼品工作流:pending 先批准,线下交付后再登记 fulfilled。 */
export function transitionTeacherRedemption(
  id: string,
  to: 'approved' | 'fulfilled',
  options: WriteOptions = {},
): Promise<{ id: string; status: 'approved' | 'fulfilled' }> {
  return apiFetch<{ redemption: { id: string; status: 'approved' | 'fulfilled' } }>(`/teacher/redemptions/${encodeURIComponent(id)}/transition`, {
    method: 'POST',
    body: { to },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.redemption)
}

/* ── 老师:视频点评与参考视频 ── */

export type TeacherVideoRow = {
  id: string
  title: string
  status: string
  filePath: string | null
  aiComment: string | null
  teacherComment: string | null
  mediaState?: 'not-uploaded' | 'uploading' | 'available' | 'upload-failed' | 'expired' | 'missing' | 'unknown'
  mediaCleanedAt?: string | null
  createdAt: string
  studentUsername: string
  studentDisplayName: string
}

export function fetchTeacherVideos(deps: ApiDeps = {}): Promise<TeacherVideoRow[]> {
  return apiFetch<{ videos: TeacherVideoRow[] }>('/teacher/videos', deps).then((result) => result.videos)
}

/** 已读标记:服务端用审计表达(teacher.video-read),不改动视频行。 */
export function markTeacherVideoRead(id: string, options: WriteOptions = {}): Promise<{ id: string; readAt: string }> {
  return apiFetch<{ video: { id: string; readAt: string } }>(`/teacher/videos/${encodeURIComponent(id)}/read`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.video)
}

export type VideoTimestampNote = {
  seconds: number
  note: string
}

/** 保存/修改老师评语(保存即「已点评」);AI 点评缺失不影响本接口;可选附带时间轴打点笔记。 */
export function createTeacherComment(
  input: { videoId: string; comment: string; timestampNotes?: VideoTimestampNote[] },
  options: WriteOptions = {},
): Promise<{ id: string; teacherComment: string }> {
  return apiFetch<{ video: { id: string; teacherComment: string } }>('/teacher/comments', {
    method: 'POST',
    body: {
      videoId: input.videoId,
      comment: input.comment,
      ...(input.timestampNotes && input.timestampNotes.length > 0 ? { timestampNotes: input.timestampNotes } : {}),
    },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.video)
}

/** 向后兼容别名：老师视频批改接口（支持可选 timestampNotes）。 */
export const reviewTeacherVideo = createTeacherComment

export function createReferenceVideo(input: { techniqueId: TechniqueId; title: string; filePath: string }, options: WriteOptions = {}): Promise<{ id: string; techniqueId: TechniqueId; title: string; filePath: string }> {
  return apiFetch<{ referenceVideo: { id: string; techniqueId: TechniqueId; title: string; filePath: string } }>('/teacher/reference-videos', {
    method: 'POST',
    body: input,
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.referenceVideo)
}

/* ── 学员侧配套 ── */

export function fetchMyAssignments(deps: ApiDeps = {}): Promise<PracticeAssignmentView[]> {
  return apiFetch<{ assignments: PracticeAssignmentView[] }>('/assignments', deps).then((result) => result.assignments)
}

/** 「我完成了」:只表示学员标记完成任务要求,不证明演奏正确(pending/expired 可完成,其余 409)。 */
export function completeMyAssignment(id: string, options: WriteOptions = {}): Promise<{ id: string; status: AssignmentStatus; completedAt: string }> {
  return apiFetch<{ assignment: { id: string; status: AssignmentStatus; completedAt: string } }>(`/assignments/${encodeURIComponent(id)}/complete`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.assignment)
}

/* ── P4b 视频档案 + 云端点评任务(契约对齐 server/routes-videos.mjs)。
   新链路:clientUploadId 建档 → PUT 原始视频媒体 → 提交点评任务 → 轮询任务。
   旧 base64 端点(/videos/upload、/kimi/video-review)服务端保留给旧客户端,前端不再调用。 ── */

export type VideoReviewJobStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'outcome-unknown' | 'cancelled'

/** 一版点评(任务成功后落库;老师评语写回同一版本行)。 */
export type VideoReviewView = {
  id: string
  reviewVersion: number
  status: string
  aiComment: string | null
  aiReview: K3ReviewContent | null
  teacherComment: string | null
  learnerReadAt: string | null
  createdAt: string
}

export type VideoReviewJobView = {
  id: string
  videoId: string
  reviewVersion: number
  status: VideoReviewJobStatus
  errorCode: string | null
  errorMessage: string | null
  resultReviewId: string | null
  createdAt: string
  startedAt: string | null
  finishedAt: string | null
  /** status=succeeded 时随任务返回的最新一版点评 */
  review?: VideoReviewView
}

export type VideoMediaView = {
  id: string
  path: string
  bytes: number
  sha256: string
  mimeType: string
  state: string
  uploadedAt: string
  expiresAt: string | null
  cleanedAt: string | null
  cleanReason: string | null
}

export type MyVideoRow = {
  id: string
  /** 档案 id(新链路);旧未关联行为 null,此时 id 即旧点评行 id */
  videoId?: string | null
  clientUploadId?: string | null
  title: string
  status: string
  filePath: string | null
  aiComment: string | null
  /** 完整结构化 AI 评语(总结+表扬+改进);旧记录/失败时为空 */
  aiReview: K3ReviewContent | null
  teacherComment: string | null
  /** P1 精确媒体状态(七态);旧空路径为 unknown,绝不虚构清理 */
  mediaState?: 'not-uploaded' | 'uploading' | 'available' | 'upload-failed' | 'expired' | 'missing' | 'unknown'
  /** P1 expired 时的真实清理时间;unknown 为 null */
  mediaCleanedAt?: string | null
  /** P1 通知去重:学员打开点评详情后落库 */
  learnerReadAt?: string | null
  createdAt: string
  /** 该档案的点评版本数(新链路);旧行为 1 */
  reviewCount?: number
  latestReviewId?: string | null
  /** 最近一次点评任务;queued/running 时前端展示「点评中」并恢复轮询 */
  latestJob?: VideoReviewJobView | null
}

/** 建/取视频档案:同 clientUploadId 重复调用打开已有档案(existing=true),不新增卡片。 */
export function createVideoArchive(
  input: { clientUploadId: string; title: string; scoreId?: string | null },
  options: WriteOptions = {},
): Promise<{ video: MyVideoRow; existing: boolean }> {
  return apiFetch<{ video: MyVideoRow; existing?: boolean }>('/videos', {
    method: 'POST',
    body: {
      clientUploadId: input.clientUploadId,
      title: input.title,
      ...(input.scoreId ? { scoreId: input.scoreId } : {}),
    },
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => ({ video: result.video, existing: result.existing === true }))
}

export type VideoUploadProgressInfo = {
  percent: number
  loaded: number
  total: number
}

function isJsdomEnvironment(): boolean {
  return typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent ?? '')
}

/** 上传视频原始媒体:二进制流式 PUT(apiFetch 只支持 JSON,这里用裸 fetch 或浏览器 XHR 上传进度,错误映射同口径)。
    同内容重传服务端幂等返回已有媒体;413 too-large / 415 sniff-mismatch / 409 content-mismatch。 */
export async function uploadVideoMedia(
  videoId: string,
  file: Blob,
  mimeType: 'video/mp4' | 'video/quicktime' | 'video/webm',
  options: WriteOptions & { onProgress?: (info: VideoUploadProgressInfo) => void } = {},
): Promise<{ video: MyVideoRow; media: VideoMediaView }> {
  const url = `${API_BASE}/videos/${encodeURIComponent(videoId)}/media`
  const idempotencyKey = options.idempotencyKey ?? crypto.randomUUID()
  const onProgress = options.onProgress

  // 仅当显式传入 onProgress 且处于浏览器真实 XHR 环境（非自定义 fetchImpl、非 jsdom 单测）时走 XMLHttpRequest 获取真实上传进度
  if (onProgress && !options.fetchImpl && typeof XMLHttpRequest === 'function' && !isJsdomEnvironment()) {
    return new Promise<{ video: MyVideoRow; media: VideoMediaView }>((resolve, reject) => {
      const xhr = new XMLHttpRequest()
      xhr.open('PUT', url, true)
      xhr.withCredentials = true
      xhr.setRequestHeader('content-type', mimeType)
      xhr.setRequestHeader('idempotency-key', idempotencyKey)

      const fallbackTotal = file.size || 0
      onProgress({ percent: 0, loaded: 0, total: fallbackTotal })

      if (xhr.upload) {
        xhr.upload.onprogress = (event) => {
          const total = event.lengthComputable && event.total > 0 ? event.total : fallbackTotal
          const loaded = total > 0 ? Math.min(total, event.loaded) : event.loaded
          const percent = total > 0 ? Math.min(100, Math.round((loaded / total) * 100)) : 0
          onProgress({ percent, loaded, total })
        }
      }

      xhr.onload = () => {
        let payload: { video?: MyVideoRow; media?: VideoMediaView; error?: string; code?: string } = {}
        if (typeof xhr.responseText === 'string' && xhr.responseText) {
          try {
            payload = JSON.parse(xhr.responseText) as typeof payload
          } catch {
            payload = {}
          }
        }
        if (xhr.status < 200 || xhr.status >= 300) {
          reject(new ApiError(xhr.status, typeof payload.error === 'string' ? payload.error : `请求失败(${xhr.status})`, payload))
          return
        }
        if (!payload.video || !payload.media) {
          reject(new ApiError(xhr.status, '上传返回格式异常', payload))
          return
        }
        onProgress({ percent: 100, loaded: fallbackTotal, total: fallbackTotal })
        resolve({ video: payload.video, media: payload.media })
      }

      xhr.onerror = () => reject(new ApiError(0, '网络连接失败'))
      xhr.onabort = () => reject(new ApiError(0, '上传已取消'))
      xhr.ontimeout = () => reject(new ApiError(0, '上传超时，请检查网络连接后重试'))
      xhr.send(file)
    })
  }

  const fetchImpl = options.fetchImpl ?? fetch
  if (onProgress) {
    onProgress({ percent: 0, loaded: 0, total: file.size || 0 })
  }
  let response: Response
  try {
    response = await fetchImpl(url, {
      method: 'PUT',
      credentials: 'same-origin',
      headers: {
        'content-type': mimeType,
        'idempotency-key': idempotencyKey,
      },
      body: file,
    })
  } catch (error) {
    throw new ApiError(0, error instanceof Error ? error.message : '网络连接失败')
  }
  const payload = (await response.json().catch(() => ({}))) as { video?: MyVideoRow; media?: VideoMediaView; error?: string; code?: string }
  if (!response.ok) throw new ApiError(response.status, typeof payload.error === 'string' ? payload.error : `请求失败(${response.status})`, payload)
  if (!payload.video || !payload.media) throw new ApiError(response.status, '上传返回格式异常', payload)
  if (onProgress) {
    onProgress({ percent: 100, loaded: file.size || 0, total: file.size || 0 })
  }
  return { video: payload.video, media: payload.media }
}

/** 提交云端点评任务:202 新任务;同档案有进行中任务 → 200 deduped;同幂等键 → 200 replayed。 */
export function createVideoReviewJob(videoId: string, options: WriteOptions = {}): Promise<{ job: VideoReviewJobView; deduped: boolean; replayed: boolean }> {
  return apiFetch<{ job: VideoReviewJobView; deduped?: boolean; replayed?: boolean }>(`/videos/${encodeURIComponent(videoId)}/reviews`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => ({ job: result.job, deduped: result.deduped === true, replayed: result.replayed === true }))
}

export function fetchVideoReviewJob(jobId: string, deps: ApiDeps = {}): Promise<{ job: VideoReviewJobView }> {
  return apiFetch<{ job: VideoReviewJobView }>(`/video-review-jobs/${encodeURIComponent(jobId)}`, deps)
}

/** 取消排队中的任务;running → 409 job-running(不承诺取消计费,客户端只停止等待)。 */
export function cancelVideoReviewJob(jobId: string, options: WriteOptions = {}): Promise<{ job: VideoReviewJobView }> {
  return apiFetch<{ job: VideoReviewJobView }>(`/video-review-jobs/${encodeURIComponent(jobId)}/cancel`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export function fetchMyVideos(deps: ApiDeps = {}): Promise<MyVideoRow[]> {
  return apiFetch<{ videos: MyVideoRow[] }>('/videos', deps).then((result) => result.videos)
}

/** P1:学员主动打开点评详情 → 标记已读(通知去重,轮询/刷新不再重复提示)。
    档案 id 与旧点评行 id 服务端都兼容。 */
export function markMyVideoRead(videoId: string, options: WriteOptions = {}): Promise<{ id: string; learnerReadAt: string }> {
  return apiFetch<{ video: { id: string; learnerReadAt: string } }>(`/videos/${encodeURIComponent(videoId)}/read`, {
    method: 'POST',
    body: {},
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.video)
}

/** P1 审查修复:删除自己的视频记录(档案与旧未关联行服务端都兼容);
    点评中的记录服务端诚实 409,前端先做二次确认;删除后即可重新上传同名文件。 */
export function deleteMyVideo(videoId: string, options: WriteOptions = {}): Promise<{ ok: true; deletedId: string }> {
  return apiFetch<{ ok: true; deletedId: string }>(`/videos/${encodeURIComponent(videoId)}`, {
    method: 'DELETE',
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  })
}

export type ReferenceVideoRow = { id: string; techniqueId: TechniqueId; title: string; filePath: string; createdAt: string }

export function fetchReferenceVideos(techniqueId?: TechniqueId, deps: ApiDeps = {}): Promise<ReferenceVideoRow[]> {
  const path = techniqueId ? `/reference-videos?techniqueId=${encodeURIComponent(techniqueId)}` : '/reference-videos'
  return apiFetch<{ referenceVideos: ReferenceVideoRow[] }>(path, deps).then((result) => result.referenceVideos)
}

/** 上传响应(upload 端点不回 createdAt,列表刷新走 fetchReferenceVideos)。 */
export type ReferenceVideoUploadResult = { id: string; techniqueId: TechniqueId; title: string; filePath: string }

/**
 * 教师示范视频文件上传(示范视频服务端化):仅 teacher/admin;
 * 服务端做魔数嗅探与大小校验(同学员视频口径),落盘后 filePath 即可播放的 /media URL。
 * 413 超上限 / 415 内容类型不符如实抛出,调用方不得假装成功。
 */
export function uploadReferenceVideo(
  input: { techniqueId: TechniqueId; title?: string; fileName: string; mimeType: 'video/mp4' | 'video/quicktime' | 'video/webm'; base64: string },
  options: WriteOptions = {},
): Promise<ReferenceVideoUploadResult> {
  return apiFetch<{ referenceVideo: ReferenceVideoUploadResult }>('/teacher/reference-videos/upload', {
    method: 'POST',
    body: input,
    idempotencyKey: options.idempotencyKey,
    fetchImpl: options.fetchImpl,
  }).then((result) => result.referenceVideo)
}
