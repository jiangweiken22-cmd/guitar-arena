/**
 * UI-Critic token 归一（主控层）：把自定义属性（token）里的随手值吸到全站档位，
 * 并把 `var(--token, <fallback>)` 的兜底值同步成与 token 一致（避免"兜底比 token 更浅/更圆"）。
 *
 * 只碰两类：
 * 1) 名称含 radius / -r-(sm|md|lg) / shadow 的自定义属性定义；
 * 2) 任意位置 `var(--*radius*|*shadow*, <兜底>)` 的兜底字面量。
 * 不碰布局、颜色、字号 token 以外的东西。
 *
 * 用法: node scripts/ui-critic-tokens.mjs [--dry]
 */
import { readFileSync, writeFileSync, existsSync } from 'node:fs'
import { globSync } from 'node:fs'
import path from 'node:path'

const RAD = [4, 6, 8, 10, 12, 14, 16, 18, 20, 24, 28, 32, 999]
// 阴影：y / x / blur / spread 与 alpha 档位（0 与负 y 属结构语义，保留）
const OFFSET = [0, 1, 2, 3, 4, 6, 8, 12, 16, 24]
const BLUR = [8, 12, 16, 20, 24, 30, 40, 48, 64, 80, 100] // blur=0 属硬边结构，下面单独保留
const ALPHA = [0, 0.04, 0.06, 0.08, 0.10, 0.12, 0.14, 0.18, 0.22, 0.26, 0.30, 0.35]

// 平局向下（与子代理批次口径一致）
const nearest = (v, ladder) => {
  let best = ladder[0], bd = Math.abs(v - best)
  for (const c of ladder.slice(1)) {
    const d = Math.abs(v - c)
    if (d < bd - 1e-9 || (Math.abs(d - bd) < 1e-9 && c < best)) { best = c; bd = d }
  }
  return best
}

const fmt = (v) => (Number.isInteger(v) ? String(v) : v.toFixed(2).replace(/0$/, ''))

function normRadiusVal(val) {
  return val.replace(/(\d*\.?\d+)px/g, (m, n) => `${fmt(nearest(parseFloat(n), RAD))}px`)
}

// 阴影数值按位置归一：每个「a b c [d]」四元组里 a/b→OFFSET、c→BLUR、d→OFFSET
function normShadowLayers(val) {
  // 首段允许无单位 0（CSS 合法写法 `0 10px 28px`），第二/三段必须带 px，第四段(扩散)可选
  return val.replace(/(-?\d*\.?\d+)(?:px)?\s+(-?\d*\.?\d+)px\s+(\d*\.?\d+)px(?:\s+(-?\d*\.?\d+)px)?/g, (m, a, b, c, d) => {
    const unitA = /px$/.test(m.split(/\s+/)[0]) ? 'px' : ''
    const na = parseFloat(a) < 0 ? a + unitA : nearest(parseFloat(a), OFFSET) + unitA
    const nb = parseFloat(b) < 0 ? b : String(nearest(parseFloat(b), OFFSET))
    const nc = parseFloat(c) === 0 ? '0' : String(nearest(parseFloat(c), BLUR))
    const nd = d === undefined ? '' : ` ${nearest(parseFloat(d), OFFSET)}`
    return `${na} ${nb}px ${nc}px${nd}`
  })
}

function normShadowAlpha(val) {
  return val.replace(/rgba\(([^)]*)\)/g, (m, inner) => {
    const parts = inner.split(',').map((s) => s.trim())
    if (parts.length < 4) return m
    const a = parseFloat(parts[3])
    if (!Number.isFinite(a)) return m
    const na = nearest(a, ALPHA)
    // 保留原始小数写法风格（.06 / 0.06 由原串是否以 0 开头决定）
    const raw = parts[3]
    const txt = raw.startsWith('.') ? String(na).replace(/^0/, '') : String(na)
    return `rgba(${parts[0]}, ${parts[1]}, ${parts[2]}, ${txt})`
  })
}

const files = [...globSync('src/**/*.css'), 'src/styles.css'].filter((f, i, a) => a.indexOf(f) === i && existsSync(f))
const dry = process.argv.includes('--dry')
let changed = 0, edits = 0
const log = []

for (const rel of files) {
  const src = readFileSync(rel, 'utf8')
  const lines = src.split('\n')
  let touched = false
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    const def = line.match(/^(\s*)(--[A-Za-z0-9-]+)(\s*:\s*)([^;]+)(;)/)
    if (def) {
      const [, ind, name, sep, val, semi] = def
      const isRadius = /radius|(^|-)-r-(sm|md|lg)$/.test(name)
      const isShadow = /shadow|lift$/.test(name)
      if (isRadius && /px/.test(val)) {
        const nv = normRadiusVal(val)
        if (nv !== val) { lines[i] = `${ind}${name}${sep}${nv}${semi}`; log.push(`${rel}:${i + 1} ${name}: ${val.trim()} → ${nv.trim()}`); edits++; touched = true }
        continue
      }
      if (isShadow) {
        let nv = normShadowLayers(val); nv = normShadowAlpha(nv)
        if (nv !== val) { lines[i] = `${ind}${name}${sep}${nv}${semi}`; log.push(`${rel}:${i + 1} ${name}: ${val.trim()} → ${nv.trim()}`); edits++; touched = true }
        continue
      }
    }
    // var(--*radius*|*shadow*, <fallback>) 兜底同步
    const fb = line.match(/var\(\s*(--[A-Za-z0-9-]*(?:radius|shadow|shadow-lift)[A-Za-z0-9-]*)\s*,\s*([^()]*(?:\([^()]*\))?[^()]*)\)/)
    if (fb) {
      const name = fb[1], val = fb[2]
      if (!/\dpx/.test(val)) continue
      const isRadius = /radius/.test(name)
      let nv = isRadius ? normRadiusVal(val) : normShadowAlpha(normShadowLayers(val))
      if (nv !== val) {
        lines[i] = line.replace(`var(${name}, ${val})`, `var(${name}, ${nv})`)
        if (lines[i] === line) lines[i] = line.replace(new RegExp(`var\\(\\s*${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*,\\s*${val.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*\\)`), `var(${name}, ${nv})`)
        log.push(`${rel}:${i + 1} fallback ${name}: ${val.trim()} → ${nv.trim()}`); edits++; touched = true
      }
    }
  }
  if (touched) {
    changed++
    if (!dry) writeFileSync(rel, lines.join('\n'))
  }
}

console.log(log.join('\n'))
console.log(`\n${dry ? '[dry-run] ' : ''}文件 ${changed} 个，改动 ${edits} 条`)
