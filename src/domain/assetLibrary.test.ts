import { existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, expect, it } from 'vitest'

import { CHEST_ASSET_STATES } from '../lib/api/chests'
import { SHOP_ITEMS } from './progress'
import { BASE_STAGE_ITEM_VARIANTS } from './assets'
import {
  BASE_STAGE_ITEM_BITMAPS,
  CHEST_STATE_BITMAPS,
  CRAFTED_FRAME_BITMAPS,
  GENERIC_BITMAPS,
  itemThumbnail,
  itemThumbnailChain,
  SHOP_ITEM_BITMAPS,
} from './assetLibrary'

const publicFile = (src: string) => resolve(dirname(fileURLToPath(import.meta.url)), '../../public', src.replace(/^\.\//, ''))

/** 链尾(通用兜底位图)必须真实存在;链首可以是 20260916 批次约定路径(生成中,onError 会降级)。 */
const expectChainTailExists = (srcs: readonly string[]) => {
  const tail = srcs[srcs.length - 1]
  expect(existsSync(publicFile(tail)), `兜底位图应存在: ${tail}`).toBe(true)
}

describe('assetLibrary 静态位图映射', () => {
  it('GENERIC_BITMAPS 全部真实存在(回退链终点专用)', () => {
    for (const src of Object.values(GENERIC_BITMAPS)) {
      expect(existsSync(publicFile(src)), `通用兜底位图应存在: ${src}`).toBe(true)
    }
  })

  it('宝箱五状态全覆盖,回退链尾均为已存在位图', () => {
    expect(Object.keys(CHEST_STATE_BITMAPS).sort()).toEqual([...CHEST_ASSET_STATES].sort())
    for (const srcs of Object.values(CHEST_STATE_BITMAPS)) {
      expect(srcs.length).toBeGreaterThan(0)
      expectChainTailExists(srcs)
    }
    /* 链首为 20261001 原型批次抠图版,并存期 20260916/20260907 批次居中兜底 */
    expect(CHEST_STATE_BITMAPS.closed[0]).toBe('./assets/generated/prototype-chest-closed-20261001-transparent.png')
    expect(CHEST_STATE_BITMAPS.open[0]).toBe('./assets/generated/prototype-chest-open-20261001-transparent.png')
    expect(CHEST_STATE_BITMAPS.shaking[0]).toBe('./assets/generated/prototype-chest-shaking-20261001-transparent.png')
    expect(CHEST_STATE_BITMAPS.ajar[0]).toBe('./assets/generated/prototype-chest-ajar-20261001-transparent.png')
    expect(CHEST_STATE_BITMAPS['reward-reveal'][0]).toBe('./assets/generated/prototype-chest-reward-reveal-20261001-transparent.png')
  })

  it('商城目录每个道具都有缩略位图且文件真实存在', () => {
    for (const item of SHOP_ITEMS) {
      const bitmap = (SHOP_ITEM_BITMAPS as Record<string, { src: string } | undefined>)[item.id]
      expect(bitmap, `商城道具缺位图映射: ${item.id}`).toBeTruthy()
      expect(existsSync(publicFile(bitmap!.src)), `商城位图应存在: ${bitmap!.src}`).toBe(true)
    }
  })

  it('十一套皮肤缩略图按 skinId 独立映射', () => {
    const skins = SHOP_ITEMS.filter((item) => item.kind === 'skin')
    const sources = skins.map((item) => SHOP_ITEM_BITMAPS[item.id]?.src)
    expect(sources.every(Boolean)).toBe(true)
    expect(new Set(sources).size).toBe(skins.length)
  })

  it('旧外观别名继续可读但沿用皮肤/边框的用户可见标签', () => {
    expect(SHOP_ITEM_BITMAPS['sticker-sun'].alt).toBe('星光皮肤')
    expect(SHOP_ITEM_BITMAPS['frame-pine'].alt).toBe('星辉边框')
  })

  it('展示台商城徽章使用独立无丝带新素材', () => {
    for (const id of ['gold', 'silver', 'diamond']) {
      const src = SHOP_ITEM_BITMAPS[`badge-${id}`].src
      expect(src).toBe(`./assets/generated/prototype-stage-badge-${id}-note-20261007-v2.png`)
      expect(existsSync(publicFile(src))).toBe(true)
    }
  })

  it('商城徽章目录覆盖五种新增无丝带素材', () => {
    const expected: Record<string, string> = {
      rainbow: '彩虹音符徽章',
      moon: '月光音符徽章',
      forest: '森林音符徽章',
      rhythm: '节拍音符徽章',
      startrail: '星轨音符徽章',
    }
    for (const [id, alt] of Object.entries(expected)) {
      const item = SHOP_ITEMS.find((entry) => entry.id === `badge-${id}`)
      expect(item?.kind).toBe('badge')
      expect(item?.name).toBe(alt)
      const bitmap = SHOP_ITEM_BITMAPS[`badge-${id}`]
      expect(bitmap?.alt).toBe(alt)
      expect(bitmap?.src).toBe(`./assets/generated/prototype-stage-badge-${id}-note-20261007-v1.png`)
      expect(existsSync(publicFile(bitmap!.src))).toBe(true)
    }
  })

  it('基础展示台道具按 20260916 批次约定引用,链尾为已存在通用位图', () => {
    for (const variant of BASE_STAGE_ITEM_VARIANTS) {
      const srcs = BASE_STAGE_ITEM_BITMAPS[variant]
      expect(srcs, `基础展示台道具缺位图映射: ${variant}`).toBeTruthy()
      expect(srcs[0]).toBe(`./assets/generated/${variant}-20260916.webp`)
      expectChainTailExists(srcs)
    }
  })

  it('itemThumbnailChain:商城/合成框/基础道具/未知 id 四级解析', () => {
    expect(itemThumbnailChain('skin-sun').srcs).toEqual([SHOP_ITEM_BITMAPS['skin-sun'].src])
    expect(itemThumbnailChain('frame-dawn').srcs).toEqual([CRAFTED_FRAME_BITMAPS['frame-dawn'].src])
    expect(itemThumbnailChain('music-stand').srcs).toEqual(BASE_STAGE_ITEM_BITMAPS['music-stand'])
    const unknown = itemThumbnailChain('no-such-item')
    expect(unknown.srcs).toEqual([GENERIC_BITMAPS.stageItem])
    expect(itemThumbnail('no-such-item')).toEqual({ src: GENERIC_BITMAPS.stageItem, alt: '展示台道具' })
  })
})
