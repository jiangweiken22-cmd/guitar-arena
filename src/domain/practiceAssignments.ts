import { getRecord, getRecordAny, putRecord } from '../lib/db'

export type PracticeAssignment = {
  id: string
  text: string
  assignedAt: string
  completedAt?: string
}

const RECORD_ID = 'practice-assignments'

type AssignmentRecord = { id: string; items: PracticeAssignment[] }

export async function loadMyPracticeAssignments(): Promise<PracticeAssignment[]> {
  return (await getRecord<AssignmentRecord>('settings', RECORD_ID))?.items ?? []
}

export async function loadPracticeAssignmentsOf(username: string): Promise<PracticeAssignment[]> {
  return (await getRecordAny<AssignmentRecord>('settings', `u:${username}:${RECORD_ID}`))?.items ?? []
}

export async function assignPractice(username: string, text: string): Promise<PracticeAssignment[]> {
  const trimmed = text.trim()
  if (!trimmed) throw new Error('练习任务不能为空')
  const items = await loadPracticeAssignmentsOf(username)
  const assignedAt = new Date().toISOString()
  const next = [...items, { id: `assignment-${assignedAt}-${Math.random().toString(36).slice(2, 8)}`, text: trimmed, assignedAt }]
  await putRecord('settings', { id: `u:${username}:${RECORD_ID}`, items: next })
  return next
}

export async function completeMyPracticeAssignment(id: string): Promise<PracticeAssignment[]> {
  const items = await loadMyPracticeAssignments()
  const next = items.map((item) => item.id === id && !item.completedAt ? { ...item, completedAt: new Date().toISOString() } : item)
  await putRecord('settings', { id: RECORD_ID, items: next })
  return next
}
