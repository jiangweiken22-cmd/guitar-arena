import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import i18n from '../../i18n'
import { setSessionUser } from '../../lib/api/auth'
import { ApiError } from '../../lib/api/client'
import type { CharacterView } from '../../lib/api/characters'
import { CharacterStatsDialog } from './CharacterGrid'

const request = vi.hoisted(() => vi.fn())
vi.mock('../../lib/api/characters', async (original) => ({ ...await original<object>(), fetchCharacterStats: request }))

const character = { id: 'c-1', name: '胖哒' } as CharacterView
const stats = { characterId: 'c-1', total: 0, posters: 0, knowledgeCards: 0, roles: { protagonist: 0, companion: 0, guest: 0, other: 0 } }
function session(username: string) {
  setSessionUser({ id: username, username, displayName: username, roles: ['learner'], learnerProfile: null })
}

beforeEach(async () => {
  request.mockReset()
  session('ken')
  await i18n.changeLanguage('zh')
})
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('character appearance statistics', () => {
  it('loads actual zero counts and reacts to language changes', async () => {
    request.mockResolvedValue(stats)
    render(<CharacterStatsDialog character={character} onClose={() => {}} />)
    expect(screen.getByRole('status')).toHaveTextContent('正在翻作品')
    expect(await screen.findByText('出场 0 次')).toBeInTheDocument()
    expect(screen.getByText(/还没出场/)).toBeInTheDocument()
    await act(async () => { await i18n.changeLanguage('en') })
    expect(screen.getByText('0 appearances')).toBeInTheDocument()
    expect(request).toHaveBeenCalledTimes(1)
  })

  it('retries failures without displaying fabricated zero counts', async () => {
    request.mockRejectedValueOnce(new ApiError(500, 'failed')).mockResolvedValueOnce(stats)
    render(<CharacterStatsDialog character={character} onClose={() => {}} />)
    fireEvent.click(await screen.findByRole('button', { name: '再试一次' }))
    expect(await screen.findByText('出场 0 次')).toBeInTheDocument()
    expect(request).toHaveBeenCalledTimes(2)
  })

  it('does not fetch offline snapshots or unauthenticated sessions', async () => {
    const view = render(<CharacterStatsDialog character={{ ...character, id: 'offline:ken:pangda' }} onClose={() => {}} />)
    expect(await screen.findByText(/联网后/)).toBeInTheDocument()
    setSessionUser(null)
    view.rerender(<CharacterStatsDialog character={character} onClose={() => {}} />)
    expect(await screen.findByText(/请重新登录/)).toBeInTheDocument()
    expect(request).not.toHaveBeenCalled()
  })

  it('shows a network outage and allows an explicit retry', async () => {
    request.mockRejectedValueOnce(new ApiError(0, 'offline')).mockResolvedValueOnce(stats)
    render(<CharacterStatsDialog character={character} onClose={() => {}} />)
    expect(await screen.findByText(/联网后/)).toBeInTheDocument()
    expect(screen.queryByText('出场 0 次')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '再试一次' }))
    expect(await screen.findByText('出场 0 次')).toBeInTheDocument()
  })

  it('shows expired authorization and never retries it automatically', async () => {
    request.mockRejectedValue(new ApiError(403, 'expired'))
    render(<CharacterStatsDialog character={character} onClose={() => {}} />)
    expect(await screen.findByText(/请重新登录/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '再试一次' })).toBeNull()
  })

  it('rejects a late response after an account changes away and back', async () => {
    let resolve: (value: typeof stats) => void = () => {}
    request.mockImplementationOnce(() => new Promise((done) => { resolve = done })).mockResolvedValueOnce(stats)
    const view = render(<CharacterStatsDialog character={character} onClose={() => {}} />)
    session('other')
    session('ken')
    await act(async () => { resolve({ ...stats, total: 99 }); await Promise.resolve() })
    expect(screen.queryByText('出场 99 次')).toBeNull()
    view.rerender(<CharacterStatsDialog character={character} onClose={() => {}} />)
    await waitFor(() => expect(screen.getByText('出场 0 次')).toBeInTheDocument())
  })
})
