/**
 * 我的角色网格(计划 §2/§4 与 §10):六位出场/候选角色合并为一个视觉网格,
 * 状态由卡片徽章区分;「添加伙伴」为独立虚线卡区(自定义达 6 个上限时禁用并说明)。
 *
 * 视觉对齐参考图(女王手机版-29/30、练吉他-陪练小队管理/角色编辑-桌面):
 * - 金色星星计数胶囊;手机单列、平板双列、桌面三列;
 * - 编辑弹层:立绘横幅 + 圆形彩色图标表单行(类型/性格/服装/颜色),
 *   草稿提示词卡 + 珊瑚渐变主按钮「确认并开始生成」。
 *
 * 内嵌三个弹层(交互契约不变):
 * - 删除二次确认(计划硬性规则;409 等失败原因在弹层内如实展示);
 * - 编辑/查看:草稿角色可编辑提示词并「确认并开始生成」(唯一入队入口);
 *   已确认角色提示词只读(服务端暂无改提示词接口,改形象走「重新生成」);
 * - 出场统计:仅加载已完成作品的服务端角色快照计数。
 */

import { useEffect, useState } from 'react'
import { Heart, PawPrint, Plus, RefreshCw, Shirt, Sparkles, Star } from 'lucide-react'
import { useTranslation } from 'react-i18next'

import { AppDialog } from '../AppDialog'
import { ApiError, isOfflineError } from '../../lib/api/client'
import {
  characterAssetDisplay,
  characterImageUrl,
  pendingImageUrl,
  type CharacterRoster,
  type CharacterUpdateInput,
  type CharacterView,
  fetchCharacterStats,
} from '../../lib/api/characters'
import { CharacterCard, characterMediaTintStyle } from './CharacterCard'
import { COLOR_PRESETS, ELEMENT_PRESETS } from './CharacterWizard'
import { builtinCharacterAsset, NEUTRAL_CHARACTER_ASSET } from '../../domain/encouragements'
import { currentSessionUsername } from '../../domain/accounts'
import { resolvePrivateAssetUrl } from '../../domain/privateAssets'
import { getSessionRevision, getSessionUser } from '../../lib/api/auth'
import type { CharacterStats } from '../../domain/stats'

export type CharacterGridHandlers = {
  onSetProtagonist: (character: CharacterView) => Promise<void>
  onSetCompanion: (character: CharacterView, active: boolean) => Promise<void>
  onRegenerate: (character: CharacterView) => Promise<void>
  onDelete: (character: CharacterView) => Promise<void>
  /** 草稿角色确认提示词并入队(编辑弹层里唯一的生成入口)。 */
  onConfirmDraft: (character: CharacterView, prompt: string) => Promise<void>
  /** 自定义角色资料编辑(原型 30:名字/性格/服装/配色/喜欢元素);固定角色服务端 409。 */
  onUpdate: (character: CharacterView, input: CharacterUpdateInput) => Promise<void>
  /** 素材审批(计划A §6):确认使用 / 暂不使用当前 pending 新形象。 */
  onApprove: (character: CharacterView) => Promise<void>
  onReject: (character: CharacterView) => Promise<void>
}

type CharacterGridProps = CharacterGridHandlers & {
  characters: CharacterView[]
  roster: CharacterRoster | null
  limitReached: boolean
  maxCustom: number | null
  /** Offline/local snapshot is intentionally read-only until the next sync. */
  readOnly?: boolean
  onCreate: () => void
  /** 游标分页(角色库无限保存):还有更多角色可加载时显示「加载更多伙伴」。 */
  hasMore?: boolean
  onLoadMore?: () => void
  loadingMore?: boolean
  /** 服务端角色总数(分页加载时提供),用于「已展示 x/y 位角色」。 */
  totalCount?: number | null
}

function dialogErrorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message
  return '网络好像开小差了，稍后再试一次吧'
}

/* ── 删除二次确认 ── */

function DeleteConfirmDialog({
  character,
  onCancel,
  onConfirm,
}: {
  character: CharacterView
  onCancel: () => void
  onConfirm: (character: CharacterView) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const confirm = async () => {
    setBusy(true)
    setError(null)
    try {
      await onConfirm(character)
      onCancel()
    } catch (confirmError) {
      // 409:当前主角不能直接删除,先换一个新主角(服务端口径直接透传)
      setError(dialogErrorMessage(confirmError))
      setBusy(false)
    }
  }
  return (
    <AppDialog label={`删除角色 ${character.name}`} overlayClassName="txchars-overlay" alert onClose={onCancel}>
      <div className="txchars-dialog" onClick={(event) => event.stopPropagation()}>
        <h3 className="txchars-dialog-title">要把 {character.name} 删除吗?</h3>
        <p className="txchars-muted">
          删除后它就离开角色库了;已经完成的海报和知识卡会保留它当时的样子,不会被改掉。
        </p>
        {error && <p className="txchars-error" role="alert">{error}</p>}
        <div className="txchars-dialog-actions">
          <button type="button" className="txchars-btn" onClick={onCancel} disabled={busy}>再想想</button>
          <button type="button" className="txchars-btn txchars-btn-danger-solid" onClick={() => void confirm()} disabled={busy}>
            {busy ? '正在删除…' : '确认删除'}
          </button>
        </div>
      </div>
    </AppDialog>
  )
}

/* ── 编辑 / 查看 ── */

function CharacterEditDialog({
  character,
  onClose,
  onConfirmDraft,
  onRegenerate,
  onApprove,
  onReject,
  onUpdate,
  onSetProtagonist,
  onSetCompanion,
  onRequestDelete,
  onShowStats,
}: {
  character: CharacterView
  onClose: () => void
  onConfirmDraft: (character: CharacterView, prompt: string) => Promise<void>
  onRegenerate: (character: CharacterView) => Promise<void>
  onApprove: (character: CharacterView) => Promise<void>
  onReject: (character: CharacterView) => Promise<void>
  onUpdate: (character: CharacterView, input: CharacterUpdateInput) => Promise<void>
  onSetProtagonist: (character: CharacterView) => Promise<void>
  onSetCompanion: (character: CharacterView, active: boolean) => Promise<void>
  onRequestDelete: (character: CharacterView) => void
  onShowStats: (character: CharacterView) => void
}) {
  const isDraft = character.promptStatus === 'draft'
  /* 资料编辑(原型 30):仅自定义角色可改;default/legacy 固定角色显示诚实禁用态 */
  const isCustom = character.source === 'custom'
  const [prompt, setPrompt] = useState(character.customPrompt ?? '')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const display = characterAssetDisplay(character)
  const isPendingApproval = display === 'pending-approval'
  const isProtagonist = character.stageStatus === 'protagonist'
  const isCompanion = character.stageStatus === 'companion'
  /* 待确认时展示 pending 新图(确认前不进首页/海报/漫画/展示台);其余走 approved/失败占位口径 */
  const imageUrl = isPendingApproval ? pendingImageUrl(character) : characterImageUrl(character)
  const [name, setName] = useState(character.name)
  const [personality, setPersonality] = useState(character.personality)
  const [clothing, setClothing] = useState(character.clothing)
  const [palette, setPalette] = useState<string[]>(character.colorPalette)
  const [elements, setElements] = useState<string[]>(character.favoriteElements)
  /* 资料保存的错误独立展示,不与生成区(提示词/审批)的错误行重复 */
  const [profileError, setProfileError] = useState<string | null>(null)

  const profileDirty = isCustom && (
    name.trim() !== character.name
    || personality.trim() !== character.personality
    || clothing.trim() !== character.clothing
    || JSON.stringify(palette) !== JSON.stringify(character.colorPalette)
    || JSON.stringify(elements) !== JSON.stringify(character.favoriteElements)
  )
  const profileValid = name.trim().length > 0 && personality.trim().length > 0 && clothing.trim().length > 0
    && palette.length >= 1 && palette.length <= 6 && elements.length <= 8

  const toggleColor = (color: string) => {
    setProfileError(null)
    setPalette((current) => (current.includes(color)
      ? current.filter((item) => item !== color)
      : current.length >= 6 ? current : [...current, color]))
  }
  const toggleElement = (element: string) => {
    setProfileError(null)
    setElements((current) => (current.includes(element)
      ? current.filter((item) => item !== element)
      : current.length >= 8 ? current : [...current, element]))
  }

  /* 保存资料(PATCH):只传五个可编辑字段;形象与提示词不动(改形象走「重新生成」) */
  const saveProfile = async () => {
    setBusy(true)
    setProfileError(null)
    try {
      await onUpdate(character, {
        name: name.trim(),
        personality: personality.trim(),
        clothing: clothing.trim(),
        colorPalette: palette,
        favoriteElements: elements,
      })
      onClose()
    } catch (saveError) {
      setProfileError(dialogErrorMessage(saveError))
      setBusy(false)
    }
  }

  const submit = async () => {
    setBusy(true)
    setError(null)
    try {
      await onConfirmDraft(character, prompt.trim())
      onClose()
    } catch (submitError) {
      setError(dialogErrorMessage(submitError))
      setBusy(false)
    }
  }

  /* 「重新生成形象」(参考 30/桌面编辑页立绘下方按钮):换一版形象,历史内容保留旧快照。 */
  const regenerate = async () => {
    setBusy(true)
    setError(null)
    try {
      await onRegenerate(character)
      onClose()
    } catch (regenerateError) {
      setError(dialogErrorMessage(regenerateError))
      setBusy(false)
    }
  }

  /* 素材审批:「使用这个形象」approve;「暂不使用」reject(旧形象保留)。 */
  const decide = async (action: (target: CharacterView) => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action(character)
      onClose()
    } catch (decideError) {
      setError(dialogErrorMessage(decideError))
      setBusy(false)
    }
  }

  const updateStage = async (action: () => Promise<void>) => {
    setBusy(true)
    setError(null)
    try {
      await action()
      onClose()
    } catch (stageError) {
      setError(dialogErrorMessage(stageError))
      setBusy(false)
    }
  }

  return (
    <AppDialog label={`编辑角色 ${character.name}`} overlayClassName="txchars-overlay" onClose={onClose}>
      <div className="txchars-dialog txchars-edit-dialog" onClick={(event) => event.stopPropagation()}>
        <h3 className="txchars-dialog-title">{character.name}</h3>
        <p className="txchars-muted txchars-edit-sub">让它的光,陪伴每一次练习</p>

        <div className="txchars-edit-hero" style={characterMediaTintStyle(character)}>
          {imageUrl
            ? <img className="txchars-edit-img" src={imageUrl} alt={isPendingApproval ? `${character.name}的新形象(待确认)` : `${character.name}的形象`} />
            : (() => {
                const builtin = resolvePrivateAssetUrl(builtinCharacterAsset(character) ?? '', currentSessionUsername(), '')
                return builtin
                  ? <img className="txchars-edit-img" src={builtin} alt={`${character.name}的角色图`} />
                  : <img className="txchars-edit-img" src={NEUTRAL_CHARACTER_ASSET} alt={`${character.name}的形象还在准备中`} />
              })()}
        </div>

        {isCustom ? (
          <div className="txchars-edit-profile">
            <label className="txchars-field">
              <span className="txchars-legend">角色名字</span>
              <input
                className="txchars-input"
                value={name}
                maxLength={24}
                aria-label="角色名字"
                onChange={(event) => { setName(event.target.value); setProfileError(null) }}
              />
            </label>
            <label className="txchars-field">
              <span className="txchars-legend">性格(职责)</span>
              <input
                className="txchars-input"
                value={personality}
                maxLength={24}
                aria-label="角色性格"
                onChange={(event) => { setPersonality(event.target.value); setProfileError(null) }}
              />
            </label>
            <label className="txchars-field">
              <span className="txchars-legend">服装</span>
              <input
                className="txchars-input"
                value={clothing}
                maxLength={40}
                aria-label="角色服装"
                onChange={(event) => { setClothing(event.target.value); setProfileError(null) }}
              />
            </label>
            <fieldset className="txchars-field">
              <legend className="txchars-legend">服饰配色(1-6 个)</legend>
              <div className="txchars-chips" role="group" aria-label="预设颜色">
                {COLOR_PRESETS.map((color) => (
                  <button
                    key={color}
                    type="button"
                    className={`txchars-swatch${palette.includes(color) ? ' is-active' : ''}`}
                    style={{ background: color }}
                    aria-label={`选择颜色 ${color}`}
                    aria-pressed={palette.includes(color)}
                    onClick={() => toggleColor(color)}
                  />
                ))}
              </div>
              <div className="txchars-chosen" aria-label="已选颜色">
                {palette.map((color, index) => (
                  <button
                    key={color}
                    type="button"
                    className="txchars-swatch is-chosen"
                    style={{ background: color }}
                    aria-label={`移除颜色 ${color}`}
                    title={index === 0 ? '主色(点击移除)' : '辅助色(点击移除)'}
                    onClick={() => toggleColor(color)}
                  />
                ))}
              </div>
            </fieldset>
            <fieldset className="txchars-field">
              <legend className="txchars-legend">喜欢的吉他元素(可多选)</legend>
              <div className="txchars-chips" role="group" aria-label="吉他元素">
                {ELEMENT_PRESETS.map((element) => {
                  const selected = elements.includes(element)
                  return (
                    <button
                      key={element}
                      type="button"
                      className={`txchars-chip${selected ? ' is-active' : ''}`}
                      aria-pressed={selected}
                      onClick={() => toggleElement(element)}
                    >
                      {element}
                    </button>
                  )
                })}
              </div>
            </fieldset>
            {profileError && <p className="txchars-error" role="alert">{profileError}</p>}
            <div className="txchars-dialog-actions">
              <button
                type="button"
                className="txchars-btn txchars-btn-primary"
                disabled={busy || !profileDirty || !profileValid}
                onClick={() => void saveProfile()}
              >
                {busy ? '正在保存…' : '保存修改'}
              </button>
            </div>
            <p className="txchars-muted">改资料不会改变已生成的形象;想换形象请用下面的「重新生成形象」。</p>
          </div>
        ) : (
          <>
            {/* 固定角色(default/legacy):只读事实 + 诚实禁用态,不渲染任何可输入控件 */}
            <dl className="txchars-edit-facts">
              <div className="txchars-fact">
                <span className="txchars-fact-icon is-orange" aria-hidden="true"><PawPrint size={16} /></span>
                <dt>类型</dt>
                <dd>{character.speciesOrType}</dd>
              </div>
              <div className="txchars-fact">
                <span className="txchars-fact-icon is-pink" aria-hidden="true"><Heart size={16} /></span>
                <dt>性格</dt>
                <dd>{character.personality}</dd>
              </div>
              <div className="txchars-fact">
                <span className="txchars-fact-icon is-blue" aria-hidden="true"><Shirt size={16} /></span>
                <dt>服装</dt>
                <dd>{character.clothing}</dd>
              </div>
              {character.colorPalette.length > 0 && (
                <div className="txchars-fact">
                  <span className="txchars-fact-icon is-gold" aria-hidden="true"><Star size={16} /></span>
                  <dt>颜色</dt>
                  <dd className="txchars-chosen">
                    {character.colorPalette.map((color) => (
                      <span key={color} className="txchars-swatch is-chosen" style={{ background: color }} title={color} />
                    ))}
                  </dd>
                </div>
              )}
            </dl>
            <p className="txchars-muted txchars-edit-locked">固定角色，不能编辑：名字和设定会保持原样;想要专属角色，可以从「添加伙伴」创建一个。</p>
          </>
        )}

        {isDraft ? (
          <>
            <label className="txchars-field">
              <span className="txchars-legend">绘画提示词(可以改一改)</span>
              <textarea
                className="txchars-textarea txchars-prompt"
                rows={7}
                value={prompt}
                aria-label="角色提示词"
                onChange={(event) => {
                  setPrompt(event.target.value)
                  setError(null)
                }}
              />
            </label>
            <ul className="txchars-notes">
              <li>将生成原创角色</li>
              <li>不会复制受版权保护角色</li>
              <li>图片中的文字由应用后期排版</li>
            </ul>
            {error && <p className="txchars-error" role="alert">{error}</p>}
            <div className="txchars-dialog-actions">
              <button type="button" className="txchars-btn" onClick={onClose} disabled={busy}>先放一放</button>
              <button
                type="button"
                className="txchars-btn txchars-btn-primary"
                onClick={() => void submit()}
                disabled={busy || prompt.trim().length < 10}
              >
                <Sparkles size={16} aria-hidden="true" /> {busy ? '正在提交…' : '确认描述并生成'}
              </button>
            </div>
          </>
        ) : isPendingApproval ? (
          <>
            {/* 素材审批(计划A §6):生成完成的新图先在这里确认,确认后才会出现在首页/海报/知识卡/展示台 */}
            <p className="txchars-muted">
              新形象画好啦(版本 {character.pendingVersion ?? character.assetVersion})!
              确认使用前,首页、海报、知识卡和展示台还会继续显示原来的形象。
            </p>
            {error && <p className="txchars-error" role="alert">{error}</p>}
            <div className="txchars-dialog-actions">
              <button
                type="button"
                className="txchars-btn"
                onClick={() => void decide(onReject)}
                disabled={busy}
              >
                {busy ? '正在提交…' : '暂不使用'}
              </button>
              <button
                type="button"
                className="txchars-btn"
                onClick={() => void regenerate()}
                disabled={busy}
              >
                <RefreshCw size={15} aria-hidden="true" /> 重新生成形象
              </button>
              <button
                type="button"
                className="txchars-btn txchars-btn-primary"
                onClick={() => void decide(onApprove)}
                disabled={busy}
              >
                <Sparkles size={16} aria-hidden="true" /> {busy ? '正在提交…' : '使用这个形象'}
              </button>
            </div>
          </>
        ) : (
          <>
            <p className="txchars-muted">
              提示词已确认,素材版本 {character.assetVersion}。
              {display === 'generating'
                ? '素材正在生成中,完成后会先请你确认,确认前继续显示原来的形象。'
                : '想换一版形象可以点「重新生成形象」,历史内容会保留它原来的样子。'}
            </p>
            {error && <p className="txchars-error" role="alert">{error}</p>}
            <div className="txchars-dialog-actions">
              {display !== 'generating' && (
                <button
                  type="button"
                  className="txchars-btn"
                  onClick={() => void regenerate()}
                  disabled={busy}
                >
                  <RefreshCw size={15} aria-hidden="true" /> {busy ? '正在提交…' : '重新生成形象'}
                </button>
              )}
              <button type="button" className="txchars-btn txchars-btn-primary" onClick={onClose} disabled={busy}>知道啦</button>
            </div>
          </>
        )}

        <section className="txchars-edit-management" aria-labelledby={`txchars-manage-${character.id}`}>
          <h4 id={`txchars-manage-${character.id}`} className="txchars-management-title">舞台安排</h4>
          <div className="txchars-management-actions">
            {!isProtagonist && (
              <button
                type="button"
                className="txchars-btn"
                disabled={busy}
                onClick={() => void updateStage(() => onSetProtagonist(character))}
              >
                设为主角
              </button>
            )}
            {isCompanion ? (
              <button
                type="button"
                className="txchars-btn"
                disabled={busy}
                onClick={() => void updateStage(() => onSetCompanion(character, false))}
              >
                移出舞台
              </button>
            ) : !isProtagonist ? (
              <button
                type="button"
                className="txchars-btn"
                disabled={busy}
                onClick={() => void updateStage(() => onSetCompanion(character, true))}
              >
                设为配角
              </button>
            ) : null}
            <button
              type="button"
              className="txchars-btn"
              disabled={busy}
              onClick={() => { onClose(); onShowStats(character) }}
            >
              出场统计
            </button>
            {isCustom && (
              <button
                type="button"
                className="txchars-btn txchars-btn-danger"
                disabled={busy}
                onClick={() => { onClose(); onRequestDelete(character) }}
              >
                删除角色
              </button>
            )}
          </div>
        </section>
      </div>
    </AppDialog>
  )
}

/* ── 出场统计 ── */

export function CharacterStatsDialog({ character, onClose }: { character: CharacterView; onClose: () => void }) {
  const { i18n } = useTranslation()
  const username = getSessionUser()?.username
  const revision = getSessionRevision()
  const key = JSON.stringify([username, revision, character.id])
  const [attempt, setAttempt] = useState(0)
  const [result, setResult] = useState<{ key: string; status: 'loading' | 'ready' | 'offline' | 'expired' | 'error'; data?: CharacterStats } | null>(null)
  useEffect(() => {
    let live = true
    const same = () => live && getSessionRevision() === revision && getSessionUser()?.username === username
    setResult({ key, status: 'loading' })
    if (!username || character.id.startsWith('offline:') || globalThis.navigator?.onLine === false) {
      setResult({ key, status: !username ? 'expired' : 'offline' })
      return () => { live = false }
    }
    fetchCharacterStats(character.id).then((data) => {
      if (same()) setResult({ key, status: 'ready', data })
    }).catch((error: unknown) => {
      if (!same()) return
      const status = error instanceof ApiError && (error.status === 401 || error.status === 403)
        ? 'expired' : isOfflineError(error) ? 'offline' : 'error'
      setResult({ key, status })
    })
    return () => { live = false }
  }, [character.id, attempt, username, revision, key])
  const state = result?.key === key ? result : { status: 'loading' }
  const english = (i18n.resolvedLanguage ?? i18n.language).startsWith('en')
  const copy = (zh: string, en: string) => english ? en : zh
  const data = 'data' in state ? state.data : undefined
  return (
    <AppDialog label={copy(`${character.name}的出场统计`, `${character.name}'s appearances`)} overlayClassName="txchars-overlay" onClose={onClose}>
      <div className="txchars-dialog" onClick={(event) => event.stopPropagation()}>
        <h3 className="txchars-dialog-title">{copy(`${character.name}的出场统计`, `${character.name}'s appearances`)}</h3>
        <div role="status" aria-live="polite">
          {state.status === 'ready' && data ? <>
            <p><strong>{copy(`出场 ${data.total} 次`, `${data.total} appearances`)}</strong></p>
            <p className="txchars-muted">{copy(`海报 ${data.posters} · 知识卡 ${data.knowledgeCards}`, `Posters ${data.posters} · Knowledge cards ${data.knowledgeCards}`)}</p>
            {data.total === 0 && <p>{copy('还没出场，下一张作品就轮到它啦。', 'No appearances yet. Their next adventure is waiting!')}</p>}
            <p className="txchars-muted">{copy('只统计已完成的海报与知识卡。', 'Completed posters and knowledge cards only.')}</p>
          </> : <p className="txchars-muted">{state.status === 'loading' ? copy('正在翻作品…', 'Looking through the adventures…') : state.status === 'offline' ? copy('联网后，就能看看它的出场记录啦。', 'Connect to see this friend’s appearances.') : state.status === 'expired' ? copy('请重新登录，再来看看吧。', 'Please sign in again to see the appearances.') : copy('刚才没翻到作品，再试一次吧。', 'Could not load the adventures. Try again.')}</p>}
        </div>
        <div className="txchars-dialog-actions">
          {(state.status === 'error' || state.status === 'offline') && <button type="button" className="txchars-btn" onClick={() => setAttempt((value) => value + 1)}>{copy('再试一次', 'Try again')}</button>}
          <button type="button" className="txchars-btn txchars-btn-primary" onClick={onClose}>{copy('知道啦', 'Got it')}</button>
        </div>
      </div>
    </AppDialog>
  )
}

/* ── 网格 ── */

export function CharacterGrid(props: CharacterGridProps) {
  const { characters, roster, limitReached, maxCustom, readOnly = false, hasMore = false, loadingMore = false, totalCount = null } = props
  const [busyId, setBusyId] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const [editTarget, setEditTarget] = useState<CharacterView | null>(null)
  const [deleteTarget, setDeleteTarget] = useState<CharacterView | null>(null)
  const [statsTarget, setStatsTarget] = useState<CharacterView | null>(null)

  const run = async (character: CharacterView, action: (character: CharacterView) => Promise<void>) => {
    setBusyId(character.id)
    setActionError(null)
    try {
      await action(character)
    } catch (error) {
      setActionError(dialogErrorMessage(error))
    } finally {
      setBusyId(null)
    }
  }

  /* Keep the roster order meaningful without splitting one six-person team
     into visually unrelated sections: protagonist, on-stage companions, then
     candidates. Status remains explicit on each card. */
  const orderedCharacters = [
    ...characters.filter((character) => character.stageStatus === 'protagonist'),
    ...characters.filter((character) => character.stageStatus === 'companion'),
    ...characters.filter((character) => character.stageStatus === 'candidate'),
  ]
  /* The server's paged `total` is the authoritative library count. Falling
     back to the loaded snapshot keeps the label useful offline and avoids
     calling seeded default roles "custom" or showing a misleading zero. */
  const libraryCount = totalCount ?? characters.length

  const createSlot = (
    <button
      key="create"
      type="button"
      className="txchars-card txchars-card-create"
      onClick={props.onCreate}
      disabled={limitReached || readOnly}
      aria-label={readOnly ? '角色服务恢复后才能创建新角色' : limitReached && maxCustom !== null ? `自定义角色已达 ${maxCustom} 个上限` : '创建新角色'}
    >
      <span className="txchars-create-plus" aria-hidden="true"><Plus size={28} /></span>
      <span className="txchars-create-text">
        <span className="txchars-create-title">添加伙伴</span>
        <span className="txchars-muted">
          {readOnly
            ? '当前为离线快照，恢复网络后可创建'
            : limitReached && maxCustom !== null
              ? `最多 ${maxCustom} 个自定义角色,先删除一个再来吧`
              : '角色库可以一直保存，舞台最多六位出场角色'}
        </span>
      </span>
    </button>
  )

  const renderCard = (character: CharacterView) => (
    <CharacterCard
      key={character.id}
      character={character}
      busy={busyId === character.id}
      actions={{
        onSetProtagonist: (target) => void run(target, props.onSetProtagonist),
        onSetCompanion: (target, active) => void run(target, (c) => props.onSetCompanion(c, active)),
        onEdit: setEditTarget,
        onRegenerate: (target) => void run(target, props.onRegenerate),
        onDelete: setDeleteTarget,
        onShowStats: setStatsTarget,
        onApprove: (target) => void run(target, props.onApprove),
        onReject: (target) => void run(target, props.onReject),
      }}
    />
  )

  return (
    <div className="txchars-grid-root">
      <div className="txchars-grid-head">
        <span className="txchars-tag">
          <Star size={13} aria-hidden="true" fill="currentColor" />
          角色库共 {libraryCount} 位角色
        </span>
        <span className="txchars-muted">舞台最多 {roster?.maxActiveCharacters ?? 6} 个出场角色(1 主角 + 5 配角)</span>
      </div>

      {actionError && <p className="txchars-error" role="alert">{actionError}</p>}

      <div className="txchars-grid" aria-label="角色列表">
        {orderedCharacters.map(renderCard)}
        {orderedCharacters.length === 0 && <p className="txchars-empty txchars-muted">还没有角色，先添加一位伙伴吧。</p>}
      </div>

      {/* 游标分页(角色库无限保存):服务端返回总数即显示进度;未分页的快照/全量加载不显示 */}
      {totalCount !== null && totalCount > 0 && (
        <div className="txchars-loadmore">
          <span className="txchars-muted" role="status">已展示 {orderedCharacters.length}/{totalCount} 位角色</span>
          {hasMore && (
            <button
              type="button"
              className="txchars-btn"
              disabled={loadingMore || !props.onLoadMore}
              onClick={() => props.onLoadMore?.()}
            >
              {loadingMore ? '正在请更多伙伴…' : '加载更多伙伴'}
            </button>
          )}
        </div>
      )}

      <h3 className="txchars-section-title">添加伙伴</h3>
      <div className="txchars-create-section">
        {createSlot}
      </div>

      {deleteTarget && (
        <DeleteConfirmDialog
          character={deleteTarget}
          onCancel={() => setDeleteTarget(null)}
          onConfirm={props.onDelete}
        />
      )}
      {editTarget && (
        <CharacterEditDialog
          character={editTarget}
          onClose={() => setEditTarget(null)}
          onConfirmDraft={props.onConfirmDraft}
          onRegenerate={props.onRegenerate}
          onApprove={props.onApprove}
          onReject={props.onReject}
          onUpdate={props.onUpdate}
          onSetProtagonist={props.onSetProtagonist}
          onSetCompanion={props.onSetCompanion}
          onRequestDelete={(character) => {
            setEditTarget(null)
            setDeleteTarget(character)
          }}
          onShowStats={(character) => {
            setEditTarget(null)
            setStatsTarget(character)
          }}
        />
      )}
      {statsTarget && <CharacterStatsDialog character={statsTarget} onClose={() => setStatsTarget(null)} />}
    </div>
  )
}

export default CharacterGrid
