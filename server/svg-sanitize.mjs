/**
 * SVG 白名单清洗器（规格 P7「Kimi 输出安全」）。
 *
 * 手写 XML tokenizer/解析器（不使用正则解析 XML、零依赖、零 I/O）：
 * - 只允许白名单元素与属性，未知属性一律剔除；
 * - 禁止 script / foreignObject / image / use / iframe / text / style 等元素、
 *   事件属性（on*）、非 # 开头的 href 外链、style 中的 url()/expression()/@import、
 *   文本内容、CDATA、DOCTYPE、注释（注释被直接丢弃，不进入产物）；
 * - 限制：嵌套 ≤16 层、元素 ≤2000、数值绝对值 ≤100000、单条 path d ≤20000 字符、
 *   文件 ≤512KB、根必须是带 viewBox 或 width/height 的 <svg>；
 * - 通过时返回重新序列化的规范化 SVG（属性转义、空元素自闭合、缺 xmlns 自动补）。
 */

const MAX_FILE_BYTES = 512 * 1024
const MAX_DEPTH = 16
const MAX_ELEMENTS = 2000
const MAX_NUM = 100000
const MAX_PATH_D = 20000

const ALLOWED_ELEMENTS = new Set([
  'svg', 'g', 'path', 'rect', 'circle', 'ellipse', 'polygon', 'line',
  'defs', 'linearGradient', 'radialGradient', 'stop',
])

const FORBIDDEN_ELEMENTS = new Set([
  'script', 'foreignobject', 'image', 'use', 'iframe', 'text', 'tspan', 'textpath',
  'style', 'a', 'audio', 'video', 'object', 'embed', 'link', 'meta',
])

const ALLOWED_ATTRS = new Set([
  'id', 'x', 'y', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'd', 'points',
  'x1', 'y1', 'x2', 'y2', 'fill', 'fill-opacity', 'stroke', 'stroke-width',
  'stroke-linecap', 'stroke-linejoin', 'opacity', 'transform', 'viewBox', 'xmlns',
  'offset', 'stop-color', 'stop-opacity', 'gradientUnits', 'gradientTransform',
  'fx', 'fy', 'spreadMethod',
])

const NUMERIC_ATTRS = new Set([
  'x', 'y', 'cx', 'cy', 'r', 'rx', 'ry', 'width', 'height', 'x1', 'y1', 'x2', 'y2',
  'stroke-width', 'opacity', 'fill-opacity', 'stop-opacity', 'offset', 'fx', 'fy',
])

const NUMBER_RE = /[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g

function fail(error) {
  return { ok: false, error }
}

function escapeAttr(v) {
  return v
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/** 解析阶段的实体反转义；序列化时再用 escapeAttr 重新转义，保证往返一致。 */
function unescapeAttr(v) {
  return v.replace(/&(#x?[0-9a-fA-F]+|amp|lt|gt|quot|apos);/g, (m, ent) => {
    if (ent === 'amp') return '&'
    if (ent === 'lt') return '<'
    if (ent === 'gt') return '>'
    if (ent === 'quot') return '"'
    if (ent === 'apos') return "'"
    const code = ent[1] === 'x' ? parseInt(ent.slice(2), 16) : parseInt(ent.slice(1), 10)
    if (!Number.isFinite(code) || code < 0 || code > 0x10ffff) return m
    return String.fromCodePoint(code)
  })
}

const isNameChar = (c) => /[A-Za-z0-9._:-]/.test(c)
const isSpace = (c) => c === ' ' || c === '\t' || c === '\n' || c === '\r'

function checkAttrs(rawAttrs) {
  const out = []
  const seen = new Set()
  for (const [name, value] of rawAttrs) {
    const lower = name.toLowerCase()
    if (/^on[a-z]*$/i.test(lower)) {
      return fail(`包含禁止的事件属性 ${name}`)
    }
    if (lower === 'href' || lower === 'xlink:href' || lower.endsWith(':href')) {
      if (!value.trim().startsWith('#')) {
        const shown = value.length > 60 ? `${value.slice(0, 60)}…` : value
        return fail(`包含外部链接（${name}="${shown}"），仅允许 # 开头的内部引用`)
      }
      continue // 内部引用也不需要：use/image 已被禁止，直接剔除
    }
    if (lower === 'style') {
      if (/url\s*\(|expression\s*\(|@import/i.test(value)) {
        return fail('style 属性包含外部 CSS 引用（url()/expression()/@import）')
      }
      continue // 内联 style 一律剔除，产物只保留白名单表现属性
    }
    if (!ALLOWED_ATTRS.has(name)) continue
    if (seen.has(name)) continue
    seen.add(name)
    if (name === 'd' && value.length > MAX_PATH_D) {
      return fail(`path 的 d 属性长度 ${value.length} 字符，超过 ${MAX_PATH_D} 上限`)
    }
    if (
      NUMERIC_ATTRS.has(name) || name === 'd' || name === 'points' ||
      name === 'transform' || name === 'viewBox' || name === 'gradientTransform'
    ) {
      NUMBER_RE.lastIndex = 0
      let m
      while ((m = NUMBER_RE.exec(value)) !== null) {
        if (Math.abs(Number(m[0])) > MAX_NUM) {
          return fail(`属性 ${name} 包含超出范围的数值 ${m[0]}（绝对值上限 ${MAX_NUM}）`)
        }
      }
    }
    out.push([name, value])
  }
  return { ok: true, attrs: out }
}

function serialize(node) {
  const attrs = node.attrs.map(([k, v]) => ` ${k}="${escapeAttr(v)}"`).join('')
  if (node.children.length === 0) return `<${node.name}${attrs}/>`
  return `<${node.name}${attrs}>${node.children.map(serialize).join('')}</${node.name}>`
}

export function sanitizeSvg(svgText) {
  if (typeof svgText !== 'string') return fail('输入必须是 SVG 字符串')
  const bytes = Buffer.byteLength(svgText, 'utf8')
  if (bytes > MAX_FILE_BYTES) {
    return fail(`SVG 文件过大（${bytes} 字节，超过 512KB 上限）`)
  }

  const n = svgText.length
  let i = 0
  let elementCount = 0
  const doc = { name: '#root', attrs: [], children: [] }
  const stack = [doc]

  while (i < n) {
    const lt = svgText.indexOf('<', i)
    const text = lt === -1 ? svgText.slice(i) : svgText.slice(i, lt)
    if (text.trim() !== '') return fail('包含不允许的文本内容（SVG 中禁止使用文本元素与文本节点）')
    if (lt === -1) break
    i = lt

    if (svgText.startsWith('<!--', i)) {
      const end = svgText.indexOf('-->', i + 4)
      if (end === -1) return fail('注释未闭合')
      i = end + 3 // 注释整体丢弃，不进产物
      continue
    }
    if (svgText.startsWith('<![CDATA[', i)) return fail('不允许 CDATA 内容')
    if (/^<!doctype/i.test(svgText.slice(i, i + 10))) return fail('不允许 DOCTYPE 声明')
    if (svgText.startsWith('<!', i)) return fail('包含不允许的声明')
    if (svgText.startsWith('<?', i)) {
      const end = svgText.indexOf('?>', i + 2)
      if (end === -1) return fail('处理指令未闭合')
      i = end + 2 // <?xml ...?> 等处理指令跳过
      continue
    }

    if (svgText.startsWith('</', i)) {
      let j = i + 2
      while (j < n && isSpace(svgText[j])) j++
      let name = ''
      while (j < n && isNameChar(svgText[j])) { name += svgText[j]; j++ }
      while (j < n && isSpace(svgText[j])) j++
      if (name === '' || svgText[j] !== '>') return fail('结束标签格式错误')
      j++
      const top = stack[stack.length - 1]
      if (stack.length === 1 || top.name !== name) {
        return fail(`结束标签 </${name}> 与开始标签不匹配`)
      }
      stack.pop()
      i = j
      continue
    }

    // 开始标签
    let j = i + 1
    if (j >= n || !/[A-Za-z]/.test(svgText[j])) return fail('包含无法解析的标签')
    let name = ''
    while (j < n && isNameChar(svgText[j])) { name += svgText[j]; j++ }

    elementCount++
    if (elementCount > MAX_ELEMENTS) return fail(`元素数量超过 ${MAX_ELEMENTS} 个上限`)
    if (!ALLOWED_ELEMENTS.has(name)) {
      if (FORBIDDEN_ELEMENTS.has(name.toLowerCase())) return fail(`包含禁止的元素 <${name}>`)
      return fail(`包含不允许的元素 <${name}>`)
    }
    if (stack.length > MAX_DEPTH) return fail(`嵌套深度超过 ${MAX_DEPTH} 层`)

    const rawAttrs = []
    let selfClose = false
    for (;;) {
      while (j < n && isSpace(svgText[j])) j++
      if (j >= n) return fail(`元素 <${name}> 的标签未闭合`)
      if (svgText.startsWith('/>', j)) { selfClose = true; j += 2; break }
      if (svgText[j] === '>') { j += 1; break }
      if (!/[A-Za-z_:]/.test(svgText[j])) return fail(`元素 <${name}> 的属性格式错误`)
      let an = ''
      while (j < n && isNameChar(svgText[j])) { an += svgText[j]; j++ }
      while (j < n && isSpace(svgText[j])) j++
      if (svgText[j] !== '=') return fail(`属性 ${an} 缺少引号包裹的值`)
      j++
      while (j < n && isSpace(svgText[j])) j++
      const q = svgText[j]
      if (q !== '"' && q !== "'") return fail(`属性 ${an} 的值必须使用引号`)
      const end = svgText.indexOf(q, j + 1)
      if (end === -1) return fail(`属性 ${an} 的值未闭合`)
      rawAttrs.push([an, unescapeAttr(svgText.slice(j + 1, end))])
      j = end + 1
    }

    const checked = checkAttrs(rawAttrs)
    if (checked.ok !== true) return checked
    const node = { name, attrs: checked.attrs, children: [] }
    stack[stack.length - 1].children.push(node)
    if (!selfClose) stack.push(node)
    i = j
  }

  if (stack.length !== 1) return fail(`元素 <${stack[stack.length - 1].name}> 未闭合`)
  if (doc.children.length !== 1 || doc.children[0].name !== 'svg') {
    return fail('根元素必须是唯一的 <svg>')
  }
  const root = doc.children[0]
  const rootAttrs = new Set(root.attrs.map(([k]) => k))
  if (!rootAttrs.has('viewBox') && !(rootAttrs.has('width') && rootAttrs.has('height'))) {
    return fail('根元素 <svg> 必须带 viewBox 或 width/height')
  }
  if (!rootAttrs.has('xmlns')) {
    root.attrs.unshift(['xmlns', 'http://www.w3.org/2000/svg'])
  }
  return { ok: true, svg: serialize(root) }
}
