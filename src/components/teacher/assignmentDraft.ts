export type AssignmentForm = {
  title: string
  text: string
  techniqueId: string
  targetMinutes: string
  targetRepetitions: string
  dueDate: string
  scoreId: string
}

export type AssignMode = 'single' | 'batch'
export type AssignmentDraft = { form: AssignmentForm; checkedIds: string[]; assignMode: AssignMode; version: string; publicScoreId?: string }
export const EMPTY_ASSIGNMENT_FORM: AssignmentForm = { title: '', text: '', techniqueId: '', targetMinutes: '', targetRepetitions: '', dueDate: '', scoreId: '' }

export function emptyAssignmentDraft(assignMode: AssignMode = 'single'): AssignmentDraft {
  return { form: { ...EMPTY_ASSIGNMENT_FORM }, checkedIds: [], assignMode, version: crypto.randomUUID() }
}

function storageKey(owner: string) { return `tingxian:teacher-assignment-draft:${encodeURIComponent(owner)}` }

export function readAssignmentDraft(owner: string | null, studentIds: string[]): AssignmentDraft {
  const empty = emptyAssignmentDraft()
  if (!owner) return empty
  try {
    const raw = sessionStorage.getItem(storageKey(owner))
    if (!raw) return empty
    const saved = JSON.parse(raw) as Partial<AssignmentDraft> | null
    if (!saved || typeof saved !== 'object') return empty
    const form = { ...empty.form }
    for (const key of Object.keys(form) as Array<keyof AssignmentForm>) {
      if (typeof saved.form?.[key] === 'string') form[key] = saved.form[key]
    }
    const checkedIds = Array.isArray(saved.checkedIds)
      ? [...new Set(saved.checkedIds.filter((id): id is string => typeof id === 'string' && studentIds.includes(id)))] : []
    const assignMode = saved.assignMode === 'batch' ? 'batch' : 'single'
    return { form, checkedIds: assignMode === 'single' ? checkedIds.slice(0, 1) : checkedIds, assignMode, version: typeof saved.version === 'string' ? saved.version : empty.version, publicScoreId: typeof saved.publicScoreId === 'string' && saved.publicScoreId === form.scoreId ? saved.publicScoreId : undefined }
  } catch { return empty }
}

export function writeAssignmentDraft(owner: string | null, draft: AssignmentDraft): void {
  if (!owner) return
  try { sessionStorage.setItem(storageKey(owner), JSON.stringify(draft)) } catch { /* Storage is optional. */ }
}

export function clearSubmittedAssignmentDraft(owner: string | null, version: string): boolean {
  if (!owner) return true
  try {
    const raw = sessionStorage.getItem(storageKey(owner))
    if (raw && (JSON.parse(raw) as AssignmentDraft).version !== version) return false
    sessionStorage.removeItem(storageKey(owner))
  } catch { /* In-memory editing remains available. */ }
  return true
}
