import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { applyComicRetirement, planComicRetirement } from './comic-retirement.mjs'

function fixture(t) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'comic-retirement-test-'))
  t.after(() => fs.rmSync(root, { recursive: true, force: true }))
  const mediaDir = path.join(root, 'media')
  const dbPath = path.join(root, 'fixture.sqlite')
  fs.mkdirSync(path.join(mediaDir, 'learner/comics/old-record'), { recursive: true })
  fs.mkdirSync(path.join(mediaDir, 'learner/world'), { recursive: true })
  fs.mkdirSync(path.join(mediaDir, 'builtins/characters'), { recursive: true })
  fs.writeFileSync(path.join(mediaDir, 'learner/comics/old-record/panel.png'), 'old comic panel')
  fs.writeFileSync(path.join(mediaDir, 'learner/world/comic-scene-record-p1.png'), 'old comic scene')
  fs.writeFileSync(path.join(mediaDir, 'builtins/characters/comic-character-pangda.png'), 'shared portrait')
  const db = new DatabaseSync(dbPath)
  db.exec(`
    PRAGMA journal_mode=WAL;
    CREATE TABLE users(id TEXT PRIMARY KEY, private_note TEXT);
    CREATE TABLE auth_sessions(id TEXT PRIMARY KEY);
    CREATE TABLE comic_records(id TEXT PRIMARY KEY, status TEXT, script_json TEXT, panel_asset_paths_json TEXT, cover_asset_path TEXT);
    CREATE TABLE admin_p11_topic_states(topic_id TEXT PRIMARY KEY, enabled INTEGER);
    CREATE TABLE collection_cards(id TEXT PRIMARY KEY, type TEXT, source_id TEXT, image_asset_path TEXT, is_favorite INTEGER);
    CREATE TABLE collection_grants(idempotency_key TEXT PRIMARY KEY, result_json TEXT);
    CREATE TABLE generated_assets(id TEXT PRIMARY KEY, kind TEXT, status TEXT, asset_path TEXT, fallback_path TEXT);
    CREATE TABLE kimi_calls(id TEXT PRIMARY KEY, user_id TEXT, asset_id TEXT, cost_estimate REAL, input_hash TEXT);
    CREATE TABLE chest_v2_states(id TEXT PRIMARY KEY, state TEXT, reward_json TEXT);
    CREATE TABLE chest_entitlements(id TEXT PRIMARY KEY, status TEXT, reward_json TEXT);
    CREATE TABLE point_ledger(id TEXT PRIMARY KEY, amount INTEGER);
    CREATE TABLE daily_knowledge_cards(id TEXT PRIMARY KEY, image_asset_path TEXT, character_snapshot_json TEXT);
    CREATE TABLE sync_mutations(client_mutation_id TEXT, user_id TEXT, result_json TEXT, PRIMARY KEY(user_id, client_mutation_id));
    INSERT INTO users VALUES('learner', 'not included in plans');
    INSERT INTO auth_sessions VALUES('private-session');
    INSERT INTO comic_records VALUES('old-record', 'ready', '{"panels":[{"translations":{"en":"old text"}}]}', '["learner/comics/old-record/panel.png"]', NULL);
    INSERT INTO admin_p11_topic_states VALUES('rest-is-music', 0);
    INSERT INTO collection_cards VALUES('comic-card', 'comic', 'old-record', 'learner/comics/old-record/panel.png', 1);
    INSERT INTO collection_cards VALUES('skill-card', 'skill', 'skill-open-strings', NULL, 1);
    INSERT INTO collection_grants VALUES('comic-grant', '{"card":{"type":"comic","sourceId":"old-record"}}');
    INSERT INTO collection_grants VALUES('skill-grant', '{"card":{"type":"skill"}}');
    INSERT INTO generated_assets VALUES('comic-scene-asset-uuid', 'comic-scene', 'succeeded', 'learner/world/comic-scene-record-p1.png', 'builtins/characters/comic-character-pangda.png');
    INSERT INTO generated_assets VALUES('character-base-uuid', 'character-base', 'succeeded', 'builtins/characters/comic-character-pangda.png', NULL);
    INSERT INTO kimi_calls VALUES('comic-cost','learner','comic-scene-asset-uuid',1.25,'unchanged-input-hash');
    INSERT INTO kimi_calls VALUES('character-cost','learner','character-base-uuid',0.75,'unchanged-character-hash');
    INSERT INTO chest_v2_states VALUES('chest1', 'comic-ready', '{"points":{"amount":12},"item":{"itemId":"pick"},"card":{"spec":{"type":"comic","title":"old card"}},"outcome":{"pointsCredited":12,"cardGranted":true,"cardStatus":"granted"}}');
    INSERT INTO chest_v2_states VALUES('chest2', 'revealed', '{"points":{"amount":6},"card":{"spec":{"type":"skill","title":"skill"}}}');
    INSERT INTO chest_entitlements VALUES('ent1', 'opened', '{"points":{"amount":12},"card":{"type":"comic"}}');
    INSERT INTO point_ledger VALUES('reward1', 12);
    INSERT INTO daily_knowledge_cards VALUES('daily-card-uuid', NULL, '{"assetPath":"builtins/characters/comic-character-pangda.png"}');
    INSERT INTO sync_mutations VALUES('comic-generate','learner','{"status":200,"body":{"comic":{"script":{"panels":[{"text":"old text"}]}}}}');
    INSERT INTO sync_mutations VALUES('chest-claim','learner','{"status":200,"body":{"state":"comic-ready","comic":{"state":"comic-ready"},"reward":{"points":{"amount":12},"card":{"spec":{"type":"comic"}}}}}');
    INSERT INTO sync_mutations VALUES('other-request','learner','{"status":200,"body":{"ok":true}}');
    INSERT INTO sync_mutations VALUES('comic-asset-task','learner','{"status":201,"body":{"task":{"id":"comic-scene-asset-uuid","kind":"comic-scene"},"created":true}}');
    ALTER TABLE comic_records ADD COLUMN user_id TEXT;
    UPDATE comic_records SET user_id='learner';
    ALTER TABLE collection_cards ADD COLUMN user_id TEXT;
    UPDATE collection_cards SET user_id='learner';
    ALTER TABLE collection_grants ADD COLUMN user_id TEXT;
    UPDATE collection_grants SET user_id='learner';
  `)
  db.close()
  return { root, dbPath, mediaDir, outDir: path.join(root, 'backups') }
}
const hash = (file) => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
function applyOptions(f, plan) { return { ...f, ...plan, confirmPlanSha256: plan.planSha256, writersStopped: true } }

// One end-to-end lifecycle exercises preservation, backup verification and safe rerun.
test('dry-run backs up exact SQLite/media state; apply retires comics and preserves unrelated data', async (t) => {
  const f = fixture(t)
  const before = hash(f.dbPath)
  const plan = await planComicRetirement(f)
  assert.equal(hash(f.dbPath), before)
  const planned = JSON.parse(fs.readFileSync(plan.planPath, 'utf8'))
  assert.equal(planned.mode, 'dry-run')
  assert.equal(planned.counts.mediaFiles, 2)
  assert.equal(planned.backup.verified, true)
  assert.equal(planned.schemaVersion, 2)
  assert.deepEqual(planned.retiredTables, ['comic_records', 'admin_p11_topic_states'])
  assert.equal(fs.readFileSync(plan.planPath, 'utf8').includes('private-session'), false)
  assert.equal(fs.readFileSync(plan.planPath, 'utf8').includes('not included in plans'), false)
  const copy = new DatabaseSync(planned.backup.path, { readOnly: true })
  assert.equal(copy.prepare('SELECT count(*) AS n FROM comic_records').get().n, 1)
  copy.close()
  assert.throws(() => applyComicRetirement({ ...applyOptions(f, plan), writersStopped: false }), /writersStopped/u)
  assert.throws(() => applyComicRetirement({ ...applyOptions(f, plan), confirmPlanSha256: 'bad' }), /Plan hash mismatch/u)
  const result = applyComicRetirement(applyOptions(f, plan))
  assert.equal(result.deletedMediaFiles, 2)
  const db = new DatabaseSync(f.dbPath)
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('comic_records', 'admin_p11_topic_states')").all(), [])
  assert.deepEqual(db.prepare('SELECT id FROM collection_cards').all().map((row) => row.id), ['skill-card'])
  assert.equal(db.prepare('SELECT count(*) AS n FROM collection_grants').get().n, 2, 'retain grant idempotency keys')
  assert.equal(JSON.parse(db.prepare('SELECT result_json FROM collection_grants WHERE idempotency_key=?').get('comic-grant').result_json).card, undefined)
  assert.deepEqual(db.prepare('SELECT id FROM generated_assets').all().map((row) => row.id), ['character-base-uuid'])
  assert.deepEqual({ ...db.prepare('SELECT * FROM kimi_calls WHERE id=?').get('comic-cost') }, { id: 'comic-cost', user_id: 'learner', asset_id: null, cost_estimate: 1.25, input_hash: 'unchanged-input-hash' })
  assert.equal(db.prepare('SELECT asset_id FROM kimi_calls WHERE id=?').get('character-cost').asset_id, 'character-base-uuid')
  const chest = db.prepare('SELECT * FROM chest_v2_states WHERE id=?').get('chest1')
  assert.equal(chest.state, 'claimed')
  const reward = JSON.parse(chest.reward_json)
  assert.deepEqual(reward.points, { amount: 12 })
  assert.deepEqual(reward.item, { itemId: 'pick' })
  assert.equal(reward.card, undefined)
  assert.equal(reward.outcome.pointsCredited, 12)
  assert.equal(reward.outcome.cardStatus, 'retired')
  assert.equal(db.prepare('SELECT amount FROM point_ledger').get().amount, 12)
  assert.equal(db.prepare('SELECT count(*) AS n FROM daily_knowledge_cards').get().n, 1)
  assert.equal(db.prepare('SELECT count(*) AS n FROM sync_mutations').get().n, 4, 'retain idempotency keys so old chest claims cannot pay again')
  assert.equal(JSON.parse(db.prepare('SELECT result_json FROM sync_mutations WHERE client_mutation_id=?').get('comic-asset-task').result_json).body.task, undefined)
  const cachedChest = JSON.parse(db.prepare('SELECT result_json FROM sync_mutations WHERE client_mutation_id=?').get('chest-claim').result_json)
  assert.equal(cachedChest.body.state, 'claimed')
  assert.deepEqual(cachedChest.body.reward.points, { amount: 12 })
  assert.equal(cachedChest.body.comic, undefined)
  assert.equal(cachedChest.body.reward.card, undefined)
  assert.deepEqual(JSON.parse(db.prepare('SELECT result_json FROM sync_mutations WHERE client_mutation_id=?').get('comic-generate').result_json).body, {})
  assert.equal(db.prepare('SELECT state FROM chest_v2_states WHERE id=?').get('chest2').state, 'revealed')
  db.close()
  assert.equal(fs.existsSync(path.join(f.mediaDir, 'learner/comics/old-record/panel.png')), false)
  assert.equal(fs.readFileSync(path.join(f.mediaDir, 'builtins/characters/comic-character-pangda.png'), 'utf8'), 'shared portrait')
  const again = applyComicRetirement(applyOptions(f, plan))
  assert.equal(again.alreadyApplied, true)
  assert.equal(again.deletedMediaFiles, 0)
})

test('active tasks, unsafe media, shared ownership and stale plans fail before mutation', async (t) => {
  for (const scenario of ['active', 'active-asset', 'active-chest', 'traversal', 'symlink', 'shared', 'stale', 'media-changed', 'backup-corrupt', 'media-backup-corrupt']) {
    await t.test(scenario, async (sub) => {
      const f = fixture(sub)
      const db = new DatabaseSync(f.dbPath)
      if (scenario === 'active') db.exec("UPDATE comic_records SET status='generating'")
      if (scenario === 'active-asset') db.exec("UPDATE generated_assets SET status='running' WHERE kind='comic-scene'")
      if (scenario === 'active-chest') db.exec("UPDATE chest_v2_states SET state='comic-generating' WHERE id='chest1'")
      if (scenario === 'traversal') db.exec("UPDATE comic_records SET panel_asset_paths_json='[\"../outside.png\"]'")
      if (scenario === 'shared') db.exec("UPDATE daily_knowledge_cards SET image_asset_path='learner/comics/old-record/panel.png'")
      if (scenario === 'symlink') {
        fs.unlinkSync(path.join(f.mediaDir, 'learner/comics/old-record/panel.png'))
        fs.symlinkSync(path.join(f.mediaDir, 'builtins/characters/comic-character-pangda.png'), path.join(f.mediaDir, 'learner/comics/old-record/panel.png'))
      }
      db.close()
      if (['active', 'active-asset', 'active-chest', 'traversal', 'symlink', 'shared'].includes(scenario)) {
        await assert.rejects(planComicRetirement(f), /Active|Unsafe|Symbolic|shared/u)
      } else {
        const plan = await planComicRetirement(f)
        if (scenario === 'stale') {
          const changed = new DatabaseSync(f.dbPath)
          changed.exec("UPDATE point_ledger SET amount=13")
          changed.close()
        } else if (scenario === 'media-changed') {
          fs.appendFileSync(path.join(f.mediaDir, 'learner/comics/old-record/panel.png'), 'changed')
        } else {
          const planned = JSON.parse(fs.readFileSync(plan.planPath, 'utf8'))
          const backupFile = scenario === 'backup-corrupt' ? planned.backup.path : path.join(path.dirname(plan.planPath), 'media/learner/comics/old-record/panel.png')
          fs.appendFileSync(backupFile, 'corrupt')
        }
        assert.throws(() => applyComicRetirement(applyOptions(f, plan)), /changed since dry-run|backup hash mismatch/u)
      }
      const unchanged = new DatabaseSync(f.dbPath)
      assert.equal(unchanged.prepare('SELECT COUNT(*) AS n FROM comic_records').get().n, 1)
      unchanged.close()
    })
  }
})


test('a committed retirement resumes interrupted media cleanup without deleting a new shared reference', async (t) => {
  const f = fixture(t)
  const plan = await planComicRetirement(f)
  const unlink = fs.unlinkSync
  fs.unlinkSync = () => { throw new Error('simulated cleanup interruption') }
  try { assert.throws(() => applyComicRetirement(applyOptions(f, plan)), /simulated cleanup interruption/u) } finally { fs.unlinkSync = unlink }
  const db = new DatabaseSync(f.dbPath)
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE name IN ('comic_records', 'admin_p11_topic_states')").all(), [])
  db.exec("UPDATE daily_knowledge_cards SET image_asset_path='learner/comics/old-record/panel.png'")
  db.close()
  assert.throws(() => applyComicRetirement(applyOptions(f, plan)), /shared/u)
  assert.equal(fs.existsSync(path.join(f.mediaDir, 'learner/comics/old-record/panel.png')), true)
  const unshared = new DatabaseSync(f.dbPath)
  unshared.exec('UPDATE daily_knowledge_cards SET image_asset_path=NULL')
  unshared.close()
  const result = applyComicRetirement(applyOptions(f, plan))
  assert.equal(result.alreadyApplied, true)
  assert.equal(result.deletedMediaFiles, 2)
})

test('decoded JSON and normalized media URL aliases protect shared artwork', async (t) => {
  const relative = 'learner/comics/old-record/panel.png'
  const cases = {
    unicode: '{"nested":{"assetPath":"learner\\u002fcomics\\u002fold-record\\u002fpanel.png"}}',
    nestedJson: JSON.stringify({ cache: '{"assetPath":"learner\\u002fcomics\\u002fold-record\\u002fpanel.png"}' }),
    encodedUrl: JSON.stringify({ imageUrl: 'https://lianjita.com/media/learner%2Fcomics%2Fold-record%2Fpanel.png?version=1#preview' }),
    escapedUrl: '{"imageUrl":"https:\\/\\/lianjita.com\\/media\\/learner\\/comics\\/old-record\\/panel.png"}',
    normalizedUrl: JSON.stringify({ imageUrl: '/media/learner/comics/./old-record/panel.png' }),
  }
  for (const [name, snapshot] of Object.entries(cases)) {
    await t.test(name, async (sub) => {
      const f = fixture(sub)
      const db = new DatabaseSync(f.dbPath)
      db.prepare('UPDATE daily_knowledge_cards SET character_snapshot_json=?').run(snapshot)
      db.close()
      await assert.rejects(planComicRetirement(f), /shared/u)
      assert.equal(fs.existsSync(path.join(f.mediaDir, relative)), true)
      const unchanged = new DatabaseSync(f.dbPath, { readOnly: true })
      assert.equal(unchanged.prepare('SELECT COUNT(*) AS n FROM comic_records').get().n, 1)
      unchanged.close()
    })
  }
})

test('root comic cache payloads become valid empty JSON while retaining NOT NULL idempotency rows', async (t) => {
  const f = fixture(t)
  const db = new DatabaseSync(f.dbPath)
  db.exec(`
    DROP TABLE collection_grants;
    CREATE TABLE collection_grants(idempotency_key TEXT PRIMARY KEY, result_json TEXT NOT NULL);
    INSERT INTO collection_grants VALUES('root-comic-grant','{"type":"comic","title":"legacy card"}');
    DROP TABLE sync_mutations;
    CREATE TABLE sync_mutations(client_mutation_id TEXT, user_id TEXT, result_json TEXT NOT NULL, PRIMARY KEY(user_id,client_mutation_id));
    INSERT INTO sync_mutations VALUES('root-comic-response','learner','{"type":"comic","script":{"panels":[]}}');
  `)
  db.close()
  const plan = await planComicRetirement(f)
  applyComicRetirement(applyOptions(f, plan))
  const check = new DatabaseSync(f.dbPath, { readOnly: true })
  assert.deepEqual(JSON.parse(check.prepare('SELECT result_json FROM collection_grants WHERE idempotency_key=?').get('root-comic-grant').result_json), {})
  assert.deepEqual(JSON.parse(check.prepare('SELECT result_json FROM sync_mutations WHERE client_mutation_id=?').get('root-comic-response').result_json), { status: 410, body: { code: 'LEGACY_COMIC_RETIRED' } })
  assert.equal(check.prepare('SELECT count(*) AS n FROM collection_grants').get().n, 1)
  assert.equal(check.prepare('SELECT count(*) AS n FROM sync_mutations').get().n, 1)
  check.close()
})

test('archived chest reward_json is decoded without changing practice, points or non-comic rewards', async (t) => {
  const f = fixture(t)
  const db = new DatabaseSync(f.dbPath)
  db.exec('CREATE TABLE practice_cycles(id TEXT PRIMARY KEY, user_id TEXT, status TEXT, snapshot_json TEXT NOT NULL)')
  const ordinaryReward = JSON.stringify({ points: { amount: 7 }, card: { type: 'skill', sourceId: 'scale' }, note: 'comic-book club practice' })
  const snapshot = {
    checkins: [{ id: 'archived-checkin', date: '2026-10-10' }],
    practiceSessions: [{ id: 'practice', seconds: 600 }],
    pointLedger: [{ id: 'paid', amount: 12, reference_id: 'comic-duplicate-audit-reference' }],
    chests: [
      { id: 'archived-comic', user_id: 'learner', status: 'opened', reward_json: JSON.stringify({ points: { amount: 12 }, item: { itemId: 'pick' }, card: { type: 'comic', sourceId: 'old-record', script: { panels: ['legacy scene'], translations: { en: 'legacy English' } } } }) },
      { id: 'archived-skill', status: 'opened', reward_json: ordinaryReward },
      { id: 'unopened', status: 'earned', reward_json: null },
    ],
  }
  db.prepare('INSERT INTO practice_cycles VALUES(?,?,?,?)').run('cycle1', 'learner', 'archived', JSON.stringify(snapshot))
  db.close()
  const plan = await planComicRetirement(f)
  assert.equal(plan.counts.byTable.practice_cycles, 1)
  applyComicRetirement(applyOptions(f, plan))
  const check = new DatabaseSync(f.dbPath)
  const result = JSON.parse(check.prepare('SELECT snapshot_json FROM practice_cycles').get().snapshot_json)
  assert.deepEqual(result.checkins, snapshot.checkins)
  assert.deepEqual(result.practiceSessions, snapshot.practiceSessions)
  assert.deepEqual(result.pointLedger, snapshot.pointLedger)
  assert.equal(check.prepare('SELECT status FROM practice_cycles').get().status, 'archived')
  assert.deepEqual(JSON.parse(result.chests[0].reward_json), { points: { amount: 12 }, item: { itemId: 'pick' } })
  assert.equal(result.chests[1].reward_json, ordinaryReward, 'unrelated nested JSON bytes stay unchanged')
  assert.equal(result.chests[2].reward_json, null)
  // Same shape as restore-cycle: restoring the archived raw entitlement row cannot revive the card.
  check.prepare('INSERT INTO chest_entitlements(id,status,reward_json) VALUES(?,?,?)')
    .run(result.chests[0].id, result.chests[0].status, result.chests[0].reward_json)
  assert.equal(JSON.parse(check.prepare('SELECT reward_json FROM chest_entitlements WHERE id=?').get('archived-comic').reward_json).card, undefined)
  check.close()
})

test('known comic provenance cleans unmarked content while keeping idempotency, audit facts and unrelated scripts/translations', async (t) => {
  const f = fixture(t)
  const db = new DatabaseSync(f.dbPath)
  db.exec(`CREATE TABLE audit_logs(id TEXT PRIMARY KEY, action TEXT, payload_json TEXT NOT NULL);
    CREATE TABLE admin_p11_configs(section TEXT PRIMARY KEY, config_json TEXT NOT NULL, revision INTEGER, updated_by TEXT, updated_at TEXT);`)
  const comic = { id: 'old-record', userId: 'learner', panelCount: 4, script: { panels: [{ dialogue: 'legacy' }], translations: { en: { title: 'Old English' } } }, panelAssetPaths: ['learner/comics/old-record/panel.png'] }
  const unrelated = { status: 200, body: { card: { id: 'daily-card-uuid', type: 'daily-knowledge', topic: { translations: { en: 'Keep knowledge' } } }, script: { panels: ['score annotations'] }, points: 12 }, requestFingerprintV2: 'v2.preserve' }
  db.prepare('INSERT INTO sync_mutations VALUES(?,?,?)').run('random-admin-key', 'admin', JSON.stringify({ status: 200, body: { ...comic, points: 12 }, requestFingerprintV2: 'v2.keep-admin-key' }))
  db.prepare('INSERT INTO sync_mutations VALUES(?,?,?)').run('comic-looking-unrelated-key', 'learner', JSON.stringify(unrelated))
  db.prepare('INSERT INTO collection_grants(idempotency_key,result_json,user_id) VALUES(?,?,?)').run('unmarked-card', JSON.stringify({ duplicate: true, pointsCompensation: 15, points: 99, card: { id: 'comic-card', userId: 'learner', sourceId: 'old-record', script: { panels: ['old'] }, translations: { en: 'old' } } }), 'learner')
  db.prepare('INSERT INTO collection_grants(idempotency_key,result_json,user_id) VALUES(?,?,?)').run('skill-source-word', JSON.stringify({ card: { type: 'skill', sourceId: 'comic-open-strings', script: { panels: ['keep'] }, translations: { en: 'keep' } }, points: 99 }), 'learner')
  db.prepare('INSERT INTO audit_logs VALUES(?,?,?)').run('comic-audit', 'comic.script-ready', JSON.stringify({ comicId: 'old-record', topicId: 'six-strings', panels: 4, code: null, script: comic.script, translations: { en: 'remove' }, pointsCompensation: 15 }))
  db.prepare('INSERT INTO audit_logs VALUES(?,?,?)').run('ordinary-audit', 'practice.save', JSON.stringify({ script: { panels: ['keep'] }, translations: { en: 'keep' }, points: 12 }))
  db.prepare('INSERT INTO audit_logs VALUES(?,?,?)').run('catalog-audit', 'admin.collection-catalog-update', JSON.stringify({ section: 'collection-catalog', revision: 2, changes: { cards: { 'chest-card-pick-star': { enabled: true, weight: 2, duplicatePoints: 9, script: comic.script, panelAssetPaths: comic.panelAssetPaths }, 'skill-card': { enabled: true } } } }))
  db.prepare('INSERT INTO admin_p11_configs VALUES(?,?,?,?,?)').run('collection-catalog', JSON.stringify({ cards: { 'chest-card-pick-star': { enabled: true, script: comic.script }, 'skill-card': { enabled: false, weight: 2 } }, rarityDuplicatePoints: { common: 9 } }), 7, 'admin', 'unchanged-time')
  db.prepare('INSERT INTO admin_p11_configs VALUES(?,?,?,?,?)').run('chest-pool', JSON.stringify({ eggChance: 10, script: { panels: ['keep config extension'] }, translations: { en: 'keep' } }), 8, 'admin', 'unchanged-time')
  db.close()
  const plan = await planComicRetirement(f)
  applyComicRetirement(applyOptions(f, plan))
  const check = new DatabaseSync(f.dbPath, { readOnly: true })
  const cached = JSON.parse(check.prepare('SELECT result_json FROM sync_mutations WHERE client_mutation_id=?').get('random-admin-key').result_json)
  assert.equal(cached.requestFingerprintV2, 'v2.keep-admin-key')
  assert.equal(cached.body.id, 'old-record')
  assert.equal(cached.body.points, 12)
  assert.equal(cached.body.script, undefined)
  assert.equal(cached.body.panelAssetPaths, undefined)
  assert.deepEqual(JSON.parse(check.prepare('SELECT result_json FROM sync_mutations WHERE client_mutation_id=?').get('comic-looking-unrelated-key').result_json), unrelated)
  const grant = JSON.parse(check.prepare('SELECT result_json FROM collection_grants WHERE idempotency_key=?').get('unmarked-card').result_json)
  assert.deepEqual(grant, { duplicate: true, pointsCompensation: 15, points: 99 })
  assert.equal(JSON.parse(check.prepare('SELECT result_json FROM collection_grants WHERE idempotency_key=?').get('skill-source-word').result_json).card.translations.en, 'keep')
  const audit = JSON.parse(check.prepare('SELECT payload_json FROM audit_logs WHERE id=?').get('comic-audit').payload_json)
  assert.deepEqual(audit, { comicId: 'old-record', topicId: 'six-strings', panels: 4, code: null, pointsCompensation: 15 })
  assert.equal(JSON.parse(check.prepare('SELECT payload_json FROM audit_logs WHERE id=?').get('ordinary-audit').payload_json).translations.en, 'keep')
  assert.deepEqual(JSON.parse(check.prepare('SELECT payload_json FROM audit_logs WHERE id=?').get('catalog-audit').payload_json), {
    section: 'collection-catalog', revision: 2, changes: { cards: {
      'chest-card-pick-star': { enabled: true, weight: 2, duplicatePoints: 9 }, 'skill-card': { enabled: true },
    } },
  })
  const catalog = check.prepare('SELECT * FROM admin_p11_configs WHERE section=?').get('collection-catalog')
  assert.deepEqual(JSON.parse(catalog.config_json), { cards: { 'skill-card': { enabled: false, weight: 2 } }, rarityDuplicatePoints: { common: 9 } })
  assert.equal(catalog.revision, 7); assert.equal(catalog.updated_at, 'unchanged-time')
  assert.equal(JSON.parse(check.prepare('SELECT config_json FROM admin_p11_configs WHERE section=?').get('chest-pool').config_json).translations.en, 'keep')
  check.close()
})

test('unmarked provenance is scoped to the content owner and never inferred from a cache actor or source words', async (t) => {
  const f = fixture(t)
  const db = new DatabaseSync(f.dbPath)
  const cases = {
    'same-owner-source': { owner: 'learner', card: { sourceId: 'old-record', script: { panels: ['retire'] } }, retired: true },
    'other-owner-source': { owner: 'other', card: { sourceId: 'old-record', script: { panels: ['keep'] } } },
    'conflicting-owner-id': { owner: 'other', card: { id: 'comic-card', userId: 'other', sourceId: 'old-record', translations: { en: 'keep' } } },
    'explicit-skill-type': { owner: 'learner', card: { id: 'comic-card', type: 'skill', sourceId: 'old-record', translations: { en: 'keep' } } },
    'source-word': { owner: 'learner', card: { type: 'skill', sourceId: 'comic-book-club', description: 'comic: keep this tag' } },
  }
  for (const [key, value] of Object.entries(cases)) {
    db.prepare('INSERT INTO collection_grants(idempotency_key,result_json,user_id) VALUES(?,?,?)')
      .run(key, JSON.stringify({ card: value.card, points: 31, pointsCompensation: 9, note: 'comic: ordinary practice tag' }), value.owner)
  }
  const noOwner = { status: 200, body: { card: { sourceId: 'old-record', script: { panels: ['unknown provenance'] } }, comicBookClub: 'keep', state: 'comic-book-club' }, requestFingerprintV2: 'v2.preserve' }
  db.prepare('INSERT INTO sync_mutations VALUES(?,?,?)').run('source-only-no-owner', 'learner', JSON.stringify(noOwner))
  const conflict = { status: 200, body: { id: 'old-record', userId: 'other', script: { panels: ['conflicting owner'] } } }
  db.prepare('INSERT INTO sync_mutations VALUES(?,?,?)').run('conflicting-comic-owner', 'admin', JSON.stringify(conflict))
  db.close()
  const plan = await planComicRetirement(f)
  applyComicRetirement(applyOptions(f, plan))
  const check = new DatabaseSync(f.dbPath, { readOnly: true })
  for (const [key, value] of Object.entries(cases)) {
    const saved = JSON.parse(check.prepare('SELECT result_json FROM collection_grants WHERE idempotency_key=?').get(key).result_json)
    assert.deepEqual(saved, { ...(value.retired ? {} : { card: value.card }), points: 31, pointsCompensation: 9, note: 'comic: ordinary practice tag' }, key)
  }
  for (const [key, expected] of [['source-only-no-owner', noOwner], ['conflicting-comic-owner', conflict]]) {
    assert.deepEqual(JSON.parse(check.prepare('SELECT result_json FROM sync_mutations WHERE client_mutation_id=?').get(key).result_json), expected)
  }
  check.close()
})

test('unknown audit content that still refers to retired media blocks before any database or media mutation', async (t) => {
  const f = fixture(t)
  const db = new DatabaseSync(f.dbPath)
  db.exec('CREATE TABLE audit_logs(id TEXT PRIMARY KEY, action TEXT, payload_json TEXT NOT NULL)')
  db.prepare('INSERT INTO audit_logs VALUES(?,?,?)').run('unknown-audit', 'practice.save', JSON.stringify({ script: { panels: ['learner/comics/old-record/panel.png'] }, translations: { en: 'unknown source' } }))
  db.close()
  const before = hash(f.dbPath)
  await assert.rejects(planComicRetirement(f), /shared by retained audit_logs/u)
  assert.equal(hash(f.dbPath), before)
  assert.equal(fs.existsSync(path.join(f.mediaDir, 'learner/comics/old-record/panel.png')), true)
})

test('malformed nested archive rewards block instead of restoring uncertain comic content', async (t) => {
  for (const [name, reward] of Object.entries({ literal: '{"card":{"type":"comic"', escaped: '{"card":{"type":"co\\u006dic"' })) {
    await t.test(name, async (sub) => {
      const f = fixture(sub)
      const db = new DatabaseSync(f.dbPath)
      db.exec('CREATE TABLE practice_cycles(id TEXT PRIMARY KEY, user_id TEXT, snapshot_json TEXT NOT NULL)')
      db.prepare('INSERT INTO practice_cycles VALUES(?,?,?)').run('broken-cycle', 'learner', JSON.stringify({ chests: [{ id: 'broken-chest', reward_json: reward }] }))
      db.close()
      const before = hash(f.dbPath)
      await assert.rejects(planComicRetirement(f), /Malformed legacy JSON in nested reward_json/u)
      assert.equal(hash(f.dbPath), before)
      assert.equal(fs.existsSync(path.join(f.mediaDir, 'learner/comics/old-record/panel.png')), true)
    })
  }
})
