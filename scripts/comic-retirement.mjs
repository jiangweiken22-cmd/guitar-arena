#!/usr/bin/env node
/** Explicit, offline legacy comic retirement. Planning never changes the source. */
import { DatabaseSync, backup } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

const VERSION = 2
const RETIRED_TABLES = ['comic_records', 'admin_p11_topic_states']
const OMIT = Symbol('removed comic')
const comicKey = (value) => /^(?:comic|comics)(?:$|[-_]|[A-Z])/u.test(value)
const legacy = (value) => typeof value === 'string' && /^comic(?:[-_:]|$)/iu.test(value)
const quote = (value) => `"${value.replaceAll('"', '""')}"`
const sha = (value) => crypto.createHash('sha256').update(value).digest('hex')
const json = (value) => JSON.stringify(value, (_, item) => typeof item === 'bigint' ? item.toString() : item)
const fileHash = (file) => sha(fs.readFileSync(file))
const inside = (root, file) => { const rel = path.relative(root, file); return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel) }
const privateWrite = (file, value) => fs.writeFileSync(file, value, { mode: 0o600, flag: 'wx' })
const names = (db) => db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map((row) => row.name)
const rows = (db, table) => db.prepare(`SELECT rowid AS __retire_rowid, * FROM ${quote(table)}`).all()
const contentKey = (key) => /^(?:script(?:_json)?|panels|panelAssetPaths|panel_asset_paths_json|coverAssetPath|cover_asset_path|translations?|outline|imagePrompt|sceneVisualPrompt|imageAssetPath|image_asset_path|assetPath|asset_path)$/u.test(key)
const comicAudit = (action) => /^(?:comic[.-]|admin\.comic(?:[-.]|$)|chest\.comic-)/u.test(String(action ?? ''))
// Exact retired code-defined pool, not a sourceId prefix heuristic.
const RETIRED_COMIC_POOL_SOURCES = new Set(['chest-card-pick-star', 'chest-card-note-buddy', 'chest-card-golden-egg', 'chest-card-rainbow-string'])
const RETIRED_CHEST_STATES = new Set(['comic-generating', 'comic-ready', 'comic-failed'])

function integrity(db) {
  const result = db.prepare('PRAGMA integrity_check').all()
  if (result.length !== 1 || Object.values(result[0])[0] !== 'ok') throw new Error('SQLite integrity_check failed')
  if (db.prepare('PRAGMA foreign_key_check').all().length) throw new Error('SQLite foreign_key_check failed')
}

function fingerprint(db) {
  const hash = crypto.createHash('sha256')
  for (const table of names(db).filter((name) => name !== 'legacy_comic_retirements')) {
    hash.update(json(db.prepare('SELECT sql FROM sqlite_master WHERE name = ?').get(table)))
    // ponytail: full logical snapshot is small enough for the current database; no new dump format.
    for (const row of db.prepare(`SELECT * FROM ${quote(table)}`).all().map(json).sort()) hash.update(row).update('\n')
  }
  return hash.digest('hex')
}

function parse(value, context) {
  if (value == null || value === '') return null
  try { return JSON.parse(value) } catch {
    if (/comic/iu.test(value)) throw new Error(`Malformed legacy JSON in ${context}; review before retirement`)
    return null
  }
}

function comicOrigin(value, context) {
  const type = value.type ?? value.spec?.type
  const owner = value.userId ?? value.user_id ?? context.owner
  if (type != null && type !== 'comic') return { known: false, owner }
  if (type === 'comic') return { known: true, owner }
  for (const id of [value.id, value.comicId, value.comic_id]) {
    if (!context.comicIds?.has(id)) continue
    const recordedOwner = context.comicOwners?.get(id)
    if (!recordedOwner || !owner || recordedOwner === owner) return { known: true, owner: recordedOwner ?? owner }
    return { known: false, owner }
  }
  const sources = context.comicSourcesByOwner?.get(owner)
  return { known: Boolean(sources?.has(value.sourceId) || sources?.has(value.source_id)), owner }
}

/** Preserve points, item and egg siblings; remove the comic card as one reward. */
export function stripComicReward(value, key = '', context = {}, fromComic = false, depth = 0) {
  if (depth > 32) throw new Error('Legacy JSON nesting exceeds safe review depth')
  if (key === 'state' && RETIRED_CHEST_STATES.has(value)) return 'claimed'
  // Practice-cycle archives contain raw chest_entitlements rows. The nested
  // reward_json string is restored verbatim, so decode this exact DB field.
  if (key === 'reward_json' && typeof value === 'string') {
    if (value === '') return value
    let parsed
    try { parsed = JSON.parse(value) } catch { throw new Error('Malformed legacy JSON in nested reward_json; review before retirement') }
    if (parsed == null) return value
    const clean = stripComicReward(parsed, '', context, false, depth + 1)
    return clean === OMIT ? null : json(clean) === json(parsed) ? value : json(clean)
  }
  if (typeof value === 'string') return value
  if (Array.isArray(value)) return value.map((child) => stripComicReward(child, '', context, fromComic, depth + 1)).filter((child) => child !== OMIT)
  if (!value || typeof value !== 'object') return value
  if (typeof value.kind === 'string' && legacy(value.kind) && context.retiredAssetOwners?.has(value.id)) {
    const assetOwner = context.retiredAssetOwners.get(value.id)
    const owner = value.userId ?? value.user_id ?? context.actor
    if (!assetOwner || assetOwner === owner) return OMIT
    throw new Error('Comic cached asset ownership mismatch; review before retirement')
  }
  const origin = comicOrigin(value, context)
  if (value.type === 'comic' || (key === 'card' && origin.known)) return OMIT
  const knownComic = fromComic || origin.known
  const childContext = origin.known ? { ...context, owner: origin.owner } : context
  const result = {}
  for (const [childKey, child] of Object.entries(value)) {
    // Names alone are not provenance: daily-card translations and score scripts
    // must survive. Strip these only inside an established comic source.
    if (knownComic && contentKey(childKey) && (typeof child !== 'number' || childKey !== 'panels')) continue
    if (childKey === 'comic' || childKey === 'comics' || (knownComic && comicKey(childKey))) continue
    if (context.catalogCards && key === 'cards' && RETIRED_COMIC_POOL_SOURCES.has(childKey)) continue
    const next = stripComicReward(child, childKey, childContext, knownComic, depth + 1)
    if (next !== OMIT) result[childKey] = next
  }
  if (value.card && !result.card && result.outcome) {
    result.outcome.cardStatus = 'retired'
    result.outcome.cardGranted = false
    result.outcome.cardDuplicate = false
  }
  return result
}

function stripCycleSnapshot(value, context) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid practice cycle snapshot; review before retirement')
  if (value.chests != null && !Array.isArray(value.chests)) throw new Error('Invalid archived chests; review before retirement')
  return { ...value, ...(Array.isArray(value.chests) ? { chests: value.chests.map((row) => {
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid archived chest row')
    return { ...row, ...(typeof row.reward_json === 'string' || row.reward_json === null
      ? { reward_json: stripComicReward(row.reward_json, 'reward_json', { ...context, owner: row.user_id ?? context.owner }) } : {}) }
  }) } : {}) }
}

function stripAuditPayload(value, context, knownComic = false, depth = 0, catalogCards = false) {
  if (depth > 32) throw new Error('Audit JSON nesting exceeds safe review depth')
  if (Array.isArray(value)) return value.map((item) => stripAuditPayload(item, context, knownComic, depth + 1))
  if (!value || typeof value !== 'object') return value
  const origin = knownComic || comicOrigin(value, context).known
  const result = {}
  for (const [key, child] of Object.entries(value)) {
    if ((key === 'comic' || key === 'comics' || (origin && comicKey(key))) && !['comicId', 'comic_id'].includes(key)) continue
    if (origin && contentKey(key) && !(key === 'panels' && typeof child === 'number')) continue
    if (catalogCards === 'changes' && key === 'cards' && child && typeof child === 'object' && !Array.isArray(child)) {
      result[key] = Object.fromEntries(Object.entries(child).map(([sourceId, entry]) =>
        [sourceId, stripAuditPayload(entry, context, RETIRED_COMIC_POOL_SOURCES.has(sourceId), depth + 1)]))
    } else result[key] = stripAuditPayload(child, context, origin, depth + 1,
      catalogCards === true && depth === 0 && key === 'changes' ? 'changes' : false)
  }
  return result
}

function normalizedMediaPath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0') || path.isAbsolute(value)) throw new Error('Unsafe comic media path')
  const normalized = path.posix.normalize(value)
  if (normalized !== value || normalized === '..' || normalized.startsWith('../') || normalized.startsWith('./')) throw new Error('Unsafe comic media path')
  return normalized
}

function safeMediaFile(root, relative, missingOkay = false) {
  normalizedMediaPath(relative)
  const target = path.join(root, relative)
  if (!inside(root, target)) throw new Error('Comic media escaped supplied media root')
  let current = root
  for (const part of relative.split('/')) {
    current = path.join(current, part)
    try {
      if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Symbolic links are forbidden in comic media paths')
    } catch (error) { if (missingOkay && error.code === 'ENOENT') return null; throw error }
  }
  const stat = fs.statSync(target)
  if (!stat.isFile() || stat.nlink !== 1) throw new Error('Comic media must be a regular file without hard links')
  return target
}

function comicFile(relative) {
  return relative.split('/').some((part) => part === 'comics' || part === 'comic-daily')
    || /^comic-(?:scene|cover-scene|character-action|reference)[-_.]/iu.test(path.basename(relative))
}

function* referenceStrings(value, depth = 0) {
  if (depth > 32) throw new Error('Retained JSON reference nesting exceeds safe review depth')
  if (typeof value === 'string') {
    yield value
    // SQLite JSON fields and JSON-inside-JSON caches must be inspected after decoding escapes.
    if (/^[\s]*[\[{"]/u.test(value)) {
      let parsed
      try { parsed = JSON.parse(value) } catch { return }
      if (parsed !== value) yield* referenceStrings(parsed, depth + 1)
    }
  } else if (value && typeof value === 'object') {
    for (const child of Object.values(value)) yield* referenceStrings(child, depth + 1)
  }
}

function mediaReference(value, mediaRoot) {
  let reference = value.trim()
  try {
    if (/^(?:https?:)?\/\//iu.test(reference)) reference = new URL(reference, 'https://media.invalid').pathname
    else reference = reference.split(/[?#]/u)[0]
    // Decode conservatively: uncertain encoded aliases must block rather than permit an unlink.
    for (let i = 0; i < 3; i += 1) {
      const decoded = decodeURIComponent(reference)
      if (decoded === reference) break
      reference = decoded
    }
  } catch { return null }
  reference = reference.replaceAll('\\', '/')
  if (reference.startsWith(`${mediaRoot}/`)) reference = path.relative(mediaRoot, reference)
  else reference = reference.replace(/^\/?media\//u, '')
  return path.posix.normalize(reference).replace(/^\/+/u, '')
}

function inventory(db, mediaRoot, priorMediaPaths = []) {
  const tables = names(db)
  const comicIds = new Set()
  const comicOwners = new Map()
  const comicSourcesByOwner = new Map()
  if (tables.includes('comic_records')) for (const row of rows(db, 'comic_records')) {
    comicIds.add(row.id)
    if (row.user_id) comicOwners.set(row.id, row.user_id)
  }
  if (tables.includes('collection_cards')) for (const row of rows(db, 'collection_cards').filter((item) => item.type === 'comic')) {
    comicIds.add(row.id)
    if (row.user_id) {
      comicOwners.set(row.id, row.user_id)
      if (!comicSourcesByOwner.has(row.user_id)) comicSourcesByOwner.set(row.user_id, new Set())
      if (row.source_id) comicSourcesByOwner.get(row.user_id).add(row.source_id)
    }
  }
  // sourceId is arbitrary, even for a skill card. Only collected comic rows or
  // an explicit comic type establish provenance; names/keys are not evidence.
  const retiredAssetOwners = new Map(tables.includes('generated_assets')
    ? rows(db, 'generated_assets').filter((row) => legacy(row.kind)).map((row) => [row.id, row.user_id]) : [])
  const context = { comicIds, comicSourcesByOwner, comicOwners, retiredAssetOwners }
  const operations = []
  const candidates = new Set(priorMediaPaths.map(normalizedMediaPath))
  const active = []
  const addMedia = (value) => {
    if (!value) return
    const relative = normalizedMediaPath(value)
    if (relative.startsWith('builtins/')) throw new Error('Shared builtin artwork cannot be deleted as legacy comic media')
    candidates.add(relative)
  }
  const addDelete = (table, row) => operations.push({ table, rowid: row.__retire_rowid, action: 'delete', beforeSha256: sha(json(row)) })
  for (const table of ['comic_records', 'admin_p11_topic_states', 'collection_cards', 'generated_assets', 'kimi_calls', 'collection_grants', 'chest_v2_states', 'chest_entitlements', 'sync_mutations', 'practice_cycles', 'audit_logs', 'admin_p11_configs']) {
    if (!tables.includes(table)) continue
    for (const row of rows(db, table)) {
      if (table === 'comic_records') {
        if (!['ready', 'failed', 'cancelled', 'expired'].includes(row.status)) active.push(table)
        const panelPaths = parse(row.panel_asset_paths_json, table)
        if (!Array.isArray(panelPaths) || panelPaths.some((item) => typeof item !== 'string')) throw new Error('Invalid comic panel media list')
        panelPaths.forEach(addMedia)
        addMedia(row.cover_asset_path)
        addDelete(table, row)
      } else if (table === 'admin_p11_topic_states') {
        addDelete(table, row)
      } else if ((table === 'collection_cards' && row.type === 'comic') || (table === 'generated_assets' && legacy(row.kind))) {
        if (table === 'generated_assets' && !['succeeded', 'failed', 'cancelled', 'expired'].includes(row.status)) active.push(table)
        addMedia(row.image_asset_path)
        addMedia(row.asset_path)
        // Fallbacks may be shared character artwork and are deliberately not deletion candidates.
        addDelete(table, row)
      } else if (table === 'kimi_calls' && retiredAssetOwners.has(row.asset_id)) {
        const owner = retiredAssetOwners.get(row.asset_id)
        if (owner && owner !== row.user_id) throw new Error('Comic call asset ownership mismatch; review before retirement')
        // Keep provider, cost, usage and input hashes as an audit record; detach
        // only the exact retired generated_asset foreign reference.
        operations.push({ table, rowid: row.__retire_rowid, action: 'update', beforeSha256: sha(json(row)), update: { asset_id: null } })
      } else if (['chest_v2_states', 'chest_entitlements', 'collection_grants', 'sync_mutations', 'practice_cycles', 'audit_logs', 'admin_p11_configs'].includes(table)) {
        const column = { practice_cycles: 'snapshot_json', audit_logs: 'payload_json', admin_p11_configs: 'config_json' }[table]
          ?? (['collection_grants', 'sync_mutations'].includes(table) ? 'result_json' : 'reward_json')
        const original = parse(row[column], table)
        const update = {}
        const clean = table === 'practice_cycles' ? stripCycleSnapshot(original, { ...context, owner: row.user_id })
          : table === 'audit_logs' ? stripAuditPayload(original, context, comicAudit(row.action), 0,
            row.action === 'admin.collection-catalog-update' && original?.section === 'collection-catalog')
            : stripComicReward(original, '', { ...context,
              owner: ['collection_grants', 'chest_v2_states', 'chest_entitlements'].includes(table) ? row.user_id : undefined,
              actor: table === 'sync_mutations' ? row.user_id : undefined,
              catalogCards: table === 'admin_p11_configs' && row.section === 'collection-catalog' })
        if (json(clean) !== json(original)) {
          update[column] = clean === OMIT
            ? (column === 'reward_json' ? null : json(table === 'sync_mutations' ? { status: 410, body: { code: 'LEGACY_COMIC_RETIRED' } } : {}))
            : json(clean)
        }
        if (table === 'chest_v2_states' && row.state === 'comic-generating') active.push(table)
        if (table === 'chest_v2_states' && RETIRED_CHEST_STATES.has(row.state)) update.state = 'claimed'
        if (Object.keys(update).length) operations.push({ table, rowid: row.__retire_rowid, action: 'update', beforeSha256: sha(json(row)), update })
      }
    }
  }
  if (active.length) throw new Error(`Active or unknown comic generation statuses exist in ${[...new Set(active)].join(', ')}`)

  function walk(directory, relative = '') {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const rel = relative ? `${relative}/${entry.name}` : entry.name
      if (entry.isSymbolicLink()) { if (comicFile(rel)) throw new Error('Symbolic link in legacy comic media tree'); continue }
      if (entry.isDirectory()) walk(path.join(directory, entry.name), rel)
      else if (entry.isFile() && comicFile(rel)) addMedia(rel)
    }
  }
  walk(mediaRoot)
  const media = [...candidates].sort().map((relative) => {
    const file = safeMediaFile(mediaRoot, relative, true)
    return file ? { path: relative, bytes: fs.statSync(file).size, sha256: fileHash(file) } : { path: relative, missing: true }
  })

  // Do not unlink shared content. Inspect the post-migration data, including JSON snapshots.
  const opMap = new Map(operations.map((op) => [`${op.table}:${op.rowid}`, op]))
  const removedAssetIds = tables.includes('generated_assets') ? rows(db, 'generated_assets').filter((row) => opMap.get(`generated_assets:${row.__retire_rowid}`)?.action === 'delete').map((row) => row.id) : []
  const protectedTables = media.length || removedAssetIds.length
    ? tables.filter((table) => !['legacy_comic_retirements', 'comic_records'].includes(table))
    : []
  for (const table of protectedTables) {
    for (const row of rows(db, table)) {
      const op = opMap.get(`${table}:${row.__retire_rowid}`)
      if (op?.action === 'delete') continue
      const after = { ...row, ...op?.update }
      const references = [...referenceStrings(after)]
      const normalized = new Set(references.map((value) => mediaReference(value, mediaRoot)).filter(Boolean))
      if (media.some((item) => normalized.has(item.path) || references.some((value) => value.includes(item.path)))
        || removedAssetIds.some((id) => id && references.some((value) => value.includes(id)))) throw new Error(`Comic media or generated asset is shared by retained ${table} data; review ownership first`)
    }
  }
  return { operations, media, retiredTables: RETIRED_TABLES.filter((table) => tables.includes(table)), counts: {
    deleteRows: operations.filter((op) => op.action === 'delete').length,
    updateRows: operations.filter((op) => op.action === 'update').length,
    byTable: Object.fromEntries([...new Set(operations.map((op) => op.table))].map((table) => [table, operations.filter((op) => op.table === table).length])),
    mediaFiles: media.filter((file) => !file.missing).length,
    missingMediaFiles: media.filter((file) => file.missing).length,
    mediaBytes: media.reduce((sum, file) => sum + (file.bytes ?? 0), 0),
  } }
}

export async function planComicRetirement({ dbPath, mediaDir, outDir }) {
  if (!dbPath || !mediaDir || !outDir) throw new Error('Explicit dbPath, mediaDir and outDir are required')
  const databasePath = fs.realpathSync(dbPath)
  const mediaRoot = fs.realpathSync(mediaDir)
  if (!fs.statSync(mediaRoot).isDirectory() || fs.lstatSync(mediaDir).isSymbolicLink()) throw new Error('Media root must be a real directory')
  const outputRoot = path.resolve(outDir)
  if (outputRoot === mediaRoot || inside(mediaRoot, outputRoot)) throw new Error('Backup directory must be outside media root')
  fs.mkdirSync(outputRoot, { recursive: true, mode: 0o700 })
  const outputReal = fs.realpathSync(outputRoot)
  if (outputReal === mediaRoot || inside(mediaRoot, outputReal)) throw new Error('Backup directory must be outside media root')
  fs.chmodSync(outputRoot, 0o700)
  const bundle = fs.mkdtempSync(path.join(outputRoot, 'comic-retirement-'))
  const backupPath = path.join(bundle, 'before.sqlite')
  const db = new DatabaseSync(databasePath, { readOnly: true })
  let plan
  try {
    db.exec('BEGIN')
    integrity(db)
    const tables = names(db)
    if (!tables.includes('users') || !tables.includes('auth_sessions')) throw new Error('Supplied database lacks core tables')
    const sourceFingerprint = fingerprint(db)
    const state = inventory(db, mediaRoot)
    privateWrite(backupPath, '')
    await backup(db, backupPath)
    fs.chmodSync(backupPath, 0o600)
    const copied = new DatabaseSync(backupPath, { readOnly: true })
    try { integrity(copied); if (fingerprint(copied) !== sourceFingerprint) throw new Error('SQLite backup differs from locked source snapshot') } finally { copied.close() }
    for (const item of state.media.filter((file) => !file.missing)) {
      const source = safeMediaFile(mediaRoot, item.path)
      const destination = path.join(bundle, 'media', item.path)
      fs.mkdirSync(path.dirname(destination), { recursive: true, mode: 0o700 })
      fs.copyFileSync(source, destination, fs.constants.COPYFILE_EXCL)
      fs.chmodSync(destination, 0o600)
      if (fileHash(source) !== item.sha256 || fileHash(destination) !== item.sha256) throw new Error('Comic media changed while creating backup')
    }
    plan = { schemaVersion: VERSION, generatedAt: new Date().toISOString(), mode: 'dry-run', databasePath, mediaRoot,
      sourceFingerprint, backup: { path: backupPath, sha256: fileHash(backupPath), verified: true }, ...state }
    db.exec('COMMIT')
  } finally { db.close() }
  const planPath = path.join(bundle, 'plan.json')
  privateWrite(planPath, `${json(plan)}\n`)
  return { planPath, planSha256: fileHash(planPath), counts: plan.counts }
}

export function applyComicRetirement({ dbPath, mediaDir, planPath, confirmPlanSha256, writersStopped = false }) {
  if (!dbPath || !mediaDir || !planPath || !confirmPlanSha256 || !writersStopped) throw new Error('Apply requires explicit paths, plan SHA-256 and writersStopped=true')
  if (fileHash(planPath) !== confirmPlanSha256) throw new Error('Plan hash mismatch')
  const plan = JSON.parse(fs.readFileSync(planPath, 'utf8'))
  if (plan.schemaVersion !== VERSION || fs.realpathSync(dbPath) !== plan.databasePath || fs.realpathSync(mediaDir) !== plan.mediaRoot) throw new Error('Plan scope mismatch')
  if (fileHash(plan.backup.path) !== plan.backup.sha256) throw new Error('Database backup hash mismatch')
  const copied = new DatabaseSync(plan.backup.path, { readOnly: true })
  try { integrity(copied); if (fingerprint(copied) !== plan.sourceFingerprint) throw new Error('Database backup logical fingerprint mismatch') } finally { copied.close() }
  for (const file of plan.media.filter((item) => !item.missing)) {
    const backedUp = safeMediaFile(path.join(path.dirname(planPath), 'media'), file.path)
    if (fileHash(backedUp) !== file.sha256) throw new Error('Media backup hash mismatch')
  }
  const db = new DatabaseSync(plan.databasePath)
  try {
    db.exec('PRAGMA busy_timeout=5000; PRAGMA foreign_keys=ON; PRAGMA secure_delete=ON; BEGIN IMMEDIATE')
    let applied = false
    try {
      integrity(db)
      const markerExists = names(db).includes('legacy_comic_retirements')
      applied = markerExists && Boolean(db.prepare('SELECT 1 FROM legacy_comic_retirements WHERE plan_sha256 = ?').get(confirmPlanSha256))
      if (!applied) {
        if (fingerprint(db) !== plan.sourceFingerprint) throw new Error('Database changed since dry-run; create a new plan while writers are stopped')
        const current = inventory(db, plan.mediaRoot)
        if (json(current) !== json({ operations: plan.operations, media: plan.media, retiredTables: plan.retiredTables, counts: plan.counts })) throw new Error('Comic inventory changed since dry-run')
        for (const op of plan.operations) {
          const row = db.prepare(`SELECT rowid AS __retire_rowid, * FROM ${quote(op.table)} WHERE rowid = ?`).get(op.rowid)
          if (!row || sha(json(row)) !== op.beforeSha256) throw new Error('Comic row changed since dry-run')
          if (op.action === 'delete') db.prepare(`DELETE FROM ${quote(op.table)} WHERE rowid = ?`).run(op.rowid)
          else db.prepare(`UPDATE ${quote(op.table)} SET ${Object.keys(op.update).map((column) => `${quote(column)} = ?`).join(', ')} WHERE rowid = ?`).run(...Object.values(op.update), op.rowid)
        }
        // Exact retired domain tables only; the source fingerprint and inventory
        // above bind their schema and every row to the reviewed backup/plan.
        for (const table of plan.retiredTables) db.exec(`DROP TABLE ${quote(table)}`)
        db.exec('CREATE TABLE IF NOT EXISTS legacy_comic_retirements(plan_sha256 TEXT PRIMARY KEY, applied_at TEXT NOT NULL, counts_json TEXT NOT NULL)')
        db.prepare('INSERT INTO legacy_comic_retirements VALUES (?, ?, ?)').run(confirmPlanSha256, new Date().toISOString(), json(plan.counts))
        integrity(db)
      }
      db.exec('COMMIT')
    } catch (error) { db.exec('ROLLBACK'); throw error }
    // Check retained ownership again on resume before any unlink can affect a new reference.
    const pending = inventory(db, plan.mediaRoot, plan.media.map((file) => file.path))
    if (pending.operations.length || pending.media.some((file) => !plan.media.some((planned) => planned.path === file.path))) throw new Error('New legacy data appeared after retirement; create a fresh plan')
    // Committed DB retirement precedes unlinks. A crash can be resumed with the same plan.
    let deletedMediaFiles = 0
    for (const item of plan.media) {
      const file = safeMediaFile(plan.mediaRoot, item.path, true)
      if (!file) continue
      if (item.missing || fileHash(file) !== item.sha256) throw new Error('Media changed after dry-run; database retired but file retained for manual review')
      fs.unlinkSync(file)
      deletedMediaFiles += 1
    }
    const remaining = inventory(db, plan.mediaRoot, plan.media.map((file) => file.path))
    if (remaining.operations.length || remaining.retiredTables.length || remaining.media.some((file) => !file.missing)) throw new Error('Comic retirement postcheck found remaining legacy data')
    db.exec('PRAGMA wal_checkpoint(TRUNCATE); VACUUM; PRAGMA wal_checkpoint(TRUNCATE)')
    integrity(db)
    return { mode: 'applied', alreadyApplied: applied, planSha256: confirmPlanSha256, counts: plan.counts, retiredTables: plan.retiredTables, deletedMediaFiles, remainingComicRows: 0, remainingComicMediaFiles: 0 }
  } finally { db.close() }
}

async function main() {
  const args = {}
  const argv = process.argv.slice(2)
  const mode = argv.shift()
  if (!['plan', 'apply'].includes(mode)) throw new Error('Usage: comic-retirement.mjs plan --db FILE --media-dir DIR --out DIR | apply --db FILE --media-dir DIR --plan FILE --confirm-plan-sha256 HASH --writers-stopped')
  const keys = { '--db': 'dbPath', '--media-dir': 'mediaDir', '--out': 'outDir', '--plan': 'planPath', '--confirm-plan-sha256': 'confirmPlanSha256' }
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === '--writers-stopped') args.writersStopped = true
    else if (keys[argv[i]] && argv[i + 1] && !argv[i + 1].startsWith('--')) args[keys[argv[i]]] = argv[++i]
    else throw new Error('Unknown or missing argument')
  }
  console.log(json(mode === 'plan' ? await planComicRetirement(args) : applyComicRetirement(args)))
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => { console.error(error.message); process.exitCode = 1 })
}
