import { describe, expect, it } from 'vitest'
import { createProgress } from './progress'
import { avatarInventoryId } from './avatar'
import { craftItem, getItemRecipe, ITEM_RECIPES, recipeOutputInventoryId } from './itemCraft'

describe('item recipe catalog', () => {
  it('ships the four agreed recipes', () => {
    expect(ITEM_RECIPES.map((recipe) => recipe.id)).toEqual([
      'recipe-minion', 'recipe-doraemon', 'recipe-frame-dawn', 'recipe-golden-egg'
    ])
  })

  it('matches the agreed inputs, costs and outputs', () => {
    const minion = getItemRecipe('recipe-minion')!
    expect(minion.inputs).toEqual(['skin-magic-note', 'border-lemon-goggle'])
    expect(minion.pointsCost).toBe(30)
    expect(minion.output).toEqual({ kind: 'avatar', avatarId: 'minion' })
    expect(recipeOutputInventoryId(minion)).toBe('avatar-minion')

    const doraemon = getItemRecipe('recipe-doraemon')!
    expect(doraemon.inputs).toEqual(['skin-snowflake', 'border-ice-crystal'])
    expect(doraemon.pointsCost).toBe(30)
    expect(doraemon.output).toEqual({ kind: 'avatar', avatarId: 'doraemon' })

    const frame = getItemRecipe('recipe-frame-dawn')!
    expect(frame.inputs).toEqual(['border-pine', 'border-firefly'])
    expect(frame.pointsCost).toBe(40)
    expect(frame.output).toEqual({ kind: 'item', itemId: 'frame-dawn' })
    expect(frame.resultAsset).toBe('./assets/generated/prototype-stage-frame-dawn-20261006-v6.png')

    const egg = getItemRecipe('recipe-golden-egg')!
    expect(egg.inputs).toEqual(['skin-rainbow-kitty', 'skin-moon', 'skin-rainbow-cloud'])
    expect(egg.pointsCost).toBe(0)
    expect(egg.output).toEqual({ kind: 'item', itemId: 'egg-golden' })
    expect(egg.resultAsset).toBe('./assets/generated/egg-golden-20260907.webp')
  })
})

describe('craftItem', () => {
  it('consumes the inputs and points, then unlocks the craft-only companion', () => {
    let state = {
      ...createProgress(),
      points: 50,
      inventory: ['skin-magic-note', 'border-lemon-goggle', 'skin-sun']
    }

    state = craftItem(state, 'recipe-minion')

    expect(state.points).toBe(20)
    expect(state.inventory).toEqual(['skin-sun', avatarInventoryId('minion')])
  })

  it('crafts the dawn frame without touching an unrelated equipped item', () => {
    let state = {
      ...createProgress(),
      points: 100,
      inventory: ['border-pine', 'border-firefly', 'poster-star'],
      equippedItem: 'poster-star'
    }

    state = craftItem(state, 'recipe-frame-dawn')

    expect(state.points).toBe(60)
    expect(state.inventory).toEqual(['poster-star', 'frame-dawn'])
    expect(state.equippedItem).toBe('poster-star')
  })

  it('unequips an input item that was consumed by the recipe', () => {
    let state = {
      ...createProgress(),
      inventory: ['skin-rainbow-kitty', 'skin-moon', 'skin-rainbow-cloud'],
      equippedItem: 'skin-moon'
    }

    state = craftItem(state, 'recipe-golden-egg')

    expect(state.inventory).toEqual(['egg-golden'])
    expect(state.equippedItem).toBeUndefined()
  })

  it('removes consumed inputs from equippedItems while keeping the rest equipped', () => {
    let state = {
      ...createProgress(),
      inventory: ['skin-rainbow-kitty', 'skin-moon', 'skin-rainbow-cloud', 'skin-sun'],
      equippedItems: ['skin-moon', 'skin-sun']
    }

    state = craftItem(state, 'recipe-golden-egg')

    expect(state.inventory).toEqual(['skin-sun', 'egg-golden'])
    expect(state.equippedItems).toEqual(['skin-sun'])
  })

  it('removes consumed inputs from both legacy and multi-slot equipment', () => {
    let state = {
      ...createProgress(),
      points: 100,
      inventory: ['border-pine', 'border-firefly', 'poster-star'],
      equippedItem: 'border-pine',
      equippedItems: ['border-firefly', 'poster-star']
    }

    state = craftItem(state, 'recipe-frame-dawn')

    expect(state.equippedItem).toBeUndefined()
    expect(state.equippedItems).toEqual(['poster-star'])
  })

  it('names the missing materials in Chinese when inputs are incomplete', () => {
    const state = { ...createProgress(), points: 100, inventory: ['skin-magic-note'] }

    expect(() => craftItem(state, 'recipe-minion')).toThrow(/材料不足/)
    expect(() => craftItem(state, 'recipe-minion')).toThrow(/星际飞船边框/)
    expect(state.inventory).toEqual(['skin-magic-note'])
  })

  it('refuses crafting without enough points', () => {
    const state = {
      ...createProgress(),
      points: 10,
      inventory: ['skin-snowflake', 'border-ice-crystal']
    }

    expect(() => craftItem(state, 'recipe-doraemon')).toThrow(/积分不足/)
  })

  it('refuses to craft the same result twice', () => {
    let state = {
      ...createProgress(),
      inventory: ['skin-rainbow-kitty', 'skin-moon', 'skin-rainbow-cloud']
    }
    state = craftItem(state, 'recipe-golden-egg')

    expect(() => craftItem(state, 'recipe-golden-egg')).toThrow(/已经合成过/)
  })

  it('rejects unknown recipes', () => {
    expect(() => craftItem(createProgress(), 'recipe-phoenix')).toThrow(/未找到该合成配方/)
  })
})
