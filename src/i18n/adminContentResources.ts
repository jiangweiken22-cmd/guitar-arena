import { useTranslation } from 'react-i18next'
import i18n from '../i18n'

// Fixed interface copy only. Content titles, payloads and unknown API messages stay verbatim.
export const adminContentEnglish: Record<string, string> = {
  '道具': 'Shop item', '礼品': 'Gift', '海报主题': 'Poster theme', '技能说明': 'Skill description',
  '示例曲谱': 'Example score', '角色数拍音色包': 'Character counting voice pack',
  '草稿': 'Draft', '已发布': 'Published', '已停用': 'Disabled', '已归档': 'Archived',
  '种类': 'Kind', '角色皮肤': 'Character skin', '边框': 'Border', '徽章': 'Badge',
  '海报边框': 'Poster frame', '探险装备': 'Expedition gear', '价格(积分)': 'Price (points)',
  '兑换积分': 'Redemption points',
  '风格描述(交给 Kimi 的色彩/氛围关键词)': 'Style description (color and mood keywords for Kimi)',
  '教学内容(给学员的练习建议)': 'Teaching content (practice advice for learners)',
  '技能的前置、验证方式与等级结构属于可靠性限制,只能在课程代码中调整,这里不能修改。': 'Skill prerequisites, verification methods and tier structure are reliability rules. They can only be changed in curriculum code, not here.',
  '备注': 'Notes',
  'key 填一份已存在曲谱的 id;发布后所有学员都能在示例中看到并打开源图。': 'Use an existing score ID as the key. Once published, all learners can view this example and open its source image.',
  '角色 ID': 'Character ID', '如 pangda': 'e.g. pangda',
  '官方音色 ID（可选）': 'Official voice ID (optional)', '如 official-warm': 'e.g. official-warm',
  '一': 'one', '二': 'two', '三': 'three', '四': 'four',
  '“{{beat}}”音频 URL': '“{{beat}}” audio URL',
  '“{{beat}}”音频时长（毫秒）': '“{{beat}}” audio duration (ms)',
  '只接受站内 voice-packs 素材；发布后学员端才会看到。下载失败或速度不适配时自动回退标准点音。': 'Only on-site voice-packs assets are accepted. Learners see the pack after publication. Standard click sounds are used if downloading fails or the tempo is unsuitable.',
  '发布': 'Publish', '归档': 'Archive', '停用': 'Disable', '重新发布': 'Republish', '取消归档': 'Unarchive',
  '内容管理': 'Content management',
  '管理平台内容，发布优质音乐学习内容。': 'Manage and publish music learning content.',
  '搜索内容': 'Search content', '搜索名称 / key': 'Search title / key',
  '内容类型': 'Content type', '全部类型': 'All types', '内容状态': 'Content status', '全部状态': 'All statuses',
  '查询': 'Search', '新建内容': 'New content', '正在读取内容…': 'Loading content…',
  '没有符合条件的内容。': 'No content matches these filters.', '内容列表': 'Content list',
  '全选当前页': 'Select all on this page', '名称': 'Title', '类型': 'Type', '状态': 'Status',
  '版本': 'Version', '更新时间': 'Updated', '操作': 'Actions', '选择内容 {{title}}': 'Select content {{title}}',
  '编辑': 'Edit', '删除': 'Delete', '批量操作': 'Bulk actions', '已选 {{count}} 项': '{{count}} selected',
  '批量停用': 'Disable selected', '批量归档': 'Archive selected', '清除选择': 'Clear selection',
  '批量停用 {{count}} 条内容': 'Disable {{count}} content items',
  '批量归档 {{count}} 条内容': 'Archive {{count}} content items',
  '停用后学员端不再可见，之后可逐条重新发布。状态机不允许迁移的条目（如草稿停用）会被跳过并在结果里说明。': 'Disabled content is hidden from learners and can be republished individually. Items that cannot make this transition, such as disabling a draft, are skipped and reported in the result.',
  '归档后学员端不再可见，只能取消回停用。已归档或状态机不允许迁移的条目会被跳过并在结果里说明。': 'Archived content is hidden from learners. Unarchiving returns it to disabled. Already archived items and disallowed transitions are skipped and reported in the result.',
  '确认批量停用': 'Confirm disable selected', '确认批量归档': 'Confirm archive selected',
  '已停用 {{count}} 条内容': 'Disabled {{count}} content items', '已归档 {{count}} 条内容': 'Archived {{count}} content items',
  '，{{count}} 条原本就处于目标状态': ', {{count}} were already in the target state',
  '，跳过 {{count}} 条（{{title}}{{separator}}{{reason}}{{more}}）': ', skipped {{count}} ({{title}}{{separator}}{{reason}}{{more}})',
  ' 等': ' and others', '：': ': ', '。': '.', '、': ', ',
  '上一页': 'Previous page', '第 {{page}} / {{pages}} 页 · 共 {{total}} 条': 'Page {{page}} / {{pages}} · {{total}} items', '下一页': 'Next page',
  '已创建「{{title}}」(草稿),发布后学员可见。': 'Created “{{title}}” as a draft. Learners can see it after publication.',
  '「{{title}}」已保存为新版,历史交易与练习记录不受影响。': 'Saved a new version of “{{title}}”. Historical transactions and practice records are unchanged.',
  '删除「{{title}}」': 'Delete “{{title}}”',
  '这条内容已有历史引用:{{references}}。只能归档,不能删除——归档后学员端不再可见,历史记录完整保留。': 'This content has historical references: {{references}}. It can only be archived. Archiving hides it from learners and preserves all historical records.',
  '{{kind}} {{count}} 条': '{{kind}}: {{count}}',
  '学员背包': 'Learner inventory', '购买流水': 'Purchase transactions', '宝箱奖励': 'Chest rewards',
  '兑换记录': 'Redemption records', '历史海报': 'Historical posters', '老师评级': 'Teacher ratings',
  '技能凭证': 'Skill evidence', '练习记录': 'Practice records',
  '这条内容没有任何历史引用,可以安全删除。删除后不可恢复。': 'This content has no historical references and can be deleted. Deletion cannot be undone.',
  '改为归档': 'Archive instead', '确认删除': 'Confirm delete',
  '「{{title}}」已归档,历史引用保留。': 'Archived “{{title}}”. Historical references are retained.',
  '「{{title}}」已删除。': 'Deleted “{{title}}”.',
  '「{{title}}」{{status}}。': '“{{title}}”: {{status}}.',
  '编辑:{{title}}': 'Edit: {{title}}', '新内容类型': 'New content type',
  'key(类型内唯一,2-64 位字母数字)': 'Key (unique within type, 2–64 letters or digits)',
  '内容名称': 'Content title', '保存': 'Save', '创建(草稿)': 'Create draft',
  '类型只能是 {{types}}': 'Content type must be one of: {{types}}',
  '状态只能是 {{statuses}}': 'Status must be one of: {{statuses}}',
  '道具种类只能是 {{kinds}}': 'Shop item kind must be one of: {{kinds}}',
  '道具不允许修改字段 {{field}}': 'The shop item field {{field}} cannot be changed',
  '礼品不允许修改字段 {{field}}': 'The gift field {{field}} cannot be changed',
  '海报主题不允许修改字段 {{field}}': 'The poster theme field {{field}} cannot be changed',
  '技能说明不允许修改字段 {{field}}': 'The skill description field {{field}} cannot be changed',
  '示例曲谱不允许修改字段 {{field}}': 'The example score field {{field}} cannot be changed',
  '已有历史引用({{references}}),只能归档,不能删除': 'This content has historical references ({{references}}) and can only be archived, not deleted',
  '未知内容类型 {{type}}': 'Unknown content type {{type}}',
  '不能从「{{from}}」直接变为「{{to}}」': 'Cannot change directly from “{{from}}” to “{{to}}”',
  '“{{beat}}”音频 URL 必须是站内 voice-packs 素材': 'The “{{beat}}” audio URL must use an on-site voice-packs asset',
  '“{{beat}}”音频时长需为 40-600 毫秒': 'The “{{beat}}” audio duration must be 40–600 ms',
}

export const adminContentChinese = Object.fromEntries(Object.keys(adminContentEnglish).map((key) => [key, key]))

type MessageValues = Record<string, string | number | { key: string; values?: MessageValues }>
export type AdminContentMessage = string | { key: string; values?: MessageValues } | AdminContentMessage[]
export function adminContentMessage(key: string, values?: MessageValues): AdminContentMessage {
  return { key, values }
}

// Locale subscriptions rerender UI without changing effects or pending request identities.
export function adminContentText(key: string, values?: Record<string, string | number>): string {
  return String(i18n.t(key, { ...values, ns: 'adminContent', keySeparator: false, nsSeparator: false, defaultValue: key }))
}
export function useAdminContentText() {
  useTranslation('adminContent')
  return adminContentText
}
function renderValues(values: MessageValues = {}): Record<string, string | number> {
  return Object.fromEntries(Object.entries(values).map(([key, part]) => [key, typeof part === 'object' ? adminContentText(part.key, renderValues(part.values)) : part]))
}
export function renderAdminContentMessage(value: AdminContentMessage): string {
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map(renderAdminContentMessage).join('')
  return adminContentText(value.key, renderValues(value.values))
}

// Only source-verified validation messages are translated; unknown server details stay raw.
const serverErrors: Record<string, string> = {
  '操作失败，请稍后再试。': 'The operation failed. Please try again later.',
  'key 需为 2-64 位字母、数字、下划线或短横线': 'Use 2–64 letters, digits, underscores or hyphens for the key',
  '名称需为 1-60 字': 'The title must contain 1–60 characters',
  '同类型下这个 key 已存在': 'This key already exists within this content type',
  '内容不存在': 'Content does not exist',
  '已归档的内容不能再编辑,如需恢复请先取消归档': 'Archived content cannot be edited. Unarchive it first to restore editing.',
  'payload 必须是对象': 'The payload must be an object',
  '价格需为 1-100000 的整数积分': 'The price must be a whole number of points from 1 to 100000',
  '新道具必须给出价格(1-100000 的整数积分)': 'A new shop item needs a whole-number price from 1 to 100000 points',
  '兑换积分需为 1-100000 的整数': 'Redemption points must be a whole number from 1 to 100000',
  '主题风格描述需为 4-300 字': 'The theme style description must contain 4–300 characters',
  '技能的前置、验证方式与等级结构属于可靠性限制,不能通过后台修改': 'Skill prerequisites, verification methods and tier structure are reliability rules and cannot be changed through admin.',
  '技能说明需为不超过 500 字的文本': 'The skill description must be text no longer than 500 characters',
  '教学内容需为不超过 2000 字的文本': 'Teaching content must be text no longer than 2000 characters',
  '示例曲谱的 key 必须是一份已存在曲谱的 id': 'The example score key must be the ID of an existing score',
  '音色包必须填写合法的角色 ID': 'The voice pack needs a valid character ID',
  'voiceId 不合法': 'The voice ID is invalid',
  '音色包必须包含一/二/三/四四个音频': 'The voice pack must include all four counting audio samples',
  '批量操作只支持 disabled/archived': 'Bulk actions only support disabled or archived status',
  'ids 需为 1-100 个内容 id': 'Provide 1–100 content IDs',
}
Object.assign(adminContentEnglish, serverErrors)
Object.assign(adminContentChinese, Object.fromEntries(Object.keys(serverErrors).map((key) => [key, key])))

export function adminContentServerMessage(raw: string): string | { key: string; values?: MessageValues } {
  if (Object.prototype.hasOwnProperty.call(serverErrors, raw)) return { key: raw }
  const fixedLists: Record<string, { key: string; values: MessageValues }> = {
    '类型只能是 shop-item/gift-item/poster-theme/skill-content/example-score/metronome-voice-pack': { key: '类型只能是 {{types}}', values: { types: 'shop-item/gift-item/poster-theme/skill-content/example-score/metronome-voice-pack' } },
    '状态只能是 draft/published/disabled/archived': { key: '状态只能是 {{statuses}}', values: { statuses: 'draft/published/disabled/archived' } },
    '道具种类只能是 skin/border/badge/poster-frame/expedition-gear/emoji': { key: '道具种类只能是 {{kinds}}', values: { kinds: 'skin/border/badge/poster-frame/expedition-gear/emoji' } },
  }
  if (Object.prototype.hasOwnProperty.call(fixedLists, raw)) return fixedLists[raw]
  const field = /^(道具|礼品|海报主题|技能说明|示例曲谱)不允许修改字段 ([A-Za-z0-9_-]+)$/.exec(raw)
  if (field) return { key: `${field[1]}不允许修改字段 {{field}}`, values: { field: field[2] } }
  const unknownType = /^未知内容类型 ([A-Za-z0-9_-]+)$/.exec(raw)
  if (unknownType) return { key: '未知内容类型 {{type}}', values: { type: unknownType[1] } }
  const transition = /^不能从「(draft|published|disabled|archived)」直接变为「(draft|published|disabled|archived)」$/.exec(raw)
  if (transition) return { key: '不能从「{{from}}」直接变为「{{to}}」', values: { from: transition[1], to: transition[2] } }
  const references = /^已有历史引用\((.+)\),只能归档,不能删除$/.exec(raw)
  if (references) return { key: '已有历史引用({{references}}),只能归档,不能删除', values: { references: references[1] } }
  const voice = /^“([一二三四])”音频( URL 必须是站内 voice-packs 素材|时长需为 40-600 毫秒)$/.exec(raw)
  if (voice) return { key: voice[2].startsWith(' URL') ? '“{{beat}}”音频 URL 必须是站内 voice-packs 素材' : '“{{beat}}”音频时长需为 40-600 毫秒', values: { beat: { key: voice[1] } } }
  return raw
}
