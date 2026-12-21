/**
 * P13「连续练习区」:连续天数、本周分钟、本月个人最佳(月内单日最高分钟)+ 连续保护状态。
 * 文案纪律:全部鼓励式——保护用掉/断签都不惩罚,不清空任何成长数据;
 * 保护不可购买、不可叠加,消耗后连续打卡满 7 天自动回到手里。
 */

import { Flame, ShieldCheck, ShieldOff } from 'lucide-react'

type StreakPanelProps = {
  streak: number
  /** 连续是否仍然有效(断签时给出鼓励文案,不惩罚)。 */
  alive: boolean
  weekMinutes: number
  /** 本月个人最佳:月内单日最高分钟;无记录为 null(诚实显示)。 */
  monthBest: { date: string; minutes: number } | null
  shieldAvailable: boolean
  /** 这次消耗保住的漏签日;保护在手为 null。 */
  shieldActiveGap: string | null
  /** 恢复进度:消耗后已连续打卡天数(0–7)。 */
  recoveryCheckIns: number
  recoveryDays: number
}

function gapLabel(date: string): string {
  return `${Number(date.slice(5, 7))} 月 ${Number(date.slice(8))} 日`
}

export function StreakPanel({ streak, alive, weekMinutes, monthBest, shieldAvailable, shieldActiveGap, recoveryCheckIns, recoveryDays }: StreakPanelProps) {
  return <section className="sd-panel p13-streak-panel" aria-label="连续练习">
    <div className="section-kicker"><Flame size={17} /><span>连续练习</span></div>
    <div className="p13-streak-grid">
      <p><small>连续天数</small><b>{streak} 天</b></p>
      <p><small>本周分钟</small><b>{weekMinutes} 分钟</b></p>
      <p><small>本月个人最佳</small><b>{monthBest ? `${monthBest.minutes} 分钟` : '还没有'}</b>{monthBest && <small>{gapLabel(monthBest.date)} 那天</small>}</p>
    </div>
    {alive
      ? <p className={`p13-shield-note${shieldAvailable ? ' is-available' : ' is-spent'}`}>
          {shieldAvailable
            ? <><ShieldCheck size={15} />连续保护在手里：哪天漏打一天，它会帮你保住连续。</>
            : <><ShieldOff size={15} />连续保护已用掉（保住了 {shieldActiveGap ? gapLabel(shieldActiveGap) : '漏签那天'}），明天继续练就能重新开始攒（已攒 {recoveryCheckIns} / {recoveryDays} 天）。</>}
        </p>
      : <p className="p13-shield-note is-encourage"><Flame size={15} />连续先休息一下——之前练过的每一天都还在哦。今天练一小段，就是新的第 1 天！</p>}
  </section>
}
