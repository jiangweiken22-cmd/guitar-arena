import type { View } from '../../views/shared'
import { useTranslation } from 'react-i18next'
import { useEffect, useState } from 'react'
import { BrandLogo } from '../BrandLogo'
import { currentSessionUsername } from '../../domain/accounts'
import { fetchSpiritCollection, ownedSpiritCards } from '../../lib/api/spiritCards'
import '../../styles/spirit-cards.css'
export function SpiritEntry({ onView }: { onView: (view: View) => void }) {
  const { i18n } = useTranslation()
  const english = i18n.language.startsWith('en')
  const username = currentSessionUsername()
  const [collection, setCollection] = useState<{ username: string; count: number } | null>(null)
  useEffect(() => {
    let active = true
    if (username) void fetchSpiritCollection(username).then((result) => {
      if (active && currentSessionUsername() === username) setCollection({ username, count: ownedSpiritCards(result).length })
    }).catch(() => {})
    return () => { active = false }
  }, [username])
  const count = collection?.username === username ? collection?.count : undefined
  return <button type="button" className="spirit-entry" onClick={() => onView('spiritCards')}><span className="spirit-entry-fan" aria-hidden="true"><i /><i /><i><BrandLogo size={30} /></i></span><span className="spirit-entry-copy"><small>{count === undefined ? (english ? '200 friends to collect' : '200 位音乐伙伴 · 等你收集') : `${english ? 'Collected' : '已收集'} ${count} / 200`}</small><strong>✨ {english ? 'Spirit Cards · Collection & Decks' : '精灵卡牌 · 收藏与组牌'}</strong><span>{english ? 'Let every practice shine' : '让每一次练琴，都闪闪发光'}</span></span><span className="spirit-entry-arrow" aria-hidden="true">→</span></button>
}
