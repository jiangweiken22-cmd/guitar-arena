#!/usr/bin/env node
/**
 * 部署包彩排(规格 2.2 / P12):在本机 /tmp 模拟云服务器的 /opt/tingxian 布局,
 * 验证 deploy.sh 同步的文件集能真实启动、注册登录可用、备份/恢复脚本在目标布局下工作。
 * 通过后才值得把同一文件集推上真实服务器。
 *
 * 前置:npm run build(需要 dist/)。 用法:node scripts/staging-smoke.mjs
 */
import { spawn, execFileSync } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, readdirSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

const stagingRoot = mkdtempSync(join(tmpdir(), 'tingxian-staging-'))
const STAGING = join(stagingRoot, 'tingxian')
const listener = createServer()
await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve))
const PORT = listener.address().port
await new Promise((resolve) => listener.close(resolve))
// 不继承真实数据库、密钥或供应商环境；彩排仅有临时账号并强制暂停 AI。
const stagingEnv = {
  PATH: process.env.PATH,
  NODE_ENV: 'production',
  API_PORT: String(PORT), API_HOST: '127.0.0.1',
  TINGXIAN_DB: join(STAGING, 'data', 'tingxian.db'),
  TINGXIAN_DATA_DIR: join(STAGING, 'data'),
  MEDIA_DIR: join(STAGING, 'data', 'media'),
  TINGXIAN_AI_PAUSED: '1',
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const failures = []
const passes = []
function check(name, condition, detail = '') {
  if (condition) { passes.push(name); console.log(`  ✓ ${name}`) }
  else { failures.push(`${name}${detail ? ` —— ${detail}` : ''}`); console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`) }
}

if (!existsSync('dist/index.html')) { console.error('缺少 dist/ —— 请先 npm run build'); process.exit(1) }

// ── 1. 直接消费统一发布包，不维护第二份复制/排除清单 ──
console.log('阶段 1:搭建 staging(模拟 /opt/tingxian)')
const archive = process.env.RELEASE_ARCHIVE
  ?? execFileSync(process.execPath, ['scripts/make-release.mjs', '--path-only'], { encoding: 'utf8', env: { PATH: process.env.PATH } }).trim()
execFileSync('tar', ['-xzf', resolve(archive), '-C', stagingRoot])
check('1. staging 布局就绪(dist/server/scripts/deploy/data)', existsSync(join(STAGING, 'server', 'server.mjs')) && existsSync(join(STAGING, 'dist', 'index.html')))
const shippedReferences = readdirSync(join(STAGING, 'public/assets/generated')).sort()
/* 期望集 = make-release.mjs 的 builtinReferences + privateBuiltinReferences。
   两处手工对齐:修改 make-release.mjs 参考图清单时必须同步这里。 */
const expectedReferences = [
  ...['pangda', 'momo', 'lili', 'aju', 'ameng', 'qiqi'].map((id) => `avatar-default-${id}-20260918-transparent.png`),
  // Shared encouragement fallbacks remain part of the deployed artwork.
  ...['pangda', 'momo', 'lili', 'aju', 'ameng', 'qiqi'].map((id) => `avatar-default-${id}-20260917.png`),
  ...['rainbow-kitty', 'phantom-kitty', 'little-cloud', 'messy-cloud'].map((id) => `avatar-${id}-20260907.webp`),
  'avatar-yiyi-queen-20260907.webp',
  'avatar-yiyi-guitar-20260907.webp',
  'avatar-legacy-yiyi-queen-fullframe-20261005.png',
  'chapter-banner-castle-20260918.jpg',
  'adventure-map-desktop-20260918.jpg',
  'adventure-map-mobile-20260918.jpg',
  ...['sun', 'rainbow-kitty', 'moon', 'rainbow-cloud', 'magic-note', 'snowflake', 'star-candy', 'crown', 'magic-wand', 'crystal-gem', 'mini-ship']
    .map((id) => `skin-private-yiyi-queen-${id}-v1.gif`),
  /* v3 is the reviewed five-frame transparent suite used by the client and
     private-assets route. Keep this inventory aligned with make-release.mjs;
     v2 is a local generation intermediate and must not be treated as a
     shippable private asset. */
  ...['sun', 'rainbow-kitty', 'moon', 'rainbow-cloud', 'magic-note', 'snowflake', 'star-candy', 'crown', 'magic-wand', 'crystal-gem', 'mini-ship']
    .map((id) => `skin-private-yiyi-queen-${id}-v3.gif`),
].sort()
check('1b. 已审查默认角色海报参考图已随包落盘', JSON.stringify(shippedReferences) === JSON.stringify(expectedReferences), shippedReferences.join(', '))
// The public working tree also contains private or third-party material. Only
// compare files that the release archive actually selected, and verify their
// bytes against the reviewed source inventory.
const shippedGenerated = readdirSync(join(STAGING, 'dist/assets/generated')).filter((name) => /\.(?:png|jpe?g|webp|svg)$/i.test(name))
const missingGenerated = shippedGenerated.filter((name) => {
  const source = join('public/assets/generated', name)
  const bundled = join(STAGING, 'dist/assets/generated', name)
  return !existsSync(source) || !readFileSync(source).equals(readFileSync(bundled))
})
check('1c. 已审查公开图片随构建包保留原始字节', shippedGenerated.length > 0 && missingGenerated.length === 0, missingGenerated.join(', '))
const retiredComicGenerated = /^(?:comic-(?:sample|character)-|avatar-legacy-(?:rainbow-kitty|phantom-kitty|little-cloud|messy-cloud)-fullframe-20261002\.png$)/
check('1d. 退役示范漫画、样例与专用锚点均不再发布',
  !existsSync(join(STAGING, 'dist/assets/demo/comic-design-image-2.5'))
  && ![...shippedReferences, ...shippedGenerated].some((name) => retiredComicGenerated.test(name)))
// The release archive omits retired media; previously deployed public source
// copies are deliberately not deleted by this release and require migration.
const bundledAssetsDir = join(STAGING, 'dist/assets')
const fontPaths = new Set(readdirSync(bundledAssetsDir).filter((name) => name.endsWith('.css')).flatMap((name) =>
  [...readFileSync(join(bundledAssetsDir, name), 'utf8').matchAll(/url\(\s*['"]?([^'"\s)]+)['"]?\s*\)/g)]
    .map((match) => new URL(match[1], `https://release.invalid/assets/${name}`).pathname.slice(1))
    .filter((asset) => /(?:^|\/)nunito-.*\.woff2?$/.test(asset))))
const expectedFontVariants = ['latin-ext', 'latin'].flatMap((subset) =>
  [700, 800, 900].flatMap((weight) => ['woff', 'woff2'].map((format) => ({ subset, weight, format }))))
check('1f. Nunito 三字重全部 CSS 字体引用随包落盘且字节正确', fontPaths.size === expectedFontVariants.length
  && expectedFontVariants.every(({ subset, weight, format }) => [...fontPaths].some((asset) =>
    new RegExp(`^assets/nunito-${subset}-${weight}-normal-[A-Za-z0-9_-]{8}\\.${format}$`).test(asset)))
  && [...fontPaths].every((asset) => {
    const bundled = join(STAGING, 'dist', asset)
    const original = join('dist', asset)
    if (!existsSync(bundled) || !existsSync(original)) return false
    const bytes = readFileSync(bundled)
    return bytes.length >= 44 && bytes.toString('ascii', 0, 4) === (asset.endsWith('.woff2') ? 'wOF2' : 'wOFF')
      && bytes.equals(readFileSync(original))
  }), [...fontPaths].join(', '))
check('1g. Nunito 原始 OFL 许可证随包保留', existsSync(join(STAGING, 'docs/Nunito-OFL.txt'))
  && readFileSync(join(STAGING, 'docs/Nunito-OFL.txt')).equals(readFileSync('node_modules/@fontsource/nunito/LICENSE')))
const decodeProbe = execFileSync(process.execPath, ['--input-type=module', '-e', `
  import assert from 'node:assert/strict';
  import jpeg from 'jpeg-js';
  import { PNG } from 'pngjs';
  const image = { width: 8, height: 8, data: Buffer.alloc(256, 255) };
  assert.equal(jpeg.decode(jpeg.encode(image).data, { tolerantDecoding: false }).data.length, 256);
  assert.equal(PNG.sync.read(PNG.sync.write(image), { checkCRC: true }).data.length, 256);
  console.log('decoded');
`], { cwd: STAGING, env: stagingEnv, encoding: 'utf8' }).trim()
check('1e. 脱离仓库依赖后 PNG/JPEG 运行时实际解码', decodeProbe === 'decoded')
const compositeProbe = execFileSync(process.execPath, ['--input-type=module', '-e', `
  import assert from 'node:assert/strict';
  import fs from 'node:fs';
  import { createHash } from 'node:crypto';
  import { PNG } from 'pngjs';
  import { transparentPng, compositeDailyCard } from './server/daily-card-composite.mjs';
  const root = './server/assets/daily-card-characters/';
  const manifest = JSON.parse(fs.readFileSync(root + 'manifest.json'));
  assert.equal(manifest.entries.length, 12);
  assert.deepEqual(fs.readdirSync(root).sort(), ['manifest.json', ...manifest.entries.map((entry) => entry.file)].sort());
  const cast = [];
  for (const entry of manifest.entries) {
    const bytes = fs.readFileSync(root + entry.file);
    assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256);
    const decoded = transparentPng(bytes);
    assert.equal(createHash('sha256').update(decoded.image.data).digest('hex'), entry.rgbaSha256);
    assert.deepEqual(decoded.bounds, entry.bounds);
    assert.equal(fs.existsSync('./dist/assets/generated/' + entry.file), false);
    assert.equal(fs.existsSync('./public/assets/generated/' + entry.file), false);
    if (entry.pose === 'base') cast.push({ ...decoded, frozenPath: entry.file,
      character: { id: entry.templateId, characterVersion: entry.characterVersion, renderRef: entry } });
  }
  const output = compositeDailyCard({ width: 9, height: 16, data: Buffer.alloc(576, 255) }, cast, 'staging', { backgroundQuality: { hasContinuousGround: true, foregroundPerspectiveFit: true, groundBand: 'lower-third', sceneQcVersion: 'explicit-staging-fixture' } });
  const image = PNG.sync.read(output.bytes);
  assert.deepEqual([image.width, image.height], [1152, 2048]);
  assert.equal(output.manifest.cast.length, 12);
  console.log('composited');
`], { cwd: STAGING, env: stagingEnv, encoding: 'utf8' }).trim()
check('1h. 独立发布包12张角色哈希/透明像素正确且可合成9:16全员图', compositeProbe === 'composited')
console.log(`使用发布包:${archive}`)

// ── 2. 启动 API + 注册登录 ──
console.log('阶段 2:启动 API 与认证链路')
const api = spawn(process.execPath, ['server/server.mjs'], {
  cwd: STAGING,
  env: stagingEnv,
  stdio: 'ignore',
})
process.on('exit', () => { try { api.kill('SIGKILL') } catch {} })
const base = `http://127.0.0.1:${PORT}`
let health = null
for (let i = 0; i < 30; i++) {
  try { const res = await fetch(`${base}/api/health`); if (res.ok) { health = await res.json(); break } } catch { await sleep(300) }
}
check('2. /api/health 探活', health?.ok === true && health?.service === 'tingxian-api')

const register = await fetch(`${base}/api/v1/auth/register`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'staging', password: 'secret66', displayName: '彩排账号' }),
})
check('3. 注册账号', register.status === 201, `HTTP ${register.status}`)
const cookie = (register.headers.get('set-cookie') ?? '').split(';')[0]
const me = await fetch(`${base}/api/v1/me`, { headers: { cookie } })
check('4. 登录态 /me', me.status === 200 && (await me.json()).user.username === 'staging')

// The actual packaged API must fail closed without changing the normal practice economy.
const rolloutEnd = Date.now() - 60_000
const rolloutEndedAt = new Date(rolloutEnd).toISOString()
const rolloutDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Asia/Shanghai' }).format(new Date(rolloutEnd))
const rolloutPractice = await fetch(`${base}/api/v1/practice-sessions`, {
  method: 'POST', headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'staging-rollout-practice' },
  body: JSON.stringify({ completionId: 'staging-original-completion', completionTimeSource: 'original',
    startedAt: new Date(rolloutEnd - 120_000).toISOString(), endedAt: rolloutEndedAt, seconds: 120, timezone: 'Asia/Shanghai', source: 'timer' }),
})
const rolloutCheckin = await fetch(`${base}/api/v1/checkins`, {
  method: 'POST', headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'staging-rollout-checkin' },
  body: JSON.stringify({ date: rolloutDate, completionId: 'staging-original-completion', minutes: 2 }),
})
const rolloutBody = await rolloutCheckin.json()
const rolloutCard = rolloutBody.dailyKnowledgeCard
check('4d. 同包默认关闭日卡生成但保留练习、打卡奖励和冻结资格', rolloutPractice.status === 201 && rolloutCheckin.status === 201
  && rolloutBody.points === 20 && rolloutBody.dailyKnowledgeCardQualification?.status === 'qualified'
  && rolloutCard?.status === 'queued' && rolloutCard.generationAvailability?.enabled === false)
if (rolloutCard?.id) {
  const closedGeneration = await fetch(`${base}/api/v1/daily-cards/cards/${rolloutCard.id}/generate`, {
    method: 'POST', headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'staging-rollout-generate' }, body: '{}',
  })
  const closedResult = await closedGeneration.json()
  const retained = await (await fetch(`${base}/api/v1/daily-cards/cards/${rolloutCard.id}`, { headers: { cookie } })).json()
  check('4e. 同包关闭生成返回503，任务不失败、不增加重试', closedGeneration.status === 503
    && closedResult.errorCode === 'DAILY_CARD_GENERATION_NOT_OPEN' && retained.card?.status === 'queued' && retained.card.retryCount === 0)
} else check('4e. 同包关闭生成返回503，任务不失败、不增加重试', false, 'missing frozen card')


// 使用真实上传/读回路径，不调用任何图片供应商。验证部署目录而非仅检查 DB 记录。
const imageBytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9f8AAAAASUVORK5CYII=', 'base64')
const upload = await fetch(`${base}/api/v1/media`, {
  method: 'POST', headers: { cookie, 'content-type': 'application/json', 'idempotency-key': 'staging-media-image' },
  body: JSON.stringify({ fileName: 'smoke.png', mimeType: 'image/png', base64: imageBytes.toString('base64') }),
})
const mediaPath = (await upload.json()).media?.path
check('4b. 图片上传成功并真实落盘', upload.status === 201 && mediaPath?.startsWith('/media/')
  && existsSync(join(stagingEnv.MEDIA_DIR, mediaPath.slice('/media/'.length))))
async function checkMedia(name, sessionCookie) {
  if (!mediaPath) return check(name, false, '上传未返回媒体路径')
  const image = await fetch(`${base}${mediaPath}`, { headers: { cookie: sessionCookie } })
  check(name, image.status === 200 && image.headers.get('content-type') === 'image/png'
    && imageBytes.equals(Buffer.from(await image.arrayBuffer())))
}
await checkMedia('4c. 图片 HTTP 读回的 MIME 与原始字节正确', cookie)

// ── 3. 备份脚本在目标布局下工作 ──
console.log('阶段 3:每日备份脚本')
api.kill('SIGKILL')   // 备份本身在线安全,但恢复要求停服;统一先停
await sleep(500)
try {
  execFileSync('bash', ['deploy/backup-daily.sh'], {
    cwd: STAGING,
    env: { ...stagingEnv, APP_DIR: STAGING, BACKUP_DIR: join(STAGING, 'backups') },
    stdio: 'pipe',
  })
  check('5. backup-daily.sh 执行成功', true)
} catch (error) {
  check('5. backup-daily.sh 执行成功', false, String(error.stderr ?? error.message).slice(0, 200))
}
const backups = existsSync(join(STAGING, 'backups')) ? readdirSync(join(STAGING, 'backups')).filter((f) => /^tingxian-.*\.db$/.test(f)) : []
check('6. 生成数据库备份文件', backups.length > 0, backups.join(','))
const mediaBackups = existsSync(join(STAGING, 'backups')) ? readdirSync(join(STAGING, 'backups')).filter((name) => /^media-.*\.tar\.gz$/.test(name)) : []
let backedUpImage = false
if (mediaBackups.length && mediaPath) {
  try {
    const bytes = execFileSync('tar', ['-xOzf', join(STAGING, 'backups', mediaBackups[0]), mediaPath.slice(1)])
    backedUpImage = imageBytes.equals(bytes)
  } catch { /* 由检查报告缺失，不能把 DB 备份成功当作图片已备份 */ }
}
check('6b. 用户图片随媒体备份保留原始字节', backedUpImage)

// ── 4. 恢复 + 重启后数据还在 ──
console.log('阶段 4:恢复与重启')
if (backups.length) {
  try {
    execFileSync('node', ['scripts/restore-db.mjs', join(STAGING, 'backups', backups[0])], {
      cwd: STAGING,
      env: stagingEnv,
      stdio: 'pipe',
    })
    check('7. restore-db.mjs 恢复成功', true)
  } catch (error) {
    check('7. restore-db.mjs 恢复成功', false, String(error.stderr ?? error.message).slice(0, 200))
  }
}
const api2 = spawn(process.execPath, ['server/server.mjs'], {
  cwd: STAGING,
  env: stagingEnv,
  stdio: 'ignore',
})
process.on('exit', () => { try { api2.kill('SIGKILL') } catch {} })
let health2 = null
for (let i = 0; i < 30; i++) {
  try { const res = await fetch(`${base}/api/health`); if (res.ok) { health2 = await res.json(); break } } catch { await sleep(300) }
}
check('8. 恢复后服务可重启', health2?.ok === true)
const relogin = await fetch(`${base}/api/v1/auth/login`, {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ username: 'staging', password: 'secret66' }),
})
check('9. 恢复后账号数据仍在(可登录)', relogin.status === 200, `HTTP ${relogin.status}`)
await checkMedia('9b. 服务重启和数据库恢复后图片仍可取回', (relogin.headers.get('set-cookie') ?? '').split(';')[0])
api2.kill('SIGKILL')

console.log(`\n═══ 部署彩排:${passes.length} 通过,${failures.length} 失败 ═══`)
if (failures.length) { console.error(failures.map((f) => `  ✗ ${f}`).join('\n')); process.exit(1) }
console.log(`staging 目录:${STAGING}(可手动查看)`)
process.exit(0)
