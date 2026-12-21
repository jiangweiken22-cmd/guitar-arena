/**
 * P3 配置中心页(规格 §4.2 流程:编辑草稿 → 校验 → 查看变更摘要 → 保存发布 → 显示生效结果)。
 * - 每字段显示有效值/来源(默认/已发布/环境强制)/修改人与时间;env 强制字段只读并说明;
 * - 版本冲突(409)提示刷新,不静默覆盖;校验失败(422)按字段标错、表单保留;
 * - 密钥只存加密值:输入框 type=password 不回显,可设置/清除;历史与回滚不含密钥;
 * - 非密钥历史逐版本可回滚(作为新版本发布);
 * - 「测试 Kimi 连接」用当前生效配置做一次最小真实调用。
 */

import React, { useCallback, useEffect, useMemo, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { CheckCircle2, FlaskConical, History, RefreshCw, Save, ShieldCheck } from 'lucide-react'

import {
  AdminConfigConflictError,
  AdminConfigFieldsError,
  fetchAdminConfig,
  fetchAdminConfigHistory,
  publishAdminConfig,
  rollbackAdminConfig,
  testAdminConfigProvider,
  validateAdminConfig,
  type AdminConfigField,
  type AdminConfigHistoryRow,
  type AdminConfigView,
  type AdminProviderTestResult,
} from '../../lib/api/admin'
import { AdminDialog, AdminDialogActions, AdminNotice, errorText, fmtDateTime } from './shared'
import BitmapImage from '../BitmapImage'
import { GENERIC_BITMAPS } from '../../domain/assetLibrary'
import { useReauthGuard } from './useReauthGuard'
import { useAdminConfigText } from '../../i18n/adminConfigResources'
import { adminMessage as message, adminErrorMessage, renderAdminMessage, type AdminMessage } from '../../i18n/adminMessages'

const MB = 1024 * 1024

const SOURCE_LABELS: Record<string, string> = {
  default: '代码默认',
  published: '后台已发布',
  env: '环境强制',
}

/** 草稿值 ↔ 发布值:MB 字段界面上用 MB,发布时换回字节。 */
function toDraftValue(field: AdminConfigField): unknown {
  if (field.type === 'secret') return undefined
  if (field.unit === 'MB' && typeof field.value === 'number') return field.value / MB
  if (field.type === 'json') return JSON.stringify(field.value, null, 2)
  return field.value
}

function toPublishValue(field: AdminConfigField, draft: unknown): unknown {
  if (field.type === 'secret') return draft ?? null // 非空串=设置;null=清除
  if (field.type === 'bool') return draft === true || draft === 'true'
  if (field.type === 'int') {
    const value = Number(draft)
    return field.unit === 'MB' ? value * MB : value
  }
  if (field.type === 'json') return JSON.parse(String(draft))
  return draft
}

function displayValue(field: AdminConfigField, value: unknown, text: (key: string, values?: Record<string, string | number>) => string): string {
  if (field.type === 'secret') return value ? `(${text('更新密钥')})` : `(${text('清除后台密钥')})`
  if (field.type === 'bool') return text(value ? '开' : '关')
  if (field.unit === 'MB' && typeof value === 'number') return `${value / MB} MB`
  if (field.type === 'json') return JSON.stringify(value)
  return String(value)
}

export function AdminConfigPage() {
  const t = useAdminConfigText()
  const { i18n } = useTranslation('adminShell')
  const english = i18n.resolvedLanguage?.startsWith('en') === true
  const [view, setView] = useState<AdminConfigView | null>(null)
  const [history, setHistory] = useState<AdminConfigHistoryRow[]>([])
  const [draft, setDraft] = useState<Record<string, unknown>>({})
  const [fieldErrors, setFieldErrors] = useState<Record<string, AdminMessage>>({})
  const [notice, setNotice] = useState<AdminMessage>('')
  const [error, setError] = useState<AdminMessage>('')
  const [busy, setBusy] = useState(false)
  const [summaryOpen, setSummaryOpen] = useState(false)
  const [rollbackAsk, setRollbackAsk] = useState<number | null>(null)
  const [provider, setProvider] = useState<AdminProviderTestResult | null>(null)
  const [providerBusy, setProviderBusy] = useState(false)
  /* P4c:替换 Kimi 密钥的发布需要 5 分钟重认证窗口 */
  const { guardReauth, reauthDialog } = useReauthGuard()

  const load = useCallback(async () => {
    const [configView, historyView] = await Promise.all([fetchAdminConfig(), fetchAdminConfigHistory()])
    setView(configView)
    setHistory(historyView.history)
    setDraft({})
    setFieldErrors({})
  }, [])

  useEffect(() => {
    load().catch((cause) => setError(adminErrorMessage(cause)))
  }, [load])

  const fields = useMemo(() => view?.groups.flatMap((group) => group.fields) ?? [], [view])
  const fieldMap = useMemo(() => new Map(fields.map((field) => [field.key, field])), [fields])
  const groupLabel = (group: AdminConfigView['groups'][number]) => english ? (group.labelEn ?? t(group.label)) : group.label
  const fieldLabel = (field: AdminConfigField) => english ? (field.labelEn ?? t(field.label)) : field.label
  const fieldDescription = (field: AdminConfigField) => english ? (field.descriptionEn ?? (field.description ? t(field.description) : undefined)) : field.description

  /** 当前草稿对应的发布 changes(只含与有效值不同的字段)。 */
  const changes = useMemo(() => {
    const result: Record<string, unknown> = {}
    for (const [key, draftValue] of Object.entries(draft)) {
      const field = fieldMap.get(key)
      if (!field) continue
      try {
        result[key] = toPublishValue(field, draftValue)
      } catch {
        /* JSON 解析失败:校验阶段拦,这里跳过 */
      }
    }
    return result
  }, [draft, fieldMap])
  const dirtyCount = Object.keys(draft).length

  const edit = (key: string, value: unknown) => {
    setDraft((prev) => {
      const field = fieldMap.get(key)
      const next = { ...prev }
      const original = field ? toDraftValue(field) : undefined
      const unchanged = field?.type === 'secret' ? value === undefined : JSON.stringify(value) === JSON.stringify(original)
      if (unchanged) delete next[key]
      else next[key] = value
      return next
    })
    setFieldErrors((prev) => {
      if (!(key in prev)) return prev
      const next = { ...prev }
      delete next[key]
      return next
    })
  }

  const runValidate = async () => {
    setBusy(true)
    setNotice('')
    setError('')
    setFieldErrors({})
    try {
      /* 先做前端 JSON 解析检查,避免把解析不了的草稿发给服务端 */
      const parseErrors: Record<string, AdminMessage> = {}
      for (const [key, draftValue] of Object.entries(draft)) {
        const field = fieldMap.get(key)
        if (field?.type === 'json') {
          try { JSON.parse(String(draftValue)) } catch { parseErrors[key] = message('JSON 格式不正确') }
        }
      }
      if (Object.keys(parseErrors).length > 0) {
        setFieldErrors(parseErrors)
        return
      }
      const result = await validateAdminConfig(changes)
      if (result.ok) setNotice(message('校验通过,可以查看摘要并发布。'))
      else setFieldErrors(result.errors)
    } catch (cause) {
      setError(adminErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  const runPublish = async () => {
    if (!view) return
    setBusy(true)
    setError('')
    try {
      /* P4c:替换 Kimi 密钥属敏感操作,被 403 reauth-required 拦截时弹密码复验后自动重试;取消则静默 */
      const result = await guardReauth(() => publishAdminConfig(view.revision, changes))
      if (result === null) return
      setView(result.config)
      setDraft({})
      setFieldErrors({})
      setSummaryOpen(false)
      setNotice(message('已发布,配置版本 {{revision}}。新任务立即使用新配置;进行中的任务不受影响。', { revision: result.revision }))
      const historyView = await fetchAdminConfigHistory()
      setHistory(historyView.history)
    } catch (cause) {
      if (cause instanceof AdminConfigFieldsError) {
        setFieldErrors(cause.errors)
        setSummaryOpen(false)
        setError(message('校验未通过,请按字段提示修改;表单内容已保留。'))
      } else if (cause instanceof AdminConfigConflictError) {
        setSummaryOpen(false)
        setError(message('配置刚被其他人修改,请刷新后再改(你的草稿已保留在页面未保存区域,刷新会丢失)。'))
      } else {
        setError(adminErrorMessage(cause))
      }
    } finally {
      setBusy(false)
    }
  }

  const runRollback = async (targetRevision: number) => {
    if (!view) return
    setBusy(true)
    setError('')
    try {
      const result = await rollbackAdminConfig(targetRevision, view.revision)
      setView(result.config)
      setDraft({})
      setRollbackAsk(null)
      setNotice(message('已回滚到版本 {{revision}} 的非密钥配置,并发布为版本 {{newRevision}}。', { revision: targetRevision, newRevision: result.revision }))
      const historyView = await fetchAdminConfigHistory()
      setHistory(historyView.history)
    } catch (cause) {
      setRollbackAsk(null)
      setError(adminErrorMessage(cause))
    } finally {
      setBusy(false)
    }
  }

  const runProviderTest = async () => {
    setProviderBusy(true)
    setProvider(null)
    try {
      setProvider(await testAdminConfigProvider())
    } catch (cause) {
      setProvider({ ok: false, code: 'OFFLINE', error: errorText(cause) })
    } finally {
      setProviderBusy(false)
    }
  }

  if (!view) {
    return <section className="sd-panel admin-panel">
      <h2 className="sd-section-title">{english ? 'Application configuration' : '应用配置'}</h2>
      {error ? <AdminNotice notice="" error={renderAdminMessage(error, t)} translate={false} /> : <p>{english ? 'Loading configuration…' : '正在读取配置…'}</p>}
    </section>
  }

  const renderFieldControl = (field: AdminConfigField) => {
    const hasDraft = Object.prototype.hasOwnProperty.call(draft, field.key)
    const current = hasDraft ? draft[field.key] : toDraftValue(field)
    const fieldError = fieldErrors[field.key]
    const describedBy = fieldError ? `${field.key}-error` : undefined

    if (!field.editable) {
      return <div className="admin-config-readonly">
        <b>{field.type === 'secret' ? (field.masked ?? '—') : displayValue(field, field.value, t)}</b>
        <small>{t('由环境变量 {{env}} 强制,后台不可修改', { env: field.envName ?? '' })}</small>
      </div>
    }

    switch (field.type) {
      case 'bool':
        return <select aria-label={fieldLabel(field)} aria-describedby={describedBy}
          value={String(current === true || current === 'true')}
          onChange={(event) => edit(field.key, event.target.value === 'true')}>
          <option value="true">{english ? 'On' : '开'}</option>
          <option value="false">{english ? 'Off' : '关'}</option>
        </select>
      case 'int':
        return <span className="admin-config-int">
          <input type="number" aria-label={fieldLabel(field)} aria-describedby={describedBy}
            value={current === undefined || current === null ? '' : String(current)}
            onChange={(event) => edit(field.key, event.target.value === '' ? '' : Number(event.target.value))} />
          {field.unit && <small>{field.unit}</small>}
        </span>
      case 'string':
        return <input type="text" aria-label={fieldLabel(field)} aria-describedby={describedBy}
          value={String(current ?? '')} onChange={(event) => edit(field.key, event.target.value)} />
      case 'json':
        return <textarea aria-label={fieldLabel(field)} aria-describedby={describedBy} rows={6}
          className="admin-config-json" value={String(current ?? '')}
          onChange={(event) => edit(field.key, event.target.value)} />
      case 'secret':
        return <span className="admin-config-secret">
          <input type="password" aria-label={fieldLabel(field)} aria-describedby={describedBy}
            autoComplete="new-password" placeholder={field.configured
              ? t('已配置({{masked}}),输入以更新', { masked: field.masked ?? '' })
              : field.masked
                ? t('不可用{{masked}},输入以更新', { masked: field.masked })
                : t('未配置,输入以设置')}
            value={typeof current === 'string' ? current : ''}
            onChange={(event) => edit(field.key, event.target.value === '' ? undefined : event.target.value)} />
          {field.configured && field.source === 'published' && !hasDraft &&
            <button type="button" className="quiet" onClick={() => edit(field.key, null)}>{t('清除后台配置')}</button>}
          {hasDraft && <button type="button" className="quiet" onClick={() => edit(field.key, undefined)}>{t('撤销')}</button>}
        </span>
      default:
        return null
    }
  }

  return <div className="admin-config">
    <section className="sd-panel admin-panel" aria-labelledby="admin-config-title">
      {reauthDialog}
      <div className="admin-config-head">
        <h2 className="sd-section-title" id="admin-config-title">{english ? 'Application configuration' : '应用配置'}</h2>
        {/* 原型右上装饰:熊猫吉祥物 + 斜排口号(对齐「管理配置-桌面」原型) */}
        <div className="admin-config-head-visual" aria-hidden="true">
          <div className="admin-config-head-copy">{english ? 'Well tuned,' : '配置好'}<br /><em>{english ? 'smoother creating!' : '让创作更顺畅!'}</em></div>
          <BitmapImage
            className="admin-config-head-art"
            srcs={[
              '/assets/generated/craft-mascot-panda-20261019-448.webp',
              '/assets/generated/craft-mascot-panda-20261019-transparent.png',
              GENERIC_BITMAPS.chestOpen,
            ]}
            alt=""
          />
        </div>
        <span className="admin-config-revision">{english ? `Config revision ${view.revision}` : `配置版本 ${view.revision}`}</span>
      </div>
      <p className="admin-page-sub">{t('配置系统参数，保障服务稳定运行；密钥只存加密值，永不回显明文。')}</p>
      <AdminNotice notice={renderAdminMessage(notice, t)} error={renderAdminMessage(error, t)} translate={false} />
      <p className="admin-config-tip">{t('优先级:环境变量强制 → 后台已发布 → 代码默认。保存只影响新任务,进行中的任务不中途切换参数。')}</p>

      <div className="admin-config-groups">
      {view.groups.map((group) => <section key={group.id} className="admin-sub" aria-label={groupLabel(group)}>
        <h3>{groupLabel(group)}</h3>
        <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={`${groupLabel(group)}${english ? ' configuration' : '配置'}`}><table className="admin-table admin-config-table" aria-label={`${groupLabel(group)}${english ? ' configuration' : '配置'}`}>
          <thead><tr><th>{english ? 'Setting' : '配置项'}</th><th>{english ? 'Effective value' : '有效值'}</th><th>{english ? 'Source' : '来源'}</th><th>{english ? 'Last modified' : '最近修改'}</th></tr></thead>
          <tbody>
            {group.fields.map((field) => <tr key={field.key} className={Object.prototype.hasOwnProperty.call(draft, field.key) ? 'admin-config-dirty' : undefined}>
              <td data-label={english ? 'Setting' : '配置项'}>
                <b>{fieldLabel(field)}</b>
                {fieldDescription(field) && <small className="admin-config-desc">{fieldDescription(field)}</small>}
                {fieldErrors[field.key] && <small className="admin-config-error" id={`${field.key}-error`} role="alert">{renderAdminMessage(fieldErrors[field.key], t)}</small>}
              </td>
              <td data-label={english ? 'Effective value' : '有效值'}>{renderFieldControl(field)}</td>
              <td data-label={english ? 'Source' : '来源'}>
                {field.type === 'secret'
                  ? <span className={`admin-config-source admin-config-source-${field.source ?? 'none'}`}>{field.source === 'env' ? t('环境强制') : field.source === 'published' ? field.configured ? t('后台已发布') : t('后台配置不可用') : t('未配置')}</span>
                  : <span className={`admin-config-source admin-config-source-${field.source}`}>{t(SOURCE_LABELS[field.source ?? 'default'])}</span>}
              </td>
              <td data-label={english ? 'Last modified' : '最近修改'}><small>{field.updatedAt ? `${fmtDateTime(field.updatedAt)}${field.updatedBy ? '' : ''}` : '—'}</small></td>
            </tr>)}
          </tbody>
        </table></div>
      </section>)}
      </div>

      <div className="admin-config-actionbar">
        <button type="button" className="quiet" disabled={busy || dirtyCount === 0} onClick={() => void runValidate()}>
          <ShieldCheck size={15} aria-hidden="true" />{t('校验')}{dirtyCount > 0 ? `(${dirtyCount}${t('项待发布')})` : ''}
        </button>
        <button type="button" className="sd-btn sd-btn-primary" disabled={busy || dirtyCount === 0} onClick={() => setSummaryOpen(true)}>
          <Save size={15} aria-hidden="true" />{t('查看摘要并发布')}
        </button>
        <button type="button" className="quiet" disabled={providerBusy} onClick={() => void runProviderTest()}>
          <FlaskConical size={15} aria-hidden="true" />{providerBusy ? t('测试中…') : t('测试 Kimi 连接')}
        </button>
        <button type="button" className="quiet" disabled={busy} onClick={() => { load().catch((cause) => setError(adminErrorMessage(cause))) }}>
          <RefreshCw size={15} aria-hidden="true" />{t('刷新')}
        </button>
        <span className="admin-config-dirty-hint">{dirtyCount > 0 ? `${dirtyCount}${t('项修改待发布')}` : t('配置与已发布版本一致')}</span>
      </div>
      <p className="admin-config-provider-warning" role="note">{t('连接测试会发起一次真实 Kimi 请求，上游可能产生费用；不会改动业务数据。')}</p>
      {provider && <p className={provider.ok ? 'admin-config-provider-ok' : 'admin-config-provider-fail'} role="status">
        {provider.ok
          ? <><CheckCircle2 size={14} aria-hidden="true" />{t('连接成功:模型 {{model}},{{latency}}ms', { model: provider.model, latency: provider.latencyMs })}</>
          : <>{t('连接失败({{code}}):{{error}}', { code: provider.code, error: provider.error })}</>}
      </p>}
    </section>

    <section className="sd-panel admin-panel" aria-labelledby="admin-config-history">
      <div className="admin-config-head">
        <h2 className="sd-section-title" id="admin-config-history"><History size={17} aria-hidden="true" />{t('变更历史(不含密钥)')}</h2>
      </div>
      {history.length === 0 ? <p>{t('还没有发布过配置变更。')}</p> : <div className="admin-table-wrap" role="region" tabIndex={0} aria-label={t('配置历史')}><table className="admin-table" aria-label={t('配置历史')}>
        <thead><tr><th>{t('版本')}</th><th>{t('配置项')}</th><th>{t('发布后值')}</th><th>{t('操作人')}</th><th>{t('时间')}</th><th>{t('操作')}</th></tr></thead>
        <tbody>
          {history.map((row, index) => {
            const field = fieldMap.get(row.key)
            const isFirstOfRevision = index === 0 || history[index - 1].revision !== row.revision
            const canRollback = isFirstOfRevision && row.revision < view.revision
            return <tr key={`${row.revision}-${row.key}`}>
              <td>{isFirstOfRevision ? `v${row.revision}` : ''}</td>
              <td>{field ? fieldLabel(field) : row.key}</td>
              <td><small>{row.value === null ? t('(恢复默认)') : field ? displayValue(field, row.value, t) : JSON.stringify(row.value)}</small></td>
              <td>{row.changedBy ?? t('系统迁移')}</td>
              <td><small>{fmtDateTime(row.changedAt)}</small></td>
              <td>{canRollback && <button type="button" className="quiet" disabled={busy} onClick={() => setRollbackAsk(row.revision)}>{t('回滚到 v{{revision}}', { revision: row.revision })}</button>}</td>
            </tr>
          })}
        </tbody>
      </table></div>}
    </section>

    {summaryOpen && <AdminDialog title={t('发布前确认变更摘要')} onClose={() => setSummaryOpen(false)}>
      <ul className="admin-config-summary">
        {Object.entries(changes).map(([key, value]) => {
          const field = fieldMap.get(key)
          if (!field) return null
          return <li key={key}>
            <b>{fieldLabel(field)}</b>:
            {field.type === 'secret'
              ? ` ${displayValue(field, value, t)}`
              : <> <s>{displayValue(field, field.value, t)}</s> → <b>{displayValue(field, value, t)}</b></>}
          </li>
        })}
      </ul>
      <p>{t('发布后新任务立即使用新配置;进行中的任务不中途切换。密钥只保存加密值。')}</p>
      <AdminDialogActions confirmLabel={t('确认发布({{count}} 项)', { count: Object.keys(changes).length })} busy={busy}
        onConfirm={() => void runPublish()} onCancel={() => setSummaryOpen(false)} />
    </AdminDialog>}

    {rollbackAsk !== null && <AdminDialog danger title={t('回滚到版本 {{revision}}', { revision: rollbackAsk })} onClose={() => setRollbackAsk(null)}>
      <p>{t('将把非密钥配置恢复到版本 {{revision}} 的状态,并作为一个新版本发布(当前版本 {{current}})。密钥不受影响;此操作会写入审计。', { revision: rollbackAsk, current: view.revision })}</p>
      <AdminDialogActions confirmLabel={t('确认回滚')} confirmDanger busy={busy}
        onConfirm={() => void runRollback(rollbackAsk)} onCancel={() => setRollbackAsk(null)} />
    </AdminDialog>}
  </div>
}
