/**
 * 角色网格卡(计划 §4 角色切换:每张卡显示角色图/名称/性格/主角·配角·候选状态/
 * Kimi 素材状态/出场统计入口/操作组)。
 *
 * 视觉对齐参考图(女王手机版-29角色管理 / 练吉他-陪练小队管理-桌面):
 * - 白卡圆角 20px + 柔和阴影;立绘区用角色主色的低透明水彩渐变打底;
 * - 主角徽章:粉珊瑚渐变胶囊 + 皇冠,置于卡的左上;
 * - 「编辑」为主操作(薰衣草软胶囊,参考图卡片唯一主按钮),其余操作
 *   (设为主角/配角/移出舞台/重新生成/确认生成/删除)收成次要幽灵按钮组;
 * - ≥1024px 桌面:左文右图的横向卡(参考桌面陪练小队)。
 *
 * 诚实边界:
 * - fallback 状态有内置/legacy 立绘时标注「内置形象」；无内置图时显示
 *   fallback 占位(emoji 底 + 首字)，badge 如实标注「素材准备中」；
 *   生成中与失败仍分别标注「素材生成中… / 生成失败 · 可重试」，绝不伪造生成成功;
 */

import { Crown, Pencil, RefreshCw, Sparkles, Trash2 } from 'lucide-react'

import {
  characterAssetDisplay,
  characterImageUrl,
  pendingImageUrl,
  type CharacterView,
} from '../../lib/api/characters'
import { builtinCharacterAsset } from '../../domain/encouragements'
import { currentSessionUsername } from '../../domain/accounts'
import { resolvePrivateAssetUrl } from '../../domain/privateAssets'

export type CharacterCardActions = {
  onSetProtagonist: (character: CharacterView) => void
  onSetCompanion: (character: CharacterView, active: boolean) => void
  onEdit: (character: CharacterView) => void
  onRegenerate: (character: CharacterView) => void
  onDelete: (character: CharacterView) => void
  onShowStats: (character: CharacterView) => void
  /** 素材审批(计划A §6):确认使用 / 暂不使用当前 pending 新形象。 */
  onApprove: (character: CharacterView) => void
  onReject: (character: CharacterView) => void
}

const STAGE_BADGE: Record<CharacterView['stageStatus'], { text: string; className: string }> = {
  protagonist: { text: '主角', className: 'txchars-badge-protagonist' },
  companion: { text: '配角', className: 'txchars-badge-companion' },
  candidate: { text: '候选', className: 'txchars-badge-candidate' },
}

const ASSET_BADGE: Record<ReturnType<typeof characterAssetDisplay>, { text: string; className: string }> = {
  ready: { text: '素材就绪', className: 'txchars-asset-ready' },
  generating: { text: '素材生成中…', className: 'txchars-asset-generating' },
  failed: { text: '生成失败 · 可重试', className: 'txchars-asset-failed' },
  fallback: { text: '素材准备中', className: 'txchars-asset-fallback' },
  'pending-approval': { text: '新形象待确认', className: 'txchars-asset-pending' },
}

/** 角色主色(仅取合法 6 位 hex,视觉派生不影响数据)。 */
function characterTint(character: CharacterView): string | undefined {
  return character.colorPalette.find((color) => /^#[0-9a-fA-F]{6}$/.test(color))
}

/** 角色主色 → 立绘区水彩打底。 */
export function characterMediaTintStyle(character: CharacterView): { background: string } | undefined {
  const tint = characterTint(character)
  if (!tint) return undefined
  return {
    background: `radial-gradient(circle at 32% 22%, rgba(255, 255, 255, 0.9) 0%, rgba(255, 255, 255, 0) 58%), linear-gradient(160deg, ${tint}2E 0%, ${tint}0F 100%)`,
  }
}

/** 角色主色 → 整卡淡彩(参考桌面陪练小队:每位伙伴一张自己的彩色卡;主角保持奶油金)。 */
function cardTintStyle(character: CharacterView, isProtagonist: boolean): { background: string } | undefined {
  if (isProtagonist) return undefined
  const tint = characterTint(character)
  if (!tint) return undefined
  return { background: `linear-gradient(168deg, ${tint}1A 0%, #FFFFFF 58%)` }
}

function CharacterImage({ character }: { character: CharacterView }) {
  const url = characterImageUrl(character)
  const display = characterAssetDisplay(character)
  if (url && display === 'ready') {
    return <img className="txchars-card-img" src={url} alt={`${character.name}的角色图`} loading="lazy" />
  }
  if (display === 'pending-approval') {
    /* 待确认的新形象:只在角色管理里展示,确认前不会出现在首页/海报/漫画/展示台 */
    const pendingUrl = pendingImageUrl(character)
    if (pendingUrl) {
      return <img className="txchars-card-img" src={pendingUrl} alt={`${character.name}的新形象(待确认)`} loading="lazy" />
    }
  }
  if (url && display === 'failed') {
    // 失败时服务端给的是中性占位图,如实展示并叠加失败徽标,不冒充生成成功
    return <img className="txchars-card-img" src={url} alt={`${character.name}的占位形象`} loading="lazy" />
  }
  /* 素材未确认前按稳定模板 ID 取默认/legacy 位图;自定义角色不按名称借用其他角色。 */
  const builtin = resolvePrivateAssetUrl(builtinCharacterAsset(character) ?? '', currentSessionUsername(), '')
  if (builtin) {
    return <img className="txchars-card-img" src={builtin} alt={`${character.name}的角色图`} loading="lazy" />
  }
  return (
    <div className="txchars-card-fallback" role="img" aria-label={`${character.name}的形象还在准备中`}>
      <span className="txchars-card-fallback-guitar" aria-hidden="true">🎸</span>
      <span className="txchars-card-fallback-initial" aria-hidden="true">{character.name.slice(0, 1)}</span>
    </div>
  )
}

export function CharacterCard({
  character,
  busy = false,
  actions,
}: {
  character: CharacterView
  busy?: boolean
  actions: CharacterCardActions
}) {
  const stage = STAGE_BADGE[character.stageStatus]
  const assetDisplay = characterAssetDisplay(character)
  const asset = ASSET_BADGE[assetDisplay]
  const hasBuiltinFallbackImage = assetDisplay === 'fallback' && Boolean(
    resolvePrivateAssetUrl(builtinCharacterAsset(character) ?? '', currentSessionUsername(), ''),
  )
  const isProtagonist = character.stageStatus === 'protagonist'
  const isCompanion = character.stageStatus === 'companion'
  const isDraft = character.promptStatus === 'draft'
  const isOfflineSnapshot = character.id.startsWith('offline:')

  return (
    <article
      className={`txchars-card${isProtagonist ? ' is-protagonist' : ''}`}
      style={cardTintStyle(character, isProtagonist)}
      data-testid={`character-card-${character.id}`}
    >
      <span className={`txchars-badge ${stage.className}`}>
        {isProtagonist && <Crown size={12} aria-hidden="true" />}
        {stage.text}
      </span>
      {character.source === 'custom' && <span className="txchars-badge txchars-badge-custom">自定义</span>}

      <div className="txchars-card-media" style={characterMediaTintStyle(character)}>
        <CharacterImage character={character} />
      </div>

      <div className="txchars-card-body">
        <h3 className="txchars-card-name">{character.name}</h3>
        <p className="txchars-card-trait">{character.personality}</p>

      <div className="txchars-card-meta">
        <span className={`txchars-asset ${asset.className}`}>{hasBuiltinFallbackImage ? '内置形象' : asset.text}</span>
        {isOfflineSnapshot && <span className="txchars-asset txchars-asset-fallback">仅离线查看</span>}
          <button
            type="button"
            className="txchars-link"
            onClick={() => actions.onShowStats(character)}
            aria-label={`${character.name}的出场统计`}
          >
            出场统计
          </button>
        </div>

        {!isOfflineSnapshot && <div className="txchars-card-actions">
          <button
            type="button"
            className="txchars-btn txchars-btn-edit"
            disabled={busy}
            onClick={() => actions.onEdit(character)}
          >
            <Pencil size={15} aria-hidden="true" /> {isDraft ? '继续编辑' : '编辑'}
          </button>
          {characterAssetDisplay(character) === 'pending-approval' && (
            <div className="txchars-card-actions-approve" role="group" aria-label={`${character.name}的新形象待确认`}>
              <button
                type="button"
                className="txchars-btn txchars-btn-small txchars-btn-accent"
                disabled={busy}
                onClick={() => actions.onApprove(character)}
              >
                <Sparkles size={14} aria-hidden="true" /> 使用这个形象
              </button>
              <button
                type="button"
                className="txchars-btn txchars-btn-small"
                disabled={busy}
                onClick={() => actions.onReject(character)}
              >
                暂不使用
              </button>
            </div>
          )}
          {/* 舞台动作是角色切换的主路径，直接放在卡片上让用户无需打开编辑弹层。
              仍保留编辑弹层里的完整管理操作，避免破坏旧流程。 */}
          {!isProtagonist && (
            <div className="txchars-card-stage-actions" role="group" aria-label={`${character.name}舞台操作`}>
              <button
                type="button"
                className="txchars-btn txchars-btn-small txchars-btn-stage-primary"
                disabled={busy}
                onClick={() => actions.onSetProtagonist(character)}
              >
                换成主角
              </button>
              {isCompanion ? (
                <button
                  type="button"
                  className="txchars-btn txchars-btn-small"
                  disabled={busy}
                  onClick={() => actions.onSetCompanion(character, false)}
                >
                  移出舞台
                </button>
              ) : (
                <button
                  type="button"
                  className="txchars-btn txchars-btn-small"
                  disabled={busy}
                  onClick={() => actions.onSetCompanion(character, true)}
                >
                  上台
                </button>
              )}
            </div>
          )}
          <div className="txchars-card-actions-secondary">
            {/* 「换成主角/上台/移出舞台」已由上方 txchars-card-stage-actions 承载,
                此处只保留生命周期操作(重新生成/删除),避免同一卡片按钮重复。 */}
            {isDraft ? (
              <button type="button" className="txchars-btn txchars-btn-small txchars-btn-accent" disabled={busy} onClick={() => actions.onEdit(character)}>
                <Sparkles size={14} aria-hidden="true" /> 确认生成
              </button>
            ) : (
              <button type="button" className="txchars-btn txchars-btn-small" disabled={busy} onClick={() => actions.onRegenerate(character)}>
                <RefreshCw size={14} aria-hidden="true" /> 重新生成
              </button>
            )}
            {character.source === 'custom' && (
              <button
                type="button"
                className="txchars-btn txchars-btn-small txchars-btn-danger"
                disabled={busy}
                onClick={() => actions.onDelete(character)}
              >
                <Trash2 size={14} aria-hidden="true" /> 删除
              </button>
            )}
          </div>
        </div>}
      </div>
    </article>
  )
}

export default CharacterCard
