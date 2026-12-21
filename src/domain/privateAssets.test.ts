import { describe, expect, it } from 'vitest'
import { isPrivateLegacyAsset, resolvePrivateAssetUrl } from './privateAssets'

describe('private legacy asset URLs', () => {
  it('uses the gated endpoint only for Ken', () => {
    expect(resolvePrivateAssetUrl('./assets/generated/avatar-yiyi-queen-20260907.webp', 'ken'))
      .toBe('/api/v1/private-assets/avatar-yiyi-queen-20260907.webp')
    expect(resolvePrivateAssetUrl('./assets/generated/avatar-yiyi-queen-20260907.webp', 'test', './assets/generated/avatar-default-pangda-20260918-transparent.png'))
      .toBe('./assets/generated/avatar-default-pangda-20260918-transparent.png')
  })

  it('leaves reviewed public artwork unchanged', () => {
    const asset = './assets/generated/avatar-default-pangda-20260918-transparent.png'
    expect(resolvePrivateAssetUrl(asset, 'ken')).toBe(asset)
    expect(isPrivateLegacyAsset(asset)).toBe(false)
    expect(isPrivateLegacyAsset('./assets/generated/chapter-banner-castle-20260918.jpg')).toBe(true)
  })
})
