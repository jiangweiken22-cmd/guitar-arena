/**
 * Session-gated legacy artwork.
 *
 * Ken's older character/world illustrations are kept beside the server in the
 * release package, not under the nginx-served dist/ tree.  The exact filename
 * allowlist below is the authorization boundary: an active Ken session may
 * read these files; every other account gets the same 404 as a missing file.
 */

import path from 'node:path'
import { requireUser, sendJson } from './http.mjs'
import { sendMediaFile } from './routes-media.mjs'

const PRIVATE_ASSET_FILES = new Set([
  'avatar-yiyi-queen-20260907.webp',
  'avatar-yiyi-guitar-20260907.webp',
  'chapter-banner-castle-20260918.jpg',
  'adventure-map-desktop-20260918.jpg',
  'adventure-map-mobile-20260918.jpg',
  /* 2026-10-03 计划 A:ken 私有主角(一一女王)的 11 套官方皮肤成套动图 */
  'skin-private-yiyi-queen-sun-v1.gif',
  'skin-private-yiyi-queen-rainbow-kitty-v1.gif',
  'skin-private-yiyi-queen-moon-v1.gif',
  'skin-private-yiyi-queen-rainbow-cloud-v1.gif',
  'skin-private-yiyi-queen-magic-note-v1.gif',
  'skin-private-yiyi-queen-snowflake-v1.gif',
  'skin-private-yiyi-queen-star-candy-v1.gif',
  'skin-private-yiyi-queen-crown-v1.gif',
  'skin-private-yiyi-queen-magic-wand-v1.gif',
  'skin-private-yiyi-queen-crystal-gem-v1.gif',
  'skin-private-yiyi-queen-mini-ship-v1.gif',
  /* v2:同一透明母版的五帧轻微呼吸动画,供鉴权展示台使用。 */
  ...['sun', 'rainbow-kitty', 'moon', 'rainbow-cloud', 'magic-note', 'snowflake', 'star-candy', 'crown', 'magic-wand', 'crystal-gem', 'mini-ship']
    .map((id) => `skin-private-yiyi-queen-${id}-v3.gif`),
])

const PRIVATE_ASSET_ROOT = 'public/assets/generated'

/**
 * Route-specific authorization is intentionally stricter than the admin role:
 * these files are Ken's private legacy world and are not shared with admins or
 * other learners.  Returning 404 avoids making the allowlist enumerable.
 */
export function handlePrivateAsset(db, req, res, _url, params, ctx) {
  const session = requireUser(db, req)
  const file = params?.file ?? ''
  if (session.row.username !== 'ken' || !PRIVATE_ASSET_FILES.has(file)) {
    return sendJson(res, 404, { error: '素材不存在' })
  }

  // The release keeps private files in public/ for the server-side poster
  // reference pipeline.  nginx serves dist/ only, so this directory is never
  // publicly reachable without this handler.
  const root = ctx?.privateAssetDir ?? path.resolve(process.cwd(), PRIVATE_ASSET_ROOT)
  return sendMediaFile(res, file, root, 'no-store', req)
}

export const privateAssetRoutes = [
  { method: 'GET', path: '/api/v1/private-assets/:file', handler: handlePrivateAsset },
  { method: 'HEAD', path: '/api/v1/private-assets/:file', handler: handlePrivateAsset },
]

export { PRIVATE_ASSET_FILES }
