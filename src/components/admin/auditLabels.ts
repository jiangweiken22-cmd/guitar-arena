/**
 * 审计动作的中文展示(P10 管理后台)。
 * 覆盖旧本机动作(reset-progress 等)与服务端 admin.* 动作(契约见 server/routes-admin*.mjs),
 * 以及会在审计表出现的失败类动作(comic.*-failed / teacher.authz-denied)。
 * 标签表导出供审计筛选行「操作类型」下拉复用。
 */
export const AUDIT_ACTION_LABELS: Record<string, string> = {
  /* 旧本机审计动作 */
  'reset-progress': '重置练习数据',
  'delete-account': '删除账号(软删除)',
  'restore-account': '恢复账号',
  'retry-assets': '重试失败素材',
  /* P10 服务端审计动作 */
  'admin.role-grant': '授予角色',
  'admin.role-revoke': '撤回角色',
  'admin.user-status:active': '启用账号',
  'admin.user-status:disabled': '停用账号',
  'admin.user-status:deleted': '删除账号(软删除)',
  'admin.reset-password': '重置密码',
  'admin.user-restore': '恢复账号',
  'admin.sessions-revoke': '撤销登录会话',
  'admin.asset-retry': '重试素材任务',
  'admin.asset-cancel': '取消素材任务',
  'admin.teacher-student-assign': '分配师生关系',
  'admin.teacher-student-revoke': '撤回师生关系',
  'admin.generation-limits': '调整生成额度',
  'admin.redemption-transition': '兑换状态变更',
  'admin.redemption-refund': '兑换退款',
  'admin.rewards-compensate': '补偿积分',
  'admin.system-backup': '创建数据库备份',
  'admin.system-restore': '从备份恢复',
  'admin.ai-pause': '暂停 AI 消费',
  'admin.ai-resume': '恢复 AI 消费',
  'admin.maintenance-on': '开启维护模式',
  'admin.maintenance-off': '关闭维护模式',
  'admin.cleanup': '清理过期媒体',
  'admin.backup-download': '下载数据库备份',
  'admin.config-publish': '发布系统配置',
  'admin.config-rollback': '回滚系统配置',
  'admin.config-test-provider': '测试供应商连接',
  'admin.archive-cycle': '归档练习周期',
  'admin.restore-cycle': '恢复练习周期',
  'admin.kimi-config-set': '设置 Kimi Key',
  'admin.kimi-config-delete': '删除 Kimi Key 配置',
  /* P11 新栏目审计动作(契约见 server/routes-admin-p11.mjs) */
  'admin.character-default-toggle': '切换默认角色启用',
  'admin.character-task-retry': '重试角色生成任务',
  'admin.daily-knowledge-topic-toggle': '切换每日知识主题启用',
  'admin.daily-knowledge-card-retry': '重试每日知识卡生成',
  'admin.comic-topic-toggle': '切换漫画主题启用',
  'admin.comic-retry': '重试漫画生成',
  'admin.collection-catalog-update': '更新卡牌目录',
  'admin.chest-pool-update': '更新宝箱奖池',
  /* 失败类动作(结果筛选「失败」的命中项) */
  'comic.script-failed': '漫画脚本生成失败',
  'comic.assets-failed': '漫画素材生成失败',
  'teacher.authz-denied': '老师越权访问被拒绝',
}

export function auditActionLabel(action: string): string {
  return AUDIT_ACTION_LABELS[action] ?? action
}

/** 动作分类:决定审计表动作列彩色 chip 的色系(admin.css admin-chip-*)。 */
export type AuditActionCategory = 'account' | 'relation' | 'content' | 'reward' | 'config' | 'system' | 'other'

export const AUDIT_CATEGORY_LABELS: Record<AuditActionCategory, string> = {
  account: '账号权限',
  relation: '师生关系',
  content: '内容素材',
  reward: '奖励兑换',
  config: '系统配置',
  system: '系统运维',
  other: '其他',
}

export function auditActionCategory(action: string): AuditActionCategory {
  if (/^(admin\.)?(user-|role-|registration-|reset-progress|reset-password|delete-account|restore-account|sessions-revoke)/.test(action)) return 'account'
  if (action.startsWith('admin.teacher-student') || action.startsWith('teacher.')) return 'relation'
  if (/^(admin\.)?(content-|review-|video-|voice-pack|asset-|character-|daily-knowledge-|comic|retry-assets)/.test(action)) return 'content'
  if (/^(admin\.)?(redemption-|rewards-|chest|collection|shop\.)/.test(action)) return 'reward'
  if (/^admin\.(config|kimi-config|generation-limits)/.test(action)) return 'config'
  if (/^(admin\.)?(system-|backup-|ai-|maintenance|cleanup|archive-cycle|restore-cycle)/.test(action)) return 'system'
  return 'other'
}

/**
 * 审计结果口径(与 server/routes-admin.mjs auditResultOf 一致):
 * 审计只在操作完成后落库,失败以 -failed 后缀动作或 teacher.authz-denied 记录。
 * 仅作旧服务端未返回 result 字段时的前端兜底。
 */
export function auditActionResult(action: string): 'succeeded' | 'failed' {
  return action.endsWith('-failed') || action === 'teacher.authz-denied' ? 'failed' : 'succeeded'
}
