import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { X } from 'lucide-react'
import { AppDialog } from './AppDialog'
import './CoachTour.css'

export function CoachTour({
  open,
  onClose,
  onNavigate,
  onOpenTuner,
  protagonistName,
  protagonistAsset,
}: {
  open: boolean
  onClose: () => void
  onNavigate: (view: 'practice' | 'video' | 'spiritCards') => void
  onOpenTuner?: () => void
  protagonistName: string
  protagonistAsset: string
}) {
  const { i18n } = useTranslation()
  const english = i18n.language.startsWith('en')
  const copy = (zh: string, en: string) => (english ? en : zh)
  const [step, setStep] = useState(0)

  useEffect(() => {
    if (open) setStep(0)
  }, [open])

  if (!open) return null

  const steps = [
    {
      badge: copy('第 1 步 · 调音热身', 'STEP 1 · TUNE UP'),
      title: copy('先调音热身，校准六根琴弦', 'Tune Your 6 Strings First'),
      text: copy(
        '点击首页横幅上的「调音·节拍」，可以随时听标准六弦音（E2–E4）、用本机麦克风测音准，或打开节拍器找稳律动。',
        'Tap "Tuner & Beat" on the green banner to hear reference strings, check pitch accuracy, or start the metronome.',
      ),
      actionLabel: onOpenTuner ? copy('试试调音·节拍', 'Open Tuner & Beat') : copy('去选曲看谱', 'Open Practice Studio'),
      runAction: () => {
        onClose()
        if (onOpenTuner) onOpenTuner()
        else onNavigate('practice')
      },
    },
    {
      badge: copy('第 2 步 · 看谱计时', 'STEP 2 · PRACTICE STUDIO'),
      title: copy('跟曲谱专注计时弹奏', 'Play Along with Sheet Music & Timer'),
      text: copy(
        '点击学习路径中央发光的绿色「开始」圆环进入练习室：左侧高清大谱面支持缩放翻页，右侧一键开始计时，练满今日小目标即可点亮连胜！',
        'Tap the glowing green START puck to enter the 2-column Guitar Studio: wide sheet music on the left, timer & beat controls on the right.',
      ),
      actionLabel: copy('进入练习室', 'Go to Practice Studio'),
      runAction: () => {
        onClose()
        onNavigate('practice')
      },
    },
    {
      badge: copy('第 3 步 · 开箱抽卡', 'STEP 3 · DAILY CHEST & CARDS'),
      title: copy('打卡开启黄金宝箱，收集 200 张精灵卡', 'Claim Golden Chests & 200 Spirit Cards'),
      text: copy(
        '完成今日打卡后即可开启每日黄金宝箱，必得积分或绘本精灵卡！还能上传弹奏视频请老师在线点评指导。',
        'Check in after reaching your daily goal to open the golden chest, collect 200 illustrated Spirit Cards, or upload a video for teacher feedback.',
      ),
      actionLabel: copy('查看精灵卡图鉴', 'Browse Spirit Cards'),
      runAction: () => {
        onClose()
        onNavigate('spiritCards')
      },
    },
  ]

  const current = steps[step]

  return (
    <AppDialog
      label={copy('新手玩法引导', 'Beginner Guide')}
      onClose={onClose}
      overlayClassName="duo-coach-tour-overlay"
    >
      <div
        className="coach-tour duo-coach-tour-card"
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="quiet coach-tour-close duo-coach-tour-close"
          onClick={onClose}
          aria-label={copy('关闭玩法引导', 'Close guide')}
        >
          <X size={18} aria-hidden="true" />
        </button>

        <div className="duo-coach-tour-hero">
          {protagonistAsset && (
            <img
              className="duo-coach-tour-avatar"
              src={protagonistAsset}
              alt={copy(`${protagonistName}带你认识练琴玩法`, `${protagonistName} starter guide`)}
            />
          )}
          <div className="duo-coach-tour-speech">
            <span className="coach-tour-kicker">{current.badge}</span>
            <h2 id="coach-tour-title">{current.title}</h2>
          </div>
        </div>

        <p className="duo-coach-tour-body">{current.text}</p>

        <div
          className="coach-tour-dots duo-coach-tour-dots"
          aria-label={copy(`玩法引导第 ${step + 1} 步，共 3 步`, `Step ${step + 1} of 3`)}
        >
          {steps.map((item, index) => (
            <span key={item.title} className={index === step ? 'is-current' : ''} />
          ))}
        </div>

        <div className="coach-tour-actions duo-coach-tour-actions">
          {step > 0 && (
            <button type="button" className="duo-coach-btn-outline" onClick={() => setStep(step - 1)}>
              {copy('上一步', 'Back')}
            </button>
          )}
          <button type="button" className="duo-coach-btn-outline is-blue" onClick={current.runAction}>
            {current.actionLabel}
          </button>
          <button
            type="button"
            className="coach-tour-next duo-coach-btn-green"
            onClick={() => (step < steps.length - 1 ? setStep(step + 1) : onClose())}
          >
            {step < steps.length - 1 ? copy('下一步', 'Next') : copy('开始闯关！', 'Let’s Play!')}
          </button>
        </div>
      </div>
    </AppDialog>
  )
}
