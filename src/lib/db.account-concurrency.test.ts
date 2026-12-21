import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { clearLocalData, deleteRecord, getAllRecords, getAllRecordsAny, getRecord, putRecord, putRecords } from './db'

const adopt = (username: string) => localStorage.setItem('tingxian-active-account', username)

describe('IndexedDB namespace capture before asynchronous access', () => {
  beforeEach(async () => { await clearLocalData(); adopt('account-a') })
  afterEach(() => localStorage.clear())

  it('keeps single and batch writes with their original account when identity changes before database open resolves', async () => {
    const one = putRecord('settings', { id: 'one', privateMarker: 'a-only' })
    const batch = putRecords('sessions', [{ id: 'first' }, { id: 'second' }])
    adopt('account-b')
    await Promise.all([one, batch])
    expect(await getAllRecords('settings')).toEqual([])
    expect(await getAllRecords('sessions')).toEqual([])
    expect((await getAllRecordsAny('settings')).map(row => row.id)).toEqual(['u:account-a:one'])
    expect((await getAllRecordsAny('sessions')).map(row => row.id)).toEqual(['u:account-a:first', 'u:account-a:second'])
  })

  it('reads the original account for getRecord and getAllRecords when identity changes during access', async () => {
    await putRecord('settings', { id: 'current', owner: 'account-a' })
    adopt('account-b')
    await putRecord('settings', { id: 'current', owner: 'account-b' })
    adopt('account-a')
    const one = getRecord('settings', 'current')
    const all = getAllRecords('settings')
    adopt('account-b')
    expect(await one).toMatchObject({ id: 'u:account-a:current', owner: 'account-a' })
    expect(await all).toEqual([{ id: 'current', owner: 'account-a' }])
  })

  it('deletes only the captured original account record', async () => {
    await putRecord('settings', { id: 'current', owner: 'account-a' })
    adopt('account-b')
    await putRecord('settings', { id: 'current', owner: 'account-b' })
    adopt('account-a')
    const pending = deleteRecord('settings', 'current')
    adopt('account-b')
    await pending
    expect(await getRecord('settings', 'current')).toMatchObject({ owner: 'account-b' })
    expect((await getAllRecordsAny('settings')).map(row => row.id)).toEqual(['u:account-b:current'])
  })

  it('preserves explicit owner IDs even when called after switching accounts', async () => {
    adopt('account-b')
    await putRecord('settings', { id: 'u:account-a:explicit', owner: 'account-a' })
    expect(await getAllRecords('settings')).toEqual([])
    expect((await getAllRecordsAny('settings')).map(row => row.id)).toEqual(['u:account-a:explicit'])
  })
})
