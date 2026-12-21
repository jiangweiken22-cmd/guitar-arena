import type { Progress } from '../domain/progress'

/**
 * 兼容旧调用点的学习旅程摘要。当前应用壳不再把它放进顶栏，
 * 连续练习和积分分别由对应业务卡承载，避免首屏堆叠状态胶囊。
 */
export function JourneyStats({ progress, variant = 'nav' }: { progress: Progress; variant?: 'nav' | 'strip' }) {
  return (
    <div className={`journey-stats journey-stats-${variant}`} aria-label="学习旅程">
      <span className="sd-chip journey-chip">
        {progress.streak > 0 ? `🔥 连续练习 ${progress.streak} 天` : '🌿 今天，先练一小段'}
      </span>
      <span className="sd-chip journey-chip journey-power-chip">✨ 积分 {progress.points}</span>
    </div>
  )
}
