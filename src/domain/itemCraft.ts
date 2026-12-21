import { normalizeCatalogItemId, SHOP_ITEMS, type Progress } from './progress'
import { avatarInventoryId } from './avatar'

/**
 * 道具合成配方目录（一一女王大冒险主题）。
 * 输入均为 inventory 中的道具 id，合成时消耗；输出为新道具或解锁主角。
 * 所有消耗与产出都是确定性的，没有随机。
 */
export type ItemRecipeOutput =
  | { kind: 'avatar'; avatarId: string }
  | { kind: 'item'; itemId: string }

export type ItemRecipe = {
  id: string
  name: string
  /** 需要的输入道具 id（各消耗一个）。 */
  inputs: string[]
  /** 额外消耗的积分。 */
  pointsCost: number
  output: ItemRecipeOutput
  /** 合成结果的展示名与素材路径。 */
  resultName: string
  resultAsset: string
}

export const ITEM_RECIPES: ItemRecipe[] = [
  {
    id: 'recipe-minion',
    // 风味说明：魔法音符 + 星际飞船（输入道具 id 不变，仅商店展示名随换皮更新）。
    // IP 替代(20261001)：小黄人退役 → 原创星星小伙伴(avatar-star-buddy)。
    name: '星星与飞船的召唤',
    inputs: ['skin-magic-note', 'border-lemon-goggle'],
    pointsCost: 30,
    output: { kind: 'avatar', avatarId: 'minion' },
    resultName: '星星小伙伴',
    resultAsset: './assets/generated/avatar-star-buddy-20261002-transparent.png'
  },
  {
    id: 'recipe-doraemon',
    // IP 替代(20261001)：哆啦A梦退役 → 原创机器猫(avatar-robot-cat)。
    name: '冰雪时光机',
    inputs: ['skin-snowflake', 'border-ice-crystal'],
    pointsCost: 30,
    output: { kind: 'avatar', avatarId: 'doraemon' },
    resultName: '机器猫伙伴',
    resultAsset: './assets/generated/avatar-robot-cat-20261001-transparent.png'
  },
  {
    id: 'recipe-frame-dawn',
    name: '星桥晨曦边框',
    inputs: ['border-pine', 'border-firefly'],
    pointsCost: 40,
    output: { kind: 'item', itemId: 'frame-dawn' },
    resultName: '星桥晨曦边框',
    resultAsset: './assets/generated/prototype-stage-frame-dawn-20261006-v6.png'
  },
  {
    id: 'recipe-golden-egg',
    name: '星星的金色惊喜',
    inputs: ['skin-rainbow-kitty', 'skin-moon', 'skin-rainbow-cloud'],
    pointsCost: 0,
    output: { kind: 'item', itemId: 'egg-golden' },
    resultName: '金色惊喜蛋',
    resultAsset: './assets/generated/egg-golden-20260907.webp'
  },
]

export function getItemRecipe(recipeId: string): ItemRecipe | undefined {
  return ITEM_RECIPES.find((recipe) => recipe.id === recipeId)
}

/** 合成结果的 inventory 凭证 id。 */
export function recipeOutputInventoryId(recipe: ItemRecipe): string {
  return recipe.output.kind === 'avatar' ? avatarInventoryId(recipe.output.avatarId) : recipe.output.itemId
}

function itemDisplayName(itemId: string): string {
  return SHOP_ITEMS.find((item) => item.id === itemId)?.name ?? itemId
}

/**
 * 执行合成：校验输入齐全与积分足够，消耗输入道具（若装备中则卸下），
 * 扣积分，把输出凭证放入 inventory（道具 id 或 avatar-<id> 主角凭证）。
 * 任何校验失败都抛出中文错误且不改数据。
 */
export function craftItem(progress: Progress, recipeId: string): Progress {
  const recipe = getItemRecipe(recipeId)
  if (!recipe) throw new Error('未找到该合成配方')

  const outputId = recipeOutputInventoryId(recipe)
  if (progress.inventory.map(normalizeCatalogItemId).includes(normalizeCatalogItemId(outputId))) throw new Error(`已经合成过${recipe.resultName}啦`)

  const inventory = progress.inventory.map(normalizeCatalogItemId)
  const missing = recipe.inputs.filter((itemId) => !inventory.includes(itemId))
  if (missing.length > 0) {
    throw new Error(`材料不足，还缺少：${missing.map(itemDisplayName).join('、')}`)
  }
  if (progress.points < recipe.pointsCost) throw new Error('积分不足，先去练琴打卡攒积分吧')

  // 每种输入各消耗一个。
  const remaining = [...inventory]
  for (const itemId of recipe.inputs) {
    remaining.splice(remaining.indexOf(itemId), 1)
  }

  return {
    ...progress,
    points: progress.points - recipe.pointsCost,
    inventory: [...remaining, outputId],
    equippedItem:
      progress.equippedItem && recipe.inputs.includes(normalizeCatalogItemId(progress.equippedItem))
        ? undefined
        : progress.equippedItem,
    equippedItems: progress.equippedItems
      ? progress.equippedItems.filter((itemId) => !recipe.inputs.includes(normalizeCatalogItemId(itemId)))
      : progress.equippedItems
  }
}
