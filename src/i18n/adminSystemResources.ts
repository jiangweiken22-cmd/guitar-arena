import { useTranslation } from 'react-i18next'
import i18n from '../i18n'

// Fixed system/audit interface copy only. API values, names and provider errors stay verbatim.
export const adminSystemEnglish: Record<string, string> = {
  '切换每日知识主题启用': 'Toggle daily knowledge topic availability',
  '重试每日知识卡生成': 'Retry daily knowledge card generation',
  '操作审计': 'Audit', '系统状态': 'System status', '审计和系统': 'Audit and system',
  '审计': 'Audit', '审计日志': 'Audit log', '按操作者筛选': 'Filter by actor', '按操作类型筛选': 'Filter by action type', '按结果筛选': 'Filter by result', '按动作筛选审计日志': 'Filter audit log by action', '端口': 'Port',
  '记录关键操作行为，保障平台安全与合规。': 'Record key actions for platform security and compliance.',
  '保障平台稳定运行，数据安全可控。': 'Keep the platform stable and data under control.',
  '最后检测时间:': 'Last checked: ', '立即检测': 'Check now', '系统状态已重新检测。': 'System status checked again.',
  '服务状态概览': 'Service status overview', 'API 服务': 'API service', '运行正常': 'Running normally', '检测中': 'Checking',
  '接口服务状态': 'API service status', '数据库': 'Database', '读写正常': 'Read/write healthy', '数据读写状态': 'Data read/write status',
  '存储服务': 'Storage service', '已配置': 'Configured', '对象存储状态(健康接口不探测容量)': 'Object storage status (the health endpoint does not probe capacity)',
  '备份服务': 'Backup service', '{{count}} 份备份': '{{count}} backups', '还没有备份': 'No backups yet', '备份任务状态': 'Backup task status',
  'MiniMax 图片': 'MiniMax images', '未配置 Key': 'Key not configured', '健康接口未返回': 'Not returned by the health endpoint',
  '页面提示「系统维护中」': 'the page shows “System maintenance”',
  '未指定模型': 'Model not specified', '请更新 API 服务后重新检测': 'Update the API service, then check again',
  '磁盘使用情况': 'Disk usage', '磁盘用量读取失败，请点上方「立即检测」重试。': 'Could not read disk usage. Click “Check now” above to retry.',
  '正在读取磁盘用量…': 'Loading disk usage…', '任务服务概览': 'Task service overview',
  '任务计数读取失败，请点上方「立即检测」重试。': 'Could not read task counts. Click “Check now” above to retry.',
  '正在读取任务计数…': 'Loading task counts…', '正在读取健康状态…': 'Loading health status…', '系统健康': 'System health', '运行状态': 'Runtime status', '正常': 'Healthy',
  '已运行': 'Uptime', '数据库大小': 'Database size', '24h Kimi 调用': 'Kimi calls in 24h', '24h MiniMax 调用': 'MiniMax calls in 24h',
  '{{count}} 次': '{{count}} calls', '成功 {{count}} 次': 'Succeeded {{count}} times', '失败 {{count}} 次': 'Failed {{count}} times',
  '数据表行数': 'Table row counts', '运维操作': 'Operational controls', 'AI 消费': 'AI processing', '已暂停': 'Paused', '运行中': 'Running',
  '暂停后，视频点评与素材生成任务保持排队、不再消耗 Kimi 用量；识谱等同步请求会提示已暂停。恢复后任务自动继续。': 'When paused, video reviews and asset generation stay queued without using Kimi quota. Synchronous requests such as score recognition show a paused message. Queued work resumes after it is restored.',
  'AI 消费已暂停：任务保持排队，不再消耗用量。': 'AI processing paused: tasks remain queued and use no quota.',
  'AI 消费已恢复，排队任务将继续执行。': 'AI processing resumed. Queued tasks will continue.',
  'AI 消费未能暂停，请刷新后重试。': 'AI processing could not be paused. Refresh and try again.',
  '恢复 AI 消费': 'Resume AI processing', '暂停 AI 消费': 'Pause AI processing', '危险操作区': 'Dangerous actions',
  '以下操作会立即影响学员与老师的使用，执行前都有二次确认；全部写入审计日志。': 'The following actions immediately affect learners and teachers. Each requires confirmation and is recorded in the audit log.',
  '维护模式': 'Maintenance mode', '维护中': 'Under maintenance', '正常服务': 'Serving normally',
  '开启后，学员与老师的业务请求一律收到「系统维护中」；登录与健康检查不受影响，管理员不受限（以便恢复）。': 'When enabled, learner and teacher requests receive “System maintenance”. Sign-in and health checks remain available, and administrators are not restricted so they can restore service.',
  '维护模式已关闭，学员与老师可以正常使用。': 'Maintenance mode is off. Learners and teachers can use the platform normally.',
  '维护模式已开启：学员与老师暂时无法使用，管理员可正常管理。': 'Maintenance mode is on. Learners and teachers are temporarily blocked; administrators can continue managing the platform.',
  '关闭维护模式': 'Disable maintenance mode', '开启维护模式': 'Enable maintenance mode',
  '过期媒体清理': 'Expired media cleanup',
  '练习视频超过保留期会被定时自动清理；这里可以先预览「将删除多少、释放多少空间」，确认无误后再手动执行一轮。评语文案永不删除。': 'Practice videos past the retention period are cleaned up automatically. Preview the number of files and space first, then run one cleanup manually. Comment text is never deleted.',
  '预览：将清理 {{rows}} 条过期记录、{{orphans}} 个孤儿文件，约释放 {{bytes}}。': 'Preview: {{rows}} expired records and {{orphans}} orphan files will be cleaned up, freeing about {{bytes}}.',
  '预览完成：可清理 {{count}} 项，约 {{bytes}}。': 'Preview complete: {{count}} items can be cleaned up, about {{bytes}}.',
  '预览完成：当前没有需要清理的过期媒体。': 'Preview complete: no expired media needs cleanup.', '预览清理': 'Preview cleanup', '执行清理…': 'Run cleanup…',
  '清理完成：删除 {{rows}} 条过期记录、{{orphans}} 个孤儿文件，释放 {{bytes}}{{errors}}。': 'Cleanup complete: deleted {{rows}} expired records and {{orphans}} orphan files, freeing {{bytes}}{{errors}}.',
  '；{{count}} 项删除失败，将在下轮重试': '; {{count}} deletions failed and will be retried next round',
  '环境信息（只读）': 'Environment information (read-only)', 'API 地址': 'API address', '数据目录': 'Data directory', '媒体目录': 'Media directory', '备份目录': 'Backup directory',
  'HTTPS': 'HTTPS', '无': 'None', '已开启': 'Enabled', '未开启': 'Disabled', '地址来源': 'Address source', '环境变量': 'Environment variable', '默认': 'Default', 'Key 来源': 'Key source', 'Kimi 上游': 'Kimi upstream',
  '后台配置': 'Admin configuration', '默认值': 'Default value', '未配置': 'Not configured', '本机密钥文件': 'Local key file', '不可用': 'Unavailable', '来源：': 'Source: ',
  'MiniMax 上游': 'MiniMax upstream', '当前健康接口未返回 MiniMax 配置，请更新 API 服务后重新检测。': 'The health endpoint did not return MiniMax configuration. Update the API service, then check again.',
  'MiniMax 数拍语音': 'MiniMax counting voice', '可生成': 'Ready to generate', '未就绪（{{reason}}）': 'Not ready ({{reason}})', '原因未知': 'Unknown reason', '当前健康接口未返回语音生成状态。': 'The health endpoint did not return voice generation status.',
  '配置主密钥': 'Config master key', '供应商调用审计（兼容表 kimi_calls）': 'Provider call audit (kimi_calls compatibility table)', '筛选调用供应商': 'Filter calls by provider', '筛选调用状态': 'Filter calls by status',
  '全部状态': 'All statuses', '时间': 'Time', '用户': 'User', '模型': 'Model', 'Token': 'Tokens', '状态': 'Status', '错误': 'Error', '没有调用记录。': 'No call records.',
  '备份列表': 'Backup list', '管理系统数据备份，支持手动备份与恢复；恢复前服务端会自动创建安全快照。': 'Manage system data backups, with manual backup and restore. The server creates a safety snapshot before restoring.',
  '新建备份': 'Create backup', '已创建备份 {{name}}（{{bytes}}）。': 'Created backup {{name}} ({{bytes}}).', '备份名称': 'Backup name', '类型': 'Type', '创建时间': 'Created', '大小': 'Size', '操作人': 'Actor', '操作': 'Actions',
  '手动备份': 'Manual backup', '恢复前安全快照': 'Pre-restore safety snapshot', '恢复点': 'Restore point', '文件缺失': 'File missing', '下载': 'Download', '恢复': 'Restore',
  '备份文件已不存在，无法恢复': 'The backup file no longer exists and cannot be restored', '备份已开始下载，请在浏览器下载列表中查看。': 'Backup download started. Check your browser downloads.', '还没有备份记录。': 'No backup records yet.',
  '操作审计日志': 'Audit log', '起始日期': 'Start date', '截止日期': 'End date', '操作者': 'Actor', '全部操作者': 'All actors', '操作类型': 'Action type', '全部类型': 'All types', '结果': 'Result', '全部结果': 'All results',
  '关键字': 'Keyword', '关键字 {{q}}': 'Keyword {{q}}', '动作关键字，如 admin.cleanup': 'Action keyword, e.g. admin.cleanup', '筛选': 'Filter', '清除筛选': 'Clear filters', '刷新日志': 'Refresh log', '审计日志已刷新。': 'Audit log refreshed.',
  '{{provider}} 调用记录': '{{provider}} call records',
  '目标账号': 'Target account', '详情': 'Details', '查看详情': 'View details', '上一页': 'Previous page', '下一页': 'Next page', '第 {{page}} 页 · 共 {{total}} 条': 'Page {{page}} · {{total}} records', '（筛选：{{desc}}）': ' (Filters: {{desc}})',
  '没有符合筛选条件的审计记录。': 'No audit records match these filters.', '还没有审计记录。停用/删除账号、重置密码、归档周期、备份恢复等危险操作都会记录在这里。': 'No audit records yet. Dangerous actions such as disabling or deleting accounts, resetting passwords, archiving cycles, and backup restore appear here.',
  '操作详情': 'Action details', '动作': 'Action', '详细参数': 'Parameters', '成功': 'Succeeded', '失败': 'Failed',
  '已从 {{date}} 的备份恢复（{{tables}} 张表）。恢复前已自动创建安全快照。': 'Restored from the backup created {{date}} ({{tables}} tables). A safety snapshot was created automatically first.',
  '暂停后，视频点评与素材生成任务会保持排队，不再消耗 AI 用量。': 'When paused, video reviews and asset generation stay queued without using AI quota.', '同步识谱等请求会提示已暂停；恢复后排队任务才会继续。此操作会写入审计日志。': 'Synchronous requests such as score recognition show a paused message. Queued tasks resume after restoration. This action is recorded in the audit log.', '确认暂停': 'Confirm pause',
  '开启后，所有学员和老师将立即无法使用练习、奖励、技能等功能': 'When enabled, all learners and teachers immediately lose access to practice, rewards, skills and other features', '系统维护中': 'System maintenance', '登录不受影响，管理员不受限。': 'Sign-in is unaffected and administrators are not restricted.', '适用于部署升级、数据整理等需要暂时停服的场景。关闭后即刻恢复。': 'Use this for deployments, data maintenance or other planned downtime. Service resumes immediately when disabled.', '确认开启': 'Confirm enable',
  '恢复到 {{date}} 的备份': 'Restore the backup created {{date}}', '这是危险操作：': 'Dangerous action: ', '当前数据库的全部内容将被这份备份覆盖。': 'All current database contents will be replaced by this backup.', '恢复前服务端会自动创建一份「恢复前安全快照」，出问题可以回到恢复前的状态。恢复会写入审计日志。': 'The server creates a “pre-restore safety snapshot” first, so you can return to the previous state if needed. The restore is recorded in the audit log.', '请输入 RESTORE 确认': 'Type RESTORE to confirm', '输入 RESTORE 确认恢复': 'Type RESTORE to confirm restore', '确认恢复': 'Confirm restore',
  '执行过期媒体清理': 'Run expired media cleanup', '根据预览，本轮将删除 {{rows}} 条过期记录对应的视频文件和 {{orphans}} 个孤儿文件，约释放 {{bytes}}。': 'Based on the preview, this run will delete video files for {{rows}} expired records and {{orphans}} orphan files, freeing about {{bytes}}.', '评语文案（AI 评语与老师评语）永久保留，不受清理影响；删除的文件无法恢复。清理会写入审计日志。': 'Comment text (AI and teacher comments) is retained permanently and is not affected. Deleted files cannot be recovered. The cleanup is recorded in the audit log.', '请输入 CLEAN 确认': 'Type CLEAN to confirm', '输入 CLEAN 确认清理': 'Type CLEAN to confirm cleanup', '确认清理': 'Confirm cleanup',
  '磁盘已使用 {{percent}}%': 'Disk used {{percent}}%', '已使用': 'Used', '可用': 'Free', '总容量': 'Total capacity', '当前平台测不到磁盘总量，仅展示目录实测占用：': 'This platform cannot measure total disk capacity; showing measured directory usage only:',
  'AI 任务队列': 'AI task queue', '24h 失败 {{count}}': 'Failures in 24h: {{count}}', '无失败任务': 'No failed tasks', '排队 {{queued}} · 运行中 {{running}}': 'Queued {{queued}} · Running {{running}}', '排队 {{queued}} · 生成中 {{running}}': 'Queued {{queued}} · Generating {{running}}', '素材任务': 'Asset tasks', '生成中 {{running}}': 'Generating {{running}}', '视频点评': 'Video reviews', '待点评 {{count}}': 'Awaiting review {{count}}', '等待老师点评的视频': 'Videos waiting for teacher review', '已清空': 'Clear', '备份状态': 'Backup status', '48h 内有备份': 'Backup within 48h', '超过 48h': 'Older than 48h', '共 {{count}} 份': '{{count}} total', '最近 {{date}}': 'Latest {{date}}', '建议立即创建': 'Create one now',
  '账号权限': 'Account permissions', '师生关系': 'Teacher–learner relationship', '内容素材': 'Content and assets', '奖励兑换': 'Rewards and redemption', '系统配置': 'System configuration', '系统运维': 'System operations', '其他': 'Other',
  '重置练习数据': 'Reset practice data', '删除账号(软删除)': 'Delete account (soft delete)', '恢复账号': 'Restore account', '重试失败素材': 'Retry failed assets', '授予角色': 'Grant role', '撤回角色': 'Revoke role', '启用账号': 'Enable account', '停用账号': 'Disable account', '重置密码': 'Reset password', '撤销登录会话': 'Revoke sign-in sessions', '重试素材任务': 'Retry asset task', '取消素材任务': 'Cancel asset task', '分配师生关系': 'Assign teacher–learner relationship', '撤回师生关系': 'Revoke teacher–learner relationship', '调整生成额度': 'Adjust generation limits', '兑换状态变更': 'Change redemption status', '兑换退款': 'Refund redemption', '补偿积分': 'Compensate points', '创建数据库备份': 'Create database backup', '从备份恢复': 'Restore from backup', '恢复维护模式': 'Restore maintenance mode', '清理过期媒体': 'Clean expired media', '下载数据库备份': 'Download database backup', '发布系统配置': 'Publish system configuration', '回滚系统配置': 'Roll back system configuration', '测试供应商连接': 'Test provider connection', '归档练习周期': 'Archive practice cycle', '恢复练习周期': 'Restore practice cycle', '设置 Kimi Key': 'Set Kimi key', '删除 Kimi Key 配置': 'Delete Kimi key configuration', '切换默认角色启用': 'Toggle default character', '重试角色生成任务': 'Retry character generation', '切换漫画主题启用': 'Toggle comic topic', '重试漫画生成': 'Retry comic generation', '更新卡牌目录': 'Update card catalog', '更新宝箱奖池': 'Update chest prize pool', '漫画脚本生成失败': 'Comic script generation failed', '漫画素材生成失败': 'Comic asset generation failed', '老师越权访问被拒绝': 'Teacher authorization denied',
  '操作失败，请稍后再试。': 'The operation failed. Please try again later.',
}

export const adminSystemChinese = Object.fromEntries(Object.keys(adminSystemEnglish).map((key) => [key, key]))

export function adminSystemText(key: string, values?: Record<string, string | number>): string {
  return String(i18n.t(key, { ...values, ns: 'adminSystem', keySeparator: false, nsSeparator: false, defaultValue: key }))
}

export function useAdminSystemText() {
  useTranslation('adminSystem')
  return adminSystemText
}
