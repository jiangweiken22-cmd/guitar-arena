#!/usr/bin/env node
/** Read-only inventory for planning the legacy comic retirement. */
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

// Keep this inventory bounded to source/docs/config; generated screenshots and
// release bundles are measured separately through the media walk.
const DEFAULT_EXCLUDES = new Set(['.git', 'node_modules', '.playwright-cli', 'coverage', 'dist', '.tmp', '.tmp-prototype-audit', '.codegraph', 'output', 'release', 'production', 'tmp-visual-check', 'media', '.build', 'DerivedData', 'build'])
const SOURCE_ROOTS = ['server', 'src', 'scripts', 'deploy', 'public', 'docs', 'package.json', 'package-lock.json', 'vite.config.ts', 'vitest.config.ts', 'AGENTS.md', 'CLAUDE.md']
const TEXT_EXTENSIONS = new Set(['.mjs', '.cjs', '.js', '.jsx', '.ts', '.tsx', '.css', '.html', '.json', '.md', '.txt', '.py', '.sh', '.conf', '.yml', '.yaml'])
const COMIC_PATTERN = /comic|comics|漫画/iu
const ROUTE_PATTERN = /(?:\/api\/v\d+\/[^\s'"`]*comics?[^\s'"`]*)|(?:\/admin\/(?:comic-topics|comics?))/iu

function tableNames(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().map((row) => row.name))
}

function tableCount(db, tables, table) {
  if (!tables.has(table)) return { present: false, rows: 0 }
  return { present: true, rows: Number(db.prepare(`SELECT COUNT(*) AS count FROM "${table}"`).get().count) }
}

function rowsIfTable(db, tables, table, sql) {
  return tables.has(table) ? db.prepare(sql).all() : []
}

function safeJsonArray(value) {
  try {
    const parsed = JSON.parse(value ?? '[]')
    return Array.isArray(parsed) ? parsed.filter((item) => typeof item === 'string' && item.length > 0) : []
  } catch {
    return []
  }
}

function within(root, candidate) {
  const relative = path.relative(root, candidate)
  return relative === '' || (!relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative))
}

function classifyReference(file) {
  if (file.startsWith('server/')) return file.endsWith('.test.mjs') ? 'tests' : 'server'
  if (file.startsWith('src/')) return /(?:\.test\.|\.spec\.)/u.test(file) ? 'tests' : 'frontend'
  if (file.startsWith('scripts/') || file.startsWith('deploy/')) return 'release-and-ops'
  if (file.startsWith('public/')) return 'public-assets'
  return 'other'
}

function walkTextFiles(root, relative = '') {
  const current = path.join(root, relative)
  let entries
  try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return [] }
  const files = []
  for (const entry of entries) {
    if (entry.isSymbolicLink()) continue
    const rel = path.join(relative, entry.name)
    if (entry.isDirectory()) {
      if (!DEFAULT_EXCLUDES.has(entry.name)) files.push(...walkTextFiles(root, rel))
    } else if (entry.isFile() && TEXT_EXTENSIONS.has(path.extname(entry.name).toLowerCase())) {
      files.push(rel)
    }
  }
  return files
}

function scanReferences(repoRoot) {
  const references = []
  const roots = SOURCE_ROOTS.flatMap((entry) => {
    const absolute = path.join(repoRoot, entry)
    try {
      if (fs.statSync(absolute).isFile()) return [entry]
    } catch { return [] }
    return walkTextFiles(repoRoot, entry)
  })
  for (const relative of roots) {
    let text
    try { text = fs.readFileSync(path.join(repoRoot, relative), 'utf8') } catch { continue }
    const lines = text.split(/\r?\n/u)
    const matches = []
    for (let index = 0; index < lines.length; index += 1) {
      if (!COMIC_PATTERN.test(lines[index])) continue
      matches.push({ line: index + 1, routeLike: ROUTE_PATTERN.test(lines[index]) })
      if (matches.length >= 500) break
    }
    if (matches.length) references.push({ file: relative.split(path.sep).join('/'), category: classifyReference(relative.split(path.sep).join('/')), matchingLines: matches.length, routeLikeLines: matches.filter((match) => match.routeLike).length, locations: matches.slice(0, 40).map(({ line, routeLike }) => ({ line, routeLike })) })
  }
  references.sort((a, b) => a.category.localeCompare(b.category) || a.file.localeCompare(b.file))
  const byCategory = Object.fromEntries([...new Set(references.map((item) => item.category))].map((category) => [category, references.filter((item) => item.category === category).reduce((sum, item) => sum + item.matchingLines, 0)]))
  return { files: references.length, matchingLines: references.reduce((sum, item) => sum + item.matchingLines, 0), routeLikeLines: references.reduce((sum, item) => sum + item.routeLikeLines, 0), byCategory, references }
}

function scanComicMedia(mediaDir, referencedPaths) {
  const root = path.resolve(mediaDir)
  let rootStatus = { exists: false, directory: false }
  try {
    const stat = fs.statSync(root)
    rootStatus = { exists: true, directory: stat.isDirectory() }
  } catch (error) {
    rootStatus.error = error?.code ?? error?.message ?? String(error)
  }
  const comicDirectories = []
  const files = []
  const unsafeSymlinks = []
  const unsafeReferences = []
  const missingReferences = []
  const existingReferenced = new Set()

  for (const relative of referencedPaths) {
    const resolved = path.resolve(root, relative)
    if (!within(root, resolved)) {
      unsafeReferences.push(relative)
      continue
    }
    try {
      const real = fs.realpathSync(resolved)
      if (!within(fs.realpathSync(root), real)) {
        unsafeReferences.push(relative)
        continue
      }
      existingReferenced.add(real)
    } catch {
      missingReferences.push(relative)
    }
  }

  function walk(directory) {
    let entries
    try { entries = fs.readdirSync(directory, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = path.join(directory, entry.name)
      const relative = path.relative(root, full).split(path.sep).join('/')
      const insideComicTree = relative.split('/').includes('comics')
      if (entry.isSymbolicLink()) {
        if (insideComicTree || entry.name === 'comics') unsafeSymlinks.push(relative)
        continue
      }
      if (entry.isDirectory()) {
        if (entry.name === 'comics') comicDirectories.push(path.relative(root, full).split(path.sep).join('/'))
        walk(full)
      } else if (entry.isFile() && insideComicTree) {
        let stat
        try { stat = fs.statSync(full) } catch { continue }
        const real = fs.realpathSync(full)
        files.push({ path: relative, bytes: stat.size, referencedByRecord: existingReferenced.has(real) })
      }
    }
  }
  walk(root)
  return {
    root,
    rootStatus,
    comicDirectories: comicDirectories.sort(),
    directoryCount: comicDirectories.length,
    fileCount: files.length,
    totalBytes: files.reduce((sum, file) => sum + file.bytes, 0),
    referencedFileCount: files.filter((file) => file.referencedByRecord).length,
    orphanFileCount: files.filter((file) => !file.referencedByRecord).length,
    files: files.sort((a, b) => a.path.localeCompare(b.path)),
    unsafeSymlinks: [...new Set(unsafeSymlinks)].sort(),
    missingReferences: [...new Set(missingReferences)].sort(),
    unsafeReferences: [...new Set(unsafeReferences)].sort(),
  }
}

function rewardHasComic(value) {
  if (value == null) return false
  let parsed
  try { parsed = JSON.parse(value) } catch { return /^comic(?:-|$)/iu.test(String(value)) }
  const visit = (node) => {
    if (typeof node === 'string') return /^comic(?:-|$)/iu.test(node)
    if (Array.isArray(node)) return node.some(visit)
    return node && typeof node === 'object' && Object.entries(node).some(([key, child]) =>
      (key === 'type' && typeof child === 'string' && child.toLowerCase() === 'comic') || visit(child))
  }
  return visit(parsed)
}

function inspectDatabase(dbPath) {
  const absolutePath = path.resolve(dbPath)
  if (!fs.existsSync(absolutePath)) return { path: absolutePath, opened: false, error: 'database file does not exist' }
  let db
  try {
    db = new DatabaseSync(absolutePath, { readOnly: true })
    const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0])
    const tables = tableNames(db)
    const comicRows = rowsIfTable(db, tables, 'comic_records', 'SELECT id, comic_date, topic_id, status, panel_asset_paths_json, cover_asset_path FROM comic_records')
    const statuses = Object.fromEntries([...new Set(comicRows.map((row) => row.status))].sort().map((status) => [status, comicRows.filter((row) => row.status === status).length]))
    const comicPaths = comicRows.flatMap((row) => [...safeJsonArray(row.panel_asset_paths_json), ...(row.cover_asset_path ? [row.cover_asset_path] : [])])
    const collectionRows = rowsIfTable(db, tables, 'collection_cards', "SELECT type, source_id, COUNT(*) AS count, SUM(CASE WHEN is_favorite = 1 THEN 1 ELSE 0 END) AS favorites FROM collection_cards WHERE type = 'comic' GROUP BY type, source_id ORDER BY source_id")
    const chestStates = rowsIfTable(db, tables, 'chest_v2_states', 'SELECT state, reward_json FROM chest_v2_states')
    const entitlementRows = rowsIfTable(db, tables, 'chest_entitlements', 'SELECT status, reward_json FROM chest_entitlements')
    const comicAuditCount = tables.has('audit_logs') ? Number(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE action LIKE '%comic%'").get().count) : 0
    const dailyCardCount = tableCount(db, tables, 'daily_knowledge_cards')
    return {
      path: absolutePath,
      opened: true,
      integrity: integrity.length === 1 && integrity[0] === 'ok' ? 'ok' : integrity,
      tables: Object.fromEntries(['comic_records', 'daily_knowledge_cards', 'collection_cards', 'chest_v2_states', 'chest_entitlements', 'audit_logs'].map((table) => [table, tableCount(db, tables, table)])),
      comicRecords: {
        total: comicRows.length,
        statuses,
        activeQueuedOrGenerating: comicRows.filter((row) => ['queued', 'generating'].includes(row.status)).length,
        uniqueTopics: new Set(comicRows.map((row) => row.topic_id).filter(Boolean)).size,
        dates: comicRows.map((row) => row.comic_date).filter(Boolean).sort(),
        mediaPathCount: comicPaths.length,
        mediaPaths: comicPaths,
      },
      comicCollectionCards: {
        count: collectionRows.reduce((sum, row) => sum + Number(row.count), 0),
        favorites: collectionRows.reduce((sum, row) => sum + Number(row.favorites ?? 0), 0),
        bySourceId: Object.fromEntries(collectionRows.map((row) => [row.source_id, { count: Number(row.count), favorites: Number(row.favorites ?? 0) }])),
      },
      chestV2LegacyStatesByState: Object.fromEntries([...new Set(chestStates.map((row) => row.state).filter((state) => /^comic(?:-|$)/iu.test(state ?? '')))]
        .sort().map((state) => [state, chestStates.filter((row) => row.state === state).length])),
      chestV2ComicRewardsByState: Object.fromEntries([...new Set(chestStates.filter((row) => rewardHasComic(row.reward_json)).map((row) => row.state ?? 'unknown'))]
        .sort().map((state) => [state, chestStates.filter((row) => rewardHasComic(row.reward_json) && (row.state ?? 'unknown') === state).length])),
      // Kept as a compatibility aggregate for existing reports/tests; this
      // intentionally includes either a legacy state or a comic reward.
      chestV2ComicStates: chestStates.filter((row) =>
        rewardHasComic(row.reward_json) || /^comic(?:-|$)/iu.test(row.state ?? '')).length,
      legacyEntitlementComicRewards: entitlementRows.filter((row) => rewardHasComic(row.reward_json)).length,
      comicAuditEvents: comicAuditCount,
      dailyKnowledgeCards: dailyCardCount.rows,
    }
  } catch (error) {
    return { path: absolutePath, opened: false, error: error?.message ?? String(error) }
  } finally {
    db?.close()
  }
}

function inspectBackup(backupPath) {
  if (!backupPath) return { supplied: false, verified: false }
  const absolutePath = path.resolve(backupPath)
  if (!fs.existsSync(absolutePath)) return { supplied: true, path: absolutePath, verified: false, error: 'backup file does not exist' }
  try {
    const db = new DatabaseSync(absolutePath, { readOnly: true })
    try {
      const integrity = db.prepare('PRAGMA integrity_check').all().map((row) => Object.values(row)[0])
      const tables = tableNames(db)
      const verified = integrity.length === 1 && integrity[0] === 'ok' && tables.has('users') && tables.has('auth_sessions')
      const stat = fs.statSync(absolutePath)
      const hash = crypto.createHash('sha256').update(fs.readFileSync(absolutePath)).digest('hex')
      return { supplied: true, path: absolutePath, verified, integrity: integrity.length === 1 ? integrity[0] : integrity, hasCoreTables: tables.has('users') && tables.has('auth_sessions'), bytes: stat.size, sha256: hash }
    } finally { db.close() }
  } catch (error) {
    return { supplied: true, path: absolutePath, verified: false, error: error?.message ?? String(error) }
  }
}

export function runComicMigrationPreflight({ dbPath = 'tingxian.db', mediaDir = 'media', repoRoot = process.cwd(), backupPath } = {}) {
  const database = inspectDatabase(dbPath)
  const media = scanComicMedia(mediaDir, database.comicRecords?.mediaPaths ?? [])
  const references = scanReferences(path.resolve(repoRoot))
  const blockers = []
  if (!database.opened) blockers.push('Database could not be opened read-only.')
  if (database.integrity !== 'ok') blockers.push('Database integrity check did not return ok.')
  if ((database.comicRecords?.activeQueuedOrGenerating ?? 0) > 0) blockers.push('Comic generation tasks are still queued or generating.')
  if ((database.comicRecords?.total ?? 0) > 0) blockers.push('Comic records remain; choose an archive or deletion policy before cleanup.')
  if ((database.comicCollectionCards?.count ?? 0) > 0) blockers.push('Comic collection cards remain and need a reversible type migration or retention decision.')
  if ((database.chestV2ComicStates ?? 0) + (database.legacyEntitlementComicRewards ?? 0) > 0) blockers.push('Chest rows still contain legacy comic states or rewards.')
  if (media.fileCount > 0) blockers.push('Comic media files remain; review and back them up before any deletion.')
  if (media.missingReferences.length > 0) blockers.push('Comic database rows reference missing media.')
  if (media.unsafeReferences.length > 0) blockers.push('Comic database contains media paths escaping MEDIA_DIR.')
  if (media.unsafeSymlinks.length > 0) blockers.push('Comic media tree contains symbolic links that require manual review.')
  if (!media.rootStatus.exists || !media.rootStatus.directory) blockers.push('MEDIA_DIR does not exist or is not a directory; media inventory is incomplete.')
  if (!inspectBackup(backupPath).verified) blockers.push('A verified offline database backup was not supplied.')
  const runtimeReferences = references.references.filter((item) => ['server', 'frontend', 'release-and-ops', 'public-assets'].includes(item.category))
  if (runtimeReferences.length > 0) blockers.push('Runtime, frontend, release, or public-asset source references remain.')
  blockers.push('Production database/media scope and observation window have not been independently verified by this local scanner.')
  return {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    mode: 'read-only-preflight',
    destructiveActionsPerformed: false,
    scope: 'local paths supplied to this process; does not establish production state',
    database,
    media,
    references,
    backup: inspectBackup(backupPath),
    cleanupPrecheck: { eligible: false, blockers },
  }
}

export function formatReport(report) {
  const lines = [
    '# Legacy comic migration preflight',
    '',
    `- Generated: ${report.generatedAt}`,
    `- Mode: ${report.mode}; destructive actions: ${report.destructiveActionsPerformed ? 'performed' : 'none'}`,
    `- Scope: ${report.scope}`,
    `- Cleanup precheck: ${report.cleanupPrecheck.eligible ? 'eligible' : 'blocked'}`,
    '',
    '## Database',
    '',
    `- Opened read-only: ${report.database.opened}`,
    `- Integrity: ${report.database.integrity ?? 'unknown'}`,
    `- Comic records: ${report.database.comicRecords?.total ?? 'unknown'} (${JSON.stringify(report.database.comicRecords?.statuses ?? {})})`,
    `- Active comic jobs: ${report.database.comicRecords?.activeQueuedOrGenerating ?? 'unknown'}`,
    `- Comic collection cards: ${report.database.comicCollectionCards?.count ?? 'unknown'}`,
    `- Legacy chest states: ${JSON.stringify(report.database.chestV2LegacyStatesByState ?? {})}`,
    `- Comic rewards in chest rows by state: ${JSON.stringify(report.database.chestV2ComicRewardsByState ?? {})}`,
    `- Comic rewards in entitlements: ${report.database.legacyEntitlementComicRewards ?? 0}`,
    `- Daily knowledge cards: ${report.database.dailyKnowledgeCards ?? 'unknown'}`,
    '',
    '## Media',
    '',
    `- Comic directories: ${report.media.directoryCount}`,
    `- Files: ${report.media.fileCount}; bytes: ${report.media.totalBytes}`,
    `- Orphan files: ${report.media.orphanFileCount}; missing references: ${report.media.missingReferences.length}; unsafe references: ${report.media.unsafeReferences.length}; unsafe symlinks: ${report.media.unsafeSymlinks?.length ?? 0}`,
    '',
    '## Source references',
    '',
    `- Files: ${report.references.files}; matching lines: ${report.references.matchingLines}; route-like lines: ${report.references.routeLikeLines}`,
    `- By category: ${JSON.stringify(report.references.byCategory)}`,
    '',
    '## Cleanup blockers',
    '',
    ...report.cleanupPrecheck.blockers.map((blocker) => `- ${blocker}`),
    '',
    'This report is an inventory and precheck only. It does not delete or update database rows, media, source files, or routes.',
    '',
  ]
  return lines.join('\n')
}

function parseArgs(argv) {
  const args = { dbPath: process.env.TINGXIAN_DB ?? 'tingxian.db', mediaDir: process.env.MEDIA_DIR ?? 'media', repoRoot: process.cwd(), out: 'output/comic-migration-preflight', backupPath: undefined }
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index]
    if (key === '--db') args.dbPath = argv[++index]
    else if (key === '--media-dir') args.mediaDir = argv[++index]
    else if (key === '--repo') args.repoRoot = argv[++index]
    else if (key === '--out') args.out = argv[++index]
    else if (key === '--backup') args.backupPath = argv[++index]
    else if (key === '--help' || key === '-h') args.help = true
    else throw new Error(`Unknown argument: ${key}`)
    if (key !== '--help' && key !== '-h' && argv[index] === undefined) throw new Error(`Missing value for ${key}`)
  }
  return args
}

function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) {
    console.log('Usage: node scripts/comic-migration-preflight.mjs [--db path] [--media-dir path] [--repo path] [--backup path] [--out directory]')
    return
  }
  const report = runComicMigrationPreflight(args)
  const outputDir = path.resolve(args.out)
  fs.mkdirSync(outputDir, { recursive: true, mode: 0o700 })
  try { fs.chmodSync(outputDir, 0o700) } catch {}
  const stamp = report.generatedAt.replace(/[:.]/gu, '-').replace(/Z$/u, 'Z')
  const jsonPath = path.join(outputDir, `comic-migration-preflight-${stamp}.json`)
  const markdownPath = path.join(outputDir, `comic-migration-preflight-${stamp}.md`)
  fs.writeFileSync(jsonPath, `${JSON.stringify(report, null, 2)}\n`, { mode: 0o600, flag: 'wx' })
  fs.writeFileSync(markdownPath, formatReport(report), { mode: 0o600, flag: 'wx' })
  console.log(`Read-only preflight reports written:\n${jsonPath}\n${markdownPath}`)
  console.log(`Comic rows=${report.database.comicRecords?.total ?? 'unknown'}, comic media files=${report.media.fileCount}, source reference files=${report.references.files}, cleanup eligible=${report.cleanupPrecheck.eligible}`)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main() } catch (error) { console.error(error?.message ?? error); process.exitCode = 1 }
}
