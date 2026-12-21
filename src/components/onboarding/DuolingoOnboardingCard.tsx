import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, Compass, Sparkles, X } from 'lucide-react'

export type DuolingoOnboardingCardProps = {
  username: string | null
  hasAnyCheckIn: boolean
  todayMinutes: number
  goalMinutes: number
  scoreViewed: boolean
  checkedIn: boolean
  hasPracticeToday: boolean
  onOpenTuner: () => void
  onGoPractice: () => void
  onOpenChestOrSpirits: () => void
  onOpenTour?: () => void
}

function dismissStorageKey(username: string | null): string {
  return `lianjita.homeGuideDismissed.${username ?? 'guest'}`
}

function readDismissed(username: string | null): boolean {
  if (typeof window === 'undefined') return false
  try {
    return window.localStorage.getItem(dismissStorageKey(username)) === '1'
  } catch {
    return false
  }
}

export function useHomeOnboardingGuide(username: string | null, shouldDefaultOpen: boolean) {
  const [dismissed, setDismissed] = useState<boolean>(() => readDismissed(username))
  const [manualOpen, setManualOpen] = useState(false)

  useEffect(() => {
    setDismissed(readDismissed(username))
    setManualOpen(false)
  }, [username])

  const open = manualOpen || (!dismissed && shouldDefaultOpen)

  const dismiss = () => {
    setManualOpen(false)
    setDismissed(true)
    try {
      window.localStorage.setItem(dismissStorageKey(username), '1')
    } catch {
      /* Ignore storage quota errors */
    }
  }

  const reopen = () => {
    setManualOpen(true)
    setDismissed(false)
    try {
      window.localStorage.removeItem(dismissStorageKey(username))
    } catch {
      /* Ignore storage quota errors */
    }
  }

  return { open, dismiss, reopen }
}

export function DuolingoOnboardingCard({
  todayMinutes,
  goalMinutes,
  scoreViewed,
  checkedIn,
  hasPracticeToday,
  onOpenTuner,
  onGoPractice,
  onOpenChestOrSpirits,
  onOpenTour,
  onDismiss,
}: Omit<DuolingoOnboardingCardProps, 'username' | 'hasAnyCheckIn'> & {
  onDismiss: () => void
}) {
  const { i18n } = useTranslation()
  const english = i18n.language.startsWith('en')
  const copy = (zh: string, en: string) => (english ? en : zh)

  const step1Done = scoreViewed || hasPracticeToday || todayMinutes > 0 || checkedIn
  const step2Done = todayMinutes >= goalMinutes || checkedIn
  const step3Done = checkedIn

  return (
    <aside className="duo-onboard-card" aria-label={copy('新手三步引导', '3-Step Beginner Guide')}>
      <div className="duo-onboard-head">
        <div className="duo-onboard-title-wrap">
          <span className="duo-onboard-kicker">
            <Compass size={15} aria-hidden="true" />
            <span>{copy('新手引导 · 每日 3 步', 'STARTER GUIDE · 3 STEPS')}</span>
          </span>
          <p className="duo-onboard-sub">
            {copy(
              '点任意一步即可直达操作，每天练满小目标就能开宝箱集卡！',
              'Tap any step below to jump right in and unlock daily spirit cards!',
            )}
          </p>
        </div>

        <div className="duo-onboard-head-actions">
          {onOpenTour && (
            <button
              type="button"
              className="duo-onboard-tour-btn"
              aria-label={copy('打开分步玩法演示', 'Open interactive tour')}
              onClick={onOpenTour}
            >
              <Sparkles size={14} aria-hidden="true" />
              <span>{copy('演示', 'Tour')}</span>
            </button>
          )}
          <button
            type="button"
            className="duo-onboard-close-btn"
            aria-label={copy('收起新手引导', 'Dismiss starter guide')}
            title={copy('收起至顶部「新手引导」按钮', 'Collapse into Starter Guide pill')}
            onClick={onDismiss}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
      </div>

      <div className="duo-onboard-steps">
        <button
          type="button"
          className={`duo-onboard-step is-sky${step1Done ? ' is-done' : ''}`}
          aria-label={copy('第 1 步：先调音热身', 'Step 1: Tune & warm up')}
          onClick={onOpenTuner}
        >
          <span className="duo-onboard-step-num" aria-hidden="true">
            {step1Done ? <Check size={14} strokeWidth={3} /> : '1'}
          </span>
          <span className="duo-onboard-step-copy">
            <b>{copy('先调音热身', 'Tune Up')}</b>
            <small>{copy('听标准六弦音或测音准', 'Check 6 strings & beat')}</small>
          </span>
        </button>

        <button
          type="button"
          className={`duo-onboard-step is-green${step2Done ? ' is-done' : ''}`}
          aria-label={copy('第 2 步：跟曲谱计时弹奏', 'Step 2: Play with score & timer')}
          onClick={onGoPractice}
        >
          <span className="duo-onboard-step-num" aria-hidden="true">
            {step2Done ? <Check size={14} strokeWidth={3} /> : '2'}
          </span>
          <span className="duo-onboard-step-copy">
            <b>{copy('跟曲谱弹奏', 'Timed Play')}</b>
            <small>
              {copy(
                `点下方绿色「开始」圆环练满 ${goalMinutes} 分钟`,
                `Tap green START ring for ${goalMinutes}m`,
              )}
            </small>
          </span>
        </button>

        <button
          type="button"
          className={`duo-onboard-step is-gold${step3Done ? ' is-done' : ''}`}
          aria-label={copy('第 3 步：打卡开宝箱抽卡', 'Step 3: Check in & open chest')}
          onClick={onOpenChestOrSpirits}
        >
          <span className="duo-onboard-step-num" aria-hidden="true">
            {step3Done ? <Check size={14} strokeWidth={3} /> : '3'}
          </span>
          <span className="duo-onboard-step-copy">
            <b>{copy('打卡开宝箱', 'Open Chest')}</b>
            <small>{copy('开启黄金宝箱集 200 张精灵卡', 'Collect 200 spirit cards')}</small>
          </span>
        </button>
      </div>
    </aside>
  )
}
