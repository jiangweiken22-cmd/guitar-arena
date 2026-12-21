/** Session-gated legacy artwork used only by Ken's private world. */
const PRIVATE_LEGACY_FILES = new Set([
  'avatar-yiyi-queen-20260907.webp',
  'avatar-yiyi-guitar-20260907.webp',
  'chapter-banner-castle-20260918.jpg',
  'adventure-map-desktop-20260918.jpg',
  'adventure-map-mobile-20260918.jpg',
])

const basenameOf = (asset: string): string => asset.split(/[\\/]/).pop() ?? ''

/**
 * Convert a private legacy public-looking path to the session-gated API URL.
 * Non-Ken callers receive the supplied fallback, so a stale local profile can
 * never make an ordinary account request Ken's private media.
 */
export function resolvePrivateAssetUrl(asset: string, username: string | null | undefined, fallback = asset): string {
  const file = basenameOf(asset)
  if (!PRIVATE_LEGACY_FILES.has(file)) return asset
  if (username !== 'ken') return fallback
  return `/api/v1/private-assets/${encodeURIComponent(file)}`
}

export function isPrivateLegacyAsset(asset: string): boolean {
  return PRIVATE_LEGACY_FILES.has(basenameOf(asset))
}

export { PRIVATE_LEGACY_FILES }
