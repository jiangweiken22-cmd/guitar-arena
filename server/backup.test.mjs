/** P12:服务端数据库备份/恢复回归——备份可生成、完整性可校验、恢复后数据原样回来。 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, copyFileSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, utimesSync, writeFileSync, existsSync } from 'node:fs'
import { execFileSync, spawnSync } from 'node:child_process'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { openDatabase } from './db.mjs'
import { backupDatabase, backupDatabaseHandle, restoreDatabase, verifyBackup } from './backup.mjs'

const NOW = new Date().toISOString()

function seedUser(db, username) {
  db.prepare(
    'INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  ).run(`u-${username}`, username, 'hash', username, 'student', 'active', NOW, NOW)
}

/** 只读打开并列出用户名(不走 openDatabase,避免对只读库执行建表)。 */
function usernames(dbPath) {
  const db = new DatabaseSync(dbPath, { readOnly: true })
  try {
    return db.prepare('SELECT username FROM users ORDER BY username').all().map((row) => row.username)
  } finally {
    db.close()
  }
}

test('备份生成独立文件且内容完整', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tingxian-backup-'))
  const dbPath = join(dir, 'live.db')
  const db = openDatabase(dbPath)
  seedUser(db, 'ken')
  seedUser(db, 'test')
  db.close()

  const backupFile = backupDatabase(dbPath, join(dir, 'backups'))
  assert.ok(existsSync(backupFile), '备份文件应存在')
  assert.match(backupFile, /tingxian-.*\.db$/)
  assert.deepEqual(usernames(backupFile), ['ken', 'test'])
})

test('CLI 和在线备份均使用私有权限，同秒再次备份不覆盖旧文件', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2026-09-26T12:00:00Z') })
  const dir = mkdtempSync(join(tmpdir(), 'tingxian-backup-private-'))
  const backupDir = join(dir, 'backups')
  const dbPath = join(dir, 'live.db')
  mkdirSync(backupDir)
  chmodSync(backupDir, 0o755)
  const oldMask = process.umask(0o022)
  const db = openDatabase(dbPath)
  try {
    seedUser(db, 'first')
    const first = backupDatabase(dbPath, backupDir)
    const firstBytes = readFileSync(first)
    seedUser(db, 'second')
    const second = backupDatabase(dbPath, backupDir)
    const online = backupDatabaseHandle(db, backupDir)
    assert.notEqual(first, second, '同秒备份必须使用不同文件名')
    assert.deepEqual(readFileSync(first), firstBytes, '再次备份不得覆盖旧快照')
    assert.deepEqual(usernames(first), ['first'])
    assert.deepEqual(usernames(second), ['first', 'second'])
    for (const file of [first, second, online]) assert.equal(statSync(file).mode & 0o777, 0o600)
    assert.equal(statSync(backupDir).mode & 0o777, 0o700)
  } finally {
    db.close()
    process.umask(oldMask)
    rmSync(dir, { recursive: true, force: true })
  }
})

test('每日数据库和媒体备份为私有文件，同秒运行保留既有快照且不输出主密钥', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tingxian-daily-backup-'))
  const dbPath = join(dir, 'data/live.db')
  const backupDir = join(dir, 'backups')
  const fakeBin = join(dir, 'bin')
  for (const path of ['scripts', 'server', 'data/media', 'data/assets-generated', 'backups', 'bin']) mkdirSync(join(dir, path), { recursive: true })
  copyFileSync(new URL('../scripts/backup-db.mjs', import.meta.url), join(dir, 'scripts/backup-db.mjs'))
  copyFileSync(new URL('./backup.mjs', import.meta.url), join(dir, 'server/backup.mjs'))
  writeFileSync(join(fakeBin, 'date'), '#!/bin/sh\nprintf "20260926-120000\\n"\n', { mode: 0o755 })
  writeFileSync(join(dir, 'data/media/picture.txt'), 'original media')
  writeFileSync(join(dir, 'data/assets-generated/picture.txt'), 'original generated')
  const db = openDatabase(dbPath)
  seedUser(db, 'ken')
  db.close()
  const oldMask = process.umask(0o022)
  const secret = 'isolated-config-secret-do-not-print'
  try {
    const run = () => execFileSync('bash', [new URL('../deploy/backup-daily.sh', import.meta.url).pathname], {
      cwd: dir, encoding: 'utf8', env: { PATH: `${fakeBin}:${process.env.PATH}`, APP_DIR: dir, BACKUP_DIR: backupDir, TINGXIAN_DB: dbPath, TINGXIAN_CONFIG_SECRET: secret },
    })
    const firstOutput = run()
    const oldFiles = new Map(readdirSync(backupDir).map((file) => [file, readFileSync(join(backupDir, file))]))
    writeFileSync(join(dir, 'data/media/picture.txt'), 'changed media')
    const secondOutput = run()
    const files = readdirSync(backupDir)
    assert.equal(files.filter((file) => /^media-.*\.tar\.gz$/.test(file)).length, 2)
    assert.equal(files.filter((file) => /^assets-generated-.*\.tar\.gz$/.test(file)).length, 2)
    for (const [file, bytes] of oldFiles) assert.deepEqual(readFileSync(join(backupDir, file)), bytes, `旧快照被覆盖:${file}`)
    for (const file of files) assert.equal(statSync(join(backupDir, file)).mode & 0o777, 0o600, file)
    assert.equal(statSync(backupDir).mode & 0o777, 0o700)
    assert.ok(!`${firstOutput}${secondOutput}`.includes(secret))
  } finally {
    process.umask(oldMask)
    rmSync(dir, { recursive: true, force: true })
  }
})

function ownershipFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'tingxian-backup-owner-'))
  const backupDir = join(dir, 'backups')
  const fakeBin = join(dir, 'bin')
  for (const path of ['scripts', 'backups', 'bin', 'etc']) mkdirSync(join(dir, path))
  const calls = join(dir, 'calls.jsonl')
  const command = (name, source) => writeFileSync(join(fakeBin, name), `#!${process.execPath}\n${source}`, { mode: 0o755 })
  command('id', `const arg=process.argv.slice(2); console.log(arg[0]==='-u' ? (arg[1] || process.env.TEST_BACKUP_SERVICE ? '999' : '0') : (process.env.TEST_BACKUP_SERVICE ? 'tingxian' : 'root'));`)
  command('chown', `require('node:fs').appendFileSync(process.env.TEST_BACKUP_CALLS, JSON.stringify({command:'chown',args:process.argv.slice(2)})+'\\n');`)
  command('runuser', `const args=process.argv.slice(2); require('node:fs').appendFileSync(process.env.TEST_BACKUP_CALLS, JSON.stringify({command:'runuser',args})+'\\n'); if(args[0]!=='-u'||args[1]!=='tingxian'||args[2]!=='--')process.exit(2); const r=require('node:child_process').spawnSync(args[3],args.slice(4),{env:{...process.env,TEST_BACKUP_SERVICE:'1'},stdio:'inherit'});process.exit(r.status??1);`)
  writeFileSync(join(dir, 'scripts/backup-db.mjs'), `import {appendFileSync} from 'node:fs'; if(!process.env.TEST_BACKUP_SERVICE)throw Error('backup still runs as root'); appendFileSync(process.env.TEST_BACKUP_CALLS, JSON.stringify({command:'backup'})+'\\n');`)
  const env = { PATH: `${fakeBin}:${process.env.PATH}`, APP_DIR: dir, BACKUP_DIR: backupDir, BACKUP_USER: 'tingxian', TEST_BACKUP_CALLS: calls }
  const run = (args = [], overrides = {}) => spawnSync('bash', [new URL('../deploy/backup-daily.sh', import.meta.url).pathname, ...args], { cwd: dir, env: { ...env, ...overrides }, encoding: 'utf8' })
  return { dir, backupDir, calls, run }
}

test('root cron 降权到服务账号，备份不再生成 root 所有的私有目录', () => {
  const f = ownershipFixture()
  try {
    const result = f.run()
    assert.equal(result.status, 0, result.stderr)
    const calls = readFileSync(f.calls, 'utf8').trim().split('\n').map(JSON.parse)
    assert.ok(calls.some((call) => call.command === 'runuser' && call.args[1] === 'tingxian'))
    assert.ok(calls.some((call) => call.command === 'backup'))
  } finally { rmSync(f.dir, { recursive: true, force: true }) }
})

test('每日保留期只清理顶层过期快照，保留预发布嵌套快照和其他文件', () => {
  const f = ownershipFixture()
  const names = ['tingxian-old.db', 'media-old.tar.gz', 'assets-generated-old.tar.gz']
  const nested = join(f.backupDir, 'pre-release-20260926/database')
  const old = new Date('2020-01-01')
  try {
    mkdirSync(nested, { recursive: true })
    for (const name of names) {
      for (const dir of [f.backupDir, nested]) {
        const file = join(dir, name)
        writeFileSync(file, `snapshot:${name}`)
        utimesSync(file, old, old)
      }
    }
    const recent = join(f.backupDir, 'tingxian-recent.db')
    const unrelated = join(f.backupDir, 'pre-default-password.db')
    writeFileSync(recent, 'recent snapshot')
    writeFileSync(unrelated, 'separate recovery snapshot')
    utimesSync(unrelated, old, old)
    const result = f.run()
    assert.equal(result.status, 0, result.stderr)
    for (const name of names) {
      assert.equal(existsSync(join(f.backupDir, name)), false, `顶层过期快照应删除:${name}`)
      assert.equal(readFileSync(join(nested, name), 'utf8'), `snapshot:${name}`, `嵌套回退快照必须保留:${name}`)
    }
    assert.equal(readFileSync(recent, 'utf8'), 'recent snapshot')
    assert.equal(readFileSync(unrelated, 'utf8'), 'separate recovery snapshot')
  } finally { rmSync(f.dir, { recursive: true, force: true }) }
})

test('部署只迁移备份权限，不删除过期快照、不运行备份、不触碰主密钥', () => {
  const f = ownershipFixture()
  const files = ['tingxian-old.db', 'media-old.tar.gz', 'assets-generated-old.tar.gz']
  try {
    for (const name of files) {
      const path = join(f.backupDir, name)
      writeFileSync(path, `existing snapshot:${name}`, { mode: 0o644 })
      utimesSync(path, new Date('2020-01-01'), new Date('2020-01-01'))
    }
    const secretPath = join(f.dir, 'etc/tingxian.env')
    writeFileSync(secretPath, 'TINGXIAN_CONFIG_SECRET=do-not-copy-or-print', { mode: 0o640 })
    symlinkSync(secretPath, join(f.backupDir, 'tingxian-secret.db'))
    const result = f.run(['--prepare-only'])
    assert.equal(result.status, 0, result.stderr)
    assert.equal(statSync(f.backupDir).mode & 0o777, 0o700)
    for (const name of files) {
      const path = join(f.backupDir, name)
      assert.equal(readFileSync(path, 'utf8'), `existing snapshot:${name}`)
      assert.equal(statSync(path).mode & 0o777, 0o600)
    }
    assert.equal(readFileSync(secretPath, 'utf8'), 'TINGXIAN_CONFIG_SECRET=do-not-copy-or-print')
    assert.equal(statSync(secretPath).mode & 0o777, 0o640)
    const calls = readFileSync(f.calls, 'utf8').trim().split('\n').map(JSON.parse)
    assert.ok(!calls.some((call) => call.command === 'backup'))
    assert.ok(!JSON.stringify(calls).includes('tingxian-secret.db'))
    assert.ok(!JSON.stringify(calls).includes('etc/tingxian.env'))
    assert.ok(!`${result.stdout}${result.stderr}`.includes('do-not-copy-or-print'))
  } finally { rmSync(f.dir, { recursive: true, force: true }) }
})

test('root 权限迁移拒绝符号链接备份目录', () => {
  const f = ownershipFixture()
  try {
    rmSync(f.backupDir, { recursive: true })
    symlinkSync(join(f.dir, 'etc'), f.backupDir)
    const result = f.run(['--prepare-only'])
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /备份目录.*符号链接/)
    assert.equal(statSync(join(f.dir, 'etc')).mode & 0o777, 0o755)
    assert.ok(!existsSync(f.calls))
  } finally { rmSync(f.dir, { recursive: true, force: true }) }
})

test('root 权限迁移拒绝尾斜杠掩盖的符号链接目录', () => {
  const f = ownershipFixture()
  try {
    rmSync(f.backupDir, { recursive: true })
    symlinkSync(join(f.dir, 'etc'), f.backupDir)
    const result = f.run(['--prepare-only'], { BACKUP_DIR: `${f.backupDir}/` })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /备份目录.*符号链接/)
    assert.equal(statSync(join(f.dir, 'etc')).mode & 0o777, 0o755)
    assert.ok(!existsSync(f.calls))
  } finally { rmSync(f.dir, { recursive: true, force: true }) }
})

test('恢复把数据带回备份时点', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tingxian-restore-'))
  const dbPath = join(dir, 'live.db')
  const db = openDatabase(dbPath)
  seedUser(db, 'ken')
  db.close()

  const backupFile = backupDatabase(dbPath, join(dir, 'backups'))

  // 备份后继续写入破坏现场:新增账号(并可能留下 WAL 残留)
  const db2 = openDatabase(dbPath)
  seedUser(db2, 'intruder')
  db2.close()
  assert.deepEqual(usernames(dbPath), ['intruder', 'ken'])

  restoreDatabase(backupFile, dbPath)
  assert.deepEqual(usernames(dbPath), ['ken'], '恢复后只剩备份时点的数据')
})

test('损坏的备份被拒绝,不会替换正式库', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tingxian-corrupt-'))
  const dbPath = join(dir, 'live.db')
  const db = openDatabase(dbPath)
  seedUser(db, 'ken')
  db.close()

  const corrupt = join(dir, 'corrupt.db')
  writeFileSync(corrupt, Buffer.from('not a sqlite file at all'))
  assert.throws(() => verifyBackup(corrupt))
  assert.throws(() => restoreDatabase(corrupt, dbPath))
  assert.deepEqual(usernames(dbPath), ['ken'], '正式库未被破坏')
})

test('备份文件不能覆盖其自身', () => {
  const dir = mkdtempSync(join(tmpdir(), 'tingxian-self-'))
  const dbPath = join(dir, 'live.db')
  const db = openDatabase(dbPath)
  seedUser(db, 'ken')
  db.close()
  const backupFile = backupDatabase(dbPath, join(dir, 'backups'))
  assert.throws(() => restoreDatabase(backupFile, backupFile), /自身/)
})
