import { act, cleanup, render, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { beginSession } from './domain/accounts'
import { createProgress } from './domain/progress'
import { type CharacterPresentation } from './lib/api/characters'
import { clearLocalData } from './lib/db'
import { mockApiFetch } from './test/mockAuth'
import { StageScene } from './views/shared'

beforeEach(async () => {
  localStorage.removeItem('tingxian-accounts')
  await clearLocalData()
  beginSession('test')
})
afterEach(cleanup)

it.each(['pangda', 'momo'])('迟到的 %s 花名册只在素材真正改变时重建主角，不清掉相同素材的测量尺寸', async (templateId) => {
  let finish!: (response: Response) => void
  mockApiFetch((path) => path === '/api/v1/presentation'
    ? new Promise<Response>((resolve) => { finish = resolve })
    : undefined)
  const view = render(<StageScene progress={{ ...createProgress(), avatarId: 'pangda' }} showAppearance={false} />)
  const original = view.container.querySelector<HTMLImageElement>('[data-stage-protagonist]')!
  original.style.height = '723px'
  await waitFor(() => expect(finish).toBeTypeOf('function'))
  const response = {
    activeProtagonist: { id: `server-${templateId}`, templateId, name: templateId, source: 'default' },
    activeCompanions: [], candidateCharacters: [], approvedAsset: null, roster: null, selectedScene: null,
  } as unknown as CharacterPresentation
  await act(async () => { finish(new Response(JSON.stringify(response), { status: 200 })) })
  const current = view.container.querySelector<HTMLImageElement>('[data-stage-protagonist]')!
  expect(current).toHaveAttribute('data-character-id', `server-${templateId}`)
  expect(view.container.querySelectorAll('[data-stage-protagonist]')).toHaveLength(1)
  if (templateId === 'pangda') {
    expect(current).toBe(original)
    expect(current.style.height).toBe('723px')
  } else {
    expect(current).not.toBe(original)
    expect(current.style.height).toBe('')
    expect(current).toHaveAttribute('data-cutout-pending', 'true')
  }
})
