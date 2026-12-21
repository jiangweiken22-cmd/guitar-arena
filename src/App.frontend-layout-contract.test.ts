import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (path: string) => readFileSync(`${process.cwd()}/${path}`, 'utf8')

describe('高保真前端布局契约', () => {
  it('首页、练习、奖励与引导复用账号主题变量', () => {
    const home = read('src/views/home.css')
    const practice = read('src/views/practice.css')
    const growth = read('src/views/growth.css')
    const onboarding = read('src/views/onboarding.css')

    /* 首页主 CTA/强调色按高保真原型固定为品牌橙(不随账号主题 --primary 漂移,
       否则 stardew 主题下 CTA 变蓝紫与原型不符);其余域仍复用账号主题变量 */
    expect(home).toMatch(/--tx-orange:\s*#FE6A2E/)
    expect(home).toMatch(/--tx-ink:\s*var\(--text,/)
    expect(practice).toMatch(/--ph-coral-2:\s*var\(--ui-accent-strong,/)
    expect(practice).toMatch(/--ph-card:\s*var\(--ui-surface,/)
    expect(growth).toMatch(/--gw-ink:\s*var\(--text,/)
    expect(growth).toMatch(/--gw-card:\s*var\(--surface,/)
    expect(onboarding).toMatch(/--ob-orange-deep:\s*var\(--primary,/)
  })

  it('首页在平板和桌面按各自原型排列主视觉与信息区', () => {
    const css = read('src/views/home.css')

    /* 平板原型先展示通栏本周练习，再把当前曲目与今日目标并排。 */
    expect(css).toMatch(/@media \(min-width: 768px\) and \(max-width: 1279px\)[\s\S]*?\.home-area-week\s*\{\s*grid-column:\s*1 \/ 7;\s*grid-row:\s*2;/)
    expect(css).toMatch(/@media \(min-width: 768px\) and \(max-width: 1279px\)[\s\S]*?\.home-area-piece\s*\{\s*grid-column:\s*1 \/ 4;\s*grid-row:\s*3;/)
    expect(css).toMatch(/@media \(min-width: 768px\) and \(max-width: 1279px\)[\s\S]*?\.home-area-goal\s*\{\s*grid-column:\s*4 \/ 7;\s*grid-row:\s*3;/)
    /* 1024–1279 继续使用平板内容结构；桌面首屏网格与左侧栏同在 1280px 启用。 */
    expect(css).toMatch(/@media \(min-width: 768px\) and \(max-width: 1279px\)[\s\S]*?\.home-area-hero\s*\{\s*grid-column:\s*1 \/ 7;\s*grid-row:\s*1;/)
    expect(css).toMatch(/@media \(min-width: 1280px\)[\s\S]*?\.home-area-hero\s*\{\s*grid-column:\s*1 \/ 8;\s*grid-row:\s*1 \/ 3;/)
    expect(css).toMatch(/@media \(min-width: 1280px\)[\s\S]*?\.home-area-piece\s*\{\s*grid-column:\s*8 \/ 11;\s*grid-row:\s*1;/)
    expect(css).toMatch(/@media \(min-width: 1280px\)[\s\S]*?\.home-area-streak\s*\{\s*grid-column:\s*11 \/ 13;\s*grid-row:\s*1;/)
  })

  it('首页主练习区承载真实三步任务 HUD，并为当前任务保留视觉焦点', () => {
    const home = read('src/views/Home.tsx')
    const layout = read('src/styles/home-layout.css')
    expect(home).toContain('data-quest-progress={`${todayQuestDone}/${todayQuest.length}`')
    expect(home).toContain('aria-label={`今日任务进度 ${todayQuestDone} / ${todayQuest.length}`}')
    expect(layout).toMatch(/\.home-quest-rail\s*\{[\s\S]*?grid-template-columns:\s*auto\s+minmax\(72px,\s*1fr\)\s+auto;/)
    expect(layout).toMatch(/\.home-quest-track i\.is-current\s*\{[\s\S]*?background:\s*var\(--brand,\s*#fe6a2e\);/)
    expect(layout).toMatch(/@media\s*\(prefers-reduced-motion:\s*reduce\)[\s\S]*?\.home-quest-track i\s*\{\s*transition:\s*none;/)
  })

  it('手机任务 HUD 增加内容高度，不把主角画框压缩成窄横幅', () => {
    const layout = read('src/styles/home-layout.css')
    expect(layout).toMatch(/@media \(max-width: 640px\)[\s\S]*?\.home-layout > \.sd-hero\.home-practice-card\.home-area-hero\s*\{[^}]*grid-template-rows:\s*auto minmax\(176px, 1fr\);[^}]*height:\s*auto;[^}]*max-height:\s*none;/)
  })

  it('常见桌面宽度把三步任务压成紧凑横排，避免整行被单卡撑高', () => {
    const css = read('src/views/home.css')
    expect(css).toMatch(/@media \(min-width: 1280px\)[\s\S]*?\.home-area-steps \.p13-steps-list\s*\{[^}]*grid-template-columns:\s*repeat\(3,\s*minmax\(0,\s*1fr\)\);/)
    expect(css).toMatch(/@media \(min-width: 1280px\)[\s\S]*?\.home-area-steps \.p13-step-text small\s*\{\s*display:\s*none;/)
  })

  it('首页移动端按产品路径固定模块顺序，并保证补卡按钮触控尺寸', () => {
    const css = read('src/views/home.css')
    const mobile = css.slice(css.indexOf('@media (max-width: 767px)'))
    const orderOf = (area: string) => Number(mobile.match(new RegExp(`\\.home-area-${area} \\{ order: (\\d+);`))?.[1])
    const areas = ['hero', 'piece', 'goal', 'streak', 'week', 'steps', 'assign', 'rewards', 'chest', 'entries', 'squad', 'story', 'dialogue', 'daily-card']
    const orders = areas.map(orderOf)

    expect(orders).toEqual(areas.map((_, index) => index + 1))
    expect(css).toMatch(/\.home-week-makeup button\s*\{[\s\S]*?min-height:\s*44px;/)
    expect(css).toMatch(/@media\s*\(min-width:\s*1280px\)\s*and\s*\(max-width:\s*1599px\)[\s\S]*?\.home-week-makeup button\s*\{[\s\S]*?min-height:\s*44px;/)
  })

  it('首页宽屏放大主视觉，手机增大主角但为文案和按钮保留安全区', () => {
    const css = read('src/views/home.css')

    expect(css).toMatch(/@media\s*\(min-width:\s*1600px\)[\s\S]*?\.home-layout\s*\{[^}]*grid-template-rows:\s*repeat\(2,\s*minmax\(260px,\s*auto\)\);/)
    expect(css).toMatch(/@media\s*\(min-width:\s*1600px\)[\s\S]*?\.sd-hero-motto\s*\{[^}]*font-size:\s*clamp\(36px,\s*2\.1vw,\s*44px\);/)
    expect(css).toMatch(/@media\s*\(min-width:\s*1600px\)[\s\S]*?\.sd-hero \.sd-stage-avatar\s*\{[^}]*height:\s*480px;/)

    expect(css).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.sd-hero\.home-practice-card\s*\{[^}]*min-height:\s*min\(100vw,\s*410px\);/)
    expect(css).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.sd-hero \.sd-stage-avatar\s*\{[^}]*height:\s*300px;/)
    expect(css).toMatch(/@media\s*\(max-width:\s*767px\)[\s\S]*?\.home-practice-card \.hero-actions\s*\{[^}]*width:\s*min\(60%,\s*240px\);/)
    expect(css).toMatch(/\.sd-hero-scene \.sd-stage-avatar-anchor\s*\{[^}]*left:\s*calc\(var\(--stage-visible-left, 0px\) \+ var\(--stage-visible-width, 1000px\) \* \.77\);/)
  })

  it('首页窄屏与笔记本 Hero 不再保留旧固定角色锚点', () => {
    const css = read('src/views/home.css')

    expect(css).toMatch(/@media\s*\(max-width:\s*360px\)[\s\S]*?\.sd-hero \.sd-stage-avatar\s*\{[^}]*height:\s*300px;/)
    expect(css).toMatch(/@media\s*\(max-width:\s*360px\)[\s\S]*?\.home-practice-card \.hero-actions \.primary\s*\{[^}]*flex:\s*0 1 100%;[^}]*min-width:\s*0;/)
    expect(css).not.toMatch(/\.sd-stage-(?:avatar-anchor|guitar)\s*\{[^}]*(?:left|bottom):\s*(?:520|530|540|560|590|620|640|675|260|261)px/)
  })

  it('首页紧凑横屏也复用 Hero 可视窗口锚点', () => {
    const css = read('src/views/home.css')

    expect(css).toMatch(/\.sd-hero-scene \.sd-stage-avatar-anchor\s*\{[^}]*bottom:\s*calc\(var\(--stage-visible-bottom, 0px\) \+ 4px\);/)
    expect(css).toMatch(/\.sd-hero-scene \.sd-stage-guitar\s*\{[^}]*bottom:\s*calc\(var\(--stage-visible-bottom, 0px\) \+ 6px\);/)
  })

  it('首页紧凑横屏 Hero 不得被静态底部导航覆盖', () => {
    const css = read('src/views/home.css')

    /* 844×390 壳层为 56px 品牌栏 + 61px 底栏，内容可视高度为 273px；
       2026-10-20 读图评审后调整：横屏首屏被 Hero 吃掉 60%（235/390），业务卡片全部落到折叠线以下，故上限从 235px 收到 120px。 */
    expect(css).toMatch(/@media\s*screen\s*and\s*\(max-width:\s*1023px\)\s*and\s*\(max-height:\s*500px\)[\s\S]*?\.home-area-hero,[\s\S]*?\.sd-hero\.home-practice-card\s*\{[^}]*height:\s*120px;[^}]*min-height:\s*120px;/)
  })

  it('练习页不再用负边距突破统一页面容器', () => {
    const css = read('src/views/practice.css')
    expect(css).not.toMatch(/\.view-practice\s*\{[^}]*margin:\s*-/)
  })

  it('奖励探险只在宽桌面启用主视觉与右栏，紧桌面让地图保持通栏', () => {
    const css = read('src/views/growth.css')
    expect(css).toMatch(/@media\s*\(min-width:\s*1024px\)\s*and\s*\(max-width:\s*1279px\)[\s\S]*?\.view-growth\.page\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/)
    expect(css).toMatch(/@media\s*\(min-width:\s*1280px\)[\s\S]*?\.view-growth\.page\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*\.95fr\)\s+minmax\(0,\s*1\.05fr\)\s+minmax\(260px,\s*\.8fr\);/)
    expect(css).toMatch(/@media\s*\(min-width:\s*1280px\)[\s\S]*?\.view-growth\.page\s*>\s*\.avatar-stage-panel\s*\{[^}]*grid-column:\s*1;/)
    expect(css).toMatch(/@media\s*\(min-width:\s*1280px\)[\s\S]*?\.view-growth\.page\s*>\s*\.chest-entry,\s*\.view-growth\.page\s*>\s*\.daily-chest-panel\s*\{[^}]*grid-column:\s*3;/)
    expect(css).toMatch(/@media\s*\(min-width:\s*1280px\)[\s\S]*?\.view-growth\.page\s*>\s*\.expedition-card\s*\{[^}]*grid-column:\s*1\s*\/\s*3;/)
  })

  it('排行与奖杯页聚焦小队排行榜、五阶奖杯柜与三级成就墙，且不再混入已下线的知识卡与故事章节', () => {
    const growth = read('src/views/Growth.tsx')
    const shop = read('src/views/ShopPage.tsx')
    const settings = read('src/views/SettingsPage.tsx')

    const markers = [
      'className="gw-v8-hero"',
      'className="gw-v6-leaderboard-card gw-v8-leaderboard-card"',
      'className="gw-v8-podium"',
      'className="sd-panel medal-wall gw-v8-trophy-cabinet"',
      'className="sd-panel gw-v8-badges-wall"',
      'className="gw-v8-fold-stack"',
    ]
    const positions = markers.map((marker) => growth.indexOf(marker))

    expect(positions.every((position) => position >= 0)).toBe(true)
    expect(positions).toEqual([...positions].sort((a, b) => a - b))

    // 每日知识卡与故事章节前端入口已在 v8 彻底下线
    expect(growth).not.toContain('<DailyKnowledgeCardPanel')
    expect(growth).not.toContain('故事章节')
    expect(read('src/views/Home.tsx')).not.toContain('<DailyKnowledgeCardPanel')

    // 展示台换装、积分探险与合成入口已迁入 ShopPage；阵营、乐力值、加点与彩蛋盒已迁入 SettingsPage
    expect(growth).not.toContain('<StageScene')
    expect(shop).toContain('<StageScene')
    expect(shop).toContain("navigateTo('craft')")
    expect(settings).toContain('set-v8-faction-panel')
    expect(settings).toContain('set-v8-power-card')
    expect(settings).toContain('set-v8-stats-card')
    expect(settings).toContain('set-v8-egg-panel')
  })

  it('排行与奖杯桌面页使用 v8 正式标题，并不让通用引导占用右侧栏', () => {
    const growth = read('src/views/Growth.tsx')
    const css = read('src/views/growth.css')
    expect(growth).toContain("<h1>{copy('排行与奖杯', 'Leaderboard & Trophies')}</h1>")
    expect(css).toMatch(/@media\s*\(min-width:\s*1280px\)[\s\S]*?\.view-growth\.page\s*>\s*\.sd-guide\s*\{[^}]*display:\s*none;/)
    expect(css).toMatch(/\.view-growth\.page\s*>\s*\*\s*\{[^}]*margin-block:\s*0;/)
  })

  it('积分与奖励展示台默认保持精简，点开舞台背景切换后再展开场景与形象抽屉', () => {
    const shop = read('src/views/ShopPage.tsx')
    const stageStart = shop.indexOf('className="shp-hero shp-v8-stage-hub"')
    const accordionStart = shop.indexOf('className="shp-v8-accordions"', stageStart)
    const stageZone = shop.slice(stageStart, accordionStart)

    expect(stageStart).toBeGreaterThan(-1)
    expect(stageZone).toContain('<StageScene')
    expect(stageZone).toMatch(/\{stageBgOpen && \([\s\S]*?className="shp-v8-bg-drawer"[\s\S]*?className="shp-v8-bg-grid"[\s\S]*?className="shp-v8-ken-avatar-grid"/)
  })

  it('奖励宽屏按原型拆成展示台/成长/宝箱三栏，地图跨左中两栏', () => {
    const css = read('src/views/growth.css')
    expect(css.match(/@media\s*\(min-width:\s*1280px\)\s*\{/g)).toHaveLength(1)
    expect(css.match(/\.view-growth\.page\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*\.95fr\)\s+minmax\(0,\s*1\.05fr\)\s+minmax\(260px,\s*\.8fr\);/g)).toHaveLength(1)
    expect(css).toMatch(/\.view-growth\.page\s*>\s*\.medal-wall\s*\{[^}]*grid-column:\s*2;[^}]*grid-row:\s*2;/)
    expect(css).toMatch(/\.view-growth\.page\s*>\s*\.sd-power-panel\s*\{[^}]*grid-column:\s*2;[^}]*grid-row:\s*3;/)
    expect(css).toMatch(/\.view-growth\.page\s*>\s*\.chest-entry,\s*\.view-growth\.page\s*>\s*\.daily-chest-panel\s*\{[^}]*grid-column:\s*3;[^}]*grid-row:\s*2;/)
    expect(css).toMatch(/\.view-growth\.page\s*>\s*\.expedition-card\s*\{[^}]*grid-column:\s*1\s*\/\s*3;[^}]*grid-row:\s*5;/)
    expect(css).toMatch(/\.view-growth\.page\s*>\s*\.p13-story-entry\s*\{[^}]*grid-column:\s*3;[^}]*grid-row:\s*3\s*\/\s*span\s*3;/)
  })

  it('积分探险路线收进奖励手风琴，同时保留历史样式层的紧凑布局与 44px 触控约束', () => {
    const shop = read('src/views/ShopPage.tsx')
    const css = read('src/views/growth.css')
    const expStart = shop.indexOf('className="shp-v6-purple-banner shp-v8-expedition-box"')
    const expEnd = shop.indexOf('</section>', expStart)
    const expScene = shop.slice(expStart, expEnd)

    expect(expStart).toBeGreaterThan(-1)
    expect(expScene).toContain('className="shp-v8-route-dots"')
    expect(css).toMatch(/\.view-growth \.map-scene > \.camp-art\s*\{[^}]*position:\s*absolute;/)
    expect(css).toMatch(/\.view-growth\.page\s*>\s*\.p13-story-entry\s*\{[^}]*align-self:\s*start;/)
    expect(css).toMatch(/\.view-growth\.page\s*>\s*\.chest-entry,\s*\.view-growth\.page\s*>\s*\.p13-story-entry\s*\{[^}]*min-width:\s*0;[^}]*max-height:\s*none;/)
    expect(css).toMatch(/\.view-growth \.p13-story-entry\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*40px\s+minmax\(0,\s*1fr\);/)
    expect(css).toMatch(/\.view-growth \.gw-story-art\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/)
    expect(css).toMatch(/\.view-growth \.p13-story-cta\s*\{[^}]*min-height:\s*44px;/)
  })

  it('奖励地图把真实进度路线置于插画之上，避免当前站和宝箱被纹理淹没', () => {
    const css = read('src/styles/rewards-layout.css')
    expect(css).toMatch(/\.map-path\s*\{[^}]*position:\s*absolute;[^}]*z-index:\s*2;[^}]*bottom:\s*16px;[^}]*padding:\s*6px\s+4px;[^}]*background:\s*linear-gradient/)
  })

  it('探险宝箱就绪时只用真实解锁状态提供轻量奖励反馈，并可关闭动态效果', () => {
    const css = read('src/views/growth.css')
    expect(css).toMatch(/\.map-scene > \.camp-art\.chest-ready img\s*\{[^}]*animation:\s*gw-treasure-ready/)
    expect(css).toContain('@keyframes gw-treasure-ready')
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\.map-scene > \.camp-art\.chest-ready img\s*\{\s*animation: none;/)
  })

  it('奖励紧凑横屏将地图收为单列，避免遗留营地空白栏', () => {
    const css = read('src/views/growth.css')
    expect(css).toMatch(/@media\s*\(max-width:\s*1279px\)\s*and\s*\(max-height:\s*500px\)[\s\S]*?\.view-growth \.expedition-card\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\);/)
    expect(css).toMatch(/@media\s*\(max-width:\s*1279px\)\s*and\s*\(max-height:\s*500px\)[\s\S]*?\.view-growth \.page-title\s*\{[^}]*position:\s*absolute;[^}]*width:\s*1px;[^}]*height:\s*1px;[^}]*clip-path:\s*inset\(50%\);/)
    expect(css).toMatch(/@media\s*\(max-width:\s*1279px\)\s*and\s*\(max-height:\s*500px\)[\s\S]*?\.view-growth \.avatar-stage-panel\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+minmax\(260px,\s*300px\);[^}]*min-height:\s*min\(235px,\s*calc\(100dvh\s*-\s*var\(--nav-h\)\s*-\s*var\(--tab-h\)\s*-\s*38px\)\);/)
    expect(css).toMatch(/@media\s*\(max-width:\s*1279px\)\s*and\s*\(max-height:\s*500px\)[\s\S]*?\.view-growth \.gw-stage-scene\s*\{[^}]*width:\s*min\(100%,\s*280px\);[^}]*aspect-ratio:\s*10\s*\/\s*7;/)
    expect(css).toMatch(/@media\s*\(max-width:\s*1279px\)\s*and\s*\(max-height:\s*500px\)[\s\S]*?\.view-growth \.gw-hero-quote\s*\{[^}]*display:\s*none;/)
  })

  it('奖励紧凑横屏展示台在底部导航上方完整收口', () => {
    const css = read('src/views/growth.css')
    const compact = css.slice(css.indexOf('@media (max-width: 1279px) and (max-height: 500px)'))
    expect(compact).toMatch(/\.view-growth \.avatar-stage-panel\s*\{[^}]*height:\s*min\(235px,\s*calc\(100dvh - var\(--nav-h\) - var\(--tab-h\) - 38px\)\);/)
    expect(compact).toMatch(/\.view-growth \.gw-stage-scene\s*\{[^}]*width:\s*min\(100%,\s*280px\);[^}]*aspect-ratio:\s*10\s*\/\s*7;/)
    expect(css).toMatch(/\.app-shell\.is-offline \.view-growth \.avatar-stage-panel\s*\{[^}]*height:\s*min\(200px,\s*calc\(100dvh - var\(--nav-h\) - var\(--tab-h\) - 74px\)\);/)
  })

  it('奖励地图轨道使用正常流间距，不用负外边距制造重叠', () => {
    const css = read('src/views/growth.css')
    const mapPath = css.match(/\.view-growth \.map-path\s*\{([^}]+)\}/)?.[1] ?? ''
    expect(mapPath).not.toMatch(/margin\s*:\s*-/)
  })

  it('展示台保留完整 10:7 逻辑画布，不按屏宽裁掉角色或装备', () => {
    const css = read('src/views/growth.css')
    const growth = read('src/views/Growth.tsx')
    const shop = read('src/views/ShopPage.tsx')
    expect(css).toMatch(/\.view-growth \.gw-stage-scene\s*\{[^}]*height:\s*auto;[^}]*max-height:\s*none;[^}]*aspect-ratio:\s*10\s*\/\s*7;/)
    expect(css).not.toMatch(/\.view-growth \.gw-stage-scene\s*\{[^}]*max-height:\s*\d/)
    expect(growth).not.toContain('<StageScene')
    const shopStageTag = shop.match(/<StageScene\b[^>]*\/>/)?.[0]
    expect(shopStageTag).toBeTruthy()
    expect(shopStageTag).not.toContain('coverFit')
    expect(css).toMatch(/\.avatar-stage-panel \.gw-stage-scene\s*\{[^}]*z-index:\s*0;/)
    expect(css).toMatch(/\.avatar-stage-panel \.gw-hero-id,[\s\S]*?\.avatar-stage-panel \.gw-stage-customizer\s*\{[^}]*z-index:\s*3;/)
    expect(css).toMatch(/\.avatar-stage-panel button\s*\{[^}]*z-index:\s*4;/)
  })

  it('奖励桌面地图可读且自适应，不再用 120px 小图或隐藏等级说明挤入首屏', () => {
    const css = read('src/views/growth.css')
    const desktop = css.slice(css.indexOf('@media (min-width: 1280px)'))

    expect(desktop).toMatch(/\.view-growth \.map-illust img\s*\{[^}]*height:\s*clamp\(280px,\s*18vw,\s*420px\);/)
    expect(desktop).not.toMatch(/\.map-illust img\s*\{[^}]*height:\s*120px;/)
    expect(desktop).toMatch(/\.view-growth \.sd-power-level-note\s*\{[^}]*font-size:\s*13px;[^}]*line-height:\s*1\.5;/)
    expect(desktop).not.toMatch(/\.sd-power-level-note[^}]*display:\s*none;/)
    expect(desktop).toMatch(/\.view-growth \.sd-section-title\s*\{[^}]*font-size:\s*18px;/)
    expect(desktop).toMatch(/\.view-growth \.practice-action-card\s*\{[^}]*min-height:\s*76px;/)
  })

  it('奖励桌面将换装按钮留在标题行，地图标题和状态并排而不是反复堆行', () => {
    const css = read('src/views/growth.css')
    const desktop = css.slice(css.indexOf('@media (min-width: 1280px)'))
    expect(desktop).toMatch(/\.view-growth \.avatar-stage-panel\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*auto\s+minmax\(0,\s*1fr\)\s+auto;/)
    expect(desktop).toMatch(/\.view-growth \.avatar-stage-panel\s*>\s*\.sd-section-title\s*\{[^}]*grid-column:\s*1;[^}]*grid-row:\s*1;/)
    expect(desktop).toMatch(/\.view-growth \.gw-hero-id\s*\{[^}]*grid-column:\s*2;[^}]*grid-row:\s*1;/)
    expect(desktop).toMatch(/\.view-growth \.avatar-stage-footer\s*\{[^}]*grid-column:\s*3;[^}]*grid-row:\s*1;/)
    expect(desktop).toMatch(/\.view-growth \.map-copy\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)\s+auto;/)
    expect(desktop).toMatch(/\.view-growth \.map-scene\s*\{[^}]*grid-column:\s*1\s*\/\s*-1;/)
  })

  it('奖励页换装主按钮保留 48px 安全触控高度', () => {
    const css = read('src/views/growth.css')
    expect(css).toMatch(/\.view-growth \.avatar-stage-footer \.sd-btn-primary\s*\{[^}]*min-height:\s*48px;[^}]*height:\s*48px;/)
  })

  it('奖励宽屏压缩乐力值说明卡，让探险地图进入首屏视线', () => {
    const css = read('src/views/growth.css')
    const desktop = css.slice(css.indexOf('@media (min-width: 1280px)'))
    expect(desktop).toMatch(/\.view-growth\.page\s*>\s*\.sd-power-panel\s*\{[^}]*padding:\s*12px\s+16px;/)
    expect(desktop).toMatch(/\.view-growth \.sd-power-panel \.sd-power-hero\s*\{[^}]*padding:\s*6px\s+8px;/)
  })

  it('奖励标题不用装饰木牌或铆钉，保持真实文字清晰可读', () => {
    const css = read('src/views/growth.css')
    expect(css).toMatch(/\.view-growth \.sd-power-panel \.sd-section-title\s*\{[^}]*padding:\s*0;[^}]*border:\s*0;[^}]*background:\s*none;[^}]*box-shadow:\s*none;[^}]*text-shadow:\s*none;/)
    expect(css).toMatch(/\.view-growth \.sd-power-panel \.sd-section-title::after\s*\{[^}]*content:\s*none;/)
  })

  it('首页笔记本桌面收紧首屏两行，同时让周卡随真实内容增长', () => {
    const css = read('src/views/home.css')
    const home = read('src/views/Home.tsx')
    const weekStart = home.indexOf('aria-label="本周练习"')
    const week = home.slice(weekStart, home.indexOf('</section>', weekStart))

    expect(css).toMatch(/@media\s*screen\s*and\s*\(min-width:\s*1280px\)\s*and\s*\(max-width:\s*1599px\)[\s\S]*?\.home-layout\s*\{[^}]*grid-template-rows:\s*repeat\(2,\s*minmax\(205px,\s*auto\)\);/)
    expect(css).toMatch(/@media\s*screen\s*and\s*\(min-width:\s*1280px\)\s*and\s*\(max-width:\s*1599px\)[\s\S]*?\.home-area-streak \.p13-streak-grid\s*\{[^}]*grid-template-columns:\s*1fr;[^}]*gap:\s*6px;/)
    expect(css).not.toMatch(/grid-template-rows:\s*repeat\(2,\s*minmax\(0,\s*clamp\(/)
    expect(week).toContain('makeupDays.length > 0')
    expect(week.match(/className="home-week-makeup"/g)).toHaveLength(1)
    expect(week).toContain('选择补卡日期')
    expect(week).not.toMatch(/makeupDays\.(map|slice)/)
    expect(week).toContain("onView('calendar')")
  })

  it('首页笔记本保留 7/3/2 网格，Hero 轻微加权且统计轨道保持可读', () => {
    const css = read('src/views/home.css')
    const laptop = css.slice(css.indexOf('@media screen and (min-width: 1280px) and (max-width: 1599px)'))
    expect(laptop).toMatch(/\.home-layout\s*\{[^}]*grid-template-columns:\s*repeat\(7,\s*minmax\(0,\s*1\.15fr\)\)\s*repeat\(3,\s*minmax\(0,\s*1fr\)\)\s*repeat\(2,\s*minmax\(0,\s*1\.25fr\)\);/)
    expect(laptop).not.toMatch(/grid-template-columns:\s*repeat\(13,\s*minmax\(0,\s*1fr\)\)/)
    expect(laptop).toMatch(/\.home-area-hero\s*\{[^}]*grid-column:\s*1\s*\/\s*8;/)
    expect(laptop).toMatch(/\.home-area-piece,[\s\S]*?\.home-area-goal\s*\{[^}]*grid-column:\s*8\s*\/\s*11;/)
    expect(laptop).toMatch(/\.home-area-streak,[\s\S]*?\.home-area-week\s*\{[^}]*grid-column:\s*11\s*\/\s*13;/)
  })

  it('奖励笔记本桌面压缩顶区但保留完整内容，并将地图操作收为同一行', () => {
    const css = read('src/views/growth.css')
    const desktop = css.slice(css.indexOf('@media (min-width: 1280px)'))

    expect(desktop).toMatch(/\.view-growth \.avatar-stage-panel\s*\{[^}]*grid-template-columns:\s*auto\s+minmax\(0,\s*1fr\)\s+auto;/)
    expect(desktop).toMatch(/\.view-growth \.gw-hero-id\s*\{[^}]*grid-column:\s*2;[^}]*grid-row:\s*1;/)
    expect(desktop).toMatch(/\.view-growth\.page > \.chest-entry\s*\{[^}]*min-height:\s*170px;/)
    expect(desktop).toMatch(/\.view-growth \.sd-power-panel\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*auto\s+minmax\(0,\s*1fr\);/)
    /* 2026-10-02 实测复核:34px 奖章在五枚灰卡里过小(原压缩顶区决策作废),
       改为随屏宽 clamp(52px, 4vw, 88px),窄桌面由 max-width 100% 兜底不溢出 */
    expect(desktop).toMatch(/\.view-growth \.medal-wall-item img\s*\{[^}]*width:\s*clamp\(52px,\s*4vw,\s*88px\);[^}]*height:\s*clamp\(52px,\s*4vw,\s*88px\);/)
    expect(desktop).toMatch(/\.view-growth \.map-progress-note\s*\{[^}]*grid-column:\s*1;[^}]*grid-row:\s*4;/)
    expect(desktop).toMatch(/\.view-growth \.expedition-actions\s*\{[^}]*grid-column:\s*2;[^}]*grid-row:\s*4\s*\/\s*span\s*2;/)
  })

  it('舞台背景目录与私有素材解析保持账号隔离，默认账号不会访问 Ken 私有世界资产', () => {
    const growth = read('src/views/Growth.tsx')
    const shop = read('src/views/ShopPage.tsx')
    const avatar = read('src/domain/avatar.ts')

    expect(growth).toContain('resolvePrivateAssetUrl(')
    expect(shop).toContain('resolvePrivateAssetUrl(')
    expect(avatar).toContain("DEFAULT_IP_STAGE_BACKGROUND_ID = 'scene-musicroom'")
    expect(avatar).toContain("background.id.startsWith('scene-')")
    expect(avatar).toContain('account-cover-crystal-castle-20261001.png')
  })

  it('手机地图保留上方音乐地标，并显示独立行囊而非空白下半幅', () => {
    const css = read('src/views/growth.css')
    expect(css).toMatch(/@media\s*\(max-width:\s*1023px\)[\s\S]*?\.view-growth \.map-illust img\s*\{[^}]*object-position:\s*center 25%;/)
    expect(css).toMatch(/\.view-growth \.map-scene > \.camp-art\s*\{[^}]*display:\s*flex;/)
  })

  it('教师紧桌面先下移辅助栏，管理后台超窄屏仍保留底部安全区', () => {
    const teacher = read('src/components/teacher/teacherRedesign.css')
    const admin = read('src/components/admin/admin.css')

    expect(teacher).toMatch(/@media \(min-width: 1024px\) and \(max-width: 1279px\)[\s\S]*?\.tch-todo-board\s*\{\s*grid-template-columns:\s*minmax\(0, 1fr\);/)
    expect(teacher).toMatch(/@media \(min-width: 1280px\) and \(max-width: 1439px\)[\s\S]*?\.tch-todo-board/)
    expect(admin).toMatch(/@media \(max-width: 420px\)[\s\S]*?\.admin-shell-content\s*\{[^}]*padding:[^;}]*calc\(76px \+ env\(safe-area-inset-bottom, 0px\)\)/)
    expect(teacher).toMatch(/@media \(max-width: 420px\)[\s\S]*?\.tch-todo-tabs\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
  })

  it('管理后台移动端顶部栏也让出刘海安全区', () => {
    const admin = read('src/components/admin/admin.css')
    expect(admin).toMatch(/@media \(max-width: 1023px\)[\s\S]*?\.admin-v2 \.admin-shell-topbar\s*\{[^}]*padding:[^;}]*env\(safe-area-inset-top, 0px\)/)
  })

  it('管理员移动端顶栏保留用户卡与橙色品牌 token', () => {
    const admin = read('src/components/admin/admin.css')
    const mobile = admin.slice(admin.lastIndexOf('@media (max-width: 640px)'))
    const finalTokens = [...admin.matchAll(/\.admin-v2\s*\{[\s\S]*?\}/g)].at(-1)?.[0] ?? ''

    expect(mobile).toMatch(/\.admin-v2 \.admin-shell-topbar\s*\{[^}]*min-inline-size:\s*0;/)
    expect(mobile).toMatch(/\.admin-v2 \.admin-shell-title\s*\{[^}]*overflow:\s*hidden;[^}]*text-overflow:\s*ellipsis;/)
    expect(mobile).toMatch(/\.admin-v2 \.admin-shell-user\s*\{[^}]*flex:\s*0\s+1\s+auto;[^}]*min-inline-size:\s*0;/)
    expect(mobile).toMatch(/\.admin-v2 \.admin-shell-user-meta\s*\{[^}]*min-inline-size:\s*0;/)
    expect(finalTokens).toMatch(/--adm-orange:\s*#f97316;/)
    expect(finalTokens).toMatch(/--adm-orange-grad:\s*var\(--p-cta-grad,/)
  })

  describe('管理员视觉收口契约（源码约束与颜色数学，不代替像素验证）', () => {
    const admin = read('src/components/admin/admin.css')
    const final = admin.slice(admin.lastIndexOf('\n.admin-v2 {'))
    const tokens = final.match(/\.admin-v2\s*\{([^}]+)\}/)?.[1] ?? ''
    const token = (name: string) => tokens.match(new RegExp(`${name}:\\s*([^;]+);`))?.[1] ?? ''
    const actionSelector = String.raw`\.admin-v2\.admin-v2 :is\(\s*button\.primary,\s*a\.primary,\s*\.teacher-learner-controls button\.admin-push-right\s*\)`
    const actionRule = (state: string) => final.match(new RegExp(`${actionSelector}${state}\\s*\\{([^}]+)\\}`))?.[1] ?? ''
    const luminance = (hex: string) => {
      const rgb = hex.slice(1).replace(/^(.)(.)(.)$/, '$1$1$2$2$3$3').match(/../g)!.map((channel) => {
        const value = parseInt(channel, 16) / 255
        return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4
      })
      return .2126 * rgb[0] + .7152 * rgb[1] + .0722 * rgb[2]
    }
    const contrast = (a: string, b: string) => {
      const pair = [luminance(a), luminance(b)].sort((x, y) => y - x)
      return (pair[0] + .05) / (pair[1] + .05)
    }

    it('配置列按内容可用宽度折叠，只有配置表解除 720px 下限', () => {
      expect(admin).toMatch(/\.admin-v2 \.admin-config-groups\s*\{[^}]*grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*640px\),\s*1fr\)\);/)
      expect(admin).not.toMatch(/\.admin-config-groups\s*\{[^}]*grid-template-columns:\s*repeat\(2,\s*minmax\(0,\s*1fr\)\)/)
      expect(admin).toMatch(/\.admin-v2 \.admin-config-groups \.admin-config-table\s*\{[^}]*min-width:\s*0;[^}]*table-layout:\s*fixed;/)
      expect(admin).toMatch(/\.admin-v2 \.admin-config-groups \.admin-config-table th\s*\{[^}]*white-space:\s*normal;/)
      expect(admin).toMatch(/\.admin-v2 \.admin-table\s*\{[^}]*min-width:\s*720px;/)
    })

    it.each(['--adm-cta-ink', '--adm-cta-focus'])('%s 使用深中性灰蓝而非咖啡色', (name) => {
      const hex = token(name)
      expect(hex).toMatch(/^#[\da-f]{6}$/i)
      const [red, green, blue] = hex.slice(1).match(/../g)!.map((channel) => parseInt(channel, 16))
      expect(red, `${name}: red <= green`).toBeLessThanOrEqual(green)
      expect(green, `${name}: green <= blue`).toBeLessThanOrEqual(blue)
      expect(blue - red, `${name}: neutral channel spread`).toBeLessThanOrEqual(32)
      expect(luminance(hex), `${name}: dark neutral`).toBeLessThan(.1)
    })

    it.each([
      ['普通', '--adm-cta-bg'],
      ['hover', '--adm-cta-hover-bg'],
    ])('%s CTA 橙色渐变的每个色阶与文字对比至少 4.5', (state, backgroundToken) => {
      const background = token(backgroundToken) || token('--adm-orange-grad')
      const foreground = token('--adm-cta-ink') || '#fff'
      const stops = background.match(/#[\da-f]{6}\b/gi) ?? []
      expect(stops.length).toBeGreaterThanOrEqual(2)
      for (const stop of stops) expect(contrast(foreground, stop), `${state}: ${foreground} / ${stop}`).toBeGreaterThanOrEqual(4.5)
      expect(background).not.toContain('--p-cta-grad')
    })

    it('CTA focus 色与白卡、橙色表面保持至少 3 的对比', () => {
      const focus = token('--adm-cta-focus') || '#1cb0f6'
      const surfaces = ['#ffffff', ...((token('--adm-cta-bg') + token('--adm-cta-hover-bg')).match(/#[\da-f]{6}\b/gi) ?? [])]
      for (const surface of surfaces) expect(contrast(focus, surface), `${focus} / ${surface}`).toBeGreaterThanOrEqual(3)
      expect(actionRule(':focus-visible')).toMatch(/outline:\s*3px solid var\(--adm-cta-focus\);/)
    })

    it('primary 与右推 CTA 统一状态，禁用不回退橙色且 hover 压过旧动作选择器', () => {
      expect(actionRule('')).toMatch(/min-height:\s*44px;[\s\S]*border-radius:\s*16px;[\s\S]*font-weight:\s*800;/)
      expect(actionRule(':not\\(:disabled\\)')).toMatch(/background:\s*var\(--adm-cta-bg\);[\s\S]*color:\s*var\(--adm-cta-ink\);/)
      expect(actionRule(':hover:not\\(:disabled\\)')).toMatch(/background:\s*var\(--adm-cta-hover-bg\);[\s\S]*filter:\s*none;[\s\S]*transform:\s*none;/)
      expect(actionRule(':disabled')).toMatch(/background:\s*#e5e5e5;[\s\S]*color:\s*#afafaf;[\s\S]*box-shadow:\s*0 2px 0 #e5e5e5;[\s\S]*filter:\s*none;[\s\S]*transform:\s*none;/)
    })

    it('顶栏头像不随用户卡 flex 收缩', () => {
      expect(admin).toMatch(/\.admin-v2 \.admin-shell-avatar\s*\{[^}]*flex:\s*0 0 auto;/)
    })
  })

  it('技能搜索和主题取色控件保持至少 44px 的可触控区域', () => {
    const skills = read('src/views/skills.css')
    const settings = read('src/views/settings.css')

    expect(skills).toMatch(/\.sk-tree-search input\s*\{[^}]*min-height:\s*44px;/)
    expect(settings).toMatch(/\.set-theme-eyedropper input\[type="color"\]\s*\{[^}]*min-width:\s*44px;[^}]*min-height:\s*44px;/)
  })
})
