import { isPrivateGeneratedAsset } from './private-generated-assets.mjs'
import { isRetiredComicGeneratedAsset } from './retired-comic-assets.mjs'

export const PUBLIC_ROOT_ASSETS = ['favicon.svg', 'brand-mark.png', 'pwa-192.png', 'pwa-512.png', 'pwa-maskable-512.png']

export const REDISTRIBUTABLE_DIST_PATHS = [
  /^index\.html$/,
  /^favicon\.svg$/,
  /^manifest\.webmanifest$/,
  /^pwa-(?:192|512|maskable-512)\.png$/,
  /^brand-mark\.png$/,
  /^sw\.js$/,
  /^workbox-[A-Za-z0-9_-]+\.js$/,
  /^assets\/[A-Za-z0-9_.-]+\.(?:css|js)$/,
  /^assets\/nunito-(?:latin-ext|latin)-(?:700|800|900)-normal-[A-Za-z0-9_-]{8}\.woff2?$/,
  /^assets\/brand-v16-[a-z0-9_-]+\.png$/,
  /^assets\/ui-v14-[a-z0-9_-]+\.svg$/,
  /^assets\/spirit-portrait-\d{3}-[a-f0-9]+\.(?:webp|jpg)$/,
]

export const REDISTRIBUTABLE_PUBLIC_ASSETS = [
  /^brand-v16-[a-z0-9_-]+\.png$/,
  /^ui-v14-[a-z0-9_-]+\.svg$/,
  /^spirit-portrait-\d{3}-[a-f0-9]+\.(?:webp|jpg)$/,
]

export function isRedistributablePublicAsset(name) {
  return REDISTRIBUTABLE_PUBLIC_ASSETS.some((pattern) => pattern.test(name))
}

export const RISKY_ASSET_PATH = /(?:^|[/\\])references?[/\\]yiyi(?:[/\\]|$)|(?:^|[/_.-])(?:qr(?:code)?\d*|doraemon|minions?|frozen|mlp|baichi|yiyi)(?:[/_.-]|$)/i
export const LEGACY_YIYI_ASSET = /^(?:adventure-map-(?:desktop|mobile)-20260918\.jpg|chapter-banner-castle-20260918\.jpg)$/i

const REDISTRIBUTABLE_GENERATED_ASSETS = [
  /^prototype-icon-entry-(?:rewards|skilltree|video|story)-20261001-transparent-192\.webp$/,
  /^prototype-icon-entry-poster-20261003-transparent-192\.webp$/,
  /^prototype-icon-score-music-20261002-transparent-192\.webp$/,
  /^prototype-chapter-banner-castle-20261001-1440\.webp$/,
  /^prototype-skill-card-(?:single-note|open-string|string-change|chord|chord-change|down-strum|up-strum|melody-flow|rhythm-flow|medallion)-20261001-transparent-192\.webp$/,
  /^prototype-skill-node-(?:alt-bass|am-tech|arpeggio|art-harmonic|barre-change|barre-chord|bend-note|big-fish-cut|combo-cut-strum|down-pluck|drum-board|fast-strum|finger-span|finger-speed|finger-strength|hammer-on|hand-talent|harmonic|left-mute|mute-guard|mute-note|open-barre-change|palm-mute|pm-tech|power-chord|pull-off|rest-alt|rest-stroke|reverse-arpeggio|rub-string|slap|slap-harmonic|slide-note|small-fish-cut|tap-harmonic|tap-string|three-finger|tremolo|tremolo-strum|triplet-strum|two-finger-alt|up-pluck|vibrato|zone-strum)-20261001-transparent-192\.webp$/,
  /^prototype-skill-branch-(?:arm-elastic|basic-chord|basic-finger|basic-single|groove-sense|pitch-sense|rhythm-sense|talent-body|wrist-elastic)-20261001-transparent-192\.webp$/,
  /^prototype-skill-ill-(?:alt-bass|am-tech|arm-elastic|arpeggio|art-harmonic|barre-change|barre-chord|basic-chord|basic-finger|basic-single|bend-note|big-fish-cut|chord|chord-change|combo-cut-strum|down-pluck|down-strum|drum-board|fast-strum|finger-span|finger-speed|finger-strength|groove-sense|hammer-on|hand-talent|harmonic|left-mute|melody-flow|mute-guard|mute-note|open-barre-change|open-string|palm-mute|pitch-sense|pm-tech|power-chord|pull-off|rest-alt|rest-stroke|reverse-arpeggio|rhythm-flow|rhythm-sense|rub-string|single-note|slap|slap-harmonic|slide-note|small-fish-cut|string-change|talent-body|tap-harmonic|tap-string|three-finger|tremolo|tremolo-strum|triplet-strum|two-finger-alt|up-pluck|up-strum|vibrato|wrist-elastic|zone-strum)-20261001-transparent-(?:384|768)\.webp$/,
  /^skills-(?:tree|teacher)-card-20260930-448\.webp$/,
  /^reward-entry-(?:stats|craft|shop)-20261019(?:-transparent\.png|-448\.webp)$/,
  /^craft-header-castle-20261019(?:-transparent\.png|-768\.webp)$/,
  /^craft-mascot-(?:cloud|panda)-20261019(?:-transparent\.png|-448\.webp)$/,
  /^teacher-header-scene-20261019(?:-transparent\.png|-640\.webp)$/,
  /^skill-branch-scene-20261019(?:\.png|-1024\.webp)$/,
  /^video-poster-cover-20261019(?:\.png|-640\.webp)$/,
  /^video-review-cat-(?:praise|improve)-20261019(?:-transparent\.png|-448\.webp)$/,
  /^practice-adventure-scene-(?:forest-discovery|map-clue|dig-treasure|friendly-monster|cute-sprite|star-note|rainbow-bridge|campfire-rest|music-gate|meet-companion|star-rain|finish-chest)-20261003-768\.webp$/,
  /^metronome-practice-empty-20260922-v1-768\.webp$/,
  /^practice-encouragement-garden-20261023\.webp$/,
  /^person-frame-music-garden-20261024\.png$/,
  /^admin-(?:assets-empty|permission-denied)-20260920-v1\.png$/,
  /^account-cover-(?:cloud-kingdom|crystal-castle|ice-kingdom|starlight-forest|starship|storm-castle)-20260928-v1\.jpg$/,
  /^account-cover-crystal-castle(?:-mobile)?-20261001\.png$/,
  /^prototype-icon-entry-(?:piece|rewards|skilltree|story|tasks|video)-20261001\.png$/,
  /^prototype-icon-entry-poster-20261003(?:-transparent)?\.png$/,
  /^practice-adventure-scene-(?:forest-discovery|map-clue|dig-treasure|friendly-monster|cute-sprite|star-note|rainbow-bridge|campfire-rest|music-gate|meet-companion|star-rain|finish-chest)-20261003\.png$/,
  /^adventure-map-default-(?:desktop-20260921-v3|mobile-20260922-v3)\.png$/,
  /^avatar-(?:(?:default-(?:aju|ameng|lili|momo|pangda|qiqi)-202609(?:17|18-transparent)\.png)|(?:(?:alien|dino|dragon|fox|frost-sprite|ice-princess|little-cloud|messy-cloud|phantom-kitty|rainbow-kitty|star-samurai|unicorn)-20260907\.webp))$/,
  /^avatar-default-(?:aju|ameng|lili|momo|pangda|qiqi)-20260918-transparent-1024\.webp$/,
  /^avatar-reaction-(?:aju|ameng|lili|momo|pangda|qiqi)-(?:blink|wave|spin|jump|hands-on-hips|heart-hands|surprised|shy|proud|play-guitar|high-five|look-at-item)-20261002\.webp$/,
  /^skin-private-pangda-(?:sun|rainbow-kitty|moon|rainbow-cloud|magic-note|snowflake|star-candy|crown|magic-wand|crystal-gem|mini-ship)-v1\.gif$/,
  /^character-placeholder-20260918\.svg$/,
  /^chest-(?:ajar-20260916|closed-20260907|open-20260907|reward-reveal-20260916|shaking-20260916)\.webp$/,
  /^compass-star-map-20260907\.webp$/,
  /^egg-(?:firefly-note|golden|moonlight-pick|qiqi-pick|rainbow-capo|rainbow-slide|star-string|stardust-fork|starlight-metronome)-20260907\.webp$/,
  /^frame-(?:cloud|crystal|dawn-bridge|guitar-starlight|ice|rainbow|spaceship|starlight|storm)-20260907\.webp$/,
  /^gear-(?:compass|harmonica|storybook|telescope|tent)-20260907\.webp$/,
  /^guitar-theme-(?:light-guardian|rainbow-pony-fantasy|blocks-space-adventure)-(?:desktop|mobile)\.webp$/,
  /^guitar-stage-(?:light-guardian|rainbow-pony-fantasy|blocks-space-adventure)-(?:desktop|mobile)-20260929\.webp$/,
  /^icon-entry-(?:piece|rewards|skilltree|story|tasks|video)-20260917\.jpg$/,
  /^ill-skill-[a-z0-9-]+-20260910\.webp$/,
  /^login-cover-20260907\.jpg$/,
  /^login-scene-desktop-20261108\.webp$/,
  /^scene-musicroom-(?:desktop|mobile)-20261108\.webp$/,
  /^login-scene-(?:desktop|mobile)-20260928-v1\.png$/,
  /^login-scene-(?:pangda|prince)-(?:desktop|mobile)-20261003\.(?:png|webp)$/,
  /^prototype-login-scene-(?:desktop|mobile)-20261001\.png$/,
  /^medal-(?:bronze-d|diamond-s|gold-b|platinum-a|silver-c)-20260907\.webp$/,
  /^metronome-practice-empty-20260922-v1\.png$/,
  /^music-stand-20260916\.webp$/,
  /^score-example-ode-joy-20261002\.png$/,
  /^pack-adventure-20260907\.webp$/,
  /^pick-starlight-20260907\.webp$/,
  /^poster-(?:base-(?:meadow|starry)-20260917\.png|frame-(?:rainbow|starlight)-20260907\.webp|tpl-default-20260907\.jpg)$/,
  /^practice-rug-20260916\.webp$/,
  /^prop-guitar-playing-20260907\.webp$/,
  /^prototype-skill-(?:node|branch|card|ill)-[a-z0-9-]+-20261001(?:-transparent)?\.png$/,
  /^avatar-(?:banana-buddy|robot-cat)-20261001(?:-transparent)?\.png$/,
  /^avatar-star-buddy-20261002(?:-transparent)?\.png$/,
  /^prototype-sticker-music-note-20261002(?:-transparent)?\.png$/,
  /^prototype-gift-panda-plush-20261001(?:-transparent\.png|-448\.webp)$/,
  /^prototype-icon-score-music-20261002(?:-transparent)?\.png$/,
  /^prototype-(?:chest-(?:closed|open|ajar|shaking|reward-reveal)|medal-(?:bronze|silver|gold|platinum|diamond)|stat-(?:intonation|rhythm|steadiness|courage))-20261001(?:-transparent)?\.png$/,
  /^prototype-gear-(?:compass|harmonica|storybook|telescope|cloud-tent|star-map)-20261001(?:-transparent)?\.png$/,
  /^prototype-stage-frame-(?:starlight|rainbow|cloud|crystal|ice|sky-explorer|storm|dawn)-20261006-v6\.png$/,
  /^prototype-stage-badge-(?:gold|silver|diamond)-note-20261007-v2\.png$/,
  /^prototype-stage-badge-(?:rainbow|moon|forest|rhythm|startrail)-note-20261007-v1\.png$/,
  /^prototype-gift-voucher-(?:snacks|special-score|blind-box|milk-tea)-20261006\.png$/,
  /^prototype-gift-voucher-family-(?:song|treat|music|custom)-20261006\.png$/,
  /^prototype-sticker-(?:banana|crown|crystal-gem|little-cloud|magic-wand|mini-ship|moon-jelly|rainbow-kitty|snowflake|star-candy|starlight)-20261001(?:-transparent)?\.png$/,
  /^prototype-poster-(?:frame-(?:starlight|rainbow)-20261001(?:-transparent)?|tpl-(?:starry-default|queen-castle|unicorn|band|ice-castle)-20261001)\.png$/,
  /^prototype-adventure-map-(?:desktop|mobile)-20261001\.png$/,
  /^prototype-chapter-banner-castle-20261001\.png$/,
  /^prototype-pack-adventure-20261001(?:-transparent)?\.png$/,
  /^prototype-pick-starlight-20261001(?:-transparent)?\.png$/,
  /^scene-(?:(?:clouds|forest|island|lab|musicroom|space|starrynight)-(?:desktop|mobile)-20260917\.png|(?:crystal-castle|ice-academy)-mobile-20260918\.jpg|musicroom-(?:desktop|mobile)-20260926-v(?:2|4)\.png)$/,
  /^sk-[a-z0-9-]+-202609(?:07|10)\.webp$/,
  /^skill-[a-z0-9-]+-20260907\.webp$/,
  /^skills-(?:tree|teacher)-card-20260930\.png$/,
  /^skills-header-20260918\.jpg$/,
  /^stage-[a-z0-9-]+-20260907\.jpg$/,
  /^star-lamp-20260916\.webp$/,
  /^stat-(?:courage|intonation|rhythm|steadiness)-20260907\.webp$/,
  /^sticker-[a-z0-9-]+-20260907\.webp$/,
  /^teacher-empty-(?:students-20260920-v2|tasks-20260920-v1)\.png$/,
]

export function isRedistributableGeneratedAsset(name) {
  return !/[\s/\\]/.test(name)
    && !RISKY_ASSET_PATH.test(name)
    && !LEGACY_YIYI_ASSET.test(name)
    && !isPrivateGeneratedAsset(name)
    && !isRetiredComicGeneratedAsset(name)
    && REDISTRIBUTABLE_GENERATED_ASSETS.some((pattern) => pattern.test(name))
}
