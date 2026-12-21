#!/usr/bin/env node
/**
 * 打生产发布包:dist + server(运行时模块)+ scripts/deploy 白名单 + 内置海报参考图。
 * 产物 release/tingxian-release-<时间戳>.tar.gz,用于:
 *   - deploy/deploy.sh 之外的兜底路径:阿里云控制台 Workbench 文件上传(无需 SSH)
 *   - 任何支持 tar 的主机:解压后按 QUICKSTART 三步起服务
 * 前置:npm run build。用法:node scripts/make-release.mjs
 */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative } from 'node:path'
import { isRedistributableGeneratedAsset, LEGACY_YIYI_ASSET, REDISTRIBUTABLE_DIST_PATHS, RISKY_ASSET_PATH } from './release-public-assets.mjs'

if (!existsSync('dist/index.html')) { console.error('缺少 dist/ —— 请先 npm run build'); process.exit(1) }

const stamp = new Date().toISOString().replace(/[-:.]/g, '')
mkdirSync('release', { recursive: true })
const staging = mkdtempSync(join('release', '.staging-'))
const pkg = join(staging, 'tingxian')
mkdirSync(pkg, { recursive: true })

// 不依赖 .gitignore：cp/tar 不会自动尊重 Git 的忽略规则。
function releaseFile(source) {
  const name = basename(source)
  const pathParts = releasePath(source).split('/').filter(Boolean)
  const excludedDirectory = new Set(['data', 'backups', 'media', 'screenshots', 'test-results', 'playwright-report', 'blob-report'])
  return !lstatSync(source).isSymbolicLink()
    && !name.startsWith('.')
    && !/\.(?:db|sqlite3?)(?:-(?:wal|shm|journal))?$/i.test(name)
    && !/\.(?:log|pem|key|p12|pfx|map|tmp|bak|swp|tar|gz|zip)$/i.test(name)
    && !pathParts.some((part) => excludedDirectory.has(part))
}

const SENSITIVE_TEXT = /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|\bsk-(?:cp-)?[A-Za-z0-9_-]{40,}\b|\bapikey_[A-Za-z0-9_-]{40,}\b/

function releasePath(path) {
  return path.replaceAll('\\', '/')
}

function assertSafeReleasePath(path) {
  if (RISKY_ASSET_PATH.test(path) || LEGACY_YIYI_ASSET.test(basename(path))) throw new Error(`发布素材命中禁止名称:${path}`)
}

function assertNoSensitiveText(path) {
  // ponytail: binary media is already constrained by the release allowlist and
  // byte-for-byte source/build checks; avoid reading multi-megabyte images as
  // UTF-8 just to run a text-only secret regex (macOS can time out on those
  // reads while the browser has the asset open).
  if (/\.(?:png|jpe?g|webp|gif|ico|avif|woff2?|ttf|otf)$/i.test(path)) return
  const bytes = readFileSync(path)
  if (!bytes.includes(0) && SENSITIVE_TEXT.test(bytes.toString('utf8'))) throw new Error(`发布文件疑似包含密钥:${path}`)
}

function walkFiles(root) {
  return readdirSync(root, { recursive: true })
    .map((file) => join(root, file))
    .filter((file) => lstatSync(file).isFile())
}

function copyFiles(files, sourceRoot, targetRoot) {
  for (const source of files) {
    const target = join(targetRoot, relative(sourceRoot, source))
    mkdirSync(dirname(target), { recursive: true })
    cpSync(source, target)
  }
}

const builtinReferences = [
  ...['pangda', 'momo', 'lili', 'aju', 'ameng', 'qiqi'].map((id) => `avatar-default-${id}-20260918-transparent.png`),
  // Shared UI fallbacks in domain/encouragements.ts remain published.
  ...['pangda', 'momo', 'lili', 'aju', 'ameng', 'qiqi'].map((id) => `avatar-default-${id}-20260917.png`),
  ...['rainbow-kitty', 'phantom-kitty', 'little-cloud', 'messy-cloud'].map((id) => `avatar-${id}-20260907.webp`),
]

// Ken's legacy character/world artwork is private account media. Keep it out
// of dist/ and copy it beside the server so a session-gated route can serve it.
const privateBuiltinReferences = [
  'avatar-yiyi-queen-20260907.webp',
  'avatar-yiyi-guitar-20260907.webp',
  'avatar-legacy-yiyi-queen-fullframe-20261005.png',
  'chapter-banner-castle-20260918.jpg',
  'adventure-map-desktop-20260918.jpg',
  'adventure-map-mobile-20260918.jpg',
  /* 2026-10-03 计划 A:ken 私有主角(一一女王)11 套皮肤成套动图,随私有参考同通道进包(不经公共 dist) */
  'skin-private-yiyi-queen-sun-v1.gif',
  'skin-private-yiyi-queen-rainbow-kitty-v1.gif',
  'skin-private-yiyi-queen-moon-v1.gif',
  'skin-private-yiyi-queen-rainbow-cloud-v1.gif',
  'skin-private-yiyi-queen-magic-note-v1.gif',
  'skin-private-yiyi-queen-snowflake-v1.gif',
  'skin-private-yiyi-queen-star-candy-v1.gif',
  'skin-private-yiyi-queen-crown-v1.gif',
  'skin-private-yiyi-queen-magic-wand-v1.gif',
  'skin-private-yiyi-queen-crystal-gem-v1.gif',
  'skin-private-yiyi-queen-mini-ship-v1.gif',
  /* v3 Design Image 2.5 换装母版五帧私有皮肤,只进服务端鉴权包,不进 dist。 */
  ...['sun', 'rainbow-kitty', 'moon', 'rainbow-cloud', 'magic-note', 'snowflake', 'star-candy', 'crown', 'magic-wand', 'crystal-gem', 'mini-ship']
    .map((id) => `skin-private-yiyi-queen-${id}-v3.gif`),
]

// Only the two dependency-free server decoders ship, never the frontend toolchain.
const serverDependencies = ['jpeg-js', 'pngjs']

try {
// Vite 应逐字节复制公开素材。只看到 dist/index.html 不代表素材已构建；
// 缺文件、旧图或符号链接都阻止发包，避免到服务器后才发现图片「走丢」。
const generatedDir = 'public/assets/generated'
const redistributableGeneratedAssets = new Set()
for (const source of walkFiles(generatedDir)) {
  if (!releaseFile(source)) continue
  const file = releasePath(relative(generatedDir, source))
  if (!isRedistributableGeneratedAsset(file)) continue
  redistributableGeneratedAssets.add(`assets/generated/${file}`)
  const built = join('dist/assets/generated', file)
  if (!existsSync(built) || !lstatSync(built).isFile() || !releaseFile(built)
    || !sameFileBytes(source, built)) {
    throw new Error(`构建素材缺失或不一致:${built}；请重新 npm run build`)
  }
}

/* macOS can transiently time out synchronous reads of multi-megabyte PNGs
   while the browser dev server or Finder has the file open. Let the native
   byte comparator do the streaming read instead of loading duplicate copies. */
function sameFileBytes(left, right) {
  try {
    execFileSync('cmp', ['-s', left, right], { stdio: 'ignore' })
    return true
  } catch (error) {
    if (error?.status === 1) return false
    throw error
  }
}

const distFiles = []
for (const source of walkFiles('dist')) {
  if (!releaseFile(source)) continue
  const file = releasePath(relative('dist', source))
  const allowed = file.startsWith('assets/generated/')
    ? redistributableGeneratedAssets.has(file)
    : REDISTRIBUTABLE_DIST_PATHS.some((pattern) => pattern.test(file))
  if (!allowed) continue
  assertSafeReleasePath(`dist/${file}`)
  assertNoSensitiveText(source)
  distFiles.push(source)
}
copyFiles(distFiles, 'dist', join(pkg, 'dist'))
mkdirSync(join(pkg, 'server'), { recursive: true })
for (const file of readdirSync('server', { withFileTypes: true })) {
  if (!file.isFile() || (!/^[a-z0-9-]+\.mjs$/.test(file.name) && file.name !== 'spirit-cards.json') || file.name.startsWith('test-') || file.name === 'local-bridge.mjs'
    || ['comics.mjs', 'comic-topics.mjs', 'routes-comics.mjs', 'routes-legacy-comic-retirement.mjs'].includes(file.name)) continue
  assertNoSensitiveText(join('server', file.name))
  cpSync(join('server', file.name), join(pkg, 'server', file.name))
}
// The compositor cannot be deployed without its exact reviewed, server-only cast.
// Never recursively copy server/assets: it may also contain local preparations.
if (existsSync('server/daily-card-composite.mjs')) {
  const assetRoot = 'server/assets/daily-card-characters'
  const manifestPath = join(assetRoot, 'manifest.json')
  if (!existsSync(manifestPath) || !releaseFile(manifestPath)) throw new Error('缺少日卡角色审核清单')
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'))
  const entries = manifest.entries
  if (manifest.version !== 1 || manifest.preparation !== 'lossless-rgba-export-v1' || !Array.isArray(entries) || entries.length !== 11) throw new Error('日卡角色审核清单已变化，请重新审阅')
  const names = new Set()
  for (const entry of entries) {
    const defaults = ['pangda', 'momo', 'lili', 'aju', 'ameng', 'qiqi']
    const legacy = ['yiyi-queen', 'rainbow-kitty', 'phantom-kitty', 'little-cloud', 'messy-cloud']
    const approved = [...defaults, ...legacy].includes(entry.templateId) && entry.pose === 'base'
    const expectedAccess = legacy.includes(entry.templateId) ? 'ken' : 'shared'
    if (!approved || entry.characterVersion !== 'v1' || entry.file !== `${entry.templateId}-${entry.pose}-v1.png`
      || names.has(entry.file) || entry.access !== expectedAccess || entry.reviewStatus !== 'approved-existing-builtin'
      || !/^[a-f0-9]{64}$/.test(entry.sha256)) throw new Error(`日卡角色未经审核或清单重复:${entry.file}`)
    names.add(entry.file)
    const source = join(assetRoot, entry.file)
    if (!existsSync(source) || !releaseFile(source) || !lstatSync(source).isFile()
      || createHash('sha256').update(readFileSync(source)).digest('hex') !== entry.sha256) throw new Error(`日卡角色缺失或哈希不符:${entry.file}`)
  }
  for (const name of ['manifest.json', ...names]) {
    const target = join(pkg, assetRoot, name)
    mkdirSync(dirname(target), { recursive: true })
    cpSync(join(assetRoot, name), target)
  }
}
mkdirSync(join(pkg, 'scripts'), { recursive: true })
for (const file of ['backup-db.mjs', 'restore-db.mjs', 'assemble-skin-gif.py', 'make-skin-gif-frames.py', 'cutout_uniform_bg.py']) {
  cpSync(join('scripts', file), join(pkg, 'scripts', file), { filter: releaseFile })
}
mkdirSync(join(pkg, 'deploy'), { recursive: true })
for (const file of ['README.md', 'tingxian-api.service', 'backup-daily.sh', 'prepare-dist-compat.mjs', 'nginx-tingxian.conf', 'nginx-tingxian-http.conf', 'nginx-tingxian-headers.conf']) {
  assertNoSensitiveText(join('deploy', file))
  cpSync(join('deploy', file), join(pkg, 'deploy', file), { filter: releaseFile })
}
// poster.mjs 在运行时读取这组已批准参考；不打包其他 public 内容或用户媒体。
mkdirSync(join(pkg, 'public/assets/generated'), { recursive: true })
for (const file of builtinReferences) {
  const source = join('public/assets/generated', file)
  if (!isRedistributableGeneratedAsset(file)) throw new Error(`内置海报参考图不在发布白名单:${file}`)
  assertSafeReleasePath(`public/assets/generated/${file}`)
  if (!existsSync(source) || !lstatSync(source).isFile() || !releaseFile(source)) throw new Error(`缺少内置海报参考图:${source}`)
  cpSync(source, join(pkg, 'public/assets/generated', file))
}
for (const file of privateBuiltinReferences) {
  const source = join('public/assets/generated', file)
  if (!existsSync(source)) continue
  if (!lstatSync(source).isFile() || !releaseFile(source)) throw new Error(`私有内置角色参考图非法:${source}`)
  cpSync(source, join(pkg, 'public/assets/generated', file))
}
const dependencyManifest = {}
const projectManifest = JSON.parse(readFileSync('package.json', 'utf8'))
const lock = JSON.parse(readFileSync('package-lock.json', 'utf8'))
for (const name of serverDependencies) {
  const source = join('node_modules', name)
  const manifest = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
  if (projectManifest.dependencies?.[name] !== manifest.version || lock.packages?.[`node_modules/${name}`]?.version !== manifest.version
    || Object.keys(manifest.dependencies ?? {}).length || Object.keys(manifest.optionalDependencies ?? {}).length) {
    throw new Error(`服务器依赖版本或传递依赖变化，请审阅发布白名单:${name}`)
  }
  dependencyManifest[name] = manifest.version
  const resolvedSource = realpathSync(source)
  cpSync(resolvedSource, join(pkg, source), { recursive: true, filter: (file) => {
    const entry = relative(resolvedSource, file).replaceAll('\\', '/')
    return releaseFile(file) && (!entry || ['package.json', 'LICENSE', 'index.js', 'lib'].includes(entry) || /^lib\/.+\.js$/.test(entry))
  } })
}
writeFileSync(join(pkg, 'server-runtime-dependencies.json'), `${JSON.stringify(dependencyManifest, null, 2)}\n`)
mkdirSync(join(pkg, 'docs'), { recursive: true })
cpSync('docs/third-party-notices.md', join(pkg, 'docs/third-party-notices.md'))
cpSync('node_modules/@fontsource/nunito/LICENSE', join(pkg, 'docs/Nunito-OFL.txt'))
mkdirSync(join(pkg, 'data'), { recursive: true })

writeFileSync(join(pkg, 'QUICKSTART.txt'), `练吉他发布包(构建于 ${stamp})
=====================================
前提:服务器已装 Node.js >= 22.5(建议 24)与 nginx,详见 deploy/README.md

三步起服务:
  1) 首次安装解压到 /opt:    tar -xzf tingxian-release-${stamp}.tar.gz -C /opt
     升级应先备份，在临时目录解包、审阅差异；不得覆盖或删除已有 data/media/backups/密钥。
  2) 先按 deploy/README.md 完成首次账号初始化(已有库只检查口令，不重置账号)，再启动 API:
     cd /opt/tingxian
     NODE_ENV=production API_PORT=8789 TINGXIAN_DB=$PWD/data/tingxian.db MEDIA_DIR=$PWD/data/media node server/server.mjs
     (生产用 systemd: 见 deploy/tingxian-api.service)
  3) 配置 nginx + 证书:      见 deploy/README.md 第 1.4–1.5 节;验证 curl http://127.0.0.1:8789/api/health

供应商密钥只在服务器环境或 /admin/config 配置，不写入前端/发布包。
MiniMax API 负责运行时图片；本机 MiniMax Design 不属于部署依赖。
PNG/JPEG 解码运行时及原许可证已包含在 node_modules/{jpeg-js,pngjs}，无需服务器联网 npm install。
每日备份: deploy/backup-daily.sh；用户媒体和配置主密钥须另行安全备份。
完整文档: deploy/README.md
`)

const out = `release/tingxian-release-${stamp}.tar.gz`
execFileSync('tar', ['-czf', out, '-C', staging, 'tingxian'], { stdio: 'inherit', env: { ...process.env, COPYFILE_DISABLE: '1' } })

const { size } = await import('node:fs').then((fs) => fs.statSync(out))
if (process.argv.includes('--path-only')) console.log(out)
else {
  console.log(`✅ 发布包:${out}(${(size / 1e6).toFixed(1)} MB)`)
  console.log('   内容:dist/ server/(无测试/本机桥接) node_modules/{jpeg-js,pngjs}(含许可证) scripts/{backup,restore}-db.mjs deploy/(白名单) public/(10 张公开参考 + 5 张 Ken 私有参考 + 11 套皮肤动图) 空 data/ QUICKSTART.txt')
}
} finally {
  rmSync(staging, { recursive: true, force: true })
}
