/**
 * 宝箱开启 v2 全屏/底部抽屉体验(计划 §9 + §6 视觉总纲)。
 *
 * 状态机(服务端权威,本组件只做呈现与触发):
 *   locked(今日目标进度提示) → ready(可开) → opening(摇晃,可跳过)
 *   → revealed(开盖光效 + 积分/道具/卡牌/彩蛋展示) →「收下奖励」claim → claimed
 *
 * 硬规则:
 * - 五状态 Kimi 素材(closed/shaking/ajar/open/reward-reveal)缺失或未画完时,
 *   回退到 public/assets/generated/ 静态位图链(domain/assetLibrary.ts CHEST_STATE_BITMAPS)
 *   并如实说明「素材生成中」;绝不用代码绘制的假图冒充,也绝不伪造 ready 图;
 * - 动画可跳过(跳过直达 reveal),但 claim 必须用户亲手点「收下奖励」;
 * - prefers-reduced-motion:不做摇晃/飘浮,全部静态切换;
 * - 重复点击/刷新不重领:状态由服务端驱动,claim 按钮带 in-flight 锁 + 固定幂等键;
 * - 儿童安全文案:只有鼓励与好奇,没有批评、羞耻与压力;
 * - 移动端优先:底部抽屉停在底部导航之上,关闭按钮 44px 起,320px 无横向溢出。
 */

import { useEffect, useMemo, useState, type MouseEvent } from 'react'
import {
  ChevronRight,
  Gift,
  Layers,
  Lock,
  PartyPopper,
  Sparkles,
  Star,
  X,
} from 'lucide-react'

import { AppDialog } from '../AppDialog'
import { FEATURE_FLAGS } from '../../config/feature-flags'
import { CHEST_STATE_BITMAPS } from '../../domain/assetLibrary'
import type { ApiDeps } from '../../lib/api/practice'
import type {
  ChestAssetState,
  ChestAssetView,
  ChestCardRarity,
  ChestRewardBundle,
  ChestV2ActionView,
  ChestV2State,
} from '../../lib/api/chests'
import { useChestV2 } from './useChestV2'
import './chest.css'

export type ChestGoalProgress = {
  /** 今日已练秒数(宿主权威值,组件不自己推算)。 */
  todaySeconds: number
  goalMinutes: number
}

export type ChestExperienceProps = {
  open: boolean
  onClose: () => void
  /** locked 态展示「今日目标进度」;缺省时只显示通用解锁提示。 */
  goalProgress?: ChestGoalProgress | null
  /** locked 态「去练习」按钮回调;缺省时等同于关闭。 */
  onGoPractice?: () => void
  /** 收下奖励(claim 完成)后回调,宿主可刷新积分/背包展示。 */
  onClaimed?: (view: ChestV2ActionView) => void
  date?: string
  /** 测试与特殊场景可缩短摇晃时长;reduced-motion 恒为 0。 */
  timings?: { openingMs?: number }
  deps?: ApiDeps
}

/* ── 文案与映射(纯函数,便于测试与审阅) ── */

export const CHEST_RARITY_LABELS: Record<ChestCardRarity, string> = {
  common: '普通',
  rare: '稀有',
  special: '闪耀',
}

function visualPhaseOf(state: ChestV2State, busy: string | null): ChestAssetState {
  if (state === 'opening') return busy === 'reveal' ? 'ajar' : 'shaking'
  if (state === 'revealed') return 'reward-reveal'
  if (state === 'claimed') return 'open'
  return 'closed'
}

/** 素材未画完时的诚实小注;静态位图兜底是正式降级视觉,missing 不额外说明。 */
function assetNote(asset: ChestAssetView | undefined): string | null {
  if (!asset) return null
  if (asset.status === 'queued' || asset.status === 'generating') return '专属宝箱素材还在绘制中'
  if (asset.status === 'failed') return '专属素材稍后再画，标准宝箱一样能开'
  return null
}

/* ── 宝箱视觉:素材 ready 用 Kimi 图,否则静态位图回退链(CHEST_STATE_BITMAPS) ── */

export function ChestFigure({
  phase,
  asset,
  size = 'large',
}: {
  phase: ChestAssetState
  asset?: ChestAssetView
  size?: 'large' | 'small'
}) {
  /* 回退链:服务端 ready 图优先,随后是该阶段静态位图链(20261001 原型批次 → 并存期
     20260916/20260907 批次 → 已存在通用位图);onError 逐级前进,加载失败绝不硬撑破图,
     也绝不回退到代码绘制的假图。 */
  const chain = useMemo<readonly string[]>(() => {
    const serverPath = asset?.status === 'ready' && asset.assetPath ? [asset.assetPath] : []
    return [...serverPath, ...CHEST_STATE_BITMAPS[phase]]
  }, [phase, asset])
  const chainKey = chain.join('|')
  const [failedCount, setFailedCount] = useState(0)
  const [previousChainKey, setPreviousChainKey] = useState(chainKey)
  if (previousChainKey !== chainKey) {
    setPreviousChainKey(chainKey)
    setFailedCount(0)
  }
  const safeIndex = Math.min(failedCount, chain.length - 1)
  const serverFirst = Boolean(asset?.status === 'ready' && asset.assetPath)
  const note = assetNote(asset)
  return (
    <div className={`chest-figure-wrap chest-figure-wrap--${size}`}>
      <img
        className={`chest-figure-asset chest-figure-asset--${phase}`}
        src={chain[safeIndex]}
        alt=""
        data-visual={serverFirst && safeIndex === 0 ? 'asset' : 'fallback'}
        onError={() => setFailedCount((count) => count + 1)}
      />
      {note ? <p className="chest-asset-note">{note}</p> : null}
    </div>
  )
}

function RarityChip({ rarity }: { rarity: ChestCardRarity }) {
  return <span className={`chest-chip chest-chip--${rarity}`}>{CHEST_RARITY_LABELS[rarity]}</span>
}

/* ── 「未揭晓」:ready/opening 阶段贴在宝箱视觉内的奖励悬念条 ── */

/** 当前奖池只有积分、道具和彩蛋，悬念条与服务端实际能力一致。 */
const CHEST_MYSTERY_SLOTS = [
  { key: 'points', label: '积分', Icon: Star },
  { key: 'item', label: '道具', Icon: Gift },
  { key: 'egg', label: '彩蛋', Icon: Sparkles },
] as const

/** 磨砂小条叠在宝箱视觉下缘，统一「未揭晓」。 */
export function ChestMysteryStrip() {
  return (
    <div className="chest-mystery" aria-label="宝箱里的奖励还未揭晓">
      {CHEST_MYSTERY_SLOTS.map(({ key, label, Icon }) => (
        <span key={key} className={`chest-mystery__slot chest-mystery__slot--${key}`}>
          <Icon size={12} aria-hidden="true" />
          <span className="chest-mystery__name">{label}</span>
          <span className="chest-mystery__veil">未揭晓</span>
        </span>
      ))}
    </div>
  )
}

/** revealed/claimed 共用的奖励清单:积分 + 道具 + 卡牌 + 彩蛋,带稀有度与获得方式。 */
export function ChestRewardList({ reward }: { reward: ChestRewardBundle }) {
  const outcome = reward.outcome
  /* 获得方式如实标注(计划 §9「小惊喜卡注明获得方式」):宝箱奖池随机抽取,source 由服务端给出。 */
  const sourceNote = `${reward.source || '每日宝箱'} · 随机掉落`
  return (
    <ul className="chest-rewards" aria-label="宝箱奖励清单">
      {reward.points ? (
        <li className="chest-reward chest-reward--points">
          <Star size={18} aria-hidden="true" />
          <span className="chest-reward__main">
            <span className="chest-reward__name">+{reward.points.amount} 积分</span>
            <span className="chest-reward__source">{sourceNote}</span>
          </span>
          <span className="chest-chip chest-chip--points">星星积分</span>
        </li>
      ) : null}
      {reward.item ? (
        <li className="chest-reward chest-reward--item">
          <Gift size={18} aria-hidden="true" />
          <span className="chest-reward__main">
            <span className="chest-reward__name">{reward.item.name}</span>
            <span className="chest-reward__source">{sourceNote}</span>
          </span>
          {outcome && !outcome.itemGranted && outcome.itemDuplicatePoints > 0 ? (
            <span className="chest-chip chest-chip--dup">已拥有 · 折成 +{outcome.itemDuplicatePoints} 积分</span>
          ) : (
            <span className="chest-chip chest-chip--item">新道具</span>
          )}
        </li>
      ) : null}
      {reward.card && reward.card.spec?.type !== 'comic' && outcome?.cardStatus !== 'retired' ? (
        <li className={`chest-reward chest-reward--card chest-reward--${reward.card.rarity}`}>
          <Layers size={18} aria-hidden="true" />
          <span className="chest-reward__main">
            <span className="chest-reward__name">{reward.card.spec?.title ?? '神秘卡牌'}</span>
            <span className="chest-reward__source">{sourceNote}</span>
          </span>
          <RarityChip rarity={reward.card.rarity} />
          {outcome?.cardStatus === 'duplicate' ? (
            <span className="chest-chip chest-chip--dup">重复 · 折成 +{outcome.cardCompensationPoints} 积分</span>
          ) : null}
          {outcome?.cardStatus === 'unavailable' ? (
            <span className="chest-chip chest-chip--muted">暂未入账</span>
          ) : null}
        </li>
      ) : null}
      {reward.egg ? (
        <li className="chest-reward chest-reward--egg">
          <Sparkles size={18} aria-hidden="true" />
          {reward.egg.exhausted ? (
            <>
              <span className="chest-reward__main">
                <span className="chest-reward__name">彩蛋已经集齐啦</span>
                <span className="chest-reward__source">{sourceNote}</span>
              </span>
              <span className="chest-chip chest-chip--dup">折成 +{reward.egg.compensationPoints ?? 15} 积分</span>
            </>
          ) : (
            <>
              <span className="chest-reward__main">
                <span className="chest-reward__name">{reward.egg.name}</span>
                <span className="chest-reward__source">{sourceNote}</span>
              </span>
              <span className="chest-chip chest-chip--rare">彩蛋 · 稀有</span>
              {outcome && !outcome.eggGranted && outcome.eggDuplicatePoints > 0 ? (
                <span className="chest-chip chest-chip--dup">折成 +{outcome.eggDuplicatePoints} 积分</span>
              ) : null}
            </>
          )}
        </li>
      ) : null}
    </ul>
  )
}

/* ── 主组件:底部抽屉/全屏开箱体 ── */

export function ChestExperience({
  open,
  onClose,
  goalProgress = null,
  onGoPractice,
  onClaimed,
  date,
  timings,
  deps,
}: ChestExperienceProps) {
  const enabled = FEATURE_FLAGS['chest-opening-v2']
  const chest = useChestV2({ active: open && enabled, date, timings, deps, onClaimed })
  const { view, status, error, busy } = chest

  const phase = view ? visualPhaseOf(view.state, busy) : 'closed'
  const phaseAsset = useMemo(
    () => view?.assets.find((asset) => asset.state === phase),
    [view, phase],
  )

  if (!enabled || !open) return null

  const state = view?.state ?? null
  const claimed = state === 'claimed'
  const goalMinutes = goalProgress?.goalMinutes ?? null
  const goalReachedMinutes = goalProgress ? Math.floor(goalProgress.todaySeconds / 60) : null
  const goalPercent = goalProgress && goalMinutes
    ? Math.min(100, Math.round((goalProgress.todaySeconds / (goalMinutes * 60)) * 100))
    : null

  return (
    <AppDialog label="每日宝箱" overlayClassName="chest-overlay" onClose={onClose}>
      <div className="chest-sheet" role="document" onClick={(event: MouseEvent) => event.stopPropagation()}>
        <header className="chest-sheet__header">
          <h2 className="chest-sheet__title">每日宝箱</h2>
          <button type="button" className="chest-close" aria-label="关闭" onClick={onClose}>
            <X size={20} aria-hidden="true" />
          </button>
        </header>

        <div className="chest-stage" aria-live="polite">
          {status === 'loading' ? (
            <div className="chest-section">
              <ChestFigure phase="closed" asset={phaseAsset} />
              <p className="chest-note">正在轻轻打开宝箱的门…</p>
            </div>
          ) : null}

          {status === 'error' && !view ? (
            <div className="chest-section">
              <ChestFigure phase="closed" asset={phaseAsset} />
              <h3 className="chest-headline">宝箱暂时没连上</h3>
              <p className="chest-note">{error ?? '网络好像开小差了，检查一下再试试'}</p>
              <button type="button" className="chest-btn chest-btn--primary" onClick={() => void chest.refresh()}>
                再试一次
              </button>
            </div>
          ) : null}

          {view && state === 'locked' ? (
            <div className="chest-section">
              <span className="chest-lock-badge"><Lock size={14} aria-hidden="true" />未解锁</span>
              <ChestFigure phase={phase} asset={phaseAsset} />
              <h3 className="chest-headline">宝箱在等你今天的琴声</h3>
              <p className="chest-note">完成今日练习目标并打卡后，宝箱就会轻轻解锁。</p>
              {goalProgress && goalMinutes ? (
                <div className="chest-goal" aria-label={`今日目标进度：已练 ${goalReachedMinutes} 分钟，目标 ${goalMinutes} 分钟`}>
                  <div className="chest-goal__track">
                    <span className="chest-goal__bar" style={{ width: `${goalPercent}%` }} />
                  </div>
                  <p className="chest-goal__text">今日已练 {goalReachedMinutes} / {goalMinutes} 分钟</p>
                </div>
              ) : null}
              <button
                type="button"
                className="chest-btn chest-btn--primary"
                onClick={() => (onGoPractice ? onGoPractice() : onClose())}
              >
                去练习 <ChevronRight size={16} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          {view && state === 'ready' ? (
            <div className="chest-section">
              <div className="chest-visual">
                <ChestFigure phase={phase} asset={phaseAsset} />
                <ChestMysteryStrip />
              </div>
              <h3 className="chest-headline">今日宝箱已解锁！</h3>
              <p className="chest-note">今天的认真练习，都值得一点小惊喜。</p>
              <button
                type="button"
                className="chest-btn chest-btn--primary"
                disabled={busy !== null}
                onClick={() => void chest.begin()}
              >
                {busy === 'begin' ? '正在打开…' : '开启宝箱'}
              </button>
            </div>
          ) : null}

          {view && state === 'opening' ? (
            <div className="chest-section">
              <div className="chest-visual">
                <ChestFigure phase={phase} asset={phaseAsset} />
                <ChestMysteryStrip />
              </div>
              <h3 className="chest-headline">听，宝箱在轻轻摇晃…</h3>
              {error ? (
                <>
                  <p className="chest-note">{error}</p>
                  <button type="button" className="chest-btn chest-btn--primary" onClick={() => chest.skipOpening()}>
                    再试一次
                  </button>
                </>
              ) : (
                <button type="button" className="chest-btn chest-btn--ghost" onClick={() => chest.skipOpening()}>
                  跳过动画
                </button>
              )}
            </div>
          ) : null}

          {view && state === 'revealed' && view.reward ? (
            <div className="chest-section">
              <ChestFigure phase={phase} asset={phaseAsset} />
              <h3 className="chest-headline">哇，宝箱打开啦！</h3>
              {view.characterSnapshot ? (
                <p className="chest-note">{view.characterSnapshot.name} 为你鼓掌：今天的练习真闪亮。</p>
              ) : null}
              <ChestRewardList reward={view.reward} />
              {error ? <p className="chest-note">{error}</p> : null}
              <button
                type="button"
                className="chest-btn chest-btn--primary"
                disabled={busy !== null}
                onClick={() => void chest.claim()}
              >
                {busy === 'claim' ? '正在收进背包…' : '收下奖励'}
              </button>
              <p className="chest-hint">点一下才会真正收进积分和背包哦</p>
            </div>
          ) : null}

          {view && claimed ? (
            <div className="chest-section">
              <span className="chest-claim-badge"><PartyPopper size={14} aria-hidden="true" />已领取</span>
              <ChestFigure phase={phase} asset={phaseAsset} />
              <h3 className="chest-headline">奖励已收好！</h3>
              {view.reward?.outcome ? (
                <p className="chest-claimed-points">
                  <Star size={16} aria-hidden="true" /> 今日共进账 +{view.reward.outcome.pointsCredited} 积分
                </p>
              ) : (
                <p className="chest-note">今天的奖励已经安全入账。</p>
              )}
              {view.reward ? <ChestRewardList reward={view.reward} /> : null}
              <button type="button" className="chest-btn chest-btn--primary" onClick={onClose}>
                收下啦
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </AppDialog>
  )
}

export default ChestExperience
