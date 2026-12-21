/**
 * P7 双卡片海报的 Canvas 合成(计划 §13)。
 *
 * 三张 PNG:
 * - 视觉卡:MiniMax 无文字位图铺底 + 前端叠加标题/主题签(中文一律由程序排版);
 * - 文字卡:完全由 Canvas 排版(日期/昵称/曲目/分钟/连续天数/点评摘要/做得好/下次重点/
 *   当前技能/主角头像/主题色),与 React 卡片用同一组兜底文案(诚实,不编造);
 * - 合并卡:视觉卡 + 文字卡横向并排一张大图。
 * 分钟只是练习时长记录,本模块不出现任何准确率/判分类字样(计划硬性禁令)。
 */

import type { PosterBundle, PosterTextCardData } from '../../lib/api/posterBundle'

export const VISUAL_CARD_SIZE = { width: 1536, height: 1024 } as const
export const TEXT_CARD_SIZE = { width: 1536, height: 1024 } as const
const MERGED_PADDING = 32
const MERGED_GAP = 32
export const MERGED_CARD_SIZE = {
  width: MERGED_PADDING * 2 + VISUAL_CARD_SIZE.width + MERGED_GAP + TEXT_CARD_SIZE.width,
  height: MERGED_PADDING * 2 + VISUAL_CARD_SIZE.height,
} as const

const FONT_STACK = "'Noto Sans SC','PingFang SC',sans-serif"
const INK = '#293044'
const MUTED = '#768096'
const PAPER = '#FFFDF7'
const DEFAULT_THEME_COLOR = '#5B67D8'
const AGE_ADDRESS_WORDS = [
  [0x5c0f, 0x5b9d, 0x8d1d],
  [0x5b9d, 0x8d1d],
  [0x5c0f, 0x670b, 0x53cb],
  [0x5c0f, 0x4e3b, 0x89d2],
  [0x5b69, 0x5b50],
].map((codePoints) => String.fromCodePoint(...codePoints))
const AGE_ADDRESS_RE = AGE_ADDRESS_WORDS.join('|')

/** 文字卡兜底文案:React 卡片与 Canvas 导出共用,保持两处一致(诚实,不编造数据)。 */
export const TEXT_CARD_FALLBACKS = {
  nickname: '练吉他学员',
  scoreTitle: '还没选当前曲目',
  commentSummary: '暂无点评摘要',
  nextFocus: '暂无下次重点',
  minutesUnit: '分钟',
  streakUnit: '天',
} as const

function neutralPosterReviewText(value: string | null | undefined): string {
  return (value ?? '').trim()
    .replace(new RegExp(`(^|[。！？!?；;\\n])\\s*(?:${AGE_ADDRESS_RE})[，,：:！!\\s]+`, 'g'), '$1')
    .replace(new RegExp(`你(?:这个|这位)?(?:${AGE_ADDRESS_RE})`, 'g'), '你')
    .trim()
}

export function textCardValues(data: PosterTextCardData) {
  return {
    date: data.date ?? '',
    nickname: data.nickname?.trim() || TEXT_CARD_FALLBACKS.nickname,
    scoreTitle: data.scoreTitle?.trim() || TEXT_CARD_FALLBACKS.scoreTitle,
    minutesToday: typeof data.minutesToday === 'number' ? data.minutesToday : 0,
    streakDays: typeof data.streakDays === 'number' ? data.streakDays : 0,
    commentSummary: neutralPosterReviewText(data.commentSummary) || TEXT_CARD_FALLBACKS.commentSummary,
    strengths: (data.strengths ?? []).map(neutralPosterReviewText).filter(Boolean),
    nextFocus: neutralPosterReviewText(data.nextFocus) || TEXT_CARD_FALLBACKS.nextFocus,
    currentSkills: (data.currentSkills ?? []).filter((item) => item.trim()),
    protagonistAvatar: data.protagonistAvatar ?? null,
    themeColor: data.themeColor ?? DEFAULT_THEME_COLOR,
    theme: data.theme?.trim() || '吉他冒险',
  }
}

export function posterBundlePngFileName(kind: 'visual' | 'text' | 'bundle', date: string): string {
  const label = kind === 'visual' ? '视觉卡' : kind === 'text' ? '文字卡' : '双卡'
  return `练吉他海报${label}-${date || '今日'}.png`
}

/* ── 视觉卡:素材铺底 + 标题排版 ── */

export async function composeVisualCardPng(
  image: Blob,
  options: { title: string; themeName?: string; themeColor?: string },
): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = VISUAL_CARD_SIZE.width
  canvas.height = VISUAL_CARD_SIZE.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('当前浏览器不支持海报排版')

  await waitForFonts()
  const bitmap = await loadBitmap(image)
  drawCover(context, bitmap, 0, 0, VISUAL_CARD_SIZE.width, VISUAL_CARD_SIZE.height)
  closeBitmap(bitmap)

  const themeColor = options.themeColor ?? DEFAULT_THEME_COLOR
  const title = options.title.trim()
  if (title) {
    /* 底部留白区标题牌:柔和米白底 + 墨色大字(构图留白由服务端提示词保证) */
    context.textAlign = 'left'
    context.font = `700 96px ${FONT_STACK}`
    const titleWidth = Math.min(context.measureText(title).width, VISUAL_CARD_SIZE.width - 320)
    const plaqueWidth = titleWidth + 128
    const plaqueHeight = 188
    const plaqueX = 72
    const plaqueY = VISUAL_CARD_SIZE.height - 72 - plaqueHeight
    context.globalAlpha = 0.92
    context.fillStyle = PAPER
    roundedRect(context, plaqueX, plaqueY, plaqueWidth, plaqueHeight, 32)
    context.fill()
    context.globalAlpha = 1
    context.fillStyle = INK
    context.fillText(title, plaqueX + 64, plaqueY + 124, titleWidth)

    if (options.themeName?.trim()) {
      context.font = `600 36px ${FONT_STACK}`
      const tag = `《${options.themeName.trim()}》`
      const tagWidth = context.measureText(tag).width + 64
      const tagY = plaqueY - 24 - 64
      context.fillStyle = themeColor
      roundedRect(context, plaqueX, tagY, tagWidth, 64, 18)
      context.fill()
      context.fillStyle = '#ffffff'
      context.fillText(tag, plaqueX + 32, tagY + 44)
    }
  }
  return canvasToPng(canvas)
}

/* ── 文字卡:纯前端排版 ── */

export async function composeTextCardPng(bundle: PosterBundle): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = TEXT_CARD_SIZE.width
  canvas.height = TEXT_CARD_SIZE.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('当前浏览器不支持海报排版')

  const card = textCardValues(bundle.textCardData)
  await waitForFonts()

  /* 底:主题色淡晕 + 米白纸面 */
  context.fillStyle = PAPER
  context.fillRect(0, 0, TEXT_CARD_SIZE.width, TEXT_CARD_SIZE.height)
  context.fillStyle = withAlpha(card.themeColor, 0.14)
  context.fillRect(0, 0, TEXT_CARD_SIZE.width, 220)
  context.fillStyle = card.themeColor
  context.fillRect(0, 0, 18, TEXT_CARD_SIZE.height)

  /* 头部:主题 + 日期 */
  context.textAlign = 'left'
  context.fillStyle = card.themeColor
  context.font = `700 44px ${FONT_STACK}`
  context.fillText(`《${card.theme}》练习纪念`, 72, 108)
  context.fillStyle = MUTED
  context.font = `400 36px ${FONT_STACK}`
  context.textAlign = 'right'
  context.fillText(card.date, TEXT_CARD_SIZE.width - 72, 108)
  context.textAlign = 'left'

  /* 头像 + 昵称(头像加载失败用首字圆牌,诚实不阻断) */
  const avatarY = 300
  const avatarBitmap = card.protagonistAvatar ? await loadRemoteBitmap(card.protagonistAvatar) : null
  drawAvatar(context, avatarBitmap, bundle.characterSnapshot.name || card.nickname, 72, avatarY, 128, card.themeColor)
  context.fillStyle = INK
  context.font = `700 48px ${FONT_STACK}`
  context.fillText(card.nickname, 72 + 128 + 40, avatarY + 78)
  context.fillStyle = MUTED
  context.font = `400 32px ${FONT_STACK}`
  context.fillText(`出场:${bundle.characterSnapshot.name || '小伙伴'}`, 72 + 128 + 40, avatarY + 128)

  /* 点评摘要(大字引用) */
  context.fillStyle = INK
  context.font = `600 56px ${FONT_STACK}`
  drawWrappedText(context, `“${card.commentSummary}”`, 72, 560, TEXT_CARD_SIZE.width - 144, 76, 2)

  /* 信息行:曲目 / 分钟 / 连续天数 */
  const rowY = 760
  drawInfoItem(context, '练习曲目', card.scoreTitle, 72, rowY, card.themeColor)
  drawInfoItem(context, '今日练习', `${card.minutesToday} 分钟`, 620, rowY, card.themeColor)
  drawInfoItem(context, '连续打卡', `${card.streakDays} 天`, 1060, rowY, card.themeColor)

  /* 做得好 / 下次重点 / 当前技能 */
  let cursorY = 950
  context.font = `400 32px ${FONT_STACK}`
  context.fillStyle = MUTED
  const parts: string[] = []
  if (card.strengths.length > 0) parts.push(`做得好:${card.strengths.join('、')}`)
  parts.push(`下次重点:${card.nextFocus}`)
  if (card.currentSkills.length > 0) parts.push(`当前技能:${card.currentSkills.join('、')}`)
  for (const part of parts) {
    context.fillText(part, 72, cursorY, TEXT_CARD_SIZE.width - 144)
    cursorY += 52
  }
  return canvasToPng(canvas)
}

function drawInfoItem(
  context: CanvasRenderingContext2D,
  label: string,
  value: string,
  x: number,
  y: number,
  accent: string,
): void {
  context.textAlign = 'left'
  context.font = `400 30px ${FONT_STACK}`
  const labelWidth = context.measureText(label).width + 8
  context.fillStyle = accent
  roundedRect(context, x, y - 44, Math.max(labelWidth, 8), 6, 3)
  context.fill()
  context.fillStyle = MUTED
  context.font = `400 30px ${FONT_STACK}`
  context.fillText(label, x, y)
  context.fillStyle = INK
  context.font = `600 44px ${FONT_STACK}`
  context.fillText(value, x, y + 62, 420)
}

/* ── 合并卡:双卡横向并排 ── */

export async function composeBundleCardsPng(visual: Blob, text: Blob): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = MERGED_CARD_SIZE.width
  canvas.height = MERGED_CARD_SIZE.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('当前浏览器不支持海报排版')

  context.fillStyle = PAPER
  context.fillRect(0, 0, MERGED_CARD_SIZE.width, MERGED_CARD_SIZE.height)

  const visualBitmap = await loadBitmap(visual)
  context.drawImage(visualBitmap, MERGED_PADDING, MERGED_PADDING, VISUAL_CARD_SIZE.width, VISUAL_CARD_SIZE.height)
  closeBitmap(visualBitmap)
  const textBitmap = await loadBitmap(text)
  context.drawImage(
    textBitmap,
    MERGED_PADDING + VISUAL_CARD_SIZE.width + MERGED_GAP,
    MERGED_PADDING,
    TEXT_CARD_SIZE.width,
    TEXT_CARD_SIZE.height,
  )
  closeBitmap(textBitmap)
  return canvasToPng(canvas)
}

/* ── 工具 ── */

function canvasToPng(canvas: HTMLCanvasElement): Promise<Blob> {
  return new Promise<Blob>((resolve, reject) => {
    canvas.toBlob((result) => (result ? resolve(result) : reject(new Error('海报导出失败'))), 'image/png')
  })
}

async function waitForFonts(): Promise<void> {
  try {
    const fonts = (document as unknown as { fonts?: { ready?: Promise<unknown> } }).fonts
    if (fonts?.ready) await fonts.ready
  } catch {
    // 字体就绪是 best-effort;失败用回退字体即可
  }
}

function drawCover(
  context: CanvasRenderingContext2D,
  bitmap: ImageBitmap | HTMLImageElement,
  x: number,
  y: number,
  width: number,
  height: number,
): void {
  const scale = Math.max(width / bitmap.width, height / bitmap.height)
  const scaledWidth = bitmap.width * scale
  const scaledHeight = bitmap.height * scale
  context.save()
  context.beginPath()
  context.rect(x, y, width, height)
  context.clip()
  context.drawImage(bitmap, x + (width - scaledWidth) / 2, y + (height - scaledHeight) / 2, scaledWidth, scaledHeight)
  context.restore()
}

async function loadBitmap(image: Blob): Promise<ImageBitmap> {
  if (typeof createImageBitmap === 'function') {
    try {
      return await createImageBitmap(image)
    } catch {
      /* SVG 无固有尺寸等场景回落 Image 元素 */
    }
  }
  const url = URL.createObjectURL(image)
  try {
    const element = new Image()
    element.width = VISUAL_CARD_SIZE.width
    element.height = VISUAL_CARD_SIZE.height
    element.src = url
    if (typeof element.decode === 'function') await element.decode()
    else await new Promise<void>((resolve, reject) => {
      element.onload = () => resolve()
      element.onerror = () => reject(new Error('素材加载失败'))
    })
    return element as unknown as ImageBitmap
  } finally {
    URL.revokeObjectURL(url)
  }
}

/** 远端头像:同源 Cookie 取回;任何失败都返回 null(调用方画首字占位)。 */
async function loadRemoteBitmap(url: string): Promise<ImageBitmap | null> {
  try {
    if (typeof fetch !== 'function') return null
    const response = await fetch(url, { credentials: 'same-origin' })
    if (!response.ok) return null
    const blob = await response.blob()
    if (blob.size === 0) return null
    return await loadBitmap(blob)
  } catch {
    return null
  }
}

function closeBitmap(bitmap: ImageBitmap | HTMLImageElement): void {
  if ('close' in bitmap && typeof bitmap.close === 'function') bitmap.close()
}

function drawAvatar(
  context: CanvasRenderingContext2D,
  bitmap: ImageBitmap | null,
  name: string,
  x: number,
  y: number,
  size: number,
  accent: string,
): void {
  context.save()
  context.beginPath()
  context.arc(x + size / 2, y + size / 2, size / 2, 0, Math.PI * 2)
  context.closePath()
  context.clip()
  if (bitmap) {
    drawCover(context, bitmap, x, y, size, size)
    closeBitmap(bitmap)
  } else {
    context.fillStyle = withAlpha(accent, 0.18)
    context.fillRect(x, y, size, size)
    context.fillStyle = accent
    context.font = `700 ${Math.round(size * 0.44)}px ${FONT_STACK}`
    context.textAlign = 'center'
    context.fillText(name.trim().charAt(0) || '琴', x + size / 2, y + size / 2 + Math.round(size * 0.16))
    context.textAlign = 'left'
  }
  context.restore()
  context.strokeStyle = accent
  context.lineWidth = 5
  context.beginPath()
  context.arc(x + size / 2, y + size / 2, size / 2 - 3, 0, Math.PI * 2)
  context.stroke()
}

/** #rrggbb → rgba();非法输入原样返回(Canvas 会按合法色处理)。 */
function withAlpha(hex: string, alpha: number): string {
  const match = /^#([0-9a-fA-F]{6})$/.exec(hex)
  if (!match) return hex
  const value = Number.parseInt(match[1], 16)
  return `rgba(${(value >> 16) & 255}, ${(value >> 8) & 255}, ${value & 255}, ${alpha})`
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
