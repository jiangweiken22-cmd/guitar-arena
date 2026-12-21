import { readFileSync } from 'node:fs'
import { expect, it } from 'vitest'

const settingsSource = () => readFileSync(`${process.cwd()}/src/views/SettingsPage.tsx`, 'utf8')

it('桌面设置的练习伙伴入口占半行，与其他完整卡片同宽', () => {
  const css = readFileSync(`${process.cwd()}/src/views/settings.css`, 'utf8')
  const desktop = css.slice(css.indexOf('@media (min-width: 1024px)'))

  // A missing span leaves this late-added card in a single narrow grid track.
  expect(desktop).toMatch(/\.set-card-friends\s*\{[^}]*grid-column:\s*span 3;[^}]*order:\s*8;/)
})

it('没有私人故事卡时，设置页使用完整双列，不遗留六列网格空轨', () => {
  const css = readFileSync(`${process.cwd()}/src/views/settings.css`, 'utf8')
  const desktop = css.slice(css.indexOf('@media (min-width: 1024px)'))
  expect(desktop).toMatch(/\.view-settings:not\(:has\(\.set-card-story\)\) \.set-card\s*\{[^}]*grid-column:\s*span 3;/)
})

it('设置页角色预览与首页共用花名册，而不是按故事包名称猜图', () => {
  const source = settingsSource()
  expect(source).toContain('const squad = useSquadCharacters(progress)')
  expect(source).toContain('squad.filter((character) => character.id !== protagonist.id && !character.isProtagonist)')
  expect(source).not.toContain('resolvePrivateAssetUrl(pack.avatarAsset, account.username, protagonist.asset)')
})

it('默认世界也保留故事/世界设置入口，不依赖旧 storyPack', () => {
  const source = settingsSource()
  expect(source).toContain('const canEditStory = Boolean(profile && (pack || hasWorldStory))')
  expect(source).toContain('我的故事与世界')
  expect(source).toContain('profile.world?.world.theme')
})
