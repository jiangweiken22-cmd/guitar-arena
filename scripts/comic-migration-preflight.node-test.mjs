import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { formatReport, runComicMigrationPreflight } from './comic-migration-preflight.mjs'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comic-preflight-'))
  const media = path.join(root, 'media')
  fs.mkdirSync(path.join(media, 'u1', 'comics'), { recursive: true })
  fs.writeFileSync(path.join(media, 'u1', 'comics', 'panel.webp'), 'fixture')
  fs.mkdirSync(path.join(root, 'server'))
  fs.writeFileSync(path.join(root, 'server', 'routes-comics.mjs'), "export const path = '/api/v1/comics/today'\n")
  const dbPath = path.join(root, 'fixture.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE comic_records(id TEXT PRIMARY KEY, user_id TEXT, comic_date TEXT, topic_id TEXT, status TEXT, panel_asset_paths_json TEXT, cover_asset_path TEXT);
    CREATE TABLE daily_knowledge_cards(id TEXT PRIMARY KEY);
    CREATE TABLE collection_cards(id TEXT PRIMARY KEY, type TEXT, source_id TEXT, is_favorite INTEGER);
    CREATE TABLE chest_v2_states(id TEXT PRIMARY KEY, state TEXT, reward_json TEXT);
    CREATE TABLE chest_entitlements(id TEXT PRIMARY KEY, status TEXT, reward_json TEXT);
    CREATE TABLE audit_logs(id TEXT PRIMARY KEY, action TEXT);
    CREATE TABLE users(id TEXT PRIMARY KEY);
    CREATE TABLE auth_sessions(id TEXT PRIMARY KEY);
    INSERT INTO comic_records VALUES ('c1', 'u1', '2026-10-01', 'warm-up-first', 'failed', '["u1/comics/panel.webp", "u1/comics/missing.webp"]', NULL);
    INSERT INTO collection_cards VALUES ('card1', 'comic', 'card1', 1);
    INSERT INTO chest_v2_states VALUES ('chest1', 'comic-ready', '{"type":"comic"}');
    INSERT INTO audit_logs VALUES ('audit1', 'comic.cleanup');
  `)
  db.close()
  return { root, media, dbPath }
}

test('preflight is read-only and reports database, media, and source blockers', () => {
  const { root, media, dbPath } = fixture()
  const before = fs.readFileSync(dbPath)
  const report = runComicMigrationPreflight({ dbPath, mediaDir: media, repoRoot: root })
  assert.equal(report.mode, 'read-only-preflight')
  assert.equal(report.destructiveActionsPerformed, false)
  assert.equal(report.database.comicRecords.total, 1)
  assert.equal(report.database.comicRecords.activeQueuedOrGenerating, 0)
  assert.equal(report.database.comicCollectionCards.count, 1)
  assert.deepEqual(report.database.comicCollectionCards.bySourceId, { 'card1': { count: 1, favorites: 1 } })
  assert.equal(report.database.chestV2ComicStates, 1)
  assert.deepEqual(report.database.chestV2ComicRewardsByState, { 'comic-ready': 1 })
  assert.equal(report.media.fileCount, 1)
  assert.equal(report.media.referencedFileCount, 1)
  assert.deepEqual(report.media.missingReferences, ['u1/comics/missing.webp'])
  assert.equal(report.references.routeLikeLines, 1)
  assert.equal(report.cleanupPrecheck.eligible, false)
  assert.ok(report.cleanupPrecheck.blockers.some((blocker) => blocker.includes('Comic records remain')))
  assert.deepEqual(fs.readFileSync(dbPath), before)
  assert.match(formatReport(report), /does not delete or update database rows/u)
  fs.rmSync(root, { recursive: true, force: true })
})

test('missing database is represented as a blocked preflight instead of throwing', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comic-preflight-empty-'))
  const report = runComicMigrationPreflight({ dbPath: path.join(root, 'missing.db'), mediaDir: path.join(root, 'media'), repoRoot: root })
  assert.equal(report.database.opened, false)
  assert.equal(report.cleanupPrecheck.eligible, false)
  assert.ok(report.cleanupPrecheck.blockers.some((blocker) => blocker.includes('Database could not be opened')))
  fs.rmSync(root, { recursive: true, force: true })
})

test('preflight inventories nested comic media and type-only legacy rewards once per row', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comic-preflight-nested-'))
  const media = path.join(root, 'media')
  const nested = path.join(media, 'u1', 'comics', 'record-1')
  fs.mkdirSync(nested, { recursive: true })
  fs.writeFileSync(path.join(nested, 'panel.webp'), 'fixture')
  const dbPath = path.join(root, 'fixture.db')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    CREATE TABLE comic_records(id TEXT PRIMARY KEY, user_id TEXT, comic_date TEXT, topic_id TEXT, status TEXT, panel_asset_paths_json TEXT, cover_asset_path TEXT);
    CREATE TABLE chest_v2_states(id TEXT PRIMARY KEY, state TEXT, reward_json TEXT);
    CREATE TABLE chest_entitlements(id TEXT PRIMARY KEY, status TEXT, reward_json TEXT);
    CREATE TABLE users(id TEXT PRIMARY KEY);
    CREATE TABLE auth_sessions(id TEXT PRIMARY KEY);
    INSERT INTO comic_records VALUES ('c1', 'u1', '2026-10-01', 'warm-up-first', 'failed', '["u1/comics/record-1/panel.webp"]', NULL);
    INSERT INTO chest_v2_states VALUES ('chest1', 'claimed', '{"card":{"spec":{"type":"comic"}}}');
    INSERT INTO chest_entitlements VALUES ('ent1', 'granted', '{"type":"comic"}');
  `)
  db.close()

  const report = runComicMigrationPreflight({ dbPath, mediaDir: media, repoRoot: root })
  assert.equal(report.media.fileCount, 1)
  assert.equal(report.media.referencedFileCount, 1)
  assert.equal(report.media.orphanFileCount, 0)
  assert.equal(report.database.chestV2ComicStates, 1)
  assert.deepEqual(report.database.chestV2ComicRewardsByState, { claimed: 1 })
  assert.equal(report.database.legacyEntitlementComicRewards, 1)
  assert.ok(report.cleanupPrecheck.blockers.some((blocker) => blocker.includes('Chest rows still contain legacy comic states')))
  fs.rmSync(root, { recursive: true, force: true })
})

test('missing media root blocks cleanup instead of looking like an empty archive', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comic-preflight-no-media-'))
  const dbPath = path.join(root, 'fixture.db')
  const db = new DatabaseSync(dbPath)
  db.exec('CREATE TABLE users(id TEXT PRIMARY KEY); CREATE TABLE auth_sessions(id TEXT PRIMARY KEY);')
  db.close()
  const report = runComicMigrationPreflight({ dbPath, mediaDir: path.join(root, 'missing-media'), repoRoot: root })
  assert.equal(report.media.rootStatus.exists, false)
  assert.ok(report.cleanupPrecheck.blockers.some((blocker) => blocker.includes('MEDIA_DIR does not exist')))
  fs.rmSync(root, { recursive: true, force: true })
})
