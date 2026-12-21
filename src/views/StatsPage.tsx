import { useEffect, useState } from 'react'
import { useTranslation } from 'react-i18next'
import { ArrowLeft, Shield, Sparkles } from 'lucide-react'
import { type Progress } from '../domain/progress'
import { allocateStatPoint, availableStatPoints, STATS, type StatId } from '../domain/stats'
import { GUITAR_FACTION_BY_ID, isGuitarFactionId, type GuitarFactionId, type GuitarFactionMeta } from '../domain/factions'
import { AppDialog } from '../components/AppDialog'
import { currentSessionUsername, findAccount } from '../domain/accounts'
import { authorizedGuidePackId, rollEncouragement, type EggEvent } from '../domain/encouragements'
import { apiFetch } from '../lib/api/client'
import { customCharName, GuideLine, useProtagonistPresentation } from './shared'
import './growth.css'

const COMPACT_STAT_LABELS: Record<StatId, { zh: string; en: string }> = {
  intonation: { zh: '音准', en: 'Pitch' },
  rhythm: { zh: '节奏', en: 'Rhythm' },
  steadiness: { zh: '稳定', en: 'Steady' },
  courage: { zh: '勇气', en: 'Courage' },
}

function resolveUserFactionId(username: string | null, progress: Progress): GuitarFactionId {
  if (username && typeof window !== 'undefined') {
    try {
      const saved = window.localStorage.getItem(`tingxian-active-faction:${username}`)
      if (saved && isGuitarFactionId(saved)) return saved
    } catch {
      /* ignore */
    }
  }
  if (progress.guitarClass === 'classical') return 'classical'
  if (progress.guitarClass === 'folk') return 'strum_vocal'
  return 'fingerstyle'
}

export function CompactStatsAllocationCard({
  progress,
  update,
}: {
  progress: Progress
  update: (next: Progress) => void
}) {
  const { i18n } = useTranslation()
  const english = (i18n.resolvedLanguage ?? i18n.language).startsWith('en')
  const copy = (zh: string, en: string) => (english ? en : zh)
  const [notice, setNotice] = useState('')
  const statPoints = availableStatPoints(progress)

  const handleAdd = (statId: StatId, fullName: string, shortLabel: string) => {
    try {
      const next = allocateStatPoint(progress, statId)
      update(next)
      const username = currentSessionUsername()
      if (username) {
        const faction = resolveUserFactionId(username, next)
        void apiFetch('/spirit-cards/profile', {
          method: 'PUT',
          body: { faction, allocatedStats: next.allocatedStats ?? {} },
          expectedUsername: username,
        }).catch(() => undefined)
      }
      setNotice(english ? `${shortLabel} +1` : `${fullName}提升了一格`)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : copy('暂时无法加点', 'Unable to allocate point'))
    }
  }

  return (
    <section className="duo-compact-stats-card" aria-label={copy('能力加点', 'Ability Points')}>
      <div className="duo-compact-stats-head">
        <h2 className="duo-compact-stats-title">
          <Sparkles size={18} aria-hidden="true" />
          {copy('能力加点', 'Ability Stats')}
        </h2>
        <span className={`duo-compact-points-badge${statPoints === 0 ? ' is-zero' : ''}`}>
          ★ {english ? `${statPoints} pts` : `可用 ${statPoints} 点`}
        </span>
      </div>
      <div className="duo-compact-stats-list">
        {STATS.map((stat) => {
          const filled = progress.allocatedStats?.[stat.id] ?? 0
          const scale = Math.max(filled + (statPoints > 0 ? statPoints : 0), 5)
          const percent = Math.min(100, Math.round((filled / scale) * 100))
          const shortLabel = COMPACT_STAT_LABELS[stat.id][english ? 'en' : 'zh']
          return (
            <div key={stat.id} className={`duo-compact-stat-row is-${stat.id}`}>
              <span className="duo-compact-stat-label">
                <i className="duo-compact-stat-dot" aria-hidden="true" />
                {shortLabel}
              </span>
              <div className="duo-compact-stat-meter">
                <span className="duo-compact-stat-track" aria-hidden="true">
                  <i className="duo-compact-stat-fill" style={{ width: `${percent}%` }} />
                </span>
                <span className="duo-compact-stat-lv">LV.{filled}</span>
              </div>
              <button
                type="button"
                className="duo-compact-stat-plus"
                aria-label={english ? `Add 1 point to ${shortLabel}` : `为${stat.name}加一点`}
                disabled={statPoints < 1}
                onClick={() => handleAdd(stat.id, stat.name, shortLabel)}
              >
                +
              </button>
            </div>
          )
        })}
      </div>
      {notice && (
        <p className="duo-compact-stats-notice" role="status">
          {notice}
        </p>
      )}
    </section>
  )
}

export function StatsPage({
  progress,
  update,
  onBack,
}: {
  progress: Progress
  update: (next: Progress) => void
  onBack: () => void
}) {
  const { i18n } = useTranslation()
  const english = (i18n.resolvedLanguage ?? i18n.language).startsWith('en')
  const copy = (zh: string, en: string) => (english ? en : zh)

  const [notice, setNotice] = useState('')
  const [eggEvent, setEggEvent] = useState<EggEvent | null>(null)
  const statPoints = availableStatPoints(progress)
  const protagonist = useProtagonistPresentation(progress)
  const username = currentSessionUsername()

  const [factionId, setFactionId] = useState<GuitarFactionId>(() => resolveUserFactionId(username, progress))
  useEffect(() => {
    setFactionId(resolveUserFactionId(username, progress))
    if (!username) return
    let cancelled = false
    void apiFetch<{ faction?: string }>('/spirit-cards/profile', { expectedUsername: username })
      .then((res) => {
        if (!cancelled && res?.faction && isGuitarFactionId(res.faction)) {
          setFactionId(res.faction)
        }
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [username, progress.guitarClass]) // eslint-disable-line react-hooks/exhaustive-deps

  const factionMeta: GuitarFactionMeta = GUITAR_FACTION_BY_ID[factionId]
  const allocated = progress.allocatedStats ?? {}
  const rhythmPts = Math.max(0, Number(allocated.rhythm ?? 0))
  const steadinessPts = Math.max(0, Number(allocated.steadiness ?? 0))
  const intonationPts = Math.max(0, Number(allocated.intonation ?? 0))
  const couragePts = Math.max(0, Number(allocated.courage ?? 0))

  const rhythmAtkBonus = rhythmPts > 0 ? Math.min(3, Math.floor((rhythmPts + 1) / 2)) : 0
  const steadinessHpBonus = steadinessPts > 0 ? Math.min(3, Math.floor((steadinessPts + 1) / 2)) : 0
  const intonationDiscount = intonationPts >= 3 ? 1 : 0

  const statBuffTag: Record<StatId, string> = {
    rhythm: copy(`⚔️ +本阵营卡牌攻击（当前 +${rhythmAtkBonus}）`, `⚔️ +Same-faction ATK (+${rhythmAtkBonus})`),
    steadiness: copy(`🛡️ +本阵营卡牌护甲生命（当前 +${steadinessHpBonus}）`, `🛡️ +Same-faction HP (+${steadinessHpBonus})`),
    intonation: copy(
      `💎 高费卡法力减费（${intonationDiscount > 0 ? '已激活 -1 费' : `${intonationPts}/3 点解锁`}）`,
      `💎 4+ Cost Mana Discount (${intonationDiscount > 0 ? '-1 Cost Active' : `${intonationPts}/3`})`,
    ),
    courage: copy(
      `✨ 英雄技能「${factionMeta.heroPowerName}」强化 LV.${couragePts}`,
      `✨ Hero Power ${factionMeta.heroPowerNameEn} LV.${couragePts}`,
    ),
  }

  const addStat = (statId: (typeof STATS)[number]['id'], name: string) => {
    try {
      const next = allocateStatPoint(progress, statId)
      update(next)
      if (username) {
        void apiFetch('/spirit-cards/profile', {
          method: 'PUT',
          body: { faction: factionId, allocatedStats: next.allocatedStats ?? {} },
          expectedUsername: username,
        }).catch(() => undefined)
      }
      setNotice(`${name}提升了一格，同阵营精灵卡战力也随之增强啦！`)
      const packId = authorizedGuidePackId(username, (username ? findAccount(username) : undefined)?.profile?.storyPackId)
      const egg = rollEncouragement(packId)
      if (egg) setEggEvent(egg)
    } catch (error) {
      setNotice(error instanceof Error ? error.message : '暂时无法加点')
    }
  }

  return (
    <main className="view-stats page sub-page st-v8">
      <button className="back" onClick={onBack}>
        <ArrowLeft size={18} />
        {copy('返回个人主页', 'Back to Profile')}
      </button>

      <section className="page-title">
        <p>{copy('个人主页 · 阵营与主角加点', 'Profile · Faction & Protagonist Stats')}</p>
        <h1>{copy('把点数加在喜欢的能力上', 'Allocate Points to Empower Your Music & Deck')}</h1>
        <span>{copy('点数来源：可靠打卡 +1 · 开启探险里程碑宝箱 +1', 'Earned from verified check-ins (+1) & milestone chests (+1)')}</span>
      </section>

      {/* Active 6-Faction Allegiance Banner & TCG Combat Buff Overview */}
      <section
        className="st-v8-faction-banner"
        aria-label={copy('当前所属阵营与卡牌加成', 'Active Guitar Faction & Card Bonuses')}
        style={{
          background: factionMeta.surfaceBg,
          borderColor: factionMeta.primaryColor,
          boxShadow: `0 4px 0 ${factionMeta.lipColor}`,
        }}
      >
        <div className="st-v8-faction-head">
          <span
            className="st-v8-faction-badge"
            style={{ background: factionMeta.primaryColor, color: '#FFFFFF' }}
          >
            <Shield size={15} aria-hidden="true" />
            {english ? `${factionMeta.nameEn} · ${factionMeta.realmName}` : `${factionMeta.name}阵营 · ${factionMeta.realmName}`}
          </span>
          <span
            className="st-v8-faction-keyword"
            style={{
              background: factionMeta.badgeBg,
              color: factionMeta.primaryColor,
              borderColor: factionMeta.borderColor,
            }}
          >
            {copy(`专属词条【${factionMeta.keywordLabel}】`, `Keyword [${factionMeta.keywordLabelEn}]`)}
          </span>
        </div>
        <p className="st-v8-faction-desc">
          {copy(
            `同阵营精灵卡实战加成：攻击 +${rhythmAtkBonus} · 生命 +${steadinessHpBonus} · ${
              intonationDiscount > 0 ? '4+费高费卡 -1 费已激活' : `高费卡减费进度 ${intonationPts}/3`
            } · 英雄技能「${factionMeta.heroPowerName}」LV.${couragePts}`,
            `Same-Faction Spirit Card Buffs: +${rhythmAtkBonus} ATK · +${steadinessHpBonus} HP · ${
              intonationDiscount > 0 ? '4+ Mana -1 Cost Active' : `Discount ${intonationPts}/3`
            } · Hero Power LV.${couragePts}`,
          )}
        </p>
        <small className="st-v8-faction-tip">
          {copy('可在「个人主页与设置」中随时切换六大吉他主修阵营。', 'Switch among the 6 Guitar Factions anytime in Profile & Settings.')}
        </small>
      </section>

      {notice && (
        <p className="notice" role="status">
          {notice}
        </p>
      )}

      <GuideLine role="encourage">每一格都是认真练琴攒来的。想先强化哪一项演奏与卡牌共鸣能力？</GuideLine>

      <section className="sd-panel stat-panel" aria-labelledby="stat-panel-title">
        <h2 className="sd-section-title" id="stat-panel-title">
          主角加点
        </h2>
        <div className="gw-points-hero">
          <span className="gw-points-star" aria-hidden="true">
            ★
          </span>
          <span>
            <p className="stat-panel-intro">
              {protagonist.name}的可用点数 <b>{statPoints}</b>
            </p>
            <small className="gw-points-tip">每一次练习，都在点亮更好的自己与伙伴精灵～</small>
          </span>
          <img className="gw-points-hero-avatar" src={protagonist.asset} alt="" aria-hidden="true" />
        </div>
        {STATS.map((stat) => {
          const filled = progress.allocatedStats?.[stat.id] ?? 0
          const total = Math.max(filled + (statPoints > 0 ? 1 : 0), 3)
          return (
            <div className={`sd-stat-row gw-stat-${stat.id} st-v8-stat-row`} key={stat.id}>
              <img className="sd-stat-icon" src={stat.icon} alt="" aria-hidden="true" />
              <div className="st-v8-stat-copy">
                <span className="sd-stat-name">{stat.name}</span>
                <small className="sd-stat-desc">{stat.description}</small>
                <small className="st-v8-stat-buff">{statBuffTag[stat.id]}</small>
              </div>
              <span className="sd-stat-bar">
                {Array.from({ length: total }, (_, index) => (
                  <i key={index} className={`sd-stat-cell ${index < filled ? 'is-filled' : ''}`} />
                ))}
              </span>
              <span className="gw-stat-side">
                <span className="gw-stat-cost" aria-hidden="true">
                  ★1
                </span>
                <button
                  type="button"
                  className="sd-stat-add"
                  aria-label={`为${stat.name}加一点`}
                  disabled={statPoints < 1}
                  onClick={() => addStat(stat.id, stat.name)}
                >
                  +
                </button>
              </span>
            </div>
          )
        })}
        <p className="gw-stat-no-undo">小提醒：点「+」加上的格子马上生效，现在还不能撤销哦，想好了再点。</p>
      </section>

      <section className="gw-howto-wrap" aria-label="如何获得加点点数">
        <h2 className="gw-howto-title">如何获得加点点数？</h2>
        <div className="gw-howto">
          <div className="gw-howto-card">
            <span className="gw-howto-emoji" aria-hidden="true">
              📅
            </span>
            <span>
              <b>每日打卡 +1</b>
              <small>坚持练习，收获星光</small>
            </span>
          </div>
          <div className="gw-howto-card">
            <span className="gw-howto-emoji" aria-hidden="true">
              🎁
            </span>
            <span>
              <b>开启宝箱 +1</b>
              <small>探险里程碑开箱获得</small>
            </span>
          </div>
        </div>
      </section>

      {eggEvent && (
        <AppDialog
          label={`${eggEvent.speakerName}的鼓励`}
          overlayClassName="sd-eggpop-overlay"
          onClose={() => setEggEvent(null)}
        >
          <div className="sd-eggpop" onClick={(event) => event.stopPropagation()}>
            <span className="sd-eggpop-spark" aria-hidden="true">
              ✦
            </span>
            <img
              className="sd-eggpop-avatar"
              src={eggEvent.speakerAsset}
              alt={`${customCharName(`speaker:${eggEvent.speakerName}`, eggEvent.speakerName)}来鼓励你`}
            />
            <b className="sd-eggpop-name">
              {customCharName(`speaker:${eggEvent.speakerName}`, eggEvent.speakerName)}
            </b>
            <p className="sd-eggpop-line">{eggEvent.line}</p>
            <button type="button" className="sd-btn sd-btn-primary" onClick={() => setEggEvent(null)}>
              收下这份鼓励
            </button>
          </div>
        </AppDialog>
      )}
    </main>
  )
}
