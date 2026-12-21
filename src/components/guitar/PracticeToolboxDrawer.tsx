import { useEffect, useState } from 'react'
import { Guitar, Music2, Sparkles, X } from 'lucide-react'
import { AppDialog } from '../AppDialog'
import type { MetronomeVoicePack } from '../../lib/api/metronomeVoicePacks'
import type { MetronomeController } from '../../lib/audio/metronome'
import type { GuitarTunerController } from '../../lib/audio/tuner'
import { unlockGuitarAudio } from '../../lib/guitarAudio'
import { GuitarTuner } from './GuitarTuner'
import { MetronomeWidget } from './MetronomeWidget'

export type PracticeToolboxTab = 'metronome' | 'tuner'

export type PracticeToolboxDrawerProps = {
  open?: boolean
  defaultTab?: PracticeToolboxTab
  activeTab?: PracticeToolboxTab
  onTabChange?: (tab: PracticeToolboxTab) => void
  onClose: () => void
  onOpenSoundLab?: () => void
  username?: string
  tunerController?: GuitarTunerController
  metronomeController?: MetronomeController
  loadVoicePacks?: () => Promise<MetronomeVoicePack[]>
}

export function PracticeToolboxDrawer({
  open = true,
  defaultTab = 'metronome',
  activeTab: controlledTab,
  onTabChange,
  onClose,
  onOpenSoundLab,
  username,
  tunerController,
  metronomeController,
  loadVoicePacks,
}: PracticeToolboxDrawerProps) {
  const [internalTab, setInternalTab] = useState<PracticeToolboxTab>(defaultTab)

  useEffect(() => {
    if (open) {
      setInternalTab(defaultTab)
    }
  }, [open, defaultTab])

  if (!open) return null

  const currentTab = controlledTab ?? internalTab

  const selectTab = (nextTab: PracticeToolboxTab) => {
    if (controlledTab === undefined) {
      setInternalTab(nextTab)
    }
    onTabChange?.(nextTab)
  }

  const handleOpenSoundLab = () => {
    if (!onOpenSoundLab) return
    unlockGuitarAudio()
    onOpenSoundLab()
  }

  return (
    <AppDialog label="练琴工具箱" onClose={onClose} overlayClassName="duo-toolbox-overlay">
      <div
        className="duo-toolbox-sheet"
        onClick={(event) => {
          event.stopPropagation()
        }}
      >
        <div className="duo-toolbox-grabber" aria-hidden="true" />

        <div className="duo-toolbox-header">
          <h2 className="duo-toolbox-title">练琴工具箱</h2>
          <button
            type="button"
            className="duo-toolbox-close"
            aria-label="关闭工具箱"
            onClick={onClose}
          >
            <X size={20} aria-hidden="true" />
          </button>
        </div>

        <div className="duo-toolbox-tabs" role="tablist" aria-label="工具切换">
          <button
            type="button"
            role="tab"
            aria-selected={currentTab === 'metronome'}
            className={`duo-toolbox-tab${currentTab === 'metronome' ? ' is-active' : ''}`}
            onClick={() => selectTab('metronome')}
          >
            <Music2 size={18} aria-hidden="true" />
            节拍器
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={currentTab === 'tuner'}
            className={`duo-toolbox-tab${currentTab === 'tuner' ? ' is-active' : ''}`}
            onClick={() => selectTab('tuner')}
          >
            <Guitar size={18} aria-hidden="true" />
            调音器
          </button>
        </div>

        <div className="duo-toolbox-body">
          {currentTab === 'metronome' ? (
            <MetronomeWidget
              username={username}
              controller={metronomeController}
              loadVoicePacks={loadVoicePacks}
            />
          ) : (
            <GuitarTuner controller={tunerController} />
          )}

          {onOpenSoundLab && (
            <button
              type="button"
              className="duo-toolbox-lab-btn"
              onClick={handleOpenSoundLab}
            >
              <Sparkles size={17} aria-hidden="true" />
              吉他声音实验室
            </button>
          )}
        </div>
      </div>
    </AppDialog>
  )
}
