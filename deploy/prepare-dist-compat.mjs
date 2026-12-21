#!/usr/bin/env node
// Keep only one previous generation of public, fingerprinted build dependencies.
import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const STATE = 'deploy-assets.json'
const sha = (bytes) => createHash('sha256').update(bytes).digest('hex')
const allowed = (name) => /^(?:assets\/[A-Za-z0-9][A-Za-z0-9_-]*-[A-Za-z0-9_-]{8}\.(?:js|css)|assets\/nunito-(?:cyrillic-ext|cyrillic|vietnamese|latin-ext|latin)-(?:700|800|900)-normal-[A-Za-z0-9_-]{8}\.woff2?|workbox-[a-f0-9]{8}\.js)$/.test(name)
  && !/(?:^|[-_/])(?:private|demo|comics?)(?:[-_.\/]|$)/i.test(name)

function file(root, name) {
  const parts = name.split('/')
  let target = root
  if (!lstatSync(root).isDirectory() || lstatSync(root).isSymbolicLink()) throw new Error('Unsafe dist root')
  for (let index = 0; index < parts.length; index++) {
    target = join(target, parts[index])
    const entry = lstatSync(target)
    if (entry.isSymbolicLink() || (index < parts.length - 1 ? !entry.isDirectory() : !entry.isFile())) throw new Error(`Unsafe build asset: ${name}`)
  }
  return target
}

function entries(value, withBytes = false) {
  if (!Array.isArray(value)) throw new Error('Invalid asset inventory')
  const seen = new Set()
  return value.map((entry) => {
    if (!entry || !allowed(entry.path) || !/^[a-f0-9]{64}$/.test(entry.sha256) || seen.has(entry.path)) throw new Error('Invalid asset inventory entry')
    seen.add(entry.path)
    if (withBytes) {
      if (typeof entry.bytes !== 'string') throw new Error('Missing asset bytes')
      const bytes = Buffer.from(entry.bytes, 'base64')
      if (bytes.toString('base64') !== entry.bytes || sha(bytes) !== entry.sha256) throw new Error(`Asset checksum mismatch: ${entry.path}`)
    }
    return entry
  }).sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0)
}
const inventory = (list) => entries(list).map(({ path, sha256 }) => ({ path, sha256 }))
const signature = (list) => sha(JSON.stringify(inventory(list)))

// Read Vite's quoted imports/mapDeps and CSS URLs without evaluating build code.
// Seed existing generations separately so repairing metadata cannot mix history.
function referencedAssets(root, seeds) {
  if (!existsSync(root)) return []
  if (!existsSync(join(root, 'index.html'))) throw new Error('Existing dist has no index.html')
  const selected = new Map()
  const add = (name) => {
    if (!allowed(name) || selected.has(name)) return
    const bytes = readFileSync(file(root, name))
    selected.set(name, { path: name, sha256: sha(bytes) })
    if (/\.(?:js|css)$/.test(name)) addReferences(bytes.toString('utf8').replace(/url\(\s*([^'"\s)]+)\s*\)/g, 'url("$1")'), name.startsWith('assets/') ? 'assets/' : '')
  }
  const addReferences = (text, base = '') => {
    for (const match of text.matchAll(/["'`]([^"'`\s]+)["'`]/g)) {
      let name = match[1]
      if (name.startsWith('/')) name = name.slice(1)
      else if (!name.startsWith('assets/')) name = base + name.replace(/^\.\//, '')
      if (/^workbox-[a-f0-9]{8}$/.test(name)) name += '.js'
      add(name)
    }
  }
  if (seeds) for (const entry of seeds) add(entry.path)
  else {
    addReferences(readFileSync(file(root, 'index.html'), 'utf8'))
    if (existsSync(join(root, 'sw.js'))) addReferences(readFileSync(file(root, 'sw.js'), 'utf8'))
  }
  if (!selected.size) throw new Error('No supported fingerprinted entry assets')
  return inventory([...selected.values()])
}

function candidates(root) {
  return [
    ...readdirSync(root),
    ...(existsSync(join(root, 'assets')) ? readdirSync(fileDirectory(root, 'assets')).map((name) => `assets/${name}`) : []),
  ].filter(allowed)
}

function snapshot(root) {
  let current = [], previous = []
  if (existsSync(join(root, STATE))) {
    const state = JSON.parse(readFileSync(file(root, STATE), 'utf8'))
    if (state.version !== 1) throw new Error('Unsupported asset inventory')
    current = inventory(state.current)
    previous = inventory(state.previous)
    if (state.signature !== signature(current)) throw new Error('Invalid generation signature')
  } else current = referencedAssets(root)
  const bytesFor = (list) => list.map((entry) => {
    const bytes = readFileSync(file(root, entry.path))
    if (sha(bytes) !== entry.sha256) throw new Error(`Deployed asset checksum mismatch: ${entry.path}`)
    return { ...entry, bytes: bytes.toString('base64') }
  })
  // Validate original signed bytes first, then repair legacy incomplete inventories
  // from each generation's own JS/CSS seeds (including previous lazy dependencies).
  bytesFor(current)
  bytesFor(previous)
  if (current.length) current = referencedAssets(root, current)
  if (previous.length) previous = referencedAssets(root, previous)
  return { version: 1, current: bytesFor(current), previous: bytesFor(previous) }
}

function merge(root, old) {
  if (old.version !== 1) throw new Error('Unsupported snapshot')
  const oldCurrent = entries(old.current, true)
  const oldPrevious = entries(old.previous, true)
  if (existsSync(join(root, STATE))) throw new Error('Use a freshly extracted release stage')
  referencedAssets(root) // Fail closed on missing current transitive dependencies.
  // Every approved file in the clean archive belongs to current, even if a new
  // bundler reference format is not recognized. Never prune current archive files.
  const current = inventory(candidates(root).map((path) => ({ path, sha256: sha(readFileSync(file(root, path))) })))
  const previous = signature(current) === signature(oldCurrent) ? oldPrevious : oldCurrent
  const retained = new Map(current.map((entry) => [entry.path, entry.sha256]))
  const writes = []
  for (const entry of previous) {
    if (retained.has(entry.path) && retained.get(entry.path) !== entry.sha256) throw new Error(`Immutable asset collision: ${entry.path}`)
    const target = join(root, entry.path)
    if (existsSync(target)) {
      if (sha(readFileSync(file(root, entry.path))) !== entry.sha256) throw new Error(`Immutable asset collision: ${entry.path}`)
    } else writes.push(entry)
    retained.set(entry.path, entry.sha256)
  }
  // Archive and deployed source stay read-only; only add approved previous files.
  for (const entry of writes) writeFileSync(join(root, entry.path), Buffer.from(entry.bytes, 'base64'), { flag: 'wx' })
  writeFileSync(join(root, STATE), JSON.stringify({ version: 1, signature: signature(current), current, previous: inventory(previous) }) + '\n', { flag: 'wx' })
  return { current: current.length, previous: previous.length }
}

function fileDirectory(root, name) {
  const target = join(root, name)
  const entry = lstatSync(target)
  if (entry.isSymbolicLink() || !entry.isDirectory()) throw new Error(`Unsafe build directory: ${name}`)
  return target
}

try {
  const [mode, directory] = process.argv.slice(2)
  if (!directory || !['snapshot', 'merge'].includes(mode)) throw new Error('Usage: prepare-dist-compat.mjs snapshot|merge DIST')
  const root = resolve(directory)
  console.log(JSON.stringify(mode === 'snapshot' ? snapshot(root) : merge(root, JSON.parse(readFileSync(0, 'utf8')))))
} catch (error) {
  console.error(`Build asset compatibility: ${error.message}`)
  process.exitCode = 1
}
