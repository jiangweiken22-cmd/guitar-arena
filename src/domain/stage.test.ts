import { describe, expect, it } from 'vitest'
import { createProgress, type Progress } from './progress'
import type { GeneratedAsset } from './assets'
import {
  DEFAULT_STAGE_HEAD_FIT,
  equipStageItem,
  equippedInSlot,
  isAssetPending,
  isOnHeadOverlayItem,
  mergeServerStagePlacements,
  ON_HEAD_WIDTH_RATIO,
  onHeadWidthRatio,
  resolveStageAssetUrl,
  setStagePlacementGeometry,
  slotForItem,
  stageHeadFitFor,
  stageItemContact,
  stageItemImageUrl,
  stagePlacements,
  STAGE_SLOT_CAPACITY,
  STAGE_SLOT_Z_INDEX,
} from './stage'

/* 2026-10-03 §一 模型变更:贴纸→皮肤、头像框→边框,全部迁出 placements 槽位
   (stage_appearance 外观槽,见 domain/appearance.ts);placements 只承载
   探险装备/彩蛋等非外观道具。 */

function assetOf(kind: GeneratedAsset['kind'], variant: string, status: GeneratedAsset['status'], assetUrl?: string): GeneratedAsset {
  return {
    id: `u|w|v1|${kind}|${variant}|h`,
    userId: 'u',
    worldId: 'w',
    kind,
    variant,
    status,
    assetUrl,
    sourcePromptHash: 'h',
    generationVersion: 'v1',
    retryCount: 0,
    createdAt: '2026-09-13T00:00:00.000Z',
    updatedAt: '2026-09-13T00:00:00.000Z',
  }
}

function progressWith(equippedItems: string[]): Progress {
  return { ...createProgress(), equippedItems, equippedItem: undefined }
}

describe('展示台固定槽位', () => {
  it('道具按类型映射到固定槽位;外观道具(皮肤/边框)不占 placements 槽位', () => {
    expect(slotForItem('skin-sun')).toBeNull() // 星光皮肤 → 皮肤(外观槽)
    expect(slotForItem('sticker-crown')).toBeNull() // 小皇冠贴纸 → 皮肤(外观槽)
    expect(slotForItem('frame-pine')).toBeNull() // 头像框 → 边框(外观槽)
    expect(slotForItem('poster-star')).toBeNull()
    expect(slotForItem('gear-tent')).toBe('floor-left')
    expect(slotForItem('gear-telescope')).toBe('floor-right')
    expect(slotForItem('gear-compass')).toBe('table')
    expect(slotForItem('frame-dawn')).toBeNull() // 合成边框也是整台外观
    expect(slotForItem('egg-golden')).toBe('atmosphere')
    expect(slotForItem('unknown-item')).toBeNull()
  })

  it('槽位层级固定且符合规格顺序', () => {
    expect(STAGE_SLOT_Z_INDEX.wall).toBe(10)
    expect(STAGE_SLOT_Z_INDEX['floor-left']).toBe(20)
    expect(STAGE_SLOT_Z_INDEX.table).toBe(30)
    expect(STAGE_SLOT_Z_INDEX.companion).toBe(40)
    expect(STAGE_SLOT_Z_INDEX.hand).toBe(60)
    expect(STAGE_SLOT_Z_INDEX.head).toBe(70)
    expect(STAGE_SLOT_Z_INDEX.atmosphere).toBe(80)
    // P8:一槽一件(与服务端 stage_placements 主键 (user_id, slot) 对齐)
    for (const capacity of Object.values(STAGE_SLOT_CAPACITY)) expect(capacity).toBe(1)
  })

  it('外观道具不再走 equipStageItem(抛错,由 equipAppearance 承接)', () => {
    expect(() => equipStageItem(progressWith([]), 'sticker-sun')).toThrow()
    expect(() => equipStageItem(progressWith([]), 'frame-pine')).toThrow()
  })

  it('同槽位装备新道具即替换旧道具(一槽一件,桌面槽)', () => {
    let state = progressWith([])
    state = equipStageItem(state, 'gear-compass')
    state = equipStageItem(state, 'gear-harmonica')
    expect(equippedInSlot(state, 'table')).toEqual(['gear-harmonica'])
    state = equipStageItem(state, 'gear-storybook')
    expect(equippedInSlot(state, 'table')).toEqual(['gear-storybook'])
  })

  it('合成边框不再进入头部槽位', () => {
    expect(() => equipStageItem(progressWith([]), 'frame-dawn')).toThrow()
    expect(equippedInSlot(progressWith(['frame-dawn']), 'head')).toEqual([])
  })

  it('再次装备同一道具视为取下', () => {
    let state = progressWith([])
    state = equipStageItem(state, 'gear-tent')
    state = equipStageItem(state, 'gear-tent')
    expect(state.equippedItems).toEqual([])
  })

  it('替换只影响同槽位,其他槽位装备保留', () => {
    let state = progressWith([])
    state = equipStageItem(state, 'gear-tent')
    state = equipStageItem(state, 'gear-compass')
    state = equipStageItem(state, 'gear-harmonica')
    expect(equippedInSlot(state, 'floor-left')).toEqual(['gear-tent'])
    expect(equippedInSlot(state, 'table')).toEqual(['gear-harmonica'])
  })

  it('海报边框不参与展示台,装备时抛错', () => {
    expect(() => equipStageItem(progressWith([]), 'poster-star')).toThrow(/海报/)
  })

  it('stagePlacements 输出规格字段并关联素材记录(非外观道具)', () => {
    const assets = [assetOf('shop-stage-item', 'gear-tent', 'ready', 'http://bridge/v1/tent.webp')]
    const placements = stagePlacements(progressWith(['gear-tent', 'frame-dawn', 'poster-star']), assets)
    expect(placements).toHaveLength(1) // 海报边框和合成相框均被过滤
    expect(placements[0]).toMatchObject({
      itemId: 'gear-tent',
      generatedAssetId: assets[0].id,
      slot: 'floor-left',
      zIndex: 20,
      scale: 1,
      offsetX: 0,
      offsetY: 0,
    })
  })

  it('舞台道具图片:专属素材 ready 用生成图,生成中回退缩略图', () => {
    const ready = [assetOf('shop-stage-item', 'gear-tent', 'ready', 'http://bridge/v1/tent.webp')]
    expect(stageItemImageUrl(ready, 'gear-tent', './thumb/tent.png')).toBe('http://bridge/v1/tent.webp')
    const pending = [assetOf('shop-stage-item', 'gear-tent', 'generating')]
    expect(stageItemImageUrl(pending, 'gear-tent', './thumb/tent.png')).toBe('./thumb/tent.png')
    expect(stageItemImageUrl([], 'gear-tent', './thumb/tent.png')).toBe('./thumb/tent.png')
  })

  it('resolveStageAssetUrl 与 isAssetPending 按记录状态工作', () => {
    const assets = [
      assetOf('stage', 'main', 'ready', 'http://bridge/v1/stage.jpg'),
      assetOf('avatar-idle', 'main', 'generating'),
    ]
    expect(resolveStageAssetUrl(assets, 'stage', 'main', './fallback.jpg')).toBe('http://bridge/v1/stage.jpg')
    expect(resolveStageAssetUrl(assets, 'companion', 'companion-1', './fallback.png')).toBe('./fallback.png')
    expect(isAssetPending(assets, 'avatar-idle', 'main')).toBe(true)
    expect(isAssetPending(assets, 'stage', 'main')).toBe(false)
    expect(isAssetPending(assets, 'companion', 'companion-1')).toBe(false)
  })

  it('合成边框也不走角色贴身图层', () => {
    expect(stageItemContact('frame-dawn')).toBe('standalone')
    expect(stageItemContact('frame-pine')).toBe('standalone') // 商店头像框 → 边框(独立层)
    expect(stageItemContact('sticker-sun')).toBe('standalone') // 贴纸 → 皮肤
    expect(stageItemContact('sticker-crown')).toBe('standalone') // 皇冠贴纸 → 皮肤
    expect(stageItemContact('gear-tent')).toBe('standalone')
    expect(stageItemContact('egg-golden')).toBe('standalone')
    expect(stageItemContact('poster-star')).toBe('standalone') // 不上展示台
  })

  it('服务端摆放合并:服务端管理道具以 /stage 为准,本地独有道具在槽位空闲时保留', () => {
    // 旧本地状态中的合成相框暂由外观迁移层处理，摆放合并本身不渲染它。
    const local = progressWith(['gear-compass', 'frame-dawn', 'poster-star'])
    // 服务端:table 槽是 gear-harmonica(本地 gear-compass 已被替换/卸下)
    const merged = mergeServerStagePlacements(local, [{ slot: 'table', itemId: 'gear-harmonica' }])
    expect(merged.equippedItems).toContain('gear-harmonica')
    expect(merged.equippedItems).not.toContain('gear-compass') // 服务端管理道具不在摆放里 = 已卸下
    expect(merged.equippedItems).toContain('frame-dawn') // 之后由外观迁移移入 border 槽
    expect(merged.equippedItems).toContain('poster-star') // 海报边框不上展示台,原样保留
    expect(merged.equippedItem).toBeUndefined()
  })

  it('服务端摆放合并不会把旧合成相框放回 head 槽', () => {
    const local = progressWith(['frame-dawn'])
    const merged = mergeServerStagePlacements(local, [{ slot: 'table', itemId: 'gear-compass' }])
    expect(merged.equippedItems).toEqual(['gear-compass', 'frame-dawn'])
    expect(stagePlacements(merged, []).map((row) => row.itemId)).toEqual(['gear-compass'])
  })
})

describe('头顶覆盖道具(皇冠类)比例体系', () => {
  /* 2026-10-03 §一 后皇冠贴纸已迁移为皮肤;比例函数仍供任何含 crown 的头顶道具复用 */
  it('只有 id 含 crown 的道具是头顶覆盖道具,边框/墙面道具不是', () => {
    expect(isOnHeadOverlayItem('sticker-crown')).toBe(true)
    expect(isOnHeadOverlayItem('frame-pine')).toBe(false)
    expect(isOnHeadOverlayItem('sticker-sun')).toBe(false)
  })

  it('头顶道具宽度 = 主角头宽 × 0.55(比例,不硬编码像素)', () => {
    expect(ON_HEAD_WIDTH_RATIO).toBe(0.55)
    expect(onHeadWidthRatio('sticker-crown')).toBeCloseTo(DEFAULT_STAGE_HEAD_FIT.widthRatio * 0.55, 5)
    expect(onHeadWidthRatio('sticker-crown', 'unknown-character')).toBeCloseTo(DEFAULT_STAGE_HEAD_FIT.widthRatio * 0.55, 5)
  })

  it('不同主角头宽不同:胖哒头大,皇冠也更大;无头型数据用默认比例', () => {
    const pangda = stageHeadFitFor('pangda')
    expect(pangda.widthRatio).toBeGreaterThan(DEFAULT_STAGE_HEAD_FIT.widthRatio)
    expect(onHeadWidthRatio('sticker-crown', 'pangda')).toBeGreaterThan(onHeadWidthRatio('sticker-crown'))
    expect(onHeadWidthRatio('sticker-crown', 'pangda')).toBeCloseTo(pangda.widthRatio * 0.55, 5)
    expect(stageHeadFitFor('nobody')).toEqual(DEFAULT_STAGE_HEAD_FIT)
    expect(stageHeadFitFor(undefined)).toEqual(DEFAULT_STAGE_HEAD_FIT)
  })

  it('自由摆放几何:stagePlacements 读 stageLayout;set/clamp 写入与复位;mergeServerStagePlacements 合入服务端几何', () => {
    const base = progressWith(['gear-tent', 'frame-dawn'])
    const laid = setStagePlacementGeometry(base, 'gear-tent', { scale: 1.6, offsetX: 120, offsetY: -40 })
    const placements = stagePlacements(laid, [])
    const sticker = placements.find((placement) => placement.itemId === 'gear-tent')
    expect(sticker?.scale).toBe(1.6)
    expect(sticker?.offsetX).toBe(120)
    expect(sticker?.offsetY).toBe(-40)
    /* 未设置的道具保持默认 1/0/0 */
    expect(placements.find((placement) => placement.itemId === 'frame-dawn')).toBeUndefined()

    /* 越界钳制(与 STAGE_GEOMETRY_LIMITS 同口径) */
    const clamped = setStagePlacementGeometry(base, 'gear-tent', { scale: 99, offsetX: -9999, offsetY: 9999 })
    const layout = clamped.stageLayout?.['gear-tent']
    expect(layout).toEqual({ scale: 2.5, offsetX: -400, offsetY: 260 })

    /* 复位传 undefined → 移除自定义几何 */
    const reset = setStagePlacementGeometry(laid, 'gear-tent', undefined)
    expect(reset.stageLayout?.['gear-tent']).toBeUndefined()

    /* 服务端几何合入(权威):merge 携带 scale/offset 的行写入 stageLayout */
    const merged = mergeServerStagePlacements(base, [{ slot: 'floor-left', itemId: 'gear-tent', scale: 1.3, offsetX: 50, offsetY: 20 }])
    expect(merged.stageLayout?.['gear-tent']).toEqual({ scale: 1.3, offsetX: 50, offsetY: 20 })
  })
})
