/**
 * P11 管理后台 · 角色任务页(计划 §15「自定义角色任务」独立栏目)。
 * 与角色库页共用 AdminCharacterTasksSection;独立入口便于移动端直接运维失败任务。
 */

import React from 'react'

import { AdminCharacterTasksSection } from './AdminCharacterTasks'
import { useAdminShellText } from './shared'

export function AdminCharacterTasksPage() {
  const t = useAdminShellText()
  return <section className="admin-page" aria-labelledby="admin-character-tasks-page-title">
    <header className="admin-page-head">
      <h2 className="admin-page-title" id="admin-character-tasks-page-title">{t('角色任务')}</h2>
      <p className="admin-page-sub">{t('跟踪自定义角色生成进度，失败任务可重新排队。')}</p>
    </header>
    <div className="sd-panel admin-panel">
    <AdminCharacterTasksSection />
    </div>
  </section>
}
