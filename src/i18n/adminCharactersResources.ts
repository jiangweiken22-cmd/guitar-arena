import { useTranslation } from 'react-i18next'
import i18n from '../i18n'

// Fixed template UI only. Server names, personality, species and prompts stay verbatim.
export const adminCharactersEnglish: Record<string, string> = {
  '角色库': 'Character library',
  '管理默认角色模板与自定义角色生成任务。': 'Manage default character templates and custom character generation tasks.',
  '正在读取默认角色库…': 'Loading default character templates…',
  '服务端还没有默认角色模板。': 'The server has no default character templates yet.',
  '默认角色列表': 'Default character list',
  '名称': 'Name', '性格': 'Personality', '类型': 'Type', '素材版本': 'Asset version', '状态': 'Status', '操作': 'Actions',
  '默认主角': 'Default protagonist', '启用中': 'Enabled', '已停用': 'Disabled',
  '预览提示词': 'Preview prompt', '停用': 'Disable', '启用': 'Enable',
  '自定义角色生成任务': 'Custom character generation tasks',
  '「{{name}}」的 Kimi 提示词': 'Kimi prompt for “{{name}}”',
  '模板 {{id}} · 素材版本 {{version}}': 'Template {{id}} · Asset version {{version}}', '关闭': 'Close',
  '「{{name}}」本来就是启用状态,无需变更。': '“{{name}}” was already enabled; no change was needed.',
  '「{{name}}」本来就是停用状态,无需变更。': '“{{name}}” was already disabled; no change was needed.',
  '已启用默认角色「{{name}}」。新学员建角色时可选择该模板,已生成的角色不受影响。': 'Enabled the default character “{{name}}”. New learners can choose this template when creating a character; existing characters are unaffected.',
  '已停用默认角色「{{name}}」。停用后新学员建角色时不再出现该模板,已生成的角色不受影响。': 'Disabled the default character “{{name}}”. New learners will no longer see this template when creating a character; existing characters are unaffected.',
}

const namespace = 'adminCharacters'
i18n.addResourceBundle('zh', namespace, Object.fromEntries(Object.keys(adminCharactersEnglish).map((key) => [key, key])))
i18n.addResourceBundle('en', namespace, adminCharactersEnglish)

export function adminCharactersText(key: string, values?: Record<string, string | number>): string {
  return String(i18n.t(key, { ...values, ns: namespace, keySeparator: false, nsSeparator: false, defaultValue: key }))
}
export function useAdminCharactersText() { useTranslation(namespace); return adminCharactersText }
