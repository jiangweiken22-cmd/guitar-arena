/**
 * P3「更换曲谱」选择器(弹层):只列已有曲谱,点选即切换(只动 isCurrent 指针);
 * 删除当前曲谱被前端拦截——必须先用选择器切到别的谱;非当前谱两次点按确认删除。
 * 「上传新曲谱」是页面上的独立按钮,不混在选择器里。
 */

import { useState } from 'react'
import i18n from '../../i18n'
import { ChevronRight, Crown, X } from 'lucide-react'
import { AppDialog } from '../AppDialog'
import { usePracticeToolsText } from '../../i18n/practiceToolsResources'

/* 选择器缩略装饰图(无文字生成图):与练习页曲谱库同款木吉他插画 */
const PICKER_GUITAR_THUMB = './assets/generated/prop-guitar-playing-20260907.webp'

export type ScorePickerItem = {
  id: string
  title: string
  scoreKey?: string
  serverId?: string
  serverOnly?: boolean
  sourceFileName: string
  createdAt: string
  sourceKind?: 'image' | 'pdf' | null
  pageCount?: number | null
}

type ScorePickerProps<T extends ScorePickerItem> = {
  scores: T[]
  loading?: boolean
  error?: boolean
  onRetry?: () => void
  /** 当前曲谱的 scoreKey;用于标记「当前曲目」并拦截删除。 */
  currentScoreKey?: string
  onSelect: (score: T) => void
  onDelete: (score: T) => void
  onClose: () => void
}

export function ScorePicker<T extends ScorePickerItem>({ scores, loading = false, error = false, onRetry, currentScoreKey, onSelect, onDelete, onClose }: ScorePickerProps<T>) {
  const s = usePracticeToolsText()
  const english = (i18n.resolvedLanguage ?? i18n.language).startsWith('en')
  const loadingText = english ? 'Loading scores…' : '正在读取曲谱…'
  const errorText = english ? 'Could not load the score. Check your connection and try again.' : '曲谱暂时拉取失败，请检查网络后重试。'
  const retryText = english ? 'Retry' : '重试'
  const [confirmDeleteId, setConfirmDeleteId] = useState('')
  const [blockedMessage, setBlockedMessage] = useState(false)
  const isCurrent = (score: ScorePickerItem) => Boolean(currentScoreKey && score.scoreKey && score.scoreKey === currentScoreKey)

  const requestDelete = (score: T) => {
    if (isCurrent(score)) {
      // 硬性规则:删除当前曲谱前必须先用选择器切到别的谱
      setConfirmDeleteId('')
      setBlockedMessage(true)
      return
    }
    setBlockedMessage(false)
    if (confirmDeleteId !== score.id) { setConfirmDeleteId(score.id); return }
    setConfirmDeleteId('')
    onDelete(score)
  }

  return <AppDialog label={s('更换曲谱')} overlayClassName="score-picker-overlay" onClose={onClose}>
    <div className="score-picker-card" onClick={(event) => event.stopPropagation()}>
      <div className="score-picker-head">
        <b>{s('我的曲谱')}</b>
        <button type="button" className="score-picker-close" aria-label={s('关闭曲谱选择器')} onClick={onClose}><X size={18} /></button>
      </div>
      {blockedMessage && <p className="notice" role="status">{s('当前正在练这本谱子，请先切换到其他曲谱')}</p>}
      {loading && <p className="score-picker-empty" role="status">{loadingText}</p>}
      {!loading && error && <p className="notice" role="alert">
        {errorText}
        {onRetry && <button type="button" className="quiet" onClick={onRetry}>{retryText}</button>}
      </p>}
      {!loading && !error && scores.length === 0 && <p className="score-picker-empty">{s('还没有保存过曲谱。')}</p>}
      {scores.length > 0 && <ul className="score-picker-list">
            {scores.map((score) => {
              const current = isCurrent(score)
              return <li key={score.id} className={current ? 'is-current' : ''}>
                <button
                  type="button"
                  className="score-picker-item"
                  disabled={current}
                  aria-current={current ? 'true' : undefined}
                  onClick={() => { if (!current) onSelect(score) }}
                >
                  <img className="score-picker-thumb" src={PICKER_GUITAR_THUMB} alt="" aria-hidden="true" />
                  <span className="score-picker-info">
                    <b>{score.title}</b>
                    <small>{current ? <><Crown size={12} aria-hidden="true" />{s('当前曲目')}</> : `${score.sourceKind === 'pdf' ? 'PDF' : s('照片')} · ${score.createdAt.slice(0, 10)}`}{score.serverOnly ? s(' · 在云端，点开时下载') : ''}</small>
                  </span>
                  {!current && <ChevronRight size={17} aria-hidden="true" />}
                </button>
                <button
                  type="button"
                  className={`score-picker-delete${confirmDeleteId === score.id ? ' is-confirm' : ''}`}
                  aria-label={s('删除曲谱 {{title}}', { title: score.title })}
                  onClick={() => requestDelete(score)}
                >
                  {confirmDeleteId === score.id ? s('再点确认') : '✕'}
                </button>
              </li>
            })}
          </ul>}
    </div>
  </AppDialog>
}
