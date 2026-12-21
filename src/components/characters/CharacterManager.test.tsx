/**
 * P2 角色管理 UI 测试(契约对齐 server/routes-characters.mjs,内存 mock 服务端):
 * ① 角色网格卡渲染(徽章/素材状态/fallback);② 创建向导步骤流转与系统提示词预览;
 * ③ 未点「确认生成」不提交任何生成请求;④ 删除二次确认与主角 409 提示;
 * ⑤ 角色库无限保存(null)与显式上限策略禁用创建;⑥ 移出舞台走 set-companion active:false;
 * ⑦ 素材审批状态机;⑧ 游标分页「加载更多伙伴」累加。
 */

import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'

import { CharacterManagerPanel } from './CharacterManagerPanel'
import { beginSession, updateAccount } from '../../domain/accounts'
import { migratePackWorldProfile } from '../../domain/world'
import { buildCharacterPromptPreview, type CharacterRoster, type CharacterView } from '../../lib/api/characters'
import { mockApiFetch } from '../../test/mockAuth'

/* ── 内存 mock 服务端 ── */

type RecordedCall = { path: string; method: string; body: Record<string, unknown> }

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

function makeCharacter(overrides: Partial<CharacterView> = {}): CharacterView {
  const id = overrides.id ?? 'c-x'
  return {
    id,
    userId: 'u-test',
    source: 'custom',
    name: id,
    role: 'companion',
    personality: '温柔耐心',
    speciesOrType: '小狐狸',
    clothing: '连帽卫衣',
    colorPalette: ['#F3B73F'],
    favoriteElements: ['木吉他'],
    promptStatus: 'confirmed',
    assetVersion: 'v1',
    status: 'fallback',
    reactionAssetIds: [],
    stageStatus: 'candidate',
    createdAt: '2026-09-01T00:00:00.000Z',
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  }
}

function makeRoster(overrides: Partial<CharacterRoster> = {}): CharacterRoster {
  return {
    userId: 'u-test',
    activeProtagonistId: null,
    activeCompanionIds: [],
    candidateCharacterIds: [],
    customCharacterIds: [],
    /* 与服务端新契约一致:默认 null=角色库无限保存;显式上限策略由用例按需覆盖。 */
    maxCustomCharacters: null,
    maxActiveCharacters: 6,
    updatedAt: '2026-09-01T00:00:00.000Z',
    ...overrides,
  }
}

type MockState = { characters: CharacterView[]; roster: CharacterRoster }

/** 按服务端口径同步 roster 与每个角色的 stageStatus/role。 */
function syncStage(state: MockState): void {
  for (const character of state.characters) {
    if (state.roster.activeProtagonistId === character.id) {
      character.stageStatus = 'protagonist'
      character.role = 'protagonist'
    } else if (state.roster.activeCompanionIds.includes(character.id)) {
      character.stageStatus = 'companion'
      character.role = 'companion'
    } else {
      character.stageStatus = 'candidate'
      character.role = 'companion'
    }
  }
}

function installCharactersServer(initial: MockState) {
  const state: MockState = {
    characters: initial.characters.map((character) => ({ ...character })),
    roster: { ...initial.roster },
  }
  syncStage(state)
  const calls: RecordedCall[] = []
  let draftCount = 0

  mockApiFetch((path, method, body) => {
    if (!path.startsWith('/api/v1/characters')) return undefined
    calls.push({ path, method, body })

    if (path.startsWith('/api/v1/characters') && method === 'GET') {
      const [pathname, queryString] = path.split('?')
      if (pathname === '/api/v1/characters') {
        const params = new URLSearchParams(queryString ?? '')
        const limit = Number.parseInt(params.get('limit') ?? '', 10)
        if (!Number.isInteger(limit) || limit <= 0) {
          return json({ characters: state.characters, roster: state.roster })
        }
        /* 与服务端游标分页同口径:(createdAt, id) 升序稳定翻页,limit+1 探测下一页 */
        const ordered = [...state.characters].sort((a, b) =>
          a.createdAt === b.createdAt ? (a.id < b.id ? -1 : 1) : (a.createdAt < b.createdAt ? -1 : 1))
        let start = 0
        const cursorRaw = params.get('cursor')
        if (cursorRaw) {
          try {
            const parsed = JSON.parse(Buffer.from(cursorRaw, 'base64url').toString('utf8')) as { c: string; i: string }
            start = ordered.findIndex((item) => item.createdAt > parsed.c || (item.createdAt === parsed.c && item.id > parsed.i))
            if (start < 0) start = ordered.length
          } catch {
            start = 0
          }
        }
        const windowRows = ordered.slice(start, start + limit + 1)
        const hasMore = windowRows.length > limit
        const slice = hasMore ? windowRows.slice(0, limit) : windowRows
        const last = slice[slice.length - 1]
        return json({
          characters: slice,
          roster: state.roster,
          nextCursor: hasMore && last
            ? Buffer.from(JSON.stringify({ c: last.createdAt, i: last.id }), 'utf8').toString('base64url')
            : null,
          total: state.characters.length,
        })
      }
    }
    if (path === '/api/v1/characters/draft' && method === 'POST') {
      const maxCustom = state.roster.maxCustomCharacters
      if (maxCustom !== null && maxCustom !== undefined && state.roster.customCharacterIds.length >= maxCustom) {
        return json({ error: `最多可以创建 ${maxCustom} 个自定义角色，先删除一个再来吧` }, 409)
      }
      draftCount += 1
      const character = makeCharacter({
        id: `draft-${draftCount}`,
        name: String(body.name ?? ''),
        personality: String(body.personality ?? ''),
        speciesOrType: String(body.speciesOrType ?? ''),
        clothing: String(body.clothing ?? ''),
        colorPalette: body.colorPalette as string[],
        favoriteElements: (body.favoriteElements as string[]) ?? [],
        promptStatus: 'draft',
        customPrompt: buildCharacterPromptPreview({
          name: String(body.name ?? ''),
          speciesOrType: String(body.speciesOrType ?? ''),
          personality: String(body.personality ?? ''),
          clothing: String(body.clothing ?? ''),
          colorPalette: (body.colorPalette as string[]) ?? [],
          favoriteElements: (body.favoriteElements as string[]) ?? [],
          extraRequest: String(body.extraRequest ?? ''),
        }),
      })
      state.characters.push(character)
      state.roster.customCharacterIds.push(character.id)
      state.roster.candidateCharacterIds.push(character.id)
      return json({ character }, 201)
    }

    const match = path.match(/^\/api\/v1\/characters\/([^/]+)(?:\/(confirm-generation|approve-asset|reject-asset|set-protagonist|set-companion|regenerate))?$/)
    const character = match ? state.characters.find((item) => item.id === match[1]) : undefined
    if (!match || !character) return json({ error: '角色不存在' }, 404)
    const action = match[2]

    if (method === 'DELETE' && !action) {
      if (character.source === 'default') return json({ error: '默认角色会一直陪着大家，不能删除哦' }, 409)
      if (state.roster.activeProtagonistId === character.id) {
        return json({ error: '当前主角不能直接删除，先换一个新主角吧' }, 409)
      }
      state.characters = state.characters.filter((item) => item.id !== character.id)
      state.roster.activeCompanionIds = state.roster.activeCompanionIds.filter((id) => id !== character.id)
      state.roster.candidateCharacterIds = state.roster.candidateCharacterIds.filter((id) => id !== character.id)
      state.roster.customCharacterIds = state.roster.customCharacterIds.filter((id) => id !== character.id)
      return json({ ok: true, deletedId: character.id, roster: state.roster })
    }
    if (action === 'confirm-generation' && method === 'POST') {
      if (character.promptStatus !== 'draft') return json({ error: '提示词已经确认过了，素材正在排队或生成中' }, 409)
      character.customPrompt = String(body.prompt ?? character.customPrompt ?? '')
      character.promptStatus = 'queued'
      character.status = 'generating'
      character.generation = { status: 'queued' }
      return json({ character, taskId: `task-${character.id}` })
    }
    /* 素材审批状态机(计划A §6):approve 后 pending → approved 才对外展示;reject 仅清 pending */
    if (action === 'approve-asset' && method === 'POST') {
      if (!character.pendingAssetId) return json({ error: '现在没有待确认的新形象，生成完成后再来看看吧' }, 409)
      character.approvedAssetId = character.pendingAssetId
      character.approvedVersion = character.pendingVersion ?? character.assetVersion
      character.approvedAsset = character.pendingAsset
      character.pendingAssetId = undefined
      character.pendingVersion = undefined
      character.pendingAsset = undefined
      character.status = 'ready'
      return json({ character })
    }
    if (action === 'reject-asset' && method === 'POST') {
      if (!character.pendingAssetId) return json({ error: '现在没有待确认的新形象' }, 409)
      character.pendingAssetId = undefined
      character.pendingVersion = undefined
      character.pendingAsset = undefined
      character.status = character.approvedAssetId ? 'ready' : 'fallback'
      return json({ character })
    }
    if (action === 'set-protagonist' && method === 'POST') {
      const old = state.roster.activeProtagonistId
      state.roster.activeCompanionIds = state.roster.activeCompanionIds.filter((id) => id !== character.id)
      state.roster.candidateCharacterIds = state.roster.candidateCharacterIds.filter((id) => id !== character.id)
      if (old) state.roster.candidateCharacterIds = [old, ...state.roster.candidateCharacterIds]
      state.roster.activeProtagonistId = character.id
      syncStage(state)
      return json({ character, roster: state.roster })
    }
    if (action === 'set-companion' && method === 'POST') {
      const active = body.active !== false
      if (state.roster.activeProtagonistId === character.id) {
        return json({ error: '主角已经在舞台上啦，先换一个主角再调整吧' }, 409)
      }
      if (active && !state.roster.activeCompanionIds.includes(character.id)) {
        if (state.roster.activeCompanionIds.length + 1 >= state.roster.maxActiveCharacters) {
          return json({ error: `舞台最多 ${state.roster.maxActiveCharacters} 个出场角色，先移出一个吧` }, 409)
        }
        state.roster.candidateCharacterIds = state.roster.candidateCharacterIds.filter((id) => id !== character.id)
        state.roster.activeCompanionIds.push(character.id)
      } else if (!active) {
        state.roster.activeCompanionIds = state.roster.activeCompanionIds.filter((id) => id !== character.id)
        state.roster.candidateCharacterIds = [character.id, ...state.roster.candidateCharacterIds]
      }
      syncStage(state)
      return json({ character, roster: state.roster })
    }
    if (action === 'regenerate' && method === 'POST') {
      if (character.promptStatus === 'draft') return json({ error: '先确认提示词，再开始生成吧' }, 409)
      character.status = 'generating'
      character.generation = { status: 'queued' }
      return json({ character, taskId: `task-${character.id}` })
    }
    return json({ error: 'not found' }, 404)
  })

  return { calls, state }
}

/* ── 向导走查辅助 ── */

/* userEvent 14 在 React 19 受控输入上逐字输入会丢字(已知兼容问题),
   文本输入统一用 fireEvent.change 一次性写入,与真实浏览器输入等价。 */
function changeValue(element: HTMLElement, value: string) {
  fireEvent.change(element, { target: { value } })
}

async function walkWizardToPreview(user: ReturnType<typeof userEvent.setup>) {
  await user.click(await screen.findByRole('button', { name: '创建新角色' }))
  changeValue(await screen.findByLabelText('角色名字'), '糖糖')
  await user.click(screen.getByRole('button', { name: '下一步' }))
  await user.click(await screen.findByRole('button', { name: '小狐狸' }))
  await user.click(screen.getByRole('button', { name: '下一步' }))
  await user.click(await screen.findByRole('button', { name: '热血小教练' }))
  await user.click(screen.getByRole('button', { name: '下一步' }))
  await user.click(await screen.findByRole('button', { name: '连帽卫衣' }))
  await user.click(screen.getByRole('button', { name: '下一步' }))
  await user.click(await screen.findByRole('button', { name: '选择颜色 #F3B73F' }))
  await user.click(screen.getByRole('button', { name: '下一步' }))
  await user.click(await screen.findByRole('button', { name: '木吉他' }))
  await user.click(screen.getByRole('button', { name: '下一步' }))
  changeValue(await screen.findByLabelText('额外要求'), '戴着星星发夹')
  await user.click(screen.getByRole('button', { name: '下一步' }))
}

describe('P2 角色管理与创建向导', () => {
  afterEach(() => cleanup())

  it('角色服务暂时不可用时仍显示六个默认角色快照，并提供重试入口', async () => {
    beginSession('test')
    mockApiFetch((path, method) => {
      if (path.startsWith('/api/v1/characters') && method === 'GET') return json({ error: '暂时不可用' }, 503)
      return undefined
    })
    render(<CharacterManagerPanel />)

    expect(await screen.findByRole('alert')).toHaveTextContent('暂时不可用')
    expect(screen.getByText(/本机已知角色快照/)).toBeInTheDocument()
    expect(screen.getAllByTestId(/^character-card-offline:.*:default:/)).toHaveLength(6)
    expect(screen.getByRole('button', { name: '再试一次' })).toBeInTheDocument()
  })

  it('角色服务失败回退仍隔离普通账号，并为 Ken 保留私人阵容与六默认候选', async () => {
    const legacyWorld = migratePackWorldProfile('test', 'magic-queen', '2026-09-22T00:00:00.000Z')!
    updateAccount('test', (account) => ({
      ...account,
      profile: {
        childName: '测试学员', favorites: '', storyPackId: 'magic-queen', storyline: '',
        goal: { weeklySessions: 5, dailyMinutes: 20 }, onboarded: true, world: legacyWorld,
      },
    }))
    mockApiFetch((path, method) => {
      if (path.startsWith('/api/v1/characters') && method === 'GET') return json({ error: '暂时不可用' }, 503)
      return undefined
    })

    beginSession('test')
    const ordinary = render(<CharacterManagerPanel />)
    await screen.findByRole('alert')
    expect(screen.getAllByTestId(/^character-card-offline:test:default:/)).toHaveLength(6)
    expect(screen.queryByText(/一一女王|彩虹小猫|幻影小猫|小云云|乱糟糟/)).not.toBeInTheDocument()
    ordinary.unmount()

    beginSession('ken')
    render(<CharacterManagerPanel />)
    await screen.findByRole('alert')
    expect(screen.getAllByTestId(/^character-card-offline:ken:legacy:/)).toHaveLength(5)
    expect(screen.getAllByTestId(/^character-card-offline:ken:default:/)).toHaveLength(6)
    const queenCard = screen.getByTestId('character-card-offline:ken:legacy:yiyi-queen')
    expect(within(queenCard).getByText('主角')).toBeInTheDocument()
    expect(within(queenCard).getByAltText('一一女王的角色图')).toBeInTheDocument()
    expect(within(queenCard).getByText('内置形象')).toBeInTheDocument()
    expect(within(queenCard).queryByText('素材准备中')).not.toBeInTheDocument()
    const pangdaCard = screen.getByTestId('character-card-offline:ken:default:pangda')
    expect(within(pangdaCard).getByAltText('胖哒的角色图')).toBeInTheDocument()
    expect(within(pangdaCard).getByText('内置形象')).toBeInTheDocument()
    expect(within(pangdaCard).queryByText('素材准备中')).not.toBeInTheDocument()
    for (const id of ['pangda', 'momo', 'lili', 'aju', 'ameng', 'qiqi']) {
      expect(within(screen.getByTestId(`character-card-offline:ken:default:${id}`)).getByText('候选')).toBeInTheDocument()
    }
  })

  it('① 角色卡渲染:主角/配角/候选徽章、Kimi 素材状态与 fallback 占位', async () => {
    installCharactersServer({
      characters: [
        makeCharacter({
          id: 'pangda',
          name: '胖哒',
          source: 'default',
          personality: '暖心鼓励队长',
          status: 'ready',
          /* 素材审批状态机(计划A §6):生成图经用户确认(approved)后才算「素材就绪」并对外展示 */
          approvedAssetId: 'task-pangda',
          approvedVersion: 'v1',
          approvedAsset: { status: 'succeeded', assetPath: 'u-test/world/character-base-pangda.svg' },
          generation: { status: 'succeeded', assetPath: 'u-test/world/character-base-pangda.svg' },
        }),
        makeCharacter({ id: 'c-1', name: '糖糖' }),
        makeCharacter({ id: 'c-2', name: '闹闹', personality: '调皮幽默', status: 'generating', generation: { status: 'running' } }),
        makeCharacter({ id: 'c-3', name: '点点', status: 'failed', generation: { status: 'failed', fallbackPath: 'placeholders/neutral-character.svg', errorCode: 'MINIMAX_UNAVAILABLE' } }),
      ],
      roster: makeRoster({
        activeProtagonistId: 'pangda',
        activeCompanionIds: ['c-2'],
        candidateCharacterIds: ['c-1', 'c-3'],
        customCharacterIds: ['c-1', 'c-2', 'c-3'],
      }),
    })

    render(<CharacterManagerPanel />)

    const pangdaCard = (await screen.findByTestId('character-card-pangda'))
    expect(within(pangdaCard).getByText('主角')).toBeInTheDocument()
    expect(within(pangdaCard).getByText('素材就绪')).toBeInTheDocument()
    expect(within(pangdaCard).getByAltText('胖哒的角色图'))
      .toHaveAttribute('src', '/media/u-test/world/character-base-pangda.svg')
    // 主角不再提供「设为主角」;默认角色不提供删除
    expect(within(pangdaCard).queryByRole('button', { name: '设为主角' })).not.toBeInTheDocument()
    expect(within(pangdaCard).queryByRole('button', { name: /删除/ })).not.toBeInTheDocument()

    const candidateCard = screen.getByTestId('character-card-c-1')
    expect(within(candidateCard).getByText('候选')).toBeInTheDocument()
    expect(within(candidateCard).getByText('素材准备中')).toBeInTheDocument()
    expect(within(candidateCard).getByLabelText('糖糖的形象还在准备中')).toBeInTheDocument()
    // 高保真卡面仅留「编辑」；换主角/配角、统计、删除收进现有详情弹层。
    expect(within(candidateCard).getByRole('button', { name: '编辑' })).toBeInTheDocument()
    await userEvent.setup().click(within(candidateCard).getByRole('button', { name: '编辑' }))
    const editDialog = await screen.findByRole('dialog', { name: '编辑角色 糖糖' })
    expect(within(editDialog).getByRole('button', { name: '设为主角' })).toBeInTheDocument()
    expect(within(editDialog).getByRole('button', { name: '设为配角' })).toBeInTheDocument()
    expect(within(editDialog).getByRole('button', { name: '删除角色' })).toBeInTheDocument()
    expect(within(editDialog).getByRole('button', { name: '出场统计' })).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'Escape' })

    const generatingCard = screen.getByTestId('character-card-c-2')
    expect(within(generatingCard).getByText('配角')).toBeInTheDocument()
    expect(within(generatingCard).getByText('素材生成中…')).toBeInTheDocument()

    const failedCard = screen.getByTestId('character-card-c-3')
    expect(within(failedCard).getByText('生成失败 · 可重试')).toBeInTheDocument()
    expect(within(failedCard).getByAltText('点点的占位形象'))
      .toHaveAttribute('src', '/media/placeholders/neutral-character.svg')
  })

  it('② 创建向导:步骤流转到底,系统提示词预览可编辑,含三条强制提示', async () => {
    installCharactersServer({ characters: [], roster: makeRoster() })
    const user = userEvent.setup()
    render(<CharacterManagerPanel />)

    await walkWizardToPreview(user)

    const promptBox = await screen.findByLabelText('角色提示词')
    expect(promptBox).toHaveValue(buildCharacterPromptPreview({
      name: '糖糖',
      speciesOrType: '小狐狸',
      personality: '热血小教练',
      clothing: '连帽卫衣',
      colorPalette: ['#F3B73F'],
      favoriteElements: ['木吉他'],
      extraRequest: '戴着星星发夹',
    }))
    expect(screen.getByText('将生成原创角色')).toBeInTheDocument()
    expect(screen.getByText('不会复制受版权保护角色')).toBeInTheDocument()
    expect(screen.getByText('图片中的文字由应用后期排版')).toBeInTheDocument()

    // 提示词可编辑
    changeValue(promptBox, '生成原创吉他学习陪练角色“糖糖”,抱着木吉他。')
    expect(screen.getByRole('button', { name: /确认描述并生成/ })).toBeEnabled()
  })

  it('切换主角时说明优先使用当前角色，不改写历史内容', async () => {
    installCharactersServer({
      characters: [
        makeCharacter({ id: 'c-main', name: '闪闪' }),
        makeCharacter({ id: 'c-side', name: '点点' }),
      ],
      roster: makeRoster({
        activeProtagonistId: 'c-main',
        candidateCharacterIds: ['c-side'],
        customCharacterIds: ['c-main', 'c-side'],
      }),
    })
    const user = userEvent.setup()
    render(<CharacterManagerPanel />)

    await user.click(within(await screen.findByTestId('character-card-c-side')).getByRole('button', { name: '编辑' }))
    await user.click(within(await screen.findByRole('dialog', { name: '编辑角色 点点' })).getByRole('button', { name: '设为主角' }))

    expect(await screen.findByRole('status')).toHaveTextContent('点点 已设为当前主角，接下来的内容会优先使用这个角色。')
    expect(within(screen.getByTestId('character-card-c-side')).getByText('主角')).toBeInTheDocument()
    expect(within(screen.getByTestId('character-card-c-main')).getByText('候选')).toBeInTheDocument()
  })

  it('③ 未点击「确认生成」不提交;确认后先建草稿再入队(带编辑后提示词)', async () => {
    const server = installCharactersServer({ characters: [], roster: makeRoster() })
    const user = userEvent.setup()
    render(<CharacterManagerPanel />)

    await walkWizardToPreview(user)
    await screen.findByLabelText('角色提示词')

    // 关键断言:未确认前没有任何 mutation(草稿/生成都不发)
    expect(server.calls.filter((call) => call.method !== 'GET')).toEqual([])

    await changeValue(screen.getByLabelText('角色提示词'), '生成原创角色“糖糖”,小狐狸,穿连帽卫衣。')
    await user.click(screen.getByRole('button', { name: /确认描述并生成/ }))

    await screen.findByText(/已开始为 糖糖 生成形象/)
    const mutations = server.calls.filter((call) => call.method !== 'GET')
    expect(mutations.map((call) => `${call.method} ${call.path}`)).toEqual([
      'POST /api/v1/characters/draft',
      'POST /api/v1/characters/draft-1/confirm-generation',
    ])
    expect(mutations[1].body.prompt).toBe('生成原创角色“糖糖”,小狐狸,穿连帽卫衣。')

    // 新角色进入候选区,状态诚实显示生成中
    const newCard = await screen.findByTestId('character-card-draft-1')
    expect(within(newCard).getByText('素材生成中…')).toBeInTheDocument()
  })

  it('④ 删除需二次确认;当前主角删除被 409 时提示先切换主角', async () => {
    const server = installCharactersServer({
      characters: [
        makeCharacter({ id: 'c-main', name: '闪闪' }),
        makeCharacter({ id: 'c-side', name: '点点' }),
      ],
      roster: makeRoster({
        activeProtagonistId: 'c-main',
        candidateCharacterIds: ['c-side'],
        customCharacterIds: ['c-main', 'c-side'],
      }),
    })
    const user = userEvent.setup()
    render(<CharacterManagerPanel />)

    // 二次确认:点「删除」先出确认框,不发请求
    const sideCard = await screen.findByTestId('character-card-c-side')
    await user.click(within(sideCard).getByRole('button', { name: '编辑' }))
    await user.click(within(await screen.findByRole('dialog', { name: '编辑角色 点点' })).getByRole('button', { name: '删除角色' }))
    const dialog = await screen.findByRole('alertdialog', { name: '删除角色 点点' })
    expect(server.calls.some((call) => call.method === 'DELETE')).toBe(false)
    await user.click(within(dialog).getByRole('button', { name: '确认删除' }))
    await waitFor(() => expect(screen.queryByTestId('character-card-c-side')).not.toBeInTheDocument())
    expect(server.calls.some((call) => call.method === 'DELETE' && call.path === '/api/v1/characters/c-side')).toBe(true)

    // 主角删除:409 文案在确认框内如实展示,卡片仍在
    const mainCard = await screen.findByTestId('character-card-c-main')
    await user.click(within(mainCard).getByRole('button', { name: '编辑' }))
    await user.click(within(await screen.findByRole('dialog', { name: '编辑角色 闪闪' })).getByRole('button', { name: '删除角色' }))
    const mainDialog = await screen.findByRole('alertdialog', { name: '删除角色 闪闪' })
    await user.click(within(mainDialog).getByRole('button', { name: '确认删除' }))
    expect(await within(mainDialog).findByRole('alert')).toHaveTextContent('当前主角不能直接删除，先换一个新主角吧')
    expect(screen.getByTestId('character-card-c-main')).toBeInTheDocument()
  })

  it('⑤ 角色库无限保存:6 个自定义角色时创建入口仍可用,计数显示角色库总数', async () => {
    const customs = Array.from({ length: 6 }, (_, index) => makeCharacter({ id: `c-${index}`, name: `伙伴${index}` }))
    installCharactersServer({
      characters: customs,
      roster: makeRoster({
        /* null=无限保存(服务端新契约):不再按 6 个上限禁用创建 */
        maxCustomCharacters: null,
        candidateCharacterIds: customs.map((character) => character.id),
        customCharacterIds: customs.map((character) => character.id),
      }),
    })
    render(<CharacterManagerPanel />)

    const createButton = await screen.findByRole('button', { name: '创建新角色' })
    expect(createButton).toBeEnabled()
    expect(screen.getByText('角色库共 6 位角色')).toBeInTheDocument()
    expect(screen.getByText(/角色库可以一直保存，舞台最多六位出场角色/)).toBeInTheDocument()
  })

  it('⑤b 显式上限策略:maxCustomCharacters=12 且已达上限时禁用创建入口', async () => {
    const customs = Array.from({ length: 12 }, (_, index) => makeCharacter({ id: `cap-${index}`, name: `伙伴${index}` }))
    installCharactersServer({
      characters: customs,
      roster: makeRoster({
        maxCustomCharacters: 12,
        candidateCharacterIds: customs.map((character) => character.id),
        customCharacterIds: customs.map((character) => character.id),
      }),
    })
    render(<CharacterManagerPanel />)

    const createButton = await screen.findByRole('button', { name: '自定义角色已达 12 个上限' })
    expect(createButton).toBeDisabled()
    expect(screen.getByText('角色库共 12 位角色')).toBeInTheDocument()
    expect(screen.getByText(/先删除一个再来吧/)).toBeInTheDocument()
  })

  it('⑤c 角色库计数包含默认角色,不会显示误导性的自定义 0', async () => {
    const defaults = Array.from({ length: 7 }, (_, index) => makeCharacter({
      id: `default-${index}`,
      name: `默认伙伴${index}`,
      source: 'default',
    }))
    installCharactersServer({
      characters: defaults,
      roster: makeRoster({
        candidateCharacterIds: defaults.map((character) => character.id),
        customCharacterIds: [],
      }),
    })
    render(<CharacterManagerPanel />)

    expect(await screen.findByText('角色库共 7 位角色')).toBeInTheDocument()
    expect(screen.queryByText('已保存 0 位角色')).not.toBeInTheDocument()
  })

  it('⑧ 游标分页:超过一页显示「加载更多伙伴」,点击后累加不重复', async () => {
    const customs = Array.from({ length: 15 }, (_, index) =>
      makeCharacter({ id: `page-${String(index).padStart(2, '0')}`, name: `分页伙伴${index}` }))
    installCharactersServer({
      characters: customs,
      roster: makeRoster({
        candidateCharacterIds: customs.map((character) => character.id),
        customCharacterIds: customs.map((character) => character.id),
      }),
    })
    const user = userEvent.setup()
    render(<CharacterManagerPanel />)

    // 第一页 12 位:分页信息条与加载更多入口出现
    expect(await screen.findByTestId('character-card-page-00')).toBeInTheDocument()
    expect(screen.getByTestId('character-card-page-11')).toBeInTheDocument()
    expect(screen.queryByTestId('character-card-page-12')).not.toBeInTheDocument()
    expect(screen.getByText('已展示 12/15 位角色')).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '加载更多伙伴' }))

    // 第二页 3 位累加进来且不重复;全部加载后入口消失
    expect(await screen.findByTestId('character-card-page-14')).toBeInTheDocument()
    expect(screen.getByText('已展示 15/15 位角色')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '加载更多伙伴' })).not.toBeInTheDocument()
    expect(screen.getAllByTestId(/^character-card-page-/).length).toBe(15)
  })

  it('⑥ 移出舞台:配角走 set-companion active:false,回候选区', async () => {
    const server = installCharactersServer({
      characters: [
        makeCharacter({ id: 'pangda', name: '胖哒', source: 'default' }),
        makeCharacter({ id: 'c-2', name: '闹闹' }),
      ],
      roster: makeRoster({
        activeProtagonistId: 'pangda',
        activeCompanionIds: ['c-2'],
        customCharacterIds: ['c-2'],
      }),
    })
    const user = userEvent.setup()
    render(<CharacterManagerPanel />)

    const card = await screen.findByTestId('character-card-c-2')
    await user.click(within(card).getByRole('button', { name: '编辑' }))
    await user.click(within(await screen.findByRole('dialog', { name: '编辑角色 闹闹' })).getByRole('button', { name: '移出舞台' }))

    await screen.findByText(/先回候选区休息/)
    const call = server.calls.find((recorded) => recorded.path === '/api/v1/characters/c-2/set-companion')
    expect(call?.body).toEqual({ active: false })
    await waitFor(() => expect(within(screen.getByTestId('character-card-c-2')).getByText('候选')).toBeInTheDocument())
  })

  it('⑦ 素材审批:生成完成先「待确认」;确认后就绪,暂不使用保留原形象', async () => {
    const server = installCharactersServer({
      characters: [
        makeCharacter({
          id: 'c-p',
          name: '糖糖',
          status: 'generating',
          generation: { status: 'succeeded', assetPath: 'u-test/world/character-base-c-p.svg' },
          pendingAssetId: 'task-c-p',
          pendingVersion: 'v2',
          pendingAsset: { status: 'succeeded', assetPath: 'u-test/world/character-base-c-p.svg' },
        }),
        makeCharacter({
          id: 'c-q',
          name: '闹闹',
          status: 'generating',
          generation: { status: 'succeeded', assetPath: 'u-test/world/character-base-c-q.svg' },
          pendingAssetId: 'task-c-q',
          pendingVersion: 'v1',
          pendingAsset: { status: 'succeeded', assetPath: 'u-test/world/character-base-c-q.svg' },
        }),
      ],
      roster: makeRoster({
        candidateCharacterIds: ['c-p', 'c-q'],
        customCharacterIds: ['c-p', 'c-q'],
      }),
    })
    const user = userEvent.setup()
    render(<CharacterManagerPanel />)

    // 生成成功的新图先「待确认」:卡片展示 pending 图与审批操作,不算「素材就绪」
    const pendingCard = await screen.findByTestId('character-card-c-p')
    expect(within(pendingCard).getByText('新形象待确认')).toBeInTheDocument()
    expect(within(pendingCard).queryByText('素材就绪')).not.toBeInTheDocument()
    expect(within(pendingCard).getByAltText('糖糖的新形象(待确认)'))
      .toHaveAttribute('src', '/media/u-test/world/character-base-c-p.svg')

    // 「使用这个形象」→ approve:pending 升格 approved,卡片转为素材就绪
    await user.click(within(pendingCard).getByRole('button', { name: '编辑' }))
    await user.click(within(await screen.findByRole('dialog', { name: '编辑角色 糖糖' })).getByRole('button', { name: '使用这个形象' }))
    await screen.findByText(/已启用 糖糖 的新形象/)
    expect(server.calls.some((call) => call.method === 'POST' && call.path === '/api/v1/characters/c-p/approve-asset')).toBe(true)
    await waitFor(() => expect(within(screen.getByTestId('character-card-c-p')).getByText('素材就绪')).toBeInTheDocument())
    expect(within(screen.getByTestId('character-card-c-p')).getByAltText('糖糖的角色图'))
      .toHaveAttribute('src', '/media/u-test/world/character-base-c-p.svg')

    // 「暂不使用」→ reject:清 pending,无 approved 的角色回「素材准备中」占位
    const rejectCard = screen.getByTestId('character-card-c-q')
    await user.click(within(rejectCard).getByRole('button', { name: '编辑' }))
    await user.click(within(await screen.findByRole('dialog', { name: '编辑角色 闹闹' })).getByRole('button', { name: '暂不使用' }))
    await screen.findByText(/先不使用这张新形象/)
    expect(server.calls.some((call) => call.method === 'POST' && call.path === '/api/v1/characters/c-q/reject-asset')).toBe(true)
    await waitFor(() => expect(within(screen.getByTestId('character-card-c-q')).getByText('素材准备中')).toBeInTheDocument())
    expect(within(screen.getByTestId('character-card-c-q')).getByLabelText('闹闹的形象还在准备中')).toBeInTheDocument()
  })
})
