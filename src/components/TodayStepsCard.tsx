/**
 * P13「今天的 3 步」首页顶卡:①看谱 2 分钟 ②练满每日目标 ③完成打卡。
 * - 看谱/热身帮助开始,但只有练满每日目标才能完成正式打卡(与现有口径一致);
 * - 三步不强制顺序,勾选态当天有效(看谱标记存本地 settings,时长/打卡来自真实记录);
 * - 全部完成给一句不夸张的角色鼓励(由 App 用 GuideLine 组合传入)。
 */

import { BookOpen, Check, Guitar, ListChecks, Stamp } from 'lucide-react'
import type { ReactNode } from 'react'

type TodayStepsCardProps = {
  /** 每日目标分钟(10/20/30,来自学员档案)。 */
  goalMinutes: number
  /** 今日已练分钟(已保存会话 + 未结束计时,实时)。 */
  practicedMinutes: number
  /** 今天是否已打开过曲谱查看器(本地当天标记)。 */
  scoreViewed: boolean
  /** 今天是否已打卡。 */
  checkedIn: boolean
  onGoScore: () => void
  onGoPractice: () => void
  /** 三步全部完成时的角色一句话庆祝(可选)。 */
  celebration?: ReactNode
}

function StepMark({ done }: { done: boolean }) {
  return <span className={`p13-step-mark${done ? ' is-done' : ''}`} aria-hidden="true">{done ? <Check size={14} /> : null}</span>
}

export function TodayStepsCard({ goalMinutes, practicedMinutes, scoreViewed, checkedIn, onGoScore, onGoPractice, celebration }: TodayStepsCardProps) {
  const practiceDone = practicedMinutes >= goalMinutes
  const allDone = scoreViewed && practiceDone && checkedIn
  return <section className="sd-panel p13-steps-card" aria-label="今天的 3 步">
    <div className="section-kicker"><ListChecks size={17} /><span>今天的 3 步</span>{allDone && <b className="p13-steps-done-chip">全部完成啦</b>}</div>
    <ol className="p13-steps-list">
      <li className={`p13-step${scoreViewed ? ' is-done' : ''}`}>
        <StepMark done={scoreViewed} />
        <span className="p13-step-text"><b>看谱 2 分钟</b><small>{scoreViewed ? '今天看过谱啦' : '打开曲谱查看器就算完成'}</small></span>
        {!scoreViewed && <button type="button" className="p13-step-action" onClick={onGoScore}><BookOpen size={14} />去看谱</button>}
      </li>
      <li className={`p13-step${practiceDone ? ' is-done' : ''}`}>
        <StepMark done={practiceDone} />
        <span className="p13-step-text"><b>练习 {goalMinutes} 分钟</b><small>已练 {Math.min(practicedMinutes, goalMinutes)} / {goalMinutes} 分钟</small></span>
        {!practiceDone && <button type="button" className="p13-step-action" onClick={onGoPractice}><Guitar size={14} />去练习</button>}
      </li>
      <li className={`p13-step${checkedIn ? ' is-done' : ''}`}>
        <StepMark done={checkedIn} />
        <span className="p13-step-text"><b>完成打卡</b><small>{checkedIn ? '今天已经记下啦' : practiceDone ? '练满啦，去练习页打卡' : '练满目标就能打卡'}</small></span>
        {!checkedIn && practiceDone && <button type="button" className="p13-step-action" onClick={onGoPractice}><Stamp size={14} />去打卡</button>}
      </li>
    </ol>
    {allDone && celebration}
  </section>
}
