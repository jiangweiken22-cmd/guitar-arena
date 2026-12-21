import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const script = fileURLToPath(new URL('./make-release.mjs', import.meta.url))
const repo = dirname(dirname(script))
// The release package contains only the reviewed public references. Ken's
// private legacy `yiyi` asset remains outside this public redistribution set.
const referenceNames = [
  ...['pangda', 'momo', 'lili', 'aju', 'ameng', 'qiqi'].map((id) => `avatar-default-${id}-20260918-transparent.png`),
  ...['pangda', 'momo', 'lili', 'aju', 'ameng', 'qiqi'].map((id) => `avatar-default-${id}-20260917.png`),
  ...['rainbow-kitty', 'phantom-kitty', 'little-cloud', 'messy-cloud'].map((id) => `avatar-${id}-20260907.webp`),
]
const homeDerivativeNames = [
  'prototype-icon-entry-rewards-20261001-transparent-192.webp',
  'prototype-icon-entry-skilltree-20261001-transparent-192.webp',
  'prototype-icon-entry-video-20261001-transparent-192.webp',
  'prototype-icon-entry-story-20261001-transparent-192.webp',
  'prototype-icon-entry-poster-20261003-transparent-192.webp',
  'prototype-icon-score-music-20261002-transparent-192.webp',
  'prototype-chapter-banner-castle-20261001-1440.webp',
]
const skillDerivativeNames = [
  ...['single-note', 'open-string', 'string-change', 'chord', 'chord-change', 'down-strum', 'up-strum', 'melody-flow', 'rhythm-flow', 'medallion']
    .map((id) => `prototype-skill-card-${id}-20261001-transparent-192.webp`),
  'prototype-skill-node-harmonic-20261001-transparent-192.webp',
  'prototype-skill-branch-basic-single-20261001-transparent-192.webp',
  ...[384, 768].map((size) => `prototype-skill-ill-single-note-20261001-transparent-${size}.webp`),
  ...['tree', 'teacher'].map((kind) => `skills-${kind}-card-20260930-448.webp`),
]
const practiceDerivativeNames = [
  ...['forest-discovery', 'map-clue', 'dig-treasure', 'friendly-monster', 'cute-sprite', 'star-note', 'rainbow-bridge', 'campfire-rest', 'music-gate', 'meet-companion', 'star-rain', 'finish-chest']
    .map((name) => `practice-adventure-scene-${name}-20261003-768.webp`),
  'metronome-practice-empty-20260922-v1-768.webp',
]
const distAssetNames = [
  ...homeDerivativeNames,
  ...skillDerivativeNames,
  ...practiceDerivativeNames,
  ...['cloud-kingdom', 'crystal-castle', 'ice-kingdom', 'starlight-forest', 'starship', 'storm-castle']
    .map((id) => `account-cover-${id}-20260928-v1.jpg`),
  ...['starlight', 'rainbow', 'cloud', 'crystal', 'ice', 'sky-explorer', 'storm', 'dawn']
    .map((id) => `prototype-stage-frame-${id}-20261006-v6.png`),
  ...['gold', 'silver', 'diamond'].map((id) => `prototype-stage-badge-${id}-note-20261007-v2.png`),
  ...['rainbow', 'moon', 'forest', 'rhythm', 'startrail'].map((id) => `prototype-stage-badge-${id}-note-20261007-v1.png`),
  ...['snacks', 'special-score', 'blind-box', 'milk-tea'].map((id) => `prototype-gift-voucher-${id}-20261006.png`),
  ...['song', 'treat', 'music', 'custom'].map((id) => `prototype-gift-voucher-family-${id}-20261006.png`),
  'login-scene-desktop-20261108.webp',
  'scene-musicroom-desktop-20261108.webp',
  'scene-musicroom-mobile-20261108.webp',
  'login-scene-desktop-20260928-v1.png',
  'login-scene-mobile-20260928-v1.png',
  'login-scene-pangda-mobile-20261003.webp',
  'login-scene-prince-desktop-20261003.webp',
  'login-scene-prince-mobile-20261003.webp',
]
const demoComicDirectory = 'assets/demo/comic-design-image-2.5'
const retiredComicDemoFiles = [
  'demo-anchored-20261004.json', 'demo-pangda-anchored-20261007.json',
  ...['01', '02', '03', '04'].flatMap((index) => [
    `demo-pangda-panel-${index}-anchored-20261007.png`,
    `demo-pangda-landscape-${index}-20261011.png`,
    `demo-queen-panel-v2-${index}.png`,
    `demo-queen-landscape-${index}-20261011.png`,
  ]),
  'demo-queen-panel-02-anchored-20261005.png', 'demo-queen-panel-04-anchored-20261005.png',
  'demo-queen-panel-01-anchored-20261006.png', 'demo-queen-panel-03-anchored-20261006.png',
  'unlisted/nested-panel.png',
]
const retiredComicGeneratedNames = [
  'comic-sample-panel1-20260917.png', 'comic-sample-panel2-20260917.png',
  'comic-character-pangda-design25-20261008.png', 'comic-character-yiyi-queen-design25-20261008.png',
  ...['rainbow-kitty', 'phantom-kitty', 'little-cloud', 'messy-cloud'].map((id) => `avatar-legacy-${id}-fullframe-20261002.png`),
]
// Keep an explicit inventory independent of the packager's regex, so a typo
// or broadened guitar-theme*/guitar-stage* gates cannot make the regression agree.
const themeThumbnailNames = [
  'guitar-theme-light-guardian-desktop.webp',
  'guitar-theme-light-guardian-mobile.webp',
  'guitar-theme-rainbow-pony-fantasy-desktop.webp',
  'guitar-theme-rainbow-pony-fantasy-mobile.webp',
  'guitar-theme-blocks-space-adventure-desktop.webp',
  'guitar-theme-blocks-space-adventure-mobile.webp',
]
const stageAssetNames = [
  'guitar-stage-light-guardian-desktop-20260929.webp',
  'guitar-stage-light-guardian-mobile-20260929.webp',
  'guitar-stage-rainbow-pony-fantasy-desktop-20260929.webp',
  'guitar-stage-rainbow-pony-fantasy-mobile-20260929.webp',
  'guitar-stage-blocks-space-adventure-desktop-20260929.webp',
  'guitar-stage-blocks-space-adventure-mobile-20260929.webp',
]
const themeAssetNames = [...themeThumbnailNames, ...stageAssetNames]
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')
function webpDimensions(bytes, name) {
  assert.ok(bytes.length >= 30, `${name}: WebP 文件头不能截断`)
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF', `${name}: RIFF 签名`)
  assert.equal(bytes.toString('ascii', 8, 12), 'WEBP', `${name}: WebP 签名`)
  assert.equal(bytes.readUInt32LE(4) + 8, bytes.length, `${name}: RIFF 大小必须覆盖完整文件`)
  for (let offset = 12; offset + 8 <= bytes.length;) {
    const tag = bytes.toString('ascii', offset, offset + 4)
    const size = bytes.readUInt32LE(offset + 4)
    const start = offset + 8
    assert.ok(start + size + (size & 1) <= bytes.length, `${name}: ${tag} 块不能截断`)
    if (tag === 'VP8 ') {
      assert.ok(size >= 10, `${name}: VP8 帧头不能截断`)
      assert.equal(bytes.subarray(start + 3, start + 6).toString('hex'), '9d012a', `${name}: VP8 关键帧签名`)
      return [bytes.readUInt16LE(start + 6) & 0x3fff, bytes.readUInt16LE(start + 8) & 0x3fff]
    }
    if (tag === 'VP8L') {
      assert.ok(size >= 5, `${name}: VP8L 帧头不能截断`)
      assert.equal(bytes[start], 0x2f, `${name}: VP8L 签名`)
      const dimensions = bytes.readUInt32LE(start + 1)
      return [(dimensions & 0x3fff) + 1, ((dimensions >>> 14) & 0x3fff) + 1]
    }
    if (tag === 'VP8X') {
      assert.ok(size >= 10, `${name}: VP8X 帧头不能截断`)
      return [bytes.readUIntLE(start + 4, 3) + 1, bytes.readUIntLE(start + 7, 3) + 1]
    }
    offset = start + size + (size & 1)
  }
  assert.fail(`${name}: 缺少 WebP 图像尺寸头`)
}
// Ken's legacy character reference is shipped beside the server for the
// session-gated private-assets route. It must never be copied into Vite's
// public dist tree, where any visitor could fetch it without a session.
const privateReferenceNames = [
  'avatar-yiyi-queen-20260907.webp',
  'avatar-yiyi-guitar-20260907.webp',
  'avatar-legacy-yiyi-queen-fullframe-20261005.png',
  'chapter-banner-castle-20260918.jpg',
  'adventure-map-desktop-20260918.jpg',
  'adventure-map-mobile-20260918.jpg',
  ...['sun', 'rainbow-kitty', 'moon', 'rainbow-cloud', 'magic-note', 'snowflake', 'star-candy', 'crown', 'magic-wand', 'crystal-gem', 'mini-ship']
    .map((id) => `skin-private-yiyi-queen-${id}-v1.gif`),
  ...['sun', 'rainbow-kitty', 'moon', 'rainbow-cloud', 'magic-note', 'snowflake', 'star-candy', 'crown', 'magic-wand', 'crystal-gem', 'mini-ship']
    .map((id) => `skin-private-yiyi-queen-${id}-v3.gif`),
]

test('发布包包含默认角色参考图，且不携带本机密钥、数据库、测试及符号链接', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'tingxian-release-test-'))
  const put = (name, contents = 'release fixture') => {
    const file = join(fixture, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, contents)
  }
  try {
    for (const file of ['dist/index.html', 'dist/assets/app.js', 'server/server.mjs', 'server/poster.mjs', 'scripts/backup-db.mjs', 'scripts/restore-db.mjs', 'deploy/README.md', 'deploy/tingxian-api.service', 'deploy/deploy.sh', 'deploy/backup-daily.sh', 'deploy/prepare-dist-compat.mjs', 'deploy/nginx-tingxian.conf', 'deploy/nginx-tingxian-http.conf', 'deploy/nginx-tingxian-headers.conf']) put(file)
    put('deploy/prepare-dist-compat.mjs', readFileSync(join(repo, 'deploy/prepare-dist-compat.mjs')))
    for (const file of ['daily-card-composite.mjs', 'rgba-composite.mjs']) put(`server/${file}`, readFileSync(join(repo, 'server', file)))
    const characterRoot = 'server/assets/daily-card-characters'
    cpSync(join(repo, characterRoot), join(fixture, characterRoot), { recursive: true })
    put(`${characterRoot}/unreviewed.png`, 'not approved')
    put(`${characterRoot}/.env`, 'not for release')
    for (const file of ['assemble-skin-gif.py', 'make-skin-gif-frames.py', 'cutout_uniform_bg.py']) cpSync(join(repo, 'scripts', file), join(fixture, 'scripts', file))
    for (const name of ['jpeg-js', 'pngjs']) cpSync(join(repo, 'node_modules', name), join(fixture, 'node_modules', name), { recursive: true })
    put('node_modules/@fontsource/nunito/LICENSE', readFileSync(join(repo, 'node_modules/@fontsource/nunito/LICENSE')))
    cpSync(join(repo, 'package.json'), join(fixture, 'package.json'))
    cpSync(join(repo, 'package-lock.json'), join(fixture, 'package-lock.json'))
    put('docs/third-party-notices.md', readFileSync(join(repo, 'docs/third-party-notices.md')))
    const excluded = ['.env', 'server/.env.local', 'server/debug.db', 'server/cache.sqlite-wal', 'server/debug.log', 'server/example.test.mjs', 'server/test-raster-fixture.mjs', 'server/local-bridge.mjs', 'server/nested/private.mjs', 'dist/.env.production', 'dist/debug.db', 'dist/assets/private.pem', 'dist/assets/app.js.map', 'dist/assets/screenshots/check.png', 'deploy/.env.production', 'deploy/private.key', 'deploy/debug.log', 'data/accounts.db', 'node_modules/react/index.js', 'node_modules/jpeg-js/.env']
    excluded.push(...['comics.mjs', 'comic-topics.mjs', 'routes-comics.mjs', 'routes-legacy-comic-retirement.mjs'].map((name) => `server/${name}`))
    for (const file of excluded) put(file)
    for (const file of referenceNames) {
      put(`public/assets/generated/${file}`, `image bytes:${file}`)
      put(`dist/assets/generated/${file}`, `image bytes:${file}`)
    }
    for (const file of distAssetNames) {
      put(`public/assets/generated/${file}`, `image bytes:${file}`)
      put(`dist/assets/generated/${file}`, `image bytes:${file}`)
    }
    for (const file of retiredComicDemoFiles) put(`dist/${demoComicDirectory}/${file}`, `retired comic:${file}`)
    for (const file of retiredComicGeneratedNames) {
      put(`public/assets/generated/${file}`, `retired comic:${file}`)
      put(`dist/assets/generated/${file}`, `retired comic:${file}`)
    }
    for (const file of privateReferenceNames) {
      put(`public/assets/generated/${file}`, `private image bytes:${file}`)
    }
    const unreviewedHomeVariants = [
      'prototype-icon-entry-rewards-20261001-transparent-384.webp',
      'prototype-icon-entry-unreviewed-20261001-transparent-192.webp',
      'prototype-icon-entry-tasks-20261001-transparent-192.webp',
      'prototype-chapter-banner-castle-20261001-1920.webp',
      'prototype-skill-card-unreviewed-20261001-transparent-192.webp',
      'prototype-skill-card-single-note-20261001-transparent-384.webp',
      'prototype-skill-ill-single-note-20261001-transparent-1024.webp',
      'prototype-skill-ill-single-note-20261001-384.webp',
      'prototype-skill-node-unreviewed-20261001-transparent-192.webp',
      'prototype-skill-branch-unreviewed-20261001-transparent-192.webp',
      'prototype-skill-ill-unreviewed-20261001-transparent-384.webp',
      'skills-tree-card-20260930-896.webp',
      'practice-adventure-scene-forest-discovery-20261003-1024.webp',
      'practice-adventure-scene-unreviewed-20261003-768.webp',
      'metronome-practice-empty-20260922-v1-1024.webp',
    ]
    for (const file of unreviewedHomeVariants) {
      put(`public/assets/generated/${file}`)
      put(`dist/assets/generated/${file}`)
    }
    put('public/assets/generated/scene-release-check.png')
    put('dist/assets/generated/scene-release-check.png')
    symlinkSync(join(fixture, '.env'), join(fixture, 'dist/assets/secret-link.js'))
    const outputPath = execFileSync(process.execPath, [script, '--path-only'], { cwd: fixture, encoding: 'utf8' }).trim()
    const archive = readdirSync(join(fixture, 'release')).find((file) => file.endsWith('.tar.gz'))
    assert.ok(archive)
    assert.equal(outputPath, `release/${archive}`, '消费者必须使用本次构建的确切包路径，不能猜最新文件')
    const entries = execFileSync('tar', ['-tzf', join(fixture, 'release', archive)], { encoding: 'utf8' }).split('\n')
    assert.ok(entries.includes('tingxian/node_modules/jpeg-js/index.js'), '发布包缺少 JPEG 解码运行时')
    for (const file of ['assemble-skin-gif.py', 'make-skin-gif-frames.py', 'cutout_uniform_bg.py']) {
      assert.ok(entries.includes(`tingxian/scripts/${file}`), `发布包缺少皮肤动图脚本:${file}`)
    }
    for (const file of excluded) assert.ok(!entries.includes(`tingxian/${file}`), `意外打包 ${file}`)
    assert.ok(!entries.includes('tingxian/dist/assets/secret-link.js'), '不得携带指向本机内容的符号链接')
    for (const file of referenceNames) assert.ok(entries.includes(`tingxian/public/assets/generated/${file}`), `缺少海报参考 ${file}`)
    for (const file of referenceNames) {
      const bytes = execFileSync('tar', ['-xOzf', join(fixture, 'release', archive), `tingxian/dist/assets/generated/${file}`])
      assert.deepEqual(bytes, readFileSync(join(fixture, 'public/assets/generated', file)), `构建素材必须逐字节保留:${file}`)
    }
    for (const file of distAssetNames) {
      const bytes = execFileSync('tar', ['-xOzf', join(fixture, 'release', archive), `tingxian/dist/assets/generated/${file}`])
      assert.deepEqual(bytes, readFileSync(join(fixture, 'public/assets/generated', file)), `登录/账号封面必须逐字节保留:${file}`)
    }
    assert.ok(!entries.some((entry) => entry.startsWith(`tingxian/dist/${demoComicDirectory}/`)), '退役示范漫画不得进入发布包')
    for (const file of retiredComicGeneratedNames) {
      for (const root of ['dist', 'public']) assert.ok(!entries.includes(`tingxian/${root}/assets/generated/${file}`), `退役漫画专用素材不得打包:${root}/${file}`)
      assert.ok(existsSync(join(fixture, 'public/assets/generated', file)), '发布筛选不得删除原始素材')
    }
    for (const file of privateReferenceNames) {
      const packagePath = `tingxian/public/assets/generated/${file}`
      const publicBytes = execFileSync('tar', ['-xOzf', join(fixture, 'release', archive), packagePath])
      assert.deepEqual(publicBytes, readFileSync(join(fixture, 'public/assets/generated', file)), `私有角色素材必须逐字节保留:${file}`)
      assert.ok(!entries.includes(`tingxian/dist/assets/generated/${file}`), `私有角色素材不得进入公开 dist:${file}`)
    }
    assert.ok(!entries.includes('tingxian/dist/assets/generated/scene-release-check.png'), '未审核素材不得进入发布包')
    for (const file of unreviewedHomeVariants) assert.ok(!entries.includes(`tingxian/dist/assets/generated/${file}`), `未审核首页变体不得打包:${file}`)
    assert.ok(entries.includes('tingxian/server/server.mjs'))
    assert.ok(entries.includes('tingxian/dist/index.html'))
    assert.ok(entries.includes('tingxian/deploy/tingxian-api.service'))
    assert.ok(entries.includes('tingxian/deploy/prepare-dist-compat.mjs'))
    assert.deepEqual(execFileSync('tar', ['-xOzf', join(fixture, 'release', archive), 'tingxian/deploy/prepare-dist-compat.mjs']), readFileSync(join(repo, 'deploy/prepare-dist-compat.mjs')), '兼容助手必须与已审阅文件字节一致')
    assert.ok(entries.includes('tingxian/data/'))
    for (const name of ['jpeg-js', 'pngjs']) assert.ok(entries.includes(`tingxian/node_modules/${name}/LICENSE`), `缺少运行时依赖许可证:${name}`)
    assert.ok(entries.includes('tingxian/docs/third-party-notices.md'))
    const fontLicense = execFileSync('tar', ['-xOzf', join(fixture, 'release', archive), 'tingxian/docs/Nunito-OFL.txt'])
    assert.deepEqual(fontLicense, readFileSync(join(repo, 'node_modules/@fontsource/nunito/LICENSE')), 'Nunito 发布必须保留原始版权与 OFL 文本')
    const extracted = join(fixture, 'isolated-install')
    mkdirSync(extracted)
    execFileSync('tar', ['-xzf', join(fixture, 'release', archive), '-C', extracted])
    const castManifest = JSON.parse(readFileSync(join(extracted, 'tingxian', characterRoot, 'manifest.json')))
    assert.equal(castManifest.entries.length, 11)
    for (const entry of castManifest.entries) {
      const asset = `tingxian/${characterRoot}/${entry.file}`
      assert.ok(entries.includes(asset), `缺少合成素材:${entry.file}`)
      assert.equal(sha256(readFileSync(join(extracted, asset))), entry.sha256)
      for (const root of ['dist', 'public']) assert.ok(!entries.includes(`tingxian/${root}/assets/generated/${entry.file}`), 'server-only 素材不能公开')
    }
    for (const name of ['unreviewed.png', '.env', 'README.md']) assert.ok(!entries.includes(`tingxian/${characterRoot}/${name}`), '只能打包清单内素材')
    const runtime = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import assert from 'node:assert/strict';
      import fs from 'node:fs';
      import { createHash } from 'node:crypto';
      import jpeg from 'jpeg-js';
      import { PNG } from 'pngjs';
      import { transparentPng, compositeDailyCard } from './server/daily-card-composite.mjs';
      const image = { width: 8, height: 8, data: Buffer.alloc(256, 255) };
      assert.equal(jpeg.decode(jpeg.encode(image).data, { tolerantDecoding: false }).data.length, 256);
      assert.equal(PNG.sync.read(PNG.sync.write(image), { checkCRC: true }).data.length, 256);
      const root = './server/assets/daily-card-characters/';
      const manifest = JSON.parse(fs.readFileSync(root + 'manifest.json'));
      const cast = manifest.entries.map((entry) => {
        const bytes = fs.readFileSync(root + entry.file);
        assert.equal(createHash('sha256').update(bytes).digest('hex'), entry.sha256);
        const decoded = transparentPng(bytes);
        assert.equal(createHash('sha256').update(decoded.image.data).digest('hex'), entry.rgbaSha256);
        return { ...decoded, frozenPath: entry.file, character: { id: entry.templateId,
          characterVersion: entry.characterVersion, renderRef: entry } };
      });
      const result = compositeDailyCard(image, cast.filter((member) => member.character.renderRef.pose === 'base'), 'release-probe', { backgroundQuality: { hasContinuousGround: true, foregroundPerspectiveFit: true, groundBand: 'lower-third', sceneQcVersion: 'explicit-release-fixture' } });
      assert.deepEqual([PNG.sync.read(result.bytes).width, PNG.sync.read(result.bytes).height], [1152, 2048]);
      assert.equal(result.manifest.cast.length, 11);
    `], { cwd: join(extracted, 'tingxian'), env: { PATH: process.env.PATH }, encoding: 'utf8' })
    assert.equal(runtime.status, 0, `脱离仓库 node_modules 的发布包必须能解码图片:${runtime.stderr}`)
    const firstCast = castManifest.entries[0]
    const sourceFile = join(fixture, characterRoot, firstCast.file)
    const sourceBytes = readFileSync(sourceFile)
    writeFileSync(sourceFile, 'corrupt')
    const corrupted = spawnSync(process.execPath, [script, '--path-only'], { cwd: fixture, encoding: 'utf8' })
    assert.notEqual(corrupted.status, 0, '哈希不符必须阻止发布')
    assert.match(corrupted.stderr, /哈希不符/)
    writeFileSync(sourceFile, sourceBytes)
    const quickstart = execFileSync('tar', ['-xOzf', join(fixture, 'release', archive), 'tingxian/QUICKSTART.txt'], { encoding: 'utf8' })
    assert.match(quickstart, /NODE_ENV=production API_PORT=8789/, '直接启动路径也必须使用生产模式')
    assert.match(quickstart, /首次账号初始化/, '空库启动前须说明管理员初始化')
    assert.ok(!readdirSync(join(fixture, 'release')).some((file) => file.startsWith('.staging-')), '临时打包目录应清理')
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})

test('普通构建与妙搭部署清除退役漫画产物，保留共享锚点和 public 源文件', () => {
  const sharedNames = [
    'avatar-default-pangda-20260917.png', 'avatar-default-pangda-20260918-transparent.png',
    'avatar-rainbow-kitty-20260907.webp', 'avatar-default-pangda-20260918-transparent-1024.webp',
  ]
  for (const scriptName of ['sanitize-dist.mjs', 'prepare-deploy.mjs']) {
    const fixture = mkdtempSync(join(tmpdir(), 'tingxian-retired-comic-dist-'))
    const put = (name, contents = 'fixture') => {
      mkdirSync(dirname(join(fixture, name)), { recursive: true })
      writeFileSync(join(fixture, name), contents)
    }
    try {
      put('dist/index.html')
      put('dist/assets/index-fixture.js', 'console.log("ready")')
      put('dist/manifest.webmanifest', '{"start_url":"./"}')
      put('dist/.assets-compressed') // Exercise deployment cleanup without lossy image compression.
      for (const file of retiredComicDemoFiles) {
        put(`public/${demoComicDirectory}/${file}`, 'original comic')
        put(`dist/${demoComicDirectory}/${file}`, 'copied comic')
      }
      for (const file of [...retiredComicGeneratedNames, ...sharedNames]) {
        put(`public/assets/generated/${file}`, `original:${file}`)
        put(`dist/assets/generated/${file}`, `original:${file}`)
      }
      const result = spawnSync(process.execPath, [join(repo, 'scripts', scriptName)], { cwd: fixture, encoding: 'utf8' })
      assert.equal(result.status, 0, `${scriptName}: ${result.stderr}`)
      assert.ok(!existsSync(join(fixture, 'dist', demoComicDirectory)), `${scriptName}: 退役漫画目录不得保留`)
      for (const file of retiredComicGeneratedNames) assert.ok(!existsSync(join(fixture, 'dist/assets/generated', file)), `${scriptName}: 退役素材仍可公开读取:${file}`)
      for (const file of sharedNames) assert.equal(readFileSync(join(fixture, 'dist/assets/generated', file), 'utf8'), `original:${file}`, `${scriptName}: 共享素材必须保留原始字节`)
      for (const file of [...retiredComicGeneratedNames, ...sharedNames]) assert.ok(existsSync(join(fixture, 'public/assets/generated', file)), `${scriptName}: 不得删除 public 源文件`)
      for (const file of retiredComicDemoFiles) assert.ok(existsSync(join(fixture, 'public', demoComicDirectory, file)), `${scriptName}: 不得删除示范原始文件`)
    } finally {
      rmSync(fixture, { recursive: true, force: true })
    }
  }
})

test('Nunito 当前三字重真实字体经 tar 与 HTTP 保留字节和 MIME，其他字体路径不入包', async () => {
  const fixture = mkdtempSync(join(tmpdir(), 'tingxian-release-fonts-'))
  const put = (name, contents = 'fixture') => {
    mkdirSync(dirname(join(fixture, name)), { recursive: true })
    writeFileSync(join(fixture, name), contents)
  }
  let previewServer
  try {
    for (const file of ['dist/index.html', 'server/server.mjs', 'scripts/backup-db.mjs', 'scripts/restore-db.mjs', 'deploy/README.md', 'deploy/tingxian-api.service', 'deploy/backup-daily.sh', 'deploy/prepare-dist-compat.mjs', 'deploy/nginx-tingxian.conf', 'deploy/nginx-tingxian-http.conf', 'deploy/nginx-tingxian-headers.conf']) put(file)
    for (const file of ['assemble-skin-gif.py', 'make-skin-gif-frames.py', 'cutout_uniform_bg.py']) cpSync(join(repo, 'scripts', file), join(fixture, 'scripts', file))
    for (const name of ['jpeg-js', 'pngjs']) cpSync(join(repo, 'node_modules', name), join(fixture, 'node_modules', name), { recursive: true })
    put('node_modules/@fontsource/nunito/LICENSE', readFileSync(join(repo, 'node_modules/@fontsource/nunito/LICENSE')))
    for (const file of ['package.json', 'package-lock.json', 'docs/third-party-notices.md']) put(file, readFileSync(join(repo, file)))
    for (const name of referenceNames) {
      put(`public/assets/generated/${name}`)
      put(`dist/assets/generated/${name}`)
    }
    for (const name of privateReferenceNames) put(`public/assets/generated/${name}`)
    const fonts = new Map()
    const fontCss = readFileSync(join(repo, 'src/styles/nunito.css'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/@font-face\s*\{[^}]*\}/g, (face) => face.replace(/url\(\s*(['"]?)@fontsource\/nunito\/files\/([A-Za-z0-9-]+\.woff2?)\1\s*\)/g, (_url, _quote, file) => {
        const bytes = readFileSync(join(repo, 'node_modules/@fontsource/nunito/files', file))
        const name = file.replace(/\.(woff2?)$/, `-${createHash('sha256').update(bytes).digest('base64url').slice(0, 8)}.$1`)
        fonts.set(name, bytes)
        put(`dist/assets/${name}`, bytes)
        return `url("./${name}")`
      }))
    put('dist/assets/index-fonts.css', fontCss)
    assert.equal(fonts.size, 12, '当前 Nunito 700/800/900 共 Latin、Latin-ext 两个子集与两种格式')
    const excludedFonts = [
      'nunito-cyrillic-700-normal-AbCd0123.woff2', 'nunito-cyrillic-ext-800-normal-AbCd0123.woff',
      'nunito-vietnamese-900-normal-AbCd0123.woff2',
      'nunito-latin-400-normal-AbCd0123.woff2', 'nunito-latin-700-italic-AbCd0123.woff2',
      'nunito-greek-700-normal-AbCd0123.woff2', 'roboto-latin-700-normal-AbCd0123.woff2',
      'nunito-latin-700-normal.woff2', 'nunito-latin-700-normal-AbCd012.woff2',
      'nunito-latin-700-normal-AbCd01234.woff2', 'nunito-latin-700-normal-AbCd0123.ttf',
      'nested/nunito-latin-700-normal-AbCd0123.woff2', 'nunito-latin-700-normal-AbCd0123.woff2.map',
    ]
    for (const name of excludedFonts) put(`dist/assets/${name}`, fonts.values().next().value)
    const archive = execFileSync(process.execPath, [script, '--path-only'], { cwd: fixture, encoding: 'utf8' }).trim()
    const archivePath = join(fixture, archive)
    const entries = execFileSync('tar', ['-tzf', archivePath], { encoding: 'utf8' }).split('\n')
    assert.deepEqual(entries.filter((entry) => /\.woff2?$/.test(entry)).sort(),
      [...fonts.keys()].map((name) => `tingxian/dist/assets/${name}`).sort(), '发布包只能包含当前导入的 Nunito 字体')
    for (const name of excludedFonts) assert.ok(!entries.includes(`tingxian/dist/assets/${name}`), `未审核字体路径不得打包:${name}`)
    const extracted = join(fixture, 'unpacked')
    mkdirSync(extracted)
    execFileSync('tar', ['-xzf', archivePath, '-C', extracted])
    const appRoot = join(extracted, 'tingxian')
    const { preview } = await import('vite')
    previewServer = await preview({
      configFile: false, envFile: false, root: appRoot, publicDir: false,
      logLevel: 'silent', appType: 'mpa', build: { outDir: 'dist' },
      preview: { host: '127.0.0.1', port: 0, strictPort: false, open: false },
    })
    const base = `http://127.0.0.1:${previewServer.httpServer.address().port}`
    for (const [name, bytes] of fonts) {
      assert.equal(bytes.toString('ascii', 0, 4), name.endsWith('.woff2') ? 'wOF2' : 'wOFF', `必须使用真实字体:${name}`)
      assert.equal(bytes.readUInt32BE(8), bytes.length, `字体头长度必须匹配实际文件:${name}`)
      assert.deepEqual(readFileSync(join(appRoot, 'dist/assets', name)), bytes, `tar 字节必须一致:${name}`)
      const response = await fetch(`${base}/assets/${name}`, { signal: AbortSignal.timeout(5000) })
      assert.equal(response.status, 200, `字体必须通过 HTTP 读取:${name}`)
      assert.equal(response.headers.get('content-type'), name.endsWith('.woff2') ? 'font/woff2' : 'font/woff', `字体 MIME 必须正确:${name}`)
      assert.deepEqual(Buffer.from(await response.arrayBuffer()), bytes, `HTTP 字体字节必须一致:${name}`)
    }
    for (const name of excludedFonts) {
      const response = await fetch(`${base}/assets/${name}`, { signal: AbortSignal.timeout(5000) })
      await response.arrayBuffer()
      assert.equal(response.status, 404, `未审核字体不得 HTTP 读取:${name}`)
    }
  } finally {
    await previewServer?.close()
    rmSync(fixture, { recursive: true, force: true })
  }
})

test('十二张缩略图与舞台 WebP 经真实 tar 解包及 HTTP 读回，字节、SHA、MIME 和尺寸一致；PNG、变体和元数据不发布', async (t) => {
  const fixture = mkdtempSync(join(tmpdir(), 'tingxian-release-themes-'))
  const put = (name, contents = 'release fixture') => {
    const file = join(fixture, name)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, contents)
  }
  let previewServer
  try {
    for (const file of ['dist/index.html', 'server/server.mjs', 'scripts/backup-db.mjs', 'scripts/restore-db.mjs', 'deploy/README.md', 'deploy/tingxian-api.service', 'deploy/backup-daily.sh', 'deploy/prepare-dist-compat.mjs', 'deploy/nginx-tingxian.conf', 'deploy/nginx-tingxian-http.conf', 'deploy/nginx-tingxian-headers.conf']) put(file)
    for (const file of ['assemble-skin-gif.py', 'make-skin-gif-frames.py', 'cutout_uniform_bg.py']) cpSync(join(repo, 'scripts', file), join(fixture, 'scripts', file))
    for (const name of ['jpeg-js', 'pngjs']) cpSync(join(repo, 'node_modules', name), join(fixture, 'node_modules', name), { recursive: true })
    put('node_modules/@fontsource/nunito/LICENSE', readFileSync(join(repo, 'node_modules/@fontsource/nunito/LICENSE')))
    cpSync(join(repo, 'package.json'), join(fixture, 'package.json'))
    cpSync(join(repo, 'package-lock.json'), join(fixture, 'package-lock.json'))
    put('docs/third-party-notices.md', readFileSync(join(repo, 'docs/third-party-notices.md')))
    for (const file of referenceNames) {
      put(`public/assets/generated/${file}`)
      put(`dist/assets/generated/${file}`)
    }
    for (const file of privateReferenceNames) put(`public/assets/generated/${file}`)
    for (const file of themeAssetNames) {
      // Use all twelve actual binary WebP exports, never header-only fixtures.
      const bytes = readFileSync(join(repo, 'public/assets/generated', file))
      put(`public/assets/generated/${file}`, bytes)
      put(`dist/assets/generated/${file}`, bytes)
      const png = file.replace(/\.webp$/, '.png')
      // Stage PNG negatives reuse real thumbnail PNG bytes only in this fixture;
      // do not depend on ignored output/ originals or ship generation metadata.
      const pngSource = png.replace(/^guitar-stage-/, 'guitar-theme-').replace('-20260929.png', '.png')
      const original = readFileSync(join(repo, 'public/assets/generated', pngSource))
      put(`public/assets/generated/${png}`, original)
      put(`dist/assets/generated/${png}`, original)
    }
    const variants = [
      ...themeAssetNames.flatMap((name) => [
        name.replace(/\.webp$/, '-v2.webp'),
        name.replace(/\.webp$/, '.jpg'),
        `${name}.webp`,
        `unreviewed-${name}`,
        `nested/${name}`,
      ]),
      ...stageAssetNames.flatMap((name) => [
        name.replace('-20260929.webp', '.webp'),
        name.replace('-20260929.webp', '-20260930.webp'),
      ]),
      ...themeThumbnailNames.map((name) => name.replace('.webp', '-20260929.webp')),
      'guitar-theme-unapproved-desktop.webp',
      'guitar-theme-light-guardian-tablet.webp',
      'guitar-theme-rainbow-pony-fantasy-preview-mobile.webp',
      'guitar-theme-blocks-space-adventure-desktop@2x.webp',
      'guitar-stage-unapproved-desktop-20260929.webp',
      'guitar-stage-light-guardian-tablet-20260929.webp',
      'guitar-stage-rainbow-pony-fantasy-preview-mobile-20260929.webp',
      'guitar-stage-blocks-space-adventure-desktop@2x-20260929.webp',
    ]
    const unapprovedBytes = readFileSync(join(repo, 'public/assets/generated', themeAssetNames[0]))
    for (const file of variants) {
      put(`public/assets/generated/${file}`, unapprovedBytes)
      put(`dist/assets/generated/${file}`, unapprovedBytes)
    }
    const excludedMetadata = [
      'output/theme-backgrounds-20260929/stage-assets-final-manifest.json',
      'public/assets/generated/stage-assets-final-manifest.json',
      'dist/assets/generated/stage-assets-final-manifest.json',
      'dist/output/theme-backgrounds-20260929/stage-assets-final-manifest.json',
    ]
    for (const file of excludedMetadata) put(file, '{"fixture":"local-only-generation-metadata"}')
    const excludedThemes = [...themeAssetNames.map((name) => name.replace(/\.webp$/, '.png')), ...variants]
    const outputPath = execFileSync(process.execPath, [script, '--path-only'], { cwd: fixture, encoding: 'utf8' }).trim()
    const archive = join(fixture, outputPath)
    const entries = execFileSync('tar', ['-tzf', archive], { encoding: 'utf8' }).split('\n')
    assert.equal(themeAssetNames.length, 12)
    assert.deepEqual(entries.filter((entry) => /guitar-(?:theme|stage)/.test(entry)).sort(),
      themeAssetNames.map((name) => `tingxian/dist/assets/generated/${name}`).sort(),
      '整个 tar 包必须恰好含六张缩略图和六张指定日期舞台 WebP')
    for (const file of excludedThemes) {
      for (const root of ['dist', 'public']) {
        assert.ok(!entries.includes(`tingxian/${root}/assets/generated/${file}`), `未批准主题素材不得打包:${file}`)
      }
    }
    for (const file of excludedMetadata) assert.ok(!entries.includes(`tingxian/${file}`), `生成元数据不得打包:${file}`)
    const extracted = join(fixture, 'unpacked')
    mkdirSync(extracted)
    execFileSync('tar', ['-xzf', archive, '-C', extracted])
    const appRoot = join(extracted, 'tingxian')
    // Serve only the extracted archive, with no working-tree public directory,
    // custom MIME shim, API proxy, or resident/background process.
    const { preview } = await import('vite')
    previewServer = await preview({
      configFile: false, envFile: false, root: appRoot, publicDir: false,
      logLevel: 'silent', appType: 'mpa', build: { outDir: 'dist' },
      preview: { host: '127.0.0.1', port: 0, strictPort: false, open: false },
    })
    const base = `http://127.0.0.1:${previewServer.httpServer.address().port}`
    const evidence = []
    for (const file of themeAssetNames) {
      const source = readFileSync(join(repo, 'public/assets/generated', file))
      const bundled = readFileSync(join(appRoot, 'dist/assets/generated', file))
      const expectedDimensions = /-desktop(?:-20260929)?\.webp$/.test(file) ? [1280, 720] : [720, 1280]
      assert.deepEqual(bundled, source, `解包字节必须与真实源图一致:${file}`)
      assert.equal(sha256(bundled), sha256(source), `解包 SHA-256 必须与真实源图一致:${file}`)
      assert.deepEqual(webpDimensions(bundled, file), expectedDimensions, `解包图像尺寸:${file}`)
      const response = await fetch(`${base}/assets/generated/${file}`, { signal: AbortSignal.timeout(5000) })
      assert.equal(response.status, 200, `解包图片 HTTP 可读:${file}`)
      assert.equal(response.headers.get('content-type'), 'image/webp', `HTTP 不能返回 HTML 或错误 MIME:${file}`)
      const downloaded = Buffer.from(await response.arrayBuffer())
      assert.equal(Number(response.headers.get('content-length')), source.length, `HTTP 字节长度:${file}`)
      assert.deepEqual(downloaded, source, `HTTP 原始字节:${file}`)
      assert.equal(sha256(downloaded), sha256(source), `HTTP SHA-256:${file}`)
      assert.deepEqual(webpDimensions(downloaded, file), expectedDimensions, `HTTP 图像尺寸:${file}`)
      evidence.push({ file, bytes: source.length, sha256: sha256(source), width: expectedDimensions[0], height: expectedDimensions[1], httpStatus: response.status, mime: response.headers.get('content-type') })
    }
    for (const file of excludedThemes) {
      const response = await fetch(`${base}/assets/generated/${file}`, { signal: AbortSignal.timeout(5000) })
      await response.arrayBuffer()
      assert.equal(response.status, 404, `未批准素材不得从解包目录 HTTP 读取:${file}`)
    }
    for (const file of excludedMetadata.filter((path) => path.startsWith('dist/'))) {
      const response = await fetch(`${base}/${file.slice('dist/'.length)}`, { signal: AbortSignal.timeout(5000) })
      await response.arrayBuffer()
      assert.equal(response.status, 404, `生成元数据不得从解包目录 HTTP 读取:${file}`)
    }
    const httpPort = previewServer.httpServer.address().port
    await previewServer.close()
    assert.equal(previewServer.httpServer.listening, false, '临时图片 HTTP 服务必须关闭')
    const evidencePath = join(fixture, 'theme-release-evidence.json')
    writeFileSync(evidencePath, `${JSON.stringify({ verifiedAt: new Date().toISOString(), archive, extracted: appRoot, assets: evidence, excludedThemes, excludedMetadata, httpPort, httpServerClosed: true }, null, 2)}\n`)
    t.diagnostic(`十二图发布包和逐项 HTTP/SHA 证据保留于:${evidencePath}`)
    previewServer = undefined
  } finally {
    await previewServer?.close()
    // Retain this real-binary archive fixture for inspection; never touch the
    // source assets or an existing release/staging directory.
  }
})

test('默认角色及十二张缩略图/舞台的缺失、过期或符号链接构建素材均阻止发布', () => {
  for (const name of ['avatar-fox-20260907.webp', ...themeAssetNames]) {
    for (const state of ['missing', 'stale', 'symlink']) {
      const fixture = mkdtempSync(join(tmpdir(), 'tingxian-release-missing-'))
      const put = (path, contents = 'fixture') => {
        mkdirSync(dirname(join(fixture, path)), { recursive: true })
        writeFileSync(join(fixture, path), contents)
      }
      try {
        put('dist/index.html')
        put(`public/assets/generated/${name}`, 'approved-image')
        if (state === 'stale') put(`dist/assets/generated/${name}`, 'old-image')
        if (state === 'symlink') {
          mkdirSync(join(fixture, 'dist/assets/generated'), { recursive: true })
          symlinkSync(join(fixture, 'public/assets/generated', name), join(fixture, 'dist/assets/generated', name))
        }
        const result = spawnSync(process.execPath, [script], { cwd: fixture, encoding: 'utf8' })
        assert.notEqual(result.status, 0, `${name}: ${state} 必须阻止发布`)
        assert.ok(result.stderr.includes(`构建素材缺失或不一致:dist/assets/generated/${name}`),
          `${name}: ${state} 必须明确要求重建，不得因其它目录缺失而假通过`)
        assert.ok(!readdirSync(join(fixture, 'release')).some((file) => file.endsWith('.tar.gz')))
      } finally {
        rmSync(fixture, { recursive: true, force: true })
      }
    }
  }
})

test('风险素材可留在本地，但不会进入发布包', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'tingxian-release-risky-'))
  const put = (name, contents = 'fixture') => {
    mkdirSync(dirname(join(fixture, name)), { recursive: true })
    writeFileSync(join(fixture, name), contents)
  }
  try {
    put('dist/index.html')
    for (const file of ['server/server.mjs', 'scripts/backup-db.mjs', 'scripts/restore-db.mjs', 'deploy/README.md', 'deploy/tingxian-api.service', 'deploy/backup-daily.sh', 'deploy/prepare-dist-compat.mjs', 'deploy/nginx-tingxian.conf', 'deploy/nginx-tingxian-http.conf', 'deploy/nginx-tingxian-headers.conf']) put(file)
    for (const file of ['assemble-skin-gif.py', 'make-skin-gif-frames.py', 'cutout_uniform_bg.py']) cpSync(join(repo, 'scripts', file), join(fixture, 'scripts', file))
    for (const name of ['jpeg-js', 'pngjs']) cpSync(join(repo, 'node_modules', name), join(fixture, 'node_modules', name), { recursive: true })
    put('node_modules/@fontsource/nunito/LICENSE', readFileSync(join(repo, 'node_modules/@fontsource/nunito/LICENSE')))
    cpSync(join(repo, 'package.json'), join(fixture, 'package.json'))
    cpSync(join(repo, 'package-lock.json'), join(fixture, 'package-lock.json'))
    put('docs/third-party-notices.md', readFileSync(join(repo, 'docs/third-party-notices.md')))
    for (const file of referenceNames) {
      put(`public/assets/generated/${file}`)
      put(`dist/assets/generated/${file}`)
    }
    for (const file of distAssetNames) {
      put(`public/assets/generated/${file}`)
      put(`dist/assets/generated/${file}`)
    }
    // Keep the private source fixtures present as the allowlist grows; these
    // files are intentionally not put under dist/ in this scenario either.
    for (const file of privateReferenceNames) put(`public/assets/generated/${file}`, `private image bytes:${file}`)
    const risky = [
      'avatar-yiyi-queen-20260907.webp',
      'avatar-doraemon-20260907.webp',
      'avatar-minion-20260829.png',
      'poster-tpl-frozen-20260907.jpg',
      'poster-tpl-minions-20260907.jpg',
      'poster-tpl-mlp-20260907.jpg',
      'poster-tpl-baichi-20260907.jpg',
      'poster-tpl-yiyi-20260907.jpg',
      'upload-hero-yiyi-20260916.jpg',
    ]
    for (const file of risky) {
      put(`public/assets/generated/${file}`)
      put(`dist/assets/generated/${file}`)
    }
    put('dist/assets/generated/references/yiyi/private.png')
    put('public/assets/generated/references/yiyi/private.png')
    const result = spawnSync(process.execPath, [script, '--path-only'], { cwd: fixture, encoding: 'utf8' })
    assert.equal(result.status, 0, result.stderr)
    const archive = readdirSync(join(fixture, 'release')).find((file) => file.endsWith('.tar.gz'))
    assert.ok(archive)
    const entries = execFileSync('tar', ['-tzf', join(fixture, 'release', archive)], { encoding: 'utf8' }).split('\n')
    for (const file of risky) assert.ok(!entries.includes(`tingxian/dist/assets/generated/${file}`), `风险素材意外进入发布包:${file}`)
    assert.ok(!entries.includes('tingxian/dist/assets/generated/references/yiyi/private.png'))
    for (const file of privateReferenceNames) {
      assert.ok(entries.includes(`tingxian/public/assets/generated/${file}`), `私有素材必须保留在受保护发布区:${file}`)
      assert.ok(!entries.includes(`tingxian/dist/assets/generated/${file}`), `私有素材不得进入公开 dist:${file}`)
    }
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})

test('疑似真实密钥阻止发布，测试占位值不误报', () => {
  const fixture = mkdtempSync(join(tmpdir(), 'tingxian-release-secret-'))
  const put = (name, contents = 'fixture') => {
    mkdirSync(dirname(join(fixture, name)), { recursive: true })
    writeFileSync(join(fixture, name), contents)
  }
  try {
    put('dist/index.html')
    put('dist/assets/app.js', `window.__leak = "sk-${'a'.repeat(64)}"`)
    mkdirSync(join(fixture, 'public/assets/generated'), { recursive: true })
    const result = spawnSync(process.execPath, [script], { cwd: fixture, encoding: 'utf8' })
    assert.notEqual(result.status, 0)
    assert.match(result.stderr, /发布文件疑似包含密钥.*app\.js/)
    assert.ok(!readdirSync(join(fixture, 'release'), { withFileTypes: true }).some((file) => file.name.endsWith('.tar.gz')))
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})

test('远程发布与本地彩排均消费统一发布包，不再复制工作树目录', () => {
  const deploy = readFileSync(join(repo, 'deploy/deploy.sh'), 'utf8')
  const staging = readFileSync(join(repo, 'scripts/staging-smoke.mjs'), 'utf8')
  assert.match(deploy, /make-release\.mjs --path-only/)
  assert.match(deploy, /tar -xzf/)
  assert.match(deploy, /jpeg-js pngjs/, '远端同步必须包括同一发布包中的两项运行时依赖')
  assert.match(deploy, /for i in 1 2 3 4 5 6 7 8 9 10; do curl -sf/, '健康检查应等待慢启动，不能只固定 sleep 1 秒')
  assert.doesNotMatch(deploy, /rsync[^\n]*--exclude='\*\.test\.mjs'/)
  assert.match(staging, /make-release\.mjs.*--path-only/)
  assert.doesNotMatch(staging, /cpSync|readdirSync\('server'\)|\/tmp\/tingxian-staging/)
  assert.match(staging, /mkdtempSync/)
  assert.doesNotMatch(staging, /\.\.\.process\.env/, '彩排不能继承真实供应商密钥或数据库环境')
  assert.match(staging, /NODE_ENV: 'production'/, '彩排必须覆盖生产启动行为')
})

test('Git 忽略环境密钥、数据库旁车和临时产物，保留源码素材', () => {
  const paths = ['.env', '.env.production', 'deploy/.env.local', 'data/test.db', 'data/test.db-wal', 'server/cache.sqlite-shm', 'backup.sqlite3', 'backup.sqlite3-journal', 'backups/README.txt', 'server/debug.log', 'test-results/screenshot.png', 'playwright-report/index.html', 'output/visual-qa/screenshot.png', '.DS_Store', 'lark-auth-qr3.png']
  const result = spawnSync('git', ['check-ignore', '--no-index', '--stdin'], { cwd: repo, input: paths.join('\n'), encoding: 'utf8' })
  assert.ok(result.status === 0 || result.status === 1, result.stderr)
  const ignored = result.stdout.trim().split('\n').filter(Boolean)
  assert.deepEqual(ignored, paths)
})

test('首次 HTTPS 先走可用 HTTP webroot 签证书，再启用依赖证书的 TLS 配置', () => {
  const runbook = readFileSync(join(repo, 'deploy/README.md'), 'utf8')
  const http = readFileSync(join(repo, 'deploy/nginx-tingxian-http.conf'), 'utf8')
  const issue = runbook.indexOf('certbot certonly --webroot')
  const enableTls = runbook.indexOf('cp /opt/tingxian/deploy/nginx-tingxian.conf /etc/nginx/conf.d/tingxian.conf')
  assert.ok(issue >= 0 && enableTls > issue, '不能在首次签发前启用不存在的证书文件')
  assert.match(runbook, /certbot certonly --webroot -w \/var\/www\/certbot/)
  assert.match(http, /location \/\.well-known\/acme-challenge\/\s*\{\s*root \/var\/www\/certbot;\s*\}/)
  assert.match(runbook, /certbot renew --dry-run/)
})

test('可信域名 HTTPS 配置启用 HSTS,过渡期 IP/HTTP 配置不提前声明', () => {
  const domainTls = readFileSync(join(repo, 'deploy/nginx-tingxian.conf'), 'utf8')
  const transition = readFileSync(join(repo, 'deploy/nginx-tingxian-http.conf'), 'utf8')
  assert.match(domainTls, /add_header Strict-Transport-Security "max-age=31536000; includeSubDomains" always;/)
  assert.doesNotMatch(transition, /Strict-Transport-Security/)
})

test('nginx 公共安全头阻止外站嵌入，同源 PDF 预览仍可用', () => {
  const headers = readFileSync(join(repo, 'deploy/nginx-tingxian-headers.conf'), 'utf8')
  assert.match(headers, /add_header X-Frame-Options SAMEORIGIN always;/)
})

test('正式 systemd 单元明确生产模式，避免补回开发默认口令账号', () => {
  const unit = readFileSync(join(repo, 'deploy/tingxian-api.service'), 'utf8')
  assert.match(unit, /^Environment=NODE_ENV=production$/m)
  assert.match(unit, /^EnvironmentFile=-\/etc\/tingxian\/tingxian\.env$/m)
  assert.doesNotMatch(unit, /^Environment=(?:MOONSHOT|MINIMAX).*API_KEY=/m, '供应商 Key 不得直接写入可公开的 unit')
})

test('首次部署不会清空已有环境文件，也不在账号初始化前启动 API', () => {
  const runbook = readFileSync(join(repo, 'deploy/README.md'), 'utf8')
  assert.match(runbook, /test -e \/etc\/tingxian\/tingxian\.env \|\| install /)
  const bootstrapHeading = runbook.indexOf('### 首次账号初始化')
  const start = runbook.indexOf('systemctl start tingxian-api')
  assert.ok(bootstrapHeading >= 0 && start > bootstrapHeading)
  assert.doesNotMatch(runbook.slice(0, bootstrapHeading), /systemctl enable --now tingxian-api/)
})

test('Runbook 首次账号初始化能在空库执行，重复执行拒绝覆盖账号', () => {
  const runbook = readFileSync(join(repo, 'deploy/README.md'), 'utf8')
  const bootstrap = runbook.match(/TINGXIAN_DB=\/opt\/tingxian\/data\/tingxian\.db node --input-type=module -e '\n([\s\S]*?)\n'/)?.[1]
  assert.ok(bootstrap, '初始化必须有可执行且不把口令写入命令的步骤')
  const fixture = mkdtempSync(join(tmpdir(), 'tingxian-bootstrap-test-'))
  const env = { PATH: process.env.PATH, TINGXIAN_DB: join(fixture, 'test.db'), TINGXIAN_BOOTSTRAP_PASSWORD: 'isolated-bootstrap-test-only' }
  try {
    const first = spawnSync(process.execPath, ['--input-type=module', '-e', bootstrap], { cwd: repo, env, encoding: 'utf8' })
    assert.equal(first.status, 0, first.stderr)
    const db = new DatabaseSync(env.TINGXIAN_DB, { readOnly: true })
    try {
      const users = db.prepare('SELECT username, status FROM users ORDER BY username').all()
      assert.deepEqual(users.map((row) => [row.username, row.status]), [['admin', 'active'], ['ken', 'active'], ['laoshi', 'disabled'], ['test', 'disabled']])
    } finally { db.close() }
    const repeat = spawnSync(process.execPath, ['--input-type=module', '-e', bootstrap], { cwd: repo, env, encoding: 'utf8' })
    assert.notEqual(repeat.status, 0)
    assert.match(repeat.stderr, /已有账号，拒绝首次初始化/)
    assert.ok(!`${first.stdout}${first.stderr}${repeat.stdout}${repeat.stderr}`.includes(env.TINGXIAN_BOOTSTRAP_PASSWORD), '口令不得输出')
  } finally {
    rmSync(fixture, { recursive: true, force: true })
  }
})
