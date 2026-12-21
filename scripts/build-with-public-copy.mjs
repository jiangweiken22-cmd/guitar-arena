#!/usr/bin/env node
import { execFileSync } from 'node:child_process'
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isRedistributableGeneratedAsset, isRedistributablePublicAsset, PUBLIC_ROOT_ASSETS } from './release-public-assets.mjs'

const root = process.cwd()
const scriptRoot = path.dirname(fileURLToPath(import.meta.url))
const stage = mkdtempSync(path.join(tmpdir(), 'tingxian-build-'))
const stageDist = path.join(stage, 'dist')
const stagePublic = path.join(stage, 'public')
const localTool = (name) => realpathSync(path.join(root, 'node_modules', name))
const run = (script, args, label, cwd = root, env = process.env) => {
  console.log(`▶ ${label}`)
  execFileSync(process.execPath, [script, ...args], { stdio: 'inherit', cwd, env })
}
const assertRegularFile = (file) => {
  if (!lstatSync(file).isFile()) throw new Error(`构建素材必须是原始普通文件，不能使用符号链接:${file}`)
}
const assertDirectory = (directory) => {
  const stat = lstatSync(directory)
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`公开素材目录不能是符号链接:${directory}`)
}
const copyOriginal = (source, target) => {
  assertRegularFile(source)
  mkdirSync(path.dirname(target), { recursive: true })
  cpSync(source, target, { force: false, errorOnExist: true })
  execFileSync('cmp', ['-s', source, target], { stdio: 'ignore' })
}

console.log(`▶ staging: ${stage}`)
try {
  run(localTool('typescript/bin/tsc'), ['-b', 'tsconfig.json'], 'tsc -b tsconfig.json')
  mkdirSync(stagePublic)
  for (const directory of ['public', 'public/assets', 'public/assets/generated']) assertDirectory(path.join(root, directory))
  for (const name of PUBLIC_ROOT_ASSETS) {
    copyOriginal(path.join(root, 'public', name), path.join(stagePublic, name))
  }
  const publicAssetsDir = path.join(root, 'public/assets')
  let copiedPublicAssets = 0
  for (const name of readdirSync(publicAssetsDir).sort()) {
    const srcFile = path.join(publicAssetsDir, name)
    if (!isRedistributablePublicAsset(name) || !lstatSync(srcFile).isFile()) continue
    copyOriginal(srcFile, path.join(stagePublic, 'assets', name))
    copiedPublicAssets += 1
  }
  const generated = path.join(root, 'public/assets/generated')
  let copied = 0
  for (const name of readdirSync(generated).sort()) {
    if (!isRedistributableGeneratedAsset(name) || !lstatSync(path.join(generated, name)).isFile()) continue
    copyOriginal(path.join(generated, name), path.join(stagePublic, 'assets/generated', name))
    copied += 1
  }
  console.log(`▶ 审核公开素材: generated ${copied} 张, spirit/brand ${copiedPublicAssets} 张，原始字节已校验`)
  run(localTool('vite/bin/vite.js'), ['build', '--config', path.join(root, 'vite.config.ts'), '--outDir', stageDist, '--emptyOutDir'], 'vite build (copyPublicDir: false)', root, {
    ...process.env,
    TINGXIAN_BUILD_PUBLIC_DIR: stagePublic,
  })
  if (!existsSync(path.join(stageDist, 'index.html'))) throw new Error('构建失败：staging/dist/index.html 不存在')
  for (const name of PUBLIC_ROOT_ASSETS) copyOriginal(path.join(stagePublic, name), path.join(stageDist, name))
  const selectedPublicAssets = path.join(stagePublic, 'assets')
  if (existsSync(selectedPublicAssets)) {
    for (const name of readdirSync(selectedPublicAssets).sort()) {
      const f = path.join(selectedPublicAssets, name)
      if (isRedistributablePublicAsset(name) && lstatSync(f).isFile()) {
        copyOriginal(f, path.join(stageDist, 'assets', name))
      }
    }
  }
  const selected = path.join(stagePublic, 'assets/generated')
  if (existsSync(selected)) {
    for (const name of readdirSync(selected).sort()) copyOriginal(path.join(selected, name), path.join(stageDist, 'assets/generated', name))
  }
  run(path.join(scriptRoot, 'sanitize-dist.mjs'), [], 'sanitize-dist', stage)
  const incoming = mkdtempSync(path.join(root, '.tmp-build-incoming-'))
  try {
    rmSync(incoming, { recursive: true, force: true })
    cpSync(stageDist, incoming, { recursive: true, force: false, errorOnExist: true })
    const dist = path.join(root, 'dist')
    let backup
    if (existsSync(dist)) {
      backup = mkdtempSync(path.join(root, '.tmp-dist-before-build-'))
      rmSync(backup, { recursive: true })
      renameSync(dist, backup)
      console.log(`▶ 上次 dist 原样保留: ${backup}`)
    }
    try {
      renameSync(incoming, dist)
    } catch (error) {
      if (backup && !existsSync(dist)) renameSync(backup, dist)
      throw error
    }
  } finally {
    rmSync(incoming, { recursive: true, force: true })
  }
  console.log('构建完成：dist 已安全替换；未改动 public 或创建发布归档。')
} finally {
  rmSync(stage, { recursive: true, force: true })
}
