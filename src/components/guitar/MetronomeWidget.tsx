import { useEffect, useRef, useState } from 'react'
import { Music2, Pause, Play, Volume2, VolumeX } from 'lucide-react'
import { currentSessionUsername } from '../../domain/accounts'
import { fetchMetronomeVoicePacks, type MetronomeVoicePack } from '../../lib/api/metronomeVoicePacks'
import { MetronomeController, type MetronomeState } from '../../lib/audio/metronome'

const DEFAULT_METRONOME_STATE: MetronomeState = {
  bpm: 100,
  beatsPerBar: 4,
  volume: 0.7,
  playing: false,
  beat: 0,
  resumeRequired: false,
  voicePackId: null,
  voiceStatus: 'standard',
}

const METER_OPTIONS: readonly (2 | 3 | 4)[] = [2, 3, 4]

export type MetronomeWidgetProps = {
  username?: string
  controller?: MetronomeController
  loadVoicePacks?: () => Promise<MetronomeVoicePack[]>
}

export function MetronomeWidget({
  username,
  controller: externalController,
  loadVoicePacks = () => fetchMetronomeVoicePacks(),
}: MetronomeWidgetProps) {
  const activeUser = username ?? currentSessionUsername() ?? 'guest'
  const isExternalController = Boolean(externalController)
  const ownedControllerRef = useRef<MetronomeController | null>(null)
  if (!externalController && !ownedControllerRef.current) {
    ownedControllerRef.current = new MetronomeController()
  }
  const controller = externalController ?? ownedControllerRef.current!
  const mountRunIdRef = useRef(0)

  const audibleVolumeRef = useRef(
    controller.getState().volume > 0 ? controller.getState().volume : DEFAULT_METRONOME_STATE.volume,
  )
  const [state, setState] = useState<MetronomeState>(() => controller.getState())
  const [tempoInput, setTempoInput] = useState(() => String(controller.getState().bpm))
  const tempoEditingRef = useRef(false)
  const [errorMessage, setErrorMessage] = useState('')
  const [voicePacks, setVoicePacks] = useState<MetronomeVoicePack[]>([])
  const [voicePacksLoaded, setVoicePacksLoaded] = useState(false)
  const [voicePackId, setVoicePackId] = useState(() => controller.getState().voicePackId || 'standard')
  const hydratingVoicePrefRef = useRef(false)

  useEffect(() => {
    if (!tempoEditingRef.current) {
      setTempoInput(String(state.bpm))
    }
  }, [state.bpm])

  useEffect(() => {
    const runId = ++mountRunIdRef.current
    const storageKey = `tingxian:metronome:${activeUser}`
    hydratingVoicePrefRef.current = true
    const current = controller.getState()

    if (current.playing) {
      // Shared controller is actively playing: never stop or wipe it on mount; sync UI state only.
      setState(current)
      if (!tempoEditingRef.current) setTempoInput(String(current.bpm))
      if (current.volume > 0) audibleVolumeRef.current = current.volume
      try {
        const savedVoicePack = localStorage.getItem(`${storageKey}:voice-pack`)
        setVoicePackId(current.voicePackId || savedVoicePack || 'standard')
      } catch {
        setVoicePackId(current.voicePackId || 'standard')
      }
    } else if (!isExternalController) {
      // Widget-owned controller: reset and hydrate from user's saved preferences.
      controller.stop()
      controller.setVoicePack(null)
      controller.update(DEFAULT_METRONOME_STATE)
      try {
        const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}') as Partial<MetronomeState>
        controller.update(saved)
        if (typeof saved.volume === 'number' && saved.volume > 0) {
          audibleVolumeRef.current = saved.volume
        }
      } catch {
        // keep safe defaults when storage is unavailable or malformed
      }
      try {
        const savedVoicePack = localStorage.getItem(`${storageKey}:voice-pack`)
        setVoicePackId(savedVoicePack || 'standard')
      } catch {
        setVoicePackId('standard')
      }
    } else {
      // External shared controller (idle): hydrate saved prefs without stopping or resetting live presets.
      try {
        const raw = localStorage.getItem(storageKey)
        if (raw) {
          const saved = JSON.parse(raw) as Partial<MetronomeState>
          controller.update(saved)
          if (typeof saved.volume === 'number' && saved.volume > 0) {
            audibleVolumeRef.current = saved.volume
          }
        } else if (current.volume > 0) {
          audibleVolumeRef.current = current.volume
        }
      } catch {
        // keep controller state when storage is unavailable or malformed
      }
      try {
        const savedVoicePack = localStorage.getItem(`${storageKey}:voice-pack`)
        setVoicePackId(current.voicePackId || savedVoicePack || 'standard')
      } catch {
        setVoicePackId(current.voicePackId || 'standard')
      }
    }

    const unsubscribe = controller.subscribe((next) => {
      if (mountRunIdRef.current !== runId) return
      setState(next)
      try {
        localStorage.setItem(
          storageKey,
          JSON.stringify({ bpm: next.bpm, beatsPerBar: next.beatsPerBar, volume: next.volume }),
        )
      } catch {
        // storage failure never blocks playback
      }
    })
    return () => {
      // Safe run-ID cleanup: unsubscribe without ever stopping an external shared controller.
      if (mountRunIdRef.current === runId) {
        mountRunIdRef.current += 1
      }
      unsubscribe()
    }
  }, [activeUser, controller, isExternalController])

  useEffect(() => {
    if (hydratingVoicePrefRef.current) {
      hydratingVoicePrefRef.current = false
      return
    }
    const pack = voicePacks.find((entry) => entry.id === voicePackId) ?? null
    if (voicePacksLoaded && voicePackId !== 'standard' && !pack) {
      setVoicePackId('standard')
      return
    }
    const targetPackId = pack?.id ?? null
    if (controller.getState().voicePackId !== targetPackId) {
      controller.setVoicePack(pack)
    }
    try {
      localStorage.setItem(`tingxian:metronome:${activeUser}:voice-pack`, voicePackId)
    } catch {
      // ignore storage failure
    }
  }, [activeUser, controller, voicePackId, voicePacks, voicePacksLoaded])

  useEffect(() => {
    const runId = mountRunIdRef.current
    let active = true
    void loadVoicePacks()
      .then((packs) => {
        if (active && mountRunIdRef.current === runId) setVoicePacks(packs)
      })
      .catch(() => {
        // standard click remains available offline
      })
      .finally(() => {
        if (active && mountRunIdRef.current === runId) setVoicePacksLoaded(true)
      })
    return () => {
      active = false
    }
  }, [loadVoicePacks])

  useEffect(() => {
    return () => {
      mountRunIdRef.current += 1
      if (ownedControllerRef.current) {
        void ownedControllerRef.current.destroy()
        ownedControllerRef.current = null
      }
    }
  }, [])

  const updateConfig = (next: Partial<Pick<MetronomeState, 'bpm' | 'beatsPerBar' | 'volume'>>) => {
    if (typeof next.volume === 'number' && next.volume > 0) {
      audibleVolumeRef.current = next.volume
    }
    controller.update(next)
  }

  const togglePlayback = async () => {
    setErrorMessage('')
    if (state.playing) {
      controller.stop()
      return
    }
    try {
      await controller.start()
    } catch (cause) {
      setErrorMessage(cause instanceof Error ? cause.message : '节拍器启动失败，请重试。')
    }
  }

  const previewTick = async () => {
    setErrorMessage('')
    try {
      await controller.testSound()
    } catch (cause) {
      setErrorMessage(cause instanceof Error ? cause.message : '试听失败，请重试。')
    }
  }

  const toggleMute = () => {
    if (state.volume > 0) {
      updateConfig({ volume: 0 })
    } else {
      updateConfig({ volume: audibleVolumeRef.current > 0 ? audibleVolumeRef.current : 0.7 })
    }
  }

  const volumePercent = Math.round(state.volume * 100)

  return (
    <section className="duo-metro-card" aria-label="节拍器">
      <div className="duo-metro-header">
        <span className="duo-metro-title">
          <Music2 size={18} aria-hidden="true" />
          节拍器
        </span>
        <div className="duo-metro-meters" role="group" aria-label="拍号选择">
          {METER_OPTIONS.map((meter) => {
            const active = state.beatsPerBar === meter
            return (
              <button
                key={meter}
                type="button"
                className={`duo-metro-meter-pill${active ? ' is-active' : ''}`}
                aria-pressed={active}
                onClick={() => updateConfig({ beatsPerBar: meter })}
              >
                {meter}/4
              </button>
            )
          })}
        </div>
      </div>

      <div
        className="duo-metro-beats"
        role="group"
        aria-label={`当前节拍 ${state.playing ? state.beat : 0} / ${state.beatsPerBar}`}
      >
        {Array.from({ length: state.beatsPerBar }, (_, index) => {
          const active = state.playing && state.beat === index + 1
          const accent = index === 0
          return (
            <span
              key={index}
              className={`duo-metro-dot${accent ? ' is-accent' : ''}${active ? ' is-active' : ''}`}
              aria-hidden="true"
            />
          )
        })}
      </div>

      <div className="duo-metro-tempo-panel">
        <div className="duo-metro-tempo-row">
          <button
            type="button"
            className="duo-metro-step-btn"
            aria-label="减慢速度 5 BPM"
            onClick={() => updateConfig({ bpm: state.bpm - 5 })}
          >
            -5
          </button>
          <label className="duo-metro-bpm-field">
            <input
              type="number"
              className="duo-metro-bpm-input"
              min={40}
              max={200}
              step={1}
              value={tempoInput}
              aria-label="节拍速度 BPM"
              onFocus={() => {
                tempoEditingRef.current = true
              }}
              onChange={(event) => {
                setTempoInput(event.target.value)
                updateConfig({ bpm: event.target.valueAsNumber })
              }}
              onBlur={() => {
                tempoEditingRef.current = false
                setTempoInput(String(state.bpm))
              }}
            />
            <span className="duo-metro-bpm-unit">BPM</span>
          </label>
          <button
            type="button"
            className="duo-metro-step-btn"
            aria-label="加快速度 5 BPM"
            onClick={() => updateConfig({ bpm: state.bpm + 5 })}
          >
            +5
          </button>
        </div>

        <input
          type="range"
          className="duo-metro-slider"
          min={40}
          max={200}
          step={1}
          value={state.bpm}
          aria-label="拖动调节速度"
          onChange={(event) => updateConfig({ bpm: Number(event.target.value) })}
        />
      </div>

      <div className="duo-metro-controls-grid">
        <label className="duo-metro-voice-row">
          <span className="duo-metro-label">数拍音色</span>
          <select
            className="duo-metro-select"
            aria-label="数拍音色"
            value={voicePackId}
            onChange={(event) => setVoicePackId(event.target.value)}
          >
            <option value="standard">标准清脆点拍</option>
            {voicePacks.map((pack) => (
              <option key={pack.id} value={pack.id}>
                {pack.name}
              </option>
            ))}
          </select>
        </label>
        {state.voiceStatus === 'loading' && <p className="duo-metro-hint">正在加载数拍语音…</p>}
        {state.voiceMessage && (
          <p className="duo-metro-hint" role="status">
            {state.voiceMessage}
          </p>
        )}

        <div className="duo-metro-volume-row">
          <button
            type="button"
            className="duo-metro-mute-btn"
            aria-label={state.volume > 0 ? '静音' : '取消静音'}
            aria-pressed={state.volume === 0}
            onClick={toggleMute}
          >
            {state.volume > 0 ? <Volume2 size={18} aria-hidden="true" /> : <VolumeX size={18} aria-hidden="true" />}
          </button>
          <input
            type="range"
            className="duo-metro-slider"
            min={0}
            max={100}
            step={1}
            value={volumePercent}
            aria-label="节拍器音量"
            onChange={(event) => updateConfig({ volume: Number(event.target.value) / 100 })}
          />
          <span className="duo-metro-volume-val">{volumePercent}%</span>
        </div>
      </div>

      <div className="duo-metro-actions">
        <button
          type="button"
          className={`duo-metro-primary-btn${state.playing ? ' is-playing' : ''}`}
          aria-pressed={state.playing}
          onClick={() => void togglePlayback()}
        >
          {state.playing ? (
            <>
              <Pause size={18} aria-hidden="true" />
              停止
            </>
          ) : (
            <>
              <Play size={18} aria-hidden="true" />
              开始打拍
            </>
          )}
        </button>
        <button
          type="button"
          className="duo-metro-preview-btn"
          aria-label="试听节拍"
          onClick={() => void previewTick()}
        >
          <Volume2 size={17} aria-hidden="true" />
          试听
        </button>
      </div>

      {errorMessage && (
        <p className="duo-metro-error" role="alert">
          {errorMessage}
        </p>
      )}
    </section>
  )
}
