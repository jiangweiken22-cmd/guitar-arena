import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import { Compass, MapPin, ScrollText, SlidersHorizontal, Sparkles, Swords, Target } from 'lucide-react'
import type { computeSpiritCombatBuff } from '../../domain/factions'
import { resolveSpiritLoreDossier } from '../../domain/spiritLore'
import type { SpiritCard } from '../../lib/api/spiritCards'
import { GuitarFactionCrestSvg, SpiritCardFace } from './SpiritCardFace'

export type SpiritCardDossierModalProps = {
  card: SpiritCard
  english?: boolean
  isOwned?: boolean
  ownedCopies?: number
  inDeck?: boolean
  deckFull?: boolean
  buffOptions?: Parameters<typeof computeSpiritCombatBuff>[1]
  onToggleDeck?: (card: SpiritCard) => void
  onNavigate?: (view: 'skills' | 'settings' | 'practice') => void
  onClose: () => void
  zIndex?: number
}

export function SpiritCardDossierModal({
  card,
  english = false,
  isOwned = true,
  ownedCopies = 1,
  inDeck = false,
  deckFull = false,
  buffOptions,
  onToggleDeck,
  onNavigate,
  onClose,
  zIndex,
}: SpiritCardDossierModalProps) {
  const dialogRef = useRef<HTMLElement>(null)
  const text = (zh: string, en: string) => (english ? en : zh)

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    dialogRef.current?.querySelector<HTMLButtonElement>('button')?.focus()
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        onClose()
        return
      }
      if (event.key !== 'Tab') return
      const buttons = dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)')
      if (!buttons?.length) return
      const first = buttons[0]
      const last = buttons[buttons.length - 1]
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault()
        last.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first.focus()
      }
    }
    document.addEventListener('keydown', onKey)
    return () => {
      document.removeEventListener('keydown', onKey)
      previous?.focus()
    }
  }, [onClose])

  const dossier = resolveSpiritLoreDossier(card, buffOptions, { english, isOwned })
  const { canonicalCard, factionMeta, lineageMeta, buff } = dossier

  const goView = (target: 'skills' | 'settings' | 'practice') => {
    onClose()
    if (onNavigate) {
      onNavigate(target)
    } else if (typeof window !== 'undefined') {
      window.location.hash = `#${target}`
    }
  }

  return createPortal(
    <div
      className="spirit-overlay tcg-v87-dossier-overlay"
      style={zIndex ? { zIndex } : undefined}
      onClick={onClose}
    >
      <section
        ref={dialogRef}
        className="spirit-dialog tcg-v8-detail-dialog tcg-v87-dossier-dialog"
        role="dialog"
        aria-modal="true"
        aria-label={`${canonicalCard.title} · ${text('精灵故事、任务与技能详解', 'Spirit Story, Quest & Skill Guide')}`}
        onClick={(event) => event.stopPropagation()}
      >
        <button
          type="button"
          className="spirit-close"
          aria-label={text('关闭', 'Close')}
          onClick={onClose}
        >
          ×
        </button>

        <div className="spirit-detail tcg-v8-detail-split tcg-v87-dossier-split">
          {/* Left Sticky Card Column */}
          <div className="tcg-v8-detail-card-col tcg-v87-dossier-card-col">
            <SpiritCardFace
              card={canonicalCard}
              english={english}
              variant="full"
              locked={!isOwned}
              inDeck={inDeck}
              buffOptions={buffOptions}
            />

            <div className="tcg-v87-habitat-card">
              <span className="tcg-v87-habitat-label">
                <MapPin size={13} aria-hidden="true" />
                {text('栖息秘境', 'Habitat Realm')}
              </span>
              <strong>{dossier.habitatRealm}</strong>
              <small>{english ? lineageMeta.essenceEn : lineageMeta.essence}</small>
            </div>

            <p className="tcg-v8-ownership-line tcg-v87-ownership-pill">
              {isOwned
                ? text(
                    `✓ 已缔结契约${ownedCopies > 1 ? `（累计获得 ×${ownedCopies}）` : ''}`,
                    '✓ Bound in your Card Vault',
                  )
                : text('🔒 待邂逅 · 每日练琴开宝箱或 50 积分召唤', '🔒 Open daily practice chest or summon (50 Pts)')}
            </p>

            <div className="tcg-v8-detail-ctas tcg-v87-left-ctas">
              {onToggleDeck && (
                <button
                  type="button"
                  className="primary"
                  disabled={!isOwned || (!inDeck && deckFull)}
                  onClick={() => onToggleDeck(canonicalCard)}
                >
                  {inDeck
                    ? text('移出 8 卡出战阵容', 'Remove from 8-Card Deck')
                    : text('+ 编入 8 卡出战阵容', '+ Add to 8-Card Deck')}
                </button>
              )}
              <button
                type="button"
                className="spirit-action-btn"
                onClick={() => goView('skills')}
              >
                <Compass size={15} aria-hidden="true" />
                {text(`去练【${buff.linkedTechnique.name}】`, `Practice ${buff.linkedTechnique.name}`)}
              </button>
              <button
                type="button"
                className="spirit-action-btn"
                onClick={() => goView('settings')}
              >
                <SlidersHorizontal size={15} aria-hidden="true" />
                {text('分配阵营属性点', 'Allocate Stats')}
              </button>
            </div>
          </div>

          {/* Right Rich Worldbuilding Dossier Column */}
          <div className="tcg-v8-detail-breakdown tcg-v87-dossier-body">
            {/* Header: Guitar Faction + 8-Spirit Lineage + Title + Quote */}
            <header className="tcg-v8-breakdown-head tcg-v87-dossier-head">
              <div className="tcg-v87-identity-badges">
                <span
                  className="tcg-vault-active-faction-chip"
                  style={{
                    background: factionMeta.badgeBg,
                    color: factionMeta.lipColor,
                    borderColor: factionMeta.borderColor,
                  }}
                >
                  <GuitarFactionCrestSvg factionId={dossier.factionId} size={15} />
                  {english ? factionMeta.nameEn : `${factionMeta.name}派系`}
                </span>

                <span
                  className="tcg-v87-lineage-chip"
                  style={{
                    background: lineageMeta.badgeBg,
                    color: lineageMeta.textColor,
                    borderColor: lineageMeta.borderColor,
                  }}
                >
                  <i aria-hidden="true">{lineageMeta.icon}</i>
                  {english ? lineageMeta.nameEn : lineageMeta.name}
                </span>

                <span className="tcg-v87-order-chip">{dossier.orderNumber}</span>
              </div>

              <h3 className="tcg-v87-title">{canonicalCard.title}</h3>
              {dossier.flavorQuote && (
                <p className="tcg-v87-quote">“{dossier.flavorQuote}”</p>
              )}
            </header>

            {/* Section 1: 人物故事 (Character Story) */}
            <section className="tcg-v87-section is-story" aria-label={text('人物故事', 'Character Story')}>
              <h4 className="tcg-v87-sec-title">
                <ScrollText size={16} aria-hidden="true" />
                {text('人物故事', 'Character Story')}
              </h4>
              <div className="tcg-v87-story-paragraphs">
                {dossier.characterStory.map((para, idx) => (
                  <p key={idx}>{para}</p>
                ))}
              </div>
            </section>

            {/* Section 2: 精灵任务介绍 (Spirit Practice Quest) */}
            <section className="tcg-v87-section is-quest" aria-label={text('精灵任务介绍', 'Spirit Practice Quest')}>
              <div className="tcg-v87-sec-head-row">
                <h4 className="tcg-v87-sec-title">
                  <Target size={16} aria-hidden="true" />
                  {text('精灵任务介绍', 'Spirit Practice Quest')}
                </h4>
                <span className="tcg-v87-quest-tech-pill">
                  🎸 {buff.linkedTechnique.name}
                </span>
              </div>
              <p className="tcg-v87-quest-intro">{dossier.questIntro}</p>
              <ol className="tcg-v87-quest-steps">
                {dossier.questMilestones.map((m) => (
                  <li key={m.step} className={m.done ? 'is-done' : ''}>
                    <span className="tcg-v87-step-badge">
                      {m.done ? '✓' : '◎'} {m.step}
                    </span>
                    <div className="tcg-v87-step-copy">
                      <b>{m.title}</b>
                      <small>{m.detail}</small>
                    </div>
                  </li>
                ))}
              </ol>
            </section>

            {/* Section 3: 技能如何使用及由来 (Skill Usage & Origin) */}
            <section className="tcg-v87-section is-skill" aria-label={text('技能如何使用及由来', 'How to Use Skill & Musical Origin')}>
              <h4 className="tcg-v87-sec-title">
                <Swords size={16} aria-hidden="true" />
                {text('技能如何使用及由来', 'Skill Usage & Musical Origin')}
              </h4>

              <div className="tcg-v87-skill-rules-bar">
                <div className="tcg-v87-rule-pill">
                  <span>✨ {text('专属技能', 'Innate Skill')} · <b>{dossier.skillTitle}</b></span>
                  <p>{dossier.skillRuleText}</p>
                </div>
                <div className="tcg-v87-rule-pill is-faction">
                  <span>🎸 {dossier.factionKeywordTitle}</span>
                  <p>{dossier.factionKeywordRule}</p>
                </div>
              </div>

              <div className="tcg-v87-subblock">
                <h5>🎯 {text('实战如何使用', 'How to Use in Battle')}</h5>
                <ul className="tcg-v87-howto-list">
                  {dossier.skillHowToUse.map((tip, idx) => (
                    <li key={idx}>{tip}</li>
                  ))}
                </ul>
              </div>

              <div className="tcg-v87-subblock is-origin">
                <h5>🎵 {text('技能由来（吉他技法 × 琴灵传说）', 'Musical & Worldbuilding Origin')}</h5>
                <p>{dossier.skillOrigin}</p>
              </div>
            </section>

            {/* Section 4: 真实吉他技巧与阵营强化拆解 */}
            <section className="tcg-v8-breakdown-box tcg-v87-empower-box" aria-label={text('真实吉他技巧与阵营强化拆解', 'Combat Stat Empowerment')}>
              <h4>
                <Sparkles size={15} aria-hidden="true" />{' '}
                {text('真实吉他技巧与阵营强化面板', 'Live Guitar Skill & Faction Buffs')}
              </h4>
              <ul>
                <li>
                  <span>🎸 {text('绑定吉他技巧', 'Linked Guitar Skill')}</span>
                  <b>
                    {buff.linkedTechnique.name}{' '}
                    {buff.skillTier
                      ? text(`（已评定 ${buff.skillTier} 级 · 已激活技巧加成）`, `(${buff.skillTier}-Tier Mastered)`)
                      : buff.isSkillMastered
                        ? text('（已掌握 · +1/+1）', '(Mastered +1/+1)')
                        : text('（去技能树掌握该技巧最高可获 +2/+2）', '(Master in Skills for up to +2/+2)')}
                  </b>
                </li>
                <li>
                  <span>🛡️ {text('主修阵营共鸣', 'Active Faction Synergy')}</span>
                  <b>
                    {buff.isFactionMatch
                      ? text(`✓ 与当前主修【${factionMeta.name}】一致（四维属性点加成生效中）`, '✓ Matches Active Faction')
                      : text(`切换主修阵营为【${factionMeta.name}】可额外叠加节奏/稳定/音准加成`, `Switch active faction to ${factionMeta.nameEn} for stat bonus`)}
                  </b>
                </li>
                <li>
                  <span>📊 {text('当前实战战斗数值', 'Effective Combat Stats')}</span>
                  <b>
                    💎 {buff.baseCost}→{buff.effectiveCost} · ⚔ {buff.baseAttack}→{buff.effectiveAttack} (+{buff.attackBonus}) · ♥ {buff.baseHealth}→{buff.effectiveHealth} (+{buff.healthBonus})
                  </b>
                </li>
              </ul>
            </section>
          </div>
        </div>
      </section>
    </div>,
    document.body,
  )
}
