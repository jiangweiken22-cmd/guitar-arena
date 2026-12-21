import { getSessionRevision } from '../lib/api/auth'
import { usePracticeGoal } from '../lib/practiceGoal'
import { useCallback, useEffect, useRef, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { Check, ChevronRight, CloudUpload, Crown, History, ListMusic, Minus, Music2, Pause, Play, Plus, Repeat2, RotateCcw, Sparkles, Square, Upload, Video, Volume2, VolumeX, X } from 'lucide-react'
import { pieceSecondsFor, recordPieceSeconds, type Progress } from '../domain/progress'
import { type CreateCheckinResult } from '../lib/api/practice'
import { discardPracticeSession, endPracticeSession, loadPracticeSession, pausePracticeSession, resumePracticeSession, sessionElapsedSeconds, splitSessionByLocalDate, startPracticeSession, type EndedPracticeSession, type PersistedPracticeSession } from '../lib/practiceTimer'
import { syncOrEnqueue } from '../lib/api/outbox'
import { markProgressPendingLocal, onProgressResync, refreshProgressSyncState, requestProgressResync } from '../lib/api/progressSync'
import { enrichCurrentScoreTechniques, hydrateServerScore, pushDeleteScore, pushSelectScore, reconcileScoreLinks } from '../lib/api/scoreSync'
import { AppDialog } from '../components/AppDialog'
import { TECHNIQUE_BY_ID, type TechniqueId } from '../domain/skills'
import { analyzePerformancePcm } from '../lib/audio/video-analysis'
import { MetronomeController, type MetronomeState } from '../lib/audio/metronome'
import { playPracticeCue } from '../lib/audio/practiceCues'
import { PRACTICE_ADVENTURE_EVENTS, calculatePracticeProgress, isPracticeAdventureAssetForCharacter, pickPracticeAdventureEvent, practiceAdventureAssetKey } from '../domain/practiceAdventure'
import { officialReactionAssetUrl, pickStageReaction, type StageReaction } from '../domain/stageReaction'
import { fetchMetronomeVoicePacks, type MetronomeVoicePack } from '../lib/api/metronomeVoicePacks'
import type { ServerStats } from '../lib/api/progressSync'
import { ScorePicker } from '../components/scores/ScorePicker'
import { ScoreViewer } from '../components/scores/ScoreViewer'
import { GuitarScorePreview } from '../components/GuitarScorePreview'
import { techniqueIdsFromServerDraft } from '../lib/api/scoreSync'
import { getRecord, putRecord, putRecords, deleteRecord, getAllRecords } from '../lib/db'
import { migrateScoreDraft, type ScoreDraft } from '../lib/omr/scoreDraft'
import { currentSessionUsername, findAccount } from '../domain/accounts'
import { type PointLedgerInput } from '../lib/points/ledger'
import { type View, useToday, type StoredScore, saveScoreWithHistory, adoptServerCurrentScore, blobPreviewUrl, releaseBlobPreviewUrl, recordPoints, learnerDailyGoalMinutes, learnerTimezone, P13_SCORE_VIEWED_RECORD, type SessionRecordLite, DailyChestEntry, useDailyChestFlow, DailyChestPop, GuideLine, isSeededExampleScore, formatSeconds, GUITAR_PROP_ASSET, useMyAssets, useProtagonistPresentation, type ProtagonistPresentation } from './shared'
import { mediaAssetUrl, useServerAssetTasks } from '../lib/assets/serverTasks'
import { FEATURE_FLAGS } from '../config/feature-flags'
import { ApiError } from '../lib/api/client'
import { fetchDailyChestV2 } from '../lib/api/chests'
import { ChestEntryCard } from '../components/chest/ChestEntryCard'
import { CutoutImage } from '../components/CutoutImage'
import { PracticeToolboxDrawer, type PracticeToolboxTab } from '../components/guitar/PracticeToolboxDrawer'
import { PracticeWarmupDrawer } from '../components/guitar/PracticeWarmupDrawer'
import { GuitarPlaygroundModal } from '../components/guitar/GuitarPlaygroundModal'
import './practice.css'

// Keep the compact metronome decoration square and transparent; the wide
// generated scene belongs to the score-empty state, not the 54px control row.
// ponytail: use existing approved assets instead of adding an image transform.
const METRONOME_ART_ASSET = './assets/generated/egg-starlight-metronome-20260907.webp'
const PRACTICE_EMPTY_ART_ASSET = './assets/generated/metronome-practice-empty-20260922-v1-768.webp'
/* 内置示例谱的展示图:真实生成的《欢乐颂》谱面素材(发布白名单见 scripts/make-release.mjs)。
   只承担「内置示例」这一态;加载失败回退已确认草稿渲染的六线谱,不伪造图片加载成功。 */
const SEEDED_EXAMPLE_SCORE_ASSET = './assets/generated/score-example-ode-joy-20261002.png'

// ponytail: keep fixed message identity and raw values; language changes only render copy.
type PracticeNotice =
  | { key: string; values?: Record<string, string | number> }
  | { raw: string }
  | { kind: 'saved-practice'; eventId: string; seconds: number; sent?: boolean; localRecordFailed?: boolean }
  | { kind: 'checkin'; rewardDate: string; cardDate: string; qualificationPending: boolean }

function metronomeFailure(cause: unknown, fallback: string): PracticeNotice {
  if (!(cause instanceof Error)) return { key: fallback }
  const localErrors: Record<string, string> = {
    '当前浏览器不支持节拍器声音。': 'audioUnsupported',
    '当前音频设备不可用，请点击重试。': 'audioUnavailable',
  }
  return Object.prototype.hasOwnProperty.call(localErrors, cause.message)
    ? { key: localErrors[cause.message] } : { raw: cause.message }
}

function readableScoreDraft(draft: ScoreDraft | undefined): ScoreDraft | null {
  if (!draft) return null
  try { return migrateScoreDraft(draft) } catch { return null }
}

/* 计时器大数字:MM:SS */

function formatClock(totalSeconds: number) {
  const safe = Math.max(0, Math.floor(totalSeconds))
  return `${String(Math.floor(safe / 60)).padStart(2, '0')}:${String(safe % 60).padStart(2, '0')}`
}

/* 宝箱奖励时间(规格 P5:奖励展示必须含时间):zh-CN 上海时区,含日期与时分。 */

async function markScoreViewedToday(today: string): Promise<void> {
  try {
    const saved = await getRecord<{ id: string; dates?: string[] }>('settings', P13_SCORE_VIEWED_RECORD)
    const dates = [...new Set([...(saved?.dates ?? []), today])].sort().slice(-40)
    await putRecord('settings', { id: P13_SCORE_VIEWED_RECORD, dates })
  } catch { /* 标记失败不影响看谱 */ }
}

/** 读取连续保护本地记录(无则空记录:保护在手)。 */

const DEFAULT_METRONOME_STATE: MetronomeState = { bpm: 100, beatsPerBar: 4, volume: 0.7, playing: false, beat: 0, resumeRequired: false, voicePackId: null, voiceStatus: 'standard' }

function PracticeMetronome({ state, error, onUpdate, onToggle, onTestSound, onToggleMute, voicePacks, voicePackId, onVoicePackChange }: {
  state: MetronomeState
  error: string
  onUpdate: (next: Partial<Pick<MetronomeState, 'bpm' | 'beatsPerBar' | 'volume'>>) => void
  onToggle: () => void | Promise<void>
  onTestSound: () => void | Promise<void>
  onToggleMute: () => void
  voicePacks: MetronomeVoicePack[]
  voicePackId: string
  onVoicePackChange: (id: string) => void
}) {
  const { t } = useTranslation()
  const p = (key: string) => t(key, { ns: 'practiceFlow' })
  const [tempoInput, setTempoInput] = useState(() => String(state.bpm))
  const tempoEditingRef = useRef(false)
  useEffect(() => {
    if (!tempoEditingRef.current) setTempoInput(String(state.bpm))
  }, [state.bpm])
  const voiceMessage = state.voiceMessage === '数拍音频暂时不可用，已回退标准点音。' ? p('voiceUnavailable')
    : state.voiceMessage === '当前速度下数拍音频过长，已回退标准点音。' ? p('voiceTooLong') : state.voiceMessage
  return <>
    <section className="practice-metro-card" aria-label={t('practice.metronome')}>
      <div className="practice-metro-head">
        <b><Music2 size={16} aria-hidden="true" />{t('practice.metronome')}</b>
        <span className="practice-demo-tag">{state.playing ? t('practice.playing') : state.resumeRequired ? t('practice.pausedContinue') : t('practice.stopped')}</span>
        <select
          className="practice-metro-meter"
          aria-label={t('practice.meter')}
          value={state.beatsPerBar}
          onChange={(event) => onUpdate({ beatsPerBar: Number(event.target.value) as 2 | 3 | 4 })}
        >
          <option value={2}>{t('practice.meter2')}</option>
          <option value={3}>{t('practice.meter3')}</option>
          <option value={4}>{t('practice.meter4')}</option>
        </select>
      </div>
      <label className="practice-metro-voice">
        <span>{t('practice.countSound')}</span>
        <select aria-label={t('practice.voice')} value={voicePackId} onChange={(event) => onVoicePackChange(event.target.value)}>
          <option value="standard">{t('practice.standardTick')}</option>
        {voicePacks.map((pack) => <option key={pack.id} value={pack.id}>{pack.name}</option>)}
        </select>
        {state.voiceStatus === 'loading' && <small>{t('practice.preparingVoice')}</small>}
        {voiceMessage && <small role="status">{voiceMessage}</small>}
      </label>
      <div className="practice-metro-body practice-metro-bpm-row">
        <img className="practice-metro-art" src={METRONOME_ART_ASSET} alt="" aria-hidden="true" />
        <button type="button" aria-label={t('practice.decreaseTempo')} onClick={() => onUpdate({ bpm: state.bpm - 5 })}><Minus size={16} aria-hidden="true" /></button>
        <label className="practice-metro-bpm">
          <input type="number" min={40} max={200} step={1} value={tempoInput} aria-label={t('practice.tempo')}
            onFocus={() => { tempoEditingRef.current = true }}
            onChange={(event) => { setTempoInput(event.target.value); onUpdate({ bpm: event.target.valueAsNumber }) }}
            onBlur={() => { tempoEditingRef.current = false; setTempoInput(String(state.bpm)) }} />
          <small>BPM</small>
        </label>
        <button type="button" aria-label={t('practice.increaseTempo')} onClick={() => onUpdate({ bpm: state.bpm + 5 })}><Plus size={16} aria-hidden="true" /></button>
      </div>
      <div className="practice-metro-beats" role="group" aria-label={t('practice.currentBeat', { current: state.playing ? state.beat : 0, total: state.beatsPerBar })}>
        {Array.from({ length: state.beatsPerBar }, (_, index) => <span
          key={index}
          className={`practice-metro-beat${state.playing && state.beat === index + 1 ? ' is-active' : ''}${index === 0 ? ' is-accent' : ''}`}
          aria-hidden="true"
        />)}
      </div>
      <div className="practice-metro-body practice-metro-ctl-row">
        <button type="button" aria-label={state.playing ? t('practice.stop') : state.resumeRequired ? t('practice.continue') : t('practice.start')} aria-pressed={state.playing} onClick={() => void onToggle()}>{state.playing ? <Pause size={17} aria-hidden="true" /> : <Play size={17} aria-hidden="true" />}</button>
        <button type="button" aria-label={t('practice.preview')} onClick={() => void onTestSound()}><Volume2 size={17} aria-hidden="true" /></button>
      </div>
      {error && <p className="notice" role="alert">{error}</p>}
    </section>
    <section className="practice-volume-card" aria-label={t('practice.volume')}>
      <div className="practice-metro-head">
        <b><Volume2 size={16} aria-hidden="true" />{t('practice.volume')}</b>
      </div>
      <div className="practice-volume-body">
        <button type="button" className="practice-metro-mute" aria-label={state.volume > 0 ? t('practice.mute') : t('practice.unmute')} aria-pressed={state.volume === 0} onClick={onToggleMute}>
          {state.volume > 0 ? <Volume2 size={17} aria-hidden="true" /> : <VolumeX size={17} aria-hidden="true" />}
        </button>
        <input type="range" min={0} max={100} value={Math.round(state.volume * 100)} aria-label={t('practice.volume')} onChange={(event) => onUpdate({ volume: Number(event.target.value) / 100 })} />
        <span className="practice-volume-val">{Math.round(state.volume * 100)}%</span>
      </div>
    </section>
  </>
}

/* 练习计时反应彩蛋(规格 7.2 新增「练习进度」触发):计时运行中今日进度每推进
   一个冒险节点,随机触发一次「主角反应+台词」(连两次不同动作、台词尽量不重复);
   暂停/恢复不补发旧节点,反应卡 1800–3000ms 后自动收起;
   彩蛋只选择展示内容,不改变计时、积分或打卡。 */
function usePracticeProgressReaction({ running, nodeIndex, protagonistName, companionName }: { running: boolean; nodeIndex: number; protagonistName: string; companionName?: string }): StageReaction | null {
  const [reaction, setReaction] = useState<StageReaction | null>(null)
  const lastNodeRef = useRef<number | null>(null)
  const lastReactionRef = useRef<{ id?: string; line?: string }>({})
  const timerRef = useRef<number | undefined>(undefined)
  useEffect(() => () => { if (timerRef.current !== undefined) window.clearTimeout(timerRef.current) }, [])
  useEffect(() => {
    const previous = lastNodeRef.current
    lastNodeRef.current = nodeIndex
    if (!running || previous === null || nodeIndex <= previous) return
    const next = pickStageReaction('practice-progress', { protagonistName, companionName }, lastReactionRef.current.id, Math.random, lastReactionRef.current.line)
    lastReactionRef.current = { id: next.id, line: next.line }
    if (timerRef.current !== undefined) window.clearTimeout(timerRef.current)
    setReaction(next)
    timerRef.current = window.setTimeout(() => setReaction(null), next.durationMs)
  }, [running, nodeIndex, protagonistName, companionName])
  return reaction
}

/* 冒险场景使用真实练习进度，不参与计时与奖励落账。 */
function PracticeAdventureSection({ session, elapsedSeconds, todayTotalSeconds, goalMinutes, protagonist, reactionAsset, stageReaction, stageReactionAsset }: {
  session: PersistedPracticeSession | null
  elapsedSeconds: number
  todayTotalSeconds: number
  goalMinutes: number
  protagonist: ProtagonistPresentation
  reactionAsset?: string
  stageReaction?: StageReaction | null
  stageReactionAsset?: string
}) {
  const { t, i18n } = useTranslation()
  const p = (key: string, values?: Record<string, string | number>) => t(key, { ns: 'practiceFlow', ...values })
  /* Generated reaction art is optional.  A missing/expired media URL must
     immediately return to this account's approved character (or its stable
     default fallback), never leave a broken-image box in the timer card. */
  const [reactionAssetFailed, setReactionAssetFailed] = useState(false)
  useEffect(() => { setReactionAssetFailed(false) }, [reactionAsset])
  /* 反应彩蛋动作图同样诚实:加载失败立刻回当前主角静态立绘,台词照常显示。 */
  const [stageAssetFailed, setStageAssetFailed] = useState(false)
  useEffect(() => { setStageAssetFailed(false) }, [stageReaction?.id, stageReactionAsset])
  /* 冒险插画失败时保留当前主角与真实进度，彩虹旅途不伪造桥梁。 */
  const [sceneArtReady, setSceneArtReady] = useState(false)
  const [sceneArtFailures, setSceneArtFailures] = useState(0)
  const characterSrc = stageReaction
    ? (!stageAssetFailed && stageReactionAsset ? stageReactionAsset : protagonist.asset)
    : (!reactionAssetFailed ? reactionAsset || protagonist.asset : protagonist.asset)
  const goalSeconds = goalMinutes * 60
  const reached = todayTotalSeconds >= goalSeconds
  const adventureProgress = calculatePracticeProgress(elapsedSeconds, todayTotalSeconds, goalMinutes)
  const adventureSeed = session?.sessionId ?? `${protagonist.id ?? protagonist.templateId ?? 'default'}:ready`
  const previousEvent = adventureProgress.nodeIndex > 0
    ? pickPracticeAdventureEvent(adventureSeed, adventureProgress.nodeIndex - 1)
    : undefined
  const adventure = pickPracticeAdventureEvent(adventureSeed, adventureProgress.nodeIndex, previousEvent?.id)
  useEffect(() => { setSceneArtReady(false); setSceneArtFailures(0) }, [adventure.id])
  // This is a task/telemetry identifier only. It is never used as img.src;
  // the image below receives only a ready asset URL or the protagonist fallback.
  const adventureLogicalKey = practiceAdventureAssetKey(protagonist.id ?? protagonist.templateId, adventure)
  const adventureStatus = session?.running
    ? p(`events.${adventure.id}.prompt`)
    : elapsedSeconds > 0
      ? p('adventurePaused')
      : reached
        ? p('adventureComplete')
        : p('adventureReady')
  const reactionCopy = stageReaction?.copy
  const reactionLine = reactionCopy && i18n.exists(reactionCopy.key, { ns: 'practiceFlow' })
    ? p(reactionCopy.key, { p: reactionCopy.defaultProtagonist ? p('mainCharacter') : reactionCopy.values.p, c: reactionCopy.defaultCompanion ? p('companion') : reactionCopy.values.c })
    : stageReaction?.line
  const adventureCharacter = <CutoutImage
    key={characterSrc}
    className={`practice-adventure-character character-layer${stageReaction ? ` ${stageReaction.animationClass}` : ''}`}
    src={characterSrc}
    alt=""
    fallbackKind="character"
    data-practice-reaction={stageReaction ? stageReaction.id : undefined}
    onError={(event) => {
      /* The global image-fallback listener runs in capture phase.  Set
         the safe URL here too so a failed generated URL never flashes
         the generic broken-image placeholder before React rerenders. */
      if (stageReaction) {
        if (!stageReactionAsset || stageAssetFailed) return
        setStageAssetFailed(true)
        event.currentTarget.src = protagonist.asset
        return
      }
      if (!reactionAsset) return
      setReactionAssetFailed(true)
      event.currentTarget.src = protagonist.asset
    }}
  />
  return <section
    className={`practice-adventure-card ${adventure.animationClass}${session?.running ? ' is-running' : ''}${reached ? ' is-complete' : ''}`}
    aria-label={p('adventure')}
    data-adventure-event={adventure.id}
    data-adventure-character={protagonist.id ?? protagonist.templateId ?? 'default'}
    data-adventure-asset-key={adventureLogicalKey}
  >
    <div className="practice-adventure-copy copy-layer">
      {adventure.id === 'rainbow-bridge' && adventureCharacter}
      <span className="practice-adventure-kicker"><Sparkles size={13} aria-hidden="true" />{p('todayAdventure')}</span>
      <b>{reached ? p('finishChest') : p(`events.${adventure.id}.title`)}</b>
      <p aria-live="polite">{adventureStatus}</p>
    </div>
    <div className={`practice-adventure-scene${sceneArtReady ? ' has-art' : ''}`} aria-hidden="true">
      {/* 事件场景插画：彩虹旅途只呈现风景，其余事件保留独立角色层。 */}
      {sceneArtFailures < 2 && <img
        key={adventure.id}
        className="practice-adventure-scene-art"
        src={`./assets/generated/practice-adventure-scene-${adventure.assetVariant}-20261003${sceneArtFailures ? '.png' : '-768.webp'}`}
        alt=""
        loading="lazy"
        decoding="async"
        // This image owns its WebP → PNG → CSS fallback; skip the global capture handler.
        data-fallback-applied="1"
        onLoad={() => setSceneArtReady(true)}
        onError={() => { setSceneArtReady(false); setSceneArtFailures((count) => Math.min(2, count + 1)) }}
      />}
      <span className="practice-adventure-orb practice-adventure-orb-one" />
      <span className="practice-adventure-orb practice-adventure-orb-two" />
      {adventure.id !== 'rainbow-bridge' && adventureCharacter}
      <span className="practice-adventure-encounter decor-layer" />
    </div>
    {/* 练习进度反应卡:叠加在冒险区上方,只显示台词;动画时长后由 hook 自动收起 */}
    {stageReaction && <div className="practice-adventure-reaction" role="status" aria-live="polite">
      <span className="practice-adventure-reaction-line">{reactionLine}</span>
    </div>}
    <div className="practice-adventure-progress control-layer" aria-label={p('adventureProgress', { percent: adventureProgress.percent })}>
      <span className="practice-adventure-progress-label"><b>{adventureProgress.percent}%</b><small>{reached ? p('arrived') : p('discoveryCount', { current: adventureProgress.nodeIndex + 1 })}</small></span>
      <span className="practice-adventure-rail"><i style={{ width: `${adventureProgress.percent}%` }} /></span>
      <span className="practice-adventure-nodes" role="list" aria-label={p('discoveries')}>
        {PRACTICE_ADVENTURE_EVENTS.map((_, index) => {
          const nodeEvent = pickPracticeAdventureEvent(adventureSeed, index)
          const passed = adventureProgress.nodeIndex > index || reached
          const current = adventureProgress.nodeIndex === index && !reached
          return <i
            key={index}
            className={`practice-adventure-node${passed ? ' is-passed' : ''}${current ? ' is-current' : ''}`}
            role="listitem"
            aria-label={p('discovery', { number: index + 1, title: p(`events.${nodeEvent.id}.title`) })}
            title={p('eventTooltip', { title: p(`events.${nodeEvent.id}.title`), prompt: p(`events.${nodeEvent.id}.prompt`) })}
          />
        })}
      </span>
    </div>
  </section>
}

function PracticeTimerPanel({ session, elapsedSeconds, todayTotalSeconds, checkinTotalSeconds, goalMinutes, done, busy, onToggle, onSave, onReset, onCheckin, onGoVideo }: {
  session: PersistedPracticeSession | null
  elapsedSeconds: number
  todayTotalSeconds: number
  checkinTotalSeconds: number
  goalMinutes: number
  done: boolean
  busy: boolean
  onToggle: () => void
  onSave: () => void
  onReset: () => void
  onCheckin: () => void
  onGoVideo: () => void
}) {
  const { t, i18n } = useTranslation('practiceFlow')
  const goalSeconds = goalMinutes * 60
  const reached = todayTotalSeconds >= goalSeconds
  const checkinReady = checkinTotalSeconds >= goalSeconds
  return <div className="practice-timer">
    <div className="practice-timer-display"><b>{formatClock(elapsedSeconds)}</b><small className="sr-only">{t('goal', { minutes: goalMinutes })}</small>{done && <small>{t('extraPractice').replace(/^\s*·\s*/, '')}</small>}</div>
    <div className="practice-timer-track"><span style={{ width: `${Math.min(100, (todayTotalSeconds / goalSeconds) * 100)}%` }} /></div>
    <p className="practice-timer-today"><small>{t('todayGoal', { today: Math.floor(todayTotalSeconds / 60), goal: goalMinutes })}{checkinReady && !done ? t('readyCheckin') : ''}</small></p>
    <div className="practice-timer-actions">
      <button type="button" className={`sd-btn sd-btn-primary practice-timer-toggle${session?.running ? ' is-running' : ''}`} disabled={busy} onClick={onToggle}>
        <span className="practice-ctl-circle" aria-hidden="true">{session?.running ? <Pause size={22} /> : <Play size={22} />}</span>
        <span className="practice-ctl-label">{t(session?.running ? 'pause' : elapsedSeconds > 0 ? 'resume' : 'startTimer')}</span>
      </button>
      <button type="button" className="sd-btn sd-btn-quiet practice-timer-stop" onClick={onSave} disabled={elapsedSeconds === 0 || busy}>
        <span className="practice-ctl-circle" aria-hidden="true"><Square size={17} fill="currentColor" /></span>
        <span className="practice-ctl-label">{t('finishSave')}</span>
      </button>
      <button type="button" className="sd-btn sd-btn-quiet practice-timer-reset" onClick={onReset} disabled={elapsedSeconds === 0 || busy}>
        <span className="practice-ctl-circle" aria-hidden="true"><RotateCcw size={18} /></span>
        <span className="practice-ctl-label">{t('resetTimer')}</span>
      </button>
      {checkinReady && !done && <button type="button" className="sd-btn sd-btn-primary practice-timer-done" disabled={busy} onClick={onCheckin}>{t('checkin')}</button>}
      {reached && <button type="button" className="sd-btn sd-btn-primary practice-timer-video" onClick={onGoVideo}><Upload size={15} />{t('videoFeedback')}</button>}
    </div>
  </div>
}

export function PracticeHub({ progress, update, onView, onChestReaction, onSessionSaved, pickerRequest = 0, onPickerConsumed, serverStats }: { progress: Progress; update: (next: Progress) => void; onView: (view: View) => void; onChestReaction: () => void; onSessionSaved?: () => void; pickerRequest?: number; onPickerConsumed?: () => void; serverStats?: ServerStats | null }) {
  const { t, i18n } = useTranslation()
  const p = (key: string, values?: Record<string, string | number>) => t(key, { ns: 'practiceFlow', ...values })
  const techniqueSeparator = (i18n.resolvedLanguage ?? i18n.language).startsWith('en') ? ' · ' : '、'
  const duration = (seconds: number) => formatSeconds(seconds, i18n.resolvedLanguage ?? i18n.language)
  /* 2026-10-21 收口:本页「云端练习统计」更名「练习统计」(去「云端」字眼,含卡片标题与说明小字)。
     app.serverStats.* 共享 key 同时服务首页、不在本轮文件范围,本页给独立口径;
     今日/本周/未同步短句不含「云端」,继续复用共享 key。 */
  const statsLangEn = (i18n.resolvedLanguage ?? i18n.language).startsWith('en')
  const practiceStatsTitle = statsLangEn ? 'Practice stats' : '练习统计'
  const practiceStatsFallback = statsLangEn ? 'Showing local practice records; stats update when you reconnect.' : '当前显示本机练习记录，联网后自动更新。'
  /* 当前曲谱读取失败的文案/重试与曲谱选择器同一口径(错误用 practiceFlow.openFailed,重试与 ScorePicker 一致) */
  const scoreLoadFailedText = p('openFailed')
  const scoreRetryLabel = statsLangEn ? 'Retry' : '重试'
  const techniqueName = (id: TechniqueId) => t(TECHNIQUE_BY_ID[id]?.name ?? id, { ns: 'skills', keySeparator: false, nsSeparator: false, defaultValue: TECHNIQUE_BY_ID[id]?.name ?? id })
  const practiceTimezone = learnerTimezone()
  const today = useToday(practiceTimezone)
  const cardDate = useToday()
  const goalDate = useToday(practiceTimezone)
  const protagonist = useProtagonistPresentation(progress)
  const generatedAssets = useMyAssets()
  const serverAssetTasks = useServerAssetTasks()
  const done = progress.checkIns.some((item) => item.date === today)
  const goalMinutes = learnerDailyGoalMinutes()
  const [piece, setPiece] = useState<{ title: string; scoreKey?: string; serverId?: string; techniqueIds: TechniqueId[]; draft?: ScoreDraft; sourceKind?: 'image' | 'pdf' | null; pageCount?: number | null; isSeededExample?: boolean } | null>(null)
  const [currentScoreLoading, setCurrentScoreLoading] = useState(true)
  const [currentScoreError, setCurrentScoreError] = useState(false)
  const [currentScoreAttempt, setCurrentScoreAttempt] = useState(0)
  const currentScoreReadSequence = useRef(0)
  const [emptyArtFailures, setEmptyArtFailures] = useState(0)
  const [scoreImageUrl, setScoreImageUrl] = useState('')
  const [library, setLibrary] = useState<StoredScore[]>([])
  const [libraryLoading, setLibraryLoading] = useState(true)
  const [libraryError, setLibraryError] = useState(false)
  const libraryReadSequence = useRef(0)
  const [confirmDeleteId, setConfirmDeleteId] = useState('')
  const [zoomOpen, setZoomOpen] = useState(false)
  const [focusScore, setFocusScore] = useState(false)
  /* 内置示例展示图加载失败标记:每次切换当前曲目归零,失败时整链回退六线谱+说明弹层 */
  const [exampleArtFailed, setExampleArtFailed] = useState(false)
  const [pickerOpen, setPickerOpen] = useState(false)
  const [toolboxOpen, setToolboxOpen] = useState(false)
  const [toolboxTab, setToolboxTab] = useState<PracticeToolboxTab>('tuner')
  const [playgroundTab, setPlaygroundTab] = useState<'strings' | 'chords' | 'rhythm' | null>(null)
  const [practicePreset, setPracticePreset] = useState<{ title: string; bpm?: number; minutes?: number } | null>(null)
  const openToolbox = (tab: PracticeToolboxTab) => {
    setToolboxTab(tab)
    setToolboxOpen(true)
  }
  const closeScorePicker = useCallback(() => setPickerOpen(false), [])
  const [notice, setNotice] = useState<PracticeNotice | null>(null)
  // P13:看谱当天标记——打开曲谱查看器即记完成(首页「今天的 3 步」第 ① 步)
  useEffect(() => {
    if (!zoomOpen) return
    void markScoreViewedToday(today)
  }, [zoomOpen, today])
  const objectUrlRef = useRef('')
  const mountedRef = useRef(true)
  const applyCurrent = (saved: StoredScore | undefined) => {
    if (!mountedRef.current) return
    setCurrentScoreLoading(false)
    setCurrentScoreError(false)
    releaseBlobPreviewUrl(objectUrlRef.current)
    objectUrlRef.current = ''
    setExampleArtFailed(false)
    if (!saved) { setPiece(null); setScoreImageUrl(''); return }
    const techniqueIds = saved.detectedTechniqueIds?.length
      ? saved.detectedTechniqueIds
      : techniqueIdsFromServerDraft(saved.recognition ?? saved.draft, saved.draft)
    setPiece({ title: saved.title, scoreKey: saved.scoreKey, serverId: saved.serverId, techniqueIds, draft: saved.draft, sourceKind: saved.sourceKind ?? null, pageCount: saved.pageCount ?? null, isSeededExample: isSeededExampleScore(saved) })
    if (saved.sourceImage) {
      void blobPreviewUrl(saved.sourceImage).then((url) => {
        if (!mountedRef.current) {
          releaseBlobPreviewUrl(url)
          return
        }
        objectUrlRef.current = url
        setScoreImageUrl(url)
      }).catch(() => { if (mountedRef.current) setScoreImageUrl('') })
    } else if (saved.sourceFileName?.startsWith('/media/')) {
      // 换设备场景:原图不在本机 IDB,但服务端私有媒体有存档(同源带 Cookie 鉴权发放)
      setScoreImageUrl(saved.sourceFileName)
    } else {
      setScoreImageUrl('')
    }
  }
  /* 曲谱库 = 本地缓存 ∪ 服务端独有谱(P2 reconcile);服务端不可达时保留本地谱并允许重试。
     读回调绑定发起时的会话与序号,卸载或账号切换后丢弃。 */
  const loadLibrary = async () => {
    const username = currentSessionUsername()
    const revision = getSessionRevision()
    const sequence = ++libraryReadSequence.current
    const stillCurrent = () => mountedRef.current && sequence === libraryReadSequence.current && getSessionRevision() === revision && currentSessionUsername() === username
    setLibraryLoading(true)
    setLibraryError(false)
    try {
      await adoptServerCurrentScore(username)
      if (!stillCurrent()) return
      const records = await getAllRecords<StoredScore>('scores')
      if (!stillCurrent()) return
      const localList = records
        .filter((record) => record.id !== 'current' && record.id.startsWith('score:'))
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      // The archive row can predate recognition hydration. Refresh the current
      // score once and mirror its technique ids into the matching library row so
      // the two panels never disagree after an account/device sync.
      const currentRecord = await getRecord<StoredScore>('scores', 'current')
      if (!stillCurrent()) return
      const enrichedCurrent = currentRecord ? await enrichCurrentScoreTechniques(currentRecord) : undefined
      if (!stillCurrent()) return
      const currentTechniqueIds = enrichedCurrent?.detectedTechniqueIds ?? []
      const normalizedLocalList = enrichedCurrent && currentTechniqueIds.length
        ? localList.map((record) => record.scoreKey && record.scoreKey === enrichedCurrent.scoreKey
          ? { ...record, detectedTechniqueIds: currentTechniqueIds, recognition: enrichedCurrent.recognition, draft: enrichedCurrent.draft }
          : record)
        : localList
      const reconcile = username ? await reconcileScoreLinks() : null
      if (!stillCurrent()) return
      if (!reconcile) {
        setLibrary(normalizedLocalList)
        setLibraryError(Boolean(username))
        return
      }
      const serverOnly: StoredScore[] = reconcile.serverOnly.map((record) => ({
        id: record.id,
        serverId: record.serverId,
        serverOnly: true,
        title: record.title,
        scoreKey: record.scoreKey,
        sourceFileName: record.sourceFileName,
        createdAt: record.createdAt,
        // Keep the server recognition snapshot on the library placeholder. The
        // row must use the same evidence-backed technique ids as the current
        // score panel; dropping them here makes a confirmed score look like
        // "技巧待识别" until the user opens it.
        detectedTechniqueIds: record.detectedTechniqueIds ?? [],
        verifiableTechniqueIds: record.verifiableTechniqueIds ?? [],
        recognition: record.recognition,
        draft: { title: record.title, tuning: 'standard', events: [] },
      }))
      setLibrary([...normalizedLocalList, ...serverOnly].sort((a, b) => b.createdAt.localeCompare(a.createdAt)))
    } catch {
      if (stillCurrent()) setLibraryError(true)
    } finally {
      if (stillCurrent()) setLibraryLoading(false)
    }
  }
  useEffect(() => {
    mountedRef.current = true
    const sequence = ++currentScoreReadSequence.current
    const username = currentSessionUsername()
    const revision = getSessionRevision()
    const ownsRead = () => mountedRef.current && sequence === currentScoreReadSequence.current && getSessionRevision() === revision && currentSessionUsername() === username
    // 读取失败是独立状态:不能把「读不出来」映射成 piece=null 的空态(会误报成「还没有曲谱」)。
    const failCurrentScore = () => {
      setCurrentScoreLoading(false)
      setCurrentScoreError(true)
    }
    setCurrentScoreLoading(true)
    setCurrentScoreError(false)
    // 本地当前谱立即展示(离线可用);reconcile/采纳服务端谱完成后重读一次 current 兜底
    void getRecord<StoredScore>('scores', 'current').then(async (saved) => {
      if (!ownsRead()) return
      if (!saved) return // Wait for the existing cloud/current reconciliation before showing an empty state.
      // 先按本地缓存渲染当前曲目;技巧富化(可能带 GET /scores/:id hydrate)
      // 在后台补,完成后回写缓存并重刷一次,不阻塞首次显示。
      applyCurrent(saved)
      // 富化失败只退回已渲染的本地快照,不算整次读取失败
      const enriched = await enrichCurrentScoreTechniques(saved).catch(() => saved)
      if (!ownsRead()) return
      if (enriched !== saved) {
        await putRecord('scores', enriched).catch(() => undefined)
        await putRecord('scores', { ...enriched, id: 'current' }).catch(() => undefined)
        applyCurrent(enriched)
      }
    }).catch(() => { if (ownsRead()) failCurrentScore() })
    void loadLibrary().then(async () => {
      if (!ownsRead()) return
      let saved: StoredScore | undefined
      try {
        saved = await getRecord<StoredScore>('scores', 'current')
      } catch {
        if (ownsRead()) failCurrentScore()
        return
      }
      if (!ownsRead()) return
      if (!saved) { applyCurrent(undefined); return }
      const enriched = await enrichCurrentScoreTechniques(saved).catch(() => saved)
      if (!ownsRead()) return
      if (enriched !== saved) {
        await putRecord('scores', enriched).catch(() => undefined)
        await putRecord('scores', { ...enriched, id: 'current' }).catch(() => undefined)
      }
      applyCurrent(enriched)
    }).catch(() => { if (ownsRead()) failCurrentScore() })
    return () => {
      mountedRef.current = false
      libraryReadSequence.current += 1
      releaseBlobPreviewUrl(objectUrlRef.current)
    }
    // 进入练习页加载一次;重试按钮通过递增 currentScoreAttempt 重跑同一条读取链
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentScoreAttempt])
  /* P3:「更换曲谱」入口(首页/练习页按钮)带信号跳转时,直接打开已有曲谱选择器。
     打开即消费请求,父组件归零后关闭弹窗、离开再回来都不会重新自动弹出。
     Consume 回调放 ref:父组件每次渲染都会传新函数,放进依赖会让关闭后的弹窗被重开。 */
  const onPickerConsumedRef = useRef(onPickerConsumed)
  useEffect(() => {
    onPickerConsumedRef.current = onPickerConsumed
  }, [onPickerConsumed])
  useEffect(() => {
    if (pickerRequest <= 0) return
    setPickerOpen(true)
    onPickerConsumedRef.current?.()
  }, [pickerRequest])
  /* 切换当前曲目:先把当前曲谱的未结束会话保存落账(P4:切换曲谱前保存),
     历史记录保持不动,只把选中谱写为 current;各曲时长按 scoreKey 独立累计。
     P2:已上云的谱同时移动服务端 isCurrent 指针(POST /scores/:id/select);
     服务端独有谱(占位缓存)先拉回谱面再切换。 */
  const switchTo = (score: StoredScore) => {
    const username = currentSessionUsername()
    // 切谱前保存当前会话(fire-and-forget):失败时不清零(keepOnFailure),切换照常进行
    const currentTitle = piece?.title ?? '当前曲目'
    const identityRevision = getSessionRevision()
    void endPracticeSession(timerUser, timerScoreKey, {}, {
      serverScoreId: piece?.serverId ?? null,
      timezone: practiceTimezone,
      keepOnFailure: true,
    }).then(async (ended) => {
      if (!ended || ended.seconds < 1 || ended.syncResult === 'failed' || getSessionRevision() !== identityRevision || (currentSessionUsername() ?? 'guest') !== timerUser || !mountedRef.current) return
      if (ended.syncResult === 'queued') markProgressPendingLocal()
      await recordEndedSession(ended, currentTitle).catch(() => undefined)
      if (getSessionRevision() !== identityRevision || (currentSessionUsername() ?? 'guest') !== timerUser || !mountedRef.current) return
      if (ended.scoreKey !== 'unselected') update(recordPieceSeconds(progress, ended.scoreKey, ended.seconds))
      refreshSavedToday()
    }).catch(() => undefined)
    if (score.serverOnly && score.serverId) {
      setNotice({ key: 'openingScore', values: { title: score.title } })
      void hydrateServerScore(score.serverId).then(async (full) => {
        if (username && currentSessionUsername() !== username) return
        if (!full) { setNotice({ key: 'openFailed' }); return }
        const record: StoredScore = {
          ...score,
          draft: (full.draft ?? score.draft) as StoredScore['draft'],
          serverOnly: undefined,
        }
        await saveScoreWithHistory(record).catch(() => undefined)
        applyCurrent({ ...record, id: 'current' })
        setConfirmDeleteId('')
        setNotice({ key: 'switchedScore', values: { title: record.title } })
        void pushSelectScore(record)
      })
      return
    }
    void putRecord('scores', { ...score, id: 'current' }).then(() => {
      applyCurrent(score)
      setConfirmDeleteId('')
      setNotice({ key: 'switchedScore', values: { title: score.title } })
      void pushSelectScore(score)
    }).catch(() => setNotice({ key: 'switchFailed' }))
  }
  /* 删除保护:当前曲谱不出删除钮;非当前谱需连点两次确认。
     P2:已上云的谱同步软删除(DELETE /scores/:id);删除当前谱服务端另有 409 兜底。
     P3:选择器里对当前谱的删除另行前端拦截(提示先切换),这里只执行真正的删除。 */
  const deleteScoreNow = (score: StoredScore) => {
    void deleteRecord('scores', score.id).then(() => {
      setLibrary((items) => items.filter((item) => item.id !== score.id))
      setNotice({ key: 'deletedScore', values: { title: score.title } })
      void pushDeleteScore(score)
    }).catch(() => setNotice({ key: 'deleteFailed' }))
  }
  const removeScore = (score: StoredScore) => {
    if (confirmDeleteId !== score.id) { setConfirmDeleteId(score.id); return }
    setConfirmDeleteId('')
    deleteScoreNow(score)
  }
  const pieceSeconds = pieceSecondsFor(progress, piece?.scoreKey)
  const previewDraft = readableScoreDraft(piece?.draft)
  /* 沉浸查看器图源顺序:有源图→原图;内置示例(无源图)→生成的示例谱面图;
     示例图加载失败(exampleArtFailed)时整链回退六线谱说明弹层,不展示破图。 */
  const scoreViewerSrc = scoreImageUrl || (piece?.isSeededExample && !exampleArtFailed ? SEEDED_EXAMPLE_SCORE_ASSET : '')
  /* ── P4 计时状态机接入:会话持久化在 localStorage(lib/practiceTimer.ts),
     本组件只负责渲染与落账;刷新/锁屏/切后台后按墙钟重建,不靠 setInterval 计数。 ── */
  const timerUser = currentSessionUsername() ?? 'guest'
  const timerScoreKey = piece?.scoreKey ?? 'unselected'
  const metronomeRef = useRef<MetronomeController | null>(null)
  const audibleMetronomeVolumeRef = useRef(DEFAULT_METRONOME_STATE.volume)
  const [metronomeState, setMetronomeState] = useState(DEFAULT_METRONOME_STATE)
  const [metronomeError, setMetronomeError] = useState<PracticeNotice | null>(null)
  const [voicePacks, setVoicePacks] = useState<MetronomeVoicePack[]>([])
  const [voicePacksLoaded, setVoicePacksLoaded] = useState(false)
  const [voicePackId, setVoicePackId] = useState('standard')
  const hydratingVoicePreferenceRef = useRef(false)
  if (!metronomeRef.current) metronomeRef.current = new MetronomeController()
  const chestFlow = useDailyChestFlow(progress, update)
  const [session, setSession] = useState<PersistedPracticeSession | null>(null)
  const [savedSessions, setSavedSessions] = useState<{ username: string; records: SessionRecordLite[] }>({ username: '', records: [] })
  const savedReadSequence = useRef(0)
  const [checkinBusy, setCheckinBusy] = useState(false)
  const [, setTimerTick] = useState(0)
  useEffect(() => {
    const controller = metronomeRef.current
    if (!controller) return
    const storageKey = `tingxian:metronome:${timerUser}`
    hydratingVoicePreferenceRef.current = true
    controller.stop()
    controller.setVoicePack(null)
    controller.update(DEFAULT_METRONOME_STATE)
    try {
      const saved = JSON.parse(localStorage.getItem(storageKey) ?? '{}') as Partial<MetronomeState>
      controller.update(saved)
      try {
        const savedVoicePack = localStorage.getItem(`${storageKey}:voice-pack`)
        setVoicePackId(savedVoicePack || 'standard')
      } catch { /* no storage permission: use standard */ }
      if (typeof saved.volume === 'number' && saved.volume > 0) audibleMetronomeVolumeRef.current = saved.volume
    } catch { /* 偏好损坏时使用安全默认值 */ }
    const unsubscribe = controller.subscribe((next) => {
      setMetronomeState(next)
      try {
        localStorage.setItem(storageKey, JSON.stringify({ bpm: next.bpm, beatsPerBar: next.beatsPerBar, volume: next.volume }))
      } catch { /* 无存储权限仍可正常发声 */ }
    })
    return unsubscribe
  }, [timerUser])
  useEffect(() => {
    try {
      const raw = window.sessionStorage.getItem('tingxian-practice-preset')
      if (!raw) return
      window.sessionStorage.removeItem('tingxian-practice-preset')
      let parsed: {
        title?: unknown
        label?: unknown
        drill?: unknown
        bpm?: unknown
        minutes?: unknown
        durationMinutes?: unknown
        goalMinutes?: unknown
        beatsPerBar?: unknown
      } = {}
      try {
        const value = JSON.parse(raw) as unknown
        if (value && typeof value === 'object') {
          parsed = value as typeof parsed
        } else if (typeof value === 'string') {
          parsed = { title: value }
        }
      } catch {
        parsed = { title: raw }
      }
      const rawTitle = [parsed.title, parsed.label, parsed.drill].find(
        (candidate) => typeof candidate === 'string' && candidate.trim().length > 0,
      ) as string | undefined
      const rawBpm = Number(parsed.bpm)
      const bpm = Number.isFinite(rawBpm) && rawBpm > 0 ? Math.min(200, Math.max(40, Math.round(rawBpm))) : undefined
      const rawMinutes = Number(parsed.minutes ?? parsed.durationMinutes ?? parsed.goalMinutes)
      const minutes = Number.isFinite(rawMinutes) && rawMinutes > 0 ? Math.max(1, Math.round(rawMinutes)) : undefined
      const beatsPerBar =
        parsed.beatsPerBar === 2 || parsed.beatsPerBar === 3 || parsed.beatsPerBar === 4
          ? parsed.beatsPerBar
          : undefined
      if (bpm !== undefined || beatsPerBar !== undefined) {
        metronomeRef.current?.update({
          ...(bpm !== undefined ? { bpm } : {}),
          ...(beatsPerBar !== undefined ? { beatsPerBar } : {}),
        })
      }
      setPracticePreset({
        title: rawTitle?.trim() || (statsLangEn ? 'Micro-Practice Drill' : '专项微练习'),
        bpm,
        minutes,
      })
    } catch {
      /* sessionStorage unavailable */
    }
  }, [statsLangEn])
  useEffect(() => {
    // The account effect above hydrates first; do not briefly apply the previous
    // account's pack while React commits the new preference.
    if (hydratingVoicePreferenceRef.current) {
      hydratingVoicePreferenceRef.current = false
      return
    }
    const pack = voicePacks.find((entry) => entry.id === voicePackId) ?? null
    if (voicePacksLoaded && voicePackId !== 'standard' && !pack) {
      setVoicePackId('standard')
      return
    }
    metronomeRef.current?.setVoicePack(pack)
    try {
      localStorage.setItem(`tingxian:metronome:${timerUser}:voice-pack`, voicePackId)
    } catch { /* no storage permission: selection remains in memory */ }
  }, [timerUser, voicePackId, voicePacks, voicePacksLoaded])
  useEffect(() => {
    let active = true
    void fetchMetronomeVoicePacks().then((packs) => {
      if (active) setVoicePacks(packs)
    }).catch(() => { /* optional feature; standard point click remains available */ })
      .finally(() => { if (active) setVoicePacksLoaded(true) })
    return () => { active = false }
  }, [])
  const chooseVoicePack = (id: string) => {
    setVoicePackId(id)
  }
  useEffect(() => () => { void metronomeRef.current?.destroy() }, [])
  const updateMetronome = (next: Partial<Pick<MetronomeState, 'bpm' | 'beatsPerBar' | 'volume'>>) => {
    if (typeof next.volume === 'number' && next.volume > 0) audibleMetronomeVolumeRef.current = next.volume
    metronomeRef.current?.update(next)
  }
  const toggleMetronome = async () => {
    setMetronomeError(null)
    if (metronomeState.playing) { metronomeRef.current?.stop(); return }
    try { await metronomeRef.current?.start() }
    catch (cause) { setMetronomeError(metronomeFailure(cause, 'metronomeFailed')) }
  }
  const testMetronomeSound = async () => {
    setMetronomeError(null)
    try { await metronomeRef.current?.testSound() }
    catch (cause) { setMetronomeError(metronomeFailure(cause, 'previewSoundFailed')) }
  }
  useEffect(() => {
    setSession(loadPracticeSession(timerUser, timerScoreKey))
  }, [timerUser, timerScoreKey])
  useEffect(() => {
    const timer = window.setInterval(() => setTimerTick((value) => value + 1), 1000)
    return () => window.clearInterval(timer)
  }, [])
  const refreshSavedToday = useCallback(() => {
    const sequence = ++savedReadSequence.current
    void getAllRecords<SessionRecordLite>('sessions')
      .then((records) => {
        if (mountedRef.current && sequence === savedReadSequence.current && (currentSessionUsername() ?? 'guest') === timerUser) setSavedSessions({ username: timerUser, records })
      })
      .catch(() => {
        if (mountedRef.current && sequence === savedReadSequence.current && (currentSessionUsername() ?? 'guest') === timerUser) setSavedSessions({ username: timerUser, records: [] })
      })
  }, [timerUser])
  useEffect(() => { refreshSavedToday(); return onProgressResync(refreshSavedToday) }, [refreshSavedToday, goalDate, practiceTimezone])
  const elapsedSeconds = session?.userId === timerUser ? sessionElapsedSeconds(session) : 0
  const records = savedSessions.username === timerUser ? savedSessions.records : []
  // Goal display follows the profile timezone and only observed active intervals.
  const goal = usePracticeGoal(timerUser, goalDate, practiceTimezone)
  useEffect(() => {
    if (notice && 'kind' in notice && notice.kind === 'saved-practice' && !notice.sent
      && goal.completions.some((item) => item.canonicalCompletionId === notice.eventId || item.refs.includes(notice.eventId))) {
      setNotice((current) => current && 'kind' in current && current.kind === 'saved-practice' && current.eventId === notice.eventId
        ? { ...current, sent: true } : current)
    }
  }, [notice, goal.completions])
  const renderNotice = (message: PracticeNotice | null): string => {
    if (!message) return ''
    if ('raw' in message) return message.raw
    if ('key' in message) return message.key.startsWith('goalSync.') ? t(message.key, message.values) : p(message.key, message.values)
    if (message.kind === 'checkin') {
      return statsLangEn ? `Check-in completed (${message.rewardDate})!` : `已完成今日打卡（${message.rewardDate}）！`
    }
    const synced = message.sent || goal.completions.some((item) => item.canonicalCompletionId === message.eventId || item.refs.includes(message.eventId))
    const saved = t(synced ? 'goalSync.savedPractice' : 'goalSync.queuedPractice', { duration: duration(message.seconds) })
    return message.localRecordFailed ? `${saved} · ${p('localRecordFailed', { duration: duration(message.seconds) })}` : saved
  }
  const todayTotalSeconds = goal.seconds
  // Eligibility UI uses the common observed goal; server freezes the reward date.
  const accountingTodayTotalSeconds = todayTotalSeconds
  const adventureProgress = calculatePracticeProgress(elapsedSeconds, todayTotalSeconds, goalMinutes)
  const adventureSeed = session?.sessionId ?? `${protagonist.id ?? protagonist.templateId ?? timerUser}:ready`
  const previousAdventureEvent = adventureProgress.nodeIndex > 0 ? pickPracticeAdventureEvent(adventureSeed, adventureProgress.nodeIndex - 1) : undefined
  const adventureEvent = pickPracticeAdventureEvent(adventureSeed, adventureProgress.nodeIndex, previousAdventureEvent?.id)
  /* Reaction files are account/world scoped.  Do not let an older world version
     (or a previous custom protagonist) win a generic variant lookup after a
     character/world switch; the static approved/fallback character remains safe. */
  const currentWorld = findAccount(timerUser)?.profile?.world
  const currentCharacterId = protagonist.id ?? currentWorld?.protagonist.id
  const adventureReaction = generatedAssets.find((asset) => asset.kind === 'avatar-reaction'
    && asset.variant === adventureEvent.reactionVariant
    && Boolean(currentWorld && asset.worldId === currentWorld.worldId)
    && (protagonist.approvedVersion
      ? asset.generationVersion === protagonist.approvedVersion
      : Boolean(currentWorld && asset.generationVersion === currentWorld.generationVersion))
    && Boolean(currentCharacterId && asset.characterId === currentCharacterId)
    && asset.status === 'ready'
    && Boolean(asset.assetUrl))
  const eligibleServerReactions = serverAssetTasks.filter((task) => {
    if (task.kind !== 'avatar-reaction' || task.status !== 'succeeded' || !task.assetPath) return false
    if (!currentCharacterId || task.characterId !== currentCharacterId) return false
    if (protagonist.approvedVersion && task.generationVersion !== protagonist.approvedVersion) return false
    return currentWorld?.worldId
      ? task.worldId === currentWorld.worldId || task.worldId === 'character-roster'
      : task.worldId === 'character-roster'
  })
  /* Prefer the exact node animation.  If the session seed changes while the
     score/session hydrates and that node has no generated file, keep using an
     approved action from this same character rather than flashing the idle
     fallback or borrowing another account's art. */
  const serverAdventureReaction = eligibleServerReactions.find((task) => isPracticeAdventureAssetForCharacter(
    task,
    adventureEvent,
    currentCharacterId,
    currentWorld?.worldId,
    protagonist.approvedVersion,
  )) ?? eligibleServerReactions[0]

  /* 练习计时反应彩蛋:进度节点推进时随机触发一次(见 usePracticeProgressReaction);
     素材优先级:自定义主角已批准的 avatar-reaction 生成图(服务端任务 → 本地队列)
     → 官方默认角色已生成的动作图(白名单内) → 诚实回退静态立绘+台词。 */
  const practiceReaction = usePracticeProgressReaction({
    running: Boolean(session?.running),
    nodeIndex: adventureProgress.nodeIndex,
    protagonistName: protagonist.name,
    companionName: currentWorld?.companions[0]?.name,
  })
  const practiceReactionVariant = practiceReaction ? practiceReaction.id.replace('reaction-', '') : ''
  const serverPracticeReaction = practiceReaction
    ? eligibleServerReactions.find((task) => task.variant === practiceReactionVariant)
    : undefined
  const localPracticeReaction = practiceReaction ? generatedAssets.find((asset) => asset.kind === 'avatar-reaction'
    && asset.variant === practiceReactionVariant
    && Boolean(currentWorld && asset.worldId === currentWorld.worldId)
    && (protagonist.approvedVersion
      ? asset.generationVersion === protagonist.approvedVersion
      : Boolean(currentWorld && asset.generationVersion === currentWorld.generationVersion))
    && Boolean(currentCharacterId && asset.characterId === currentCharacterId)
    && asset.status === 'ready'
    && Boolean(asset.assetUrl)) : undefined
  const practiceReactionAsset = serverPracticeReaction?.assetPath
    ? mediaAssetUrl(serverPracticeReaction.assetPath)
    : localPracticeReaction?.assetUrl ?? officialReactionAssetUrl(protagonist.templateId, practiceReactionVariant) ?? undefined

  /* 开始/暂停/继续:幂等(重复开始不新建会话);开始时其它曲谱的 running 会话自动暂停(防多会话) */
  const toggleTimer = () => {
    if (session?.running) setSession(pausePracticeSession(timerUser, timerScoreKey))
    else if (session) {
      void playPracticeCue('start')
      setSession(resumePracticeSession(timerUser, timerScoreKey))
    }
    else {
      void playPracticeCue('start')
      const { session: started, pausedOthers } = startPracticeSession(timerUser, timerScoreKey)
      setSession(started)
      if (pausedOthers.length > 0) setNotice({ key: 'otherTimerPaused' })
    }
  }
  /* 把已结束会话写进本地 sessions(跨午夜按用户时区拆分,与服务端同算法,幂等键级去重);
     只写 IDB,pieceSeconds 由调用方合并进自己的 update,避免覆盖并发进度。 */
  const recordEndedSession = async (ended: EndedPracticeSession, scoreTitle: string) => {
    if (ended.seconds < 1) return
    const segments = splitSessionByLocalDate(practiceTimezone, Date.parse(ended.startedAt), Date.parse(ended.endedAt))
    await putRecords('sessions', segments.map((segment) => ({
      id: timerUser === 'guest' ? `timer:${ended.sessionId}:${segment.date}` : `u:${timerUser}:timer:${ended.sessionId}:${segment.date}`,
      sessionId: ended.sessionId,
      canonicalCompletionId: ended.canonicalCompletionId,
      contractVersion: ended.contractVersion,
      mutationId: ended.mutationId,
      completionSeconds: ended.seconds,
      activity: ended.activity,
      rewardDate: ended.rewardDate,
      cardDate: ended.cardDate,
      date: segment.date,
      seconds: segment.seconds,
      goalActiveIntervals: ended.goalActiveIntervals,
      source: 'timer',
      scoreKey: ended.scoreKey === 'unselected' ? '' : ended.scoreKey,
      scoreTitle,
      startedAt: segment.startedAt,
      endedAt: segment.endedAt,
      synced: ended.syncResult === 'sent',
    })))
    // Server resync can arrive before this local commit, including during check-in.
    onSessionSaved?.()
    requestProgressResync()
  }
  /* 「结束并保存」(keepOnFailure=true):连离线队列都写不进时恢复为暂停态,时长不清零、可重试。 */
  const saveCurrentSession = async () => {
    const title = piece?.title ?? '当前曲目'
    const identityRevision = getSessionRevision()
    const ended = await endPracticeSession(timerUser, timerScoreKey, {}, {
      serverScoreId: piece?.serverId ?? null,
      timezone: practiceTimezone,
      keepOnFailure: true,
      onSynced: () => requestProgressResync(),
    })
    if (!ended || getSessionRevision() !== identityRevision || (currentSessionUsername() ?? 'guest') !== timerUser || !mountedRef.current) return
    if (ended.syncResult === 'failed') {
      setSession(loadPracticeSession(timerUser, timerScoreKey))
      setNotice({ key: 'saveFailed' })
      return
    }
    void playPracticeCue('finish')
    if (ended.syncResult === 'skipped') { setSession(null); return }
    if (ended.syncResult === 'queued') markProgressPendingLocal()
    let localRecordFailed = false
    try {
      await recordEndedSession(ended, title)
    } catch {
      // 服务端已收到(或已排队),仅本机流水写入失败:计时未丢,明确提示
      localRecordFailed = true
      setNotice({ kind: 'saved-practice', eventId: ended.sessionId, seconds: ended.seconds, sent: ended.syncResult === 'sent', localRecordFailed: true })
    }
    if (getSessionRevision() !== identityRevision || (currentSessionUsername() ?? 'guest') !== timerUser || !mountedRef.current) return
    if (ended.scoreKey !== 'unselected') update(recordPieceSeconds(progress, ended.scoreKey, ended.seconds))
    setSession(null)
    refreshSavedToday()
    setNotice({ kind: 'saved-practice', eventId: ended.sessionId, seconds: ended.seconds, sent: ended.syncResult === 'sent', localRecordFailed })
  }
  /* 「重新计时」:显式放弃当前会话(不上送、不计时长) */
  const resetTimer = () => {
    discardPracticeSession(timerUser, timerScoreKey)
    setSession(null)
  }
  // Rewards are acknowledged only by the server; queued writes retain their frozen source.
  const completeCheckin = async () => {
    if (checkinBusy || currentScoreLoading || currentScoreError) return
    setCheckinBusy(true)
    const owner = timerUser
    const identityRevision = getSessionRevision()
    const stillOwner = () => getSessionRevision() === identityRevision && (currentSessionUsername() ?? 'guest') === owner && mountedRef.current
    const title = piece?.title ?? '当前曲目'
    try {
      const ended = await endPracticeSession(owner, timerScoreKey, {}, {
        serverScoreId: piece?.serverId ?? null, timezone: practiceTimezone, keepOnFailure: true,
      })
      if (!stillOwner()) return
      if (ended?.syncResult === 'failed') {
        setSession(loadPracticeSession(owner, timerScoreKey))
        setNotice({ key: 'goalSync.failed' })
        return
      }
      setSession(null)
      if (ended && ended.seconds > 0 && ended.syncResult !== 'skipped') {
        await recordEndedSession(ended, title)
        if (!stillOwner()) return
        if (ended.scoreKey !== 'unselected') update(recordPieceSeconds(progress, ended.scoreKey, ended.seconds))
        void playPracticeCue('finish')
      }
      refreshSavedToday()
      const currentRecords = await getAllRecords<SessionRecordLite>('sessions')
      if (!stillOwner()) return
      const priorLocal = currentRecords.filter((item) => item.sessionId && item.contractVersion === 2
        && (item.rewardDate ? item.rewardDate === today : item.date === today))
        .sort((a, b) => (b.endedAt ?? '').localeCompare(a.endedAt ?? ''))[0]
      const priorCloud = goal.completions.filter((item) => item.contractVersion === 2 && item.rewardDate === today)
        .sort((a, b) => b.completedAt.localeCompare(a.completedAt))[0]
      const source = ended && ended.seconds > 0 && ended.syncResult !== 'skipped' ? ended : priorLocal
      const pendingSourceMutation = source && ('syncResult' in source ? source.syncResult === 'queued' : source.synced !== true)
        ? source.mutationId ?? `timer:${source.sessionId}` : undefined
      const eventId = source?.sessionId ?? priorCloud?.refs[0] ?? priorCloud?.canonicalCompletionId
      const v2 = source?.contractVersion === 2 || (!source && priorCloud?.contractVersion === 2)
      const sourceSeconds = ended?.seconds || priorLocal?.completionSeconds || priorCloud?.seconds || 0
      const minutes = Math.max(1, Math.round((v2 ? sourceSeconds : todayTotalSeconds) / 60))
      const result = await syncOrEnqueue({
        path: '/checkins',
        body: v2 && eventId ? { contractVersion: 2, completionId: eventId, source: 'timer', minutes }
          : { date: today, source: 'timer', minutes, ...(eventId ? { completionId: eventId } : {}) },
        idempotencyKey: v2 && eventId ? `checkin-v2:${eventId}` : `checkin:${today}`,
        ...(pendingSourceMutation ? { dependsOn: [pendingSourceMutation] } : {}),
      }, {
        onSent: (response) => {
          if (!stillOwner()) return
          const accepted = response as CreateCheckinResult
          const rewardDate = accepted.rewardDate ?? accepted.checkin?.date
          if (!rewardDate || !accepted.checkin) return
          const checkIns = progress.checkIns.some((item) => item.date === rewardDate)
            ? progress.checkIns : [...progress.checkIns, { date: rewardDate, source: 'manual' as const, minutes }]
          const withPiece = ended && ended.seconds > 0 && ended.scoreKey !== 'unselected'
            ? recordPieceSeconds(progress, ended.scoreKey, ended.seconds) : progress
          update({ ...withPiece, checkIns, points: accepted.points, streak: accepted.streak ?? progress.streak })
          recordPoints((accepted.awarded ?? []).map((row) => ({ type: row.type as PointLedgerInput['type'], amount: row.amount, referenceId: row.referenceId })))
          if (accepted.chest) void chestFlow.refresh()
          setNotice({ kind: 'checkin', rewardDate, cardDate: accepted.cardDate ?? cardDate, qualificationPending: accepted.dailyKnowledgeCardQualification?.status === 'pending' })
        },
        onSynced: () => requestProgressResync(),
      })
      if (!stillOwner()) return
      if (result === 'queued') { markProgressPendingLocal(); setNotice({ key: 'goalSync.pending' }) }
      else { void refreshProgressSyncState(); requestProgressResync() }
    } catch (error) {
      if (stillOwner()) { setSession(loadPracticeSession(owner, timerScoreKey)); setNotice(error instanceof Error ? { raw: error.message } : { key: 'goalSync.failed' }) }
    } finally { if (stillOwner()) setCheckinBusy(false) }
  }
  const warmupHostRef = useRef<HTMLDivElement>(null)
  const [chestV2Unsupported, setChestV2Unsupported] = useState(false)
  useEffect(() => {
    if (!FEATURE_FLAGS['chest-opening-v2']) return
    let cancelled = false
    setChestV2Unsupported(false)
    void fetchDailyChestV2().catch((cause) => {
      if (!cancelled && cause instanceof ApiError && cause.status === 404) {
        setChestV2Unsupported(true)
      }
    })
    return () => { cancelled = true }
  }, [today])
  useEffect(() => {
    try {
      if (window.sessionStorage.getItem('tingxian-open-warmup') !== '1') return
      window.sessionStorage.removeItem('tingxian-open-warmup')
      const toggle = warmupHostRef.current?.querySelector<HTMLButtonElement>('.guitar-warmup-toggle[aria-expanded="false"]')
      toggle?.click()
      warmupHostRef.current?.scrollIntoView?.({ behavior: 'smooth', block: 'nearest' })
    } catch { /* sessionStorage unavailable */ }
  }, [])
  const showGoalSyncNote = !goal.fresh || goal.estimatedSeconds > 0 || goal.incomplete
  return <main className="view-practice page practice-hub-page practice-v7">
    <div ref={warmupHostRef}>
      <PracticeWarmupDrawer />
    </div>
    {/* 英雄区:主角展示与账号绑定；未确认素材由统一展示层提供稳定角色兜底。 */}
    <section className="page-title practice-hero">
      <div className="practice-hero-copy">
        <p>{p('heroKicker')}</p>
        <h1>{p('heroTitle')}</h1>
        <span>{p('heroDescription')}</span>
      </div>
      <div className="practice-hero-art" aria-hidden="true">
        <span className="practice-hero-bubble">{p('heroBubble')}</span>
        <CutoutImage className="practice-hero-girl" src={protagonist.asset} alt="" fallbackKind="character" />
      </div>
    </section>
    {practicePreset && (
      <div
        className="notice practice-preset-banner"
        role="status"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          gap: '12px',
          background: '#FFFBEB',
          borderColor: '#FCD34D',
          color: '#78350F',
          borderRadius: '14px',
          padding: '10px 14px',
          marginBottom: '12px',
        }}
      >
        <span style={{ fontWeight: 700, fontSize: '14px', lineHeight: 1.45 }}>
          {statsLangEn
            ? `🎸 AI Tutor drill loaded: ${practicePreset.title}${practicePreset.bpm ? ` · ${practicePreset.bpm} BPM` : ''}${practicePreset.minutes ? ` · ${practicePreset.minutes} min` : ''}`
            : `🎸 已载入 AI 助教微练习：${practicePreset.title}${practicePreset.bpm ? ` · ${practicePreset.bpm} BPM` : ''}${practicePreset.minutes ? ` · ${practicePreset.minutes} 分钟` : ''}`}
        </span>
        <button
          type="button"
          className="quiet"
          aria-label={statsLangEn ? 'Dismiss practice preset' : '关闭微练习提示'}
          onClick={() => setPracticePreset(null)}
          style={{
            minWidth: '32px',
            minHeight: '32px',
            padding: '4px',
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            flexShrink: 0,
          }}
        >
          <X size={16} aria-hidden="true" />
        </button>
      </div>
    )}
    {notice && <p className="notice" role="status">{renderNotice(notice)}</p>}
    {/* 打卡是手动动作:练满目标后出现「完成今日打卡」按钮,文案必须与真实行为一致(不自动打卡) */}
    <GuideLine role="coach">{p(done ? 'guideDone' : 'guideReady')}</GuideLine>
    <div className="practice-layout">
      {/* 当前曲谱与工具组共享一排，阅读与键盘顺序保持一致。 */}
      <section className="practice-now-card" aria-label={p('currentScore')}>
        {piece ? <>
          <div className="practice-now-head">
            <img className="practice-now-guitar" src={GUITAR_PROP_ASSET} alt="" aria-hidden="true" />
            <div className="practice-now-heading">
              <span className="practice-piece-title-row">
                <b className="practice-piece-title" title={piece.title}>{piece.title}</b>
                <span className="practice-kind-pill">{p(piece.sourceKind === 'pdf' ? 'pdfScore' : piece.sourceKind === 'image' ? 'photoScore' : 'tabScore')}</span>
              </span>
              <small className="practice-piece-meta">{p('pieceMeta', { duration: pieceSeconds > 0 ? duration(pieceSeconds) : p('notTimed'), techniques: piece.techniqueIds.length ? piece.techniqueIds.map(techniqueName).join(techniqueSeparator) : p('pendingTechnique') })}</small>
            </div>
            <div className="practice-now-tools">
              <button type="button" className="practice-tool-btn" onClick={() => { setFocusScore(true); setZoomOpen(true) }}>
                <Music2 size={19} aria-hidden="true" /><span>{statsLangEn ? 'Focus on score' : '专注看谱'}</span>
              </button>
              <button type="button" className="practice-tool-btn practice-change-btn" onClick={() => setPickerOpen(true)}>
                <Repeat2 size={15} className="practice-change-icon" aria-hidden="true" />
                <span>{p('changeScore')}</span>
                <ChevronRight size={15} className="practice-change-chevron" aria-hidden="true" />
              </button>
              <button type="button" className="practice-tool-btn practice-tool-desktop" onClick={() => onView('import')}>
                <CloudUpload size={19} aria-hidden="true" />
                <span>{p('uploadScore')}</span>
              </button>
            </div>
          </div>
          {scoreImageUrl || piece.sourceKind === 'pdf'
            ? <button type="button" className={`practice-score-thumb${piece.isSeededExample ? ' is-seeded-example' : ''}`} onClick={() => setZoomOpen(true)} aria-label={p('zoomScore')}>
                {scoreImageUrl && piece.sourceKind !== 'pdf' ? <img src={scoreImageUrl} alt={p('scoreAlt', { title: piece.title })} /> : <span className="practice-score-placeholder">PDF</span>}
                <span className="practice-score-zoom-hint">{p('clickZoom')}</span>
              </button>
            : piece.isSeededExample && previewDraft
              ? <button type="button" className={`practice-score-thumb practice-score-tab-preview${exampleArtFailed ? '' : ' has-example-art'}`} onClick={() => setZoomOpen(true)} aria-label={p('zoomExample')}>
                {exampleArtFailed ? <>
                  <span className="practice-score-tab-kicker">{p('exampleTab')}</span>
                  <GuitarScorePreview draft={previewDraft} showTitle={false} controls={false} />
                </> : <img
                  className="practice-score-example-art"
                  src={SEEDED_EXAMPLE_SCORE_ASSET}
                  alt={p('scoreAlt', { title: piece.title })}
                  onError={() => setExampleArtFailed(true)}
                />}
                <span className="practice-score-zoom-hint">{p('clickZoom')}</span>
              </button>
            : previewDraft
              ? <button type="button" className="practice-score-thumb" onClick={() => setZoomOpen(true)} aria-label={p('zoomScore')}><span className="practice-score-placeholder">{p('sourceUnavailable')}</span></button>
              : piece.draft
                ? <button type="button" className="practice-score-thumb" onClick={() => setZoomOpen(true)} aria-label={p('zoomScore')}><span className="practice-score-placeholder">{p('previewUnavailable')}</span></button>
                : <button type="button" className="practice-score-thumb" onClick={() => setZoomOpen(true)} aria-label={p('zoomScore')}><span className="practice-score-placeholder">TAB</span></button>}
        </> : currentScoreLoading ? <div className="practice-score-loading" role="status" aria-busy="true">{p('loadingScore')}</div> : currentScoreError ? <div className="practice-score-empty practice-score-error" role="alert">
          <div className="practice-score-empty-copy">
            <p>{scoreLoadFailedText}</p>
            <button type="button" className="primary" onClick={() => setCurrentScoreAttempt((attempt) => attempt + 1)}><RotateCcw size={16} />{scoreRetryLabel}</button>
          </div>
        </div> : <div className="practice-score-empty">
          {emptyArtFailures < 2 && <img
            className="practice-score-empty-art"
            src={emptyArtFailures ? './assets/generated/metronome-practice-empty-20260922-v1.png' : PRACTICE_EMPTY_ART_ASSET}
            alt=""
            aria-hidden="true"
            data-fallback-applied="1"
            onError={() => setEmptyArtFailures((count) => Math.min(2, count + 1))}
          />}
          <div className="practice-score-empty-copy">
            <b>{p('noScore')}</b>
            <p>{p('noScoreDescription')}</p>
            <button type="button" className="primary" onClick={() => onView('import')}><Upload size={16} />{p('uploadScore')}</button>
          </div>
        </div>}
      </section>
      <aside className="practice-tools-group" aria-label={p('tools')}>
        <section className="practice-timer-card" aria-label={p('timerTitle')}>
          <div className="practice-timer-card-head">
            <h2>{p('timerTitle')}</h2>
            <button type="button" className="practice-history-link" onClick={() => onView('calendar')}>
              <History size={14} aria-hidden="true" />
              {p('history')}
              <ChevronRight size={14} aria-hidden="true" />
            </button>
          </div>
          <PracticeTimerPanel
            session={session}
            elapsedSeconds={elapsedSeconds}
            todayTotalSeconds={todayTotalSeconds}
            checkinTotalSeconds={accountingTodayTotalSeconds}
            goalMinutes={goalMinutes}
            done={done}
            busy={checkinBusy || currentScoreLoading || currentScoreError}
            onToggle={toggleTimer}
            onSave={() => void saveCurrentSession()}
            onReset={resetTimer}
            onCheckin={() => void completeCheckin()}
            onGoVideo={() => onView('video')} />
          <p className={`practice-goal-sync${showGoalSyncNote ? '' : ' sr-only'}`}>{t(goal.fresh ? 'goalSync.saved' : 'goalSync.cached')}{goal.estimatedSeconds > 0 ? ` · ${t('goalSync.estimate')}` : ''}{goal.incomplete ? ` · ${t('goalSync.partial')}` : ''}</p>
          <section className="practice-server-stats" aria-label={practiceStatsTitle}>
            <b>{practiceStatsTitle}</b>
            {serverStats
              ? <span>{t('app.serverStats.today', { minutes: Math.floor(serverStats.todaySeconds / 60) })} · {t('app.serverStats.week', { minutes: Math.floor(serverStats.weekSeconds / 60) })}</span>
              : <span>{t('app.serverStats.unavailable')} · {practiceStatsFallback}</span>}
          </section>
          {done && <p className="practice-done-note"><Check size={15} />{p('checkedIn')}</p>}
          {FEATURE_FLAGS['chest-opening-v2'] && !chestV2Unsupported
            ? <ChestEntryCard
                key={done ? 'checked-in' : 'pending'}
                goalProgress={{ todaySeconds: todayTotalSeconds, goalMinutes }}
                onClaimed={() => { requestProgressResync(); onChestReaction() }}
              />
            : <DailyChestEntry chest={chestFlow} />}
          <img className="practice-timer-metronome" src={METRONOME_ART_ASSET} alt="" aria-hidden="true" />
        </section>
        <div className="practice-audio-tools">
          <div className="duo-practice-toolbox-bar">
            <button
              type="button"
              className="duo-practice-toolbox-btn"
              onClick={() => openToolbox('tuner')}
            >
              🎸 {statsLangEn ? 'Quick Tuner' : '一键调音'}
            </button>
            <button
              type="button"
              className="duo-practice-toolbox-btn"
              onClick={() => openToolbox('metronome')}
            >
              <Music2 size={16} aria-hidden="true" />
              {statsLangEn ? 'Beat Toolbox' : '打拍工具箱'}
            </button>
          </div>
          <PracticeMetronome
            state={metronomeState}
            error={renderNotice(metronomeError)}
            onUpdate={updateMetronome}
            onToggle={toggleMetronome}
            onTestSound={testMetronomeSound}
            voicePacks={voicePacks}
            voicePackId={voicePackId}
            onVoicePackChange={chooseVoicePack}
            onToggleMute={() => updateMetronome({ volume: metronomeState.volume > 0 ? 0 : audibleMetronomeVolumeRef.current })}
          />
        </div>
      </aside>
      <div className="practice-cheer" aria-hidden="true">
        <div className="practice-cheer-frame">
          <img className="practice-cheer-scene" src="./assets/generated/practice-encouragement-garden-20261023.webp" alt="" loading="lazy" decoding="async" />
          <span className="practice-cheer-bubble">{p('cheer')}</span>
          <CutoutImage className="practice-cheer-panda" src={protagonist.asset} alt="" fallbackKind="character" loading="lazy" decoding="async" />
        </div>
      </div>
      <PracticeAdventureSection
        session={session}
        elapsedSeconds={elapsedSeconds}
        todayTotalSeconds={todayTotalSeconds}
        goalMinutes={goalMinutes}
        protagonist={protagonist}
        reactionAsset={serverAdventureReaction?.assetPath ? mediaAssetUrl(serverAdventureReaction.assetPath) : adventureReaction?.assetUrl}
        stageReaction={practiceReaction}
        stageReactionAsset={practiceReactionAsset} />
      <section
        className="practice-action-grid"
        aria-label={p('moreFeatures')}
        style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(min(240px, 100%), 1fr))' }}
      >
        <button type="button" className="practice-action-card tint-green" onClick={() => onView('video')}>
          <span className="practice-action-icon" aria-hidden="true"><Video size={22} /></span>
          <span className="practice-action-text"><b>{p('uploadVideo')}</b><span>{p('uploadVideoDescription')}</span></span>
          <ChevronRight className="practice-action-chevron" size={17} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="practice-action-card tint-cream"
          style={{ gridColumn: 'auto' }}
          onClick={() => {
            const libraryCard = document.getElementById('practice-library')
            if (libraryCard) libraryCard.scrollIntoView?.({ behavior: 'smooth', block: 'start' })
            else setPickerOpen(true)
          }}
        >
          <span className="practice-action-icon" aria-hidden="true"><ListMusic size={22} /></span>
          <span className="practice-action-text"><b>{p('myPieces')}</b><span>{p('manageScores')}</span></span>
          <ChevronRight className="practice-action-chevron" size={17} aria-hidden="true" />
        </button>
      </section>
      {/* 我的曲谱库:当前曲目带徽标;非当前谱可切换、两次点按删除 */}
        {(piece || library.length > 0) && <section className="practice-library" id="practice-library" aria-label={p('scoreLibrary')}>
          <div className="practice-library-head">
            <h2>{p('myLibrary')}</h2>
            <span className="practice-library-actions">
              {library.length > 0 && <><small>{p('savedScores', { count: library.length })}</small><button type="button" className="practice-library-all" onClick={() => setPickerOpen(true)}>{p('allScores')}<ChevronRight size={14} aria-hidden="true" /></button></>}
              <button type="button" className="practice-library-upload" onClick={() => onView('import')}><CloudUpload size={17} aria-hidden="true" />{p('uploadScore')}</button>
            </span>
          </div>
          <div className="practice-library-list">
            {library.map((score) => {
              /* 跨设备服务端行可能暂时没有 scoreKey；serverId 是更稳定的当前指针。
                 title 只作为旧离线记录的最后回退，不能单独决定两首同名曲。 */
              const isCurrent = Boolean(piece && (
                (score.serverId && piece.serverId && score.serverId === piece.serverId)
                || (score.scoreKey && piece.scoreKey && score.scoreKey === piece.scoreKey)
                || (!score.serverId && !piece.serverId && score.title === piece.title)
              ))
              const seconds = pieceSecondsFor(progress, score.scoreKey)
              // Keep the library row on the same authoritative snapshot as the
              // current-score panel. Older cached rows can miss detected ids even
              // after the current score has been hydrated from the server.
              const techniqueIds = isCurrent
                ? (piece?.techniqueIds ?? [])
                : (score.detectedTechniqueIds ?? [])
              return <div key={score.id} className={`practice-library-chip${isCurrent ? ' is-current' : ''}`}>
                <button type="button" className="practice-library-main" disabled={isCurrent} onClick={() => switchTo(score)} aria-current={isCurrent ? 'true' : undefined}>
                  <img className="practice-library-thumb" src={GUITAR_PROP_ASSET} alt="" aria-hidden="true" />
                  <span className="practice-library-text">
                    <b title={score.title}>{score.title}</b>
                    <small className={isCurrent ? 'practice-library-badge' : undefined}>{isCurrent && <Crown size={12} aria-hidden="true" />}{isCurrent ? p('currentPiece') : p('practiced', { duration: seconds > 0 ? duration(seconds) : p('zeroMinutes') })}</small>
                    <small className="practice-library-tech" title={techniqueIds.length ? techniqueIds.map(techniqueName).join(techniqueSeparator) : p('techniquesPending')}>{techniqueIds.length ? techniqueIds.map(techniqueName).join(techniqueSeparator) : p('techniquesPending')}</small>
                  </span>
                  <ChevronRight className="practice-library-chevron" size={18} aria-hidden="true" />
                </button>
                {!isCurrent && <button type="button" className={`practice-library-delete${confirmDeleteId === score.id ? ' is-confirm' : ''}`} aria-label={p('deleteScore', { title: score.title })} onClick={() => removeScore(score)}>
                  {confirmDeleteId === score.id ? p('confirmDelete') : '✕'}
                </button>}
              </div>
            })}
          </div>
        </section>}
    </div>
    {/* P3 原图查看器:有本地媒体(照片/PDF)或内置示例展示图时用支持缩放/翻页的查看器;无图老谱回退六线谱预览。
        谱面切换:仅当草稿带真实六线谱事件时传入 tabDraft,查看器才会出现「原谱/六线谱」切换。 */}
    {zoomOpen && !exampleArtFailed && (scoreViewerSrc || previewDraft) && <ScoreViewer
      title={piece?.title ?? p('currentPiece')}
      subtitle={piece ? `${p(piece.sourceKind === 'pdf' ? 'pdfScore' : piece.sourceKind === 'image' ? 'photoScore' : 'exampleScore')}${piece.techniqueIds.length ? ` · ${piece.techniqueIds.map(techniqueName).join(techniqueSeparator)}` : ''}` : undefined}
      kind={piece?.sourceKind === 'pdf' ? 'pdf' : 'image'}
      src={scoreViewerSrc}
      pageCount={piece?.pageCount}
      tabDraft={previewDraft}
      initiallyFocused={focusScore}
      timer={{
        elapsedSeconds,
        running: Boolean(session?.running),
        canFinish: elapsedSeconds > 0 && !checkinBusy,
        onToggle: toggleTimer,
        onFinish: () => void saveCurrentSession(),
      }}
      metronome={{
        state: metronomeState,
        error: renderNotice(metronomeError),
        onToggle: toggleMetronome,
        onStop: () => metronomeRef.current?.stop(),
        onBpmChange: (bpm) => updateMetronome({ bpm }),
        onVolumeChange: (volume) => updateMetronome({ volume }),
        onTestSound: testMetronomeSound,
      }}
      onClose={() => { setZoomOpen(false); setFocusScore(false) }} />}
    {/* 内置示例展示图缺失且无六线谱草稿时的诚实回退 */}
    {zoomOpen && piece?.isSeededExample && exampleArtFailed && <AppDialog label={p('exampleInfo')} overlayClassName="score-zoom-overlay" onClose={() => setZoomOpen(false)}>
      <div className="score-zoom-tab score-zoom-recovery" onClick={(event) => event.stopPropagation()}>
        <b>{p('exampleReady')}</b>
        <p>{p('exampleRecovery')}</p>
        <button type="button" className="sd-btn sd-btn-primary" onClick={() => { setZoomOpen(false); onView('import') }}>{p('uploadPhotoPdf')}</button>
      </div>
      <span className="score-zoom-hint">{p('dismissHint')}</span>
      <button type="button" className="score-zoom-close" aria-label={p('closeExample')} onClick={() => setZoomOpen(false)}>✕</button>
    </AppDialog>}
    {zoomOpen && !scoreViewerSrc && !previewDraft && piece?.draft && !piece.isSeededExample && <AppDialog label={p('scoreDialog')} overlayClassName="score-zoom-overlay" onClose={() => setZoomOpen(false)}>
      <div className="score-zoom-tab score-zoom-recovery" onClick={(event) => event.stopPropagation()}>
        <b>{p('oldPreviewUnavailable')}</b>
        <p>{p('oldPreviewRecovery')}</p>
        <button type="button" className="sd-btn sd-btn-primary" onClick={() => { setZoomOpen(false); onView('import') }}>{p('reuploadScore')}</button>
      </div>
      <span className="score-zoom-hint">{p('dismissHint')}</span>
      <button type="button" className="score-zoom-close" aria-label={p('closeScore')} onClick={() => setZoomOpen(false)}>✕</button>
    </AppDialog>}
    {/* P3「更换曲谱」选择器:点选只动 isCurrent;删除当前谱在选择器内被拦截并提示 */}
    {pickerOpen && <ScorePicker
      scores={library}
      loading={libraryLoading}
      error={libraryError}
      onRetry={() => { void loadLibrary() }}
      currentScoreKey={piece?.scoreKey}
      onSelect={(score) => { setPickerOpen(false); switchTo(score) }}
      onDelete={(score) => deleteScoreNow(score)}
      onClose={closeScorePicker} />}
    {(!FEATURE_FLAGS['chest-opening-v2'] || chestV2Unsupported) && chestFlow.opened && <DailyChestPop result={chestFlow.opened} onClose={() => { chestFlow.closeOpened(); onChestReaction() }} />}
    <PracticeToolboxDrawer
      open={toolboxOpen}
      defaultTab={toolboxTab}
      username={timerUser}
      metronomeController={metronomeRef.current ?? undefined}
      loadVoicePacks={() => Promise.resolve(voicePacks)}
      onClose={() => setToolboxOpen(false)}
      onOpenSoundLab={() => {
        setToolboxOpen(false)
        setPlaygroundTab('strings')
      }}
    />
    {playgroundTab !== null && (
      <GuitarPlaygroundModal
        open={playgroundTab !== null}
        initialTab={playgroundTab ?? 'strings'}
        onClose={() => setPlaygroundTab(null)}
        onStartPractice={() => setPlaygroundTab(null)}
      />
    )}
  </main>
}

/* ── 视频点评:本地上传弹奏视频 → 解码出 PCM → analyzePerformancePcm 本地分析。
   诚实原则:报告页只渲染分析核心返回的 summary/metrics/verdicts,UI 不自行编造评语;
   解码器可注入(App 的 videoDecoder prop),便于测试 mock 与未来替换实现。 ── */
