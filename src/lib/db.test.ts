import { beforeEach, describe, expect, it } from 'vitest'
import { clearLocalData, DATABASE_VERSION, exportBackup, getRecord, importBackup, putRecord, putRecords } from './db'

describe('local database', () => {
  beforeEach(async () => {
    await clearLocalData()
  })

  it('persists a record in IndexedDB', async () => {
    await putRecord('settings', { id: 'profile', displayName: '小弦' })

    await expect(getRecord('settings', 'profile')).resolves.toEqual({
      id: 'profile',
      displayName: '小弦'
    })
  })

  it('does not partially persist a batch when one record cannot be cloned', async () => {
    await expect(putRecords('sessions', [
      { id: 'first', value: true },
      { id: 'invalid', value: () => undefined },
    ])).rejects.toBeDefined()

    await expect(getRecord('sessions', 'first')).resolves.toBeUndefined()
  })

  it('round-trips all stores through a versioned backup', async () => {
    await putRecord('progress', { id: 'current', points: 80 })
    const backup = await exportBackup()
    await clearLocalData()
    await importBackup(backup)

    await expect(getRecord('progress', 'current')).resolves.toMatchObject({ points: 80 })
    expect(JSON.parse(backup)).toMatchObject({ version: DATABASE_VERSION })
  })

  it('completes an export when a read transaction finishes immediately', async () => {
    await putRecord('settings', { id: 'fast', value: true })
    const backup = await exportBackup()

    expect(JSON.parse(backup).stores.settings).toEqual([{ id: 'fast', value: true }])
  })

  it('rejects an unsupported backup version before changing data', async () => {
    await putRecord('progress', { id: 'current', points: 20 })

    await expect(importBackup('{"version":99,"stores":{}}')).rejects.toThrow(/备份版本/)
    await expect(getRecord('progress', 'current')).resolves.toMatchObject({ points: 20 })
  })

  it('rejects non-object backup JSON before touching local data', async () => {
    await putRecord('progress', { id: 'current', points: 20 })

    await expect(importBackup('null')).rejects.toThrow(/备份版本/)
    await expect(getRecord('progress', 'current')).resolves.toMatchObject({ points: 20 })
  })

  it('does not clear local data when a backup store is not an array', async () => {
    await putRecord('progress', { id: 'current', points: 20 })

    await expect(importBackup(JSON.stringify({ version: 2, stores: { progress: {} } }))).rejects.toThrow()
    await expect(getRecord('progress', 'current')).resolves.toMatchObject({ points: 20 })
  })

  it('does not clear local data when a backup record has no key', async () => {
    await putRecord('progress', { id: 'current', points: 20 })

    await expect(importBackup(JSON.stringify({ version: 2, stores: { progress: [{}] } }))).rejects.toThrow()
    await expect(getRecord('progress', 'current')).resolves.toMatchObject({ points: 20 })
  })
})
