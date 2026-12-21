import { useTranslation } from 'react-i18next'
import i18n from '../i18n'

// Fixed interface copy only. Video titles, account names, summaries and API details stay verbatim.
export const adminVideosEnglish: Record<string, string> = {
  '视频与点评': 'Videos and reviews',
  '查看学员练习视频与点评进度，重复记录人工确认后再关联。': 'Review learner practice videos and feedback progress. Link duplicate records only after manual confirmation.',
  '全部记录': 'All records', '重复记录检查': 'Duplicate record check',
  '搜索视频': 'Search videos', '搜索标题 / 账号 / 曲谱': 'Search titles / accounts / scores',
  '媒体状态': 'Media status', '全部媒体状态': 'All media statuses',
  'AI 状态': 'AI status', '全部 AI 状态': 'All AI statuses',
  '老师状态': 'Teacher status', '全部老师状态': 'All teacher statuses', '查询': 'Search',
  '上传记录': 'Upload records', '正在读取视频数据…': 'Loading video data…',
  '没有符合条件的记录。': 'No records match these filters.', '视频记录': 'Video records',
  '全选当前页': 'Select all on this page', '选择视频 {{title}}': 'Select video {{title}}',
  '学员': 'Learner', '曲目 / 视频标题': 'Piece / video title', '上传时间': 'Uploaded',
  '存储状态': 'Storage status', 'AI 点评': 'AI review', '老师点评': 'Teacher review',
  '点评': 'Reviews', '操作': 'Actions', '详情': 'Details', '旧记录': 'Legacy record',
  '已合并 {{count}} 份重复': '{{count}} duplicates linked', '已选 {{count}} 项': '{{count}} selected',
  '批量操作': 'Bulk actions', '批量关联': 'Link selected', '清除选择': 'Clear selection',
  '上一页': 'Previous page', '第 {{page}} / {{pages}} 页 · 共 {{total}} 条': 'Page {{page}} / {{pages}} · {{total}} records', '下一页': 'Next page',
  '正在扫描重复候选…': 'Scanning duplicate candidates…',
  '候选(须人工确认,不会自动合并)': 'Candidates (manual confirmation required; never merged automatically)',
  '没有发现疑似重复的记录。': 'No suspected duplicate records found.',
  '内容哈希相同': 'Matching content hash', '同名 + 时间接近 + 摘要一致': 'Same name + close time + matching summary',
  '主卡(保留显示)': 'Primary (kept visible)', '重复(折叠进主卡)': 'Duplicate (folded into primary)',
  '确认关联（保留全部点评与文件）': 'Confirm link (keep all reviews and files)',
  '已确认的关联': 'Confirmed links', '还没有人工确认的关联。': 'No manually confirmed links yet.',
  '已确认关联': 'Confirmed links', '主卡': 'Primary', '折叠': 'Folded', '确认时间': 'Confirmed',
  '撤销关联': 'Revoke link', '时间不同': 'different time', '媒体:{{state}} · 点评 {{count}} 版': 'Media: {{state}} · {{count}} reviews',
  '摘要:{{summary}}': 'Summary: {{summary}}',
  '视频详情:{{title}}': 'Video details: {{title}}', '正在读取详情…': 'Loading details…',
  '视频档案': 'Video archive', '到期 {{date}}': 'expires {{date}}', '清理失败:{{error}}': 'cleanup failed: {{error}}',
  '重新点评': 'Re-run review', '已有排队/进行中的点评任务,未重复创建。': 'A queued or running review task already exists; no duplicate was created.',
  '已创建重新点评任务,结果出来后学员端自动可见。': 'A new review task was created. The result will appear to learners automatically.',
  '点评版本({{count}})': 'Review versions ({{count}})', '还没有点评。': 'No reviews yet.',
  '第 {{version}} 版 · ': 'Version {{version}} · ', '已隐藏(学员不可见)': 'Hidden (not visible to learners)',
  '老师评语:{{comment}}': 'Teacher comment: {{comment}}', '恢复显示': 'Show again', '隐藏此版': 'Hide this version',
  '已恢复该版点评,学员端重新可见。': 'This review is visible to learners again.',
  '已隐藏该版点评,学员端不再显示;原文保留,可随时恢复。': 'This review is hidden from learners; the original text is retained and can be restored at any time.',
  'AI 任务({{count}})': 'AI tasks ({{count}})', 'AI 任务': 'AI tasks', '时间': 'Time', '状态': 'Status', '版本': 'Version', '失败原因': 'Failure reason',
  '关联记录': 'Linked records', '已于 {{date}} 撤销': 'revoked {{date}}', '生效中': 'active',
  '批量关联 {{count}} 条记录': 'Link {{count}} records',
  '选择一条作为主卡（保留显示），其余 {{count}} 条折叠进主卡；原记录与文件均保留，可在「重复记录检查」里撤销。此操作逐条写入审计日志。': 'Choose one primary record to keep visible. Fold the other {{count}} into it; original records and files remain available, and the link can be revoked from “Duplicate record check”. Each link is written to the audit log.',
  '选择主卡': 'Choose primary record', '备注（可选）': 'Note (optional)', '如：同一练习重复上传': 'Example: the same practice was uploaded twice',
  '确认关联（{{count}} 条）': 'Confirm link ({{count}})',
  '上传记录列表': 'Upload records list',
  '全部媒体文件的上传留档（只读）。文件保留策略到期后状态变为「已到期清理」，记录本身保留。': 'Read-only upload records for all media files. After the retention period, a file becomes “Expired”; the record itself is retained.',
  '正在读取上传记录…': 'Loading upload records…', '还没有上传记录。': 'No upload records yet.',
  '账号': 'Account', '文件': 'File', '大小': 'Size', '关联视频': 'Linked video', '未关联': 'Not linked',
  '已建立关联:{{title}} 保留一份主卡,原记录与文件均保留。': 'Linked records: {{title}} remains as the primary; original records and files are retained.',
  '已撤销关联,两份记录恢复独立显示。': 'Link revoked; both records are shown independently again.',
  '已建立 {{count}} 条关联：所选记录折叠进主卡，原记录与文件均保留': 'Created {{count}} links: selected records are folded into the primary; original records and files are retained',
  '，{{count}} 条已有关联未重复创建': ', {{count}} already had links and were not created again',
  '，跳过 {{count}} 条（{{reason}}）': ', skipped {{count}} ({{reason}})', '。': '.',
  '未上传': 'Not uploaded', '上传中': 'Uploading', '可播放': 'Playable', '上传失败': 'Upload failed',
  '已到期清理': 'Expired', '文件丢失': 'Missing file', '未知': 'Unknown',
  '无任务': 'No task', '排队中': 'Queued', '点评中': 'Reviewing', '已完成': 'Completed', '失败': 'Failed', '结果未知': 'Unknown result', '已取消': 'Cancelled',
  '未点评': 'Not reviewed', '已点评': 'Reviewed',
}

export const adminVideosChinese = Object.fromEntries(Object.keys(adminVideosEnglish).map((key) => [key, key]))

export type AdminVideosMessage = string | { key: string; values?: Record<string, string | number> } | AdminVideosMessage[]

export function adminVideosMessage(key: string, values?: Record<string, string | number>): AdminVideosMessage {
  return { key, values }
}

export function adminVideosText(key: string, values?: Record<string, string | number>): string {
  return String(i18n.t(key, { ...values, ns: 'adminVideos', keySeparator: false, nsSeparator: false, defaultValue: key }))
}

export function useAdminVideosText() {
  useTranslation('adminVideos')
  return adminVideosText
}

export function renderAdminVideosMessage(value: AdminVideosMessage): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(renderAdminVideosMessage).join('')
  return adminVideosText(value.key, value.values)
}
