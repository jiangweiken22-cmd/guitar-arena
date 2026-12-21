import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useTranslation } from 'react-i18next'
import { fetchSpiritCollection, ownedSpiritCards, type SpiritDrop } from '../../lib/api/spiritCards'
import { currentSessionUsername } from '../../domain/accounts'
import { SpiritCardDossierModal } from './SpiritCardDossierModal'
import { SpiritCardFace } from './SpiritCardFace'

export function SpiritCardRevealModal({
  drop,
  onClose,
  onOpenCollection,
}: {
  drop: SpiritDrop
  onClose: () => void
  onOpenCollection: () => void
}) {
  const { i18n } = useTranslation()
  const english = i18n.language.startsWith('en')
  const [flipped, setFlipped] = useState(false)
  const [dossierOpen, setDossierOpen] = useState(false)
  const [ownedCount, setOwnedCount] = useState<number | null>(null)
  const close = useRef(onClose)
  close.current = onClose

  useEffect(() => {
    let active = true
    const username = currentSessionUsername() ?? ''
    void fetchSpiritCollection(username)
      .then((collection) => {
        if (active && currentSessionUsername() === username) setOwnedCount(ownedSpiritCards(collection).length)
      })
      .catch(() => {})
    return () => {
      active = false
    }
  }, [drop])

  const closeRef = useRef<HTMLButtonElement>(null)
  const dialogRef = useRef<HTMLElement>(null)

  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    closeRef.current?.focus()
    setFlipped(false)
    setDossierOpen(false)
    const timer = window.setTimeout(() => setFlipped(true), 1100)
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (dossierOpen) setDossierOpen(false)
        else close.current()
      }
      if (event.key !== 'Tab') return
      const buttons = dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not([tabindex="-1"])')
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
      window.clearTimeout(timer)
      document.removeEventListener('keydown', onKey)
      previous?.focus()
    }
  }, [drop, dossierOpen])

  return (
    <>
      {createPortal(
        <div className={`spirit-overlay spirit-reveal rarity-${drop.card.spirit.rarity}`} onClick={onClose}>
          <section
            ref={dialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="spirit-reveal-title"
            className="spirit-reveal-dialog"
            onClick={(event) => event.stopPropagation()}
          >
            <button
              ref={closeRef}
              type="button"
              className="spirit-close"
              onClick={onClose}
              aria-label={english ? 'Close' : '关闭'}
            >
              ×
            </button>
            <h2 id="spirit-reveal-title">
              {drop.duplicate
                ? english
                  ? `✨ +${drop.pointsCompensation} stardust points`
                  : `✨ 化为 +${drop.pointsCompensation} 星尘积分`
                : english
                  ? '🎉 A new spirit joins your team!'
                  : '🎉 新精灵入队！'}
            </h2>
            <p className="spirit-reveal-hint" aria-live="polite">
              {flipped
                ? english
                  ? 'Tap card to read its story, quest & skill origin'
                  : '每一次认真练习都在点亮相遇 · 点击卡牌可查看故事与精灵任务'
                : english
                  ? '✨ Tap the card to meet your new friend'
                  : '✨ 轻触卡牌揭晓新伙伴'}
            </p>
            <div className={`spirit-flip-scene${flipped ? ' is-flipped' : ''}`}>
              <div className="spirit-flip-inner">
                <button
                  type="button"
                  className="spirit-flip-back"
                  onClick={() => setFlipped(true)}
                  aria-label={english ? 'Reveal spirit card' : '翻开精灵卡牌'}
                  aria-hidden={flipped}
                  tabIndex={flipped ? -1 : 0}
                >
                  <SpiritCardFace back />
                </button>
                <div className="spirit-flip-front" aria-hidden={!flipped}>
                  <SpiritCardFace
                    card={drop.card.spirit}
                    english={english}
                    variant="full"
                    onClick={() => flipped && setDossierOpen(true)}
                    onInspectSkill={() => setDossierOpen(true)}
                  />
                </div>
              </div>
            </div>
            <div className="spirit-collection-progress">
              {english ? 'Collection' : '收集进度'} · {ownedCount ?? '…'} / 200
              <div
                className="spirit-progress-track"
                role="progressbar"
                aria-label={english ? 'Collection progress' : '收集进度'}
                aria-valuenow={ownedCount ?? 0}
                aria-valuemin={0}
                aria-valuemax={200}
              >
                <span style={{ width: `${(ownedCount ?? 0) / 2}%` }} />
              </div>
            </div>
            <div className="spirit-toolbar">
              {flipped && (
                <button type="button" onClick={() => setDossierOpen(true)}>
                  📜 {english ? 'Story & Quest' : '故事与精灵任务'}
                </button>
              )}
              <button className="primary" onClick={onOpenCollection}>
                {english ? 'Explore spirit collection' : '查看精灵图鉴'}
              </button>
              <button onClick={onClose}>{english ? 'Wonderful, keep going!' : '太棒啦，继续加油'}</button>
            </div>
          </section>
        </div>,
        document.body,
      )}

      {dossierOpen && (
        <SpiritCardDossierModal
          card={drop.card.spirit}
          english={english}
          isOwned
          zIndex={1520}
          onClose={() => setDossierOpen(false)}
        />
      )}
    </>
  )
}
