import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { PNG } from 'pngjs'
import { openDatabase, nowIso } from './db.mjs'
import { DAILY_CARD_CHARACTER_ASSET_DIR, compositeDailyCard, freezeDailyCardCast, prepareDailyCardCast,
  readContainedFile, sha256, transparentPng, writeCardMedia, assertDailyCardGrounding, dailyCardGroundBand } from './daily-card-composite.mjs'

test('all 11 server-only exports match source/output/RGBA hashes, alpha and approved inventory', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(DAILY_CARD_CHARACTER_ASSET_DIR, 'manifest.json')))
  assert.equal(manifest.entries.length, 11)
  assert.equal(manifest.entries.filter((entry) => entry.pose !== 'base').length, 0)
  for (const entry of manifest.entries) {
    const bytes = readContainedFile(DAILY_CARD_CHARACTER_ASSET_DIR, entry.file)
    const decoded = transparentPng(bytes)
    assert.equal(sha256(bytes), entry.sha256, entry.file)
    assert.equal(sha256(decoded.image.data), entry.rgbaSha256, entry.file)
    if (fs.existsSync(entry.source)) {
      assert.equal(sha256(fs.readFileSync(entry.source)), entry.sourceSha256, entry.source)
    }
    assert.deepEqual(decoded.bounds, entry.bounds)
    assert.deepEqual([decoded.image.width, decoded.image.height], [entry.width, entry.height])
    assert.equal(fs.existsSync(path.join('public/assets/generated', entry.file)), false, 'new PNG references must stay server-only')
    if (entry.templateId === 'yiyi-queen') assert.equal(entry.access, 'ken')
  }
})

const BACKGROUND_QUALITY = { hasContinuousGround: true, foregroundPerspectiveFit: true, groundBand: 'lower-third', sceneQcVersion: 'observed-ground-band-v3' }
const COMPOSITE_OPTIONS = { backgroundQuality: BACKGROUND_QUALITY }

function member(index) {
  const image = new PNG({ width: 12, height: 16 })
  for (let y = 2; y < 14; y += 1) for (let x = 2; x < 10; x += 1) {
    const offset = (y * 12 + x) * 4
    image.data[offset] = 25 + index * 13; image.data[offset + 1] = 80; image.data[offset + 2] = 120
    image.data[offset + 3] = 255
  }
  return { image, bounds: [2, 2, 10, 14], frozenPath: `owner/${index}.png`,
    character: { id: `character-${index}`, characterVersion: 'v1', renderRef: { sha256: `hash-${index}`, pose: 'base' } } }
}

test('deterministic portrait composition includes 1/2/6/7/11 complete non-overlapping characters and actual source pixels', () => {
  const background = { width: 9, height: 16, data: Buffer.alloc(9 * 16 * 4, 255) }
  for (const count of [1, 2, 6, 7, 11]) {
    const cast = Array.from({ length: count }, (_, index) => member(index))
    const first = compositeDailyCard(background, cast, 'frozen-scene', COMPOSITE_OPTIONS)
    assert.deepEqual(first.bytes, compositeDailyCard(background, cast, 'frozen-scene', COMPOSITE_OPTIONS).bytes)
    const pixels = PNG.sync.read(first.bytes)
    assert.deepEqual([pixels.width, pixels.height], [1152, 2048])
    assert.equal(first.manifest.cast.length, count)
    const floor = first.manifest.grounding.band
    assert.equal(first.manifest.version, 'rgba-grounded-cast-v2')
    assert.equal(floor.choice, 'lower-third')
    for (const [index, ref] of first.manifest.cast.entries()) {
      const [left, top, right, bottom] = ref.bounds
      assert.ok(left >= 0 && top >= 0 && right <= 1152 && bottom <= 2048)
      const offset = (Math.floor((top + bottom) / 2) * pixels.width + Math.floor((left + right) / 2)) * 4
      assert.deepEqual([...pixels.data.subarray(offset, offset + 4)], [25 + index * 13, 80, 120, 255])
      const [contactX, contactY] = ref.groundContact
      assert(contactY >= floor.top && contactY <= floor.bottom)
      assert(ref.renderedContactAlpha >= 64)
      // No fake foreground is painted: the ground remains the exact
      // supplied background, with only a small contact shadow.
      const supportOffset = (contactY * pixels.width + contactX) * 4
      assert.equal(pixels.data[supportOffset + 3], 255)
      assert(pixels.data[supportOffset] < 255)
      for (const other of first.manifest.cast.slice(index + 1)) {
        const [l, t, r, b] = other.bounds
        assert.ok(right <= l || r <= left || bottom <= t || b <= top)
      }
    }
  }
})

test('real reviewed alpha residue cannot move feet off the deterministic ground, and missing support is rejected', () => {
  const inventory = JSON.parse(readContainedFile(DAILY_CARD_CHARACTER_ASSET_DIR, 'manifest.json'))
  const entry = inventory.entries.find((item) => item.templateId === 'pangda')
  const bytes = readContainedFile(DAILY_CARD_CHARACTER_ASSET_DIR, entry.file)
  const decoded = transparentPng(bytes)
  const cast = [{ ...decoded, frozenPath: entry.file,
    character: { id: 'panda', characterVersion: 'v1', renderRef: entry } }]
  const background = { width: 9, height: 16, data: Buffer.alloc(9 * 16 * 4, 255) }
  const result = compositeDailyCard(background, cast, 'alpha-proof', COMPOSITE_OPTIONS)
  const avatar = result.manifest.cast[0]
  assert(avatar.visibleSourceBounds[0] > decoded.bounds[0], 'near-transparent full-canvas pixels cannot decide the visible crop')
  assert.doesNotThrow(() => assertDailyCardGrounding(result.manifest))
  assert.throws(() => assertDailyCardGrounding({ ...result.manifest,
    cast: [{ ...avatar, groundContact: [avatar.groundContact[0], 50] }] }), { code: 'DAILY_CARD_GROUNDING_INVALID' })
  assert.throws(() => assertDailyCardGrounding({ ...result.manifest,
    cast: [{ ...avatar, renderedContactAlpha: 0 }] }), { code: 'DAILY_CARD_GROUNDING_INVALID' })
  for (const bad of [undefined, {}, { ...BACKGROUND_QUALITY, groundBand: 'none' }, { ...BACKGROUND_QUALITY, hasContinuousGround: false }]) {
    assert.throws(() => dailyCardGroundBand(bad), { code: 'DAILY_CARD_BACKGROUND_GROUND_UNSUITABLE' })
    assert.throws(() => compositeDailyCard(background, cast, 'negative', { backgroundQuality: bad }), { code: 'DAILY_CARD_BACKGROUND_GROUND_UNSUITABLE' })
  }
  assert.throws(() => compositeDailyCard(background, Array.from({length:50}, (_,i)=>member(i)), 'overcrowded', COMPOSITE_OPTIONS), { code: 'DAILY_CARD_CAST_NOT_LEGIBLE' })
  const final = PNG.sync.read(result.bytes)
  assert.deepEqual([...final.data.subarray(0,4)], [255,255,255,255], 'unoccupied scene pixels must not become a synthetic floor')

})

test('approved custom version and owner are frozen; source replacement, opaque/corrupt input and links fail honestly', () => {
  const db = openDatabase(':memory:')
  const mediaRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'daily-cast-'))
  const now = nowIso()
  try {
    db.prepare("INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES('owner', 'owner', 'x', 'owner', 'student', 'active', ?, ?)").run(now, now)
    const bytes = PNG.sync.write(member(0).image)
    writeCardMedia(mediaRoot, 'owner/approved.png', bytes)
    db.prepare(`INSERT INTO generated_assets(id, user_id, world_id, kind, variant, status, asset_path, prompt_hash, generation_version, character_id, created_at, updated_at)
      VALUES('approved', 'owner', 'character-roster', 'character-base', 'custom', 'succeeded', 'owner/approved.png', 'x', 'v1', 'custom', ?, ?)`).run(now, now)
    const character = { id: 'custom', source: 'custom', characterVersion: 'v1', approvedAssetId: 'approved' }
    const frozen = freezeDailyCardCast(db, 'owner', [character], 'seed', { mediaRoot })
    assert.throws(() => freezeDailyCardCast(db, 'owner', [{ ...frozen[0], id: 'different-character' }], 'seed', { mediaRoot }), /身份不匹配/)
    assert.equal(frozen[0].renderRef.assetId, 'approved')
    assert.equal(frozen[0].renderRef.sha256, sha256(bytes))
    const cast = prepareDailyCardCast(frozen, 'owner', 'card', { mediaRoot })
    assert.ok(cast[0].frozenPath.startsWith('owner/'))
    fs.writeFileSync(path.join(mediaRoot, 'owner/approved.png'), Buffer.from('changed'))
    assert.equal(prepareDailyCardCast(frozen, 'owner', 'card', { mediaRoot })[0].character.id, 'custom', 'owner-scoped frozen copy survives original replacement')
    assert.throws(() => prepareDailyCardCast(frozen, 'owner', 'other-card', { mediaRoot }), /发生变化/)
    assert.throws(() => prepareDailyCardCast(frozen, 'stranger', 'card', { mediaRoot }), /不匹配/)
    assert.throws(() => freezeDailyCardCast(db, 'owner', [{ ...character, characterVersion: 'v2' }], 'seed', { mediaRoot }), /冻结版本/)
    assert.throws(() => freezeDailyCardCast(db, 'owner', [{ ...character, approvedAssetId: 'pending' }], 'seed', { mediaRoot }), /冻结版本/)
    const opaque = new PNG({ width: 2, height: 2 }); opaque.data.fill(255)
    assert.throws(() => transparentPng(PNG.sync.write(opaque)), /透明完整/)
    assert.throws(() => transparentPng(Buffer.from('invalid')), /透明 PNG/)
    fs.symlinkSync(path.join(mediaRoot, 'owner'), path.join(mediaRoot, 'link'))
    assert.throws(() => readContainedFile(mediaRoot, 'link/approved.png'), /链接/)
    assert.throws(() => readContainedFile(mediaRoot, '../outside'), /路径/)
    assert.throws(() => writeCardMedia(mediaRoot, 'link/out.png', bytes), /链接/)
    fs.symlinkSync('/missing-target', path.join(mediaRoot, 'owner/dangling.png'))
    assert.throws(() => writeCardMedia(mediaRoot, 'owner/dangling.png', bytes))
  } finally { db.close(); fs.rmSync(mediaRoot, { recursive: true, force: true }) }
})

test('private builtin requires Ken and current default identity cannot be substituted for unknown old version', () => {
  const db = openDatabase(':memory:')
  const now = nowIso()
  try {
    for (const [id, name] of [['ken-user', 'ken'], ['other', 'other']]) db.prepare("INSERT INTO users(id, username, password_hash, display_name, role, status, created_at, updated_at) VALUES(?, ?, 'x', ?, 'student', 'active', ?, ?)").run(id, name, name, now, now)
    const queen = { id: 'queen', source: 'legacy', templateId: 'yiyi-queen', characterVersion: 'v1' }
    assert.equal(freezeDailyCardCast(db, 'ken-user', [queen], 'seed')[0].renderRef.pose, 'base')
    const frozenQueen = freezeDailyCardCast(db, 'ken-user', [queen], 'seed')
    assert.throws(() => freezeDailyCardCast(db, 'other', [{ ...frozenQueen[0], renderRef: { ...frozenQueen[0].renderRef, ownerId: 'other' } }], 'seed'), /访问权限/)
    assert.throws(() => freezeDailyCardCast(db, 'other', [queen], 'seed'), /冻结版本/)
    assert.throws(() => freezeDailyCardCast(db, 'ken-user', [{ ...queen, characterVersion: 'v0' }], 'seed'), /冻结版本/)
  } finally { db.close() }
})
