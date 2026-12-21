/**
 * UI-Critic 设计系统归一 codemod(2026-10-19)
 *
 * 只改两类"节奏噪声"，不动布局结构与业务语义:
 * 1) 字号:微字(<10.5)抬到 10.5;奇数小数(11.7/13.3/16.5/20.9/26.5/29.6/34.6/43.2…)
 *    收回到最近的 0.5 档;保留 0.5 档与整数字号(它们是刻意调过的）。
 * 2) 间距:padding / padding-* / gap / row-gap / column-gap 的 px 值吸附到 4px 网格
 *    (v<6 → 4,其余 round(v/4)*4)。不改 width/height/top/left/font-size 之外的自由值。
 *
 * 用法:
 *   node scripts/ui-critic-normalize.mjs --dry   # 只统计
 *   node scripts/ui-critic-normalize.mjs         # 落盘(先写 .bak 备份)
 *   node scripts/ui-critic-normalize.mjs --revert
 */
import { readFileSync, writeFileSync, existsSync, unlinkSync } from 'node:fs'
import path from 'node:path'

const FILES = [
  'src/styles.css',
  'src/styles/stardew.css',
  'src/styles/game-ui.css',
  'src/styles/prototype-theme.css',
  'src/views/home.css',
  'src/views/practice.css',
  'src/views/growth.css',
  'src/views/shop.css',
  'src/views/skills.css',
  'src/views/calendar.css',
  'src/views/friends.css',
  'src/views/login.css',
  'src/views/onboarding.css',
  'src/views/settings.css',
  'src/components/characters/characters.css',
  'src/components/teacher/teacherRedesign.css',
  'src/components/admin/admin.css',
]

const SPACING_PROPS = /^(padding|padding-(top|right|bottom|left)|gap|row-gap|column-gap)$/

/* 只吸附"奇数噪声"(1/3/5/7/9/11/13/15/17/19/21/23),保留 2/6/10/14/18 这类
   已在全站成型、且与原型密度一致的偶数档——避免整体膨胀破坏 1:1 版式。 */
const snapSpace = (v) => (v % 2 !== 0 ? v + 1 : v)
const snapFont = (v) => {
  if (v < 10.5) return 10.5
  const half = Math.round(v * 2) / 2
  return half
}

function transform(css, stats) {
  return css.replace(/([a-zA-Z-]+)\s*:\s*([^;{}]+);/g, (whole, prop, value) => {
    let next = value
    if (SPACING_PROPS.test(prop)) {
      next = next.replace(/(-?\d*\.?\d+)px/g, (m, num) => {
        const v = parseFloat(num)
        if (!Number.isFinite(v) || v <= 0) return m
        const snapped = snapSpace(v)
        if (snapped !== v) stats.spacing[`${v}->${snapped}`] = (stats.spacing[`${v}->${snapped}`] || 0) + 1
        return `${snapped}px`
      })
    }
    if (prop === 'font-size') {
      next = next.replace(/(\d*\.?\d+)px/g, (m, num) => {
        const v = parseFloat(num)
        if (!Number.isFinite(v)) return m
        const snapped = snapFont(v)
        if (snapped !== v) stats.font[`${v}->${snapped}`] = (stats.font[`${v}->${snapped}`] || 0) + 1
        return `${Number.isInteger(snapped) ? snapped : snapped.toFixed(1)}px`
      })
    }
    return next === value ? whole : `${prop}: ${next};`
  })
}

const dry = process.argv.includes('--dry')
const revert = process.argv.includes('--revert')
const stats = { spacing: {}, font: {} }
let touched = 0

for (const rel of FILES) {
  const file = path.resolve(rel)
  if (!existsSync(file)) { console.log('skip(missing)', rel); continue }
  const bak = `${file}.uicritic.bak`
  if (revert) {
    if (existsSync(bak)) { writeFileSync(file, readFileSync(bak)); unlinkSync(bak); console.log('reverted', rel) }
    continue
  }
  const src = readFileSync(file, 'utf8')
  const before = { ...stats, spacing: { ...stats.spacing }, font: { ...stats.font } }
  const out = transform(src, stats)
  const changed = out !== src
  if (changed) touched++
  if (!dry && changed) {
    if (!existsSync(bak)) writeFileSync(bak, src)
    writeFileSync(file, out)
  }
  const sDelta = Object.keys(stats.spacing).length - Object.keys(before.spacing).length
  const fDelta = Object.keys(stats.font).length - Object.keys(before.font).length
  console.log(`${changed ? 'EDIT' : 'same'} ${rel}${sDelta || fDelta ? ` (spacing kinds +${sDelta}, font kinds +${fDelta})` : ''}`)
}

const sum = (o) => Object.values(o).reduce((a, b) => a + b, 0)
console.log(`\n文件改动: ${touched}/${FILES.length}${dry ? '(dry-run 未落盘)' : ''}`)
console.log(`间距吸附: ${sum(stats.spacing)} 处`, Object.entries(stats.spacing).sort((a, b) => b[1] - a[1]).slice(0, 12))
console.log(`字号归一: ${sum(stats.font)} 处`, Object.entries(stats.font).sort((a, b) => b[1] - a[1]).slice(0, 12))
