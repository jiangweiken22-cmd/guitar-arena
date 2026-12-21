import { useEffect, useState, type KeyboardEvent, type MouseEvent } from 'react'
import type { SpiritCard, SpiritRarity } from '../../lib/api/spiritCards'
import {
  computeSpiritCombatBuff,
  GUITAR_FACTION_BY_ID,
  isGuitarFactionId,
  resolveSpiritGuitarFaction,
  type GuitarFactionId,
} from '../../domain/factions'
import { hydrateCanonicalSpiritCard, resolveSpiritLineageMeta } from '../../domain/spiritLore'
import { resolveSpirit3dPortrait } from '../../domain/spiritPortraits3d'
import { summarizeSpiritSkillChips } from '../../domain/spiritSkills'
import { BrandLogo } from '../BrandLogo'
import '../../styles/spirit-cards.css'
import '../../styles/spirit-tcg-v8.css'

export function spiritPortraitById(id: string): string | null {
  const spec = resolveSpirit3dPortrait(id)
  return spec.mode === 'full3d' ? spec.primaryUrl : spec.characterUrl
}

export function spiritPortrait(card: SpiritCard) {
  const spec = resolveSpirit3dPortrait(card.id, card.faction)
  return spec.mode === 'full3d' ? spec.primaryUrl : spec.characterUrl
}

export function spiritRarityLabel(rarity: SpiritRarity, english = false) {
  return (
    english
      ? { common: 'Common', rare: 'Rare', special: 'Special', legendary: 'Legendary' }
      : { common: '普通', rare: '稀有', special: '珍奇', legendary: '传说' }
  )[rarity]
}

export function spiritFactionLabel(faction: string, english = false) {
  if (isGuitarFactionId(faction)) {
    const meta = GUITAR_FACTION_BY_ID[faction]
    return english ? meta.nameEn : meta.name
  }
  return (
    (
      english
        ? { verdant: 'Fingerstyle', tide: 'Bass', ember: 'Strum & Vocal', astral: 'Classical', prism: 'Ukulele' }
        : { verdant: '森弦', tide: '潮汐', ember: '晨焰', astral: '星歌', prism: '奇想' }
    )[faction as 'verdant'] ?? faction
  )
}

export function spiritFactionTheme(faction: string) {
  if (isGuitarFactionId(faction)) return faction
  return (
    ({ 森弦: 'verdant', 潮汐: 'tide', 晨焰: 'ember', 星歌: 'astral', 奇想: 'prism' } as Record<string, string>)[faction] ??
    (['verdant', 'tide', 'ember', 'astral', 'prism'].includes(faction) ? faction : 'gold')
  )
}

export const FULL_BLEED_SPIRIT_IDS = new Set<string>(
  Array.from({ length: 200 }, (_, i) => `spirit-${String(i + 1).padStart(3, '0')}`),
)

/** Unified Luminous Full-Bleed Storybook Fantasy Scene Portrait across all 200 Spirit Cards */
export function Spirit3dPortraitVisual({
  cardId,
  faction,
  title,
  className = '',
}: {
  cardId: string
  faction?: string
  title: string
  showProp?: boolean
  className?: string
}) {
  const resolvedFactionId = resolveSpiritGuitarFaction(cardId, faction)
  const spec = resolveSpirit3dPortrait(cardId, resolvedFactionId)
  const [primaryFailed, setPrimaryFailed] = useState(false)
  const [fallbackFailed, setFallbackFailed] = useState(false)

  useEffect(() => {
    setPrimaryFailed(false)
    setFallbackFailed(false)
  }, [cardId, faction])

  const primaryUrl = spec.mode === 'full3d' ? spec.primaryUrl : spec.characterUrl
  const fallbackUrl = spec.mode === 'full3d' ? spec.fallbackBackdropUrl : spec.backdropUrl
  const objectPosition = spec.mode === 'full3d' ? spec.objectPosition : 'center 48%'

  if (!primaryFailed) {
    return (
      <div className={`tcg-v8-3d-stage is-full3d ${className}`.trim()}>
        <img
          className="spirit-portrait tcg-v8-portrait-img is-full3d-img"
          src={primaryUrl}
          alt={title}
          loading="lazy"
          decoding="async"
          style={objectPosition ? { objectPosition } : undefined}
          onError={() => setPrimaryFailed(true)}
        />
      </div>
    )
  }

  if (!fallbackFailed && fallbackUrl && fallbackUrl !== primaryUrl) {
    return (
      <div className={`tcg-v8-3d-stage is-full3d ${className}`.trim()}>
        <img
          className="spirit-portrait tcg-v8-portrait-img is-full3d-img"
          src={fallbackUrl}
          alt={title}
          loading="lazy"
          decoding="async"
          onError={() => setFallbackFailed(true)}
        />
      </div>
    )
  }

  return (
    <span className="spirit-art-fallback tcg-v8-art-fallback" role="img" aria-label={title}>
      <GuitarFactionCrestSvg factionId={resolvedFactionId} size={34} />
      <small>{GUITAR_FACTION_BY_ID[resolvedFactionId].name}</small>
    </span>
  )
}

/** Custom 3D-engraved Vector Emblem for each of the Six Guitar Factions */
export function GuitarFactionCrestSvg({ factionId, size = 18 }: { factionId: GuitarFactionId; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      aria-hidden="true"
      focusable="false"
      className="tcg-v8-faction-crest-svg"
    >
      {factionId === 'fingerstyle' && (
        <>
          <circle cx="12" cy="12" r="9.2" fill="#0F766E" stroke="#99F6E4" strokeWidth="1.6" />
          <circle cx="12" cy="12" r="5.2" fill="#134E4A" stroke="#2DD4BF" strokeWidth="1.4" />
          <path d="M12 4.8V19.2M9.2 6V18M14.8 6V18" stroke="#CCFBF1" strokeWidth="1.15" strokeLinecap="round" />
          <path d="M12 8.2L13.5 11.2L16.5 12L13.5 12.8L12 15.8L10.5 12.8L7.5 12L10.5 11.2L12 8.2Z" fill="#FFFBEB" />
        </>
      )}
      {factionId === 'strum_vocal' && (
        <>
          <path
            d="M12 3.2C17.8 3.2 21.2 5.8 20.8 10.6C20.4 15.5 15.8 19.6 13.1 21.3C12.4 21.7 11.6 21.7 10.9 21.3C8.2 19.6 3.6 15.5 3.2 10.6C2.8 5.8 6.2 3.2 12 3.2Z"
            fill="#C2410C"
            stroke="#FED7AA"
            strokeWidth="1.5"
          />
          <circle cx="12" cy="10.2" r="3.4" fill="#FFFBEB" />
          <path d="M9.4 14.5C10.8 16 13.2 16 14.6 14.5M12 13.6V17.8" stroke="#FDE68A" strokeWidth="1.6" strokeLinecap="round" />
        </>
      )}
      {factionId === 'classical' && (
        <>
          <path
            d="M6.2 6.5C4.5 10.2 5.8 15.8 9.2 18.2H14.8C18.2 15.8 19.5 10.2 17.8 6.5L15.4 8.2L12 4.2L8.6 8.2L6.2 6.5Z"
            fill="#A16207"
            stroke="#FEF08A"
            strokeWidth="1.5"
            strokeLinejoin="round"
          />
          <line x1="10.2" y1="8.8" x2="10.2" y2="17.2" stroke="#FFFBEB" strokeWidth="1.2" />
          <line x1="12" y1="7.8" x2="12" y2="17.2" stroke="#FFFBEB" strokeWidth="1.3" />
          <line x1="13.8" y1="8.8" x2="13.8" y2="17.2" stroke="#FFFBEB" strokeWidth="1.2" />
          <rect x="8.2" y="17.2" width="7.6" height="2.4" rx="1.2" fill="#FDE047" />
        </>
      )}
      {factionId === 'ukulele' && (
        <>
          <circle cx="12" cy="12" r="9" fill="#BE185D" stroke="#FBCFE8" strokeWidth="1.6" />
          <path
            d="M12 5.4C13.6 7.8 16.4 7.5 17.2 9.6C18 11.7 15.6 13.4 16.2 15.8C14 16.6 12.8 18.6 12 18.6C11.2 18.6 10 16.6 7.8 15.8C8.4 13.4 6 11.7 6.8 9.6C7.6 7.5 10.4 7.8 12 5.4Z"
            fill="#F472B6"
            stroke="#FFFBEB"
            strokeWidth="1.2"
          />
          <circle cx="12" cy="12" r="2.4" fill="#FEF08A" />
        </>
      )}
      {factionId === 'bass' && (
        <>
          <path
            d="M12 2.8L20 6.2V12.4C20 17.1 16.6 20.4 12 21.6C7.4 20.4 4 17.1 4 12.4V6.2L12 2.8Z"
            fill="#1E40AF"
            stroke="#BFDBFE"
            strokeWidth="1.6"
          />
          <path
            d="M9.2 10.2C9.2 8.3 10.7 7 12.6 7C14.6 7 16 8.4 16 10.5C16 13.4 13.2 15.8 9.5 17.2"
            stroke="#FFFBEB"
            strokeWidth="1.9"
            strokeLinecap="round"
          />
          <circle cx="17.2" cy="9.4" r="1.15" fill="#93C5FD" />
          <circle cx="17.2" cy="12.6" r="1.15" fill="#93C5FD" />
        </>
      )}
      {factionId === 'electric' && (
        <>
          <polygon
            points="12,2.5 20.4,7.4 20.4,16.6 12,21.5 3.6,16.6 3.6,7.4"
            fill="#6B21A8"
            stroke="#E9D5FF"
            strokeWidth="1.6"
          />
          <path
            d="M13.6 4.8L7.8 12.6H12.2L10.4 19.2L16.4 11.2H12L13.6 4.8Z"
            fill="#FDE047"
            stroke="#FFFBEB"
            strokeWidth="0.9"
            strokeLinejoin="round"
          />
        </>
      )}
    </svg>
  )
}

export type SpiritCardBattleStatsOverride = {
  currentCost?: number
  currentAttack?: number
  currentHealth?: number
  maxHealth?: number
  attackBonus?: number
  healthBonus?: number
  costDiscount?: number
  canAttack?: boolean
  hasTaunt?: boolean
  hasShield?: boolean
  isFrozen?: boolean
  isSilenced?: boolean
  hasDeathrattle?: boolean
  exhausted?: boolean
}

export type SpiritCardFaceProps = {
  card?: SpiritCard
  back?: boolean
  english?: boolean
  variant?: 'compact' | 'full'
  locked?: boolean
  buffOptions?: Parameters<typeof computeSpiritCombatBuff>[1]
  onClick?: () => void
  onInspectSkill?: (card: SpiritCard) => void
  selected?: boolean
  inDeck?: boolean
  battleStats?: SpiritCardBattleStatsOverride
}

export function SpiritCardFace({
  card: rawCard,
  back = false,
  english = false,
  variant = 'full',
  locked = false,
  buffOptions,
  onClick,
  onInspectSkill,
  selected = false,
  inDeck = false,
  battleStats,
}: SpiritCardFaceProps) {
  const [loreExpanded, setLoreExpanded] = useState(false)
  useEffect(() => {
    setLoreExpanded(false)
  }, [rawCard?.id])

  if (back || !rawCard) {
    return (
      <div className="spirit-card spirit-card-back tcg-v8-card-back">
        <div className="tcg-v8-back-filigree" aria-hidden="true">
          <div className="tcg-v8-back-ring">
            <BrandLogo size={52} />
          </div>
        </div>
        <strong>{english ? 'PickStar Spirits' : '弦星琴灵卡'}</strong>
        <small>练吉他 · {english ? 'Practice empowers every card' : '真实练琴 · 赋能每一张战卡'}</small>
      </div>
    )
  }

  const card = hydrateCanonicalSpiritCard(rawCard)
  const resolvedFactionId = resolveSpiritGuitarFaction(card.id, card.faction)
  const lineageMeta = resolveSpiritLineageMeta(card.id)
  const buff = computeSpiritCombatBuff(card, buffOptions)
  const { factionMeta, linkedTechnique } = buff
  const displayCost = battleStats?.currentCost ?? buff.effectiveCost
  const displayAttack = battleStats?.currentAttack ?? buff.effectiveAttack
  const displayHealth = battleStats?.currentHealth ?? buff.effectiveHealth
  const effectiveAttackBonus = battleStats?.attackBonus !== undefined ? battleStats.attackBonus : buff.attackBonus
  const effectiveHealthBonus = battleStats?.healthBonus !== undefined ? battleStats.healthBonus : buff.healthBonus
  const effectiveCostDiscount = battleStats?.costDiscount !== undefined ? battleStats.costDiscount : buff.costDiscount
  const isCostReduced = effectiveCostDiscount > 0 || displayCost < buff.baseCost
  const isAttackBuffed = displayAttack > buff.baseAttack || effectiveAttackBonus > 0
  const isHealthDamaged = battleStats?.maxHealth !== undefined && displayHealth < battleStats.maxHealth
  const isHealthBuffed = !isHealthDamaged && (displayHealth > buff.baseHealth || effectiveHealthBonus > 0)
  const hasSkillEmpowerment = effectiveAttackBonus > 0 || effectiveHealthBonus > 0 || effectiveCostDiscount > 0

  const rarityStars = {
    common: '◆',
    rare: '◆◆',
    special: '✦✦✦',
    legendary: '👑SSR',
  }[card.rarity]
  const order = (card as SpiritCard & { order?: number }).order ?? Number(card.id.match(/\d+$/)?.[0] ?? 0)
  const factionShortName = english ? factionMeta.nameEn : factionMeta.name
  const lineageShortName = english ? lineageMeta.nameEn : lineageMeta.name
  const keywordDisplay = english ? `[${factionMeta.keywordLabelEn}]` : `【${factionMeta.keywordLabel}】`
  const hasTaunt = battleStats?.hasTaunt ?? factionMeta.keywordId === 'groove_taunt'

  const skillChips = summarizeSpiritSkillChips(card, english, variant === 'compact' ? 2 : 3)
  const shortKeywordIcon = {
    fingerstyle: '⚡+1攻',
    strum_vocal: '💚+2血',
    classical: '🎶+1/+1',
    ukulele: '👟突袭',
    bass: '🛡️护卫',
    electric: '💥2直伤',
  }[resolvedFactionId]

  const compactBuffLabel = (() => {
    const parts: string[] = []
    if (effectiveAttackBonus > 0 && effectiveHealthBonus > 0) {
      parts.push(`+${effectiveAttackBonus}/+${effectiveHealthBonus}`)
    } else if (effectiveAttackBonus > 0) {
      parts.push(english ? `+${effectiveAttackBonus} ATK` : `+${effectiveAttackBonus}攻`)
    } else if (effectiveHealthBonus > 0) {
      parts.push(english ? `+${effectiveHealthBonus} HP` : `+${effectiveHealthBonus}血`)
    }
    if (effectiveCostDiscount > 0) {
      parts.push(english ? `-${effectiveCostDiscount}MP` : `-${effectiveCostDiscount}费`)
    }
    return `⚡${parts.join(' ')}`
  })()

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!onClick) return
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      onClick()
    }
  }

  const handleInspectClick = (event: MouseEvent<HTMLButtonElement>) => {
    event.stopPropagation()
    if (onInspectSkill) onInspectSkill(card)
    else setLoreExpanded((prev) => !prev)
  }

  return (
    <article
      className={[
        'spirit-card',
        'tcg-v8-card',
        `spirit-card--${variant}`,
        `tcg-v8-card--${variant}`,
        `spirit-rarity-${card.rarity}`,
        `tcg-v8-rarity-${card.rarity}`,
        `tcg-v8-faction-${resolvedFactionId}`,
        `spirit-faction-${spiritFactionTheme(card.faction)}`,
        locked ? 'is-locked' : '',
        selected ? 'is-selected' : '',
        inDeck ? 'is-in-deck' : '',
        battleStats?.canAttack ? 'is-can-attack' : '',
        hasTaunt && battleStats ? 'is-taunt-active' : '',
        battleStats?.hasShield ? 'has-divine-shield' : '',
        battleStats?.isFrozen ? 'is-frozen-rest' : '',
        battleStats?.isSilenced ? 'is-silenced' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      style={
        {
          '--tcg-faction-primary': factionMeta.primaryColor,
          '--tcg-faction-secondary': factionMeta.secondaryColor,
          '--tcg-faction-lip': factionMeta.lipColor,
          '--tcg-faction-surface': factionMeta.surfaceBg,
          '--tcg-faction-badge': factionMeta.badgeBg,
          '--tcg-faction-border': factionMeta.borderColor,
        } as React.CSSProperties
      }
      aria-label={`${card.title} · ${factionShortName} · ${lineageShortName} · ${spiritRarityLabel(card.rarity, english)}`}
      onClick={onClick}
      role={onClick ? 'button' : undefined}
      tabIndex={onClick ? 0 : undefined}
      onKeyDown={onClick ? handleKeyDown : undefined}
    >
      {/* Legendary Dragon-Crown Top Crest */}
      {card.rarity === 'legendary' && (
        <span className="tcg-v8-dragon-crown" aria-hidden="true">
          <svg viewBox="0 0 68 18" width="54" height="14" fill="none">
            <path
              d="M4 15L13 5L24 11L34 2L44 11L55 5L64 15H4Z"
              fill="#F59E0B"
              stroke="#FFFBEB"
              strokeWidth="1.5"
              strokeLinejoin="round"
            />
            <circle cx="34" cy="9.5" r="2.6" fill="#FEF08A" />
          </svg>
        </span>
      )}

      {/* Top Row: Left 3D Hexagonal Sapphire Mana Crystal + Right 6-Faction Emblem Crest */}
      <header className="tcg-v8-top-bar">
        <span
          className={`spirit-cost tcg-v8-mana-gem${isCostReduced ? ' is-discounted is-buffed' : ''}`}
          title={english ? `Mana Cost ${displayCost}` : `法力水晶消耗 ${displayCost}`}
        >
          <svg className="tcg-v8-gem-svg" viewBox="0 0 44 48" fill="none" aria-hidden="true">
            <polygon points="22,2 41,13 41,35 22,46 3,35 3,13" fill={isCostReduced ? '#14532D' : '#1E3A8A'} stroke={isCostReduced ? '#BBF7D0' : '#E0F2FE'} strokeWidth="2.4" />
            <polygon points="22,5 38,14.5 22,24 6,14.5" fill={isCostReduced ? '#4ADE80' : '#7DD3FC'} fillOpacity="0.88" />
            <polygon points="38,14.5 38,33.5 22,43 22,24" fill={isCostReduced ? '#16A34A' : '#0284C7'} />
            <polygon points="6,14.5 22,24 22,43 6,33.5" fill={isCostReduced ? '#15803D' : '#0369A1'} />
            <polygon points="22,10 33,16.5 33,31.5 22,38 11,31.5 11,16.5" fill={isCostReduced ? '#15803D' : '#0EA5E9'} stroke={isCostReduced ? '#86EFAC' : '#BAE6FD'} strokeWidth="1.1" />
          </svg>
          <b className="tcg-v8-gem-num">{displayCost}</b>
        </span>

        <span
          className="tcg-v8-faction-badge"
          title={`${factionShortName} · ${lineageShortName} · ${english ? factionMeta.taglineEn : factionMeta.tagline}`}
        >
          <GuitarFactionCrestSvg factionId={resolvedFactionId} size={variant === 'compact' ? 16 : 18} />
          <span>{factionShortName}</span>
        </span>
      </header>

      {/* Arched Luminous Full-Scene Portrait Window + Outer Unclipped Overlay Badges */}
      <div className="tcg-v8-portrait-wrap">
        <div className="spirit-art-frame tcg-v8-portrait-arch is-fullbleed">
          <Spirit3dPortraitVisual
            cardId={card.id}
            faction={resolvedFactionId}
            title={card.title}
          />
        </div>

        {battleStats?.hasShield && (
          <span className="tcg-v8-combat-fx-pill is-shield" title={english ? 'Divine Shield' : '护盾：抵消下次伤害'}>🔰</span>
        )}
        {battleStats?.isFrozen && (
          <span className="tcg-v8-combat-fx-pill is-frozen" title={english ? 'Rest' : '休止：下回合不能攻击'}>❄️</span>
        )}
        {battleStats?.hasDeathrattle && !battleStats?.isSilenced && (
          <span className="tcg-v8-combat-fx-pill is-deathrattle" title={card.abilityText}>💀</span>
        )}
        {battleStats?.isSilenced && (
          <span className="tcg-v8-combat-fx-pill is-silenced" title={english ? 'Silenced' : '已沉默'}>🔇</span>
        )}

        {/* In-deck indicator or compact 8-Lineage crest pill at top-left of portrait arch */}
        {inDeck ? (
          <span className="tcg-v8-indeck-tag">{english ? 'IN DECK' : '已编入卡组'}</span>
        ) : !battleStats ? (
          <span
            className="tcg-v87-card-lineage-tag"
            title={`${lineageShortName} · ${english ? lineageMeta.essenceEn : lineageMeta.essence}`}
          >
            <i aria-hidden="true">{lineageMeta.icon}</i>
            <span>{lineageShortName}</span>
          </span>
        ) : null}

        {/* Rarity Diamond Corner Jewel */}
        <span
          className={`spirit-rarity-badge tcg-v8-rarity-jewel is-${card.rarity}`}
          title={spiritRarityLabel(card.rarity, english)}
        >
          {rarityStars}
        </span>

        {/* Skill Empowerment Floating Emerald Badge in safe horizontal zone above ribbon */}
        {hasSkillEmpowerment && (
          <span
            className="tcg-v8-skill-buff-pill"
            title={
              english
                ? `Empowered by ${linkedTechnique.name}`
                : `练琴技巧【${linkedTechnique.name}】与阵营加点实战强化`
            }
          >
            {variant === 'compact' ? (
              compactBuffLabel
            ) : (
              <>
                ⚡{english ? 'Buff' : '技巧强化'} +{effectiveAttackBonus}/+{effectiveHealthBonus}
                {effectiveCostDiscount > 0 ? ` (-${effectiveCostDiscount}费)` : ''}
              </>
            )}
          </span>
        )}

        {locked && (
          <span className="spirit-lock tcg-v8-lock-pill">
            🔒 {english ? 'Awaiting you' : '待邂逅'}
          </span>
        )}
      </div>

      {/* Curved Ribbon Scroll Nameplate */}
      <div className="tcg-v8-ribbon-banner">
        <span className="tcg-v8-ribbon-tail is-left" aria-hidden="true" />
        <h3 className="tcg-v8-card-title" title={card.title}>
          {card.title}
        </h3>
        <span className="tcg-v8-ribbon-tail is-right" aria-hidden="true" />
      </div>

      {/* Graphical Skill Chips Plaque (Concise L1 Icons + L2 Progressive Disclosure) */}
      <div className="spirit-card-body tcg-v8-tactical-scroll">
        <div
          className="spirit-ability tcg-v8-ability-box"
          title={card.abilityText ? `${card.abilityName ? `【${card.abilityName}】` : ''}${card.abilityText}` : factionMeta.keywordDesc}
        >
          <div className="tcg-v8-keyword-row">
            <span className="tcg-v8-keyword-chip" title={english ? factionMeta.keywordDescEn : factionMeta.keywordDesc}>
              {keywordDisplay}
            </span>
            {skillChips.length > 0 ? (
              skillChips.map((chip) => (
                <span key={chip.id} className={`tcg-v8-skill-chip is-tone-${chip.tone}`} title={card.abilityText}>
                  <i aria-hidden="true">{chip.icon}</i>
                  <b>{chip.label}</b>
                </span>
              ))
            ) : (
              <span className="tcg-v8-keyword-brief">{shortKeywordIcon}</span>
            )}
            {(onInspectSkill || variant === 'full') && card.abilityText && (
              <button
                type="button"
                className="tcg-v8-skill-info-btn"
                onClick={handleInspectClick}
                aria-expanded={!onInspectSkill ? loreExpanded : undefined}
                aria-label={english ? `Skill details for ${card.title}` : `查看 ${card.title} 故事、任务与技能说明`}
                title={english ? 'View full story, quest & skill details' : '点击查看人物故事、精灵任务与技能详解'}
              >
                ⓘ
              </button>
            )}
          </div>
          {variant === 'full' && (
            <>
              <p className="tcg-v8-ability-desc">
                {card.abilityName ? <b>{card.abilityName}：</b> : null}
                {card.abilityText}
              </p>
              {loreExpanded && (
                <div className="tcg-v8-l2-lore-drawer">
                  <p className="tcg-v8-keyword-rule">{english ? factionMeta.keywordDescEn : factionMeta.keywordDesc}</p>
                  {card.flavorText && <p className="spirit-flavor tcg-v8-flavor">“{card.flavorText}”</p>}
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Bottom Sculpted Stat Gems (3D Attack Pick-Sword + Real Guitar Technique Plaque + 3D Resonance Shield) */}
      <footer className="tcg-v8-bottom-bar">
        <span
          className={`spirit-stat spirit-stat-attack tcg-v8-stat-gem is-attack${isAttackBuffed ? ' is-buffed' : ''}`}
          title={english ? `Attack ${displayAttack}` : `音刃攻击 ${displayAttack}`}
        >
          <svg className="tcg-v8-gem-svg" viewBox="0 0 44 46" fill="none" aria-hidden="true">
            <path
              d="M22 3C35 3 41 10 40 20C39 30 29 39 24 43C22.8 44 21.2 44 20 43C15 39 5 30 4 20C3 10 9 3 22 3Z"
              fill={isAttackBuffed ? '#14532D' : '#B45309'}
              stroke={isAttackBuffed ? '#4ADE80' : '#FEF3C7'}
              strokeWidth="2.3"
            />
            <path
              d="M22 6C32.5 6 37.5 11.5 36.6 20C35.8 28.2 27.6 35.8 23.2 39.4C22.4 40 21.6 40 20.8 39.4C16.4 35.8 8.2 28.2 7.4 20C6.5 11.5 11.5 6 22 6Z"
              fill={isAttackBuffed ? '#15803D' : '#EA580C'}
            />
            <path d="M22 9L24.5 18L22 22L19.5 18L22 9Z" fill={isAttackBuffed ? '#86EFAC' : '#FDE047'} fillOpacity="0.55" />
          </svg>
          <b className="tcg-v8-gem-num">{displayAttack}</b>
        </span>

        <small className="tcg-v8-tech-plaque" title={english ? `Linked guitar skill: ${linkedTechnique.name}` : `练习【${linkedTechnique.name}】可强化此卡`}>
          {variant === 'full'
            ? `🎸 ${english ? 'Skill: ' : '关联技巧：'}${linkedTechnique.name} · #${String(order).padStart(3, '0')}`
            : `🎸 ${linkedTechnique.name}`}
        </small>

        <span
          className={`spirit-stat spirit-stat-stage tcg-v8-stat-gem is-health${isHealthBuffed ? ' is-buffed' : ''}${isHealthDamaged ? ' is-damaged' : ''}`}
          title={english ? `Health ${displayHealth}` : `共鸣生命 ${displayHealth}`}
        >
          <svg className="tcg-v8-gem-svg" viewBox="0 0 44 46" fill="none" aria-hidden="true">
            <path
              d="M22 3L39 9.5V22.5C39 32.8 31.8 39.8 22 43.5C12.2 39.8 5 32.8 5 22.5V9.5L22 3Z"
              fill={isHealthBuffed ? '#14532D' : '#881337'}
              stroke={isHealthBuffed ? '#4ADE80' : '#FFE4E6'}
              strokeWidth="2.3"
            />
            <path
              d="M22 6.2L36 11.6V22.2C36 30.8 30 36.8 22 40C14 36.8 8 30.8 8 22.2V11.6L22 6.2Z"
              fill={isHealthBuffed ? '#15803D' : '#E11D48'}
            />
            <circle cx="22" cy="21" r="7" stroke={isHealthBuffed ? '#86EFAC' : '#FDA4AF'} strokeWidth="1.4" strokeOpacity="0.55" />
          </svg>
          <b className="tcg-v8-gem-num">{displayHealth}</b>
        </span>
      </footer>
    </article>
  )
}
