import { apiFetch } from './client'
import type { ApiDeps } from './practice'
import type { TrainerMode, TrainerRoundResult } from '../../components/FretboardTrainer'

export type KnowledgeLesson = {
  id: string
  title: string
  titleEn?: string
  mode: TrainerMode
  order: number
  questionCount: number
  scope: { strings: number[]; minFret: number; maxFret: number; naturalOnly: boolean }
  prerequisiteId: string | null
  unlocked: boolean
  completed: boolean
  completedAt: string | null
  attempts: number
  bestCorrect: number | null
  lastCorrect: number | null
  lastAttemptAt: string | null
}

export type KnowledgeLessonProgress = {
  lessons: KnowledgeLesson[]
  nextLessonId: string | null
  completedCount: number
  totalLessons: number
}

export function fetchKnowledgeLessons(deps: ApiDeps = {}): Promise<KnowledgeLessonProgress> {
  return apiFetch('/knowledge-lessons', deps)
}

export function completeKnowledgeLesson(lessonId: string, input: TrainerRoundResult & { attemptId: string }, deps: ApiDeps = {}): Promise<{ progress: KnowledgeLessonProgress }> {
  return apiFetch(`/knowledge-lessons/${encodeURIComponent(lessonId)}/attempts`, {
    method: 'POST', body: input, idempotencyKey: input.attemptId, fetchImpl: deps.fetchImpl,
  })
}
