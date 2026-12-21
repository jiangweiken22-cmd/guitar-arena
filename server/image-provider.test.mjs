/**
 * 图片供应商链(image-provider.mjs,MiniMax 唯一运行时图片主链):
 * - 环境变量与显式 order 都不能把运行时图片切回 Kimi;
 * - MiniMax 成功如实返回 provider/格式，失败保留原始结构化错误;
 * - AI 暂停在链入口统一拦截(KIMI_PAUSED);
 * - 显式 svg 拒绝新生成，历史 SVG 只保留读取兼容。
 */

import assert from 'node:assert/strict'
import test from 'node:test'
import { publishConfigChanges, getConfigRevision } from './config-center.mjs'
import { openDatabase } from './db.mjs'
import { createImageProvider, imageProviderOrder, withFormatExtension } from './image-provider.mjs'
import { MinimaxImageError } from './minimax-image.mjs'

function stubProvider(id, behavior) {
  return {
    id,
    modelVersion: `${id}-model`,
    calls: [],
    async generate(input) {
      this.calls.push(input)
      return behavior(input)
    },
  }
}

function okResult(providerId, extra = {}) {
  return {
    assetPath: `u/w/kind-variant.${providerId === 'minimax' ? 'jpg' : 'webp'}`,
    modelVersion: `${providerId}-model`, promptHash: 'ph', inputHash: 'ih',
    width: 1024, height: 1024, format: providerId === 'minimax' ? 'jpg' : 'webp', cached: false,
    ...extra,
  }
}

const INPUT = {
  task: {
    userId: 'u', worldId: 'w', generationVersion: 'g', kind: 'equipment', variant: 'v', idempotencyKey: 'k',
  },
  prompt: 'a tent', width: 1024, height: 1024, format: 'webp', transparent: true,
  assetRelativePath: 'u/w/equipment-v.webp',
}

function chain(kimi, minimax, extra = {}) {
  return createImageProvider({ kimiProvider: kimi, minimaxProvider: minimax, ...extra })
}

test('运行时默认只使用 MiniMax；环境变量不能把生产图片链切回 Kimi', () => {
  assert.deepEqual(imageProviderOrder({}), ['minimax'])
  assert.deepEqual(imageProviderOrder({ TINGXIAN_IMAGE_PROVIDER_ORDER: 'kimi,minimax' }), ['minimax'])
  assert.deepEqual(imageProviderOrder({ TINGXIAN_IMAGE_PROVIDER_ORDER: 'kimi' }), ['minimax'])
  assert.deepEqual(imageProviderOrder({ TINGXIAN_IMAGE_PROVIDER_ORDER: 'nonsense' }), ['minimax'])
})

test('MiniMax 主链成功:provider=minimax,扩展名原生 .jpg,Kimi 零调用', async () => {
  const minimax = stubProvider('minimax', () => okResult('minimax'))
  const kimi = stubProvider('kimi', () => { throw new Error('不应被调用') })
  const result = await chain(kimi, minimax).generate(INPUT)
  assert.equal(result.provider, 'minimax')
  assert.equal(result.degraded, false)
  assert.equal(minimax.calls[0].format, 'jpg')
  assert.equal(minimax.calls[0].assetRelativePath, 'u/w/equipment-v.jpg', '主链原生格式')
  assert.equal(kimi.calls.length, 0)
})

test('MiniMax 不可用时不调用 Kimi 图片接口，原始错误诚实返回', async () => {
  for (const code of ['MINIMAX_UNAVAILABLE', 'MINIMAX_RATE_LIMIT', 'MINIMAX_BAD_OUTPUT']) {
    const minimax = stubProvider('minimax', () => { throw new MinimaxImageError(code, `${code} detail`) })
    const kimi = stubProvider('kimi', () => { throw new Error('运行时不应调用 Kimi 图片接口') })
    await assert.rejects(() => chain(kimi, minimax).generate(INPUT), (error) => error.code === code)
    assert.equal(kimi.calls.length, 0)
  }
})

test('显式 order 不能把运行时链切回 Kimi；仅允许 MiniMax', async () => {
  const minimax = stubProvider('minimax', () => okResult('minimax'))
  const kimi = stubProvider('kimi', () => { throw new Error('运行时不应调用 Kimi 图片接口') })
  const result = await chain(kimi, minimax, { order: ['kimi', 'minimax'] }).generate(INPUT)
  assert.equal(result.provider, 'minimax')
  assert.equal(kimi.calls.length, 0)
})

test('TASK_INVALID / ASSET_TOO_LARGE 不降级,直接抛且不消耗下一家', async () => {
  for (const code of ['MINIMAX_TASK_INVALID', 'ASSET_TOO_LARGE']) {
    const minimax = stubProvider('minimax', () => { throw new MinimaxImageError(code, `${code} detail`) })
    const kimi = stubProvider('kimi', () => { throw new Error('不应被调用') })
    await assert.rejects(() => chain(kimi, minimax).generate(INPUT), (error) => error.code === code)
    assert.equal(kimi.calls.length, 0, `${code} 不触发降级`)
  }
})

test('AI 暂停:链入口统一 KIMI_PAUSED,不消耗任何供应商', async () => {
  const db = openDatabase(':memory:')
  try {
    publishConfigChanges(db, { expectedRevision: getConfigRevision(db), changes: { 'ai.paused': true }, actorId: null })
    const minimax = stubProvider('minimax', () => okResult('minimax'))
    const kimi = stubProvider('kimi', () => okResult('kimi'))
    await assert.rejects(
      () => createImageProvider({ db, kimiProvider: kimi, minimaxProvider: minimax }).generate(INPUT),
      (error) => error.code === 'KIMI_PAUSED',
    )
    assert.equal(minimax.calls.length, 0)
    assert.equal(kimi.calls.length, 0)
  } finally {
    db.close()
  }
})

test('显式 svg:运行时拒绝，不再进入 Kimi SVG 生图链', async () => {
  const kimi = stubProvider('kimi', () => { throw new Error('运行时不应调用 Kimi 图片接口') })
  const minimax = stubProvider('minimax', () => { throw new Error('运行时不应调用 MiniMax') })
  await assert.rejects(
    () => chain(kimi, minimax).generate({ ...INPUT, format: 'svg', assetRelativePath: 'u/w/poster.svg' }),
    (error) => error.code === 'IMAGE_FORMAT_UNSUPPORTED',
  )
  assert.equal(kimi.calls.length, 0)
  assert.equal(minimax.calls.length, 0)
})

test('withFormatExtension:扩展名替换与无扩展名追加', () => {
  assert.equal(withFormatExtension('u/w/equipment-v.webp', 'jpg'), 'u/w/equipment-v.jpg')
  assert.equal(withFormatExtension('u/w/poster-visual', 'jpg'), 'u/w/poster-visual.jpg')
  assert.equal(withFormatExtension('u/w/a.b.webp', 'png'), 'u/w/a.b.png')
})
