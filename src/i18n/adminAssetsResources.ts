import { useTranslation } from 'react-i18next'
import i18n from '../i18n'

// Fixed interface copy only; task kind, model, usernames and provider errors stay verbatim.
export const adminAssetsEnglish: Record<string, string> = {
  '操作失败，请稍后再试。': 'The operation failed. Please try again later.',
  '素材任务': 'Asset tasks', '管理和查看 AI 生成的图片、音频、视频等素材任务。': 'Manage and review AI-generated image, audio and video tasks.',
  '按状态统计当前任务列表': 'Counts for the current task list', '排队中': 'Queued', '待处理': 'Pending', '生成中': 'Generating', '成功': 'Succeeded', '失败': 'Failed', '已取消': 'Cancelled', '个任务(当前列表)': 'tasks (current list)',
  '按用户筛选': 'Filter by user', '按状态筛选': 'Filter by status', '按类型筛选': 'Filter by type', '全部用户': 'All users', '全部状态': 'All statuses', '全部类型': 'All types',
  '刷新素材任务': 'Refresh asset tasks', '刷新中…': 'Refreshing…', '刷新': 'Refresh', '素材任务列表': 'Asset task list',
  '用户': 'User', '类型': 'Type', '模型': 'Model', 'Token（提示/补全/合计）': 'Tokens (prompt/completion/total)', '耗时': 'Duration', '状态': 'Status', '失败原因': 'Failure reason', '操作': 'Actions',
  '详情': 'Details', '重试': 'Retry', '取消': 'Cancel', '重试 {{count}} 次': 'Retries: {{count}}',
  '已把任务重新排队（{{kind}}）。': 'Queued the task again ({{kind}}).', '已取消任务（{{kind}}）。': 'Cancelled the task ({{kind}}).', '还没有素材任务': 'No asset tasks yet', '素材任务空状态': 'Asset tasks empty state',
  '当前筛选条件下没有任务，换个条件看看。': 'No tasks match the current filters. Try different filters.', '角色、海报或每日知识卡开始生成后，任务状态会出现在这里。': 'Tasks appear here when characters, posters or daily knowledge cards start generating.',
  '正在读取素材任务…': 'Loading asset tasks…', '重试会把失败任务重新排队；取消只影响排队中/生成中的任务。最近更新：': 'Retry queues failed tasks again; cancel only affects queued or running tasks. Last updated: ',
  '正在读取生成额度…': 'Loading generation limits…', '生成限额': 'Generation limits', '每日任务上限': 'Daily task limit', '月度 Token 预算': 'Monthly token budget', '单任务 Token 上限': 'Per-task token limit', '并发生成数': 'Concurrent generations', '最大重试次数': 'Maximum retries',
  '保存额度': 'Save limits', '编辑额度': 'Edit limits', '生成额度已保存。': 'Generation limits saved.', '任务详情': 'Task details', '收起': 'Collapse', '任务 ID': 'Task ID', '创建时间': 'Created', '最近更新': 'Last updated', '重试次数': 'Retries',
  'Token': 'Tokens', '提示 {{prompt}} · 补全 {{completion}} · 合计 {{total}}': 'Prompt {{prompt}} · Completion {{completion}} · Total {{total}}', '{{code}}：{{message}}': '{{code}}: {{message}}', '重新生成': 'Regenerate', '取消任务': 'Cancel task', '已把任务重新排队。': 'Queued the task again.', '已取消任务。': 'Task cancelled.',
}

export const adminAssetsChinese = Object.fromEntries(Object.keys(adminAssetsEnglish).map((key) => [key, key]))

export function adminAssetsText(key: string, values?: Record<string, string | number>): string {
  return String(i18n.t(key, { ...values, ns: 'adminAssets', keySeparator: false, nsSeparator: false, defaultValue: key }))
}

export function useAdminAssetsText() {
  useTranslation('adminAssets')
  return adminAssetsText
}
