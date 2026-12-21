/**
 * SceneSpec 校验与确定性 SVG 渲染（规格 §3.2 / §2.4 / P7「Kimi 输出安全」）。
 *
 * - 纯函数、零 I/O、零依赖。
 * - validateSceneSpec：把 Kimi 返回的宽松 JSON 规范化成 SceneSpec，可修复的
 *   （大小写、首尾空白、十六进制颜色大小写）做规范化，不可修复的进入 errors。
 * - renderSceneSpecSvg：同一 spec 两次调用输出逐字节相同（不使用 Date.now /
 *   Math.random / 随机 hash；一切变化都来自 spec 内容的确定性函数）。
 * - 产物只使用 svg-sanitize.mjs 白名单内的元素与属性，天然可通过白名单解析。
 */

const POSES = ['idle', 'playing', 'happy', 'surprised', 'celebrate', 'sad']
const BODY_SHAPES = ['humanoid', 'animal', 'cloud', 'round']

const LIMITS = {
  style: 40,
  name: 40,
  species: 30,
  bodyShape: 30,
  face: 80,
  hair: 60,
  clothing: 60,
  guitar: 80,
  pose: 20,
  background: 60,
  promptVersion: 40,
  prop: 40,
  propsMax: 12,
  paletteMin: 2,
  paletteMax: 8,
}

const COLOR_RE = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/

// ---------------------------------------------------------------------------
// 校验
// ---------------------------------------------------------------------------

export function validateSceneSpec(input) {
  const errors = []
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    return { ok: false, errors: ['SceneSpec 必须是一个对象'] }
  }

  const readString = (label, value, max, { lower = false } = {}) => {
    if (typeof value !== 'string') {
      errors.push(`缺少必填字段 ${label}（应为字符串）`)
      return ''
    }
    let v = value.trim()
    if (lower) v = v.toLowerCase()
    if (v === '') {
      errors.push(`字段 ${label} 不能为空`)
      return v
    }
    const len = [...v].length
    if (len > max) errors.push(`字段 ${label} 超长（最多 ${max} 字符，当前 ${len} 字符）`)
    return v
  }

  const style = readString('style', input.style, LIMITS.style, { lower: true })

  let palette = []
  if (!Array.isArray(input.palette)) {
    errors.push('palette 必须是 #rgb/#rrggbb 颜色数组')
  } else {
    if (input.palette.length < LIMITS.paletteMin || input.palette.length > LIMITS.paletteMax) {
      errors.push(`palette 需要 ${LIMITS.paletteMin}–${LIMITS.paletteMax} 个颜色，当前 ${input.palette.length} 个`)
    }
    palette = input.palette.map((c, idx) => {
      if (typeof c !== 'string') {
        errors.push(`palette[${idx}] 必须是字符串`)
        return '#000000'
      }
      const v = c.trim().toLowerCase()
      if (!COLOR_RE.test(v)) {
        errors.push(`palette[${idx}] "${c}" 不是合法的 #rgb/#rrggbb 颜色`)
        return '#000000'
      }
      return v
    })
  }

  let character = { name: '', species: '', bodyShape: '', face: '', hair: '', clothing: '', guitar: '' }
  const ch = input.character
  if (!ch || typeof ch !== 'object' || Array.isArray(ch)) {
    errors.push('character 必须是对象')
  } else {
    character = {
      name: readString('character.name', ch.name, LIMITS.name),
      species: readString('character.species', ch.species, LIMITS.species),
      bodyShape: readString('character.bodyShape', ch.bodyShape, LIMITS.bodyShape, { lower: true }),
      face: readString('character.face', ch.face, LIMITS.face),
      hair: readString('character.hair', ch.hair, LIMITS.hair),
      clothing: readString('character.clothing', ch.clothing, LIMITS.clothing),
      guitar: readString('character.guitar', ch.guitar, LIMITS.guitar),
    }
    if (character.bodyShape && !BODY_SHAPES.includes(character.bodyShape)) {
      errors.push(`未知 bodyShape "${character.bodyShape}"，支持：${BODY_SHAPES.join('、')}`)
    }
  }

  const pose = readString('pose', input.pose, LIMITS.pose, { lower: true })
  if (pose && !POSES.includes(pose)) {
    errors.push(`未知 pose "${pose}"，支持：${POSES.join('、')}`)
  }

  let props = []
  if (!Array.isArray(input.props)) {
    errors.push('props 必须是字符串数组')
  } else {
    if (input.props.length > LIMITS.propsMax) {
      errors.push(`props 最多 ${LIMITS.propsMax} 个，当前 ${input.props.length} 个`)
    }
    props = input.props.map((p, idx) => readString(`props[${idx}]`, p, LIMITS.prop))
  }

  const background = readString('background', input.background, LIMITS.background, { lower: true })
  const promptVersion = readString('promptVersion', input.promptVersion, LIMITS.promptVersion)

  if (errors.length > 0) return { ok: false, errors }
  return { ok: true, spec: { style, palette, character, pose, props, background, promptVersion } }
}

// ---------------------------------------------------------------------------
// 确定性工具：数字格式、颜色派生、可重复随机源
// ---------------------------------------------------------------------------

/** 统一数字输出，避免浮点尾差导致两次渲染不一致。 */
function fmt(n) {
  return String(Math.round(n * 100) / 100)
}

function hexToRgb(hex) {
  let h = hex.replace('#', '')
  if (h.length === 3) h = h.split('').map((c) => c + c).join('')
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)]
}

function rgbToHex([r, g, b]) {
  const c = (v) => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return `#${c(r)}${c(g)}${c(b)}`
}

function mixColor(a, b, t) {
  const A = hexToRgb(a)
  const B = hexToRgb(b)
  return rgbToHex(A.map((v, i) => v + (B[i] - v) * t))
}

const lighten = (c, t) => mixColor(c, '#ffffff', t)
const darken = (c, t) => mixColor(c, '#000000', t)

/** 确定性字符串 hash（FNV-1a），只用于从 spec 内容派生变化。 */
function hashStr(s) {
  let h = 2166136261 >>> 0
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function stableStringify(v) {
  if (Array.isArray(v)) return `[${v.map(stableStringify).join(',')}]`
  if (v && typeof v === 'object') {
    return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stableStringify(v[k])}`).join(',')}}`
  }
  return JSON.stringify(v)
}

/** 由 spec 内容播种的 LCG；相同 spec 得到相同序列。 */
function rngFrom(seed) {
  let s = (seed || 1) >>> 0
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0
    return s / 4294967296
  }
}

// ---------------------------------------------------------------------------
// 背景
// ---------------------------------------------------------------------------

function backgroundKind(bg) {
  const b = bg.toLowerCase()
  if (/castle|palace|城堡|宫殿/.test(b)) return 'castle'
  if (/forest|woods|jungle|森林|树林|丛林/.test(b)) return 'forest'
  if (/space|galaxy|宇宙|太空|星空/.test(b)) return 'space'
  if (/cloud|sky|云|天空/.test(b)) return 'cloud'
  if (/ice|snow|arctic|冰|雪|极地/.test(b)) return 'ice'
  if (/ocean|sea|beach|海|沙滩/.test(b)) return 'ocean'
  return 'meadow'
}

function star4Points(x, y, t) {
  const c = t * 0.32
  return [
    [0, -t], [c, -c], [t, 0], [c, c],
    [0, t], [-c, c], [-t, 0], [-c, -c],
  ].map(([dx, dy]) => `${fmt(x + dx)} ${fmt(y + dy)}`).join(' ')
}

function sun(x, y, r, color) {
  const out = [`<circle cx="${fmt(x)}" cy="${fmt(y)}" r="${fmt(r)}" fill="${color}"/>`]
  for (let i = 0; i < 8; i++) {
    out.push(
      `<line x1="${fmt(x)}" y1="${fmt(y - r * 1.35)}" x2="${fmt(x)}" y2="${fmt(y - r * 1.75)}" ` +
      `stroke="${color}" stroke-width="${fmt(r * 0.14)}" stroke-linecap="round" transform="rotate(${i * 45} ${fmt(x)} ${fmt(y)})"/>`,
    )
  }
  return out.join('')
}

function flowerIcon(x, y, s, petal, center) {
  const out = ['<g>']
  for (let i = 0; i < 5; i++) {
    const a = -Math.PI / 2 + (i * 2 * Math.PI) / 5
    out.push(`<circle cx="${fmt(x + Math.cos(a) * s * 0.62)}" cy="${fmt(y + Math.sin(a) * s * 0.62)}" r="${fmt(s * 0.42)}" fill="${petal}"/>`)
  }
  out.push(`<circle cx="${fmt(x)}" cy="${fmt(y)}" r="${fmt(s * 0.36)}" fill="${center}"/>`)
  out.push('</g>')
  return out.join('')
}

function bgCastle(W, H, pick) {
  const wall = lighten(pick(0), 0.6)
  const tower = lighten(pick(0), 0.5)
  const roof = lighten(pick(2), 0.18)
  const dark = darken(pick(0), 0.05)
  const out = []
  out.push(`<rect x="${fmt(W * 0.06)}" y="${fmt(H * 0.5)}" width="${fmt(W * 0.88)}" height="${fmt(H * 0.3)}" rx="${fmt(W * 0.02)}" fill="${wall}"/>`)
  for (let i = 0; i < 10; i++) {
    out.push(`<rect x="${fmt(W * (0.066 + i * 0.088))}" y="${fmt(H * 0.462)}" width="${fmt(W * 0.045)}" height="${fmt(H * 0.05)}" rx="${fmt(W * 0.008)}" fill="${wall}"/>`)
  }
  for (const tx of [0.1, 0.78]) {
    out.push(`<rect x="${fmt(W * tx)}" y="${fmt(H * 0.28)}" width="${fmt(W * 0.12)}" height="${fmt(H * 0.52)}" rx="${fmt(W * 0.015)}" fill="${tower}"/>`)
    out.push(`<polygon points="${fmt(W * (tx - 0.02))} ${fmt(H * 0.29)} ${fmt(W * (tx + 0.06))} ${fmt(H * 0.15)} ${fmt(W * (tx + 0.14))} ${fmt(H * 0.29)}" fill="${roof}"/>`)
    out.push(`<line x1="${fmt(W * (tx + 0.06))}" y1="${fmt(H * 0.15)}" x2="${fmt(W * (tx + 0.06))}" y2="${fmt(H * 0.1)}" stroke="${dark}" stroke-width="${fmt(W * 0.004)}"/>`)
    out.push(`<polygon points="${fmt(W * (tx + 0.06))} ${fmt(H * 0.1)} ${fmt(W * (tx + 0.1))} ${fmt(H * 0.115)} ${fmt(W * (tx + 0.06))} ${fmt(H * 0.13)}" fill="${pick(2)}"/>`)
    out.push(`<rect x="${fmt(W * (tx + 0.04))}" y="${fmt(H * 0.36)}" width="${fmt(W * 0.04)}" height="${fmt(H * 0.07)}" rx="${fmt(W * 0.02)}" fill="${dark}"/>`)
  }
  out.push(`<rect x="${fmt(W * 0.455)}" y="${fmt(H * 0.62)}" width="${fmt(W * 0.09)}" height="${fmt(H * 0.18)}" rx="${fmt(W * 0.045)}" fill="${dark}"/>`)
  return out.join('')
}

function bgForest(W, H, pick) {
  const trunk = mixColor(pick(2), '#8a5a3b', 0.55)
  const leaf1 = lighten(pick(1), 0.22)
  const leaf2 = lighten(pick(1), 0.34)
  const out = []
  for (const [fx, fs] of [[0.1, 1], [0.27, 0.8], [0.74, 0.85], [0.9, 1.05]]) {
    const x = W * fx
    const base = H * 0.82
    const s = fs
    out.push(`<rect x="${fmt(x - W * 0.013 * s)}" y="${fmt(base - H * 0.16 * s)}" width="${fmt(W * 0.026 * s)}" height="${fmt(H * 0.16 * s)}" rx="${fmt(W * 0.008)}" fill="${trunk}"/>`)
    out.push(`<circle cx="${fmt(x)}" cy="${fmt(base - H * 0.24 * s)}" r="${fmt(W * 0.055 * s)}" fill="${leaf1}"/>`)
    out.push(`<circle cx="${fmt(x - W * 0.045 * s)}" cy="${fmt(base - H * 0.15 * s)}" r="${fmt(W * 0.04 * s)}" fill="${leaf2}"/>`)
    out.push(`<circle cx="${fmt(x + W * 0.045 * s)}" cy="${fmt(base - H * 0.15 * s)}" r="${fmt(W * 0.04 * s)}" fill="${leaf2}"/>`)
  }
  for (const fx of [0.18, 0.45, 0.62, 0.83]) {
    out.push(`<ellipse cx="${fmt(W * fx)}" cy="${fmt(H * 0.86)}" rx="${fmt(W * 0.05)}" ry="${fmt(H * 0.03)}" fill="${leaf2}"/>`)
  }
  return out.join('')
}

const SPACE_STARS = [[0.3, 0.1], [0.45, 0.22], [0.6, 0.08], [0.72, 0.3], [0.25, 0.34], [0.9, 0.42], [0.08, 0.2], [0.52, 0.38], [0.36, 0.5], [0.64, 0.52]]

function bgSpace(W, H, pick) {
  const out = []
  const mx = W * 0.15
  const my = H * 0.16
  const mr = H * 0.055
  out.push(`<circle cx="${fmt(mx)}" cy="${fmt(my)}" r="${fmt(mr)}" fill="#fff6de"/>`)
  out.push(`<circle cx="${fmt(mx - mr * 0.3)}" cy="${fmt(my - mr * 0.2)}" r="${fmt(mr * 0.22)}" fill="${lighten(pick(0), 0.6)}"/>`)
  out.push(`<circle cx="${fmt(mx + mr * 0.25)}" cy="${fmt(my + mr * 0.3)}" r="${fmt(mr * 0.16)}" fill="${lighten(pick(0), 0.6)}"/>`)
  const px = W * 0.8
  const py = H * 0.2
  const pr = H * 0.06
  out.push(`<circle cx="${fmt(px)}" cy="${fmt(py)}" r="${fmt(pr)}" fill="${lighten(pick(2), 0.25)}"/>`)
  out.push(`<ellipse cx="${fmt(px)}" cy="${fmt(py)}" rx="${fmt(pr * 1.8)}" ry="${fmt(pr * 0.5)}" fill="none" stroke="${lighten(pick(2), 0.45)}" stroke-width="${fmt(H * 0.008)}" transform="rotate(-18 ${fmt(px)} ${fmt(py)})"/>`)
  for (const [fx, fy] of SPACE_STARS) {
    out.push(`<polygon points="${star4Points(W * fx, H * fy, H * 0.016)}" fill="#ffffff" opacity="0.9"/>`)
  }
  return out.join('')
}

function bgCloud(W, H) {
  const out = []
  for (const [fx, fy, fs] of [[0.2, 0.16, 1], [0.55, 0.1, 0.8], [0.82, 0.24, 0.9]]) {
    const x = W * fx
    const y = H * fy
    const s = fs * W * 0.05
    out.push('<g opacity="0.92">')
    out.push(`<circle cx="${fmt(x)}" cy="${fmt(y)}" r="${fmt(s)}" fill="#ffffff"/>`)
    out.push(`<circle cx="${fmt(x - s)}" cy="${fmt(y + s * 0.28)}" r="${fmt(s * 0.72)}" fill="#ffffff"/>`)
    out.push(`<circle cx="${fmt(x + s)}" cy="${fmt(y + s * 0.28)}" r="${fmt(s * 0.74)}" fill="#ffffff"/>`)
    out.push(`<circle cx="${fmt(x + s * 0.2)}" cy="${fmt(y - s * 0.42)}" r="${fmt(s * 0.62)}" fill="#ffffff"/>`)
    out.push('</g>')
  }
  return out.join('')
}

function bgIce(W, H, pick) {
  const out = []
  out.push(`<polygon points="${fmt(W * 0.04)} ${fmt(H * 0.82)} ${fmt(W * 0.14)} ${fmt(H * 0.52)} ${fmt(W * 0.25)} ${fmt(H * 0.82)}" fill="#e8f6ff"/>`)
  out.push(`<polygon points="${fmt(W * 0.72)} ${fmt(H * 0.82)} ${fmt(W * 0.85)} ${fmt(H * 0.56)} ${fmt(W * 0.97)} ${fmt(H * 0.82)}" fill="${lighten(pick(0), 0.62)}"/>`)
  for (const [fx, fy] of [[0.35, 0.18], [0.6, 0.3], [0.85, 0.12], [0.15, 0.38]]) {
    const x = W * fx
    const y = H * fy
    const r = W * 0.018
    for (let a = 0; a < 3; a++) {
      const ang = (Math.PI / 3) * a
      const dx = Math.cos(ang) * r
      const dy = Math.sin(ang) * r
      out.push(`<line x1="${fmt(x - dx)}" y1="${fmt(y - dy)}" x2="${fmt(x + dx)}" y2="${fmt(y + dy)}" stroke="#bfe3ff" stroke-width="${fmt(W * 0.004)}" stroke-linecap="round"/>`)
    }
  }
  return out.join('')
}

function wavePath(W, yBase, yBottom, amp) {
  let d = `M 0 ${fmt(yBase)}`
  const steps = 8
  for (let i = 0; i < steps; i++) {
    d += ` Q ${fmt((W / steps) * (i + 0.5))} ${fmt(yBase - amp)} ${fmt((W / steps) * (i + 1))} ${fmt(yBase)}`
  }
  return `${d} L ${fmt(W)} ${fmt(yBottom)} L 0 ${fmt(yBottom)} Z`
}

function bgOcean(W, H, pick) {
  const out = []
  out.push(sun(W * 0.82, H * 0.16, H * 0.06, lighten(pick(2), 0.15)))
  out.push(`<path d="${wavePath(W, H * 0.66, H * 0.9, H * 0.035)}" fill="${lighten(pick(0), 0.32)}" opacity="0.85"/>`)
  out.push(`<path d="${wavePath(W, H * 0.74, H * 0.92, H * 0.03)}" fill="${lighten(pick(0), 0.5)}" opacity="0.9"/>`)
  return out.join('')
}

function bgMeadow(W, H, pick) {
  const out = []
  out.push(sun(W * 0.16, H * 0.15, H * 0.055, lighten(pick(2), 0.1)))
  out.push(`<path d="M 0 ${fmt(H * 0.8)} Q ${fmt(W * 0.25)} ${fmt(H * 0.6)} ${fmt(W * 0.5)} ${fmt(H * 0.8)} T ${fmt(W)} ${fmt(H * 0.8)} L ${fmt(W)} ${fmt(H)} L 0 ${fmt(H)} Z" fill="${lighten(pick(1), 0.42)}"/>`)
  out.push(`<path d="M 0 ${fmt(H * 0.9)} Q ${fmt(W * 0.3)} ${fmt(H * 0.74)} ${fmt(W * 0.6)} ${fmt(H * 0.9)} T ${fmt(W * 1.2)} ${fmt(H * 0.9)} L ${fmt(W)} ${fmt(H)} L 0 ${fmt(H)} Z" fill="${lighten(pick(1), 0.3)}" opacity="0.9"/>`)
  for (const [fx, fs] of [[0.14, 1], [0.4, 0.8], [0.66, 1.1], [0.88, 0.85]]) {
    out.push(flowerIcon(W * fx, H * 0.88, 16 * fs, lighten(pick(2), 0.1), lighten(pick(3), 0.1)))
  }
  return out.join('')
}

function renderBackground(kind, W, H, pick) {
  switch (kind) {
    case 'castle': return bgCastle(W, H, pick)
    case 'forest': return bgForest(W, H, pick)
    case 'space': return bgSpace(W, H, pick)
    case 'cloud': return bgCloud(W, H)
    case 'ice': return bgIce(W, H, pick)
    case 'ocean': return bgOcean(W, H, pick)
    default: return bgMeadow(W, H, pick)
  }
}

// ---------------------------------------------------------------------------
// 角色
// ---------------------------------------------------------------------------

function renderHair(hair, color) {
  const h = (hair || '').toLowerCase()
  const out = [`<path d="M -56 -100 Q -58 -162 0 -164 Q 58 -162 56 -100 Q 30 -126 0 -124 Q -30 -126 -56 -100 Z" fill="${color}"/>`]
  if (/长|long|辫|ponytail/.test(h)) {
    out.push(`<path d="M -54 -104 Q -66 -30 -50 34 L -34 28 Q -46 -28 -40 -98 Z" fill="${color}"/>`)
    out.push(`<path d="M 54 -104 Q 66 -30 50 34 L 34 28 Q 46 -28 40 -98 Z" fill="${color}"/>`)
  } else if (/丸子|bun/.test(h)) {
    out.push(`<circle cx="0" cy="-168" r="20" fill="${color}"/>`)
  } else if (/卷|curl/.test(h)) {
    for (const [hx, hy] of [[-42, -138], [-15, -152], [15, -152], [42, -138]]) {
      out.push(`<circle cx="${hx}" cy="${hy}" r="17" fill="${color}"/>`)
    }
  }
  return out.join('')
}

function renderBody(shape, spec, ctx) {
  const { body, cloth, skin } = ctx
  const dark = darken(body, 0.12)
  const out = []
  if (shape === 'humanoid') {
    const pants = darken(cloth, 0.14)
    const shoe = darken(cloth, 0.32)
    const hairColor = mixColor('#6b4a2f', body, 0.2)
    out.push(`<rect x="-36" y="62" width="28" height="66" rx="13" fill="${pants}"/>`)
    out.push(`<rect x="8" y="62" width="28" height="66" rx="13" fill="${pants}"/>`)
    out.push(`<ellipse cx="-22" cy="132" rx="21" ry="11" fill="${shoe}"/>`)
    out.push(`<ellipse cx="22" cy="132" rx="21" ry="11" fill="${shoe}"/>`)
    out.push(`<path d="M -58 -38 Q -66 34 -46 74 L 46 74 Q 66 34 58 -38 Q 0 -60 -58 -38 Z" fill="${cloth}"/>`)
    out.push(`<path d="M -26 -48 Q 0 -32 26 -48" fill="none" stroke="${lighten(cloth, 0.35)}" stroke-width="6" stroke-linecap="round"/>`)
    out.push(`<circle cx="0" cy="-98" r="56" fill="${skin}"/>`)
    out.push(renderHair(spec.character.hair, hairColor))
  } else if (shape === 'animal') {
    out.push(`<path d="M 74 62 Q 122 44 106 -4" fill="none" stroke="${body}" stroke-width="16" stroke-linecap="round"/>`)
    out.push(`<ellipse cx="36" cy="-104" rx="14" ry="27" fill="${body}" transform="rotate(16 36 -104)"/>`)
    out.push(`<ellipse cx="-36" cy="-104" rx="14" ry="27" fill="${body}" transform="rotate(-16 -36 -104)"/>`)
    out.push(`<ellipse cx="36" cy="-104" rx="6" ry="15" fill="${lighten(body, 0.4)}" transform="rotate(16 36 -104)"/>`)
    out.push(`<ellipse cx="-36" cy="-104" rx="6" ry="15" fill="${lighten(body, 0.4)}" transform="rotate(-16 -36 -104)"/>`)
    out.push(`<ellipse cx="0" cy="38" rx="80" ry="64" fill="url(#bodyGrad)"/>`)
    out.push(`<ellipse cx="0" cy="52" rx="48" ry="40" fill="${lighten(body, 0.38)}"/>`)
    out.push(`<ellipse cx="-40" cy="100" rx="20" ry="12" fill="${dark}"/>`)
    out.push(`<ellipse cx="40" cy="100" rx="20" ry="12" fill="${dark}"/>`)
    out.push(`<circle cx="0" cy="-58" r="58" fill="${body}"/>`)
    out.push(`<ellipse cx="0" cy="-40" rx="24" ry="16" fill="${lighten(body, 0.38)}"/>`)
    out.push(`<ellipse cx="0" cy="-50" rx="7" ry="5" fill="#4c3a30"/>`)
  } else if (shape === 'cloud') {
    const cloud = lighten(body, 0.52)
    out.push(`<circle cx="-54" cy="24" r="46" fill="${cloud}"/>`)
    out.push(`<circle cx="54" cy="24" r="46" fill="${cloud}"/>`)
    out.push(`<circle cx="-22" cy="-34" r="50" fill="${cloud}"/>`)
    out.push(`<circle cx="26" cy="-36" r="48" fill="${cloud}"/>`)
    out.push(`<circle cx="0" cy="8" r="70" fill="${cloud}"/>`)
    out.push(`<ellipse cx="0" cy="44" rx="70" ry="34" fill="${cloud}"/>`)
    out.push(`<path d="M -12 -76 Q 0 -98 14 -78" fill="none" stroke="${darken(cloud, 0.12)}" stroke-width="8" stroke-linecap="round"/>`)
  } else {
    // round
    out.push(`<circle cx="0" cy="0" r="90" fill="url(#bodyGrad)"/>`)
    out.push(`<ellipse cx="-38" cy="96" rx="19" ry="11" fill="${dark}"/>`)
    out.push(`<ellipse cx="38" cy="96" rx="19" ry="11" fill="${dark}"/>`)
    out.push(`<path d="M -10 -84 Q 0 -104 12 -86" fill="none" stroke="${dark}" stroke-width="7" stroke-linecap="round"/>`)
  }
  return out.join('')
}

function headCenter(shape) {
  if (shape === 'humanoid') return [0, -98]
  if (shape === 'animal') return [0, -58]
  if (shape === 'cloud') return [0, -4]
  return [0, -14]
}

function renderFace(pose, [hx, hy]) {
  const ink = '#4c3a30'
  const eyeY = hy - 8
  const mouthY = hy + 24
  const out = ['<g id="face">']
  out.push(`<circle cx="${hx - 36}" cy="${hy + 12}" r="9" fill="#ff9d9d" opacity="0.45"/>`)
  out.push(`<circle cx="${hx + 36}" cy="${hy + 12}" r="9" fill="#ff9d9d" opacity="0.45"/>`)
  if (pose === 'happy' || pose === 'celebrate') {
    for (const dx of [-23, 23]) {
      out.push(`<path d="M ${hx + dx - 10} ${eyeY} Q ${hx + dx} ${eyeY - 11} ${hx + dx + 10} ${eyeY}" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round"/>`)
    }
  } else if (pose === 'surprised') {
    for (const dx of [-23, 23]) {
      out.push(`<circle cx="${hx + dx}" cy="${eyeY}" r="11" fill="#ffffff" stroke="${ink}" stroke-width="3.5"/>`)
      out.push(`<circle cx="${hx + dx}" cy="${eyeY + 1}" r="4.5" fill="${ink}"/>`)
    }
    out.push(`<path d="M ${hx - 32} ${eyeY - 22} L ${hx - 14} ${eyeY - 25}" fill="none" stroke="${ink}" stroke-width="4" stroke-linecap="round"/>`)
    out.push(`<path d="M ${hx + 14} ${eyeY - 25} L ${hx + 32} ${eyeY - 22}" fill="none" stroke="${ink}" stroke-width="4" stroke-linecap="round"/>`)
  } else if (pose === 'sad') {
    for (const dx of [-23, 23]) {
      out.push(`<path d="M ${hx + dx - 9} ${eyeY + 2} Q ${hx + dx} ${eyeY - 6} ${hx + dx + 9} ${eyeY + 2}" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round"/>`)
    }
    out.push(`<path d="M ${hx - 31} ${eyeY - 20} L ${hx - 15} ${eyeY - 14}" fill="none" stroke="${ink}" stroke-width="4" stroke-linecap="round"/>`)
    out.push(`<path d="M ${hx + 15} ${eyeY - 14} L ${hx + 31} ${eyeY - 20}" fill="none" stroke="${ink}" stroke-width="4" stroke-linecap="round"/>`)
  } else {
    for (const dx of [-23, 23]) {
      out.push(`<circle cx="${hx + dx}" cy="${eyeY}" r="8.5" fill="${ink}"/>`)
      out.push(`<circle cx="${hx + dx + 3}" cy="${eyeY - 3}" r="2.6" fill="#ffffff"/>`)
    }
  }
  if (pose === 'happy' || pose === 'celebrate') {
    out.push(`<path d="M ${hx - 17} ${mouthY} Q ${hx} ${mouthY + 26} ${hx + 17} ${mouthY} Z" fill="#8a4438"/>`)
    out.push(`<ellipse cx="${hx}" cy="${mouthY + 11}" rx="7" ry="4" fill="#ef8f8f"/>`)
  } else if (pose === 'surprised') {
    out.push(`<ellipse cx="${hx}" cy="${mouthY + 4}" rx="8" ry="10" fill="#8a4438"/>`)
  } else if (pose === 'sad') {
    out.push(`<path d="M ${hx - 13} ${mouthY + 8} Q ${hx} ${mouthY - 4} ${hx + 13} ${mouthY + 8}" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round"/>`)
  } else {
    out.push(`<path d="M ${hx - 13} ${mouthY} Q ${hx} ${mouthY + 13} ${hx + 13} ${mouthY}" fill="none" stroke="${ink}" stroke-width="5" stroke-linecap="round"/>`)
  }
  out.push('</g>')
  return out.join('')
}

function renderArms(pose, shape, ctx) {
  const { body, cloth, skin } = ctx
  const color = shape === 'humanoid' ? cloth : body
  const s = { humanoid: 52, animal: 64, cloud: 60, round: 80 }[shape]
  const sy = { humanoid: -30, animal: 6, cloud: 6, round: -4 }[shape]
  const paths = []
  let ends = []
  if (pose === 'playing') {
    paths.push(`M ${-s} ${sy} Q -30 ${sy + 44} 64 42`)
    paths.push(`M ${s} ${sy} Q ${s + 14} ${sy + 44} 18 66`)
    ends = [[64, 42], [18, 66]]
  } else if (pose === 'happy' || pose === 'celebrate') {
    paths.push(`M ${-s} ${sy} Q ${-s - 36} ${sy - 38} ${-s - 16} ${sy - 88}`)
    paths.push(`M ${s} ${sy} Q ${s + 36} ${sy - 38} ${s + 16} ${sy - 88}`)
    ends = [[-s - 16, sy - 88], [s + 16, sy - 88]]
  } else if (pose === 'surprised') {
    paths.push(`M ${-s} ${sy} Q ${-s - 42} ${sy + 8} ${-s - 70} ${sy - 10}`)
    paths.push(`M ${s} ${sy} Q ${s + 42} ${sy + 8} ${s + 70} ${sy - 10}`)
    ends = [[-s - 70, sy - 10], [s + 70, sy - 10]]
  } else if (pose === 'sad') {
    paths.push(`M ${-s} ${sy} Q ${-s - 6} ${sy + 60} ${-s - 14} ${sy + 100}`)
    paths.push(`M ${s} ${sy} Q ${s + 6} ${sy + 60} ${s + 14} ${sy + 100}`)
    ends = [[-s - 14, sy + 100], [s + 14, sy + 100]]
  } else {
    paths.push(`M ${-s} ${sy} Q ${-s - 18} ${sy + 56} ${-s + 2} ${sy + 92}`)
    paths.push(`M ${s} ${sy} Q ${s + 18} ${sy + 56} ${s - 2} ${sy + 92}`)
    ends = [[-s + 2, sy + 92], [s - 2, sy + 92]]
  }
  const out = ['<g id="arms">']
  for (const d of paths) {
    out.push(`<path d="${d}" fill="none" stroke="${color}" stroke-width="15" stroke-linecap="round"/>`)
  }
  for (const [x, y] of ends) {
    out.push(`<circle cx="${x}" cy="${y}" r="10" fill="${shape === 'humanoid' ? skin : color}"/>`)
  }
  out.push('</g>')
  return out.join('')
}

const GUITAR_POSE = {
  idle: { x: 76, y: 48, rot: 24 },
  playing: { x: 8, y: 54, rot: -8 },
  happy: { x: 68, y: 42, rot: -18 },
  surprised: { x: 80, y: 46, rot: 32 },
  celebrate: { x: 82, y: 62, rot: -14 },
  sad: { x: 72, y: 72, rot: 38 },
}

function renderGuitar(pose, ctx) {
  const cfg = GUITAR_POSE[pose] ?? GUITAR_POSE.idle
  const { guitarDark } = ctx
  const out = [`<g id="guitar" transform="translate(${cfg.x} ${cfg.y}) rotate(${cfg.rot})">`]
  out.push(`<circle cx="-26" cy="12" r="32" fill="url(#guitarGrad)"/>`)
  out.push(`<ellipse cx="0" cy="-4" rx="50" ry="42" fill="url(#guitarGrad)"/>`)
  out.push(`<circle cx="-2" cy="0" r="13" fill="${guitarDark}"/>`)
  out.push(`<rect x="38" y="-8" width="82" height="16" rx="5" fill="${guitarDark}"/>`)
  out.push(`<rect x="116" y="-13" width="24" height="26" rx="6" fill="${darken(guitarDark, 0.15)}"/>`)
  for (const fx of [52, 66, 80, 94, 108]) {
    out.push(`<line x1="${fx}" y1="-8" x2="${fx}" y2="8" stroke="${lighten(guitarDark, 0.4)}" stroke-width="1.6"/>`)
  }
  for (const sy of [-4, 0, 4]) {
    out.push(`<line x1="-30" y1="${sy}" x2="134" y2="${sy}" stroke="#fff6df" stroke-width="1.6"/>`)
  }
  out.push(`<rect x="-34" y="-12" width="9" height="24" rx="3" fill="${darken(guitarDark, 0.2)}"/>`)
  for (const [kx, ky] of [[120, -16], [130, -14], [120, 16], [130, 14]]) {
    out.push(`<circle cx="${kx}" cy="${ky}" r="3.2" fill="${lighten(guitarDark, 0.5)}"/>`)
  }
  out.push('</g>')
  return out.join('')
}

function renderCharacter(spec, ctx) {
  const shape = spec.character.bodyShape
  const pose = spec.pose
  const out = [`<g id="pose-${pose}" transform="translate(${fmt(ctx.cx)} ${fmt(ctx.cy)}) scale(${fmt(ctx.k)})">`]
  out.push(`<g id="shape-${shape}">${renderBody(shape, spec, ctx)}</g>`)
  out.push(renderFace(pose, headCenter(shape)))
  out.push(renderGuitar(pose, ctx))
  out.push(renderArms(pose, shape, ctx))
  out.push('</g>')
  return out.join('')
}

// ---------------------------------------------------------------------------
// 道具与庆祝纸屑
// ---------------------------------------------------------------------------

const PROP_ICONS = ['star', 'heart', 'flower', 'balloon', 'note', 'gem']

function propIconKind(prop) {
  const p = prop.toLowerCase()
  if (/星|star/.test(p)) return 'star'
  if (/心|heart|爱/.test(p)) return 'heart'
  if (/花|flower|朵|玫瑰/.test(p)) return 'flower'
  if (/气球|balloon/.test(p)) return 'balloon'
  if (/书|book|本/.test(p)) return 'book'
  if (/音|music|note|歌|旋律/.test(p)) return 'note'
  if (/糖|candy|甜|宝石|gem/.test(p)) return 'gem'
  return PROP_ICONS[hashStr(prop) % PROP_ICONS.length]
}

function starPoints(s) {
  const pts = []
  for (let i = 0; i < 10; i++) {
    const a = -Math.PI / 2 + (i * Math.PI) / 5
    const r = i % 2 === 0 ? s : s * 0.45
    pts.push(`${fmt(Math.cos(a) * r)} ${fmt(Math.sin(a) * r)}`)
  }
  return pts.join(' ')
}

function renderPropIcon(type, x, y, s, c1, c2) {
  const f = fmt
  let inner
  switch (type) {
    case 'star':
      inner = `<polygon points="${starPoints(s)}" fill="${c1}"/><circle cx="0" cy="0" r="${f(s * 0.18)}" fill="${lighten(c1, 0.45)}"/>`
      break
    case 'heart':
      inner = `<path d="M 0 ${f(s * 0.85)} C ${f(-1.3 * s)} ${f(-0.1 * s)} ${f(-0.72 * s)} ${f(-0.95 * s)} 0 ${f(-0.3 * s)} C ${f(0.72 * s)} ${f(-0.95 * s)} ${f(1.3 * s)} ${f(-0.1 * s)} 0 ${f(s * 0.85)} Z" fill="${c1}"/>`
      break
    case 'flower':
      inner = flowerIcon(0, 0, s, c1, c2)
      break
    case 'balloon':
      inner =
        `<path d="M 0 ${f(s * 0.6)} Q ${f(s * 0.22)} ${f(s * 1.1)} ${f(-s * 0.1)} ${f(s * 1.5)}" fill="none" stroke="${c2}" stroke-width="${f(s * 0.07)}" stroke-linecap="round"/>` +
        `<ellipse cx="0" cy="${f(-s * 0.25)}" rx="${f(s * 0.62)}" ry="${f(s * 0.78)}" fill="${c1}"/>` +
        `<polygon points="0 ${f(s * 0.55)} ${f(-s * 0.12)} ${f(s * 0.78)} ${f(s * 0.12)} ${f(s * 0.78)}" fill="${c1}"/>`
      break
    case 'book':
      inner =
        `<rect x="${f(-s * 0.85)}" y="${f(-s * 0.55)}" width="${f(s * 1.7)}" height="${f(s * 1.1)}" rx="${f(s * 0.14)}" fill="${c1}"/>` +
        `<line x1="0" y1="${f(-s * 0.55)}" x2="0" y2="${f(s * 0.55)}" stroke="${lighten(c1, 0.5)}" stroke-width="${f(s * 0.08)}"/>` +
        `<line x1="${f(-s * 0.65)}" y1="${f(-s * 0.2)}" x2="${f(-s * 0.15)}" y2="${f(-s * 0.2)}" stroke="${lighten(c1, 0.5)}" stroke-width="${f(s * 0.07)}" stroke-linecap="round"/>` +
        `<line x1="${f(s * 0.15)}" y1="${f(s * 0.1)}" x2="${f(s * 0.65)}" y2="${f(s * 0.1)}" stroke="${lighten(c1, 0.5)}" stroke-width="${f(s * 0.07)}" stroke-linecap="round"/>`
      break
    case 'note':
      inner =
        `<ellipse cx="${f(-s * 0.3)}" cy="${f(s * 0.55)}" rx="${f(s * 0.34)}" ry="${f(s * 0.26)}" fill="${c1}" transform="rotate(-18 ${f(-s * 0.3)} ${f(s * 0.55)})"/>` +
        `<rect x="${f(s * 0.02)}" y="${f(-s * 0.75)}" width="${f(s * 0.1)}" height="${f(s * 1.32)}" rx="${f(s * 0.05)}" fill="${c1}"/>` +
        `<path d="M ${f(s * 0.1)} ${f(-s * 0.75)} Q ${f(s * 0.8)} ${f(-s * 0.45)} ${f(s * 0.5)} ${f(s * 0.1)} L ${f(s * 0.1)} ${f(-s * 0.1)} Z" fill="${c2}"/>`
      break
    default:
      inner =
        `<polygon points="0 ${f(-s)} ${f(s * 0.8)} ${f(-s * 0.2)} ${f(s * 0.5)} ${f(s * 0.9)} ${f(-s * 0.5)} ${f(s * 0.9)} ${f(-s * 0.8)} ${f(-s * 0.2)}" fill="${c1}"/>` +
        `<line x1="${f(-s * 0.8)}" y1="${f(-s * 0.2)}" x2="${f(s * 0.8)}" y2="${f(-s * 0.2)}" stroke="${lighten(c1, 0.45)}" stroke-width="${f(s * 0.07)}"/>`
      break
  }
  return `<g transform="translate(${fmt(x)} ${fmt(y)})">${inner}</g>`
}

function renderProps(spec, cx, cy, k, pick) {
  const props = spec.props
  if (props.length === 0) return '<g id="props"/>'
  const out = ['<g id="props">']
  const n = props.length
  for (let i = 0; i < n; i++) {
    const t = n === 1 ? 0.5 : i / (n - 1)
    const angle = Math.PI * (0.86 - 0.72 * t)
    const R = 235 * k
    const x = cx + Math.cos(angle) * R * 1.25
    const y = cy - Math.sin(angle) * R * 0.78 - 30 * k
    out.push(renderPropIcon(propIconKind(props[i]), x, y, 30 * k, pick(i + 1), pick(i + 2)))
  }
  out.push('</g>')
  return out.join('')
}

function renderConfetti(spec, W, H, pick) {
  const rand = rngFrom(hashStr(stableStringify(spec)))
  const out = ['<g id="confetti">']
  for (let i = 0; i < 14; i++) {
    const x = W * (0.06 + 0.88 * rand())
    const y = H * (0.04 + 0.42 * rand())
    const color = pick(i)
    if (i % 2 === 0) {
      out.push(`<rect x="${fmt(x)}" y="${fmt(y)}" width="9" height="14" rx="2" fill="${color}" transform="rotate(${fmt(rand() * 90)} ${fmt(x)} ${fmt(y)})"/>`)
    } else {
      out.push(`<circle cx="${fmt(x)}" cy="${fmt(y)}" r="4.5" fill="${color}"/>`)
    }
  }
  out.push('</g>')
  return out.join('')
}

// ---------------------------------------------------------------------------
// 渲染入口
// ---------------------------------------------------------------------------

export function renderSceneSpecSvg(input, opts = {}) {
  const check = validateSceneSpec(input)
  if (!check.ok) throw new Error(`SceneSpec 校验失败：${check.errors.join('；')}`)
  const spec = check.spec
  const W = Number.isFinite(opts.width) && opts.width > 0 ? Math.round(opts.width) : 1000
  const H = Number.isFinite(opts.height) && opts.height > 0 ? Math.round(opts.height) : 700

  const pal = spec.palette
  const pick = (i) => pal[((i % pal.length) + pal.length) % pal.length]
  const body = pick(1)
  const cloth = pick(2)
  const skin = mixColor(body, '#ffe6c7', 0.62)
  const grad = {
    skyTop: lighten(pick(0), 0.72),
    skyBottom: '#fff8ec',
    bodyLight: lighten(body, 0.18),
    bodyDark: darken(body, 0.1),
    guitarLight: lighten(pick(3), 0.12),
    guitarDark: darken(pick(3), 0.22),
  }
  const ctx = {
    cx: W / 2,
    cy: H * 0.62,
    k: Math.min(W / 1000, H / 700),
    body,
    cloth,
    skin,
    guitarDark: darken(pick(3), 0.32),
  }
  const kind = backgroundKind(spec.background)
  const groundY = ctx.cy + 152 * ctx.k
  const groundFill = kind === 'ocean' ? '#f7e9c8'
    : kind === 'ice' ? '#eef8ff'
      : kind === 'space' ? lighten(pick(0), 0.55)
        : lighten(pick(1), 0.5)

  const parts = []
  parts.push(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}">`)
  parts.push(
    '<defs>' +
    `<linearGradient id="skyGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${grad.skyTop}"/><stop offset="100%" stop-color="${grad.skyBottom}"/></linearGradient>` +
    `<linearGradient id="bodyGrad" x1="0" y1="0" x2="0" y2="1"><stop offset="0%" stop-color="${grad.bodyLight}"/><stop offset="100%" stop-color="${grad.bodyDark}"/></linearGradient>` +
    `<linearGradient id="guitarGrad" x1="0" y1="0" x2="1" y2="1"><stop offset="0%" stop-color="${grad.guitarLight}"/><stop offset="100%" stop-color="${grad.guitarDark}"/></linearGradient>` +
    '<radialGradient id="shadowGrad" cx="0.5" cy="0.5" r="0.5"><stop offset="0%" stop-color="#40332b" stop-opacity="0.28"/><stop offset="100%" stop-color="#40332b" stop-opacity="0"/></radialGradient>' +
    '</defs>',
  )
  parts.push(`<rect x="0" y="0" width="${W}" height="${H}" fill="url(#skyGrad)"/>`)
  parts.push(`<g id="bg-${kind}">${renderBackground(kind, W, H, pick)}</g>`)
  parts.push(`<ellipse cx="${fmt(ctx.cx)}" cy="${fmt(H * 0.96)}" rx="${fmt(W * 0.62)}" ry="${fmt(H * 0.13)}" fill="${groundFill}"/>`)
  parts.push(`<circle cx="${fmt(ctx.cx)}" cy="${fmt(ctx.cy)}" r="${fmt(195 * ctx.k)}" fill="#ffffff" opacity="0.28"/>`)
  parts.push(`<ellipse cx="${fmt(ctx.cx)}" cy="${fmt(groundY)}" rx="${fmt(128 * ctx.k)}" ry="${fmt(18 * ctx.k)}" fill="url(#shadowGrad)"/>`)
  if (spec.pose === 'celebrate') parts.push(renderConfetti(spec, W, H, pick))
  parts.push(renderProps(spec, ctx.cx, ctx.cy, ctx.k, pick))
  parts.push(renderCharacter(spec, ctx))
  parts.push('</svg>')
  return parts.join('\n')
}
