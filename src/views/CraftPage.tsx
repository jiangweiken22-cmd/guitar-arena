import { Fragment, useEffect, useState } from 'react'
import { ArrowLeft, ChevronRight, WandSparkles } from 'lucide-react'
import { SHOP_ITEMS, normalizeCatalogItemId, type Progress } from '../domain/progress'
import { appearanceOf, migrateLegacyAppearance } from '../domain/appearance'
import { craftItem, ITEM_RECIPES, recipeOutputInventoryId, type ItemRecipe } from '../domain/itemCraft'
import { type StageReaction, type StageReactionTrigger } from '../domain/stageReaction'
import { getSessionUser } from '../lib/api/auth'
import { listOutboxEntries, syncOrEnqueue } from '../lib/api/outbox'
import { markProgressPendingLocal, onProgressResync, requestProgressResync } from '../lib/api/progressSync'
import { equipItemOnServer, fetchInventoryItemIds, unequipItemOnServer } from '../lib/api/stageSync'
import { randomId } from '../lib/randomId'
import { SHOP_ASSETS, recordPoints, GuideLine, StageScene } from './shared'
import BitmapImage from '../components/BitmapImage'
import './growth.css'

/* 页头与吉祥物素材:20261019 水彩绘本批次(透明底),webp 主链 + PNG 兜底。
   城堡=页头右上装饰(双端);小云云=标题下提示气泡(双端);熊猫=页尾吉祥物(仅桌面,原型桌面左下)。 */
const CRAFT_HEADER_ART = ['./assets/generated/craft-header-castle-20261019-768.webp', './assets/generated/craft-header-castle-20261019-transparent.png'] as const
const CRAFT_CLOUD_ART = ['./assets/generated/craft-mascot-cloud-20261019-448.webp', './assets/generated/craft-mascot-cloud-20261019-transparent.png'] as const
const CRAFT_PANDA_ART = ['./assets/generated/craft-mascot-panda-20261019-448.webp', './assets/generated/craft-mascot-panda-20261019-transparent.png'] as const

/* 熊猫吉祥物仅桌面渲染:CSS 隐藏的 <img> 仍会抢请求(与 useSkillArtworkLayout 同一考量) */
function useCraftDesktopArt() {
  const read = () => window.matchMedia?.('(min-width: 1024px)').matches ?? false
  const [desktop, setDesktop] = useState(read)
  useEffect(() => {
    if (!window.matchMedia) return
    const query = window.matchMedia('(min-width: 1024px)')
    const update = () => setDesktop(read())
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return desktop
}

/* 配方类型选项卡(参考 25 道具合成 / 练吉他-道具合成-桌面):按产物类型分组——
   道具(展示边框/彩蛋等 item 产物)与伙伴(avatar 产物),纯展示分组,配方数据与合成逻辑不变 */
const CRAFT_TABS = [
  { kind: 'item', label: '道具配方' },
  { kind: 'avatar', label: '伙伴配方' },
] as const
type CraftTabKind = (typeof CRAFT_TABS)[number]['kind']

export function CraftPage({ progress, update, onBack, stageReaction, fireStageReaction }: { progress: Progress; update: (next: Progress) => void; onBack: () => void; stageReaction: StageReaction | null; fireStageReaction: (trigger: StageReactionTrigger, extra?: { itemName?: string; relatedItemId?: string }) => void }) {
  const [notice, setNotice] = useState('')
  const craftDesktop = useCraftDesktopArt()
  const [tab, setTab] = useState<CraftTabKind>('item')
  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [cloudDawn, setCloudDawn] = useState<boolean | null>(null)
  const [dawnPending, setDawnPending] = useState(false)
  const [dawnBusy, setDawnBusy] = useState(false)
  const [dawnEquipPending, setDawnEquipPending] = useState(false)
  const tabRecipes = ITEM_RECIPES.filter((recipe) => recipe.output.kind === tab)
  const selected = tabRecipes.find((recipe) => recipe.id === selectedId) ?? tabRecipes[0]
  useEffect(() => {
    const username = getSessionUser()?.username
    let alive = true
    const refresh = async () => {
      const [inventory, entries] = await Promise.all([
        fetchInventoryItemIds().catch(() => null),
        listOutboxEntries().catch(() => []),
      ])
      if (!alive || getSessionUser()?.username !== username) return
      if (inventory) setCloudDawn(inventory.includes('frame-dawn'))
      setDawnPending(entries.some((entry) => entry.path === '/items/frame-dawn/craft'))
      setDawnEquipPending(entries.some((entry) => entry.path === '/items/frame-dawn/equip' || entry.path === '/items/frame-dawn/unequip'))
    }
    void refresh()
    const unsubscribe = onProgressResync(() => { void refresh() })
    return () => { alive = false; unsubscribe() }
  }, [])
  /* 合成成功触发一次动作彩蛋(规格 7.2),展示台随反应短暂出现,结束自动收起 */
  const craft = (recipeId: string, resultName: string) => {
    try {
      if (recipeId !== 'recipe-frame-dawn') {
        const next = craftItem(progress, recipeId)
        recordPoints([{ type: 'purchase', amount: next.points - progress.points, referenceId: `craft:${recipeId}` }])
        update(next)
      } else {
        // ponytail: 云端事务扣材料和积分；本机只校验，不在失败时写入假拥有。
        if (progress.points < 40) throw new Error('积分不足，先去练琴打卡攒积分吧')
        if (!['border-pine', 'border-firefly'].every((id) => progress.inventory.map(normalizeCatalogItemId).includes(id))) throw new Error('材料不足，请先收集两款边框')
      }
      setNotice(recipeId === 'recipe-frame-dawn' ? '晨曦边框正在云端合成，确认后可装备。' : `已合成「${resultName}」`)
      fireStageReaction('craft', { itemName: resultName })
      if (recipeId === 'recipe-frame-dawn') {
        setDawnPending(true)
        void syncDawnCraft()
      }
    } catch (error) { setNotice(error instanceof Error ? error.message : '暂时无法合成') }
  }
  const syncDawnCraft = async () => {
    if (dawnBusy) return
    const queued = (await listOutboxEntries().catch(() => [])).some((entry) => entry.path === '/items/frame-dawn/craft')
    if (queued) {
      setDawnPending(true)
      setNotice('合成请求仍在同步队列中，请先处理这条记录。')
      return
    }
    setDawnBusy(true)
    const username = getSessionUser()?.username
    const result = await syncOrEnqueue({
      path: '/items/frame-dawn/craft', body: {}, idempotencyKey: `craft:frame-dawn:${randomId()}`,
    }, { onSynced: () => requestProgressResync() }).catch(() => 'queued' as const)
    if (getSessionUser()?.username !== username) return
    if (result === 'queued') {
      setDawnPending(true)
      markProgressPendingLocal()
      const entries = await listOutboxEntries().catch(() => [])
      const failed = entries.find((entry) => entry.path === '/items/frame-dawn/craft' && entry.status !== 'pending')
      setNotice(failed ? '云端尚未确认合成，请检查材料、积分和同步冲突。' : '晨曦边框合成请求已保留；云端确认前暂不能装备。')
    } else {
      const inventory = await fetchInventoryItemIds().catch(() => null)
      if (getSessionUser()?.username !== username) return
      if (inventory) setCloudDawn(inventory.includes('frame-dawn'))
      setDawnPending(false)
      setNotice(inventory?.includes('frame-dawn') ? '晨曦边框已同步云端，现在可以装备。' : '合成已提交，正在核对云端库存。')
    }
    setDawnBusy(false)
  }
  const toggleDawn = async () => {
    if (cloudDawn !== true || dawnBusy) return
    setDawnBusy(true)
    const username = getSessionUser()?.username
    const equipped = appearanceOf(migrateLegacyAppearance(progress)).borderId === 'frame-dawn'
    const result = await (equipped ? unequipItemOnServer('frame-dawn') : equipItemOnServer('frame-dawn', ''))
      .catch(() => 'queued' as const)
    if (getSessionUser()?.username !== username) return
    if (result === 'sent') {
      setDawnEquipPending(false)
      setNotice(equipped ? '已取下晨曦边框。' : '晨曦相框已装到整个展示台。')
    } else {
      setDawnEquipPending(true)
      markProgressPendingLocal()
      setNotice('装备请求已保留，云端确认后展示台会更新。')
    }
    setDawnBusy(false)
  }
  /* 材料背包清单:全部配方输入去重(纯展示,不参与合成逻辑) */
  const craftMaterials = Array.from(new Set(ITEM_RECIPES.flatMap((recipe) => recipe.inputs)))
  const materialName = (itemId: string) => SHOP_ITEMS.find((item) => item.id === itemId)?.name ?? itemId
  const materialAsset = (itemId: string) => (SHOP_ASSETS as Record<string, { src: string; alt: string }>)[itemId]
  const haveCount = (itemId: string) => progress.inventory.filter((id) => normalizeCatalogItemId(id) === itemId).length
  const isDone = (recipe: ItemRecipe) => progress.inventory.map(normalizeCatalogItemId).includes(recipeOutputInventoryId(recipe))
  const canCraft = (recipe: ItemRecipe) => !isDone(recipe) && recipe.inputs.every((inputId) => progress.inventory.map(normalizeCatalogItemId).includes(inputId))
  /* 合成记录清单:全部配方里已收入背包的产物(与「已合成」徽标同一口径) */
  const craftedRecipes = ITEM_RECIPES.filter((recipe) => isDone(recipe))
  return <main className="view-craft page sub-page">
    <button className="back" onClick={onBack}><ArrowLeft size={18} />返回奖励</button>
    <section className="page-title gw-craft-title">
      <BitmapImage className="gw-craft-title-art" srcs={CRAFT_HEADER_ART} width={768} height={512} decoding="async" loading="lazy" alt="" aria-hidden="true" />
      <p>奖励 · 道具合成</p><h1>道具合成工坊</h1><span>收集音乐魔法材料，合成专属于你的奇妙道具。</span>
      <span className="gw-craft-tip"><BitmapImage className="gw-craft-tip-cloud" srcs={CRAFT_CLOUD_ART} width={448} height={448} decoding="async" loading="lazy" alt="" aria-hidden="true" /><i>小云云小提示：不同的材料可以合成不同的奇妙道具哦！</i></span>
    </section>
    {notice && <p className="notice" role="status">{notice}</p>}
    <GuideLine role="funny">材料齐了就能合成！缺什么，去积分商城逛逛。</GuideLine>
    {stageReaction && <div className="sd-panel craft-reaction-panel"><StageScene progress={progress} withDecorations reaction={stageReaction} /></div>}

    {/* 配方类型(参考原型「选择配方类型」):切换后选中该组第一个配方 */}
    <div className="gw-craft-tabs" role="tablist" aria-label="选择配方类型">
      {CRAFT_TABS.map((craftTab) => <button key={craftTab.kind} type="button" role="tab" aria-selected={tab === craftTab.kind} className={`gw-craft-tab ${tab === craftTab.kind ? 'is-active' : ''}`} onClick={() => { setTab(craftTab.kind); setSelectedId(null) }}>{craftTab.label}</button>)}
    </div>

    {/* 合成预览(参考原型「示例配方 / 合成预览」):材料→产物、可合成高亮、缺料灰显 */}
    {selected && (() => {
      const done = selected.id === 'recipe-frame-dawn' ? cloudDawn === true : isDone(selected)
      const ready = canCraft(selected)
      const dawn = selected.id === 'recipe-frame-dawn'
      const legacyDawn = dawn && isDone(selected) && cloudDawn === false && !dawnPending
      const dawnMaterialsReady = selected.inputs.every((itemId) => progress.inventory.map(normalizeCatalogItemId).includes(itemId))
      const dawnEquipped = appearanceOf(migrateLegacyAppearance(progress)).borderId === 'frame-dawn'
      const missing = selected.inputs.filter((inputId) => !progress.inventory.map(normalizeCatalogItemId).includes(inputId))
      return <section className="sd-panel gw-craft-feature" aria-labelledby="gw-craft-feature-title">
        <div className="gw-craft-feature-head">
          <h2 className="sd-section-title" id="gw-craft-feature-title">合成预览</h2>
          <span className={`gw-craft-feature-hint ${ready ? 'is-ready' : ''}`}>{done ? '已经合成过啦' : ready ? '可以合成的配方哦～' : '材料收集中，快凑齐吧'}</span>
        </div>
        <div className="gw-craft-formula">
          {selected.inputs.map((inputId, index) => {
            const have = haveCount(inputId)
            const asset = materialAsset(inputId)
            return <Fragment key={inputId}>
              {index > 0 && <span className="gw-craft-op" aria-hidden="true">＋</span>}
              <span className={`gw-craft-slot ${have > 0 ? '' : 'is-missing'}`}>
                {asset && <img src={asset.src} alt={materialName(inputId)} />}
                <span className="gw-craft-slot-name">{materialName(inputId)}</span>
                <span className={`gw-craft-slot-count ${have > 0 ? 'is-enough' : 'is-lack'}`}>{Math.min(have, 1)}/1</span>
              </span>
            </Fragment>
          })}
          <span className="gw-craft-op" aria-hidden="true">→</span>
          <span className="gw-craft-slot is-output">
            <img src={selected.resultAsset} alt={selected.resultName} />
            <span className="gw-craft-slot-name">{selected.resultName}</span>
            <span className="gw-craft-slot-badge">{selected.output.kind === 'avatar' ? '伙伴' : '道具'}</span>
          </span>
        </div>
        <p className="gw-craft-feature-desc">{selected.name}{selected.pointsCost > 0 ? ` · 另需 ${selected.pointsCost} 积分` : ''}</p>
        <div className={`gw-craft-ready ${done ? 'is-done' : ready ? 'is-ready' : ''}`}>
          {legacyDawn ? '这件旧合成记录只存在本机；云端需重新核验材料并合成，才能跨设备装备。' : dawn && (dawnPending || dawnBusy) ? '正在等待云端确认合成，确认后可装备整台相框。' : done ? '已经收入囊中啦，去展示台看看吧。' : ready ? '材料已齐全，可以合成啦！快把它收入囊中吧！' : `还缺少：${missing.map(materialName).join('、')}`}
        </div>
        <button type="button" className="sd-btn sd-btn-primary gw-craft-go" disabled={done || (dawn && (dawnPending || dawnBusy || cloudDawn !== false || !dawnMaterialsReady))} aria-label={`合成${selected.name}`} onClick={() => craft(selected.id, selected.resultName)}>
          <WandSparkles size={18} aria-hidden="true" />{done ? '已合成' : legacyDawn ? '云端重新合成' : '合成'}
        </button>
        {dawn && (done || legacyDawn) && <button type="button" className="sd-btn sd-btn-quiet gw-craft-go" disabled={dawnBusy || dawnPending || dawnEquipPending || cloudDawn !== true} onClick={() => { void toggleDawn() }}>
          {dawnEquipped ? '取下晨曦相框' : cloudDawn === true ? '装备到展示台' : '等待云端确认'}
        </button>}
      </section>
    })()}

    {/* 全部配方列表(参考原型「可合成的展示边框」):选中进预览,可合成高亮、已合成置灰 */}
    <section className="gw-recipe-list" aria-label="全部配方">
      {tabRecipes.map((recipe) => {
        const done = isDone(recipe)
        const ready = canCraft(recipe)
        return <button key={recipe.id} type="button" className={`gw-recipe-card ${selected?.id === recipe.id ? 'is-selected' : ''}${ready ? ' is-ready' : ''}${done ? ' is-done' : ''}`} aria-pressed={selected?.id === recipe.id} onClick={() => setSelectedId(recipe.id)}>
          <img className="gw-recipe-thumb" src={recipe.resultAsset} alt="" aria-hidden="true" />
          <span className="gw-recipe-meta">
            <b>{recipe.resultName}</b>
            <small>{recipe.name}{recipe.pointsCost > 0 ? ` · ${recipe.pointsCost} 积分` : ''}</small>
          </span>
          {done ? <span className="gw-recipe-badge is-done">已合成</span> : ready ? <span className="gw-recipe-badge">可合成</span> : null}
          <ChevronRight size={16} aria-hidden="true" className="gw-recipe-chevron" />
        </button>
      })}
    </section>

    {/* 材料背包(参考 25 道具合成):纯展示——数量来自背包清单,不含任何合成逻辑;0 件红色提示 */}
    <section className="gw-backpack" aria-label="我的材料背包">
      <h2 className="gw-backpack-title">我的材料背包 <small>共 {craftMaterials.length} 种材料</small></h2>
      <div className="gw-backpack-grid">
        {craftMaterials.map((materialId) => {
          const count = haveCount(materialId)
          const asset = materialAsset(materialId)
          return <div key={materialId} className={`gw-material ${count > 0 ? '' : 'is-empty'}`}>
            {asset && <img src={asset.src} alt={materialName(materialId)} />}
            <span className="gw-material-name">{materialName(materialId)}</span>
            <span className="gw-material-count">{count}</span>
          </div>
        })}
      </div>
    </section>

    {/* 合成记录(审查 P2):如实列出背包里还在的合成产物(与「已合成」徽标同一口径,
        存档没有记录合成时间,这里不编造);一件都没有时空态说明 */}
    <section className="gw-craft-history" aria-label="合成记录">
      <h2 className="gw-craft-history-title">合成记录</h2>
      {craftedRecipes.length === 0
        ? <p className="gw-craft-history-empty">还没有合成记录。材料凑齐后，点上面的「合成」做出第一件作品吧。</p>
        : <ul className="gw-craft-history-list">
            {craftedRecipes.map((recipe) => <li key={recipe.id} className="gw-craft-history-item">
              <img src={recipe.resultAsset} alt="" aria-hidden="true" />
              <span className="gw-craft-history-meta"><b>{recipe.resultName}</b><small>{recipe.output.kind === 'avatar' ? '伙伴' : '道具'} · 已收入背包</small></span>
            </li>)}
          </ul>}
      <p className="gw-craft-history-note">记录口径：只列出背包里还在的合成产物，没有保存合成时间。</p>
    </section>

    {/* 页尾吉祥物(原型桌面左下熊猫 + 「合成喜欢的小惊喜吧!」):仅桌面挂载,纯装饰 */}
    {craftDesktop && <div className="gw-craft-mascot" aria-hidden="true">
      <BitmapImage className="gw-craft-mascot-img" srcs={CRAFT_PANDA_ART} width={448} height={448} decoding="async" loading="lazy" alt="" />
      <span className="gw-craft-mascot-note">合成喜欢的小惊喜吧！</span>
    </div>}
  </main>
}
