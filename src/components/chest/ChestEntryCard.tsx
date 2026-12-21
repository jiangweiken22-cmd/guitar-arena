/**
 * 宝箱 v2 入口卡(计划 §9:首页/奖励页入口)。
 *
 * 建议挂载点:「奖励」Tab 顶部卡片区;「首页」今日任务区亦可放同一张卡。
 * - 点击卡片打开 <ChestExperience /> 抽屉;关闭后自动刷新一次服务端视图;
 * - 状态文案如实反映服务端:locked 提示今日目标进度,ready 邀请开启,
 *   opening/revealed 提醒「奖励还没收下」,claimed 显示已领取;
 * - 特性开关 chest-opening-v2 关闭时整张卡不渲染(宿主可回退旧入口);
 * - 卡片本体是 <button>,整卡可点,最小高度 56px,移动端友好。
 */

import { useState } from 'react'
import { ChevronRight } from 'lucide-react'

import { FEATURE_FLAGS } from '../../config/feature-flags'
import type { ApiDeps } from '../../lib/api/practice'
import type { ChestV2ActionView, ChestV2State } from '../../lib/api/chests'
import { useChestV2 } from './useChestV2'
import { ChestExperience, ChestFigure, type ChestGoalProgress } from './ChestExperience'
import './chest.css'

export type ChestEntryCardProps = {
  goalProgress?: ChestGoalProgress | null
  onGoPractice?: () => void
  onClaimed?: (view: ChestV2ActionView) => void
  date?: string
  deps?: ApiDeps
}

export function chestEntryCopy(state: ChestV2State | null, status: 'loading' | 'ready' | 'error'): { title: string; note: string } {
  if (status === 'loading') return { title: '每日宝箱', note: '宝箱状态加载中…' }
  if (status === 'error' || !state) return { title: '每日宝箱', note: '宝箱没连上，点我重试' }
  switch (state) {
    case 'locked':
      return { title: '每日宝箱', note: '完成今日练习目标后解锁' }
    case 'ready':
      return { title: '今日宝箱已解锁', note: '点击开启今天的小惊喜' }
    case 'opening':
    case 'revealed':
      return { title: '宝箱开到一半', note: '奖励还没收下，点我继续' }
    default:
      return { title: '今日宝箱已领取', note: '明天完成目标再来开新的' }
  }
}

export function ChestEntryCard({ goalProgress = null, onGoPractice, onClaimed, date, deps }: ChestEntryCardProps) {
  const enabled = FEATURE_FLAGS['chest-opening-v2']
  const [open, setOpen] = useState(false)
  const chest = useChestV2({ active: enabled, date, deps, onClaimed })
  if (!enabled) return null

  const state = chest.view?.state ?? null
  const copy = chestEntryCopy(state, chest.status)
  const figurePhase = state === 'claimed' ? 'open'
    : state === 'revealed' ? 'reward-reveal'
      : 'closed'
  const figureAsset = chest.view?.assets.find((asset) => asset.state === figurePhase)
  const progress = state === 'locked' && goalProgress && goalProgress.goalMinutes > 0
    ? Math.min(100, Math.round((goalProgress.todaySeconds / (goalProgress.goalMinutes * 60)) * 100))
    : null

  const handleClick = () => {
    if (chest.status === 'error') {
      void chest.refresh()
      return
    }
    setOpen(true)
  }

  return (
    <>
      <button type="button" className="chest-entry" onClick={handleClick} aria-label={`${copy.title}：${copy.note}`}>
        <ChestFigure phase={figurePhase} asset={figureAsset} size="small" />
        <span className="chest-entry__text">
          <span className="chest-entry__title">
            {copy.title}
            <ChevronRight size={17} aria-hidden="true" className="chest-entry__chevron" />
          </span>
          <span className="chest-entry__note">{copy.note}</span>
          {progress !== null && progress > 0 ? (
            <span className="chest-entry__track" aria-hidden="true">
              <span className="chest-entry__bar" style={{ width: `${progress}%` }} />
            </span>
          ) : null}
        </span>
      </button>
      <ChestExperience
        open={open}
        onClose={() => {
          setOpen(false)
          void chest.refresh() // 关抽屉后对齐服务端(可能刚领完)
        }}
        goalProgress={goalProgress}
        onGoPractice={onGoPractice}
        onClaimed={onClaimed}
        date={date}
        deps={deps}
      />
    </>
  )
}

export default ChestEntryCard
