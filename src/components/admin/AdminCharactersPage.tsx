/**
 * P11 管理后台 · 角色库页(计划 §15「默认角色库」+「自定义角色任务」子区)。
 * - 六默认角色表格:名称/性格/类型/素材版本/启用状态;操作列支持预览 Kimi 提示词(弹层)
 *   与启用/停用(POST toggle,幂等,同值服务端返回 unchanged);
 * - 自定义角色生成任务子区:状态/用户过滤、失败原因、失败任务重试(复用 AdminCharacterTasksSection)。
 * 诚实口径:素材版本来自服务端真实视图(模板种子恒 v1);失败如实展示,不伪装成功。
 */

import React, { useCallback, useEffect, useState } from 'react'
import { useAdminCharactersText } from '../../i18n/adminCharactersResources'

import {
  fetchAdminCharacterDefaults,
  toggleAdminCharacterDefault,
  type AdminCharacterDefaultTemplate,
} from '../../lib/api/admin'
import { AdminCharacterTasksSection } from './AdminCharacterTasks'
import { AdminDialog, AdminNotice, errorText } from './shared'

export function AdminCharactersPage() {
  const t = useAdminCharactersText()
  const [templates, setTemplates] = useState<AdminCharacterDefaultTemplate[] | null>(null)
  const [preview, setPreview] = useState<AdminCharacterDefaultTemplate | null>(null)
  const [notice, setNotice] = useState<{ key: string; values: { name: string } } | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setError('')
    try {
      setTemplates(await fetchAdminCharacterDefaults())
    } catch (cause) {
      setError(errorText(cause))
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const toggle = async (template: AdminCharacterDefaultTemplate) => {
    setBusy(true)
    setNotice(null)
    setError('')
    try {
      const next = !template.enabled
      const result = await toggleAdminCharacterDefault(template.templateId, next)
      setTemplates((prev) => prev?.map((item) => item.templateId === template.templateId ? result.template : item) ?? null)
      setNotice({
        key: result.unchanged
          ? (next ? '「{{name}}」本来就是启用状态,无需变更。' : '「{{name}}」本来就是停用状态,无需变更。')
          : (next ? '已启用默认角色「{{name}}」。新学员建角色时可选择该模板,已生成的角色不受影响。' : '已停用默认角色「{{name}}」。停用后新学员建角色时不再出现该模板,已生成的角色不受影响。'),
        values: { name: template.name },
      })
    } catch (cause) {
      setError(errorText(cause))
    } finally {
      setBusy(false)
    }
  }

  return <section className="admin-page" aria-labelledby="admin-characters-title">
    <header className="admin-page-head">
      <h2 className="admin-page-title" id="admin-characters-title">{t('角色库')}</h2>
      <p className="admin-page-sub">{t('管理默认角色模板与自定义角色生成任务。')}</p>
    </header>
    <div className="sd-panel admin-panel">
    <AdminNotice notice={notice ? t(notice.key, notice.values) : ''} error={error} />

    {templates === null ? (
      error ? null : <p className="onboarding-hint" role="status">{t('正在读取默认角色库…')}</p>
    ) : templates.length === 0 ? (
      <p className="onboarding-hint">{t('服务端还没有默认角色模板。')}</p>
    ) : <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('默认角色列表')}><table className="admin-table" aria-label={t('默认角色列表')}>
      <thead><tr>
        {['名称', '性格', '类型', '素材版本', '状态', '操作'].map((label) => <th key={label}>{t(label)}</th>)}
      </tr></thead>
      <tbody>{templates.map((template) => <tr key={template.templateId}>
        <td data-label={t('名称')}>{template.name}{template.isProtagonistDefault && <><br /><small>{t('默认主角')}</small></>}</td>
        <td data-label={t('性格')}>{template.personality}</td>
        <td data-label={t('类型')}>{template.speciesOrType}</td>
        <td data-label={t('素材版本')}>{template.assetVersion}</td>
        <td data-label={t('状态')}><span className={`admin-badge ${template.enabled ? 'admin-badge-ok' : 'admin-badge-muted'}`}>{t(template.enabled ? '启用中' : '已停用')}</span></td>
        <td className="admin-actions" data-label={t('操作')}>
          <button type="button" className="quiet" onClick={() => setPreview(template)}>{t('预览提示词')}</button>
          <button type="button" className={template.enabled ? 'quiet danger' : 'quiet'} disabled={busy}
            onClick={() => void toggle(template)}>{t(template.enabled ? '停用' : '启用')}</button>
        </td>
      </tr>)}</tbody>
    </table></div>}

    <section className="admin-sub" aria-labelledby="admin-character-tasks-title">
      <h3 id="admin-character-tasks-title">{t('自定义角色生成任务')}</h3>
      <AdminCharacterTasksSection />
    </section>

    {preview && <AdminDialog title={t('「{{name}}」的 Kimi 提示词', { name: preview.name })} onClose={() => setPreview(null)}>
      <p><small>{t('模板 {{id}} · 素材版本 {{version}}', { id: preview.templateId, version: preview.assetVersion })}</small></p>
      <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{preview.prompt}</p>
      <div className="sd-confirm-actions">
        <button type="button" className="ghost" onClick={() => setPreview(null)}>{t('关闭')}</button>
      </div>
    </AdminDialog>}
    </div>
  </section>
}
