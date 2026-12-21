/**
 * P13「个人最佳」区块(成长页):最长连续天数、单周最高分钟、本曲最快熟悉时间、
 * 本曲练习次数、技能成长数量。全部来自真实打卡与练习记录;
 * 缺数据诚实显示「还没有」。不设置公开排名,避免初学者挫败。
 */

import { Award } from 'lucide-react'
import type { PersonalBests } from '../domain/engagement'

export function PersonalBestPanel({ bests }: { bests: PersonalBests }) {
  return <section className="sd-panel p13-bests-panel" aria-label="个人最佳">
    <div className="section-kicker"><Award size={17} /><span>个人最佳</span></div>
    <div className="p13-bests-grid">
      <p><small>最长连续天数</small><b>{bests.longestStreakDays > 0 ? `${bests.longestStreakDays} 天` : '还没有'}</b></p>
      <p><small>单周最高分钟</small><b>{bests.bestWeekMinutes !== null ? `${bests.bestWeekMinutes} 分钟` : '还没有'}</b></p>
      <p><small>本曲最快熟悉时间</small><b>{bests.pieceFamiliarDays !== null ? `${bests.pieceFamiliarDays} 天` : '还没有'}</b></p>
      <p><small>本曲练习次数</small><b>{bests.piecePracticeCount > 0 ? `${bests.piecePracticeCount} 次` : '还没有'}</b></p>
      <p><small>技能成长数量</small><b>{bests.skillGrowthCount > 0 ? `${bests.skillGrowthCount} 个` : '还没有'}</b></p>
    </div>
    <p className="p13-bests-note"><small>只和自己的昨天比。每一项都是真实练出来的,谁也拿不走。</small></p>
  </section>
}
