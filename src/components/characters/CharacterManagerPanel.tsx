/**
 * 我的角色管理面板(计划 §2/§4;特性开关 character-roster-v2,素材统一走 MiniMax image-01-live)。
 * 自包含可挂载:负责加载 GET /characters、执行花名册/草稿/生成 mutation、
 * 生成期间轮询刷新(素材生成中不阻塞练琴,回到本页即可看到进度)。
 *
 * 建议挂载位置(由主会话统一接入 App.tsx):
 * - 主入口:设置 Tab 内「我的角色」子页(计划 §4 入口清单第一项);
 * - 复用入口:首页主角头像、奖励 → 主角展示台、引导完成页、海报页/漫画页
 *   「选择出场角色」——这些入口可直接渲染 <CharacterManagerPanel /> 或以
 *   dialog 形式挂载。
 */

import { ArrowLeft, Plus } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { FEATURE_FLAGS } from '../../config/feature-flags'
import { currentSessionUsername, findAccount } from '../../domain/accounts'
import { ApiError, isOfflineError } from '../../lib/api/client'
import {
  approveCharacterAsset,
  confirmCharacterGeneration,
  customCharacterLimitReached,
  deleteCharacter,
  fetchCharacters,
  regenerateCharacter,
  rejectCharacterAsset,
  setCharacterCompanion,
  setCharacterProtagonist,
  updateCharacter,
  type CharacterListResult,
  type CharacterUpdateInput,
  type CharacterView,
} from '../../lib/api/characters'
import { CharacterGrid } from './CharacterGrid'
import { CharacterWizard, type CharacterWizardOutcome } from './CharacterWizard'
import './characters.css'

const GENERATING_POLL_MS = 5000
/** 角色管理分页(角色库无限保存):每页角色数;刷新/mutation 后始终回到第一页。 */
const CHARACTER_PAGE_SIZE = 12

/*
 * Offline role fallback.  The API remains authoritative whenever it is
 * reachable; this is only the first-paint/retry state so a transient outage
 * never turns the role manager into a large blank panel.  Keep this data
 * deliberately small and deterministic (no new persistence layer).
 */
const DEFAULT_ROLE_FALLBACKS = [
  { templateId: 'pangda', name: '胖哒', personality: '暖心鼓励队长', speciesOrType: '胖熊猫', clothing: '黄色卫衣', colorPalette: ['#F3B73F'], favoriteElements: ['木吉他'] },
  { templateId: 'momo', name: '墨墨', personality: '傲娇摇滚主音', speciesOrType: '黑兔', clothing: '紫色冷酷装', colorPalette: ['#7C5CBF'], favoriteElements: ['电吉他'] },
  { templateId: 'lili', name: '栗栗', personality: '热血小教练', speciesOrType: '元气小熊', clothing: '绿色运动服', colorPalette: ['#30B879'], favoriteElements: ['节拍器'] },
  { templateId: 'aju', name: '阿橘', personality: '元气催练官', speciesOrType: '活力小狐狸', clothing: '蓝色运动服', colorPalette: ['#F08A3C'], favoriteElements: ['打卡日历'] },
  { templateId: 'ameng', name: '阿蒙', personality: '好奇同桌', speciesOrType: '戴帽小青蛙', clothing: '黄色外套', colorPalette: ['#9BD35B'], favoriteElements: ['音符'] },
  { templateId: 'qiqi', name: '奇奇', personality: '捣蛋彩蛋制造者', speciesOrType: '调皮小浣熊', clothing: '紫色背带裤', colorPalette: ['#9B7ED9'], favoriteElements: ['吉他拨片'] },
] as const

const KEN_LEGACY_FALLBACKS = [
  { templateId: 'yiyi-queen', name: '一一女王', personality: '勇敢温柔的魔法女王', speciesOrType: '女王', clothing: '蓝色星星长裙', colorPalette: ['#7FB8F0'], favoriteElements: ['木吉他'] },
  { templateId: 'rainbow-kitty', name: '彩虹小猫', personality: '热情鼓励担当', speciesOrType: '彩虹小猫', clothing: '彩虹花纹', colorPalette: ['#F5A3C7'], favoriteElements: ['彩虹桥'] },
  { templateId: 'phantom-kitty', name: '幻影小猫', personality: '傲娇智慧点评', speciesOrType: '幻影小猫', clothing: '深紫幻影披风', colorPalette: ['#7C5CBF'], favoriteElements: ['月光'] },
  { templateId: 'little-cloud', name: '小云云', personality: '温柔提醒小云', speciesOrType: '小云朵', clothing: '软绵白云裙', colorPalette: ['#A9D8F0'], favoriteElements: ['云朵'] },
  { templateId: 'messy-cloud', name: '乱糟糟', personality: '搞笑捣蛋担当', speciesOrType: '小雷云', clothing: '乱糟糟静电毛', colorPalette: ['#8E9BB5'], favoriteElements: ['闪电'] },
] as const

function offlineCharacterView(input: {
  id: string
  source: CharacterView['source']
  templateId?: string
  name: string
  personality: string
  speciesOrType: string
  clothing: string
  colorPalette: string[]
  favoriteElements: string[]
  stageStatus: CharacterView['stageStatus']
}): CharacterView {
  const now = 'offline'
  return {
    id: input.id,
    userId: currentSessionUsername() ?? 'offline',
    source: input.source,
    templateId: input.templateId,
    name: input.name,
    role: input.stageStatus === 'protagonist' ? 'protagonist' : 'companion',
    personality: input.personality,
    speciesOrType: input.speciesOrType,
    clothing: input.clothing,
    colorPalette: input.colorPalette,
    favoriteElements: input.favoriteElements,
    promptStatus: 'confirmed',
    assetVersion: 'offline',
    status: 'fallback',
    reactionAssetIds: [],
    stageStatus: input.stageStatus,
    createdAt: now,
    updatedAt: now,
  }
}

/** Build a truthful, read-only local snapshot for an unavailable role API. */
function buildOfflineFallback(): CharacterListResult {
  const username = currentSessionUsername() ?? 'offline'
  const account = findAccount(username)
  /* Ken's legacy world is private. A stale magic-queen marker on another
     account must not leak that cast when the server fallback is active. */
  const world = username !== 'ken' && account?.profile?.storyPackId === 'magic-queen'
    ? undefined
    : account?.profile?.world
  const characters: CharacterView[] = []
  const activeCompanionIds: string[] = []
  const candidateCharacterIds: string[] = []
  const customCharacterIds: string[] = []

  /* Ken's local seed predates the server roster and may not have a world
     profile at all. Preserve the known private cast during an outage, then
     append the default six as candidates below. */
  if (username === 'ken' && !world) {
    for (const [index, template] of KEN_LEGACY_FALLBACKS.entries()) {
      const id = `offline:${username}:legacy:${template.templateId}`
      characters.push(offlineCharacterView({
        ...template,
        id,
        colorPalette: [...template.colorPalette],
        favoriteElements: [...template.favoriteElements],
        source: 'legacy',
        stageStatus: index === 0 ? 'protagonist' : 'companion',
      }))
      if (index > 0) activeCompanionIds.push(id)
    }
  }

  /* A locally confirmed world is preferred when one exists (Ken's legacy
     world included); otherwise use the stable default six template images. */
  if (world?.protagonist?.name) {
    const protagonistId = `offline:${username}:world:${world.protagonist.id}`
    characters.push(offlineCharacterView({
      id: protagonistId,
      source: username === 'ken' ? 'legacy' : 'custom',
      name: world.protagonist.name,
      personality: world.protagonist.personality,
      speciesOrType: world.protagonist.appearance,
      clothing: world.protagonist.colorPreference,
      colorPalette: [world.world.primaryColor],
      favoriteElements: world.protagonist.favoriteElements,
      stageStatus: 'protagonist',
    }))
    if (username !== 'ken') customCharacterIds.push(protagonistId)
    for (const companion of world.companions.slice(0, 5)) {
      const id = `offline:${username}:world:${companion.id}`
      characters.push(offlineCharacterView({
        id,
        source: username === 'ken' ? 'legacy' : 'custom',
        name: companion.name,
        personality: companion.personality,
        speciesOrType: companion.appearance,
        clothing: companion.colorPreference,
        colorPalette: [world.world.secondaryColor],
        favoriteElements: companion.favoriteElements,
        stageStatus: 'companion',
      }))
      activeCompanionIds.push(id)
      if (username !== 'ken') customCharacterIds.push(id)
    }
  }

  const protagonistId = characters[0]?.id ?? `offline:${username}:default:pangda`
  for (const template of DEFAULT_ROLE_FALLBACKS) {
    const id = `offline:${username}:default:${template.templateId}`
    if (!characters.some((character) => character.id === id)) {
      characters.push(offlineCharacterView({
        ...template,
        id,
        colorPalette: [...template.colorPalette],
        favoriteElements: [...template.favoriteElements],
        source: 'default',
        stageStatus: id === protagonistId ? 'protagonist' : 'candidate',
      }))
    }
    if (id !== protagonistId && !activeCompanionIds.includes(id)) candidateCharacterIds.push(id)
  }
  /* No local world: default Fat Panda is the same first-paint protagonist as
     the server seed.  A world protagonist keeps its slot and defaults remain
     available candidates (including for Ken). */
  if (!characters.some((character) => character.id === protagonistId)) {
    const pangda = characters.find((character) => character.templateId === 'pangda')
    if (pangda) {
      pangda.stageStatus = 'protagonist'
      pangda.role = 'protagonist'
    }
  }
  return {
    characters,
    roster: {
      userId: username,
      activeProtagonistId: protagonistId,
      activeCompanionIds,
      candidateCharacterIds,
      customCharacterIds,
      maxCustomCharacters: null,
      maxActiveCharacters: 6,
      updatedAt: 'offline',
    },
  }
}

function loadErrorMessage(error: unknown): string {
  if (error instanceof ApiError && error.status === 401) return '登录后才能看到角色哦,先去登录吧。'
  if (isOfflineError(error)) return '现在连不上服务器,角色列表稍后再来拿。'
  return error instanceof ApiError ? error.message : '角色列表没拿成功,稍后再试一次吧。'
}

export function CharacterManagerPanel({ onBack }: { onBack?: () => void } = {}) {
  const enabled = FEATURE_FLAGS['character-roster-v2']
  const [data, setData] = useState<CharacterListResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [wizardOpen, setWizardOpen] = useState(false)
  const pollTimer = useRef<ReturnType<typeof setInterval> | null>(null)

  const refresh = useCallback(async () => {
    const result = await fetchCharacters({ limit: CHARACTER_PAGE_SIZE })
    setData(result)
    return result
  }, [])

  /** 「加载更多伙伴」:按服务端游标翻页,追加不重复;失败只提示,不清空已加载内容。 */
  const [loadingMore, setLoadingMore] = useState(false)
  const loadMore = useCallback(async () => {
    const cursor = data?.nextCursor
    if (!cursor || loadingMore) return
    setLoadingMore(true)
    try {
      const result = await fetchCharacters({ limit: CHARACTER_PAGE_SIZE, cursor })
      setData((current) => {
        if (!current) return result
        const seen = new Set(current.characters.map((character) => character.id))
        return {
          characters: [...current.characters, ...result.characters.filter((character) => !seen.has(character.id))],
          roster: result.roster ?? current.roster,
          nextCursor: result.nextCursor ?? null,
          total: result.total ?? current.total,
        }
      })
    } catch {
      setNotice('更多伙伴暂时没有请到，稍后再试一次吧。')
    } finally {
      setLoadingMore(false)
    }
  }, [data?.nextCursor, loadingMore])

  useEffect(() => {
    if (!enabled) return
    let cancelled = false
    setLoading(true)
    fetchCharacters({ limit: CHARACTER_PAGE_SIZE })
      .then((result) => {
        if (cancelled) return
        setData(result)
        setError(null)
      })
      .catch((loadError) => {
        if (cancelled) return
        /* Keep the manager useful during a short API outage.  The local
           snapshot is explicitly marked offline below; it is never written
           back and the retry button remains available. */
        setData(buildOfflineFallback())
        setError(loadErrorMessage(loadError))
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [enabled])

  /* 有角色素材在生成中时,每 5s 拉一次(页面级轻轮询);没有即停。 */
  useEffect(() => {
    if (!enabled || !data) return
    const generating = data.characters.some(
      (character) => character.status === 'generating'
        || character.generation?.status === 'queued'
        || character.generation?.status === 'pending'
        || character.generation?.status === 'running',
    )
    if (!generating) return
    pollTimer.current = setInterval(() => {
      /* 生成期间轮询用全量读取:不把用户已翻开的分页重置回第一页 */
      fetchCharacters()
        .then((result) => setData(result))
        .catch(() => {
          /* 轮询失败静默,下一次再试;用户操作路径有自己的错误提示 */
        })
    }, GENERATING_POLL_MS)
    return () => {
      if (pollTimer.current) clearInterval(pollTimer.current)
      pollTimer.current = null
    }
  }, [enabled, data, refresh])

  /** mutation 后合并服务端权威返回值;roster 存在时一并更新。 */
  const applyMutation = useCallback((character: CharacterView, roster?: CharacterListResult['roster']) => {
    setData((current) => {
      if (!current) return current
      const nextRoster = roster ?? current.roster
      /* The mutation response contains the changed row plus the authoritative
         roster, but not the previous protagonist. Recompute every card's
         stage badge from that roster so switching protagonists is immediately
         visible and cannot leave the old hero looking active. */
      const stageOf = (id: string): CharacterView['stageStatus'] => {
        if (nextRoster?.activeProtagonistId === id) return 'protagonist'
        if (nextRoster?.activeCompanionIds.includes(id)) return 'companion'
        return 'candidate'
      }
      return {
        characters: current.characters.map((item) => {
          const updated = item.id === character.id ? character : item
          const stageStatus = stageOf(updated.id)
          return {
            ...updated,
            stageStatus,
            role: stageStatus === 'protagonist' ? 'protagonist' : 'companion',
          }
        }),
        roster: nextRoster,
      }
    })
  }, [])

  const handlers = useMemo(() => ({
    onSetProtagonist: async (character: CharacterView) => {
      const result = await setCharacterProtagonist(character.id)
      applyMutation(result.character, result.roster)
      setNotice(`${character.name} 已设为当前主角，接下来的内容会优先使用这个角色。`)
    },
    onSetCompanion: async (character: CharacterView, active: boolean) => {
      const result = await setCharacterCompanion(character.id, { active })
      applyMutation(result.character, result.roster)
      setNotice(active ? `${character.name} 上台当配角啦!` : `${character.name} 先回候选区休息,随时可以再上台。`)
    },
    onRegenerate: async (character: CharacterView) => {
      const result = await regenerateCharacter(character.id)
      applyMutation(result.character)
      setNotice(`已经开始为 ${character.name} 画新形象,生成期间先显示占位形象。`)
    },
    onDelete: async (character: CharacterView) => {
      await deleteCharacter(character.id)
      setNotice(`${character.name} 已经删除。以前做好的内容会保留它当时的样子。`)
      await refresh()
    },
    onConfirmDraft: async (character: CharacterView, prompt: string) => {
      const result = await confirmCharacterGeneration(character.id, { prompt })
      applyMutation(result.character)
      setNotice(`已经开始为 ${character.name} 生成形象,先显示占位形象,好了会自动换上。`)
    },
    /* 资料编辑(原型 30):仅自定义角色;固定角色在编辑弹层里显示诚实禁用态,不会走到这里 */
    onUpdate: async (character: CharacterView, input: CharacterUpdateInput) => {
      const result = await updateCharacter(character.id, input)
      applyMutation(result.character)
      setNotice(`${result.character.name} 的资料已保存;形象不会变,想换形象可以用「重新生成」。`)
    },
    onApprove: async (character: CharacterView) => {
      const result = await approveCharacterAsset(character.id)
      applyMutation(result.character)
      setNotice(`已启用 ${character.name} 的新形象!首页、海报、知识卡和展示台都会换上它。`)
    },
    onReject: async (character: CharacterView) => {
      const result = await rejectCharacterAsset(character.id)
      applyMutation(result.character)
      setNotice(`先不使用这张新形象,${character.name} 会继续显示原来的样子。`)
    },
  }), [applyMutation, refresh])

  const closeWizard = useCallback((outcome: CharacterWizardOutcome) => {
    setWizardOpen(false)
    if (outcome.type === 'created') {
      setNotice(`已开始为 ${outcome.character.name} 生成形象,先显示占位形象,生成期间可以继续练琴。`)
    } else if (outcome.type === 'draft-saved') {
      setNotice(`草稿「${outcome.character.name}」已保存,确认提示词后才会开始生成。`)
    }
    if (outcome.type !== 'cancelled') {
      /* 新角色按创建时间排在最后一页;刷新回第一页后若看不到它,就把服务端返回的
         角色行追加到当前视图(诚实展示真实数据),下次自然刷新恢复分页口径。 */
      const created = outcome.character
      refresh()
        .then((result) => {
          if (!result.characters.some((character) => character.id === created.id)) {
            setData((current) => current
              ? { ...current, characters: [...current.characters, created] }
              : current)
          }
        })
        .catch(() => undefined)
    }
  }, [refresh])

  if (!enabled) return null

  const limitReached = data ? customCharacterLimitReached(data) : false
  const maxCustom = data?.roster?.maxCustomCharacters ?? null

  return (
    <section className="txchars-root" aria-label="我的探险伙伴">
      <div className="txchars-sticky-actions" role="region" aria-label="角色管理快捷操作">
        {onBack && (
          <button type="button" className="sd-btn sd-btn-quiet character-back-button" onClick={onBack}>
            <ArrowLeft size={15} aria-hidden="true" />返回设置
          </button>
        )}
        <button
          type="button"
          className="txchars-btn txchars-btn-primary txchars-sticky-create"
          disabled={loading || !data || Boolean(error) || limitReached}
          aria-label={error ? '角色服务恢复后才能创建新角色' : limitReached && maxCustom !== null ? `添加伙伴（自定义角色已达 ${maxCustom} 个上限）` : '添加伙伴'}
          onClick={() => {
            setNotice(null)
            setWizardOpen(true)
          }}
        >
          <Plus size={16} aria-hidden="true" />添加伙伴
        </button>
      </div>
      <header className="txchars-head">
        <h2 className="txchars-title">我的探险伙伴</h2>
        <p className="txchars-muted">和伙伴们一起,让音乐更有魔法!</p>
      </header>

      {notice && (
        <p className="txchars-notice" role="status" onAnimationEnd={() => undefined}>
          {notice}
          <button type="button" className="txchars-link" onClick={() => setNotice(null)}>知道了</button>
        </p>
      )}

      {loading && <p className="txchars-muted" role="status">正在请伙伴们出场…</p>}

      {!loading && error && (
        <div className="txchars-load-error">
          <p className="txchars-error" role="alert">{error}</p>
          {data && <p className="txchars-muted">当前显示的是本机已知角色快照（只读）；恢复网络后点击“再试一次”同步最新状态。</p>}
          <button
            type="button"
            className="txchars-btn"
            onClick={() => {
              setError(null)
              setLoading(true)
              fetchCharacters({ limit: CHARACTER_PAGE_SIZE })
                .then((result) => { setData(result); setError(null) })
                .catch((loadError) => setError(loadErrorMessage(loadError)))
                .finally(() => setLoading(false))
            }}
          >
            再试一次
          </button>
        </div>
      )}

      {!loading && data && (
        <CharacterGrid
          characters={data.characters}
          roster={data.roster}
          limitReached={limitReached}
          maxCustom={maxCustom}
          readOnly={Boolean(error)}
          hasMore={Boolean(data.nextCursor) && !error}
          totalCount={typeof data.total === 'number' ? data.total : null}
          loadingMore={loadingMore}
          onLoadMore={() => void loadMore()}
          onCreate={() => {
            setNotice(null)
            setWizardOpen(true)
          }}
          {...handlers}
        />
      )}

      {wizardOpen && <CharacterWizard onClose={closeWizard} />}
    </section>
  )
}

export default CharacterManagerPanel
