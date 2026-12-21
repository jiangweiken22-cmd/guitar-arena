/** 规格 §3.2 / §2.4：SceneSpec 校验与确定性 SVG 渲染。 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { renderSceneSpecSvg, validateSceneSpec } from './scenespec.mjs'
import { sanitizeSvg } from './svg-sanitize.mjs'

function sampleSpec() {
  return {
    style: 'storybook',
    palette: ['#7fb069', '#ffd166', '#ef6351'],
    character: {
      name: '小米',
      species: '人类',
      bodyShape: 'humanoid',
      face: '圆脸大眼睛',
      hair: '短发',
      clothing: '背带裤',
      guitar: '原木色小吉他',
    },
    pose: 'playing',
    props: ['星星', '花朵'],
    background: '森林城堡',
    promptVersion: 'v1',
  }
}

test('合法 spec 通过校验,并对大小写/空白/颜色做规范化', () => {
  const spec = sampleSpec()
  spec.pose = ' PLAYING '
  spec.character.bodyShape = ' Humanoid '
  spec.palette = ['#ABC', '#Def', '#123456']
  const res = validateSceneSpec(spec)
  assert.equal(res.ok, true, res.ok === false ? res.errors.join('；') : '')
  assert.equal(res.spec.pose, 'playing')
  assert.equal(res.spec.character.bodyShape, 'humanoid')
  assert.deepEqual(res.spec.palette, ['#abc', '#def', '#123456'])
  assert.equal(res.spec.character.name, '小米')
})

test('缺少必填字段时给出明确 errors', () => {
  const spec = sampleSpec()
  delete spec.character.name
  const res = validateSceneSpec(spec)
  assert.equal(res.ok, false)
  assert.ok(res.errors.some((e) => e.includes('character.name')), res.errors.join('；'))

  const res2 = validateSceneSpec({})
  assert.equal(res2.ok, false)
  assert.ok(res2.errors.length >= 5)
  assert.ok(res2.errors.some((e) => e.includes('promptVersion')))
})

test('非对象输入直接拒绝', () => {
  for (const bad of [null, undefined, 'x', 42, []]) {
    const res = validateSceneSpec(bad)
    assert.equal(res.ok, false)
    assert.ok(res.errors[0].includes('对象'))
  }
})

test('坏 palette 逐一拒绝:数量越界/非法颜色/非字符串', () => {
  const one = sampleSpec()
  one.palette = ['#abc']
  const r1 = validateSceneSpec(one)
  assert.equal(r1.ok, false)
  assert.ok(r1.errors.some((e) => e.includes('2–8')), r1.errors.join('；'))

  const nine = sampleSpec()
  nine.palette = Array.from({ length: 9 }, (_, i) => `#00${i}000`)
  const r2 = validateSceneSpec(nine)
  assert.equal(r2.ok, false)
  assert.ok(r2.errors.some((e) => e.includes('2–8')))

  const bad = sampleSpec()
  bad.palette = ['red', '#12345']
  const r3 = validateSceneSpec(bad)
  assert.equal(r3.ok, false)
  assert.ok(r3.errors.some((e) => e.includes('palette[0]') && e.includes('#rgb')))
  assert.ok(r3.errors.some((e) => e.includes('palette[1]')))

  const nonStr = sampleSpec()
  nonStr.palette = ['#abc', 123]
  const r4 = validateSceneSpec(nonStr)
  assert.equal(r4.ok, false)
  assert.ok(r4.errors.some((e) => e.includes('palette[1]')))
})

test('未知 pose / bodyShape 给出支持列表', () => {
  const spec = sampleSpec()
  spec.pose = 'dancing'
  const res = validateSceneSpec(spec)
  assert.equal(res.ok, false)
  assert.ok(res.errors.some((e) => e.includes('未知 pose') && e.includes('celebrate')), res.errors.join('；'))

  const spec2 = sampleSpec()
  spec2.character.bodyShape = 'dragon'
  const res2 = validateSceneSpec(spec2)
  assert.equal(res2.ok, false)
  assert.ok(res2.errors.some((e) => e.includes('未知 bodyShape') && e.includes('humanoid')))
})

test('超长字符串与超长 props 被拒绝', () => {
  const spec = sampleSpec()
  spec.character.name = 'x'.repeat(41)
  const res = validateSceneSpec(spec)
  assert.equal(res.ok, false)
  assert.ok(res.errors.some((e) => e.includes('超长') && e.includes('character.name')))

  const spec2 = sampleSpec()
  spec2.props = Array.from({ length: 13 }, (_, i) => `道具${i}`)
  const res2 = validateSceneSpec(spec2)
  assert.equal(res2.ok, false)
  assert.ok(res2.errors.some((e) => e.includes('props')))

  const spec3 = sampleSpec()
  spec3.props = '星星'
  const res3 = validateSceneSpec(spec3)
  assert.equal(res3.ok, false)
  assert.ok(res3.errors.some((e) => e.includes('字符串数组')))
})

test('renderSceneSpecSvg 确定性:同输入两次逐字节相等,JSON 往返后仍相等', () => {
  const spec = sampleSpec()
  const a = renderSceneSpecSvg(spec)
  const b = renderSceneSpecSvg(spec)
  assert.equal(a, b)
  const c = renderSceneSpecSvg(JSON.parse(JSON.stringify(spec)))
  assert.equal(a, c)
})

test('渲染输出通过 SVG 白名单清洗(全 pose × 全体型 × 多背景)', () => {
  const poses = ['idle', 'playing', 'happy', 'surprised', 'celebrate', 'sad']
  const shapes = ['humanoid', 'animal', 'cloud', 'round']
  const backgrounds = ['森林城堡', 'outer space', '云海', '冰川', '大海', '未知草原']
  let checked = 0
  for (const pose of poses) {
    for (const shape of shapes) {
      const spec = sampleSpec()
      spec.pose = pose
      spec.character.bodyShape = shape
      spec.background = backgrounds[(poses.indexOf(pose) + shapes.indexOf(shape)) % backgrounds.length]
      const svg = renderSceneSpecSvg(spec)
      const res = sanitizeSvg(svg)
      assert.equal(res.ok, true, `${pose}/${shape}: ${res.ok === false ? res.error : ''}`)
      checked++
    }
  }
  assert.equal(checked, 24)
})

test('不同 pose / background 产生结构差异', () => {
  const happy = renderSceneSpecSvg({ ...sampleSpec(), pose: 'happy' })
  const sad = renderSceneSpecSvg({ ...sampleSpec(), pose: 'sad' })
  assert.notEqual(happy, sad)
  assert.ok(happy.includes('id="pose-happy"'))
  assert.ok(sad.includes('id="pose-sad"'))

  const celebrate = renderSceneSpecSvg({ ...sampleSpec(), pose: 'celebrate' })
  assert.ok(celebrate.includes('id="confetti"'))
  assert.ok(!happy.includes('id="confetti"'))

  const castle = renderSceneSpecSvg({ ...sampleSpec(), background: '天空中的城堡' })
  const space = renderSceneSpecSvg({ ...sampleSpec(), background: '宇宙太空' })
  assert.notEqual(castle, space)
  assert.ok(castle.includes('id="bg-castle"'))
  assert.ok(space.includes('id="bg-space"'))

  const animal = renderSceneSpecSvg({ ...sampleSpec(), character: { ...sampleSpec().character, bodyShape: 'animal' } })
  assert.ok(animal.includes('id="shape-animal"'))
})

test('尺寸参数生效并体现在 viewBox / width / height', () => {
  const svg = renderSceneSpecSvg(sampleSpec(), { width: 400, height: 300 })
  assert.ok(svg.includes('viewBox="0 0 400 300"'))
  assert.ok(svg.includes('width="400"'))
  assert.ok(svg.includes('height="300"'))
  const res = sanitizeSvg(svg)
  assert.equal(res.ok, true)
})

test('非法 spec 渲染时抛出带原因的错误', () => {
  assert.throws(() => renderSceneSpecSvg({}), /SceneSpec 校验失败/)
})
