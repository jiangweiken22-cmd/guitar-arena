import React from 'react'
import { cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import App from './App'
import { clearLocalData, putRecord } from './lib/db'
import { createProgress } from './domain/progress'
import { seedCurrentScoreForTest } from './test/seedScore'

const confirmedScore = {
  id: 'current',
  title: '技能练习曲',
  sourceFileName: 'skills.png',
  scoreKey: 'score-skills',
  detectedTechniqueIds: ['single-note', 'string-change', 'down-strum'] as const,
  verifiableTechniqueIds: [] as const,
  draft: {
    title: '技能练习曲',
    tuning: 'standard' as const,
    events: [],
  },
  createdAt: '2026-08-23T00:00:00.000Z',
}

describe('吉他技能树', () => {
  beforeEach(async () => {
    await clearLocalData()
    window.sessionStorage.setItem("tingxian-auth", "ken")
    window.localStorage.setItem("tingxian-active-account", "ken")
    await seedCurrentScoreForTest()
  })

  afterEach(() => cleanup())

  it('offers a direct skill-tree entry and shows visible synthesis routes', async () => {
    await putRecord('scores', confirmedScore)
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])

    expect(await screen.findByRole('heading', { name: '我的在练技能' })).toBeInTheDocument()
    expect(screen.getByText('本曲待练技巧')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /吉他技能树/ }))

    expect(await screen.findByRole('heading', { name: '吉他技能树' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '技能树总览' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '基础单音' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '展开基础单音完整分支' }))
    expect(screen.getByRole('region', { name: '基础单音' })).toBeInTheDocument()
    expect(screen.getByLabelText('基础单音分支说明')).toHaveTextContent('点击节点，查看练习说明与当前状态')
    expect(screen.getByRole('button', { name: '音阶旋律 技能详情' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '基础和弦' })).toBeNull()
    await user.click(screen.getByRole('button', { name: '返回技能树总览' }))
    await user.click(screen.getByRole('button', { name: '展开基础指力完整分支' }))
    expect(screen.getByRole('button', { name: '独立性 技能详情' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '返回技能树总览' }))
    await user.click(screen.getByRole('button', { name: '展开运指速度完整分支' }))
    expect(screen.getByRole('button', { name: '分解 技能详情' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '返回技能树总览' }))
    await user.click(screen.getByRole('button', { name: '展开手臂弹性 × 手腕弹性完整分支' }))
    expect(screen.getByRole('button', { name: '下扫 技能详情' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '上扫 技能详情' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '复合扫弦 技能详情' })).toBeInTheDocument()
  })

  it('renders the skill scroll that distinguishes score hints from reliable review', async () => {
    await putRecord('scores', confirmedScore)
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])

    const tree = (await screen.findByText('单音音高', { selector: '.sd-skill-name' })).closest('.current-skill-nodes')!
    expect(within(tree).getAllByText('状态未同步').length).toBeGreaterThan(0)
    expect(within(tree).getAllByText(/本曲已识别，上传演奏视频后由 AI 或老师复核/)).toHaveLength(3)
  })

  it('locates a uniquely matching branch from skill search and can return to the overview', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])
    await user.click(await screen.findByRole('button', { name: /吉他技能树/ }))

    await user.type(screen.getByRole('textbox', { name: '搜索技能' }), '分解')
    expect(await screen.findByRole('region', { name: '运指速度完整技能路线' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '分解 技能详情' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '基础单音' })).toBeNull()

    await user.click(screen.getByRole('button', { name: '返回技能树总览' }))
    expect(screen.getByRole('region', { name: '技能树总览' })).toBeInTheDocument()
  })

  it('adds a serpentine branch browser without implying lesson unlock order', async () => {
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])
    await user.click(await screen.findByRole('button', { name: /吉他技能树/ }))

    const route = screen.getByRole('region', { name: '技能系探索路线' })
    const stops = within(route).getAllByRole('button')
    expect(stops.map((button) => button.getAttribute('aria-label'))).toEqual([
      '查看基本天赋技能系', '查看基础单音技能系', '查看基础指力技能系',
      '查看基础和弦技能系', '查看运指速度技能系', '查看手臂弹性 × 手腕弹性技能系',
    ])
    expect(route).toHaveTextContent('不代表学习先后或解锁条件')
    expect(route).toHaveTextContent('基本天赋')
    expect(route).toHaveTextContent('教材关系图')
    expect(stops.every((button) => !button.hasAttribute('disabled'))).toBe(true)

    await user.click(stops[4])
    expect(stops[4]).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('region', { name: '运指速度完整技能路线' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '技能系探索路线' })).toBeInTheDocument()
  })

  it('keeps all six branch graphs and their prototype-style footer cues reachable', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])
    await user.click(await screen.findByRole('button', { name: /吉他技能树/ }))

    const branches = [
      ['基本天赋', 4, 3],
      ['基础单音', 7, 6],
      ['基础指力', 8, 7],
      ['基础和弦', 9, 10],
      ['运指速度', 13, 17],
      ['手臂弹性 × 手腕弹性', 21, 20],
    ] as const
    expect(branches.reduce((sum, [, count]) => sum + count, 0)).toBe(62)
    for (const [name, nodeCount, edgeCount] of branches) {
      await user.click(screen.getByRole('button', { name: `展开${name}完整分支` }))
      const region = screen.getByRole('region', { name })
      expect(region.querySelectorAll('.skill-chart-node')).toHaveLength(nodeCount)
      expect(region.querySelectorAll('.sk-desktop-connections .sk-edge')).toHaveLength(edgeCount)
      expect(region.querySelectorAll('.sk-mobile-connections .sk-edge')).toHaveLength(edgeCount)
      expect(within(region).getByRole('contentinfo', { name: `${name}分支说明` })).toHaveTextContent('点击节点，查看练习说明与当前状态')
      await user.click(screen.getByRole('button', { name: '返回技能树总览' }))
    }
  })

  it('keeps skill-path nodes as native buttons and reports progress state without changing the 62-node map', async () => {
    const user = userEvent.setup()
    render(<App />)
    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])
    await user.click(await screen.findByRole('button', { name: /吉他技能树/ }))
    await user.click(screen.getByRole('button', { name: '展开基础单音完整分支' }))

    const node = screen.getByRole('button', { name: '音阶旋律 技能详情' })
    expect(node.tagName).toBe('BUTTON')
    expect(node).toHaveAttribute('data-progress-state', 'unsynced')
    expect(screen.getByRole('region', { name: '基础单音' }).querySelectorAll('.skill-chart-node')).toHaveLength(7)
  })

  it('uses the 2026-09-07 asset batch in equipment and treasure without retired poster workspace', async () => {
    const progress = createProgress()
    await putRecord('progress', { id: 'current', ...progress, claimedTreasures: [7] })
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })

    // v8: 9 枚水彩彩蛋收藏盒迁入个人主页与设置页
    await user.click(screen.getAllByRole('button', { name: '设置' })[0])
    await screen.findByRole('heading', { name: '我的个人主页与设置' })
    expect(screen.getByRole('img', { name: '萤火音符' })).toHaveAttribute('src', './assets/generated/egg-firefly-note-20260907.webp')

    // v8: 积分与奖励页首屏默认展开舞台外观与装扮兑换
    await user.click(screen.getAllByRole('button', { name: '奖励' })[0])
    /* 皮肤现在是绑定主角的完整 GIF 套组，不再把旧贴纸位图当作展示素材。 */
    expect(await screen.findByRole('img', { name: /星光皮肤/ })).toHaveAttribute('src', '/api/v1/private-assets/skin-private-yiyi-queen-sun-v3.gif')
    expect(screen.getByRole('img', { name: '星辉边框' })).toHaveAttribute('src', './assets/generated/prototype-stage-frame-starlight-20261006-v6.png')
    expect(screen.getByRole('img', { name: '星图罗盘商店装备' })).toHaveAttribute('src', './assets/generated/prototype-gear-star-map-20261001-transparent.png')

    // 海报双卡工作区已下线：练习页不再提供海报双卡入口，且计时不伪装准确率
    await user.click(screen.getAllByRole('button', { name: '首页' })[0])
    await user.click(await screen.findByRole('button', { name: '练习' }))
    expect(await screen.findByRole('heading', { name: '看着谱，练起来' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /海报分享|海报工作区/ })).toBeNull()
    expect(screen.queryByText(/麦克风|准确率|判分/)).toBeNull()
  })

  it('keeps a passed treasure chest visible until it is opened', async () => {
    const progress = createProgress()
    await putRecord('progress', { id: 'current', ...progress, expeditionStep: 8, points: 45 })
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '奖励' })[0])

    // v8: 有待领取探险里程碑宝箱时，积分探险手风琴自动展开并突出展示待开宝箱
    expect(await screen.findByText('🎁 第 7 站宝箱可开')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '第 7 站探险宝箱已就绪' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '开启探险宝箱' })).toBeInTheDocument()
  })

  it('shows the generated skill icon on a lit skill node', async () => {
    const progress = createProgress()
    await putRecord('progress', {
      id: 'current',
      ...progress,
      passedScoreKeysByTechnique: { 'single-note': ['piece-a'] },
    })
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])

    const tree = (await screen.findByRole('img', { name: '单音音高技能图标' })).closest('.current-skill-nodes')!
    expect(await within(tree).findByRole('img', { name: '单音音高技能图标' })).toHaveAttribute('src', './assets/generated/prototype-skill-card-single-note-20261001-transparent-192.webp')
  })

  it('marks all detected score techniques as current while leaving proof to video or teacher review', async () => {
    await putRecord('scores', confirmedScore)
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])

    expect(await screen.findByRole('heading', { name: '我的在练技能' })).toBeInTheDocument()
    expect(screen.getByText('本曲待练技巧')).toBeInTheDocument()
    // P6:技能成长树面板与下方本曲技巧网格各自异步加载,这里统一用 findBy* 等待旧网格就绪
    expect((await screen.findAllByText('单音音高')).length).toBeGreaterThan(0)
    expect(await screen.findByText(/自动识别的技巧只作为练习提示/)).toBeInTheDocument()
    // 所有由当前谱面识别出的技巧都属于“本曲在练”，可靠点亮另由视频或老师复核。
    const tree = (await screen.findByText('单音音高', { selector: '.sd-skill-name' })).closest('.current-skill-nodes')!
    const nodeOf = (name: string) => within(tree).getByText(name, { selector: '.sd-skill-name' }).closest('.sd-skill-node')
    expect(nodeOf('单音音高')).toHaveClass('is-current')
    expect(nodeOf('旋律衔接')).toHaveClass('is-current')
    expect(nodeOf('下扫弦')).toHaveClass('is-current')
    expect(within(tree).getAllByText(/上传演奏视频后由 AI 或老师复核/)).toHaveLength(3)
  })

  it('lets three passed scores craft a combined skill', async () => {
    await putRecord('scores', confirmedScore)
    await putRecord('progress', {
      id: 'current',
      points: 0,
      checkIns: [],
      streak: 0,
      weeklyDays: 0,
      expeditionStep: 0,
      inventory: [],
      makeUpsByWeek: {},
      awardedMilestones: [],
      completedWeeklyGoals: [],
      claimedTreasures: [],
      evaluatedScoreKeys: ['a', 'b', 'c'],
      passedScoreKeysByTechnique: { 'single-note': ['a', 'b', 'c'], 'string-change': ['a', 'b', 'c'] },
      craftedTechniqueIds: [],
    })
    const user = userEvent.setup()
    render(<App />)

    await screen.findByRole('heading', { name: '每天，听见一点进步' })
    await user.click(screen.getAllByRole('button', { name: '技能' })[0])
    await user.click(await screen.findByRole('button', { name: /吉他技能树/ }))
    await user.click(await screen.findByRole('button', { name: '展开运指速度完整分支' }))
    await user.click(await screen.findByRole('button', { name: '分解 技能详情' }))
    await user.click(await screen.findByRole('button', { name: '合成这个组合技能' }))

    expect(await screen.findByText('已合成「旋律连贯」')).toHaveAttribute('role', 'status')
    await user.click(screen.getByRole('button', { name: '分解 技能详情' }))
    /* 新旧对应:旧版详情只有状态标签一处「已合成」;重制版「合成条件」目标卡也展示同一状态,
       故改为 findAllByText 断言至少一处可见 */
    expect((await screen.findAllByText('已合成')).length).toBeGreaterThan(0)
  })
})
