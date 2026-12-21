/**
 * P13「每周小演出」卡:达成周目标(本周打卡次数 ≥ 周目标)后出现在首页。
 * 角色登台短动画(CSS 180–300ms 多段;reduced-motion 由全局媒体查询压成静态)、
 * 本周分钟数、「生成我的演出海报」按钮(跳海报页并带上演出主题预选),
 * 保存/分享在海报页完成。
 */

import { PartyPopper, Sparkles } from 'lucide-react'

type WeeklyShowCardProps = {
  weekMinutes: number
  weeklyCount: number
  weeklyGoal: number
  avatarAsset: string
  avatarName: string
  onMakePoster: () => void
}

export function WeeklyShowCard({ weekMinutes, weeklyCount, weeklyGoal, avatarAsset, avatarName, onMakePoster }: WeeklyShowCardProps) {
  return <section className="sd-panel p13-show-card" aria-label="本周小演出">
    <div className="section-kicker"><PartyPopper size={17} /><span>本周小演出</span></div>
    <div className="p13-show-stage">
      <span className="p13-show-spotlight" aria-hidden="true" />
      <img className="p13-show-avatar" src={avatarAsset} alt={`${avatarName}登台演出`} />
      <span className="p13-show-platform" aria-hidden="true" />
    </div>
    <p className="p13-show-text">这周打卡 {weeklyCount} / {weeklyGoal} 次，练了 <b>{weekMinutes} 分钟</b>——{avatarName}为你登台鼓掌！</p>
    <button type="button" className="primary wide" onClick={onMakePoster}><Sparkles size={16} />生成我的演出海报</button>
    <p className="p13-show-note"><small>海报页里可以保存或分享给家人朋友。</small></p>
  </section>
}
