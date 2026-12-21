import { useEffect, useRef, useState } from 'react'
import { Check, ChevronRight, Lock, RotateCcw } from 'lucide-react'
import { useTranslation } from 'react-i18next'
import { currentSessionUsername } from '../domain/accounts'
import { completeKnowledgeLesson, fetchKnowledgeLessons, type KnowledgeLesson, type KnowledgeLessonProgress } from '../lib/api/knowledgeLessons'
import { randomId } from '../lib/randomId'
import { FretboardTrainer, type TrainerRoundResult } from './FretboardTrainer'

type PendingAttempt = TrainerRoundResult & { attemptId: string; lessonId: string }

export function KnowledgeJourney() {
  const { t, i18n } = useTranslation()
  const [progress, setProgress] = useState<KnowledgeLessonProgress | null>(null)
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [pending, setPending] = useState<PendingAttempt | null>(null)
  const [saving, setSaving] = useState(false)
  const [saved, setSaved] = useState(false)
  const [message, setMessage] = useState<'' | 'loadError' | 'saving' | 'saved' | 'saveError'>('')
  const [loadKey, setLoadKey] = useState(0)
  const [runKey, setRunKey] = useState(0)
  const mounted = useRef(true)
  const savingRef = useRef(false)
  const username = currentSessionUsername()
  useEffect(() => {
    mounted.current = true
    let active = true
    setMessage(''); setProgress(null); setSelectedId(null); setPending(null); setSaved(false)
    void fetchKnowledgeLessons().then((value) => {
      if (active && currentSessionUsername() === username) setProgress(value)
    }).catch(() => { if (active) setMessage('loadError') })
    return () => { active = false; mounted.current = false }
  }, [loadKey, username])

  const selected = progress?.lessons.find((lesson) => lesson.id === selectedId)
  const nextLesson = progress?.lessons.find((lesson) => lesson.id === progress.nextLessonId)
  const lessonTitle = (lesson: KnowledgeLesson) => i18n.resolvedLanguage?.startsWith('en') ? lesson.titleEn ?? lesson.title : lesson.title
  const selectLesson = (lesson: KnowledgeLesson) => {
    if (!lesson.unlocked || saving) return
    setSelectedId(lesson.id); setRunKey((key) => key + 1); setPending(null); setSaved(false); setMessage('')
  }
  const saveAttempt = async (attempt: PendingAttempt) => {
    if (savingRef.current) return
    savingRef.current = true; setSaving(true); setMessage('saving')
    try {
      const { lessonId, ...input } = attempt
      const result = await completeKnowledgeLesson(lessonId, input)
      if (!mounted.current || currentSessionUsername() !== username) return
      setProgress(result.progress); setSaved(true); setMessage('saved')
    } catch {
      if (mounted.current && currentSessionUsername() === username) setMessage('saveError')
    } finally { savingRef.current = false; if (mounted.current) setSaving(false) }
  }
  const completed = (result: TrainerRoundResult) => {
    if (!selected) return
    const attempt = { ...result, attemptId: randomId(), lessonId: selected.id }
    setPending(attempt); void saveAttempt(attempt)
  }

  return <section className="knowledge-journey sd-panel" aria-labelledby="knowledge-journey-title">
    <div className="knowledge-journey-head"><div><p className="tiny-tag">{t('knowledgeJourney.kicker')}</p><h2 id="knowledge-journey-title">{t('knowledgeJourney.title')}</h2><p>{t('knowledgeJourney.description')}</p></div>{progress && <strong>{t('knowledgeJourney.completed', { completed: progress.completedCount, total: progress.totalLessons })}</strong>}</div>
    {!progress && !message && <p role="status">{t('knowledgeJourney.loading')}</p>}
    {!progress && message && <div role="status"><p>{t(`knowledgeJourney.${message}`)}</p><button type="button" onClick={() => setLoadKey((key) => key + 1)}>{t('knowledgeJourney.reload')}</button></div>}
    {progress && <>
      <ol className="knowledge-journey-path" aria-label={t('knowledgeJourney.path')}>
        {progress.lessons.map((lesson, index) => <li key={lesson.id} className={`${lesson.completed ? 'is-complete' : lesson.unlocked ? 'is-current' : 'is-locked'}${selectedId === lesson.id ? ' is-selected' : ''}`}>
          <button type="button" disabled={!lesson.unlocked || saving || Boolean(pending && !saved)} aria-label={t(`knowledgeJourney.${lesson.completed ? 'review' : 'start'}`, { title: lessonTitle(lesson) })} aria-pressed={selectedId === lesson.id} onClick={() => selectLesson(lesson)}>
            <span className="knowledge-lesson-dot" aria-hidden="true">{lesson.completed ? <Check /> : lesson.unlocked ? String(index + 1).padStart(2, '0') : <Lock />}</span>
            <span><b>{lessonTitle(lesson)}</b><small>{lesson.completed ? t('knowledgeJourney.best', { correct: lesson.bestCorrect ?? 0, total: lesson.questionCount }) : lesson.unlocked ? t('knowledgeJourney.lessonScope', { total: lesson.questionCount }) : t('knowledgeJourney.locked')}</small></span>
            {lesson.unlocked && <ChevronRight aria-hidden="true" />}
          </button>
        </li>)}
      </ol>
      {!selected && nextLesson && <button type="button" className="sd-btn sd-btn-primary" onClick={() => selectLesson(nextLesson)}>{t('knowledgeJourney.continue', { title: lessonTitle(nextLesson) })}<ChevronRight size={18} aria-hidden="true" /></button>}
      {!selected && !nextLesson && <p className="knowledge-journey-complete">{t('knowledgeJourney.complete')}</p>}
      {selected && <div className="knowledge-lesson-workspace">
        <div className="knowledge-lesson-heading"><b>{t('knowledgeJourney.scope', { strings: selected.scope.strings.join(', '), first: selected.scope.minFret, last: selected.scope.maxFret })}</b><button type="button" disabled={saving || Boolean(pending && !saved)} onClick={() => { setSelectedId(null); setPending(null); setSaved(false); setMessage('') }}>{t('knowledgeJourney.back')}</button></div>
        <FretboardTrainer key={`${selected.id}-${runKey}`} course={{ title: lessonTitle(selected), mode: selected.mode, settings: { firstFret: selected.scope.minFret, lastFret: selected.scope.maxFret, stringIndex: selected.scope.strings[0] - 1, naturalOnly: selected.scope.naturalOnly, answerMode: 'four-choices' } }} onRoundComplete={completed} />
        {message && <p role="status" className="knowledge-lesson-save-status">{t(`knowledgeJourney.${message}`)}</p>}
        {pending && !saved && !saving && <button type="button" className="sd-btn sd-btn-primary" onClick={() => void saveAttempt(pending)}><RotateCcw size={18} aria-hidden="true" />{t('knowledgeJourney.retrySave')}</button>}
        {saved && <div className="knowledge-lesson-next">{nextLesson && nextLesson.id !== selected.id ? <button type="button" className="sd-btn sd-btn-primary" onClick={() => selectLesson(nextLesson)}>{t('knowledgeJourney.next', { title: lessonTitle(nextLesson) })}<ChevronRight size={18} aria-hidden="true" /></button> : <button type="button" className="sd-btn sd-btn-primary" onClick={() => { setSelectedId(null); setPending(null); setSaved(false); setMessage('') }}>{t('knowledgeJourney.finish')}</button>}</div>}
      </div>}
    </>}
  </section>
}
