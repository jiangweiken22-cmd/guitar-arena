import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { runInNewContext } from 'node:vm'
import test from 'node:test'

const script = fileURLToPath(new URL('./build-with-public-copy.mjs', import.meta.url))
const repo = dirname(dirname(script))
const roots = ['favicon.svg', 'brand-mark.png', 'pwa-192.png', 'pwa-512.png', 'pwa-maskable-512.png']
const approved = 'assets/generated/avatar-fox-20260907.webp'
const bytes = Buffer.from([82, 73, 70, 70, 0, 255, 17, 127])
const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const put = (root, name, value) => {
  mkdirSync(dirname(join(root, name)), { recursive: true })
  writeFileSync(join(root, name), value)
}
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'tingxian-build-test-'))
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'))
  symlinkSync(join(repo, 'scripts'), join(root, 'repo-scripts'))
  cpSync(join(repo, 'vite.config.ts'), join(root, 'vite.config.ts'))
  for (const name of ['sanitize-dist.mjs', 'private-generated-assets.mjs', 'retired-comic-assets.mjs']) {
    put(root, `scripts/${name}`, readFileSync(join(repo, 'scripts', name)))
  }
  put(root, 'package.json', '{"type":"module"}')
  put(root, 'tsconfig.json', '{"compilerOptions":{"noEmit":true,"noLib":true,"types":[],"skipLibCheck":true,"typeRoots":[]},"files":["lib.d.ts","src/typecheck.ts"]}')
  put(root, 'lib.d.ts', 'interface Array<T> { length: number; [n: number]: T } interface Boolean {} interface CallableFunction {} interface Function {} interface IArguments {} interface NewableFunction {} interface Number {} interface Object {} interface RegExp {} interface String {}')
  put(root, 'src/typecheck.ts', 'export const count: "expected" = "expected"')
  put(root, 'index.html', '<!doctype html><html><head><title>Build fixture</title></head><body><script type="module" src="/src/main.js"></script></body></html>')
  put(root, 'src/main.js', 'import "./fonts.css"; document.body.dataset.ready = "true"')
  const faces = readFileSync(join(repo, 'src/styles/nunito.css'), 'utf8').match(/@font-face\s*\{[^}]+\}/g)
  assert.equal(faces.length, 6)
  put(root, 'src/fonts.css', faces.join('\n'))
  for (const name of roots) put(root, `public/${name}`, name.endsWith('.svg') ? '<svg xmlns="http://www.w3.org/2000/svg"/>' : bytes)
  put(root, `public/${approved}`, bytes)
  put(root, 'dist/index.html', 'previous index')
  put(root, 'dist/runtime/unknown.txt', 'do not delete existing runtime files')
  return root
}
function run(root) {
  const result = spawnSync(process.execPath, [script], { cwd: root, encoding: 'utf8', timeout: 300000, detached: process.platform !== 'win32' })
  if (result.error?.code === 'ETIMEDOUT' && process.platform !== 'win32') {
    try { process.kill(-result.pid, 'SIGTERM') } catch (error) { if (error.code !== 'ESRCH') throw error }
  }
  return result
}

test('已有 dist 的成功重建只发布 canonical 白名单原字节，保留 PWA/字体和旧未知文件备份', () => {
  const root = fixture()
  const excluded = [
    'assets/generated/avatar-yiyi-queen-20260907.webp',
    'assets/generated/comic-sample-panel1-20260917.png',
    'assets/generated/avatar-fox-20260907 2.webp',
    'assets/generated/unreviewed.png',
    'assets/generated/nested/avatar-fox-20260907.webp',
    'assets/demo/comic-design-image-2.5/panel.png',
    'assets 2/generated/avatar-fox-20260907.webp',
    'runtime/unknown.txt',
  ]
  try {
    for (const name of excluded) put(root, `public/${name}`, 'must not publish')
    put(root, 'local-only.png', 'not a canonical file')
    symlinkSync(join(root, 'local-only.png'), join(root, 'public/assets/generated/avatar-dragon-20260907.webp'))
    const result = run(root)
    assert.equal(result.status, 0, `${result.stdout}\n${result.stderr}`)
    assert.ok(readFileSync(join(root, 'dist/index.html'), 'utf8').includes('type="module"'))
    for (const name of [...roots, approved]) assert.deepEqual(readFileSync(join(root, 'dist', name)), readFileSync(join(root, 'public', name)), name)
    for (const name of [...excluded, 'assets/generated/avatar-dragon-20260907.webp']) {
      assert.ok(!existsSync(join(root, 'dist', name)), `not public: ${name}`)
    }
    assert.equal(readFileSync(join(root, 'public/runtime/unknown.txt'), 'utf8'), 'must not publish')
    const manifest = JSON.parse(readFileSync(join(root, 'dist/manifest.webmanifest')))
    assert.equal(manifest.name, '练吉他')
    assert.equal(manifest.start_url, './')
    assert.equal(manifest.icons.length, 3)
    const sw = readFileSync(join(root, 'dist/sw.js'), 'utf8')
    const listeners = new Map()
    let activations = 0
    const self = { define: true, addEventListener: (kind, listener) => listeners.set(kind, listener), skipWaiting: () => { activations++ } }
    const workbox = new Proxy({}, { get: (_target, name) => name === 'NavigationRoute' ? class {} : () => {} })
    runInNewContext(sw, { self, define: (_dependencies, factory) => factory(workbox) })
    assert.equal(activations, 0, '生成的 SW 不得在页面批准前自动激活')
    assert.ok(listeners.has('message'))
    listeners.get('message')({ data: { type: 'UNRELATED' } })
    assert.equal(activations, 0)
    listeners.get('message')({ data: { type: 'SKIP_WAITING' } })
    assert.equal(activations, 1, '只有页面明确批准后才激活')
    assert.match(sw, /favicon\.svg/)
    assert.doesNotMatch(sw, /avatar-fox|comic-sample|unknown\.txt/)
    assert.ok(readdirSync(join(root, 'dist')).some((name) => /^workbox-[\w-]+\.js$/.test(name)))
    const fonts = readdirSync(join(root, 'dist/assets')).filter((name) => /\.woff2?$/.test(name))
    assert.equal(fonts.length, 12)
    for (const name of fonts) {
      const sourceName = name.replace(/-[A-Za-z0-9_-]{8}(\.woff2?)$/, '$1')
      assert.equal(sha256(readFileSync(join(root, 'dist/assets', name))), sha256(readFileSync(join(repo, 'node_modules/@fontsource/nunito/files', sourceName))))
    }
    const backups = readdirSync(root).filter((name) => name.startsWith('.tmp-dist-before-build-'))
    assert.equal(backups.length, 1)
    assert.equal(readFileSync(join(root, backups[0], 'runtime/unknown.txt'), 'utf8'), 'do not delete existing runtime files')
    assert.equal(readFileSync(join(root, backups[0], 'index.html'), 'utf8'), 'previous index')
    assert.ok(!readdirSync(root).some((name) => name.startsWith('.tmp-build-incoming-')), '成功替换后不得遗留 incoming 目录')
    assert.ok(!existsSync(join(root, 'release')), '普通构建不得创建发布归档目录')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('类型检查失败不覆盖或清空已有 dist', () => {
  const root = fixture()
  try {
    put(root, 'src/typecheck.ts', 'export const count: "expected" = "invalid"')
    const result = run(root)
    assert.notEqual(result.status, 0)
    assert.match(`${result.stdout}${result.stderr}`, /TS2322/)
    assert.equal(readFileSync(join(root, 'dist/index.html'), 'utf8'), 'previous index')
    assert.equal(readFileSync(join(root, 'dist/runtime/unknown.txt'), 'utf8'), 'do not delete existing runtime files')
    assert.ok(!readdirSync(root).some((name) => /^\.tmp-(?:dist-before-build|build-incoming)-/.test(name)))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('Vite 构建失败不覆盖已有 dist，也不移动旧文件或留下替换目录', () => {
  const root = fixture()
  try {
    put(root, 'src/main.js', 'import "./missing-build-entry.js"')
    const result = run(root)
    assert.notEqual(result.status, 0)
    assert.match(`${result.stdout}${result.stderr}`, /Could not resolve "\.\/missing-build-entry\.js"/)
    assert.equal(readFileSync(join(root, 'dist/index.html'), 'utf8'), 'previous index')
    assert.equal(readFileSync(join(root, 'dist/runtime/unknown.txt'), 'utf8'), 'do not delete existing runtime files')
    assert.ok(!readdirSync(root).some((name) => /^\.tmp-(?:dist-before-build|build-incoming)-/.test(name)))
    assert.ok(!existsSync(join(root, 'release')), '失败构建不得创建发布归档目录')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('public 根目录或 generated 父目录的符号链接不能绕过公开筛选且不改现有 dist', () => {
  for (const linked of ['public', 'public/assets/generated']) {
    const root = fixture()
    try {
      const external = join(root, 'external')
      mkdirSync(external)
      rmSync(join(root, linked), { recursive: true })
      symlinkSync(external, join(root, linked))
      const result = run(root)
      assert.notEqual(result.status, 0)
      assert.match(`${result.stdout}${result.stderr}`, /符号链接|symbolic link/)
      assert.equal(readFileSync(join(root, 'dist/index.html'), 'utf8'), 'previous index')
    } finally { rmSync(root, { recursive: true, force: true }) }
  }
})
