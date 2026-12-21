/* 主题排版配色与边框素材(P14 起历史桥接/提示词代码已删,本模块自包含。
   配色只是 inspired-by 色调,边框图为原创透明镂空素材,不含版权角色;
   新视觉底图统一由服务端 MiniMax 图片主链生成；本文件只负责历史单卡合成。 */
export type PosterThemeStyle = {
  panel: string
  frame: string
  ink: string
  accent: string
  frameImage: string
}

export const POSTER_FRAME_ASSET_DIR = 'assets/generated'

const DEFAULT_FRAME_IMAGE = 'prototype-poster-tpl-starry-default-20261001.png'

export const DEFAULT_POSTER_THEME_STYLE: PosterThemeStyle = {
  panel: '#f5f2e8',
  frame: '#2e6966',
  ink: '#203c3d',
  accent: '#e6bd81',
  frameImage: DEFAULT_FRAME_IMAGE,
}

/* 20261001 原型批次模板底图:第三方 IP 题材退役并映射到原创场景
   (小马宝莉→独角兽、小黄人/不白吃→乐队、冰雪→冰雪城堡、一一女王→女王城堡)。 */
const POSTER_THEME_STYLES: Record<string, PosterThemeStyle> = {
  一一女王: { panel: '#eef0fb', frame: '#7d6fc4', ink: '#3d3670', accent: '#f2d88a', frameImage: 'prototype-poster-tpl-queen-castle-20261001.png' },
  星光魔法: DEFAULT_POSTER_THEME_STYLE,
  小马宝莉: { panel: '#f9ecf5', frame: '#b579c9', ink: '#54386e', accent: '#e89cc4', frameImage: 'prototype-poster-tpl-unicorn-20261001.png' },
  小黄人: { panel: '#fff3c4', frame: '#f2b90d', ink: '#4a3c10', accent: '#3b5b8c', frameImage: 'prototype-poster-tpl-band-20261001.png' },
  我是不白吃: { panel: '#fdf0dd', frame: '#e8873a', ink: '#5c3a21', accent: '#f6c667', frameImage: 'prototype-poster-tpl-band-20261001.png' },
  冰雪奇缘: { panel: '#eaf5fc', frame: '#7fb6d9', ink: '#2c4a6b', accent: '#bfe3f5', frameImage: 'prototype-poster-tpl-ice-castle-20261001.png' },
}

/** Resolves a theme style; unknown or legacy themes fall back to the brand palette. */
export function posterThemeStyle(theme: string): PosterThemeStyle {
  return POSTER_THEME_STYLES[theme] ?? DEFAULT_POSTER_THEME_STYLE
}

export const POSTER_SIZE = { width: 1440, height: 2560 } as const

const FONT_STACK = "'Noto Sans SC','PingFang SC',sans-serif"

/** Bottom parchment information panel geometry (matches the attachment template). */
const PANEL = { x: 56, y: POSTER_SIZE.height - 56 - 820, width: POSTER_SIZE.width - 112, height: 820, radius: 28 } as const
const LEFT_COLUMN = { x: PANEL.x + 64, width: 700 } as const
const COLUMN_DIVIDER_X = LEFT_COLUMN.x + LEFT_COLUMN.width + 40
const RIGHT_COLUMN = { x: COLUMN_DIVIDER_X + 40, width: PANEL.x + PANEL.width - 64 - (COLUMN_DIVIDER_X + 40) } as const
const RIGHT_CENTER_X = RIGHT_COLUMN.x + RIGHT_COLUMN.width / 2

const WEEKDAYS = ['星期日', '星期一', '星期二', '星期三', '星期四', '星期五', '星期六'] as const

export type PosterCopyInput = {
  theme: string
  date: string
  score: number | null
  accuracy: number | null
  summary?: string
  advice?: string
  /** 下次目标；缺省时从 advice 派生，绝不编造分数类内容。 */
  goal?: string
  evidenceLabel?: string
  starFrame?: boolean
  /** K3 云端海报:底图本身是完整插画,不再叠加主题模板框,以免把 K3 的画盖住。 */
  skipFrameOverlay?: boolean
}

export type PosterCopy = {
  title: string
  date: string
  weekday: string
  theme: string
  themeTag: string
  score: number | null
  accuracy: number | null
  scoreLabel: string
  accuracyLabel: string
  summary: string
  advice: string
  goal: string
  evidenceLabel: string
}

export function buildPosterCopy(input: PosterCopyInput): PosterCopy {
  const score = input.score === null || !Number.isFinite(input.score) ? null : clamp(Math.round(input.score), 0, 100)
  const accuracy = input.accuracy === null || !Number.isFinite(input.accuracy) ? null : clamp(Math.round(input.accuracy), 0, 100)
  const summary = input.summary?.trim() || '稳定地完成了一段练习'
  const advice = input.advice?.trim() || '放慢一点，给每个音留出准备时间。'
  return {
    title: '今日吉他练习',
    date: input.date,
    weekday: weekdayOf(input.date),
    theme: input.theme,
    themeTag: `《${input.theme}》主题`,
    score,
    accuracy,
    scoreLabel: score === null ? '最终评分 待补充' : `最终评分 ${score} 分`,
    accuracyLabel: accuracy === null ? '准确率 待补充' : `准确率 ${accuracy}%`,
    summary,
    advice,
    goal: resolveGoal(input.goal, advice),
    evidenceLabel: input.evidenceLabel?.trim() || '用户自记录，未自动评分',
  }
}

function resolveGoal(goal: string | undefined, advice: string): string {
  const explicit = goal?.trim()
  if (explicit) return explicit
  return advice.startsWith('下次') ? advice : `下次试试：${advice}`
}

function weekdayOf(date: string): string {
  const match = /(\d{4})\s*年\s*(\d{1,2})\s*月\s*(\d{1,2})\s*日/.exec(date) ?? /(\d{4})-(\d{1,2})-(\d{1,2})/.exec(date)
  if (!match) return ''
  const parsed = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]))
  return Number.isNaN(parsed.getTime()) ? '' : WEEKDAYS[parsed.getDay()]
}

/**
 * Composes model art and readable text locally; model output never owns the score card.
 * Layout follows the framed-template structure: themed border overlay, title/date
 * plaques on top, and a parchment info panel at the bottom.
 */
export async function composePracticePoster(image: Blob, input: PosterCopyInput): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = POSTER_SIZE.width
  canvas.height = POSTER_SIZE.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('当前浏览器不支持海报排版')

  const copy = buildPosterCopy(input)
  const style = posterThemeStyle(input.theme)
  await waitForFonts()

  const bitmap = await loadBitmap(image)
  const scale = Math.max(POSTER_SIZE.width / bitmap.width, POSTER_SIZE.height / bitmap.height)
  const width = bitmap.width * scale
  const height = bitmap.height * scale
  context.drawImage(bitmap, (POSTER_SIZE.width - width) / 2, (POSTER_SIZE.height - height) / 2, width, height)

  // Themed border overlay is decorative: any load failure is skipped silently so
  // the text layer is always drawn. K3 云端海报的底图已是完整插画,跳过以免盖住。
  const frameImage = input.skipFrameOverlay ? null : await loadFrameImage(frameAssetUrl(style.frameImage))
  if (frameImage) {
    try {
      context.drawImage(frameImage, 0, 0, POSTER_SIZE.width, POSTER_SIZE.height)
    } catch {
      // ignore broken overlay artwork
    }
  }

  drawTitlePlaque(context, copy, style)
  drawDatePlaque(context, copy, style)
  drawInfoPanel(context, copy, style)
  if (input.starFrame) drawStarFrame(context)
  if ('close' in bitmap && typeof bitmap.close === 'function') bitmap.close()
  return new Promise<Blob>((resolve, reject) => canvas.toBlob((result) => result ? resolve(result) : reject(new Error('海报导出失败')), 'image/png'))
}

async function waitForFonts(): Promise<void> {
  try {
    const fonts = (document as unknown as { fonts?: { ready?: Promise<unknown> } }).fonts
    if (fonts?.ready) await fonts.ready
  } catch {
    // font readiness is best-effort; fallback fonts are acceptable
  }
}

function frameAssetUrl(fileName: string): string {
  const env = (import.meta as unknown as { env?: Record<string, string | undefined> }).env
  const base = (env?.BASE_URL ?? '/').replace(/\/?$/, '/')
  return `${base}${POSTER_FRAME_ASSET_DIR}/${fileName || DEFAULT_POSTER_THEME_STYLE.frameImage}`
}

/** Loads the transparent border overlay via fetch → objectURL → Image; null on any failure. */
async function loadFrameImage(src: string): Promise<HTMLImageElement | null> {
  try {
    if (typeof fetch !== 'function' || typeof Image !== 'function' || typeof URL.createObjectURL !== 'function') return null
    const response = await fetch(src)
    if (!response.ok) return null
    const blob = await response.blob()
    if (blob.size === 0) return null
    const url = URL.createObjectURL(blob)
    try {
      const element = new Image()
      element.src = url
      if (typeof element.decode === 'function') await element.decode()
      else await new Promise<void>((resolve, reject) => {
        element.onload = () => resolve()
        element.onerror = () => reject(new Error('边框素材加载失败'))
      })
      return element
    } finally {
      URL.revokeObjectURL(url)
    }
  } catch {
    return null
  }
}

function drawTitlePlaque(context: CanvasRenderingContext2D, copy: PosterCopy, style: PosterThemeStyle): void {
  const x = 72
  const y = 72
  context.textAlign = 'left'
  context.font = `700 64px ${FONT_STACK}`
  const cardWidth = context.measureText(copy.title).width + 96
  const cardHeight = 124
  context.globalAlpha = 0.92
  context.fillStyle = style.panel
  roundedRect(context, x, y, cardWidth, cardHeight, 24)
  context.fill()
  context.globalAlpha = 1
  context.fillStyle = style.ink
  context.fillText(copy.title, x + 48, y + 84)

  const tagY = y + cardHeight + 18
  context.font = `600 34px ${FONT_STACK}`
  const tagWidth = context.measureText(copy.themeTag).width + 56
  context.fillStyle = style.frame
  roundedRect(context, x, tagY, tagWidth, 58, 16)
  context.fill()
  context.fillStyle = '#ffffff'
  context.fillText(copy.themeTag, x + 28, tagY + 40)
}

function drawDatePlaque(context: CanvasRenderingContext2D, copy: PosterCopy, style: PosterThemeStyle): void {
  const y = 72
  const hasWeekday = copy.weekday.length > 0
  context.font = `600 40px ${FONT_STACK}`
  const dateWidth = context.measureText(copy.date).width
  let weekdayWidth = 0
  if (hasWeekday) {
    context.font = `400 32px ${FONT_STACK}`
    weekdayWidth = context.measureText(copy.weekday).width
  }
  const cardWidth = Math.max(dateWidth, weekdayWidth) + 88
  const cardHeight = hasWeekday ? 140 : 96
  const x = POSTER_SIZE.width - 72 - cardWidth
  context.globalAlpha = 0.92
  context.fillStyle = style.panel
  roundedRect(context, x, y, cardWidth, cardHeight, 24)
  context.fill()
  context.globalAlpha = 1
  context.textAlign = 'center'
  context.fillStyle = style.ink
  context.font = `600 40px ${FONT_STACK}`
  context.fillText(copy.date, x + cardWidth / 2, y + 62)
  if (hasWeekday) {
    context.font = `400 32px ${FONT_STACK}`
    context.fillText(copy.weekday, x + cardWidth / 2, y + 112)
  }
  context.textAlign = 'left'
}

function drawInfoPanel(context: CanvasRenderingContext2D, copy: PosterCopy, style: PosterThemeStyle): void {
  context.globalAlpha = 0.95
  context.fillStyle = style.panel
  roundedRect(context, PANEL.x, PANEL.y, PANEL.width, PANEL.height, PANEL.radius)
  context.fill()
  context.globalAlpha = 1
  context.strokeStyle = style.frame
  context.lineWidth = 3
  roundedRect(context, PANEL.x, PANEL.y, PANEL.width, PANEL.height, PANEL.radius)
  context.stroke()

  drawFeedbackRows(context, copy, style)
  drawScoreColumn(context, copy, style)

  context.globalAlpha = 0.3
  context.strokeStyle = style.frame
  context.lineWidth = 2
  context.beginPath()
  context.moveTo(COLUMN_DIVIDER_X, PANEL.y + 70)
  context.lineTo(COLUMN_DIVIDER_X, PANEL.y + PANEL.height - 110)
  context.stroke()
  context.globalAlpha = 1

  context.globalAlpha = 0.7
  context.fillStyle = style.ink
  context.font = `400 26px ${FONT_STACK}`
  context.fillText(copy.evidenceLabel, LEFT_COLUMN.x, PANEL.y + PANEL.height - 34)
  context.globalAlpha = 1
}

function drawFeedbackRows(context: CanvasRenderingContext2D, copy: PosterCopy, style: PosterThemeStyle): void {
  const rows = [
    { label: '♪ 今日表现', body: copy.summary },
    { label: '★ 需要改进', body: copy.advice },
    { label: '⌖ 下次目标', body: copy.goal },
  ]
  rows.forEach((row, index) => {
    const top = PANEL.y + 56 + index * 228
    context.font = `600 32px ${FONT_STACK}`
    const labelWidth = context.measureText(row.label).width + 52
    context.fillStyle = style.frame
    roundedRect(context, LEFT_COLUMN.x, top, labelWidth, 54, 14)
    context.fill()
    context.fillStyle = '#ffffff'
    context.fillText(row.label, LEFT_COLUMN.x + 26, top + 38)
    context.fillStyle = style.ink
    context.font = `400 34px ${FONT_STACK}`
    drawWrappedText(context, row.body, LEFT_COLUMN.x, top + 100, LEFT_COLUMN.width, 46, 2)
  })
}

function drawScoreColumn(context: CanvasRenderingContext2D, copy: PosterCopy, style: PosterThemeStyle): void {
  context.textAlign = 'center'
  context.fillStyle = style.ink
  context.font = `400 36px ${FONT_STACK}`
  context.fillText('最终评分', RIGHT_CENTER_X, PANEL.y + 170)
  context.fillStyle = style.frame
  if (copy.score === null) {
    context.font = `700 92px ${FONT_STACK}`
    context.fillText('待补充', RIGHT_CENTER_X, PANEL.y + 320)
  } else {
    context.font = `700 150px ${FONT_STACK}`
    const scoreText = String(copy.score)
    context.fillText(scoreText, RIGHT_CENTER_X - 20, PANEL.y + 340)
    const scoreWidth = context.measureText(scoreText).width
    context.textAlign = 'left'
    context.font = `600 52px ${FONT_STACK}`
    context.fillText('分', RIGHT_CENTER_X - 20 + scoreWidth / 2 + 16, PANEL.y + 340)
    context.textAlign = 'center'
  }

  context.globalAlpha = 0.8
  context.strokeStyle = style.frame
  context.lineWidth = 3
  context.beginPath()
  context.moveTo(RIGHT_CENTER_X - 130, PANEL.y + 436)
  context.lineTo(RIGHT_CENTER_X + 130, PANEL.y + 436)
  context.stroke()
  context.globalAlpha = 1

  context.fillStyle = style.ink
  context.font = `400 34px ${FONT_STACK}`
  context.fillText('准确率', RIGHT_CENTER_X, PANEL.y + 512)
  if (copy.accuracy === null) {
    context.font = `600 52px ${FONT_STACK}`
    context.fillText('待补充', RIGHT_CENTER_X, PANEL.y + 592)
  } else {
    context.font = `600 64px ${FONT_STACK}`
    context.fillText(`${copy.accuracy}%`, RIGHT_CENTER_X, PANEL.y + 596)
  }
  context.textAlign = 'left'
}

function drawStarFrame(context: CanvasRenderingContext2D): void {
  context.strokeStyle = '#fff0a9'
  context.lineWidth = 32
  context.strokeRect(16, 16, POSTER_SIZE.width - 32, POSTER_SIZE.height - 32)
  context.strokeStyle = 'rgba(255,209,94,.55)'
  context.lineWidth = 18
  context.strokeRect(50, 50, POSTER_SIZE.width - 100, POSTER_SIZE.height - 100)
}

function drawWrappedText(
  context: CanvasRenderingContext2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  lineHeight: number,
  maxLines = Number.POSITIVE_INFINITY,
): void {
  const lines: string[] = []
  let line = ''
  for (const character of text) {
    const next = `${line}${character}`
    if (line && context.measureText(next).width > maxWidth) {
      lines.push(line)
      line = character
    } else line = next
  }
  if (line) lines.push(line)
  const visible = lines.slice(0, maxLines)
  if (lines.length > maxLines && visible.length > 0) {
    let last = visible[visible.length - 1]
    while (last && context.measureText(`${last}…`).width > maxWidth) last = last.slice(0, -1)
    visible[visible.length - 1] = `${last}…`
  }
  visible.forEach((row, index) => context.fillText(row, x, y + index * lineHeight))
}

function roundedRect(context: CanvasRenderingContext2D, x: number, y: number, width: number, height: number, radius: number): void {
  const r = Math.min(radius, width / 2, height / 2)
  context.beginPath()
  context.moveTo(x + r, y)
  context.lineTo(x + width - r, y)
  context.quadraticCurveTo(x + width, y, x + width, y + r)
  context.lineTo(x + width, y + height - r)
  context.quadraticCurveTo(x + width, y + height, x + width - r, y + height)
  context.lineTo(x + r, y + height)
  context.quadraticCurveTo(x, y + height, x, y + height - r)
  context.lineTo(x, y + r)
  context.quadraticCurveTo(x, y, x + r, y)
  context.closePath()
}

async function loadBitmap(image: Blob): Promise<ImageBitmap> {
  if (typeof createImageBitmap === 'function') return createImageBitmap(image)
  const url = URL.createObjectURL(image)
  try {
    const element = new Image()
    element.src = url
    await element.decode()
    return element as unknown as ImageBitmap
  } finally {
    URL.revokeObjectURL(url)
  }
}

function clamp(value: number, minimum: number, maximum: number): number {
  return Math.min(maximum, Math.max(minimum, Number.isFinite(value) ? value : minimum))
}
