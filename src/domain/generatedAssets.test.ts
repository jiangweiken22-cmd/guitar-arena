import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { STORY_PACKS } from './accounts'
import { AVATARS, getStageBackground, STAGE_BACKGROUNDS } from './avatar'
import { DEFAULT_CHARACTER_ASSETS, PACK_SPEAKERS } from './encouragements'
import { isPrivateLegacyAsset } from './privateAssets'
import { WORLD_THEMES } from './world'

/* 图片“走丢”最便宜的防线：把所有账号共用的角色、场景和社交回退图列成发布契约。
   用户生成媒体仍由服务端 /media 鉴权，不能在这里硬编码私有路径。 */
const SHARED_ASSETS = [
  ...['cloud-kingdom', 'crystal-castle', 'ice-kingdom', 'starlight-forest', 'starship', 'storm-castle']
    .map((id) => `account-cover-${id}-20260928-v1.jpg`),
  ...['pangda', 'momo', 'lili', 'aju', 'ameng', 'qiqi']
    .map((id) => `avatar-default-${id}-20260918-transparent-1024.webp`),
  ...['rainbow-kitty', 'phantom-kitty', 'little-cloud', 'messy-cloud', 'fox', 'dino']
    .map((id) => `avatar-${id}-20260907.webp`),
  ...['space', 'forest', 'island', 'lab', 'musicroom', 'starrynight', 'clouds']
    .flatMap((id) => [`scene-${id}-desktop-20260917.png`, `scene-${id}-mobile-20260917.png`]),
  ...[
    'guitar-theme-light-guardian',
    'guitar-theme-rainbow-pony-fantasy',
    'guitar-theme-blocks-space-adventure',
  ].flatMap((basename) => [`${basename}-desktop.webp`, `${basename}-mobile.webp`]),
  ...['light-guardian', 'rainbow-pony-fantasy', 'blocks-space-adventure']
    .flatMap((theme) => ['desktop', 'mobile'].map((orientation) => `guitar-stage-${theme}-${orientation}-20260929.webp`)),
  'scene-musicroom-desktop-20260926-v2.png',
  'scene-musicroom-mobile-20260926-v2.png',
  'scene-musicroom-desktop-20260926-v4.png',
  'scene-musicroom-mobile-20260926-v4.png',
  'scene-musicroom-desktop-20261108.webp',
  'scene-musicroom-mobile-20261108.webp',
  'login-scene-desktop-20261108.webp',
  'login-scene-desktop-20260928-v1.png',
  'login-scene-mobile-20260928-v1.png',
  'login-scene-pangda-mobile-20261003.webp',
  'login-scene-prince-desktop-20261003.webp',
  'login-scene-prince-mobile-20261003.webp',
  'adventure-map-default-desktop-20260921-v3.png',
  'adventure-map-default-mobile-20260922-v3.png',
  'egg-starlight-metronome-20260907.webp',
  'metronome-practice-empty-20260922-v1.png',
  'character-placeholder-20260918.svg',
]

const ACCOUNT_COVER_ASSETS = {
  'stage-crystal-castle': './assets/generated/account-cover-crystal-castle-20261001.png',
  'stage-starship': './assets/generated/account-cover-starship-20260928-v1.jpg',
  'stage-cloud-kingdom': './assets/generated/account-cover-cloud-kingdom-20260928-v1.jpg',
  'stage-storm-castle': './assets/generated/account-cover-storm-castle-20260928-v1.jpg',
  'stage-starlight-forest': './assets/generated/account-cover-starlight-forest-20260928-v1.jpg',
  'stage-ice-kingdom': './assets/generated/account-cover-ice-kingdom-20260928-v1.jpg',
} as const
const THEME_COVER_IDS = {
  'starlight-forest': 'stage-starlight-forest',
  'crystal-castle': 'stage-crystal-castle',
  'cloud-kingdom': 'stage-cloud-kingdom',
  'space-voyage': 'stage-starship',
  'ice-school': 'stage-ice-kingdom',
} as const

const DEDICATED_THEME_WEBP = {
  'light-guardian': {
    thumbnail: 'guitar-theme-light-guardian-desktop.webp',
    desktop: 'guitar-stage-light-guardian-desktop-20260929.webp',
    mobile: 'guitar-stage-light-guardian-mobile-20260929.webp',
  },
  'rainbow-pony-fantasy': {
    thumbnail: 'guitar-theme-rainbow-pony-fantasy-desktop.webp',
    desktop: 'guitar-stage-rainbow-pony-fantasy-desktop-20260929.webp',
    mobile: 'guitar-stage-rainbow-pony-fantasy-mobile-20260929.webp',
  },
  'brick-space-adventure': {
    thumbnail: 'guitar-theme-blocks-space-adventure-desktop.webp',
    desktop: 'guitar-stage-blocks-space-adventure-desktop-20260929.webp',
    mobile: 'guitar-stage-blocks-space-adventure-mobile-20260929.webp',
  },
} as const

function readLossyWebpDimensions(file: string): { width: number; height: number } {
  const bytes = readFileSync(join(process.cwd(), 'public/assets/generated', file))
  expect(bytes.subarray(0, 4).toString('ascii')).toBe('RIFF')
  expect(bytes.subarray(8, 12).toString('ascii')).toBe('WEBP')
  const frameHeader = Buffer.from([0x9d, 0x01, 0x2a])
  const frameOffset = bytes.indexOf(frameHeader)
  expect(frameOffset).toBeGreaterThan(0)
  return {
    width: bytes.readUInt16LE(frameOffset + 3) & 0x3fff,
    height: bytes.readUInt16LE(frameOffset + 5) & 0x3fff,
  }
}

describe('发布包共享素材', () => {
  it('默认 test/Ken 角色、场景与社交回退图都真实存在', () => {
    const missing = SHARED_ASSETS.filter((file) => !existsSync(join(process.cwd(), 'public/assets/generated', file)))
    expect(missing).toEqual([])
  })

  it('六张账号封面在舞台、故事包和世界主题目录中保持一致', () => {
    for (const [stageBgId, asset] of Object.entries(ACCOUNT_COVER_ASSETS)) {
      expect(getStageBackground(stageBgId)?.asset).toBe(asset)
      expect(STORY_PACKS.some((pack) => pack.stageBgId === stageBgId && pack.sceneAsset === asset)).toBe(true)
    }
    for (const [themeId, stageBgId] of Object.entries(THEME_COVER_IDS)) {
      expect(WORLD_THEMES.find((theme) => theme.id === themeId)?.sceneAsset).toBe(ACCOUNT_COVER_ASSETS[stageBgId])
    }
  })

  it('三套主题预览与空舞台使用独立 WebP，桌面和手机尺寸与引用准确', () => {
    for (const [themeId, assets] of Object.entries(DEDICATED_THEME_WEBP)) {
      const theme = WORLD_THEMES.find((item) => item.id === themeId)
      const desktop = `./assets/generated/${assets.desktop}`
      const mobile = `./assets/generated/${assets.mobile}`
      const thumbnail = `./assets/generated/${assets.thumbnail}`
      expect(theme?.sceneAsset).toBe(desktop)
      expect(theme?.sceneAssetMobile).toBe(mobile)
      expect(theme?.thumbnailAsset).toBe(thumbnail)
      expect(thumbnail).not.toBe(desktop)
      expect(thumbnail).not.toBe(mobile)
      expect(getStageBackground(theme?.fallbackStageId ?? '')?.asset).toBe(desktop)
      expect(getStageBackground(theme?.fallbackStageId ?? '')?.mobileAsset).toBe(mobile)
      expect(readLossyWebpDimensions(assets.thumbnail)).toEqual({ width: 1280, height: 720 })
      expect(readLossyWebpDimensions(assets.desktop)).toEqual({ width: 1280, height: 720 })
      expect(readLossyWebpDimensions(assets.mobile)).toEqual({ width: 720, height: 1280 })
    }
    expect(STAGE_BACKGROUNDS.some((stage) => stage.asset.includes('guitar-theme-') || stage.mobileAsset?.includes('guitar-theme-'))).toBe(false)
  })

  it('新旧主题、角色及舞台的运行时解析路径全部存在，包括拼接的旧版手机路径', () => {
    const assets = new Set<string>([
      ...Object.values(DEFAULT_CHARACTER_ASSETS),
      ...AVATARS.map((avatar) => avatar.asset),
      ...Object.values(PACK_SPEAKERS).flatMap((speakers) => speakers.map((speaker) => speaker.asset)),
    ])
    for (const theme of WORLD_THEMES) {
      assets.add(theme.sceneAsset)
      assets.add(theme.sceneAssetMobile ?? theme.sceneAsset)
      assets.add(theme.thumbnailAsset ?? theme.sceneAsset)
      assets.add(theme.fallbackAvatarAsset)
      expect(getStageBackground(theme.fallbackStageId)).toBeDefined()
      expect(PACK_SPEAKERS[theme.fallbackPackId]?.length).toBeGreaterThan(0)
    }
    for (const background of STAGE_BACKGROUNDS) {
      assets.add(background.asset)
      assets.add(background.mobileAsset ?? (background.id.startsWith('scene-')
        ? background.asset.replace('-desktop-', '-mobile-') : background.asset))
    }
    expect([...assets].filter((asset) => !isPrivateLegacyAsset(asset) && !existsSync(join(process.cwd(), 'public', asset.slice(2))))).toEqual([])
  })

  it('源码中的公开静态图片引用都指向真实文件', () => {
    const sourceFiles: string[] = []
    const visit = (directory: string) => {
      for (const entry of readdirSync(directory, { withFileTypes: true })) {
        const path = join(directory, entry.name)
        if (entry.isDirectory()) visit(path)
        else if (/\.(?:ts|tsx|mjs|css)$/.test(entry.name) && !/\.test\./.test(entry.name) && !entry.name.startsWith('test-')) sourceFiles.push(path)
      }
    }
    visit(join(process.cwd(), 'src'))
    visit(join(process.cwd(), 'server'))

    const referenced = new Set<string>()
    const staticAsset = /(?:\.\/|\/)?assets\/generated\/([A-Za-z0-9][A-Za-z0-9_.-]+\.(?:png|jpe?g|webp|svg))/gi
    for (const sourceFile of sourceFiles) {
      const source = readFileSync(sourceFile, 'utf8')
      for (const match of source.matchAll(staticAsset)) referenced.add(match[1])
    }

    const missing = [...referenced]
      .filter((file) => !isPrivateLegacyAsset(file) && !existsSync(join(process.cwd(), 'public/assets/generated', file)))
      .sort()
    expect(missing).toEqual([])
    expect(referenced.size).toBeGreaterThan(70)
  })
})
