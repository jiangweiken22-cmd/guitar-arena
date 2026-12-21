const DATABASE_NAME = 'tingxian-guitar-coach'
export const DATABASE_VERSION = 5

export const STORE_NAMES = ['scores', 'sessions', 'progress', 'posters', 'settings', 'videos', 'assets', 'pointLedger', 'syncOutbox'] as const
export type StoreName = (typeof STORE_NAMES)[number]
type StoredRecord = { id: string; [key: string]: unknown }
type Backup = { version: number; stores: Partial<Record<StoreName, StoredRecord[]>> }

/* ── 多账号命名空间:登录后 App 把当前用户名写入 localStorage(tingxian-active-account),
   之后所有记录 id 自动加 `u:<用户名>:` 前缀实现账号间数据隔离。
   未设置(测试环境/未登录旧数据)时不加前缀,行为与单账号时代完全一致;
   id 已带 `u:` 前缀时视为显式命名空间,不再二次添加。 ── */
const ACTIVE_ACCOUNT_KEY = 'tingxian-active-account'

function accountPrefix(): string {
  try {
    const username = globalThis.localStorage?.getItem(ACTIVE_ACCOUNT_KEY)
    return username ? `u:${username}:` : ''
  } catch {
    return ''
  }
}

function namespacedId(id: string): string {
  return id.startsWith('u:') ? id : `${accountPrefix()}${id}`
}

let databasePromise: Promise<IDBDatabase> | undefined
/* 其他标签页开着旧版应用时, indexedDB 的版本升级会被旧连接阻塞(表现为永远"正在打开…"):
   1) 打开加超时——被阻塞就退回当前版本,应用照常可用,新增 videos 存储的功能自然降级;
   2) 已打开的连接收到 versionchange 时主动关闭,让另一标签页的升级得以完成。 */
const OPEN_TIMEOUT_MS = 2500

function openDatabase() {
  databasePromise ??= new Promise((resolve, reject) => {
    let settled = false
    const request = indexedDB.open(DATABASE_NAME, DATABASE_VERSION)
    const timer = setTimeout(() => {
      if (settled) return
      const fallback = indexedDB.open(DATABASE_NAME)
      fallback.onsuccess = () => {
        settled = true
        fallback.result.onversionchange = () => { fallback.result.close(); databasePromise = undefined }
        resolve(fallback.result)
      }
      fallback.onerror = () => { settled = true; reject(fallback.error) }
    }, OPEN_TIMEOUT_MS)
    request.onerror = () => { settled = true; clearTimeout(timer); reject(request.error) }
    request.onupgradeneeded = () => {
      const database = request.result
      for (const storeName of STORE_NAMES) {
        if (!database.objectStoreNames.contains(storeName)) database.createObjectStore(storeName, { keyPath: 'id' })
      }
    }
    request.onsuccess = () => {
      settled = true
      clearTimeout(timer)
      request.result.onversionchange = () => { request.result.close(); databasePromise = undefined }
      resolve(request.result)
    }
  })

  return databasePromise
}

function transactionDone(transaction: IDBTransaction) {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onerror = () => reject(transaction.error)
    transaction.onabort = () => reject(transaction.error)
  })
}

function requestValue<T>(request: IDBRequest<T>) {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error)
  })
}

export async function putRecord(storeName: StoreName, value: StoredRecord) {
  await putRecords(storeName, [value])
}

/** Writes related records in one transaction, so callers never observe a partial batch. */
export async function putRecords(storeName: StoreName, values: StoredRecord[]) {
  const scoped = values.map((value) => ({ ...value, id: namespacedId(value.id) }))
  const database = await openDatabase()
  const transaction = database.transaction(storeName, 'readwrite')
  try {
    const store = transaction.objectStore(storeName)
    for (const value of scoped) store.put(value)
  } catch (error) {
    transaction.abort()
    await transactionDone(transaction).catch(() => undefined)
    throw error
  }
  await transactionDone(transaction)
}

export async function getRecord<T extends StoredRecord>(storeName: StoreName, id: string) {
  const scopedId = namespacedId(id)
  const database = await openDatabase()
  return requestValue(database.transaction(storeName).objectStore(storeName).get(scopedId)) as Promise<T | undefined>
}

/** 不做命名空间前缀的原始读取:仅用于账号数据迁移与后台管理跨账号只读查看。 */
export async function getRecordAny<T extends StoredRecord>(storeName: StoreName, id: string) {
  const database = await openDatabase()
  return requestValue(database.transaction(storeName).objectStore(storeName).get(id)) as Promise<T | undefined>
}

/** 删除当前账号命名空间内的记录(曲谱库删除等非跨账号场景统一走这里)。 */
export async function deleteRecord(storeName: StoreName, id: string) {
  await deleteRecordAny(storeName, namespacedId(id))
}

/** 不做命名空间前缀的原始删除:仅用于后台管理重置指定账号数据。 */
export async function deleteRecordAny(storeName: StoreName, id: string) {
  const database = await openDatabase()
  const transaction = database.transaction(storeName, 'readwrite')
  transaction.objectStore(storeName).delete(id)
  await transactionDone(transaction)
}

/** 取整个 store 的全部记录(不做命名空间过滤):仅用于老师/后台跨账号汇总,调用方自行按 id 前缀筛选。 */
export async function getAllRecordsAny<T extends StoredRecord>(storeName: StoreName) {
  const database = await openDatabase()
  return requestValue(database.transaction(storeName).objectStore(storeName).getAll()) as Promise<T[]>
}

/** Read records in the active account namespace, returning ids without its prefix. */
export async function getAllRecords<T extends StoredRecord>(storeName: StoreName) {
  const prefix = accountPrefix()
  const records = await getAllRecordsAny<T>(storeName)
  return records
    .filter((record) => prefix ? record.id.startsWith(prefix) : !record.id.startsWith('u:'))
    .map((record) => prefix && record.id.startsWith(prefix) ? { ...record, id: record.id.slice(prefix.length) } : record)
}

export async function clearLocalData() {
  const database = await openDatabase()
  const transaction = database.transaction(STORE_NAMES, 'readwrite')
  for (const storeName of STORE_NAMES) transaction.objectStore(storeName).clear()
  await transactionDone(transaction)
}

export async function exportBackup() {
  const database = await openDatabase()
  const transaction = database.transaction(STORE_NAMES)
  const completed = transactionDone(transaction)
  const stores = Object.fromEntries(await Promise.all(STORE_NAMES.map(async (storeName) => [
    storeName,
    await requestValue(transaction.objectStore(storeName).getAll())
  ]))) as Backup['stores']
  await completed
  return JSON.stringify({ version: DATABASE_VERSION, stores } satisfies Backup)
}

export async function importBackup(serialized: string) {
  let backup: unknown
  try {
    backup = JSON.parse(serialized) as unknown
  } catch {
    throw new Error('备份文件无效')
  }
  if (!isRecord(backup) || backup.version !== DATABASE_VERSION || !isRecord(backup.stores) || Array.isArray(backup.stores)) {
    throw new Error('备份版本不受支持')
  }

  // Validate every write before opening a transaction: a synchronous IDB put
  // failure after clear() can otherwise commit the destructive clears.
  for (const storeName of STORE_NAMES) {
    const records = backup.stores[storeName]
    if (records !== undefined && (!Array.isArray(records) || !records.every(isStoredRecord))) {
      throw new Error('备份数据格式无效')
    }
  }

  const database = await openDatabase()
  const transaction = database.transaction(STORE_NAMES, 'readwrite')
  for (const storeName of STORE_NAMES) {
    const store = transaction.objectStore(storeName)
    store.clear()
    for (const record of (backup.stores[storeName] as StoredRecord[] | undefined) ?? []) store.put(record)
  }
  await transactionDone(transaction)
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function isStoredRecord(value: unknown): value is StoredRecord {
  return isRecord(value) && typeof value.id === 'string'
}
