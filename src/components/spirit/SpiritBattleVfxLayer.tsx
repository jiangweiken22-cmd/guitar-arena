import type { CSSProperties } from 'react'
import { GUITAR_FACTION_BY_ID, type GuitarFactionId } from '../../domain/factions'
import type { SpiritRarity } from '../../lib/api/spiritCards'

export type BattleVfxEventKind =
  | 'summon_drop'
  | 'attack_strike'
  | 'hero_power_cast'
  | 'heal_burst'
  | 'shield_dome'
  | 'freeze_snap'
  | 'ko_shatter'

export type BattleVfxEvent = {
  id: string
  kind: BattleVfxEventKind
  faction: GuitarFactionId
  rarity?: SpiritRarity
  fromX: number
  fromY: number
  toX: number
  toY: number
  magnitude?: number
  curveDir?: 1 | -1
}

export type BattleAimState = {
  fromX: number
  fromY: number
  toX: number
  toY: number
  faction: GuitarFactionId
} | null

export type TurnBannerState = {
  id: string
  turn: number
  title: string
  subtitle?: string
} | null

export type BattleFloatingPopup = {
  id: string
  targetKey: string
  text: string
  tone: 'damage' | 'heal' | 'buff' | 'shield' | 'freeze'
  x: number
  y: number
}

export type SpiritBattleVfxLayerProps = {
  events: readonly BattleVfxEvent[]
  aimState: BattleAimState
  turnBanner: TurnBannerState
  popups?: readonly BattleFloatingPopup[]
}

type VfxCssVars = CSSProperties & {
  '--vfx-primary'?: string
  '--vfx-secondary'?: string
  '--vfx-scale'?: string
  '--vx'?: string
  '--vy'?: string
  '--rot'?: string
  '--delay'?: string
}

const SUMMON_NOTE_GLYPHS = ['♪', '♫', '♬', '✦', '★', '♪', '✦', '♫', '★', '♬'] as const
const HERO_POWER_SPARKS = ['♪', '✦', '♫', '★', '♬', '✦', '♪', '★'] as const
const HEAL_SPARKS = ['💚', '♪', '✨', '♫', '✨', '💚', '♪', '✨'] as const
const FROST_SPARKS = ['❄️', '✧', '❄️', '✦', '✧', '❄️', '✦', '✧'] as const
const KO_SHARD_GLYPHS = ['◆', '♪', '✦', '▲', '♫', '★', '◆', '♬', '✦', '▲', '♪', '★'] as const
const ARC_TRAIL_NOTES = [
  { t: 0.35, glyph: '♪', delayMs: 55 },
  { t: 0.55, glyph: '♫', delayMs: 125 },
  { t: 0.72, glyph: '♬', delayMs: 190 },
] as const

function getViewportBounds(): { vw: number; vh: number } {
  const vw = typeof window !== 'undefined' && window.innerWidth > 0 ? window.innerWidth : 1280
  const vh = typeof window !== 'undefined' && window.innerHeight > 0 ? window.innerHeight : 820
  return { vw, vh }
}

function hashSeed(input: string): number {
  let h = 2166136261
  for (let i = 0; i < input.length; i += 1) {
    h ^= input.charCodeAt(i)
    h = Math.imul(h, 16777619)
  }
  return h >>> 0
}

function computeEdgeSafeScale(y: number): number {
  return Math.min(1, Math.max(0.55, (y - 6) / 68))
}

function buildQuadraticArc(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  liftFactor = 0.28,
  curveDir?: 1 | -1,
): { d: string; cx: number; cy: number; endAngleDeg: number } {
  const { vw, vh } = getViewportBounds()
  const dx = toX - fromX
  const dy = toY - fromY
  const dist = Math.hypot(dx, dy) || 1
  const mx = (fromX + toX) / 2
  const my = (fromY + toY) / 2
  const bend = Math.min(165, Math.max(72, dist * liftFactor))
  const nx = -dy / dist
  const ny = dx / dist
  const sideSign = curveDir ?? (fromX <= toX ? 1 : -1)
  const cx = Math.max(20, Math.min(vw - 20, mx + nx * bend * sideSign))
  const cy = Math.max(20, Math.min(vh - 20, my + ny * bend * sideSign))
  const endAngleDeg = (Math.atan2(toY - cy, toX - cx) * 180) / Math.PI
  return {
    d: `M ${fromX.toFixed(1)} ${fromY.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${toX.toFixed(1)} ${toY.toFixed(1)}`,
    cx,
    cy,
    endAngleDeg,
  }
}

function evalQuadBezier(
  x0: number,
  y0: number,
  cx: number,
  cy: number,
  x1: number,
  y1: number,
  t: number,
): { x: number; y: number } {
  const u = 1 - t
  return {
    x: u * u * x0 + 2 * u * t * cx + t * t * x1,
    y: u * u * y0 + 2 * u * t * cy + t * t * y1,
  }
}

function buildElectricLightningPoints(
  fromX: number,
  fromY: number,
  toX: number,
  toY: number,
  seedKey: string,
): string {
  const { vw, vh } = getViewportBounds()
  const dx = toX - fromX
  const dy = toY - fromY
  const dist = Math.hypot(dx, dy) || 1
  const nx = -dy / dist
  const ny = dx / dist
  const segments = 7
  const seed = hashSeed(seedKey)
  const amp = Math.min(36, Math.max(14, dist * 0.1))
  const pts: string[] = [`${fromX.toFixed(1)},${fromY.toFixed(1)}`]
  for (let i = 1; i < segments; i += 1) {
    const t = i / segments
    const bit = ((seed >> (i * 3)) & 7) / 7
    const sign = i % 2 === 0 ? 1 : -1
    const offset = sign * (0.45 + bit * 0.75) * amp
    const px = Math.max(16, Math.min(vw - 16, fromX + dx * t + nx * offset))
    const py = Math.max(16, Math.min(vh - 16, fromY + dy * t + ny * offset))
    pts.push(`${px.toFixed(1)},${py.toFixed(1)}`)
  }
  pts.push(`${toX.toFixed(1)},${toY.toFixed(1)}`)
  return pts.join(' ')
}

function makeRadialBurstVars(
  index: number,
  total: number,
  seed: number,
  minRadius: number,
  maxRadius: number,
  primary: string,
  secondary: string,
  originX: number,
  originY: number,
  safeScale: number,
): VfxCssVars {
  const { vw, vh } = getViewportBounds()
  const jitter = (((seed >> ((index % 7) * 3)) & 15) / 15 - 0.5) * 0.26
  const angle = (index / total) * Math.PI * 2 - Math.PI / 2 + jitter
  const radiusFactor = ((seed >> ((index % 5) * 4)) & 15) / 15
  const radius = minRadius + radiusFactor * (maxRadius - minRadius)
  let vx = Math.cos(angle) * radius
  let vy = Math.sin(angle) * radius

  // Clamp travel strictly inside safe viewport bounds so particles NEVER slice at y=0 or side edges
  const scale = Math.max(0.55, safeScale)
  const minLocalX = (18 - originX) / scale
  const maxLocalX = (vw - 18 - originX) / scale
  const minLocalY = (18 - originY) / scale
  const maxLocalY = (vh - 18 - originY) / scale

  // Also ensure unscaled travel stays safe (originX + vx >= 18, originY + vy >= 18)
  vx = Math.max(Math.max(minLocalX, 18 - originX), Math.min(Math.min(maxLocalX, vw - 18 - originX), vx))
  if (originY < 90 && vy < minLocalY) {
    // Redirect top-edge upward sparks gracefully downward/outward into visible arena space
    vy = Math.min(maxLocalY, Math.abs(vy) * 0.65 + 14)
  } else {
    vy = Math.max(Math.max(minLocalY, 18 - originY), Math.min(Math.min(maxLocalY, vh - 18 - originY), vy))
  }

  const rot = Math.round((index % 2 === 0 ? 1 : -1) * (35 + radiusFactor * 145))
  const delayMs = (index % 4) * 24
  return {
    '--vx': `${vx.toFixed(1)}px`,
    '--vy': `${vy.toFixed(1)}px`,
    '--rot': `${rot}deg`,
    '--delay': `${delayMs}ms`,
    '--vfx-primary': primary,
    '--vfx-secondary': secondary,
  }
}

export function SpiritBattleVfxLayer({
  events,
  aimState,
  turnBanner,
  popups = [],
}: SpiritBattleVfxLayerProps) {
  const hasAnyVisual = events.length > 0 || aimState !== null || turnBanner !== null || popups.length > 0
  if (!hasAnyVisual) return null

  const { vw, vh } = getViewportBounds()
  const aimArc = aimState
    ? buildQuadraticArc(aimState.fromX, aimState.fromY, aimState.toX, aimState.toY, 0.28)
    : null
  const aimPalette = aimState ? GUITAR_FACTION_BY_ID[aimState.faction] : null
  const aimHeadPos =
    aimState && aimArc
      ? (() => {
          const rad = (aimArc.endAngleDeg * Math.PI) / 180
          const dist = Math.hypot(aimState.toX - aimState.fromX, aimState.toY - aimState.fromY)
          const pullBack = dist > 72 ? 25 : 10
          return {
            x: aimState.toX - Math.cos(rad) * pullBack,
            y: aimState.toY - Math.sin(rad) * pullBack,
          }
        })()
      : null

  // Compute popup stacking offsets per targetKey so simultaneous popups (e.g. +1 攻 & +1 血) never overlap
  const popupStackCounts = new Map<string, number>()

  return (
    <div className="tcg-vfx-layer" aria-hidden="true">
      {/* Full-viewport GPU-accelerated SVG layer for ribbons, lightning strikes, spell arcs & live aiming arrow */}
      <svg className="tcg-vfx-svg" width="100%" height="100%" fill="none">
        {events.map((event) => {
          const palette = GUITAR_FACTION_BY_ID[event.faction] ?? GUITAR_FACTION_BY_ID.fingerstyle
          const dist = Math.hypot(event.toX - event.fromX, event.toY - event.fromY)

          if (event.kind === 'summon_drop' && dist > 12) {
            const arc = buildQuadraticArc(event.fromX, event.fromY, event.toX, event.toY, 0.28, event.curveDir)
            return (
              <g key={`svg-${event.id}`} className="tcg-vfx-svg-summon">
                <path
                  d={arc.d}
                  pathLength={100}
                  className="tcg-vfx-arc-glow"
                  stroke={palette.primaryColor}
                  strokeWidth="12"
                  strokeLinecap="round"
                />
                <path
                  d={arc.d}
                  pathLength={100}
                  className="tcg-vfx-arc-core"
                  stroke={palette.secondaryColor}
                  strokeWidth="5"
                  strokeLinecap="round"
                />
                <path
                  d={arc.d}
                  pathLength={100}
                  className="tcg-vfx-arc-hot"
                  stroke="#FFFBEB"
                  strokeWidth="2.2"
                  strokeLinecap="round"
                />
              </g>
            )
          }

          if (event.kind === 'attack_strike' && dist > 8) {
            if (event.faction === 'electric') {
              const points = buildElectricLightningPoints(
                event.fromX,
                event.fromY,
                event.toX,
                event.toY,
                event.id,
              )
              return (
                <g key={`svg-${event.id}`} className="tcg-vfx-svg-bolt">
                  <polyline
                    points={points}
                    pathLength={100}
                    className="tcg-vfx-bolt-glow"
                    stroke="#A855F7"
                    strokeWidth="12"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <polyline
                    points={points}
                    pathLength={100}
                    className="tcg-vfx-bolt-mid"
                    stroke="#38BDF8"
                    strokeWidth="5.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                  <polyline
                    points={points}
                    pathLength={100}
                    className="tcg-vfx-bolt-core"
                    stroke="#FFFBEB"
                    strokeWidth="2.6"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </g>
              )
            }
            const arc = buildQuadraticArc(event.fromX, event.fromY, event.toX, event.toY, 0.28, event.curveDir)
            return (
              <g key={`svg-${event.id}`} className="tcg-vfx-svg-strike">
                <path
                  d={arc.d}
                  pathLength={100}
                  className="tcg-vfx-strike-glow"
                  stroke={palette.primaryColor}
                  strokeWidth="13"
                  strokeLinecap="round"
                />
                <path
                  d={arc.d}
                  pathLength={100}
                  className="tcg-vfx-strike-mid"
                  stroke={palette.secondaryColor}
                  strokeWidth="6"
                  strokeLinecap="round"
                />
                <path
                  d={arc.d}
                  pathLength={100}
                  className="tcg-vfx-strike-core"
                  stroke="#FFFBEB"
                  strokeWidth="2.6"
                  strokeLinecap="round"
                />
              </g>
            )
          }

          if (event.kind === 'hero_power_cast' && dist > 8) {
            const arc = buildQuadraticArc(event.fromX, event.fromY, event.toX, event.toY, 0.28, event.curveDir)
            return (
              <g key={`svg-${event.id}`} className="tcg-vfx-svg-spell">
                <path
                  d={arc.d}
                  pathLength={100}
                  className="tcg-vfx-spell-glow"
                  stroke={palette.primaryColor}
                  strokeWidth="12"
                  strokeLinecap="round"
                />
                <path
                  d={arc.d}
                  pathLength={100}
                  className="tcg-vfx-spell-core"
                  stroke="#FDE047"
                  strokeWidth="4.4"
                  strokeLinecap="round"
                />
              </g>
            )
          }

          return null
        })}

        {/* Live Targeting Graceful Bezier Arrow when Player Selects an Attacker & Hovers Valid Enemy */}
        {aimState && aimArc && aimPalette && aimHeadPos && (
          <g className="tcg-vfx-aim-group">
            <circle
              cx={aimState.fromX}
              cy={aimState.fromY}
              r="14"
              className="tcg-vfx-aim-anchor"
              stroke="#FACC15"
              strokeWidth="2.5"
            />
            <path
              d={aimArc.d}
              className="tcg-vfx-aim-glow"
              stroke={aimPalette.secondaryColor}
              strokeWidth="10"
              strokeLinecap="round"
            />
            <path
              d={aimArc.d}
              className="tcg-vfx-aim-dash"
              stroke="#FDE047"
              strokeWidth="4.2"
              strokeLinecap="round"
            />
            <circle
              cx={aimState.toX}
              cy={aimState.toY}
              r="26"
              className="tcg-vfx-aim-reticle"
              stroke="#FDE047"
              strokeWidth="2.4"
            />
            <g
              transform={`translate(${aimHeadPos.x.toFixed(1)}, ${aimHeadPos.y.toFixed(1)}) rotate(${aimArc.endAngleDeg.toFixed(1)})`}
            >
              <polygon
                points="5,0 -13,-8.5 -8,0 -13,8.5"
                className="tcg-vfx-aim-head"
                fill="#FDE047"
                stroke="#065F46"
                strokeWidth="1.8"
                strokeLinejoin="round"
              />
            </g>
          </g>
        )}
      </svg>

      {/* Musical Trail Note Glyphs drifting along Projectile Arcs */}
      {events.map((event) => {
        if (
          event.kind !== 'summon_drop' &&
          event.kind !== 'attack_strike' &&
          event.kind !== 'hero_power_cast'
        ) {
          return null
        }
        const dist = Math.hypot(event.toX - event.fromX, event.toY - event.fromY)
        if (dist <= 40) return null
        const palette = GUITAR_FACTION_BY_ID[event.faction] ?? GUITAR_FACTION_BY_ID.fingerstyle
        const arc = buildQuadraticArc(event.fromX, event.fromY, event.toX, event.toY, 0.28, event.curveDir)
        return (
          <div key={`arc-notes-${event.id}`} className="tcg-vfx-arc-notes-group">
            {ARC_TRAIL_NOTES.map((note, idx) => {
              const pt = evalQuadBezier(
                event.fromX,
                event.fromY,
                arc.cx,
                arc.cy,
                event.toX,
                event.toY,
                note.t,
              )
              const clampedX = Math.max(18, Math.min(vw - 18, pt.x))
              const clampedY = Math.max(18, Math.min(vh - 18, pt.y))
              const noteStyle: VfxCssVars = {
                left: `${clampedX.toFixed(1)}px`,
                top: `${clampedY.toFixed(1)}px`,
                '--vfx-primary': palette.primaryColor,
                '--vfx-secondary': '#FDE047',
                '--vx': `${idx % 2 === 0 ? -10 : 10}px`,
                '--vy': `${clampedY < 60 ? 12 : -14}px`,
                '--rot': `${idx % 2 === 0 ? -14 : 14}deg`,
                '--delay': `${note.delayMs}ms`,
              }
              return (
                <span key={`${event.id}-arc-note-${idx}`} className="tcg-vfx-arc-note" style={noteStyle}>
                  {note.glyph}
                </span>
              )
            })}
          </div>
        )
      })}

      {/* Positioned GPU-Accelerated Particle, Ring, Spotlight, Shield, Frost & KO Bursts */}
      {events.map((event) => {
        const palette = GUITAR_FACTION_BY_ID[event.faction] ?? GUITAR_FACTION_BY_ID.fingerstyle
        const seed = hashSeed(event.id)
        const safeScale = computeEdgeSafeScale(event.toY)
        const baseStyle: VfxCssVars = {
          left: `${event.toX}px`,
          top: `${event.toY}px`,
          '--vfx-primary': palette.primaryColor,
          '--vfx-secondary': palette.secondaryColor,
          '--vfx-scale': safeScale.toFixed(3),
        }

        if (event.kind === 'summon_drop') {
          const isPremium = event.rarity === 'legendary' || event.rarity === 'special'
          return (
            <div key={event.id} className="tcg-vfx-burst is-summon" style={baseStyle}>
              {isPremium && (
                <>
                  <span
                    className={`tcg-vfx-spotlight-pillar${event.rarity === 'legendary' ? ' is-legendary' : ' is-special'}`}
                  />
                  <span
                    className={`tcg-vfx-spotlight-flare${event.rarity === 'legendary' ? ' is-legendary' : ' is-special'}`}
                  />
                </>
              )}
              <span className="tcg-vfx-shockwave is-outer" />
              <span className="tcg-vfx-shockwave is-inner" />
              {SUMMON_NOTE_GLYPHS.map((glyph, idx) => (
                <span
                  key={`${event.id}-note-${idx}`}
                  className="tcg-vfx-note-particle"
                  style={makeRadialBurstVars(
                    idx,
                    SUMMON_NOTE_GLYPHS.length,
                    seed,
                    48,
                    96,
                    palette.primaryColor,
                    palette.secondaryColor,
                    event.toX,
                    event.toY,
                    safeScale,
                  )}
                >
                  {glyph}
                </span>
              ))}
            </div>
          )
        }

        if (event.kind === 'attack_strike') {
          const isHeavy = (event.magnitude ?? 0) >= 4
          return (
            <div
              key={event.id}
              className={`tcg-vfx-burst is-attack${isHeavy ? ' is-heavy' : ''}`}
              style={baseStyle}
            >
              <span className={`tcg-vfx-shockwave is-impact${isHeavy ? ' is-heavy' : ''}`} />
              <svg className="tcg-vfx-cross-slash" viewBox="-48 -48 96 96" width="96" height="96" fill="none">
                <path
                  d="M -38 -34 Q 0 -6 38 34 Q 6 0 -38 -34 Z"
                  fill="#FFFBEB"
                  stroke="#F59E0B"
                  strokeWidth="2.4"
                />
                <path
                  d="M 38 -34 Q 6 0 -38 34 Q 0 -6 38 -34 Z"
                  fill="#FFFBEB"
                  stroke="#EF4444"
                  strokeWidth="2.4"
                />
                <circle cx="0" cy="0" r="10" fill="#FFFBEB" opacity="0.92" />
              </svg>
              {Array.from({ length: 10 }, (_, idx) => (
                <span
                  key={`${event.id}-spark-${idx}`}
                  className="tcg-vfx-spark-shard"
                  style={makeRadialBurstVars(
                    idx,
                    10,
                    seed,
                    44,
                    isHeavy ? 104 : 84,
                    palette.primaryColor,
                    palette.secondaryColor,
                    event.toX,
                    event.toY,
                    safeScale,
                  )}
                />
              ))}
            </div>
          )
        }

        if (event.kind === 'hero_power_cast') {
          const castSafeScale = computeEdgeSafeScale(event.fromY)
          const castOriginStyle: VfxCssVars = {
            left: `${event.fromX}px`,
            top: `${event.fromY}px`,
            '--vfx-primary': palette.primaryColor,
            '--vfx-secondary': palette.secondaryColor,
            '--vfx-scale': castSafeScale.toFixed(3),
          }
          return (
            <div key={event.id} className="tcg-vfx-hero-power-group">
              <div className="tcg-vfx-burst is-cast-origin" style={castOriginStyle}>
                <span className="tcg-vfx-shockwave is-cast" />
              </div>
              <div className="tcg-vfx-burst is-hero-power-target" style={baseStyle}>
                <span className="tcg-vfx-shockwave is-target" />
                {HERO_POWER_SPARKS.map((glyph, idx) => (
                  <span
                    key={`${event.id}-hp-${idx}`}
                    className="tcg-vfx-note-particle is-gold"
                    style={makeRadialBurstVars(
                      idx,
                      HERO_POWER_SPARKS.length,
                      seed,
                      40,
                      84,
                      palette.primaryColor,
                      '#FDE047',
                      event.toX,
                      event.toY,
                      safeScale,
                    )}
                  >
                    {glyph}
                  </span>
                ))}
              </div>
            </div>
          )
        }

        if (event.kind === 'heal_burst') {
          return (
            <div key={event.id} className="tcg-vfx-burst is-heal" style={baseStyle}>
              <span className="tcg-vfx-shockwave is-heal" />
              {HEAL_SPARKS.map((glyph, idx) => {
                const rawSpreadX = (idx - (HEAL_SPARKS.length - 1) / 2) * 18
                const rawRiseY = event.toY < 95 ? 24 + (idx % 3) * 16 : -56 - (idx % 3) * 18
                const clampedX = Math.max(18 - event.toX, Math.min(vw - 18 - event.toX, rawSpreadX))
                const clampedY = Math.max(18 - event.toY, Math.min(vh - 18 - event.toY, rawRiseY))
                const style: VfxCssVars = {
                  '--vx': `${clampedX.toFixed(1)}px`,
                  '--vy': `${clampedY.toFixed(1)}px`,
                  '--rot': `${(idx % 2 === 0 ? 1 : -1) * 16}deg`,
                  '--delay': `${idx * 42}ms`,
                }
                return (
                  <span key={`${event.id}-heal-${idx}`} className="tcg-vfx-heal-spark" style={style}>
                    {glyph}
                  </span>
                )
              })}
            </div>
          )
        }

        if (event.kind === 'shield_dome') {
          return (
            <div key={event.id} className="tcg-vfx-burst is-shield" style={baseStyle}>
              <svg className="tcg-vfx-shield-dome" viewBox="0 0 120 120" width="124" height="124" fill="none">
                <polygon
                  points="60,8 106,34 106,86 60,112 14,86 14,34"
                  fill="rgba(250, 204, 21, 0.22)"
                  stroke="#FDE047"
                  strokeWidth="4"
                  strokeLinejoin="round"
                />
                <polygon
                  points="60,20 94,40 94,80 60,100 26,80 26,40"
                  fill="rgba(254, 249, 195, 0.16)"
                  stroke="#F59E0B"
                  strokeWidth="2"
                  strokeDasharray="6 4"
                />
                <path d="M 32 42 L 88 78 M 60 14 L 60 106" stroke="rgba(255, 251, 235, 0.55)" strokeWidth="1.5" />
              </svg>
              <span className="tcg-vfx-shockwave is-shield" />
            </div>
          )
        }

        if (event.kind === 'freeze_snap') {
          return (
            <div key={event.id} className="tcg-vfx-burst is-freeze" style={baseStyle}>
              <span className="tcg-vfx-shockwave is-frost" />
              <svg className="tcg-vfx-frost-star" viewBox="-46 -46 92 92" width="92" height="92" fill="none">
                <path
                  d="M0 -38 L0 38 M-33 -19 L33 19 M33 -19 L-33 19"
                  stroke="#A5F3FC"
                  strokeWidth="3"
                  strokeLinecap="round"
                />
                <polygon
                  points="0,-16 14,-8 14,8 0,16 -14,8 -14,-8"
                  fill="rgba(165, 243, 252, 0.35)"
                  stroke="#38BDF8"
                  strokeWidth="2"
                />
              </svg>
              {FROST_SPARKS.map((glyph, idx) => (
                <span
                  key={`${event.id}-frost-${idx}`}
                  className="tcg-vfx-frost-shard"
                  style={makeRadialBurstVars(
                    idx,
                    FROST_SPARKS.length,
                    seed,
                    42,
                    82,
                    '#0EA5E9',
                    '#A5F3FC',
                    event.toX,
                    event.toY,
                    safeScale,
                  )}
                >
                  {glyph}
                </span>
              ))}
            </div>
          )
        }

        // ko_shatter
        return (
          <div key={event.id} className="tcg-vfx-burst is-ko" style={baseStyle}>
            <span className="tcg-vfx-shockwave is-ko" />
            <span className="tcg-vfx-shockwave is-ko-smoke" />
            {KO_SHARD_GLYPHS.map((glyph, idx) => (
              <span
                key={`${event.id}-ko-${idx}`}
                className="tcg-vfx-ko-shard"
                style={makeRadialBurstVars(
                  idx,
                  KO_SHARD_GLYPHS.length,
                  seed,
                  52,
                  112,
                  palette.primaryColor,
                  '#FDE047',
                  event.toX,
                  event.toY,
                  safeScale,
                )}
              >
                {glyph}
              </span>
            ))}
          </div>
        )
      })}

      {/* Sleek Non-Blocking Center Turn Start Sweep Banner */}
      {turnBanner && (
        <div key={turnBanner.id} className="tcg-vfx-turn-banner">
          <div className="tcg-vfx-turn-banner-sheen" />
          <span className="tcg-vfx-turn-banner-bolt">⚡</span>
          <div className="tcg-vfx-turn-banner-copy">
            <strong>{turnBanner.title}</strong>
            {turnBanner.subtitle && <small>{turnBanner.subtitle}</small>}
          </div>
        </div>
      )}

      {/* Top-Layer High-Contrast Floating Combat Popups (z-index: 60, ALWAYS above VFX flashes) */}
      {popups.length > 0 && (
        <div className="tcg-vfx-popups-layer">
          {popups.map((popup) => {
            const stackIdx = popupStackCounts.get(popup.targetKey) ?? 0
            popupStackCounts.set(popup.targetKey, stackIdx + 1)
            const isTopEdge = popup.y < 95
            const clampedX = Math.max(48, Math.min(vw - 48, popup.x))
            const baseY = Math.max(18, Math.min(vh - 36, popup.y))
            const offsetY = isTopEdge ? stackIdx * 30 : -stackIdx * 28
            return (
              <div
                key={popup.id}
                className="tcg-vfx-popup-anchor"
                style={{
                  left: `${clampedX.toFixed(1)}px`,
                  top: `${(baseY + offsetY).toFixed(1)}px`,
                }}
              >
                <span className={`tcg-arena-float-num is-${popup.tone}${isTopEdge ? ' is-top-edge' : ''}`}>
                  {popup.text}
                </span>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
