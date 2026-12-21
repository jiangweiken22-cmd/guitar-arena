import assert from 'node:assert/strict'
import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { createServer } from 'node:http'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, extname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const helper = fileURLToPath(new URL('../deploy/prepare-dist-compat.mjs', import.meta.url))
const sha = (value) => createHash('sha256').update(value).digest('hex')
const run = (mode, root, input) => spawnSync(process.execPath, [helper, mode, root], { input: input && JSON.stringify(input), encoding: 'utf8' })
const snapshot = (root) => {
  const result = run('snapshot', root)
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(result.stdout)
}
const merge = (root, old) => {
  const result = run('merge', root, old)
  assert.equal(result.status, 0, result.stderr)
  return JSON.parse(readFileSync(join(root, 'deploy-assets.json')))
}
const put = (root, name, value) => { mkdirSync(dirname(join(root, name)), { recursive: true }); writeFileSync(join(root, name), value) }
function build(root, generation) {
  const hash = generation.repeat(8)
  const paths = [`assets/index-${hash}.js`, `assets/AdminApp-${hash}.js`, `assets/index-${hash}.css`,
    `assets/nunito-latin-700-normal-${hash}.woff`, `assets/nunito-latin-700-normal-${hash}.woff2`, `workbox-${hash}.js`]
  put(root, 'index.html', `<script type="module" src="/${paths[0]}"></script><link href="/${paths[2]}" rel="stylesheet">`)
  put(root, 'sw.js', `define(["./workbox-${hash}"],()=>{precacheAndRoute([{url:"${paths[0]}"},{url:"${paths[1]}"},{url:"${paths[2]}"},{url:"${paths[4]}"}])})`)
  for (const name of paths) put(root, name, `generation ${generation}: ${name}`)
  put(root, paths[2], `@font-face{src:url("./nunito-latin-700-normal-${hash}.woff2")}@font-face{src:url(nunito-latin-700-normal-${hash}.woff)}`)
  return paths
}
function archiveStage(root, generation, label = generation) {
  const source = join(root, `source-${label}`)
  const paths = build(source, generation)
  const archive = join(root, `${label}.tar.gz`)
  execFileSync('tar', ['-czf', archive, '-C', source, '.'])
  const stage = join(root, `stage-${label}`)
  mkdirSync(stage)
  execFileSync('tar', ['-xzf', archive, '-C', stage])
  return { source, archive, stage, paths }
}

function viteBuild(root, generation) {
  const paths = build(root, generation)
  const hash = generation.repeat(8)
  paths.push(`assets/AdminApp-${hash}.css`, `assets/shared-${hash}.js`, `assets/extra-${hash}.css`)
  // Actual Vite mapDeps uses root-relative assets strings while import() is
  // relative to its containing JS file. Admin is intentionally absent from SW.
  put(root, 'sw.js', `define(["./workbox-${hash}"],()=>{precacheAndRoute([{url:"${paths[0]}"},{url:"${paths[2]}"}])})`)
  put(root, paths[0], `const __vite__mapDeps=(i,m=__vite__mapDeps,d=(m.f||(m.f=["${paths[1]}","${paths[6]}"])))=>i.map(i=>d[i]);import("./AdminApp-${hash}.js");`)
  put(root, paths[1], `import "./shared-${hash}.js"; export const rootPath="/${paths[6]}";`)
  put(root, paths[7], `export {x} from "./index-${hash}.js"; export const extra="${paths[8]}";`)
  put(root, paths[6], `@import "./extra-${hash}.css";@font-face{src:url(/${paths[4]})}`)
  put(root, paths[8], `.extra{color:orange}`)
  return paths
}

test('Vite懒加载JS/mapDeps/CSS递归且不依赖SW；当前归档散落指纹文件不被删除', () => {
  const root = mkdtempSync(join(tmpdir(), 'tingxian-asset-vite-'))
  try {
    const old = join(root, 'old'), next = join(root, 'next')
    const oldPaths = viteBuild(old, 'a'), currentPaths = viteBuild(next, 'b')
    const orphan = 'assets/unreferenced-bbbbbbbb.js'
    put(next, orphan, 'current archive owns this even without a recognized reference')
    assert.deepEqual(snapshot(old).current.map((entry) => entry.path).sort(), oldPaths.sort())
    const state = merge(next, snapshot(old))
    assert.deepEqual(state.current.map((entry) => entry.path).sort(), [...currentPaths, orphan].sort())
    assert.deepEqual(state.previous.map((entry) => entry.path).sort(), oldPaths)
    assert.equal(readFileSync(join(next, orphan), 'utf8'), 'current archive owns this even without a recognized reference')
    rmSync(join(old, oldPaths.find((path) => path.includes('AdminApp-') && path.endsWith('.css'))))
    assert.notEqual(run('snapshot', old).status, 0, 'missing lazy CSS must fail closed')
    const broken = join(root, 'broken'); viteBuild(broken, 'c')
    rmSync(join(broken, 'assets/shared-cccccccc.js'))
    assert.notEqual(run('merge', broken, snapshot(join(root, 'absent'))).status, 0)
    assert.ok(!existsSync(join(broken, 'deploy-assets.json')))
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('合法v1清单遗漏的current和previous懒加载图均从各自种子修复，不能混代或绕过旧签名校验', () => {
  const root = mkdtempSync(join(tmpdir(), 'tingxian-asset-repair-'))
  try {
    const deployed = join(root, 'deployed'), previous = join(root, 'previous')
    const currentPaths = viteBuild(deployed, 'b'), previousPaths = viteBuild(previous, 'a')
    for (const path of previousPaths) put(deployed, path, readFileSync(join(previous, path)))
    const incomplete = (paths) => paths.filter((path) => !/(?:AdminApp|shared|extra)-/.test(path))
      .map((path) => ({ path, sha256: sha(readFileSync(join(deployed, path))) }))
      .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
    const current = incomplete(currentPaths), previousEntries = incomplete(previousPaths)
    const metadata = JSON.stringify({ version: 1, signature: sha(JSON.stringify(current)), current, previous: previousEntries })
    put(deployed, 'deploy-assets.json', metadata)
    const repaired = snapshot(deployed)
    assert.deepEqual(repaired.current.map((entry) => entry.path).sort(), currentPaths.sort())
    assert.deepEqual(repaired.previous.map((entry) => entry.path).sort(), previousPaths.sort())
    assert.equal(readFileSync(join(deployed, 'deploy-assets.json'), 'utf8'), metadata, 'snapshot is read-only')
    const repeated = join(root, 'repeat'); viteBuild(repeated, 'b')
    assert.deepEqual(merge(repeated, repaired).previous.map((entry) => entry.path).sort(), previousPaths)
    const damaged = JSON.parse(metadata); damaged.signature = '0'.repeat(64)
    put(deployed, 'deploy-assets.json', JSON.stringify(damaged))
    assert.notEqual(run('snapshot', deployed).status, 0, 'repair must validate original inventory signature first')
    put(deployed, 'deploy-assets.json', metadata)
    rmSync(join(deployed, 'assets/AdminApp-aaaaaaaa.js'))
    assert.notEqual(run('snapshot', deployed).status, 0, 'unrestored previous lazy JS must stop deployment')
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('真实归档 A→B→C、同包重发、回滚最多保留两代，旧资源 HTTP 字节/MIME 正确且过期资源404', async () => {
  const root = mkdtempSync(join(tmpdir(), 'tingxian-asset-generations-'))
  let server
  try {
    const a = archiveStage(root, 'a'), b = archiveStage(root, 'b'), c = archiveStage(root, 'c')
    const aHtml = readFileSync(join(a.stage, 'index.html'))
    const archiveHash = sha(readFileSync(b.archive))
    const old = snapshot(a.stage)
    assert.equal(old.current.length, 6, 'legacy SW lazy chunk and CSS woff dependency must be included')
    merge(b.stage, old)
    assert.equal(sha(readFileSync(b.archive)), archiveHash, 'archive stays unchanged')
    assert.deepEqual(readFileSync(join(a.stage, 'index.html')), aHtml, 'deployed source stays read-only')
    assert.deepEqual(readFileSync(join(b.stage, 'index.html')), readFileSync(join(b.source, 'index.html')))
    assert.deepEqual(readFileSync(join(b.stage, 'sw.js')), readFileSync(join(b.source, 'sw.js')))
    const state = merge(c.stage, snapshot(b.stage))
    assert.deepEqual(state.current.map((entry) => entry.path).sort(), c.paths.sort())
    assert.deepEqual(state.previous.map((entry) => entry.path).sort(), b.paths.sort())
    assert.ok(a.paths.every((path) => !existsSync(join(c.stage, path))))
    const repeat = archiveStage(root, 'c', 'c-repeat')
    assert.deepEqual(merge(repeat.stage, snapshot(c.stage)).previous, state.previous, 'same archive preserves previous')
    const rollback = archiveStage(root, 'b', 'rollback-b')
    const rollbackState = merge(rollback.stage, snapshot(c.stage))
    assert.deepEqual(rollbackState.current.map((entry) => entry.path).sort(), b.paths)
    assert.deepEqual(rollbackState.previous.map((entry) => entry.path).sort(), c.paths)
    assert.deepEqual(readFileSync(join(rollback.stage, 'sw.js')), readFileSync(join(b.source, 'sw.js')))
    const types = { '.js': 'application/javascript', '.css': 'text/css', '.woff': 'font/woff', '.woff2': 'font/woff2' }
    server = createServer((req, res) => {
      const path = new URL(req.url, 'http://localhost').pathname.slice(1)
      if (!/^(?:assets\/)?[A-Za-z0-9_.-]+$/.test(path) || !existsSync(join(c.stage, path))) { res.writeHead(404); res.end(); return }
      res.writeHead(200, { 'content-type': types[extname(path)] ?? 'text/html' }); res.end(readFileSync(join(c.stage, path)))
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    for (const path of b.paths) {
      const response = await fetch(`http://127.0.0.1:${server.address().port}/${path}`)
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('content-type'), types[extname(path)])
      assert.equal(sha(Buffer.from(await response.arrayBuffer())), sha(readFileSync(join(b.source, path))))
    }
    for (const path of a.paths) assert.equal((await fetch(`http://127.0.0.1:${server.address().port}/${path}`)).status, 404)
  } finally { if (server) await new Promise((resolve) => server.close(resolve)); rmSync(root, { recursive: true, force: true }) }
})

test('首次部署不需要旧dist；bootstrap只选入口/预缓存/CSS依赖，排除旧入口、生成图、漫画、私有与Finder副本', () => {
  const root = mkdtempSync(join(tmpdir(), 'tingxian-asset-boundary-'))
  try {
    const old = archiveStage(root, 'a'), next = archiveStage(root, 'b')
    const excluded = ['assets/generated/private-aaaaaaaa.js', 'assets/demo/comic-aaaaaaaa.js', 'assets/private-aaaaaaaa.js', 'assets/comic-aaaaaaaa.js',
      'assets/unused-aaaaaaaa.js', 'assets/index-aaaaaaaa 2.js', 'assets/font-aaaaaaaa.woff2', 'secret.db', 'manifest.webmanifest']
    for (const path of excluded) put(old.stage, path, 'must not copy')
    put(old.stage, 'index.html', readFileSync(join(old.stage, 'index.html'), 'utf8') + excluded.map((path) => `<a href="/${path}">x</a>`).join(''))
    const data = snapshot(old.stage)
    assert.equal(data.current.length, 7, 'only direct referenced public JS unused is eligible; other excluded names are not')
    // Unreferenced fingerprinted files are not current-generation inventory.
    put(old.stage, 'assets/orphan-aaaaaaaa.js', 'not referenced')
    merge(next.stage, snapshot(old.stage))
    for (const path of excluded.filter((path) => path !== 'assets/unused-aaaaaaaa.js')) assert.ok(!existsSync(join(next.stage, path)), path)
    assert.ok(!existsSync(join(next.stage, 'assets/orphan-aaaaaaaa.js')))
    const fresh = archiveStage(root, 'c')
    assert.deepEqual(merge(fresh.stage, snapshot(join(root, 'missing'))).previous, [])
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('损坏清单、路径逃逸、缺失/变更文件和父级符号链接在写stage之前失败', () => {
  const root = mkdtempSync(join(tmpdir(), 'tingxian-asset-integrity-'))
  try {
    const old = archiveStage(root, 'a'), next = archiveStage(root, 'b')
    const valid = snapshot(old.stage)
    for (const mutation of [
      (value) => { value.current[0].path = '../secret.js' },
      (value) => { value.current[0].bytes = 'Y29ycnVwdA==' },
      (value) => { value.current.push(value.current[0]) },
      (value) => { value.version = 2 },
    ]) {
      const copy = structuredClone(valid); mutation(copy)
      assert.notEqual(run('merge', next.stage, copy).status, 0)
      assert.ok(!existsSync(join(next.stage, 'deploy-assets.json')))
      assert.ok(old.paths.every((path) => !existsSync(join(next.stage, path))))
    }
    merge(old.stage, { version: 1, current: [], previous: [] })
    put(old.stage, old.paths[0], 'tampered')
    assert.notEqual(run('snapshot', old.stage).status, 0)
    const link = join(root, 'linked'); mkdirSync(link); put(link, 'index.html', readFileSync(join(old.source, 'index.html')))
    symlinkSync(join(old.source, 'assets'), join(link, 'assets'))
    assert.notEqual(run('snapshot', link).status, 0)
    const damaged = archiveStage(root, 'c'); merge(damaged.stage, valid)
    const state = JSON.parse(readFileSync(join(damaged.stage, 'deploy-assets.json'))); state.signature = '0'.repeat(64)
    put(damaged.stage, 'deploy-assets.json', JSON.stringify(state))
    assert.notEqual(run('snapshot', damaged.stage).status, 0)
    rmSync(join(old.source, old.paths[1]))
    assert.notEqual(run('snapshot', old.source).status, 0)
  } finally { rmSync(root, { recursive: true, force: true }) }
})

test('immutable同路径不同字节拒绝合并；部署只从同包stage同步，保留延迟更新/删除及旧包回滚入口', () => {
  const root = mkdtempSync(join(tmpdir(), 'tingxian-asset-collision-'))
  try {
    const old = archiveStage(root, 'a'), next = archiveStage(root, 'a', 'collision')
    put(next.stage, next.paths[0], 'different bytes under immutable URL')
    assert.notEqual(run('merge', next.stage, snapshot(old.stage)).status, 0)
    assert.ok(!existsSync(join(next.stage, 'deploy-assets.json')))
    const deploy = readFileSync(new URL('../deploy/deploy.sh', import.meta.url), 'utf8')
    assert.match(deploy, /BASH_SOURCE\[0\].*prepare-dist-compat\.mjs/)
    assert.ok(deploy.indexOf('node "$DEPLOY_HELPER" merge') < deploy.indexOf('rsync -az --delay-updates --delete-delay'))
    assert.match(deploy, /node --input-type=module - snapshot/)
    assert.match(deploy, /--delay-updates --delete-delay "\$RELEASE_SOURCE\/dist\//)
    assert.doesNotMatch(deploy, /rsync[^\n]*--delete[^\n]*(?:\/data\/|\/media\/|\/backups\/)/)
    execFileSync('bash', ['-n', fileURLToPath(new URL('../deploy/deploy.sh', import.meta.url))])
  } finally { rmSync(root, { recursive: true, force: true }) }
})
