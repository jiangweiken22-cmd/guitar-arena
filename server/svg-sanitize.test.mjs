/** 规格 P7「Kimi 输出安全」:SVG XML 白名单解析。 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { sanitizeSvg } from './svg-sanitize.mjs'

const VALID =
  '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100">' +
  '<defs><linearGradient id="g1" x1="0" y1="0" x2="1" y2="1">' +
  '<stop offset="0%" stop-color="#ffffff"/><stop offset="100%" stop-color="#ffd166" stop-opacity="0.8"/>' +
  '</linearGradient><radialGradient id="g2" cx="0.5" cy="0.5" r="0.5">' +
  '<stop offset="0%" stop-color="#000" stop-opacity="0.3"/></radialGradient></defs>' +
  '<g class="layer" data-x="1" transform="translate(10 20)">' +
  '<rect x="1" y="2" width="30" height="40" rx="4" fill="url(#g1)" fill-opacity="0.5" stroke="#333" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/>' +
  '<circle cx="50" cy="60" r="15" fill="#ef6351" opacity="0.9"/>' +
  '<ellipse cx="20" cy="80" rx="10" ry="6"/>' +
  '<polygon points="0 0 10 0 5 8" fill="#7fb069"/>' +
  '<line x1="0" y1="0" x2="100" y2="100" stroke="#000"/>' +
  '<path d="M 0 0 Q 50 50 100 0 Z" fill="none" stroke="#000"/>' +
  '</g></svg>'

test('合法 SVG 通过并规范化:白名单属性保留,其余剔除', () => {
  const res = sanitizeSvg(VALID)
  assert.equal(res.ok, true, res.ok === false ? res.error : '')
  assert.ok(res.svg.includes('fill-opacity="0.5"'))
  assert.ok(res.svg.includes('stroke-linecap="round"'))
  assert.ok(res.svg.includes('viewBox="0 0 100 100"'))
  assert.ok(res.svg.includes('transform="translate(10 20)"'))
  assert.ok(res.svg.includes('offset="100%"'))
  assert.ok(!res.svg.includes('class='))
  assert.ok(!res.svg.includes('data-x'))
})

test('规范化:自闭合、属性转义、自动补 xmlns', () => {
  const res = sanitizeSvg('<svg viewBox="0 0 1 1"><circle cx="1" cy="1" r="1" fill="a&amp;b&quot;c"></circle></svg>')
  assert.equal(res.ok, true, res.ok === false ? res.error : '')
  assert.ok(res.svg.startsWith('<svg xmlns="http://www.w3.org/2000/svg"'))
  assert.ok(res.svg.includes('<circle'))
  assert.ok(res.svg.includes('fill="a&amp;b&quot;c"'))
  assert.ok(res.svg.endsWith('</svg>'))
})

test('注释与 XML 声明被丢弃,不进入产物', () => {
  const res = sanitizeSvg('<?xml version="1.0"?><svg viewBox="0 0 1 1"><!-- <script>alert(1)</script> --><g/></svg>')
  assert.equal(res.ok, true, res.ok === false ? res.error : '')
  assert.ok(!res.svg.includes('script'))
  assert.ok(!res.svg.includes('<!--'))
})

test('拒绝 <script> / <foreignObject> / <image> / <use> / <text> / <style>', () => {
  const cases = [
    ['<svg viewBox="0 0 1 1"><script>alert(1)</script></svg>', 'script'],
    ['<svg viewBox="0 0 1 1"><foreignObject width="10" height="10"></foreignObject></svg>', 'foreignObject'],
    ['<svg viewBox="0 0 1 1"><image href="#a"/></svg>', 'image'],
    ['<svg viewBox="0 0 1 1"><use href="#a"/></svg>', 'use'],
    ['<svg viewBox="0 0 1 1"><text x="1" y="1">hi</text></svg>', 'text'],
    ['<svg viewBox="0 0 1 1"><style>.a{fill:red}</style></svg>', 'style'],
  ]
  for (const [svg, name] of cases) {
    const res = sanitizeSvg(svg)
    assert.equal(res.ok, false, name)
    assert.ok(res.error.includes(`<${name}>`), `${name}: ${res.error}`)
    assert.ok(res.error.includes('禁止'), `${name}: ${res.error}`)
  }
})

test('拒绝未知元素(不在白名单)', () => {
  const res = sanitizeSvg('<svg viewBox="0 0 1 1"><marquee/></svg>')
  assert.equal(res.ok, false)
  assert.ok(res.error.includes('不允许的元素 <marquee>'))
})

test('拒绝事件属性 on*', () => {
  const res = sanitizeSvg('<svg viewBox="0 0 1 1" onload="alert(1)"><g/></svg>')
  assert.equal(res.ok, false)
  assert.ok(res.error.includes('事件属性') && res.error.includes('onload'), res.error)

  const res2 = sanitizeSvg('<svg viewBox="0 0 1 1"><g onclick="x()"/></svg>')
  assert.equal(res2.ok, false)
  assert.ok(res2.error.includes('onclick'))
})

test('拒绝外部 href;# 内部引用被剔除但不报错', () => {
  const ext = sanitizeSvg('<svg viewBox="0 0 1 1"><g href="https://evil.example/x.svg"/></svg>')
  assert.equal(ext.ok, false)
  assert.ok(ext.error.includes('外部链接'), ext.error)

  const xlink = sanitizeSvg('<svg viewBox="0 0 1 1"><g xlink:href="data:text/html;base64,AAAA"/></svg>')
  assert.equal(xlink.ok, false)
  assert.ok(xlink.error.includes('外部链接'))

  const internal = sanitizeSvg('<svg viewBox="0 0 1 1"><g href="#local"/></svg>')
  assert.equal(internal.ok, true, internal.ok === false ? internal.error : '')
  assert.ok(!internal.svg.includes('href'))
})

test('拒绝 style 属性中的 url()/expression()/@import', () => {
  const res = sanitizeSvg('<svg viewBox="0 0 1 1"><g style="fill:url(http://evil.example/x)"/></svg>')
  assert.equal(res.ok, false)
  assert.ok(res.error.includes('CSS'), res.error)

  const benign = sanitizeSvg('<svg viewBox="0 0 1 1"><g style="fill:red"/></svg>')
  assert.equal(benign.ok, true)
  assert.ok(!benign.svg.includes('style'))
})

test('限制嵌套深度 ≤16 层', () => {
  const deep = `<svg viewBox="0 0 1 1">${'<g>'.repeat(16)}${'</g>'.repeat(16)}</svg>`
  const res = sanitizeSvg(deep)
  assert.equal(res.ok, false)
  assert.ok(res.error.includes('嵌套深度'), res.error)

  const okDeep = `<svg viewBox="0 0 1 1">${'<g>'.repeat(15)}${'</g>'.repeat(15)}</svg>`
  assert.equal(sanitizeSvg(okDeep).ok, true)
})

test('限制超大数值(坐标/半径/路径/transform)', () => {
  const r = sanitizeSvg('<svg viewBox="0 0 1 1"><circle cx="0" cy="0" r="100001"/></svg>')
  assert.equal(r.ok, false)
  assert.ok(r.error.includes('数值') && r.error.includes('100000'), r.error)

  const d = sanitizeSvg('<svg viewBox="0 0 1 1"><path d="M 0 0 L 200000 0"/></svg>')
  assert.equal(d.ok, false)

  const t = sanitizeSvg('<svg viewBox="0 0 1 1"><g transform="translate(999999 0)"/></svg>')
  assert.equal(t.ok, false)
})

test('限制单条 path d 长度 ≤20000 字符', () => {
  const d = `M 0 0 ${'L 10 10 '.repeat(3000)}`
  const res = sanitizeSvg(`<svg viewBox="0 0 1 1"><path d="${d}"/></svg>`)
  assert.equal(res.ok, false)
  assert.ok(res.error.includes('20000'), res.error)
})

test('限制元素总数 ≤2000', () => {
  const many = `<svg viewBox="0 0 1 1">${'<circle cx="1" cy="1" r="1"/>'.repeat(2001)}</svg>`
  const res = sanitizeSvg(many)
  assert.equal(res.ok, false)
  assert.ok(res.error.includes('元素数量'), res.error)
})

test('限制文件 ≤512KB(解析前按字节拒绝)', () => {
  const big = `<svg viewBox="0 0 1 1"><!--${'x'.repeat(600 * 1024)}--></svg>`
  const res = sanitizeSvg(big)
  assert.equal(res.ok, false)
  assert.ok(res.error.includes('512KB') || res.error.includes('过大'), res.error)
})

test('根必须是唯一 <svg> 且带 viewBox 或 width/height', () => {
  const notSvg = sanitizeSvg('<g/>')
  assert.equal(notSvg.ok, false)
  assert.ok(notSvg.error.includes('根元素'))

  const noBox = sanitizeSvg('<svg><g/></svg>')
  assert.equal(noBox.ok, false)
  assert.ok(noBox.error.includes('viewBox'))

  const withSize = sanitizeSvg('<svg width="10" height="20"><g/></svg>')
  assert.equal(withSize.ok, true)

  const empty = sanitizeSvg('')
  assert.equal(empty.ok, false)
})

test('拒绝文本节点 / CDATA / DOCTYPE / 未闭合标签 / 标签不匹配', () => {
  assert.ok(sanitizeSvg('<svg viewBox="0 0 1 1">hello</svg>').error.includes('文本'))
  assert.ok(sanitizeSvg('<svg viewBox="0 0 1 1"><![CDATA[x]]></svg>').error.includes('CDATA'))
  assert.ok(sanitizeSvg('<!DOCTYPE svg><svg viewBox="0 0 1 1"/>').error.includes('DOCTYPE'))
  assert.ok(sanitizeSvg('<svg viewBox="0 0 1 1"><g></svg>').error.includes('不匹配'))
  assert.ok(sanitizeSvg('<svg viewBox="0 0 1 1"><g>').error.includes('未闭合'))
})
