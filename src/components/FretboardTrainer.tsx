import { useEffect, useId, useRef, useState } from 'react'
import { MotionConfig, motion } from 'motion/react'
import { useTranslation } from 'react-i18next'
import type { TFunction } from 'i18next'
import { PRACTICE_CUES_CHANGED, playPracticeCue, practiceCuesEnabled, setPracticeCuesEnabled } from '../lib/audio/practiceCues'
import { playGuitarNote } from '../lib/guitarAudio'

export type TrainerMode = 'find-note' | 'identify-position' | 'interval' | 'locate-interval' | 'key' | 'triad'
type OrderMode = 'chromatic' | 'fifths'
type DirectionMode = 'ascending' | 'descending'
type TriadQuality = 'major' | 'minor' | 'augmented' | 'diminished'
type TriadInversion = 'root' | 'first' | 'second'
type Stats = { correct: number; attempts: number; streak: number; best: number; totalDurationMs: number; byMode: Partial<Record<TrainerMode, { correct: number; attempts: number }>>; history: Array<{ at: string; mode: TrainerMode; correct: boolean; durationMs?: number }> }
export type TrainingSettings = { firstFret: number; lastFret: number; stringIndex: number | null; naturalOnly: boolean; intervalSpan: number; intervalDirection: DirectionMode; answerMode: 'four-choices' | 'all-notes' }
export type TrainerRoundResult = { answered: number; correct: number; durationMs: number }
export type TrainerCourse = { title: string; mode: TrainerMode; settings: Partial<TrainingSettings> }

const NOTES = ['C', 'C♯', 'D', 'D♯', 'E', 'F', 'F♯', 'G', 'G♯', 'A', 'A♯', 'B']
const NATURAL_NOTES = ['C', 'D', 'E', 'F', 'G', 'A', 'B']
const STRINGS = ['E', 'B', 'G', 'D', 'A', 'E']
const STRING_ROOTS = [4, 11, 7, 2, 9, 4]
const MAJOR_SCALE = [0, 2, 4, 5, 7, 9, 11]
const FIFTHS = ['C', 'G', 'D', 'A', 'E', 'B', 'F♯', 'C♯', 'G♯', 'D♯', 'A♯', 'F']
const TRIAD_OFFSETS: Record<TriadQuality, [number, number]> = { major: [4, 7], minor: [3, 7], augmented: [4, 8], diminished: [3, 6] }
const MODES: TrainerMode[] = ['find-note', 'identify-position', 'interval', 'locate-interval', 'key', 'triad']
const ROUND_SIZE = 10

type Question = { targetNote: string; stringIndex: number; fret: number; root: string; interval: number; anchorFret?: number; anchorStringIndex?: number; degree?: number; direction?: DirectionMode; triadQuality?: TriadQuality; inversion?: TriadInversion; choices: string[] }
type Round = { answered: number; correct: number; mistakes: Question[] }
type Feedback = 'board' | 'choices' | 'settingsApplied' | 'review' | 'reviewDone' | 'correct' | 'wrong'

const DEFAULT_SETTINGS: TrainingSettings = { firstFret: 0, lastFret: 12, stringIndex: null, naturalOnly: false, intervalSpan: 12, intervalDirection: 'ascending', answerMode: 'four-choices' }

function noteAt(stringIndex: number, fret: number) { return NOTES[(STRING_ROOTS[stringIndex] + fret) % 12] }
function randomInt(max: number) { return Math.floor(Math.random() * max) }
function shuffled<T>(items: T[]) { const result = [...items]; for (let index = result.length - 1; index > 0; index -= 1) { const other = randomInt(index + 1); ;[result[index], result[other]] = [result[other], result[index]] }; return result }
function noteChoices(target: string, pool: string[] = NOTES) { return shuffled([target, ...shuffled(pool.filter((note) => note !== target)).slice(0, 3)]) }
function availableNotes(settings: TrainingSettings) { return settings.naturalOnly ? NATURAL_NOTES : NOTES }
function randomString(settings: TrainingSettings) { return settings.stringIndex === null ? randomInt(6) : Math.min(5, Math.max(0, settings.stringIndex)) }
function randomFret(settings: TrainingSettings) { return settings.firstFret + randomInt(settings.lastFret - settings.firstFret + 1) }

type Position = { stringIndex: number; fret: number }
function positionsInScope(settings: TrainingSettings, predicate: (note: string) => boolean = () => true): Position[] {
  const positions: Position[] = []
  const strings = settings.stringIndex === null ? STRINGS.map((_, index) => index) : [randomString(settings)]
  for (const stringIndex of strings) {
    for (let fret = settings.firstFret; fret <= settings.lastFret; fret += 1) {
      if (predicate(noteAt(stringIndex, fret))) positions.push({ stringIndex, fret })
    }
  }
  return positions
}
function randomPosition(settings: TrainingSettings, predicate?: (note: string) => boolean): Position {
  const positions = positionsInScope(settings, predicate)
  if (positions.length) return positions[randomInt(positions.length)]
  // A one-fret range can have no matching natural/target note. Keep the
  // generated question inside the explicit range instead of escaping it.
  return { stringIndex: randomString(settings), fret: settings.firstFret }
}

function makeIntervalQuestion(mode: 'interval' | 'locate-interval', settings: TrainingSettings): Question {
  const stringIndex = randomString(settings)
  const room = Math.max(0, settings.lastFret - settings.firstFret)
  const bounded = Math.min(12, Math.max(0, settings.intervalSpan), room)
  const direction = settings.intervalDirection
  const distance = bounded ? randomInt(bounded) + 1 : 0
  const first = direction === 'ascending' ? settings.firstFret : settings.firstFret + distance
  const last = direction === 'ascending' ? settings.lastFret - distance : settings.lastFret
  const anchorFret = first + randomInt(Math.max(1, last - first + 1))
  const targetFret = direction === 'ascending' ? anchorFret + distance : anchorFret - distance
  const target = noteAt(stringIndex, targetFret)
  return { targetNote: target, stringIndex, fret: targetFret, root: noteAt(stringIndex, anchorFret), interval: distance, anchorFret, anchorStringIndex: stringIndex, direction, choices: mode === 'interval' ? noteChoices(target) : [] }
}

function makeQuestion(mode: TrainerMode, settings: TrainingSettings): Question {
  const stringIndex = randomString(settings); const fret = randomFret(settings); const targetNote = noteAt(stringIndex, fret); const rootIndex = randomInt(12); const root = NOTES[rootIndex]; const interval = (STRING_ROOTS[stringIndex] + fret - rootIndex + 12) % 12
  if (mode === 'find-note') {
    const scopedNotes = [...new Set(positionsInScope(settings, (note) => availableNotes(settings).includes(note)).map((position) => noteAt(position.stringIndex, position.fret)))]
    const findNotes = availableNotes(settings).filter((note) => scopedNotes.includes(note))
    const targetNotes = findNotes.length ? findNotes : availableNotes(settings)
    return { targetNote: targetNotes[randomInt(targetNotes.length)], stringIndex, fret, root, interval, choices: [] }
  }
  if (mode === 'identify-position') {
    const position = randomPosition(settings, (note) => availableNotes(settings).includes(note))
    const scopedNote = noteAt(position.stringIndex, position.fret)
    return { targetNote: scopedNote, stringIndex: position.stringIndex, fret: position.fret, root, interval, choices: noteChoices(scopedNote, availableNotes(settings)) }
  }
  if (mode === 'interval' || mode === 'locate-interval') return makeIntervalQuestion(mode, settings)
  if (mode === 'key') {
    const key = NOTES[rootIndex]; const degree = randomInt(6) + 2; const target = NOTES[(NOTES.indexOf(key) + MAJOR_SCALE[degree - 1]) % 12]
    const matching = positionsInScope(settings, (note) => note === target && (!settings.naturalOnly || NATURAL_NOTES.includes(note)))
    if (matching.length) { const position = matching[randomInt(matching.length)]; return { targetNote: target, stringIndex: position.stringIndex, fret: position.fret, root: key, interval, degree, choices: noteChoices(target, availableNotes(settings)) } }
    // No matching pitch in a deliberately tiny range: keep the visible target
    // inside that range and adjust the key deterministically around the degree.
    const position = randomPosition(settings); const scopedTarget = noteAt(position.stringIndex, position.fret); const scopedKey = NOTES[(NOTES.indexOf(scopedTarget) - MAJOR_SCALE[degree - 1] + 12) % 12]
    return { targetNote: scopedTarget, stringIndex: position.stringIndex, fret: position.fret, root: scopedKey, interval, degree, choices: noteChoices(scopedTarget, availableNotes(settings)) }
  }
  const quality = (['major', 'minor', 'augmented', 'diminished'] as TriadQuality[])[randomInt(4)]; const inversion = (['root', 'first', 'second'] as TriadInversion[])[randomInt(3)]; const [third, fifth] = TRIAD_OFFSETS[quality]; const chord = [rootIndex, (rootIndex + third) % 12, (rootIndex + fifth) % 12]; const lowIndex = inversion === 'root' ? chord[0] : inversion === 'first' ? chord[1] : chord[2]
  const lowNote = NOTES[lowIndex]; const matching = positionsInScope(settings, (note) => note === lowNote && (!settings.naturalOnly || NATURAL_NOTES.includes(note)))
  if (matching.length) { const position = matching[randomInt(matching.length)]; return { targetNote: lowNote, stringIndex: position.stringIndex, fret: position.fret, root: NOTES[rootIndex], interval, triadQuality: quality, inversion, choices: noteChoices(lowNote, availableNotes(settings)) } }
  const position = randomPosition(settings); const scopedLow = noteAt(position.stringIndex, position.fret)
  return { targetNote: scopedLow, stringIndex: position.stringIndex, fret: position.fret, root: NOTES[rootIndex], interval, triadQuality: quality, inversion, choices: noteChoices(scopedLow, availableNotes(settings)) }
}

function initialStats(): Stats { return { correct: 0, attempts: 0, streak: 0, best: 0, totalDurationMs: 0, byMode: {}, history: [] } }
function readJson<T>(key: string): T | undefined { try { const raw = window.localStorage.getItem(key); return raw ? JSON.parse(raw) as T : undefined } catch { return undefined } }
function storageKey(prefix: string) { return `tingxian-fretboard-${prefix}:${window.localStorage.getItem('tingxian-active-account') ?? 'guest'}` }
function readStats(): Stats { const value = readJson<Partial<Stats>>(storageKey('stats')); if (!value) return initialStats(); return { ...initialStats(), ...value, totalDurationMs: value.totalDurationMs ?? 0, byMode: value.byMode ?? {}, history: Array.isArray(value.history) ? value.history.slice(-80) : [] } }
function readSettings(): TrainingSettings { const value = readJson<Partial<TrainingSettings>>(storageKey('settings')); return { ...DEFAULT_SETTINGS, ...value, stringIndex: value?.stringIndex ?? null } }
function writeStorage(prefix: string, value: unknown) { try { window.localStorage.setItem(storageKey(prefix), JSON.stringify(value)) } catch { /* local-only enhancement */ } }

function modeTitle(mode: TrainerMode, question: Question, t: TFunction) {
  return t(`trainer.prompts.${mode}`, {
    note: question.targetNote, string: (question.anchorStringIndex ?? question.stringIndex) + 1,
    fret: question.anchorFret ?? question.fret, root: question.root, degree: question.degree,
    direction: t(`trainer.${question.direction === 'descending' ? 'descending' : 'ascending'}`).toLowerCase(),
    interval: t(`trainer.intervals.${question.interval}`),
    quality: question.triadQuality ? t(`trainer.qualities.${question.triadQuality}`) : '',
    inversion: question.inversion ? t(`trainer.inversions.${question.inversion}`) : '',
  })
}
function answerIsCorrect(mode: TrainerMode, question: Question, answer: string, stringIndex?: number, fret?: number) { return mode === 'locate-interval' ? stringIndex === question.stringIndex && fret === question.fret : answer === question.targetNote }

export function FretboardTrainer({ course, onRoundComplete }: { course?: TrainerCourse; onRoundComplete?: (result: TrainerRoundResult) => void } = {}) {
  const { t } = useTranslation()
  const isCourse = Boolean(course)
  const titleId = useId()
  const [soundEnabled, setSoundEnabled] = useState(practiceCuesEnabled)
  useEffect(() => {
    const sync = () => setSoundEnabled(practiceCuesEnabled())
    window.addEventListener(PRACTICE_CUES_CHANGED, sync)
    window.addEventListener('storage', sync)
    return () => { window.removeEventListener(PRACTICE_CUES_CHANGED, sync); window.removeEventListener('storage', sync) }
  }, [])
  const initialMode = course?.mode ?? 'find-note'
  const initialSettings = () => course ? { ...DEFAULT_SETTINGS, ...course.settings } : readSettings()
  const [mode, setMode] = useState<TrainerMode>(initialMode); const [order, setOrder] = useState<OrderMode>('chromatic'); const [settings, setSettings] = useState<TrainingSettings>(initialSettings); const [question, setQuestion] = useState(() => makeQuestion(initialMode, initialSettings())); const [stats, setStats] = useState<Stats>(readStats); const [round, setRound] = useState<Round>({ answered: 0, correct: 0, mistakes: [] }); const [feedback, setFeedback] = useState<Feedback>(initialMode === 'find-note' || initialMode === 'locate-interval' ? 'board' : 'choices'); const [answered, setAnswered] = useState(false); const [answerCorrect, setAnswerCorrect] = useState<boolean | null>(null); const [selectedAnswer, setSelectedAnswer] = useState(''); const [selectedBoardPosition, setSelectedBoardPosition] = useState<Position | null>(null); const [settingsOpen, setSettingsOpen] = useState(false); const [archiveOpen, setArchiveOpen] = useState(false); const [reviewing, setReviewing] = useState(false); const [reviewIndex, setReviewIndex] = useState(0); const [questionStartedAt, setQuestionStartedAt] = useState(() => Date.now()); const nextButtonRef = useRef<HTMLButtonElement>(null)
  const completedRound = useRef(false)
  const roundDuration = useRef(0)
  const reportRef = useRef<HTMLElement>(null)
  useEffect(() => { if (answered) nextButtonRef.current?.focus() }, [answered])
  useEffect(() => { if (isCourse && round.answered === ROUND_SIZE && !reviewing) reportRef.current?.focus() }, [isCourse, round.answered, reviewing])
  const orderedNotes = order === 'chromatic' ? NOTES : FIFTHS; const title = modeTitle(mode, question, t); const modeStats = stats.byMode[mode] ?? { correct: 0, attempts: 0 }; const accuracy = stats.attempts ? Math.round((stats.correct / stats.attempts) * 100) : 0
  const resetQuestion = (nextQuestion: Question, message: Feedback) => { setQuestion(nextQuestion); setQuestionStartedAt(Date.now()); setAnswered(false); setAnswerCorrect(null); setSelectedAnswer(''); setSelectedBoardPosition(null); setFeedback(message) }
  const replaceSettings = (next: Partial<TrainingSettings>) => { const merged = { ...settings, ...next }; setRound({ answered: 0, correct: 0, mistakes: [] }); completedRound.current = false; roundDuration.current = 0; setReviewing(false); setSettings(merged); writeStorage('settings', merged); resetQuestion(makeQuestion(mode, merged), 'settingsApplied') }
  const next = (nextMode = mode) => {
    if (reviewing) {
      const nextIndex = reviewIndex + 1
      if (nextIndex < round.mistakes.length) { setReviewIndex(nextIndex); resetQuestion(round.mistakes[nextIndex], 'review'); return }
      setReviewing(false)
      if (course && round.answered >= ROUND_SIZE) { setFeedback('reviewDone'); return }
    }
    if (round.answered >= ROUND_SIZE) { setRound({ answered: 0, correct: 0, mistakes: [] }); completedRound.current = false; roundDuration.current = 0 }
    resetQuestion(makeQuestion(nextMode, settings), nextMode === 'find-note' || nextMode === 'locate-interval' ? 'board' : 'choices')
  }
  const check = (answer: string, correct: boolean, stringIndex?: number, fret?: number) => {
    if (answered || (!reviewing && completedRound.current)) return
    if (stringIndex === undefined && practiceCuesEnabled()) {
      playGuitarNote(question.stringIndex + 1, question.fret)
    }
    // Called directly by the answer gesture, including the completion sequence.
    void playPracticeCue(correct ? 'correct' : 'wrong', { complete: !reviewing && round.answered + 1 === ROUND_SIZE })
    const durationMs = Math.min(86400000, Math.max(0, Date.now() - questionStartedAt))
    // Course and free training can coexist; merge against their shared latest account record.
    const latestStats = readStats()
    const latestModeStats = latestStats.byMode[mode] ?? { correct: 0, attempts: 0 }
    const nextModeStats = { correct: latestModeStats.correct + (correct ? 1 : 0), attempts: latestModeStats.attempts + 1 }
    const nextStats: Stats = { correct: latestStats.correct + (correct ? 1 : 0), attempts: latestStats.attempts + 1, streak: correct ? latestStats.streak + 1 : 0, best: Math.max(latestStats.best, correct ? latestStats.streak + 1 : latestStats.best), totalDurationMs: latestStats.totalDurationMs + durationMs, byMode: { ...latestStats.byMode, [mode]: nextModeStats }, history: [...latestStats.history, { at: new Date().toISOString(), mode, correct, durationMs }].slice(-80) }
    setStats(nextStats); writeStorage('stats', nextStats)
    if (!reviewing) {
      const nextRound = { answered: Math.min(ROUND_SIZE, round.answered + 1), correct: round.correct + (correct ? 1 : 0), mistakes: correct ? round.mistakes : [...round.mistakes, question] }
      setRound(nextRound)
      roundDuration.current = Math.min(86400000, roundDuration.current + durationMs)
      if (nextRound.answered === ROUND_SIZE && !completedRound.current) {
        completedRound.current = true
        onRoundComplete?.({ answered: ROUND_SIZE, correct: nextRound.correct, durationMs: roundDuration.current })
      }
    }
    setAnswerCorrect(correct); setSelectedAnswer(answer); setSelectedBoardPosition(stringIndex === undefined || fret === undefined ? null : { stringIndex, fret }); setAnswered(true); setFeedback(correct ? 'correct' : 'wrong')
  }
  const chooseMode = (nextMode: TrainerMode) => { setMode(nextMode); setRound({ answered: 0, correct: 0, mistakes: [] }); completedRound.current = false; roundDuration.current = 0; setReviewing(false); setReviewIndex(0); resetQuestion(makeQuestion(nextMode, settings), nextMode === 'find-note' || nextMode === 'locate-interval' ? 'board' : 'choices') }
  const startReview = () => { if (!round.mistakes.length) return; setReviewing(true); setReviewIndex(0); resetQuestion(round.mistakes[0], 'review') }

  const visibleFrets = course ? Array.from({ length: settings.lastFret - settings.firstFret + 1 }, (_, index) => index + settings.firstFret) : Array.from({ length: 13 }, (_, index) => index)
  const singleStringCourse = Boolean(course && settings.stringIndex !== null)
  const courseGridStyle = course ? { gridTemplateColumns: `${singleStringCourse ? '' : '48px '}repeat(${visibleFrets.length}, minmax(44px, 1fr))`, minWidth: (singleStringCourse ? 0 : 48) + visibleFrets.length * 44 } : undefined

  return <section className={`fretboard-trainer sd-panel${singleStringCourse ? ' fretboard-trainer-single-string' : ''}`} aria-labelledby={titleId} onClick={(event) => {
    const button = (event.target as Element).closest('button')
    if (button && !button.closest('.fretboard-board, .fretboard-choices, .fretboard-wheel, .fretboard-sound-toggle')) void playPracticeCue('click')
  }}>
    <div className="fretboard-trainer-head">
      <div><span className="tiny-tag">{t(course ? 'trainer.courseKicker' : 'trainer.freeKicker')}</span><h2 id={titleId}>{course?.title ?? t('trainer.title')}</h2><p>{t(course ? 'trainer.courseDescription' : 'trainer.description')}</p></div>
      <div className="fretboard-stats" aria-label={t('trainer.localStats')}>
        <b>{stats.correct}/{stats.attempts || 0}</b>
        <small>{t('trainer.accuracy', { accuracy })} · <MotionConfig reducedMotion="user"><motion.span key={stats.streak} className="fretboard-streak" style={{ display: 'inline-block' }} initial={false} animate={{ scale: [1, 1.14, 1] }} transition={{ duration: .28, ease: 'easeOut' }}>{t('trainer.streak', { count: stats.streak })}</motion.span></MotionConfig> · {t('trainer.best', { count: stats.best })}</small>
        <small>{t('trainer.modeStats', { correct: modeStats.correct, attempts: modeStats.attempts || 0 })}</small>
      </div>
    </div>
    <div className="fretboard-round-bar"><span>{t('trainer.roundProgress', { answered: round.answered, total: ROUND_SIZE })}</span><span>{reviewing ? t('trainer.reviewProgress', { current: reviewIndex + 1, total: round.mistakes.length }) : t('trainer.roundHint')}</span></div>
    {!course && <div className="fretboard-mode-tabs" role="tablist" aria-label={t('trainer.modesLabel')}>{MODES.map((id) => <button key={id} type="button" role="tab" aria-selected={mode === id} className={mode === id ? 'is-active' : ''} onClick={() => chooseMode(id)}>{t(`trainer.modes.${id}`)}</button>)}</div>}
    <MotionConfig reducedMotion="user"><motion.div key={`${answered ? 'answered' : 'pending'}-${answerCorrect ?? 'none'}`} className="fretboard-question" data-result={answered ? (answerCorrect ? 'correct' : 'wrong') : 'pending'} initial={false} animate={answered ? (answerCorrect ? { scale: [1, 1.025, 1], y: [0, -3, 0] } : { x: [0, -4, 4, -2, 0] }) : { scale: 1, x: 0, y: 0 }} transition={{ duration: answered ? .32 : .18, ease: 'easeOut' }}><b>{title}</b><span aria-live="polite">{t(`trainer.feedback.${feedback}`, { note: feedback === 'correct' ? selectedAnswer || question.targetNote : question.targetNote })}</span></motion.div></MotionConfig>
    {singleStringCourse && <p className="fretboard-course-string">{t('trainer.stringName', { note: STRINGS[settings.stringIndex!] })}</p>}
    <div className="fretboard-board" aria-label={t('trainer.board')}>
      <div className="fretboard-open-notes" style={courseGridStyle} aria-hidden="true">{!singleStringCourse && <span />}{visibleFrets.map((fret) => <i key={fret}>{fret}</i>)}</div>
      {STRINGS.map((stringName, stringIndex) => (!course || settings.stringIndex === null || stringIndex === settings.stringIndex) && <div className="fretboard-string" style={courseGridStyle} key={`${stringName}-${stringIndex}`}>
        {!singleStringCourse && <span className="fretboard-string-name">{t('trainer.stringName', { note: stringName })}</span>}
        {visibleFrets.map((fret) => {
          const note = noteAt(stringIndex, fret)
          const exactTarget = stringIndex === question.stringIndex && fret === question.fret
          const isTarget = answered && (!course || ((settings.stringIndex === null || settings.stringIndex === stringIndex) && fret >= settings.firstFret && fret <= settings.lastFret)) && (mode === 'locate-interval' ? exactTarget : note === question.targetNote)
          const isSelectedWrong = answered && answerCorrect === false && selectedBoardPosition?.stringIndex === stringIndex && selectedBoardPosition.fret === fret
          const isAnchor = (mode === 'interval' || mode === 'locate-interval') && stringIndex === question.anchorStringIndex && fret === question.anchorFret
          const isQuestionPosition = mode === 'identify-position' && exactTarget
          const showNote = answered || isAnchor
          const inCourseScope = !course || ((settings.stringIndex === null || settings.stringIndex === stringIndex) && fret >= settings.firstFret && fret <= settings.lastFret)
          const boardEnabled = inCourseScope && (mode === 'find-note' || mode === 'locate-interval')
          return <button type="button" key={fret} disabled={answered || !boardEnabled} className={`${isTarget ? 'is-target' : ''}${isSelectedWrong ? ' is-selected-wrong' : ''}${isQuestionPosition || isAnchor ? ' is-question' : ''}`} aria-label={t(showNote ? 'trainer.positionWithNote' : 'trainer.position', { string: stringIndex + 1, fret, note })} onClick={() => { if (soundEnabled) playGuitarNote(stringIndex + 1, fret); check(note, answerIsCorrect(mode, question, note, stringIndex, fret), stringIndex, fret) }}><small>{showNote ? note : isQuestionPosition ? '?' : '·'}</small></button>
        })}
      </div>)}
    </div>
    {(mode !== 'find-note' && mode !== 'locate-interval' && (settings.answerMode === 'four-choices' || mode === 'key')) && <div className="fretboard-choices" role="group" aria-label={t('trainer.answers')}>{question.choices.map((choice) => { const correct = answered && choice === question.targetNote; const wrong = answered && choice === selectedAnswer && selectedAnswer !== question.targetNote; const stateClass = correct ? (wrong ? 'is-answer' : 'is-correct') : wrong ? 'is-wrong' : ''; return <button type="button" key={choice} disabled={answered} className={stateClass} onClick={() => check(choice, answerIsCorrect(mode, question, choice))}>{choice}</button> })}</div>}
    {(mode !== 'find-note' && mode !== 'locate-interval' && (settings.answerMode === 'all-notes' || mode === 'key')) && <div className="fretboard-wheel" aria-label={t('trainer.wheel')}><span>{t('trainer.wheel')}</span>{orderedNotes.map((note) => <button type="button" key={note} disabled={answered} className={answered && note === question.targetNote ? (selectedAnswer === note ? 'is-correct' : 'is-answer') : answered && selectedAnswer === note ? 'is-wrong' : ''} onClick={() => check(note, answerIsCorrect(mode, question, note))}>{note}</button>)}</div>}
    <div className="fretboard-tools">
      <button type="button" className="fretboard-sound-toggle" aria-pressed={soundEnabled} aria-label={t('trainer.soundLabel')} title={t('trainer.soundHint')} onClick={() => {
        const enabled = !practiceCuesEnabled()
        setPracticeCuesEnabled(enabled)
        if (enabled) void playPracticeCue('click')
      }}>{t(soundEnabled ? 'trainer.soundOn' : 'trainer.soundOff')}</button>
      {!course && <button type="button" className="fretboard-settings-trigger" aria-expanded={settingsOpen} onClick={() => setSettingsOpen((open) => !open)}>{t('trainer.settings')}</button>}
      {mode === 'interval' && <label className="fretboard-interval-control">{t('trainer.intervalSpan')}<select aria-label={t('trainer.intervalSpan')} value={settings.intervalSpan} onChange={(event) => replaceSettings({ intervalSpan: Number(event.target.value) })}>{[3, 5, 7, 12].map((count) => <option key={count} value={count}>{t('trainer.maxSemitones', { count })}</option>)}</select></label>}
      <div className="fretboard-order" aria-label={t('trainer.orderLabel')}><span>{t('trainer.order')}</span><button type="button" className={order === 'chromatic' ? 'is-active' : ''} onClick={() => setOrder('chromatic')}>{t('trainer.chromatic')}</button><button type="button" className={order === 'fifths' ? 'is-active' : ''} onClick={() => setOrder('fifths')}>{t('trainer.fifths')}</button></div>
      {answered && (!course || round.answered < ROUND_SIZE || reviewing) && <button ref={nextButtonRef} type="button" className="fretboard-next" onClick={() => next(mode)}>{t(reviewing ? (reviewIndex + 1 === round.mistakes.length ? 'trainer.finishReview' : 'trainer.nextMistake') : round.answered >= ROUND_SIZE ? 'trainer.nextRound' : 'trainer.nextQuestion')}</button>}
    </div>
    {round.mistakes.length > 0 && answered && !reviewing && <button type="button" className="fretboard-review" onClick={startReview}>{t('trainer.reviewMistakes', { count: round.mistakes.length })}</button>}
    {round.answered >= ROUND_SIZE && !reviewing && <section ref={reportRef} tabIndex={-1} className="fretboard-report" aria-label={t('trainer.report')}><b>{t('trainer.roundComplete')}</b><span>{t('trainer.roundResult', { correct: round.correct, total: ROUND_SIZE })}</span>{!course && <button type="button" onClick={() => next(mode)}>{t('trainer.continueRound')}</button>}</section>}
    {!course && settingsOpen && <section className="fretboard-settings-panel" aria-label={t('trainer.settings')}>
      <div className="fretboard-settings-head"><b>{t('trainer.personalSettings')}</b><small>{t('trainer.settingsSaved')}</small></div>
      <div className="fretboard-presets" role="group" aria-label={t('trainer.range')}><button type="button" onClick={() => replaceSettings({ firstFret: 0, lastFret: 5, naturalOnly: true, stringIndex: null })}>{t('trainer.beginner')}</button><button type="button" onClick={() => replaceSettings({ firstFret: 0, lastFret: 12, naturalOnly: false, stringIndex: null })}>{t('trainer.standard')}</button></div>
      <div className="fretboard-setting-row" role="group" aria-label={t('trainer.rangeDetails')}>
        <label>{t('trainer.firstFret')} <select value={settings.firstFret} onChange={(event) => replaceSettings({ firstFret: Math.min(Number(event.target.value), settings.lastFret) })}>{Array.from({ length: 13 }, (_, value) => <option key={value} value={value}>{value}</option>)}</select></label>
        <label>{t('trainer.lastFret')} <select value={settings.lastFret} onChange={(event) => replaceSettings({ lastFret: Math.max(Number(event.target.value), settings.firstFret) })}>{Array.from({ length: 13 }, (_, value) => <option key={value} value={value}>{value}</option>)}</select></label>
        <label>{t('trainer.strings')} <select value={settings.stringIndex ?? 'all'} onChange={(event) => replaceSettings({ stringIndex: event.target.value === 'all' ? null : Number(event.target.value) })}><option value="all">{t('trainer.allStrings')}</option>{STRINGS.map((name, index) => <option key={index} value={index}>{t('trainer.stringOption', { string: index + 1, note: name })}</option>)}</select></label>
        <label>{t('trainer.intervalDirection')} <select value={settings.intervalDirection} onChange={(event) => replaceSettings({ intervalDirection: event.target.value as DirectionMode })}><option value="ascending">{t('trainer.ascending')}</option><option value="descending">{t('trainer.descending')}</option></select></label>
        <label>{t('trainer.intervalSpan')} <select value={settings.intervalSpan} onChange={(event) => replaceSettings({ intervalSpan: Number(event.target.value) })}>{[3, 5, 7, 12].map((count) => <option key={count} value={count}>{t('trainer.maxSemitones', { count })}</option>)}</select></label>
      </div>
      <label className="fretboard-natural-toggle"><input type="checkbox" checked={settings.naturalOnly} onChange={(event) => replaceSettings({ naturalOnly: event.target.checked })} /> <span>{t('trainer.naturalOnly')}</span></label>
      <div className="fretboard-answer-mode" role="group" aria-label={t('trainer.answerOptions')}><span>{t('trainer.answerOptions')}</span><button type="button" className={settings.answerMode === 'four-choices' ? 'is-active' : ''} onClick={() => replaceSettings({ answerMode: 'four-choices' })}>{t('trainer.fourChoices')}</button><button type="button" className={settings.answerMode === 'all-notes' ? 'is-active' : ''} onClick={() => replaceSettings({ answerMode: 'all-notes' })}>{t('trainer.allNotes')}</button></div>
    </section>}
    <div className="fretboard-archive-actions"><button type="button" onClick={() => setArchiveOpen((open) => !open)} aria-expanded={archiveOpen}>{t('trainer.archive')}</button>{stats.attempts > 0 && <small>{t('trainer.archiveTotal', { count: stats.attempts, accuracy })}</small>}</div>
    {archiveOpen && <section className="fretboard-archive" aria-label={t('trainer.archive')}><b>{t('trainer.archiveTitle')}</b><span>{t('trainer.currentMode', { mode: t(`trainer.modes.${mode}`) })} · {modeStats.attempts ? t('trainer.archiveAccuracy', { accuracy: Math.round((modeStats.correct / modeStats.attempts) * 100) }) : t('trainer.insufficient')}</span><small>{t('trainer.privacy')}</small></section>}
  </section>
}
