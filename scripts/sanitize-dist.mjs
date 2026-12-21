#!/usr/bin/env node
import fs from 'node:fs'
import path from 'node:path'
import { removePrivateGeneratedAssets } from './private-generated-assets.mjs'
import { removeRetiredComicAssets } from './retired-comic-assets.mjs'

const dist = path.resolve('dist')
if (!fs.existsSync(path.join(dist, 'index.html'))) {
  console.error('dist/ 不存在，请先运行 npm run build')
  process.exit(1)
}

const generated = path.join(dist, 'assets/generated')
if (fs.existsSync(generated)) removePrivateGeneratedAssets(dist, fs, path)
removeRetiredComicAssets(dist, fs, path)
