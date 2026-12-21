/**
 * P13「欢迎回来」回归横幅:≥3 天未练时出现在首页首屏(Hero 之后、其他区块之前)。
 * 版式分段:上方文案区(两行内自然换行) → 下方独立行动行(辅助动作「开始 2 分钟轻量热身」
 * + 次级文字链「上次练的…接着练」) → 角色鼓励独占一行;
 * 交互按钮不与提示文字并排放同一行。
 * - 一键开始 2 分钟轻量热身(卡内倒计时,活动手指,不计入练习时长——诚实不冒充);
 * - 「上次练的《曲名》」直达练习页;
 * - 角色一句鼓励;不扣积分、不扣等级,没有任何惩罚文案。
 */

import { ChevronRight, HandHeart, Play } from 'lucide-react'
import { useEffect, useState, type ReactNode } from 'react'

const WARMUP_SECONDS = 120

type WelcomeBackCardProps = {
  daysAway: number
  lastPieceTitle?: string
  onGoPractice: () => void
  /** 角色鼓励一句(App 用 GuideLine 组合传入),在横幅内独占一行,不与按钮并排。 */
  encouragement?: ReactNode
}

function formatClock(totalSeconds: number) {
  const safe = Math.max(0, Math.floor(totalSeconds))
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`
}

export function WelcomeBackCard({ daysAway, lastPieceTitle, onGoPractice, encouragement }: WelcomeBackCardProps) {
  const [secondsLeft, setSecondsLeft] = useState<number | null>(null)
  useEffect(() => {
    if (secondsLeft === null || secondsLeft <= 0) return
    const timer = window.setInterval(() => setSecondsLeft((value) => (value === null ? null : Math.max(0, value - 1))), 1000)
    return () => window.clearInterval(timer)
  }, [secondsLeft !== null && secondsLeft > 0]) // eslint-disable-line react-hooks/exhaustive-deps

  const warmupDone = secondsLeft === 0
  return <section className="sd-panel p13-welcome-card p13-welcome-banner" aria-label="欢迎回来">
    <div className="p13-welcome-copy">
      <div className="section-kicker"><HandHeart size={17} /><span>欢迎回来</span></div>
      <p className="p13-welcome-text">{daysAway} 天没见啦，琴都想你了。不用急着练很久，先花 2 分钟让手指醒过来吧。</p>
    </div>
    <div className="p13-welcome-actions">
      {secondsLeft === null
        ? <button type="button" className="quiet p13-warmup-btn" onClick={() => setSecondsLeft(WARMUP_SECONDS)}><Play size={16} />开始 2 分钟轻量热身</button>
        : <p className="p13-warmup-timer" role="timer" aria-label="热身倒计时">
            {warmupDone ? '热身完成啦，手指醒啦！' : `热身中 · ${formatClock(secondsLeft)}`}
          </p>}
      {lastPieceTitle && <button type="button" className="text-button p13-welcome-resume" onClick={onGoPractice}>上次练的《{lastPieceTitle}》，接着练<ChevronRight size={14} aria-hidden="true" /></button>}
    </div>
    {encouragement}
  </section>
}
